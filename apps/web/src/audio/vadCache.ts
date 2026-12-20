import { getPlatformBridge } from '../bridge/PlatformBridge';
import type { VadPosteriorTrack } from '../bridge/types';
import { ensureBuiltinNnWeights, isNnWeightsNotLoadedError } from '../utils/nnWeightDownloader.ts';
import {
  type RuleFeatureTrack,
  type VadEngineMode
} from './vadPostprocess.ts';
import { extractRuleFeatureTrackAsync } from './ruleVadWorkerClient.ts';

export interface VadExtractProgress {
  doneChunks: number;
  totalChunks: number;
  ratio: number;
  coveredSec: number;
  totalSec: number;
}

export interface ExtractVadTrackOptions {
  /** Rust tg-dsp 会话 ID（存在时优先零拷贝从会话内存分块推理） */
  sessionId?: number | null;
  /** 浏览器解码后的 AudioBuffer（传统规则引擎必需，亦作无 sessionId 时的 PCM 兜底） */
  audioBuffer?: AudioBuffer | null;
  /** 录音总时长（秒） */
  audioDuration: number;
  /** 检测引擎模式 */
  engineMode: VadEngineMode;
  /** 本次需要提取的音频相对起点（秒），默认 0 */
  rangeAudioStart?: number;
  /** 本次需要提取的音频相对终点（秒），默认 audioDuration */
  rangeAudioEnd?: number;
  /** 分块时长（秒），默认 30s */
  chunkSec?: number;
  /** 中断信号 */
  signal?: AbortSignal;
  /** 分块进度回调 */
  onProgress?: (progress: VadExtractProgress) => void;
  /** 每完成一个 30s 分块后立刻回调当前累积后验轨道，便于长录音首秒点亮画布预览 */
  onPartialTrack?: (track: VadPosteriorTrack) => void;
}

export interface CachedVadSession {
  durationSec: number;
  neuralTrack: VadPosteriorTrack | null;
  /** 按 10 ms 帧记录是否已完成推理（1 = 已提取） */
  neuralFrameMask: Uint8Array | null;
  /** 当前 neuralTrack 对应的激活模型指纹与缓存代次（用于模型热切换精准隔离） */
  neuralModelKey?: string | null;
  ruleTrack: RuleFeatureTrack | null;
}

export class VadCacheStaleError extends Error {
  readonly code = 'VAD_CACHE_STALE';

  constructor(message = 'VAD 模型已切换，声学特征正在按新模型重新提取') {
    super(message);
    this.name = 'VadCacheStaleError';
  }
}

const ACTIVE_MODELS_STORAGE_KEY = 'tg_active_models_v1';
const sessionCache = new Map<number, CachedVadSession>();
const bufferCache = new WeakMap<AudioBuffer, CachedVadSession>();
const generationListeners = new Set<() => void>();
const MAX_SESSION_CACHE = 8;
const MAX_GENERATION_RETRIES = 2;

let vadCacheGeneration = 0;
let explicitNeuralModelFingerprint: string | null = null;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function readActiveVadIdFromStorage(): string {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return 'builtin';
    const raw = localStorage.getItem(ACTIVE_MODELS_STORAGE_KEY);
    if (!raw) return 'builtin';
    const parsed = JSON.parse(raw) as { vadId?: unknown } | null;
    if (parsed && typeof parsed.vadId === 'string' && parsed.vadId.trim().length > 0) {
      return parsed.vadId.trim();
    }
  } catch {
    // Ignore storage read errors in restricted/headless environments
  }
  return 'builtin';
}

/**
 * 可选显式注入当前 VAD 神经模型指纹（例如 profileId + CRC32）；传 null 回退自动读取激活模型 ID。
 */
export function setVadNeuralModelFingerprint(fingerprint: string | null): void {
  const clean = fingerprint && fingerprint.trim().length > 0 ? fingerprint.trim() : null;
  explicitNeuralModelFingerprint = clean;
}

/**
 * 返回当前激活神经 VAD 模型的复合缓存键（模型 ID/指纹 + 代次）。
 */
export function getCurrentVadModelKey(): string {
  const modelId = explicitNeuralModelFingerprint ?? readActiveVadIdFromStorage();
  return `${modelId}@gen:${vadCacheGeneration}`;
}

function hasAnyCoveredFrame(mask: Uint8Array | null): boolean {
  if (!mask || mask.length === 0) return false;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 0) return true;
  }
  return false;
}

