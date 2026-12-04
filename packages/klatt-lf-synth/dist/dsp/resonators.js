/**
 * klatt-lf-synth — Klatt Spectral Tilt (`LpFilter1`), Pitch-Synchronous Normal-Form
 * Cascade/Parallel Resonators, Exact-Cancellation Pole-Zero Branches & RBJ Filters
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
// Klatt Exact Unity-DC 1-Pole Spectral Tilt Filter (`LpFilter1` at 3000 Hz)
// ---------------------------------------------------------------------------
export function runKlattTiltFilter(input, tiltDbArr, sr, out = null, periodBoundary = null) {
    const n = input.length;
    const y = out || new Float64Array(n);
    const fRef = Math.min(3000.0, 0.44 * sr);
    const cosW = Math.cos((TWO_PI * fRef) / sr);
    const isConst = typeof tiltDbArr === 'number';
    const computeAB = (tiltDb) => {
        const t = clamp(tiltDb, 0.0, 34.0);
        if (t <= 0.015)
            return [1.0, 0.0];
        const g = clamp(Math.pow(10.0, -t / 20.0), 0.02, 0.999);
        const g2 = g * g;
        const q = (1.0 - g2 * cosW) / Math.max(1e-12, 1.0 - g2);
        const b = q - Math.sqrt(Math.max(0.0, q * q - 1.0));
        return [1.0 - b, b];
    };
    let [a, b] = computeAB(isConst ? tiltDbArr : tiltDbArr[0]);
    let y1 = 0.0;
    for (let i = 0; i < n; i++) {
        if (!isConst && i > 0 && (!periodBoundary || periodBoundary[i] !== 0)) {
            [a, b] = computeAB(tiltDbArr[i]);
        }
        y1 = a * input[i] + b * y1;
        y[i] = y1;
    }
    return y;
}
/**
 * Klatt `outputLpFilter` (2-pole unity-DC resonator at 0 Hz with bandwidth = sr / 2):
 * Cleanly reconstructs the output waveform with zero mid-band coloration notches.
 */
