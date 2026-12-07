"""
Comprehensive regression test suite for Block 7 training, multi-stage INT8 QAT,
dialect/wordlist fine-tuning, Colab scripts, dependency constraints, and spec CLI parity.

All temporary files are strictly confined to the platform temp directory (`tempfile.gettempdir()`) and cleaned up automatically.
"""
from __future__ import annotations

import ast
import os
import re
import stat
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Dict, Set

import numpy as np
import soundfile as sf
import torch
from torch.utils.data import DataLoader

TRAIN_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = TRAIN_DIR.parent.parent
if str(TRAIN_DIR) not in sys.path:
    sys.path.insert(0, str(TRAIN_DIR))

import finetune_dialect as ft_dia
import finetune_vad_v2_wordlist as ft_vad
import train_qat
import train_seg_v2
import train_vad_v2
from export_seg_v2_tgnn import load_seg_v2_tgnn_bytes
from export_vad_v2_tgnn import load_vad_v2_tgnn_bytes
from model.features_ref_v2 import FEATURE_DIM_V2
from model.seg_net_v2 import SegNetV2, quantize_folded_seg_v2
from model.vad_net_v2 import VadNetV2, quantize_folded_vad_v2

SEG_TGNN_MAX_BYTES = 4_900_000  # <= 4.9 MB hard cap inside 5 MB model budget


def _create_mini_seg2_memmap_dir(root: Path, n_train: int = 8, n_val: int = 4) -> None:
    rng = np.random.default_rng(1234)
    for prefix, n_utts, u_len_range in [
        ("train", n_train, (120, 210)),  # < 400 frames so dual-utterance concat + 10..25 gap triggers!
        ("val", n_val, (160, 240)),
    ]:
        lengths = [int(rng.integers(u_len_range[0], u_len_range[1])) for _ in range(n_utts)]
        spans = np.zeros((n_utts, 2), dtype=np.int64)
        cur = 0
        for i, L in enumerate(lengths):
            spans[i] = [cur, cur + L]
            cur += L
        tot = cur

        feats = rng.normal(0.15, 0.25, size=(tot, FEATURE_DIM_V2)).astype(np.float32)
        feats[:, 32] = np.clip(rng.uniform(0.02, 0.65, size=(tot,)), 0.0, 1.0)
        feats[:, 34] = rng.uniform(-0.80, 0.10, size=(tot,)).astype(np.float32)
        feats[:, 45] = np.clip(rng.uniform(0.0, 0.9, size=(tot,)), 0.0, 1.0)

        pbnd = np.zeros((tot, 2), dtype=np.float32)
        sbnd = np.zeros((tot,), dtype=np.float32)
        pbnd[::25, 0] = 1.0
        sbnd[::50] = 1.0
        manner = rng.integers(0, 8, size=(tot,), dtype=np.uint8)
        attr = rng.uniform(0.0, 1.0, size=(tot, 5)).astype(np.float32)
        masks = np.ones((tot, 4), dtype=np.uint8)

        np.save(root / f"{prefix}_feats.npy", feats)
        np.save(root / f"{prefix}_pbnd.npy", pbnd)
        np.save(root / f"{prefix}_sbnd.npy", sbnd)
        np.save(root / f"{prefix}_manner.npy", manner)
        np.save(root / f"{prefix}_attr.npy", attr)
        np.save(root / f"{prefix}_masks.npy", masks)
        np.save(root / f"{prefix}_spans.npy", spans)


