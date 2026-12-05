/**
 * klatt-lf-synth — Mandarin Acoustic Contrast Examples (`klatt-lf-synth/presets/mandarin`)
 *
 * Extracted into an opt-in subpath (`klatt-lf-synth/presets/mandarin`) so pure
 * synthesis consumers of `klatt-lf-synth/frontends/mandarin` do not bundle
 * minimal-pair acoustic example metadata.
 */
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
export declare const MANDARIN_PRESETS: readonly MandarinPresetGroup[];
export declare const PRESETS: typeof MANDARIN_PRESETS;
