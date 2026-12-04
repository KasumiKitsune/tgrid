/**
 * klatt-lf-synth — Pure Physical Vocal Tract DSP Synthesis Kernel
 *
 * Zero-dependency modular TypeScript implementation combining:
 *  1. 4x-oversampled continuous-phase Fant LF glottal source with cached
 *     zero-net-flow bisection LUT, mucosal closure rounding, effort-coupled
 *     spectral tilt, open-phase envelope, physiological micro-jitter, shimmer,
 *     ultra-slow Rd drift, delayed micro-vibrato, light creak, and sinc decimation.
 *  2. Multi-scale biomechanical trajectory smoother (PCHIP + O(N) 3-pass
 *     boxcar with decoupled source landmark speed vs. tongue/jaw inertia) plus
 *     dynamic larynx-height F0 <-> F1..F4 biomechanical coupling.
 *  3. Unconditionally stable normal-form complex-pole cascade (F1..F6/F7) with
 *     1 ms control-rate coefficients + sample-level interpolation, flesh-wall
 *     & effort-coupled damping, dynamic open-phase BW1..BW3 tracheal coupling,
 *     physical nasal & lateral pole-zero cancellation branches, persona-scaled
 *     piriform fossa, silky harmonic-dominant epilaryngeal presence, and
 *     occlusion-scaled neck-wall murmur radiation.
 *  4. Click-free physical front-cavity consonant synthesizer.
 *  5. 6-step persona-aware anti-masking mastering chain & 5 ms lookahead limiter.
 */
