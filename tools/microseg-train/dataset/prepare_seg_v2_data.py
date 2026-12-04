"""
Zero-OOM streaming dataset builder for `TGrid-Seg 2.0` (`~714 KiB` INT8 `.tgnn v2`):
  - Layer 1 (Gold 10 ms): THCHS-30 (zh, spk-disjoint), TIMIT (en, train/test),
    L2-ARCTIC v5.0 (en_l2, spk-disjoint), LibriSpeech MFA (en, train_clean_100 / dev_clean)
  - Layer 2 (Unbiased IPA Teacher on Chinese Dialects — ZERO pypinyin, ZERO diphthong collapse!):
    `facebook/wav2vec2-lv-60-espeak-cv-ft` (GPU FP16 batched, latency-calibrated on gold val,
    refined by 5 ms acoustic spectral-change snapping within ±22 ms):
      - Cantonese MDCC (`ming030890/mdcc`, train vs disjoint val/blind)
      - Taiwanese Hokkien / Minnan (`jiyuntu/common_voice_minnan` + `sarahwei/Taiwanese-Minnan-Sutiau`, speaker-disjoint)
      - KeSpeech Regional Dialects (`TwinkStart/KeSpeech`, strictly holding out unseen dialect regions!)
  - Layer 3 (Cross-Lingual Phonetic Diversity via IPA Teacher):
      - Vietnamese VIVOS (`ademax/vivos-vie-speech2text`, speaker-disjoint)
      - French / German / Spanish MLS (`facebook/multilingual_librispeech`)
  - Anti-timbre-bias augmentation (2x augmented views + 1x clean/mild-EQ view per train utterance):
      - Speed perturbation (0.80 - 1.25x)
      - Waveform VTLP (alpha in [0.85, 1.15])
      - Random 3-band parametric EQ (±8 dB)
      - 260 realistic multi-room RIRs (direct-path d0 zero-delay)
      - Real non-human ESC-50 (excluding targets 20..29) + instrumental GTZAN (`classical`/`jazz`) noise mixing
  - Streams straight to flat uncompressed `.npy` memmaps truncated accurately to `actual_frames`
  - Exports a strictly isolated Track B Blind Evaluation Bundle (`blind_eval_bundle.tar.gz`) physically
    disjoint from BOTH `train` AND `val`!
"""
from __future__ import annotations

import argparse
import gc
import io
import json
import logging
import math
import os
import re
import sys
import tarfile
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple, Union

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

try:
    import torch
except ImportError:
    torch = None  # type: ignore[assignment]

_no_grad = torch.no_grad() if torch is not None else (lambda fn: fn)

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from dataset.align_dialects_mms import (
    cantonese_text_to_parsed_jyutping,
    classify_kespeech_dialect,
    extract_kespeech_speaker_and_uid,
    extract_mdcc_text,
    extract_minnan_speaker_id,
    extract_vivos_speaker_id,
)
from dataset.articulatory_map import (
    build_seg_v2_targets,
    compute_5ms_acoustic_change_curve,
    derive_syllables_from_ipa_phones,
    refine_boundaries_5ms_acoustic,
)
from dataset.augment_seg_v2 import (
    augment_seg_v2_utterance,
    generate_synthetic_rir_bank,
)
from dataset.ipa_manner_map import MANNER_SIL, map_phone_to_manner_checked
from dataset.prepare_corpora import (
    ESC50_HUMAN_CATEGORIES,
    ESC50_HUMAN_TARGETS,
    GTZAN_INSTRUMENTAL_GENRES,
    _sanitize_uid,
    decode_textgrid_bytes,
    is_esc50_human_row,
    is_gtzan_instrumental_row,
    parse_textgrid_str,
    resolve_gtzan_genre,
    validate_zip_member,
    verify_file_sha256,
)
from model.features_ref_v2 import (
    FEATURE_DIM_V2,
    extract_features_v2,
    prescan_global_energy_profile,
)

logger = logging.getLogger(__name__)


