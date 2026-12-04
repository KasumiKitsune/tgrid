/**
 * klatt-lf-synth — 6-Step Anti-Masking Mastering Chain & O(N) Monotonic Deque 5 ms Lookahead Limiter
 */
import { synthesizeConsonantTrack } from './consonants.js';
import { generateGaussianNoise } from './glottalLf.js';
import { TWO_PI, biquadCoeffsHPF, biquadCoeffsLPF, clamp, runBandpass, runBiquad, } from './resonators.js';
import { gaussianSmooth3Pass } from './trajectory.js';
// ---------------------------------------------------------------------------
// O(N) Monotonic Deque 5 ms Lookahead Peak Limiter
// ---------------------------------------------------------------------------
export function applyLookaheadLimiter(sig, sr, scratchA, scratchB) {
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
        }
        else {
            rawNeed[i] = 1.0;
        }
    }
    if (!exceeds)
        return;
    const peakNeed = new Float64Array(n);
    const deq = new Int32Array(n);
    let head = 0;
    let tail = 0;
    const initEnd = Math.min(n - 1, half);
    for (let j = 0; j <= initEnd; j++) {
        const v = rawNeed[j];
        while (tail > head && rawNeed[deq[tail - 1]] <= v)
            tail--;
        deq[tail++] = j;
    }
    for (let i = 0; i < n; i++) {
        const right = i + half;
        if (right < n && right > initEnd) {
            const v = rawNeed[right];
            while (tail > head && rawNeed[deq[tail - 1]] <= v)
                tail--;
            deq[tail++] = right;
        }
        const left = i - half;
        while (head < tail && deq[head] < left)
            head++;
        peakNeed[i] = rawNeed[deq[head]];
    }
    const smoothNeed = gaussianSmooth3Pass(peakNeed, 0.0014 * sr, scratchA, scratchB);
    const hardCeil = Math.pow(10.0, -0.35 / 20.0);
    for (let i = 0; i < n; i++) {
        const g = smoothNeed[i] > 1.0 ? smoothNeed[i] : 1.0;
        let v = sig[i] / g;
        if (v > hardCeil)
            v = hardCeil;
        else if (v < -hardCeil)
            v = -hardCeil;
        sig[i] = v;
    }
}
// ---------------------------------------------------------------------------
// Mastering Helper: Phrase-Scale Prosody-Preserving Loudness Leveling
// ---------------------------------------------------------------------------
export function applyFrameRmsLeveling(voicedBody, sr, scratchA, scratchB, avArr = null) {
    const n = voicedBody.length;
    const targetRms = Math.pow(10.0, -11.6 / 20.0);
    // Voicing gate: pure voiceless/whispered breath (av == 0) must NEVER be boosted 40x to full-scale noise
    let voicedCount = 0;
    if (avArr && avArr.length === n) {
        for (let i = 0; i < n; i++) {
            if (avArr[i] > 0.12)
                voicedCount++;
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
        if ((!avArr || avArr[i] > 0.12) && e > maxEnv)
            maxEnv = e;
    }
    const ABS_VOICED_FLOOR = 1e-4;
    if (maxEnv < ABS_VOICED_FLOOR) {
        return 0.25;
    }
    const activeThr = Math.max(ABS_VOICED_FLOOR, 0.1 * maxEnv);
    const stride = Math.max(1, Math.round(sr * 0.002));
    const activeVals = [];
    for (let i = 0; i < n; i += stride) {
        if ((!avArr || avArr[i] > 0.12) && envRms[i] > activeThr)
            activeVals.push(envRms[i]);
    }
    if (activeVals.length === 0)
        return 0.25;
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
        for (let i = 0; i < n; i++)
            voicedBody[i] *= gain;
        return targetRms;
    }
    return 0.25;
}
export function buildClosureMask(stopClosures, n, sr) {
    const mask = new Float64Array(n);
    if (!stopClosures || stopClosures.length === 0)
        return mask;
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
            }
            else if (i1 - i < fadeOutN) {
                m = 0.5 - 0.5 * Math.cos((Math.PI * (i1 - i)) / fadeOutN);
            }
            if (m > mask[i])
                mask[i] = m;
        }
    }
    return mask;
}
export function applyCoprimeEarlyReflections(voicedBody, closureMask, sr) {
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
            if (idx >= 0)
                r += reflSrc[idx] * taps[t].gain;
        }
        voicedBody[i] += r * (1.0 - 0.99 * closureMask[i]);
    }
}
export function generateStudioAmbientNoise(n, sr, seed) {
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
        b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.016898;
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
export function applyAllPassPhaseRotator(sig, fRot, sr) {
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
export function runMasteringChain({ voicedBody, closureMask, avArr, vStopArr, openEnv, scratchA, scratchB, voice, sr, seed, noiseFloorDb, stopClosures, consonants, principles, }) {
    const n = voicedBody.length;
    runBiquad(voicedBody, biquadCoeffsHPF(voice === 'male' ? 60.0 : 108.0, sr), voicedBody);
    if (!principles.unvoicedPostMix && consonants && consonants.length > 0) {
        let rawSq = 0.0;
        let rawCnt = 0;
        for (let i = 0; i < n; i++) {
            if (avArr[i] > 0.15) {
                rawSq += voicedBody[i] * voicedBody[i];
                rawCnt++;
            }
        }
        const rawRefRms = rawCnt > 0 ? Math.sqrt(rawSq / rawCnt) : 0.05;
        const preCons = synthesizeConsonantTrack(consonants, n, sr, rawRefRms, principles.eddyFlutter, seed, openEnv);
        for (let i = 0; i < n; i++)
            voicedBody[i] += preCons[i];
    }
    applyCoprimeEarlyReflections(voicedBody, closureMask, sr);
    if (principles.allPassPhase) {
        applyAllPassPhaseRotator(voicedBody, voice === 'male' ? 165.0 : 225.0, sr);
    }
    if (stopClosures && stopClosures.length > 0) {
        for (let i = 0; i < n; i++) {
            const cm = closureMask[i];
            if (cm > 0.0) {
                // Voiceless stop closure -> full silence; voiced stop closure (voicedStop > 0.05) -> preserve voice bar!
                const muteDepth = vStopArr[i] > 0.05 ? 0.15 * (1.0 - Math.min(1.0, vStopArr[i])) : 0.99;
                voicedBody[i] *= 1.0 - muteDepth * cm;
            }
        }
    }
    const leveledVowelRms = applyFrameRmsLeveling(voicedBody, sr, scratchA, scratchB, avArr);
    const out = voicedBody;
    if (principles.unvoicedPostMix && consonants && consonants.length > 0) {
        const consMix = synthesizeConsonantTrack(consonants, n, sr, leveledVowelRms, principles.eddyFlutter, seed, openEnv);
        const airDelay = Math.round(0.0127 * sr);
        for (let i = 0; i < n; i++) {
            const air = i >= airDelay ? consMix[i - airDelay] * 0.003 : 0.0;
            out[i] += consMix[i] + air;
        }
    }
    if (typeof noiseFloorDb === 'number' && Number.isFinite(noiseFloorDb)) {
        const ambWarm = generateStudioAmbientNoise(n, sr, seed);
        let aSq = 0.0;
        for (let i = 0; i < n; i++)
            aSq += ambWarm[i] * ambWarm[i];
        const ambRms = aSq > 1e-12 ? Math.sqrt(aSq / n) : 1.0;
        const effectiveDb = clamp(noiseFloorDb, -66.0, -20.0);
        const targetAmb = leveledVowelRms * Math.pow(10.0, effectiveDb / 20.0);
        const ambGain = targetAmb / ambRms;
        for (let i = 0; i < n; i++)
            out[i] += ambWarm[i] * ambGain;
    }
    applyLookaheadLimiter(out, sr, scratchA, scratchB);
    return out;
}