function syncEntryModelKey(entry: CachedVadSession): void {
  const currentKey = getCurrentVadModelKey();
  if (entry.neuralModelKey !== currentKey) {
    entry.neuralTrack = null;
    entry.neuralFrameMask = null;
    entry.neuralModelKey = null;
  }
}

function getOrCreateCacheEntry(
  sessionId: number | null | undefined,
  audioBuffer: AudioBuffer | null | undefined,
  durationSec: number
): CachedVadSession {
  if (sessionId !== null && sessionId !== undefined && sessionId > 0) {
    const existing = sessionCache.get(sessionId);
    if (existing && Math.abs(existing.durationSec - durationSec) < 0.05) {
      // Refresh LRU insertion order
      sessionCache.delete(sessionId);
      sessionCache.set(sessionId, existing);
      return existing;
    }
    const created: CachedVadSession = {
      durationSec,
      neuralTrack: null,
      neuralFrameMask: null,
      neuralModelKey: null,
      ruleTrack: null
    };
    if (sessionCache.size >= MAX_SESSION_CACHE) {
      const oldestKey = sessionCache.keys().next().value;
      if (oldestKey !== undefined) sessionCache.delete(oldestKey);
    }
    sessionCache.set(sessionId, created);
    return created;
  }

  if (audioBuffer) {
    const existing = bufferCache.get(audioBuffer);
    if (existing && Math.abs(existing.durationSec - durationSec) < 0.05) {
      return existing;
    }
    const created: CachedVadSession = {
      durationSec,
      neuralTrack: null,
      neuralFrameMask: null,
      neuralModelKey: null,
      ruleTrack: null
    };
    bufferCache.set(audioBuffer, created);
    return created;
  }

  return {
    durationSec,
    neuralTrack: null,
    neuralFrameMask: null,
    neuralModelKey: null,
    ruleTrack: null
  };
}

/**
 * 将多声道 AudioBuffer 下混为单声道 Float32Array（单声道零拷贝返回 channel 0）。
 */
export function mixAudioBufferToMono(audioBuffer: AudioBuffer): Float32Array {
  if (audioBuffer.numberOfChannels <= 1) {
    return audioBuffer.getChannelData(0);
  }
  const len = audioBuffer.length;
  const chCount = audioBuffer.numberOfChannels;
  const mono = new Float32Array(len);
  const scale = 1 / chCount;
  for (let c = 0; c < chCount; c++) {
    const ch = audioBuffer.getChannelData(c);
    for (let i = 0; i < len; i++) {
      mono[i] += ch[i] * scale;
    }
  }
  return mono;
}

/**
 * 读取已缓存的神经/规则轨道（不会触发新计算；若模型已切换则自动过滤过期的 neuralTrack 并保留 ruleTrack）。
 */
export function getCachedVadTracks(
  sessionId?: number | null,
  audioBuffer?: AudioBuffer | null
): { neuralTrack: VadPosteriorTrack | null; ruleTrack: RuleFeatureTrack | null } {
  if (sessionId !== null && sessionId !== undefined && sessionId > 0) {
    const entry = sessionCache.get(sessionId);
    if (entry) {
      syncEntryModelKey(entry);
      const readyNeural = hasAnyCoveredFrame(entry.neuralFrameMask) ? entry.neuralTrack : null;
      return { neuralTrack: readyNeural, ruleTrack: entry.ruleTrack };
    }
  }
  if (audioBuffer) {
    const entry = bufferCache.get(audioBuffer);
    if (entry) {
      syncEntryModelKey(entry);
      const readyNeural = hasAnyCoveredFrame(entry.neuralFrameMask) ? entry.neuralTrack : null;
      return { neuralTrack: readyNeural, ruleTrack: entry.ruleTrack };
    }
  }
  return { neuralTrack: null, ruleTrack: null };
}

/**
 * 获取当前 VAD 缓存代次（模型热切换时会递增）。
 */
export function getVadCacheGeneration(): number {
  return vadCacheGeneration;
}

/**
 * 订阅 VAD 缓存代次变更（供 App.tsx 在模型热切换时重新触发特征提取）。
 */
export function subscribeVadCacheGeneration(listener: () => void): () => void {
  generationListeners.add(listener);
  return () => {
    generationListeners.delete(listener);
  };
}

/**
 * 模型热切换时仅失效与神经网络相关的 `neuralTrack / neuralFrameMask` 并递增缓存代次，
 * 完整保留与神经网络无关的 `ruleTrack` 经典声学特征缓存，并通知全部订阅者。
 */
