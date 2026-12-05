/**
 * klatt-lf-synth — Japanese Acoustic Contrast Examples (`klatt-lf-synth/presets/japanese`)
 *
 * Extracted from the core Japanese phonetics frontend so library consumers
 * importing `klatt-lf-synth/frontends/japanese` do not bundle pedagogical copy
 * unless explicitly importing `klatt-lf-synth/presets/japanese`.
 */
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
export declare const JAPANESE_PRESETS: readonly JapanesePresetGroup[];
export declare const PRESETS: typeof JAPANESE_PRESETS;
