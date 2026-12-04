/**
 * klatt-lf-synth — English Lexicon, Morphophonemic Inflection, Rule G2P & Pluggable External G2P Hook
 *
 * Provides:
 *  - Curated teaching & everyday `ENGLISH_LEXICON` (null-prototype frozen map)
 *  - Connected-speech `FUNCTION_WEAK_FORMS`
 *  - Pluggable external G2P / dictionary hook (`registerEnglishG2P` / `clearEnglishG2P` / `getEnglishG2P`)
 *  - Morphophonemic inflection analyzer (-es, -s, -ed, -ing), cardinal numbers, and rule-based fallback G2P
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
export declare function englishNumberToArpabet(numStr: string): string;
export declare function fallbackEnglishWordToArpabet(rawWord: string): string;
