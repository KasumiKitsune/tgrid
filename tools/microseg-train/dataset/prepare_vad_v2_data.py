"""
Clean, zero-pollution dataset preparation pipeline for `TGrid-VAD 2.0`.

Downloads & caches 16 kHz mono float32 waveforms + Silero VAD v5 / Gold phone cross-validated
frame masks (eliminating MMS_FA CTC swiss-cheese holes!) into a compact directory cache:
  - Gold-aligned speech (Mandarin THCHS-30, English TIMIT, L2-ARCTIC, LibriSpeech MFA):
      exact frame-level y_vad, y_obstruent, y_stop_cl + boundary transition ignore masks (+/-30 ms)
  - Dialect & Multilingual speech (Cantonese MDCC, Minnan Sutiau, KeSpeech regional dialects,
      Vietnamese VIVOS, French MLS) with strict speaker-disjoint train/val splits:
      Silero VAD v5 + energy-envelope consensus y_vad with ambiguity ignore masks (obs/stop masked=0)
  - Real Non-Speech Hard Negatives (strictly vocal-free!):
      GTZAN pure instrumental music (`classical` / `jazz` whitelist + Silero `max(p) < 0.35` filter),
      ESC-50 non-human environmental sounds (strictly excluding 10 human vocal/body categories, targets 20..29),
      plus realistic multi-reflection room RIRs.
"""
from __future__ import annotations

import argparse
import io
import json
import logging
import math
import os
import re
import sys
import time
import zipfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple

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
    classify_kespeech_dialect,
    extract_kespeech_speaker_and_uid,
    extract_minnan_speaker_id,
    extract_vivos_speaker_id,
)
from dataset.ipa_manner_map import (
    MANNER_BURST_ASP,
    MANNER_FRIC_VL,
    MANNER_SIL,
    MANNER_STOP_CL,
    NEEDS_CLOSURE_BURST_SPLIT,
    map_phone_to_manner,
    split_closure_burst,
)
from dataset.prepare_corpora import (
    ESC50_HUMAN_CATEGORIES,
    ESC50_HUMAN_TARGETS,
    GTZAN_INSTRUMENTAL_GENRES,
    _decode_audio_dict,
    decode_audio_dict,
    fast_resample_to_16k,
    is_esc50_human_row,
    is_gtzan_instrumental_row,
    load_l2arctic_zips,
    load_librispeech_mfa_hf,
    load_thchs30_hf,
    load_timit_hf,
    resolve_gtzan_genre,
)

_decode_audio = _decode_audio_dict
logger = logging.getLogger(__name__)


def load_silero_vad_model(device: torch.device):
    """Load Silero VAD v5 model (MIT license) on CPU/GPU."""
    try:
        from silero_vad import load_silero_vad

        model = load_silero_vad()
    except Exception:
        model, _ = torch.hub.load(
            repo_or_dir="snakers4/silero-vad",
            model="silero_vad",
            force_reload=False,
            onnx=False,
            trust_repo=True,
        )
    model = model.to(device).eval()
    return model


