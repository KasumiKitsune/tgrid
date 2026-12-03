use crate::analysis::AudioAnalysis;
use std::f32::consts::PI as PI_F32;
use tg_core::model::LinearSeg;

const GAMMA_LUT_BITS: usize = 10;
const GAMMA_LUT_LEN: usize = (1 << GAMMA_LUT_BITS) + 1;
/// Physical STFT hop ceiling (1.4 ms = 714 fps) for upsampled / high-DPI spectrogram segments:
/// oversamples the ~3.0 ms FWHM broadband Gaussian window by >2.1x while avoiding redundant per-pixel FFTs.
const MAX_FINE_HOP_SEC: f64 = 0.0014;
/// Maximum sub-frame spacing (1.85 ms) before narrow/compressed columns split into stratified sub-frames
/// so 1.2-4 ms plosive release bursts (`[p, t, k]`) never fall into inter-pixel blind spots.
const SUBFRAME_TARGET_SEC: f64 = 0.00185;
const MAX_SUBFRAMES_PER_COL: usize = 10;
const LN_TO_DB: f32 = 4.342_944_8_f32; // 10.0 / ln(10)
/// Sentinel stored in raster matrices for above-Nyquist rows, collapsed-segment gaps, and
/// out-of-range columns so scientific colormaps (`viridis`/`inferno`/`magma`) render inactive
/// canvas regions as paper white `[255, 255, 255, 255]` while mapping active `0.0` noise floor
/// to `lut[0]`.
const INVALID_CELL_SENTINEL: f32 = -1.0;
/// Upper bound on spectrogram pixel/cell count (`4096 * 4096 = 16,777,216` pixels,
/// ~64 MiB normalized `f32` matrix / ~64 MiB RGBA output) to prevent OOM on malformed dimensions.
pub const MAX_SPECTROGRAM_PIXELS: usize = 16_777_216;

/// Precomputed single-precision radix-2 FFT plan with bit-reversal swap pairs and stage twiddle tables,
/// plus exact 2-real-frames-in-1-complex-FFT packing for 2x throughput on real STFT windows.
struct RealPairFftPlan {
    n: usize,
    swaps: Vec<(u32, u32)>,
    twiddles_re: Vec<f32>,
    twiddles_im: Vec<f32>,
}

impl RealPairFftPlan {
    fn new(n: usize) -> Self {
        if n < 2 || !n.is_power_of_two() || n > (u32::MAX as usize) {
            return Self {
                n: 0,
                swaps: Vec::new(),
                twiddles_re: Vec::new(),
                twiddles_im: Vec::new(),
            };
        }
        let mut swaps = Vec::with_capacity(n / 2);
        let mut j = 0usize;
        for i in 1..n {
            let mut bit = n >> 1;
            while (j & bit) != 0 {
                j ^= bit;
                bit >>= 1;
            }
            j ^= bit;
            if i < j {
                swaps.push((i as u32, j as u32));
            }
        }

        let mut twiddles_re = Vec::with_capacity(n);
        let mut twiddles_im = Vec::with_capacity(n);
        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let scale = (-2.0 * PI_F32) / (len as f32);
            for k in 0..half {
                let ang = scale * (k as f32);
                twiddles_re.push(ang.cos());
                twiddles_im.push(ang.sin());
            }
            len <<= 1;
        }

        Self {
            n,
            swaps,
            twiddles_re,
            twiddles_im,
        }
    }

    #[inline]
    fn exec_in_place(&self, re: &mut [f32], im: &mut [f32]) {
        let n = self.n;
        if n < 2 || re.len() < n || im.len() < n {
            return;
        }
        for &(a, b) in &self.swaps {
            let ia = a as usize;
            let ib = b as usize;
            re.swap(ia, ib);
            im.swap(ia, ib);
        }

        let mut tw_off = 0usize;
        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let tw_re = &self.twiddles_re[tw_off..tw_off + half];
            let tw_im = &self.twiddles_im[tw_off..tw_off + half];
            let mut i = 0usize;
            while i < n {
                for k in 0..half {
                    let a = i + k;
                    let b = a + half;
                    let wr = tw_re[k];
                    let wi = tw_im[k];
                    let br = re[b];
                    let bi = im[b];
                    let vr = br * wr - bi * wi;
                    let vi = br * wi + bi * wr;
                    let ur = re[a];
                    let ui = im[a];
                    re[a] = ur + vr;
                    im[a] = ui + vi;
                    re[b] = ur - vr;
                    im[b] = ui - vi;
                }
                i += len;
            }
            tw_off += half;
            len <<= 1;
        }
    }
}

fn build_gamma_lut() -> [f32; GAMMA_LUT_LEN] {
    let mut lut = [0.0_f32; GAMMA_LUT_LEN];
    let denom = (GAMMA_LUT_LEN - 1) as f64;
    for (i, slot) in lut.iter_mut().enumerate() {
        if i == 0 {
            *slot = 0.0;
        } else if i + 1 == GAMMA_LUT_LEN {
            *slot = 1.0;
        } else {
            *slot = ((i as f64) / denom).powf(0.92) as f32;
        }
    }
    lut
}

