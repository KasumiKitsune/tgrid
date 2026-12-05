/**
 * klatt-lf-synth/singing — Saitou 2nd-Order Singing F0, Smooth Dynamics & AM-FM Vibrato Engine
 *
 * Implements:
 *  1. Unified 2nd-order spring-damper pitch trajectory in log-F0 (cents) combining
 *     Fujisaki S-curve legato transitions with Saitou, Unoki & Akagi (2005)
 *     Preparation (reverse pre-jump dip, gated by both preceding and target note durations)
 *     and Overshoot (adaptive damping ratio on sustained notes + inverse-duration stiffness
 *     and near-critical damping protection across `< 260 ms` eighth/sixteenth subdivisions).
 *  2. Post-rest / post-breath pre-utterance F0 anchoring: shifts silent pitch-state reset
 *     into the preceding rest/breath gap (`<= 160 ms` before `beatTime`, or `t = 0` for the
 *     initial note) so voiced pre-utterance consonants never slide from stale pre-rest F0.
 *  3. Same-pitch re-articulation micro-contours (Houde & Hillenbrand soft glottal dip
 *     on repeated vowels, physiological high-register / upward-leap ceiling on voiceless onset
 *     perturbation, -14 cent voiced sonorant scoop) eliminating "stuck single note" artifacts
 *     and high-soprano (`D5–E5`) systematic sharp bias.
 *  4. Classical/Folk Mandarin `toneMode: 'ornamental'` ("依字行腔" & "倒字" compensation):
 *     - Melisma-span total duration awareness (`syllableSpanDur >= 0.20s`, head `noteDur >= 0.14s`,
 *       never re-triggered on tied `-` melisma notes).
 *     - Melody-tone mismatch ("倒字") adaptive grace contours across T1..T5 coupled with
 *       glottal open-quotient `rdDelta` and phrase-final breathy sigh release ("句尾叹息落尾"),
 *       while locking the `[35%..78%]` vowel core pillar strictly within `±8 cents` of target MIDI.
 *  5. Continuous subglottal dynamics & breath-expression envelope (`dynamicsArr`) +
 *     delayed progressive AM-FM vibrato (`vibArr`).
 */
import type { VoiceGender } from '../dsp.js';
import type { MandarinSingingToneMode, SingingStyle, VibratoConfig } from './types.js';
export type OnsetPitchCategory = 'none' | 'zero' | 'voiceless' | 'voiced';
export interface PitchModelNoteSpec {
    beatTime: number;
    endTime: number;
    midi: number | null;
    isMelisma: boolean;
    portamento: boolean;
    legato: boolean;
    onsetCategory: OnsetPitchCategory;
    /** Per-note vocal effort / dynamics in [0.08, 1.0] (default: 0.72). */
    dynamics?: number;
    lexicalTone?: number;
    /** Per-note Mandarin lexical-tone ornament override. */
    ornament?: boolean;
    /** Per-note phrase-final breathy sigh release override. */
    sigh?: boolean;
    vibrato?: boolean | Partial<VibratoConfig>;
}
export interface PitchSampleAtTime {
    f0Hz: number;
    vibSignal: number;
    dynamics: number;
    /** Expressive Fant LF `Rd` offset (`0` throughout `'neutral'` mode without explicit `ornament`/`sigh`). */
    rdDelta: number;
}
export interface CompiledPitchContour {
    dt: number;
    f0HzArr: Float64Array;
    vibArr: Float64Array;
    dynamicsArr: Float64Array;
    rdDeltaArr: Float64Array;
    sampleAt(t: number): PitchSampleAtTime;
}
export declare function buildSmoothDynamicsContour(notes: readonly PitchModelNoteSpec[], totalDuration: number, dt?: number): Float64Array;
export declare function buildSingingPitchContour(notes: readonly PitchModelNoteSpec[], totalDuration: number, style: SingingStyle, globalVibrato: boolean | Partial<VibratoConfig> | undefined, toneMode: MandarinSingingToneMode, seed?: number, gender?: VoiceGender): CompiledPitchContour;
