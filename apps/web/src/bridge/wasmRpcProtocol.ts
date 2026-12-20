import type { AudioAnalysisSummary } from './types';

export type WasmRpcMethod =
  | 'init'
  | 'engineInfo'
  | 'parsePraat'
  | 'parsePraatWithRecovery'
  | 'parseTextGrid'
  | 'serializeTextGrid'
  | 'serializeCollection'
  | 'sliceTextGrid'
  | 'scanDiagnostics'
  | 'buildZipStore'
  | 'decodePraatTrigraphs'
  | 'encodePraatTrigraphs'
  | 'hasPraatTrigraphs'
  | 'getYunlongCandidates'
  | 'stepYunlongChar'
  | 'getPraatMatches'
  | 'lookupIpaSymbol'
  | 'summarizeAudio'
  | 'summarizeAudioSession'
  | 'loadPcmSession'
  | 'loadPcmSessionLazy'
  | 'loadWavSession'
  | 'loadWavSessionLazy'
  | 'computeSessionAcoustics'
  | 'removeAudioSession'
  | 'clearAudioSession'
  | 'renderSpectrogramRgba'
  | 'computeBandContours'
  | 'computeWaveformPath'
  | 'findZeroCrossing'
  | 'alignSplitBoundaries'
  | 'alignSplitBoundariesSession'
  | 'detectSpeechSegmentsNn'
  | 'detectSpeechSegmentsNnSession'
  | 'extractVadPosteriorsChunk'
  | 'extractVadPosteriorsPcm'
  | 'extractAcousticSnapPeaks'
  | 'extractAcousticSnapPeaksSession'
  | 'snapAcousticBoundary'
  | 'snapAcousticBoundarySession'
  | 'getBuiltinNnWeightsStatus'
  | 'saveAndRegisterNnWeights'
  | 'setActiveSegModelBytes'
  | 'setActiveVadModelBytes'
  | 'resetBuiltinModel'
  | 'inspectTgnnBytes'
  | 'getActiveModelsInfo'
  | 'finetuneCreateSession'
  | 'finetuneAddSamplePcm'
  | 'finetuneAddSampleSession'
  | 'finetunePrepareSession'
  | 'finetuneStepEpoch'
  | 'finetuneFinishSession'
  | 'finetuneDropSession';

export interface WasmRpcRequest {
  id: number;
  method: WasmRpcMethod;
  args: unknown[];
}

export type WasmRpcResponse =
  | {
      id: number;
      ok: true;
      result: unknown;
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

export interface VadTrackBuffers {
  hopMs: number;
  originSec: number;
  numFrames: number;
  pVad: ArrayBuffer;
  pObstruent: ArrayBuffer;
  pStopCl: ArrayBuffer;
}

export type PackedAudioAnalysisRpcResult =
  | {
      kind: 'packed';
      buffer: ArrayBuffer;
    }
  | {
      kind: 'summary';
      summary: AudioAnalysisSummary;
    };

export type PackedVadChunkRpcResult =
  | {
      kind: 'packed';
      buffer: ArrayBuffer;
    }
  | ({
      kind: 'track';
    } & VadTrackBuffers);

export interface WasmRpcExecutionOutput {
  result: unknown;
  transfer?: Transferable[];
}

/**
 * Returns a standalone owned `ArrayBuffer` for a `Uint8Array` so it can be
 * safely placed in a `postMessage` transfer list without ever detaching
 * a larger shared buffer or WASM linear memory.
 */
export function toOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
