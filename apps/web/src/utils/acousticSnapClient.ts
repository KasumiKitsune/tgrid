import { getPlatformBridge } from '../bridge/PlatformBridge';
import type { AcousticSnapPeak, AcousticSnapResult } from '../bridge/types';
import { useEditorStore } from '../store/useEditorStore';
import { ensureBuiltinNnWeights, isNnWeightsNotLoadedError } from './nnWeightDownloader.ts';

const SNAP_CONTEXT_PAD_SEC = 0.65;
const MAX_CACHE_ENTRIES_PER_BUFFER = 24;
const CACHE_COVER_EPS_SEC = 1e-6;

interface CachedPeakWindow {
  audioOffset: number;
  xmin: number;
  xmax: number;
  peaks: AcousticSnapPeak[];
}

let peakCacheByBuffer = new WeakMap<AudioBuffer, CachedPeakWindow[]>();
let inflightByBuffer = new WeakMap<AudioBuffer, Map<string, Promise<AcousticSnapPeak[]>>>();
let snapCacheGeneration = 0;

/**
 * Current acoustic snap cache generation (bumped whenever the active segmentation model changes).
 */
export function getAcousticSnapCacheGeneration(): number {
  return snapCacheGeneration;
}

/**
 * Clears all cached acoustic snap peak windows and bumps generation so hot-swapped
 * segmentation models take effect immediately.
 */
export function invalidateAcousticSnapCache(): void {
  snapCacheGeneration += 1;
  peakCacheByBuffer = new WeakMap<AudioBuffer, CachedPeakWindow[]>();
  inflightByBuffer = new WeakMap<AudioBuffer, Map<string, Promise<AcousticSnapPeak[]>>>();
}

function resolveAudioDurationSec(audioBuffer: AudioBuffer): number {
  if (Number.isFinite(audioBuffer.duration) && audioBuffer.duration > 0) {
    return audioBuffer.duration;
  }
  const sr = Number.isFinite(audioBuffer.sampleRate) ? Math.round(audioBuffer.sampleRate) : 0;
  if (sr >= 4000 && audioBuffer.length > 0) {
    return audioBuffer.length / sr;
  }
  return 0;
}

function extractMonoSlice(
  audioBuffer: AudioBuffer,
  startSec: number,
  endSec: number
): { mono: Float32Array; sampleRate: number; originSec: number } | null {
  const rawSampleRate = audioBuffer.sampleRate;
  const sampleRate = Number.isFinite(rawSampleRate) ? Math.round(rawSampleRate) : 0;
  const totalSamples = audioBuffer.length;
  const numChannels = audioBuffer.numberOfChannels;
  if (
    sampleRate < 4000 ||
    totalSamples <= 0 ||
    numChannels <= 0 ||
    !Number.isFinite(startSec) ||
    !Number.isFinite(endSec) ||
    endSec <= startSec
  ) {
    return null;
  }

  const startIdx = Math.max(0, Math.min(totalSamples, Math.floor(startSec * sampleRate)));
  const endIdx = Math.max(startIdx, Math.min(totalSamples, Math.ceil(endSec * sampleRate)));
  const sliceLen = endIdx - startIdx;
  if (sliceLen < 16) {
    return null;
  }

  let mono: Float32Array;
  if (numChannels === 1) {
    mono = audioBuffer.getChannelData(0).subarray(startIdx, endIdx);
  } else {
    mono = new Float32Array(sliceLen);
    const invCh = 1 / numChannels;
    for (let ch = 0; ch < numChannels; ch++) {
      const data = audioBuffer.getChannelData(ch);
      for (let i = 0; i < sliceLen; i++) {
        mono[i] += data[startIdx + i] * invCh;
      }
    }
  }

  return {
    mono,
    sampleRate,
    originSec: startIdx / sampleRate
  };
}

/**
 * Synchronously lookup cached acoustic snap peaks covering `[xmin, xmax]` (in grid time).
 */
export function getCachedAcousticSnapPeaks(
  audioBuffer: AudioBuffer | null,
  audioOffset: number,
  xmin: number,
  xmax: number
): AcousticSnapPeak[] | null {
  if (
    !audioBuffer ||
    !Number.isFinite(audioOffset) ||
    !Number.isFinite(xmin) ||
    !Number.isFinite(xmax) ||
    xmax <= xmin
  ) {
    return null;
  }
  const audioDur = resolveAudioDurationSec(audioBuffer);
  if (audioDur <= 0) return null;
  const qMin = Math.max(audioOffset, xmin);
  const qMax = Math.min(audioOffset + audioDur, xmax);
  if (qMax <= qMin) return null;

  const entries = peakCacheByBuffer.get(audioBuffer);
  if (!entries || entries.length === 0) return null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (
      Math.abs(e.audioOffset - audioOffset) <= CACHE_COVER_EPS_SEC &&
      e.xmin <= qMin + CACHE_COVER_EPS_SEC &&
      e.xmax >= qMax - CACHE_COVER_EPS_SEC
    ) {
      if (
        Math.abs(e.xmin - qMin) <= CACHE_COVER_EPS_SEC &&
        Math.abs(e.xmax - qMax) <= CACHE_COVER_EPS_SEC
      ) {
        return e.peaks;
      }
      return e.peaks.filter(
        (p) => p.timeSec >= qMin - CACHE_COVER_EPS_SEC && p.timeSec <= qMax + CACHE_COVER_EPS_SEC
      );
    }
  }
  return null;
}

