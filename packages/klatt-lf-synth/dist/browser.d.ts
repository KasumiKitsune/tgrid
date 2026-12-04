import type { SynthesisCurves, SynthesisPlan, SynthesizePlanOptions } from './dsp.js';
import type {
  MultilingualCompileInput,
  MultilingualCompileOverrides,
  MultilingualGroundTruth,
  PhoneticsLanguage,
} from './frontends.js';
import type { ParsedPinyinToken, PhoneticsVoice } from './frontends/mandarin.js';
import type { ParsedJapaneseToken } from './frontends/japanese.js';
import type { ParsedEnglishToken } from './frontends/english.js';

export interface AsyncSynthesisResult {
  pcm: Float32Array;
  sampleRate: number;
  duration: number;
  curves: SynthesisCurves;
  plan: SynthesisPlan;
  groundTruth: MultilingualGroundTruth;
  tokens: ParsedPinyinToken[] | ParsedJapaneseToken[] | ParsedEnglishToken[];
  meta: {
    lang: PhoneticsLanguage;
    voice: PhoneticsVoice;
    f0Ref: number;
    vtScale: number;
    speed: number;
    syllableCount: number;
    toneSandhi?: boolean;
    devoicing?: boolean;
    moraCount?: number;
  };
}

export declare function isPlaying(): boolean;

export declare function getPlayGeneration(): number;

export declare function activateAudioRuntime(): void;

export declare function stop(): void;

export declare function playPcm(
  pcm: Float32Array,
  sampleRate?: number,
  onStateChange?: ((playing: boolean) => void) | null
): Promise<boolean>;

export declare function synthesizeAsync(
  input: MultilingualCompileInput,
  overrides?: MultilingualCompileOverrides,
  options?: SynthesizePlanOptions
): Promise<AsyncSynthesisResult>;

export declare function synthesizeMultilingualAsync(
  lang: PhoneticsLanguage | 'auto' | string,
  input: MultilingualCompileInput,
  overrides?: MultilingualCompileOverrides,
  options?: SynthesizePlanOptions
): Promise<AsyncSynthesisResult>;

export declare function disposeAudioRuntime(): void;
