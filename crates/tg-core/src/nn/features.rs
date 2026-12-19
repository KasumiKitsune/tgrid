use std::borrow::Cow;
use std::collections::HashMap;
use std::f64::consts::{PI, TAU};
use std::sync::{Arc, OnceLock, RwLock};

pub const CANONICAL_SAMPLE_RATE: u32 = 16_000;
pub const HOP_SAMPLES: usize = 160;
pub const SUB_HOP_SAMPLES: usize = 80;
pub const WIN_SAMPLES: usize = 400;
pub const N_FFT: usize = 512;
pub const NUM_MEL_BANDS: usize = 24;
pub const FEATURE_DIM: usize = 32;

const SINC_ZERO_CROSSINGS: usize = 16;
const SINC_LUT_PER_ZC: usize = 512;
const SINC_LUT_LEN: usize = SINC_ZERO_CROSSINGS * SINC_LUT_PER_ZC;
const MAX_POLYPHASE_PHASES: u32 = 1024;
const MAX_POLYPHASE_CACHE_ENTRIES: usize = 64;

#[inline]
fn gcd_u32(mut a: u32, mut b: u32) -> u32 {
    while b != 0 {
        let r = a % b;
        a = b;
        b = r;
    }
    a
}

struct PolyphasePlan {
    p: usize,
    q: usize,
    half_r: f64,
    half_r_ceil: usize,
    inv_half_r_lut: f64,
    tap_len: usize,
    /// Flat `[p][tap_len]` normalized `f32` FIR kernels indexed by `rem = (i * q) % p`.
    kernels: Vec<f32>,
}

fn build_polyphase_plan(sample_rate: u32, p: u32, q: u32) -> PolyphasePlan {
    let fs_in = sample_rate as f64;
    let fc = 7600.0_f64.min(0.45 * fs_in);
    let two_fc_norm = 2.0 * fc / fs_in;
    let half_r = (SINC_ZERO_CROSSINGS as f64) / two_fc_norm;
    let half_r_ceil = half_r.ceil() as usize;
    let inv_half_r_lut = (SINC_LUT_LEN as f64) / half_r;
    let tap_len = 2 * half_r_ceil + 1;
    let p_usize = p as usize;
    let lut = hann_sinc_lut();

    let mut kernels = vec![0.0f32; p_usize * tap_len];
    let mut weights_f64 = vec![0.0f64; tap_len];

    for rem in 0..p_usize {
        let frac_pos = (rem as f64) / (p as f64);
        let mut w_sum = 0.0f64;
        for (k, w_slot) in weights_f64.iter_mut().enumerate() {
            let offset = (k as isize) - (half_r_ceil as isize);
            let dist = (frac_pos - (offset as f64)).abs();
            if dist >= half_r {
                *w_slot = 0.0;
                continue;
            }
            let lut_pos = dist * inv_half_r_lut;
            let li = lut_pos as usize;
            let frac = lut_pos - (li as f64);
            let w = (lut[li] as f64) * (1.0 - frac) + (lut[li + 1] as f64) * frac;
            *w_slot = w;
            w_sum += w;
        }
        let dst = &mut kernels[rem * tap_len..(rem + 1) * tap_len];
        if w_sum.abs() > 1e-9 {
            let inv_w = 1.0 / w_sum;
            for (d, &w) in dst.iter_mut().zip(weights_f64.iter()) {
                *d = (w * inv_w) as f32;
            }
        }
    }

    PolyphasePlan {
        p: p_usize,
        q: q as usize,
        half_r,
        half_r_ceil,
        inv_half_r_lut,
        tap_len,
        kernels,
    }
}

fn get_or_build_polyphase_plan(sample_rate: u32, p: u32, q: u32) -> Arc<PolyphasePlan> {
    static CACHE: OnceLock<RwLock<HashMap<u32, Arc<PolyphasePlan>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| RwLock::new(HashMap::new()));

    if let Ok(map) = cache.read() {
        if let Some(plan) = map.get(&sample_rate) {
            return Arc::clone(plan);
        }
    }

    let plan = Arc::new(build_polyphase_plan(sample_rate, p, q));
    if let Ok(mut map) = cache.write() {
        if let Some(existing) = map.get(&sample_rate) {
            return Arc::clone(existing);
        }
        if map.len() < MAX_POLYPHASE_CACHE_ENTRIES {
            map.insert(sample_rate, Arc::clone(&plan));
        }
    }
    plan
}

