"""
Anti-timbre-bias & fieldwork acoustic augmentation suite for `TGrid-Seg 2.0`:
  1. Speed perturbation (0.80 - 1.25x) with exact timestamp scaling
  2. Vocal Tract Length Perturbation (VTLP, alpha in [0.85, 1.15]) via STFT frequency warping
     (shifts speaker formants & timbre without shifting a single phone/syllable boundary!)
  3. Random 3-band parametric EQ (±8 dB low-shelf + mid-peaking + high-shelf biquads)
  4. Real/Room RIR convolution (direct-path arrival d0 aligned to t=0 so boundaries never drift)
  5. Real non-human ESC-50 / instrumental GTZAN noise mixing (5 - 28 dB SNR) + mains hum + random gain scaling
"""
from __future__ import annotations

import math
from typing import List, Optional, Sequence, Tuple

import numpy as np
from scipy.signal import butter, fftconvolve, istft, resample_poly, sosfiltfilt, stft


def _sanitize_pcm(x: np.ndarray, limit: float = 0.99) -> np.ndarray:
    """Ensure finite float32 samples clamped strictly within [-limit, limit]."""
    arr = np.asarray(x, dtype=np.float64)
    if not np.all(np.isfinite(arr)):
        arr = np.nan_to_num(arr, nan=0.0, posinf=limit, neginf=-limit)
    return np.clip(arr, -limit, limit).astype(np.float32)


def find_rir_direct_path_index(rir: np.ndarray, rel_thresh: float = 0.25) -> int:
    """
    Detect direct-path arrival index `d0` as the first impulse exceeding `rel_thresh` (0.25x)
    of peak magnitude (stepping to its immediate local monotonic crest), rather than global
    `argmax` which can be hijacked by strong early wall reflections.
    """
    r = np.nan_to_num(np.asarray(rir, dtype=np.float64).reshape(-1), nan=0.0, posinf=0.0, neginf=0.0)
    if r.size == 0:
        return 0
    abs_r = np.abs(r)
    peak_mag = float(np.max(abs_r))
    if peak_mag <= 1e-12:
        return 0
    thresh = rel_thresh * peak_mag
    above = np.flatnonzero(abs_r > thresh)
    if above.size == 0:
        above = np.flatnonzero(abs_r >= thresh)
    if above.size == 0:
        return int(np.argmax(abs_r))
    d0 = int(above[0])
    # Walk up immediate monotonic mainlobe (max 8 samples = 0.5 ms) without crossing any dip
    max_step = min(r.size - 1, d0 + 8)
    while d0 < max_step and abs_r[d0 + 1] > abs_r[d0]:
        d0 += 1
    return d0


def apply_vtlp_waveform(
    pcm_16k: np.ndarray,
    alpha: float,
    sr: int = 16000,
    f_hi: float = 4800.0,
) -> np.ndarray:
    """
    Zero-ringing, phase-preserving waveform VTLP (Vocal Tract Length Perturbation) via
    cepstral formant-envelope warping.
    Instead of pasting unwarped phase onto warped fine-structure magnitudes (which causes
    ~5.3 ms pre-burst ringing on stops), extracts the smooth vocal-tract log-envelope
    (liftered to quefrency <= 16 samples = 1.0 ms), warps ONLY the formant envelope using
    piecewise-linear VTLP, and applies the smooth zero-phase gain ratio `exp(env_w - env)`
    to `Zxx`. Preserves exact signal length, impulse phase, and sub-millisecond burst onsets!
    """
    clean_in = _sanitize_pcm(pcm_16k)
    if abs(alpha - 1.0) < 0.015 or len(clean_in) < 256:
        return clean_in

    n_orig = len(clean_in)
    nperseg = 256
    noverlap = 192
    freqs, _, Zxx = stft(clean_in.astype(np.float64), fs=sr, nperseg=nperseg, noverlap=noverlap)
    nyq = 0.5 * sr
    n_bins = len(freqs)  # 129

    f_pivot_out = min(alpha * f_hi, nyq * 0.92)
    f_in = np.empty_like(freqs)
    low_mask = freqs <= f_pivot_out
    f_in[low_mask] = freqs[low_mask] / max(alpha, 0.5)
    hi_mask = ~low_mask
    denom = max(nyq - f_pivot_out, 1.0)
    f_in[hi_mask] = f_hi + (freqs[hi_mask] - f_pivot_out) * (nyq - f_hi) / denom

    src_bins = np.clip(f_in / (nyq / (n_bins - 1)), 0.0, n_bins - 1.0001)
    b0 = np.floor(src_bins).astype(np.int64)
    b1 = np.minimum(b0 + 1, n_bins - 1)
    frac = (src_bins - b0)[:, None]

    # Smooth vocal-tract log-envelope via real cepstrum liftering (q <= 16 -> 1.0 ms support)
    log_mag = np.log(np.abs(Zxx) + 1e-5)
    ceps = np.fft.irfft(log_mag, n=nperseg, axis=0)
    q_cut = 16
    lifter = np.zeros((nperseg,), dtype=np.float64)
    lifter[0] = 1.0
    # Raised-cosine taper on quefrencies [1..q_cut] to avoid Gibbs ringing
    q_idx = np.arange(1, q_cut + 1, dtype=np.float64)
    taper = 0.5 * (1.0 + np.cos(math.pi * q_idx / (q_cut + 1)))
    lifter[1 : q_cut + 1] = taper
    lifter[nperseg - q_cut : nperseg] = taper[::-1]
    env_log = np.fft.rfft(ceps * lifter[:, None], n=nperseg, axis=0).real

    env_warped = (1.0 - frac) * env_log[b0, :] + frac * env_log[b1, :]
    gain = np.exp(np.clip(env_warped - env_log, -1.6, 1.6))
    Z_new = Zxx * gain

    _, y = istft(Z_new, fs=sr, nperseg=nperseg, noverlap=noverlap)
    if len(y) >= n_orig:
        y = y[:n_orig]
    else:
        y = np.pad(y, (0, n_orig - len(y)))
    return _sanitize_pcm(y)


