/**
 * klatt-lf-synth — Unified Klatt-LF Source-Tract Physical DSP Synthesis Kernel (v0.5.1 Route 2)
 *
 * Absorbs `chdh/klatt-syn` / `klsyn88` physical purity & same-mouth continuity onto
 * streaming-block 4x-oversampled Fant LF biomechanics + GCI-locked mucosal residual &
 * 64-tap zero-latency minimum-phase anatomical cavity micro-resonance FIR:
 *  1. Pitch-synchronous parameter latching (`periodBoundary`) across tilt, pole-zero,
 *     cascade (`F1..F6`), and parallel (`-F2..F6`) resonators with `klsyn88` / Fujisaki
 *     downward-jump energy conservation and silent-span fast-paths (`< 1e-11`).
 *  2. GCI-phase-locked `H_3..H_{28}` glottal mucosal micro-residual wavetable (`u_gci = 0.60`),
 *     64-tap causal minimum-phase anatomical cavity micro-resonance + studio air FIR,
 *     and C^infinity 1/f physiological laryngeal micro-flutter.
 *  3. Exact Klatt `LpFilter1(3000 Hz)` unity-DC dynamic spectral tilt + sample-rate-invariant
 *     `LpNoiseSource` aerodynamic turbulence + 50% glottal-cycle modulation (`glottalMod50`)
 *     + Fant (1997) smooth open-glottis `B1/B2` tracheal damping.
 *  4. Same-mouth live coarticulated Klatt parallel formant bank (`-F2..F6 + AB`) + smooth
 *     `-48 dB` oral-cascade stop-closure attenuation + static whole-utterance RMS normalization.
 */

