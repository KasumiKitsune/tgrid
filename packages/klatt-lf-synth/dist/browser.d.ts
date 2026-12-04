/**
 * klatt-lf-synth — Browser WebAudio Playback Runtime & Async Synthesis Scheduler
 *
 * Provides:
 *  - Lightweight WebAudio audition manager: playPcm, stop, isPlaying,
 *    activateAudioRuntime, disposeAudioRuntime, getPlayGeneration
 *  - Click-free 4 ms linear fade-out on stop and monotonic playGen / disposed guards
 *  - Async synthesis scheduler: synthesizeAsync(input, overrides, options)
 *    Supports Mandarin ('zh', default), Japanese ('ja'), and English ('en')
 *    via `overrides.lang` (or `'auto'` script detection).
 */
import { type SynthesisCurves, type SynthesisPlan, type SynthesizePlanOptions } from './dsp.js';
import { type MultilingualCompileInput, type MultilingualCompileOverrides, type MultilingualGroundTruth, type PhoneticsLanguage } from './frontends.js';
import type { ParsedEnglishToken } from './frontends/english.js';
import type { ParsedJapaneseToken } from './frontends/japanese.js';
import type { ParsedPinyinToken, PhoneticsVoice } from './frontends/mandarin.js';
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
/**
 * Play mono audio samples via WebAudio with automatic AudioContext resume.
 *
 * Resolves to `true` when playback finishes naturally, or `false` if interrupted/failed.
 */
export declare function playPcm(pcm: Float32Array, sampleRate?: number, onStateChange?: ((playing: boolean) => void) | null): Promise<boolean>;
/**
 * Compile and synthesize an utterance asynchronously (`zh` default, `ja`, `en`, or `'auto'`).
 */
export declare function synthesizeAsync(input: MultilingualCompileInput, overrides?: MultilingualCompileOverrides, options?: SynthesizePlanOptions): Promise<AsyncSynthesisResult>;
/**
 * Explicit language-first async synthesis helper.
 */
export declare function synthesizeMultilingualAsync(lang: PhoneticsLanguage | 'auto' | string, input: MultilingualCompileInput, overrides?: MultilingualCompileOverrides, options?: SynthesizePlanOptions): Promise<AsyncSynthesisResult>;
/**
 * Release active playback nodes and close the shared AudioContext.
 * Marks runtime as disposed so in-flight async calls cannot spawn a stray AudioContext.
 */
export declare function disposeAudioRuntime(): void;
