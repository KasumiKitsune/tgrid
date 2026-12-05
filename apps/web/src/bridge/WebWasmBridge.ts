import {
  initSync,
  engine_info_json,
  parse_praat_to_json,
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
import wasmUrl from '../wasm-pkg/tg_wasm_bg.wasm?url';
import { setModelBridgeHooks } from '../plugins/modelStore';
import type {
  AcousticSnapPeak,
  AcousticSnapResult,
  AcousticSplitParams,
  AcousticSplitResult,
  ActiveModelsInfo,
  AudioAnalysisSummary,
  AudioSummary,
  CollectionFormat,
  CollectionItem,
  ContourBox,
  ContourPath,
  CorpusDirScanResult,
  DroppedPathInfo,
  EngineInfo,
  FinetuneEpochMetrics,
  FinetuneOutputResult,
  FinetunePrepareSummary,
  FinetuneSampleStats,
  FinetuneSessionConfig,
  IpaCandidate,
  IpaConvertResult,
  IpaSymbolInfo,
  LinearSeg,
  ModelProfileMeta,
  NativeFileFilter,
  NativeFileStat,
  NativeOpenedFile,
  ParsedDocument,
  PlatformBridge,
  PraatMatch,
  SliceOptions,
  SpectrogramRgbaResult,
  TextGrid,
  TextGridFormat,
  TierDiagnostics,
  VadParams,
  VadPosteriorTrack,
  VadSegmentResult,
  YunlongStepResult,
  ZipEntryInput
} from './types';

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

function unpackRgba(packed: Uint8Array): SpectrogramRgbaResult {
  if (packed.length < 8) {
    return { width: 0, height: 0, rgba: new Uint8ClampedArray(0) };
  }
  const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const width = dv.getUint32(0, false);
  const height = dv.getUint32(4, false);
  const rgba = new Uint8ClampedArray(packed.buffer, packed.byteOffset + 8, packed.byteLength - 8);
  return { width, height, rgba };
}

/**
 * Unpacks `[u32 meta_json_len LE][meta_json utf-8][tgnn_bytes...]` emitted by
 * `tg-wasm::finetune_finish_session` (unified Little-Endian header matching `src-tauri`).
 */
function unpackFinetuneFinish(packed: Uint8Array): FinetuneOutputResult {
  if (packed.byteLength < 4) {
    throw new Error('Invalid finetune finish payload');
  }
  const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const metaLen = dv.getUint32(0, true);
  const metaEnd = 4 + metaLen;
  if (metaEnd > packed.byteLength) {
    throw new Error('Truncated finetune finish metadata');
  }
  const metaJson = new TextDecoder('utf-8').decode(packed.subarray(4, metaEnd));
  const meta = JSON.parse(metaJson) as Omit<FinetuneOutputResult, 'tgnnBytes'>;
  const tgnnBytes = packed.slice(metaEnd);
  return {
    ...meta,
    tgnnBytes
  };
}

const warnedDesktopOnlyMethods = new Set<string>();

function looksLikeBomlessUtf16(bytes: Uint8Array): boolean {
  const checkWindow = (limit: number): boolean => {
    const len = Math.min(bytes.length, limit);
    const totalPairs = Math.floor(len / 2);
    if (totalPairs < 2) return false;
    let beAscii = 0;
    let leAscii = 0;
    for (let i = 0; i + 1 < len; i += 2) {
      const b0 = bytes[i];
      const b1 = bytes[i + 1];
      if (b0 === 0 && b1 !== 0 && b1 < 0x80) {
        beAscii++;
      } else if (b1 === 0 && b0 !== 0 && b0 < 0x80) {
        leAscii++;
      }
    }
    const dom = Math.max(beAscii, leAscii);
    const opp = Math.min(beAscii, leAscii);
    return (
      dom >= 2 &&
      dom * 10 >= totalPairs * 3 &&
      (opp === 0 || (opp * 20 <= totalPairs && opp * 6 <= dom))
    );
  };
  return checkWindow(256) || checkWindow(1024);
}

/**
 * Web-side legacy GB18030/GBK TextGrid normalizer using the browser's native
 * `TextDecoder` (keeping WASM binary overhead at 0 KB).
 *
 * Skips binary Praat files (`ooBinaryFile`), BOM-prefixed UTF-8/UTF-16 files,
 * BOM-less UTF-16 files, valid UTF-8 files, and non-CJK 8-bit encodings
 * (e.g. Western European Windows-1252, which pass through to Rust's Win-1252 fallback).
 */
function normalizeLegacyTextGridBytes(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 12) return bytes;

  // Skip binary Praat files ("ooBinaryFile")
  if (
    bytes[0] === 0x6f &&
    bytes[1] === 0x6f &&
    bytes[2] === 0x42 &&
    bytes[3] === 0x69 &&
    bytes[4] === 0x6e &&
    bytes[5] === 0x61 &&
    bytes[6] === 0x72 &&
    bytes[7] === 0x79 &&
    bytes[8] === 0x46 &&
    bytes[9] === 0x69 &&
    bytes[10] === 0x6c &&
    bytes[11] === 0x65
  ) {
    return bytes;
  }

  // Skip UTF-16BE / UTF-16LE / UTF-8 BOMs
  if (
    (bytes[0] === 0xfe && bytes[1] === 0xff) ||
    (bytes[0] === 0xff && bytes[1] === 0xfe) ||
    (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
  ) {
    return bytes;
  }

  // Skip BOM-less UTF-16 (NUL parity in header)
  if (looksLikeBomlessUtf16(bytes)) {
    return bytes;
  }

  // Only inspect ASCII-header Praat text files (ooTextFile / Praat chronological)
  let headerStart = 0;
  const headerScanLimit = Math.min(bytes.length, 256);
  while (
    headerStart < headerScanLimit &&
    (bytes[headerStart] === 0x20 ||
      bytes[headerStart] === 0x09 ||
      bytes[headerStart] === 0x0a ||
      bytes[headerStart] === 0x0d)
  ) {
    headerStart++;
  }
  let line1End = Math.min(bytes.length, headerStart + 256);
  for (let i = headerStart; i < line1End; i++) {
    if (bytes[i] === 0x0a || bytes[i] === 0x0d) {
      line1End = i;
      break;
    }
  }
  let line1 = '';
  for (let i = headerStart; i < line1End; i++) {
    line1 += String.fromCharCode(bytes[i]);
  }
  const isPraatTextHeader =
    line1.includes('ooTextFile') || line1.startsWith('"Praat chronological');
  if (!isPraatTextHeader) {
    return bytes;
  }

  // Fast path: pure ASCII needs no re-encoding
  let hasHighByte = false;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] >= 0x80) {
      hasHighByte = true;
      break;
    }
  }
  if (!hasHighByte) {
    return bytes;
  }

  // Skip valid UTF-8
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return bytes;
  } catch {
    // Non-UTF-8 8-bit legacy text: test GB18030/GBK heuristic below
  }

  // Heuristic check for GB18030/GBK multi-byte pairs vs Western European Win-1252
  let highHighPairs = 0;
  let totalGbSeqs = 0;
  let loneHighBytes = 0;
  for (let i = 0; i < bytes.length; ) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      i++;
      continue;
    }
    if (b0 >= 0x81 && b0 <= 0xfe && i + 1 < bytes.length) {
      const b1 = bytes[i + 1];
      if (b1 >= 0x40 && b1 <= 0xfe && b1 !== 0x7f) {
        totalGbSeqs++;
        if (b0 >= 0xa1 && b1 >= 0xa1) {
          highHighPairs++;
        }
        i += 2;
        continue;
      }
      if (
        b1 >= 0x30 &&
        b1 <= 0x39 &&
        i + 3 < bytes.length &&
        bytes[i + 2] >= 0x81 &&
        bytes[i + 2] <= 0xfe &&
        bytes[i + 3] >= 0x30 &&
        bytes[i + 3] <= 0x39
      ) {
        totalGbSeqs++;
        i += 4;
        continue;
      }
    }
    loneHighBytes++;
    i++;
  }

  if (
    loneHighBytes > 0 ||
    totalGbSeqs === 0 ||
    highHighPairs === 0 ||
    highHighPairs * 2 < totalGbSeqs
  ) {
    return bytes;
  }

  try {
    const decoded = new TextDecoder('gb18030', { fatal: true }).decode(bytes);
    if (!/[\u3400-\u9fff\uf900-\ufaff]/.test(decoded)) {
      return bytes;
    }
    return new TextEncoder().encode(decoded);
  } catch {
    return bytes;
  }
}

