/**
 * klatt-lf-synth — Browser WebAudio Playback Runtime & Async Synthesis Scheduler
 *
 * Provides:
 *  - Lightweight WebAudio audition manager: playPcm, stop, isPlaying,
 *    activateAudioRuntime, disposeAudioRuntime, getPlayGeneration
 *  - Click-free 4 ms linear fade-out on stop and monotonic playGen / disposed guards
 *  - Async speech & singing schedulers: synthesizeAsync, synthesizeMultilingualAsync,
 *    synthesizeIpaAsync, singAsync
 *    Supports Mandarin ('zh', default), Japanese ('ja'), English ('en'), and universal
 *    tonal IPA ('ipa') via `overrides.lang` / `options.lang` (or `'auto'` detection).
 */
import { STUDIO_VOICE_PRINTS, extractVoicePrint, resolveVoicePrint, type ExtractVoicePrintOptions, type SynthesisCurves, type SynthesisPlan, type SynthesizePlanOptions, type VoicePrint, type VoiceSliceInput } from './dsp.js';
export { STUDIO_VOICE_PRINTS, extractVoicePrint, resolveVoicePrint, type ExtractVoicePrintOptions, type VoicePrint, type VoiceSliceInput, };
import { type MultilingualCompileInput, type MultilingualCompileOverrides, type MultilingualGroundTruth, type PhoneticsLanguage } from './frontends.js';
import type { ParsedEnglishToken } from './frontends/english.js';
import { type IpaCompileOverrides, type IpaInputFormat, type IpaInputLike, type ParsedIpaToken } from './frontends/ipa.js';
import type { ParsedJapaneseToken } from './frontends/japanese.js';
import type { ParsedPinyinToken, PhoneticsVoice } from './frontends/mandarin.js';
import type { SynthesizeIpaOptions, SynthesizeIpaResult } from './ipa.js';
import { type SingOptions, type SingResult, type SingingScoreInput } from './singing.js';
export declare const MAX_SPEECH_DURATION_SEC = 600;
export interface AsyncSynthesisResult {
    pcm: Float32Array;
    sampleRate: number;
    duration: number;
    curves: SynthesisCurves;
    plan: SynthesisPlan;
    groundTruth: MultilingualGroundTruth;
    tokens: ParsedPinyinToken[] | ParsedJapaneseToken[] | ParsedEnglishToken[] | ParsedIpaToken[];
    meta: {
        lang: PhoneticsLanguage;
        voice: PhoneticsVoice;
        f0Ref: number;
        vtScale: number;
        speed: number;
        syllableCount: number;
        toneSandhi?: boolean;
        lexicalNeutralTone?: boolean;
        devoicing?: boolean;
        moraCount?: number;
        hasLexicalTone?: boolean;
        format?: IpaInputFormat;
    };
}
export type AsyncIpaSynthesisResult = SynthesizeIpaResult;
export type AsyncSingResult = SingResult;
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
 * Compile and synthesize an utterance asynchronously (`zh` default, `ja`, `en`, `ipa`, or `'auto'`).
 */
export declare function synthesizeAsync(input: MultilingualCompileInput, overrides?: MultilingualCompileOverrides, options?: SynthesizePlanOptions): Promise<AsyncSynthesisResult>;
/**
 * Explicit language-first async synthesis helper (`'zh' | 'ja' | 'en' | 'ipa' | 'auto'`).
 */
export declare function synthesizeMultilingualAsync(lang: PhoneticsLanguage | 'auto' | string, input: MultilingualCompileInput, overrides?: MultilingualCompileOverrides, options?: SynthesizePlanOptions): Promise<AsyncSynthesisResult>;
/**
 * Compile and synthesize universal tonal IPA or X-SAMPA speech asynchronously
 * using a zero-Worker macrotask yield identical in PCM output to `synthesizeIpa()`.
 */
export declare function synthesizeIpaAsync(input: IpaInputLike, options?: SynthesizeIpaOptions): Promise<AsyncIpaSynthesisResult>;
export declare function synthesizeIpaAsync(input: IpaInputLike, overrides?: IpaCompileOverrides, planOptions?: SynthesizePlanOptions): Promise<AsyncIpaSynthesisResult>;
/**
 * Compile and synthesize a singing score asynchronously (`zh`, `ja`, `en`, `ipa`, or `'auto'`)
 * using a zero-Worker macrotask yield identical in PCM output to synchronous `sing()`.
 */
export declare function singAsync(score: SingingScoreInput, options?: SingOptions): Promise<SingResult>;
/**
 * Release active playback nodes and close the shared AudioContext.
 * Marks runtime as disposed so in-flight async calls cannot spawn a stray AudioContext.
 */
export declare function disposeAudioRuntime(): void;
export type { SynthesizeIpaOptions, SynthesizeIpaResult };
