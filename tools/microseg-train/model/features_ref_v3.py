"""
Exact vectorized Python/NumPy mirror of `crates/tg-core/src/nn/features_v3.rs` (frozen contract #15 & #25).
64-dim @ 100 Hz acoustic feature frontend (`FEATURE_DIM_V3 = 64`):
  - 20 ms periodic Hann STFT (`WIN_SAMPLES_V3 = 320`, `HOP = 160`, `N_FFT = 512`, `f32` FFT parity)
  - Capped sliding ±4s P08 noise floor (`n_tot[t] = min(n_tot_raw[t], global_profile.noise_floor_db + 6.0)`)
  - ch[0..22] : 22 HTK-Mel SNR bands in [60, 2500] Hz (resolves F1/F2 & nasal antiformants)
  - ch[22..40]: 18 HTK-Mel SNR bands in (2500, 7800] Hz (sibilants / stop bursts)
  - ch[40..44]: 4 speech-gated local CMN bands ([60..400), [400..1200), [1200..3000), [3000..7800] Hz)
  - ch[44..48]: abs total energy, full-band local SNR, rel global peak ref, 60-350 Hz voicing-bar ratio
  - ch[48..54]: 5 ms subframes (sub_e0/1, sub_hf0/1 SNR + SIGNED tanh cross-frame & intra-frame jumps)
  - ch[54..57]: zero-bias central-diff positive Mel flux, negative Mel flux, raw high/low spectral tilt
  - ch[57..64]: 4 kHz boxcar-decimated YIN CMND (`n_p=128, W=60, tau=7..=67`) log-F0, central-diff Δlog-F0,
                voicing confidence, HNR proxy, 20 ms ZCR, Wiener spectral flatness, spectral centroid.
Guaranteed `max_abs_diff < 1e-5` vs Rust `features_v3.rs`.
"""
from __future__ import annotations

import math
from pathlib import Path
from typing import Optional, Union

import numpy as np

from model.features_ref import (
    CANONICAL_SAMPLE_RATE,
    HOP_SAMPLES,
    N_FFT,
    SUB_HOP_SAMPLES,
    _round_half_away,
    _sanitize_pcm,
    resample_to_16k,
)
from model.features_ref_v2 import (
    GlobalEnergyProfile,
    _compute_sliding_p08_2d,
    _hz_to_mel_htk,
    _mel_to_hz_htk,
    _snr_norm,
    global_profile_from_e_tot,
    prescan_global_energy_profile,
)

WIN_SAMPLES_V3 = 320
NUM_MEL_BANDS_V3 = 40
FEATURE_DIM_V3 = 64

CMN_HALF_WIN = 400
YIN_DECIM = 4
YIN_NP = 128          # 32 ms @ 4 kHz = 512 raw samples centered at t*160 + 80 (#25)
YIN_W = 60            # Integration window (j in 0..60, j+tau <= 126 < 128)
YIN_TAU_MIN = 7       # ~571 Hz
YIN_TAU_MAX = 67      # ~59.7 Hz


def _build_mel_matrix_40() -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, list[np.ndarray]]:
    half = N_FFT // 2
    df = CANONICAL_SAMPLE_RATE / float(N_FFT)
    k = np.arange(half + 1, dtype=np.float64)
    g_pre = 1.0 + 0.97 * 0.97 - 2.0 * 0.97 * np.cos(2.0 * np.pi * k / float(N_FFT))

    mel_60 = _hz_to_mel_htk(60.0)
    mel_2500 = _hz_to_mel_htk(2500.0)
    mel_7800 = _hz_to_mel_htk(7800.0)

    hz_pts = np.zeros(NUM_MEL_BANDS_V3 + 2, dtype=np.float64)
    # 23 pts in [60, 2500] Hz -> bands 0..22 have centers hz_pts[1..22] <= 2500 Hz
    for i in range(23):
        mel = mel_60 + (mel_2500 - mel_60) * i / 22.0
        hz_pts[i] = _mel_to_hz_htk(mel)
    # 19 pts in (2500, 7800] Hz -> bands 22..40 have centers hz_pts[23..40] in (2500, 7800) Hz
    for j in range(1, 20):
        mel = mel_2500 + (mel_7800 - mel_2500) * j / 19.0
        hz_pts[22 + j] = _mel_to_hz_htk(mel)

    freqs = k * df
    mat = np.zeros((NUM_MEL_BANDS_V3, half + 1), dtype=np.float64)
    for b in range(NUM_MEL_BANDS_V3):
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

    mel_centers = hz_pts[1 : NUM_MEL_BANDS_V3 + 1]
    cmn_groups = [
        np.where((mel_centers >= 60.0) & (mel_centers < 400.0))[0],
        np.where((mel_centers >= 400.0) & (mel_centers < 1200.0))[0],
        np.where((mel_centers >= 1200.0) & (mel_centers < 3000.0))[0],
        np.where((mel_centers >= 3000.0) & (mel_centers <= 7800.0))[0],
    ]
    tot_mask = (freqs >= 60.0) & (freqs <= 7800.0)
    vbar_mask = (freqs >= 60.0) & (freqs <= 350.0)
    tot_freqs = freqs[tot_mask]
    return mat, tot_mask, vbar_mask, tot_freqs, cmn_groups


