use crate::DspError;
use std::f64::consts::PI;

/// Maximum spectrogram STFT FFT size (supports up to ~768 kHz with full Gaussian window taper
/// while bounding per-frame FFT scratch memory to a few hundred kilobytes).
pub const MAX_SPEC_FFT_SIZE: usize = 16_384;

/// Checked in-place radix-2 Cooley-Tukey forward FFT.
///
/// Validates at runtime that `re.len() == im.len()`, `re.len() > 0`, and `re.len().is_power_of_two()`.
pub fn try_fft_in_place(re: &mut [f64], im: &mut [f64]) -> Result<(), DspError> {
    let n = re.len();
    if n != im.len() {
        return Err(DspError::InvalidAudio(format!(
            "FFT buffer length mismatch: re.len()={n}, im.len()={}",
            im.len()
        )));
    }
    if n == 0 || !n.is_power_of_two() {
        return Err(DspError::InvalidAudio(format!(
            "FFT length must be a non-zero power of two, got {n}"
        )));
    }
    if n == 1 {
        return Ok(());
    }

    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while (j & bit) != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    let mut len = 2usize;
    while len <= n {
        let half = len >> 1;
        let ang = (-2.0 * PI) / (len as f64);
        let w_re = ang.cos();
        let w_im = ang.sin();
        let mut i = 0usize;
        while i < n {
            let mut cur_re = 1.0_f64;
            let mut cur_im = 0.0_f64;
            for k in 0..half {
                let a = i + k;
                let b = a + half;
                let u_re = re[a];
                let u_im = im[a];
                let v_re = re[b] * cur_re - im[b] * cur_im;
                let v_im = re[b] * cur_im + im[b] * cur_re;
                re[a] = u_re + v_re;
                im[a] = u_im + v_im;
                re[b] = u_re - v_re;
                im[b] = u_im - v_im;
                let n_re = cur_re * w_re - cur_im * w_im;
                cur_im = cur_re * w_im + cur_im * w_re;
                cur_re = n_re;
            }
            i += len;
        }
        len <<= 1;
    }
    Ok(())
}

/// Checked in-place radix-2 inverse FFT (`1/N` normalized).
///
/// Validates at runtime that `re.len() == im.len()`, `re.len() > 0`, and `re.len().is_power_of_two()`.
pub fn try_ifft_in_place(re: &mut [f64], im: &mut [f64]) -> Result<(), DspError> {
    let n = re.len();
    if n != im.len() {
        return Err(DspError::InvalidAudio(format!(
            "IFFT buffer length mismatch: re.len()={n}, im.len()={}",
            im.len()
        )));
    }
    if n == 0 || !n.is_power_of_two() {
        return Err(DspError::InvalidAudio(format!(
            "IFFT length must be a non-zero power of two, got {n}"
        )));
    }
    if n == 1 {
        return Ok(());
    }

    for v in im.iter_mut() {
        *v = -*v;
    }
    try_fft_in_place(re, im)?;
    let inv_n = 1.0 / (n as f64);
    for r in re.iter_mut() {
        *r *= inv_n;
    }
    for v in im.iter_mut() {
        *v = -(*v) * inv_n;
    }
    Ok(())
}

/// In-place radix-2 Cooley-Tukey FFT. `re.len()` and `im.len()` must be equal powers of two.
///
/// Invalid lengths (mismatched, empty, or non-power-of-two) are safely ignored without panicking
/// or out-of-bounds indexing; prefer [`try_fft_in_place`] when explicit error reporting is desired.
pub fn fft_in_place(re: &mut [f64], im: &mut [f64]) {
    let _ = try_fft_in_place(re, im);
}

/// Praat-style +6 dB/octave pre-emphasis above 50 Hz.
/// Non-finite (`NaN` / `±Inf`) input samples are sanitized to `0.0` at entry so a single bad
/// sample never contaminates adjacent samples or paired STFT frames.
pub fn pre_emphasis(raw: &[f32], sample_rate: u32) -> Vec<f32> {
    let len = raw.len();
    if len == 0 {
        return Vec::new();
    }
    let sanitize = |v: f32| if v.is_finite() { v } else { 0.0 };
    if sample_rate == 0 {
        return raw.iter().map(|&v| sanitize(v)).collect();
    }
    let alpha = ((-2.0 * PI * 50.0) / (sample_rate as f64)).exp();
    let mut pre = vec![0.0_f32; len];
    let mut prev = sanitize(raw[0]);
    pre[0] = prev;
    for i in 1..len {
        let cur = sanitize(raw[i]);
        let diff = (cur as f64) - alpha * (prev as f64);
        let out = diff as f32;
        pre[i] = if out.is_finite() { out } else { 0.0 };
        prev = cur;
    }
    pre
}

/// Broadband Gaussian analysis window matching Praat's ~5.5 ms broadband spectrogram
/// (`T_eff ≈ 5.5 ms`, `sigma = T_eff / sqrt(6*pi) ≈ 1.27 ms`, `-3 dB` bandwidth `~236 Hz`):
/// resolves individual glottal pulses cleanly in time while fusing harmonics into smooth formant bands
/// without narrowband/broadband checkerboard interference.
///
/// Dynamically scales `fft_size` as a power of two from `512` up to [`MAX_SPEC_FFT_SIZE`] (`16384`)
/// so high sample rates (96 kHz, 192 kHz, 384 kHz) retain full ~3.6 sigma (~-56 dB) Gaussian
/// window tails without hard truncation.
pub fn build_gaussian_window(sample_rate: u32) -> (usize, usize, Vec<f64>) {
    let sr = (sample_rate as f64).max(1.0);
    let max_half_win = (MAX_SPEC_FFT_SIZE >> 1) - 1;
    let half_win = ((sr * 0.0046).round().max(12.0) as usize).min(max_half_win);
    let win_len = half_win * 2 + 1;
    let fft_size = win_len
        .saturating_mul(2)
        .next_power_of_two()
        .clamp(512, MAX_SPEC_FFT_SIZE);
    let sigma = (sr * 0.00128).max(3.5);
    let mut g_win = Vec::with_capacity(win_len);
    for k in 0..win_len {
        let d = (k as f64 - half_win as f64) / sigma;
        g_win.push((-0.5 * d * d).exp());
    }
    (fft_size, half_win, g_win)
}
