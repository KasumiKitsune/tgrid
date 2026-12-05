/**
 * klatt-lf-synth — Mandarin Pinyin & Hanzi Fallback Parser + Final Trajectory Segmenter
 */
import { MANDARIN_NEUTRAL_TONE_WORDS } from './builtinHanzi.js';
import type { DecomposedFinal, HanziResolverFn, MandarinInputLike, MandarinNumberSyllable, MandarinParseOptions, ParsedPinyinToken } from './types.js';
export { MANDARIN_NEUTRAL_TONE_WORDS };
export declare function formatMarkedPinyin(base: string, tone: number): string;
export declare function convertArabicNumberToMandarin(numStr: string, options?: {
    isYear?: boolean;
}): MandarinNumberSyllable[];
export declare function registerHanziResolver(resolverFn: HanziResolverFn | null): void;
export declare function clearHanziResolver(): void;
export declare function getHanziResolver(): HanziResolverFn | null;
export declare function parsePinyinSequence(input: MandarinInputLike, options?: MandarinParseOptions): ParsedPinyinToken[];
export declare function decomposeFinal(initial: string, final: string, surfaceTone?: number): DecomposedFinal;
/**
 * Map a parsed Mandarin initial + final pair to its IPA vowel-nucleus label.
 */
export declare function getVowelPhoneIpa(initial: string, final: string): string;
export declare function selectInitialCode(initial: string, final: string): string;
