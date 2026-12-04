"""
End-to-end training, 3-stage scale-adaptive INT8 QAT, discrete scale/bias refinement,
frozen-trunk head calibration, true INT8 temperature scaling, and `.tgnn v2` export for
`TGrid-VAD 1.0` (`VadNetV2`, `.tgnn v2` `arch_id = 2`, internal tag `'tgrid-vad-2.0-ultra'`).

Features:
  - Dynamic multi-worker 12-second (1,200 frame) window synthesis with 4 balanced categories:
      35% continuous multilingual/dialect reading & dialogue
      25% high-dynamic-range loud-beside-weak alternating windows (defeats strong-voice blinding)
      25% pure non-speech hard negatives (real MUSAN/GTZAN music, ESC-50, keyboard, paper, hum, silence)
      15% harsh low-SNR (-2..+8 dB) fieldwork speech
  - GlobalEnergyProfile whole-recording simulation for chunk-invariant long-audio inference
  - Masked Focal BCE + Soft Dice + Interior Temporal Smoothness + 2x Pure-Negative FP Penalty
  - 3-Stage INT8 QAT pipeline:
      Stage A: Scale-adaptive STE INT8 QAT (`clip((s_l/s_med)**0.65, 0.55, 2.20)`) + EMA + GPU SpecAugment
      Stage B: Locked discrete `int8` integer grid + `float32` per-channel `scales`/`biases` refinement
      Stage C: Frozen `L00..L10` trunk + `L11..L12` head calibration + True INT8 Logit Temperature Scaling
  - Monotonic true-INT8 validation gating (`use_quant_int8=True`) & PyTorch 2.6+ `weights_only=True` safe `.pt`
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from scipy.signal import fftconvolve, resample_poly
from torch.utils.data import DataLoader, Dataset

sys.path.insert(0, str(Path(__file__).resolve().parent))
from export_vad_v2_tgnn import generate_vad_v2_parity_golden, pack_vad_v2_tgnn_bytes
from model.features_ref_v2 import (
    FEATURE_DIM_V2,
    GlobalEnergyProfile,
    extract_features_v2_from_clean_16k,
    prescan_global_energy_profile,
)
from model.vad_net_v2 import (
    ACT_HARDSWISH,
    ACT_RELU6,
    ACT_SILU,
    VadNetV2,
    _run_gru_direction,
    forward_vad_v2_quantized_numpy,
    quantize_folded_vad_v2,
)

SR = 16_000
WIN_SEC = 12
WIN_SAMPLES = SR * WIN_SEC  # 192,000
WIN_FRAMES = 100 * WIN_SEC  # 1,200


def round_half_away(x: torch.Tensor) -> torch.Tensor:
    """Deterministic round-half-away-from-zero matching Rust `f32::round()`."""
    return torch.sign(x) * torch.floor(x.abs() + 0.5)


def _to_weights_only_safe(obj: Any) -> Any:
    """Recursively sanitize containers to pure Python scalars & CPU Tensors for `torch.load(..., weights_only=True)`."""
    if isinstance(obj, torch.Tensor):
        return obj.detach().cpu()
    if isinstance(obj, (np.floating, float)):
        return float(obj)
    if isinstance(obj, (np.integer, int)) and not isinstance(obj, bool):
        return int(obj)
    if isinstance(obj, (np.bool_, bool)):
        return bool(obj)
    if isinstance(obj, dict):
        return {str(k): _to_weights_only_safe(v) for k, v in obj.items()}
    if isinstance(obj, tuple):
        return tuple(_to_weights_only_safe(v) for v in obj)
    if isinstance(obj, list):
        return [_to_weights_only_safe(v) for v in obj]
    return obj


def _fold_vad_model_copy(model: VadNetV2) -> VadNetV2:
    """Fold BatchNorm layers on a clean CPU copy (compatible with `VadNetV2.fold_bn_copy()` across branches)."""
    fold_fn = getattr(model, "fold_bn_copy", None)
    if callable(fold_fn):
        return fold_fn()
    cloned = copy.deepcopy(model).cpu().eval()
    cloned.fold_all_bn()
    return cloned


class PackedSpeechPool:
    """Zero-copy memory-mapped speech pool (safe across multi-worker processes on 12 GB RAM)."""

    def __init__(self, data_dir: Path, name: str):
        meta = np.load(data_dir / f"{name}_meta.npz", allow_pickle=False)
        self.audio = np.load(data_dir / f"{name}_audio.npy", mmap_mode="r")
        self.y = np.load(data_dir / f"{name}_y.npy", mmap_mode="r")
        self.mask = np.load(data_dir / f"{name}_mask.npy", mmap_mode="r")
        self.a_off = meta["a_off"]
        self.f_off = meta["f_off"]
        self.corpora = meta["corpora"]
        self.n = int(self.a_off.size - 1)
        self.gold_indices = [
            i for i in range(self.n)
            if self.mask[self.f_off[i] : self.f_off[i + 1], 1].any()
        ]

    def get(self, idx: int) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        a0, a1 = int(self.a_off[idx]), int(self.a_off[idx + 1])
        f0, f1 = int(self.f_off[idx]), int(self.f_off[idx + 1])
        return (
            np.array(self.audio[a0:a1], dtype=np.float32, copy=True),
            np.array(self.y[f0:f1], dtype=np.float32, copy=True),
            np.array(self.mask[f0:f1], dtype=np.float32, copy=True),
        )


class PackedWavePool:
    """Zero-copy memory-mapped wave pool (music / noise / RIR)."""

    def __init__(self, data_dir: Path, name: str):
        self.audio = np.load(data_dir / f"{name}_audio.npy", mmap_mode="r")
        self.off = np.load(data_dir / f"{name}_off.npy")
        self.n = int(self.off.size - 1)

    def get_random(self, rng: np.random.Generator, length: int) -> np.ndarray:
        if self.n == 0:
            return _gen_pink_noise(rng, length)
        idx = int(rng.integers(0, self.n))
        a0, a1 = int(self.off[idx]), int(self.off[idx + 1])
        w = self.audio[a0:a1]
        if w.size == 0:
            return np.zeros((length,), dtype=np.float32)
        if w.size >= length:
            st = int(rng.integers(0, w.size - length + 1))
            return w[st : st + length].copy()
        reps = (length // w.size) + 2
        tiled = np.tile(w, reps)
        st = int(rng.integers(0, tiled.size - length + 1))
        return tiled[st : st + length].copy()

    def get_rir(self, rng: np.random.Generator) -> np.ndarray:
        if self.n == 0:
            return np.array([1.0], dtype=np.float32)
        idx = int(rng.integers(0, self.n))
        return self.audio[int(self.off[idx]) : int(self.off[idx + 1])]


def _rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x.astype(np.float64) ** 2) + 1e-12))


def _scale_to_dbfs(x: np.ndarray, target_db: float) -> np.ndarray:
    cur = _rms(x)
    if cur < 1e-6:
        return x
    gain = (10.0 ** (target_db / 20.0)) / cur
    return (x * gain).astype(np.float32)


def _gen_pink_noise(rng: np.random.Generator, n: int) -> np.ndarray:
    w = rng.standard_normal(n).astype(np.float64)
    spec = np.fft.rfft(w)
    freqs = np.fft.rfftfreq(n, d=1.0 / SR)
    spec *= 1.0 / np.maximum(freqs, 20.0) ** 0.5
    spec[0] = 0.0
    p = np.fft.irfft(spec, n=n)
    p /= float(np.sqrt(np.mean(p * p) + 1e-12))
    return p.astype(np.float32)


def _gen_procedural_negative(rng: np.random.Generator, kind: str, n: int = WIN_SAMPLES) -> np.ndarray:
    t = np.arange(n, dtype=np.float64) / SR
    if kind == "silence":
        if rng.random() < 0.45:
            return np.zeros((n,), dtype=np.float32)
        db = float(rng.uniform(-92.0, -68.0))
        return (rng.standard_normal(n) * (10.0 ** (db / 20.0))).astype(np.float32)

    if kind == "hum_steady":
        f0 = 50.0 if rng.random() < 0.7 else 60.0
        hum = (
            1.0 * np.sin(2.0 * np.pi * f0 * t + rng.uniform(0, 6.28))
            + rng.uniform(0.2, 0.6) * np.sin(2.0 * np.pi * 2 * f0 * t + rng.uniform(0, 6.28))
            + rng.uniform(0.1, 0.4) * np.sin(2.0 * np.pi * 3 * f0 * t + rng.uniform(0, 6.28))
        )
        color = _gen_pink_noise(rng, n) if rng.random() < 0.7 else rng.standard_normal(n).astype(np.float32)
        mix = rng.uniform(0.2, 0.8) * hum + rng.uniform(0.2, 1.0) * color
        return np.clip(_scale_to_dbfs(mix.astype(np.float32), float(rng.uniform(-52.0, -14.0))), -0.98, 0.98)

    if kind == "keyboard":
        floor_db = float(rng.uniform(-65.0, -45.0))
        out = _scale_to_dbfs(_gen_pink_noise(rng, n), floor_db).astype(np.float64)
        pos = int(rng.integers(800, 6000))
        while pos + 800 < n:
            amp = float(rng.uniform(0.05, 0.45))
            f_click = float(rng.uniform(1400.0, 5200.0))
            decay = float(rng.uniform(22.0, 75.0))
            k = np.arange(560, dtype=np.float64)
            env = np.exp(-k / decay)
            burst = env * amp * (0.55 * rng.standard_normal(560) + 0.45 * np.sin(2.0 * np.pi * f_click * k / SR))
            out[pos : pos + 560] += burst
            if rng.random() < 0.12:
                pos += int(rng.integers(8000, 28000))
            else:
                pos += int(rng.integers(1100, 4200))
        return np.clip(out, -0.98, 0.98).astype(np.float32)

    if kind == "paper_breath":
        w = rng.standard_normal(n).astype(np.float64)
        hp = w - float(rng.uniform(0.80, 0.95)) * np.roll(w, 1)
        out = _scale_to_dbfs(_gen_pink_noise(rng, n), float(rng.uniform(-65.0, -50.0))).astype(np.float64)
        n_events = int(rng.integers(3, 12))
        for _ in range(n_events):
            dur = int(rng.integers(1600, 18000))
            st = int(rng.integers(0, max(1, n - dur)))
            env = np.sin(np.linspace(0.0, np.pi, dur)) ** float(rng.uniform(1.0, 2.5))
            amp = float(10.0 ** (rng.uniform(-34.0, -14.0) / 20.0))
            out[st : st + dur] += hp[st : st + dur] * env * amp
        return np.clip(out, -0.98, 0.98).astype(np.float32)

    roots = [110.0, 123.47, 130.81, 146.83, 164.81, 174.61, 196.0, 220.0]
    prog = [roots[int(rng.integers(0, len(roots)))] for _ in range(4)]
    bar_sec = float(rng.uniform(1.0, 2.5))
    beat_sec = bar_sec / float(rng.choice([2.0, 3.0, 4.0]))
    out = np.zeros((n,), dtype=np.float64)
    for b_idx in range(int(math.ceil(WIN_SEC / bar_sec))):
        s0 = int(b_idx * bar_sec * SR)
        s1 = min(n, int((b_idx + 1) * bar_sec * SR))
        if s1 <= s0:
            break
        tb = t[s0:s1]
        r = prog[b_idx % 4]
        ratios = [1.0, 2.0, 2.5, 3.0] if rng.random() < 0.6 else [1.0, 1.5, 2.0, 2.378, 3.0]
        chord_sig = np.zeros_like(tb)
        for rat in ratios:
            f = r * rat
            chord_sig += 0.25 * np.sin(2.0 * np.pi * f * tb)
            chord_sig += 0.12 * np.sin(2.0 * np.pi * 2 * f * tb)
            chord_sig += 0.05 * np.sin(2.0 * np.pi * 3 * f * tb)
        if rng.random() < 0.65:
            beat_phase = (tb - tb[0]) % beat_sec
            env = 0.35 + 0.65 * np.exp(-beat_phase * float(rng.uniform(3.0, 8.0)))
        else:
            env = 0.8 + 0.2 * np.sin(2.0 * np.pi * 0.5 * tb)
        out[s0:s1] += chord_sig * env
    if rng.random() < 0.7:
        beat_phase = t % beat_sec
        kick = 0.35 * np.exp(-beat_phase * 25.0) * np.sin(2.0 * np.pi * (55.0 + 75.0 * np.exp(-beat_phase * 25.0)) * beat_phase)
        out += kick
    if rng.random() < 0.3:
        g0 = int(rng.integers(0, n // 2))
        g1 = min(n, g0 + int(rng.integers(SR, 4 * SR)))
        out[g0:g1] *= 0.02
    return np.clip(_scale_to_dbfs(out.astype(np.float32), float(rng.uniform(-34.0, -10.0))), -0.98, 0.98)


def _apply_eq_tilt(rng: np.random.Generator, x: np.ndarray) -> np.ndarray:
    """Fast 1st-order pre/de-emphasis tilt or whisper coloration."""
    alpha = float(rng.uniform(-0.65, 0.88))
    if abs(alpha) < 0.05:
        return x
    y = x.copy()
    y[1:] = x[1:] - alpha * x[:-1]
    return y


def _apply_rir(x: np.ndarray, rir: np.ndarray) -> np.ndarray:
    y = fftconvolve(x.astype(np.float64), rir.astype(np.float64), mode="full")[: x.size]
    r_in = _rms(x)
    r_out = float(np.sqrt(np.mean(y * y) + 1e-12))
    if r_out > 1e-6:
        y *= r_in / r_out
    return y.astype(np.float32)


def _speed_perturb(
    rng: np.random.Generator,
    audio: np.ndarray,
    y: np.ndarray,
    mask: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    factor = float(rng.uniform(0.88, 1.14))
    if abs(factor - 1.0) < 0.02:
        return audio, y, mask
    up = int(round(100.0 / factor))
    down = 100
    g = math.gcd(up, down)
    new_a = resample_poly(audio.astype(np.float64), up // g, down // g).astype(np.float32)
    new_t = max(1, (new_a.size + 80) // 160)
    old_t = y.shape[0]
    src_idx = np.clip(np.round(np.linspace(0, old_t - 1, new_t)).astype(np.int64), 0, old_t - 1)
    return new_a, y[src_idx], mask[src_idx]


def _crop_short_word_or_obs(
    rng: np.random.Generator,
    audio: np.ndarray,
    y: np.ndarray,
    mask: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Crop an 80-360 ms isolated speech/fricative token from an utterance."""
    active = np.nonzero(y[:, 0] > 0.5)[0]
    if active.size < 10:
        return audio, y, mask
    obs_idx = np.nonzero(y[:, 1] > 0.5)[0]
    if obs_idx.size > 0 and rng.random() < 0.6:
        center = int(obs_idx[int(rng.integers(0, obs_idx.size))])
    else:
        center = int(active[int(rng.integers(0, active.size))])
    dur_f = int(rng.integers(8, 36))
    f0 = max(0, center - dur_f // 2)
    f1 = min(y.shape[0], f0 + dur_f)
    s0 = f0 * 160
    s1 = min(audio.size, f1 * 160)
    if s1 - s0 < 1280:
        return audio, y, mask
    seg = audio[s0:s1].copy()
    fade = min(160, seg.size // 4)
    if fade > 4:
        ramp = 0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fade)))
        seg[:fade] *= ramp
        seg[-fade:] *= ramp[::-1]
    return seg, y[f0:f1].copy(), mask[f0:f1].copy()


