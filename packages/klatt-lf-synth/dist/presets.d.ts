/**
 * klatt-lf-synth — Opt-In Teaching Presets & Segmentation Practice Quiz Banks (`/presets`)
 *
 * Keeps curated minimal-pair demonstrations and L1/L2/L3 practice quizzes cleanly
 * decoupled from the core DSP & frontend trajectory bundles.
 */
import type { PhoneticsLanguage } from './frontends.js';
import { MANDARIN_PRESETS, PRACTICE_BANK, MANDARIN_PRACTICE_BANK, type MandarinPresetGroup, type MandarinPresetItem, type PracticeQuizItem, type MandarinPracticeQuizItem } from './presets/mandarin.js';
import { JAPANESE_PRESETS, JAPANESE_PRACTICE_BANK, type JapanesePresetGroup, type JapanesePresetItem, type JapanesePracticeQuizItem } from './presets/japanese.js';
import { ENGLISH_PRESETS, ENGLISH_PRACTICE_BANK, type EnglishPresetGroup, type EnglishPresetItem, type EnglishPracticeQuizItem } from './presets/english.js';
export type MultilingualPresetItem = MandarinPresetItem | JapanesePresetItem | EnglishPresetItem;
export interface NormalizedPresetGroup<TItem = MultilingualPresetItem> {
    readonly group: string;
    readonly desc: string;
    readonly description: string;
    readonly items: readonly TItem[];
}
export type MultilingualPracticeQuizItem = PracticeQuizItem | JapanesePracticeQuizItem | EnglishPracticeQuizItem;
export interface PracticeBankLevels<TQuiz = MultilingualPracticeQuizItem> {
    readonly L1: readonly TQuiz[];
    readonly L2: readonly TQuiz[];
    readonly L3: readonly TQuiz[];
}
export interface LanguagePresetPack<TPreset = MultilingualPresetItem, TQuiz = MultilingualPracticeQuizItem> {
    readonly lang: PhoneticsLanguage;
    readonly name: string;
    readonly shortLabel: string;
    readonly presets: readonly NormalizedPresetGroup<TPreset>[];
    readonly practiceBank: PracticeBankLevels<TQuiz>;
}
export interface LanguagePresetMap {
    readonly zh: LanguagePresetPack<MandarinPresetItem, PracticeQuizItem>;
    readonly ja: LanguagePresetPack<JapanesePresetItem, JapanesePracticeQuizItem>;
    readonly en: LanguagePresetPack<EnglishPresetItem, EnglishPracticeQuizItem>;
}
export declare const LANGUAGE_PRESETS: LanguagePresetMap;
export declare function getLanguagePresets<L extends PhoneticsLanguage>(lang: L): LanguagePresetMap[L];
export declare function getLanguagePresets(lang?: string | null): LanguagePresetPack;
export interface PresetLikeObject {
    input?: string;
    text?: string;
    pinyin?: string;
    kana?: string;
    romaji?: string;
    ipa?: string;
    arpabet?: string;
    lang?: string;
}
export declare function extractPresetInput(item: string | PresetLikeObject | null | undefined, lang?: string | null): string;
export declare function extractPresetDisplaySub(item: PresetLikeObject | null | undefined, lang?: string | null): string;
export { MANDARIN_PRESETS, PRACTICE_BANK, MANDARIN_PRACTICE_BANK, JAPANESE_PRESETS, JAPANESE_PRACTICE_BANK, ENGLISH_PRESETS, ENGLISH_PRACTICE_BANK, };
export type { MandarinPresetGroup, MandarinPresetItem, PracticeQuizItem, MandarinPracticeQuizItem, JapanesePresetGroup, JapanesePresetItem, JapanesePracticeQuizItem, EnglishPresetGroup, EnglishPresetItem, EnglishPracticeQuizItem, };
