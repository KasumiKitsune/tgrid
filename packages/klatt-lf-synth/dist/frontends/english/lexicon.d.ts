/**
 * klatt-lf-synth — English Lexicon, Morphophonemic Inflection, Rule G2P & Pluggable External G2P Hook
 *
 * Provides:
 *  - Curated teaching, high-frequency everyday & irregular `ENGLISH_LEXICON` (null-prototype frozen map)
 *  - Connected-speech `FUNCTION_WEAK_FORMS` & `CLAUSE_FINAL_ENCLITIC_PRONOUNS`
 *  - Pluggable external G2P / dictionary hook (`registerEnglishG2P` / `clearEnglishG2P` / `getEnglishG2P`)
 *  - Morphophonemic inflection/derivation analyzer, cardinal numbers, and enhanced orthographic fallback G2P
 */
import type { EnglishG2PResolver, EnglishG2PResult } from './types.js';
export declare const ARPABET_VOWELS: ReadonlySet<string>;
export declare const ARPABET_CONSONANTS: ReadonlySet<string>;
export declare function registerEnglishG2P(resolver: EnglishG2PResolver | null): void;
export declare function clearEnglishG2P(): void;
export declare function getEnglishG2P(): EnglishG2PResolver | null;
export declare function resolveExternalEnglishG2P(rawWord: string): EnglishG2PResult | null;
export declare const ENGLISH_LEXICON: Readonly<Record<string, string>>;
export declare const FUNCTION_WEAK_FORMS: Readonly<Record<string, string>>;
export declare const CONNECTED_LEXICAL_REDUCTIONS: Readonly<Record<string, string>>;
export declare const CLAUSE_FINAL_ENCLITIC_PRONOUNS: Readonly<Record<string, string>>;
export declare function englishNumberToArpabet(numStr: string): string;
export declare const ENGLISH_LETTER_NAMES: Readonly<Record<string, string>>;
export declare const KNOWN_ACRONYMS: ReadonlySet<string>;
export declare function fallbackEnglishWordToArpabet(rawWord: string, depth?: number): string;