#[inline]
fn eval_gamma_lut(lut: &[f32; GAMMA_LUT_LEN], norm: f32) -> f32 {
    if !norm.is_finite() {
        return 0.0;
    }
    let clamped = norm.clamp(0.0, 1.0);
    let scaled = clamped * ((GAMMA_LUT_LEN - 1) as f32);
    let idx = (scaled as usize).min(GAMMA_LUT_LEN - 2);
    let frac = scaled - (idx as f32);
    lut[idx] + frac * (lut[idx + 1] - lut[idx])
}

#[inline]
fn load_windowed_frame(
    pre: &[f32],
    g_win: &[f32],
    half_win: isize,
    center: isize,
    dst: &mut [f32],
) {
    let len = pre.len() as isize;
    let win_len = g_win.len();
    dst.fill(0.0);
    let start_idx = center - half_win;
    let end_idx = start_idx + (win_len as isize);
    if start_idx >= 0 && end_idx <= len {
        let base = start_idx as usize;
        let src = &pre[base..base + win_len];
        for k in 0..win_len {
            let s = src[k];
            dst[k] = if s.is_finite() { s * g_win[k] } else { 0.0 };
        }
    } else {
        for k in 0..win_len {
            let idx = start_idx + (k as isize);
            if idx >= 0 && idx < len {
                let s = pre[idx as usize];
                dst[k] = if s.is_finite() { s * g_win[k] } else { 0.0 };
            }
        }
    }
}

/// Evaluate ONE real STFT frame into `out_a[0..=max_raw_bin]`.
#[inline]
#[allow(clippy::too_many_arguments)]
fn eval_single_stft_power(
    plan: &RealPairFftPlan,
    pre: &[f32],
    g_win: &[f32],
    half_win: isize,
    center: isize,
    re: &mut [f32],
    im: &mut [f32],
    max_raw_bin: usize,
    out_a: &mut [f32],
) {
    load_windowed_frame(pre, g_win, half_win, center, re);
    im.fill(0.0);
    plan.exec_in_place(re, im);
    for b in 0..=max_raw_bin {
        let r = re[b];
        let m = im[b];
        out_a[b] = r * r + m * m;
    }
}

/// Evaluate TWO real STFT frames simultaneously via `z[n] = a[n] + i * b[n]` in a SINGLE complex FFT!
#[inline]
#[allow(clippy::too_many_arguments)]
fn eval_paired_stft_power(
    plan: &RealPairFftPlan,
    pre: &[f32],
    g_win: &[f32],
    half_win: isize,
    center_a: isize,
    center_b: isize,
    re: &mut [f32],
    im: &mut [f32],
    max_raw_bin: usize,
    out_a: &mut [f32],
    out_b: &mut [f32],
) {
    load_windowed_frame(pre, g_win, half_win, center_a, re);
    load_windowed_frame(pre, g_win, half_win, center_b, im);
    plan.exec_in_place(re, im);

    let n = plan.n;
    let nyq = n >> 1;
    out_a[0] = re[0] * re[0];
    out_b[0] = im[0] * im[0];

    let top = max_raw_bin.min(nyq - 1);
    for b in 1..=top {
        let nb = n - b;
        let zr0 = re[b];
        let zi0 = im[b];
        let zr1 = re[nb];
        let zi1 = im[nb];
        let ar = 0.5 * (zr0 + zr1);
        let ai = 0.5 * (zi0 - zi1);
        let br = 0.5 * (zi0 + zi1);
        let bi = 0.5 * (zr1 - zr0);
        out_a[b] = ar * ar + ai * ai;
        out_b[b] = br * br + bi * bi;
    }
    if max_raw_bin >= nyq {
        out_a[nyq] = re[nyq] * re[nyq];
        out_b[nyq] = im[nyq] * im[nyq];
    }
}

/// Smooth raw FFT bin powers with a 3-tap `[0.18, 0.64, 0.18]` Hann kernel, convert to normalized dB,
/// and write into bin-major storage `bin_buf[b * stride + slot]`.
#[inline]
#[allow(clippy::too_many_arguments)]
fn store_normalized_bins(
    raw_p: &[f32],
    max_active_bin: usize,
    max_raw_bin: usize,
    min_db: f32,
    inv_dyn_range: f32,
    gamma_lut: &[f32; GAMMA_LUT_LEN],
    bin_buf: &mut [f32],
    stride: usize,
    slot: usize,
) {
    for b in 0..=max_active_bin {
        let p_l = if b > 0 { raw_p[b - 1] } else { raw_p[0] };
        let p_c = raw_p[b];
        let p_r = if b < max_raw_bin {
            raw_p[b + 1]
        } else {
            raw_p[max_raw_bin]
        };
        let mag_sq = 0.18 * p_l + 0.64 * p_c + 0.18 * p_r;
        if !mag_sq.is_finite() || mag_sq <= 1e-18 {
            bin_buf[b * stride + slot] = 0.0;
            continue;
        }
        let db = LN_TO_DB * mag_sq.ln();
        let norm = (db - min_db) * inv_dyn_range;
        if !norm.is_finite() || norm <= 0.0 {
            bin_buf[b * stride + slot] = 0.0;
        } else {
            bin_buf[b * stride + slot] = eval_gamma_lut(gamma_lut, norm);
        }
    }
}

#[inline]
fn sample_index_in_bounds(t: f64, offset: f64, sr: f64, len: isize) -> Option<isize> {
    let idx_f = ((t - offset) * sr).round();
    if !idx_f.is_finite() || idx_f < 0.0 || idx_f >= (len as f64) {
        None
    } else {
        Some(idx_f as isize)
    }
}

