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
    static COMPLEX_FFT_CACHE_F64: RefCell<HashMap<usize, Arc<Pow2ComplexFftF64>>> =
        RefCell::new(HashMap::new());
}

/// Precomputed power-of-two complex `f64` FFT plan (zero trig calls per frame, SIMD butterflies).
pub struct Pow2ComplexFftF64 {
    len: usize,
    bitrev: Vec<u32>,
    tw_re: Vec<f64>,
    tw_im: Vec<f64>,
}

impl Pow2ComplexFftF64 {
    pub fn new(len: usize) -> Self {
        assert!(len.is_power_of_two() && len >= 2, "FFT length must be power of two >= 2");
        let mut bitrev = vec![0u32; len];
        let bits = len.trailing_zeros();
        for (i, slot) in bitrev.iter_mut().enumerate() {
            *slot = (i as u32).reverse_bits() >> (32 - bits);
        }
        let mut tw_re = Vec::with_capacity(len.saturating_sub(1));
        let mut tw_im = Vec::with_capacity(len.saturating_sub(1));
        let mut half = 1usize;
        while half < len {
            let step_len = (half << 1) as f64;
            for k in 0..half {
                let ang = -TAU * (k as f64) / step_len;
                let (s, c) = ang.sin_cos();
                tw_re.push(c);
                tw_im.push(s);
            }
            half <<= 1;
        }
        Self {
            len,
            bitrev,
            tw_re,
            tw_im,
        }
    }

