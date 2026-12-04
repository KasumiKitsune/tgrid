/**
 * klatt-lf-synth — English Acoustic Formant & Consonant Parameter Tables
 *
 * Dual-gender vowel/sonorant formant tables (F1–F4 Hz) and physical consonant
 * trajectory & turbulence filter specifications calibrated to General American English.
 */
import type { VoiceGender } from '../../dsp.js';
import type { EnglishConsonantSpec, EnglishVowelDef, FormantQuad } from './types.js';
export declare const clamp: (v: unknown, lo: number, hi: number, fallback?: number) => number;
export declare const dbToLin: (db: number) => number;
export declare const ENGLISH_VOWEL_FORMANTS: Readonly<Record<VoiceGender, Readonly<Record<string, FormantQuad>>>>;
export declare const VOWEL_FORMANTS: typeof ENGLISH_VOWEL_FORMANTS;
export declare const VOWEL_DEFS: Readonly<Record<string, EnglishVowelDef>>;
export declare const ENGLISH_CONSONANT_SPECS: Readonly<Record<string, EnglishConsonantSpec>>;
export declare const CONSONANT_SPECS: typeof ENGLISH_CONSONANT_SPECS;