def _biquad_low_shelf(fc: float, gain_db: float, sr: float = 16000.0, slope: float = 0.7) -> np.ndarray:
    A = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * fc / sr
    cos_w = math.cos(w0)
    sin_w = math.sin(w0)
    alpha = sin_w / 2.0 * math.sqrt((A + 1.0 / A) * (1.0 / slope - 1.0) + 2.0)
    sA = 2.0 * math.sqrt(A) * alpha
    b0 = A * ((A + 1.0) - (A - 1.0) * cos_w + sA)
    b1 = 2.0 * A * ((A - 1.0) - (A + 1.0) * cos_w)
    b2 = A * ((A + 1.0) - (A - 1.0) * cos_w - sA)
    a0 = (A + 1.0) + (A - 1.0) * cos_w + sA
    a1 = -2.0 * ((A - 1.0) + (A + 1.0) * cos_w)
    a2 = (A + 1.0) + (A - 1.0) * cos_w - sA
    return np.array([b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0], dtype=np.float64)


def _biquad_high_shelf(fc: float, gain_db: float, sr: float = 16000.0, slope: float = 0.7) -> np.ndarray:
    A = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * fc / sr
    cos_w = math.cos(w0)
    sin_w = math.sin(w0)
    alpha = sin_w / 2.0 * math.sqrt((A + 1.0 / A) * (1.0 / slope - 1.0) + 2.0)
    sA = 2.0 * math.sqrt(A) * alpha
    b0 = A * ((A + 1.0) + (A - 1.0) * cos_w + sA)
    b1 = -2.0 * A * ((A - 1.0) + (A + 1.0) * cos_w)
    b2 = A * ((A + 1.0) + (A - 1.0) * cos_w - sA)
    a0 = (A + 1.0) - (A - 1.0) * cos_w + sA
    a1 = 2.0 * ((A - 1.0) - (A + 1.0) * cos_w)
    a2 = (A + 1.0) - (A - 1.0) * cos_w - sA
    return np.array([b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0], dtype=np.float64)


def _biquad_peaking(fc: float, gain_db: float, q: float = 1.2, sr: float = 16000.0) -> np.ndarray:
    A = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * fc / sr
    cos_w = math.cos(w0)
    sin_w = math.sin(w0)
    alpha = sin_w / (2.0 * max(q, 0.2))
    b0 = 1.0 + alpha * A
    b1 = -2.0 * cos_w
    b2 = 1.0 - alpha * A
    a0 = 1.0 + alpha / A
    a1 = -2.0 * cos_w
    a2 = 1.0 - alpha / A
    return np.array([b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0], dtype=np.float64)


