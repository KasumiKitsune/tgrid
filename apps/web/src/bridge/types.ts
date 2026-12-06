export type TierKind = 'intervalTier' | 'textTier';
export type TextGridFormat = 'longText' | 'shortText' | 'binary' | 'chronological';
export type CollectionFormat = 'longText' | 'binary';

export interface Interval {
  xmin: number;
  xmax: number;
  text: string;
}

export interface TextPoint {
  number: number;
  mark: string;
}

export interface Tier {
  kind: TierKind;
  name: string;
  xmin: number;
  xmax: number;
  intervals: Interval[];
  points: TextPoint[];
  displayNum?: number;
}

export interface TextGrid {
  name: string;
  xmin: number;
  xmax: number;
  tiers: Tier[];
}

export interface SoundObject {
  name: string;
  xmin: number;
  xmax: number;
  nx: number;
  dx: number;
  x1: number;
  ny: number;
  channels: number[][];
}

export type CollectionItem =
  | ({ type: 'TextGrid' } & TextGrid)
  | ({ type: 'Sound' } & SoundObject);

export interface ParsedDocument {
  sourceFormat: string;
  items: CollectionItem[];
}

export type ParseMode = 'strict' | 'compatible' | 'repaired';
export type RepairSeverity = 'safeAuto' | 'reviewable' | 'heuristicLossy';
export type RepairCategory = 'encoding' | 'hygiene' | 'syntax' | 'semantic' | 'container';

export interface SourceSpan {
  lineStart: number;
  lineEnd: number;
  colStart?: number | null;
}

export interface ParseRepairIssue {
  id: string;
  code: string;
  category: RepairCategory;
  severity: RepairSeverity;
  summary: string;
  detail: string;
  span?: SourceSpan | null;
  tierIndex?: number | null;
  itemIndex?: number | null;
  beforeSnippet?: string | null;
  afterSnippet?: string | null;
  applied: boolean;
  configurableStrategies: string[];
  selectedStrategy?: string | null;
}

export interface ParseOptions {
  allowRecovery?: boolean;
  forcedEncoding?: string | null;
  disabledIssueIds?: string[];
  strategyOverrides?: Record<string, string>;
  includeSnippets?: boolean;
}

export interface ParseOutcome {
  document: ParsedDocument;
  mode: ParseMode;
  detectedEncoding: string;
  encodingConfidence: number;
  hadEncodingReplacements: boolean;
  strictError?: string | null;
  issues: ParseRepairIssue[];
  originalBytesHash: string;
}

export interface DocumentRecoveryState {
  mode: Exclude<ParseMode, 'strict'>;
  detectedEncoding: string;
  encodingConfidence: number;
  hadEncodingReplacements: boolean;
  strictError?: string | null;
  issues: ParseRepairIssue[];
  originalBytesHash: string;
  saveGuard: 'must-confirm-overwrite' | 'resolved';
  readOnlyInspect: boolean;
  rawBytesCacheKey?: string;
  parseOptions?: ParseOptions;
}

export interface EngineInfo {
  name: string;
  version: string;
  backend: string;
}

export interface SliceOptions {
  tierIndices?: number[];
  tMin?: number;
  tMax?: number;
}

export interface TierDiagnostics {
  tierIndex: number;
  gapCount: number;
  overlapCount: number;
  zeroDurationCount: number;
  microSegmentCount: number;
  outOfDomain: boolean;
}

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

export interface LinearSeg {
  x0: number;
  x1: number;
  t0: number;
  t1: number;
  collapsed?: boolean;
}

export interface ContourBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ContourPath {
  level: number;
  threshold: number;
  fill: string;
  d: string;
}

export interface PitchPoint {
  t: number;
  f0: number | null;
}

export interface FormantPoint {
  t: number;
  freqs: number[];
}

export interface IntensityPoint {
  t: number;
  db: number;
}