    pub fn process_forward_in_place(&self, re: &mut [f64], im: &mut [f64]) {
        let n = self.len;
        debug_assert!(re.len() >= n && im.len() >= n);
        for i in 0..n {
            let j = self.bitrev[i] as usize;
            if i < j {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        // Stage 1 (half = 1)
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
        if n == 2 {
            return;
        }
        // Stage 2 (half = 2)
        base = 0;
        while base < n {
            let ur0 = re[base];
            let ui0 = im[base];
            let vr0 = re[base + 2];
            let vi0 = im[base + 2];
            re[base] = ur0 + vr0;
            im[base] = ui0 + vi0;
            re[base + 2] = ur0 - vr0;
            im[base + 2] = ui0 - vi0;

            let ur1 = re[base + 1];
            let ui1 = im[base + 1];
            let tr1 = re[base + 3];
            let ti1 = im[base + 3];
            re[base + 1] = ur1 + ti1;
            im[base + 1] = ui1 - tr1;
            re[base + 3] = ur1 - ti1;
            im[base + 3] = ui1 + tr1;
            base += 4;
        }
        let mut half = 4usize;
        while half < n {
            let step = half << 1;
            let tw_off = half - 1;
            let twr = &self.tw_re[tw_off..tw_off + half];
            let twi = &self.tw_im[tw_off..tw_off + half];

            #[cfg(target_arch = "x86_64")]
            {
                if has_avx2_fma() {
                    // SAFETY: AVX2+FMA checked; half >= 4 and power-of-two.
                    unsafe {
                        butterfly_stage_f64_avx2(re, im, n, half, step, twr, twi);
                    }
                    half = step;
                    continue;
                }
                // SAFETY: SSE2 baseline on x86_64; half >= 4 and power-of-two.
                unsafe {
                    butterfly_stage_f64_sse2(re, im, n, half, step, twr, twi);
                }
                half = step;
                continue;
            }

            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            {
                butterfly_stage_f64_wasm_simd128(re, im, n, half, step, twr, twi);
                half = step;
                continue;
            }

            #[allow(unreachable_code)]
            {
                let mut b = 0usize;
                while b < n {
                    let (re_u, re_v) = re[b..b + step].split_at_mut(half);
                    let (im_u, im_v) = im[b..b + step].split_at_mut(half);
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
                    b += step;
                }
                half = step;
            }
        }
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
unsafe fn butterfly_stage_f64_avx2(
    re: &mut [f64],
    im: &mut [f64],
    n: usize,
    half: usize,
    step: usize,
    twr: &[f64],
    twi: &[f64],
) {
    use std::arch::x86_64::*;
    let rp = re.as_mut_ptr();
    let ip = im.as_mut_ptr();
    let wrp = twr.as_ptr();
    let wip = twi.as_ptr();
    let mut base = 0usize;
    while base < n {
        let mut k = 0usize;
        while k < half {
            let u = base + k;
            let v = u + half;
            let wr = _mm256_loadu_pd(wrp.add(k));
            let wi = _mm256_loadu_pd(wip.add(k));
            let xr = _mm256_loadu_pd(rp.add(v));
            let xi = _mm256_loadu_pd(ip.add(v));
            let ur = _mm256_loadu_pd(rp.add(u));
            let ui = _mm256_loadu_pd(ip.add(u));
            let vr = _mm256_fnmadd_pd(xi, wi, _mm256_mul_pd(xr, wr));
            let vi = _mm256_fmadd_pd(xr, wi, _mm256_mul_pd(xi, wr));
            _mm256_storeu_pd(rp.add(u), _mm256_add_pd(ur, vr));
            _mm256_storeu_pd(ip.add(u), _mm256_add_pd(ui, vi));
            _mm256_storeu_pd(rp.add(v), _mm256_sub_pd(ur, vr));
            _mm256_storeu_pd(ip.add(v), _mm256_sub_pd(ui, vi));
            k += 4;
        }
        base += step;
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn butterfly_stage_f64_sse2(
    re: &mut [f64],
    im: &mut [f64],
    n: usize,
    half: usize,
    step: usize,
    twr: &[f64],
    twi: &[f64],
) {
    use std::arch::x86_64::*;
    let rp = re.as_mut_ptr();
    let ip = im.as_mut_ptr();
    let wrp = twr.as_ptr();
    let wip = twi.as_ptr();
    let mut base = 0usize;
    while base < n {
        let mut k = 0usize;
        while k < half {
            let u = base + k;
            let v = u + half;
            let wr = _mm_loadu_pd(wrp.add(k));
            let wi = _mm_loadu_pd(wip.add(k));
            let xr = _mm_loadu_pd(rp.add(v));
            let xi = _mm_loadu_pd(ip.add(v));
            let ur = _mm_loadu_pd(rp.add(u));
            let ui = _mm_loadu_pd(ip.add(u));
            let vr = _mm_sub_pd(_mm_mul_pd(xr, wr), _mm_mul_pd(xi, wi));
            let vi = _mm_add_pd(_mm_mul_pd(xr, wi), _mm_mul_pd(xi, wr));
            _mm_storeu_pd(rp.add(u), _mm_add_pd(ur, vr));
            _mm_storeu_pd(ip.add(u), _mm_add_pd(ui, vi));
            _mm_storeu_pd(rp.add(v), _mm_sub_pd(ur, vr));
            _mm_storeu_pd(ip.add(v), _mm_sub_pd(ui, vi));
            k += 2;
        }
        base += step;
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn butterfly_stage_f64_wasm_simd128(
    re: &mut [f64],
    im: &mut [f64],
    n: usize,
    half: usize,
    step: usize,
    twr: &[f64],
    twi: &[f64],
) {
    use core::arch::wasm32::*;
    let rp = re.as_mut_ptr();
    let ip = im.as_mut_ptr();
    let wrp = twr.as_ptr();
    let wip = twi.as_ptr();
    let mut base = 0usize;
    while base < n {
        let mut k = 0usize;
        while k < half {
            let u = base + k;
            let v = u + half;
            unsafe {
                let wr = v128_load(wrp.add(k) as *const v128);
                let wi = v128_load(wip.add(k) as *const v128);
                let xr = v128_load(rp.add(v) as *const v128);
                let xi = v128_load(ip.add(v) as *const v128);
                let ur = v128_load(rp.add(u) as *const v128);
                let ui = v128_load(ip.add(u) as *const v128);
                let vr = f64x2_sub(f64x2_mul(xr, wr), f64x2_mul(xi, wi));
                let vi = f64x2_add(f64x2_mul(xr, wi), f64x2_mul(xi, wr));
                v128_store(rp.add(u) as *mut v128, f64x2_add(ur, vr));
                v128_store(ip.add(u) as *mut v128, f64x2_add(ui, vi));
                v128_store(rp.add(v) as *mut v128, f64x2_sub(ur, vr));
                v128_store(ip.add(v) as *mut v128, f64x2_sub(ui, vi));
            }
            k += 2;
        }
        base += step;
    }
}

/// Get or create a cached thread-local [`Pow2ComplexFftF64`] plan for power-of-two length `n >= 2`.
pub fn plan_complex_fft_f64(n: usize) -> Arc<Pow2ComplexFftF64> {
    COMPLEX_FFT_CACHE_F64.with(|cache| {
        let mut map = cache.borrow_mut();
        Arc::clone(map.entry(n).or_insert_with(|| Arc::new(Pow2ComplexFftF64::new(n))))
    })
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
    #[cfg(target_arch = "aarch64")]
    {
        if n >= 8 {
            // SAFETY: NEON is baseline on all aarch64 targets; n <= min(a.len(), b.len()).
            return unsafe { dot_f32_neon(a.as_ptr(), b.as_ptr(), n) };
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

#[cfg(target_arch = "aarch64")]
unsafe fn dot_f32_neon(a: *const f32, b: *const f32, n: usize) -> f32 {
    use std::arch::aarch64::*;
    let mut acc0 = vdupq_n_f32(0.0);
    let mut acc1 = vdupq_n_f32(0.0);
    let mut i = 0usize;
    let n8 = n & !7;
    while i < n8 {
        acc0 = vfmaq_f32(acc0, vld1q_f32(a.add(i)), vld1q_f32(b.add(i)));
        acc1 = vfmaq_f32(acc1, vld1q_f32(a.add(i + 4)), vld1q_f32(b.add(i + 4)));
        i += 8;
    }
    let mut acc = vaddq_f32(acc0, acc1);
    let n4 = n & !3;
    while i < n4 {
        acc = vfmaq_f32(acc, vld1q_f32(a.add(i)), vld1q_f32(b.add(i)));
        i += 4;
    }
    let mut sum = vaddvq_f32(acc);
    while i < n {
        sum += *a.add(i) * *b.add(i);
        i += 1;
    }
    sum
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
        if n >= 8 {
            // SAFETY: SSE2 is baseline on all x86_64 targets; n <= min(a.len(), w.len()).
            return unsafe { dot_f32_i8_sse2(a.as_ptr(), w.as_ptr(), n) };
        }
    }
    #[cfg(target_arch = "aarch64")]
    {
        if n >= 8 {
            // SAFETY: NEON is baseline on all aarch64 targets; n <= min(a.len(), w.len()).
            return unsafe { dot_f32_i8_neon(a.as_ptr(), w.as_ptr(), n) };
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
#[target_feature(enable = "sse2")]
unsafe fn dot_f32_i8_sse2(a: *const f32, w: *const i8, n: usize) -> f32 {
    use std::arch::x86_64::*;
    let mut acc0 = _mm_setzero_ps();
    let mut acc1 = _mm_setzero_ps();
    let mut i = 0usize;
    let n8 = n & !7;
    while i < n8 {
        let w8 = _mm_loadl_epi64(w.add(i) as *const __m128i);
        let w16 = _mm_srai_epi16(_mm_unpacklo_epi8(w8, w8), 8);
        let w_lo32 = _mm_srai_epi32(_mm_unpacklo_epi16(w16, w16), 16);
        let w_hi32 = _mm_srai_epi32(_mm_unpackhi_epi16(w16, w16), 16);
        let wf0 = _mm_cvtepi32_ps(w_lo32);
        let wf1 = _mm_cvtepi32_ps(w_hi32);
        acc0 = _mm_add_ps(acc0, _mm_mul_ps(_mm_loadu_ps(a.add(i)), wf0));
        acc1 = _mm_add_ps(acc1, _mm_mul_ps(_mm_loadu_ps(a.add(i + 4)), wf1));
        i += 8;
    }
    let acc = _mm_add_ps(acc0, acc1);
    let mut tmp = [0.0f32; 4];
    _mm_storeu_ps(tmp.as_mut_ptr(), acc);
    let mut sum = (tmp[0] + tmp[1]) + (tmp[2] + tmp[3]);
    while i < n {
        sum += *a.add(i) * (*w.add(i) as f32);
        i += 1;
    }
    sum
}

#[cfg(target_arch = "aarch64")]
unsafe fn dot_f32_i8_neon(a: *const f32, w: *const i8, n: usize) -> f32 {
    use std::arch::aarch64::*;
    let mut acc0 = vdupq_n_f32(0.0);
    let mut acc1 = vdupq_n_f32(0.0);
    let mut i = 0usize;
    let n16 = n & !15;
    while i < n16 {
        let w16 = vld1q_s8(w.add(i));
        let w_lo16 = vmovl_s8(vget_low_s8(w16));
        let w_hi16 = vmovl_s8(vget_high_s8(w16));
        let wf0 = vcvtq_f32_s32(vmovl_s16(vget_low_s16(w_lo16)));
        let wf1 = vcvtq_f32_s32(vmovl_s16(vget_high_s16(w_lo16)));
        let wf2 = vcvtq_f32_s32(vmovl_s16(vget_low_s16(w_hi16)));
        let wf3 = vcvtq_f32_s32(vmovl_s16(vget_high_s16(w_hi16)));
        acc0 = vfmaq_f32(acc0, vld1q_f32(a.add(i)), wf0);
        acc1 = vfmaq_f32(acc1, vld1q_f32(a.add(i + 4)), wf1);
        acc0 = vfmaq_f32(acc0, vld1q_f32(a.add(i + 8)), wf2);
        acc1 = vfmaq_f32(acc1, vld1q_f32(a.add(i + 12)), wf3);
        i += 16;
    }
    let mut acc = vaddq_f32(acc0, acc1);
    let n8 = n & !7;
    while i < n8 {
        let w8 = vld1_s8(w.add(i));
        let w16 = vmovl_s8(w8);
        let wf0 = vcvtq_f32_s32(vmovl_s16(vget_low_s16(w16)));
        let wf1 = vcvtq_f32_s32(vmovl_s16(vget_high_s16(w16)));
        acc = vfmaq_f32(acc, vld1q_f32(a.add(i)), wf0);
        acc = vfmaq_f32(acc, vld1q_f32(a.add(i + 4)), wf1);
        i += 8;
    }
    let mut sum = vaddvq_f32(acc);
    while i < n {
        sum += *a.add(i) * (*w.add(i) as f32);
        i += 1;
    }
    sum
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

/// 8-frame T-tiled `f32 x i8` dot product: loads & widens `w` ONCE per SIMD chunk and
/// multiplies against 8 input frame vectors simultaneously (cuts weight memory traffic ~8x).
#[inline]
pub(crate) fn dot8_f32_i8_simd(xs: [&[f32]; 8], w: &[i8]) -> [f32; 8] {
    let mut n = w.len();
    for x in &xs {
        n = n.min(x.len());
    }
    if n == 0 {
        return [0.0f32; 8];
    }
    let ptrs = [
        xs[0].as_ptr(),
        xs[1].as_ptr(),
        xs[2].as_ptr(),
        xs[3].as_ptr(),
        xs[4].as_ptr(),
        xs[5].as_ptr(),
        xs[6].as_ptr(),
        xs[7].as_ptr(),
    ];
    #[cfg(target_arch = "x86_64")]
    {
        if n >= 8 && has_avx2_fma() {
            // SAFETY: AVX2+FMA checked; n <= min(w.len(), xs[0..8].len()).
            return unsafe { dot8_f32_i8_avx2(ptrs, w.as_ptr(), n) };
        }
        if n >= 8 {
            // SAFETY: SSE2 is baseline on all x86_64 targets; n <= min(w.len(), xs[0..8].len()).
            return unsafe { dot8_f32_i8_sse2(ptrs, w.as_ptr(), n) };
        }
    }
    #[cfg(target_arch = "aarch64")]
    {
        if n >= 8 {
            // SAFETY: NEON is baseline on all aarch64 targets; n <= min(w.len(), xs[0..8].len()).
            return unsafe { dot8_f32_i8_neon(ptrs, w.as_ptr(), n) };
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if n >= 8 {
            return dot8_f32_i8_wasm_simd128(ptrs, w.as_ptr(), n);
        }
    }
    let _ = ptrs;
    let mut acc = [0.0f32; 8];
    for i in 0..n {
        let wf = w[i] as f32;
        acc[0] += xs[0][i] * wf;
        acc[1] += xs[1][i] * wf;
        acc[2] += xs[2][i] * wf;
        acc[3] += xs[3][i] * wf;
        acc[4] += xs[4][i] * wf;
        acc[5] += xs[5][i] * wf;
        acc[6] += xs[6][i] * wf;
        acc[7] += xs[7][i] * wf;
    }
    acc
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
unsafe fn hsum256_ps(acc: std::arch::x86_64::__m256) -> f32 {
    use std::arch::x86_64::*;
    let hi = _mm256_extractf128_ps(acc, 1);
    let lo = _mm256_castps256_ps128(acc);
    let s4 = _mm_add_ps(lo, hi);
    let shuf = _mm_movehdup_ps(s4);
    let s2 = _mm_add_ps(s4, shuf);
    _mm_cvtss_f32(_mm_add_ss(s2, _mm_movehl_ps(shuf, s2)))
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
unsafe fn dot8_f32_i8_avx2(xs: [*const f32; 8], w: *const i8, n: usize) -> [f32; 8] {
    use std::arch::x86_64::*;
    let mut a0 = _mm256_setzero_ps();
    let mut a1 = _mm256_setzero_ps();
    let mut a2 = _mm256_setzero_ps();
    let mut a3 = _mm256_setzero_ps();
    let mut a4 = _mm256_setzero_ps();
    let mut a5 = _mm256_setzero_ps();
    let mut a6 = _mm256_setzero_ps();
    let mut a7 = _mm256_setzero_ps();

    let mut i = 0usize;
    let n16 = n & !15;
    while i < n16 {
        let w16 = _mm_loadu_si128(w.add(i) as *const __m128i);
        let wf0 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(w16));
        let wf1 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_srli_si128(w16, 8)));

        a0 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[0].add(i)), wf0, a0);
        a1 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[1].add(i)), wf0, a1);
        a2 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[2].add(i)), wf0, a2);
        a3 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[3].add(i)), wf0, a3);
        a4 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[4].add(i)), wf0, a4);
        a5 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[5].add(i)), wf0, a5);
        a6 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[6].add(i)), wf0, a6);
        a7 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[7].add(i)), wf0, a7);

        a0 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[0].add(i + 8)), wf1, a0);
        a1 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[1].add(i + 8)), wf1, a1);
        a2 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[2].add(i + 8)), wf1, a2);
        a3 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[3].add(i + 8)), wf1, a3);
        a4 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[4].add(i + 8)), wf1, a4);
        a5 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[5].add(i + 8)), wf1, a5);
        a6 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[6].add(i + 8)), wf1, a6);
        a7 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[7].add(i + 8)), wf1, a7);
        i += 16;
    }
    let n8 = n & !7;
    while i < n8 {
        let w8 = _mm_loadl_epi64(w.add(i) as *const __m128i);
        let wf = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(w8));
        a0 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[0].add(i)), wf, a0);
        a1 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[1].add(i)), wf, a1);
        a2 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[2].add(i)), wf, a2);
        a3 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[3].add(i)), wf, a3);
        a4 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[4].add(i)), wf, a4);
        a5 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[5].add(i)), wf, a5);
        a6 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[6].add(i)), wf, a6);
        a7 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[7].add(i)), wf, a7);
        i += 8;
    }
    let mut out = [
        hsum256_ps(a0),
        hsum256_ps(a1),
        hsum256_ps(a2),
        hsum256_ps(a3),
        hsum256_ps(a4),
        hsum256_ps(a5),
        hsum256_ps(a6),
        hsum256_ps(a7),
    ];
    while i < n {
        let wf = *w.add(i) as f32;
        for b in 0..8 {
            out[b] += *xs[b].add(i) * wf;
        }
        i += 1;
    }
    out
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn hsum128_ps(acc: std::arch::x86_64::__m128) -> f32 {
    use std::arch::x86_64::*;
    let mut tmp = [0.0f32; 4];
    _mm_storeu_ps(tmp.as_mut_ptr(), acc);
    (tmp[0] + tmp[1]) + (tmp[2] + tmp[3])
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn dot8_f32_i8_sse2(xs: [*const f32; 8], w: *const i8, n: usize) -> [f32; 8] {
    use std::arch::x86_64::*;
    let mut a0 = _mm_setzero_ps();
    let mut a1 = _mm_setzero_ps();
    let mut a2 = _mm_setzero_ps();
    let mut a3 = _mm_setzero_ps();
    let mut a4 = _mm_setzero_ps();
    let mut a5 = _mm_setzero_ps();
    let mut a6 = _mm_setzero_ps();
    let mut a7 = _mm_setzero_ps();

    let mut i = 0usize;
    let n8 = n & !7;
    while i < n8 {
        let w8 = _mm_loadl_epi64(w.add(i) as *const __m128i);
        let w16 = _mm_srai_epi16(_mm_unpacklo_epi8(w8, w8), 8);
        let wf0 = _mm_cvtepi32_ps(_mm_srai_epi32(_mm_unpacklo_epi16(w16, w16), 16));
        let wf1 = _mm_cvtepi32_ps(_mm_srai_epi32(_mm_unpackhi_epi16(w16, w16), 16));

        a0 = _mm_add_ps(a0, _mm_mul_ps(_mm_loadu_ps(xs[0].add(i)), wf0));
        a1 = _mm_add_ps(a1, _mm_mul_ps(_mm_loadu_ps(xs[1].add(i)), wf0));
        a2 = _mm_add_ps(a2, _mm_mul_ps(_mm_loadu_ps(xs[2].add(i)), wf0));
        a3 = _mm_add_ps(a3, _mm_mul_ps(_mm_loadu_ps(xs[3].add(i)), wf0));
        a4 = _mm_add_ps(a4, _mm_mul_ps(_mm_loadu_ps(xs[4].add(i)), wf0));
        a5 = _mm_add_ps(a5, _mm_mul_ps(_mm_loadu_ps(xs[5].add(i)), wf0));
        a6 = _mm_add_ps(a6, _mm_mul_ps(_mm_loadu_ps(xs[6].add(i)), wf0));
        a7 = _mm_add_ps(a7, _mm_mul_ps(_mm_loadu_ps(xs[7].add(i)), wf0));

        a0 = _mm_add_ps(a0, _mm_mul_ps(_mm_loadu_ps(xs[0].add(i + 4)), wf1));
        a1 = _mm_add_ps(a1, _mm_mul_ps(_mm_loadu_ps(xs[1].add(i + 4)), wf1));
        a2 = _mm_add_ps(a2, _mm_mul_ps(_mm_loadu_ps(xs[2].add(i + 4)), wf1));
        a3 = _mm_add_ps(a3, _mm_mul_ps(_mm_loadu_ps(xs[3].add(i + 4)), wf1));
        a4 = _mm_add_ps(a4, _mm_mul_ps(_mm_loadu_ps(xs[4].add(i + 4)), wf1));
        a5 = _mm_add_ps(a5, _mm_mul_ps(_mm_loadu_ps(xs[5].add(i + 4)), wf1));
        a6 = _mm_add_ps(a6, _mm_mul_ps(_mm_loadu_ps(xs[6].add(i + 4)), wf1));
        a7 = _mm_add_ps(a7, _mm_mul_ps(_mm_loadu_ps(xs[7].add(i + 4)), wf1));
        i += 8;
    }
    let mut out = [
        hsum128_ps(a0),
        hsum128_ps(a1),
        hsum128_ps(a2),
        hsum128_ps(a3),
        hsum128_ps(a4),
        hsum128_ps(a5),
        hsum128_ps(a6),
        hsum128_ps(a7),
    ];
    while i < n {
        let wf = *w.add(i) as f32;
        for b in 0..8 {
            out[b] += *xs[b].add(i) * wf;
        }
        i += 1;
    }
    out
}

#[cfg(target_arch = "aarch64")]
unsafe fn dot8_f32_i8_neon(xs: [*const f32; 8], w: *const i8, n: usize) -> [f32; 8] {
    use std::arch::aarch64::*;
    let mut acc = [vdupq_n_f32(0.0); 8];
    let mut i = 0usize;
    let n16 = n & !15;
    while i < n16 {
        let w16 = vld1q_s8(w.add(i));
        let w_lo16 = vmovl_s8(vget_low_s8(w16));
        let w_hi16 = vmovl_s8(vget_high_s8(w16));
        let wf0 = vcvtq_f32_s32(vmovl_s16(vget_low_s16(w_lo16)));
        let wf1 = vcvtq_f32_s32(vmovl_s16(vget_high_s16(w_lo16)));
        let wf2 = vcvtq_f32_s32(vmovl_s16(vget_low_s16(w_hi16)));
        let wf3 = vcvtq_f32_s32(vmovl_s16(vget_high_s16(w_hi16)));
        for b in 0..8 {
            let xp = xs[b].add(i);
            acc[b] = vfmaq_f32(acc[b], vld1q_f32(xp), wf0);
            acc[b] = vfmaq_f32(acc[b], vld1q_f32(xp.add(4)), wf1);
            acc[b] = vfmaq_f32(acc[b], vld1q_f32(xp.add(8)), wf2);
            acc[b] = vfmaq_f32(acc[b], vld1q_f32(xp.add(12)), wf3);
        }
        i += 16;
    }
    let n8 = n & !7;
    while i < n8 {
        let w16 = vmovl_s8(vld1_s8(w.add(i)));
        let wf0 = vcvtq_f32_s32(vmovl_s16(vget_low_s16(w16)));
        let wf1 = vcvtq_f32_s32(vmovl_s16(vget_high_s16(w16)));
        for b in 0..8 {
            let xp = xs[b].add(i);
            acc[b] = vfmaq_f32(acc[b], vld1q_f32(xp), wf0);
            acc[b] = vfmaq_f32(acc[b], vld1q_f32(xp.add(4)), wf1);
        }
        i += 8;
    }
    let mut out = [0.0f32; 8];
    for b in 0..8 {
        out[b] = vaddvq_f32(acc[b]);
    }
    while i < n {
        let wf = *w.add(i) as f32;
        for b in 0..8 {
            out[b] += *xs[b].add(i) * wf;
        }
        i += 1;
    }
    out
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn dot8_f32_i8_wasm_simd128(xs: [*const f32; 8], wp: *const i8, n: usize) -> [f32; 8] {
    use core::arch::wasm32::*;
    let mut a0 = f32x4_splat(0.0);
    let mut a1 = f32x4_splat(0.0);
    let mut a2 = f32x4_splat(0.0);
    let mut a3 = f32x4_splat(0.0);
    let mut a4 = f32x4_splat(0.0);
    let mut a5 = f32x4_splat(0.0);
    let mut a6 = f32x4_splat(0.0);
    let mut a7 = f32x4_splat(0.0);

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

            macro_rules! mac4 {
                ($acc:ident, $idx:expr) => {
                    let xp = xs[$idx].add(i);
                    $acc = f32x4_add($acc, f32x4_mul(v128_load(xp as *const v128), wf0));
                    $acc = f32x4_add($acc, f32x4_mul(v128_load(xp.add(4) as *const v128), wf1));
                    $acc = f32x4_add($acc, f32x4_mul(v128_load(xp.add(8) as *const v128), wf2));
                    $acc = f32x4_add($acc, f32x4_mul(v128_load(xp.add(12) as *const v128), wf3));
                };
            }
            mac4!(a0, 0);
            mac4!(a1, 1);
            mac4!(a2, 2);
            mac4!(a3, 3);
            mac4!(a4, 4);
            mac4!(a5, 5);
            mac4!(a6, 6);
            mac4!(a7, 7);
        }
        i += 16;
    }
    let n8 = n & !7;
    while i < n8 {
        unsafe {
            let w8 = v128_load64_zero(wp.add(i) as *const u64);
            let w16 = i16x8_extend_low_i8x16(w8);
            let wf0 = f32x4_convert_i32x4(i32x4_extend_low_i16x8(w16));
            let wf1 = f32x4_convert_i32x4(i32x4_extend_high_i16x8(w16));
            macro_rules! mac2 {
                ($acc:ident, $idx:expr) => {
                    let xp = xs[$idx].add(i);
                    $acc = f32x4_add($acc, f32x4_mul(v128_load(xp as *const v128), wf0));
                    $acc = f32x4_add($acc, f32x4_mul(v128_load(xp.add(4) as *const v128), wf1));
                };
            }
            mac2!(a0, 0);
            mac2!(a1, 1);
            mac2!(a2, 2);
            mac2!(a3, 3);
            mac2!(a4, 4);
            mac2!(a5, 5);
            mac2!(a6, 6);
            mac2!(a7, 7);
        }
        i += 8;
    }
    let hsum = |v: v128| -> f32 {
        (f32x4_extract_lane::<0>(v) + f32x4_extract_lane::<1>(v))
            + (f32x4_extract_lane::<2>(v) + f32x4_extract_lane::<3>(v))
    };
    let mut out = [
        hsum(a0),
        hsum(a1),
        hsum(a2),
        hsum(a3),
        hsum(a4),
        hsum(a5),
        hsum(a6),
        hsum(a7),
    ];
    while i < n {
        unsafe {
            let wf = *wp.add(i) as f32;
            for b in 0..8 {
                out[b] += *xs[b].add(i) * wf;
            }
        }
        i += 1;
    }
    out
}

