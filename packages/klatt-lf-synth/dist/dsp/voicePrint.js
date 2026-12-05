/**
 * klatt-lf-synth — Route 2 Realtime (<12 ms) Inverse-Filtering Acoustic VoicePrint Extractor,
 * 6 Frozen `STUDIO_VOICE_PRINTS`, & Sample-Rate-Adaptive 64-Tap Minimum-Phase Cavity FIR
 *
 * Pure TypeScript, zero external dependencies, browser/AudioWorklet & Node compatible:
 *  1. 4x-decimated coarse + full-rate parabolic-refined autocorrelation F0 estimator.
 *  2. 24th-order Levinson-Durbin LPC inverse filtering -> glottal flow derivative u'_g(t),
 *     GCI negative-peak phase alignment at `u_gci = 0.60`, and strict `H_3..H_{28}`
 *     orthogonal harmonic bandpass reconstruction (zero DC, zero `H_1/H_2`).
 *  3. Packed dual-frame Radix-2 1024-pt FFT real-cepstrum liftering (`0.42 - 1.90 ms`) +
 *     homomorphic minimum-phase causal 64-tap cavity FIR (`h[0]` main tap, right-half cosine
 *     fade strictly on tail taps `44..63`, `150 - 1200 Hz` unity linear gain `1.000`).
 */
