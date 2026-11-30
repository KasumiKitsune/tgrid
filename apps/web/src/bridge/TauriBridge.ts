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

function unpackRgba(raw: number[]): SpectrogramRgbaResult {
  const bytes = new Uint8Array(raw);
  if (bytes.length < 8) {
    return { width: 0, height: 0, rgba: new Uint8ClampedArray(0) };
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = dv.getUint32(0, false);
  const height = dv.getUint32(4, false);
  const rgba = new Uint8ClampedArray(bytes.buffer, bytes.byteOffset + 8, bytes.byteLength - 8);
  return { width, height, rgba };
}

export class TauriBridge implements PlatformBridge {
  readonly kind = 'tauri' as const;
  private hooksRegistered = false;

  async init(): Promise<void> {
    // Tauri native commands are immediately available via IPC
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

  async getEngineInfo(): Promise<EngineInfo> {
    return invoke<EngineInfo>('engine_info');
  }

  async parsePraatFile(bytes: Uint8Array, filename: string): Promise<ParsedDocument> {
    return invoke<ParsedDocument>('parse_praat_bytes', {
      bytes: Array.from(bytes),
      filename
    });
  }

  async parseTextGrid(bytes: Uint8Array): Promise<TextGrid> {
    return invoke<TextGrid>('parse_textgrid_bytes', { bytes: Array.from(bytes) });
  }

  async serializeTextGrid(tg: TextGrid, format: TextGridFormat): Promise<Uint8Array> {
    const out = await invoke<number[]>('serialize_textgrid', { tg, format });
    return new Uint8Array(out);
  }

  async serializeCollection(items: CollectionItem[], format: CollectionFormat): Promise<Uint8Array> {
    const out = await invoke<number[]>('serialize_collection', { items, format });
    return new Uint8Array(out);
  }

  async sliceTextGrid(tg: TextGrid, opts: SliceOptions): Promise<TextGrid> {
    return invoke<TextGrid>('slice_textgrid', { tg, opts });
  }

  async scanDiagnostics(tg: TextGrid): Promise<TierDiagnostics[]> {
    return invoke<TierDiagnostics[]>('scan_diagnostics', { tg });
  }

  async buildZipStore(entries: ZipEntryInput[]): Promise<Uint8Array> {
    const payload = entries.map((e) => ({ name: e.name, data: Array.from(e.data) }));
    const out = await invoke<number[]>('build_zip_store', { entries: payload });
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
    return invoke<AudioSummary>('summarize_audio', {
      samples: Array.from(samples),
      sampleRate
    });
  }

  async loadPcmSession(
    samples: Float32Array,
    sampleRate: number,
    offset: number
  ): Promise<AudioAnalysisSummary> {
    return invoke<AudioAnalysisSummary>('load_pcm_session', {
      samples: Array.from(samples),
      sampleRate,
      offset
    });
  }

  async loadWavSession(bytes: Uint8Array, offset: number): Promise<AudioAnalysisSummary> {
    return invoke<AudioAnalysisSummary>('load_wav_session', {
      bytes: Array.from(bytes),
      offset
    });
  }

  async loadWavFileSession(path: string, offset: number): Promise<AudioAnalysisSummary | null> {
    if (!hasTauriInternals()) return null;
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
    const raw = await invoke<number[]>('render_spectrogram_rgba_packed', {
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
    return invoke<AcousticSplitResult>('align_split_boundaries', {
      samples: Array.from(samples),
      params
    });
  }

  async detectSpeechSegmentsNn(
    samples: Float32Array,
    sampleRate: number,
    params?: VadParams
  ): Promise<VadSegmentResult[]> {
    return invoke<VadSegmentResult[]>('detect_speech_segments_nn', {
      samples: Array.from(samples),
      sampleRate,
      params: params ?? null
    });
  }

  async extractVadPosteriorsChunk(
    sessionId: number,
    startSec: number,
    endSec: number
  ): Promise<VadPosteriorTrack> {
    const raw = await invoke<{
      hopMs: number;
      originSec: number;
      numFrames: number;
      pVad: number[];
      pObstruent: number[];
      pStopCl: number[];
    }>('extract_vad_posteriors_chunk', {
      sessionId,
      startSec,
      endSec
    });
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
    const raw = await invoke<{
      hopMs: number;
      originSec: number;
      numFrames: number;
      pVad: number[];
      pObstruent: number[];
      pStopCl: number[];
    }>('extract_vad_posteriors_pcm', {
      samples: Array.from(samples),
      sampleRate,
      originSec
    });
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
    return invoke<AcousticSnapPeak[]>('extract_acoustic_snap_peaks', {
      samples: Array.from(samples),
      sampleRate,
      samplesOriginSec,
      xmin,
      xmax
    });
  }

  async snapAcousticBoundary(
    samples: Float32Array,
    sampleRate: number,
    samplesOriginSec: number,
    targetTimeSec: number,
    windowSec = 0.045
  ): Promise<AcousticSnapResult> {
    return invoke<AcousticSnapResult>('snap_acoustic_boundary', {
      samples: Array.from(samples),
      sampleRate,
      samplesOriginSec,
      targetTimeSec,
      windowSec
    });
  }

  async setActiveSegModelBytes(profileId: string, bytes: Uint8Array): Promise<ModelProfileMeta> {
    return invoke<ModelProfileMeta>('set_active_seg_model_bytes', {
      profileId,
      bytes: Array.from(bytes)
    });
  }

  async setActiveVadModelBytes(profileId: string, bytes: Uint8Array): Promise<ModelProfileMeta> {
    return invoke<ModelProfileMeta>('set_active_vad_model_bytes', {
      profileId,
      bytes: Array.from(bytes)
    });
  }

  async resetBuiltinModel(kind: 'seg' | 'vad'): Promise<void> {
    await invoke('reset_builtin_model', { kind });
  }

  async inspectTgnnBytes(bytes: Uint8Array): Promise<ModelProfileMeta> {
    return invoke<ModelProfileMeta>('inspect_tgnn_bytes', {
      bytes: Array.from(bytes)
    });
  }

  async getActiveModelsInfo(): Promise<ActiveModelsInfo> {
    return invoke<ActiveModelsInfo>('get_active_models_info');
  }

  async finetuneCreateSession(
    kind: 'seg' | 'vad',
    config: FinetuneSessionConfig
  ): Promise<number> {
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
    return invoke<FinetuneSampleStats>('finetune_add_sample_pcm', {
      sessionId,
      pcm: Array.from(pcm),
      sampleRate,
      phoneBoundsSec,
      sylBoundsSec,
      speechSpansJson: JSON.stringify(speechSpansSec)
    });
  }

  async finetuneAddSampleWavFile(
    sessionId: number,
    wavPath: string,
    phoneBoundsSec: number[],
    sylBoundsSec: number[],
    speechSpansSec: Array<[number, number]>
  ): Promise<FinetuneSampleStats | null> {
    if (!hasTauriInternals()) return null;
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
    const raw = await invoke<Omit<FinetuneOutputResult, 'tgnnBytes'> & { tgnnBytes: number[] }>(
      'finetune_finish_session',
      { sessionId, modelTag }
    );
    return {
      beforeScore: raw.beforeScore,
      afterScore: raw.afterScore,
      speechSec: raw.speechSec,
      boundaryCount: raw.boundaryCount,
      fileCount: raw.fileCount,
      improved: raw.improved,
      tgnnBytes: new Uint8Array(raw.tgnnBytes)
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
    const { open } = await import('@tauri-apps/plugin-dialog');
    const lastDir = loadLastDir();
    const selected = await open({
      title: options?.title,
      filters,
      multiple: options?.multiple ?? false,
      defaultPath: lastDir || undefined
    });
    if (!selected) return null;
    const paths = Array.isArray(selected) ? selected : [selected];
    if (paths.length === 0) return null;
    rememberDirFromPath(paths[0]);
    const results: NativeOpenedFile[] = [];
    for (const p of paths) {
      const raw = await invoke<number[]>('read_local_file', { path: p });
      results.push({ path: p, name: getBaseName(p), bytes: new Uint8Array(raw) });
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
    const { save } = await import('@tauri-apps/plugin-dialog');
    const lastDir = loadLastDir();
    const selectedPath = await save({
      title: options?.title,
      filters,
      defaultPath: joinDirAndFile(lastDir, defaultName)
    });
    if (!selectedPath) return null;
    rememberDirFromPath(selectedPath);
    await invoke('write_local_file', { path: selectedPath, bytes: Array.from(bytes) });
    return selectedPath;
  }

  async readNativeFile(path: string): Promise<NativeOpenedFile | null> {
    if (!hasTauriInternals()) return null;
    const raw = await invoke<number[]>('read_local_file', { path });
    rememberDirFromPath(path);
    return { path, name: getBaseName(path), bytes: new Uint8Array(raw) };
  }

  async readNativeFileIfExists(path: string): Promise<Uint8Array | null> {
    if (!hasTauriInternals()) return null;
    const raw = await invoke<number[] | null>('read_local_file_if_exists', { path });
    return raw ? new Uint8Array(raw) : null;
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
    await invoke('write_local_file', { path, bytes: Array.from(bytes) });
    rememberDirFromPath(path);
    return true;
  }

  async writeNativeFileAtomic(path: string, bytes: Uint8Array): Promise<boolean> {
    if (!hasTauriInternals()) return false;
    await invoke('write_local_file_atomic', { path, bytes: Array.from(bytes) });
    return true;
  }

  async openNativeDirectoryDialog(options?: { title?: string }): Promise<string | null> {
    if (!hasTauriInternals()) return null;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const lastDir = loadLastDir();
    const selected = await open({
      title: options?.title ?? '选择文件夹',
      directory: true,
      multiple: false,
      defaultPath: lastDir || undefined
    });
    if (!selected || Array.isArray(selected)) return null;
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
