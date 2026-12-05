/**
 * klatt-lf-synth/singing — Universal Cross-Language IPA Lyric Decomposition & Singing Spec Adapter
 *
 * Bridges `src/frontends/ipa` (`parseIpaSequence`, `resolveIpaVowelTarget`, `resolveIpaConsonantSpec`)
 * into the P-Center / Saitou physical singing compiler (`src/singing/compiler.ts`):
 *  - Supports all 32+ IPA vowels (`y, ø, œ, ɯ, ɤ, ɿ, ʅ`, nasalized `ɑ̃, ɛ̃, ɔ̃, œ̃`) with high-pitch
 *    Cantor Digitalis / Sundberg `F1 >= F0 + 38 Hz` open-jaw tracking;
 *  - Preserves 4-way VOT & phonation contrasts (`p, pʰ, b, bʱ, tɕʰ, dʑʱ, kʷ`) pre-shifted before `beatTime`;
 *  - Sustains 85%–92% primary vowel nucleus and defers offglides + sonorant/checked codas
 *    (`-m, -n, -ɲ, -ŋ, -p̚, -t̚, -k̚, -ʔ`) to the tail of melisma (`-` / `~` / `ー`) chains;
 *  - Automatically strips IPA lexical pitch contours so F0 follows the musical score melody.
 */
import { type PhoneticsVoice } from '../dsp.js';
import { type IpaConsonantAcousticSpec, type IpaVowelAcousticTarget, type ParsedIpaSegment } from '../frontends/ipa/index.js';
import type { OnsetPitchCategory } from './pitchModel.js';
import type { SingingLanguage, SingingNote } from './types.js';
export interface IpaSingingConsonantItem {
    readonly seg: ParsedIpaSegment;
    readonly spec: IpaConsonantAcousticSpec;
    readonly ipa: string;
    readonly unreleased: boolean;
    readonly sonorant: boolean;
}
export interface IpaSingingSyllableSpec {
    readonly displayText: string;
    readonly phoneticText: string;
    readonly stress: 0 | 1 | 2;
    readonly wordInitial: boolean;
    readonly wordFinal: boolean;
    readonly onset: readonly IpaSingingConsonantItem[];
    readonly medialSeg: ParsedIpaSegment | null;
    readonly medialVowelTarget: IpaVowelAcousticTarget | null;
    readonly nucleusSeg: ParsedIpaSegment;
    readonly primaryVowelTarget: IpaVowelAcousticTarget;
    readonly offglideSeg: ParsedIpaSegment | null;
    readonly offglideVowelTarget: IpaVowelAcousticTarget | null;
    readonly coda: readonly IpaSingingConsonantItem[];
}
export interface ResolvedIpaSingingNoteItem {
    readonly kind: 'lyric' | 'melisma' | 'rest';
    readonly displayText: string;
    readonly phoneticText: string;
    readonly syllable?: IpaSingingSyllableSpec;
    readonly isContinuationPlus?: boolean;
}
export interface IpaClusterSegmentPlan {
    readonly item: IpaSingingConsonantItem;
    readonly rawDurSec: number;
    readonly closureFrac: number;
}
export declare function isDelimitedIpaLyric(raw: string): boolean;
/**
 * Check whether a lyric string contains universal (non-American-English-subset) IPA features,
 * protecting plain ASCII `'q'` / `'y'` in un-delimited orthographic lyrics (`"sky"`, `"quick"`).
 */
export declare function isUniversalIpaSingingLyric(rawLyric: string): boolean;
/**
 * Determine whether a single note inside a `zh` / `ja` / `en` score should render via
 * the universal IPA singing path (e.g. `{ pitch: 'G4', beats: 1, lyric: '[kʷɔːŋ]' }`).
 * In `'en'` scores, pure American English `/stɑːɹ/` or `/ˈdaɪ.mənd/` stays on the native `'en'` path.
 */
export declare function isCrossLanguageIpaNoteLyric(rawLyric: string, hostLang: SingingLanguage): boolean;
/**
 * Parse a single IPA note lyric (e.g. `"[kʷɔːŋ]"`, `"/sakɯɾa/"`, `"[bʱa]"`) into an `IpaSingingSyllableSpec`.
 */
export declare function parseSingleIpaSingingLyric(rawLyric: string, voice?: PhoneticsVoice, vtScale?: number): IpaSingingSyllableSpec;
/**
 * Resolve an entire `VocalScore` (`lang: 'ipa'`) into per-note IPA singing specs,
 * supporting `+` multi-syllable continuation and `-` / `~` / `ー` melisma ties.
 */
export declare function resolveIpaNoteLyrics(notes: readonly SingingNote[], parsedMidis: readonly (number | null)[], voice?: PhoneticsVoice, vtScale?: number): ResolvedIpaSingingNoteItem[];
/**
 * Estimate pre-utterance segment durations for an IPA onset consonant cluster (`0..3` consonants).
 */
export declare function buildIpaOnsetClusterPlan(syl: IpaSingingSyllableSpec | undefined, consonantVelocity: number): {
    segments: IpaClusterSegmentPlan[];
    rawPreSec: number;
    category: OnsetPitchCategory;
    startsVoiceless: boolean;
};
