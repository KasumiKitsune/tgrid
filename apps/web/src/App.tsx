import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getPlatformBridge,
  isTauriRuntime,
  type AudioAnalysisSummary,
  type CollectionItem,
  type TextGrid,
  type TextGridFormat
} from './bridge/PlatformBridge';
import {
  AudioPlayer,
  decodeAudioPure,
  resolveFullPlaybackBounds,
  resolvePlaybackSpan
} from './audio/AudioPlayer';
import {
  DEFAULT_VAD_LABEL_CONFIG,
  applyVadWritePlan,
  countOverwrittenTextIntervals,
  createDefaultVadParams,
  detectSpeechSegmentsAsync,
  extractVadTrack,
  getCachedVadTracks,
  getDefaultVadTarget,
  invalidateVadCache,
  postprocessVadTracks,
  snapVadSegmentsZeroCrossing as rawSnapVadSegmentsZeroCrossing,
  type RuleFeatureTrack,
  type VadExtractProgress,
  type VadLabelConfig,
  type VadPostprocessParams,
  type VadWriteTarget
} from './audio/vad';
import type {
  CollectionFormat,
  DocumentRecoveryState,
  ParseMode,
  ParseOptions,
  ParseOutcome,
  SoundObject,
  TierKind,
  VadPosteriorTrack
} from './bridge/types';
import type { VadOverlayState, VadPreviewSegmentItem } from './render/renderVadOverlay';
import {
  deleteTabAudioBuffer,
  getTabAudioBuffer,
  setActiveTabAudioProtection,
  setTabAudioBuffer
} from './audio/tabAudioStore';
import { getPlaybackClock, setPlaybackClock } from './store/playbackClock';
import {
  pickAndInstallManualNnWeights,
  subscribeNnWeightDownloadProgress
} from './utils/nnWeightDownloader';
import { corpusAudioCache } from './corpus/audioCache';
import {
  CORPUS_BATCH_CONCURRENCY,
  CORPUS_PROGRESS_THROTTLE_MS,
  createThrottledUpdater,
  runBoundedPool
} from './corpus/asyncPool';
import {
  buildTextGridFromTemplate,
  composeCorpusStyleDocument,
  extractIpaPreview,
  extractItemStyleOverrides,
  extractSharedStyle,
  parseProjectFile,
  reconcileProjectWithScan,
  serializeProjectFile,
  sniffTierTemplateFromTextGrid
} from './corpus/projectCodec';
import {
  applyBatchDeleteTierToTemplate,
  applyBatchDeleteTierToTg,
  applyBatchInsertTierToTemplate,
  applyBatchInsertTierToTg,
  formatBatchDeleteTierToast,
  formatBatchInsertTierToast,
  resolveDefaultBatchTierName,
  type BatchDeleteTierSpec,
  type BatchInsertPosition,
  type BatchInsertTierSpec
} from './corpus/batchTierOps';
import {
  CORPUS_PROJECT_FILENAME,
  type CorpusAudioCacheEntry,
  type CorpusFileFingerprint,
  type CorpusItemRecord,
  type CorpusItemStatus,
  type CorpusItemStyleOverrides,
  type CorpusProjectState,
  type CorpusSharedStyle,
  type CorpusTierTemplateItem
} from './corpus/types';
import {
  corpusDraftManager,
  hasExternalFileConflict,
  type CorpusItemDraft
} from './corpus/draftManager';
import {
  deleteItemDraftRecovery,
  deleteProjectRecovery,
  getOriginalSnapshot,
  isRecoveryStorageDegraded,
  listOriginalSnapshots,
  listRecoveryProjects,
  loadProjectRecovery,
  probeRecoveryStorage,
  pruneRecoveryStorage,
  saveItemDraftRecovery,
  saveOriginalSnapshotOnce,
  saveProjectRecoveryMeta,
  shouldSkipRecovery,
  type ProjectRecoveryBundle,
  type RecoveryProjectMetaDelta,
  type RecoveryProjectRecord
} from './corpus/recoveryStore';
import {
  buildCorpusZipFromEntries,
  createMemoryCorpusAdapter,
  createWebFallbackCorpusAdapter,
  createWebFsaCorpusAdapterFromHandle,
  disposeCorpusAdapter,
  getCorpusAdapter,
  isWebDirectoryPickerSupported,
  openTauriCorpusAdapter,
  openWebFsaCorpusAdapter,
  type CorpusWorkspaceAdapter,
  type CorpusZipOverrideEntry
} from './corpus/workspaceAdapter';
import { createCorpusSample, createSample, type BuiltinSampleId } from './data/samples';
import { prefetchTrigraphCache, resetFontMeasureCache } from './layout/richText';
import type { EditorSelection } from './render/renderScoreSvg';
import {
  buildExportZipBytes,
  getBaseStem,
  loadExportPrefs,
  renderOffscreenExport,
  renderOffscreenPngBlob,
  triggerBlobDownload
} from './render/exporter';
import { cloneTier, formatQuote } from './store/historyModel';
import {
  registerBeforeHistoryNavigate,
  useEditorStore,
  type PendingAutoEditTarget,
  type TabRecord
} from './store/useEditorStore';
import { resolveF0RangeOverride } from './utils/f0Range';
import {
  dispatchRegisteredShortcut,
  isComposingEvent,
  isEditableTarget,
  matchesAnyShortcut,
  matchesShortcut,
  type ShortcutActionId,
  type ShortcutHandlerMap
} from './shortcuts/registry';
import { applyUiScaleToDom, stepCanvasScale, syncUiScaleViewportAttrs } from './utils/uiScale';
import {
  loadPersistedSession,
  savePersistedSession,
  type PersistedSessionTab
} from './utils/sessionPersistence';
import { Topbar, type ExportActionKind } from './components/Topbar';
import { RibbonContextProvider, type RibbonContextActions } from './components/RibbonBar';
import type {
  SplitEqualConfirmPayload,
  SplitEqualDialogState
} from './components/SplitEqualModal';
import { alignSplitBoundariesAcoustically } from './utils/acousticSplitClient';
import type {
  AcousticSegmentClass,
  SmartSplitGranularity
} from './utils/smartSplit';
import { TransportBar } from './components/TransportBar';
import { LegendDock } from './components/LegendDock';
import { CorpusSidebar, filterCorpusItems } from './components/CorpusSidebar';
import { CorpusNavBar } from './components/CorpusNavBar';
import {
  CorpusRecoveryBanner,
  formatCorpusRecoveryAnnouncement
} from './components/CorpusRecoveryBanner';
import { CloseIcon, UiIcon } from './components/Icons';
import { ModalShell } from './components/ModalShell';
import {
  ScoreStage,
  type ScoreStageHandle,
  type VadStageBannerInfo
} from './components/ScoreStage';
import { RightSidebar, type RightSidebarHandle } from './components/sidebar/RightSidebar';
import {
  VadPanel as RawVadPanel,
  type VadOpenOptions,
  type VadScopeMode
} from './components/sidebar/VadPanel';
import { findSmartTieBarSplit } from './components/useIpaIme';
import { IpaDock } from './components/IpaDock';
import { FindReplaceBar } from './components/FindReplaceBar';
import { StatusBar } from './components/StatusBar';
import {
  UnsavedDialog,
  type UnsavedCorpusDetail,
  type UnsavedDialogState,
  type UnsavedWindowTabEntry
} from './components/UnsavedDialog';
import {
  TabContextMenu,
  type TabContextMenuRequest
} from './components/TabContextMenu';
import type { BulkDropSelectionPayload } from './components/BulkDropModal';
import { GlobalContextMenu } from './components/GlobalContextMenu';
import { Toast } from './components/Toast';
import {
  BULK_DROP_MAX_INDIVIDUAL_TABS,
  PRAAT_SNIFF_PREFIX_BYTES,
  analyzeDropIntake,
  entriesFromDroppedPaths,
  entriesFromFiles,
  extractWebDropEntries,
  normalizeDropPathKey,
  sniffUnknownDropEntries,
  splitFileStemAndExt,
  type DropDirectoryCandidate,
  type DropInputEntry,
  type DropIntakePlan,
  type DropOpenUnit
} from './utils/dropIntake';
import { getRecoveryRawBytes, putRecoveryRawBytes } from './utils/recoveryRawCache';
import { scanTextGridQa } from './utils/qaDiagnostics';
import {
  ParseRecoveryBanner,
  formatParseRecoveryAnnouncement
} from './components/ParseRecoveryBanner';
import { RecoverySaveGuardModal } from './components/RecoverySaveGuardModal';
import type {
  BatchRepairItemStatus,
  CorpusBatchRepairItem,
  CorpusBatchRepairProgress
} from './components/CorpusBatchRepairModal';

const ExportModal = React.lazy(() =>
  import('./components/ExportModal').then((m) => ({ default: m.ExportModal }))
);
const PosterModal = React.lazy(() =>
  import('./components/PosterModal').then((m) => ({ default: m.PosterModal }))
);
const AboutModal = React.lazy(() =>
  import('./components/AboutModal').then((m) => ({ default: m.AboutModal }))
);
const ShortcutsModal = React.lazy(() =>
  import('./components/ShortcutsModal').then((m) => ({ default: m.ShortcutsModal }))
);
const PreferencesModal = React.lazy(() =>
  import('./components/PreferencesModal').then((m) => ({ default: m.PreferencesModal }))
);
const SplitEqualModal = React.lazy(() =>
  import('./components/SplitEqualModal').then((m) => ({ default: m.SplitEqualModal }))
);
const BulkDropModal = React.lazy(() =>
  import('./components/BulkDropModal').then((m) => ({ default: m.BulkDropModal }))
);
const OpenRepairModal = React.lazy(() =>
  import('./components/OpenRepairModal').then((m) => ({ default: m.OpenRepairModal }))
);
const UnrecoverableFileModal = React.lazy(() =>
  import('./components/OpenRepairModal').then((m) => ({ default: m.UnrecoverableFileModal }))
);
const CorpusBatchRepairModal = React.lazy(() =>
  import('./components/CorpusBatchRepairModal').then((m) => ({
    default: m.CorpusBatchRepairModal
  }))
);
import {
  cloneStyleDocument,
  createDefaultStyleDocument,
  hasAnyCustomStyle,
  hasCustomLayoutPrefs
} from './style/palettes';
import { propagateStylesOnTierChange, reconcileStyleDocument } from './style/reconcileStyle';
import {
  extractProjectFromSvgText,
  getStyleSidecarPath,
  parseStyleSidecar,
  serializeStyleSidecar
} from './style/styleCodec';
import type { ReconcileReport, StyleDocument } from './style/types';
import { PluginModalHost } from './components/PluginModalHost';
import { GlobalPluginIpaIme } from './components/GlobalPluginIpaIme';
import {
  clearPluginHostBridgeHooks,
  initializePluginHost,
  setPluginHostBridgeHooks,
  useModelProfileStore
} from './plugins';

const VadPanel = RawVadPanel as React.ComponentType<
  React.ComponentProps<typeof RawVadPanel> & {
    writeLockedReason?: string | null;
    extractIncomplete?: boolean;
  }
>;

const snapVadSegmentsZeroCrossing = rawSnapVadSegmentsZeroCrossing as unknown as (
  segments: ReadonlyArray<{ start: number; end: number }>,
  scopeStart: number,
  scopeEnd: number,
  snapFn: (t: number) => number | Promise<number>,
  minIntervalSecOrOpts?: number | { minIntervalSec?: number; signal?: AbortSignal }
) => Promise<Array<{ start: number; end: number }>>;

interface CorpusDiskProjectBaseline {
  tierTemplate: CorpusTierTemplateItem[];
  defaultSaveFormat: TextGridFormat;
  sharedStyle?: CorpusSharedStyle;
  itemStyles?: Record<string, CorpusItemStyleOverrides>;
}

function cloneCorpusDiskMeta(input: CorpusDiskProjectBaseline): CorpusDiskProjectBaseline {
  return {
    tierTemplate: input.tierTemplate.map((t) => ({ name: t.name, kind: t.kind })),
    defaultSaveFormat: input.defaultSaveFormat,
    ...(input.sharedStyle
      ? { sharedStyle: JSON.parse(JSON.stringify(input.sharedStyle)) as CorpusSharedStyle }
      : {}),
    ...(input.itemStyles
      ? {
          itemStyles: JSON.parse(JSON.stringify(input.itemStyles)) as Record<
            string,
            CorpusItemStyleOverrides
          >
        }
      : {})
  };
}

function resolveAlignedAudioOffset(
  tg: TextGrid | null | undefined,
  bufDuration: number,
  explicitOffset = 0
): number {
  if (Math.abs(explicitOffset) > 1e-9) return explicitOffset;
  if (!tg || !Number.isFinite(tg.xmin) || !Number.isFinite(tg.xmax)) return explicitOffset;
  const tgSpan = tg.xmax - tg.xmin;
  if (
    tgSpan > 0 &&
    tg.xmin > 0.001 &&
    bufDuration < tg.xmax - 0.05 &&
    Math.abs(bufDuration - tgSpan) <= Math.max(0.25, tgSpan * 0.05)
  ) {
    return tg.xmin;
  }
  return explicitOffset;
}

function isMultiObjectCollectionTab(tab: TabRecord): boolean {
  if (tab.kind === 'corpus') return false;
  return (
    (tab.collectionTgs?.length ?? 0) > 1 ||
    tab.sourceFormat === 'collectionText' ||
    tab.sourceFormat === 'collectionBinary' ||
    (tab.collectionSounds?.length ?? 0) > 0 ||
    tab.filename.trim().toLowerCase().endsWith('.collection')
  );
}

function buildCollectionItemsForSave(
  tab: TabRecord,
  st: ReturnType<typeof useEditorStore.getState>,
  opts?: { embedActiveAudioIfNoSounds?: AudioBuffer | null }
): CollectionItem[] {
  const isActive = tab.id === st.activeTabId;
  const activeTg = isActive ? st.tg : tab.tg;
  const colTgs = isActive ? st.collectionTgs : tab.collectionTgs;
  const activeIdx = isActive ? st.collectionActiveIdx : tab.collectionActiveIdx;
  const stem = getBaseStem(tab.filename);

  const items: CollectionItem[] =
    colTgs.length > 0
      ? colTgs.map((t, idx) => ({
          type: 'TextGrid',
          ...(idx === activeIdx ? activeTg : t)
        }))
      : [{ type: 'TextGrid', ...activeTg, name: activeTg.name || stem }];

  if (tab.collectionSounds && tab.collectionSounds.length > 0) {
    for (const snd of tab.collectionSounds) {
      items.push({ type: 'Sound', ...snd });
    }
  } else if (opts?.embedActiveAudioIfNoSounds) {
    const buf = opts.embedActiveAudioIfNoSounds;
    const channels: number[][] = [];
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      channels.push(Array.from(buf.getChannelData(ch)));
    }
    const audioOffset = isActive ? st.audioOffset : tab.audioOffset;
    const audioName = isActive ? st.audioName : tab.audioName;
    const dx = 1 / buf.sampleRate;
    items.push({
      type: 'Sound',
      name: getBaseStem(audioName || stem),
      xmin: audioOffset,
      xmax: audioOffset + buf.duration,
      nx: buf.length,
      dx,
      x1: audioOffset + 0.5 * dx,
      ny: buf.numberOfChannels,
      channels
    });
  }

  return items;
}

function remapInactiveCorpusItemStyleOnTierOp(
  sharedStyle: CorpusSharedStyle | undefined,
  itemOverride: CorpusItemStyleOverrides | undefined,
  prevTg: TextGrid | null,
  nextTg: TextGrid | null,
  tierMap: ReadonlyMap<number, number>
): CorpusItemStyleOverrides | undefined {
  if (!itemOverride) return undefined;
  if (prevTg && nextTg) {
    const composed = composeCorpusStyleDocument(sharedStyle, itemOverride);
    const synced = propagateStylesOnTierChange(composed, prevTg, nextTg, tierMap);
    return extractItemStyleOverrides(synced);
  }
  // Fallback when item has no disk TextGrid yet: remap tierIndex directly via tierMap
  const nextIntervals: CorpusItemStyleOverrides['intervalOverrides'] = [];
  const orphanIntervals: NonNullable<CorpusItemStyleOverrides['orphaned']>['intervals'] = [
    ...(itemOverride.orphaned?.intervals ?? [])
  ];
  for (const ov of itemOverride.intervalOverrides) {
    const mapped = tierMap.get(ov.tierIndex);
    if (mapped !== undefined) nextIntervals.push({ ...ov, tierIndex: mapped });
    else orphanIntervals.push(ov);
  }

  const nextBoundaries: CorpusItemStyleOverrides['boundaryOverrides'] = [];
  const orphanBoundaries: NonNullable<CorpusItemStyleOverrides['orphaned']>['boundaries'] = [
    ...(itemOverride.orphaned?.boundaries ?? [])
  ];
  for (const ov of itemOverride.boundaryOverrides) {
    if (ov.tierIndex === null) {
      nextBoundaries.push(ov);
      continue;
    }
    const mapped = tierMap.get(ov.tierIndex);
    if (mapped !== undefined) nextBoundaries.push({ ...ov, tierIndex: mapped });
    else orphanBoundaries.push(ov);
  }

  const nextPoints: CorpusItemStyleOverrides['pointOverrides'] = [];
  const orphanPoints: NonNullable<CorpusItemStyleOverrides['orphaned']>['points'] = [
    ...(itemOverride.orphaned?.points ?? [])
  ];
  for (const ov of itemOverride.pointOverrides) {
    const mapped = tierMap.get(ov.tierIndex);
    if (mapped !== undefined) nextPoints.push({ ...ov, tierIndex: mapped });
    else orphanPoints.push(ov);
  }

  const hasOrphans =
    orphanIntervals.length > 0 || orphanBoundaries.length > 0 || orphanPoints.length > 0;
  if (
    nextIntervals.length === 0 &&
    nextBoundaries.length === 0 &&
    nextPoints.length === 0 &&
    !hasOrphans
  ) {
    return undefined;
  }
  return {
    intervalOverrides: nextIntervals,
    boundaryOverrides: nextBoundaries,
    pointOverrides: nextPoints,
    ...(hasOrphans
      ? {
          orphaned: {
            intervals: orphanIntervals,
            boundaries: orphanBoundaries,
            points: orphanPoints
          }
        }
      : {})
  };
}

function isProtectedInputEditCombo(e: KeyboardEvent): boolean {
  const ctrl = e.ctrlKey || e.metaKey;
  const lower = e.key.toLowerCase();
  if (
    ctrl &&
    !e.altKey &&
    !e.shiftKey &&
    (lower === 'a' ||
      lower === 'c' ||
      lower === 'x' ||
      lower === 'v' ||
      lower === 'z' ||
      lower === 'y')
  ) {
    return true;
  }
  if (ctrl && !e.altKey && e.shiftKey && lower === 'z') {
    return true;
  }
  if (
    (ctrl || e.altKey) &&
    (e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight' ||
      e.key === 'Backspace' ||
      e.key === 'Delete' ||
      e.key === 'Home' ||
      e.key === 'End')
  ) {
    return true;
  }
  return false;
}

const INPUT_ALLOWED_GLOBAL_SHORTCUTS: ReadonlySet<ShortcutActionId> = new Set([
  'find-open',
  'replace-open'
]);

const MODAL_BLOCKED_GLOBAL_SHORTCUTS: readonly ShortcutActionId[] = [
  'find-open',
  'replace-open',
  'open-files',
  'open-audio',
  'save-file',
  'save-as',
  'corpus-save-all',
  'export-figure',
  'sidebar-toggle'
];

interface IncomingFilePayload {
  name: string;
  bytes: Uint8Array;
  path?: string | null;
}

interface PendingCorpusRecoveryInfo {
  bundle: ProjectRecoveryBundle;
  externalModifiedCount: number;
}

interface CorpusConflictModalState {
  tabId: string;
  projectId: string;
  itemId: string;
  tgRelPath: string;
  itemLabel: string;
  tg: TextGrid;
  format: TextGridFormat;
  draftUpdatedAt?: number;
  statusOverride?: CorpusItemStatus;
}

interface CorpusConfirmModalState {
  title: string;
  description: string;
  detail?: string;
  confirmLabel: string;
  confirmTone?: 'primary' | 'danger';
  onConfirm: () => Promise<void> | void;
}

type OpenRepairDecision =
  | { action: 'apply'; outcome: ParseOutcome; options: ParseOptions }
  | { action: 'readonly'; outcome: ParseOutcome; options: ParseOptions }
  | { action: 'cancel' };

type RepairModalState =
  | {
      dialogMode: 'open';
      filename: string;
      rawBytes: Uint8Array;
      outcome: ParseOutcome;
      parseOptions: ParseOptions;
      resolveDecision: (decision: OpenRepairDecision) => void;
    }
  | {
      dialogMode: 'inspect';
      filename: string;
      rawBytes: Uint8Array | null;
      outcome: ParseOutcome;
      parseOptions: ParseOptions;
      target:
        | { kind: 'tab'; tabId: string }
        | { kind: 'corpus-item'; tabId: string; itemId: string }
        | { kind: 'batch-item'; tabId: string; itemId: string; batchItemId: string };
    };

interface UnrecoverableModalState {
  filename: string;
  fileSizeBytes?: number;
  reason: string;
  rawHeadBytes?: Uint8Array | null;
}

type SaveGuardAction = 'cancel' | 'copy' | 'backup-overwrite' | 'direct-overwrite';

interface SaveGuardModalState {
  kind: 'single' | 'corpus';
  tabId: string;
  itemId?: string;
  filename: string;
  filePath?: string | null;
  recovery: DocumentRecoveryState;
  canBackupOverwrite: boolean;
  resolveAction: (action: SaveGuardAction) => void;
}

interface CorpusBatchRepairModalState {
  open: boolean;
  tabId: string;
  projectId: string;
  corpusName: string;
  phase: 'idle' | 'scanning' | 'ready' | 'repairing' | 'done';
  scanProgress?: CorpusBatchRepairProgress;
  repairProgress?: CorpusBatchRepairProgress;
  items: CorpusBatchRepairItem[];
  backupDirLabel: string;
}

function hasLossyOrEncodingRisk(outcome: ParseOutcome): boolean {
  if (outcome.hadEncodingReplacements) return true;
  return outcome.issues.some((iss) => iss.severity === 'heuristicLossy');
}

function buildDocumentRecoveryState(
  outcome: ParseOutcome,
  opts?: {
    rawBytesCacheKey?: string;
    parseOptions?: ParseOptions;
    readOnlyInspect?: boolean;
    saveGuard?: 'must-confirm-overwrite' | 'resolved';
  }
): DocumentRecoveryState | null {
  if (outcome.mode === 'strict' && outcome.issues.length === 0 && !outcome.hadEncodingReplacements) {
    return null;
  }
  const recoveryMode: Exclude<ParseMode, 'strict'> =
    outcome.mode === 'strict' ? 'compatible' : outcome.mode;
  return {
    mode: recoveryMode,
    detectedEncoding: outcome.detectedEncoding,
    encodingConfidence: outcome.encodingConfidence,
    hadEncodingReplacements: outcome.hadEncodingReplacements,
    strictError: outcome.strictError ?? null,
    issues: outcome.issues,
    originalBytesHash: outcome.originalBytesHash,
    saveGuard: opts?.saveGuard ?? 'must-confirm-overwrite',
    readOnlyInspect: Boolean(opts?.readOnlyInspect),
    rawBytesCacheKey: opts?.rawBytesCacheKey || undefined,
    parseOptions: opts?.parseOptions
  };
}

function classifyBatchRepairStatus(outcome: ParseOutcome): BatchRepairItemStatus | null {
  if (outcome.mode === 'strict' && outcome.issues.length === 0 && !outcome.hadEncodingReplacements) {
    return null;
  }
  if (outcome.hadEncodingReplacements || outcome.issues.some((iss) => iss.severity === 'heuristicLossy')) {
    return 'heuristicLossy';
  }
  if (outcome.issues.some((iss) => iss.severity === 'reviewable')) {
    return 'reviewable';
  }
  return 'autoFixable';
}

function formatRepairTimestampCompact(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes()
  )}${pad(d.getSeconds())}`;
}

function hasRecoveryMetaDelta(project: RecoveryProjectRecord | null | undefined): boolean {
  const delta = project?.metaDelta;
  if (!delta) return false;
  return Boolean(
    (delta.itemMeta && Object.keys(delta.itemMeta).length > 0) ||
      (delta.tierTemplate && delta.tierTemplate.length > 0) ||
      delta.defaultSaveFormat
  );
}

function formatConflictStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

const AUDIO_EXT_RE = /\.(wav|mp3|ogg|flac|m4a|aac|webm|opus)$/i;
const STYLE_SIDECAR_RE = /\.tgstyle\.json$/i;
const SVG_EXT_RE = /\.svg$/i;

function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function decodeUtf8(bytes: Uint8Array): string {
  const text = new TextDecoder('utf-8').decode(bytes);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function formatStyleReconcileNote(report: Pick<ReconcileReport, 'fuzzyMatches' | 'orphanedCount'>): string {
  const parts: string[] = [];
  if (report.fuzzyMatches > 0) {
    parts.push(`自动对账找回 ${report.fuzzyMatches} 处微调标注`);
  }
  if (report.orphanedCount > 0) {
    parts.push(`${report.orphanedCount} 处失配样式已暂存`);
  }
  return parts.join('，');
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function buildMergedCollectionStylesForTab(
  tab: TabRecord,
  st: ReturnType<typeof useEditorStore.getState>
): Record<number, StyleDocument> {
  const isActive = tab.id === st.activeTabId;
  const colTgs = isActive ? st.collectionTgs : tab.collectionTgs;
  const activeIdx = isActive ? st.collectionActiveIdx : tab.collectionActiveIdx;
  const activeStyle = isActive ? st.styleDoc : tab.styleDoc;
  const storedMap = isActive ? st.collectionItemStyles : tab.collectionItemStyles;
  const colHistories = isActive ? st.collectionHistories : tab.collectionHistories;
  const merged: Record<number, StyleDocument> = {};

  for (let i = 0; i < colTgs.length; i++) {
    if (storedMap && storedMap[i]) {
      merged[i] = cloneStyleDocument(storedMap[i]);
      continue;
    }
    const tl = colHistories?.[i];
    if (tl) {
      const snap = tl.cursor < 0 ? tl.baseline.snapshot : tl.entries[tl.cursor]?.snapshot;
      if (snap?.styleDoc) {
        merged[i] = cloneStyleDocument(snap.styleDoc);
        continue;
      }
    }
    merged[i] = createDefaultStyleDocument();
  }
  if (colTgs.length > 0 && activeIdx >= 0 && activeIdx < colTgs.length) {
    merged[activeIdx] = cloneStyleDocument(activeStyle);
  }
  return merged;
}

function serializeCollectionStyleSidecar(
  colTgs: readonly TextGrid[],
  itemStyles: Record<number, StyleDocument>,
  activeIdx: number,
  activeStyle: StyleDocument
): string {
  const primary = itemStyles[0] ?? itemStyles[activeIdx] ?? activeStyle;
  const baseObj = JSON.parse(serializeStyleSidecar(primary)) as Record<string, unknown>;
  baseObj.collectionStyles = colTgs.map((tgItem, idx) => ({
    index: idx,
    name: tgItem?.name ?? '',
    styleDoc: JSON.parse(
      serializeStyleSidecar(itemStyles[idx] ?? createDefaultStyleDocument())
    ) as Record<string, unknown>
  }));
  return JSON.stringify(baseObj, null, 2);
}

function parseStyleSidecarForTabPayload(
  rawText: string,
  activeTg: TextGrid,
  collectionTgs?: readonly TextGrid[],
  activeIdx = 0
): {
  ok: boolean;
  activeStyle: StyleDocument;
  collectionItemStyles?: Record<number, StyleDocument>;
  note: string;
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, activeStyle: createDefaultStyleDocument(), note: '' };
  }
  let rawObj: unknown;
  try {
    rawObj = JSON.parse(trimmed);
  } catch {
    return { ok: false, activeStyle: createDefaultStyleDocument(), note: '' };
  }
  if (!isPlainRecord(rawObj)) {
    return { ok: false, activeStyle: createDefaultStyleDocument(), note: '' };
  }

  const colTgs = collectionTgs ?? [];
  if (colTgs.length > 0 && (Array.isArray(rawObj.collectionStyles) || isPlainRecord(rawObj.collectionItemStyles))) {
    const reconciledMap: Record<number, StyleDocument> = {};
    const aggReport = { exactMatches: 0, fuzzyMatches: 0, orphanedCount: 0 };
    const usedIndices = new Set<number>();

    if (Array.isArray(rawObj.collectionStyles)) {
      rawObj.collectionStyles.forEach((entry, arrIdx) => {
        if (!isPlainRecord(entry)) return;
        const candidateDoc = isPlainRecord(entry.styleDoc)
          ? parseStyleSidecar(entry.styleDoc)
          : parseStyleSidecar(entry);
        if (!candidateDoc) return;
        let targetIdx =
          typeof entry.index === 'number' &&
          Number.isInteger(entry.index) &&
          entry.index >= 0 &&
          entry.index < colTgs.length
            ? entry.index
            : -1;
        const entryName = typeof entry.name === 'string' ? entry.name.trim() : '';
        if (targetIdx < 0 && entryName) {
          targetIdx = colTgs.findIndex(
            (t, idx) => !usedIndices.has(idx) && t.name.trim() === entryName
          );
        }
        if (targetIdx < 0 && arrIdx < colTgs.length && !usedIndices.has(arrIdx)) {
          targetIdx = arrIdx;
        }
        if (targetIdx < 0 || targetIdx >= colTgs.length) return;
        usedIndices.add(targetIdx);
        const { doc: rec, report } = reconcileStyleDocument(candidateDoc, colTgs[targetIdx]);
        reconciledMap[targetIdx] = rec;
        aggReport.exactMatches += report.exactMatches;
        aggReport.fuzzyMatches += report.fuzzyMatches;
        aggReport.orphanedCount += report.orphanedCount;
      });
    } else if (isPlainRecord(rawObj.collectionItemStyles)) {
      for (const [k, val] of Object.entries(rawObj.collectionItemStyles)) {
        const idx = Number(k);
        if (!Number.isInteger(idx) || idx < 0 || idx >= colTgs.length) continue;
        const candidateDoc = parseStyleSidecar(val);
        if (!candidateDoc) continue;
        usedIndices.add(idx);
        const { doc: rec, report } = reconcileStyleDocument(candidateDoc, colTgs[idx]);
        reconciledMap[idx] = rec;
        aggReport.exactMatches += report.exactMatches;
        aggReport.fuzzyMatches += report.fuzzyMatches;
        aggReport.orphanedCount += report.orphanedCount;
      }
    }

    if (usedIndices.size === 0) {
      const fallbackSingle = parseStyleSidecar(rawObj);
      if (!fallbackSingle) {
        return { ok: false, activeStyle: createDefaultStyleDocument(), note: '' };
      }
      const safeIdx = Math.max(0, Math.min(colTgs.length - 1, activeIdx));
      const { doc: rec, report } = reconcileStyleDocument(fallbackSingle, colTgs[safeIdx] ?? activeTg);
      return {
        ok: true,
        activeStyle: rec,
        collectionItemStyles: { [safeIdx]: rec },
        note: formatStyleReconcileNote(report)
      };
    }

    for (let i = 0; i < colTgs.length; i++) {
      if (!reconciledMap[i]) {
        reconciledMap[i] = createDefaultStyleDocument();
      }
    }
    const safeIdx = Math.max(0, Math.min(colTgs.length - 1, activeIdx));
    return {
      ok: true,
      activeStyle: reconciledMap[safeIdx] ?? createDefaultStyleDocument(),
      collectionItemStyles: reconciledMap,
      note: formatStyleReconcileNote(aggReport)
    };
  }

  const parsedSingle = parseStyleSidecar(rawObj);
  if (!parsedSingle) {
    return { ok: false, activeStyle: createDefaultStyleDocument(), note: '' };
  }
  const targetTg = colTgs.length > 0 ? (colTgs[activeIdx] ?? activeTg) : activeTg;
  const { doc: reconciled, report } = reconcileStyleDocument(parsedSingle, targetTg);
  return {
    ok: true,
    activeStyle: reconciled,
    ...(colTgs.length > 0 ? { collectionItemStyles: { [activeIdx]: reconciled } } : {}),
    note: formatStyleReconcileNote(report)
  };
}

const TEXT_LIKE_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password']);

function tryInsertIpaIntoPlainEditableElement(
  el: Element | null,
  sym: string,
  isTieBar = false
): 'inserted' | 'blocked-readonly' | 'not-applicable' {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
    return 'not-applicable';
  }
  if (el.classList.contains('inline-editor') || el.closest('.inline-editor')) {
    return 'not-applicable';
  }
  if (el instanceof HTMLInputElement) {
    const inputType = (el.type || 'text').toLowerCase();
    if (!TEXT_LIKE_INPUT_TYPES.has(inputType)) {
      return 'not-applicable';
    }
  }
  if (el.disabled || el.readOnly) {
    return 'blocked-readonly';
  }

  const curVal = el.value ?? '';
  const start = el.selectionStart ?? curVal.length;
  const end = el.selectionEnd ?? curVal.length;
  let nextVal = '';
  let nextCaret = start + sym.length;
  if (isTieBar && start === end) {
    const split = findSmartTieBarSplit(curVal.slice(0, start));
    if (split) {
      nextVal = curVal.slice(0, split.splitAt) + sym + curVal.slice(split.splitAt);
      nextCaret = start + sym.length;
    } else {
      nextVal = curVal.slice(0, start) + sym + curVal.slice(end);
    }
  } else {
    nextVal = curVal.slice(0, start) + sym + curVal.slice(end);
  }

  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const nativeValueSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (nativeValueSetter) {
    nativeValueSetter.call(el, nextVal);
  } else {
    el.value = nextVal;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
  try {
    el.setSelectionRange(nextCaret, nextCaret);
  } catch {
    // ignore selection range errors on specialized input types
  }
  return 'inserted';
}

function getPathBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function inferTextGridFormat(sourceFormat?: string): TextGridFormat {
  const s = (sourceFormat || '').toLowerCase();
  if (s.includes('bin')) return 'binary';
  if (s.includes('chrono')) return 'chronological';
  if (s.includes('short')) return 'shortText';
  return 'longText';
}

export function App() {
  const isDesktop = isTauriRuntime();

  const tgInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const corpusDirInputRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<ScoreStageHandle>(null);
  const sidebarRef = useRef<RightSidebarHandle>(null);
  const playerRef = useRef<AudioPlayer | null>(null);
  const dragDepthRef = useRef(0);
  const quickExportBusyRef = useRef(false);
  const audioLoadSeqRef = useRef<Map<string, number>>(new Map());
  const tabAudioDecodeSeqRef = useRef<Map<string, number>>(new Map());
  const corpusLoadSeqRef = useRef<Map<string, number>>(new Map());
  const autoReadOnlyByParseErrorRef = useRef(false);
  const corpusPreloadTimerRef = useRef<number | null>(null);
  const corpusAutoSaveTimerRef = useRef<number | null>(null);
  const corpusRecoveryTimerRef = useRef<number | null>(null);
  const corpusProjectSaveTimersRef = useRef<Map<string, number>>(new Map());
  const corpusAudioInflightRef = useRef<Map<string, Promise<CorpusAudioCacheEntry | null>>>(new Map());
  const corpusDiskItemsRef = useRef<Map<string, Record<string, CorpusItemRecord>>>(new Map());
  const corpusDiskMetaRef = useRef<Map<string, CorpusDiskProjectBaseline>>(new Map());
  const corpusBaseFpRef = useRef<
    Map<string, Map<string, { fingerprint: CorpusFileFingerprint | null; hadDiskTextGrid: boolean }>>
  >(new Map());
  const corpusSaveLockRef = useRef<Set<string>>(new Set());
  const corpusSnapshotSessionRef = useRef<Set<string>>(new Set());
  const sessionRestoredRef = useRef(false);
  const sessionSaveTimerRef = useRef<number | null>(null);

  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [unsavedDialog, setUnsavedDialog] = useState<UnsavedDialogState>(null);
  const [unsavedBusy, setUnsavedBusy] = useState(false);
  const [tabCtxMenu, setTabCtxMenu] = useState<TabContextMenuRequest | null>(null);
  const [bulkDropPlan, setBulkDropPlan] = useState<DropIntakePlan | null>(null);
  const [bulkDropBusy, setBulkDropBusy] = useState(false);
  const bulkDropPreloadedBytesRef = useRef<Map<string, Uint8Array>>(new Map());
  const [exportingCorpusZip, setExportingCorpusZip] = useState(false);
  const [splitModalState, setSplitModalState] = useState<SplitEqualDialogState | null>(null);
  const splitModalOwnerRef = useRef<{
    tabId: string;
    corpusEntryId: string | null;
    collectionActiveIdx: number;
  } | null>(null);
  const splitModalRunSeqRef = useRef(0);

  const [corpusSaveProgress, setCorpusSaveProgress] = useState<{ done: number; total: number } | null>(null);
  const [corpusPendingRecoveries, setCorpusPendingRecoveries] = useState<
    Record<string, PendingCorpusRecoveryInfo>
  >({});
  const [orphanRecoveryProjects, setOrphanRecoveryProjects] = useState<RecoveryProjectRecord[]>([]);
  const [corpusBackupTimes, setCorpusBackupTimes] = useState<Record<string, Record<string, number>>>({});
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [corpusConflictModal, setCorpusConflictModal] = useState<CorpusConflictModalState | null>(null);
  const [corpusConflictBusy, setCorpusConflictBusy] = useState(false);
  const [corpusConfirmModal, setCorpusConfirmModal] = useState<CorpusConfirmModalState | null>(null);
  const [corpusConfirmBusy, setCorpusConfirmBusy] = useState(false);

  const [repairModal, setRepairModal] = useState<RepairModalState | null>(null);
  const [repairModalReparsing, setRepairModalReparsing] = useState(false);
  const [repairModalBusy, setRepairModalBusy] = useState(false);
  const [unrecoverableModal, setUnrecoverableModal] = useState<UnrecoverableModalState | null>(null);
  const [saveGuardModal, setSaveGuardModal] = useState<SaveGuardModalState | null>(null);
  const [saveGuardBusy, setSaveGuardBusy] = useState(false);
  const [batchRepairModal, setBatchRepairModal] = useState<CorpusBatchRepairModalState | null>(null);
  const [dismissedRecoveryBannerKeys, setDismissedRecoveryBannerKeys] = useState<Set<string>>(
    () => new Set()
  );

  const repairReparseSeqRef = useRef(0);
  const batchRepairRunSeqRef = useRef(0);
  const batchRawBytesRef = useRef<Map<string, Uint8Array>>(new Map());

  const smartSplitUseAcoustic = useEditorStore((s) => s.smartSplitUseAcoustic);
  const setSmartSplitUseAcoustic = useEditorStore((s) => s.setSmartSplitUseAcoustic);
  const corpusAutoSave = useEditorStore((s) => s.corpusAutoSave);
  const setCorpusAutoSave = useEditorStore((s) => s.setCorpusAutoSave);

  const unsavedDialogRef = useRef<UnsavedDialogState>(null);
  unsavedDialogRef.current = unsavedDialog;
  const unsavedBusyRef = useRef(false);
  unsavedBusyRef.current = unsavedBusy;
  const tabCtxMenuRef = useRef<TabContextMenuRequest | null>(null);
  tabCtxMenuRef.current = tabCtxMenu;
  const bulkDropPlanRef = useRef<DropIntakePlan | null>(null);
  bulkDropPlanRef.current = bulkDropPlan;
  const bulkDropBusyRef = useRef(false);
  bulkDropBusyRef.current = bulkDropBusy;
  const corpusConflictModalRef = useRef<CorpusConflictModalState | null>(null);
  corpusConflictModalRef.current = corpusConflictModal;
  const corpusConfirmModalRef = useRef<CorpusConfirmModalState | null>(null);
  corpusConfirmModalRef.current = corpusConfirmModal;
  const repairModalRef = useRef<RepairModalState | null>(null);
  repairModalRef.current = repairModal;
  const unrecoverableModalRef = useRef<UnrecoverableModalState | null>(null);
  unrecoverableModalRef.current = unrecoverableModal;
  const saveGuardModalRef = useRef<SaveGuardModalState | null>(null);
  saveGuardModalRef.current = saveGuardModal;
  const batchRepairModalRef = useRef<CorpusBatchRepairModalState | null>(null);
  batchRepairModalRef.current = batchRepairModal;

  const requestOpenRepairDecision = useCallback(
    (
      filename: string,
      rawBytes: Uint8Array,
      outcome: ParseOutcome,
      parseOptions: ParseOptions
    ): Promise<OpenRepairDecision> =>
      new Promise((resolveDecision) => {
        setRepairModalReparsing(false);
        setRepairModalBusy(false);
        setRepairModal({
          dialogMode: 'open',
          filename,
          rawBytes,
          outcome,
          parseOptions,
          resolveDecision
        });
      }),
    []
  );

  const requestSaveGuardDecision = useCallback(
    (
      params: Omit<SaveGuardModalState, 'resolveAction'>
    ): Promise<SaveGuardAction> =>
      new Promise((resolveAction) => {
        setSaveGuardBusy(false);
        setSaveGuardModal({
          ...params,
          resolveAction
        });
      }),
    []
  );

  const tabs = useEditorStore((s) => s.tabs);
  const activeTabId = useEditorStore((s) => s.activeTabId);
  const activeTg = useEditorStore((s) => s.tg);
  const activeFilename = useEditorStore((s) => s.filename);
  const activeRecoveryState = useEditorStore((s) => s.recoveryState);
  const isDirty = useEditorStore((s) => s.isDirty);
  const docVersion = useEditorStore((s) => s.docVersion);
  const showCorpusStatusMarks = useEditorStore((s) => s.showCorpusStatusMarks);
  const restoreSessionOnStartup = useEditorStore((s) => s.restoreSessionOnStartup);
  const activeTab = useMemo(() => tabs.find((t) => t.id === activeTabId) ?? null, [tabs, activeTabId]);
  const activeCorpus = activeTab?.kind === 'corpus' ? (activeTab.corpus ?? null) : null;

  const activeCorpusNav = useMemo(() => {
    if (!activeCorpus) return null;
    const effectiveStatus = showCorpusStatusMarks ? activeCorpus.filter.status : 'all';
    const hasActiveFilter = Boolean(activeCorpus.filter.query.trim()) || effectiveStatus !== 'all';
    const filtered = filterCorpusItems(
      activeCorpus.items,
      activeCorpus.filter,
      !showCorpusStatusMarks
    );
    const filteredCount = filtered.length;
    const list = hasActiveFilter ? filtered : activeCorpus.items;
    const idx = activeCorpus.activeItemId
      ? list.findIndex((it) => it.id === activeCorpus.activeItemId)
      : -1;
    const isOutsideFilter = hasActiveFilter && filteredCount > 0 && idx === -1;
    return {
      currentIndex: idx,
      totalCount: list.length,
      filteredCount,
      hasActiveFilter,
      isOutsideFilter,
      canPrev: idx > 0,
      canNext: list.length > 0 && (idx === -1 || idx < list.length - 1)
    };
  }, [activeCorpus, showCorpusStatusMarks]);

  const setDocument = useEditorStore((s) => s.setDocument);
  const markSaved = useEditorStore((s) => s.markSaved);
  const markTabSaved = useEditorStore((s) => s.markTabSaved);
  const setAudioMetaForTab = useEditorStore((s) => s.setAudioMetaForTab);
  const setPlaybackTime = useEditorStore((s) => s.setPlaybackTime);
  const setPlaying = useEditorStore((s) => s.setPlaying);
  const setRateStore = useEditorStore((s) => s.setRate);
  const setVolumeStore = useEditorStore((s) => s.setVolume);
  const setExportOpen = useEditorStore((s) => s.setExportOpen);
  const setPosterOpen = useEditorStore((s) => s.setPosterOpen);
  const exportOpen = useEditorStore((s) => s.exportOpen);
  const posterOpen = useEditorStore((s) => s.posterOpen);
  const aboutOpen = useEditorStore((s) => s.aboutOpen);
  const shortcutsOpen = useEditorStore((s) => s.shortcutsOpen);
  const preferencesOpen = useEditorStore((s) => s.preferencesOpen);
  const activeTabIdForLru = useEditorStore((s) => s.activeTabId);
  const showToast = useEditorStore((s) => s.showToast);
  const posterEverOpenedRef = useRef(false);
  if (posterOpen) {
    posterEverOpenedRef.current = true;
  }

  // Initialize Web Audio controller once (with persisted volume).
  // High-frequency 60–120 Hz playback clock updates go exclusively through the
  // isolated playbackClock channel instead of fanning out to all Zustand selectors;
  // final clock position is committed back to store when playback pauses/stops.
  if (!playerRef.current) {
    playerRef.current = new AudioPlayer(
      {
        onTimeUpdate: (t, showPlayhead) => setPlaybackClock(t, showPlayhead),
        onPlayingChange: (playing) => {
          setPlaying(playing);
          if (!playing) {
            const ck = getPlaybackClock();
            setPlaybackTime(ck.currentTime, ck.showPlayhead);
          }
        }
      },
      useEditorStore.getState().volume
    );
  }

  // Protect the active tab's decoded AudioBuffer from bounded LRU eviction
  useEffect(() => {
    setActiveTabAudioProtection(activeTabIdForLru);
  }, [activeTabIdForLru]);

  // Surface Mode A on-demand built-in NN weight download progress / offline import fallback
  useEffect(() => {
    let lastMirrorToastAt = 0;
    return subscribeNnWeightDownloadProgress((p) => {
      if (p.phase === 'downloading') {
        const now = Date.now();
        if (now - lastMirrorToastAt > 1200 || (p.mirrorIndex ?? 0) === 0) {
          lastMirrorToastAt = now;
          showToast(p.message);
        }
      } else if (p.phase === 'ready') {
        showToast(p.message);
      } else if (p.phase === 'error') {
        showToast(p.message, true, {
          label: '手动导入 .tgnn',
          onClick: () => {
            void pickAndInstallManualNnWeights(p.kind).then((ok) => {
              if (ok) {
                showToast('已成功从本地导入并激活内置神经网络模型');
              }
            });
          }
        });
      }
    });
  }, [showToast]);

  // Sync loop, rate, and volume settings from store into AudioPlayer
  const loop = useEditorStore((s) => s.loop);
  const rate = useEditorStore((s) => s.rate);
  const volume = useEditorStore((s) => s.volume);
  useEffect(() => {
    playerRef.current?.setLoop(loop);
  }, [loop]);
  useEffect(() => {
    playerRef.current?.setRate(rate);
  }, [rate]);
  useEffect(() => {
    playerRef.current?.setVolume(volume);
  }, [volume]);

  // Initialize Plugin Host once on mount
  useEffect(() => {
    void initializePluginHost();
  }, []);

  // Apply persisted global UI scale (75%–200%) & responsive logical viewport guards
  const uiScale = useEditorStore((s) => s.uiScale);
  useEffect(() => {
    applyUiScaleToDom(uiScale);
    const onResize = () => syncUiScaleViewportAttrs(uiScale);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, [uiScale]);

  // Stop playback cleanly when switching between objects inside a Collection
  const collectionActiveIdx = useEditorStore((s) => s.collectionActiveIdx);
  useEffect(() => {
    playerRef.current?.stop(false);
  }, [collectionActiveIdx]);

  const makeRevealAction = useCallback(
    (savedPath: string) => ({
      label: '打开所在文件夹',
      onClick: () => {
        void getPlatformBridge()
          .revealInExplorer(savedPath)
          .catch(() => {
            useEditorStore.getState().showToast('无法打开所在文件夹', true);
          });
      }
    }),
    []
  );

  const flushActiveEdits = useCallback(() => {
    stageRef.current?.flushInlineEdit();
    sidebarRef.current?.flushDraft();
  }, []);

  useEffect(() => {
    registerBeforeHistoryNavigate(flushActiveEdits);
    return () => registerBeforeHistoryNavigate(null);
  }, [flushActiveEdits]);

  const releaseAudioSessionResources = useCallback((sessionId: number) => {
    stageRef.current?.pruneSpecCacheForSession(sessionId);
    if (posterEverOpenedRef.current) {
      void import('./render/poster/polarSpectrogram')
        .then((m) => m.prunePolarSpecCacheForSession(sessionId))
        .catch(() => {});
    }
    invalidateVadCache(sessionId);
    void getPlatformBridge()
      .removeAudioSession(sessionId)
      .catch(() => {});
  }, []);

  useEffect(() => {
    corpusAudioCache.setOnEvict((sessionId) => {
      releaseAudioSessionResources(sessionId);
    });
    return () => {
      corpusAudioCache.setOnEvict(null);
    };
  }, [releaseAudioSessionResources]);

  useEffect(() => {
    const input = corpusDirInputRef.current;
    if (input) {
      input.setAttribute('webkitdirectory', '');
      input.setAttribute('directory', '');
    }
    return () => {
      if (corpusAutoSaveTimerRef.current !== null) {
        window.clearTimeout(corpusAutoSaveTimerRef.current);
      }
      if (corpusRecoveryTimerRef.current !== null) {
        window.clearTimeout(corpusRecoveryTimerRef.current);
      }
      if (corpusPreloadTimerRef.current !== null) {
        window.clearTimeout(corpusPreloadTimerRef.current);
      }
      for (const timer of corpusProjectSaveTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      corpusProjectSaveTimersRef.current.clear();
      if (sessionSaveTimerRef.current !== null) {
        window.clearTimeout(sessionSaveTimerRef.current);
        sessionSaveTimerRef.current = null;
      }
      playerRef.current?.dispose();
    };
  }, []);

  const getItemBaseInfo = useCallback(
    (
      projectId: string,
      itemId: string
    ): { fingerprint: CorpusFileFingerprint | null; hadDiskTextGrid: boolean } => {
      const map = corpusBaseFpRef.current.get(projectId);
      const hit = map?.get(itemId);
      if (hit) return hit;
      const diskItem = corpusDiskItemsRef.current.get(projectId)?.[itemId];
      return {
        fingerprint: diskItem?.baseFingerprint ?? null,
        hadDiskTextGrid: Boolean(diskItem?.hasTextGrid)
      };
    },
    []
  );

  const setItemBaseInfo = useCallback(
    (
      projectId: string,
      itemId: string,
      fingerprint: CorpusFileFingerprint | null,
      hadDiskTextGrid: boolean
    ) => {
      let map = corpusBaseFpRef.current.get(projectId);
      if (!map) {
        map = new Map();
        corpusBaseFpRef.current.set(projectId, map);
      }
      map.set(itemId, { fingerprint, hadDiskTextGrid });
    },
    []
  );

  const syncCorpusUnsavedToStore = useCallback((tabId: string) => {
    const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
    if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
    const projectId = tab.corpus.projectId;
    const adapter = getCorpusAdapter(projectId);
    const unsavedItemIds = corpusDraftManager.getUnsavedItemIds(projectId);
    const projectIndexDirty = corpusDraftManager.isProjectIndexDirty(projectId);
    const dirtyCount = tab.corpus.writable
      ? unsavedItemIds.length
      : Math.max(unsavedItemIds.length, adapter?.getPendingExportCount() ?? 0);
    useEditorStore.getState().syncCorpusUnsavedState(
      {
        unsavedItemIds,
        projectIndexDirty,
        dirtyCount,
        recoveryDegraded: isRecoveryStorageDegraded()
      },
      tabId
    );
  }, []);

  const buildCorpusProjectMetaDelta = useCallback(
    (corpus: CorpusProjectState): RecoveryProjectMetaDelta | undefined => {
      const diskMap = corpusDiskItemsRef.current.get(corpus.projectId);
      const diskMeta = corpusDiskMetaRef.current.get(corpus.projectId);
      const itemMeta: NonNullable<RecoveryProjectMetaDelta['itemMeta']> = {};
      if (diskMap) {
        for (const it of corpus.items) {
          const base = diskMap[it.id];
          if (!base) continue;
          if (base.status !== it.status || base.note !== it.note || base.ipaPreview !== it.ipaPreview) {
            itemMeta[it.id] = {
              status: it.status,
              note: it.note,
              ipaPreview: it.ipaPreview,
              label: it.label,
              updatedAt: it.updatedAt
            };
          }
        }
      }
      const templateChanged = Boolean(
        diskMeta && JSON.stringify(corpus.tierTemplate) !== JSON.stringify(diskMeta.tierTemplate)
      );
      const formatChanged = Boolean(
        diskMeta && corpus.defaultSaveFormat !== diskMeta.defaultSaveFormat
      );
      const hasItems = Object.keys(itemMeta).length > 0;
      if (
        !hasItems &&
        !templateChanged &&
        !formatChanged &&
        !corpusDraftManager.isProjectIndexDirty(corpus.projectId)
      ) {
        return undefined;
      }
      return {
        activeItemId: corpus.activeItemId,
        ...(templateChanged
          ? { tierTemplate: corpus.tierTemplate.map((t) => ({ name: t.name, kind: t.kind })) }
          : {}),
        ...(formatChanged ? { defaultSaveFormat: corpus.defaultSaveFormat } : {}),
        ...(hasItems ? { itemMeta } : {})
      };
    },
    []
  );

  const persistRecoveryForProjectMeta = useCallback(
    async (tabId: string) => {
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;
      if (shouldSkipRecovery(corpus.rootKey)) return;
      const adapter = getCorpusAdapter(corpus.projectId);
      const draftCount = corpusDraftManager.getDirtyCount(corpus.projectId);
      const metaDelta = buildCorpusProjectMetaDelta(corpus);
      if (draftCount === 0 && !metaDelta) {
        await deleteProjectRecovery(corpus.rootKey);
        return;
      }
      await saveProjectRecoveryMeta({
        projectKey: corpus.rootKey,
        projectName: corpus.projectName,
        mode: adapter?.mode ?? (corpus.writable ? 'tauri' : 'web-fallback'),
        nativeDirPath: adapter?.nativeDirPath,
        draftCount,
        metaDelta
      });
    },
    [buildCorpusProjectMetaDelta]
  );

  const syncActiveCorpusStyleToProject = useCallback((tabId: string): boolean => {
    const st = useEditorStore.getState();
    const tab = st.tabs.find((t) => t.id === tabId);
    const corpus = tab?.kind === 'corpus' ? tab.corpus : undefined;
    const itemId = corpus?.activeItemId ?? null;
    if (!tab || !corpus || !itemId) return false;

    const styleDoc = tabId === st.activeTabId ? st.styleDoc : tab.styleDoc;
    const nextShared = extractSharedStyle(styleDoc);
    const nextItemOv = extractItemStyleOverrides(styleDoc);
    const prevShared = corpus.sharedStyle;
    const prevItemStyles = corpus.itemStyles;
    const prevItemOv = prevItemStyles?.[itemId];

    const sharedChanged =
      JSON.stringify(prevShared ?? null) !== JSON.stringify(nextShared ?? null);
    const itemChanged =
      JSON.stringify(prevItemOv ?? null) !== JSON.stringify(nextItemOv ?? null);
    if (!sharedChanged && !itemChanged) return false;

    let nextItemStyles = prevItemStyles;
    if (itemChanged) {
      const copy = { ...(prevItemStyles ?? {}) };
      if (nextItemOv) {
        copy[itemId] = nextItemOv;
      } else {
        delete copy[itemId];
      }
      nextItemStyles = Object.keys(copy).length > 0 ? copy : undefined;
    }

    useEditorStore.getState().setCorpusStyleData(
      {
        sharedStyle: nextShared,
        itemStyles: nextItemStyles
      },
      tabId
    );
    corpusDraftManager.setProjectIndexDirty(corpus.projectId, true);
    return true;
  }, []);

  const stageCorpusItem = useCallback(
    (
      tabId: string,
      opts?: {
        forceStage?: boolean;
        statusOverride?: CorpusItemStatus;
        flushRecoveryNow?: boolean;
        markProjectIndexDirty?: boolean;
      }
    ): CorpusItemDraft | null => {
      syncActiveCorpusStyleToProject(tabId);
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === tabId);
      const corpus = tab?.kind === 'corpus' ? tab.corpus : undefined;
      const itemId = corpus?.activeItemId ?? null;
      if (!tab || !corpus || !itemId) return null;
      const item = corpus.itemMap[itemId];
      if (!item || item.parseError) return null;

      const projectId = corpus.projectId;
      const tg = tabId === st.activeTabId ? st.tg : tab.tg;
      const isTgDirty = tabId === st.activeTabId ? st.isDirty : tab.isDirty;
      const existingDraft = corpusDraftManager.getDraft(projectId, itemId);
      const diskBaseItem = corpusDiskItemsRef.current.get(projectId)?.[itemId];
      const nextStatus = opts?.statusOverride ?? existingDraft?.statusOverride ?? item.status;
      const statusChanged = Boolean(diskBaseItem && nextStatus !== diskBaseItem.status);
      const noteChanged = Boolean(diskBaseItem && item.note !== diskBaseItem.note);
      const hasMetaOverride = statusChanged || noteChanged || Boolean(opts?.forceStage);

      const preview = extractIpaPreview(tg, corpus.options.targetTierIndex);
      if (
        item.ipaPreview !== preview ||
        (opts?.statusOverride !== undefined && opts.statusOverride !== item.status)
      ) {
        useEditorStore.getState().updateCorpusItemMeta(
          itemId,
          {
            ipaPreview: preview,
            ...(opts?.statusOverride !== undefined ? { status: opts.statusOverride } : {})
          },
          tabId
        );
      }

      if (opts?.markProjectIndexDirty) {
        corpusDraftManager.setProjectIndexDirty(projectId, true);
      }

      if (!isTgDirty && !hasMetaOverride) {
        const hadDraft = corpusDraftManager.hasDraft(projectId, itemId);
        corpusDraftManager.syncDraftWithDirtyState(projectId, itemId, {
          isTgDirty: false,
          hasMetaOverride: false
        });
        syncCorpusUnsavedToStore(tabId);
        if (hadDraft && !shouldSkipRecovery(corpus.rootKey)) {
          void deleteItemDraftRecovery(corpus.rootKey, itemId);
        }
        return null;
      }

      const baseInfo = getItemBaseInfo(projectId, itemId);
      const draft: CorpusItemDraft = {
        itemId,
        tgRelPath: item.tgRelPath,
        tg,
        format: tab.currentFileFormat || corpus.defaultSaveFormat || 'longText',
        baseFingerprint: existingDraft?.baseFingerprint ?? baseInfo.fingerprint,
        hadDiskTextGrid: existingDraft?.hadDiskTextGrid ?? baseInfo.hadDiskTextGrid,
        ipaPreview: preview,
        statusOverride: statusChanged || opts?.statusOverride !== undefined ? nextStatus : undefined,
        noteOverride: noteChanged ? item.note : undefined,
        updatedAt: Date.now()
      };

      corpusDraftManager.setDraft(projectId, draft);
      syncCorpusUnsavedToStore(tabId);

      if (opts?.flushRecoveryNow && !shouldSkipRecovery(corpus.rootKey)) {
        const adapter = getCorpusAdapter(projectId);
        const latestCorpus = useEditorStore.getState().tabs.find((t) => t.id === tabId)?.corpus ?? corpus;
        void saveItemDraftRecovery(
          {
            projectKey: corpus.rootKey,
            itemId: draft.itemId,
            tgRelPath: draft.tgRelPath,
            tg: draft.tg,
            format: draft.format,
            baseFingerprint: draft.baseFingerprint,
            hadDiskTextGrid: draft.hadDiskTextGrid,
            ipaPreview: draft.ipaPreview,
            statusOverride: draft.statusOverride,
            noteOverride: draft.noteOverride,
            updatedAt: draft.updatedAt
          },
          {
            projectName: latestCorpus.projectName,
            mode: adapter?.mode ?? (latestCorpus.writable ? 'tauri' : 'web-fallback'),
            nativeDirPath: adapter?.nativeDirPath,
            metaDelta: buildCorpusProjectMetaDelta(latestCorpus)
          }
        );
      }

      return draft;
    },
    [
      buildCorpusProjectMetaDelta,
      getItemBaseInfo,
      syncActiveCorpusStyleToProject,
      syncCorpusUnsavedToStore
    ]
  );

  const flushAllPendingRecovery = useCallback(() => {
    if (corpusRecoveryTimerRef.current !== null) {
      window.clearTimeout(corpusRecoveryTimerRef.current);
      corpusRecoveryTimerRef.current = null;
    }
    const st = useEditorStore.getState();
    for (const tab of st.tabs) {
      if (tab.kind !== 'corpus' || !tab.corpus) continue;
      if (shouldSkipRecovery(tab.corpus.rootKey)) continue;
      if (tab.corpus.activeItemId) {
        stageCorpusItem(tab.id, { flushRecoveryNow: true });
      }
      if (corpusDraftManager.isProjectIndexDirty(tab.corpus.projectId)) {
        void persistRecoveryForProjectMeta(tab.id);
      }
    }
  }, [persistRecoveryForProjectMeta, stageCorpusItem]);

  const ensureOriginalSnapshotBackup = useCallback(
    async (
      corpus: CorpusProjectState,
      adapter: CorpusWorkspaceAdapter,
      itemId: string,
      tgRelPath: string,
      baseFingerprint: CorpusFileFingerprint | null,
      onBackupRecorded?: (backedUpItemId: string, backedUpAt: number) => void
    ) => {
      if (shouldSkipRecovery(corpus.rootKey)) return;
      const sessionKey = `${corpus.rootKey}::${itemId}`;
      if (corpusSnapshotSessionRef.current.has(sessionKey)) return;
      corpusSnapshotSessionRef.current.add(sessionKey);
      try {
        const origBytes = await adapter.readFileIfExists(tgRelPath);
        if (!origBytes || origBytes.length === 0) return;
        const now = Date.now();
        const saved = await saveOriginalSnapshotOnce({
          projectKey: corpus.rootKey,
          itemId,
          tgRelPath,
          bytes: origBytes,
          fingerprint: baseFingerprint,
          updatedAt: now
        });
        if (saved) {
          if (onBackupRecorded) {
            onBackupRecorded(itemId, now);
          } else {
            setCorpusBackupTimes((prev) => ({
              ...prev,
              [corpus.projectId]: {
                ...(prev[corpus.projectId] ?? {}),
                [itemId]: now
              }
            }));
          }
        }
      } catch {
        // 备份失败不阻塞写盘
      }
    },
    []
  );

  const persistDiskProjectIndex = useCallback(
    async (
      tabId: string,
      opts?: { commitAllMeta?: boolean }
    ): Promise<boolean> => {
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return true;
      const corpus = tab.corpus;
      if (!corpus.writable) return true;
      const adapter = getCorpusAdapter(corpus.projectId);
      if (!adapter) return false;

      const diskMap = corpusDiskItemsRef.current.get(corpus.projectId) ?? {};
      const unsavedIds = new Set(corpusDraftManager.getUnsavedItemIds(corpus.projectId));

      // 单条保存时只合并已落盘词条元数据；仍在暂存区的词条沿用磁盘基线元数据，避免索引与磁盘 TextGrid 脱节
      const mergedItems: CorpusItemRecord[] = corpus.items.map((item) => {
        if (!opts?.commitAllMeta && unsavedIds.has(item.id) && diskMap[item.id]) {
          return diskMap[item.id];
        }
        return item;
      });
      const mergedItemMap: Record<string, CorpusItemRecord> = {};
      for (const it of mergedItems) {
        mergedItemMap[it.id] = it;
      }

      try {
        const bytes = serializeProjectFile({
          ...corpus,
          items: mergedItems,
          itemMap: mergedItemMap
        });
        await adapter.writeFile(CORPUS_PROJECT_FILENAME, bytes);
        if (opts?.commitAllMeta) {
          corpusDiskItemsRef.current.set(corpus.projectId, mergedItemMap);
          corpusDiskMetaRef.current.set(
            corpus.projectId,
            cloneCorpusDiskMeta({
              tierTemplate: corpus.tierTemplate,
              defaultSaveFormat: corpus.defaultSaveFormat,
              sharedStyle: corpus.sharedStyle,
              itemStyles: corpus.itemStyles
            })
          );
          corpusDraftManager.setProjectIndexDirty(corpus.projectId, false);
        }
        syncCorpusUnsavedToStore(tabId);
        return true;
      } catch (err) {
        useEditorStore
          .getState()
          .setCorpusSaveState(
            { saveStatus: 'error', lastSaveError: `索引写入失败：${String(err)}` },
            tabId
          );
        return false;
      }
    },
    [syncCorpusUnsavedToStore]
  );

  const writeCorpusItemToDisk = useCallback(
    async (
      tabId: string,
      params: {
        itemId: string;
        tg: TextGrid;
        format: TextGridFormat;
        tgRelPath: string;
        draftUpdatedAt?: number;
        statusOverride?: CorpusItemStatus;
        skipConflictCheck?: boolean;
        skipPermissionCheck?: boolean;
        recordOriginalBackup?: boolean;
        writeProjectIndex?: boolean;
        batchMode?: boolean;
        batchCollector?: {
          metaPatches: Array<{
            itemId: string;
            patch: Parameters<ReturnType<typeof useEditorStore.getState>['updateCorpusItemMeta']>[1];
          }>;
          markHistorySavedIds: string[];
          backupTimes: Record<string, number>;
          lastError: string | null;
        };
      }
    ): Promise<'saved' | 'conflict' | 'permission-denied' | 'error'> => {
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return 'error';
      const corpus = tab.corpus;
      const item = corpus.itemMap[params.itemId];
      if (!item) return 'error';
      if (item.parseError) return 'error';

      const adapter = getCorpusAdapter(corpus.projectId);
      if (!adapter || !corpus.writable) return 'error';

      if (!params.skipPermissionCheck && adapter.ensureWritePermission) {
        const granted = await adapter.ensureWritePermission();
        if (!granted) {
          if (params.batchMode && params.batchCollector) {
            params.batchCollector.lastError = '未获得文件夹写入权限';
          } else {
            useEditorStore.getState().setCorpusSaveState(
              { saveStatus: 'error', lastSaveError: '未获得文件夹写入权限' },
              tabId
            );
          }
          return 'permission-denied';
        }
      }

      const baseInfo = getItemBaseInfo(corpus.projectId, params.itemId);
      const existingDraft = corpusDraftManager.getDraft(corpus.projectId, params.itemId);
      const baseFp = existingDraft?.baseFingerprint ?? baseInfo.fingerprint;
      const hadDisk = existingDraft?.hadDiskTextGrid ?? baseInfo.hadDiskTextGrid;

      if (!params.skipConflictCheck) {
        try {
          const curStat = await adapter.statFile(params.tgRelPath);
          if (hasExternalFileConflict(baseFp, curStat, hadDisk)) {
            return 'conflict';
          }
        } catch {
          // stat 失败时继续尝试保存
        }
      }

      if (params.recordOriginalBackup) {
        const collector = params.batchMode ? params.batchCollector : undefined;
        await ensureOriginalSnapshotBackup(
          corpus,
          adapter,
          params.itemId,
          params.tgRelPath,
          baseFp,
          collector
            ? (backedUpItemId, backedUpAt) => {
                collector.backupTimes[backedUpItemId] = backedUpAt;
              }
            : undefined
        );
      }

      try {
        const bytes = await getPlatformBridge().serializeTextGrid(params.tg, params.format);
        await adapter.writeFile(params.tgRelPath, bytes);
        const newStat = await adapter.statFile(params.tgRelPath).catch(() => null);
        const nextFp: CorpusFileFingerprint | null =
          newStat && newStat.exists
            ? { size: newStat.size, modifiedMs: newStat.modifiedMs }
            : { size: bytes.byteLength, modifiedMs: Date.now() };
        setItemBaseInfo(corpus.projectId, params.itemId, nextFp, true);

        const now = Date.now();
        const preview = extractIpaPreview(params.tg, corpus.options.targetTierIndex);
        const nextStatus = params.statusOverride ?? existingDraft?.statusOverride ?? item.status;

        // 竞态保护：仅当内存当前 tg 仍与开始写盘时的快照一致时才清除草稿与脏标记
        const clearedDraft = corpusDraftManager.clearDraftIfUnchanged(
          corpus.projectId,
          params.itemId,
          params.tg,
          params.draftUpdatedAt
        );
        const stillHasNewerDraft = !clearedDraft && corpusDraftManager.hasDraft(corpus.projectId, params.itemId);

        const postSt = useEditorStore.getState();
        const postTab = postSt.tabs.find((t) => t.id === tabId);
        const postTg = tabId === postSt.activeTabId ? postSt.tg : postTab?.tg;
        if (postTab?.kind === 'corpus' && postTab.corpus?.activeItemId === params.itemId) {
          if (postTg === params.tg) {
            markTabSaved(tabId);
          }
        } else if (!stillHasNewerDraft) {
          if (params.batchMode && params.batchCollector) {
            params.batchCollector.markHistorySavedIds.push(params.itemId);
          } else {
            useEditorStore.getState().markCorpusEntryHistorySaved(params.itemId, tabId);
          }
        }

        const metaPatch = {
          hasTextGrid: true,
          ipaPreview: preview,
          status: nextStatus,
          updatedAt: now,
          baseFingerprint: nextFp ?? undefined,
          parseError: undefined
        };
        if (params.batchMode && params.batchCollector) {
          params.batchCollector.metaPatches.push({ itemId: params.itemId, patch: metaPatch });
        } else {
          useEditorStore.getState().updateCorpusItemMeta(params.itemId, metaPatch, tabId);
        }

        const diskMap = corpusDiskItemsRef.current.get(corpus.projectId) ?? {};
        const prevDiskItem = diskMap[params.itemId] ?? item;
        diskMap[params.itemId] = { ...prevDiskItem, ...metaPatch };
        corpusDiskItemsRef.current.set(corpus.projectId, diskMap);

        if (!stillHasNewerDraft && !shouldSkipRecovery(corpus.rootKey)) {
          await deleteItemDraftRecovery(corpus.rootKey, params.itemId);
        }

        if (params.writeProjectIndex !== false) {
          await persistDiskProjectIndex(tabId, {
            commitAllMeta: corpusDraftManager.getDirtyCount(corpus.projectId) === 0
          });
        }

        if (!params.batchMode) {
          syncCorpusUnsavedToStore(tabId);
          useEditorStore.getState().setCorpusSaveState(
            { saveStatus: 'saved', lastSaveError: null },
            tabId
          );
        }
        return 'saved';
      } catch (err) {
        const msg = String(err);
        const errName = (err as { name?: string } | null)?.name;
        const isPermErr =
          errName === 'NotAllowedError' || msg.includes('写入权限已失效');
        if (isPermErr) {
          if (params.batchMode && params.batchCollector) {
            params.batchCollector.lastError = '未获得文件夹写入权限';
          } else {
            useEditorStore
              .getState()
              .setCorpusSaveState({ saveStatus: 'error', lastSaveError: '未获得文件夹写入权限' }, tabId);
          }
          return 'permission-denied';
        }
        if (params.batchMode && params.batchCollector) {
          params.batchCollector.lastError = msg;
        } else {
          useEditorStore
            .getState()
            .setCorpusSaveState({ saveStatus: 'error', lastSaveError: msg }, tabId);
        }
        return 'error';
      }
    },
    [
      ensureOriginalSnapshotBackup,
      getItemBaseInfo,
      markTabSaved,
      persistDiskProjectIndex,
      setItemBaseInfo,
      syncCorpusUnsavedToStore
    ]
  );

  const saveAllCorpusEntriesRef = useRef<(tabId?: string) => Promise<boolean>>(async () => false);
  const handleExportCorpusZipRef = useRef<(tabId?: string) => Promise<boolean>>(async () => false);
  const saveTabAsNewFileRef = useRef<
    (
      tabId: string,
      opts?: { defaultNameOverride?: string; resolveRecoveryGuard?: boolean }
    ) => Promise<boolean>
  >(async () => false);

  const resolveCorpusItemRecoveryGuard = useCallback(
    (tabId: string, itemId: string) => {
      const curSt = useEditorStore.getState();
      const curTab = curSt.tabs.find((t) => t.id === tabId);
      if (!curTab || curTab.kind !== 'corpus' || !curTab.corpus) return;
      const curItem = curTab.corpus.itemMap[itemId];
      if (!curItem?.recoveryState) return;
      const resolvedRecovery: DocumentRecoveryState = {
        ...curItem.recoveryState,
        saveGuard: 'resolved',
        readOnlyInspect: false
      };
      curSt.updateCorpusItemMeta(itemId, { recoveryState: resolvedRecovery }, tabId);
      if (curTab.corpus.activeItemId === itemId) {
        curSt.resolveTabSaveGuard(tabId);
      }
    },
    []
  );

  const saveCurrentCorpusEntry = useCallback(
    async (
      tabId?: string,
      opts?: { targetItemId?: string; skipConflictCheck?: boolean; silent?: boolean }
    ): Promise<boolean> => {
      const st0 = useEditorStore.getState();
      const targetTabId = tabId ?? st0.activeTabId;
      if (targetTabId === st0.activeTabId) {
        flushActiveEdits();
      }
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === targetTabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return false;
      const corpus = tab.corpus;
      const itemId = opts?.targetItemId ?? corpus.activeItemId;
      if (!itemId) return false;
      const item = corpus.itemMap[itemId];
      if (!item) return false;

      if (item.parseError) {
        if (!opts?.silent) {
          showToast('原 .TextGrid 文件解析损坏，已禁止覆盖保存，请使用上方横幅另存或重建', true);
        }
        return false;
      }

      if (itemId === corpus.activeItemId) {
        stageCorpusItem(targetTabId, { flushRecoveryNow: true });
      }

      if (!corpus.writable) {
        if (!opts?.silent) {
          showToast('当前浏览器无法直接写回文件夹，修改已暂存，请点击「导出修改 (.zip)」保存成果');
        }
        return true;
      }

      const draft = corpusDraftManager.getDraft(corpus.projectId, itemId);
      const isActiveItem = itemId === corpus.activeItemId;
      const activeDirty = targetTabId === st.activeTabId ? st.isDirty : tab.isDirty;
      const needsRecoverySaveGuard = Boolean(
        item.recoveryState?.saveGuard === 'must-confirm-overwrite' && item.hasTextGrid
      );

      if (!needsRecoverySaveGuard && !draft && (!isActiveItem || !activeDirty)) {
        const otherUnsaved = corpusDraftManager.getDirtyCount(corpus.projectId);
        const indexDirty = corpusDraftManager.isProjectIndexDirty(corpus.projectId);
        if (!opts?.silent) {
          if (otherUnsaved > 0 || indexDirty) {
            showToast(
              otherUnsaved > 0
                ? `当前词条无更改，另有 ${otherUnsaved} 条待保存`
                : '当前词条无更改，项目状态待保存',
              false,
              {
                label: '保存全部',
                onClick: () => void saveAllCorpusEntriesRef.current(targetTabId)
              }
            );
          } else {
            showToast('当前词条已与磁盘同步');
          }
        }
        return true;
      }

      const tgToSave = draft ? draft.tg : targetTabId === st.activeTabId ? st.tg : tab.tg;
      const fmtToSave = draft
        ? draft.format
        : tab.currentFileFormat || corpus.defaultSaveFormat || 'longText';

      if (needsRecoverySaveGuard && item.recoveryState) {
        const adapter = getCorpusAdapter(corpus.projectId);
        const nativePath = adapter?.resolveNativePath(item.tgRelPath) ?? null;
        const guardAction = await requestSaveGuardDecision({
          kind: 'corpus',
          tabId: targetTabId,
          itemId,
          filename: item.tgRelPath,
          filePath: nativePath,
          recovery: item.recoveryState,
          canBackupOverwrite: true
        });
        if (guardAction === 'cancel') {
          return false;
        }
        if (guardAction === 'copy') {
          const defaultCopyName = `${getBaseStem(item.tgRelPath)}_repaired.TextGrid`;
          if (isActiveItem) {
            return saveTabAsNewFileRef.current(targetTabId, {
              defaultNameOverride: defaultCopyName,
              resolveRecoveryGuard: true
            });
          }
          try {
            const bridge = getPlatformBridge();
            const copyBytes = await bridge.serializeTextGrid(tgToSave, fmtToSave);
            if (isDesktop) {
              const savedPath = await bridge.saveNativeFileDialog(
                defaultCopyName,
                [{ name: 'Praat TextGrid 文件', extensions: ['TextGrid', 'textgrid'] }],
                copyBytes,
                { title: `另存修复副本：${item.tgRelPath}` }
              );
              if (!savedPath) return false;
              resolveCorpusItemRecoveryGuard(targetTabId, itemId);
              showToast(`已另存修复副本：${getPathBaseName(savedPath)}`, false, makeRevealAction(savedPath));
              return true;
            }
            triggerBlobDownload(
              new Blob([copyBytes as BlobPart], { type: 'application/octet-stream' }),
              defaultCopyName
            );
            resolveCorpusItemRecoveryGuard(targetTabId, itemId);
            showToast(`已导出修复副本：${defaultCopyName}`);
            return true;
          } catch (err) {
            showToast(`另存修复副本失败：${String(err)}`, true);
            return false;
          }
        }
        if (guardAction === 'backup-overwrite') {
          if (!adapter) return false;
          const bridge = getPlatformBridge();
          let backupDisplay = '';
          try {
            if (adapter.ensureWritePermission) {
              const granted = await adapter.ensureWritePermission();
              if (!granted) {
                showToast('未获得文件夹写入权限', true);
                return false;
              }
            }
            const rawDiskBytes = await adapter.readFileIfExists(item.tgRelPath);
            if (isDesktop && nativePath && typeof bridge.backupAndWriteNativeFileAtomic === 'function') {
              const repairedBytes = await bridge.serializeTextGrid(tgToSave, fmtToSave);
              const bakRes = await bridge.backupAndWriteNativeFileAtomic(nativePath, repairedBytes);
              if (!bakRes) {
                throw new Error('备份原件并写入失败');
              }
              backupDisplay = bakRes.backupPath
                ? getPathBaseName(bakRes.backupPath)
                : `${getPathBaseName(item.tgRelPath)}.bak`;
              const newStat = await adapter.statFile(item.tgRelPath).catch(() => null);
              const nextFp: CorpusFileFingerprint | null =
                newStat && newStat.exists
                  ? { size: newStat.size, modifiedMs: newStat.modifiedMs }
                  : { size: repairedBytes.byteLength, modifiedMs: Date.now() };
              setItemBaseInfo(corpus.projectId, itemId, nextFp, true);
              corpusDraftManager.clearDraftIfUnchanged(
                corpus.projectId,
                itemId,
                tgToSave,
                draft?.updatedAt
              );
              if (isActiveItem) {
                markTabSaved(targetTabId);
              } else {
                useEditorStore.getState().markCorpusEntryHistorySaved(itemId, targetTabId);
              }
              const resolvedRec: DocumentRecoveryState = {
                ...item.recoveryState,
                saveGuard: 'resolved',
                readOnlyInspect: false
              };
              const metaPatch = {
                hasTextGrid: true,
                ipaPreview: extractIpaPreview(tgToSave, corpus.options.targetTierIndex),
                updatedAt: Date.now(),
                baseFingerprint: nextFp ?? undefined,
                parseError: undefined,
                recoveryState: resolvedRec
              };
              useEditorStore.getState().updateCorpusItemMeta(itemId, metaPatch, targetTabId);
              if (isActiveItem) {
                useEditorStore.getState().resolveTabSaveGuard(targetTabId);
              }
              const diskMap = corpusDiskItemsRef.current.get(corpus.projectId) ?? {};
              diskMap[itemId] = { ...(diskMap[itemId] ?? item), ...metaPatch };
              corpusDiskItemsRef.current.set(corpus.projectId, diskMap);
              if (!shouldSkipRecovery(corpus.rootKey)) {
                await deleteItemDraftRecovery(corpus.rootKey, itemId);
              }
              await persistDiskProjectIndex(targetTabId, {
                commitAllMeta: corpusDraftManager.getDirtyCount(corpus.projectId) === 0
              });
              syncCorpusUnsavedToStore(targetTabId);
              useEditorStore
                .getState()
                .setCorpusSaveState({ saveStatus: 'saved', lastSaveError: null }, targetTabId);
              if (!opts?.silent) {
                showToast(`已备份原件至 ${backupDisplay} 并保存修复结果`);
              }
              return true;
            }

            if (rawDiskBytes && rawDiskBytes.byteLength > 0) {
              backupDisplay = `${getBaseStem(item.tgRelPath)}_orig_${formatConflictStamp()}.TextGrid.bak`;
              await adapter.writeFile(backupDisplay, rawDiskBytes);
            }
          } catch (err) {
            showToast(`备份原件并保存失败：${String(err)}`, true);
            return false;
          }

          useEditorStore
            .getState()
            .setCorpusSaveState({ saveStatus: 'saving', lastSaveError: null }, targetTabId);
          const bakOutcome = await writeCorpusItemToDisk(targetTabId, {
            itemId,
            tg: tgToSave,
            format: fmtToSave,
            tgRelPath: item.tgRelPath,
            draftUpdatedAt: draft?.updatedAt,
            statusOverride: draft?.statusOverride,
            skipConflictCheck: true,
            recordOriginalBackup: false,
            writeProjectIndex: true
          });
          if (bakOutcome === 'saved') {
            resolveCorpusItemRecoveryGuard(targetTabId, itemId);
            if (!opts?.silent) {
              showToast(
                backupDisplay
                  ? `已备份原件至 ${backupDisplay} 并保存修复结果`
                  : `已保存修复结果：${item.tgRelPath}`
              );
            }
            return true;
          }
          return false;
        }
        // guardAction === 'direct-overwrite': fall through to writeCorpusItemToDisk and resolve guard
      }

      useEditorStore.getState().setCorpusSaveState({ saveStatus: 'saving', lastSaveError: null }, targetTabId);
      const outcome = await writeCorpusItemToDisk(targetTabId, {
        itemId,
        tg: tgToSave,
        format: fmtToSave,
        tgRelPath: item.tgRelPath,
        draftUpdatedAt: draft?.updatedAt,
        statusOverride: draft?.statusOverride,
        skipConflictCheck: opts?.skipConflictCheck,
        recordOriginalBackup: useEditorStore.getState().corpusAutoSave,
        writeProjectIndex: true
      });

      if (outcome === 'saved') {
        if (needsRecoverySaveGuard) {
          resolveCorpusItemRecoveryGuard(targetTabId, itemId);
        }
        if (!opts?.silent) {
          showToast(`已保存 ${item.tgRelPath}`);
        }
        return true;
      }
      if (outcome === 'conflict') {
        useEditorStore.getState().setCorpusSaveState({ saveStatus: 'idle', lastSaveError: null }, targetTabId);
        setCorpusConflictModal({
          tabId: targetTabId,
          projectId: corpus.projectId,
          itemId,
          tgRelPath: item.tgRelPath,
          itemLabel: item.label || item.id,
          tg: tgToSave,
          format: fmtToSave,
          draftUpdatedAt: draft?.updatedAt,
          statusOverride: draft?.statusOverride
        });
        return false;
      }
      if (outcome === 'permission-denied') {
        if (!opts?.silent) {
          showToast('文件夹写入权限已失效，草稿已保留在本地，可先导出 (.zip) 备份', true, {
            label: '导出草稿 (.zip)',
            onClick: () => void handleExportCorpusZipRef.current(targetTabId)
          });
        }
        return false;
      }
      if (!opts?.silent) {
        const errText =
          useEditorStore.getState().tabs.find((t) => t.id === targetTabId)?.corpus?.lastSaveError ||
          '写入失败';
        showToast(`保存失败：${errText}`, true);
      }
      return false;
    },
    [
      flushActiveEdits,
      isDesktop,
      makeRevealAction,
      markTabSaved,
      persistDiskProjectIndex,
      requestSaveGuardDecision,
      resolveCorpusItemRecoveryGuard,
      setItemBaseInfo,
      showToast,
      stageCorpusItem,
      syncCorpusUnsavedToStore,
      writeCorpusItemToDisk
    ]
  );

  const saveAllCorpusEntries = useCallback(
    async (tabId?: string, opts?: { silent?: boolean }): Promise<boolean> => {
      const st0 = useEditorStore.getState();
      const targetTabId = tabId ?? st0.activeTabId;
      if (targetTabId === st0.activeTabId) {
        flushActiveEdits();
      }
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === targetTabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return false;
      const corpus = tab.corpus;
      const projectId = corpus.projectId;

      if (corpusSaveLockRef.current.has(projectId)) {
        return false;
      }

      if (corpus.activeItemId) {
        stageCorpusItem(targetTabId, { flushRecoveryNow: false });
      }

      if (!corpus.writable) {
        return handleExportCorpusZipRef.current(targetTabId);
      }

      const allNonErrorDrafts = corpusDraftManager
        .getProjectDrafts(projectId)
        .filter((d) => !corpus.itemMap[d.itemId]?.parseError);
      const guardedDrafts = allNonErrorDrafts.filter(
        (d) => corpus.itemMap[d.itemId]?.recoveryState?.saveGuard === 'must-confirm-overwrite'
      );
      const drafts = allNonErrorDrafts.filter(
        (d) => corpus.itemMap[d.itemId]?.recoveryState?.saveGuard !== 'must-confirm-overwrite'
      );
      const indexDirty = corpusDraftManager.isProjectIndexDirty(projectId);

      if (drafts.length === 0 && !indexDirty) {
        if (!opts?.silent) {
          showToast(
            guardedDrafts.length > 0
              ? `另有 ${guardedDrafts.length} 条兼容修复词条需先单独确认保存或使用「批量体检/修复」`
              : '全部词条已与磁盘同步'
          );
        }
        return true;
      }

      const adapter = getCorpusAdapter(projectId);
      if (!adapter) return false;
      if (adapter.ensureWritePermission) {
        const granted = await adapter.ensureWritePermission();
        if (!granted) {
          showToast('文件夹写入权限已失效，全部草稿已保留在本地，可先导出 (.zip)', true, {
            label: '导出草稿 (.zip)',
            onClick: () => void handleExportCorpusZipRef.current(targetTabId)
          });
          return false;
        }
      }

      corpusSaveLockRef.current.add(projectId);
      useEditorStore.getState().setCorpusSaveState({ saveStatus: 'saving', lastSaveError: null }, targetTabId);
      setCorpusSaveProgress(drafts.length > 0 ? { done: 0, total: drafts.length } : null);

      let savedCount = 0;
      let processedCount = 0;
      const failedLabels: string[] = [];
      let firstConflict: CorpusItemDraft | null = null;
      let firstConflictIndex = Number.POSITIVE_INFINITY;
      let permissionFailed = false;
      const recordOriginalBackup = useEditorStore.getState().corpusAutoSave;
      const batchCollector = {
        metaPatches: [] as Array<{
          itemId: string;
          patch: Parameters<ReturnType<typeof useEditorStore.getState>['updateCorpusItemMeta']>[1];
        }>,
        markHistorySavedIds: [] as string[],
        backupTimes: {} as Record<string, number>,
        lastError: null as string | null
      };
      const throttledProgress = createThrottledUpdater<{ done: number; total: number }>(
        (progress) => setCorpusSaveProgress(progress),
        CORPUS_PROGRESS_THROTTLE_MS
      );

      try {
        await runBoundedPool(
          drafts,
          async (d, idx, control) => {
            const outcome = await writeCorpusItemToDisk(targetTabId, {
              itemId: d.itemId,
              tg: d.tg,
              format: d.format,
              tgRelPath: d.tgRelPath,
              draftUpdatedAt: d.updatedAt,
              statusOverride: d.statusOverride,
              skipPermissionCheck: true,
              recordOriginalBackup,
              writeProjectIndex: false,
              batchMode: true,
              batchCollector
            });
            processedCount += 1;
            throttledProgress.push({ done: processedCount, total: drafts.length });
            if (outcome === 'saved') {
              savedCount += 1;
            } else if (outcome === 'permission-denied') {
              permissionFailed = true;
              failedLabels.push(corpus.itemMap[d.itemId]?.label || d.itemId);
              control.abort();
            } else {
              if (outcome === 'conflict' && idx < firstConflictIndex) {
                firstConflictIndex = idx;
                firstConflict = d;
              }
              failedLabels.push(corpus.itemMap[d.itemId]?.label || d.itemId);
            }
          },
          { concurrency: CORPUS_BATCH_CONCURRENCY }
        );
        throttledProgress.flush();

        const storeAfterPool = useEditorStore.getState();
        if (batchCollector.markHistorySavedIds.length > 0) {
          storeAfterPool.batchMarkCorpusEntryHistorySaved(
            batchCollector.markHistorySavedIds,
            targetTabId
          );
        }
        if (batchCollector.metaPatches.length > 0) {
          storeAfterPool.batchUpdateCorpusItemMeta(batchCollector.metaPatches, targetTabId);
        }
        if (Object.keys(batchCollector.backupTimes).length > 0) {
          setCorpusBackupTimes((prev) => ({
            ...prev,
            [projectId]: {
              ...(prev[projectId] ?? {}),
              ...batchCollector.backupTimes
            }
          }));
        }
        if (permissionFailed) {
          useEditorStore
            .getState()
            .setCorpusSaveState(
              { saveStatus: 'error', lastSaveError: '未获得文件夹写入权限' },
              targetTabId
            );
        } else if (batchCollector.lastError) {
          useEditorStore
            .getState()
            .setCorpusSaveState(
              { saveStatus: 'error', lastSaveError: batchCollector.lastError },
              targetTabId
            );
        }

        const remainingDrafts = corpusDraftManager.getDirtyCount(projectId);
        let indexOk = true;
        if (savedCount > 0 || indexDirty) {
          indexOk = await persistDiskProjectIndex(targetTabId, {
            commitAllMeta: remainingDrafts === 0
          });
        }

        if (remainingDrafts === 0 && indexOk) {
          if (!shouldSkipRecovery(corpus.rootKey)) {
            await deleteProjectRecovery(corpus.rootKey);
          }
          useEditorStore.getState().setCorpusSaveState({ saveStatus: 'saved', lastSaveError: null }, targetTabId);
          syncCorpusUnsavedToStore(targetTabId);
          if (!opts?.silent) {
            showToast(
              savedCount > 0 ? `已保存全部 ${savedCount} 条词条` : '已保存项目状态到文件夹'
            );
          }
          return true;
        }

        syncCorpusUnsavedToStore(targetTabId);
        if (permissionFailed) {
          showToast(
            `已保存 ${savedCount} 条，剩余词条因文件夹写权限失效未保存（草稿已保留）`,
            true,
            {
              label: '导出草稿 (.zip)',
              onClick: () => void handleExportCorpusZipRef.current(targetTabId)
            }
          );
          return false;
        }

        if (firstConflict && failedLabels.length === 1) {
          const conflictDraft = firstConflict as CorpusItemDraft;
          const cItem = corpus.itemMap[conflictDraft.itemId];
          useEditorStore.getState().setCorpusSaveState({ saveStatus: 'idle', lastSaveError: null }, targetTabId);
          setCorpusConflictModal({
            tabId: targetTabId,
            projectId,
            itemId: conflictDraft.itemId,
            tgRelPath: conflictDraft.tgRelPath,
            itemLabel: cItem?.label || conflictDraft.itemId,
            tg: conflictDraft.tg,
            format: conflictDraft.format,
            draftUpdatedAt: conflictDraft.updatedAt,
            statusOverride: conflictDraft.statusOverride
          });
          return false;
        }

        if (!opts?.silent) {
          const detail = failedLabels.slice(0, 3).join('、');
          showToast(
            `已保存 ${savedCount} 条，另有 ${failedLabels.length} 条未保存（${detail}${failedLabels.length > 3 ? ' 等' : ''}，草稿已保留）`,
            true
          );
        }
        return false;
      } finally {
        throttledProgress.cancel();
        corpusSaveLockRef.current.delete(projectId);
        setCorpusSaveProgress(null);
      }
    },
    [
      flushActiveEdits,
      persistDiskProjectIndex,
      showToast,
      stageCorpusItem,
      syncCorpusUnsavedToStore,
      writeCorpusItemToDisk
    ]
  );

  saveAllCorpusEntriesRef.current = saveAllCorpusEntries;

  const loadCorpusAudioEntry = useCallback(
    async (
      projectId: string,
      adapter: CorpusWorkspaceAdapter,
      item: CorpusItemRecord,
      targetTg?: TextGrid | null
    ): Promise<CorpusAudioCacheEntry | null> => {
      const buildAnalysisForOffset = async (
        buffer: AudioBuffer,
        mono: Float32Array,
        offset: number
      ): Promise<AudioAnalysisSummary> => {
        const bridge = getPlatformBridge();
        const nativePath = adapter.resolveNativePath(item.audioRelPath);
        let analysis: AudioAnalysisSummary | null = null;
        let usedLazy = false;
        if (nativePath && item.audioRelPath.toLowerCase().endsWith('.wav')) {
          try {
            if (typeof bridge.loadWavFileSessionLazy === 'function') {
              analysis = await bridge.loadWavFileSessionLazy(nativePath, offset);
              usedLazy = true;
            } else {
              analysis = await bridge.loadWavFileSession(nativePath, offset);
            }
          } catch {
            analysis = null;
            usedLazy = false;
          }
        }
        if (!analysis) {
          if (typeof bridge.loadPcmSessionLazy === 'function') {
            analysis = await bridge.loadPcmSessionLazy(mono, buffer.sampleRate, offset);
            usedLazy = true;
          } else {
            analysis = await bridge.loadPcmSession(mono, buffer.sampleRate, offset);
          }
        }
        if (usedLazy && typeof bridge.computeSessionAcoustics === 'function') {
          const sid = analysis.sessionId;
          setTimeout(() => {
            void bridge
              .computeSessionAcoustics!(sid)
              .then((hydrated) => {
                if (!getCorpusAdapter(projectId)) return;
                const cached = corpusAudioCache.get(projectId, item.id);
                if (cached && cached.analysis?.sessionId === sid) {
                  corpusAudioCache.set(projectId, item.id, {
                    ...cached,
                    analysis: hydrated
                  });
                }
                const st = useEditorStore.getState();
                for (const t of st.tabs) {
                  if (t.analysis?.sessionId === sid) {
                    setAudioMetaForTab(t.id, {
                      name: t.audioName,
                      offset: t.audioOffset,
                      duration: t.audioDuration,
                      sampleRate: t.audioSampleRate,
                      analysis: hydrated,
                      filePath: t.audioFilePath
                    });
                  }
                }
              })
              .catch(() => {});
          }, 0);
        }
        return analysis;
      };

      const ensureEntryAligned = async (
        entry: CorpusAudioCacheEntry
      ): Promise<CorpusAudioCacheEntry | null> => {
        if (targetTg === undefined) return entry;
        const desiredOffset = resolveAlignedAudioOffset(targetTg, entry.buffer.duration, 0);
        if (Math.abs((entry.analysis?.offset ?? 0) - desiredOffset) <= 1e-6) {
          return entry;
        }
        const nextAnalysis = await buildAnalysisForOffset(entry.buffer, entry.mono, desiredOffset);
        if (!getCorpusAdapter(projectId)) {
          releaseAudioSessionResources(nextAnalysis.sessionId);
          return null;
        }
        if (entry.analysis && entry.analysis.sessionId !== nextAnalysis.sessionId) {
          releaseAudioSessionResources(entry.analysis.sessionId);
        }
        return corpusAudioCache.set(projectId, item.id, {
          buffer: entry.buffer,
          mono: entry.mono,
          analysis: nextAnalysis
        });
      };

      const hit = corpusAudioCache.get(projectId, item.id);
      if (hit) {
        return ensureEntryAligned(hit);
      }

      const inflightKey = `${projectId}::${item.id}`;
      const existingPromise = corpusAudioInflightRef.current.get(inflightKey);
      if (existingPromise) {
        const awaited = await existingPromise;
        return awaited ? ensureEntryAligned(awaited) : null;
      }

      const task = (async (): Promise<CorpusAudioCacheEntry | null> => {
        const bytes = await adapter.readFile(item.audioRelPath);
        const ctx = playerRef.current!.ensureContext(false);
        const { buffer, mono } = await decodeAudioPure(ctx, bytes);
        const effectiveTg =
          targetTg !== undefined
            ? targetTg
            : (corpusDraftManager.getDraft(projectId, item.id)?.tg ?? null);
        const alignedOffset = resolveAlignedAudioOffset(effectiveTg, buffer.duration, 0);
        const analysis = await buildAnalysisForOffset(buffer, mono, alignedOffset);

        if (!getCorpusAdapter(projectId)) {
          releaseAudioSessionResources(analysis.sessionId);
          return null;
        }

        return corpusAudioCache.set(projectId, item.id, { buffer, mono, analysis });
      })();

      corpusAudioInflightRef.current.set(inflightKey, task);
      try {
        const created = await task;
        return created ? ensureEntryAligned(created) : null;
      } finally {
        corpusAudioInflightRef.current.delete(inflightKey);
      }
    },
    [releaseAudioSessionResources]
  );

  const syncParseErrorModeForTab = useCallback((tabId: string) => {
    const st = useEditorStore.getState();
    if (st.activeTabId !== tabId) return;
    const tab = st.tabs.find((t) => t.id === tabId);
    const hasParseError = Boolean(
      tab?.kind === 'corpus' &&
        tab.corpus?.activeItemId &&
        tab.corpus.itemMap[tab.corpus.activeItemId]?.parseError
    );
    const hasReadOnlyInspect = Boolean(
      tab?.kind === 'corpus' && tab.corpus?.activeItemId
        ? tab.corpus.itemMap[tab.corpus.activeItemId]?.recoveryState?.readOnlyInspect ??
            tab.recoveryState?.readOnlyInspect
        : tab?.recoveryState?.readOnlyInspect
    );
    if (hasParseError || hasReadOnlyInspect) {
      if (st.mode !== 'read') {
        autoReadOnlyByParseErrorRef.current = true;
        st.setMode('read');
      }
    } else if (autoReadOnlyByParseErrorRef.current) {
      autoReadOnlyByParseErrorRef.current = false;
      if (st.mode === 'read') {
        st.setMode('edit');
      }
    }
  }, []);

  const syncPlayerForTab = useCallback((tabId: string) => {
    const st = useEditorStore.getState();
    const tab = st.tabs.find((t) => t.id === tabId);
    let buf = getTabAudioBuffer(tabId);
    if (!buf && tab?.kind === 'corpus' && tab.corpus?.activeItemId) {
      buf = corpusAudioCache.get(tab.corpus.projectId, tab.corpus.activeItemId)?.buffer ?? null;
      if (buf) setTabAudioBuffer(tabId, buf);
    }
    const offset = tab ? tab.audioOffset : 0;
    playerRef.current?.setBuffer(buf, offset);
    setAudioBuffer(buf);
  }, []);

  const switchCorpusEntry = useCallback(
    async (
      tabId: string,
      itemId: string,
      opts?: {
        autoFocus?: boolean;
        autoPlayOverride?: boolean;
        skipFlushPrev?: boolean;
        resetHistory?: boolean;
        ignoreDraft?: boolean;
      }
    ) => {
      if (corpusPreloadTimerRef.current !== null) {
        window.clearTimeout(corpusPreloadTimerRef.current);
        corpusPreloadTimerRef.current = null;
      }
      if (corpusAutoSaveTimerRef.current !== null) {
        window.clearTimeout(corpusAutoSaveTimerRef.current);
        corpusAutoSaveTimerRef.current = null;
      }
      if (corpusRecoveryTimerRef.current !== null) {
        window.clearTimeout(corpusRecoveryTimerRef.current);
        corpusRecoveryTimerRef.current = null;
      }

      // Prime AudioContext synchronously inside the user gesture for zero-latency playback
      playerRef.current?.ensureContext(true);

      const seq = (corpusLoadSeqRef.current.get(tabId) ?? 0) + 1;
      corpusLoadSeqRef.current.set(tabId, seq);

      // Mark switching BEFORE flushing the previous entry's inline editor so the
      // floating bar never flashes over the old entry during async file/audio loading.
      useEditorStore.getState().setCorpusSwitchingForTab(tabId, true);

      try {
      if (!opts?.skipFlushPrev) {
        const curSt = useEditorStore.getState();
        if (tabId === curSt.activeTabId) {
          flushActiveEdits();
        }
        const prevTab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
        if (prevTab?.kind === 'corpus' && prevTab.corpus?.activeItemId) {
          const staged = stageCorpusItem(tabId, { flushRecoveryNow: true });
          // 仅在用户主动开启自动保存、目录可写且该词条不处于修复覆盖保护期时，切词条才写回磁盘（覆写前留存 7 天原件备份）
          const prevItemRecoveryGuard =
            prevTab.corpus.itemMap[prevTab.corpus.activeItemId]?.recoveryState?.saveGuard ===
            'must-confirm-overwrite';
          if (
            staged &&
            !prevItemRecoveryGuard &&
            useEditorStore.getState().corpusAutoSave &&
            prevTab.corpus.writable
          ) {
            const outcome = await writeCorpusItemToDisk(tabId, {
              itemId: staged.itemId,
              tg: staged.tg,
              format: staged.format,
              tgRelPath: staged.tgRelPath,
              draftUpdatedAt: staged.updatedAt,
              statusOverride: staged.statusOverride,
              recordOriginalBackup: true,
              writeProjectIndex: true
            });
            if (outcome === 'conflict') {
              showToast(`「${staged.tgRelPath}」被外部修改，已保留在待保存区，请手动核对保存`, true);
            }
          }
        }
      }

      if (corpusLoadSeqRef.current.get(tabId) !== seq) {
        return;
      }

      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;
      const item = corpus.itemMap[itemId];
      if (!item) return;
      if (item.missing) {
        showToast(`音频文件缺失：${item.audioRelPath}`, true);
        return;
      }

      const adapter = getCorpusAdapter(corpus.projectId);
      if (!adapter) return;
      const projectId = corpus.projectId;

      const bridge = getPlatformBridge();
      let tg: TextGrid | null = null;
      let fileFormat: TextGridFormat = corpus.defaultSaveFormat || 'longText';
      let hasTextGrid = item.hasTextGrid;
      let parseError: string | undefined = undefined;
      let itemRecoveryState: DocumentRecoveryState | null = item.recoveryState ?? null;
      let loadedFromDraft = false;
      let baseFp: CorpusFileFingerprint | null = getItemBaseInfo(projectId, itemId).fingerprint;

      const existingDraft = opts?.ignoreDraft
        ? null
        : corpusDraftManager.getDraft(projectId, itemId);

      if (existingDraft) {
        tg = existingDraft.tg;
        fileFormat = existingDraft.format;
        hasTextGrid = existingDraft.hadDiskTextGrid || item.hasTextGrid;
        baseFp = existingDraft.baseFingerprint;
        loadedFromDraft = true;
      } else {
        itemRecoveryState = null;
        let diskStat = { exists: false, size: 0, modifiedMs: 0 };
        try {
          diskStat = await adapter.statFile(item.tgRelPath);
          if (corpusLoadSeqRef.current.get(tabId) !== seq) return;
        } catch {
          diskStat = { exists: false, size: 0, modifiedMs: 0 };
        }

        let tgBytes: Uint8Array | null = null;
        try {
          tgBytes = await adapter.readFileIfExists(item.tgRelPath);
          if (corpusLoadSeqRef.current.get(tabId) !== seq) return;
        } catch (readErr) {
          if (diskStat.exists) {
            parseError = `无法读取原文件：${String(readErr)}`;
          }
        }

        const hadDiskFile = Boolean(diskStat.exists || (tgBytes && tgBytes.length > 0));
        baseFp = diskStat.exists
          ? { size: diskStat.size, modifiedMs: diskStat.modifiedMs }
          : tgBytes && tgBytes.length > 0
            ? { size: tgBytes.byteLength, modifiedMs: 0 }
            : null;
        setItemBaseInfo(projectId, itemId, baseFp, hadDiskFile);

        if (tgBytes && tgBytes.length > 0) {
          try {
            const initialOpts: ParseOptions = { allowRecovery: true, includeSnippets: true };
            const outcome = await bridge.parsePraatFileWithRecovery(
              tgBytes,
              item.tgRelPath,
              initialOpts
            );
            if (corpusLoadSeqRef.current.get(tabId) !== seq) return;
            const foundTg = outcome.document.items.find(
              (it): it is Extract<CollectionItem, { type: 'TextGrid' }> => it.type === 'TextGrid'
            );
            if (foundTg) {
              tg = foundTg;
              fileFormat = inferTextGridFormat(outcome.document.sourceFormat);
              hasTextGrid = true;
              if (
                outcome.mode !== 'strict' ||
                outcome.issues.length > 0 ||
                outcome.hadEncodingReplacements
              ) {
                const rawBytesCacheKey = putRecoveryRawBytes(tgBytes);
                const hasLossy = hasLossyOrEncodingRisk(outcome);
                itemRecoveryState = buildDocumentRecoveryState(outcome, {
                  rawBytesCacheKey,
                  parseOptions: initialOpts,
                  readOnlyInspect: hasLossy,
                  saveGuard: 'must-confirm-overwrite'
                });
              } else {
                itemRecoveryState = null;
              }
            } else {
              // 磁盘原文件非空但不含有效 TextGrid 对象：进入只读告警状态，严禁静默覆盖
              parseError = '原文件中未检测到有效的 TextGrid 对象';
              hasTextGrid = true;
              itemRecoveryState = null;
            }
          } catch (err) {
            // 磁盘已有 .TextGrid 解析损坏：进入只读告警状态，严禁静默用空模板覆盖原文件
            parseError = String(err instanceof Error ? err.message : err);
            hasTextGrid = true;
            itemRecoveryState = null;
          }
        } else if (!parseError) {
          hasTextGrid = false;
        }
      }

      const hasAudio = Boolean(item.audioRelPath);
      let audioEntry: CorpusAudioCacheEntry | null = null;
      if (hasAudio) {
        const cachedHit = corpusAudioCache.get(projectId, itemId);
        const needsAsyncLoad =
          !cachedHit ||
          Math.abs(
            (cachedHit.analysis?.offset ?? 0) -
              resolveAlignedAudioOffset(tg, cachedHit.buffer.duration, 0)
          ) > 1e-6;
        if (needsAsyncLoad) {
          useEditorStore.getState().setAudioLoadingForTab(tabId, true);
        }
        try {
          audioEntry = await loadCorpusAudioEntry(projectId, adapter, item, tg);
        } catch (err) {
          if (corpusLoadSeqRef.current.get(tabId) === seq) {
            useEditorStore.getState().setAudioLoadingForTab(tabId, false);
            showToast(`加载音频失败 (${item.audioRelPath})：${String(err)}`, true);
          }
          return;
        }
      }

      if (corpusLoadSeqRef.current.get(tabId) !== seq) {
        return;
      }
      if (hasAudio && !audioEntry) {
        return;
      }

      if (!tg) {
        const latestCorpus = useEditorStore.getState().tabs.find((t) => t.id === tabId)?.corpus ?? corpus;
        let vadBounds = null;
        if (!parseError && audioEntry && latestCorpus.options.autoVad) {
          try {
            vadBounds = await detectSpeechSegmentsAsync(
              audioEntry.mono,
              audioEntry.buffer.sampleRate,
              {
                snapZeroCrossing: (t) => bridge.findZeroCrossing(audioEntry!.analysis.sessionId, t, 0.015)
              }
            );
          } catch {
            vadBounds = null;
          }
          if (corpusLoadSeqRef.current.get(tabId) !== seq) return;
        }
        tg = buildTextGridFromTemplate(
          latestCorpus.tierTemplate,
          audioEntry ? audioEntry.buffer.duration : item.duration ?? 1.0,
          item.id,
          vadBounds
        );
        if (!parseError) {
          hasTextGrid = false;
        }
      }

      await prefetchTrigraphCache(tg, bridge);
      if (corpusLoadSeqRef.current.get(tabId) !== seq) return;

      const latestTab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!latestTab || latestTab.kind !== 'corpus' || !latestTab.corpus) return;
      const latestCorpus = latestTab.corpus;

      let targetTierIdx = latestCorpus.options.targetTierIndex;
      if (!tg.tiers[targetTierIdx] || tg.tiers[targetTierIdx].kind !== 'intervalTier') {
        const firstIntervalTier = tg.tiers.findIndex((t) => t.kind === 'intervalTier');
        targetTierIdx = firstIntervalTier >= 0 ? firstIntervalTier : 0;
      }

      // 词语切分模式下打开或切换词条默认不选中任何层/区间，也不自动弹出浮动编辑栏
      const selection: EditorSelection = null;
      const playRange: { start: number; end: number } | null = null;
      const pendingAutoEditTarget: PendingAutoEditTarget | null = null;

      const ipaPreview = extractIpaPreview(tg, targetTierIdx);
      const tgNativePath = adapter.resolveNativePath(item.tgRelPath);
      const effectiveDuration = audioEntry
        ? audioEntry.buffer.duration
        : Math.max(0, tg.xmax - tg.xmin);

      const alignedAudioOffset = audioEntry
        ? resolveAlignedAudioOffset(tg, audioEntry.buffer.duration, 0)
        : 0;

      if (audioEntry) {
        setTabAudioBuffer(tabId, audioEntry.buffer);
      } else {
        deleteTabAudioBuffer(tabId);
      }
      const composedCorpusStyle = composeCorpusStyleDocument(
        latestCorpus.sharedStyle,
        latestCorpus.itemStyles?.[itemId]
      );
      const { doc: reconciledCorpusStyle } = reconcileStyleDocument(composedCorpusStyle, tg);
      useEditorStore.getState().activateCorpusEntry({
        tabId,
        itemId,
        tg,
        styleDoc: reconciledCorpusStyle,
        filename: item.tgRelPath,
        currentFilePath: tgNativePath,
        currentFileFormat: fileFormat,
        selection,
        playRange,
        audioName: audioEntry ? item.audioRelPath : '',
        audioOffset: alignedAudioOffset,
        audioDuration: audioEntry ? audioEntry.buffer.duration : 0,
        audioSampleRate: audioEntry ? audioEntry.buffer.sampleRate : 0,
        analysis: audioEntry ? audioEntry.analysis : null,
        loadSeq: seq,
        recoveryState: itemRecoveryState,
        itemPatch: {
          hasTextGrid,
          ipaPreview,
          duration: effectiveDuration > 0 ? effectiveDuration : item.duration,
          parseError,
          recoveryState: itemRecoveryState,
          baseFingerprint: baseFp ?? undefined
        },
        pendingAutoEditTarget,
        resetHistory: Boolean(opts?.resetHistory || parseError),
        initialDirty: loadedFromDraft
      });

      if (useEditorStore.getState().activeTabId === tabId) {
        if (parseError) {
          if (useEditorStore.getState().mode !== 'read') {
            autoReadOnlyByParseErrorRef.current = true;
            useEditorStore.getState().setMode('read');
          }
          showToast(`原文件解析损坏，已开启只读保护以防覆盖：${item.tgRelPath}`, true);
        } else if (itemRecoveryState?.readOnlyInspect) {
          if (useEditorStore.getState().mode !== 'read') {
            autoReadOnlyByParseErrorRef.current = true;
            useEditorStore.getState().setMode('read');
          }
          showToast(`「${item.tgRelPath}」含有损挽救或编码替换，已以兼容只读模式打开`);
        } else {
          if (autoReadOnlyByParseErrorRef.current) {
            autoReadOnlyByParseErrorRef.current = false;
            if (useEditorStore.getState().mode === 'read') {
              useEditorStore.getState().setMode('edit');
            }
          }
          if (itemRecoveryState && itemRecoveryState.saveGuard === 'must-confirm-overwrite') {
            showToast(`已以兼容模式打开「${item.tgRelPath}」，原文件未被修改`);
          }
        }
      }

      if (useEditorStore.getState().activeTabId === tabId) {
        if (audioEntry) {
          playerRef.current?.setBuffer(audioEntry.buffer, alignedAudioOffset);
          setAudioBuffer(audioEntry.buffer);
          const shouldAutoPlay = opts?.autoPlayOverride ?? latestCorpus.options.autoPlay;
          if (shouldAutoPlay) {
            const pStart = tg.xmin;
            const pEnd = tg.xmax;
            if (pEnd > pStart) {
              playerRef.current?.start(pStart, pEnd);
            }
          }
        } else {
          playerRef.current?.clear();
          setAudioBuffer(null);
        }
      }

      // Staggered idle preload for N+1 and N-1
      corpusPreloadTimerRef.current = window.setTimeout(() => {
        corpusPreloadTimerRef.current = null;
        if (corpusLoadSeqRef.current.get(tabId) !== seq) return;
        const curTab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
        if (!curTab || curTab.kind !== 'corpus' || !curTab.corpus) return;
        const curAdapter = getCorpusAdapter(curTab.corpus.projectId);
        if (!curAdapter) return;

        const filtered = filterCorpusItems(
          curTab.corpus.items,
          curTab.corpus.filter,
          !useEditorStore.getState().showCorpusStatusMarks
        );
        const navList = filtered.length > 0 ? filtered : curTab.corpus.items;
        const idx = navList.findIndex((it) => it.id === itemId);
        if (idx === -1) return;

        const neighbors = [navList[idx + 1], navList[idx - 1]].filter(
          (n): n is CorpusItemRecord => Boolean(n && !n.missing && n.audioRelPath)
        );
        void (async () => {
          for (const neighbor of neighbors) {
            if (corpusLoadSeqRef.current.get(tabId) !== seq) return;
            if (corpusAudioCache.has(projectId, neighbor.id)) continue;
            try {
              await loadCorpusAudioEntry(projectId, curAdapter, neighbor);
            } catch {
              // 静默忽略预加载失败
            }
          }
        })();
      }, 80);
      } finally {
        if (corpusLoadSeqRef.current.get(tabId) === seq) {
          useEditorStore.getState().setCorpusSwitchingForTab(tabId, false);
        }
      }
    },
    [
      flushActiveEdits,
      getItemBaseInfo,
      loadCorpusAudioEntry,
      setItemBaseInfo,
      showToast,
      stageCorpusItem,
      writeCorpusItemToDisk
    ]
  );

  const handleSwitchTab = useCallback(
    (tabId: string) => {
      const st = useEditorStore.getState();
      if (tabId === st.activeTabId) return;
      flushActiveEdits();
      const prevTab = useEditorStore.getState().tabs.find((t) => t.id === st.activeTabId);
      if (prevTab?.kind === 'corpus' && prevTab.corpus) {
        const staged = stageCorpusItem(prevTab.id, { flushRecoveryNow: true });
        if (useEditorStore.getState().corpusAutoSave && prevTab.corpus.writable) {
          if (staged) {
            void writeCorpusItemToDisk(prevTab.id, {
              itemId: staged.itemId,
              tg: staged.tg,
              format: staged.format,
              tgRelPath: staged.tgRelPath,
              draftUpdatedAt: staged.updatedAt,
              statusOverride: staged.statusOverride,
              recordOriginalBackup: true,
              writeProjectIndex: true
            });
          } else if (corpusDraftManager.isProjectIndexDirty(prevTab.corpus.projectId)) {
            void persistDiskProjectIndex(prevTab.id, { commitAllMeta: true });
          }
        }
      }
      playerRef.current?.stop(false);
      useEditorStore.getState().switchTab(tabId);
      syncParseErrorModeForTab(tabId);
      syncPlayerForTab(tabId);
    },
    [
      flushActiveEdits,
      persistDiskProjectIndex,
      stageCorpusItem,
      syncParseErrorModeForTab,
      syncPlayerForTab,
      writeCorpusItemToDisk
    ]
  );

  const openCorpusWithAdapter = useCallback(
    async (
      adapter: CorpusWorkspaceAdapter,
      opts?: {
        preferredItemId?: string | null;
        silent?: boolean;
        rethrowOnError?: boolean;
        sidebarOpen?: boolean;
        toastMessage?: string;
      }
    ): Promise<string | null> => {
      try {
        const probe = await probeRecoveryStorage();
        const scan = await adapter.scan();

        // Web FSA 适配器在 scan() 后才会生成带 FNV-1a 指纹的最终 rootKey，因此先 scan 再去重
        const st = useEditorStore.getState();
        const existingTab = st.findCorpusTabByRootKey(adapter.rootKey);
        if (existingTab) {
          disposeCorpusAdapter(adapter.projectId);
          handleSwitchTab(existingTab.id);
          if (!opts?.silent) {
            showToast(`已切换至已打开的文件夹：${existingTab.corpus?.projectName ?? adapter.projectName}`);
          }
          return existingTab.id;
        }

        if (scan.audioFiles.length === 0 && scan.textGridFiles.length === 0) {
          disposeCorpusAdapter(adapter.projectId);
          if (!opts?.silent) {
            showToast('该文件夹中未找到音频或 TextGrid 文件', true);
          }
          return null;
        }

        let existingProject = null;
        if (scan.hasProjectFile) {
          const projBytes = await adapter.readFileIfExists(scan.projectFileRelPath);
          if (projBytes) {
            existingProject = parseProjectFile(projBytes);
          }
        }

        let sniffedTemplate = null;
        if (
          (!existingProject || existingProject.tierTemplate.length === 0) &&
          scan.textGridFiles.length > 0
        ) {
          const sampleLimit = Math.min(scan.textGridFiles.length, 5);
          for (let i = 0; i < sampleLimit && !sniffedTemplate; i++) {
            try {
              const candEntry = scan.textGridFiles[i];
              const candBytes = await adapter.readFileIfExists(candEntry.relPath);
              if (!candBytes || candBytes.byteLength === 0) continue;
              const outcome = await getPlatformBridge().parsePraatFileWithRecovery(
                candBytes,
                candEntry.relPath,
                { allowRecovery: true, includeSnippets: false }
              );
              const firstTg = outcome.document.items.find(
                (it): it is Extract<CollectionItem, { type: 'TextGrid' }> => it.type === 'TextGrid'
              );
              if (firstTg && firstTg.tiers.length > 0) {
                sniffedTemplate = sniffTierTemplateFromTextGrid(firstTg);
              }
            } catch {
              // 尝试下一个标注文件，全部失败则回退默认层模板
            }
          }
        }

        const reconciled = reconcileProjectWithScan(scan, existingProject, sniffedTemplate);

        // 记录磁盘基线词条元数据与项目配置/样式（供单条保存索引合并、放弃修改还原与崩溃恢复对比使用）
        const diskBaselineMap: Record<string, CorpusItemRecord> = {};
        for (const it of reconciled.items) {
          diskBaselineMap[it.id] = { ...it };
        }
        corpusDiskItemsRef.current.set(adapter.projectId, diskBaselineMap);
        corpusDiskMetaRef.current.set(
          adapter.projectId,
          cloneCorpusDiskMeta({
            tierTemplate: reconciled.tierTemplate,
            defaultSaveFormat: reconciled.defaultSaveFormat,
            sharedStyle: reconciled.sharedStyle,
            itemStyles: reconciled.itemStyles
          })
        );

        // 检测异常退出残留恢复草稿（非破坏性，绝不自动覆盖原文件）
        let pendingRecovery: PendingCorpusRecoveryInfo | null = null;
        if (!shouldSkipRecovery(adapter.rootKey)) {
          try {
            const bundle = await loadProjectRecovery(adapter.rootKey);
            if (bundle && (bundle.drafts.length > 0 || hasRecoveryMetaDelta(bundle.project))) {
              let externalModifiedCount = 0;
              for (const d of bundle.drafts) {
                try {
                  const curStat = await adapter.statFile(d.tgRelPath);
                  if (hasExternalFileConflict(d.baseFingerprint, curStat, d.hadDiskTextGrid)) {
                    externalModifiedCount += 1;
                  }
                } catch {
                  // ignore stat errors
                }
              }
              pendingRecovery = { bundle, externalModifiedCount };
            }
          } catch {
            pendingRecovery = null;
          }

          try {
            const snaps = await listOriginalSnapshots(adapter.rootKey);
            if (snaps.length > 0) {
              const map: Record<string, number> = {};
              for (const snap of snaps) {
                map[snap.itemId] = snap.updatedAt;
              }
              setCorpusBackupTimes((prev) => ({ ...prev, [adapter.projectId]: map }));
            }
          } catch {
            // ignore snapshot listing errors
          }
        }

        const corpusState: CorpusProjectState = {
          projectId: adapter.projectId,
          rootKey: adapter.rootKey,
          projectName: reconciled.projectName,
          writable: adapter.writable,
          readOnlyReason: adapter.readOnlyReason,
          defaultSaveFormat: reconciled.defaultSaveFormat,
          tierTemplate: reconciled.tierTemplate,
          items: reconciled.items,
          itemMap: reconciled.itemMap,
          activeItemId: null,
          filter: { query: '', status: 'all' },
          options: reconciled.options,
          sidebarOpen: opts?.sidebarOpen ?? true,
          sidebarWidth: 272,
          dirtyCount: adapter.getPendingExportCount(),
          unsavedItemIds: [],
          projectIndexDirty: false,
          recoveryDegraded: probe.degraded,
          pendingRecoveryCount: pendingRecovery ? pendingRecovery.bundle.drafts.length : 0,
          loadSeq: 0,
          saveStatus: 'idle',
          lastSaveError: null,
          wordListMeta: reconciled.wordListMeta,
          ...(reconciled.sharedStyle ? { sharedStyle: reconciled.sharedStyle } : {}),
          ...(reconciled.itemStyles ? { itemStyles: reconciled.itemStyles } : {})
        };

        flushActiveEdits();
        playerRef.current?.stop(false);
        autoReadOnlyByParseErrorRef.current = false;
        const tabId = useEditorStore.getState().openCorpusTab(corpusState, { activate: true });

        if (pendingRecovery) {
          setCorpusPendingRecoveries((prev) => ({
            ...prev,
            [adapter.projectId]: pendingRecovery!
          }));
          setOrphanRecoveryProjects((prev) => prev.filter((p) => p.projectKey !== adapter.rootKey));
        }

        // 打开文件夹仅浏览，严禁静默创建 .tgrid-project.json

        const preferredItem = opts?.preferredItemId
          ? reconciled.itemMap[opts.preferredItemId]
          : null;
        const initialItemId =
          preferredItem && !preferredItem.missing ? preferredItem.id : reconciled.activeItemId;

        if (initialItemId) {
          await switchCorpusEntry(tabId, initialItemId, {
            autoFocus: !opts?.silent,
            autoPlayOverride: opts?.silent ? false : undefined,
            skipFlushPrev: true
          });
        }

        if (!opts?.silent) {
          if (opts?.toastMessage) {
            showToast(opts.toastMessage);
          } else {
            const doneCount = reconciled.items.filter((it) => it.status === 'done').length;
            showToast(
              `已打开文件夹：${reconciled.projectName}（已完成 ${doneCount} / 共 ${reconciled.items.length} 条）`
            );
          }
        }
        return tabId;
      } catch (err) {
        disposeCorpusAdapter(adapter.projectId);
        corpusDiskItemsRef.current.delete(adapter.projectId);
        corpusBaseFpRef.current.delete(adapter.projectId);
        if (opts?.rethrowOnError) {
          throw err;
        }
        if (!opts?.silent) {
          showToast(`打开文件夹失败：${String(err)}`, true);
        }
        return null;
      }
    },
    [flushActiveEdits, handleSwitchTab, showToast, switchCorpusEntry]
  );

  const handleOpenCorpusFolder = useCallback(async () => {
    try {
      if (isDesktop) {
        const adapter = await openTauriCorpusAdapter(getPlatformBridge());
        if (adapter) {
          await openCorpusWithAdapter(adapter);
        }
        return;
      }
      if (isWebDirectoryPickerSupported()) {
        const adapter = await openWebFsaCorpusAdapter();
        if (adapter) {
          await openCorpusWithAdapter(adapter);
        }
        return;
      }
      const input = corpusDirInputRef.current;
      if (input) {
        input.setAttribute('webkitdirectory', '');
        input.setAttribute('directory', '');
        input.click();
      }
    } catch (err) {
      showToast(`打开文件夹失败：${String(err)}`, true);
    }
  }, [isDesktop, openCorpusWithAdapter, showToast]);

  const clearExportedCorpusDrafts = useCallback(
    async (tabId: string) => {
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;
      const adapter = getCorpusAdapter(corpus.projectId);
      corpusDraftManager.clearProject(corpus.projectId);
      if (!shouldSkipRecovery(corpus.rootKey)) {
        await deleteProjectRecovery(corpus.rootKey);
      }
      if (adapter?.clearPendingExports) {
        await adapter.clearPendingExports();
      }
      if (corpus.activeItemId) {
        markTabSaved(tabId);
      }
      for (const it of corpus.items) {
        useEditorStore.getState().markCorpusEntryHistorySaved(it.id, tabId);
      }
      syncCorpusUnsavedToStore(tabId);
      showToast('已清空已导出的本地暂存');
    },
    [markTabSaved, showToast, syncCorpusUnsavedToStore]
  );

  const handleExportCorpusZip = useCallback(
    async (tabId?: string): Promise<boolean> => {
      const st = useEditorStore.getState();
      const targetTabId = tabId ?? st.activeTabId;
      const tab = st.tabs.find((t) => t.id === targetTabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return false;
      const corpus = tab.corpus;
      const adapter = getCorpusAdapter(corpus.projectId);
      if (!adapter) return false;

      setExportingCorpusZip(true);
      try {
        if (targetTabId === st.activeTabId) {
          flushActiveEdits();
        }
        if (corpus.activeItemId) {
          stageCorpusItem(targetTabId, { flushRecoveryNow: true });
        }

        const latestTab = useEditorStore.getState().tabs.find((t) => t.id === targetTabId);
        const latestCorpus = latestTab?.kind === 'corpus' ? latestTab.corpus : corpus;
        const bridge = getPlatformBridge();
        const drafts = corpusDraftManager.getProjectDrafts(corpus.projectId);
        const overrides: CorpusZipOverrideEntry[] = [];

        for (const d of drafts) {
          const bytes = await bridge.serializeTextGrid(d.tg, d.format);
          overrides.push({ relPath: d.tgRelPath, bytes });
        }

        if (latestCorpus && (overrides.length > 0 || corpusDraftManager.isProjectIndexDirty(corpus.projectId))) {
          overrides.push({
            relPath: CORPUS_PROJECT_FILENAME,
            bytes: serializeProjectFile(latestCorpus)
          });
        }

        const { bytes, fileCount } = await adapter.exportModifiedZip(bridge, overrides);
        if (fileCount === 0) {
          showToast('当前没有可导出的修改文件');
          return true;
        }
        const zipName = `${corpus.projectName || 'corpus'}_modified.zip`;
        if (isDesktop && typeof bridge.saveNativeFileDialog === 'function') {
          const savedPath = await bridge.saveNativeFileDialog(
            zipName,
            [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
            bytes,
            { title: '导出修改文件包 (.zip)' }
          );
          if (!savedPath) return false;
          const savedName = getPathBaseName(savedPath);
          if (!corpus.writable) {
            showToast(`已导出修改包 ${savedName}（含 ${fileCount} 个文件）`, false, {
              label: '清空已导出暂存',
              onClick: () => void clearExportedCorpusDrafts(targetTabId)
            });
          } else {
            showToast(
              `已导出草稿备份包 ${savedName}（含 ${fileCount} 个文件）`,
              false,
              makeRevealAction(savedPath)
            );
          }
          return true;
        }
        triggerBlobDownload(new Blob([bytes as BlobPart], { type: 'application/zip' }), zipName);
        if (!corpus.writable) {
          showToast(`已导出修改包 ${zipName}（含 ${fileCount} 个文件）`, false, {
            label: '清空已导出暂存',
            onClick: () => void clearExportedCorpusDrafts(targetTabId)
          });
        } else {
          showToast(`已导出草稿备份包 ${zipName}（含 ${fileCount} 个文件）`);
        }
        return true;
      } catch (err) {
        showToast(`导出修改包失败：${String(err)}`, true);
        return false;
      } finally {
        setExportingCorpusZip(false);
      }
    },
    [clearExportedCorpusDrafts, flushActiveEdits, isDesktop, makeRevealAction, showToast, stageCorpusItem]
  );

  handleExportCorpusZipRef.current = handleExportCorpusZip;

  const executeRevertCorpusEntryToDisk = useCallback(
    async (tabId: string, itemId: string) => {
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;
      const projectId = corpus.projectId;
      const item = corpus.itemMap[itemId];
      if (!item) return;

      corpusDraftManager.deleteDraft(projectId, itemId);
      if (!shouldSkipRecovery(corpus.rootKey)) {
        await deleteItemDraftRecovery(corpus.rootKey, itemId);
      }

      const diskItem = corpusDiskItemsRef.current.get(projectId)?.[itemId];
      if (diskItem) {
        useEditorStore.getState().updateCorpusItemMeta(
          itemId,
          {
            status: diskItem.status,
            ipaPreview: diskItem.ipaPreview,
            note: diskItem.note,
            hasTextGrid: diskItem.hasTextGrid,
            updatedAt: diskItem.updatedAt,
            parseError: undefined
          },
          tabId
        );
      }
      useEditorStore.getState().clearCorpusEntryHistory(itemId, tabId);
      syncCorpusUnsavedToStore(tabId);

      if (corpus.activeItemId === itemId) {
        await switchCorpusEntry(tabId, itemId, {
          autoFocus: false,
          autoPlayOverride: false,
          skipFlushPrev: true,
          resetHistory: true,
          ignoreDraft: true
        });
      }
      showToast(`已还原为磁盘原文件：${item.label || item.id}`);
    },
    [showToast, switchCorpusEntry, syncCorpusUnsavedToStore]
  );

  const revertCorpusEntryToDisk = useCallback(
    (tabId: string, itemId: string) => {
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const item = tab.corpus.itemMap[itemId];
      if (!item) return;
      setCorpusConfirmModal({
        title: '还原为磁盘原文件',
        description: `确定放弃「${item.label || item.id}」的未保存修改，并重新读取磁盘原文件吗？未保存的更改将被清空。`,
        detail: item.tgRelPath,
        confirmLabel: '确认还原',
        confirmTone: 'danger',
        onConfirm: () => executeRevertCorpusEntryToDisk(tabId, itemId)
      });
    },
    [executeRevertCorpusEntryToDisk]
  );

  const executeDiscardAllCorpusDrafts = useCallback(
    async (tabId: string) => {
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;
      const projectId = corpus.projectId;
      const activeId = corpus.activeItemId;

      corpusDraftManager.clearProject(projectId);
      if (!shouldSkipRecovery(corpus.rootKey)) {
        await deleteProjectRecovery(corpus.rootKey);
      }

      const diskMap = corpusDiskItemsRef.current.get(projectId);
      if (diskMap) {
        for (const it of corpus.items) {
          const base = diskMap[it.id];
          if (base) {
            useEditorStore.getState().updateCorpusItemMeta(
              it.id,
              {
                status: base.status,
                ipaPreview: base.ipaPreview,
                note: base.note,
                hasTextGrid: base.hasTextGrid,
                updatedAt: base.updatedAt
              },
              tabId
            );
          }
          useEditorStore.getState().clearCorpusEntryHistory(it.id, tabId);
        }
      }
      const diskMeta = corpusDiskMetaRef.current.get(projectId);
      if (diskMeta) {
        const restoredMeta = cloneCorpusDiskMeta(diskMeta);
        useEditorStore.getState().setCorpusStyleData(
          {
            sharedStyle: restoredMeta.sharedStyle,
            itemStyles: restoredMeta.itemStyles
          },
          tabId
        );
        useEditorStore.getState().setCorpusSaveState(
          {
            tierTemplate: restoredMeta.tierTemplate,
            defaultSaveFormat: restoredMeta.defaultSaveFormat
          },
          tabId
        );
      }
      syncCorpusUnsavedToStore(tabId);

      if (activeId) {
        await switchCorpusEntry(tabId, activeId, {
          autoFocus: false,
          autoPlayOverride: false,
          skipFlushPrev: true,
          resetHistory: true,
          ignoreDraft: true
        });
      }
      showToast('已放弃全部未保存修改');
    },
    [showToast, switchCorpusEntry, syncCorpusUnsavedToStore]
  );

  const discardAllCorpusDrafts = useCallback(
    (tabId: string) => {
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const count = Math.max(
        corpusDraftManager.getDirtyCount(tab.corpus.projectId),
        tab.isDirty ? 1 : 0
      );
      setCorpusConfirmModal({
        title: '放弃全部未保存修改',
        description: `确定放弃「${tab.corpus.projectName}」中的全部 ${count} 条未保存修改吗？本地暂存与恢复草稿将被清空，原文件夹不受影响。`,
        confirmLabel: '放弃全部',
        confirmTone: 'danger',
        onConfirm: () => executeDiscardAllCorpusDrafts(tabId)
      });
    },
    [executeDiscardAllCorpusDrafts]
  );

  const restoreOriginalSnapshot = useCallback(
    async (tabId: string, itemId: string) => {
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;
      const item = corpus.itemMap[itemId];
      if (!item) return;

      const snap = await getOriginalSnapshot(corpus.rootKey, itemId);
      if (!snap || snap.bytes.byteLength === 0) {
        showToast('未找到该词条的编辑前原件备份', true);
        return;
      }

      try {
        const bridge = getPlatformBridge();
        const outcome = await bridge.parsePraatFileWithRecovery(snap.bytes, snap.tgRelPath, {
          allowRecovery: true,
          includeSnippets: false
        });
        const restoredTg = outcome.document.items.find(
          (it): it is Extract<CollectionItem, { type: 'TextGrid' }> => it.type === 'TextGrid'
        );
        if (!restoredTg) {
          showToast('备份文件中未包含有效的 TextGrid 对象', true);
          return;
        }
        await prefetchTrigraphCache(restoredTg, bridge);

        if (useEditorStore.getState().activeTabId !== tabId) {
          handleSwitchTab(tabId);
        }
        if (useEditorStore.getState().tabs.find((t) => t.id === tabId)?.corpus?.activeItemId !== itemId) {
          await switchCorpusEntry(tabId, itemId, {
            autoFocus: false,
            autoPlayOverride: false
          });
        }

        const st = useEditorStore.getState();
        if (st.mode === 'read') {
          st.setMode('edit');
        }
        st.commitTgMutation(
          (draft) => {
            draft.name = restoredTg.name;
            draft.xmin = restoredTg.xmin;
            draft.xmax = restoredTg.xmax;
            draft.tiers = restoredTg.tiers.map((t) => cloneTier(t));
          },
          null,
          {
            type: 'normalize-tg',
            title: '恢复为编辑前备份',
            detail: item.tgRelPath,
            icon: 'history'
          }
        );
        stageCorpusItem(tabId, { flushRecoveryNow: true });
        showToast('已载入编辑前原件备份（可撤销，确认无误后按 Ctrl+S 保存回原文件）');
      } catch (err) {
        showToast(`恢复原件备份失败：${String(err)}`, true);
      }
    },
    [handleSwitchTab, showToast, stageCorpusItem, switchCorpusEntry]
  );

  const handleToggleCorpusAutoSave = useCallback(() => {
    const st = useEditorStore.getState();
    const tab = st.tabs.find((t) => t.id === st.activeTabId);
    const corpus = tab?.kind === 'corpus' ? tab.corpus : null;
    if (corpus && !corpus.writable) {
      showToast(corpus.readOnlyReason || '当前只读模式无法直接写回磁盘，不支持开启自动保存', true);
      return;
    }

    if (st.corpusAutoSave) {
      if (corpusAutoSaveTimerRef.current !== null) {
        window.clearTimeout(corpusAutoSaveTimerRef.current);
        corpusAutoSaveTimerRef.current = null;
      }
      setCorpusAutoSave(false);
      showToast('已关闭自动保存，后续修改将先暂存在待保存区');
      return;
    }

    flushActiveEdits();
    const dirtyWritableCorpusTabs: Array<{ tabId: string; unsavedCount: number }> = [];
    for (const t of useEditorStore.getState().tabs) {
      if (t.kind !== 'corpus' || !t.corpus || !t.corpus.writable) continue;
      if (t.corpus.activeItemId) {
        stageCorpusItem(t.id, { flushRecoveryNow: true });
      }
      const cnt = corpusDraftManager.getDirtyCount(t.corpus.projectId);
      const idxDirty = corpusDraftManager.isProjectIndexDirty(t.corpus.projectId);
      if (cnt > 0 || idxDirty) {
        dirtyWritableCorpusTabs.push({ tabId: t.id, unsavedCount: cnt });
      }
    }

    if (dirtyWritableCorpusTabs.length === 0) {
      setCorpusAutoSave(true);
      showToast('已开启自动保存（覆写原文件前会自动保留 7 天原件备份）');
      return;
    }

    const totalPending = dirtyWritableCorpusTabs.reduce((acc, x) => acc + x.unsavedCount, 0);
    setCorpusConfirmModal({
      title: '开启自动保存',
      description:
        totalPending > 0
          ? `开启自动保存后，后续修改将在停顿约 1 秒后及切换词条时自动覆盖原文件夹中的文件（首次覆盖前会保留 7 天原件备份）。是否先保存当前已修改的 ${totalPending} 条词条？`
          : '开启自动保存后，后续修改将自动写回原文件夹。是否先保存当前的项目状态变更？',
      confirmLabel: '保存并开启',
      confirmTone: 'primary',
      onConfirm: async () => {
        for (const entry of dirtyWritableCorpusTabs) {
          const ok = await saveAllCorpusEntriesRef.current(entry.tabId);
          if (!ok) return;
        }
        setCorpusAutoSave(true);
        showToast('已保存当前修改并开启自动保存');
      }
    });
  }, [flushActiveEdits, setCorpusAutoSave, showToast, stageCorpusItem]);

  const handleRestoreRecoveryToDrafts = useCallback(
    async (tabId: string) => {
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;
      const pending = corpusPendingRecoveries[corpus.projectId];
      if (!pending) return;

      setRecoveryBusy(true);
      try {
        let restoredActive = false;
        for (const d of pending.bundle.drafts) {
          if (!corpus.itemMap[d.itemId]) continue;
          corpusDraftManager.setDraft(corpus.projectId, {
            itemId: d.itemId,
            tgRelPath: d.tgRelPath,
            tg: d.tg,
            format: d.format,
            baseFingerprint: d.baseFingerprint,
            hadDiskTextGrid: d.hadDiskTextGrid,
            ipaPreview: d.ipaPreview,
            statusOverride: d.statusOverride,
            noteOverride: d.noteOverride,
            updatedAt: d.updatedAt
          });
          useEditorStore.getState().updateCorpusItemMeta(
            d.itemId,
            {
              ipaPreview: d.ipaPreview,
              ...(d.statusOverride ? { status: d.statusOverride } : {}),
              ...(d.noteOverride !== undefined ? { note: d.noteOverride } : {})
            },
            tabId
          );
          if (d.itemId === corpus.activeItemId) {
            restoredActive = true;
          }
        }

        const projMetaDelta = pending.bundle.project?.metaDelta;
        let appliedProjectMeta = false;
        if (projMetaDelta?.tierTemplate && projMetaDelta.tierTemplate.length > 0) {
          useEditorStore.getState().setCorpusSaveState(
            {
              tierTemplate: projMetaDelta.tierTemplate.map((t) => ({ name: t.name, kind: t.kind }))
            },
            tabId
          );
          appliedProjectMeta = true;
        }
        if (projMetaDelta?.defaultSaveFormat) {
          useEditorStore.getState().setCorpusSaveState(
            { defaultSaveFormat: projMetaDelta.defaultSaveFormat },
            tabId
          );
          appliedProjectMeta = true;
        }
        const itemMetaDelta = projMetaDelta?.itemMeta;
        if (itemMetaDelta) {
          for (const [itemId, delta] of Object.entries(itemMetaDelta)) {
            if (!corpus.itemMap[itemId]) continue;
            useEditorStore.getState().updateCorpusItemMeta(
              itemId,
              {
                ...(delta.status ? { status: delta.status } : {}),
                ...(delta.note !== undefined ? { note: delta.note } : {}),
                ...(delta.ipaPreview !== undefined ? { ipaPreview: delta.ipaPreview } : {})
              },
              tabId
            );
            appliedProjectMeta = true;
          }
        }
        if (appliedProjectMeta) {
          corpusDraftManager.setProjectIndexDirty(corpus.projectId, true);
        }

        setCorpusPendingRecoveries((prev) => {
          const next = { ...prev };
          delete next[corpus.projectId];
          return next;
        });
        useEditorStore.getState().syncCorpusUnsavedState({ pendingRecoveryCount: 0 }, tabId);
        syncCorpusUnsavedToStore(tabId);

        if (restoredActive && corpus.activeItemId) {
          await switchCorpusEntry(tabId, corpus.activeItemId, {
            autoFocus: false,
            autoPlayOverride: false,
            skipFlushPrev: true,
            resetHistory: true
          });
        }
        showToast(
          `已恢复 ${pending.bundle.drafts.length} 条草稿到待保存区（原文件夹未改动，确认后请保存）`
        );
      } finally {
        setRecoveryBusy(false);
      }
    },
    [corpusPendingRecoveries, showToast, switchCorpusEntry, syncCorpusUnsavedToStore]
  );

  const handleExportRecoveryZip = useCallback(
    async (tabId: string) => {
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;
      const pending = corpusPendingRecoveries[corpus.projectId];
      if (!pending || pending.bundle.drafts.length === 0) return;

      setRecoveryBusy(true);
      try {
        const bridge = getPlatformBridge();
        const entries: CorpusZipOverrideEntry[] = [];
        for (const d of pending.bundle.drafts) {
          const bytes = await bridge.serializeTextGrid(d.tg, d.format);
          entries.push({ relPath: d.tgRelPath, bytes });
        }
        const { bytes, fileCount } = await buildCorpusZipFromEntries(bridge, entries);
        const zipName = `${corpus.projectName || 'corpus'}_recovery.zip`;
        triggerBlobDownload(new Blob([bytes as BlobPart], { type: 'application/zip' }), zipName);
        showToast(`已导出恢复草稿 ${zipName}（含 ${fileCount} 个文件）`);
      } catch (err) {
        showToast(`导出恢复草稿失败：${String(err)}`, true);
      } finally {
        setRecoveryBusy(false);
      }
    },
    [corpusPendingRecoveries, showToast]
  );

  const handleDiscardRecoveryDrafts = useCallback(
    async (tabId: string) => {
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;

      setRecoveryBusy(true);
      try {
        if (!shouldSkipRecovery(corpus.rootKey)) {
          await deleteProjectRecovery(corpus.rootKey);
        }
        setCorpusPendingRecoveries((prev) => {
          const next = { ...prev };
          delete next[corpus.projectId];
          return next;
        });
        useEditorStore.getState().syncCorpusUnsavedState({ pendingRecoveryCount: 0 }, tabId);
        showToast('已放弃残留恢复草稿，当前以磁盘原文件为准');
      } finally {
        setRecoveryBusy(false);
      }
    },
    [showToast]
  );

  const handleConflictOverwrite = useCallback(async () => {
    const dlg = corpusConflictModalRef.current;
    if (!dlg || corpusConflictBusy) return;
    setCorpusConflictBusy(true);
    try {
      const outcome = await writeCorpusItemToDisk(dlg.tabId, {
        itemId: dlg.itemId,
        tg: dlg.tg,
        format: dlg.format,
        tgRelPath: dlg.tgRelPath,
        draftUpdatedAt: dlg.draftUpdatedAt,
        statusOverride: dlg.statusOverride,
        skipConflictCheck: true,
        recordOriginalBackup: true,
        writeProjectIndex: true
      });
      setCorpusConflictModal(null);
      if (outcome === 'saved') {
        showToast(`已覆盖保存：${dlg.tgRelPath}`);
      } else {
        showToast('覆盖保存失败，草稿已保留', true);
      }
    } finally {
      setCorpusConflictBusy(false);
    }
  }, [corpusConflictBusy, showToast, writeCorpusItemToDisk]);

  const handleConflictSaveCopy = useCallback(async () => {
    const dlg = corpusConflictModalRef.current;
    if (!dlg || corpusConflictBusy) return;
    const adapter = getCorpusAdapter(dlg.projectId);
    if (!adapter) return;
    setCorpusConflictBusy(true);
    try {
      const bridge = getPlatformBridge();
      const bytes = await bridge.serializeTextGrid(dlg.tg, dlg.format);
      const stem = getBaseStem(dlg.tgRelPath);
      const copyRelPath = `${stem}_conflict_${formatConflictStamp()}.TextGrid`;
      await adapter.writeFile(copyRelPath, bytes);
      setCorpusConflictModal(null);
      showToast(`已另存副本：${copyRelPath}（原文件保持未改，草稿仍保留在待保存区）`);
    } catch (err) {
      showToast(`另存副本失败：${String(err)}`, true);
    } finally {
      setCorpusConflictBusy(false);
    }
  }, [corpusConflictBusy, showToast]);

  const handleConflictReloadDisk = useCallback(async () => {
    const dlg = corpusConflictModalRef.current;
    if (!dlg || corpusConflictBusy) return;
    setCorpusConflictBusy(true);
    try {
      setCorpusConflictModal(null);
      await executeRevertCorpusEntryToDisk(dlg.tabId, dlg.itemId);
    } finally {
      setCorpusConflictBusy(false);
    }
  }, [corpusConflictBusy, executeRevertCorpusEntryToDisk]);

  const handleRebuildCorruptCorpusItem = useCallback(
    async (tabId: string, itemId: string) => {
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;
      const item = corpus.itemMap[itemId];
      if (!item) return;
      const adapter = getCorpusAdapter(corpus.projectId);
      if (!adapter) return;

      try {
        const rawBytes = await adapter.readFileIfExists(item.tgRelPath);
        if (rawBytes && rawBytes.length > 0 && corpus.writable) {
          const backupRel = `${getBaseStem(item.tgRelPath)}_corrupt_${formatConflictStamp()}.TextGrid.bak`;
          await adapter.writeFile(backupRel, rawBytes);
          showToast(`已备份损坏原文件为 ${backupRel}，正在按模板重建`);
        }
        useEditorStore.getState().updateCorpusItemMeta(
          itemId,
          { parseError: undefined, hasTextGrid: false },
          tabId
        );
        const audioEntry = corpusAudioCache.get(corpus.projectId, itemId);
        const freshTg = buildTextGridFromTemplate(
          corpus.tierTemplate,
          audioEntry ? audioEntry.buffer.duration : item.duration ?? 1.0,
          item.id,
          null
        );
        const composedRebuildStyle = composeCorpusStyleDocument(
          corpus.sharedStyle,
          corpus.itemStyles?.[itemId]
        );
        const { doc: reconciledRebuildStyle } = reconcileStyleDocument(composedRebuildStyle, freshTg);
        useEditorStore.getState().activateCorpusEntry({
          tabId,
          itemId,
          tg: freshTg,
          styleDoc: reconciledRebuildStyle,
          filename: item.tgRelPath,
          currentFilePath: adapter.resolveNativePath(item.tgRelPath),
          currentFileFormat: corpus.defaultSaveFormat || 'longText',
          audioName: audioEntry ? item.audioRelPath : '',
          audioOffset: 0,
          audioDuration: audioEntry ? audioEntry.buffer.duration : 0,
          audioSampleRate: audioEntry ? audioEntry.buffer.sampleRate : 0,
          analysis: audioEntry ? audioEntry.analysis : null,
          itemPatch: { parseError: undefined, hasTextGrid: false },
          resetHistory: true,
          initialDirty: true
        });
        useEditorStore.getState().setMode('edit');
        stageCorpusItem(tabId, { forceStage: true, flushRecoveryNow: true });
      } catch (err) {
        showToast(`备份重建失败：${String(err)}`, true);
      }
    },
    [showToast, stageCorpusItem]
  );

  const handleCorpusStep = useCallback(
    async (delta: -1 | 1) => {
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === st.activeTabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;
      const effectiveStatus = st.showCorpusStatusMarks ? corpus.filter.status : 'all';
      const hasActiveFilter = Boolean(corpus.filter.query.trim()) || effectiveStatus !== 'all';
      const filtered = filterCorpusItems(corpus.items, corpus.filter, !st.showCorpusStatusMarks);
      const navList = hasActiveFilter ? filtered : corpus.items;
      if (navList.length === 0) {
        if (hasActiveFilter) {
          showToast('当前筛选结果为空');
        }
        return;
      }

      const curIdx = corpus.activeItemId
        ? navList.findIndex((it) => it.id === corpus.activeItemId)
        : -1;
      let nextIdx = curIdx === -1 ? (delta > 0 ? 0 : navList.length - 1) : curIdx + delta;
      while (nextIdx >= 0 && nextIdx < navList.length && navList[nextIdx].missing) {
        nextIdx += delta;
      }
      if (nextIdx < 0 || nextIdx >= navList.length) {
        showToast(delta < 0 ? '已是第一条词条' : '已是最后一条词条');
        return;
      }
      await switchCorpusEntry(tab.id, navList[nextIdx].id, { autoFocus: true });
    },
    [showToast, switchCorpusEntry]
  );

  const handleCorpusMarkAndNext = useCallback(
    async (status: CorpusItemStatus) => {
      flushActiveEdits();
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === st.activeTabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus || !tab.corpus.activeItemId) return;
      const corpus = tab.corpus;
      const activeItemId = tab.corpus.activeItemId;
      const activeItem = corpus.itemMap[activeItemId];
      if (!activeItem || activeItem.parseError) {
        showToast('当前词条原文件已损坏，请先通过上方横幅另存或重建', true);
        return;
      }
      if (
        status === 'done' &&
        activeItem.recoveryState?.saveGuard === 'must-confirm-overwrite'
      ) {
        showToast('当前词条为兼容修复载入，请先确认并保存修复结果后再标记为已完成', true);
        return;
      }

      // Resolve next target BEFORE updating status so filtering by 'todo' advances smoothly
      const filtered = filterCorpusItems(corpus.items, corpus.filter, !st.showCorpusStatusMarks);
      const navList = filtered.length > 0 ? filtered : corpus.items;
      const curIdx = navList.findIndex((it) => it.id === corpus.activeItemId);
      let nextItem: CorpusItemRecord | null = null;
      if (curIdx >= 0) {
        for (let i = curIdx + 1; i < navList.length; i++) {
          if (!navList[i].missing) {
            nextItem = navList[i];
            break;
          }
        }
      }

      // 默认手动模式下：仅暂存到内存草稿区与本地恢复缓存，严禁静默写盘
      const staged = stageCorpusItem(tab.id, {
        forceStage: status === 'done' || status !== activeItem.status,
        statusOverride: status,
        flushRecoveryNow: true,
        markProjectIndexDirty: true
      });

      const itemUnderSaveGuard =
        activeItem.recoveryState?.saveGuard === 'must-confirm-overwrite';
      if (
        !itemUnderSaveGuard &&
        useEditorStore.getState().corpusAutoSave &&
        corpus.writable &&
        staged
      ) {
        const outcome = await writeCorpusItemToDisk(tab.id, {
          itemId: staged.itemId,
          tg: staged.tg,
          format: staged.format,
          tgRelPath: staged.tgRelPath,
          draftUpdatedAt: staged.updatedAt,
          statusOverride: status,
          recordOriginalBackup: true,
          writeProjectIndex: true
        });
        if (outcome === 'conflict') {
          showToast(`「${staged.tgRelPath}」被外部修改，已保留在待保存区，请手动核对保存`, true);
          return;
        }
        if (outcome !== 'saved') {
          return;
        }
      }

      if (nextItem) {
        await switchCorpusEntry(tab.id, nextItem.id, { autoFocus: true, skipFlushPrev: true });
      } else {
        const labelMap: Record<CorpusItemStatus, string> = {
          todo: '未标',
          done: '已完成',
          doubt: '存疑',
          trash: '需重录'
        };
        showToast(`已标记为${labelMap[status]}（已是最后一条词条）`);
      }
    },
    [
      flushActiveEdits,
      showToast,
      stageCorpusItem,
      switchCorpusEntry,
      syncCorpusUnsavedToStore,
      writeCorpusItemToDisk
    ]
  );

  const handleCorpusSetStatus = useCallback(
    async (status: CorpusItemStatus) => {
      flushActiveEdits();
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === st.activeTabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus || !tab.corpus.activeItemId) return;
      const corpus = tab.corpus;
      const activeItemId = tab.corpus.activeItemId;
      const activeItem = corpus.itemMap[activeItemId];
      if (!activeItem || activeItem.parseError) return;
      if (
        status === 'done' &&
        activeItem.recoveryState?.saveGuard === 'must-confirm-overwrite'
      ) {
        showToast('当前词条为兼容修复载入，请先确认并保存修复结果后再标记为已完成', true);
        return;
      }

      const staged = stageCorpusItem(tab.id, {
        forceStage: status === 'done' || status !== activeItem.status,
        statusOverride: status,
        flushRecoveryNow: true,
        markProjectIndexDirty: true
      });

      const itemUnderSaveGuard =
        activeItem.recoveryState?.saveGuard === 'must-confirm-overwrite';
      if (
        !itemUnderSaveGuard &&
        useEditorStore.getState().corpusAutoSave &&
        corpus.writable &&
        staged
      ) {
        await writeCorpusItemToDisk(tab.id, {
          itemId: staged.itemId,
          tg: staged.tg,
          format: staged.format,
          tgRelPath: staged.tgRelPath,
          draftUpdatedAt: staged.updatedAt,
          statusOverride: status,
          recordOriginalBackup: true,
          writeProjectIndex: true
        });
      }
    },
    [flushActiveEdits, showToast, stageCorpusItem, syncCorpusUnsavedToStore, writeCorpusItemToDisk]
  );

  const handleCorpusSetItemStatus = useCallback(
    async (itemId: string, status: CorpusItemStatus) => {
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === st.activeTabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      if (itemId === tab.corpus.activeItemId) {
        await handleCorpusSetStatus(status);
        return;
      }
      const targetItem = tab.corpus.itemMap[itemId];
      if (!targetItem) return;
      if (
        status === 'done' &&
        (targetItem.parseError ||
          targetItem.recoveryState?.saveGuard === 'must-confirm-overwrite')
      ) {
        showToast(
          targetItem.parseError
            ? '原标注文件解析损坏，请先重建或修复后再标记为已完成'
            : '该词条为兼容修复载入，请先确认并保存修复后再标记为已完成',
          true
        );
        return;
      }
      const now = Date.now();
      st.updateCorpusItemMeta(itemId, { status, updatedAt: now }, tab.id);
      const existingDraft = corpusDraftManager.getDraft(tab.corpus.projectId, itemId);
      if (existingDraft) {
        corpusDraftManager.setDraft(tab.corpus.projectId, {
          ...existingDraft,
          statusOverride: status,
          updatedAt: now
        });
      }
      corpusDraftManager.setProjectIndexDirty(tab.corpus.projectId, true);
      syncCorpusUnsavedToStore(tab.id);

      if (useEditorStore.getState().corpusAutoSave && tab.corpus.writable) {
        await persistDiskProjectIndex(tab.id, {
          commitAllMeta: corpusDraftManager.getDirtyCount(tab.corpus.projectId) === 0
        });
      } else {
        void persistRecoveryForProjectMeta(tab.id);
      }
    },
    [
      handleCorpusSetStatus,
      persistDiskProjectIndex,
      persistRecoveryForProjectMeta,
      showToast,
      syncCorpusUnsavedToStore
    ]
  );

  const corpusBatchTierBusyRef = useRef(false);

  const handleBatchDeleteCorpusTier = useCallback(
    async (tierIndex: number) => {
      flushActiveEdits();
      const st0 = useEditorStore.getState();
      const tab = st0.tabs.find((t) => t.id === st0.activeTabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus || !tab.corpus.activeItemId) return;
      if (corpusBatchTierBusyRef.current) {
        showToast('正在执行批量层级操作，请稍候…');
        return;
      }

      const tabId = tab.id;
      const corpus = tab.corpus;
      const projectId = corpus.projectId;
      const activeItemId = corpus.activeItemId;
      const sourceTier = st0.tg.tiers[tierIndex];
      if (!sourceTier) return;
      if (st0.tg.tiers.length <= 1) {
        showToast('至少需保留 1 个层级，无法继续删除', true);
        return;
      }

      const adapter = getCorpusAdapter(projectId);
      if (!adapter) return;

      const spec: BatchDeleteTierSpec = {
        tierName: sourceTier.name,
        tierKind: sourceTier.kind,
        tierIndex
      };
      const tierLabel = sourceTier.name.trim() || `第 ${tierIndex + 1} 层`;

      corpusBatchTierBusyRef.current = true;
      let deletedCount = 0;
      let skippedLastTierCount = 0;
      let skippedNotFoundCount = 0;
      let skippedErrorCount = 0;
      const bridge = getPlatformBridge();
      const skipRecovery = shouldSkipRecovery(corpus.rootKey);
      const recoveryMetaCtx = {
        projectName: corpus.projectName,
        mode: adapter.mode ?? (corpus.writable ? 'tauri' : 'web-fallback'),
        nativeDirPath: adapter.nativeDirPath
      };

      const prevTargetTierIdx = corpus.options.targetTierIndex;
      let nextTargetTierIdx = prevTargetTierIdx;
      if (tierIndex < prevTargetTierIdx) {
        nextTargetTierIdx = Math.max(0, prevTargetTierIdx - 1);
      } else if (tierIndex === prevTargetTierIdx) {
        const survivingTiers = st0.tg.tiers.filter((_, i) => i !== tierIndex);
        const firstIv = survivingTiers.findIndex((t) => t.kind === 'intervalTier');
        nextTargetTierIdx =
          firstIv >= 0 ? firstIv : Math.max(0, Math.min(prevTargetTierIdx, survivingTiers.length - 1));
      }

      const buildDeleteMap = (prevLen: number, delIdx: number) => {
        const m = new Map<number, number>();
        for (let pi = 0; pi < prevLen; pi += 1) {
          if (pi === delIdx) continue;
          m.set(pi, pi < delIdx ? pi : pi - 1);
        }
        return m;
      };

      try {
        if (nextTargetTierIdx !== prevTargetTierIdx) {
          useEditorStore.getState().setCorpusOptions({ targetTierIndex: nextTargetTierIdx }, tabId);
          corpusDraftManager.setProjectIndexDirty(projectId, true);
        }

        const resolveMetaOverrides = (
          itemId: string,
          existingDraft: CorpusItemDraft | null | undefined,
          fallbackItem: CorpusItemRecord
        ): { statusOverride?: CorpusItemStatus; noteOverride?: string } => {
          const curTabForMeta = useEditorStore.getState().tabs.find((t) => t.id === tabId);
          const liveItem = curTabForMeta?.corpus?.itemMap[itemId] ?? fallbackItem;
          const diskBaseItem = corpusDiskItemsRef.current.get(projectId)?.[itemId];
          const candidateStatus = existingDraft?.statusOverride ?? liveItem.status;
          const statusOverride =
            existingDraft?.statusOverride !== undefined
              ? existingDraft.statusOverride
              : diskBaseItem && candidateStatus !== diskBaseItem.status
                ? candidateStatus
                : undefined;
          const candidateNote = existingDraft?.noteOverride ?? liveItem.note;
          const noteOverride =
            existingDraft?.noteOverride !== undefined
              ? existingDraft.noteOverride
              : diskBaseItem && candidateNote !== diskBaseItem.note
                ? candidateNote
                : undefined;
          return { statusOverride, noteOverride };
        };

        // 在第 1 个 await 之前先同步处理当前激活词条，严防异步中途切走标签页后误调 commitTgMutation
        const activeRecord = activeItemId ? corpus.itemMap[activeItemId] : undefined;
        if (activeRecord) {
          if (activeRecord.missing || activeRecord.parseError) {
            skippedErrorCount += 1;
          } else {
            const curSt = useEditorStore.getState();
            if (curSt.activeTabId === tabId) {
              const res = applyBatchDeleteTierToTg(curSt.tg, spec);
              if (res.status === 'skipped-last-tier') {
                skippedLastTierCount += 1;
              } else if (res.status === 'skipped-not-found') {
                skippedNotFoundCount += 1;
              } else {
                const activeMap = buildDeleteMap(curSt.tg.tiers.length, res.deletedIndex);
                const nextCount = curSt.tg.tiers.length - 1;
                const nextHidden = curSt.hiddenTierIndices
                  .filter((i) => i !== res.deletedIndex)
                  .map((i) => (i > res.deletedIndex ? i - 1 : i))
                  .filter((i) => i >= 0 && i < nextCount);
                const ok = curSt.commitTgMutation(
                  (draft, ctx) => {
                    if (draft.tiers.length <= 1 || !draft.tiers[res.deletedIndex]) return false;
                    draft.tiers.splice(res.deletedIndex, 1);
                    ctx.setNextHiddenTiers(nextHidden);
                    ctx.setNextSelection(null);
                  },
                  null,
                  {
                    type: 'delete-tier',
                    title: '批量删除层级',
                    detail: `${formatQuote(tierLabel)} · 词库批量操作`,
                    icon: 'trash',
                    tierName: tierLabel
                  },
                  (prevStyle, prevTg, nextTg) =>
                    propagateStylesOnTierChange(prevStyle, prevTg, nextTg, activeMap)
                );
                if (ok) {
                  stageCorpusItem(tabId, { forceStage: true, flushRecoveryNow: true });
                  deletedCount += 1;
                }
              }
            }
          }
        }

        const remappedInactiveStyles: Record<string, CorpusItemStyleOverrides | undefined> = {};
        let inactiveStyleTouched = false;
        const clearHistoryIds: string[] = [];
        const metaPatches: Array<{
          itemId: string;
          patch: Parameters<ReturnType<typeof useEditorStore.getState>['updateCorpusItemMeta']>[1];
        }> = [];
        const getLiveCorpusTab = () => {
          const live = useEditorStore.getState().tabs.find((t) => t.id === tabId);
          return live && live.kind === 'corpus' && live.corpus?.projectId === projectId
            ? live
            : null;
        };
        const inactiveItems = corpus.items.filter((item) => item.id !== activeItemId);

        await runBoundedPool(
          inactiveItems,
          async (item) => {
            const liveTabBefore = getLiveCorpusTab();
            if (!liveTabBefore || !liveTabBefore.corpus) {
              return;
            }

            if (item.missing || item.parseError) {
              skippedErrorCount += 1;
              return;
            }

            const curCorpusForStyle = liveTabBefore.corpus;
            const prevItemOverride = curCorpusForStyle.itemStyles?.[item.id];

            const existingDraft = corpusDraftManager.getDraft(projectId, item.id);
            if (existingDraft) {
              const prevDraftTg = existingDraft.tg;
              const res = applyBatchDeleteTierToTg(prevDraftTg, spec);
              if (res.status === 'skipped-last-tier') {
                skippedLastTierCount += 1;
                return;
              }
              if (res.status === 'skipped-not-found') {
                skippedNotFoundCount += 1;
                return;
              }
              if (prevItemOverride) {
                const itemMap = buildDeleteMap(prevDraftTg.tiers.length, res.deletedIndex);
                remappedInactiveStyles[item.id] = remapInactiveCorpusItemStyleOnTierOp(
                  curCorpusForStyle.sharedStyle,
                  prevItemOverride,
                  prevDraftTg,
                  res.tg,
                  itemMap
                );
                inactiveStyleTouched = true;
              }
              const now = Date.now();
              const nextPreview = extractIpaPreview(res.tg, nextTargetTierIdx);
              const metaOv = resolveMetaOverrides(item.id, existingDraft, item);
              const nextDraft: CorpusItemDraft = {
                ...existingDraft,
                tg: res.tg,
                ipaPreview: nextPreview,
                statusOverride: metaOv.statusOverride,
                noteOverride: metaOv.noteOverride,
                updatedAt: now
              };
              corpusDraftManager.setDraft(projectId, nextDraft);
              clearHistoryIds.push(item.id);
              metaPatches.push({ itemId: item.id, patch: { ipaPreview: nextPreview } });
              if (!skipRecovery) {
                await saveItemDraftRecovery(
                  {
                    projectKey: corpus.rootKey,
                    itemId: nextDraft.itemId,
                    tgRelPath: nextDraft.tgRelPath,
                    tg: nextDraft.tg,
                    format: nextDraft.format,
                    baseFingerprint: nextDraft.baseFingerprint,
                    hadDiskTextGrid: nextDraft.hadDiskTextGrid,
                    ipaPreview: nextDraft.ipaPreview,
                    statusOverride: nextDraft.statusOverride,
                    noteOverride: nextDraft.noteOverride,
                    updatedAt: nextDraft.updatedAt
                  },
                  recoveryMetaCtx
                );
              }
              deletedCount += 1;
              return;
            }

            let diskStat = { exists: false, size: 0, modifiedMs: 0 };
            try {
              diskStat = await adapter.statFile(item.tgRelPath);
            } catch {
              diskStat = { exists: false, size: 0, modifiedMs: 0 };
            }
            let tgBytes: Uint8Array | null = null;
            try {
              tgBytes = await adapter.readFileIfExists(item.tgRelPath);
            } catch {
              skippedErrorCount += 1;
              return;
            }
            const liveTabMid = getLiveCorpusTab();
            if (!liveTabMid || !liveTabMid.corpus) {
              return;
            }
            if (!tgBytes || tgBytes.length === 0) {
              if (prevItemOverride) {
                const tplLen = (liveTabMid.corpus.tierTemplate ?? corpus.tierTemplate).length;
                if (tplLen > 1 && tierIndex < tplLen) {
                  remappedInactiveStyles[item.id] = remapInactiveCorpusItemStyleOnTierOp(
                    liveTabMid.corpus.sharedStyle,
                    prevItemOverride,
                    null,
                    null,
                    buildDeleteMap(tplLen, tierIndex)
                  );
                  inactiveStyleTouched = true;
                }
              }
              return;
            }

            let parsedTg: TextGrid | null = null;
            let parsedFormat: TextGridFormat = corpus.defaultSaveFormat || 'longText';
            try {
              const outcome = await bridge.parsePraatFileWithRecovery(tgBytes, item.tgRelPath, {
                allowRecovery: true,
                includeSnippets: false
              });
              const foundTg = outcome.document.items.find(
                (it): it is Extract<CollectionItem, { type: 'TextGrid' }> => it.type === 'TextGrid'
              );
              if (!foundTg || hasLossyOrEncodingRisk(outcome)) {
                skippedErrorCount += 1;
                return;
              }
              parsedTg = foundTg;
              parsedFormat = inferTextGridFormat(outcome.document.sourceFormat);
            } catch {
              skippedErrorCount += 1;
              return;
            }

            const liveTabAfterParse = getLiveCorpusTab();
            if (!liveTabAfterParse || !liveTabAfterParse.corpus) {
              return;
            }

            const baseFp: CorpusFileFingerprint | null = diskStat.exists
              ? { size: diskStat.size, modifiedMs: diskStat.modifiedMs }
              : { size: tgBytes.byteLength, modifiedMs: 0 };
            setItemBaseInfo(projectId, item.id, baseFp, true);

            const res = applyBatchDeleteTierToTg(parsedTg, spec);
            if (res.status === 'skipped-last-tier') {
              skippedLastTierCount += 1;
              return;
            }
            if (res.status === 'skipped-not-found') {
              skippedNotFoundCount += 1;
              return;
            }

            if (prevItemOverride) {
              const itemMap = buildDeleteMap(parsedTg.tiers.length, res.deletedIndex);
              remappedInactiveStyles[item.id] = remapInactiveCorpusItemStyleOnTierOp(
                liveTabAfterParse.corpus.sharedStyle,
                prevItemOverride,
                parsedTg,
                res.tg,
                itemMap
              );
              inactiveStyleTouched = true;
            }

            const now = Date.now();
            const nextPreview = extractIpaPreview(res.tg, nextTargetTierIdx);
            const metaOv = resolveMetaOverrides(item.id, null, item);
            const nextDraft: CorpusItemDraft = {
              itemId: item.id,
              tgRelPath: item.tgRelPath,
              tg: res.tg,
              format: parsedFormat,
              baseFingerprint: baseFp,
              hadDiskTextGrid: true,
              ipaPreview: nextPreview,
              ...(metaOv.statusOverride !== undefined ? { statusOverride: metaOv.statusOverride } : {}),
              ...(metaOv.noteOverride !== undefined ? { noteOverride: metaOv.noteOverride } : {}),
              updatedAt: now
            };
            corpusDraftManager.setDraft(projectId, nextDraft);
            clearHistoryIds.push(item.id);
            metaPatches.push({
              itemId: item.id,
              patch: { ipaPreview: nextPreview, hasTextGrid: true }
            });
            if (!skipRecovery) {
              await saveItemDraftRecovery(
                {
                  projectKey: corpus.rootKey,
                  itemId: nextDraft.itemId,
                  tgRelPath: nextDraft.tgRelPath,
                  tg: nextDraft.tg,
                  format: nextDraft.format,
                  baseFingerprint: nextDraft.baseFingerprint,
                  hadDiskTextGrid: nextDraft.hadDiskTextGrid,
                  ipaPreview: nextDraft.ipaPreview,
                  statusOverride: nextDraft.statusOverride,
                  noteOverride: nextDraft.noteOverride,
                  updatedAt: nextDraft.updatedAt
                },
                recoveryMetaCtx
              );
            }
            deletedCount += 1;
          },
          {
            concurrency: CORPUS_BATCH_CONCURRENCY,
            shouldAbort: () => !getLiveCorpusTab()
          }
        );

        const finalTabCheck = getLiveCorpusTab();
        if (!finalTabCheck || !finalTabCheck.corpus) {
          return;
        }

        if (clearHistoryIds.length > 0) {
          useEditorStore.getState().batchClearCorpusEntryHistory(clearHistoryIds, tabId);
        }
        if (metaPatches.length > 0) {
          useEditorStore.getState().batchUpdateCorpusItemMeta(metaPatches, tabId);
        }

        if (inactiveStyleTouched) {
          const curTabAfter = finalTabCheck;
          if (curTabAfter?.corpus) {
            const mergedItemStyles: Record<string, CorpusItemStyleOverrides> = {
              ...(curTabAfter.corpus.itemStyles ?? {})
            };
            for (const [id, nextOv] of Object.entries(remappedInactiveStyles)) {
              if (nextOv) mergedItemStyles[id] = nextOv;
              else delete mergedItemStyles[id];
            }
            useEditorStore.getState().setCorpusStyleData(
              {
                itemStyles: Object.keys(mergedItemStyles).length > 0 ? mergedItemStyles : undefined
              },
              tabId
            );
            corpusDraftManager.setProjectIndexDirty(projectId, true);
          }
        }

        const latestTab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
        const latestTemplate = latestTab?.corpus?.tierTemplate ?? corpus.tierTemplate;
        const tplRes = applyBatchDeleteTierToTemplate(latestTemplate, spec);
        if (tplRes.changed) {
          useEditorStore.getState().setCorpusSaveState({ tierTemplate: tplRes.template }, tabId);
          corpusDraftManager.setProjectIndexDirty(projectId, true);
        }
        syncCorpusUnsavedToStore(tabId);
        if (!skipRecovery && corpusDraftManager.isProjectIndexDirty(projectId)) {
          void persistRecoveryForProjectMeta(tabId);
        }

        const fb = formatBatchDeleteTierToast({
          tierLabel,
          deletedCount,
          skippedLastTierCount,
          skippedNotFoundCount,
          skippedErrorCount,
          updatedTemplate: tplRes.changed
        });
        showToast(fb.message, fb.isError);
      } finally {
        corpusBatchTierBusyRef.current = false;
      }
    },
    [flushActiveEdits, persistRecoveryForProjectMeta, setItemBaseInfo, showToast, stageCorpusItem, syncCorpusUnsavedToStore]
  );

  const handleBatchInsertCorpusTier = useCallback(
    async (opts: {
      kind: TierKind;
      position: BatchInsertPosition;
      anchorTierIndex?: number;
      name?: string;
    }) => {
      flushActiveEdits();
      const st0 = useEditorStore.getState();
      const tab = st0.tabs.find((t) => t.id === st0.activeTabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus || !tab.corpus.activeItemId) return;
      if (corpusBatchTierBusyRef.current) {
        showToast('正在执行批量层级操作，请稍候…');
        return;
      }

      const tabId = tab.id;
      const corpus = tab.corpus;
      const projectId = corpus.projectId;
      const activeItemId = corpus.activeItemId;
      const adapter = getCorpusAdapter(projectId);
      if (!adapter) return;

      const anchorTier =
        typeof opts.anchorTierIndex === 'number' ? st0.tg.tiers[opts.anchorTierIndex] : undefined;
      const resolvedName =
        opts.name?.trim() || resolveDefaultBatchTierName(opts.kind, st0.tg.tiers.length);
      const spec: BatchInsertTierSpec = {
        kind: opts.kind,
        name: resolvedName,
        position: opts.position,
        anchorTierName: anchorTier?.name,
        anchorTierKind: anchorTier?.kind,
        anchorTierIndex: opts.anchorTierIndex
      };

      corpusBatchTierBusyRef.current = true;
      let insertedCount = 0;
      let skippedErrorCount = 0;
      const bridge = getPlatformBridge();
      const skipRecovery = shouldSkipRecovery(corpus.rootKey);
      const recoveryMetaCtx = {
        projectName: corpus.projectName,
        mode: adapter.mode ?? (corpus.writable ? 'tauri' : 'web-fallback'),
        nativeDirPath: adapter.nativeDirPath
      };

      const activePreviewInsert = applyBatchInsertTierToTg(st0.tg, spec);
      const prevTargetTierIdx = corpus.options.targetTierIndex;
      const nextTargetTierIdx =
        activePreviewInsert.insertedIndex <= prevTargetTierIdx
          ? prevTargetTierIdx + 1
          : prevTargetTierIdx;

      const buildInsertMap = (prevLen: number, insIdx: number) => {
        const m = new Map<number, number>();
        for (let pi = 0; pi < prevLen; pi += 1) {
          m.set(pi, pi < insIdx ? pi : pi + 1);
        }
        return m;
      };

      try {
        if (nextTargetTierIdx !== prevTargetTierIdx) {
          useEditorStore.getState().setCorpusOptions({ targetTierIndex: nextTargetTierIdx }, tabId);
          corpusDraftManager.setProjectIndexDirty(projectId, true);
        }

        const resolveMetaOverrides = (
          itemId: string,
          existingDraft: CorpusItemDraft | null | undefined,
          fallbackItem: CorpusItemRecord
        ): { statusOverride?: CorpusItemStatus; noteOverride?: string } => {
          const curTabForMeta = useEditorStore.getState().tabs.find((t) => t.id === tabId);
          const liveItem = curTabForMeta?.corpus?.itemMap[itemId] ?? fallbackItem;
          const diskBaseItem = corpusDiskItemsRef.current.get(projectId)?.[itemId];
          const candidateStatus = existingDraft?.statusOverride ?? liveItem.status;
          const statusOverride =
            existingDraft?.statusOverride !== undefined
              ? existingDraft.statusOverride
              : diskBaseItem && candidateStatus !== diskBaseItem.status
                ? candidateStatus
                : undefined;
          const candidateNote = existingDraft?.noteOverride ?? liveItem.note;
          const noteOverride =
            existingDraft?.noteOverride !== undefined
              ? existingDraft.noteOverride
              : diskBaseItem && candidateNote !== diskBaseItem.note
                ? candidateNote
                : undefined;
          return { statusOverride, noteOverride };
        };

        // 在第 1 个 await 之前先同步处理当前激活词条，严防异步中途切走标签页后误调 commitTgMutation
        const activeRecord = activeItemId ? corpus.itemMap[activeItemId] : undefined;
        if (activeRecord) {
          if (activeRecord.missing || activeRecord.parseError) {
            skippedErrorCount += 1;
          } else {
            const curSt = useEditorStore.getState();
            if (curSt.activeTabId === tabId) {
              const res = applyBatchInsertTierToTg(curSt.tg, spec);
              const activeMap = buildInsertMap(curSt.tg.tiers.length, res.insertedIndex);
              const nextCount = curSt.tg.tiers.length + 1;
              const nextHidden = curSt.hiddenTierIndices
                .map((i) => (i >= res.insertedIndex ? i + 1 : i))
                .filter((i) => i >= 0 && i < nextCount);
              const ok = curSt.commitTgMutation(
                (draft, ctx) => {
                  const xmin = Number.isFinite(draft.xmin) ? draft.xmin : 0;
                  const xmax =
                    Number.isFinite(draft.xmax) && draft.xmax > xmin ? draft.xmax : xmin + 1;
                  draft.tiers.splice(
                    res.insertedIndex,
                    0,
                    spec.kind === 'intervalTier'
                      ? {
                          kind: 'intervalTier',
                          name: res.tierName,
                          xmin,
                          xmax,
                          intervals: [{ xmin, xmax, text: '' }],
                          points: []
                        }
                      : {
                          kind: 'textTier',
                          name: res.tierName,
                          xmin,
                          xmax,
                          intervals: [],
                          points: []
                        }
                  );
                  ctx.setNextHiddenTiers(nextHidden);
                  ctx.setNextSelection({ kind: 'tier', tierIndex: res.insertedIndex });
                },
                { kind: 'tier', tierIndex: res.insertedIndex },
                {
                  type: 'insert-tier',
                  title: spec.kind === 'intervalTier' ? '批量新增区间层' : '批量新增点层',
                  detail: `${formatQuote(res.tierName)} · 词库批量操作`,
                  icon: spec.kind === 'intervalTier' ? 'addIntervalTier' : 'addPointTier',
                  tierName: res.tierName
                },
                (prevStyle, prevTg, nextTg) =>
                  propagateStylesOnTierChange(prevStyle, prevTg, nextTg, activeMap)
              );
              if (ok) {
                stageCorpusItem(tabId, { forceStage: true, flushRecoveryNow: true });
                insertedCount += 1;
              }
            }
          }
        }

        const remappedInactiveStyles: Record<string, CorpusItemStyleOverrides | undefined> = {};
        let inactiveStyleTouched = false;
        const clearHistoryIds: string[] = [];
        const metaPatches: Array<{
          itemId: string;
          patch: Parameters<ReturnType<typeof useEditorStore.getState>['updateCorpusItemMeta']>[1];
        }> = [];
        const getLiveCorpusTab = () => {
          const live = useEditorStore.getState().tabs.find((t) => t.id === tabId);
          return live && live.kind === 'corpus' && live.corpus?.projectId === projectId
            ? live
            : null;
        };
        const inactiveItems = corpus.items.filter((item) => item.id !== activeItemId);

        await runBoundedPool(
          inactiveItems,
          async (item) => {
            const liveTabBefore = getLiveCorpusTab();
            if (!liveTabBefore || !liveTabBefore.corpus) {
              return;
            }

            if (item.missing || item.parseError) {
              skippedErrorCount += 1;
              return;
            }

            const curCorpusForStyle = liveTabBefore.corpus;
            const prevItemOverride = curCorpusForStyle.itemStyles?.[item.id];

            const existingDraft = corpusDraftManager.getDraft(projectId, item.id);
            if (existingDraft) {
              const prevDraftTg = existingDraft.tg;
              const res = applyBatchInsertTierToTg(prevDraftTg, spec);
              if (prevItemOverride) {
                const itemMap = buildInsertMap(prevDraftTg.tiers.length, res.insertedIndex);
                remappedInactiveStyles[item.id] = remapInactiveCorpusItemStyleOnTierOp(
                  curCorpusForStyle.sharedStyle,
                  prevItemOverride,
                  prevDraftTg,
                  res.tg,
                  itemMap
                );
                inactiveStyleTouched = true;
              }
              const itemTargetIdx =
                res.insertedIndex <= prevTargetTierIdx ? prevTargetTierIdx + 1 : prevTargetTierIdx;
              const now = Date.now();
              const nextPreview = extractIpaPreview(res.tg, itemTargetIdx);
              const metaOv = resolveMetaOverrides(item.id, existingDraft, item);
              const nextDraft: CorpusItemDraft = {
                ...existingDraft,
                tg: res.tg,
                ipaPreview: nextPreview,
                statusOverride: metaOv.statusOverride,
                noteOverride: metaOv.noteOverride,
                updatedAt: now
              };
              corpusDraftManager.setDraft(projectId, nextDraft);
              clearHistoryIds.push(item.id);
              metaPatches.push({ itemId: item.id, patch: { ipaPreview: nextPreview } });
              if (!skipRecovery) {
                await saveItemDraftRecovery(
                  {
                    projectKey: corpus.rootKey,
                    itemId: nextDraft.itemId,
                    tgRelPath: nextDraft.tgRelPath,
                    tg: nextDraft.tg,
                    format: nextDraft.format,
                    baseFingerprint: nextDraft.baseFingerprint,
                    hadDiskTextGrid: nextDraft.hadDiskTextGrid,
                    ipaPreview: nextDraft.ipaPreview,
                    statusOverride: nextDraft.statusOverride,
                    noteOverride: nextDraft.noteOverride,
                    updatedAt: nextDraft.updatedAt
                  },
                  recoveryMetaCtx
                );
              }
              insertedCount += 1;
              return;
            }

            let diskStat = { exists: false, size: 0, modifiedMs: 0 };
            try {
              diskStat = await adapter.statFile(item.tgRelPath);
            } catch {
              diskStat = { exists: false, size: 0, modifiedMs: 0 };
            }
            let tgBytes: Uint8Array | null = null;
            try {
              tgBytes = await adapter.readFileIfExists(item.tgRelPath);
            } catch {
              skippedErrorCount += 1;
              return;
            }
            const liveTabMid = getLiveCorpusTab();
            if (!liveTabMid || !liveTabMid.corpus) {
              return;
            }
            if (!tgBytes || tgBytes.length === 0) {
              if (prevItemOverride) {
                const tplLen = (liveTabMid.corpus.tierTemplate ?? corpus.tierTemplate).length;
                remappedInactiveStyles[item.id] = remapInactiveCorpusItemStyleOnTierOp(
                  liveTabMid.corpus.sharedStyle,
                  prevItemOverride,
                  null,
                  null,
                  buildInsertMap(tplLen, Math.min(tplLen, activePreviewInsert.insertedIndex))
                );
                inactiveStyleTouched = true;
              }
              return;
            }

            let parsedTg: TextGrid | null = null;
            let parsedFormat: TextGridFormat = corpus.defaultSaveFormat || 'longText';
            try {
              const outcome = await bridge.parsePraatFileWithRecovery(tgBytes, item.tgRelPath, {
                allowRecovery: true,
                includeSnippets: false
              });
              const foundTg = outcome.document.items.find(
                (it): it is Extract<CollectionItem, { type: 'TextGrid' }> => it.type === 'TextGrid'
              );
              if (!foundTg || hasLossyOrEncodingRisk(outcome)) {
                skippedErrorCount += 1;
                return;
              }
              parsedTg = foundTg;
              parsedFormat = inferTextGridFormat(outcome.document.sourceFormat);
            } catch {
              skippedErrorCount += 1;
              return;
            }

            const liveTabAfterParse = getLiveCorpusTab();
            if (!liveTabAfterParse || !liveTabAfterParse.corpus) {
              return;
            }

            const baseFp: CorpusFileFingerprint | null = diskStat.exists
              ? { size: diskStat.size, modifiedMs: diskStat.modifiedMs }
              : { size: tgBytes.byteLength, modifiedMs: 0 };
            setItemBaseInfo(projectId, item.id, baseFp, true);

            const res = applyBatchInsertTierToTg(parsedTg, spec);
            if (prevItemOverride) {
              const itemMap = buildInsertMap(parsedTg.tiers.length, res.insertedIndex);
              remappedInactiveStyles[item.id] = remapInactiveCorpusItemStyleOnTierOp(
                liveTabAfterParse.corpus.sharedStyle,
                prevItemOverride,
                parsedTg,
                res.tg,
                itemMap
              );
              inactiveStyleTouched = true;
            }
            const itemTargetIdx =
              res.insertedIndex <= prevTargetTierIdx ? prevTargetTierIdx + 1 : prevTargetTierIdx;
            const now = Date.now();
            const nextPreview = extractIpaPreview(res.tg, itemTargetIdx);
            const metaOv = resolveMetaOverrides(item.id, null, item);
            const nextDraft: CorpusItemDraft = {
              itemId: item.id,
              tgRelPath: item.tgRelPath,
              tg: res.tg,
              format: parsedFormat,
              baseFingerprint: baseFp,
              hadDiskTextGrid: true,
              ipaPreview: nextPreview,
              ...(metaOv.statusOverride !== undefined ? { statusOverride: metaOv.statusOverride } : {}),
              ...(metaOv.noteOverride !== undefined ? { noteOverride: metaOv.noteOverride } : {}),
              updatedAt: now
            };
            corpusDraftManager.setDraft(projectId, nextDraft);
            clearHistoryIds.push(item.id);
            metaPatches.push({
              itemId: item.id,
              patch: { ipaPreview: nextPreview, hasTextGrid: true }
            });
            if (!skipRecovery) {
              await saveItemDraftRecovery(
                {
                  projectKey: corpus.rootKey,
                  itemId: nextDraft.itemId,
                  tgRelPath: nextDraft.tgRelPath,
                  tg: nextDraft.tg,
                  format: nextDraft.format,
                  baseFingerprint: nextDraft.baseFingerprint,
                  hadDiskTextGrid: nextDraft.hadDiskTextGrid,
                  ipaPreview: nextDraft.ipaPreview,
                  statusOverride: nextDraft.statusOverride,
                  noteOverride: nextDraft.noteOverride,
                  updatedAt: nextDraft.updatedAt
                },
                recoveryMetaCtx
              );
            }
            insertedCount += 1;
          },
          {
            concurrency: CORPUS_BATCH_CONCURRENCY,
            shouldAbort: () => !getLiveCorpusTab()
          }
        );

        const finalTabCheck = getLiveCorpusTab();
        if (!finalTabCheck || !finalTabCheck.corpus) {
          return;
        }

        if (clearHistoryIds.length > 0) {
          useEditorStore.getState().batchClearCorpusEntryHistory(clearHistoryIds, tabId);
        }
        if (metaPatches.length > 0) {
          useEditorStore.getState().batchUpdateCorpusItemMeta(metaPatches, tabId);
        }

        if (inactiveStyleTouched) {
          const curTabAfter = finalTabCheck;
          if (curTabAfter?.corpus) {
            const mergedItemStyles: Record<string, CorpusItemStyleOverrides> = {
              ...(curTabAfter.corpus.itemStyles ?? {})
            };
            for (const [id, nextOv] of Object.entries(remappedInactiveStyles)) {
              if (nextOv) mergedItemStyles[id] = nextOv;
              else delete mergedItemStyles[id];
            }
            useEditorStore.getState().setCorpusStyleData(
              {
                itemStyles: Object.keys(mergedItemStyles).length > 0 ? mergedItemStyles : undefined
              },
              tabId
            );
          }
        }

        const latestTab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
        const latestTemplate = latestTab?.corpus?.tierTemplate ?? corpus.tierTemplate;
        const nextTemplate = applyBatchInsertTierToTemplate(latestTemplate, spec, resolvedName);
        useEditorStore.getState().setCorpusSaveState({ tierTemplate: nextTemplate }, tabId);
        corpusDraftManager.setProjectIndexDirty(projectId, true);
        syncCorpusUnsavedToStore(tabId);
        if (!skipRecovery) {
          void persistRecoveryForProjectMeta(tabId);
        }

        const hasUnannotated = corpus.items.some((it) => !it.missing && !it.hasTextGrid && it.id !== activeItemId);
        const fb = formatBatchInsertTierToast({
          tierName: resolvedName,
          kind: spec.kind,
          insertedCount,
          skippedErrorCount,
          updatedTemplate: hasUnannotated
        });
        showToast(fb.message, fb.isError);
      } finally {
        corpusBatchTierBusyRef.current = false;
      }
    },
    [flushActiveEdits, persistRecoveryForProjectMeta, setItemBaseInfo, showToast, stageCorpusItem, syncCorpusUnsavedToStore]
  );

  const handleCorpusRevealItem = useCallback(
    async (itemId: string) => {
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === st.activeTabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const item = tab.corpus.itemMap[itemId];
      if (!item) return;
      const adapter = getCorpusAdapter(tab.corpus.projectId);
      const targetRel = item.audioRelPath || item.tgRelPath;
      const nativePath = targetRel ? adapter?.resolveNativePath(targetRel) : null;
      if (!nativePath) {
        showToast('当前环境无法打开所在文件夹', true);
        return;
      }
      try {
        await getPlatformBridge().revealInExplorer(nativePath);
      } catch {
        showToast('无法打开所在文件夹', true);
      }
    },
    [showToast]
  );

  const handleCorpusCopyItemText = useCallback(
    async (text: string, label: string) => {
      if (!text) return;
      try {
        await getPlatformBridge().writeClipboardText(text);
        showToast(`已复制${label}：${text}`);
      } catch {
        try {
          await navigator.clipboard?.writeText(text);
          showToast(`已复制${label}：${text}`);
        } catch {
          showToast(`复制${label}失败`, true);
        }
      }
    },
    [showToast]
  );

  const handleCorpusReplay = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    const st = useEditorStore.getState();
    if (st.playRange && st.playRange.end > st.playRange.start) {
      player.start(st.playRange.start, st.playRange.end);
      return;
    }
    if (st.selection?.kind === 'interval') {
      const tier = st.tg.tiers[st.selection.tierIndex];
      const iv = tier?.kind === 'intervalTier' ? tier.intervals[st.selection.itemIndex] : null;
      if (iv && iv.xmax > iv.xmin) {
        player.start(iv.xmin, iv.xmax);
        return;
      }
    }
    const fullBounds = resolveFullPlaybackBounds(
      st.tg.xmin,
      st.tg.xmax,
      st.audioOffset,
      st.audioDuration
    );
    if (fullBounds.max > fullBounds.min) {
      player.start(fullBounds.min, fullBounds.max, fullBounds.min);
    }
  }, []);

  // 词表编辑双通道防抖：
  // 1) 默认手动模式：立即更新内存暂存区（撤销回基线自动归零），800ms 防抖写入本地 IndexedDB 恢复库，绝不覆写磁盘原文件；
  // 2) 开启自动保存且可写模式：额外以 1000ms 防抖写回磁盘，覆写前留存 7 天原件备份。
  useEffect(() => {
    if (corpusRecoveryTimerRef.current !== null) {
      window.clearTimeout(corpusRecoveryTimerRef.current);
      corpusRecoveryTimerRef.current = null;
    }
    if (corpusAutoSaveTimerRef.current !== null) {
      window.clearTimeout(corpusAutoSaveTimerRef.current);
      corpusAutoSaveTimerRef.current = null;
    }

    const st = useEditorStore.getState();
    const tab = st.tabs.find((t) => t.id === st.activeTabId);
    if (!tab || tab.kind !== 'corpus' || !tab.corpus?.activeItemId) {
      return;
    }
    const corpus = tab.corpus;
    const tabId = tab.id;
    const itemId = tab.corpus.activeItemId;
    const curItem = corpus.itemMap[itemId];
    if (!curItem || curItem.parseError) return;

    // 同步当前条内存暂存态（若通过 Ctrl+Z 撤销回基线则自动移出暂存区与恢复库）
    const staged = stageCorpusItem(tabId, { flushRecoveryNow: false });
    if (!staged) {
      return;
    }

    if (!shouldSkipRecovery(corpus.rootKey)) {
      corpusRecoveryTimerRef.current = window.setTimeout(() => {
        corpusRecoveryTimerRef.current = null;
        stageCorpusItem(tabId, { flushRecoveryNow: true });
      }, 800);
    }

    const underRecoverySaveGuard =
      curItem.recoveryState?.saveGuard === 'must-confirm-overwrite';
    if (corpusAutoSave && corpus.writable && !underRecoverySaveGuard) {
      corpusAutoSaveTimerRef.current = window.setTimeout(() => {
        corpusAutoSaveTimerRef.current = null;
        const latestSt = useEditorStore.getState();
        if (!latestSt.corpusAutoSave) return;
        const latestTab = latestSt.tabs.find((t) => t.id === tabId);
        if (
          latestTab?.kind === 'corpus' &&
          latestTab.corpus?.itemMap[itemId]?.recoveryState?.saveGuard === 'must-confirm-overwrite'
        ) {
          return;
        }
        const latestDraft = corpusDraftManager.getDraft(corpus.projectId, itemId);
        if (!latestDraft) return;
        void (async () => {
          const outcome = await writeCorpusItemToDisk(tabId, {
            itemId: latestDraft.itemId,
            tg: latestDraft.tg,
            format: latestDraft.format,
            tgRelPath: latestDraft.tgRelPath,
            draftUpdatedAt: latestDraft.updatedAt,
            statusOverride: latestDraft.statusOverride,
            recordOriginalBackup: true,
            writeProjectIndex: true
          });
          if (outcome === 'conflict') {
            showToast(`「${latestDraft.tgRelPath}」被外部修改，已暂停自动覆盖，请手动保存处理冲突`, true);
          }
        })();
      }, 1000);
    }

    return () => {
      if (corpusRecoveryTimerRef.current !== null) {
        window.clearTimeout(corpusRecoveryTimerRef.current);
        corpusRecoveryTimerRef.current = null;
      }
      if (corpusAutoSaveTimerRef.current !== null) {
        window.clearTimeout(corpusAutoSaveTimerRef.current);
        corpusAutoSaveTimerRef.current = null;
      }
    };
  }, [docVersion, activeTabId, isDirty, corpusAutoSave, showToast, stageCorpusItem, writeCorpusItemToDisk]);

  const handleNewTab = useCallback(() => {
    flushActiveEdits();
    playerRef.current?.stop(false);
    const st = useEditorStore.getState();
    const newId = st.createNewTab({ isBlankPlaceholder: true });
    autoReadOnlyByParseErrorRef.current = false;
    if (st.mode === 'read') {
      st.setMode('edit');
    }
    syncPlayerForTab(newId);
  }, [flushActiveEdits, syncPlayerForTab]);

  const evictTabAudio = useCallback(
    async (tabId: string) => {
      tabAudioDecodeSeqRef.current.set(
        tabId,
        (tabAudioDecodeSeqRef.current.get(tabId) ?? 0) + 1
      );
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === tabId);
      const prevSessionId = tab?.analysis?.sessionId ?? null;
      deleteTabAudioBuffer(tabId);

      if (tabId === st.activeTabId) {
        playerRef.current?.clear();
        setAudioBuffer(null);
      }

      if (prevSessionId !== null) {
        stageRef.current?.pruneSpecCacheForSession(prevSessionId);
        if (posterEverOpenedRef.current) {
          void import('./render/poster/polarSpectrogram')
            .then((m) => m.prunePolarSpecCacheForSession(prevSessionId))
            .catch(() => {});
        }
        invalidateVadCache(prevSessionId);
        try {
          await getPlatformBridge().removeAudioSession(prevSessionId);
        } catch {
          // ignore cleanup failure
        }
      }

      setAudioMetaForTab(tabId, {
        name: '',
        offset: 0,
        duration: 0,
        sampleRate: 0,
        analysis: null,
        filePath: null
      });
    },
    [setAudioMetaForTab]
  );

  const clearAudio = useCallback(async () => {
    const activeTabId = useEditorStore.getState().activeTabId;
    await evictTabAudio(activeTabId);
  }, [evictTabAudio]);

  const loadAudioBytesForTab = useCallback(
    async (
      tabId: string,
      bytes: Uint8Array,
      name: string,
      offset = 0,
      filePath?: string | null,
      options?: { syncBlankDuration?: boolean; abortIfTabSwitched?: boolean }
    ): Promise<{ duration: number; sampleRate: number } | null> => {
      const player = playerRef.current!;
      const bridge = getPlatformBridge();
      const decodeSeq = (tabAudioDecodeSeqRef.current.get(tabId) ?? 0) + 1;
      tabAudioDecodeSeqRef.current.set(tabId, decodeSeq);

      // Pure decode: never calls player.stop() or overwrites foreground player.buffer!
      const { buffer, mono } = await player.decodeAudioDataOnly(bytes);

      const midState = useEditorStore.getState();
      const midTab = midState.tabs.find((t) => t.id === tabId);
      if (
        !midTab ||
        tabAudioDecodeSeqRef.current.get(tabId) !== decodeSeq ||
        (options?.abortIfTabSwitched && midState.activeTabId !== tabId)
      ) {
        return null;
      }

      const midTg = tabId === midState.activeTabId ? midState.tg : midTab.tg;
      const effectiveOffset = midTab.isBlankPlaceholder
        ? offset
        : resolveAlignedAudioOffset(midTg, buffer.duration, offset);

      let analysis: AudioAnalysisSummary | null = null;
      let usedLazyAnalysis = false;
      if (
        isDesktop &&
        filePath &&
        /\.wav$/i.test(filePath) &&
        typeof bridge.loadWavFileSessionLazy === 'function'
      ) {
        try {
          analysis = await bridge.loadWavFileSessionLazy(filePath, effectiveOffset);
          usedLazyAnalysis = true;
        } catch {
          analysis = null;
          usedLazyAnalysis = false;
        }
      }
      if (!analysis) {
        if (typeof bridge.loadPcmSessionLazy === 'function') {
          analysis = await bridge.loadPcmSessionLazy(mono, buffer.sampleRate, effectiveOffset);
          usedLazyAnalysis = true;
        } else {
          analysis = await bridge.loadPcmSession(mono, buffer.sampleRate, effectiveOffset);
        }
      }

      // Guard if tab was closed, superseded by a newer audio load, or switched away
      const latestState = useEditorStore.getState();
      const latestTab = latestState.tabs.find((t) => t.id === tabId);
      if (
        !latestTab ||
        tabAudioDecodeSeqRef.current.get(tabId) !== decodeSeq ||
        (options?.abortIfTabSwitched && latestState.activeTabId !== tabId)
      ) {
        releaseAudioSessionResources(analysis.sessionId);
        return null;
      }

      // Evict previous audio session of this tab atomically at commit time
      const prevSessionId = latestTab.analysis?.sessionId ?? null;
      if (prevSessionId !== null && prevSessionId !== analysis.sessionId) {
        releaseAudioSessionResources(prevSessionId);
      }

      if (latestState.activeTabId === tabId && options?.syncBlankDuration !== false) {
        useEditorStore.getState().updateBlankTabDuration(effectiveOffset, buffer.duration);
      }

      setTabAudioBuffer(tabId, buffer);
      setAudioMetaForTab(tabId, {
        name,
        offset: effectiveOffset,
        duration: buffer.duration,
        sampleRate: buffer.sampleRate,
        analysis,
        filePath: filePath ?? null
      });

      // Only bind to AudioPlayer when target tab is currently active in foreground
      if (useEditorStore.getState().activeTabId === tabId) {
        player.setBuffer(buffer, effectiveOffset);
        setAudioBuffer(buffer);
      }

      // Hydrate pitch/formant/intensity asynchronously so audio opens without blocking UI
      if (usedLazyAnalysis && typeof bridge.computeSessionAcoustics === 'function') {
        const sid = analysis.sessionId;
        setTimeout(() => {
          void bridge
            .computeSessionAcoustics!(sid)
            .then((hydrated) => {
              const st = useEditorStore.getState();
              const curTab = st.tabs.find((t) => t.id === tabId);
              if (
                !curTab ||
                tabAudioDecodeSeqRef.current.get(tabId) !== decodeSeq ||
                curTab.analysis?.sessionId !== sid
              ) {
                return;
              }
              setAudioMetaForTab(tabId, {
                name,
                offset: effectiveOffset,
                duration: buffer.duration,
                sampleRate: buffer.sampleRate,
                analysis: hydrated,
                filePath: filePath ?? null
              });
            })
            .catch(() => {});
        }, 0);
      }

      return { duration: buffer.duration, sampleRate: buffer.sampleRate };
    },
    [isDesktop, releaseAudioSessionResources, setAudioMetaForTab]
  );

  // Register Plugin Host runtime bridge hooks (audio import + corpus audio/item sync)
  useEffect(() => {
    setPluginHostBridgeHooks({
      importAudio: async ({ bytes, name, offset, target, syncBlankDuration }) => {
        let targetTabId: string;
        if (target === 'new-tab') {
          flushActiveEdits();
          playerRef.current?.stop(false);
          const { stem } = splitFileStemAndExt(name);
          const targetName = `${stem || name}.TextGrid`;
          targetTabId = useEditorStore.getState().createNewTab({
            tg: createSample('blank').tg,
            filename: targetName,
            isBlankPlaceholder: true,
            baselineKind: 'blank'
          });
          syncPlayerForTab(targetTabId);
        } else {
          targetTabId = useEditorStore.getState().activeTabId;
        }

        useEditorStore.getState().setAudioLoadingForTab(targetTabId, true);
        try {
          const loaded = await loadAudioBytesForTab(targetTabId, bytes, name, offset, null, {
            syncBlankDuration,
            abortIfTabSwitched: target !== 'new-tab'
          });
          if (!loaded) {
            const st = useEditorStore.getState();
            const exists = st.tabs.some((t) => t.id === targetTabId);
            return {
              ok: false,
              error: exists ? '当前标签页已切换，已取消覆盖导入音频' : '目标标签页已关闭'
            };
          }
          return {
            ok: true,
            tabId: targetTabId,
            name,
            duration: loaded.duration,
            sampleRate: loaded.sampleRate
          };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          };
        } finally {
          useEditorStore.getState().setAudioLoadingForTab(targetTabId, false);
        }
      },

      onCorpusItemAudioWritten: async ({
        tabId,
        projectId,
        itemId,
        audioRelPath,
        reloadIfActive
      }) => {
        corpusAudioCache.delete(projectId, itemId);
        corpusAudioInflightRef.current.delete(`${projectId}::${itemId}`);

        let loadedDuration: number | undefined;
        const st = useEditorStore.getState();
        const tab = st.tabs.find((t) => t.id === tabId);
        const corpus = tab?.kind === 'corpus' ? tab.corpus : null;
        const item = corpus?.itemMap[itemId];
        const adapter = corpus ? getCorpusAdapter(projectId) : null;

        if (reloadIfActive && corpus && item && adapter && corpus.activeItemId === itemId) {
          const targetTabId = tabId;
          const targetItemId = itemId;
          useEditorStore.getState().setAudioLoadingForTab(targetTabId, true);
          try {
            const initialTg = tabId === st.activeTabId ? st.tg : tab?.tg;
            const audioEntry = await loadCorpusAudioEntry(projectId, adapter, item, initialTg);
            if (audioEntry) {
              loadedDuration = audioEntry.buffer.duration;
              useEditorStore.getState().updateCorpusItemMeta(
                targetItemId,
                {
                  audioRelPath,
                  duration: audioEntry.buffer.duration,
                  missing: false,
                  updatedAt: Date.now()
                },
                targetTabId
              );
              // Re-check tab & active corpus item after async decode to avoid overwriting a switched view
              const postState = useEditorStore.getState();
              const postTab = postState.tabs.find((t) => t.id === targetTabId);
              const stillSameItem =
                postTab?.kind === 'corpus' &&
                postTab.corpus?.projectId === projectId &&
                postTab.corpus?.activeItemId === targetItemId;
              if (stillSameItem && postTab) {
                const postTg = postState.activeTabId === targetTabId ? postState.tg : postTab.tg;
                const alignedOffset = resolveAlignedAudioOffset(
                  postTg,
                  audioEntry.buffer.duration,
                  0
                );
                setTabAudioBuffer(targetTabId, audioEntry.buffer);
                setAudioMetaForTab(targetTabId, {
                  name: audioRelPath,
                  filePath: adapter.resolveNativePath(audioRelPath),
                  offset: alignedOffset,
                  duration: audioEntry.buffer.duration,
                  sampleRate: audioEntry.buffer.sampleRate,
                  analysis: audioEntry.analysis
                });
                if (postState.activeTabId === targetTabId) {
                  playerRef.current?.setBuffer(audioEntry.buffer, alignedOffset);
                  setAudioBuffer(audioEntry.buffer);
                }
              }
            }
          } finally {
            useEditorStore.getState().setAudioLoadingForTab(targetTabId, false);
          }
        }

        const latestTab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
        const latestItem = latestTab?.kind === 'corpus' ? latestTab.corpus?.itemMap[itemId] : null;
        if (latestItem) {
          const prevDisk = corpusDiskItemsRef.current.get(projectId) ?? {};
          corpusDiskItemsRef.current.set(projectId, {
            ...prevDisk,
            [itemId]: latestItem
          });
        }
        await persistDiskProjectIndex(tabId, { commitAllMeta: false });
        return loadedDuration !== undefined ? { duration: loadedDuration } : undefined;
      },

      onCorpusItemAdded: async ({ tabId, projectId, item, switchToNew }) => {
        const prevDisk = corpusDiskItemsRef.current.get(projectId) ?? {};
        corpusDiskItemsRef.current.set(projectId, {
          ...prevDisk,
          [item.id]: item
        });
        await persistDiskProjectIndex(tabId, { commitAllMeta: false });
        if (switchToNew) {
          await switchCorpusEntry(tabId, item.id);
        }
      },

      createCorpusProject: async ({
        rootKey,
        projectName,
        files,
        preferredItemId,
        openSidebar,
        count
      }) => {
        const adapter = createMemoryCorpusAdapter({
          rootKey,
          projectName,
          files
        });
        const projectId = adapter.projectId;
        const tabId = await openCorpusWithAdapter(adapter, {
          preferredItemId,
          sidebarOpen: openSidebar,
          toastMessage: `已载入语料库项目：${projectName}（共 ${count} 条）`
        });
        if (!tabId) {
          return {
            ok: false,
            error: '无法打开语料库项目标签页'
          };
        }
        useEditorStore.getState().toggleCorpusSidebar(openSidebar, tabId);
        const openedTab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
        const actualProjectId =
          openedTab?.kind === 'corpus' && openedTab.corpus
            ? openedTab.corpus.projectId
            : projectId;
        const actualCount =
          openedTab?.kind === 'corpus' && openedTab.corpus
            ? openedTab.corpus.items.length
            : count;
        return {
          ok: true,
          tabId,
          projectId: actualProjectId,
          count: actualCount
        };
      }
    });

    return () => {
      clearPluginHostBridgeHooks();
    };
  }, [
    flushActiveEdits,
    loadAudioBytesForTab,
    loadCorpusAudioEntry,
    openCorpusWithAdapter,
    persistDiskProjectIndex,
    setAudioMetaForTab,
    switchCorpusEntry,
    syncPlayerForTab
  ]);

  const closeTabAndCleanup = useCallback(
    (tabId: string) => {
      const closingActive = useEditorStore.getState().activeTabId === tabId;
      if (closingActive) {
        playerRef.current?.stop(false);
      }
      const pendingProjTimer = corpusProjectSaveTimersRef.current.get(tabId);
      if (pendingProjTimer !== undefined) {
        window.clearTimeout(pendingProjTimer);
        corpusProjectSaveTimersRef.current.delete(tabId);
      }
      corpusLoadSeqRef.current.delete(tabId);
      audioLoadSeqRef.current.delete(tabId);
      tabAudioDecodeSeqRef.current.delete(tabId);
      const { removedSessionId, removedCorpusProjectId, nextActiveTabId } = useEditorStore
        .getState()
        .closeTabImmediate(tabId);
      deleteTabAudioBuffer(tabId);

      const releasedSessions = new Set<number>();
      const releaseOnce = (sid: number) => {
        if (releasedSessions.has(sid)) return;
        releasedSessions.add(sid);
        releaseAudioSessionResources(sid);
      };

      if (removedCorpusProjectId) {
        corpusDraftManager.clearProject(removedCorpusProjectId);
        corpusDiskItemsRef.current.delete(removedCorpusProjectId);
        corpusDiskMetaRef.current.delete(removedCorpusProjectId);
        corpusBaseFpRef.current.delete(removedCorpusProjectId);
        corpusSaveLockRef.current.delete(removedCorpusProjectId);
        setCorpusPendingRecoveries((prev) => {
          if (!(removedCorpusProjectId in prev)) return prev;
          const next = { ...prev };
          delete next[removedCorpusProjectId];
          return next;
        });
        setCorpusBackupTimes((prev) => {
          if (!(removedCorpusProjectId in prev)) return prev;
          const next = { ...prev };
          delete next[removedCorpusProjectId];
          return next;
        });
        corpusAudioCache.clearProject(removedCorpusProjectId, (sid) => releaseOnce(sid));
        disposeCorpusAdapter(removedCorpusProjectId);
      }
      if (removedSessionId !== null) {
        releaseOnce(removedSessionId);
      }
      if (closingActive) {
        syncParseErrorModeForTab(nextActiveTabId);
        syncPlayerForTab(nextActiveTabId);
      }
    },
    [releaseAudioSessionResources, syncParseErrorModeForTab, syncPlayerForTab]
  );

  const closeTabsAndCleanup = useCallback(
    (tabIds: string[], preferredActiveTabId?: string) => {
      if (tabIds.length === 0) return;
      const prevActiveId = useEditorStore.getState().activeTabId;
      const closingActive = tabIds.includes(prevActiveId);
      if (closingActive) {
        playerRef.current?.stop(false);
      }
      for (const tabId of tabIds) {
        const pendingProjTimer = corpusProjectSaveTimersRef.current.get(tabId);
        if (pendingProjTimer !== undefined) {
          window.clearTimeout(pendingProjTimer);
          corpusProjectSaveTimersRef.current.delete(tabId);
        }
        corpusLoadSeqRef.current.delete(tabId);
        audioLoadSeqRef.current.delete(tabId);
        tabAudioDecodeSeqRef.current.delete(tabId);
      }
      const {
        removedTabIds,
        removedSessionIds,
        removedCorpusProjectIds,
        nextActiveTabId,
        activeTabChanged
      } = useEditorStore.getState().closeTabsImmediate(tabIds, preferredActiveTabId);

      for (const removedId of removedTabIds) {
        deleteTabAudioBuffer(removedId);
      }

      const releasedSessions = new Set<number>();
      const releaseOnce = (sid: number) => {
        if (releasedSessions.has(sid)) return;
        releasedSessions.add(sid);
        releaseAudioSessionResources(sid);
      };

      if (removedCorpusProjectIds.length > 0) {
        for (const projId of removedCorpusProjectIds) {
          corpusDraftManager.clearProject(projId);
          corpusDiskItemsRef.current.delete(projId);
          corpusDiskMetaRef.current.delete(projId);
          corpusBaseFpRef.current.delete(projId);
          corpusSaveLockRef.current.delete(projId);
          corpusAudioCache.clearProject(projId, (sid) => releaseOnce(sid));
          disposeCorpusAdapter(projId);
        }
        const removedProjSet = new Set(removedCorpusProjectIds);
        setCorpusPendingRecoveries((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const projId of removedProjSet) {
            if (projId in next) {
              delete next[projId];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        setCorpusBackupTimes((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const projId of removedProjSet) {
            if (projId in next) {
              delete next[projId];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
      for (const sessionId of removedSessionIds) {
        releaseOnce(sessionId);
      }
      if (activeTabChanged || closingActive) {
        syncParseErrorModeForTab(nextActiveTabId);
        syncPlayerForTab(nextActiveTabId);
      }
    },
    [releaseAudioSessionResources, syncParseErrorModeForTab, syncPlayerForTab]
  );

  const buildUnsavedCorpusDetail = useCallback((tabId: string): UnsavedCorpusDetail | null => {
    const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
    if (!tab || tab.kind !== 'corpus' || !tab.corpus) return null;
    const corpus = tab.corpus;
    const ids = new Set<string>(corpusDraftManager.getUnsavedItemIds(corpus.projectId));
    if (tab.isDirty && corpus.activeItemId) {
      ids.add(corpus.activeItemId);
    }
    const unsavedItemNames: string[] = [];
    for (const id of ids) {
      const it = corpus.itemMap[id];
      unsavedItemNames.push(it ? it.label || it.id : id);
    }
    const indexDirty = corpusDraftManager.isProjectIndexDirty(corpus.projectId);
    const adapter = getCorpusAdapter(corpus.projectId);
    const readonlyPending = !corpus.writable
      ? Math.max(ids.size, adapter?.getPendingExportCount() ?? corpus.dirtyCount)
      : ids.size;
    if (readonlyPending === 0 && !indexDirty) {
      return null;
    }
    return {
      projectName: corpus.projectName,
      writable: corpus.writable,
      unsavedItemCount: readonlyPending,
      unsavedItemNames,
      projectIndexDirty: indexDirty
    };
  }, []);

  const requestCloseTab = useCallback(
    (tabId: string) => {
      const st = useEditorStore.getState();
      if (tabId === st.activeTabId) {
        flushActiveEdits();
      }
      const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
      if (!tab) return;

      if (tab.kind === 'corpus' && tab.corpus) {
        const corpus = tab.corpus;
        if (corpus.activeItemId) {
          stageCorpusItem(tabId, { flushRecoveryNow: true });
        }

        // 仅在用户主动开启自动保存且目录可写时才自动落盘；默认手动模式绝不静默写盘
        if (useEditorStore.getState().corpusAutoSave && corpus.writable) {
          void (async () => {
            const ok = await saveAllCorpusEntries(tabId, { silent: true });
            const latestTab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
            if (!latestTab) return;
            const remaining = buildUnsavedCorpusDetail(tabId);
            if (ok && !remaining) {
              closeTabAndCleanup(tabId);
            } else {
              setUnsavedDialog({
                mode: 'tab',
                tabId: latestTab.id,
                filename: corpus.projectName,
                corpus: remaining ?? {
                  projectName: corpus.projectName,
                  writable: corpus.writable,
                  unsavedItemCount: 1,
                  unsavedItemNames: [latestTab.filename]
                }
              });
            }
          })();
          return;
        }

        const detail = buildUnsavedCorpusDetail(tabId);
        if (!detail) {
          closeTabAndCleanup(tabId);
          return;
        }
        setUnsavedDialog({
          mode: 'tab',
          tabId: tab.id,
          filename: corpus.projectName,
          corpus: detail
        });
        return;
      }

      if (tab.isDirty) {
        setUnsavedDialog({ mode: 'tab', tabId: tab.id, filename: tab.filename });
        return;
      }
      closeTabAndCleanup(tabId);
    },
    [
      buildUnsavedCorpusDetail,
      closeTabAndCleanup,
      flushActiveEdits,
      saveAllCorpusEntries,
      stageCorpusItem
    ]
  );

  const isTabUnsavedForMenu = useCallback(
    (tab: TabRecord): boolean => {
      if (tab.kind === 'corpus' && tab.corpus) {
        return Boolean(buildUnsavedCorpusDetail(tab.id));
      }
      return tab.isDirty;
    },
    [buildUnsavedCorpusDetail]
  );

  const requestCloseTabs = useCallback(
    (
      rawTargetTabIds: string[],
      scopeLabel: string,
      opts?: { preferredActiveTabId?: string }
    ) => {
      const stBefore = useEditorStore.getState();
      const existingIds = new Set(stBefore.tabs.map((t) => t.id));
      const targetTabIds: string[] = [];
      const seen = new Set<string>();
      for (const id of rawTargetTabIds) {
        if (!existingIds.has(id) || seen.has(id)) continue;
        seen.add(id);
        targetTabIds.push(id);
      }
      if (targetTabIds.length === 0) return;

      if (targetTabIds.length === 1) {
        requestCloseTab(targetTabIds[0]);
        return;
      }

      if (targetTabIds.includes(stBefore.activeTabId)) {
        flushActiveEdits();
      }

      const tabsAfterFlush = useEditorStore.getState().tabs;
      for (const id of targetTabIds) {
        const t = tabsAfterFlush.find((x) => x.id === id);
        if (t?.kind === 'corpus' && t.corpus?.activeItemId) {
          stageCorpusItem(t.id, { flushRecoveryNow: true });
        }
      }

      const collectDirtyEntries = (ids: string[]): UnsavedWindowTabEntry[] => {
        const curTabs = useEditorStore.getState().tabs;
        const entries: UnsavedWindowTabEntry[] = [];
        for (const id of ids) {
          const tab = curTabs.find((x) => x.id === id);
          if (!tab) continue;
          if (tab.kind === 'corpus' && tab.corpus) {
            const detail = buildUnsavedCorpusDetail(tab.id);
            if (detail) {
              entries.push({
                id: tab.id,
                filename: tab.corpus.projectName,
                corpus: detail
              });
            }
          } else if (tab.isDirty) {
            entries.push({ id: tab.id, filename: tab.filename });
          }
        }
        return entries;
      };

      const stNow = useEditorStore.getState();
      if (stNow.corpusAutoSave) {
        const writableDirtyCorpusIds = targetTabIds.filter((id) => {
          const t = stNow.tabs.find((x) => x.id === id);
          return Boolean(
            t &&
              t.kind === 'corpus' &&
              t.corpus &&
              t.corpus.writable &&
              buildUnsavedCorpusDetail(t.id)
          );
        });
        if (writableDirtyCorpusIds.length > 0) {
          void (async () => {
            for (const cId of writableDirtyCorpusIds) {
              await saveAllCorpusEntries(cId, { silent: true });
            }
            const remainingDirty = collectDirtyEntries(targetTabIds);
            if (remainingDirty.length === 0) {
              closeTabsAndCleanup(targetTabIds, opts?.preferredActiveTabId);
            } else {
              setUnsavedDialog({
                mode: 'batch-tabs',
                scopeLabel,
                totalCloseCount: targetTabIds.length,
                targetTabIds,
                dirtyTabs: remainingDirty
              });
            }
          })();
          return;
        }
      }

      const dirtyEntries = collectDirtyEntries(targetTabIds);
      if (dirtyEntries.length === 0) {
        closeTabsAndCleanup(targetTabIds, opts?.preferredActiveTabId);
        return;
      }

      setUnsavedDialog({
        mode: 'batch-tabs',
        scopeLabel,
        totalCloseCount: targetTabIds.length,
        targetTabIds,
        dirtyTabs: dirtyEntries
      });
    },
    [
      buildUnsavedCorpusDetail,
      closeTabsAndCleanup,
      flushActiveEdits,
      requestCloseTab,
      saveAllCorpusEntries,
      stageCorpusItem
    ]
  );

  const persistStyleSidecarForDesktop = useCallback(
    async (
      savedPath: string,
      styleDoc: StyleDocument,
      collectionCtx?: {
        tab: TabRecord;
        st: ReturnType<typeof useEditorStore.getState>;
      }
    ) => {
      if (!isDesktop || !savedPath) return;
      const bridge = getPlatformBridge();
      const sidecarPath = getStyleSidecarPath(savedPath);
      try {
        if (collectionCtx && isMultiObjectCollectionTab(collectionCtx.tab)) {
          const isActive = collectionCtx.tab.id === collectionCtx.st.activeTabId;
          const colTgs = isActive
            ? collectionCtx.st.collectionTgs
            : collectionCtx.tab.collectionTgs;
          const activeIdx = isActive
            ? collectionCtx.st.collectionActiveIdx
            : collectionCtx.tab.collectionActiveIdx;
          if (colTgs.length > 0) {
            const mergedStyles = buildMergedCollectionStylesForTab(
              collectionCtx.tab,
              collectionCtx.st
            );
            const anyCustom = Object.values(mergedStyles).some(
              (doc) => hasAnyCustomStyle(doc) || hasCustomLayoutPrefs(doc)
            );
            if (!anyCustom) {
              const existing =
                typeof bridge.readNativeFileIfExists === 'function'
                  ? await bridge.readNativeFileIfExists(sidecarPath)
                  : null;
              if (!existing) return;
            }
            await bridge.writeNativeFile(
              sidecarPath,
              encodeUtf8(
                serializeCollectionStyleSidecar(colTgs, mergedStyles, activeIdx, styleDoc)
              )
            );
            return;
          }
        }

        if (!hasAnyCustomStyle(styleDoc) && !hasCustomLayoutPrefs(styleDoc)) {
          const existing =
            typeof bridge.readNativeFileIfExists === 'function'
              ? await bridge.readNativeFileIfExists(sidecarPath)
              : null;
          if (!existing) return;
        }
        await bridge.writeNativeFile(sidecarPath, encodeUtf8(serializeStyleSidecar(styleDoc)));
      } catch (err) {
        // 伴生样式写入失败不阻塞主 TextGrid 保存
        console.warn('[T-Grid] 写入伴生样式文件 (.tgstyle.json) 失败:', err);
      }
    },
    [isDesktop]
  );

  const saveTabAsTextGrid = useCallback(
    async (tabId: string): Promise<boolean> => {
      const st0 = useEditorStore.getState();
      if (tabId === st0.activeTabId) {
        flushActiveEdits();
      }
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === tabId);
      if (!tab) return true;

      if (tab.kind === 'corpus' && tab.corpus) {
        return saveCurrentCorpusEntry(tabId);
      }

      const bridge = getPlatformBridge();
      const isActive = tabId === st.activeTabId;
      const activeTg = isActive ? st.tg : tab.tg;
      const activeStyleDoc = isActive ? st.styleDoc : tab.styleDoc;
      const stem = getBaseStem(tab.filename);

      try {
        const isMultiCol = isMultiObjectCollectionTab(tab);
        const needsRecoveryGuard = Boolean(
          isDesktop &&
            tab.currentFilePath &&
            tab.recoveryState?.saveGuard === 'must-confirm-overwrite'
        );
        let guardAction: SaveGuardAction | null = null;
        if (needsRecoveryGuard && tab.recoveryState) {
          guardAction = await requestSaveGuardDecision({
            kind: 'single',
            tabId,
            filename: tab.filename,
            filePath: tab.currentFilePath,
            recovery: tab.recoveryState,
            canBackupOverwrite: typeof bridge.backupAndWriteNativeFileAtomic === 'function'
          });
          if (guardAction === 'cancel') {
            return false;
          }
          if (guardAction === 'copy') {
            return saveTabAsNewFileRef.current(tabId, {
              defaultNameOverride: isMultiCol
                ? `${stem}_repaired.Collection`
                : `${stem}_repaired.TextGrid`,
              resolveRecoveryGuard: true
            });
          }
        }

        if (isMultiCol) {
          const colItems = buildCollectionItemsForSave(tab, st);
          const colFmt: CollectionFormat =
            tab.sourceFormat === 'collectionBinary' ? 'binary' : 'longText';
          const nextSourceFmt = colFmt === 'binary' ? 'collectionBinary' : 'collectionText';
          const bytes = await bridge.serializeCollection(colItems, colFmt);

          if (isDesktop) {
            if (tab.currentFilePath) {
              if (
                guardAction === 'backup-overwrite' &&
                typeof bridge.backupAndWriteNativeFileAtomic === 'function'
              ) {
                const bakRes = await bridge.backupAndWriteNativeFileAtomic(
                  tab.currentFilePath,
                  bytes
                );
                if (!bakRes) throw new Error('备份原件并写入失败');
                await persistStyleSidecarForDesktop(tab.currentFilePath, activeStyleDoc, { tab, st });
                markTabSaved(tabId, {
                  sourceFormat: nextSourceFmt,
                  markAllCollectionItems: true
                });
                useEditorStore.getState().resolveTabSaveGuard(tabId);
                const bakName = bakRes.backupPath
                  ? getPathBaseName(bakRes.backupPath)
                  : `${tab.filename}.bak`;
                showToast(
                  `已备份原件至 ${bakName} 并保存修复结果`,
                  false,
                  makeRevealAction(tab.currentFilePath)
                );
                return true;
              }
              await bridge.writeNativeFile(tab.currentFilePath, bytes);
              await persistStyleSidecarForDesktop(tab.currentFilePath, activeStyleDoc, { tab, st });
              markTabSaved(tabId, {
                sourceFormat: nextSourceFmt,
                markAllCollectionItems: true
              });
              if (tab.recoveryState?.saveGuard === 'must-confirm-overwrite') {
                useEditorStore.getState().resolveTabSaveGuard(tabId);
              }
              showToast(
                `已保存集合：${tab.filename}（含 ${colItems.length} 个对象）`,
                false,
                makeRevealAction(tab.currentFilePath)
              );
              return true;
            }
            const defaultName = `${stem}.Collection`;
            const savedPath = await bridge.saveNativeFileDialog(
              defaultName,
              [{ name: 'Praat Collection 集合', extensions: ['Collection', 'collection'] }],
              bytes,
              { title: `保存 ${tab.filename}` }
            );
            if (!savedPath) return false;
            await persistStyleSidecarForDesktop(savedPath, activeStyleDoc, { tab, st });
            const savedName = getPathBaseName(savedPath);
            markTabSaved(tabId, {
              filePath: savedPath,
              filename: savedName,
              sourceFormat: nextSourceFmt,
              markAllCollectionItems: true
            });
            if (tab.recoveryState?.saveGuard === 'must-confirm-overwrite') {
              useEditorStore.getState().resolveTabSaveGuard(tabId);
            }
            showToast(
              `已保存集合：${savedName}（含 ${colItems.length} 个对象）`,
              false,
              makeRevealAction(savedPath)
            );
            return true;
          }

          const defaultName = `${stem}.Collection`;
          triggerBlobDownload(
            new Blob([bytes as BlobPart], { type: 'application/octet-stream' }),
            defaultName
          );
          markTabSaved(tabId, {
            filename: defaultName,
            sourceFormat: nextSourceFmt,
            markAllCollectionItems: true
          });
          if (tab.recoveryState?.saveGuard === 'must-confirm-overwrite') {
            useEditorStore.getState().resolveTabSaveGuard(tabId);
          }
          showToast(`已保存集合 ${defaultName}（含 ${colItems.length} 个对象）`);
          return true;
        }

        const fmt = tab.currentFileFormat;
        const bytes = await bridge.serializeTextGrid(activeTg, fmt);
        if (isDesktop) {
          if (tab.currentFilePath) {
            if (
              guardAction === 'backup-overwrite' &&
              typeof bridge.backupAndWriteNativeFileAtomic === 'function'
            ) {
              const bakRes = await bridge.backupAndWriteNativeFileAtomic(
                tab.currentFilePath,
                bytes
              );
              if (!bakRes) throw new Error('备份原件并写入失败');
              await persistStyleSidecarForDesktop(tab.currentFilePath, activeStyleDoc);
              markTabSaved(tabId);
              useEditorStore.getState().resolveTabSaveGuard(tabId);
              const bakName = bakRes.backupPath
                ? getPathBaseName(bakRes.backupPath)
                : `${tab.filename}.bak`;
              showToast(
                `已备份原件至 ${bakName} 并保存修复结果`,
                false,
                makeRevealAction(tab.currentFilePath)
              );
              return true;
            }
            await bridge.writeNativeFile(tab.currentFilePath, bytes);
            await persistStyleSidecarForDesktop(tab.currentFilePath, activeStyleDoc);
            markTabSaved(tabId);
            if (tab.recoveryState?.saveGuard === 'must-confirm-overwrite') {
              useEditorStore.getState().resolveTabSaveGuard(tabId);
            }
            showToast(`已保存：${tab.filename}`, false, makeRevealAction(tab.currentFilePath));
            return true;
          }
          const defaultName = `${stem}.TextGrid`;
          const savedPath = await bridge.saveNativeFileDialog(
            defaultName,
            [{ name: 'Praat TextGrid 文件', extensions: ['TextGrid', 'textgrid'] }],
            bytes,
            { title: `保存 ${tab.filename}` }
          );
          if (!savedPath) return false;
          await persistStyleSidecarForDesktop(savedPath, activeStyleDoc);
          const savedName = getPathBaseName(savedPath);
          markTabSaved(tabId, { filePath: savedPath, filename: savedName, fileFormat: fmt });
          if (tab.recoveryState?.saveGuard === 'must-confirm-overwrite') {
            useEditorStore.getState().resolveTabSaveGuard(tabId);
          }
          showToast(`已保存：${savedName}`, false, makeRevealAction(savedPath));
          return true;
        }

        const defaultName = `${stem}.TextGrid`;
        triggerBlobDownload(
          new Blob([bytes as BlobPart], { type: 'application/octet-stream' }),
          defaultName
        );
        markTabSaved(tabId);
        if (tab.recoveryState?.saveGuard === 'must-confirm-overwrite') {
          useEditorStore.getState().resolveTabSaveGuard(tabId);
        }
        showToast(`已保存 ${defaultName}`);
        return true;
      } catch (err) {
        showToast(`保存失败：${String(err)}`, true);
        return false;
      }
    },
    [
      flushActiveEdits,
      isDesktop,
      makeRevealAction,
      markTabSaved,
      persistStyleSidecarForDesktop,
      requestSaveGuardDecision,
      saveCurrentCorpusEntry,
      showToast
    ]
  );

  const saveTabAsNewFile = useCallback(
    async (
      tabId: string,
      opts?: { defaultNameOverride?: string; resolveRecoveryGuard?: boolean }
    ): Promise<boolean> => {
      const st0 = useEditorStore.getState();
      if (tabId === st0.activeTabId) {
        flushActiveEdits();
      }
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === tabId);
      if (!tab) return false;

      const isCorpus = tab.kind === 'corpus' && Boolean(tab.corpus);
      const isActive = tabId === st.activeTabId;
      const activeTg = isActive ? st.tg : tab.tg;
      const activeStyleDoc = isActive ? st.styleDoc : tab.styleDoc;
      const bridge = getPlatformBridge();

      try {
        if (!isCorpus && isMultiObjectCollectionTab(tab)) {
          const stem = getBaseStem(tab.filename);
          const defaultName = opts?.defaultNameOverride || `${stem}.Collection`;
          const colItems = buildCollectionItemsForSave(tab, st);
          const colFmt: CollectionFormat =
            tab.sourceFormat === 'collectionBinary' ? 'binary' : 'longText';
          const nextSourceFmt = colFmt === 'binary' ? 'collectionBinary' : 'collectionText';
          const bytes = await bridge.serializeCollection(colItems, colFmt);

          if (isDesktop) {
            const savedPath = await bridge.saveNativeFileDialog(
              defaultName,
              [{ name: 'Praat Collection 集合', extensions: ['Collection', 'collection'] }],
              bytes,
              { title: `另存为 ${tab.filename}` }
            );
            if (!savedPath) return false;
            await persistStyleSidecarForDesktop(savedPath, activeStyleDoc, { tab, st });
            const savedName = getPathBaseName(savedPath);
            markTabSaved(tabId, {
              filePath: savedPath,
              filename: savedName,
              sourceFormat: nextSourceFmt,
              markAllCollectionItems: true
            });
            if (opts?.resolveRecoveryGuard || tab.recoveryState?.saveGuard === 'must-confirm-overwrite') {
              useEditorStore.getState().resolveTabSaveGuard(tabId);
            }
            showToast(
              `已另存为集合：${savedName}（含 ${colItems.length} 个对象）`,
              false,
              makeRevealAction(savedPath)
            );
            return true;
          }
          triggerBlobDownload(
            new Blob([bytes as BlobPart], { type: 'application/octet-stream' }),
            defaultName
          );
          markTabSaved(tabId, {
            filename: defaultName,
            sourceFormat: nextSourceFmt,
            markAllCollectionItems: true
          });
          if (opts?.resolveRecoveryGuard || tab.recoveryState?.saveGuard === 'must-confirm-overwrite') {
            useEditorStore.getState().resolveTabSaveGuard(tabId);
          }
          showToast(`已保存集合 ${defaultName}（含 ${colItems.length} 个对象）`);
          return true;
        }

        const activeEntry =
          isCorpus && tab.corpus?.activeItemId ? tab.corpus.itemMap[tab.corpus.activeItemId] : null;
        const baseLabel = activeEntry
          ? getPathBaseName(activeEntry.tgRelPath || activeEntry.label || tab.filename)
          : tab.filename;
        const stem = getBaseStem(baseLabel);
        const fmt = tab.currentFileFormat;
        const defaultName = opts?.defaultNameOverride || `${stem}.TextGrid`;
        const bytes = await bridge.serializeTextGrid(activeTg, fmt);

        if (isDesktop) {
          const savedPath = await bridge.saveNativeFileDialog(
            defaultName,
            [{ name: 'Praat TextGrid 文件', extensions: ['TextGrid', 'textgrid'] }],
            bytes,
            { title: `另存为 ${baseLabel}` }
          );
          if (!savedPath) return false;
          await persistStyleSidecarForDesktop(savedPath, activeStyleDoc);
          const savedName = getPathBaseName(savedPath);
          // 语料库模式下严禁改写标签页 filename/currentFilePath 或清除词条脏标记/草稿
          if (!isCorpus) {
            markTabSaved(tabId, { filePath: savedPath, filename: savedName, fileFormat: fmt });
            if (opts?.resolveRecoveryGuard || tab.recoveryState?.saveGuard === 'must-confirm-overwrite') {
              useEditorStore.getState().resolveTabSaveGuard(tabId);
            }
          } else if (opts?.resolveRecoveryGuard && activeEntry) {
            resolveCorpusItemRecoveryGuard(tabId, activeEntry.id);
          }
          showToast(`已另存为：${savedName}`, false, makeRevealAction(savedPath));
          return true;
        }
        triggerBlobDownload(
          new Blob([bytes as BlobPart], { type: 'application/octet-stream' }),
          defaultName
        );
        if (!isCorpus) {
          markTabSaved(tabId);
          if (opts?.resolveRecoveryGuard || tab.recoveryState?.saveGuard === 'must-confirm-overwrite') {
            useEditorStore.getState().resolveTabSaveGuard(tabId);
          }
        } else if (opts?.resolveRecoveryGuard && activeEntry) {
          resolveCorpusItemRecoveryGuard(tabId, activeEntry.id);
        }
        showToast(`已导出 ${defaultName}`);
        return true;
      } catch (err) {
        showToast(`保存失败：${String(err)}`, true);
        return false;
      }
    },
    [
      flushActiveEdits,
      isDesktop,
      makeRevealAction,
      markTabSaved,
      persistStyleSidecarForDesktop,
      resolveCorpusItemRecoveryGuard,
      showToast
    ]
  );
  saveTabAsNewFileRef.current = saveTabAsNewFile;

  const handleTabContextMenu = useCallback((tabId: string, e: React.MouseEvent) => {
    setTabCtxMenu({ kind: 'tab', tabId, x: e.clientX, y: e.clientY });
  }, []);

  const handleTabStripBlankContextMenu = useCallback((e: React.MouseEvent) => {
    setTabCtxMenu({ kind: 'blank', x: e.clientX, y: e.clientY });
  }, []);

  const handleCloseOtherTabs = useCallback(
    (keepTabId: string) => {
      const st = useEditorStore.getState();
      const others = st.tabs.filter((t) => t.id !== keepTabId).map((t) => t.id);
      if (others.length === 0) return;
      requestCloseTabs(others, '关闭其他标签页', { preferredActiveTabId: keepTabId });
    },
    [requestCloseTabs]
  );

  const handleCloseRightTabs = useCallback(
    (anchorTabId: string) => {
      const st = useEditorStore.getState();
      const idx = st.tabs.findIndex((t) => t.id === anchorTabId);
      if (idx < 0 || idx >= st.tabs.length - 1) return;
      const rightIds = st.tabs.slice(idx + 1).map((t) => t.id);
      requestCloseTabs(rightIds, '关闭右侧标签页');
    },
    [requestCloseTabs]
  );

  const handleCloseSavedTabs = useCallback(() => {
    flushActiveEdits();
    const st = useEditorStore.getState();
    for (const tab of st.tabs) {
      if (tab.kind === 'corpus' && tab.corpus?.activeItemId) {
        stageCorpusItem(tab.id, { flushRecoveryNow: true });
      }
    }
    const latestTabs = useEditorStore.getState().tabs;
    const savedIds = latestTabs.filter((t) => !isTabUnsavedForMenu(t)).map((t) => t.id);
    if (savedIds.length === 0) return;
    closeTabsAndCleanup(savedIds);
  }, [closeTabsAndCleanup, flushActiveEdits, isTabUnsavedForMenu, stageCorpusItem]);

  const handleCloseAllTabs = useCallback(() => {
    const allIds = useEditorStore.getState().tabs.map((t) => t.id);
    if (allIds.length === 0) return;
    requestCloseTabs(allIds, '关闭全部标签页');
  }, [requestCloseTabs]);

  const handleTabCopyText = useCallback(
    (text: string, label: string) => {
      void getPlatformBridge()
        .writeClipboardText(text)
        .then(() => {
          showToast(`已复制${label}`);
        })
        .catch(() => {
          showToast(`复制${label}失败`, true);
        });
    },
    [showToast]
  );

  const handleTabRevealPath = useCallback(
    (targetPath: string) => {
      void getPlatformBridge()
        .revealInExplorer(targetPath)
        .catch(() => {
          showToast('无法打开所在文件夹', true);
        });
    },
    [showToast]
  );

  const getCorpusNativeDirPath = useCallback((tabId: string): string | null => {
    const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
    if (!tab || tab.kind !== 'corpus' || !tab.corpus) return null;
    if (tab.corpus.rootKey.startsWith('sample:') || tab.corpus.rootKey.startsWith('plugin:')) {
      return null;
    }
    return getCorpusAdapter(tab.corpus.projectId)?.nativeDirPath ?? null;
  }, []);

  const handleToggleCorpusAutoPlay = useCallback(() => {
    const st = useEditorStore.getState();
    const tab = st.tabs.find((t) => t.id === st.activeTabId);
    if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
    st.setCorpusOptions({ autoPlay: !tab.corpus.options.autoPlay });
    corpusDraftManager.setProjectIndexDirty(tab.corpus.projectId, true);
    syncCorpusUnsavedToStore(tab.id);
    if (st.corpusAutoSave && tab.corpus.writable) {
      void persistDiskProjectIndex(tab.id, {
        commitAllMeta: corpusDraftManager.getDirtyCount(tab.corpus.projectId) === 0
      });
    } else {
      void persistRecoveryForProjectMeta(tab.id);
    }
  }, [persistDiskProjectIndex, persistRecoveryForProjectMeta, syncCorpusUnsavedToStore]);

  const handleToggleCorpusAutoVad = useCallback(() => {
    const st = useEditorStore.getState();
    const tab = st.tabs.find((t) => t.id === st.activeTabId);
    if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
    st.setCorpusOptions({ autoVad: !tab.corpus.options.autoVad });
    corpusDraftManager.setProjectIndexDirty(tab.corpus.projectId, true);
    syncCorpusUnsavedToStore(tab.id);
    if (st.corpusAutoSave && tab.corpus.writable) {
      void persistDiskProjectIndex(tab.id, {
        commitAllMeta: corpusDraftManager.getDirtyCount(tab.corpus.projectId) === 0
      });
    } else {
      void persistRecoveryForProjectMeta(tab.id);
    }
  }, [persistDiskProjectIndex, persistRecoveryForProjectMeta, syncCorpusUnsavedToStore]);

  const persistDesktopSessionNow = useCallback(() => {
    if (!isDesktop || !sessionRestoredRef.current) return;
    if (sessionSaveTimerRef.current !== null) {
      window.clearTimeout(sessionSaveTimerRef.current);
      sessionSaveTimerRef.current = null;
    }
    const st = useEditorStore.getState();
    if (!st.restoreSessionOnStartup) return;

    const entries: PersistedSessionTab[] = [];
    let activeIndex = -1;

    for (const tab of st.tabs) {
      if (tab.kind === 'corpus' && tab.corpus) {
        const adapter = getCorpusAdapter(tab.corpus.projectId);
        const dirPath = adapter?.nativeDirPath;
        if (!dirPath) continue;
        if (tab.id === st.activeTabId) {
          activeIndex = entries.length;
        }
        entries.push({
          kind: 'corpus',
          dirPath,
          activeItemId: tab.corpus.activeItemId
        });
      } else if (tab.currentFilePath) {
        if (tab.id === st.activeTabId) {
          activeIndex = entries.length;
        }
        entries.push({
          kind: 'single',
          filePath: tab.currentFilePath
        });
      }
    }

    savePersistedSession({
      version: 1,
      activeIndex: activeIndex >= 0 ? activeIndex : 0,
      tabs: entries
    });
  }, [isDesktop]);

  useEffect(() => {
    if (!isDesktop || !sessionRestoredRef.current || !restoreSessionOnStartup) return;
    if (sessionSaveTimerRef.current !== null) {
      window.clearTimeout(sessionSaveTimerRef.current);
    }
    sessionSaveTimerRef.current = window.setTimeout(() => {
      sessionSaveTimerRef.current = null;
      persistDesktopSessionNow();
    }, 300);
    return () => {
      if (sessionSaveTimerRef.current !== null) {
        window.clearTimeout(sessionSaveTimerRef.current);
        sessionSaveTimerRef.current = null;
      }
    };
  }, [
    isDesktop,
    tabs,
    activeTabId,
    activeCorpus?.activeItemId,
    restoreSessionOnStartup,
    persistDesktopSessionNow
  ]);

  const destroyDesktopWindow = useCallback(async () => {
    if (!isDesktop) return;
    persistDesktopSessionNow();
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().destroy();
    } catch {
      // ignore
    }
  }, [isDesktop, persistDesktopSessionNow]);

  const handleUnsavedCancel = useCallback(() => {
    if (unsavedBusyRef.current) return;
    setUnsavedDialog(null);
  }, []);

  const handleUnsavedDiscard = useCallback(() => {
    const dlg = unsavedDialogRef.current;
    if (!dlg || unsavedBusyRef.current) return;
    setUnsavedDialog(null);
    if (dlg.mode === 'tab') {
      const targetTab = useEditorStore.getState().tabs.find((t) => t.id === dlg.tabId);
      if (targetTab?.kind === 'corpus' && targetTab.corpus) {
        const rootKey = targetTab.corpus.rootKey;
        const projId = targetTab.corpus.projectId;
        corpusDraftManager.clearProject(projId);
        if (!shouldSkipRecovery(rootKey)) {
          void deleteProjectRecovery(rootKey);
        }
      }
      closeTabAndCleanup(dlg.tabId);
    } else if (dlg.mode === 'batch-tabs') {
      const curTabs = useEditorStore.getState().tabs;
      for (const item of dlg.dirtyTabs) {
        const t = curTabs.find((x) => x.id === item.id);
        if (t?.kind === 'corpus' && t.corpus) {
          corpusDraftManager.clearProject(t.corpus.projectId);
          if (!shouldSkipRecovery(t.corpus.rootKey)) {
            void deleteProjectRecovery(t.corpus.rootKey);
          }
        }
      }
      closeTabsAndCleanup(dlg.targetTabIds);
    } else {
      void (async () => {
        const curTabs = useEditorStore.getState().tabs;
        for (const item of dlg.dirtyTabs) {
          const t = curTabs.find((x) => x.id === item.id);
          if (t?.kind === 'corpus' && t.corpus) {
            corpusDraftManager.clearProject(t.corpus.projectId);
            if (!shouldSkipRecovery(t.corpus.rootKey)) {
              await deleteProjectRecovery(t.corpus.rootKey);
            }
          }
        }
        await destroyDesktopWindow();
      })();
    }
  }, [closeTabAndCleanup, closeTabsAndCleanup, destroyDesktopWindow]);

  const handleUnsavedSave = useCallback(async () => {
    const dlg = unsavedDialogRef.current;
    if (!dlg || unsavedBusyRef.current) return;

    setUnsavedBusy(true);
    try {
      if (dlg.mode === 'tab') {
        const targetTab = useEditorStore.getState().tabs.find((t) => t.id === dlg.tabId);
        let ok = true;
        if (targetTab?.kind === 'corpus' && targetTab.corpus) {
          ok = targetTab.corpus.writable
            ? await saveAllCorpusEntries(dlg.tabId)
            : await handleExportCorpusZip(dlg.tabId);
        } else {
          ok = await saveTabAsTextGrid(dlg.tabId);
        }
        setUnsavedDialog(null);
        if (ok) {
          closeTabAndCleanup(dlg.tabId);
        }
      } else if (dlg.mode === 'batch-tabs') {
        for (const item of dlg.dirtyTabs) {
          const curTab = useEditorStore.getState().tabs.find((t) => t.id === item.id);
          if (!curTab) continue;
          if (curTab.kind === 'corpus' && curTab.corpus) {
            const ok = curTab.corpus.writable
              ? await saveAllCorpusEntries(curTab.id)
              : await handleExportCorpusZip(curTab.id);
            if (!ok) {
              setUnsavedDialog(null);
              return;
            }
            continue;
          }
          if (!curTab.isDirty) continue;
          if (!curTab.currentFilePath && useEditorStore.getState().activeTabId !== curTab.id) {
            handleSwitchTab(curTab.id);
          }
          const ok = await saveTabAsTextGrid(curTab.id);
          if (!ok) {
            setUnsavedDialog(null);
            return;
          }
        }
        setUnsavedDialog(null);
        closeTabsAndCleanup(dlg.targetTabIds);
      } else {
        for (const item of dlg.dirtyTabs) {
          const curTab = useEditorStore.getState().tabs.find((t) => t.id === item.id);
          if (!curTab) continue;
          if (curTab.kind === 'corpus' && curTab.corpus) {
            const ok = curTab.corpus.writable
              ? await saveAllCorpusEntries(curTab.id)
              : await handleExportCorpusZip(curTab.id);
            if (!ok) {
              setUnsavedDialog(null);
              return;
            }
            continue;
          }
          if (!curTab.isDirty) continue;
          if (!curTab.currentFilePath && useEditorStore.getState().activeTabId !== curTab.id) {
            handleSwitchTab(curTab.id);
          }
          const ok = await saveTabAsTextGrid(curTab.id);
          if (!ok) {
            setUnsavedDialog(null);
            return;
          }
        }
        setUnsavedDialog(null);
        await destroyDesktopWindow();
      }
    } finally {
      setUnsavedBusy(false);
    }
  }, [
    closeTabAndCleanup,
    closeTabsAndCleanup,
    destroyDesktopWindow,
    handleExportCorpusZip,
    handleSwitchTab,
    saveAllCorpusEntries,
    saveTabAsTextGrid
  ]);

  const openFilePayloads = useCallback(
    async (
      files: IncomingFilePayload[],
      opts?: {
        replaceActiveTab?: boolean;
        silent?: boolean;
        standaloneAudioInNewTab?: boolean;
        nonInteractive?: boolean;
      }
    ): Promise<string[]> => {
      const bridge = getPlatformBridge();
      const svgFiles = files.filter((f) => SVG_EXT_RE.test(f.name));
      const styleFiles = files.filter((f) => STYLE_SIDECAR_RE.test(f.name));
      const audioFiles = files.filter((f) => AUDIO_EXT_RE.test(f.name));
      const docFiles = files.filter(
        (f) =>
          !AUDIO_EXT_RE.test(f.name) &&
          !STYLE_SIDECAR_RE.test(f.name) &&
          !SVG_EXT_RE.test(f.name)
      );

      const normalizeStemKey = (name: string) =>
        splitFileStemAndExt(name).stem.normalize('NFC').toLowerCase();
      const docPriority = (name: string) => {
        const { ext } = splitFileStemAndExt(name);
        if (ext === 'textgrid') return 0;
        if (ext === 'collection') return 1;
        if (ext === 'intervaltier' || ext === 'texttier') return 2;
        if (ext === 'txt') return 3;
        return 4;
      };
      const audioPriority = (name: string) => {
        const { ext } = splitFileStemAndExt(name);
        if (ext === 'wav') return 0;
        if (ext === 'flac') return 1;
        if (ext === 'mp3') return 2;
        return 3;
      };
      const parentOfPath = (p?: string | null) => {
        if (!p) return '';
        const idx = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
        return idx > 0 ? normalizeDropPathKey(p.slice(0, idx)) : '';
      };

      const sortedDocFiles = [...docFiles].sort(
        (a, b) => docPriority(a.name) - docPriority(b.name)
      );

      // 建立按 NFC 归一化主干（及父目录）索引的显式音频表，严禁将异名标注与音频强行绑成一对
      const sortedAudios = audioFiles
        .map((f, idx) => ({
          idx,
          file: f,
          stemKey: normalizeStemKey(f.name),
          parentKey: parentOfPath(f.path)
        }))
        .sort((a, b) => audioPriority(a.file.name) - audioPriority(b.file.name));
      const consumedAudioIndices = new Set<number>();

      const indexedStyles = styleFiles.map((f, idx) => ({
        idx,
        file: f,
        stemKey: normalizeStemKey(f.name),
        parentKey: parentOfPath(f.path)
      }));
      const consumedStyleIndices = new Set<number>();

      const takeMatchingAudio = (docFile: IncomingFilePayload): IncomingFilePayload | null => {
        const docStem = normalizeStemKey(docFile.name);
        const docParent = parentOfPath(docFile.path);
        const exactMatch = sortedAudios.find(
          (a) =>
            !consumedAudioIndices.has(a.idx) &&
            a.stemKey === docStem &&
            (docParent === '' || a.parentKey === '' || a.parentKey === docParent)
        );
        if (exactMatch) {
          consumedAudioIndices.add(exactMatch.idx);
          return exactMatch.file;
        }
        return null;
      };

      const takeMatchingStyle = (docFile: IncomingFilePayload): IncomingFilePayload | null => {
        const docStem = normalizeStemKey(docFile.name);
        const docParent = parentOfPath(docFile.path);
        const exactMatch = indexedStyles.find(
          (s) =>
            !consumedStyleIndices.has(s.idx) &&
            s.stemKey === docStem &&
            (docParent === '' || s.parentKey === '' || s.parentKey === docParent)
        );
        if (exactMatch) {
          consumedStyleIndices.add(exactMatch.idx);
          return exactMatch.file;
        }
        return null;
      };

      const tryApplyStyleBytesToTab = (
        tabId: string,
        bytes: Uint8Array,
        tg: TextGrid,
        markDirty: boolean,
        collectionTgs?: readonly TextGrid[],
        activeIdx = 0
      ): { ok: boolean; note: string } => {
        const parsed = parseStyleSidecarForTabPayload(
          decodeUtf8(bytes),
          tg,
          collectionTgs,
          activeIdx
        );
        if (!parsed.ok) return { ok: false, note: '' };
        useEditorStore.getState().loadStyleDocForTab(tabId, parsed.activeStyle, {
          markDirty,
          ...(parsed.collectionItemStyles
            ? { collectionItemStyles: parsed.collectionItemStyles }
            : {})
        });
        return { ok: true, note: parsed.note };
      };

      let replaceFirst = Boolean(opts?.replaceActiveTab);
      const silent = Boolean(opts?.silent);
      const nonInteractive = Boolean(opts?.nonInteractive);
      const openedTabIds: string[] = [];

      for (const file of sortedDocFiles) {
        const lower = file.name.toLowerCase();
        const matchedExplicitAudio = takeMatchingAudio(file);
        const matchedExplicitStyle = takeMatchingStyle(file);

        // If desktop file path is already open in a tab, switch directly to it
        if (file.path) {
          const existing = useEditorStore.getState().findTabByPath(file.path);
          if (existing) {
            handleSwitchTab(existing.id);
            let styleAppliedNote = '';
            if (matchedExplicitStyle) {
              const stCur = useEditorStore.getState();
              const isExistingActive = existing.id === stCur.activeTabId;
              const res = tryApplyStyleBytesToTab(
                existing.id,
                matchedExplicitStyle.bytes,
                isExistingActive ? stCur.tg : existing.tg,
                true,
                isExistingActive ? stCur.collectionTgs : existing.collectionTgs,
                isExistingActive ? stCur.collectionActiveIdx : existing.collectionActiveIdx
              );
              if (res.ok) {
                styleAppliedNote = res.note;
              }
            }
            if (matchedExplicitAudio) {
              try {
                await loadAudioBytesForTab(
                  existing.id,
                  matchedExplicitAudio.bytes,
                  matchedExplicitAudio.name,
                  0,
                  matchedExplicitAudio.path ?? null
                );
                if (!silent) showToast(`已切换至已打开标签页并载入录音：${matchedExplicitAudio.name}`);
              } catch (err) {
                if (!silent) showToast(`音频解码失败：${String(err)}`, true);
              }
            } else if (matchedExplicitStyle && !silent) {
              showToast(
                styleAppliedNote
                  ? `已切换至已打开标签页并载入样式（${styleAppliedNote}）`
                  : `已切换至已打开标签页并载入样式：${matchedExplicitStyle.name}`
              );
            } else if (!silent) {
              showToast('已切换至已打开的标签页');
            }
            openedTabIds.push(existing.id);
            replaceFirst = false;
            continue;
          }
        }

        try {
          const initialOptions: ParseOptions = { allowRecovery: true, includeSnippets: true };
          let outcome = await bridge.parsePraatFileWithRecovery(
            file.bytes,
            file.name,
            initialOptions
          );
          let appliedOptions: ParseOptions = initialOptions;
          let openInReadOnly = false;
          let usedCompatibleFastPath = false;

          if (hasLossyOrEncodingRisk(outcome)) {
            if (nonInteractive) {
              openInReadOnly = true;
            } else {
              const decision = await requestOpenRepairDecision(
                file.name,
                file.bytes,
                outcome,
                initialOptions
              );
              if (decision.action === 'cancel') {
                continue;
              }
              outcome = decision.outcome;
              appliedOptions = decision.options;
              openInReadOnly = decision.action === 'readonly';
            }
          } else if (outcome.mode !== 'strict' || outcome.issues.length > 0) {
            usedCompatibleFastPath = true;
          }

          const doc = outcome.document;
          const tgs: TextGrid[] = [];
          const sounds: SoundObject[] = [];
          for (const item of doc.items) {
            if (item.type === 'TextGrid') tgs.push(item);
            else if (item.type === 'Sound') {
              const { type: _ignoredType, ...snd } = item;
              sounds.push(snd);
            }
          }
          const firstSound = sounds[0] ?? null;
          if (tgs.length === 0) {
            if (firstSound) {
              const targetTabId = useEditorStore.getState().activeTabId;
              const decodeSeq = (tabAudioDecodeSeqRef.current.get(targetTabId) ?? 0) + 1;
              tabAudioDecodeSeqRef.current.set(targetTabId, decodeSeq);
              const { buffer, mono } = playerRef.current!.soundObjectToBuffer(firstSound);
              const midSt = useEditorStore.getState();
              const midTab = midSt.tabs.find((t) => t.id === targetTabId);
              const midTg = targetTabId === midSt.activeTabId ? midSt.tg : midTab?.tg;
              const effectiveOffset =
                midTab && !midTab.isBlankPlaceholder
                  ? resolveAlignedAudioOffset(midTg, buffer.duration, firstSound.xmin)
                  : firstSound.xmin;
              const analysis = await bridge.loadPcmSession(mono, buffer.sampleRate, effectiveOffset);
              const latestSt = useEditorStore.getState();
              const latestTab = latestSt.tabs.find((t) => t.id === targetTabId);
              if (!latestTab || tabAudioDecodeSeqRef.current.get(targetTabId) !== decodeSeq) {
                releaseAudioSessionResources(analysis.sessionId);
                continue;
              }
              const prevSessionId = latestTab.analysis?.sessionId ?? null;
              if (prevSessionId !== null && prevSessionId !== analysis.sessionId) {
                releaseAudioSessionResources(prevSessionId);
              }
              if (latestSt.activeTabId === targetTabId) {
                useEditorStore.getState().updateBlankTabDuration(effectiveOffset, buffer.duration);
              }
              setTabAudioBuffer(targetTabId, buffer);
              setAudioMetaForTab(targetTabId, {
                name: firstSound.name || file.name,
                offset: effectiveOffset,
                duration: buffer.duration,
                sampleRate: buffer.sampleRate,
                analysis,
                filePath: file.path ?? null
              });
              if (useEditorStore.getState().activeTabId === targetTabId) {
                playerRef.current!.setBuffer(buffer, effectiveOffset);
                setAudioBuffer(buffer);
              }
              if (!silent) showToast(`已从 Praat 文件载入音频：${firstSound.name || file.name}`);
              continue;
            }
            if (!nonInteractive) {
              setUnrecoverableModal({
                filename: file.name,
                fileSizeBytes: file.bytes.byteLength,
                reason: '文件中未检测到有效的 TextGrid 或 Sound 对象',
                rawHeadBytes: file.bytes.slice(0, 128)
              });
            } else if (!silent) {
              showToast('文件中未包含 TextGrid 对象', true);
            }
            continue;
          }
          for (const tgItem of tgs) {
            await prefetchTrigraphCache(tgItem, bridge);
          }
          const needsRecoveryState =
            outcome.mode !== 'strict' ||
            outcome.issues.length > 0 ||
            outcome.hadEncodingReplacements;
          const rawBytesCacheKey = needsRecoveryState ? putRecoveryRawBytes(file.bytes) : undefined;
          const recoveryState = needsRecoveryState
            ? buildDocumentRecoveryState(outcome, {
                rawBytesCacheKey,
                parseOptions: appliedOptions,
                readOnlyInspect: openInReadOnly,
                saveGuard: 'must-confirm-overwrite'
              })
            : null;
          const fileFormat = inferTextGridFormat(doc.sourceFormat);
          const isCollection =
            doc.items.length > 1 ||
            doc.sourceFormat === 'collectionText' ||
            doc.sourceFormat === 'collectionBinary' ||
            lower.endsWith('.collection');
          const resolvedPath = file.path ?? null;

          flushActiveEdits();
          const st = useEditorStore.getState();
          const curActiveTab = st.tabs.find((t) => t.id === st.activeTabId);
          const canReuseActive =
            (replaceFirst && curActiveTab?.kind !== 'corpus') ||
            Boolean(
              curActiveTab &&
                curActiveTab.kind !== 'corpus' &&
                curActiveTab.isBlankPlaceholder &&
                !curActiveTab.isDirty &&
                !curActiveTab.audioName
            );
          replaceFirst = false;

          let targetTabId: string;
          if (canReuseActive && curActiveTab) {
            if (curActiveTab.audioName || curActiveTab.analysis) {
              await evictTabAudio(curActiveTab.id);
            }
            setDocument(tgs[0], file.name, isCollection ? tgs : [], 0, {
              filePath: resolvedPath,
              fileFormat,
              sourceFormat: doc.sourceFormat,
              collectionSounds: sounds.length > 0 ? sounds : undefined,
              isBlankPlaceholder: false,
              baselineKind: 'open',
              recoveryState
            });
            targetTabId = curActiveTab.id;
            syncParseErrorModeForTab(targetTabId);
            syncPlayerForTab(targetTabId);
          } else {
            playerRef.current?.stop(false);
            targetTabId = useEditorStore.getState().createNewTab({
              tg: tgs[0],
              filename: file.name,
              collectionTgs: isCollection ? tgs : [],
              collectionSounds: sounds.length > 0 ? sounds : undefined,
              sourceFormat: doc.sourceFormat,
              activeIdx: 0,
              filePath: resolvedPath,
              fileFormat,
              isBlankPlaceholder: false,
              baselineKind: 'open',
              recoveryState
            });
            syncParseErrorModeForTab(targetTabId);
            syncPlayerForTab(targetTabId);
          }
          openedTabIds.push(targetTabId);

          // 载入伴生 .tgstyle.json（显式同批拖入优先，其次桌面端磁盘自动探测）
          let sidecarReconcileNote = '';
          let sidecarLoaded = false;
          if (matchedExplicitStyle) {
            const applied = tryApplyStyleBytesToTab(
              targetTabId,
              matchedExplicitStyle.bytes,
              tgs[0],
              false,
              isCollection ? tgs : undefined,
              0
            );
            if (applied.ok) {
              sidecarLoaded = true;
              sidecarReconcileNote = applied.note;
            }
          } else if (isDesktop && resolvedPath) {
            try {
              const sidecarPath = getStyleSidecarPath(resolvedPath);
              let sidecarBytes: Uint8Array | null = null;
              if (typeof bridge.readNativeFileIfExists === 'function') {
                sidecarBytes = await bridge.readNativeFileIfExists(sidecarPath);
              } else {
                const openedSidecar = await bridge.readNativeFile(sidecarPath);
                sidecarBytes = openedSidecar?.bytes ?? null;
              }
              if (sidecarBytes && sidecarBytes.byteLength > 0) {
                const applied = tryApplyStyleBytesToTab(
                  targetTabId,
                  sidecarBytes,
                  tgs[0],
                  false,
                  isCollection ? tgs : undefined,
                  0
                );
                if (applied.ok) {
                  sidecarLoaded = true;
                  sidecarReconcileNote = applied.note;
                }
              }
            } catch {
              // 静默忽略伴生样式读取失败
            }
          }

          if (firstSound) {
            const decodeSeq = (tabAudioDecodeSeqRef.current.get(targetTabId) ?? 0) + 1;
            tabAudioDecodeSeqRef.current.set(targetTabId, decodeSeq);
            const { buffer, mono } = playerRef.current!.soundObjectToBuffer(firstSound);
            const effectiveOffset = resolveAlignedAudioOffset(
              tgs[0],
              buffer.duration,
              firstSound.xmin
            );
            const analysis = await bridge.loadPcmSession(mono, buffer.sampleRate, effectiveOffset);
            const postSt = useEditorStore.getState();
            const postTab = postSt.tabs.find((t) => t.id === targetTabId);
            if (!postTab || tabAudioDecodeSeqRef.current.get(targetTabId) !== decodeSeq) {
              releaseAudioSessionResources(analysis.sessionId);
            } else {
              const prevSessionId = postTab.analysis?.sessionId ?? null;
              if (prevSessionId !== null && prevSessionId !== analysis.sessionId) {
                releaseAudioSessionResources(prevSessionId);
              }
              setTabAudioBuffer(targetTabId, buffer);
              setAudioMetaForTab(targetTabId, {
                name: firstSound.name || `${file.name} (Sound)`,
                offset: effectiveOffset,
                duration: buffer.duration,
                sampleRate: buffer.sampleRate,
                analysis,
                filePath: file.path ?? null
              });
              if (useEditorStore.getState().activeTabId === targetTabId) {
                playerRef.current!.setBuffer(buffer, effectiveOffset);
                setAudioBuffer(buffer);
              }
              if (!silent) showToast(`已载入集合：${tgs.length} 个 TextGrid + 配套音频`);
            }
          } else if (matchedExplicitAudio) {
            try {
              await loadAudioBytesForTab(
                targetTabId,
                matchedExplicitAudio.bytes,
                matchedExplicitAudio.name,
                0,
                matchedExplicitAudio.path ?? null
              );
              if (!silent) {
                const styleSuffix = sidecarReconcileNote
                  ? `（已载入伴生样式，${sidecarReconcileNote}）`
                  : sidecarLoaded
                    ? '（已载入伴生样式）'
                    : '';
                showToast(
                  `已配对载入：${file.name} + ${matchedExplicitAudio.name}${styleSuffix}`
                );
              }
            } catch (err) {
              if (!silent) showToast(`音频解码失败：${String(err)}`, true);
            }
          } else {
            let autoPairedAudioName: string | null = null;
            if (isDesktop && file.path) {
              try {
                const companionPath = await bridge.findCompanionAudio(file.path);
                if (companionPath) {
                  const wavFile = await bridge.readNativeFile(companionPath);
                  if (wavFile) {
                    await loadAudioBytesForTab(
                      targetTabId,
                      wavFile.bytes,
                      wavFile.name,
                      0,
                      wavFile.path ?? companionPath
                    );
                    autoPairedAudioName = wavFile.name;
                  }
                }
              } catch {
                // Ignore companion audio errors silently; TextGrid is already loaded
              }
            }

            if (!silent) {
              if (usedCompatibleFastPath) {
                showToast(`已以兼容模式打开「${file.name}」，原文件未被修改`);
              } else if (openInReadOnly) {
                showToast(`已以兼容只读模式打开「${file.name}」，原文件未被修改`);
              } else if (recoveryState) {
                showToast(`已应用修复并打开「${file.name}」，原文件未被修改`);
              } else if (sidecarReconcileNote) {
                showToast(`已载入伴生样式（${sidecarReconcileNote}）`);
              } else if (autoPairedAudioName) {
                showToast(
                  sidecarLoaded
                    ? `已自动配对加载同名音频与伴生样式：${autoPairedAudioName}`
                    : `已自动配对加载同名音频: ${autoPairedAudioName}`
                );
              } else if (sidecarLoaded) {
                showToast(`已载入：${file.name}（含伴生样式）`);
              } else {
                showToast(
                  tgs.length > 1
                    ? `已载入集合：${file.name}（含 ${tgs.length} 个 TextGrid）`
                    : `已载入：${file.name}`
                );
              }
            }
          }
        } catch (err) {
          const reason = String(err instanceof Error ? err.message : err);
          if (!nonInteractive) {
            setUnrecoverableModal({
              filename: file.name,
              fileSizeBytes: file.bytes.byteLength,
              reason,
              rawHeadBytes: file.bytes.slice(0, 128)
            });
          } else if (!silent) {
            showToast(`解析失败：${reason}`, true);
          }
        }
      }

      // 处理含 <tgrid:project> 工程元数据的 SVG 矢量图还原
      for (const svgFile of svgFiles) {
        try {
          const payload = extractProjectFromSvgText(decodeUtf8(svgFile.bytes));
          if (!payload) {
            if (!silent) {
              showToast('该 SVG 不含 T·Grid 工程数据，已忽略');
            }
            continue;
          }
          await prefetchTrigraphCache(payload.tg, bridge);
          const { doc: reconciledStyle } = reconcileStyleDocument(payload.styleDoc, payload.tg);
          const restoredFilename =
            payload.filename || `${getBaseStem(svgFile.name)}.TextGrid`;

          flushActiveEdits();
          const st = useEditorStore.getState();
          const curActiveTab = st.tabs.find((t) => t.id === st.activeTabId);
          const canReuseActive =
            (replaceFirst && curActiveTab?.kind !== 'corpus') ||
            Boolean(
              curActiveTab &&
                curActiveTab.kind !== 'corpus' &&
                curActiveTab.isBlankPlaceholder &&
                !curActiveTab.isDirty &&
                !curActiveTab.audioName
            );
          replaceFirst = false;

          let targetTabId: string;
          if (canReuseActive && curActiveTab) {
            if (curActiveTab.audioName || curActiveTab.analysis) {
              await evictTabAudio(curActiveTab.id);
            }
            setDocument(payload.tg, restoredFilename, [], 0, {
              filePath: null,
              fileFormat: 'longText',
              isBlankPlaceholder: false,
              baselineKind: 'open',
              styleDoc: reconciledStyle
            });
            targetTabId = curActiveTab.id;
            syncPlayerForTab(targetTabId);
          } else {
            playerRef.current?.stop(false);
            targetTabId = useEditorStore.getState().createNewTab({
              tg: payload.tg,
              styleDoc: reconciledStyle,
              filename: restoredFilename,
              filePath: null,
              fileFormat: 'longText',
              isBlankPlaceholder: false,
              baselineKind: 'open'
            });
            syncPlayerForTab(targetTabId);
          }
          openedTabIds.push(targetTabId);
          if (!silent) {
            showToast('已从 SVG 还原标注与样式');
          }
        } catch (err) {
          if (!silent) showToast(`SVG 解析失败：${String(err)}`, true);
        }
      }

      // 处理单独拖入（未与同批 TextGrid 配对）的 .tgstyle.json 样式包：应用到当前标签页
      const remainingStyles = indexedStyles.filter((s) => !consumedStyleIndices.has(s.idx));
      for (const entry of remainingStyles) {
        const curSt = useEditorStore.getState();
        const applied = tryApplyStyleBytesToTab(
          curSt.activeTabId,
          entry.file.bytes,
          curSt.tg,
          true,
          curSt.collectionTgs,
          curSt.collectionActiveIdx
        );
        if (!applied.ok) {
          if (!silent) showToast(`样式文件解析失败：${entry.file.name}`, true);
          continue;
        }
        if (!silent) {
          showToast(
            applied.note
              ? `已应用样式文件：${entry.file.name}（${applied.note}）`
              : `已应用样式文件：${entry.file.name}`
          );
        }
      }

      // 处理剩余未配对的独立音频文件（若同批含异名标注/SVG 或多段音频，必须各自独立建标签页，绝不串绑）
      const remainingAudios = audioFiles.filter((_, idx) => !consumedAudioIndices.has(idx));
      const openAudioInNewTabs =
        Boolean(opts?.standaloneAudioInNewTab) ||
        remainingAudios.length > 1 ||
        sortedDocFiles.length > 0 ||
        svgFiles.length > 0;
      for (const audioFile of remainingAudios) {
        try {
          let targetTabId = useEditorStore.getState().activeTabId;
          if (openAudioInNewTabs) {
            flushActiveEdits();
            const st = useEditorStore.getState();
            const curActiveTab = st.tabs.find((t) => t.id === st.activeTabId);
            const { stem } = splitFileStemAndExt(audioFile.name);
            const targetName = `${stem || audioFile.name}.TextGrid`;
            const canReuseBlank = Boolean(
              curActiveTab &&
                curActiveTab.kind !== 'corpus' &&
                curActiveTab.isBlankPlaceholder &&
                !curActiveTab.isDirty &&
                !curActiveTab.audioName
            );
            if (canReuseBlank && curActiveTab) {
              setDocument(createSample('blank').tg, targetName, [], 0, {
                filePath: null,
                fileFormat: 'longText',
                isBlankPlaceholder: true,
                baselineKind: 'blank'
              });
              targetTabId = curActiveTab.id;
              syncPlayerForTab(targetTabId);
            } else {
              playerRef.current?.stop(false);
              targetTabId = useEditorStore.getState().createNewTab({
                tg: createSample('blank').tg,
                filename: targetName,
                isBlankPlaceholder: true,
                baselineKind: 'blank'
              });
              syncPlayerForTab(targetTabId);
            }
            openedTabIds.push(targetTabId);
          }
          await loadAudioBytesForTab(
            targetTabId,
            audioFile.bytes,
            audioFile.name,
            0,
            audioFile.path ?? null
          );
          if (!silent) showToast(`已载入录音：${audioFile.name}`);
        } catch (err) {
          if (!silent) showToast(`音频解码失败：${String(err)}`, true);
        }
      }

      return openedTabIds;
    },
    [
      evictTabAudio,
      flushActiveEdits,
      handleSwitchTab,
      isDesktop,
      loadAudioBytesForTab,
      releaseAudioSessionResources,
      requestOpenRepairDecision,
      setAudioMetaForTab,
      setDocument,
      showToast,
      syncParseErrorModeForTab,
      syncPlayerForTab
    ]
  );

  const readDropEntryBytes = useCallback(async (entry: DropInputEntry): Promise<Uint8Array | null> => {
    if (entry.path) {
      const cached = bulkDropPreloadedBytesRef.current.get(normalizeDropPathKey(entry.path));
      if (cached) return cached;
      const opened = await getPlatformBridge().readNativeFile(entry.path);
      return opened?.bytes ?? null;
    }
    if (entry.file) {
      return new Uint8Array(await entry.file.arrayBuffer());
    }
    return null;
  }, []);

  const openDroppedDirectories = useCallback(
    async (dirs: DropDirectoryCandidate[], opts?: { silent?: boolean }): Promise<number> => {
      const bridge = getPlatformBridge();
      let openedCount = 0;
      for (const dir of dirs) {
        if (dir.alreadyOpenTabId) {
          handleSwitchTab(dir.alreadyOpenTabId);
          continue;
        }
        try {
          let adapter: CorpusWorkspaceAdapter | null = null;
          if (isDesktop && dir.path) {
            adapter = await openTauriCorpusAdapter(bridge, dir.path);
          } else if (dir.dirHandle) {
            adapter = await createWebFsaCorpusAdapterFromHandle(dir.dirHandle);
          } else if (dir.dirFiles && dir.dirFiles.length > 0) {
            adapter = createWebFallbackCorpusAdapter(dir.dirFiles, dir.name);
          }
          if (adapter) {
            const tabId = await openCorpusWithAdapter(adapter, { silent: opts?.silent });
            if (tabId) openedCount += 1;
          } else if (!opts?.silent) {
            showToast(`文件夹「${dir.name}」中没有可打开的文件`, true);
          }
        } catch (err) {
          showToast(`打开文件夹「${dir.name}」失败：${String(err)}`, true);
        }
      }
      return openedCount;
    },
    [handleSwitchTab, isDesktop, openCorpusWithAdapter, showToast]
  );

  const openDroppedUnits = useCallback(
    async (
      units: DropOpenUnit[],
      opts?: { silent?: boolean; standaloneStyleFiles?: DropInputEntry[] }
    ): Promise<number> => {
      const standaloneAudioInNewTab = units.length > 1;
      let openedCount = 0;

      for (const unit of units) {
        if (unit.alreadyOpenTabId && !unit.audio && !unit.styleSidecar) {
          handleSwitchTab(unit.alreadyOpenTabId);
          continue;
        }
        const unitPayloads: IncomingFilePayload[] = [];
        if (unit.doc) {
          try {
            const bytes = await readDropEntryBytes(unit.doc);
            if (bytes) {
              unitPayloads.push({
                name: unit.doc.name,
                bytes,
                path: unit.doc.path ?? null
              });
            }
          } catch (err) {
            showToast(`读取文件「${unit.doc.name}」失败：${String(err)}`, true);
          }
        }
        if (unit.styleSidecar) {
          try {
            const bytes = await readDropEntryBytes(unit.styleSidecar);
            if (bytes) {
              unitPayloads.push({
                name: unit.styleSidecar.name,
                bytes,
                path: unit.styleSidecar.path ?? null
              });
            }
          } catch (err) {
            showToast(`读取样式文件「${unit.styleSidecar.name}」失败：${String(err)}`, true);
          }
        }
        if (unit.audio) {
          try {
            const bytes = await readDropEntryBytes(unit.audio);
            if (bytes) {
              unitPayloads.push({
                name: unit.audio.name,
                bytes,
                path: unit.audio.path ?? null
              });
            }
          } catch (err) {
            showToast(`读取音频「${unit.audio.name}」失败：${String(err)}`, true);
          }
        }
        if (unitPayloads.length === 0) continue;
        const ids = await openFilePayloads(unitPayloads, {
          silent: opts?.silent,
          standaloneAudioInNewTab
        });
        openedCount += ids.length > 0 ? ids.length : unit.audio && !unit.doc ? 1 : 0;
      }

      if (opts?.standaloneStyleFiles && opts.standaloneStyleFiles.length > 0) {
        const stylePayloads: IncomingFilePayload[] = [];
        for (const styleEntry of opts.standaloneStyleFiles) {
          try {
            const bytes = await readDropEntryBytes(styleEntry);
            if (bytes) {
              stylePayloads.push({
                name: styleEntry.name,
                bytes,
                path: styleEntry.path ?? null
              });
            }
          } catch (err) {
            showToast(`读取样式文件「${styleEntry.name}」失败：${String(err)}`, true);
          }
        }
        if (stylePayloads.length > 0) {
          await openFilePayloads(stylePayloads, { silent: opts?.silent });
        }
      }

      return openedCount;
    },
    [handleSwitchTab, openFilePayloads, readDropEntryBytes, showToast]
  );

  const processDropEntries = useCallback(
    async (entries: DropInputEntry[]) => {
      if (entries.length === 0) {
        bulkDropPreloadedBytesRef.current.clear();
        return;
      }
      const st = useEditorStore.getState();
      const plan = analyzeDropIntake(entries, {
        findOpenFileTabId: (p) => st.findTabByPath(p)?.id ?? null,
        findOpenCorpusTabId: (dirPath) =>
          st.findCorpusTabByRootKey(`tauri:${normalizeDropPathKey(dirPath)}`)?.id ?? null
      });

      if (plan.decision === 'empty') {
        bulkDropPreloadedBytesRef.current.clear();
        if (plan.unsupported.length > 0) {
          showToast(
            `未发现可打开的 TextGrid、音频或样式文件（已忽略 ${plan.unsupported.length} 个不支持的文件）`
          );
        }
        return;
      }

      if (plan.decision === 'switch-existing') {
        bulkDropPreloadedBytesRef.current.clear();
        const first = plan.alreadyOpen[0];
        if (first) {
          handleSwitchTab(first.tabId);
        }
        const suffix =
          plan.unsupported.length > 0
            ? `（已忽略 ${plan.unsupported.length} 个不支持的文件）`
            : '';
        showToast(`所拖入的文件均已在标签栏打开${suffix}`);
        return;
      }

      if (plan.decision === 'confirm') {
        setBulkDropPlan(plan);
        return;
      }

      // 直接放行模式
      try {
        const silentPerFile =
          plan.directories.length + plan.openUnits.length + plan.standaloneStyleFiles.length > 1 ||
          plan.unsupported.length > 0;
        const dirCount = await openDroppedDirectories(plan.directories, { silent: silentPerFile });
        const fileCount = await openDroppedUnits(plan.openUnits, {
          silent: silentPerFile,
          standaloneStyleFiles: plan.standaloneStyleFiles
        });
        if (silentPerFile) {
          const openedTotal = dirCount + fileCount;
          const parts: string[] = [];
          if (openedTotal > 0) parts.push(`已打开 ${openedTotal} 项`);
          if (plan.standaloneStyleFiles.length > 0) {
            parts.push(`应用 ${plan.standaloneStyleFiles.length} 个样式文件`);
          }
          if (plan.alreadyOpen.length > 0) parts.push(`跳过 ${plan.alreadyOpen.length} 个已打开项`);
          if (plan.unsupported.length > 0) parts.push(`忽略 ${plan.unsupported.length} 个不支持的文件`);
          if (parts.length > 0) {
            showToast(parts.join('，'));
          }
        }
      } finally {
        bulkDropPreloadedBytesRef.current.clear();
      }
    },
    [handleSwitchTab, openDroppedDirectories, openDroppedUnits, showToast]
  );

  const handleBulkDropCancel = useCallback(() => {
    if (bulkDropBusyRef.current) return;
    setBulkDropPlan(null);
    bulkDropPreloadedBytesRef.current.clear();
  }, []);

  const handleBulkDropOpenAsCorpus = useCallback(async () => {
    const plan = bulkDropPlanRef.current;
    const rec = plan?.corpusRecommendation;
    if (!plan || !rec || bulkDropBusyRef.current) return;

    setBulkDropBusy(true);
    try {
      let adapter: CorpusWorkspaceAdapter | null = null;
      if (rec.mode === 'tauri-dir') {
        const bridge = getPlatformBridge();
        try {
          adapter = await openTauriCorpusAdapter(bridge, rec.dirPath);
          if (adapter) {
            await openCorpusWithAdapter(adapter, {
              preferredItemId: rec.preferredItemStem ?? null,
              rethrowOnError: true
            });
          }
        } catch {
          const confirmedDir = await bridge.openNativeDirectoryDialog({
            title: `选择词表文件夹（${rec.folderName}）`,
            defaultPath: rec.dirPath
          });
          if (!confirmedDir) return;
          adapter = await openTauriCorpusAdapter(bridge, confirmedDir);
          if (adapter) {
            await openCorpusWithAdapter(adapter, {
              preferredItemId: rec.preferredItemStem ?? null
            });
          }
        }
      } else {
        adapter = createWebFallbackCorpusAdapter(rec.files, rec.folderName);
        if (adapter) {
          await openCorpusWithAdapter(adapter);
        }
      }
      setBulkDropPlan(null);
      bulkDropPreloadedBytesRef.current.clear();
    } catch (err) {
      showToast(`以词表文件夹打开失败：${String(err)}`, true);
    } finally {
      setBulkDropBusy(false);
    }
  }, [openCorpusWithAdapter, showToast]);

  const handleBulkDropOpenSelected = useCallback(
    async (selection: BulkDropSelectionPayload) => {
      const plan = bulkDropPlanRef.current;
      if (!plan || bulkDropBusyRef.current) return;

      const dirSet = new Set(selection.dirIds);
      const unitSet = new Set(selection.unitIds);
      let budget = BULK_DROP_MAX_INDIVIDUAL_TABS;
      const chosenDirs: DropDirectoryCandidate[] = [];
      for (const d of plan.directories) {
        if (!dirSet.has(d.id) || d.alreadyOpenTabId) continue;
        if (budget <= 0) break;
        chosenDirs.push(d);
        budget -= 1;
      }
      const chosenUnits: DropOpenUnit[] = [];
      for (const u of plan.openUnits) {
        if (!unitSet.has(u.id) || u.alreadyOpenTabId) continue;
        if (budget <= 0) break;
        chosenUnits.push(u);
        budget -= 1;
      }

      if (
        chosenDirs.length === 0 &&
        chosenUnits.length === 0 &&
        plan.standaloneStyleFiles.length === 0
      ) {
        setBulkDropPlan(null);
        bulkDropPreloadedBytesRef.current.clear();
        return;
      }

      setBulkDropBusy(true);
      try {
        const dirCount = await openDroppedDirectories(chosenDirs, { silent: true });
        const unitCount = await openDroppedUnits(chosenUnits, {
          silent: true,
          standaloneStyleFiles: plan.standaloneStyleFiles
        });
        const total = dirCount + unitCount;
        const parts: string[] = [];
        if (total > 0) parts.push(`已打开 ${total} 个标签页`);
        if (plan.standaloneStyleFiles.length > 0) {
          parts.push(`应用 ${plan.standaloneStyleFiles.length} 个样式文件`);
        }
        if (parts.length > 0) {
          showToast(parts.join('，'));
        }
        setBulkDropPlan(null);
        bulkDropPreloadedBytesRef.current.clear();
      } finally {
        setBulkDropBusy(false);
      }
    },
    [openDroppedDirectories, openDroppedUnits, showToast]
  );

  const openFiles = useCallback(
    async (files: FileList | File[]) => {
      const entries = await sniffUnknownDropEntries(entriesFromFiles(files));
      await processDropEntries(entries);
    },
    [processDropEntries]
  );

  const handleOpenTextGridPicker = useCallback(async () => {
    if (isDesktop) {
      try {
        const opened = await getPlatformBridge().openNativeFileDialog(
          [
            {
              name: 'Praat 标注、音频与样式文件',
              extensions: [
                'TextGrid',
                'textgrid',
                'Collection',
                'collection',
                'IntervalTier',
                'TextTier',
                'txt',
                'wav',
                'mp3',
                'ogg',
                'flac',
                'm4a',
                'svg',
                'json'
              ]
            },
            { name: '所有文件', extensions: ['*'] }
          ],
          { title: '打开标注或音频文件', multiple: true }
        );
        if (opened && opened.length > 0) {
          if (opened.length === 1) {
            await openFilePayloads(opened);
            return;
          }
          bulkDropPreloadedBytesRef.current.clear();
          const entries: DropInputEntry[] = opened.map((item, idx) => {
            const normKey = normalizeDropPathKey(item.path);
            bulkDropPreloadedBytesRef.current.set(normKey, item.bytes);
            const sepIdx = Math.max(item.path.lastIndexOf('\\'), item.path.lastIndexOf('/'));
            const parentDir = sepIdx > 0 ? item.path.slice(0, sepIdx) : '';
            return {
              id: `picker_${idx}_${normKey}`,
              name: item.name,
              isDir: false,
              size: item.bytes.byteLength,
              path: item.path,
              parentDir,
              prefixBytes: item.bytes.subarray(0, PRAAT_SNIFF_PREFIX_BYTES)
            };
          });
          await processDropEntries(entries);
        }
      } catch (err) {
        showToast(`打开文件失败：${String(err)}`, true);
      }
      return;
    }
    tgInputRef.current?.click();
  }, [isDesktop, openFilePayloads, processDropEntries, showToast]);

  const handleOpenAudioPicker = useCallback(async () => {
    if (isDesktop) {
      try {
        const opened = await getPlatformBridge().openNativeFileDialog(
          [
            { name: '音频文件', extensions: ['wav', 'mp3', 'ogg', 'flac', 'm4a', 'aac', 'webm'] },
            { name: '所有文件', extensions: ['*'] }
          ],
          { title: '打开录音文件', multiple: false }
        );
        if (opened && opened.length > 0) {
          await openFilePayloads(opened);
        }
      } catch (err) {
        showToast(`打开录音失败：${String(err)}`, true);
      }
      return;
    }
    audioInputRef.current?.click();
  }, [isDesktop, openFilePayloads, showToast]);

  // Initialize bridge (WASM or Tauri), prefetch trigraphs, and load launch file arg or restore last desktop session
  useEffect(() => {
    let active = true;
    const bridge = getPlatformBridge();
    void bridge.init().then(async () => {
      if (!active) return;

      if (isDesktop) {
        let launchPath: string | null = null;
        try {
          launchPath = await bridge.getLaunchFileArg();
        } catch {
          launchPath = null;
        }

        let restoredCount = 0;

        if (active && useEditorStore.getState().restoreSessionOnStartup) {
          const savedSession = loadPersistedSession();
          if (savedSession && savedSession.tabs.length > 0) {
            const initialSt = useEditorStore.getState();
            const initialTab = initialSt.tabs.length === 1 ? initialSt.tabs[0] : null;
            const initialBlankId =
              initialTab &&
              initialTab.kind !== 'corpus' &&
              initialTab.isBlankPlaceholder &&
              !initialTab.isDirty &&
              !initialTab.audioName
                ? initialTab.id
                : null;

            const restoredTabIds: Array<string | null> = new Array(savedSession.tabs.length).fill(null);

            const restoreSingleEntry = async (
              entryIdx: number,
              replaceBlank: boolean
            ): Promise<string | null> => {
              const entry = savedSession.tabs[entryIdx];
              if (!entry || !active) return null;
              if (entry.kind === 'single') {
                try {
                  const opened = await bridge.readNativeFile(entry.filePath);
                  if (!opened || !active) return null;
                  const ids = await openFilePayloads([opened], {
                    replaceActiveTab: replaceBlank,
                    silent: true,
                    nonInteractive: true
                  });
                  if (ids.length > 0) {
                    restoredTabIds[entryIdx] = ids[0];
                    restoredCount++;
                    return ids[0];
                  }
                } catch {
                  // ignore individual missing/corrupt files
                }
                return null;
              }
              try {
                const adapter = await openTauriCorpusAdapter(bridge, entry.dirPath);
                if (!adapter || !active) return null;
                const tabId = await openCorpusWithAdapter(adapter, {
                  preferredItemId: entry.activeItemId ?? null,
                  silent: true
                });
                if (tabId) {
                  restoredTabIds[entryIdx] = tabId;
                  restoredCount++;
                  return tabId;
                }
              } catch {
                // ignore individual missing corpus
              }
              return null;
            };

            // Prioritize restoring the active tab first so cold-start reaches first paint quickly,
            // then restore remaining tabs in the background without stealing focus.
            const primaryIdx =
              savedSession.activeIndex >= 0 && savedSession.activeIndex < savedSession.tabs.length
                ? savedSession.activeIndex
                : 0;
            const primaryTabId = await restoreSingleEntry(primaryIdx, Boolean(initialBlankId));
            if (!active) return;

            if (primaryTabId && initialBlankId) {
              const stillBlank = useEditorStore
                .getState()
                .tabs.find(
                  (t) =>
                    t.id === initialBlankId &&
                    t.kind !== 'corpus' &&
                    t.isBlankPlaceholder &&
                    !t.isDirty &&
                    !t.audioName
                );
              if (stillBlank && useEditorStore.getState().tabs.length > 1) {
                closeTabAndCleanup(initialBlankId);
              }
            }
            if (primaryTabId && useEditorStore.getState().tabs.some((t) => t.id === primaryTabId)) {
              handleSwitchTab(primaryTabId);
            }

            const remainingIndices: number[] = [];
            for (let i = 0; i < savedSession.tabs.length; i++) {
              if (i !== primaryIdx) remainingIndices.push(i);
            }

            if (remainingIndices.length > 0) {
              setTimeout(() => {
                void (async () => {
                  for (const idx of remainingIndices) {
                    if (!active) return;
                    const focusedBefore = useEditorStore.getState().activeTabId;
                    await restoreSingleEntry(idx, false);
                    if (!active) return;
                    // Keep focus on the user's active tab while background tabs hydrate
                    if (
                      focusedBefore &&
                      useEditorStore.getState().activeTabId !== focusedBefore &&
                      useEditorStore.getState().tabs.some((t) => t.id === focusedBefore)
                    ) {
                      handleSwitchTab(focusedBefore);
                    }
                  }
                  if (active && restoredCount > 0) {
                    persistDesktopSessionNow();
                  }
                })();
              }, 40);
            }
          }
        }

        let launchOpened = false;
        if (launchPath && active) {
          try {
            const opened = await bridge.readNativeFile(launchPath);
            if (opened && active) {
              const ids = await openFilePayloads([opened], {
                replaceActiveTab: restoredCount === 0
              });
              if (ids.length > 0) {
                launchOpened = true;
                if (useEditorStore.getState().tabs.some((t) => t.id === ids[0])) {
                  handleSwitchTab(ids[0]);
                }
              }
            }
          } catch {
            // Keep restored session intact even if launch file could not be read
          }
        }

        if (!active) return;
        sessionRestoredRef.current = true;
        if (restoredCount > 0 || launchOpened) {
          persistDesktopSessionNow();
          if (restoredCount > 0 && !launchOpened) {
            showToast(`已恢复上次未关闭的 ${restoredCount} 个标签页`);
          }
          return;
        }
      }

      const curInitSt = useEditorStore.getState();
      if (curInitSt.collectionTgs.length > 0) {
        for (const tgItem of curInitSt.collectionTgs) {
          await prefetchTrigraphCache(tgItem, bridge);
        }
      } else {
        await prefetchTrigraphCache(curInitSt.tg, bridge);
      }
      if (active) useEditorStore.getState().bumpDocVersion();
    });
    return () => {
      active = false;
    };
  }, [
    isDesktop,
    closeTabAndCleanup,
    handleSwitchTab,
    openCorpusWithAdapter,
    openFilePayloads,
    persistDesktopSessionNow,
    showToast
  ]);

  // Trigger IPA WebFont load & coalesce reflow into a single debounced pass (eliminates 3x cold-start layout storms)
  useEffect(() => {
    if (typeof document === 'undefined' || !('fonts' in document)) return;
    const fontSet = document.fonts;
    let active = true;
    let reflowTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleCoalescedReflow = () => {
      if (!active) return;
      if (reflowTimer !== null) clearTimeout(reflowTimer);
      reflowTimer = setTimeout(() => {
        reflowTimer = null;
        if (!active) return;
        resetFontMeasureCache();
        useEditorStore.getState().bumpDocVersion();
      }, 60);
    };
    const isIpaFace = (f: FontFace) => {
      const fam = f.family.replace(/['"]/g, '').trim();
      return fam === 'TGrid IPA Sans' || fam === 'TGrid IPA Serif';
    };
    const onLoadingDone = (ev: Event) => {
      const faces = (ev as FontFaceSetLoadEvent).fontfaces;
      if (!faces || faces.length === 0 || faces.some(isIpaFace)) {
        scheduleCoalescedReflow();
      }
    };
    fontSet.addEventListener?.('loadingdone', onLoadingDone);
    void fontSet.load?.('400 12.5px "TGrid IPA Sans"').catch(() => []);
    void fontSet.ready.then(() => {
      scheduleCoalescedReflow();
    });
    return () => {
      active = false;
      if (reflowTimer !== null) clearTimeout(reflowTimer);
      fontSet.removeEventListener?.('loadingdone', onLoadingDone);
    };
  }, []);

  // Zero-white-flash startup reveal on desktop (with guaranteed safety-net timeout)
  useEffect(() => {
    if (!isDesktop) return;
    let shown = false;
    const revealWindow = async () => {
      if (shown) return;
      shown = true;
      try {
        await getPlatformBridge().revealMainWindow();
      } catch {
        try {
          const { getCurrentWindow } = await import('@tauri-apps/api/window');
          await getCurrentWindow().show();
        } catch {
          // ignore
        }
      }
    };

    const safetyTimer = window.setTimeout(() => {
      void revealWindow();
    }, 320);

    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        window.clearTimeout(safetyTimer);
        void revealWindow();
      });
    });

    return () => {
      window.clearTimeout(safetyTimer);
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [isDesktop]);

  // 启动时探活 IndexedDB 恢复库（处理 file:// 离线降级）、空闲回收超期快照，并检查桌面端未自动打开的异常退出残留项目
  useEffect(() => {
    let active = true;
    void (async () => {
      const probe = await probeRecoveryStorage();
      if (!active || probe.degraded) return;
      await pruneRecoveryStorage();
      if (!active || !isDesktop) return;
      // 延迟检查孤立异常退出词表（避免与启动恢复会话竞态）
      window.setTimeout(() => {
        if (!active) return;
        void (async () => {
          const projects = await listRecoveryProjects();
          if (!active || projects.length === 0) return;
          const openKeys = new Set(
            useEditorStore
              .getState()
              .tabs.filter((t) => t.kind === 'corpus' && t.corpus)
              .map((t) => t.corpus!.rootKey)
          );
          const orphans = projects.filter(
            (p) =>
              p.mode === 'tauri' &&
              Boolean(p.nativeDirPath) &&
              (p.draftCount > 0 || hasRecoveryMetaDelta(p)) &&
              !openKeys.has(p.projectKey)
          );
          if (active && orphans.length > 0) {
            setOrphanRecoveryProjects(orphans);
          }
        })();
      }, 900);
    })();

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushAllPendingRecovery();
      }
    };
    const onPageHide = () => {
      flushAllPendingRecovery();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [flushAllPendingRecovery, isDesktop]);

  // Custom Architectural Unsaved-Changes Close Guard on Desktop (and beforeunload on Web)
  useEffect(() => {
    if (!isDesktop) {
      const onBeforeUnload = (e: BeforeUnloadEvent) => {
        flushAllPendingRecovery();
        const st = useEditorStore.getState();
        const hasSingleDirty = st.tabs.some((t) => t.kind !== 'corpus' && t.isDirty);
        const hasPendingCorpus = st.tabs.some((t) => {
          if (t.kind !== 'corpus' || !t.corpus) return false;
          if (t.isDirty) return true;
          if (corpusDraftManager.isProjectDirty(t.corpus.projectId)) return true;
          if (t.corpus.unsavedItemIds.length > 0 || t.corpus.projectIndexDirty) return true;
          if (!t.corpus.writable) {
            const adapter = getCorpusAdapter(t.corpus.projectId);
            return (adapter?.getPendingExportCount() ?? t.corpus.dirtyCount) > 0;
          }
          return false;
        });
        if (hasSingleDirty || hasPendingCorpus) {
          e.preventDefault();
          e.returnValue = '';
        }
      };
      window.addEventListener('beforeunload', onBeforeUnload);
      return () => window.removeEventListener('beforeunload', onBeforeUnload);
    }

    let unlisten: (() => void) | null = null;
    let active = true;

    const buildWindowDirtyEntries = (): UnsavedWindowTabEntry[] => {
      const curTabs = useEditorStore.getState().tabs;
      const entries: UnsavedWindowTabEntry[] = [];
      for (const tab of curTabs) {
        if (tab.kind === 'corpus' && tab.corpus) {
          const detail = buildUnsavedCorpusDetail(tab.id);
          if (detail) {
            entries.push({
              id: tab.id,
              filename: tab.corpus.projectName,
              corpus: detail
            });
          }
        } else if (tab.isDirty) {
          entries.push({ id: tab.id, filename: tab.filename });
        }
      }
      return entries;
    };

    void (async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const win = getCurrentWindow();
        unlisten = await win.onCloseRequested((event) => {
          flushActiveEdits();
          flushAllPendingRecovery();
          persistDesktopSessionNow();

          const stNow = useEditorStore.getState();
          // 仅在用户主动开启自动保存时才自动落盘；默认手动模式下绝不静默覆写原磁盘文件
          if (stNow.corpusAutoSave) {
            const writableDirtyCorpus = stNow.tabs.filter(
              (t) =>
                t.kind === 'corpus' &&
                t.corpus &&
                t.corpus.writable &&
                Boolean(buildUnsavedCorpusDetail(t.id))
            );
            if (writableDirtyCorpus.length > 0) {
              event.preventDefault();
              void (async () => {
                for (const cTab of writableDirtyCorpus) {
                  await saveAllCorpusEntries(cTab.id, { silent: true });
                }
                const remaining = buildWindowDirtyEntries();
                if (remaining.length === 0) {
                  await destroyDesktopWindow();
                  return;
                }
                setUnsavedDialog({ mode: 'window', dirtyTabs: remaining });
              })();
              return;
            }
          }

          const dirtyEntries = buildWindowDirtyEntries();
          if (dirtyEntries.length === 0) return;
          event.preventDefault();
          setUnsavedDialog({ mode: 'window', dirtyTabs: dirtyEntries });
        });
        if (!active && unlisten) {
          unlisten();
          unlisten = null;
        }
      } catch {
        // ignore
      }
    })();

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [
    isDesktop,
    buildUnsavedCorpusDetail,
    destroyDesktopWindow,
    flushActiveEdits,
    flushAllPendingRecovery,
    persistDesktopSessionNow,
    saveAllCorpusEntries
  ]);

  // Native Tauri drag-and-drop listener (reads real OS paths + companion audio)
  useEffect(() => {
    if (!isDesktop) return;
    let unlisten: (() => void) | null = null;
    let active = true;

    void (async () => {
      try {
        const { getCurrentWebview } = await import('@tauri-apps/api/webview');
        const bridge = getPlatformBridge();
        unlisten = await getCurrentWebview().onDragDropEvent(async (event) => {
          if (!active) return;
          if (event.payload.type === 'enter') {
            setDropActive(true);
          } else if (event.payload.type === 'leave') {
            setDropActive(false);
          } else if (event.payload.type === 'drop') {
            setDropActive(false);
            const paths = event.payload.paths || [];
            if (paths.length === 0) return;
            try {
              if (typeof bridge.inspectDroppedPaths === 'function') {
                const infos = await bridge.inspectDroppedPaths(paths);
                if (infos) {
                  const rawEntries = entriesFromDroppedPaths(infos);
                  const entries = await sniffUnknownDropEntries(rawEntries, async (entry) => {
                    if (!entry.path) return null;
                    if (typeof bridge.readNativeFileIfExists === 'function') {
                      const bytes = await bridge.readNativeFileIfExists(entry.path);
                      return bytes ? bytes.subarray(0, PRAAT_SNIFF_PREFIX_BYTES) : null;
                    }
                    const opened = await bridge.readNativeFile(entry.path);
                    return opened ? opened.bytes.subarray(0, PRAAT_SNIFF_PREFIX_BYTES) : null;
                  });
                  await processDropEntries(entries);
                  return;
                }
              }
            } catch (err) {
              showToast(`检查拖入文件失败：${String(err)}`, true);
              return;
            }
            const payloads: IncomingFilePayload[] = [];
            for (const p of paths) {
              try {
                const opened = await bridge.readNativeFile(p);
                if (opened) payloads.push(opened);
              } catch (err) {
                showToast(`读取拖入文件失败：${String(err)}`, true);
              }
            }
            if (payloads.length > 0) {
              await openFilePayloads(payloads);
            }
          }
        });
        if (!active && unlisten) {
          unlisten();
          unlisten = null;
        }
      } catch {
        // ignore
      }
    })();

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [isDesktop, openFilePayloads, processDropEntries, showToast]);

  const loadSample = useCallback(
    async (id: BuiltinSampleId) => {
      if (id === 'blank') {
        handleNewTab();
        showToast('已新建空白标签页');
        return;
      }

      if (id === 'corpus') {
        const corpusDemo = createCorpusSample();
        const existingTab = useEditorStore.getState().findCorpusTabByRootKey(corpusDemo.rootKey);
        if (existingTab) {
          handleSwitchTab(existingTab.id);
          showToast(`已切换至示例：${corpusDemo.projectName}`);
          return;
        }

        const bridge = getPlatformBridge();
        const files: Array<{ relPath: string; bytes: Uint8Array }> = [];
        const persistedItems: Record<
          string,
          {
            audioRelPath: string;
            tgRelPath: string;
            status: CorpusItemStatus;
            duration: number;
            label: string;
            ipaPreview: string;
            note: string;
            updatedAt: number;
          }
        > = {};

        for (const item of corpusDemo.items) {
          const tgRelPath = `${item.id}.TextGrid`;
          const tgBytes = await bridge.serializeTextGrid(item.tg, 'longText');
          files.push({ relPath: tgRelPath, bytes: tgBytes });
          persistedItems[item.id.toLowerCase()] = {
            audioRelPath: '',
            tgRelPath,
            status: item.status,
            duration: item.duration,
            label: item.label,
            ipaPreview: item.ipaPreview,
            note: item.note,
            updatedAt: 0
          };
        }

        const projectFileJson = {
          schemaVersion: 1,
          projectName: corpusDemo.projectName,
          updatedAt: new Date().toISOString(),
          defaultSaveFormat: 'longText',
          tierTemplate: corpusDemo.tierTemplate,
          activeItemId: corpusDemo.activeItemId.toLowerCase(),
          options: {
            autoPlay: false,
            autoVad: false,
            targetTierIndex: 1
          },
          items: persistedItems
        };
        files.push({
          relPath: CORPUS_PROJECT_FILENAME,
          bytes: new TextEncoder().encode(`${JSON.stringify(projectFileJson, null, 2)}\n`)
        });

        const adapter = createMemoryCorpusAdapter({
          rootKey: corpusDemo.rootKey,
          projectName: corpusDemo.projectName,
          files
        });
        await openCorpusWithAdapter(adapter);
        return;
      }

      const sample = createSample(id);
      const bridge = getPlatformBridge();
      await prefetchTrigraphCache(sample.tg, bridge);

      flushActiveEdits();
      const st = useEditorStore.getState();
      const curActiveTab = st.tabs.find((t) => t.id === st.activeTabId);
      const reuseCurrent = Boolean(
        curActiveTab &&
          curActiveTab.kind !== 'corpus' &&
          !curActiveTab.isDirty &&
          !curActiveTab.currentFilePath
      );

      let targetTabId: string;
      if (reuseCurrent && curActiveTab) {
        await evictTabAudio(curActiveTab.id);
        setDocument(sample.tg, sample.tg.name, [], 0, {
          filePath: null,
          fileFormat: 'longText',
          isBlankPlaceholder: false,
          baselineKind: 'sample'
        });
        targetTabId = curActiveTab.id;
        syncPlayerForTab(targetTabId);
      } else {
        playerRef.current?.stop(false);
        targetTabId = useEditorStore.getState().createNewTab({
          tg: sample.tg,
          filename: sample.tg.name,
          filePath: null,
          fileFormat: 'longText',
          isBlankPlaceholder: false,
          baselineKind: 'sample'
        });
        syncPlayerForTab(targetTabId);
      }

      if (sample.audioUrl) {
        const seq = (audioLoadSeqRef.current.get(targetTabId) ?? 0) + 1;
        audioLoadSeqRef.current.set(targetTabId, seq);
        useEditorStore.getState().setAudioLoadingForTab(targetTabId, true);
        try {
          const resp = await fetch(sample.audioUrl);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const ab = await resp.arrayBuffer();
          if (audioLoadSeqRef.current.get(targetTabId) !== seq) return;
          await loadAudioBytesForTab(targetTabId, new Uint8Array(ab), sample.audioName || 'sample.wav', 0);
          if (audioLoadSeqRef.current.get(targetTabId) !== seq) return;
          showToast(`已载入示例与配套录音：${sample.label}`);
        } catch {
          if (audioLoadSeqRef.current.get(targetTabId) !== seq) return;
          await evictTabAudio(targetTabId);
          showToast('已载入示例标注（离线模式下可手动点击「打开录音」载入音频）');
        } finally {
          if (audioLoadSeqRef.current.get(targetTabId) === seq) {
            useEditorStore.getState().setAudioLoadingForTab(targetTabId, false);
          }
        }
      } else {
        showToast(`已切换示例：${sample.label}`);
      }
    },
    [
      evictTabAudio,
      flushActiveEdits,
      handleNewTab,
      handleSwitchTab,
      loadAudioBytesForTab,
      openCorpusWithAdapter,
      setDocument,
      showToast,
      syncPlayerForTab
    ]
  );

  const handleStartPlayback = useCallback((startT: number, endT: number, loopStartT?: number) => {
    playerRef.current?.start(startT, endT, loopStartT);
  }, []);

  const handleOpenSplitModal = useCallback((tierIndex: number, itemIndex: number) => {
    const st = useEditorStore.getState();
    if (st.mode === 'read') {
      showToast('请先切换至编辑模式');
      return;
    }
    const tier = st.tg.tiers[tierIndex];
    if (!tier || tier.kind !== 'intervalTier') return;
    const iv = tier.intervals[itemIndex];
    if (!iv || iv.xmax <= iv.xmin) return;
    const peerTexts: string[] = [];
    for (let idx = Math.max(0, itemIndex - 20); idx < itemIndex; idx++) {
      const t = tier.intervals[idx]?.text.trim();
      if (t) peerTexts.push(t);
    }
    for (
      let idx = itemIndex + 1;
      idx < Math.min(tier.intervals.length, itemIndex + 21);
      idx++
    ) {
      const t = tier.intervals[idx]?.text.trim();
      if (t) peerTexts.push(t);
    }
    splitModalOwnerRef.current = {
      tabId: st.activeTabId,
      corpusEntryId: st.corpusActiveEntryId,
      collectionActiveIdx: st.collectionActiveIdx
    };
    setSplitModalState({
      tierIndex,
      itemIndex,
      tierName: tier.name || `层 ${tierIndex + 1}`,
      text: iv.text,
      xmin: iv.xmin,
      xmax: iv.xmax,
      peerTexts
    });
  }, [showToast]);

  const handleSplitModalConfirm = useCallback(
    async (payload: SplitEqualConfirmPayload) => {
      const dlg = splitModalState;
      const owner = splitModalOwnerRef.current;
      setSplitModalState(null);
      splitModalOwnerRef.current = null;
      if (!dlg) return;

      const startTabId = owner?.tabId ?? useEditorStore.getState().activeTabId;
      const startCorpusEntryId = owner
        ? owner.corpusEntryId
        : useEditorStore.getState().corpusActiveEntryId;
      const startCollectionIdx =
        owner?.collectionActiveIdx ?? useEditorStore.getState().collectionActiveIdx;

      const isSplitTargetStillValid = (
        state: ReturnType<typeof useEditorStore.getState>
      ): boolean => {
        if (state.mode !== 'edit') return false;
        if (
          state.activeTabId !== startTabId ||
          state.corpusActiveEntryId !== startCorpusEntryId ||
          state.collectionActiveIdx !== startCollectionIdx
        ) {
          return false;
        }
        const curTier = state.tg.tiers[dlg.tierIndex];
        if (!curTier || curTier.kind !== 'intervalTier') return false;
        const curIv = curTier.intervals[dlg.itemIndex];
        if (
          !curIv ||
          curIv.xmin !== dlg.xmin ||
          curIv.xmax !== dlg.xmax ||
          curIv.text !== dlg.text
        ) {
          return false;
        }
        return true;
      };

      const st0 = useEditorStore.getState();
      if (!isSplitTargetStillValid(st0)) return;

      if (payload.mode === 'count') {
        st0.splitIntervalEqualN(dlg.tierIndex, dlg.itemIndex, payload.count);
        return;
      }

      const seq = ++splitModalRunSeqRef.current;

      let texts: string[];
      let granularity: SmartSplitGranularity;
      let durationWeights: number[];
      let acousticClasses: AcousticSegmentClass[];
      let useAcoustic: boolean;
      let strategyLabel: string;
      let metaTitle: string;

      if (payload.mode === 'smart') {
        texts = payload.candidate.texts;
        granularity = payload.candidate.granularity;
        durationWeights = payload.candidate.durationWeights;
        acousticClasses = payload.candidate.acousticClasses;
        useAcoustic = payload.useAcoustic;
        strategyLabel = payload.candidate.strategyLabel;
        metaTitle = `智能拆分（${strategyLabel}）`;
      } else if (payload.mode === 'chars') {
        texts = payload.texts;
        granularity = 'syllable';
        durationWeights = texts.map(() => 1);
        acousticClasses = texts.map(() => 'syllable');
        useAcoustic = Boolean(payload.useAcoustic);
        strategyLabel = '按字数';
        metaTitle = '按字数等分区间';
      } else {
        texts = payload.texts;
        granularity = 'delimiter';
        durationWeights = texts.map(() => 1);
        acousticClasses = texts.map(() => 'syllable');
        useAcoustic = Boolean(payload.useAcoustic);
        strategyLabel = `按${payload.delimiterLabel}分词`;
        metaTitle = '按分词等分区间';
      }

      let cuts: number[] | null = null;
      let usedAcoustic = false;

      if (useAcoustic && audioBuffer && texts.length >= 2 && dlg.xmax > dlg.xmin) {
        try {
          const res = await alignSplitBoundariesAcoustically({
            audioBuffer,
            xmin: dlg.xmin,
            xmax: dlg.xmax,
            granularity,
            durationWeights,
            acousticClasses
          });
          if (res && res.usedAcoustic && res.cuts.length === texts.length - 1) {
            cuts = res.cuts;
            usedAcoustic = true;
          }
        } catch {
          cuts = null;
          usedAcoustic = false;
        }

      }

      if (seq !== splitModalRunSeqRef.current) return;
      const latest = useEditorStore.getState();
      if (!isSplitTargetStillValid(latest)) return;

      const modeWord = usedAcoustic ? '声学拆分为' : '拆分为';
      latest.splitIntervalWithCuts(dlg.tierIndex, dlg.itemIndex, texts, cuts, {
        title: usedAcoustic && payload.mode !== 'smart' ? `${metaTitle}（声学）` : metaTitle,
        detailPrefix: `${strategyLabel}${modeWord}`,
        toastLabel: `已${strategyLabel}${modeWord}`
      });
    },
    [audioBuffer, splitModalState]
  );

  const handleTogglePlay = useCallback(() => {
    const player = playerRef.current!;
    const st = useEditorStore.getState();
    if (player.isPlaying()) {
      player.stop(false);
      return;
    }
    const span = resolvePlaybackSpan({
      tgXmin: st.tg.xmin,
      tgXmax: st.tg.xmax,
      audioOffset: st.audioOffset,
      audioDuration: st.audioDuration,
      playRange: st.playRange,
      viewDomain: st.viewDomain,
      currentTime: st.currentTime
    });
    if (span) {
      player.start(span.startT, span.endT, span.loopStartT);
    }
  }, []);

  const handleStopPlayback = useCallback(() => {
    const st = useEditorStore.getState();
    st.setPlayRange(null);
    const fullBounds = resolveFullPlaybackBounds(
      st.tg.xmin,
      st.tg.xmax,
      st.audioOffset,
      st.audioDuration
    );
    playerRef.current?.stop(true, fullBounds.min);
  }, []);

  const handlePausePlayback = useCallback(() => {
    playerRef.current?.stop(false);
  }, []);

  // ============================================================================
  // Interactive Voice Activity Detection (VAD) Session & Real-Time Preview
  // ============================================================================
  const vadTg = useEditorStore((s) => s.tg);
  const vadMode = useEditorStore((s) => s.mode);
  const vadSelection = useEditorStore((s) => s.selection);
  const vadPlayRange = useEditorStore((s) => s.playRange);
  const vadAnalysis = useEditorStore((s) => s.analysis);
  const vadAudioOffset = useEditorStore((s) => s.audioOffset);
  const vadAudioDuration = useEditorStore((s) => s.audioDuration);
  const vadAudioName = useEditorStore((s) => s.audioName);
  const vadCorpusEntryId = useEditorStore((s) => s.corpusActiveEntryId);
  const activeVadId = useModelProfileStore((s) => s.activeVadId);

  const [vadOpen, setVadOpen] = useState(false);
  const [vadScopeMode, setVadScopeMode] = useState<VadScopeMode>('all');
  const [vadPinnedRange, setVadPinnedRange] = useState<{ start: number; end: number } | null>(null);
  const [vadPinnedInterval, setVadPinnedInterval] = useState<{
    tierIndex: number;
    itemIndex: number;
  } | null>(null);
  const [vadParams, setVadParams] = useState<VadPostprocessParams>(() =>
    createDefaultVadParams('standard', useEditorStore.getState().acousticEngineMode)
  );
  const [vadWriteTarget, setVadWriteTarget] = useState<VadWriteTarget>(() =>
    getDefaultVadTarget(useEditorStore.getState().tg, useEditorStore.getState().selection, 'all')
  );
  const [vadLabelConfig, setVadLabelConfig] = useState<VadLabelConfig>(() => ({
    ...DEFAULT_VAD_LABEL_CONFIG
  }));
  const [vadSnapZeroCrossing, setVadSnapZeroCrossing] = useState(true);
  const [vadShowProbCurve, setVadShowProbCurve] = useState(true);
  const [vadExcludedKeys, setVadExcludedKeys] = useState<Set<string>>(() => new Set());
  const [vadActiveSegIdx, setVadActiveSegIdx] = useState<number | null>(null);
  const [vadHoveredSegIdx, setVadHoveredSegIdx] = useState<number | null>(null);
  const [vadExtracting, setVadExtracting] = useState(false);
  const [vadExtractIncomplete, setVadExtractIncomplete] = useState(false);
  const [vadExtractRetrySeq, setVadExtractRetrySeq] = useState(0);
  const [vadExtractProgress, setVadExtractProgress] = useState<VadExtractProgress | null>(null);
  const [vadExtractError, setVadExtractError] = useState<string | null>(null);
  const [vadApplying, setVadApplying] = useState(false);
  const [vadNeuralTrack, setVadNeuralTrack] = useState<VadPosteriorTrack | null>(null);
  const [vadRuleTrack, setVadRuleTrack] = useState<RuleFeatureTrack | null>(null);

  const vadAbortRef = useRef<AbortController | null>(null);
  const vadApplyAbortRef = useRef<AbortController | null>(null);
  const vadOpenRef = useRef(false);
  vadOpenRef.current = vadOpen;
  const vadActiveSegRef = useRef<number | null>(null);
  vadActiveSegRef.current = vadActiveSegIdx;

  const vadWriteLockedReason = useMemo<string | null>(() => {
    if (activeCorpus && activeCorpus.activeItemId) {
      const curItem = activeCorpus.itemMap[activeCorpus.activeItemId];
      if (curItem?.parseError) {
        return `原标注文件「${curItem.tgRelPath}」解析损坏，已开启只读保护，禁止写入`;
      }
    }
    return null;
  }, [activeCorpus]);

  const vadSegKey = (start: number, end: number) =>
    `${Math.round(start * 200)}:${Math.round(end * 200)}`;

  const closeVadPanel = useCallback(() => {
    vadAbortRef.current?.abort();
    vadAbortRef.current = null;
    vadApplyAbortRef.current?.abort();
    vadApplyAbortRef.current = null;
    setVadOpen(false);
    setVadExtracting(false);
    setVadExtractIncomplete(false);
    setVadExtractProgress(null);
    setVadExtractError(null);
    setVadActiveSegIdx(null);
    setVadHoveredSegIdx(null);
  }, []);

  const openVadPanel = useCallback(
    (opts?: VadOpenOptions) => {
      if (opts?.toggle && vadOpenRef.current) {
        closeVadPanel();
        return;
      }
      const st = useEditorStore.getState();
      const targetRange =
        opts?.range ??
        (st.playRange && st.playRange.end - st.playRange.start >= 0.01 ? st.playRange : null);
      const explicitIv =
        opts?.tierIndex !== undefined && opts?.itemIndex !== undefined
          ? { tierIndex: opts.tierIndex, itemIndex: opts.itemIndex }
          : st.selection?.kind === 'interval'
            ? { tierIndex: st.selection.tierIndex, itemIndex: st.selection.itemIndex }
            : null;
      const ivObj =
        explicitIv && st.tg.tiers[explicitIv.tierIndex]?.kind === 'intervalTier'
          ? st.tg.tiers[explicitIv.tierIndex].intervals[explicitIv.itemIndex]
          : undefined;
      const validIv = ivObj && ivObj.xmax > ivObj.xmin + 1e-6 ? explicitIv : null;

      let nextScope: VadScopeMode = opts?.scopeMode ?? 'all';
      if (!opts?.scopeMode) {
        if (targetRange) {
          nextScope = 'range';
        } else if (
          validIv &&
          ivObj &&
          !(
            st.tg.tiers.length === 1 &&
            st.tg.tiers[0].intervals.length === 1 &&
            ivObj.text.trim() === ''
          ) &&
          (ivObj.text.trim() === '' || ivObj.xmax - ivObj.xmin >= 0.4)
        ) {
          nextScope = 'interval';
        } else {
          nextScope = 'all';
        }
      }

      if (nextScope === 'range' && !targetRange) nextScope = 'all';
      if (nextScope === 'interval' && !validIv) nextScope = 'all';

      const effectiveSel: EditorSelection = validIv
        ? { kind: 'interval', tierIndex: validIv.tierIndex, itemIndex: validIv.itemIndex }
        : st.selection;

      const defaultTarget = getDefaultVadTarget(st.tg, effectiveSel, nextScope);
      const nextTarget: VadWriteTarget = {
        ...defaultTarget,
        ...(opts?.writeMode ? { mode: opts.writeMode } : {}),
        ...(validIv && (opts?.writeMode === 'split-interval' || defaultTarget.mode === 'split-interval')
          ? { targetTierIndex: validIv.tierIndex, intervalIndex: validIv.itemIndex }
          : {})
      };

      setVadScopeMode(nextScope);
      setVadPinnedRange(targetRange ? { start: targetRange.start, end: targetRange.end } : null);
      setVadPinnedInterval(validIv);
      setVadWriteTarget(nextTarget);
      if (!vadOpenRef.current) {
        setVadParams((prev) => ({ ...prev, engineMode: st.acousticEngineMode }));
      }
      setVadExcludedKeys(new Set());
      setVadActiveSegIdx(null);
      setVadHoveredSegIdx(null);
      setVadExtractError(null);
      setVadExtractIncomplete(false);
      setVadOpen(true);
    },
    [closeVadPanel]
  );

  // Cancel in-flight VAD extraction / apply and reset preview cleanly on tab, corpus entry, or collection item switch
  useEffect(() => {
    vadAbortRef.current?.abort();
    vadAbortRef.current = null;
    vadApplyAbortRef.current?.abort();
    vadApplyAbortRef.current = null;
    setSplitModalState(null);
    splitModalOwnerRef.current = null;
    setVadOpen(false);
    setVadExtracting(false);
    setVadExtractIncomplete(false);
    setVadExtractProgress(null);
    setVadExtractError(null);
    setVadNeuralTrack(null);
    setVadRuleTrack(null);
    setVadExcludedKeys(new Set());
    setVadActiveSegIdx(null);
    setVadHoveredSegIdx(null);
  }, [activeTabId, vadCorpusEntryId, collectionActiveIdx]);

  useEffect(() => {
    return () => {
      vadAbortRef.current?.abort();
      vadApplyAbortRef.current?.abort();
    };
  }, []);

  const vadHasAudio = Boolean(vadAudioName && (audioBuffer || vadAnalysis?.sessionId));
  const vadEffectiveAudioDur = useMemo(() => {
    if (audioBuffer && Number.isFinite(audioBuffer.duration) && audioBuffer.duration > 0) {
      return audioBuffer.duration;
    }
    if (vadAnalysis && Number.isFinite(vadAnalysis.duration) && vadAnalysis.duration > 0) {
      return vadAnalysis.duration;
    }
    return vadAudioDuration > 0 ? vadAudioDuration : 0;
  }, [audioBuffer, vadAnalysis, vadAudioDuration]);

  const vadResolvedRange = useMemo(() => {
    if (vadPlayRange && vadPlayRange.end - vadPlayRange.start >= 0.01) return vadPlayRange;
    return vadPinnedRange;
  }, [vadPlayRange, vadPinnedRange]);

  const vadResolvedInterval = useMemo(() => {
    const ref =
      vadPinnedInterval ??
      (vadSelection?.kind === 'interval'
        ? { tierIndex: vadSelection.tierIndex, itemIndex: vadSelection.itemIndex }
        : null);
    if (!ref) return null;
    const tier = vadTg.tiers[ref.tierIndex];
    if (!tier || tier.kind !== 'intervalTier') return null;
    const iv = tier.intervals[ref.itemIndex];
    if (!iv || iv.xmax <= iv.xmin + 1e-6) return null;
    return { tierIndex: ref.tierIndex, itemIndex: ref.itemIndex, xmin: iv.xmin, xmax: iv.xmax };
  }, [vadPinnedInterval, vadSelection, vadTg]);

  const vadScopeSpan = useMemo(() => {
    const docMin = vadTg.xmin;
    const docMax = vadTg.xmax;
    const audioMin = vadHasAudio ? vadAudioOffset : docMin;
    const audioMax =
      vadHasAudio && vadEffectiveAudioDur > 0 ? vadAudioOffset + vadEffectiveAudioDur : docMax;
    const clampMin = Math.max(docMin, audioMin);
    const clampMax = Math.min(docMax, audioMax);
    const fullStart = clampMax > clampMin ? clampMin : docMin;
    const fullEnd = clampMax > clampMin ? clampMax : docMax;

    if (vadScopeMode === 'range' && vadResolvedRange) {
      const s = Math.max(fullStart, Math.min(fullEnd, vadResolvedRange.start));
      const e = Math.max(s, Math.min(fullEnd, vadResolvedRange.end));
      if (e > s + 1e-4) return { start: s, end: e };
    }
    if (vadScopeMode === 'interval' && vadResolvedInterval) {
      const s = Math.max(fullStart, Math.min(fullEnd, vadResolvedInterval.xmin));
      const e = Math.max(s, Math.min(fullEnd, vadResolvedInterval.xmax));
      if (e > s + 1e-4) return { start: s, end: e };
    }
    return { start: fullStart, end: fullEnd };
  }, [
    vadTg.xmin,
    vadTg.xmax,
    vadHasAudio,
    vadAudioOffset,
    vadEffectiveAudioDur,
    vadScopeMode,
    vadResolvedRange,
    vadResolvedInterval
  ]);

  // Keep writeTarget aligned when user switches scopeMode in the panel
  const handleVadScopeModeChange = useCallback(
    (nextMode: VadScopeMode) => {
      setVadScopeMode(nextMode);
      setVadExcludedKeys(new Set());
      setVadActiveSegIdx(null);
      if (nextMode === 'interval' && vadResolvedInterval) {
        setVadWriteTarget((prev) => ({
          ...prev,
          mode: 'split-interval',
          targetTierIndex: vadResolvedInterval.tierIndex,
          intervalIndex: vadResolvedInterval.itemIndex
        }));
      } else if (vadWriteTarget.mode === 'split-interval' && nextMode !== 'interval') {
        const fallback = getDefaultVadTarget(vadTg, null, nextMode);
        setVadWriteTarget(fallback);
      }
    },
    [vadResolvedInterval, vadWriteTarget.mode, vadTg]
  );

  // Incremental 30s chunked acoustic extraction whenever VAD panel is open + audio/engine/scope changes
  useEffect(() => {
    if (!vadOpen || !vadHasAudio || vadEffectiveAudioDur <= 0) {
      vadAbortRef.current?.abort();
      vadAbortRef.current = null;
      setVadExtracting(false);
      setVadExtractIncomplete(false);
      setVadExtractProgress(null);
      return;
    }

    const sessionId = vadAnalysis?.sessionId ?? null;
    const cached = getCachedVadTracks(sessionId, audioBuffer);
    setVadNeuralTrack(cached.neuralTrack);
    setVadRuleTrack(cached.ruleTrack);

    const rangeAudioStart = Math.max(0, vadScopeSpan.start - vadAudioOffset);
    const rangeAudioEnd = Math.min(vadEffectiveAudioDur, vadScopeSpan.end - vadAudioOffset);
    if (rangeAudioEnd <= rangeAudioStart + 1e-4) {
      setVadExtracting(false);
      setVadExtractIncomplete(false);
      return;
    }

    const controller = new AbortController();
    vadAbortRef.current?.abort();
    vadAbortRef.current = controller;

    setVadExtracting(true);
    setVadExtractIncomplete(false);
    setVadExtractError(null);
    setVadExtractProgress({
      doneChunks: 0,
      totalChunks: Math.max(1, Math.ceil((rangeAudioEnd - rangeAudioStart) / 30)),
      ratio: 0,
      coveredSec: 0,
      totalSec: rangeAudioEnd - rangeAudioStart
    });

    void (async () => {
      try {
        const res = await extractVadTrack({
          sessionId,
          audioBuffer,
          audioDuration: vadEffectiveAudioDur,
          engineMode: vadParams.engineMode,
          rangeAudioStart,
          rangeAudioEnd,
          signal: controller.signal,
          onProgress: (prog) => {
            if (!controller.signal.aborted) {
              setVadExtractProgress(prog);
            }
          },
          onPartialTrack: (partial) => {
            if (!controller.signal.aborted) {
              setVadNeuralTrack({ ...partial });
            }
          }
        });
        if (controller.signal.aborted) return;
        setVadNeuralTrack(res.neuralTrack ? { ...res.neuralTrack } : null);
        setVadRuleTrack(res.ruleTrack);
        setVadExtracting(false);
        setVadExtractIncomplete(false);
      } catch (err) {
        if (controller.signal.aborted || (err as Error)?.name === 'AbortError') return;
        setVadExtracting(false);
        setVadExtractError(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      controller.abort();
    };
  }, [
    vadOpen,
    vadHasAudio,
    vadEffectiveAudioDur,
    vadAnalysis?.sessionId,
    audioBuffer,
    vadParams.engineMode,
    vadScopeSpan.start,
    vadScopeSpan.end,
    vadAudioOffset,
    activeVadId,
    vadExtractRetrySeq
  ]);

  // Fast <2ms 60fps pure postprocessing on cached 10ms frames
  const vadRawSegments = useMemo(() => {
    if (!vadOpen || !vadHasAudio || vadEffectiveAudioDur <= 0) return [];
    return postprocessVadTracks({
      neuralTrack: vadNeuralTrack,
      ruleTrack: vadRuleTrack,
      params: vadParams,
      ctx: {
        audioDuration: vadEffectiveAudioDur,
        audioOffset: vadAudioOffset,
        scopeStart: vadScopeSpan.start,
        scopeEnd: vadScopeSpan.end
      }
    });
  }, [
    vadOpen,
    vadHasAudio,
    vadEffectiveAudioDur,
    vadNeuralTrack,
    vadRuleTrack,
    vadParams,
    vadAudioOffset,
    vadScopeSpan.start,
    vadScopeSpan.end
  ]);

  const vadPreviewSegments = useMemo<VadPreviewSegmentItem[]>(
    () =>
      vadRawSegments.map((seg, index) => ({
        index,
        start: seg.start,
        end: seg.end,
        excluded: vadExcludedKeys.has(vadSegKey(seg.start, seg.end))
      })),
    [vadRawSegments, vadExcludedKeys]
  );

  const vadStats = useMemo(() => {
    let keptCount = 0;
    let excludedCount = 0;
    let speechDurSec = 0;
    for (const seg of vadPreviewSegments) {
      if (seg.excluded) {
        excludedCount++;
      } else {
        keptCount++;
        speechDurSec += Math.max(0, seg.end - seg.start);
      }
    }
    const totalSpan = Math.max(1e-6, vadScopeSpan.end - vadScopeSpan.start);
    const ratioPct = Math.min(100, Math.round((speechDurSec / totalSpan) * 100));
    return { keptCount, excludedCount, speechDurSec, ratioPct };
  }, [vadPreviewSegments, vadScopeSpan.start, vadScopeSpan.end]);

  const vadOverwriteWarning = useMemo(
    () =>
      countOverwrittenTextIntervals(
        vadTg,
        vadWriteTarget,
        vadScopeSpan.start,
        vadScopeSpan.end
      ),
    [vadTg, vadWriteTarget, vadScopeSpan.start, vadScopeSpan.end]
  );

  const vadOverlayState = useMemo<VadOverlayState | null>(() => {
    if (!vadOpen || !vadHasAudio) return null;
    const isPartial =
      vadScopeMode !== 'all' ||
      vadScopeSpan.start > vadTg.xmin + 1e-4 ||
      vadScopeSpan.end < vadTg.xmax - 1e-4;
    const probCurve =
      vadParams.engineMode === 'neural'
        ? (vadNeuralTrack?.pVad ?? null)
        : (vadRuleTrack?.pNorm ?? null);
    const probOriginSec =
      vadParams.engineMode === 'neural'
        ? (vadNeuralTrack?.originSec ?? 0)
        : (vadRuleTrack?.originSec ?? 0);
    const probHopMs =
      vadParams.engineMode === 'neural'
        ? (vadNeuralTrack?.hopMs ?? 10)
        : (vadRuleTrack?.hopMs ?? 10);

    return {
      active: true,
      segments: vadPreviewSegments,
      activeSegmentIndex: vadActiveSegIdx,
      hoveredSegmentIndex: vadHoveredSegIdx,
      scope: { start: vadScopeSpan.start, end: vadScopeSpan.end, isPartial },
      targetTierIndex:
        vadWriteTarget.mode === 'new-tier' ? null : vadWriteTarget.targetTierIndex,
      showProbabilityCurve: vadShowProbCurve,
      probCurve,
      probHopMs,
      probOriginSec,
      audioOffset: vadAudioOffset,
      highProbTh: vadParams.highProbTh,
      lowProbTh: vadParams.lowProbTh
    };
  }, [
    vadOpen,
    vadHasAudio,
    vadScopeMode,
    vadScopeSpan.start,
    vadScopeSpan.end,
    vadTg.xmin,
    vadTg.xmax,
    vadParams.engineMode,
    vadParams.highProbTh,
    vadParams.lowProbTh,
    vadNeuralTrack,
    vadRuleTrack,
    vadPreviewSegments,
    vadActiveSegIdx,
    vadHoveredSegIdx,
    vadWriteTarget.mode,
    vadWriteTarget.targetTierIndex,
    vadShowProbCurve,
    vadAudioOffset
  ]);

  const vadStageBanner = useMemo<VadStageBannerInfo | null>(() => {
    if (!vadOpen || !vadHasAudio) return null;
    return {
      keptCount: vadStats.keptCount,
      excludedCount: vadStats.excludedCount,
      speechDurSec: vadStats.speechDurSec,
      ratioPct: vadStats.ratioPct,
      extracting: vadExtracting,
      extractIncomplete: vadExtractIncomplete,
      writeLockedReason: vadWriteLockedReason,
      isReadOnly: vadMode === 'read'
    };
  }, [
    vadOpen,
    vadHasAudio,
    vadStats,
    vadExtracting,
    vadExtractIncomplete,
    vadWriteLockedReason,
    vadMode
  ]);

  const handleAuditionVadSegment = useCallback(
    (index: number) => {
      const seg = vadPreviewSegments[index];
      if (!seg) return;
      setVadActiveSegIdx(index);
      handleStartPlayback(seg.start, seg.end);
    },
    [vadPreviewSegments, handleStartPlayback]
  );

  const handleToggleExcludeVadSegment = useCallback(
    (index: number) => {
      const seg = vadPreviewSegments[index];
      if (!seg) return;
      const key = vadSegKey(seg.start, seg.end);
      setVadExcludedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    [vadPreviewSegments]
  );

  const handleVadCanvasSegmentClick = useCallback(
    (index: number, altKey: boolean) => {
      if (altKey) {
        handleToggleExcludeVadSegment(index);
      } else {
        handleAuditionVadSegment(index);
      }
    },
    [handleToggleExcludeVadSegment, handleAuditionVadSegment]
  );

  const handleResetVad = useCallback(() => {
    setVadParams(createDefaultVadParams('standard', useEditorStore.getState().acousticEngineMode));
    setVadExcludedKeys(new Set());
    setVadActiveSegIdx(null);
    if (vadExtractIncomplete || vadExtractError) {
      setVadExtractIncomplete(false);
      setVadExtractError(null);
      setVadExtractRetrySeq((n) => n + 1);
    }
  }, [vadExtractIncomplete, vadExtractError]);

  const handleApplyVad = useCallback(async () => {
    const stEntry = useEditorStore.getState();
    const entryTab = stEntry.tabs.find((t) => t.id === stEntry.activeTabId);
    const entryCorpusItem =
      entryTab?.kind === 'corpus' && entryTab.corpus?.activeItemId
        ? entryTab.corpus.itemMap[entryTab.corpus.activeItemId]
        : null;
    if (entryCorpusItem?.parseError || vadWriteLockedReason) {
      showToast(
        vadWriteLockedReason ||
          `原标注文件「${entryCorpusItem?.tgRelPath ?? ''}」解析损坏，已开启只读保护，禁止写入`,
        true
      );
      return;
    }

    if (vadApplying || vadExtracting) return;
    if (vadExtractIncomplete) {
      showToast('声学特征分块提取已取消且尚未完成，请重新提取完整特征后再应用写入', true);
      return;
    }

    const kept = vadPreviewSegments
      .filter((s) => !s.excluded)
      .map((s) => ({ start: s.start, end: s.end }));
    if (kept.length === 0) {
      showToast('当前没有可写入的有声段', true);
      return;
    }

    flushActiveEdits();
    const stBefore = useEditorStore.getState();
    const snapTarget = {
      activeTabId: stBefore.activeTabId,
      corpusActiveEntryId: stBefore.corpusActiveEntryId,
      collectionActiveIdx: stBefore.collectionActiveIdx,
      docVersion: stBefore.docVersion
    };

    const applyController = new AbortController();
    vadApplyAbortRef.current?.abort();
    vadApplyAbortRef.current = applyController;

    setVadApplying(true);
    try {
      let finalSegments = kept;
      if (vadSnapZeroCrossing && stBefore.analysis?.sessionId) {
        const bridge = getPlatformBridge();
        const sid = stBefore.analysis.sessionId;
        finalSegments = await snapVadSegmentsZeroCrossing(
          kept,
          vadScopeSpan.start,
          vadScopeSpan.end,
          (t) => {
            if (applyController.signal.aborted) {
              const abortErr = new Error('VAD apply aborted');
              abortErr.name = 'AbortError';
              throw abortErr;
            }
            return bridge.findZeroCrossing(sid, t, 0.008);
          },
          { signal: applyController.signal }
        );
      }

      if (applyController.signal.aborted || !vadOpenRef.current) return;
      const st = useEditorStore.getState();
      if (
        st.activeTabId !== snapTarget.activeTabId ||
        st.corpusActiveEntryId !== snapTarget.corpusActiveEntryId ||
        st.collectionActiveIdx !== snapTarget.collectionActiveIdx ||
        st.docVersion !== snapTarget.docVersion
      ) {
        return;
      }

      const curTabAfter = st.tabs.find((t) => t.id === st.activeTabId);
      const curItemAfter =
        curTabAfter?.kind === 'corpus' && curTabAfter.corpus?.activeItemId
          ? curTabAfter.corpus.itemMap[curTabAfter.corpus.activeItemId]
          : null;
      if (curItemAfter?.parseError) {
        showToast(
          `原标注文件「${curItemAfter.tgRelPath}」解析损坏，已开启只读保护，禁止写入`,
          true
        );
        return;
      }

      if (st.mode === 'read') {
        st.setMode('edit');
      }

      const targetToWrite: VadWriteTarget =
        vadWriteTarget.mode === 'split-interval' && vadResolvedInterval
          ? {
              ...vadWriteTarget,
              targetTierIndex: vadResolvedInterval.tierIndex,
              intervalIndex: vadResolvedInterval.itemIndex
            }
          : vadWriteTarget;

      const plan = applyVadWritePlan({
        tg: st.tg,
        segments: finalSegments,
        scopeStart: vadScopeSpan.start,
        scopeEnd: vadScopeSpan.end,
        target: targetToWrite,
        labelConfig: vadLabelConfig
      });

      if (!plan.ok) {
        showToast(plan.reason || '语音切分写入失败', true);
        return;
      }

      // Locate first speech interval in the written tier to select & sync playRange
      const writtenTier = plan.nextTg.tiers[plan.writtenTierIndex];
      const firstSpeechRef = finalSegments[0];
      let firstSpeechItemIdx = -1;
      if (writtenTier && firstSpeechRef) {
        const mid = 0.5 * (firstSpeechRef.start + firstSpeechRef.end);
        firstSpeechItemIdx = writtenTier.intervals.findIndex(
          (iv) => iv.xmin <= mid + 1e-6 && iv.xmax >= mid - 1e-6
        );
      }
      const firstSpeechIv =
        writtenTier && firstSpeechItemIdx >= 0
          ? writtenTier.intervals[firstSpeechItemIdx]
          : undefined;

      const nextSel: EditorSelection | undefined =
        firstSpeechIv && firstSpeechItemIdx >= 0
          ? {
              kind: 'interval',
              tierIndex: plan.writtenTierIndex,
              itemIndex: firstSpeechItemIdx
            }
          : undefined;

      const committed = useEditorStore.getState().commitTgMutation(
        (draft, ctx) => {
          draft.tiers = plan.nextTg.tiers;
          if (firstSpeechIv) {
            ctx.setNextPlayRange({ start: firstSpeechIv.xmin, end: firstSpeechIv.xmax });
          }
        },
        nextSel,
        {
          type: 'vad-segment',
          title: '语音切分 (VAD)',
          detail: plan.historyDetail,
          icon: 'vadDetect',
          tierName: plan.writtenTierName,
          focusTime: plan.focusTime
        }
      );

      if (committed) {
        const afterSt = useEditorStore.getState();
        if (afterSt.hiddenTierIndices.includes(plan.writtenTierIndex)) {
          afterSt.toggleTierVisibility(plan.writtenTierIndex);
        }
        closeVadPanel();
        showToast(`已写入「${plan.writtenTierName}」：${plan.speechCount} 个有声段`);
      }
    } catch (err) {
      if (applyController.signal.aborted || (err as Error)?.name === 'AbortError') return;
      showToast(`语音切分写入失败：${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      if (vadApplyAbortRef.current === applyController) {
        vadApplyAbortRef.current = null;
      }
      setVadApplying(false);
    }
  }, [
    vadApplying,
    vadExtracting,
    vadExtractIncomplete,
    vadWriteLockedReason,
    vadPreviewSegments,
    vadSnapZeroCrossing,
    vadScopeSpan.start,
    vadScopeSpan.end,
    vadWriteTarget,
    vadResolvedInterval,
    vadLabelConfig,
    flushActiveEdits,
    closeVadPanel,
    showToast
  ]);

  const vadOpenFnRef = useRef(openVadPanel);
  vadOpenFnRef.current = openVadPanel;
  const vadCloseFnRef = useRef(closeVadPanel);
  vadCloseFnRef.current = closeVadPanel;
  const vadApplyRef = useRef(handleApplyVad);
  vadApplyRef.current = handleApplyVad;
  const vadAuditionRef = useRef(handleAuditionVadSegment);
  vadAuditionRef.current = handleAuditionVadSegment;

  const ribbonContextValue = useMemo<RibbonContextActions>(
    () => ({
      audioBuffer,
      onStartPlayback: handleStartPlayback,
      onStopPlayback: handlePausePlayback,
      onOpenSplitModal: handleOpenSplitModal,
      onFlushActiveEdits: flushActiveEdits,
      vadOpen,
      onOpenVad: openVadPanel
    }),
    [
      audioBuffer,
      handleStartPlayback,
      handlePausePlayback,
      handleOpenSplitModal,
      flushActiveEdits,
      vadOpen,
      openVadPanel
    ]
  );

  const handleInsertIpaSymbol = useCallback(
    (sym: string, isTieBar?: boolean) => {
      if (sidebarRef.current?.insertIpaSymbol(sym, isTieBar)) return;
      const plainOutcome = tryInsertIpaIntoPlainEditableElement(
        typeof document !== 'undefined' ? document.activeElement : null,
        sym,
        isTieBar
      );
      if (plainOutcome === 'inserted' || plainOutcome === 'blocked-readonly') {
        return;
      }
      if (useEditorStore.getState().mode === 'read') {
        showToast('请先切换至编辑模式');
        return;
      }
      stageRef.current?.insertIpaSymbol(sym, isTieBar);
    },
    [showToast]
  );

  const handleRateChange = useCallback(
    (rate: number) => {
      setRateStore(rate);
      playerRef.current?.setRate(rate);
    },
    [setRateStore]
  );

  const handleVolumeChange = useCallback(
    (vol: number) => {
      setVolumeStore(vol);
      playerRef.current?.setVolume(vol);
    },
    [setVolumeStore]
  );

  const handleBatchConvertIpa = useCallback(
    async (direction: 'toUnicode' | 'toPraat') => {
      flushActiveEdits();
      const bridge = getPlatformBridge();
      const st = useEditorStore.getState();
      if (st.mode === 'read') {
        showToast('请先切换至编辑模式');
        return;
      }
      const startTabId = st.activeTabId;
      const startDocVersion = st.docVersion;
      const startTab = st.tabs.find((t) => t.id === startTabId);
      const startCorpusItemId =
        startTab?.kind === 'corpus' ? (startTab.corpus?.activeItemId ?? null) : null;
      const isStillSameTarget = () => {
        const cur = useEditorStore.getState();
        if (cur.activeTabId !== startTabId || cur.docVersion !== startDocVersion || cur.mode === 'read') {
          return false;
        }
        const curTab = cur.tabs.find((t) => t.id === cur.activeTabId);
        const curCorpusItemId =
          curTab?.kind === 'corpus' ? (curTab.corpus?.activeItemId ?? null) : null;
        return curCorpusItemId === startCorpusItemId;
      };

      const convertedTiers = new Map<number, TextGrid['tiers'][number]>();
      let changedCount = 0;

      for (let ti = 0; ti < st.tg.tiers.length; ti++) {
        const origTier = st.tg.tiers[ti];
        let cloned: TextGrid['tiers'][number] | null = null;
        if (origTier.kind === 'intervalTier') {
          for (let ii = 0; ii < origTier.intervals.length; ii++) {
            const iv = origTier.intervals[ii];
            if (!iv.text) continue;
            const res =
              direction === 'toUnicode'
                ? await bridge.decodePraatTrigraphs(iv.text)
                : await bridge.encodePraatTrigraphs(iv.text);
            if (!isStillSameTarget()) return;
            if (res.changed) {
              if (!cloned) cloned = cloneTier(origTier);
              cloned.intervals[ii].text = res.text;
              changedCount++;
            }
          }
        } else {
          for (let pi = 0; pi < origTier.points.length; pi++) {
            const pt = origTier.points[pi];
            if (!pt.mark) continue;
            const res =
              direction === 'toUnicode'
                ? await bridge.decodePraatTrigraphs(pt.mark)
                : await bridge.encodePraatTrigraphs(pt.mark);
            if (!isStillSameTarget()) return;
            if (res.changed) {
              if (!cloned) cloned = cloneTier(origTier);
              cloned.points[pi].mark = res.text;
              changedCount++;
            }
          }
        }
        if (cloned) {
          convertedTiers.set(ti, cloned);
        }
      }

      if (!isStillSameTarget()) return;
      if (changedCount === 0) {
        showToast(direction === 'toUnicode' ? '未发现可转换的 Praat 音标编码' : '未发现可转换的 Unicode 音标');
        return;
      }
      const previewTg: TextGrid = {
        ...st.tg,
        tiers: st.tg.tiers.map((t, i) => convertedTiers.get(i) ?? t)
      };
      await prefetchTrigraphCache(previewTg, bridge);
      if (!isStillSameTarget()) return;
      useEditorStore.getState().commitTgMutation(
        (d) => {
          for (const [ti, nextTier] of convertedTiers) {
            if (d.tiers[ti]) d.tiers[ti] = nextTier;
          }
        },
        undefined,
        {
          type: 'convert-ipa',
          title: '批量转换音标',
          detail:
            direction === 'toUnicode'
              ? `转为 Unicode IPA · 共 ${changedCount} 处`
              : `转为 Praat 编码 · 共 ${changedCount} 处`,
          icon: direction === 'toUnicode' ? 'convertUnicode' : 'convertPraat'
        }
      );
      showToast(
        direction === 'toUnicode'
          ? `已转换 ${changedCount} 处为 Unicode IPA`
          : `已转换 ${changedCount} 处为 Praat 编码`
      );
    },
    [flushActiveEdits, showToast]
  );

  const quickExportImage = useCallback(
    async (fmt: 'svg' | 'png') => {
      if (quickExportBusyRef.current) return;
      quickExportBusyRef.current = true;
      showToast(fmt === 'png' ? '正在生成高清图像…' : '正在生成矢量图像…');
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

      const st = useEditorStore.getState();
      const bridge = getPlatformBridge();
      const prefs = { ...loadExportPrefs(), format: fmt };
      const stem = getBaseStem(st.filename);
      const input = {
        bridge,
        tg: st.tg,
        filename: st.filename,
        prefs,
        tierIndices: st.tg.tiers.map((_, i) => i),
        previewMode: false,
        stageWidth: Math.max(320, window.innerWidth - 56),
        uiWrapMode: st.wrapMode,
        uiScaleMode: st.scaleMode,
        uiTierScaleOverrides: st.tierScaleOverrides,
        uiTargetWidth: st.targetWidth,
        uiWidthAutoFit: st.widthAutoFit,
        viewDomain: st.viewDomain,
        playRange: st.playRange,
        selection: st.selection,
        hasAudio: Boolean(st.audioName && audioBuffer),
        audioBuffer,
        audioOffset: st.audioOffset,
        analysis: st.analysis,
        showSpectrogram: st.showSpectrogram,
        cueMode: st.cueMode,
        tierOrder: st.tierOrder,
        maxFreq: st.maxFreq,
        f0RangeOverride: resolveF0RangeOverride(st.f0RangeMode, st.f0RangeCustom),
        styleDoc: st.styleDoc,
        bwPrintMode: st.styleDoc.bwPrintMode || prefs.palette === 'bw',
        showStyleLegend: st.styleDoc.showLegendInExport,
        embedProjectMetadata: true
      };

      try {
        if (fmt === 'png') {
          const res = await renderOffscreenPngBlob(input);
          if (isDesktop) {
            const bytes = new Uint8Array(await res.blob.arrayBuffer());
            const savedPath = await bridge.saveNativeFileDialog(
              `${stem}.png`,
              [{ name: '高清图片 (PNG)', extensions: ['png'] }],
              bytes,
              { title: '导出高清图片' }
            );
            if (savedPath) {
              showToast(`已导出高清图片 (${res.width}×${res.height})`, false, makeRevealAction(savedPath));
            }
          } else {
            triggerBlobDownload(res.blob, `${stem}.png`);
            showToast(`已导出高清图片 (${res.width}×${res.height})`);
          }
        } else {
          const res = await renderOffscreenExport(input);
          if (res.specStrategy === 'external-zip') {
            const zipBytes = await buildExportZipBytes(bridge, stem, res.svgMarkup, res.externalAssets);
            if (isDesktop) {
              const savedPath = await bridge.saveNativeFileDialog(
                `${stem}_vector_bundle.zip`,
                [{ name: '图文分离压缩包 (ZIP)', extensions: ['zip'] }],
                zipBytes,
                { title: '导出图文分离包' }
              );
              if (savedPath) {
                showToast('已导出图文分离包 (.zip)', false, makeRevealAction(savedPath));
              }
            } else {
              triggerBlobDownload(
                new Blob([zipBytes as BlobPart], { type: 'application/zip' }),
                `${stem}_vector_bundle.zip`
              );
              showToast('已导出图文分离包 (.zip)');
            }
          } else {
            if (isDesktop) {
              const svgBytes = new TextEncoder().encode(res.svgMarkup);
              const savedPath = await bridge.saveNativeFileDialog(
                `${stem}.svg`,
                [{ name: '矢量图 (SVG)', extensions: ['svg'] }],
                svgBytes,
                { title: '导出矢量图' }
              );
              if (savedPath) {
                showToast('已导出矢量图 (.svg)', false, makeRevealAction(savedPath));
              }
            } else {
              triggerBlobDownload(
                new Blob([res.svgMarkup], { type: 'image/svg+xml;charset=utf-8' }),
                `${stem}.svg`
              );
              showToast('已导出矢量图 (.svg)');
            }
          }
        }
      } catch (err) {
        showToast(`导出失败：${String(err)}`, true);
      } finally {
        quickExportBusyRef.current = false;
      }
    },
    [audioBuffer, isDesktop, makeRevealAction, showToast]
  );

  const handleExportAction = useCallback(
    async (kind: ExportActionKind) => {
      flushActiveEdits();
      const st = useEditorStore.getState();
      const bridge = getPlatformBridge();
      const stem = getBaseStem(st.filename);

      if (kind === 'dialog') {
        setExportOpen(true);
        return;
      }
      if (kind === 'poster') {
        setPosterOpen(true);
        return;
      }
      if (kind === 'svg' || kind === 'png') {
        await quickExportImage(kind);
        return;
      }

      const curTab = st.tabs.find((t) => t.id === st.activeTabId);
      const isCorpus = curTab?.kind === 'corpus' && Boolean(curTab.corpus);
      const isCollectionTab = Boolean(curTab && isMultiObjectCollectionTab(curTab));

      try {
        if (kind === 'save') {
          await saveTabAsTextGrid(st.activeTabId);
          return;
        }

        if (kind === 'save-as') {
          await saveTabAsNewFile(st.activeTabId);
          return;
        }

        if (kind === 'long' || kind === 'short' || kind === 'binary' || kind === 'chrono') {
          const fmtMap = {
            long: 'longText',
            short: 'shortText',
            binary: 'binary',
            chrono: 'chronological'
          } as const;
          const targetFmt = fmtMap[kind];
          const bytes = await bridge.serializeTextGrid(st.tg, targetFmt);
          const suffix =
            kind === 'short'
              ? '_short.TextGrid'
              : kind === 'binary'
                ? '_binary.TextGrid'
                : kind === 'chrono'
                  ? '_chronological.TextGrid'
                  : '.TextGrid';
          const defaultName = `${stem}${suffix}`;
          if (isDesktop) {
            const savedPath = await bridge.saveNativeFileDialog(
              defaultName,
              [{ name: 'Praat TextGrid 文件', extensions: ['TextGrid', 'textgrid'] }],
              bytes,
              { title: '保存 TextGrid 文件' }
            );
            if (savedPath) {
              await persistStyleSidecarForDesktop(savedPath, st.styleDoc);
              const savedName = getPathBaseName(savedPath);
              // 语料库模式与多对象集合模式下，导出单份指定格式 TextGrid 不得篡改原标签页路径或清除未保存草稿
              if (!isCorpus && !isCollectionTab) {
                markSaved({ filePath: savedPath, filename: savedName, fileFormat: targetFmt });
              }
              showToast(
                isCorpus || isCollectionTab ? `已导出：${savedName}` : `已保存：${savedName}`,
                false,
                makeRevealAction(savedPath)
              );
            }
          } else {
            triggerBlobDownload(
              new Blob([bytes as BlobPart], { type: 'application/octet-stream' }),
              defaultName
            );
            if (!isCorpus && !isCollectionTab) {
              markSaved();
            }
            showToast(isCorpus || isCollectionTab ? `已导出 ${defaultName}` : `已保存 ${defaultName}`);
          }
          return;
        }

        // Collection export
        const colItems: CollectionItem[] = curTab
          ? buildCollectionItemsForSave(curTab, st, { embedActiveAudioIfNoSounds: audioBuffer })
          : [{ type: 'TextGrid', ...st.tg, name: st.tg.name || stem }];

        const colFmt: CollectionFormat = kind === 'col-bin' ? 'binary' : 'longText';
        const nextSourceFmt = colFmt === 'binary' ? 'collectionBinary' : 'collectionText';
        const bytes = await bridge.serializeCollection(colItems, colFmt);
        const fname = `${stem}.Collection`;
        if (isDesktop) {
          const savedPath = await bridge.saveNativeFileDialog(
            fname,
            [{ name: 'Praat Collection 集合', extensions: ['Collection', 'collection'] }],
            bytes,
            { title: '保存 Collection 集合' }
          );
          if (savedPath) {
            await persistStyleSidecarForDesktop(
              savedPath,
              st.styleDoc,
              curTab ? { tab: curTab, st } : undefined
            );
            const savedName = getPathBaseName(savedPath);
            if (!isCorpus) {
              markSaved({
                ...(isCollectionTab ? { filePath: savedPath, filename: savedName } : {}),
                sourceFormat: nextSourceFmt,
                markAllCollectionItems: true
              });
            }
            showToast(
              `已保存集合 ${savedName}（含 ${colItems.length} 个对象）`,
              false,
              makeRevealAction(savedPath)
            );
          }
        } else {
          triggerBlobDownload(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }), fname);
          if (!isCorpus) {
            markSaved({ sourceFormat: nextSourceFmt, markAllCollectionItems: true });
          }
          showToast(`已保存集合 ${fname}（含 ${colItems.length} 个对象）`);
        }
      } catch (err) {
        showToast(`保存失败：${String(err)}`, true);
      }
    },
    [
      audioBuffer,
      flushActiveEdits,
      isDesktop,
      makeRevealAction,
      markSaved,
      persistStyleSidecarForDesktop,
      quickExportImage,
      saveTabAsNewFile,
      saveTabAsTextGrid,
      setExportOpen,
      setPosterOpen,
      showToast
    ]
  );

  const handleCopyDiagnosticText = useCallback(
    async (text: string) => {
      if (isDesktop) {
        await getPlatformBridge().writeClipboardText(text);
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
    },
    [isDesktop]
  );

  const handleRepairModalReparse = useCallback(
    (nextOptions: ParseOptions) => {
      const cur = repairModalRef.current;
      if (!cur || !cur.rawBytes) return;
      const seq = ++repairReparseSeqRef.current;
      const rawBytes = cur.rawBytes;
      const fname = cur.filename;
      setRepairModalReparsing(true);
      void (async () => {
        try {
          const nextOutcome = await getPlatformBridge().parsePraatFileWithRecovery(
            rawBytes,
            fname,
            nextOptions
          );
          if (repairReparseSeqRef.current !== seq) return;
          setRepairModal((prev) =>
            prev && prev.filename === fname
              ? { ...prev, outcome: nextOutcome, parseOptions: nextOptions }
              : prev
          );
        } catch (err) {
          if (repairReparseSeqRef.current !== seq) return;
          showToast(
            `按所选选项重新解析失败：${String(err instanceof Error ? err.message : err)}`,
            true
          );
        } finally {
          if (repairReparseSeqRef.current === seq) {
            setRepairModalReparsing(false);
          }
        }
      })();
    },
    [showToast]
  );

  const handleRepairModalCancel = useCallback(() => {
    const cur = repairModalRef.current;
    if (!cur) return;
    repairReparseSeqRef.current += 1;
    setRepairModalReparsing(false);
    setRepairModalBusy(false);
    setRepairModal(null);
    if (cur.dialogMode === 'open') {
      cur.resolveDecision({ action: 'cancel' });
    }
  }, []);

  const handleRepairModalOpenReadOnly = useCallback((finalOptions: ParseOptions) => {
    const cur = repairModalRef.current;
    if (!cur || cur.dialogMode !== 'open') return;
    repairReparseSeqRef.current += 1;
    setRepairModalReparsing(false);
    setRepairModalBusy(false);
    setRepairModal(null);
    cur.resolveDecision({
      action: 'readonly',
      outcome: cur.outcome,
      options: finalOptions
    });
  }, []);

  const handleRepairModalApply = useCallback(
    async (finalOptions: ParseOptions) => {
      const cur = repairModalRef.current;
      if (!cur) return;
      if (cur.dialogMode === 'open') {
        repairReparseSeqRef.current += 1;
        setRepairModalReparsing(false);
        setRepairModalBusy(false);
        setRepairModal(null);
        cur.resolveDecision({
          action: 'apply',
          outcome: cur.outcome,
          options: finalOptions
        });
        return;
      }

      setRepairModalBusy(true);
      try {
        const bridge = getPlatformBridge();
        const outcome = cur.outcome;
        const tgs: TextGrid[] = [];
        const sounds: SoundObject[] = [];
        for (const it of outcome.document.items) {
          if (it.type === 'TextGrid') tgs.push(it);
          else if (it.type === 'Sound') {
            const { type: _ignoredType, ...snd } = it;
            sounds.push(snd);
          }
        }
        if (tgs.length === 0) {
          showToast('当前修复选项下未包含有效 TextGrid 对象', true);
          return;
        }
        for (const tgItem of tgs) {
          await prefetchTrigraphCache(tgItem, bridge);
        }

        if (cur.target.kind === 'tab') {
          const st = useEditorStore.getState();
          const tab = st.tabs.find((t) => t.id === cur.target.tabId);
          if (!tab) return;
          const prevKey = tab.recoveryState?.rawBytesCacheKey;
          const rawKey =
            prevKey && getRecoveryRawBytes(prevKey)
              ? prevKey
              : cur.rawBytes
                ? putRecoveryRawBytes(cur.rawBytes)
                : undefined;
          const nextRecovery = buildDocumentRecoveryState(outcome, {
            rawBytesCacheKey: rawKey,
            parseOptions: finalOptions,
            readOnlyInspect: Boolean(tab.recoveryState?.readOnlyInspect),
            saveGuard: 'must-confirm-overwrite'
          });
          const isCollection =
            outcome.document.items.length > 1 ||
            outcome.document.sourceFormat === 'collectionText' ||
            outcome.document.sourceFormat === 'collectionBinary' ||
            tab.filename.toLowerCase().endsWith('.collection');
          if (st.activeTabId !== tab.id) {
            handleSwitchTab(tab.id);
          }
          setDocument(tgs[0], tab.filename, isCollection ? tgs : [], 0, {
            filePath: tab.currentFilePath,
            fileFormat: inferTextGridFormat(outcome.document.sourceFormat),
            sourceFormat: outcome.document.sourceFormat,
            collectionSounds: sounds.length > 0 ? sounds : undefined,
            isBlankPlaceholder: false,
            baselineKind: 'open',
            recoveryState: nextRecovery
          });
          setDismissedRecoveryBannerKeys((prev) => {
            const next = new Set(prev);
            next.delete(`${tab.id}::::${outcome.originalBytesHash}`);
            return next;
          });
          setRepairModal(null);
          showToast('已按新修复选项重新解析文档');
        } else if (cur.target.kind === 'corpus-item') {
          const { tabId, itemId } = cur.target;
          const st = useEditorStore.getState();
          const tab = st.tabs.find((t) => t.id === tabId);
          if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
          const item = tab.corpus.itemMap[itemId];
          if (!item) return;
          const prevKey = item.recoveryState?.rawBytesCacheKey;
          const rawKey =
            prevKey && getRecoveryRawBytes(prevKey)
              ? prevKey
              : cur.rawBytes
                ? putRecoveryRawBytes(cur.rawBytes)
                : undefined;
          const nextRecovery = buildDocumentRecoveryState(outcome, {
            rawBytesCacheKey: rawKey,
            parseOptions: finalOptions,
            readOnlyInspect: Boolean(item.recoveryState?.readOnlyInspect),
            saveGuard: 'must-confirm-overwrite'
          });
          const rescuedTg = tgs[0];
          const nextIpa = extractIpaPreview(rescuedTg, tab.corpus.options.targetTierIndex);
          st.updateCorpusItemMeta(
            itemId,
            { recoveryState: nextRecovery, ipaPreview: nextIpa, parseError: undefined },
            tabId
          );
          if (tab.corpus.activeItemId === itemId) {
            st.setTabRecoveryState(tabId, nextRecovery);
            if (st.activeTabId === tabId) {
              const prevMode = st.mode;
              if (prevMode === 'read') st.setMode('edit');
              st.commitTgMutation(
                (draft) => {
                  draft.name = rescuedTg.name;
                  draft.xmin = rescuedTg.xmin;
                  draft.xmax = rescuedTg.xmax;
                  draft.tiers = rescuedTg.tiers.map((t) => cloneTier(t));
                },
                null,
                {
                  type: 'normalize-tg',
                  title: '更新修复选项',
                  detail: item.tgRelPath,
                  icon: 'tools'
                }
              );
              if (prevMode === 'read' && nextRecovery?.readOnlyInspect) {
                st.setMode('read');
              }
            }
          }
          setDismissedRecoveryBannerKeys((prev) => {
            const next = new Set(prev);
            next.delete(`${tabId}::${itemId}::${outcome.originalBytesHash}`);
            return next;
          });
          setRepairModal(null);
          showToast('已按新修复选项更新当前词条');
        } else if (cur.target.kind === 'batch-item') {
          const { batchItemId } = cur.target;
          const nextStatus = classifyBatchRepairStatus(outcome) ?? 'autoFixable';
          setBatchRepairModal((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              items: prev.items.map((it) =>
                it.id === batchItemId
                  ? {
                      ...it,
                      status: nextStatus,
                      detectedEncoding: outcome.detectedEncoding,
                      hadEncodingReplacements: outcome.hadEncodingReplacements,
                      issues: outcome.issues,
                      strictError: outcome.strictError ?? null,
                      outcome
                    }
                  : it
              )
            };
          });
          setRepairModal(null);
          showToast('已更新该文件的批量修复选项');
        }
      } catch (err) {
        showToast(`更新修复选项失败：${String(err)}`, true);
      } finally {
        setRepairModalBusy(false);
      }
    },
    [handleSwitchTab, setDocument, showToast]
  );

  const handleSaveRepairedCopy = useCallback(
    async (tabId: string) => {
      const st = useEditorStore.getState();
      const tab = st.tabs.find((t) => t.id === tabId);
      if (!tab) return false;
      const isCorpus = tab.kind === 'corpus' && Boolean(tab.corpus);
      if (!isCorpus && isMultiObjectCollectionTab(tab)) {
        return saveTabAsNewFile(tabId, {
          defaultNameOverride: `${getBaseStem(tab.filename)}_repaired.Collection`,
          resolveRecoveryGuard: true
        });
      }
      const activeEntry =
        isCorpus && tab.corpus?.activeItemId ? tab.corpus.itemMap[tab.corpus.activeItemId] : null;
      const baseLabel = activeEntry
        ? getPathBaseName(activeEntry.tgRelPath || activeEntry.label || tab.filename)
        : tab.filename;
      return saveTabAsNewFile(tabId, {
        defaultNameOverride: `${getBaseStem(baseLabel)}_repaired.TextGrid`,
        resolveRecoveryGuard: true
      });
    },
    [saveTabAsNewFile]
  );

  const handleOpenActiveRecoveryDetails = useCallback(async () => {
    const st = useEditorStore.getState();
    const tab = st.tabs.find((t) => t.id === st.activeTabId);
    if (!tab) return;
    const isCorpus = tab.kind === 'corpus' && Boolean(tab.corpus);
    const activeItem =
      isCorpus && tab.corpus?.activeItemId
        ? tab.corpus.itemMap[tab.corpus.activeItemId] ?? null
        : null;
    const recovery = isCorpus
      ? activeItem?.recoveryState ?? st.recoveryState
      : tab.recoveryState ?? st.recoveryState;
    if (!recovery) return;

    const fname = isCorpus && activeItem ? activeItem.tgRelPath : tab.filename;
    let rawBytes: Uint8Array | null = getRecoveryRawBytes(recovery.rawBytesCacheKey);

    if (!rawBytes) {
      try {
        if (isCorpus && tab.corpus && activeItem) {
          const adapter = getCorpusAdapter(tab.corpus.projectId);
          rawBytes = (await adapter?.readFileIfExists(activeItem.tgRelPath)) ?? null;
        } else if (isDesktop && tab.currentFilePath) {
          const bridge = getPlatformBridge();
          if (typeof bridge.readNativeFileIfExists === 'function') {
            rawBytes = await bridge.readNativeFileIfExists(tab.currentFilePath);
          } else {
            const opened = await bridge.readNativeFile(tab.currentFilePath);
            rawBytes = opened?.bytes ?? null;
          }
        }
      } catch {
        rawBytes = null;
      }
    }

    const items: CollectionItem[] =
      !isCorpus && st.collectionTgs.length > 0
        ? [
            ...st.collectionTgs.map((t) => ({ type: 'TextGrid' as const, ...t })),
            ...(tab.collectionSounds ?? []).map((snd) => ({ type: 'Sound' as const, ...snd }))
          ]
        : [{ type: 'TextGrid' as const, ...st.tg }];

    const inspectOutcome: ParseOutcome = {
      document: {
        sourceFormat: tab.sourceFormat || tab.currentFileFormat || 'longText',
        items
      },
      mode: recovery.mode,
      detectedEncoding: recovery.detectedEncoding,
      encodingConfidence: recovery.encodingConfidence,
      hadEncodingReplacements: recovery.hadEncodingReplacements,
      strictError: recovery.strictError ?? null,
      issues: recovery.issues,
      originalBytesHash: recovery.originalBytesHash
    };

    const parseOptions: ParseOptions = recovery.parseOptions ?? {
      allowRecovery: true,
      includeSnippets: true
    };

    setRepairModalReparsing(false);
    setRepairModalBusy(false);
    setRepairModal({
      dialogMode: 'inspect',
      filename: fname,
      rawBytes,
      outcome: inspectOutcome,
      parseOptions,
      target:
        isCorpus && activeItem
          ? { kind: 'corpus-item', tabId: tab.id, itemId: activeItem.id }
          : { kind: 'tab', tabId: tab.id }
    });
  }, [isDesktop]);

  const handleSwitchRecoveredToEdit = useCallback(() => {
    const st = useEditorStore.getState();
    const tab = st.tabs.find((t) => t.id === st.activeTabId);
    if (!tab) return;
    if (tab.kind === 'corpus' && tab.corpus?.activeItemId) {
      const item = tab.corpus.itemMap[tab.corpus.activeItemId];
      const rec = item?.recoveryState ?? tab.recoveryState;
      if (!rec) return;
      const nextRec: DocumentRecoveryState = { ...rec, readOnlyInspect: false };
      st.updateCorpusItemMeta(tab.corpus.activeItemId, { recoveryState: nextRec }, tab.id);
      st.setTabRecoveryState(tab.id, nextRec);
    } else if (tab.recoveryState) {
      const nextRec: DocumentRecoveryState = { ...tab.recoveryState, readOnlyInspect: false };
      st.setTabRecoveryState(tab.id, nextRec);
    }
    autoReadOnlyByParseErrorRef.current = false;
    st.setMode('edit');
    showToast('已转为编辑模式（磁盘原文件仍受保存保护）');
  }, [showToast]);

  const handleStartCorpusBatchScan = useCallback(
    async (tabIdOverride?: string) => {
      const st = useEditorStore.getState();
      const targetTabId = tabIdOverride ?? st.activeTabId;
      const tab = st.tabs.find((t) => t.id === targetTabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;
      const adapter = getCorpusAdapter(corpus.projectId);
      if (!adapter) return;

      const runSeq = ++batchRepairRunSeqRef.current;
      batchRawBytesRef.current.clear();

      const candidates = corpus.items.filter((it) => it.hasTextGrid && Boolean(it.tgRelPath));
      const backupDirLabel = !corpus.writable
        ? '只读模式（原磁盘未改动，修复结果写入待导出包 .zip）'
        : isDesktop && typeof getPlatformBridge().backupAndWriteNativeFileAtomic === 'function'
          ? '同目录原件备份 (<原文件名>.bak)'
          : '同目录原件备份 (<原文件名>_repair_<时间戳>.TextGrid.bak)';

      setBatchRepairModal({
        open: true,
        tabId: targetTabId,
        projectId: corpus.projectId,
        corpusName: corpus.projectName,
        phase: 'scanning',
        scanProgress: { processed: 0, total: candidates.length },
        items: [],
        backupDirLabel
      });

      const bridge = getPlatformBridge();
      const foundByIndex: Array<CorpusBatchRepairItem | null> = new Array(candidates.length).fill(null);
      const metaPatches: Array<{
        itemId: string;
        patch: Parameters<ReturnType<typeof useEditorStore.getState>['updateCorpusItemMeta']>[1];
      }> = [];
      let processedCount = 0;
      const throttledScanProgress = createThrottledUpdater<{
        processed: number;
        total: number;
        currentFile?: string;
      }>((scanProgress) => {
        if (batchRepairRunSeqRef.current !== runSeq) return;
        setBatchRepairModal((prev) =>
          prev && prev.projectId === corpus.projectId
            ? {
                ...prev,
                scanProgress
              }
            : prev
        );
      }, CORPUS_PROGRESS_THROTTLE_MS);

      try {
        await runBoundedPool(
          candidates,
          async (item, idx) => {
            if (batchRepairRunSeqRef.current !== runSeq) return;
            throttledScanProgress.push({
              processed: processedCount,
              total: candidates.length,
              currentFile: item.tgRelPath
            });

            let rawBytes: Uint8Array | null = null;
            try {
              rawBytes = await adapter.readFileIfExists(item.tgRelPath);
            } catch (readErr) {
              if (batchRepairRunSeqRef.current !== runSeq) return;
              const errMsg = String(readErr instanceof Error ? readErr.message : readErr);
              foundByIndex[idx] = {
                id: item.id,
                relPath: item.tgRelPath,
                status: 'unrecoverable',
                issues: [],
                strictError: `读取文件失败：${errMsg}`,
                outcome: null,
                repairResult: 'pending'
              };
              processedCount += 1;
              throttledScanProgress.push({
                processed: processedCount,
                total: candidates.length,
                currentFile: item.tgRelPath
              });
              return;
            }
            if (batchRepairRunSeqRef.current !== runSeq) return;
            if (!rawBytes || rawBytes.byteLength === 0) {
              processedCount += 1;
              throttledScanProgress.push({
                processed: processedCount,
                total: candidates.length,
                currentFile: item.tgRelPath
              });
              return;
            }

            try {
              const outcome = await bridge.parsePraatFileWithRecovery(rawBytes, item.tgRelPath, {
                allowRecovery: true,
                includeSnippets: true
              });
              if (batchRepairRunSeqRef.current !== runSeq) return;
              const hasTg = outcome.document.items.some((it) => it.type === 'TextGrid');
              if (!hasTg) {
                batchRawBytesRef.current.set(item.id, rawBytes);
                foundByIndex[idx] = {
                  id: item.id,
                  relPath: item.tgRelPath,
                  status: 'unrecoverable',
                  issues: [],
                  strictError: '未检测到有效的 TextGrid 对象',
                  outcome: null,
                  repairResult: 'pending'
                };
                metaPatches.push({
                  itemId: item.id,
                  patch: { parseError: '未检测到有效的 TextGrid 对象', recoveryState: null }
                });
              } else {
                const status = classifyBatchRepairStatus(outcome);
                if (status !== null) {
                  batchRawBytesRef.current.set(item.id, rawBytes);
                  foundByIndex[idx] = {
                    id: item.id,
                    relPath: item.tgRelPath,
                    status,
                    detectedEncoding: outcome.detectedEncoding,
                    hadEncodingReplacements: outcome.hadEncodingReplacements,
                    issues: outcome.issues,
                    strictError: outcome.strictError ?? null,
                    outcome,
                    repairResult: 'pending'
                  };
                  const existingRec =
                    useEditorStore
                      .getState()
                      .tabs.find((t) => t.id === targetTabId)
                      ?.corpus?.itemMap[item.id]?.recoveryState ?? null;
                  if (!existingRec || existingRec.saveGuard !== 'resolved') {
                    const recState = buildDocumentRecoveryState(outcome, {
                      rawBytesCacheKey: existingRec?.rawBytesCacheKey,
                      readOnlyInspect: status === 'heuristicLossy',
                      saveGuard: 'must-confirm-overwrite'
                    });
                    metaPatches.push({
                      itemId: item.id,
                      patch: { recoveryState: recState, parseError: undefined }
                    });
                  }
                }
              }
            } catch (err) {
              if (batchRepairRunSeqRef.current !== runSeq) return;
              const errMsg = String(err instanceof Error ? err.message : err);
              batchRawBytesRef.current.set(item.id, rawBytes);
              foundByIndex[idx] = {
                id: item.id,
                relPath: item.tgRelPath,
                status: 'unrecoverable',
                issues: [],
                strictError: errMsg,
                outcome: null,
                repairResult: 'pending'
              };
              metaPatches.push({
                itemId: item.id,
                patch: { parseError: errMsg, recoveryState: null }
              });
            }

            processedCount += 1;
            throttledScanProgress.push({
              processed: processedCount,
              total: candidates.length,
              currentFile: item.tgRelPath
            });
          },
          {
            concurrency: CORPUS_BATCH_CONCURRENCY,
            shouldAbort: () => batchRepairRunSeqRef.current !== runSeq
          }
        );
      } finally {
        throttledScanProgress.cancel();
      }

      if (batchRepairRunSeqRef.current !== runSeq) return;
      if (metaPatches.length > 0) {
        useEditorStore.getState().batchUpdateCorpusItemMeta(metaPatches, targetTabId);
      }
      const found: CorpusBatchRepairItem[] = [];
      for (const entry of foundByIndex) {
        if (entry) found.push(entry);
      }
      setBatchRepairModal((prev) =>
        prev && prev.projectId === corpus.projectId
          ? {
              ...prev,
              phase: 'ready',
              scanProgress: { processed: candidates.length, total: candidates.length },
              items: found
            }
          : prev
      );
    },
    [isDesktop]
  );

  const handleInspectBatchRepairItem = useCallback(
    async (batchItem: CorpusBatchRepairItem) => {
      const modal = batchRepairModalRef.current;
      if (!modal) return;
      let rawBytes: Uint8Array | null = batchRawBytesRef.current.get(batchItem.id) ?? null;
      if (!rawBytes) {
        const adapter = getCorpusAdapter(modal.projectId);
        try {
          rawBytes = (await adapter?.readFileIfExists(batchItem.relPath)) ?? null;
          if (rawBytes) batchRawBytesRef.current.set(batchItem.id, rawBytes);
        } catch {
          rawBytes = null;
        }
      }
      if (batchItem.status === 'unrecoverable' || !batchItem.outcome) {
        setUnrecoverableModal({
          filename: batchItem.relPath,
          fileSizeBytes: rawBytes?.byteLength,
          reason: batchItem.strictError || '无法识别为有效的 Praat TextGrid / Collection 文件',
          rawHeadBytes: rawBytes ? rawBytes.slice(0, 128) : null
        });
        return;
      }
      setRepairModalReparsing(false);
      setRepairModalBusy(false);
      setRepairModal({
        dialogMode: 'inspect',
        filename: batchItem.relPath,
        rawBytes,
        outcome: batchItem.outcome,
        parseOptions: { allowRecovery: true, includeSnippets: true },
        target: {
          kind: 'batch-item',
          tabId: modal.tabId,
          itemId: batchItem.id,
          batchItemId: batchItem.id
        }
      });
    },
    []
  );

  const handleRunCorpusBatchRepair = useCallback(
    async (selectedIds: string[]) => {
      const modal = batchRepairModalRef.current;
      if (!modal || modal.phase === 'scanning' || modal.phase === 'repairing') return;
      const selectedSet = new Set(selectedIds);
      const targets = modal.items.filter(
        (it) =>
          selectedSet.has(it.id) &&
          it.status !== 'unrecoverable' &&
          it.outcome &&
          it.repairResult !== 'repaired'
      );
      if (targets.length === 0) return;

      const st0 = useEditorStore.getState();
      const tab = st0.tabs.find((t) => t.id === modal.tabId);
      if (!tab || tab.kind !== 'corpus' || !tab.corpus) return;
      const corpus = tab.corpus;
      const adapter = getCorpusAdapter(corpus.projectId);
      if (!adapter) return;

      if (corpus.writable && adapter.ensureWritePermission) {
        const granted = await adapter.ensureWritePermission();
        if (!granted) {
          showToast('未获得文件夹写入权限，无法执行批量修复', true);
          return;
        }
      }

      const runSeq = ++batchRepairRunSeqRef.current;
      const stamp = formatRepairTimestampCompact();
      const bridge = getPlatformBridge();
      const useNativeAtomicBackup =
        corpus.writable &&
        isDesktop &&
        typeof bridge.backupAndWriteNativeFileAtomic === 'function';
      const resolvedBackupLabel = !corpus.writable
        ? '只读模式（原磁盘未改动，修复结果写入待导出包 .zip）'
        : useNativeAtomicBackup
          ? '同目录原件备份 (<原文件名>.bak)'
          : `同目录原件备份 (<原文件名>_repair_${stamp}.TextGrid.bak)`;

      setBatchRepairModal((prev) =>
        prev
          ? {
              ...prev,
              phase: 'repairing',
              backupDirLabel: resolvedBackupLabel,
              repairProgress: { processed: 0, total: targets.length, succeeded: 0, failed: 0 }
            }
          : prev
      );

      let succeeded = 0;
      let failed = 0;
      let processedCount = 0;
      let latestCurrentFile: string | undefined;
      const repairedItemIds = new Set<string>();
      const metaPatches: Array<{
        itemId: string;
        patch: Parameters<ReturnType<typeof useEditorStore.getState>['updateCorpusItemMeta']>[1];
      }> = [];
      let pendingItemUpdates = new Map<
        string,
        {
          repairResult: 'repaired' | 'failed';
          repairError: string | null;
          backupPath?: string | null;
        }
      >();

      const flushRepairModalBatch = () => {
        if (batchRepairRunSeqRef.current !== runSeq) return;
        const batchUpdates = pendingItemUpdates;
        pendingItemUpdates = new Map();
        const snapProcessed = processedCount;
        const snapSucceeded = succeeded;
        const snapFailed = failed;
        const snapCurrentFile = latestCurrentFile;
        setBatchRepairModal((prev) => {
          if (!prev) return prev;
          const nextItems =
            batchUpdates.size > 0
              ? prev.items.map((it) => {
                  const upd = batchUpdates.get(it.id);
                  return upd ? { ...it, ...upd } : it;
                })
              : prev.items;
          return {
            ...prev,
            items: nextItems,
            repairProgress: {
              processed: snapProcessed,
              total: targets.length,
              succeeded: snapSucceeded,
              failed: snapFailed,
              currentFile: snapCurrentFile
            }
          };
        });
      };

      const throttledRepairModalFlush = createThrottledUpdater<void>(
        () => flushRepairModalBatch(),
        CORPUS_PROGRESS_THROTTLE_MS
      );

      try {
        await runBoundedPool(
          targets,
          async (batchItem) => {
            if (batchRepairRunSeqRef.current !== runSeq) return;
            latestCurrentFile = batchItem.relPath;
            throttledRepairModalFlush.push(undefined);

            try {
              const rescuedTg = batchItem.outcome!.document.items.find(
                (it): it is Extract<CollectionItem, { type: 'TextGrid' }> => it.type === 'TextGrid'
              );
              if (!rescuedTg) {
                throw new Error('未包含有效 TextGrid 对象');
              }
              const repairedBytes = await bridge.serializeTextGrid(rescuedTg, 'longText');
              const nativePath = adapter.resolveNativePath(batchItem.relPath);
              let backupPath: string | null = null;

              if (useNativeAtomicBackup && nativePath) {
                const bakRes = await bridge.backupAndWriteNativeFileAtomic!(nativePath, repairedBytes);
                if (!bakRes) throw new Error('原子备份写入失败');
                backupPath = bakRes.backupPath || `${batchItem.relPath}.bak`;
              } else if (corpus.writable) {
                const origBytes =
                  batchRawBytesRef.current.get(batchItem.id) ??
                  (await adapter.readFileIfExists(batchItem.relPath));
                const backupRel = `${getBaseStem(batchItem.relPath)}_repair_${stamp}.TextGrid.bak`;
                if (origBytes && origBytes.byteLength > 0) {
                  await adapter.writeFile(backupRel, origBytes);
                }
                await adapter.writeFile(batchItem.relPath, repairedBytes);
                backupPath = backupRel;
              } else {
                await adapter.writeFile(batchItem.relPath, repairedBytes);
                backupPath = '待导出包 (.zip)';
              }

              const newStat = await adapter.statFile(batchItem.relPath).catch(() => null);
              const nextFp: CorpusFileFingerprint | null =
                newStat && newStat.exists
                  ? { size: newStat.size, modifiedMs: newStat.modifiedMs }
                  : { size: repairedBytes.byteLength, modifiedMs: Date.now() };
              setItemBaseInfo(corpus.projectId, batchItem.id, nextFp, true);
              corpusDraftManager.deleteDraft(corpus.projectId, batchItem.id);
              if (!shouldSkipRecovery(corpus.rootKey)) {
                await deleteItemDraftRecovery(corpus.rootKey, batchItem.id);
              }

              const resolvedRec = buildDocumentRecoveryState(batchItem.outcome!, {
                saveGuard: 'resolved',
                readOnlyInspect: false
              });
              const nextIpa = extractIpaPreview(rescuedTg, corpus.options.targetTierIndex);
              metaPatches.push({
                itemId: batchItem.id,
                patch: {
                  hasTextGrid: true,
                  ipaPreview: nextIpa,
                  parseError: undefined,
                  recoveryState: resolvedRec,
                  baseFingerprint: nextFp ?? undefined,
                  updatedAt: Date.now()
                }
              });

              succeeded += 1;
              processedCount += 1;
              repairedItemIds.add(batchItem.id);
              pendingItemUpdates.set(batchItem.id, {
                repairResult: 'repaired',
                repairError: null,
                backupPath
              });
              throttledRepairModalFlush.push(undefined);
            } catch (err) {
              failed += 1;
              processedCount += 1;
              const errMsg = String(err instanceof Error ? err.message : err);
              pendingItemUpdates.set(batchItem.id, {
                repairResult: 'failed',
                repairError: errMsg
              });
              throttledRepairModalFlush.push(undefined);
            }
          },
          {
            concurrency: CORPUS_BATCH_CONCURRENCY,
            shouldAbort: () => batchRepairRunSeqRef.current !== runSeq
          }
        );
      } finally {
        if (batchRepairRunSeqRef.current === runSeq) {
          throttledRepairModalFlush.flush();
        } else {
          throttledRepairModalFlush.cancel();
        }
      }

      if (batchRepairRunSeqRef.current !== runSeq) return;
      if (metaPatches.length > 0) {
        useEditorStore.getState().batchUpdateCorpusItemMeta(metaPatches, modal.tabId);
      }
      syncCorpusUnsavedToStore(modal.tabId);
      if (corpus.writable) {
        await persistDiskProjectIndex(modal.tabId, { commitAllMeta: false });
      }

      const latestTab = useEditorStore.getState().tabs.find((t) => t.id === modal.tabId);
      const activeId = latestTab?.kind === 'corpus' ? latestTab.corpus?.activeItemId : null;
      if (activeId && repairedItemIds.has(activeId)) {
        await switchCorpusEntry(modal.tabId, activeId, {
          skipFlushPrev: true,
          resetHistory: true,
          ignoreDraft: true,
          autoPlayOverride: false
        });
      }

      setBatchRepairModal((prev) =>
        prev
          ? {
              ...prev,
              phase: 'done',
              repairProgress: { processed: targets.length, total: targets.length, succeeded, failed }
            }
          : prev
      );
      showToast(
        failed > 0
          ? `批量修复完成：成功 ${succeeded} 个，失败 ${failed} 个`
          : !corpus.writable
            ? `已将 ${succeeded} 个修复文件写入待导出包，请点击「导出修改 (.zip)」保存`
            : `批量修复完成：已安全备份原件并写入 ${succeeded} 个标准 Praat 文件`
      );
    },
    [
      isDesktop,
      persistDiskProjectIndex,
      setItemBaseInfo,
      showToast,
      switchCorpusEntry,
      syncCorpusUnsavedToStore
    ]
  );

  const handleCloseBatchRepairModal = useCallback(() => {
    batchRepairRunSeqRef.current += 1;
    batchRawBytesRef.current.clear();
    setBatchRepairModal(null);
  }, []);

  // Capture-phase browser shortcut blocker, declarative global shortcut dispatch, and Ctrl/Meta+wheel zoom guard
  useEffect(() => {
    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      if (document.querySelector('.cust-key-btn.is-recording')) return;

      const ctrl = e.ctrlKey || e.metaKey;
      const lower = e.key.toLowerCase();

      // Layered Escape for non-<dialog> overlays (native <dialog> modals handle Escape via top-layer cancel)
      if (e.key === 'Escape') {
        if (tabCtxMenuRef.current) {
          e.preventDefault();
          e.stopPropagation();
          setTabCtxMenu(null);
          return;
        }
        if (
          document.querySelector(
            'dialog[open], .modal-backdrop.open, .context-menu.open, .tg-select-menu, .ipa-popover.visible'
          ) ||
          isEditableTarget(e.target)
        ) {
          return;
        }
        const st = useEditorStore.getState();
        if (st.findBarOpen) {
          if (document.querySelector('.find-replace-tier-menu')) return;
          e.preventDefault();
          e.stopPropagation();
          st.closeFindBar();
          return;
        }
        if (vadOpenRef.current) {
          if (document.querySelector('.tg-select-menu')) return;
          e.preventDefault();
          e.stopPropagation();
          vadCloseFnRef.current();
          return;
        }
        if (st.styleBrush) {
          e.preventDefault();
          e.stopPropagation();
          st.clearStyleBrush();
          return;
        }
      }

      const stNow = useEditorStore.getState();
      const customShortcuts = stNow.customShortcuts;
      const openDialogInDom = Boolean(document.querySelector('dialog[open], .modal-backdrop.open'));
      const hasOtherModalOpen = (exclude?: 'preferences' | 'shortcuts'): boolean =>
        Boolean(
          unsavedDialogRef.current ||
            bulkDropPlanRef.current ||
            corpusConflictModalRef.current ||
            corpusConfirmModalRef.current ||
            repairModalRef.current ||
            unrecoverableModalRef.current ||
            saveGuardModalRef.current ||
            batchRepairModalRef.current?.open ||
            stNow.exportOpen ||
            stNow.posterOpen ||
            stNow.aboutOpen ||
            (exclude !== 'shortcuts' && stNow.shortcutsOpen) ||
            (exclude !== 'preferences' && stNow.preferencesOpen) ||
            (exclude === 'preferences'
              ? !stNow.preferencesOpen && openDialogInDom
              : exclude === 'shortcuts'
                ? !stNow.shortcutsOpen && openDialogInDom
                : openDialogInDom)
        );
      const anyModalOpen = hasOtherModalOpen();
      const isEditingInput = isEditableTarget(e.target);

      // Never intercept standard text-editing combos (Mod+A/C/X/V/Z/Y, Alt/Mod+Arrow/Backspace/Delete/Home/End) inside inputs
      if (isEditingInput && isProtectedInputEditCombo(e)) {
        return;
      }

      // Preferences center toggle (Mod+,)
      if (matchesShortcut('preferences-modal', e)) {
        e.preventDefault();
        e.stopPropagation();
        if (!hasOtherModalOpen('preferences')) {
          stNow.setPreferencesOpen(!stNow.preferencesOpen);
        }
        return;
      }

      if (isDesktop) {
        // Block WebView2 / Edge browser chrome shortcuts
        if (
          e.key === 'F5' ||
          (ctrl && (lower === 'r' || lower === 'g' || lower === 'u')) ||
          (import.meta.env.PROD && (e.key === 'F12' || (ctrl && e.shiftKey && lower === 'i'))) ||
          (!isEditingInput &&
            e.altKey &&
            !e.shiftKey &&
            !ctrl &&
            (e.key === 'ArrowLeft' || e.key === 'ArrowRight'))
        ) {
          e.preventDefault();
          return;
        }
      }

      // Reclaim Mod+= / Mod++ / Mod+- / Mod+_ / Mod+0 for #sheet visual canvas zoom (synced with StatusBar 50%–200%)
      const isZoomIn =
        ctrl && !e.altKey && (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd');
      const isZoomOut =
        ctrl && !e.altKey && (e.key === '-' || e.key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract');
      const isZoomReset =
        ctrl && !e.altKey && !e.shiftKey && (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0');
      if (isZoomIn || isZoomOut || isZoomReset) {
        e.preventDefault();
        if (!anyModalOpen) {
          stNow.setCanvasScale(isZoomReset ? 1 : stepCanvasScale(stNow.canvasScale, isZoomIn ? 1 : -1));
        }
        return;
      }

      // Shortcuts modal (default: ? / Mod+/ / F1, or custom binding)
      if (!isEditingInput && matchesShortcut('shortcuts-modal', e, customShortcuts)) {
        e.preventDefault();
        e.stopPropagation();
        if (!hasOtherModalOpen('shortcuts')) {
          stNow.setShortcutsOpen(!stNow.shortcutsOpen);
        }
        return;
      }

      // Block global document/tab/bar shortcuts whenever a modal dialog is open
      if (anyModalOpen) {
        const isRecordingShortcut = Boolean(document.querySelector('.cust-key-btn.is-recording'));
        if (!isRecordingShortcut) {
          if (matchesShortcut('ipa-cycle', e, customShortcuts)) {
            e.preventDefault();
            e.stopPropagation();
            stNow.cycleIpaMode();
            return;
          }
          if (matchesShortcut('ipa-dock-toggle', e, customShortcuts)) {
            e.preventDefault();
            e.stopPropagation();
            if (!stNow.ipaDockOpen) {
              stNow.setIpaFloating(true);
              stNow.setIpaDockOpen(true);
            } else {
              stNow.setIpaDockOpen(false);
            }
            return;
          }
        }

        const isFixedGlobalShortcut =
          ctrl &&
          !e.altKey &&
          (lower === 't' ||
            lower === 'w' ||
            lower === 'o' ||
            lower === 's' ||
            lower === 'p' ||
            lower === 'b' ||
            lower === 'f' ||
            lower === 'h' ||
            (e.shiftKey && lower === 'e') ||
            e.key === 'Tab' ||
            (!e.shiftKey && /^[1-9]$/.test(e.key)));

        if (
          isFixedGlobalShortcut ||
          matchesAnyShortcut(
            MODAL_BLOCKED_GLOBAL_SHORTCUTS,
            e,
            customShortcuts,
            INPUT_ALLOWED_GLOBAL_SHORTCUTS
          )
        ) {
          e.preventDefault();
        }
        return;
      }

      // Corpus workflow shortcuts (active only when current tab is a folder project)
      const activeTabNow = stNow.tabs.find((t) => t.id === stNow.activeTabId);
      const isCorpusTab = Boolean(activeTabNow?.kind === 'corpus' && activeTabNow.corpus);
      if (isCorpusTab) {
        const corpusHandlers: ShortcutHandlerMap = {
          'corpus-done-next': () => {
            void handleCorpusMarkAndNext('done');
          },
          'corpus-doubt-next': () => {
            void handleCorpusMarkAndNext('doubt');
          },
          'corpus-trash-next': () => {
            void handleCorpusMarkAndNext('trash');
          },
          'corpus-replay': () => {
            handleCorpusReplay();
          },
          'corpus-prev': () => {
            void handleCorpusStep(-1);
          },
          'corpus-next': () => {
            void handleCorpusStep(1);
          }
        };
        if (
          dispatchRegisteredShortcut(e, corpusHandlers, {
            overrides: customShortcuts,
            inputAllowedIds: INPUT_ALLOWED_GLOBAL_SHORTCUTS
          })
        ) {
          return;
        }
        if (
          ctrl &&
          !e.altKey &&
          !e.shiftKey &&
          e.key === 'Enter' &&
          !document.querySelector('.ipa-popover.visible')
        ) {
          e.preventDefault();
          e.stopPropagation();
          void handleCorpusMarkAndNext('done');
          return;
        }
      }

      // Multi-tab shortcuts (capture phase prevents WebView2 from closing window on Ctrl+W)
      if (ctrl && !e.altKey) {
        if (!e.shiftKey && lower === 't') {
          e.preventDefault();
          handleNewTab();
          return;
        }
        if (!e.shiftKey && lower === 'w') {
          e.preventDefault();
          requestCloseTab(stNow.activeTabId);
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          if (stNow.tabs.length > 1) {
            const curIdx = stNow.tabs.findIndex((t) => t.id === stNow.activeTabId);
            const nextIdx = (curIdx + (e.shiftKey ? -1 : 1) + stNow.tabs.length) % stNow.tabs.length;
            handleSwitchTab(stNow.tabs[nextIdx].id);
          }
          return;
        }
        if (!e.shiftKey && /^[1-9]$/.test(e.key)) {
          e.preventDefault();
          const targetIdx = parseInt(e.key, 10) - 1;
          if (targetIdx >= 0 && targetIdx < stNow.tabs.length) {
            handleSwitchTab(stNow.tabs[targetIdx].id);
          }
          return;
        }
      }

      // Declarative global shortcuts (Find/Replace, File Open/Save, Export, Sidebar, VAD)
      const globalHandlers: ShortcutHandlerMap = {
        'find-open': () => stNow.openFindBar(false),
        'replace-open': () => stNow.openFindBar(true),
        'open-files': () => {
          void handleOpenTextGridPicker();
        },
        'open-audio': () => {
          void handleOpenAudioPicker();
        },
        'corpus-save-all': () => {
          if (!isCorpusTab || !activeTabNow) return false;
          void saveAllCorpusEntries(activeTabNow.id);
        },
        'save-as': () => {
          void handleExportAction('save-as');
        },
        'save-file': () => {
          void handleExportAction('save');
        },
        'export-figure': () => setExportOpen(true),
        'sidebar-toggle': () => stNow.setSidebarOpen(!stNow.sidebarOpen),
        'toggle-vad-panel': () => vadOpenFnRef.current({ toggle: true })
      };

      if (
        dispatchRegisteredShortcut(e, globalHandlers, {
          overrides: customShortcuts,
          inputAllowedIds: INPUT_ALLOWED_GLOBAL_SHORTCUTS
        })
      ) {
        return;
      }

      // VAD preview mode quick keys: Enter to apply (edit mode only), Space to audition active preview segment
      if (vadOpenRef.current && !isEditingInput && !ctrl && !e.altKey && !e.shiftKey) {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          if (stNow.mode === 'read') {
            const curParseErr =
              activeTabNow?.kind === 'corpus' && activeTabNow.corpus?.activeItemId
                ? activeTabNow.corpus.itemMap[activeTabNow.corpus.activeItemId]?.parseError
                : undefined;
            showToast(
              curParseErr
                ? '原标注文件解析损坏，已开启只读保护，禁止写入'
                : '当前为只读模式，请先按 E 切至编辑模式或点击面板「进入编辑并写入」',
              Boolean(curParseErr)
            );
            return;
          }
          void vadApplyRef.current();
          return;
        }
        if ((e.key === ' ' || e.code === 'Space') && vadActiveSegRef.current !== null) {
          e.preventDefault();
          e.stopPropagation();
          vadAuditionRef.current(vadActiveSegRef.current);
          return;
        }
      }
    };

    const onWheelCapture = (e: WheelEvent) => {
      if (!isDesktop || (!e.ctrlKey && !e.metaKey)) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('.export-preview-stage, #stage')) return;
      e.preventDefault();
    };

    window.addEventListener('keydown', onKeyDownCapture, { capture: true });
    if (isDesktop) {
      window.addEventListener('wheel', onWheelCapture, { capture: true, passive: false });
    }
    return () => {
      window.removeEventListener('keydown', onKeyDownCapture, { capture: true });
      if (isDesktop) {
        window.removeEventListener('wheel', onWheelCapture, { capture: true });
      }
    };
  }, [
    isDesktop,
    handleNewTab,
    requestCloseTab,
    handleSwitchTab,
    handleOpenTextGridPicker,
    handleOpenAudioPicker,
    handleExportAction,
    handleCorpusMarkAndNext,
    handleCorpusReplay,
    handleCorpusStep,
    saveAllCorpusEntries,
    setExportOpen,
    showToast
  ]);

  const activePendingRecovery = activeCorpus
    ? corpusPendingRecoveries[activeCorpus.projectId] ?? null
    : null;
  const activeBackupMap = activeCorpus ? corpusBackupTimes[activeCorpus.projectId] : undefined;
  const activeItemObj =
    activeCorpus && activeCorpus.activeItemId
      ? activeCorpus.itemMap[activeCorpus.activeItemId] ?? null
      : null;
  const activeItemBackupTime =
    activeItemObj && activeBackupMap ? activeBackupMap[activeItemObj.id] ?? null : null;
  const activeItemParseError = activeItemObj?.parseError ?? null;
  const effectiveRecoveryState = activeCorpus
    ? (activeItemObj?.recoveryState ?? activeRecoveryState)
    : activeRecoveryState;
  const recoveryFilename = activeCorpus && activeItemObj ? activeItemObj.tgRelPath : activeFilename;
  const recoveryBannerKey = effectiveRecoveryState
    ? `${activeTabId}::${activeCorpus?.activeItemId ?? ''}::${effectiveRecoveryState.originalBytesHash}`
    : '';
  const showParseRecoveryBanner = Boolean(
    effectiveRecoveryState &&
      !activeItemParseError &&
      !dismissedRecoveryBannerKeys.has(recoveryBannerKey)
  );
  const recoveryBannerQaCount = useMemo(() => {
    if (!showParseRecoveryBanner) return 0;
    return scanTextGridQa(activeTg).counts.total;
  }, [showParseRecoveryBanner, activeTg]);
  const firstOrphanRecovery = !activeCorpus && orphanRecoveryProjects.length > 0
    ? orphanRecoveryProjects[0]
    : null;

  const recoveryAnnouncement = useMemo(() => {
    const parts: string[] = [];
    if (activeCorpus && activePendingRecovery) {
      const updatedAt =
        activePendingRecovery.bundle.project?.updatedAt ??
        activePendingRecovery.bundle.drafts[activePendingRecovery.bundle.drafts.length - 1]
          ?.updatedAt ??
        0;
      parts.push(
        formatCorpusRecoveryAnnouncement({
          projectName: activeCorpus.projectName,
          draftCount: activePendingRecovery.bundle.drafts.length,
          updatedAt,
          externalModifiedCount: activePendingRecovery.externalModifiedCount,
          hasProjectMetaChanges: hasRecoveryMetaDelta(activePendingRecovery.bundle.project)
        })
      );
    } else if (firstOrphanRecovery) {
      parts.push(
        `检测到词表「${firstOrphanRecovery.projectName}」上次异常退出有 ${Math.max(1, firstOrphanRecovery.draftCount)} 条未保存草稿。`
      );
    }
    if (showParseRecoveryBanner && effectiveRecoveryState) {
      parts.push(formatParseRecoveryAnnouncement(recoveryFilename, effectiveRecoveryState));
    }
    return parts.join(' ');
  }, [
    activeCorpus,
    activePendingRecovery,
    firstOrphanRecovery,
    showParseRecoveryBanner,
    effectiveRecoveryState,
    recoveryFilename
  ]);

  const parseRecoveryBannerNode =
    showParseRecoveryBanner && effectiveRecoveryState ? (
      <ParseRecoveryBanner
        filename={recoveryFilename}
        recovery={effectiveRecoveryState}
        qaIssueCount={recoveryBannerQaCount}
        busy={repairModalBusy || saveGuardBusy}
        onOpenDetails={() => void handleOpenActiveRecoveryDetails()}
        onSwitchToEdit={
          effectiveRecoveryState.readOnlyInspect ? handleSwitchRecoveredToEdit : undefined
        }
        onSaveRepairedCopy={() => void handleSaveRepairedCopy(activeTabId)}
        onOpenQa={() => {
          const st = useEditorStore.getState();
          st.setSidebarTab('inspector');
          st.setSidebarOpen(true);
        }}
        onDismiss={() => {
          if (!recoveryBannerKey) return;
          setDismissedRecoveryBannerKeys((prev) => {
            const next = new Set(prev);
            next.add(recoveryBannerKey);
            return next;
          });
        }}
      />
    ) : null;

  return (
    <div
      id="app"
      onDragEnter={
        isDesktop
          ? undefined
          : (e) => {
              e.preventDefault();
              dragDepthRef.current++;
              setDropActive(true);
            }
      }
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={
        isDesktop
          ? undefined
          : (e) => {
              e.preventDefault();
              dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
              if (dragDepthRef.current === 0) setDropActive(false);
            }
      }
      onDrop={
        isDesktop
          ? (e) => e.preventDefault()
          : (e) => {
              e.preventDefault();
              dragDepthRef.current = 0;
              setDropActive(false);
              const entriesPromise = extractWebDropEntries(e.dataTransfer);
              void entriesPromise.then((entries) => {
                if (entries.length > 0) {
                  void processDropEntries(entries);
                }
              });
            }
      }
    >
      <RibbonContextProvider value={ribbonContextValue}>
        <Topbar
          onOpenTextGridPicker={() => void handleOpenTextGridPicker()}
          onOpenCorpusFolder={() => void handleOpenCorpusFolder()}
          onOpenAudioPicker={() => void handleOpenAudioPicker()}
          onLoadSample={(id) => void loadSample(id)}
          onExportAction={(kind) => void handleExportAction(kind)}
          onNewTab={handleNewTab}
          onSwitchTab={handleSwitchTab}
          onRequestCloseTab={requestCloseTab}
          unsavedDialogOpen={Boolean(unsavedDialog)}
          ctxTargetTabId={tabCtxMenu?.kind === 'tab' ? tabCtxMenu.tabId : null}
          onTabContextMenu={handleTabContextMenu}
          onTabStripBlankContextMenu={handleTabStripBlankContextMenu}
          onBatchConvertIpa={(dir) => void handleBatchConvertIpa(dir)}
          corpusCanPrev={activeCorpusNav?.canPrev}
          corpusCanNext={activeCorpusNav?.canNext}
          onCorpusPrev={activeCorpus ? () => void handleCorpusStep(-1) : undefined}
          onCorpusNext={activeCorpus ? () => void handleCorpusStep(1) : undefined}
          onToggleCorpusAutoPlay={activeCorpus ? handleToggleCorpusAutoPlay : undefined}
          onToggleCorpusAutoVad={activeCorpus ? handleToggleCorpusAutoVad : undefined}
          onCorpusSaveCurrent={activeCorpus ? () => void saveCurrentCorpusEntry(activeTabId) : undefined}
          onCorpusSaveAll={activeCorpus ? () => void saveAllCorpusEntries(activeTabId) : undefined}
          onToggleCorpusAutoSave={activeCorpus ? handleToggleCorpusAutoSave : undefined}
          corpusSaveProgress={corpusSaveProgress}
          onExportCorpusZip={activeCorpus ? () => void handleExportCorpusZip(activeTabId) : undefined}
          exportingCorpusZip={exportingCorpusZip}
        />
      </RibbonContextProvider>

      <div
        id="workspace-tabpanel"
        className="workspace-body"
        role="tabpanel"
        aria-labelledby={activeTabId ? `doc-tab-${activeTabId}` : undefined}
      >
        {activeCorpus && (
          <CorpusSidebar
            corpus={activeCorpus}
            isDirty={isDirty}
            corpusAutoSave={corpusAutoSave}
            unsavedItemIds={activeCorpus.unsavedItemIds}
            projectIndexDirty={activeCorpus.projectIndexDirty}
            recoveryDegraded={activeCorpus.recoveryDegraded}
            saveProgress={corpusSaveProgress}
            backupTimestamps={activeBackupMap}
            showStatusMarks={showCorpusStatusMarks}
            onSelectItem={(itemId) => void switchCorpusEntry(activeTabId, itemId, { autoFocus: true })}
            onChangeFilter={(patch) => useEditorStore.getState().setCorpusFilter(patch)}
            onToggleOpen={(open) => useEditorStore.getState().toggleCorpusSidebar(open)}
            onResizeWidth={(w) => useEditorStore.getState().setCorpusSidebarWidth(w)}
            onSetItemStatus={(itemId, status) => void handleCorpusSetItemStatus(itemId, status)}
            onSaveItem={
              activeCorpus.writable
                ? (itemId) => void saveCurrentCorpusEntry(activeTabId, { targetItemId: itemId })
                : undefined
            }
            onSaveAll={
              activeCorpus.writable ? () => void saveAllCorpusEntries(activeTabId) : undefined
            }
            onRevertItem={(itemId) => revertCorpusEntryToDisk(activeTabId, itemId)}
            onDiscardAllDrafts={() => discardAllCorpusDrafts(activeTabId)}
            onRestoreItemBackup={(itemId) => void restoreOriginalSnapshot(activeTabId, itemId)}
            onToggleAutoSave={activeCorpus.writable ? handleToggleCorpusAutoSave : undefined}
            canRevealItem={
              isDesktop &&
              !activeCorpus.rootKey.startsWith('sample:') &&
              !activeCorpus.rootKey.startsWith('plugin:')
            }
            onRevealItem={(itemId) => void handleCorpusRevealItem(itemId)}
            onCopyItemText={(text, label) => void handleCorpusCopyItemText(text, label)}
            onExportModifiedZip={
              !activeCorpus.writable ? () => void handleExportCorpusZip(activeTabId) : undefined
            }
            exportingZip={exportingCorpusZip}
            onOpenBatchRepair={() => void handleStartCorpusBatchScan(activeTabId)}
          />
        )}

        <div className="workspace-center">
          <div
            id="stage-wrap"
            style={{
              position: 'relative',
              flex: '1 1 auto',
              minWidth: 0,
              minHeight: 0,
              display: 'flex',
              overflow: 'hidden'
            }}
          >
            <ScoreStage
              ref={stageRef}
              audioBuffer={audioBuffer}
              onStartPlayback={handleStartPlayback}
              onTogglePlay={handleTogglePlay}
              onStopPlayback={handleStopPlayback}
              onQuickExportSvg={() => void quickExportImage('svg')}
              onQuickExportPng={() => void quickExportImage('png')}
              vadOverlay={vadOverlayState}
              vadBanner={vadStageBanner}
              onOpenVad={openVadPanel}
              onApplyVad={() => void handleApplyVad()}
              onCloseVad={closeVadPanel}
              onVadSegmentClick={handleVadCanvasSegmentClick}
              onBatchDeleteCorpusTier={
                activeCorpus && activeCorpus.items.length > 1
                  ? (ti) => void handleBatchDeleteCorpusTier(ti)
                  : undefined
              }
              onBatchInsertCorpusTier={
                activeCorpus && activeCorpus.items.length > 1
                  ? (opts) => void handleBatchInsertCorpusTier(opts)
                  : undefined
              }
              topBanner={
                activeCorpus ? (
                  <>
                    {activePendingRecovery && (
                      <CorpusRecoveryBanner
                        projectName={activeCorpus.projectName}
                        draftCount={activePendingRecovery.bundle.drafts.length}
                        updatedAt={
                          activePendingRecovery.bundle.project?.updatedAt ??
                          activePendingRecovery.bundle.drafts[
                            activePendingRecovery.bundle.drafts.length - 1
                          ]?.updatedAt ??
                          0
                        }
                        externalModifiedCount={activePendingRecovery.externalModifiedCount}
                        hasProjectMetaChanges={hasRecoveryMetaDelta(
                          activePendingRecovery.bundle.project
                        )}
                        busy={recoveryBusy}
                        onRestoreToDrafts={() => void handleRestoreRecoveryToDrafts(activeTabId)}
                        onExportRecoveryZip={
                          activePendingRecovery.bundle.drafts.length > 0
                            ? () => void handleExportRecoveryZip(activeTabId)
                            : undefined
                        }
                        onDiscardRecovery={() => void handleDiscardRecoveryDrafts(activeTabId)}
                      />
                    )}
                    {activeItemParseError && activeItemObj && (
                      <div
                        className="corpus-corrupt-banner"
                        role="alert"
                        aria-label="原 TextGrid 文件解析损坏保护"
                      >
                        <div className="corpus-recovery-main">
                          <span className="corpus-recovery-icon" aria-hidden="true">
                            <UiIcon name="warning" size={14} />
                          </span>
                          <div className="corpus-recovery-copy">
                            <div className="corpus-recovery-title">
                              原标注文件「{activeItemObj.tgRelPath}」解析失败，已进入只读保护模式
                            </div>
                            <div className="corpus-recovery-sub">
                              为防止空模板覆盖损坏原件，已禁止直接保存。错误详情：{activeItemParseError}
                            </div>
                          </div>
                        </div>
                        <div className="corpus-recovery-actions">
                          <button
                            type="button"
                            className="compact"
                            onClick={() => void handleExportAction('save-as')}
                          >
                            <span>另存为新文件</span>
                          </button>
                          <button
                            type="button"
                            className="compact primary"
                            onClick={() =>
                              void handleRebuildCorruptCorpusItem(activeTabId, activeItemObj.id)
                            }
                          >
                            <span>备份原件并按模板重建</span>
                          </button>
                        </div>
                      </div>
                    )}
                    {parseRecoveryBannerNode}
                    <CorpusNavBar
                      corpus={activeCorpus}
                      isDirty={isDirty}
                      corpusAutoSave={corpusAutoSave}
                      unsavedItemIds={activeCorpus.unsavedItemIds}
                      projectIndexDirty={activeCorpus.projectIndexDirty}
                      saveProgress={corpusSaveProgress}
                      activeItemBackupTime={activeItemBackupTime}
                      activeItemParseError={activeItemParseError}
                      showStatusMarks={showCorpusStatusMarks}
                      currentIndex={activeCorpusNav?.currentIndex}
                      totalCount={activeCorpusNav?.totalCount}
                      filteredCount={activeCorpusNav?.filteredCount}
                      hasActiveFilter={activeCorpusNav?.hasActiveFilter}
                      isOutsideFilter={activeCorpusNav?.isOutsideFilter}
                      canPrev={activeCorpusNav?.canPrev}
                      canNext={activeCorpusNav?.canNext}
                      onToggleSidebar={() => useEditorStore.getState().toggleCorpusSidebar()}
                      onPrev={() => void handleCorpusStep(-1)}
                      onNext={() => void handleCorpusStep(1)}
                      onSetStatus={(status) => void handleCorpusSetStatus(status)}
                      onSaveCurrent={() => void saveCurrentCorpusEntry(activeTabId)}
                      onSaveAll={() => void saveAllCorpusEntries(activeTabId)}
                      onRevertCurrent={
                        activeCorpus.activeItemId
                          ? () => revertCorpusEntryToDisk(activeTabId, activeCorpus.activeItemId!)
                          : undefined
                      }
                      onRestoreBackupCurrent={
                        activeCorpus.activeItemId && activeItemBackupTime
                          ? () => void restoreOriginalSnapshot(activeTabId, activeCorpus.activeItemId!)
                          : undefined
                      }
                      onExportModifiedZip={
                        !activeCorpus.writable
                          ? () => void handleExportCorpusZip(activeTabId)
                          : undefined
                      }
                      exportingZip={exportingCorpusZip}
                    />
                  </>
                ) : firstOrphanRecovery || parseRecoveryBannerNode ? (
                  <>
                    {firstOrphanRecovery && (
                      <div
                        className="corpus-recovery-banner"
                        role="region"
                        aria-label="检测到上次异常退出残留词表"
                      >
                        <div className="corpus-recovery-main">
                          <span className="corpus-recovery-icon" aria-hidden="true">
                            <UiIcon name="warning" size={14} />
                          </span>
                          <div className="corpus-recovery-copy">
                            <div className="corpus-recovery-title">
                              检测到词表「{firstOrphanRecovery.projectName}」上次异常退出有{' '}
                              {Math.max(1, firstOrphanRecovery.draftCount)} 条未保存草稿
                            </div>
                            <div className="corpus-recovery-sub">
                              目录：{firstOrphanRecovery.nativeDirPath}
                            </div>
                          </div>
                        </div>
                        <div className="corpus-recovery-actions">
                          <button
                            type="button"
                            className="compact primary"
                            onClick={() => {
                              const dirPath = firstOrphanRecovery.nativeDirPath;
                              if (!dirPath) return;
                              void (async () => {
                                const bridge = getPlatformBridge();
                                try {
                                  try {
                                    const adapter = await openTauriCorpusAdapter(bridge, dirPath);
                                    if (adapter) {
                                      await openCorpusWithAdapter(adapter, { rethrowOnError: true });
                                    }
                                  } catch {
                                    const confirmedDir = await bridge.openNativeDirectoryDialog({
                                      title: `确认原词表文件夹以恢复草稿（${firstOrphanRecovery.projectName}）`,
                                      defaultPath: dirPath
                                    });
                                    if (!confirmedDir) return;
                                    const fallbackAdapter = await openTauriCorpusAdapter(
                                      bridge,
                                      confirmedDir
                                    );
                                    if (fallbackAdapter) {
                                      await openCorpusWithAdapter(fallbackAdapter);
                                    }
                                  }
                                } catch (err) {
                                  showToast(`打开原目录失败：${String(err)}`, true);
                                }
                              })();
                            }}
                          >
                            <span>打开目录并恢复</span>
                          </button>
                          <button
                            type="button"
                            className="compact"
                            onClick={() =>
                              setOrphanRecoveryProjects((prev) =>
                                prev.filter((p) => p.projectKey !== firstOrphanRecovery.projectKey)
                              )
                            }
                          >
                            <span>暂不处理</span>
                          </button>
                        </div>
                      </div>
                    )}
                    {parseRecoveryBannerNode}
                  </>
                ) : undefined
              }
            />
            <FindReplaceBar />
          </div>

          <TransportBar
            onTogglePlay={handleTogglePlay}
            onStop={handleStopPlayback}
            onRateChange={handleRateChange}
            onVolumeChange={handleVolumeChange}
            onClearAudio={() => void clearAudio()}
            onOpenAudio={() => void handleOpenAudioPicker()}
          />

          <IpaDock onInsertSymbol={handleInsertIpaSymbol} />

          <LegendDock />
        </div>

        <RightSidebar
          ref={sidebarRef}
          audioBuffer={audioBuffer}
          onStartPlayback={handleStartPlayback}
          onOpenSplitModal={handleOpenSplitModal}
          onOpenAudioPicker={() => void handleOpenAudioPicker()}
          onClearAudio={() => void clearAudio()}
          onBatchConvertIpa={(dir) => void handleBatchConvertIpa(dir)}
          vadOpen={vadOpen}
          vadHeadBadge={vadHasAudio ? `${vadStats.keptCount} 段` : undefined}
          onCloseVad={closeVadPanel}
          vadPanel={
            vadOpen ? (
              <VadPanel
                hasAudio={vadHasAudio}
                tiers={vadTg.tiers}
                scopeMode={vadScopeMode}
                onScopeModeChange={handleVadScopeModeChange}
                hasPlayRange={Boolean(vadResolvedRange)}
                hasSelectedInterval={Boolean(vadResolvedInterval)}
                scopeSpan={vadScopeSpan}
                params={vadParams}
                onParamsChange={(next) => {
                  setVadParams(next);
                  setVadExcludedKeys(new Set());
                }}
                writeTarget={vadWriteTarget}
                onWriteTargetChange={setVadWriteTarget}
                labelConfig={vadLabelConfig}
                onLabelConfigChange={setVadLabelConfig}
                overwriteWarning={vadOverwriteWarning}
                snapZeroCrossing={vadSnapZeroCrossing}
                onSnapZeroCrossingChange={setVadSnapZeroCrossing}
                showProbabilityCurve={vadShowProbCurve}
                onShowProbabilityCurveChange={setVadShowProbCurve}
                segments={vadPreviewSegments}
                activeSegmentIndex={vadActiveSegIdx}
                onAuditionSegment={handleAuditionVadSegment}
                onToggleExcludeSegment={handleToggleExcludeVadSegment}
                onRestoreAllExcluded={() => setVadExcludedKeys(new Set())}
                onHoverSegment={setVadHoveredSegIdx}
                extracting={vadExtracting}
                extractProgress={vadExtractProgress}
                extractError={vadExtractError}
                extractIncomplete={vadExtractIncomplete}
                writeLockedReason={vadWriteLockedReason}
                onCancelExtract={() => {
                  vadAbortRef.current?.abort();
                  vadAbortRef.current = null;
                  setVadExtracting(false);
                  setVadExtractIncomplete(true);
                }}
                onOpenAudioPicker={() => void handleOpenAudioPicker()}
                onReset={handleResetVad}
                onApply={() => void handleApplyVad()}
                applying={vadApplying}
                isReadOnly={vadMode === 'read'}
              />
            ) : undefined
          }
        />
      </div>

      <StatusBar />

      <div
        id="recovery-live-region"
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {recoveryAnnouncement}
      </div>

      {exportOpen && (
        <Suspense fallback={null}>
          <ExportModal audioBuffer={audioBuffer} />
        </Suspense>
      )}

      {posterOpen && (
        <Suspense fallback={null}>
          <PosterModal audioBuffer={audioBuffer} />
        </Suspense>
      )}

      {aboutOpen && (
        <Suspense fallback={null}>
          <AboutModal />
        </Suspense>
      )}

      {shortcutsOpen && (
        <Suspense fallback={null}>
          <ShortcutsModal />
        </Suspense>
      )}

      {preferencesOpen && (
        <Suspense fallback={null}>
          <PreferencesModal />
        </Suspense>
      )}

      {splitModalState && (
        <Suspense fallback={null}>
          <SplitEqualModal
            state={splitModalState}
            hasAudio={Boolean(audioBuffer)}
            useAcoustic={smartSplitUseAcoustic}
            onToggleAcoustic={setSmartSplitUseAcoustic}
            onCancel={() => {
              setSplitModalState(null);
              splitModalOwnerRef.current = null;
            }}
            onConfirm={(payload) => void handleSplitModalConfirm(payload)}
          />
        </Suspense>
      )}

      <UnsavedDialog
        state={unsavedDialog}
        busy={unsavedBusy}
        onCancel={handleUnsavedCancel}
        onDiscard={handleUnsavedDiscard}
        onSave={() => void handleUnsavedSave()}
      />

      {bulkDropPlan && (
        <Suspense fallback={null}>
          <BulkDropModal
            plan={bulkDropPlan}
            busy={bulkDropBusy}
            onCancel={handleBulkDropCancel}
            onOpenAsCorpus={() => void handleBulkDropOpenAsCorpus()}
            onOpenSelected={(sel) => void handleBulkDropOpenSelected(sel)}
          />
        </Suspense>
      )}

      {corpusConflictModal && (
        <ModalShell
          open
          onClose={() => {
            if (!corpusConflictBusy) {
              setCorpusConflictModal(null);
            }
          }}
          ariaLabelledBy="corpus-conflict-title"
          closeOnBackdropClick={!corpusConflictBusy}
          closeOnEscape={!corpusConflictBusy}
        >
          <div className="modal-card corpus-confirm-modal-card">
            <div className="modal-head">
              <span id="corpus-conflict-title" className="modal-title">
                <UiIcon name="warning" size={14} />
                <span>外部文件修改冲突</span>
              </span>
              <button
                type="button"
                className="icon-btn compact"
                title="取消 (Esc)"
                aria-label="取消"
                disabled={corpusConflictBusy}
                onClick={() => setCorpusConflictModal(null)}
              >
                <CloseIcon />
              </button>
            </div>
            <div className="modal-body">
              <p className="corpus-confirm-desc">
                词条「<strong>{corpusConflictModal.itemLabel}</strong>」对应的磁盘原文件在打开后已被外部程序修改（或创建/删除）。为避免覆盖外部改动，请选择处理方式：
              </p>
              <div className="corpus-confirm-detail">{corpusConflictModal.tgRelPath}</div>
            </div>
            <div className="modal-foot">
              <button
                type="button"
                disabled={corpusConflictBusy}
                onClick={() => setCorpusConflictModal(null)}
              >
                取消
              </button>
              <div className="unsaved-foot-right">
                <button
                  type="button"
                  className="danger"
                  disabled={corpusConflictBusy}
                  onClick={() => void handleConflictReloadDisk()}
                >
                  放弃本地修改重载磁盘
                </button>
                <button
                  type="button"
                  disabled={corpusConflictBusy}
                  onClick={() => void handleConflictSaveCopy()}
                >
                  另存副本
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={corpusConflictBusy}
                  onClick={() => void handleConflictOverwrite()}
                >
                  {corpusConflictBusy ? '正在保存…' : '覆盖原文件'}
                </button>
              </div>
            </div>
          </div>
        </ModalShell>
      )}

      {corpusConfirmModal && (
        <ModalShell
          open
          onClose={() => {
            if (!corpusConfirmBusy) {
              setCorpusConfirmModal(null);
            }
          }}
          ariaLabelledBy="corpus-confirm-title"
          closeOnBackdropClick={!corpusConfirmBusy}
          closeOnEscape={!corpusConfirmBusy}
        >
          <div className="modal-card corpus-confirm-modal-card">
            <div className="modal-head">
              <span id="corpus-confirm-title" className="modal-title">
                <UiIcon name="warning" size={14} />
                <span>{corpusConfirmModal.title}</span>
              </span>
              <button
                type="button"
                className="icon-btn compact"
                title="取消 (Esc)"
                aria-label="取消"
                disabled={corpusConfirmBusy}
                onClick={() => setCorpusConfirmModal(null)}
              >
                <CloseIcon />
              </button>
            </div>
            <div className="modal-body">
              <p className="corpus-confirm-desc">{corpusConfirmModal.description}</p>
              {corpusConfirmModal.detail && (
                <div className="corpus-confirm-detail">{corpusConfirmModal.detail}</div>
              )}
            </div>
            <div className="modal-foot">
              <button
                type="button"
                disabled={corpusConfirmBusy}
                onClick={() => setCorpusConfirmModal(null)}
              >
                取消
              </button>
              <div className="unsaved-foot-right">
                <button
                  type="button"
                  className={corpusConfirmModal.confirmTone === 'danger' ? 'danger' : 'primary'}
                  disabled={corpusConfirmBusy}
                  onClick={() => {
                    const action = corpusConfirmModal.onConfirm;
                    setCorpusConfirmBusy(true);
                    void Promise.resolve(action()).finally(() => {
                      setCorpusConfirmBusy(false);
                      setCorpusConfirmModal(null);
                    });
                  }}
                >
                  {corpusConfirmBusy ? '处理中…' : corpusConfirmModal.confirmLabel}
                </button>
              </div>
            </div>
          </div>
        </ModalShell>
      )}

      {repairModal && (
        <Suspense fallback={null}>
          <OpenRepairModal
            open={Boolean(repairModal)}
            filename={repairModal?.filename ?? ''}
            outcome={repairModal?.outcome ?? null}
            dialogMode={repairModal?.dialogMode ?? 'open'}
            parseOptions={repairModal?.parseOptions}
            reparsing={repairModalReparsing}
            busy={repairModalBusy}
            onReparse={repairModal?.rawBytes ? handleRepairModalReparse : undefined}
            onOpenReadOnly={
              repairModal?.dialogMode === 'open' ? handleRepairModalOpenReadOnly : undefined
            }
            onApplyAndOpen={(opts) => void handleRepairModalApply(opts)}
            onSaveRepairedCopy={
              repairModal?.dialogMode === 'inspect' && repairModal.target.kind !== 'batch-item'
                ? () => {
                    const targetTabId = repairModal.target.tabId;
                    setRepairModal(null);
                    void handleSaveRepairedCopy(targetTabId);
                  }
                : undefined
            }
            onCopyText={handleCopyDiagnosticText}
            onCancel={handleRepairModalCancel}
          />
        </Suspense>
      )}

      {unrecoverableModal && (
        <Suspense fallback={null}>
          <UnrecoverableFileModal
            open={Boolean(unrecoverableModal)}
            filename={unrecoverableModal?.filename ?? ''}
            fileSizeBytes={unrecoverableModal?.fileSizeBytes}
            reason={unrecoverableModal?.reason ?? ''}
            rawHeadBytes={unrecoverableModal?.rawHeadBytes}
            onCopyText={handleCopyDiagnosticText}
            onClose={() => setUnrecoverableModal(null)}
          />
        </Suspense>
      )}

      <RecoverySaveGuardModal
        open={Boolean(saveGuardModal)}
        filename={saveGuardModal?.filename ?? ''}
        filePath={saveGuardModal?.filePath ?? null}
        recovery={saveGuardModal?.recovery ?? null}
        canBackupOverwrite={Boolean(saveGuardModal?.canBackupOverwrite)}
        busy={saveGuardBusy}
        onCancel={() => {
          const cur = saveGuardModalRef.current;
          setSaveGuardModal(null);
          cur?.resolveAction('cancel');
        }}
        onOverwriteDirect={() => {
          const cur = saveGuardModalRef.current;
          setSaveGuardModal(null);
          cur?.resolveAction('direct-overwrite');
        }}
        onBackupAndOverwrite={
          saveGuardModal?.canBackupOverwrite
            ? () => {
                const cur = saveGuardModalRef.current;
                setSaveGuardModal(null);
                cur?.resolveAction('backup-overwrite');
              }
            : undefined
        }
        onSaveAsCopy={() => {
          const cur = saveGuardModalRef.current;
          setSaveGuardModal(null);
          cur?.resolveAction('copy');
        }}
      />

      {batchRepairModal?.open && (
        <Suspense fallback={null}>
          <CorpusBatchRepairModal
            open={Boolean(batchRepairModal?.open)}
            corpusName={batchRepairModal?.corpusName ?? ''}
            phase={batchRepairModal?.phase ?? 'idle'}
            scanProgress={batchRepairModal?.scanProgress}
            repairProgress={batchRepairModal?.repairProgress}
            items={batchRepairModal?.items ?? []}
            backupDirLabel={batchRepairModal?.backupDirLabel}
            onClose={handleCloseBatchRepairModal}
            onRescan={
              batchRepairModal
                ? () => void handleStartCorpusBatchScan(batchRepairModal.tabId)
                : undefined
            }
            onInspectItem={(item) => void handleInspectBatchRepairItem(item)}
            onRepairSelected={(ids) => void handleRunCorpusBatchRepair(ids)}
            onExportMarkdownReport={(md) => {
              const name = `${batchRepairModal?.corpusName || 'corpus'}-repair-report.md`;
              triggerBlobDownload(new Blob([md], { type: 'text/markdown;charset=utf-8' }), name);
              showToast(`已导出修复报告：${name}`);
            }}
            onExportJsonReport={(json) => {
              const name = `${batchRepairModal?.corpusName || 'corpus'}-repair-report.json`;
              triggerBlobDownload(
                new Blob([json], { type: 'application/json;charset=utf-8' }),
                name
              );
              showToast(`已导出修复报告：${name}`);
            }}
          />
        </Suspense>
      )}

      <TabContextMenu
        request={tabCtxMenu}
        tabs={tabs}
        activeTabId={activeTabId}
        isDesktop={isDesktop}
        getCorpusNativeDirPath={getCorpusNativeDirPath}
        hasTabUnsaved={isTabUnsavedForMenu}
        onClose={() => setTabCtxMenu(null)}
        onSaveTab={(tabId) => void saveTabAsTextGrid(tabId)}
        onSaveTabAs={(tabId) => void saveTabAsNewFile(tabId)}
        onSaveCorpusAll={(tabId) => void saveAllCorpusEntries(tabId)}
        onExportCorpusZip={(tabId) => void handleExportCorpusZip(tabId)}
        onCloseTab={requestCloseTab}
        onCloseOtherTabs={handleCloseOtherTabs}
        onCloseRightTabs={handleCloseRightTabs}
        onCloseSavedTabs={handleCloseSavedTabs}
        onCloseAllTabs={handleCloseAllTabs}
        onCopyText={handleTabCopyText}
        onRevealPath={handleTabRevealPath}
        onNewTab={handleNewTab}
        onOpenTextGridPicker={() => void handleOpenTextGridPicker()}
        onOpenCorpusFolder={() => void handleOpenCorpusFolder()}
      />

      <GlobalContextMenu
        onOpenTextGridPicker={() => void handleOpenTextGridPicker()}
        onOpenAudioPicker={() => void handleOpenAudioPicker()}
      />

      <PluginModalHost />

      <GlobalPluginIpaIme />

      <Toast />

      {/* Drag-and-drop overlay */}
      <div className={`drop-overlay ${dropActive ? 'visible' : ''}`}>
        <div className="drop-box">
          松开即可打开 TextGrid、录音或词表文件夹（大批量文件将先确认再打开）
        </div>
      </div>

      {/* Hidden file inputs (Web / Single-File fallback) */}
      <input
        ref={tgInputRef}
        type="file"
        accept=".TextGrid,.textgrid,.Collection,.collection,.IntervalTier,.TextTier,.txt,.svg,.tgstyle.json,audio/*,.wav,.mp3,.ogg,.flac,.m4a"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.length) void openFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.length) void openFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={corpusDirInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.length) {
            const adapter = createWebFallbackCorpusAdapter(e.target.files);
            if (adapter) {
              void openCorpusWithAdapter(adapter);
            }
          }
          e.target.value = '';
        }}
      />
    </div>
  );
}

export default App;
