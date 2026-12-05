/**
 * klatt-lf-synth/singing — Scientific Pitch, MIDI, & Compact Jianpu/Note-Score DSL Parser
 */
import type { VocalScore } from './types.js';
export declare function midiToHz(midi: number): number;
export declare function hzToMidi(hz: number): number;
export declare function midiToCents(midi: number): number;
export declare function centsToHz(centsFromA4: number): number;
/**
 * Parse scientific pitch ('C4' -> 60, 'F#4' -> 66, 'Eb5' -> 75), Jianpu degree ('1'..'7',
 * `1'` octave up, `5,` octave down relative to `keyBaseMidi`), MIDI number (12..114),
 * or raw Hz (>114). Returns `null` for rests (`null`, `0`, `'0'`, `'R'`, `'rest'`, `'_'`).
 */
export declare function parsePitchToMidi(pitch: string | number | null | undefined, keyBaseMidi?: number): number | null;
/**
 * Parse a compact human-readable singing DSL string into a structured `VocalScore`.
 *
 * Supported syntax:
 * ```text
 * @bpm 88 @lang zh @voice female @style pop @tonemode ornamental @key Eb4 @transpose 0 @leadsilence 0 @autodynamics on
 * 3/1 好  3/0.5 一  5/0.5 朵  6/0.5 美  1'/0.5 丽  1'/0.5 的  6/0.5 茉  5/1 莉  5/0.5 -  6/0.5 -  5/1 花
 * 0/0.5 换气
 * ```
 * Or English with multi-syllable `+` continuation:
 * ```text
 * @bpm 96 @lang en @voice female
 * C4/1 Twinkle  C4/1 +  G4/1 twinkle  G4/1 +  A4/1 little  A4/1 +  G4/2 star
 * ```
 */
export declare function parseSingingDsl(dsl: string): VocalScore;