import { generateGaussianNoise, generateGlottalSource } from './glottalLf.js';
import { buildClosureMask, runMasteringChain } from './mastering.js';
import { TWO_PI, biquadCoeffsHighShelf, biquadCoeffsLPF, biquadCoeffsPeakEQ, clamp, runBandpass, runBiquad, runNormalFormResonator, runPoleZeroBranch, } from './resonators.js';
import { buildLandmarkMask, makeDualScaleTrack } from './trajectory.js';
import { SUPPORTED_VOICES, VOICE_PROFILES, isSupportedVoice, resolveVoiceGender, resolveVoiceProfile, } from './voices.js';
export { SUPPORTED_VOICES, VOICE_PROFILES, isSupportedVoice, resolveVoiceProfile, resolveVoiceGender, };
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
    // Resolve full anatomical VoiceProfile from plan.voice
    const profile = resolveVoiceProfile(plan.voice);
    const voice = profile.gender;
    const vtScale = clamp(Number(plan.vtScale) || 1.0, 0.75, 1.3);
    const invVt = 1.0 / vtScale;
    const hfScale = clamp(profile.highFormantScale, 0.85, 1.18);
    const highInvVt = invVt * hfScale;
    const chestMul = clamp(profile.chestBodyMul, 0.78, 1.32);
    const presOffsetDb = clamp(profile.presenceDbOffset, -2.5, 2.5);
    const larynxCoupling = clamp(profile.larynxCoupling, 0.0, 0.035);
    const rawF0Ref = Number(plan.f0Ref);
    const defaultF0Ref = (voice === 'male' ? 128.0 : 220.0) * profile.f0Scale;
    const f0Ref = Number.isFinite(rawF0Ref) && rawF0Ref > 0 ? clamp(rawF0Ref, 48.0, 620.0) : defaultF0Ref;
    const seed = (plan.seed ?? 202604) | 0;
    // Fallback defaults for omitted knot properties (explicitly provided knot values are NEVER double-scaled)
    const defModalRd = clamp((voice === 'male' ? 0.88 : 0.95) + profile.rdOffset, 0.5, 2.5);
    const defF1 = (voice === 'male' ? 450.0 : 500.0) * profile.formantScale[0] * invVt;
    const defF2 = (voice === 'male' ? 1350.0 : 1500.0) * profile.formantScale[1] * invVt;
    const defF3 = (voice === 'male' ? 2420.0 : 2600.0) * profile.formantScale[2] * invVt;
    const defF4 = (voice === 'male' ? 3450.0 : 3800.0) * profile.formantScale[3] * invVt;
    const defNasZ = (voice === 'male' ? 1180.0 : 1380.0) * invVt * profile.formantScale[1];
    const defBW1 = (voice === 'male' ? 76.0 : 84.0) * profile.bwScale[0];
    const defBW2 = (voice === 'male' ? 95.0 : 105.0) * profile.bwScale[1];
    const defBW3 = (voice === 'male' ? 130.0 : 144.0) * profile.bwScale[2];
    const defBW4 = (voice === 'male' ? 190.0 : 212.0) * profile.bwScale[3];
    const rawKnots = Array.isArray(plan.knots) && plan.knots.length > 0
        ? plan.knots.slice().sort((a, b) => a.t - b.t)
        : [
            {
                t: 0,
                f0: f0Ref,
                av: 0,
                rd: defModalRd,
                ah: 0,
                wNas: 0,
                nasZeroHz: defNasZ,
                wLat: 0,
                voicedStop: 0,
                creak: 0,
                f1: defF1,
                f2: defF2,
                f3: defF3,
                f4: defF4,
                bw1: defBW1,
                bw2: defBW2,
                bw3: defBW3,
                bw4: defBW4,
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
    const validNum = (v, fallback) => typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    for (let i = 0; i < m; i++) {
        const k = knots[i];
        ts[i] = k.t;
        kF0[i] = validNum(k.f0, f0Ref);
        kAV[i] = clamp(validNum(k.av, 0.0), 0.0, 1.2);
        kRd[i] = clamp(validNum(k.rd, defModalRd), 0.5, 2.5);
        kAH[i] = clamp(validNum(k.ah, 0.0), 0.0, 1.2);
        kWNas[i] = clamp(validNum(k.wNas, 0.0), 0.0, 1.0);
        kNasZ[i] = validNum(k.nasZeroHz, defNasZ);
        kWLat[i] = clamp(validNum(k.wLat, 0.0), 0.0, 1.0);
        kVStop[i] = clamp(validNum(k.voicedStop, 0.0), 0.0, 1.0);
        kCreak[i] = clamp(validNum(k.creak, 0.0), 0.0, 1.0);
        kF1[i] = validNum(k.f1, defF1);
        kF2[i] = validNum(k.f2, defF2);
        kF3[i] = validNum(k.f3, defF3);
        kF4[i] = validNum(k.f4, defF4);
        kBW1[i] = validNum(k.bw1, defBW1);
        kBW2[i] = validNum(k.bw2, defBW2);
        // Warm soft-tissue mucosal damping on F3/F4 (eliminates narrow-Q metallic reed-pipe ringing)
        kBW3[i] = validNum(k.bw3, defBW3) * 1.02;
        kBW4[i] = validNum(k.bw4, defBW4) * 1.04;
    }
    // 2. Multi-Scale Articulatory Trajectories
    const scratchA = new Float64Array(n);
    const scratchB = new Float64Array(n);
    const lmMask = principles.fastLandmarks ? buildLandmarkMask(plan.landmarks, n, sr, 0.014) : null;
    const lmFormantMask = principles.fastLandmarks
        ? buildLandmarkMask(plan.landmarks, n, sr, 0.0085)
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
    // 2b. Biomechanical Larynx-Height F0 <-> Vocal-Tract Coupling:
    // Eliminates "rigid welded plastic-pipe vocoder" sensation when pitch rises/falls.
    // Extrinsic laryngeal muscle inertia (~13 ms LPF) ensures silky HNR without FM jitter.
    if (larynxCoupling > 1e-5) {
        const dOctRaw = scratchA;
        const invLn2 = 1.0 / Math.LN2;
        for (let i = 0; i < n; i++) {
            const avGate = clamp((avArr[i] - 0.04) / 0.18, 0.0, 1.0);
            if (avGate > 0.0) {
                const f0Safe = clamp(f0Arr[i], 48.0, 620.0);
                const dOct = clamp(Math.log(f0Safe / f0Ref) * invLn2, -0.6, 0.6);
                dOctRaw[i] = dOct * avGate;
            }
            else {
                dOctRaw[i] = 0.0;
            }
        }
        const dOctSmooth = runBiquad(dOctRaw, biquadCoeffsLPF(12.0, sr), scratchB);
        for (let i = 0; i < n; i++) {
            const dOct = dOctSmooth[i];
            if (Math.abs(dOct) > 1e-6) {
                const shiftF1 = clamp(1.2 * larynxCoupling * dOct, -0.0215, 0.0215);
                const shiftUpper = clamp(0.8 * larynxCoupling * dOct, -0.0215, 0.0215);
                f1Arr[i] *= 1.0 + shiftF1;
                f2Arr[i] *= 1.0 + shiftUpper;
                f3Arr[i] *= 1.0 + shiftUpper;
                f4Arr[i] *= 1.0 + shiftUpper;
            }
        }
    }
    // Dynamic intrinsic bandwidths (Hawks & Miller 1995 soft-wall + effort/radiation damping)
    const closeF1Thr = (voice === 'male' ? 400.0 : 460.0) * invVt * profile.formantScale[0];
    const closeF1Span = (voice === 'male' ? 150.0 : 175.0) * invVt;
    const boxyF1Center = (voice === 'male' ? 485.0 : 555.0) * invVt * profile.formantScale[0];
    const boxyF1InvWidth = 1.0 / ((voice === 'male' ? 185.0 : 215.0) * invVt);
    const acuteF2Thr = (voice === 'male' ? 1680.0 : 1960.0) * invVt * profile.formantScale[1];
    const acuteF2Span = (voice === 'male' ? 750.0 : 900.0) * invVt;
    const f1TractArr = new Float64Array(n);
    const trF1Floor = (voice === 'male' ? 435.0 : 495.0) * invVt * profile.formantScale[0];
    for (let i = 0; i < n; i++) {
        const ah = ahArr[i] > 0.0 ? ahArr[i] : 0.0;
        const wNas = clamp(wNasArr[i], 0.0, 1.0);
        const wLat = clamp(wLatArr[i], 0.0, 1.0);
        const av = clamp(avArr[i], 0.0, 1.2);
        avArr[i] = av;
        wNasArr[i] = wNas;
        wLatArr[i] = wLat;
        // Open-glottis tracheal coupling pulls effective unvoiced F1 toward ~435/495 Hz
        const unvoicedW = clamp(1.0 - av * 1.8, 0.0, 1.0);
        const openPull = clamp(ah * 1.15, 0.0, 0.85) * unvoicedW;
        const f1Target = Math.max(f1Arr[i], trF1Floor);
        f1TractArr[i] = f1Arr[i] + openPull * (f1Target - f1Arr[i]);
        const closeFrac = clamp((closeF1Thr - f1Arr[i]) / closeF1Span, 0.0, 1.0);
        const boxyDist = (f1Arr[i] - boxyF1Center) * boxyF1InvWidth;
        const midBoxyLoss = Math.exp(-boxyDist * boxyDist);
        const acuteFrac = clamp((f2Arr[i] - acuteF2Thr) / acuteF2Span, 0.0, 1.0);
        // Subtle effort-coupled subglottal chink damping on unstressed/tapering voiced margins
        const softEffortBw = 14.0 * clamp((0.78 - av) / 0.45, 0.0, 1.0) * clamp(av * 4.0, 0.0, 1.0);
        bw1Base[i] += 36.0 * closeFrac + 25.0 * midBoxyLoss + softEffortBw + 94.0 * wNas + 250.0 * ah;
        bw2Base[i] +=
            15.0 * acuteFrac + 9.0 * midBoxyLoss + 0.55 * softEffortBw + 58.0 * wNas + 100.0 * ah;
        bw3Arr[i] += 19.0 * acuteFrac + 44.0 * wNas + 148.0 * ah;
        bw4Arr[i] += 23.0 * acuteFrac + 36.0 * wNas + 195.0 * ah;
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
    // 4. Crystal-Clear Modal Phonation & Feather-Light Open-Phase Air + Warm Aspiration (AH)
    const rawAsp = generateGaussianNoise(n, seed ^ 0x6a09e667);
    const aspLow = runBandpass(rawAsp, 330.0, 2350.0, sr, null, 1, 1);
    const aspMidHigh = runBandpass(rawAsp, 1250.0, Math.min(5400.0, 0.45 * sr), sr, null, 2, 2);
    const breathBand = runBandpass(rawAsp, 2450.0, Math.min(7800.0, 0.47 * sr), sr, null, 2, 1);
    const airSheenBand = runBandpass(rawAsp, 4600.0, Math.min(11500.0, 0.48 * sr), sr, null, 2, 1);
    const aspNoise = new Float64Array(n);
    let aspSumSq = 0.0;
    let brSumSq = 0.0;
    let airSumSq = 0.0;
    for (let i = 0; i < n; i++) {
        const va = 0.68 * aspLow[i] + 0.66 * aspMidHigh[i];
        const vb = breathBand[i];
        const vc = airSheenBand[i];
        aspNoise[i] = va;
        aspSumSq += va * va;
        brSumSq += vb * vb;
        airSumSq += vc * vc;
    }
    const aspNorm = aspSumSq > 1e-12 ? 1.0 / Math.sqrt(aspSumSq / n) : 0.0;
    const brNorm = brSumSq > 1e-12 ? 1.0 / Math.sqrt(brSumSq / n) : 0.0;
    const airNorm = airSumSq > 1e-12 ? 1.0 / Math.sqrt(airSumSq / n) : 0.0;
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
    const f1EqPivot = (voice === 'male' ? 470.0 : 545.0) * invVt * profile.formantScale[0];
    const f1EqFloor = (voice === 'male' ? 210.0 : 240.0) * invVt * profile.formantScale[0];
    // Strictly ultra-low open-phase cascade air (~0.0041-0.0048): guarantees zero hoarseness (>+26 dB HNR)
    const baseBreathGain = principles.openPhaseBreath
        ? voice === 'male'
            ? 0.0041
            : 0.0048
        : 0.0011;
    const uF2Ref = (voice === 'male' ? 1020.0 : 1180.0) * invVt * profile.formantScale[1];
    const uF2Span = (voice === 'male' ? 360.0 : 420.0) * invVt;
    const iF2Ref = (voice === 'male' ? 1850.0 : 2150.0) * invVt * profile.formantScale[1];
    const epilarynxIn = new Float64Array(n);
    const hfCrossIn = new Float64Array(n);
    const retTiltAlpha = 1.0 - Math.exp((-TWO_PI * (4750.0 * hfScale)) / sr);
    let prevGlot = 0.0;
    let prevDiff = 0.0;
    let gRadSmooth = 0.0;
    // Persona chest body resonance weight & natural spherical-baffle lip-radiation drive
    const chestBody = (voice === 'male' ? 1.01 : 0.95) * chestMul;
    const hpcBase = voice === 'male' ? 1.4 : 1.28;
    const hpcSlope = voice === 'male' ? 0.9 : 0.8;
    const epiAirGain = voice === 'male' ? 0.004 : 0.0052;
    const hfAirGain = voice === 'male' ? 0.0022 : 0.0032;
    for (let i = 0; i < n; i++) {
        const av = avArr[i];
        const ah = ahArr[i];
        const gCur = glottal[i];
        const gDiff = gCur - 0.9 * prevGlot;
        const gRadRaw = gDiff - 0.77 * prevDiff;
        prevGlot = gCur;
        prevDiff = gDiff;
        gRadSmooth += retTiltAlpha * (gRadRaw - gRadSmooth);
        const nonOral = Math.max(wNasArr[i], 0.8 * wLatArr[i], vStopArr[i]);
        const oralW = clamp(1.0 - 1.2 * nonOral, 0.0, 1.0);
        const f1Ratio = f1EqPivot / Math.max(f1EqFloor, f1Arr[i]);
        const hpcDrive = oralW * (hpcBase + hpcSlope * clamp(f1Ratio - 0.88, 0.0, 1.45));
        let noiseTerm = 0.0;
        let epiBreathTerm = 0.0;
        let hfAirTerm = 0.0;
        if (av > 1e-3 && openEnv[i] > 0.0) {
            const oPulse = Math.pow(openEnv[i], 1.38);
            // Bounded Rd scale so warm high-Rd voices NEVER inject extra breathy hiss
            const rdBreathScale = 1.0 + 0.16 * clamp(rdArr[i] - 1.06, 0.0, 0.65);
            const breathAmp = oPulse * av * baseBreathGain * glotRefRms * rdBreathScale;
            const bSample = breathBand[i] * brNorm;
            const aSample = airSheenBand[i] * airNorm;
            noiseTerm += breathAmp * bSample;
            if (principles.openPhaseBreath) {
                epiBreathTerm = oPulse * av * epiAirGain * glotRefRms * rdBreathScale * bSample;
                hfAirTerm =
                    oPulse *
                        av *
                        hfAirGain *
                        glotRefRms *
                        rdBreathScale *
                        (0.3 * bSample + 0.7 * aSample);
            }
        }
        if (ah > 1e-4) {
            const uBoost = 1.0 + 0.42 * clamp((uF2Ref - f2Arr[i]) / uF2Span, 0.0, 1.0);
            const iTame = 1.0 - 0.22 * clamp((f2Arr[i] - iF2Ref) / (700.0 * invVt), 0.0, 1.0);
            // Vocal-fold adduction suppresses residual closed-phase AH leak inside full modal vowels
            const adductFrac = clamp((av - 0.35) / 0.45, 0.0, 1.0);
            const adductGate = (1.0 - 0.65 * adductFrac) * (1.0 - 0.55 * adductFrac * (1.0 - openEnv[i]));
            const ahAmp = ah * 0.4 * uBoost * iTame * glotRefRms * adductGate;
            noiseTerm += ahAmp * aspNoise[i] * aspNorm;
            epiBreathTerm += ahAmp * 0.04 * breathBand[i] * brNorm;
            hfAirTerm += ahAmp * 0.03 * airSheenBand[i] * airNorm;
        }
        tractIn[i] = gCur * chestBody + gDiff * hpcDrive + noiseTerm;
        // Parallel Epilaryngeal & Formant-Coherent Presence Excitation (2.1 - 4.8 kHz):
        // >95% pure smooth harmonics + feather-light peak-open-gated vocal air
        const closeComp = 0.62 +
            0.48 * clamp((f1EqPivot - f1Arr[i]) / (240.0 * invVt), 0.0, 1.0) +
            0.3 * clamp((uF2Ref - f2Arr[i]) / uF2Span, 0.0, 1.0);
        epilarynxIn[i] = oralW * closeComp * (0.965 * gRadSmooth + epiBreathTerm);
        // Silky High-Frequency Harmonic Sheen & Delicate Air (4.0 - 11.6 kHz)
        const lipOpen = oralW * (0.6 + 0.4 * clamp((f1Arr[i] - 220.0 * invVt) / (520.0 * invVt), 0.0, 1.0));
        hfCrossIn[i] = lipOpen * (0.965 * gRadSmooth + hfAirTerm);
    }
    // 5. Cascade Continuous Vocal Tract (F1..F6/F7 + Dynamic Pole-Zero Branches)
    const bufA = new Float64Array(n);
    const bufB = new Float64Array(n);
    const deltaBw1 = principles.openPhaseBreath ? 56.0 : 0.0;
    const deltaBw2 = principles.openPhaseBreath ? 25.0 : 0.0;
    const deltaBw3 = principles.openPhaseBreath ? 12.0 : 0.0;
    runNormalFormResonator(tractIn, f1TractArr, bw1Base, sr, bufA, openEnv, avArr, deltaBw1);
    runNormalFormResonator(bufA, f2Arr, bw2Base, sr, bufB, openEnv, avArr, deltaBw2);
    runNormalFormResonator(bufB, f3Arr, bw3Arr, sr, bufA, openEnv, avArr, deltaBw3);
    runNormalFormResonator(bufA, f4Arr, bw4Arr, sr, bufB);
    let sig = bufB;
    let alt = bufA;
    // Persona-scaled upper hypopharyngeal & vocal-tract formants (F5, F6, F7)
    const f5Base = (voice === 'male' ? 4460.0 : 5080.0) * highInvVt;
    if (f5Base < 0.425 * sr) {
        const f5Arr = new Float64Array(n);
        const f4Ref = (voice === 'male' ? 3520.0 : 4100.0) * highInvVt;
        for (let i = 0; i < n; i++) {
            f5Arr[i] = clamp(f5Base + 0.52 * (f4Arr[i] - f4Ref), 3550.0, 0.435 * sr);
        }
        runNormalFormResonator(sig, f5Arr, voice === 'male' ? 335.0 : 380.0, sr, alt);
        const tmp = sig;
        sig = alt;
        alt = tmp;
    }
    const fixedHighFormants = voice === 'male'
        ? sr > 32000
            ? [
                [5620 * highInvVt, 480],
                [6820 * highInvVt, 640],
            ]
            : [[5620 * highInvVt, 460]]
        : sr > 32000
            ? [
                [6380 * highInvVt, 535],
                [7720 * highInvVt, 700],
            ]
            : [[6380 * highInvVt, 510]];
    for (let hIdx = 0; hIdx < fixedHighFormants.length; hIdx++) {
        const [hf, hbw] = fixedHighFormants[hIdx];
        if (hf < 0.425 * sr) {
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
        const nasScale = invVt * profile.formantScale[0];
        const nasAnchorF = (voice === 'male' ? 460.0 : 500.0) * nasScale;
        const nasAnchorBW = voice === 'male' ? 122.0 : 132.0;
        const nasPoleF = (voice === 'male' ? 255.0 : 290.0) * nasScale;
        const nasPoleBW = voice === 'male' ? 114.0 : 124.0;
        const nasZeroBW = voice === 'male' ? 136.0 : 148.0;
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
        const latScale = invVt * profile.formantScale[2];
        const latAnchorF = (voice === 'male' ? 2350.0 : 2680.0) * latScale;
        const latAnchorBW = voice === 'male' ? 150.0 : 170.0;
        const latPoleF = (voice === 'male' ? 2680.0 : 3080.0) * latScale;
        const latPoleBW = voice === 'male' ? 124.0 : 140.0;
        const latZeroF = (voice === 'male' ? 2040.0 : 2260.0) * latScale;
        const latZeroBW = voice === 'male' ? 126.0 : 142.0;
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
    // Persona-scaled Piriform Fossa physiological high-frequency notch (Dang & Honda 1996)
    if (principles.piriformNotch) {
        const pfZero = (voice === 'male' ? 4420.0 : 4880.0) * highInvVt;
        const pfPole = (voice === 'male' ? 5060.0 : 5560.0) * highInvVt;
        if (pfPole < 0.45 * sr) {
            runPoleZeroBranch(sig, pfPole, 470.0, pfZero, 405.0, sr, scratchA, alt);
            const tmp = sig;
            sig = alt;
            alt = tmp;
        }
    }
    // Open, Natural Lip-Radiation & Anti-Boxy Flesh-Cavity Contour (wide Q avoids fixed-filter ringing):
    const lowContourScale = invVt * profile.formantScale[0];
    const extraChestMudTrim = chestMul > 1.05
        ? -1.3 * (chestMul - 1.05) * 8.0
        : chestMul < 0.95
            ? -0.95 * (0.95 - chestMul) * 10.0
            : 0.0;
    const boxF = (voice === 'male' ? 450.0 : 525.0) * lowContourScale;
    runBiquad(sig, biquadCoeffsPeakEQ(boxF, sr, (voice === 'male' ? -4.5 : -4.6) + clamp(extraChestMudTrim, -1.5, 0.0), 0.72), sig);
    const tubeF = (voice === 'male' ? 685.0 : 775.0) * lowContourScale;
    runBiquad(sig, biquadCoeffsPeakEQ(tubeF, sr, voice === 'male' ? -1.85 : -1.95, 0.96), sig);
    // Sub-220 Hz fundamental chest body contour ("厚而不闷" for warm/deep personas, agile for bright)
    const chestWarmthDb = clamp((chestMul - 1.0) * 8.0, -1.6, 2.1);
    if (Math.abs(chestWarmthDb) > 0.08) {
        const chestF = (voice === 'male' ? 132.0 : 205.0) * clamp(profile.f0Scale, 0.8, 1.18);
        runBiquad(sig, biquadCoeffsPeakEQ(chestF, sr, chestWarmthDb, 0.72), sig);
    }
    const openProjF = (voice === 'male' ? 1050.0 : 1185.0) * invVt * profile.formantScale[1];
    runBiquad(sig, biquadCoeffsPeakEQ(openProjF, sr, voice === 'male' ? 1.5 : 1.45, 0.74), sig);
    // Broad pharyngeal projection (wide Q=0.60 eliminates narrow 1.8 kHz horn coloration)
    if (voice === 'male' && 1780.0 * highInvVt < 0.42 * sr) {
        runBiquad(sig, biquadCoeffsPeakEQ(1780.0 * highInvVt, sr, 1.55 + 0.25 * presOffsetDb, 0.6), sig);
    }
    const presF = (voice === 'male' ? 2820.0 : 3220.0) * highInvVt;
    if (presF < 0.44 * sr) {
        const presGain = (voice === 'male' ? 2.85 : 2.55) + 0.75 * presOffsetDb;
        runBiquad(sig, biquadCoeffsPeakEQ(presF, sr, presGain, 0.6), sig);
    }
    const shelfF = (voice === 'male' ? 3550.0 : 3860.0) * highInvVt;
    if (shelfF < 0.45 * sr) {
        const shelfGain = (voice === 'male' ? 2.75 : 2.5) + 0.65 * presOffsetDb;
        runBiquad(sig, biquadCoeffsHighShelf(shelfF, sr, shelfGain, 0.62), sig);
    }
    // Mix Harmonic-Dominant Vowel-Coherent Epilaryngeal Presence (2.1 - 4.8 kHz)
    const epiLo = (voice === 'male' ? 2050.0 : 2300.0) * highInvVt;
    if (epiLo < 0.4 * sr) {
        const epiHi = Math.min((voice === 'male' ? 4350.0 : 4800.0) * highInvVt, 0.46 * sr);
        const epiBp = runBandpass(epilarynxIn, epiLo, epiHi, sr, new Float64Array(n), 2, 1);
        const parF3 = new Float64Array(n);
        const parF4 = new Float64Array(n);
        const bw3Par = new Float64Array(n);
        const bw4Par = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            // Wide silky damping (1.66x) blends vowel-coherent harmonics without metallic parallel peaks
            bw3Par[i] = bw3Arr[i] * 1.66;
            bw4Par[i] = bw4Arr[i] * 1.66;
        }
        runNormalFormResonator(epiBp, f3Arr, bw3Par, sr, parF3);
        runNormalFormResonator(epiBp, f4Arr, bw4Par, sr, parF4);
        const epiMix = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            epiMix[i] = 0.55 * parF3[i] + 0.47 * parF4[i];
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
            const presMul = Math.pow(10.0, (0.4 * presOffsetDb) / 20.0);
            const epiTarget = (voice === 'male' ? 0.05 : 0.048) * presMul;
            const epiScale = (Math.sqrt(vSq) / Math.sqrt(eSq)) * epiTarget;
            for (let i = 0; i < n; i++) {
                sig[i] += epiMix[i] * epiScale;
            }
        }
    }
    // Mix Silky Harmonic Sheen & Feather-Light 3D Air Branch (4.0 - 11.6 kHz)
    const hfCutLo = (voice === 'male' ? 3950.0 : 4260.0) * highInvVt;
    if (hfCutLo < 0.425 * sr) {
        const hfCutHi = Math.min(11800.0, 0.482 * sr);
        const hfBranch = runBandpass(hfCrossIn, hfCutLo, hfCutHi, sr, new Float64Array(n), 2, 1);
        const fCrossArr = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            fCrossArr[i] = clamp(f4Arr[i] * 1.38, hfCutLo + 240.0, 0.448 * sr);
        }
        const hfRes = new Float64Array(n);
        runNormalFormResonator(hfBranch, fCrossArr, 1440.0, sr, hfRes);
        const airShelfF = Math.min(6400.0, 0.445 * sr);
        if (airShelfF > hfCutLo + 350.0) {
            runBiquad(hfRes, biquadCoeffsHighShelf(airShelfF, sr, 2.6 + 0.4 * presOffsetDb, 0.62), hfRes);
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
            const sheenMul = Math.pow(10.0, (0.35 * presOffsetDb) / 20.0);
            const hfTarget = (voice === 'male' ? 0.0225 : 0.0215) * sheenMul;
            const hfScaleGain = (Math.sqrt(mainSq) / Math.sqrt(hfSq)) * hfTarget;
            for (let i = 0; i < n; i++) {
                sig[i] += hfRes[i] * hfScaleGain;
            }
        }
    }
    runBiquad(sig, biquadCoeffsLPF(Math.min(16200.0, 0.48 * sr), sr, 0.68), sig);
    // 6. Strictly Occlusion-Gated Neck-Wall Murmur Radiation
    const ug = new Float64Array(n);
    const ugDecay = Math.exp((-TWO_PI * 113.2) / sr);
    let ugState = 0.0;
    for (let i = 0; i < n; i++) {
        ugState = glottal[i] + ugDecay * ugState;
        ug[i] = ugState;
    }
    const murScale = clamp(profile.f0Scale, 0.8, 1.16);
    const murmurBP = voice === 'male'
        ? runBandpass(ug, 70.0 * murScale, 235.0 * murScale, sr, ug)
        : runBandpass(ug, 128.0 * murScale, 390.0 * murScale, sr, ug);
    let tractSq = 0.0;
    let murSq = 0.0;
    for (let i = 0; i < n; i++) {
        tractSq += sig[i] * sig[i];
        murSq += murmurBP[i] * murmurBP[i];
    }
    const murmurScale = murSq > 1e-12 && tractSq > 1e-12
        ? (Math.sqrt(tractSq / n) / Math.sqrt(murSq / n)) * 0.031 * Math.sqrt(chestMul)
        : 0.0;
    const rawClosureMask = buildClosureMask(plan.stopClosures, n, sr);
    const voicedBody = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const cm = rawClosureMask[i];
        const vs = vStopArr[i];
        const oralGain = cm > 0.0 && vs > 0.05 ? 1.0 - 0.985 * cm : 1.0;
        const occBoost = 5.5 * wNasArr[i] + 1.95 * wLatArr[i] + 3.4 * vs;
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
    }, profile);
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
