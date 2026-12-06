import { getPlatformBridge } from '../bridge/PlatformBridge';
import type { CandidateSplitPeak, PinnedCut } from '../bridge/types';
import { useEditorStore } from '../store/useEditorStore';
import type { AcousticSegmentClass, SmartSplitGranularity } from './smartSplit';
import { ensureBuiltinNnWeights, isNnWeightsNotLoadedError } from './nnWeightDownloader.ts';

export type { CandidateSplitPeak, PinnedCut };

export interface AcousticSplitRequest {
  audioBuffer: AudioBuffer;
  xmin: number;
  xmax: number;
  granularity: SmartSplitGranularity;
  durationWeights: readonly number[];
  acousticClasses: readonly AcousticSegmentClass[];
  useNn?: boolean;
  pauseAfterIndices?: readonly number[];
  pinnedCuts?: readonly PinnedCut[];
  /** Document audio timeline offset in seconds (falls back to store audioOffset when omitted) */
  audioOffset?: number;
}

export interface AcousticSplitResponse {
  /** Length = K - 1 strictly increasing interior timestamps in seconds */
  cuts: number[];
  confidence: number;
  usedAcoustic: boolean;
  /** Per-cut confidence in [0, 1], same length as cuts */
  cutConfidences: number[];
  /** Unselected high-prominence acoustic boundary peaks (>= 25 ms away from cuts & edges) */
  candidatePeaks: CandidateSplitPeak[];
}

// 0.65 s context padding each side matches TGrid-AcouSeg 2.0's ±0.65 s (1.3 s) TCN receptive field
const SLICE_PAD_SEC = 0.65;

export async function alignSplitBoundariesAcoustically(
  req: AcousticSplitRequest
): Promise<AcousticSplitResponse | null> {
  const { audioBuffer, xmin, xmax, granularity, durationWeights, acousticClasses } = req;
  if (!audioBuffer || durationWeights.length < 2) {
    return null;
  }

  const rawSampleRate = audioBuffer.sampleRate;
  const roundedSampleRate = Number.isFinite(rawSampleRate) ? Math.round(rawSampleRate) : 0;
  const totalSamples = audioBuffer.length;
  const numChannels = audioBuffer.numberOfChannels;

  if (
    roundedSampleRate < 4000 ||
    totalSamples <= 0 ||
    numChannels <= 0 ||
    !Number.isFinite(xmin) ||
    !Number.isFinite(xmax) ||
    xmax <= xmin
  ) {
    return null;
  }

  const storeState = useEditorStore.getState();
  const rawAudioOffset = req.audioOffset !== undefined ? req.audioOffset : storeState?.audioOffset;
  const audioOffset =
    typeof rawAudioOffset === 'number' && Number.isFinite(rawAudioOffset) ? rawAudioOffset : 0;

  const relXmin = xmin - audioOffset;
  const relXmax = xmax - audioOffset;
  const audioDurationSec = totalSamples / roundedSampleRate;
  if (relXmax <= 0 || relXmin >= audioDurationSec) {
    return null;
  }

  const startIdx = Math.max(
    0,
    Math.min(totalSamples, Math.floor((relXmin - SLICE_PAD_SEC) * roundedSampleRate))
  );
  const endIdx = Math.max(
    startIdx,
    Math.min(totalSamples, Math.ceil((relXmax + SLICE_PAD_SEC) * roundedSampleRate))
  );
  const sliceLen = endIdx - startIdx;
  if (sliceLen <= 0) {
    return null;
  }

  let mono: Float32Array;
  if (numChannels === 1) {
    mono = audioBuffer.getChannelData(0).subarray(startIdx, endIdx);
  } else {
    mono = new Float32Array(sliceLen);
    const invChannels = 1 / numChannels;
    for (let ch = 0; ch < numChannels; ch++) {
      const data = audioBuffer.getChannelData(ch);
      for (let i = 0; i < sliceLen; i++) {
        mono[i] += data[startIdx + i] * invChannels;
      }
    }
  }

  const useNn =
    req.useNn !== undefined ? req.useNn : storeState?.acousticEngineMode === 'neural';

  const bridge = getPlatformBridge();
  if (useNn) {
    await ensureBuiltinNnWeights('seg');
  }

  const activeSessionId =
    storeState?.analysis &&
    storeState.analysis.sessionId > 0 &&
    Math.abs((storeState.audioOffset ?? 0) - audioOffset) <= 1e-4
      ? storeState.analysis.sessionId
      : null;

  const baseParams = {
    sampleRate: roundedSampleRate,
    xmin,
    xmax,
    granularity,
    durationWeights: Array.from(durationWeights),
    acousticClasses: Array.from(acousticClasses),
    useNn,
    pauseAfterIndices:
      req.pauseAfterIndices && req.pauseAfterIndices.length > 0
        ? Array.from(req.pauseAfterIndices)
        : undefined,
    pinnedCuts:
      req.pinnedCuts && req.pinnedCuts.length > 0
        ? req.pinnedCuts.map((p) => ({ cutIndex: p.cutIndex, timeSec: p.timeSec }))
        : undefined
  };

  const runAlign = async () => {
    if (
      activeSessionId !== null &&
      typeof bridge.alignSplitBoundariesSession === 'function'
    ) {
      try {
        return await bridge.alignSplitBoundariesSession(activeSessionId, baseParams);
      } catch (err) {
        if (isNnWeightsNotLoadedError(err)) throw err;
        // Fall back to PCM slice if sessionId is unavailable or expired
      }
    }
    const samplesOriginSec = audioOffset + startIdx / roundedSampleRate;
    return bridge.alignSplitBoundaries(mono, {
      ...baseParams,
      samplesOriginSec
    });
  };

  let res;
  try {
    res = await runAlign();
  } catch (err) {
    if (isNnWeightsNotLoadedError(err) === 'seg') {
      const ok = await ensureBuiltinNnWeights('seg', { forceDownload: true });
      if (!ok) return null;
      res = await runAlign();
    } else {
      throw err;
    }
  }

  const cuts = Array.isArray(res.cuts) ? res.cuts : [];
  for (let i = 0; i < cuts.length; i++) {
    const c = cuts[i];
    if (!Number.isFinite(c) || c <= xmin || c >= xmax || (i > 0 && c <= cuts[i - 1])) {
      return null;
    }
  }

  const cutConfidences =
    Array.isArray(res.cutConfidences) && res.cutConfidences.length === cuts.length
      ? res.cutConfidences
      : cuts.map(() => (res.fallbackToEqual ? 0 : res.confidence));
  const candidatePeaks = Array.isArray(res.candidatePeaks)
    ? res.candidatePeaks.filter(
        (p) => Number.isFinite(p.timeSec) && p.timeSec > xmin && p.timeSec < xmax
      )
    : [];

  return {
    cuts,
    confidence: res.confidence,
    usedAcoustic: !res.fallbackToEqual,
    cutConfidences,
    candidatePeaks
  };
}
