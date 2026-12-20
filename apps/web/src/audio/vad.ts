import { getPlatformBridge } from '../bridge/PlatformBridge';
import type { VadPosteriorTrack } from '../bridge/types';
import type { VadSegment } from '../corpus/types';
import { useEditorStore } from '../store/useEditorStore';
import {
  applyPosteriorFrameAndHop,
  createDefaultVadParams,
  extractRuleFeatureTrack,
  postprocessNeuralTrack,
  postprocessRuleTrack,
  type VadPostprocessParams
} from './vadPostprocess';
import { extractRuleFeatureTrackAsync } from './ruleVadWorkerClient.ts';

export interface VadOptions {
  /** 分析帧长（毫秒），默认 20ms */
  frameMs?: number;
  /** 帧移（毫秒），默认 10ms */
  hopMs?: number;
  /** 丢弃短于该时长的瞬态杂音（毫秒），默认 60ms */
  minSpeechMs?: number;
  /** 合并短于该时长的内部停顿（毫秒），默认 180ms */
  mergeGapMs?: number;
  /** 明显停顿断开参考阈值（毫秒），默认 250ms */
  splitGapMs?: number;
  /** 语音段首尾留白（毫秒），默认 25ms */
  padMs?: number;
  /** 可选同步过零点对齐回调 */
  snapZeroCrossing?: (t: number) => number;
}

export interface AsyncVadOptions extends Omit<VadOptions, 'snapZeroCrossing'> {
  /** 可选同步或异步过零点对齐回调（例如 bridge.findZeroCrossing） */
  snapZeroCrossing?: (t: number) => number | Promise<number>;
  /** 覆盖声学辅助引擎模式（默认读取全局偏好设置） */
  engineMode?: 'neural' | 'classic';
  /** 文档时间偏移（文档时间 = 音频时间 + audioOffset），默认 0 */
  audioOffset?: number;
  /** 可选局部作用窗起点（文档时间） */
  scopeStart?: number;
  /** 可选局部作用窗终点（文档时间） */
  scopeEnd?: number;
  /** 中断信号 */
  signal?: AbortSignal;
  /** 分块进度回调 (doneChunks, totalChunks) */
  onProgress?: (doneChunks: number, totalChunks: number) => void;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) ? v : fallback;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('VAD aborted');
    err.name = 'AbortError';
    throw err;
  }
}

function buildRuleVadPostprocessParams(
  options?: Omit<VadOptions, 'snapZeroCrossing'>
): VadPostprocessParams {
  const params = createDefaultVadParams('standard', 'classic');
  params.minSpeechMs = Math.max(0, finiteOr(options?.minSpeechMs, 60));
  const splitGapMs = finiteOr(options?.splitGapMs, 250);
  const rawMergeGapMs = Math.max(0, finiteOr(options?.mergeGapMs, 180));
  params.mergeGapMs = splitGapMs > 0 ? Math.min(rawMergeGapMs, splitGapMs) : rawMergeGapMs;
  params.splitGapMs = splitGapMs > 0 ? splitGapMs : undefined;
  params.padMs = Math.max(0, finiteOr(options?.padMs, 25));
  return params;
}

function detectRawSegments(
  mono: Float32Array,
  sampleRate: number,
  options?: Omit<VadOptions, 'snapZeroCrossing'>
): VadSegment[] {
  const sr = Math.round(sampleRate);
  if (mono.length === 0 || !Number.isFinite(sr) || sr <= 0) return [];
  const duration = mono.length / sr;
  const frameMs = finiteOr(options?.frameMs, 20);
  const hopMs = finiteOr(options?.hopMs, 10);
  const track = extractRuleFeatureTrack(mono, sr, 0, frameMs, hopMs);
  if (track.numFrames <= 0) return [];

  const params = buildRuleVadPostprocessParams(options);
  return postprocessRuleTrack(track, params, {
    audioDuration: duration,
    audioOffset: 0
  });
}

async function detectRawSegmentsAsync(
  mono: Float32Array,
  sampleRate: number,
  options?: AsyncVadOptions
): Promise<VadSegment[]> {
  throwIfAborted(options?.signal);
  const sr = Math.round(sampleRate);
  if (mono.length === 0 || !Number.isFinite(sr) || sr <= 0) return [];
  const duration = mono.length / sr;
  const frameMs = finiteOr(options?.frameMs, 20);
  const hopMs = finiteOr(options?.hopMs, 10);
  const track = await extractRuleFeatureTrackAsync(mono, sr, 0, frameMs, hopMs, {
    signal: options?.signal,
    onProgress: options?.onProgress
      ? (prog) => {
          if (!options.signal?.aborted) {
            options.onProgress?.(prog.doneStages, prog.totalStages);
          }
        }
      : undefined
  });
  throwIfAborted(options?.signal);
  if (track.numFrames <= 0) return [];

  const params = buildRuleVadPostprocessParams(options);
  return postprocessRuleTrack(track, params, {
    audioDuration: duration,
    audioOffset: 0
  });
}

