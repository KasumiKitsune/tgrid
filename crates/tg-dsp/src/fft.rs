use crate::DspError;
use rustfft::num_complex::Complex;
#[cfg(not(target_arch = "wasm32"))]
use rustfft::FftPlanner;
#[cfg(target_arch = "wasm32")]
use rustfft::{algorithm::Radix4, Fft, FftDirection};
use std::cell::RefCell;
#[cfg(target_arch = "wasm32")]
use std::collections::HashMap;
use std::f64::consts::PI;
#[cfg(target_arch = "wasm32")]
use std::sync::Arc;

#[cfg(not(target_arch = "wasm32"))]
thread_local! {
    static FFT_PLANNER_F64: RefCell<FftPlanner<f64>> = RefCell::new(FftPlanner::new());
}

#[cfg(target_arch = "wasm32")]
thread_local! {
    static RADIX4_F64_CACHE: RefCell<HashMap<(usize, bool), Arc<Radix4<f64>>>> =
        RefCell::new(HashMap::new());
}

#[cfg(target_arch = "wasm32")]
fn plan_radix4_f64(n: usize, inverse: bool) -> Arc<Radix4<f64>> {
    RADIX4_F64_CACHE.with(|cache| {
        let mut map = cache.borrow_mut();
        Arc::clone(map.entry((n, inverse)).or_insert_with(|| {
            let dir = if inverse {
                FftDirection::Inverse
            } else {
                FftDirection::Forward
            };
            Arc::new(Radix4::new(n, dir))
        }))
    })
}

/// Compact power-of-two real-FFT shim for `wasm32` backed directly by `rustfft::algorithm::Radix4`
/// so WASM builds avoid linking `FftPlanner`'s ~500 KB of arbitrary-prime / Bluestein / Rader code.
#[cfg(target_arch = "wasm32")]
pub(crate) mod wasm_realfft {
    use rustfft::{algorithm::Radix4, num_complex::Complex, Fft, FftDirection, FftNum};
    use std::collections::HashMap;
    use std::sync::Arc;

    pub trait RealToComplex<T: FftNum> {
        fn get_scratch_len(&self) -> usize;
        fn make_input_vec(&self) -> Vec<T>;
        fn make_output_vec(&self) -> Vec<Complex<T>>;
        fn make_scratch_vec(&self) -> Vec<Complex<T>>;
        fn process_with_scratch(
            &self,
            input: &mut [T],
            output: &mut [Complex<T>],
            scratch: &mut [Complex<T>],
        ) -> Result<(), ()>;
    }

    pub struct Pow2RealForward<T: FftNum> {
        len: usize,
        fft: Arc<Radix4<T>>,
    }

    impl<T: FftNum> RealToComplex<T> for Pow2RealForward<T> {
        fn get_scratch_len(&self) -> usize {
            self.len + self.fft.get_inplace_scratch_len()
        }
        fn make_input_vec(&self) -> Vec<T> {
            vec![T::zero(); self.len]
        }
        fn make_output_vec(&self) -> Vec<Complex<T>> {
            vec![Complex::new(T::zero(), T::zero()); self.len / 2 + 1]
        }
        fn make_scratch_vec(&self) -> Vec<Complex<T>> {
            vec![Complex::new(T::zero(), T::zero()); self.get_scratch_len()]
        }
        fn process_with_scratch(
            &self,
            input: &mut [T],
            output: &mut [Complex<T>],
            scratch: &mut [Complex<T>],
        ) -> Result<(), ()> {
            let n = self.len;
            if input.len() != n || output.len() != n / 2 + 1 {
                return Err(());
            }
            let (work, fft_scratch) = scratch.split_at_mut(n);
            for (dst, &src) in work.iter_mut().zip(input.iter()) {
                *dst = Complex::new(src, T::zero());
            }
            self.fft.process_with_scratch(work, fft_scratch);
            output.copy_from_slice(&work[..=n / 2]);
            Ok(())
        }
    }

    pub struct Pow2RealInverse<T: FftNum> {
        len: usize,
        fft: Arc<Radix4<T>>,
    }