/// 8-frame T-tiled `f32 x f32` dot product (used for FP16-unpacked stem/heads in `tgnn_v3`).
#[inline]
pub(crate) fn dot8_f32_simd(xs: [&[f32]; 8], w: &[f32]) -> [f32; 8] {
    let mut n = w.len();
    for x in &xs {
        n = n.min(x.len());
    }
    if n == 0 {
        return [0.0f32; 8];
    }
    let ptrs = [
        xs[0].as_ptr(),
        xs[1].as_ptr(),
        xs[2].as_ptr(),
        xs[3].as_ptr(),
        xs[4].as_ptr(),
        xs[5].as_ptr(),
        xs[6].as_ptr(),
        xs[7].as_ptr(),
    ];
    #[cfg(target_arch = "x86_64")]
    {
        if n >= 8 && has_avx2_fma() {
            // SAFETY: AVX2+FMA checked; n <= min(w.len(), xs[0..8].len()).
            return unsafe { dot8_f32_avx2(ptrs, w.as_ptr(), n) };
        }
        if n >= 4 {
            // SAFETY: SSE2 baseline on x86_64; n <= min(w.len(), xs[0..8].len()).
            return unsafe { dot8_f32_sse2(ptrs, w.as_ptr(), n) };
        }
    }
    #[cfg(target_arch = "aarch64")]
    {
        if n >= 4 {
            // SAFETY: NEON baseline on aarch64; n <= min(w.len(), xs[0..8].len()).
            return unsafe { dot8_f32_neon(ptrs, w.as_ptr(), n) };
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if n >= 4 {
            return dot8_f32_wasm_simd128(ptrs, w.as_ptr(), n);
        }
    }
    let _ = ptrs;
    let mut acc = [0.0f32; 8];
    for i in 0..n {
        let wf = w[i];
        acc[0] += xs[0][i] * wf;
        acc[1] += xs[1][i] * wf;
        acc[2] += xs[2][i] * wf;
        acc[3] += xs[3][i] * wf;
        acc[4] += xs[4][i] * wf;
        acc[5] += xs[5][i] * wf;
        acc[6] += xs[6][i] * wf;
        acc[7] += xs[7][i] * wf;
    }
    acc
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
unsafe fn dot8_f32_avx2(xs: [*const f32; 8], w: *const f32, n: usize) -> [f32; 8] {
    use std::arch::x86_64::*;
    let mut a0 = _mm256_setzero_ps();
    let mut a1 = _mm256_setzero_ps();
    let mut a2 = _mm256_setzero_ps();
    let mut a3 = _mm256_setzero_ps();
    let mut a4 = _mm256_setzero_ps();
    let mut a5 = _mm256_setzero_ps();
    let mut a6 = _mm256_setzero_ps();
    let mut a7 = _mm256_setzero_ps();

    let mut i = 0usize;
    let n8 = n & !7;
    while i < n8 {
        let wv = _mm256_loadu_ps(w.add(i));
        a0 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[0].add(i)), wv, a0);
        a1 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[1].add(i)), wv, a1);
        a2 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[2].add(i)), wv, a2);
        a3 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[3].add(i)), wv, a3);
        a4 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[4].add(i)), wv, a4);
        a5 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[5].add(i)), wv, a5);
        a6 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[6].add(i)), wv, a6);
        a7 = _mm256_fmadd_ps(_mm256_loadu_ps(xs[7].add(i)), wv, a7);
        i += 8;
    }
    let mut out = [
        hsum256_ps(a0),
        hsum256_ps(a1),
        hsum256_ps(a2),
        hsum256_ps(a3),
        hsum256_ps(a4),
        hsum256_ps(a5),
        hsum256_ps(a6),
        hsum256_ps(a7),
    ];
    while i < n {
        let wf = *w.add(i);
        for b in 0..8 {
            out[b] += *xs[b].add(i) * wf;
        }
        i += 1;
    }
    out
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn dot8_f32_sse2(xs: [*const f32; 8], w: *const f32, n: usize) -> [f32; 8] {
    use std::arch::x86_64::*;
    let mut a0 = _mm_setzero_ps();
    let mut a1 = _mm_setzero_ps();
    let mut a2 = _mm_setzero_ps();
    let mut a3 = _mm_setzero_ps();
    let mut a4 = _mm_setzero_ps();
    let mut a5 = _mm_setzero_ps();
    let mut a6 = _mm_setzero_ps();
    let mut a7 = _mm_setzero_ps();

    let mut i = 0usize;
    let n4 = n & !3;
    while i < n4 {
        let wv = _mm_loadu_ps(w.add(i));
        a0 = _mm_add_ps(a0, _mm_mul_ps(_mm_loadu_ps(xs[0].add(i)), wv));
        a1 = _mm_add_ps(a1, _mm_mul_ps(_mm_loadu_ps(xs[1].add(i)), wv));
        a2 = _mm_add_ps(a2, _mm_mul_ps(_mm_loadu_ps(xs[2].add(i)), wv));
        a3 = _mm_add_ps(a3, _mm_mul_ps(_mm_loadu_ps(xs[3].add(i)), wv));
        a4 = _mm_add_ps(a4, _mm_mul_ps(_mm_loadu_ps(xs[4].add(i)), wv));
        a5 = _mm_add_ps(a5, _mm_mul_ps(_mm_loadu_ps(xs[5].add(i)), wv));
        a6 = _mm_add_ps(a6, _mm_mul_ps(_mm_loadu_ps(xs[6].add(i)), wv));
        a7 = _mm_add_ps(a7, _mm_mul_ps(_mm_loadu_ps(xs[7].add(i)), wv));
        i += 4;
    }
    let mut out = [
        hsum128_ps(a0),
        hsum128_ps(a1),
        hsum128_ps(a2),
        hsum128_ps(a3),
        hsum128_ps(a4),
        hsum128_ps(a5),
        hsum128_ps(a6),
        hsum128_ps(a7),
    ];
    while i < n {
        let wf = *w.add(i);
        for b in 0..8 {
            out[b] += *xs[b].add(i) * wf;
        }
        i += 1;
    }
    out
}

#[cfg(target_arch = "aarch64")]
unsafe fn dot8_f32_neon(xs: [*const f32; 8], w: *const f32, n: usize) -> [f32; 8] {
    use std::arch::aarch64::*;
    let mut acc = [vdupq_n_f32(0.0); 8];
    let mut i = 0usize;
    let n4 = n & !3;
    while i < n4 {
        let wv = vld1q_f32(w.add(i));
        for b in 0..8 {
            acc[b] = vfmaq_f32(acc[b], vld1q_f32(xs[b].add(i)), wv);
        }
        i += 4;
    }
    let mut out = [0.0f32; 8];
    for b in 0..8 {
        out[b] = vaddvq_f32(acc[b]);
    }
    while i < n {
        let wf = *w.add(i);
        for b in 0..8 {
            out[b] += *xs[b].add(i) * wf;
        }
        i += 1;
    }
    out
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn dot8_f32_wasm_simd128(xs: [*const f32; 8], wp: *const f32, n: usize) -> [f32; 8] {
    use core::arch::wasm32::*;
    let mut a0 = f32x4_splat(0.0);
    let mut a1 = f32x4_splat(0.0);
    let mut a2 = f32x4_splat(0.0);
    let mut a3 = f32x4_splat(0.0);
    let mut a4 = f32x4_splat(0.0);
    let mut a5 = f32x4_splat(0.0);
    let mut a6 = f32x4_splat(0.0);
    let mut a7 = f32x4_splat(0.0);

    let mut i = 0usize;
    let n4 = n & !3;
    while i < n4 {
        unsafe {
            let wv = v128_load(wp.add(i) as *const v128);
            a0 = f32x4_add(a0, f32x4_mul(v128_load(xs[0].add(i) as *const v128), wv));
            a1 = f32x4_add(a1, f32x4_mul(v128_load(xs[1].add(i) as *const v128), wv));
            a2 = f32x4_add(a2, f32x4_mul(v128_load(xs[2].add(i) as *const v128), wv));
            a3 = f32x4_add(a3, f32x4_mul(v128_load(xs[3].add(i) as *const v128), wv));
            a4 = f32x4_add(a4, f32x4_mul(v128_load(xs[4].add(i) as *const v128), wv));
            a5 = f32x4_add(a5, f32x4_mul(v128_load(xs[5].add(i) as *const v128), wv));
            a6 = f32x4_add(a6, f32x4_mul(v128_load(xs[6].add(i) as *const v128), wv));
            a7 = f32x4_add(a7, f32x4_mul(v128_load(xs[7].add(i) as *const v128), wv));
        }
        i += 4;
    }
    let hsum = |v: v128| -> f32 {
        (f32x4_extract_lane::<0>(v) + f32x4_extract_lane::<1>(v))
            + (f32x4_extract_lane::<2>(v) + f32x4_extract_lane::<3>(v))
    };
    let mut out = [
        hsum(a0),
        hsum(a1),
        hsum(a2),
        hsum(a3),
        hsum(a4),
        hsum(a5),
        hsum(a6),
        hsum(a7),
    ];
    while i < n {
        unsafe {
            let wf = *wp.add(i);
            for b in 0..8 {
                out[b] += *xs[b].add(i) * wf;
            }
        }
        i += 1;
    }
    out
}

/// Bounded native worker thread budget for `#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]`.
#[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
#[inline]
pub(crate) fn native_worker_budget() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .clamp(1, 16)
}

