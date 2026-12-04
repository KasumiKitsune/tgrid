/**
 * klatt-lf-synth — English Phonetics Teaching Presets & Tiered Practice Bank
 *
 * Extracted into an independent `presets/english` subpath module so core
 * speech synthesis consumers do not bundle host teaching/quiz copy unless needed.
 */
import type { EnglishCompileOverrides } from '../frontends/english/types.js';
export interface EnglishPresetItem {
    id: string;
    title: string;
    text: string;
    ipa?: string;
}
export interface EnglishPresetGroup {
    group: string;
    description?: string;
    items: readonly EnglishPresetItem[];
}
export interface EnglishPracticeQuizItem {
    id: string;
    level: 'L1' | 'L2' | 'L3';
    title: string;
    text: string;
    ipa?: string;
    focusHint: string;
    overrides?: EnglishCompileOverrides;
}
export declare const ENGLISH_PRESETS: readonly EnglishPresetGroup[];
export declare const PRESETS: typeof ENGLISH_PRESETS;
export declare const ENGLISH_PRACTICE_BANK: Readonly<{
    L1: readonly EnglishPracticeQuizItem[];
    L2: readonly EnglishPracticeQuizItem[];
    L3: readonly EnglishPracticeQuizItem[];
}>;
export declare const PRACTICE_BANK: typeof ENGLISH_PRACTICE_BANK;
