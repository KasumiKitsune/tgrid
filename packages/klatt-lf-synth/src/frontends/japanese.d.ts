import type { SynthesisPlan } from '../dsp.js';
import type {
  GroundTruthEvent,
  GroundTruthPhone,
  GroundTruthSyllable,
  PhoneticsVoice,
  TargetGuide,
} from './mandarin.js';

export interface JapanesePresetItem {
  id: string;
  title: string;
  text: string;
  kana: string;
  romaji: string;
}

export interface JapanesePresetGroup {
  group: string;
  description?: string;
  items: readonly JapanesePresetItem[];
}

export interface JapanesePracticeQuizItem {
  id: string;
  level: 'L1' | 'L2' | 'L3';
  title: string;
  text: string;
  kana: string;
  romaji: string;
  focusHint: string;
  overrides?: JapaneseCompileOverrides;
}

export type JapaneseInputLike =
  | string
  | {
      kana?: string;
      phonetic?: string;
      romaji?: string;
      roman?: string;
      pinyin?: string;
      text?: string;
      input?: string;
    };

export interface ParsedJapaneseToken {
  kind: 'syllable' | 'pause';
  unitType?: 'cv' | 'N';
  cons?: string;
  vowel?: string;
  kana?: string;
  romaji?: string;
  geminate?: boolean;
  long?: boolean;
  glottalCut?: boolean;
  moraCount?: number;
  wordMoras?: number;
  wordAccent?: number;
  moraPitches?: string[];
  isApInitial?: boolean;
  isQuestionFinal?: boolean;
  durationSec?: number;
  isMajor?: boolean;
}

export interface JapaneseCompileOverrides {
  lang?: 'ja' | string;
  voice?: PhoneticsVoice;
  f0Scale?: number;
  f0Span?: number;
  rdBias?: number;
  vtScale?: number;
  speed?: number;
  votBiasMs?: number;
  nasalBias?: number;
  devoicing?: boolean;
  vowelFormantShift?: {
    f1Scale?: number;
    f2Scale?: number;
    f3Scale?: number;
  };
  noiseFloorDb?: number | null;
  seed?: number;
}

export interface JapaneseGroundTruthSyllable extends GroundTruthSyllable {
  phonetic: string;
  romaji: string;
  pitch?: string;
  accented?: boolean;
  moraCount?: number;
  devoiced?: boolean;
}

export interface JapaneseGroundTruth {
  duration: number;
  syllables: JapaneseGroundTruthSyllable[];
  phones: GroundTruthPhone[];
  events: GroundTruthEvent[];
  targetGuide: TargetGuide;
}

export interface CompileJapaneseResult {
  plan: SynthesisPlan;
  groundTruth: JapaneseGroundTruth;
  tokens: ParsedJapaneseToken[];
  meta: {
    lang: 'ja';
    voice: PhoneticsVoice;
    f0Ref: number;
    vtScale: number;
    speed: number;
    devoicing: boolean;
    syllableCount: number;
    moraCount: number;
  };
}

export declare const JAPANESE_VOWEL_FORMANTS: Readonly<
  Record<PhoneticsVoice, Readonly<Record<string, readonly [number, number, number, number]>>>
>;
export declare const VOWEL_FORMANTS: typeof JAPANESE_VOWEL_FORMANTS;

export declare const CONSONANT_SPECS_FEMALE: Readonly<Record<string, Record<string, unknown>>>;
export declare const JAPANESE_CONSONANT_SPECS_FEMALE: typeof CONSONANT_SPECS_FEMALE;

export declare const JAPANESE_PRESETS: readonly JapanesePresetGroup[];
export declare const PRESETS: typeof JAPANESE_PRESETS;

export declare const JAPANESE_PRACTICE_BANK: Readonly<{
  L1: readonly JapanesePracticeQuizItem[];
  L2: readonly JapanesePracticeQuizItem[];
  L3: readonly JapanesePracticeQuizItem[];
}>;
export declare const PRACTICE_BANK: typeof JAPANESE_PRACTICE_BANK;

export declare function parseJapaneseSequence(input: JapaneseInputLike): ParsedJapaneseToken[];

export declare function compileJapaneseUtterance(
  input: JapaneseInputLike,
  overrides?: JapaneseCompileOverrides
): CompileJapaneseResult;

export declare const compileUtterance: typeof compileJapaneseUtterance;