/// Weight-stationary serial `B=8` / `4x3` register-blocked GEMM:
/// keeps a weight block `w_i8[ob..ob_end]` (~12 KB) resident in L1 cache across multiple
/// time tiles, using 4-frame x 3-output-channel register blocking on AVX2+FMA to reduce
/// L1 input load pressure by 3x and eliminate per-tile runtime dispatch overhead.
#[allow(clippy::too_many_arguments)]
pub(crate) fn gemm_i8_ws_f32<F: Fn(f32) -> f32>(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_in: usize,
    c_out: usize,
    w_i8: &[i8],
    scales: &[f32],
    biases: &[f32],
    act_fn: &F,
) {
    #[cfg(target_arch = "x86_64")]
    {
        if c_in >= 8 && t_len >= 4 && c_out >= 3 && has_avx2_fma() {
            // SAFETY: AVX2+FMA checked; slice lengths validated by assertions below.
            unsafe {
                gemm_i8_ws_f32_avx2(inp, out, t_len, c_in, c_out, w_i8, scales, biases, act_fn);
            }
            return;
        }
    }
    gemm_i8_ws_f32_fallback(inp, out, t_len, c_in, c_out, w_i8, scales, biases, act_fn);
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
#[allow(clippy::too_many_arguments)]
unsafe fn gemm_i8_ws_f32_avx2<F: Fn(f32) -> f32>(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_in: usize,
    c_out: usize,
    w_i8: &[i8],
    scales: &[f32],
    biases: &[f32],
    act_fn: &F,
) {
    use std::arch::x86_64::*;
    assert!(inp.len() >= t_len * c_in);
    assert!(out.len() >= t_len * c_out);
    assert!(w_i8.len() >= c_out * c_in);
    assert!(scales.len() >= c_out);
    assert!(biases.len() >= c_out);

    const T_MACRO: usize = 256;
    // Choose oc_blk as a multiple of 3 so 4x3 inner loop has minimal remainder per block.
    let raw_oc = (12_288 / c_in.max(1)).clamp(18, 66);
    let oc_blk = (raw_oc / 3) * 3;
    let t4 = t_len & !3;
    let k8 = c_in & !7;
    let inp_p = inp.as_ptr();
    let w_p = w_i8.as_ptr();
    let out_p = out.as_mut_ptr();

    let mut tb = 0usize;
    while tb < t4 {
        let tb_end = (tb + T_MACRO).min(t4);
        let mut ob = 0usize;
        while ob < c_out {
            let ob_end = (ob + oc_blk).min(c_out);
            let mut o = ob;
            while o + 3 <= ob_end {
                let w0 = w_p.add(o * c_in);
                let w1 = w_p.add((o + 1) * c_in);
                let w2 = w_p.add((o + 2) * c_in);
                let sc0 = *scales.get_unchecked(o);
                let bi0 = *biases.get_unchecked(o);
                let sc1 = *scales.get_unchecked(o + 1);
                let bi1 = *biases.get_unchecked(o + 1);
                let sc2 = *scales.get_unchecked(o + 2);
                let bi2 = *biases.get_unchecked(o + 2);

                let mut t = tb;
                while t < tb_end {
                    let x0 = inp_p.add(t * c_in);
                    let x1 = inp_p.add((t + 1) * c_in);
                    let x2 = inp_p.add((t + 2) * c_in);
                    let x3 = inp_p.add((t + 3) * c_in);

                    let mut a00 = _mm256_setzero_ps();
                    let mut a01 = _mm256_setzero_ps();
                    let mut a02 = _mm256_setzero_ps();
                    let mut a03 = _mm256_setzero_ps();
                    let mut a10 = _mm256_setzero_ps();
                    let mut a11 = _mm256_setzero_ps();
                    let mut a12 = _mm256_setzero_ps();
                    let mut a13 = _mm256_setzero_ps();
                    let mut a20 = _mm256_setzero_ps();
                    let mut a21 = _mm256_setzero_ps();
                    let mut a22 = _mm256_setzero_ps();
                    let mut a23 = _mm256_setzero_ps();

                    let mut i = 0usize;
                    while i < k8 {
                        let wf0 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64(
                            w0.add(i) as *const __m128i,
                        )));
                        let wf1 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64(
                            w1.add(i) as *const __m128i,
                        )));
                        let wf2 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64(
                            w2.add(i) as *const __m128i,
                        )));

                        let xv0 = _mm256_loadu_ps(x0.add(i));
                        a00 = _mm256_fmadd_ps(xv0, wf0, a00);
                        a10 = _mm256_fmadd_ps(xv0, wf1, a10);
                        a20 = _mm256_fmadd_ps(xv0, wf2, a20);

                        let xv1 = _mm256_loadu_ps(x1.add(i));
                        a01 = _mm256_fmadd_ps(xv1, wf0, a01);
                        a11 = _mm256_fmadd_ps(xv1, wf1, a11);
                        a21 = _mm256_fmadd_ps(xv1, wf2, a21);

                        let xv2 = _mm256_loadu_ps(x2.add(i));
                        a02 = _mm256_fmadd_ps(xv2, wf0, a02);
                        a12 = _mm256_fmadd_ps(xv2, wf1, a12);
                        a22 = _mm256_fmadd_ps(xv2, wf2, a22);

                        let xv3 = _mm256_loadu_ps(x3.add(i));
                        a03 = _mm256_fmadd_ps(xv3, wf0, a03);
                        a13 = _mm256_fmadd_ps(xv3, wf1, a13);
                        a23 = _mm256_fmadd_ps(xv3, wf2, a23);

                        i += 8;
                    }

                    let mut s0 = [
                        hsum256_ps(a00),
                        hsum256_ps(a01),
                        hsum256_ps(a02),
                        hsum256_ps(a03),
                    ];
                    let mut s1 = [
                        hsum256_ps(a10),
                        hsum256_ps(a11),
                        hsum256_ps(a12),
                        hsum256_ps(a13),
                    ];
                    let mut s2 = [
                        hsum256_ps(a20),
                        hsum256_ps(a21),
                        hsum256_ps(a22),
                        hsum256_ps(a23),
                    ];
                    while i < c_in {
                        let fw0 = *w0.add(i) as f32;
                        let fw1 = *w1.add(i) as f32;
                        let fw2 = *w2.add(i) as f32;
                        let v0 = *x0.add(i);
                        let v1 = *x1.add(i);
                        let v2 = *x2.add(i);
                        let v3 = *x3.add(i);
                        s0[0] += v0 * fw0;
                        s0[1] += v1 * fw0;
                        s0[2] += v2 * fw0;
                        s0[3] += v3 * fw0;
                        s1[0] += v0 * fw1;
                        s1[1] += v1 * fw1;
                        s1[2] += v2 * fw1;
                        s1[3] += v3 * fw1;
                        s2[0] += v0 * fw2;
                        s2[1] += v1 * fw2;
                        s2[2] += v2 * fw2;
                        s2[3] += v3 * fw2;
                        i += 1;
                    }

                    for b in 0..4 {
                        let base = (t + b) * c_out + o;
                        *out_p.add(base) = act_fn(s0[b] * sc0 + bi0);
                        *out_p.add(base + 1) = act_fn(s1[b] * sc1 + bi1);
                        *out_p.add(base + 2) = act_fn(s2[b] * sc2 + bi2);
                    }
                    t += 4;
                }
                o += 3;
            }
            while o < ob_end {
                let w0 = w_p.add(o * c_in);
                let sc0 = *scales.get_unchecked(o);
                let bi0 = *biases.get_unchecked(o);
                let mut t = tb;
                while t < tb_end {
                    let x0 = inp_p.add(t * c_in);
                    let x1 = inp_p.add((t + 1) * c_in);
                    let x2 = inp_p.add((t + 2) * c_in);
                    let x3 = inp_p.add((t + 3) * c_in);
                    let mut a0 = _mm256_setzero_ps();
                    let mut a1 = _mm256_setzero_ps();
                    let mut a2 = _mm256_setzero_ps();
                    let mut a3 = _mm256_setzero_ps();
                    let mut i = 0usize;
                    while i < k8 {
                        let wf = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64(
                            w0.add(i) as *const __m128i,
                        )));
                        a0 = _mm256_fmadd_ps(_mm256_loadu_ps(x0.add(i)), wf, a0);
                        a1 = _mm256_fmadd_ps(_mm256_loadu_ps(x1.add(i)), wf, a1);
                        a2 = _mm256_fmadd_ps(_mm256_loadu_ps(x2.add(i)), wf, a2);
                        a3 = _mm256_fmadd_ps(_mm256_loadu_ps(x3.add(i)), wf, a3);
                        i += 8;
                    }
                    let mut s = [
                        hsum256_ps(a0),
                        hsum256_ps(a1),
                        hsum256_ps(a2),
                        hsum256_ps(a3),
                    ];
                    while i < c_in {
                        let fw = *w0.add(i) as f32;
                        s[0] += *x0.add(i) * fw;
                        s[1] += *x1.add(i) * fw;
                        s[2] += *x2.add(i) * fw;
                        s[3] += *x3.add(i) * fw;
                        i += 1;
                    }
                    for b in 0..4 {
                        *out_p.add((t + b) * c_out + o) = act_fn(s[b] * sc0 + bi0);
                    }
                    t += 4;
                }
                o += 1;
            }
            ob = ob_end;
        }
        tb = tb_end;
    }

    for t in t4..t_len {
        let x = inp_p.add(t * c_in);
        for o in 0..c_out {
            let acc = dot_f32_i8_avx2(x, w_p.add(o * c_in), c_in);
            *out_p.add(t * c_out + o) =
                act_fn(acc * *scales.get_unchecked(o) + *biases.get_unchecked(o));
        }
    }
}

