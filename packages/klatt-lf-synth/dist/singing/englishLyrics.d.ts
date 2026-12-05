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
 * Auto-detect `'zh' | 'ja' | 'en'` from score note lyrics without false positives on
 * Mandarin Pinyin (`chun, guang, xing`) or Japanese Romaji (`sakura`).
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
/**
 * Resolve all notes in an English `VocalScore` into structured syllables, handling:
 *  1. Multi-syllable words across `+` continuation notes (`"twinkle" +`, `"wonder" +`, `"above" +`, `"diamond" +`)
 *     including melisma `-` interleaved within a word (`"wonder" - +`).
 *  2. Split-syllable note pairs (`"twin" "kle"`, `"lit" "tle"`, `"won" "der"`, `"a" "bove"`, `"dia" "mond"`,
 *     or hyphenated `"twin-" "-kle"`).
 *  3. Direct `/IPA/` or ARPAbet (`"S K AY1"`).
 */
export declare function resolveEnglishNoteLyrics(notes: readonly SingingNote[], parsedMidis: readonly (number | null)[]): ResolvedEnglishNoteItem[];
/**
 * Apply English Cross-Beat Liaison (Resyllabification):
 * When a syllable's final note (after any melisma chain) ends with a linkable consonant
 * (e.g. `up` `-P`, `like` `-K`, `in` `-N`, `what` `-T`, `hold` `-D` in `hold on`, `diamond` `-D` in `diamond in`)
 * and the immediately following note is `legato`, pitched, non-rest, non-melisma, and has
 * ZERO onset consonants (`onset.length === 0`, e.g. `above`, `a`, `in`, `on`),
 * transfer that final coda consonant into the next note's pre-utterance `onset`!
 */
export declare function applyEnglishCrossBeatLiaison(resolved: ResolvedEnglishNoteItem[], legatoFlags: readonly boolean[]): void;
export interface EnglishClusterSegmentPlan {
    item: EnglishSingingConsonantItem;
    spec: EnglishConsonantSpec;
    rawDurSec: number;
    closureFrac: number;
}
/**
 * Estimate raw pre-utterance duration and segment breakdown for an English onset cluster
 * (`0..3` consonants), enforcing post-`/s/` de-aspiration (`~28 ms` closure + `~12 ms` VOT).
 */
export declare function buildEnglishOnsetClusterPlan(syl: EnglishSingingSyllableSpec | undefined, consonantVelocity: number): {
    segments: EnglishClusterSegmentPlan[];
    rawPreSec: number;
    category: OnsetPitchCategory;
    startsVoiceless: boolean;
};
/**
 * Compute coarticulated locus formants (F1–F4 Hz) for an English consonant given the
 * adjacent vowel/sonorant formant target.
 */
export declare function getEnglishConsonantLocus(spec: EnglishConsonantSpec, refVowelForm: readonly [number, number, number, number], gender: VoiceGender, invVt: number, formantScale: readonly [number, number, number, number]): [number, number, number, number];
