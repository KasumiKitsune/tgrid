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
export declare const SUPPORTED_VOICES: readonly PhoneticsVoice[];
export declare const VOICE_PROFILES: Readonly<Record<PhoneticsVoice, VoiceProfile>>;
export declare function isSupportedVoice(voice: unknown): voice is PhoneticsVoice;
export declare function resolveVoiceProfile(voice?: string | null): VoiceProfile;
export declare function resolveVoiceGender(voice?: string | null): VoiceGender;