import { LpNoiseSource, createPrng, generateGlottalSource } from './glottalLf.js';
import { buildClosureMask, runMasteringChain } from './mastering.js';
import {
  TWO_PI,
  biquadCoeffsHPF,
  biquadCoeffsLPF,
  clamp,
  runBandpass,
  runBiquad,
  runKlattTiltFilter,
  runNormalFormResonator,
  runPoleZeroBranch,
  runWeightedPoleZeroInPlace,
} from './resonators.js';
import { boxBlurPass, buildLandmarkMask } from './trajectory.js';
import type {
  PhoneticsPrinciples,
  SynthesisCurves,
  SynthesisKnot,
  SynthesisOutput,
  SynthesisPlan,
  SynthesizePlanOptions,
  TrajectoryMode,
  VoicePrint,
} from './types.js';
import {
  STUDIO_VOICE_PRINTS,
  VOICE_PRINT_BASE_SR,
  VOICE_PRINT_FIR_TAPS,
  VOICE_PRINT_GCI_PHASE,
  VOICE_PRINT_RESIDUAL_LEN,
  adaptCavityFirToSampleRate,
  adaptVoicePrintCompileOverrides,
  type AdaptedVoicePrintCompileParams,
  extractVoicePrint,
  resolveVoicePrint,
} from './voicePrint.js';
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
  STUDIO_VOICE_PRINTS,
  VOICE_PRINT_BASE_SR,
  VOICE_PRINT_RESIDUAL_LEN,
  VOICE_PRINT_FIR_TAPS,
  VOICE_PRINT_GCI_PHASE,
  extractVoicePrint,
  resolveVoicePrint,
  adaptCavityFirToSampleRate,
  adaptVoicePrintCompileOverrides,
  type AdaptedVoicePrintCompileParams,
};
export type {
  PhoneticsVoice,
  VoiceGender,
  VoiceProfile,
  VoicePrint,
  VoiceSliceInput,
  ExtractVoicePrintOptions,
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

const DSP_FASTPATH_BLOCK = 4096;

function smooth3PassInto(
  src: Float64Array,
  sigmaSamples: number,
  scratchA: Float64Array,
  scratchB: Float64Array,
  out: Float64Array
): Float64Array {
  const n = src.length;
  if (n <= 2 || sigmaSamples < 0.5) {
    if (out !== src) out.set(src);
    return out;
  }
  const r = Math.max(1, Math.round((Math.sqrt(4.0 * sigmaSamples * sigmaSamples + 1.0) - 1.0) * 0.5));
  boxBlurPass(src, scratchA, r);
  boxBlurPass(scratchA, scratchB, r);
  boxBlurPass(scratchB, out, r);
  return out;
}

function pchipEvalInto(
  ts: Float64Array,
  ys: Float64Array,
  numSamples: number,
  sr: number,
  out: Float64Array,
  h: Float64Array,
  delta: Float64Array,
  d: Float64Array
): Float64Array {
  const m = ts.length;
  if (m === 0) {
    out.fill(0.0);
    return out;
  }
  if (m === 1) {
    out.fill(ys[0]);
    return out;
  }

  for (let i = 0; i < m - 1; i++) {
    const dt = Math.max(1e-7, ts[i + 1] - ts[i]);
    h[i] = dt;
    delta[i] = (ys[i + 1] - ys[i]) / dt;
  }

  if (m === 2) {
    d[0] = delta[0];
    d[1] = delta[0];
  } else {
    for (let i = 1; i < m - 1; i++) {
      if (delta[i - 1] * delta[i] <= 0.0) {
        d[i] = 0.0;
      } else {
        const w1 = 2.0 * h[i] + h[i - 1];
        const w2 = h[i] + 2.0 * h[i - 1];
        d[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
      }
    }
    let d0 = ((2.0 * h[0] + h[1]) * delta[0] - h[0] * delta[1]) / (h[0] + h[1]);
    if (d0 * delta[0] <= 0.0) {
      d0 = 0.0;
    } else if (delta[0] * delta[1] < 0.0 && Math.abs(d0) > Math.abs(3.0 * delta[0])) {
      d0 = 3.0 * delta[0];
    }
    d[0] = d0;

    let dn =
      ((2.0 * h[m - 2] + h[m - 3]) * delta[m - 2] - h[m - 2] * delta[m - 3]) /
      (h[m - 2] + h[m - 3]);
    if (dn * delta[m - 2] <= 0.0) {
      dn = 0.0;
    } else if (delta[m - 2] * delta[m - 3] < 0.0 && Math.abs(dn) > Math.abs(3.0 * delta[m - 2])) {
      dn = 3.0 * delta[m - 2];
    }
    d[m - 1] = dn;
  }

  const invSr = 1.0 / sr;
  let seg = 0;
  const tFirst = ts[0];
  const tLast = ts[m - 1];

  for (let i = 0; i < numSamples; i++) {
    const t = i * invSr;
    if (t <= tFirst) {
      out[i] = ys[0];
      continue;
    }
    if (t >= tLast) {
      out[i] = ys[m - 1];
      continue;
    }
    while (seg < m - 2 && t >= ts[seg + 1]) {
      seg++;
    }
    const hi = h[seg];
    const s = (t - ts[seg]) / hi;
    const s2 = s * s;
    const s3 = s2 * s;
    const h00 = 2.0 * s3 - 3.0 * s2 + 1.0;
    const h10 = s3 - 2.0 * s2 + s;
    const h01 = -2.0 * s3 + 3.0 * s2;
    const h11 = s3 - s2;
    out[i] = h00 * ys[seg] + h10 * hi * d[seg] + h01 * ys[seg + 1] + h11 * hi * d[seg + 1];
  }
  return out;
}

function evalDualScaleTrack(
  ts: Float64Array,
  ys: Float64Array,
  numSamples: number,
  sr: number,
  lmMask: Float64Array | null,
  fastLandmarks: boolean,
  rawWork: Float64Array,
  fastWork: Float64Array,
  scratchA: Float64Array,
  scratchB: Float64Array,
  hBuf: Float64Array,
  deltaBuf: Float64Array,
  dBuf: Float64Array,
  mode: TrajectoryMode = 'source'
): Float64Array {
  const out = new Float64Array(numSamples);
  pchipEvalInto(ts, ys, numSamples, sr, rawWork, hBuf, deltaBuf, dBuf);
  if (mode === 'fast') {
    return smooth3PassInto(rawWork, 0.0018 * sr, scratchA, scratchB, out);
  }
  if (mode === 'pitch') {
    return smooth3PassInto(rawWork, 0.0215 * sr, scratchA, scratchB, out);
  }
  if (mode === 'formant') {
    smooth3PassInto(rawWork, 0.0094 * sr, scratchA, scratchB, out);
    if (!fastLandmarks || !lmMask) {
      return out;
    }
    smooth3PassInto(rawWork, 0.0038 * sr, scratchA, scratchB, fastWork);
    for (let i = 0; i < numSamples; i++) {
      const w = 0.66 * lmMask[i];
      out[i] = out[i] * (1.0 - w) + fastWork[i] * w;
    }
    return out;
  }

  smooth3PassInto(rawWork, 0.0108 * sr, scratchA, scratchB, out);
  if (!fastLandmarks || !lmMask) {
    return out;
  }
  smooth3PassInto(rawWork, 0.002 * sr, scratchA, scratchB, fastWork);
  for (let i = 0; i < numSamples; i++) {
    const w = lmMask[i];
    out[i] = out[i] * (1.0 - w) + fastWork[i] * w;
  }
  return out;
}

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
      ? clamp(rawMaxDur, 0.1, 900.0)
      : MAX_SYNTH_DURATION_SEC;
  const rawDuration = Number(plan.duration);
  const duration = clamp(
    Number.isFinite(rawDuration) ? rawDuration : 0.5,
    0.05,
    maxDur
  );
  const n = Math.max(64, Math.round(duration * sr));

  const noiseFloorLinear =
    typeof plan.noiseFloorDb === 'number' && Number.isFinite(plan.noiseFloorDb)
      ? Math.pow(10.0, clamp(plan.noiseFloorDb, -66.0, -20.0) / 20.0)
      : 0.0;
  const allowSilentFastPath = !(noiseFloorLinear > 0.0);

  const profile = resolveVoiceProfile(plan.voice);
  const voice = profile.gender;

  let activeVoicePrint: VoicePrint | null = null;
  if (options.voicePrint === false) {
    activeVoicePrint = null;
  } else if (options.voicePrint) {
    activeVoicePrint = options.voicePrint;
  } else if (options.voiceSlice) {
    activeVoicePrint = resolveVoicePrint(profile.id, options.voiceSlice);
  } else if (plan.voicePrint === false) {
    activeVoicePrint = null;
  } else if (plan.voicePrint) {
    activeVoicePrint = plan.voicePrint;
  } else if (plan.voiceSlice) {
    activeVoicePrint = resolveVoicePrint(profile.id, plan.voiceSlice);
  } else if (principles.studioVoicePrint !== false) {
    activeVoicePrint = STUDIO_VOICE_PRINTS[profile.id];
  }

  const isSinging =
    typeof options.isSinging === 'boolean'
      ? options.isSinging
      : typeof plan.isSinging === 'boolean'
        ? plan.isSinging
        : Boolean(plan.disableLarynxCoupling);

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
  const kTiltDb = new Float64Array(m);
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

  let hasTiltDb = false;
  let hasWNas = false;
  let hasWLat = false;
  let hasCreak = false;

  for (let i = 0; i < m; i++) {
    const k = knots[i];
    ts[i] = k.t;
    kF0[i] = validNum(k.f0, f0Ref);
    kAV[i] = clamp(validNum(k.av, 0.0), 0.0, 1.2);
    kRd[i] = clamp(validNum(k.rd, defModalRd), 0.5, 2.5);
    kAH[i] = clamp(validNum(k.ah, 0.0), 0.0, 1.2);
    kTiltDb[i] = clamp(validNum(k.tiltDb, 0.0), -12.0, 20.0);
    if (Math.abs(kTiltDb[i]) > 1e-6) hasTiltDb = true;
    kWNas[i] = clamp(validNum(k.wNas, 0.0), 0.0, 1.0);
    if (kWNas[i] > 1e-6) hasWNas = true;
    kNasZ[i] = validNum(k.nasZeroHz, defNasZ);
    kWLat[i] = clamp(validNum(k.wLat, 0.0), 0.0, 1.0);
    if (kWLat[i] > 1e-6) hasWLat = true;
    kVStop[i] = clamp(validNum(k.voicedStop, 0.0), 0.0, 1.0);
    kCreak[i] = clamp(validNum(k.creak, 0.0), 0.0, 1.0);
    if (kCreak[i] > 1e-6) hasCreak = true;
    kF1[i] = validNum(k.f1, defF1);
    kF2[i] = validNum(k.f2, defF2);
    kF3[i] = validNum(k.f3, defF3);
    kF4[i] = validNum(k.f4, defF4);
    kBW1[i] = validNum(k.bw1, defBW1);
    kBW2[i] = validNum(k.bw2, defBW2);
    kBW3[i] = validNum(k.bw3, defBW3) * 1.02;
    kBW4[i] = validNum(k.bw4, defBW4) * 1.04;
  }

  // 2. Multi-Scale Articulatory Trajectories (zero transient buffer churn via reusable workspace)
  const scratchA = new Float64Array(n);
  const scratchB = new Float64Array(n);
  let rawWork: Float64Array | null = new Float64Array(n);
  let fastWork: Float64Array | null = new Float64Array(n);
  const pchipH = new Float64Array(Math.max(1, m - 1));
  const pchipDelta = new Float64Array(Math.max(1, m - 1));
  const pchipD = new Float64Array(Math.max(1, m));

  let lmMask = principles.fastLandmarks ? buildLandmarkMask(plan.landmarks, n, sr, 0.014) : null;
  let lmFormantMask = principles.fastLandmarks
    ? buildLandmarkMask(plan.landmarks, n, sr, 0.0085)
    : null;

  const f0Arr =
    typeof plan.pitchSmoothSec === 'number' && Number.isFinite(plan.pitchSmoothSec)
      ? smooth3PassInto(
          pchipEvalInto(ts, kF0, n, sr, rawWork, pchipH, pchipDelta, pchipD),
          clamp(plan.pitchSmoothSec, 0.0008, 0.05) * sr,
          scratchA,
          scratchB,
          new Float64Array(n)
        )
      : evalDualScaleTrack(
          ts,
          kF0,
          n,
          sr,
          lmMask,
          false,
          rawWork,
          fastWork,
          scratchA,
          scratchB,
          pchipH,
          pchipDelta,
          pchipD,
          'pitch'
        );
  const avArr = evalDualScaleTrack(
    ts,
    kAV,
    n,
    sr,
    lmMask,
    principles.fastLandmarks,
    rawWork,
    fastWork,
    scratchA,
    scratchB,
    pchipH,
    pchipDelta,
    pchipD,
    'source'
  );
  let rdArr: Float64Array | null = evalDualScaleTrack(
    ts,
    kRd,
    n,
    sr,
    lmMask,
    principles.fastLandmarks,
    rawWork,
    fastWork,
    scratchA,
    scratchB,
    pchipH,
    pchipDelta,
    pchipD,
    'source'
  );
  let ahArr: Float64Array | null = evalDualScaleTrack(
    ts,
    kAH,
    n,
    sr,
    lmMask,
    principles.fastLandmarks,
    rawWork,
    fastWork,
    scratchA,
    scratchB,
    pchipH,
    pchipDelta,
    pchipD,
    'fast'
  );
  let knotTiltArr: Float64Array | null = hasTiltDb
    ? evalDualScaleTrack(
        ts,
        kTiltDb,
        n,
        sr,
        lmMask,
        false,
        rawWork,
        fastWork,
        scratchA,
        scratchB,
        pchipH,
        pchipDelta,
        pchipD,
        'source'
      )
    : null;
  let wNasArr: Float64Array | null = hasWNas
    ? evalDualScaleTrack(
        ts,
        kWNas,
        n,
        sr,
        lmFormantMask,
        principles.fastLandmarks,
        rawWork,
        fastWork,
        scratchA,
        scratchB,
        pchipH,
        pchipDelta,
        pchipD,
        'formant'
      )
    : null;
  let nasZArr: Float64Array | null = hasWNas
    ? evalDualScaleTrack(
        ts,
        kNasZ,
        n,
        sr,
        lmFormantMask,
        principles.fastLandmarks,
        rawWork,
        fastWork,
        scratchA,
        scratchB,
        pchipH,
        pchipDelta,
        pchipD,
        'formant'
      )
    : null;
  let wLatArr: Float64Array | null = hasWLat
    ? evalDualScaleTrack(
        ts,
        kWLat,
        n,
        sr,
        lmFormantMask,
        principles.fastLandmarks,
        rawWork,
        fastWork,
        scratchA,
        scratchB,
        pchipH,
        pchipDelta,
        pchipD,
        'formant'
      )
    : null;
  const vStopArr = evalDualScaleTrack(
    ts,
    kVStop,
    n,
    sr,
    lmMask,
    principles.fastLandmarks,
    rawWork,
    fastWork,
    scratchA,
    scratchB,
    pchipH,
    pchipDelta,
    pchipD,
    'fast'
  );
  let creakArr: Float64Array | null = hasCreak
    ? evalDualScaleTrack(
        ts,
        kCreak,
        n,
        sr,
        lmMask,
        false,
        rawWork,
        fastWork,
        scratchA,
        scratchB,
        pchipH,
        pchipDelta,
        pchipD,
        'pitch'
      )
    : null;

  const f1Arr = evalDualScaleTrack(
    ts,
    kF1,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    rawWork,
    fastWork,
    scratchA,
    scratchB,
    pchipH,
    pchipDelta,
    pchipD,
    'formant'
  );
  const f2Arr = evalDualScaleTrack(
    ts,
    kF2,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    rawWork,
    fastWork,
    scratchA,
    scratchB,
    pchipH,
    pchipDelta,
    pchipD,
    'formant'
  );
  const f3Arr = evalDualScaleTrack(
    ts,
    kF3,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    rawWork,
    fastWork,
    scratchA,
    scratchB,
    pchipH,
    pchipDelta,
    pchipD,
    'formant'
  );
  const f4Arr = evalDualScaleTrack(
    ts,
    kF4,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    rawWork,
    fastWork,
    scratchA,
    scratchB,
    pchipH,
    pchipDelta,
    pchipD,
    'formant'
  );
  let bw1Arr: Float64Array | null = evalDualScaleTrack(
    ts,
    kBW1,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    rawWork,
    fastWork,
    scratchA,
    scratchB,
    pchipH,
    pchipDelta,
    pchipD,
    'formant'
  );
  const bw2Arr = evalDualScaleTrack(
    ts,
    kBW2,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    rawWork,
    fastWork,
    scratchA,
    scratchB,
    pchipH,
    pchipDelta,
    pchipD,
    'formant'
  );
  const bw3Arr = evalDualScaleTrack(
    ts,
    kBW3,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    rawWork,
    fastWork,
    scratchA,
    scratchB,
    pchipH,
    pchipDelta,
    pchipD,
    'formant'
  );
  const bw4Arr = evalDualScaleTrack(
    ts,
    kBW4,
    n,
    sr,
    lmFormantMask,
    principles.fastLandmarks,
    rawWork,
    fastWork,
    scratchA,
    scratchB,
    pchipH,
    pchipDelta,
    pchipD,
    'formant'
  );

  // Repurpose retired Step-2 workspaces directly into upper-formant tracks (saves ~185 MB!)
  let f1TractArr: Float64Array | null = lmMask ?? new Float64Array(n);
  const f5Arr = lmFormantMask ?? new Float64Array(n);
  const f6Arr = rawWork;
  const bw5Arr = fastWork;
  lmMask = null;
  lmFormantMask = null;
  rawWork = null;
  fastWork = null;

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

  const numBlocks = Math.ceil(n / DSP_FASTPATH_BLOCK);
  const blockMaxAv = new Float32Array(numBlocks);
  const blockMaxAh = new Float32Array(numBlocks);

  for (let i = 0; i < n; i++) {
    const ah = ahArr[i] > 0.0 ? ahArr[i] : 0.0;
    ahArr[i] = ah;
    const wNas = wNasArr ? clamp(wNasArr[i], 0.0, 1.0) : 0.0;
    const wLat = wLatArr ? clamp(wLatArr[i], 0.0, 1.0) : 0.0;
    const av = clamp(avArr[i], 0.0, 1.2);
    avArr[i] = av;
    if (wNasArr) wNasArr[i] = wNas;
    if (wLatArr) wLatArr[i] = wLat;

    const bIdx = (i / DSP_FASTPATH_BLOCK) | 0;
    if (av > blockMaxAv[bIdx]) blockMaxAv[bIdx] = av;
    if (ah > blockMaxAh[bIdx]) blockMaxAh[bIdx] = ah;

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

  // 3. Streaming-Block 4x Oversampled GCI-Locked Hybrid Fant LF Glottal Source
  const {
    glottal: glottalOrMurmur,
    openEnv,
    periodBoundary,
    glottalMod50,
  } = generateGlottalSource({
    f0Arr,
    avArr,
    rdArr,
    creakArr,
    f0Ref,
    sr,
    oversample,
    seed,
    voicePrint: activeVoicePrint,
    isSinging,
  });
  creakArr = null;

  // 4. Physical Glottal Source Shaping
  let glotActSq = 0.0;
  let glotActCnt = 0;
  for (let i = 0; i < n; i++) {
    if (avArr[i] > 0.25) {
      const g = glottalOrMurmur[i];
      glotActSq += g * g;
      glotActCnt++;
    }
  }
  const glotRefRms = glotActCnt > 0 ? Math.sqrt(glotActSq / glotActCnt) : 0.22;

  const chestSub = runBiquad(
    glottalOrMurmur,
    biquadCoeffsLPF(voice === 'male' ? 255.0 : 265.0, sr, Math.SQRT1_2),
    scratchA
  );
  const chestWeight = voice === 'male' ? 0.93 : 0.81;
  const chestSubGain = clamp(
    (chestMul - (voice === 'male' ? 0.98 : 0.86)) * (voice === 'male' ? 2.4 : 1.38),
    -0.08,
    voice === 'male' ? 0.55 : 0.30
  );

  const zDir = Math.exp((-TWO_PI * 255.0) / sr);
  const dirBase = (voice === 'male' ? 3.25 : 2.72) * Math.pow(sr / 24000.0, 0.85);

  const voicedPreTilt = scratchB;
  let prevGlot = 0.0;
  for (let i = 0; i < n; i++) {
    const g = glottalOrMurmur[i];
    const gDir = g - zDir * prevGlot;
    prevGlot = g;

    const nonOral = Math.max(
      wNasArr ? wNasArr[i] : 0.0,
      wLatArr ? 0.8 * wLatArr[i] : 0.0,
      vStopArr[i]
    );
    const oralW = clamp(1.0 - 1.15 * nonOral, 0.0, 1.0);
    voicedPreTilt[i] = g * chestWeight + chestSubGain * chestSub[i] + oralW * dirBase * gDir;
  }

  const ugDecay = Math.exp((-TWO_PI * 113.2) / sr);
  let ugState = 0.0;
  for (let i = 0; i < n; i++) {
    const g = glottalOrMurmur[i];
    if (g === 0.0 && Math.abs(ugState) < 1e-12) {
      ugState = 0.0;
      glottalOrMurmur[i] = 0.0;
    } else {
      ugState = g + ugDecay * ugState;
      glottalOrMurmur[i] = ugState;
    }
  }
  const murScale = clamp(profile.f0Scale, 0.8, 1.16);
  let murmurBP: Float64Array | null =
    voice === 'male'
      ? runBandpass(glottalOrMurmur, 70.0 * murScale, 235.0 * murScale, sr, glottalOrMurmur)
      : runBandpass(glottalOrMurmur, 128.0 * murScale, 390.0 * murScale, sr, glottalOrMurmur);

  runBiquad(avArr, biquadCoeffsLPF(2.6, sr), scratchA);
  const tiltDbArr = scratchA;
  const baseTiltDb = (voice === 'male' ? 1.15 : 1.56) - 0.85 * presOffsetDb;
  for (let i = 0; i < n; i++) {
    const av = avArr[i];
    const decresc = clamp((tiltDbArr[i] - av - 0.01) / 0.14, 0.0, 1.0);
    const effortBrighten = av > 0.82 ? -1.15 * clamp((av - 0.82) / 0.15, 0.0, 1.0) : 0.0;
    const lowEffortSoft = 2.25 * clamp((0.68 - av) / 0.34, 0.0, 1.0) + 1.35 * decresc;
    const rdTilt = 1.45 * clamp(rdArr[i] - defModalRd, -0.25, 0.85);
    const knotTilt = knotTiltArr !== null ? 0.40 * knotTiltArr[i] : 0.0;
    tiltDbArr[i] = clamp(
      baseTiltDb + effortBrighten + lowEffortSoft + rdTilt + knotTilt,
      0.1,
      16.0
    );
  }
  knotTiltArr = null;

  const sig = new Float64Array(n);
  runKlattTiltFilter(voicedPreTilt, tiltDbArr, sr, sig, periodBoundary);

  let vtActSq = 0.0;
  let vtActCnt = 0;
  for (let i = 0; i < n; i++) {
    if (avArr[i] > 0.25) {
      vtActSq += sig[i] * sig[i];
      vtActCnt++;
    }
  }
  const srcRefRms = vtActCnt > 0 ? Math.sqrt(vtActSq / vtActCnt) : glotRefRms * 1.8;

  const breathBand = scratchA;
  const breathAirTrim = activeVoicePrint ? 0.82 : 1.0;
  const openBreathGain =
    (principles.openPhaseBreath ? (voice === 'male' ? 0.0056 : 0.0063) : 0.0009) * breathAirTrim;
  let brNorm = 0.0;
  {
    const brRand = createPrng(seed ^ 0x510e527f);
    const hpC = biquadCoeffsHPF(clamp(2300.0, 15, 0.445 * sr), sr, 0.7071);
    const lpC = biquadCoeffsLPF(clamp(Math.min(7600.0, 0.465 * sr), 2340.0, 0.482 * sr), sr, 0.7071);
    let h1z1 = 0.0;
    let h1z2 = 0.0;
    let h2z1 = 0.0;
    let h2z2 = 0.0;
    let lpz1 = 0.0;
    let lpz2 = 0.0;
    let brSq = 0.0;
    let brCnt = 0;

    for (let b = 0; b < numBlocks; b++) {
      const bStart = b * DSP_FASTPATH_BLOCK;
      const bEnd = Math.min(n, bStart + DSP_FASTPATH_BLOCK);
      const needBlock =
        !allowSilentFastPath ||
        blockMaxAv[b] > 1e-3 ||
        (b + 1 < numBlocks && blockMaxAv[b + 1] > 1e-3);

      if (!needBlock) {
        h1z1 = 0.0;
        h1z2 = 0.0;
        h2z1 = 0.0;
        h2z2 = 0.0;
        lpz1 = 0.0;
        lpz2 = 0.0;
        breathBand.fill(0.0, bStart, bEnd);
        continue;
      }

      for (let i = bStart; i < bEnd; i += 2) {
        const u1 = Math.max(1e-12, brRand());
        const u2 = brRand();
        const mag = Math.sqrt(-2.0 * Math.log(u1));
        const ang = TWO_PI * u2;
        const x0 = mag * Math.cos(ang);
        const y10 = hpC.b0 * x0 + h1z1;
        h1z1 = hpC.b1 * x0 - hpC.a1 * y10 + h1z2;
        h1z2 = hpC.b2 * x0 - hpC.a2 * y10;
        const y20 = hpC.b0 * y10 + h2z1;
        h2z1 = hpC.b1 * y10 - hpC.a1 * y20 + h2z2;
        h2z2 = hpC.b2 * y10 - hpC.a2 * y20;
        const y30 = lpC.b0 * y20 + lpz1;
        lpz1 = lpC.b1 * y20 - lpC.a1 * y30 + lpz2;
        lpz2 = lpC.b2 * y20 - lpC.a2 * y30;
        breathBand[i] = y30;
        brSq += y30 * y30;
        brCnt++;

        if (i + 1 < bEnd) {
          const x1 = mag * Math.sin(ang);
          const y11 = hpC.b0 * x1 + h1z1;
          h1z1 = hpC.b1 * x1 - hpC.a1 * y11 + h1z2;
          h1z2 = hpC.b2 * x1 - hpC.a2 * y11;
          const y21 = hpC.b0 * y11 + h2z1;
          h2z1 = hpC.b1 * y11 - hpC.a1 * y21 + h2z2;
          h2z2 = hpC.b2 * y11 - hpC.a2 * y21;
          const y31 = lpC.b0 * y21 + lpz1;
          lpz1 = lpC.b1 * y21 - lpC.a1 * y31 + lpz2;
          lpz2 = lpC.b2 * y21 - lpC.a2 * y31;
          breathBand[i + 1] = y31;
          brSq += y31 * y31;
          brCnt++;
        }
      }
    }
    brNorm = brCnt > 0 && brSq > 1e-12 ? 1.0 / Math.sqrt(brSq / brCnt) : 0.0;
  }

  const aspRaw = scratchB;
  let aspNorm = 0.0;
  {
    const aspLpSource = new LpNoiseSource(sr, seed ^ 0x6a09e667);
    const aspLpfC = biquadCoeffsLPF(Math.min(7600.0, 0.46 * sr), sr);
    let axPrev = 0.0;
    let az1 = 0.0;
    let az2 = 0.0;
    let aspSq = 0.0;
    let aspCnt = 0;

    for (let b = 0; b < numBlocks; b++) {
      const bStart = b * DSP_FASTPATH_BLOCK;
      const bEnd = Math.min(n, bStart + DSP_FASTPATH_BLOCK);
      const needBlock =
        !allowSilentFastPath ||
        blockMaxAh[b] > 1e-4 ||
        (b + 1 < numBlocks && blockMaxAh[b + 1] > 1e-4);

      if (!needBlock) {
        aspLpSource.resetState();
        axPrev = 0.0;
        az1 = 0.0;
        az2 = 0.0;
        aspRaw.fill(0.0, bStart, bEnd);
        continue;
      }

      for (let i = bStart; i < bEnd; i++) {
        const ax = aspLpSource.next();
        const xDiff = ax + 0.85 * dirBase * (ax - zDir * axPrev);
        axPrev = ax;
        const yi = aspLpfC.b0 * xDiff + az1;
        az1 = aspLpfC.b1 * xDiff - aspLpfC.a1 * yi + az2;
        az2 = aspLpfC.b2 * xDiff - aspLpfC.a2 * yi;
        aspRaw[i] = yi;
        aspSq += yi * yi;
        aspCnt++;
      }
    }
    aspNorm = aspCnt > 0 && aspSq > 1e-12 ? 1.0 / Math.sqrt(aspSq / aspCnt) : 0.0;
  }

  const f1RefCascade = (voice === 'male' ? 480.0 : 545.0) * invVt * profile.formantScale[0];
  for (let b = 0; b < numBlocks; b++) {
    const bStart = b * DSP_FASTPATH_BLOCK;
    const bEnd = Math.min(n, bStart + DSP_FASTPATH_BLOCK);

    if (allowSilentFastPath && blockMaxAv[b] <= 1e-6 && blockMaxAh[b] <= 1e-6) {
      let residual = false;
      for (let i = bStart; i < bEnd; i++) {
        if (Math.abs(sig[i]) >= 1e-11) {
          residual = true;
          break;
        }
      }
      if (!residual) {
        sig.fill(0.0, bStart, bEnd);
        continue;
      }
    }

    for (let i = bStart; i < bEnd; i++) {
      const av = avArr[i];
      const ah = ahArr[i];
      let excitation = sig[i];
      if (av <= 1e-6 && ah <= 1e-6 && Math.abs(excitation) < 1e-11) {
        sig[i] = 0.0;
        continue;
      }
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
        const rdAbduct = clamp((rdArr[i] - 1.32) / 0.60, 0.0, 0.16);
        const adductGate = 1.0 - (0.985 - rdAbduct) * adductFrac;
        const ahScale = ah * 0.42 * srcRefRms * adductGate * f1ScaleComp * glottalMod50[i];
        excitation += ahScale * aspRaw[i] * aspNorm;
      }

      sig[i] = excitation;
    }
  }
  rdArr = null;
  ahArr = null;

  // 5. State-Continuous Pitch-Synchronous Cascade Vocal Tract (in-place on `sig`)
  if (wNasArr !== null && nasZArr !== null) {
    const nasScale = invVt * profile.formantScale[0];
    const nasAnchorF = (voice === 'male' ? 460.0 : 500.0) * nasScale;
    const nasAnchorBW = voice === 'male' ? 122.0 : 132.0;
    const nasPoleF = (voice === 'male' ? 255.0 : 290.0) * nasScale;
    const nasPoleBW = voice === 'male' ? 114.0 : 124.0;
    const nasZeroBW = voice === 'male' ? 136.0 : 148.0;
    runWeightedPoleZeroInPlace(
      sig,
      wNasArr,
      nasAnchorF,
      nasAnchorBW,
      nasPoleF,
      nasPoleBW,
      nasZArr,
      nasZeroBW,
      0.18,
      sr,
      periodBoundary
    );
    nasZArr = null;
  }

  if (wLatArr !== null) {
    const latScale = invVt * profile.formantScale[2];
    const latAnchorF = (voice === 'male' ? 2350.0 : 2680.0) * latScale;
    const latAnchorBW = voice === 'male' ? 150.0 : 170.0;
    const latPoleF = (voice === 'male' ? 2680.0 : 3080.0) * latScale;
    const latPoleBW = voice === 'male' ? 124.0 : 140.0;
    const latZeroF = (voice === 'male' ? 2040.0 : 2260.0) * latScale;
    const latZeroBW = voice === 'male' ? 126.0 : 142.0;
    runWeightedPoleZeroInPlace(
      sig,
      wLatArr,
      latAnchorF,
      latAnchorBW,
      latPoleF,
      latPoleBW,
      latZeroF,
      latZeroBW,
      0.14,
      sr,
      periodBoundary
    );
  }

  const deltaBw1 = principles.openPhaseBreath ? 32.0 : 0.0;
  const deltaBw2 = principles.openPhaseBreath ? 24.0 : 0.0;
  const deltaBw3 = principles.openPhaseBreath ? 10.0 : 0.0;

  runNormalFormResonator(
    sig,
    f1TractArr,
    bw1Arr,
    sr,
    sig,
    openEnv,
    avArr,
    deltaBw1,
    periodBoundary
  );
  f1TractArr = null;
  bw1Arr = null;

  runNormalFormResonator(sig, f2Arr, bw2Arr, sr, sig, openEnv, avArr, deltaBw2, periodBoundary);
  runNormalFormResonator(sig, f3Arr, bw3Arr, sr, sig, openEnv, avArr, deltaBw3, periodBoundary);
  runNormalFormResonator(sig, f4Arr, bw4Arr, sr, sig, null, null, 0.0, periodBoundary);

  if (f5Base < 0.435 * sr) {
    runNormalFormResonator(sig, f5Arr, bw5Arr, sr, sig, null, null, 0.0, periodBoundary);
  }

  if (f6Base < 0.442 * sr) {
    runNormalFormResonator(sig, f6Arr, bw6Arr, sr, sig, null, null, 0.0, periodBoundary);
  }

  // Relaxed piriform sinus antiresonance zero damping (390 / 430 Hz) to preserve natural 4.5-5 kHz overtone sheen
  if (principles.piriformNotch) {
    const pirZeroF = (voice === 'male' ? 4360.0 : 4860.0) * highInvVt;
    if (pirZeroF < 0.425 * sr) {
      const pirPoleF = pirZeroF * 0.90;
      runPoleZeroBranch(
        sig,
        pirPoleF,
        voice === 'male' ? 340.0 : 380.0,
        pirZeroF,
        voice === 'male' ? 390.0 : 430.0,
        sr,
        sig,
        sig,
        periodBoundary
      );
    }
  }

  // 6. Transglottal Neck-Wall Murmur & Smooth dB-Domain Oral Stop-Closure Attenuation (-48 dB)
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
  for (let i = 0; i < n; i++) {
    const cm = rawClosureMask[i];
    const vs = vStopArr[i];
    const wNas = wNasArr ? wNasArr[i] : 0.0;
    const wLat = wLatArr ? wLatArr[i] : 0.0;
    const oralClosureGain = cm > 0.0 ? Math.pow(10.0, (-48.0 * cm) / 20.0) : 1.0;
    const occBoost = 5.5 * wNas + 1.95 * wLat + 3.6 * vs;
    sig[i] =
      sig[i] * oralClosureGain + (occBoost > 1e-3 ? murmurBP[i] * murmurScale * occBoost : 0.0);
  }
  murmurBP = null;
  wNasArr = null;
  wLatArr = null;

  // 7. Zero-Latency 64-Tap Causal Cavity FIR, Klatt Output Reconstruction & Static Utterance RMS Normalization
  const out = runMasteringChain(
    {
      voicedBody: sig,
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
      voicePrint: activeVoicePrint,
      isSinging,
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