def _create_mini_vad2_shard_dir(root: Path) -> None:
    rng = np.random.default_rng(5678)
    sr = 16000
    for split in ("train", "val"):
        n_utts = 6
        u_samples = sr * 2  # 2.0 s
        u_frames = 200
        audios = []
        ys = []
        ms = []
        corpora = []
        a_off = [0]
        f_off = [0]
        for i in range(n_utts):
            t = np.arange(u_samples, dtype=np.float64) / sr
            a = (rng.standard_normal(u_samples) * 0.001).astype(np.float64)
            a[3200:12800] += 0.25 * np.sin(2 * np.pi * (160.0 + 20.0 * i) * t[3200:12800])
            y = np.zeros((u_frames, 3), dtype=np.uint8)
            y[20:80, 0] = 1
            y[20:26, 1] = 1
            y[45:49, 2] = 1
            m = np.ones((u_frames, 3), dtype=np.uint8)
            if i % 2 == 1:
                m[:, 1:3] = 0
                corpora.append("mdcc_yue")
            else:
                corpora.append("thchs30")
            audios.append(a.astype(np.float32))
            ys.append(y)
            ms.append(m)
            a_off.append(a_off[-1] + u_samples)
            f_off.append(f_off[-1] + u_frames)

        np.save(root / f"speech_{split}_audio.npy", np.concatenate(audios))
        np.save(root / f"speech_{split}_y.npy", np.concatenate(ys, axis=0))
        np.save(root / f"speech_{split}_mask.npy", np.concatenate(ms, axis=0))
        np.savez(
            root / f"speech_{split}_meta.npz",
            a_off=np.array(a_off, dtype=np.int64),
            f_off=np.array(f_off, dtype=np.int64),
            corpora=np.array(corpora),
        )

        for pool_name, length in [("music", sr * 3), ("noise", sr * 3), ("rir", 2000)]:
            waves = []
            off = [0]
            for _ in range(3):
                if pool_name == "rir":
                    w = np.zeros((length,), dtype=np.float32)
                    w[0] = 1.0
                else:
                    w = (rng.standard_normal(length) * 0.05).astype(np.float32)
                waves.append(w)
                off.append(off[-1] + length)
            np.save(root / f"{pool_name}_{split}_audio.npy", np.concatenate(waves))
            np.save(root / f"{pool_name}_{split}_off.npy", np.array(off, dtype=np.int64))


def _make_four_syllable_wav(sr: int = 16000, stereo_egg: bool = False, seed: int = 42):
    """Synthesize a crisp 2.0 s 4-syllable waveform with clear C+V acoustic transitions."""
    rng = np.random.default_rng(seed)
    n = sr * 2
    pcm = (rng.standard_normal(n) * 0.0006).astype(np.float64)
    syls = [(0.20, 0.50, "pa1"), (0.62, 0.92, "ta1"), (1.04, 1.34, "ka1"), (1.46, 1.78, "sa1")]
    for idx, (s, e, _lbl) in enumerate(syls):
        i0, i1 = int(s * sr), int(e * sr)
        im = i0 + int(0.055 * sr)
        w = rng.standard_normal(im - i0)
        pcm[i0:im] += (w - 0.90 * np.roll(w, 1)) * 0.14
        tv = np.arange(i1 - im) / sr
        f0 = 150.0 + 25.0 * idx
        pcm[im:i1] += (
            0.32 * np.sin(2 * np.pi * f0 * tv)
            + 0.16 * np.sin(2 * np.pi * 2 * f0 * tv)
            + 0.09 * np.sin(2 * np.pi * 3 * f0 * tv)
        )
    mic = np.clip(pcm, -0.95, 0.95).astype(np.float32)
    if not stereo_egg:
        return mic, syls
    # Pure low-pass glottal EGG waveform (zero DC offset, purely <450 Hz glottal harmonics)
    t_all = np.arange(n, dtype=np.float64) / sr
    egg = (0.30 * np.sin(2 * np.pi * 145.0 * t_all) + 0.10 * np.sin(2 * np.pi * 290.0 * t_all)).astype(np.float32)
    stereo = np.stack([mic, egg], axis=1)
    return stereo, syls


def _format_short_textgrid_with_offset(
    syls: list[tuple[float, float, str]],
    dur: float = 2.0,
    offset: float = 100.0,
    tier_name: str = "音节",
) -> str:
    """Build a Praat Short TextGrid string with non-zero `xmin = offset`."""
    ivs = []
    cur = 0.0
    for s, e, lbl in syls:
        if s > cur + 1e-4:
            ivs.append((offset + cur, offset + s, ""))
        ivs.append((offset + s, offset + e, lbl))
        cur = e
    if dur > cur + 1e-4:
        ivs.append((offset + cur, offset + dur, ""))

    lines = [
        'File type = "ooTextFile"',
        'Object class = "TextGrid"',
        "",
        f"{offset:.4f}",
        f"{offset + dur:.4f}",
        "<exists>",
        "1",
        '"IntervalTier"',
        f'"{tier_name}"',
        f"{offset:.4f}",
        f"{offset + dur:.4f}",
        f"{len(ivs)}",
    ]
    for ts, te, lbl in ivs:
        esc = lbl.replace('"', '""')
        lines.extend([f"{ts:.4f}", f"{te:.4f}", f'"{esc}"'])
    return "\n".join(lines) + "\n"


