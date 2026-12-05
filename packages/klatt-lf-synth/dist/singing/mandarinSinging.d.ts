/**
 * klatt-lf-synth/singing — Mandarin Lyric Polyphone Disambiguation & Erhua Singing Decomposition
 *
 * Implements:
 *  1. Cross-note whole-phrase Mandarin polyphone disambiguation (`resolveMandarinSingingLyrics`):
 *     Reconstructs contiguous Hanzi clauses across melisma/tie tokens (`-`, `~`, `ー`, `_slur_`)
 *     so split words like `长(G3) - (A3) 亭(C4)` resolve to `chang2 ting2` while `长(G3) 大(A3)`
 *     resolves to `zhang3 da4`, with zero external runtime dependencies via unified `builtinHanzi`.
 *  2. Singing-specific Erhua (`儿化韵`) decomposition (`decomposeMandarinSingingSyllable` &
 *     `computeErhuaSingingSplit`):
 *     Unlike speech where rhotic coloration starts early, singing erhua (`"花儿"`, `"鸟儿"`,
 *     `"一点儿"`, `"hua1r"`) sustains a 100% pure non-retroflex primary vowel nucleus across
 *     the first 82%–88% of the note (and 100% of intermediate melisma notes), gliding smoothly
 *     into `offglideKey = 'er_r'` (low F3 ~1555–1710 Hz `[ɚ]`) only in the final 60–100 ms.
 */
import { SINGING_HANZI_PINYIN, SINGING_POLYPHONE_PHRASES } from '../frontends/mandarin/builtinHanzi.js';
export { SINGING_HANZI_PINYIN, SINGING_POLYPHONE_PHRASES };
export interface MandarinSingingSyllableDecomp {
    initial: string;
    final: string;
    stemFinal: string;
    lexicalTone: number;
    /** Canonical tone-numbered pinyin (e.g. 'chang2', 'zhang3', 'hua1r', 'dian3r'). */
    pinyin: string;
    /** Tone-marked pinyin display string (e.g. 'cháng', 'zhǎng', 'huār', 'diǎnr'). */
    marked: string;
    /** IPA vowel label for phonetic ground-truth alignment. */
    ipa: string;
    medialKey: string | null;
    nucleusKey: string;
    offglideKey: string | null;
    coda: 'n' | 'ng' | null;
    isErhua: boolean;
}
export interface ResolvedMandarinSingingNote {
    index: number;
    kind: 'lyric' | 'melisma' | 'rest';
    rawLyric: string;
    displayText: string;
    phoneticText: string;
    pinyin: string;
    marked: string;
    initial: string;
    final: string;
    stemFinal: string;
    lexicalTone: number;
    medialKey: string | null;
    nucleusKey: string;
    offglideKey: string | null;
    coda: 'n' | 'ng' | null;
    isErhua: boolean;
}
export interface ErhuaSingingDurationSplit {
    mainVowelDurSec: number;
    erhuaOffglideDurSec: number;
    nonRetroflexRatio: number;
}
/**
 * Compute the singing duration split for an erhua (`儿化韵`) note so that:
 *  - The first 82%–88%+ of the note sustains a pure non-retroflex main vowel nucleus.
 *  - Only the final 60–100 ms (on standard notes >= 360 ms) glides smoothly into `er_r` `[ɚ]`.
 */
export declare function computeErhuaSingingSplit(rimeDurSec: number): ErhuaSingingDurationSplit;
/**
 * Decompose a single Mandarin singing syllable (Pinyin such as `"hua1r"`, `"chang2"`,
 * `"dian3r"` or Hanzi such as `"花儿"`, `"鸟儿"`, `"一点儿"`) into singing sub-syllabic targets.
 *
 * For erhua syllables (`isErhua = true`), `nucleusKey` is strictly the pure non-retroflex
 * stem vowel (e.g. `a_mid` for `花儿`, `a_back` for `鸟儿`, `ian_e` for `一点儿`),
 * and `offglideKey` is `'er_r'` so retroflexion is deferred to the final 60–100 ms.
 */
export declare function decomposeMandarinSingingSyllable(lyricOrPinyin: string): MandarinSingingSyllableDecomp;
/**
 * Resolve an entire score's Mandarin note lyrics with cross-melisma phrase polyphone
 * disambiguation and singing erhua decomposition.
 */
export declare function resolveMandarinSingingLyrics(rawNoteLyrics: readonly string[]): ResolvedMandarinSingingNote[];
