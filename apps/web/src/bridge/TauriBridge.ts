import { invoke } from '@tauri-apps/api/core';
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

const LAST_DIR_KEY = 'tgrid_last_dir_v1';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const IS_LITTLE_ENDIAN = (() => {
  const buf = new ArrayBuffer(2);
  new DataView(buf).setInt16(0, 256, true);
  return new Int16Array(buf)[0] === 256;
})();

function hasTauriInternals(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function getBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function getDirName(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'));
  return idx > 0 ? filePath.slice(0, idx) : '';
}

function joinDirAndFile(dir: string, filename: string): string {
  if (!dir) return filename;
  const sep = dir.includes('\\') ? '\\' : '/';
  return dir.endsWith('\\') || dir.endsWith('/') ? `${dir}${filename}` : `${dir}${sep}${filename}`;
}

function loadLastDir(): string {
  try {
    return localStorage.getItem(LAST_DIR_KEY) || '';
  } catch {
    return '';
  }
}

function rememberDirFromPath(filePath: string): void {
  const dir = getDirName(filePath);
  if (!dir) return;
  try {
    localStorage.setItem(LAST_DIR_KEY, dir);
  } catch {
    // ignore storage errors
  }
}

function toTightUint8Array(bytes: Uint8Array): Uint8Array {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes;
  }
  return bytes.slice();
}

function float32ToLittleEndianBytes(samples: Float32Array): Uint8Array {
  if (IS_LITTLE_ENDIAN) {
    return new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  }
  const buf = new ArrayBuffer(samples.length * 4);
  const dv = new DataView(buf);
  for (let i = 0; i < samples.length; i++) {
    dv.setFloat32(i * 4, samples[i], true);
  }
  return new Uint8Array(buf);
}

function packBinaryFrame(meta: unknown, payload: Uint8Array): Uint8Array {
  const metaBytes = textEncoder.encode(JSON.stringify(meta));
  const frame = new Uint8Array(4 + metaBytes.byteLength + payload.byteLength);
  new DataView(frame.buffer).setUint32(0, metaBytes.byteLength, true);
  frame.set(metaBytes, 4);
  frame.set(payload, 4 + metaBytes.byteLength);
  return frame;
}