function warnDesktopOnly(method: string, detail?: string): void {
  if (!import.meta.env?.DEV || warnedDesktopOnlyMethods.has(method)) return;
  warnedDesktopOnlyMethods.add(method);
  const suffix = detail ? ` ${detail}` : '';
  console.warn(
    `[WebWasmBridge] ${method}() is desktop-only and unsupported in Web/WASM mode.${suffix}`
  );
}

export class WebWasmBridge implements PlatformBridge {
  readonly kind = 'wasm' as const;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private hooksRegistered = false;

  async init(): Promise<void> {
    if (this.initialized) return;
    if (!this.initPromise) {
      this.initPromise = this.doInit().catch((err) => {
        // Clear cached promise on failure so subsequent init() calls can retry cleanly.
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    if (wasmUrl.startsWith('data:')) {
      // Single-file offline HTML mode (works cleanly under file:// with zero CORS issues)
      const bytes = decodeDataUrlToBytes(wasmUrl);
      initSync({ module: bytes });
    } else {
      const fetchWasmBytes = async (): Promise<Uint8Array> => {
        const resp = await fetch(wasmUrl);
        if (!resp.ok) {
          throw new Error(
            `Failed to fetch WASM module: HTTP ${resp.status}${resp.statusText ? ` ${resp.statusText}` : ''}`
          );
        }
        return new Uint8Array(await resp.arrayBuffer());
      };

      const mod =
        typeof WebAssembly.compileStreaming === 'function'
          ? await WebAssembly.compileStreaming(fetch(wasmUrl)).catch(() => fetchWasmBytes())
          : await fetchWasmBytes();
      initSync({ module: mod });
    }
    this.initialized = true;
    if (!this.hooksRegistered) {
      this.hooksRegistered = true;
      setModelBridgeHooks({
        setActiveSegModelBytes: (bytes: Uint8Array, profileId?: string) =>
          this.setActiveSegModelBytes(profileId?.trim() || 'custom-seg', bytes),
        setActiveVadModelBytes: (bytes: Uint8Array, profileId?: string) =>
          this.setActiveVadModelBytes(profileId?.trim() || 'custom-vad', bytes),
        resetBuiltinModel: (kind) => this.resetBuiltinModel(kind),
        inspectTgnnBytes: async (bytes) => {
          const meta = await this.inspectTgnnBytes(bytes);
          return {
            kind: meta.kind,
            modelTag: meta.modelTag,
            sizeBytes: meta.byteLen
          };
        }
      });
    }
  }

  async getEngineInfo(): Promise<EngineInfo> {
    await this.init();
    return JSON.parse(engine_info_json()) as EngineInfo;
  }

  async parsePraatFile(bytes: Uint8Array, filename: string): Promise<ParsedDocument> {
    await this.init();
    const normalized = normalizeLegacyTextGridBytes(bytes);
    return JSON.parse(parse_praat_to_json(normalized, filename)) as ParsedDocument;
  }

  async parseTextGrid(bytes: Uint8Array): Promise<TextGrid> {
    await this.init();
    const normalized = normalizeLegacyTextGridBytes(bytes);
    return JSON.parse(parse_textgrid_to_json(normalized)) as TextGrid;
  }

  async serializeTextGrid(tg: TextGrid, format: TextGridFormat): Promise<Uint8Array> {
    await this.init();
    return serialize_textgrid_from_json(JSON.stringify(tg), format);
  }

  async serializeCollection(items: CollectionItem[], format: CollectionFormat): Promise<Uint8Array> {
    await this.init();
    return serialize_collection_from_json(JSON.stringify(items), format);
  }

  async sliceTextGrid(tg: TextGrid, opts: SliceOptions): Promise<TextGrid> {
    await this.init();
    return JSON.parse(slice_textgrid_json(JSON.stringify(tg), JSON.stringify(opts))) as TextGrid;
  }

  async scanDiagnostics(tg: TextGrid): Promise<TierDiagnostics[]> {
    await this.init();
    return JSON.parse(scan_diagnostics_json(JSON.stringify(tg))) as TierDiagnostics[];
  }

  async buildZipStore(entries: ZipEntryInput[]): Promise<Uint8Array> {
    await this.init();
    const names = entries.map((e) => e.name);
    const lengths = new Uint32Array(entries.length);
    let total = 0;
    for (let i = 0; i < entries.length; i++) {
      lengths[i] = entries[i].data.length;
      total += entries[i].data.length;
    }
    const flat = new Uint8Array(total);
    let off = 0;
    for (const e of entries) {
      flat.set(e.data, off);
      off += e.data.length;
    }
    return build_zip_store_packed(JSON.stringify(names), lengths, flat);
  }

  async decodePraatTrigraphs(input: string): Promise<IpaConvertResult> {
    await this.init();
    return JSON.parse(decode_praat_trigraphs_json(input)) as IpaConvertResult;
  }

  async encodePraatTrigraphs(input: string): Promise<IpaConvertResult> {
    await this.init();
    return JSON.parse(encode_praat_trigraphs_json(input)) as IpaConvertResult;
  }

  async hasPraatTrigraphs(input: string): Promise<boolean> {
    await this.init();
    return has_praat_trigraphs(input);
  }

  async getYunlongCandidates(buffer: string): Promise<IpaCandidate[]> {
    await this.init();
    return JSON.parse(get_yunlong_candidates_json(buffer)) as IpaCandidate[];
  }

  async stepYunlongChar(buffer: string, ch: string): Promise<YunlongStepResult> {
    await this.init();
    return JSON.parse(step_yunlong_char_json(buffer, ch)) as YunlongStepResult;
  }

  async getPraatMatches(firstChar?: string): Promise<PraatMatch[]> {
    await this.init();
    return JSON.parse(get_praat_matches_json(firstChar ?? '')) as PraatMatch[];
  }

  async lookupIpaSymbol(sym: string): Promise<IpaSymbolInfo> {
    await this.init();
    return JSON.parse(lookup_ipa_symbol_json(sym)) as IpaSymbolInfo;
  }

  async summarizeAudio(samples: Float32Array, sampleRate: number): Promise<AudioSummary> {
    await this.init();
    return JSON.parse(summarize_audio_json(samples, Math.round(sampleRate))) as AudioSummary;
  }

  async loadPcmSession(
    samples: Float32Array,
    sampleRate: number,
    offset: number
  ): Promise<AudioAnalysisSummary> {
    await this.init();
    return JSON.parse(
      load_pcm_session_json(samples, Math.round(sampleRate), offset)
    ) as AudioAnalysisSummary;
  }

  async loadWavSession(bytes: Uint8Array, offset: number): Promise<AudioAnalysisSummary> {
    await this.init();
    return JSON.parse(load_wav_session_json(bytes, offset)) as AudioAnalysisSummary;
  }

  /**
   * Desktop-only: reads a WAV file directly from a native filesystem path.
   * Web/WASM returns `null` so callers fall back to `loadPcmSession()` or `loadWavSession()`.
   */
  async loadWavFileSession(_path: string, _offset: number): Promise<AudioAnalysisSummary | null> {
    warnDesktopOnly('loadWavFileSession', 'Use loadPcmSession() or loadWavSession() instead.');
    return null;
  }

  async removeAudioSession(sessionId: number): Promise<void> {
    await this.init();
    remove_audio_session(sessionId);
  }

  async clearAudioSession(): Promise<void> {
    await this.init();
    clear_audio_session();
  }

  async renderSpectrogramRgba(
    sessionId: number,
    segs: LinearSeg[],
    bandOriginX: number,
    bandContentW: number,
    specH: number,
    maxFreq: number,
    scale: number,
    dynRange: number,
    paletteKey: string
  ): Promise<SpectrogramRgbaResult> {
    await this.init();
    const packed = render_spectrogram_rgba_packed(
      sessionId,
      JSON.stringify(segs),
      bandOriginX,
      bandContentW,
      specH,
      maxFreq,
      scale,
      dynRange,
      paletteKey
    );
    return unpackRgba(packed);
  }

  async computeBandContours(
    sessionId: number,
    segs: LinearSeg[],
    bandOriginX: number,
    bandContentW: number,
    maxFreq: number,
    cols: number,
    rows: number,
    dynRange: number,
    smooth: boolean,
    box: ContourBox,
    levels: number,
    paletteKey: string
  ): Promise<ContourPath[]> {
    await this.init();
    return JSON.parse(
      compute_band_contours_json(
        sessionId,
        JSON.stringify(segs),
        bandOriginX,
        bandContentW,
        maxFreq,
        cols,
        rows,
        dynRange,
        smooth,
        JSON.stringify(box),
        levels,
        paletteKey
      )
    ) as ContourPath[];
  }

  async computeWaveformPath(
    sessionId: number,
    segs: LinearSeg[],
    y: number,
    h: number
  ): Promise<string> {
    await this.init();
    return compute_waveform_path(sessionId, JSON.stringify(segs), y, h);
  }

  async findZeroCrossing(sessionId: number, t: number, maxWindowSec: number): Promise<number> {
    await this.init();
    return find_zero_crossing(sessionId, t, maxWindowSec);
  }

  async alignSplitBoundaries(
    samples: Float32Array,
    params: AcousticSplitParams
  ): Promise<AcousticSplitResult> {
    await this.init();
    const normalizedParams: AcousticSplitParams = {
      ...params,
      sampleRate: Math.round(params.sampleRate)
    };
    return JSON.parse(
      align_split_boundaries_json(samples, JSON.stringify(normalizedParams))
    ) as AcousticSplitResult;
  }

  async detectSpeechSegmentsNn(
    samples: Float32Array,
    sampleRate: number,
    params?: VadParams
  ): Promise<VadSegmentResult[]> {
    await this.init();
    return JSON.parse(
      detect_speech_segments_nn_json(samples, Math.round(sampleRate), JSON.stringify(params ?? {}))
    ) as VadSegmentResult[];
  }

  async extractVadPosteriorsChunk(
    sessionId: number,
    startSec: number,
    endSec: number
  ): Promise<VadPosteriorTrack> {
    await this.init();
    const raw = JSON.parse(
      extract_vad_posteriors_chunk_json(sessionId, startSec, endSec)
    ) as {
      hopMs: number;
      originSec: number;
      numFrames: number;
      pVad: number[];
      pObstruent: number[];
      pStopCl: number[];
    };
    return {
      hopMs: raw.hopMs,
      originSec: raw.originSec,
      numFrames: raw.numFrames,
      pVad: Uint8Array.from(raw.pVad),
      pObstruent: Uint8Array.from(raw.pObstruent),
      pStopCl: Uint8Array.from(raw.pStopCl)
    };
  }

  async extractVadPosteriorsPcm(
    samples: Float32Array,
    sampleRate: number,
    originSec = 0
  ): Promise<VadPosteriorTrack> {
    await this.init();
    const raw = JSON.parse(
      extract_vad_posteriors_pcm_json(samples, Math.round(sampleRate), originSec)
    ) as {
      hopMs: number;
      originSec: number;
      numFrames: number;
      pVad: number[];
      pObstruent: number[];
      pStopCl: number[];
    };
    return {
      hopMs: raw.hopMs,
      originSec: raw.originSec,
      numFrames: raw.numFrames,
      pVad: Uint8Array.from(raw.pVad),
      pObstruent: Uint8Array.from(raw.pObstruent),
      pStopCl: Uint8Array.from(raw.pStopCl)
    };
  }

  async extractAcousticSnapPeaks(
    samples: Float32Array,
    sampleRate: number,
    samplesOriginSec: number,
    xmin: number,
    xmax: number
  ): Promise<AcousticSnapPeak[]> {
    await this.init();
    return JSON.parse(
      extract_acoustic_snap_peaks_json(
        samples,
        Math.round(sampleRate),
        samplesOriginSec,
        xmin,
        xmax
      )
    ) as AcousticSnapPeak[];
  }

  async snapAcousticBoundary(
    samples: Float32Array,
    sampleRate: number,
    samplesOriginSec: number,
    targetTimeSec: number,
    windowSec = 0.045
  ): Promise<AcousticSnapResult> {
    await this.init();
    return JSON.parse(
      snap_acoustic_boundary_json(
        samples,
        Math.round(sampleRate),
        samplesOriginSec,
        targetTimeSec,
        windowSec
      )
    ) as AcousticSnapResult;
  }

  async setActiveSegModelBytes(profileId: string, bytes: Uint8Array): Promise<ModelProfileMeta> {
    await this.init();
    return JSON.parse(set_active_seg_model_bytes(profileId, bytes)) as ModelProfileMeta;
  }

  async setActiveVadModelBytes(profileId: string, bytes: Uint8Array): Promise<ModelProfileMeta> {
    await this.init();
    return JSON.parse(set_active_vad_model_bytes(profileId, bytes)) as ModelProfileMeta;
  }

  async resetBuiltinModel(kind: 'seg' | 'vad'): Promise<void> {
    await this.init();
    reset_builtin_model(kind);
  }

  async inspectTgnnBytes(bytes: Uint8Array): Promise<ModelProfileMeta> {
    await this.init();
    return JSON.parse(inspect_tgnn_bytes(bytes)) as ModelProfileMeta;
  }

  async getActiveModelsInfo(): Promise<ActiveModelsInfo> {
    await this.init();
    return JSON.parse(get_active_models_info()) as ActiveModelsInfo;
  }

  async finetuneCreateSession(
    kind: 'seg' | 'vad',
    config: FinetuneSessionConfig
  ): Promise<number> {
    await this.init();
    return finetune_create_session(kind, JSON.stringify(config));
  }

  async finetuneAddSamplePcm(
    sessionId: number,
    pcm: Float32Array,
    sampleRate: number,
    phoneBoundsSec: number[],
    sylBoundsSec: number[],
    speechSpansSec: Array<[number, number]>
  ): Promise<FinetuneSampleStats> {
    await this.init();
    return JSON.parse(
      finetune_add_sample_pcm(
        sessionId,
        pcm,
        Math.round(sampleRate),
        Float64Array.from(phoneBoundsSec),
        Float64Array.from(sylBoundsSec),
        JSON.stringify(speechSpansSec)
      )
    ) as FinetuneSampleStats;
  }

  /**
   * Desktop-only: adds a finetuning sample directly from a native WAV path.
   * Web/WASM returns `null` so callers fall back to `finetuneAddSamplePcm()`.
   */
  async finetuneAddSampleWavFile(
    _sessionId: number,
    _wavPath: string,
    _phoneBoundsSec: number[],
    _sylBoundsSec: number[],
    _speechSpansSec: Array<[number, number]>
  ): Promise<FinetuneSampleStats | null> {
    warnDesktopOnly('finetuneAddSampleWavFile', 'Use finetuneAddSamplePcm() instead.');
    return null;
  }

  async finetunePrepareSession(sessionId: number): Promise<FinetunePrepareSummary> {
    await this.init();
    return JSON.parse(finetune_prepare_session(sessionId)) as FinetunePrepareSummary;
  }

  async finetuneStepEpoch(sessionId: number): Promise<FinetuneEpochMetrics> {
    await this.init();
    return JSON.parse(finetune_step_epoch(sessionId)) as FinetuneEpochMetrics;
  }

  async finetuneFinishSession(
    sessionId: number,
    modelTag: string
  ): Promise<FinetuneOutputResult> {
    await this.init();
    const packed = finetune_finish_session(sessionId, modelTag);
    return unpackFinetuneFinish(packed);
  }

  async finetuneDropSession(sessionId: number): Promise<void> {
    await this.init();
    finetune_drop_session(sessionId);
  }

  /**
   * Desktop-only: opens a native OS file picker.
   * Web/WASM returns `null` so callers fall back to browser `<input type="file">`.
   */
  async openNativeFileDialog(
    _filters: NativeFileFilter[],
    _options?: { title?: string; multiple?: boolean }
  ): Promise<NativeOpenedFile[] | null> {
    warnDesktopOnly('openNativeFileDialog');
    return null;
  }

  /**
   * Desktop-only: opens a native OS save-file dialog and writes bytes to disk.
   * Web/WASM returns `null` so callers fall back to browser Blob download.
   */
  async saveNativeFileDialog(
    _defaultName: string,
    _filters: NativeFileFilter[],
    _bytes: Uint8Array,
    _options?: { title?: string }
  ): Promise<string | null> {
    warnDesktopOnly('saveNativeFileDialog');
    return null;
  }

  /**
   * Desktop-only: reads a file from an absolute native filesystem path.
   * Web/WASM returns `null` (no direct OS filesystem access).
   */
  async readNativeFile(_path: string): Promise<NativeOpenedFile | null> {
    warnDesktopOnly('readNativeFile');
    return null;
  }

  /**
   * Desktop-only: reads file bytes if the native path exists.
   * Web/WASM returns `null` (no direct OS filesystem access).
   */
  async readNativeFileIfExists(_path: string): Promise<Uint8Array | null> {
    warnDesktopOnly('readNativeFileIfExists');
    return null;
  }

  /**
   * Desktop-only: stats a file on the native filesystem.
   * Web/WASM returns `null` (no direct OS filesystem access).
   */
  async statNativeFile(_path: string): Promise<NativeFileStat | null> {
    warnDesktopOnly('statNativeFile');
    return null;
  }

  /**
   * Desktop-only: inspects dropped OS filesystem paths (files vs directories).
   * Web/WASM returns `null` (browser drop events use `File` / `FileSystemEntry`).
   */
  async inspectDroppedPaths(_paths: string[]): Promise<DroppedPathInfo[] | null> {
    warnDesktopOnly('inspectDroppedPaths');
    return null;
  }

  /**
   * Desktop-only: writes bytes to a native filesystem path.
   * Web/WASM returns `false` (no direct OS filesystem access).
   */
  async writeNativeFile(_path: string, _bytes: Uint8Array): Promise<boolean> {
    warnDesktopOnly('writeNativeFile');
    return false;
  }

  /**
   * Desktop-only: atomically writes bytes to a native filesystem path.
   * Web/WASM returns `false` (no direct OS filesystem access).
   */
  async writeNativeFileAtomic(_path: string, _bytes: Uint8Array): Promise<boolean> {
    warnDesktopOnly('writeNativeFileAtomic');
    return false;
  }

  /**
   * Desktop-only: opens a native OS directory picker.
   * Web/WASM returns `null` (browser directory access uses File System Access API / webkitdirectory).
   */
  async openNativeDirectoryDialog(_options?: {
    title?: string;
    defaultPath?: string;
  }): Promise<string | null> {
    warnDesktopOnly('openNativeDirectoryDialog');
    return null;
  }

  /**
   * Desktop-only: scans a native corpus directory on disk.
   * Web/WASM returns `null` (use Web workspace adapter instead).
   */
  async scanCorpusDir(_dir: string): Promise<CorpusDirScanResult | null> {
    warnDesktopOnly('scanCorpusDir');
    return null;
  }

  /**
   * Desktop-only: searches the native filesystem for companion audio next to a TextGrid path.
   * Web/WASM returns `null` (no direct OS filesystem access).
   */
  async findCompanionAudio(_tgPath: string): Promise<string | null> {
    warnDesktopOnly('findCompanionAudio');
    return null;
  }

  /**
   * Desktop-only: reveals a native path in the OS file manager (Explorer/Finder).
   * Web/WASM returns `false`.
   */
  async revealInExplorer(_path: string): Promise<boolean> {
    warnDesktopOnly('revealInExplorer');
    return false;
  }

  async syncManagedPluginDir(): Promise<string | null> {
    return null;
  }

  async readManagedPluginDir(): Promise<null> {
    return null;
  }

  async removeManagedPluginDir(): Promise<void> {
    // No-op on Web/WASM
  }

  async revealManagedPluginDir(): Promise<boolean> {
    warnDesktopOnly('revealManagedPluginDir');
    return false;
  }

  async openExternalUrl(url: string): Promise<void> {
    if (typeof url !== 'string' || !url.trim()) {
      throw new Error('openExternalUrl: URL 不能为空');
    }
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      throw new Error(`openExternalUrl: 无效的 URL：${url}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(
        `openExternalUrl: 仅允许打开 http:// 或 https:// 链接（拒绝协议 ${parsed.protocol}）`
      );
    }
    window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
  }

  /**
   * Desktop-only: reads a CLI file path argument passed at app launch.
   * Web/WASM returns `null`.
   */
  async getLaunchFileArg(): Promise<string | null> {
    warnDesktopOnly('getLaunchFileArg');
    return null;
  }

  async readClipboardText(): Promise<string> {
    return navigator.clipboard.readText();
  }

  async writeClipboardText(text: string): Promise<void> {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {
        // Fall through to execCommand fallback
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } finally {
      document.body.removeChild(ta);
    }
  }

  async revealMainWindow(): Promise<void> {
    // Web mode renders directly in the browser tab; no desktop splash reveal needed.
  }
}