export function invalidateAllVadCaches(): void {
  vadCacheGeneration += 1;
  for (const entry of sessionCache.values()) {
    entry.neuralTrack = null;
    entry.neuralFrameMask = null;
    entry.neuralModelKey = null;
  }
  for (const listener of Array.from(generationListeners)) {
    try {
      listener();
    } catch {
      // Isolate listener errors so cache invalidation always completes
    }
  }
}

/**
 * 清除指定会话全部 VAD 缓存，或（未传 sessionId 时）执行模型热切换级神经缓存失效。
 */
export function invalidateVadCache(sessionId?: number): void {
  if (sessionId !== undefined) {
    sessionCache.delete(sessionId);
  } else {
    invalidateAllVadCaches();
  }
}

function createEmptyNeuralTrack(durationSec: number): {
  track: VadPosteriorTrack;
  mask: Uint8Array;
} {
  const numFrames = Math.max(1, Math.round(durationSec * 100));
  return {
    track: {
      hopMs: 10,
      originSec: 0,
      numFrames,
      pVad: new Uint8Array(numFrames),
      pObstruent: new Uint8Array(numFrames),
      pStopCl: new Uint8Array(numFrames)
    },
    mask: new Uint8Array(numFrames)
  };
}

function isRangeCovered(mask: Uint8Array, fLo: number, fHi: number): boolean {
  for (let i = fLo; i < fHi; i++) {
    if (mask[i] === 0) return false;
  }
  return true;
}

function cloneTrackSnapshot(track: VadPosteriorTrack): VadPosteriorTrack {
  return {
    hopMs: track.hopMs,
    originSec: track.originSec,
    numFrames: track.numFrames,
    pVad: track.pVad,
    pObstruent: track.pObstruent,
    pStopCl: track.pStopCl
  };
}

function yieldMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('VAD extraction aborted');
    err.name = 'AbortError';
    throw err;
  }
}

/**
 * 增量提取并缓存神经 10 ms 后验轨道（30 s 分块 + 进度/增量回调 + AbortSignal 取消）。
 * 若分块中途检测到模型切换代次变更，绝不返回未填完的零填充半成品轨道，而是自动按新代次重跑（最多重试 2 次）。
 */
