/**
 * klatt-lf-synth — English Acoustic Contrast Examples (`klatt-lf-synth/presets/english`)
 *
 * Extracted into an independent `presets/english` subpath module so core
 * speech synthesis consumers do not bundle acoustic contrast example metadata unless needed.
 */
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
export declare const ENGLISH_PRESETS: readonly EnglishPresetGroup[];
export declare const PRESETS: typeof ENGLISH_PRESETS;
