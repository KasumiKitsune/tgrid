/**
 * klatt-lf-synth — Deterministic PRNG, Klatt `LpNoiseSource`, & 4x Oversampled Fant LF Glottal Source
 */
import { TWO_PI, biquadCoeffsLPF, clamp, runBiquad } from './resonators.js';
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
export function generateGlottalSource({ f0Arr, avArr, rdArr, creakArr, f0Ref, sr, oversample, seed, }) {
    const n = f0Arr.length;
    const os = Math.max(2, oversample | 0);
    const srOS = sr * os;
    const invSr = 1.0 / sr;
    const invSrOS = 1.0 / srOS;
    const nOS = n * os;
    const safeF0Ref = Number.isFinite(f0Ref) && f0Ref > 0 ? clamp(f0Ref, 48.0, 1180.0) : 180.0;
    const glottalSmoothAlpha = 1.0 - Math.exp((-TWO_PI * 255.0) / srOS);
    const glottalOS = new Float64Array(nOS);
    const openEnvOS = new Float64Array(nOS);
    const mod50OS = new Float64Array(nOS);
    mod50OS.fill(1.0);
    const periodBoundary = new Uint8Array(n);
    const { wave: lfWave, open: lfOpen, stride: lfStride } = getLfLut();
    const rand = createPrng(seed ^ 0x9e3779b9);
    const flutterTimeOffset = rand() * 120.0;
    // Ultra-slow (<1.6 Hz) physiological Rd contour drift — zero cycle-to-cycle roughness
    const rdDriftNoise = generateGaussianNoise(n, seed ^ 0x7f4a7c15);
    const rdDriftLP = runBiquad(rdDriftNoise, biquadCoeffsLPF(1.6, sr), rdDriftNoise);
    let rdSumSq = 0.0;
    for (let i = 0; i < n; i++)
        rdSumSq += rdDriftLP[i] * rdDriftLP[i];
    const rdDriftScale = rdSumSq > 1e-12 ? 0.002 / Math.sqrt(rdSumSq / n) : 0.0;
    // Subglottal pressure slow envelope (~65 ms) for natural phrase-tail spectral tilt softening
    const avSlow = runBiquad(avArr, biquadCoeffsLPF(2.5, sr), new Float64Array(n));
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
        const rdSlowDrift = clamp(rdDriftLP[baseIdx] * rdDriftScale, -0.005, 0.005);
        // Klatt 1990 3-sine quasi-periodic physiological flutter (12.7 Hz + 7.1 Hz + 4.7 Hz)
        const tFl = baseIdx * invSr + flutterTimeOffset;
        const wFl = TWO_PI * tFl;
        const klattFlutter = 0.00024 * (Math.sin(12.7 * wFl) + Math.sin(7.1 * wFl) + Math.sin(4.7 * wFl));
        let freqMul = 1.0 + klattFlutter + microJitter;
        let ampCreak = 1.0;
        const effortFirm = av > 0.82 ? -0.036 * clamp((av - 0.82) / 0.15, 0.0, 1.0) : 0.0;
        const decrescendo = clamp((avSlow[baseIdx] - av - 0.012) / 0.13, 0.0, 1.0);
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
    for (let p = 0; p < nOS; p++) {
        const baseIdx = Math.min(n - 1, (p / os) | 0);
        const av = avArr[baseIdx];
        if (!activeVoicing) {
            if (av < 1e-4) {
                periodBoundary[baseIdx] = 1;
                voicedDurSec = 0.0;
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
        glottalOS[p] = sampleVal;
        openEnvOS[p] = openVal;
        // Klatt `Mod = 0.5`: attenuate aspiration/frication by 50% in the closed half-cycle when voiced
        mod50OS[p] = av > 0.08 && phase >= 0.5 ? 0.5 : 1.0;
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
    if (n > 0)
        periodBoundary[0] = 1;
    const firTaps = os * 16 + 1;
    const fir = designLowpassSincFIR(firTaps, 0.472 / os);
    const half = (firTaps - 1) >> 1;
    const glottal = new Float64Array(n);
    const openEnv = new Float64Array(n);
    const glottalMod50 = new Float64Array(n);
    const invOs = 1.0 / os;
    for (let i = 0; i < n; i++) {
        const center = i * os;
        let acc = 0.0;
        let jStart = 0;
        let jEnd = firTaps;
        const base = center - half;
        if (base < 0)
            jStart = -base;
        if (base + firTaps > nOS)
            jEnd = nOS - base;
        for (let j = jStart; j < jEnd; j++) {
            acc += glottalOS[base + j] * fir[j];
        }
        glottal[i] = acc;
        let envSum = 0.0;
        let modSum = 0.0;
        for (let k = 0; k < os; k++) {
            envSum += openEnvOS[center + k];
            modSum += mod50OS[center + k];
        }
        openEnv[i] = envSum * invOs;
        glottalMod50[i] = modSum * invOs;
    }
    return { glottal, openEnv, periodBoundary, glottalMod50 };
}
