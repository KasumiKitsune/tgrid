use crate::nn::features::{
    hann_window_400, resample_to_16k, sanitize_pcm_sample, CANONICAL_SAMPLE_RATE, HOP_SAMPLES,
    N_FFT, SUB_HOP_SAMPLES, WIN_SAMPLES,
};
use serde::{Deserialize, Serialize};
use std::f64::consts::TAU;
use std::sync::OnceLock;

pub const NUM_MEL_BANDS_V2: usize = 32;
pub const FEATURE_DIM_V2: usize = 48;

pub(crate) const NOISE_FLOOR_HALF_WIN: usize = 400; // +/- 4.0 s (8.0 s symmetric window)
const NOISE_FLOOR_STEP: usize = 20; // 0.20 s anchor stride
const NOISE_FLOOR_QUANTILE: f64 = 0.08;

/// Lightweight whole-recording energy statistics used to anchor chunked inference
/// so pure-silence chunks and continuous-speech chunks share a consistent global reference.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalEnergyProfile {
    pub noise_floor_db: f64,
    pub peak_ref_db: f64,
    pub dynamic_range_db: f64,
}

impl Default for GlobalEnergyProfile {
    fn default() -> Self {
        Self {
            noise_floor_db: -80.0,
            peak_ref_db: -20.0,
            dynamic_range_db: 60.0,
        }
    }
}

fn percentile_sorted_f64(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return -100.0;
    }
    let n = sorted.len();
    if n == 1 {
        return sorted[0];
    }
    let pos = p.clamp(0.0, 1.0) * ((n - 1) as f64);
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    let frac = pos - (lo as f64);
    sorted[lo] * (1.0 - frac) + sorted[hi] * frac
}

impl GlobalEnergyProfile {
    /// Construct a `GlobalEnergyProfile` directly from 10 ms frame `e_tot_db` values.
    pub fn from_e_tot(e_tot: &[f64]) -> Self {
        let mut sorted: Vec<f64> = e_tot.iter().copied().filter(|v| v.is_finite()).collect();
        if sorted.is_empty() {
            return Self {
                noise_floor_db: -100.0,
                peak_ref_db: -55.0,
                dynamic_range_db: 0.0,
            };
        }
        sorted.sort_by(|a, b| a.total_cmp(b));
        let noise_floor_db = percentile_sorted_f64(&sorted, 0.10).clamp(-100.0, 0.0);
        let peak_ref_db = percentile_sorted_f64(&sorted, 0.95).clamp(-55.0, 0.0);
        let dynamic_range_db = (peak_ref_db - noise_floor_db).max(0.0);
        Self {
            noise_floor_db,
            peak_ref_db,
            dynamic_range_db,
        }
    }
}

/// Fast whole-recording energy prescan (< 3 ms for 10 min audio at 48 kHz).
/// Applies boxcar anti-aliasing decimation to ~16 kHz (suppressing > 8 kHz ultrasonic energy)
/// plus a 1st-order 60 Hz high-pass filter (suppressing DC & sub-60 Hz rumble) so the measured
/// passband aligns with `e_tot_db` (`60..7800 Hz`).
pub fn prescan_global_energy_profile(samples: &[f32], sample_rate: u32) -> GlobalEnergyProfile {
    if samples.is_empty() || sample_rate == 0 {
        return GlobalEnergyProfile {
            noise_floor_db: -100.0,
            peak_ref_db: -55.0,
            dynamic_range_db: 0.0,
        };
    }
    let fs = sample_rate as f64;
    let decim = ((fs / (CANONICAL_SAMPLE_RATE as f64)).round() as usize).max(1);
    let fs_eff = fs / (decim as f64);
    let inv_decim = 1.0 / (decim as f64);
    // 1st-order 60 Hz RC high-pass filter matching e_tot lower cutoff (60 Hz)
    let rc_alpha = 1.0 / (1.0 + TAU * 60.0 / fs_eff.max(1000.0));
    let preroll_blocks = ((0.010 * fs_eff).round() as usize).clamp(4, 32);

    let win = ((0.020 * fs).round() as usize).max(decim * 4).max(16);
    let hop = ((0.050 * fs).round() as usize).max(decim * 2).max(8);

    // Anti-aliased decimated sample at raw index `pos` using a 2-stage boxcar (Bartlett) kernel
    // when decim > 1 to attenuate ultrasonic (> 8 kHz) components without full Sinc resampling.
    let read_aa_block = |pos: usize| -> f64 {
        if decim == 1 {
            return sanitize_pcm_sample(samples[pos]) as f64;
        }
        let end = (pos + decim).min(samples.len());
        let mut acc = 0.0f64;
        for &s in &samples[pos..end] {
            acc += sanitize_pcm_sample(s) as f64;
        }
        acc / ((end - pos).max(1) as f64)
    };
    let _ = inv_decim;

    let eval_window_db = |base: usize, end: usize| -> f64 {
        let pre_start = base.saturating_sub(preroll_blocks * decim);
        let mut prev_x = read_aa_block(pre_start);
        let mut prev_y = 0.0f64;
        let mut idx = pre_start + decim;
        while idx < base && idx < samples.len() {
            let x = read_aa_block(idx);
            prev_y = rc_alpha * (prev_y + x - prev_x);
            prev_x = x;
            idx += decim;
        }

        let mut sum_sq = 0.0f64;
        let mut cnt = 0usize;
        let mut pos = base;
        while pos < end && pos < samples.len() {
            let x = read_aa_block(pos);
            let y = rc_alpha * (prev_y + x - prev_x);
            prev_x = x;
            prev_y = y;
            sum_sq += y * y;
            cnt += 1;
            pos += decim;
        }
        let power = if cnt > 0 {
            (sum_sq / (cnt as f64)).max(0.0)
        } else {
            0.0
        };
        10.0 * (power + 1e-10).log10()
    };

    let mut frame_db = Vec::new();
    if samples.len() < win {
        frame_db.push(eval_window_db(0, samples.len()));
    } else {
        let n_frames = (samples.len() - win) / hop + 1;
        frame_db.reserve(n_frames);
        for f in 0..n_frames {
            let base = f * hop;
            frame_db.push(eval_window_db(base, base + win));
        }
    }

    frame_db.retain(|v| v.is_finite());
    if frame_db.is_empty() {
        return GlobalEnergyProfile {
            noise_floor_db: -100.0,
            peak_ref_db: -55.0,
            dynamic_range_db: 0.0,
        };
    }
    frame_db.sort_by(|a, b| a.total_cmp(b));
    let noise_floor_db = percentile_sorted_f64(&frame_db, 0.10).clamp(-100.0, 0.0);
    let peak_ref_db = percentile_sorted_f64(&frame_db, 0.95).clamp(-55.0, 0.0);
    let dynamic_range_db = (peak_ref_db - noise_floor_db).max(0.0);
    GlobalEnergyProfile {
        noise_floor_db,
        peak_ref_db,
        dynamic_range_db,
    }
}