export function runKlattOutputLpFilter(input, sr, out = null) {
    return runBiquad(input, biquadCoeffsLPF(Math.min(16200.0, 0.478 * sr), sr, 0.68), out);
}
// ---------------------------------------------------------------------------
// Unconditionally Stable Normal-Form Complex Resonators & Pole-Zero Branches
// ---------------------------------------------------------------------------
function computeMinFleshBandwidth(fHz, nyqGuardStart, nyqGuardSpan) {
    const radFloor = fHz > 1050.0 ? 35.0 + 0.015 * (fHz - 1050.0) : 35.0;
    if (fHz > nyqGuardStart) {
        return Math.max(radFloor, 35.0 + ((fHz - nyqGuardStart) / nyqGuardSpan) * 340.0);
    }
    return radFloor;
}
export function runNormalFormResonator(x, fArr, bwArr, sr, out, openEnv = null, avArr = null, deltaBwOpen = 0.0, periodBoundary = null) {
    const n = x.length;
    if (n === 0)
        return out;
    const maxF = 0.45 * sr;
    const nyqGuardStart = 0.38 * sr;
    const nyqGuardSpan = Math.max(1.0, maxF - nyqGuardStart);
    const piOverSr = Math.PI / sr;
    const twoPiOverSr = TWO_PI / sr;
    const cOpenConst = deltaBwOpen > 0.0 ? piOverSr * deltaBwOpen : 0.0;
    const useOpenMod = deltaBwOpen > 0.0 && openEnv !== null && avArr !== null;
    const fIsNum = typeof fArr === 'number';
    const bwIsNum = typeof bwArr === 'number';
    let zr = 0.0;
    let zi = 0.0;
    if (periodBoundary !== null && periodBoundary.length === n) {
        let fCur = clamp(fIsNum ? fArr : fArr[0], 110.0, maxF);
        let minBw = computeMinFleshBandwidth(fCur, nyqGuardStart, nyqGuardSpan);
        let bwCur = clamp(bwIsNum ? bwArr : bwArr[0], minBw, 2800.0);
        let r = Math.exp(-piOverSr * bwCur);
        let w = twoPiOverSr * fCur;
        let cw = Math.cos(w);
        let sw = Math.sin(w);
        let pr = r * cw;
        let pi = r * sw;
        let aCur = 1.0 - 2.0 * pr + r * r;
        let g = aCur / (pi + 1e-12);
        for (let i = 0; i < n; i++) {
            if (i > 0 && periodBoundary[i] !== 0 && (!fIsNum || !bwIsNum)) {
                const fNext = clamp(fIsNum ? fArr : fArr[i], 110.0, maxF);
                minBw = computeMinFleshBandwidth(fNext, nyqGuardStart, nyqGuardSpan);
                const bwNext = clamp(bwIsNum ? bwArr : bwArr[i], minBw, 2800.0);
                const rNext = Math.exp(-piOverSr * bwNext);
                const wNext = twoPiOverSr * fNext;
                const cwNext = Math.cos(wNext);
                const swNext = Math.sin(wNext);
                const prNext = rNext * cwNext;
                const piNext = rNext * swNext;
                const aNext = 1.0 - 2.0 * prNext + rNext * rNext;
                // klsyn88 / Fujisaki energy-conserving state compensation on downward formant shift
                if (fNext < fCur * 0.94 && aCur > 1e-12) {
                    const eScale = clamp(Math.sqrt((aNext / aCur) / (0.94 * 0.94)), 0.4, 1.0);
                    zr *= eScale;
                    zi *= eScale;
                }
                fCur = fNext;
                bwCur = bwNext;
                r = rNext;
                cw = cwNext;
                sw = swNext;
                pr = prNext;
                pi = piNext;
                aCur = aNext;
                g = aCur / (pi + 1e-12);
            }
            if (useOpenMod && avArr[i] > 0.05) {
                const dm = clamp(cOpenConst * openEnv[i], 0.0, 0.45);
                const rEff = r * (1.0 - dm + 0.5 * dm * dm - dm * dm * dm * 0.1666666667);
                const prEff = rEff * cw;
                const piEff = rEff * sw;
                const gEff = (1.0 - 2.0 * prEff + rEff * rEff) / (piEff + 1e-12);
                const nextZr = prEff * zr - piEff * zi + gEff * x[i];
                const nextZi = piEff * zr + prEff * zi;
                zr = nextZr;
                zi = nextZi;
                out[i] = zi;
            }
            else {
                const nextZr = pr * zr - pi * zi + g * x[i];
                const nextZi = pi * zr + pr * zi;
                zr = nextZr;
                zi = nextZi;
                out[i] = zi;
            }
        }
        return out;
    }
    // Standard 1 ms hop-interpolated mode (for standalone calls without periodBoundary)
    const hop = Math.max(1, Math.round(sr * 0.001));
    let fPrev = clamp(fIsNum ? fArr : fArr[0], 110.0, maxF);
    const minBw0 = computeMinFleshBandwidth(fPrev, nyqGuardStart, nyqGuardSpan);
    const bw0 = clamp(bwIsNum ? bwArr : bwArr[0], minBw0, 2800.0);
    let r0 = Math.exp(-piOverSr * bw0);
    const w0 = twoPiOverSr * fPrev;
    let cos0 = Math.cos(w0);
    let sin0 = Math.sin(w0);
    let aPrev = 1.0 - 2.0 * r0 * cos0 + r0 * r0;
    for (let segStart = 0; segStart < n; segStart += hop) {
        const segEnd = Math.min(n, segStart + hop);
        const segLen = segEnd - segStart;
        const nextIdx = Math.min(n - 1, segEnd);
        const f1 = clamp(fIsNum ? fArr : fArr[nextIdx], 110.0, maxF);
        const minBw1 = computeMinFleshBandwidth(f1, nyqGuardStart, nyqGuardSpan);
        const bw1 = clamp(bwIsNum ? bwArr : bwArr[nextIdx], minBw1, 2800.0);
        const r1 = Math.exp(-piOverSr * bw1);
        const w1 = twoPiOverSr * f1;
        const cos1 = Math.cos(w1);
        const sin1 = Math.sin(w1);
        const aNext = 1.0 - 2.0 * r1 * cos1 + r1 * r1;
        if (f1 < fPrev * 0.94 && aPrev > 1e-12) {
            const eScale = clamp(Math.sqrt((aNext / aPrev) / (0.94 * 0.94)), 0.4, 1.0);
            zr *= eScale;
            zi *= eScale;
        }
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
        fPrev = f1;
        aPrev = aNext;
        r0 = r1;
        cos0 = cos1;
        sin0 = sin1;
    }
    return out;
}
/**
 * Klatt Exact-Cancellation Pole-Zero Branch (`FNP` + `FNZ`):
 * Uses matched Direct-Form II $z^{-1}$ pole and zero sections so when `fp === fz` and `bwp === bwz`
 * (`wNas === 0` or `wLat === 0`), $H(z) \equiv 1$ identically (`maxErr < 1e-12`), while bounding
 * combined Nyquist gain to `<= +6 dB` (`MAX_NYQ_GAIN = 2.0`).
 */
