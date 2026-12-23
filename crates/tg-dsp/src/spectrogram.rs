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

#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
const MAX_PARALLEL_WORKERS: usize = 8;
#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
const MIN_PARALLEL_STFT_WORK: usize = 64;
#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
const STFT_WORK_PER_WORKER: usize = 32;
#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
const MIN_PARALLEL_ROW_INTERP_WORK: usize = 65_536;
#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
const ROW_INTERP_WORK_PER_WORKER: usize = 32_768;
#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
const MIN_PARALLEL_ROW_INTERP_ROWS: usize = 32;
#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
const MIN_PARALLEL_RGBA_PIXELS: usize = 65_536;
#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
const RGBA_PIXELS_PER_WORKER: usize = 32_768;

#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
#[inline]
fn parallel_worker_count(total_work: usize, min_work: usize, work_per_worker: usize) -> usize {
    if total_work < min_work {
        return 1;
    }
    let avail = std::thread::available_parallelism()
        .map_or(1, |n| n.get())
        .min(MAX_PARALLEL_WORKERS);
    avail.min((total_work / work_per_worker.max(1)).max(1))
}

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

/// Load a windowed time-domain frame into `dst[0..g_win.len()]`.
///
/// Caller must pass a `dst` buffer whose zero-padding tail `dst[g_win.len()..]` is already zeroed
/// (it stays zero across frames because `Pow2RealFftF32::forward_power` only reads `dst`).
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
            } else {
                dst[k] = 0.0;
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

#[derive(Clone, Copy)]
struct StftSpecParams<'a> {
    r2c: &'a Pow2RealFftF32,
    pre: &'a [f32],
    g_win: &'a [f32],
    half_win: isize,
    max_active_bin: usize,
    max_raw_bin: usize,
    min_db: f32,
    inv_dyn_range: f32,
    gamma_lut: &'a [f32; GAMMA_LUT_LEN],
}

#[derive(Clone, Copy)]
struct Regime2ColParams {
    col_start: usize,
    px_x0: f64,
    px_x1: f64,
    span_px: f64,
    t0: f64,
    dt: f64,
    offset: f64,
    sr: f64,
    len: isize,
}