/// Shared core engine for both `compute_spectrogram_raster_matrix` and `compute_spectrogram_grid`.
///
/// Inactive cells (`!row_valid[y] || !col_active[x]`) retain [`INVALID_CELL_SENTINEL`] (`-1.0_f32`),
/// while active cells (`row_valid[y] && col_active[x]`) are populated in `[0.0, 1.0]`.
#[allow(clippy::too_many_arguments)]
fn compute_spectrogram_core(
    analysis: &AudioAnalysis,
    segs: &[LinearSeg],
    band_origin_x: f64,
    band_content_w: f64,
    max_freq: f64,
    px_w: usize,
    px_h: usize,
    dyn_range: f64,
) -> (Vec<f32>, Vec<bool>, Vec<bool>) {
    if px_w < 2
        || px_h < 2
        || !band_origin_x.is_finite()
        || !band_content_w.is_finite()
        || !max_freq.is_finite()
        || !dyn_range.is_finite()
        || band_content_w <= 0.0
        || max_freq <= 0.0
        || dyn_range <= 0.0
        || analysis.sample_rate == 0
        || !analysis.offset.is_finite()
        || !analysis.spec_max_db.is_finite()
        || analysis.fft_size < 4
        || !analysis.fft_size.is_power_of_two()
        || analysis.pre.is_empty()
    {
        return (Vec::new(), Vec::new(), Vec::new());
    }
    let Some(total_px) = px_w.checked_mul(px_h) else {
        return (Vec::new(), Vec::new(), Vec::new());
    };
    if total_px > MAX_SPECTROGRAM_PIXELS {
        return (Vec::new(), Vec::new(), Vec::new());
    }

    let mut matrix = vec![INVALID_CELL_SENTINEL; total_px];
    let mut col_active = vec![false; px_w];

    let sr = analysis.sample_rate as f64;
    let len = analysis.pre.len() as isize;
    let fft_size = analysis.fft_size;
    let half_win = analysis.half_win as isize;
    let nyq_freq = sr * 0.5;
    let bin_per_hz = (fft_size as f64) / sr;
    let nyq_bin = fft_size >> 1;

    let eff_max_freq = max_freq.min(nyq_freq);
    let max_active_bin = ((eff_max_freq * bin_per_hz).ceil() as usize + 1).min(nyq_bin);
    let max_raw_bin = (max_active_bin + 1).min(nyq_bin);

    let min_db = (analysis.spec_max_db - dyn_range) as f32;
    let inv_dyn_range = (1.0 / dyn_range) as f32;
    let gamma_lut = build_gamma_lut();
    let fft_plan = RealPairFftPlan::new(fft_size);
    let g_win_f32: Vec<f32> = analysis.g_win.iter().map(|&w| w as f32).collect();

    let denom_y = (px_h - 1).max(1) as f64;
    let mut row_valid = vec![false; px_h];
    let mut row_b0 = vec![0usize; px_h];
    let mut row_b1 = vec![0usize; px_h];
    let mut row_fb = vec![0.0_f32; px_h];
    for y in 0..px_h {
        let freq = (1.0 - (y as f64) / denom_y) * max_freq;
        if freq <= nyq_freq {
            row_valid[y] = true;
            let f_bin = freq * bin_per_hz;
            let b0 = (f_bin.floor().max(0.0) as usize).min(max_active_bin);
            let b1 = (b0 + 1).min(max_active_bin);
            row_b0[y] = b0;
            row_b1[y] = b1;
            row_fb[y] = (f_bin - (b0 as f64)).clamp(0.0, 1.0) as f32;
        }
    }

    let px_per_unit = (px_w as f64) / band_content_w;
    if !px_per_unit.is_finite() || px_per_unit <= 0.0 {
        return (matrix, col_active, row_valid);
    }

    let mut re = vec![0.0_f32; fft_size];
    let mut im = vec![0.0_f32; fft_size];
    let mut raw_p_a = vec![0.0_f32; max_raw_bin + 1];
    let mut raw_p_b = vec![0.0_f32; max_raw_bin + 1];
    let mut max_p = vec![0.0_f32; max_raw_bin + 1];
    let mut sum_p = vec![0.0_f32; max_raw_bin + 1];

    for seg in segs {
        if seg.collapsed
            || !seg.x0.is_finite()
            || !seg.x1.is_finite()
            || !seg.t0.is_finite()
            || !seg.t1.is_finite()
        {
            continue;
        }
        let dt = seg.t1 - seg.t0;
        let seg_w = seg.x1 - seg.x0;
        if !dt.is_finite() || !seg_w.is_finite() || dt <= 0.0 || seg_w <= 0.0 {
            continue;
        }

        let px_x0 = (seg.x0 - band_origin_x) * px_per_unit;
        let px_x1 = (seg.x1 - band_origin_x) * px_per_unit;
        if !px_x0.is_finite() || !px_x1.is_finite() || px_x1 <= 0.0 || px_x0 >= (px_w as f64) {
            continue;
        }
        let raw_span_px = px_x1 - px_x0;
        if !raw_span_px.is_finite() || raw_span_px <= 0.0 {
            continue;
        }

        let mut c_start = (px_x0 - 0.5).ceil().max(0.0) as isize;
        let mut c_end = (px_x1 - 0.5 + 1e-9).floor().min((px_w - 1) as f64) as isize;
        if c_start > c_end {
            let fallback = (px_x0.floor() as isize).clamp(0, (px_w - 1) as isize);
            if !col_active[fallback as usize] {
                c_start = fallback;
                c_end = fallback;
            } else {
                continue;
            }
        }
        let col_start = c_start as usize;
        let col_end = c_end as usize;
        let col_count = col_end - col_start + 1;
        let span_px = raw_span_px.max(1e-6);
        let col_dt = dt / span_px;
        if !col_dt.is_finite() {
            continue;
        }

        if col_dt < MAX_FINE_HOP_SEC && col_count >= 3 {
            // =================================================================
            // Regime 1: High-DPI / Zoomed Upsampling (`6x` PNG, `3x` strip, `2x` Loupe)
            // Paired real-STFT stream at physical hop (~1.4 ms) + separable 2D bilinear lerp.
            // =================================================================
            let f_first = (((col_start as f64 + 0.5) - px_x0) / span_px).clamp(0.0, 1.0);
            let f_last = (((col_end as f64 + 0.5) - px_x0) / span_px).clamp(0.0, 1.0);
            if !f_first.is_finite() || !f_last.is_finite() {
                continue;
            }
            let t_first = seg.t0 + f_first * dt;
            let t_last = (seg.t0 + f_last * dt).max(t_first);
            let sub_dt = t_last - t_first;
            if !sub_dt.is_finite() {
                continue;
            }

            let n_frames = if sub_dt <= 1e-9 {
                2usize
            } else {
                ((sub_dt / MAX_FINE_HOP_SEC).ceil() as usize + 1).max(2)
            };
            let frame_dt = if sub_dt <= 1e-9 {
                1.0
            } else {
                sub_dt / ((n_frames - 1) as f64)
            };

            let mut frame_centers: Vec<Option<isize>> = Vec::with_capacity(n_frames);
            for f in 0..n_frames {
                let t_f = if sub_dt <= 1e-9 {
                    t_first
                } else {
                    t_first + (f as f64) * frame_dt
                };
                frame_centers.push(sample_index_in_bounds(t_f, analysis.offset, sr, len));
            }

            let Some(bin_frame_len) = (max_active_bin + 1).checked_mul(n_frames) else {
                continue;
            };
            if bin_frame_len > MAX_SPECTROGRAM_PIXELS * 2 {
                continue;
            }
            let mut bin_frames = vec![0.0_f32; bin_frame_len];
            let mut valid_idx: Vec<(usize, isize)> = frame_centers
                .iter()
                .enumerate()
                .filter_map(|(f, &c_opt)| c_opt.map(|c| (f, c)))
                .collect();

            let mut vi = 0usize;
            while vi + 1 < valid_idx.len() {
                let (fa, ca) = valid_idx[vi];
                let (fb, cb) = valid_idx[vi + 1];
                eval_paired_stft_power(
                    &fft_plan,
                    &analysis.pre,
                    &g_win_f32,
                    half_win,
                    ca,
                    cb,
                    &mut re,
                    &mut im,
                    max_raw_bin,
                    &mut raw_p_a,
                    &mut raw_p_b,
                );
                store_normalized_bins(
                    &raw_p_a,
                    max_active_bin,
                    max_raw_bin,
                    min_db,
                    inv_dyn_range,
                    &gamma_lut,
                    &mut bin_frames,
                    n_frames,
                    fa,
                );
                store_normalized_bins(
                    &raw_p_b,
                    max_active_bin,
                    max_raw_bin,
                    min_db,
                    inv_dyn_range,
                    &gamma_lut,
                    &mut bin_frames,
                    n_frames,
                    fb,
                );
                vi += 2;
            }
            if vi < valid_idx.len() {
                let (fa, ca) = valid_idx.pop().unwrap();
                eval_single_stft_power(
                    &fft_plan,
                    &analysis.pre,
                    &g_win_f32,
                    half_win,
                    ca,
                    &mut re,
                    &mut im,
                    max_raw_bin,
                    &mut raw_p_a,
                );
                store_normalized_bins(
                    &raw_p_a,
                    max_active_bin,
                    max_raw_bin,
                    min_db,
                    inv_dyn_range,
                    &gamma_lut,
                    &mut bin_frames,
                    n_frames,
                    fa,
                );
            }

            let mut col_f0 = vec![0usize; col_count];
            let mut col_f1 = vec![0usize; col_count];
            let mut col_alpha = vec![0.0_f32; col_count];
            let mut col_valid = vec![false; col_count];

            for ci in 0..col_count {
                let x = col_start + ci;
                let frac_raw = ((x as f64 + 0.5) - px_x0) / span_px;
                if !frac_raw.is_finite() {
                    continue;
                }
                let frac = frac_raw.clamp(0.0, 1.0);
                let t_x = seg.t0 + frac * dt;
                if sample_index_in_bounds(t_x, analysis.offset, sr, len).is_none() {
                    continue;
                }
                let u = if sub_dt <= 1e-9 {
                    0.0
                } else {
                    let u_raw = (t_x - t_first) / frame_dt;
                    if !u_raw.is_finite() {
                        continue;
                    }
                    u_raw.clamp(0.0, (n_frames - 1) as f64)
                };
                col_valid[ci] = true;
                col_active[x] = true;
                let f0 = (u.floor() as usize).min(n_frames - 1);
                let f1 = (f0 + 1).min(n_frames - 1);
                col_f0[ci] = f0;
                col_f1[ci] = f1;
                col_alpha[ci] = (u - (f0 as f64)).clamp(0.0, 1.0) as f32;
            }

            let mut row_t = vec![0.0_f32; n_frames];
            for y in 0..px_h {
                if !row_valid[y] {
                    continue;
                }
                let b0 = row_b0[y];
                let b1 = row_b1[y];
                let fb = row_fb[y];
                let r0 = &bin_frames[b0 * n_frames..(b0 + 1) * n_frames];
                let r1 = &bin_frames[b1 * n_frames..(b1 + 1) * n_frames];
                for f in 0..n_frames {
                    row_t[f] = r0[f] + fb * (r1[f] - r0[f]);
                }

                let out_row = &mut matrix[y * px_w + col_start..y * px_w + col_start + col_count];
                for ci in 0..col_count {
                    if col_valid[ci] {
                        let v0 = row_t[col_f0[ci]];
                        let v1 = row_t[col_f1[ci]];
                        out_row[ci] = (v0 + col_alpha[ci] * (v1 - v0)).clamp(0.0, 1.0);
                    }
                }
            }
        } else {
            // =================================================================
            // Regime 2: 1x Stage / Narrow View / Compressed Segment / Contour Grid
            // Paired real-STFT evaluation across single-frame columns OR stratified
            // transient-preserving peak-mean sub-frames (`0.72 * max + 0.28 * mean`).
            // =================================================================
            let sub_n = if col_dt <= 0.0020 {
                1usize
            } else {
                ((col_dt / SUBFRAME_TARGET_SEC).ceil() as usize).clamp(2, MAX_SUBFRAMES_PER_COL)
            };

            let Some(bin_col_len) = (max_active_bin + 1).checked_mul(col_count) else {
                continue;
            };
            if bin_col_len > MAX_SPECTROGRAM_PIXELS * 2 {
                continue;
            }
            let mut bin_cols = vec![0.0_f32; bin_col_len];
            let mut col_valid = vec![false; col_count];

            if sub_n == 1 {
                let mut valid_cols = Vec::with_capacity(col_count);
                for ci in 0..col_count {
                    let x = col_start + ci;
                    let frac_raw = ((x as f64 + 0.5) - px_x0) / span_px;
                    if !frac_raw.is_finite() {
                        continue;
                    }
                    let frac = frac_raw.clamp(0.0, 1.0);
                    let t_x = seg.t0 + frac * dt;
                    if let Some(center) = sample_index_in_bounds(t_x, analysis.offset, sr, len) {
                        col_valid[ci] = true;
                        col_active[x] = true;
                        valid_cols.push((ci, center));
                    }
                }
                let mut vi = 0usize;
                while vi + 1 < valid_cols.len() {
                    let (ca, c_a) = valid_cols[vi];
                    let (cb, c_b) = valid_cols[vi + 1];
                    eval_paired_stft_power(
                        &fft_plan,
                        &analysis.pre,
                        &g_win_f32,
                        half_win,
                        c_a,
                        c_b,
                        &mut re,
                        &mut im,
                        max_raw_bin,
                        &mut raw_p_a,
                        &mut raw_p_b,
                    );
                    store_normalized_bins(
                        &raw_p_a,
                        max_active_bin,
                        max_raw_bin,
                        min_db,
                        inv_dyn_range,
                        &gamma_lut,
                        &mut bin_cols,
                        col_count,
                        ca,
                    );
                    store_normalized_bins(
                        &raw_p_b,
                        max_active_bin,
                        max_raw_bin,
                        min_db,
                        inv_dyn_range,
                        &gamma_lut,
                        &mut bin_cols,
                        col_count,
                        cb,
                    );
                    vi += 2;
                }
                if vi < valid_cols.len() {
                    let (ca, c_a) = valid_cols[vi];
                    eval_single_stft_power(
                        &fft_plan,
                        &analysis.pre,
                        &g_win_f32,
                        half_win,
                        c_a,
                        &mut re,
                        &mut im,
                        max_raw_bin,
                        &mut raw_p_a,
                    );
                    store_normalized_bins(
                        &raw_p_a,
                        max_active_bin,
                        max_raw_bin,
                        min_db,
                        inv_dyn_range,
                        &gamma_lut,
                        &mut bin_cols,
                        col_count,
                        ca,
                    );
                }
            } else {
                let mut centers_sub = Vec::with_capacity(sub_n);
                for ci in 0..col_count {
                    let x = col_start + ci;
                    let c_px0 = (x as f64).max(px_x0);
                    let c_px1 = ((x + 1) as f64).min(px_x1).max(c_px0);
                    let f0_raw = (c_px0 - px_x0) / span_px;
                    let f1_raw = (c_px1 - px_x0) / span_px;
                    if !f0_raw.is_finite() || !f1_raw.is_finite() {
                        continue;
                    }
                    let f0 = f0_raw.clamp(0.0, 1.0);
                    let f1 = f1_raw.clamp(0.0, 1.0);
                    let t_c0 = seg.t0 + f0 * dt;
                    let t_c1 = seg.t0 + f1 * dt;
                    let c_span_t = (t_c1 - t_c0).max(0.0);

                    centers_sub.clear();
                    for s in 0..sub_n {
                        let t_s = t_c0 + (((s as f64) + 0.5) / (sub_n as f64)) * c_span_t;
                        if let Some(center) = sample_index_in_bounds(t_s, analysis.offset, sr, len)
                        {
                            centers_sub.push(center);
                        }
                    }

                    if centers_sub.is_empty() {
                        continue;
                    }
                    col_valid[ci] = true;
                    col_active[x] = true;
                    max_p.fill(0.0);
                    sum_p.fill(0.0);

                    let mut si = 0usize;
                    while si + 1 < centers_sub.len() {
                        eval_paired_stft_power(
                            &fft_plan,
                            &analysis.pre,
                            &g_win_f32,
                            half_win,
                            centers_sub[si],
                            centers_sub[si + 1],
                            &mut re,
                            &mut im,
                            max_raw_bin,
                            &mut raw_p_a,
                            &mut raw_p_b,
                        );
                        for b in 0..=max_raw_bin {
                            let pa = raw_p_a[b];
                            let pb = raw_p_b[b];
                            let pm = if pa > pb { pa } else { pb };
                            if pm > max_p[b] {
                                max_p[b] = pm;
                            }
                            sum_p[b] += pa + pb;
                        }
                        si += 2;
                    }
                    if si < centers_sub.len() {
                        eval_single_stft_power(
                            &fft_plan,
                            &analysis.pre,
                            &g_win_f32,
                            half_win,
                            centers_sub[si],
                            &mut re,
                            &mut im,
                            max_raw_bin,
                            &mut raw_p_a,
                        );
                        for b in 0..=max_raw_bin {
                            let pa = raw_p_a[b];
                            if pa > max_p[b] {
                                max_p[b] = pa;
                            }
                            sum_p[b] += pa;
                        }
                    }

                    let inv_subs = 1.0 / (centers_sub.len() as f32);
                    for b in 0..=max_raw_bin {
                        raw_p_a[b] = 0.72 * max_p[b] + 0.28 * (sum_p[b] * inv_subs);
                    }

                    store_normalized_bins(
                        &raw_p_a,
                        max_active_bin,
                        max_raw_bin,
                        min_db,
                        inv_dyn_range,
                        &gamma_lut,
                        &mut bin_cols,
                        col_count,
                        ci,
                    );
                }
            }

            for y in 0..px_h {
                if !row_valid[y] {
                    continue;
                }
                let b0 = row_b0[y];
                let b1 = row_b1[y];
                let fb = row_fb[y];
                let r0 = &bin_cols[b0 * col_count..(b0 + 1) * col_count];
                let r1 = &bin_cols[b1 * col_count..(b1 + 1) * col_count];
                let out_row = &mut matrix[y * px_w + col_start..y * px_w + col_start + col_count];
                for ci in 0..col_count {
                    if col_valid[ci] {
                        out_row[ci] = (r0[ci] + fb * (r1[ci] - r0[ci])).clamp(0.0, 1.0);
                    }
                }
            }
        }
    }

    (matrix, col_active, row_valid)
}

