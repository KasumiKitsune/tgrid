// Standalone zero-dependency batch feature extractor linking the EXACT
// `crates/tg-core/src/fft_pow2.rs`, `crates/tg-core/src/nn/features.rs`,
// `features_v2.rs`, and `features_v3.rs` implementations (zero train/infer drift).
// Compile on Linux/Colab/Windows with: `rustc --edition 2021 -O -o feat_dump_cli main.rs`

#[path = "../../../crates/tg-core/src/fft_pow2.rs"]
#[allow(dead_code, unused_imports)]
mod fft_pow2;

#[path = "../../../crates/tg-core/src/nn/features.rs"]
#[allow(dead_code, unused_imports)]
mod features;

#[allow(dead_code, unused_imports)]
mod nn {
    pub(crate) use crate::features;
    pub(crate) use crate::features_v2;
}

#[cfg(feature = "serde")]
#[path = "../../../crates/tg-core/src/nn/features_v2.rs"]
#[allow(dead_code, unused_imports)]
mod features_v2;

#[cfg(not(feature = "serde"))]
#[allow(dead_code, unused_imports)]
mod features_v2 {
    use crate::nn::features::{
        hann_window_400, resample_to_16k, sanitize_pcm_sample, CANONICAL_SAMPLE_RATE, HOP_SAMPLES,
        N_FFT, SUB_HOP_SAMPLES, WIN_SAMPLES,
    };
    use std::f64::consts::TAU;
    use std::sync::OnceLock;

    pub const NUM_MEL_BANDS_V2: usize = 32;
    pub const FEATURE_DIM_V2: usize = 48;

    const NOISE_FLOOR_HALF_WIN: usize = 400;
    const NOISE_FLOOR_STEP: usize = 20;
    const NOISE_FLOOR_QUANTILE: f64 = 0.08;

    #[derive(Debug, Clone, Copy, PartialEq)]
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
        let rc_alpha = 1.0 / (1.0 + TAU * 60.0 / fs_eff.max(1000.0));
        let preroll_blocks = ((0.010 * fs_eff).round() as usize).clamp(4, 32);

        let win = ((0.020 * fs).round() as usize).max(decim * 4).max(16);
        let hop = ((0.050 * fs).round() as usize).max(decim * 2).max(8);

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

