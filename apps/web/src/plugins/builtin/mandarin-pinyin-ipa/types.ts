import {
  getPresetIpaGranular,
  type AcousticSegmentClass,
  type ApicalVowelStyle,
  type ConvertedSyllableUnit,
  type ConvertPinyinResult,
  type ConvertTextOptions,
  type ConvertTextResult,
  type DigitMode,
  type ErhuaMode,
  type IpaConversionOptions,
  type IpaGranularConfig,
  type IpaPreset,
  type IpaToneStyle,
  type LatinInIpaMode,
  type MandarinConvertOptions,
  type MandarinIpaConfig,
  type MandarinIpaConfigOverrides,
  type MandarinTone,
  type NeutralToneConfig,
  type NeutralToneMark,
  type ParsedPinyinSyllable,
  type PinyinFormat,
  type PolyphoneCandidate,
  type PolyphoneOverrideMap,
  type PunctuationMode,
  type RetroflexStyle,
  type RInitialStyle,
  type SandhiConfig,
  type SyllableUnitKind,
  type ZeroInitialMode
} from 'mandarin-ipa';

export { getPresetIpaGranular };

export type {
  AcousticSegmentClass,
  ApicalVowelStyle,
  ConvertedSyllableUnit,
  ConvertPinyinResult,
  ConvertTextOptions,
  ConvertTextResult,
  DigitMode,
  ErhuaMode,
  IpaConversionOptions,
  IpaGranularConfig,
  IpaPreset,
  IpaToneStyle,
  LatinInIpaMode,
  MandarinConvertOptions,
  MandarinIpaConfig,
  MandarinIpaConfigOverrides,
  MandarinTone,
  NeutralToneConfig,
  NeutralToneMark,
  ParsedPinyinSyllable,
  PinyinFormat,
  PolyphoneCandidate,
  PolyphoneOverrideMap,
  PunctuationMode,
  RetroflexStyle,
  RInitialStyle,
  SandhiConfig,
  SyllableUnitKind,
  ZeroInitialMode
};

export type InputMode = 'tier' | 'manual';
export type TierScope = 'all' | 'selected' | 'playRange';
export type AlignMode = 'mirror-1to1' | 'split-equal' | 'split-acoustic';
export type ManualTargetMode = 'selected-interval' | 'non-empty-intervals' | 'full-span';
export type WriteMode = 'create-new' | 'overwrite-existing' | 'fill-empty-only';

export interface MandarinPluginConfig extends MandarinIpaConfig {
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
}

export type MandarinPluginConfigOverrides = Partial<
  Omit<MandarinPluginConfig, 'sandhi' | 'neutralTone' | 'ipaGranular'>
> & {
  sandhi?: Partial<SandhiConfig>;
  neutralTone?: Partial<NeutralToneConfig>;
  ipaGranular?: Partial<IpaGranularConfig>;
};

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
};

export function createDefaultMandarinConfig(
  overrides?: MandarinPluginConfigOverrides
): MandarinPluginConfig {
  const preset = overrides?.ipaPreset ?? DEFAULT_MANDARIN_CONFIG.ipaPreset;
  const presetGranular = getPresetIpaGranular(preset);
  return {
    ...DEFAULT_MANDARIN_CONFIG,
    ...overrides,
    sandhi: {
      ...DEFAULT_MANDARIN_CONFIG.sandhi,
      ...(overrides?.sandhi ?? {}),
      thirdTone:
        typeof overrides?.sandhi?.thirdTone === 'boolean'
          ? overrides.sandhi.thirdTone
          : DEFAULT_MANDARIN_CONFIG.sandhi.thirdTone,
      halfThirdTone:
        typeof overrides?.sandhi?.halfThirdTone === 'boolean'
          ? overrides.sandhi.halfThirdTone
          : DEFAULT_MANDARIN_CONFIG.sandhi.halfThirdTone,
      yiSandhi:
        typeof overrides?.sandhi?.yiSandhi === 'boolean'
          ? overrides.sandhi.yiSandhi
          : DEFAULT_MANDARIN_CONFIG.sandhi.yiSandhi,
      buSandhi:
        typeof overrides?.sandhi?.buSandhi === 'boolean'
          ? overrides.sandhi.buSandhi
          : DEFAULT_MANDARIN_CONFIG.sandhi.buSandhi,
      neutralParticles:
        typeof overrides?.sandhi?.neutralParticles === 'boolean'
          ? overrides.sandhi.neutralParticles
          : DEFAULT_MANDARIN_CONFIG.sandhi.neutralParticles,
      reduplication:
        typeof overrides?.sandhi?.reduplication === 'boolean'
          ? overrides.sandhi.reduplication
          : DEFAULT_MANDARIN_CONFIG.sandhi.reduplication
    },
    neutralTone: {
      ...DEFAULT_MANDARIN_CONFIG.neutralTone,
      ...(overrides?.neutralTone ?? {}),
      mark: overrides?.neutralTone?.mark ?? DEFAULT_MANDARIN_CONFIG.neutralTone.mark,
      reduceVowel:
        typeof overrides?.neutralTone?.reduceVowel === 'boolean'
          ? overrides.neutralTone.reduceVowel
          : DEFAULT_MANDARIN_CONFIG.neutralTone.reduceVowel,
      voicingInNeutral:
        typeof overrides?.neutralTone?.voicingInNeutral === 'boolean'
          ? overrides.neutralTone.voicingInNeutral
          : DEFAULT_MANDARIN_CONFIG.neutralTone.voicingInNeutral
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