def apply_random_3band_eq(
    pcm_16k: np.ndarray,
    rng: np.random.Generator,
    max_gain_db: float = 8.0,
) -> np.ndarray:
    """Apply zero-phase (`sosfiltfilt`) random 3-band parametric EQ (±max_gain_db) with 0.0 ms group delay."""
    clean_in = _sanitize_pcm(pcm_16k)
    if len(clean_in) < 128:
        return clean_in
    f_low = float(rng.uniform(120.0, 360.0))
    g_low = float(rng.uniform(-max_gain_db, max_gain_db))
    f_mid = float(rng.uniform(700.0, 2900.0))
    g_mid = float(rng.uniform(-max_gain_db, max_gain_db))
    q_mid = float(rng.uniform(0.7, 2.4))
    f_hi = float(rng.uniform(3400.0, 6400.0))
    g_hi = float(rng.uniform(-max_gain_db, max_gain_db))

    # Half dB per pass because forward+backward `sosfiltfilt` squares magnitude response (2x dB)
    sos = np.vstack(
        [
            _biquad_low_shelf(f_low, 0.5 * g_low, 16000.0),
            _biquad_peaking(f_mid, 0.5 * g_mid, q_mid, 16000.0),
            _biquad_high_shelf(f_hi, 0.5 * g_hi, 16000.0),
        ]
    )
    xf = clean_in.astype(np.float64)
    y = sosfiltfilt(sos, xf)
    y = np.nan_to_num(y, nan=0.0, posinf=0.0, neginf=0.0)
    rms_in = math.sqrt(float(np.mean(xf ** 2)) + 1e-12)
    rms_out = math.sqrt(float(np.mean(y ** 2)) + 1e-12)
    if rms_out > 1e-9:
        y = y * (rms_in / rms_out)
    return _sanitize_pcm(y)


def apply_speed_perturb(
    pcm_16k: np.ndarray,
    phone_segs: Sequence[Tuple[float, float, str]],
    syl_segs: Optional[Sequence[Tuple[float, float]]],
    speed: float,
) -> Tuple[np.ndarray, List[Tuple[float, float, str]], Optional[List[Tuple[float, float]]]]:
    """
    Time-scale waveform by `speed` (0.80..1.25x) via rational polyphase resampling and scale
    all boundary timestamps by `1 / speed`.
    """
    clean_in = _sanitize_pcm(pcm_16k)
    if abs(speed - 1.0) < 0.02 or len(clean_in) < 320:
        return (
            clean_in,
            list(phone_segs),
            list(syl_segs) if syl_segs is not None else None,
        )
    down = 40
    up = max(25, min(60, int(round(down / speed))))
    actual_speed = down / float(up)
    y = resample_poly(clean_in.astype(np.float64), up, down)
    y = _sanitize_pcm(y)
    inv_s = 1.0 / actual_speed
    new_phones = [(s * inv_s, e * inv_s, lbl) for s, e, lbl in phone_segs]
    new_syls = [(s * inv_s, e * inv_s) for s, e in syl_segs] if syl_segs is not None else None
    return y, new_phones, new_syls


def generate_synthetic_rir_bank(n_rirs: int = 260, sr: int = 16000, seed: int = 2026) -> List[np.ndarray]:
    """Generate 260 realistic fieldwork room RIRs (RT60 0.10 - 0.45 s, DRR 6 - 18 dB) without cathedral closure smear."""
    rng = np.random.default_rng(seed)
    rirs: List[np.ndarray] = []
    for _ in range(n_rirs):
        rt60 = float(rng.uniform(0.10, 0.45))
        n_samp = int(min(sr * 0.50, max(sr * 0.10, sr * rt60 * 0.9)))
        t = np.arange(n_samp, dtype=np.float64) / sr
        tau = rt60 / 6.907755
        noise = rng.standard_normal(n_samp)
        b_lp = float(rng.uniform(0.35, 0.75))
        for k in range(1, n_samp):
            noise[k] = b_lp * noise[k] + (1.0 - b_lp) * noise[k - 1]
        env = np.exp(-t / tau)
        drr_db = float(rng.uniform(6.0, 18.0))
        tail_scale = 10.0 ** (-drr_db / 20.0)
        h = noise * env * tail_scale
        h[0] = 1.0
        n_early = int(rng.integers(3, 9))
        for _ in range(n_early):
            idx = int(rng.integers(int(0.003 * sr), min(n_samp - 1, int(0.032 * sr))))
            h[idx] += float(rng.uniform(-0.35, 0.35)) * math.exp(-idx / (sr * tau))
        norm = math.sqrt(float(np.sum(h * h)) + 1e-12)
        rirs.append((h / norm).astype(np.float32))
    return rirs


