export type AcousticSegmentClass =
  | 'voiceless-obs'
  | 'voiced-obs'
  | 'nasal-liquid'
  | 'vowel'
  | 'syllable'
  | 'other';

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

export type PolyphoneOverrideMap =
  | ReadonlyMap<string | number, string>
  | Readonly<Record<string, string>>;

export interface ConvertTextOptions {
  intervalIndex?: number;
  timeSec?: number;
  polyphoneOverrides?: PolyphoneOverrideMap;
  /** Skip per-character polyphone candidate enumeration when caller only needs Pinyin/IPA output. */
  skipPolyphones?: boolean;
}

export interface MandarinConvertOptions extends MandarinIpaConfigOverrides, ConvertTextOptions {}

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
  neutralTone: Omit<NeutralToneConfig, 'voicingInNeutral'> & { voicingInNeutral?: boolean };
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

function normalizeIpaPreset(preset: unknown): IpaPreset {
  return preset === 'sinological' || preset === 'broad' || preset === 'strict'
    ? preset
    : 'sinological';
}

export function getPresetIpaGranular(preset: IpaPreset): IpaGranularConfig {
  switch (preset) {
    case 'broad':
      return {
        apicalVowel: 'strict-approximant',
        rInitial: 'ɻ',
        retroflex: 'tʂ',
        tieBar: false,
        narrowVowels: false,
        scriptG: false
      };
    case 'strict':
      return {
        apicalVowel: 'strict-fricative',
        rInitial: 'ʐ',
        retroflex: 'ʈʂ',
        tieBar: true,
        narrowVowels: true,
        scriptG: true
      };
    case 'sinological':
    default:
      return {
        apicalVowel: 'sinological',
        rInitial: 'ʐ',
        retroflex: 'ʈʂ',
        tieBar: false,
        narrowVowels: false,
        scriptG: true
      };
  }
}

function deepFreezeConfig(config: MandarinIpaConfig): MandarinIpaConfig {
  Object.freeze(config.sandhi);
  Object.freeze(config.neutralTone);
  Object.freeze(config.ipaGranular);
  Object.freeze(config.customDict);
  return Object.freeze(config);
}

export const DEFAULT_MANDARIN_CONFIG: MandarinIpaConfig = deepFreezeConfig({
  pinyinFormat: 'tone-marks',
  ipaPreset: 'sinological',
  ipaToneStyle: 'chao-contour',
  sandhi: {
    thirdTone: true,
    halfThirdTone: false,
    yiSandhi: true,
    buSandhi: true,
    neutralParticles: true,
    reduplication: true
  },
  erhua: 'auto',
  neutralTone: {
    mark: 'none',
    reduceVowel: true,
    voicingInNeutral: false
  },
  zeroInitial: 'bare',
  ipaGranular: getPresetIpaGranular('sinological'),
  punctuationMode: 'ignore',
  digitMode: 'verbalize',
  latinInIpa: 'keep',
  customDict: {}
});

export function createDefaultMandarinConfig(
  overrides?: MandarinIpaConfigOverrides
): MandarinIpaConfig {
  const preset = normalizeIpaPreset(overrides?.ipaPreset ?? DEFAULT_MANDARIN_CONFIG.ipaPreset);
  const presetGranular = getPresetIpaGranular(preset);
  return {
    pinyinFormat: overrides?.pinyinFormat ?? DEFAULT_MANDARIN_CONFIG.pinyinFormat,
    ipaPreset: preset,
    ipaToneStyle: overrides?.ipaToneStyle ?? DEFAULT_MANDARIN_CONFIG.ipaToneStyle,
    sandhi: {
      thirdTone: overrides?.sandhi?.thirdTone ?? DEFAULT_MANDARIN_CONFIG.sandhi.thirdTone,
      halfThirdTone:
        overrides?.sandhi?.halfThirdTone ?? DEFAULT_MANDARIN_CONFIG.sandhi.halfThirdTone,
      yiSandhi: overrides?.sandhi?.yiSandhi ?? DEFAULT_MANDARIN_CONFIG.sandhi.yiSandhi,
      buSandhi: overrides?.sandhi?.buSandhi ?? DEFAULT_MANDARIN_CONFIG.sandhi.buSandhi,
      neutralParticles:
        overrides?.sandhi?.neutralParticles ?? DEFAULT_MANDARIN_CONFIG.sandhi.neutralParticles,
      reduplication:
        overrides?.sandhi?.reduplication ?? DEFAULT_MANDARIN_CONFIG.sandhi.reduplication
    },
    erhua: overrides?.erhua ?? DEFAULT_MANDARIN_CONFIG.erhua,
    neutralTone: {
      mark: overrides?.neutralTone?.mark ?? DEFAULT_MANDARIN_CONFIG.neutralTone.mark,
      reduceVowel:
        overrides?.neutralTone?.reduceVowel ?? DEFAULT_MANDARIN_CONFIG.neutralTone.reduceVowel,
      voicingInNeutral:
        overrides?.neutralTone?.voicingInNeutral ??
        DEFAULT_MANDARIN_CONFIG.neutralTone.voicingInNeutral
    },
    zeroInitial: overrides?.zeroInitial ?? DEFAULT_MANDARIN_CONFIG.zeroInitial,
    ipaGranular: {
      apicalVowel: overrides?.ipaGranular?.apicalVowel ?? presetGranular.apicalVowel,
      rInitial: overrides?.ipaGranular?.rInitial ?? presetGranular.rInitial,
      retroflex: overrides?.ipaGranular?.retroflex ?? presetGranular.retroflex,
      tieBar: overrides?.ipaGranular?.tieBar ?? presetGranular.tieBar,
      narrowVowels: overrides?.ipaGranular?.narrowVowels ?? presetGranular.narrowVowels,
      scriptG: overrides?.ipaGranular?.scriptG ?? presetGranular.scriptG
    },
    punctuationMode: overrides?.punctuationMode ?? DEFAULT_MANDARIN_CONFIG.punctuationMode,
    digitMode: overrides?.digitMode ?? DEFAULT_MANDARIN_CONFIG.digitMode,
    latinInIpa: overrides?.latinInIpa ?? DEFAULT_MANDARIN_CONFIG.latinInIpa,
    customDict:
      overrides?.customDict && typeof overrides.customDict === 'object'
        ? { ...overrides.customDict }
        : {}
  };
}
