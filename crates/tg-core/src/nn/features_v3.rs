use crate::nn::features::{
    resample_to_16k, sanitize_pcm_sample, CANONICAL_SAMPLE_RATE, HOP_SAMPLES, N_FFT,
    SUB_HOP_SAMPLES,
};
use crate::nn::features_v2::{
    build_anchor_indices, compute_sliding_p08_1d, prescan_global_energy_profile,
    GlobalEnergyProfile, NOISE_FLOOR_HALF_WIN,
};
use std::f64::consts::TAU;
use std::sync::OnceLock;

pub const NUM_MEL_BANDS_V3: usize = 40;
pub const FEATURE_DIM_V3: usize = 64;
pub const WIN_SAMPLES_V3: usize = 320; // 20 ms @ 16 kHz

const CMN_HALF_WIN: usize = 400; // +/- 4.0 s

#[inline]
fn hz_to_mel_htk(hz: f64) -> f64 {
    2595.0 * (1.0 + hz / 700.0).log10()
}

#[inline]
fn mel_to_hz_htk(mel: f64) -> f64 {
    700.0 * (10.0_f64.powf(mel / 2595.0) - 1.0)
}

fn hann_window_320() -> &'static ([f32; WIN_SAMPLES_V3], f64) {
    static HANN: OnceLock<([f32; WIN_SAMPLES_V3], f64)> = OnceLock::new();
    HANN.get_or_init(|| {
        let mut hann = [0.0f32; WIN_SAMPLES_V3];
        let mut s_h = 0.0f64;
        for (i, h) in hann.iter_mut().enumerate() {
            let v = 0.5 - 0.5 * (TAU * (i as f64) / (WIN_SAMPLES_V3 as f64)).cos();
            *h = v as f32;
            s_h += v * v;
        }
        (hann, 1.0 / ((N_FFT as f64) * s_h))
    })
}

struct MelBankV3 {
    weights: Vec<Vec<(usize, f64)>>,
    cmn_groups: [Vec<usize>; 4],
}

/// 40-band HTK-Mel filterbank over 60–7800 Hz:
/// - `hz_pts[0..=22]`: 23 Mel-linear points in `[60.0, 2500.0] Hz` (22 bands `ch[0..22]`)
/// - `hz_pts[23..=41]`: 19 Mel-linear points in `(2500.0, 7800.0] Hz` (18 bands `ch[22..40]`)
/// Area-normalized triangles multiplied by 0.97 pre-emphasis power gain, plus 4 CMN band groups
/// partitioned by Mel center frequency `[60..400), [400..1200), [1200..3000), [3000..7800]`.
fn mel_bank_40() -> &'static MelBankV3 {
    static BANK: OnceLock<MelBankV3> = OnceLock::new();
    BANK.get_or_init(|| {
        let half = N_FFT / 2;
        let df = (CANONICAL_SAMPLE_RATE as f64) / (N_FFT as f64);

        let mut g_pre = vec![0.0f64; half + 1];
        for (k, g) in g_pre.iter_mut().enumerate() {
            *g = 1.0 + 0.97 * 0.97 - 2.0 * 0.97 * (TAU * (k as f64) / (N_FFT as f64)).cos();
        }

        let mel_60 = hz_to_mel_htk(60.0);
        let mel_2500 = hz_to_mel_htk(2500.0);
        let mel_7800 = hz_to_mel_htk(7800.0);

        let mut hz_pts = [0.0f64; NUM_MEL_BANDS_V3 + 2];
        for i in 0..=22 {
            let mel = mel_60 + (mel_2500 - mel_60) * (i as f64) / 22.0;
            hz_pts[i] = mel_to_hz_htk(mel);
        }
        for j in 1..=19 {
            let mel = mel_2500 + (mel_7800 - mel_2500) * (j as f64) / 19.0;
            hz_pts[22 + j] = mel_to_hz_htk(mel);
        }

        let mut bank = Vec::with_capacity(NUM_MEL_BANDS_V3);
        let mut cmn_groups: [Vec<usize>; 4] = [Vec::new(), Vec::new(), Vec::new(), Vec::new()];

        for b in 0..NUM_MEL_BANDS_V3 {
            let f_l = hz_pts[b];
            let f_c = hz_pts[b + 1];
            let f_r = hz_pts[b + 2];

            if f_c < 400.0 {
                cmn_groups[0].push(b);
            } else if f_c < 1200.0 {
                cmn_groups[1].push(b);
            } else if f_c < 3000.0 {
                cmn_groups[2].push(b);
            } else {
                cmn_groups[3].push(b);
            }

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

        MelBankV3 {
            weights: bank,
            cmn_groups,
        }
    })
}

