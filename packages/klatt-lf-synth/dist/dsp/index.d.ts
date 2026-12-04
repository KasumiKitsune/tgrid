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
import { runNormalFormResonator, runPoleZeroBranch } from './resonators.js';
import type { PhoneticsPrinciples, SynthesisOutput, SynthesisPlan, SynthesizePlanOptions } from './types.js';
export type { PhoneticsPrinciples, SynthesisKnot, StopClosureInterval, SynthesisPlan, SynthesisCurves, SynthesisOutput, SynthesizePlanOptions, NumericSignal, TrajectoryMode, BiquadCoeffs, GlottalSourceParams, GlottalSourceOutput, ConsonantDescriptor, MasteringChainParams, } from './types.js';
export { runNormalFormResonator, runPoleZeroBranch };
export declare const DEFAULT_PRINCIPLES: Readonly<PhoneticsPrinciples>;
export declare const MAX_SYNTH_DURATION_SEC = 25;
export declare function synthesizeFromPlan(plan: SynthesisPlan, options?: SynthesizePlanOptions): SynthesisOutput;
