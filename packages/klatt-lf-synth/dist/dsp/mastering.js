/**
 * klatt-lf-synth — Zero-Latency 64-Tap Causal Cavity FIR, Klatt Output Reconstruction,
 * Static Whole-Utterance Active-Voiced RMS Normalization & O(N) Lookahead Limiter
 */
import { synthesizeConsonantTrack } from './consonants.js';
import { generateGaussianNoise } from './glottalLf.js';
import { TWO_PI, biquadCoeffsHPF, biquadCoeffsLPF, clamp, runBiquad, runKlattOutputLpFilter, } from './resonators.js';
import { gaussianSmooth3Pass } from './trajectory.js';
import { adaptCavityFirToSampleRate } from './voicePrint.js';
// Reusable 64-tap double-precision scratch kernel (zero per-call heap allocations)
const CAVITY_HEFF_SCRATCH = new Float64Array(64);
const CAVITY_SILENT_BLOCK = 256;
/**
 * Zero-allocation 64-tap causal minimum-phase cavity micro-resonance FIR convolution:
 *  - Uses `scratchIn` (caller's preallocated `scratchA`) as input copy so `sig` is written in-place.
 *  - Exploits `avArr` + 63-sample causal tail silent-span fast-path and dual-sample register reuse
 *    (`< 0.35 ms` per second @ 24 kHz).
 */
