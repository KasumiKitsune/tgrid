/**
 * klatt-lf-synth — Mandarin Tone Sandhi & PENTA Target-Approximation Prosody
 */
import type { ParsedPinyinToken, ToneContourSample } from './types.js';
export declare function applyToneSandhi(tokens: ParsedPinyinToken[], enabled: boolean, lexicalNeutralTone?: boolean): void;
/**
 * Evaluate canonical Mandarin tone target + PENTA laryngeal carryover inertia.
 * Specifically guards low Half-T3/T3 from high carryover contamination so "ni3 hao3"
 * hits an authentic low [21] valley rather than sounding like falling Tone 4 ("ni3 hao4").
 */
export declare function evalToneContour(surfaceTone: number, u: number, prevTone: number, phrasePos: number, downstepLevel: number, isPhraseFinal: boolean, prevEndSt?: number | null, phraseLen?: number): ToneContourSample;
