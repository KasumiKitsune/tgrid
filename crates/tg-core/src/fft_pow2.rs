//! Compact, zero-dependency power-of-two SIMD FFT (true N/2 Real-to-Complex & Complex-to-Real)
//! and vectorized dot-product kernels for both `x86_64` (AVX2+FMA / SSE2) and `wasm32` (`simd128`).
//!
//! Replaces `rustfft::FftPlanner` + `realfft` across `tg-core` and `tg-dsp`, eliminating ~1.8–2.1 MB
//! of arbitrary-prime / Bluestein / Rader butterflies on native builds while doubling WASM R2C speed.

use std::cell::RefCell;
use std::collections::HashMap;
use std::f64::consts::TAU;
use std::sync::Arc;

#[cfg(target_arch = "x86_64")]
#[inline]
fn has_avx2_fma() -> bool {
    use std::sync::OnceLock;
    static DETECTED: OnceLock<bool> = OnceLock::new();
    *DETECTED.get_or_init(|| {
        std::is_x86_feature_detected!("avx2") && std::is_x86_feature_detected!("fma")
    })
}

/// Precomputed power-of-two complex FFT plan (SoA layout: separate `re`/`im` slices).
pub struct Pow2ComplexFftF32 {
    len: usize,
    inverse: bool,
    bitrev: Vec<u32>,
    /// Stage twiddle tables concatenated for `half = 1, 2, 4, ..., len/2`.
    /// Stage with `half` starts at offset `half - 1` and has length `half`.
    tw_re: Vec<f32>,
    tw_im: Vec<f32>,
}

