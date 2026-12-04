/**
 * klatt-lf-synth — Japanese Vowel Formants & Consonant Acoustic Specifications
 *
 * Dual-gender 5-vowel & allophonic formant table (featuring unrounded/compressed
 * Japanese /ɯ/ [ɯᵝ]) and female 1.0x physical consonant parameters calibrated
 * via multi-round closed-loop comparison against standard Tokyo Japanese speech.
 */
import type { VoiceGender } from '../../dsp.js';
import type { FormantQuad, JapaneseConsonantSpec } from './types.js';
export declare const JAPANESE_VOWEL_FORMANTS: Readonly<Record<VoiceGender, Readonly<Record<string, FormantQuad>>>>;
export declare const VOWEL_FORMANTS: typeof JAPANESE_VOWEL_FORMANTS;
export declare const CONSONANT_SPECS_FEMALE: Readonly<Record<string, JapaneseConsonantSpec>>;
export declare const JAPANESE_CONSONANT_SPECS_FEMALE: typeof CONSONANT_SPECS_FEMALE;
export declare function selectConsonantSpecKey(cons: string, vowel: string): string;
export declare function selectVowelKey(cons: string, vowel: string): string;