/**
 * Asynchronously extract and cache `TGrid-AcouSeg 2.0` acoustic boundary candidate peaks
 * for `[xmin, xmax]` (in grid time). Peaks are returned sorted by ascending `timeSec` (grid time).
 */
export async function prefetchAcousticSnapPeaks(
  audioBuffer: AudioBuffer | null,
  audioOffset: number,
  xmin: number,
  xmax: number
): Promise<AcousticSnapPeak[]> {
  if (
    !audioBuffer ||
    !Number.isFinite(audioOffset) ||
    !Number.isFinite(xmin) ||
    !Number.isFinite(xmax) ||
    xmax <= xmin
  ) {
    return [];
  }

  const audioDur = resolveAudioDurationSec(audioBuffer);
  if (audioDur <= 0) {
    return [];
  }
  const clampedMin = Math.max(audioOffset, xmin);
  const clampedMax = Math.min(audioOffset + audioDur, xmax);
  if (clampedMax <= clampedMin + 0.01) {
    return [];
  }

  const cached = getCachedAcousticSnapPeaks(audioBuffer, audioOffset, clampedMin, clampedMax);
  if (cached) return cached;

  const key = `${audioOffset.toFixed(4)}:${clampedMin.toFixed(4)}:${clampedMax.toFixed(4)}`;
  let inflightMap = inflightByBuffer.get(audioBuffer);
  if (!inflightMap) {
    inflightMap = new Map();
    inflightByBuffer.set(audioBuffer, inflightMap);
  }
  const existing = inflightMap.get(key);
  if (existing) return existing;

  const reqGen = snapCacheGeneration;
  const reqInflightMap = inflightMap;

  const promise = (async () => {
    try {
      const bridge = getPlatformBridge();
      const st = useEditorStore.getState();
      const activeSessionId =
        st?.analysis && st.analysis.sessionId > 0 && Math.abs((st.audioOffset ?? 0) - audioOffset) <= 1e-4
          ? st.analysis.sessionId
          : null;

      let rawPeaks: AcousticSnapPeak[];
      const runExtract = async (): Promise<AcousticSnapPeak[]> => {
        if (
          activeSessionId !== null &&
          typeof bridge.extractAcousticSnapPeaksSession === 'function'
        ) {
          try {
            return await bridge.extractAcousticSnapPeaksSession(
              activeSessionId,
              clampedMin,
              clampedMax
            );
          } catch (err) {
            if (isNnWeightsNotLoadedError(err)) throw err;
            // Fall back cleanly to PCM slice if sessionId expired or unsupported
          }
        }
        const localMin = clampedMin - audioOffset;
        const localMax = clampedMax - audioOffset;
        const slice = extractMonoSlice(
          audioBuffer,
          localMin - SNAP_CONTEXT_PAD_SEC,
          localMax + SNAP_CONTEXT_PAD_SEC
        );
        if (!slice) return [];
        return bridge.extractAcousticSnapPeaks(
          slice.mono,
          slice.sampleRate,
          slice.originSec,
          localMin,
          localMax
        );
      };

      try {
        rawPeaks = await runExtract();
      } catch (err) {
        if (isNnWeightsNotLoadedError(err) === 'seg') {
          const ok = await ensureBuiltinNnWeights('seg');
          if (!ok) return [];
          rawPeaks = await runExtract();
        } else {
          throw err;
        }
      }

      const gridPeaks: AcousticSnapPeak[] = rawPeaks.map((p) => ({
        timeSec: Number((p.timeSec + audioOffset).toFixed(6)),
        strength: p.strength,
        kind: p.kind
      }));

      if (snapCacheGeneration === reqGen) {
        let entries = peakCacheByBuffer.get(audioBuffer);
        if (!entries) {
          entries = [];
          peakCacheByBuffer.set(audioBuffer, entries);
        }
        entries.push({
          audioOffset,
          xmin: clampedMin,
          xmax: clampedMax,
          peaks: gridPeaks
        });
        if (entries.length > MAX_CACHE_ENTRIES_PER_BUFFER) {
          entries.shift();
        }
      }
      return gridPeaks;
    } catch {
      return [];
    } finally {
      reqInflightMap.delete(key);
    }
  })();

  inflightMap.set(key, promise);
  return promise;
}