_MEL_MAT_40, _TOT_MASK_V3, _VBAR_MASK_V3, _TOT_FREQS_V3, _CMN_GROUPS_V3 = _build_mel_matrix_40()
_HANN_V3_F64 = 0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(WIN_SAMPLES_V3, dtype=np.float64) / float(WIN_SAMPLES_V3))
_HANN_V3 = _HANN_V3_F64.astype(np.float32)
_POWER_NORM_V3 = 1.0 / (N_FFT * float(np.sum(_HANN_V3_F64 ** 2)))


def _compute_yin_cmnd_batch(u: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """
    Exact vectorized YIN CMND over `[M, 128]` 4 kHz decimated frames (`W=60`, `tau in 7..=67`).
    Returns `(d_min [M], tau_star [M])` in float64.
    """
    m = u.shape[0]
    if m == 0:
        return np.zeros((0,), dtype=np.float64), np.full((0,), float(YIN_TAU_MIN), dtype=np.float64)

    # Direct vectorized slice for tau=1..=67 (67 * 60 = 4020 ops/frame -> exact IEEE sum order match!)
    d_raw = np.empty((m, YIN_TAU_MAX + 1), dtype=np.float64)
    d_raw[:, 0] = 0.0
    u_base = u[:, :YIN_W]
    for tau in range(1, YIN_TAU_MAX + 1):
        diff = u_base - u[:, tau : tau + YIN_W]
        d_raw[:, tau] = np.sum(diff * diff, axis=1)

    # Cumulative mean normalized difference d'(tau)
    cmnd = np.ones((m, YIN_TAU_MAX + 1), dtype=np.float64)
    cum = np.cumsum(d_raw[:, 1:], axis=1)  # [M, 67] for tau=1..67
    taus_1 = np.arange(1, YIN_TAU_MAX + 1, dtype=np.float64)[None, :]
    cmnd[:, 1:] = np.where(cum > 1e-12, d_raw[:, 1:] * taus_1 / np.where(cum > 1e-12, cum, 1.0), 1.0)

    # Classic YIN Step 4 (de Cheveigne & Kawahara 2002): pick first dip below 0.15
    # and walk to its local minimum (prevents octave-halving onto 2*tau); fallback to argmin.
    # Exact bit-equivalent to Rust features_v3.rs:527-550.
    sub = cmnd[:, YIN_TAU_MIN : YIN_TAU_MAX + 1]  # [M, 61]
    sub_next = np.concatenate([sub[:, 1:], np.full((m, 1), np.inf, dtype=np.float64)], axis=1)
    is_dip = (sub < 0.15) & (sub_next >= sub)
    has_dip = np.any(is_dip, axis=1)
    rel_best = np.where(has_dip, np.argmax(is_dip, axis=1), np.argmin(sub, axis=1))
    tau_best = rel_best + YIN_TAU_MIN
    row_idx = np.arange(m, dtype=np.int64)
    d_min = cmnd[row_idx, tau_best]

    # Parabolic interpolation for interior minima (7 < tau_best < 67), matching Rust features_v3.rs:534-545
    interior = (tau_best > YIN_TAU_MIN) & (tau_best < YIN_TAU_MAX)
    tau_prev = np.maximum(tau_best - 1, YIN_TAU_MIN)
    tau_next = np.minimum(tau_best + 1, YIN_TAU_MAX)
    s0 = cmnd[row_idx, tau_prev]
    s1 = d_min
    s2 = cmnd[row_idx, tau_next]
    denom = s0 - 2.0 * s1 + s2
    safe_denom = np.where(denom > 1e-12, denom, 1.0)
    shift = np.where(interior & (denom > 1e-12), np.clip(0.5 * (s0 - s2) / safe_denom, -0.5, 0.5), 0.0)
    tau_star = np.clip(tau_best.astype(np.float64) + shift, float(YIN_TAU_MIN), float(YIN_TAU_MAX))
    return d_min, tau_star


def extract_features_v3_from_clean_16k(
    x: np.ndarray,
    global_profile: Optional[GlobalEnergyProfile] = None,
) -> np.ndarray:
    """Extract `[T, 64]` float32 `features_v3` from sanitized 16 kHz mono PCM."""
    x = _sanitize_pcm(x)
    n = x.size
    if n == 0:
        return np.zeros((0, FEATURE_DIM_V3), dtype=np.float32)

    t_len = max(1, (n + SUB_HOP_SAMPLES) // HOP_SAMPLES)

    # Pad safely for both 20 ms STFT (center ±160) and 32 ms YIN (center ±256)
    pad = 320
    x_pad = np.pad(x, (pad, pad + HOP_SAMPLES + 512), mode="constant", constant_values=0.0)

    # 20 ms Hann STFT (win=320, hop=160, N_FFT=512), matching Rust Pow2RealFftF32
    centers = np.arange(t_len, dtype=np.int64) * HOP_SAMPLES + SUB_HOP_SAMPLES + pad
    win_idx = centers[:, None] - (WIN_SAMPLES_V3 // 2) + np.arange(WIN_SAMPLES_V3, dtype=np.int64)[None, :]
    frames = x_pad[win_idx]  # [T, 320] float32

    windowed = (frames * _HANN_V3[None, :]).astype(np.float32)
    spec_c = np.fft.rfft(windowed.astype(np.float64), n=N_FFT, axis=1)
    re = spec_c.real.astype(np.float32).astype(np.float64)
    im = spec_c.imag.astype(np.float32).astype(np.float64)
    power = (re * re + im * im) * _POWER_NORM_V3
    power[:, 1:-1] *= 2.0

    tot_power_bins = power[:, _TOT_MASK_V3]
    tot_p = np.sum(tot_power_bins, axis=1)
    e_tot = 10.0 * np.log10(tot_p + 1e-10)

    vbar_p = np.sum(power[:, _VBAR_MASK_V3], axis=1)
    vbar_ratio = np.clip(vbar_p / (tot_p + 1e-12), 0.0, 1.0).astype(np.float32)

    geom = np.exp(np.mean(np.log(tot_power_bins + 1e-12), axis=1))
    arith = np.mean(tot_power_bins, axis=1) + 1e-12
    flatness = np.clip(geom / arith, 0.0, 1.0).astype(np.float32)

    freq_num = tot_power_bins @ _TOT_FREQS_V3
    centroid = np.clip((freq_num / (tot_p + 1e-12)) / 7800.0, 0.0, 1.0).astype(np.float32)

    mel_p = power @ _MEL_MAT_40.T  # [T, 40]
    mel_db = 10.0 * np.log10(mel_p + 1e-10)

    # 5 ms subframes: sub0=[t*160..t*160+80), sub1=[t*160+80..t*160+160)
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

    # 20 ms ZCR (320 samples -> 319 transitions)
    sign_change = ((frames[:, :-1] >= 0.0) & (frames[:, 1:] < 0.0)) | ((frames[:, :-1] < 0.0) & (frames[:, 1:] >= 0.0))
    zcr = np.sum(sign_change, axis=1, dtype=np.float64) / float(WIN_SAMPLES_V3 - 1)
    zcr_norm = np.clip(zcr / 0.5, 0.0, 1.0).astype(np.float32)

    # Sliding ±4 s P08 noise floors (43 columns) + P0-1 GlobalEnergyProfile cap (#15)
    stacked = np.concatenate(
        [mel_db, e_tot[:, None], sub_e_mean[:, None], sub_hf_mean[:, None]],
        axis=1,
    )  # [T, 43]
    floors = _compute_sliding_p08_2d(stacked)
    n_mel_raw = floors[:, 0:40]
    n_tot_raw = floors[:, 40]
    n_sub_e_raw = floors[:, 41]
    n_hf_raw = floors[:, 42]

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

    if math.isfinite(float(prof.noise_floor_db)):
        n_tot = np.minimum(n_tot_raw, float(prof.noise_floor_db) + 6.0)
        delta_n = n_tot_raw - n_tot
        n_mel = n_mel_raw - delta_n[:, None]
        n_sub_e = n_sub_e_raw - delta_n
        n_hf = n_hf_raw - delta_n
    else:
        n_tot = n_tot_raw
        n_mel = n_mel_raw
        n_sub_e = n_sub_e_raw
        n_hf = n_hf_raw

    mel_snr = _snr_norm(mel_db, n_mel)  # [T, 40] float32

    # 4 speech-gated local CMN bands via exact O(T) prefix sums (#15, #25)
    band_db = np.empty((t_len, 4), dtype=np.float64)
    for g, idxs in enumerate(_CMN_GROUPS_V3):
        band_db[:, g] = np.mean(mel_db[:, idxs], axis=1)

    speech_mask = (e_tot > n_tot + 6.0).astype(np.float64)  # [T]
    t_idx = np.arange(t_len, dtype=np.int64)
    lo_idx = np.maximum(0, t_idx - CMN_HALF_WIN)
    hi_idx = np.minimum(t_len - 1, t_idx + CMN_HALF_WIN) + 1  # exclusive end for prefix sum

    cs_sp = np.concatenate([[0.0], np.cumsum(speech_mask)])
    cs_sp_b = np.concatenate([np.zeros((1, 4), dtype=np.float64), np.cumsum(band_db * speech_mask[:, None], axis=0)], axis=0)
    cs_all_b = np.concatenate([np.zeros((1, 4), dtype=np.float64), np.cumsum(band_db, axis=0)], axis=0)

    cnt_sp = cs_sp[hi_idx] - cs_sp[lo_idx]
    cnt_all = (hi_idx - lo_idx).astype(np.float64)
    mean_sp = (cs_sp_b[hi_idx] - cs_sp_b[lo_idx]) / np.maximum(cnt_sp[:, None], 1.0)
    mean_all = (cs_all_b[hi_idx] - cs_all_b[lo_idx]) / np.maximum(cnt_all[:, None], 1.0)
    cmn_ref = np.where((cnt_sp >= 5.0)[:, None], mean_sp, mean_all)
    cmn_feats = np.clip((band_db - cmn_ref) / 20.0, -2.5, 2.5).astype(np.float32)

    # 4 kHz boxcar-4x decimated YIN CMND (`n_p=128`, `W=60`, `tau=7..=67`, #15/#25/#26)
    active_v = (e_tot > (n_tot + 3.0)) & (e_tot > -68.0)
    log_f0 = np.zeros((t_len,), dtype=np.float32)
    v_conf = np.zeros((t_len,), dtype=np.float32)
    hnr = np.zeros((t_len,), dtype=np.float32)

    if np.any(active_v):
        act_centers = centers[active_v]
        # 512 raw samples starting at center - 256 = t*160 + 80 - 256 = t*160 - 176
        yin_idx = act_centers[:, None] - (YIN_NP * YIN_DECIM) // 2 + np.arange(YIN_NP * YIN_DECIM, dtype=np.int64)[None, :]
        u_act = np.mean(x_pad[yin_idx].astype(np.float64).reshape(act_centers.size, YIN_NP, YIN_DECIM), axis=2)
        d_min, tau_star = _compute_yin_cmnd_batch(u_act)
        vc = np.clip(1.0 - d_min, 0.0, 1.0)
        lf0 = np.clip(np.log2((4000.0 / tau_star) / 150.0) / 2.0, -1.0, 1.0) * vc
        hnr_v = np.clip(np.log10((1.0 - np.minimum(d_min, 0.999)) / np.maximum(d_min, 0.001)) / 2.5, -1.0, 1.0)
        v_conf[active_v] = vc.astype(np.float32)
        log_f0[active_v] = lf0.astype(np.float32)
        hnr[active_v] = hnr_v.astype(np.float32)

    # Central-diff helpers (replicate edge)
    prev_i = np.maximum(0, t_idx - 1)
    next_i = np.minimum(t_len - 1, t_idx + 1)

    delta_f0 = np.zeros((t_len,), dtype=np.float32)
    both_voiced = (v_conf[prev_i] > 0.35) & (v_conf[next_i] > 0.35)
    delta_f0[both_voiced] = np.clip(
        (log_f0[next_i[both_voiced]] - log_f0[prev_i[both_voiced]]) * 4.0, -1.5, 1.5
    ).astype(np.float32)

    mel_diff = mel_snr[next_i].astype(np.float64) - mel_snr[prev_i].astype(np.float64)
    pos_flux = np.clip(np.mean(np.maximum(mel_diff, 0.0), axis=1), 0.0, 1.5).astype(np.float32)
    neg_flux = np.clip(np.mean(np.maximum(-mel_diff, 0.0), axis=1), 0.0, 1.5).astype(np.float32)
    tilt = np.clip(
        (np.mean(mel_db[:, 22:40], axis=1) - np.mean(mel_db[:, 0:22], axis=1)) / 30.0, -1.5, 1.5
    ).astype(np.float32)

    # Assemble 64-dim output tensor
    feats = np.zeros((t_len, FEATURE_DIM_V3), dtype=np.float32)
    feats[:, 0:40] = mel_snr
    feats[:, 40:44] = cmn_feats
    feats[:, 44] = np.clip((e_tot + 70.0) / 70.0, 0.0, 1.0).astype(np.float32)
    feats[:, 45] = _snr_norm(e_tot, n_tot)
    feats[:, 46] = np.clip((e_tot - global_peak_ref + 45.0) / 45.0, 0.0, 1.0).astype(np.float32)
    feats[:, 47] = vbar_ratio

    feats[:, 48] = _snr_norm(sub_e0, n_sub_e)
    feats[:, 49] = _snr_norm(sub_e1, n_sub_e)
    feats[:, 50] = _snr_norm(sub_hf0, n_hf)
    feats[:, 51] = _snr_norm(sub_hf1, n_hf)
    if t_len > 1:
        feats[1:, 52] = np.tanh((sub_e0[1:] - sub_e1[:-1]) / 15.0).astype(np.float32)
    feats[:, 53] = np.tanh((sub_e1 - sub_e0) / 15.0).astype(np.float32)

    feats[:, 54] = pos_flux
    feats[:, 55] = neg_flux
    feats[:, 56] = tilt

    feats[:, 57] = log_f0
    feats[:, 58] = delta_f0
    feats[:, 59] = v_conf
    feats[:, 60] = hnr
    feats[:, 61] = zcr_norm
    feats[:, 62] = flatness
    feats[:, 63] = centroid
    return feats


def extract_features_v3(
    samples: np.ndarray,
    sample_rate: int = CANONICAL_SAMPLE_RATE,
    global_profile: Optional[GlobalEnergyProfile] = None,
) -> np.ndarray:
    """Extract `[T, 64]` float32 `features_v3` from arbitrary-sample-rate mono PCM."""
    x16 = resample_to_16k(samples, int(sample_rate))
    return extract_features_v3_from_clean_16k(x16, global_profile=global_profile)


def extract_features_v3_from_wav(
    wav_path: Union[str, Path],
    global_profile: Optional[GlobalEnergyProfile] = None,
) -> np.ndarray:
    """Read WAV file, convert to mono, prescan GlobalEnergyProfile if omitted, and extract `[T, 64]` `features_v3`."""
    import soundfile as sf

    pcm, sr = sf.read(str(wav_path), dtype="float32")
    if pcm.ndim > 1:
        pcm = np.mean(pcm, axis=1).astype(np.float32)
    prof = global_profile if global_profile is not None else prescan_global_energy_profile(pcm, int(sr))
    return extract_features_v3(pcm, int(sr), global_profile=prof)
