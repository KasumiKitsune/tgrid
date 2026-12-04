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
import { runNormalFormResonator, runPoleZeroBranch } from './resonators.js';
import type { PhoneticsPrinciples, SynthesisOutput, SynthesisPlan, SynthesizePlanOptions } from './types.js';
import { SUPPORTED_VOICES, VOICE_PROFILES, isSupportedVoice, resolveVoiceGender, resolveVoiceProfile } from './voices.js';
export { SUPPORTED_VOICES, VOICE_PROFILES, isSupportedVoice, resolveVoiceProfile, resolveVoiceGender, };
export type { PhoneticsVoice, VoiceGender, VoiceProfile, PhoneticsPrinciples, SynthesisKnot, StopClosureInterval, SynthesisPlan, SynthesisCurves, SynthesisOutput, SynthesizePlanOptions, NumericSignal, TrajectoryMode, BiquadCoeffs, GlottalSourceParams, GlottalSourceOutput, ConsonantDescriptor, MasteringChainParams, } from './types.js';
export { runNormalFormResonator, runPoleZeroBranch };
export declare const DEFAULT_PRINCIPLES: Readonly<PhoneticsPrinciples>;
export declare const MAX_SYNTH_DURATION_SEC = 25;
export declare function synthesizeFromPlan(plan: SynthesisPlan, options?: SynthesizePlanOptions): SynthesisOutput;
