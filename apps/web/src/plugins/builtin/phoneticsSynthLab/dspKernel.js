/**
 * Phonetics Synth Lab — Pure Physical Vocal Tract DSP Synthesis Kernel
 *
 * Zero-dependency ES Module implementing:
 *  1. 4x-oversampled continuous-phase Fant LF glottal source with cached
 *     zero-net-flow bisection LUT, open-phase envelope, physiological micro-jitter,
 *     shimmer, delayed micro-vibrato, light creak, and polyphase sinc decimation.
 *  2. Multi-scale biomechanical trajectory smoother (PCHIP + O(N) 3-pass
 *     boxcar with decoupled source landmark speed vs. tongue/jaw inertia).
 *  3. Unconditionally stable normal-form complex-pole cascade (F1..F7) with
 *     1 ms control-rate coefficients + sample-level interpolation, vowel-height
 *     wall-loss & acute-front damping, dynamic open-phase BW1/BW2 tracheal
 *     damping, physical velopharyngeal nasal damping, exact algebraic pole-zero
 *     cancellation branches (nasal, lateral, piriform fossa), compensated
 *     in-tract aspiration AH, and occlusion-scaled neck-wall murmur radiation.
 *  4. Click-free physical front-cavity consonant synthesizer (pre-resonator
 *     plosive excitation eliminating broadband click splatter, sub-cavity
 *     antiresonance zeros, time-varying coarticulated pole glides, eddy
 *     flutter, and glottal-modulated approximant turbulence).
 *  5. 6-step anti-masking mastering chain with phrase-scale prosody-preserving
 *     loudness leveling and O(N) monotonic-deque 5 ms lookahead peak limiter.
 */

export const DEFAULT_PRINCIPLES = Object.freeze({
  openPhaseBreath: true,
  fastLandmarks: true,
  piriformNotch: true,
  unvoicedPostMix: true,
  eddyFlutter: true,
  allPassPhase: true,
});

export const MAX_SYNTH_DURATION_SEC = 25.0;

const TWO_PI = 2.0 * Math.PI;

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------------------
// Deterministic PRNG & Gaussian White Noise
// ---------------------------------------------------------------------------

