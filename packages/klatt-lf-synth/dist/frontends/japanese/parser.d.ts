/**
 * klatt-lf-synth — Pure-Rule Hiragana, Katakana & Hepburn/Kunrei Romaji Mora Parser
 * and Phonological Context Resolver (Sokuon, 4-Way Moraic Nasal, Loanword Digraphs,
 * Labiodental Voiced Fricative /v/, Zero-Dep High-Freq Kanji Fallback & Devoicing)
 */
import type { JapaneseInputLike, JapanesePauseToken, JapaneseSyllableToken, MoraicNasalAllophone, ParsedJapaneseToken } from './types.js';
export declare const VOICELESS_OBSTRUENTS: ReadonlySet<string>;
export declare function isJapaneseSyllableToken(tok: ParsedJapaneseToken): tok is JapaneseSyllableToken;
export declare function isJapanesePauseToken(tok: ParsedJapaneseToken): tok is JapanesePauseToken;
export declare function parseWordToMoras(rawWord: string): JapaneseSyllableToken[];
export declare function parseJapaneseSequence(input: JapaneseInputLike): ParsedJapaneseToken[];
export declare function resolveMoraicNasalAllophone(nextSyl: ParsedJapaneseToken | null | undefined): MoraicNasalAllophone;
export declare function annotatePhraseProsodyAndDevoicing(tokens: ParsedJapaneseToken[], devoicingEnabled: boolean): void;