/// Compute normalized STFT spectrogram grid (`[0.0, 1.0]`, row-major `rows * cols`) for a band's segments.
#[allow(clippy::too_many_arguments)]
pub fn compute_spectrogram_grid(
    analysis: &AudioAnalysis,
    segs: &[LinearSeg],
    band_origin_x: f64,
    band_content_w: f64,
    max_freq: f64,
    cols: usize,
    rows: usize,
    dyn_range: f64,
    smooth: bool,
) -> Vec<f32> {
    if cols < 2
        || rows < 2
        || !band_origin_x.is_finite()
        || !band_content_w.is_finite()
        || !max_freq.is_finite()
        || !dyn_range.is_finite()
        || band_content_w <= 0.0
        || max_freq <= 0.0
        || dyn_range <= 0.0
    {
        return Vec::new();
    }
    let Some(total) = cols.checked_mul(rows) else {
        return Vec::new();
    };
    if total > MAX_SPECTROGRAM_PIXELS {
        return Vec::new();
    }
    if analysis.pre.is_empty() {
        return vec![0.0_f32; total];
    }

    let (mut values, col_active, row_valid) = compute_spectrogram_core(
        analysis,
        segs,
        band_origin_x,
        band_content_w,
        max_freq,
        cols,
        rows,
        dyn_range,
    );
    if values.len() != total {
        return Vec::new();
    }

    for r in 0..rows {
        let row_off = r * cols;
        if !row_valid[r] {
            values[row_off..row_off + cols].fill(0.0);
            continue;
        }
        for c in 0..cols {
            let v = values[row_off + c];
            if !col_active[c] || !v.is_finite() || v < 0.0 {
                values[row_off + c] = 0.0;
            }
        }
    }

    if smooth {
        let mut tmp = vec![0.0_f32; total];
        for r in 0..rows {
            if !row_valid[r] {
                continue;
            }
            let row_off = r * cols;
            for c in 0..cols {
                if !col_active[c] {
                    continue;
                }
                let v_c = values[row_off + c];
                let v_l = if c > 0 && col_active[c - 1] {
                    values[row_off + c - 1]
                } else {
                    v_c
                };
                let v_r = if c + 1 < cols && col_active[c + 1] {
                    values[row_off + c + 1]
                } else {
                    v_c
                };
                tmp[row_off + c] = 0.18 * v_l + 0.64 * v_c + 0.18 * v_r;
            }
        }
        for r in 0..rows {
            let r_cur = r * cols;
            if !row_valid[r] {
                values[r_cur..r_cur + cols].fill(0.0);
                continue;
            }
            let r_up_idx = if r > 0 && row_valid[r - 1] { r - 1 } else { r };
            let r_dn_idx = if r + 1 < rows && row_valid[r + 1] { r + 1 } else { r };
            let r_up = r_up_idx * cols;
            let r_dn = r_dn_idx * cols;
            for c in 0..cols {
                if !col_active[c] {
                    values[r_cur + c] = 0.0;
                    continue;
                }
                values[r_cur + c] =
                    0.20 * tmp[r_up + c] + 0.60 * tmp[r_cur + c] + 0.20 * tmp[r_dn + c];
            }
        }
    }

    values
}

