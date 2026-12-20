import {
  extractRuleFeatureTrack,
  type RuleFeatureTrack,
  type RuleVadStageProgress
} from './vadPostprocess.ts';

export interface RuleVadWorkerExtractRequest {
  id: number;
  mono: Float32Array;
  sampleRate: number;
  originSec: number;
  frameMs: number;
  hopMs: number;
}

export type RuleVadWorkerMessage =
  | {
      type: 'progress';
      id: number;
      progress: RuleVadStageProgress;
    }
  | {
      type: 'result';
      id: number;
      track: RuleFeatureTrack;
    }
  | {
      type: 'error';
      id: number;
      error: string;
    };

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<RuleVadWorkerExtractRequest>) => void) | null;
  postMessage: (message: RuleVadWorkerMessage, transfer?: Transferable[]) => void;
}

export function collectRuleTrackTransferables(track: RuleFeatureTrack): Transferable[] {
  const buffers = new Set<ArrayBuffer>();
  const arrays: Array<ArrayBufferView | undefined> = [
    track.logE,
    track.zcr,
    track.pNorm,
    track.speechDb,
    track.localSnrDb,
    track.voicing,
    track.sibilantScore,
    track.formantRatioDb,
    track.sfm,
    track.crestDb,
    track.onsetJumpDb,
    track.specFlux
  ];
  for (const arr of arrays) {
    if (arr && arr.buffer instanceof ArrayBuffer) {
      buffers.add(arr.buffer);
    }
  }
  return Array.from(buffers);
}

const workerScope =
  typeof self !== 'undefined' && typeof window === 'undefined'
    ? (self as unknown as WorkerScopeLike)
    : null;

if (workerScope) {
  workerScope.onmessage = (event: MessageEvent<RuleVadWorkerExtractRequest>) => {
    const req = event.data;
    if (!req || typeof req.id !== 'number') return;
    try {
      const track = extractRuleFeatureTrack(
        req.mono,
        req.sampleRate,
        req.originSec,
        req.frameMs,
        req.hopMs,
        (progress) => {
          workerScope.postMessage({
            type: 'progress',
            id: req.id,
            progress
          });
        }
      );
      const transfer = collectRuleTrackTransferables(track);
      const response: RuleVadWorkerMessage = {
        type: 'result',
        id: req.id,
        track
      };
      if (transfer.length > 0) {
        workerScope.postMessage(response, transfer);
      } else {
        workerScope.postMessage(response);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      workerScope.postMessage({
        type: 'error',
        id: req.id,
        error: message
      });
    }
  };
}
