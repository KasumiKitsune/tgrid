use crate::analysis::AudioAnalysis;
use std::sync::OnceLock;
use tg_core::fft_pow2::{plan_real_fft_f32, Pow2RealFftF32, RealFftScratchF32};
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

fn gamma_lut() -> &'static [f32; GAMMA_LUT_LEN] {
    static LUT: OnceLock<[f32; GAMMA_LUT_LEN]> = OnceLock::new();
    LUT.get_or_init(|| {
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
    })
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

/// Evaluate ONE real STFT frame into `out[0..=max_raw_bin]` using compact SIMD `Pow2RealFftF32`.
#[inline]
#[allow(clippy::too_many_arguments)]
fn eval_stft_power(
    r2c: &Pow2RealFftF32,
    pre: &[f32],
    g_win: &[f32],
    half_win: isize,
    center: isize,
    time_buf: &mut [f32],
    scratch: &mut RealFftScratchF32,
    max_raw_bin: usize,
    out: &mut [f32],
) {
    load_windowed_frame(pre, g_win, half_win, center, time_buf);
    r2c.forward_power(time_buf, max_raw_bin, out, scratch);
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
    let gamma_lut = gamma_lut();
    let r2c = plan_real_fft_f32(fft_size);
    let g_win_f32: &[f32] = &analysis.g_win_f32;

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

    let mut time_buf = vec![0.0_f32; fft_size];
    let mut scratch = r2c.make_scratch();
    let mut raw_p = vec![0.0_f32; max_raw_bin + 1];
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
            for (f, &c_opt) in frame_centers.iter().enumerate() {
                let Some(center) = c_opt else {
                    continue;
                };
                eval_stft_power(
                    r2c.as_ref(),
                    &analysis.pre,
                    g_win_f32,
                    half_win,
                    center,
                    &mut time_buf,
                    &mut scratch,
                    max_raw_bin,
                    &mut raw_p,
                );
                store_normalized_bins(
                    &raw_p,
                    max_active_bin,
                    max_raw_bin,
                    min_db,
                    inv_dyn_range,
                    gamma_lut,
                    &mut bin_frames,
                    n_frames,
                    f,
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
                        eval_stft_power(
                            r2c.as_ref(),
                            &analysis.pre,
                            g_win_f32,
                            half_win,
                            center,
                            &mut time_buf,
                            &mut scratch,
                            max_raw_bin,
                            &mut raw_p,
                        );
                        store_normalized_bins(
                            &raw_p,
                            max_active_bin,
                            max_raw_bin,
                            min_db,
                            inv_dyn_range,
                            gamma_lut,
                            &mut bin_cols,
                            col_count,
                            ci,
                        );
                    }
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

                    for &center in &centers_sub {
                        eval_stft_power(
                            r2c.as_ref(),
                            &analysis.pre,
                            g_win_f32,
                            half_win,
                            center,
                            &mut time_buf,
                            &mut scratch,
                            max_raw_bin,
                            &mut raw_p,
                        );
                        for b in 0..=max_raw_bin {
                            let pa = raw_p[b];
                            if pa > max_p[b] {
                                max_p[b] = pa;
                            }
                            sum_p[b] += pa;
                        }
                    }

                    let inv_subs = 1.0 / (centers_sub.len() as f32);
                    for b in 0..=max_raw_bin {
                        raw_p[b] = 0.72 * max_p[b] + 0.28 * (sum_p[b] * inv_subs);
                    }

                    store_normalized_bins(
                        &raw_p,
                        max_active_bin,
                        max_raw_bin,
                        min_db,
                        inv_dyn_range,
                        gamma_lut,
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

fn compute_palette_lut_uncached(key: &str) -> [[u8; 4]; 256] {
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

    let mut lut = [[255u8; 4]; 256];
    match key {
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

fn cached_palette_lut(palette_key: &str) -> &'static [[u8; 4]; 256] {
    static BW: OnceLock<[[u8; 4]; 256]> = OnceLock::new();
    static GRAY: OnceLock<[[u8; 4]; 256]> = OnceLock::new();
    static COOL: OnceLock<[[u8; 4]; 256]> = OnceLock::new();
    static VIRIDIS: OnceLock<[[u8; 4]; 256]> = OnceLock::new();
    static INFERNO: OnceLock<[[u8; 4]; 256]> = OnceLock::new();
    static MAGMA: OnceLock<[[u8; 4]; 256]> = OnceLock::new();
    static WARM: OnceLock<[[u8; 4]; 256]> = OnceLock::new();

    let trimmed = palette_key.trim();
    if trimmed.eq_ignore_ascii_case("bw") {
        BW.get_or_init(|| compute_palette_lut_uncached("bw"))
    } else if trimmed.eq_ignore_ascii_case("grayscale") || trimmed.eq_ignore_ascii_case("gray") {
        GRAY.get_or_init(|| compute_palette_lut_uncached("grayscale"))
    } else if trimmed.eq_ignore_ascii_case("cool") || trimmed.eq_ignore_ascii_case("ice") {
        COOL.get_or_init(|| compute_palette_lut_uncached("cool"))
    } else if trimmed.eq_ignore_ascii_case("viridis") {
        VIRIDIS.get_or_init(|| compute_palette_lut_uncached("viridis"))
    } else if trimmed.eq_ignore_ascii_case("inferno") {
        INFERNO.get_or_init(|| compute_palette_lut_uncached("inferno"))
    } else if trimmed.eq_ignore_ascii_case("magma") {
        MAGMA.get_or_init(|| compute_palette_lut_uncached("magma"))
    } else {
        WARM.get_or_init(|| compute_palette_lut_uncached("warm"))
    }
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
    *cached_palette_lut(palette_key)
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

fn write_colorized_rgba(dst: &mut [u8], matrix: &[f32], lut: &[[u8; 4]; 256]) {
    for (px_dst, &val) in dst.chunks_exact_mut(4).zip(matrix.iter()) {
        if !val.is_finite() || val < 0.0 {
            px_dst.copy_from_slice(&[255, 255, 255, 255]);
        } else {
            let lut_idx = ((val.min(1.0) * 255.0 + 0.5) as usize).min(255);
            px_dst.copy_from_slice(&lut[lut_idx]);
        }
    }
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
    let lut = cached_palette_lut(palette_key);
    let mut rgba = vec![0u8; byte_len];
    write_colorized_rgba(&mut rgba, &matrix[..total], lut);
    rgba
}

/// Map a normalized `[0.0, 1.0]` spectrogram matrix directly into a single packed binary buffer:
/// `[u32 BE width][u32 BE height][RGBA pixels...]` without an intermediate `Vec<u8>` copy.
pub fn colorize_spectrogram_rgba_packed(
    width: u32,
    height: u32,
    matrix: &[f32],
    palette_key: &str,
) -> Vec<u8> {
    let Some(total) = (width as usize).checked_mul(height as usize) else {
        return vec![0u8; 8];
    };
    if total == 0 || total > MAX_SPECTROGRAM_PIXELS || matrix.len() < total {
        return vec![0u8; 8];
    }
    let Some(byte_len) = total.checked_mul(4).and_then(|b| b.checked_add(8)) else {
        return vec![0u8; 8];
    };
    let lut = cached_palette_lut(palette_key);
    let mut out = vec![0u8; byte_len];
    out[0..4].copy_from_slice(&width.to_be_bytes());
    out[4..8].copy_from_slice(&height.to_be_bytes());
    write_colorized_rgba(&mut out[8..], &matrix[..total], lut);
    out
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
