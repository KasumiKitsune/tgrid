"""
Comprehensive regression unit tests for T·Grid Block 7:
  1. ESC-50 10 human vocal/body categories exclusion & GTZAN pure-instrumental whitelist (+ Silero filter)
  2. CLI entrypoints (`prepare_seg_v2_data.py --help/--blind-out`, `prepare_vad_v2_data.py --out-dir/--work-dir`)
     and standalone module imports without `PYTHONPATH`
  3. Zero data leakage across train / val / blind:
     - Minnan unified record binding (missing romanization never shifts indices or leaks train samples)
     - Vietnamese VIVOS speaker-disjoint split (`VIVOSSPK`/`VIVOSDEV` regex & `speaker_id`)
     - KeSpeech case-insensitive dialect/speaker parsing, hyphen-insensitive `"Jianghuai"` / `"西南官话"` unseen holdout,
       Standard Mandarin & `unknown` rejection, `_` and `-` speaker separator compatibility
     - Physical `val` vs `blind` separation (`split_val_and_blind`) & small wave-pool split (`split_wave_pool`)
     - Cantonese MDCC multi-column text reading & CJK -> Jyutping conversion (+ missing/zero warnings)
     - Unified audio decoding (`str`, `Path`, `dict` array/bytes/path + `NaN`/`Inf` cleaning)
  4. Tar-Slip / Zip-Slip (`../` & symlinks/hardlinks/devices) blocking, SHA256 check, `_sanitize_uid`,
     and `MemmapShardWriter` exact `actual_frames` truncation
  5. IPA / Articulatory / Acoustic Augmentation fixes:
     - `<...>` / `[...]` non-speech markers (`[spn]`, `<unk>`) & unknown symbol fallback -> `(MANNER_SIL, False)`
     - Devoicing diacritics (`b̥`, `d̥`, `dz̥`, `m̥`, `l̥`), syllabic nasals (`m̩`, `ŋ̍`), `ʔ` vs `ʔa`, `ᵻ`/`ᵿ`
     - IPA `[c]`/`[q]` stops vs Pinyin `c`/`q` affricates, `"ɬxθχ"` affricate releases, English `NG` syllabification
     - `build_seg_v2_targets` excluding internal stop `t_burst` from `pbnd` & zero-bias frame-center rounding
     - Praat TextGrid (`"" -> "`, Short TextGrid, `utf-8-sig`/`utf-16`/`gb18030`)
     - RIR direct-path `d0` (> 0.25x peak) zero-drift convolution & strict `isfinite` clamping
"""
from __future__ import annotations

import hashlib
import io
import os
import stat
import subprocess
import sys
import tarfile
import tempfile
import types
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import numpy as np
import soundfile as sf
import torch

MICROSEG_ROOT = Path(__file__).resolve().parent.parent
if str(MICROSEG_ROOT) not in sys.path:
    sys.path.insert(0, str(MICROSEG_ROOT))

from dataset import (
    align_dialects_mms,
    articulatory_map,
    augment_field,
    augment_seg_v2,
    ipa_manner_map,
    prepare_corpora,
    prepare_seg_v2_data,
    prepare_vad_v2_data,
)
from dataset.ipa_manner_map import (
    MANNER_BURST_ASP,
    MANNER_FRIC_VL,
    MANNER_LIQUID_GLIDE,
    MANNER_NASAL,
    MANNER_OBS_VD,
    MANNER_SIL,
    MANNER_STOP_CL,
    MANNER_VOWEL,
    NEEDS_CLOSURE_BURST_SPLIT,
    map_phone_to_manner,
    map_phone_to_manner_checked,
)


def _make_speech_wave(dur_sec: float = 0.6, sr: int = 16000, freq: float = 220.0) -> np.ndarray:
    t = np.arange(int(round(dur_sec * sr)), dtype=np.float32) / float(sr)
    return (0.25 * np.sin(2.0 * np.pi * freq * t)).astype(np.float32)


class _FakeAudioFeature:
    def __init__(self, decode: bool = True):
        self.decode = decode


class _FakeDataset(list):
    def __init__(self, rows, features=None):
        super().__init__(rows)
        self.features = features or {"audio": _FakeAudioFeature()}

    def cast_column(self, _col, _feat):
        return self


class _DummyIpaTeacher:
    """Deterministic lightweight mock of UniversalIpaTeacher for unit testing corpus splits."""

    def decode_batch(self, audios, batch_size: int = 16):
        out = []
        for a in audios:
            dur = len(a) / 16000.0
            segs = [
                (0.02, min(0.14, dur * 0.25), "p"),
                (min(0.14, dur * 0.25), min(0.28, dur * 0.50), "a"),
                (min(0.28, dur * 0.50), min(0.40, dur * 0.72), "m"),
                (min(0.40, dur * 0.72), min(0.54, dur * 0.92), "i"),
            ]
            out.append((segs, 0.85))
        return out


