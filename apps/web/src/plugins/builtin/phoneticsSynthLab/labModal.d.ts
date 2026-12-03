import type { Disposable, PluginContext, PluginMutationResult } from '../../types';
import type { PhoneticsPrinciples } from './dspKernel.js';
import type {
  MandarinCompileOverrides,
  MandarinGroundTruth,
  PhoneticsVoice
} from './mandarinFrontend.js';

export type PhoneticsLanguage = 'zh' | 'ja' | 'en';

export interface LabLangDraft {
  rawInput: string;
  pinyin: string;
  text: string;
  selectedPresetId?: string;
  polyphoneOverrides?: Record<number, string>;
}

export interface PendingDemoWrite {
  tabId: string;
  groundTruth: MandarinGroundTruth;
  duration: number;
  label: string;
}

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
  groundTruth: MandarinGroundTruth,
  duration: number
): Promise<PluginMutationResult>;

export declare function importDemoToCanvas(
  ctx: PluginContext,
  inputObj: { pinyin: string; text?: string },
  overrides: MandarinCompileOverrides & { lang?: PhoneticsLanguage; devoicing?: boolean },
  principles: PhoneticsPrinciples,
  onPendingWrite?: (info: PendingDemoWrite | null) => void
): Promise<{
  ok: boolean;
  wroteTiers?: boolean;
  readOnly?: boolean;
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
  },
  callbacks?: {
    onPendingWrite?: (info: PendingDemoWrite | null) => void;
    onStateSync?: (patch: {
      lang: PhoneticsLanguage;
      voice: PhoneticsVoice;
      jaDevoicing: boolean;
      rawInput: string;
      pinyin: string;
      text: string;
      selectedPresetId: string;
      polyphoneOverrides: Record<number, string>;
      draftsByLang: Record<PhoneticsLanguage, LabLangDraft>;
    }) => void;
    onClosed?: () => void;
  }
): Disposable;