def apply_rir_zero_delay(pcm_16k: np.ndarray, rir: np.ndarray) -> np.ndarray:
    """Convolve with direct-path-aligned (`d0`) RIR, preserving signal length & RMS energy."""
    clean_in = _sanitize_pcm(pcm_16k)
    r_clean = np.nan_to_num(np.asarray(rir, dtype=np.float64).reshape(-1), nan=0.0, posinf=0.0, neginf=0.0)
    if len(clean_in) < 8 or len(r_clean) < 2:
        return clean_in
    d0 = find_rir_direct_path_index(r_clean, rel_thresh=0.25)
    h = r_clean[d0:]
    h_norm = math.sqrt(float(np.sum(h * h)) + 1e-12)
    if h_norm <= 1e-10:
        return clean_in
    h = h / h_norm
    xf = clean_in.astype(np.float64)
    y = fftconvolve(xf, h, mode="full")[: len(clean_in)]
    y = np.nan_to_num(y, nan=0.0, posinf=0.0, neginf=0.0)
    rms_in = math.sqrt(float(np.mean(xf ** 2)) + 1e-12)
    rms_out = math.sqrt(float(np.mean(y ** 2)) + 1e-12)
    if rms_out > 1e-9:
        y = y * (rms_in / rms_out)
    return _sanitize_pcm(y)