import { TWO_PI, clamp } from './resonators.js';
import { isSupportedVoice, resolveVoiceProfile } from './voices.js';
export const VOICE_PRINT_BASE_SR = 24000;
export const VOICE_PRINT_RESIDUAL_LEN = 256;
export const VOICE_PRINT_FIR_TAPS = 64;
export const VOICE_PRINT_GCI_PHASE = 0.6;
const FFT_N = 1024;
const FFT_HALF = 512;
const H_MIN = 3;
const H_MAX = 28;
const H_COUNT = H_MAX - H_MIN + 1;
const MAX_SCAN_FRAMES = 56;
const MAX_TOP_CANDS = 24;
const MAX_MODAL_FRAMES = 14;
const BIT_REV_1024 = new Uint16Array(FFT_N);
for (let i = 1, j = 0; i < FFT_N; i++) {
    let bit = FFT_N >> 1;
    for (; j & bit; bit >>= 1)
        j ^= bit;
    j ^= bit;
    BIT_REV_1024[i] = j;
}
const TWIDDLE_COS = new Float64Array(FFT_HALF);
const TWIDDLE_SIN = new Float64Array(FFT_HALF);
for (let k = 0; k < FFT_HALF; k++) {
    const ang = (-TWO_PI * k) / FFT_N;
    TWIDDLE_COS[k] = Math.cos(ang);
    TWIDDLE_SIN[k] = Math.sin(ang);
}
const HARM_COS = new Float64Array(H_COUNT * VOICE_PRINT_RESIDUAL_LEN);
const HARM_SIN = new Float64Array(H_COUNT * VOICE_PRINT_RESIDUAL_LEN);
for (let h = H_MIN; h <= H_MAX; h++) {
    const row = (h - H_MIN) * VOICE_PRINT_RESIDUAL_LEN;
    for (let k = 0; k < VOICE_PRINT_RESIDUAL_LEN; k++) {
        const ang = (TWO_PI * h * k) / VOICE_PRINT_RESIDUAL_LEN;
        HARM_COS[row + k] = Math.cos(ang);
        HARM_SIN[row + k] = Math.sin(ang);
    }
}
// Preallocated monomorphic workspaces (zero GC, small V8 TurboFan functions, zero OSR bailouts)
const WORK_FFT_RE = new Float64Array(FFT_N);
const WORK_FFT_IM = new Float64Array(FFT_N);
const WORK_PSD = new Float64Array(FFT_HALF + 1);
const WORK_LOG_MAG = new Float64Array(FFT_HALF + 1);
const WORK_LPC_R = new Float64Array(36);
const WORK_LPC_A = new Float64Array(36);
const WORK_LPC_PREV = new Float64Array(36);
const WORK_ACC_CYCLE = new Float64Array(VOICE_PRINT_RESIDUAL_LEN);
const WORK_TMP_CYCLE = new Float64Array(VOICE_PRINT_RESIDUAL_LEN);
const WORK_RES64 = new Float64Array(VOICE_PRINT_RESIDUAL_LEN);
const WORK_CHARM = new Float64Array(H_COUNT);
const WORK_SHARM = new Float64Array(H_COUNT);
const WORK_CAND_STARTS = new Int32Array(MAX_SCAN_FRAMES);
const WORK_CAND_RMS = new Float64Array(MAX_SCAN_FRAMES);
const WORK_CAND_ZCR = new Float64Array(MAX_SCAN_FRAMES);
const WORK_TOP_STARTS = new Int32Array(MAX_TOP_CANDS);
const WORK_TOP_RMS = new Float64Array(MAX_TOP_CANDS);
const WORK_VF_STARTS = new Int32Array(MAX_TOP_CANDS);
const WORK_VF_F0 = new Float64Array(MAX_TOP_CANDS);
const WORK_VF_T0 = new Float64Array(MAX_TOP_CANDS);
const WORK_VF_SCORE = new Float64Array(MAX_TOP_CANDS);
const WORK_SORT_BUF = new Float64Array(MAX_TOP_CANDS);
const WORK_MODAL_STARTS = new Int32Array(MAX_MODAL_FRAMES);
const WORK_MODAL_T0 = new Float64Array(MAX_MODAL_FRAMES);
const WORK_FRAME_PCM = new Float64Array(2048);
const WORK_DEC_BUF = new Float64Array(1024);
const WORK_RLOCAL = new Float64Array(32);
const WORK_HANN_LPC = new Float64Array(2048);
const WORK_HANN_FFT = new Float64Array(FFT_N);
const WORK_PRE_WIN = new Float64Array(2048);
const WORK_UG_DERIV = new Float64Array(2048);
const SLICE_VOICEPRINT_CACHE = new WeakMap();
const ADAPTED_FIR_CACHE = new WeakMap();
function fft1024InPlace(re, im, inverse) {
    for (let i = 0; i < FFT_N; i++) {
        const j = BIT_REV_1024[i];
        if (i < j) {
            const tr = re[i];
            re[i] = re[j];
            re[j] = tr;
            const ti = im[i];
            im[i] = im[j];
            im[j] = ti;
        }
    }
    const sign = inverse ? -1.0 : 1.0;
    for (let len = 2; len <= FFT_N; len <<= 1) {
        const half = len >> 1;
        const step = FFT_N / len;
        for (let i = 0; i < FFT_N; i += len) {
            for (let j = 0; j < half; j++) {
                const twIdx = j * step;
                const wR = TWIDDLE_COS[twIdx];
                const wI = sign * TWIDDLE_SIN[twIdx];
                const idx0 = i + j;
                const idx1 = idx0 + half;
                const uR = re[idx0];
                const uI = im[idx0];
                const xR = re[idx1];
                const xI = im[idx1];
                const vR = xR * wR - xI * wI;
                const vI = xR * wI + xI * wR;
                re[idx0] = uR + vR;
                im[idx0] = uI + vI;
                re[idx1] = uR - vR;
                im[idx1] = uI - vI;
            }
        }
    }
    if (inverse) {
        const invN = 1.0 / FFT_N;
        for (let i = 0; i < FFT_N; i++) {
            re[i] *= invN;
            im[i] *= invN;
        }
    }
}
function solveLevinsonDurbin(r, order, aOut) {
    aOut.fill(0.0, 0, order + 1);
    aOut[0] = 1.0;
    if (!(r[0] > 1e-12))
        return 0.0;
    let err = r[0];
    for (let m = 1; m <= order; m++) {
        let sum = r[m];
        for (let k = 1; k < m; k++)
            sum += aOut[k] * r[m - k];
        const rc = clamp(-sum / Math.max(1e-15, err), -0.992, 0.992);
        for (let k = 1; k < m; k++)
            WORK_LPC_PREV[k] = aOut[k];
        aOut[m] = rc;
        for (let k = 1; k < m; k++)
            aOut[k] = WORK_LPC_PREV[k] + rc * WORK_LPC_PREV[m - k];
        err *= 1.0 - rc * rc;
        if (err <= 1e-14)
            break;
    }
    return err;
}
function copyFrameWindow(pcm, startWithHist, totalLen, dst) {
    for (let i = 0; i < totalLen; i++) {
        dst[i] = pcm[startWithHist + i];
    }
}
function selectVoicedCandidateFrames(pcm, n, frameLen, lpcOrder) {
    const availSpan = Math.max(1, n - frameLen - lpcOrder);
    const scanCount = Math.min(MAX_SCAN_FRAMES, Math.max(1, Math.floor(availSpan / Math.max(32, frameLen >> 1)) + 1));
    let maxRms = 0.0;
    const stepMean = Math.max(1, frameLen >> 2);
    const halfSamples = Math.max(1, frameLen >> 1);
    for (let c = 0; c < scanCount; c++) {
        const st = lpcOrder + (scanCount > 1 ? Math.floor((c * (availSpan - 1)) / (scanCount - 1)) : 0);
        WORK_CAND_STARTS[c] = st;
        let sum = 0.0;
        for (let i = 0; i < frameLen; i += 4)
            sum += pcm[st + i];
        const mean = sum / stepMean;
        let sq = 0.0;
        let zc = 0;
        let prev = pcm[st] - mean;
        for (let i = 0; i < frameLen; i += 2) {
            const v = pcm[st + i] - mean;
            sq += v * v;
            if ((v >= 0.0 && prev < 0.0) || (v < 0.0 && prev >= 0.0))
                zc++;
            prev = v;
        }
        const r = Math.sqrt(sq / halfSamples);
        WORK_CAND_RMS[c] = r;
        WORK_CAND_ZCR[c] = zc / halfSamples;
        if (r > maxRms)
            maxRms = r;
    }
    // Insertion-select up to MAX_TOP_CANDS highest-RMS voiced candidates
    let topCount = 0;
    const rmsThr = maxRms * 0.14;
    for (let pass = 0; pass < 2; pass++) {
        topCount = 0;
        for (let c = 0; c < scanCount; c++) {
            const r = WORK_CAND_RMS[c];
            const ok = pass === 0 ? r >= rmsThr && WORK_CAND_ZCR[c] <= 0.32 : r > 1e-6;
            if (!ok)
                continue;
            let pos = topCount;
            if (topCount < MAX_TOP_CANDS) {
                topCount++;
            }
            else if (r <= WORK_TOP_RMS[MAX_TOP_CANDS - 1]) {
                continue;
            }
            else {
                pos = MAX_TOP_CANDS - 1;
            }
            while (pos > 0 && r > WORK_TOP_RMS[pos - 1]) {
                WORK_TOP_RMS[pos] = WORK_TOP_RMS[pos - 1];
                WORK_TOP_STARTS[pos] = WORK_TOP_STARTS[pos - 1];
                pos--;
            }
            WORK_TOP_RMS[pos] = r;
            WORK_TOP_STARTS[pos] = WORK_CAND_STARTS[c];
        }
        if (topCount >= 4)
            break;
    }
    return topCount;
}
function estimateSingleFrameF0(frame, frameLen, sr, lagMin, lagMax) {
    const decFactor = sr >= 20000 ? 4 : 2;
    const lagMinD = Math.max(2, Math.floor(lagMin / decFactor));
    const lagMaxD = Math.max(lagMinD + 1, Math.ceil(lagMax / decFactor));
    const decLen = Math.floor(frameLen / decFactor);
    let mSum = 0.0;
    if (decFactor === 4) {
        for (let i = 0; i < decLen; i++) {
            const base = i << 2;
            const v = 0.25 * (frame[base] + frame[base + 1] + frame[base + 2] + frame[base + 3]);
            WORK_DEC_BUF[i] = v;
            mSum += v;
        }
    }
    else {
        for (let i = 0; i < decLen; i++) {
            const base = i << 1;
            const v = 0.5 * (frame[base] + frame[base + 1]);
            WORK_DEC_BUF[i] = v;
            mSum += v;
        }
    }
    const mean = mSum / decLen;
    for (let i = 0; i < decLen; i++)
        WORK_DEC_BUF[i] -= mean;
    const wD = decLen - lagMaxD - 1;
    if (wD < 12)
        return -1.0;
    let e0D = 0.0;
    for (let i = 0; i < wD; i++)
        e0D += WORK_DEC_BUF[i] * WORK_DEC_BUF[i];
    if (e0D < 1e-12)
        return -1.0;
    let bestLagD = lagMinD;
    let bestScoreD = -1.0;
    let runED = 0.0;
    for (let i = 0; i < wD; i++) {
        const v = WORK_DEC_BUF[i + lagMinD];
        runED += v * v;
    }
    const spanD = Math.max(1, lagMaxD - lagMinD);
    for (let tauD = lagMinD; tauD <= lagMaxD; tauD++) {
        if (tauD > lagMinD) {
            const drop = WORK_DEC_BUF[tauD - 1];
            const add = WORK_DEC_BUF[tauD - 1 + wD];
            runED += add * add - drop * drop;
        }
        if (runED <= 1e-14)
            continue;
        let dot = 0.0;
        for (let i = 0; i < wD; i++)
            dot += WORK_DEC_BUF[i] * WORK_DEC_BUF[i + tauD];
        const r = dot / Math.sqrt(e0D * runED);
        const score = r * (1.0 - 0.045 * ((tauD - lagMinD) / spanD));
        if (score > bestScoreD) {
            bestScoreD = score;
            bestLagD = tauD;
        }
    }
    const wFull = Math.min(224, frameLen - lagMax - 2);
    if (wFull < 32)
        return -1.0;
    let e0 = 0.0;
    for (let i = 0; i < wFull; i++) {
        const v = frame[i] - mean;
        e0 += v * v;
    }
    if (e0 < 1e-12)
        return -1.0;
    const tLo = Math.max(lagMin, bestLagD * decFactor - decFactor);
    const tHi = Math.min(lagMax, bestLagD * decFactor + decFactor);
    const rLen = tHi - tLo + 1;
    let bestK = 0;
    let bestR = -1.0;
    for (let tau = tLo; tau <= tHi; tau++) {
        let dot = 0.0;
        let et = 0.0;
        for (let i = 0; i < wFull; i++) {
            const x0 = frame[i] - mean;
            const xt = frame[i + tau] - mean;
            dot += x0 * xt;
            et += xt * xt;
        }
        const r = et > 1e-14 ? dot / Math.sqrt(e0 * et) : 0.0;
        const k = tau - tLo;
        WORK_RLOCAL[k] = r;
        if (r > bestR) {
            bestR = r;
            bestK = k;
        }
    }
    if (bestR < 0.5)
        return -1.0;
    let tauSub = tLo + bestK;
    if (bestK > 0 && bestK < rLen - 1) {
        const y0 = WORK_RLOCAL[bestK - 1];
        const y1 = WORK_RLOCAL[bestK];
        const y2 = WORK_RLOCAL[bestK + 1];
        const denom = 2.0 * (2.0 * y1 - y2 - y0);
        if (Math.abs(denom) > 1e-12) {
            tauSub += clamp((y2 - y0) / denom, -0.5, 0.5);
        }
    }
    // Pack tauSub and bestR via WORK_RLOCAL[31] = bestR
    WORK_RLOCAL[31] = bestR;
    return tauSub;
}
function insertionSortFloat64(arr, len) {
    for (let i = 1; i < len; i++) {
        const v = arr[i];
        let j = i - 1;
        while (j >= 0 && arr[j] > v) {
            arr[j + 1] = arr[j];
            j--;
        }
        arr[j + 1] = v;
    }
}
function inverseFilterFrameCycles(frameWithHist, lpcOrder, frameLen, lpcWinLen, T0) {
    for (let i = 0; i < lpcWinLen; i++) {
        const idx = lpcOrder + i;
        WORK_PRE_WIN[i] = (frameWithHist[idx] - 0.58 * frameWithHist[idx - 1]) * WORK_HANN_LPC[i];
    }
    for (let k = 0; k <= lpcOrder; k++) {
        let s = 0.0;
        const lim = lpcWinLen - k;
        for (let i = 0; i < lim; i++)
            s += WORK_PRE_WIN[i] * WORK_PRE_WIN[i + k];
        WORK_LPC_R[k] = s;
    }
    WORK_LPC_R[0] *= 1.0002;
    solveLevinsonDurbin(WORK_LPC_R, lpcOrder, WORK_LPC_A);
    for (let i = 0; i < frameLen; i++) {
        const base = lpcOrder + i;
        let acc = frameWithHist[base];
        for (let k = 1; k <= lpcOrder; k++)
            acc += WORK_LPC_A[k] * frameWithHist[base - k];
        WORK_UG_DERIV[i] = acc;
    }
    const marginLo = Math.ceil(0.64 * T0) + 2;
    const marginHi = frameLen - Math.ceil(0.44 * T0) - 2;
    if (marginHi <= marginLo + 4)
        return 0;
    let minVal = 0.0;
    let minIdx = -1;
    let maxVal = 0.0;
    let maxIdx = -1;
    const searchEnd = Math.min(marginHi, marginLo + Math.ceil(1.25 * T0));
    for (let i = marginLo; i < searchEnd; i++) {
        const v = WORK_UG_DERIV[i];
        if (v < minVal) {
            minVal = v;
            minIdx = i;
        }
        if (v > maxVal) {
            maxVal = v;
            maxIdx = i;
        }
    }
    let pol = 1.0;
    let gciIdx = minIdx;
    if (maxIdx >= 0 && maxVal > 1.25 * Math.abs(minVal)) {
        pol = -1.0;
        gciIdx = maxIdx;
    }
    if (gciIdx < marginLo)
        return 0;
    let added = 0;
    while (gciIdx < marginHi) {
        let gciSub = gciIdx;
        if (gciIdx > 1 && gciIdx < frameLen - 2) {
            const y0 = pol * WORK_UG_DERIV[gciIdx - 1];
            const y1 = pol * WORK_UG_DERIV[gciIdx];
            const y2 = pol * WORK_UG_DERIV[gciIdx + 1];
            const denom = 2.0 * (2.0 * y1 - y2 - y0);
            if (Math.abs(denom) > 1e-12) {
                gciSub += clamp((y2 - y0) / denom, -0.5, 0.5);
            }
        }
        const startSample = gciSub - VOICE_PRINT_GCI_PHASE * T0;
        if (startSample >= 1 && startSample + T0 < frameLen - 2) {
            let cycSq = 0.0;
            const stepT0 = T0 / VOICE_PRINT_RESIDUAL_LEN;
            for (let k = 0; k < VOICE_PRINT_RESIDUAL_LEN; k++) {
                const pos = startSample + k * stepT0;
                const idx0 = pos | 0;
                const frac = pos - idx0;
                const v = pol * (WORK_UG_DERIV[idx0] + frac * (WORK_UG_DERIV[idx0 + 1] - WORK_UG_DERIV[idx0]));
                WORK_TMP_CYCLE[k] = v;
                cycSq += v * v;
            }
            const cycRms = Math.sqrt(cycSq / VOICE_PRINT_RESIDUAL_LEN);
            if (cycRms > 1e-7) {
                const invRms = 1.0 / cycRms;
                for (let k = 0; k < VOICE_PRINT_RESIDUAL_LEN; k++) {
                    WORK_ACC_CYCLE[k] += WORK_TMP_CYCLE[k] * invRms;
                }
                added++;
            }
        }
        const nextLo = Math.round(gciIdx + 0.82 * T0);
        const nextHi = Math.min(marginHi, Math.round(gciIdx + 1.18 * T0));
        if (nextLo >= marginHi)
            break;
        let bestNext = -1;
        let bestNextV = 0.0;
        for (let j = nextLo; j <= nextHi; j++) {
            const v = pol * WORK_UG_DERIV[j];
            if (v < bestNextV) {
                bestNextV = v;
                bestNext = j;
            }
        }
        if (bestNext < 0)
            break;
        gciIdx = bestNext;
    }
    return added;
}
function evalHarmonicSumIntoRes64() {
    WORK_RES64.fill(0.0);
    for (let hi = 0; hi < H_COUNT; hi++) {
        const c = WORK_CHARM[hi];
        const s = WORK_SHARM[hi];
        const row = hi * VOICE_PRINT_RESIDUAL_LEN;
        for (let k = 0; k < VOICE_PRINT_RESIDUAL_LEN; k++) {
            WORK_RES64[k] += c * HARM_COS[row + k] + s * HARM_SIN[row + k];
        }
    }
}
function synthesizeHarmonicResidual256(cycleCount) {
    let harmEnergy = 0.0;
    WORK_CHARM.fill(0.0);
    WORK_SHARM.fill(0.0);
    if (cycleCount > 0) {
        const scale = 2.0 / (VOICE_PRINT_RESIDUAL_LEN * cycleCount);
        for (let h = H_MIN; h <= H_MAX; h++) {
            const hi = h - H_MIN;
            const row = hi * VOICE_PRINT_RESIDUAL_LEN;
            let c = 0.0;
            let s = 0.0;
            for (let k = 0; k < VOICE_PRINT_RESIDUAL_LEN; k++) {
                const v = WORK_ACC_CYCLE[k];
                c += v * HARM_COS[row + k];
                s += v * HARM_SIN[row + k];
            }
            const loRamp = h === 3 ? 0.18 : h === 4 ? 0.48 : h === 5 ? 0.8 : 1.0;
            const taper = loRamp * (h <= 18 ? 1.0 : 0.5 * (1.0 + Math.cos((Math.PI * (h - 18)) / 11.0)));
            c *= scale * taper;
            s *= scale * taper;
            WORK_CHARM[hi] = c;
            WORK_SHARM[hi] = s;
            harmEnergy += c * c + s * s;
        }
    }
    if (harmEnergy < 1e-12) {
        for (let h = H_MIN; h <= 18; h++) {
            const hi = h - H_MIN;
            const loRamp = h === 3 ? 0.18 : h === 4 ? 0.48 : h === 5 ? 0.8 : 1.0;
            const amp = -loRamp *
                Math.pow(h, -1.35) *
                (h <= 12 ? 1.0 : 0.5 * (1.0 + Math.cos((Math.PI * (h - 12)) / 7.0)));
            const ang = TWO_PI * h * VOICE_PRINT_GCI_PHASE;
            WORK_CHARM[hi] = amp * Math.cos(ang);
            WORK_SHARM[hi] = amp * Math.sin(ang);
        }
    }
    for (let pass = 0; pass < 2; pass++) {
        evalHarmonicSumIntoRes64();
        let minV = Infinity;
        let minK = 0;
        for (let k = 0; k < VOICE_PRINT_RESIDUAL_LEN; k++) {
            if (WORK_RES64[k] < minV) {
                minV = WORK_RES64[k];
                minK = k;
            }
        }
        const km1 = (minK - 1 + VOICE_PRINT_RESIDUAL_LEN) & 255;
        const kp1 = (minK + 1) & 255;
        const denom = 2.0 * (2.0 * WORK_RES64[minK] - WORK_RES64[kp1] - WORK_RES64[km1]);
        const subK = minK +
            (Math.abs(denom) > 1e-12
                ? clamp((WORK_RES64[kp1] - WORK_RES64[km1]) / denom, -0.5, 0.5)
                : 0.0);
        const deltaU = subK / VOICE_PRINT_RESIDUAL_LEN - VOICE_PRINT_GCI_PHASE;
        if (Math.abs(deltaU) < 1e-5)
            break;
        for (let h = H_MIN; h <= H_MAX; h++) {
            const hi = h - H_MIN;
            const theta = TWO_PI * h * deltaU;
            const cs = Math.cos(theta);
            const sn = Math.sin(theta);
            const c0 = WORK_CHARM[hi];
            const s0 = WORK_SHARM[hi];
            WORK_CHARM[hi] = c0 * cs + s0 * sn;
            WORK_SHARM[hi] = s0 * cs - c0 * sn;
        }
    }
    evalHarmonicSumIntoRes64();
    const out = new Float32Array(VOICE_PRINT_RESIDUAL_LEN);
    let rMean = 0.0;
    for (let k = 0; k < VOICE_PRINT_RESIDUAL_LEN; k++)
        rMean += WORK_RES64[k];
    rMean /= VOICE_PRINT_RESIDUAL_LEN;
    let rSq = 0.0;
    for (let k = 0; k < VOICE_PRINT_RESIDUAL_LEN; k++) {
        const v = WORK_RES64[k] - rMean;
        WORK_RES64[k] = v;
        rSq += v * v;
    }
    const rNorm = rSq > 1e-18 ? 1.0 / Math.sqrt(rSq / VOICE_PRINT_RESIDUAL_LEN) : 1.0;
    for (let k = 0; k < VOICE_PRINT_RESIDUAL_LEN; k++) {
        out[k] = WORK_RES64[k] * rNorm;
    }
    return out;
}
function buildMinimumPhaseCausalFir64(logMagHalf, targetSr) {
    const re = WORK_FFT_RE;
    const im = WORK_FFT_IM;
    for (let k = 0; k <= FFT_HALF; k++) {
        const v = logMagHalf[k];
        re[k] = v;
        im[k] = 0.0;
        if (k > 0 && k < FFT_HALF) {
            re[FFT_N - k] = v;
            im[FFT_N - k] = 0.0;
        }
    }
    fft1024InPlace(re, im, true);
    im.fill(0.0);
    for (let i = 1; i < FFT_HALF; i++)
        re[i] *= 2.0;
    for (let i = FFT_HALF + 1; i < FFT_N; i++)
        re[i] = 0.0;
    fft1024InPlace(re, im, false);
    for (let i = 0; i < FFT_N; i++) {
        const mag = Math.exp(clamp(re[i], -12.0, 12.0));
        const ph = im[i];
        re[i] = mag * Math.cos(ph);
        im[i] = mag * Math.sin(ph);
    }
    fft1024InPlace(re, im, true);
    // Truncate to 64 causal taps; right-half cosine fade ONLY on tail taps 44..63 (never touches h[0])
    const fir64 = new Float64Array(VOICE_PRINT_FIR_TAPS);
    for (let i = 0; i < VOICE_PRINT_FIR_TAPS; i++) {
        const w = i >= 44 ? 0.5 * (1.0 + Math.cos((Math.PI * (i - 44)) / 19.0)) : 1.0;
        fir64[i] = re[i] * w;
    }
    // Normalize average linear magnitude in [150 Hz, 1200 Hz] strictly to 1.000 (0 dB)
    const fHi = Math.min(1200.0, 0.42 * targetSr);
    let loMagSum = 0.0;
    let loCnt = 0;
    for (let f = 150.0; f <= fHi; f += 35.0) {
        const w = (TWO_PI * f) / targetSr;
        let accRe = 0.0;
        let accIm = 0.0;
        for (let k = 0; k < VOICE_PRINT_FIR_TAPS; k++) {
            accRe += fir64[k] * Math.cos(w * k);
            accIm -= fir64[k] * Math.sin(w * k);
        }
        loMagSum += Math.hypot(accRe, accIm);
        loCnt++;
    }
    const loMean = loCnt > 0 && loMagSum > 1e-12 ? loMagSum / loCnt : 1.0;
    const invLo = 1.0 / loMean;
    const out = new Float32Array(VOICE_PRINT_FIR_TAPS);
    for (let k = 0; k < VOICE_PRINT_FIR_TAPS; k++) {
        out[k] = fir64[k] * invLo;
    }
    return out;
}
function computeCepstralCavityFir64(pcm, starts, frameCount, fftWinLen, sr, targetSr, f0MedianHz, airShelfDb) {
    WORK_PSD.fill(0.0);
    for (let i = 0; i < fftWinLen; i++) {
        WORK_HANN_FFT[i] = 0.5 - 0.5 * Math.cos((TWO_PI * i) / Math.max(1, fftWinLen - 1));
    }
    let specAccumFrames = 0;
    for (let fi = 0; fi < frameCount; fi += 2) {
        WORK_FFT_RE.fill(0.0);
        WORK_FFT_IM.fill(0.0);
        const stA = starts[fi];
        for (let i = 0; i < fftWinLen; i++)
            WORK_FFT_RE[i] = pcm[stA + i] * WORK_HANN_FFT[i];
        specAccumFrames++;
        if (fi + 1 < frameCount) {
            const stB = starts[fi + 1];
            for (let i = 0; i < fftWinLen; i++)
                WORK_FFT_IM[i] = pcm[stB + i] * WORK_HANN_FFT[i];
            specAccumFrames++;
        }
        fft1024InPlace(WORK_FFT_RE, WORK_FFT_IM, false);
        WORK_PSD[0] += WORK_FFT_RE[0] * WORK_FFT_RE[0] + WORK_FFT_IM[0] * WORK_FFT_IM[0];
        WORK_PSD[FFT_HALF] +=
            WORK_FFT_RE[FFT_HALF] * WORK_FFT_RE[FFT_HALF] +
                WORK_FFT_IM[FFT_HALF] * WORK_FFT_IM[FFT_HALF];
        for (let k = 1; k < FFT_HALF; k++) {
            const nk = FFT_N - k;
            const m1 = WORK_FFT_RE[k] * WORK_FFT_RE[k] + WORK_FFT_IM[k] * WORK_FFT_IM[k];
            const m2 = WORK_FFT_RE[nk] * WORK_FFT_RE[nk] + WORK_FFT_IM[nk] * WORK_FFT_IM[nk];
            WORK_PSD[k] += 0.5 * (m1 + m2);
        }
    }
    const denom = Math.max(1, specAccumFrames);
    for (let k = 0; k <= FFT_HALF; k++) {
        WORK_LOG_MAG[k] = 0.5 * Math.log(Math.max(1e-18, WORK_PSD[k] / denom));
    }
    const dfSrc = sr / FFT_N;
    const dfTgt = targetSr / FFT_N;
    for (let k = 0; k <= FFT_HALF; k++) {
        const fHz = k * dfTgt;
        const binF = clamp(fHz / dfSrc, 0.0, FFT_HALF);
        const b0 = Math.min(FFT_HALF - 1, binF | 0);
        const frac = binF - b0;
        const val = WORK_LOG_MAG[b0] + frac * (WORK_LOG_MAG[b0 + 1] - WORK_LOG_MAG[b0]);
        WORK_FFT_RE[k] = val;
        WORK_FFT_IM[k] = 0.0;
        if (k > 0 && k < FFT_HALF) {
            WORK_FFT_RE[FFT_N - k] = val;
            WORK_FFT_IM[FFT_N - k] = 0.0;
        }
    }
    fft1024InPlace(WORK_FFT_RE, WORK_FFT_IM, true);
    const qLo = Math.max(4, Math.round(0.00042 * targetSr));
    const pitchCap = Math.floor((0.76 * targetSr) / Math.max(85.0, f0MedianHz));
    const qHi = Math.max(qLo + 4, Math.min(Math.round(0.0019 * targetSr), pitchCap, 48));
    WORK_FFT_IM.fill(0.0);
    for (let nIdx = 0; nIdx < FFT_N; nIdx++) {
        const q = nIdx <= FFT_HALF ? nIdx : FFT_N - nIdx;
        if (q < qLo || q > qHi) {
            WORK_FFT_RE[nIdx] = 0.0;
        }
        else {
            const u = (q - qLo) / Math.max(1, qHi - qLo);
            let w = 1.0;
            if (u < 0.25)
                w = 0.5 - 0.5 * Math.cos((Math.PI * u) / 0.25);
            else if (u > 0.72)
                w = 0.5 + 0.5 * Math.cos((Math.PI * (u - 0.72)) / 0.28);
            WORK_FFT_RE[nIdx] *= w;
        }
    }
    fft1024InPlace(WORK_FFT_RE, WORK_FFT_IM, false);
    const ln10Over20 = Math.LN10 / 20.0;
    const nyqTgt = 0.5 * targetSr;
    for (let k = 0; k <= FFT_HALF; k++) {
        const fHz = k * dfTgt;
        const rawMicroDb = (20.0 / Math.LN10) * WORK_FFT_RE[k];
        const clampedMicroDb = 2.4 * Math.tanh(rawMicroDb / 2.4);
        let microMask = 0.0;
        if (fHz > 1180.0 && fHz < 0.88 * nyqTgt) {
            const up = fHz < 1680.0 ? 0.5 - 0.5 * Math.cos((Math.PI * (fHz - 1180.0)) / 500.0) : 1.0;
            const hiCutStart = Math.min(8600.0, 0.72 * nyqTgt);
            const hiCutEnd = Math.min(10600.0, 0.88 * nyqTgt);
            const dn = fHz > hiCutStart
                ? 0.5 +
                    0.5 *
                        Math.cos(Math.PI *
                            clamp((fHz - hiCutStart) / Math.max(100.0, hiCutEnd - hiCutStart), 0.0, 1.0))
                : 1.0;
            microMask = up * dn;
        }
        let airDb = 0.0;
        if (fHz > 2100.0 && fHz < 0.9 * nyqTgt) {
            const airUp = fHz < 4600.0 ? 0.5 - 0.5 * Math.cos((Math.PI * (fHz - 2100.0)) / 2500.0) : 1.0;
            const airDnStart = Math.min(7800.0, 0.68 * nyqTgt);
            const airDnEnd = Math.min(10800.0, 0.9 * nyqTgt);
            const airDn = fHz > airDnStart
                ? 0.5 +
                    0.5 *
                        Math.cos(Math.PI *
                            clamp((fHz - airDnStart) / Math.max(100.0, airDnEnd - airDnStart), 0.0, 1.0))
                : 1.0;
            airDb = airShelfDb * airUp * airDn;
        }
        WORK_LOG_MAG[k] = (microMask * clampedMicroDb + airDb) * ln10Over20;
    }
    return buildMinimumPhaseCausalFir64(WORK_LOG_MAG, targetSr);
}
/**
 * Extract an acoustic `VoicePrint` directly from a mono speech waveform in `< 12 ms`.
 */