function selectBestPeakFromCached(
  peaks: readonly AcousticSnapPeak[],
  targetTimeSec: number,
  win: number,
  minBound: number,
  maxBound: number
): AcousticSnapResult {
  const sigma = Math.max(0.012, win * 0.65);
  let bestPeak: AcousticSnapPeak | null = null;
  let bestScore = -Infinity;

  for (const peak of peaks) {
    if (
      !Number.isFinite(peak.timeSec) ||
      peak.timeSec < minBound - CACHE_COVER_EPS_SEC ||
      peak.timeSec > maxBound + CACHE_COVER_EPS_SEC ||
      Math.abs(peak.timeSec - targetTimeSec) > win + CACHE_COVER_EPS_SEC
    ) {
      continue;
    }
    const dt = peak.timeSec - targetTimeSec;
    const gauss = Math.exp(-0.5 * (dt / sigma) * (dt / sigma));
    const kindBoost = peak.kind === 'syllable' ? 1.06 : 1.0;
    const score = peak.strength * gauss * kindBoost;
    if (score > bestScore) {
      bestScore = score;
      bestPeak = peak;
    }
  }

  if (!bestPeak) {
    return {
      found: false,
      snappedTimeSec: targetTimeSec,
      confidence: 0,
      kind: 'none'
    };
  }

  return {
    found: true,
    snappedTimeSec: Number(bestPeak.timeSec.toFixed(6)),
    confidence: bestPeak.strength,
    kind: bestPeak.kind
  };
}

/**
 * One-click snap of a single grid timestamp to the strongest nearby `TGrid-AcouSeg 2.0`
 * phone/syllable boundary within `±windowSec` (default 45 ms).
 */
export async function snapBoundaryAcoustically(
  audioBuffer: AudioBuffer | null,
  audioOffset: number,
  targetTimeSec: number,
  windowSec = 0.045
): Promise<AcousticSnapResult> {
  if (!audioBuffer || !Number.isFinite(audioOffset) || !Number.isFinite(targetTimeSec)) {
    return {
      found: false,
      snappedTimeSec: targetTimeSec,
      confidence: 0,
      kind: 'none'
    };
  }

  const audioDur = resolveAudioDurationSec(audioBuffer);
  const audioStart = audioOffset;
  const audioEnd = audioOffset + audioDur;
  if (audioDur <= 0 || targetTimeSec < audioStart || targetTimeSec > audioEnd) {
    return {
      found: false,
      snappedTimeSec: targetTimeSec,
      confidence: 0,
      kind: 'none'
    };
  }

  const win =
    Number.isFinite(windowSec) && windowSec > 0
      ? Math.max(0.005, Math.min(0.5, windowSec))
      : 0.045;
  const searchMin = Math.max(audioStart, targetTimeSec - win);
  const searchMax = Math.min(audioEnd, targetTimeSec + win);

  if (searchMax > searchMin) {
    const cachedPeaks = getCachedAcousticSnapPeaks(audioBuffer, audioOffset, searchMin, searchMax);
    if (cachedPeaks !== null) {
      return selectBestPeakFromCached(cachedPeaks, targetTimeSec, win, audioStart, audioEnd);
    }
  }

  const localTarget = targetTimeSec - audioOffset;
  const pad = win + SNAP_CONTEXT_PAD_SEC;
  const slice = extractMonoSlice(audioBuffer, localTarget - pad, localTarget + pad);
  if (!slice) {
    return {
      found: false,
      snappedTimeSec: targetTimeSec,
      confidence: 0,
      kind: 'none'
    };
  }

  const res = await getPlatformBridge().snapAcousticBoundary(
    slice.mono,
    slice.sampleRate,
    slice.originSec,
    localTarget,
    win
  );

  if (!res.found || !Number.isFinite(res.snappedTimeSec)) {
    return {
      found: false,
      snappedTimeSec: targetTimeSec,
      confidence: 0,
      kind: 'none'
    };
  }

  const snappedGridSec = Number((res.snappedTimeSec + audioOffset).toFixed(6));
  if (snappedGridSec < audioStart - CACHE_COVER_EPS_SEC || snappedGridSec > audioEnd + CACHE_COVER_EPS_SEC) {
    return {
      found: false,
      snappedTimeSec: targetTimeSec,
      confidence: 0,
      kind: 'none'
    };
  }

  return {
    found: true,
    snappedTimeSec: Math.max(audioStart, Math.min(audioEnd, snappedGridSec)),
    confidence: res.confidence,
    kind: res.kind
  };
}

/**
 * Format a concise user-facing toast message for one-click acoustic boundary snap.
 */
export function formatAcousticSnapToast(
  origTimeSec: number,
  snappedTimeSec: number,
  prefix = '已吸附至声学边界'
): string {
  const deltaMs = Math.round((snappedTimeSec - origTimeSec) * 1000);
  const deltaStr = deltaMs >= 0 ? `+${deltaMs} ms` : `${deltaMs} ms`;
  return `${prefix} (${snappedTimeSec.toFixed(3)} s, ${deltaStr})`;
}