function packMultiBinaryFrame(meta: unknown, chunks: Uint8Array[]): Uint8Array {
  const metaBytes = textEncoder.encode(JSON.stringify(meta));
  let totalPayload = 0;
  for (const chunk of chunks) {
    totalPayload += chunk.byteLength;
  }
  const frame = new Uint8Array(4 + metaBytes.byteLength + totalPayload);
  new DataView(frame.buffer).setUint32(0, metaBytes.byteLength, true);
  frame.set(metaBytes, 4);
  let offset = 4 + metaBytes.byteLength;
  for (const chunk of chunks) {
    frame.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return frame;
}

function unpackBinaryFrame<M>(buf: ArrayBuffer): { meta: M; payload: Uint8Array } {
  if (buf.byteLength < 4) {
    throw new Error('Truncated binary IPC response frame');
  }
  const dv = new DataView(buf);
  const metaLen = dv.getUint32(0, true);
  const payloadStart = 4 + metaLen;
  if (payloadStart > buf.byteLength) {
    throw new Error('Invalid binary IPC response metadata length');
  }
  const metaJson = textDecoder.decode(new Uint8Array(buf, 4, metaLen));
  const meta = JSON.parse(metaJson) as M;
  const payload = new Uint8Array(buf.slice(payloadStart));
  return { meta, payload };
}

function unpackRgba(buf: ArrayBuffer): SpectrogramRgbaResult {
  if (buf.byteLength < 8) {
    return { width: 0, height: 0, rgba: new Uint8ClampedArray(0) };
  }
  const dv = new DataView(buf);
  const width = dv.getUint32(0, false);
  const height = dv.getUint32(4, false);
  const rgba = new Uint8ClampedArray(buf, 8, buf.byteLength - 8);
  return { width, height, rgba };
}

function unpackVadPosteriorTrack(buf: ArrayBuffer): VadPosteriorTrack {
  if (buf.byteLength < 28) {
    return {
      hopMs: 10,
      originSec: 0,
      numFrames: 0,
      pVad: new Uint8Array(0),
      pObstruent: new Uint8Array(0),
      pStopCl: new Uint8Array(0)
    };
  }
  const dv = new DataView(buf);
  const hopMs = dv.getUint32(0, true);
  const originSec = dv.getFloat64(4, true);
  const numFrames = dv.getUint32(12, true);
  const vadLen = dv.getUint32(16, true);
  const obsLen = dv.getUint32(20, true);
  const stopLen = dv.getUint32(24, true);
  const o1 = 28;
  const o2 = o1 + vadLen;
  const o3 = o2 + obsLen;
  const o4 = o3 + stopLen;
  if (o4 > buf.byteLength) {
    throw new Error('Truncated VAD posterior binary payload');
  }
  return {
    hopMs,
    originSec,
    numFrames,
    pVad: new Uint8Array(buf.slice(o1, o2)),
    pObstruent: new Uint8Array(buf.slice(o2, o3)),
    pStopCl: new Uint8Array(buf.slice(o3, o4))
  };
}

export class TauriBridge implements PlatformBridge {
  readonly kind = 'tauri' as const;
  private hooksRegistered = false;
  private initPromise: Promise<void> | null = null;

  private registerModelHooks(): void {
    if (!this.hooksRegistered && hasTauriInternals()) {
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

  private ensureInit(): Promise<void> {
    if (this.hooksRegistered) {
      return Promise.resolve();
    }
    if (!this.initPromise) {
      this.initPromise = Promise.resolve()
        .then(() => {
          this.registerModelHooks();
        })
        .catch((err) => {
          this.initPromise = null;
          throw err;
        });
    }
    return this.initPromise;
  }

  async init(): Promise<void> {
    await this.ensureInit();
  }

  async revealMainWindow(): Promise<void> {
    if (!hasTauriInternals()) return;
    await this.ensureInit();
    await invoke('reveal_main_window');
  }

  async getEngineInfo(): Promise<EngineInfo> {
    await this.ensureInit();
    return invoke<EngineInfo>('engine_info');
  }

  async parsePraatFile(bytes: Uint8Array, filename: string): Promise<ParsedDocument> {
    await this.ensureInit();
    return invoke<ParsedDocument>('parse_praat_bytes', packBinaryFrame({ filename }, bytes));
  }

  async parseTextGrid(bytes: Uint8Array): Promise<TextGrid> {
    await this.ensureInit();
    return invoke<TextGrid>('parse_textgrid_bytes', toTightUint8Array(bytes));
  }

  async serializeTextGrid(tg: TextGrid, format: TextGridFormat): Promise<Uint8Array> {
    const out = await invoke<ArrayBuffer>('serialize_textgrid', { tg, format });
    return new Uint8Array(out);
  }

  async serializeCollection(items: CollectionItem[], format: CollectionFormat): Promise<Uint8Array> {
    const out = await invoke<ArrayBuffer>('serialize_collection', { items, format });
    return new Uint8Array(out);
  }

  async sliceTextGrid(tg: TextGrid, opts: SliceOptions): Promise<TextGrid> {
    return invoke<TextGrid>('slice_textgrid', { tg, opts });
  }

  async scanDiagnostics(tg: TextGrid): Promise<TierDiagnostics[]> {
    return invoke<TierDiagnostics[]>('scan_diagnostics', { tg });
  }

  async buildZipStore(entries: ZipEntryInput[]): Promise<Uint8Array> {
    const meta = {
      entries: entries.map((e) => ({ name: e.name, len: e.data.byteLength }))
    };
    const frame = packMultiBinaryFrame(
      meta,
      entries.map((e) => e.data)
    );
    const out = await invoke<ArrayBuffer>('build_zip_store', frame);
    return new Uint8Array(out);
  }

  async decodePraatTrigraphs(input: string): Promise<IpaConvertResult> {
    return invoke<IpaConvertResult>('decode_praat_trigraphs', { input });
  }

  async encodePraatTrigraphs(input: string): Promise<IpaConvertResult> {
    return invoke<IpaConvertResult>('encode_praat_trigraphs', { input });
  }

  async hasPraatTrigraphs(input: string): Promise<boolean> {
    return invoke<boolean>('has_praat_trigraphs', { input });
  }

  async getYunlongCandidates(buffer: string): Promise<IpaCandidate[]> {
    return invoke<IpaCandidate[]>('get_yunlong_candidates', { buffer });
  }

  async stepYunlongChar(buffer: string, ch: string): Promise<YunlongStepResult> {
    return invoke<YunlongStepResult>('step_yunlong_char', { buffer, ch });
  }

  async getPraatMatches(firstChar?: string): Promise<PraatMatch[]> {
    return invoke<PraatMatch[]>('get_praat_matches', { firstChar: firstChar ?? null });
  }

  async lookupIpaSymbol(sym: string): Promise<IpaSymbolInfo> {
    return invoke<IpaSymbolInfo>('lookup_ipa_symbol', { sym });
  }

  async summarizeAudio(samples: Float32Array, sampleRate: number): Promise<AudioSummary> {
    await this.ensureInit();
    return invoke<AudioSummary>(
      'summarize_audio',
      packBinaryFrame({ sampleRate }, float32ToLittleEndianBytes(samples))
    );
  }

  async loadPcmSession(
    samples: Float32Array,
    sampleRate: number,
    offset: number
  ): Promise<AudioAnalysisSummary> {
    await this.ensureInit();
    return invoke<AudioAnalysisSummary>(
      'load_pcm_session',
      packBinaryFrame({ sampleRate, offset }, float32ToLittleEndianBytes(samples))
    );
  }

  async loadWavSession(bytes: Uint8Array, offset: number): Promise<AudioAnalysisSummary> {
    await this.ensureInit();
    return invoke<AudioAnalysisSummary>('load_wav_session', packBinaryFrame({ offset }, bytes));
  }

  async loadWavFileSession(path: string, offset: number): Promise<AudioAnalysisSummary | null> {
    if (!hasTauriInternals()) return null;
    await this.ensureInit();
    return invoke<AudioAnalysisSummary>('load_wav_file_session', { path, offset });
  }

  async removeAudioSession(sessionId: number): Promise<void> {
    await invoke('remove_audio_session', { sessionId });
  }

  async clearAudioSession(): Promise<void> {
    await invoke('clear_audio_session');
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
    const raw = await invoke<ArrayBuffer>('render_spectrogram_rgba_packed', {
      sessionId,
      segs,
      bandOriginX,
      bandContentW,
      specH,
      maxFreq,
      scale,
      dynRange,
      paletteKey
    });
    return unpackRgba(raw);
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
    return invoke<ContourPath[]>('compute_band_contours', {
      sessionId,
      segs,
      bandOriginX,
      bandContentW,
      maxFreq,
      cols,
      rows,
      dynRange,
      smooth,
      boxRect: box,
      levels,
      paletteKey
    });
  }

  async computeWaveformPath(
    sessionId: number,
    segs: LinearSeg[],
    y: number,
    h: number
  ): Promise<string> {
    return invoke<string>('compute_waveform_path', { sessionId, segs, y, h });
  }

  async findZeroCrossing(sessionId: number, t: number, maxWindowSec: number): Promise<number> {
    return invoke<number>('find_zero_crossing', { sessionId, t, maxWindowSec });
  }

  async alignSplitBoundaries(
    samples: Float32Array,
    params: AcousticSplitParams
  ): Promise<AcousticSplitResult> {
    await this.ensureInit();
    return invoke<AcousticSplitResult>(
      'align_split_boundaries',
      packBinaryFrame({ params }, float32ToLittleEndianBytes(samples))
    );
  }

  async detectSpeechSegmentsNn(
    samples: Float32Array,
    sampleRate: number,
    params?: VadParams
  ): Promise<VadSegmentResult[]> {
    await this.ensureInit();
    return invoke<VadSegmentResult[]>(
      'detect_speech_segments_nn',
      packBinaryFrame({ sampleRate, params: params ?? null }, float32ToLittleEndianBytes(samples))
    );
  }

  async extractVadPosteriorsChunk(
    sessionId: number,
    startSec: number,
    endSec: number
  ): Promise<VadPosteriorTrack> {
    await this.ensureInit();
    const raw = await invoke<ArrayBuffer>('extract_vad_posteriors_chunk', {
      sessionId,
      startSec,
      endSec
    });
    return unpackVadPosteriorTrack(raw);
  }

  async extractVadPosteriorsPcm(
    samples: Float32Array,
    sampleRate: number,
    originSec = 0
  ): Promise<VadPosteriorTrack> {
    await this.ensureInit();
    const raw = await invoke<ArrayBuffer>(
      'extract_vad_posteriors_pcm',
      packBinaryFrame({ sampleRate, originSec }, float32ToLittleEndianBytes(samples))
    );
    return unpackVadPosteriorTrack(raw);
  }

  async extractAcousticSnapPeaks(
    samples: Float32Array,
    sampleRate: number,
    samplesOriginSec: number,
    xmin: number,
    xmax: number
  ): Promise<AcousticSnapPeak[]> {
    await this.ensureInit();
    return invoke<AcousticSnapPeak[]>(
      'extract_acoustic_snap_peaks',
      packBinaryFrame(
        { sampleRate, samplesOriginSec, xmin, xmax },
        float32ToLittleEndianBytes(samples)
      )
    );
  }

  async snapAcousticBoundary(
    samples: Float32Array,
    sampleRate: number,
    samplesOriginSec: number,
    targetTimeSec: number,
    windowSec = 0.045
  ): Promise<AcousticSnapResult> {
    await this.ensureInit();
    return invoke<AcousticSnapResult>(
      'snap_acoustic_boundary',
      packBinaryFrame(
        { sampleRate, samplesOriginSec, targetTimeSec, windowSec },
        float32ToLittleEndianBytes(samples)
      )
    );
  }

  async setActiveSegModelBytes(profileId: string, bytes: Uint8Array): Promise<ModelProfileMeta> {
    await this.ensureInit();
    return invoke<ModelProfileMeta>(
      'set_active_seg_model_bytes',
      packBinaryFrame({ profileId }, bytes)
    );
  }

  async setActiveVadModelBytes(profileId: string, bytes: Uint8Array): Promise<ModelProfileMeta> {
    await this.ensureInit();
    return invoke<ModelProfileMeta>(
      'set_active_vad_model_bytes',
      packBinaryFrame({ profileId }, bytes)
    );
  }

  async resetBuiltinModel(kind: 'seg' | 'vad'): Promise<void> {
    await this.ensureInit();
    await invoke('reset_builtin_model', { kind });
  }

  async inspectTgnnBytes(bytes: Uint8Array): Promise<ModelProfileMeta> {
    await this.ensureInit();
    return invoke<ModelProfileMeta>('inspect_tgnn_bytes', toTightUint8Array(bytes));
  }

  async getActiveModelsInfo(): Promise<ActiveModelsInfo> {
    await this.ensureInit();
    return invoke<ActiveModelsInfo>('get_active_models_info');
  }

  async finetuneCreateSession(
    kind: 'seg' | 'vad',
    config: FinetuneSessionConfig
  ): Promise<number> {
    await this.ensureInit();
    return invoke<number>('finetune_create_session', {
      kind,
      configJson: JSON.stringify(config)
    });
  }

  async finetuneAddSamplePcm(
    sessionId: number,
    pcm: Float32Array,
    sampleRate: number,
    phoneBoundsSec: number[],
    sylBoundsSec: number[],
    speechSpansSec: Array<[number, number]>
  ): Promise<FinetuneSampleStats> {
    await this.ensureInit();
    return invoke<FinetuneSampleStats>(
      'finetune_add_sample_pcm',
      packBinaryFrame(
        {
          sessionId,
          sampleRate,
          phoneBoundsSec,
          sylBoundsSec,
          speechSpansJson: JSON.stringify(speechSpansSec)
        },
        float32ToLittleEndianBytes(pcm)
      )
    );
  }

  async finetuneAddSampleWavFile(
    sessionId: number,
    wavPath: string,
    phoneBoundsSec: number[],
    sylBoundsSec: number[],
    speechSpansSec: Array<[number, number]>
  ): Promise<FinetuneSampleStats | null> {
    if (!hasTauriInternals()) return null;
    await this.ensureInit();
    return invoke<FinetuneSampleStats>('finetune_add_sample_wav_file', {
      sessionId,
      wavPath,
      phoneBoundsSec,
      sylBoundsSec,
      speechSpansJson: JSON.stringify(speechSpansSec)
    });
  }

  async finetunePrepareSession(sessionId: number): Promise<FinetunePrepareSummary> {
    return invoke<FinetunePrepareSummary>('finetune_prepare_session', { sessionId });
  }

  async finetuneStepEpoch(sessionId: number): Promise<FinetuneEpochMetrics> {
    return invoke<FinetuneEpochMetrics>('finetune_step_epoch', { sessionId });
  }

  async finetuneFinishSession(
    sessionId: number,
    modelTag: string
  ): Promise<FinetuneOutputResult> {
    const raw = await invoke<ArrayBuffer>('finetune_finish_session', { sessionId, modelTag });
    const { meta, payload } = unpackBinaryFrame<Omit<FinetuneOutputResult, 'tgnnBytes'>>(raw);
    return {
      beforeScore: meta.beforeScore,
      afterScore: meta.afterScore,
      speechSec: meta.speechSec,
      boundaryCount: meta.boundaryCount,
      fileCount: meta.fileCount,
      improved: meta.improved,
      tgnnBytes: payload
    };
  }

  async finetuneDropSession(sessionId: number): Promise<void> {
    await invoke('finetune_drop_session', { sessionId });
  }

  async openNativeFileDialog(
    filters: NativeFileFilter[],
    options?: { title?: string; multiple?: boolean }
  ): Promise<NativeOpenedFile[] | null> {
    if (!hasTauriInternals()) return null;
    await this.ensureInit();
    const lastDir = loadLastDir();
    const paths = await invoke<string[] | null>('pick_open_files', {
      title: options?.title ?? null,
      filters,
      multiple: options?.multiple ?? false,
      defaultPath: lastDir || null
    });
    if (!paths || paths.length === 0) return null;
    rememberDirFromPath(paths[0]);
    const results: NativeOpenedFile[] = [];
    for (const p of paths) {
      const buf = await invoke<ArrayBuffer>('read_local_file', { path: p });
      results.push({ path: p, name: getBaseName(p), bytes: new Uint8Array(buf) });
    }
    return results;
  }

  async saveNativeFileDialog(
    defaultName: string,
    filters: NativeFileFilter[],
    bytes: Uint8Array,
    options?: { title?: string }
  ): Promise<string | null> {
    if (!hasTauriInternals()) return null;
    await this.ensureInit();
    const lastDir = loadLastDir();
    const selectedPath = await invoke<string | null>('pick_save_file', {
      title: options?.title ?? null,
      filters,
      defaultPath: joinDirAndFile(lastDir, defaultName)
    });
    if (!selectedPath) return null;
    rememberDirFromPath(selectedPath);
    await invoke('write_local_file', packBinaryFrame({ path: selectedPath }, bytes));
    return selectedPath;
  }

  async readNativeFile(path: string): Promise<NativeOpenedFile | null> {
    if (!hasTauriInternals()) return null;
    const buf = await invoke<ArrayBuffer>('read_local_file', { path });
    rememberDirFromPath(path);
    return { path, name: getBaseName(path), bytes: new Uint8Array(buf) };
  }

  async readNativeFileIfExists(path: string): Promise<Uint8Array | null> {
    if (!hasTauriInternals()) return null;
    const buf = await invoke<ArrayBuffer>('read_local_file_if_exists', { path });
    if (buf.byteLength === 0) return null;
    const tag = new Uint8Array(buf, 0, 1)[0];
    if (tag === 0) return null;
    return new Uint8Array(buf.slice(1));
  }

  async statNativeFile(path: string): Promise<NativeFileStat | null> {
    if (!hasTauriInternals()) return null;
    return invoke<NativeFileStat>('stat_local_file', { path });
  }

  async inspectDroppedPaths(paths: string[]): Promise<DroppedPathInfo[] | null> {
    if (!hasTauriInternals()) return null;
    return invoke<DroppedPathInfo[]>('inspect_dropped_paths', { paths });
  }

  async writeNativeFile(path: string, bytes: Uint8Array): Promise<boolean> {
    if (!hasTauriInternals()) return false;
    await invoke('write_local_file', packBinaryFrame({ path }, bytes));
    rememberDirFromPath(path);
    return true;
  }

  async writeNativeFileAtomic(path: string, bytes: Uint8Array): Promise<boolean> {
    if (!hasTauriInternals()) return false;
    await invoke('write_local_file_atomic', packBinaryFrame({ path }, bytes));
    return true;
  }

  async openNativeDirectoryDialog(options?: { title?: string }): Promise<string | null> {
    if (!hasTauriInternals()) return null;
    await this.ensureInit();
    const lastDir = loadLastDir();
    const selected = await invoke<string | null>('pick_open_directory', {
      title: options?.title ?? '选择文件夹',
      defaultPath: lastDir || null
    });
    if (!selected) return null;
    try {
      localStorage.setItem(LAST_DIR_KEY, selected);
    } catch {
      // ignore storage errors
    }
    return selected;
  }

  async scanCorpusDir(dir: string): Promise<CorpusDirScanResult | null> {
    if (!hasTauriInternals()) return null;
    return invoke<CorpusDirScanResult>('scan_corpus_dir', { dir });
  }

  async findCompanionAudio(tgPath: string): Promise<string | null> {
    if (!hasTauriInternals()) return null;
    return invoke<string | null>('find_companion_audio', { tgPath });
  }

  async revealInExplorer(path: string): Promise<boolean> {
    if (!hasTauriInternals()) return false;
    await invoke('reveal_in_explorer', { path });
    return true;
  }

  async openExternalUrl(url: string): Promise<void> {
    if (hasTauriInternals()) {
      await invoke('open_external_url', { url });
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  async getLaunchFileArg(): Promise<string | null> {
    if (!hasTauriInternals()) return null;
    return invoke<string | null>('get_launch_file_arg');
  }

  async readClipboardText(): Promise<string> {
    if (hasTauriInternals()) {
      return invoke<string>('read_clipboard_text');
    }
    return navigator.clipboard.readText();
  }

  async writeClipboardText(text: string): Promise<void> {
    if (hasTauriInternals()) {
      await invoke('write_clipboard_text', { text });
      return;
    }
    await navigator.clipboard.writeText(text);
  }
}
