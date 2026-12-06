use crate::DspError;
use std::f64::consts::PI;

/// Maximum spectrogram STFT FFT size (supports up to ~768 kHz with full Gaussian window taper
/// while bounding per-frame FFT scratch memory to a few hundred kilobytes).
pub const MAX_SPEC_FFT_SIZE: usize = 16_384;

/// Checked in-place radix-2 forward FFT powered by compact zero-allocation `tg_core::fft_pow2`.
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
    tg_core::fft_pow2::fft_f64_in_place(re, im, false);
    Ok(())
}

/// Checked in-place radix-2 inverse FFT (`1/N` normalized) powered by `tg_core::fft_pow2`.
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
    tg_core::fft_pow2::fft_f64_in_place(re, im, true);
    Ok(())
}

/// In-place radix-2 FFT. `re.len()` and `im.len()` must be equal powers of two.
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
    let alpha = ((-2.0 * PI * 50.0) / (sample_rate as f64)).exp() as f32;
    let mut pre = vec![0.0_f32; len];
    let mut prev = sanitize(raw[0]);
    pre[0] = prev;
    for i in 1..len {
        let cur = sanitize(raw[i]);
        let out = cur - alpha * prev;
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
