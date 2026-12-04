/**
 * klatt-lf-synth — Mandarin Acoustic Parameter Tables
 *
 * Dual-gender vowel/coda formant targets (F1–F4 in Hz) and context-sensitive
 * female-base consonant specifications (scaled dynamically by vocal-tract length).
 */
import type { ConsonantSpec, FormantTuple, MutableFormantTuple, PhoneticsVoice } from './types.js';
export declare const clamp: (v: unknown, lo: number, hi: number, fallback?: number) => number;
export declare const dbToLin: (db: number) => number;
export declare function blendFormants(fA: FormantTuple, fB: FormantTuple, wB: number): MutableFormantTuple;
export declare const VOWEL_FORMANTS: Readonly<Record<PhoneticsVoice, Readonly<Record<string, FormantTuple>>>>;
export declare const CONSONANT_SPECS_FEMALE: Readonly<Record<string, ConsonantSpec>>;
export declare const MANDARIN_VOWEL_FORMANTS: Readonly<Record<PhoneticsVoice, Readonly<Record<string, FormantTuple>>>>;
export declare const MANDARIN_CONSONANT_SPECS_FEMALE: Readonly<Record<string, ConsonantSpec>>;