export async function ensureNeuralVadTrack(
  options: Omit<ExtractVadTrackOptions, 'engineMode'>
): Promise<VadPosteriorTrack> {
  throwIfAborted(options.signal);
  const durationSec = options.audioDuration;
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return {
      hopMs: 10,
      originSec: 0,
      numFrames: 0,
      pVad: new Uint8Array(0),
      pObstruent: new Uint8Array(0),
      pStopCl: new Uint8Array(0)
    };
  }

  const hasSession =
    options.sessionId !== null && options.sessionId !== undefined && options.sessionId > 0;
  let monoFallback: Float32Array | null = null;
  let sampleRateFallback = 0;

  if (!hasSession) {
    if (!options.audioBuffer) {
      throw new Error('缺少有效的音频会话或 AudioBuffer，无法提取神经 VAD 特征');
    }
    monoFallback = mixAudioBufferToMono(options.audioBuffer);
    sampleRateFallback = Math.round(options.audioBuffer.sampleRate);
  }

  for (let attempt = 0; attempt <= MAX_GENERATION_RETRIES; attempt++) {
    throwIfAborted(options.signal);
    const startGeneration = vadCacheGeneration;
    const targetModelKey = getCurrentVadModelKey();
    const entry = getOrCreateCacheEntry(options.sessionId, options.audioBuffer, durationSec);

    if (
      !entry.neuralTrack ||
      !entry.neuralFrameMask ||
      entry.neuralModelKey !== targetModelKey
    ) {
      const init = createEmptyNeuralTrack(durationSec);
      entry.neuralTrack = init.track;
      entry.neuralFrameMask = init.mask;
      entry.neuralModelKey = targetModelKey;
    }

    const track = entry.neuralTrack;
    const mask = entry.neuralFrameMask;

    const rStart = clamp(options.rangeAudioStart ?? 0, 0, durationSec);
    const rEnd = clamp(options.rangeAudioEnd ?? durationSec, rStart, durationSec);
    if (rEnd <= rStart + 1e-6) {
      return cloneTrackSnapshot(track);
    }

    const chunkSec = Math.max(5, Number.isFinite(options.chunkSec ?? 30) ? (options.chunkSec ?? 30) : 30);
    const chunks: Array<{ start: number; end: number; fLo: number; fHi: number }> = [];
    for (let t = rStart; t < rEnd - 1e-6; t += chunkSec) {
      const cEnd = Math.min(rEnd, t + chunkSec);
      const fLo = clamp(Math.floor(t * 100 + 1e-6), 0, track.numFrames);
      const fHi = clamp(Math.ceil(cEnd * 100 - 1e-6), fLo, track.numFrames);
      if (fHi > fLo) {
        chunks.push({ start: t, end: cEnd, fLo, fHi });
      }
    }

    const pending = chunks.filter((c) => !isRangeCovered(mask, c.fLo, c.fHi));
    const totalChunks = chunks.length;
    let doneChunks = totalChunks - pending.length;
    const totalSpan = Math.max(1e-6, rEnd - rStart);

    if (pending.length === 0) {
      options.onProgress?.({
        doneChunks: totalChunks,
        totalChunks,
        ratio: 1,
        coveredSec: totalSpan,
        totalSec: totalSpan
      });
      return cloneTrackSnapshot(track);
    }

    const bridge = getPlatformBridge();
    // Ensure externalized built-in VAD neural weights are ready before chunk inference
    if (typeof bridge.getBuiltinNnWeightsStatus === 'function') {
      try {
        const st = await bridge.getBuiltinNnWeightsStatus();
        if (!st.vadLoaded) {
          await ensureBuiltinNnWeights('vad');
        }
      } catch {
        // Ignore status check errors; retry on NN_WEIGHTS_NOT_LOADED below
      }
    }
    options.onProgress?.({
      doneChunks,
      totalChunks,
      ratio: totalChunks > 0 ? doneChunks / totalChunks : 0,
      coveredSec: Math.min(totalSpan, doneChunks * chunkSec),
      totalSec: totalSpan
    });

    let generationChanged = false;
    for (let idx = 0; idx < pending.length; idx++) {
      throwIfAborted(options.signal);
      if (idx > 0) {
        await yieldMainThread();
        throwIfAborted(options.signal);
      }

      if (
        vadCacheGeneration !== startGeneration ||
        getCurrentVadModelKey() !== targetModelKey ||
        entry.neuralTrack !== track
      ) {
        generationChanged = true;
        break;
      }

      const ch = pending[idx];
      let chunkTrack: VadPosteriorTrack;

      if (hasSession) {
        try {
          chunkTrack = await bridge.extractVadPosteriorsChunk(
            options.sessionId!,
            ch.start,
            ch.end
          );
        } catch (err) {
          if (isNnWeightsNotLoadedError(err) === 'vad') {
            const loaded = await ensureBuiltinNnWeights('vad', { forceDownload: true });
            if (!loaded) throw err;
            chunkTrack = await bridge.extractVadPosteriorsChunk(
              options.sessionId!,
              ch.start,
              ch.end
            );
          } else {
            throw err;
          }
        }
      } else {
        const sr = Math.round(sampleRateFallback);
        const mono = monoFallback!;
        const overlapSec = 2.0;
        const padL = Math.max(0, ch.start - overlapSec);
        const padR = Math.min(durationSec, ch.end + overlapSec);
        const sLo = Math.max(0, Math.floor(padL * sr));
        const sHi = Math.min(mono.length, Math.ceil(padR * sr));
        const padOrigin = sLo / sr;
        const fullChunk = await bridge.extractVadPosteriorsPcm(
          mono.subarray(sLo, sHi),
          sr,
          padOrigin
        );
        // Crop fullChunk to [ch.fLo, ch.fHi)
        const count = ch.fHi - ch.fLo;
        const croppedVad = new Uint8Array(count);
        const croppedObs = new Uint8Array(count);
        const croppedStop = new Uint8Array(count);
        const maxLocal = Math.max(0, fullChunk.numFrames - 1);
        for (let k = 0; k < count; k++) {
          const targetT = (ch.fLo + k) * 0.01;
          const localF = clamp(Math.round((targetT - fullChunk.originSec) * 100), 0, maxLocal);
          if (fullChunk.numFrames > 0) {
            croppedVad[k] = fullChunk.pVad[localF];
            croppedObs[k] = fullChunk.pObstruent[localF];
            croppedStop[k] = fullChunk.pStopCl[localF];
          }
        }
        chunkTrack = {
          hopMs: 10,
          originSec: ch.fLo * 0.01,
          numFrames: count,
          pVad: croppedVad,
          pObstruent: croppedObs,
          pStopCl: croppedStop
        };
      }

      throwIfAborted(options.signal);
      if (
        vadCacheGeneration !== startGeneration ||
        getCurrentVadModelKey() !== targetModelKey ||
        entry.neuralTrack !== track
      ) {
        generationChanged = true;
        break;
      }

      // Copy chunk frames into full cached track
      const baseFrame = Math.round(chunkTrack.originSec * 100);
      for (let k = 0; k < chunkTrack.numFrames; k++) {
        const dst = baseFrame + k;
        if (dst >= 0 && dst < track.numFrames) {
          track.pVad[dst] = chunkTrack.pVad[k];
          track.pObstruent[dst] = chunkTrack.pObstruent[k];
          track.pStopCl[dst] = chunkTrack.pStopCl[k];
          mask[dst] = 1;
        }
      }

      doneChunks++;
      const coveredSec = Math.min(totalSpan, doneChunks * chunkSec);
      options.onProgress?.({
        doneChunks,
        totalChunks,
        ratio: totalChunks > 0 ? doneChunks / totalChunks : 1,
        coveredSec,
        totalSec: totalSpan
      });
      options.onPartialTrack?.(cloneTrackSnapshot(track));
    }

    if (!generationChanged) {
      return cloneTrackSnapshot(track);
    }
  }

  throw new VadCacheStaleError();
}

