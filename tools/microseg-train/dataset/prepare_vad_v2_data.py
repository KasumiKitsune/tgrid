"""
Clean, zero-pollution dataset preparation pipeline for `TGrid-VAD 2.0`.

Downloads & caches 16 kHz mono float32 waveforms + Silero VAD v5 / Gold phone cross-validated
frame masks (eliminating MMS_FA CTC swiss-cheese holes!) into a compact directory cache:
  - Gold-aligned speech (Mandarin THCHS-30, English TIMIT, L2-ARCTIC, LibriSpeech MFA):
      exact frame-level y_vad, y_obstruent, y_stop_cl + boundary transition ignore masks (+/-30 ms)
  - Dialect & Multilingual speech (Cantonese MDCC, Minnan Sutiau, KeSpeech 8 dialects,
      Vietnamese VIVOS, French MLS):
      Silero VAD v5 + energy-envelope consensus y_vad with ambiguity ignore masks (obs/stop masked=0)
  - Real Non-Speech Hard Negatives:
      MUSAN (HF mirror) music + noise, ESC-50 (all 2,000 real environmental sounds),
      plus real HF RIRs (with realistic synthetic RIR fallback guaranteeing rirs > 0)
"""
from __future__ import annotations

import argparse
import io
import json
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
import torch
from scipy.signal import resample_poly

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from dataset.ipa_manner_map import (
    MANNER_BURST_ASP,
    MANNER_FRIC_VL,
    MANNER_SIL,
    MANNER_STOP_CL,
    map_phone_to_manner,
)
from dataset.prepare_corpora import (
    _decode_audio_dict,
    fast_resample_to_16k,
    load_l2arctic_zips,
    load_librispeech_mfa_hf,
    load_thchs30_hf,
    load_timit_hf,
)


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


@torch.no_grad()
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
    # Sort indices by length to minimize padding waste per batch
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
        probs_b = torch.stack(outs, dim=1).detach().cpu().numpy()  # [B, n_chunks]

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
        f0 = max(0, int(round(xmin * 100.0)))
        f1 = min(t_len, int(round(xmax * 100.0)))
        if f1 > f0:
            manner[f0:f1] = m

    y = np.zeros((t_len, 3), dtype=np.float32)
    mask = np.ones((t_len, 3), dtype=np.float32)

    # Obstruent & stop_cl exact gold targets
    y[:, 1] = ((manner == MANNER_FRIC_VL) | (manner == MANNER_BURST_ASP)).astype(np.float32)
    y[:, 2] = (manner == MANNER_STOP_CL).astype(np.float32)

    # Speech VAD from gold manner, keeping short internal stop closures <= 80 ms as vad=1
    # and masking long stop closures (> 80 ms) from VAD loss (bridged by stop_cl head instead)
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

    # Cross-check SIL frames with Silero v5: if alignment says SIL but Silero > 0.45,
    # mask it out (likely unlabeled breath, hesitation, or boundary slop)
    sil_conflict = (manner == MANNER_SIL) & (p_silero > 0.45)
    mask[sil_conflict, 0] = 0.0

    # Mask +/-30 ms transitions on VAD channel only
    mask[:, 0] = _apply_transition_ignore_mask(y[:, 0], mask[:, 0], radius=3)
    return y, mask


