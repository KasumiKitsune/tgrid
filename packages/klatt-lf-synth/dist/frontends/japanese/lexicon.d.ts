/**
 * klatt-lf-synth — Built-in Tokyo Pitch Accent Lexicon, Kanji Normalizer &
 * Pluggable External Japanese Lexicon / Accent-Kernel Hook
 */
import type { JapaneseLexiconResolver, JapaneseLexiconResult } from './types.js';
export interface TokyoAccentLexiconEntry {
    accent?: number;
    finalWa?: boolean;
    finalE?: boolean;
    isCopula?: boolean;
    split?: readonly string[];
}
export type KanaTuple = readonly [cons: string, vowel: string, romaji: string];
export type RomajiTuple = readonly [
    pattern: string,
    cons: string,
    vowel: string,
    kana: string,
    romaji: string
];
/**
 * Register a pluggable external Japanese lexicon / morphological reading &
 * pitch-accent resolver (e.g., Kuromoji, UniDic, or custom domain glossary).
 * Pass `null` to clear and revert to built-in rules.
 */
export declare function registerJapaneseLexicon(resolver: JapaneseLexiconResolver | null): void;
/**
 * Clear any registered external Japanese lexicon resolver.
 */
export declare function clearJapaneseLexicon(): void;
/**
 * Retrieve the currently active external Japanese lexicon resolver, or `null`.
 */
export declare function getJapaneseLexicon(): JapaneseLexiconResolver | null;
export declare function katakanaToHiraganaPreserveChoon(str: string): string;
export declare const KANA_DIGRAPHS: Readonly<Record<string, KanaTuple>>;
export declare const KANA_MONOGRAPHS: Readonly<Record<string, KanaTuple>>;
export declare const ROMAJI_CV_TABLE: readonly RomajiTuple[];
export declare const MACRON_MAP: Readonly<Record<string, string>>;
export declare const ACCENT_CHARS: ReadonlySet<string>;
export declare const JAPANESE_KANJI_RE: RegExp;
export declare const JAPANESE_KANJI_GLOBAL_RE: RegExp;
export declare const KANJI_PHRASE_REPLACEMENTS: readonly (readonly [string, string])[];
export declare const KANJI_PHRASE_REPLACEMENTS_SORTED: readonly (readonly [string, string])[];
export declare const TOKYO_ACCENT_LEXICON: ReadonlyMap<string, TokyoAccentLexiconEntry>;
/**
 * Enclitic case, topic, binding, and conjunctive particles (sorted longest first)
 * that attach prosodically to the preceding noun/stem within a single Accentual Phrase.
 */
export declare const ENCLITIC_PARTICLES_SORTED: readonly {
    readonly kana: string;
    readonly finalWa?: boolean;
    readonly finalE?: boolean;
    readonly flattenOdaka?: boolean;
    readonly copula?: boolean;
}[];
/**
 * Resolve stem + enclitic particle prosody when a Bunsetsu word is not an atomic root
 * in TOKYO_ACCENT_LEXICON (e.g. "てんきは", "とうきょうの", "ふじさんと", "さくらが", "がくせいです").
 */
export declare function resolveBunsetsuStemAndParticle(cleanKanaKey: string): {
    stemEntry: TokyoAccentLexiconEntry | null;
    stemKana: string;
    particle: (typeof ENCLITIC_PARTICLES_SORTED)[number] | null;
};
export declare function formatJapaneseLexiconResult(result: JapaneseLexiconResult): string | null;
export declare function preprocessKanjiAndSplits(raw: string): string;
export declare function expandKnownConnectedPhrases(word: string): readonly string[];
/**
 * Resolve a single whitespace/punctuation-free surface chunk into accent-marked
 * sub-words, prioritizing the registered external lexicon (if any) and falling
 * back smoothly to the built-in Tokyo accent & core Kanji tables.
 */
export declare function resolveSurfaceChunkToSubWords(chunk: string): string[];