export interface AudioSummary {
  sampleRate: number;
  sampleCount: number;
  duration: number;
  peakAmplitude: number;
}

export interface AudioAnalysisSummary {
  sessionId: number;
  sampleRate: number;
  sampleCount: number;
  duration: number;
  offset: number;
  peakAmplitude: number;
  specMaxDb: number;
  f0Floor: number;
  f0Ceil: number;
  pitchTrack: PitchPoint[];
  formantTrack: FormantPoint[];
  intensityTrack?: IntensityPoint[];
}

export interface SpectrogramRgbaResult {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export type AcousticSplitGranularity =
  | 'delimiter'
  | 'word'
  | 'syllable'
  | 'onset-rime'
  | 'phone'
  | 'tone-split';

export type AcousticSplitSegmentClass =
  | 'voiceless-obs'
  | 'voiced-obs'
  | 'nasal-liquid'
  | 'vowel'
  | 'syllable'
  | 'other';

export interface AcousticSplitF0Frame {
  timeSec: number;
  f0Hz: number;
}

export interface PinnedCut {
  cutIndex: number;
  timeSec: number;
}

export interface CandidateSplitPeak {
  timeSec: number;
  strength: number;
}

export interface AcousticSplitParams {
  sampleRate: number;
  samplesOriginSec?: number;
  xmin: number;
  xmax: number;
  granularity: AcousticSplitGranularity;
  durationWeights: number[];
  acousticClasses: AcousticSplitSegmentClass[];
  f0Frames?: AcousticSplitF0Frame[];
  useNn?: boolean;
  pauseAfterIndices?: number[];
  pinnedCuts?: PinnedCut[];
}

export interface AcousticSplitResult {
  cuts: number[];
  confidence: number;
  fallbackToEqual: boolean;
  speechSpan: [number, number];
  cutConfidences?: number[];
  candidatePeaks?: CandidateSplitPeak[];
}

export interface VadParams {
  frameMs?: number;
  hopMs?: number;
  minSpeechMs?: number;
  mergeGapMs?: number;
  splitGapMs?: number;
  padMs?: number;
  snapZeroCrossing?: boolean;
}

export interface VadSegmentResult {
  start: number;
  end: number;
}

export interface VadPosteriorTrack {
  hopMs: number;
  originSec: number;
  numFrames: number;
  pVad: Uint8Array;
  pObstruent: Uint8Array;
  pStopCl: Uint8Array;
}

export type AcousticSnapKind = 'phone' | 'syllable' | 'none';

export interface AcousticSnapPeak {
  timeSec: number;
  strength: number;
  kind: AcousticSnapKind;
}

export interface AcousticSnapResult {
  found: boolean;
  snappedTimeSec: number;
  confidence: number;
  kind: AcousticSnapKind;
}

export interface ActiveModelsInfo {
  segId: string;
  segTag: string;
  vadId: string;
  vadTag: string;
}

export interface ModelProfileMeta {
  profileId: string;
  kind: 'seg' | 'vad';
  modelTag: string;
  byteLen: number;
}

export type FinetuneIntensity = 'conservative' | 'balanced' | 'thorough';

export interface FinetuneSessionConfig {
  intensity: FinetuneIntensity;
  blankIsSilence: boolean;
  trainPhone?: boolean;
  trainSyl?: boolean;
}

export interface FinetuneSampleStats {
  frames: number;
  durationSec: number;
  phoneBoundaries: number;
  sylBoundaries: number;
  speechSec: number;
}

export interface FinetunePrepareSummary {
  totalSamples: number;
  trainSamples: number;
  valSamples: number;
  totalFrames: number;
  speechSec: number;
  boundaryCount: number;
  beforeScore: number;
  totalEpochs: number;
}

export interface FinetuneEpochMetrics {
  epoch: number;
  totalEpochs: number;
  trainLoss: number;
  valScore: number;
  bestValScore: number;
}

export interface FinetuneOutputResult {
  tgnnBytes: Uint8Array;
  beforeScore: number;
  afterScore: number;
  speechSec: number;
  boundaryCount: number;
  fileCount: number;
  improved: boolean;
}

export interface IpaCandidate {
  text: string;
  code: string;
  suffix: string;
  synthetic: boolean;
  exact: boolean;
}

export interface YunlongStepResult {
  action: 'passthrough' | 'compose' | 'commit' | 'commit_and_compose' | 'commit_and_literal';
  commit: string;
  recent: string[];
  buffer: string;
}

export interface PraatMatch {
  code: string;
  ch: string;
  cp: number;
  al: number;
  isCombining: boolean;
}

export interface IpaConvertResult {
  text: string;
  changed: boolean;
}

export interface IpaSymbolInfo {
  sym: string;
  display: string;
  name: string;
  yunlong: string[];
  praat: string;
  unicode: string;
  isCombining: boolean;
}

export interface NativeFileFilter {
  name: string;
  extensions: string[];
}

export interface NativeOpenedFile {
  path: string;
  name: string;
  bytes: Uint8Array;
}

export interface NativeFileStat {
  exists: boolean;
  size: number;
  modifiedMs: number;
}

export interface DroppedPathInfo {
  path: string;
  name: string;
  parentDir: string;
  isDir: boolean;
  size: number;
  exists: boolean;
}

export interface SyncManagedPluginDirInput {
  pluginId: string;
  manifestJson: string;
  sourceCode: string;
  cssText?: string;
  iconSvg?: string;
  overwrite: boolean;
}

export interface ManagedPluginDirPayload {
  dirPath: string;
  manifestJson: string;
  sourceCode: string;
  cssText?: string;
  iconSvg?: string;
}

export interface CorpusScannedAudioFile {
  relPath: string;
  stem: string;
  duration: number | null;
  sizeBytes: number;
  modifiedMs: number;
}

export interface CorpusScannedFileEntry {
  relPath: string;
  stem: string;
  sizeBytes: number;
  modifiedMs: number;
}

export interface CorpusDirScanResult {
  dirPath: string;
  dirName: string;
  audioFiles: CorpusScannedAudioFile[];
  textGridFiles: CorpusScannedFileEntry[];
  hasProjectFile: boolean;
  projectFileRelPath: string;
  wordListFiles: string[];
}

export interface PlatformBridge {
  readonly kind: 'tauri' | 'wasm';
  init(): Promise<void>;
  getEngineInfo(): Promise<EngineInfo>;
  parsePraatFile(bytes: Uint8Array, filename: string): Promise<ParsedDocument>;
  parsePraatFileWithRecovery(
    bytes: Uint8Array,
    filename?: string,
    options?: ParseOptions
  ): Promise<ParseOutcome>;
  parseTextGrid(bytes: Uint8Array): Promise<TextGrid>;
  serializeTextGrid(tg: TextGrid, format: TextGridFormat): Promise<Uint8Array>;
  serializeCollection(items: CollectionItem[], format: CollectionFormat): Promise<Uint8Array>;
  sliceTextGrid(tg: TextGrid, opts: SliceOptions): Promise<TextGrid>;
  scanDiagnostics(tg: TextGrid): Promise<TierDiagnostics[]>;
  buildZipStore(entries: ZipEntryInput[]): Promise<Uint8Array>;