class TestBlock7NoiseAndMusicFiltering(unittest.TestCase):
    def test_esc50_human_constants_and_filtering(self):
        expected_cats = {
            "crying_baby", "sneezing", "clapping", "breathing", "coughing",
            "footsteps", "laughing", "brushing_teeth", "snoring", "drinking_sipping",
        }
        for mod in (prepare_corpora, prepare_seg_v2_data, prepare_vad_v2_data):
            self.assertEqual(set(mod.ESC50_HUMAN_CATEGORIES), expected_cats)
            self.assertEqual(set(mod.ESC50_HUMAN_TARGETS), set(range(20, 30)))

        # Category match (case-insensitive) & target 20..29 match
        for cat in expected_cats:
            self.assertTrue(prepare_corpora.is_esc50_human_row({"category": cat.upper(), "target": 0}))
        for tgt in range(20, 30):
            self.assertTrue(prepare_corpora.is_esc50_human_row({"category": "unknown_cat", "target": tgt}))

        # Genuine environmental sounds kept
        for safe_cat, safe_tgt in [("rain", 10), ("wind", 16), ("keyboard_typing", 32), ("dog", 0)]:
            self.assertFalse(prepare_corpora.is_esc50_human_row({"category": safe_cat, "target": safe_tgt}))

    def test_gtzan_whitelist_and_silero_vocal_filter(self):
        # String genres
        self.assertTrue(prepare_corpora.is_gtzan_instrumental_row({"genre": "classical"}))
        self.assertTrue(prepare_corpora.is_gtzan_instrumental_row({"genre": "Jazz"}))
        for vocal_genre in ("pop", "rock", "hiphop", "blues", "country", "disco", "metal", "reggae", ""):
            self.assertFalse(prepare_corpora.is_gtzan_instrumental_row({"genre": vocal_genre}))

        # HuggingFace ClassLabel integer genres (1=classical, 5=jazz, 7=pop, 9=rock)
        self.assertTrue(prepare_corpora.is_gtzan_instrumental_row({"genre": 1}))
        self.assertTrue(prepare_corpora.is_gtzan_instrumental_row({"genre": 5}))
        self.assertFalse(prepare_corpora.is_gtzan_instrumental_row({"genre": 7}))
        self.assertFalse(prepare_corpora.is_gtzan_instrumental_row({"genre": 9}))

        # End-to-end mock test on prepare_seg_v2_data.load_noise_bank & prepare_vad_v2_data.load_real_music_and_noise_pools
        w_env = _make_speech_wave(1.5, freq=130.0)
        w_hum = _make_speech_wave(1.5, freq=310.0)
        w_inst = _make_speech_wave(16.0, freq=440.0)
        w_vocal_jazz = _make_speech_wave(16.0, freq=880.0) * 2.0  # distinct amplitude marker

        esc_rows = [
            {"category": "coughing", "target": 24, "audio": {"array": w_hum, "sampling_rate": 16000}},
            {"category": "footsteps", "target": 25, "audio": {"array": w_hum, "sampling_rate": 16000}},
            {"category": "rain", "target": 10, "audio": {"array": w_env, "sampling_rate": 16000}},
        ]
        gtzan_rows = [
            {"genre": "rock", "audio": {"array": w_vocal_jazz, "sampling_rate": 16000}},
            {"genre": "classical", "audio": {"array": w_inst, "sampling_rate": 16000}},
            {"genre": "jazz", "audio": {"array": w_vocal_jazz, "sampling_rate": 16000}},
        ]

        def fake_load_dataset(repo, *args, **kwargs):
            if "esc50" in repo:
                return _FakeDataset(esc_rows)
            if "gtzan" in repo:
                return _FakeDataset(gtzan_rows)
            return _FakeDataset([])

        fake_ds_mod = types.ModuleType("datasets")
        fake_ds_mod.Audio = _FakeAudioFeature
        fake_ds_mod.load_dataset = fake_load_dataset

        class _MockSilero:
            def reset_states(self):
                pass

            def __call__(self, x_chunk, sr):
                # Return p=0.60 (>=0.35) for loud w_vocal_jazz, p=0.05 for clean instrumental w_inst
                pk = x_chunk.abs().amax(dim=-1)
                return torch.where(pk > 0.35, torch.full_like(pk, 0.60), torch.full_like(pk, 0.05))

        with mock.patch.dict(sys.modules, {"datasets": fake_ds_mod}):
            seg_bank = prepare_seg_v2_data.load_noise_bank(max_esc50=10, max_gtzan=10)
            # 1 rain clip + 2 instrumental-genre clips (rock & coughing & footsteps rejected!)
            self.assertEqual(len(seg_bank), 3)

            music_pool, noise_pool = prepare_vad_v2_data.load_real_music_and_noise_pools(
                max_esc50=10,
                max_musan_music=10,
                silero_model=_MockSilero(),
                device=torch.device("cpu"),
            )
            self.assertEqual(len(noise_pool), 1)
            # Only the clean classical clip survives Silero < 0.35; vocal jazz (p=0.60 >= 0.35) is rejected!
            self.assertEqual(len(music_pool), 1)
            self.assertLess(float(np.max(np.abs(music_pool[0]))), 0.35)