#[inline]
fn hz_to_mel_htk(hz: f64) -> f64 {
    2595.0 * (1.0 + hz / 700.0).log10()
}

#[inline]
fn mel_to_hz_htk(mel: f64) -> f64 {
    700.0 * (10.0_f64.powf(mel / 2595.0) - 1.0)
}

/// 32-band Mel filterbank over 60–7800 Hz with denser resolution in 2000–7800 Hz
/// (14 bands in 60..2000 Hz, 18 bands in 2000..7800 Hz), area-normalized per triangle
/// and pre-emphasized with 0.97 power gain.
fn mel_bank_32() -> &'static [Vec<(usize, f64)>] {
    static BANK: OnceLock<Vec<Vec<(usize, f64)>>> = OnceLock::new();
    BANK.get_or_init(|| {
        let half = N_FFT / 2;
        let df = (CANONICAL_SAMPLE_RATE as f64) / (N_FFT as f64);

        let mut g_pre = vec![0.0f64; half + 1];
        for (k, g) in g_pre.iter_mut().enumerate() {
            *g = 1.0 + 0.97 * 0.97 - 2.0 * 0.97 * (TAU * (k as f64) / (N_FFT as f64)).cos();
        }

        let mel_60 = hz_to_mel_htk(60.0);
        let mel_2000 = hz_to_mel_htk(2000.0);
        let mel_7800 = hz_to_mel_htk(7800.0);

        let mut hz_pts = [0.0f64; NUM_MEL_BANDS_V2 + 2];
        for i in 0..=14 {
            let mel = mel_60 + (mel_2000 - mel_60) * (i as f64) / 14.0;
            hz_pts[i] = mel_to_hz_htk(mel);
        }
        for j in 1..=19 {
            let mel = mel_2000 + (mel_7800 - mel_2000) * (j as f64) / 19.0;
            hz_pts[14 + j] = mel_to_hz_htk(mel);
        }

        let mut bank = Vec::with_capacity(NUM_MEL_BANDS_V2);
        for b in 0..NUM_MEL_BANDS_V2 {
            let f_l = hz_pts[b];
            let f_c = hz_pts[b + 1];
            let f_r = hz_pts[b + 2];
            let mut raw_weights = Vec::new();
            let mut w_sum = 0.0f64;
            for k in 0..=half {
                let f = (k as f64) * df;
                let w = if f >= f_l && f <= f_c {
                    (f - f_l) / (f_c - f_l).max(1e-9)
                } else if f > f_c && f <= f_r {
                    (f_r - f) / (f_r - f_c).max(1e-9)
                } else {
                    0.0
                };
                if w > 0.0 {
                    raw_weights.push((k, w));
                    w_sum += w;
                }
            }
            let mut weights = Vec::new();
            if w_sum > 0.0 {
                let inv_sum = 1.0 / w_sum;
                for (k, w) in raw_weights {
                    weights.push((k, w * inv_sum * g_pre[k]));
                }
            } else {
                let k_nearest = ((f_c / df).round() as usize).clamp(0, half);
                weights.push((k_nearest, g_pre[k_nearest]));
            }
            bank.push(weights);
        }
        bank
    })
}

pub(crate) fn build_anchor_indices(t_len: usize) -> Vec<usize> {
    if t_len == 0 {
        return Vec::new();
    }
    let mut anchors = Vec::with_capacity(t_len / NOISE_FLOOR_STEP + 2);
    let mut t = 0usize;
    while t < t_len {
        anchors.push(t);
        t += NOISE_FLOOR_STEP;
    }
    if anchors.last().copied() != Some(t_len - 1) {
        anchors.push(t_len - 1);
    }
    anchors
}

#[inline(always)]
fn f64_to_ord_key(x: f64) -> i64 {
    let bits = x.to_bits() as i64;
    bits ^ (((bits >> 63) as u64) >> 1) as i64
}

#[inline(always)]
fn ord_key_to_f64(key: i64) -> f64 {
    let bits = key ^ (((key >> 63) as u64) >> 1) as i64;
    f64::from_bits(bits as u64)
}

