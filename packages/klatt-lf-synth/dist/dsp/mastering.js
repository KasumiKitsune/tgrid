/**
 * klatt-lf-synth — Zero-Coloration Klatt Output Reconstruction, Static Whole-Utterance
 * Active-Voiced RMS Normalization & O(N) Monotonic-Deque 5 ms Lookahead Limiter
 */
import { synthesizeConsonantTrack } from './consonants.js';
import { generateGaussianNoise } from './glottalLf.js';
import { TWO_PI, biquadCoeffsHPF, biquadCoeffsLPF, clamp, runBiquad, runKlattOutputLpFilter, } from './resonators.js';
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
    const smoothNeed = gaussianSmooth3Pass(peakNeed, 0.0016 * sr, scratchA, scratchB);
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
// Static Whole-Utterance Active-Voiced RMS Normalization (Zero AGC Pumping)
// ---------------------------------------------------------------------------
export function applyFrameRmsLeveling(sig, sr, _scratchA, _scratchB, avArr = null) {
    const n = sig.length;
    const targetRms = Math.pow(10.0, -15.05 / 20.0);
    if (n === 0)
        return targetRms;
    // Voiceless breath safety gate: pure voiceless/whispered breath (av == 0) is NEVER boosted 40x
    if (avArr && avArr.length === n) {
        let voicedCount = 0;
        for (let i = 0; i < n; i++) {
            if (avArr[i] > 0.12)
                voicedCount++;
        }
        if (voicedCount === 0 || voicedCount / Math.max(1, n) < 0.01) {
            return targetRms;
        }
    }
    // Measure active voiced frames (20 ms blocks with mean av > 0.16) and apply ONE constant scalar gain!
    const frameLen = Math.max(16, Math.round(0.02 * sr));
    let maxFrameSq = 0.0;
    const frameSqs = [];
    for (let st = 0; st < n; st += frameLen) {
        const end = Math.min(n, st + frameLen);
        const len = end - st;
        let avSum = 0.0;
        let sq = 0.0;
        for (let i = st; i < end; i++) {
            if (avArr)
                avSum += avArr[i];
            const v = sig[i];
            sq += v * v;
        }
        const meanAv = avArr ? avSum / len : 1.0;
        if (meanAv > 0.16) {
            const mSq = sq / len;
            frameSqs.push(mSq);
            if (mSq > maxFrameSq)
                maxFrameSq = mSq;
        }
    }
    const ABS_VOICED_FLOOR = 1e-4;
    if (frameSqs.length === 0 || Math.sqrt(maxFrameSq) < ABS_VOICED_FLOOR) {
        return targetRms;
    }
    const thrSq = Math.max(ABS_VOICED_FLOOR * ABS_VOICED_FLOOR, 0.04 * maxFrameSq);
    let activeSqSum = 0.0;
    let activeCnt = 0;
    for (let k = 0; k < frameSqs.length; k++) {
        if (frameSqs[k] >= thrSq) {
            activeSqSum += frameSqs[k];
            activeCnt++;
        }
    }
    const activeRms = activeCnt > 0 ? Math.sqrt(activeSqSum / activeCnt) : 0.0;
    if (activeRms > ABS_VOICED_FLOOR) {
        const gain = clamp(targetRms / activeRms, 0.05, 12.0);
        for (let i = 0; i < n; i++) {
            sig[i] *= gain;
        }
        return targetRms;
    }
    return targetRms;
}
export function buildClosureMask(stopClosures, n, sr) {
    const mask = new Float64Array(n);
    if (!stopClosures || stopClosures.length === 0)
        return mask;
    const fadeInN = Math.max(2, Math.round(0.0065 * sr));
    const fadeOutN = Math.max(2, Math.round(0.0042 * sr));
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
    const tAp = Math.tan((Math.PI * clamp(fRot * 0.55, 40, 0.4 * sr)) / sr);
    const a = (tAp - 1.0) / (tAp + 1.0);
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
export function runMasteringChain({ voicedBody, avArr, openEnv, scratchA, scratchB, voice, sr, seed, noiseFloorDb, consonants, principles, tractTracks, }, profile) {
    const n = voicedBody.length;
    const f0Scale = clamp(profile?.f0Scale ?? 1.0, 0.76, 1.25);
    // Step 1: Persona-scaled sub-bass DC & rumble protection HPF (preserves deep H1 chest warmth)
    const hpfCutoff = (voice === 'male' ? 55.0 : 88.0) * Math.min(1.05, f0Scale);
    runBiquad(voicedBody, biquadCoeffsHPF(hpfCutoff, sr), voicedBody);
    // Step 2: Same-Mouth Klatt Parallel Vocal-Tract Consonant Bank (`unvoicedPostMix === false`)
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
        const parCons = synthesizeConsonantTrack(consonants, n, sr, rawRefRms, principles.eddyFlutter, seed, openEnv, tractTracks ?? null);
        for (let i = 0; i < n; i++) {
            voicedBody[i] += parCons[i];
        }
    }
    // Step 3: Clean Klatt Output Reconstruction Filter (zero PeakEQ notches, zero comb reflections!)
    runKlattOutputLpFilter(voicedBody, sr, voicedBody);
    if (principles.allPassPhase) {
        applyAllPassPhaseRotator(voicedBody, (voice === 'male' ? 165.0 : 225.0) * f0Scale, sr);
    }
    // Step 4: Static Whole-Utterance Active-Voiced RMS Normalization (zero dynamic pumping!)
    const leveledVowelRms = applyFrameRmsLeveling(voicedBody, sr, scratchA, scratchB, avArr);
    const out = voicedBody;
    if (principles.unvoicedPostMix && consonants && consonants.length > 0) {
        const consMix = synthesizeConsonantTrack(consonants, n, sr, leveledVowelRms, principles.eddyFlutter, seed, openEnv, tractTracks ?? null);
        for (let i = 0; i < n; i++) {
            out[i] += consMix[i];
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
    // Step 5: O(N) monotonic-deque 5 ms lookahead safety peak limiter
    applyLookaheadLimiter(out, sr, scratchA, scratchB);
    return out;
}
