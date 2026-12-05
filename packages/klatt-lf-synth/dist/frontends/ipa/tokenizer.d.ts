import type { IpaInputLike, IpaParseOptions, IpaSegmentModifiers, ParsedIpaToken } from './types.js';
export declare const DEFAULT_IPA_MODIFIERS: Readonly<IpaSegmentModifiers>;
export declare function xsampaToIpa(raw: string): string;
export declare function isUniversalIpaString(raw: string): boolean;
/**
 * Selective NFD + homoglyph / legacy ligature / sinological aspiration & colon normalization.
 */
export declare function normalizeIpaString(raw: string, options?: Pick<IpaParseOptions, 'toneDiacriticMode'>): string;
export declare function parseIpaSequence(input: IpaInputLike, options?: IpaParseOptions): ParsedIpaToken[];
