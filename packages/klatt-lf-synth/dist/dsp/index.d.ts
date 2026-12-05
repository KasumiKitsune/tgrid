/**
 * klatt-lf-synth — Unified Klatt-LF Source-Tract Physical DSP Synthesis Kernel (v0.4.1)
 *
 * Absorbs `chdh/klatt-syn` / `klsyn88` physical purity & same-mouth continuity onto
 * streaming-block 4x-oversampled Fant LF biomechanics:
 *  1. Pitch-synchronous parameter latching (`periodBoundary`) across tilt, pole-zero,
 *     cascade (`F1..F6`), and parallel (`-F2..F6`) resonators with `klsyn88` / Fujisaki
 *     downward-jump energy conservation and silent-span fast-paths (`< 1e-11`).
 *  2. Zero post-cascade fixed biquad PeakEQ coloration, zero parallel comb branches,
 *     zero early-reflection comb echoes, and zero `12.7 ms` consonant slapback delay.
 *  3. Exact Klatt `LpFilter1(3000 Hz)` unity-DC dynamic spectral tilt + sample-rate-invariant
 *     `LpNoiseSource` aerodynamic turbulence + 50% glottal-cycle modulation (`glottalMod50`)
 *     + Fant (1997) smooth open-glottis `B1/B2` tracheal damping.
 *  4. Same-mouth live coarticulated Klatt parallel formant bank (`-F2..F6 + AB`) + smooth
 *     `-48 dB` oral-cascade stop-closure attenuation + static whole-utterance RMS normalization.
 */
import { runKlattTiltFilter, runNormalFormResonator, runPoleZeroBranch } from './resonators.js';
import type { PhoneticsPrinciples, SynthesisOutput, SynthesisPlan, SynthesizePlanOptions } from './types.js';
import { SUPPORTED_VOICES, VOICE_PROFILES, isSupportedVoice, resolveVoiceGender, resolveVoiceProfile } from './voices.js';
export { SUPPORTED_VOICES, VOICE_PROFILES, isSupportedVoice, resolveVoiceProfile, resolveVoiceGender, };
export type { PhoneticsVoice, VoiceGender, VoiceProfile, PhoneticsPrinciples, SynthesisKnot, StopClosureInterval, SynthesisPlan, SynthesisCurves, SynthesisOutput, SynthesizePlanOptions, NumericSignal, TrajectoryMode, BiquadCoeffs, GlottalSourceParams, GlottalSourceOutput, ParallelTractTracks, ConsonantDescriptor, MasteringChainParams, } from './types.js';
export { runNormalFormResonator, runPoleZeroBranch, runKlattTiltFilter };
export declare const DEFAULT_PRINCIPLES: Readonly<PhoneticsPrinciples>;
export declare const MAX_SYNTH_DURATION_SEC = 25;
export declare function synthesizeFromPlan(plan: SynthesisPlan, options?: SynthesizePlanOptions): SynthesisOutput;