/**
 * 同步双门限（短时对数能量 + 过零率）静音切分。
 * 过零吸附采用顺序累积循环，严格以已更新的前一段终点作为当前段下界防止重叠。
 */
export function detectSpeechSegments(
  mono: Float32Array,
  sampleRate: number,
  options?: VadOptions
): VadSegment[] {
  const sr = Math.round(sampleRate);
  if (mono.length === 0 || !Number.isFinite(sr) || sr <= 0) return [];
  const segs = detectRawSegments(mono, sr, options);
  const snap = options?.snapZeroCrossing;
  if (!snap || segs.length === 0) return segs;
  const duration = mono.length / sr;

  const out: VadSegment[] = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const lo = out.length > 0 ? out[out.length - 1].end : 0;
    const hi = i + 1 < segs.length ? segs[i + 1].start : duration;
    let s = clamp(seg.start, lo, hi);
    let e = clamp(seg.end, s, hi);
    try {
      const snappedStart = snap(seg.start);
      if (Number.isFinite(snappedStart)) {
        s = clamp(snappedStart, lo, seg.end);
      }
    } catch {
      // 过零点对齐失败时回退原边界
    }
    try {
      const snappedEnd = snap(seg.end);
      if (Number.isFinite(snappedEnd)) {
        e = clamp(snappedEnd, s, hi);
      }
    } catch {
      // 过零点对齐失败时回退原边界
    }
    if (e - s >= 0.005) {
      out.push({ start: s, end: e });
    }
  }
  return out;
}

async function detectNeuralSegmentsChunked(
  mono: Float32Array,
  sampleRate: number,
  options?: AsyncVadOptions
): Promise<VadSegment[]> {
  const sr = Math.round(sampleRate);
  if (mono.length === 0 || !Number.isFinite(sr) || sr <= 0) return [];
  const duration = mono.length / sr;
  const bridge = getPlatformBridge();

  const frameMs = finiteOr(options?.frameMs, 20);
  const hopMs = finiteOr(options?.hopMs, 10);
  const minSpeechMs = Math.max(0, finiteOr(options?.minSpeechMs, 60));
  const splitGapMs = finiteOr(options?.splitGapMs, 250);
  const rawMergeGapMs = Math.max(0, finiteOr(options?.mergeGapMs, 180));
  const mergeGapMs = splitGapMs > 0 ? Math.min(rawMergeGapMs, splitGapMs) : rawMergeGapMs;
  const padMs = Math.max(0, finiteOr(options?.padMs, 25));

  // Short recordings (<= 34 s): single-pass Rust TGrid-VAD 1.0 inference (zero double-chunking)
  if (duration <= 34.0) {
    throwIfAborted(options?.signal);
    const segs = await bridge.detectSpeechSegmentsNn(mono, sr, {
      frameMs,
      hopMs,
      minSpeechMs,
      mergeGapMs,
      splitGapMs,
      padMs,
      snapZeroCrossing: false
    });
    throwIfAborted(options?.signal);
    options?.onProgress?.(1, 1);
    return segs;
  }

  // Long recordings (> 34 s): extract unified 100 Hz posteriors in 30 s chunks with 2.0 s overlap,
  // then run a single global hysteresis + stop-closure + internal pause-valley split pass
  // identical to the <= 34 s Rust path.
  const chunkSec = 30.0;
  const overlapSec = 2.0;
  const totalFrames = Math.max(1, Math.round(duration * 100));
  const pVad = new Uint8Array(totalFrames);
  const pObstruent = new Uint8Array(totalFrames);
  const pStopCl = new Uint8Array(totalFrames);

  let chunkIdx = 0;
  const totalChunks = Math.max(1, Math.ceil(duration / chunkSec));
  for (let tStart = 0; tStart < duration - 1e-6; tStart += chunkSec) {
    throwIfAborted(options?.signal);
    if (chunkIdx > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      throwIfAborted(options?.signal);
    }
    chunkIdx++;

    const tEnd = Math.min(duration, tStart + chunkSec);
    const padL = Math.max(0, tStart - overlapSec);
    const padR = Math.min(duration, tEnd + overlapSec);
    const sLo = Math.max(0, Math.floor(padL * sr));
    const sHi = Math.min(mono.length, Math.ceil(padR * sr));
    if (sHi <= sLo + 16) break;

    const sliceOrigin = sLo / sr;
    const chunkTrack = await bridge.extractVadPosteriorsPcm(
      mono.subarray(sLo, sHi),
      sr,
      sliceOrigin
    );
    throwIfAborted(options?.signal);

    const fLo = clamp(Math.floor(tStart * 100 + 1e-6), 0, totalFrames);
    const fHi = clamp(Math.ceil(tEnd * 100 - 1e-6), fLo, totalFrames);
    const maxLocal = Math.max(0, chunkTrack.numFrames - 1);
    for (let f = fLo; f < fHi; f++) {
      const targetT = f * 0.01;
      const localF = clamp(Math.round((targetT - chunkTrack.originSec) * 100), 0, maxLocal);
      if (chunkTrack.numFrames > 0) {
        pVad[f] = chunkTrack.pVad[localF];
        pObstruent[f] = chunkTrack.pObstruent[localF];
        pStopCl[f] = chunkTrack.pStopCl[localF];
      }
    }
    options?.onProgress?.(chunkIdx, totalChunks);
  }

  const unifiedTrack = applyPosteriorFrameAndHop(
    {
      hopMs: 10,
      originSec: 0,
      numFrames: totalFrames,
      pVad,
      pObstruent,
      pStopCl
    },
    frameMs,
    hopMs
  );

  const params = createDefaultVadParams('standard', 'neural');
  params.minSpeechMs = minSpeechMs;
  params.mergeGapMs = mergeGapMs;
  params.splitGapMs = splitGapMs > 0 ? splitGapMs : undefined;
  params.maxStopGapMs = splitGapMs > 0 ? Math.min(160, splitGapMs * 0.99) : 160;
  params.padMs = padMs;
  return postprocessNeuralTrack(unifiedTrack, params, {
    audioDuration: duration,
    audioOffset: 0
  });
}

