"""
Exact vectorized Python/NumPy mirror of `crates/tg-core/src/nn/features_v2.rs`.
48-dim dual-anchor acoustic feature frontend:
  - ch[0..32]: 32-band Log-Mel SNR (60-7800 Hz, dense in 2-7.8 kHz, minus +/-4s P08 noise floor / 35 dB)
  - ch[32..36]: abs total energy (-70..0 dBFS), full-band local SNR, rel global peak ref, 60-350 Hz voicing bar ratio
  - ch[36..42]: 6-dim 5 ms subframe transients (sub_e0/1 SNR, sub_hf0/1 SNR, positive jump slopes)
  - ch[42..48]: positive Mel flux, high/low spectral tilt, ZCR, noise-floor-gated 4 kHz voicing,
                spectral flatness (Wiener entropy), normalized spectral centroid.
Guaranteed max_abs_diff < 1e-5 vs Rust `features_v2.rs`.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional

import numpy as np

from model.features_ref import (
    CANONICAL_SAMPLE_RATE,
    HOP_SAMPLES,
    MAX_SAFE_PCM_AMP,
    N_FFT,
    SUB_HOP_SAMPLES,
    WIN_SAMPLES,
    _round_half_away,
    _sanitize_pcm,
    resample_to_16k,
)

NUM_MEL_BANDS_V2 = 32
FEATURE_DIM_V2 = 48

NOISE_FLOOR_HALF_WIN = 400
NOISE_FLOOR_STEP = 20
NOISE_FLOOR_QUANTILE = 0.08


@dataclass(frozen=True)
class GlobalEnergyProfile:
    noise_floor_db: float
    peak_ref_db: float
    dynamic_range_db: float


def _percentile_sorted_f64(sorted_vals: np.ndarray, p: float) -> float:
    n = sorted_vals.size
    if n == 0:
        return -100.0
    if n == 1:
        return float(sorted_vals[0])
    pos = float(np.clip(p, 0.0, 1.0)) * (n - 1)
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    frac = pos - lo
    return float(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac)


def global_profile_from_e_tot(e_tot: np.ndarray) -> GlobalEnergyProfile:
    finite = e_tot[np.isfinite(e_tot)]
    if finite.size == 0:
        return GlobalEnergyProfile(-100.0, -55.0, 0.0)
    s = np.sort(finite.astype(np.float64))
    noise_floor = float(np.clip(_percentile_sorted_f64(s, 0.10), -100.0, 0.0))
    peak_ref = float(np.clip(_percentile_sorted_f64(s, 0.95), -55.0, 0.0))
    return GlobalEnergyProfile(noise_floor, peak_ref, max(0.0, peak_ref - noise_floor))


def prescan_global_energy_profile(samples: np.ndarray, sample_rate: int) -> GlobalEnergyProfile:
    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    if arr.size == 0 or sample_rate <= 0:
        return GlobalEnergyProfile(-100.0, -55.0, 0.0)

    fs = float(sample_rate)
    decim = max(1, _round_half_away(fs / float(CANONICAL_SAMPLE_RATE)))
    fs_eff = fs / float(decim)
    rc_alpha = 1.0 / (1.0 + 2.0 * math.pi * 60.0 / max(fs_eff, 1000.0))
    preroll_blocks = min(32, max(4, _round_half_away(0.010 * fs_eff)))

    win = max(16, decim * 4, _round_half_away(0.020 * fs))
    hop = max(8, decim * 2, _round_half_away(0.050 * fs))

    san = _sanitize_pcm(arr).astype(np.float64)
    n_samples = san.size

    def _read_aa_scalar(pos: int) -> float:
        if decim == 1:
            return float(san[pos])
        end_b = min(pos + decim, n_samples)
        acc = 0.0
        for k in range(pos, end_b):
            acc += float(san[k])
        return acc / float(max(1, end_b - pos))

    def _eval_window_db_scalar(base: int, end: int) -> float:
        pre_start = max(0, base - preroll_blocks * decim)
        prev_x = _read_aa_scalar(pre_start)
        prev_y = 0.0
        idx = pre_start + decim
        while idx < base and idx < n_samples:
            x_val = _read_aa_scalar(idx)
            prev_y = rc_alpha * (prev_y + x_val - prev_x)
            prev_x = x_val
            idx += decim

        sum_sq = 0.0
        cnt = 0
        pos = base
        while pos < end and pos < n_samples:
            x_val = _read_aa_scalar(pos)
            y_val = rc_alpha * (prev_y + x_val - prev_x)
            prev_x = x_val
            prev_y = y_val
            sum_sq += y_val * y_val
            cnt += 1
            pos += decim
        power = max(0.0, sum_sq / float(cnt)) if cnt > 0 else 0.0
        return 10.0 * math.log10(power + 1e-10)

    if n_samples < win:
        frame_db = np.array([_eval_window_db_scalar(0, n_samples)], dtype=np.float64)
    else:
        n_frames = (n_samples - win) // hop + 1
        frame_db = np.empty((n_frames,), dtype=np.float64)
        pre_span = preroll_blocks * decim
        f_vec_start = 0
        while f_vec_start < n_frames and f_vec_start * hop < pre_span:
            b0 = f_vec_start * hop
            frame_db[f_vec_start] = _eval_window_db_scalar(b0, b0 + win)
            f_vec_start += 1

        if f_vec_start < n_frames:
            bases = np.arange(f_vec_start, n_frames, dtype=np.int64) * hop
            pre_starts = bases - pre_span
            n_win_blocks = (win + decim - 1) // decim

            def _read_aa_vec(pos_arr: np.ndarray) -> np.ndarray:
                if decim == 1:
                    return san[pos_arr]
                acc = np.zeros_like(pos_arr, dtype=np.float64)
                for d in range(decim):
                    p_d = pos_arr + d
                    valid = p_d < n_samples
                    acc += np.where(valid, san[np.minimum(p_d, n_samples - 1)], 0.0)
                counts = np.maximum(1, np.minimum(decim, n_samples - pos_arr)).astype(np.float64)
                return acc / counts

            prev_x = _read_aa_vec(pre_starts)
            prev_y = np.zeros_like(prev_x, dtype=np.float64)
            for step in range(1, preroll_blocks):
                x_cur = _read_aa_vec(pre_starts + step * decim)
                prev_y = rc_alpha * (prev_y + x_cur - prev_x)
                prev_x = x_cur

            sum_sq = np.zeros_like(prev_x, dtype=np.float64)
            for step in range(n_win_blocks):
                x_cur = _read_aa_vec(bases + step * decim)
                y_cur = rc_alpha * (prev_y + x_cur - prev_x)
                prev_x = x_cur
                prev_y = y_cur
                sum_sq += y_cur * y_cur

            power = np.maximum(0.0, sum_sq / float(n_win_blocks)) if n_win_blocks > 0 else np.zeros_like(sum_sq)
            frame_db[f_vec_start:] = 10.0 * np.log10(power + 1e-10)

    finite_db = frame_db[np.isfinite(frame_db)]
    if finite_db.size == 0:
        return GlobalEnergyProfile(-100.0, -55.0, 0.0)
    s = np.sort(finite_db)
    noise_floor = float(np.clip(_percentile_sorted_f64(s, 0.10), -100.0, 0.0))
    peak_ref = float(np.clip(_percentile_sorted_f64(s, 0.95), -55.0, 0.0))
    return GlobalEnergyProfile(noise_floor, peak_ref, max(0.0, peak_ref - noise_floor))


def _hz_to_mel_htk(hz: float) -> float:
    return 2595.0 * math.log10(1.0 + hz / 700.0)


def _mel_to_hz_htk(mel: float) -> float:
    return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)


def _build_mel_matrix_32() -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    half = N_FFT // 2
    df = CANONICAL_SAMPLE_RATE / float(N_FFT)
    k = np.arange(half + 1, dtype=np.float64)
    g_pre = 1.0 + 0.97 * 0.97 - 2.0 * 0.97 * np.cos(2.0 * np.pi * k / float(N_FFT))

    mel_60 = _hz_to_mel_htk(60.0)
    mel_2000 = _hz_to_mel_htk(2000.0)
    mel_7800 = _hz_to_mel_htk(7800.0)

    hz_pts = np.zeros(NUM_MEL_BANDS_V2 + 2, dtype=np.float64)
    for i in range(15):
        mel = mel_60 + (mel_2000 - mel_60) * i / 14.0
        hz_pts[i] = _mel_to_hz_htk(mel)
    for j in range(1, 20):
        mel = mel_2000 + (mel_7800 - mel_2000) * j / 19.0
        hz_pts[14 + j] = _mel_to_hz_htk(mel)

    freqs = k * df
    mat = np.zeros((NUM_MEL_BANDS_V2, half + 1), dtype=np.float64)
    for b in range(NUM_MEL_BANDS_V2):
        f_l, f_c, f_r = hz_pts[b], hz_pts[b + 1], hz_pts[b + 2]
        w = np.zeros(half + 1, dtype=np.float64)
        mask_l = (freqs >= f_l) & (freqs <= f_c)
        mask_r = (freqs > f_c) & (freqs <= f_r)
        w[mask_l] = (freqs[mask_l] - f_l) / max(f_c - f_l, 1e-9)
        w[mask_r] = (f_r - freqs[mask_r]) / max(f_r - f_c, 1e-9)
        w_sum = float(np.sum(w))
        if w_sum > 0.0:
            mat[b] = (w / w_sum) * g_pre
        else:
            k_near = int(np.clip(_round_half_away(f_c / df), 0, half))
            mat[b, k_near] = g_pre[k_near]

    tot_mask = (freqs >= 60.0) & (freqs <= 7800.0)
    vbar_mask = (freqs >= 60.0) & (freqs <= 350.0)
    tot_freqs = freqs[tot_mask]
    return mat, tot_mask, vbar_mask, tot_freqs


_MEL_MAT_32, _TOT_MASK_V2, _VBAR_MASK_V2, _TOT_FREQS_V2 = _build_mel_matrix_32()
_HANN_V2 = (0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(WIN_SAMPLES, dtype=np.float64) / WIN_SAMPLES)).astype(np.float32)
_POWER_NORM_V2 = 1.0 / (N_FFT * float(np.sum(_HANN_V2.astype(np.float64) ** 2)))


def _compute_sliding_p08_2d(vals: np.ndarray) -> np.ndarray:
    """
    Vectorized exact mirror of Rust `compute_sliding_p08_1d` across all columns simultaneously.
    vals: [T, C] float64 -> returns [T, C] float64 (filtering non-finite values with -100.0 fallback).
    """
    arr = np.asarray(vals, dtype=np.float64)
    if arr.ndim != 2:
        raise ValueError(f"_compute_sliding_p08_2d expects 2D array, got shape={arr.shape}")
    t_len, n_ch = arr.shape
    if t_len == 0:
        return np.zeros((0, n_ch), dtype=np.float64)
    if t_len == 1:
        return np.where(np.isfinite(arr), arr, -100.0).astype(np.float64)

    anchors = list(range(0, t_len, NOISE_FLOOR_STEP))
    if anchors[-1] != t_len - 1:
        anchors.append(t_len - 1)
    n_anc = len(anchors)
    anc_vals = np.empty((n_anc, n_ch), dtype=np.float64)

    all_finite = bool(np.all(np.isfinite(arr)))
    for idx_a, t in enumerate(anchors):
        lo = max(0, t - NOISE_FLOOR_HALF_WIN)
        hi = min(t_len - 1, t + NOISE_FLOOR_HALF_WIN)
        seg = arr[lo : hi + 1]
        if all_finite or bool(np.all(np.isfinite(seg))):
            k = int(math.floor((seg.shape[0] - 1) * NOISE_FLOOR_QUANTILE))
            anc_vals[idx_a] = np.partition(seg, k, axis=0)[k]
        else:
            for c in range(n_ch):
                col = seg[:, c]
                fin_c = col[np.isfinite(col)]
                if fin_c.size == 0:
                    anc_vals[idx_a, c] = -100.0
                else:
                    k_c = int(math.floor((fin_c.size - 1) * NOISE_FLOOR_QUANTILE))
                    anc_vals[idx_a, c] = float(np.partition(fin_c, k_c)[k_c])

    # Exact piecewise linear interpolation matching Rust anchor loop
    out = np.empty((t_len, n_ch), dtype=np.float64)
    for i in range(n_anc - 1):
        t0, t1 = anchors[i], anchors[i + 1]
        span = float(t1 - t0)
        if span > 0.0:
            alpha = np.arange(t1 - t0 + 1, dtype=np.float64) / span
            out[t0 : t1 + 1] = anc_vals[i][None, :] * (1.0 - alpha[:, None]) + anc_vals[i + 1][None, :] * alpha[:, None]
        else:
            out[t0] = anc_vals[i]
    return out


def _snr_norm(val_db: np.ndarray, floor_db: np.ndarray) -> np.ndarray:
    return (np.clip(val_db - floor_db, -5.0, 45.0) / 35.0).astype(np.float32)


def extract_features_v2_from_clean_16k(
    x: np.ndarray,
    global_profile: Optional[GlobalEnergyProfile] = None,
) -> np.ndarray:
    x = _sanitize_pcm(x)
    n = x.size
    if n == 0:
        return np.zeros((0, FEATURE_DIM_V2), dtype=np.float32)

    t_len = max(1, (n + SUB_HOP_SAMPLES) // HOP_SAMPLES)

    pad = 320
    x_pad = np.pad(x, (pad, pad + HOP_SAMPLES + WIN_SAMPLES), mode="constant", constant_values=0.0)

    centers = np.arange(t_len, dtype=np.int64) * HOP_SAMPLES + SUB_HOP_SAMPLES + pad
    win_idx = centers[:, None] - (WIN_SAMPLES // 2) + np.arange(WIN_SAMPLES, dtype=np.int64)[None, :]
    frames = x_pad[win_idx]  # [T, 400]

    windowed = frames * _HANN_V2[None, :]
    spec_c = np.fft.rfft(windowed.astype(np.float64), n=N_FFT, axis=1)
    power = (spec_c.real ** 2 + spec_c.imag ** 2) * _POWER_NORM_V2
    power[:, 1:-1] *= 2.0

    tot_power_bins = power[:, _TOT_MASK_V2]  # [T, 248]
    tot_p = np.sum(tot_power_bins, axis=1)
    e_tot = 10.0 * np.log10(tot_p + 1e-10)

    vbar_p = np.sum(power[:, _VBAR_MASK_V2], axis=1)
    vbar_ratio = np.clip(vbar_p / (tot_p + 1e-12), 0.0, 1.0).astype(np.float32)

    geom = np.exp(np.mean(np.log(tot_power_bins + 1e-12), axis=1))
    arith = np.mean(tot_power_bins, axis=1) + 1e-12
    flatness = np.clip(geom / arith, 0.0, 1.0).astype(np.float32)

    freq_num = tot_power_bins @ _TOT_FREQS_V2
    centroid = np.clip((freq_num / (tot_p + 1e-12)) / 7800.0, 0.0, 1.0).astype(np.float32)

    mel_p = power @ _MEL_MAT_32.T  # [T, 32]
    mel_db = 10.0 * np.log10(mel_p + 1e-10)

    # 5 ms subframes
    base0 = np.arange(t_len, dtype=np.int64) * HOP_SAMPLES + pad
    sub0_idx = base0[:, None] + np.arange(SUB_HOP_SAMPLES, dtype=np.int64)[None, :]
    sub1_idx = base0[:, None] + SUB_HOP_SAMPLES + np.arange(SUB_HOP_SAMPLES, dtype=np.int64)[None, :]

    s0 = x_pad[sub0_idx].astype(np.float64)
    s0_prev = x_pad[sub0_idx - 1].astype(np.float64)
    s1 = x_pad[sub1_idx].astype(np.float64)
    s1_prev = x_pad[sub1_idx - 1].astype(np.float64)

    sub_e0 = 10.0 * np.log10(np.mean(s0 * s0, axis=1) + 1e-10)
    sub_e1 = 10.0 * np.log10(np.mean(s1 * s1, axis=1) + 1e-10)
    sub_hf0 = 10.0 * np.log10(np.mean((s0 - s0_prev) ** 2, axis=1) + 1e-10)
    sub_hf1 = 10.0 * np.log10(np.mean((s1 - s1_prev) ** 2, axis=1) + 1e-10)
    sub_e_mean = 0.5 * (sub_e0 + sub_e1)
    sub_hf_mean = 0.5 * (sub_hf0 + sub_hf1)

    # 25 ms ZCR
    sign_change = ((frames[:, :-1] >= 0.0) & (frames[:, 1:] < 0.0)) | ((frames[:, :-1] < 0.0) & (frames[:, 1:] >= 0.0))
    zcr = np.sum(sign_change, axis=1, dtype=np.float64) / float(WIN_SAMPLES - 1)
    zcr_norm = np.clip(zcr / 0.5, 0.0, 1.0).astype(np.float32)

    # Compute all 35 sliding P08 noise floors in a single vectorized call!
    stacked = np.concatenate(
        [mel_db, e_tot[:, None], sub_e_mean[:, None], sub_hf_mean[:, None]],
        axis=1,
    )  # [T, 35]
    floors = _compute_sliding_p08_2d(stacked)
    n_mel = floors[:, 0:32]
    n_tot = floors[:, 32]
    n_sub_e = floors[:, 33]
    n_hf = floors[:, 34]

    if (
        global_profile is not None
        and math.isfinite(float(global_profile.noise_floor_db))
        and math.isfinite(float(global_profile.peak_ref_db))
        and math.isfinite(float(global_profile.dynamic_range_db))
    ):
        prof = global_profile
    else:
        prof = global_profile_from_e_tot(e_tot)
    global_peak_ref = float(np.clip(prof.peak_ref_db, -55.0, 0.0))

    # Noise-floor-gated 4 kHz autocorrelation voicing (FFT vectorized)
    n_p = 120
    decim = 4
    active_v = (e_tot > n_tot + 3.0) & (e_tot > -68.0)
    voicing = np.zeros((t_len,), dtype=np.float32)
    if np.any(active_v):
        act_centers = centers[active_v]
        v_win_idx = act_centers[:, None] - (n_p * decim) // 2 + np.arange(n_p * decim, dtype=np.int64)[None, :]
        ua = np.mean(x_pad[v_win_idx].astype(np.float64).reshape(act_centers.size, n_p, decim), axis=2)
        spec_u = np.fft.rfft(ua, n=256, axis=1)
        acf = np.fft.irfft(spec_u * np.conj(spec_u), n=256, axis=1)[:, 8:55]
        sq = ua * ua
        cs = np.concatenate([np.zeros((ua.shape[0], 1), dtype=np.float64), np.cumsum(sq, axis=1)], axis=1)
        taus = np.arange(8, 55, dtype=np.int64)
        e1 = cs[:, n_p - taus]
        e2 = cs[:, n_p : n_p + 1] - cs[:, taus]
        r_max = np.max(acf / np.sqrt(e1 * e2 + 1e-12), axis=1)
        voicing[active_v] = np.clip((r_max - 0.35) / 0.40, 0.0, 1.0).astype(np.float32)

    feats = np.zeros((t_len, FEATURE_DIM_V2), dtype=np.float32)
    feats[:, 0:32] = _snr_norm(mel_db, n_mel)
    feats[:, 32] = ((np.clip(e_tot, -70.0, 0.0) + 70.0) / 70.0).astype(np.float32)
    feats[:, 33] = _snr_norm(e_tot, n_tot)
    feats[:, 34] = ((np.clip(e_tot - global_peak_ref, -55.0, 5.0) + 25.0) / 30.0).astype(np.float32)
    feats[:, 35] = vbar_ratio

    feats[:, 36] = _snr_norm(sub_e0, n_sub_e)
    feats[:, 37] = _snr_norm(sub_e1, n_sub_e)
    feats[:, 38] = _snr_norm(sub_hf0, n_hf)
    feats[:, 39] = _snr_norm(sub_hf1, n_hf)
    if t_len > 1:
        feats[1:, 40] = (np.clip(sub_e0[1:] - sub_e1[:-1], 0.0, 30.0) / 30.0).astype(np.float32)
    feats[:, 41] = (np.clip(sub_e1 - sub_e0, 0.0, 30.0) / 30.0).astype(np.float32)

    if t_len > 1:
        diff = np.maximum(0.0, feats[1:, 0:32] - feats[:-1, 0:32])
        feats[1:, 42] = np.clip(np.sqrt(np.sum(diff * diff, axis=1)) / 3.0, 0.0, 1.0)

    hi_mean = np.mean(mel_db[:, 20:32], axis=1)
    lo_mean = np.mean(mel_db[:, 0:8], axis=1)
    feats[:, 43] = np.clip((hi_mean - lo_mean) / 30.0, -1.0, 1.0).astype(np.float32)
    feats[:, 44] = zcr_norm
    feats[:, 45] = voicing
    feats[:, 46] = flatness
    feats[:, 47] = centroid
    return feats


def extract_features_v2(
    samples: np.ndarray,
    sample_rate: int,
    global_profile: Optional[GlobalEnergyProfile] = None,
) -> np.ndarray:
    x16 = resample_to_16k(samples, sample_rate)
    return extract_features_v2_from_clean_16k(x16, global_profile=global_profile)