#[inline]
fn resample_scalar_at(
    clean: &[f32],
    lut: &[f32],
    src_pos: f64,
    half_r: f64,
    half_r_ceil: isize,
    inv_half_r_lut: f64,
) -> f32 {
    let n_in = clean.len() as isize;
    let center = src_pos.floor() as isize;
    let start = (center - half_r_ceil).max(0);
    let end = (center + half_r_ceil).min(n_in - 1);

    let mut acc = 0.0f64;
    let mut w_sum = 0.0f64;
    for idx in start..=end {
        let dist = (src_pos - (idx as f64)).abs();
        if dist >= half_r {
            continue;
        }
        let lut_pos = dist * inv_half_r_lut;
        let li = lut_pos as usize;
        let frac = lut_pos - (li as f64);
        let w = (lut[li] as f64) * (1.0 - frac) + (lut[li + 1] as f64) * frac;
        acc += (clean[idx as usize] as f64) * w;
        w_sum += w;
    }
    if w_sum.abs() > 1e-9 {
        (acc / w_sum) as f32
    } else {
        0.0
    }
}

fn percentile_f64(vals: &[f64], p: f64) -> f64 {
    if vals.is_empty() {
        return -100.0;
    }
    let mut sorted: Vec<f64> = vals.iter().copied().filter(|v| v.is_finite()).collect();
    if sorted.is_empty() {
        return -100.0;
    }
    sorted.sort_by(|a, b| a.total_cmp(b));
    let n = sorted.len();
    if n == 1 {
        return sorted[0];
    }
    let pos = p.clamp(0.0, 1.0) * ((n - 1) as f64);
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    let frac = pos - lo as f64;
    sorted[lo] * (1.0 - frac) + sorted[hi] * frac
}

fn hann_sinc_lut() -> &'static [f32] {
    static LUT: OnceLock<Vec<f32>> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut lut = vec![0.0f32; SINC_LUT_LEN + 2];
        let n_zc = SINC_ZERO_CROSSINGS as f64;
        for i in 0..=SINC_LUT_LEN {
            let r = (i as f64) / (SINC_LUT_LEN as f64); // in [0.0, 1.0]
            let u = n_zc * r;
            let sinc = if u < 1e-12 {
                1.0
            } else {
                let pu = PI * u;
                pu.sin() / pu
            };
            let win = 0.5 * (1.0 + (PI * r).cos());
            lut[i] = (sinc * win) as f32;
        }
        lut[SINC_LUT_LEN + 1] = 0.0;
        lut
    })
}

pub(crate) fn hann_window_400() -> &'static ([f32; WIN_SAMPLES], f64) {
    static HANN: OnceLock<([f32; WIN_SAMPLES], f64)> = OnceLock::new();
    HANN.get_or_init(|| {
        let mut hann = [0.0f32; WIN_SAMPLES];
        let mut s_h = 0.0f64;
        for (i, h) in hann.iter_mut().enumerate() {
            let v = 0.5 - 0.5 * (TAU * (i as f64) / (WIN_SAMPLES as f64)).cos();
            *h = v as f32;
            s_h += v * v;
        }
        (hann, 1.0 / ((N_FFT as f64) * s_h))
    })
}

/// Remove DC mean (replacing non-finite samples with 0.0) and resample to canonical 16,000 Hz
/// using a fixed-table Hann-Sinc band-limited resampler (fc = min(7600 Hz, 0.45 * fs_in), Nz = 16).
pub(crate) const MAX_SAFE_PCM_AMP: f32 = 1.0e7;

#[inline]
pub(crate) fn sanitize_pcm_sample(s: f32) -> f32 {
    if s.is_finite() {
        s.clamp(-MAX_SAFE_PCM_AMP, MAX_SAFE_PCM_AMP)
    } else {
        0.0
    }
}