  // IPA Engine
  decodePraatTrigraphs(input: string): Promise<IpaConvertResult>;
  encodePraatTrigraphs(input: string): Promise<IpaConvertResult>;
  hasPraatTrigraphs(input: string): Promise<boolean>;
  getYunlongCandidates(buffer: string): Promise<IpaCandidate[]>;
  stepYunlongChar(buffer: string, ch: string): Promise<YunlongStepResult>;
  getPraatMatches(firstChar?: string): Promise<PraatMatch[]>;
  lookupIpaSymbol(sym: string): Promise<IpaSymbolInfo>;

  // Acoustic DSP Session
  summarizeAudio(samples: Float32Array, sampleRate: number): Promise<AudioSummary>;
  summarizeAudioSession?(sessionId: number): Promise<AudioSummary>;
  loadPcmSession(samples: Float32Array, sampleRate: number, offset: number): Promise<AudioAnalysisSummary>;
  loadPcmSessionLazy?(
    samples: Float32Array,
    sampleRate: number,
    offset: number
  ): Promise<AudioAnalysisSummary>;
  loadWavSession(bytes: Uint8Array, offset: number): Promise<AudioAnalysisSummary>;
  loadWavSessionLazy?(bytes: Uint8Array, offset: number): Promise<AudioAnalysisSummary>;
  loadWavFileSession(path: string, offset: number): Promise<AudioAnalysisSummary | null>;
  loadWavFileSessionLazy?(path: string, offset: number): Promise<AudioAnalysisSummary | null>;
  computeSessionAcoustics?(sessionId: number): Promise<AudioAnalysisSummary>;
  removeAudioSession(sessionId: number): Promise<void>;
  clearAudioSession(): Promise<void>;
  renderSpectrogramRgba(
    sessionId: number,
    segs: LinearSeg[],
    bandOriginX: number,
    bandContentW: number,
    specH: number,
    maxFreq: number,
    scale: number,
    dynRange: number,
    paletteKey: string
  ): Promise<SpectrogramRgbaResult>;
  computeBandContours(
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
  ): Promise<ContourPath[]>;
  computeWaveformPath(sessionId: number, segs: LinearSeg[], y: number, h: number): Promise<string>;
  findZeroCrossing(sessionId: number, t: number, maxWindowSec: number): Promise<number>;
  alignSplitBoundaries(
    samples: Float32Array,
    params: AcousticSplitParams
  ): Promise<AcousticSplitResult>;
  alignSplitBoundariesSession?(
    sessionId: number,
    params: AcousticSplitParams
  ): Promise<AcousticSplitResult>;
  detectSpeechSegmentsNn(
    samples: Float32Array,
    sampleRate: number,
    params?: VadParams
  ): Promise<VadSegmentResult[]>;
  detectSpeechSegmentsNnSession?(
    sessionId: number,
    params?: VadParams
  ): Promise<VadSegmentResult[]>;
  extractVadPosteriorsChunk(
    sessionId: number,
    startSec: number,
    endSec: number
  ): Promise<VadPosteriorTrack>;
  extractVadPosteriorsPcm(
    samples: Float32Array,
    sampleRate: number,
    originSec?: number
  ): Promise<VadPosteriorTrack>;
  extractAcousticSnapPeaks(
    samples: Float32Array,
    sampleRate: number,
    samplesOriginSec: number,
    xmin: number,
    xmax: number
  ): Promise<AcousticSnapPeak[]>;
  extractAcousticSnapPeaksSession?(
    sessionId: number,
    xmin: number,
    xmax: number
  ): Promise<AcousticSnapPeak[]>;
  snapAcousticBoundary(
    samples: Float32Array,
    sampleRate: number,
    samplesOriginSec: number,
    targetTimeSec: number,
    windowSec?: number
  ): Promise<AcousticSnapResult>;
  snapAcousticBoundarySession?(
    sessionId: number,
    targetTimeSec: number,
    windowSec?: number
  ): Promise<AcousticSnapResult>;

