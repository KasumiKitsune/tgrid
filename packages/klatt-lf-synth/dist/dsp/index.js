/**
 * klatt-lf-synth — Pure Physical Vocal Tract DSP Synthesis Kernel
 *
 * Zero-dependency modular TypeScript implementation combining:
 *  1. 4x-oversampled continuous-phase Fant LF glottal source with cached
 *     zero-net-flow bisection LUT, open-phase envelope, physiological micro-jitter,
 *     shimmer, delayed micro-vibrato, light creak, and polyphase sinc decimation.
 *  2. Multi-scale biomechanical trajectory smoother (PCHIP + O(N) 3-pass
 *     boxcar with decoupled source landmark speed vs. tongue/jaw inertia).
 *  3. Unconditionally stable normal-form complex-pole cascade (F1..F7) with
 *     1 ms control-rate coefficients + sample-level interpolation, vowel-height
 *     wall-loss & acute-front damping, dynamic open-phase BW1/BW2 tracheal
 *     damping, physical velopharyngeal nasal damping, exact algebraic pole-zero
 *     cancellation branches (nasal, lateral, piriform fossa), compensated
 *     in-tract aspiration AH, and occlusion-scaled neck-wall murmur radiation.
 *  4. Click-free physical front-cavity consonant synthesizer (pre-resonator
 *     plosive excitation eliminating broadband click splatter, sub-cavity
 *     antiresonance zeros, time-varying coarticulated pole glides, eddy
 *     flutter, and glottal-modulated approximant turbulence).
 *  5. 6-step anti-masking mastering chain with phrase-scale prosody-preserving
 *     loudness leveling and O(N) monotonic-deque 5 ms lookahead peak limiter.
 */
