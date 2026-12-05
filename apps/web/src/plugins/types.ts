import type React from 'react';
import type { IconName } from '@tgrid/icons';
import type { AudioAnalysisSummary, NativeFileFilter, TextGrid } from '../bridge/types';
import type { CorpusFilterState, CorpusItemRecord, CorpusProjectState } from '../corpus/types';
import type { EditorSelection } from '../render/renderScoreSvg';
import type { MutationContext } from '../store/historyModel';
import type { ToastAction } from '../store/useEditorStore';
import type { StyleDocument } from '../style/types';
import type { F0RangeMode } from '../utils/f0Range';
import type { IntervalRef } from '../utils/multiSelection';
import type {
  ActiveModelsPref,
  CustomModelProfile,
  CustomModelSummary,
  InspectedTgnnHeader,
  ModelBridgeHooks,
  ModelKind,
  ModelProfileStoreState,
  SaveCustomModelProfileInput,
  TgnnInspectResult
} from './modelStore';

export type {
  ActiveModelsPref,
  AudioAnalysisSummary,
  CustomModelProfile,
  CustomModelSummary,
  F0RangeMode,
  InspectedTgnnHeader,
  ModelBridgeHooks,
  ModelKind,
  ModelProfileStoreState,
  NativeFileFilter,
  SaveCustomModelProfileInput,
  TgnnInspectResult
};

export type RuntimeTarget = 'web' | 'singlefile' | 'desktop';

export type PluginPermission =
  | 'document:read'
  | 'document:write'
  | 'audio:read'
  | 'audio:write'
  | 'corpus:read'
  | 'corpus:write'
  | 'models:read'
  | 'models:write'
  | 'storage:local'
  | 'job:background'
  | 'native:subprocess';

export const ALL_PLUGIN_PERMISSIONS: readonly PluginPermission[] = [
  'document:read',
  'document:write',
  'audio:read',
  'audio:write',
  'corpus:read',
  'corpus:write',
  'models:read',
  'models:write',
  'storage:local',
  'job:background',
  'native:subprocess'
] as const;

export const PLUGIN_PERMISSION_LABELS: Record<PluginPermission, { label: string; description: string; sensitive?: boolean }> = {
  'document:read': { label: '读取标注文档', description: '读取当前 TextGrid 层级、区间与选区状态' },
  'document:write': { label: '修改标注文档', description: '向当前 TextGrid 写入新层或修改文本/边界（可撤销）' },
  'audio:read': { label: '读取音频数据', description: '读取当前录音元数据、声学分析结果与单声道 PCM 采样' },
  'audio:write': { label: '写入/导入音频', description: '将录音或生成的音频载入当前或新建编辑器标签页', sensitive: true },
  'corpus:read': { label: '读取语料库项目', description: '遍历当前语料库词条列表与文件' },
  'corpus:write': { label: '写入语料库文件', description: '向当前可写语料库目录写入伴随音频或新增词条文件', sensitive: true },
  'models:read': { label: '读取模型配置', description: '查看可用声学/标注模型列表' },
  'models:write': { label: '管理自定义模型', description: '注册、切换或删除本地推理模型', sensitive: true },
  'storage:local': { label: '本地持久化存储', description: '在隔离命名空间内保存插件设置与缓存数据' },
  'job:background': { label: '运行后台任务', description: '在侧边栏任务队列中执行异步处理与进度报告' },
  'native:subprocess': { label: '桌面端本地进程', description: '在桌面端调用本地子进程或外部工具链', sensitive: true }
};

export interface PluginSettingOption {
  label: string;
  value: string;
}

export interface PluginSettingField {
  key: string;
  label: string;
  description?: string;
  type: 'boolean' | 'string' | 'number' | 'select' | 'textarea';
  defaultValue: boolean | string | number;
  options?: PluginSettingOption[];
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
}

export interface PluginRibbonTabContribution {
  id: string;
  label: string;
  defaultVisible?: boolean;
  order?: number;
}

export interface PluginRibbonControlSpec {
  id: string;
  kind: 'big-button' | 'small-button' | 'toggle';
  label: string;
  title?: string;
  iconSvg?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void | Promise<void>;
}

export interface PluginRibbonGroupSpec {
  id: string;
  label: string;
  controls: PluginRibbonControlSpec[];
}

export interface PluginRibbonProps {
  ctx: PluginContext;
  pluginId: string;
  onOpenSidebar: (focusSection?: string) => void;
}

export type PluginRibbonComponent = React.ComponentType<PluginRibbonProps>;

export interface PluginContributes {
  sidebarPanels?: Array<{ id: string; title: string; badge?: string }>;
  commands?: Array<{ id: string; title: string; defaultShortcut?: string }>;
  modelProviders?: Array<{ id: string; target: 'vad' | 'seg' }>;
  ribbonTab?: PluginRibbonTabContribution;
}