    fn build_anchor_indices(t_len: usize) -> Vec<usize> {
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

    fn compute_sliding_p08_1d(vals: &[f64], anchors: &[usize], scratch: &mut Vec<f64>) -> Vec<f64> {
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

    #[inline]
    fn snr_norm(val_db: f64, floor_db: f64) -> f32 {
        ((val_db - floor_db).clamp(-5.0, 45.0) / 35.0) as f32
    }

    #[derive(Debug, Clone)]
    pub struct AcousticFeaturesV2 {
        pub num_frames: usize,
        pub data: Vec<f32>,
        pub e_tot_db: Vec<f64>,
        pub noise_floor_tot_db: Vec<f64>,
        pub global_profile: GlobalEnergyProfile,
    }

    pub fn extract_features_v2(
        samples: &[f32],
        sample_rate: u32,
        global_profile: Option<GlobalEnergyProfile>,
    ) -> AcousticFeaturesV2 {
        let x16 = resample_to_16k(samples, sample_rate);
        extract_features_v2_from_clean_16k_impl(&x16, global_profile, false)
    }

    pub fn extract_features_v2_with_noise_cap(
        samples: &[f32],
        sample_rate: u32,
        global_profile: Option<GlobalEnergyProfile>,
    ) -> AcousticFeaturesV2 {
        let x16 = resample_to_16k(samples, sample_rate);
        extract_features_v2_from_clean_16k_impl(&x16, global_profile, true)
    }

    pub fn extract_features_v2_from_clean_16k(
        x: &[f32],
        global_profile: Option<GlobalEnergyProfile>,
    ) -> AcousticFeaturesV2 {
        extract_features_v2_from_clean_16k_impl(x, global_profile, false)
    }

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

        let anchors = build_anchor_indices(t_len);
        let mut scratch = Vec::with_capacity(NOISE_FLOOR_HALF_WIN * 2 + 1);
        let mut n_mel_by_band = Vec::with_capacity(NUM_MEL_BANDS_V2);
        for b in 0..NUM_MEL_BANDS_V2 {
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

        if cap_noise_floor && profile.noise_floor_db.is_finite() {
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

        const DECIM: usize = 4;
        const N_P: usize = 120;
        const TAU_MIN: usize = 8;
        const TAU_MAX: usize = 54;
        let mut u = [0.0f32; N_P];
        let mut prefix_e = [0.0f64; N_P + 1];
        let mut voicing = vec![0.0f32; t_len];

        for t in 0..t_len {
            if e_tot[t] <= n_tot[t] + 3.0 || e_tot[t] <= -68.0 {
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

        let mut data = vec![0.0f32; t_len * FEATURE_DIM_V2];
        for t in 0..t_len {
            let row = &mut data[t * FEATURE_DIM_V2..(t + 1) * FEATURE_DIM_V2];
            for b in 0..NUM_MEL_BANDS_V2 {
                row[b] = snr_norm(mel_db_by_band[b][t], n_mel_by_band[b][t]);
            }

            row[32] = ((e_tot[t].clamp(-70.0, 0.0) + 70.0) / 70.0) as f32;
            row[33] = snr_norm(e_tot[t], n_tot[t]);
            row[34] = (((e_tot[t] - global_peak_ref).clamp(-55.0, 5.0) + 25.0) / 30.0) as f32;
            row[35] = vbar_ratio[t];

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
}

#[path = "../../../crates/tg-core/src/nn/features_v3.rs"]
#[allow(dead_code, unused_imports)]
mod features_v3;

use std::env;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;

fn read_wav_mono(path: &Path) -> Result<(Vec<f32>, u32), String> {
    let bytes = fs::read(path).map_err(|e| format!("read {}: {}", path.display(), e))?;
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(format!("invalid WAV: {}", path.display()));
    }
    let mut off = 12usize;
    let mut has_fmt = false;
    let mut audio_fmt = 0u16;
    let mut channels = 0u16;
    let mut sample_rate = 0u32;
    let mut block_align = 0u16;
    let mut bits_per_sample = 0u16;
    let mut data_slice: Option<&[u8]> = None;

    while off + 8 <= bytes.len() {
        let id = &bytes[off..off + 4];
        let size = u32::from_le_bytes([
            bytes[off + 4],
            bytes[off + 5],
            bytes[off + 6],
            bytes[off + 7],
        ]) as usize;
        off += 8;
        if off.saturating_add(size) > bytes.len() {
            break;
        }
        if id == b"fmt " && size >= 16 {
            let fmt_tag = u16::from_le_bytes([bytes[off], bytes[off + 1]]);
            channels = u16::from_le_bytes([bytes[off + 2], bytes[off + 3]]);
            sample_rate = u32::from_le_bytes([
                bytes[off + 4],
                bytes[off + 5],
                bytes[off + 6],
                bytes[off + 7],
            ]);
            block_align = u16::from_le_bytes([bytes[off + 12], bytes[off + 13]]);
            bits_per_sample = u16::from_le_bytes([bytes[off + 14], bytes[off + 15]]);
            if fmt_tag == 0xFFFE {
                if size < 40 {
                    return Err(format!(
                        "invalid WAVE_FORMAT_EXTENSIBLE fmt size={} in {}",
                        size,
                        path.display()
                    ));
                }
                let cb_size = u16::from_le_bytes([bytes[off + 16], bytes[off + 17]]);
                if cb_size < 22 {
                    return Err(format!(
                        "invalid WAVE_FORMAT_EXTENSIBLE cbSize={} in {}",
                        cb_size,
                        path.display()
                    ));
                }
                audio_fmt = u16::from_le_bytes([bytes[off + 24], bytes[off + 25]]);
            } else {
                audio_fmt = fmt_tag;
            }
            has_fmt = true;
        } else if id == b"data" {
            data_slice = Some(&bytes[off..off + size]);
        }
        off = off.saturating_add(size).saturating_add(size & 1);
    }

    if !has_fmt {
        return Err(format!("missing fmt chunk in {}", path.display()));
    }
    if channels == 0 || sample_rate == 0 || block_align == 0 {
        return Err(format!(
            "invalid WAV header parameters (channels={}, sample_rate={}, block_align={}) in {}",
            channels,
            sample_rate,
            block_align,
            path.display()
        ));
    }

    let data = data_slice.ok_or_else(|| format!("missing data chunk in {}", path.display()))?;
    let ch = channels as usize;
    let align = block_align as usize;

    let samples = match (audio_fmt, bits_per_sample) {
        (1, 16) => {
            if align < 2 * ch {
                return Err(format!("invalid block_align={} for 16-bit {}ch WAV", align, ch));
            }
            let n = data.len() / align;
            let mut out = Vec::with_capacity(n);
            for f in 0..n {
                let mut acc = 0.0f32;
                for c in 0..ch {
                    let p = f * align + c * 2;
                    acc += (i16::from_le_bytes([data[p], data[p + 1]]) as f32) / 32768.0;
                }
                out.push(acc / (ch as f32));
            }
            out
        }
        (1, 24) => {
            if align < 3 * ch {
                return Err(format!("invalid block_align={} for 24-bit {}ch WAV", align, ch));
            }
            let n = data.len() / align;
            let mut out = Vec::with_capacity(n);
            for f in 0..n {
                let mut acc = 0.0f32;
                for c in 0..ch {
                    let p = f * align + c * 3;
                    let raw24 = (data[p] as i32)
                        | ((data[p + 1] as i32) << 8)
                        | (((data[p + 2] as i8) as i32) << 16);
                    acc += (raw24 as f32) / 8388608.0;
                }
                out.push(acc / (ch as f32));
            }
            out
        }
        (1, 32) => {
            if align < 4 * ch {
                return Err(format!("invalid block_align={} for 32-bit PCM {}ch WAV", align, ch));
            }
            let n = data.len() / align;
            let mut out = Vec::with_capacity(n);
            for f in 0..n {
                let mut acc = 0.0f32;
                for c in 0..ch {
                    let p = f * align + c * 4;
                    let raw32 = i32::from_le_bytes([data[p], data[p + 1], data[p + 2], data[p + 3]]);
                    acc += ((raw32 as f64) / 2147483648.0) as f32;
                }
                out.push(acc / (ch as f32));
            }
            out
        }
        (3, 32) => {
            if align < 4 * ch {
                return Err(format!("invalid block_align={} for 32-bit float {}ch WAV", align, ch));
            }
            let n = data.len() / align;
            let mut out = Vec::with_capacity(n);
            for f in 0..n {
                let mut acc = 0.0f32;
                for c in 0..ch {
                    let p = f * align + c * 4;
                    acc += f32::from_le_bytes([data[p], data[p + 1], data[p + 2], data[p + 3]]);
                }
                out.push(acc / (ch as f32));
            }
            out
        }
        _ => {
            return Err(format!(
                "unsupported wav fmt={} bits={}",
                audio_fmt, bits_per_sample
            ))
        }
    };
    Ok((samples, sample_rate))
}

fn read_raw_f32_samples(path: &Path) -> Result<Vec<f32>, String> {
    let raw = fs::read(path).map_err(|e| format!("read {}: {}", path.display(), e))?;
    if raw.len() % 4 != 0 {
        return Err(format!(
            "raw f32 byte length ({}) is not a multiple of 4: {}",
            raw.len(),
            path.display()
        ));
    }
    let n = raw.len() / 4;
    let mut samples = Vec::with_capacity(n);
    for i in 0..n {
        samples.push(f32::from_le_bytes([
            raw[i * 4],
            raw[i * 4 + 1],
            raw[i * 4 + 2],
            raw[i * 4 + 3],
        ]));
    }
    Ok(samples)
}

fn write_f32_feats_dim(
    path: &Path,
    num_frames: usize,
    dim: u32,
    data: &[f32],
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            let _ = fs::create_dir_all(parent);
        }
    }
    let mut buf = Vec::with_capacity(8 + data.len() * 4);
    buf.extend_from_slice(&(num_frames as u32).to_le_bytes());
    buf.extend_from_slice(&dim.to_le_bytes());
    for &v in data {
        buf.extend_from_slice(&v.to_le_bytes());
    }
    fs::write(path, &buf).map_err(|e| format!("write {}: {}", path.display(), e))
}

fn write_f32_profile(
    path: &Path,
    prof: features_v2::GlobalEnergyProfile,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            let _ = fs::create_dir_all(parent);
        }
    }
    let vals = [
        prof.noise_floor_db as f32,
        prof.peak_ref_db as f32,
        prof.dynamic_range_db as f32,
    ];
    let mut buf = Vec::with_capacity(12);
    for &v in &vals {
        buf.extend_from_slice(&v.to_le_bytes());
    }
    fs::write(path, &buf).map_err(|e| format!("write {}: {}", path.display(), e))
}

fn parse_optional_profile(
    args: &[String],
    start: usize,
) -> Option<features_v2::GlobalEnergyProfile> {
    if args.len() == start + 3 {
        let nf: f64 = args[start]
            .parse()
            .unwrap_or_else(|_| die_usage("invalid noise_floor_db float"));
        let pk: f64 = args[start + 1]
            .parse()
            .unwrap_or_else(|_| die_usage("invalid peak_ref_db float"));
        let dr: f64 = args[start + 2]
            .parse()
            .unwrap_or_else(|_| die_usage("invalid dynamic_range_db float"));
        Some(features_v2::GlobalEnergyProfile {
            noise_floor_db: nf,
            peak_ref_db: pk,
            dynamic_range_db: dr,
        })
    } else {
        None
    }
}

fn print_usage() {
    eprintln!("Usage:");
    eprintln!("  feat_dump_cli wav <in.wav> <out.f32>");
    eprintln!("  feat_dump_cli f32 <in.f32> <sample_rate> <out.f32>");
    eprintln!("  feat_dump_cli batch <manifest.tsv> [num_threads]");
    eprintln!("  feat_dump_cli v2-wav <in.wav> <out.f32>");
    eprintln!("  feat_dump_cli v2-f32 <in.f32> <sample_rate> <out.f32> [noise_floor_db peak_ref_db dynamic_range_db]");
    eprintln!("  feat_dump_cli v2-batch <manifest.tsv> [num_threads]");
    eprintln!("  feat_dump_cli v2-profile-wav <in.wav> <out.f32>");
    eprintln!("  feat_dump_cli v2-profile-f32 <in.f32> <sample_rate> <out.f32>");
    eprintln!("  feat_dump_cli v3-wav <in.wav> <out.f32> [noise_floor_db peak_ref_db dynamic_range_db]");
    eprintln!("  feat_dump_cli v3-f32 <in.f32> <sample_rate> <out.f32> [noise_floor_db peak_ref_db dynamic_range_db]");
    eprintln!("  feat_dump_cli v3-batch <manifest.tsv> [num_threads]");
    eprintln!("    manifest.tsv lines: <in_path>\\t<sample_rate_or_0_for_wav>\\t<out_path>[\\t<noise_db>\\t<peak_db>\\t<dyn_db>]");
}

fn die_usage(msg: &str) -> ! {
    eprintln!("error: {}", msg);
    print_usage();
    std::process::exit(1);
}

fn die_err(msg: String) -> ! {
    eprintln!("error: {}", msg);
    std::process::exit(1);
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BatchMode {
    V1,
    V2,
    V3,
}

struct BatchJob {
    in_path: String,
    sr: u32,
    out_path: String,
    profile: Option<features_v2::GlobalEnergyProfile>,
}

fn run_batch(manifest: &Path, threads_arg: Option<&String>, mode: BatchMode) {
    let threads: usize = match threads_arg {
        Some(s) => match s.parse::<usize>() {
            Ok(n) if n > 0 => n,
            _ => die_usage("num_threads must be a positive integer"),
        },
        None => thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4),
    };
    let file = fs::File::open(manifest)
        .unwrap_or_else(|e| die_err(format!("open manifest {}: {}", manifest.display(), e)));
    let jobs: Vec<BatchJob> = BufReader::new(file)
        .lines()
        .filter_map(|l| l.ok())
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return None;
            }
            let parts: Vec<&str> = trimmed.split('\t').collect();
            if parts.len() >= 3 {
                let sr = parts[1].parse::<u32>().unwrap_or(0);
                let profile = if parts.len() >= 6 {
                    match (
                        parts[3].parse::<f64>(),
                        parts[4].parse::<f64>(),
                        parts[5].parse::<f64>(),
                    ) {
                        (Ok(nf), Ok(pk), Ok(dr)) => Some(features_v2::GlobalEnergyProfile {
                            noise_floor_db: nf,
                            peak_ref_db: pk,
                            dynamic_range_db: dr,
                        }),
                        _ => None,
                    }
                } else {
                    None
                };
                Some(BatchJob {
                    in_path: parts[0].to_string(),
                    sr,
                    out_path: parts[2].to_string(),
                    profile,
                })
            } else {
                None
            }
        })
        .collect();

    let total = jobs.len();
    let jobs = Arc::new(jobs);
    let next_idx = Arc::new(AtomicUsize::new(0));
    let ok_cnt = Arc::new(AtomicUsize::new(0));
    let err_cnt = Arc::new(AtomicUsize::new(0));

    let n_workers = threads.max(1).min(total.max(1));
    let mut handles = Vec::with_capacity(n_workers);
    for _ in 0..n_workers {
        let jobs_ref = Arc::clone(&jobs);
        let idx_ref = Arc::clone(&next_idx);
        let ok = Arc::clone(&ok_cnt);
        let err = Arc::clone(&err_cnt);
        handles.push(thread::spawn(move || loop {
            let i = idx_ref.fetch_add(1, Ordering::Relaxed);
            if i >= jobs_ref.len() {
                break;
            }
            let job = &jobs_ref[i];
            let res = if job.sr == 0 {
                read_wav_mono(Path::new(&job.in_path))
            } else {
                read_raw_f32_samples(Path::new(&job.in_path)).map(|s| (s, job.sr))
            };
            match res {
                Ok((samples, rate)) => {
                    let write_res = match mode {
                        BatchMode::V1 => {
                            let feats = features::extract_features(&samples, rate);
                            write_f32_feats_dim(
                                Path::new(&job.out_path),
                                feats.num_frames,
                                features::FEATURE_DIM as u32,
                                &feats.data,
                            )
                        }
                        BatchMode::V2 => {
                            let feats =
                                features_v2::extract_features_v2(&samples, rate, job.profile);
                            write_f32_feats_dim(
                                Path::new(&job.out_path),
                                feats.num_frames,
                                features_v2::FEATURE_DIM_V2 as u32,
                                &feats.data,
                            )
                        }
                        BatchMode::V3 => {
                            let feats =
                                features_v3::extract_features_v3(&samples, rate, job.profile);
                            write_f32_feats_dim(
                                Path::new(&job.out_path),
                                feats.num_frames,
                                features_v3::FEATURE_DIM_V3 as u32,
                                &feats.data,
                            )
                        }
                    };
                    if write_res.is_ok() {
                        ok.fetch_add(1, Ordering::Relaxed);
                    } else {
                        err.fetch_add(1, Ordering::Relaxed);
                    }
                }
                Err(_) => {
                    err.fetch_add(1, Ordering::Relaxed);
                }
            }
        }));
    }
    for h in handles {
        let _ = h.join();
    }
    println!(
        "batch done: total={} ok={} err={}",
        total,
        ok_cnt.load(Ordering::Relaxed),
        err_cnt.load(Ordering::Relaxed)
    );
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        print_usage();
        std::process::exit(1);
    }

    match args[1].as_str() {
        "-h" | "--help" => {
            print_usage();
        }
        "wav" => {
            if args.len() != 4 {
                die_usage("`wav` expects 2 arguments: <in.wav> <out.f32>");
            }
            let (samples, sr) = read_wav_mono(Path::new(&args[2])).unwrap_or_else(|e| die_err(e));
            let feats = features::extract_features(&samples, sr);
            write_f32_feats_dim(Path::new(&args[3]), feats.num_frames, 32, &feats.data)
                .unwrap_or_else(|e| die_err(e));
        }
        "f32" => {
            if args.len() != 5 {
                die_usage("`f32` expects 3 arguments: <in.f32> <sample_rate> <out.f32>");
            }
            let samples = read_raw_f32_samples(Path::new(&args[2])).unwrap_or_else(|e| die_err(e));
            let sr: u32 = args[3]
                .parse()
                .unwrap_or_else(|_| die_usage("invalid <sample_rate> integer"));
            let feats = features::extract_features(&samples, sr);
            write_f32_feats_dim(Path::new(&args[4]), feats.num_frames, 32, &feats.data)
                .unwrap_or_else(|e| die_err(e));
        }
        "batch" => {
            if args.len() < 3 || args.len() > 4 {
                die_usage("`batch` expects <manifest.tsv> [num_threads]");
            }
            run_batch(Path::new(&args[2]), args.get(3), BatchMode::V1);
        }
        "v2-wav" => {
            if args.len() != 4 {
                die_usage("`v2-wav` expects 2 arguments: <in.wav> <out.f32>");
            }
            let (samples, sr) = read_wav_mono(Path::new(&args[2])).unwrap_or_else(|e| die_err(e));
            let feats = features_v2::extract_features_v2(&samples, sr, None);
            write_f32_feats_dim(Path::new(&args[3]), feats.num_frames, 48, &feats.data)
                .unwrap_or_else(|e| die_err(e));
        }
        "v2-f32" => {
            if args.len() != 5 && args.len() != 8 {
                die_usage(
                    "`v2-f32` expects <in.f32> <sample_rate> <out.f32> [noise_floor_db peak_ref_db dynamic_range_db]",
                );
            }
            let samples = read_raw_f32_samples(Path::new(&args[2])).unwrap_or_else(|e| die_err(e));
            let sr: u32 = args[3]
                .parse()
                .unwrap_or_else(|_| die_usage("invalid <sample_rate> integer"));
            let explicit_prof = parse_optional_profile(&args, 5);
            let feats = features_v2::extract_features_v2(&samples, sr, explicit_prof);
            write_f32_feats_dim(Path::new(&args[4]), feats.num_frames, 48, &feats.data)
                .unwrap_or_else(|e| die_err(e));
        }
        "v2-batch" => {
            if args.len() < 3 || args.len() > 4 {
                die_usage("`v2-batch` expects <manifest.tsv> [num_threads]");
            }
            run_batch(Path::new(&args[2]), args.get(3), BatchMode::V2);
        }
        "v2-profile-wav" => {
            if args.len() != 4 {
                die_usage("`v2-profile-wav` expects 2 arguments: <in.wav> <out.f32>");
            }
            let (samples, sr) = read_wav_mono(Path::new(&args[2])).unwrap_or_else(|e| die_err(e));
            let prof = features_v2::prescan_global_energy_profile(&samples, sr);
            write_f32_profile(Path::new(&args[3]), prof).unwrap_or_else(|e| die_err(e));
        }
        "v2-profile-f32" => {
            if args.len() != 5 {
                die_usage("`v2-profile-f32` expects 3 arguments: <in.f32> <sample_rate> <out.f32>");
            }
            let samples = read_raw_f32_samples(Path::new(&args[2])).unwrap_or_else(|e| die_err(e));
            let sr: u32 = args[3]
                .parse()
                .unwrap_or_else(|_| die_usage("invalid <sample_rate> integer"));
            let prof = features_v2::prescan_global_energy_profile(&samples, sr);
            write_f32_profile(Path::new(&args[4]), prof).unwrap_or_else(|e| die_err(e));
        }
        "v3-wav" => {
            if args.len() != 4 && args.len() != 7 {
                die_usage(
                    "`v3-wav` expects <in.wav> <out.f32> [noise_floor_db peak_ref_db dynamic_range_db]",
                );
            }
            let (samples, sr) = read_wav_mono(Path::new(&args[2])).unwrap_or_else(|e| die_err(e));
            let explicit_prof = parse_optional_profile(&args, 4);
            let feats = features_v3::extract_features_v3(&samples, sr, explicit_prof);
            write_f32_feats_dim(
                Path::new(&args[3]),
                feats.num_frames,
                features_v3::FEATURE_DIM_V3 as u32,
                &feats.data,
            )
            .unwrap_or_else(|e| die_err(e));
        }
        "v3-f32" => {
            if args.len() != 5 && args.len() != 8 {
                die_usage(
                    "`v3-f32` expects <in.f32> <sample_rate> <out.f32> [noise_floor_db peak_ref_db dynamic_range_db]",
                );
            }
            let samples = read_raw_f32_samples(Path::new(&args[2])).unwrap_or_else(|e| die_err(e));
            let sr: u32 = args[3]
                .parse()
                .unwrap_or_else(|_| die_usage("invalid <sample_rate> integer"));
            let explicit_prof = parse_optional_profile(&args, 5);
            let feats = features_v3::extract_features_v3(&samples, sr, explicit_prof);
            write_f32_feats_dim(
                Path::new(&args[4]),
                feats.num_frames,
                features_v3::FEATURE_DIM_V3 as u32,
                &feats.data,
            )
            .unwrap_or_else(|e| die_err(e));
        }
        "v3-batch" => {
            if args.len() < 3 || args.len() > 4 {
                die_usage("`v3-batch` expects <manifest.tsv> [num_threads]");
            }
            run_batch(Path::new(&args[2]), args.get(3), BatchMode::V3);
        }
        other => {
            die_usage(&format!("unknown subcommand: {}", other));
        }
    }
}