/**
 * 异步语音端点检测：默认启用 TGrid-VAD 1.0（30 s 分块 + 2.0 s 重叠 + 全局能量锚点），
 * 经典模式或推理异常时无缝回退至纯规则双门限，支持 audioOffset、局部作用窗、进度与取消控制。
 */
export async function detectSpeechSegmentsAsync(
  mono: Float32Array,
  sampleRate: number,
  options?: AsyncVadOptions
): Promise<VadSegment[]> {
  throwIfAborted(options?.signal);
  const sr = Math.round(sampleRate);
  if (mono.length === 0 || !Number.isFinite(sr) || sr <= 0) return [];
  const audioDuration = mono.length / sr;
  const audioOffset = Number.isFinite(options?.audioOffset ?? 0) ? (options?.audioOffset ?? 0) : 0;
  const docMin = audioOffset;
  const docMax = audioOffset + audioDuration;
  const hasScope = options?.scopeStart !== undefined || options?.scopeEnd !== undefined;
  const effDocStart =
    options?.scopeStart !== undefined && Number.isFinite(options.scopeStart)
      ? Math.max(docMin, options.scopeStart)
      : docMin;
  const effDocEnd =
    options?.scopeEnd !== undefined && Number.isFinite(options.scopeEnd)
      ? Math.min(docMax, options.scopeEnd)
      : docMax;
  if (effDocEnd <= effDocStart + 1e-6) return [];

  const sLo = hasScope ? Math.max(0, Math.floor((effDocStart - audioOffset) * sr)) : 0;
  const sHi = hasScope
    ? Math.min(mono.length, Math.ceil((effDocEnd - audioOffset) * sr))
    : mono.length;
  const workingMono = hasScope ? mono.subarray(sLo, sHi) : mono;
  const sliceOriginDoc = audioOffset + sLo / sr;
  const mode = options?.engineMode ?? useEditorStore.getState().acousticEngineMode;
  let segs: VadSegment[] | null = null;
  if (mode === 'neural') {
    try {
      segs = await detectNeuralSegmentsChunked(workingMono, sr, options);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      segs = null;
    }
  }
  if (segs === null) {
    throwIfAborted(options?.signal);
    segs = await detectRawSegmentsAsync(workingMono, sr, options);
  }
  const docSegs: VadSegment[] = segs
    .filter((seg) => Number.isFinite(seg.start) && Number.isFinite(seg.end))
    .map((seg) => ({
      start: clamp(seg.start + sliceOriginDoc, effDocStart, effDocEnd),
      end: clamp(seg.end + sliceOriginDoc, effDocStart, effDocEnd)
    }))
    .filter((seg) => seg.end - seg.start > 1e-6);

  const snap = options?.snapZeroCrossing;
  if (!snap || docSegs.length === 0) return docSegs;
  const out: VadSegment[] = [];
  for (let i = 0; i < docSegs.length; i++) {
    throwIfAborted(options?.signal);
    const seg = docSegs[i];
    const lo = out.length > 0 ? out[out.length - 1].end : effDocStart;
    const hi = i + 1 < docSegs.length ? docSegs[i + 1].start : effDocEnd;
    let s = clamp(seg.start, lo, hi);
    let e = clamp(seg.end, s, hi);
    try {
      const snappedStart = await snap(seg.start);
      throwIfAborted(options?.signal);
      if (Number.isFinite(snappedStart)) s = clamp(snappedStart, lo, seg.end);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      // 过零点对齐失败时回退原边界
    }
    try {
      const snappedEnd = await snap(seg.end);
      throwIfAborted(options?.signal);
      if (Number.isFinite(snappedEnd)) e = clamp(snappedEnd, s, hi);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      // 过零点对齐失败时回退原边界
    }
    if (e - s >= 0.005) {
      out.push({ start: s, end: e });
    }
  }
  return out;
}

export * from './vadPostprocess';
export * from './vadCache';
export * from './vadWriter';
export { extractRuleFeatureTrackAsync } from './ruleVadWorkerClient.ts';