/**
 * 提取并缓存传统规则 10 ms 特征轨道（基于 AudioBuffer，与神经模型代次完全解耦）。
 */
export async function ensureRuleVadTrack(
  options: Omit<ExtractVadTrackOptions, 'engineMode'>
): Promise<RuleFeatureTrack> {
  throwIfAborted(options.signal);
  const durationSec = options.audioDuration;
  const entry = getOrCreateCacheEntry(options.sessionId, options.audioBuffer, durationSec);
  if (entry.ruleTrack && entry.ruleTrack.numFrames > 0) {
    options.onProgress?.({
      doneChunks: 1,
      totalChunks: 1,
      ratio: 1,
      coveredSec: durationSec,
      totalSec: durationSec
    });
    return entry.ruleTrack;
  }

  throwIfAborted(options.signal);
  if (!options.audioBuffer) {
    throw new Error('缺少 AudioBuffer，无法提取传统规则 VAD 特征');
  }

  const mono = mixAudioBufferToMono(options.audioBuffer);
  const totalStages = 5;
  let lastRatio = 0;
  options.onProgress?.({
    doneChunks: 0,
    totalChunks: totalStages,
    ratio: 0,
    coveredSec: 0,
    totalSec: durationSec
  });
  const track = await extractRuleFeatureTrackAsync(
    mono,
    Math.round(options.audioBuffer.sampleRate),
    0,
    20,
    10,
    {
      signal: options.signal,
      onProgress: (prog) => {
        if (options.signal?.aborted) return;
        lastRatio = prog.ratio;
        options.onProgress?.({
          doneChunks: prog.doneStages,
          totalChunks: prog.totalStages,
          ratio: prog.ratio,
          coveredSec: durationSec * prog.ratio,
          totalSec: durationSec
        });
      }
    }
  );
  throwIfAborted(options.signal);
  entry.ruleTrack = track;
  if (lastRatio < 1) {
    options.onProgress?.({
      doneChunks: totalStages,
      totalChunks: totalStages,
      ratio: 1,
      coveredSec: durationSec,
      totalSec: durationSec
    });
  }
  return track;
}

/**
 * 统一特征提取入口：按需返回当前引擎对应的缓存轨道。
 */
export async function extractVadTrack(
  options: ExtractVadTrackOptions
): Promise<{
  neuralTrack: VadPosteriorTrack | null;
  ruleTrack: RuleFeatureTrack | null;
}> {
  if (options.engineMode === 'neural') {
    const neuralTrack = await ensureNeuralVadTrack(options);
    const cached = getCachedVadTracks(options.sessionId, options.audioBuffer);
    return { neuralTrack, ruleTrack: cached.ruleTrack };
  }
  const ruleTrack = await ensureRuleVadTrack(options);
  const cached = getCachedVadTracks(options.sessionId, options.audioBuffer);
  return { neuralTrack: cached.neuralTrack, ruleTrack };
}