#[allow(clippy::too_many_arguments)]
fn compute_regime1_stft_range(
    params: &StftSpecParams<'_>,
    frame_centers: &[Option<isize>],
    f_start: usize,
    f_end: usize,
    time_buf: &mut [f32],
    scratch: &mut RealFftScratchF32,
    raw_p: &mut [f32],
    bin_frames: &mut [f32],
    stride: usize,
    slot_base: usize,
) {
    for (offset_f, &c_opt) in frame_centers[f_start..f_end].iter().enumerate() {
        let Some(center) = c_opt else {
            continue;
        };
        eval_stft_power(
            params.r2c,
            params.pre,
            params.g_win,
            params.half_win,
            center,
            time_buf,
            scratch,
            params.max_raw_bin,
            raw_p,
        );
        store_normalized_bins(
            raw_p,
            params.max_active_bin,
            params.max_raw_bin,
            params.min_db,
            params.inv_dyn_range,
            params.gamma_lut,
            bin_frames,
            stride,
            slot_base + offset_f,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn compute_regime2_single_range(
    params: &StftSpecParams<'_>,
    col_params: &Regime2ColParams,
    c_start_rel: usize,
    c_end_rel: usize,
    time_buf: &mut [f32],
    scratch: &mut RealFftScratchF32,
    raw_p: &mut [f32],
    col_valid: &mut [bool],
    bin_cols: &mut [f32],
    stride: usize,
    slot_base: usize,
) {
    for ci in c_start_rel..c_end_rel {
        let local_ci = ci - c_start_rel;
        let x = col_params.col_start + ci;
        let frac_raw = ((x as f64 + 0.5) - col_params.px_x0) / col_params.span_px;
        if !frac_raw.is_finite() {
            continue;
        }
        let frac = frac_raw.clamp(0.0, 1.0);
        let t_x = col_params.t0 + frac * col_params.dt;
        if let Some(center) =
            sample_index_in_bounds(t_x, col_params.offset, col_params.sr, col_params.len)
        {
            col_valid[local_ci] = true;
            eval_stft_power(
                params.r2c,
                params.pre,
                params.g_win,
                params.half_win,
                center,
                time_buf,
                scratch,
                params.max_raw_bin,
                raw_p,
            );
            store_normalized_bins(
                raw_p,
                params.max_active_bin,
                params.max_raw_bin,
                params.min_db,
                params.inv_dyn_range,
                params.gamma_lut,
                bin_cols,
                stride,
                slot_base + local_ci,
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn compute_regime2_subframe_range(
    params: &StftSpecParams<'_>,
    col_params: &Regime2ColParams,
    sub_n: usize,
    c_start_rel: usize,
    c_end_rel: usize,
    time_buf: &mut [f32],
    scratch: &mut RealFftScratchF32,
    raw_p: &mut [f32],
    max_p: &mut [f32],
    sum_p: &mut [f32],
    centers_sub: &mut Vec<isize>,
    col_valid: &mut [bool],
    bin_cols: &mut [f32],
    stride: usize,
    slot_base: usize,
) {
    for ci in c_start_rel..c_end_rel {
        let local_ci = ci - c_start_rel;
        let x = col_params.col_start + ci;
        let c_px0 = (x as f64).max(col_params.px_x0);
        let c_px1 = ((x + 1) as f64).min(col_params.px_x1).max(c_px0);
        let f0_raw = (c_px0 - col_params.px_x0) / col_params.span_px;
        let f1_raw = (c_px1 - col_params.px_x0) / col_params.span_px;
        if !f0_raw.is_finite() || !f1_raw.is_finite() {
            continue;
        }
        let f0 = f0_raw.clamp(0.0, 1.0);
        let f1 = f1_raw.clamp(0.0, 1.0);
        let t_c0 = col_params.t0 + f0 * col_params.dt;
        let t_c1 = col_params.t0 + f1 * col_params.dt;
        let c_span_t = (t_c1 - t_c0).max(0.0);

        centers_sub.clear();
        for s in 0..sub_n {
            let t_s = t_c0 + (((s as f64) + 0.5) / (sub_n as f64)) * c_span_t;
            if let Some(center) =
                sample_index_in_bounds(t_s, col_params.offset, col_params.sr, col_params.len)
            {
                centers_sub.push(center);
            }
        }

        if centers_sub.is_empty() {
            continue;
        }
        col_valid[local_ci] = true;
        max_p.fill(0.0);
        sum_p.fill(0.0);

        for &center in centers_sub.iter() {
            eval_stft_power(
                params.r2c,
                params.pre,
                params.g_win,
                params.half_win,
                center,
                time_buf,
                scratch,
                params.max_raw_bin,
                raw_p,
            );
            for b in 0..=params.max_raw_bin {
                let pa = raw_p[b];
                if pa > max_p[b] {
                    max_p[b] = pa;
                }
                sum_p[b] += pa;
            }
        }

        let inv_subs = 1.0 / (centers_sub.len() as f32);
        for b in 0..=params.max_raw_bin {
            raw_p[b] = 0.72 * max_p[b] + 0.28 * (sum_p[b] * inv_subs);
        }

        store_normalized_bins(
            raw_p,
            params.max_active_bin,
            params.max_raw_bin,
            params.min_db,
            params.inv_dyn_range,
            params.gamma_lut,
            bin_cols,
            stride,
            slot_base + local_ci,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn interp_regime1_rows(
    matrix_chunk: &mut [f32],
    y_start: usize,
    px_w: usize,
    col_start: usize,
    col_count: usize,
    n_frames: usize,
    row_valid: &[bool],
    row_b0: &[usize],
    row_b1: &[usize],
    row_fb: &[f32],
    bin_frames: &[f32],
    col_valid: &[bool],
    col_f0: &[usize],
    col_f1: &[usize],
    col_alpha: &[f32],
    row_t: &mut [f32],
) {
    let rows_here = matrix_chunk.len() / px_w;
    for local_y in 0..rows_here {
        let y = y_start + local_y;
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

        let out_row = &mut matrix_chunk[local_y * px_w + col_start..local_y * px_w + col_start + col_count];
        for ci in 0..col_count {
            if col_valid[ci] {
                let v0 = row_t[col_f0[ci]];
                let v1 = row_t[col_f1[ci]];
                out_row[ci] = (v0 + col_alpha[ci] * (v1 - v0)).clamp(0.0, 1.0);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn interp_regime2_rows(
    matrix_chunk: &mut [f32],
    y_start: usize,
    px_w: usize,
    col_start: usize,
    col_count: usize,
    row_valid: &[bool],
    row_b0: &[usize],
    row_b1: &[usize],
    row_fb: &[f32],
    bin_cols: &[f32],
    col_valid: &[bool],
) {
    let rows_here = matrix_chunk.len() / px_w;
    for local_y in 0..rows_here {
        let y = y_start + local_y;
        if !row_valid[y] {
            continue;
        }
        let b0 = row_b0[y];
        let b1 = row_b1[y];
        let fb = row_fb[y];
        let r0 = &bin_cols[b0 * col_count..(b0 + 1) * col_count];
        let r1 = &bin_cols[b1 * col_count..(b1 + 1) * col_count];
        let out_row = &mut matrix_chunk[local_y * px_w + col_start..local_y * px_w + col_start + col_count];
        for ci in 0..col_count {
            if col_valid[ci] {
                out_row[ci] = (r0[ci] + fb * (r1[ci] - r0[ci])).clamp(0.0, 1.0);
            }
        }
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
    #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
    {
        compute_spectrogram_core_inner::<true>(
            analysis,
            segs,
            band_origin_x,
            band_content_w,
            max_freq,
            px_w,
            px_h,
            dyn_range,
        )
    }
    #[cfg(not(all(feature = "parallel", not(target_arch = "wasm32"))))]
    {
        compute_spectrogram_core_inner::<false>(
            analysis,
            segs,
            band_origin_x,
            band_content_w,
            max_freq,
            px_w,
            px_h,
            dyn_range,
        )
    }
}

#[allow(clippy::too_many_arguments)]
fn compute_spectrogram_core_inner<const ALLOW_PARALLEL: bool>(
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

    let stft_params = StftSpecParams {
        r2c: r2c.as_ref(),
        pre: &analysis.pre,
        g_win: g_win_f32,
        half_win,
        max_active_bin,
        max_raw_bin,
        min_db,
        inv_dyn_range,
        gamma_lut,
    };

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
            #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
            {
                let num_workers = if ALLOW_PARALLEL {
                    parallel_worker_count(n_frames, MIN_PARALLEL_STFT_WORK, STFT_WORK_PER_WORKER)
                } else {
                    1
                };
                if num_workers > 1 {
                    let chunk_frames = n_frames.div_ceil(num_workers);
                    let mut ranges: Vec<(usize, usize)> = Vec::with_capacity(num_workers);
                    let mut f_cursor = 0usize;
                    while f_cursor < n_frames {
                        let f_end = (f_cursor + chunk_frames).min(n_frames);
                        ranges.push((f_cursor, f_end));
                        f_cursor = f_end;
                    }
                    if ranges.len() > 1 {
                        let (first_start, first_end) = ranges[0];
                        let params_ref = &stft_params;
                        let frame_centers_ref = &frame_centers;
                        let worker_chunks: Vec<Result<Vec<f32>, _>> = std::thread::scope(|s| {
                            let handles: Vec<_> = ranges[1..]
                                .iter()
                                .map(|&(fs, fe)| {
                                    s.spawn(move || {
                                        let chunk_n = fe - fs;
                                        let mut local_time = vec![0.0_f32; fft_size];
                                        let mut local_scratch = params_ref.r2c.make_scratch();
                                        let mut local_raw =
                                            vec![0.0_f32; params_ref.max_raw_bin + 1];
                                        let mut local_bins =
                                            vec![0.0_f32; (params_ref.max_active_bin + 1) * chunk_n];
                                        compute_regime1_stft_range(
                                            params_ref,
                                            frame_centers_ref,
                                            fs,
                                            fe,
                                            &mut local_time,
                                            &mut local_scratch,
                                            &mut local_raw,
                                            &mut local_bins,
                                            chunk_n,
                                            0,
                                        );
                                        local_bins
                                    })
                                })
                                .collect();
                            compute_regime1_stft_range(
                                params_ref,
                                frame_centers_ref,
                                first_start,
                                first_end,
                                &mut time_buf,
                                &mut scratch,
                                &mut raw_p,
                                &mut bin_frames,
                                n_frames,
                                first_start,
                            );
                            handles.into_iter().map(|h| h.join()).collect()
                        });
                        for (res, &(fs, fe)) in worker_chunks.into_iter().zip(&ranges[1..]) {
                            match res {
                                Ok(local_bins) => {
                                    let chunk_n = fe - fs;
                                    for b in 0..=max_active_bin {
                                        let dst_off = b * n_frames + fs;
                                        let src_off = b * chunk_n;
                                        bin_frames[dst_off..dst_off + chunk_n].copy_from_slice(
                                            &local_bins[src_off..src_off + chunk_n],
                                        );
                                    }
                                }
                                Err(_) => {
                                    compute_regime1_stft_range(
                                        &stft_params,
                                        &frame_centers,
                                        fs,
                                        fe,
                                        &mut time_buf,
                                        &mut scratch,
                                        &mut raw_p,
                                        &mut bin_frames,
                                        n_frames,
                                        fs,
                                    );
                                }
                            }
                        }
                    } else {
                        compute_regime1_stft_range(
                            &stft_params,
                            &frame_centers,
                            0,
                            n_frames,
                            &mut time_buf,
                            &mut scratch,
                            &mut raw_p,
                            &mut bin_frames,
                            n_frames,
                            0,
                        );
                    }
                } else {
                    compute_regime1_stft_range(
                        &stft_params,
                        &frame_centers,
                        0,
                        n_frames,
                        &mut time_buf,
                        &mut scratch,
                        &mut raw_p,
                        &mut bin_frames,
                        n_frames,
                        0,
                    );
                }
            }
            #[cfg(not(all(feature = "parallel", not(target_arch = "wasm32"))))]
            compute_regime1_stft_range(
                &stft_params,
                &frame_centers,
                0,
                n_frames,
                &mut time_buf,
                &mut scratch,
                &mut raw_p,
                &mut bin_frames,
                n_frames,
                0,
            );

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

            #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
            {
                let row_work = px_h.saturating_mul(n_frames.saturating_add(col_count));
                let num_workers = if ALLOW_PARALLEL && px_h >= MIN_PARALLEL_ROW_INTERP_ROWS {
                    parallel_worker_count(
                        row_work,
                        MIN_PARALLEL_ROW_INTERP_WORK,
                        ROW_INTERP_WORK_PER_WORKER,
                    )
                    .min((px_h / 16).max(1))
                } else {
                    1
                };
                if num_workers > 1 {
                    let chunk_rows = px_h.div_ceil(num_workers);
                    let first_rows_n = chunk_rows.min(px_h);
                    let row_valid_ref = &row_valid;
                    let row_b0_ref = &row_b0;
                    let row_b1_ref = &row_b1;
                    let row_fb_ref = &row_fb;
                    let bin_frames_ref = &bin_frames;
                    let col_valid_ref = &col_valid;
                    let col_f0_ref = &col_f0;
                    let col_f1_ref = &col_f1;
                    let col_alpha_ref = &col_alpha;
                    let mut failed_ranges: Vec<(usize, usize)> = Vec::new();
                    std::thread::scope(|s| {
                        let (first_chunk, mut rest) = matrix.split_at_mut(first_rows_n * px_w);
                        let mut handles = Vec::with_capacity(num_workers - 1);
                        let mut y_cursor = first_rows_n;
                        while y_cursor < px_h {
                            let rows_here = chunk_rows.min(px_h - y_cursor);
                            let (chunk, next_rest) = rest.split_at_mut(rows_here * px_w);
                            rest = next_rest;
                            let y0 = y_cursor;
                            let y1 = y0 + rows_here;
                            y_cursor = y1;
                            handles.push((
                                y0,
                                y1,
                                s.spawn(move || {
                                    let mut local_row_t = vec![0.0_f32; n_frames];
                                    interp_regime1_rows(
                                        chunk,
                                        y0,
                                        px_w,
                                        col_start,
                                        col_count,
                                        n_frames,
                                        row_valid_ref,
                                        row_b0_ref,
                                        row_b1_ref,
                                        row_fb_ref,
                                        bin_frames_ref,
                                        col_valid_ref,
                                        col_f0_ref,
                                        col_f1_ref,
                                        col_alpha_ref,
                                        &mut local_row_t,
                                    );
                                }),
                            ));
                        }
                        let mut row_t = vec![0.0_f32; n_frames];
                        interp_regime1_rows(
                            first_chunk,
                            0,
                            px_w,
                            col_start,
                            col_count,
                            n_frames,
                            row_valid_ref,
                            row_b0_ref,
                            row_b1_ref,
                            row_fb_ref,
                            bin_frames_ref,
                            col_valid_ref,
                            col_f0_ref,
                            col_f1_ref,
                            col_alpha_ref,
                            &mut row_t,
                        );
                        for (y0, y1, handle) in handles {
                            if handle.join().is_err() {
                                failed_ranges.push((y0, y1));
                            }
                        }
                    });
                    if !failed_ranges.is_empty() {
                        let mut row_t = vec![0.0_f32; n_frames];
                        for (y0, y1) in failed_ranges {
                            interp_regime1_rows(
                                &mut matrix[y0 * px_w..y1 * px_w],
                                y0,
                                px_w,
                                col_start,
                                col_count,
                                n_frames,
                                &row_valid,
                                &row_b0,
                                &row_b1,
                                &row_fb,
                                &bin_frames,
                                &col_valid,
                                &col_f0,
                                &col_f1,
                                &col_alpha,
                                &mut row_t,
                            );
                        }
                    }
                } else {
                    let mut row_t = vec![0.0_f32; n_frames];
                    interp_regime1_rows(
                        &mut matrix,
                        0,
                        px_w,
                        col_start,
                        col_count,
                        n_frames,
                        &row_valid,
                        &row_b0,
                        &row_b1,
                        &row_fb,
                        &bin_frames,
                        &col_valid,
                        &col_f0,
                        &col_f1,
                        &col_alpha,
                        &mut row_t,
                    );
                }
            }
            #[cfg(not(all(feature = "parallel", not(target_arch = "wasm32"))))]
            {
                let mut row_t = vec![0.0_f32; n_frames];
                interp_regime1_rows(
                    &mut matrix,
                    0,
                    px_w,
                    col_start,
                    col_count,
                    n_frames,
                    &row_valid,
                    &row_b0,
                    &row_b1,
                    &row_fb,
                    &bin_frames,
                    &col_valid,
                    &col_f0,
                    &col_f1,
                    &col_alpha,
                    &mut row_t,
                );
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
            let col_params = Regime2ColParams {
                col_start,
                px_x0,
                px_x1,
                span_px,
                t0: seg.t0,
                dt,
                offset: analysis.offset,
                sr,
                len,
            };

            #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
            {
                let total_stft_work = col_count.saturating_mul(sub_n);
                let num_workers = if ALLOW_PARALLEL {
                    parallel_worker_count(
                        total_stft_work,
                        MIN_PARALLEL_STFT_WORK,
                        STFT_WORK_PER_WORKER,
                    )
                    .min(col_count.max(1))
                } else {
                    1
                };
                if num_workers > 1 {
                    let chunk_cols = col_count.div_ceil(num_workers);
                    let mut ranges: Vec<(usize, usize)> = Vec::with_capacity(num_workers);
                    let mut c_cursor = 0usize;
                    while c_cursor < col_count {
                        let c_end_rel = (c_cursor + chunk_cols).min(col_count);
                        ranges.push((c_cursor, c_end_rel));
                        c_cursor = c_end_rel;
                    }
                    if ranges.len() > 1 {
                        let (first_start, first_end) = ranges[0];
                        let params_ref = &stft_params;
                        let col_params_ref = &col_params;
                        let worker_chunks: Vec<Result<(Vec<bool>, Vec<f32>), _>> =
                            std::thread::scope(|s| {
                                let handles: Vec<_> = ranges[1..]
                                    .iter()
                                    .map(|&(cs, ce)| {
                                        s.spawn(move || {
                                            let chunk_n = ce - cs;
                                            let mut local_time = vec![0.0_f32; fft_size];
                                            let mut local_scratch = params_ref.r2c.make_scratch();
                                            let mut local_raw =
                                                vec![0.0_f32; params_ref.max_raw_bin + 1];
                                            let mut local_valid = vec![false; chunk_n];
                                            let mut local_bins = vec![
                                                0.0_f32;
                                                (params_ref.max_active_bin + 1) * chunk_n
                                            ];
                                            if sub_n == 1 {
                                                compute_regime2_single_range(
                                                    params_ref,
                                                    col_params_ref,
                                                    cs,
                                                    ce,
                                                    &mut local_time,
                                                    &mut local_scratch,
                                                    &mut local_raw,
                                                    &mut local_valid,
                                                    &mut local_bins,
                                                    chunk_n,
                                                    0,
                                                );
                                            } else {
                                                let mut local_max_p =
                                                    vec![0.0_f32; params_ref.max_raw_bin + 1];
                                                let mut local_sum_p =
                                                    vec![0.0_f32; params_ref.max_raw_bin + 1];
                                                let mut local_centers =
                                                    Vec::with_capacity(sub_n);
                                                compute_regime2_subframe_range(
                                                    params_ref,
                                                    col_params_ref,
                                                    sub_n,
                                                    cs,
                                                    ce,
                                                    &mut local_time,
                                                    &mut local_scratch,
                                                    &mut local_raw,
                                                    &mut local_max_p,
                                                    &mut local_sum_p,
                                                    &mut local_centers,
                                                    &mut local_valid,
                                                    &mut local_bins,
                                                    chunk_n,
                                                    0,
                                                );
                                            }
                                            (local_valid, local_bins)
                                        })
                                    })
                                    .collect();
                                if sub_n == 1 {
                                    compute_regime2_single_range(
                                        params_ref,
                                        col_params_ref,
                                        first_start,
                                        first_end,
                                        &mut time_buf,
                                        &mut scratch,
                                        &mut raw_p,
                                        &mut col_valid[first_start..first_end],
                                        &mut bin_cols,
                                        col_count,
                                        first_start,
                                    );
                                } else {
                                    let mut centers_sub = Vec::with_capacity(sub_n);
                                    compute_regime2_subframe_range(
                                        params_ref,
                                        col_params_ref,
                                        sub_n,
                                        first_start,
                                        first_end,
                                        &mut time_buf,
                                        &mut scratch,
                                        &mut raw_p,
                                        &mut max_p,
                                        &mut sum_p,
                                        &mut centers_sub,
                                        &mut col_valid[first_start..first_end],
                                        &mut bin_cols,
                                        col_count,
                                        first_start,
                                    );
                                }
                                handles.into_iter().map(|h| h.join()).collect()
                            });
                        for (res, &(cs, ce)) in worker_chunks.into_iter().zip(&ranges[1..]) {
                            match res {
                                Ok((local_valid, local_bins)) => {
                                    let chunk_n = ce - cs;
                                    col_valid[cs..ce].copy_from_slice(&local_valid);
                                    for b in 0..=max_active_bin {
                                        let dst_off = b * col_count + cs;
                                        let src_off = b * chunk_n;
                                        bin_cols[dst_off..dst_off + chunk_n].copy_from_slice(
                                            &local_bins[src_off..src_off + chunk_n],
                                        );
                                    }
                                }
                                Err(_) => {
                                    if sub_n == 1 {
                                        compute_regime2_single_range(
                                            &stft_params,
                                            &col_params,
                                            cs,
                                            ce,
                                            &mut time_buf,
                                            &mut scratch,
                                            &mut raw_p,
                                            &mut col_valid[cs..ce],
                                            &mut bin_cols,
                                            col_count,
                                            cs,
                                        );
                                    } else {
                                        let mut centers_sub = Vec::with_capacity(sub_n);
                                        compute_regime2_subframe_range(
                                            &stft_params,
                                            &col_params,
                                            sub_n,
                                            cs,
                                            ce,
                                            &mut time_buf,
                                            &mut scratch,
                                            &mut raw_p,
                                            &mut max_p,
                                            &mut sum_p,
                                            &mut centers_sub,
                                            &mut col_valid[cs..ce],
                                            &mut bin_cols,
                                            col_count,
                                            cs,
                                        );
                                    }
                                }
                            }
                        }
                    } else if sub_n == 1 {
                        compute_regime2_single_range(
                            &stft_params,
                            &col_params,
                            0,
                            col_count,
                            &mut time_buf,
                            &mut scratch,
                            &mut raw_p,
                            &mut col_valid,
                            &mut bin_cols,
                            col_count,
                            0,
                        );
                    } else {
                        let mut centers_sub = Vec::with_capacity(sub_n);
                        compute_regime2_subframe_range(
                            &stft_params,
                            &col_params,
                            sub_n,
                            0,
                            col_count,
                            &mut time_buf,
                            &mut scratch,
                            &mut raw_p,
                            &mut max_p,
                            &mut sum_p,
                            &mut centers_sub,
                            &mut col_valid,
                            &mut bin_cols,
                            col_count,
                            0,
                        );
                    }
                } else if sub_n == 1 {
                    compute_regime2_single_range(
                        &stft_params,
                        &col_params,
                        0,
                        col_count,
                        &mut time_buf,
                        &mut scratch,
                        &mut raw_p,
                        &mut col_valid,
                        &mut bin_cols,
                        col_count,
                        0,
                    );
                } else {
                    let mut centers_sub = Vec::with_capacity(sub_n);
                    compute_regime2_subframe_range(
                        &stft_params,
                        &col_params,
                        sub_n,
                        0,
                        col_count,
                        &mut time_buf,
                        &mut scratch,
                        &mut raw_p,
                        &mut max_p,
                        &mut sum_p,
                        &mut centers_sub,
                        &mut col_valid,
                        &mut bin_cols,
                        col_count,
                        0,
                    );
                }
            }
            #[cfg(not(all(feature = "parallel", not(target_arch = "wasm32"))))]
            if sub_n == 1 {
                compute_regime2_single_range(
                    &stft_params,
                    &col_params,
                    0,
                    col_count,
                    &mut time_buf,
                    &mut scratch,
                    &mut raw_p,
                    &mut col_valid,
                    &mut bin_cols,
                    col_count,
                    0,
                );
            } else {
                let mut centers_sub = Vec::with_capacity(sub_n);
                compute_regime2_subframe_range(
                    &stft_params,
                    &col_params,
                    sub_n,
                    0,
                    col_count,
                    &mut time_buf,
                    &mut scratch,
                    &mut raw_p,
                    &mut max_p,
                    &mut sum_p,
                    &mut centers_sub,
                    &mut col_valid,
                    &mut bin_cols,
                    col_count,
                    0,
                );
            }

            for ci in 0..col_count {
                if col_valid[ci] {
                    col_active[col_start + ci] = true;
                }
            }

            #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
            {
                let row_work = px_h.saturating_mul(col_count);
                let num_workers = if ALLOW_PARALLEL && px_h >= MIN_PARALLEL_ROW_INTERP_ROWS {
                    parallel_worker_count(
                        row_work,
                        MIN_PARALLEL_ROW_INTERP_WORK,
                        ROW_INTERP_WORK_PER_WORKER,
                    )
                    .min((px_h / 16).max(1))
                } else {
                    1
                };
                if num_workers > 1 {
                    let chunk_rows = px_h.div_ceil(num_workers);
                    let first_rows_n = chunk_rows.min(px_h);
                    let row_valid_ref = &row_valid;
                    let row_b0_ref = &row_b0;
                    let row_b1_ref = &row_b1;
                    let row_fb_ref = &row_fb;
                    let bin_cols_ref = &bin_cols;
                    let col_valid_ref = &col_valid;
                    let mut failed_ranges: Vec<(usize, usize)> = Vec::new();
                    std::thread::scope(|s| {
                        let (first_chunk, mut rest) = matrix.split_at_mut(first_rows_n * px_w);
                        let mut handles = Vec::with_capacity(num_workers - 1);
                        let mut y_cursor = first_rows_n;
                        while y_cursor < px_h {
                            let rows_here = chunk_rows.min(px_h - y_cursor);
                            let (chunk, next_rest) = rest.split_at_mut(rows_here * px_w);
                            rest = next_rest;
                            let y0 = y_cursor;
                            let y1 = y0 + rows_here;
                            y_cursor = y1;
                            handles.push((
                                y0,
                                y1,
                                s.spawn(move || {
                                    interp_regime2_rows(
                                        chunk,
                                        y0,
                                        px_w,
                                        col_start,
                                        col_count,
                                        row_valid_ref,
                                        row_b0_ref,
                                        row_b1_ref,
                                        row_fb_ref,
                                        bin_cols_ref,
                                        col_valid_ref,
                                    );
                                }),
                            ));
                        }
                        interp_regime2_rows(
                            first_chunk,
                            0,
                            px_w,
                            col_start,
                            col_count,
                            row_valid_ref,
                            row_b0_ref,
                            row_b1_ref,
                            row_fb_ref,
                            bin_cols_ref,
                            col_valid_ref,
                        );
                        for (y0, y1, handle) in handles {
                            if handle.join().is_err() {
                                failed_ranges.push((y0, y1));
                            }
                        }
                    });
                    for (y0, y1) in failed_ranges {
                        interp_regime2_rows(
                            &mut matrix[y0 * px_w..y1 * px_w],
                            y0,
                            px_w,
                            col_start,
                            col_count,
                            &row_valid,
                            &row_b0,
                            &row_b1,
                            &row_fb,
                            &bin_cols,
                            &col_valid,
                        );
                    }
                } else {
                    interp_regime2_rows(
                        &mut matrix,
                        0,
                        px_w,
                        col_start,
                        col_count,
                        &row_valid,
                        &row_b0,
                        &row_b1,
                        &row_fb,
                        &bin_cols,
                        &col_valid,
                    );
                }
            }
            #[cfg(not(all(feature = "parallel", not(target_arch = "wasm32"))))]
            interp_regime2_rows(
                &mut matrix,
                0,
                px_w,
                col_start,
                col_count,
                &row_valid,
                &row_b0,
                &row_b1,
                &row_fb,
                &bin_cols,
                &col_valid,
            );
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

#[inline]
fn write_colorized_rgba_slice(dst: &mut [u8], matrix: &[f32], lut: &[[u8; 4]; 256]) {
    for (px_dst, &val) in dst.as_chunks_mut::<4>().0.iter_mut().zip(matrix.iter()) {
        if !val.is_finite() || val < 0.0 {
            *px_dst = [255, 255, 255, 255];
        } else {
            let lut_idx = ((val.min(1.0) * 255.0 + 0.5) as usize).min(255);
            *px_dst = lut[lut_idx];
        }
    }
}

fn write_colorized_rgba(dst: &mut [u8], matrix: &[f32], lut: &[[u8; 4]; 256]) {
    let total_px = matrix.len().min(dst.len() / 4);
    if total_px == 0 {
        return;
    }
    let dst = &mut dst[..total_px * 4];
    let matrix = &matrix[..total_px];

    #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
    {
        let num_workers = parallel_worker_count(
            total_px,
            MIN_PARALLEL_RGBA_PIXELS,
            RGBA_PIXELS_PER_WORKER,
        );
        if num_workers > 1 {
            let chunk_px = total_px.div_ceil(num_workers);
            let first_px = chunk_px.min(total_px);
            let mut failed_ranges: Vec<(usize, usize)> = Vec::new();
            std::thread::scope(|s| {
                let (first_dst, mut rest_dst) = dst.split_at_mut(first_px * 4);
                let mut handles = Vec::with_capacity(num_workers - 1);
                let mut px_cursor = first_px;
                while px_cursor < total_px {
                    let px_here = chunk_px.min(total_px - px_cursor);
                    let (dst_chunk, next_rest) = rest_dst.split_at_mut(px_here * 4);
                    rest_dst = next_rest;
                    let p0 = px_cursor;
                    let p1 = p0 + px_here;
                    px_cursor = p1;
                    let mat_chunk = &matrix[p0..p1];
                    handles.push((
                        p0,
                        p1,
                        s.spawn(move || {
                            write_colorized_rgba_slice(dst_chunk, mat_chunk, lut);
                        }),
                    ));
                }
                write_colorized_rgba_slice(first_dst, &matrix[..first_px], lut);
                for (p0, p1, handle) in handles {
                    if handle.join().is_err() {
                        failed_ranges.push((p0, p1));
                    }
                }
            });
            for (p0, p1) in failed_ranges {
                write_colorized_rgba_slice(&mut dst[p0 * 4..p1 * 4], &matrix[p0..p1], lut);
            }
            return;
        }
    }

    write_colorized_rgba_slice(dst, matrix, lut);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_windowed_frame_boundary_after_interior_matches_fresh_zeroed_buffer() {
        let pre: Vec<f32> = (0..64)
            .map(|i| match i {
                5 => f32::NAN,
                10 => f32::INFINITY,
                _ => ((i as f32) * 0.17).sin() + 0.25,
            })
            .collect();
        let g_win: Vec<f32> = (0..16).map(|k| 0.2 + 0.05 * (k as f32)).collect();
        let half_win = 8isize;
        let fft_size = 32usize;

        let mut reused = vec![0.0_f32; fft_size];
        // Test interior -> left boundary -> interior -> right boundary -> out-of-bounds
        let centers = [24isize, 0, 2, 30, 63, 60, -100, 200, 16];
        for center in centers {
            load_windowed_frame(&pre, &g_win, half_win, center, &mut reused);

            let mut reference = vec![0.0_f32; fft_size];
            let start_idx = center - half_win;
            for k in 0..g_win.len() {
                let idx = start_idx + (k as isize);
                if idx >= 0 && idx < (pre.len() as isize) {
                    let s = pre[idx as usize];
                    reference[k] = if s.is_finite() { s * g_win[k] } else { 0.0 };
                }
            }
            for i in 0..fft_size {
                assert_eq!(
                    reused[i].to_bits(),
                    reference[i].to_bits(),
                    "mismatch at center={center}, slot={i}: reused={} vs ref={}",
                    reused[i],
                    reference[i]
                );
            }
        }
    }

    #[test]
    fn write_colorized_rgba_matches_sequential_slice_across_all_palettes() {
        let total_px = 400usize * 300usize; // 120,000 px (> MIN_PARALLEL_RGBA_PIXELS)
        let mut matrix = Vec::with_capacity(total_px);
        for i in 0..total_px {
            let v = match i % 17 {
                0 => INVALID_CELL_SENTINEL,
                1 => f32::NAN,
                2 => f32::INFINITY,
                3 => f32::NEG_INFINITY,
                4 => 0.0,
                5 => 1.0,
                _ => ((i % 1024) as f32) / 1023.0,
            };
            matrix.push(v);
        }

        for palette in ["warm", "bw", "grayscale", "cool", "viridis", "inferno", "magma"] {
            let lut = cached_palette_lut(palette);
            let mut actual = vec![0u8; total_px * 4];
            let mut expected = vec![0u8; total_px * 4];
            write_colorized_rgba(&mut actual, &matrix, lut);
            write_colorized_rgba_slice(&mut expected, &matrix, lut);
            assert_eq!(
                actual, expected,
                "RGBA mismatch for palette '{palette}'"
            );
        }
    }

    #[test]
    fn compute_spectrogram_core_parallel_matches_sequential_bit_for_bit() {
        use crate::analysis::{analyze_pcm_lazy, AcousticConfig};
        use std::f64::consts::PI;

        let sr = 16_000u32;
        let n = (sr as usize) * 5;
        let mut pcm = Vec::with_capacity(n);
        for i in 0..n {
            let t = i as f64 / sr as f64;
            let s = 0.4 * (2.0 * PI * 440.0 * t).sin()
                + 0.3 * (2.0 * PI * 1320.0 * t).sin()
                + 0.2 * (2.0 * PI * 2800.0 * t).sin();
            pcm.push(s as f32);
        }
        let analysis =
            analyze_pcm_lazy(pcm, sr, 0.25, &AcousticConfig::default()).expect("lazy analysis");

        struct Case {
            label: &'static str,
            segs: Vec<LinearSeg>,
            ox: f64,
            cw: f64,
            max_freq: f64,
            px_w: usize,
            px_h: usize,
        }

        let cases = [
            Case {
                label: "regime1_upsampled_with_edges_and_gap",
                segs: vec![
                    LinearSeg {
                        x0: 0.0,
                        x1: 140.0,
                        t0: 0.20, // before offset 0.25 -> edge-of-audio
                        t1: 0.45,
                        collapsed: false,
                    },
                    LinearSeg {
                        x0: 140.0,
                        x1: 160.0,
                        t0: 0.45,
                        t1: 0.55,
                        collapsed: true,
                    },
                    LinearSeg {
                        x0: 160.0,
                        x1: 300.0,
                        t0: 5.05,
                        t1: 5.30, // past end 5.25 -> edge-of-audio
                        collapsed: false,
                    },
                ],
                ox: 0.0,
                cw: 300.0,
                max_freq: 9500.0, // above Nyquist (8000 Hz)
                px_w: 900,
                px_h: 240,
            },
            Case {
                label: "regime2_sub_n_1_with_right_edge",
                segs: vec![LinearSeg {
                    x0: 0.0,
                    x1: 500.0,
                    t0: 4.50,
                    t1: 5.35, // col_dt = 0.85/500 = 0.0017s -> sub_n == 1
                    collapsed: false,
                }],
                ox: 0.0,
                cw: 500.0,
                max_freq: 9500.0,
                px_w: 500,
                px_h: 160,
            },
            Case {
                label: "regime2_sub_n_gt_1_with_both_edges_and_gap",
                segs: vec![
                    LinearSeg {
                        x0: 0.0,
                        x1: 210.0,
                        t0: 0.15,
                        t1: 2.65,
                        collapsed: false,
                    },
                    LinearSeg {
                        x0: 210.0,
                        x1: 230.0,
                        t0: 2.65,
                        t1: 2.85,
                        collapsed: true,
                    },
                    LinearSeg {
                        x0: 230.0,
                        x1: 450.0,
                        t0: 2.85,
                        t1: 5.40,
                        collapsed: false,
                    },
                ],
                ox: 0.0,
                cw: 450.0,
                max_freq: 9500.0,
                px_w: 450,
                px_h: 160,
            },
        ];

        for c in &cases {
            let (mat_seq, col_seq, row_seq) = compute_spectrogram_core_inner::<false>(
                &analysis, &c.segs, c.ox, c.cw, c.max_freq, c.px_w, c.px_h, 55.0,
            );
            let (mat_par, col_par, row_par) = compute_spectrogram_core_inner::<true>(
                &analysis, &c.segs, c.ox, c.cw, c.max_freq, c.px_w, c.px_h, 55.0,
            );
            let label = c.label;
            assert_eq!(col_seq, col_par, "{label}: col_active mismatch");
            assert_eq!(row_seq, row_par, "{label}: row_valid mismatch");
            assert_eq!(mat_seq.len(), mat_par.len(), "{label}: matrix len mismatch");
            for (idx, (&a, &b)) in mat_seq.iter().zip(mat_par.iter()).enumerate() {
                assert_eq!(
                    a.to_bits(),
                    b.to_bits(),
                    "{label}: matrix bit mismatch at idx {idx}: seq={a} par={b}"
                );
            }

            for palette in ["warm", "bw", "grayscale", "cool", "viridis", "inferno", "magma"] {
                let lut = cached_palette_lut(palette);
                let mut rgba_seq = vec![0u8; mat_seq.len() * 4];
                let mut rgba_par = vec![0u8; mat_par.len() * 4];
                write_colorized_rgba_slice(&mut rgba_seq, &mat_seq, lut);
                write_colorized_rgba(&mut rgba_par, &mat_par, lut);
                assert_eq!(
                    rgba_seq, rgba_par,
                    "{label}: RGBA mismatch for palette '{palette}'"
                );
            }
        }
    }
}
