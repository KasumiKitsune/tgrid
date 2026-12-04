/**
 * klatt-lf-synth — Curated Mandarin Teaching Presets & Tiered Practice Bank
 *
 * Extracted into an opt-in subpath (`klatt-lf-synth/presets/mandarin`) so pure
 * synthesis consumers of `klatt-lf-synth/frontends/mandarin` do not bundle
 * ~440 lines of pedagogical quiz metadata.
 */
import type { MandarinCompileOverrides } from '../frontends/mandarin/types.js';
export interface MandarinPresetItem {
    id: string;
    text: string;
    pinyin: string;
    title: string;
}
export interface MandarinPresetGroup {
    group: string;
    description?: string;
    items: readonly MandarinPresetItem[];
}
export interface PracticeQuizItem {
    id: string;
    level: 'L1' | 'L2' | 'L3';
    title: string;
    text: string;
    pinyin: string;
    focusHint: string;
    overrides?: MandarinCompileOverrides;
}
export type MandarinPracticeQuizItem = PracticeQuizItem;
export declare const MANDARIN_PRESETS: readonly MandarinPresetGroup[];
export declare const PRACTICE_BANK: Readonly<{
    L1: readonly PracticeQuizItem[];
    L2: readonly PracticeQuizItem[];
    L3: readonly PracticeQuizItem[];
}>;
export declare const PRESETS: readonly MandarinPresetGroup[];
export declare const MANDARIN_PRACTICE_BANK: Readonly<{
    L1: readonly PracticeQuizItem[];
    L2: readonly PracticeQuizItem[];
    L3: readonly PracticeQuizItem[];
}>;
