/**
 * klatt-lf-synth — Unified Klatt-LF Source-Tract Physical DSP Synthesis Kernel (v0.3.1)
 *
 * Absorbs `chdh/klatt-syn` / `klsyn88` physical purity & same-mouth continuity onto
 * 4x-oversampled Fant LF biomechanics:
 *  1. Pitch-synchronous parameter latching (`periodBoundary`) across tilt, pole-zero,
 *     cascade (`F1..F6`), and parallel (`-F2..F6`) resonators with `klsyn88` / Fujisaki
 *     downward-jump energy conservation.
 *  2. Zero post-cascade fixed biquad PeakEQ coloration, zero parallel comb branches,
 *     zero early-reflection comb echoes, and zero `12.7 ms` consonant slapback delay.
 *  3. Exact Klatt `LpFilter1(3000 Hz)` unity-DC dynamic spectral tilt + sample-rate-invariant
 *     `LpNoiseSource` aerodynamic turbulence + 50% glottal-cycle modulation (`glottalMod50`)
 *     + Fant (1997) smooth open-glottis `B1/B2` tracheal damping.
 *  4. Same-mouth live coarticulated Klatt parallel formant bank (`-F2..F6 + AB`) + smooth
 *     `-48 dB` oral-cascade stop-closure attenuation + static whole-utterance RMS normalization.
 */

import { LpNoiseSource, generateGaussianNoise, generateGlottalSource } from './glottalLf.js';
import { buildClosureMask, runMasteringChain } from './mastering.js';
import {
  TWO_PI,
  biquadCoeffsLPF,
  clamp,
  runBandpass,
  runBiquad,
  runKlattTiltFilter,
  runNormalFormResonator,
  runPoleZeroBranch,
} from './resonators.js';
import { buildLandmarkMask, gaussianSmooth3Pass, makeDualScaleTrack, pchipEval } from './trajectory.js';
import type {
  PhoneticsPrinciples,
  SynthesisCurves,
  SynthesisKnot,
  SynthesisOutput,
  SynthesisPlan,
  SynthesizePlanOptions,
} from './types.js';
import {
  SUPPORTED_VOICES,
  VOICE_PROFILES,
  isSupportedVoice,
  resolveVoiceGender,
  resolveVoiceProfile,
} from './voices.js';

export {
  SUPPORTED_VOICES,
  VOICE_PROFILES,
  isSupportedVoice,
  resolveVoiceProfile,
  resolveVoiceGender,
};
export type {
  PhoneticsVoice,
  VoiceGender,
  VoiceProfile,
  PhoneticsPrinciples,
  SynthesisKnot,
  StopClosureInterval,
  SynthesisPlan,
  SynthesisCurves,
  SynthesisOutput,
  SynthesizePlanOptions,
  NumericSignal,
  TrajectoryMode,
  BiquadCoeffs,
  GlottalSourceParams,
  GlottalSourceOutput,
  ParallelTractTracks,
  ConsonantDescriptor,
  MasteringChainParams,
} from './types.js';

export { runNormalFormResonator, runPoleZeroBranch, runKlattTiltFilter };

export const DEFAULT_PRINCIPLES: Readonly<PhoneticsPrinciples> = Object.freeze({
  openPhaseBreath: true,
  fastLandmarks: true,
  piriformNotch: true,
  unvoicedPostMix: false,
  eddyFlutter: true,
  allPassPhase: false,
});

export const MAX_SYNTH_DURATION_SEC = 25.0;