@_no_grad
def run_silero_batch_100hz(
    audios: List[np.ndarray],
    silero_model,
    device: torch.device,
    batch_size: int = 64,
) -> List[np.ndarray]:
    """
    Batched GPU Silero VAD v5 inference (~100x faster than per-chunk .item() sync!).
    Processes `batch_size` utterances simultaneously in length-sorted buckets and interpolates
    the 32 ms chunk probabilities onto the exact 100 Hz (10 ms) frame grid.
    """
    n_total = len(audios)
    results: List[Optional[np.ndarray]] = [None] * n_total
    if n_total == 0:
        return []

    chunk = 512
    order = sorted(range(n_total), key=lambda i: audios[i].size)
    t0 = time.time()

    for b_start in range(0, n_total, batch_size):
        b_idx = order[b_start : b_start + batch_size]
        B = len(b_idx)
        max_len = max(audios[i].size for i in b_idx)
        n_chunks = max(1, (max_len + chunk - 1) // chunk)
        buf = np.zeros((B, n_chunks * chunk), dtype=np.float32)
        for row_i, orig_i in enumerate(b_idx):
            a = audios[orig_i]
            if a.size == 0:
                continue
            pk = float(np.max(np.abs(a)))
            if 1e-4 < pk < 0.05:
                buf[row_i, : a.size] = a * (0.25 / pk)
            else:
                buf[row_i, : a.size] = a

        x_b = torch.from_numpy(buf.reshape(B, n_chunks, chunk)).to(device)
        silero_model.reset_states()
        outs = []
        for c_i in range(n_chunks):
            p = silero_model(x_b[:, c_i, :], 16000)
            outs.append(p.reshape(B))
        probs_b = torch.stack(outs, dim=1).detach().cpu().numpy()

        for row_i, orig_i in enumerate(b_idx):
            n = audios[orig_i].size
            t_len = max(1, (n + 80) // 160)
            if n < chunk:
                results[orig_i] = np.zeros((t_len,), dtype=np.float32)
                continue
            nc_u = (n + chunk - 1) // chunk
            p32 = probs_b[row_i, :nc_u]
            c_32 = (np.arange(nc_u, dtype=np.float64) * 512.0 + 256.0) / 16000.0
            c_10 = (np.arange(t_len, dtype=np.float64) * 160.0 + 80.0) / 16000.0
            results[orig_i] = np.interp(c_10, c_32, p32).astype(np.float32)

        if (b_start + B) % 2048 < batch_size or (b_start + B) == n_total:
            print(f"  [silero-batch] {b_start + B}/{n_total} ({time.time()-t0:.1f}s)", flush=True)

    return [r for r in results if r is not None]


def compute_frame_rms_db(audio: np.ndarray) -> np.ndarray:
    n = audio.size
    t_len = max(1, (n + 80) // 160)
    pad = 200
    x_pad = np.pad(audio, (pad, pad + 400), mode="constant")
    centers = np.arange(t_len, dtype=np.int64) * 160 + 80 + pad
    idx = centers[:, None] - 200 + np.arange(400, dtype=np.int64)[None, :]
    frames = x_pad[idx].astype(np.float64)
    return (10.0 * np.log10(np.mean(frames * frames, axis=1) + 1e-10)).astype(np.float32)


def _apply_transition_ignore_mask(y: np.ndarray, mask: np.ndarray, radius: int = 3) -> np.ndarray:
    """Mask out +/- `radius` frames (default +/-30 ms) around every 0<->1 transition in y."""
    out = mask.copy()
    if y.size <= 1:
        return out
    edges = np.nonzero(y[1:] != y[:-1])[0]
    for e in edges:
        lo = max(0, int(e) - radius + 1)
        hi = min(y.size, int(e) + radius + 1)
        out[lo:hi] = 0.0
    return out


def build_gold_vad_targets(
    audio: np.ndarray,
    phones: List[Tuple[float, float, str]],
    alphabet: str,
    p_silero: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Build clean [T, 3] targets and [T, 3] masks for gold-aligned speech:
      col 0: vad, col 1: obstruent (FRIC_VL | BURST_ASP), col 2: stop_cl (STOP_CL)
    Eliminates swiss-cheese holes and masks +/-30 ms ambiguous transition edges.
    """
    t_len = p_silero.size
    manner = np.zeros((t_len,), dtype=np.int32)
    for xmin, xmax, lbl in phones:
        m = map_phone_to_manner(lbl, alphabet=alphabet)
        if m == NEEDS_CLOSURE_BURST_SPLIT:
            sub_segs, _ = split_closure_burst(audio, xmin, xmax)
            for ss, se, sm in sub_segs:
                f0 = max(0, int(round(ss * 100.0)))
                f1 = min(t_len, int(round(se * 100.0)))
                if f1 > f0:
                    manner[f0:f1] = sm
        else:
            f0 = max(0, int(round(xmin * 100.0)))
            f1 = min(t_len, int(round(xmax * 100.0)))
            if f1 > f0:
                manner[f0:f1] = m

    y = np.zeros((t_len, 3), dtype=np.float32)
    mask = np.ones((t_len, 3), dtype=np.float32)

    y[:, 1] = ((manner == MANNER_FRIC_VL) | (manner == MANNER_BURST_ASP)).astype(np.float32)
    y[:, 2] = (manner == MANNER_STOP_CL).astype(np.float32)

    active_non_stop = (manner != MANNER_SIL) & (manner != MANNER_STOP_CL)
    y[:, 0] = active_non_stop.astype(np.float32)

    i = 0
    while i < t_len:
        if manner[i] == MANNER_STOP_CL:
            j = i
            while j < t_len and manner[j] == MANNER_STOP_CL:
                j += 1
            dur_f = j - i
            has_left_speech = i > 0 and active_non_stop[i - 1]
            has_right_speech = j < t_len and active_non_stop[j]
            if dur_f <= 8 and (has_left_speech or has_right_speech):
                y[i:j, 0] = 1.0
            else:
                mask[i:j, 0] = 0.0
            i = j
        else:
            i += 1

    sil_conflict = (manner == MANNER_SIL) & (p_silero > 0.45)
    mask[sil_conflict, 0] = 0.0

    mask[:, 0] = _apply_transition_ignore_mask(y[:, 0], mask[:, 0], radius=3)
    return y, mask


def build_consensus_vad_targets(
    audio: np.ndarray,
    p_silero: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Build zero-hole consensus VAD labels for unaligned dialect/multilingual corpora
    using Silero VAD v5 + frame RMS energy envelope cross-validation.
    """
    t_len = p_silero.size
    e_db = compute_frame_rms_db(audio)
    nf = float(np.percentile(e_db, 10))

    y = np.zeros((t_len, 3), dtype=np.float32)
    mask = np.zeros((t_len, 3), dtype=np.float32)

    pos = p_silero >= 0.50
    neg = (p_silero <= 0.15) & (e_db <= nf + 6.0)

    i = 0
    while i < t_len:
        if not pos[i]:
            j = i
            while j < t_len and not pos[j]:
                j += 1
            if i > 0 and j < t_len and (j - i) <= 12:
                neg[i:j] = False
                if float(np.mean(e_db[i:j])) > nf + 4.0:
                    pos[i:j] = True
            i = j
        else:
            i += 1

    y[pos, 0] = 1.0
    mask[pos | neg, 0] = 1.0
    mask[:, 0] = _apply_transition_ignore_mask(y[:, 0], mask[:, 0], radius=3)
    return y, mask


def _split_items_by_speaker(items: List[dict], val_ratio: float = 0.12) -> Tuple[List[dict], List[dict]]:
    if not items:
        return [], []
    if len(items) == 1:
        return list(items), []
    by_spk: Dict[str, List[dict]] = {}
    for it in items:
        spk = str(it.get("speaker_id") or it["id"])
        by_spk.setdefault(spk, []).append(it)
    spks = sorted(by_spk.keys())
    if len(spks) < 2:
        n_val = max(1, int(round(len(items) * val_ratio)))
        return items[:-n_val], items[-n_val:]
    n_val_spks = max(1, int(round(len(spks) * val_ratio)))
    if n_val_spks >= len(spks):
        n_val_spks = len(spks) - 1
    val_spks = set(spks[:n_val_spks])
    tr = [it for s, lst in by_spk.items() if s not in val_spks for it in lst]
    va = [it for s, lst in by_spk.items() if s in val_spks for it in lst]
    return tr, va


def load_unaligned_dialects_multilingual(
    max_per_corpus: int = 800,
) -> Tuple[List[dict], List[dict]]:
    """
    Load clean unaligned real speech from dialects & multiple languages (NO MMS_FA!).
    Returns `(train_items, val_items)` with strict speaker-disjoint & dialect-filtered splits.
    """
    from datasets import Audio, load_dataset

    train_out: List[dict] = []
    val_out: List[dict] = []

    def _pull_rows(repo: str, config: Optional[str], split: str, tag: str, limit: int) -> List[Tuple[int, dict, np.ndarray]]:
        rows_out: List[Tuple[int, dict, np.ndarray]] = []
        t0 = time.time()
        try:
            ds = (
                load_dataset(repo, config, split=split, streaming=True)
                if config is not None
                else load_dataset(repo, split=split, streaming=True)
            )
            if hasattr(ds, "features") and ds.features:
                for cname, feat in ds.features.items():
                    if isinstance(feat, Audio):
                        ds = ds.cast_column(cname, Audio(decode=False))
            for idx, row in enumerate(ds):
                if len(rows_out) >= limit:
                    break
                aud = row.get("audio") or row.get("speech") or row.get("path")
                x16 = _decode_audio_dict(aud)
                if x16 is None or x16.size < 8000 or x16.size > 16000 * 14:
                    continue
                if float(np.max(np.abs(x16))) < 1e-3:
                    continue
                rows_out.append((idx, row, x16))
            print(f"[vad2-data] {tag} ({split}): {len(rows_out)} raw utts in {time.time()-t0:.1f}s", flush=True)
        except Exception as e:
            print(f"[vad2-data] WARN {tag} ({repo} {split}) failed: {e}", flush=True)
        return rows_out

    # 1. Cantonese MDCC (explicit train / validation splits)
    for idx, _, x16 in _pull_rows("ming030890/mdcc", None, "train", "mdcc_yue", max_per_corpus):
        train_out.append({"id": f"mdcc_yue_tr_{idx}", "corpus": "mdcc_yue", "audio": x16})
    for idx, _, x16 in _pull_rows("ming030890/mdcc", None, "validation", "mdcc_yue", max(80, max_per_corpus // 8)):
        val_out.append({"id": f"mdcc_yue_va_{idx}", "corpus": "mdcc_yue", "audio": x16})

    # 2. Taiwanese Minnan (speaker-disjoint split)
    minnan_items = []
    for idx, row, x16 in _pull_rows("sarahwei/Taiwanese-Minnan-Sutiau", None, "train", "minnan", max_per_corpus):
        uid = f"minnan_{idx}"
        spk = extract_minnan_speaker_id(row, "minnan", idx, uid)
        minnan_items.append({"id": uid, "speaker_id": spk, "corpus": "minnan", "audio": x16})
    mn_tr, mn_va = _split_items_by_speaker(minnan_items, val_ratio=0.12)
    train_out.extend(mn_tr)
    val_out.extend(mn_va)

    # 3. KeSpeech Regional Dialects (case-insensitive dialect filtering, skip Mandarin/unknown, speaker-disjoint + unseen holdout!)
    ke_seen_items: List[dict] = []
    ke_unseen_items: List[dict] = []
    ke_unseen_spks: set[str] = set()
    try:
        t0 = time.time()
        ds_ke = load_dataset("TwinkStart/KeSpeech", split="test", streaming=True)
        if hasattr(ds_ke, "features") and ds_ke.features:
            for cname, feat in ds_ke.features.items():
                if isinstance(feat, Audio):
                    ds_ke = ds_ke.cast_column(cname, Audio(decode=False))
        kept_ke = 0
        for idx, row in enumerate(ds_ke):
            if kept_ke >= max_per_corpus:
                break
            d_cls, _, norm_dialect = classify_kespeech_dialect(row)
            if d_cls == "skip":
                continue
            aud = row.get("audio") or row.get("speech") or row.get("path")
            x16 = _decode_audio_dict(aud)
            if x16 is None or x16.size < 8000 or x16.size > 16000 * 14:
                continue
            if float(np.max(np.abs(x16))) < 1e-3:
                continue
            spk, uid = extract_kespeech_speaker_and_uid(row, idx)
            entry = {
                "id": f"kespeech_{uid}",
                "speaker_id": spk,
                "dialect": norm_dialect,
                "corpus": "kespeech",
                "audio": x16,
            }
            if d_cls == "unseen":
                ke_unseen_items.append(entry)
                ke_unseen_spks.add(spk)
            else:
                ke_seen_items.append(entry)
            kept_ke += 1
        print(
            f"[vad2-data] kespeech: seen={len(ke_seen_items)}, unseen_holdout={len(ke_unseen_items)} in {time.time()-t0:.1f}s",
            flush=True,
        )
    except Exception as e:
        print(f"[vad2-data] WARN kespeech failed: {e}", flush=True)

    ke_seen_filtered = [it for it in ke_seen_items if it["speaker_id"] not in ke_unseen_spks]
    ke_seen_leak_to_val = [it for it in ke_seen_items if it["speaker_id"] in ke_unseen_spks]
    ke_tr, ke_va = _split_items_by_speaker(ke_seen_filtered, val_ratio=0.14)
    train_out.extend(ke_tr)
    val_out.extend(ke_va)
    val_out.extend(ke_seen_leak_to_val)
    val_out.extend(ke_unseen_items)

    # 4. Vietnamese VIVOS (speaker-disjoint split via VIVOSSPK/VIVOSDEV regex / speaker_id)
    vi_items = []
    for idx, row, x16 in _pull_rows("ademax/vivos-vie-speech2text", None, "train", "vivos_vi", max(2, max_per_corpus // 2)):
        spk = extract_vivos_speaker_id(row, idx)
        vi_items.append({"id": f"vivos_vi_{spk}_{idx}", "speaker_id": spk, "corpus": "vivos_vi", "audio": x16})
    vi_tr, vi_va = _split_items_by_speaker(vi_items, val_ratio=0.14)
    train_out.extend(vi_tr)
    val_out.extend(vi_va)

    # 5. French MLS
    for idx, _, x16 in _pull_rows("facebook/multilingual_librispeech", "french", "train", "mls_fr", max(2, max_per_corpus // 2)):
        train_out.append({"id": f"mls_fr_tr_{idx}", "corpus": "mls_fr", "audio": x16})
    for idx, _, x16 in _pull_rows("facebook/multilingual_librispeech", "french", "dev", "mls_fr", 60):
        val_out.append({"id": f"mls_fr_va_{idx}", "corpus": "mls_fr", "audio": x16})

    return train_out, val_out


def load_real_music_and_noise_pools(
    max_esc50: int = 1800,
    max_musan_music: int = 1200,
    max_musan_noise: int = 800,
    silero_model=None,
    device: Optional[torch.device] = None,
) -> Tuple[List[np.ndarray], List[np.ndarray]]:
    """
    Load real vocal-free music and non-human environmental noise pools from HuggingFace:
      1. `ashraq/esc50`: strictly drops all 10 human vocal/body categories (`ESC50_HUMAN_CATEGORIES` / targets 20..29).
      2. `GTZAN`: strict pure-instrumental genre whitelist (`classical`, `jazz`) + Silero VAD screen (`max(p_silero) < 0.35`)
         when `silero_model` is loaded, eliminating vocal jazz & opera singing.
    Returns `(music_pool, noise_pool)` as 16 kHz float32 arrays.
    """
    from datasets import Audio, load_dataset

    music_pool: List[np.ndarray] = []
    noise_pool: List[np.ndarray] = []
    dev = device or (torch.device("cpu") if torch is not None else None)

    # 1. Non-human ESC-50 environmental recordings (excluding 10 human categories, targets 20..29)
    try:
        t0 = time.time()
        ds = load_dataset("ashraq/esc50", split="train", streaming=True)
        if hasattr(ds, "features") and ds.features and "audio" in ds.features:
            ds = ds.cast_column("audio", Audio(decode=False))
        skipped_human = 0
        for row in ds:
            if len(noise_pool) >= max_esc50:
                break
            if is_esc50_human_row(row):
                skipped_human += 1
                continue
            x16 = _decode_audio_dict(row.get("audio"))
            if x16 is not None and x16.size >= 16000 and float(np.max(np.abs(x16))) > 1e-4:
                noise_pool.append(x16)
        print(
            f"[vad2-data] ESC-50 non-human loaded: {len(noise_pool)} clips (dropped {skipped_human} human clips) in {time.time()-t0:.1f}s",
            flush=True,
        )
    except Exception as e:
        print(f"[vad2-data] WARN ESC-50 failed: {e}", flush=True)

    # 2. Pure-instrumental GTZAN music (`classical` / `jazz` whitelist + optional Silero vocal screen)
    music_fallbacks = [
        ("sanchit-gandhi/gtzan", None, "train"),
        ("confit/gtzan-parquet", None, "train"),
    ]
    for repo, cfg, split in music_fallbacks:
        if len(music_pool) >= min(700, max_musan_music):
            break
        try:
            t0 = time.time()
            ds = (
                load_dataset(repo, cfg, split=split, streaming=True)
                if cfg
                else load_dataset(repo, split=split, streaming=True)
            )
            genre_feat = None
            if hasattr(ds, "features") and ds.features:
                genre_feat = ds.features.get("genre")
                for cname, feat in ds.features.items():
                    if isinstance(feat, Audio):
                        ds = ds.cast_column(cname, Audio(decode=False))

            cand_segs: List[np.ndarray] = []
            for row in ds:
                if len(music_pool) >= max_musan_music:
                    break
                if not is_gtzan_instrumental_row(row, genre_feat=genre_feat):
                    continue
                x16 = _decode_audio_dict(row.get("audio"))
                if x16 is None or x16.size < 32000:
                    continue
                if x16.size < 16000 * 15:
                    if float(np.max(np.abs(x16))) > 1e-4:
                        cand_segs.append(x16)
                else:
                    max_end = max(16000 * 15, min(x16.size - 16000 * 15 + 1, 16000 * 30))
                    for start in range(0, max_end, 16000 * 15):
                        seg = x16[start : start + 16000 * 15]
                        if seg.size >= 32000 and float(np.max(np.abs(seg))) > 1e-4:
                            cand_segs.append(seg)

                if len(cand_segs) >= 32:
                    if silero_model is not None:
                        probs = run_silero_batch_100hz(cand_segs, silero_model, dev, batch_size=32)
                        for seg, p_sil in zip(cand_segs, probs):
                            if len(music_pool) >= max_musan_music:
                                break
                            if p_sil.size == 0 or float(np.max(p_sil)) < 0.35:
                                music_pool.append(seg)
                    else:
                        music_pool.extend(cand_segs[: max_musan_music - len(music_pool)])
                    cand_segs = []

            if cand_segs and len(music_pool) < max_musan_music:
                if silero_model is not None:
                    probs = run_silero_batch_100hz(cand_segs, silero_model, dev, batch_size=32)
                    for seg, p_sil in zip(cand_segs, probs):
                        if len(music_pool) >= max_musan_music:
                            break
                        if p_sil.size == 0 or float(np.max(p_sil)) < 0.35:
                            music_pool.append(seg)
                else:
                    music_pool.extend(cand_segs[: max_musan_music - len(music_pool)])

            print(
                f"[vad2-data] Instrumental music ({repo}) loaded: {len(music_pool)} clips in {time.time()-t0:.1f}s",
                flush=True,
            )
            if len(music_pool) > 0:
                break
        except Exception as e:
            print(f"[vad2-data] Music source {repo} unavailable: {e}", flush=True)

    return music_pool, noise_pool


def load_real_rirs(max_rirs: int = 250) -> List[np.ndarray]:
    """Generate diverse realistic multi-reflection + diffuse-tail room RIRs (RT60 0.12-0.95s)."""
    rirs: List[np.ndarray] = []
    rng = np.random.default_rng(2026)
    while len(rirs) < max_rirs:
        rt60 = float(rng.uniform(0.12, 0.95))
        n = int(16000 * min(rt60 * 1.1, 0.9))
        t = np.arange(n, dtype=np.float64) / 16000.0
        decay = np.exp(-6.907755 * t / rt60)
        rir = rng.standard_normal(n) * decay * 0.22
        rir[0] = 1.0
        for _ in range(int(rng.integers(5, 13))):
            idx = int(rng.integers(64, min(n - 1, 960)))
            rir[idx] += float(rng.uniform(0.15, 0.60)) * (1.0 if rng.random() > 0.5 else -1.0) * decay[idx]
        norm = float(np.sqrt(np.sum(rir * rir) + 1e-12))
        rirs.append((rir / norm).astype(np.float32))
    print(f"[vad2-data] Total RIR pool ready: {len(rirs)}", flush=True)
    return rirs


def split_wave_pool(
    pool: List[np.ndarray],
    rng: Optional[np.random.Generator] = None,
    val_frac: float = 0.12,
) -> Tuple[List[np.ndarray], List[np.ndarray]]:
    """
    Split non-speech wave pool into strictly disjoint `(train_pool, val_pool)`:
      - `len(pool) == 0` -> `([], [])`
      - `len(pool) == 1` -> warns and returns `(list(pool), [])` (NEVER duplicates into both!)
      - `2 <= len(pool) < 10` -> `n_val = max(1, len(pool) // 5)`, returns `(ordered[:-n_val], ordered[-n_val:])`
      - `len(pool) >= 10` -> `n_val = min(len(pool) - 1, max(2, int(round(len(pool) * val_frac))))`
    """
    n = len(pool)
    if n == 0:
        return [], []
    if n == 1:
        msg = "[WARN][vad2-data] Wave pool has only 1 clip; assigning to train only (val=[]) to prevent leakage!"
        logger.warning(msg)
        print(msg, flush=True)
        return [pool[0]], []

    ordered = [pool[int(i)] for i in rng.permutation(n)] if rng is not None else list(pool)
    if n < 10:
        n_val = max(1, n // 5)
    else:
        n_val = min(n - 1, max(2, int(round(n * val_frac))))
    return ordered[:-n_val], ordered[-n_val:]


def _save_speech_shard(prefix_dir: Path, name: str, items: List[dict]) -> None:
    """Save processed speech items as zero-copy memmap-friendly .npy files (low peak RAM!)."""
    import gc

    total_a = sum(it["audio"].size for it in items)
    total_f = sum(it["y"].shape[0] for it in items)
    a_off = np.zeros((len(items) + 1,), dtype=np.int64)
    f_off = np.zeros((len(items) + 1,), dtype=np.int64)
    corpora = [it["corpus"] for it in items]

    if total_a == 0 or total_f == 0:
        np.save(prefix_dir / f"{name}_audio.npy", np.zeros((0,), dtype=np.float32))
        np.save(prefix_dir / f"{name}_y.npy", np.zeros((0, 3), dtype=np.uint8))
        np.save(prefix_dir / f"{name}_mask.npy", np.zeros((0, 3), dtype=np.uint8))
        np.savez(prefix_dir / f"{name}_meta.npz", a_off=a_off, f_off=f_off, corpora=np.array(corpora))
        return

    audio_mm = np.lib.format.open_memmap(
        prefix_dir / f"{name}_audio.npy", mode="w+", dtype=np.float32, shape=(total_a,)
    )
    y_mm = np.lib.format.open_memmap(
        prefix_dir / f"{name}_y.npy", mode="w+", dtype=np.uint8, shape=(total_f, 3)
    )
    m_mm = np.lib.format.open_memmap(
        prefix_dir / f"{name}_mask.npy", mode="w+", dtype=np.uint8, shape=(total_f, 3)
    )

    ap, fp = 0, 0
    for i, it in enumerate(items):
        a = np.clip(np.nan_to_num(it["audio"], nan=0.0, posinf=0.99, neginf=-0.99), -0.99, 0.99)
        y = it["y"]
        m = it["mask"]
        na = a.size
        nf = y.shape[0]
        audio_mm[ap : ap + na] = a.astype(np.float32, copy=False)
        y_mm[fp : fp + nf] = (y > 0.5).astype(np.uint8)
        m_mm[fp : fp + nf] = (m > 0.5).astype(np.uint8)
        ap += na
        fp += nf
        a_off[i + 1] = ap
        f_off[i + 1] = fp
        it["audio"] = None
        it["y"] = None
        it["mask"] = None

    audio_mm.flush()
    y_mm.flush()
    m_mm.flush()
    del audio_mm, y_mm, m_mm
    np.savez(prefix_dir / f"{name}_meta.npz", a_off=a_off, f_off=f_off, corpora=np.array(corpora))
    gc.collect()


def _save_wave_pool(prefix_dir: Path, name: str, waves: List[np.ndarray]) -> None:
    import gc

    total = sum(w.size for w in waves if w is not None)
    off = np.zeros((len(waves) + 1,), dtype=np.int64)
    if total == 0:
        np.save(prefix_dir / f"{name}_audio.npy", np.zeros((0,), dtype=np.float32))
        np.save(prefix_dir / f"{name}_off.npy", off)
        return

    mm = np.lib.format.open_memmap(
        prefix_dir / f"{name}_audio.npy", mode="w+", dtype=np.float32, shape=(total,)
    )
    p = 0
    for i, w in enumerate(waves):
        clean_w = np.clip(np.nan_to_num(w, nan=0.0, posinf=0.99, neginf=-0.99), -0.99, 0.99)
        n = clean_w.size
        mm[p : p + n] = clean_w.astype(np.float32, copy=False)
        p += n
        off[i + 1] = p
        waves[i] = None  # type: ignore[call-overload]
    mm.flush()
    del mm
    np.save(prefix_dir / f"{name}_off.npy", off)
    gc.collect()


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Prepare clean dataset cache for TGrid-VAD 2.0")
    ap.add_argument("--work-dir", "--out-dir", dest="work_dir", type=str, required=True)
    ap.add_argument("--max-thchs-tr", type=int, default=2600)
    ap.add_argument("--max-libri-tr", type=int, default=2600)
    ap.add_argument("--max-dialect-per", type=int, default=700)
    return ap


def main() -> None:
    ap = build_arg_parser()
    args = ap.parse_args()

    work = Path(args.work_dir)
    work.mkdir(parents=True, exist_ok=True)
    t_start = time.time()

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[vad2-data] Loading Silero VAD v5 on {device} ...", flush=True)
    silero = load_silero_vad_model(device)
    _smoke = run_silero_batch_100hz(
        [np.zeros(16000, dtype=np.float32), np.zeros(24000, dtype=np.float32)],
        silero,
        device,
        batch_size=2,
    )
    assert len(_smoke) == 2 and _smoke[0].size == 100
    print("[vad2-data] Batched GPU Silero VAD v5 smoke test OK!", flush=True)

    # 1. Load Gold-aligned speech corpora
    print("[vad2-data] Loading gold-aligned speech corpora ...", flush=True)
    gold_tr_raw: List[dict] = []
    gold_va_raw: List[dict] = []

    tr, va, _ = load_thchs30_hf(max_train=args.max_thchs_tr, max_val=260)
    gold_tr_raw.extend(tr)
    gold_va_raw.extend(va)

    tr, va, _ = load_timit_hf(max_train=3200, max_val=400)
    gold_tr_raw.extend(tr)
    gold_va_raw.extend(va)

    tr, va, _ = load_l2arctic_zips(work, max_per_train_spk=180, max_per_val_spk=150, workers=2)
    gold_tr_raw.extend(tr)
    gold_va_raw.extend(va)

    tr, va, _ = load_librispeech_mfa_hf(max_train=args.max_libri_tr, max_val=260)
    gold_tr_raw.extend(tr)
    gold_va_raw.extend(va)

    print(
        f"[vad2-data] Gold raw loaded: train={len(gold_tr_raw)}, val={len(gold_va_raw)}. Running Silero cross-check ...",
        flush=True,
    )

    def _process_gold(raw_list: List[dict]) -> List[dict]:
        probs_list = run_silero_batch_100hz([it["audio"] for it in raw_list], silero, device, batch_size=64)
        out = []
        for it, p_sil in zip(raw_list, probs_list):
            audio = it["audio"]
            y, m = build_gold_vad_targets(audio, it["phones"], it["alphabet"], p_sil)
            out.append({"corpus": it["corpus"], "audio": audio, "y": y, "mask": m})
        return out

    train_items = _process_gold(gold_tr_raw)
    val_items = _process_gold(gold_va_raw)
    del gold_tr_raw, gold_va_raw

    # 2. Load Dialect & Multilingual unaligned speech corpora
    print("[vad2-data] Loading dialect & multilingual speech corpora ...", flush=True)
    dia_tr_raw, dia_va_raw = load_unaligned_dialects_multilingual(max_per_corpus=args.max_dialect_per)

    def _process_unaligned(raw_list: List[dict]) -> List[dict]:
        probs_list = run_silero_batch_100hz([it["audio"] for it in raw_list], silero, device, batch_size=64)
        out = []
        for it, p_sil in zip(raw_list, probs_list):
            audio = it["audio"]
            y, m = build_consensus_vad_targets(audio, p_sil)
            if float(np.sum(m[:, 0])) < 20:
                continue
            out.append({"corpus": it["corpus"], "audio": audio, "y": y, "mask": m})
        return out

    train_items.extend(_process_unaligned(dia_tr_raw))
    val_items.extend(_process_unaligned(dia_va_raw))
    del dia_tr_raw, dia_va_raw

    n_train_speech = len(train_items)
    n_val_speech = len(val_items)
    print(f"[vad2-data] Writing speech memmap shards (train={n_train_speech}, val={n_val_speech}) ...", flush=True)
    _save_speech_shard(work, "speech_train", train_items)
    _save_speech_shard(work, "speech_val", val_items)
    del train_items, val_items
    import gc
    gc.collect()

    # 3. Load vocal-free instrumental music (Silero-screened), non-human ESC-50 noise, and RIRs
    music_pool, noise_pool = load_real_music_and_noise_pools(silero_model=silero, device=device)
    rir_pool = load_real_rirs()

    rng = np.random.default_rng(42)
    music_tr, music_va = split_wave_pool(music_pool, rng=rng, val_frac=0.12)
    noise_tr, noise_va = split_wave_pool(noise_pool, rng=rng, val_frac=0.12)
    rir_tr, rir_va = split_wave_pool(rir_pool, rng=rng, val_frac=0.12)
    del music_pool, noise_pool, rir_pool

    n_m_tr, n_m_va = len(music_tr), len(music_va)
    n_n_tr, n_n_va = len(noise_tr), len(noise_va)
    n_r_tr, n_r_va = len(rir_tr), len(rir_va)

    _save_wave_pool(work, "music_train", music_tr)
    _save_wave_pool(work, "music_val", music_va)
    _save_wave_pool(work, "noise_train", noise_tr)
    _save_wave_pool(work, "noise_val", noise_va)
    _save_wave_pool(work, "rir_train", rir_tr)
    _save_wave_pool(work, "rir_val", rir_va)

    manifest = {
        "train_speech_utts": n_train_speech,
        "val_speech_utts": n_val_speech,
        "music_train": n_m_tr,
        "music_val": n_m_va,
        "noise_train": n_n_tr,
        "noise_val": n_n_va,
        "rir_train": n_r_tr,
        "rir_val": n_r_va,
        "elapsed_sec": round(time.time() - t_start, 1),
    }
    (work / "vad2_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"[vad2-data] DONE in {manifest['elapsed_sec']}s: {json.dumps(manifest)}", flush=True)


if __name__ == "__main__":
    main()
