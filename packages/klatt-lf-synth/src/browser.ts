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

import {
  DEFAULT_PRINCIPLES,
  STUDIO_VOICE_PRINTS,
  extractVoicePrint,
  resolveVoicePrint,
  adaptVoicePrintCompileOverrides,
  synthesizeFromPlan,
  type ExtractVoicePrintOptions,
  type SynthesisCurves,
  type SynthesisPlan,
  type SynthesizePlanOptions,
  type VoicePrint,
  type VoiceSliceInput,
} from './dsp.js';

export {
  STUDIO_VOICE_PRINTS,
  extractVoicePrint,
  resolveVoicePrint,
  type ExtractVoicePrintOptions,
  type VoicePrint,
  type VoiceSliceInput,
};
import {
  compileMultilingualUtterance,
  type MultilingualCompileInput,
  type MultilingualCompileOverrides,
  type MultilingualGroundTruth,
  type PhoneticsLanguage,
} from './frontends.js';
import type { ParsedEnglishToken } from './frontends/english.js';
import {
  compileIpaUtterance,
  type IpaCompileOverrides,
  type IpaInputFormat,
  type IpaInputLike,
  type ParsedIpaToken,
} from './frontends/ipa.js';
import type { ParsedJapaneseToken } from './frontends/japanese.js';
import type { ParsedPinyinToken, PhoneticsVoice } from './frontends/mandarin.js';
import type { SynthesizeIpaOptions, SynthesizeIpaResult } from './ipa.js';
import {
  MAX_SING_DURATION_SEC,
  compileSingingScore,
  type SingOptions,
  type SingResult,
  type SingingScoreInput,
} from './singing.js';

export const MAX_SPEECH_DURATION_SEC = 600.0;