pub fn resample_to_16k(samples: &[f32], sample_rate: u32) -> Vec<f32> {
    if samples.is_empty() || sample_rate == 0 {
        return Vec::new();
    }

    const HALF_MAX_SAFE_PCM_AMP: f32 = MAX_SAFE_PCM_AMP * 0.5;
    let mut dc_acc = 0.0f64;
    let mut dc_cnt = 0usize;
    let mut all_clean = true;
    let mut all_half_range = true;
    for &s in samples {
        let a = s.abs();
        if a <= MAX_SAFE_PCM_AMP {
            dc_acc += s as f64;
            dc_cnt += 1;
            if a > HALF_MAX_SAFE_PCM_AMP {
                all_half_range = false;
            }
        } else {
            all_clean = false;
            all_half_range = false;
            if s.is_finite() {
                dc_acc += s.clamp(-MAX_SAFE_PCM_AMP, MAX_SAFE_PCM_AMP) as f64;
                dc_cnt += 1;
            }
        }
    }
    let dc_mean = if dc_cnt > 0 {
        (dc_acc / (dc_cnt as f64)) as f32
    } else {
        0.0f32
    };

    if sample_rate == CANONICAL_SAMPLE_RATE {
        if all_clean && dc_mean == 0.0 {
            return samples.to_vec();
        }
        if all_half_range {
            return samples.iter().map(|&s| s - dc_mean).collect();
        }
        return samples
            .iter()
            .map(|&s| {
                if s.is_finite() {
                    (sanitize_pcm_sample(s) - dc_mean).clamp(-MAX_SAFE_PCM_AMP, MAX_SAFE_PCM_AMP)
                } else {
                    0.0
                }
            })
            .collect();
    }

    let clean_cow: Cow<'_, [f32]> = if all_clean && dc_mean == 0.0 {
        Cow::Borrowed(samples)
    } else if all_half_range {
        Cow::Owned(samples.iter().map(|&s| s - dc_mean).collect())
    } else {
        Cow::Owned(
            samples
                .iter()
                .map(|&s| {
                    if s.is_finite() {
                        (sanitize_pcm_sample(s) - dc_mean)
                            .clamp(-MAX_SAFE_PCM_AMP, MAX_SAFE_PCM_AMP)
                    } else {
                        0.0
                    }
                })
                .collect(),
        )
    };
    let clean: &[f32] = &clean_cow;

    let fs_in = sample_rate as f64;
    let fs_out = CANONICAL_SAMPLE_RATE as f64;
    let n_in = clean.len();
    let n_out = ((n_in as f64) * fs_out / fs_in).round().max(1.0) as usize;
    let step_in = fs_in / fs_out;

    let g = gcd_u32(sample_rate, CANONICAL_SAMPLE_RATE);
    let p_u32 = CANONICAL_SAMPLE_RATE / g;
    let q_u32 = sample_rate / g;

    let lut = hann_sinc_lut();
    let mut out = vec![0.0f32; n_out];

    if p_u32 > MAX_POLYPHASE_PHASES {
        let fc = 7600.0_f64.min(0.45 * fs_in);
        let two_fc_norm = 2.0 * fc / fs_in;
        let half_r = (SINC_ZERO_CROSSINGS as f64) / two_fc_norm;
        let half_r_ceil = half_r.ceil() as isize;
        let inv_half_r_lut = (SINC_LUT_LEN as f64) / half_r;
        for (i, slot) in out.iter_mut().enumerate() {
            let src_pos = (i as f64) * step_in;
            *slot = resample_scalar_at(clean, lut, src_pos, half_r, half_r_ceil, inv_half_r_lut);
        }
        return out;
    }

    let plan = get_or_build_polyphase_plan(sample_rate, p_u32, q_u32);
    let half_r = plan.half_r;
    let half_r_ceil_u = plan.half_r_ceil;
    let half_r_ceil_i = half_r_ceil_u as isize;
    let inv_half_r_lut = plan.inv_half_r_lut;
    let tap_len = plan.tap_len;
    let p = plan.p;
    let q = plan.q;

    let (interior_start, interior_end) = if n_in <= 2 * half_r_ceil_u {
        (n_out, n_out)
    } else {
        let min_center = half_r_ceil_u as u64;
        let max_center = (n_in - 1 - half_r_ceil_u) as u64;
        let p64 = p as u64;
        let q64 = q as u64;
        let start = (min_center * p64).div_ceil(q64).min(n_out as u64) as usize;
        let end = ((max_center + 1) * p64).div_ceil(q64).min(n_out as u64) as usize;
        (start, end.max(start))
    };

    // Leading boundary samples with exact truncated f64 renormalization
    for (i, slot) in out[..interior_start].iter_mut().enumerate() {
        let src_pos = (i as f64) * step_in;
        *slot = resample_scalar_at(clean, lut, src_pos, half_r, half_r_ceil_i, inv_half_r_lut);
    }

    // Interior samples with precomputed normalized f32 polyphase kernels + SIMD dot products
    if p == 1 {
        let kernel = &plan.kernels[..tap_len];
        let mut i = interior_start;
        let interior_end_8 = interior_start + ((interior_end - interior_start) & !7);
        while i < interior_end_8 {
            let b0 = i * q - half_r_ceil_u;
            let xs = [
                &clean[b0..b0 + tap_len],
                &clean[b0 + q..b0 + q + tap_len],
                &clean[b0 + 2 * q..b0 + 2 * q + tap_len],
                &clean[b0 + 3 * q..b0 + 3 * q + tap_len],
                &clean[b0 + 4 * q..b0 + 4 * q + tap_len],
                &clean[b0 + 5 * q..b0 + 5 * q + tap_len],
                &clean[b0 + 6 * q..b0 + 6 * q + tap_len],
                &clean[b0 + 7 * q..b0 + 7 * q + tap_len],
            ];
            let vals = crate::fft_pow2::dot8_f32_simd(xs, kernel);
            out[i..i + 8].copy_from_slice(&vals);
            i += 8;
        }
        while i < interior_end {
            let b = i * q - half_r_ceil_u;
            out[i] = crate::fft_pow2::dot_f32_simd(&clean[b..b + tap_len], kernel);
            i += 1;
        }
    } else if interior_start < interior_end {
        let num = (interior_start as u64) * (q as u64);
        let p64 = p as u64;
        let mut center = (num / p64) as usize;
        let mut rem = (num % p64) as usize;
        let q_div_p = q / p;
        let q_mod_p = q % p;

        for slot in &mut out[interior_start..interior_end] {
            let base = center - half_r_ceil_u;
            let k_off = rem * tap_len;
            let kernel = &plan.kernels[k_off..k_off + tap_len];
            *slot = crate::fft_pow2::dot_f32_simd(&clean[base..base + tap_len], kernel);

            center += q_div_p;
            rem += q_mod_p;
            if rem >= p {
                rem -= p;
                center += 1;
            }
        }
    }

    // Trailing boundary samples with exact truncated f64 renormalization
    for (idx, slot) in out[interior_end..].iter_mut().enumerate() {
        let i = interior_end + idx;
        let src_pos = (i as f64) * step_in;
        *slot = resample_scalar_at(clean, lut, src_pos, half_r, half_r_ceil_i, inv_half_r_lut);
    }

    out
}

