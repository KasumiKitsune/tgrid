/**
 * klatt-lf-synth — Three-Layer English Parser (IPA + ARPAbet + External/Built-in G2P) & Syllabifier
 *
 * Implements Maximal Onset Principle syllabification, positional IPA formatting,
 * natural punctuation boundary pause hierarchy, connected-speech function-word weakening,
 * Wh-question vs Yes/No question clause detection, and seamless integration with
 * external `registerEnglishG2P` resolvers returning ARPAbet or IPA.
 */
import type { EnglishInputLike, ParsedEnglishToken } from './types.js';
interface PhoneItem {
    type: 'C' | 'V';
    sym: string;
    stress?: number;
    defaultStress?: number;
    forceAsp?: boolean;
    sylBreakBefore?: boolean;
    sylBreakBeforeOnly?: boolean;
}
export declare function isValidEnglishOnset(consList: readonly string[]): boolean;
export declare function isAspiratedOnsetStop(sym: string, idxInOnset: number, onsetArr: readonly string[], stress: number, forceAsp: boolean, wordInitial: boolean): boolean;
export declare function formatPhoneIpa(sym: string, position?: 'onset' | 'nucleus' | 'coda', afterS?: boolean, stressed?: boolean, wordInitial?: boolean, forceAsp?: boolean): string;
export declare function syllabifyWordPhones(rawItems: readonly PhoneItem[], displayWord?: string): ParsedEnglishToken[];
export declare function parseIpaWord(rawIpa: string, displayWord?: string): ParsedEnglishToken[];
export declare function parseArpabetTokens(arpaTokens: readonly string[], displayWords?: readonly string[]): ParsedEnglishToken[];
export declare function parseArpabetString(arpaStr: string, displayWord?: string): ParsedEnglishToken[];
export declare function parseEnglishSequence(input: EnglishInputLike): ParsedEnglishToken[];
export {};
