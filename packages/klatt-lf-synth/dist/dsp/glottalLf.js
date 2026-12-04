/**
 * klatt-lf-synth — Deterministic PRNG, Gaussian Noise & 4x Oversampled Fant LF Glottal Source
 */
import { TWO_PI, biquadCoeffsLPF, clamp, runBiquad } from './resonators.js';
// ---------------------------------------------------------------------------
// Deterministic PRNG & Gaussian White Noise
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
const LF_RD_STEPS = 64; // 65 rows (step = 0.03125)
const LF_PHASE_N = 2048;
let CACHED_LF_LUT = null;
function getLfLut() {
    if (CACHED_LF_LUT)
        return CACHED_LF_LUT;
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
        const rowOff = r * stride;
        for (let k = 0; k < LF_PHASE_N; k++) {
            const tau = k * invN;
            wave[rowOff + k] = eTmp[k] - dcCoeff * wTmp[k];
            if (tau < te) {
                const sOpen = Math.sin(Math.PI * tau * invTe);
                open[rowOff + k] = sOpen > 0.0 ? Math.pow(sOpen, 1.22) : 0.0;
            }
            else {
                open[rowOff + k] = 0.0;
            }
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
    for (let i = 0; i < n; i++)
        dSumSq += driftLP[i] * driftLP[i];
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
        const vibDepth = voicedDurSec > 0.095 ? 0.0034 * Math.min(1.0, (voicedDurSec - 0.095) / 0.11) : 0.0;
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
            freqMul *= 1.0 + alt * 0.1 * creak + (rand() - 0.5) * 0.035 * creak;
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
        }
        else {
            voicedDurSec = Math.max(0.0, voicedDurSec - 2.0 * invSrOS);
        }
        if (phase >= 1.0) {
            phase -= 1.0;
            if (av < 1e-4) {
                activeVoicing = false;
                phase = 0.0;
            }
            else {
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
        if (base < 0)
            jStart = -base;
        if (base + firTaps > nOS)
            jEnd = nOS - base;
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
