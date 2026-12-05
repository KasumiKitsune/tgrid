/**
 * klatt-lf-synth — Universal Tonal IPA Acoustic Contrast Examples (`klatt-lf-synth/presets/ipa`)
 *
 * Pure frozen constant metadata with zero runtime imports so consumers of
 * `klatt-lf-synth/frontends/ipa` and `klatt-lf-synth/ipa` stay completely free
 * of pedagogical preset copy unless explicitly importing `/presets/ipa` or `/presets`.
 */
export interface IpaPresetItem {
    readonly id: string;
    readonly title: string;
    readonly text: string;
    readonly ipa: string;
}
export interface IpaPresetGroup {
    readonly group: string;
    readonly description: string;
    readonly items: readonly IpaPresetItem[];
}
export declare const IPA_PRESETS: readonly IpaPresetGroup[];
export declare const PRESETS: typeof IPA_PRESETS;
