import type { SynthesisPlan } from './dspKernel.js';

export type PhoneticsVoice = 'female' | 'male';

export interface MandarinPresetItem {
  id: string;
  text: string;
  pinyin: string;
  title: string;
}

export interface MandarinPresetGroup {
  group: string;
  description?: string;
  items: readonly MandarinPresetItem[];
}

export interface PracticeQuizItem {
  id: string;
  level: 'L1' | 'L2' | 'L3';
  title: string;
  text: string;
  pinyin: string;
  focusHint: string;
  overrides?: MandarinCompileOverrides;
}

export interface ParsedPinyinToken {
  kind: 'syllable' | 'pause';
  raw?: string;
  pinyin?: string;
  marked?: string;
  initial?: string;
  final?: string;
  tone?: number;
  surfaceTone?: number;
  text?: string;
  durationSec?: number;
}

export interface MandarinCompileOverrides {
  voice?: PhoneticsVoice;
  f0Scale?: number;
  f0Span?: number;
  rdBias?: number;
  vtScale?: number;
  speed?: number;
  votBiasMs?: number;
  nasalBias?: number;
  vowelFormantShift?: {
    f1Scale?: number;
    f2Scale?: number;
    f3Scale?: number;
  };
  toneSandhi?: boolean;
  noiseFloorDb?: number | null;
  seed?: number;
}

export interface GroundTruthSyllable {
  xmin: number;
  xmax: number;
  text: string;
  pinyin: string;
  tone: number;
  surfaceTone?: number;
  rawPinyin?: string;
  phonetic?: string;
}

export interface GroundTruthPhone {
  xmin: number;
  xmax: number;
  text: string;
  role: string;
}

export interface GroundTruthEvent {
  t: number;
  kind: string;
  label: string;
}

export interface TargetGuideSegment {
  label: string;
  pinyinPart: string;
  role: string;
  hint: string;
}

export interface TargetGuide {
  segments: TargetGuideSegment[];
  segmentCount?: number;
  boundaryCount: number;
  summary?: string;
  ruleSummary: string;
}

export interface MandarinGroundTruth {
  duration: number;
  syllables: GroundTruthSyllable[];
  phones: GroundTruthPhone[];
  events: GroundTruthEvent[];
  targetGuide: TargetGuide;
}

export interface CompileMandarinResult {
  plan: SynthesisPlan;
  groundTruth: MandarinGroundTruth;
  tokens: ParsedPinyinToken[];
  meta: {
    lang?: 'zh';
    voice: PhoneticsVoice;
    f0Ref: number;
    vtScale: number;
    speed: number;
    toneSandhi: boolean;
    syllableCount: number;
  };
}

export declare const VOWEL_FORMANTS: Readonly<
  Record<PhoneticsVoice, Readonly<Record<string, readonly [number, number, number, number]>>>
>;

export declare const MANDARIN_PRESETS: readonly MandarinPresetGroup[];

export declare const PRACTICE_BANK: Readonly<{
  L1: readonly PracticeQuizItem[];
  L2: readonly PracticeQuizItem[];
  L3: readonly PracticeQuizItem[];
}>;

export declare function parsePinyinSequence(
  input: string | { pinyin?: string; input?: string; text?: string }
): ParsedPinyinToken[];

export declare function compileMandarinUtterance(
  input: string | { pinyin?: string; input?: string; text?: string },
  overrides?: MandarinCompileOverrides
): CompileMandarinResult;
