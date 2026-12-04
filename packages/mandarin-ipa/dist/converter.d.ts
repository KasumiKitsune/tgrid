import { isWholeSilenceTag } from './pinyin.js';
import { type ConvertTextOptions, type ConvertTextResult, type MandarinConvertOptions, type MandarinIpaConfig, type PolyphoneCandidate } from './types.js';
export { isWholeSilenceTag };
export interface PinyinProAllItem {
    origin: string;
    pinyin: string;
    polyphonic: string[];
    result: string;
}
export interface PinyinProModule {
    pinyin(text: string, options: {
        type: 'all';
        toneType?: 'symbol' | 'num' | 'none';
        toneSandhi?: boolean;
        v?: boolean;
    }): PinyinProAllItem[];
    segment(text: string, options: {
        format?: number;
        toneType?: 'symbol' | 'num' | 'none';
        toneSandhi?: boolean;
    }): Array<Array<{
        origin: string;
        result: string;
    }>>;
    OutputFormat: {
        readonly AllArray: number;
    };
}
export declare function loadPinyinPro(): Promise<PinyinProModule>;
export interface CustomDictDiagnostic {
    line: number;
    text: string;
    message: string;
}
export declare function parseCustomDictWithDiagnostics(raw: string): {
    dict: Record<string, string>;
    errors: CustomDictDiagnostic[];
};
export declare function convertMandarinText(sourceText: string, configOrOptions?: MandarinConvertOptions | MandarinIpaConfig, extraOptions?: ConvertTextOptions): Promise<ConvertTextResult>;
/**
 * Extract context-disambiguated polyphone candidates from Mandarin Hanzi text.
 */
export declare function extractPolyphones(sourceText: string, configOrOptions?: MandarinConvertOptions | MandarinIpaConfig, extraOptions?: ConvertTextOptions): Promise<PolyphoneCandidate[]>;
/**
 * High-level convenience helper returning the converted IPA string for Hanzi / mixed text.
 */
export declare function mandarinToIpa(sourceText: string, overrides?: MandarinConvertOptions): Promise<string>;
/**
 * High-level convenience helper returning the sandhi-resolved Pinyin string for Hanzi / mixed text.
 */
export declare function mandarinToPinyin(sourceText: string, overrides?: MandarinConvertOptions): Promise<string>;
