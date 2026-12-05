/**
 * klatt-lf-synth/presets/singing — Curated Public-Domain Trilingual Singing Score Presets
 *
 * Pure frozen data & lightweight lookup helpers with zero runtime imports from `./singing`
 * or `./dsp`, keeping tree-shaken preset bundles minimal while preserving full TypeScript types.
 */
import type { PhoneticsVoice } from '../dsp.js';
import type { MandarinSingingToneMode, SingingLanguage, SingingStyle } from '../singing.js';
export type SingingPresetCategory = 'folk' | 'classical' | 'ballad' | 'pop';
export interface SingingPresetItem {
    readonly id: string;
    readonly lang: SingingLanguage;
    readonly title: string;
    readonly subtitle: string;
    readonly category: SingingPresetCategory;
    readonly voice: PhoneticsVoice;
    readonly style: SingingStyle;
    readonly bpm: number;
    readonly key?: string;
    readonly toneMode?: MandarinSingingToneMode;
    readonly highlights: readonly string[];
    readonly description: string;
    readonly lyricsPreview: string;
    readonly dsl: string;
}
export interface SingingPresetGroup {
    readonly lang: SingingLanguage;
    readonly group: string;
    readonly description: string;
    readonly items: readonly SingingPresetItem[];
}
export interface SingingPresetsByLang {
    readonly zh: readonly SingingPresetItem[];
    readonly ja: readonly SingingPresetItem[];
    readonly en: readonly SingingPresetItem[];
}
export declare const MANDARIN_SINGING_PRESETS: readonly SingingPresetItem[];
export declare const JAPANESE_SINGING_PRESETS: readonly SingingPresetItem[];
export declare const ENGLISH_SINGING_PRESETS: readonly SingingPresetItem[];
export declare const SINGING_PRESETS: readonly SingingPresetItem[];
export declare const SINGING_PRESETS_BY_LANG: SingingPresetsByLang;
export declare const SINGING_PRESET_GROUPS: readonly SingingPresetGroup[];
/**
 * Retrieve curated singing presets filtered by language (`'zh' | 'ja' | 'en'`),
 * or pass `'all'` / omit `lang` to return all 11 trilingual presets.
 */
export declare function getSingingPresets(lang?: SingingLanguage | 'all' | string | null): readonly SingingPresetItem[];
/**
 * Look up a single curated singing preset by its stable `id` (e.g. `'zh_molihua'`).
 */
export declare function getSingingPresetById(id: string): SingingPresetItem | undefined;
