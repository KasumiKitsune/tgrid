import * as tgWasmModule from '../wasm-pkg/tg_wasm';
import {
  initSync,
  engine_info_json,
  parse_praat_to_json,
  parse_praat_with_recovery_json,
  parse_textgrid_to_json,
  serialize_textgrid_from_json,
  serialize_collection_from_json,
  slice_textgrid_json,
  scan_diagnostics_json,
  build_zip_store_packed,
  decode_praat_trigraphs_json,
  encode_praat_trigraphs_json,
  has_praat_trigraphs,
  get_yunlong_candidates_json,
  step_yunlong_char_json,
  get_praat_matches_json,
  lookup_ipa_symbol_json,
  summarize_audio_json,
  load_pcm_session_json,
  load_wav_session_json,
  remove_audio_session,
  clear_audio_session,
  render_spectrogram_rgba_packed,
  compute_band_contours_json,
  compute_waveform_path,
  find_zero_crossing,
  align_split_boundaries_json,
  detect_speech_segments_nn_json,
  extract_vad_posteriors_chunk_json,
  extract_vad_posteriors_pcm_json,
  extract_acoustic_snap_peaks_json,
  snap_acoustic_boundary_json,
  set_active_seg_model_bytes,
  set_active_vad_model_bytes,
  reset_builtin_model,
  inspect_tgnn_bytes,
  get_active_models_info,
  finetune_create_session,
  finetune_add_sample_pcm,
  finetune_prepare_session,
  finetune_step_epoch,
  finetune_finish_session,
  finetune_drop_session
} from '../wasm-pkg/tg_wasm';
import type {
  AcousticSnapPeak,
  AcousticSnapResult,
  AcousticSplitResult,
  ActiveModelsInfo,
  AudioAnalysisSummary,
  AudioSummary,
  CollectionFormat,
  ContourPath,
  EngineInfo,
  FinetuneEpochMetrics,
  FinetunePrepareSummary,
  FinetuneSampleStats,
  IpaCandidate,
  IpaConvertResult,
  IpaSymbolInfo,
  ModelProfileMeta,
  ParseOutcome,
  ParsedDocument,
  PraatMatch,
  TextGrid,
  TextGridFormat,
  TierDiagnostics,
  VadSegmentResult,
  YunlongStepResult
} from './types';
import {
  toOwnedArrayBuffer,
  type PackedAudioAnalysisRpcResult,
  type PackedVadChunkRpcResult,
  type VadTrackBuffers,
  type WasmRpcExecutionOutput,
  type WasmRpcMethod
} from './wasmRpcProtocol';

// Optional Phase 0+1 WASM exports resolved dynamically from namespace so TypeScript compiles
// cleanly both before and after `npm run build:wasm` regenerates `tg_wasm.d.ts`.
type DynamicWasmExports = Record<string, ((...args: unknown[]) => unknown) | undefined>;
const dynWasm = tgWasmModule as unknown as DynamicWasmExports;

let wasmInitialized = false;
let wasmInitPromise: Promise<void> | null = null;

function decodeDataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function gunzipBytesNative(gzBytes: Uint8Array): Promise<ArrayBuffer> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream("gzip") is unavailable in this browser runtime');
  }
  const copy = new Uint8Array(gzBytes.byteLength);
  copy.set(gzBytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

async function doInitWasmRuntime(wasmSource: string | ArrayBuffer): Promise<void> {
  if (wasmSource instanceof ArrayBuffer) {
    const mod =
      typeof WebAssembly.compile === 'function'
        ? await WebAssembly.compile(wasmSource)
        : new Uint8Array(wasmSource);
    initSync({ module: mod });
    wasmInitialized = true;
    return;
  }

  if (wasmSource.startsWith('data:')) {
    // Single-file offline HTML mode (supports gzip+base64 via native DecompressionStream('gzip')
    // as well as plain uncompressed data URIs under file:// with zero CORS issues)
    const decodedBytes = decodeDataUrlToBytes(wasmSource);
    const isGzipped =
      wasmSource.startsWith('data:application/wasm+gzip;base64,') ||
      (decodedBytes.byteLength >= 2 && decodedBytes[0] === 0x1f && decodedBytes[1] === 0x8b);
    const rawBuf = isGzipped
      ? await gunzipBytesNative(decodedBytes)
      : decodedBytes.buffer.slice(
          decodedBytes.byteOffset,
          decodedBytes.byteOffset + decodedBytes.byteLength
        );
    const mod =
      typeof WebAssembly.compile === 'function'
        ? await WebAssembly.compile(rawBuf as ArrayBuffer)
        : new Uint8Array(rawBuf);
    initSync({ module: mod });
  } else {
    const fetchWasmBytes = async (): Promise<Uint8Array> => {
      const resp = await fetch(wasmSource);
      if (!resp.ok) {
        throw new Error(
          `Failed to fetch WASM module: HTTP ${resp.status}${resp.statusText ? ` ${resp.statusText}` : ''}`
        );
      }
      return new Uint8Array(await resp.arrayBuffer());
    };

    const mod =
      typeof WebAssembly.compileStreaming === 'function'
        ? await WebAssembly.compileStreaming(fetch(wasmSource)).catch(() => fetchWasmBytes())
        : await fetchWasmBytes();
    initSync({ module: mod });
  }
  wasmInitialized = true;
}

export async function initWasmRuntime(wasmSource: string | ArrayBuffer): Promise<void> {
  if (wasmInitialized) return;
  if (!wasmInitPromise) {
    wasmInitPromise = doInitWasmRuntime(wasmSource).catch((err) => {
      wasmInitPromise = null;
      throw err;
    });
  }
  return wasmInitPromise;
}

export async function executeWasmRpc(
  method: WasmRpcMethod,
  args: unknown[]
): Promise<WasmRpcExecutionOutput> {
  switch (method) {
    case 'init': {
      await initWasmRuntime(args[0] as string | ArrayBuffer);
      return { result: undefined };
    }

    case 'engineInfo':
      return { result: JSON.parse(engine_info_json()) as EngineInfo };

    case 'parsePraat':
      return {
        result: JSON.parse(
          parse_praat_to_json(args[0] as Uint8Array, args[1] as string)
        ) as ParsedDocument
      };

    case 'parsePraatWithRecovery':
      return {
        result: JSON.parse(
          parse_praat_with_recovery_json(
            args[0] as Uint8Array,
            args[1] as string | undefined,
            args[2] as string
          )
        ) as ParseOutcome
      };

    case 'parseTextGrid':
      return { result: JSON.parse(parse_textgrid_to_json(args[0] as Uint8Array)) as TextGrid };

    case 'serializeTextGrid': {
      const bytes = serialize_textgrid_from_json(args[0] as string, args[1] as TextGridFormat);
      const buf = toOwnedArrayBuffer(bytes);
      return { result: buf, transfer: [buf] };
    }

    case 'serializeCollection': {
      const bytes = serialize_collection_from_json(args[0] as string, args[1] as CollectionFormat);
      const buf = toOwnedArrayBuffer(bytes);
      return { result: buf, transfer: [buf] };
    }

    case 'sliceTextGrid':
      return {
        result: JSON.parse(slice_textgrid_json(args[0] as string, args[1] as string)) as TextGrid
      };

    case 'scanDiagnostics':
      return {
        result: JSON.parse(scan_diagnostics_json(args[0] as string)) as TierDiagnostics[]
      };

    case 'buildZipStore': {
      const bytes = build_zip_store_packed(
        args[0] as string,
        args[1] as Uint32Array,
        args[2] as Uint8Array
      );
      const buf = toOwnedArrayBuffer(bytes);
      return { result: buf, transfer: [buf] };
    }

    case 'decodePraatTrigraphs':
      return {
        result: JSON.parse(decode_praat_trigraphs_json(args[0] as string)) as IpaConvertResult
      };

    case 'encodePraatTrigraphs':
      return {
        result: JSON.parse(encode_praat_trigraphs_json(args[0] as string)) as IpaConvertResult
      };

    case 'hasPraatTrigraphs':
      return { result: has_praat_trigraphs(args[0] as string) };

    case 'getYunlongCandidates':
      return {
        result: JSON.parse(get_yunlong_candidates_json(args[0] as string)) as IpaCandidate[]
      };

    case 'stepYunlongChar':
      return {
        result: JSON.parse(
          step_yunlong_char_json(args[0] as string, args[1] as string)
        ) as YunlongStepResult
      };

    case 'getPraatMatches':
      return { result: JSON.parse(get_praat_matches_json(args[0] as string)) as PraatMatch[] };

    case 'lookupIpaSymbol':
      return { result: JSON.parse(lookup_ipa_symbol_json(args[0] as string)) as IpaSymbolInfo };

    case 'summarizeAudio':
      return {
        result: JSON.parse(
          summarize_audio_json(args[0] as Float32Array, args[1] as number)
        ) as AudioSummary
      };

    case 'summarizeAudioSession': {
      const fn = dynWasm['summarize_audio_session_json'];
      if (typeof fn === 'function') {
        return { result: JSON.parse(fn(args[0] as number) as string) as AudioSummary };
      }
      throw new Error('summarize_audio_session_json is not exported by current WASM build');
    }

    case 'loadPcmSession': {
      const samples = args[0] as Float32Array;
      const sampleRate = args[1] as number;
      const offset = args[2] as number;
      const packedFn = dynWasm['load_pcm_session_packed'];
      if (typeof packedFn === 'function') {
        const packed = packedFn(samples, sampleRate, offset) as Uint8Array;
        const buffer = toOwnedArrayBuffer(packed);
        const result: PackedAudioAnalysisRpcResult = { kind: 'packed', buffer };
        return { result, transfer: [buffer] };
      }
      const summary = JSON.parse(
        load_pcm_session_json(samples, sampleRate, offset)
      ) as AudioAnalysisSummary;
      const result: PackedAudioAnalysisRpcResult = { kind: 'summary', summary };
      return { result };
    }

    case 'loadPcmSessionLazy': {
      const fn = dynWasm['load_pcm_session_lazy_json'];
      if (typeof fn === 'function') {
        return {
          result: JSON.parse(
            fn(args[0] as Float32Array, args[1] as number, args[2] as number) as string
          ) as AudioAnalysisSummary
        };
      }
      return {
        result: JSON.parse(
          load_pcm_session_json(args[0] as Float32Array, args[1] as number, args[2] as number)
        ) as AudioAnalysisSummary
      };
    }

    case 'loadWavSession': {
      const bytes = args[0] as Uint8Array;
      const offset = args[1] as number;
      const packedFn = dynWasm['load_wav_session_packed'];
      if (typeof packedFn === 'function') {
        const packed = packedFn(bytes, offset) as Uint8Array;
        const buffer = toOwnedArrayBuffer(packed);
        const result: PackedAudioAnalysisRpcResult = { kind: 'packed', buffer };
        return { result, transfer: [buffer] };
      }
      const summary = JSON.parse(load_wav_session_json(bytes, offset)) as AudioAnalysisSummary;
      const result: PackedAudioAnalysisRpcResult = { kind: 'summary', summary };
      return { result };
    }

    case 'loadWavSessionLazy': {
      const fn = dynWasm['load_wav_session_lazy_json'];
      if (typeof fn === 'function') {
        return {
          result: JSON.parse(
            fn(args[0] as Uint8Array, args[1] as number) as string
          ) as AudioAnalysisSummary
        };
      }
      return {
        result: JSON.parse(
          load_wav_session_json(args[0] as Uint8Array, args[1] as number)
        ) as AudioAnalysisSummary
      };
    }

    case 'computeSessionAcoustics': {
      const sessionId = args[0] as number;
      const packedFn = dynWasm['compute_session_acoustics_packed'];
      if (typeof packedFn === 'function') {
        const packed = packedFn(sessionId) as Uint8Array;
        const buffer = toOwnedArrayBuffer(packed);
        const result: PackedAudioAnalysisRpcResult = { kind: 'packed', buffer };
        return { result, transfer: [buffer] };
      }
      const fn = dynWasm['compute_session_acoustics_json'];
      if (typeof fn === 'function') {
        const summary = JSON.parse(fn(sessionId) as string) as AudioAnalysisSummary;
        const result: PackedAudioAnalysisRpcResult = { kind: 'summary', summary };
        return { result };
      }
      throw new Error('compute_session_acoustics_json is not exported by current WASM build');
    }

    case 'removeAudioSession':
      remove_audio_session(args[0] as number);
      return { result: undefined };

    case 'clearAudioSession':
      clear_audio_session();
      return { result: undefined };

    case 'renderSpectrogramRgba': {
      const packed = render_spectrogram_rgba_packed(
        args[0] as number,
        args[1] as string,
        args[2] as number,
        args[3] as number,
        args[4] as number,
        args[5] as number,
        args[6] as number,
        args[7] as number,
        args[8] as string
      );
      const buf = toOwnedArrayBuffer(packed);
      return { result: buf, transfer: [buf] };
    }

    case 'computeBandContours':
      return {
        result: JSON.parse(
          compute_band_contours_json(
            args[0] as number,
            args[1] as string,
            args[2] as number,
            args[3] as number,
            args[4] as number,
            args[5] as number,
            args[6] as number,
            args[7] as number,
            args[8] as boolean,
            args[9] as string,
            args[10] as number,
            args[11] as string
          )
        ) as ContourPath[]
      };

    case 'computeWaveformPath':
      return {
        result: compute_waveform_path(
          args[0] as number,
          args[1] as string,
          args[2] as number,
          args[3] as number
        )
      };

    case 'findZeroCrossing':
      return {
        result: find_zero_crossing(args[0] as number, args[1] as number, args[2] as number)
      };

    case 'alignSplitBoundaries':
      return {
        result: JSON.parse(
          align_split_boundaries_json(args[0] as Float32Array, args[1] as string)
        ) as AcousticSplitResult
      };

    case 'alignSplitBoundariesSession': {
      const fn = dynWasm['align_split_boundaries_session_json'];
      if (typeof fn !== 'function') {
        throw new Error('align_split_boundaries_session_json is not exported by current WASM build');
      }
      return {
        result: JSON.parse(fn(args[0] as number, args[1] as string) as string) as AcousticSplitResult
      };
    }

    case 'detectSpeechSegmentsNn':
      return {
        result: JSON.parse(
          detect_speech_segments_nn_json(
            args[0] as Float32Array,
            args[1] as number,
            args[2] as string
          )
        ) as VadSegmentResult[]
      };

    case 'detectSpeechSegmentsNnSession': {
      const fn = dynWasm['detect_speech_segments_nn_session_json'];
      if (typeof fn !== 'function') {
        throw new Error(
          'detect_speech_segments_nn_session_json is not exported by current WASM build'
        );
      }
      return {
        result: JSON.parse(fn(args[0] as number, args[1] as string) as string) as VadSegmentResult[]
      };
    }

    case 'extractVadPosteriorsChunk': {
      const sessionId = args[0] as number;
      const startSec = args[1] as number;
      const endSec = args[2] as number;
      const packedFn = dynWasm['extract_vad_posteriors_chunk_packed'];
      if (typeof packedFn === 'function') {
        const packed = packedFn(sessionId, startSec, endSec) as Uint8Array;
        const buffer = toOwnedArrayBuffer(packed);
        const result: PackedVadChunkRpcResult = { kind: 'packed', buffer };
        return { result, transfer: [buffer] };
      }
      const raw = JSON.parse(extract_vad_posteriors_chunk_json(sessionId, startSec, endSec)) as {
        hopMs: number;
        originSec: number;
        numFrames: number;
        pVad: number[];
        pObstruent: number[];
        pStopCl: number[];
      };
      const pVad = toOwnedArrayBuffer(Uint8Array.from(raw.pVad));
      const pObstruent = toOwnedArrayBuffer(Uint8Array.from(raw.pObstruent));
      const pStopCl = toOwnedArrayBuffer(Uint8Array.from(raw.pStopCl));
      const result: PackedVadChunkRpcResult = {
        kind: 'track',
        hopMs: raw.hopMs,
        originSec: raw.originSec,
        numFrames: raw.numFrames,
        pVad,
        pObstruent,
        pStopCl
      };
      return { result, transfer: [pVad, pObstruent, pStopCl] };
    }

    case 'extractVadPosteriorsPcm': {
      const raw = JSON.parse(
        extract_vad_posteriors_pcm_json(
          args[0] as Float32Array,
          args[1] as number,
          args[2] as number
        )
      ) as {
        hopMs: number;
        originSec: number;
        numFrames: number;
        pVad: number[];
        pObstruent: number[];
        pStopCl: number[];
      };
      const pVad = toOwnedArrayBuffer(Uint8Array.from(raw.pVad));
      const pObstruent = toOwnedArrayBuffer(Uint8Array.from(raw.pObstruent));
      const pStopCl = toOwnedArrayBuffer(Uint8Array.from(raw.pStopCl));
      const result: VadTrackBuffers = {
        hopMs: raw.hopMs,
        originSec: raw.originSec,
        numFrames: raw.numFrames,
        pVad,
        pObstruent,
        pStopCl
      };
      return { result, transfer: [pVad, pObstruent, pStopCl] };
    }

    case 'extractAcousticSnapPeaks':
      return {
        result: JSON.parse(
          extract_acoustic_snap_peaks_json(
            args[0] as Float32Array,
            args[1] as number,
            args[2] as number,
            args[3] as number,
            args[4] as number
          )
        ) as AcousticSnapPeak[]
      };

    case 'extractAcousticSnapPeaksSession': {
      const fn = dynWasm['extract_acoustic_snap_peaks_session_json'];
      if (typeof fn !== 'function') {
        throw new Error(
          'extract_acoustic_snap_peaks_session_json is not exported by current WASM build'
        );
      }
      return {
        result: JSON.parse(
          fn(args[0] as number, args[1] as number, args[2] as number) as string
        ) as AcousticSnapPeak[]
      };
    }

    case 'snapAcousticBoundary':
      return {
        result: JSON.parse(
          snap_acoustic_boundary_json(
            args[0] as Float32Array,
            args[1] as number,
            args[2] as number,
            args[3] as number,
            args[4] as number
          )
        ) as AcousticSnapResult
      };

    case 'snapAcousticBoundarySession': {
      const fn = dynWasm['snap_acoustic_boundary_session_json'];
      if (typeof fn !== 'function') {
        throw new Error(
          'snap_acoustic_boundary_session_json is not exported by current WASM build'
        );
      }
      return {
        result: JSON.parse(
          fn(args[0] as number, args[1] as number, args[2] as number) as string
        ) as AcousticSnapResult
      };
    }

    case 'getBuiltinNnWeightsStatus': {
      const statusFn = dynWasm['get_builtin_nn_weights_status_json'];
      if (typeof statusFn === 'function') {
        const parsed = JSON.parse(statusFn() as string) as {
          seg2Loaded?: boolean;
          vad1Loaded?: boolean;
          segLoaded?: boolean;
          vadLoaded?: boolean;
        };
        return {
          result: {
            segLoaded: Boolean(parsed.seg2Loaded ?? parsed.segLoaded),
            vadLoaded: Boolean(parsed.vad1Loaded ?? parsed.vadLoaded)
          }
        };
      }
      const segFn = dynWasm['has_builtin_seg2_weights'];
      const vadFn = dynWasm['has_builtin_vad1_weights'];
      if (typeof segFn === 'function' && typeof vadFn === 'function') {
        return {
          result: {
            segLoaded: Boolean(segFn()),
            vadLoaded: Boolean(vadFn())
          }
        };
      }
      // Legacy embedded-weights WASM build always has both built-ins loaded
      return { result: { segLoaded: true, vadLoaded: true } };
    }

    case 'saveAndRegisterNnWeights': {
      const kind = args[0] as 'seg' | 'vad';
      const bytes = args[1] as Uint8Array;
      const fnName = kind === 'seg' ? 'register_builtin_seg2_weights' : 'register_builtin_vad1_weights';
      const fn = dynWasm[fnName];
      if (typeof fn === 'function') {
        fn(bytes);
        return { result: { ok: true, byteLen: bytes.byteLength } };
      }
      // Fallback to runtime hot-swap API if older WASM build
      if (kind === 'seg') {
        const isV3 = bytes.byteLength >= 8 && bytes[4] === 3 && bytes[5] === 0;
        const meta = JSON.parse(
          set_active_seg_model_bytes(isV3 ? 'builtin-seg3' : 'builtin-seg2', bytes)
        ) as ModelProfileMeta;
        return { result: { ok: true, byteLen: meta.byteLen } };
      }
      const meta = JSON.parse(set_active_vad_model_bytes('builtin-vad1', bytes)) as ModelProfileMeta;
      return { result: { ok: true, byteLen: meta.byteLen } };
    }

    case 'setActiveSegModelBytes':
      return {
        result: JSON.parse(
          set_active_seg_model_bytes(args[0] as string, args[1] as Uint8Array)
        ) as ModelProfileMeta
      };

    case 'setActiveVadModelBytes':
      return {
        result: JSON.parse(
          set_active_vad_model_bytes(args[0] as string, args[1] as Uint8Array)
        ) as ModelProfileMeta
      };

    case 'resetBuiltinModel':
      reset_builtin_model(args[0] as 'seg' | 'vad');
      return { result: undefined };

    case 'inspectTgnnBytes':
      return {
        result: JSON.parse(inspect_tgnn_bytes(args[0] as Uint8Array)) as ModelProfileMeta
      };

    case 'getActiveModelsInfo':
      return { result: JSON.parse(get_active_models_info()) as ActiveModelsInfo };

    case 'finetuneCreateSession':
      return { result: finetune_create_session(args[0] as 'seg' | 'vad', args[1] as string) };

    case 'finetuneAddSamplePcm':
      return {
        result: JSON.parse(
          finetune_add_sample_pcm(
            args[0] as number,
            args[1] as Float32Array,
            args[2] as number,
            args[3] as Float64Array,
            args[4] as Float64Array,
            args[5] as string
          )
        ) as FinetuneSampleStats
      };

    case 'finetuneAddSampleSession': {
      const fn = dynWasm['finetune_add_sample_session'];
      if (typeof fn !== 'function') {
        throw new Error('finetune_add_sample_session is not exported by current WASM build');
      }
      return {
        result: JSON.parse(
          fn(
            args[0] as number,
            args[1] as number,
            args[2] as Float64Array,
            args[3] as Float64Array,
            args[4] as string
          ) as string
        ) as FinetuneSampleStats
      };
    }

    case 'finetunePrepareSession':
      return {
        result: JSON.parse(finetune_prepare_session(args[0] as number)) as FinetunePrepareSummary
      };

    case 'finetuneStepEpoch':
      return {
        result: JSON.parse(finetune_step_epoch(args[0] as number)) as FinetuneEpochMetrics
      };

    case 'finetuneFinishSession': {
      const packed = finetune_finish_session(args[0] as number, args[1] as string);
      const buf = toOwnedArrayBuffer(packed);
      return { result: buf, transfer: [buf] };
    }

    case 'finetuneDropSession':
      finetune_drop_session(args[0] as number);
      return { result: undefined };

    default: {
      const exhaustive: never = method;
      throw new Error(`Unknown WASM RPC method: ${String(exhaustive)}`);
    }
  }
}
