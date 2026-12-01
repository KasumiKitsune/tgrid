use crate::fft::{build_gaussian_window, fft_in_place, pre_emphasis};
use crate::DspError;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use tg_core::model::LinearSeg;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PitchPoint {
    pub t: f64,
    pub f0: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormantPoint {
    pub t: f64,
    pub freqs: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSummary {
    pub sample_rate: u32,
    pub sample_count: usize,
    pub duration: f64,
    pub peak_amplitude: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioAnalysisSummary {
    pub session_id: u32,
    pub sample_rate: u32,
    pub sample_count: usize,
    pub duration: f64,
    pub offset: f64,
    pub peak_amplitude: f32,
    pub spec_max_db: f64,
    pub f0_floor: f64,
    pub f0_ceil: f64,
    pub pitch_track: Vec<PitchPoint>,
    pub formant_track: Vec<FormantPoint>,
}

#[derive(Debug, Clone)]
pub struct AudioAnalysis {
    pub sample_rate: u32,
    pub offset: f64,
    pub raw: Vec<f32>,
    pub pre: Vec<f32>,
    pub fft_size: usize,
    pub half_win: usize,
    pub g_win: Vec<f64>,
    pub peak_amplitude: f32,
    pub spec_max_db: f64,
    pub max_rms: f64,
    pub pitch_track: Vec<PitchPoint>,
    pub f0_floor: f64,
    pub f0_ceil: f64,
    pub formant_track: Vec<FormantPoint>,
}

impl AudioAnalysis {
    pub fn to_summary(&self, session_id: u32) -> AudioAnalysisSummary {
        AudioAnalysisSummary {
            session_id,
            sample_rate: self.sample_rate,
            sample_count: self.raw.len(),
            duration: self.raw.len() as f64 / self.sample_rate as f64,
            offset: self.offset,
            peak_amplitude: self.peak_amplitude,
            spec_max_db: self.spec_max_db,
            f0_floor: self.f0_floor,
            f0_ceil: self.f0_ceil,
            pitch_track: self.pitch_track.clone(),
            formant_track: self.formant_track.clone(),
        }
    }

    /// Find nearest waveform zero-crossing within `max_window_sec` around `t`.
    pub fn find_nearest_zero_crossing(&self, t: f64, max_window_sec: f64) -> f64 {
        let sr = self.sample_rate as f64;
        let len = self.raw.len() as isize;
        if len < 2 {
            return t;
        }
        let center_idx = ((t - self.offset) * sr).round() as isize;
        let max_rad = ((max_window_sec * sr).ceil() as isize).max(2);

        for d in 0..=max_rad {
            let pair = [-d, d];
            let offsets: &[isize] = if d == 0 { &[0] } else { &pair };
            for &off in offsets {
                let i = center_idx + off;
                if i >= 0 && i + 1 < len {
                    let s0 = self.raw[i as usize] as f64;
                    let s1 = self.raw[(i + 1) as usize] as f64;
                    if (s0 <= 0.0 && s1 >= 0.0) || (s0 >= 0.0 && s1 <= 0.0) {
                        let denom = (s1 - s0).abs();
                        let frac = if denom > 1e-12 {
                            (s0.abs() / denom).clamp(0.0, 1.0)
                        } else {
                            0.0
                        };
                        return self.offset + (i as f64 + frac) / sr;
                    }
                }
            }
        }
        t
    }

    /// Compute SVG `<path d="...">` waveform envelope polygon across piecewise-linear band segments.
    pub fn compute_waveform_path(&self, segs: &[LinearSeg], y: f64, h: f64) -> String {
        if self.raw.is_empty() || segs.is_empty() || h <= 0.0 {
            return String::new();
        }
        let sr = self.sample_rate as f64;
        let len = self.raw.len();
        let mid_y = y + h * 0.5;
        let amp_scale = (h * 0.46) / (self.peak_amplitude.max(1e-4) as f64);

        let mut out = String::new();
        for seg in segs {
            if seg.collapsed {
                continue;
            }
            let w = seg.x1 - seg.x0;
            let dt = seg.t1 - seg.t0;
            if w < 0.5 || dt <= 0.0 {
                continue;
            }
            let cols = (w.ceil() as usize).clamp(2, 4096);
            let mut top_pts: Vec<(f64, f64)> = Vec::with_capacity(cols);
            let mut bot_pts: Vec<(f64, f64)> = Vec::with_capacity(cols);

            for c in 0..cols {
                let f0 = c as f64 / cols as f64;
                let f1 = (c + 1) as f64 / cols as f64;
                let ta = seg.t0 + f0 * dt - self.offset;
                let tb = seg.t0 + f1 * dt - self.offset;
                let ia = ((ta * sr).floor() as isize).clamp(0, len as isize - 1) as usize;
                let ib = ((tb * sr).ceil() as isize).clamp((ia + 1) as isize, len as isize) as usize;

                let mut vmin = self.raw[ia];
                let mut vmax = self.raw[ia];
                for &s in &self.raw[ia..ib] {
                    if s < vmin {
                        vmin = s;
                    }
                    if s > vmax {
                        vmax = s;
                    }
                }
                let x = seg.x0 + (c as f64 + 0.5) / (cols as f64) * w;
                let y_top = (mid_y - (vmax as f64) * amp_scale).clamp(y, y + h);
                let y_bot = (mid_y - (vmin as f64) * amp_scale).clamp(y, y + h);
                top_pts.push((x, y_top));
                bot_pts.push((x, y_bot));
            }

            if let Some(&(x0, y0)) = top_pts.first() {
                use std::fmt::Write;
                let _ = write!(out, "M{:.2},{:.2}", x0, y0);
                for &(px, py) in &top_pts[1..] {
                    let _ = write!(out, "L{:.2},{:.2}", px, py);
                }
                for &(px, py) in bot_pts.iter().rev() {
                    let _ = write!(out, "L{:.2},{:.2}", px, py);
                }
                out.push('Z');
            }
        }
        out
    }
}

pub fn summarize_pcm_f32(samples: &[f32], sample_rate: u32) -> Result<AudioSummary, DspError> {
    if sample_rate == 0 {
        return Err(DspError::InvalidAudio("sample_rate must be > 0".into()));
    }
    let peak_amplitude = samples.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()));
    Ok(AudioSummary {
        sample_rate,
        sample_count: samples.len(),
        duration: samples.len() as f64 / sample_rate as f64,
        peak_amplitude,
    })
}

fn percentile_sorted(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let pos = (q.clamp(0.0, 1.0) * (sorted.len() - 1) as f64).clamp(0.0, (sorted.len() - 1) as f64);
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    if lo == hi {
        sorted[lo]
    } else {
        let frac = pos - lo as f64;
        sorted[lo] * (1.0 - frac) + sorted[hi] * frac
    }
}

#[derive(Clone, Copy)]
struct PitchCand {
    f0: f64,
    score: f64,
}

#[derive(Clone)]
struct PitchFrameObs {
    t: f64,
    hf_ratio: f64,
    zcr_hz: f64,
    cands: Vec<PitchCand>,
}

/// Solve all complex roots of monic polynomial `z^n + a[1]*z^{n-1} + ... + a[n] = 0`
/// using Aberth-Ehrlich simultaneous iteration (converges cubically in ~12-16 iterations).
fn solve_lpc_roots(a: &[f64]) -> Vec<(f64, f64)> {
    let n = a.len().saturating_sub(1);
    if n == 0 {
        return Vec::new();
    }
    // Initial root guesses on a slightly asymmetric circle inside unit disk to break conjugate symmetry ties
    let mut roots: Vec<(f64, f64)> = (0..n)
        .map(|k| {
            let angle = 2.0 * PI * (k as f64 + 0.37) / (n as f64) + 0.07;
            let rad = 0.88;
            (rad * angle.cos(), rad * angle.sin())
        })
        .collect();

    for _iter in 0..22 {
        let mut max_step_sq = 0.0_f64;
        for i in 0..n {
            let (zr, zi) = roots[i];
            // Horner's method for P(z) and P'(z)
            let mut pr = 1.0_f64;
            let mut pi = 0.0_f64;
            let mut dpr = 0.0_f64;
            let mut dpi = 0.0_f64;
            for & coeff in &a[1..=n] {
                // dP = dP * z + P
                let ndpr = dpr * zr - dpi * zi + pr;
                let ndpi = dpr * zi + dpi * zr + pi;
                dpr = ndpr;
                dpi = ndpi;
                // P = P * z + coeff
                let npr = pr * zr - pi * zi + coeff;
                let npi = pr * zi + pi * zr;
                pr = npr;
                pi = npi;
            }
            let p_mag_sq = pr * pr + pi * pi;
            if p_mag_sq < 1e-26 {
                continue;
            }
            let dp_mag_sq = dpr * dpr + dpi * dpi;
            if dp_mag_sq < 1e-28 {
                continue;
            }
            // w = P(z) / P'(z)
            let wr = (pr * dpr + pi * dpi) / dp_mag_sq;
            let wi = (pi * dpr - pr * dpi) / dp_mag_sq;

            // Sum_{j != i} 1 / (z_i - z_j)
            let mut sr = 0.0_f64;
            let mut si = 0.0_f64;
            for (j, &(ojr, oji)) in roots.iter().enumerate() {
                if j == i {
                    continue;
                }
                let dr = zr - ojr;
                let di = zi - oji;
                let d2 = dr * dr + di * di;
                if d2 > 1e-24 {
                    sr += dr / d2;
                    si -= di / d2;
                }
            }

            // denom = 1 - w * sum
            let den_r = 1.0 - (wr * sr - wi * si);
            let den_i = -(wr * si + wi * sr);
            let den2 = den_r * den_r + den_i * den_i;
            if den2 > 1e-24 {
                let step_r = (wr * den_r + wi * den_i) / den2;
                let step_i = (wi * den_r - wr * den_i) / den2;
                roots[i].0 -= step_r;
                roots[i].1 -= step_i;
                let step2 = step_r * step_r + step_i * step_i;
                if step2 > max_step_sq {
                    max_step_sq = step2;
                }
            }
        }
        if max_step_sq < 1e-18 {
            break;
        }
    }
    roots
}

pub fn analyze_pcm_f32(
    samples: Vec<f32>,
    sample_rate: u32,
    offset: f64,
) -> Result<AudioAnalysis, DspError> {
    if sample_rate == 0 {
        return Err(DspError::InvalidAudio("sample_rate must be > 0".into()));
    }
    let sr = sample_rate as f64;
    let len = samples.len();
    let peak_amplitude = samples.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()));
    let pre = pre_emphasis(&samples, sample_rate);
    let (fft_size, half_win, g_win) = build_gaussian_window(sample_rate);
    let win_len = g_win.len();

    // Estimate robust P99.5 spectrogram peak dB across sampled frames so single-frame pop spikes
    // cannot raise the noise floor and wash out weak fricatives.
    let mut re = vec![0.0_f64; fft_size];
    let mut im = vec![0.0_f64; fft_size];
    let mut frame_peaks: Vec<f64> = Vec::new();
    let probe_step = ((sr * 0.008).round() as usize)
        .max(len / 420)
        .max(1);
    let max_bin = (fft_size >> 1).min(((8000.0 / sr) * (fft_size as f64)).ceil() as usize);

    if len > half_win * 2 {
        let mut c = half_win;
        while c < len - half_win {
            re.fill(0.0);
            im.fill(0.0);
            for k in 0..win_len {
                re[k] = (pre[c - half_win + k] as f64) * g_win[k];
            }
            fft_in_place(&mut re, &mut im);
            let mut frame_max = -120.0_f64;
            for b in 1..=max_bin {
                let p = re[b] * re[b] + im[b] * im[b];
                if p > 1e-18 {
                    let db = 10.0 * p.log10();
                    if db > frame_max {
                        frame_max = db;
                    }
                }
            }
            if frame_max > -120.0 {
                frame_peaks.push(frame_max);
            }
            c += probe_step;
        }
    }
    let mut spec_max_db = if frame_peaks.is_empty() {
        -120.0_f64
    } else {
        frame_peaks.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        percentile_sorted(&frame_peaks, 0.995)
    };
    if spec_max_db < -90.0 {
        spec_max_db = 0.0;
    }

    // Global peak RMS (and robust P98 voiced RMS) for voicing gate
    let mut max_rms = 1e-6_f64;
    let rms_win = ((sr * 0.02).round() as usize).max(64);
    let mut rms_vals: Vec<f64> = Vec::new();
    if len >= rms_win {
        let mut i = 0;
        while i + rms_win <= len {
            let mut s = 0.0_f64;
            for j in 0..rms_win {
                let v = samples[i + j] as f64;
                s += v * v;
            }
            let r = (s / rms_win as f64).sqrt();
            if r > max_rms {
                max_rms = r;
            }
            if r > 1e-5 {
                rms_vals.push(r);
            }
            i += rms_win;
        }
    }
    rms_vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let ref_rms = if rms_vals.is_empty() {
        max_rms
    } else {
        percentile_sorted(&rms_vals, 0.96).max(max_rms * 0.35).max(1e-6)
    };

    // =========================================================================
    // 1. Pitch F0 Extraction: Voice-Band Filtered FFT-NSDF + Viterbi DP
    // =========================================================================
    let mut pitch_track = Vec::new();
    // 28 ms window + 6 ms hop resolves short light-tone / checked-tone / murmured syllables (40-60 ms)
    // without smearing across adjacent voiceless consonants, while still spanning >= 2 periods down to 72 Hz.
    let p_win = ((sr * 0.028).round() as usize).clamp(224, 2048);
    let p_hop = ((sr * 0.006).round() as usize).max(48);
    let min_lag = ((sr / 725.0).floor() as usize).max(4);
    let max_lag = ((sr / 68.0).ceil() as usize).min(p_win.saturating_sub(12));

    if len >= p_win && max_lag > min_lag + 2 {
        let p_fft_n = (p_win * 2).next_power_of_two();
        let mut acf_re = vec![0.0_f64; p_fft_n];
        let mut acf_im = vec![0.0_f64; p_fft_n];
        let mut lp_buf = vec![0.0_f64; p_win];
        let mut lp_tmp = vec![0.0_f64; p_win];
        let mut prefix_sq = vec![0.0_f64; p_win + 1];
        let mut nsdf = vec![0.0_f64; max_lag + 2];
        let mut frames: Vec<PitchFrameObs> = Vec::with_capacity(len / p_hop + 2);

        // Zero-phase [0.25, 0.5, 0.25] binomial smoothing passes calibrated to ~1.7 kHz -3dB cutoff
        // across any sample rate: strips breathy/whisper turbulence (>2 kHz) so murmured vowels
        // retain crisp harmonic NSDF peaks without phase distortion.
        let lp_passes = ((sr / 9000.0).round() as usize).clamp(1, 8);
        let win_dur_sec = p_win as f64 / sr;
        let mut start = 0usize;

        while start + p_win <= len {
            let t_center = offset + (start as f64 + p_win as f64 * 0.5) / sr;

            let mut sum_v = 0.0_f64;
            for i in 0..p_win {
                sum_v += samples[start + i] as f64;
            }
            let dc = sum_v / (p_win as f64);

            let mut raw_energy = 0.0_f64;
            let mut pre_energy = 0.0_f64;
            let mut zc_count = 0usize;
            let mut prev_s = (samples[start] as f64) - dc;
            for i in 0..p_win {
                let s = (samples[start + i] as f64) - dc;
                let ps = pre[start + i] as f64;
                lp_buf[i] = s;
                raw_energy += s * s;
                pre_energy += ps * ps;
                if i > 0 && ((prev_s <= 0.0 && s > 0.0) || (prev_s >= 0.0 && s < 0.0)) {
                    zc_count += 1;
                }
                prev_s = s;
            }

            let raw_rms = (raw_energy / p_win as f64).sqrt();
            let pre_rms = (pre_energy / p_win as f64).sqrt();
            let rel_rms = raw_rms / ref_rms;
            let hf_ratio = pre_rms / raw_rms.max(1e-9);
            let zcr_hz = (zc_count as f64 * 0.5) / win_dur_sec;

            // Apply zero-phase voice-band low-pass filter to lp_buf
            for _ in 0..lp_passes {
                lp_tmp[0] = 0.75 * lp_buf[0] + 0.25 * lp_buf[1];
                for i in 1..(p_win - 1) {
                    lp_tmp[i] = 0.25 * lp_buf[i - 1] + 0.5 * lp_buf[i] + 0.25 * lp_buf[i + 1];
                }
                lp_tmp[p_win - 1] = 0.25 * lp_buf[p_win - 2] + 0.75 * lp_buf[p_win - 1];
                lp_buf.copy_from_slice(&lp_tmp);
            }

            let mut lp_energy = 0.0_f64;
            prefix_sq[0] = 0.0;
            acf_re.fill(0.0);
            acf_im.fill(0.0);
            for i in 0..p_win {
                let lv = lp_buf[i];
                acf_re[i] = lv;
                let sq = lv * lv;
                lp_energy += sq;
                prefix_sq[i + 1] = lp_energy;
            }
            let lp_rms = (lp_energy / p_win as f64).sqrt();
            // Voice-band energy ratio: near 1.0 for vowels/murmurs, < 0.50 for voiceless sibilants/whispers
            let vber = lp_rms / raw_rms.max(1e-9);

            // Allow quiet murmured speech down to rel_rms >= 0.018 (up to -35 dB below shouted peaks!),
            // while rejecting silent background or pure high-frequency sibilant/whisper turbulence.
            if rel_rms < 0.018 || (zcr_hz > 2800.0 && (hf_ratio > 1.35 || vber < 0.55)) || vber < 0.34 {
                frames.push(PitchFrameObs {
                    t: t_center,
                    hf_ratio,
                    zcr_hz,
                    cands: Vec::new(),
                });
                start += p_hop;
                continue;
            }

            // Exact autocorrelation of voice-band signal via FFT + IFFT
            fft_in_place(&mut acf_re, &mut acf_im);
            for k in 0..p_fft_n {
                acf_re[k] = acf_re[k] * acf_re[k] + acf_im[k] * acf_im[k];
                acf_im[k] = 0.0;
            }
            fft_in_place(&mut acf_re, &mut acf_im);
            let inv_n = 1.0 / (p_fft_n as f64);

            let total_sq = prefix_sq[p_win];
            let mut max_peak = -1.0_f64;
            for lag in min_lag..=(max_lag + 1).min(p_win - 1) {
                let acf_val = acf_re[lag] * inv_n;
                let m = prefix_sq[p_win - lag] + (total_sq - prefix_sq[lag]);
                let val = if m > 1e-12 { (2.0 * acf_val) / m } else { 0.0 };
                nsdf[lag] = val;
                if lag <= max_lag && val > max_peak {
                    max_peak = val;
                }
            }

            let mut cands: Vec<PitchCand> = Vec::new();
            if max_peak >= 0.48 {
                let cand_floor = (max_peak * 0.70).max(0.46);
                // Only examine positive lobes (after the first negative/zero crossing from lag 0)
                // so broad low-pass mainlobes at min_lag are never mistaken for 700 Hz pitch!
                let mut first_valley = min_lag;
                while first_valley < max_lag && nsdf[first_valley] > 0.0 && nsdf[first_valley + 1] <= nsdf[first_valley] {
                    first_valley += 1;
                }

                let mut lag = first_valley.max(min_lag + 1);
                while lag < max_lag {
                    if nsdf[lag] >= cand_floor && nsdf[lag] >= nsdf[lag - 1] && nsdf[lag] > nsdf[lag + 1] {
                        let y0 = nsdf[lag - 1];
                        let y1 = nsdf[lag];
                        let y2 = nsdf[lag + 1];
                        let denom = y0 - 2.0 * y1 + y2;
                        let (shift, peak_val) = if denom.abs() > 1e-9 {
                            let d = (0.5 * (y0 - y2) / denom).clamp(-0.5, 0.5);
                            let pv = (y1 - 0.25 * (y0 - y2) * d).clamp(-1.0, 1.0);
                            (d, pv)
                        } else {
                            (0.0, y1)
                        };
                        let f0 = sr / (lag as f64 + shift);
                        if (68.0..=700.0).contains(&f0) {
                            let oct_lag = ((lag as f64) / (min_lag as f64)).log2();
                            // High-F0 (>380 Hz) requires genuine vocal energy or clear low-band dominance;
                            // quiet breathy whispers cannot fake 500-700 Hz formant ringing as F0!
                            let hi_f0_guard = if f0 > 420.0 && rel_rms < 0.30 {
                                0.22
                            } else if f0 > 320.0 && (hf_ratio > 0.95 || zcr_hz > 1550.0 || vber < 0.68) {
                                0.18 + 0.12 * ((f0 - 320.0) / 200.0)
                            } else {
                                0.0
                            };
                            let breath_pen = if vber < 0.55 {
                                0.14 * ((0.55 - vber) / 0.25)
                            } else if hf_ratio > 1.45 {
                                0.10
                            } else {
                                0.0
                            };
                            let ultra_low_pen = if f0 < 88.0 && rel_rms < 0.12 { 0.09 } else { 0.0 };
                            let score = peak_val - 0.018 * oct_lag - hi_f0_guard - breath_pen - ultra_low_pen;
                            if score > 0.43 {
                                cands.push(PitchCand { f0, score });
                            }
                        }
                    }
                    lag += 1;
                }
                cands.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
                cands.truncate(4);
            }

            frames.push(PitchFrameObs {
                t: t_center,
                hf_ratio,
                zcr_hz,
                cands,
            });
            start += p_hop;
        }

        // Viterbi dynamic programming across all frames (6 ms hop):
        // Lower VU_SWITCH_COST (0.105 vs 0.24) allows genuine short/murmured 40-60 ms syllables
        // (e.g. '点儿', light-tone '个', checked tones) to survive without erasing soft vowels!
        let n_frames = frames.len();
        const MAX_STATES: usize = 5;
        let mut dp_score = vec![[-1e18_f64; MAX_STATES]; n_frames];
        let mut dp_back = vec![[0usize; MAX_STATES]; n_frames];

        const VOICING_THRESHOLD: f64 = 0.545;
        const VU_SWITCH_COST: f64 = 0.105;
        const OCTAVE_SMOOTH_WEIGHT: f64 = 0.58;
        const OCTAVE_JUMP_PENALTY: f64 = 0.64;

        for (t_idx, obs) in frames.iter().enumerate() {
            let unvoiced_emit = VOICING_THRESHOLD
                + (if obs.hf_ratio > 1.35 || obs.zcr_hz > 2100.0 { 0.06 } else { 0.0 });

            if t_idx == 0 {
                dp_score[0][0] = unvoiced_emit;
                for (k, c) in obs.cands.iter().enumerate() {
                    dp_score[0][k + 1] = c.score;
                }
                continue;
            }

            let prev_obs = &frames[t_idx - 1];
            let prev_n_st = 1 + prev_obs.cands.len();

            let mut best_u = dp_score[t_idx - 1][0];
            let mut best_u_prev = 0usize;
            for ps in 1..prev_n_st {
                let cand_u = dp_score[t_idx - 1][ps] - VU_SWITCH_COST;
                if cand_u > best_u {
                    best_u = cand_u;
                    best_u_prev = ps;
                }
            }
            dp_score[t_idx][0] = best_u + unvoiced_emit;
            dp_back[t_idx][0] = best_u_prev;

            for (k, c) in obs.cands.iter().enumerate() {
                let s_st = k + 1;
                let mut best_v = dp_score[t_idx - 1][0] - VU_SWITCH_COST;
                let mut best_v_prev = 0usize;
                for (pk, pc) in prev_obs.cands.iter().enumerate() {
                    let ps = pk + 1;
                    let d_oct = (c.f0 / pc.f0).log2().abs();
                    let jump_pen = OCTAVE_SMOOTH_WEIGHT * d_oct * d_oct
                        + if d_oct > 0.38 { OCTAVE_JUMP_PENALTY * (d_oct - 0.32) } else { 0.0 };
                    let cand_v = dp_score[t_idx - 1][ps] - jump_pen;
                    if cand_v > best_v {
                        best_v = cand_v;
                        best_v_prev = ps;
                    }
                }
                dp_score[t_idx][s_st] = best_v + c.score;
                dp_back[t_idx][s_st] = best_v_prev;
            }
        }

        let mut chosen_state = vec![0usize; n_frames];
        if n_frames > 0 {
            let last_n_st = 1 + frames[n_frames - 1].cands.len();
            let mut best_s = 0usize;
            let mut best_val = dp_score[n_frames - 1][0];
            for s_st in 1..last_n_st {
                if dp_score[n_frames - 1][s_st] > best_val {
                    best_val = dp_score[n_frames - 1][s_st];
                    best_s = s_st;
                }
            }
            chosen_state[n_frames - 1] = best_s;
            for t_idx in (1..n_frames).rev() {
                chosen_state[t_idx - 1] = dp_back[t_idx][chosen_state[t_idx]];
            }
        }

        for (t_idx, obs) in frames.iter().enumerate() {
            let st = chosen_state[t_idx];
            let f0_opt = if st >= 1 && st <= obs.cands.len() {
                Some(obs.cands[st - 1].f0)
            } else {
                None
            };
            pitch_track.push(PitchPoint {
                t: obs.t,
                f0: f0_opt,
            });
        }

        // Prune micro-blips shorter than 4 frames (< 24 ms at 6 ms hop)
        let mut run_start: Option<usize> = None;
        for i in 0..=pitch_track.len() {
            let is_v = i < pitch_track.len() && pitch_track[i].f0.is_some();
            if is_v && run_start.is_none() {
                run_start = Some(i);
            } else if !is_v {
                if let Some(rs) = run_start {
                    if i - rs < 6 && pitch_track.len() > 12 {
                        for item in &mut pitch_track[rs..i] {
                            item.f0 = None;
                        }
                    }
                    run_start = None;
                }
            }
        }

        // Speaker-coherent transient whistle/clink rejection
        let mut all_v: Vec<f64> = pitch_track.iter().filter_map(|p| p.f0).collect();
        if all_v.len() >= 16 {
            all_v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let med_f0 = all_v[all_v.len() / 2];
            if med_f0 < 310.0 {
                let hi_cap = (med_f0 * 2.15).max(430.0);
                let mut rs_opt: Option<usize> = None;
                for i in 0..=pitch_track.len() {
                    let is_v = i < pitch_track.len() && pitch_track[i].f0.is_some();
                    if is_v && rs_opt.is_none() {
                        rs_opt = Some(i);
                    } else if !is_v {
                        if let Some(rs) = rs_opt {
                            let run_len = i - rs;
                            if run_len <= 12 {
                                let mut sum = 0.0;
                                for item in &pitch_track[rs..i] {
                                    sum += item.f0.unwrap_or(0.0);
                                }
                                if sum / (run_len as f64) > hi_cap {
                                    for item in &mut pitch_track[rs..i] {
                                        item.f0 = None;
                                    }
                                }
                            }
                            rs_opt = None;
                        }
                    }
                }
            }
        }
    }

    // 3-point median polish on voiced F0
    if pitch_track.len() >= 3 {
        let orig: Vec<Option<f64>> = pitch_track.iter().map(|p| p.f0).collect();
        for i in 1..(pitch_track.len() - 1) {
            if let (Some(a), Some(b), Some(c)) = (orig[i - 1], orig[i], orig[i + 1]) {
                let mut arr = [a, b, c];
                arr.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
                pitch_track[i].f0 = Some(arr[1]);
            }
        }
    }

    // Speaker-adaptive robust F0 display bounds (P2–P98 with 20 Hz margin snapped to 25 Hz ticks)
    let mut voiced_f0: Vec<f64> = Vec::new();
    let pt_len = pitch_track.len();
    for (i, p) in pitch_track.iter().enumerate() {
        let f0 = match p.f0 {
            Some(v) => v,
            None => continue,
        };
        if !f0.is_finite() {
            continue;
        }
        if pt_len >= 2 {
            let has_prev = i > 0 && pitch_track[i - 1].f0.is_some();
            let has_next = i + 1 < pt_len && pitch_track[i + 1].f0.is_some();
            if !has_prev && !has_next {
                continue;
            }
        }
        voiced_f0.push(f0);
    }

    let (f0_floor, f0_ceil) = if voiced_f0.is_empty() {
        (65.0_f64, 500.0_f64)
    } else {
        voiced_f0.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let p2 = percentile_sorted(&voiced_f0, 0.02);
        let p98 = percentile_sorted(&voiced_f0, 0.98);
        let mut floor = (((p2 - 20.0).max(50.0) / 25.0).floor() * 25.0).max(50.0);
        let mut ceil = (((p98 + 20.0).min(700.0) / 25.0).ceil() * 25.0).clamp(175.0, 700.0);
        if ceil - floor < 125.0 {
            let mid = 0.5 * (p2 + p98);
            floor = (((mid - 62.5) / 25.0).floor() * 25.0).max(50.0);
            ceil = (floor + 125.0).min(700.0);
            if ceil < p98 + 15.0 {
                ceil = (((p98 + 20.0) / 25.0).ceil() * 25.0).min(700.0);
            }
            if ceil - floor < 125.0 {
                floor = (ceil - 125.0).max(50.0);
            }
        }
        (floor, ceil)
    };

    // =========================================================================
    // 2. Formants F1-F3: Anti-Aliased Decimation + LPC Polynomial Root-Solving + DP Continuity
    // =========================================================================
    let mut formant_track = Vec::new();
    let dec = ((sr / 11_000.0).round() as usize).max(1);
    let eff_sr = sr / dec as f64;
    let dec_owned: Vec<f32>;
    let dec_signal: &[f32] = if dec > 1 {
        let lpf_half = (dec * 4).clamp(12, 64);
        let tap_count = lpf_half * 2 + 1;
        let mut lpf_kernel = vec![0.0_f64; tap_count];
        let fc_norm = 0.44 / dec as f64;
        let mut k_sum = 0.0_f64;
        for k in -(lpf_half as isize)..=(lpf_half as isize) {
            let kf = k as f64;
            let sinc = if k == 0 {
                2.0 * fc_norm
            } else {
                (2.0 * PI * fc_norm * kf).sin() / (PI * kf)
            };
            let hann = 0.5 * (1.0 + (PI * kf / lpf_half as f64).cos());
            let wv = sinc * hann;
            lpf_kernel[(k + lpf_half as isize) as usize] = wv;
            k_sum += wv;
        }
        if k_sum > 0.0 {
            for v in &mut lpf_kernel {
                *v /= k_sum;
            }
        }
        let dec_len = len / dec;
        let mut ds = vec![0.0_f32; dec_len];
        for (n, slot) in ds.iter_mut().enumerate() {
            let center = (n * dec) as isize;
            let mut acc = 0.0_f64;
            for k in -(lpf_half as isize)..=(lpf_half as isize) {
                let idx = center + k;
                if idx >= 0 && (idx as usize) < len {
                    acc += (samples[idx as usize] as f64)
                        * lpf_kernel[(k + lpf_half as isize) as usize];
                }
            }
            *slot = acc as f32;
        }
        dec_owned = ds;
        &dec_owned
    } else {
        &samples
    };

    let dec_len = dec_signal.len();
    let f_win_dec = ((eff_sr * 0.030).round() as usize).clamp(48, 1024);
    let f_hop_dec = ((eff_sr * 0.01).round() as usize).max(16);
    // Praat-standard adaptive order: ~2 poles per kHz of Nyquist + 2 for glottal/radiation tilt
    let p_order = (((eff_sr / 1000.0).round() as usize) + 2).clamp(10, 18);

    if dec_len >= f_win_dec {
        let mut dec_buf = vec![0.0_f64; f_win_dec];
        let mut ef = vec![0.0_f64; f_win_dec];
        let mut eb = vec![0.0_f64; f_win_dec];
        let mut lpc_a = vec![0.0_f64; p_order + 1];
        let mut lpc_prev = vec![0.0_f64; p_order + 1];
        let f_nyq = (eff_sr * 0.47).min(4700.0);

        // Gentle Gaussian window (Praat standard for Burg formant analysis)
        let win_weights: Vec<f64> = (0..f_win_dec)
            .map(|i| {
                let x = (i as f64 - 0.5 * (f_win_dec - 1) as f64) / (0.5 * (f_win_dec - 1).max(1) as f64);
                ((-3.0 * x * x).exp() - (-3.0_f64).exp()) / (1.0 - (-3.0_f64).exp())
            })
            .collect();

        let is_voiced_near = |t: f64| -> bool {
            if pitch_track.is_empty() {
                return false;
            }
            let idx = pitch_track.partition_point(|p| p.t < t);
            for k in idx.saturating_sub(2)..=(idx + 2).min(pitch_track.len().saturating_sub(1)) {
                if (pitch_track[k].t - t).abs() <= 0.022 && pitch_track[k].f0.is_some() {
                    return true;
                }
            }
            false
        };

        #[derive(Clone)]
        struct FmCand {
            freqs: Vec<f64>,
            local_cost: f64,
        }
        struct RawFmFrame {
            t: f64,
            cands: Vec<FmCand>,
        }
        let mut raw_frames: Vec<RawFmFrame> = Vec::new();

        let priors = [500.0_f64, 1550.0_f64, 2600.0_f64];
        let slot_bounds = [(200.0, 1050.0), (480.0, 2950.0), (1600.0, 4450.0)];
        let pre_alpha = (-2.0 * PI * 50.0 / eff_sr).exp();

        let mut start = 0usize;
        while start + f_win_dec <= dec_len {
            let t_center = offset + (start as f64 + f_win_dec as f64 * 0.5) / eff_sr;
            let mut dc_sum = 0.0_f64;
            for i in 0..f_win_dec {
                dc_sum += dec_signal[start + i] as f64;
            }
            let dc = dc_sum / (f_win_dec as f64);

            let mut e_sum = 0.0_f64;
            let mut zc = 0usize;
            let mut prev_s = (dec_signal[start] as f64) - dc;
            for i in 0..f_win_dec {
                let s = (dec_signal[start + i] as f64) - dc;
                e_sum += s * s;
                dec_buf[i] = s;
                if i > 0 && ((prev_s <= 0.0 && s > 0.0) || (prev_s >= 0.0 && s < 0.0)) {
                    zc += 1;
                }
                prev_s = s;
            }
            let rms = (e_sum / f_win_dec as f64).sqrt();
            let zcr_hz = (zc as f64 * 0.5) / (f_win_dec as f64 / eff_sr);
            let voiced_here = is_voiced_near(t_center);

            if rms < ref_rms * 0.045 || (!voiced_here && (rms < ref_rms * 0.12 || zcr_hz > 1950.0)) {
                start += f_hop_dec;
                continue;
            }

            // Pre-emphasis + Gaussian window into forward/backward Burg lattice buffers
            for i in (1..f_win_dec).rev() {
                let v = (dec_buf[i] - pre_alpha * dec_buf[i - 1]) * win_weights[i];
                ef[i] = v;
                eb[i] = v;
            }
            let v0 = dec_buf[0] * (1.0 - pre_alpha) * win_weights[0];
            ef[0] = v0;
            eb[0] = v0;

            // Burg's lattice recursion (resolves closely-spaced F1/F2 without autocorrelation window smear)
            lpc_a.fill(0.0);
            lpc_a[0] = 1.0;
            let mut valid = true;
            for m in 1..=p_order {
                let mut num = 0.0_f64;
                let mut den = 0.0_f64;
                for i in m..f_win_dec {
                    let f_val = ef[i];
                    let b_val = eb[i - 1];
                    num += f_val * b_val;
                    den += f_val * f_val + b_val * b_val;
                }
                if den <= 1e-14 {
                    valid = false;
                    break;
                }
                let k = (-2.0 * num / den).clamp(-0.9992, 0.9992);
                for i in (m..f_win_dec).rev() {
                    let f_old = ef[i];
                    let b_old = eb[i - 1];
                    ef[i] = f_old + k * b_old;
                    eb[i] = b_old + k * f_old;
                }
                for j in 1..m {
                    lpc_prev[j] = lpc_a[j] + k * lpc_a[m - j];
                }
                lpc_a[1..m].copy_from_slice(&lpc_prev[1..m]);
                lpc_a[m] = k;
            }
            if !valid {
                start += f_hop_dec;
                continue;
            }

            let roots = solve_lpc_roots(&lpc_a);
            let mut poles: Vec<(f64, f64)> = Vec::with_capacity(p_order / 2);
            for (zr, zi) in roots {
                if zi <= 1e-5 {
                    continue;
                }
                let mag = (zr * zr + zi * zi).sqrt();
                if mag <= 0.30 || mag >= 1.02 {
                    continue;
                }
                let theta = zi.atan2(zr);
                let freq = (theta / (2.0 * PI)) * eff_sr;
                let bw = (-(mag.min(0.9999)).ln() / PI) * eff_sr;
                let max_bw = 460.0 + 0.08 * freq;
                if freq >= 190.0 && freq <= f_nyq && bw <= max_bw {
                    poles.push((freq, bw));
                }
            }
            poles.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

            let m_poles = poles.len();
            let mut cands: Vec<FmCand> = Vec::new();
            if m_poles >= 3 {
                for i in 0..m_poles {
                    for j in (i + 1)..m_poles {
                        for k in (j + 1)..m_poles {
                            let f = [poles[i].0, poles[j].0, poles[k].0];
                            let b = [poles[i].1, poles[j].1, poles[k].1];
                            if f[1] - f[0] < 120.0 || f[2] - f[1] < 200.0 {
                                continue;
                            }
                            let mut cost = 0.0_f64;
                            for s_idx in 0..3 {
                                let (lo, hi) = slot_bounds[s_idx];
                                if f[s_idx] < lo {
                                    cost += 6.5 * (lo - f[s_idx]);
                                } else if f[s_idx] > hi {
                                    cost += 6.5 * (f[s_idx] - hi);
                                }
                                cost += 0.24 * (f[s_idx] - priors[s_idx]).abs();
                                cost += 0.65 * b[s_idx];
                            }
                            cands.push(FmCand {
                                freqs: vec![f[0], f[1], f[2]],
                                local_cost: cost,
                            });
                        }
                    }
                }
                cands.sort_by(|a, b| {
                    a.local_cost
                        .partial_cmp(&b.local_cost)
                        .unwrap_or(std::cmp::Ordering::Equal)
                });
                cands.truncate(6);
            }

            if cands.is_empty() && !poles.is_empty() {
                let mut fb = Vec::new();
                for &(f, _) in poles.iter().take(3) {
                    if fb.last().map_or(true, |&p| f - p >= 120.0) {
                        fb.push(f);
                    }
                }
                if !fb.is_empty() {
                    cands.push(FmCand {
                        freqs: fb,
                        local_cost: 0.0,
                    });
                }
            }

            if !cands.is_empty() {
                raw_frames.push(RawFmFrame { t: t_center, cands });
            }
            start += f_hop_dec;
        }

        // Global Viterbi DP beam search across each contiguous voiced run (gap <= 25 ms)
        // so single-frame pole splits/dropouts never cause slot-swapping F1/F2 jumps.
        let mut r0 = 0usize;
        while r0 < raw_frames.len() {
            let mut r1 = r0 + 1;
            while r1 < raw_frames.len() && (raw_frames[r1].t - raw_frames[r1 - 1].t) <= 0.025 {
                r1 += 1;
            }
            let seg = &raw_frames[r0..r1];
            let seg_len = seg.len();
            let mut dp: Vec<Vec<f64>> = seg.iter().map(|f| vec![1e18; f.cands.len()]).collect();
            let mut back: Vec<Vec<usize>> = seg.iter().map(|f| vec![0; f.cands.len()]).collect();

            for (c_idx, c) in seg[0].cands.iter().enumerate() {
                dp[0][c_idx] = c.local_cost;
            }
            for step in 1..seg_len {
                for (c_idx, cur_c) in seg[step].cands.iter().enumerate() {
                    let mut best = 1e18_f64;
                    let mut best_p = 0usize;
                    for (p_idx, prev_c) in seg[step - 1].cands.iter().enumerate() {
                        let k_min = cur_c.freqs.len().min(prev_c.freqs.len());
                        let mut trans = 0.0_f64;
                        for s_idx in 0..k_min {
                            let df = (cur_c.freqs[s_idx] - prev_c.freqs[s_idx]).abs();
                            let w = if s_idx == 0 { 2.2 } else if s_idx == 1 { 1.6 } else { 1.1 };
                            trans += w * df + 0.0025 * df * df;
                        }
                        if cur_c.freqs.len() != prev_c.freqs.len() {
                            trans += 350.0;
                        }
                        let total = dp[step - 1][p_idx] + trans + cur_c.local_cost;
                        if total < best {
                            best = total;
                            best_p = p_idx;
                        }
                    }
                    dp[step][c_idx] = best;
                    back[step][c_idx] = best_p;
                }
            }

            let mut pick = vec![0usize; seg_len];
            let mut best_last = 1e18_f64;
            for (c_idx, &val) in dp[seg_len - 1].iter().enumerate() {
                if val < best_last {
                    best_last = val;
                    pick[seg_len - 1] = c_idx;
                }
            }
            for step in (1..seg_len).rev() {
                pick[step - 1] = back[step][pick[step]];
            }
            for (step, &c_idx) in pick.iter().enumerate() {
                formant_track.push(FormantPoint {
                    t: seg[step].t,
                    freqs: seg[step].cands[c_idx].freqs.clone(),
                });
            }
            r0 = r1;
        }
    }

    // 3-point median + gentle Hann smoothing across contiguous 3-formant voiced runs (< 25ms hop)
    if formant_track.len() >= 3 {
        let orig_f: Vec<Vec<f64>> = formant_track.iter().map(|p| p.freqs.clone()).collect();
        let orig_t: Vec<f64> = formant_track.iter().map(|p| p.t).collect();
        let mut med_f = orig_f.clone();

        for i in 1..(formant_track.len() - 1) {
            if orig_f[i - 1].len() == 3
                && orig_f[i].len() == 3
                && orig_f[i + 1].len() == 3
                && (orig_t[i] - orig_t[i - 1]) <= 0.025
                && (orig_t[i + 1] - orig_t[i]) <= 0.025
            {
                for s_idx in 0..3 {
                    let mut arr = [orig_f[i - 1][s_idx], orig_f[i][s_idx], orig_f[i + 1][s_idx]];
                    arr.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                    med_f[i][s_idx] = arr[1];
                }
            }
        }

        for i in 1..(formant_track.len() - 1) {
            if med_f[i - 1].len() == 3
                && med_f[i].len() == 3
                && med_f[i + 1].len() == 3
                && (orig_t[i] - orig_t[i - 1]) <= 0.025
                && (orig_t[i + 1] - orig_t[i]) <= 0.025
            {
                for s_idx in 0..3 {
                    formant_track[i].freqs[s_idx] =
                        0.24 * med_f[i - 1][s_idx] + 0.52 * med_f[i][s_idx] + 0.24 * med_f[i + 1][s_idx];
                }
            } else {
                formant_track[i].freqs.clone_from(&med_f[i]);
            }
        }
    }

    Ok(AudioAnalysis {
        sample_rate,
        offset,
        raw: samples,
        pre,
        fft_size,
        half_win,
        g_win,
        peak_amplitude,
        spec_max_db,
        max_rms,
        pitch_track,
        f0_floor,
        f0_ceil,
        formant_track,
    })
}