export interface PluginManifest {
  id: string;
  version: string;
  name: string;
  shortTitle: string;
  description: string;
  author?: string;
  icon?: IconName;
  iconSvg?: string;
  badgeChar?: string;
  platforms: RuntimeTarget[];
  permissions: PluginPermission[];
  source: 'builtin' | 'local';
  settingsSchema?: PluginSettingField[];
  contributes?: PluginContributes;
}

export interface HostCapabilities {
  platform: RuntimeTarget;
  engineBackend: 'tauri-native' | 'wasm';
  hasNativeFs: boolean;
  hasAppDataDir: boolean;
  hasSubprocess: boolean;
  hasFileSystemAccessApi: boolean;
  hasIndexedDb: boolean;
  hasWorkers: boolean;
  hasMicrophone: boolean;
}

export type PluginJobStatus = 'running' | 'done' | 'error' | 'cancelled';

export interface PluginJob {
  id: string;
  pluginId: string;
  pluginName: string;
  title: string;
  stage: string;
  ratio?: number;
  detail?: string;
  status: PluginJobStatus;
  startedAt: number;
  finishedAt?: number;
  error?: string;
}

export interface PluginJobReport {
  stage: string;
  ratio?: number;
  detail?: string;
}

export interface PluginJobRunContext {
  jobId: string;
  signal: AbortSignal;
  report: (progress: PluginJobReport) => void;
}

export interface PluginJobHandle<T> {
  jobId: string;
  promise: Promise<T>;
  cancel: () => void;
}

export type LocalPluginTrustState = 'trusted' | 'pending-trust';

export interface LocalPluginRecord {
  id: string;
  manifest: PluginManifest;
  sourceCode: string;
  cssText?: string;
  originPath?: string;
  /** Real installed directory path on Desktop (<app_data_dir>/plugins/<id>). */
  installPath?: string;
  trustState: LocalPluginTrustState;
  /** Permissions granted when the user last trusted this plugin. */
  trustedPermissions?: PluginPermission[];
  loadError?: string;
  installedAt: number;
  updatedAt?: number;
}

export interface Disposable {
  dispose(): void;
}

export interface PluginDocumentSnapshot {
  tabId: string;
  tg: TextGrid;
  filename: string;
  currentFilePath: string | null;
  selection: EditorSelection;
  multiSelection: IntervalRef[];
  lastActiveTierIndex: number;
  hiddenTierIndices: number[];
  viewDomain: { min: number; max: number } | null;
  playRange: { start: number; end: number } | null;
  currentTime: number;
  mode: 'read' | 'edit';
  isCorpus: boolean;
  docVersion: number;
}

export interface PluginMutationOptions {
  title: string;
  detail?: string;
  icon?: IconName;
  tierName?: string;
  focusTime?: number;
  nextSelection?: EditorSelection;
  styleUpdater?: (prev: StyleDocument, prevTg: TextGrid, nextTg: TextGrid) => StyleDocument;
  /** Optional target tab lock: commitMutation aborts if the active tab changed. */
  tabId?: string;
  /** Optional optimistic concurrency lock: commitMutation aborts if docVersion changed. */
  expectedDocVersion?: number;
}

export interface PluginMutationResult {
  ok: boolean;
  applied?: boolean;
  reason?: 'read-only' | 'no-change' | 'invalid' | 'permission-denied' | 'tab-mismatch';
}

export interface PluginAudioMeta {
  name: string;
  sampleRate: number;
  duration: number;
  offset: number;
  sessionId: number | null;
  nativePath: string | null;
}

export interface PluginMonoPcmSlice {
  samples: Float32Array;
  sampleRate: number;
  originSec: number;
}

export interface PluginF0RangeInfo {
  mode: F0RangeMode;
  minHz: number;
  maxHz: number;
}

export interface PluginAnalyzePcmOptions {
  offset?: number;
}

export interface PluginImportAudioInput {
  bytes?: Uint8Array;
  pcm?: Float32Array;
  sampleRate?: number;
  name: string;
  offset?: number;
  target?: 'active-tab' | 'new-tab';
  syncBlankDuration?: boolean;
}

export interface PluginImportAudioResult {
  ok: boolean;
  tabId?: string;
  name?: string;
  duration?: number;
  sampleRate?: number;
  error?: string;
}

export interface PluginWriteCorpusAudioInput {
  bytes?: Uint8Array;
  pcm?: Float32Array;
  sampleRate?: number;
  filename?: string;
}

export interface PluginWriteCorpusAudioOptions {
  reloadIfActive?: boolean;
}

export interface PluginWriteCorpusAudioResult {
  ok: boolean;
  audioName?: string;
  error?: string;
}