#[inline]
fn snr_norm(val_db: f64, floor_db: f64) -> f32 {
    ((val_db - floor_db).clamp(-5.0, 45.0) / 35.0) as f32
}

/// Extracted 64-dim frame-major features `[T, 64]` at 10 ms hop (100 Hz) for `SegNetV3`.
#[derive(Debug, Clone)]
pub struct AcousticFeaturesV3 {
    pub num_frames: usize,
    pub data: Vec<f32>, // length = num_frames * 64
    pub e_tot_db: Vec<f64>,
    pub noise_floor_tot_db: Vec<f64>,
    pub global_profile: GlobalEnergyProfile,
}

/// Extract 64-dim `features_v3` from arbitrary sample-rate mono PCM.
pub fn extract_features_v3(
    samples: &[f32],
    sample_rate: u32,
    global_profile: Option<GlobalEnergyProfile>,
) -> AcousticFeaturesV3 {
    let x16 = resample_to_16k(samples, sample_rate);
    extract_features_v3_from_clean_16k(&x16, global_profile)
}

/// Extract 64-dim `features_v3` from DC-removed 16,000 Hz mono PCM.
pub fn extract_features_v3_from_clean_16k(
    x: &[f32],
    global_profile: Option<GlobalEnergyProfile>,
) -> AcousticFeaturesV3 {
    if x.is_empty() {
        return AcousticFeaturesV3 {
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

    let (hann, power_norm) = hann_window_320();
    let power_norm = *power_norm;
    let mel_bank = mel_bank_40();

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

    let mut mel_db_by_band = vec![vec![-100.0f64; t_len]; NUM_MEL_BANDS_V3];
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

    // Cached SIMD f32 Real FFT (20 ms Hann window zero-padded to 512)
    let rfft = crate::fft_pow2::plan_real_fft_f32(N_FFT);
    let mut fft_scratch = rfft.make_scratch();
    let mut frame_buf = [0.0f32; N_FFT];
    let mut power_f32 = [0.0f32; N_FFT / 2 + 1];
    let mut spec = [0.0f64; N_FFT / 2 + 1];
    let pn2 = 2.0 * power_norm;

    for t_idx in 0..t_len {
        frame_buf[WIN_SAMPLES_V3..].fill(0.0);
        let c = (t_idx * HOP_SAMPLES + SUB_HOP_SAMPLES) as isize;
        let s = c - (WIN_SAMPLES_V3 as isize) / 2; // t*160 - 80
        for j in 0..WIN_SAMPLES_V3 {
            frame_buf[j] = sample_at(s + j as isize) * hann[j];
        }
        rfft.forward_power(&frame_buf, half_fft, &mut power_f32, &mut fft_scratch);

        spec[0] = (power_f32[0] as f64) * power_norm;
        spec[half_fft] = (power_f32[half_fft] as f64) * power_norm;
        for kb in 1..half_fft {
            spec[kb] = (power_f32[kb] as f64) * pn2;
        }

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

        for (b_idx, weights) in mel_bank.weights.iter().enumerate() {
            let mut ms = 0.0f64;
            for &(bin, w) in weights {
                ms += w * spec[bin];
            }
            mel_db_by_band[b_idx][t_idx] = 10.0 * (ms + 1e-10).log10();
        }
    }

    // 5 ms subframes & 20 ms ZCR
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

        // 20 ms ZCR over [t*160 - 80, t*160 + 240)
        let s = (t * HOP_SAMPLES) as isize - (WIN_SAMPLES_V3 as isize) / 2 + (SUB_HOP_SAMPLES as isize);
        let mut prev = sample_at(s);
        let mut crossings = 0u32;
        for j in 1..WIN_SAMPLES_V3 {
            let cur = sample_at(s + j as isize);
            if (prev >= 0.0 && cur < 0.0) || (prev < 0.0 && cur >= 0.0) {
                crossings += 1;
            }
            prev = cur;
        }
        let zcr = (crossings as f64) / ((WIN_SAMPLES_V3 - 1) as f64);
        zcr_norm[t] = (zcr / 0.5).clamp(0.0, 1.0) as f32;
    }

    // Sliding +/-4s P08 noise floor + P0-1 global noise floor cap
    let anchors = build_anchor_indices(t_len);
    let mut scratch = Vec::with_capacity(NOISE_FLOOR_HALF_WIN * 2 + 1);
    let mut n_mel_by_band = Vec::with_capacity(NUM_MEL_BANDS_V3);
    for b in 0..NUM_MEL_BANDS_V3 {
        n_mel_by_band.push(compute_sliding_p08_1d(&mel_db_by_band[b], &anchors, &mut scratch));
    }
    let mut n_tot = compute_sliding_p08_1d(&e_tot, &anchors, &mut scratch);
    let mut n_sub_e = compute_sliding_p08_1d(&sub_e_mean, &anchors, &mut scratch);
    let mut n_hf = compute_sliding_p08_1d(&sub_hf_mean, &anchors, &mut scratch);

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

    // P0-1 noise floor cap using whole-recording noise_floor_db + 6.0 dB
    if profile.noise_floor_db.is_finite() {
        let cap_db = profile.noise_floor_db + 6.0;
        for t in 0..t_len {
            let raw = n_tot[t];
            let capped = raw.min(cap_db);
            let delta_n = raw - capped;
            if delta_n > 0.0 {
                n_tot[t] = capped;
                n_sub_e[t] -= delta_n;
                n_hf[t] -= delta_n;
                for band in &mut n_mel_by_band {
                    band[t] -= delta_n;
                }
            }
        }
    }

    // Speech-gated exact O(T) prefix-sum local CMN over 4 spectral bands (+/-400 frames)
    let mut band_db = [
        vec![0.0f64; t_len],
        vec![0.0f64; t_len],
        vec![0.0f64; t_len],
        vec![0.0f64; t_len],
    ];
    for g in 0..4 {
        let idxs = &mel_bank.cmn_groups[g];
        let inv_cnt = 1.0 / (idxs.len().max(1) as f64);
        for t in 0..t_len {
            let mut sum = 0.0f64;
            for &b in idxs {
                sum += mel_db_by_band[b][t];
            }
            band_db[g][t] = sum * inv_cnt;
        }
    }

    let mut sp_cnt_pref = vec![0usize; t_len + 1];
    let mut sp_sum_pref = [
        vec![0.0f64; t_len + 1],
        vec![0.0f64; t_len + 1],
        vec![0.0f64; t_len + 1],
        vec![0.0f64; t_len + 1],
    ];
    let mut all_sum_pref = [
        vec![0.0f64; t_len + 1],
        vec![0.0f64; t_len + 1],
        vec![0.0f64; t_len + 1],
        vec![0.0f64; t_len + 1],
    ];
    for t in 0..t_len {
        let is_sp = e_tot[t] > n_tot[t] + 6.0;
        sp_cnt_pref[t + 1] = sp_cnt_pref[t] + usize::from(is_sp);
        for g in 0..4 {
            let v = band_db[g][t];
            all_sum_pref[g][t + 1] = all_sum_pref[g][t] + v;
            sp_sum_pref[g][t + 1] = sp_sum_pref[g][t] + if is_sp { v } else { 0.0 };
        }
    }

    // 4 kHz boxcar-4x decimated YIN CMND (N_P = 128 -> 512 raw samples starting at t*160 - 176,
    // integration W = 60, lags tau in 7..=67 covering 60..571 Hz)
    const DECIM: usize = 4;
    const N_P: usize = 128;
    const YIN_W: usize = 60;
    const TAU_MIN: usize = 7;
    const TAU_MAX: usize = 67;
    let mut u = [0.0f32; N_P];
    let mut prefix_e = [0.0f64; N_P + 1];
    let mut cmnd = [1.0f64; TAU_MAX + 1];
    let mut log_f0 = vec![0.0f32; t_len];
    let mut v_conf = vec![0.0f32; t_len];
    let mut hnr = vec![0.0f32; t_len];

    for t in 0..t_len {
        if e_tot[t] <= n_tot[t] + 3.0 || e_tot[t] <= -68.0 {
            continue;
        }
        let center = (t * HOP_SAMPLES + SUB_HOP_SAMPLES) as isize;
        let win_start = center - ((N_P * DECIM) as isize) / 2; // t*160 - 176
        prefix_e[0] = 0.0;
        for i in 0..N_P {
            let base = win_start + (i * DECIM) as isize;
            let val = 0.25f32
                * (sample_at(base)
                    + sample_at(base + 1)
                    + sample_at(base + 2)
                    + sample_at(base + 3));
            u[i] = val;
            let vd = val as f64;
            prefix_e[i + 1] = prefix_e[i] + vd * vd;
        }

        let e0 = prefix_e[YIN_W];
        let mut running_sum = 0.0f64;
        cmnd[0] = 1.0;
        for tau in 1..=TAU_MAX {
            let e_tau = prefix_e[tau + YIN_W] - prefix_e[tau];
            let cross = crate::fft_pow2::dot_f32_simd(&u[..YIN_W], &u[tau..tau + YIN_W]) as f64;
            let d_tau = (e0 + e_tau - 2.0 * cross).max(0.0);
            running_sum += d_tau;
            cmnd[tau] = if running_sum > 1e-12 {
                d_tau * (tau as f64) / running_sum
            } else {
                1.0
            };
        }

        // Classic YIN Step 4 (de Cheveigne & Kawahara 2002): pick the first dip below 0.15
        // and walk to its local minimum (prevents octave-halving onto 2*tau); fallback to argmin.
        const YIN_THRESH: f64 = 0.15;
        let mut best_tau = TAU_MIN;
        let mut found = false;
        let mut tau = TAU_MIN;
        while tau <= TAU_MAX {
            if cmnd[tau] < YIN_THRESH {
                while tau + 1 <= TAU_MAX && cmnd[tau + 1] < cmnd[tau] {
                    tau += 1;
                }
                best_tau = tau;
                found = true;
                break;
            }
            tau += 1;
        }
        if !found {
            let mut d_best = cmnd[TAU_MIN];
            for t_i in (TAU_MIN + 1)..=TAU_MAX {
                if cmnd[t_i] < d_best {
                    d_best = cmnd[t_i];
                    best_tau = t_i;
                }
            }
        }
        let d_min = cmnd[best_tau];

        let tau_star = if best_tau > TAU_MIN && best_tau < TAU_MAX {
            let dl = cmnd[best_tau - 1];
            let dc = cmnd[best_tau];
            let dr = cmnd[best_tau + 1];
            let denom = dl - 2.0 * dc + dr;
            let delta = if denom > 1e-12 {
                (0.5 * (dl - dr) / denom).clamp(-0.5, 0.5)
            } else {
                0.0
            };
            ((best_tau as f64) + delta).clamp(TAU_MIN as f64, TAU_MAX as f64)
        } else {
            best_tau as f64
        };

        let vc = (1.0 - d_min).clamp(0.0, 1.0);
        let lf0 = (((4000.0 / tau_star) / 150.0).log2() / 2.0).clamp(-1.0, 1.0) * vc;
        let h = (((1.0 - d_min.min(0.999)) / d_min.max(0.001)).log10() / 2.5).clamp(-1.0, 1.0);

        v_conf[t] = vc as f32;
        log_f0[t] = lf0 as f32;
        hnr[t] = h as f32;
    }

    // Assemble final [T, 64] feature matrix
    let mut data = vec![0.0f32; t_len * FEATURE_DIM_V3];
    for t in 0..t_len {
        let row = &mut data[t * FEATURE_DIM_V3..(t + 1) * FEATURE_DIM_V3];

        // ch[0..40]: 40-band Mel SNR (22 low [60..2500] + 18 high [2500..7800])
        for b in 0..NUM_MEL_BANDS_V3 {
            row[b] = snr_norm(mel_db_by_band[b][t], n_mel_by_band[b][t]);
        }

        // ch[40..44]: 4 speech-gated local CMN bands
        let lo = t.saturating_sub(CMN_HALF_WIN);
        let hi = (t + CMN_HALF_WIN).min(t_len - 1);
        let sp_cnt = sp_cnt_pref[hi + 1] - sp_cnt_pref[lo];
        let all_cnt = (hi - lo + 1) as f64;
        for g in 0..4 {
            let cmn = if sp_cnt >= 5 {
                (sp_sum_pref[g][hi + 1] - sp_sum_pref[g][lo]) / (sp_cnt as f64)
            } else {
                (all_sum_pref[g][hi + 1] - all_sum_pref[g][lo]) / all_cnt
            };
            row[40 + g] = ((band_db[g][t] - cmn) / 20.0).clamp(-2.5, 2.5) as f32;
        }

        // ch[44..48]: abs energy, full-band SNR, rel peak_ref, 60-350 Hz voicing bar
        row[44] = ((e_tot[t] + 70.0) / 70.0).clamp(0.0, 1.0) as f32;
        row[45] = snr_norm(e_tot[t], n_tot[t]);
        row[46] = ((e_tot[t] - global_peak_ref + 45.0) / 45.0).clamp(0.0, 1.0) as f32;
        row[47] = vbar_ratio[t];

        // ch[48..54]: 5 ms subframes & signed tanh deltas
        row[48] = snr_norm(sub_e0[t], n_sub_e[t]);
        row[49] = snr_norm(sub_e1[t], n_sub_e[t]);
        row[50] = snr_norm(sub_hf0[t], n_hf[t]);
        row[51] = snr_norm(sub_hf1[t], n_hf[t]);
        row[52] = if t > 0 {
            ((sub_e0[t] - sub_e1[t - 1]) / 15.0).tanh() as f32
        } else {
            0.0
        };
        row[53] = ((sub_e1[t] - sub_e0[t]) / 15.0).tanh() as f32;

        // ch[56]: spectral tilt (high 18 bands minus low 22 bands)
        let mut hi_sum = 0.0f64;
        for b in 22..40 {
            hi_sum += mel_db_by_band[b][t];
        }
        let mut lo_sum = 0.0f64;
        for b in 0..22 {
            lo_sum += mel_db_by_band[b][t];
        }
        row[56] = (((hi_sum / 18.0 - lo_sum / 22.0) / 30.0).clamp(-1.5, 1.5)) as f32;

        // ch[57], ch[59..64]: YIN F0, v_conf, HNR, 20 ms ZCR, flatness, centroid
        row[57] = log_f0[t];
        row[59] = v_conf[t];
        row[60] = hnr[t];
        row[61] = zcr_norm[t];
        row[62] = flatness[t];
        row[63] = centroid[t];
    }

    // Zero-bias central-diff channels: ch[54] pos Mel SNR flux, ch[55] neg Mel SNR flux, ch[58] delta log-F0
    for t in 0..t_len {
        let tm = t.saturating_sub(1);
        let tp = (t + 1).min(t_len - 1);
        let off_m = tm * FEATURE_DIM_V3;
        let off_p = tp * FEATURE_DIM_V3;
        let off_c = t * FEATURE_DIM_V3;

        let mut pos_sum = 0.0f32;
        let mut neg_sum = 0.0f32;
        for b in 0..NUM_MEL_BANDS_V3 {
            let d = data[off_p + b] - data[off_m + b];
            if d > 0.0 {
                pos_sum += d;
            } else {
                neg_sum -= d;
            }
        }
        data[off_c + 54] = (pos_sum / (NUM_MEL_BANDS_V3 as f32)).clamp(0.0, 1.5);
        data[off_c + 55] = (neg_sum / (NUM_MEL_BANDS_V3 as f32)).clamp(0.0, 1.5);

        data[off_c + 58] = if v_conf[tm] > 0.35 && v_conf[tp] > 0.35 {
            ((log_f0[tp] - log_f0[tm]) * 4.0).clamp(-1.5, 1.5)
        } else {
            0.0
        };
    }

    AcousticFeaturesV3 {
        num_frames: t_len,
        data,
        e_tot_db: e_tot,
        noise_floor_tot_db: n_tot,
        global_profile: profile,
    }
}

/// Convenience helper for streaming/chunked callers that want both global profile prescan
/// and 64-dim v3 feature extraction from arbitrary sample-rate PCM.
pub fn extract_features_v3_with_prescan(samples: &[f32], sample_rate: u32) -> AcousticFeaturesV3 {
    let profile = prescan_global_energy_profile(samples, sample_rate);
    extract_features_v3(samples, sample_rate, Some(profile))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn features_v3_dimensions_finiteness_and_yin_f0_tracking() {
        let sr = 16_000u32;
        let dur = 1.0f64;
        let n = (sr as f64 * dur) as usize;
        // 150 Hz voiced harmonic tone (log_f0 target ~= 0.0) followed by 300 Hz (+0.5)
        let mut pcm = vec![0.0f32; n];
        let mut phase = 0.0f64;
        for i in 0..n {
            let t = i as f64 / sr as f64;
            let f0 = if t < 0.5 { 150.0 } else { 300.0 };
            phase += TAU * f0 / (sr as f64);
            pcm[i] = (0.4 * phase.sin() + 0.25 * (2.0 * phase).sin() + 0.15 * (3.0 * phase).sin())
                as f32;
        }
        // Supply recording noise floor = -65 dB (simulating continuous speech slice!)
        let prof = GlobalEnergyProfile {
            noise_floor_db: -65.0,
            peak_ref_db: -10.0,
            dynamic_range_db: 55.0,
        };
        let feats = extract_features_v3(&pcm, sr, Some(prof));
        assert_eq!(feats.num_frames, 100);
        assert_eq!(feats.data.len(), 100 * FEATURE_DIM_V3);
        assert!(feats.data.iter().all(|v| v.is_finite()));

        // Verify P0-1 noise floor cap kept voicing confidence high in continuous speech!
        let vc_low = feats.data[25 * FEATURE_DIM_V3 + 59];
        let vc_hi = feats.data[75 * FEATURE_DIM_V3 + 59];
        assert!(vc_low > 0.85, "expected high YIN v_conf at 150 Hz, got {vc_low}");
        assert!(vc_hi > 0.85, "expected high YIN v_conf at 300 Hz, got {vc_hi}");

        // Verify log_f0 ~= 0.0 at 150 Hz and ~= +0.5 at 300 Hz
        let lf0_150 = feats.data[25 * FEATURE_DIM_V3 + 57];
        let lf0_300 = feats.data[75 * FEATURE_DIM_V3 + 57];
        assert!(lf0_150.abs() < 0.06, "150 Hz log_f0 expected ~0.0, got {lf0_150}");
        assert!(
            (lf0_300 - 0.5).abs() < 0.06,
            "300 Hz log_f0 expected ~0.5, got {lf0_300}"
        );

        // Verify signed subframe delta captures negative energy drops too
        let mut step = vec![0.0f32; 1600];
        for i in 0..800 {
            step[i] = 0.4 * ((TAU * 440.0 * i as f64 / 16_000.0).sin() as f32);
        }
        let step_f = extract_features_v3(&step, sr, Some(prof));
        let min_d52 = (0..step_f.num_frames)
            .map(|t| step_f.data[t * FEATURE_DIM_V3 + 52])
            .fold(0.0f32, f32::min);
        let max_neg_flux = (0..step_f.num_frames)
            .map(|t| step_f.data[t * FEATURE_DIM_V3 + 55])
            .fold(0.0f32, f32::max);
        assert!(min_d52 < -0.5, "expected negative signed subframe jump, got {min_d52}");
        assert!(max_neg_flux > 0.05, "expected positive negative-flux channel ch[55], got {max_neg_flux}");
    }

    #[test]
    fn features_v3_handles_nan_inf_and_empty() {
        let empty = extract_features_v3(&[], 16_000, None);
        assert_eq!(empty.num_frames, 0);
        assert!(empty.data.is_empty());

        let mut x = vec![0.1f32; 3200];
        x[0] = f32::NAN;
        x[5] = f32::INFINITY;
        x[9] = f32::NEG_INFINITY;
        x[42] = f32::MAX;
        let feats = extract_features_v3(&x, 44_100, None);
        assert!(feats.num_frames > 0);
        assert!(feats.data.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn simd_yin_cmnd_matches_scalar_f64_reference_within_1e4() {
        let sr = 16_000usize;
        let dur_sec = 2usize;
        let n = sr * dur_sec;
        let mut pcm = vec![0.0f32; n];
        let mut phase = 0.0f64;
        let mut rng: u64 = 0x1234_5678_9ABC_DEF0;
        for i in 0..n {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            let noise = (((rng >> 11) as f64 / ((1u64 << 53) as f64)) * 2.0 - 1.0) * 1e-4;
            let t = i as f64 / sr as f64;
            if t < 0.6 {
                // Steady 150 Hz harmonic vowel
                phase += TAU * 150.0 / sr as f64;
                pcm[i] = (0.40 * phase.sin()
                    + 0.25 * (2.0 * phase).sin()
                    + 0.15 * (3.0 * phase).sin()
                    + noise) as f32;
            } else if t < 1.0 {
                // Pause (unvoiced noise floor)
                pcm[i] = noise as f32;
            } else if t < 1.6 {
                // Pitch glide 110 Hz -> 340 Hz
                let f0 = 110.0 + 230.0 * ((t - 1.0) / 0.6);
                phase += TAU * f0 / sr as f64;
                pcm[i] = (0.35 * phase.sin()
                    + 0.20 * (2.0 * phase).sin()
                    + 0.12 * (3.0 * phase).sin()
                    + noise) as f32;
            } else {
                // High-pitched 420 Hz voiced tone
                phase += TAU * 420.0 / sr as f64;
                pcm[i] = (0.35 * phase.sin() + 0.18 * (2.0 * phase).sin() + noise) as f32;
            }
        }

        let prof = GlobalEnergyProfile {
            noise_floor_db: -68.0,
            peak_ref_db: -10.0,
            dynamic_range_db: 58.0,
        };
        let feats = extract_features_v3_from_clean_16k(&pcm, Some(prof));

        // Scalar f64 reference YIN CMND using the exact same voicing gate and scaling
        const DECIM: usize = 4;
        const N_P: usize = 128;
        const YIN_W: usize = 60;
        const TAU_MIN: usize = 7;
        const TAU_MAX: usize = 67;
        const YIN_THRESH: f64 = 0.15;

        let sample_at = |idx: isize| -> f32 {
            if idx >= 0 && (idx as usize) < n {
                sanitize_pcm_sample(pcm[idx as usize])
            } else {
                0.0
            }
        };

        let mut max_diff_lf0 = 0.0f32;
        let mut max_diff_vc = 0.0f32;
        let mut max_diff_hnr = 0.0f32;
        let mut active_frames = 0usize;
        let mut u = [0.0f64; N_P];
        let mut cmnd = [1.0f64; TAU_MAX + 1];

        for t in 0..feats.num_frames {
            let (ref_lf0, ref_vc, ref_hnr) =
                if feats.e_tot_db[t] <= feats.noise_floor_tot_db[t] + 3.0
                    || feats.e_tot_db[t] <= -68.0
                {
                    (0.0f32, 0.0f32, 0.0f32)
                } else {
                    active_frames += 1;
                    let center = (t * HOP_SAMPLES + SUB_HOP_SAMPLES) as isize;
                    let win_start = center - ((N_P * DECIM) as isize) / 2;
                    for i in 0..N_P {
                        let base = win_start + (i * DECIM) as isize;
                        u[i] = 0.25
                            * ((sample_at(base) as f64)
                                + (sample_at(base + 1) as f64)
                                + (sample_at(base + 2) as f64)
                                + (sample_at(base + 3) as f64));
                    }
                    let mut running_sum = 0.0f64;
                    cmnd[0] = 1.0;
                    for tau in 1..=TAU_MAX {
                        let mut d_tau = 0.0f64;
                        for j in 0..YIN_W {
                            let diff = u[j] - u[j + tau];
                            d_tau += diff * diff;
                        }
                        running_sum += d_tau;
                        cmnd[tau] = if running_sum > 1e-12 {
                            d_tau * (tau as f64) / running_sum
                        } else {
                            1.0
                        };
                    }
                    let mut best_tau = TAU_MIN;
                    let mut found = false;
                    let mut tau = TAU_MIN;
                    while tau <= TAU_MAX {
                        if cmnd[tau] < YIN_THRESH {
                            while tau + 1 <= TAU_MAX && cmnd[tau + 1] < cmnd[tau] {
                                tau += 1;
                            }
                            best_tau = tau;
                            found = true;
                            break;
                        }
                        tau += 1;
                    }
                    if !found {
                        let mut d_best = cmnd[TAU_MIN];
                        for t_i in (TAU_MIN + 1)..=TAU_MAX {
                            if cmnd[t_i] < d_best {
                                d_best = cmnd[t_i];
                                best_tau = t_i;
                            }
                        }
                    }
                    let d_min = cmnd[best_tau];
                    let tau_star = if best_tau > TAU_MIN && best_tau < TAU_MAX {
                        let dl = cmnd[best_tau - 1];
                        let dc = cmnd[best_tau];
                        let dr = cmnd[best_tau + 1];
                        let denom = dl - 2.0 * dc + dr;
                        let delta = if denom > 1e-12 {
                            (0.5 * (dl - dr) / denom).clamp(-0.5, 0.5)
                        } else {
                            0.0
                        };
                        ((best_tau as f64) + delta).clamp(TAU_MIN as f64, TAU_MAX as f64)
                    } else {
                        best_tau as f64
                    };
                    let vc = (1.0 - d_min).clamp(0.0, 1.0);
                    let lf0 = (((4000.0 / tau_star) / 150.0).log2() / 2.0).clamp(-1.0, 1.0) * vc;
                    let h = (((1.0 - d_min.min(0.999)) / d_min.max(0.001)).log10() / 2.5)
                        .clamp(-1.0, 1.0);
                    (lf0 as f32, vc as f32, h as f32)
                };

            let off = t * FEATURE_DIM_V3;
            max_diff_lf0 = max_diff_lf0.max((feats.data[off + 57] - ref_lf0).abs());
            max_diff_vc = max_diff_vc.max((feats.data[off + 59] - ref_vc).abs());
            max_diff_hnr = max_diff_hnr.max((feats.data[off + 60] - ref_hnr).abs());
        }

        assert!(
            active_frames >= 100,
            "expected >=100 active voiced frames, got {active_frames}"
        );
        assert!(
            max_diff_lf0 < 1e-4,
            "SIMD YIN log_f0 max_abs_diff={max_diff_lf0:.3e} >= 1e-4"
        );
        assert!(
            max_diff_vc < 1e-4,
            "SIMD YIN v_conf max_abs_diff={max_diff_vc:.3e} >= 1e-4"
        );
        assert!(
            max_diff_hnr < 1e-4,
            "SIMD YIN hnr max_abs_diff={max_diff_hnr:.3e} >= 1e-4"
        );
    }
}