export interface AsyncSynthesisResult {
  pcm: Float32Array;
  sampleRate: number;
  duration: number;
  curves: SynthesisCurves;
  plan: SynthesisPlan;
  groundTruth: MultilingualGroundTruth;
  tokens:
    | ParsedPinyinToken[]
    | ParsedJapaneseToken[]
    | ParsedEnglishToken[]
    | ParsedIpaToken[];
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

interface AudioContextHost {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
}

// ---------------------------------------------------------------------------
// 1. WebAudio Audition Player
// ---------------------------------------------------------------------------

const STOP_FADE_SEC = 0.004;
const STOP_HALT_SEC = 0.005;
const MIN_AUDIO_SR = 8000;
const MAX_AUDIO_SR = 96000;

let sharedAudioCtx: AudioContext | null = null;
let activeSource: AudioBufferSourceNode | null = null;
let activeGain: GainNode | null = null;
let activeStateCb: ((playing: boolean) => void) | null = null;
let activeFinish: ((natural: boolean) => void) | null = null;
let playingFlag = false;
let playGen = 0;
let disposed = false;

function getAudioContext(): AudioContext | null {
  if (disposed) return null;
  if (typeof window === 'undefined' && typeof globalThis === 'undefined') return null;
  const g = (typeof window !== 'undefined' ? window : globalThis) as unknown as AudioContextHost;
  const Ctor = g.AudioContext || g.webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

function disconnectNodesSafely(
  src: AudioBufferSourceNode | null | undefined,
  gain: GainNode | null | undefined
): void {
  if (src) {
    try {
      src.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }
  if (gain) {
    try {
      gain.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }
}

function cleanupCurrentNodes(notify = true, immediate = false): void {
  const prevSource = activeSource;
  const prevGain = activeGain;
  const prevCb = activeStateCb;
  const prevFinish = activeFinish;
  activeSource = null;
  activeGain = null;
  activeStateCb = null;
  activeFinish = null;
  const wasPlaying = playingFlag;
  playingFlag = false;

  if (prevSource) {
    const ctx = sharedAudioCtx;
    const canRamp =
      !immediate &&
      ctx !== null &&
      ctx.state !== 'closed' &&
      typeof ctx.currentTime === 'number' &&
      prevGain !== null &&
      Boolean(prevGain.gain) &&
      typeof prevGain.gain.linearRampToValueAtTime === 'function';

    if (canRamp && ctx && prevGain) {
      const now = ctx.currentTime;
      try {
        if (typeof prevGain.gain.cancelScheduledValues === 'function') {
          prevGain.gain.cancelScheduledValues(now);
        }
        const curVal =
          typeof prevGain.gain.value === 'number' && Number.isFinite(prevGain.gain.value)
            ? Math.max(0.0001, prevGain.gain.value)
            : 0.96;
        if (typeof prevGain.gain.setValueAtTime === 'function') {
          prevGain.gain.setValueAtTime(curVal, now);
        }
        prevGain.gain.linearRampToValueAtTime(0.0001, now + STOP_FADE_SEC);
      } catch {
        // Fallback to direct stop if AudioParam scheduling fails
      }

      let cleaned = false;
      const finalizeDisconnect = (): void => {
        if (cleaned) return;
        cleaned = true;
        prevSource.onended = null;
        disconnectNodesSafely(prevSource, prevGain);
      };
      prevSource.onended = finalizeDisconnect;
      try {
        prevSource.stop(now + STOP_HALT_SEC);
        setTimeout(finalizeDisconnect, 25);
      } catch {
        finalizeDisconnect();
      }
    } else {
      try {
        prevSource.onended = null;
        prevSource.stop();
      } catch {
        // Ignore already stopped source
      }
      disconnectNodesSafely(prevSource, prevGain);
    }
  } else if (prevGain) {
    disconnectNodesSafely(null, prevGain);
  }

  if (notify && wasPlaying && typeof prevCb === 'function') {
    try {
      prevCb(false);
    } catch {
      // Never let listener errors break cleanup
    }
  }
  if (typeof prevFinish === 'function') {
    try {
      prevFinish(false);
    } catch {
      // Ignore settle errors
    }
  }
}

export function isPlaying(): boolean {
  return playingFlag;
}

export function getPlayGeneration(): number {
  return playGen;
}

export function activateAudioRuntime(): void {
  disposed = false;
}

export function stop(): void {
  playGen++;
  cleanupCurrentNodes(true, false);
}

/**
 * Play mono audio samples via WebAudio with automatic AudioContext resume.
 *
 * Resolves to `true` when playback finishes naturally, or `false` if interrupted/failed.
 */
export async function playPcm(
  pcm: Float32Array,
  sampleRate = 24000,
  onStateChange: ((playing: boolean) => void) | null = null
): Promise<boolean> {
  const safeNotifyFalse = (): void => {
    if (typeof onStateChange === 'function') {
      try {
        onStateChange(false);
      } catch {
        // Ignore callback error
      }
    }
  };

  if (disposed || !pcm || pcm.length === 0) {
    safeNotifyFalse();
    return false;
  }

  cleanupCurrentNodes(true, false);
  const myGen = ++playGen;

  const ctx = getAudioContext();
  if (!ctx || disposed) {
    safeNotifyFalse();
    return false;
  }

  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
  } catch {
    safeNotifyFalse();
    return false;
  }

  if (disposed || myGen !== playGen) {
    safeNotifyFalse();
    return false;
  }

  const rawSr = Number(sampleRate);
  const sr = Math.min(
    MAX_AUDIO_SR,
    Math.max(MIN_AUDIO_SR, Math.round(Number.isFinite(rawSr) && rawSr > 0 ? rawSr : 24000))
  );

  let audioBuf: AudioBuffer | undefined;
  let src: AudioBufferSourceNode | undefined;
  let gain: GainNode | undefined;
  try {
    audioBuf = ctx.createBuffer(1, pcm.length, sr);
    const chan = audioBuf.getChannelData(0);
    chan.set(pcm);

    src = ctx.createBufferSource();
    src.buffer = audioBuf;

    gain = ctx.createGain();
    gain.gain.value = 0.96;

    src.connect(gain);
    gain.connect(ctx.destination);
  } catch {
    disconnectNodesSafely(src, gain);
    safeNotifyFalse();
    return false;
  }

  if (disposed || myGen !== playGen) {
    disconnectNodesSafely(src, gain);
    safeNotifyFalse();
    return false;
  }

  const startedSource = src;
  activeSource = startedSource;
  activeGain = gain;
  activeStateCb = typeof onStateChange === 'function' ? onStateChange : null;
  playingFlag = true;

  if (activeStateCb) {
    try {
      activeStateCb(true);
    } catch {
      // Ignore callback error
    }
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (natural: boolean): void => {
      if (settled) return;
      settled = true;
      if (activeSource === startedSource) {
        cleanupCurrentNodes(true, true);
      } else if (!natural) {
        safeNotifyFalse();
      }
      resolve(natural);
    };

    activeFinish = finish;
    startedSource.onended = () => finish(!disposed && myGen === playGen);
    try {
      startedSource.start(0);
    } catch {
      finish(false);
    }
  });
}

// ---------------------------------------------------------------------------
// 2. Main-Thread Async Synthesis Scheduler (Multilingual Speech, IPA & Singing)
// ---------------------------------------------------------------------------

function runMainThreadAsync(
  input: MultilingualCompileInput,
  overrides: MultilingualCompileOverrides,
  options: Required<Pick<SynthesizePlanOptions, 'sampleRate' | 'oversample'>> & {
    principles: typeof DEFAULT_PRINCIPLES;
    voicePrint?: VoicePrint | false | null;
    voiceSlice?: VoiceSliceInput | null;
    isSinging?: boolean;
    maxDurationSec?: number;
  }
): Promise<AsyncSynthesisResult> {
  return new Promise<AsyncSynthesisResult>((resolve, reject) => {
    setTimeout(() => {
      try {
        const customVpSource = options.voicePrint !== undefined ? options.voicePrint : options.voiceSlice;
        const adapted = adaptVoicePrintCompileOverrides(overrides, customVpSource);
        const effOverrides: MultilingualCompileOverrides = {
          ...overrides,
          ...(adapted.voice !== undefined ? { voice: adapted.voice } : {}),
          ...(adapted.f0Scale !== undefined ? { f0Scale: adapted.f0Scale } : {}),
          ...(adapted.vtScale !== undefined ? { vtScale: adapted.vtScale } : {}),
        };
        const compiled = compileMultilingualUtterance(input, effOverrides);
        const synth = synthesizeFromPlan(compiled.plan, {
          sampleRate: options.sampleRate ?? 24000,
          oversample: options.oversample ?? 4,
          principles: { ...DEFAULT_PRINCIPLES, ...(options.principles || {}) },
          voicePrint: adapted.resolvedVoicePrint !== undefined ? adapted.resolvedVoicePrint : options.voicePrint,
          voiceSlice: adapted.resolvedVoicePrint !== undefined ? undefined : options.voiceSlice,
          isSinging: options.isSinging,
          maxDurationSec: options.maxDurationSec ?? MAX_SPEECH_DURATION_SEC,
        });
        resolve({
          ...synth,
          plan: compiled.plan,
          groundTruth: compiled.groundTruth,
          tokens: compiled.tokens,
          meta: compiled.meta,
        });
      } catch (err) {
        reject(err);
      }
    }, 0);
  });
}

/**
 * Compile and synthesize an utterance asynchronously (`zh` default, `ja`, `en`, `ipa`, or `'auto'`).
 */
export function synthesizeAsync(
  input: MultilingualCompileInput,
  overrides: MultilingualCompileOverrides = {},
  options: SynthesizePlanOptions = {}
): Promise<AsyncSynthesisResult> {
  const safeOptions = {
    sampleRate: options.sampleRate ?? 24000,
    oversample: options.oversample ?? 4,
    principles: { ...DEFAULT_PRINCIPLES, ...(options.principles || {}) },
    voicePrint: options.voicePrint,
    voiceSlice: options.voiceSlice,
    isSinging: options.isSinging,
    maxDurationSec: options.maxDurationSec ?? MAX_SPEECH_DURATION_SEC,
  };

  return runMainThreadAsync(input, overrides, safeOptions);
}

/**
 * Explicit language-first async synthesis helper (`'zh' | 'ja' | 'en' | 'ipa' | 'auto'`).
 */
export function synthesizeMultilingualAsync(
  lang: PhoneticsLanguage | 'auto' | string,
  input: MultilingualCompileInput,
  overrides: MultilingualCompileOverrides = {},
  options: SynthesizePlanOptions = {}
): Promise<AsyncSynthesisResult> {
  return synthesizeAsync(input, { ...overrides, lang }, options);
}

/**
 * Compile and synthesize universal tonal IPA or X-SAMPA speech asynchronously
 * using a zero-Worker macrotask yield identical in PCM output to `synthesizeIpa()`.
 */
export function synthesizeIpaAsync(
  input: IpaInputLike,
  options?: SynthesizeIpaOptions
): Promise<AsyncIpaSynthesisResult>;
export function synthesizeIpaAsync(
  input: IpaInputLike,
  overrides?: IpaCompileOverrides,
  planOptions?: SynthesizePlanOptions
): Promise<AsyncIpaSynthesisResult>;
export function synthesizeIpaAsync(
  input: IpaInputLike,
  optionsOrOverrides: SynthesizeIpaOptions = {},
  planOptions?: SynthesizePlanOptions
): Promise<AsyncIpaSynthesisResult> {
  const mergedPlanOpts: SynthesizePlanOptions = planOptions
    ? { ...optionsOrOverrides, ...planOptions }
    : optionsOrOverrides;

  return new Promise<AsyncIpaSynthesisResult>((resolve, reject) => {
    setTimeout(() => {
      try {
        const customVpSource =
          mergedPlanOpts.voicePrint !== undefined ? mergedPlanOpts.voicePrint : mergedPlanOpts.voiceSlice;
        const adapted = adaptVoicePrintCompileOverrides(optionsOrOverrides, customVpSource);
        const effIpaOpts: IpaCompileOverrides = {
          ...optionsOrOverrides,
          ...(adapted.voice !== undefined ? { voice: adapted.voice } : {}),
          ...(optionsOrOverrides.f0 === undefined && adapted.f0Hz !== undefined ? { f0: adapted.f0Hz } : {}),
          ...(adapted.vtScale !== undefined ? { vtScale: adapted.vtScale } : {}),
        };
        const compiled = compileIpaUtterance(input, effIpaOpts);
        const rendered = synthesizeFromPlan(compiled.plan, {
          sampleRate: mergedPlanOpts.sampleRate ?? 24000,
          oversample: mergedPlanOpts.oversample,
          principles: mergedPlanOpts.principles,
          voicePrint: adapted.resolvedVoicePrint !== undefined ? adapted.resolvedVoicePrint : mergedPlanOpts.voicePrint,
          voiceSlice: adapted.resolvedVoicePrint !== undefined ? undefined : mergedPlanOpts.voiceSlice,
          isSinging: mergedPlanOpts.isSinging,
          maxDurationSec: mergedPlanOpts.maxDurationSec ?? MAX_SPEECH_DURATION_SEC,
        });
        resolve({
          ...compiled,
          ...rendered,
        });
      } catch (err) {
        reject(err);
      }
    }, 0);
  });
}

/**
 * Compile and synthesize a singing score asynchronously (`zh`, `ja`, `en`, `ipa`, or `'auto'`)
 * using a zero-Worker macrotask yield identical in PCM output to synchronous `sing()`.
 */
export function singAsync(
  score: SingingScoreInput,
  options: SingOptions = {}
): Promise<SingResult> {
  return new Promise<SingResult>((resolve, reject) => {
    setTimeout(() => {
      try {
        const overrides: Record<string, unknown> = {};
        for (const key of [
          'voice',
          'style',
          'bpm',
          'lang',
          'f1Tracking',
          'transposeSemitones',
          'toneMode',
          'vtScale',
          'rdBias',
          'noiseFloorDb',
          'seed',
          'leadSilenceSec',
          'tailSilenceSec',
          'autoDynamics',
        ] as const) {
          if (options[key] !== undefined) {
            overrides[key] = options[key];
          }
        }
        const compiled = compileSingingScore(score, overrides);
        const rendered = synthesizeFromPlan(compiled.plan, {
          sampleRate: options.sampleRate ?? 24000,
          oversample: options.oversample,
          principles: options.principles,
          voicePrint: options.voicePrint,
          voiceSlice: options.voiceSlice,
          isSinging: options.isSinging ?? true,
          maxDurationSec: options.maxDurationSec ?? MAX_SING_DURATION_SEC,
        });
        resolve({
          ...compiled,
          ...rendered,
        });
      } catch (err) {
        reject(err);
      }
    }, 0);
  });
}

/**
 * Release active playback nodes and close the shared AudioContext.
 * Marks runtime as disposed so in-flight async calls cannot spawn a stray AudioContext.
 */
export function disposeAudioRuntime(): void {
  disposed = true;
  playGen++;
  cleanupCurrentNodes(true, true);
  if (sharedAudioCtx) {
    try {
      if (sharedAudioCtx.state !== 'closed') {
        void sharedAudioCtx.close();
      }
    } catch {
      // Ignore
    }
    sharedAudioCtx = null;
  }
}

export type { SynthesizeIpaOptions, SynthesizeIpaResult };