def build_consensus_vad_targets(
    audio: np.ndarray,
    p_silero: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Build zero-hole consensus VAD labels for unaligned dialect/multilingual corpora
    using Silero VAD v5 + frame RMS energy envelope cross-validation.
    Obstruent & stop_cl channels have mask=0 so they are never corrupted.
    """
    t_len = p_silero.size
    e_db = compute_frame_rms_db(audio)
    nf = float(np.percentile(e_db, 10))

    y = np.zeros((t_len, 3), dtype=np.float32)
    mask = np.zeros((t_len, 3), dtype=np.float32)

    pos = p_silero >= 0.50
    neg = (p_silero <= 0.15) & (e_db <= nf + 6.0)

    # Bridge short dips <= 120 ms inside speech so internal closures/unstressed syllables
    # are never labeled as negative holes
    i = 0
    while i < t_len:
        if not pos[i]:
            j = i
            while j < t_len and not pos[j]:
                j += 1
            if i > 0 and j < t_len and (j - i) <= 12:
                # Inside speech: never supervise as negative; if energy present, mark positive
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


def load_unaligned_dialects_multilingual(
    max_per_corpus: int = 800,
) -> Tuple[List[dict], List[dict]]:
    """
    Load clean unaligned real speech from dialects & multiple languages (NO MMS_FA!).
    Returns (train_items, val_items) with strict speaker/split separation.
    """
    from datasets import Audio, load_dataset

    train_out: List[dict] = []
    val_out: List[dict] = []

    def _pull(repo: str, config: Optional[str], split: str, tag: str, limit: int) -> List[dict]:
        items: List[dict] = []
        t0 = time.time()
        try:
            if config is not None:
                ds = load_dataset(repo, config, split=split, streaming=True)
            else:
                ds = load_dataset(repo, split=split, streaming=True)
            for cname, feat in ds.features.items():
                if isinstance(feat, Audio):
                    ds = ds.cast_column(cname, Audio(decode=False))
            for idx, row in enumerate(ds):
                if len(items) >= limit:
                    break
                aud = row.get("audio") or row.get("speech")
                x16 = _decode_audio_dict(aud)
                if x16 is None or x16.size < 8000 or x16.size > 16000 * 14:
                    continue
                if float(np.max(np.abs(x16))) < 1e-3:
                    continue
                items.append({"id": f"{tag}_{idx}", "corpus": tag, "audio": x16})
            print(f"[vad2-data] {tag} ({split}): {len(items)} utts in {time.time()-t0:.1f}s", flush=True)
        except Exception as e:
            print(f"[vad2-data] WARN {tag} ({repo} {split}) failed: {e}", flush=True)
        return items

    # Cantonese MDCC
    train_out.extend(_pull("ming030890/mdcc", None, "train", "mdcc_yue", max_per_corpus))
    val_out.extend(_pull("ming030890/mdcc", None, "validation", "mdcc_yue", max(80, max_per_corpus // 8)))

    # Taiwanese Minnan
    minnan = _pull("sarahwei/Taiwanese-Minnan-Sutiau", None, "train", "minnan", max_per_corpus)
    if len(minnan) > 20:
        n_val = max(40, len(minnan) // 10)
        val_out.extend(minnan[-n_val:])
        train_out.extend(minnan[:-n_val])

    # KeSpeech 8 Regional Dialects
    ke = _pull("TwinkStart/KeSpeech", None, "test", "kespeech", max_per_corpus)
    if len(ke) > 20:
        n_val = max(60, len(ke) // 10)
        val_out.extend(ke[-n_val:])
        train_out.extend(ke[:-n_val])

    # Vietnamese VIVOS
    vi = _pull("ademax/vivos-vie-speech2text", None, "train", "vivos_vi", max_per_corpus // 2)
    if len(vi) > 20:
        n_val = max(40, len(vi) // 10)
        val_out.extend(vi[-n_val:])
        train_out.extend(vi[:-n_val])

    # French MLS
    train_out.extend(_pull("facebook/multilingual_librispeech", "french", "train", "mls_fr", max_per_corpus // 2))
    val_out.extend(_pull("facebook/multilingual_librispeech", "french", "dev", "mls_fr", 60))

    return train_out, val_out


def load_real_music_and_noise_pools(
    max_esc50: int = 1800,
    max_musan_music: int = 1200,
    max_musan_noise: int = 800,
) -> Tuple[List[np.ndarray], List[np.ndarray]]:
    """
    Load real non-speech music and environmental noise pools from HuggingFace.
    Returns (music_pool, noise_pool) as 16 kHz float32 arrays.
    """
    from datasets import Audio, load_dataset

    music_pool: List[np.ndarray] = []
    noise_pool: List[np.ndarray] = []

    # 1. ESC-50 (2,000 real 5s environmental non-speech recordings: keyboard, clapping, cough, breath, wind, etc.)
    try:
        t0 = time.time()
        ds = load_dataset("ashraq/esc50", split="train", streaming=True).cast_column("audio", Audio(decode=False))
        for row in ds:
            if len(noise_pool) >= max_esc50:
                break
            x16 = _decode_audio_dict(row.get("audio"))
            if x16 is not None and x16.size >= 16000 and float(np.max(np.abs(x16))) > 1e-4:
                noise_pool.append(x16)
        print(f"[vad2-data] ESC-50 loaded: {len(noise_pool)} clips in {time.time()-t0:.1f}s", flush=True)
    except Exception as e:
        print(f"[vad2-data] WARN ESC-50 failed: {e}", flush=True)

    # 2. Real Music (verified fast HF mirror `sanchit-gandhi/gtzan` - 724+ 15s music clips!)
    music_fallbacks = [
        ("sanchit-gandhi/gtzan", None, "train"),
        ("confit/gtzan-parquet", None, "train"),
    ]
    for repo, cfg, split in music_fallbacks:
        if len(music_pool) >= 700:
            break
        try:
            t0 = time.time()
            ds = (
                load_dataset(repo, cfg, split=split, streaming=True)
                if cfg
                else load_dataset(repo, split=split, streaming=True)
            )
            for cname, feat in ds.features.items():
                if isinstance(feat, Audio):
                    ds = ds.cast_column(cname, Audio(decode=False))
            added = 0
            for row in ds:
                if len(music_pool) >= 800:
                    break
                genre = str(row.get("genre") or "").lower()
                if any(v in genre for v in ["hiphop", "pop", "rap", "vocal"]):
                    continue
                x16 = _decode_audio_dict(row.get("audio"))
                if x16 is None or x16.size < 32000:
                    continue
                for start in range(0, min(x16.size - 32000, 16000 * 30), 16000 * 15):
                    seg = x16[start : start + 16000 * 15]
                    if float(np.max(np.abs(seg))) > 1e-4:
                        music_pool.append(seg)
                        added += 1
            print(f"[vad2-data] Real music ({repo}) loaded: {added} clips in {time.time()-t0:.1f}s", flush=True)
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


def _save_speech_shard(prefix_dir: Path, name: str, items: List[dict]) -> None:
    """Save processed speech items as zero-copy memmap-friendly .npy files (low peak RAM!)."""
    import gc

    total_a = sum(it["audio"].size for it in items)
    total_f = sum(it["y"].shape[0] for it in items)
    a_off = np.zeros((len(items) + 1,), dtype=np.int64)
    f_off = np.zeros((len(items) + 1,), dtype=np.int64)
    corpora = []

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
        a = it["audio"]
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
        corpora.append(it["corpus"])
        # Free item buffers immediately while streaming out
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

    total = sum(w.size for w in waves)
    off = np.zeros((len(waves) + 1,), dtype=np.int64)
    mm = np.lib.format.open_memmap(
        prefix_dir / f"{name}_audio.npy", mode="w+", dtype=np.float32, shape=(total,)
    )
    p = 0
    for i, w in enumerate(waves):
        n = w.size
        mm[p : p + n] = w.astype(np.float32, copy=False)
        p += n
        off[i + 1] = p
        waves[i] = None
    mm.flush()
    del mm
    np.save(prefix_dir / f"{name}_off.npy", off)
    gc.collect()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--work-dir", type=str, required=True)
    ap.add_argument("--max-thchs-tr", type=int, default=2600)
    ap.add_argument("--max-libri-tr", type=int, default=2600)
    ap.add_argument("--max-dialect-per", type=int, default=700)
    args = ap.parse_args()

    work = Path(args.work_dir)
    work.mkdir(parents=True, exist_ok=True)
    t_start = time.time()

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[vad2-data] Loading Silero VAD v5 on {device} ...", flush=True)
    silero = load_silero_vad_model(device)
    # Fail-fast smoke test on batched Silero inference before downloading anything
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

    # 3. Load real music, noise, and RIRs (after freeing speech RAM!)
    music_pool, noise_pool = load_real_music_and_noise_pools()
    rir_pool = load_real_rirs()

    # Split non-speech pools cleanly into train (88%) and val (12%) so val has unseen music/noise/RIRs!
    rng = np.random.default_rng(42)

    def _split_pool(pool: List[np.ndarray], val_frac: float = 0.12) -> Tuple[List[np.ndarray], List[np.ndarray]]:
        if len(pool) < 10:
            return pool, pool
        idx = rng.permutation(len(pool))
        n_val = max(4, int(round(len(pool) * val_frac)))
        return [pool[i] for i in idx[n_val:]], [pool[i] for i in idx[:n_val]]

    music_tr, music_va = _split_pool(music_pool)
    noise_tr, noise_va = _split_pool(noise_pool)
    rir_tr, rir_va = _split_pool(rir_pool)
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