def synthesize_12s_window(
    rng: np.random.Generator,
    category: str,
    speech: PackedSpeechPool,
    music: PackedWavePool,
    noise: PackedWavePool,
    rirs: PackedWavePool,
    simulate_global_profile: bool = True,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, int]:
    """
    Synthesize one 12.0 s training/validation window and extract exact 48-dim dual-anchor features.
    Returns: (feats [1200, 48], y [1200, 3], mask [1200, 3], is_pure_neg: 0 or 1)
    """
    canvas = np.zeros((WIN_SAMPLES,), dtype=np.float32)
    y_win = np.zeros((WIN_FRAMES, 3), dtype=np.float32)
    m_win = np.ones((WIN_FRAMES, 3), dtype=np.float32)

    def _place_utt(
        utt_a: np.ndarray,
        utt_y: np.ndarray,
        utt_m: np.ndarray,
        start_f: int,
        target_db: float,
    ) -> int:
        act_f = np.nonzero(utt_y[:, 0] > 0.5)[0]
        if act_f.size > 0:
            s_lo = int(act_f[0]) * 160
            s_hi = min(utt_a.size, int(act_f[-1] + 1) * 160)
            act_rms = _rms(utt_a[s_lo:s_hi])
        else:
            act_rms = _rms(utt_a)
        if act_rms > 1e-6:
            utt_a = (utt_a * ((10.0 ** (target_db / 20.0)) / act_rms)).astype(np.float32)
        s0 = start_f * 160
        avail_s = WIN_SAMPLES - s0
        if avail_s <= 320:
            return start_f
        use_s = min(utt_a.size, avail_s)
        use_f = min(utt_y.shape[0], WIN_FRAMES - start_f, (use_s + 80) // 160)
        canvas[s0 : s0 + use_s] += utt_a[:use_s]
        y_win[start_f : start_f + use_f] = np.maximum(y_win[start_f : start_f + use_f], utt_y[:use_f])
        m_win[start_f : start_f + use_f] = utt_m[:use_f]
        b_lo = max(0, start_f - 2)
        b_hi = min(WIN_FRAMES, start_f + 2)
        m_win[b_lo:b_hi, 0] = 0.0
        end_f = start_f + use_f
        m_win[max(0, end_f - 2) : min(WIN_FRAMES, end_f + 2), 0] = 0.0
        return end_f

    is_pure_neg = 0

    if category == "pure_neg":
        is_pure_neg = 1
        r = float(rng.random())
        if r < 0.35:
            if music.n > 0 and rng.random() < 0.75:
                bg = music.get_random(rng, WIN_SAMPLES)
                bg = _scale_to_dbfs(bg, float(rng.uniform(-36.0, -8.0)))
                if rng.random() < 0.25:
                    g0 = int(rng.integers(0, WIN_SAMPLES // 2))
                    g1 = min(WIN_SAMPLES, g0 + int(rng.integers(SR, 5 * SR)))
                    bg[g0:g1] *= 0.01
                canvas = bg
            else:
                canvas = _gen_procedural_negative(rng, "synth_music")
        elif r < 0.60:
            bg = noise.get_random(rng, WIN_SAMPLES)
            bg = _scale_to_dbfs(bg, float(rng.uniform(-46.0, -10.0)))
            if rng.random() < 0.35:
                bg2 = noise.get_random(rng, WIN_SAMPLES)
                bg = bg + _scale_to_dbfs(bg2, float(rng.uniform(-50.0, -16.0)))
            canvas = bg
        elif r < 0.75:
            kind = "keyboard" if rng.random() < 0.55 else "paper_breath"
            canvas = _gen_procedural_negative(rng, kind)
        elif r < 0.90:
            canvas = _gen_procedural_negative(rng, "hum_steady")
        else:
            canvas = _gen_procedural_negative(rng, "silence")

    elif category == "high_dyn":
        floor_db = float(rng.uniform(-66.0, -48.0))
        if noise.n > 0 and rng.random() < 0.5:
            bg = _scale_to_dbfs(noise.get_random(rng, WIN_SAMPLES), floor_db)
        else:
            bg = _scale_to_dbfs(_gen_pink_noise(rng, WIN_SAMPLES), floor_db)
        canvas += bg

        cursor_f = int(rng.integers(20, 160))
        n_segs = int(rng.integers(3, 7))
        loud_slot = int(rng.integers(0, n_segs))
        for k in range(n_segs):
            if cursor_f >= WIN_FRAMES - 40:
                break
            idx = int(rng.integers(0, speech.n))
            ua, uy, um = speech.get(idx)
            if rng.random() < 0.35:
                ua = _apply_eq_tilt(rng, ua)
            if k == loud_slot or (n_segs >= 5 and k == (loud_slot + 3) % n_segs):
                target_db = float(rng.uniform(-14.0, -5.0))
                max_f = int(rng.integers(120, 280))
                if uy.shape[0] > max_f:
                    ua = ua[: max_f * 160]
                    uy = uy[:max_f]
                    um = um[:max_f]
            else:
                target_db = float(np.clip(floor_db + rng.uniform(10.0, 28.0), -48.0, -24.0))
                if rng.random() < 0.35:
                    if speech.gold_indices and rng.random() < 0.7:
                        g_idx = speech.gold_indices[int(rng.integers(0, len(speech.gold_indices)))]
                        ua, uy, um = speech.get(g_idx)
                    ua, uy, um = _crop_short_word_or_obs(rng, ua, uy, um)
                else:
                    max_f = int(rng.integers(100, 260))
                    if uy.shape[0] > max_f:
                        ua = ua[: max_f * 160]
                        uy = uy[:max_f]
                        um = um[:max_f]
                if rng.random() < 0.25:
                    ua = _apply_eq_tilt(rng, ua)
            if rng.random() < 0.3:
                ua = _apply_rir(ua, rirs.get_rir(rng))
            cursor_f = _place_utt(ua, uy, um, cursor_f, target_db)
            gap_f = int(rng.integers(25, 140)) if rng.random() < 0.75 else int(rng.integers(140, 300))
            cursor_f += gap_f

    else:
        is_low_snr = category == "low_snr"
        base_speech_db = float(rng.uniform(-28.0, -10.0))
        cursor_f = int(rng.integers(0, 220))
        n_utts = int(rng.integers(2, 6))
        for _ in range(n_utts):
            if cursor_f >= WIN_FRAMES - 40:
                break
            idx = int(rng.integers(0, speech.n))
            ua, uy, um = speech.get(idx)
            if rng.random() < 0.30:
                ua, uy, um = _speed_perturb(rng, ua, uy, um)
            if rng.random() < 0.35:
                ua = _apply_eq_tilt(rng, ua)
            if rng.random() < (0.50 if is_low_snr else 0.38):
                ua = _apply_rir(ua, rirs.get_rir(rng))
            seg_db = base_speech_db + float(rng.uniform(-5.0, 5.0))
            cursor_f = _place_utt(ua, uy, um, cursor_f, seg_db)
            gap_f = int(rng.integers(20, 260)) if rng.random() < 0.75 else int(rng.integers(260, 450))
            cursor_f += gap_f

        if is_low_snr:
            snr_db = float(rng.uniform(-2.0, 8.0))
            add_noise = True
        else:
            snr_db = float(rng.uniform(6.0, 32.0))
            add_noise = rng.random() < 0.80

        if add_noise:
            nr = float(rng.random())
            if nr < 0.45 and noise.n > 0:
                bg = noise.get_random(rng, WIN_SAMPLES)
            elif nr < 0.65 and music.n > 0:
                bg = music.get_random(rng, WIN_SAMPLES)
            elif nr < 0.85:
                bg = _gen_procedural_negative(rng, "hum_steady")
            else:
                bg = _gen_pink_noise(rng, WIN_SAMPLES)
            noise_db = base_speech_db - snr_db
            canvas = canvas + _scale_to_dbfs(bg, noise_db)
            if rng.random() < 0.20:
                interf = _gen_procedural_negative(rng, "keyboard" if rng.random() < 0.5 else "paper_breath")
                canvas = canvas + _scale_to_dbfs(interf, base_speech_db - float(rng.uniform(8.0, 22.0)))

    canvas = np.clip(canvas, -0.99, 0.99).astype(np.float32)

    prof: Optional[GlobalEnergyProfile] = None
    if simulate_global_profile and rng.random() < 0.45:
        base_prof = prescan_global_energy_profile(canvas, SR)
        if is_pure_neg == 1:
            fake_peak = float(np.clip(max(base_prof.peak_ref_db, rng.uniform(-22.0, -6.0)), -55.0, 0.0))
            prof = GlobalEnergyProfile(base_prof.noise_floor_db, fake_peak, max(0.0, fake_peak - base_prof.noise_floor_db))
        else:
            fake_peak = float(np.clip(base_prof.peak_ref_db + rng.uniform(-6.0, 10.0), -55.0, 0.0))
            prof = GlobalEnergyProfile(base_prof.noise_floor_db, fake_peak, max(0.0, fake_peak - base_prof.noise_floor_db))

    feats = extract_features_v2_from_clean_16k(canvas, global_profile=prof)
    if feats.shape[0] > WIN_FRAMES:
        feats = feats[:WIN_FRAMES]
    elif feats.shape[0] < WIN_FRAMES:
        pad_n = WIN_FRAMES - feats.shape[0]
        feats = np.pad(feats, ((0, pad_n), (0, 0)), mode="edge")

    return feats.astype(np.float32), y_win, m_win, is_pure_neg


class VadV2TrainDataset(Dataset):
    def __init__(
        self,
        data_dir: Path,
        samples_per_epoch: int = 25600,
        seed: int = 1000,
    ):
        self.speech = PackedSpeechPool(data_dir, "speech_train")
        self.music = PackedWavePool(data_dir, "music_train")
        self.noise = PackedWavePool(data_dir, "noise_train")
        self.rirs = PackedWavePool(data_dir, "rir_train")
        self.samples_per_epoch = int(samples_per_epoch)
        self.seed = int(seed)
        self.epoch = 0

    def set_epoch(self, epoch: int) -> None:
        self.epoch = int(epoch)

    def __len__(self) -> int:
        return self.samples_per_epoch

    def __getitem__(self, idx: int):
        wi = torch.utils.data.get_worker_info()
        wid = int(wi.id) if wi is not None else 0
        mixed = (self.seed + self.epoch * 1_000_003 + int(idx) * 9767 + wid * 104_729) & 0xFFFFFFFFFFFFFFFF
        rng = np.random.default_rng(mixed)
        r = float(rng.random())
        if r < 0.35:
            cat = "continuous"
        elif r < 0.60:
            cat = "high_dyn"
        elif r < 0.85:
            cat = "pure_neg"
        else:
            cat = "low_snr"
        feats, y, m, is_neg = synthesize_12s_window(
            rng, cat, self.speech, self.music, self.noise, self.rirs, simulate_global_profile=True
        )
        return (
            torch.from_numpy(feats),
            torch.from_numpy(y),
            torch.from_numpy(m),
            torch.tensor(is_neg, dtype=torch.float32),
        )


def build_fixed_val_set(data_dir: Path, n_val: int = 960) -> Dict[str, np.ndarray]:
    """Build deterministic 12-second validation benchmark covering all 4 categories."""
    speech = PackedSpeechPool(data_dir, "speech_val")
    music = PackedWavePool(data_dir, "music_val")
    noise = PackedWavePool(data_dir, "noise_val")
    rirs = PackedWavePool(data_dir, "rir_val")

    n_val = max(1, int(n_val))
    feats_l, y_l, m_l, cat_l = [], [], [], []
    if n_val >= 4:
        n0 = max(1, int(n_val * 0.35))
        n1 = max(1, int(n_val * 0.25))
        n2 = max(1, int(n_val * 0.25))
        while n0 + n1 + n2 >= n_val:
            if n0 > 1:
                n0 -= 1
            elif n1 > 1:
                n1 -= 1
            elif n2 > 1:
                n2 -= 1
            else:
                break
        cats = ["continuous"] * n0 + ["high_dyn"] * n1 + ["pure_neg"] * n2
        cats += ["low_snr"] * (n_val - len(cats))
    else:
        all_c = ["continuous", "high_dyn", "pure_neg", "low_snr"]
        cats = [all_c[i % 4] for i in range(n_val)]

    cat_map = {"continuous": 0, "high_dyn": 1, "pure_neg": 2, "low_snr": 3}

    t0 = time.time()
    for i, cat in enumerate(cats):
        rng = np.random.default_rng(999_000 + i * 131)
        f, y, m, _ = synthesize_12s_window(rng, cat, speech, music, noise, rirs, simulate_global_profile=True)
        feats_l.append(f)
        y_l.append(y)
        m_l.append(m)
        cat_l.append(cat_map[cat])
    print(f"[train-vad2] Built fixed val set ({n_val} x 12s windows) in {time.time()-t0:.1f}s", flush=True)
    return {
        "feats": np.stack(feats_l, axis=0),
        "y": np.stack(y_l, axis=0),
        "mask": np.stack(m_l, axis=0),
        "cat": np.array(cat_l, dtype=np.int32),
    }


def compute_vad_v2_loss(
    logits: torch.Tensor,
    y: torch.Tensor,
    mask: torch.Tensor,
    is_pure_neg: torch.Tensor,
) -> Tuple[torch.Tensor, Dict[str, float]]:
    """
    logits, y, mask: [B, T, 3] ([vad, obstruent, stop_cl])
    is_pure_neg: [B] (1.0 if pure non-speech negative window else 0.0)
    """
    lv = logits[:, :, 0]
    yv = y[:, :, 0]
    mv = mask[:, :, 0]

    bce_v = F.binary_cross_entropy_with_logits(lv, yv, reduction="none")
    pv = torch.sigmoid(lv)
    pt = torch.where(yv > 0.5, pv, 1.0 - pv)
    focal = ((1.0 - pt) ** 1.5) * bce_v

    neg_boost = 1.0 + 1.0 * is_pure_neg[:, None]
    loss_focal = (focal * mv * neg_boost).sum() / (mv * neg_boost).sum().clamp(min=1.0)

    inter = (pv * yv * mv).sum()
    denom = ((pv + yv) * mv).sum().clamp(min=1.0)
    loss_dice = 1.0 - (2.0 * inter + 1.0) / (denom + 1.0)

    both_pos = (yv[:, 1:] > 0.5) & (yv[:, :-1] > 0.5) & (mv[:, 1:] > 0.5) & (mv[:, :-1] > 0.5)
    if both_pos.any():
        diff_p = torch.abs(pv[:, 1:] - pv[:, :-1])
        loss_smooth = (diff_p * both_pos.float()).sum() / both_pos.float().sum().clamp(min=1.0)
    else:
        loss_smooth = lv.new_tensor(0.0)

    loss_vad = loss_focal + 0.35 * loss_dice + 0.15 * loss_smooth

    lo = logits[:, :, 1]
    yo = y[:, :, 1]
    mo = mask[:, :, 1]
    if mo.sum() > 0.5:
        w_pos_o = torch.where(yo > 0.5, 2.5, 1.0)
        bce_o = F.binary_cross_entropy_with_logits(lo, yo, reduction="none") * w_pos_o
        loss_obs = (bce_o * mo).sum() / mo.sum().clamp(min=1.0)
    else:
        loss_obs = lv.new_tensor(0.0)

    ls = logits[:, :, 2]
    ys = y[:, :, 2]
    ms = mask[:, :, 2]
    if ms.sum() > 0.5:
        w_pos_s = torch.where(ys > 0.5, 3.0, 1.0)
        bce_s = F.binary_cross_entropy_with_logits(ls, ys, reduction="none") * w_pos_s
        loss_stop = (bce_s * ms).sum() / ms.sum().clamp(min=1.0)
    else:
        loss_stop = lv.new_tensor(0.0)

    total = loss_vad + 0.25 * loss_obs + 0.20 * loss_stop
    return total, {
        "total": float(total.item()),
        "vad": float(loss_vad.item()),
        "obs": float(loss_obs.item()),
        "stop": float(loss_stop.item()),
    }


@torch.no_grad()
def evaluate_val(
    model: VadNetV2,
    val_data: Dict[str, np.ndarray],
    device: torch.device,
    use_quant_int8: bool = False,
) -> Tuple[Dict[str, float], np.ndarray]:
    model.eval()
    feats = val_data["feats"]
    y = val_data["y"]
    mask = val_data["mask"]
    cats = val_data["cat"]
    n = feats.shape[0]
    t_len = feats.shape[1]

    if use_quant_int8:
        specs, scales, biases, weights_i8 = quantize_folded_vad_v2(model)
        logits_all = np.empty((n, t_len, 3), dtype=np.float32)
        for i in range(n):
            logits_all[i] = forward_vad_v2_quantized_numpy(feats[i], specs, scales, biases, weights_i8)
    else:
        logits_list = []
        bs = 64
        for i in range(0, n, bs):
            xb = torch.from_numpy(feats[i : i + bs].astype(np.float32)).to(device)
            logits_list.append(model(xb).cpu().numpy())
        logits_all = np.concatenate(logits_list, axis=0)

    is_pure_neg_t = torch.from_numpy((cats == 2).astype(np.float32))
    val_loss_t, _ = compute_vad_v2_loss(
        torch.from_numpy(logits_all),
        torch.from_numpy(y.astype(np.float32)),
        torch.from_numpy(mask.astype(np.float32)),
        is_pure_neg_t,
    )
    val_loss_val = float(val_loss_t.item())

    probs = 1.0 / (1.0 + np.exp(-np.clip(logits_all, -20.0, 20.0)))

    def _f1_rec_fp(sel_mask: np.ndarray, ch: int = 0, th: float = 0.5) -> Tuple[float, float, float]:
        m = (mask[:, :, ch] > 0.5) & sel_mask[:, None]
        if not np.any(m):
            return 0.0, 0.0, 0.0
        yt = y[:, :, ch][m] > 0.5
        yp = probs[:, :, ch][m] >= th
        tp = int(np.sum(yt & yp))
        fp = int(np.sum((~yt) & yp))
        fn = int(np.sum(yt & (~yp)))
        tn = int(np.sum((~yt) & (~yp)))
        prec = tp / max(1, tp + fp)
        rec = tp / max(1, tp + fn)
        f1 = 2 * prec * rec / max(1e-9, prec + rec)
        fpr = fp / max(1, fp + tn)
        return float(f1 * 100.0), float(rec * 100.0), float(fpr * 100.0)

    all_sel = np.ones((n,), dtype=bool)
    f1_all, rec_all, fpr_all = _f1_rec_fp(all_sel, 0, 0.5)
    f1_cont, rec_cont, _ = _f1_rec_fp(cats == 0, 0, 0.5)
    f1_hdyn, rec_hdyn, _ = _f1_rec_fp(cats == 1, 0, 0.5)
    _, _, fpr_neg = _f1_rec_fp(cats == 2, 0, 0.44)
    f1_low, rec_low, fpr_low = _f1_rec_fp(cats == 3, 0, 0.5)
    f1_obs, _, _ = _f1_rec_fp(all_sel, 1, 0.35)
    f1_stop, _, _ = _f1_rec_fp(all_sel, 2, 0.35)

    score = float(f1_all + 0.3 * f1_hdyn + 0.2 * f1_low - 4.0 * fpr_neg)
    metrics: Dict[str, float] = {
        "score": round(score, 3),
        "val_loss": round(val_loss_val, 4),
        "val_f1": round(f1_all, 2),
        "val_rec": round(rec_all, 2),
        "val_fpr": round(fpr_all, 2),
        "cont_f1": round(f1_cont, 2),
        "hdyn_f1": round(f1_hdyn, 2),
        "hdyn_rec": round(rec_hdyn, 2),
        "neg_fp_at_044": round(fpr_neg, 3),
        "low_snr_f1": round(f1_low, 2),
        "low_snr_rec": round(rec_low, 2),
        "obs_f1": round(f1_obs, 2),
        "stop_f1": round(f1_stop, 2),
    }
    return metrics, logits_all


def fit_temperature_scaling(
    val_logits: np.ndarray,
    val_y: np.ndarray,
    val_mask: np.ndarray,
) -> Tuple[float, float, float]:
    """Optimize scalar temperature T_c in [0.60, 2.20] per channel minimizing masked NLL on INT8 logits."""
    temps: List[float] = []
    for c in range(3):
        m = val_mask[:, :, c] > 0.5
        if not np.any(m):
            temps.append(1.0)
            continue
        lc = torch.from_numpy(val_logits[:, :, c][m].astype(np.float32))
        yc = torch.from_numpy(val_y[:, :, c][m].astype(np.float32))
        best_t = 1.0
        best_nll = float("inf")
        for t_cand in np.linspace(0.60, 2.20, 81):
            nll = float(F.binary_cross_entropy_with_logits(lc / float(t_cand), yc).item())
            if nll < best_nll:
                best_nll = nll
                best_t = float(t_cand)
        temps.append(round(float(best_t), 3))
    return (float(temps[0]), float(temps[1]), float(temps[2]))


class PrecomputedMemmapDataset(Dataset):
    """Zero-CPU-overhead memmap dataset of pre-synthesized 12-second float16 windows."""

    def __init__(self, cache_dir: Path, n_windows: int):
        self.n = int(n_windows)
        self.feats = np.memmap(cache_dir / "train_feats.fp16", dtype=np.float16, mode="r", shape=(self.n, WIN_FRAMES, FEATURE_DIM_V2))
        self.y = np.memmap(cache_dir / "train_y.u8", dtype=np.uint8, mode="r", shape=(self.n, WIN_FRAMES, 3))
        self.m = np.memmap(cache_dir / "train_m.u8", dtype=np.uint8, mode="r", shape=(self.n, WIN_FRAMES, 3))
        self.is_neg = np.load(cache_dir / "train_neg.npy")

    def set_epoch(self, epoch: int) -> None:
        pass

    def __len__(self) -> int:
        return self.n

    def __getitem__(self, idx: int):
        return (
            torch.from_numpy(self.feats[idx].astype(np.float32)),
            torch.from_numpy(self.y[idx].astype(np.float32)),
            torch.from_numpy(self.m[idx].astype(np.float32)),
            torch.tensor(float(self.is_neg[idx]), dtype=torch.float32),
        )


def _precompute_worker(args_tuple):
    worker_id, start_idx, end_idx, data_dir_str, seed = args_tuple
    data_dir = Path(data_dir_str)
    speech = PackedSpeechPool(data_dir, "speech_train")
    music = PackedWavePool(data_dir, "music_train")
    noise = PackedWavePool(data_dir, "noise_train")
    rirs = PackedWavePool(data_dir, "rir_train")

    n_local = end_idx - start_idx
    cache_dir = data_dir / "precomp_cache"
    f_mm = np.memmap(cache_dir / f"part_f_{worker_id}.fp16", dtype=np.float16, mode="w+", shape=(n_local, WIN_FRAMES, FEATURE_DIM_V2))
    y_mm = np.memmap(cache_dir / f"part_y_{worker_id}.u8", dtype=np.uint8, mode="w+", shape=(n_local, WIN_FRAMES, 3))
    m_mm = np.memmap(cache_dir / f"part_m_{worker_id}.u8", dtype=np.uint8, mode="w+", shape=(n_local, WIN_FRAMES, 3))
    neg_arr = np.zeros((n_local,), dtype=np.uint8)

    t0 = time.time()
    for local_i in range(n_local):
        g_idx = start_idx + local_i
        rng = np.random.default_rng(seed + g_idx * 97)
        r = float(rng.random())
        if r < 0.35:
            cat = "continuous"
        elif r < 0.60:
            cat = "high_dyn"
        elif r < 0.85:
            cat = "pure_neg"
        else:
            cat = "low_snr"
        feats, y, m, is_neg = synthesize_12s_window(
            rng, cat, speech, music, noise, rirs, simulate_global_profile=True
        )
        f_mm[local_i] = feats.astype(np.float16)
        y_mm[local_i] = (y > 0.5).astype(np.uint8)
        m_mm[local_i] = (m > 0.5).astype(np.uint8)
        neg_arr[local_i] = is_neg
        if (local_i + 1) % 2000 == 0:
            print(f"  [precomp w{worker_id}] {local_i+1}/{n_local} ({time.time()-t0:.1f}s)", flush=True)

    f_mm.flush()
    y_mm.flush()
    m_mm.flush()
    np.save(cache_dir / f"part_neg_{worker_id}.npy", neg_arr)
    return worker_id, start_idx, end_idx


def ensure_precomputed_train_cache(data_dir: Path, n_windows: int, n_workers: int, seed: int = 2026) -> Path:
    from concurrent.futures import ProcessPoolExecutor

    cache_dir = data_dir / "precomp_cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    meta_path = cache_dir / "meta.json"
    if meta_path.exists():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if meta.get("n_windows") == n_windows and (cache_dir / "train_feats.fp16").exists():
            print(f"[train-vad2] Reusing precomputed {n_windows} x 12s window cache in {cache_dir}", flush=True)
            return cache_dir

    t0 = time.time()
    n_w = max(1, min(n_workers, 8))
    print(f"[train-vad2] Pre-synthesizing {n_windows} x 12s windows ({n_windows*12/3600:.1f} h audio) with {n_w} workers ...", flush=True)
    chunk = (n_windows + n_w - 1) // n_w
    tasks = []
    for wid in range(n_w):
        s0 = wid * chunk
        s1 = min(n_windows, s0 + chunk)
        if s1 > s0:
            tasks.append((wid, s0, s1, str(data_dir), seed))

    if n_w == 1 or len(tasks) == 1:
        results = [_precompute_worker(t) for t in tasks]
    else:
        with ProcessPoolExecutor(max_workers=n_w) as ex:
            results = list(ex.map(_precompute_worker, tasks))

    f_all = np.memmap(cache_dir / "train_feats.fp16", dtype=np.float16, mode="w+", shape=(n_windows, WIN_FRAMES, FEATURE_DIM_V2))
    y_all = np.memmap(cache_dir / "train_y.u8", dtype=np.uint8, mode="w+", shape=(n_windows, WIN_FRAMES, 3))
    m_all = np.memmap(cache_dir / "train_m.u8", dtype=np.uint8, mode="w+", shape=(n_windows, WIN_FRAMES, 3))
    neg_all = np.zeros((n_windows,), dtype=np.uint8)

    for wid, s0, s1 in results:
        n_l = s1 - s0
        pf = np.memmap(cache_dir / f"part_f_{wid}.fp16", dtype=np.float16, mode="r", shape=(n_l, WIN_FRAMES, FEATURE_DIM_V2))
        py = np.memmap(cache_dir / f"part_y_{wid}.u8", dtype=np.uint8, mode="r", shape=(n_l, WIN_FRAMES, 3))
        pm = np.memmap(cache_dir / f"part_m_{wid}.u8", dtype=np.uint8, mode="r", shape=(n_l, WIN_FRAMES, 3))
        pneg = np.load(cache_dir / f"part_neg_{wid}.npy")
        f_all[s0:s1] = pf
        y_all[s0:s1] = py
        m_all[s0:s1] = pm
        neg_all[s0:s1] = pneg
        del pf, py, pm
        for fn in [f"part_f_{wid}.fp16", f"part_y_{wid}.u8", f"part_m_{wid}.u8", f"part_neg_{wid}.npy"]:
            (cache_dir / fn).unlink(missing_ok=True)

    f_all.flush()
    y_all.flush()
    m_all.flush()
    np.save(cache_dir / "train_neg.npy", neg_all)
    meta_path.write_text(json.dumps({"n_windows": int(n_windows), "sec": round(time.time() - t0, 1)}), encoding="utf-8")
    print(f"[train-vad2] Precomputed {n_windows} windows in {time.time()-t0:.1f}s!", flush=True)
    return cache_dir


def gpu_feature_augment(xb: torch.Tensor) -> torch.Tensor:
    """Zero-overhead GPU-side feature regularization (mild SpecAugment freq masking + SNR jitter)."""
    B, T, C = xb.shape
    out = xb.clone()
    out = out + torch.randn_like(out) * 0.015
    mask_sel = torch.rand(B, device=xb.device) < 0.30
    if mask_sel.any():
        for i in torch.nonzero(mask_sel, as_tuple=False).squeeze(-1).tolist():
            f0 = int(torch.randint(0, 29, (1,)).item())
            w = int(torch.randint(1, 4, (1,)).item())
            out[i, :, f0 : f0 + w] = 0.0
    return out


def build_scale_adaptive_qat_param_groups(
    model: VadNetV2,
    base_lr: float,
    weight_decay: float = 5e-5,
) -> List[Dict[str, Any]]:
    """
    Stage A per-layer quantization-scale-adaptive learning rate groups:
      s_l = mean(max_c |W_{o,c}| / 127.0)
      lr_mult_l = clip((s_l / s_med) ** 0.65, 0.55, 2.20)
    """
    weight_entries: List[Tuple[str, nn.Parameter, float]] = []
    bias_params: List[nn.Parameter] = []

    for name, p in model.named_parameters():
        if not p.requires_grad:
            continue
        if "weight" in name and p.ndim >= 2:
            flat = p.detach().reshape(p.shape[0], -1)
            s_l = float((flat.abs().amax(dim=1).clamp(min=1e-8) / 127.0).mean().item())
            weight_entries.append((name, p, s_l))
        else:
            bias_params.append(p)

    if not weight_entries:
        return [{"params": [p for p in model.parameters() if p.requires_grad], "lr": base_lr, "weight_decay": weight_decay}]

    s_med = float(np.median([s for _, _, s in weight_entries]))
    s_med = max(s_med, 1e-8)
    groups: List[Dict[str, Any]] = []
    for name, p, s_l in weight_entries:
        mult = float(np.clip((s_l / s_med) ** 0.65, 0.55, 2.20))
        groups.append({
            "params": [p],
            "lr": float(base_lr * mult),
            "weight_decay": weight_decay,
            "layer_name": name,
            "lr_mult": round(mult, 4),
        })
    if bias_params:
        groups.append({
            "params": bias_params,
            "lr": float(base_lr),
            "weight_decay": 0.0,
            "layer_name": "biases",
            "lr_mult": 1.0,
        })
    return groups


class VadStageBScaleBiasRefiner(nn.Module):
    """
    Stage B discrete INT8 grid locker for `VadNetV2`:
    Fixes all 21 weight matrices (`176,128` INT8 weights across `L00..L12`) as immutable
    `q_int8 = round_half_away(W / s0).clamp(-127, 127)` buffers, and optimizes leaf `nn.Parameter`s
    `log_scales` (`s = exp(log_scales) > 0`, `2,278` channels) and `float32` `biases` (`2,278` channels)
    directly through differentiable `F.conv1d` and `_run_gru_direction` forward passes.
    """

    def __init__(self, folded_model: VadNetV2):
        super().__init__()
        self.hidden_dim = folded_model.hidden_dim
        self.gru_hidden = folded_model.gru_hidden
        self.block_dilations = [blk.dilation for blk in folded_model.blocks]
        self.se_pools = [blk.se.pool_kernel for blk in folded_model.blocks]
        self.drop = nn.Dropout(folded_model.drop.p if isinstance(folded_model.drop, nn.Dropout) else 0.0)

        self.log_scales = nn.ParameterList()
        self.biases = nn.ParameterList()
        self._names: List[str] = []

        def _reg_tensor(tag: str, w_param: torch.Tensor, b_param: Optional[torch.Tensor]) -> int:
            idx = len(self.log_scales)
            w = w_param.detach()
            b = (
                b_param.detach().clone().float()
                if b_param is not None
                else torch.zeros(w.shape[0], dtype=torch.float32, device=w.device)
            )
            flat = w.reshape(w.shape[0], -1)
            mx = flat.abs().amax(dim=1)
            nz = mx > 1e-12
            s0 = torch.where(nz, mx / 127.0, torch.full_like(mx, 1e-5)).float()
            vs = (-1,) + (1,) * (w.ndim - 1)
            q = torch.where(
                nz.view(vs),
                round_half_away(w / s0.view(vs)).clamp(-127.0, 127.0),
                torch.zeros_like(w),
            ).to(torch.int8)
            self.register_buffer(f"q_{idx}", q)
            self.log_scales.append(nn.Parameter(torch.log(s0.clamp(min=1e-7))))
            self.biases.append(nn.Parameter(b))
            self._names.append(tag)
            return idx

        self.idx_stem = _reg_tensor("stem", folded_model.stem.conv.weight, folded_model.stem.conv.bias)
        self.idx_blocks: List[Tuple[int, int, int, int, int]] = []
        for bi, blk in enumerate(folded_model.blocks):
            self.idx_blocks.append((
                _reg_tensor(f"b{bi}.dw", blk.dw.conv.weight, blk.dw.conv.bias),
                _reg_tensor(f"b{bi}.pw_exp", blk.pw_exp.conv.weight, blk.pw_exp.conv.bias),
                _reg_tensor(f"b{bi}.pw_prj", blk.pw_prj.conv.weight, blk.pw_prj.conv.bias),
                _reg_tensor(f"b{bi}.se.fc1", blk.se.fc1.weight, blk.se.fc1.bias),
                _reg_tensor(f"b{bi}.se.fc2", blk.se.fc2.weight, blk.se.fc2.bias),
            ))

        def _reg_bigru(tag: str, g: nn.GRU) -> Tuple[int, int, int, int]:
            return (
                _reg_tensor(f"{tag}.ih_f", g.weight_ih_l0, g.bias_ih_l0),
                _reg_tensor(f"{tag}.hh_f", g.weight_hh_l0, g.bias_hh_l0),
                _reg_tensor(f"{tag}.ih_b", g.weight_ih_l0_reverse, g.bias_ih_l0_reverse),
                _reg_tensor(f"{tag}.hh_b", g.weight_hh_l0_reverse, g.bias_hh_l0_reverse),
            )

        self.idx_gru0 = _reg_bigru("bigru0", folded_model.bigru0.gru)
        self.idx_gru1 = _reg_bigru("bigru1", folded_model.bigru1.gru)
        self.idx_head_hid = _reg_tensor("head_hid", folded_model.head_hid.conv.weight, folded_model.head_hid.conv.bias)
        self.idx_head_out = _reg_tensor("head_out", folded_model.head_out.conv.weight, folded_model.head_out.conv.bias)

    def _w_b(self, idx: int, dtype: torch.dtype) -> Tuple[torch.Tensor, torch.Tensor]:
        q: torch.Tensor = getattr(self, f"q_{idx}")
        s = torch.exp(self.log_scales[idx].clamp(min=-15.0, max=4.0)).to(dtype=dtype)
        vs = (-1,) + (1,) * (q.ndim - 1)
        return q.to(dtype=dtype) * s.view(vs), self.biases[idx].to(dtype=dtype)

    def _conv_rep(
        self,
        x: torch.Tensor,
        idx: int,
        kernel: int,
        stride: int = 1,
        dilation: int = 1,
        groups: int = 1,
        act_kind: int = 0,
    ) -> torch.Tensor:
        pad = (kernel // 2) * dilation
        if pad > 0:
            x = F.pad(x, (pad, pad), mode="replicate")
        w, b = self._w_b(idx, x.dtype)
        y = F.conv1d(x, w, bias=b, stride=stride, dilation=dilation, groups=groups)
        if act_kind == ACT_RELU6:
            return F.relu6(y)
        if act_kind == ACT_SILU:
            return F.silu(y)
        if act_kind == ACT_HARDSWISH:
            return F.hardswish(y)
        return y

    def _run_bigru(self, x: torch.Tensor, idxs: Tuple[int, int, int, int], residual: bool) -> torch.Tensor:
        if x.size(1) == 0:
            return x if residual else x.new_zeros((x.size(0), 0, 2 * self.gru_hidden))
        i_ihf, i_hhf, i_ihb, i_hhb = idxs
        w_ihf, b_ihf = self._w_b(i_ihf, x.dtype)
        w_hhf, b_hhf = self._w_b(i_hhf, x.dtype)
        w_ihb, b_ihb = self._w_b(i_ihb, x.dtype)
        w_hhb, b_hhb = self._w_b(i_hhb, x.dtype)
        y_f = _run_gru_direction(x, w_ihf, w_hhf, b_ihf, b_hhf, self.gru_hidden, reverse=False)
        y_b = _run_gru_direction(x, w_ihb, w_hhb, b_ihb, b_hhb, self.gru_hidden, reverse=True)
        y = torch.cat([y_f, y_b], dim=-1)
        return (y + x) if residual else y

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        B, T, _ = x.shape
        h = self._conv_rep(x.transpose(1, 2), self.idx_stem, kernel=5, stride=2, dilation=1, act_kind=ACT_RELU6)
        for bi, (i_dw, i_exp, i_prj, i_fc1, i_fc2) in enumerate(self.idx_blocks):
            d = self.block_dilations[bi]
            pk = self.se_pools[bi]
            u = self._conv_rep(h, i_dw, kernel=5, dilation=d, groups=self.hidden_dim, act_kind=0)
            u = self._conv_rep(u, i_exp, kernel=1, act_kind=ACT_RELU6)
            u = self._conv_rep(u, i_prj, kernel=1, act_kind=0)
            pad_se = pk // 2
            s = F.avg_pool1d(F.pad(u, (pad_se, pad_se), mode="replicate"), kernel_size=pk, stride=1)
            w1, b1 = self._w_b(i_fc1, u.dtype)
            w2, b2 = self._w_b(i_fc2, u.dtype)
            g = torch.sigmoid(F.conv1d(F.relu6(F.conv1d(s, w1, bias=b1)), w2, bias=b2))
            h = h + u * g

        h = h.transpose(1, 2)
        h = self.drop(h)
        h = self._run_bigru(h, self.idx_gru0, residual=False)
        h = self.drop(h)
        h = self._run_bigru(h, self.idx_gru1, residual=True)
        h = h.transpose(1, 2)
        h = self._conv_rep(h, self.idx_head_hid, kernel=1, act_kind=ACT_RELU6)
        h = self._conv_rep(h, self.idx_head_out, kernel=1, act_kind=0)
        h = h.transpose(1, 2)
        return h.reshape(B, h.shape[1] * 2, 3)[:, :T, :]

    @torch.no_grad()
    def write_back(self, target_model: VadNetV2) -> None:
        """Write `W_refined = q_int8.float() * exp(log_scales)` and refined `biases` back into `target_model`."""
        pairs: List[Tuple[nn.Parameter, nn.Module, str]] = [
            (target_model.stem.conv.weight, target_model.stem.conv, "bias"),
        ]
        for blk in target_model.blocks:
            pairs.extend([
                (blk.dw.conv.weight, blk.dw.conv, "bias"),
                (blk.pw_exp.conv.weight, blk.pw_exp.conv, "bias"),
                (blk.pw_prj.conv.weight, blk.pw_prj.conv, "bias"),
                (blk.se.fc1.weight, blk.se.fc1, "bias"),
                (blk.se.fc2.weight, blk.se.fc2, "bias"),
            ])
        for bg in (target_model.bigru0.gru, target_model.bigru1.gru):
            pairs.extend([
                (bg.weight_ih_l0, bg, "bias_ih_l0"),
                (bg.weight_hh_l0, bg, "bias_hh_l0"),
                (bg.weight_ih_l0_reverse, bg, "bias_ih_l0_reverse"),
                (bg.weight_hh_l0_reverse, bg, "bias_hh_l0_reverse"),
            ])
        pairs.extend([
            (target_model.head_hid.conv.weight, target_model.head_hid.conv, "bias"),
            (target_model.head_out.conv.weight, target_model.head_out.conv, "bias"),
        ])

        for idx, (w_param, owner, b_attr) in enumerate(pairs):
            q: torch.Tensor = getattr(self, f"q_{idx}")
            s = torch.exp(self.log_scales[idx].clamp(min=-15.0, max=4.0)).detach().to(w_param.device, dtype=torch.float32)
            vs = (-1,) + (1,) * (q.ndim - 1)
            w_param.data.copy_(q.to(device=w_param.device, dtype=torch.float32) * s.view(vs))
            b_ref = self.biases[idx].detach().to(w_param.device, dtype=torch.float32)
            cur_b = getattr(owner, b_attr, None)
            if cur_b is None:
                setattr(owner, b_attr, nn.Parameter(b_ref.clone()))
            else:
                cur_b.data.copy_(b_ref)


def freeze_vad_v2_trunk_for_head_cal(model: VadNetV2) -> Tuple[int, int]:
    """Stage C: Freeze `L00..L10` (`stem`, `blocks`, `bigru0`, `bigru1`), unfreeze only `L11..L12` (`head_hid`, `head_out`)."""
    for p in model.parameters():
        p.requires_grad = False
    for mod in (model.head_hid, model.head_out):
        for p in mod.parameters():
            p.requires_grad = True
    model.eval()
    model.head_hid.train()
    model.head_out.train()
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    total = sum(p.numel() for p in model.parameters())
    return trainable, total


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="End-to-end 3-stage QAT training & .tgnn v2 exporter for TGrid-VAD 1.0")
    ap.add_argument("--data-dir", type=str, required=True)
    ap.add_argument("--out-dir", type=str, required=True)
    ap.add_argument(
        "--out-tgnn",
        type=str,
        default="",
        help="Optional explicit output .tgnn path (official repo weight path: crates/tg-core/src/nn/weights/tgrid-vad-1.0.tgnn)",
    )
    ap.add_argument("--batch-size", type=int, default=64)
    ap.add_argument("--samples-per-epoch", type=int, default=20000)
    ap.add_argument("--precompute-windows", type=int, default=20000, help=">0 precomputes float16 memmap cache for ultra-fast GPU training")
    ap.add_argument("--fp32-epochs", type=int, default=28, help="Stage 1 FP32 training epochs (0 to skip)")
    ap.add_argument("--qat-epochs", type=int, default=8, help="Stage 2A scale-adaptive STE INT8 QAT + EMA epochs (0 to skip)")
    ap.add_argument("--stage-b-epochs", type=int, default=4, help="Stage 2B locked discrete INT8 scale/bias refinement epochs (0 to skip)")
    ap.add_argument("--stage-c-epochs", type=int, default=4, help="Stage 2C frozen L00..L10 trunk output-head calibration epochs (0 to skip)")
    ap.add_argument("--workers", type=int, default=2)
    ap.add_argument("--val-windows", type=int, default=800)
    ap.add_argument("--lr", type=float, default=2.5e-3)
    ap.add_argument("--qat-lr", type=float, default=3e-4)
    ap.add_argument("--ema-decay", type=float, default=0.995)
    ap.add_argument("--model-tag", type=str, default="tgrid-vad-2.0-ultra")
    return ap


def run_train_vad_v2(args: argparse.Namespace) -> Dict[str, Any]:
    data_dir = Path(args.data_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    torch.manual_seed(2026)
    np.random.seed(2026)
    if torch.cuda.is_available():
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        torch.backends.cudnn.benchmark = True

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[train-vad2] Device={device}, workers={args.workers}, batch={args.batch_size}, precomp={args.precompute_windows}", flush=True)

    val_data = build_fixed_val_set(data_dir, n_val=args.val_windows)
    n_val_total = val_data["feats"].shape[0]
    int8_idx = np.linspace(0, n_val_total - 1, min(240, n_val_total)).astype(np.int64)
    val_int8_data = {k: v[int8_idx] for k, v in val_data.items()}

    if args.precompute_windows > 0:
        cache_dir = ensure_precomputed_train_cache(data_dir, args.precompute_windows, args.workers, seed=2026)
        train_ds: Dataset = PrecomputedMemmapDataset(cache_dir, args.precompute_windows)
        dl_workers = min(2, args.workers)
    else:
        train_ds = VadV2TrainDataset(data_dir, samples_per_epoch=args.samples_per_epoch, seed=2026)
        dl_workers = args.workers

    eff_bs = min(args.batch_size, max(1, len(train_ds)))
    train_loader = DataLoader(
        train_ds,
        batch_size=eff_bs,
        shuffle=True,
        num_workers=dl_workers,
        pin_memory=torch.cuda.is_available(),
        drop_last=(len(train_ds) >= 2 * eff_bs),
        persistent_workers=(dl_workers > 0 and (args.fp32_epochs + args.qat_epochs + args.stage_b_epochs + args.stage_c_epochs) > 0),
    )

    model = VadNetV2(dropout=0.10).to(device)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"[train-vad2] VadNetV2 params={n_params:,}", flush=True)

    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, args.fp32_epochs), eta_min=1e-4)

    best_score = -1e9
    best_fp32_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
    history: List[dict] = []

    if args.fp32_epochs > 0:
        print(f"\n=== Stage 1: FP32 Training ({args.fp32_epochs} epochs) ===", flush=True)
    for ep in range(1, args.fp32_epochs + 1):
        t0 = time.time()
        if hasattr(train_ds, "set_epoch"):
            train_ds.set_epoch(ep)  # type: ignore[attr-defined]
        model.train()
        loss_acc = 0.0
        n_steps = 0
        for xb, yb, mb, nb in train_loader:
            xb = gpu_feature_augment(xb.to(device, non_blocking=True))
            yb = yb.to(device, non_blocking=True)
            mb = mb.to(device, non_blocking=True)
            nb = nb.to(device, non_blocking=True)
            opt.zero_grad(set_to_none=True)
            logits = model(xb)
            loss, _ = compute_vad_v2_loss(logits, yb, mb, nb)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
            loss_acc += float(loss.item())
            n_steps += 1
        sched.step()
        val_m, _ = evaluate_val(model, val_data, device, use_quant_int8=False)
        elapsed = time.time() - t0
        rec = {
            "stage": "fp32",
            "epoch": ep,
            "lr": round(float(opt.param_groups[0]["lr"]), 6),
            "train_loss": round(loss_acc / max(1, n_steps), 4),
            "sec": round(elapsed, 1),
            **val_m,
        }
        history.append(rec)
        mark = ""
        if val_m["score"] >= best_score:
            best_score = float(val_m["score"])
            best_fp32_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            mark = " *BEST*"
        print(
            f"[FP32 ep {ep:02d}/{args.fp32_epochs}] loss={rec['train_loss']:.4f} "
            f"F1={val_m['val_f1']:.2f}% HDynRec={val_m['hdyn_rec']:.2f}% LowRec={val_m['low_snr_rec']:.2f}% "
            f"NegFP@0.44={val_m['neg_fp_at_044']:.3f}% ObsF1={val_m['obs_f1']:.1f}% StopF1={val_m['stop_f1']:.1f}% "
            f"({elapsed:.1f}s){mark}",
            flush=True,
        )

    model.load_state_dict(best_fp32_state)
    model = _fold_vad_model_copy(model).to(device)

    # Establish true INT8 baseline immediately after BN folding (monotonic reference!)
    base_int8_m, _ = evaluate_val(model, val_int8_data, device, use_quant_int8=True)
    best_int8_score = float(base_int8_m["score"])
    best_int8_loss = float(base_int8_m["val_loss"])
    best_int8_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
    print(f"[INT8 baseline post-fold] {json.dumps(base_int8_m)}", flush=True)

    def _accept_int8(m_dict: Dict[str, float]) -> bool:
        sc = float(m_dict["score"])
        vl = float(m_dict["val_loss"])
        return (sc > best_int8_score + 1e-6) or (abs(sc - best_int8_score) <= 1e-6 and vl <= best_int8_loss)

    # Stage 2A: Scale-Adaptive STE INT8 QAT + EMA + Feature Augmentation (True INT8 Selection)
    if args.qat_epochs > 0:
        print(f"\n=== Stage 2A: Scale-Adaptive INT8 QAT + EMA ({args.qat_epochs} epochs) ===", flush=True)
        for p in model.parameters():
            p.requires_grad = True
        model.enable_qat(True)
        param_groups = build_scale_adaptive_qat_param_groups(model, base_lr=args.qat_lr, weight_decay=5e-5)
        qat_opt = torch.optim.AdamW(param_groups)
        qat_sched = torch.optim.lr_scheduler.CosineAnnealingLR(qat_opt, T_max=max(1, args.qat_epochs), eta_min=1e-5)

        ema_decay = float(np.clip(args.ema_decay, 0.0, 0.9999))
        ema_state: Optional[Dict[str, torch.Tensor]] = {
            k: v.detach().clone() for k, v in model.state_dict().items()
        }

        for ep in range(1, args.qat_epochs + 1):
            t0 = time.time()
            if hasattr(train_ds, "set_epoch"):
                train_ds.set_epoch(args.fp32_epochs + ep)  # type: ignore[attr-defined]
            model.train()
            loss_acc = 0.0
            n_steps = 0
            for xb, yb, mb, nb in train_loader:
                xb = gpu_feature_augment(xb.to(device, non_blocking=True))
                yb = yb.to(device, non_blocking=True)
                mb = mb.to(device, non_blocking=True)
                nb = nb.to(device, non_blocking=True)
                qat_opt.zero_grad(set_to_none=True)
                logits = model(xb)
                loss, _ = compute_vad_v2_loss(logits, yb, mb, nb)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.5)
                qat_opt.step()

                if ema_state is not None:
                    with torch.no_grad():
                        for k, v in model.state_dict().items():
                            if v.is_floating_point():
                                ema_state[k].mul_(ema_decay).add_(v.detach(), alpha=1.0 - ema_decay)
                            else:
                                ema_state[k].copy_(v.detach())

                loss_acc += float(loss.item())
                n_steps += 1
            qat_sched.step()

            raw_m, _ = evaluate_val(model, val_int8_data, device, use_quant_int8=True)
            chosen_m = raw_m
            chosen_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            chosen_src = "raw"

            if ema_state is not None:
                ema_eval = _fold_vad_model_copy(model).to(device)
                ema_eval.load_state_dict(ema_state)
                ema_m, _ = evaluate_val(ema_eval, val_int8_data, device, use_quant_int8=True)
                if ema_m["score"] > raw_m["score"] or (
                    abs(ema_m["score"] - raw_m["score"]) <= 1e-6 and ema_m["val_loss"] <= raw_m["val_loss"]
                ):
                    chosen_m = ema_m
                    chosen_state = {k: v.detach().cpu().clone() for k, v in ema_state.items()}
                    chosen_src = "ema"

            elapsed = time.time() - t0
            mark = ""
            if _accept_int8(chosen_m):
                best_int8_score = float(chosen_m["score"])
                best_int8_loss = float(chosen_m["val_loss"])
                best_int8_state = chosen_state
                mark = f" *BEST-INT8({chosen_src})*"

            rec = {
                "stage": "qat_stage_a",
                "epoch": ep,
                "lr": round(float(qat_opt.param_groups[0]["lr"]), 6),
                "train_loss": round(loss_acc / max(1, n_steps), 4),
                "eval_source": chosen_src,
                "sec": round(elapsed, 1),
                **chosen_m,
            }
            history.append(rec)
            print(
                f"[QAT-A ep {ep:02d}/{args.qat_epochs}] loss={rec['train_loss']:.4f} "
                f"INT8_F1={chosen_m['val_f1']:.2f}% HDynRec={chosen_m['hdyn_rec']:.2f}% "
                f"LowRec={chosen_m['low_snr_rec']:.2f}% NegFP@0.44={chosen_m['neg_fp_at_044']:.3f}% "
                f"({elapsed:.1f}s){mark}",
                flush=True,
            )

        # Load optimal Stage A EMA/INT8 weights and strictly terminate global EMA!
        model.load_state_dict(best_int8_state)
        ema_state = None

    # Stage 2B: Lock discrete `int8` integer grid -> Refine `float32` channel scales & biases
    if args.stage_b_epochs > 0:
        print(f"\n=== Stage 2B: Locked Discrete INT8 Scale/Bias Refinement ({args.stage_b_epochs} epochs) ===", flush=True)
        model.enable_qat(False)
        refiner = VadStageBScaleBiasRefiner(model).to(device)
        sb_opt = torch.optim.AdamW(refiner.parameters(), lr=args.qat_lr * 0.35, weight_decay=0.0)
        sb_sched = torch.optim.lr_scheduler.CosineAnnealingLR(sb_opt, T_max=max(1, args.stage_b_epochs), eta_min=5e-6)

        for ep in range(1, args.stage_b_epochs + 1):
            t0 = time.time()
            if hasattr(train_ds, "set_epoch"):
                train_ds.set_epoch(args.fp32_epochs + args.qat_epochs + ep)  # type: ignore[attr-defined]
            refiner.train()
            loss_acc = 0.0
            n_steps = 0
            for xb, yb, mb, nb in train_loader:
                xb = gpu_feature_augment(xb.to(device, non_blocking=True))
                yb = yb.to(device, non_blocking=True)
                mb = mb.to(device, non_blocking=True)
                nb = nb.to(device, non_blocking=True)
                sb_opt.zero_grad(set_to_none=True)
                logits = refiner(xb)
                loss, _ = compute_vad_v2_loss(logits, yb, mb, nb)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(refiner.parameters(), 1.0)
                sb_opt.step()
                loss_acc += float(loss.item())
                n_steps += 1
            sb_sched.step()

            cand_model = _fold_vad_model_copy(model).to(device)
            refiner.write_back(cand_model)
            val_m, _ = evaluate_val(cand_model, val_int8_data, device, use_quant_int8=True)
            elapsed = time.time() - t0
            mark = ""
            accepted = _accept_int8(val_m)
            if accepted:
                best_int8_score = float(val_m["score"])
                best_int8_loss = float(val_m["val_loss"])
                best_int8_state = {k: v.detach().cpu().clone() for k, v in cand_model.state_dict().items()}
                mark = " *BEST-STAGE-B*"
            rec = {
                "stage": "qat_stage_b",
                "epoch": ep,
                "lr": round(float(sb_opt.param_groups[0]["lr"]), 6),
                "train_loss": round(loss_acc / max(1, n_steps), 4),
                "accepted": bool(accepted),
                "sec": round(elapsed, 1),
                **val_m,
            }
            history.append(rec)
            print(
                f"[QAT-B ep {ep:02d}/{args.stage_b_epochs}] loss={rec['train_loss']:.4f} "
                f"INT8_F1={val_m['val_f1']:.2f}% Score={val_m['score']:.3f} NegFP@0.44={val_m['neg_fp_at_044']:.3f}% "
                f"({elapsed:.1f}s){mark}",
                flush=True,
            )

        model.load_state_dict(best_int8_state)

    # Stage 2C: Freeze L00..L10 trunk -> Calibrate output head L11..L12 under INT8 QAT
    if args.stage_c_epochs > 0:
        tr_c, tot_c = freeze_vad_v2_trunk_for_head_cal(model)
        print(
            f"\n=== Stage 2C: Frozen-Trunk Output Head Calibration ({args.stage_c_epochs} epochs, "
            f"trainable={tr_c:,}/{tot_c:,}) ===",
            flush=True,
        )
        model.enable_qat(True)
        head_params = [p for p in model.parameters() if p.requires_grad]
        sc_opt = torch.optim.AdamW(head_params, lr=args.qat_lr * 0.30, weight_decay=1e-5)
        sc_sched = torch.optim.lr_scheduler.CosineAnnealingLR(sc_opt, T_max=max(1, args.stage_c_epochs), eta_min=5e-6)

        for ep in range(1, args.stage_c_epochs + 1):
            t0 = time.time()
            if hasattr(train_ds, "set_epoch"):
                train_ds.set_epoch(args.fp32_epochs + args.qat_epochs + args.stage_b_epochs + ep)  # type: ignore[attr-defined]
            model.eval()
            model.head_hid.train()
            model.head_out.train()
            loss_acc = 0.0
            n_steps = 0
            for xb, yb, mb, nb in train_loader:
                xb = gpu_feature_augment(xb.to(device, non_blocking=True))
                yb = yb.to(device, non_blocking=True)
                mb = mb.to(device, non_blocking=True)
                nb = nb.to(device, non_blocking=True)
                sc_opt.zero_grad(set_to_none=True)
                logits = model(xb)
                loss, _ = compute_vad_v2_loss(logits, yb, mb, nb)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(head_params, 1.0)
                sc_opt.step()
                loss_acc += float(loss.item())
                n_steps += 1
            sc_sched.step()

            val_m, _ = evaluate_val(model, val_int8_data, device, use_quant_int8=True)
            elapsed = time.time() - t0
            mark = ""
            accepted = _accept_int8(val_m)
            if accepted:
                best_int8_score = float(val_m["score"])
                best_int8_loss = float(val_m["val_loss"])
                best_int8_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
                mark = " *BEST-STAGE-C*"
            rec = {
                "stage": "qat_stage_c",
                "epoch": ep,
                "lr": round(float(sc_opt.param_groups[0]["lr"]), 6),
                "train_loss": round(loss_acc / max(1, n_steps), 4),
                "accepted": bool(accepted),
                "sec": round(elapsed, 1),
                **val_m,
            }
            history.append(rec)
            print(
                f"[QAT-C ep {ep:02d}/{args.stage_c_epochs}] loss={rec['train_loss']:.4f} "
                f"INT8_F1={val_m['val_f1']:.2f}% Score={val_m['score']:.3f} NegFP@0.44={val_m['neg_fp_at_044']:.3f}% "
                f"({elapsed:.1f}s){mark}",
                flush=True,
            )

        for p in model.parameters():
            p.requires_grad = True

    model.load_state_dict(best_int8_state)
    model.enable_qat(False)
    model.eval()

    # Final Step: True INT8 Quantized Evaluation & Validation Temperature Calibration
    print("\n=== Final Calibration: True INT8 Validation & Temperature Scaling ===", flush=True)
    int8_pre, int8_logits = evaluate_val(model, val_int8_data, device, use_quant_int8=True)
    print(f"[INT8 pre-cal ] {json.dumps(int8_pre)}", flush=True)

    temps = fit_temperature_scaling(int8_logits, val_int8_data["y"], val_int8_data["mask"])
    temps = (float(temps[0]), float(temps[1]), float(temps[2]))
    print(f"[Calibration  ] Optimal INT8 temperatures (vad, obs, stop) = {temps}", flush=True)

    cal_model = _fold_vad_model_copy(model).to(device)
    cal_model.apply_temperature_calibration(temps)
    int8_post_cand, _ = evaluate_val(cal_model, val_int8_data, device, use_quant_int8=True)
    if int8_post_cand["score"] >= int8_pre["score"] - 0.25:
        model.load_state_dict(cal_model.state_dict())
        int8_post = int8_post_cand
    else:
        temps = (1.0, 1.0, 1.0)
        int8_post = int8_pre
    print(f"[INT8 post-cal] {json.dumps(int8_post)} (applied_temps={temps})", flush=True)

    # Export `.tgnn v2` + `.pt` (`weights_only=True` safe!) + parity golden fixture
    model.cpu().eval()
    tgnn_bytes = pack_vad_v2_tgnn_bytes(model, model_tag=args.model_tag)
    default_tgnn_path = out_dir / "tgrid-vad-1.0.tgnn"
    tgnn_path = Path(args.out_tgnn) if args.out_tgnn else default_tgnn_path
    tgnn_path.parent.mkdir(parents=True, exist_ok=True)
    tgnn_path.write_bytes(tgnn_bytes)
    if tgnn_path.resolve() != default_tgnn_path.resolve():
        default_tgnn_path.write_bytes(tgnn_bytes)
    print(
        f"[Export] Wrote {tgnn_path} ({len(tgnn_bytes)} bytes / {len(tgnn_bytes)/1024:.2f} KiB, tag={args.model_tag!r})\n"
        f"[Export] Official repo weight binding path: crates/tg-core/src/nn/weights/tgrid-vad-1.0.tgnn",
        flush=True,
    )

    ckpt_payload = _to_weights_only_safe({
        "state_dict": model.state_dict(),
        "temperatures": (float(temps[0]), float(temps[1]), float(temps[2])),
        "int8_metrics": int8_post,
    })
    pt_path = out_dir / "tgrid-vad-1.0.pt"
    torch.save(ckpt_payload, pt_path)

    golden_path = out_dir / "nn_parity_vad_v2_golden.bin"
    g_bytes, g_info = generate_vad_v2_parity_golden(model, golden_path)
    print(f"[Export] Wrote {golden_path} ({g_bytes} bytes): {g_info}", flush=True)

    log_out = _to_weights_only_safe({
        "model_tag": str(args.model_tag),
        "tgnn_path": str(tgnn_path),
        "pt_path": str(pt_path),
        "file_bytes": int(len(tgnn_bytes)),
        "temperatures": [float(temps[0]), float(temps[1]), float(temps[2])],
        "int8_pre_cal": int8_pre,
        "int8_post_cal": int8_post,
        "history": history,
    })
    (out_dir / "train_log_vad_v2.json").write_text(json.dumps(log_out, indent=2), encoding="utf-8")
    print("=== TGRID-VAD 1.0 (v2 ARCH) 3-STAGE TRAINING & EXPORT COMPLETED ===", flush=True)
    return log_out


def main() -> None:
    args = build_arg_parser().parse_args()
    run_train_vad_v2(args)


if __name__ == "__main__":
    main()
