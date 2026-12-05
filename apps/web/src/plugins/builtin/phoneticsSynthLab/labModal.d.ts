import type { AsyncSynthesisResult } from 'klatt-lf-synth/browser';
import type {
  PhoneticsPrinciples,
  PhoneticsVoice,
  SynthesizePlanOptions,
  VoiceGender,
  VoiceProfile
} from 'klatt-lf-synth/dsp';
import type {
  MultilingualCompileInput,
  MultilingualCompileOverrides,
  MultilingualGroundTruth,
  PhoneticsLanguage
} from 'klatt-lf-synth/frontends';
import type {
  MandarinCompileOverrides,
  MandarinGroundTruth
} from 'klatt-lf-synth/frontends/mandarin';
import type { Disposable, PluginContext, PluginMutationResult } from '../../types';

export type { PhoneticsLanguage, PhoneticsVoice, VoiceGender, VoiceProfile };

export interface LabLangDraft {
  rawInput: string;
  pinyin: string;
  text: string;
  selectedPresetId?: string;
  polyphoneOverrides?: Record<number, string>;
}

export interface PendingDemoWrite {
  tabId: string;
  groundTruth: MultilingualGroundTruth | MandarinGroundTruth;
  duration: number;
  label: string;
}

export interface IpaQuickSymbol {
  readonly char: string;
  readonly label: string;
  readonly title: string;
}

export declare const IPA_QUICK_SYMBOLS: readonly IpaQuickSymbol[];
export declare const XSAMPA_QUICK_SYMBOLS: readonly IpaQuickSymbol[];
export declare function insertSymbolAtCursor(inputEl: HTMLInputElement | null, symbol: string): string;

export declare function synthesizeUtteranceAsync(
  inputObj: MultilingualCompileInput,
  overrides?: MultilingualCompileOverrides,
  options?: SynthesizePlanOptions
): Promise<AsyncSynthesisResult & { truncated?: boolean; fullPlanDuration?: number }>;

export declare function getLanguageF0RefBase(
  lang: PhoneticsLanguage | string,
  voice?: PhoneticsVoice | string | null
): number;

export declare function bindUtteranceControls(options: {
  inputEl: HTMLInputElement | null;
  clearBtnEl?: HTMLButtonElement | null;
  previewEl: HTMLElement | null;
  getState: () => {
    rawInput?: string;
    pinyin?: string;
    text?: string;
    lang?: PhoneticsLanguage;
    polyphoneOverrides?: Record<number, string>;
  };
  setState: (patch: Record<string, unknown>) => void;
  getLang?: () => PhoneticsLanguage;
  compact?: boolean;
  onChange?: ((info: { resolved: unknown; reason: string }) => void) | null;
  onEnter?: (() => void) | null;
  onCompositionEnd?: (() => void) | null;
  isDisposed?: () => boolean;
}): {
  isComposing: () => boolean;
  syncFromState: (preserveTray?: boolean) => void;
  dispose: () => void;
};

export declare function writeDemoReferenceTiers(
  ctx: PluginContext,
  groundTruth: MultilingualGroundTruth | MandarinGroundTruth,
  duration: number,
  expectedTabId?: string | null
): Promise<PluginMutationResult>;

export declare function importDemoToCanvas(
  ctx: PluginContext,
  inputObj: { pinyin?: string; ipa?: string; xsampa?: string; text?: string },
  overrides: MultilingualCompileOverrides,
  principles: PhoneticsPrinciples,
  onPendingWrite?: (info: PendingDemoWrite | null) => void
): Promise<{
  ok: boolean;
  wroteTiers?: boolean;
  readOnly?: boolean;
  tabMismatch?: boolean;
  tabId?: string;
  synth?: unknown;
}>;

export declare function openAcousticLabModal(
  ctx: PluginContext,
  initialState?: {
    lang?: PhoneticsLanguage;
    rawInput?: string;
    pinyin?: string;
    text?: string;
    selectedPresetId?: string;
    polyphoneOverrides?: Record<number, string>;
    draftsByLang?: Partial<Record<PhoneticsLanguage, Partial<LabLangDraft>>>;
    voice?: PhoneticsVoice;
    toneSandhi?: boolean;
    jaDevoicing?: boolean;
    ipaFormat?: 'auto' | 'xsampa';
    f0Scale?: number;
    f0Span?: number;
    rdBias?: number;
    vtScale?: number;
    speed?: number;
    votBiasMs?: number;
    nasalBias?: number;
    f1Scale?: number;
    f2Scale?: number;
    principles?: Partial<PhoneticsPrinciples>;
  },
  callbacks?: {
    onPendingWrite?: (info: PendingDemoWrite | null) => void;
    onStateSync?: (patch: {
      lang: PhoneticsLanguage;
      voice: PhoneticsVoice;
      toneSandhi?: boolean;
      jaDevoicing: boolean;
      ipaFormat?: 'auto' | 'xsampa';
      rawInput: string;
      pinyin: string;
      text: string;
      selectedPresetId: string;
      polyphoneOverrides: Record<number, string>;
      draftsByLang: Record<PhoneticsLanguage, LabLangDraft>;
      f0Scale?: number;
      f0Span?: number;
      rdBias?: number;
      vtScale?: number;
      speed?: number;
      votBiasMs?: number;
      nasalBias?: number;
      f1Scale?: number;
      f2Scale?: number;
      principles?: PhoneticsPrinciples;
    }) => void;
    onClosed?: () => void;
  }
): Disposable;