class TestBlock7CliAndImports(unittest.TestCase):
    def test_subprocess_cli_without_pythonpath(self):
        env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}

        # 1. prepare_seg_v2_data.py --help without PYTHONPATH from /tmp
        seg_script = str(MICROSEG_ROOT / "dataset" / "prepare_seg_v2_data.py")
        res_seg = subprocess.run(
            [sys.executable, seg_script, "--help"],
            cwd="/tmp",
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.assertEqual(res_seg.returncode, 0, msg=res_seg.stderr)
        self.assertIn("--blind-out", res_seg.stdout)
        self.assertIn("--blind-dir", res_seg.stdout)

        # 2. prepare_vad_v2_data.py --help without PYTHONPATH from /tmp
        vad_script = str(MICROSEG_ROOT / "dataset" / "prepare_vad_v2_data.py")
        res_vad = subprocess.run(
            [sys.executable, vad_script, "--help"],
            cwd="/tmp",
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.assertEqual(res_vad.returncode, 0, msg=res_vad.stderr)
        self.assertIn("--out-dir", res_vad.stdout)
        self.assertIn("--work-dir", res_vad.stdout)

        # 3. Direct import of align_dialects_mms.py without PYTHONPATH
        align_script = str(MICROSEG_ROOT / "dataset" / "align_dialects_mms.py")
        res_aln = subprocess.run(
            [sys.executable, align_script],
            cwd="/tmp",
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.assertEqual(res_aln.returncode, 0, msg=res_aln.stderr)

    def test_blind_out_and_vad_out_dir_arg_resolution(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as td:
            base = Path(td)
            # --blind-out creates nested parent directories automatically
            nested_tar = base / "nested" / "sub" / "custom_blind.tar.gz"
            seg_args = prepare_seg_v2_data.build_arg_parser().parse_args([
                "--out-dir", str(base / "seg_out"),
                "--blind-dir", str(base / "blind_work"),
                "--blind-out", str(nested_tar),
            ])
            resolved = prepare_seg_v2_data.resolve_blind_out_path(Path(seg_args.out_dir), seg_args.blind_out)
            self.assertEqual(resolved, nested_tar)
            self.assertTrue(nested_tar.parent.is_dir())

            col = prepare_seg_v2_data.BlindEvalCollector(Path(seg_args.blind_dir))
            col.finalize_bundle(resolved)
            self.assertTrue(nested_tar.is_file())

            # Default when --blind-out is omitted
            def_path = prepare_seg_v2_data.resolve_blind_out_path(base / "seg_out2", None)
            self.assertEqual(def_path, base / "seg_out2" / "blind_eval_bundle.tar.gz")

            # VAD parser accepts both --out-dir and --work-dir
            vad_p = prepare_vad_v2_data.build_arg_parser()
            a1 = vad_p.parse_args(["--out-dir", "/tmp/v_out"])
            a2 = vad_p.parse_args(["--work-dir", "/tmp/v_work"])
            self.assertEqual(a1.work_dir, "/tmp/v_out")
            self.assertEqual(a2.work_dir, "/tmp/v_work")


class TestBlock7LeakageAndDialectSplits(unittest.TestCase):
    def test_minnan_missing_romanization_zero_leakage(self):
        wav = _make_speech_wave(0.6)
        # 6 speakers, alternating missing romanization so naive separate list indexing would shift & leak!
        rows = []
        for s_idx in range(6):
            spk = f"client_{s_idx:02d}"
            for u_idx in range(4):
                has_roman = ((s_idx + u_idx) % 2 == 0)
                rows.append({
                    "client_id": spk,
                    "audio": {"array": wav, "sampling_rate": 16000},
                    "tailo": "gua2 ai3 li2" if has_roman else "",
                })

        fake_ds_mod = types.ModuleType("datasets")
        fake_ds_mod.Audio = _FakeAudioFeature
        fake_ds_mod.load_dataset = lambda repo, *a, **kw: (
            _FakeDataset(rows) if "common_voice_minnan" in repo else _FakeDataset([])
        )

        teacher = _DummyIpaTeacher()
        with mock.patch.dict(sys.modules, {"datasets": fake_ds_mod}):
            tr, va, bl_ipa, bl_txt = prepare_seg_v2_data.load_minnan_ipa(
                teacher, max_total=100, return_blind_ipa=True
            )

        tr_ids = {it["id"] for it in tr}
        va_ids = {it["id"] for it in va}
        bl_ipa_ids = {it["id"] for it in bl_ipa}
        bl_txt_ids = {uid for uid, _, _ in bl_txt}

        self.assertGreater(len(tr_ids), 0)
        self.assertGreater(len(va_ids), 0)
        self.assertGreater(len(bl_txt_ids), 0)
        # Zero utterance overlap across train, val, and blind_txt!
        self.assertTrue(tr_ids.isdisjoint(va_ids))
        self.assertTrue(tr_ids.isdisjoint(bl_txt_ids))
        self.assertTrue(va_ids.isdisjoint(bl_txt_ids))
        # Verify blind_txt speaker prefix belongs strictly to blind speaker(s), never train or val!
        self.assertGreater(len(bl_txt_ids & bl_ipa_ids), 0)

        # Zero speaker overlap across train, val, and blind!
        tr_spks = {it["speaker_id"] for it in tr}
        va_spks = {it["speaker_id"] for it in va}
        bl_spks = {it["speaker_id"] for it in bl_ipa}
        self.assertTrue(tr_spks.isdisjoint(va_spks))
        self.assertTrue(tr_spks.isdisjoint(bl_spks))
        self.assertTrue(va_spks.isdisjoint(bl_spks))

    def test_vivos_speaker_disjoint_split(self):
        wav = _make_speech_wave(0.6)
        vivos_rows = []
        for spk in ("VIVOSSPK01", "VIVOSSPK02", "VIVOSSPK03", "VIVOSDEV01", "VIVOSDEV02", "VIVOSDEV03"):
            for k in range(3):
                vivos_rows.append({
                    "audio": {"array": wav, "sampling_rate": 16000, "path": f"waves/train/{spk}/{spk}_R{k:03d}.wav"},
                    "transcription": "xin chao viet nam",
                })

        fake_ds_mod = types.ModuleType("datasets")
        fake_ds_mod.Audio = _FakeAudioFeature
        fake_ds_mod.load_dataset = lambda repo, *a, **kw: (
            _FakeDataset(vivos_rows) if "vivos" in repo else _FakeDataset([])
        )

        with mock.patch.dict(sys.modules, {"datasets": fake_ds_mod}):
            tr, va, _ = prepare_seg_v2_data.load_multilingual_ipa(_DummyIpaTeacher())
            self.assertGreater(len(tr), 0)
            self.assertGreater(len(va), 0)
            tr_spks = {it["speaker_id"] for it in tr}
            va_spks = {it["speaker_id"] for it in va}
            self.assertTrue(tr_spks.isdisjoint(va_spks))

            # Also verify align_dialects_mms.load_vietnamese_vivos
            mock_aligner = mock.MagicMock()
            mock_aligner.align_utterance.return_value = (
                [(0.05, 0.15, "s"), (0.15, 0.30, "a"), (0.30, 0.45, "m")],
                [(0.05, 0.25, "xin"), (0.25, 0.45, "chao")],
                0.90,
            )
            m_tr, m_va, _ = align_dialects_mms.load_vietnamese_vivos(mock_aligner, max_total=50)
            self.assertGreater(len(m_tr), 0)
            self.assertGreater(len(m_va), 0)
            self.assertTrue({it["speaker_id"] for it in m_tr}.isdisjoint({it["speaker_id"] for it in m_va}))

    def test_kespeech_normalization_unseen_holdout_and_speaker_split(self):
        wav = _make_speech_wave(0.65)
        ks_rows = [
            # Should be skipped: unknown / empty / Standard Mandarin
            {"dialect": "unknown", "id": "9001-001", "audio": {"array": wav, "sampling_rate": 16000}},
            {"subdialect": "", "id": "9002_001", "audio": {"array": wav, "sampling_rate": 16000}},
            {"Dialect": "Mandarin", "ID": "9003_001", "audio": {"array": wav, "sampling_rate": 16000}},
            {"dialect": "Standard-Mandarin", "utt_id": "9004-001", "audio": {"array": wav, "sampling_rate": 16000}},
            {"Subdialect": "普通话", "utt_id": "9005_001", "audio": {"array": wav, "sampling_rate": 16000}},
            {"Subdialect": "北京官话", "utt_id": "9006_001", "audio": {"array": wav, "sampling_rate": 16000}},
            # Unseen holdout dialects (including non-hyphenated "Jianghuai" & Chinese "西南官话"/"江淮官话"!)
            {"subdialect": "Jianghuai", "utt_id": "2001-001", "audio": {"array": wav, "sampling_rate": 16000}},
            {"Dialect": "Jiang-Huai", "utt_id": "2001_002", "audio": {"array": wav, "sampling_rate": 16000}},
            {"dialect": "西南官话", "speaker_id": "SPK_SW1", "id": "u1", "audio": {"array": wav, "sampling_rate": 16000}},
            {"Subdialect": "江淮官话", "SpeakerID": "SPK_JH2", "id": "u2", "audio": {"array": wav, "sampling_rate": 16000}},
        ]
        # Seen regional dialects with both '_' and '-' speaker delimiters across 6 speakers
        for spk_num, dia in [
            ("1001", "Zhongyuan"),
            ("1002", "中原官话"),
            ("1003", "Northeastern"),
            ("1004", "Ji-Lu"),
            ("1005", "Lan_Yin"),
            ("1006", "Jiao-Liao"),
        ]:
            ks_rows.append({"dialect": dia, "utt_id": f"{spk_num}-001", "audio": {"array": wav, "sampling_rate": 16000}})
            ks_rows.append({"Subdialect": dia, "id": f"{spk_num}_002", "audio": {"array": wav, "sampling_rate": 16000}})

        fake_ds_mod = types.ModuleType("datasets")
        fake_ds_mod.Audio = _FakeAudioFeature
        fake_ds_mod.load_dataset = lambda repo, *a, **kw: (
            _FakeDataset(ks_rows) if "KeSpeech" in repo else _FakeDataset([])
        )

        with mock.patch.dict(sys.modules, {"datasets": fake_ds_mod}):
            tr, va, blind = prepare_seg_v2_data.load_kespeech_ipa(_DummyIpaTeacher(), max_total=200)
            self.assertGreater(len(tr), 0)
            self.assertGreater(len(va), 0)
            self.assertEqual(len(blind), 4)  # All 4 unseen dialect rows captured in blind!

            # Verify zero Mandarin/unknown and zero unseen dialects in train or val
            for it in tr + va:
                self.assertNotIn("jianghuai", it["corpus"])
                self.assertNotIn("southwestern", it["corpus"])
                self.assertNotIn("西南", it["corpus"])
                self.assertNotIn("江淮", it["corpus"])
                self.assertNotIn("unknown", it["corpus"])
                self.assertNotEqual(it["corpus"], "kespeech_mandarin")

            # Verify strict speaker disjointness across train, val, and blind
            tr_spks = {it["speaker_id"] for it in tr}
            va_spks = {it["speaker_id"] for it in va}
            bl_spks = {it["speaker_id"] for it in blind}
            self.assertTrue(tr_spks.isdisjoint(va_spks))
            self.assertTrue(tr_spks.isdisjoint(bl_spks))
            self.assertTrue(va_spks.isdisjoint(bl_spks))

            # Verify VAD v2 KeSpeech loader also splits by speaker & excludes unseen from train
            vad_tr, vad_va = prepare_vad_v2_data.load_unaligned_dialects_multilingual(max_per_corpus=200)
            vad_tr_spks = {it["speaker_id"] for it in vad_tr if it["corpus"] == "kespeech"}
            vad_va_spks = {it["speaker_id"] for it in vad_va if it["corpus"] == "kespeech"}
            self.assertGreater(len(vad_tr_spks), 0)
            self.assertGreater(len(vad_va_spks), 0)
            self.assertTrue(vad_tr_spks.isdisjoint(vad_va_spks))
            for it in vad_tr:
                if it["corpus"] == "kespeech":
                    self.assertNotIn("jianghuai", it["dialect"])
                    self.assertNotIn("西南", it["dialect"])
                    self.assertNotIn("江淮", it["dialect"])

    def test_val_vs_blind_physical_isolation_and_small_wave_pool(self):
        # Multi-speaker split_val_and_blind
        items_multi = [
            {"id": f"thchs30_D{s}_{u}", "speaker_id": f"D{s}"}
            for s in (4, 6, 7, 8)
            for u in range(3)
        ]
        val_m, blind_m = prepare_seg_v2_data.split_val_and_blind(items_multi)
        self.assertGreater(len(val_m), 0)
        self.assertGreater(len(blind_m), 0)
        self.assertTrue({x["id"] for x in val_m}.isdisjoint({x["id"] for x in blind_m}))
        self.assertTrue({x["speaker_id"] for x in val_m}.isdisjoint({x["speaker_id"] for x in blind_m}))

        # Single-speaker fallback split_val_and_blind -> deterministic half split with zero overlap
        items_single = [{"id": f"u_{k}", "speaker_id": "ONLY_SPK"} for k in range(6)]
        val_s, blind_s = prepare_seg_v2_data.split_val_and_blind(items_single)
        self.assertEqual(len(val_s), 3)
        self.assertEqual(len(blind_s), 3)
        self.assertTrue({x["id"] for x in val_s}.isdisjoint({x["id"] for x in blind_s}))

        # Small wave pool leak prevention in prepare_vad_v2_data.py
        p1 = [np.ones(160, dtype=np.float32)]
        tr1, va1 = prepare_vad_v2_data.split_wave_pool(p1)
        self.assertEqual(len(tr1), 1)
        self.assertEqual(len(va1), 0)

        for sz in (2, 5, 9):
            pool = [np.full(160, float(i), dtype=np.float32) for i in range(sz)]
            tr_p, va_p = prepare_vad_v2_data.split_wave_pool(pool, rng=np.random.default_rng(7))
            self.assertGreaterEqual(len(va_p), 1)
            self.assertEqual(len(tr_p) + len(va_p), sz)
            tr_vals = {float(x[0]) for x in tr_p}
            va_vals = {float(x[0]) for x in va_p}
            self.assertTrue(tr_vals.isdisjoint(va_vals))

    def test_cantonese_mdcc_cjk_to_jyutping_and_warnings(self):
        # Verify multi-column MDCC text extraction
        self.assertEqual(align_dialects_mms.extract_mdcc_text({"transcript": "今日天氣好好"}), "今日天氣好好")
        self.assertEqual(align_dialects_mms.extract_mdcc_text({"sentence": "早晨"}), "早晨")
        self.assertEqual(align_dialects_mms.extract_mdcc_text({"jyutping": "gam1 jat6"}), "gam1 jat6")

        # Mock pycantonese for CJK -> Jyutping conversion
        fake_pycanto = types.ModuleType("pycantonese")
        fake_pycanto.characters_to_jyutping = lambda s: [("今日", "gam1jat6"), ("天氣", "tin1hei3"), ("好好", "hou2hou2")]

        with mock.patch.dict(sys.modules, {"pycantonese": fake_pycanto}):
            parsed = align_dialects_mms.cantonese_text_to_parsed_jyutping("今日天氣好好")
            self.assertEqual([w for w, _ in parsed], ["gam", "jat", "tin", "hei", "hou", "hou"])

            with tempfile.TemporaryDirectory(dir="/tmp") as td:
                col = prepare_seg_v2_data.BlindEvalCollector(Path(td))
                wav = _make_speech_wave(1.2)
                mock_aligner_cls = mock.MagicMock()
                mock_inst = mock_aligner_cls.return_value
                mock_inst.align_utterance.return_value = (
                    [(0.05, 0.20, "k"), (0.20, 0.35, "a"), (0.35, 0.50, "m")],
                    [(0.05, 0.35, "gam"), (0.36, 0.68, "jat"), (0.70, 1.05, "tin")],
                    0.82,
                )
                with mock.patch.object(align_dialects_mms, "MmsGpuAligner", mock_aligner_cls):
                    added = prepare_seg_v2_data.add_independent_mms_dialect_syl_tasks(
                        col, [("mdcc_val_1", wav, "今日天氣好好")], []
                    )
                self.assertEqual(added, 1)
                self.assertGreater(len(col.tasks), 0)

        # Missing pycantonese warning test
        with mock.patch.dict(sys.modules, {"pycantonese": None}):
            buf = io.StringIO()
            with mock.patch("sys.stdout", buf):
                res_empty = align_dialects_mms.cantonese_text_to_parsed_jyutping("今日天氣")
            self.assertEqual(res_empty, [])
            self.assertIn("WARN", buf.getvalue())

    def test_unified_audio_decoding_and_nonfinite_cleaning(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as td:
            wav_path = Path(td) / "sample.wav"
            raw = _make_speech_wave(0.25, sr=8000)
            sf.write(str(wav_path), raw, 8000, subtype="PCM_16")
            wav_bytes = wav_path.read_bytes()

            arr_nan = np.array([[0.1, np.nan], [np.inf, -np.inf], [0.2, -0.2]], dtype=np.float32)
            for fn in (
                align_dialects_mms._decode_audio,
                prepare_seg_v2_data.decode_audio_dict,
                prepare_vad_v2_data.decode_audio_dict,
                prepare_corpora._decode_audio_dict,
            ):
                x_str = fn(str(wav_path))
                x_path = fn(wav_path)
                x_bytes = fn({"bytes": wav_bytes})
                x_dict_p = fn({"path": str(wav_path)})
                x_arr = fn({"array": arr_nan, "sampling_rate": 16000})
                for dec in (x_str, x_path, x_bytes, x_dict_p, x_arr):
                    self.assertIsNotNone(dec)
                    self.assertTrue(np.all(np.isfinite(dec)))
                self.assertEqual(len(x_str), 4000)


class TestBlock7SecurityAndMemmap(unittest.TestCase):
    def test_tar_slip_symlink_and_sha256_blocking(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as td:
            root = Path(td)
            out_dir = root / "extract_here"

            # 1. Malicious ../ Tar-Slip archive
            evil_tar = root / "evil_slip.tar.gz"
            with tarfile.open(evil_tar, "w:gz") as tf:
                info = tarfile.TarInfo(name="../../escaped.txt")
                payload = b"pwned"
                info.size = len(payload)
                tf.addfile(info, io.BytesIO(payload))
            with self.assertRaises(ValueError):
                prepare_corpora.safe_extract_tar(evil_tar, out_dir)
            self.assertFalse((root.parent / "escaped.txt").exists())

            # 2. Malicious symlink tar archive
            sym_tar = root / "evil_symlink.tar.gz"
            with tarfile.open(sym_tar, "w:gz") as tf:
                info = tarfile.TarInfo(name="sub/link_out")
                info.type = tarfile.SYMTYPE
                info.linkname = "/etc/passwd"
                tf.addfile(info)
            with self.assertRaises(ValueError):
                prepare_corpora.safe_extract_tar(sym_tar, out_dir)

            # 3. Malicious Zip-Slip & symlink zip archive
            evil_zip = root / "evil.zip"
            with zipfile.ZipFile(evil_zip, "w") as zf:
                zf.writestr("../outside.txt", b"bad")
            with self.assertRaises(ValueError):
                prepare_corpora.safe_extract_zip(evil_zip, out_dir)

            sym_zip = root / "sym.zip"
            with zipfile.ZipFile(sym_zip, "w") as zf:
                zinfo = zipfile.ZipInfo("evil_link")
                zinfo.external_attr = (stat.S_IFLNK | 0o777) << 16
                zf.writestr(zinfo, "/etc/passwd")
            with self.assertRaises(ValueError):
                prepare_corpora.safe_extract_zip(sym_zip, out_dir)

            # 4. Valid tar with selective pattern + SHA256 verification
            good_tar = root / "good.tar.gz"
            with tarfile.open(good_tar, "w:gz") as tf:
                for spk, keep in [("SSB0001", True), ("SSB0002", False)]:
                    data = b"RIFF_mock_wav"
                    ti = tarfile.TarInfo(name=f"train/wav/{spk}/{spk}0001.wav")
                    ti.size = len(data)
                    tf.addfile(ti, io.BytesIO(data))
            good_sha = hashlib.sha256(good_tar.read_bytes()).hexdigest()
            with self.assertRaises(ValueError):
                prepare_corpora.safe_extract_tar(good_tar, out_dir, expected_sha256="0" * 64)
            extracted = prepare_corpora.safe_extract_tar(
                good_tar, out_dir, patterns=["*/SSB0001/*.wav"], expected_sha256=good_sha
            )
            self.assertEqual(len(extracted), 1)
            self.assertTrue(extracted[0].resolve().is_relative_to(out_dir.resolve()))

    def test_sanitize_uid_and_memmap_actual_frames_truncation(self):
        for raw_uid in ("../../etc/passwd", "..\\..\\secret", "/abs/path/x", "a....b", "...", ""):
            safe = prepare_seg_v2_data._sanitize_uid(raw_uid)
            self.assertNotIn("/", safe)
            self.assertNotIn("\\", safe)
            self.assertNotIn("..", safe)
            self.assertTrue(len(safe) >= 1)
            self.assertRegex(safe, r"^[A-Za-z0-9_.\-]+$")

        long_uid = "spkA_" + ("x" * 250)
        self.assertLessEqual(len(prepare_seg_v2_data._sanitize_uid(long_uid)), 120)

        with tempfile.TemporaryDirectory(dir="/tmp") as td:
            root = Path(td)
            # BlindEvalCollector path traversal check
            col = prepare_seg_v2_data.BlindEvalCollector(root / "blind")
            wav = _make_speech_wave(0.8)
            phones = [(0.05, 0.20, "p"), (0.20, 0.40, "a"), (0.40, 0.60, "t"), (0.60, 0.75, "i")]
            col.add_utterance_tasks("../../evil_escape", "zh_real", wav, phones, [(0.05, 0.40), (0.40, 0.75)])
            self.assertEqual(len(col.tasks), 1)
            self.assertEqual(col.tasks[0]["wav"], "wavs/evil_escape.wav")
            self.assertFalse((root / "evil_escape.wav").exists())
            self.assertTrue((root / "blind" / "wavs" / "evil_escape.wav").is_file())

            # MemmapShardWriter max_frames cap & exact truncation on finalize()
            mm_dir = root / "mm"
            writer = prepare_seg_v2_data.MemmapShardWriter(mm_dir, "train", max_frames=120)
            ok1 = writer.append_utterance(wav, phones, [(0.05, 0.40), (0.40, 0.75)], "ipa", 0.005, 0.008, "test_c")
            ok2 = writer.append_utterance(wav, phones, [(0.05, 0.40), (0.40, 0.75)], "ipa", 0.005, 0.008, "test_c")
            self.assertTrue(ok1)
            self.assertFalse(ok2)  # 80 + 80 > 120 -> capped cleanly!
            meta = writer.finalize()
            actual = meta["actual_frames"]
            self.assertEqual(actual, meta["total_frames"])
            self.assertGreater(actual, 0)
            self.assertLess(actual, 120)

            for suffix in ("feats", "pbnd", "sbnd", "manner", "attr", "masks"):
                arr = np.load(mm_dir / f"train_{suffix}.npy", mmap_mode="r")
                try:
                    self.assertEqual(arr.shape[0], actual)
                    self.assertTrue(np.all(np.isfinite(arr)))
                finally:
                    if getattr(arr, "_mmap", None) is not None:
                        arr._mmap.close()
                    del arr


class TestBlock7PhoneticsTargetsAndAugment(unittest.TestCase):
    def test_ipa_manner_and_articulatory_mappings(self):
        # 1. Bracketed <...> / [...] non-speech & unknown fallback -> (MANNER_SIL, False)
        for tok in ("[spn]", "<unk>", "[nsn]", "[laughter]", "[cough]", "[breath]", "[noise]", "[music]", "<sil>"):
            self.assertEqual(map_phone_to_manner_checked(tok), (MANNER_SIL, False))
            self.assertEqual(articulatory_map.map_phone_to_articulatory(tok, MANNER_SIL), (0.0, 0.0, 0.0, 0.0, 0.0))
        self.assertEqual(map_phone_to_manner_checked("???"), (MANNER_SIL, False))
        self.assertEqual(map_phone_to_manner_checked("@@@"), (MANNER_SIL, False))

        # 2. Devoicing diacritics (\u0325 & \u030a)
        for dev_stop in ("b̥", "d̥", "g̥", "ɡ̊", "dz̥", "dʒ̥"):
            self.assertEqual(map_phone_to_manner_checked(dev_stop, alphabet="ipa"), (NEEDS_CLOSURE_BURST_SPLIT, True))
            cl_attr = articulatory_map.map_phone_to_articulatory(dev_stop, MANNER_STOP_CL, alphabet="ipa")
            br_attr = articulatory_map.map_phone_to_articulatory(dev_stop, MANNER_BURST_ASP, alphabet="ipa")
            self.assertEqual(cl_attr[0], 0.0)  # voicing == 0.0!
            self.assertEqual(br_attr[0], 0.0)
        for dev_fric in ("z̥", "v̥", "ʒ̊"):
            self.assertEqual(map_phone_to_manner_checked(dev_fric, alphabet="ipa"), (MANNER_FRIC_VL, True))
            self.assertEqual(articulatory_map.map_phone_to_articulatory(dev_fric, MANNER_FRIC_VL, alphabet="ipa")[0], 0.0)
        for dev_nas in ("m̥", "n̥", "ŋ̊"):
            self.assertEqual(map_phone_to_manner_checked(dev_nas, alphabet="ipa"), (MANNER_NASAL, True))
            self.assertEqual(articulatory_map.map_phone_to_articulatory(dev_nas, MANNER_NASAL, alphabet="ipa")[0], 0.0)
        for dev_liq in ("l̥", "ɹ̥"):
            self.assertEqual(map_phone_to_manner_checked(dev_liq, alphabet="ipa"), (MANNER_LIQUID_GLIDE, True))
            self.assertEqual(articulatory_map.map_phone_to_articulatory(dev_liq, MANNER_LIQUID_GLIDE, alphabet="ipa")[0], 0.0)

        # 3. Syllabic nasals (m̩, n̩, ŋ̍) vs non-nasal syllabic consonants (ɹ̩, ɻ̩, z̩)
        for syl_nas in ("m̩", "n̩", "ŋ̍"):
            self.assertEqual(map_phone_to_manner_checked(syl_nas, alphabet="ipa"), (MANNER_NASAL, True))
            self.assertEqual(
                articulatory_map.map_phone_to_articulatory(syl_nas, MANNER_NASAL, alphabet="ipa"),
                (1.0, 0.0, 0.65, 1.0, 0.85),
            )
        for syl_other in ("ɹ̩", "ɻ̩", "z̩", "ʐ̩"):
            self.assertEqual(map_phone_to_manner_checked(syl_other, alphabet="ipa"), (MANNER_VOWEL, True))

        # 4. Glottal stop 'ʔ' vs glottal-onset vowel 'ʔa', plus vowels ᵻ (\u1d7b) and ᵿ (\u1d7f)
        self.assertEqual(map_phone_to_manner_checked("ʔ", alphabet="ipa"), (MANNER_STOP_CL, True))
        self.assertEqual(map_phone_to_manner_checked("ʔː", alphabet="ipa"), (MANNER_STOP_CL, True))
        self.assertEqual(map_phone_to_manner_checked("ʔa", alphabet="ipa"), (MANNER_VOWEL, True))
        self.assertEqual(map_phone_to_manner_checked("\u1d7b", alphabet="ipa"), (MANNER_VOWEL, True))
        self.assertEqual(map_phone_to_manner_checked("\u1d7f", alphabet="ipa"), (MANNER_VOWEL, True))

        # 5. IPA [c], [q] (stops) vs Pinyin c, q (affricates) + "ɬxθχ" affricates
        for sym in ("c", "q"):
            ipa_attr = articulatory_map.map_phone_to_articulatory(sym, MANNER_BURST_ASP, alphabet="ipa")
            py_attr = articulatory_map.map_phone_to_articulatory(sym, MANNER_BURST_ASP, alphabet="pinyin")
            self.assertEqual(ipa_attr, (0.0, 0.65, 0.45, 0.0, 0.05))
            self.assertEqual(py_attr, (0.0, 0.85, 0.50, 0.0, 0.05))
        for affr in ("tɬ", "kx", "tθ", "qχ", "dz̥", "dʒ̥"):
            self.assertEqual(
                articulatory_map.map_phone_to_articulatory(affr, MANNER_BURST_ASP, alphabet="ipa"),
                (0.0, 0.85, 0.50, 0.0, 0.05),
            )

        # 6. English uppercase NG / eng / ŋ left-attaching coda syllabification ("singing": S IH1 NG IH0 NG)
        singing_phones = [
            (0.00, 0.10, "S"),
            (0.10, 0.22, "IH1"),
            (0.22, 0.32, "NG"),
            (0.32, 0.42, "IH0"),
            (0.42, 0.54, "NG"),
        ]
        syls = articulatory_map.derive_syllables_from_ipa_phones(singing_phones, alphabet="arpa")
        self.assertEqual(len(syls), 2)
        self.assertAlmostEqual(syls[0][0], 0.00, places=4)
        self.assertAlmostEqual(syls[0][1], 0.32, places=4)
        self.assertAlmostEqual(syls[1][0], 0.32, places=4)
        self.assertAlmostEqual(syls[1][1], 0.54, places=4)

    def test_build_seg_v2_targets_no_t_burst_leak_and_frame_center_alignment(self):
        # Construct 0.50s (50 frames) waveform with clear stop closure [0.10, 0.16) + HF burst [0.16, 0.22)
        sr = 16000
        pcm = np.zeros(int(0.50 * sr), dtype=np.float32)
        rng = np.random.default_rng(123)
        # Quiet closure in [0.10, 0.16), strong HF burst in [0.16, 0.22), vowel in [0.22, 0.38)
        pcm[int(0.10 * sr) : int(0.16 * sr)] = 1e-4 * rng.standard_normal(int(0.06 * sr)).astype(np.float32)
        pcm[int(0.16 * sr) : int(0.22 * sr)] = 0.35 * rng.standard_normal(int(0.06 * sr)).astype(np.float32)
        t_v = np.arange(int(0.16 * sr), dtype=np.float32) / sr
        pcm[int(0.22 * sr) : int(0.38 * sr)] = 0.30 * np.sin(2.0 * np.pi * 240.0 * t_v)

        phone_segs = [
            (0.00, 0.10, "sil"),
            (0.10, 0.22, "p"),
            (0.22, 0.38, "a"),
            (0.38, 0.50, "sil"),
        ]
        tgts = articulatory_map.build_seg_v2_targets(
            num_frames=50,
            phone_segs=phone_segs,
            pcm_16k=pcm,
            alphabet="ipa",
        )
        # Verify stop was split internally in `manner` into STOP_CL then BURST_ASP
        self.assertIn(MANNER_STOP_CL, set(tgts["manner"][10:16].tolist()))
        self.assertIn(MANNER_BURST_ASP, set(tgts["manner"][16:22].tolist()))
        # Verify internal `t_burst` (~0.16s -> frame 16) is NOT marked in `pbnd`!
        self.assertLess(float(np.max(tgts["pbnd"][15:18])), 1e-3)
        # True boundaries at 0.10s (frame 10), 0.22s (frame 22), 0.38s (frame 38) ARE strong peaks!
        self.assertGreater(float(np.max(tgts["pbnd"][9:11])), 0.85)
        self.assertGreater(float(np.max(tgts["pbnd"][21:23])), 0.85)
        self.assertGreater(float(np.max(tgts["pbnd"][37:39])), 0.85)

        # Verify unlabeled pause gap (ns > e + 0.015) emits BOTH e and ns
        gap_tgts = articulatory_map.build_seg_v2_targets(
            num_frames=50,
            phone_segs=[(0.08, 0.18, "a"), (0.28, 0.40, "m")],
            alphabet="ipa",
        )
        for bnd_f in (8, 18, 28, 40):
            self.assertGreater(float(np.max(gap_tgts["pbnd"][bnd_f - 1 : bnd_f + 1])), 0.85)

        # Verify zero -5 ms left-shift overwrite: boundary at 0.106s (frame 10 center = 0.105s < 0.106s)
        # Frame 10 MUST remain VOWEL ('a'), and NASAL ('m') starts at frame 11!
        align_tgts = articulatory_map.build_seg_v2_targets(
            num_frames=20,
            phone_segs=[(0.000, 0.106, "a"), (0.106, 0.200, "m")],
            alphabet="ipa",
        )
        self.assertEqual(int(align_tgts["manner"][10]), MANNER_VOWEL)
        self.assertEqual(int(align_tgts["manner"][11]), MANNER_NASAL)

    def test_textgrid_escaped_quotes_short_format_and_encodings(self):
        long_tg = '''File type = "ooTextFile"
Object class = "TextGrid"
xmin = 0
xmax = 1.0
tiers? <exists>
size = 1
item []:
    item [1]:
        class = "IntervalTier"
        name = "phones"
        xmin = 0
        xmax = 1.0
        intervals: size = 2
        intervals [1]:
            xmin = 0.0
            xmax = 0.5
            text = "p""h"
        intervals [2]:
            xmin = 0.5
            xmax = 1.0
            text = "你好"
'''
        for enc in ("utf-8-sig", "utf-16", "gb18030"):
            raw_bytes = long_tg.encode(enc)
            tiers = prepare_corpora.parse_textgrid_str(raw_bytes)
            self.assertIn("phones", tiers)
            self.assertEqual(tiers["phones"][0][2], 'p"h')
            self.assertEqual(tiers["phones"][1][2], "你好")

        short_tg = '''File type = "ooTextFile"
Object class = "TextGrid"

0
1.2
<exists>
2
"TextTier"
"tones"
0
1.2
1
0.4
"H*"
"IntervalTier"
"phones"
0
1.2
2
0
0.6
"ts""h"
0.6
1.2
"a"
'''
        s_tiers = prepare_corpora.parse_textgrid_str(short_tg)
        self.assertIn("phones", s_tiers)
        self.assertEqual(len(s_tiers["phones"]), 2)
        self.assertEqual(s_tiers["phones"][0], (0.0, 0.6, 'ts"h'))
        self.assertEqual(s_tiers["phones"][1], (0.6, 1.2, "a"))

    def test_rir_direct_path_zero_drift_and_isfinite_clamping(self):
        # RIR with direct path at d0=45 (amp=0.40 > 0.25) and stronger wall reflection at idx=365 (amp=1.00, +20ms later!)
        rir = np.zeros(800, dtype=np.float32)
        rir[45] = 0.40
        rir[365] = 1.00
        self.assertEqual(augment_seg_v2.find_rir_direct_path_index(rir), 45)
        self.assertEqual(augment_field.find_rir_direct_path_index(rir), 45)

        # Impulse at sample 1600: after zero-delay RIR convolution, first arrival MUST be right at sample 1600!
        x = np.zeros(4000, dtype=np.float32)
        x[1600] = 0.80
        y_seg = augment_seg_v2.apply_rir_zero_delay(x, rir)
        y_fld = augment_field.apply_rir_aligned(x, rir)
        first_seg = int(np.flatnonzero(np.abs(y_seg) > 0.05)[0])
        first_fld = int(np.flatnonzero(np.abs(y_fld) > 0.05)[0])
        self.assertEqual(first_seg, 1600)
        self.assertEqual(first_fld, 1600)

        # Inject NaN / Inf into waveform, noise, and RIR -> outputs must stay 100% finite and within [-0.99, 0.99]
        dirty = _make_speech_wave(0.6)
        dirty[10] = np.nan
        dirty[20] = np.inf
        dirty[30] = -np.inf
        dirty_noise = np.array([np.nan, 0.2, -0.2, np.inf] * 500, dtype=np.float32)
        dirty_rir = rir.copy()
        dirty_rir[100] = np.nan

        rng = np.random.default_rng(2026)
        for _ in range(10):
            out_s, _, _ = augment_seg_v2.augment_seg_v2_utterance(
                dirty, [(0.05, 0.30, "p"), (0.30, 0.55, "a")], [(0.05, 0.55)],
                rng, rir_bank=[dirty_rir], noise_bank=[dirty_noise], strong=True,
            )
            self.assertTrue(np.all(np.isfinite(out_s)))
            self.assertLessEqual(float(np.max(np.abs(out_s))), 0.99 + 1e-6)

            out_f, _, _ = augment_field.augment_utterance(
                dirty, [(0.05, 0.30, "p"), (0.30, 0.55, "a")], [(0.05, 0.55, "pa")],
                rng, noise_pool=[dirty_noise], rir_pool=[dirty_rir],
            )
            self.assertTrue(np.all(np.isfinite(out_f)))
            self.assertLessEqual(float(np.max(np.abs(out_f))), 0.99 + 1e-6)


    def test_end_to_end_main_pipelines_with_blind_out_and_vad_out_dir(self):
        import json

        wav = _make_speech_wave(0.75)
        phones = [(0.05, 0.20, "p"), (0.20, 0.38, "a"), (0.38, 0.55, "m"), (0.55, 0.70, "i")]
        syls = [(0.05, 0.38), (0.38, 0.70)]
        gold_va = [
            {
                "id": f"thchs30_D{s}_{u}",
                "speaker_id": f"D{s}",
                "corpus": "thchs30_zh",
                "alphabet": "ipa",
                "sigma_p": 4.8,
                "sigma_s": 8.0,
                "audio": wav,
                "phones": phones,
                "syllables": syls,
            }
            for s in (4, 6)
            for u in range(2)
        ]
        gold_tr = [
            {
                "id": f"thchs30_A{s}_{u}",
                "speaker_id": f"A{s}",
                "corpus": "thchs30_zh",
                "alphabet": "ipa",
                "sigma_p": 4.8,
                "sigma_s": 8.0,
                "audio": wav,
                "phones": phones,
                "syllables": syls,
            }
            for s in (1, 2)
            for u in range(2)
        ]

        with tempfile.TemporaryDirectory(dir="/tmp") as td:
            root = Path(td)
            seg_out = root / "seg_out"
            blind_dir = root / "blind_work"
            blind_tar = root / "custom_bundle_dir" / "my_blind_bundle.tar.gz"
            work_dir = root / "seg_work"

            class _FakeTeacher(_DummyIpaTeacher):
                def calibrate_on_gold(self, items, max_items=120):
                    return {"calibrated": True, "count": len(items)}

            with (
                mock.patch.object(prepare_seg_v2_data, "load_noise_bank", return_value=[wav]),
                mock.patch.object(prepare_seg_v2_data, "load_thchs30_split", return_value=(gold_tr, gold_va)),
                mock.patch.object(prepare_seg_v2_data, "load_timit_split", return_value=([], [])),
                mock.patch.object(prepare_seg_v2_data, "load_l2arctic_split", return_value=([], [])),
                mock.patch.object(prepare_seg_v2_data, "load_librispeech_mfa_split", return_value=([], [])),
                mock.patch.object(prepare_seg_v2_data, "UniversalIpaTeacher", _FakeTeacher),
                mock.patch.object(prepare_seg_v2_data, "load_cantonese_mdcc_ipa", return_value=([], [], [], [])),
                mock.patch.object(prepare_seg_v2_data, "load_minnan_ipa", return_value=([], [], [], [])),
                mock.patch.object(prepare_seg_v2_data, "load_kespeech_ipa", return_value=([], [], [])),
                mock.patch.object(prepare_seg_v2_data, "add_independent_mms_dialect_syl_tasks", return_value=0),
                mock.patch.object(
                    sys,
                    "argv",
                    [
                        "prepare_seg_v2_data.py",
                        "--smoke",
                        "--aug-copies", "1",
                        "--out-dir", str(seg_out),
                        "--blind-dir", str(blind_dir),
                        "--blind-out", str(blind_tar),
                        "--work-dir", str(work_dir),
                    ],
                ),
            ):
                prepare_seg_v2_data.main()

            self.assertTrue(blind_tar.is_file())
            meta = json.loads((seg_out / "seg2_data_meta.json").read_text(encoding="utf-8"))
            self.assertEqual(meta["blind_eval"]["tar_path"], str(blind_tar))
            self.assertGreater(meta["train"]["actual_frames"], 0)
            self.assertGreater(meta["val"]["actual_frames"], 0)
            # Calibration only saw val_items (1 speaker = 2 items), NOT all 4 va items!
            self.assertEqual(meta["teacher_calibration"]["count"], 2)

            # Also test prepare_vad_v2_data.main() with --out-dir
            vad_out = root / "vad_out_via_alias"

            class _TinySilero:
                def to(self, _d):
                    return self

                def eval(self):
                    return self

                def reset_states(self):
                    pass

                def __call__(self, x_c, _sr):
                    return torch.full((x_c.shape[0],), 0.1, dtype=torch.float32)

            vad_gold_tr = [dict(it, syllables=[(0.05, 0.38, "pa"), (0.38, 0.70, "mi")]) for it in gold_tr]
            vad_gold_va = [dict(it, syllables=[(0.05, 0.38, "pa"), (0.38, 0.70, "mi")]) for it in gold_va[:2]]

            with (
                mock.patch.object(prepare_vad_v2_data, "load_silero_vad_model", return_value=_TinySilero()),
                mock.patch.object(prepare_vad_v2_data, "load_thchs30_hf", return_value=(vad_gold_tr, vad_gold_va, {})),
                mock.patch.object(prepare_vad_v2_data, "load_timit_hf", return_value=([], [], {})),
                mock.patch.object(prepare_vad_v2_data, "load_l2arctic_zips", return_value=([], [], {})),
                mock.patch.object(prepare_vad_v2_data, "load_librispeech_mfa_hf", return_value=([], [], {})),
                mock.patch.object(prepare_vad_v2_data, "load_unaligned_dialects_multilingual", return_value=([], [])),
                mock.patch.object(prepare_vad_v2_data, "load_real_music_and_noise_pools", return_value=([wav, wav * 0.5], [wav])),
                mock.patch.object(prepare_vad_v2_data, "load_real_rirs", return_value=[np.array([1.0, 0.1], dtype=np.float32) for _ in range(3)]),
                mock.patch.object(sys, "argv", ["prepare_vad_v2_data.py", "--out-dir", str(vad_out)]),
            ):
                prepare_vad_v2_data.main()

            vad_manifest = json.loads((vad_out / "vad2_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(vad_manifest["music_train"], 1)
            self.assertEqual(vad_manifest["music_val"], 1)
            self.assertEqual(vad_manifest["noise_train"], 1)
            self.assertEqual(vad_manifest["noise_val"], 0)


if __name__ == "__main__":
    unittest.main()