class TestBlock7TrainFinetune(unittest.TestCase):
    def test_01_memmap_seg_dataset_multiworker_uniqueness_bridge_and_train_seg_v2(self):
        with tempfile.TemporaryDirectory(prefix="b7_test_seg2_", ignore_cleanup_errors=(os.name == "nt")) as td:
            data_dir = Path(td) / "data"
            out_dir = Path(td) / "out"
            out_active = Path(td) / "out_active"
            data_dir.mkdir(parents=True)

            _create_mini_seg2_memmap_dir(data_dir, n_train=8, n_val=4)
            ds = train_seg_v2.MemmapSegWindowDataset(
                data_dir, "train", win_frames=320, samples_per_epoch=16, is_train=True, seed=2026
            )
            self.assertFalse(hasattr(ds, "rng"), "Stateful shared self.rng must be removed")

            loader = DataLoader(ds, batch_size=2, shuffle=False, num_workers=2)
            epoch_hashes: Dict[int, list[bytes]] = {}
            found_bridge = False

            for ep in (1, 2, 3):
                ds.set_epoch(ep)
                win_sigs: list[bytes] = []
                for xb, _pb, _sb, _mb, _ab, mskb in loader:
                    for b in range(xb.shape[0]):
                        arr = xb[b].numpy()
                        msk = mskb[b].numpy()
                        win_sigs.append(arr.tobytes())
                        unmasked = msk[:, 0] < 0.5
                        if np.any(unmasked):
                            found_bridge = True
                            bridge_frames = arr[unmasked]
                            self.assertGreater(
                                float(np.std(bridge_frames)),
                                1e-4,
                                "Silence bridge must not be an artificial all-zero tensor",
                            )
                            self.assertTrue(
                                np.all(bridge_frames[:, 45] == 0.0),
                                "Silence bridge voicing channel ch[45] should be 0.0",
                            )
                self.assertEqual(
                    len(set(win_sigs)),
                    len(win_sigs),
                    f"Duplicate windows detected across workers in epoch {ep}",
                )
                epoch_hashes[ep] = win_sigs

            self.assertTrue(found_bridge, "Expected dual-utterance silence bridge frames to be exercised")
            all_sigs = epoch_hashes[1] + epoch_hashes[2] + epoch_hashes[3]
            self.assertEqual(
                len(set(all_sigs)),
                len(all_sigs),
                "Duplicate windows detected across epochs after set_epoch()",
            )

            # Verify SegStageBScaleBiasRefiner locks q_int8 while producing non-zero scale/bias grads
            m_seg = SegNetV2(hidden_dim=32, exp_dim=64, se_mid=8, dilations=(1, 2), skip_block_idx=0, dropout=0.0).fold_bn_copy()
            _, sc_init, _, q_init = quantize_folded_seg_v2(m_seg)
            seg_ref = train_seg_v2.SegStageBScaleBiasRefiner(m_seg)
            xb_dummy = torch.randn(2, 40, FEATURE_DIM_V2)
            lg, trk = seg_ref(xb_dummy, return_trunk=True)
            loss = (lg ** 2).mean() + 0.1 * (trk ** 2).mean()
            loss.backward()
            for p_ls, p_bi in zip(seg_ref.log_scales, seg_ref.biases):
                self.assertIsNotNone(p_ls.grad)
                self.assertIsNotNone(p_bi.grad)
                self.assertGreater(float(p_ls.grad.abs().sum().item()), 0.0)
                self.assertGreater(float(p_bi.grad.abs().sum().item()), 0.0)
            opt_sb = torch.optim.AdamW(seg_ref.parameters(), lr=1e-2)
            opt_sb.step()
            m_seg_after = m_seg.fold_bn_copy()
            seg_ref.write_back(m_seg_after)
            _, sc_after, _, q_after = quantize_folded_seg_v2(m_seg_after)
            self.assertTrue(np.array_equal(q_init, q_after), "Seg Stage B must preserve exact discrete q_int8 grid")
            self.assertGreater(float(np.max(np.abs(sc_init - sc_after))), 1e-6)

            # Verify active FP32 + Stage A (shallow freeze) + Stage B run on run_train_seg_v2
            args_act = train_seg_v2.build_arg_parser().parse_args([
                "--data-dir", str(data_dir),
                "--out-dir", str(out_active),
                "--epochs", "1",
                "--qat-epochs", "1",
                "--stage-b-epochs", "1",
                "--freeze-shallow",
                "--batch-size", "4",
                "--samples-per-epoch", "4",
                "--win-frames", "120",
                "--num-workers", "0",
            ])
            sum_act = train_seg_v2.run_train_seg_v2(args_act)
            self.assertGreater(sum_act["tgnn_bytes"], 64)
            self.assertLessEqual(sum_act["tgnn_bytes"], SEG_TGNN_MAX_BYTES)
            self.assertEqual({h["stage"] for h in sum_act["history"]}, {"fp32", "qat_stage_a", "qat_stage_b"})

            # Verify 0-epoch safety on run_train_seg_v2
            args_zero = train_seg_v2.build_arg_parser().parse_args([
                "--data-dir", str(data_dir),
                "--out-dir", str(out_dir),
                "--epochs", "0",
                "--qat-epochs", "0",
                "--stage-b-epochs", "0",
                "--batch-size", "4",
                "--samples-per-epoch", "8",
                "--win-frames", "120",
                "--num-workers", "0",
            ])
            summary = train_seg_v2.run_train_seg_v2(args_zero)
            self.assertGreater(summary["tgnn_bytes"], 64)
            self.assertLessEqual(summary["tgnn_bytes"], SEG_TGNN_MAX_BYTES)
            ckpt = torch.load(out_dir / "tgrid-seg-2.0.pt", map_location="cpu", weights_only=True)
            self.assertIn("state_dict", ckpt)

    def test_02_train_vad_v2_stage_abc_locked_int8_zero_epochs_and_weights_only(self):
        torch.manual_seed(99)
        m_vad = VadNetV2(dropout=0.0)
        m_vad = train_vad_v2._fold_vad_model_copy(m_vad)
        _, sc_before, _, q_before = quantize_folded_vad_v2(m_vad)

        refiner = train_vad_v2.VadStageBScaleBiasRefiner(m_vad)
        opt = torch.optim.AdamW(refiner.parameters(), lr=5e-3)
        xb = torch.randn(2, 80, FEATURE_DIM_V2)
        yb = torch.zeros(2, 80, 3)
        yb[:, 20:50, 0] = 1.0
        mb = torch.ones(2, 80, 3)
        nb = torch.tensor([0.0, 1.0])

        opt.zero_grad()
        loss0, _ = train_vad_v2.compute_vad_v2_loss(refiner(xb), yb, mb, nb)
        loss0.backward()

        ls_grad_norms = [float(p.grad.abs().sum().item()) for p in refiner.log_scales if p.grad is not None]
        bi_grad_norms = [float(p.grad.abs().sum().item()) for p in refiner.biases if p.grad is not None]
        self.assertEqual(len(ls_grad_norms), 21)
        self.assertEqual(len(bi_grad_norms), 21)
        self.assertTrue(all(g > 0.0 for g in ls_grad_norms), f"Zero log_scale grad found: {ls_grad_norms}")
        self.assertTrue(all(g > 0.0 for g in bi_grad_norms), f"Zero bias grad found: {bi_grad_norms}")
        opt.step()

        cand = train_vad_v2._fold_vad_model_copy(m_vad)
        refiner.write_back(cand)
        _, sc_after, _, q_after = quantize_folded_vad_v2(cand)
        self.assertTrue(
            np.array_equal(q_before, q_after),
            "Stage B refinement MUST keep discrete q_int8 100% unchanged!",
        )
        self.assertGreater(float(np.max(np.abs(sc_before - sc_after))), 1e-6)

        with tempfile.TemporaryDirectory(
            dir=tempfile.gettempdir(),
            prefix="b7_test_vad2_",
            ignore_cleanup_errors=(os.name == "nt"),
        ) as td:
            data_dir = Path(td) / "vad_data"
            out_dir = Path(td) / "vad_out"
            custom_tgnn = Path(td) / "custom" / "my-vad.tgnn"
            data_dir.mkdir(parents=True)
            _create_mini_vad2_shard_dir(data_dir)

            args_full = train_vad_v2.build_arg_parser().parse_args([
                "--data-dir", str(data_dir),
                "--out-dir", str(out_dir),
                "--out-tgnn", str(custom_tgnn),
                "--batch-size", "2",
                "--samples-per-epoch", "4",
                "--precompute-windows", "0",
                "--fp32-epochs", "1",
                "--qat-epochs", "1",
                "--stage-b-epochs", "1",
                "--stage-c-epochs", "1",
                "--workers", "0",
                "--val-windows", "4",
            ])
            log_full = train_vad_v2.run_train_vad_v2(args_full)
            self.assertTrue(custom_tgnn.exists())
            self.assertEqual(custom_tgnn.stat().st_size, 194676)
            stages_seen = {h["stage"] for h in log_full["history"]}
            self.assertEqual(stages_seen, {"fp32", "qat_stage_a", "qat_stage_b", "qat_stage_c"})

            pt_ckpt = torch.load(out_dir / "tgrid-vad-1.0.pt", map_location="cpu", weights_only=True)
            self.assertIn("state_dict", pt_ckpt)
            self.assertIn("temperatures", pt_ckpt)
            self.assertTrue(all(isinstance(t, float) for t in pt_ckpt["temperatures"]))

            out_zero = Path(td) / "vad_zero"
            args_zero = train_vad_v2.build_arg_parser().parse_args([
                "--data-dir", str(data_dir),
                "--out-dir", str(out_zero),
                "--batch-size", "2",
                "--samples-per-epoch", "4",
                "--precompute-windows", "0",
                "--fp32-epochs", "0",
                "--qat-epochs", "0",
                "--stage-b-epochs", "0",
                "--stage-c-epochs", "0",
                "--workers", "0",
                "--val-windows", "4",
            ])
            log_zero = train_vad_v2.run_train_vad_v2(args_zero)
            self.assertEqual(log_zero["file_bytes"], 194676)

    def test_03_finetune_dialect_real_seg2_tgnn_2samples_utf16_short_xmin100_syl_only(self):
        real_seg2 = REPO_ROOT / "crates" / "tg-core" / "src" / "nn" / "weights" / "tgrid-seg-2.0.tgnn"
        self.assertTrue(real_seg2.exists(), f"Missing official weight: {real_seg2}")

        with tempfile.TemporaryDirectory(
            dir=tempfile.gettempdir(),
            prefix="b7_test_ft_dia_",
            ignore_cleanup_errors=(os.name == "nt"),
        ) as td:
            corpus_dir = Path(td) / "mini_dialect"
            corpus_dir.mkdir(parents=True)
            out_tgnn = Path(td) / "out" / "dialect_seg2.tgnn"

            # Sample 1: Mono WAV + UTF-16 Short TextGrid with xmin=100.0, syllable-only tier
            wav1, syls1 = _make_four_syllable_wav(sr=16000, stereo_egg=False, seed=101)
            sf.write(str(corpus_dir / "utt01.wav"), wav1, 16000)
            tg1_txt = _format_short_textgrid_with_offset(syls1, dur=2.0, offset=100.0, tier_name="音节")
            (corpus_dir / "utt01.TextGrid").write_bytes(tg1_txt.encode("utf-16"))

            # Sample 2: Stereo Audio + pure low-pass EGG WAV + UTF-16BE Short TextGrid with xmin=250.0
            wav2, syls2 = _make_four_syllable_wav(sr=16000, stereo_egg=True, seed=202)
            mono_check, used_ch1 = ft_dia.select_mono_channel(wav2, 16000)
            self.assertTrue(used_ch1, "Stereo microphone + low-pass EGG must select Channel 1 only")
            np.testing.assert_allclose(mono_check, wav2[:, 0], atol=1e-6)

            sf.write(str(corpus_dir / "utt02.wav"), wav2, 16000, subtype="FLOAT")
            tg2_txt = _format_short_textgrid_with_offset(syls2, dur=2.0, offset=250.0, tier_name="汉字")
            (corpus_dir / "utt02.TextGrid").write_bytes(b"\xfe\xff" + tg2_txt.encode("utf-16-be"))

            args = ft_dia.build_arg_parser().parse_args([
                "--input", str(corpus_dir),
                "--output", str(out_tgnn),
                "--base-model", str(real_seg2),
                "--epochs", "2",
                "--aug-copies", "1",
                "--batch-size", "4",
                "--lr", "2e-4",
            ])
            res = ft_dia.run_finetune_dialect(args)

            self.assertTrue(res["is_v2"])
            self.assertTrue(out_tgnn.exists())
            raw_out = out_tgnn.read_bytes()
            self.assertGreater(len(raw_out), 64)
            self.assertLessEqual(len(raw_out), SEG_TGNN_MAX_BYTES)
            specs, _sc, _bi, _wi8 = load_seg_v2_tgnn_bytes(raw_out)
            self.assertEqual(len(specs), 32)
            self.assertGreater(
                res["after_metrics"]["syl_bnd_f1_20ms"],
                0.0,
                f"Expected syl_bnd_f1_20ms > 0 on syllable-only non-zero xmin corpus, got {res['after_metrics']}",
            )

            # Also verify 1-sample few-shot self-eval does not crash
            single_dir = Path(td) / "single_dialect"
            single_dir.mkdir(parents=True)
            sf.write(str(single_dir / "only1.wav"), wav1, 16000)
            (single_dir / "only1.TextGrid").write_bytes(tg1_txt.encode("utf-16"))
            out_single = Path(td) / "out_single.tgnn"
            res_single = ft_dia.run_finetune_dialect(
                ft_dia.build_arg_parser().parse_args([
                    "--input", str(single_dir),
                    "--output", str(out_single),
                    "--base-model", str(real_seg2),
                    "--epochs", "1",
                    "--aug-copies", "0",
                ])
            )
            self.assertGreater(res_single["tgnn_bytes"], 64)
            self.assertLessEqual(res_single["tgnn_bytes"], SEG_TGNN_MAX_BYTES)
            self.assertGreater(res_single["after_metrics"]["syl_bnd_f1_20ms"], 0.0)

            # Verify padded dummy frames receive strictly 0.0 gradient/loss in kd_anchor_loss_v2 & kd_anchor_loss
            s_lg = torch.randn(1, 20, 16, requires_grad=True)
            t_lg = torch.randn(1, 20, 16)
            msk = torch.zeros(1, 20, 4)
            fvm = torch.zeros(1, 20)
            fvm[:, :8] = 1.0
            kd_loss = ft_dia.kd_anchor_loss_v2(s_lg, t_lg, msk, frame_valid_mask=fvm)
            kd_loss.backward()
            self.assertEqual(
                float(s_lg.grad[:, 8:, :].abs().max().item()),
                0.0,
                "Right-padded dummy frames must have strictly 0.0 KD gradient!",
            )
            self.assertGreater(float(s_lg.grad[:, :8, :].abs().sum().item()), 0.0)

            # Verify GB18030 encoding + multi-line escaped quotes + duplicate tier merging
            gb_tg = Path(td) / "gb_dup.TextGrid"
            gb_content = (
                'File type = "ooTextFile"\nObject class = "TextGrid"\nxmin = 0\nxmax = 1.0\n'
                'tiers? <exists>\nsize = 2\nitem []:\n'
                '  item [1]:\n    class = "IntervalTier"\n    name = "汉字"\n    xmin = 0\n    xmax = 1.0\n'
                '    intervals: size = 2\n'
                '    intervals [1]:\n      xmin = 0\n      xmax = 0.5\n      text = "你""好\n行二"\n'
                '    intervals [2]:\n      xmin = 0.5\n      xmax = 1.0\n      text = ""\n'
                '  item [2]:\n    class = "IntervalTier"\n    name = "汉字"\n    xmin = 0\n    xmax = 1.0\n'
                '    intervals: size = 2\n'
                '    intervals [1]:\n      xmin = 0\n      xmax = 0.5\n      text = ""\n'
                '    intervals [2]:\n      xmin = 0.5\n      xmax = 1.0\n      text = "世界"\n'
            )
            gb_tg.write_bytes(gb_content.encode("gb18030"))
            parsed_gb = ft_dia.read_textgrid_file(gb_tg)
            self.assertIn("汉字", parsed_gb)
            self.assertEqual(len(parsed_gb["汉字"]), 2)
            self.assertEqual(parsed_gb["汉字"][0][2], '你"好\n行二')
            self.assertEqual(parsed_gb["汉字"][1][2], "世界")

    def test_04_finetune_vad_v2_wordlist_real_vad_tgnn_smoke_and_pt_roundtrip(self):
        real_vad = REPO_ROOT / "crates" / "tg-core" / "src" / "nn" / "weights" / "tgrid-vad-1.0.tgnn"
        self.assertTrue(real_vad.exists(), f"Missing official weight: {real_vad}")

        with tempfile.TemporaryDirectory(
            dir=tempfile.gettempdir(),
            prefix="b7_test_ft_vad_",
            ignore_cleanup_errors=(os.name == "nt"),
        ) as td:
            out1 = Path(td) / "ft_from_tgnn"
            args1 = ft_vad.build_arg_parser().parse_args([
                "--base-model", str(real_vad),
                "--out-dir", str(out1),
                "--epochs", "2",
                "--batch-size", "4",
                "--train-windows", "8",
                "--val-windows", "4",
                "--smoke-test",
            ])
            res1 = ft_vad.run_finetune_vad_v2_wordlist(args1)
            tgnn1 = Path(res1["tgnn_path"])
            self.assertTrue(tgnn1.exists())
            raw1 = tgnn1.read_bytes()
            self.assertEqual(len(raw1), 194676)
            specs, _sc, _bi, _wi8 = load_vad_v2_tgnn_bytes(raw1)
            self.assertEqual(len(specs), 13)

            pt1 = out1 / "tgrid-vad-1.0.pt"
            ckpt1 = torch.load(pt1, map_location="cpu", weights_only=True)
            self.assertIn("temperatures", ckpt1)

            # Round-trip from .pt checkpoint with epochs=0 (tests temperature restoration + 0-epoch safety)
            out2 = Path(td) / "ft_from_pt_zero"
            args2 = ft_vad.build_arg_parser().parse_args([
                "--base-model", str(pt1),
                "--out-dir", str(out2),
                "--epochs", "0",
                "--train-windows", "4",
                "--val-windows", "4",
                "--smoke-test",
            ])
            res2 = ft_vad.run_finetune_vad_v2_wordlist(args2)
            self.assertEqual(res2["tgnn_bytes"], 194676)

    def test_05_docs_and_colab_scripts_cli_flags_match_argparse_100pct(self):
        script_parsers: Dict[str, Set[str]] = {
            "train_seg_v2.py": set(train_seg_v2.build_arg_parser()._option_string_actions.keys()),
            "train_vad_v2.py": set(train_vad_v2.build_arg_parser()._option_string_actions.keys()),
            "finetune_dialect.py": set(ft_dia.build_arg_parser()._option_string_actions.keys()),
            "finetune_vad_v2_wordlist.py": set(ft_vad.build_arg_parser()._option_string_actions.keys()),
        }

        for rel_py in [
            "train_qat.py",
            "export_seg_v2_tgnn.py",
            "export_vad_v2_tgnn.py",
            "dataset/prepare_seg_v2_data.py",
            "dataset/prepare_vad_v2_data.py",
            "dataset/prepare_corpora.py",
        ]:
            py_path = TRAIN_DIR / rel_py
            tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=str(py_path))
            opts: Set[str] = {"-h", "--help"}
            for node in ast.walk(tree):
                if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "add_argument":
                    for arg in node.args:
                        if isinstance(arg, ast.Constant) and isinstance(arg.value, str) and arg.value.startswith("-"):
                            opts.add(arg.value)
            script_parsers[Path(rel_py).name] = opts

        targets = [
            REPO_ROOT / "docs" / "ACOUSEG_MODEL_SPEC.md",
            REPO_ROOT / "docs" / "VAD_MODEL_SPEC.md",
            TRAIN_DIR / "README.md",
            TRAIN_DIR / "VAD_V2_FINETUNE_SPEC.md",
            TRAIN_DIR / "run_colab_seg_v2.sh",
            TRAIN_DIR / "run_colab_vad_v2.sh",
            TRAIN_DIR / "run_colab_pipeline.sh",
        ]

        checked_invocations = 0
        for doc_path in targets:
            self.assertTrue(doc_path.exists(), f"Missing target file: {doc_path}")
            raw_text = doc_path.read_text(encoding="utf-8")
            joined = re.sub(r"\\\s*\n", " ", raw_text)
            for line in joined.splitlines():
                stripped = line.strip()
                if stripped.startswith("#"):
                    continue
                for script_name, valid_flags in script_parsers.items():
                    m = re.search(rf"(?:python3?\s+[^\s`|]*?)?\b{re.escape(script_name)}\b(.*)$", stripped)
                    if not m:
                        continue
                    tail = m.group(1)
                    if stripped.startswith(("python", "EXTRA_PREP_ARGS", "bash")):
                        tail = tail.split(" #")[0]
                    else:
                        continue
                    used_flags = re.findall(r"(?<![\w/])(--[a-zA-Z0-9][a-zA-Z0-9_-]*)", tail)
                    for fl in used_flags:
                        self.assertIn(
                            fl,
                            valid_flags,
                            f"CLI flag {fl!r} used for {script_name} in {doc_path.name} is NOT in its argparse {sorted(valid_flags)}!\nLine: {stripped}",
                        )
                    checked_invocations += 1

        self.assertGreaterEqual(checked_invocations, 12, "Expected at least 12 verified CLI invocations across docs & scripts")

        # Verify Python code blocks in VAD_V2_FINETUNE_SPEC.md compile cleanly as valid Python AST
        ft_spec_txt = (TRAIN_DIR / "VAD_V2_FINETUNE_SPEC.md").read_text(encoding="utf-8")
        py_blocks = re.findall(r"```python\n(.*?)```", ft_spec_txt, flags=re.DOTALL)
        self.assertGreaterEqual(len(py_blocks), 1)
        for blk in py_blocks:
            ast.parse(blk, filename="VAD_V2_FINETUNE_SPEC.md")

        # Ensure prepare_seg_v2_data.py supports --blind-out and prepare_vad_v2_data.py supports both --work-dir and --out-dir
        self.assertIn("--blind-out", script_parsers["prepare_seg_v2_data.py"])
        self.assertIn("--work-dir", script_parsers["prepare_vad_v2_data.py"])
        self.assertIn("--out-dir", script_parsers["prepare_vad_v2_data.py"])

        # Verify executable permission bits (0755 / S_IXUSR) on all Colab shell scripts on POSIX hosts
        # (Note: Windows NTFS does not track POSIX execute bits on .sh files; git index tracks 100755.)
        if os.name != "nt":
            for sh_name in ("run_colab_seg_v2.sh", "run_colab_vad_v2.sh", "run_colab_pipeline.sh"):
                mode = (TRAIN_DIR / sh_name).stat().st_mode
                self.assertTrue(bool(mode & stat.S_IXUSR), f"{sh_name} must have executable permission bit (chmod +x)")

        # Verify run_colab_vad_v2.sh does not hardcode bare `df -h /content`
        vad_sh = (TRAIN_DIR / "run_colab_vad_v2.sh").read_text(encoding="utf-8")
        self.assertNotIn("df -h /content", vad_sh)

        # Verify requirements.txt & .gitignore rules
        reqs = (TRAIN_DIR / "requirements.txt").read_text(encoding="utf-8")
        self.assertIn("transformers>=4.40.0,<5.0.0", reqs)
        self.assertIn("silero-vad>=5.1", reqs)
        self.assertIn("datasets>=2.18.0,<4.0.0", reqs)

        gitignore = (REPO_ROOT / ".gitignore").read_text(encoding="utf-8")
        for pat in ("**/*.fp16", "**/*.u8", "**/*.npy"):
            self.assertIn(pat, gitignore)


if __name__ == "__main__":
    unittest.main(verbosity=2)
