/**
 * klatt-lf-synth — Deterministic PRNG, Klatt `LpNoiseSource`, & Streaming-Block
 * 4x Oversampled GCI-Phase-Locked Hybrid Fant LF + Mucosal Residual Glottal Source
 * with C^infinity Physiological 1/f Laryngeal Micro-Flutter
 */
import { TWO_PI, biquadCoeffsLPF, clamp } from './resonators.js';
// ---------------------------------------------------------------------------
// Deterministic PRNG, Gaussian White Noise & Klatt `LpNoiseSource`
// ---------------------------------------------------------------------------
export function createPrng(seed = 1337) {
    let a = seed >>> 0 || 1;
    return function next() {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
export function generateGaussianNoise(n, seed) {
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
/**
 * Sample-rate-invariant Klatt `klsyn88` / `chdh/klatt-syn` aerodynamic low-pass turbulence source:
 * Matches the 10 kHz Klatt `y[n] = x[n] + 0.75 * y[n-1]` spectrum across arbitrary sample rates
 * (`g(1000 Hz) ~= 0.423215`, `f_-3dB ~= 466.8 Hz`, smooth -6 dB/oct roll-off, zero digital white-noise hiss).
 */
export class LpNoiseSource {
    rand;
    b;
    dcComp;
    y1 = 0.0;
    constructor(sr, seed = 1337) {
        this.rand = createPrng(seed);
        const oldB = 0.75;
        const f1k = 1000.0;
        const g1k = (1.0 - oldB) /
            Math.sqrt(1.0 - 2.0 * oldB * Math.cos((TWO_PI * f1k) / 10000.0) + oldB * oldB);
        const g2 = g1k * g1k;
        const cosW = Math.cos((TWO_PI * Math.min(f1k, 0.42 * sr)) / sr);
        const q = (1.0 - g2 * cosW) / Math.max(1e-12, 1.0 - g2);
        this.b = clamp(q - Math.sqrt(Math.max(0.0, q * q - 1.0)), 0.0, 0.995);
        this.dcComp = 1.0 - this.b;
    }
    next() {
        // Sum of 4 uniform RVs -> smooth bell-shaped turbulence without outlier spikes
        const u = this.rand() + this.rand() + this.rand() + this.rand() - 2.0;
        const y = this.dcComp * u + this.b * this.y1;
        this.y1 = y;
        return y;
    }
    resetState() {
        this.y1 = 0.0;
    }
    fill(out) {
        for (let i = 0; i < out.length; i++) {
            out[i] = this.next();
        }
        return out;
    }
}
export function solveLfCycleParams(rd) {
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
        }
        else {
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
    while (evalIopen(aLo) + Iret < 0.0 && aLo > -80.0 / te)
        aLo *= 1.5;
    while (evalIopen(aHi) + Iret > 0.0 && aHi < 80.0 / te)
        aHi *= 1.5;
    for (let iter = 0; iter < 50; iter++) {
        const aMid = 0.5 * (aLo + aHi);
        if (evalIopen(aMid) + Iret > 0.0) {
            aLo = aMid;
        }
        else {
            aHi = aMid;
        }
    }
    const alpha = 0.5 * (aLo + aHi);
    return { rdSafe, te, tp, Tr, ta, eps, alpha, wg, sinWgTe, expNegU };
}
const LF_RD_MIN = 0.5;
const LF_RD_MAX = 2.5;
const LF_RD_STEPS = 64;
const LF_PHASE_N = 2048;
const CENTS_TO_RATIO = Math.LN2 / 1200.0;
// Unit-RMS glottalResidual256 -> LF wavetable RMS (~0.25) reference scale
const LF_RESIDUAL_RMS_REF = 0.155;
let CACHED_LF_LUT = null;
function getLfLut() {
    if (CACHED_LF_LUT)
        return CACHED_LF_LUT;
    const rows = LF_RD_STEPS + 1;
    const stride = LF_PHASE_N + 1;
    const wave = new Float64Array(rows * stride);
    const open = new Float64Array(rows * stride);
    const teArr = new Float64Array(rows);
    const eTmp = new Float64Array(LF_PHASE_N);
    const wTmp = new Float64Array(LF_PHASE_N);
    const rawRow = new Float64Array(LF_PHASE_N);
    const invN = 1.0 / LF_PHASE_N;
    // Crisp mucosal contact rounding (kSigmaBase = 2.85 on 2048-pt LUT):
    // Preserves natural 2-4 kHz vocal-fold closure harmonics without sawtooth aliasing buzz
    const kRadius = 14;
    const kSigmaBase = 2.85;
    const kernel = new Float64Array(2 * kRadius + 1);
    for (let r = 0; r < rows; r++) {
        const rd = LF_RD_MIN + (r * (LF_RD_MAX - LF_RD_MIN)) / LF_RD_STEPS;
        const lf = solveLfCycleParams(rd);
        const { te, eps, alpha, wg, sinWgTe, expNegU } = lf;
        teArr[r] = te;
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
            }
            else {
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
        for (let k = 0; k < LF_PHASE_N; k++) {
            rawRow[k] = eTmp[k] - dcCoeff * wTmp[k];
        }
        const sigmaBins = kSigmaBase * (0.88 + 0.25 * clamp((rd - 0.72) / 1.2, 0.0, 1.2));
        const inv2Sig2 = 0.5 / (sigmaBins * sigmaBins);
        let kSum = 0.0;
        for (let m = -kRadius; m <= kRadius; m++) {
            const kv = Math.exp(-m * m * inv2Sig2);
            kernel[m + kRadius] = kv;
            kSum += kv;
        }
        const invKSum = 1.0 / kSum;
        for (let m = 0; m < kernel.length; m++)
            kernel[m] *= invKSum;
        const rowOff = r * stride;
        let meanCheck = 0.0;
        for (let k = 0; k < LF_PHASE_N; k++) {
            let acc = 0.0;
            for (let m = -kRadius; m <= kRadius; m++) {
                const idx = (k + m + LF_PHASE_N) & (LF_PHASE_N - 1);
                acc += rawRow[idx] * kernel[m + kRadius];
            }
            wave[rowOff + k] = acc;
            meanCheck += acc;
            const tau = k * invN;
            if (tau < te) {
                const sOpen = Math.sin(Math.PI * tau * invTe);
                open[rowOff + k] = sOpen > 0.0 ? Math.pow(sOpen, 1.38) : 0.0;
            }
            else {
                open[rowOff + k] = 0.0;
            }
        }
        const meanFix = meanCheck * invN;
        for (let k = 0; k < LF_PHASE_N; k++) {
            wave[rowOff + k] -= meanFix;
        }
        wave[rowOff + LF_PHASE_N] = wave[rowOff];
        open[rowOff + LF_PHASE_N] = open[rowOff];
    }
    CACHED_LF_LUT = { wave, open, te: teArr, stride };
    return CACHED_LF_LUT;
}
export function designLowpassSincFIR(taps, cutoffNorm) {
    const half = (taps - 1) >> 1;
    const h = new Float64Array(taps);
    let sum = 0.0;
    for (let i = 0; i < taps; i++) {
        const m = i - half;
        const sinc = m === 0 ? 2.0 * cutoffNorm : Math.sin(TWO_PI * cutoffNorm * m) / (Math.PI * m);
        const x = (TWO_PI * i) / (taps - 1);
        const win = 0.35875 -
            0.48829 * Math.cos(x) +
            0.14128 * Math.cos(2.0 * x) -
            0.01168 * Math.cos(3.0 * x);
        h[i] = sinc * win;
        sum += h[i];
    }
    const invSum = 1.0 / sum;
    for (let i = 0; i < taps; i++)
        h[i] *= invSum;
    return h;
}
/**
 * Fixed-block streaming 4x-oversampled Fant LF + GCI-locked mucosal residual glottal source (`GLOTTAL_BLOCK_BASE = 4096`):
 *  - Piecewise linear phase warping locks `glottalResidual256` (`u_gci = 0.60`, `H_3..H_{28}` only)
 *    onto the dynamic Fant LF closure instant `te(Rd) in [0.44, 0.84]` with zero double-pulse ghosting.
 *  - Continuous C^infinity 1/f physiological laryngeal micro-flutter (`1.15 Hz` drift + `4.1 Hz + 6.9 Hz + 11.3 Hz`
 *    incommensurate cricothyroid tremor, `~3.8` cents in speech, `<= 1.2` cents in singing) via zero-trig
 *    block-reanchored complex phasors.
 *  - Silent-Span Fast-Path: skips LUT evaluation, PRNG, and 65-tap FIR decimation across pure silent spans.
 */
const GLOTTAL_BLOCK_BASE = 4096;
export function generateGlottalSource({ f0Arr, avArr, rdArr, creakArr, f0Ref, sr, oversample, seed, voicePrint, isSinging, }) {
    const n = f0Arr.length;
    const glottal = new Float64Array(n);
    const openEnv = new Float64Array(n);
    const glottalMod50 = new Float64Array(n);
    const periodBoundary = new Uint8Array(n);
    if (n === 0) {
        return { glottal, openEnv, periodBoundary, glottalMod50 };
    }
    const os = Math.max(2, oversample | 0);
    const invOs = 1.0 / os;
    const srOS = sr * os;
    const invSr = 1.0 / sr;
    const invSrOS = 1.0 / srOS;
    const safeF0Ref = Number.isFinite(f0Ref) && f0Ref > 0 ? clamp(f0Ref, 48.0, 1180.0) : 180.0;
    const glottalSmoothAlpha = 1.0 - Math.exp((-TWO_PI * 255.0) / srOS);
    const { wave: lfWave, open: lfOpen, te: lfTe, stride: lfStride } = getLfLut();
    const resTable = voicePrint &&
        voicePrint.glottalResidual256 &&
        voicePrint.glottalResidual256.length === 256 &&
        voicePrint.residualMix > 1e-5
        ? voicePrint.glottalResidual256
        : null;
    const baseResMix = resTable ? clamp(voicePrint.residualMix, 0.0, 0.45) * LF_RESIDUAL_RMS_REF : 0.0;
    const rdStepScale = (LF_RD_MAX - LF_RD_MIN) / LF_RD_STEPS;
    const rand = createPrng(seed ^ 0x9e3779b9);
    // Deterministic random initial phases for 1/f physiological laryngeal micro-flutter
    const flPhi0 = rand() * TWO_PI;
    const flPhi1 = rand() * TWO_PI;
    const flPhi2 = rand() * TWO_PI;
    const flPhi3 = rand() * TWO_PI;
    const rawFlutterCents = voicePrint && Number.isFinite(voicePrint.flutterCents) ? voicePrint.flutterCents : 3.8;
    const targetFlutterCents = isSinging
        ? clamp(Math.min(1.15, rawFlutterCents), 0.0, 1.2)
        : clamp(rawFlutterCents, 0.0, 8.0);
    const flutterAmpRatio = targetFlutterCents * CENTS_TO_RATIO;
    // Incommensurate 1/f laryngeal micro-flutter frequencies (Hz) & complex stepphasors
    const F_FL0 = 1.15;
    const F_FL1 = 4.1;
    const F_FL2 = 6.9;
    const F_FL3 = 11.3;
    const cosD0 = Math.cos(TWO_PI * F_FL0 * invSr);
    const sinD0 = Math.sin(TWO_PI * F_FL0 * invSr);
    const cosD1 = Math.cos(TWO_PI * F_FL1 * invSr);
    const sinD1 = Math.sin(TWO_PI * F_FL1 * invSr);
    const cosD2 = Math.cos(TWO_PI * F_FL2 * invSr);
    const sinD2 = Math.sin(TWO_PI * F_FL2 * invSr);
    const cosD3 = Math.cos(TWO_PI * F_FL3 * invSr);
    const sinD3 = Math.sin(TWO_PI * F_FL3 * invSr);
    let flRe0 = Math.cos(flPhi0);
    let flIm0 = Math.sin(flPhi0);
    let flRe1 = Math.cos(flPhi1);
    let flIm1 = Math.sin(flPhi1);
    let flRe2 = Math.cos(flPhi2);
    let flIm2 = Math.sin(flPhi2);
    let flRe3 = Math.cos(flPhi3);
    let flIm3 = Math.sin(flPhi3);
    const anchorFlutterPhasors = (sampleIdx) => {
        const t = sampleIdx * invSr;
        const a0 = flPhi0 + TWO_PI * F_FL0 * t;
        const a1 = flPhi1 + TWO_PI * F_FL1 * t;
        const a2 = flPhi2 + TWO_PI * F_FL2 * t;
        const a3 = flPhi3 + TWO_PI * F_FL3 * t;
        flRe0 = Math.cos(a0);
        flIm0 = Math.sin(a0);
        flRe1 = Math.cos(a1);
        flIm1 = Math.sin(a1);
        flRe2 = Math.cos(a2);
        flIm2 = Math.sin(a2);
        flRe3 = Math.cos(a3);
        flIm3 = Math.sin(a3);
    };
    // Online scalar ultra-slow (<1.6 Hz) physiological Rd contour drift (zero full-song array)
    const rdDriftRand = createPrng(seed ^ 0x7f4a7c15);
    const rdLpC = biquadCoeffsLPF(1.6, sr);
    const rdAnalyticalRms = Math.sqrt((Math.PI * 1.6) / (Math.SQRT2 * sr));
    const rdDriftScale = rdAnalyticalRms > 1e-12 ? 0.002 / rdAnalyticalRms : 0.0;
    let rdDriftZ1 = 0.0;
    let rdDriftZ2 = 0.0;
    let rdDriftCur = 0.0;
    let rdHasCachedSpare = false;
    let rdSpareGauss = 0.0;
    // Online scalar subglottal pressure slow envelope (~65 ms, 2.5 Hz LPF)
    const avLpC = biquadCoeffsLPF(2.5, sr);
    let avSlowZ1 = 0.0;
    let avSlowZ2 = 0.0;
    let avSlowCur = 0.0;
    let cycleIdx = 0;
    let shimmerState = 0.0;
    let jitterState = 0.0;
    let voicedDurSec = 0.0;
    let activeVoicing = false;
    let phase = 0.0;
    let curRdF = 24.0;
    let smoothRdF = 24.0;
    let curAmpScale = 0.0;
    let smoothAmpScale = 0.0;
    let curCyclePitchMul = 1.0;
    const startNewCycle = (baseIdx) => {
        const av = avArr[baseIdx];
        const rdBase = rdArr[baseIdx];
        const creak = creakArr ? clamp(creakArr[baseIdx], 0.0, 1.0) : 0.0;
        // Silky physiological micro-shimmer (~0.14%) & micro-jitter (~0.022%)
        const rGauss = (rand() + rand() + rand() - 1.5) * 0.88;
        shimmerState = 0.88 * shimmerState + 0.12 * rGauss;
        const shimmer = clamp(0.0014 * shimmerState, -0.0045, 0.0045);
        const jGauss = (rand() + rand() - 1.0) * 0.9;
        jitterState = 0.88 * jitterState + 0.12 * jGauss;
        const microJitter = clamp(0.00022 * jitterState, -0.00075, 0.00075);
        const rdSlowDrift = clamp(rdDriftCur * rdDriftScale, -0.005, 0.005);
        let cyclePitchMul = 1.0 + microJitter;
        let ampCreak = 1.0;
        const effortFirm = av > 0.82 ? -0.036 * clamp((av - 0.82) / 0.15, 0.0, 1.0) : 0.0;
        const decrescendo = clamp((avSlowCur - av - 0.012) / 0.13, 0.0, 1.0);
        const tailSoften = av < 0.82
            ? 0.038 * decrescendo + 0.016 * clamp((0.75 - av) / 0.28, 0.0, 1.0) * decrescendo
            : 0.0;
        const sustainSoften = voicedDurSec > 0.085 ? 0.012 * Math.min(1.0, (voicedDurSec - 0.085) / 0.12) : 0.0;
        // Thicker male thyroarytenoid vocal-fold body (<175 Hz) maintains firmer closed quotient (~52%)
        const bassClosure = -0.18 * clamp((205.0 - safeF0Ref) / 85.0, 0.0, 1.25);
        let rdEff = rdBase +
            effortFirm +
            tailSoften +
            0.018 * clamp(0.98 - rdBase, 0.0, 0.35) +
            bassClosure +
            sustainSoften +
            rdSlowDrift;
        if (av < 0.5) {
            rdEff += 0.18 * (0.5 - av);
        }
        if (creak > 0.05) {
            const alt = cycleIdx & 1 ? 1.0 : -1.0;
            cyclePitchMul *= 1.0 + alt * 0.095 * creak + (rand() - 0.5) * 0.032 * creak;
            ampCreak = 1.0 - (cycleIdx & 1 ? 0.165 * creak : 0.0);
            rdEff = clamp(rdEff - 0.11 * creak, 0.66, 2.45);
        }
        rdEff = clamp(rdEff, LF_RD_MIN, LF_RD_MAX);
        curRdF = ((rdEff - LF_RD_MIN) / (LF_RD_MAX - LF_RD_MIN)) * LF_RD_STEPS;
        curCyclePitchMul = cyclePitchMul;
        const f0Approx = clamp(f0Arr[baseIdx] * cyclePitchMul, 48.0, 1180.0);
        curAmpScale =
            ampCreak *
                (1.0 + shimmer) *
                Math.pow(f0Approx / safeF0Ref, 0.21) *
                Math.pow(1.02 / rdEff, 0.19);
        cycleIdx++;
    };
    const firTaps = os * 16 + 1;
    const fir = designLowpassSincFIR(firTaps, 0.472 / os);
    const half = (firTaps - 1) >> 1; // exact multiple of `os`: half === 8 * os
    const leadBase = (half / os) | 0; // 8 baseband samples lookahead for symmetric linear-phase FIR
    const histLenOS = 2 * half;
    const chunkOS = new Float64Array(histLenOS + GLOTTAL_BLOCK_BASE * os);
    const generateBasebandStep = (baseIdx, chunkOffset) => {
        if (baseIdx >= n) {
            for (let sub = 0; sub < os; sub++) {
                chunkOS[chunkOffset + sub] = 0.0;
            }
            return true;
        }
        // Advance C^infinity 1/f physiological laryngeal micro-flutter phasors
        const rawFlutterWave = 0.42 * flIm0 + 0.36 * flIm1 + 0.15 * flIm2 + 0.07 * flIm3;
        {
            const nR0 = flRe0 * cosD0 - flIm0 * sinD0;
            flIm0 = flRe0 * sinD0 + flIm0 * cosD0;
            flRe0 = nR0;
            const nR1 = flRe1 * cosD1 - flIm1 * sinD1;
            flIm1 = flRe1 * sinD1 + flIm1 * cosD1;
            flRe1 = nR1;
            const nR2 = flRe2 * cosD2 - flIm2 * sinD2;
            flIm2 = flRe2 * sinD2 + flIm2 * cosD2;
            flRe2 = nR2;
            const nR3 = flRe3 * cosD3 - flIm3 * sinD3;
            flIm3 = flRe3 * sinD3 + flIm3 * cosD3;
            flRe3 = nR3;
        }
        const av = avArr[baseIdx];
        if (av <= 1e-6 && Math.abs(avSlowZ1) < 1e-12 && Math.abs(avSlowZ2) < 1e-12) {
            avSlowCur = 0.0;
            avSlowZ1 = 0.0;
            avSlowZ2 = 0.0;
        }
        else {
            const yAv = avLpC.b0 * av + avSlowZ1;
            avSlowZ1 = avLpC.b1 * av - avLpC.a1 * yAv + avSlowZ2;
            avSlowZ2 = avLpC.b2 * av - avLpC.a2 * yAv;
            avSlowCur = yAv;
        }
        if (!activeVoicing && av < 1e-4) {
            if (av <= 1e-6 && Math.abs(rdDriftZ1) < 1e-12 && Math.abs(rdDriftZ2) < 1e-12) {
                rdDriftCur = 0.0;
                rdDriftZ1 = 0.0;
                rdDriftZ2 = 0.0;
            }
            else {
                const yRd = rdDriftZ1;
                rdDriftZ1 = -rdLpC.a1 * yRd + rdDriftZ2;
                rdDriftZ2 = -rdLpC.a2 * yRd;
                rdDriftCur = yRd;
            }
            periodBoundary[baseIdx] = 1;
            openEnv[baseIdx] = 0.0;
            glottalMod50[baseIdx] = 1.0;
            voicedDurSec = 0.0;
            for (let sub = 0; sub < os; sub++) {
                chunkOS[chunkOffset + sub] = 0.0;
            }
            return true;
        }
        let gNoise;
        if (rdHasCachedSpare) {
            gNoise = rdSpareGauss;
            rdHasCachedSpare = false;
        }
        else {
            const u1 = Math.max(1e-12, rdDriftRand());
            const u2 = rdDriftRand();
            const mag = Math.sqrt(-2.0 * Math.log(u1));
            const ang = TWO_PI * u2;
            gNoise = mag * Math.cos(ang);
            rdSpareGauss = mag * Math.sin(ang);
            rdHasCachedSpare = true;
        }
        const yRd = rdLpC.b0 * gNoise + rdDriftZ1;
        rdDriftZ1 = rdLpC.b1 * gNoise - rdLpC.a1 * yRd + rdDriftZ2;
        rdDriftZ2 = rdLpC.b2 * gNoise - rdLpC.a2 * yRd;
        rdDriftCur = yRd;
        const f0Base = f0Arr[baseIdx];
        const flutterBloom = clamp(0.32 + voicedDurSec * 10.5, 0.32, 1.0);
        const flutterMul = 1.0 + flutterAmpRatio * flutterBloom * rawFlutterWave;
        let baseResGate = 0.0;
        if (resTable !== null && av > 0.12) {
            const uAv = clamp((av - 0.12) / 0.24, 0.0, 1.0);
            const avSmoothGate = uAv * uAv * (3.0 - 2.0 * uAv);
            const onsetBloom = clamp(0.35 + voicedDurSec * 22.0, 0.35, 1.0);
            const f0PresenceScale = clamp(0.66 + 0.38 * ((f0Base - 105.0) / 105.0), 0.66, 1.06);
            const f0HeadGate = f0Base > 320.0 ? clamp(1.0 - (f0Base - 320.0) / 560.0, 0.30, 1.0) : 1.0;
            baseResGate = baseResMix * f0PresenceScale * avSmoothGate * onsetBloom * f0HeadGate;
        }
        let envSum = 0.0;
        let modSum = 0.0;
        let allZero = true;
        for (let sub = 0; sub < os; sub++) {
            if (!activeVoicing) {
                if (av < 1e-4) {
                    periodBoundary[baseIdx] = 1;
                    voicedDurSec = 0.0;
                    chunkOS[chunkOffset + sub] = 0.0;
                    modSum += 1.0;
                    continue;
                }
                activeVoicing = true;
                phase = 0.0;
                voicedDurSec = 0.0;
                periodBoundary[baseIdx] = 1;
                startNewCycle(baseIdx);
                smoothRdF = curRdF;
                smoothAmpScale = curAmpScale;
            }
            smoothRdF += glottalSmoothAlpha * (curRdF - smoothRdF);
            smoothAmpScale += glottalSmoothAlpha * (curAmpScale - smoothAmpScale);
            const rIdx = Math.min(LF_RD_STEPS - 1, Math.max(0, smoothRdF | 0));
            const rFrac = smoothRdF - rIdx;
            const phScaled = phase * LF_PHASE_N;
            const kIdx = phScaled | 0;
            const kFrac = phScaled - kIdx;
            const off0 = rIdx * lfStride + kIdx;
            const off1 = off0 + lfStride;
            const w0 = lfWave[off0] + kFrac * (lfWave[off0 + 1] - lfWave[off0]);
            const w1 = lfWave[off1] + kFrac * (lfWave[off1 + 1] - lfWave[off1]);
            let glotWave = w0 + rFrac * (w1 - w0);
            // GCI piecewise phase-warped mucosal micro-residual injection (H3..H28 only, u_gci = 0.60)
            if (baseResGate > 0.0 && resTable !== null) {
                const te = lfTe[rIdx] + rFrac * (lfTe[rIdx + 1] - lfTe[rIdx]);
                const uw = phase < te
                    ? 0.6 * (phase / te)
                    : 0.6 + 0.4 * ((phase - te) / (1.0 - te));
                const rPos = uw * 256.0;
                const rI0 = rPos & 255;
                const rF = rPos - (rPos | 0);
                const resVal = resTable[rI0] + rF * (resTable[(rI0 + 1) & 255] - resTable[rI0]);
                const rdInst = LF_RD_MIN + smoothRdF * rdStepScale;
                const rdGate = clamp(1.25 - 0.55 * (rdInst - 1.0), 0.25, 1.15);
                glotWave += baseResGate * rdGate * resVal;
            }
            const sampleVal = glotWave * av * smoothAmpScale;
            const o0 = lfOpen[off0] + kFrac * (lfOpen[off0 + 1] - lfOpen[off0]);
            const o1 = lfOpen[off1] + kFrac * (lfOpen[off1 + 1] - lfOpen[off1]);
            const openVal = o0 + rFrac * (o1 - o0);
            chunkOS[chunkOffset + sub] = sampleVal;
            if (sampleVal !== 0.0)
                allZero = false;
            envSum += openVal;
            modSum += av > 0.08 && phase >= 0.5 ? 0.5 : 1.0;
            if (av > 0.15) {
                voicedDurSec += invSrOS;
            }
            else {
                voicedDurSec = Math.max(0.0, voicedDurSec - 2.0 * invSrOS);
            }
            const f0Inst = clamp(f0Base * curCyclePitchMul * flutterMul, 48.0, 1180.0);
            phase += f0Inst * invSrOS;
            if (phase >= 1.0) {
                phase -= 1.0;
                periodBoundary[baseIdx] = 1;
                if (av < 1e-4) {
                    activeVoicing = false;
                    phase = 0.0;
                }
                else {
                    startNewCycle(baseIdx);
                }
            }
        }
        openEnv[baseIdx] = envSum * invOs;
        glottalMod50[baseIdx] = modSum * invOs;
        return allZero;
    };
    anchorFlutterPhasors(0);
    let historyHasNonZero = false;
    for (let m = 0; m < leadBase; m++) {
        if (!generateBasebandStep(m, half + m * os)) {
            historyHasNonZero = true;
        }
    }
    for (let bStart = 0; bStart < n; bStart += GLOTTAL_BLOCK_BASE) {
        const bLen = Math.min(GLOTTAL_BLOCK_BASE, n - bStart);
        const genStart = bStart + leadBase;
        const genEndExcl = genStart + bLen;
        const clampedGenStart = Math.min(n, genStart);
        const clampedGenEnd = Math.min(n, genEndExcl);
        if (!activeVoicing &&
            !historyHasNonZero &&
            Math.abs(avSlowZ1) < 1e-12 &&
            Math.abs(avSlowZ2) < 1e-12 &&
            Math.abs(rdDriftZ1) < 1e-12 &&
            Math.abs(rdDriftZ2) < 1e-12) {
            let blockAllSilent = true;
            for (let idx = clampedGenStart; idx < clampedGenEnd; idx++) {
                if (avArr[idx] > 1e-6) {
                    blockAllSilent = false;
                    break;
                }
            }
            if (blockAllSilent) {
                avSlowCur = 0.0;
                avSlowZ1 = 0.0;
                avSlowZ2 = 0.0;
                rdDriftCur = 0.0;
                rdDriftZ1 = 0.0;
                rdDriftZ2 = 0.0;
                voicedDurSec = 0.0;
                if (clampedGenEnd > clampedGenStart) {
                    periodBoundary.fill(1, clampedGenStart, clampedGenEnd);
                    glottalMod50.fill(1.0, clampedGenStart, clampedGenEnd);
                }
                continue;
            }
        }
        // Re-anchor analytic flutter phasors at exact sample `genStart` (zero cumulative FP drift & skip-safe)
        anchorFlutterPhasors(genStart);
        let blockHasNonZero = historyHasNonZero;
        for (let m = 0; m < bLen; m++) {
            const isZero = generateBasebandStep(genStart + m, histLenOS + m * os);
            if (!isZero)
                blockHasNonZero = true;
        }
        if (blockHasNonZero) {
            for (let loc = 0; loc < bLen; loc++) {
                const off = loc * os;
                let acc = 0.0;
                for (let j = 0; j < firTaps; j++) {
                    acc += chunkOS[off + j] * fir[j];
                }
                glottal[bStart + loc] = acc;
            }
        }
        const tailSrc = bLen * os;
        chunkOS.copyWithin(0, tailSrc, tailSrc + histLenOS);
        historyHasNonZero = false;
        for (let k = 0; k < histLenOS; k++) {
            if (chunkOS[k] !== 0.0) {
                historyHasNonZero = true;
                break;
            }
        }
    }
    periodBoundary[0] = 1;
    return { glottal, openEnv, periodBoundary, glottalMod50 };
}