#[inline]
fn hz_to_mel_htk(hz: f64) -> f64 {
    2595.0 * (1.0 + hz / 700.0).log10()
}

#[inline]
fn mel_to_hz_htk(mel: f64) -> f64 {
    700.0 * (10.0_f64.powf(mel / 2595.0) - 1.0)
}

fn mel_bank_24() -> &'static [Vec<(usize, f64)>] {
    static BANK: OnceLock<Vec<Vec<(usize, f64)>>> = OnceLock::new();
    BANK.get_or_init(|| {
        let half = N_FFT / 2;
        let df = (CANONICAL_SAMPLE_RATE as f64) / (N_FFT as f64);

        let mut g_pre = vec![0.0f64; half + 1];
        for (k, g) in g_pre.iter_mut().enumerate() {
            *g = 1.0 + 0.97 * 0.97 - 2.0 * 0.97 * (TAU * (k as f64) / (N_FFT as f64)).cos();
        }

        let mel_lo = hz_to_mel_htk(60.0);
        let mel_hi = hz_to_mel_htk(7600.0);
        let mut hz_pts = [0.0f64; NUM_MEL_BANDS + 2];
        for (i, pt) in hz_pts.iter_mut().enumerate() {
            let mel = mel_lo + (mel_hi - mel_lo) * (i as f64) / ((NUM_MEL_BANDS + 1) as f64);
            *pt = mel_to_hz_htk(mel);
        }

        let mut bank = Vec::with_capacity(NUM_MEL_BANDS);
        for b in 0..NUM_MEL_BANDS {
            let f_l = hz_pts[b];
            let f_c = hz_pts[b + 1];
            let f_r = hz_pts[b + 2];
            let mut weights = Vec::new();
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
                    weights.push((k, w * g_pre[k]));
                }
            }
            if weights.is_empty() {
                let k_nearest = ((f_c / df).round() as usize).clamp(0, half);
                weights.push((k_nearest, g_pre[k_nearest]));
            }
            bank.push(weights);
        }
        bank
    })
}