export interface PluginAddCorpusItemInput {
  stem: string;
  audioBytes?: Uint8Array;
  pcm?: Float32Array;
  sampleRate?: number;
  textGrid?: TextGrid;
  label?: string;
  switchToNew?: boolean;
}

export interface PluginAddCorpusItemResult {
  ok: boolean;
  itemId?: string;
  error?: string;
}

export interface PluginCreateCorpusProjectItem {
  stem: string;
  label?: string;
  group?: string;
  audioBytes?: Uint8Array;
  pcm?: Float32Array;
  sampleRate?: number;
  textGrid?: TextGrid;
}

export interface PluginCreateCorpusProjectInput {
  name: string;
  items: PluginCreateCorpusProjectItem[];
  activateIndex?: number;
  openSidebar?: boolean;
}

export interface PluginCreateCorpusProjectResult {
  ok: boolean;
  tabId?: string;
  projectId?: string;
  count?: number;
  error?: string;
}

export interface PluginSaveFileOptions {
  defaultName: string;
  bytes: Uint8Array;
  mimeType?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface PluginSaveFileResult {
  saved: boolean;
  path?: string;
  cancelled?: boolean;
  error?: string;
}

export interface PluginModalOptions {
  title: string;
  subtitle?: string;
  width?: number;
  maxHeight?: number;
  mount: (el: HTMLElement) => Disposable | (() => void) | void;
}

export interface PluginModalDescriptor {
  id: string;
  pluginId: string;
  title: string;
  subtitle?: string;
  width?: number;
  maxHeight?: number;
}

export interface PluginHostBridgeHooks {
  importAudio?: (params: {
    bytes: Uint8Array;
    name: string;
    offset: number;
    target: 'active-tab' | 'new-tab';
    syncBlankDuration: boolean;
  }) => Promise<PluginImportAudioResult>;
  onCorpusItemAudioWritten?: (params: {
    tabId: string;
    projectId: string;
    itemId: string;
    audioRelPath: string;
    reloadIfActive: boolean;
  }) => Promise<{ duration?: number } | void>;
  onCorpusItemAdded?: (params: {
    tabId: string;
    projectId: string;
    item: CorpusItemRecord;
    switchToNew: boolean;
  }) => Promise<void>;
  createCorpusProject?: (params: {
    rootKey: string;
    projectName: string;
    files: Array<{ relPath: string; bytes: Uint8Array }>;
    preferredItemId: string | null;
    openSidebar: boolean;
    count: number;
  }) => Promise<PluginCreateCorpusProjectResult>;
}

export interface PluginBlobStorage {
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, data: Uint8Array): Promise<void>;
  delete(key: string): Promise<void>;
  list(): Promise<string[]>;
  clear(): Promise<void>;
}

export interface PluginDocumentApi {
  getSnapshot(): PluginDocumentSnapshot;
  onDidChange(cb: (ev: { docVersion: number; tabId: string }) => void): Disposable;
  commitMutation(
    mutator: (draft: TextGrid, ctx: MutationContext) => boolean | void,
    opts: PluginMutationOptions
  ): Promise<PluginMutationResult>;
}

export interface PluginAudioApi {
  getActiveAudioMeta(): PluginAudioMeta;
  getAudioBuffer(): AudioBuffer | null;
  getMonoPcm(startSec?: number, endSec?: number): Promise<PluginMonoPcmSlice | null>;
  getAnalysisSummary(): AudioAnalysisSummary | null;
  onDidAnalysisChange(cb: (summary: AudioAnalysisSummary | null) => void): Disposable;
  getF0Range(): PluginF0RangeInfo;
  analyzePcm(
    samples: Float32Array,
    sampleRate: number,
    opts?: PluginAnalyzePcmOptions
  ): Promise<AudioAnalysisSummary>;
  importAudio(input: PluginImportAudioInput): Promise<PluginImportAudioResult>;
}

export interface PluginCorpusApi {
  getActiveCorpus(): CorpusProjectState | null;
  listItems(filter?: Partial<CorpusFilterState>): CorpusItemRecord[];
  readItemTextGrid(itemId: string): Promise<TextGrid | null>;
  readItemAudioBytes(itemId: string): Promise<Uint8Array | null>;
  resolveItemNativePaths(itemId: string): { tgPath: string | null; audioPath: string | null } | null;
  writeItemAudio(
    itemId: string,
    input: PluginWriteCorpusAudioInput,
    opts?: PluginWriteCorpusAudioOptions
  ): Promise<PluginWriteCorpusAudioResult>;
  addItem(input: PluginAddCorpusItemInput): Promise<PluginAddCorpusItemResult>;
  createProject(input: PluginCreateCorpusProjectInput): Promise<PluginCreateCorpusProjectResult>;
}

