/**
 * klatt-lf-synth — RBJ Biquad Filters, Normal-Form Complex-Pole Resonators & Pole-Zero Branches
 */
export const TWO_PI = 2.0 * Math.PI;
export function clamp(v, lo, hi) {
    if (!Number.isFinite(v))
        return lo;
    return v < lo ? lo : v > hi ? hi : v;
}
// ---------------------------------------------------------------------------
// Biquad Filters (RBJ Audio EQ Cookbook) — Zero Hot-Loop Allocation
// ---------------------------------------------------------------------------
export function biquadCoeffsHPF(fc, sr, q = Math.SQRT1_2) {
    const f = clamp(fc, 10, 0.47 * sr);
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
export function biquadCoeffsLPF(fc, sr, q = Math.SQRT1_2) {
    const f = clamp(fc, 1.0, 0.482 * sr);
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
export function biquadCoeffsHighShelf(fc, sr, gainDb, q = 0.7071) {
    const f = clamp(fc, 80, 0.46 * sr);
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
export function biquadCoeffsPeakEQ(fc, sr, gainDb, q = 1.1) {
    const f = clamp(fc, 40, 0.465 * sr);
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
export function runBiquad(input, coeffs, out = null) {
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
export function runBandpass(input, fLow, fHigh, sr, out = null, hpStages = 1, lpStages = 1) {
    const lo = clamp(fLow, 15, 0.445 * sr);
    const hi = clamp(Math.max(fHigh, lo + 40), lo + 40, 0.482 * sr);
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
// Unconditionally Stable Normal-Form Complex Resonators & Pole-Zero Branches
// ---------------------------------------------------------------------------
/**
 * Compute physiological minimum soft-wall + lip-radiation resonator bandwidth (Hz),
 * preventing high-Q metallic tuning-fork ringing above 1.1 kHz while preserving
 * full narrow-formant capability below 1.0 kHz.
 */
function computeMinFleshBandwidth(fHz, nyqGuardStart, nyqGuardSpan) {
    const radFloor = fHz > 1050.0 ? 35.0 + 0.015 * (fHz - 1050.0) : 35.0;
    if (fHz > nyqGuardStart) {
        return Math.max(radFloor, 35.0 + ((fHz - nyqGuardStart) / nyqGuardSpan) * 340.0);
    }
    return radFloor;
}
export function runNormalFormResonator(x, fArr, bwArr, sr, out, openEnv = null, avArr = null, deltaBwOpen = 0.0) {
    const n = x.length;
    const hop = Math.max(1, Math.round(sr * 0.001));
    const maxF = 0.45 * sr;
    const nyqGuardStart = 0.38 * sr;
    const nyqGuardSpan = Math.max(1.0, maxF - nyqGuardStart);
    const piOverSr = Math.PI / sr;
    const twoPiOverSr = TWO_PI / sr;
    const cOpenConst = deltaBwOpen > 0.0 ? piOverSr * deltaBwOpen : 0.0;
    let zr = 0.0;
    let zi = 0.0;
    const f0 = clamp(typeof fArr === 'number' ? fArr : fArr[0], 110.0, maxF);
    const minBw0 = computeMinFleshBandwidth(f0, nyqGuardStart, nyqGuardSpan);
    const bw0 = clamp(typeof bwArr === 'number' ? bwArr : bwArr[0], minBw0, 2800.0);
    let r0 = Math.exp(-piOverSr * bw0);
    const w0 = twoPiOverSr * f0;
    let cos0 = Math.cos(w0);
    let sin0 = Math.sin(w0);
    const useOpenMod = deltaBwOpen > 0.0 && openEnv !== null && avArr !== null;
    for (let segStart = 0; segStart < n; segStart += hop) {
        const segEnd = Math.min(n, segStart + hop);
        const segLen = segEnd - segStart;
        const nextIdx = Math.min(n - 1, segEnd);
        const f1 = clamp(typeof fArr === 'number' ? fArr : fArr[nextIdx], 110.0, maxF);
        const minBw1 = computeMinFleshBandwidth(f1, nyqGuardStart, nyqGuardSpan);
        const bw1 = clamp(typeof bwArr === 'number' ? bwArr : bwArr[nextIdx], minBw1, 2800.0);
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
        }
        else {
            for (let i = segStart; i < segEnd; i++) {
                let rEff = r;
                if (avArr[i] > 0.05) {
                    const dm = clamp(cOpenConst * openEnv[i], 0.0, 0.45);
                    rEff = r * (1.0 - dm + 0.5 * dm * dm - dm * dm * dm * 0.1666666667);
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
    const maxF = 0.45 * sr;
    const piOverSr = Math.PI / sr;
    const twoPiOverSr = TWO_PI / sr;
    const MAX_NYQ_GAIN = 2.0; // +6 dB hard ceiling on combined pole-zero Nyquist gain
    const computePoleRatio = (idx) => {
        const fp = clamp(typeof fpArr === 'number' ? fpArr : fpArr[idx], 110.0, maxF);
        const bwp = clamp(typeof bwpArr === 'number' ? bwpArr : bwpArr[idx], 35.0, 2800.0);
        const rp = Math.exp(-piOverSr * bwp);
        const pCos = rp * Math.cos(twoPiOverSr * fp);
        const rp2 = rp * rp;
        const dp = Math.max(1e-9, 1.0 - 2.0 * pCos + rp2);
        const np = Math.max(1e-6, 1.0 + 2.0 * pCos + rp2);
        return dp / np;
    };
    let pRatio0 = computePoleRatio(0);
    const fz0 = clamp(typeof fzArr === 'number' ? fzArr : fzArr[0], 110.0, maxF);
    const bwz0 = clamp(typeof bwzArr === 'number' ? bwzArr : bwzArr[0], 35.0, 2800.0);
    const rz0 = Math.exp(-piOverSr * bwz0);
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
        const bwz1 = clamp(typeof bwzArr === 'number' ? bwzArr : bwzArr[nextIdx], 35.0, 2800.0);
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
