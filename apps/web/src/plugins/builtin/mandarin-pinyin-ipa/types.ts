import type { AcousticSegmentClass } from '../../../utils/smartSplit.ts';
import type { PunctuationMode } from '../../../utils/intervalSplit.ts';

export type { PunctuationMode };

export type InputMode = 'tier' | 'manual';
export type TierScope = 'all' | 'selected' | 'playRange';
export type AlignMode = 'mirror-1to1' | 'split-equal' | 'split-acoustic';
export type ManualTargetMode = 'selected-interval' | 'non-empty-intervals' | 'full-span';
export type WriteMode = 'create-new' | 'overwrite-existing' | 'fill-empty-only';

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
}

export interface NeutralToneConfig {
  mark: NeutralToneMark;
  reduceVowel: boolean;
}

export interface IpaGranularConfig {
  apicalVowel: ApicalVowelStyle;
  rInitial: RInitialStyle;
  retroflex: RetroflexStyle;
  tieBar: boolean;
  narrowVowels: boolean;
  scriptG: boolean;
}

export interface MandarinPluginConfig {
  inputMode: InputMode;
  sourceTierIndex: number;
  tierScope: TierScope;
  alignMode: AlignMode;
  manualText: string;
  manualTargetMode: ManualTargetMode;
  writeMode: WriteMode;
  generatePinyin: boolean;
  generateIpa: boolean;
  pinyinTierName: string;
  ipaTierName: string;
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
  /** Optional codepoint start/end offsets in the input string (used for multi-interval phrase mapping) */
  sourceCharStart?: number;
  sourceCharEnd?: number;
}

export interface ConversionPreviewRow {
  intervalIndex: number;
  xmin: number;
  xmax: number;
  sourceText: string;
  pinyinText: string;
  ipaText: string;
  polyphones: PolyphoneCandidate[];
  syllables?: ConvertedSyllableUnit[];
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
  neutralTone: NeutralToneConfig;
  zeroInitial: ZeroInitialMode;
  granular: IpaGranularConfig;
  isHalfThird?: boolean;
  prevTone?: MandarinTone;
}

export interface ConvertTextResult {
  sourceText: string;
  pinyinText: string;
  ipaText: string;
  syllables: ConvertedSyllableUnit[];
  polyphones: PolyphoneCandidate[];
}

export function getPresetIpaGranular(preset: IpaPreset): IpaGranularConfig {
  switch (preset) {
    case 'sinological':
      return {
        apicalVowel: 'sinological',
        rInitial: 'ʐ',
        retroflex: 'ʈʂ',
        tieBar: false,
        narrowVowels: false,
        scriptG: true
      };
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
  }
}

export const DEFAULT_MANDARIN_CONFIG: MandarinPluginConfig = {
  inputMode: 'tier',
  sourceTierIndex: 0,
  tierScope: 'all',
  alignMode: 'mirror-1to1',
  manualText: '',
  manualTargetMode: 'selected-interval',
  writeMode: 'create-new',
  generatePinyin: true,
  generateIpa: true,
  pinyinTierName: 'pinyin',
  ipaTierName: 'ipa',
  pinyinFormat: 'tone-marks',
  ipaPreset: 'sinological',
  ipaToneStyle: 'chao-contour',
  sandhi: {
    thirdTone: true,
    halfThirdTone: false,
    yiSandhi: true,
    buSandhi: true
  },
  erhua: 'auto',
  neutralTone: {
    mark: 'none',
    reduceVowel: true
  },
  zeroInitial: 'bare',
  ipaGranular: getPresetIpaGranular('sinological'),
  punctuationMode: 'ignore',
  digitMode: 'verbalize',
  latinInIpa: 'keep',
  customDict: {}
};

export function createDefaultMandarinConfig(
  overrides?: Partial<MandarinPluginConfig>
): MandarinPluginConfig {
  const preset = overrides?.ipaPreset ?? DEFAULT_MANDARIN_CONFIG.ipaPreset;
  const presetGranular = getPresetIpaGranular(preset);
  return {
    ...DEFAULT_MANDARIN_CONFIG,
    ...overrides,
    sandhi: {
      ...DEFAULT_MANDARIN_CONFIG.sandhi,
      ...(overrides?.sandhi ?? {})
    },
    neutralTone: {
      ...DEFAULT_MANDARIN_CONFIG.neutralTone,
      ...(overrides?.neutralTone ?? {})
    },
    ipaGranular: {
      ...presetGranular,
      ...(overrides?.ipaGranular ?? {})
    },
    customDict: {
      ...(overrides?.customDict ?? {})
    }
  };
}