fn interpolate_rgb_stops(stops: &[[u8; 3]], t: f64) -> [u8; 4] {
    if stops.is_empty() {
        return [255, 255, 255, 255];
    }
    if stops.len() == 1 {
        let c = stops[0];
        return [c[0], c[1], c[2], 255];
    }
    let clamped = if t.is_finite() { t.clamp(0.0, 1.0) } else { 0.0 };
    let scaled = clamped * ((stops.len() - 1) as f64);
    let idx = (scaled.floor() as usize).min(stops.len() - 2);
    let frac = (scaled - idx as f64).clamp(0.0, 1.0);
    let c0 = stops[idx];
    let c1 = stops[idx + 1];
    let lerp = |a: u8, b: u8| -> u8 {
        ((a as f64) + ((b as f64) - (a as f64)) * frac)
            .round()
            .clamp(0.0, 255.0) as u8
    };
    [
        lerp(c0[0], c1[0]),
        lerp(c0[1], c1[1]),
        lerp(c0[2], c1[2]),
        255,
    ]
}

/// Build a 256-entry RGBA lookup table for decoupled palette mapping.
///
/// Supported palette keys (case-insensitive):
/// - `"bw"`: pure high-contrast achromatic print grayscale (`#FFFFFF` -> `#000000`)
/// - `"grayscale"` / `"gray"`: soft achromatic grayscale (`#FFFFFF` -> `#101010`)
/// - `"warm"` (default fallback): warm archival charcoal grayscale (`#FFFFFF` -> `#141413`)
/// - `"cool"` / `"ice"`: paper-backed ice-blue to deep navy
/// - `"viridis"`: perceptually uniform Viridis colormap
/// - `"inferno"`: perceptually uniform Inferno colormap
/// - `"magma"`: perceptually uniform Magma colormap
pub fn build_palette_lut(palette_key: &str) -> [[u8; 4]; 256] {
    const COOL_STOPS: &[[u8; 3]] = &[
        [235, 245, 252],
        [115, 178, 220],
        [38, 108, 178],
        [10, 32, 72],
    ];
    const VIRIDIS_STOPS: &[[u8; 3]] = &[
        [68, 1, 84],
        [59, 82, 139],
        [33, 145, 140],
        [94, 201, 98],
        [253, 231, 37],
    ];
    const INFERNO_STOPS: &[[u8; 3]] = &[
        [0, 0, 4],
        [87, 16, 110],
        [188, 55, 84],
        [249, 142, 9],
        [252, 255, 164],
    ];
    const MAGMA_STOPS: &[[u8; 3]] = &[
        [0, 0, 4],
        [81, 18, 124],
        [183, 55, 121],
        [251, 136, 97],
        [252, 253, 191],
    ];

    let key = palette_key.trim().to_ascii_lowercase();
    let mut lut = [[255u8; 4]; 256];
    match key.as_str() {
        "bw" => {
            for (i, slot) in lut.iter_mut().enumerate() {
                if i == 0 {
                    *slot = [255, 255, 255, 255];
                } else {
                    let n = i as f64 / 255.0;
                    let g = (255.0 - n * 255.0).round() as u8;
                    *slot = [g, g, g, 255];
                }
            }
        }
        "grayscale" | "gray" => {
            for (i, slot) in lut.iter_mut().enumerate() {
                if i == 0 {
                    *slot = [255, 255, 255, 255];
                } else {
                    let n = i as f64 / 255.0;
                    let g = (248.0 - n * 232.0).round() as u8;
                    *slot = [g, g, g, 255];
                }
            }
        }
        "cool" | "ice" => {
            for (i, slot) in lut.iter_mut().enumerate() {
                if i == 0 {
                    *slot = [255, 255, 255, 255];
                } else {
                    *slot = interpolate_rgb_stops(COOL_STOPS, i as f64 / 255.0);
                }
            }
        }
        "viridis" => {
            for (i, slot) in lut.iter_mut().enumerate() {
                *slot = interpolate_rgb_stops(VIRIDIS_STOPS, i as f64 / 255.0);
            }
        }
        "inferno" => {
            for (i, slot) in lut.iter_mut().enumerate() {
                *slot = interpolate_rgb_stops(INFERNO_STOPS, i as f64 / 255.0);
            }
        }
        "magma" => {
            for (i, slot) in lut.iter_mut().enumerate() {
                *slot = interpolate_rgb_stops(MAGMA_STOPS, i as f64 / 255.0);
            }
        }
        _ => {
            // Default "warm": archival charcoal grayscale (#FFFFFF -> #141413)
            for (i, slot) in lut.iter_mut().enumerate() {
                if i == 0 {
                    *slot = [255, 255, 255, 255];
                } else {
                    let n = i as f64 / 255.0;
                    *slot = [
                        (255.0 - n * 235.0).round() as u8,
                        (255.0 - n * 235.0).round() as u8,
                        (255.0 - n * 236.0).round() as u8,
                        255,
                    ];
                }
            }
        }
    }
    lut
}

