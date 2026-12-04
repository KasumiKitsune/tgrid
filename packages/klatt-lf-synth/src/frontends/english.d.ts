import type { SynthesisPlan } from '../dsp.js';
import type {
  GroundTruthEvent,
  GroundTruthPhone,
  GroundTruthSyllable,
  PhoneticsVoice,
  TargetGuide,
} from './mandarin.js';

export interface EnglishPresetItem {
  id: string;
  title: string;
  text: string;
  ipa?: string;
}

export interface EnglishPresetGroup {
  group: string;
  description?: string;
  items: readonly EnglishPresetItem[];
}

export interface EnglishPracticeQuizItem {
  id: string;
  level: 'L1' | 'L2' | 'L3';
  title: string;
  text: string;
  ipa?: string;
  focusHint: string;
  overrides?: EnglishCompileOverrides;
}

export type EnglishInputLike =
  | string
  | {
      ipa?: string;
      arpabet?: string;
      phonetic?: string;
      pinyin?: string;
      text?: string;
      input?: string;
    };

export interface ParsedEnglishToken {
  kind: 'syllable' | 'pause';
  word?: string;
  syllableIndex?: number;
  wordSylCount?: number;
  wordInitial?: boolean;
  wordFinal?: boolean;
  stress?: number;
  onset?: string[];
  onsetForceAsp?: boolean[];
  nucleus?: string;
  coda?: string[];
  ipa?: string;
  arpabet?: string;
  syllableText?: string;
  inQuestionPhrase?: boolean;
  durationSec?: number;
}

export interface EnglishCompileOverrides {
  lang?: 'en' | string;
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
  noiseFloorDb?: number | null;
  seed?: number;
}

export interface EnglishGroundTruthSyllable extends GroundTruthSyllable {
  phonetic: string;
  stress: number;
  word?: string;
  wordInitial?: boolean;
  wordFinal?: boolean;
  ipa?: string;
  arpabet?: string;
}

export interface EnglishGroundTruth {
  duration: number;
  syllables: EnglishGroundTruthSyllable[];
  phones: GroundTruthPhone[];
  events: GroundTruthEvent[];
  targetGuide: TargetGuide;
}

export interface CompileEnglishResult {
  plan: SynthesisPlan;
  groundTruth: EnglishGroundTruth;
  tokens: ParsedEnglishToken[];
  meta: {
    lang: 'en';
    voice: PhoneticsVoice;
    f0Ref: number;
    vtScale: number;
    speed: number;
    syllableCount: number;
  };
}

export declare const ENGLISH_VOWEL_FORMANTS: Readonly<
  Record<PhoneticsVoice, Readonly<Record<string, readonly [number, number, number, number]>>>
>;
export declare const VOWEL_FORMANTS: typeof ENGLISH_VOWEL_FORMANTS;

export declare const ENGLISH_LEXICON: Readonly<Record<string, string>>;

export declare const ENGLISH_PRESETS: readonly EnglishPresetGroup[];
export declare const PRESETS: typeof ENGLISH_PRESETS;

export declare const ENGLISH_PRACTICE_BANK: Readonly<{
  L1: readonly EnglishPracticeQuizItem[];
  L2: readonly EnglishPracticeQuizItem[];
  L3: readonly EnglishPracticeQuizItem[];
}>;
export declare const PRACTICE_BANK: typeof ENGLISH_PRACTICE_BANK;

export declare function parseEnglishSequence(input: EnglishInputLike): ParsedEnglishToken[];

export declare function compileEnglishUtterance(
  input: EnglishInputLike,
  overrides?: EnglishCompileOverrides
): CompileEnglishResult;

export declare const compileUtterance: typeof compileEnglishUtterance;
