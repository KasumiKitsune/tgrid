import { getPlatformBridge } from '../bridge/PlatformBridge';
import type { CandidateSplitPeak, PinnedCut } from '../bridge/types';
import { useEditorStore } from '../store/useEditorStore';
import type { AcousticSegmentClass, SmartSplitGranularity } from './smartSplit';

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
  /** Document audio timeline offset in seconds (defaults to 0 when omitted) */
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

  const sampleRate = audioBuffer.sampleRate;
  const totalSamples = audioBuffer.length;
  const numChannels = audioBuffer.numberOfChannels;

  if (
    !Number.isFinite(sampleRate) ||
    sampleRate < 4000 ||
    totalSamples <= 0 ||
    numChannels <= 0 ||
    !Number.isFinite(xmin) ||
    !Number.isFinite(xmax) ||
    xmax <= xmin
  ) {
    return null;
  }

  const audioOffset = Number.isFinite(req.audioOffset) ? req.audioOffset! : 0;
  const relXmin = xmin - audioOffset;
  const relXmax = xmax - audioOffset;
  const startIdx = Math.max(
    0,
    Math.min(totalSamples, Math.floor((relXmin - SLICE_PAD_SEC) * sampleRate))
  );
  const endIdx = Math.max(
    startIdx,
    Math.min(totalSamples, Math.ceil((relXmax + SLICE_PAD_SEC) * sampleRate))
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
    req.useNn !== undefined
      ? req.useNn
      : useEditorStore.getState().acousticEngineMode === 'neural';

  const bridge = getPlatformBridge();
  const res = await bridge.alignSplitBoundaries(mono, {
    sampleRate: Math.round(sampleRate),
    samplesOriginSec: audioOffset + startIdx / sampleRate,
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
  });

  const cutConfidences =
    Array.isArray(res.cutConfidences) && res.cutConfidences.length === res.cuts.length
      ? res.cutConfidences
      : res.cuts.map(() => (res.fallbackToEqual ? 0 : res.confidence));
  const candidatePeaks = Array.isArray(res.candidatePeaks) ? res.candidatePeaks : [];

  return {
    cuts: res.cuts,
    confidence: res.confidence,
    usedAcoustic: !res.fallbackToEqual,
    cutConfidences,
    candidatePeaks
  };
}