    impl<T: FftNum> Pow2RealInverse<T> {
        pub fn get_scratch_len(&self) -> usize {
            self.len + self.fft.get_inplace_scratch_len()
        }
        #[allow(dead_code)]
        pub fn make_scratch_vec(&self) -> Vec<Complex<T>> {
            vec![Complex::new(T::zero(), T::zero()); self.get_scratch_len()]
        }
        pub fn process_with_scratch(
            &self,
            input: &mut [Complex<T>],
            output: &mut [T],
            scratch: &mut [Complex<T>],
        ) -> Result<(), ()> {
            let n = self.len;
            let half = n / 2;
            if input.len() != half + 1 || output.len() != n {
                return Err(());
            }
            let (work, fft_scratch) = scratch.split_at_mut(n);
            work[0] = Complex::new(input[0].re, T::zero());
            work[half] = Complex::new(input[half].re, T::zero());
            for k in 1..half {
                let c = input[k];
                work[k] = c;
                work[n - k] = Complex::new(c.re, -c.im);
            }
            self.fft.process_with_scratch(work, fft_scratch);
            for (dst, src) in output.iter_mut().zip(work.iter()) {
                *dst = src.re;
            }
            Ok(())
        }
    }

    pub struct RealFftPlanner<T: FftNum> {
        fwd: HashMap<usize, Arc<Pow2RealForward<T>>>,
        inv: HashMap<usize, Arc<Pow2RealInverse<T>>>,
    }

    impl<T: FftNum> RealFftPlanner<T> {
        pub fn new() -> Self {
            Self {
                fwd: HashMap::new(),
                inv: HashMap::new(),
            }
        }
        pub fn plan_fft_forward(&mut self, len: usize) -> Arc<Pow2RealForward<T>> {
            Arc::clone(self.fwd.entry(len).or_insert_with(|| {
                Arc::new(Pow2RealForward {
                    len,
                    fft: Arc::new(Radix4::new(len, FftDirection::Forward)),
                })
            }))
        }
        pub fn plan_fft_inverse(&mut self, len: usize) -> Arc<Pow2RealInverse<T>> {
            Arc::clone(self.inv.entry(len).or_insert_with(|| {
                Arc::new(Pow2RealInverse {
                    len,
                    fft: Arc::new(Radix4::new(len, FftDirection::Inverse)),
                })
            }))
        }
    }
}

/// Maximum spectrogram STFT FFT size (supports up to ~768 kHz with full Gaussian window taper
/// while bounding per-frame FFT scratch memory to a few hundred kilobytes).
pub const MAX_SPEC_FFT_SIZE: usize = 16_384;

/// Checked in-place radix-2 forward FFT powered by `rustfft`.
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

    #[cfg(not(target_arch = "wasm32"))]
    let fft = FFT_PLANNER_F64.with(|planner| planner.borrow_mut().plan_fft_forward(n));
    #[cfg(target_arch = "wasm32")]
    let fft = plan_radix4_f64(n, false);
    let mut buf: Vec<Complex<f64>> = re
        .iter()
        .zip(im.iter())
        .map(|(&r, &i)| Complex::new(r, i))
        .collect();
    fft.process(&mut buf);
    for (i, c) in buf.iter().enumerate() {
        re[i] = c.re;
        im[i] = c.im;
    }
    Ok(())
}

/// Checked in-place radix-2 inverse FFT (`1/N` normalized) powered by `rustfft`.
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

    #[cfg(not(target_arch = "wasm32"))]
    let ifft = FFT_PLANNER_F64.with(|planner| planner.borrow_mut().plan_fft_inverse(n));
    #[cfg(target_arch = "wasm32")]
    let ifft = plan_radix4_f64(n, true);
    let mut buf: Vec<Complex<f64>> = re
        .iter()
        .zip(im.iter())
        .map(|(&r, &i)| Complex::new(r, i))
        .collect();
    ifft.process(&mut buf);
    let inv_n = 1.0 / (n as f64);
    for (i, c) in buf.iter().enumerate() {
        re[i] = c.re * inv_n;
        im[i] = c.im * inv_n;
    }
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
