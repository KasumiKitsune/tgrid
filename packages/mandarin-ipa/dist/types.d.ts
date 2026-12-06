export type AcousticSegmentClass = 'voiceless-obs' | 'voiced-obs' | 'nasal-liquid' | 'vowel' | 'syllable' | 'other';
export type PunctuationMode = 'ignore' | 'attach-prev' | 'keep';
export type IpaPreset = 'sinological' | 'broad' | 'strict';
export type IpaToneStyle = 'chao-contour' | 'chao-single' | 'superscript' | 'digits' | 'none';
export type PinyinFormat = 'tone-marks' | 'tone-numbers' | 'tone-numbers-v' | 'toneless';
export type DigitMode = 'keep' | 'verbalize';
export type ErhuaMode = 'auto' | 'off';
export type NeutralToneMark = 'none' | 'dot' | 'zero';
export type ZeroInitialMode = 'bare' | 'glottal';
export type LatinInIpaMode = 'keep' | 'skip';
export type ApicalVowelStyle = 'sinological' | 'strict-fricative' | 'strict-approximant';
export type RInitialStyle = 'ʐ' | 'ɻ';
export type RetroflexStyle = 'ʈʂ' | 'tʂ';
export type MandarinTone = 0 | 1 | 2 | 3 | 4;
export interface SandhiConfig {
    thirdTone: boolean;
    halfThirdTone: boolean;
    yiSandhi: boolean;
    buSandhi: boolean;
    neutralParticles: boolean;
    reduplication: boolean;
}
export interface NeutralToneConfig {
    mark: NeutralToneMark;
    reduceVowel: boolean;
    voicingInNeutral: boolean;
}
export interface IpaGranularConfig {
    apicalVowel: ApicalVowelStyle;
    rInitial: RInitialStyle;
    retroflex: RetroflexStyle;
    tieBar: boolean;
    narrowVowels: boolean;
    scriptG: boolean;
}
export interface MandarinIpaConfig {
    pinyinFormat: PinyinFormat;
    ipaPreset: IpaPreset;
    ipaToneStyle: IpaToneStyle;
    sandhi: SandhiConfig;
    erhua: ErhuaMode;
    neutralTone: NeutralToneConfig;
    zeroInitial: ZeroInitialMode;
    ipaGranular: IpaGranularConfig;
    punctuationMode: PunctuationMode;
    digitMode: DigitMode;
    latinInIpa: LatinInIpaMode;
    customDict: Record<string, string>;
}
export interface MandarinIpaConfigOverrides {
    pinyinFormat?: PinyinFormat;
    ipaPreset?: IpaPreset;
    ipaToneStyle?: IpaToneStyle;
    sandhi?: Partial<SandhiConfig>;
    erhua?: ErhuaMode;
    neutralTone?: Partial<NeutralToneConfig>;
    zeroInitial?: ZeroInitialMode;
    ipaGranular?: Partial<IpaGranularConfig>;
    punctuationMode?: PunctuationMode;
    digitMode?: DigitMode;
    latinInIpa?: LatinInIpaMode;
    customDict?: Record<string, string>;
}
export type PolyphoneOverrideMap = ReadonlyMap<string | number, string> | Readonly<Record<string, string>>;
export interface ConvertTextOptions {
    intervalIndex?: number;
    timeSec?: number;
    polyphoneOverrides?: PolyphoneOverrideMap;
    /** Skip per-character polyphone candidate enumeration when caller only needs Pinyin/IPA output. */
    skipPolyphones?: boolean;
}
export interface MandarinConvertOptions extends MandarinIpaConfigOverrides, ConvertTextOptions {
}
export interface PolyphoneCandidate {
    intervalIndex: number;
    charIndex: number;
    char: string;
    context: string;
    selectedPinyin: string;
    candidates: string[];
    timeSec?: number;
}
export type SyllableUnitKind = 'hanzi' | 'latin' | 'digit' | 'punctuation' | 'silence' | 'other';
export interface ConvertedSyllableUnit {
    kind: SyllableUnitKind;
    sourceText: string;
    pinyin: string;
    ipa: string;
    tone?: MandarinTone;
    isHalfThird?: boolean;
    isErhua?: boolean;
    durationWeight: number;
    acousticClass: AcousticSegmentClass;
    /** Optional codepoint start/end offsets in the input string */
    sourceCharStart?: number;
    sourceCharEnd?: number;
}
export interface ParsedPinyinSyllable {
    raw: string;
    initial: string;
    final: string;
    bare: string;
    tone: MandarinTone;
    isErhua: boolean;
    isValid: boolean;
}
export interface IpaConversionOptions {
    preset: IpaPreset;
    toneStyle: IpaToneStyle;
    neutralTone: Omit<NeutralToneConfig, 'voicingInNeutral'> & {
        voicingInNeutral?: boolean;
    };
    zeroInitial: ZeroInitialMode;
    granular: IpaGranularConfig;
    isHalfThird?: boolean;
    prevTone?: MandarinTone;
}
export interface ConvertPinyinResult {
    sourceText: string;
    pinyinText: string;
    ipaText: string;
    syllables: ConvertedSyllableUnit[];
}
export interface ConvertTextResult extends ConvertPinyinResult {
    polyphones: PolyphoneCandidate[];
}
export declare function getPresetIpaGranular(preset: IpaPreset): IpaGranularConfig;
export declare const DEFAULT_MANDARIN_CONFIG: MandarinIpaConfig;
export declare function createDefaultMandarinConfig(overrides?: MandarinIpaConfigOverrides): MandarinIpaConfig;