export interface PluginStorageApi {
  getSetting<T>(key: string, fallback: T): T;
  setSetting<T>(key: string, value: T): void;
  removeSetting(key: string): void;
  blobs: PluginBlobStorage;
}

export interface PluginJobsApi {
  runJob<T>(title: string, fn: (ctx: PluginJobRunContext) => Promise<T>): PluginJobHandle<T>;
  listJobs(): PluginJob[];
  cancelJob(jobId: string): void;
}

export interface PluginModelsSnapshot {
  hydrated: boolean;
  profiles: CustomModelProfile[];
  activeSegId: string | null;
  activeVadId: string | null;
  busy: boolean;
}

export interface PluginModelsApi {
  getSnapshot(): PluginModelsSnapshot;
  listProfiles(kind?: ModelKind): CustomModelProfile[];
  getActiveIds(): { segId: string | null; vadId: string | null };
  onDidChange(cb: (snapshot: PluginModelsSnapshot) => void): Disposable;
  hydrate(): Promise<void>;
  readProfileBytes(id: string): Promise<Uint8Array | null>;
  saveAndActivateProfile(input: SaveCustomModelProfileInput): Promise<CustomModelProfile>;
  activateProfile(id: string): Promise<void>;
  resetToBuiltin(kind: ModelKind): Promise<void>;
  deleteProfile(id: string): Promise<void>;
  renameProfile(id: string, name: string): Promise<void>;
  importTgnnBytes(
    bytes: Uint8Array,
    fallbackName: string,
    options?: { activate?: boolean }
  ): Promise<CustomModelProfile>;
}

export interface PluginUiApi {
  showToast(message: string, isError?: boolean, action?: ToastAction | null): void;
  jumpToTime(sec: number, tierIndex?: number): void;
  openExternalUrl(url: string): Promise<void>;
  saveFile(opts: PluginSaveFileOptions): Promise<PluginSaveFileResult>;
  openModal(opts: PluginModalOptions): Disposable;
}

export interface PluginContext {
  readonly pluginId: string;
  readonly manifest: PluginManifest;
  readonly document: PluginDocumentApi;
  readonly audio: PluginAudioApi;
  readonly corpus: PluginCorpusApi;
  readonly storage: PluginStorageApi;
  readonly jobs: PluginJobsApi;
  readonly models: PluginModelsApi;
  readonly ui: PluginUiApi;
  readonly capabilities: HostCapabilities;
}

export interface PluginPanelProps {
  ctx: PluginContext;
  manifest: PluginManifest;
  viewMode?: 'panel' | 'settings';
  onCloseSettings?: () => void;
}

export type PluginPanelComponent = React.ComponentType<PluginPanelProps>;

export interface TGridPlugin {
  readonly manifest: PluginManifest;
  activate?(ctx: PluginContext): Promise<void> | void;
  deactivate?(): Promise<void> | void;
  /** Optional imperative DOM mount hook for external local ESM plugins. */
  mount?(container: HTMLElement, ctx: PluginContext): Disposable | (() => void) | void;
  /** Optional imperative DOM settings mount hook for external local ESM plugins. */
  mountSettings?(container: HTMLElement, ctx: PluginContext): Disposable | (() => void) | void;
  /** Optional declarative Ribbon group provider for plugins declaring contributes.ribbonTab. */
  getRibbonGroups?(ctx: PluginContext): PluginRibbonGroupSpec[];
  /** Optional imperative Ribbon DOM mount hook for plugins declaring contributes.ribbonTab. */
  mountRibbon?(container: HTMLElement, ctx: PluginContext): Disposable | (() => void) | void;
}

export interface PluginHostPrefs {
  enabledIds: string[];
  pinnedIds: string[];
  lastActivePluginId: string | null;
  /** Built-in plugin IDs already seen by this profile so newly shipped built-ins can adopt their defaults once. */
  knownBuiltinIds?: string[];
  /** Plugin IDs whose dedicated top Ribbon tab is currently enabled. */
  ribbonTabIds?: string[];
  /** Plugin IDs declaring ribbonTab already seen by this profile so defaultVisible is adopted once. */
  knownRibbonPluginIds?: string[];
}

export type PinPluginResult =
  | { ok: true }
  | { ok: false; reason: 'max-pinned' | 'not-found' | 'not-enabled' | 'already-pinned' };

export interface PluginRuntimeEntry {
  id: string;
  manifest: PluginManifest;
  source: 'builtin' | 'local';
  enabled: boolean;
  pinned: boolean;
  hasRibbonTab: boolean;
  ribbonVisible: boolean;
  activated: boolean;
  platformSupported: boolean;
  trustState: LocalPluginTrustState;
  loadError?: string;
  originPath?: string;
  /** Real installed directory path on Desktop (<app_data_dir>/plugins/<id>). */
  installPath?: string;
  installedAt?: number;
}