  // Built-in NN Weight Externalization (Mode A: on-demand download + local cache)
  getBuiltinNnWeightsStatus?(): Promise<{ segLoaded: boolean; vadLoaded: boolean }>;
  saveAndRegisterNnWeights?(
    kind: 'seg' | 'vad',
    bytes: Uint8Array
  ): Promise<{ ok: boolean; byteLen: number }>;

  // Runtime ModelRegistry Hot-Swap & On-Device Incremental Fine-Tuning
  setActiveSegModelBytes(profileId: string, bytes: Uint8Array): Promise<ModelProfileMeta>;
  setActiveVadModelBytes(profileId: string, bytes: Uint8Array): Promise<ModelProfileMeta>;
  resetBuiltinModel(kind: 'seg' | 'vad'): Promise<void>;
  inspectTgnnBytes(bytes: Uint8Array): Promise<ModelProfileMeta>;
  getActiveModelsInfo(): Promise<ActiveModelsInfo>;
  finetuneCreateSession(kind: 'seg' | 'vad', config: FinetuneSessionConfig): Promise<number>;
  finetuneAddSamplePcm(
    sessionId: number,
    pcm: Float32Array,
    sampleRate: number,
    phoneBoundsSec: number[],
    sylBoundsSec: number[],
    speechSpansSec: Array<[number, number]>
  ): Promise<FinetuneSampleStats>;
  finetuneAddSampleSession?(
    finetuneSessionId: number,
    audioSessionId: number,
    phoneBoundsSec: number[],
    sylBoundsSec: number[],
    speechSpansSec: Array<[number, number]>
  ): Promise<FinetuneSampleStats>;
  finetuneAddSampleWavFile(
    sessionId: number,
    wavPath: string,
    phoneBoundsSec: number[],
    sylBoundsSec: number[],
    speechSpansSec: Array<[number, number]>
  ): Promise<FinetuneSampleStats | null>;
  finetunePrepareSession(sessionId: number): Promise<FinetunePrepareSummary>;
  finetuneStepEpoch(sessionId: number): Promise<FinetuneEpochMetrics>;
  finetuneFinishSession(sessionId: number, modelTag: string): Promise<FinetuneOutputResult>;
  finetuneDropSession(sessionId: number): Promise<void>;