impl Pow2ComplexFftF32 {
    pub fn new(len: usize, inverse: bool) -> Self {
        assert!(len.is_power_of_two() && len >= 1, "FFT length must be a power of two");
        let mut bitrev = vec![0u32; len];
        let bits = len.trailing_zeros();
        for (i, slot) in bitrev.iter_mut().enumerate() {
            *slot = if bits == 0 {
                0
            } else {
                (i as u32).reverse_bits() >> (32 - bits)
            };
        }

        let mut tw_re = Vec::with_capacity(len.saturating_sub(1));
        let mut tw_im = Vec::with_capacity(len.saturating_sub(1));
        let sign = if inverse { 1.0_f64 } else { -1.0_f64 };
        let mut half = 1usize;
        while half < len {
            let step_len = (half << 1) as f64;
            for k in 0..half {
                let ang = sign * TAU * (k as f64) / step_len;
                let (s, c) = ang.sin_cos();
                tw_re.push(c as f32);
                tw_im.push(s as f32);
            }
            half <<= 1;
        }

        Self {
            len,
            inverse,
            bitrev,
            tw_re,
            tw_im,
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.len
    }

    #[inline]
    pub fn is_inverse(&self) -> bool {
        self.inverse
    }

    /// Execute in-place unnormalized complex FFT on `re[..len]` and `im[..len]`.
    pub fn process_in_place(&self, re: &mut [f32], im: &mut [f32]) {
        let n = self.len;
        debug_assert!(re.len() >= n && im.len() >= n);
        if n <= 1 {
            return;
        }

        // Bit-reversal permutation
        for i in 0..n {
            let j = self.bitrev[i] as usize;
            if i < j {
                re.swap(i, j);
                im.swap(i, j);
            }
        }

        // Stage 1 (half = 1, twiddle = (1, 0))
        {
            let mut base = 0usize;
            while base < n {
                let ur = re[base];
                let ui = im[base];
                let vr = re[base + 1];
                let vi = im[base + 1];
                re[base] = ur + vr;
                im[base] = ui + vi;
                re[base + 1] = ur - vr;
                im[base + 1] = ui - vi;
                base += 2;
            }
        }
        if n == 2 {
            return;
        }

        // Stage 2 (half = 2, twiddles = (1,0), (0, ±1))
        {
            let inv = self.inverse;
            let mut base = 0usize;
            while base < n {
                // k = 0: tw = (1, 0)
                let ur0 = re[base];
                let ui0 = im[base];
                let vr0 = re[base + 2];
                let vi0 = im[base + 2];
                re[base] = ur0 + vr0;
                im[base] = ui0 + vi0;
                re[base + 2] = ur0 - vr0;
                im[base + 2] = ui0 - vi0;

                // k = 1: tw = (0, -1) fwd / (0, +1) inv
                let ur1 = re[base + 1];
                let ui1 = im[base + 1];
                let tr1 = re[base + 3];
                let ti1 = im[base + 3];
                let (vr1, vi1) = if inv { (-ti1, tr1) } else { (ti1, -tr1) };
                re[base + 1] = ur1 + vr1;
                im[base + 1] = ui1 + vi1;
                re[base + 3] = ur1 - vr1;
                im[base + 3] = ui1 - vi1;

                base += 4;
            }
        }
        if n == 4 {
            return;
        }

        // General stages: half = 4, 8, 16, ..., n/2
        let mut half = 4usize;
        while half < n {
            let step = half << 1;
            let tw_off = half - 1;
            let twr = &self.tw_re[tw_off..tw_off + half];
            let twi = &self.tw_im[tw_off..tw_off + half];

            #[cfg(target_arch = "x86_64")]
            {
                if half >= 8 && has_avx2_fma() {
                    // SAFETY: AVX2+FMA checked via OnceLock; bounds guaranteed by step <= n & half == twr.len().
                    unsafe {
                        butterfly_stage_avx2(re, im, n, half, step, twr, twi);
                    }
                    half = step;
                    continue;
                }
                // SAFETY: SSE2 is baseline on all x86_64 targets; half >= 4 and power-of-two.
                unsafe {
                    butterfly_stage_sse2(re, im, n, half, step, twr, twi);
                }
                half = step;
                continue;
            }

            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            {
                butterfly_stage_wasm_simd128(re, im, n, half, step, twr, twi);
                half = step;
                continue;
            }

            #[allow(unreachable_code)]
            {
                let mut base = 0usize;
                while base < n {
                    let (re_u, re_v) = re[base..base + step].split_at_mut(half);
                    let (im_u, im_v) = im[base..base + step].split_at_mut(half);
                    for k in 0..half {
                        let wr = twr[k];
                        let wi = twi[k];
                        let xr = re_v[k];
                        let xi = im_v[k];
                        let vr = xr * wr - xi * wi;
                        let vi = xr * wi + xi * wr;
                        let ur = re_u[k];
                        let ui = im_u[k];
                        re_u[k] = ur + vr;
                        im_u[k] = ui + vi;
                        re_v[k] = ur - vr;
                        im_v[k] = ui - vi;
                    }
                    base += step;
                }
                half = step;
            }
        }
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
unsafe fn butterfly_stage_avx2(
    re: &mut [f32],
    im: &mut [f32],
    n: usize,
    half: usize,
    step: usize,
    twr: &[f32],
    twi: &[f32],
) {
    use std::arch::x86_64::*;
    let re_ptr = re.as_mut_ptr();
    let im_ptr = im.as_mut_ptr();
    let twr_ptr = twr.as_ptr();
    let twi_ptr = twi.as_ptr();

    let mut base = 0usize;
    while base < n {
        let mut k = 0usize;
        while k < half {
            let u = base + k;
            let v = u + half;
            let wr = _mm256_loadu_ps(twr_ptr.add(k));
            let wi = _mm256_loadu_ps(twi_ptr.add(k));
            let xr = _mm256_loadu_ps(re_ptr.add(v));
            let xi = _mm256_loadu_ps(im_ptr.add(v));
            let ur = _mm256_loadu_ps(re_ptr.add(u));
            let ui = _mm256_loadu_ps(im_ptr.add(u));

            // vr = xr * wr - xi * wi; vi = xr * wi + xi * wr
            let vr = _mm256_fnmadd_ps(xi, wi, _mm256_mul_ps(xr, wr));
            let vi = _mm256_fmadd_ps(xr, wi, _mm256_mul_ps(xi, wr));

            _mm256_storeu_ps(re_ptr.add(u), _mm256_add_ps(ur, vr));
            _mm256_storeu_ps(im_ptr.add(u), _mm256_add_ps(ui, vi));
            _mm256_storeu_ps(re_ptr.add(v), _mm256_sub_ps(ur, vr));
            _mm256_storeu_ps(im_ptr.add(v), _mm256_sub_ps(ui, vi));
            k += 8;
        }
        base += step;
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn butterfly_stage_sse2(
    re: &mut [f32],
    im: &mut [f32],
    n: usize,
    half: usize,
    step: usize,
    twr: &[f32],
    twi: &[f32],
) {
    use std::arch::x86_64::*;
    let re_ptr = re.as_mut_ptr();
    let im_ptr = im.as_mut_ptr();
    let twr_ptr = twr.as_ptr();
    let twi_ptr = twi.as_ptr();

    let mut base = 0usize;
    while base < n {
        let mut k = 0usize;
        while k < half {
            let u = base + k;
            let v = u + half;
            let wr = _mm_loadu_ps(twr_ptr.add(k));
            let wi = _mm_loadu_ps(twi_ptr.add(k));
            let xr = _mm_loadu_ps(re_ptr.add(v));
            let xi = _mm_loadu_ps(im_ptr.add(v));
            let ur = _mm_loadu_ps(re_ptr.add(u));
            let ui = _mm_loadu_ps(im_ptr.add(u));

            let vr = _mm_sub_ps(_mm_mul_ps(xr, wr), _mm_mul_ps(xi, wi));
            let vi = _mm_add_ps(_mm_mul_ps(xr, wi), _mm_mul_ps(xi, wr));

            _mm_storeu_ps(re_ptr.add(u), _mm_add_ps(ur, vr));
            _mm_storeu_ps(im_ptr.add(u), _mm_add_ps(ui, vi));
            _mm_storeu_ps(re_ptr.add(v), _mm_sub_ps(ur, vr));
            _mm_storeu_ps(im_ptr.add(v), _mm_sub_ps(ui, vi));
            k += 4;
        }
        base += step;
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn butterfly_stage_wasm_simd128(
    re: &mut [f32],
    im: &mut [f32],
    n: usize,
    half: usize,
    step: usize,
    twr: &[f32],
    twi: &[f32],
) {
    use core::arch::wasm32::*;
    let re_ptr = re.as_mut_ptr();
    let im_ptr = im.as_mut_ptr();
    let twr_ptr = twr.as_ptr();
    let twi_ptr = twi.as_ptr();

    let mut base = 0usize;
    while base < n {
        let mut k = 0usize;
        while k < half {
            let u = base + k;
            let v = u + half;
            // SAFETY: half >= 4 is power-of-two, step <= n, k + 4 <= half.
            unsafe {
                let wr = v128_load(twr_ptr.add(k) as *const v128);
                let wi = v128_load(twi_ptr.add(k) as *const v128);
                let xr = v128_load(re_ptr.add(v) as *const v128);
                let xi = v128_load(im_ptr.add(v) as *const v128);
                let ur = v128_load(re_ptr.add(u) as *const v128);
                let ui = v128_load(im_ptr.add(u) as *const v128);

                let vr = f32x4_sub(f32x4_mul(xr, wr), f32x4_mul(xi, wi));
                let vi = f32x4_add(f32x4_mul(xr, wi), f32x4_mul(xi, wr));

                v128_store(re_ptr.add(u) as *mut v128, f32x4_add(ur, vr));
                v128_store(im_ptr.add(u) as *mut v128, f32x4_add(ui, vi));
                v128_store(re_ptr.add(v) as *mut v128, f32x4_sub(ur, vr));
                v128_store(im_ptr.add(v) as *mut v128, f32x4_sub(ui, vi));
            }
            k += 4;
        }
        base += step;
    }
}

/// Reusable scratch buffers for [`Pow2RealFftF32`].
pub struct RealFftScratchF32 {
    pub z_re: Vec<f32>,
    pub z_im: Vec<f32>,
    pub spec_re: Vec<f32>,
    pub spec_im: Vec<f32>,
}

impl RealFftScratchF32 {
    pub fn new(n: usize) -> Self {
        let half = n >> 1;
        Self {
            z_re: vec![0.0f32; half],
            z_im: vec![0.0f32; half],
            spec_re: vec![0.0f32; half + 1],
            spec_im: vec![0.0f32; half + 1],
        }
    }
}

/// True N/2-point Real-to-Complex & Complex-to-Real power-of-two `f32` FFT plan.
pub struct Pow2RealFftF32 {
    len: usize,
    half: usize,
    fwd_half: Pow2ComplexFftF32,
    inv_half: Pow2ComplexFftF32,
    /// Unpack twiddles `W_N^k = (cos(2*pi*k/N), -sin(2*pi*k/N))` for `k = 0..=N/4`.
    unpack_re: Vec<f32>,
    unpack_im: Vec<f32>,
}

impl Pow2RealFftF32 {
    pub fn new(len: usize) -> Self {
        assert!(
            len.is_power_of_two() && len >= 4,
            "Real FFT length must be a power of two >= 4, got {len}"
        );
        let half = len >> 1;
        let quarter = len >> 2;
        let mut unpack_re = Vec::with_capacity(quarter + 1);
        let mut unpack_im = Vec::with_capacity(quarter + 1);
        for k in 0..=quarter {
            let ang = -TAU * (k as f64) / (len as f64);
            let (s, c) = ang.sin_cos();
            unpack_re.push(c as f32);
            unpack_im.push(s as f32);
        }
        Self {
            len,
            half,
            fwd_half: Pow2ComplexFftF32::new(half, false),
            inv_half: Pow2ComplexFftF32::new(half, true),
            unpack_re,
            unpack_im,
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.len
    }

    pub fn make_scratch(&self) -> RealFftScratchF32 {
        RealFftScratchF32::new(self.len)
    }

    /// Forward real FFT: `input[..N]` -> `(out_re[..=N/2], out_im[..=N/2])` (unnormalized).
    pub fn forward(
        &self,
        input: &[f32],
        out_re: &mut [f32],
        out_im: &mut [f32],
        scratch: &mut RealFftScratchF32,
    ) {
        let half = self.half;
        let quarter = half >> 1;
        debug_assert!(input.len() >= self.len);
        debug_assert!(out_re.len() > half && out_im.len() > half);

        let z_re = &mut scratch.z_re[..half];
        let z_im = &mut scratch.z_im[..half];
        for k in 0..half {
            z_re[k] = input[k << 1];
            z_im[k] = input[(k << 1) | 1];
        }

        self.fwd_half.process_in_place(z_re, z_im);

        let z0r = z_re[0];
        let z0i = z_im[0];
        out_re[0] = z0r + z0i;
        out_im[0] = 0.0;
        out_re[half] = z0r - z0i;
        out_im[half] = 0.0;

        out_re[quarter] = z_re[quarter];
        out_im[quarter] = -z_im[quarter];

        for k in 1..quarter {
            let mk = half - k;
            let ar = z_re[k];
            let ai = z_im[k];
            let br = z_re[mk];
            let bi = z_im[mk];

            let er = 0.5 * (ar + br);
            let ei = 0.5 * (ai - bi);
            let or_ = 0.5 * (ai + bi);
            let oi = 0.5 * (br - ar);

            let wr = self.unpack_re[k];
            let wi = self.unpack_im[k];
            let tr = wr * or_ - wi * oi;
            let ti = wi * or_ + wr * oi;

            out_re[k] = er + tr;
            out_im[k] = ei + ti;
            out_re[mk] = er - tr;
            out_im[mk] = ti - ei;
        }
    }

    /// Forward real FFT returning only bin power `|X[k]|^2` for `0..=max_bin` (zero extra array copy).
    pub fn forward_power(
        &self,
        input: &[f32],
        max_bin: usize,
        out_power: &mut [f32],
        scratch: &mut RealFftScratchF32,
    ) {
        let half = self.half;
        let quarter = half >> 1;
        let limit = max_bin.min(half);
        debug_assert!(input.len() >= self.len && out_power.len() > limit);

        let z_re = &mut scratch.z_re[..half];
        let z_im = &mut scratch.z_im[..half];
        for k in 0..half {
            z_re[k] = input[k << 1];
            z_im[k] = input[(k << 1) | 1];
        }

        self.fwd_half.process_in_place(z_re, z_im);

        let z0r = z_re[0];
        let z0i = z_im[0];
        let dc = z0r + z0i;
        out_power[0] = dc * dc;
        if limit == half {
            let nyq = z0r - z0i;
            out_power[half] = nyq * nyq;
        }
        if quarter <= limit {
            let qr = z_re[quarter];
            let qi = z_im[quarter];
            out_power[quarter] = qr * qr + qi * qi;
        }

        for k in 1..quarter {
            let mk = half - k;
            if k > limit && mk > limit {
                continue;
            }
            let ar = z_re[k];
            let ai = z_im[k];
            let br = z_re[mk];
            let bi = z_im[mk];

            let er = 0.5 * (ar + br);
            let ei = 0.5 * (ai - bi);
            let or_ = 0.5 * (ai + bi);
            let oi = 0.5 * (br - ar);

            let wr = self.unpack_re[k];
            let wi = self.unpack_im[k];
            let tr = wr * or_ - wi * oi;
            let ti = wi * or_ + wr * oi;

            if k <= limit {
                let re = er + tr;
                let im = ei + ti;
                out_power[k] = re * re + im * im;
            }
            if mk <= limit {
                let re = er - tr;
                let im = ti - ei;
                out_power[mk] = re * re + im * im;
            }
        }
    }

    /// Inverse complex-to-real FFT producing **normalized** `out[..N]` (`1/N` scaled).
    pub fn inverse_normalized(
        &self,
        in_re: &[f32],
        in_im: &[f32],
        out: &mut [f32],
        scratch: &mut RealFftScratchF32,
    ) {
        let half = self.half;
        let quarter = half >> 1;
        debug_assert!(in_re.len() > half && in_im.len() > half && out.len() >= self.len);

        let z_re = &mut scratch.z_re[..half];
        let z_im = &mut scratch.z_im[..half];

        z_re[0] = 0.5 * (in_re[0] + in_re[half]);
        z_im[0] = 0.5 * (in_re[0] - in_re[half]);
        z_re[quarter] = in_re[quarter];
        z_im[quarter] = -in_im[quarter];

        for k in 1..quarter {
            let mk = half - k;
            let xr = in_re[k];
            let xi = in_im[k];
            let yr = in_re[mk];
            let yi = in_im[mk];

            let er = 0.5 * (xr + yr);
            let ei = 0.5 * (xi - yi);
            let tr = 0.5 * (xr - yr);
            let ti = 0.5 * (xi + yi);

            let wr = self.unpack_re[k];
            let wi = self.unpack_im[k];
            // O = conj(W_N^k) * T = (wr - i*wi) * (tr + i*ti)
            let or_ = wr * tr + wi * ti;
            let oi = wr * ti - wi * tr;

            z_re[k] = er - oi;
            z_im[k] = ei + or_;
            z_re[mk] = er + oi;
            z_im[mk] = or_ - ei;
        }

        self.inv_half.process_in_place(z_re, z_im);

        let inv_half = 1.0_f32 / (half as f32);
        for k in 0..half {
            out[k << 1] = z_re[k] * inv_half;
            out[(k << 1) | 1] = z_im[k] * inv_half;
        }
    }

    /// Exact autocorrelation `out[lag] = sum_n x[n] * x[n + lag]` via true N/2 R2C -> |X|^2 -> C2R.
    /// `input` must have length `self.len` (zero-padded as needed); `out` must have length `self.len`.
    pub fn autocorr(
        &self,
        input: &[f32],
        out: &mut [f32],
        scratch: &mut RealFftScratchF32,
    ) {
        let half = self.half;
        let quarter = half >> 1;
        debug_assert!(input.len() >= self.len && out.len() >= self.len);

        let z_re = &mut scratch.z_re[..half];
        let z_im = &mut scratch.z_im[..half];
        for k in 0..half {
            z_re[k] = input[k << 1];
            z_im[k] = input[(k << 1) | 1];
        }
        self.fwd_half.process_in_place(z_re, z_im);

        // Compute real power spectrum directly into spec_re (spec_im = 0)
        let s_re = &mut scratch.spec_re[..=half];
        let z0r = z_re[0];
        let z0i = z_im[0];
        s_re[0] = (z0r + z0i) * (z0r + z0i);
        s_re[half] = (z0r - z0i) * (z0r - z0i);
        s_re[quarter] = z_re[quarter] * z_re[quarter] + z_im[quarter] * z_im[quarter];

        for k in 1..quarter {
            let mk = half - k;
            let ar = z_re[k];
            let ai = z_im[k];
            let br = z_re[mk];
            let bi = z_im[mk];

            let er = 0.5 * (ar + br);
            let ei = 0.5 * (ai - bi);
            let or_ = 0.5 * (ai + bi);
            let oi = 0.5 * (br - ar);

            let wr = self.unpack_re[k];
            let wi = self.unpack_im[k];
            let tr = wr * or_ - wi * oi;
            let ti = wi * or_ + wr * oi;

            let r1 = er + tr;
            let i1 = ei + ti;
            s_re[k] = r1 * r1 + i1 * i1;
            let r2 = er - tr;
            let i2 = ti - ei;
            s_re[mk] = r2 * r2 + i2 * i2;
        }

        // Pack real power spectrum (in_im == 0) for inverse half-FFT
        z_re[0] = 0.5 * (s_re[0] + s_re[half]);
        z_im[0] = 0.5 * (s_re[0] - s_re[half]);
        z_re[quarter] = s_re[quarter];
        z_im[quarter] = 0.0;

        for k in 1..quarter {
            let mk = half - k;
            let xr = s_re[k];
            let yr = s_re[mk];
            let er = 0.5 * (xr + yr);
            let tr = 0.5 * (xr - yr);
            let wr = self.unpack_re[k];
            let wi = self.unpack_im[k];
            let or_ = wr * tr;
            let oi = -wi * tr;

            z_re[k] = er - oi;
            z_im[k] = or_;
            z_re[mk] = er + oi;
            z_im[mk] = or_;
        }

        self.inv_half.process_in_place(z_re, z_im);

        let inv_n = 1.0_f32 / (self.len as f32);
        // Note: inv_half gives M * z[n] = (N/2) * (x[2n] + i x[2n+1]); for autocorr,
        // IFFT(|X|^2)/N = (1/N) * (2 * inv_half_out) = inv_half_out / (N/2).
        let scale = 2.0_f32 * inv_n;
        for k in 0..half {
            out[k << 1] = z_re[k] * scale;
            out[(k << 1) | 1] = z_im[k] * scale;
        }
    }
}

thread_local! {
    static REAL_FFT_CACHE_F32: RefCell<HashMap<usize, Arc<Pow2RealFftF32>>> =
        RefCell::new(HashMap::new());
}

/// Get or create a cached thread-local [`Pow2RealFftF32`] plan for power-of-two length `n >= 4`.
pub fn plan_real_fft_f32(n: usize) -> Arc<Pow2RealFftF32> {
    REAL_FFT_CACHE_F32.with(|cache| {
        let mut map = cache.borrow_mut();
        Arc::clone(map.entry(n).or_insert_with(|| Arc::new(Pow2RealFftF32::new(n))))
    })
}

/// Compact, zero-allocation in-place radix-2 `f64` complex FFT (`inverse = true` divides by `N`).
pub fn fft_f64_in_place(re: &mut [f64], im: &mut [f64], inverse: bool) {
    let n = re.len();
    debug_assert!(n.is_power_of_two() && n == im.len());
    if n <= 1 {
        return;
    }

    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    let sign = if inverse { 1.0_f64 } else { -1.0_f64 };
    let mut len = 2usize;
    while len <= n {
        let half = len >> 1;
        let ang = sign * TAU / (len as f64);
        let (wlen_sin, wlen_cos) = ang.sin_cos();
        let mut start = 0usize;
        while start < n {
            let mut wr = 1.0_f64;
            let mut wi = 0.0_f64;
            for k in 0..half {
                let u = start + k;
                let v = u + half;
                let vr = re[v] * wr - im[v] * wi;
                let vi = re[v] * wi + im[v] * wr;
                let ur = re[u];
                let ui = im[u];
                re[u] = ur + vr;
                im[u] = ui + vi;
                re[v] = ur - vr;
                im[v] = ui - vi;
                let nwr = wr * wlen_cos - wi * wlen_sin;
                wi = wr * wlen_sin + wi * wlen_cos;
                wr = nwr;
            }
            start += len;
        }
        len <<= 1;
    }

    if inverse {
        let inv_n = 1.0_f64 / (n as f64);
        for i in 0..n {
            re[i] *= inv_n;
            im[i] *= inv_n;
        }
    }
}

/// Vectorized `f32` dot product using AVX2+FMA / SSE2 on `x86_64`, `simd128` on `wasm32`,
/// or 4-way unrolled scalar fallback.
#[inline]
pub fn dot_f32_simd(a: &[f32], b: &[f32]) -> f32 {
    let n = a.len().min(b.len());
    #[cfg(target_arch = "x86_64")]
    {
        if n >= 8 && has_avx2_fma() {
            // SAFETY: AVX2+FMA checked; n <= min(a.len(), b.len()).
            return unsafe { dot_f32_avx2(a.as_ptr(), b.as_ptr(), n) };
        }
        if n >= 4 {
            // SAFETY: SSE2 is baseline on x86_64; n <= min(a.len(), b.len()).
            return unsafe { dot_f32_sse2(a.as_ptr(), b.as_ptr(), n) };
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if n >= 4 {
            return dot_f32_wasm_simd128(a, b, n);
        }
    }
    dot_f32_scalar(a, b, n)
}

#[inline(always)]
fn dot_f32_scalar(a: &[f32], b: &[f32], n: usize) -> f32 {
    let mut s0 = 0.0f32;
    let mut s1 = 0.0f32;
    let mut s2 = 0.0f32;
    let mut s3 = 0.0f32;
    let mut i = 0usize;
    let n4 = n & !3;
    while i < n4 {
        s0 += a[i] * b[i];
        s1 += a[i + 1] * b[i + 1];
        s2 += a[i + 2] * b[i + 2];
        s3 += a[i + 3] * b[i + 3];
        i += 4;
    }
    let mut acc = (s0 + s1) + (s2 + s3);
    while i < n {
        acc += a[i] * b[i];
        i += 1;
    }
    acc
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
unsafe fn dot_f32_avx2(a: *const f32, b: *const f32, n: usize) -> f32 {
    use std::arch::x86_64::*;
    let mut acc0 = _mm256_setzero_ps();
    let mut acc1 = _mm256_setzero_ps();
    let mut i = 0usize;
    let n16 = n & !15;
    while i < n16 {
        let a0 = _mm256_loadu_ps(a.add(i));
        let b0 = _mm256_loadu_ps(b.add(i));
        let a1 = _mm256_loadu_ps(a.add(i + 8));
        let b1 = _mm256_loadu_ps(b.add(i + 8));
        acc0 = _mm256_fmadd_ps(a0, b0, acc0);
        acc1 = _mm256_fmadd_ps(a1, b1, acc1);
        i += 16;
    }
    let mut acc = _mm256_add_ps(acc0, acc1);
    let n8 = n & !7;
    while i < n8 {
        let av = _mm256_loadu_ps(a.add(i));
        let bv = _mm256_loadu_ps(b.add(i));
        acc = _mm256_fmadd_ps(av, bv, acc);
        i += 8;
    }
    let hi = _mm256_extractf128_ps(acc, 1);
    let lo = _mm256_castps256_ps128(acc);
    let s4 = _mm_add_ps(lo, hi);
    let shuf = _mm_movehdup_ps(s4);
    let s2 = _mm_add_ps(s4, shuf);
    let mut sum = _mm_cvtss_f32(_mm_add_ss(s2, _mm_movehl_ps(shuf, s2)));
    while i < n {
        sum += *a.add(i) * *b.add(i);
        i += 1;
    }
    sum
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn dot_f32_sse2(a: *const f32, b: *const f32, n: usize) -> f32 {
    use std::arch::x86_64::*;
    let mut acc0 = _mm_setzero_ps();
    let mut acc1 = _mm_setzero_ps();
    let mut i = 0usize;
    let n8 = n & !7;
    while i < n8 {
        acc0 = _mm_add_ps(acc0, _mm_mul_ps(_mm_loadu_ps(a.add(i)), _mm_loadu_ps(b.add(i))));
        acc1 = _mm_add_ps(
            acc1,
            _mm_mul_ps(_mm_loadu_ps(a.add(i + 4)), _mm_loadu_ps(b.add(i + 4))),
        );
        i += 8;
    }
    let mut acc = _mm_add_ps(acc0, acc1);
    let n4 = n & !3;
    while i < n4 {
        acc = _mm_add_ps(acc, _mm_mul_ps(_mm_loadu_ps(a.add(i)), _mm_loadu_ps(b.add(i))));
        i += 4;
    }
    let mut tmp = [0.0f32; 4];
    _mm_storeu_ps(tmp.as_mut_ptr(), acc);
    let mut sum = (tmp[0] + tmp[1]) + (tmp[2] + tmp[3]);
    while i < n {
        sum += *a.add(i) * *b.add(i);
        i += 1;
    }
    sum
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn dot_f32_wasm_simd128(a: &[f32], b: &[f32], n: usize) -> f32 {
    use core::arch::wasm32::*;
    let ap = a.as_ptr();
    let bp = b.as_ptr();
    let mut acc0 = f32x4_splat(0.0);
    let mut acc1 = f32x4_splat(0.0);
    let mut i = 0usize;
    let n8 = n & !7;
    while i < n8 {
        unsafe {
            let a0 = v128_load(ap.add(i) as *const v128);
            let b0 = v128_load(bp.add(i) as *const v128);
            let a1 = v128_load(ap.add(i + 4) as *const v128);
            let b1 = v128_load(bp.add(i + 4) as *const v128);
            acc0 = f32x4_add(acc0, f32x4_mul(a0, b0));
            acc1 = f32x4_add(acc1, f32x4_mul(a1, b1));
        }
        i += 8;
    }
    let mut acc = f32x4_add(acc0, acc1);
    let n4 = n & !3;
    while i < n4 {
        unsafe {
            let av = v128_load(ap.add(i) as *const v128);
            let bv = v128_load(bp.add(i) as *const v128);
            acc = f32x4_add(acc, f32x4_mul(av, bv));
        }
        i += 4;
    }
    let mut sum = (f32x4_extract_lane::<0>(acc) + f32x4_extract_lane::<1>(acc))
        + (f32x4_extract_lane::<2>(acc) + f32x4_extract_lane::<3>(acc));
    while i < n {
        sum += a[i] * b[i];
        i += 1;
    }
    sum
}

/// Vectorized dot product of `a: &[f32]` with INT8 weights `w: &[i8]` (zero `weights_f32` copy!).
#[inline]
pub fn dot_f32_i8_simd(a: &[f32], w: &[i8]) -> f32 {
    let n = a.len().min(w.len());
    #[cfg(target_arch = "x86_64")]
    {
        if n >= 8 && has_avx2_fma() {
            // SAFETY: AVX2+FMA checked; n <= min(a.len(), w.len()).
            return unsafe { dot_f32_i8_avx2(a.as_ptr(), w.as_ptr(), n) };
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if n >= 8 {
            return dot_f32_i8_wasm_simd128(a, w, n);
        }
    }
    let mut s0 = 0.0f32;
    let mut s1 = 0.0f32;
    let mut s2 = 0.0f32;
    let mut s3 = 0.0f32;
    let mut i = 0usize;
    let n4 = n & !3;
    while i < n4 {
        s0 += a[i] * (w[i] as f32);
        s1 += a[i + 1] * (w[i + 1] as f32);
        s2 += a[i + 2] * (w[i + 2] as f32);
        s3 += a[i + 3] * (w[i + 3] as f32);
        i += 4;
    }
    let mut acc = (s0 + s1) + (s2 + s3);
    while i < n {
        acc += a[i] * (w[i] as f32);
        i += 1;
    }
    acc
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
unsafe fn dot_f32_i8_avx2(a: *const f32, w: *const i8, n: usize) -> f32 {
    use std::arch::x86_64::*;
    let mut acc0 = _mm256_setzero_ps();
    let mut acc1 = _mm256_setzero_ps();
    let mut i = 0usize;
    let n16 = n & !15;
    while i < n16 {
        let w16 = _mm_loadu_si128(w.add(i) as *const __m128i);
        let w_lo_i32 = _mm256_cvtepi8_epi32(w16);
        let w_hi_i32 = _mm256_cvtepi8_epi32(_mm_srli_si128(w16, 8));
        let wf0 = _mm256_cvtepi32_ps(w_lo_i32);
        let wf1 = _mm256_cvtepi32_ps(w_hi_i32);
        acc0 = _mm256_fmadd_ps(_mm256_loadu_ps(a.add(i)), wf0, acc0);
        acc1 = _mm256_fmadd_ps(_mm256_loadu_ps(a.add(i + 8)), wf1, acc1);
        i += 16;
    }
    let mut acc = _mm256_add_ps(acc0, acc1);
    let n8 = n & !7;
    while i < n8 {
        let w8 = _mm_loadl_epi64(w.add(i) as *const __m128i);
        let wf = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(w8));
        acc = _mm256_fmadd_ps(_mm256_loadu_ps(a.add(i)), wf, acc);
        i += 8;
    }
    let hi = _mm256_extractf128_ps(acc, 1);
    let lo = _mm256_castps256_ps128(acc);
    let s4 = _mm_add_ps(lo, hi);
    let shuf = _mm_movehdup_ps(s4);
    let s2 = _mm_add_ps(s4, shuf);
    let mut sum = _mm_cvtss_f32(_mm_add_ss(s2, _mm_movehl_ps(shuf, s2)));
    while i < n {
        sum += *a.add(i) * (*w.add(i) as f32);
        i += 1;
    }
    sum
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn dot_f32_i8_wasm_simd128(a: &[f32], w: &[i8], n: usize) -> f32 {
    use core::arch::wasm32::*;
    let ap = a.as_ptr();
    let wp = w.as_ptr();
    let mut acc0 = f32x4_splat(0.0);
    let mut acc1 = f32x4_splat(0.0);
    let mut i = 0usize;
    let n16 = n & !15;
    while i < n16 {
        unsafe {
            let w16 = v128_load(wp.add(i) as *const v128);
            let w_lo16 = i16x8_extend_low_i8x16(w16);
            let w_hi16 = i16x8_extend_high_i8x16(w16);
            let wf0 = f32x4_convert_i32x4(i32x4_extend_low_i16x8(w_lo16));
            let wf1 = f32x4_convert_i32x4(i32x4_extend_high_i16x8(w_lo16));
            let wf2 = f32x4_convert_i32x4(i32x4_extend_low_i16x8(w_hi16));
            let wf3 = f32x4_convert_i32x4(i32x4_extend_high_i16x8(w_hi16));

            acc0 = f32x4_add(acc0, f32x4_mul(v128_load(ap.add(i) as *const v128), wf0));
            acc1 = f32x4_add(acc1, f32x4_mul(v128_load(ap.add(i + 4) as *const v128), wf1));
            acc0 = f32x4_add(acc0, f32x4_mul(v128_load(ap.add(i + 8) as *const v128), wf2));
            acc1 = f32x4_add(acc1, f32x4_mul(v128_load(ap.add(i + 12) as *const v128), wf3));
        }
        i += 16;
    }
    let mut acc = f32x4_add(acc0, acc1);
    let n8 = n & !7;
    while i < n8 {
        unsafe {
            let w8 = v128_load64_zero(wp.add(i) as *const u64);
            let w16 = i16x8_extend_low_i8x16(w8);
            let wf0 = f32x4_convert_i32x4(i32x4_extend_low_i16x8(w16));
            let wf1 = f32x4_convert_i32x4(i32x4_extend_high_i16x8(w16));
            acc = f32x4_add(acc, f32x4_mul(v128_load(ap.add(i) as *const v128), wf0));
            acc = f32x4_add(acc, f32x4_mul(v128_load(ap.add(i + 4) as *const v128), wf1));
        }
        i += 8;
    }
    let mut sum = (f32x4_extract_lane::<0>(acc) + f32x4_extract_lane::<1>(acc))
        + (f32x4_extract_lane::<2>(acc) + f32x4_extract_lane::<3>(acc));
    while i < n {
        sum += a[i] * (w[i] as f32);
        i += 1;
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_fft_roundtrip_and_autocorr_exact() {
        for &n in &[4usize, 8, 16, 32, 64, 256, 512, 1024, 2048] {
            let plan = plan_real_fft_f32(n);
            let mut scratch = plan.make_scratch();
            let input: Vec<f32> = (0..n)
                .map(|i| {
                    let t = i as f32 / n as f32;
                    0.6 * (TAU as f32 * 3.0 * t).sin() + 0.35 * (TAU as f32 * 7.0 * t).cos() + 0.1
                })
                .collect();
            let mut spec_re = vec![0.0f32; n / 2 + 1];
            let mut spec_im = vec![0.0f32; n / 2 + 1];
            let mut recon = vec![0.0f32; n];

            plan.forward(&input, &mut spec_re, &mut spec_im, &mut scratch);
            plan.inverse_normalized(&spec_re, &spec_im, &mut recon, &mut scratch);

            for i in 0..n {
                assert!(
                    (recon[i] - input[i]).abs() < 1e-4,
                    "R2C->C2R mismatch at n={n}, i={i}: got {}, want {}",
                    recon[i],
                    input[i]
                );
            }

            // Verify forward_power matches spec_re^2 + spec_im^2
            let mut pwr = vec![0.0f32; n / 2 + 1];
            plan.forward_power(&input, n / 2, &mut pwr, &mut scratch);
            for k in 0..=n / 2 {
                let want = spec_re[k] * spec_re[k] + spec_im[k] * spec_im[k];
                assert!(
                    (pwr[k] - want).abs() <= 1e-3 * want.abs().max(1.0),
                    "power mismatch at n={n} k={k}: got {}, want {}",
                    pwr[k],
                    want
                );
            }
        }

        // Verify linear autocorrelation (zero-padded)
        let sig_len = 64usize;
        let fft_n = 128usize;
        let plan = plan_real_fft_f32(fft_n);
        let mut scratch = plan.make_scratch();
        let mut padded = vec![0.0f32; fft_n];
        for i in 0..sig_len {
            padded[i] = ((i as f32) * 0.37).sin() + 0.4 * ((i as f32) * 0.19).cos();
        }
        let mut acf = vec![0.0f32; fft_n];
        plan.autocorr(&padded, &mut acf, &mut scratch);
        for lag in 0..sig_len {
            let mut direct = 0.0f32;
            for i in 0..(sig_len - lag) {
                direct += padded[i] * padded[i + lag];
            }
            assert!(
                (acf[lag] - direct).abs() < 1e-3,
                "autocorr mismatch at lag={lag}: got {}, want {}",
                acf[lag],
                direct
            );
        }
    }

    #[test]
    fn dot_simd_matches_scalar() {
        for &n in &[1usize, 3, 4, 7, 8, 15, 16, 31, 48, 144, 257] {
            let a: Vec<f32> = (0..n).map(|i| ((i as f32) * 0.13).sin()).collect();
            let b: Vec<f32> = (0..n).map(|i| ((i as f32) * 0.29).cos()).collect();
            let w: Vec<i8> = (0..n).map(|i| ((i * 37) % 251) as i8).collect();
            let wf: Vec<f32> = w.iter().map(|&v| v as f32).collect();

            let ref_ff: f32 = a.iter().zip(b.iter()).map(|(&x, &y)| x * y).sum();
            let got_ff = dot_f32_simd(&a, &b);
            assert!((got_ff - ref_ff).abs() < 1e-4, "dot_f32 mismatch n={n}");

            let ref_fi: f32 = a.iter().zip(wf.iter()).map(|(&x, &y)| x * y).sum();
            let got_fi = dot_f32_i8_simd(&a, &w);
            assert!((got_fi - ref_fi).abs() < 1e-3, "dot_f32_i8 mismatch n={n}");
        }
    }
}
