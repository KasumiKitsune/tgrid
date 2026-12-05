/**
 * klatt-lf-synth — Vocal-Tract & Glottal Register Profiles
 *
 * Defines 6 physiological vocal-tract and glottal source configurations (`VoiceProfile`)
 * parameterized by non-uniform Fant pharyngeal/oral cavity formant scaling, larynx/piriform
 * geometry, soft-tissue bandwidth damping, subglottal chest coupling, harmonic spectral tilt,
 * and modal glottal `Rd` return-phase compliance (zero noise-based breathiness).
 *
 * Parameter Ownership & Non-Duplication Contract:
 *  1. Frontend Knot-Compilation Parameters (`f0Scale`, `f0SpanMul`, `formantScale`,
 *     `bwScale`, `rdOffset`):
 *     Applied ONCE by each language frontend (`mandarin`, `japanese`, `english`) when
 *     compiling `SynthesisPlan.f0Ref` and `SynthesisKnot[]` trajectories (`f0`, `f1..f4`,
 *     `bw1..bw4`, `rd`). Inside `synthesizeFromPlan`, these fields are ONLY used as
 *     fallback defaults when a caller manually passes minimal knots with omitted fields,
 *     and are NEVER multiplied/added a second time onto explicitly provided knot values.
 *  2. DSP Vocal-Tract & Source Parameters (`gender`, `highFormantScale`, `chestBodyMul`,
 *     `presenceDbOffset`, `larynxCoupling`):
 *     Always resolved via `resolveVoiceProfile(plan.voice)` inside `synthesizeFromPlan`
 *     to drive physiological male/female base tract geometry, F5..F7 & piriform fossa
 *     scaling, fundamental chest resonance weight, harmonic presence contour, and
 *     dynamic larynx-height F0 <-> F1..F4 biomechanical coupling.
 */

import type { PhoneticsVoice, VoiceGender, VoiceProfile } from './types.js';

export const SUPPORTED_VOICES: readonly PhoneticsVoice[] = Object.freeze([
  'female',
  'female_warm',
  'female_bright',
  'male',
  'male_bright',
  'male_deep',
]);

export const VOICE_PROFILES: Readonly<Record<PhoneticsVoice, VoiceProfile>> = Object.freeze({
  // Reference adult female vocal tract (balanced mezzo-soprano register)
  female: Object.freeze({
    id: 'female',
    gender: 'female',
    labelZh: '标准女声',
    labelEn: 'Female Reference',
    f0Scale: 1.0,
    f0SpanMul: 1.0,
    formantScale: Object.freeze([1.0, 1.0, 1.0, 1.0]) as readonly [number, number, number, number],
    highFormantScale: 1.0,
    bwScale: Object.freeze([1.0, 1.0, 1.0, 1.0]) as readonly [number, number, number, number],
    rdOffset: 0.0,
    chestBodyMul: 1.0,
    presenceDbOffset: 0.0,
    larynxCoupling: 0.019,
  }),
  // Longer pharyngeal cavity (lower F2/F3), stronger H1 chest coupling, softer glottal return phase (mezzo)
  female_warm: Object.freeze({
    id: 'female_warm',
    gender: 'female',
    labelZh: '低共振女声（女中音）',
    labelEn: 'Female Mezzo (Longer Tract)',
    f0Scale: 0.885,
    f0SpanMul: 0.94,
    formantScale: Object.freeze([0.952, 0.93, 0.952, 0.948]) as readonly [
      number,
      number,
      number,
      number,
    ],
    highFormantScale: 0.942,
    bwScale: Object.freeze([1.07, 1.1, 1.08, 1.06]) as readonly [number, number, number, number],
    rdOffset: 0.065,
    chestBodyMul: 1.13,
    presenceDbOffset: -0.95,
    larynxCoupling: 0.017,
  }),
  // Shorter vocal tract, higher F0 & upper formant locus, firmer glottal closure (soprano)
  female_bright: Object.freeze({
    id: 'female_bright',
    gender: 'female',
    labelZh: '高共振女声（女高音）',
    labelEn: 'Female Soprano (Shorter Tract)',
    f0Scale: 1.13,
    f0SpanMul: 1.08,
    formantScale: Object.freeze([1.06, 1.072, 1.055, 1.058]) as readonly [
      number,
      number,
      number,
      number,
    ],
    highFormantScale: 1.065,
    bwScale: Object.freeze([0.95, 0.94, 0.95, 0.96]) as readonly [number, number, number, number],
    rdOffset: -0.032,
    chestBodyMul: 0.89,
    presenceDbOffset: 1.15,
    larynxCoupling: 0.023,
  }),
  // Reference adult male vocal tract (baritone register)
  male: Object.freeze({
    id: 'male',
    gender: 'male',
    labelZh: '标准男声',
    labelEn: 'Male Reference (Baritone)',
    f0Scale: 1.0,
    f0SpanMul: 1.0,
    formantScale: Object.freeze([1.0, 1.0, 1.0, 1.0]) as readonly [number, number, number, number],
    highFormantScale: 1.0,
    bwScale: Object.freeze([1.0, 1.0, 1.0, 1.0]) as readonly [number, number, number, number],
    rdOffset: 0.0,
    chestBodyMul: 1.0,
    presenceDbOffset: 0.0,
    larynxCoupling: 0.017,
  }),
  // Shorter male vocal tract, higher F0 reference, firmer upper-harmonic projection (tenor)
  male_bright: Object.freeze({
    id: 'male_bright',
    gender: 'male',
    labelZh: '高音域男声（男高音）',
    labelEn: 'Male Tenor (Shorter Tract)',
    f0Scale: 1.17,
    f0SpanMul: 1.07,
    formantScale: Object.freeze([1.062, 1.058, 1.048, 1.045]) as readonly [
      number,
      number,
      number,
      number,
    ],
    highFormantScale: 1.05,
    bwScale: Object.freeze([0.95, 0.95, 0.96, 0.97]) as readonly [number, number, number, number],
    rdOffset: -0.028,
    chestBodyMul: 0.88,
    presenceDbOffset: 1.15,
    larynxCoupling: 0.021,
  }),
  // Longer pharynx + deep subglottal chest resonance + firm glottal adduction (bass-baritone)
  male_deep: Object.freeze({
    id: 'male_deep',
    gender: 'male',
    labelZh: '低音域男声（男低音）',
    labelEn: 'Male Bass-Baritone (Longer Tract)',
    f0Scale: 0.83,
    f0SpanMul: 0.95,
    formantScale: Object.freeze([0.928, 0.946, 0.93, 0.936]) as readonly [
      number,
      number,
      number,
      number,
    ],
    highFormantScale: 0.932,
    bwScale: Object.freeze([1.06, 1.07, 1.03, 1.02]) as readonly [number, number, number, number],
    rdOffset: -0.055,
    chestBodyMul: 1.15,
    presenceDbOffset: 0.45,
    larynxCoupling: 0.015,
  }),
});

export function isSupportedVoice(voice: unknown): voice is PhoneticsVoice {
  return typeof voice === 'string' && Object.hasOwn(VOICE_PROFILES, voice);
}

export function resolveVoiceProfile(voice?: string | null): VoiceProfile {
  if (typeof voice === 'string' && Object.hasOwn(VOICE_PROFILES, voice)) {
    return VOICE_PROFILES[voice as PhoneticsVoice];
  }
  return VOICE_PROFILES.female;
}

export function resolveVoiceGender(voice?: string | null): VoiceGender {
  return resolveVoiceProfile(voice).gender;
}
