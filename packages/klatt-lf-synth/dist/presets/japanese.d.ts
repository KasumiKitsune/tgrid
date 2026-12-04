/**
 * klatt-lf-synth — Curated Japanese Teaching Presets & Tiered Practice Bank
 *
 * Extracted from the core Japanese phonetics frontend so library consumers
 * importing `klatt-lf-synth/frontends/japanese` do not bundle pedagogical copy
 * unless explicitly importing `klatt-lf-synth/presets/japanese`.
 */
import type { JapaneseCompileOverrides } from '../frontends/japanese/types.js';
export interface JapanesePresetItem {
    id: string;
    title: string;
    text: string;
    kana: string;
    romaji: string;
}
export interface JapanesePresetGroup {
    group: string;
    description?: string;
    items: readonly JapanesePresetItem[];
}
export interface JapanesePracticeQuizItem {
    id: string;
    level: 'L1' | 'L2' | 'L3';
    title: string;
    text: string;
    kana: string;
    romaji: string;
    focusHint: string;
    overrides?: JapaneseCompileOverrides;
}
export declare const JAPANESE_PRESETS: readonly JapanesePresetGroup[];
export declare const PRESETS: typeof JAPANESE_PRESETS;
export declare const JAPANESE_PRACTICE_BANK: Readonly<{
    L1: readonly JapanesePracticeQuizItem[];
    L2: readonly JapanesePracticeQuizItem[];
    L3: readonly JapanesePracticeQuizItem[];
}>;
export declare const PRACTICE_BANK: typeof JAPANESE_PRACTICE_BANK;