/// Weight-stationary `f64`-output GEMM for hoisted BiGRU `GI = X @ W_ih^T * sc + bi`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn gemm_i8_ws_f64(
    inp: &[f32],
    out: &mut [f64],
    t_len: usize,
    c_in: usize,
    c_out: usize,
    w_i8: &[i8],
    scales: &[f32],
    biases: &[f32],
) {
    #[cfg(target_arch = "x86_64")]
    {
        if c_in >= 8 && t_len >= 4 && c_out >= 3 && has_avx2_fma() {
            // SAFETY: AVX2+FMA checked; slice lengths validated inside.
            unsafe {
                gemm_i8_ws_f64_avx2(inp, out, t_len, c_in, c_out, w_i8, scales, biases);
            }
            return;
        }
    }
    const T_MACRO: usize = 256;
    let oc_blk = (12_288 / c_in.max(1)).clamp(16, 64);
    let t8 = t_len & !7;
    let mut tb = 0usize;
    while tb < t8 {
        let tb_end = (tb + T_MACRO).min(t8);
        let mut ob = 0usize;
        while ob < c_out {
            let ob_end = (ob + oc_blk).min(c_out);
            let mut t = tb;
            while t < tb_end {
                let xs = [
                    &inp[t * c_in..(t + 1) * c_in],
                    &inp[(t + 1) * c_in..(t + 2) * c_in],
                    &inp[(t + 2) * c_in..(t + 3) * c_in],
                    &inp[(t + 3) * c_in..(t + 4) * c_in],
                    &inp[(t + 4) * c_in..(t + 5) * c_in],
                    &inp[(t + 5) * c_in..(t + 6) * c_in],
                    &inp[(t + 6) * c_in..(t + 7) * c_in],
                    &inp[(t + 7) * c_in..(t + 8) * c_in],
                ];
                for o in ob..ob_end {
                    let w_row = &w_i8[o * c_in..(o + 1) * c_in];
                    let accs = dot8_f32_i8_simd(xs, w_row);
                    let sc = scales[o] as f64;
                    let bi = biases[o] as f64;
                    for b in 0..8 {
                        out[(t + b) * c_out + o] = (accs[b] as f64) * sc + bi;
                    }
                }
                t += 8;
            }
            ob = ob_end;
        }
        tb = tb_end;
    }
    for t in t8..t_len {
        let x = &inp[t * c_in..(t + 1) * c_in];
        let y = &mut out[t * c_out..(t + 1) * c_out];
        for o in 0..c_out {
            let w_row = &w_i8[o * c_in..(o + 1) * c_in];
            let acc = dot_f32_i8_simd(x, w_row) as f64;
            y[o] = acc * (scales[o] as f64) + (biases[o] as f64);
        }
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
#[allow(clippy::too_many_arguments)]
unsafe fn gemm_i8_ws_f64_avx2(
    inp: &[f32],
    out: &mut [f64],
    t_len: usize,
    c_in: usize,
    c_out: usize,
    w_i8: &[i8],
    scales: &[f32],
    biases: &[f32],
) {
    use std::arch::x86_64::*;
    assert!(inp.len() >= t_len * c_in);
    assert!(out.len() >= t_len * c_out);
    assert!(w_i8.len() >= c_out * c_in);
    assert!(scales.len() >= c_out);
    assert!(biases.len() >= c_out);

    const T_MACRO: usize = 256;
    let raw_oc = (12_288 / c_in.max(1)).clamp(18, 66);
    let oc_blk = (raw_oc / 3) * 3;
    let t4 = t_len & !3;
    let k8 = c_in & !7;
    let inp_p = inp.as_ptr();
    let w_p = w_i8.as_ptr();
    let out_p = out.as_mut_ptr();

    let mut tb = 0usize;
    while tb < t4 {
        let tb_end = (tb + T_MACRO).min(t4);
        let mut ob = 0usize;
        while ob < c_out {
            let ob_end = (ob + oc_blk).min(c_out);
            let mut o = ob;
            while o + 3 <= ob_end {
                let w0 = w_p.add(o * c_in);
                let w1 = w_p.add((o + 1) * c_in);
                let w2 = w_p.add((o + 2) * c_in);
                let sc0 = *scales.get_unchecked(o) as f64;
                let bi0 = *biases.get_unchecked(o) as f64;
                let sc1 = *scales.get_unchecked(o + 1) as f64;
                let bi1 = *biases.get_unchecked(o + 1) as f64;
                let sc2 = *scales.get_unchecked(o + 2) as f64;
                let bi2 = *biases.get_unchecked(o + 2) as f64;

                let mut t = tb;
                while t < tb_end {
                    let x0 = inp_p.add(t * c_in);
                    let x1 = inp_p.add((t + 1) * c_in);
                    let x2 = inp_p.add((t + 2) * c_in);
                    let x3 = inp_p.add((t + 3) * c_in);

                    let mut a00 = _mm256_setzero_ps();
                    let mut a01 = _mm256_setzero_ps();
                    let mut a02 = _mm256_setzero_ps();
                    let mut a03 = _mm256_setzero_ps();
                    let mut a10 = _mm256_setzero_ps();
                    let mut a11 = _mm256_setzero_ps();
                    let mut a12 = _mm256_setzero_ps();
                    let mut a13 = _mm256_setzero_ps();
                    let mut a20 = _mm256_setzero_ps();
                    let mut a21 = _mm256_setzero_ps();
                    let mut a22 = _mm256_setzero_ps();
                    let mut a23 = _mm256_setzero_ps();

                    let mut i = 0usize;
                    while i < k8 {
                        let wf0 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64(
                            w0.add(i) as *const __m128i,
                        )));
                        let wf1 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64(
                            w1.add(i) as *const __m128i,
                        )));
                        let wf2 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64(
                            w2.add(i) as *const __m128i,
                        )));

                        let xv0 = _mm256_loadu_ps(x0.add(i));
                        a00 = _mm256_fmadd_ps(xv0, wf0, a00);
                        a10 = _mm256_fmadd_ps(xv0, wf1, a10);
                        a20 = _mm256_fmadd_ps(xv0, wf2, a20);

                        let xv1 = _mm256_loadu_ps(x1.add(i));
                        a01 = _mm256_fmadd_ps(xv1, wf0, a01);
                        a11 = _mm256_fmadd_ps(xv1, wf1, a11);
                        a21 = _mm256_fmadd_ps(xv1, wf2, a21);

                        let xv2 = _mm256_loadu_ps(x2.add(i));
                        a02 = _mm256_fmadd_ps(xv2, wf0, a02);
                        a12 = _mm256_fmadd_ps(xv2, wf1, a12);
                        a22 = _mm256_fmadd_ps(xv2, wf2, a22);

                        let xv3 = _mm256_loadu_ps(x3.add(i));
                        a03 = _mm256_fmadd_ps(xv3, wf0, a03);
                        a13 = _mm256_fmadd_ps(xv3, wf1, a13);
                        a23 = _mm256_fmadd_ps(xv3, wf2, a23);

                        i += 8;
                    }

                    let mut s0 = [
                        hsum256_ps(a00),
                        hsum256_ps(a01),
                        hsum256_ps(a02),
                        hsum256_ps(a03),
                    ];
                    let mut s1 = [
                        hsum256_ps(a10),
                        hsum256_ps(a11),
                        hsum256_ps(a12),
                        hsum256_ps(a13),
                    ];
                    let mut s2 = [
                        hsum256_ps(a20),
                        hsum256_ps(a21),
                        hsum256_ps(a22),
                        hsum256_ps(a23),
                    ];
                    while i < c_in {
                        let fw0 = *w0.add(i) as f32;
                        let fw1 = *w1.add(i) as f32;
                        let fw2 = *w2.add(i) as f32;
                        let v0 = *x0.add(i);
                        let v1 = *x1.add(i);
                        let v2 = *x2.add(i);
                        let v3 = *x3.add(i);
                        s0[0] += v0 * fw0;
                        s0[1] += v1 * fw0;
                        s0[2] += v2 * fw0;
                        s0[3] += v3 * fw0;
                        s1[0] += v0 * fw1;
                        s1[1] += v1 * fw1;
                        s1[2] += v2 * fw1;
                        s1[3] += v3 * fw1;
                        s2[0] += v0 * fw2;
                        s2[1] += v1 * fw2;
                        s2[2] += v2 * fw2;
                        s2[3] += v3 * fw2;
                        i += 1;
                    }

                    for b in 0..4 {
                        let base = (t + b) * c_out + o;
                        *out_p.add(base) = (s0[b] as f64) * sc0 + bi0;
                        *out_p.add(base + 1) = (s1[b] as f64) * sc1 + bi1;
                        *out_p.add(base + 2) = (s2[b] as f64) * sc2 + bi2;
                    }
                    t += 4;
                }
                o += 3;
            }
            while o < ob_end {
                let w0 = w_p.add(o * c_in);
                let sc0 = *scales.get_unchecked(o) as f64;
                let bi0 = *biases.get_unchecked(o) as f64;
                let mut t = tb;
                while t < tb_end {
                    let x0 = inp_p.add(t * c_in);
                    let x1 = inp_p.add((t + 1) * c_in);
                    let x2 = inp_p.add((t + 2) * c_in);
                    let x3 = inp_p.add((t + 3) * c_in);
                    let mut a0 = _mm256_setzero_ps();
                    let mut a1 = _mm256_setzero_ps();
                    let mut a2 = _mm256_setzero_ps();
                    let mut a3 = _mm256_setzero_ps();
                    let mut i = 0usize;
                    while i < k8 {
                        let wf = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64(
                            w0.add(i) as *const __m128i,
                        )));
                        a0 = _mm256_fmadd_ps(_mm256_loadu_ps(x0.add(i)), wf, a0);
                        a1 = _mm256_fmadd_ps(_mm256_loadu_ps(x1.add(i)), wf, a1);
                        a2 = _mm256_fmadd_ps(_mm256_loadu_ps(x2.add(i)), wf, a2);
                        a3 = _mm256_fmadd_ps(_mm256_loadu_ps(x3.add(i)), wf, a3);
                        i += 8;
                    }
                    let mut s = [
                        hsum256_ps(a0),
                        hsum256_ps(a1),
                        hsum256_ps(a2),
                        hsum256_ps(a3),
                    ];
                    while i < c_in {
                        let fw = *w0.add(i) as f32;
                        s[0] += *x0.add(i) * fw;
                        s[1] += *x1.add(i) * fw;
                        s[2] += *x2.add(i) * fw;
                        s[3] += *x3.add(i) * fw;
                        i += 1;
                    }
                    for b in 0..4 {
                        *out_p.add((t + b) * c_out + o) = (s[b] as f64) * sc0 + bi0;
                    }
                    t += 4;
                }
                o += 1;
            }
            ob = ob_end;
        }
        tb = tb_end;
    }

    for t in t4..t_len {
        let x = inp_p.add(t * c_in);
        for o in 0..c_out {
            let acc = dot_f32_i8_avx2(x, w_p.add(o * c_in), c_in) as f64;
            *out_p.add(t * c_out + o) =
                acc * (*scales.get_unchecked(o) as f64) + (*biases.get_unchecked(o) as f64);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn gemm_i8_ws_f32_fallback<F: Fn(f32) -> f32>(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_in: usize,
    c_out: usize,
    w_i8: &[i8],
    scales: &[f32],
    biases: &[f32],
    act_fn: &F,
) {
    const T_MACRO: usize = 256;
    let oc_blk = (12_288 / c_in.max(1)).clamp(16, 64);
    let t8 = t_len & !7;
    let mut tb = 0usize;
    while tb < t8 {
        let tb_end = (tb + T_MACRO).min(t8);
        let mut ob = 0usize;
        while ob < c_out {
            let ob_end = (ob + oc_blk).min(c_out);
            let mut t = tb;
            while t < tb_end {
                let xs = [
                    &inp[t * c_in..(t + 1) * c_in],
                    &inp[(t + 1) * c_in..(t + 2) * c_in],
                    &inp[(t + 2) * c_in..(t + 3) * c_in],
                    &inp[(t + 3) * c_in..(t + 4) * c_in],
                    &inp[(t + 4) * c_in..(t + 5) * c_in],
                    &inp[(t + 5) * c_in..(t + 6) * c_in],
                    &inp[(t + 6) * c_in..(t + 7) * c_in],
                    &inp[(t + 7) * c_in..(t + 8) * c_in],
                ];
                for o in ob..ob_end {
                    let w_row = &w_i8[o * c_in..(o + 1) * c_in];
                    let accs = dot8_f32_i8_simd(xs, w_row);
                    let sc = scales[o];
                    let bi = biases[o];
                    for b in 0..8 {
                        out[(t + b) * c_out + o] = act_fn(accs[b] * sc + bi);
                    }
                }
                t += 8;
            }
            ob = ob_end;
        }
        tb = tb_end;
    }
    let mut t = t8;
    while t < t_len {
        let x = &inp[t * c_in..(t + 1) * c_in];
        let y = &mut out[t * c_out..(t + 1) * c_out];
        for o in 0..c_out {
            let w_row = &w_i8[o * c_in..(o + 1) * c_in];
            let acc = dot_f32_i8_simd(x, w_row);
            y[o] = act_fn(acc * scales[o] + biases[o]);
        }
        t += 1;
    }
}

#[allow(clippy::too_many_arguments)]
fn matmul_f32_i8_tiled8_serial<F: Fn(f32) -> f32>(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_in: usize,
    c_out: usize,
    w_i8: &[i8],
    scales: &[f32],
    biases: &[f32],
    act_fn: &F,
) {
    gemm_i8_ws_f32(inp, out, t_len, c_in, c_out, w_i8, scales, biases, act_fn);
}

/// High-level `B=8` T-tiled weight-stationary GEMM:
/// `out[t, o] = act(dot(inp[t], w_i8[o]) * scales[o] + biases[o])`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn matmul_f32_i8_tiled8<F: Fn(f32) -> f32 + Sync>(
    inp: &[f32],
    out: &mut [f32],
    t_len: usize,
    c_in: usize,
    c_out: usize,
    w_i8: &[i8],
    scales: &[f32],
    biases: &[f32],
    act_fn: F,
) {
    #[cfg(all(feature = "parallel", not(target_arch = "wasm32")))]
    {
        let work = t_len.saturating_mul(c_in).saturating_mul(c_out);
        let n_workers = native_worker_budget();
        if n_workers >= 2 && t_len >= 64 && work >= 1_500_000 {
            let frames_per_worker = ((t_len.div_ceil(n_workers) + 7) & !7).max(64);
            let out_chunk_elems = frames_per_worker * c_out;
            let act_ref = &act_fn;
            std::thread::scope(|s| {
                let mut chunks = out.chunks_mut(out_chunk_elems).enumerate();
                let first = chunks.next();
                for (idx, out_chunk) in chunks {
                    let t_start = idx * frames_per_worker;
                    let chunk_frames = out_chunk.len() / c_out;
                    let inp_chunk = &inp[t_start * c_in..(t_start + chunk_frames) * c_in];
                    s.spawn(move || {
                        matmul_f32_i8_tiled8_serial(
                            inp_chunk,
                            out_chunk,
                            chunk_frames,
                            c_in,
                            c_out,
                            w_i8,
                            scales,
                            biases,
                            act_ref,
                        );
                    });
                }
                if let Some((_, out_chunk)) = first {
                    let chunk_frames = out_chunk.len() / c_out;
                    let inp_chunk = &inp[..chunk_frames * c_in];
                    matmul_f32_i8_tiled8_serial(
                        inp_chunk,
                        out_chunk,
                        chunk_frames,
                        c_in,
                        c_out,
                        w_i8,
                        scales,
                        biases,
                        act_ref,
                    );
                }
            });
            return;
        }
    }
    matmul_f32_i8_tiled8_serial(inp, out, t_len, c_in, c_out, w_i8, scales, biases, &act_fn);
}

// =========================================================================
// Vectorized Elementwise FMA across Channels (Depthwise Conv1d)
// =========================================================================

/// Vectorized channel-wise FMA: `acc[ch] += x[ch] * (w[ch] as f32)` for `ch in 0..n`.
#[inline]
pub(crate) fn fma_slice_f32_i8_simd(acc: &mut [f32], x: &[f32], w: &[i8]) {
    let n = acc.len().min(x.len()).min(w.len());
    #[cfg(target_arch = "x86_64")]
    {
        if n >= 8 && has_avx2_fma() {
            // SAFETY: AVX2+FMA checked; n <= min(acc.len(), x.len(), w.len()).
            unsafe { fma_slice_f32_i8_avx2(acc.as_mut_ptr(), x.as_ptr(), w.as_ptr(), n) };
            return;
        }
        if n >= 8 {
            // SAFETY: SSE2 is baseline on x86_64; n <= min(acc.len(), x.len(), w.len()).
            unsafe { fma_slice_f32_i8_sse2(acc.as_mut_ptr(), x.as_ptr(), w.as_ptr(), n) };
            return;
        }
    }
    #[cfg(target_arch = "aarch64")]
    {
        if n >= 8 {
            // SAFETY: NEON is baseline on aarch64; n <= min(acc.len(), x.len(), w.len()).
            unsafe { fma_slice_f32_i8_neon(acc.as_mut_ptr(), x.as_ptr(), w.as_ptr(), n) };
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if n >= 8 {
            fma_slice_f32_i8_wasm_simd128(acc, x, w, n);
            return;
        }
    }
    for ch in 0..n {
        acc[ch] += x[ch] * (w[ch] as f32);
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
unsafe fn fma_slice_f32_i8_avx2(acc: *mut f32, x: *const f32, w: *const i8, n: usize) {
    use std::arch::x86_64::*;
    let mut i = 0usize;
    let n16 = n & !15;
    while i < n16 {
        let w16 = _mm_loadu_si128(w.add(i) as *const __m128i);
        let wf0 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(w16));
        let wf1 = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_srli_si128(w16, 8)));
        let a0 = _mm256_loadu_ps(acc.add(i));
        let a1 = _mm256_loadu_ps(acc.add(i + 8));
        let x0 = _mm256_loadu_ps(x.add(i));
        let x1 = _mm256_loadu_ps(x.add(i + 8));
        _mm256_storeu_ps(acc.add(i), _mm256_fmadd_ps(x0, wf0, a0));
        _mm256_storeu_ps(acc.add(i + 8), _mm256_fmadd_ps(x1, wf1, a1));
        i += 16;
    }
    let n8 = n & !7;
    while i < n8 {
        let w8 = _mm_loadl_epi64(w.add(i) as *const __m128i);
        let wf = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(w8));
        let a0 = _mm256_loadu_ps(acc.add(i));
        let x0 = _mm256_loadu_ps(x.add(i));
        _mm256_storeu_ps(acc.add(i), _mm256_fmadd_ps(x0, wf, a0));
        i += 8;
    }
    while i < n {
        *acc.add(i) += *x.add(i) * (*w.add(i) as f32);
        i += 1;
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn fma_slice_f32_i8_sse2(acc: *mut f32, x: *const f32, w: *const i8, n: usize) {
    use std::arch::x86_64::*;
    let mut i = 0usize;
    let n8 = n & !7;
    while i < n8 {
        let w8 = _mm_loadl_epi64(w.add(i) as *const __m128i);
        let w16 = _mm_srai_epi16(_mm_unpacklo_epi8(w8, w8), 8);
        let wf0 = _mm_cvtepi32_ps(_mm_srai_epi32(_mm_unpacklo_epi16(w16, w16), 16));
        let wf1 = _mm_cvtepi32_ps(_mm_srai_epi32(_mm_unpackhi_epi16(w16, w16), 16));
        let a0 = _mm_loadu_ps(acc.add(i));
        let a1 = _mm_loadu_ps(acc.add(i + 4));
        let x0 = _mm_loadu_ps(x.add(i));
        let x1 = _mm_loadu_ps(x.add(i + 4));
        _mm_storeu_ps(acc.add(i), _mm_add_ps(a0, _mm_mul_ps(x0, wf0)));
        _mm_storeu_ps(acc.add(i + 4), _mm_add_ps(a1, _mm_mul_ps(x1, wf1)));
        i += 8;
    }
    while i < n {
        *acc.add(i) += *x.add(i) * (*w.add(i) as f32);
        i += 1;
    }
}

#[cfg(target_arch = "aarch64")]
unsafe fn fma_slice_f32_i8_neon(acc: *mut f32, x: *const f32, w: *const i8, n: usize) {
    use std::arch::aarch64::*;
    let mut i = 0usize;
    let n16 = n & !15;
    while i < n16 {
        let w16 = vld1q_s8(w.add(i));
        let w_lo16 = vmovl_s8(vget_low_s8(w16));
        let w_hi16 = vmovl_s8(vget_high_s8(w16));
        let wf0 = vcvtq_f32_s32(vmovl_s16(vget_low_s16(w_lo16)));
        let wf1 = vcvtq_f32_s32(vmovl_s16(vget_high_s16(w_lo16)));
        let wf2 = vcvtq_f32_s32(vmovl_s16(vget_low_s16(w_hi16)));
        let wf3 = vcvtq_f32_s32(vmovl_s16(vget_high_s16(w_hi16)));
        vst1q_f32(acc.add(i), vfmaq_f32(vld1q_f32(acc.add(i)), vld1q_f32(x.add(i)), wf0));
        vst1q_f32(acc.add(i + 4), vfmaq_f32(vld1q_f32(acc.add(i + 4)), vld1q_f32(x.add(i + 4)), wf1));
        vst1q_f32(acc.add(i + 8), vfmaq_f32(vld1q_f32(acc.add(i + 8)), vld1q_f32(x.add(i + 8)), wf2));
        vst1q_f32(acc.add(i + 12), vfmaq_f32(vld1q_f32(acc.add(i + 12)), vld1q_f32(x.add(i + 12)), wf3));
        i += 16;
    }
    let n8 = n & !7;
    while i < n8 {
        let w16 = vmovl_s8(vld1_s8(w.add(i)));
        let wf0 = vcvtq_f32_s32(vmovl_s16(vget_low_s16(w16)));
        let wf1 = vcvtq_f32_s32(vmovl_s16(vget_high_s16(w16)));
        vst1q_f32(acc.add(i), vfmaq_f32(vld1q_f32(acc.add(i)), vld1q_f32(x.add(i)), wf0));
        vst1q_f32(acc.add(i + 4), vfmaq_f32(vld1q_f32(acc.add(i + 4)), vld1q_f32(x.add(i + 4)), wf1));
        i += 8;
    }
    while i < n {
        *acc.add(i) += *x.add(i) * (*w.add(i) as f32);
        i += 1;
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn fma_slice_f32_i8_wasm_simd128(acc: &mut [f32], x: &[f32], w: &[i8], n: usize) {
    use core::arch::wasm32::*;
    let ap = acc.as_mut_ptr();
    let xp = x.as_ptr();
    let wp = w.as_ptr();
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
            let r0 = f32x4_add(v128_load(ap.add(i) as *const v128), f32x4_mul(v128_load(xp.add(i) as *const v128), wf0));
            let r1 = f32x4_add(v128_load(ap.add(i + 4) as *const v128), f32x4_mul(v128_load(xp.add(i + 4) as *const v128), wf1));
            let r2 = f32x4_add(v128_load(ap.add(i + 8) as *const v128), f32x4_mul(v128_load(xp.add(i + 8) as *const v128), wf2));
            let r3 = f32x4_add(v128_load(ap.add(i + 12) as *const v128), f32x4_mul(v128_load(xp.add(i + 12) as *const v128), wf3));
            v128_store(ap.add(i) as *mut v128, r0);
            v128_store(ap.add(i + 4) as *mut v128, r1);
            v128_store(ap.add(i + 8) as *mut v128, r2);
            v128_store(ap.add(i + 12) as *mut v128, r3);
        }
        i += 16;
    }
    let n8 = n & !7;
    while i < n8 {
        unsafe {
            let w8 = v128_load64_zero(wp.add(i) as *const u64);
            let w16 = i16x8_extend_low_i8x16(w8);
            let wf0 = f32x4_convert_i32x4(i32x4_extend_low_i16x8(w16));
            let wf1 = f32x4_convert_i32x4(i32x4_extend_high_i16x8(w16));
            let r0 = f32x4_add(v128_load(ap.add(i) as *const v128), f32x4_mul(v128_load(xp.add(i) as *const v128), wf0));
            let r1 = f32x4_add(v128_load(ap.add(i + 4) as *const v128), f32x4_mul(v128_load(xp.add(i + 4) as *const v128), wf1));
            v128_store(ap.add(i) as *mut v128, r0);
            v128_store(ap.add(i + 4) as *mut v128, r1);
        }
        i += 8;
    }
    while i < n {
        acc[i] += x[i] * (w[i] as f32);
        i += 1;
    }
}

/// Vectorized channel-wise FMA: `acc[ch] += x[ch] * w[ch]` for `ch in 0..n`.
#[inline]
pub(crate) fn fma_slice_f32_simd(acc: &mut [f32], x: &[f32], w: &[f32]) {
    let n = acc.len().min(x.len()).min(w.len());
    #[cfg(target_arch = "x86_64")]
    {
        if n >= 8 && has_avx2_fma() {
            // SAFETY: AVX2+FMA checked; n <= min(acc.len(), x.len(), w.len()).
            unsafe { fma_slice_f32_avx2(acc.as_mut_ptr(), x.as_ptr(), w.as_ptr(), n) };
            return;
        }
        if n >= 4 {
            // SAFETY: SSE2 is baseline on x86_64; n <= min(acc.len(), x.len(), w.len()).
            unsafe { fma_slice_f32_sse2(acc.as_mut_ptr(), x.as_ptr(), w.as_ptr(), n) };
            return;
        }
    }
    #[cfg(target_arch = "aarch64")]
    {
        if n >= 4 {
            // SAFETY: NEON is baseline on aarch64; n <= min(acc.len(), x.len(), w.len()).
            unsafe { fma_slice_f32_neon(acc.as_mut_ptr(), x.as_ptr(), w.as_ptr(), n) };
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if n >= 4 {
            fma_slice_f32_wasm_simd128(acc, x, w, n);
            return;
        }
    }
    for ch in 0..n {
        acc[ch] += x[ch] * w[ch];
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
unsafe fn fma_slice_f32_avx2(acc: *mut f32, x: *const f32, w: *const f32, n: usize) {
    use std::arch::x86_64::*;
    let mut i = 0usize;
    let n16 = n & !15;
    while i < n16 {
        let a0 = _mm256_loadu_ps(acc.add(i));
        let a1 = _mm256_loadu_ps(acc.add(i + 8));
        let x0 = _mm256_loadu_ps(x.add(i));
        let x1 = _mm256_loadu_ps(x.add(i + 8));
        let w0 = _mm256_loadu_ps(w.add(i));
        let w1 = _mm256_loadu_ps(w.add(i + 8));
        _mm256_storeu_ps(acc.add(i), _mm256_fmadd_ps(x0, w0, a0));
        _mm256_storeu_ps(acc.add(i + 8), _mm256_fmadd_ps(x1, w1, a1));
        i += 16;
    }
    let n8 = n & !7;
    while i < n8 {
        let a0 = _mm256_loadu_ps(acc.add(i));
        let x0 = _mm256_loadu_ps(x.add(i));
        let w0 = _mm256_loadu_ps(w.add(i));
        _mm256_storeu_ps(acc.add(i), _mm256_fmadd_ps(x0, w0, a0));
        i += 8;
    }
    while i < n {
        *acc.add(i) += *x.add(i) * *w.add(i);
        i += 1;
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn fma_slice_f32_sse2(acc: *mut f32, x: *const f32, w: *const f32, n: usize) {
    use std::arch::x86_64::*;
    let mut i = 0usize;
    let n4 = n & !3;
    while i < n4 {
        let a0 = _mm_loadu_ps(acc.add(i));
        let x0 = _mm_loadu_ps(x.add(i));
        let w0 = _mm_loadu_ps(w.add(i));
        _mm_storeu_ps(acc.add(i), _mm_add_ps(a0, _mm_mul_ps(x0, w0)));
        i += 4;
    }
    while i < n {
        *acc.add(i) += *x.add(i) * *w.add(i);
        i += 1;
    }
}

#[cfg(target_arch = "aarch64")]
unsafe fn fma_slice_f32_neon(acc: *mut f32, x: *const f32, w: *const f32, n: usize) {
    use std::arch::aarch64::*;
    let mut i = 0usize;
    let n8 = n & !7;
    while i < n8 {
        vst1q_f32(acc.add(i), vfmaq_f32(vld1q_f32(acc.add(i)), vld1q_f32(x.add(i)), vld1q_f32(w.add(i))));
        vst1q_f32(acc.add(i + 4), vfmaq_f32(vld1q_f32(acc.add(i + 4)), vld1q_f32(x.add(i + 4)), vld1q_f32(w.add(i + 4))));
        i += 8;
    }
    let n4 = n & !3;
    while i < n4 {
        vst1q_f32(acc.add(i), vfmaq_f32(vld1q_f32(acc.add(i)), vld1q_f32(x.add(i)), vld1q_f32(w.add(i))));
        i += 4;
    }
    while i < n {
        *acc.add(i) += *x.add(i) * *w.add(i);
        i += 1;
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn fma_slice_f32_wasm_simd128(acc: &mut [f32], x: &[f32], w: &[f32], n: usize) {
    use core::arch::wasm32::*;
    let ap = acc.as_mut_ptr();
    let xp = x.as_ptr();
    let wp = w.as_ptr();
    let mut i = 0usize;
    let n8 = n & !7;
    while i < n8 {
        unsafe {
            let r0 = f32x4_add(v128_load(ap.add(i) as *const v128), f32x4_mul(v128_load(xp.add(i) as *const v128), v128_load(wp.add(i) as *const v128)));
            let r1 = f32x4_add(v128_load(ap.add(i + 4) as *const v128), f32x4_mul(v128_load(xp.add(i + 4) as *const v128), v128_load(wp.add(i + 4) as *const v128)));
            v128_store(ap.add(i) as *mut v128, r0);
            v128_store(ap.add(i + 4) as *mut v128, r1);
        }
        i += 8;
    }
    let n4 = n & !3;
    while i < n4 {
        unsafe {
            let r0 = f32x4_add(v128_load(ap.add(i) as *const v128), f32x4_mul(v128_load(xp.add(i) as *const v128), v128_load(wp.add(i) as *const v128)));
            v128_store(ap.add(i) as *mut v128, r0);
        }
        i += 4;
    }
    while i < n {
        acc[i] += x[i] * w[i];
        i += 1;
    }
}

// =========================================================================
// Multi-Row (4-Row) SIMD GEMV Helpers for BiGRU Hidden Projections (W_hh @ h)
// =========================================================================

/// 4-row SIMD GEMV: `out[o] = (dot(x, w[o]) as f64) * (scales[o] as f64) + (biases[o] as f64)`.
/// Loads `x` once per SIMD chunk across 4 output rows simultaneously, preserving exact `f64`
/// gate pre-activation math for BiGRU recurrences.
#[inline]
pub(crate) fn gemv_f32_i8_f64_simd(
    x: &[f32],
    w: &[i8],
    scales: &[f32],
    biases: &[f32],
    out: &mut [f64],
) {
    let k = x.len();
    let m = out.len().min(scales.len()).min(biases.len());
    if m == 0 || k == 0 {
        for o in 0..m {
            out[o] = biases[o] as f64;
        }
        return;
    }
    debug_assert!(w.len() >= m * k);

    let m4 = m & !3;
    #[cfg(target_arch = "x86_64")]
    {
        if k >= 8 && m4 > 0 && has_avx2_fma() {
            // SAFETY: AVX2+FMA checked; w.len() >= m * k, x.len() == k, scales/biases/out >= m.
            unsafe {
                gemv4_f32_i8_f64_avx2(
                    x.as_ptr(),
                    w.as_ptr(),
                    scales.as_ptr(),
                    biases.as_ptr(),
                    out.as_mut_ptr(),
                    m4,
                    k,
                );
            }
            for o in m4..m {
                let acc = dot_f32_i8_simd(x, &w[o * k..(o + 1) * k]) as f64;
                out[o] = acc * (scales[o] as f64) + (biases[o] as f64);
            }
            return;
        }
        if k >= 8 && m4 > 0 {
            // SAFETY: SSE2 is baseline on x86_64.
            unsafe {
                gemv4_f32_i8_f64_sse2(
                    x.as_ptr(),
                    w.as_ptr(),
                    scales.as_ptr(),
                    biases.as_ptr(),
                    out.as_mut_ptr(),
                    m4,
                    k,
                );
            }
            for o in m4..m {
                let acc = dot_f32_i8_simd(x, &w[o * k..(o + 1) * k]) as f64;
                out[o] = acc * (scales[o] as f64) + (biases[o] as f64);
            }
            return;
        }
    }
    #[cfg(target_arch = "aarch64")]
    {
        if k >= 8 && m4 > 0 {
            // SAFETY: NEON is baseline on aarch64.
            unsafe {
                gemv4_f32_i8_f64_neon(
                    x.as_ptr(),
                    w.as_ptr(),
                    scales.as_ptr(),
                    biases.as_ptr(),
                    out.as_mut_ptr(),
                    m4,
                    k,
                );
            }
            for o in m4..m {
                let acc = dot_f32_i8_simd(x, &w[o * k..(o + 1) * k]) as f64;
                out[o] = acc * (scales[o] as f64) + (biases[o] as f64);
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if k >= 8 && m4 > 0 {
            gemv4_f32_i8_f64_wasm_simd128(x, w, scales, biases, out, m4, k);
            for o in m4..m {
                let acc = dot_f32_i8_simd(x, &w[o * k..(o + 1) * k]) as f64;
                out[o] = acc * (scales[o] as f64) + (biases[o] as f64);
            }
            return;
        }
    }
    let _ = m4;
    for o in 0..m {
        let acc = dot_f32_i8_simd(x, &w[o * k..(o + 1) * k]) as f64;
        out[o] = acc * (scales[o] as f64) + (biases[o] as f64);
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
unsafe fn gemv4_f32_i8_f64_avx2(
    x: *const f32,
    w: *const i8,
    scales: *const f32,
    biases: *const f32,
    out: *mut f64,
    m4: usize,
    k: usize,
) {
    use std::arch::x86_64::*;
    let k16 = k & !15;
    let k8 = k & !7;
    let mut o = 0usize;
    while o < m4 {
        let w0 = w.add(o * k);
        let w1 = w.add((o + 1) * k);
        let w2 = w.add((o + 2) * k);
        let w3 = w.add((o + 3) * k);

        let mut a0_0 = _mm256_setzero_ps();
        let mut a0_1 = _mm256_setzero_ps();
        let mut a1_0 = _mm256_setzero_ps();
        let mut a1_1 = _mm256_setzero_ps();
        let mut a2_0 = _mm256_setzero_ps();
        let mut a2_1 = _mm256_setzero_ps();
        let mut a3_0 = _mm256_setzero_ps();
        let mut a3_1 = _mm256_setzero_ps();

        let mut i = 0usize;
        while i < k16 {
            let x0 = _mm256_loadu_ps(x.add(i));
            let x1 = _mm256_loadu_ps(x.add(i + 8));

            let v0 = _mm_loadu_si128(w0.add(i) as *const __m128i);
            a0_0 = _mm256_fmadd_ps(x0, _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(v0)), a0_0);
            a0_1 = _mm256_fmadd_ps(x1, _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_srli_si128(v0, 8))), a0_1);

            let v1 = _mm_loadu_si128(w1.add(i) as *const __m128i);
            a1_0 = _mm256_fmadd_ps(x0, _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(v1)), a1_0);
            a1_1 = _mm256_fmadd_ps(x1, _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_srli_si128(v1, 8))), a1_1);

            let v2 = _mm_loadu_si128(w2.add(i) as *const __m128i);
            a2_0 = _mm256_fmadd_ps(x0, _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(v2)), a2_0);
            a2_1 = _mm256_fmadd_ps(x1, _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_srli_si128(v2, 8))), a2_1);

            let v3 = _mm_loadu_si128(w3.add(i) as *const __m128i);
            a3_0 = _mm256_fmadd_ps(x0, _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(v3)), a3_0);
            a3_1 = _mm256_fmadd_ps(x1, _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_srli_si128(v3, 8))), a3_1);

            i += 16;
        }
        let mut s0 = _mm256_add_ps(a0_0, a0_1);
        let mut s1 = _mm256_add_ps(a1_0, a1_1);
        let mut s2 = _mm256_add_ps(a2_0, a2_1);
        let mut s3 = _mm256_add_ps(a3_0, a3_1);

        while i < k8 {
            let xv = _mm256_loadu_ps(x.add(i));
            let v0 = _mm_loadl_epi64(w0.add(i) as *const __m128i);
            let v1 = _mm_loadl_epi64(w1.add(i) as *const __m128i);
            let v2 = _mm_loadl_epi64(w2.add(i) as *const __m128i);
            let v3 = _mm_loadl_epi64(w3.add(i) as *const __m128i);
            s0 = _mm256_fmadd_ps(xv, _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(v0)), s0);
            s1 = _mm256_fmadd_ps(xv, _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(v1)), s1);
            s2 = _mm256_fmadd_ps(xv, _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(v2)), s2);
            s3 = _mm256_fmadd_ps(xv, _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(v3)), s3);
            i += 8;
        }

        let mut d0 = hsum256_ps(s0);
        let mut d1 = hsum256_ps(s1);
        let mut d2 = hsum256_ps(s2);
        let mut d3 = hsum256_ps(s3);
        while i < k {
            let xf = *x.add(i);
            d0 += xf * (*w0.add(i) as f32);
            d1 += xf * (*w1.add(i) as f32);
            d2 += xf * (*w2.add(i) as f32);
            d3 += xf * (*w3.add(i) as f32);
            i += 1;
        }
        *out.add(o) = (d0 as f64) * (*scales.add(o) as f64) + (*biases.add(o) as f64);
        *out.add(o + 1) = (d1 as f64) * (*scales.add(o + 1) as f64) + (*biases.add(o + 1) as f64);
        *out.add(o + 2) = (d2 as f64) * (*scales.add(o + 2) as f64) + (*biases.add(o + 2) as f64);
        *out.add(o + 3) = (d3 as f64) * (*scales.add(o + 3) as f64) + (*biases.add(o + 3) as f64);
        o += 4;
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "sse2")]
unsafe fn gemv4_f32_i8_f64_sse2(
    x: *const f32,
    w: *const i8,
    scales: *const f32,
    biases: *const f32,
    out: *mut f64,
    m4: usize,
    k: usize,
) {
    use std::arch::x86_64::*;
    let k8 = k & !7;
    let mut o = 0usize;
    while o < m4 {
        let w0 = w.add(o * k);
        let w1 = w.add((o + 1) * k);
        let w2 = w.add((o + 2) * k);
        let w3 = w.add((o + 3) * k);
        let mut s0 = _mm_setzero_ps();
        let mut s1 = _mm_setzero_ps();
        let mut s2 = _mm_setzero_ps();
        let mut s3 = _mm_setzero_ps();
        let mut i = 0usize;
        while i < k8 {
            let x0 = _mm_loadu_ps(x.add(i));
            let x1 = _mm_loadu_ps(x.add(i + 4));
            macro_rules! row_sse2 {
                ($wp:expr, $acc:ident) => {
                    let w8 = _mm_loadl_epi64($wp.add(i) as *const __m128i);
                    let w16 = _mm_srai_epi16(_mm_unpacklo_epi8(w8, w8), 8);
                    let wf0 = _mm_cvtepi32_ps(_mm_srai_epi32(_mm_unpacklo_epi16(w16, w16), 16));
                    let wf1 = _mm_cvtepi32_ps(_mm_srai_epi32(_mm_unpackhi_epi16(w16, w16), 16));
                    $acc = _mm_add_ps($acc, _mm_mul_ps(x0, wf0));
                    $acc = _mm_add_ps($acc, _mm_mul_ps(x1, wf1));
                };
            }
            row_sse2!(w0, s0);
            row_sse2!(w1, s1);
            row_sse2!(w2, s2);
            row_sse2!(w3, s3);
            i += 8;
        }
        let mut d0 = hsum128_ps(s0);
        let mut d1 = hsum128_ps(s1);
        let mut d2 = hsum128_ps(s2);
        let mut d3 = hsum128_ps(s3);
        while i < k {
            let xf = *x.add(i);
            d0 += xf * (*w0.add(i) as f32);
            d1 += xf * (*w1.add(i) as f32);
            d2 += xf * (*w2.add(i) as f32);
            d3 += xf * (*w3.add(i) as f32);
            i += 1;
        }
        *out.add(o) = (d0 as f64) * (*scales.add(o) as f64) + (*biases.add(o) as f64);
        *out.add(o + 1) = (d1 as f64) * (*scales.add(o + 1) as f64) + (*biases.add(o + 1) as f64);
        *out.add(o + 2) = (d2 as f64) * (*scales.add(o + 2) as f64) + (*biases.add(o + 2) as f64);
        *out.add(o + 3) = (d3 as f64) * (*scales.add(o + 3) as f64) + (*biases.add(o + 3) as f64);
        o += 4;
    }
}