  // Native Desktop File I/O (Web/WASM returns null / false gracefully)
  openNativeFileDialog(
    filters: NativeFileFilter[],
    options?: { title?: string; multiple?: boolean }
  ): Promise<NativeOpenedFile[] | null>;
  saveNativeFileDialog(
    defaultName: string,
    filters: NativeFileFilter[],
    bytes: Uint8Array,
    options?: { title?: string }
  ): Promise<string | null>;
  readNativeFile(path: string): Promise<NativeOpenedFile | null>;
  readNativeFileIfExists(path: string): Promise<Uint8Array | null>;
  statNativeFile?(path: string): Promise<NativeFileStat | null>;
  inspectDroppedPaths?(paths: string[]): Promise<DroppedPathInfo[] | null>;
  writeNativeFile(path: string, bytes: Uint8Array): Promise<boolean>;
  writeNativeFileAtomic(path: string, bytes: Uint8Array): Promise<boolean>;
  backupAndWriteNativeFileAtomic?(
    filePath: string,
    bytes: Uint8Array
  ): Promise<{ backupPath: string } | null>;
  openNativeDirectoryDialog(options?: { title?: string; defaultPath?: string }): Promise<string | null>;
  scanCorpusDir(dir: string): Promise<CorpusDirScanResult | null>;
  findCompanionAudio(tgPath: string): Promise<string | null>;
  revealInExplorer(path: string): Promise<boolean>;
  syncManagedPluginDir?(input: SyncManagedPluginDirInput): Promise<string | null>;
  readManagedPluginDir?(pluginId: string): Promise<ManagedPluginDirPayload | null>;
  removeManagedPluginDir?(pluginId: string): Promise<void>;
  revealManagedPluginDir?(pluginId: string): Promise<boolean>;
  openExternalUrl(url: string): Promise<void>;
  getLaunchFileArg(): Promise<string | null>;

  // System Clipboard (Desktop uses native OS API without WebView permission prompts)
  readClipboardText(): Promise<string>;
  writeClipboardText(text: string): Promise<void>;

  // Desktop window lifecycle (no-op on Web)
  revealMainWindow(): Promise<void>;
}
