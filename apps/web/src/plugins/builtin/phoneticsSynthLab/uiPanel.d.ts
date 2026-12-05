import type {
  PhoneticsPrinciples,
  PhoneticsVoice,
  VoiceGender,
  VoiceProfile
} from 'klatt-lf-synth/dsp';
import type { MultilingualGroundTruth } from 'klatt-lf-synth/frontends';
import type { MandarinGroundTruth } from 'klatt-lf-synth/frontends/mandarin';
import type { Disposable, PluginContext, PluginRibbonGroupSpec } from '../../types';
import type { GradeAnnotationResult } from './gradingEngine.js';
import type { LabLangDraft, PendingDemoWrite, PhoneticsLanguage } from './labModal.js';

export type { PhoneticsVoice, VoiceGender, VoiceProfile };

export interface PhoneticsPracticeProgressBucket {
  levelCursor: { L1: number; L2: number; L3: number };
  levelDecks: { L1: number[]; L2: number[]; L3: number[] };
  levelLastIndex: { L1: number; L2: number; L3: number };
  levelPassCount: { L1: number; L2: number; L3: number };
}

export interface PhoneticsControllerState {
  lang: PhoneticsLanguage;
  tabMode: 'demo' | 'practice';
  voice: PhoneticsVoice;
  jaDevoicing: boolean;
  ipaFormat: 'auto' | 'xsampa';
  labParams: {
    f0Scale: number;
    f0Span: number;
    rdBias: number;
    vtScale: number;
    speed: number;
    votBiasMs: number;
    nasalBias: number;
    f1Scale: number;
    f2Scale: number;
  };
  labPrinciples: PhoneticsPrinciples;
  draftsByLang: Record<PhoneticsLanguage, LabLangDraft>;
  rawInput: string;
  pinyin: string;
  text: string;
  selectedPresetId: string;
  polyphoneOverrides: Record<number, string>;
  busyDemo: boolean;
  busyQuiz: boolean;
  playingKind: 'demo' | 'quiz' | 'clip' | null;
  playingClipTime: number | null;
  pendingDemoWrite: PendingDemoWrite | null;
  pendingQuizInit: { tabId: string; promptText: string; duration: number } | null;
  level: 'L1' | 'L2' | 'L3';
  addAmbient: boolean;
  practiceProgressByLang: Record<'zh' | 'ja' | 'en', PhoneticsPracticeProgressBucket>;
  readonly levelCursor: { L1: number; L2: number; L3: number };
  readonly levelDecks: { L1: number[]; L2: number[]; L3: number[] };
  readonly levelLastIndex: { L1: number; L2: number; L3: number };
  readonly levelPassCount: { L1: number; L2: number; L3: number };
  gradeResultsByTab: Map<
    string,
    {
      gradeResult: GradeAnnotationResult;
      studentTierIdx: number;
      gtTierIdx: number;
      readOnlyNotice: boolean;
    }
  >;
  quizAudioCacheByTab: Map<string, { pcm: Float32Array; sampleRate: number }>;
  activeDiagKeyByTab: Map<string, string | null>;
  diagFilterByTab: Map<string, 'issues' | 'all'>;
  activeDiagIndex: number;
  activeModal: Disposable | null;
}

export interface PhoneticsPracticeSession {
  lang?: PhoneticsLanguage;
  quizId: string;
  level: 'L1' | 'L2' | 'L3';
  quizIndex?: number;
  quizTotal?: number;
  title: string;
  text: string;
  pinyin: string;
  markedPinyin: string;
  kana?: string;
  romaji?: string;
  ipa?: string;
  focusHint: string;
  voice: PhoneticsVoice;
  speed: number;
  devoicing?: boolean;
  addAmbient: boolean;
  duration: number;
  groundTruth: MultilingualGroundTruth | MandarinGroundTruth;
  createdAt?: number;
}

export interface PhoneticsPluginController {
  state: PhoneticsControllerState;
  listeners: Set<() => void>;
  notify(): void;
  initFromSettings(ctx: PluginContext): void;
  saveActiveDraftToLang(): void;
  setLanguage(lang: PhoneticsLanguage): void;
  getActiveTabSession(ctx: PluginContext): PhoneticsPracticeSession | null;
  auditionDemo(ctx: PluginContext, options?: { forcePlay?: boolean }): Promise<void>;
  sendDemoToCanvas(ctx: PluginContext): Promise<void>;
  retryPendingDemoWrite(ctx: PluginContext): Promise<void>;
  openLab(ctx: PluginContext): void;
  startNewPracticeQuiz(ctx: PluginContext): Promise<void>;
  retryPendingQuizInit(ctx: PluginContext): Promise<void>;
  replayCurrentQuiz(ctx: PluginContext): Promise<void>;
  playQuizSlice(ctx: PluginContext, centerSec: number): Promise<void>;
  gradeCurrentQuiz(ctx: PluginContext): Promise<void>;
  disposeAll(): void;
}

export interface PracticeDiagItem {
  diagKey: string;
  jumpTime: number;
  tierIndex: number;
  status: 'strict' | 'pass' | 'warn' | 'missed' | 'extra';
  isIssue: boolean;
  tone: 'ok' | 'warn' | 'err';
  title: string;
  sub: string;
  badgeCls: string;
  badgeTxt: string;
  iconName: string;
  diagnosis: string;
  visualCue: string;
  fixAction: string;
}

export declare function buildPracticeDiagItems(
  gradeResult: GradeAnnotationResult,
  studentTierIdx: number
): PracticeDiagItem[];

export declare function createPluginController(): PhoneticsPluginController;

export declare function mountSidebarPanel(
  el: HTMLElement,
  ctx: PluginContext,
  ctrl: PhoneticsPluginController
): () => void;

export declare function buildRibbonGroups(
  ctx: PluginContext,
  ctrl: PhoneticsPluginController
): PluginRibbonGroupSpec[];