/// Compute palette-independent normalized STFT raster matrix (row-major `px_h * px_w`).
/// Active cells lie in `[0.0, 1.0]`, while inactive cells (above-Nyquist rows, collapsed gaps,
/// or out-of-range columns) carry `-1.0_f32` so [`colorize_spectrogram_rgba`] renders them as
/// paper white `[255, 255, 255, 255]` across all palettes.
/// Returns `(px_w, px_h, normalized_values)`.
#[allow(clippy::too_many_arguments)]
pub fn compute_spectrogram_raster_matrix(
    analysis: &AudioAnalysis,
    segs: &[LinearSeg],
    band_origin_x: f64,
    band_content_w: f64,
    spec_h: f64,
    max_freq: f64,
    scale: f64,
    dyn_range: f64,
) -> (u32, u32, Vec<f32>) {
    if !band_origin_x.is_finite()
        || !band_content_w.is_finite()
        || !spec_h.is_finite()
        || !max_freq.is_finite()
        || !scale.is_finite()
        || !dyn_range.is_finite()
        || band_content_w < 2.0
        || spec_h < 4.0
        || max_freq <= 0.0
        || scale <= 0.0
        || dyn_range <= 0.0
        || analysis.pre.is_empty()
    {
        return (0, 0, Vec::new());
    }
    let eff_scale = scale.clamp(0.5, 6.0);
    let px_w_f = (band_content_w * eff_scale).round().max(2.0);
    let px_h_f = (spec_h * eff_scale).round().max(4.0);
    if !px_w_f.is_finite()
        || !px_h_f.is_finite()
        || px_w_f > (u32::MAX as f64)
        || px_h_f > (u32::MAX as f64)
    {
        return (0, 0, Vec::new());
    }
    let px_w = px_w_f as usize;
    let px_h = px_h_f as usize;
    let Some(total_px) = px_w.checked_mul(px_h) else {
        return (0, 0, Vec::new());
    };
    if total_px > MAX_SPECTROGRAM_PIXELS {
        return (0, 0, Vec::new());
    }

    let (matrix, _, _) = compute_spectrogram_core(
        analysis,
        segs,
        band_origin_x,
        band_content_w,
        max_freq,
        px_w,
        px_h,
        dyn_range,
    );
    if matrix.len() != total_px {
        return (0, 0, Vec::new());
    }

    (px_w as u32, px_h as u32, matrix)
}

