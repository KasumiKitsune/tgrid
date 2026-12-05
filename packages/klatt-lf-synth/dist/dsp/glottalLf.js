/**
 * klatt-lf-synth — Deterministic PRNG, Klatt `LpNoiseSource`, & Streaming-Block
 * 4x Oversampled Fant LF Glottal Source with Silent-Span Fast-Path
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
let CACHED_LF_LUT = null;
function getLfLut() {
    if (CACHED_LF_LUT)
        return CACHED_LF_LUT;
    const rows = LF_RD_STEPS + 1;
    const stride = LF_PHASE_N + 1;
    const wave = new Float64Array(rows * stride);
    const open = new Float64Array(rows * stride);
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
    CACHED_LF_LUT = { wave, open, stride };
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
 * Fixed-block streaming 4x-oversampled Fant LF glottal source (`GLOTTAL_BLOCK_BASE = 4096`):
 *  - Eliminates full-song `n * oversample` `Float64Array` allocations (~582 MB at 252s @ 24kHz,
 *    ~1.07 GB at 44.1kHz), replacing them with a single reusable `< 260 KB` overlap-save chunk
 *    buffer and online double-precision scalar state accumulators.
 *  - Inline baseband box-car decimation for `openEnv` and `glottalMod50` (zero oversampled buffer).
 *  - Silent-Span Fast-Path: skips LUT/transcendental evaluation, Box-Muller PRNG, and 65-tap FIR
 *    convolution across pure silent spans (`av <= 1e-6`, `!activeVoicing`, zero FIR history).
 */
const GLOTTAL_BLOCK_BASE = 4096;
export function generateGlottalSource({ f0Arr, avArr, rdArr, creakArr, f0Ref, sr, oversample, seed, }) {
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
    const { wave: lfWave, open: lfOpen, stride: lfStride } = getLfLut();
    const rand = createPrng(seed ^ 0x9e3779b9);
    const flutterTimeOffset = rand() * 120.0;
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
    let curFreqMul = 1.0;
    const startNewCycle = (baseIdx) => {
        const av = avArr[baseIdx];
        const rdBase = rdArr[baseIdx];
        const creak = creakArr ? clamp(creakArr[baseIdx], 0.0, 1.0) : 0.0;
        // Silky physiological micro-shimmer (~0.14%) & micro-jitter (~0.025%)
        const rGauss = (rand() + rand() + rand() - 1.5) * 0.88;
        shimmerState = 0.88 * shimmerState + 0.12 * rGauss;
        const shimmer = clamp(0.0014 * shimmerState, -0.0045, 0.0045);
        const jGauss = (rand() + rand() - 1.0) * 0.9;
        jitterState = 0.88 * jitterState + 0.12 * jGauss;
        const microJitter = clamp(0.00025 * jitterState, -0.0008, 0.0008);
        const rdSlowDrift = clamp(rdDriftCur * rdDriftScale, -0.005, 0.005);
        // Klatt 1990 3-sine quasi-periodic physiological flutter (12.7 Hz + 7.1 Hz + 4.7 Hz)
        const tFl = baseIdx * invSr + flutterTimeOffset;
        const wFl = TWO_PI * tFl;
        const klattFlutter = 0.00024 * (Math.sin(12.7 * wFl) + Math.sin(7.1 * wFl) + Math.sin(4.7 * wFl));
        let freqMul = 1.0 + klattFlutter + microJitter;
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
            freqMul *= 1.0 + alt * 0.095 * creak + (rand() - 0.5) * 0.032 * creak;
            ampCreak = 1.0 - (cycleIdx & 1 ? 0.165 * creak : 0.0);
            rdEff = clamp(rdEff - 0.11 * creak, 0.66, 2.45);
        }
        rdEff = clamp(rdEff, LF_RD_MIN, LF_RD_MAX);
        curRdF = ((rdEff - LF_RD_MIN) / (LF_RD_MAX - LF_RD_MIN)) * LF_RD_STEPS;
        curFreqMul = freqMul;
        const f0Approx = clamp(f0Arr[baseIdx] * freqMul, 48.0, 1180.0);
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
            const sampleVal = (w0 + rFrac * (w1 - w0)) * av * smoothAmpScale;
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
            const f0Inst = clamp(f0Arr[baseIdx] * curFreqMul, 48.0, 1180.0);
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