export function extractVoicePrint(pcm, sampleRate, options = {}) {
    const sr = Math.max(8000, Math.round(Number(sampleRate) || VOICE_PRINT_BASE_SR));
    const targetSr = Math.max(8000, Math.round(Number(options.targetSampleRate) || VOICE_PRINT_BASE_SR));
    const f0MinHz = clamp(options.f0MinHz ?? 65.0, 45.0, 240.0);
    const f0MaxHz = clamp(options.f0MaxHz ?? 460.0, f0MinHz + 40.0, 880.0);
    const residualMix = clamp(options.residualMix ?? 0.15, 0.0, 0.45);
    const cavityMix = clamp(options.cavityMix ?? 1.0, 0.0, 1.0);
    const flutterCents = clamp(options.flutterCents ?? 3.8, 0.0, 8.0);
    const airShelfDb = clamp(options.airShelfDb ?? 2.65, 0.0, 4.5);
    const id = options.id ?? 'extracted';
    const useCache = options.useCache !== false;
    const cacheKey = `${sr}|${targetSr}|${id}|${f0MinHz}|${f0MaxHz}|${residualMix}|${cavityMix}|${flutterCents}|${airShelfDb}`;
    if (useCache && pcm && typeof pcm === 'object') {
        const subMap = SLICE_VOICEPRINT_CACHE.get(pcm);
        const hit = subMap?.get(cacheKey);
        if (hit)
            return hit;
    }
    const n = pcm ? pcm.length : 0;
    const lpcOrder = Math.round(clamp(sr / 1000.0, 14, 28));
    if (n < lpcOrder + 128) {
        const fallbackFir = new Float32Array(VOICE_PRINT_FIR_TAPS);
        fallbackFir[0] = 1.0;
        const fallbackRes = synthesizeHarmonicResidual256(0);
        return Object.freeze({
            id,
            sampleRate: targetSr,
            f0MedianHz: 180.0,
            glottalResidual256: fallbackRes,
            cavityFir64: fallbackFir,
            residualMix,
            cavityMix,
            flutterCents,
        });
    }
    const frameLen = Math.min(1792, Math.max(128, Math.round(0.028 * sr)), n - lpcOrder - 2);
    const topCount = selectVoicedCandidateFrames(pcm, n, frameLen, lpcOrder);
    const lagMin = Math.max(4, Math.floor(sr / f0MaxHz));
    const lagMax = Math.min((frameLen >> 1) - 2, Math.ceil(sr / f0MinHz));
    let vfCount = 0;
    for (let i = 0; i < topCount; i++) {
        const st = WORK_TOP_STARTS[i];
        copyFrameWindow(pcm, st, frameLen, WORK_FRAME_PCM);
        const tauSub = estimateSingleFrameF0(WORK_FRAME_PCM, frameLen, sr, lagMin, lagMax);
        if (tauSub > 0.0) {
            const rPeak = WORK_RLOCAL[31];
            WORK_VF_STARTS[vfCount] = st;
            WORK_VF_T0[vfCount] = tauSub;
            WORK_VF_F0[vfCount] = sr / tauSub;
            WORK_VF_SCORE[vfCount] = rPeak * Math.pow(WORK_TOP_RMS[i], 0.3);
            WORK_SORT_BUF[vfCount] = WORK_VF_F0[vfCount];
            vfCount++;
        }
    }
    let f0MedianHz = 180.0;
    if (vfCount > 0) {
        insertionSortFloat64(WORK_SORT_BUF, vfCount);
        const mid = vfCount >> 1;
        const rawMed = vfCount & 1 ? WORK_SORT_BUF[mid] : 0.5 * (WORK_SORT_BUF[mid - 1] + WORK_SORT_BUF[mid]);
        let inCnt = 0;
        for (let i = 0; i < vfCount; i++) {
            const f = WORK_SORT_BUF[i];
            if (f >= rawMed * 0.65 && f <= rawMed * 1.52) {
                WORK_SORT_BUF[inCnt++] = f;
            }
        }
        if (inCnt > 0) {
            const m2 = inCnt >> 1;
            f0MedianHz = inCnt & 1 ? WORK_SORT_BUF[m2] : 0.5 * (WORK_SORT_BUF[m2 - 1] + WORK_SORT_BUF[m2]);
        }
        else {
            f0MedianHz = rawMed;
        }
    }
    // Select up to MAX_MODAL_FRAMES inlier voiced frames sorted by score
    let modalCount = 0;
    for (let i = 0; i < vfCount; i++) {
        const f = WORK_VF_F0[i];
        if (f < f0MedianHz * 0.65 || f > f0MedianHz * 1.52)
            continue;
        const sc = WORK_VF_SCORE[i];
        let pos = modalCount;
        if (modalCount < MAX_MODAL_FRAMES) {
            modalCount++;
        }
        else if (sc <= WORK_SORT_BUF[MAX_MODAL_FRAMES - 1]) {
            continue;
        }
        else {
            pos = MAX_MODAL_FRAMES - 1;
        }
        while (pos > 0 && sc > WORK_SORT_BUF[pos - 1]) {
            WORK_SORT_BUF[pos] = WORK_SORT_BUF[pos - 1];
            WORK_MODAL_STARTS[pos] = WORK_MODAL_STARTS[pos - 1];
            WORK_MODAL_T0[pos] = WORK_MODAL_T0[pos - 1];
            pos--;
        }
        WORK_SORT_BUF[pos] = sc;
        WORK_MODAL_STARTS[pos] = WORK_VF_STARTS[i];
        WORK_MODAL_T0[pos] = WORK_VF_T0[i];
    }
    const lpcWinLen = Math.min(frameLen, Math.max(256, Math.round(0.022 * sr)));
    for (let i = 0; i < lpcWinLen; i++) {
        WORK_HANN_LPC[i] = 0.5 - 0.5 * Math.cos((TWO_PI * i) / Math.max(1, lpcWinLen - 1));
    }
    WORK_ACC_CYCLE.fill(0.0);
    let cycleCount = 0;
    for (let fi = 0; fi < modalCount; fi++) {
        const st = WORK_MODAL_STARTS[fi];
        copyFrameWindow(pcm, st - lpcOrder, frameLen + lpcOrder, WORK_FRAME_PCM);
        cycleCount += inverseFilterFrameCycles(WORK_FRAME_PCM, lpcOrder, frameLen, lpcWinLen, WORK_MODAL_T0[fi]);
    }
    const glottalResidual256 = synthesizeHarmonicResidual256(cycleCount);
    const specStarts = modalCount > 0 ? WORK_MODAL_STARTS : WORK_TOP_STARTS;
    const specCount = modalCount > 0 ? modalCount : Math.max(1, Math.min(8, topCount));
    const cavityFir64 = computeCepstralCavityFir64(pcm, specStarts, specCount, Math.min(FFT_N, frameLen), sr, targetSr, f0MedianHz, airShelfDb);
    const result = Object.freeze({
        id,
        sampleRate: targetSr,
        f0MedianHz: Number(f0MedianHz.toFixed(2)),
        glottalResidual256,
        cavityFir64,
        residualMix,
        cavityMix,
        flutterCents,
    });
    if (useCache && pcm && typeof pcm === 'object') {
        let subMap = SLICE_VOICEPRINT_CACHE.get(pcm);
        if (!subMap) {
            subMap = new Map();
            SLICE_VOICEPRINT_CACHE.set(pcm, subMap);
        }
        subMap.set(cacheKey, result);
    }
    return result;
}
/**
 * Resample a causal minimum-phase `cavityFir64` from `firSr` to `targetSr`, preserving
 * physical frequency peaks/valleys in Hz, zero-latency minimum-phase `h[0]`, and `1.000`
 * unity linear gain across `150 - 1200 Hz`. Memoized per `(fir, targetSr)`.
 */