def mix_background_noise(
    pcm_16k: np.ndarray,
    noise_clip: np.ndarray,
    snr_db: float,
    rng: np.random.Generator,
) -> np.ndarray:
    """Mix a random slice/tile of `noise_clip` into `pcm_16k` at target `snr_db`."""
    clean_in = _sanitize_pcm(pcm_16k)
    n = len(clean_in)
    nc = np.nan_to_num(np.asarray(noise_clip, dtype=np.float64).reshape(-1), nan=0.0, posinf=0.0, neginf=0.0)
    if n < 128 or len(nc) < 64:
        return clean_in
    if len(nc) >= n:
        start = int(rng.integers(0, len(nc) - n + 1))
        seg = nc[start : start + n]
    else:
        reps = (n // len(nc)) + 2
        tiled = np.tile(nc, reps)
        start = int(rng.integers(0, len(nc)))
        seg = tiled[start : start + n]

    xf = clean_in.astype(np.float64)
    rms_s = math.sqrt(float(np.mean(xf ** 2)) + 1e-12)
    rms_n = math.sqrt(float(np.mean(seg ** 2)) + 1e-12)
    if rms_s < 1e-5 or rms_n < 1e-7:
        return clean_in
    scale = (rms_s / rms_n) * (10.0 ** (-snr_db / 20.0))
    return _sanitize_pcm(xf + seg * scale)


def _apply_zero_phase_band_degrade(pcm_16k: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Zero-phase off-axis HF roll-off or 8 kHz narrowband telephone/tape degradation (0.0 ms drift)."""
    clean_in = _sanitize_pcm(pcm_16k)
    if len(clean_in) < 48:
        return clean_in
    xf = clean_in.astype(np.float64)
    if rng.random() < 0.40:
        sos = butter(4, 3600.0, btype="lowpass", fs=16000.0, output="sos")
        return _sanitize_pcm(sosfiltfilt(sos, xf))
    cutoff = float(rng.uniform(2600.0, 4400.0))
    sos = butter(2, cutoff, btype="lowpass", fs=16000.0, output="sos")
    lp = sosfiltfilt(sos, xf)
    mix = float(rng.uniform(0.50, 0.85))
    return _sanitize_pcm(mix * lp + (1.0 - mix) * xf)


def augment_seg_v2_utterance(
    pcm_16k: np.ndarray,
    phone_segs: Sequence[Tuple[float, float, str]],
    syl_segs: Optional[Sequence[Tuple[float, float]]],
    rng: np.random.Generator,
    rir_bank: Optional[Sequence[np.ndarray]] = None,
    noise_bank: Optional[Sequence[np.ndarray]] = None,
    strong: bool = True,
) -> Tuple[np.ndarray, List[Tuple[float, float, str]], Optional[List[Tuple[float, float]]]]:
    """
    Boundary-preserving anti-timbre-bias + fieldwork acoustic augmentation pipeline:
      - Polyphase speed perturbation (exact 0.000 ms timestamp scaling)
      - Breath / paper-rustle hard-negative prepend (exact shift propagation)
      - Cepstral zero-ringing VTLP (preserves stop burst onsets & phase)
      - Zero-phase 3-band parametric EQ & zero-phase 8 kHz narrowband / HF roll-off
      - Direct-path d0 zero-delay realistic fieldwork RIR (RT60 0.10–0.45 s, DRR 6–18 dB)
      - Creaky voice / weak breathy-whisper modulation & close-mic plosive pops
      - Real ESC-50 / GTZAN noise mixing + 50/60 Hz mains hum + random level scaling
    Strictly guarantees finite output clamped within [-0.99, 0.99].
    """
    from dataset.augment_field import (
        apply_creaky_modulation,
        apply_whisper_breathy,
        synth_breath,
        synth_mic_pop,
        synth_paper_rustle,
    )

    x = _sanitize_pcm(pcm_16k)
    p_segs = list(phone_segs)
    s_segs = list(syl_segs) if syl_segs is not None else None

    if strong and rng.random() < 0.65:
        speed = float(rng.uniform(0.80, 1.25))
        x, p_segs, s_segs = apply_speed_perturb(x, p_segs, s_segs, speed)

    # Fieldwork hard-negative prepend (inhalation breath / page rustle before speech onset)
    if strong and len(x) >= 1600 and rng.random() < 0.20:
        neg_dur = float(rng.uniform(0.10, 0.30))
        gap_dur = float(rng.uniform(0.02, 0.10))
        sig_rms = math.sqrt(float(np.mean(x.astype(np.float64) ** 2)) + 1e-8)
        neg_amp = sig_rms * float(rng.uniform(0.15, 0.55))
        neg = synth_breath(rng, neg_dur, neg_amp) if rng.random() < 0.55 else synth_paper_rustle(rng, neg_dur, neg_amp)
        gap = np.zeros(int(round(gap_dur * 16000.0)), dtype=np.float32)
        shift = (len(neg) + len(gap)) / 16000.0
        x = _sanitize_pcm(np.concatenate([neg, gap, x]))
        p_segs = [(0.0, shift, "sil")] + [(s + shift, e + shift, lbl) for s, e, lbl in p_segs]
        if s_segs is not None:
            s_segs = [(s + shift, e + shift) for s, e in s_segs]

    if strong and rng.random() < 0.70:
        alpha = float(rng.uniform(0.85, 1.15))
        x = apply_vtlp_waveform(x, alpha=alpha, sr=16000)

    if rng.random() < (0.75 if strong else 0.40):
        x = apply_random_3band_eq(x, rng, max_gain_db=8.0 if strong else 4.5)

    if strong and rng.random() < 0.20:
        x = _apply_zero_phase_band_degrade(x, rng)

    if strong and rir_bank and rng.random() < 0.40:
        rir = rir_bank[int(rng.integers(0, len(rir_bank)))]
        x = apply_rir_zero_delay(x, rir)

    if strong and rng.random() < 0.15:
        x = apply_creaky_modulation(x, rng)

    is_whisper = strong and (rng.random() < 0.12)
    if is_whisper:
        x = apply_whisper_breathy(x, rng)

    if strong and (not is_whisper) and len(x) > 1600 and rng.random() < 0.15:
        sig_rms = math.sqrt(float(np.mean(x.astype(np.float64) ** 2)) + 1e-8)
        pop = synth_mic_pop(rng, dur_sec=float(rng.uniform(0.03, 0.07)), amp=sig_rms * float(rng.uniform(0.6, 2.0)))
        pos = int(rng.integers(0, max(1, len(x) - len(pop))))
        x = x.copy()
        x[pos : pos + len(pop)] += pop
        x = _sanitize_pcm(x)

    if strong and noise_bank and rng.random() < 0.45:
        nc = noise_bank[int(rng.integers(0, len(noise_bank)))]
        snr = float(rng.uniform(10.0, 26.0) if is_whisper else rng.uniform(6.0, 26.0))
        x = mix_background_noise(x, nc, snr, rng)

    if strong and rng.random() < 0.15:
        t = np.arange(len(x), dtype=np.float64) / 16000.0
        f_hum = 50.0 if rng.random() < 0.6 else 60.0
        rms = math.sqrt(float(np.mean(x.astype(np.float64) ** 2)) + 1e-12)
        hum_amp = rms * float(rng.uniform(0.03, 0.14))
        hum = np.sin(2.0 * math.pi * f_hum * t) + 0.35 * np.sin(4.0 * math.pi * f_hum * t)
        x = _sanitize_pcm(x.astype(np.float64) + hum * hum_amp)

    peak = float(np.max(np.abs(x))) if x.size > 0 else 0.0
    if peak > 1e-7 and not is_whisper:
        target_peak = 10.0 ** (float(rng.uniform(-24.0, -2.0)) / 20.0)
        x = _sanitize_pcm(x.astype(np.float64) * (target_peak / peak))
    else:
        x = _sanitize_pcm(x)

    return x, p_segs, s_segs