def fast_16k(arr: np.ndarray, sr: int) -> np.ndarray:
    x = np.asarray(arr, dtype=np.float32).reshape(-1)
    if x.size == 0 or sr <= 0:
        return np.zeros((0,), dtype=np.float32)
    x = np.nan_to_num(x, nan=0.0, posinf=0.0, neginf=0.0)
    x = x - np.float32(np.mean(x, dtype=np.float64))
    if sr == 16000:
        return np.nan_to_num(x, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)
    g = math.gcd(16000, int(sr))
    y = resample_poly(x.astype(np.float64), 16000 // g, int(sr) // g)
    return np.nan_to_num(y, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)


def decode_audio_dict(audio_field) -> Optional[np.ndarray]:
    """
    Unified 16 kHz mono audio decoder supporting `str`/`Path` via `sf.read`, and `dict`
    via `"array"`, `"bytes"`, `"path"`, with non-finite sample sanitization.
    """
    if audio_field is None:
        return None
    try:
        if isinstance(audio_field, (str, Path)):
            p = str(audio_field).strip()
            if not p or not os.path.exists(p):
                return None
            arr, sr = sf.read(p, dtype="float32")
        elif isinstance(audio_field, dict):
            if audio_field.get("array") is not None:
                arr = np.asarray(audio_field["array"], dtype=np.float32)
                sr = int(audio_field.get("sampling_rate") or audio_field.get("sr") or 16000)
            elif audio_field.get("bytes"):
                arr, sr = sf.read(io.BytesIO(audio_field["bytes"]), dtype="float32")
            elif audio_field.get("path"):
                p = str(audio_field["path"]).strip()
                if not p or not os.path.exists(p):
                    return None
                arr, sr = sf.read(p, dtype="float32")
            else:
                return None
        else:
            return None
        arr = np.nan_to_num(np.asarray(arr, dtype=np.float32), nan=0.0, posinf=0.0, neginf=0.0)
        if arr.ndim == 2:
            arr = np.mean(arr, axis=1)
        elif arr.ndim > 2:
            arr = np.mean(arr.reshape(arr.shape[0], -1), axis=1)
        return fast_16k(arr, int(sr))
    except Exception:
        return None


_decode_audio_dict = decode_audio_dict
_decode_audio = decode_audio_dict


# ---------------------------------------------------------------------------
# Strict Validation vs Blind Holdout Physical Splitter
# ---------------------------------------------------------------------------

def split_val_and_blind(items: Sequence[dict]) -> Tuple[List[dict], List[dict]]:
    """
    Physically partition held-out `items` into strictly disjoint `(val_items, blind_items)`:
      - When >= 2 speakers exist, partitions speakers deterministically so `val_spks & blind_spks == set()`.
      - When only 1 speaker exists (or speaker metadata is identical), deterministically splits in half
        with zero item overlap (`val_ids & blind_ids == set()`).
    """
    seq = list(items)
    if not seq:
        return [], []
    if len(seq) == 1:
        return [seq[0]], []

    by_spk: Dict[str, List[dict]] = {}
    for idx, it in enumerate(seq):
        spk = str(it.get("speaker_id") or "").strip()
        if not spk:
            # Try extracting speaker prefix if utterance ID has multi-part prefix (excluding pure sequential index)
            uid = str(it.get("id") or f"item_{idx}")
            parts = [p for p in re.split(r"[_\-]+", uid) if p]
            if len(parts) >= 3:
                spk = f"{parts[0]}_{parts[1]}"
            else:
                spk = "_single_pool_"
        by_spk.setdefault(spk, []).append(it)

    spks = sorted(by_spk.keys())
    if len(spks) >= 2:
        # Balanced greedy speaker assignment (alternating sorted speakers by utterance count)
        spks_sorted = sorted(spks, key=lambda s: (-len(by_spk[s]), s))
        val_spks: set[str] = set()
        blind_spks: set[str] = set()
        n_val_items = 0
        n_blind_items = 0
        for s in spks_sorted:
            cnt = len(by_spk[s])
            if n_val_items <= n_blind_items:
                val_spks.add(s)
                n_val_items += cnt
            else:
                blind_spks.add(s)
                n_blind_items += cnt
        val_items = [it for s in spks if s in val_spks for it in by_spk[s]]
        blind_items = [it for s in spks if s in blind_spks for it in by_spk[s]]
        return val_items, blind_items

    mid = max(1, len(seq) // 2)
    return seq[:mid], seq[mid:]


# ---------------------------------------------------------------------------
# Universal Text-Unbiased IPA Acoustic Teacher (wav2vec2-lv-60-espeak-cv-ft)
# ---------------------------------------------------------------------------

class UniversalIpaTeacher:
    """
    Text-unbiased multilingual IPA acoustic teacher (`facebook/wav2vec2-lv-60-espeak-cv-ft`).
    """

    def __init__(self, model_id: str = "facebook/wav2vec2-lv-60-espeak-cv-ft", device: Optional[str] = None):
        from huggingface_hub import hf_hub_download
        from transformers import Wav2Vec2ForCTC

        self.device = torch.device(device or ("cuda" if torch.cuda.is_available() else "cpu"))
        print(f"[ipa-teacher] Loading {model_id} on {self.device} ...", flush=True)
        vocab_path = hf_hub_download(repo_id=model_id, filename="vocab.json")
        with open(vocab_path, "r", encoding="utf-8") as f:
            vocab = json.load(f)
        self.id2tok: Dict[int, str] = {int(v): str(k) for k, v in vocab.items()}
        self.pad_id = int(vocab.get("<pad>", 0))
        self.special_ids = {
            int(v) for k, v in vocab.items() if k in ("<pad>", "<s>", "</s>", "<unk>", "|", " ")
        }
        self.model = Wav2Vec2ForCTC.from_pretrained(model_id)
        self.model.eval().to(self.device)
        if self.device.type == "cuda":
            self.model.half()
        self.ctc_offset_sec = 0.0
        print(f"[ipa-teacher] Loaded {len(self.id2tok)} IPA tokens (pad={self.pad_id})", flush=True)

    @_no_grad
    def decode_batch(
        self,
        audios: Sequence[np.ndarray],
        batch_size: int = 16,
    ) -> List[Tuple[List[Tuple[float, float, str]], float]]:
        n = len(audios)
        results: List[Tuple[List[Tuple[float, float, str]], float]] = [([], 0.0)] * n
        order = sorted(range(n), key=lambda i: len(audios[i]))

        for start in range(0, n, batch_size):
            batch_idx = order[start : start + batch_size]
            lens = [len(audios[i]) for i in batch_idx]
            max_len = max(lens)
            x_np = np.zeros((len(batch_idx), max_len), dtype=np.float32)
            attn = np.zeros((len(batch_idx), max_len), dtype=np.int64)
            for bi, idx in enumerate(batch_idx):
                a = audios[idx].astype(np.float32)
                std = float(np.std(a)) + 1e-6
                x_np[bi, : len(a)] = (a - float(np.mean(a))) / std
                attn[bi, : len(a)] = 1

            x_t = torch.from_numpy(x_np).to(self.device)
            attn_t = torch.from_numpy(attn).to(self.device)
            if self.device.type == "cuda":
                x_t = x_t.half()
            logits = self.model(x_t, attention_mask=attn_t).logits.float()
            probs = torch.softmax(logits, dim=-1)
            top_p, top_id = probs.max(dim=-1)
            top_p_np = top_p.cpu().numpy()
            top_id_np = top_id.cpu().numpy()
            t_ctc_total = top_id_np.shape[1]

            for bi, idx in enumerate(batch_idx):
                dur_sec = lens[bi] / 16000.0
                n_valid = max(1, min(t_ctc_total, int(round(lens[bi] / 320.0))))
                frame_sec = dur_sec / max(n_valid, 1)
                ids = top_id_np[bi, :n_valid]
                ps = top_p_np[bi, :n_valid]

                spans: List[Tuple[int, int, int, float, str]] = []
                t = 0
                while t < n_valid:
                    tid = int(ids[t])
                    if tid in self.special_ids:
                        t += 1
                        continue
                    t0 = t
                    best_f = t
                    best_p = float(ps[t])
                    while t + 1 < n_valid and int(ids[t + 1]) == tid:
                        t += 1
                        if float(ps[t]) > best_p:
                            best_p = float(ps[t])
                            best_f = t
                    tok = self.id2tok.get(tid, "")
                    if tok:
                        spans.append((t0, t, best_f, best_p, tok))
                    t += 1

                if len(spans) < 3:
                    results[idx] = ([], 0.0)
                    continue

                segs: List[Tuple[float, float, str]] = []
                first_s = max(0.0, (spans[0][0] - 1.0) * frame_sec + self.ctc_offset_sec)
                if first_s > 0.030:
                    segs.append((0.0, first_s, "sil"))

                cur_s = first_s
                for k, (lo, hi, pk_f, pk_p, tok) in enumerate(spans):
                    if k + 1 < len(spans):
                        n_lo, n_hi, n_pk, _, _ = spans[k + 1]
                        gap_frames = n_lo - hi - 1
                        if gap_frames >= 6:
                            e_k = min(dur_sec, (hi + 1.5) * frame_sec + self.ctc_offset_sec)
                            s_next = max(e_k + 0.020, (n_lo - 1.0) * frame_sec + self.ctc_offset_sec)
                            if e_k > cur_s + 0.010:
                                segs.append((cur_s, e_k, tok))
                            if s_next > e_k + 0.020:
                                segs.append((e_k, s_next, "sil"))
                            cur_s = s_next
                        else:
                            mid_f = 0.5 * ((hi + 0.5) + (n_lo + 0.5))
                            bnd = max(cur_s + 0.012, min(dur_sec - 0.012, mid_f * frame_sec + self.ctc_offset_sec))
                            segs.append((cur_s, bnd, tok))
                            cur_s = bnd
                    else:
                        e_last = min(dur_sec, (hi + 1.5) * frame_sec + self.ctc_offset_sec)
                        if e_last > cur_s + 0.010:
                            segs.append((cur_s, e_last, tok))
                        if dur_sec - e_last > 0.030:
                            segs.append((e_last, dur_sec, "sil"))

                segs = refine_boundaries_5ms_acoustic(segs, audios[idx], max_shift_sec=0.022, min_seg_dur=0.015)
                mean_conf = float(np.mean([sp[3] for sp in spans]))
                results[idx] = (segs, mean_conf)

        return results

    def calibrate_on_gold(self, gold_items: Sequence[dict], max_items: int = 120) -> dict:
        subset = [it for it in gold_items[:max_items] if len(it["phones"]) >= 6]
        if not subset:
            return {"calibrated": False}
        self.ctc_offset_sec = 0.0
        raw_res = self.decode_batch([it["audio"] for it in subset], batch_size=16)
        signed_errs = []
        for it, (pred_segs, _) in zip(subset, raw_res):
            if len(pred_segs) < 4:
                continue
            gt_bnds = np.array([e for _, e, _ in it["phones"][:-1]], dtype=np.float64)
            pr_bnds = np.array([e for _, e, _ in pred_segs[:-1]], dtype=np.float64)
            if gt_bnds.size == 0 or pr_bnds.size == 0:
                continue
            for pb in pr_bnds:
                j = int(np.argmin(np.abs(gt_bnds - pb)))
                diff = pb - gt_bnds[j]
                if abs(diff) <= 0.040:
                    signed_errs.append(diff)
        if signed_errs:
            med_lag = float(np.median(signed_errs))
            self.ctc_offset_sec = float(np.clip(-med_lag, -0.025, 0.025))
        else:
            med_lag = 0.0

        cal_res = self.decode_batch([it["audio"] for it in subset[:60]], batch_size=16)
        abs_errs = []
        for it, (pred_segs, _) in zip(subset[:60], cal_res):
            if len(pred_segs) < 4:
                continue
            gt_bnds = np.array([e for _, e, _ in it["phones"][:-1]], dtype=np.float64)
            pr_bnds = np.array([e for _, e, _ in pred_segs[:-1]], dtype=np.float64)
            for pb in pr_bnds:
                d = float(np.min(np.abs(gt_bnds - pb)))
                if d <= 0.050:
                    abs_errs.append(d * 1000.0)
        stats = {
            "calibrated": True,
            "raw_median_lag_ms": round(med_lag * 1000.0, 2),
            "applied_offset_ms": round(self.ctc_offset_sec * 1000.0, 2),
            "matched_bnds": len(abs_errs),
            "post_cal_mae_ms": round(float(np.mean(abs_errs)), 2) if abs_errs else -1.0,
            "post_cal_hit10_pct": round(100.0 * float(np.mean(np.array(abs_errs) <= 10.0)), 2) if abs_errs else 0.0,
            "post_cal_hit20_pct": round(100.0 * float(np.mean(np.array(abs_errs) <= 20.0)), 2) if abs_errs else 0.0,
        }
        print(f"[ipa-teacher] Calibration on {len(subset)} gold utts: {stats}", flush=True)
        return stats


# ---------------------------------------------------------------------------
# Streaming Flat Memmap Writer with Exact `actual_frames` Truncation
# ---------------------------------------------------------------------------

def _truncate_npy_memmap_inplace(path: Path, actual_rows: int) -> None:
    """
    Rewrite `.npy` header shape to `(actual_rows, ...)` and truncate trailing uninitialized bytes
    in-place with O(1) RAM overhead.
    """
    with open(path, "rb+") as f:
        version = np.lib.format.read_magic(f)
        if version == (1, 0):
            shape, fortran_order, dtype = np.lib.format.read_array_header_1_0(f)
        elif version == (2, 0):
            shape, fortran_order, dtype = np.lib.format.read_array_header_2_0(f)
        else:
            shape, fortran_order, dtype = np.lib.format._read_array_header(f, version)
        old_offset = f.tell()
        new_shape = (actual_rows,) + shape[1:]
        row_elems = int(np.prod(shape[1:])) if len(shape) > 1 else 1
        row_bytes = row_elems * dtype.itemsize
        hdr_buf = io.BytesIO()
        hdr_dict = {
            "descr": np.lib.format.dtype_to_descr(dtype),
            "fortran_order": fortran_order,
            "shape": new_shape,
        }
        if version == (1, 0):
            np.lib.format.write_array_header_1_0(hdr_buf, hdr_dict)
        elif version == (2, 0):
            np.lib.format.write_array_header_2_0(hdr_buf, hdr_dict)
        else:
            np.lib.format._write_array_header(hdr_buf, hdr_dict, version)
        new_hdr = hdr_buf.getvalue()
        if len(new_hdr) == old_offset:
            f.seek(0)
            f.write(new_hdr)
            f.truncate(old_offset + actual_rows * row_bytes)
            return

    tmp = path.with_suffix(".tmp.npy")
    src = np.load(path, mmap_mode="r")
    if actual_rows == 0:
        np.save(tmp, np.zeros(new_shape, dtype=src.dtype))
    else:
        dst = np.lib.format.open_memmap(tmp, mode="w+", dtype=src.dtype, shape=new_shape)
        for st in range(0, actual_rows, 65536):
            en = min(actual_rows, st + 65536)
            dst[st:en] = src[st:en]
        dst.flush()
        if getattr(dst, "_mmap", None) is not None:
            dst._mmap.close()
        del dst
    if getattr(src, "_mmap", None) is not None:
        src._mmap.close()
    del src
    gc.collect()
    os.replace(tmp, path)


class MemmapShardWriter:
    def __init__(self, out_dir: Path, prefix: str, max_frames: int):
        self.out_dir = Path(out_dir)
        self.prefix = _sanitize_uid(prefix)
        self.max_frames = max(1, int(max_frames))
        self.out_dir.mkdir(parents=True, exist_ok=True)
        self._paths = {
            "feats": self.out_dir / f"{self.prefix}_feats.npy",
            "pbnd": self.out_dir / f"{self.prefix}_pbnd.npy",
            "sbnd": self.out_dir / f"{self.prefix}_sbnd.npy",
            "manner": self.out_dir / f"{self.prefix}_manner.npy",
            "attr": self.out_dir / f"{self.prefix}_attr.npy",
            "masks": self.out_dir / f"{self.prefix}_masks.npy",
        }
        self.feats = np.lib.format.open_memmap(
            self._paths["feats"], mode="w+", dtype=np.float16, shape=(self.max_frames, FEATURE_DIM_V2)
        )
        self.pbnd = np.lib.format.open_memmap(
            self._paths["pbnd"], mode="w+", dtype=np.float16, shape=(self.max_frames, 2)
        )
        self.sbnd = np.lib.format.open_memmap(
            self._paths["sbnd"], mode="w+", dtype=np.float16, shape=(self.max_frames,)
        )
        self.manner = np.lib.format.open_memmap(
            self._paths["manner"], mode="w+", dtype=np.uint8, shape=(self.max_frames,)
        )
        self.attr = np.lib.format.open_memmap(
            self._paths["attr"], mode="w+", dtype=np.float16, shape=(self.max_frames, 5)
        )
        self.masks = np.lib.format.open_memmap(
            self._paths["masks"], mode="w+", dtype=np.uint8, shape=(self.max_frames, 4)
        )
        self.cursor = 0
        self.actual_frames = 0
        self.utt_spans: List[Tuple[int, int]] = []
        self.corpus_counts: Dict[str, int] = {}
        self._finalized = False

    def append_utterance(
        self,
        pcm_16k: np.ndarray,
        phone_segs: Sequence[Tuple[float, float, str]],
        syl_segs: Optional[Sequence[Tuple[float, float]]],
        alphabet: str,
        sigma_p_sec: float,
        sigma_s_sec: float,
        corpus_tag: str,
        has_syl_sup: bool = True,
    ) -> bool:
        if self._finalized or len(pcm_16k) < 3200 or self.cursor >= self.max_frames:
            return False
        clean_pcm = np.clip(np.nan_to_num(pcm_16k, nan=0.0, posinf=0.99, neginf=-0.99), -0.99, 0.99).astype(np.float32)
        prof = prescan_global_energy_profile(clean_pcm, 16000)
        feats = extract_features_v2(clean_pcm, 16000, global_profile=prof)
        feats = np.clip(np.nan_to_num(feats, nan=0.0, posinf=0.0, neginf=0.0), -65000.0, 65000.0)
        t_len = feats.shape[0]
        if t_len < 20 or self.cursor + t_len > self.max_frames:
            return False

        tgts = build_seg_v2_targets(
            num_frames=t_len,
            phone_segs=phone_segs,
            syl_segs=syl_segs,
            pcm_16k=clean_pcm,
            alphabet=alphabet,
            sigma_p_sec=sigma_p_sec,
            sigma_s_sec=sigma_s_sec,
            has_phone_sup=True,
            has_syl_sup=has_syl_sup and (syl_segs is not None and len(syl_segs) >= 2),
            has_manner_sup=True,
        )
        s0 = self.cursor
        s1 = s0 + t_len
        self.feats[s0:s1] = feats.astype(np.float16)
        self.pbnd[s0:s1] = np.clip(np.nan_to_num(tgts["pbnd"], nan=0.0, posinf=1.0, neginf=0.0), 0.0, 1.0).astype(np.float16)
        self.sbnd[s0:s1] = np.clip(np.nan_to_num(tgts["sbnd"], nan=0.0, posinf=1.0, neginf=0.0), 0.0, 1.0).astype(np.float16)
        self.manner[s0:s1] = tgts["manner"]
        self.attr[s0:s1] = np.clip(np.nan_to_num(tgts["attr"], nan=0.0, posinf=1.0, neginf=0.0), 0.0, 1.0).astype(np.float16)
        self.masks[s0:s1] = tgts["masks"]
        self.cursor = s1
        self.actual_frames = s1
        self.utt_spans.append((s0, s1))
        self.corpus_counts[corpus_tag] = self.corpus_counts.get(corpus_tag, 0) + 1
        return True

    def finalize(self) -> dict:
        self.actual_frames = self.cursor
        if not self._finalized:
            for attr_name in ("feats", "pbnd", "sbnd", "manner", "attr", "masks"):
                mm = getattr(self, attr_name, None)
                if mm is not None:
                    mm.flush()
                    if getattr(mm, "_mmap", None) is not None:
                        mm._mmap.close()
                    setattr(self, attr_name, None)
            gc.collect()
            for p in self._paths.values():
                _truncate_npy_memmap_inplace(p, self.actual_frames)
            spans_arr = (
                np.asarray(self.utt_spans, dtype=np.int64)
                if self.utt_spans
                else np.zeros((0, 2), dtype=np.int64)
            )
            np.save(self.out_dir / f"{self.prefix}_spans.npy", spans_arr)
            self._finalized = True

        return {
            "prefix": self.prefix,
            "actual_frames": self.actual_frames,
            "total_frames": self.actual_frames,
            "max_frames": self.max_frames,
            "total_hours": round(self.actual_frames * 0.010 / 3600.0, 3),
            "num_views": len(self.utt_spans),
            "corpus_views": dict(self.corpus_counts),
        }

    close = finalize

    def __enter__(self) -> "MemmapShardWriter":
        return self

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        self.finalize()


# ---------------------------------------------------------------------------
# Blind Evaluation Bundle Builder (Track B Native Rust Evaluation!)
# ---------------------------------------------------------------------------

class BlindEvalCollector:
    """Writes strictly unseen WAVs + `blind_manifest.jsonl` for native Rust Track B benchmark."""

    def __init__(self, out_dir: Path):
        self.out_dir = Path(out_dir)
        self.wav_dir = self.out_dir / "wavs"
        self.wav_dir.mkdir(parents=True, exist_ok=True)
        self._wav_dir_resolved = self.wav_dir.resolve()
        self.tasks: List[dict] = []
        self.group_counts: Dict[str, int] = {}

    def add_utterance_tasks(
        self,
        uid: str,
        group: str,
        pcm_16k: np.ndarray,
        phone_segs: Sequence[Tuple[float, float, str]],
        syl_segs: Optional[Sequence[Tuple[float, float]]],
        max_phone_tasks: int = 3,
        max_syl_tasks: int = 2,
    ) -> None:
        safe_uid = _sanitize_uid(uid)
        wav_rel = f"wavs/{safe_uid}.wav"
        wav_path = self.out_dir / wav_rel
        if not wav_path.resolve().is_relative_to(self._wav_dir_resolved):
            raise ValueError(f"Unsafe blind eval wav path rejected: {uid!r}")
        wrote_wav = False

        def _ensure_wav():
            nonlocal wrote_wav
            if not wrote_wav:
                clean_w = np.clip(np.nan_to_num(pcm_16k, nan=0.0, posinf=0.99, neginf=-0.99), -0.99, 0.99)
                sf.write(str(wav_path), clean_w, 16000, subtype="PCM_16")
                wrote_wav = True

        speech_phones = [
            (float(s), float(e), str(lbl))
            for s, e, lbl in phone_segs
            if float(e) > float(s) + 0.012 and map_phone_to_manner_checked(lbl)[0] != MANNER_SIL
        ]

        # 1. Phone split tasks (chunks of 3..6 consecutive speech phones)
        if len(speech_phones) >= 3 and max_phone_tasks > 0:
            n_added = 0
            i = 0
            while i + 3 <= len(speech_phones) and n_added < max_phone_tasks:
                k = min(5, len(speech_phones) - i)
                chunk = speech_phones[i : i + k]
                ok = all(chunk[j + 1][0] - chunk[j][1] <= 0.080 for j in range(len(chunk) - 1))
                xmin, xmax = chunk[0][0], chunk[-1][1]
                if ok and 0.12 <= xmax - xmin <= 2.5:
                    gt_cuts = [0.5 * (chunk[j][1] + chunk[j + 1][0]) for j in range(len(chunk) - 1)]
                    labels = [c[2] for c in chunk]
                    _ensure_wav()
                    self.tasks.append({
                        "group": group,
                        "wav": wav_rel,
                        "granularity": "phone",
                        "xmin": round(xmin, 5),
                        "xmax": round(xmax, 5),
                        "gt_cuts": [round(t, 5) for t in gt_cuts],
                        "labels": labels,
                    })
                    self.group_counts[f"{group}_phone"] = self.group_counts.get(f"{group}_phone", 0) + 1
                    n_added += 1
                    i += k
                else:
                    i += 1

        # 2. Syllable split tasks (chunks of 3..7 syllables)
        if syl_segs and len(syl_segs) >= 3 and max_syl_tasks > 0:
            clean_syls = [(float(s), float(e)) for s, e in syl_segs if float(e) > float(s) + 0.045]
            n_added = 0
            i = 0
            while i + 3 <= len(clean_syls) and n_added < max_syl_tasks:
                k = min(6, len(clean_syls) - i)
                chunk = clean_syls[i : i + k]
                ok = all(chunk[j + 1][0] - chunk[j][1] <= 0.150 for j in range(len(chunk) - 1))
                xmin, xmax = chunk[0][0], chunk[-1][1]
                if ok and 0.35 <= xmax - xmin <= 5.5:
                    gt_cuts = [0.5 * (chunk[j][1] + chunk[j + 1][0]) for j in range(len(chunk) - 1)]
                    _ensure_wav()
                    self.tasks.append({
                        "group": group,
                        "wav": wav_rel,
                        "granularity": "syllable",
                        "xmin": round(xmin, 5),
                        "xmax": round(xmax, 5),
                        "gt_cuts": [round(t, 5) for t in gt_cuts],
                        "labels": [f"s{j}" for j in range(len(chunk))],
                    })
                    self.group_counts[f"{group}_syl"] = self.group_counts.get(f"{group}_syl", 0) + 1
                    n_added += 1
                    i += k
                else:
                    i += 1

    def finalize_bundle(self, tar_out_path: Path) -> dict:
        tar_p = Path(tar_out_path)
        tar_p.parent.mkdir(parents=True, exist_ok=True)
        manifest_path = self.out_dir / "blind_manifest.jsonl"
        with open(manifest_path, "w", encoding="utf-8") as f:
            for t in self.tasks:
                f.write(json.dumps(t, ensure_ascii=False) + "\n")
        with tarfile.open(tar_p, "w:gz") as tf:
            tf.add(self.out_dir, arcname="blind_eval")
        sz_mb = tar_p.stat().st_size / (1024 * 1024)
        info = {
            "total_tasks": len(self.tasks),
            "groups": self.group_counts,
            "tar_path": str(tar_p),
            "tar_mb": round(sz_mb, 2),
        }
        print(f"[blind-eval] Bundle saved to {tar_p}: {info}", flush=True)
        return info


# ---------------------------------------------------------------------------
# Noise Bank Loader (Non-Human ESC-50 + Pure-Instrumental GTZAN)
# ---------------------------------------------------------------------------

def load_noise_bank(max_esc50: int = 500, max_gtzan: int = 260) -> List[np.ndarray]:
    from datasets import Audio, load_dataset

    bank: List[np.ndarray] = []
    t0 = time.time()
    try:
        ds = load_dataset("ashraq/esc50", split="train", streaming=True)
        if hasattr(ds, "features") and ds.features and "audio" in ds.features:
            ds = ds.cast_column("audio", Audio(decode=False))
        for row in ds:
            if len(bank) >= max_esc50:
                break
            if is_esc50_human_row(row):
                continue
            x = decode_audio_dict(row.get("audio"))
            if x is not None and len(x) >= 16000:
                bank.append(x[: 16000 * 5])
    except Exception as e:
        print(f"[noise] ESC-50 warning: {e}", flush=True)

    n_esc = len(bank)
    try:
        ds = load_dataset("sanchit-gandhi/gtzan", split="train", streaming=True)
        genre_feat = None
        if hasattr(ds, "features") and ds.features:
            genre_feat = ds.features.get("genre")
            if "audio" in ds.features:
                ds = ds.cast_column("audio", Audio(decode=False))
        for row in ds:
            if len(bank) - n_esc >= max_gtzan:
                break
            if not is_gtzan_instrumental_row(row, genre_feat=genre_feat):
                continue
            x = decode_audio_dict(row.get("audio"))
            if x is not None and len(x) >= 16000 * 4:
                bank.append(x[: 16000 * 6])
    except Exception as e:
        print(f"[noise] GTZAN warning: {e}", flush=True)

    print(f"[noise] Loaded {n_esc} non-human ESC-50 + {len(bank) - n_esc} instrumental GTZAN clips in {time.time() - t0:.1f}s", flush=True)
    return bank


# ---------------------------------------------------------------------------
# Corpus Streamers (Gold + Unbiased IPA Teacher Dialects/Multilingual)
# ---------------------------------------------------------------------------

def write_split_views(
    items: Sequence[dict],
    writer: MemmapShardWriter,
    rng: np.random.Generator,
    rir_bank: Sequence[np.ndarray],
    noise_bank: Sequence[np.ndarray],
    is_train: bool,
    aug_copies: int = 2,
) -> int:
    written = 0
    for it in items:
        x = it["audio"]
        phones = it["phones"]
        syls = it.get("syllables")
        alpha = it["alphabet"]
        sp = it["sigma_p"] / 1000.0
        ss = it["sigma_s"] / 1000.0
        tag = it["corpus"]
        has_syl = syls is not None and len(syls) >= 2

        if is_train:
            x0, p0, s0 = augment_seg_v2_utterance(x, phones, syls, rng, None, None, strong=False)
        else:
            x0, p0, s0 = x, phones, syls
        if writer.append_utterance(x0, p0, s0, alpha, sp, ss, tag, has_syl_sup=has_syl):
            written += 1

        if is_train:
            for _ in range(aug_copies):
                xa, pa, sa = augment_seg_v2_utterance(x, phones, syls, rng, rir_bank, noise_bank, strong=True)
                if writer.append_utterance(xa, pa, sa, alpha, sp, ss, tag, has_syl_sup=has_syl):
                    written += 1
    return written


def load_thchs30_split(max_train: int = 1600, max_val: int = 240) -> Tuple[List[dict], List[dict]]:
    from datasets import Audio, load_dataset

    print("[corpus] Loading THCHS-30 (urarik/thchs30 + anyspeech/THCHS-30-alignments) ...", flush=True)
    aln_ds = load_dataset("anyspeech/THCHS-30-alignments", split="train")
    by_id = {row["id"]: row for row in aln_ds}

    def _stream(split_name: str, limit: int, prefixes: Tuple[str, ...]) -> List[dict]:
        out = []
        ds = load_dataset("urarik/thchs30", split=split_name, streaming=True).cast_column("audio", Audio(decode=False))
        for row in ds:
            if len(out) >= limit:
                break
            aud = row.get("audio")
            ap = aud.get("path") if isinstance(aud, dict) else (str(aud) if aud else "")
            stem = Path(ap or "").stem
            if stem not in by_id:
                continue
            spk = stem.split("_")[0]
            if not spk.startswith(prefixes):
                continue
            a_row = by_id[stem]
            x16 = decode_audio_dict(aud)
            if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                continue
            phones = [
                (float(s), float(e), str(p))
                for s, e, p in zip(a_row["start"], a_row["end"], a_row["phones"])
                if float(e) > float(s)
            ]
            words = [
                (float(s), float(e))
                for s, e, w in zip(a_row["word_start"], a_row["word_end"], a_row["words"])
                if float(e) > float(s) and str(w) != "[SIL]"
            ]
            if len(phones) < 4:
                continue
            syls = derive_syllables_from_ipa_phones(phones, alphabet="ipa")
            if len(syls) < 2 and len(words) >= 2:
                syls = words
            out.append({
                "id": f"thchs30_{_sanitize_uid(stem)}",
                "speaker_id": spk,
                "corpus": "thchs30_zh",
                "alphabet": "ipa",
                "sigma_p": 4.8,
                "sigma_s": 8.0,
                "audio": x16,
                "phones": phones,
                "syllables": syls if len(syls) >= 2 else None,
            })
        return out

    tr = _stream("train", max_train, ("A", "B", "C"))
    va = _stream("test", max_val, ("D",))
    if len(va) < max_val // 2:
        va.extend(_stream("train", max_val - len(va), ("D",)))
    print(f"[corpus] THCHS-30: train={len(tr)}, val(D*)={len(va)}", flush=True)
    return tr, va


def load_timit_split(max_train: int = 2400, max_val: int = 260) -> Tuple[List[dict], List[dict]]:
    from datasets import Audio, load_dataset

    print("[corpus] Loading TIMIT (kylelovesllms/timit_asr) ...", flush=True)
    ds_tr = load_dataset("kylelovesllms/timit_asr", split="train").cast_column("audio", Audio(decode=False))
    ds_te = load_dataset("kylelovesllms/timit_asr", split="test").cast_column("audio", Audio(decode=False))

    def _parse(ds, limit: int, tag: str) -> List[dict]:
        out = []
        for idx, row in enumerate(ds):
            if len(out) >= limit:
                break
            aud = row.get("audio")
            x16 = decode_audio_dict(aud)
            if x16 is None or len(x16) < 3200:
                continue
            ph_raw = row.get("phonetic_detail") or []
            phones = []
            if isinstance(ph_raw, list) and ph_raw and isinstance(ph_raw[0], dict):
                max_t = max(float(p["stop"]) for p in ph_raw)
                scale = 1.0 / 16000.0 if max_t > 20.0 else 1.0
                for p in ph_raw:
                    phones.append((float(p["start"]) * scale, float(p["stop"]) * scale, str(p["utterance"])))
            if len(phones) < 4:
                continue
            spk = str(row.get("speaker_id") or "").strip()
            if not spk and isinstance(aud, dict) and aud.get("path"):
                p_obj = Path(str(aud["path"]))
                if p_obj.parent.name:
                    spk = p_obj.parent.name
            syls = derive_syllables_from_ipa_phones(phones, alphabet="timit")
            out.append({
                "id": f"timit_{tag}_{idx}",
                "speaker_id": spk or f"timit_{tag}_s{idx // 8}",
                "corpus": "timit_en",
                "alphabet": "timit",
                "sigma_p": 4.5,
                "sigma_s": 8.0,
                "audio": x16,
                "phones": phones,
                "syllables": syls if len(syls) >= 2 else None,
            })
        return out

    tr = _parse(ds_tr, max_train, "tr")
    va = _parse(ds_te, max_val, "te")
    print(f"[corpus] TIMIT: train={len(tr)}, val={len(va)}", flush=True)
    return tr, va


def load_l2arctic_split(work_dir: Path, max_per_train: int = 200, max_per_val: int = 120) -> Tuple[List[dict], List[dict]]:
    from huggingface_hub import hf_hub_download

    train_spks = ("BWC", "LXC", "NCC", "HKK", "HJK", "ABA", "ASI", "EBVS")
    val_spks = ("TXHC", "THV")
    zip_dir = str(work_dir / "l2arctic_zips")

    def _load_one(spk: str, limit: int) -> List[dict]:
        out = []
        safe_spk = _sanitize_uid(spk)
        try:
            zpath = hf_hub_download(
                repo_id="chikingsley/l2-arctic-release-v5.0",
                filename=f"{safe_spk}.zip",
                repo_type="dataset",
                local_dir=zip_dir,
            )
            verify_file_sha256(Path(zpath))
            with zipfile.ZipFile(zpath, "r") as zf:
                for info in zf.infolist():
                    validate_zip_member(info)
                names = zf.namelist()
                ann = {Path(n).stem: n for n in names if "/annotation/" in n.lower() and n.endswith(".TextGrid")}
                auto = {Path(n).stem: n for n in names if "/textgrid/" in n.lower() and n.endswith(".TextGrid")}
                wavs = {Path(n).stem: n for n in names if n.endswith(".wav") and "__MACOSX" not in n}
                stems = sorted(set(wavs) & (set(ann) | set(auto)), key=lambda s: (0 if s in ann else 1, s))
                for st in stems[:limit]:
                    tg_m = ann.get(st) or auto[st]
                    tiers = parse_textgrid_str(decode_textgrid_bytes(zf.read(tg_m)))
                    phones = tiers.get("phones") or tiers.get("phone")
                    if not phones or len(phones) < 4:
                        continue
                    x16 = decode_audio_dict({"bytes": zf.read(wavs[st])})
                    if x16 is None or len(x16) < 3200:
                        continue
                    syls = derive_syllables_from_ipa_phones(phones, alphabet="arpa")
                    out.append({
                        "id": f"l2a_{safe_spk}_{_sanitize_uid(st)}",
                        "speaker_id": safe_spk,
                        "corpus": "l2arctic_en",
                        "alphabet": "arpa",
                        "sigma_p": 4.8 if st in ann else 5.5,
                        "sigma_s": 8.5,
                        "audio": x16,
                        "phones": phones,
                        "syllables": syls if len(syls) >= 2 else None,
                    })
        except Exception as e:
            print(f"[corpus] L2-ARCTIC {spk} skipped: {e}", flush=True)
        return out

    tr: List[dict] = []
    va: List[dict] = []
    for spk in train_spks:
        tr.extend(_load_one(spk, max_per_train))
    for spk in val_spks:
        va.extend(_load_one(spk, max_per_val))
    print(f"[corpus] L2-ARCTIC: train={len(tr)}, val={len(va)}", flush=True)
    return tr, va


def load_librispeech_mfa_split(max_train: int = 800, max_val: int = 140) -> Tuple[List[dict], List[dict]]:
    from datasets import Audio, load_dataset

    def _stream(split_name: str, limit: int) -> List[dict]:
        out = []
        try:
            ds = load_dataset("gilkeyio/librispeech-alignments", split=split_name, streaming=True)
            for cname, feat in ds.features.items():
                if isinstance(feat, Audio):
                    ds = ds.cast_column(cname, Audio(decode=False))
            for idx, row in enumerate(ds):
                if len(out) >= limit:
                    break
                x16 = decode_audio_dict(row.get("audio"))
                if x16 is None or len(x16) < 4000 or len(x16) > 16000 * 13:
                    continue
                ph_raw = row.get("phonemes") or {}
                phones = []
                if isinstance(ph_raw, dict) and "utterance" in ph_raw:
                    for s, e, p in zip(ph_raw["start"], ph_raw["stop"], ph_raw["utterance"]):
                        if float(e) > float(s):
                            phones.append((float(s), float(e), str(p)))
                if len(phones) < 5:
                    continue
                spk = str(row.get("speaker_id") or "").strip()
                if not spk and row.get("id"):
                    spk = str(row["id"]).split("-")[0]
                syls = derive_syllables_from_ipa_phones(phones, alphabet="arpa")
                out.append({
                    "id": f"ls_{_sanitize_uid(split_name)}_{idx}",
                    "speaker_id": spk or f"ls_{split_name}_s{idx // 10}",
                    "corpus": "librispeech_en",
                    "alphabet": "arpa",
                    "sigma_p": 5.0,
                    "sigma_s": 8.5,
                    "audio": x16,
                    "phones": phones,
                    "syllables": syls if len(syls) >= 2 else None,
                })
        except Exception as e:
            print(f"[corpus] LibriSpeech MFA ({split_name}) skipped: {e}", flush=True)
        return out

    tr = _stream("train_clean_100", max_train)
    va = _stream("dev_clean", max_val)
    print(f"[corpus] LibriSpeech MFA: train={len(tr)}, val={len(va)}", flush=True)
    return tr, va


def align_raw_pool_with_ipa_teacher(
    teacher: UniversalIpaTeacher,
    raw_entries: Sequence[Union[Tuple[str, np.ndarray, str], Tuple[str, np.ndarray, str, str]]],
    keep_top_frac: float = 0.82,
) -> List[dict]:
    if not raw_entries:
        return []
    t0 = time.time()
    audios = [entry[1] for entry in raw_entries]
    decoded = teacher.decode_batch(audios, batch_size=16)
    scored: List[Tuple[float, dict]] = []
    for entry, (phones, conf) in zip(raw_entries, decoded):
        uid, x16, tag = entry[0], entry[1], entry[2]
        spk_id = entry[3] if len(entry) >= 4 else None
        if len(phones) < 4 or conf < 0.35:
            continue
        syls = derive_syllables_from_ipa_phones(phones, alphabet="ipa")
        item = {
            "id": _sanitize_uid(uid),
            "corpus": tag,
            "alphabet": "ipa",
            "sigma_p": 6.5,
            "sigma_s": 9.0,
            "audio": x16,
            "phones": phones,
            "syllables": syls if len(syls) >= 2 else None,
        }
        if spk_id:
            item["speaker_id"] = spk_id
        scored.append((conf, item))
    if not scored:
        return []
    scored.sort(key=lambda p: p[0], reverse=True)
    n_keep = max(1, int(round(len(scored) * keep_top_frac)))
    kept = [it for _, it in scored[:n_keep]]
    print(
        f"[ipa-teacher] {raw_entries[0][2]}: decoded={len(scored)}/{len(raw_entries)}, "
        f"kept={len(kept)} (min_conf={scored[n_keep - 1][0]:.3f}) in {time.time() - t0:.1f}s",
        flush=True,
    )
    return kept


def _split_bound_records_three_way(
    records: Sequence[Tuple[str, str, np.ndarray, int, Optional[str]]],
    train_frac: float = 0.78,
) -> Tuple[
    List[Tuple[str, str, np.ndarray, int, Optional[str]]],
    List[Tuple[str, str, np.ndarray, int, Optional[str]]],
    List[Tuple[str, str, np.ndarray, int, Optional[str]]],
]:
    """
    Split unified `(uid, spk_id, wav, sr, roman_or_none)` records by `spk_id` into strictly
    disjoint `(train_records, val_records, blind_records)` with zero speaker overlap!
    """
    seq = list(records)
    if not seq:
        return [], [], []
    by_spk: Dict[str, List[Tuple[str, str, np.ndarray, int, Optional[str]]]] = {}
    for rec in seq:
        by_spk.setdefault(rec[1], []).append(rec)
    spks = sorted(by_spk.keys())

    if len(spks) >= 3:
        n_hold = max(2, int(round(len(spks) * (1.0 - train_frac))))
        if n_hold >= len(spks):
            n_hold = len(spks) - 1
        hold_spks = spks[:n_hold]
        train_spks = set(spks[n_hold:])
        val_spks = set(hold_spks[0::2])
        blind_spks = set(hold_spks[1::2])
        if not blind_spks and len(hold_spks) >= 2:
            blind_spks.add(hold_spks[-1])
            val_spks.discard(hold_spks[-1])
        tr = [r for s in spks if s in train_spks for r in by_spk[s]]
        va = [r for s in spks if s in val_spks for r in by_spk[s]]
        bl = [r for s in spks if s in blind_spks for r in by_spk[s]]
        return tr, va, bl

    if len(spks) == 2:
        tr = list(by_spk[spks[1]])
        hold = list(by_spk[spks[0]])
        mid = max(1, len(hold) // 2) if len(hold) >= 2 else len(hold)
        return tr, hold[:mid], hold[mid:]

    # Single speaker fallback: deterministic non-overlapping 3-way partition
    n = len(seq)
    if n == 1:
        return seq, [], []
    if n == 2:
        return [seq[0]], [seq[1]], []
    n_tr = max(1, int(round(n * train_frac)))
    if n_tr >= n - 1:
        n_tr = n - 2
    rem = seq[n_tr:]
    mid = max(1, len(rem) // 2)
    return seq[:n_tr], rem[:mid], rem[mid:]


def load_cantonese_mdcc_ipa(
    teacher: UniversalIpaTeacher,
    max_train: int = 1800,
    max_val: int = 240,
    return_blind_ipa: bool = False,
):
    """
    Cantonese MDCC (train & validation) via text-unbiased IPA teacher.
    Reads `jyutping`/`transcript`/`transcription`/`sentence`, splits `validation` into strictly
    disjoint `val` and `blind` subsets so `canto_blind_txt` NEVER overlaps `train` or `val`!
    """
    from datasets import Audio, load_dataset

    def _pull(split_name: str, limit: int) -> List[Tuple[str, str, np.ndarray, int, Optional[str]]]:
        recs: List[Tuple[str, str, np.ndarray, int, Optional[str]]] = []
        try:
            ds = load_dataset("ming030890/mdcc", split=split_name, streaming=True)
            if hasattr(ds, "features") and ds.features and "audio" in ds.features:
                ds = ds.cast_column("audio", Audio(decode=False))
            for idx, row in enumerate(ds):
                if len(recs) >= limit:
                    break
                x16 = decode_audio_dict(row.get("audio"))
                if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                    continue
                uid = f"mdcc_{split_name}_{idx}"
                spk_id = str(row.get("client_id") or row.get("speaker_id") or f"mdcc_{split_name}_g{idx % 12:02d}")
                txt = extract_mdcc_text(row)
                recs.append((uid, spk_id, x16, 16000, txt if txt else None))
        except Exception as e:
            print(f"[dialect] Cantonese MDCC ({split_name}) skipped: {e}", flush=True)
        return recs

    tr_recs = _pull("train", max_train)
    hold_recs = _pull("validation", max_val)

    # Split validation records by speaker (or deterministic half-split) into disjoint val vs blind
    by_spk: Dict[str, List[Tuple[str, str, np.ndarray, int, Optional[str]]]] = {}
    for r in hold_recs:
        by_spk.setdefault(r[1], []).append(r)
    spks = sorted(by_spk.keys())
    if len(spks) >= 2:
        val_spks = set(spks[0::2])
        va_recs = [r for s in spks if s in val_spks for r in by_spk[s]]
        bl_recs = [r for s in spks if s not in val_spks for r in by_spk[s]]
    else:
        mid = max(1, len(hold_recs) // 2) if len(hold_recs) >= 2 else len(hold_recs)
        va_recs = hold_recs[:mid]
        bl_recs = hold_recs[mid:]

    tr = align_raw_pool_with_ipa_teacher(
        teacher, [(uid, x16, "cantonese_mdcc", spk) for uid, spk, x16, _, _ in tr_recs], keep_top_frac=0.82
    )
    va = align_raw_pool_with_ipa_teacher(
        teacher, [(uid, x16, "cantonese_mdcc", spk) for uid, spk, x16, _, _ in va_recs], keep_top_frac=0.85
    )
    blind_txt: List[Tuple[str, np.ndarray, str]] = [
        (uid, x16, txt) for uid, _, x16, _, txt in bl_recs if txt
    ]
    if return_blind_ipa:
        blind_ipa = align_raw_pool_with_ipa_teacher(
            teacher, [(uid, x16, "cantonese_mdcc", spk) for uid, spk, x16, _, _ in bl_recs], keep_top_frac=0.85
        )
        return tr, va, blind_ipa, blind_txt
    return tr, va, blind_txt


def load_minnan_ipa(
    teacher: UniversalIpaTeacher,
    max_total: int = 1300,
    return_blind_ipa: bool = False,
):
    """
    Taiwanese Hokkien / Minnan via text-unbiased IPA teacher.
    Binds unified `(uid, spk_id, wav, sr, roman_or_none)` records BEFORE splitting by `spk_id`
    into mutually disjoint `(train, val, blind)`, then extracts `blind_txt` ONLY from `blind_records`
    so missing romanization NEVER shifts indices or leaks training utterances!
    """
    from datasets import Audio, load_dataset

    bound_records: List[Tuple[str, str, np.ndarray, int, Optional[str]]] = []

    for repo, col, tag_p, lim in [
        ("jiyuntu/common_voice_minnan", "tailo", "minnan_cv", int(max_total * 0.65)),
        ("sarahwei/Taiwanese-Minnan-Sutiau", "minnan roman", "minnan_st", max_total),
    ]:
        if len(bound_records) >= max_total:
            break
        try:
            ds = load_dataset(repo, split="train", streaming=True)
            if hasattr(ds, "features") and ds.features:
                for cname, feat in ds.features.items():
                    if isinstance(feat, Audio):
                        ds = ds.cast_column(cname, Audio(decode=False))
            cnt = 0
            for idx, row in enumerate(ds):
                if len(bound_records) >= max_total or cnt >= lim:
                    break
                x16 = decode_audio_dict(row.get("audio") or row.get("path"))
                if x16 is None or len(x16) < 4000 or len(x16) > 16000 * 14:
                    continue
                uid = f"{tag_p}_{idx}"
                spk_id = extract_minnan_speaker_id(row, tag_p, idx, uid)
                roman = str(row.get(col) or "").strip()
                bound_records.append((uid, spk_id, x16, 16000, roman if roman else None))
                cnt += 1
        except Exception as e:
            print(f"[dialect] {repo} skipped: {e}", flush=True)

    tr_recs, va_recs, bl_recs = _split_bound_records_three_way(bound_records, train_frac=0.78)
    blind_txt: List[Tuple[str, np.ndarray, str]] = [
        (uid, wav, roman) for uid, _spk, wav, _sr, roman in bl_recs if roman
    ]

    tr = align_raw_pool_with_ipa_teacher(
        teacher, [(uid, wav, "hokkien_minnan", spk) for uid, spk, wav, _, _ in tr_recs], keep_top_frac=0.82
    )
    va = align_raw_pool_with_ipa_teacher(
        teacher, [(uid, wav, "hokkien_minnan", spk) for uid, spk, wav, _, _ in va_recs], keep_top_frac=0.85
    )
    if return_blind_ipa:
        bl_ipa = align_raw_pool_with_ipa_teacher(
            teacher, [(uid, wav, "hokkien_minnan", spk) for uid, spk, wav, _, _ in bl_recs], keep_top_frac=0.85
        )
        return tr, va, bl_ipa, blind_txt
    return tr, va, blind_txt


def load_kespeech_ipa(
    teacher: UniversalIpaTeacher,
    max_total: int = 1600,
    unseen_dialects: Tuple[str, ...] = ("Southwestern", "Jiang-Huai"),
) -> Tuple[List[dict], List[dict], List[dict]]:
    """
    KeSpeech Regional Dialects (`TwinkStart/KeSpeech` test) via text-unbiased IPA teacher (ZERO pypinyin!).
    Case-insensitively reads dialect & speaker columns, normalizes hyphens/underscores/whitespace,
    skips empty/'unknown' and Standard Mandarin, and strictly partitions into:
      - `tr`: seen dialect regions (train speakers)
      - `va`: seen dialect regions (speaker-disjoint held-out speakers)
      - `blind`: 100% HELD-OUT unseen dialect regions (`Southwestern`, `Jiang-Huai`, `西南`, `江淮`)!
    """
    from datasets import Audio, load_dataset

    seen_by_spk: Dict[str, List[Tuple[str, np.ndarray, str, str]]] = {}
    blind_raw: List[Tuple[str, np.ndarray, str, str]] = []
    unseen_spks: set[str] = set()
    dialect_counts: Dict[str, int] = {}

    try:
        ds = load_dataset("TwinkStart/KeSpeech", split="test", streaming=True)
        if hasattr(ds, "features") and ds.features and "audio" in ds.features:
            ds = ds.cast_column("audio", Audio(decode=False))
        total = 0
        for idx, row in enumerate(ds):
            if total >= max_total:
                break
            d_cls, raw_dialect, norm_dialect = classify_kespeech_dialect(row, unseen_dialects=unseen_dialects)
            if d_cls == "skip":
                continue
            x16 = decode_audio_dict(row.get("audio"))
            if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                continue
            spk, uid = extract_kespeech_speaker_and_uid(row, idx)
            safe_uid = _sanitize_uid(f"ks_{uid}")
            tag = f"kespeech_{norm_dialect}"
            rec = (safe_uid, x16, tag, spk)
            if d_cls == "unseen":
                blind_raw.append(rec)
                unseen_spks.add(spk)
            else:
                seen_by_spk.setdefault(spk, []).append(rec)
            dialect_counts[raw_dialect] = dialect_counts.get(raw_dialect, 0) + 1
            total += 1
    except Exception as e:
        print(f"[dialect] KeSpeech skipped: {e}", flush=True)

    tr_raw: List[Tuple[str, np.ndarray, str, str]] = []
    va_raw: List[Tuple[str, np.ndarray, str, str]] = []

    seen_spks = sorted(s for s in seen_by_spk.keys() if s not in unseen_spks)
    n_val = max(1, len(seen_spks) // 6) if len(seen_spks) >= 2 else 0
    val_spks = set(seen_spks[:n_val])
    for s, lst in seen_by_spk.items():
        if s in unseen_spks:
            # Never leak a speaker appearing in unseen blind into train or val!
            blind_raw.extend(lst)
        elif s in val_spks:
            va_raw.extend(lst)
        else:
            tr_raw.extend(lst)

    print(
        f"[dialect] KeSpeech counts={dialect_counts} | seen_tr={len(tr_raw)}, seen_va={len(va_raw)}, "
        f"UNSEEN_DIALECT_BLIND({unseen_dialects})={len(blind_raw)}",
        flush=True,
    )
    tr = align_raw_pool_with_ipa_teacher(teacher, tr_raw, keep_top_frac=0.82)
    va = align_raw_pool_with_ipa_teacher(teacher, va_raw, keep_top_frac=0.85)
    blind = align_raw_pool_with_ipa_teacher(teacher, blind_raw, keep_top_frac=0.88)
    return tr, va, blind


def load_multilingual_ipa(
    teacher: UniversalIpaTeacher,
) -> Tuple[List[dict], List[dict], List[dict]]:
    """
    Cross-lingual phonetic diversity via text-unbiased IPA teacher:
      - Vietnamese VIVOS (speaker-disjoint split via VIVOSSPK/VIVOSDEV regex / speaker_id) -> train + val
      - French & German MLS -> train + val
      - Spanish MLS -> 100% UNSEEN LANGUAGE BLIND EVAL!
    """
    from datasets import Audio, load_dataset

    tr_all: List[dict] = []
    va_all: List[dict] = []
    unseen_lang_blind: List[dict] = []

    # 1. Vietnamese VIVOS (speaker-disjoint!)
    vi_by_spk: Dict[str, List[Tuple[str, np.ndarray, str, str]]] = {}
    vi_total = 0
    try:
        ds = load_dataset("ademax/vivos-vie-speech2text", split="train", streaming=True)
        if hasattr(ds, "features") and ds.features and "audio" in ds.features:
            ds = ds.cast_column("audio", Audio(decode=False))
        for idx, row in enumerate(ds):
            if vi_total >= 1000:
                break
            x16 = decode_audio_dict(row.get("audio"))
            if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 14:
                continue
            spk_id = extract_vivos_speaker_id(row, idx)
            vi_by_spk.setdefault(spk_id, []).append((f"vivos_{spk_id}_{idx}", x16, "vietnamese_vivos", spk_id))
            vi_total += 1
    except Exception as e:
        print(f"[multilingual] VIVOS skipped: {e}", flush=True)

    if vi_by_spk:
        vi_spks = sorted(vi_by_spk.keys())
        n_val_spks = max(1, len(vi_spks) // 7) if len(vi_spks) >= 2 else 0
        val_spks = set(vi_spks[:n_val_spks])
        vi_tr_raw = [r for s, lst in vi_by_spk.items() if s not in val_spks for r in lst]
        vi_va_raw = [r for s, lst in vi_by_spk.items() if s in val_spks for r in lst]
        tr_all.extend(align_raw_pool_with_ipa_teacher(teacher, vi_tr_raw, 0.82))
        va_all.extend(align_raw_pool_with_ipa_teacher(teacher, vi_va_raw, 0.85))

    # 2. MLS French & German (train + dev), Spanish (100% unseen language blind eval!)
    for lang, tr_lim, va_lim, is_unseen_only in [
        ("french", 520, 80, False),
        ("german", 520, 80, False),
        ("spanish", 0, 140, True),
    ]:
        def _pull_mls(split_name: str, lim: int):
            raw = []
            if lim <= 0:
                return raw
            try:
                ds = load_dataset("facebook/multilingual_librispeech", lang, split=split_name, streaming=True)
                if hasattr(ds, "features") and ds.features and "audio" in ds.features:
                    ds = ds.cast_column("audio", Audio(decode=False))
                for idx, row in enumerate(ds):
                    if len(raw) >= lim:
                        break
                    x16 = decode_audio_dict(row.get("audio"))
                    if x16 is None or len(x16) < 4800 or len(x16) > 16000 * 13:
                        continue
                    spk = str(row.get("speaker_id") or f"mls_{lang}_{split_name}_s{idx // 8}")
                    raw.append((f"mls_{lang}_{split_name}_{idx}", x16, f"mls_{lang}", spk))
            except Exception as e:
                print(f"[multilingual] MLS {lang}/{split_name} skipped: {e}", flush=True)
            return raw

        if is_unseen_only:
            sp_raw = _pull_mls("dev", va_lim)
            unseen_lang_blind.extend(align_raw_pool_with_ipa_teacher(teacher, sp_raw, 0.88))
        else:
            tr_all.extend(align_raw_pool_with_ipa_teacher(teacher, _pull_mls("train", tr_lim), 0.82))
            va_all.extend(align_raw_pool_with_ipa_teacher(teacher, _pull_mls("dev", va_lim), 0.85))

    return tr_all, va_all, unseen_lang_blind


def add_independent_mms_dialect_syl_tasks(
    collector: BlindEvalCollector,
    canto_val_txt: Sequence[Tuple[str, np.ndarray, str]],
    minnan_val_txt: Sequence[Tuple[str, np.ndarray, str]],
) -> int:
    """
    Independent human-transcript-anchored syllable ground truth on unseen Cantonese MDCC
    and Taiwanese Minnan using `torchaudio.pipelines.MMS_FA` (supports CJK Cantonese via
    `pycantonese.characters_to_jyutping` as well as Latin Jyutping).
    """
    from dataset.align_dialects_mms import MmsGpuAligner, parse_tailo_syllable

    added = 0
    try:
        aligner = MmsGpuAligner()
        for uid, x16, txt in canto_val_txt[:90]:
            parsed = cantonese_text_to_parsed_jyutping(txt)
            if not parsed:
                continue
            res = aligner.align_utterance(x16, parsed)
            if res is None:
                continue
            phones, syls, conf = res
            if conf >= 0.45 and len(syls) >= 3:
                syl_pairs = [(s, e) for s, e, _ in syls]
                collector.add_utterance_tasks(
                    f"ind_canto_{_sanitize_uid(uid)}", "dialect_syl_ind", x16, phones, syl_pairs, max_phone_tasks=0, max_syl_tasks=2
                )
                added += 1
        for uid, x16, roman in minnan_val_txt[:80]:
            parsed = [p for tok in re.split(r"[\s\-]+", roman) if (p := parse_tailo_syllable(tok))]
            if not parsed:
                continue
            res = aligner.align_utterance(x16, parsed)
            if res is None:
                continue
            phones, syls, conf = res
            if conf >= 0.45 and len(syls) >= 3:
                syl_pairs = [(s, e) for s, e, _ in syls]
                collector.add_utterance_tasks(
                    f"ind_minnan_{_sanitize_uid(uid)}", "dialect_syl_ind", x16, phones, syl_pairs, max_phone_tasks=0, max_syl_tasks=2
                )
                added += 1
        del aligner
        if torch is not None and torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception as e:
        msg = f"[WARN][blind-eval] Independent MMS_FA dialect syllable pass failed/skipped: {e}"
        logger.warning(msg)
        print(msg, flush=True)

    if added == 0:
        warn_zero = "[WARN][blind-eval] Independent MMS_FA dialect syllable pass produced added == 0 tasks!"
        logger.warning(warn_zero)
        print(warn_zero, flush=True)
    else:
        print(f"[blind-eval] Added {added} independent MMS_FA Cantonese/Minnan syllable utterances", flush=True)
    return added


def resolve_blind_out_path(out_dir: Path, blind_out: Optional[str]) -> Path:
    """Resolve `--blind-out` archive path (creating parent directories automatically) or default to `out_dir / 'blind_eval_bundle.tar.gz'`."""
    if blind_out is not None and str(blind_out).strip():
        p = Path(blind_out)
        p.parent.mkdir(parents=True, exist_ok=True)
        return p
    out_p = Path(out_dir)
    out_p.mkdir(parents=True, exist_ok=True)
    return out_p / "blind_eval_bundle.tar.gz"


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Prepare streaming dataset shards & blind eval bundle for TGrid-Seg 2.0")
    ap.add_argument("--out-dir", type=str, default="/content/seg2_data")
    ap.add_argument("--blind-dir", type=str, default="/content/seg2_blind_eval")
    ap.add_argument(
        "--blind-out",
        type=str,
        default=None,
        help="Optional explicit output path for blind_eval_bundle.tar.gz (defaults to <out-dir>/blind_eval_bundle.tar.gz)",
    )
    ap.add_argument("--work-dir", type=str, default="/content/seg2_work")
    ap.add_argument("--aug-copies", type=int, default=2)
    ap.add_argument("--smoke", action="store_true", help="Fast 2-minute sanity check with tiny caps")
    return ap


def main():
    ap = build_arg_parser()
    args = ap.parse_args()

    t_start = time.time()
    out_dir = Path(args.out_dir)
    blind_dir = Path(args.blind_dir)
    work_dir = Path(args.work_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    work_dir.mkdir(parents=True, exist_ok=True)
    blind_tar_path = resolve_blind_out_path(out_dir, args.blind_out)

    rng = np.random.default_rng(20261130)
    scale = 0.04 if args.smoke else 1.0

    max_tr_frames = 800_000 if args.smoke else 14_000_000
    max_va_frames = 150_000 if args.smoke else 1_800_000
    tr_writer = MemmapShardWriter(out_dir, "train", max_frames=max_tr_frames)
    va_writer = MemmapShardWriter(out_dir, "val", max_frames=max_va_frames)
    blind_col = BlindEvalCollector(blind_dir)

    # 0. RIR & Noise bank
    rir_bank = generate_synthetic_rir_bank(n_rirs=260, sr=16000, seed=2026)
    noise_bank = load_noise_bank(
        max_esc50=40 if args.smoke else 520,
        max_gtzan=20 if args.smoke else 260,
    )

    # 1. Layer 1 Gold Corpora (strictly separating `val_items` for `va_writer`/calibration vs `blind_items` for `blind_col`!)
    gold_cal_pool: List[dict] = []

    tr, va = load_thchs30_split(max_train=max(20, int(1600 * scale)), max_val=max(10, int(240 * scale)))
    val_items, blind_items = split_val_and_blind(va)
    gold_cal_pool.extend(val_items[:60])
    write_split_views(tr, tr_writer, rng, rir_bank, noise_bank, is_train=True, aug_copies=args.aug_copies)
    write_split_views(val_items, va_writer, rng, rir_bank, noise_bank, is_train=False)
    for it in blind_items[:110]:
        blind_col.add_utterance_tasks(it["id"], "zh_real", it["audio"], it["phones"], it["syllables"], 3, 2)
    del tr, va, val_items, blind_items
    gc.collect()

    tr, va = load_timit_split(max_train=max(20, int(2400 * scale)), max_val=max(10, int(260 * scale)))
    val_items, blind_items = split_val_and_blind(va)
    gold_cal_pool.extend(val_items[:60])
    write_split_views(tr, tr_writer, rng, rir_bank, noise_bank, is_train=True, aug_copies=args.aug_copies)
    write_split_views(val_items, va_writer, rng, rir_bank, noise_bank, is_train=False)
    for it in blind_items[:90]:
        blind_col.add_utterance_tasks(it["id"], "en_real", it["audio"], it["phones"], it["syllables"], 3, 1)
    del tr, va, val_items, blind_items
    gc.collect()

    tr, va = load_l2arctic_split(work_dir, max_per_train=max(10, int(200 * scale)), max_per_val=max(10, int(120 * scale)))
    val_items, blind_items = split_val_and_blind(va)
    write_split_views(tr, tr_writer, rng, rir_bank, noise_bank, is_train=True, aug_copies=args.aug_copies)
    write_split_views(val_items, va_writer, rng, rir_bank, noise_bank, is_train=False)
    for it in blind_items[:60]:
        blind_col.add_utterance_tasks(it["id"], "en_real", it["audio"], it["phones"], it["syllables"], 2, 1)
    del tr, va, val_items, blind_items
    gc.collect()

    tr, va = load_librispeech_mfa_split(max_train=max(20, int(800 * scale)), max_val=max(10, int(140 * scale)))
    val_items, blind_items = split_val_and_blind(va)
    write_split_views(tr, tr_writer, rng, rir_bank, noise_bank, is_train=True, aug_copies=args.aug_copies)
    write_split_views(val_items, va_writer, rng, rir_bank, noise_bank, is_train=False)
    for it in blind_items[:60]:
        blind_col.add_utterance_tasks(it["id"], "en_real", it["audio"], it["phones"], it["syllables"], 2, 1)
    del tr, va, val_items, blind_items
    gc.collect()

    # 2. Initialize & Calibrate Text-Unbiased Universal IPA Teacher (ONLY on `val_items`, zero blind exposure!)
    teacher = UniversalIpaTeacher()
    cal_stats = teacher.calibrate_on_gold(gold_cal_pool, max_items=120)
    del gold_cal_pool
    gc.collect()

    # 3. Layer 2: Chinese Dialects (strictly disjoint train / val / blind!)
    tr, va, canto_blind_ipa, canto_blind_txt = load_cantonese_mdcc_ipa(
        teacher,
        max_train=max(20, int(1800 * scale)),
        max_val=max(10, int(240 * scale)),
        return_blind_ipa=True,
    )
    write_split_views(tr, tr_writer, rng, rir_bank, noise_bank, is_train=True, aug_copies=args.aug_copies)
    write_split_views(va, va_writer, rng, rir_bank, noise_bank, is_train=False)
    for it in canto_blind_ipa[:90]:
        blind_col.add_utterance_tasks(it["id"], "dialect_seen_spk_unseen", it["audio"], it["phones"], it["syllables"], 3, 2)
    del tr, va, canto_blind_ipa
    gc.collect()

    tr, va, minnan_blind_ipa, minnan_blind_txt = load_minnan_ipa(
        teacher,
        max_total=max(30, int(1300 * scale)),
        return_blind_ipa=True,
    )
    write_split_views(tr, tr_writer, rng, rir_bank, noise_bank, is_train=True, aug_copies=args.aug_copies)
    write_split_views(va, va_writer, rng, rir_bank, noise_bank, is_train=False)
    for it in minnan_blind_ipa[:80]:
        blind_col.add_utterance_tasks(it["id"], "dialect_seen_spk_unseen", it["audio"], it["phones"], it["syllables"], 3, 2)
    del tr, va, minnan_blind_ipa
    gc.collect()

    tr, va, ks_unseen_blind = load_kespeech_ipa(teacher, max_total=max(40, int(1600 * scale)))
    val_items, blind_items = split_val_and_blind(va)
    write_split_views(tr, tr_writer, rng, rir_bank, noise_bank, is_train=True, aug_copies=args.aug_copies)
    write_split_views(val_items, va_writer, rng, rir_bank, noise_bank, is_train=False)
    for it in blind_items[:60]:
        blind_col.add_utterance_tasks(it["id"], "dialect_seen_spk_unseen", it["audio"], it["phones"], it["syllables"], 2, 1)
    for it in ks_unseen_blind[:140]:
        blind_col.add_utterance_tasks(it["id"], "dialect_unseen_region", it["audio"], it["phones"], it["syllables"], 3, 2)
    del tr, va, val_items, blind_items, ks_unseen_blind
    gc.collect()

    # 4. Layer 3: Cross-Lingual Phonetic Diversity (Vietnamese, French, German + UNSEEN Spanish blind eval!)
    if not args.smoke:
        tr, va, unseen_lang_blind = load_multilingual_ipa(teacher)
        write_split_views(tr, tr_writer, rng, rir_bank, noise_bank, is_train=True, aug_copies=args.aug_copies)
        write_split_views(va, va_writer, rng, rir_bank, noise_bank, is_train=False)
        for it in unseen_lang_blind[:100]:
            blind_col.add_utterance_tasks(it["id"], "unseen_lang_es", it["audio"], it["phones"], it["syllables"], 3, 2)
        del tr, va, unseen_lang_blind
        gc.collect()

    del teacher
    if torch is not None and torch.cuda.is_available():
        torch.cuda.empty_cache()
    gc.collect()

    # 5. Independent MMS_FA transcript-anchored syllable ground truth for Cantonese & Minnan (from blind_records only!)
    add_independent_mms_dialect_syl_tasks(blind_col, canto_blind_txt, minnan_blind_txt)
    del canto_blind_txt, minnan_blind_txt, noise_bank, rir_bank
    gc.collect()

    tr_meta = tr_writer.finalize()
    va_meta = va_writer.finalize()
    blind_meta = blind_col.finalize_bundle(blind_tar_path)

    meta = {
        "teacher_calibration": cal_stats,
        "train": tr_meta,
        "val": va_meta,
        "blind_eval": blind_meta,
        "elapsed_sec": round(time.time() - t_start, 1),
    }
    (out_dir / "seg2_data_meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[prepare_seg_v2] DONE in {meta['elapsed_sec']}s: {json.dumps(meta, ensure_ascii=False)}", flush=True)


if __name__ == "__main__":
    main()