fn compute_e_ref_per_frame(e_tot: &[f64]) -> Vec<f64> {
    let t_len = e_tot.len();
    if t_len == 0 {
        return Vec::new();
    }
    if t_len <= 1200 {
        let e_ref = percentile_f64(e_tot, 0.95).max(-45.0);
        return vec![e_ref; t_len];
    }

    // Sliding symmetric window [t - 400, t + 400] (8s total), sampled every 20 frames + linear interp
    const STEP: usize = 20;
    const HALF_WIN: usize = 400;
    let mut anchors: Vec<(usize, f64)> = Vec::with_capacity(t_len / STEP + 2);
    let mut t = 0usize;
    while t < t_len {
        let lo = t.saturating_sub(HALF_WIN);
        let hi = (t + HALF_WIN).min(t_len - 1);
        let val = percentile_f64(&e_tot[lo..=hi], 0.95).max(-45.0);
        anchors.push((t, val));
        t += STEP;
    }
    if anchors.last().map(|a| a.0) != Some(t_len - 1) {
        let last = t_len - 1;
        let lo = last.saturating_sub(HALF_WIN);
        let val = percentile_f64(&e_tot[lo..=last], 0.95).max(-45.0);
        anchors.push((last, val));
    }

    let mut out = vec![-45.0f64; t_len];
    for w in anchors.windows(2) {
        let (t0, v0) = w[0];
        let (t1, v1) = w[1];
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
fn norm_db(val: f64, e_ref: f64) -> f32 {
    (((val - e_ref).clamp(-55.0, 5.0) + 25.0) / 30.0) as f32
}

/// Extracted 32-dim frame-major features `[T, 32]` at 10 ms hop (100 Hz).
/// Frame `t` covers `[10t ms, 10t + 10ms)` with center `10t + 5ms`.
#[derive(Debug, Clone)]
pub struct AcousticFeatures {
    pub num_frames: usize,
    pub data: Vec<f32>, // length = num_frames * 32
    pub e_tot_db: Vec<f64>,
    pub e_ref_db: Vec<f64>,
}

/// Extract 32-dim features from arbitrary sample-rate mono PCM.
pub fn extract_features(samples: &[f32], sample_rate: u32) -> AcousticFeatures {
    let x16 = resample_to_16k(samples, sample_rate);
    extract_features_from_clean_16k(&x16)
}

/// Extract 32-dim features from DC-removed 16,000 Hz mono PCM.
pub fn extract_features_from_clean_16k(x: &[f32]) -> AcousticFeatures {
    if x.is_empty() {
        return AcousticFeatures {
            num_frames: 0,
            data: Vec::new(),
            e_tot_db: Vec::new(),
            e_ref_db: Vec::new(),
        };
    }

    let n = x.len();
    let t_len = ((n + SUB_HOP_SAMPLES) / HOP_SAMPLES).max(1);
    let half_fft = N_FFT / 2;
    let df = (CANONICAL_SAMPLE_RATE as f64) / (N_FFT as f64);

    let (hann, power_norm) = hann_window_400();
    let power_norm = *power_norm;
    let mel_bank = mel_bank_24();
    let tot_bins: Vec<usize> = (0..=half_fft)
        .filter(|&k| {
            let f = (k as f64) * df;
            (60.0..=7600.0).contains(&f)
        })
        .collect();

    let mut mel_db = vec![[-100.0f64; NUM_MEL_BANDS]; t_len];
    let mut e_tot = vec![-100.0f64; t_len];
    let mut sub_db = vec![[-100.0f64; 4]; t_len];
    let mut zcr_norm = vec![0.0f32; t_len];

    let sample_at = |idx: isize| -> f32 {
        if idx >= 0 && (idx as usize) < n {
            sanitize_pcm_sample(x[idx as usize])
        } else {
            0.0
        }
    };

    let rfft = crate::fft_pow2::plan_real_fft_f32(N_FFT);
    let mut fft_scratch = rfft.make_scratch();
    let mut frame_buf = [0.0f32; N_FFT];
    let mut power_f32 = [0.0f32; N_FFT / 2 + 1];
    let mut spec = [0.0f64; N_FFT / 2 + 1];

    for t_idx in 0..t_len {
        frame_buf[WIN_SAMPLES..].fill(0.0);
        let c0 = (t_idx * HOP_SAMPLES + SUB_HOP_SAMPLES) as isize;
        let s0 = c0 - (WIN_SAMPLES as isize) / 2;
        for j in 0..WIN_SAMPLES {
            frame_buf[j] = sample_at(s0 + j as isize) * hann[j];
        }
        rfft.forward_power(&frame_buf, half_fft, &mut power_f32, &mut fft_scratch);
        spec[0] = (power_f32[0] as f64) * power_norm;
        spec[half_fft] = (power_f32[half_fft] as f64) * power_norm;
        let pn2 = 2.0 * power_norm;
        for kb in 1..half_fft {
            spec[kb] = (power_f32[kb] as f64) * pn2;
        }

        let mut tot_p = 0.0f64;
        for &b in &tot_bins {
            tot_p += spec[b];
        }
        e_tot[t_idx] = 10.0 * (tot_p + 1e-10).log10();
        for (b_idx, weights) in mel_bank.iter().enumerate() {
            let mut ms = 0.0f64;
            for &(bin, w) in weights {
                ms += w * spec[bin];
            }
            mel_db[t_idx][b_idx] = 10.0 * (ms + 1e-10).log10();
        }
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

        sub_db[t][0] = 10.0 * (e0 * inv_sub + 1e-10).log10();
        sub_db[t][1] = 10.0 * (e1 * inv_sub + 1e-10).log10();
        sub_db[t][2] = 10.0 * (hf0 * inv_sub + 1e-10).log10();
        sub_db[t][3] = 10.0 * (hf1 * inv_sub + 1e-10).log10();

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

    let e_ref = compute_e_ref_per_frame(&e_tot);

    // 4 kHz decimated autocorrelation voicing (30 ms = 480 samples, decim = 4, n_p = 120)
    const DECIM: usize = 4;
    const N_P: usize = 120;
    const TAU_MIN: usize = 8; // floor(4000 / 450)
    const TAU_MAX: usize = 54; // ceil(4000 / 75)
    let mut u = [0.0f32; N_P];
    let mut prefix_e = [0.0f64; N_P + 1];
    let mut voicing = vec![0.0f32; t_len];

    for t in 0..t_len {
        let gate = (e_ref[t] - 40.0).max(-55.0);
        if e_tot[t] <= gate {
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

    // Assemble final [T, 32] feature matrix
    let mut data = vec![0.0f32; t_len * FEATURE_DIM];
    for t in 0..t_len {
        let row = &mut data[t * FEATURE_DIM..(t + 1) * FEATURE_DIM];
        let er = e_ref[t];
        for b in 0..NUM_MEL_BANDS {
            row[b] = norm_db(mel_db[t][b], er);
        }
        row[24] = norm_db(sub_db[t][0], er);
        row[25] = norm_db(sub_db[t][1], er);
        row[26] = norm_db(sub_db[t][2], er);
        row[27] = norm_db(sub_db[t][3], er);

        // ch[29]: normalized spectral tilt mean(M~[16..24]) - mean(M~[0..6])
        let hi_mean: f32 = row[16..24].iter().sum::<f32>() / 8.0;
        let lo_mean: f32 = row[0..6].iter().sum::<f32>() / 6.0;
        row[29] = (hi_mean - lo_mean).clamp(-1.0, 1.0);

        row[30] = zcr_norm[t];
        row[31] = voicing[t];
    }

    // ch[28]: half-wave rectified positive spectral flux ||max(0, M~_t - M~_{t-1})||_2 / 2.5
    for t in 1..t_len {
        let prev_off = (t - 1) * FEATURE_DIM;
        let cur_off = t * FEATURE_DIM;
        let mut sq = 0.0f32;
        for b in 0..NUM_MEL_BANDS {
            let d = (data[cur_off + b] - data[prev_off + b]).max(0.0);
            sq += d * d;
        }
        data[cur_off + 28] = (sq.sqrt() / 2.5).clamp(0.0, 1.0);
    }

    AcousticFeatures {
        num_frames: t_len,
        data,
        e_tot_db: e_tot,
        e_ref_db: e_ref,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_features_clean_16k_handles_nan_inf_and_f32_max_without_nan() {
        let mut x = vec![0.15f32; 3200];
        x[0] = f32::NAN;
        x[1] = f32::INFINITY;
        x[2] = f32::NEG_INFINITY;
        x[10] = f32::MAX;
        x[11] = -f32::MAX;
        x[250] = f32::MAX;

        let f_direct = extract_features_from_clean_16k(&x);
        assert!(f_direct.num_frames > 0);
        assert!(f_direct.data.iter().all(|v| v.is_finite()));
        assert!(f_direct.e_tot_db.iter().all(|v| v.is_finite()));
        assert!(f_direct.e_ref_db.iter().all(|v| v.is_finite()));

        let f_resampled = extract_features(&x, 48_000);
        assert!(f_resampled.num_frames > 0);
        assert!(f_resampled.data.iter().all(|v| v.is_finite()));
        assert!(f_resampled.e_tot_db.iter().all(|v| v.is_finite()));
    }

    fn resample_to_16k_scalar_ref(samples: &[f32], sample_rate: u32) -> Vec<f32> {
        if samples.is_empty() || sample_rate == 0 {
            return Vec::new();
        }
        let mut dc_acc = 0.0f64;
        let mut dc_cnt = 0usize;
        for &s in samples {
            if s.is_finite() {
                dc_acc += sanitize_pcm_sample(s) as f64;
                dc_cnt += 1;
            }
        }
        let dc_mean = if dc_cnt > 0 {
            (dc_acc / (dc_cnt as f64)) as f32
        } else {
            0.0f32
        };
        let clean: Vec<f32> = samples
            .iter()
            .map(|&s| {
                if s.is_finite() {
                    (sanitize_pcm_sample(s) - dc_mean).clamp(-MAX_SAFE_PCM_AMP, MAX_SAFE_PCM_AMP)
                } else {
                    0.0
                }
            })
            .collect();
        if sample_rate == CANONICAL_SAMPLE_RATE {
            return clean;
        }
        let fs_in = sample_rate as f64;
        let fs_out = CANONICAL_SAMPLE_RATE as f64;
        let n_in = clean.len();
        let n_out = ((n_in as f64) * fs_out / fs_in).round().max(1.0) as usize;
        let fc = 7600.0_f64.min(0.45 * fs_in);
        let two_fc_norm = 2.0 * fc / fs_in;
        let half_r = (SINC_ZERO_CROSSINGS as f64) / two_fc_norm;
        let half_r_ceil = half_r.ceil() as isize;
        let inv_half_r_lut = (SINC_LUT_LEN as f64) / half_r;
        let step_in = fs_in / fs_out;
        let lut = hann_sinc_lut();
        let mut out = vec![0.0f32; n_out];
        for (i, slot) in out.iter_mut().enumerate() {
            let src_pos = (i as f64) * step_in;
            *slot = resample_scalar_at(&clean, lut, src_pos, half_r, half_r_ceil, inv_half_r_lut);
        }
        out
    }

    fn make_test_signal(sample_rate: u32, duration_sec: f64, dc_offset: f32) -> Vec<f32> {
        let n = (sample_rate as f64 * duration_sec).round() as usize;
        let fs = sample_rate as f64;
        (0..n)
            .map(|i| {
                let t = (i as f64) / fs;
                let s = 0.45 * (TAU * 220.0 * t).sin()
                    + 0.30 * (TAU * 1350.0 * t + 0.4).sin()
                    + 0.15 * (TAU * 3800.0 * t + 1.1).sin();
                s as f32 + dc_offset
            })
            .collect()
    }

    #[test]
    fn resample_to_16k_polyphase_matches_scalar_reference_across_rates() {
        let rates = [8_000u32, 16_000, 24_000, 44_100, 48_000, 96_000, 44_101];
        for &sr in &rates {
            for &dc in &[0.0f32, 0.35f32] {
                let sig = make_test_signal(sr, 0.25, dc);
                let got = resample_to_16k(&sig, sr);
                let expected = resample_to_16k_scalar_ref(&sig, sr);
                assert_eq!(
                    got.len(),
                    expected.len(),
                    "length mismatch for sr={sr}, dc={dc}"
                );
                let max_diff = got
                    .iter()
                    .zip(expected.iter())
                    .map(|(&a, &b)| (a - b).abs())
                    .fold(0.0f32, f32::max);
                assert!(
                    max_diff < 1e-5,
                    "sr={sr}, dc={dc}: max_abs_diff={max_diff:.3e} >= 1e-5"
                );
            }
        }
    }

    #[test]
    fn resample_to_16k_handles_zero_dc_borrow_short_empty_and_nonfinite_inputs() {
        // Empty and zero sample rate
        assert!(resample_to_16k(&[], 48_000).is_empty());
        assert!(resample_to_16k(&[0.1, -0.1], 0).is_empty());

        // Exact zero-DC signal (exercises zero-copy borrow path)
        let mut zero_dc = vec![0.0f32; 4800];
        for i in 0..2400 {
            let v = ((i as f32) * 0.013).sin() * 0.5;
            zero_dc[2 * i] = v;
            zero_dc[2 * i + 1] = -v;
        }
        let got_zdc = resample_to_16k(&zero_dc, 48_000);
        let ref_zdc = resample_to_16k_scalar_ref(&zero_dc, 48_000);
        let max_diff_zdc = got_zdc
            .iter()
            .zip(ref_zdc.iter())
            .map(|(&a, &b)| (a - b).abs())
            .fold(0.0f32, f32::max);
        assert!(
            max_diff_zdc < 1e-5,
            "zero-DC borrow path diff={max_diff_zdc:.3e}"
        );

        // Short signal (all samples are boundary samples)
        let short = vec![0.2f32, -0.3, 0.5, -0.1, 0.05];
        for &sr in &[8_000u32, 44_100, 48_000, 96_000] {
            let got = resample_to_16k(&short, sr);
            let expected = resample_to_16k_scalar_ref(&short, sr);
            assert_eq!(got, expected, "short boundary parity mismatch at sr={sr}");
        }

        // NaN / Inf / out-of-range inputs
        let mut dirty = make_test_signal(48_000, 0.1, 0.1);
        dirty[0] = f32::NAN;
        dirty[17] = f32::INFINITY;
        dirty[100] = f32::NEG_INFINITY;
        dirty[500] = f32::MAX;
        dirty[501] = -f32::MAX;
        for &sr in &[16_000u32, 44_100, 48_000, 44_101] {
            let got = resample_to_16k(&dirty, sr);
            let expected = resample_to_16k_scalar_ref(&dirty, sr);
            assert_eq!(got.len(), expected.len());
            assert!(got.iter().all(|v| v.is_finite()));
            let max_rel = got
                .iter()
                .zip(expected.iter())
                .map(|(&a, &b)| (a - b).abs() / b.abs().max(1.0))
                .fold(0.0f32, f32::max);
            assert!(
                max_rel < 1e-5,
                "dirty input sr={sr}: max_rel_diff={max_rel:.3e}"
            );
        }
    }
}