function createPrng(seed = 1337) {
  let a = (seed >>> 0) || 1;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateGaussianNoise(n, seed) {
  const rand = createPrng(seed);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 2) {
    const u1 = Math.max(1e-12, rand());
    const u2 = rand();
    const mag = Math.sqrt(-2.0 * Math.log(u1));
    const ang = TWO_PI * u2;
    out[i] = mag * Math.cos(ang);
    if (i + 1 < n) {
      out[i + 1] = mag * Math.sin(ang);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Biquad Filters (RBJ Audio EQ Cookbook) — Zero Hot-Loop Allocation
// ---------------------------------------------------------------------------

function biquadCoeffsHPF(fc, sr, q = Math.SQRT1_2) {
  const f = clamp(fc, 10, 0.46 * sr);
  const w0 = (TWO_PI * f) / sr;
  const c = Math.cos(w0);
  const s = Math.sin(w0);
  const alpha = s / (2.0 * q);
  const a0 = 1.0 + alpha;
  return {
    b0: (1.0 + c) / (2.0 * a0),
    b1: -(1.0 + c) / a0,
    b2: (1.0 + c) / (2.0 * a0),
    a1: (-2.0 * c) / a0,
    a2: (1.0 - alpha) / a0,
  };
}

function biquadCoeffsLPF(fc, sr, q = Math.SQRT1_2) {
  const f = clamp(fc, 20, 0.46 * sr);
  const w0 = (TWO_PI * f) / sr;
  const c = Math.cos(w0);
  const s = Math.sin(w0);
  const alpha = s / (2.0 * q);
  const a0 = 1.0 + alpha;
  return {
    b0: (1.0 - c) / (2.0 * a0),
    b1: (1.0 - c) / a0,
    b2: (1.0 - c) / (2.0 * a0),
    a1: (-2.0 * c) / a0,
    a2: (1.0 - alpha) / a0,
  };
}

function biquadCoeffsHighShelf(fc, sr, gainDb, q = 0.7071) {
  const f = clamp(fc, 80, 0.44 * sr);
  const A = Math.pow(10.0, gainDb / 40.0);
  const w0 = (TWO_PI * f) / sr;
  const c = Math.cos(w0);
  const s = Math.sin(w0);
  const twoSqrtAAlpha = 2.0 * Math.sqrt(A) * (s / (2.0 * q));
  const a0 = A + 1.0 - (A - 1.0) * c + twoSqrtAAlpha;
  return {
    b0: (A * (A + 1.0 + (A - 1.0) * c + twoSqrtAAlpha)) / a0,
    b1: (-2.0 * A * (A - 1.0 + (A + 1.0) * c)) / a0,
    b2: (A * (A + 1.0 + (A - 1.0) * c - twoSqrtAAlpha)) / a0,
    a1: (2.0 * (A - 1.0 - (A + 1.0) * c)) / a0,
    a2: (A + 1.0 - (A - 1.0) * c - twoSqrtAAlpha) / a0,
  };
}

function biquadCoeffsPeakEQ(fc, sr, gainDb, q = 1.1) {
  const f = clamp(fc, 40, 0.45 * sr);
  const A = Math.pow(10.0, gainDb / 40.0);
  const w0 = (TWO_PI * f) / sr;
  const c = Math.cos(w0);
  const s = Math.sin(w0);
  const alpha = s / (2.0 * q);
  const a0 = 1.0 + alpha / A;
  return {
    b0: (1.0 + alpha * A) / a0,
    b1: (-2.0 * c) / a0,
    b2: (1.0 - alpha * A) / a0,
    a1: (-2.0 * c) / a0,
    a2: (1.0 - alpha / A) / a0,
  };
}

function runBiquad(input, coeffs, out = null) {
  const n = input.length;
  const y = out || new Float64Array(n);
  const { b0, b1, b2, a1, a2 } = coeffs;
  let z1 = 0.0;
  let z2 = 0.0;
  for (let i = 0; i < n; i++) {
    const x = input[i];
    const yi = b0 * x + z1;
    z1 = b1 * x - a1 * yi + z2;
    z2 = b2 * x - a2 * yi;
    y[i] = yi;
  }
  return y;
}

function runBandpass(input, fLow, fHigh, sr, out = null, hpStages = 1, lpStages = 1) {
  const lo = clamp(fLow, 15, 0.42 * sr);
  const hi = clamp(Math.max(fHigh, lo + 40), lo + 40, 0.46 * sr);
  const hpC = biquadCoeffsHPF(lo, sr, 0.7071);
  const lpC = biquadCoeffsLPF(hi, sr, 0.7071);
  let buf = runBiquad(input, hpC, out);
  for (let s = 1; s < hpStages; s++) {
    buf = runBiquad(buf, hpC, buf);
  }
  for (let s = 0; s < lpStages; s++) {
    buf = runBiquad(buf, lpC, buf);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// O(N) 3-Pass Boxcar Gaussian Approximation & PCHIP Interpolation
// ---------------------------------------------------------------------------

function boxBlurPass(src, dst, radius) {
  const n = src.length;
  if (n === 0 || radius <= 0) {
    dst.set(src);
    return;
  }
  const r = Math.min(radius, n - 1);
  const invW = 1.0 / (2 * r + 1);

  let sum = src[0] * (r + 1);
  for (let k = 1; k <= r; k++) {
    sum += src[k];
  }
  dst[0] = sum * invW;

  for (let i = 1; i < n; i++) {
    const outIdx = i - r - 1;
    const inIdx = i + r;
    sum -= src[outIdx < 0 ? 0 : outIdx];
    sum += src[inIdx >= n ? n - 1 : inIdx];
    dst[i] = sum * invW;
  }
}

function gaussianSmooth3Pass(src, sigmaSamples, scratchA, scratchB) {
  const n = src.length;
  if (n <= 2 || sigmaSamples < 0.5) {
    const out = new Float64Array(n);
    out.set(src);
    return out;
  }
  const r = Math.max(1, Math.round((Math.sqrt(4.0 * sigmaSamples * sigmaSamples + 1.0) - 1.0) * 0.5));
  boxBlurPass(src, scratchA, r);
  boxBlurPass(scratchA, scratchB, r);
  const out = new Float64Array(n);
  boxBlurPass(scratchB, out, r);
  return out;
}

function pchipEval(ts, ys, numSamples, sr) {
  const m = ts.length;
  const out = new Float64Array(numSamples);
  if (m === 0) return out;
  if (m === 1) {
    out.fill(ys[0]);
    return out;
  }

  const h = new Float64Array(m - 1);
  const delta = new Float64Array(m - 1);
  for (let i = 0; i < m - 1; i++) {
    const dt = Math.max(1e-7, ts[i + 1] - ts[i]);
    h[i] = dt;
    delta[i] = (ys[i + 1] - ys[i]) / dt;
  }

  const d = new Float64Array(m);
  if (m === 2) {
    d[0] = delta[0];
    d[1] = delta[0];
  } else {
    for (let i = 1; i < m - 1; i++) {
      if (delta[i - 1] * delta[i] <= 0.0) {
        d[i] = 0.0;
      } else {
        const w1 = 2.0 * h[i] + h[i - 1];
        const w2 = h[i] + 2.0 * h[i - 1];
        d[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
      }
    }
    let d0 = ((2.0 * h[0] + h[1]) * delta[0] - h[0] * delta[1]) / (h[0] + h[1]);
    if (d0 * delta[0] <= 0.0) {
      d0 = 0.0;
    } else if (delta[0] * delta[1] < 0.0 && Math.abs(d0) > Math.abs(3.0 * delta[0])) {
      d0 = 3.0 * delta[0];
    }
    d[0] = d0;

    let dn =
      ((2.0 * h[m - 2] + h[m - 3]) * delta[m - 2] - h[m - 2] * delta[m - 3]) /
      (h[m - 2] + h[m - 3]);
    if (dn * delta[m - 2] <= 0.0) {
      dn = 0.0;
    } else if (delta[m - 2] * delta[m - 3] < 0.0 && Math.abs(dn) > Math.abs(3.0 * delta[m - 2])) {
      dn = 3.0 * delta[m - 2];
    }
    d[m - 1] = dn;
  }

  const invSr = 1.0 / sr;
  let seg = 0;
  const tFirst = ts[0];
  const tLast = ts[m - 1];

  for (let i = 0; i < numSamples; i++) {
    const t = i * invSr;
    if (t <= tFirst) {
      out[i] = ys[0];
      continue;
    }
    if (t >= tLast) {
      out[i] = ys[m - 1];
      continue;
    }
    while (seg < m - 2 && t >= ts[seg + 1]) {
      seg++;
    }
    const hi = h[seg];
    const s = (t - ts[seg]) / hi;
    const s2 = s * s;
    const s3 = s2 * s;
    const h00 = 2.0 * s3 - 3.0 * s2 + 1.0;
    const h10 = s3 - 2.0 * s2 + s;
    const h01 = -2.0 * s3 + 3.0 * s2;
    const h11 = s3 - s2;
    out[i] = h00 * ys[seg] + h10 * hi * d[seg] + h01 * ys[seg + 1] + h11 * hi * d[seg + 1];
  }
  return out;
}

function buildLandmarkMask(landmarks, numSamples, sr, sigma = 0.015) {
  const mask = new Float64Array(numSamples);
  if (!landmarks || landmarks.length === 0) return mask;
  const inv2Sig2 = 0.5 / (sigma * sigma);
  const halfWin = Math.ceil(sigma * 3.6 * sr);
  const invSr = 1.0 / sr;

  for (let k = 0; k < landmarks.length; k++) {
    const tLm = landmarks[k];
    const center = Math.round(tLm * sr);
    const i0 = Math.max(0, center - halfWin);
    const i1 = Math.min(numSamples - 1, center + halfWin);
    for (let i = i0; i <= i1; i++) {
      const dt = i * invSr - tLm;
      const g = Math.exp(-dt * dt * inv2Sig2);
      if (g > mask[i]) mask[i] = g;
    }
  }
  return mask;
}

function makeDualScaleTrack(ts, ys, numSamples, sr, lmMask, fastLandmarks, scratchA, scratchB, mode = 'source') {
  const raw = pchipEval(ts, ys, numSamples, sr);
  if (mode === 'fast') {
    return gaussianSmooth3Pass(raw, 0.0020 * sr, scratchA, scratchB);
  }
  if (mode === 'pitch') {
    return gaussianSmooth3Pass(raw, 0.0235 * sr, scratchA, scratchB);
  }
  if (mode === 'formant') {
    const slow = gaussianSmooth3Pass(raw, 0.0110 * sr, scratchA, scratchB);
    if (!fastLandmarks || !lmMask) {
      return slow;
    }
    const mediumFast = gaussianSmooth3Pass(raw, 0.0048 * sr, scratchA, scratchB);
    for (let i = 0; i < numSamples; i++) {
      const w = 0.55 * lmMask[i];
      slow[i] = slow[i] * (1.0 - w) + mediumFast[i] * w;
    }
    return slow;
  }

  const fastSigma = 0.0022 * sr;
  const slowSigma = 0.0125 * sr;
  const slow = gaussianSmooth3Pass(raw, slowSigma, scratchA, scratchB);
  if (!fastLandmarks || !lmMask) {
    return slow;
  }
  const fast = gaussianSmooth3Pass(raw, fastSigma, scratchA, scratchB);
  for (let i = 0; i < numSamples; i++) {
    const w = lmMask[i];
    slow[i] = slow[i] * (1.0 - w) + fast[i] * w;
  }
  return slow;
}

// ---------------------------------------------------------------------------
// 4x Oversampled Continuous-Phase Fant LF Glottal Source (LUT-Accelerated)
// ---------------------------------------------------------------------------

function solveLfCycleParams(rd) {
  const rdSafe = clamp(rd, 0.5, 2.5);
  const Rap = clamp((-1.08 + 4.02 * rdSafe) / 100.0, 0.0075, 0.17);
  const Rkp = clamp((22.4 + 11.8 * rdSafe) / 100.0, 0.25, 0.54);
  const te = clamp(0.36 + 0.21 * rdSafe, 0.44, 0.84);
  const tp = te / (1.0 + Rkp);
  const Tr = Math.max(1.0 - te, 0.08);
  const ta = Math.min(Rap, 0.82 * Tr);

  const ratio = ta / Tr;
  let uLo = 1e-5;
  let uHi = Tr / ta + 2.0;
  for (let iter = 0; iter < 48; iter++) {
    const uMid = 0.5 * (uLo + uHi);
    const fMid = ratio * uMid - (1.0 - Math.exp(-uMid));
    if (fMid < 0.0) {
      uLo = uMid;
    } else {
      uHi = uMid;
    }
  }
  const u = 0.5 * (uLo + uHi);
  const eps = u / Tr;
  const expNegU = Math.exp(-u);
  const Iret = -(1.0 / eps - (Tr * expNegU) / Math.max(1e-12, 1.0 - expNegU));

  const wg = Math.PI / tp;
  const wgTe = wg * te;
  const sinWgTe = Math.sin(wgTe);
  const cotWgTe = Math.cos(wgTe) / sinWgTe;

  function evalIopen(alpha) {
    const expAT = Math.exp(clamp(alpha * te, -60, 60));
    const num = alpha - wg * cotWgTe + wg / (expAT * sinWgTe);
    return -num / (alpha * alpha + wg * wg);
  }

  let aLo = -12.0 / te;
  let aHi = wg * Math.abs(cotWgTe) + 8.0 / te;
  while (evalIopen(aLo) + Iret < 0.0 && aLo > -80.0 / te) aLo *= 1.5;
  while (evalIopen(aHi) + Iret > 0.0 && aHi < 80.0 / te) aHi *= 1.5;

  for (let iter = 0; iter < 50; iter++) {
    const aMid = 0.5 * (aLo + aHi);
    if (evalIopen(aMid) + Iret > 0.0) {
      aLo = aMid;
    } else {
      aHi = aMid;
    }
  }
  const alpha = 0.5 * (aLo + aHi);

  return { rdSafe, te, tp, Tr, ta, eps, alpha, wg, sinWgTe, expNegU };
}

const LF_RD_MIN = 0.5;
const LF_RD_MAX = 2.5;
const LF_RD_STEPS = 64; // 65 rows (step = 0.03125)
const LF_PHASE_N = 2048;
let CACHED_LF_LUT = null;

function getLfLut() {
  if (CACHED_LF_LUT) return CACHED_LF_LUT;
  const rows = LF_RD_STEPS + 1;
  const stride = LF_PHASE_N + 1; // +1 guard point for wrap-around linear interpolation
  const wave = new Float64Array(rows * stride);
  const open = new Float64Array(rows * stride);
  const eTmp = new Float64Array(LF_PHASE_N);
  const wTmp = new Float64Array(LF_PHASE_N);
  const invN = 1.0 / LF_PHASE_N;

  for (let r = 0; r < rows; r++) {
    const rd = LF_RD_MIN + (r * (LF_RD_MAX - LF_RD_MIN)) / LF_RD_STEPS;
    const lf = solveLfCycleParams(rd);
    const { te, eps, alpha, wg, sinWgTe, expNegU } = lf;
    const openNorm = -1.0 / (Math.exp(alpha * te) * sinWgTe);
    const retDenom = Math.max(1e-12, 1.0 - expNegU);
    const invTe = 1.0 / te;

    let sumE = 0.0;
    let sumW = 0.0;
    for (let k = 0; k < LF_PHASE_N; k++) {
      const tau = k * invN;
      let val;
      if (tau < te) {
        val = openNorm * Math.exp(alpha * tau) * Math.sin(wg * tau);
      } else {
        val = -(Math.exp(-eps * (tau - te)) - expNegU) / retDenom;
      }
      const sPi = Math.sin(Math.PI * tau);
      const w = sPi * sPi;
      eTmp[k] = val;
      wTmp[k] = w;
      sumE += val;
      sumW += w;
    }
    const dcCoeff = sumW > 1e-12 ? sumE / sumW : 0.0;
    const rowOff = r * stride;
    for (let k = 0; k < LF_PHASE_N; k++) {
      const tau = k * invN;
      wave[rowOff + k] = eTmp[k] - dcCoeff * wTmp[k];
      if (tau < te) {
        const sOpen = Math.sin(Math.PI * tau * invTe);
        open[rowOff + k] = sOpen > 0.0 ? Math.pow(sOpen, 1.22) : 0.0;
      } else {
        open[rowOff + k] = 0.0;
      }
    }
    wave[rowOff + LF_PHASE_N] = wave[rowOff];
    open[rowOff + LF_PHASE_N] = open[rowOff];
  }

  CACHED_LF_LUT = { wave, open, stride };
  return CACHED_LF_LUT;
}

function designLowpassSincFIR(taps, cutoffNorm) {
  const half = (taps - 1) >> 1;
  const h = new Float64Array(taps);
  let sum = 0.0;
  for (let i = 0; i < taps; i++) {
    const m = i - half;
    const sinc = m === 0 ? 2.0 * cutoffNorm : Math.sin(TWO_PI * cutoffNorm * m) / (Math.PI * m);
    const x = (TWO_PI * i) / (taps - 1);
    const win = 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2.0 * x) - 0.01168 * Math.cos(3.0 * x);
    h[i] = sinc * win;
    sum += h[i];
  }
  const invSum = 1.0 / sum;
  for (let i = 0; i < taps; i++) h[i] *= invSum;
  return h;
}

function generateGlottalSource({ f0Arr, avArr, rdArr, creakArr, f0Ref, sr, oversample, seed }) {
  const n = f0Arr.length;
  const os = Math.max(2, oversample | 0);
  const srOS = sr * os;
  const invSrOS = 1.0 / srOS;
  const nOS = n * os;
  const safeF0Ref = Number.isFinite(f0Ref) && f0Ref > 0 ? clamp(f0Ref, 48.0, 620.0) : 180.0;
  // Sample-rate-invariant parameter smoothing (~0.47 ms time constant, equivalent to 0.012 @ 176.4 kHz)
  const glottalSmoothAlpha = 1.0 - Math.exp((-TWO_PI * 339.0) / srOS);

  const glottalOS = new Float64Array(nOS);
  const openEnvOS = new Float64Array(nOS);
  const { wave: lfWave, open: lfOpen, stride: lfStride } = getLfLut();

  const rand = createPrng(seed ^ 0x9e3779b9);
  const driftNoise = generateGaussianNoise(n, seed ^ 0x517cc1b7);
  const driftLP = runBiquad(driftNoise, biquadCoeffsLPF(3.8, sr), driftNoise);
  let dSumSq = 0.0;
  for (let i = 0; i < n; i++) dSumSq += driftLP[i] * driftLP[i];
  const dScale = dSumSq > 1e-12 ? 0.0042 / Math.sqrt(dSumSq / n) : 0.0;

  let cycleIdx = 0;
  let shimmerState = 0.0;
  let jitterState = 0.0;
  let vibPhase = rand() * TWO_PI;
  let voicedDurSec = 0.0;

  // Cycle-synchronous states updated smoothly at every glottal closure boundary
  let activeVoicing = false;
  let phase = 0.0;
  let curRdF = 24.0;
  let smoothRdF = 24.0;
  let curAmpScale = 0.0;
  let smoothAmpScale = 0.0;
  let curFreqMul = 1.0;

  const startNewCycle = (baseIdx) => {
    const av = avArr[baseIdx];
    const rdBase = rdArr[baseIdx];
    const creak = creakArr ? clamp(creakArr[baseIdx], 0.0, 1.0) : 0.0;

    const rGauss = (rand() + rand() + rand() - 1.5) * 0.85;
    shimmerState = 0.82 * shimmerState + 0.18 * rGauss;
    const shimmer = clamp(0.0055 * shimmerState, -0.015, 0.015);

    const jGauss = (rand() + rand() - 1.0) * 0.9;
    jitterState = 0.78 * jitterState + 0.22 * jGauss;
    const microJitter = clamp(0.00085 * jitterState, -0.0024, 0.0024);

    const drift = driftLP[baseIdx] * dScale;
    // Gentle physiological micro-vibrato (~5.2 Hz) that blooms only on sustained vowels (> 95 ms)
    const vibDepth = voicedDurSec > 0.095
      ? 0.0034 * Math.min(1.0, (voicedDurSec - 0.095) / 0.110)
      : 0.0;
    const vibMod = vibDepth * Math.sin(vibPhase);

    let freqMul = 1.0 + drift + microJitter + vibMod;
    let ampCreak = 1.0;
    let rdEff = rdBase;

    // F0-adaptive physical vocal-fold collision snap: keeps physical return time ta (~0.08-0.11 ms)
    // brisk even at lower pitch registers (male baritone & Tone 3/4 dips) so harmonics don't dull!
    const f0Base = clamp(f0Arr[baseIdx], 48.0, 620.0);
    rdEff -= 0.09 * clamp((215.0 - f0Base) / 115.0, 0.0, 1.0);

    // Crisp modal adduction in vowel core; gentle softening only at very low amplitude edges
    if (av < 0.42) {
      rdEff += 0.16 * (0.42 - av);
    }

    if (creak > 0.05) {
      const alt = cycleIdx & 1 ? 1.0 : -1.0;
      freqMul *= 1.0 + alt * 0.10 * creak + (rand() - 0.5) * 0.035 * creak;
      ampCreak = 1.0 - (cycleIdx & 1 ? 0.17 * creak : 0.0);
      rdEff = clamp(rdEff - 0.12 * creak, 0.65, 2.45);
    }

    rdEff = clamp(rdEff, LF_RD_MIN, LF_RD_MAX);
    curRdF = ((rdEff - LF_RD_MIN) / (LF_RD_MAX - LF_RD_MIN)) * LF_RD_STEPS;
    curFreqMul = freqMul;

    const f0Approx = clamp(f0Arr[baseIdx] * freqMul, 48.0, 620.0);
    curAmpScale =
      ampCreak *
      (1.0 + shimmer) *
      Math.pow(f0Approx / safeF0Ref, 0.22) *
      Math.pow(0.95 / rdEff, 0.18);
    cycleIdx++;
  };

  for (let p = 0; p < nOS; p++) {
    const baseIdx = Math.min(n - 1, (p / os) | 0);
    const av = avArr[baseIdx];

    if (!activeVoicing) {
      if (av < 1e-4) {
        voicedDurSec = 0.0;
        continue;
      }
      activeVoicing = true;
      phase = 0.0;
      voicedDurSec = 0.0;
      startNewCycle(baseIdx);
      smoothRdF = curRdF;
      smoothAmpScale = curAmpScale;
    }

    smoothRdF += glottalSmoothAlpha * (curRdF - smoothRdF);
    smoothAmpScale += glottalSmoothAlpha * (curAmpScale - smoothAmpScale);

    const rIdx = Math.min(LF_RD_STEPS - 1, smoothRdF | 0);
    const rFrac = smoothRdF - rIdx;
    const row0 = rIdx * lfStride;
    const row1 = row0 + lfStride;

    const pScaled = phase * LF_PHASE_N;
    const kIdx = pScaled | 0;
    const kFrac = pScaled - kIdx;

    const w0 = lfWave[row0 + kIdx] + kFrac * (lfWave[row0 + kIdx + 1] - lfWave[row0 + kIdx]);
    const w1 = lfWave[row1 + kIdx] + kFrac * (lfWave[row1 + kIdx + 1] - lfWave[row1 + kIdx]);
    const eVal = w0 + rFrac * (w1 - w0);

    const o0 = lfOpen[row0 + kIdx] + kFrac * (lfOpen[row0 + kIdx + 1] - lfOpen[row0 + kIdx]);
    const o1 = lfOpen[row1 + kIdx] + kFrac * (lfOpen[row1 + kIdx + 1] - lfOpen[row1 + kIdx]);
    const oVal = o0 + rFrac * (o1 - o0);

    glottalOS[p] = eVal * av * smoothAmpScale;
    openEnvOS[p] = av > 1e-4 ? oVal : 0.0;

    const f0Inst = clamp(f0Arr[baseIdx] * curFreqMul, 48.0, 620.0);
    phase += f0Inst * invSrOS;
    vibPhase += TWO_PI * 5.25 * invSrOS;
    if (av > 0.15) {
      voicedDurSec += invSrOS;
    } else {
      voicedDurSec = Math.max(0.0, voicedDurSec - 2.0 * invSrOS);
    }

    if (phase >= 1.0) {
      phase -= 1.0;
      if (av < 1e-4) {
        activeVoicing = false;
        phase = 0.0;
      } else {
        startNewCycle(baseIdx);
      }
    }
  }

  const firTaps = os * 16 + 1;
  const fir = designLowpassSincFIR(firTaps, 0.472 / os);
  const half = (firTaps - 1) >> 1;

  const glottal = new Float64Array(n);
  const openEnv = new Float64Array(n);
  const invOs = 1.0 / os;

  for (let i = 0; i < n; i++) {
    const center = i * os;
    let acc = 0.0;
    let jStart = 0;
    let jEnd = firTaps;
    const base = center - half;
    if (base < 0) jStart = -base;
    if (base + firTaps > nOS) jEnd = nOS - base;
    for (let j = jStart; j < jEnd; j++) {
      acc += glottalOS[base + j] * fir[j];
    }
    glottal[i] = acc;

    let envSum = 0.0;
    for (let k = 0; k < os; k++) {
      envSum += openEnvOS[center + k];
    }
    openEnv[i] = envSum * invOs;
  }

  return { glottal, openEnv };
}

// ---------------------------------------------------------------------------
// Unconditionally Stable Normal-Form Complex Resonators & Pole-Zero Branches
// ---------------------------------------------------------------------------

export function runNormalFormResonator(
  x,
  fArr,
  bwArr,
  sr,
  out,
  openEnv = null,
  avArr = null,
  deltaBwOpen = 0.0
) {
  const n = x.length;
  const hop = Math.max(1, Math.round(sr * 0.001));
  const maxF = 0.42 * sr;
  const nyqGuardStart = 0.34 * sr;
  const nyqGuardSpan = Math.max(1.0, maxF - nyqGuardStart);
  const piOverSr = Math.PI / sr;
  const twoPiOverSr = TWO_PI / sr;
  const cOpenConst = deltaBwOpen > 0.0 ? piOverSr * deltaBwOpen : 0.0;

  let zr = 0.0;
  let zi = 0.0;

  let f0 = clamp(typeof fArr === 'number' ? fArr : fArr[0], 110.0, maxF);
  const minBw0 = f0 > nyqGuardStart ? 35.0 + ((f0 - nyqGuardStart) / nyqGuardSpan) * 420.0 : 35.0;
  let bw0 = clamp(typeof bwArr === 'number' ? bwArr : bwArr[0], minBw0, 2400.0);
  let r0 = Math.exp(-piOverSr * bw0);
  let w0 = twoPiOverSr * f0;
  let cos0 = Math.cos(w0);
  let sin0 = Math.sin(w0);

  const useOpenMod = deltaBwOpen > 0.0 && openEnv !== null && avArr !== null;

  for (let segStart = 0; segStart < n; segStart += hop) {
    const segEnd = Math.min(n, segStart + hop);
    const segLen = segEnd - segStart;
    const nextIdx = Math.min(n - 1, segEnd);

    const f1 = clamp(typeof fArr === 'number' ? fArr : fArr[nextIdx], 110.0, maxF);
    const minBw1 = f1 > nyqGuardStart ? 35.0 + ((f1 - nyqGuardStart) / nyqGuardSpan) * 420.0 : 35.0;
    const bw1 = clamp(typeof bwArr === 'number' ? bwArr : bwArr[nextIdx], minBw1, 2400.0);
    const r1 = Math.exp(-piOverSr * bw1);
    const w1 = twoPiOverSr * f1;
    const cos1 = Math.cos(w1);
    const sin1 = Math.sin(w1);

    const invLen = 1.0 / segLen;
    const dr = (r1 - r0) * invLen;
    const dcos = (cos1 - cos0) * invLen;
    const dsin = (sin1 - sin0) * invLen;

    let r = r0;
    let cw = cos0;
    let sw = sin0;

    if (!useOpenMod) {
      for (let i = segStart; i < segEnd; i++) {
        const pr = r * cw;
        const pi = r * sw;
        const poleModSq = pr * pr + pi * pi;
        const g = (1.0 - 2.0 * pr + poleModSq) / (pi + 1e-12);
        const nextZr = pr * zr - pi * zi + g * x[i];
        const nextZi = pi * zr + pr * zi;
        zr = nextZr;
        zi = nextZi;
        out[i] = zi;
        r += dr;
        cw += dcos;
        sw += dsin;
      }
    } else {
      for (let i = segStart; i < segEnd; i++) {
        let rEff = r;
        if (avArr[i] > 0.05) {
          const dm = cOpenConst * openEnv[i];
          rEff = r * (1.0 - dm + 0.5 * dm * dm - (dm * dm * dm) * 0.1666666667);
        }
        const pr = rEff * cw;
        const pi = rEff * sw;
        const poleModSq = pr * pr + pi * pi;
        const g = (1.0 - 2.0 * pr + poleModSq) / (pi + 1e-12);
        const nextZr = pr * zr - pi * zi + g * x[i];
        const nextZi = pi * zr + pr * zi;
        zr = nextZr;
        zi = nextZi;
        out[i] = zi;
        r += dr;
        cw += dcos;
        sw += dsin;
      }
    }

    r0 = r1;
    cos0 = cos1;
    sin0 = sin1;
  }

  return out;
}

export function runPoleZeroBranch(x, fpArr, bwpArr, fzArr, bwzArr, sr, uBuf, out) {
  runNormalFormResonator(x, fpArr, bwpArr, sr, uBuf);

  const n = x.length;
  const hop = Math.max(1, Math.round(sr * 0.001));
  const maxF = 0.42 * sr;
  const piOverSr = Math.PI / sr;
  const twoPiOverSr = TWO_PI / sr;
  const MAX_NYQ_GAIN = 2.0; // +6 dB hard ceiling on combined pole-zero Nyquist gain

  const computePoleRatio = (idx) => {
    const fp = clamp(typeof fpArr === 'number' ? fpArr : fpArr[idx], 110.0, maxF);
    const bwp = clamp(typeof bwpArr === 'number' ? bwpArr : bwpArr[idx], 35.0, 2400.0);
    const rp = Math.exp(-piOverSr * bwp);
    const pCos = rp * Math.cos(twoPiOverSr * fp);
    const rp2 = rp * rp;
    const dp = Math.max(1e-9, 1.0 - 2.0 * pCos + rp2);
    const np = Math.max(1e-6, 1.0 + 2.0 * pCos + rp2);
    return dp / np;
  };

  let pRatio0 = computePoleRatio(0);
  let fz0 = clamp(typeof fzArr === 'number' ? fzArr : fzArr[0], 110.0, maxF);
  let bwz0 = clamp(typeof bwzArr === 'number' ? bwzArr : bwzArr[0], 35.0, 2400.0);
  let rz0 = Math.exp(-piOverSr * bwz0);
  let c1_0 = -2.0 * rz0 * Math.cos(twoPiOverSr * fz0);
  let c2_0 = rz0 * rz0;

  let u1 = 0.0;
  let u2 = 0.0;

  for (let segStart = 0; segStart < n; segStart += hop) {
    const segEnd = Math.min(n, segStart + hop);
    const segLen = segEnd - segStart;
    const nextIdx = Math.min(n - 1, segEnd);

    const pRatio1 = computePoleRatio(nextIdx);
    const fz1 = clamp(typeof fzArr === 'number' ? fzArr : fzArr[nextIdx], 110.0, maxF);
    const bwz1 = clamp(typeof bwzArr === 'number' ? bwzArr : bwzArr[nextIdx], 35.0, 2400.0);
    const rz1 = Math.exp(-piOverSr * bwz1);
    const c1_1 = -2.0 * rz1 * Math.cos(twoPiOverSr * fz1);
    const c2_1 = rz1 * rz1;

    const invLen = 1.0 / segLen;
    const dc1 = (c1_1 - c1_0) * invLen;
    const dc2 = (c2_1 - c2_0) * invLen;
    const dpRatio = (pRatio1 - pRatio0) * invLen;

    let c1 = c1_0;
    let c2 = c2_0;
    let pRatio = pRatio0;

    for (let i = segStart; i < segEnd; i++) {
      const u0 = uBuf[i];
      const dcDenom = 1.0 + c1 + c2;
      const nyqZeroMag = Math.max(1e-6, 1.0 - c1 + c2);
      const minSafeDenom = (pRatio * nyqZeroMag) / MAX_NYQ_GAIN;
      const norm = Math.max(dcDenom, minSafeDenom, 1e-6);
      out[i] = (u0 + c1 * u1 + c2 * u2) / norm;
      u2 = u1;
      u1 = u0;
      c1 += dc1;
      c2 += dc2;
      pRatio += dpRatio;
    }

    c1_0 = c1_1;
    c2_0 = c2_1;
    pRatio0 = pRatio1;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Click-Free Physical Front-Cavity Consonant Synthesizer
// ---------------------------------------------------------------------------

function rmsNormalizeSlice(buf, offset, len) {
  let sq = 0.0;
  for (let k = 0; k < len; k++) {
    const v = buf[offset + k];
    sq += v * v;
  }
  const rms = Math.sqrt(sq / Math.max(1, len));
  return rms > 1e-12 ? 1.0 / rms : 0.0;
}

function synthesizeConsonantTrack(consonants, n, sr, refRms, eddyFlutter, seed, openEnv = null) {
  const out = new Float64Array(n);
  if (!consonants || consonants.length === 0 || refRms <= 1e-8) return out;

  let flutter = null;
  if (eddyFlutter) {
    const rawF = generateGaussianNoise(n, seed ^ 0x3c6ef372);
    flutter = runBandpass(rawF, 12.0, 32.0, sr, rawF);
    let sq = 0.0;
    for (let i = 0; i < n; i++) sq += flutter[i] * flutter[i];
    const scale = sq > 1e-12 ? 0.046 / Math.sqrt(sq / n) : 0.0;
    for (let i = 0; i < n; i++) {
      flutter[i] = clamp(1.0 + flutter[i] * scale, 0.82, 1.18);
    }
  }

  for (let cIdx = 0; cIdx < consonants.length; cIdx++) {
    const c = consonants[cIdx];
    const kind = c.kind || 'fricative';
    const iStart = Math.max(0, Math.floor(c.start * sr));
    const ringExtra = kind === 'burst' ? Math.round(0.005 * sr) : 0;
    const iEnd = Math.min(n, Math.ceil(c.end * sr) + ringExtra);
    const len = iEnd - iStart;
    if (len < 6) continue;

    const pad = kind === 'burst' ? 0 : Math.min(128, Math.round(0.0035 * sr));
    const workLen = len + pad;
    const raw = generateGaussianNoise(workLen, (seed + cIdx * 7919) ^ 0x243f6a88);

    if (kind === 'burst') {
      const coreLen = Math.max(4, len - ringExtra);
      const atkN = Math.max(3, Math.round((c.attackMs ?? 1.1) * 0.001 * sr));
      const tau = Math.max(2.0, coreLen * (c.decayFrac ?? 0.42));
      for (let k = 0; k < workLen; k++) {
        let env;
        if (k < atkN) {
          env = 0.5 - 0.5 * Math.cos((Math.PI * k) / atkN);
        } else {
          env = Math.exp(-(k - atkN) / tau);
        }
        raw[k] *= env;
      }
      const stepScale = c.stepMix ?? 0.35;
      const stepAtk = Math.max(3, Math.round(0.0009 * sr));
      const stepTau = Math.max(3.0, Math.round(0.0018 * sr));
      for (let k = 0; k < Math.min(workLen, stepAtk + stepTau * 4); k++) {
        const pEnv = k < stepAtk
          ? 0.5 - 0.5 * Math.cos((Math.PI * k) / stepAtk)
          : Math.exp(-(k - stepAtk) / stepTau);
        raw[k] += stepScale * pEnv;
      }
    }

    if (c.useJetModel) {
      // Physical Dipole Oral-Jet + Multi-Mode Cavity Radiation Model (zero double-pole whistle!)
      const bpLow = clamp(c.bpLow ?? 1800, 180, 0.41 * sr);
      const bpHigh = clamp(c.bpHigh ?? 8600, bpLow + 280, 0.455 * sr);
      const hpStages = c.hpStages ?? 2;
      const lpStages = c.lpStages ?? 1;
      const bp = runBandpass(raw, bpLow, bpHigh, sr, new Float64Array(workLen), hpStages, lpStages);

      // Sub-cavity / sublingual antiresonance notch without adding a resonant spike on peak1
      if (c.zeroHz && c.zeroHz > 180 && c.zeroHz < 0.43 * sr) {
        runBiquad(
          bp,
          biquadCoeffsPeakEQ(c.zeroHz, sr, c.zeroDepthDb ?? -13.5, c.zeroQ ?? 1.30),
          bp
        );
      }

      const p1Start = clamp(c.peak1 ?? 3200, 320, 0.445 * sr);
      const p2Start = clamp(c.peak2 ?? 5400, 420, 0.452 * sr);
      const p1End = clamp(c.peak1End ?? p1Start, 320, 0.445 * sr);
      const p2End = clamp(c.peak2End ?? p2Start, 420, 0.452 * sr);
      // Enforce physiological oral-radiation minimum damping so poles never ring like metallic whistles
      const bw1 = Math.max(p1Start * 0.17, c.bw1 ?? p1Start * 0.20);
      const bw2 = Math.max(p2Start * 0.18, c.bw2 ?? p2Start * 0.21);

      let p1Arg = p1Start;
      let p2Arg = p2Start;
      if (Math.abs(p1End - p1Start) > 5 || Math.abs(p2End - p2Start) > 5) {
        p1Arg = new Float64Array(workLen);
        p2Arg = new Float64Array(workLen);
        const glideStartFrac = clamp(c.glideStart ?? 0.38, 0.0, 0.90);
        for (let k = 0; k < workLen; k++) {
          const u = k <= pad ? 0.0 : clamp((k - pad) / Math.max(1, len - 1), 0.0, 1.0);
          const g = u <= glideStartFrac
            ? 0.0
            : 0.5 - 0.5 * Math.cos(Math.PI * ((u - glideStartFrac) / (1.0 - glideStartFrac)));
          p1Arg[k] = p1Start + g * (p1End - p1Start);
          p2Arg[k] = p2Start + g * (p2End - p2Start);
        }
      }

      const r1 = new Float64Array(workLen);
      const r2 = new Float64Array(workLen);
      runNormalFormResonator(bp, p1Arg, bw1, sr, r1);
      runNormalFormResonator(bp, p2Arg, bw2, sr, r2);

      // Broadband obstacle-jet dipole continuum (gives silky natural air texture instead of hollow tubes)
      const jetLo = clamp(c.jetLow ?? p1Start * 0.88, 400, 0.42 * sr);
      const jetHi = clamp(c.jetHigh ?? bpHigh, jetLo + 300, 0.455 * sr);
      const jetBuf = runBandpass(bp, jetLo, jetHi, sr, new Float64Array(workLen), 1, 1);
      if (c.tiltDbPerOct !== 0) {
        const shelfHz = clamp(Math.sqrt(jetLo * jetHi), 1200, 0.40 * sr);
        runBiquad(jetBuf, biquadCoeffsHighShelf(shelfHz, sr, c.jetShelfDb ?? 2.5, 0.65), jetBuf);
      }

      const g1 = rmsNormalizeSlice(r1, pad, len);
      const g2 = rmsNormalizeSlice(r2, pad, len);
      const gJ = rmsNormalizeSlice(jetBuf, pad, len);

      const w1 = c.w1 ?? 0.48;
      const w2 = c.w2 ?? 0.30;
      const wJ = c.jetMix ?? 0.28;

      const shaped = new Float64Array(len);
      for (let k = 0; k < len; k++) {
        shaped[k] =
          w1 * r1[k + pad] * g1 +
          w2 * r2[k + pad] * g2 +
          wJ * jetBuf[k + pad] * gJ;
      }

      // Ear-canal resonance comfort dip (3.5-4.1 kHz) to eliminate sibilant harshness
      const earDipDb = Math.min(-3.4, (c.earDipDb ?? -3.4) - 0.8);
      if (earDipDb < -0.1 && 3700 < 0.43 * sr) {
        runBiquad(shaped, biquadCoeffsPeakEQ(c.earDipHz ?? 3680, sr, earDipDb, 1.10), shaped);
      }

      if (c.softLpHz && c.softLpHz < 0.45 * sr) {
        runBiquad(shaped, biquadCoeffsLPF(c.softLpHz, sr, 0.62), shaped);
      }

      // For aspirated affricates, gently warm the upper edge in final 35% without losing place identity
      if (c.manner === 'affricate_asp') {
        const softCut = clamp(p2Start * 1.05, 2800, 0.43 * sr);
        const softBuf = runBiquad(shaped, biquadCoeffsLPF(softCut, sr, 0.65));
        const holdF = clamp(c.holdFrac ?? 0.58, 0.30, 0.82);
        for (let k = 0; k < len; k++) {
          const u = k / Math.max(1, len - 1);
          if (u > holdF) {
            const m = 0.5 - 0.5 * Math.cos(Math.PI * ((u - holdF) / (1.0 - holdF)));
            shaped[k] = shaped[k] * (1.0 - 0.45 * m) + softBuf[k] * (0.45 * m);
          }
        }
      }

      const env = new Float64Array(len);
      const manner = c.manner || (kind === 'affricate' ? 'affricate_unasp' : 'fricative_sib');

      if (manner === 'affricate_unasp') {
        // Crisp plosive-affricate release edge + initial oral-pressure release crest + brisk decay
        const atkN = Math.max(3, Math.min(Math.floor(len * 0.14), Math.round((c.attackMs ?? 1.3) * 0.001 * sr)));
        const burstEnd = Math.max(atkN + 2, Math.min(Math.floor(len * 0.32), atkN + Math.round(0.007 * sr)));
        const endFloor = clamp(c.endFloor ?? 0.14, 0.0, 0.45);
        const tailN = Math.max(4, Math.round(0.0055 * sr));
        for (let k = 0; k < len; k++) {
          let e;
          if (k < atkN) {
            e = (0.5 - 0.5 * Math.cos((Math.PI * k) / atkN)) * 1.36;
          } else if (k <= burstEnd) {
            const ub = (k - atkN) / Math.max(1, burstEnd - atkN);
            e = 1.36 - 0.36 * (0.5 - 0.5 * Math.cos(Math.PI * ub));
          } else {
            const u = (k - burstEnd) / Math.max(1, len - 1 - burstEnd);
            e = endFloor + (1.0 - endFloor) * Math.pow(1.0 - u, 1.48);
          }
          if (len - 1 - k < tailN) {
            e *= 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / tailN);
          }
          env[k] = e;
        }
      } else if (manner === 'affricate_asp') {
        // Crisp release transient -> sustained homorganic sibilance -> continuous seamless taper right into tVoi
        const atkN = Math.max(3, Math.min(Math.floor(len * 0.10), Math.round((c.attackMs ?? 1.4) * 0.001 * sr)));
        const burstEnd = Math.max(atkN + 2, atkN + Math.round(0.006 * sr));
        const holdIdx = Math.max(burstEnd + 2, Math.floor(len * clamp(c.holdFrac ?? 0.58, 0.32, 0.82)));
        const tailFloor = clamp(c.endFloor ?? 0.22, 0.0, 0.45);
        const tailN = Math.max(4, Math.round(0.007 * sr));
        for (let k = 0; k < len; k++) {
          let e;
          if (k < atkN) {
            e = (0.5 - 0.5 * Math.cos((Math.PI * k) / atkN)) * 1.24;
          } else if (k <= burstEnd) {
            const ub = (k - atkN) / Math.max(1, burstEnd - atkN);
            e = 1.24 - 0.22 * (0.5 - 0.5 * Math.cos(Math.PI * ub));
          } else if (k <= holdIdx) {
            const uh = (k - burstEnd) / Math.max(1, holdIdx - burstEnd);
            e = 1.02 - 0.07 * uh;
          } else {
            const u = (k - holdIdx) / Math.max(1, len - 1 - holdIdx);
            const cosFade = 0.5 + 0.5 * Math.cos(Math.PI * Math.pow(u, 0.82));
            e = tailFloor + (0.95 - tailFloor) * cosFade;
          }
          if (len - 1 - k < tailN) {
            e *= 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / tailN);
          }
          env[k] = e;
        }
      } else {
        // Silky aerodynamic bell-arch envelope for voiceless fricatives (sh/x/s) & voiced approximant (r)
        const atkN = Math.max(6, Math.min(Math.floor(len * 0.44), Math.round((c.attackMs ?? 26) * 0.001 * sr)));
        const relN = Math.max(6, Math.min(Math.floor(len * 0.44), Math.round((c.releaseMs ?? 22) * 0.001 * sr)));
        for (let k = 0; k < len; k++) {
          let e = 1.0;
          if (k < atkN) {
            const ua = k / atkN;
            e = Math.pow(0.5 - 0.5 * Math.cos(Math.PI * ua), 1.15);
          } else if (k >= len - relN) {
            const ur = (len - 1 - k) / relN;
            e = 0.5 - 0.5 * Math.cos(Math.PI * ur);
          }
          const uMid = k / Math.max(1, len - 1);
          e *= 0.88 + 0.16 * Math.sin(Math.PI * Math.pow(uMid, 0.88));
          env[k] = e;
        }
      }

      // Exact post-envelope RMS calibration so ampRel reflects true acoustic consonant-to-vowel ratio
      let envSq = 0.0;
      for (let k = 0; k < len; k++) {
        const v = shaped[k] * env[k];
        envSq += v * v;
      }
      const envRms = Math.sqrt(envSq / len);
      if (envRms < 1e-12) continue;

      const ampRel = c.ampRel ?? 0.14;
      const voiceMod = clamp(c.voiceMod ?? 0.0, 0.0, 0.95);
      const gain = (ampRel * 0.74 * refRms) / envRms;

      for (let k = 0; k < len; k++) {
        const fl = flutter ? flutter[iStart + k] : 1.0;
        const oe = openEnv ? openEnv[iStart + k] : 0.0;
        const vm = voiceMod > 0.0 && openEnv
          ? 1.0 - voiceMod + voiceMod * 1.42 * Math.pow(oe, 0.85)
          : 1.0;
        out[iStart + k] += shaped[k] * env[k] * gain * fl * vm;
      }
      continue;
    }

    const bpLow = clamp(c.bpLow ?? 1200, 160, 0.40 * sr);
    const bpHigh = clamp(c.bpHigh ?? 7200, bpLow + 200, 0.45 * sr);
    const hpStages = c.hpStages ?? (bpLow >= 1700 ? 2 : 1);
    const lpStages = c.lpStages ?? 2;
    let bp = runBandpass(raw, bpLow, bpHigh, sr, raw, hpStages, lpStages);

    if (c.zeroHz && c.zeroHz > 150 && c.zeroHz < 0.44 * sr) {
      const zOut = new Float64Array(workLen);
      const zScratch = new Float64Array(workLen);
      const pRef = clamp(c.peak1 ?? 3200, 300, 0.45 * sr);
      runPoleZeroBranch(bp, pRef, Math.max(260, pRef * 0.22), c.zeroHz, c.zeroBw ?? 320, sr, zScratch, zOut);
      bp = zOut;
    }

    const p1Start = clamp(c.peak1 ?? 3200, 300, 0.45 * sr);
    const p2Start = clamp(c.peak2 ?? 5200, 400, 0.45 * sr);
    const p1End = clamp(c.peak1End ?? p1Start, 300, 0.45 * sr);
    const p2End = clamp(c.peak2End ?? p2Start, 400, 0.45 * sr);
    const bw1 = c.bw1 ?? Math.max(160, p1Start * 0.14);
    const bw2 = c.bw2 ?? Math.max(240, p2Start * 0.17);

    let p1Arg = p1Start;
    let p2Arg = p2Start;
    if (Math.abs(p1End - p1Start) > 5 || Math.abs(p2End - p2Start) > 5) {
      p1Arg = new Float64Array(workLen);
      p2Arg = new Float64Array(workLen);
      const glideStartFrac = clamp(c.glideStart ?? 0.45, 0.0, 0.92);
      for (let k = 0; k < workLen; k++) {
        const u = k <= pad ? 0.0 : clamp((k - pad) / Math.max(1, len - 1), 0.0, 1.0);
        const g = u <= glideStartFrac
          ? 0.0
          : 0.5 - 0.5 * Math.cos(Math.PI * ((u - glideStartFrac) / (1.0 - glideStartFrac)));
        p1Arg[k] = p1Start + g * (p1End - p1Start);
        p2Arg[k] = p2Start + g * (p2End - p2Start);
      }
    }

    const r1 = new Float64Array(workLen);
    const r2 = new Float64Array(workLen);
    runNormalFormResonator(bp, p1Arg, bw1, sr, r1);
    runNormalFormResonator(bp, p2Arg, bw2, sr, r2);

    const mix2 = c.peak2Mix ?? 0.36;
    const mix1 = 1.0 - 0.35 * mix2;
    const shaped = new Float64Array(len);
    for (let k = 0; k < len; k++) {
      shaped[k] = mix1 * r1[k + pad] + mix2 * r2[k + pad];
    }
    if (c.softLpHz && c.softLpHz < 0.45 * sr) {
      runBiquad(shaped, biquadCoeffsLPF(c.softLpHz, sr, 0.65), shaped);
    }

    const ampRel = c.ampRel ?? 0.16;
    const voiceMod = clamp(c.voiceMod ?? 0.0, 0.0, 0.95);

    if (kind === 'burst') {
      let peakAbs = 1e-9;
      for (let k = 0; k < len; k++) {
        const a = Math.abs(shaped[k]);
        if (a > peakAbs) peakAbs = a;
      }
      const burstGain = (ampRel * refRms * 0.85) / peakAbs;
      const tailFade = Math.max(4, Math.round(0.0025 * sr));
      for (let k = 0; k < len; k++) {
        let w = 1.0;
        if (len - 1 - k < tailFade) {
          w = 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / tailFade);
        }
        const fl = flutter ? flutter[iStart + k] : 1.0;
        out[iStart + k] += shaped[k] * burstGain * w * fl;
      }
      continue;
    }

    let sumSq = 0.0;
    for (let k = 0; k < len; k++) {
      sumSq += shaped[k] * shaped[k];
    }
    const rms = Math.sqrt(sumSq / len);
    if (rms < 1e-12) continue;
    const targetScale = (ampRel * 0.78 * refRms) / rms;

    if (kind === 'affricate') {
      const atkN = Math.max(4, Math.min(Math.floor(len * 0.28), Math.round((c.attackMs ?? 4.5) * 0.001 * sr)));
      const crestIdx = Math.max(atkN, Math.floor(len * (c.crestFrac ?? 0.28)));
      const endFloor = clamp(c.endFloor ?? 0.14, 0.0, 0.5);
      const tailN = Math.max(4, Math.round(0.004 * sr));
      for (let k = 0; k < len; k++) {
        let env;
        if (k < atkN) {
          env = 0.5 - 0.5 * Math.cos((Math.PI * k) / atkN);
        } else if (k <= crestIdx) {
          env = 1.0;
        } else {
          const u = (k - crestIdx) / Math.max(1, len - 1 - crestIdx);
          const smoothDecay = Math.pow(1.0 - u, 0.90);
          env = endFloor * (1.0 - u) + (1.0 - endFloor) * smoothDecay;
        }
        if (len - 1 - k < tailN) {
          env *= 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / tailN);
        }
        const fl = flutter ? flutter[iStart + k] : 1.0;
        const vm = voiceMod > 0.0 && openEnv ? (1.0 - voiceMod + voiceMod * 1.35 * openEnv[iStart + k]) : 1.0;
        out[iStart + k] += shaped[k] * targetScale * env * fl * vm;
      }
    } else {
      const atkN = Math.max(4, Math.min(Math.floor(len * 0.42), Math.round((c.attackMs ?? 18) * 0.001 * sr)));
      const relN = Math.max(4, Math.min(Math.floor(len * 0.42), Math.round((c.releaseMs ?? 16) * 0.001 * sr)));
      for (let k = 0; k < len; k++) {
        let env = 1.0;
        if (k < atkN) {
          env = 0.5 - 0.5 * Math.cos((Math.PI * k) / atkN);
        } else if (k >= len - relN) {
          env = 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / relN);
        }
        const uMid = k / Math.max(1, len - 1);
        env *= 0.93 + 0.11 * Math.sin(Math.PI * uMid);
        const fl = flutter ? flutter[iStart + k] : 1.0;
        const vm = voiceMod > 0.0 && openEnv ? (1.0 - voiceMod + voiceMod * 1.35 * openEnv[iStart + k]) : 1.0;
        out[iStart + k] += shaped[k] * targetScale * env * fl * vm;
      }
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// O(N) Monotonic Deque 5 ms Lookahead Peak Limiter
// ---------------------------------------------------------------------------

function applyLookaheadLimiter(sig, sr, scratchA, scratchB) {
  const n = sig.length;
  const ceilLim = Math.pow(10.0, -0.5 / 20.0);
  const win = Math.max(3, Math.round(0.005 * sr));
  const half = win >> 1;

  const rawNeed = new Float64Array(n);
  let exceeds = false;
  for (let i = 0; i < n; i++) {
    const need = Math.abs(sig[i]) / ceilLim;
    if (need > 1.0) {
      rawNeed[i] = need;
      exceeds = true;
    } else {
      rawNeed[i] = 1.0;
    }
  }
  if (!exceeds) return;

  const peakNeed = new Float64Array(n);
  const deq = new Int32Array(n);
  let head = 0;
  let tail = 0;

  const initEnd = Math.min(n - 1, half);
  for (let j = 0; j <= initEnd; j++) {
    const v = rawNeed[j];
    while (tail > head && rawNeed[deq[tail - 1]] <= v) tail--;
    deq[tail++] = j;
  }

  for (let i = 0; i < n; i++) {
    const right = i + half;
    if (right < n && right > initEnd) {
      const v = rawNeed[right];
      while (tail > head && rawNeed[deq[tail - 1]] <= v) tail--;
      deq[tail++] = right;
    }
    const left = i - half;
    while (head < tail && deq[head] < left) head++;
    peakNeed[i] = rawNeed[deq[head]];
  }

  const smoothNeed = gaussianSmooth3Pass(peakNeed, 0.0014 * sr, scratchA, scratchB);
  const hardCeil = Math.pow(10.0, -0.35 / 20.0);
  for (let i = 0; i < n; i++) {
    const g = smoothNeed[i] > 1.0 ? smoothNeed[i] : 1.0;
    let v = sig[i] / g;
    if (v > hardCeil) v = hardCeil;
    else if (v < -hardCeil) v = -hardCeil;
    sig[i] = v;
  }
}

// ---------------------------------------------------------------------------
// Mastering Helper: Phrase-Scale Prosody-Preserving Loudness Leveling
// ---------------------------------------------------------------------------

function applyFrameRmsLeveling(voicedBody, sr, scratchA, scratchB, avArr = null) {
  const n = voicedBody.length;
  const targetRms = Math.pow(10.0, -11.6 / 20.0);

  // Voicing gate: pure voiceless/whispered breath (av == 0) must NEVER be boosted 40x to full-scale noise
  let voicedCount = 0;
  if (avArr && avArr.length === n) {
    for (let i = 0; i < n; i++) {
      if (avArr[i] > 0.12) voicedCount++;
    }
    if (voicedCount === 0 || voicedCount / Math.max(1, n) < 0.01) {
      return 0.25;
    }
  }

  const sq = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = voicedBody[i];
    sq[i] = v * v;
  }
  // Wide 105 ms smoothing preserves intra-syllable teardrop arcs and natural stressed/unstressed prosody
  const sqSmooth = gaussianSmooth3Pass(sq, 0.105 * sr, scratchA, scratchB);
  const envRms = new Float64Array(n);
  let maxEnv = 0.0;
  for (let i = 0; i < n; i++) {
    const e = Math.sqrt(sqSmooth[i] > 0.0 ? sqSmooth[i] : 0.0);
    envRms[i] = e;
    if ((!avArr || avArr[i] > 0.12) && e > maxEnv) maxEnv = e;
  }
  const ABS_VOICED_FLOOR = 1e-4;
  if (maxEnv < ABS_VOICED_FLOOR) {
    return 0.25;
  }

  const activeThr = Math.max(ABS_VOICED_FLOOR, 0.10 * maxEnv);
  const stride = Math.max(1, Math.round(sr * 0.002));
  const activeVals = [];
  for (let i = 0; i < n; i += stride) {
    if ((!avArr || avArr[i] > 0.12) && envRms[i] > activeThr) activeVals.push(envRms[i]);
  }
  if (activeVals.length === 0) return 0.25;
  activeVals.sort((a, b) => a - b);
  const medEnv = activeVals[activeVals.length >> 1];
  const compThr = medEnv * Math.pow(10.0, -1.2 / 20.0);

  for (let i = 0; i < n; i++) {
    const e = envRms[i];
    if (e > compThr) {
      voicedBody[i] *= Math.pow(e / compThr, -0.11);
    }
  }

  let actSqSum = 0.0;
  let actCount = 0;
  for (let i = 0; i < n; i++) {
    if ((!avArr || avArr[i] > 0.12) && envRms[i] > activeThr) {
      const v = voicedBody[i];
      actSqSum += v * v;
      actCount++;
    }
  }
  const activeRms = actCount > 0 ? Math.sqrt(actSqSum / actCount) : 0.0;
  if (activeRms > ABS_VOICED_FLOOR) {
    const gain = Math.min(12.0, targetRms / activeRms);
    for (let i = 0; i < n; i++) voicedBody[i] *= gain;
    return targetRms;
  }
  return 0.25;
}

function buildClosureMask(stopClosures, n, sr) {
  const mask = new Float64Array(n);
  if (!stopClosures || stopClosures.length === 0) return mask;
  const fadeInN = Math.max(2, Math.round(0.0065 * sr));
  const fadeOutN = Math.max(2, Math.round(0.0015 * sr));
  for (let k = 0; k < stopClosures.length; k++) {
    const cl = stopClosures[k];
    const i0 = Math.max(0, Math.floor(cl.start * sr));
    const i1 = Math.min(n - 1, Math.ceil(cl.end * sr));
    for (let i = i0; i <= i1; i++) {
      let m = 1.0;
      if (i - i0 < fadeInN) {
        m = 0.5 - 0.5 * Math.cos((Math.PI * (i - i0)) / fadeInN);
      } else if (i1 - i < fadeOutN) {
        m = 0.5 - 0.5 * Math.cos((Math.PI * (i1 - i)) / fadeOutN);
      }
      if (m > mask[i]) mask[i] = m;
    }
  }
  return mask;
}

function applyCoprimeEarlyReflections(voicedBody, closureMask, sr) {
  const n = voicedBody.length;
  const reflSrc = runBandpass(voicedBody, 280.0, 3400.0, sr);
  const taps = [
    { delay: Math.round(0.0113 * sr), gain: 0.0038 },
    { delay: Math.round(0.0197 * sr), gain: -0.0022 },
    { delay: Math.round(0.0311 * sr), gain: 0.0014 },
  ];
  for (let i = 0; i < n; i++) {
    let r = 0.0;
    for (let t = 0; t < taps.length; t++) {
      const idx = i - taps[t].delay;
      if (idx >= 0) r += reflSrc[idx] * taps[t].gain;
    }
    voicedBody[i] += r * (1.0 - 0.99 * closureMask[i]);
  }
}

function generateStudioAmbientNoise(n, sr, seed) {
  const raw = generateGaussianNoise(n, seed ^ 0xbb67ae85);
  const pink = new Float64Array(n);
  let b0 = 0.0;
  let b1 = 0.0;
  let b2 = 0.0;
  let b3 = 0.0;
  let b4 = 0.0;
  let b5 = 0.0;
  let b6 = 0.0;
  for (let i = 0; i < n; i++) {
    const w = raw[i];
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    pink[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }

  runBiquad(pink, biquadCoeffsHPF(55.0, sr), pink);

  const alpha1 = Math.exp((-TWO_PI * 260.0) / sr);
  let lp1 = 0.0;
  for (let i = 0; i < n; i++) {
    lp1 = alpha1 * lp1 + (1.0 - alpha1) * pink[i];
    pink[i] = lp1;
  }

  runBiquad(pink, biquadCoeffsLPF(Math.min(950.0, 0.38 * sr), sr), pink);

  const edgeN = Math.min(n >> 2, Math.max(4, Math.round(0.005 * sr)));
  for (let i = 0; i < edgeN; i++) {
    const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / edgeN);
    pink[i] *= g;
    pink[n - 1 - i] *= g;
  }
  return pink;
}

function applyAllPassPhaseRotator(sig, fRot, sr) {
  const n = sig.length;
  const tAp = Math.tan((Math.PI * clamp(fRot, 40, 0.4 * sr)) / sr);
  const a = (tAp - 1.0) / (tAp + 1.0);
  for (let stage = 0; stage < 1; stage++) {
    let xPrev = 0.0;
    let yPrev = 0.0;
    for (let i = 0; i < n; i++) {
      const x = sig[i];
      const y = a * x + xPrev - a * yPrev;
      xPrev = x;
      yPrev = y;
      sig[i] = y;
    }
  }
}

// ---------------------------------------------------------------------------
// Main Synthesis Entry Point
// ---------------------------------------------------------------------------

export function synthesizeFromPlan(plan, options = {}) {
  const rawSr = Number(options.sampleRate);
  const sr = Math.round(clamp(Number.isFinite(rawSr) ? rawSr : 44100, 16000, 96000));
  const rawOs = Number(options.oversample);
  const oversample = Math.round(clamp(Number.isFinite(rawOs) ? rawOs : 4, 2, 8));
  const principles = { ...DEFAULT_PRINCIPLES, ...(options.principles || {}) };

  const rawDuration = Number(plan.duration);
  const duration = clamp(Number.isFinite(rawDuration) ? rawDuration : 0.5, 0.05, MAX_SYNTH_DURATION_SEC);
  const n = Math.max(64, Math.round(duration * sr));
  const voice = plan.voice === 'male' ? 'male' : 'female';
  const vtScale = clamp(Number(plan.vtScale) || 1.0, 0.75, 1.30);
  const invVt = 1.0 / vtScale;
  const rawF0Ref = Number(plan.f0Ref);
  const defaultF0Ref = voice === 'male' ? 128.0 : 220.0;
  const f0Ref = Number.isFinite(rawF0Ref) && rawF0Ref > 0 ? clamp(rawF0Ref, 48.0, 620.0) : defaultF0Ref;
  const seed = (plan.seed ?? 202604) | 0;

  const rawKnots = Array.isArray(plan.knots) && plan.knots.length > 0
    ? plan.knots.slice().sort((a, b) => a.t - b.t)
    : [{ t: 0, f0: f0Ref, av: 0, rd: 1.28, ah: 0, wNas: 0, nasZeroHz: 1380, wLat: 0, voicedStop: 0, creak: 0, f1: 500, f2: 1500, f3: 2600, f4: 3800, bw1: 82, bw2: 112, bw3: 178, bw4: 265 }];

  const knots = [];
  for (let i = 0; i < rawKnots.length; i++) {
    const k = rawKnots[i];
    if (knots.length > 0 && k.t - knots[knots.length - 1].t < 1e-5) {
      knots[knots.length - 1] = k;
    } else {
      knots.push(k);
    }
  }

  const m = knots.length;
  const ts = new Float64Array(m);
  const kF0 = new Float64Array(m);
  const kAV = new Float64Array(m);
  const kRd = new Float64Array(m);
  const kAH = new Float64Array(m);
  const kWNas = new Float64Array(m);
  const kNasZ = new Float64Array(m);
  const kWLat = new Float64Array(m);
  const kVStop = new Float64Array(m);
  const kCreak = new Float64Array(m);
  const kF1 = new Float64Array(m);
  const kF2 = new Float64Array(m);
  const kF3 = new Float64Array(m);
  const kF4 = new Float64Array(m);
  const kBW1 = new Float64Array(m);
  const kBW2 = new Float64Array(m);
  const kBW3 = new Float64Array(m);
  const kBW4 = new Float64Array(m);

  const defNasZ = voice === 'male' ? 1180.0 : 1380.0;
  const defBW1 = voice === 'male' ? 66.0 : 72.0;
  const defBW2 = voice === 'male' ? 90.0 : 100.0;
  const defBW3 = voice === 'male' ? 132.0 : 148.0;
  const defBW4 = voice === 'male' ? 195.0 : 220.0;

  for (let i = 0; i < m; i++) {
    const k = knots[i];
    ts[i] = k.t;
    kF0[i] = k.f0 ?? f0Ref;
    kAV[i] = clamp(k.av ?? 0.0, 0.0, 1.2);
    kRd[i] = clamp(k.rd ?? (voice === 'male' ? 0.88 : 0.94), 0.5, 2.5);
    kAH[i] = clamp(k.ah ?? 0.0, 0.0, 1.2);
    kWNas[i] = clamp(k.wNas ?? 0.0, 0.0, 1.0);
    kNasZ[i] = k.nasZeroHz ?? defNasZ;
    kWLat[i] = clamp(k.wLat ?? 0.0, 0.0, 1.0);
    kVStop[i] = clamp(k.voicedStop ?? 0.0, 0.0, 1.0);
    kCreak[i] = clamp(k.creak ?? 0.0, 0.0, 1.0);
    kF1[i] = k.f1 ?? 500.0;
    kF2[i] = k.f2 ?? 1500.0;
    kF3[i] = k.f3 ?? 2600.0;
    kF4[i] = k.f4 ?? 3800.0;
    kBW1[i] = k.bw1 ?? defBW1;
    kBW2[i] = k.bw2 ?? defBW2;
    kBW3[i] = k.bw3 ?? defBW3;
    kBW4[i] = k.bw4 ?? defBW4;
  }

  // 2. Multi-Scale Articulatory Trajectories
  const scratchA = new Float64Array(n);
  const scratchB = new Float64Array(n);
  const lmMask = principles.fastLandmarks ? buildLandmarkMask(plan.landmarks, n, sr, 0.014) : null;
  const lmFormantMask = principles.fastLandmarks ? buildLandmarkMask(plan.landmarks, n, sr, 0.009) : null;

  const f0Arr = makeDualScaleTrack(ts, kF0, n, sr, lmMask, false, scratchA, scratchB, 'pitch');
  const avArr = makeDualScaleTrack(ts, kAV, n, sr, lmMask, principles.fastLandmarks, scratchA, scratchB, 'source');
  const rdArr = makeDualScaleTrack(ts, kRd, n, sr, lmMask, principles.fastLandmarks, scratchA, scratchB, 'source');
  const ahArr = makeDualScaleTrack(ts, kAH, n, sr, lmMask, principles.fastLandmarks, scratchA, scratchB, 'fast');
  const wNasArr = makeDualScaleTrack(ts, kWNas, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
  const nasZArr = makeDualScaleTrack(ts, kNasZ, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
  const wLatArr = makeDualScaleTrack(ts, kWLat, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
  const vStopArr = makeDualScaleTrack(ts, kVStop, n, sr, lmMask, principles.fastLandmarks, scratchA, scratchB, 'fast');
  const creakArr = makeDualScaleTrack(ts, kCreak, n, sr, lmMask, false, scratchA, scratchB, 'pitch');

  const f1Arr = makeDualScaleTrack(ts, kF1, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
  const f2Arr = makeDualScaleTrack(ts, kF2, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
  const f3Arr = makeDualScaleTrack(ts, kF3, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
  const f4Arr = makeDualScaleTrack(ts, kF4, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
  const bw1Base = makeDualScaleTrack(ts, kBW1, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
  const bw2Base = makeDualScaleTrack(ts, kBW2, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
  const bw3Arr = makeDualScaleTrack(ts, kBW3, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
  const bw4Arr = makeDualScaleTrack(ts, kBW4, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');

  // Dynamic intrinsic bandwidths:
  //  - Close-vowel vocal-tract wall & constriction loss (prevents F0≈F1 booming on i/u/ü)
  //  - Acute front-vowel high-frequency damping (prevents metallic F2/F3 ringing on i/ü)
  //  - Velopharyngeal nasal turbinate damping (prevents F1+Fnp resonant stacking explosion)
  //  - Open-glottis tracheal damping during aspiration AH
  const closeF1Thr = (voice === 'male' ? 400.0 : 460.0) * invVt;
  const closeF1Span = (voice === 'male' ? 150.0 : 175.0) * invVt;
  const acuteF2Thr = (voice === 'male' ? 1680.0 : 1960.0) * invVt;
  const acuteF2Span = (voice === 'male' ? 750.0 : 900.0) * invVt;

  const f1TractArr = new Float64Array(n);
  const trF1Floor = (voice === 'male' ? 435.0 : 495.0) * invVt;
  for (let i = 0; i < n; i++) {
    const ah = ahArr[i] > 0.0 ? ahArr[i] : 0.0;
    const wNas = clamp(wNasArr[i], 0.0, 1.0);
    const wLat = clamp(wLatArr[i], 0.0, 1.0);
    avArr[i] = clamp(avArr[i], 0.0, 1.2);
    wNasArr[i] = wNas;
    wLatArr[i] = wLat;

    // Open-glottis tracheal coupling pulls effective unvoiced F1 toward ~435/495 Hz
    const unvoicedW = clamp(1.0 - avArr[i] * 1.8, 0.0, 1.0);
    const openPull = clamp(ah * 1.15, 0.0, 0.85) * unvoicedW;
    const f1Target = Math.max(f1Arr[i], trF1Floor);
    f1TractArr[i] = f1Arr[i] + openPull * (f1Target - f1Arr[i]);

    const closeFrac = clamp((closeF1Thr - f1Arr[i]) / closeF1Span, 0.0, 1.0);
    const acuteFrac = clamp((f2Arr[i] - acuteF2Thr) / acuteF2Span, 0.0, 1.0);

    bw1Base[i] += 34.0 * closeFrac + 92.0 * wNas + 250.0 * ah;
    bw2Base[i] += 14.0 * acuteFrac + 60.0 * wNas + 100.0 * ah;
    bw3Arr[i] += 20.0 * acuteFrac + 45.0 * wNas + 155.0 * ah;
    bw4Arr[i] += 26.0 * acuteFrac + 35.0 * wNas + 210.0 * ah;
  }

  // 3. 4x Oversampled Continuous-Phase Fant LF Glottal Source
  const { glottal, openEnv } = generateGlottalSource({
    f0Arr,
    avArr,
    rdArr,
    creakArr,
    f0Ref,
    sr,
    oversample,
    seed,
  });

  // 4. Velvety Open-Phase Glottal Breathiness & Warm Full-Bodied Aspiration (AH)
  const rawAsp = generateGaussianNoise(n, seed ^ 0x6a09e667);
  const aspLow = runBandpass(rawAsp, 310.0, 2350.0, sr, null, 1, 1);
  const aspMidHigh = runBandpass(rawAsp, 1180.0, Math.min(5100.0, 0.44 * sr), sr, null, 2, 2);
  const breathBand = runBandpass(rawAsp, 1750.0, Math.min(6200.0, 0.44 * sr), sr, null, 2, 2);
  const aspNoise = new Float64Array(n);
  let aspSumSq = 0.0;
  let brSumSq = 0.0;
  for (let i = 0; i < n; i++) {
    const va = 0.72 * aspLow[i] + 0.62 * aspMidHigh[i];
    const vb = breathBand[i];
    aspNoise[i] = va;
    aspSumSq += va * va;
    brSumSq += vb * vb;
  }
  const aspNorm = aspSumSq > 1e-12 ? 1.0 / Math.sqrt(aspSumSq / n) : 0.0;
  const brNorm = brSumSq > 1e-12 ? 1.0 / Math.sqrt(brSumSq / n) : 0.0;

  let glotActSq = 0.0;
  let glotActCnt = 0;
  for (let i = 0; i < n; i++) {
    if (avArr[i] > 0.25) {
      glotActSq += glottal[i] * glottal[i];
      glotActCnt++;
    }
  }
  const glotRefRms = glotActCnt > 0 ? Math.sqrt(glotActSq / glotActCnt) : 0.22;

  const tractIn = new Float64Array(n);
  const f1EqPivot = (voice === 'male' ? 470.0 : 545.0) * invVt;
  const f1EqFloor = (voice === 'male' ? 210.0 : 240.0) * invVt;
  const baseBreathGain = principles.openPhaseBreath ? (voice === 'male' ? 0.0055 : 0.0075) : 0.0020;
  const uF2Ref = (voice === 'male' ? 1020.0 : 1180.0) * invVt;
  const uF2Span = (voice === 'male' ? 360.0 : 420.0) * invVt;
  const iF2Ref = (voice === 'male' ? 1850.0 : 2150.0) * invVt;

  const epilarynxIn = new Float64Array(n);
  const hfCrossIn = new Float64Array(n);
  let prevGlot = 0.0;
  let prevDiff = 0.0;
  for (let i = 0; i < n; i++) {
    const av = avArr[i];
    const ah = ahArr[i];
    const gCur = glottal[i];
    // 1st & 2nd-order acoustic pre-emphasis: restores Fant higher-pole & lip-radiation drive
    // while keeping warm 100-300 Hz chest fundamental intact!
    const gDiff = gCur - 0.86 * prevGlot;
    const gRad = gDiff - 0.74 * prevDiff;
    prevGlot = gCur;
    prevDiff = gDiff;

    const nonOral = Math.max(wNasArr[i], 0.80 * wLatArr[i], vStopArr[i]);
    const oralW = clamp(1.0 - 1.25 * nonOral, 0.0, 1.0);
    const f1Ratio = f1EqPivot / Math.max(f1EqFloor, f1Arr[i]);
    const chestBody = voice === 'male' ? 1.08 : 1.04;
    const hpcBase = voice === 'male' ? 1.18 : 0.98;
    const hpcSlope = voice === 'male' ? 0.86 : 0.72;
    const hpcDrive = oralW * (hpcBase + hpcSlope * clamp(f1Ratio - 0.88, 0.0, 1.45));

    let noiseTerm = 0.0;
    let hfAirTerm = 0.0;
    if (av > 1e-3 && openEnv[i] > 0.0) {
      const oPulse = Math.pow(openEnv[i], 1.20);
      const breathMod =
        oPulse *
        av *
        baseBreathGain *
        glotRefRms *
        (1.0 + 0.32 * Math.min(0.8, Math.max(0.0, rdArr[i] - 1.05)));
      noiseTerm += breathMod * breathBand[i] * brNorm;
      hfAirTerm = oPulse * av * 0.0025 * glotRefRms * breathBand[i] * brNorm;
    }
    if (ah > 1e-4) {
      const uBoost = 1.0 + 0.42 * clamp((uF2Ref - f2Arr[i]) / uF2Span, 0.0, 1.0);
      const iTame = 1.0 - 0.22 * clamp((f2Arr[i] - iF2Ref) / (700.0 * invVt), 0.0, 1.0);
      noiseTerm += ah * 0.38 * uBoost * iTame * glotRefRms * aspNoise[i] * aspNorm;
    }
    tractIn[i] = gCur * chestBody + gDiff * hpcDrive + noiseTerm;

    // Parallel Epilaryngeal & Formant-Coherent Presence Excitation (2.2 - 4.2 kHz):
    // Driven by pure periodic glottal closure impulse (gRad) — ZERO broadband hiss!
    const closeComp =
      0.16 +
      0.92 * clamp((f1EqPivot - f1Arr[i]) / (240.0 * invVt), 0.0, 1.0) +
      0.52 * clamp((uF2Ref - f2Arr[i]) / uF2Span, 0.0, 1.0);
    epilarynxIn[i] = oralW * closeComp * gRad;

    // 3D High-Frequency Harmonic Sheen (4.3 - 11.6 kHz): pure periodic harmonics, virtually zero hiss!
    const lipOpen = oralW * (0.50 + 0.50 * clamp((f1Arr[i] - 230.0 * invVt) / (540.0 * invVt), 0.0, 1.0));
    hfCrossIn[i] = lipOpen * (gRad + hfAirTerm);
  }

  // 5. Cascade Continuous Vocal Tract (F1..F7 + Dynamic Pole-Zero Branches)
  const bufA = new Float64Array(n);
  const bufB = new Float64Array(n);

  const deltaBw1 = principles.openPhaseBreath ? 44.0 : 0.0;
  const deltaBw2 = principles.openPhaseBreath ? 18.0 : 0.0;
  runNormalFormResonator(tractIn, f1TractArr, bw1Base, sr, bufA, openEnv, avArr, deltaBw1);
  runNormalFormResonator(bufA, f2Arr, bw2Base, sr, bufB, openEnv, avArr, deltaBw2);
  runNormalFormResonator(bufB, f3Arr, bw3Arr, sr, bufA);
  runNormalFormResonator(bufA, f4Arr, bw4Arr, sr, bufB);

  let sig = bufB;
  let alt = bufA;
  // Dynamic F5 co-varying with F4 + F0 (eliminates static pipe resonance!) + broad F6/F7 air support
  const f5Base = (voice === 'male' ? 4460.0 : 5080.0) * invVt;
  if (f5Base < 0.40 * sr) {
    const f5Arr = new Float64Array(n);
    const f4Ref = (voice === 'male' ? 3520.0 : 4100.0) * invVt;
    for (let i = 0; i < n; i++) {
      f5Arr[i] = clamp(f5Base + 0.55 * (f4Arr[i] - f4Ref), 3600.0, 0.41 * sr);
    }
    runNormalFormResonator(sig, f5Arr, voice === 'male' ? 360.0 : 410.0, sr, alt);
    const tmp = sig;
    sig = alt;
    alt = tmp;
  }
  const fixedHighFormants =
    voice === 'male'
      ? [
          [5620 * invVt, 520],
          [6820 * invVt, 660],
        ]
      : [
          [6380 * invVt, 580],
          [7720 * invVt, 720],
        ];
  for (let hIdx = 0; hIdx < fixedHighFormants.length; hIdx++) {
    const [hf, hbw] = fixedHighFormants[hIdx];
    if (hf < 0.40 * sr) {
      runNormalFormResonator(sig, hf, hbw, sr, alt);
      const tmp = sig;
      sig = alt;
      alt = tmp;
    }
  }

  // Dynamic Nasal Pole-Zero Branch with Physical Nostril Radiation Insertion Loss
  let hasNasal = false;
  for (let i = 0; i < n; i++) {
    if (wNasArr[i] > 1e-4) {
      hasNasal = true;
      break;
    }
  }
  if (hasNasal) {
    const nasAnchorF = (voice === 'male' ? 460.0 : 500.0) * invVt;
    const nasAnchorBW = voice === 'male' ? 120.0 : 130.0;
    const nasPoleF = (voice === 'male' ? 255.0 : 290.0) * invVt;
    const nasPoleBW = voice === 'male' ? 112.0 : 122.0;
    const nasZeroBW = voice === 'male' ? 132.0 : 144.0;

    const fpArr = new Float64Array(n);
    const bwpArr = new Float64Array(n);
    const fzArr = new Float64Array(n);
    const bwzArr = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const w = wNasArr[i];
      fpArr[i] = nasAnchorF + w * (nasPoleF - nasAnchorF);
      bwpArr[i] = nasAnchorBW + w * (nasPoleBW - nasAnchorBW);
      fzArr[i] = nasAnchorF + w * (nasZArr[i] - nasAnchorF);
      bwzArr[i] = nasAnchorBW + w * (nasZeroBW - nasAnchorBW);
    }
    runPoleZeroBranch(sig, fpArr, bwpArr, fzArr, bwzArr, sr, scratchA, alt);
    for (let i = 0; i < n; i++) {
      alt[i] *= 1.0 - 0.20 * wNasArr[i];
    }
    const tmp = sig;
    sig = alt;
    alt = tmp;
  }

  // Dynamic Lateral Pole-Zero Branch (/l/)
  let hasLateral = false;
  for (let i = 0; i < n; i++) {
    if (wLatArr[i] > 1e-4) {
      hasLateral = true;
      break;
    }
  }
  if (hasLateral) {
    const latAnchorF = (voice === 'male' ? 2350.0 : 2680.0) * invVt;
    const latAnchorBW = voice === 'male' ? 145.0 : 165.0;
    const latPoleF = (voice === 'male' ? 2680.0 : 3080.0) * invVt;
    const latPoleBW = voice === 'male' ? 118.0 : 134.0;
    const latZeroF = (voice === 'male' ? 2040.0 : 2260.0) * invVt;
    const latZeroBW = voice === 'male' ? 120.0 : 136.0;

    const fpArr = new Float64Array(n);
    const bwpArr = new Float64Array(n);
    const fzArr = new Float64Array(n);
    const bwzArr = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const w = wLatArr[i];
      fpArr[i] = latAnchorF + w * (latPoleF - latAnchorF);
      bwpArr[i] = latAnchorBW + w * (latPoleBW - latAnchorBW);
      fzArr[i] = latAnchorF + w * (latZeroF - latAnchorF);
      bwzArr[i] = latAnchorBW + w * (latZeroBW - latAnchorBW);
    }
    runPoleZeroBranch(sig, fpArr, bwpArr, fzArr, bwzArr, sr, scratchA, alt);
    for (let i = 0; i < n; i++) {
      alt[i] *= 1.0 - 0.16 * wLatArr[i];
    }
    const tmp = sig;
    sig = alt;
    alt = tmp;
  }

  // Piriform Fossa physiological high-frequency notch
  if (principles.piriformNotch) {
    const pfZero = (voice === 'male' ? 4420.0 : 4880.0) * invVt;
    const pfPole = (voice === 'male' ? 5060.0 : 5560.0) * invVt;
    if (pfPole < 0.45 * sr) {
      runPoleZeroBranch(sig, pfPole, 440.0, pfZero, 380.0, sr, scratchA, alt);
      const tmp = sig;
      sig = alt;
      alt = tmp;
    }
  }

  // Gentle anti-blanket contour (tames 395-470 Hz boxy F1 congestion while preserving warm chest F0!)
  const boxF = (voice === 'male' ? 390.0 : 470.0) * invVt;
  runBiquad(sig, biquadCoeffsPeakEQ(boxF, sr, voice === 'male' ? -2.4 : -2.1, 0.90), sig);

  // Warm Mouth-Opening Oral Body (920 / 1050 Hz) + Natural Ear-Canal Presence
  const openProjF = (voice === 'male' ? 930.0 : 1055.0) * invVt;
  runBiquad(sig, biquadCoeffsPeakEQ(openProjF, sr, voice === 'male' ? 6.2 : 5.8, 0.56), sig);

  if (voice === 'male' && 1760.0 * invVt < 0.40 * sr) {
    runBiquad(sig, biquadCoeffsPeakEQ(1760.0 * invVt, sr, 2.4, 0.76), sig);
  }

  const presF = (voice === 'male' ? 2720.0 : 3100.0) * invVt;
  if (presF < 0.42 * sr) {
    runBiquad(sig, biquadCoeffsPeakEQ(presF, sr, voice === 'male' ? 3.6 : 2.8, 0.74), sig);
  }
  const shelfF = 3380.0 * invVt;
  if (shelfF < 0.43 * sr) {
    runBiquad(sig, biquadCoeffsHighShelf(shelfF, sr, voice === 'male' ? 3.2 : 2.3, 0.64), sig);
  }

  // Mix Broad-Damped Vowel-Coherent Epilaryngeal Presence (exact F3 + F4 tracking, ZERO narrow reed buzz!)
  const epiLo = (voice === 'male' ? 2050.0 : 2350.0) * invVt;
  if (epiLo < 0.38 * sr) {
    const epiHi = Math.min((voice === 'male' ? 4150.0 : 4500.0) * invVt, 0.44 * sr);
    const epiBp = runBandpass(epilarynxIn, epiLo, epiHi, sr, new Float64Array(n), 2, 1);
    const parF3 = new Float64Array(n);
    const parF4 = new Float64Array(n);
    const bw3Par = new Float64Array(n);
    const bw4Par = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      bw3Par[i] = bw3Arr[i] * 1.68;
      bw4Par[i] = bw4Arr[i] * 1.68;
    }
    runNormalFormResonator(epiBp, f3Arr, bw3Par, sr, parF3);
    runNormalFormResonator(epiBp, f4Arr, bw4Par, sr, parF4);
    const epiMix = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      epiMix[i] = 0.58 * parF3[i] + 0.46 * parF4[i];
    }

    let vSq = 0.0;
    let eSq = 0.0;
    for (let i = 0; i < n; i++) {
      if (avArr[i] > 0.25) {
        vSq += sig[i] * sig[i];
        eSq += epiMix[i] * epiMix[i];
      }
    }
    if (eSq > 1e-14 && vSq > 1e-14) {
      // Calibrate 2.5-4.2 kHz ear-canal presence right onto Human LTAS (-15.0 dB vs F1, -19.6 dB vs total!)
      const epiTarget = voice === 'male' ? 0.076 : 0.044;
      const epiScale = (Math.sqrt(vSq) / Math.sqrt(eSq)) * epiTarget;
      for (let i = 0; i < n; i++) {
        sig[i] += epiMix[i] * epiScale;
      }
    }
  }

  // Mix Silky 3D High-Frequency Harmonic Brilliance & Air Branch (4.3 - 11.8 kHz)
  const hfCutLo = (voice === 'male' ? 3950.0 : 4300.0) * invVt;
  if (hfCutLo < 0.40 * sr) {
    const hfCutHi = Math.min(11800.0, 0.455 * sr);
    const hfBranch = runBandpass(hfCrossIn, hfCutLo, hfCutHi, sr, new Float64Array(n), 2, 1);
    const fCrossArr = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      fCrossArr[i] = clamp(f4Arr[i] * 1.38, hfCutLo + 260.0, 0.44 * sr);
    }
    const hfRes = new Float64Array(n);
    runNormalFormResonator(hfBranch, fCrossArr, 1350.0, sr, hfRes);
    const airShelfF = Math.min(6500.0, 0.42 * sr);
    if (airShelfF > hfCutLo + 400.0) {
      runBiquad(hfRes, biquadCoeffsHighShelf(airShelfF, sr, 6.2, 0.62), hfRes);
    }

    let mainSq = 0.0;
    let hfSq = 0.0;
    for (let i = 0; i < n; i++) {
      if (avArr[i] > 0.25) {
        mainSq += sig[i] * sig[i];
        hfSq += hfRes[i] * hfRes[i];
      }
    }
    if (hfSq > 1e-14 && mainSq > 1e-14) {
      // Calibrate 4.2-6.8 kHz (-23.4 dB) & 6.8-10.5 kHz Air (-28.6 dB) to match Human LTAS!
      const hfTarget = voice === 'male' ? 0.026 : 0.021;
      const hfScale = (Math.sqrt(mainSq) / Math.sqrt(hfSq)) * hfTarget;
      for (let i = 0; i < n; i++) {
        sig[i] += hfRes[i] * hfScale;
      }
    }
  }

  runBiquad(sig, biquadCoeffsLPF(Math.min(15500.0, 0.455 * sr), sr, 0.68), sig);

  // 6. Strictly Occlusion-Gated Neck-Wall Murmur Radiation (ZERO throat mud on open vowels!)
  const ug = new Float64Array(n);
  // Sample-rate-normalized leaky integrator (~113.2 Hz corner, equivalent to 0.984 @ 44.1 kHz)
  const ugDecay = Math.exp((-TWO_PI * 113.2) / sr);
  let ugState = 0.0;
  for (let i = 0; i < n; i++) {
    ugState = glottal[i] + ugDecay * ugState;
    ug[i] = ugState;
  }
  const murmurBP =
    voice === 'male'
      ? runBandpass(ug, 75.0, 235.0, sr, ug)
      : runBandpass(ug, 135.0, 395.0, sr, ug);

  let tractSq = 0.0;
  let murSq = 0.0;
  for (let i = 0; i < n; i++) {
    tractSq += sig[i] * sig[i];
    murSq += murmurBP[i] * murmurBP[i];
  }
  const murmurScale =
    murSq > 1e-12 && tractSq > 1e-12
      ? (Math.sqrt(tractSq / n) / Math.sqrt(murSq / n)) * 0.032
      : 0.0;

  const rawClosureMask = buildClosureMask(plan.stopClosures, n, sr);
  const voicedBody = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    // Mute oral tract during stop closures before adding neck-wall voice-bar murmur on voiced stops!
    const cm = rawClosureMask[i];
    const vs = vStopArr[i];
    const oralGain = cm > 0.0 && vs > 0.05 ? 1.0 - 0.985 * cm : 1.0;
    const occBoost = 5.8 * wNasArr[i] + 2.0 * wLatArr[i] + 3.4 * vs;
    voicedBody[i] = sig[i] * oralGain + (occBoost > 1e-3 ? murmurBP[i] * murmurScale * occBoost : 0.0);
  }

  // -------------------------------------------------------------------------
  // 7. Anti-Masking 6-Step Mastering Chain
  // -------------------------------------------------------------------------

  runBiquad(voicedBody, biquadCoeffsHPF(voice === 'male' ? 60.0 : 108.0, sr), voicedBody);

  if (!principles.unvoicedPostMix && plan.consonants && plan.consonants.length > 0) {
    let rawSq = 0.0;
    let rawCnt = 0;
    for (let i = 0; i < n; i++) {
      if (avArr[i] > 0.15) {
        rawSq += voicedBody[i] * voicedBody[i];
        rawCnt++;
      }
    }
    const rawRefRms = rawCnt > 0 ? Math.sqrt(rawSq / rawCnt) : 0.05;
    const preCons = synthesizeConsonantTrack(
      plan.consonants,
      n,
      sr,
      rawRefRms,
      principles.eddyFlutter,
      seed,
      openEnv
    );
    for (let i = 0; i < n; i++) voicedBody[i] += preCons[i];
  }

  const closureMask = rawClosureMask;
  applyCoprimeEarlyReflections(voicedBody, closureMask, sr);

  if (principles.allPassPhase) {
    applyAllPassPhaseRotator(voicedBody, voice === 'male' ? 165.0 : 225.0, sr);
  }

  if (plan.stopClosures && plan.stopClosures.length > 0) {
    for (let i = 0; i < n; i++) {
      const cm = closureMask[i];
      if (cm > 0.0) {
        // Voiceless stop closure -> full silence; voiced stop closure (voicedStop > 0.05) -> preserve voice bar!
        const muteDepth = vStopArr[i] > 0.05 ? 0.15 * (1.0 - Math.min(1.0, vStopArr[i])) : 0.990;
        voicedBody[i] *= 1.0 - muteDepth * cm;
      }
    }
  }

  const leveledVowelRms = applyFrameRmsLeveling(voicedBody, sr, scratchA, scratchB, avArr);

  const out = voicedBody;
  if (principles.unvoicedPostMix && plan.consonants && plan.consonants.length > 0) {
    const consMix = synthesizeConsonantTrack(
      plan.consonants,
      n,
      sr,
      leveledVowelRms,
      principles.eddyFlutter,
      seed,
      openEnv
    );
    const airDelay = Math.round(0.0127 * sr);
    for (let i = 0; i < n; i++) {
      const air = i >= airDelay ? consMix[i - airDelay] * 0.003 : 0.0;
      out[i] += consMix[i] + air;
    }
  }

  if (typeof plan.noiseFloorDb === 'number' && Number.isFinite(plan.noiseFloorDb)) {
    const ambWarm = generateStudioAmbientNoise(n, sr, seed);
    let aSq = 0.0;
    for (let i = 0; i < n; i++) aSq += ambWarm[i] * ambWarm[i];
    const ambRms = aSq > 1e-12 ? Math.sqrt(aSq / n) : 1.0;
    const effectiveDb = clamp(plan.noiseFloorDb, -66.0, -20.0);
    const targetAmb = leveledVowelRms * Math.pow(10.0, effectiveDb / 20.0);
    const ambGain = targetAmb / ambRms;
    for (let i = 0; i < n; i++) out[i] += ambWarm[i] * ambGain;
  }

  applyLookaheadLimiter(out, sr, scratchA, scratchB);

  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = out[i];
    pcm[i] = Number.isFinite(v) ? v : 0.0;
  }

  const stepSec = 0.005;
  const numPts = Math.max(2, Math.floor(duration / stepSec) + 1);
  const times = new Array(numPts);
  const f0Curve = new Array(numPts);
  const f1Curve = new Array(numPts);
  const f2Curve = new Array(numPts);
  const f3Curve = new Array(numPts);

  for (let k = 0; k < numPts; k++) {
    const t = Math.min(duration, k * stepSec);
    const idx = Math.min(n - 1, Math.round(t * sr));
    times[k] = Number(t.toFixed(4));
    f0Curve[k] = avArr[idx] > 0.08 ? Number(f0Arr[idx].toFixed(2)) : 0;
    f1Curve[k] = Number(f1Arr[idx].toFixed(1));
    f2Curve[k] = Number(f2Arr[idx].toFixed(1));
    f3Curve[k] = Number(f3Arr[idx].toFixed(1));
  }

  return {
    pcm,
    sampleRate: sr,
    duration: n / sr,
    curves: {
      times,
      f0: f0Curve,
      f1: f1Curve,
      f2: f2Curve,
      f3: f3Curve,
    },
  };
}
