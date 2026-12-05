/**
 * klatt-lf-synth/singing — English Singing Lyric Parser, Multi-Syllable `+` Continuation,
 * Cross-Beat Liaison (Resyllabification), & Acoustic Locus Helpers
 *
 * Zero external dependencies: reuses `src/frontends/english/{parser,acousticTables,lexicon}`.
 */
import type { VoiceGender } from '../dsp.js';
import type { EnglishConsonantSpec, FormantQuad } from '../frontends/english/types.js';
import type { OnsetPitchCategory } from './pitchModel.js';
import type { SingingLanguage, SingingNote } from './types.js';
export declare const MELISMA_LYRIC_TOKENS: ReadonlySet<string>;
export declare const SYLLABLE_CONT_TOKENS: ReadonlySet<string>;
export declare const ENGLISH_CLOSED_CONSONANT_SPECS: ReadonlySet<string>;
export declare const ENGLISH_SINGING_EXTRA_VOWELS: Readonly<Record<VoiceGender, Readonly<Record<string, FormantQuad>>>>;
/**
 * Auto-detect `'zh' | 'ja' | 'en' | 'ipa'` from score note lyrics without false positives on
 * Mandarin Pinyin (`chun, guang, xing`), Japanese Romaji (`sakura`), or American English IPA (`/ˈdaɪ.mənd/`).
 */
export declare function detectSingingLanguage(notes: readonly {
    lyric?: string;
}[]): SingingLanguage;
export interface EnglishSingingConsonantItem {
    sym: string;
    specKey: string;
    ipa: string;
    fromLiaison?: boolean;
}
export interface EnglishSingingSyllableSpec {
    word: string;
    displayText: string;
    phoneticText: string;
    stress: number;
    wordInitial: boolean;
    wordFinal: boolean;
    onset: EnglishSingingConsonantItem[];
    nucleus: string;
    primaryVowelKey: string;
    offglideVowelKey: string | null;
    isDiphthong: boolean;
    isSyllabicRhotic: boolean;
    coda: EnglishSingingConsonantItem[];
}
export interface ResolvedEnglishNoteItem {
    kind: 'lyric' | 'melisma' | 'rest';
    displayText: string;
    phoneticText: string;
    syllable?: EnglishSingingSyllableSpec;
    isContinuationPlus?: boolean;
    liaisonEventLabel?: string;
}
export declare function resolveEnglishOnsetSpecKey(sym: string, idxInOnset: number, onsetSyms: readonly string[], stress: number, forceAsp: boolean, wordInitial: boolean, fromLiaison?: boolean): string;
export declare function resolveEnglishCodaSpecKey(sym: string): string;
export declare function resolveEnglishNoteLyrics(notes: readonly SingingNote[], parsedMidis: readonly (number | null)[]): ResolvedEnglishNoteItem[];
export declare function applyEnglishCrossBeatLiaison(resolved: ResolvedEnglishNoteItem[], legatoFlags: readonly boolean[]): void;
export interface EnglishClusterSegmentPlan {
    item: EnglishSingingConsonantItem;
    spec: EnglishConsonantSpec;
    rawDurSec: number;
    closureFrac: number;
}
export declare function buildEnglishOnsetClusterPlan(syl: EnglishSingingSyllableSpec | undefined, consonantVelocity: number): {
    segments: EnglishClusterSegmentPlan[];
    rawPreSec: number;
    category: OnsetPitchCategory;
    startsVoiceless: boolean;
};
export declare function getEnglishConsonantLocus(spec: EnglishConsonantSpec, refVowelForm: readonly [number, number, number, number], gender: VoiceGender, invVt: number, formantScale: readonly [number, number, number, number]): [number, number, number, number];