export function runPoleZeroBranch(x, fpArr, bwpArr, fzArr, bwzArr, sr, uBuf, out, periodBoundary = null) {
    const n = x.length;
    if (n === 0)
        return out;
    const maxF = 0.45 * sr;
    const nyqGuardStart = 0.38 * sr;
    const nyqGuardSpan = Math.max(1.0, maxF - nyqGuardStart);
    const piOverSr = Math.PI / sr;
    const twoPiOverSr = TWO_PI / sr;
    const MAX_NYQ_GAIN = 2.0;
    const fpIsNum = typeof fpArr === 'number';
    const bwpIsNum = typeof bwpArr === 'number';
    const fzIsNum = typeof fzArr === 'number';
    const bwzIsNum = typeof bwzArr === 'number';
    const calcCoeffs = (idx) => {
        const fp = clamp(fpIsNum ? fpArr : fpArr[idx], 110.0, maxF);
        const minBwp = computeMinFleshBandwidth(fp, nyqGuardStart, nyqGuardSpan);
        const bwp = clamp(bwpIsNum ? bwpArr : bwpArr[idx], minBwp, 2800.0);
        const fz = clamp(fzIsNum ? fzArr : fzArr[idx], 110.0, maxF);
        const minBwz = computeMinFleshBandwidth(fz, nyqGuardStart, nyqGuardSpan);
        const bwz = clamp(bwzIsNum ? bwzArr : bwzArr[idx], minBwz, 2800.0);
        const rp = Math.exp(-piOverSr * bwp);
        const cp = 2.0 * rp * Math.cos(twoPiOverSr * fp);
        const bp = -rp * rp;
        const ap = Math.max(1e-9, 1.0 - cp - bp);
        const nyqPoleDen = Math.max(1e-6, 1.0 + cp - bp);
        const poleNyqMag = ap / nyqPoleDen;
        const rz = Math.exp(-piOverSr * bwz);
        const c1 = -2.0 * rz * Math.cos(twoPiOverSr * fz);
        const c2 = rz * rz;
        const dcZeroMag = 1.0 + c1 + c2;
        const nyqZeroMag = Math.max(1e-6, 1.0 - c1 + c2);
        const minSafeNorm = (poleNyqMag * nyqZeroMag) / MAX_NYQ_GAIN;
        const norm = Math.max(dcZeroMag, minSafeNorm, 1e-6);
        return { fp, ap, cp, bp, c1, c2, norm };
    };
    let cur = calcCoeffs(0);
    let u1 = 0.0;
    let u2 = 0.0;
    const allConst = fpIsNum && bwpIsNum && fzIsNum && bwzIsNum;
    const hop = Math.max(1, Math.round(sr * 0.001));
    for (let i = 0; i < n; i++) {
        if (!allConst && i > 0) {
            const shouldUpdate = periodBoundary !== null && periodBoundary.length === n
                ? periodBoundary[i] !== 0
                : i % hop === 0;
            if (shouldUpdate) {
                const next = calcCoeffs(i);
                if (next.fp < cur.fp * 0.94 && cur.ap > 1e-12) {
                    const eScale = clamp(Math.sqrt((next.ap / cur.ap) / (0.94 * 0.94)), 0.4, 1.0);
                    u1 *= eScale;
                    u2 *= eScale;
                }
                cur = next;
            }
        }
        const u0 = cur.ap * x[i] + cur.cp * u1 + cur.bp * u2;
        uBuf[i] = u0;
        out[i] = (u0 + cur.c1 * u1 + cur.c2 * u2) / cur.norm;
        u2 = u1;
        u1 = u0;
    }
    return out;
}
/**
 * Klatt `chdh/klatt-syn` Peak-Normalized Parallel Formant Resonator:
 * Applies `diffGain = sqrt(2 - 2 * cos(w))` compensation when driven by first-differenced
 * frication so parallel formants (`-F2, +F3, -F4, +F5, -F6`) track live speaker vocal-tract
 * formants with uniform peak gain and smooth phase continuity.
 */
export function runKlattParallelResonator(xDiff, fArr, bwArr, sr, out, periodBoundary = null, sign = 1.0) {
    const n = xDiff.length;
    if (n === 0)
        return out;
    const maxF = 0.448 * sr;
    const piOverSr = Math.PI / sr;
    const twoPiOverSr = TWO_PI / sr;
    const fIsNum = typeof fArr === 'number';
    const bwIsNum = typeof bwArr === 'number';
    const hop = Math.max(1, Math.round(sr * 0.001));
    const calc = (idx) => {
        const f = clamp(fIsNum ? fArr : fArr[idx], 160.0, maxF);
        const bw = clamp(bwIsNum ? bwArr : bwArr[idx], 45.0, 2600.0);
        const r = Math.exp(-piOverSr * bw);
        const w = twoPiOverSr * f;
        const c = 2.0 * r * Math.cos(w);
        const b = -r * r;
        // Peak gain of 1 / (1 - c z^-1 - b z^-2) is ~ 1 / ((1 - r) * sin(w));
        // divide by diffGain = sqrt(2 - 2*cos(w)) = 2*sin(w/2) as in chdh/klatt-syn
        const diffGain = Math.max(0.08, Math.sqrt(Math.max(1e-6, 2.0 - 2.0 * Math.cos(w))));
        const peakNorm = (1.0 - r) * Math.max(0.14, Math.sin(w));
        const a = (sign * peakNorm) / diffGain;
        return { a, c, b };
    };
    let cur = calc(0);
    let y1 = 0.0;
    let y2 = 0.0;
    const isConst = fIsNum && bwIsNum;
    for (let i = 0; i < n; i++) {
        if (!isConst && i > 0) {
            const upd = periodBoundary !== null && periodBoundary.length === n
                ? periodBoundary[i] !== 0
                : i % hop === 0;
            if (upd)
                cur = calc(i);
        }
        const y0 = cur.a * xDiff[i] + cur.c * y1 + cur.b * y2;
        y2 = y1;
        y1 = y0;
        out[i] = y0;
    }
    return out;
}
