import { type IpaConversionOptions, type IpaToneStyle, type MandarinIpaConfigOverrides, type MandarinTone, type NeutralToneMark, type ParsedPinyinSyllable, type PinyinFormat } from './types.js';
export declare function countPinyinToneDiacritics(input: string): number;
export declare function parsePinyinSyllable(input: string): ParsedPinyinSyllable;
export declare function formatPinyinSyllable(parsed: Pick<ParsedPinyinSyllable, 'bare' | 'tone' | 'isErhua'>, format: PinyinFormat, neutralMark?: NeutralToneMark): string;
export declare function formatIpaTone(tone: MandarinTone, style: IpaToneStyle, neutralMark?: NeutralToneMark, isHalfThird?: boolean, prevTone?: MandarinTone): string;
export declare function pinyinSyllableToIpa(input: string | ParsedPinyinSyllable, options: IpaConversionOptions): string;
export declare function buildIpaOptionsFromConfig(config?: MandarinIpaConfigOverrides, extra?: {
    isHalfThird?: boolean;
    prevTone?: MandarinTone;
}): IpaConversionOptions;