#[cfg(target_arch = "aarch64")]
unsafe fn gemv4_f32_i8_f64_neon(
    x: *const f32,
    w: *const i8,
    scales: *const f32,
    biases: *const f32,
    out: *mut f64,
    m4: usize,
    k: usize,
) {
    use std::arch::aarch64::*;
    let k16 = k & !15;
    let k8 = k & !7;
    let mut o = 0usize;
    while o < m4 {
        let wp = [
            w.add(o * k),
            w.add((o + 1) * k),
            w.add((o + 2) * k),
            w.add((o + 3) * k),
        ];
        let mut a0 = [vdupq_n_f32(0.0); 4];
        let mut a1 = [vdupq_n_f32(0.0); 4];
        let mut i = 0usize;
        while i < k16 {
            let x0 = vld1q_f32(x.add(i));
            let x1 = vld1q_f32(x.add(i + 4));
            let x2 = vld1q_f32(x.add(i + 8));
            let x3 = vld1q_f32(x.add(i + 12));
            for r in 0..4 {
                let w16 = vld1q_s8(wp[r].add(i));
                let w_lo16 = vmovl_s8(vget_low_s8(w16));
                let w_hi16 = vmovl_s8(vget_high_s8(w16));
                a0[r] = vfmaq_f32(a0[r], x0, vcvtq_f32_s32(vmovl_s16(vget_low_s16(w_lo16))));
                a1[r] = vfmaq_f32(a1[r], x1, vcvtq_f32_s32(vmovl_s16(vget_high_s16(w_lo16))));
                a0[r] = vfmaq_f32(a0[r], x2, vcvtq_f32_s32(vmovl_s16(vget_low_s16(w_hi16))));
                a1[r] = vfmaq_f32(a1[r], x3, vcvtq_f32_s32(vmovl_s16(vget_high_s16(w_hi16))));
            }
            i += 16;
        }
        let mut s = [
            vaddq_f32(a0[0], a1[0]),
            vaddq_f32(a0[1], a1[1]),
            vaddq_f32(a0[2], a1[2]),
            vaddq_f32(a0[3], a1[3]),
        ];
        while i < k8 {
            let x0 = vld1q_f32(x.add(i));
            let x1 = vld1q_f32(x.add(i + 4));
            for r in 0..4 {
                let w16 = vmovl_s8(vld1_s8(wp[r].add(i)));
                s[r] = vfmaq_f32(s[r], x0, vcvtq_f32_s32(vmovl_s16(vget_low_s16(w16))));
                s[r] = vfmaq_f32(s[r], x1, vcvtq_f32_s32(vmovl_s16(vget_high_s16(w16))));
            }
            i += 8;
        }
        let mut d = [
            vaddvq_f32(s[0]),
            vaddvq_f32(s[1]),
            vaddvq_f32(s[2]),
            vaddvq_f32(s[3]),
        ];
        while i < k {
            let xf = *x.add(i);
            for r in 0..4 {
                d[r] += xf * (*wp[r].add(i) as f32);
            }
            i += 1;
        }
        for r in 0..4 {
            *out.add(o + r) =
                (d[r] as f64) * (*scales.add(o + r) as f64) + (*biases.add(o + r) as f64);
        }
        o += 4;
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn gemv4_f32_i8_f64_wasm_simd128(
    x: &[f32],
    w: &[i8],
    scales: &[f32],
    biases: &[f32],
    out: &mut [f64],
    m4: usize,
    k: usize,
) {
    use core::arch::wasm32::*;
    let xp = x.as_ptr();
    let wp_base = w.as_ptr();
    let k16 = k & !15;
    let k8 = k & !7;
    let hsum = |v: v128| -> f32 {
        (f32x4_extract_lane::<0>(v) + f32x4_extract_lane::<1>(v))
            + (f32x4_extract_lane::<2>(v) + f32x4_extract_lane::<3>(v))
    };
    let mut o = 0usize;
    while o < m4 {
        let mut a0_0 = f32x4_splat(0.0);
        let mut a0_1 = f32x4_splat(0.0);
        let mut a1_0 = f32x4_splat(0.0);
        let mut a1_1 = f32x4_splat(0.0);
        let mut a2_0 = f32x4_splat(0.0);
        let mut a2_1 = f32x4_splat(0.0);
        let mut a3_0 = f32x4_splat(0.0);
        let mut a3_1 = f32x4_splat(0.0);
        let mut i = 0usize;
        unsafe {
            let w0 = wp_base.add(o * k);
            let w1 = wp_base.add((o + 1) * k);
            let w2 = wp_base.add((o + 2) * k);
            let w3 = wp_base.add((o + 3) * k);
            while i < k16 {
                let x0 = v128_load(xp.add(i) as *const v128);
                let x1 = v128_load(xp.add(i + 4) as *const v128);
                let x2 = v128_load(xp.add(i + 8) as *const v128);
                let x3 = v128_load(xp.add(i + 12) as *const v128);
                macro_rules! row16 {
                    ($wp:expr, $acc0:ident, $acc1:ident) => {
                        let w16 = v128_load($wp.add(i) as *const v128);
                        let w_lo16 = i16x8_extend_low_i8x16(w16);
                        let w_hi16 = i16x8_extend_high_i8x16(w16);
                        $acc0 = f32x4_add($acc0, f32x4_mul(x0, f32x4_convert_i32x4(i32x4_extend_low_i16x8(w_lo16))));
                        $acc1 = f32x4_add($acc1, f32x4_mul(x1, f32x4_convert_i32x4(i32x4_extend_high_i16x8(w_lo16))));
                        $acc0 = f32x4_add($acc0, f32x4_mul(x2, f32x4_convert_i32x4(i32x4_extend_low_i16x8(w_hi16))));
                        $acc1 = f32x4_add($acc1, f32x4_mul(x3, f32x4_convert_i32x4(i32x4_extend_high_i16x8(w_hi16))));
                    };
                }
                row16!(w0, a0_0, a0_1);
                row16!(w1, a1_0, a1_1);
                row16!(w2, a2_0, a2_1);
                row16!(w3, a3_0, a3_1);
                i += 16;
            }
            let mut s0 = f32x4_add(a0_0, a0_1);
            let mut s1 = f32x4_add(a1_0, a1_1);
            let mut s2 = f32x4_add(a2_0, a2_1);
            let mut s3 = f32x4_add(a3_0, a3_1);
            while i < k8 {
                let x0 = v128_load(xp.add(i) as *const v128);
                let x1 = v128_load(xp.add(i + 4) as *const v128);
                macro_rules! row8 {
                    ($wp:expr, $acc:ident) => {
                        let w8 = v128_load64_zero($wp.add(i) as *const u64);
                        let w16 = i16x8_extend_low_i8x16(w8);
                        $acc = f32x4_add($acc, f32x4_mul(x0, f32x4_convert_i32x4(i32x4_extend_low_i16x8(w16))));
                        $acc = f32x4_add($acc, f32x4_mul(x1, f32x4_convert_i32x4(i32x4_extend_high_i16x8(w16))));
                    };
                }
                row8!(w0, s0);
                row8!(w1, s1);
                row8!(w2, s2);
                row8!(w3, s3);
                i += 8;
            }
            let mut d0 = hsum(s0);
            let mut d1 = hsum(s1);
            let mut d2 = hsum(s2);
            let mut d3 = hsum(s3);
            while i < k {
                let xf = *xp.add(i);
                d0 += xf * (*w0.add(i) as f32);
                d1 += xf * (*w1.add(i) as f32);
                d2 += xf * (*w2.add(i) as f32);
                d3 += xf * (*w3.add(i) as f32);
                i += 1;
            }
            out[o] = (d0 as f64) * (scales[o] as f64) + (biases[o] as f64);
            out[o + 1] = (d1 as f64) * (scales[o + 1] as f64) + (biases[o + 1] as f64);
            out[o + 2] = (d2 as f64) * (scales[o + 2] as f64) + (biases[o + 2] as f64);
            out[o + 3] = (d3 as f64) * (scales[o + 3] as f64) + (biases[o + 3] as f64);
        }
        o += 4;
    }
}

/// 4-row SIMD GEMV for FP32 weights: `out[o] = (dot(x, w[o]) as f64) + (biases[o] as f64)`.
#[inline]
pub(crate) fn gemv_f32_f32_f64_simd(
    x: &[f32],
    w: &[f32],
    biases: &[f32],
    out: &mut [f64],
) {
    let k = x.len();
    let m = out.len().min(biases.len());
    if m == 0 || k == 0 {
        for o in 0..m {
            out[o] = biases[o] as f64;
        }
        return;
    }
    debug_assert!(w.len() >= m * k);
    let m4 = m & !3;
    #[cfg(target_arch = "x86_64")]
    {
        if k >= 8 && m4 > 0 && has_avx2_fma() {
            // SAFETY: AVX2+FMA checked.
            unsafe {
                gemv4_f32_f32_f64_avx2(x.as_ptr(), w.as_ptr(), biases.as_ptr(), out.as_mut_ptr(), m4, k);
            }
            for o in m4..m {
                let acc = dot_f32_simd(x, &w[o * k..(o + 1) * k]) as f64;
                out[o] = acc + (biases[o] as f64);
            }
            return;
        }
    }
    #[cfg(target_arch = "aarch64")]
    {
        if k >= 4 && m4 > 0 {
            // SAFETY: NEON is baseline on aarch64.
            unsafe {
                gemv4_f32_f32_f64_neon(x.as_ptr(), w.as_ptr(), biases.as_ptr(), out.as_mut_ptr(), m4, k);
            }
            for o in m4..m {
                let acc = dot_f32_simd(x, &w[o * k..(o + 1) * k]) as f64;
                out[o] = acc + (biases[o] as f64);
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if k >= 4 && m4 > 0 {
            gemv4_f32_f32_f64_wasm_simd128(x, w, biases, out, m4, k);
            for o in m4..m {
                let acc = dot_f32_simd(x, &w[o * k..(o + 1) * k]) as f64;
                out[o] = acc + (biases[o] as f64);
            }
            return;
        }
    }
    let _ = m4;
    for o in 0..m {
        let acc = dot_f32_simd(x, &w[o * k..(o + 1) * k]) as f64;
        out[o] = acc + (biases[o] as f64);
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2", enable = "fma")]
unsafe fn gemv4_f32_f32_f64_avx2(
    x: *const f32,
    w: *const f32,
    biases: *const f32,
    out: *mut f64,
    m4: usize,
    k: usize,
) {
    use std::arch::x86_64::*;
    let k8 = k & !7;
    let mut o = 0usize;
    while o < m4 {
        let w0 = w.add(o * k);
        let w1 = w.add((o + 1) * k);
        let w2 = w.add((o + 2) * k);
        let w3 = w.add((o + 3) * k);
        let mut s0 = _mm256_setzero_ps();
        let mut s1 = _mm256_setzero_ps();
        let mut s2 = _mm256_setzero_ps();
        let mut s3 = _mm256_setzero_ps();
        let mut i = 0usize;
        while i < k8 {
            let xv = _mm256_loadu_ps(x.add(i));
            s0 = _mm256_fmadd_ps(xv, _mm256_loadu_ps(w0.add(i)), s0);
            s1 = _mm256_fmadd_ps(xv, _mm256_loadu_ps(w1.add(i)), s1);
            s2 = _mm256_fmadd_ps(xv, _mm256_loadu_ps(w2.add(i)), s2);
            s3 = _mm256_fmadd_ps(xv, _mm256_loadu_ps(w3.add(i)), s3);
            i += 8;
        }
        let mut d0 = hsum256_ps(s0);
        let mut d1 = hsum256_ps(s1);
        let mut d2 = hsum256_ps(s2);
        let mut d3 = hsum256_ps(s3);
        while i < k {
            let xf = *x.add(i);
            d0 += xf * *w0.add(i);
            d1 += xf * *w1.add(i);
            d2 += xf * *w2.add(i);
            d3 += xf * *w3.add(i);
            i += 1;
        }
        *out.add(o) = (d0 as f64) + (*biases.add(o) as f64);
        *out.add(o + 1) = (d1 as f64) + (*biases.add(o + 1) as f64);
        *out.add(o + 2) = (d2 as f64) + (*biases.add(o + 2) as f64);
        *out.add(o + 3) = (d3 as f64) + (*biases.add(o + 3) as f64);
        o += 4;
    }
}

#[cfg(target_arch = "aarch64")]
unsafe fn gemv4_f32_f32_f64_neon(
    x: *const f32,
    w: *const f32,
    biases: *const f32,
    out: *mut f64,
    m4: usize,
    k: usize,
) {
    use std::arch::aarch64::*;
    let k4 = k & !3;
    let mut o = 0usize;
    while o < m4 {
        let wp = [
            w.add(o * k),
            w.add((o + 1) * k),
            w.add((o + 2) * k),
            w.add((o + 3) * k),
        ];
        let mut s = [vdupq_n_f32(0.0); 4];
        let mut i = 0usize;
        while i < k4 {
            let xv = vld1q_f32(x.add(i));
            for r in 0..4 {
                s[r] = vfmaq_f32(s[r], xv, vld1q_f32(wp[r].add(i)));
            }
            i += 4;
        }
        let mut d = [
            vaddvq_f32(s[0]),
            vaddvq_f32(s[1]),
            vaddvq_f32(s[2]),
            vaddvq_f32(s[3]),
        ];
        while i < k {
            let xf = *x.add(i);
            for r in 0..4 {
                d[r] += xf * *wp[r].add(i);
            }
            i += 1;
        }
        for r in 0..4 {
            *out.add(o + r) = (d[r] as f64) + (*biases.add(o + r) as f64);
        }
        o += 4;
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn gemv4_f32_f32_f64_wasm_simd128(
    x: &[f32],
    w: &[f32],
    biases: &[f32],
    out: &mut [f64],
    m4: usize,
    k: usize,
) {
    use core::arch::wasm32::*;
    let xp = x.as_ptr();
    let wp_base = w.as_ptr();
    let k4 = k & !3;
    let hsum = |v: v128| -> f32 {
        (f32x4_extract_lane::<0>(v) + f32x4_extract_lane::<1>(v))
            + (f32x4_extract_lane::<2>(v) + f32x4_extract_lane::<3>(v))
    };
    let mut o = 0usize;
    while o < m4 {
        let mut s0 = f32x4_splat(0.0);
        let mut s1 = f32x4_splat(0.0);
        let mut s2 = f32x4_splat(0.0);
        let mut s3 = f32x4_splat(0.0);
        let mut i = 0usize;
        unsafe {
            let w0 = wp_base.add(o * k);
            let w1 = wp_base.add((o + 1) * k);
            let w2 = wp_base.add((o + 2) * k);
            let w3 = wp_base.add((o + 3) * k);
            while i < k4 {
                let xv = v128_load(xp.add(i) as *const v128);
                s0 = f32x4_add(s0, f32x4_mul(xv, v128_load(w0.add(i) as *const v128)));
                s1 = f32x4_add(s1, f32x4_mul(xv, v128_load(w1.add(i) as *const v128)));
                s2 = f32x4_add(s2, f32x4_mul(xv, v128_load(w2.add(i) as *const v128)));
                s3 = f32x4_add(s3, f32x4_mul(xv, v128_load(w3.add(i) as *const v128)));
                i += 4;
            }
            let mut d0 = hsum(s0);
            let mut d1 = hsum(s1);
            let mut d2 = hsum(s2);
            let mut d3 = hsum(s3);
            while i < k {
                let xf = *xp.add(i);
                d0 += xf * *w0.add(i);
                d1 += xf * *w1.add(i);
                d2 += xf * *w2.add(i);
                d3 += xf * *w3.add(i);
                i += 1;
            }
            out[o] = (d0 as f64) + (biases[o] as f64);
            out[o + 1] = (d1 as f64) + (biases[o + 1] as f64);
            out[o + 2] = (d2 as f64) + (biases[o + 2] as f64);
            out[o + 3] = (d3 as f64) + (biases[o + 3] as f64);
        }
        o += 4;
    }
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

    #[test]
    fn dot8_and_matmul_tiled8_match_scalar() {
        for &n in &[1usize, 3, 7, 8, 15, 16, 48, 64, 144, 192, 256, 320] {
            let mut rows = Vec::with_capacity(8);
            for b in 0..8 {
                let row: Vec<f32> = (0..n)
                    .map(|i| (((i + b * 17) as f32) * 0.11).sin())
                    .collect();
                rows.push(row);
            }
            let xs: [&[f32]; 8] = [
                &rows[0], &rows[1], &rows[2], &rows[3], &rows[4], &rows[5], &rows[6], &rows[7],
            ];
            let w_i8: Vec<i8> = (0..n).map(|i| (((i * 41) % 251) as i32 - 125) as i8).collect();
            let w_f32: Vec<f32> = w_i8.iter().map(|&v| v as f32).collect();

            let got_i8 = dot8_f32_i8_simd(xs, &w_i8);
            let got_f32 = dot8_f32_simd(xs, &w_f32);
            for b in 0..8 {
                let want: f32 = rows[b].iter().zip(w_f32.iter()).map(|(&x, &y)| x * y).sum();
                assert!(
                    (got_i8[b] - want).abs() < 1e-3,
                    "dot8_f32_i8 mismatch n={n} b={b}: got={} want={want}",
                    got_i8[b]
                );
                assert!(
                    (got_f32[b] - want).abs() < 1e-3,
                    "dot8_f32 mismatch n={n} b={b}: got={} want={want}",
                    got_f32[b]
                );
            }
        }

        // End-to-end matmul_f32_i8_tiled8 parity on non-multiple-of-8 frame count (T=19)
        let t_len = 19usize;
        let c_in = 64usize;
        let c_out = 37usize;
        let inp: Vec<f32> = (0..t_len * c_in).map(|i| ((i as f32) * 0.07).sin()).collect();
        let w_i8: Vec<i8> = (0..c_out * c_in)
            .map(|i| (((i * 29) % 247) as i32 - 123) as i8)
            .collect();
        let scales: Vec<f32> = (0..c_out).map(|o| 0.01 + (o as f32) * 0.0005).collect();
        let biases: Vec<f32> = (0..c_out).map(|o| -0.2 + (o as f32) * 0.01).collect();
        let mut out = vec![0.0f32; t_len * c_out];
        matmul_f32_i8_tiled8(&inp, &mut out, t_len, c_in, c_out, &w_i8, &scales, &biases, |v| {
            v.clamp(0.0, 6.0)
        });
        for t in 0..t_len {
            for o in 0..c_out {
                let mut acc = 0.0f64;
                for i in 0..c_in {
                    acc += (inp[t * c_in + i] as f64) * (w_i8[o * c_in + i] as f64);
                }
                let want = ((acc as f32) * scales[o] + biases[o]).clamp(0.0, 6.0);
                let got = out[t * c_out + o];
                assert!(
                    (got - want).abs() < 1e-4,
                    "matmul_f32_i8_tiled8 mismatch t={t} o={o}: got={got} want={want}"
                );
            }
        }
    }

    #[test]
    fn fma_slice_and_gemv_simd_match_scalar() {
        for &n in &[1usize, 3, 4, 7, 8, 15, 16, 31, 48, 128, 160, 257] {
            let x: Vec<f32> = (0..n).map(|i| ((i as f32) * 0.17).sin() * 0.8).collect();
            let w_i8: Vec<i8> = (0..n).map(|i| (((i * 37) % 251) as i32 - 125) as i8).collect();
            let w_f32: Vec<f32> = w_i8.iter().map(|&v| (v as f32) * 0.01).collect();
            let init: Vec<f32> = (0..n).map(|i| ((i as f32) * 0.05).cos()).collect();

            let mut acc_i8 = init.clone();
            fma_slice_f32_i8_simd(&mut acc_i8, &x, &w_i8);
            for i in 0..n {
                let want = init[i] + x[i] * (w_i8[i] as f32);
                assert!(
                    (acc_i8[i] - want).abs() < 1e-5,
                    "fma_slice_f32_i8 mismatch n={n} i={i}: got={} want={want}",
                    acc_i8[i]
                );
            }

            let mut acc_f32 = init.clone();
            fma_slice_f32_simd(&mut acc_f32, &x, &w_f32);
            for i in 0..n {
                let want = init[i] + x[i] * w_f32[i];
                assert!(
                    (acc_f32[i] - want).abs() < 1e-5,
                    "fma_slice_f32 mismatch n={n} i={i}: got={} want={want}",
                    acc_f32[i]
                );
            }
        }

        for &(m, k) in &[(1usize, 7usize), (4, 8), (7, 15), (15, 32), (33, 64), (480, 160)] {
            let x: Vec<f32> = (0..k).map(|i| ((i as f32) * 0.13).sin()).collect();
            let w_i8: Vec<i8> = (0..m * k)
                .map(|i| (((i * 29 + 7) % 247) as i32 - 123) as i8)
                .collect();
            let w_f32: Vec<f32> = w_i8.iter().map(|&v| (v as f32) * 0.01).collect();
            let scales: Vec<f32> = (0..m).map(|o| 0.01 + (o as f32) * 0.0002).collect();
            let biases: Vec<f32> = (0..m).map(|o| -0.15 + (o as f32) * 0.003).collect();

            let mut out_i8 = vec![0.0f64; m];
            gemv_f32_i8_f64_simd(&x, &w_i8, &scales, &biases, &mut out_i8);
            let mut out_f32 = vec![0.0f64; m];
            gemv_f32_f32_f64_simd(&x, &w_f32, &biases, &mut out_f32);

            for o in 0..m {
                let ref_dot_i8 = dot_f32_i8_simd(&x, &w_i8[o * k..(o + 1) * k]) as f64;
                let want_i8 = ref_dot_i8 * (scales[o] as f64) + (biases[o] as f64);
                assert!(
                    (out_i8[o] - want_i8).abs() < 1e-5,
                    "gemv_f32_i8 mismatch m={m} k={k} o={o}: got={} want={want_i8}",
                    out_i8[o]
                );

                let ref_dot_f32 = dot_f32_simd(&x, &w_f32[o * k..(o + 1) * k]) as f64;
                let want_f32 = ref_dot_f32 + (biases[o] as f64);
                assert!(
                    (out_f32[o] - want_f32).abs() < 1e-5,
                    "gemv_f32_f32 mismatch m={m} k={k} o={o}: got={} want={want_f32}",
                    out_f32[o]
                );
            }
        }
    }
}
