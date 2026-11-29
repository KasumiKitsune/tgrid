"""
End-to-end training, INT8 QAT, temperature calibration, and `.tgnn v2` export for `TGrid-VAD 2.0`.

Features:
  - Dynamic multi-worker 12-second (1,200 frame) window synthesis with 4 balanced categories:
      35% continuous multilingual/dialect reading & dialogue
      25% high-dynamic-range loud-beside-weak alternating windows (defeats strong-voice blinding)
      25% pure non-speech hard negatives (real MUSAN music, ESC-50, keyboard, paper, hum, silence)
      15% harsh low-SNR (-2..+8 dB) fieldwork speech
  - GlobalEnergyProfile whole-recording simulation for chunk-invariant long-audio inference
  - Masked Focal BCE + Soft Dice + Interior Temporal Smoothness + 2x Pure-Negative FP Penalty
  - cuDNN-accelerated per-channel INT8 QAT (`torch._VF.gru`) + Validation Temperature Calibration
  - Direct export to ~190 KiB `.tgnn v2` + `nn_parity_vad_v2_golden.bin`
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
from typing import Dict, List, Optional, Tuple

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
from model.vad_net_v2 import VadNetV2, forward_vad_v2_quantized_numpy, quantize_folded_vad_v2

SR = 16_000
WIN_SEC = 12
WIN_SAMPLES = SR * WIN_SEC  # 192,000
WIN_FRAMES = 100 * WIN_SEC  # 1,200


class PackedSpeechPool:
    """Zero-copy memory-mapped speech pool (safe across multi-worker processes on 12 GB RAM!)."""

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
        # Loop with gentle crossfade to fill length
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
    # Fast spectral 1/sqrt(f) pink shaping in FFT domain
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
            # Variable typing cadence + occasional pauses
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

    # kind == "synth_music": rich polyphonic chord progressions + percussion (no vocals!)
    roots = [110.0, 123.47, 130.81, 146.83, 164.81, 174.61, 196.0, 220.0]
    prog = [roots[int(rng.integers(0, len(roots)))] for _ in range(4)]
    bar_sec = float(rng.uniform(1.0, 2.5))
    beat_sec = bar_sec / float(rng.choice([2.0, 3.0, 4.0]))
    out = np.zeros((n,), dtype=np.float64)
    # Build chord tone bank per bar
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
        # Rhythmic pluck or sustained pad
        if rng.random() < 0.65:
            beat_phase = (tb - tb[0]) % beat_sec
            env = 0.35 + 0.65 * np.exp(-beat_phase * float(rng.uniform(3.0, 8.0)))
        else:
            env = 0.8 + 0.2 * np.sin(2.0 * np.pi * 0.5 * tb)
        out[s0:s1] += chord_sig * env
    # Optional kick/hihat beat
    if rng.random() < 0.7:
        beat_phase = t % beat_sec
        kick = 0.35 * np.exp(-beat_phase * 25.0) * np.sin(2.0 * np.pi * (55.0 + 75.0 * np.exp(-beat_phase * 25.0)) * beat_phase)
        out += kick
    # Optional sudden silence gap inside music so onset/offset of music is also rejected!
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
    # Preserve RMS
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
    # Speed > 1 => shorter duration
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
    # Prefer regions containing voiceless obstruents when available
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
    # Apply 10 ms cosine fade-in/out to avoid click artifacts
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
        # Scale based on active speech frames RMS!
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
        # For frames placed from speech, adopt utterance's masks (preserving +/-30ms ignore & dialect obs mask=0!)
        m_win[start_f : start_f + use_f] = utt_m[:use_f]
        # Mask +/-2 frames at stitch boundary on VAD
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
            # Real MUSAN / GTZAN music (75%) or procedural polyphonic instrumental music (25%)
            if music.n > 0 and rng.random() < 0.75:
                bg = music.get_random(rng, WIN_SAMPLES)
                bg = _scale_to_dbfs(bg, float(rng.uniform(-36.0, -8.0)))
                if rng.random() < 0.25:
                    # Sudden music start/stop
                    g0 = int(rng.integers(0, WIN_SAMPLES // 2))
                    g1 = min(WIN_SAMPLES, g0 + int(rng.integers(SR, 5 * SR)))
                    bg[g0:g1] *= 0.01
                canvas = bg
            else:
                canvas = _gen_procedural_negative(rng, "synth_music")
        elif r < 0.60:
            # Real ESC-50 / MUSAN environmental noise (stitched 1-3 clips)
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
        # Loud-beside-weak dynamic range window (fixes strong-voice blinding!)
        floor_db = float(rng.uniform(-66.0, -48.0))
        if noise.n > 0 and rng.random() < 0.5:
            bg = _scale_to_dbfs(noise.get_random(rng, WIN_SAMPLES), floor_db)
        else:
            bg = _scale_to_dbfs(_gen_pink_noise(rng, WIN_SAMPLES), floor_db)
        canvas += bg

        # Build sequence of 3-6 segments alternating LOUD and WEAK/SHORT!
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
                # Loud foreground speaker (-14 to -5 dBFS)
                target_db = float(rng.uniform(-14.0, -5.0))
                max_f = int(rng.integers(120, 280))
                if uy.shape[0] > max_f:
                    ua = ua[: max_f * 160]
                    uy = uy[:max_f]
                    um = um[:max_f]
            else:
                # Weak / whisper / far-field speaker (+10 to +28 dB above floor, typically -46 to -28 dBFS!)
                target_db = float(np.clip(floor_db + rng.uniform(10.0, 28.0), -48.0, -24.0))
                if rng.random() < 0.35:
                    # Short isolated word / fricative burst (80-350 ms)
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
                # Occasional whisper-like high-pass breathy coloration
                if rng.random() < 0.25:
                    ua = _apply_eq_tilt(rng, ua)
            if rng.random() < 0.3:
                ua = _apply_rir(ua, rirs.get_rir(rng))
            cursor_f = _place_utt(ua, uy, um, cursor_f, target_db)
            # Short 0.25-1.4s pause right next to loud voice, occasional 1.5-3.0s pause
            gap_f = int(rng.integers(25, 140)) if rng.random() < 0.75 else int(rng.integers(140, 300))
            cursor_f += gap_f

    else:
        # "continuous" (35%) or "low_snr" (15%)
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

        # Additive noise / music / hum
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
            # Occasional brief paper/keyboard interference during pauses (keeps y_vad=0!)
            if rng.random() < 0.20:
                interf = _gen_procedural_negative(rng, "keyboard" if rng.random() < 0.5 else "paper_breath")
                canvas = canvas + _scale_to_dbfs(interf, base_speech_db - float(rng.uniform(8.0, 22.0)))

    canvas = np.clip(canvas, -0.99, 0.99).astype(np.float32)

    # Simulate whole-recording GlobalEnergyProfile (so 30 s chunks inside a 10 min recording generalize!)
    prof: Optional[GlobalEnergyProfile] = None
    if simulate_global_profile and rng.random() < 0.45:
        base_prof = prescan_global_energy_profile(canvas, SR)
        if is_pure_neg == 1:
            # Pure-silence/noise chunk inside a recording that has speech elsewhere!
            fake_peak = float(np.clip(max(base_prof.peak_ref_db, rng.uniform(-22.0, -6.0)), -55.0, 0.0))
            prof = GlobalEnergyProfile(base_prof.noise_floor_db, fake_peak, max(0.0, fake_peak - base_prof.noise_floor_db))
        else:
            fake_peak = float(np.clip(base_prof.peak_ref_db + rng.uniform(-6.0, 10.0), -55.0, 0.0))
            prof = GlobalEnergyProfile(base_prof.noise_floor_db, fake_peak, max(0.0, fake_peak - base_prof.noise_floor_db))

    feats = extract_features_v2_from_clean_16k(canvas, global_profile=prof)
    # Ensure exact WIN_FRAMES = 1200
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
        self.samples_per_epoch = samples_per_epoch
        self.seed = seed
        self.epoch = 0

    def set_epoch(self, epoch: int) -> None:
        self.epoch = epoch

    def __len__(self) -> int:
        return self.samples_per_epoch

    def __getitem__(self, idx: int):
        rng = np.random.default_rng(self.seed + self.epoch * 1_000_003 + idx * 97)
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

    feats_l, y_l, m_l, cat_l = [], [], [], []
    cats = ["continuous"] * int(n_val * 0.35) + ["high_dyn"] * int(n_val * 0.25) + ["pure_neg"] * int(n_val * 0.25)
    cats += ["low_snr"] * (n_val - len(cats))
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
    # 1. VAD head: Masked Focal BCE + 2x Pure-Neg FP Penalty + Soft Dice + Interior Temporal Smoothness
    lv = logits[:, :, 0]
    yv = y[:, :, 0]
    mv = mask[:, :, 0]

    bce_v = F.binary_cross_entropy_with_logits(lv, yv, reduction="none")
    pv = torch.sigmoid(lv)
    pt = torch.where(yv > 0.5, pv, 1.0 - pv)
    focal = ((1.0 - pt) ** 1.5) * bce_v

    # 2.0x weight on pure non-speech windows to crush music/keyboard/paper false positives!
    neg_boost = 1.0 + 1.0 * is_pure_neg[:, None]
    loss_focal = (focal * mv * neg_boost).sum() / (mv * neg_boost).sum().clamp(min=1.0)

    # Soft Dice loss over valid VAD frames
    inter = (pv * yv * mv).sum()
    denom = ((pv + yv) * mv).sum().clamp(min=1.0)
    loss_dice = 1.0 - (2.0 * inter + 1.0) / (denom + 1.0)

    # Interior temporal smoothness (first-difference L1 strictly inside contiguous speech yv=1)
    both_pos = (yv[:, 1:] > 0.5) & (yv[:, :-1] > 0.5) & (mv[:, 1:] > 0.5) & (mv[:, :-1] > 0.5)
    if both_pos.any():
        diff_p = torch.abs(pv[:, 1:] - pv[:, :-1])
        loss_smooth = (diff_p * both_pos.float()).sum() / both_pos.float().sum().clamp(min=1.0)
    else:
        loss_smooth = lv.new_tensor(0.0)

    loss_vad = loss_focal + 0.35 * loss_dice + 0.15 * loss_smooth

    # 2. Obstruent head (ch 1): masked BCE with pos_weight=2.5
    lo = logits[:, :, 1]
    yo = y[:, :, 1]
    mo = mask[:, :, 1]
    if mo.sum() > 0.5:
        w_pos_o = torch.where(yo > 0.5, 2.5, 1.0)
        bce_o = F.binary_cross_entropy_with_logits(lo, yo, reduction="none") * w_pos_o
        loss_obs = (bce_o * mo).sum() / mo.sum().clamp(min=1.0)
    else:
        loss_obs = lv.new_tensor(0.0)

    # 3. Stop-closure head (ch 2): masked BCE with pos_weight=3.0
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

    if use_quant_int8:
        specs, scales, biases, weights_i8 = quantize_folded_vad_v2(model)
        logits_all = np.empty((n, WIN_FRAMES, 3), dtype=np.float32)
        for i in range(n):
            logits_all[i] = forward_vad_v2_quantized_numpy(feats[i], specs, scales, biases, weights_i8)
    else:
        logits_list = []
        bs = 64
        for i in range(0, n, bs):
            xb = torch.from_numpy(feats[i : i + bs]).to(device)
            logits_list.append(model(xb).cpu().numpy())
        logits_all = np.concatenate(logits_list, axis=0)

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
        return f1 * 100.0, rec * 100.0, fpr * 100.0

    all_sel = np.ones((n,), dtype=bool)
    f1_all, rec_all, fpr_all = _f1_rec_fp(all_sel, 0, 0.5)
    f1_cont, rec_cont, _ = _f1_rec_fp(cats == 0, 0, 0.5)
    f1_hdyn, rec_hdyn, _ = _f1_rec_fp(cats == 1, 0, 0.5)
    _, _, fpr_neg = _f1_rec_fp(cats == 2, 0, 0.44)  # Evaluate pure-neg FP at production trigger 0.44!
    f1_low, rec_low, fpr_low = _f1_rec_fp(cats == 3, 0, 0.5)
    f1_obs, _, _ = _f1_rec_fp(all_sel, 1, 0.35)
    f1_stop, _, _ = _f1_rec_fp(all_sel, 2, 0.35)

    # Composite selection score (high F1 across all domains + hard penalty on pure-neg FP!)
    score = f1_all + 0.3 * f1_hdyn + 0.2 * f1_low - 4.0 * fpr_neg
    metrics = {
        "score": round(score, 3),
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
    """Optimize scalar temperature T_c in [0.5, 2.5] per channel minimizing masked NLL."""
    temps = []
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
        temps.append(round(best_t, 3))
    return (temps[0], temps[1], temps[2])


class PrecomputedMemmapDataset(Dataset):
    """Zero-CPU-overhead memmap dataset of pre-synthesized 12-second float16 windows."""

    def __init__(self, cache_dir: Path, n_windows: int):
        self.n = n_windows
        self.feats = np.memmap(cache_dir / "train_feats.fp16", dtype=np.float16, mode="r", shape=(n_windows, WIN_FRAMES, FEATURE_DIM_V2))
        self.y = np.memmap(cache_dir / "train_y.u8", dtype=np.uint8, mode="r", shape=(n_windows, WIN_FRAMES, 3))
        self.m = np.memmap(cache_dir / "train_m.u8", dtype=np.uint8, mode="r", shape=(n_windows, WIN_FRAMES, 3))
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

    if n_w == 1:
        results = [_precompute_worker(tasks[0])]
    else:
        with ProcessPoolExecutor(max_workers=n_w) as ex:
            results = list(ex.map(_precompute_worker, tasks))

    # Concatenate parts into single memmaps and remove parts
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
    meta_path.write_text(json.dumps({"n_windows": n_windows, "sec": round(time.time() - t0, 1)}), encoding="utf-8")
    print(f"[train-vad2] Precomputed {n_windows} windows in {time.time()-t0:.1f}s!", flush=True)
    return cache_dir


def gpu_feature_augment(xb: torch.Tensor) -> torch.Tensor:
    """Zero-overhead GPU-side feature regularization (mild SpecAugment freq masking + SNR jitter)."""
    B, T, C = xb.shape
    out = xb.clone()
    # Mild additive noise on Mel/SNR channels (std=0.015)
    out = out + torch.randn_like(out) * 0.015
    # Mild SpecAugment: mask 1-3 adjacent Mel bands on 30% of batch items
    mask_sel = torch.rand(B, device=xb.device) < 0.30
    if mask_sel.any():
        for i in torch.nonzero(mask_sel, as_tuple=False).squeeze(-1).tolist():
            f0 = int(torch.randint(0, 29, (1,)).item())
            w = int(torch.randint(1, 4, (1,)).item())
            out[i, :, f0 : f0 + w] = 0.0
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", type=str, required=True)
    ap.add_argument("--out-dir", type=str, required=True)
    ap.add_argument("--batch-size", type=int, default=64)
    ap.add_argument("--samples-per-epoch", type=int, default=20000)
    ap.add_argument("--precompute-windows", type=int, default=20000, help=">0 precomputes float16 memmap cache for ultra-fast GPU training")
    ap.add_argument("--fp32-epochs", type=int, default=28)
    ap.add_argument("--qat-epochs", type=int, default=8)
    ap.add_argument("--workers", type=int, default=2)
    ap.add_argument("--val-windows", type=int, default=800)
    ap.add_argument("--lr", type=float, default=2.5e-3)
    ap.add_argument("--model-tag", type=str, default="tgrid-vad-2.0")
    args = ap.parse_args()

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
    if args.precompute_windows > 0:
        cache_dir = ensure_precomputed_train_cache(data_dir, args.precompute_windows, args.workers, seed=2026)
        train_ds = PrecomputedMemmapDataset(cache_dir, args.precompute_windows)
        dl_workers = min(2, args.workers)
    else:
        train_ds = VadV2TrainDataset(data_dir, samples_per_epoch=args.samples_per_epoch, seed=2026)
        dl_workers = args.workers

    train_loader = DataLoader(
        train_ds,
        batch_size=args.batch_size,
        shuffle=True,
        num_workers=dl_workers,
        pin_memory=torch.cuda.is_available(),
        drop_last=True,
        persistent_workers=dl_workers > 0,
    )

    model = VadNetV2(dropout=0.10).to(device)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"[train-vad2] VadNetV2 params={n_params:,}", flush=True)

    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.fp32_epochs, eta_min=1e-4)

    best_score = -1e9
    best_fp32_state = None
    history: List[dict] = []

    print(f"\n=== Stage 1: FP32 Training ({args.fp32_epochs} epochs x {args.samples_per_epoch} 12s windows) ===", flush=True)
    for ep in range(1, args.fp32_epochs + 1):
        t0 = time.time()
        train_ds.set_epoch(ep)
        model.train()
        loss_acc = 0.0
        n_steps = 0
        for xb, yb, mb, nb in train_loader:
            xb = xb.to(device, non_blocking=True)
            if args.precompute_windows > 0:
                xb = gpu_feature_augment(xb)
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
            "lr": round(opt.param_groups[0]["lr"], 6),
            "train_loss": round(loss_acc / max(1, n_steps), 4),
            "sec": round(elapsed, 1),
            **val_m,
        }
        history.append(rec)
        mark = ""
        if val_m["score"] > best_score:
            best_score = val_m["score"]
            best_fp32_state = copy.deepcopy(model.state_dict())
            mark = " *BEST*"
        print(
            f"[FP32 ep {ep:02d}/{args.fp32_epochs}] loss={rec['train_loss']:.4f} "
            f"F1={val_m['val_f1']:.2f}% HDynRec={val_m['hdyn_rec']:.2f}% LowRec={val_m['low_snr_rec']:.2f}% "
            f"NegFP@0.44={val_m['neg_fp_at_044']:.3f}% ObsF1={val_m['obs_f1']:.1f}% StopF1={val_m['stop_f1']:.1f}% "
            f"({elapsed:.1f}s){mark}",
            flush=True,
        )

    assert best_fp32_state is not None
    model.load_state_dict(best_fp32_state)

    # Stage 2: Fold BN + Per-Channel INT8 QAT (including cuDNN-accelerated BiGRU QAT!)
    print(f"\n=== Stage 2: BN-Folded INT8 QAT ({args.qat_epochs} epochs) ===", flush=True)
    model.fold_all_bn()
    model.enable_qat(True)
    qat_opt = torch.optim.AdamW(model.parameters(), lr=3e-4, weight_decay=5e-5)
    qat_sched = torch.optim.lr_scheduler.CosineAnnealingLR(qat_opt, T_max=args.qat_epochs, eta_min=1e-5)

    best_qat_score = -1e9
    best_qat_state = copy.deepcopy(model.state_dict())
    for ep in range(1, args.qat_epochs + 1):
        t0 = time.time()
        train_ds.set_epoch(args.fp32_epochs + ep)
        model.train()
        loss_acc = 0.0
        n_steps = 0
        for xb, yb, mb, nb in train_loader:
            xb = xb.to(device, non_blocking=True)
            yb = yb.to(device, non_blocking=True)
            mb = mb.to(device, non_blocking=True)
            nb = nb.to(device, non_blocking=True)
            qat_opt.zero_grad(set_to_none=True)
            logits = model(xb)
            loss, _ = compute_vad_v2_loss(logits, yb, mb, nb)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.5)
            qat_opt.step()
            loss_acc += float(loss.item())
            n_steps += 1
        qat_sched.step()
        val_m, _ = evaluate_val(model, val_data, device, use_quant_int8=False)
        elapsed = time.time() - t0
        rec = {
            "stage": "qat",
            "epoch": ep,
            "lr": round(qat_opt.param_groups[0]["lr"], 6),
            "train_loss": round(loss_acc / max(1, n_steps), 4),
            "sec": round(elapsed, 1),
            **val_m,
        }
        history.append(rec)
        mark = ""
        if val_m["score"] > best_qat_score:
            best_qat_score = val_m["score"]
            best_qat_state = copy.deepcopy(model.state_dict())
            mark = " *BEST-QAT*"
        print(
            f"[QAT  ep {ep:02d}/{args.qat_epochs}] loss={rec['train_loss']:.4f} "
            f"F1={val_m['val_f1']:.2f}% HDynRec={val_m['hdyn_rec']:.2f}% LowRec={val_m['low_snr_rec']:.2f}% "
            f"NegFP@0.44={val_m['neg_fp_at_044']:.3f}% ObsF1={val_m['obs_f1']:.1f}% StopF1={val_m['stop_f1']:.1f}% "
            f"({elapsed:.1f}s){mark}",
            flush=True,
        )

    model.load_state_dict(best_qat_state)
    model.enable_qat(False)
    model.eval()

    # Stage 3: True INT8 Quantized Evaluation & Validation Temperature Calibration
    print("\n=== Stage 3: True INT8 Validation & Temperature Scaling Calibration ===", flush=True)
    # Run exact INT8 NumPy eval on a 200-window stratified subset for fast calibration
    sub_idx = np.linspace(0, val_data["feats"].shape[0] - 1, min(240, val_data["feats"].shape[0])).astype(np.int64)
    val_sub = {k: v[sub_idx] for k, v in val_data.items()}
    int8_pre, int8_logits = evaluate_val(model, val_sub, device, use_quant_int8=True)
    print(f"[INT8 pre-cal ] {json.dumps(int8_pre)}", flush=True)

    temps = fit_temperature_scaling(int8_logits, val_sub["y"], val_sub["mask"])
    print(f"[Calibration  ] Optimal temperatures (vad, obs, stop) = {temps}", flush=True)
    model.apply_temperature_calibration(temps)

    int8_post, _ = evaluate_val(model, val_sub, device, use_quant_int8=True)
    print(f"[INT8 post-cal] {json.dumps(int8_post)}", flush=True)

    # Export `.tgnn v2` + `.pt` + parity golden fixture
    tgnn_bytes = pack_vad_v2_tgnn_bytes(model, model_tag=args.model_tag)
    tgnn_path = out_dir / f"{args.model_tag}.tgnn"
    tgnn_path.write_bytes(tgnn_bytes)
    print(f"[Export] Wrote {tgnn_path} ({len(tgnn_bytes)} bytes / {len(tgnn_bytes)/1024:.2f} KiB)", flush=True)

    torch.save(
        {
            "state_dict": model.state_dict(),
            "temperatures": temps,
            "int8_metrics": int8_post,
        },
        out_dir / f"{args.model_tag}.pt",
    )

    golden_path = out_dir / "nn_parity_vad_v2_golden.bin"
    g_bytes, g_info = generate_vad_v2_parity_golden(model, golden_path)
    print(f"[Export] Wrote {golden_path} ({g_bytes} bytes): {g_info}", flush=True)

    log_out = {
        "model_tag": args.model_tag,
        "file_bytes": len(tgnn_bytes),
        "temperatures": temps,
        "int8_pre_cal": int8_pre,
        "int8_post_cal": int8_post,
        "history": history,
    }
    (out_dir / "train_log_vad_v2.json").write_text(json.dumps(log_out, indent=2), encoding="utf-8")
    print("=== TGRID-VAD 2.0 TRAINING & EXPORT COMPLETED ===", flush=True)


if __name__ == "__main__":
    main()