/// Exact incremental sorted sliding P08 noise floor over symmetric +/-4s windows,
/// sampled every 20 frames (0.2s) and linearly interpolated.
///
/// Maintains a sorted lower prefix `low` of all finite values in `[lo..=hi]` whose
/// order-preserving `i64` key (matching `f64::total_cmp` bit-for-bit) is `<= pivot`.
/// On each overlapping anchor step, only departing/arriving finite values `<= pivot`
/// are merged into `low`, guaranteeing bit-for-bit parity with per-anchor quickselect.
pub(crate) fn compute_sliding_p08_1d(
    vals: &[f64],
    anchors: &[usize],
    _scratch: &mut Vec<f64>,
) -> Vec<f64> {
    let t_len = vals.len();
    if t_len == 0 {
        return Vec::new();
    }
    if anchors.is_empty() {
        return vec![-100.0; t_len];
    }
    if anchors.len() == 1 {
        let v0 = vals
            .get(anchors[0].min(t_len - 1))
            .copied()
            .filter(|v| v.is_finite())
            .unwrap_or(-100.0);
        return vec![v0; t_len];
    }

    const MARGIN: usize = 64;
    const MAX_LOW: usize = 256;
    let max_win = NOISE_FLOOR_HALF_WIN * 2 + 1;

    let mut low = Vec::<i64>::with_capacity(max_win);
    let mut next_low = Vec::<i64>::with_capacity(max_win);
    let mut rebuild_buf = Vec::<i64>::with_capacity(max_win);
    let mut depart = Vec::<i64>::with_capacity(NOISE_FLOOR_STEP);
    let mut arrive = Vec::<i64>::with_capacity(NOISE_FLOOR_STEP);
    let mut anchor_vals = Vec::with_capacity(anchors.len());

    let mut prev_range: Option<(usize, usize)> = None;
    let mut total_finite = 0usize;
    let mut pivot = i64::MAX;

    let rebuild = |vals: &[f64],
                   lo: usize,
                   hi: usize,
                   buf: &mut Vec<i64>,
                   low: &mut Vec<i64>|
     -> (usize, i64) {
        buf.clear();
        for &v in &vals[lo..=hi] {
            if v.is_finite() {
                buf.push(f64_to_ord_key(v));
            }
        }
        let n = buf.len();
        low.clear();
        if n == 0 {
            return (0, i64::MAX);
        }
        let k = (((n - 1) as f64) * NOISE_FLOOR_QUANTILE).floor() as usize;
        let target = k + MARGIN;
        if n <= target + 1 {
            buf.sort_unstable();
            low.extend_from_slice(buf);
            return (n, i64::MAX);
        }
        let (left, piv_ref, right) = buf.select_nth_unstable(target);
        let piv = *piv_ref;
        low.extend_from_slice(left);
        low.push(piv);
        for &x in right.iter() {
            if x == piv {
                low.push(x);
            }
        }
        low.sort_unstable();
        (n, piv)
    };

    for &t in anchors {
        let tc = t.min(t_len - 1);
        let lo = tc.saturating_sub(NOISE_FLOOR_HALF_WIN);
        let hi = (tc + NOISE_FLOOR_HALF_WIN).min(t_len - 1);

        let mut need_rebuild = false;
        match prev_range {
            Some((prev_lo, prev_hi)) if lo == prev_lo && hi == prev_hi => {}
            Some((prev_lo, prev_hi))
                if lo >= prev_lo
                    && hi >= prev_hi
                    && lo <= prev_hi
                    && (lo - prev_lo) + (hi - prev_hi) < (hi - lo + 1) / 2 =>
            {
                depart.clear();
                if lo > prev_lo {
                    for &v in &vals[prev_lo..lo] {
                        if v.is_finite() {
                            total_finite -= 1;
                            let key = f64_to_ord_key(v);
                            if key <= pivot {
                                depart.push(key);
                            }
                        }
                    }
                }
                arrive.clear();
                if hi > prev_hi {
                    for &v in &vals[(prev_hi + 1)..=hi] {
                        if v.is_finite() {
                            total_finite += 1;
                            let key = f64_to_ord_key(v);
                            if key <= pivot {
                                arrive.push(key);
                            }
                        }
                    }
                }

                if !depart.is_empty() || !arrive.is_empty() {
                    if depart.len() > 1 {
                        depart.sort_unstable();
                    }
                    if arrive.len() > 1 {
                        arrive.sort_unstable();
                    }

                    next_low.clear();
                    let d_len = depart.len();
                    let a_len = arrive.len();
                    let mut di = 0usize;
                    let mut ai = 0usize;
                    for &w in &low {
                        if di < d_len && w == depart[di] {
                            di += 1;
                            continue;
                        }
                        while ai < a_len && arrive[ai] <= w {
                            next_low.push(arrive[ai]);
                            ai += 1;
                        }
                        next_low.push(w);
                    }
                    debug_assert_eq!(di, d_len);
                    if ai < a_len {
                        next_low.extend_from_slice(&arrive[ai..]);
                    }
                    std::mem::swap(&mut low, &mut next_low);
                }

                if total_finite > 0 {
                    let k = (((total_finite - 1) as f64) * NOISE_FLOOR_QUANTILE).floor() as usize;
                    if k >= low.len() {
                        need_rebuild = true;
                    } else if low.len() > MAX_LOW && low.len() > k + MARGIN {
                        let cand_pivot = low[k + MARGIN];
                        if cand_pivot < pivot {
                            let new_len = low.partition_point(|&x| x <= cand_pivot);
                            low.truncate(new_len);
                            pivot = cand_pivot;
                        }
                    }
                } else {
                    low.clear();
                    pivot = i64::MAX;
                }
            }
            _ => {
                need_rebuild = true;
            }
        }

        if need_rebuild {
            let (n, piv) = rebuild(vals, lo, hi, &mut rebuild_buf, &mut low);
            total_finite = n;
            pivot = piv;
        }
        prev_range = Some((lo, hi));

        if total_finite == 0 {
            anchor_vals.push(-100.0);
        } else {
            let k = (((total_finite - 1) as f64) * NOISE_FLOOR_QUANTILE).floor() as usize;
            anchor_vals.push(ord_key_to_f64(low[k]));
        }
    }

    let mut out = vec![0.0f64; t_len];
    for i in 0..anchors.len() - 1 {
        let t0 = anchors[i];
        let t1 = anchors[i + 1];
        let v0 = anchor_vals[i];
        let v1 = anchor_vals[i + 1];
        let span = (t1 - t0) as f64;
        for idx in t0..=t1 {
            let alpha = if span > 0.0 {
                ((idx - t0) as f64) / span
            } else {
                0.0
            };
            out[idx] = v0 * (1.0 - alpha) + v1 * alpha;
        }
    }
    out
}