export function applyCausalCavityFir64InPlace(sig, scratchIn, avArr, voicePrint, sr) {
    const n = sig.length;
    if (n === 0)
        return;
    const mix = clamp(voicePrint.cavityMix, 0.0, 1.0);
    if (mix <= 1e-6 || !voicePrint.cavityFir64 || voicePrint.cavityFir64.length === 0) {
        return;
    }
    const fir = adaptCavityFirToSampleRate(voicePrint.cavityFir64, voicePrint.sampleRate, sr);
    const taps = Math.min(64, fir.length);
    const h = CAVITY_HEFF_SCRATCH;
    h.fill(0.0);
    h[0] = 1.0 - mix + mix * fir[0];
    for (let k = 1; k < taps; k++) {
        h[k] = mix * fir[k];
    }
    scratchIn.set(sig);
    const prefixEnd = Math.min(n, 63);
    for (let i = 0; i < prefixEnd; i++) {
        let acc = 0.0;
        for (let k = 0; k <= i; k++) {
            acc += h[k] * scratchIn[i - k];
        }
        sig[i] = acc;
    }
    const h0 = h[0], h1 = h[1], h2 = h[2], h3 = h[3], h4 = h[4], h5 = h[5], h6 = h[6], h7 = h[7];
    const h8 = h[8], h9 = h[9], h10 = h[10], h11 = h[11], h12 = h[12], h13 = h[13], h14 = h[14], h15 = h[15];
    const h16 = h[16], h17 = h[17], h18 = h[18], h19 = h[19], h20 = h[20], h21 = h[21], h22 = h[22], h23 = h[23];
    const h24 = h[24], h25 = h[25], h26 = h[26], h27 = h[27], h28 = h[28], h29 = h[29], h30 = h[30], h31 = h[31];
    const h32 = h[32], h33 = h[33], h34 = h[34], h35 = h[35], h36 = h[36], h37 = h[37], h38 = h[38], h39 = h[39];
    const h40 = h[40], h41 = h[41], h42 = h[42], h43 = h[43], h44 = h[44], h45 = h[45], h46 = h[46], h47 = h[47];
    const h48 = h[48], h49 = h[49], h50 = h[50], h51 = h[51], h52 = h[52], h53 = h[53], h54 = h[54], h55 = h[55];
    const h56 = h[56], h57 = h[57], h58 = h[58], h59 = h[59], h60 = h[60], h61 = h[61], h62 = h[62], h63 = h[63];
    for (let bStart = 63; bStart < n; bStart += CAVITY_SILENT_BLOCK) {
        const bEnd = Math.min(n, bStart + CAVITY_SILENT_BLOCK);
        let isSilentBlock = true;
        if (avArr && avArr.length === n) {
            for (let i = bStart; i < bEnd; i++) {
                if (avArr[i] > 1e-6) {
                    isSilentBlock = false;
                    break;
                }
            }
        }
        if (isSilentBlock) {
            const scanStart = bStart - 63;
            for (let i = scanStart; i < bEnd; i++) {
                if (Math.abs(scratchIn[i]) > 1e-12) {
                    isSilentBlock = false;
                    break;
                }
            }
            if (isSilentBlock) {
                sig.fill(0.0, bStart, bEnd);
                continue;
            }
        }
        let i = bStart;
        const bEnd2 = bEnd - 1;
        for (; i < bEnd2; i += 2) {
            const xP1 = scratchIn[i + 1];
            const x0 = scratchIn[i];
            const x1 = scratchIn[i - 1], x2 = scratchIn[i - 2], x3 = scratchIn[i - 3], x4 = scratchIn[i - 4];
            const x5 = scratchIn[i - 5], x6 = scratchIn[i - 6], x7 = scratchIn[i - 7], x8 = scratchIn[i - 8];
            const x9 = scratchIn[i - 9], x10 = scratchIn[i - 10], x11 = scratchIn[i - 11], x12 = scratchIn[i - 12];
            const x13 = scratchIn[i - 13], x14 = scratchIn[i - 14], x15 = scratchIn[i - 15], x16 = scratchIn[i - 16];
            const x17 = scratchIn[i - 17], x18 = scratchIn[i - 18], x19 = scratchIn[i - 19], x20 = scratchIn[i - 20];
            const x21 = scratchIn[i - 21], x22 = scratchIn[i - 22], x23 = scratchIn[i - 23], x24 = scratchIn[i - 24];
            const x25 = scratchIn[i - 25], x26 = scratchIn[i - 26], x27 = scratchIn[i - 27], x28 = scratchIn[i - 28];
            const x29 = scratchIn[i - 29], x30 = scratchIn[i - 30], x31 = scratchIn[i - 31], x32 = scratchIn[i - 32];
            const x33 = scratchIn[i - 33], x34 = scratchIn[i - 34], x35 = scratchIn[i - 35], x36 = scratchIn[i - 36];
            const x37 = scratchIn[i - 37], x38 = scratchIn[i - 38], x39 = scratchIn[i - 39], x40 = scratchIn[i - 40];
            const x41 = scratchIn[i - 41], x42 = scratchIn[i - 42], x43 = scratchIn[i - 43], x44 = scratchIn[i - 44];
            const x45 = scratchIn[i - 45], x46 = scratchIn[i - 46], x47 = scratchIn[i - 47], x48 = scratchIn[i - 48];
            const x49 = scratchIn[i - 49], x50 = scratchIn[i - 50], x51 = scratchIn[i - 51], x52 = scratchIn[i - 52];
            const x53 = scratchIn[i - 53], x54 = scratchIn[i - 54], x55 = scratchIn[i - 55], x56 = scratchIn[i - 56];
            const x57 = scratchIn[i - 57], x58 = scratchIn[i - 58], x59 = scratchIn[i - 59], x60 = scratchIn[i - 60];
            const x61 = scratchIn[i - 61], x62 = scratchIn[i - 62], x63 = scratchIn[i - 63];
            sig[i] =
                h0 * x0 + h1 * x1 + h2 * x2 + h3 * x3 + h4 * x4 + h5 * x5 + h6 * x6 + h7 * x7 +
                    h8 * x8 + h9 * x9 + h10 * x10 + h11 * x11 + h12 * x12 + h13 * x13 + h14 * x14 + h15 * x15 +
                    h16 * x16 + h17 * x17 + h18 * x18 + h19 * x19 + h20 * x20 + h21 * x21 + h22 * x22 + h23 * x23 +
                    h24 * x24 + h25 * x25 + h26 * x26 + h27 * x27 + h28 * x28 + h29 * x29 + h30 * x30 + h31 * x31 +
                    h32 * x32 + h33 * x33 + h34 * x34 + h35 * x35 + h36 * x36 + h37 * x37 + h38 * x38 + h39 * x39 +
                    h40 * x40 + h41 * x41 + h42 * x42 + h43 * x43 + h44 * x44 + h45 * x45 + h46 * x46 + h47 * x47 +
                    h48 * x48 + h49 * x49 + h50 * x50 + h51 * x51 + h52 * x52 + h53 * x53 + h54 * x54 + h55 * x55 +
                    h56 * x56 + h57 * x57 + h58 * x58 + h59 * x59 + h60 * x60 + h61 * x61 + h62 * x62 + h63 * x63;
            sig[i + 1] =
                h0 * xP1 + h1 * x0 + h2 * x1 + h3 * x2 + h4 * x3 + h5 * x4 + h6 * x5 + h7 * x6 +
                    h8 * x7 + h9 * x8 + h10 * x9 + h11 * x10 + h12 * x11 + h13 * x12 + h14 * x13 + h15 * x14 +
                    h16 * x15 + h17 * x16 + h18 * x17 + h19 * x18 + h20 * x19 + h21 * x20 + h22 * x21 + h23 * x22 +
                    h24 * x23 + h25 * x24 + h26 * x25 + h27 * x26 + h28 * x27 + h29 * x28 + h30 * x29 + h31 * x30 +
                    h32 * x31 + h33 * x32 + h34 * x33 + h35 * x34 + h36 * x35 + h37 * x36 + h38 * x37 + h39 * x38 +
                    h40 * x39 + h41 * x40 + h42 * x41 + h43 * x42 + h44 * x43 + h45 * x44 + h46 * x45 + h47 * x46 +
                    h48 * x47 + h49 * x48 + h50 * x49 + h51 * x50 + h52 * x51 + h53 * x52 + h54 * x53 + h55 * x54 +
                    h56 * x55 + h57 * x56 + h58 * x57 + h59 * x58 + h60 * x59 + h61 * x60 + h62 * x61 + h63 * x62;
        }
        if (i < bEnd) {
            let acc = 0.0;
            for (let k = 0; k < 64; k++)
                acc += h[k] * scratchIn[i - k];
            sig[i] = acc;
        }
    }
}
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
export function runMasteringChain({ voicedBody, avArr, openEnv, scratchA, scratchB, voice, sr, seed, noiseFloorDb, consonants, principles, tractTracks, voicePrint, isSinging, }, profile) {
    const n = voicedBody.length;
    const f0Scale = clamp(profile?.f0Scale ?? 1.0, 0.76, 1.25);
    // Step 1: Profile-scaled sub-bass DC & rumble protection HPF (preserves deep H1 chest warmth)
    const hpfCutoff = (voice === 'male' ? 55.0 : 88.0) * Math.min(1.05, f0Scale);
    runBiquad(voicedBody, biquadCoeffsHPF(hpfCutoff, sr), voicedBody);
    // Step 2: Same-Mouth Klatt Parallel Vocal-Tract Consonant Bank (`unvoicedPostMix === false`)
    let parCons = null;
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
        parCons = synthesizeConsonantTrack(consonants, n, sr, rawRefRms, principles.eddyFlutter, seed, openEnv, tractTracks ?? null);
    }
    // Step 2.5: Zero-latency 64-tap causal minimum-phase anatomical cavity micro-resonance + air FIR on `voicedBody`
    if (voicePrint) {
        applyCausalCavityFir64InPlace(voicedBody, scratchA, avArr, voicePrint, sr);
        if (!isSinging) {
            const fDisp = clamp((voice === 'male' ? 620.0 : 750.0) * f0Scale, 180.0, 0.35 * sr);
            const tAp = Math.tan((Math.PI * fDisp) / sr);
            const aAp = (tAp - 1.0) / (tAp + 1.0);
            let xPrev = 0.0;
            let yPrev = 0.0;
            for (let i = 0; i < n; i++) {
                const x = voicedBody[i];
                if (x === 0.0 && Math.abs(xPrev) < 1e-12 && Math.abs(yPrev) < 1e-12) {
                    xPrev = 0.0;
                    yPrev = 0.0;
                    continue;
                }
                const y = aAp * x + xPrev - aAp * yPrev;
                xPrev = x;
                yPrev = y;
                voicedBody[i] = y;
            }
        }
    }
    if (parCons !== null) {
        for (let i = 0; i < n; i++) {
            voicedBody[i] += parCons[i];
        }
    }
    // Step 3: Clean Klatt Output Reconstruction Filter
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
