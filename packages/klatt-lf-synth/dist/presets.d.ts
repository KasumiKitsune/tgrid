/**
 * klatt-lf-synth — Opt-In Acoustic Contrast Examples & Singing Score Presets (`/presets`)
 *
 * Keeps curated minimal-pair acoustic demonstrations and public-domain singing scores
 * cleanly decoupled from the core DSP & frontend trajectory bundles.
 */
import type { PhoneticsLanguage } from './frontends.js';
import { MANDARIN_PRESETS, type MandarinPresetGroup, type MandarinPresetItem } from './presets/mandarin.js';
import { JAPANESE_PRESETS, type JapanesePresetGroup, type JapanesePresetItem } from './presets/japanese.js';
import { ENGLISH_PRESETS, type EnglishPresetGroup, type EnglishPresetItem } from './presets/english.js';
import { IPA_PRESETS, type IpaPresetGroup, type IpaPresetItem } from './presets/ipa.js';
import { MANDARIN_SINGING_PRESETS, JAPANESE_SINGING_PRESETS, ENGLISH_SINGING_PRESETS, SINGING_PRESETS, SINGING_PRESETS_BY_LANG, SINGING_PRESET_GROUPS, getSingingPresets, getSingingPresetById, type SingingPresetCategory, type SingingPresetItem, type SingingPresetGroup, type SingingPresetsByLang } from './presets/singing.js';
declare module './presets/singing.js' {
    interface SingingPresetsByLang {
        readonly ipa: readonly SingingPresetItem[];
    }
}
export type MultilingualPresetItem = MandarinPresetItem | JapanesePresetItem | EnglishPresetItem | IpaPresetItem;
export interface NormalizedPresetGroup<TItem = MultilingualPresetItem> {
    readonly group: string;
    readonly desc: string;
    readonly description: string;
    readonly items: readonly TItem[];
}
export interface LanguagePresetPack<TPreset = MultilingualPresetItem> {
    readonly lang: PhoneticsLanguage;
    readonly name: string;
    readonly shortLabel: string;
    readonly presets: readonly NormalizedPresetGroup<TPreset>[];
}
export interface LanguagePresetMap {
    readonly zh: LanguagePresetPack<MandarinPresetItem>;
    readonly ja: LanguagePresetPack<JapanesePresetItem>;
    readonly en: LanguagePresetPack<EnglishPresetItem>;
    readonly ipa: LanguagePresetPack<IpaPresetItem>;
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
    xsampa?: string;
    arpabet?: string;
    lang?: string;
}
export declare function extractPresetInput(item: string | PresetLikeObject | null | undefined, lang?: string | null): string;
export declare function extractPresetDisplaySub(item: PresetLikeObject | null | undefined, lang?: string | null): string;
export { MANDARIN_PRESETS, JAPANESE_PRESETS, ENGLISH_PRESETS, IPA_PRESETS, MANDARIN_SINGING_PRESETS, JAPANESE_SINGING_PRESETS, ENGLISH_SINGING_PRESETS, SINGING_PRESETS, SINGING_PRESETS_BY_LANG, SINGING_PRESET_GROUPS, getSingingPresets, getSingingPresetById, };
export type { MandarinPresetGroup, MandarinPresetItem, JapanesePresetGroup, JapanesePresetItem, EnglishPresetGroup, EnglishPresetItem, IpaPresetGroup, IpaPresetItem, SingingPresetCategory, SingingPresetItem, SingingPresetGroup, SingingPresetsByLang, };