#[inline]
fn snr_norm(val_db: f64, floor_db: f64) -> f32 {
    ((val_db - floor_db).clamp(-5.0, 45.0) / 35.0) as f32
}

/// Extracted 48-dim dual-anchor frame-major features `[T, 48]` at 10 ms hop (100 Hz).
#[derive(Debug, Clone)]
pub struct AcousticFeaturesV2 {
    pub num_frames: usize,
    pub data: Vec<f32>, // length = num_frames * 48
    pub e_tot_db: Vec<f64>,
    pub noise_floor_tot_db: Vec<f64>,
    pub global_profile: GlobalEnergyProfile,
}

/// Extract 48-dim dual-anchor features from arbitrary sample-rate mono PCM.
pub fn extract_features_v2(
    samples: &[f32],
    sample_rate: u32,
    global_profile: Option<GlobalEnergyProfile>,
) -> AcousticFeaturesV2 {
    let x16 = resample_to_16k(samples, sample_rate);
    extract_features_v2_from_clean_16k_impl(&x16, global_profile, false)
}

/// Extract 48-dim dual-anchor features with P0-1 whole-recording `noise_floor_db + 6.0 dB`
/// capping applied to sliding `P08` noise floors (prevents voicing collapse & Mel SNR drift
/// on short continuous-speech slices lacking internal silence pauses).
pub fn extract_features_v2_with_noise_cap(
    samples: &[f32],
    sample_rate: u32,
    global_profile: Option<GlobalEnergyProfile>,
) -> AcousticFeaturesV2 {
    let x16 = resample_to_16k(samples, sample_rate);
    extract_features_v2_from_clean_16k_impl(&x16, global_profile, true)
}

/// Extract 48-dim dual-anchor features from DC-removed 16,000 Hz mono PCM.
pub fn extract_features_v2_from_clean_16k(
    x: &[f32],
    global_profile: Option<GlobalEnergyProfile>,
) -> AcousticFeaturesV2 {
    extract_features_v2_from_clean_16k_impl(x, global_profile, false)
}

/// Extract 48-dim dual-anchor features from DC-removed 16,000 Hz mono PCM with P0-1
/// `global_profile.noise_floor_db + 6.0 dB` noise-floor capping enabled.
pub fn extract_features_v2_from_clean_16k_with_noise_cap(
    x: &[f32],
    global_profile: Option<GlobalEnergyProfile>,
) -> AcousticFeaturesV2 {
    extract_features_v2_from_clean_16k_impl(x, global_profile, true)
}