export function adaptCavityFirToSampleRate(fir, firSr, targetSr) {
    const srcSr = Math.max(8000, Math.round(Number(firSr) || VOICE_PRINT_BASE_SR));
    const dstSr = Math.max(8000, Math.round(Number(targetSr) || VOICE_PRINT_BASE_SR));
    if (srcSr === dstSr && fir.length === VOICE_PRINT_FIR_TAPS) {
        return fir;
    }
    let bySr = ADAPTED_FIR_CACHE.get(fir);
    const cached = bySr?.get(dstSr);
    if (cached)
        return cached;
    WORK_FFT_RE.fill(0.0);
    WORK_FFT_IM.fill(0.0);
    const copyLen = Math.min(FFT_N, fir.length);
    for (let i = 0; i < copyLen; i++)
        WORK_FFT_RE[i] = fir[i];
    fft1024InPlace(WORK_FFT_RE, WORK_FFT_IM, false);
    const srcLogMag = new Float64Array(FFT_HALF + 1);
    for (let k = 0; k <= FFT_HALF; k++) {
        const mag = Math.hypot(WORK_FFT_RE[k], WORK_FFT_IM[k]);
        srcLogMag[k] = Math.log(Math.max(1e-9, mag));
    }
    const dfSrc = srcSr / FFT_N;
    const dfDst = dstSr / FFT_N;
    const srcNyq = 0.5 * srcSr;
    const dstNyq = 0.5 * dstSr;
    for (let k = 0; k <= FFT_HALF; k++) {
        const fHz = k * dfDst;
        let lnVal = 0.0;
        if (fHz < srcNyq) {
            const binF = clamp(fHz / dfSrc, 0.0, FFT_HALF);
            const b0 = Math.min(FFT_HALF - 1, binF | 0);
            const frac = binF - b0;
            lnVal = srcLogMag[b0] + frac * (srcLogMag[b0 + 1] - srcLogMag[b0]);
            if (fHz > 0.88 * srcNyq) {
                const u = clamp((fHz - 0.88 * srcNyq) / (0.12 * srcNyq), 0.0, 1.0);
                lnVal *= 0.5 + 0.5 * Math.cos(Math.PI * u);
            }
        }
        if (fHz > 0.84 * dstNyq) {
            const u = clamp((fHz - 0.84 * dstNyq) / (0.14 * dstNyq), 0.0, 1.0);
            lnVal *= 0.5 + 0.5 * Math.cos(Math.PI * u);
        }
        WORK_LOG_MAG[k] = lnVal;
    }
    const adapted = buildMinimumPhaseCausalFir64(WORK_LOG_MAG, dstSr);
    if (!bySr) {
        bySr = new Map();
        ADAPTED_FIR_CACHE.set(fir, bySr);
    }
    bySr.set(dstSr, adapted);
    return adapted;
}
// ---------------------------------------------------------------------------
// 6 Frozen Built-in `STUDIO_VOICE_PRINTS` (Inverted from 24 kHz Human Reference Slices)
// ---------------------------------------------------------------------------
export const STUDIO_VOICE_PRINTS = Object.freeze({
    female: Object.freeze({
        id: 'female',
        sampleRate: 24000,
        f0MedianHz: 200,
        glottalResidual256: new Float32Array([
            0.1049, 0.12327, 0.13902, 0.15042, 0.15571, 0.15339, 0.14245, 0.12269,
            0.09492, 0.0611, 0.02419, -0.01214, -0.04404, -0.06809, -0.08199, -0.08504,
            -0.07833, -0.06459, -0.04772, -0.0319, -0.02075, -0.01645, -0.01925, -0.02735,
            -0.03731, -0.04493, -0.0462, -0.03846, -0.02108, 0.00421, 0.03362, 0.06208,
            0.08445, 0.09663, 0.09665, 0.08508, 0.06491, 0.0409, 0.01841, 0.00213,
            -0.00494, -0.00211, 0.00894, 0.02481, 0.04134, 0.05479, 0.06283, 0.06509,
            0.06317, 0.06006, 0.05916, 0.06321, 0.07334, 0.08865, 0.10626, 0.12197,
            0.1313, 0.13058, 0.11798, 0.09395, 0.06122, 0.02421, -0.01198, -0.0427,
            -0.06476, -0.07699, -0.08046, -0.07801, -0.07349, -0.07083, -0.07316, -0.08213,
            -0.0977, -0.11831, -0.14133, -0.16372, -0.1827, -0.1962, -0.20319, -0.20368,
            -0.19851, -0.18913, -0.17722, -0.16449, -0.15251, -0.14261, -0.13585, -0.13305,
            -0.13464, -0.14069, -0.15074, -0.1638, -0.17841, -0.19273, -0.20483, -0.21301,
            -0.21609, -0.21363, -0.20603, -0.19442, -0.18037, -0.16551, -0.1511, -0.13764,
            -0.12467, -0.11072, -0.09358, -0.07063, -0.03935, 0.00215, 0.05476, 0.11811,
            0.19056, 0.26932, 0.35081, 0.43111, 0.50639, 0.57336, 0.62967, 0.67419,
            0.70719, 0.73035, 0.74668, 0.76005, 0.77465, 0.79408, 0.82048, 0.85359,
            0.89028, 0.92448, 0.94795, 0.95177, 0.92823, 0.87303, 0.78695, 0.67656,
            0.55358, 0.43268, 0.328, 0.2491, 0.19707, 0.16209, 0.12308, 0.05006,
            -0.09091, -0.33095, -0.69086, -1.17446, -1.7643, -2.42083, -3.0856, -3.6882,
            -4.15608, -4.42545, -4.4516, -4.2165, -3.73248, -3.04108, -2.2072, -1.30945,
            -0.42852, 0.3646, 1.01837, 1.50664, 1.83, 2.01227, 2.09313, 2.11837,
            2.13003, 2.15822, 2.2164, 2.30074, 2.39349, 2.46913, 2.50174, 2.47156,
            2.36926, 2.19704, 1.96653, 1.69448, 1.39769, 1.08873, 0.77387, 0.45363,
            0.12585, -0.21, -0.54863, -0.87637, -1.17147, -1.40718, -1.5573, -1.60259,
            -1.53638, -1.36788, -1.12199, -0.83563, -0.55127, -0.30899, -0.1392, -0.05728,
            -0.06163, -0.13519, -0.25005, -0.37395, -0.47701, -0.53738, -0.54448, -0.49963,
            -0.41405, -0.30501, -0.19141, -0.08957, -0.0104, 0.0418, 0.0688, 0.07672,
            0.07355, 0.06686, 0.0621, 0.06188, 0.06617, 0.07325, 0.08093, 0.08765,
            0.09311, 0.09831, 0.10501, 0.11483, 0.12843, 0.14487, 0.16151, 0.17446,
            0.17945, 0.17288, 0.15279, 0.11948, 0.0756, 0.02569, -0.02465, -0.06987,
            -0.10541, -0.12848, -0.13831, -0.13605, -0.12423, -0.10604, -0.08467, -0.06267,
            -0.04167, -0.02233, -0.00447, 0.01257, 0.02961, 0.04733, 0.06599, 0.08542,
        ]),
        cavityFir64: new Float32Array([
            1.17366, -0.05879, -0.20665, 0.06459, 0.01296, 0.02196, 0.01685, -0.0256,
            0.00296, -0.00305, -0.00131, 0.00181, -0.00471, -0.01421, -0.00024, 0.008,
            0.00856, 0.00995, 0.0077, 0.01335, -0.0062, -0.03249, -0.00563, 0.02382,
            0.00129, -0.00774, -0.02042, -0.02502, 0.02147, 0.03151, 0.00751, 0.00614,
            0.0019, -0.01252, -0.01632, -0.00913, 0.00473, 0.00736, -0.00077, -0.00313,
            -0.00388, 0.00002, 0.00425, 0.0023, 0.00202, 0.00461, 0.00305, 0.00136,
            0.0005, -0.00261, -0.00312, -0.002, -0.00114, -0.00055, -0.0003, -0.00042,
            -0.00014, 0.00002, 0.0001, 0.00024, 0.00017, 0.0001, 0.00002, 0,
        ]),
        residualMix: 0.15,
        cavityMix: 1.0,
        flutterCents: 3.8,
    }),
    female_warm: Object.freeze({
        id: 'female_warm',
        sampleRate: 24000,
        f0MedianHz: 206.9,
        glottalResidual256: new Float32Array([
            -1.07023, -0.85909, -0.70883, -0.62591, -0.60497, -0.63138, -0.68498, -0.74417,
            -0.78956, -0.80661, -0.78692, -0.72843, -0.63458, -0.51291, -0.37342, -0.22706,
            -0.08431, 0.04582, 0.15657, 0.24392, 0.30672, 0.34664, 0.36777, 0.37593,
            0.37784, 0.38018, 0.38866, 0.40724, 0.4377, 0.47939, 0.52941, 0.58301,
            0.63424, 0.67675, 0.70465, 0.71339, 0.70051, 0.66624, 0.61363, 0.54834,
            0.47789, 0.41048, 0.35353, 0.31222, 0.28835, 0.27982, 0.28092, 0.28338,
            0.27812, 0.2572, 0.21557, 0.15224, 0.07045, -0.02305, -0.11959, -0.21044,
            -0.2887, -0.35053, -0.3955, -0.42609, -0.44635, -0.46033, -0.47055, -0.47715,
            -0.47774, -0.46815, -0.44377, -0.40112, -0.3392, -0.26019, -0.16945, -0.07467,
            0.01549, 0.09303, 0.15194, 0.1891, 0.20447, 0.20058, 0.18149, 0.15165,
            0.11471, 0.07291, 0.02692, -0.02374, -0.0798, -0.14134, -0.20683, -0.27285,
            -0.33421, -0.38476, -0.41867, -0.43177, -0.42269, -0.39338, -0.34889, -0.29624,
            -0.24286, -0.19466, -0.15461, -0.12197, -0.09259, -0.06027, -0.01868, 0.03641,
            0.10555, 0.18492, 0.267, 0.34229, 0.4018, 0.43938, 0.4534, 0.44708,
            0.42744, 0.40306, 0.38138, 0.36633, 0.35707, 0.34831, 0.33214, 0.30092,
            0.25033, 0.18173, 0.10292, 0.02693, -0.03085, -0.05671, -0.04274, 0.01017,
            0.09129, 0.18148, 0.25695, 0.29475, 0.27867, 0.20434, 0.08204, -0.06357,
            -0.19719, -0.27965, -0.27666, -0.16764, 0.04715, 0.3431, 0.67265, 0.97184,
            1.17125, 1.20956, 1.04686, 0.67494, 0.12202, -0.54971, -1.25347, -1.8929,
            -2.37946, -2.64877, -2.67224, -2.46141, -2.06425, -1.55407, -1.01404, -0.52053,
            -0.12934, 0.13242, 0.26745, 0.30262, 0.27871, 0.23851, 0.2163, 0.23133,
            0.28635, 0.37087, 0.46761, 0.55981, 0.63717, 0.6987, 0.75203, 0.80968,
            0.88377, 0.98104, 1.09957, 1.22843, 1.34999, 1.44434, 1.49434, 1.48984,
            1.42999, 1.32297, 1.18351, 1.02877, 0.87392, 0.72855, 0.5948, 0.46756,
            0.33669, 0.19049, 0.01963, -0.17966, -0.40373, -0.64159, -0.87691, -1.09137,
            -1.26885, -1.39928, -1.48126, -1.52286, -1.54016, -1.55371, -1.58369, -1.6446,
            -1.74095, -1.86481, -1.99612, -2.10583, -2.16145, -2.13373, -2.00314, -1.76458,
            -1.42911, -1.02224, -0.57911, -0.13749, 0.26951, 0.61963, 0.90485, 1.13133,
            1.31601, 1.48078, 1.64586, 1.82389, 2.01653, 2.214, 2.39778, 2.54553,
            2.63671, 2.65755, 2.60387, 2.48116, 2.30214, 2.08246, 1.83602, 1.57132,
            1.28985, 0.98709, 0.65574, 0.2903, -0.10838, -0.52999, -0.954, -1.35176,
            -1.691, -1.94179, -2.08249, -2.10439, -2.01387, -1.83164, -1.5892, -1.32341,
        ]),
        cavityFir64: new Float32Array([
            1.1429, -0.0477, -0.16527, 0.05014, 0.00827, 0.01982, 0.01406, -0.0184,
            0.0039, -0.00141, 0.00245, -0.00584, -0.02388, -0.01466, 0.01767, 0.005,
            0.00522, 0.04951, 0.02379, -0.03532, -0.02908, -0.00373, 0.01115, 0.01419,
            -0.02889, -0.04729, -0.01478, 0.02028, 0.04619, 0.03424, -0.00586, -0.00838,
            0.02016, 0.00655, -0.02297, -0.02014, -0.01032, -0.00168, 0.00559, -0.00133,
            -0.01007, -0.00522, 0.00442, 0.00658, 0.00621, 0.01086, 0.00836, 0.00059,
            -0.00206, -0.0012, -0.00011, -0.00209, -0.00361, -0.00328, -0.00163, 0.00005,
            0.00039, -0.00004, 0, 0.00034, 0.00033, 0.00015, 0, -0.00001,
        ]),
        residualMix: 0.135,
        cavityMix: 1.0,
        flutterCents: 3.6,
    }),
    female_bright: Object.freeze({
        id: 'female_bright',
        sampleRate: 24000,
        f0MedianHz: 192,
        glottalResidual256: new Float32Array([
            0.97581, 0.99345, 0.99368, 0.97793, 0.94938, 0.91189, 0.86867, 0.82077,
            0.7661, 0.69903, 0.6112, 0.49313, 0.33674, 0.13793, -0.10125, -0.37153,
            -0.65686, -0.93637, -1.18763, -1.39037, -1.53003, -1.60008, -1.6028, -1.5481,
            -1.45087, -1.32749, -1.19228, -1.05487, -0.91908, -0.78346, -0.6432, -0.493,
            -0.32984, -0.15497, 0.02528, 0.20035, 0.35744, 0.48423, 0.57168, 0.61606,
            0.61982, 0.59116, 0.54233, 0.48718, 0.43849, 0.40568, 0.39336, 0.40091,
            0.42315, 0.45179, 0.47734, 0.49097, 0.48605, 0.459, 0.40953, 0.34021,
            0.25563, 0.1615, 0.0638, -0.03173, -0.11976, -0.19531, -0.25354, -0.28971,
            -0.29933, -0.27874, -0.22582, -0.14096, -0.02767, 0.10716, 0.25359, 0.39969,
            0.53298, 0.64214, 0.71845, 0.75676, 0.75574, 0.71735, 0.64588, 0.54671,
            0.42534, 0.28689, 0.13616, -0.02175, -0.18078, -0.33346, -0.47105, -0.58452,
            -0.66611, -0.71122, -0.7199, -0.6976, -0.65453, -0.60385, -0.55892, -0.5303,
            -0.52338, -0.53733, -0.56567, -0.59853, -0.62573, -0.64001, -0.63924, -0.62691,
            -0.61078, -0.59977, -0.60034, -0.61321, -0.63171, -0.64229, -0.62737, -0.56963,
            -0.45687, -0.28585, -0.06422, 0.19014, 0.45221, 0.69441, 0.89178, 1.02622,
            1.08929, 1.08283, 1.01784, 0.91215, 0.78743, 0.66631, 0.56978, 0.51487,
            0.51264, 0.56647, 0.67078, 0.81096, 0.96488, 1.10653, 1.21143, 1.26282,
            1.25701, 1.20595, 1.13541, 1.07828, 1.06394, 1.10631, 1.19391, 1.28567,
            1.31506, 1.20279, 0.87634, 0.29165, -0.54856, -1.58545, -2.7073, -3.7661,
            -4.60468, -5.08827, -5.13343, -4.7269, -3.92968, -2.86506, -1.69336, -0.57938,
            0.33963, 0.97799, 1.31272, 1.37977, 1.25778, 1.04431, 0.83105, 0.68426,
            0.63443, 0.67656, 0.77924, 0.89889, 0.99442, 1.03832, 1.02167, 0.95288,
            0.85162, 0.74064, 0.63848, 0.55498, 0.49063, 0.4392, 0.392, 0.34223,
            0.28765, 0.23096, 0.17807, 0.13517, 0.10587, 0.0895, 0.08121, 0.07364,
            0.05963, 0.03491, -0.00017, -0.04041, -0.07706, -0.10028, -0.10195, -0.07798,
            -0.02955, 0.03694, 0.11123, 0.18129, 0.2357, 0.2656, 0.26605, 0.23644,
            0.1801, 0.10337, 0.01434, -0.07844, -0.16714, -0.24555, -0.30958, -0.35753,
            -0.38995, -0.40918, -0.41877, -0.42257, -0.42404, -0.42553, -0.42801, -0.43106,
            -0.43334, -0.43319, -0.42938, -0.42163, -0.41088, -0.39908, -0.38861, -0.38154,
            -0.37878, -0.37959, -0.38141, -0.38019, -0.3712, -0.34993, -0.3131, -0.2594,
            -0.18976, -0.10715, -0.01602, 0.07868, 0.17235, 0.26164, 0.34483, 0.42191,
            0.49422, 0.56376, 0.63235, 0.70089, 0.76882, 0.83397, 0.89287, 0.94142,
        ]),
        cavityFir64: new Float32Array([
            1.20948, -0.07198, -0.2513, 0.08045, 0.01895, 0.02392, 0.02083, -0.03216,
            0.00416, -0.0009, -0.00269, 0.00982, 0.00074, -0.03208, -0.01504, 0.01408,
            0.02328, 0.01213, 0.00241, 0.03259, 0.00544, -0.06039, -0.03135, 0.02915,
            0.0161, -0.00437, -0.00696, -0.0075, 0.00098, 0.00866, 0.01431, 0.00762,
            -0.00459, -0.01461, -0.0123, 0.00256, 0.01336, 0.00523, -0.00823, -0.00247,
            0.00077, -0.00323, 0.00173, 0.00422, 0.00112, 0.00222, 0.00181, 0.00064,
            0.0004, -0.00179, -0.00234, -0.00222, -0.0015, -0.00047, 0.00027, 0.00042,
            0.00021, -0.00021, -0.00009, 0.00021, 0.00011, 0.00007, 0.00002, 0,
        ]),
        residualMix: 0.165,
        cavityMix: 1.0,
        flutterCents: 4,
    }),
    male: Object.freeze({
        id: 'male',
        sampleRate: 24000,
        f0MedianHz: 105.26,
        glottalResidual256: new Float32Array([
            0.02427, 0.03049, 0.03311, 0.03175, 0.02724, 0.02139, 0.01643, 0.01437,
            0.01642, 0.02263, 0.03192, 0.04231, 0.05154, 0.05763, 0.05944, 0.05695,
            0.05125, 0.0442, 0.03792, 0.03419, 0.03393, 0.03702, 0.04228, 0.04788,
            0.05183, 0.05259, 0.04946, 0.04284, 0.03411, 0.0252, 0.01812, 0.01431,
            0.01427, 0.01734, 0.02189, 0.02569, 0.02652, 0.02272, 0.01362, -0.00025,
            -0.01734, -0.03548, -0.05241, -0.06634, -0.07639, -0.08272, -0.08637, -0.0889,
            -0.09185, -0.0962, -0.10208, -0.1086, -0.11407, -0.11644, -0.11387, -0.10523,
            -0.0905, -0.07081, -0.04826, -0.02545, -0.00483, 0.01184, 0.02393, 0.03206,
            0.0379, 0.04372, 0.05177, 0.06363, 0.07982, 0.09957, 0.121, 0.14159,
            0.15873, 0.17041, 0.17564, 0.1747, 0.16893, 0.16041, 0.15124, 0.14297,
            0.13612, 0.12994, 0.12261, 0.11167, 0.09469, 0.06995, 0.037, -0.00314,
            -0.04814, -0.09488, -0.14018, -0.18157, -0.21786, -0.24937, -0.27775, -0.30537,
            -0.33448, -0.3664, -0.40091, -0.43606, -0.4685, -0.49414, -0.50914, -0.51079,
            -0.49821, -0.47251, -0.43653, -0.39414, -0.34935, -0.3054, -0.26413, -0.22568,
            -0.18853, -0.14991, -0.10637, -0.05442, 0.00886, 0.08526, 0.17502, 0.27659,
            0.38659, 0.5001, 0.61143, 0.71512, 0.80729, 0.88682, 0.95603, 1.02038,
            1.0872, 1.16325, 1.252, 1.3511, 1.45125, 1.53696, 1.58953, 1.59168,
            1.53261, 1.41206, 1.24156, 1.0421, 0.83822, 0.64973, 0.4833, 0.32678,
            0.14842, -0.09753, -0.45946, -0.97349, -1.64856, -2.45595, -3.32653, -4.15782,
            -4.8301, -5.22887, -5.26849, -4.91175, -4.18028, -3.15317, -1.9536, -0.72636,
            0.38875, 1.28173, 1.88991, 2.20472, 2.26673, 2.15087, 1.94601, 1.73391,
            1.57248, 1.48688, 1.46957, 1.48836, 1.49961, 1.46263, 1.35169, 1.16273,
            0.91378, 0.63952, 0.38198, 0.18007, 0.06059, 0.03279, 0.0875, 0.20045,
            0.3387, 0.46835, 0.5615, 0.60112, 0.58284, 0.51373, 0.4087, 0.28577,
            0.16143, 0.04714, -0.05211, -0.13741, -0.21378, -0.28727, -0.36217, -0.43906,
            -0.51423, -0.58059, -0.62968, -0.65411, -0.64985, -0.61753, -0.56256, -0.49402,
            -0.42255, -0.35801, -0.30734, -0.27326, -0.25411, -0.24471, -0.2381, -0.22752,
            -0.20817, -0.17828, -0.13936, -0.09547, -0.05195, -0.01387, 0.0153, 0.03449,
            0.04514, 0.05056, 0.05489, 0.06182, 0.07351, 0.09003, 0.1093, 0.12768,
            0.14098, 0.14562, 0.13958, 0.12302, 0.09828, 0.06944, 0.04132, 0.01842,
            0.0039, -0.00106, 0.0026, 0.01214, 0.02382, 0.03387, 0.03941, 0.03909,
            0.03332, 0.02398, 0.01385, 0.00573, 0.00173, 0.00269, 0.00804, 0.01603,
        ]),
        cavityFir64: new Float32Array([
            1.17369, -0.06116, -0.20748, 0.06806, 0.01633, 0.02381, 0.01628, -0.0292,
            -0.00389, -0.01069, -0.01407, -0.01048, 0.01998, 0.05656, 0.05094, -0.02979,
            -0.0814, -0.04711, -0.00439, 0.03907, 0.04093, -0.00531, 0.02939, 0.04575,
            -0.05691, -0.03672, 0.03028, -0.01309, -0.01406, -0.01045, -0.02101, 0.00958,
            0.02292, 0.03377, 0.01966, -0.01276, 0.00201, -0.00463, -0.03287, -0.02221,
            0.00278, 0.01586, 0.00633, -0.00492, 0.00015, 0.01018, 0.00789, -0.00018,
            0.00049, -0.00031, -0.0023, -0.00146, -0.00176, -0.00152, -0.00007, 0.00008,
            -0.00012, -0.00061, -0.0004, 0.00035, 0.00013, -0.00003, 0.00003, 0.00002,
        ]),
        residualMix: 0.15,
        cavityMix: 1.0,
        flutterCents: 3.8,
    }),
    male_bright: Object.freeze({
        id: 'male_bright',
        sampleRate: 24000,
        f0MedianHz: 98.16,
        glottalResidual256: new Float32Array([
            -0.04792, -0.00906, 0.03082, 0.06705, 0.09556, 0.11348, 0.11956, 0.11439,
            0.10029, 0.08088, 0.06044, 0.04317, 0.03235, 0.02976, 0.03541, 0.04757,
            0.0633, 0.07917, 0.09205, 0.09987, 0.10193, 0.0989, 0.09236, 0.08416,
            0.07567, 0.0673, 0.05838, 0.04748, 0.03303, 0.01416, -0.00863, -0.03322,
            -0.05612, -0.07315, -0.08057, -0.07618, -0.06007, -0.03491, -0.00548, 0.0224,
            0.04322, 0.05321, 0.05124, 0.03917, 0.02136, 0.00349, -0.00893, -0.01206,
            -0.00478, 0.01096, 0.03062, 0.04817, 0.05771, 0.05494, 0.03837, 0.00971,
            -0.02638, -0.06336, -0.09426, -0.11328, -0.11702, -0.10524, -0.08077, -0.04884,
            -0.01586, 0.01206, 0.03043, 0.03727, 0.03345, 0.02233, 0.00882, -0.0018,
            -0.00528, 0.00066, 0.01572, 0.03711, 0.06019, 0.07961, 0.09057, 0.08993,
            0.07704, 0.05381, 0.02427, -0.00649, -0.03357, -0.05361, -0.06565, -0.07154,
            -0.07548, -0.08306, -0.09978, -0.1295, -0.17317, -0.22821, -0.28871, -0.34651,
            -0.39289, -0.42065, -0.42598, -0.40966, -0.3773, -0.33837, -0.30422, -0.28542,
            -0.28902, -0.31655, -0.36304, -0.41766, -0.46575, -0.49184, -0.48305, -0.43185,
            -0.33763, -0.20661, -0.05012, 0.11809, 0.28501, 0.44078, 0.58004, 0.70169,
            0.80752, 0.90024, 0.98169, 1.05206, 1.11018, 1.15475, 1.18597, 1.20649,
            1.22119, 1.23559, 1.25325, 1.27321, 1.28861, 1.28746, 1.25581, 1.18252,
            1.06436, 0.90924, 0.73613, 0.57079, 0.43788, 0.35155, 0.30727, 0.27802,
            0.21694, 0.06674, -0.22562, -0.69265, -1.33279, -2.10382, -2.92576, -3.69351,
            -4.29674, -4.6424, -4.67447, -4.3859, -3.81995, -3.06053, -2.21416, -1.38819,
            -0.67061, -0.11593, 0.25997, 0.47596, 0.57482, 0.60914, 0.628, 0.66757,
            0.74727, 0.87117, 1.0329, 1.22168, 1.42697, 1.64066, 1.85641, 2.06726,
            2.26306, 2.42912, 2.54714, 2.59815, 2.56674, 2.44503, 2.23513, 1.94924,
            1.60736, 1.23338, 0.8507, 0.47877, 0.13128, -0.18369, -0.46199, -0.7012,
            -0.89865, -1.0507, -1.15327, -1.20351, -1.20169, -1.15277, -1.06669, -0.95743,
            -0.84079, -0.73172, -0.64175, -0.57736, -0.53954, -0.52458, -0.52568, -0.53493,
            -0.54495, -0.54993, -0.5459, -0.53034, -0.50167, -0.45867, -0.40039, -0.32643,
            -0.23761, -0.13652, -0.02791, 0.08151, 0.18384, 0.27124, 0.33727, 0.37814,
            0.39335, 0.38565, 0.36037, 0.32413, 0.28347, 0.24359, 0.20757, 0.17618,
            0.14841, 0.12224, 0.09576, 0.06796, 0.03925, 0.01137, -0.01307, -0.03145,
            -0.04196, -0.04429, -0.03983, -0.0315, -0.02308, -0.01833, -0.02012, -0.02968,
            -0.04631, -0.06749, -0.08939, -0.10759, -0.11802, -0.11769, -0.10525, -0.08122,
        ]),
        cavityFir64: new Float32Array([
            1.19237, -0.06751, -0.23835, 0.07726, 0.01852, 0.02383, 0.01935, -0.0309,
            0.00017, -0.00405, -0.0096, -0.00658, 0.01606, 0.02454, -0.00002, -0.04153,
            -0.01666, 0.02189, -0.01385, -0.00362, 0.05072, 0.00356, -0.04269, 0.01664,
            0.02817, 0.01899, 0.0166, -0.03067, -0.03566, -0.02295, -0.01194, 0.00578,
            0.00089, 0.0161, 0.02152, 0.00152, -0.00108, -0.00988, -0.00203, 0.0144,
            0.00459, -0.00098, -0.00425, -0.00281, 0.00256, 0.0002, -0.00126, -0.00228,
            -0.00323, -0.00241, -0.00095, -0.00039, -0.0003, -0.00019, -0.00002, 0,
            0.00051, 0.00053, 0.00043, 0.0004, 0.00003, -0.00005, -0.00002, 0,
        ]),
        residualMix: 0.165,
        cavityMix: 1.0,
        flutterCents: 3.9,
    }),
    male_deep: Object.freeze({
        id: 'male_deep',
        sampleRate: 24000,
        f0MedianHz: 105.73,
        glottalResidual256: new Float32Array([
            0.0002, 0.00002, 0.00195, 0.00565, 0.01075, 0.0169, 0.02375, 0.03096,
            0.03805, 0.0444, 0.04917, 0.05143, 0.05027, 0.04505, 0.03563, 0.02249,
            0.00679, -0.00979, -0.02533, -0.03805, -0.0467, -0.05077, -0.05063, -0.04733,
            -0.04231, -0.03694, -0.03217, -0.02826, -0.02473, -0.02063, -0.0149, -0.0068,
            0.0037, 0.01577, 0.02779, 0.03769, 0.0435, 0.04383, 0.03835, 0.02791,
            0.01444, 0.00056, -0.01097, -0.0179, -0.01894, -0.014, -0.00419, 0.0085,
            0.02168, 0.03308, 0.041, 0.04459, 0.0439, 0.03976, 0.03347, 0.02648,
            0.02016, 0.01558, 0.01348, 0.0143, 0.01823, 0.02522, 0.03497, 0.04681,
            0.05964, 0.07186, 0.08144, 0.08624, 0.08438, 0.07471, 0.05721, 0.03327,
            0.00553, -0.02245, -0.04692, -0.06471, -0.07403, -0.07497, -0.06951, -0.06124,
            -0.05455, -0.05364, -0.06156, -0.07945, -0.10629, -0.1391, -0.17355, -0.20494,
            -0.2292, -0.24364, -0.24746, -0.24173, -0.22906, -0.21287, -0.19672, -0.18364,
            -0.17569, -0.1738, -0.17778, -0.18659, -0.19847, -0.21121, -0.22222, -0.22868,
            -0.22771, -0.21669, -0.19373, -0.15819, -0.11117, -0.05571, 0.00351, 0.06082,
            0.11083, 0.14974, 0.1765, 0.19341, 0.20582, 0.22095, 0.24607, 0.28643,
            0.34367, 0.41522, 0.49496, 0.57504, 0.64847, 0.71139, 0.76451, 0.81277,
            0.86334, 0.92235, 0.99146, 1.06544, 1.13199, 1.17422, 1.17538, 1.12471,
            1.02239, 0.88175, 0.72736, 0.58889, 0.49174, 0.44701, 0.44381, 0.44663,
            0.39973, 0.23829, -0.09558, -0.63562, -1.37745, -2.27191, -3.228, -4.12592,
            -4.8376, -5.25064, -5.29022, -4.93403, -4.21692, -3.22422, -2.0755, -0.9024,
            0.17424, 1.06337, 1.71502, 2.12243, 2.31556, 2.34856, 2.28455, 2.18163,
            2.08256, 2.00993, 1.9667, 1.94085, 1.9123, 1.86005, 1.7679, 1.62781,
            1.4408, 1.21585, 0.96739, 0.71242, 0.46776, 0.24784, 0.06324, -0.08014,
            -0.18123, -0.24345, -0.27389, -0.2821, -0.27857, -0.27318, -0.27377, -0.28505,
            -0.30818, -0.34092, -0.37837, -0.41421, -0.44196, -0.4562, -0.45352, -0.43299,
            -0.39623, -0.34712, -0.29127, -0.23524, -0.18576, -0.14887, -0.12909, -0.12869,
            -0.14727, -0.18154, -0.22569, -0.27214, -0.31267, -0.3398, -0.34816, -0.33544,
            -0.30285, -0.25485, -0.19822, -0.14063, -0.08908, -0.04853, -0.02097, -0.0053,
            0.00221, 0.00678, 0.01372, 0.02714, 0.04893, 0.07838, 0.11244, 0.14649,
            0.17546, 0.19496, 0.20223, 0.19664, 0.1797, 0.15462, 0.12559, 0.09684,
            0.07196, 0.05327, 0.04165, 0.03658, 0.03652, 0.03935, 0.04291, 0.04534,
            0.04543, 0.04269, 0.03734, 0.03009, 0.02197, 0.0141, 0.00744, 0.00269,
        ]),
        cavityFir64: new Float32Array([
            1.14301, -0.05068, -0.17337, 0.0555, 0.0113, 0.02044, 0.01303, -0.02455,
            -0.00309, -0.00953, -0.01174, -0.00756, 0.02021, 0.05974, 0.05108, -0.04166,
            -0.08602, -0.03966, -0.0062, 0.02706, 0.0432, 0.00995, 0.02359, 0.03692,
            -0.04128, -0.03712, 0.02195, 0.00227, -0.00852, -0.02187, -0.02508, 0.01514,
            0.02437, 0.02398, 0.01224, -0.01506, -0.00043, -0.00065, -0.02608, -0.018,
            0.00543, 0.0144, 0.00522, -0.00233, 0.00097, 0.00852, 0.00721, -0.00099,
            -0.00193, -0.0013, -0.00109, -0.00113, -0.00228, -0.00132, 0.00024, -0.00014,
            -0.0004, -0.00037, -0.00016, 0.00031, 0.00014, -0.00002, 0.00002, 0.00001,
        ]),
        residualMix: 0.135,
        cavityMix: 1.0,
        flutterCents: 3.5,
    }),
});
/**
 * Resolve a `VoicePrint` from a `PhoneticsVoice` profile ID and optional custom `VoicePrint` or `VoiceSliceInput`.
 */