import { generateGaussianNoise, generateGlottalSource } from './glottalLf.js';
import { buildClosureMask, runMasteringChain } from './mastering.js';
import { TWO_PI, biquadCoeffsHighShelf, biquadCoeffsLPF, biquadCoeffsPeakEQ, clamp, runBandpass, runBiquad, runNormalFormResonator, runPoleZeroBranch, } from './resonators.js';
import { buildLandmarkMask, makeDualScaleTrack } from './trajectory.js';
export { runNormalFormResonator, runPoleZeroBranch };
export const DEFAULT_PRINCIPLES = Object.freeze({
    openPhaseBreath: true,
    fastLandmarks: true,
    piriformNotch: true,
    unvoicedPostMix: true,
    eddyFlutter: true,
    allPassPhase: true,
});
export const MAX_SYNTH_DURATION_SEC = 25.0;
export function synthesizeFromPlan(plan, options = {}) {
    const rawSr = Number(options.sampleRate);
    const sr = Math.round(clamp(Number.isFinite(rawSr) ? rawSr : 44100, 16000, 96000));
    const rawOs = Number(options.oversample);
    const oversample = Math.round(clamp(Number.isFinite(rawOs) ? rawOs : 4, 2, 8));
    const principles = {
        ...DEFAULT_PRINCIPLES,
        ...(options.principles || {}),
    };
    const rawDuration = Number(plan.duration);
    const duration = clamp(Number.isFinite(rawDuration) ? rawDuration : 0.5, 0.05, MAX_SYNTH_DURATION_SEC);
    const n = Math.max(64, Math.round(duration * sr));
    const voice = plan.voice === 'male' ? 'male' : 'female';
    const vtScale = clamp(Number(plan.vtScale) || 1.0, 0.75, 1.3);
    const invVt = 1.0 / vtScale;
    const rawF0Ref = Number(plan.f0Ref);
    const defaultF0Ref = voice === 'male' ? 128.0 : 220.0;
    const f0Ref = Number.isFinite(rawF0Ref) && rawF0Ref > 0 ? clamp(rawF0Ref, 48.0, 620.0) : defaultF0Ref;
    const seed = (plan.seed ?? 202604) | 0;
    const rawKnots = Array.isArray(plan.knots) && plan.knots.length > 0
        ? plan.knots.slice().sort((a, b) => a.t - b.t)
        : [
            {
                t: 0,
                f0: f0Ref,
                av: 0,
                rd: 1.28,
                ah: 0,
                wNas: 0,
                nasZeroHz: 1380,
                wLat: 0,
                voicedStop: 0,
                creak: 0,
                f1: 500,
                f2: 1500,
                f3: 2600,
                f4: 3800,
                bw1: 82,
                bw2: 112,
                bw3: 178,
                bw4: 265,
            },
        ];
    const knots = [];
    for (let i = 0; i < rawKnots.length; i++) {
        const k = rawKnots[i];
        if (knots.length > 0 && k.t - knots[knots.length - 1].t < 1e-5) {
            knots[knots.length - 1] = k;
        }
        else {
            knots.push(k);
        }
    }
    const m = knots.length;
    const ts = new Float64Array(m);
    const kF0 = new Float64Array(m);
    const kAV = new Float64Array(m);
    const kRd = new Float64Array(m);
    const kAH = new Float64Array(m);
    const kWNas = new Float64Array(m);
    const kNasZ = new Float64Array(m);
    const kWLat = new Float64Array(m);
    const kVStop = new Float64Array(m);
    const kCreak = new Float64Array(m);
    const kF1 = new Float64Array(m);
    const kF2 = new Float64Array(m);
    const kF3 = new Float64Array(m);
    const kF4 = new Float64Array(m);
    const kBW1 = new Float64Array(m);
    const kBW2 = new Float64Array(m);
    const kBW3 = new Float64Array(m);
    const kBW4 = new Float64Array(m);
    const defNasZ = voice === 'male' ? 1180.0 : 1380.0;
    const defBW1 = voice === 'male' ? 66.0 : 72.0;
    const defBW2 = voice === 'male' ? 90.0 : 100.0;
    const defBW3 = voice === 'male' ? 132.0 : 148.0;
    const defBW4 = voice === 'male' ? 195.0 : 220.0;
    for (let i = 0; i < m; i++) {
        const k = knots[i];
        ts[i] = k.t;
        kF0[i] = k.f0 ?? f0Ref;
        kAV[i] = clamp(k.av ?? 0.0, 0.0, 1.2);
        kRd[i] = clamp(k.rd ?? (voice === 'male' ? 0.88 : 0.94), 0.5, 2.5);
        kAH[i] = clamp(k.ah ?? 0.0, 0.0, 1.2);
        kWNas[i] = clamp(k.wNas ?? 0.0, 0.0, 1.0);
        kNasZ[i] = k.nasZeroHz ?? defNasZ;
        kWLat[i] = clamp(k.wLat ?? 0.0, 0.0, 1.0);
        kVStop[i] = clamp(k.voicedStop ?? 0.0, 0.0, 1.0);
        kCreak[i] = clamp(k.creak ?? 0.0, 0.0, 1.0);
        kF1[i] = k.f1 ?? 500.0;
        kF2[i] = k.f2 ?? 1500.0;
        kF3[i] = k.f3 ?? 2600.0;
        kF4[i] = k.f4 ?? 3800.0;
        kBW1[i] = k.bw1 ?? defBW1;
        kBW2[i] = k.bw2 ?? defBW2;
        kBW3[i] = k.bw3 ?? defBW3;
        kBW4[i] = k.bw4 ?? defBW4;
    }
    // 2. Multi-Scale Articulatory Trajectories
    const scratchA = new Float64Array(n);
    const scratchB = new Float64Array(n);
    const lmMask = principles.fastLandmarks ? buildLandmarkMask(plan.landmarks, n, sr, 0.014) : null;
    const lmFormantMask = principles.fastLandmarks
        ? buildLandmarkMask(plan.landmarks, n, sr, 0.009)
        : null;
    const f0Arr = makeDualScaleTrack(ts, kF0, n, sr, lmMask, false, scratchA, scratchB, 'pitch');
    const avArr = makeDualScaleTrack(ts, kAV, n, sr, lmMask, principles.fastLandmarks, scratchA, scratchB, 'source');
    const rdArr = makeDualScaleTrack(ts, kRd, n, sr, lmMask, principles.fastLandmarks, scratchA, scratchB, 'source');
    const ahArr = makeDualScaleTrack(ts, kAH, n, sr, lmMask, principles.fastLandmarks, scratchA, scratchB, 'fast');
    const wNasArr = makeDualScaleTrack(ts, kWNas, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
    const nasZArr = makeDualScaleTrack(ts, kNasZ, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
    const wLatArr = makeDualScaleTrack(ts, kWLat, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
    const vStopArr = makeDualScaleTrack(ts, kVStop, n, sr, lmMask, principles.fastLandmarks, scratchA, scratchB, 'fast');
    const creakArr = makeDualScaleTrack(ts, kCreak, n, sr, lmMask, false, scratchA, scratchB, 'pitch');
    const f1Arr = makeDualScaleTrack(ts, kF1, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
    const f2Arr = makeDualScaleTrack(ts, kF2, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
    const f3Arr = makeDualScaleTrack(ts, kF3, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
    const f4Arr = makeDualScaleTrack(ts, kF4, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
    const bw1Base = makeDualScaleTrack(ts, kBW1, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
    const bw2Base = makeDualScaleTrack(ts, kBW2, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
    const bw3Arr = makeDualScaleTrack(ts, kBW3, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
    const bw4Arr = makeDualScaleTrack(ts, kBW4, n, sr, lmFormantMask, principles.fastLandmarks, scratchA, scratchB, 'formant');
    // Dynamic intrinsic bandwidths
    const closeF1Thr = (voice === 'male' ? 400.0 : 460.0) * invVt;
    const closeF1Span = (voice === 'male' ? 150.0 : 175.0) * invVt;
    const acuteF2Thr = (voice === 'male' ? 1680.0 : 1960.0) * invVt;
    const acuteF2Span = (voice === 'male' ? 750.0 : 900.0) * invVt;
    const f1TractArr = new Float64Array(n);
    const trF1Floor = (voice === 'male' ? 435.0 : 495.0) * invVt;
    for (let i = 0; i < n; i++) {
        const ah = ahArr[i] > 0.0 ? ahArr[i] : 0.0;
        const wNas = clamp(wNasArr[i], 0.0, 1.0);
        const wLat = clamp(wLatArr[i], 0.0, 1.0);
        avArr[i] = clamp(avArr[i], 0.0, 1.2);
        wNasArr[i] = wNas;
        wLatArr[i] = wLat;
        // Open-glottis tracheal coupling pulls effective unvoiced F1 toward ~435/495 Hz
        const unvoicedW = clamp(1.0 - avArr[i] * 1.8, 0.0, 1.0);
        const openPull = clamp(ah * 1.15, 0.0, 0.85) * unvoicedW;
        const f1Target = Math.max(f1Arr[i], trF1Floor);
        f1TractArr[i] = f1Arr[i] + openPull * (f1Target - f1Arr[i]);
        const closeFrac = clamp((closeF1Thr - f1Arr[i]) / closeF1Span, 0.0, 1.0);
        const acuteFrac = clamp((f2Arr[i] - acuteF2Thr) / acuteF2Span, 0.0, 1.0);
        bw1Base[i] += 34.0 * closeFrac + 92.0 * wNas + 250.0 * ah;
        bw2Base[i] += 14.0 * acuteFrac + 60.0 * wNas + 100.0 * ah;
        bw3Arr[i] += 20.0 * acuteFrac + 45.0 * wNas + 155.0 * ah;
        bw4Arr[i] += 26.0 * acuteFrac + 35.0 * wNas + 210.0 * ah;
    }
    // 3. 4x Oversampled Continuous-Phase Fant LF Glottal Source
    const { glottal, openEnv } = generateGlottalSource({
        f0Arr,
        avArr,
        rdArr,
        creakArr,
        f0Ref,
        sr,
        oversample,
        seed,
    });
    // 4. Velvety Open-Phase Glottal Breathiness & Warm Full-Bodied Aspiration (AH)
    const rawAsp = generateGaussianNoise(n, seed ^ 0x6a09e667);
    const aspLow = runBandpass(rawAsp, 310.0, 2350.0, sr, null, 1, 1);
    const aspMidHigh = runBandpass(rawAsp, 1180.0, Math.min(5100.0, 0.44 * sr), sr, null, 2, 2);
    const breathBand = runBandpass(rawAsp, 1750.0, Math.min(6200.0, 0.44 * sr), sr, null, 2, 2);
    const aspNoise = new Float64Array(n);
    let aspSumSq = 0.0;
    let brSumSq = 0.0;
    for (let i = 0; i < n; i++) {
        const va = 0.72 * aspLow[i] + 0.62 * aspMidHigh[i];
        const vb = breathBand[i];
        aspNoise[i] = va;
        aspSumSq += va * va;
        brSumSq += vb * vb;
    }
    const aspNorm = aspSumSq > 1e-12 ? 1.0 / Math.sqrt(aspSumSq / n) : 0.0;
    const brNorm = brSumSq > 1e-12 ? 1.0 / Math.sqrt(brSumSq / n) : 0.0;
    let glotActSq = 0.0;
    let glotActCnt = 0;
    for (let i = 0; i < n; i++) {
        if (avArr[i] > 0.25) {
            glotActSq += glottal[i] * glottal[i];
            glotActCnt++;
        }
    }
    const glotRefRms = glotActCnt > 0 ? Math.sqrt(glotActSq / glotActCnt) : 0.22;
    const tractIn = new Float64Array(n);
    const f1EqPivot = (voice === 'male' ? 470.0 : 545.0) * invVt;
    const f1EqFloor = (voice === 'male' ? 210.0 : 240.0) * invVt;
    const baseBreathGain = principles.openPhaseBreath
        ? voice === 'male'
            ? 0.0055
            : 0.0075
        : 0.002;
    const uF2Ref = (voice === 'male' ? 1020.0 : 1180.0) * invVt;
    const uF2Span = (voice === 'male' ? 360.0 : 420.0) * invVt;
    const iF2Ref = (voice === 'male' ? 1850.0 : 2150.0) * invVt;
    const epilarynxIn = new Float64Array(n);
    const hfCrossIn = new Float64Array(n);
    let prevGlot = 0.0;
    let prevDiff = 0.0;
    for (let i = 0; i < n; i++) {
        const av = avArr[i];
        const ah = ahArr[i];
        const gCur = glottal[i];
        // 1st & 2nd-order acoustic pre-emphasis: restores Fant higher-pole & lip-radiation drive
        // while keeping warm 100-300 Hz chest fundamental intact!
        const gDiff = gCur - 0.86 * prevGlot;
        const gRad = gDiff - 0.74 * prevDiff;
        prevGlot = gCur;
        prevDiff = gDiff;
        const nonOral = Math.max(wNasArr[i], 0.8 * wLatArr[i], vStopArr[i]);
        const oralW = clamp(1.0 - 1.25 * nonOral, 0.0, 1.0);
        const f1Ratio = f1EqPivot / Math.max(f1EqFloor, f1Arr[i]);
        const chestBody = voice === 'male' ? 1.08 : 1.04;
        const hpcBase = voice === 'male' ? 1.18 : 0.98;
        const hpcSlope = voice === 'male' ? 0.86 : 0.72;
        const hpcDrive = oralW * (hpcBase + hpcSlope * clamp(f1Ratio - 0.88, 0.0, 1.45));
        let noiseTerm = 0.0;
        let hfAirTerm = 0.0;
        if (av > 1e-3 && openEnv[i] > 0.0) {
            const oPulse = Math.pow(openEnv[i], 1.2);
            const breathMod = oPulse *
                av *
                baseBreathGain *
                glotRefRms *
                (1.0 + 0.32 * Math.min(0.8, Math.max(0.0, rdArr[i] - 1.05)));
            noiseTerm += breathMod * breathBand[i] * brNorm;
            hfAirTerm = oPulse * av * 0.0025 * glotRefRms * breathBand[i] * brNorm;
        }
        if (ah > 1e-4) {
            const uBoost = 1.0 + 0.42 * clamp((uF2Ref - f2Arr[i]) / uF2Span, 0.0, 1.0);
            const iTame = 1.0 - 0.22 * clamp((f2Arr[i] - iF2Ref) / (700.0 * invVt), 0.0, 1.0);
            noiseTerm += ah * 0.38 * uBoost * iTame * glotRefRms * aspNoise[i] * aspNorm;
        }
        tractIn[i] = gCur * chestBody + gDiff * hpcDrive + noiseTerm;
        // Parallel Epilaryngeal & Formant-Coherent Presence Excitation (2.2 - 4.2 kHz)
        const closeComp = 0.16 +
            0.92 * clamp((f1EqPivot - f1Arr[i]) / (240.0 * invVt), 0.0, 1.0) +
            0.52 * clamp((uF2Ref - f2Arr[i]) / uF2Span, 0.0, 1.0);
        epilarynxIn[i] = oralW * closeComp * gRad;
        // 3D High-Frequency Harmonic Sheen (4.3 - 11.6 kHz)
        const lipOpen = oralW * (0.5 + 0.5 * clamp((f1Arr[i] - 230.0 * invVt) / (540.0 * invVt), 0.0, 1.0));
        hfCrossIn[i] = lipOpen * (gRad + hfAirTerm);
    }
    // 5. Cascade Continuous Vocal Tract (F1..F7 + Dynamic Pole-Zero Branches)
    const bufA = new Float64Array(n);
    const bufB = new Float64Array(n);
    const deltaBw1 = principles.openPhaseBreath ? 44.0 : 0.0;
    const deltaBw2 = principles.openPhaseBreath ? 18.0 : 0.0;
    runNormalFormResonator(tractIn, f1TractArr, bw1Base, sr, bufA, openEnv, avArr, deltaBw1);
    runNormalFormResonator(bufA, f2Arr, bw2Base, sr, bufB, openEnv, avArr, deltaBw2);
    runNormalFormResonator(bufB, f3Arr, bw3Arr, sr, bufA);
    runNormalFormResonator(bufA, f4Arr, bw4Arr, sr, bufB);
    let sig = bufB;
    let alt = bufA;
    // Dynamic F5 co-varying with F4 + F0 + broad F6/F7 air support
    const f5Base = (voice === 'male' ? 4460.0 : 5080.0) * invVt;
    if (f5Base < 0.4 * sr) {
        const f5Arr = new Float64Array(n);
        const f4Ref = (voice === 'male' ? 3520.0 : 4100.0) * invVt;
        for (let i = 0; i < n; i++) {
            f5Arr[i] = clamp(f5Base + 0.55 * (f4Arr[i] - f4Ref), 3600.0, 0.41 * sr);
        }
        runNormalFormResonator(sig, f5Arr, voice === 'male' ? 360.0 : 410.0, sr, alt);
        const tmp = sig;
        sig = alt;
        alt = tmp;
    }
    const fixedHighFormants = voice === 'male'
        ? [
            [5620 * invVt, 520],
            [6820 * invVt, 660],
        ]
        : [
            [6380 * invVt, 580],
            [7720 * invVt, 720],
        ];
    for (let hIdx = 0; hIdx < fixedHighFormants.length; hIdx++) {
        const [hf, hbw] = fixedHighFormants[hIdx];
        if (hf < 0.4 * sr) {
            runNormalFormResonator(sig, hf, hbw, sr, alt);
            const tmp = sig;
            sig = alt;
            alt = tmp;
        }
    }
    // Dynamic Nasal Pole-Zero Branch with Physical Nostril Radiation Insertion Loss
    let hasNasal = false;
    for (let i = 0; i < n; i++) {
        if (wNasArr[i] > 1e-4) {
            hasNasal = true;
            break;
        }
    }
    if (hasNasal) {
        const nasAnchorF = (voice === 'male' ? 460.0 : 500.0) * invVt;
        const nasAnchorBW = voice === 'male' ? 120.0 : 130.0;
        const nasPoleF = (voice === 'male' ? 255.0 : 290.0) * invVt;
        const nasPoleBW = voice === 'male' ? 112.0 : 122.0;
        const nasZeroBW = voice === 'male' ? 132.0 : 144.0;
        const fpArr = new Float64Array(n);
        const bwpArr = new Float64Array(n);
        const fzArr = new Float64Array(n);
        const bwzArr = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const w = wNasArr[i];
            fpArr[i] = nasAnchorF + w * (nasPoleF - nasAnchorF);
            bwpArr[i] = nasAnchorBW + w * (nasPoleBW - nasAnchorBW);
            fzArr[i] = nasAnchorF + w * (nasZArr[i] - nasAnchorF);
            bwzArr[i] = nasAnchorBW + w * (nasZeroBW - nasAnchorBW);
        }
        runPoleZeroBranch(sig, fpArr, bwpArr, fzArr, bwzArr, sr, scratchA, alt);
        for (let i = 0; i < n; i++) {
            alt[i] *= 1.0 - 0.2 * wNasArr[i];
        }
        const tmp = sig;
        sig = alt;
        alt = tmp;
    }
    // Dynamic Lateral Pole-Zero Branch (/l/)
    let hasLateral = false;
    for (let i = 0; i < n; i++) {
        if (wLatArr[i] > 1e-4) {
            hasLateral = true;
            break;
        }
    }
    if (hasLateral) {
        const latAnchorF = (voice === 'male' ? 2350.0 : 2680.0) * invVt;
        const latAnchorBW = voice === 'male' ? 145.0 : 165.0;
        const latPoleF = (voice === 'male' ? 2680.0 : 3080.0) * invVt;
        const latPoleBW = voice === 'male' ? 118.0 : 134.0;
        const latZeroF = (voice === 'male' ? 2040.0 : 2260.0) * invVt;
        const latZeroBW = voice === 'male' ? 120.0 : 136.0;
        const fpArr = new Float64Array(n);
        const bwpArr = new Float64Array(n);
        const fzArr = new Float64Array(n);
        const bwzArr = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const w = wLatArr[i];
            fpArr[i] = latAnchorF + w * (latPoleF - latAnchorF);
            bwpArr[i] = latAnchorBW + w * (latPoleBW - latAnchorBW);
            fzArr[i] = latAnchorF + w * (latZeroF - latAnchorF);
            bwzArr[i] = latAnchorBW + w * (latZeroBW - latAnchorBW);
        }
        runPoleZeroBranch(sig, fpArr, bwpArr, fzArr, bwzArr, sr, scratchA, alt);
        for (let i = 0; i < n; i++) {
            alt[i] *= 1.0 - 0.16 * wLatArr[i];
        }
        const tmp = sig;
        sig = alt;
        alt = tmp;
    }
    // Piriform Fossa physiological high-frequency notch
    if (principles.piriformNotch) {
        const pfZero = (voice === 'male' ? 4420.0 : 4880.0) * invVt;
        const pfPole = (voice === 'male' ? 5060.0 : 5560.0) * invVt;
        if (pfPole < 0.45 * sr) {
            runPoleZeroBranch(sig, pfPole, 440.0, pfZero, 380.0, sr, scratchA, alt);
            const tmp = sig;
            sig = alt;
            alt = tmp;
        }
    }
    // Gentle anti-blanket contour
    const boxF = (voice === 'male' ? 390.0 : 470.0) * invVt;
    runBiquad(sig, biquadCoeffsPeakEQ(boxF, sr, voice === 'male' ? -2.4 : -2.1, 0.9), sig);
    // Warm Mouth-Opening Oral Body (920 / 1050 Hz) + Natural Ear-Canal Presence
    const openProjF = (voice === 'male' ? 930.0 : 1055.0) * invVt;
    runBiquad(sig, biquadCoeffsPeakEQ(openProjF, sr, voice === 'male' ? 6.2 : 5.8, 0.56), sig);
    if (voice === 'male' && 1760.0 * invVt < 0.4 * sr) {
        runBiquad(sig, biquadCoeffsPeakEQ(1760.0 * invVt, sr, 2.4, 0.76), sig);
    }
    const presF = (voice === 'male' ? 2720.0 : 3100.0) * invVt;
    if (presF < 0.42 * sr) {
        runBiquad(sig, biquadCoeffsPeakEQ(presF, sr, voice === 'male' ? 3.6 : 2.8, 0.74), sig);
    }
    const shelfF = 3380.0 * invVt;
    if (shelfF < 0.43 * sr) {
        runBiquad(sig, biquadCoeffsHighShelf(shelfF, sr, voice === 'male' ? 3.2 : 2.3, 0.64), sig);
    }
    // Mix Broad-Damped Vowel-Coherent Epilaryngeal Presence
    const epiLo = (voice === 'male' ? 2050.0 : 2350.0) * invVt;
    if (epiLo < 0.38 * sr) {
        const epiHi = Math.min((voice === 'male' ? 4150.0 : 4500.0) * invVt, 0.44 * sr);
        const epiBp = runBandpass(epilarynxIn, epiLo, epiHi, sr, new Float64Array(n), 2, 1);
        const parF3 = new Float64Array(n);
        const parF4 = new Float64Array(n);
        const bw3Par = new Float64Array(n);
        const bw4Par = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            bw3Par[i] = bw3Arr[i] * 1.68;
            bw4Par[i] = bw4Arr[i] * 1.68;
        }
        runNormalFormResonator(epiBp, f3Arr, bw3Par, sr, parF3);
        runNormalFormResonator(epiBp, f4Arr, bw4Par, sr, parF4);
        const epiMix = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            epiMix[i] = 0.58 * parF3[i] + 0.46 * parF4[i];
        }
        let vSq = 0.0;
        let eSq = 0.0;
        for (let i = 0; i < n; i++) {
            if (avArr[i] > 0.25) {
                vSq += sig[i] * sig[i];
                eSq += epiMix[i] * epiMix[i];
            }
        }
        if (eSq > 1e-14 && vSq > 1e-14) {
            const epiTarget = voice === 'male' ? 0.076 : 0.044;
            const epiScale = (Math.sqrt(vSq) / Math.sqrt(eSq)) * epiTarget;
            for (let i = 0; i < n; i++) {
                sig[i] += epiMix[i] * epiScale;
            }
        }
    }
    // Mix Silky 3D High-Frequency Harmonic Brilliance & Air Branch (4.3 - 11.8 kHz)
    const hfCutLo = (voice === 'male' ? 3950.0 : 4300.0) * invVt;
    if (hfCutLo < 0.4 * sr) {
        const hfCutHi = Math.min(11800.0, 0.455 * sr);
        const hfBranch = runBandpass(hfCrossIn, hfCutLo, hfCutHi, sr, new Float64Array(n), 2, 1);
        const fCrossArr = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            fCrossArr[i] = clamp(f4Arr[i] * 1.38, hfCutLo + 260.0, 0.44 * sr);
        }
        const hfRes = new Float64Array(n);
        runNormalFormResonator(hfBranch, fCrossArr, 1350.0, sr, hfRes);
        const airShelfF = Math.min(6500.0, 0.42 * sr);
        if (airShelfF > hfCutLo + 400.0) {
            runBiquad(hfRes, biquadCoeffsHighShelf(airShelfF, sr, 6.2, 0.62), hfRes);
        }
        let mainSq = 0.0;
        let hfSq = 0.0;
        for (let i = 0; i < n; i++) {
            if (avArr[i] > 0.25) {
                mainSq += sig[i] * sig[i];
                hfSq += hfRes[i] * hfRes[i];
            }
        }
        if (hfSq > 1e-14 && mainSq > 1e-14) {
            const hfTarget = voice === 'male' ? 0.026 : 0.021;
            const hfScale = (Math.sqrt(mainSq) / Math.sqrt(hfSq)) * hfTarget;
            for (let i = 0; i < n; i++) {
                sig[i] += hfRes[i] * hfScale;
            }
        }
    }
    runBiquad(sig, biquadCoeffsLPF(Math.min(15500.0, 0.455 * sr), sr, 0.68), sig);
    // 6. Strictly Occlusion-Gated Neck-Wall Murmur Radiation
    const ug = new Float64Array(n);
    const ugDecay = Math.exp((-TWO_PI * 113.2) / sr);
    let ugState = 0.0;
    for (let i = 0; i < n; i++) {
        ugState = glottal[i] + ugDecay * ugState;
        ug[i] = ugState;
    }
    const murmurBP = voice === 'male'
        ? runBandpass(ug, 75.0, 235.0, sr, ug)
        : runBandpass(ug, 135.0, 395.0, sr, ug);
    let tractSq = 0.0;
    let murSq = 0.0;
    for (let i = 0; i < n; i++) {
        tractSq += sig[i] * sig[i];
        murSq += murmurBP[i] * murmurBP[i];
    }
    const murmurScale = murSq > 1e-12 && tractSq > 1e-12
        ? (Math.sqrt(tractSq / n) / Math.sqrt(murSq / n)) * 0.032
        : 0.0;
    const rawClosureMask = buildClosureMask(plan.stopClosures, n, sr);
    const voicedBody = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const cm = rawClosureMask[i];
        const vs = vStopArr[i];
        const oralGain = cm > 0.0 && vs > 0.05 ? 1.0 - 0.985 * cm : 1.0;
        const occBoost = 5.8 * wNasArr[i] + 2.0 * wLatArr[i] + 3.4 * vs;
        voicedBody[i] =
            sig[i] * oralGain + (occBoost > 1e-3 ? murmurBP[i] * murmurScale * occBoost : 0.0);
    }
    // 7. Anti-Masking 6-Step Mastering Chain
    const out = runMasteringChain({
        voicedBody,
        closureMask: rawClosureMask,
        avArr,
        vStopArr,
        openEnv,
        scratchA,
        scratchB,
        voice,
        sr,
        seed,
        noiseFloorDb: plan.noiseFloorDb,
        stopClosures: plan.stopClosures || [],
        consonants: plan.consonants || [],
        principles,
    });
    const pcm = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const v = out[i];
        pcm[i] = Number.isFinite(v) ? v : 0.0;
    }
    const stepSec = 0.005;
    const numPts = Math.max(2, Math.floor(duration / stepSec) + 1);
    const times = new Array(numPts);
    const f0Curve = new Array(numPts);
    const f1Curve = new Array(numPts);
    const f2Curve = new Array(numPts);
    const f3Curve = new Array(numPts);
    for (let k = 0; k < numPts; k++) {
        const t = Math.min(duration, k * stepSec);
        const idx = Math.min(n - 1, Math.round(t * sr));
        times[k] = Number(t.toFixed(4));
        f0Curve[k] = avArr[idx] > 0.08 ? Number(f0Arr[idx].toFixed(2)) : 0;
        f1Curve[k] = Number(f1Arr[idx].toFixed(1));
        f2Curve[k] = Number(f2Arr[idx].toFixed(1));
        f3Curve[k] = Number(f3Arr[idx].toFixed(1));
    }
    const curves = {
        times,
        f0: f0Curve,
        f1: f1Curve,
        f2: f2Curve,
        f3: f3Curve,
    };
    return {
        pcm,
        sampleRate: sr,
        duration: n / sr,
        curves,
    };
}