fn extract_features_v2_from_clean_16k_impl(
    x: &[f32],
    global_profile: Option<GlobalEnergyProfile>,
    cap_noise_floor: bool,
) -> AcousticFeaturesV2 {
    if x.is_empty() {
        return AcousticFeaturesV2 {
            num_frames: 0,
            data: Vec::new(),
            e_tot_db: Vec::new(),
            noise_floor_tot_db: Vec::new(),
            global_profile: global_profile.unwrap_or(GlobalEnergyProfile {
                noise_floor_db: -100.0,
                peak_ref_db: -55.0,
                dynamic_range_db: 0.0,
            }),
        };
    }

    let n = x.len();
    let t_len = ((n + SUB_HOP_SAMPLES) / HOP_SAMPLES).max(1);
    let half_fft = N_FFT / 2;
    let df = (CANONICAL_SAMPLE_RATE as f64) / (N_FFT as f64);

    let (hann, power_norm) = hann_window_400();
    let power_norm = *power_norm;
    let mel_bank = mel_bank_32();
    let tot_bins: Vec<(usize, f64)> = (0..=half_fft)
        .filter_map(|k| {
            let f = (k as f64) * df;
            if (60.0..=7800.0).contains(&f) {
                Some((k, f))
            } else {
                None
            }
        })
        .collect();
    let vbar_bins: Vec<usize> = (0..=half_fft)
        .filter(|&k| {
            let f = (k as f64) * df;
            (60.0..=350.0).contains(&f)
        })
        .collect();
    let inv_tot_bins = 1.0 / (tot_bins.len() as f64);

    // Store mel_db band-major [NUM_MEL_BANDS_V2][t_len] for cache-friendly P08 tracking
    let mut mel_db_by_band = vec![vec![-100.0f64; t_len]; NUM_MEL_BANDS_V2];
    let mut e_tot = vec![-100.0f64; t_len];
    let mut vbar_ratio = vec![0.0f32; t_len];
    let mut flatness = vec![1.0f32; t_len];
    let mut centroid = vec![0.0f32; t_len];
    let mut sub_e0 = vec![-100.0f64; t_len];
    let mut sub_e1 = vec![-100.0f64; t_len];
    let mut sub_hf0 = vec![-100.0f64; t_len];
    let mut sub_hf1 = vec![-100.0f64; t_len];
    let mut sub_e_mean = vec![-100.0f64; t_len];
    let mut sub_hf_mean = vec![-100.0f64; t_len];
    let mut zcr_norm = vec![0.0f32; t_len];

    let sample_at = |idx: isize| -> f32 {
        if idx >= 0 && (idx as usize) < n {
            sanitize_pcm_sample(x[idx as usize])
        } else {
            0.0
        }
    };

    // Cached SIMD f64 complex FFT processing 2 real frames per 512-pt FFT (zero trig calls,
    // full AVX2/SSE2/WASM-SIMD128 butterflies, and <1e-5 parity against f64 Python golden fixtures).
    let cfft = crate::fft_pow2::plan_complex_fft_f64(N_FFT);
    let mut fft_re = [0.0f64; N_FFT];
    let mut fft_im = [0.0f64; N_FFT];
    let mut p_even = [0.0f64; N_FFT / 2 + 1];
    let mut p_odd = [0.0f64; N_FFT / 2 + 1];

    let mut pair_start = 0usize;
    while pair_start < t_len {
        let has_odd = pair_start + 1 < t_len;
        fft_re.fill(0.0);
        fft_im.fill(0.0);

        let c0 = (pair_start * HOP_SAMPLES + SUB_HOP_SAMPLES) as isize;
        let s0 = c0 - (WIN_SAMPLES as isize) / 2;
        for j in 0..WIN_SAMPLES {
            fft_re[j] = (sample_at(s0 + j as isize) * hann[j]) as f64;
        }

        if has_odd {
            let c1 = ((pair_start + 1) * HOP_SAMPLES + SUB_HOP_SAMPLES) as isize;
            let s1 = c1 - (WIN_SAMPLES as isize) / 2;
            for j in 0..WIN_SAMPLES {
                fft_im[j] = (sample_at(s1 + j as isize) * hann[j]) as f64;
            }
        }

        cfft.process_forward_in_place(&mut fft_re, &mut fft_im);

        p_even[0] = fft_re[0] * fft_re[0] * power_norm;
        p_odd[0] = fft_im[0] * fft_im[0] * power_norm;
        p_even[half_fft] = fft_re[half_fft] * fft_re[half_fft] * power_norm;
        p_odd[half_fft] = fft_im[half_fft] * fft_im[half_fft] * power_norm;

        for kb in 1..half_fft {
            let kp = N_FFT - kb;
            let rk = fft_re[kb];
            let ik = fft_im[kb];
            let rkp = fft_re[kp];
            let ikp = fft_im[kp];
            let a0 = rk + rkp;
            let b0 = ik - ikp;
            p_even[kb] = 0.5 * (a0 * a0 + b0 * b0) * power_norm;
            if has_odd {
                let a1 = ik + ikp;
                let b1 = rk - rkp;
                p_odd[kb] = 0.5 * (a1 * a1 + b1 * b1) * power_norm;
            }
        }

        let mut store_spec = |t_idx: usize, spec: &[f64]| {
            let mut tot_p = 0.0f64;
            let mut log_sum = 0.0f64;
            let mut freq_num = 0.0f64;
            for &(b, f_hz) in &tot_bins {
                let pb = spec[b];
                tot_p += pb;
                log_sum += (pb + 1e-12).ln();
                freq_num += f_hz * pb;
            }
            e_tot[t_idx] = 10.0 * (tot_p + 1e-10).log10();

            let mut vbar_p = 0.0f64;
            for &b in &vbar_bins {
                vbar_p += spec[b];
            }
            vbar_ratio[t_idx] = (vbar_p / (tot_p + 1e-12)).clamp(0.0, 1.0) as f32;

            let geom = (log_sum * inv_tot_bins).exp();
            let arith = tot_p * inv_tot_bins + 1e-12;
            flatness[t_idx] = (geom / arith).clamp(0.0, 1.0) as f32;

            centroid[t_idx] = ((freq_num / (tot_p + 1e-12)) / 7800.0).clamp(0.0, 1.0) as f32;

            for (b_idx, weights) in mel_bank.iter().enumerate() {
                let mut ms = 0.0f64;
                for &(bin, w) in weights {
                    ms += w * spec[bin];
                }
                mel_db_by_band[b_idx][t_idx] = 10.0 * (ms + 1e-10).log10();
            }
        };

        store_spec(pair_start, &p_even);
        if has_odd {
            store_spec(pair_start + 1, &p_odd);
        }

        pair_start += 2;
    }

    // 5 ms subframes & 25 ms ZCR
    let inv_sub = 1.0 / (SUB_HOP_SAMPLES as f64);
    for t in 0..t_len {
        let base0 = (t * HOP_SAMPLES) as isize;
        let base1 = base0 + (SUB_HOP_SAMPLES as isize);

        let mut e0 = 0.0f64;
        let mut hf0 = 0.0f64;
        for i in 0..SUB_HOP_SAMPLES {
            let cur = sample_at(base0 + i as isize) as f64;
            let prev = sample_at(base0 + i as isize - 1) as f64;
            e0 += cur * cur;
            let d = cur - prev;
            hf0 += d * d;
        }
        let mut e1 = 0.0f64;
        let mut hf1 = 0.0f64;
        for i in 0..SUB_HOP_SAMPLES {
            let cur = sample_at(base1 + i as isize) as f64;
            let prev = sample_at(base1 + i as isize - 1) as f64;
            e1 += cur * cur;
            let d = cur - prev;
            hf1 += d * d;
        }

        let se0 = 10.0 * (e0 * inv_sub + 1e-10).log10();
        let se1 = 10.0 * (e1 * inv_sub + 1e-10).log10();
        let sh0 = 10.0 * (hf0 * inv_sub + 1e-10).log10();
        let sh1 = 10.0 * (hf1 * inv_sub + 1e-10).log10();
        sub_e0[t] = se0;
        sub_e1[t] = se1;
        sub_hf0[t] = sh0;
        sub_hf1[t] = sh1;
        sub_e_mean[t] = 0.5 * (se0 + se1);
        sub_hf_mean[t] = 0.5 * (sh0 + sh1);

        // 25 ms ZCR
        let c = (t * HOP_SAMPLES + SUB_HOP_SAMPLES) as isize;
        let s = c - (WIN_SAMPLES as isize) / 2;
        let mut prev = sample_at(s);
        let mut crossings = 0u32;
        for j in 1..WIN_SAMPLES {
            let cur = sample_at(s + j as isize);
            if (prev >= 0.0 && cur < 0.0) || (prev < 0.0 && cur >= 0.0) {
                crossings += 1;
            }
            prev = cur;
        }
        let zcr = (crossings as f64) / ((WIN_SAMPLES - 1) as f64);
        zcr_norm[t] = (zcr / 0.5).clamp(0.0, 1.0) as f32;
    }

    // Dual-anchor statistics: per-band symmetric +/-4s P08 noise floor + global peak profile
    let anchors = build_anchor_indices(t_len);
    let mut scratch = Vec::with_capacity(NOISE_FLOOR_HALF_WIN * 2 + 1);
    let mut n_mel_by_band = Vec::with_capacity(NUM_MEL_BANDS_V2);
    for b in 0..NUM_MEL_BANDS_V2 {
        n_mel_by_band.push(compute_sliding_p08_1d(&mel_db_by_band[b], &anchors, &mut scratch));
    }
    let n_tot = compute_sliding_p08_1d(&e_tot, &anchors, &mut scratch);
    let n_sub_e = compute_sliding_p08_1d(&sub_e_mean, &anchors, &mut scratch);
    let n_hf = compute_sliding_p08_1d(&sub_hf_mean, &anchors, &mut scratch);

    let profile = match global_profile {
        Some(p)
            if p.noise_floor_db.is_finite()
                && p.peak_ref_db.is_finite()
                && p.dynamic_range_db.is_finite() =>
        {
            p
        }
        _ => GlobalEnergyProfile::from_e_tot(&e_tot),
    };
    let global_peak_ref = profile.peak_ref_db.clamp(-55.0, 0.0);

    // P0-1 voicing noise-floor cap (v2-safe): cap ONLY the voicing gate threshold to
    // `profile.noise_floor_db + 6.0` without shifting the 32 Mel / energy SNR bands out of
    // frozen `tgrid-seg-2.0`'s training distribution. (Full Mel+energy capping lives in `features_v3`.)
    let voicing_noise_cap_db = if cap_noise_floor && profile.noise_floor_db.is_finite() {
        profile.noise_floor_db + 6.0
    } else {
        f64::INFINITY
    };

    // Noise-floor-gated 4 kHz decimated autocorrelation voicing (fixes e_ref-40 weak-speech bug!)
    const DECIM: usize = 4;
    const N_P: usize = 120;
    const TAU_MIN: usize = 8; // floor(4000 / 450)
    const TAU_MAX: usize = 54; // ceil(4000 / 75)
    let mut u = [0.0f32; N_P];
    let mut prefix_e = [0.0f64; N_P + 1];
    let mut voicing = vec![0.0f32; t_len];

    for t in 0..t_len {
        let n_tot_voicing = n_tot[t].min(voicing_noise_cap_db);
        if e_tot[t] <= n_tot_voicing + 3.0 || e_tot[t] <= -68.0 {
            voicing[t] = 0.0;
            continue;
        }
        let center = (t * HOP_SAMPLES + SUB_HOP_SAMPLES) as isize;
        let win_start = center - ((N_P * DECIM) as isize) / 2;
        prefix_e[0] = 0.0;
        for i in 0..N_P {
            let base = win_start + (i * DECIM) as isize;
            let val = 0.25
                * (sample_at(base)
                    + sample_at(base + 1)
                    + sample_at(base + 2)
                    + sample_at(base + 3));
            u[i] = val;
            let vd = val as f64;
            prefix_e[i + 1] = prefix_e[i] + vd * vd;
        }
        let total_e = prefix_e[N_P];
        let mut r_max = 0.0f64;
        for tau in TAU_MIN..=TAU_MAX {
            let len = N_P - tau;
            let num = crate::fft_pow2::dot_f32_simd(&u[..len], &u[tau..N_P]) as f64;
            let e1 = prefix_e[len];
            let e2 = (total_e - prefix_e[tau]).max(0.0);
            let r = num / (e1 * e2 + 1e-12).sqrt();
            if r > r_max {
                r_max = r;
            }
        }
        voicing[t] = ((r_max - 0.35) / 0.40).clamp(0.0, 1.0) as f32;
    }

    // Assemble final [T, 48] feature matrix
    let mut data = vec![0.0f32; t_len * FEATURE_DIM_V2];
    for t in 0..t_len {
        let row = &mut data[t * FEATURE_DIM_V2..(t + 1) * FEATURE_DIM_V2];
        for b in 0..NUM_MEL_BANDS_V2 {
            row[b] = snr_norm(mel_db_by_band[b][t], n_mel_by_band[b][t]);
        }

        // ch[32..36]: abs energy, full-band local SNR, rel global peak, 60-350 Hz voicing bar ratio
        row[32] = ((e_tot[t].clamp(-70.0, 0.0) + 70.0) / 70.0) as f32;
        row[33] = snr_norm(e_tot[t], n_tot[t]);
        row[34] = (((e_tot[t] - global_peak_ref).clamp(-55.0, 5.0) + 25.0) / 30.0) as f32;
        row[35] = vbar_ratio[t];

        // ch[36..42]: 5 ms subframe transients
        row[36] = snr_norm(sub_e0[t], n_sub_e[t]);
        row[37] = snr_norm(sub_e1[t], n_sub_e[t]);
        row[38] = snr_norm(sub_hf0[t], n_hf[t]);
        row[39] = snr_norm(sub_hf1[t], n_hf[t]);
        row[40] = if t > 0 {
            ((sub_e0[t] - sub_e1[t - 1]).clamp(0.0, 30.0) / 30.0) as f32
        } else {
            0.0
        };
        row[41] = ((sub_e1[t] - sub_e0[t]).clamp(0.0, 30.0) / 30.0) as f32;

        // ch[43]: raw Mel high/low spectral tilt (bands 20..32 minus 0..8)
        let mut hi_sum = 0.0f64;
        for b in 20..32 {
            hi_sum += mel_db_by_band[b][t];
        }
        let mut lo_sum = 0.0f64;
        for b in 0..8 {
            lo_sum += mel_db_by_band[b][t];
        }
        row[43] = (((hi_sum / 12.0 - lo_sum / 8.0) / 30.0).clamp(-1.0, 1.0)) as f32;

        row[44] = zcr_norm[t];
        row[45] = voicing[t];
        row[46] = flatness[t];
        row[47] = centroid[t];
    }

    // ch[42]: positive Mel SNR spectral flux
    for t in 1..t_len {
        let prev_off = (t - 1) * FEATURE_DIM_V2;
        let cur_off = t * FEATURE_DIM_V2;
        let mut sq = 0.0f32;
        for b in 0..NUM_MEL_BANDS_V2 {
            let d = (data[cur_off + b] - data[prev_off + b]).max(0.0);
            sq += d * d;
        }
        data[cur_off + 42] = (sq.sqrt() / 3.0).clamp(0.0, 1.0);
    }

    AcousticFeaturesV2 {
        num_frames: t_len,
        data,
        e_tot_db: e_tot,
        noise_floor_tot_db: n_tot,
        global_profile: profile,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_features_v2_and_p08_handle_nan_inf_and_f32_max() {
        let mut x = vec![0.12f32; 4000];
        x[0] = f32::NAN;
        x[3] = f32::INFINITY;
        x[7] = f32::NEG_INFINITY;
        x[50] = f32::MAX;
        x[51] = -f32::MAX;

        let bad_prof = GlobalEnergyProfile {
            noise_floor_db: f64::NAN,
            peak_ref_db: f64::INFINITY,
            dynamic_range_db: f64::NAN,
        };
        let f2 = extract_features_v2_from_clean_16k(&x, Some(bad_prof));
        assert!(f2.num_frames > 0);
        assert!(f2.data.iter().all(|v| v.is_finite()));
        assert!(f2.e_tot_db.iter().all(|v| v.is_finite()));
        assert!(f2.noise_floor_tot_db.iter().all(|v| v.is_finite()));
        assert!(f2.global_profile.peak_ref_db.is_finite());

        // Direct test of compute_sliding_p08_1d with NaN and +/-Inf
        let vals = vec![
            f64::NAN,
            f64::INFINITY,
            -60.0,
            -50.0,
            f64::NEG_INFINITY,
            -40.0,
            f64::NAN,
        ];
        let anchors = build_anchor_indices(vals.len());
        let mut scratch = Vec::new();
        let p08 = compute_sliding_p08_1d(&vals, &anchors, &mut scratch);
        assert_eq!(p08.len(), vals.len());
        assert!(p08.iter().all(|v| v.is_finite()));

        // Prescan with f32::MAX and NaN never overflows
        let pre_ext = prescan_global_energy_profile(&x, 48_000);
        assert!(pre_ext.noise_floor_db.is_finite());
        assert!(pre_ext.peak_ref_db.is_finite());
        assert!(pre_ext.dynamic_range_db.is_finite());
    }

    #[test]
    fn prescan_attenuates_sub60hz_rumble_and_48khz_ultrasonic_aliasing() {
        // 1. 48 kHz 16 kHz ultrasonic tone (exact alias of raw stride=3 to DC/baseband without AA filter!)
        let sr_hi = 48_000u32;
        let n_hi = sr_hi as usize;
        let ultrasonic: Vec<f32> = (0..n_hi)
            .map(|i| 0.5 * ((TAU * 16_000.0 * (i as f64) / (sr_hi as f64)).cos() as f32))
            .collect();
        let pre_ultra = prescan_global_energy_profile(&ultrasonic, sr_hi);
        let feats_ultra = extract_features_v2(&ultrasonic, sr_hi, None);
        let etot_ultra = GlobalEnergyProfile::from_e_tot(&feats_ultra.e_tot_db);
        assert!(
            pre_ultra.peak_ref_db <= -45.0 && etot_ultra.peak_ref_db <= -45.0,
            "16 kHz ultrasonic tone at 48 kHz must be rejected by anti-aliasing prescan, got {pre_ultra:?}"
        );

        // 2. 10 Hz sub-audible rumble vs 500 Hz in-band vowel tone
        let sr = 16_000u32;
        let rumble_10hz: Vec<f32> = (0..sr as usize)
            .map(|i| 0.5 * ((TAU * 10.0 * (i as f64) / (sr as f64)).sin() as f32))
            .collect();
        let speech_500hz: Vec<f32> = (0..sr as usize)
            .map(|i| 0.5 * ((TAU * 500.0 * (i as f64) / (sr as f64)).sin() as f32))
            .collect();
        let pre_rumble = prescan_global_energy_profile(&rumble_10hz, sr);
        let pre_speech = prescan_global_energy_profile(&speech_500hz, sr);
        assert!(
            pre_speech.peak_ref_db - pre_rumble.peak_ref_db > 12.0,
            "60 Hz HPF in prescan must strongly attenuate 10 Hz rumble ({:.1} dB) relative to 500 Hz speech ({:.1} dB)",
            pre_rumble.peak_ref_db,
            pre_speech.peak_ref_db
        );
    }

    #[test]
    fn noise_floor_cap_preserves_voicing_on_continuous_speech_slice() {
        let sr = 16_000u32;
        let n = (sr as usize) * 8 / 10; // 0.8s continuous voiced tone (no silence frames)
        let pcm: Vec<f32> = (0..n)
            .map(|i| {
                let t = i as f64 / sr as f64;
                (0.35 * (TAU * 165.0 * t).sin() + 0.20 * (TAU * 330.0 * t).sin()) as f32
            })
            .collect();
        let prof = GlobalEnergyProfile {
            noise_floor_db: -65.0,
            peak_ref_db: -10.0,
            dynamic_range_db: 55.0,
        };
        let uncapped = extract_features_v2(&pcm, sr, Some(prof));
        let capped = extract_features_v2_with_noise_cap(&pcm, sr, Some(prof));
        let mid_u = uncapped.data[40 * FEATURE_DIM_V2 + 45];
        let mid_c = capped.data[40 * FEATURE_DIM_V2 + 45];
        assert!(
            mid_u < 0.05 && mid_c > 0.85,
            "noise_floor_cap must recover voicing on continuous speech (uncapped={mid_u}, capped={mid_c})"
        );
    }

    fn reference_sliding_p08_1d(vals: &[f64], anchors: &[usize]) -> Vec<f64> {
        let t_len = vals.len();
        if t_len == 0 {
            return Vec::new();
        }
        if anchors.is_empty() {
            return vec![-100.0; t_len];
        }
        if anchors.len() == 1 {
            let v0 = vals
                .get(anchors[0].min(t_len - 1))
                .copied()
                .filter(|v| v.is_finite())
                .unwrap_or(-100.0);
            return vec![v0; t_len];
        }
        let mut scratch = Vec::with_capacity(NOISE_FLOOR_HALF_WIN * 2 + 1);
        let mut anchor_vals = Vec::with_capacity(anchors.len());
        for &t in anchors {
            let tc = t.min(t_len - 1);
            let lo = tc.saturating_sub(NOISE_FLOOR_HALF_WIN);
            let hi = (tc + NOISE_FLOOR_HALF_WIN).min(t_len - 1);
            scratch.clear();
            scratch.extend(vals[lo..=hi].iter().copied().filter(|v| v.is_finite()));
            if scratch.is_empty() {
                anchor_vals.push(-100.0);
            } else {
                let w_len = scratch.len();
                let k = (((w_len - 1) as f64) * NOISE_FLOOR_QUANTILE).floor() as usize;
                let (_, nth, _) = scratch.select_nth_unstable_by(k, |a, b| a.total_cmp(b));
                anchor_vals.push(*nth);
            }
        }
        let mut out = vec![0.0f64; t_len];
        for i in 0..anchors.len() - 1 {
            let t0 = anchors[i];
            let t1 = anchors[i + 1];
            let v0 = anchor_vals[i];
            let v1 = anchor_vals[i + 1];
            let span = (t1 - t0) as f64;
            for idx in t0..=t1 {
                let alpha = if span > 0.0 {
                    ((idx - t0) as f64) / span
                } else {
                    0.0
                };
                out[idx] = v0 * (1.0 - alpha) + v1 * alpha;
            }
        }
        out
    }

    #[test]
    fn sliding_p08_matches_quickselect_reference_bit_for_bit() {
        let mut scratch = Vec::new();
        let mut check = |name: &str, vals: &[f64], anchors: &[usize]| {
            let expected = reference_sliding_p08_1d(vals, anchors);
            let actual = compute_sliding_p08_1d(vals, anchors, &mut scratch);
            assert_eq!(actual.len(), expected.len(), "{name}: length mismatch");
            for (i, (&a, &e)) in actual.iter().zip(expected.iter()).enumerate() {
                assert_eq!(
                    a.to_bits(),
                    e.to_bits(),
                    "{name}: bit mismatch at idx {i}: actual={a:?} expected={e:?}"
                );
            }
        };

        // Empty and empty-anchor cases
        check("empty", &[], &[]);
        check("empty_anchors", &[-50.0, -40.0, -30.0], &[]);

        // Single-frame and single-anchor cases
        check("single_finite", &[-42.5], &build_anchor_indices(1));
        check("single_nan", &[f64::NAN], &build_anchor_indices(1));

        // Short tracks below and around step/window boundaries
        for len in [2usize, 19, 20, 21, 50, 400, 401] {
            let vals: Vec<f64> = (0..len)
                .map(|i| -80.0 + ((i * 37) % 53) as f64)
                .collect();
            let anchors = build_anchor_indices(len);
            check(&format!("short_{len}"), &vals, &anchors);
        }

        // All-non-finite windows and transitions between empty and non-empty finite windows
        let mut nan_inf = vec![f64::NAN; 1_800];
        for i in 0..1_800 {
            if i % 3 == 1 {
                nan_inf[i] = f64::INFINITY;
            } else if i % 3 == 2 {
                nan_inf[i] = f64::NEG_INFINITY;
            }
        }
        check("all_non_finite", &nan_inf, &build_anchor_indices(nan_inf.len()));

        // Mixed finite + NaN/Inf + signed zeros + extreme finite values
        let mut mixed = nan_inf.clone();
        for i in 200..700 {
            mixed[i] = match i % 7 {
                0 => -0.0,
                1 => 0.0,
                2 => f64::MIN,
                3 => f64::MAX,
                4 => f64::NAN,
                5 => -60.0 + (i % 19) as f64,
                _ => -100.0,
            };
        }
        for i in 1_300..1_750 {
            mixed[i] = -70.0 + ((i * 13) % 41) as f64;
        }
        check("mixed_nan_inf_zeros", &mixed, &build_anchor_indices(mixed.len()));

        // Constant tracks (exercises duplicate-pivot invariant)
        let const_track = vec![-100.0f64; 2_000];
        check("constant", &const_track, &build_anchor_indices(const_track.len()));

        // Monotonic increasing (exercises k >= low.len() rebuild path)
        let inc_track: Vec<f64> = (0..2_000).map(|i| -95.0 + 0.04 * (i as f64)).collect();
        check("monotonic_inc", &inc_track, &build_anchor_indices(inc_track.len()));

        // Monotonic decreasing (exercises low.len() > MAX_LOW in-place shrink path)
        let dec_track: Vec<f64> = (0..2_000).map(|i| -5.0 - 0.04 * (i as f64)).collect();
        check("monotonic_dec", &dec_track, &build_anchor_indices(dec_track.len()));

        // Realistic multi-anchor speech-with-pauses track with noise and duplicates
        let mut rng: u64 = 0xDEAD_BEEF_CAFE_BABE;
        let mut speech_track = Vec::with_capacity(2_500);
        for i in 0..2_500 {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            let u = (rng >> 11) as f64 / ((1u64 << 53) as f64);
            let cycle = i % 240;
            let v = if cycle < 170 {
                -35.0 + 20.0 * u
            } else if cycle < 200 {
                -100.0 // exact silence floor duplicates
            } else {
                -78.0 + 6.0 * u
            };
            speech_track.push(v);
        }
        check(
            "speech_with_pauses_2500",
            &speech_track,
            &build_anchor_indices(speech_track.len()),
        );

        // Custom monotonic anchors exercising duplicate anchors and disjoint window jumps
        check(
            "custom_monotonic_anchors",
            &speech_track,
            &[0, 5, 5, 600, 1900, 2499],
        );
    }
}
