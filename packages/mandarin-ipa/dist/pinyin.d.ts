import { buildIpaOptionsFromConfig, countPinyinToneDiacritics, formatIpaTone, formatPinyinSyllable, parsePinyinSyllable, pinyinSyllableToIpa } from './ipaRules.js';
import { applyMandarinSandhi, type SandhiSyllableInput, type SandhiSyllableOutput } from './sandhi.js';
import { createDefaultMandarinConfig, DEFAULT_MANDARIN_CONFIG, getPresetIpaGranular, type AcousticSegmentClass, type ApicalVowelStyle, type ConvertedSyllableUnit, type ConvertPinyinResult, type ConvertTextOptions, type ConvertTextResult, type DigitMode, type ErhuaMode, type IpaConversionOptions, type IpaGranularConfig, type IpaPreset, type IpaToneStyle, type LatinInIpaMode, type MandarinConvertOptions, type MandarinIpaConfig, type MandarinIpaConfigOverrides, type MandarinTone, type NeutralToneConfig, type NeutralToneMark, type ParsedPinyinSyllable, type PinyinFormat, type PolyphoneCandidate, type PolyphoneOverrideMap, type PunctuationMode, type RetroflexStyle, type RInitialStyle, type SandhiConfig, type SyllableUnitKind, type ZeroInitialMode } from './types.js';
export { applyMandarinSandhi, buildIpaOptionsFromConfig, countPinyinToneDiacritics, createDefaultMandarinConfig, DEFAULT_MANDARIN_CONFIG, formatIpaTone, formatPinyinSyllable, getPresetIpaGranular, parsePinyinSyllable, pinyinSyllableToIpa };
export type { AcousticSegmentClass, ApicalVowelStyle, ConvertedSyllableUnit, ConvertPinyinResult, ConvertTextOptions, ConvertTextResult, DigitMode, ErhuaMode, IpaConversionOptions, IpaGranularConfig, IpaPreset, IpaToneStyle, LatinInIpaMode, MandarinConvertOptions, MandarinIpaConfig, MandarinIpaConfigOverrides, MandarinTone, NeutralToneConfig, NeutralToneMark, ParsedPinyinSyllable, PinyinFormat, PolyphoneCandidate, PolyphoneOverrideMap, PunctuationMode, RetroflexStyle, RInitialStyle, SandhiConfig, SandhiSyllableInput, SandhiSyllableOutput, SyllableUnitKind, ZeroInitialMode };
export declare function isWholeSilenceTag(text: string): boolean;
export declare function applyPunctuationModeToUnits(units: readonly ConvertedSyllableUnit[], mode: PunctuationMode): ConvertedSyllableUnit[];
export interface ExplicitToneParse {
    tone: MandarinTone;
    isHalfThird: boolean;
}
export declare function parseExplicitChaoTone(str: string): ExplicitToneParse | null;
export declare function parseExplicitMultiDigitChao(str: string): ExplicitToneParse | null;
/**
 * Zero-dependency multi-syllable Pinyin phrase/sentence converter.
 * Parses space-, apostrophe-, or connected multi-syllable Pinyin strings,
 * runs prosodic tone sandhi (`applyMandarinSandhi`), and formats both Pinyin and IPA.
 */
export declare function convertPinyinSequence(pinyinText: string, overrides?: MandarinIpaConfigOverrides): ConvertPinyinResult;
/**
 * Convenience zero-dependency helper returning only the converted IPA string for a Pinyin sequence.
 */
export declare function pinyinToIpa(pinyinText: string, overrides?: MandarinIpaConfigOverrides): string;