/// Map a normalized `[0.0, 1.0]` spectrogram matrix to RGBA bytes via a decoupled palette LUT.
/// Negative sentinel cells (`< 0.0`, e.g. above-Nyquist rows and collapsed gaps) and non-finite
/// values always render as paper white `[255, 255, 255, 255]`, while active `0.0` floor cells
/// map cleanly to `lut[0]`.
pub fn colorize_spectrogram_rgba(
    width: u32,
    height: u32,
    matrix: &[f32],
    palette_key: &str,
) -> Vec<u8> {
    let Some(total) = (width as usize).checked_mul(height as usize) else {
        return Vec::new();
    };
    if total == 0 || total > MAX_SPECTROGRAM_PIXELS || matrix.len() < total {
        return Vec::new();
    }
    let Some(byte_len) = total.checked_mul(4) else {
        return Vec::new();
    };
    let lut = build_palette_lut(palette_key);
    let mut rgba = vec![0u8; byte_len];
    for (px_dst, &val) in rgba.chunks_exact_mut(4).zip(matrix[..total].iter()) {
        if !val.is_finite() || val < 0.0 {
            px_dst.copy_from_slice(&[255, 255, 255, 255]);
        } else {
            let lut_idx = ((val.min(1.0) * 255.0 + 0.5) as usize).min(255);
            px_dst.copy_from_slice(&lut[lut_idx]);
        }
    }
    rgba
}

/// High-resolution RGBA spectrogram rasterizer (`1x`–`6x`) for all supported palettes.
/// Returns `(px_w, px_h, rgba_bytes)`.
#[allow(clippy::too_many_arguments)]
pub fn render_spectrogram_rgba(
    analysis: &AudioAnalysis,
    segs: &[LinearSeg],
    band_origin_x: f64,
    band_content_w: f64,
    spec_h: f64,
    max_freq: f64,
    scale: f64,
    dyn_range: f64,
    palette_key: &str,
) -> (u32, u32, Vec<u8>) {
    let (w, h, matrix) = compute_spectrogram_raster_matrix(
        analysis,
        segs,
        band_origin_x,
        band_content_w,
        spec_h,
        max_freq,
        scale,
        dyn_range,
    );
    if w == 0 || h == 0 {
        return (0, 0, Vec::new());
    }
    let rgba = colorize_spectrogram_rgba(w, h, &matrix, palette_key);
    (w, h, rgba)
}