export function resolveVoicePrint(voice, customPrintOrSlice) {
    if (customPrintOrSlice === false) {
        return null;
    }
    if (customPrintOrSlice && typeof customPrintOrSlice === 'object') {
        if ('glottalResidual256' in customPrintOrSlice && 'cavityFir64' in customPrintOrSlice) {
            return customPrintOrSlice;
        }
        if ('pcm' in customPrintOrSlice && customPrintOrSlice.pcm) {
            return extractVoicePrint(customPrintOrSlice.pcm, customPrintOrSlice.sampleRate);
        }
    }
    const key = isSupportedVoice(voice) ? voice : 'female';
    return STUDIO_VOICE_PRINTS[key];
}
const BUILTIN_PRINT_SET = new Set(Object.values(STUDIO_VOICE_PRINTS));
/**
 * Automatically adapt speaker `voice`, `f0Scale`, and covariant vocal-tract `vtScale`
 * when a custom human `VoiceSliceInput` or `VoicePrint` is supplied to high-level `synthesize*()` APIs,
 * while preserving 100% identity when built-in `STUDIO_VOICE_PRINTS` or explicit user scales are used.
 */
export function adaptVoicePrintCompileOverrides(overrides, customPrintOrSlice) {
    if (customPrintOrSlice === undefined || customPrintOrSlice === null) {
        return {
            voice: isSupportedVoice(overrides.voice) ? overrides.voice : undefined,
            f0Scale: overrides.f0Scale,
            vtScale: overrides.vtScale,
            resolvedVoicePrint: undefined,
        };
    }
    if (customPrintOrSlice === false) {
        return {
            voice: isSupportedVoice(overrides.voice) ? overrides.voice : undefined,
            f0Scale: overrides.f0Scale,
            vtScale: overrides.vtScale,
            resolvedVoicePrint: false,
        };
    }
    const vp = resolveVoicePrint(overrides.voice, customPrintOrSlice);
    if (!vp) {
        return {
            voice: isSupportedVoice(overrides.voice) ? overrides.voice : undefined,
            f0Scale: overrides.f0Scale,
            vtScale: overrides.vtScale,
            resolvedVoicePrint: null,
        };
    }
    const isSameBuiltin = BUILTIN_PRINT_SET.has(vp) && (!overrides.voice || overrides.voice === vp.id);
    if (isSameBuiltin || !(Number.isFinite(vp.f0MedianHz) && vp.f0MedianHz >= 55.0 && vp.f0MedianHz <= 450.0)) {
        return {
            voice: isSupportedVoice(overrides.voice) ? overrides.voice : vp.id && isSupportedVoice(vp.id) ? vp.id : undefined,
            f0Scale: overrides.f0Scale,
            vtScale: overrides.vtScale,
            resolvedVoicePrint: vp,
        };
    }
    const f0Med = vp.f0MedianHz;
    let targetVoice;
    if (isSupportedVoice(overrides.voice)) {
        targetVoice = overrides.voice;
    }
    else if (f0Med < 92.0) {
        targetVoice = 'male_deep';
    }
    else if (f0Med < 152.0) {
        targetVoice = 'male';
    }
    else if (f0Med < 202.0) {
        targetVoice = 'female_warm';
    }
    else if (f0Med <= 238.0) {
        targetVoice = 'female';
    }
    else {
        targetVoice = 'female_bright';
    }
    const profile = resolveVoiceProfile(targetVoice);
    const nominalF0 = (profile.gender === 'male' ? 132.0 : 224.0) * profile.f0Scale;
    const f0Scale = overrides.f0Scale !== undefined ? overrides.f0Scale : clamp(f0Med / nominalF0, 0.72, 1.35);
    const vtScale = overrides.vtScale !== undefined
        ? overrides.vtScale
        : clamp(Math.pow(nominalF0 / f0Med, 0.22), 0.90, 1.11);
    return {
        voice: targetVoice,
        f0Scale,
        f0Hz: f0Med,
        vtScale,
        resolvedVoicePrint: vp,
    };
}