export function synthesizeFromPlan(
  plan: SynthesisPlan,
  options: SynthesizePlanOptions = {}
): SynthesisOutput {
  const rawSr = Number(options.sampleRate);
  const sr = Math.round(clamp(Number.isFinite(rawSr) ? rawSr : 44100, 16000, 96000));
  const rawOs = Number(options.oversample);
  const oversample = Math.round(clamp(Number.isFinite(rawOs) ? rawOs : 4, 2, 8));
  const principles: PhoneticsPrinciples = {
    ...DEFAULT_PRINCIPLES,
    ...(options.principles || {}),
  };

  const rawMaxDur = Number(options.maxDurationSec);
  const maxDur =
    Number.isFinite(rawMaxDur) && rawMaxDur > 0.05
      ? clamp(rawMaxDur, 0.1, 300.0)
      : MAX_SYNTH_DURATION_SEC;
  const rawDuration = Number(plan.duration);
  const duration = clamp(
    Number.isFinite(rawDuration) ? rawDuration : 0.5,
    0.05,
    maxDur
  );
  const n = Math.max(64, Math.round(duration * sr));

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
  const f0Ref =
    Number.isFinite(rawF0Ref) && rawF0Ref > 0 ? clamp(rawF0Ref, 48.0, 1180.0) : defaultF0Ref;
  const seed = (plan.seed ?? 202604) | 0;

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

  const rawKnots: SynthesisKnot[] =
    Array.isArray(plan.knots) && plan.knots.length > 0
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

  const knots: SynthesisKnot[] = [];
  for (let i = 0; i < rawKnots.length; i++) {
    const k = rawKnots[i];
    if (knots.length > 0 && k.t - knots[knots.length - 1].t < 1e-5) {
      knots[knots.length - 1] = k;
    } else {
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

  const validNum = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;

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

  const f0Arr =
    typeof plan.pitchSmoothSec === 'number' && Number.isFinite(plan.pitchSmoothSec)
      ? gaussianSmooth3Pass(
          pchipEval(ts, kF0, n, sr),
          clamp(plan.pitchSmoothSec, 0.0008, 0.05) * sr,
          scratchA,
          scratchB
        )
      : makeDualScaleTrack(ts, kF0, n, sr, lmMask, false, scratchA, scratchB, 'pitch');
  const avArr = makeDualScaleTrack(
    ts,
    kAV,
    n,
    sr,
    lmMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'source'
  );
  const rdArr = makeDualScaleTrack(
    ts,
    kRd,
    n,
    sr,
    lmMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'source'
  );
  const ahArr = makeDualScaleTrack(
    ts,
    kAH,
    n,
    sr,
    lmMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'fast'
  );
  const wNasArr = makeDualScaleTrack(
    ts,
    kWNas,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'formant'
  );
  const nasZArr = makeDualScaleTrack(
    ts,
    kNasZ,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'formant'
  );
  const wLatArr = makeDualScaleTrack(
    ts,
    kWLat,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'formant'
  );
  const vStopArr = makeDualScaleTrack(
    ts,
    kVStop,
    n,
    sr,
    lmMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'fast'
  );
  const creakArr = makeDualScaleTrack(
    ts,
    kCreak,
    n,
    sr,
    lmMask,
    false,
    scratchA,
    scratchB,
    'pitch'
  );

  const f1Arr = makeDualScaleTrack(
    ts,
    kF1,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'formant'
  );
  const f2Arr = makeDualScaleTrack(
    ts,
    kF2,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'formant'
  );
  const f3Arr = makeDualScaleTrack(
    ts,
    kF3,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'formant'
  );
  const f4Arr = makeDualScaleTrack(
    ts,
    kF4,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'formant'
  );
  const bw1Arr = makeDualScaleTrack(
    ts,
    kBW1,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'formant'
  );
  const bw2Arr = makeDualScaleTrack(
    ts,
    kBW2,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'formant'
  );
  const bw3Arr = makeDualScaleTrack(
    ts,
    kBW3,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'formant'
  );
  const bw4Arr = makeDualScaleTrack(
    ts,
    kBW4,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    scratchA,
    scratchB,
    'formant'
  );

  // 2b. Biomechanical Larynx-Height F0 <-> Vocal-Tract Coupling
  if (larynxCoupling > 1e-5 && !plan.disableLarynxCoupling) {
    const dOctRaw = scratchA;
    const invLn2 = 1.0 / Math.LN2;
    for (let i = 0; i < n; i++) {
      const avGate = clamp((avArr[i] - 0.04) / 0.18, 0.0, 1.0);
      if (avGate > 0.0) {
        const f0Safe = clamp(f0Arr[i], 48.0, 1180.0);
        const dOct = clamp(Math.log(f0Safe / f0Ref) * invLn2, -0.6, 0.6);
        dOctRaw[i] = dOct * avGate;
      } else {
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

  // 2c. Live Coarticulated Upper Formants (F5, F6) & Fant (1997) Open-Glottis B1/B2 Damping
  const f1TractArr = new Float64Array(n);
  const f5Arr = new Float64Array(n);
  const f6Arr = new Float64Array(n);
  const bw5Arr = new Float64Array(n);
  const bw6Arr = new Float64Array(n);

  const f5Base = (voice === 'male' ? 4460.0 : 5080.0) * highInvVt;
  const f6Base = (voice === 'male' ? 5620.0 : 6380.0) * highInvVt;
  const f4Ref = (voice === 'male' ? 3480.0 : 3960.0) * highInvVt;
  const bw5Base = voice === 'male' ? 295.0 : 335.0;
  const bw6Base = voice === 'male' ? 430.0 : 480.0;

  const trF1Floor = (voice === 'male' ? 435.0 : 495.0) * invVt * profile.formantScale[0];
  const boxyF1Center = (voice === 'male' ? 515.0 : 560.0) * invVt;
  const boxyF1InvWidth = 1.0 / ((voice === 'male' ? 260.0 : 265.0) * invVt);
  const openJawThr = (voice === 'male' ? 610.0 : 695.0) * invVt * profile.formantScale[0];
  const wallBoxDamp =
    voice === 'male' ? 112.0 * Math.pow(chestMul, 1.8) : chestMul > 1.06 ? 124.0 : 156.0;

  for (let i = 0; i < n; i++) {
    const ah = ahArr[i] > 0.0 ? ahArr[i] : 0.0;
    const wNas = clamp(wNasArr[i], 0.0, 1.0);
    const wLat = clamp(wLatArr[i], 0.0, 1.0);
    const av = clamp(avArr[i], 0.0, 1.2);
    avArr[i] = av;
    wNasArr[i] = wNas;
    wLatArr[i] = wLat;

    const unvoicedW = clamp(1.0 - av * 1.8, 0.0, 1.0);
    const openPull = clamp(ah * 1.15, 0.0, 0.85) * unvoicedW;
    const f1Target = Math.max(f1Arr[i], trF1Floor);
    const f1Eff = f1Arr[i] + openPull * (f1Target - f1Arr[i]);
    f1TractArr[i] = f1Eff;

    const df4 = f4Arr[i] - f4Ref;
    f5Arr[i] = clamp(f5Base + 0.52 * df4, 3500.0, 0.442 * sr);
    f6Arr[i] = clamp(f6Base + 0.42 * (f5Arr[i] - f5Base), 4300.0, 0.448 * sr);

    const boxyDist = (f1Arr[i] - boxyF1Center) * boxyF1InvWidth;
    const wallLoss = Math.exp(-boxyDist * boxyDist);
    const openRadLoss = Math.max(0.0, f1Arr[i] - openJawThr) * 0.28;
    const softEffortBw =
      18.0 * clamp((0.78 - av) / 0.42, 0.0, 1.0) * clamp(av * 4.0, 0.0, 1.0);

    const deltaB1Ah = (voice === 'male' ? 235.0 : 265.0) * clamp(ah, 0.0, 1.15);
    const deltaB2Ah =
      deltaB1Ah * clamp(f1Eff / Math.max(400.0, 2.0 * f2Arr[i]), 0.12, 0.5);

    const palRadLoss =
      (voice === 'male' ? 0.09 : 0.27) *
      Math.max(0.0, f2Arr[i] - (voice === 'male' ? 2350.0 : 1860.0));
    bw1Arr[i] += wallBoxDamp * wallLoss + openRadLoss + softEffortBw + 92.0 * wNas + deltaB1Ah;
    bw2Arr[i] +=
      15.0 * wallLoss +
      0.65 * openRadLoss +
      palRadLoss +
      0.55 * softEffortBw +
      56.0 * wNas +
      deltaB2Ah;
    bw3Arr[i] += 0.45 * palRadLoss + 42.0 * wNas + 0.46 * deltaB1Ah;
    bw4Arr[i] += 36.0 * wNas + 0.58 * deltaB1Ah;
    bw5Arr[i] = bw5Base + 0.52 * deltaB1Ah;
    bw6Arr[i] = bw6Base + 0.62 * deltaB1Ah;
  }

  // 3. 4x Oversampled Continuous-Phase Fant LF Glottal Source + Exact `periodBoundary`
  const { glottal, openEnv, periodBoundary, glottalMod50 } = generateGlottalSource({
    f0Arr,
    avArr,
    rdArr,
    creakArr,
    f0Ref,
    sr,
    oversample,
    seed,
  });

  // 4. Physical Glottal Source Shaping:
  let glotActSq = 0.0;
  let glotActCnt = 0;
  for (let i = 0; i < n; i++) {
    if (avArr[i] > 0.25) {
      glotActSq += glottal[i] * glottal[i];
      glotActCnt++;
    }
  }
  const glotRefRms = glotActCnt > 0 ? Math.sqrt(glotActSq / glotActCnt) : 0.22;

  const chestSub = runBiquad(
    glottal,
    biquadCoeffsLPF(voice === 'male' ? 255.0 : 265.0, sr, Math.SQRT1_2),
    new Float64Array(n)
  );
  const chestWeight = voice === 'male' ? 0.93 : 0.81;
  const chestSubGain = clamp(
    (chestMul - (voice === 'male' ? 0.98 : 0.86)) * (voice === 'male' ? 2.4 : 1.38),
    -0.08,
    voice === 'male' ? 0.55 : 0.30
  );

  const zDir = Math.exp((-TWO_PI * 255.0) / sr);
  const dirBase = (voice === 'male' ? 3.25 : 2.72) * Math.pow(sr / 24000.0, 0.85);

  const voicedPreTilt = new Float64Array(n);
  let prevGlot = 0.0;
  for (let i = 0; i < n; i++) {
    const g = glottal[i];
    const gDir = g - zDir * prevGlot;
    prevGlot = g;

    const nonOral = Math.max(wNasArr[i], 0.8 * wLatArr[i], vStopArr[i]);
    const oralW = clamp(1.0 - 1.15 * nonOral, 0.0, 1.0);
    voicedPreTilt[i] = g * chestWeight + chestSubGain * chestSub[i] + oralW * dirBase * gDir;
  }

  const avSlow = runBiquad(avArr, biquadCoeffsLPF(2.6, sr), new Float64Array(n));
  const tiltDbArr = new Float64Array(n);
  const baseTiltDb = (voice === 'male' ? 1.15 : 1.56) - 0.85 * presOffsetDb;

  for (let i = 0; i < n; i++) {
    const av = avArr[i];
    const decresc = clamp((avSlow[i] - av - 0.01) / 0.14, 0.0, 1.0);
    const effortBrighten = av > 0.82 ? -1.15 * clamp((av - 0.82) / 0.15, 0.0, 1.0) : 0.0;
    const lowEffortSoft = 2.25 * clamp((0.68 - av) / 0.34, 0.0, 1.0) + 1.35 * decresc;
    const rdTilt = 1.45 * clamp(rdArr[i] - defModalRd, -0.25, 0.85);
    tiltDbArr[i] = clamp(baseTiltDb + effortBrighten + lowEffortSoft + rdTilt, 0.1, 16.0);
  }

  const voicedTilted = runKlattTiltFilter(
    voicedPreTilt,
    tiltDbArr,
    sr,
    new Float64Array(n),
    periodBoundary
  );

  let vtActSq = 0.0;
  let vtActCnt = 0;
  for (let i = 0; i < n; i++) {
    if (avArr[i] > 0.25) {
      vtActSq += voicedTilted[i] * voicedTilted[i];
      vtActCnt++;
    }
  }
  const srcRefRms = vtActCnt > 0 ? Math.sqrt(vtActSq / vtActCnt) : glotRefRms * 1.8;

  const rawBreath = generateGaussianNoise(n, seed ^ 0x510e527f);
  const breathBand = runBandpass(rawBreath, 2300.0, Math.min(7600.0, 0.465 * sr), sr, rawBreath, 2, 1);
  let brSq = 0.0;
  for (let i = 0; i < n; i++) brSq += breathBand[i] * breathBand[i];
  const brNorm = brSq > 1e-12 ? 1.0 / Math.sqrt(brSq / n) : 0.0;
  const openBreathGain = principles.openPhaseBreath
    ? voice === 'male'
      ? 0.0056
      : 0.0063
    : 0.0009;

  // Klatt `LpNoiseSource` aerodynamic aspiration (`AH`) directly into live cascade vocal tract
  const aspLpSource = new LpNoiseSource(sr, seed ^ 0x6a09e667);
  const aspRaw = aspLpSource.fill(new Float64Array(n));
  {
    let axPrev = 0.0;
    for (let i = 0; i < n; i++) {
      const ax = aspRaw[i];
      aspRaw[i] = ax + 0.85 * dirBase * (ax - zDir * axPrev);
      axPrev = ax;
    }
  }
  runBiquad(aspRaw, biquadCoeffsLPF(Math.min(7600.0, 0.46 * sr), sr), aspRaw);
  let aspSq = 0.0;
  for (let i = 0; i < n; i++) aspSq += aspRaw[i] * aspRaw[i];
  const aspNorm = aspSq > 1e-12 ? 1.0 / Math.sqrt(aspSq / n) : 0.0;

  const tractIn = new Float64Array(n);
  const f1RefCascade = (voice === 'male' ? 480.0 : 545.0) * invVt * profile.formantScale[0];
  for (let i = 0; i < n; i++) {
    const av = avArr[i];
    const ah = ahArr[i];
    let excitation = voicedTilted[i];
    const wideOpenAtten =
      f1TractArr[i] > 800.0 ? 1.0 / (1.0 + 0.0028 * (f1TractArr[i] - 800.0)) : 1.0;
    const f1ScaleComp =
      Math.pow(clamp(f1RefCascade / Math.max(210.0, f1TractArr[i]), 0.56, 1.85), 0.08) *
      wideOpenAtten;
    excitation *= f1ScaleComp;

    if (av > 1e-3 && openEnv[i] > 0.0) {
      const oPulse = Math.pow(openEnv[i], 1.38);
      const rdScale = 1.0 + 0.14 * clamp(rdArr[i] - 1.06, 0.0, 0.6);
      excitation +=
        oPulse * av * openBreathGain * srcRefRms * rdScale * f1ScaleComp * breathBand[i] * brNorm;
    }

    if (ah > 1e-4) {
      const adductFrac = clamp((av - 0.24) / 0.38, 0.0, 1.0);
      const adductGate = 1.0 - 0.985 * adductFrac;
      const ahScale = ah * 0.42 * srcRefRms * adductGate * f1ScaleComp * glottalMod50[i];
      excitation += ahScale * aspRaw[i] * aspNorm;
    }

    tractIn[i] = excitation;
  }

  // 5. State-Continuous Pitch-Synchronous Cascade Vocal Tract (`FNZ -> FNP -> Lat -> F1..F6 -> Piriform`)
  const bufA = new Float64Array(n);
  const bufB = new Float64Array(n);
  let sig: Float64Array = tractIn;
  let alt: Float64Array = bufA;

  // 5a. State-continuous Nasal Pole-Zero Branch (`FNZ == FNP` exact cancellation when `wNas == 0`)
  {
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
    runPoleZeroBranch(sig, fpArr, bwpArr, fzArr, bwzArr, sr, scratchA, alt, periodBoundary);
    for (let i = 0; i < n; i++) {
      alt[i] *= 1.0 - 0.18 * wNasArr[i];
    }
    sig = alt;
    alt = bufB;
  }

  // 5b. State-continuous Lateral Pole-Zero Branch (`FZ == FP` exact cancellation when `wLat == 0`)
  {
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
    runPoleZeroBranch(sig, fpArr, bwpArr, fzArr, bwzArr, sr, scratchA, alt, periodBoundary);
    for (let i = 0; i < n; i++) {
      alt[i] *= 1.0 - 0.14 * wLatArr[i];
    }
    const nextAlt = sig === tractIn ? bufA : sig;
    sig = alt;
    alt = nextAlt;
  }

  // 5c. Unity-DC Oral Formant Cascade (F1 -> F2 -> F3 -> F4 -> F5 -> F6) latched at `periodBoundary`
  const deltaBw1 = principles.openPhaseBreath ? 32.0 : 0.0;
  const deltaBw2 = principles.openPhaseBreath ? 24.0 : 0.0;
  const deltaBw3 = principles.openPhaseBreath ? 10.0 : 0.0;

  runNormalFormResonator(
    sig,
    f1TractArr,
    bw1Arr,
    sr,
    alt,
    openEnv,
    avArr,
    deltaBw1,
    periodBoundary
  );
  {
    const tmp = sig;
    sig = alt;
    alt = tmp;
  }

  runNormalFormResonator(sig, f2Arr, bw2Arr, sr, alt, openEnv, avArr, deltaBw2, periodBoundary);
  {
    const tmp = sig;
    sig = alt;
    alt = tmp;
  }

  runNormalFormResonator(sig, f3Arr, bw3Arr, sr, alt, openEnv, avArr, deltaBw3, periodBoundary);
  {
    const tmp = sig;
    sig = alt;
    alt = tmp;
  }

  runNormalFormResonator(sig, f4Arr, bw4Arr, sr, alt, null, null, 0.0, periodBoundary);
  {
    const tmp = sig;
    sig = alt;
    alt = tmp;
  }

  if (f5Base < 0.435 * sr) {
    runNormalFormResonator(sig, f5Arr, bw5Arr, sr, alt, null, null, 0.0, periodBoundary);
    const tmp = sig;
    sig = alt;
    alt = tmp;
  }

  if (f6Base < 0.442 * sr) {
    runNormalFormResonator(sig, f6Arr, bw6Arr, sr, alt, null, null, 0.0, periodBoundary);
    const tmp = sig;
    sig = alt;
    alt = tmp;
  }

  // 5d. Anatomical Piriform Fossa Antiresonance (~4.35 / 4.85 kHz)
  if (principles.piriformNotch) {
    const pirZeroF = (voice === 'male' ? 4360.0 : 4860.0) * highInvVt;
    if (pirZeroF < 0.425 * sr) {
      const pirPoleF = pirZeroF * 0.90;
      runPoleZeroBranch(
        sig,
        pirPoleF,
        voice === 'male' ? 340.0 : 380.0,
        pirZeroF,
        voice === 'male' ? 280.0 : 310.0,
        sr,
        scratchA,
        alt,
        periodBoundary
      );
      const tmp = sig;
      sig = alt;
      alt = tmp;
    }
  }

  // 6. Transglottal Neck-Wall Murmur & Smooth dB-Domain Oral Stop-Closure Attenuation (-48 dB)
  const ug = new Float64Array(n);
  const ugDecay = Math.exp((-TWO_PI * 113.2) / sr);
  let ugState = 0.0;
  for (let i = 0; i < n; i++) {
    ugState = glottal[i] + ugDecay * ugState;
    ug[i] = ugState;
  }
  const murScale = clamp(profile.f0Scale, 0.8, 1.16);
  const murmurBP =
    voice === 'male'
      ? runBandpass(ug, 70.0 * murScale, 235.0 * murScale, sr, ug)
      : runBandpass(ug, 128.0 * murScale, 390.0 * murScale, sr, ug);

  let tractSq = 0.0;
  let murSq = 0.0;
  for (let i = 0; i < n; i++) {
    tractSq += sig[i] * sig[i];
    murSq += murmurBP[i] * murmurBP[i];
  }
  const murmurScale =
    murSq > 1e-12 && tractSq > 1e-12
      ? (Math.sqrt(tractSq / n) / Math.sqrt(murSq / n)) * 0.031 * Math.sqrt(chestMul)
      : 0.0;

  const rawClosureMask = buildClosureMask(plan.stopClosures, n, sr);
  const voicedBody = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const cm = rawClosureMask[i];
    const vs = vStopArr[i];
    // Smooth -48 dB dB-domain oral-tract attenuation during stop closure (strictly BEFORE parallel bursts!)
    const oralClosureGain = cm > 0.0 ? Math.pow(10.0, (-48.0 * cm) / 20.0) : 1.0;
    const occBoost = 5.5 * wNasArr[i] + 1.95 * wLatArr[i] + 3.6 * vs;
    voicedBody[i] =
      sig[i] * oralClosureGain + (occBoost > 1e-3 ? murmurBP[i] * murmurScale * occBoost : 0.0);
  }

  // 7. Zero-Coloration Klatt Output Reconstruction & Static Utterance RMS Normalization
  const out = runMasteringChain(
    {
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
      tractTracks: {
        f2Arr,
        f3Arr,
        f4Arr,
        f5Arr,
        f6Arr,
        bw2Arr,
        bw3Arr,
        bw4Arr,
        bw5Arr,
        bw6Arr,
        periodBoundary,
        glottalMod50,
        avArr,
      },
    },
    profile
  );

  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = out[i];
    pcm[i] = Number.isFinite(v) ? v : 0.0;
  }

  const stepSec = 0.005;
  const numPts = Math.max(2, Math.floor(duration / stepSec) + 1);
  const times = new Array<number>(numPts);
  const f0Curve = new Array<number>(numPts);
  const f1Curve = new Array<number>(numPts);
  const f2Curve = new Array<number>(numPts);
  const f3Curve = new Array<number>(numPts);

  for (let k = 0; k < numPts; k++) {
    const t = Math.min(duration, k * stepSec);
    const idx = Math.min(n - 1, Math.round(t * sr));
    times[k] = Number(t.toFixed(4));
    f0Curve[k] = avArr[idx] > 0.08 ? Number(f0Arr[idx].toFixed(2)) : 0;
    f1Curve[k] = Number(f1Arr[idx].toFixed(1));
    f2Curve[k] = Number(f2Arr[idx].toFixed(1));
    f3Curve[k] = Number(f3Arr[idx].toFixed(1));
  }

  const curves: SynthesisCurves = {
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
