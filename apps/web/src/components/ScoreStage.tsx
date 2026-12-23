import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { createPortal } from 'react-dom';
import { getPlatformBridge, isTauriRuntime } from '../bridge/PlatformBridge';
import type { AcousticSnapPeak, TierKind } from '../bridge/types';
import type { BatchInsertPosition } from '../corpus/batchTierOps';
import {
  getCachedAcousticSnapPeaks,
  prefetchAcousticSnapPeaks
} from '../utils/acousticSnapClient';
import {
  computeFloatingDockPosition,
  formatInlineEditorLabel,
  formatPlayRangeAnnouncement,
  formatSelectionAnnouncement,
  type FloatingDockTarget
} from '../utils/a11yAnnouncements';
import {
  computeLayout,
  elasticXInBand,
  getTierScaleInBand,
  timeFromElasticX,
  timeFromLinearX,
  timeFromTierX,
  xForTierTime,
  type BandLayout,
  type BoxRect,
  type ScoreLayout
} from '../layout/computeLayout';
import {
  MONO_FONT_STACK,
  SANS_FONT_STACK,
  decodeTrigraphGlossSync,
  formatPraatDouble,
  getTrigraphCacheVersion,
  measurePx,
  prefetchTrigraphCache,
  primeTrigraphString
} from '../layout/richText';
import { buildStyleLegendItems } from '../style/resolveStyle';
import { svgEl } from '../layout/legendCore';
import {
  DEFAULT_BAND_OVERSCAN_PX,
  buildPlayheadGeometry,
  computeVisibleBandRange,
  fastElasticXInBand,
  findBandIndexForTime,
  renderDragPreviewOverlay,
  renderInteractiveOverlay,
  renderScoreSvg,
  renderTimePolyline,
  renderTimeSpanFocus,
  syncScoreSvgBandWindow,
  type BlockTierPreviewSlice,
  type DragPreviewState,
  type EdgeSnapVisual,
  type EditorSelection,
  type IntervalDragPreviewState,
  type MultiUnitPreviewBox,
  type VisibleBandRange
} from '../render/renderScoreSvg';
import type { VadOverlayState } from '../render/renderVadOverlay';
import { usePluginStore } from '../plugins';
import type { VadOpenOptions } from './sidebar/VadPanel';
import {
  getSnapCoordX,
  resolveDualEdgeSnap,
  resolveSnap,
  type SnapResult
} from '../interaction/snapEngine';
import {
  IS_MAC,
  SHORTCUT_GROUPS,
  formatKeyCombo,
  getEffectiveKeys,
  getEffectiveShortcutHint,
  isComposingEvent,
  isEditableTarget,
  isStageKeyboardScope,
  matchesKeyCombo,
  matchesShortcut,
  normalizeKeyCombo
} from '../shortcuts/registry';
import {
  DEFAULT_SPEC_OVERSCAN_BANDS,
  DEFAULT_SPEC_PLAYBACK_LOOKAHEAD_BANDS,
  computeSpectrogramCacheLimit,
  computeSpectrogramTargetWindow,
  createSpectrogramWindowScheduler,
  type MissingSpectrogramBandJob
} from '../render/spectrogramLoader';
import {
  clampCanvasScale,
  getElementRectScale,
  getLogicalViewportSize,
  getViewportZoom,
  stepCanvasScale
} from '../utils/uiScale';
import {
  canRedoTimeline,
  canUndoTimeline,
  formatDeltaTime,
  formatDurationLabel,
  formatQuote,
  formatTierLabel,
  formatTimeSec,
  formatTimeSpan,
  type HistoryTimeline
} from '../store/historyModel';
import {
  buildIntervalsFromCuts,
  getBoundaryBoundsForTier,
  useEditorStore,
  type SidebarTab
} from '../store/useEditorStore';
import { getPlaybackClock, subscribePlaybackClock } from '../store/playbackClock';
import { resolveF0RangeOverride } from '../utils/f0Range';
import {
  resolveSplitSourceText,
  splitTextByDelimiter,
  splitTextIntoChars
} from '../utils/intervalSplit';
import {
  estimateSplitSegmentsAcousticProfile,
  inferGranularityForTexts,
  inferSmartSplit,
  type AcousticSegmentClass,
  type SmartSplitCandidate,
  type SmartSplitGranularity
} from '../utils/smartSplit';
import {
  alignSplitBoundariesAcoustically,
  type CandidateSplitPeak,
  type PinnedCut
} from '../utils/acousticSplitClient';
import {
  computeSequentialRefill,
  detectPauseAfterTokenIndices,
  findIntervalRangeByBounds,
  selectIntervalReviewPeaks,
  syncReviewCutsWithIntervals
} from '../utils/textSlip';
import { formatAlignMicroFeedback } from '../utils/qaDiagnostics';
import {
  BLOCK_ALIGN_EPS,
  computeBlockSafeBounds,
  findAlignedBlock,
  remapInteriorBoundaries,
  remapTimestampInBlock,
  resolveBlockForBoundaryDrag,
  type AlignedBlock
} from '../utils/blockTransform';
import {
  analyzeMultiSelection,
  computeMultiSyncDeltaBounds,
  isIntervalInMultiSelection,
  resolveMultiBoundaryAction,
  type MultiSelectionUnit,
  type MultiSyncAction
} from '../utils/multiSelection';
import type { TextGrid } from '../bridge/types';
import { formatPlaybackRate, stepPlaybackRate } from '../audio/playbackRates';
import { resolveFullPlaybackBounds, resolveSeekPlaybackSpan } from '../audio/playbackRange';
import {
  bindFloatingOverlay,
  createVirtualPointReference,
  getOverlayPortalContainer,
  type FloatingOverlayPosition
} from '../utils/floatingPosition';
import { CloseIcon, SubmenuChevronIcon, UiIcon, type IconName } from './Icons';
import { FloatingActionBar } from './FloatingActionBar';
import { IpaImePopover, IpaModePill } from './IpaImePopover';
import { isIpaRelatedElement, useIpaIme } from './useIpaIme';
import {
  AcousticMicroLoupe,
  type AcousticMicroLoupeHandle,
  type MicroLoupeAnchor
} from './AcousticMicroLoupe';
import { SplitEqualModal, type SplitEqualDialogState } from './SplitEqualModal';

export interface ScoreStageHandle {
  insertIpaSymbol: (sym: string, isTieBar?: boolean) => void;
  pruneSpecCacheForSession: (sessionId: number) => void;
  flushInlineEdit: () => void;
}

export interface VadStageBannerInfo {
  keptCount: number;
  excludedCount: number;
  speechDurSec: number;
  ratioPct: number;
  extracting: boolean;
  extractIncomplete?: boolean;
  writeLockedReason?: string | null;
  isReadOnly: boolean;
}

interface ScoreStageProps {
  audioBuffer: AudioBuffer | null;
  onStartPlayback: (startT: number, endT: number, loopStartT?: number) => void;
  onTogglePlay: () => void;
  onStopPlayback: () => void;
  onQuickExportSvg: () => void;
  onQuickExportPng: () => void;
  topBanner?: React.ReactNode;
  vadOverlay?: VadOverlayState | null;
  vadBanner?: VadStageBannerInfo | null;
  onOpenVad?: (opts?: VadOpenOptions) => void;
  onApplyVad?: () => void;
  onCloseVad?: () => void;
  onVadSegmentClick?: (index: number, altKey: boolean) => void;
  onBatchDeleteCorpusTier?: (tierIndex: number) => void;
  onBatchInsertCorpusTier?: (opts: {
    kind: TierKind;
    position: BatchInsertPosition;
    anchorTierIndex?: number;
  }) => void;
  ref?: React.Ref<ScoreStageHandle>;
}

type InlineTarget =
  | { kind: 'interval'; tierIndex: number; itemIndex: number }
  | { kind: 'point'; tierIndex: number; itemIndex: number }
  | { kind: 'tier-name'; tierIndex: number };

interface ContextMenuItem {
  label?: string;
  title?: string;
  icon?: IconName;
  badge?: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  divider?: boolean;
  action?: () => void;
  children?: ContextMenuItem[];
}

const UNCERTAIN_CUT_THRESHOLD = 0.42;
const MAX_SPEC_CACHE_ENTRIES = 384;

function quantizeSpectrogramDpr(rawDpr: number): number {
  if (!Number.isFinite(rawDpr) || rawDpr <= 1.15) return 1.0;
  if (rawDpr <= 1.72) return 1.5;
  if (rawDpr <= 2.45) return 2.0;
  return 3.0;
}

function createRafDragCoalescer(run: (x: number, y: number) => void): {
  schedule: (x: number, y: number) => void;
  cancel: () => void;
} {
  let rafId: number | null = null;
  let pendingX = 0;
  let pendingY = 0;
  return {
    schedule(x: number, y: number) {
      pendingX = x;
      pendingY = y;
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        run(pendingX, pendingY);
      });
    },
    cancel() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }
  };
}

const PLAYHEAD_SVG_STATIC_STYLE: React.CSSProperties = {
  position: 'absolute',
  top: 0,
  left: 0,
  pointerEvents: 'none',
  zIndex: 15,
  overflow: 'visible',
  willChange: 'transform'
};

interface SmartSplitBarState {
  sessionId: number;
  originCursor: number;
  originEntryId: string;
  tierIndex: number;
  tierName: string;
  startItemIndex: number;
  currentCount: number;
  originalXmin: number;
  originalXmax: number;
  activeXmin: number;
  activeXmax: number;
  originalTokens: string[];
  originalSourceText: string;
  activeCandidate: SmartSplitCandidate;
  alternatives: SmartSplitCandidate[];
  usedAcoustic: boolean;
  useAcousticPref: boolean;
  cuts: number[];
  cutConfidences: number[];
  candidatePeaks: CandidateSplitPeak[];
  pinnedCutTimes: Map<number, number>;
  docVersionAtCommit: number;
  tabId: string;
  corpusEntryId: string | null;
  busy: boolean;
}

function getHistoryEntryKey(timeline: HistoryTimeline): string {
  if (timeline.cursor >= 0 && timeline.entries[timeline.cursor]) {
    return timeline.entries[timeline.cursor].id;
  }
  return '__baseline__';
}

function cloneSmartSplitBar(bar: SmartSplitBarState): SmartSplitBarState {
  return {
    ...bar,
    originalTokens: [...bar.originalTokens],
    cuts: [...bar.cuts],
    cutConfidences: [...bar.cutConfidences],
    candidatePeaks: bar.candidatePeaks.map((p) => ({ ...p })),
    pinnedCutTimes: new Map(bar.pinnedCutTimes),
    busy: false
  };
}

function collectPeerTexts(
  intervals: readonly { text: string }[],
  selfIndex: number,
  maxEachSide = 20
): string[] {
  const peers: string[] = [];
  let leftCount = 0;
  for (let idx = selfIndex - 1; idx >= 0 && leftCount < maxEachSide; idx--) {
    const t = intervals[idx]?.text.trim();
    if (t) {
      peers.push(t);
      leftCount++;
    }
  }
  let rightCount = 0;
  for (let idx = selfIndex + 1; idx < intervals.length && rightCount < maxEachSide; idx++) {
    const t = intervals[idx]?.text.trim();
    if (t) {
      peers.push(t);
      rightCount++;
    }
  }
  return peers;
}

function isSafeInputShortcutEvent(e: KeyboardEvent): boolean {
  return e.ctrlKey || e.metaKey || e.altKey || /^F([1-9]|1[0-9]|2[0-4])$/.test(e.key);
}

const CtxSubmenuPanel: React.FC<{
  anchorEl: HTMLElement | null;
  items: ContextMenuItem[];
  onSelectItem: (child: ContextMenuItem) => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}> = ({ anchorEl, items, onSelectItem, onMouseEnter, onMouseLeave }) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<FloatingOverlayPosition | null>(null);

  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!anchorEl || !el) {
      setPos(null);
      return;
    }
    return bindFloatingOverlay(anchorEl, el, setPos, {
      placement: 'right-start',
      offsetPx: -1,
      crossAxisOffsetPx: -4,
      padding: 8,
      shiftCrossAxis: true,
      flipAlignment: false
    });
  }, [anchorEl, items]);

  if (!anchorEl || typeof document === 'undefined') return null;

  const openLeft = Boolean(pos?.placement.startsWith('left'));

  return createPortal(
    <div
      ref={panelRef}
      className={`ctx-submenu-panel${openLeft ? ' open-left' : ''}`}
      role="menu"
      style={{
        left: pos ? pos.x : 0,
        top: pos ? pos.y : 0,
        ...(pos ? undefined : { visibility: 'hidden' })
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        (e.nativeEvent as MouseEvent & { __tgCtxHandled?: boolean }).__tgCtxHandled = true;
      }}
    >
      {items.map((child, cIdx) =>
        child.divider ? (
          <div key={`sub-div-${cIdx}`} className="menu-divider" />
        ) : (
          <button
            key={`${child.label}-${cIdx}`}
            type="button"
            role="menuitem"
            className={child.danger ? 'danger' : ''}
            title={child.title}
            disabled={child.disabled}
            onClick={() => onSelectItem(child)}
          >
            <span>{child.label}</span>
            {child.badge && <span className="ctx-sub-badge">{child.badge}</span>}
            {child.shortcut && <span className="shortcut">{child.shortcut}</span>}
          </button>
        )
      )}
    </div>,
    getOverlayPortalContainer(anchorEl)
  );
};

function snapToEdgeVisual(
  snap: SnapResult | null,
  coordSpace: 'linear' | 'elastic' = 'elastic'
): EdgeSnapVisual | null {
  return snap
    ? { x: getSnapCoordX(snap, coordSpace), linX: snap.linX, t: snap.t, label: snap.label }
    : null;
}

function continuousTimeFromBandX(
  band: BandLayout,
  tierIndex: number,
  x: number,
  fromSpec = false
): number {
  const avgSecPerPx =
    band.bandContentW > 0 && band.endT > band.startT
      ? (band.endT - band.startT) / band.bandContentW
      : 0.005;
  const clampSlope = (rawSlope: number) =>
    Number.isFinite(rawSlope) && rawSlope > 0
      ? Math.max(avgSecPerPx * 0.25, Math.min(avgSecPerPx * 2.5, rawSlope))
      : avgSecPerPx;

  const isLinear = fromSpec || getTierScaleInBand(band, tierIndex) === 'linear';
  if (isLinear) {
    const segs = band.linearSegs;
    if (!segs.length) return band.startT + (x - band.originX) * avgSecPerPx;
    const first = segs[0];
    if (x < first.x0) {
      const refSeg =
        segs.find((s) => !s.collapsed && s.x1 > s.x0 && s.t1 > s.t0) ??
        segs.find((s) => s.x1 > s.x0 && s.t1 > s.t0);
      const slope = clampSlope(refSeg ? (refSeg.t1 - refSeg.t0) / (refSeg.x1 - refSeg.x0) : avgSecPerPx);
      return first.t0 + (x - first.x0) * slope;
    }
    const last = segs[segs.length - 1];
    if (x > last.x1) {
      let refSeg: (typeof segs)[number] | undefined;
      for (let i = segs.length - 1; i >= 0; i--) {
        const s = segs[i];
        if (!s.collapsed && s.x1 > s.x0 && s.t1 > s.t0) {
          refSeg = s;
          break;
        }
      }
      if (!refSeg) {
        for (let i = segs.length - 1; i >= 0; i--) {
          const s = segs[i];
          if (s.x1 > s.x0 && s.t1 > s.t0) {
            refSeg = s;
            break;
          }
        }
      }
      const slope = clampSlope(refSeg ? (refSeg.t1 - refSeg.t0) / (refSeg.x1 - refSeg.x0) : avgSecPerPx);
      return last.t1 + (x - last.x1) * slope;
    }
    return timeFromLinearX(band, x);
  }

  const cols = band.spineCols;
  if (!cols.length) return band.startT + (x - band.originX) * avgSecPerPx;
  const firstCol = cols[0];
  if (x < firstCol.x) {
    let slope = avgSecPerPx;
    for (let i = 0; i < cols.length - 1; i++) {
      const dx = cols[i + 1].x - cols[i].x;
      const dt = cols[i + 1].t - cols[i].t;
      if (dx > 0.5 && dt > 0 && !band.linearSegs[i]?.collapsed) {
        slope = clampSlope(dt / dx);
        break;
      }
    }
    return firstCol.t + (x - firstCol.x) * slope;
  }
  const lastCol = cols[cols.length - 1];
  if (x > lastCol.x) {
    let slope = avgSecPerPx;
    for (let i = cols.length - 2; i >= 0; i--) {
      const dx = cols[i + 1].x - cols[i].x;
      const dt = cols[i + 1].t - cols[i].t;
      if (dx > 0.5 && dt > 0 && !band.linearSegs[i]?.collapsed) {
        slope = clampSlope(dt / dx);
        break;
      }
    }
    return lastCol.t + (x - lastCol.x) * slope;
  }
  return timeFromElasticX(band, x);
}

function resolveBandForTime(
  curLayout: ScoreLayout,
  t: number,
  preferredBand: BandLayout
): BandLayout {
  const pref = curLayout.bands[preferredBand.bandIndex] ?? curLayout.bands[0] ?? preferredBand;
  if (!curLayout.bands.length || !Number.isFinite(t)) return pref;
  if (t >= pref.startT - 1e-9 && t <= pref.endT + 1e-9) return pref;
  for (const b of curLayout.bands) {
    if (t >= b.startT - 1e-9 && t <= b.endT + 1e-9) return b;
  }
  return t < curLayout.bands[0].startT
    ? curLayout.bands[0]
    : curLayout.bands[curLayout.bands.length - 1];
}

function resolveBandForSpan(
  curLayout: ScoreLayout,
  t0: number,
  t1: number,
  preferredBand: BandLayout
): BandLayout {
  const pref = curLayout.bands[preferredBand.bandIndex] ?? curLayout.bands[0] ?? preferredBand;
  if (!curLayout.bands.length) return pref;
  if (t1 >= pref.startT - 1e-9 && t0 <= pref.endT + 1e-9) return pref;
  return resolveBandForTime(curLayout, (t0 + t1) * 0.5, pref);
}

function resolveSingleEdgeInputBand(
  curLayout: ScoreLayout,
  y: number,
  originBand: BandLayout,
  minAllowed: number,
  maxAllowed: number,
  fromSpec: boolean
): { inputBand: BandLayout; isOriginBand: boolean } {
  const orig = curLayout.bands[originBand.bandIndex] ?? curLayout.bands[0] ?? originBand;
  const spansMultipleBands =
    curLayout.bands.length > 1 &&
    (minAllowed < orig.startT - 1e-6 || maxAllowed > orig.endT + 1e-6);
  if (spansMultipleBands) {
    for (const b of curLayout.bands) {
      if (b.bandIndex === orig.bandIndex) continue;
      if (b.endT <= minAllowed + 1e-6 || b.startT >= maxAllowed - 1e-6) continue;
      const inZone = fromSpec
        ? y >= b.linearY + 4 && y <= b.linearY + b.linearH - 4
        : y >= b.tiersTopY + 4 && y <= b.tiersBottomY - 4;
      if (inZone) {
        return { inputBand: b, isOriginBand: false };
      }
    }
  }
  return { inputBand: orig, isOriginBand: true };
}

function resolveBandAtY(curLayout: ScoreLayout, y: number, fallbackBand: BandLayout): BandLayout {
  for (const b of curLayout.bands) {
    if (y >= b.linearY - 12 && y <= b.tiersBottomY + 12) return b;
  }
  let best = curLayout.bands[fallbackBand.bandIndex] ?? curLayout.bands[0] ?? fallbackBand;
  let bestDist = Infinity;
  for (const b of curLayout.bands) {
    const cy = (b.linearY + b.tiersBottomY) * 0.5;
    const d = Math.abs(y - cy);
    if (d < bestDist) {
      bestDist = d;
      best = b;
    }
  }
  return best;
}

function isSpaceReboundToOtherAction(
  mode: 'read' | 'edit',
  overrides?: Record<string, string[]>
): boolean {
  if (!overrides) return false;
  for (const group of SHORTCUT_GROUPS) {
    for (const entry of group.entries) {
      if (entry.id === 'play-toggle' || entry.rebindable === false) continue;
      const scope = entry.scope ?? 'all';
      if (mode === 'read' && scope === 'edit') continue;
      if (mode === 'edit' && scope === 'read') continue;
      const effKeys = getEffectiveKeys(entry.id, overrides);
      if (effKeys.some((k) => normalizeKeyCombo(k) === 'Space')) {
        return true;
      }
    }
  }
  return false;
}

function matchesAltVariantOfShortcut(
  id: string,
  e: KeyboardEvent,
  overrides?: Record<string, string[]>
): boolean {
  if (!e.altKey) return false;
  const keys = getEffectiveKeys(id, overrides);
  for (const k of keys) {
    const norm = normalizeKeyCombo(k);
    if (!norm || norm.startsWith('Alt+') || norm.includes('+Alt+')) continue;
    if (matchesKeyCombo(`Alt+${norm}`, e)) return true;
  }
  return false;
}

function resolvePhysicalBaseKey(ev: KeyboardEvent): string {
  const code = ev.code || '';
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];
  return normalizeKeyCombo(ev.key || '');
}

function matchesZeroCrossingHoldDown(
  ev: KeyboardEvent,
  isDragging: boolean,
  overrides?: Record<string, string[]>
): boolean {
  const effKeys = getEffectiveKeys('snap-zero-crossing', overrides);
  if (effKeys.length === 0) return false;
  if (matchesShortcut('snap-zero-crossing', ev, overrides)) return true;
  if (!isDragging) return false;
  const baseKey = resolvePhysicalBaseKey(ev);
  if (!baseKey) return false;
  for (const k of effKeys) {
    const norm = normalizeKeyCombo(k);
    if (!norm) continue;
    if (!norm.includes('+') && norm === baseKey) {
      return true;
    }
  }
  return false;
}

function matchesZeroCrossingHoldUp(
  ev: KeyboardEvent,
  overrides?: Record<string, string[]>
): boolean {
  const effKeys = getEffectiveKeys('snap-zero-crossing', overrides);
  if (effKeys.length === 0) return true;
  const baseKey = resolvePhysicalBaseKey(ev);
  for (const k of effKeys) {
    const norm = normalizeKeyCombo(k);
    if (!norm) continue;
    const parts = norm.split('+');
    const mainKey = parts[parts.length - 1];
    if (baseKey && mainKey === baseKey) return true;
    if (parts.includes('Alt') && ev.key === 'Alt') return true;
    if (parts.includes('Shift') && ev.key === 'Shift') return true;
    if (parts.includes('Mod') && (ev.key === 'Control' || ev.key === 'Meta')) return true;
  }
  return false;
}

function createZeroCrossingDragGate(retrigger: (cx: number, cy: number) => void) {
  let inFlight = false;
  let pending: { cx: number; cy: number } | null = null;
  let cancelled = false;

  return {
    isInFlight: () => inFlight,
    queueLatest: (cx: number, cy: number) => {
      if (!cancelled) {
        pending = { cx, cy };
      }
    },
    clearPending: () => {
      pending = null;
    },
    cancel: () => {
      cancelled = true;
      pending = null;
    },
    run: async (sessionId: number, targetT: number, windowSec: number): Promise<number | null> => {
      if (cancelled) return null;
      inFlight = true;
      try {
        const zt = await getPlatformBridge().findZeroCrossing(sessionId, targetT, windowSec);
        if (cancelled) return null;
        return zt;
      } catch {
        return null;
      } finally {
        inFlight = false;
        if (!cancelled && pending) {
          const next = pending;
          pending = null;
          queueMicrotask(() => {
            if (!cancelled && !inFlight) {
              retrigger(next.cx, next.cy);
            }
          });
        }
      }
    }
  };
}

function resolveSmartSplitBarTierIndex(
  tg: TextGrid,
  bar: Pick<
    SmartSplitBarState,
    | 'tierIndex'
    | 'tierName'
    | 'originalXmin'
    | 'originalXmax'
    | 'activeXmin'
    | 'activeXmax'
    | 'cuts'
    | 'cutConfidences'
    | 'pinnedCutTimes'
  >
): number {
  const direct = tg.tiers[bar.tierIndex];
  if (direct && direct.kind === 'intervalTier' && direct.name === bar.tierName) {
    return bar.tierIndex;
  }
  const matches: number[] = [];
  for (let ti = 0; ti < tg.tiers.length; ti++) {
    const t = tg.tiers[ti];
    if (t.kind !== 'intervalTier' || t.name !== bar.tierName) continue;
    const synced = syncReviewCutsWithIntervals(t.intervals, {
      originalXmin: bar.originalXmin,
      originalXmax: bar.originalXmax,
      activeXmin: bar.activeXmin,
      activeXmax: bar.activeXmax,
      prevCuts: bar.cuts,
      prevConfidences: bar.cutConfidences,
      prevPinnedCutTimes: bar.pinnedCutTimes
    });
    if (synced) matches.push(ti);
  }
  return matches.length === 1 ? matches[0] : -1;
}

function getTargetIntervalTierIndex(
  tg: TextGrid,
  selection: EditorSelection,
  lastActiveTierIndex: number,
  hiddenTierIndices: number[],
  fallbackFinest = -1
): number {
  const hiddenSet = new Set(hiddenTierIndices);
  if (
    selection &&
    'tierIndex' in selection &&
    !hiddenSet.has(selection.tierIndex) &&
    tg.tiers[selection.tierIndex]?.kind === 'intervalTier'
  ) {
    return selection.tierIndex;
  }
  if (
    !hiddenSet.has(lastActiveTierIndex) &&
    tg.tiers[lastActiveTierIndex]?.kind === 'intervalTier'
  ) {
    return lastActiveTierIndex;
  }
  if (
    fallbackFinest >= 0 &&
    !hiddenSet.has(fallbackFinest) &&
    tg.tiers[fallbackFinest]?.kind === 'intervalTier'
  ) {
    return fallbackFinest;
  }
  for (let i = 0; i < tg.tiers.length; i++) {
    if (tg.tiers[i].kind === 'intervalTier' && !hiddenSet.has(i)) return i;
  }
  return -1;
}

function getTargetTextTierIndex(
  tg: TextGrid,
  selection: EditorSelection,
  lastActiveTierIndex: number,
  hiddenTierIndices: number[]
): number {
  const hiddenSet = new Set(hiddenTierIndices);
  if (
    selection &&
    'tierIndex' in selection &&
    !hiddenSet.has(selection.tierIndex) &&
    tg.tiers[selection.tierIndex]?.kind === 'textTier'
  ) {
    return selection.tierIndex;
  }
  if (
    !hiddenSet.has(lastActiveTierIndex) &&
    tg.tiers[lastActiveTierIndex]?.kind === 'textTier'
  ) {
    return lastActiveTierIndex;
  }
  for (let i = 0; i < tg.tiers.length; i++) {
    if (tg.tiers[i].kind === 'textTier' && !hiddenSet.has(i)) return i;
  }
  return -1;
}

function getSelectionAnchor(
  layout: ScoreLayout | null,
  sel: EditorSelection
): { rect: BoxRect; band: BandLayout } | null {
  if (!sel || !layout) return null;
  const search = (restrictBand: boolean): { rect: BoxRect; band: BandLayout } | null => {
    for (const band of layout.bands) {
      if (restrictBand && sel.bandIndex !== undefined && band.bandIndex !== sel.bandIndex) continue;
      if (sel.kind === 'interval') {
        const tl = band.tiersLayout[sel.tierIndex];
        if (!tl) continue;
        for (const vi of tl.visibleIvs || []) {
          if (vi.iv.origIdx === sel.itemIndex) {
            return {
              rect: {
                x: vi.x0,
                y: tl.y + (tl.laneOffsets?.[vi.iv.lane] || 0),
                w: vi.w,
                h: tl.laneHeights?.[vi.iv.lane] || tl.h
              },
              band
            };
          }
        }
        for (const vz of tl.visibleZeros || []) {
          if (vz.iv.origIdx === sel.itemIndex) {
            return { rect: { x: vz.x - 10, y: tl.y, w: 20, h: tl.h }, band };
          }
        }
      } else if (sel.kind === 'point') {
        const tl = band.tiersLayout[sel.tierIndex];
        if (!tl || tl.wireY === undefined) continue;
        for (const vp of tl.visiblePts || []) {
          if (vp.pt.origIdx === sel.itemIndex) {
            const boxH =
              vp.rich && tl.levelY ? tl.levelY[vp.level] + vp.boxH - (tl.wireY - tl.y) : 12;
            const x = vp.rich ? vp.bx : vp.x - 12;
            return {
              rect: { x, y: tl.wireY - 6, w: Math.max(24, vp.boxW), h: Math.max(18, boxH + 6) },
              band
            };
          }
        }
      } else if (sel.kind === 'boundary') {
        const tl = band.tiersLayout[sel.tierIndex];
        if (!tl || sel.time < band.startT || sel.time > band.endT) continue;
        const bx = xForTierTime(band, sel.tierIndex, sel.time);
        return {
          rect: { x: bx - 4, y: tl.y, w: 8, h: tl.h },
          band
        };
      } else if (sel.kind === 'spine') {
        if (sel.time < band.startT || sel.time > band.endT) continue;
        const idx = layout.tToIdx.get(sel.time);
        const x =
          idx !== undefined && idx >= band.startIdx && idx <= band.endIdx
            ? band.spineCols[idx - band.startIdx].x
            : elasticXInBand(band, sel.time);
        const spineAnchorY = band.tickSpineBotY ?? band.tiersTopY;
        return { rect: { x: x - 6, y: spineAnchorY - 24, w: 12, h: 24 }, band };
      } else if (sel.kind === 'tier') {
        const tl = band.tiersLayout[sel.tierIndex];
        if (tl) return { rect: tl.headerBox, band };
      }
    }
    return null;
  };
  return search(true) || search(false);
}

function getSelectionAnchorRect(layout: ScoreLayout | null, sel: EditorSelection): BoxRect | null {
  return getSelectionAnchor(layout, sel)?.rect ?? null;
}

function getBoundaryDragBounds(
  tg: TextGrid,
  tierIndex: number,
  oldT: number,
  shared: boolean,
  hiddenTierIndices: number[] = []
): { minAllowed: number; maxAllowed: number } {
  let minAllowed = -Infinity;
  let maxAllowed = Infinity;
  if (shared) {
    const SPINE_TOL = 1e-4;
    const hiddenSet = new Set(hiddenTierIndices);
    const allHidden = tg.tiers.length > 0 && tg.tiers.every((_, i) => hiddenSet.has(i));
    for (let ti = 0; ti < tg.tiers.length; ti++) {
      if (!allHidden && hiddenSet.has(ti) && ti !== tierIndex) continue;
      const t = tg.tiers[ti];
      if (t.kind !== 'intervalTier' || t.intervals.length === 0) continue;
      const firstIv = t.intervals[0];
      const lastIv = t.intervals[t.intervals.length - 1];
      if (Math.abs(oldT - t.xmin) <= SPINE_TOL) {
        if (
          firstIv &&
          Math.abs(firstIv.xmin - t.xmin) <= SPINE_TOL &&
          firstIv.text.trim() !== ''
        ) {
          minAllowed = Math.max(minAllowed, t.xmin);
          maxAllowed = Math.min(maxAllowed, firstIv.xmax - 1e-6);
        }
        continue;
      }
      if (Math.abs(oldT - t.xmax) <= SPINE_TOL) {
        if (
          lastIv &&
          Math.abs(lastIv.xmax - t.xmax) <= SPINE_TOL &&
          lastIv.text.trim() !== ''
        ) {
          minAllowed = Math.max(minAllowed, lastIv.xmin + 1e-6);
          maxAllowed = Math.min(maxAllowed, t.xmax);
        }
        continue;
      }
      for (const iv of t.intervals) {
        if (iv.xmax <= iv.xmin) continue;
        const dMin = Math.abs(iv.xmin - oldT);
        const dMax = Math.abs(iv.xmax - oldT);
        if (dMax <= SPINE_TOL && dMax <= dMin) {
          minAllowed = Math.max(minAllowed, iv.xmin + 1e-6);
        }
        if (dMin <= SPINE_TOL && dMin < dMax) {
          maxAllowed = Math.min(maxAllowed, iv.xmax - 1e-6);
        }
      }
    }
  } else {
    const tier = tg.tiers[tierIndex];
    if (tier) {
      const b = getBoundaryBoundsForTier(tier, oldT);
      minAllowed = b.minAllowed;
      maxAllowed = b.maxAllowed;
    }
  }
  return { minAllowed, maxAllowed };
}

function findNearbySpecBoundary(
  tg: TextGrid,
  selection: EditorSelection,
  lastActiveTierIndex: number,
  band: BandLayout,
  xPx: number,
  hiddenTierIndices: number[] = [],
  tolPx = 6
): { tierIndex: number; tierName: string; time: number; x: number } | null {
  const hiddenSet = new Set(hiddenTierIndices);
  const allHidden = tg.tiers.length > 0 && tg.tiers.every((_, i) => hiddenSet.has(i));
  const isVisible = (ti: number) => allHidden || !hiddenSet.has(ti);

  const candidates: number[] = [];
  if (
    selection &&
    'tierIndex' in selection &&
    tg.tiers[selection.tierIndex]?.kind === 'intervalTier' &&
    isVisible(selection.tierIndex)
  ) {
    candidates.push(selection.tierIndex);
  }
  if (
    tg.tiers[lastActiveTierIndex]?.kind === 'intervalTier' &&
    isVisible(lastActiveTierIndex) &&
    !candidates.includes(lastActiveTierIndex)
  ) {
    candidates.push(lastActiveTierIndex);
  }
  if (
    band.finestIntervalTierIdx >= 0 &&
    isVisible(band.finestIntervalTierIdx) &&
    !candidates.includes(band.finestIntervalTierIdx)
  ) {
    candidates.push(band.finestIntervalTierIdx);
  }
  tg.tiers.forEach((t, idx) => {
    if (t.kind === 'intervalTier' && isVisible(idx) && !candidates.includes(idx)) {
      candidates.push(idx);
    }
  });

  for (const ti of candidates) {
    const tier = tg.tiers[ti];
    const lastIdx = tier.intervals.length - 1;
    for (let ii = 0; ii < tier.intervals.length; ii++) {
      const iv = tier.intervals[ii];
      const edges: Array<{ bt: number; isOuterStart: boolean; isOuterEnd: boolean }> = [
        { bt: iv.xmin, isOuterStart: ii === 0 && Math.abs(iv.xmin - tier.xmin) <= 1e-9, isOuterEnd: false },
        { bt: iv.xmax, isOuterStart: false, isOuterEnd: ii === lastIdx && Math.abs(iv.xmax - tier.xmax) <= 1e-9 }
      ];
      for (const { bt, isOuterStart, isOuterEnd } of edges) {
        if (!Number.isFinite(bt) || bt < band.startT || bt > band.endT) {
          continue;
        }
        const isInterior = bt > tier.xmin + 1e-9 && bt < tier.xmax - 1e-9;
        const isGrabbableOuter = (isOuterStart || isOuterEnd) && iv.text.trim() !== '';
        if (!isInterior && !isGrabbableOuter) {
          continue;
        }
        const bx = band.linearXForTime(bt);
        if (Math.abs(bx - xPx) <= tolPx) {
          return { tierIndex: ti, tierName: tier.name || `层 ${ti + 1}`, time: bt, x: bx };
        }
      }
    }
  }
  return null;
}

/**
 * Only hits boundaries belonging to the currently selected interval(s), boundary,
 * shared spine, or multi-selection. Unselected boundaries on the spectrogram are
 * ignored so normal drag-to-audition never accidentally moves dense phoneme edges.
 */
function findNearbySelectedSpecBoundary(
  tg: TextGrid,
  selection: EditorSelection,
  multiSelection: readonly { tierIndex: number; itemIndex: number }[],
  band: BandLayout,
  xPx: number,
  hiddenTierIndices: number[] = [],
  tolPx = 6
): { tierIndex: number; tierName: string; time: number; x: number; isSpine: boolean } | null {
  const hiddenSet = new Set(hiddenTierIndices);
  const allHidden = tg.tiers.length > 0 && tg.tiers.every((_, i) => hiddenSet.has(i));
  const isVisible = (ti: number) => allHidden || !hiddenSet.has(ti);

  let best: { tierIndex: number; tierName: string; time: number; x: number; isSpine: boolean } | null = null;
  let bestDist = tolPx + 0.001;

  const tryCandidate = (
    ti: number,
    bt: number,
    isGrabbableOuter: boolean,
    isSpine = false
  ) => {
    const tier = tg.tiers[ti];
    if (!tier || tier.kind !== 'intervalTier' || !isVisible(ti)) return;
    if (!Number.isFinite(bt) || bt < band.startT || bt > band.endT) return;
    const isInterior = bt > tier.xmin + 1e-9 && bt < tier.xmax - 1e-9;
    if (!isInterior && !isGrabbableOuter) return;
    const bx = band.linearXForTime(bt);
    const dist = Math.abs(bx - xPx);
    if (dist < bestDist) {
      bestDist = dist;
      best = {
        tierIndex: ti,
        tierName: tier.name || `层 ${ti + 1}`,
        time: bt,
        x: bx,
        isSpine
      };
    }
  };

  const tryIntervalEdges = (ti: number, ii: number) => {
    const tier = tg.tiers[ti];
    if (!tier || tier.kind !== 'intervalTier' || !isVisible(ti)) return;
    const iv = tier.intervals[ii];
    if (!iv) return;
    const lastIdx = tier.intervals.length - 1;
    const isOuterStart = ii === 0 && Math.abs(iv.xmin - tier.xmin) <= 1e-9;
    const isOuterEnd = ii === lastIdx && Math.abs(iv.xmax - tier.xmax) <= 1e-9;
    const nonEmpty = iv.text.trim() !== '';
    tryCandidate(ti, iv.xmin, isOuterStart && nonEmpty);
    tryCandidate(ti, iv.xmax, isOuterEnd && nonEmpty);
  };

  if (multiSelection.length >= 2) {
    for (const ref of multiSelection) {
      tryIntervalEdges(ref.tierIndex, ref.itemIndex);
    }
    return best;
  }

  if (!selection) return null;

  if (selection.kind === 'interval') {
    tryIntervalEdges(selection.tierIndex, selection.itemIndex);
    return best;
  }

  if (selection.kind === 'boundary') {
    const tier = tg.tiers[selection.tierIndex];
    if (!tier || tier.kind !== 'intervalTier') return null;
    const bt = selection.time;
    const firstIv = tier.intervals[0];
    const lastIv = tier.intervals[tier.intervals.length - 1];
    const isGrabbableOuter =
      (Boolean(firstIv && Math.abs(bt - tier.xmin) <= 1e-9 && firstIv.text.trim() !== '')) ||
      (Boolean(lastIv && Math.abs(bt - tier.xmax) <= 1e-9 && lastIv.text.trim() !== ''));
    tryCandidate(selection.tierIndex, bt, isGrabbableOuter);
    return best;
  }

  if (selection.kind === 'spine') {
    const bt = selection.time;
    for (let ti = 0; ti < tg.tiers.length; ti++) {
      const tier = tg.tiers[ti];
      if (!tier || tier.kind !== 'intervalTier' || !isVisible(ti)) continue;
      const hasBnd = tier.intervals.some(
        (iv) => Math.abs(iv.xmin - bt) <= 1e-7 || Math.abs(iv.xmax - bt) <= 1e-7
      );
      if (hasBnd) {
        tryCandidate(ti, bt, false, true);
        if (best) break;
      }
    }
    return best;
  }

  return null;
}

export function ScoreStage({
  audioBuffer,
  onStartPlayback,
  onTogglePlay,
  onStopPlayback,
  topBanner,
  vadOverlay,
  vadBanner,
  onOpenVad,
  onApplyVad,
  onCloseVad,
  onVadSegmentClick,
  onBatchDeleteCorpusTier,
  onBatchInsertCorpusTier,
  ref
}: ScoreStageProps) {
    const tabs = useEditorStore((s) => s.tabs);
    const tg = useEditorStore((s) => s.tg);
    const activeTabId = useEditorStore((s) => s.activeTabId);
    const activeCorpusItemCount = useMemo(() => {
      const cur = tabs.find((t) => t.id === activeTabId);
      return cur?.kind === 'corpus' && cur.corpus ? cur.corpus.items.length : 0;
    }, [tabs, activeTabId]);
    const corpusActiveEntryId = useEditorStore((s) => s.corpusActiveEntryId);
    const collectionActiveIdx = useEditorStore((s) => s.collectionActiveIdx);
    const corpusSwitching = useEditorStore((s) => s.corpusSwitching);
    const audioLoading = useEditorStore((s) => s.audioLoading);
    const pendingAutoEditTarget = useEditorStore((s) => s.pendingAutoEditTarget);
    const clearPendingAutoEditTarget = useEditorStore((s) => s.clearPendingAutoEditTarget);
    const docVersion = useEditorStore((s) => s.docVersion);
    const mode = useEditorStore((s) => s.mode);
    const setMode = useEditorStore((s) => s.setMode);
    const wrapMode = useEditorStore((s) => s.wrapMode);
    const setWrapMode = useEditorStore((s) => s.setWrapMode);
    const scaleMode = useEditorStore((s) => s.scaleMode);
    const setScaleMode = useEditorStore((s) => s.setScaleMode);
    const tierScaleOverrides = useEditorStore((s) => s.tierScaleOverrides);
    const setTierScaleMode = useEditorStore((s) => s.setTierScaleMode);
    const applySmartMixedScale = useEditorStore((s) => s.applySmartMixedScale);
    const groupLinearTiersOnTop = useEditorStore((s) => s.groupLinearTiersOnTop);
    const tickPrecision = useEditorStore((s) => s.tickPrecision);
    const tickFixedDecimals = useEditorStore((s) => s.tickFixedDecimals);
    const viewDomain = useEditorStore((s) => s.viewDomain);
    const setViewDomain = useEditorStore((s) => s.setViewDomain);
    const targetWidth = useEditorStore((s) => s.targetWidth);
    const widthAutoFit = useEditorStore((s) => s.widthAutoFit);
    const setTargetWidth = useEditorStore((s) => s.setTargetWidth);
    const setWidthAutoFit = useEditorStore((s) => s.setWidthAutoFit);
    const setStageAvailableWidth = useEditorStore((s) => s.setStageAvailableWidth);
    const selection = useEditorStore((s) => s.selection);
    const setSelection = useEditorStore((s) => s.setSelection);
    const multiSelection = useEditorStore((s) => s.multiSelection);
    const toggleMultiSelectInterval = useEditorStore((s) => s.toggleMultiSelectInterval);
    const clearMultiSelection = useEditorStore((s) => s.clearMultiSelection);
    const clearMultiSelectionText = useEditorStore((s) => s.clearMultiSelectionText);
    const mergeMultiSelection = useEditorStore((s) => s.mergeMultiSelection);
    const alignMultiSelectionBounds = useEditorStore((s) => s.alignMultiSelectionBounds);
    const syncTransformMultiSelection = useEditorStore((s) => s.syncTransformMultiSelection);
    const lastActiveTierIndex = useEditorStore((s) => s.lastActiveTierIndex);
    const hiddenTierIndices = useEditorStore((s) => s.hiddenTierIndices);
    const playRange = useEditorStore((s) => s.playRange);
    const setPlayRange = useEditorStore((s) => s.setPlayRange);
    const currentTimeRef = useRef<number>(getPlaybackClock().currentTime);
    const setPlaybackTime = useEditorStore((s) => s.setPlaybackTime);
    const showPlayheadRef = useRef<boolean>(getPlaybackClock().showPlayhead);
    const playingRef = useRef<boolean>(useEditorStore.getState().playing);
    const loop = useEditorStore((s) => s.loop);
    const setLoop = useEditorStore((s) => s.setLoop);
    const followPlayhead = useEditorStore((s) => s.followPlayhead);
    const rate = useEditorStore((s) => s.rate);
    const setRate = useEditorStore((s) => s.setRate);
    const audioName = useEditorStore((s) => s.audioName);
    const audioOffset = useEditorStore((s) => s.audioOffset);
    const audioDuration = useEditorStore((s) => s.audioDuration);
    const analysis = useEditorStore((s) => s.analysis);
    const showSpectrogram = useEditorStore((s) => s.showSpectrogram);
    const cueMode = useEditorStore((s) => s.cueMode);
    const tierOrder = useEditorStore((s) => s.tierOrder);
    const maxFreq = useEditorStore((s) => s.maxFreq);
    const f0RangeMode = useEditorStore((s) => s.f0RangeMode);
    const f0RangeCustom = useEditorStore((s) => s.f0RangeCustom);
    const editInspectorMode = useEditorStore((s) => s.editInspectorMode);
    const showMicroLoupe = useEditorStore((s) => s.showMicroLoupe);
    const uiScale = useEditorStore((s) => s.uiScale);
    const canvasScale = useEditorStore((s) => s.canvasScale);
    const setCanvasScale = useEditorStore((s) => s.setCanvasScale);
    const floatingBarConfig = useEditorStore((s) => s.floatingBarConfig);
    const floatingBarDensity = useEditorStore((s) => s.floatingBarDensity);
    const customShortcuts = useEditorStore((s) => s.customShortcuts);
    const exportOpen = useEditorStore((s) => s.exportOpen);
    const posterOpen = useEditorStore((s) => s.posterOpen);
    const aboutOpen = useEditorStore((s) => s.aboutOpen);
    const shortcutsOpen = useEditorStore((s) => s.shortcutsOpen);
    const ipaDockOpen = useEditorStore((s) => s.ipaDockOpen);
    const setIpaDockOpen = useEditorStore((s) => s.setIpaDockOpen);
    const toggleLegend = useEditorStore((s) => s.toggleLegend);
    const setSidebarOpen = useEditorStore((s) => s.setSidebarOpen);
    const setSidebarTab = useEditorStore((s) => s.setSidebarTab);
    const setShortcutsOpen = useEditorStore((s) => s.setShortcutsOpen);
    const openFindBar = useEditorStore((s) => s.openFindBar);
    const openExportModal = useEditorStore((s) => s.openExportModal);
    const cycleIpaMode = useEditorStore((s) => s.cycleIpaMode);
    const setLayoutStore = useEditorStore((s) => s.setLayout);
    const commitTgMutation = useEditorStore((s) => s.commitTgMutation);
    const history = useEditorStore((s) => s.history);
    const undo = useEditorStore((s) => s.undo);
    const redo = useEditorStore((s) => s.redo);
    const splitInterval = useEditorStore((s) => s.splitInterval);
    const splitIntervalEqualN = useEditorStore((s) => s.splitIntervalEqualN);
    const splitIntervalWithCuts = useEditorStore((s) => s.splitIntervalWithCuts);
    const replaceJustSplitInterval = useEditorStore((s) => s.replaceJustSplitInterval);
    const splitIntervalByChars = useEditorStore((s) => s.splitIntervalByChars);
    const splitIntervalByDelimiter = useEditorStore((s) => s.splitIntervalByDelimiter);
    const smartSplitUseAcoustic = useEditorStore((s) => s.smartSplitUseAcoustic);
    const setSmartSplitUseAcoustic = useEditorStore((s) => s.setSmartSplitUseAcoustic);
    const smartAcousticSnap = useEditorStore((s) => s.smartAcousticSnap);
    const mergeIntervalWith = useEditorStore((s) => s.mergeIntervalWith);
    const absorbRightTextAndShift = useEditorStore((s) => s.absorbRightTextAndShift);
    const shiftTextRightFrom = useEditorStore((s) => s.shiftTextRightFrom);
    const deleteBoundaryAndPushText = useEditorStore((s) => s.deleteBoundaryAndPushText);
    const replaceContiguousSelectionWithCuts = useEditorStore(
      (s) => s.replaceContiguousSelectionWithCuts
    );
    const replaceIntervalRangeWithSegments = useEditorStore(
      (s) => s.replaceIntervalRangeWithSegments
    );
    const refillIntervalRangeTexts = useEditorStore((s) => s.refillIntervalRangeTexts);
    const deleteBoundaryAt = useEditorStore((s) => s.deleteBoundaryAt);
    const deleteBoundaryAcrossAllTiers = useEditorStore((s) => s.deleteBoundaryAcrossAllTiers);
    const addPointAt = useEditorStore((s) => s.addPointAt);
    const insertTierAt = useEditorStore((s) => s.insertTierAt);
    const duplicateTier = useEditorStore((s) => s.duplicateTier);
    const derivePointTierFromIntervals = useEditorStore((s) => s.derivePointTierFromIntervals);
    const moveTier = useEditorStore((s) => s.moveTier);
    const removeTierWithUndoToast = useEditorStore((s) => s.removeTierWithUndoToast);
    const clearTierText = useEditorStore((s) => s.clearTierText);
    const toggleTierVisibility = useEditorStore((s) => s.toggleTierVisibility);
    const projectBoundaryToTier = useEditorStore((s) => s.projectBoundaryToTier);
    const copyIntervalSpanToTier = useEditorStore((s) => s.copyIntervalSpanToTier);
    const alignMicroBoundaries = useEditorStore((s) => s.alignMicroBoundaries);
    const moveTierBoundary = useEditorStore((s) => s.moveTierBoundary);
    const moveSharedTimestamp = useEditorStore((s) => s.moveSharedTimestamp);
    const transformAlignedBlock = useEditorStore((s) => s.transformAlignedBlock);
    const lastHistoryNav = useEditorStore((s) => s.lastHistoryNav);
    const showToast = useEditorStore((s) => s.showToast);
    const styleDoc = useEditorStore((s) => s.styleDoc);
    const styleBrush = useEditorStore((s) => s.styleBrush);
    const setStyleBrush = useEditorStore((s) => s.setStyleBrush);
    const clearStyleBrush = useEditorStore((s) => s.clearStyleBrush);
    const setIntervalStyle = useEditorStore((s) => s.setIntervalStyle);
    const setBoundaryStyle = useEditorStore((s) => s.setBoundaryStyle);
    const setPointStyle = useEditorStore((s) => s.setPointStyle);
    const setTierStyle = useEditorStore((s) => s.setTierStyle);
    const [splitEqualDialog, setSplitEqualDialog] = useState<SplitEqualDialogState | null>(null);
    const [smartSplitBar, setSmartSplitBar] = useState<SmartSplitBarState | null>(null);
    const smartSplitBarRef = useRef<SmartSplitBarState | null>(null);
    smartSplitBarRef.current = smartSplitBar;
    const reviewHistoryMapRef = useRef<Map<string, SmartSplitBarState>>(new Map());
    const reviewSessionSeqRef = useRef(0);
    const lastSeenHistoryNavSeqRef = useRef<number>(lastHistoryNav?.seq ?? 0);
    const [hoveredReviewIntervalIdx, setHoveredReviewIntervalIdx] = useState<number | null>(null);
    const hoveredReviewIntervalIdxRef = useRef<number | null>(null);
    hoveredReviewIntervalIdxRef.current = hoveredReviewIntervalIdx;
    const smartSplitRunSeqRef = useRef(0);

    const stageWrapRef = useRef<HTMLDivElement>(null);
    const stageRef = useRef<HTMLElement>(null);
    const sheetRef = useRef<HTMLDivElement>(null);
    const svgRef = useRef<SVGSVGElement>(null);
    const playheadSvgRef = useRef<SVGSVGElement>(null);
    const playheadPathRef = useRef<SVGPathElement>(null);
    const playheadCapRef = useRef<SVGPolygonElement>(null);
    const lastPlayheadBandIdxRef = useRef<number>(-1);
    const lastPlayheadBandKeyRef = useRef<string>('');
    const playheadVisibleRef = useRef<boolean | null>(null);
    const inlineRef = useRef<HTMLTextAreaElement>(null);
    const floatingBarRef = useRef<HTMLDivElement>(null);
    const specCacheRef = useRef<Map<string, string>>(new Map());
    const specUrlsRef = useRef<Map<number, string>>(new Map());
    const specImgMapRef = useRef<Map<number, Element>>(new Map());
    const lastNavTimeRef = useRef<number>(0);
    const zKeyDownRef = useRef(false);
    const altKeyDownRef = useRef(false);
    const shiftKeyDownRef = useRef(false);
    const draggingRef = useRef(false);
    const activeDragCancelRef = useRef<(() => void) | null>(null);
    const hoverRafRef = useRef<number | null>(null);
    const pendingHoverEventRef = useRef<{
      clientX: number;
      clientY: number;
      shiftKey: boolean;
      altKey: boolean;
      target: Element | null;
    } | null>(null);
    const spacePanRef = useRef<{
      held: boolean;
      dragging: boolean;
      didDrag: boolean;
      downAt: number;
      shouldTogglePlayOnRelease: boolean;
    }>({
      held: false,
      dragging: false,
      didDrag: false,
      downAt: 0,
      shouldTogglePlayOnRelease: false
    });
    const spacePanDragCleanupRef = useRef<(() => void) | null>(null);
    const suppressNextStageClickRef = useRef(false);
    const onTogglePlayRef = useRef(onTogglePlay);
    onTogglePlayRef.current = onTogglePlay;
    const lastAutoScrollMsRef = useRef(0);
    const lastAutoFollowCheckMsRef = useRef(0);
    const lastAutoFollowBandIdxRef = useRef(-1);
    const lastPointerRef = useRef<{ clientX: number; clientY: number } | null>(null);
    const hoverSnapRef = useRef<{
      bandIdx: number;
      ti: number;
      time: number;
      x: number;
      linX: number;
      label: string;
    } | null>(null);
    const pendingDragAnchorRef = useRef<{
      time: number;
      bandIndex: number;
      tierIndex?: number;
      clientX: number;
      clientY: number;
    } | null>(null);
    const pendingInlineOpenRef = useRef<InlineTarget | null>(null);
    const autoSwitchedToSingleRef = useRef<boolean>(false);
    const lastBlockAnchorRef = useRef<{
      tabId: string;
      tierIndex: number;
      itemIndex: number;
      xmin: number;
      xmax: number;
      text: string;
    } | null>(null);
    const lastSubBoundaryHintAtRef = useRef<number>(0);

    const multiAnalysis = useMemo(() => {
      const primaryRef =
        selection?.kind === 'interval'
          ? { tierIndex: selection.tierIndex, itemIndex: selection.itemIndex }
          : null;
      return analyzeMultiSelection(tg, multiSelection, primaryRef, playRange);
    }, [tg, multiSelection, selection, playRange]);

    useEffect(() => {
      if (selection?.kind === 'interval') {
        const tier = tg.tiers[selection.tierIndex];
        const iv = tier?.kind === 'intervalTier' ? tier.intervals[selection.itemIndex] : null;
        if (iv && iv.text !== '' && iv.xmax > iv.xmin) {
          lastBlockAnchorRef.current = {
            tabId: activeTabId,
            tierIndex: selection.tierIndex,
            itemIndex: selection.itemIndex,
            xmin: iv.xmin,
            xmax: iv.xmax,
            text: iv.text
          };
        }
      }
    }, [selection, tg, activeTabId]);

    const [stageW, setStageW] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1200));
    const [stageH, setStageH] = useState(() => (typeof window !== 'undefined' ? window.innerHeight : 800));
    const [trigraphTick, setTrigraphTick] = useState(() => getTrigraphCacheVersion());
    const layoutTrigraphVersionRef = useRef<number>(getTrigraphCacheVersion());
    // Ref-driven drag overlays: 0 React re-renders per pointermove pixel during drag!
    const dragPreviewRef = useRef<DragPreviewState | null>(null);
    const intervalDragPreviewRef = useRef<IntervalDragPreviewState | null>(null);
    const loupeRef = useRef<AcousticMicroLoupeHandle>(null);
    const showMicroLoupeRef = useRef<boolean>(showMicroLoupe);
    showMicroLoupeRef.current = showMicroLoupe;
    const [hasDragPreview, setHasDragPreview] = useState(false);
    const [scrubPreviewing, setScrubPreviewing] = useState(false);
    const [hasIntervalDragPreview, setHasIntervalDragPreview] = useState(false);
    const flushInteractiveOverlayRef = useRef<() => void>(() => {});
    const flushDragPreviewOverlayRef = useRef<() => void>(() => {});
    const requestSpectrogramWindowRef = useRef<() => void>(() => {});
    const followPlayheadRef = useRef<boolean>(followPlayhead);
    followPlayheadRef.current = followPlayhead;
    const lastPlaybackBandIdxRef = useRef<number>(-1);
    const setDragPreview = useCallback((next: DragPreviewState | null) => {
      const prevActive = dragPreviewRef.current !== null;
      const nextActive = next !== null;
      dragPreviewRef.current = next;
      if (prevActive !== nextActive) setHasDragPreview(nextActive);
      flushDragPreviewOverlayRef.current();
    }, []);
    const setIntervalDragPreview = useCallback((next: IntervalDragPreviewState | null) => {
      const prevActive = intervalDragPreviewRef.current !== null;
      const nextActive = next !== null;
      intervalDragPreviewRef.current = next;
      if (prevActive !== nextActive) setHasIntervalDragPreview(nextActive);
      flushDragPreviewOverlayRef.current();
    }, []);
    const setLoupeAnchor = useCallback((next: MicroLoupeAnchor | null) => {
      loupeRef.current?.updateAnchor(showMicroLoupeRef.current ? next : null);
    }, []);
    const [dismissedBlankTabIds, setDismissedBlankTabIds] = useState<Set<string>>(() => new Set());
    const [dismissedNeckBannerSig, setDismissedNeckBannerSig] = useState<string | null>(null);
    const [openSubmenuIdx, setOpenSubmenuIdx] = useState<number | null>(null);
    const submenuCloseTimerRef = useRef<number | null>(null);

    const cancelSubmenuClose = useCallback(() => {
      if (submenuCloseTimerRef.current !== null) {
        window.clearTimeout(submenuCloseTimerRef.current);
        submenuCloseTimerRef.current = null;
      }
    }, []);

    const scheduleSubmenuClose = useCallback(() => {
      cancelSubmenuClose();
      submenuCloseTimerRef.current = window.setTimeout(() => {
        submenuCloseTimerRef.current = null;
        setOpenSubmenuIdx(null);
      }, 180);
    }, [cancelSubmenuClose]);

    useEffect(() => {
      return () => cancelSubmenuClose();
    }, [cancelSubmenuClose]);

    const showScrubPreviewLine = useCallback(
      (previewT: number, tierIndex: number, fullBand: boolean) => {
        const curLayout = layoutRef.current;
        if (!curLayout.bands.length || !Number.isFinite(previewT)) return;
        const band =
          curLayout.bands.find((b) => previewT >= b.startT - 1e-9 && previewT <= b.endT + 1e-9) ??
          curLayout.bands[selection?.bandIndex ?? 0] ??
          curLayout.bands[0];
        if (!band) return;
        const clampedT = Math.max(band.startT, Math.min(band.endT, previewT));
        const coordSpace = fullBand ? undefined : getTierScaleInBand(band, tierIndex);
        const x = fullBand ? elasticXInBand(band, clampedT) : xForTierTime(band, tierIndex, clampedT);
        const linearX = band.linearXForTime(clampedT);
        const tl = !fullBand ? band.tiersLayout[tierIndex] : undefined;
        const y0 = fullBand || !tl ? band.tiersTopY : tl.y;
        const y1 = fullBand || !tl ? band.tiersBottomY : tl.y + tl.h;
        setScrubPreviewing(true);
        setDragPreview({
          bandIndex: band.bandIndex,
          x,
          linearX,
          y0,
          y1,
          snapX: null,
          snapTime: null,
          snapMode: false,
          snapLabel: null,
          showCompactTag: true,
          time: previewT,
          coordSpace
        });
      },
      [selection?.bandIndex]
    );

    const clearScrubPreview = useCallback(() => {
      setScrubPreviewing(false);
      setDragPreview(null);
    }, []);

    // Inline editor state
    const [inlineTarget, setInlineTarget] = useState<InlineTarget | null>(null);
    const [liveAnnouncement, setLiveAnnouncement] = useState('');
    const liveAnnouncementTimerRef = useRef<number | null>(null);

    const announceLive = useCallback((message: string, opts?: { immediate?: boolean }) => {
      if (liveAnnouncementTimerRef.current !== null) {
        window.clearTimeout(liveAnnouncementTimerRef.current);
        liveAnnouncementTimerRef.current = null;
      }
      const text = message.trim();
      if (!text) return;
      if (opts?.immediate) {
        setLiveAnnouncement(text);
        return;
      }
      liveAnnouncementTimerRef.current = window.setTimeout(() => {
        liveAnnouncementTimerRef.current = null;
        setLiveAnnouncement(text);
      }, 120);
    }, []);

    useEffect(() => {
      return () => {
        if (liveAnnouncementTimerRef.current !== null) {
          window.clearTimeout(liveAnnouncementTimerRef.current);
          liveAnnouncementTimerRef.current = null;
        }
      };
    }, []);

    const prevAnnouncedSelectionRef = useRef<EditorSelection | undefined>(undefined);
    const prevAnnouncedPlayRangeRef = useRef<typeof playRange | undefined>(undefined);

    useEffect(() => {
      if (prevAnnouncedSelectionRef.current === undefined) {
        prevAnnouncedSelectionRef.current = selection;
        prevAnnouncedPlayRangeRef.current = playRange;
        return;
      }
      const selectionChanged = selection !== prevAnnouncedSelectionRef.current;
      const playRangeChanged = playRange !== prevAnnouncedPlayRangeRef.current;
      prevAnnouncedSelectionRef.current = selection;
      prevAnnouncedPlayRangeRef.current = playRange;

      if (selectionChanged) {
        announceLive(formatSelectionAnnouncement(tg, selection));
      } else if (playRangeChanged) {
        announceLive(formatPlayRangeAnnouncement(playRange));
      }
    }, [tg, selection, playRange, announceLive]);

    // Single-pointer & keyboard non-drag playback range selection state
    const [rangeMarkMode, setRangeMarkMode] = useState(false);
    const [rangeMarkAnchor, setRangeMarkAnchor] = useState<number | null>(null);
    const rangeMarkModeRef = useRef(false);
    rangeMarkModeRef.current = rangeMarkMode;
    const rangeMarkAnchorRef = useRef<number | null>(null);
    rangeMarkAnchorRef.current = rangeMarkAnchor;

    const panStageBy = useCallback(
      (dx: number, dy: number, directionLabel?: string) => {
        const stageEl = stageRef.current;
        if (!stageEl) return;
        const nextLeft = Math.max(
          0,
          Math.min(stageEl.scrollWidth - stageEl.clientWidth, stageEl.scrollLeft + dx)
        );
        const nextTop = Math.max(
          0,
          Math.min(stageEl.scrollHeight - stageEl.clientHeight, stageEl.scrollTop + dy)
        );
        stageEl.scrollLeft = nextLeft;
        stageEl.scrollTop = nextTop;
        if (directionLabel) {
          announceLive(`画布已${directionLabel}平移`);
        }
      },
      [announceLive]
    );

    const markRangeBoundaryFromKeyboard = useCallback(
      (which: 'start' | 'end') => {
        let candidateT = Number.isFinite(currentTimeRef.current) ? currentTimeRef.current : tg.xmin;
        if (selection?.kind === 'interval') {
          const iv = tg.tiers[selection.tierIndex]?.intervals[selection.itemIndex];
          if (iv) {
            candidateT = which === 'start' ? iv.xmin : iv.xmax;
          }
        } else if (selection?.kind === 'point') {
          const pt = tg.tiers[selection.tierIndex]?.points[selection.itemIndex];
          if (pt) candidateT = pt.number;
        } else if (selection?.kind === 'boundary' || selection?.kind === 'spine') {
          candidateT = selection.time;
        }
        const t = Number(Math.max(tg.xmin, Math.min(tg.xmax, candidateT)).toFixed(6));
        if (which === 'start') {
          setRangeMarkAnchor(t);
          setPlaybackTime(t, true);
          if (playRange && playRange.end - t >= 0.001) {
            setPlayRange({ start: t, end: playRange.end });
          } else {
            announceLive(`已标记播放区间起点 ${t.toFixed(3)} 秒`, { immediate: true });
            showToast(`已标记播放区间起点 ${t.toFixed(3)} s`);
          }
        } else {
          const anchor = rangeMarkAnchorRef.current ?? playRange?.start ?? tg.xmin;
          const a = Math.min(anchor, t);
          const b = Math.max(anchor, t);
          if (b - a < 0.001) {
            announceLive('播放区间起点与终点过近，请移动播放头后再标记终点', { immediate: true });
            showToast('播放区间起点与终点过近', true);
            return;
          }
          setRangeMarkAnchor(null);
          setRangeMarkMode(false);
          setPlayRange({ start: a, end: b });
          setPlaybackTime(a, true);
        }
      },
      [tg, selection, playRange, setPlayRange, setPlaybackTime, announceLive, showToast]
    );
    const [inlineBox, setInlineBox] = useState<(BoxRect & { align: 'center' | 'left' }) | null>(null);
    const [inlineVal, setInlineVal] = useState('');
    const inlineValRef = useRef('');
    inlineValRef.current = inlineVal;
    const inlineOwnerRef = useRef<{
      tabId: string;
      corpusEntryId: string | null;
      collectionActiveIdx: number;
      origXmin?: number;
      origXmax?: number;
      origTime?: number;
    } | null>(null);
    const pendingIpaQueueRef = useRef<
      Array<{ sym: string; isTieBar: boolean; owner: object | null }>
    >([]);
    const inlineCaretReadyRef = useRef(false);
    const ipaDrainActiveRef = useRef(false);
    const ipaDrainRafRef = useRef<number | null>(null);
    const pumpIpaQueueRef = useRef<() => void>(() => {});

    // Refs to break circular callbacks with useIpaIme & stationary modifier hover refresh
    const closeInlineRef = useRef<(commit: boolean) => void>(() => {});
    const stepSelectionRef = useRef<
      (dir: -1 | 1, axis: 'x' | 'y', openAfter: boolean, baseSel?: EditorSelection | InlineTarget) => void
    >(() => {});
    const refreshHoverGuideRef = useRef<() => void>(() => {});
    const inlineTargetRef = useRef<InlineTarget | null>(null);
    inlineTargetRef.current = inlineTarget;
    const ipaImeRef = useRef<ReturnType<typeof useIpaIme> | null>(null);

    const exitSpacePan = useCallback((allowTogglePlay: boolean) => {
      const pan = spacePanRef.current;
      if (!pan.held) return;
      const shouldPlay =
        allowTogglePlay &&
        pan.shouldTogglePlayOnRelease &&
        !pan.didDrag &&
        performance.now() - pan.downAt < 400;
      pan.held = false;
      pan.dragging = false;
      pan.didDrag = false;
      pan.shouldTogglePlayOnRelease = false;
      spacePanDragCleanupRef.current?.();
      spacePanDragCleanupRef.current = null;
      stageRef.current?.classList.remove('space-pan', 'space-pan-dragging');
      if (shouldPlay) {
        onTogglePlayRef.current();
      } else if (!draggingRef.current && !inlineTargetRef.current && lastPointerRef.current) {
        refreshHoverGuideRef.current();
      }
    }, []);

    // Dedicated Space-pan release & blur guard (isolated from high-frequency currentTime updates)
    useEffect(() => {
      const onSpaceKeyUp = (e: KeyboardEvent) => {
        if ((e.code === 'Space' || e.key === ' ') && spacePanRef.current.held) {
          e.preventDefault();
          exitSpacePan(true);
        }
      };
      const onWindowBlur = () => {
        exitSpacePan(false);
      };
      window.addEventListener('keyup', onSpaceKeyUp);
      window.addEventListener('blur', onWindowBlur);
      return () => {
        window.removeEventListener('keyup', onSpaceKeyUp);
        window.removeEventListener('blur', onWindowBlur);
        exitSpacePan(false);
      };
    }, [exitSpacePan]);

    // Force-cancel active canvas drags & exit Space-pan cleanly if any modal opens
    useEffect(() => {
      if (exportOpen || posterOpen || aboutOpen || shortcutsOpen || splitEqualDialog) {
        activeDragCancelRef.current?.();
        exitSpacePan(false);
      }
    }, [exportOpen, posterOpen, aboutOpen, shortcutsOpen, splitEqualDialog, exitSpacePan]);

    // Ensure active drags & pending hover rAF are cancelled on unmount
    useEffect(() => {
      return () => {
        activeDragCancelRef.current?.();
        if (hoverRafRef.current !== null) {
          cancelAnimationFrame(hoverRafRef.current);
          hoverRafRef.current = null;
        }
      };
    }, []);

    // Reset held zero-crossing flag if custom shortcuts change
    useEffect(() => {
      zKeyDownRef.current = false;
    }, [customShortcuts]);

    const handleInlineUnhandledKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (isComposingEvent(e)) return;
      const isEnter = e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter';
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeInlineRef.current(false);
        stageRef.current?.focus({ preventScroll: true });
      } else if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        const cur = inlineTargetRef.current;
        closeInlineRef.current(true);
        if (cur && (cur.kind === 'interval' || cur.kind === 'point' || cur.kind === 'tier-name')) {
          stepSelectionRef.current(e.shiftKey ? -1 : 1, 'x', true, cur);
        }
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const el = e.currentTarget;
        const val = el.value;
        const selStart = el.selectionStart ?? 0;
        const selEnd = el.selectionEnd ?? val.length;
        const onFirstLine = val.lastIndexOf('\n', Math.max(0, selStart) - 1) === -1;
        const onLastLine = val.indexOf('\n', selEnd) === -1;
        const shouldJump = e.altKey || e.ctrlKey || (e.key === 'ArrowUp' ? onFirstLine : onLastLine);
        if (shouldJump) {
          e.preventDefault();
          e.stopPropagation();
          const cur = inlineTargetRef.current;
          closeInlineRef.current(true);
          if (cur) stepSelectionRef.current(e.key === 'ArrowUp' ? -1 : 1, 'y', true, cur);
        }
      } else if (isEnter && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const lastCompEnd = ipaImeRef.current?.lastCompositionEndAtRef.current ?? -Infinity;
        if (
          e.keyCode === 229 ||
          e.nativeEvent.keyCode === 229 ||
          performance.now() - lastCompEnd < 80
        ) {
          if (e.keyCode !== 229 && e.nativeEvent.keyCode !== 229) {
            e.preventDefault();
          }
          e.stopPropagation();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        closeInlineRef.current(true);
        stageRef.current?.focus({ preventScroll: true });
      }
    }, []);

    const ipaIme = useIpaIme({
      textareaRef: inlineRef,
      value: inlineVal,
      onChangeValue: setInlineVal,
      active: Boolean(inlineTarget),
      onUnhandledKeyDown: handleInlineUnhandledKeyDown
    });
    ipaImeRef.current = ipaIme;

    // Context menu state
    const [ctxMenu, setCtxMenu] = useState<{
      clientX: number;
      clientY: number;
      items: ContextMenuItem[];
    } | null>(null);
    const [ctxMenuPos, setCtxMenuPos] = useState<FloatingOverlayPosition | null>(null);
    const ctxMenuRef = useRef<HTMLDivElement>(null);
    const submenuAnchorRefs = useRef<Record<number, HTMLDivElement | null>>({});

    useEffect(() => {
      cancelSubmenuClose();
      setOpenSubmenuIdx(null);
      if (!ctxMenu) {
        submenuAnchorRefs.current = {};
      }
    }, [ctxMenu, cancelSubmenuClose]);

    useLayoutEffect(() => {
      if (!ctxMenu) {
        setCtxMenuPos(null);
        return;
      }
      const el = ctxMenuRef.current;
      if (!el) return;
      const virtualRef = createVirtualPointReference(ctxMenu.clientX, ctxMenu.clientY);
      return bindFloatingOverlay(virtualRef, el, setCtxMenuPos, {
        placement: 'bottom-start',
        offsetPx: 0,
        padding: 8,
        maxHeightCap: Number.POSITIVE_INFINITY,
        minHeightFloor: 120,
        shiftCrossAxis: true
      });
    }, [ctxMenu]);

    const commitSmartSplitBarState = useCallback(
      (nextBar: SmartSplitBarState | null, opts?: { clearHistoryMap?: boolean }) => {
        if (opts?.clearHistoryMap) {
          reviewHistoryMapRef.current.clear();
        }
        smartSplitBarRef.current = nextBar;
        setSmartSplitBar(nextBar);
        if (!nextBar) {
          setHoveredReviewIntervalIdx(null);
          return;
        }
        const entryKey = getHistoryEntryKey(useEditorStore.getState().history);
        reviewHistoryMapRef.current.set(entryKey, cloneSmartSplitBar(nextBar));
        if (reviewHistoryMapRef.current.size > 64) {
          const oldest = reviewHistoryMapRef.current.keys().next().value;
          if (oldest !== undefined) reviewHistoryMapRef.current.delete(oldest);
        }
      },
      []
    );

    // Clear transient UI overlays & force-cancel active drags / inline session when switching tabs or corpus entries
    useEffect(() => {
      activeDragCancelRef.current?.();
      ipaImeRef.current?.reset();
      pendingIpaQueueRef.current = [];
      inlineCaretReadyRef.current = false;
      ipaDrainActiveRef.current = false;
      if (ipaDrainRafRef.current !== null) {
        cancelAnimationFrame(ipaDrainRafRef.current);
        ipaDrainRafRef.current = null;
      }
      inlineTargetRef.current = null;
      inlineOwnerRef.current = null;
      pendingDragAnchorRef.current = null;
      pendingInlineOpenRef.current = null;
      hoverSnapRef.current = null;
      setInlineTarget(null);
      setInlineBox(null);
      setCtxMenu(null);
      setScrubPreviewing(false);
      setDragPreview(null);
      setIntervalDragPreview(null);
      setLoupeAnchor(null);
      reviewHistoryMapRef.current.clear();
      smartSplitBarRef.current = null;
      setSmartSplitBar(null);
      setHoveredReviewIntervalIdx(null);
    }, [activeTabId, corpusActiveEntryId, collectionActiveIdx]);

    useEffect(() => {
      return () => {
        pendingIpaQueueRef.current = [];
        ipaDrainActiveRef.current = false;
        if (ipaDrainRafRef.current !== null) {
          cancelAnimationFrame(ipaDrainRafRef.current);
          ipaDrainRafRef.current = null;
        }
      };
    }, []);

    // Auto-dismiss non-acoustic post-split bar after 6s; acoustic review stays until "完成" or range breaks
    useEffect(() => {
      if (!smartSplitBar || smartSplitBar.busy || smartSplitBar.usedAcoustic) return;
      const timer = window.setTimeout(() => {
        commitSmartSplitBarState(null, { clearHistoryMap: true });
      }, 6000);
      return () => window.clearTimeout(timer);
    }, [smartSplitBar, commitSmartSplitBarState]);

    // History-aware smartSplitBar synchronization across Undo/Redo and in-range manual edits
    useEffect(() => {
      const st = useEditorStore.getState();
      const navSeq = st.lastHistoryNav?.seq ?? 0;
      const isHistoryJump = navSeq !== lastSeenHistoryNavSeqRef.current;
      lastSeenHistoryNavSeqRef.current = navSeq;

      if (mode === 'read') {
        if (smartSplitBarRef.current) {
          smartSplitBarRef.current = null;
          setSmartSplitBar(null);
          setHoveredReviewIntervalIdx(null);
        }
        return;
      }

      const entryKey = getHistoryEntryKey(st.history);

      if (isHistoryJump) {
        const saved = reviewHistoryMapRef.current.get(entryKey);
        if (
          saved &&
          saved.tabId === st.activeTabId &&
          saved.corpusEntryId === st.corpusActiveEntryId
        ) {
          const resolvedTi = resolveSmartSplitBarTierIndex(st.tg, saved);
          const tier = resolvedTi >= 0 ? st.tg.tiers[resolvedTi] : undefined;
          if (tier && tier.kind === 'intervalTier' && tier.name === saved.tierName) {
            const synced = syncReviewCutsWithIntervals(tier.intervals, {
              originalXmin: saved.originalXmin,
              originalXmax: saved.originalXmax,
              activeXmin: saved.activeXmin,
              activeXmax: saved.activeXmax,
              prevCuts: saved.cuts,
              prevConfidences: saved.cutConfidences,
              prevPinnedCutTimes: saved.pinnedCutTimes
            });
            if (synced) {
              const restored: SmartSplitBarState = {
                ...cloneSmartSplitBar(saved),
                tierIndex: resolvedTi,
                tierName: tier.name,
                startItemIndex: synced.startItemIndex,
                currentCount: synced.currentCount,
                cuts: saved.usedAcoustic ? synced.cuts : [],
                cutConfidences: saved.usedAcoustic ? synced.cutConfidences : [],
                pinnedCutTimes: saved.usedAcoustic ? synced.pinnedCutTimes : new Map(),
                activeXmin: synced.activeXmin,
                activeXmax: synced.activeXmax,
                docVersionAtCommit: st.docVersion,
                busy: false
              };
              smartSplitBarRef.current = restored;
              setSmartSplitBar(restored);
              setHoveredReviewIntervalIdx(null);
              return;
            }
          }
        }
        // Jumped to a history step outside review session (e.g. before split):
        // hide bar without clearing reviewHistoryMapRef so Redo restores it seamlessly.
        if (smartSplitBarRef.current) {
          smartSplitBarRef.current = null;
          setSmartSplitBar(null);
          setHoveredReviewIntervalIdx(null);
        }
        return;
      }

      const curBar = smartSplitBarRef.current;
      if (!curBar) return;
      if (
        st.activeTabId !== curBar.tabId ||
        st.corpusActiveEntryId !== curBar.corpusEntryId
      ) {
        smartSplitBarRef.current = null;
        setSmartSplitBar(null);
        setHoveredReviewIntervalIdx(null);
        return;
      }
      if (st.docVersion === curBar.docVersionAtCommit) {
        return;
      }

      const resolvedTi = resolveSmartSplitBarTierIndex(st.tg, curBar);
      const tier = resolvedTi >= 0 ? st.tg.tiers[resolvedTi] : undefined;
      if (!tier || tier.kind !== 'intervalTier' || tier.name !== curBar.tierName) {
        smartSplitBarRef.current = null;
        setSmartSplitBar(null);
        setHoveredReviewIntervalIdx(null);
        return;
      }

      const synced = syncReviewCutsWithIntervals(tier.intervals, {
        originalXmin: curBar.originalXmin,
        originalXmax: curBar.originalXmax,
        activeXmin: curBar.activeXmin,
        activeXmax: curBar.activeXmax,
        prevCuts: curBar.cuts,
        prevConfidences: curBar.cutConfidences,
        prevPinnedCutTimes: curBar.pinnedCutTimes
      });
      if (!synced) {
        smartSplitBarRef.current = null;
        setSmartSplitBar(null);
        setHoveredReviewIntervalIdx(null);
        return;
      }

      const nextBar: SmartSplitBarState = {
        ...curBar,
        tierIndex: resolvedTi,
        tierName: tier.name,
        startItemIndex: synced.startItemIndex,
        currentCount: synced.currentCount,
        cuts: curBar.usedAcoustic ? synced.cuts : [],
        cutConfidences: curBar.usedAcoustic ? synced.cutConfidences : [],
        pinnedCutTimes: curBar.usedAcoustic ? synced.pinnedCutTimes : new Map(),
        activeXmin: synced.activeXmin,
        activeXmax: synced.activeXmax,
        docVersionAtCommit: st.docVersion,
        busy: false
      };
      commitSmartSplitBarState(nextBar);
    }, [docVersion, activeTabId, corpusActiveEntryId, mode, commitSmartSplitBarState]);

    const notifyReviewInteriorBoundaryMoved = useCallback(
      (tierIndex: number, origTime: number, fallbackNewTime: number) => {
        const bar = smartSplitBarRef.current;
        if (!bar || !bar.usedAcoustic || bar.tierIndex !== tierIndex || bar.cuts.length === 0) {
          return;
        }
        let matchIdx = -1;
        let bestDist = Infinity;
        for (let i = 0; i < bar.cuts.length; i += 1) {
          const dist = Math.abs(bar.cuts[i] - origTime);
          if (dist <= 1e-4 && dist < bestDist) {
            bestDist = dist;
            matchIdx = i;
          }
        }
        if (matchIdx === -1) return;

        const postState = useEditorStore.getState();
        if (
          postState.activeTabId !== bar.tabId ||
          postState.corpusActiveEntryId !== bar.corpusEntryId
        ) {
          return;
        }
        const postTier = postState.tg.tiers[tierIndex];
        if (!postTier || postTier.kind !== 'intervalTier' || postTier.name !== bar.tierName) return;

        const range = findIntervalRangeByBounds(
          postTier.intervals,
          bar.originalXmin,
          bar.originalXmax
        );
        const startIdx = range ? range.startIndex : bar.startItemIndex;
        const leftIv = postTier.intervals[startIdx + matchIdx];
        const committedTime =
          leftIv && Number.isFinite(leftIv.xmax) ? leftIv.xmax : fallbackNewTime;

        // If user dragged the activeXmin or activeXmax boundary itself, update active span too
        let nextActiveXmin = bar.activeXmin;
        let nextActiveXmax = bar.activeXmax;
        if (Math.abs(origTime - bar.activeXmin) <= 1e-4 && bar.activeXmin > bar.originalXmin + 1e-6) {
          nextActiveXmin = committedTime;
        }
        if (Math.abs(origTime - bar.activeXmax) <= 1e-4 && bar.activeXmax < bar.originalXmax - 1e-6) {
          nextActiveXmax = committedTime;
        }

        const nextCuts = [...bar.cuts];
        nextCuts[matchIdx] = committedTime;
        const nextConfidences = [...bar.cutConfidences];
        if (matchIdx < nextConfidences.length) {
          nextConfidences[matchIdx] = 1;
        }
        const nextPinned = new Map(bar.pinnedCutTimes);
        nextPinned.set(matchIdx, committedTime);
        const nextPeaks = bar.candidatePeaks.filter(
          (p) => Math.abs(p.timeSec - committedTime) > 0.02
        );

        const nextBar: SmartSplitBarState = {
          ...bar,
          startItemIndex: startIdx,
          currentCount: range ? range.count : bar.currentCount,
          activeXmin: nextActiveXmin,
          activeXmax: nextActiveXmax,
          cuts: nextCuts,
          cutConfidences: nextConfidences,
          candidatePeaks: nextPeaks,
          pinnedCutTimes: nextPinned,
          docVersionAtCommit: postState.docVersion,
          busy: false
        };
        commitSmartSplitBarState(nextBar);
      },
      [commitSmartSplitBarState]
    );

    const runSmartSplit = useCallback(
      async (
        tierIndex: number,
        itemIndex: number,
        ivSnapshot: { xmin: number; xmax: number; text: string },
        candidate: SmartSplitCandidate,
        alternatives: SmartSplitCandidate[],
        useAcoustic: boolean
      ): Promise<boolean> => {
        if (candidate.texts.length < 2 || ivSnapshot.xmax <= ivSnapshot.xmin) return false;
        const seq = ++smartSplitRunSeqRef.current;
        const startState = useEditorStore.getState();
        const startTabId = startState.activeTabId;
        const startCorpusEntryId = startState.corpusActiveEntryId;
        const originCursor = startState.history.cursor;
        const originEntryId = getHistoryEntryKey(startState.history);
        const sourceText = resolveSplitSourceText(
          ivSnapshot.text,
          decodeTrigraphGlossSync(ivSnapshot.text)
        ).text;

        let cuts: number[] | null = null;
        let usedAcoustic = false;
        let cutConfidences: number[] = [];
        let candidatePeaks: CandidateSplitPeak[] = [];

        if (useAcoustic && audioBuffer) {
          try {
            const pauseAfterIndices = detectPauseAfterTokenIndices(sourceText, candidate.texts);
            const res = await alignSplitBoundariesAcoustically({
              audioBuffer,
              audioOffset: startState.audioOffset,
              xmin: ivSnapshot.xmin,
              xmax: ivSnapshot.xmax,
              granularity: candidate.granularity,
              durationWeights: candidate.durationWeights,
              acousticClasses: candidate.acousticClasses,
              pauseAfterIndices
            });
            if (res && res.usedAcoustic && res.cuts.length === candidate.texts.length - 1) {
              cuts = res.cuts;
              usedAcoustic = true;
              cutConfidences = res.cutConfidences;
              candidatePeaks = res.candidatePeaks;
            }
          } catch {
            cuts = null;
            usedAcoustic = false;
            cutConfidences = [];
            candidatePeaks = [];
          }

          if (seq !== smartSplitRunSeqRef.current) return false;
          const latest = useEditorStore.getState();
          if (
            latest.activeTabId !== startTabId ||
            latest.corpusActiveEntryId !== startCorpusEntryId
          ) {
            return false;
          }
          const curTier = latest.tg.tiers[tierIndex];
          if (!curTier || curTier.kind !== 'intervalTier') return false;
          const curIv = curTier.intervals[itemIndex];
          if (
            !curIv ||
            curIv.xmin !== ivSnapshot.xmin ||
            curIv.xmax !== ivSnapshot.xmax ||
            curIv.text !== ivSnapshot.text
          ) {
            return false;
          }
        }

        const modeWord = usedAcoustic ? '按声音拆分为' : '拆分为';
        const ok = splitIntervalWithCuts(tierIndex, itemIndex, candidate.texts, cuts, {
          title: `智能拆分（${candidate.strategyLabel}）`,
          detailPrefix: `${candidate.strategyLabel}${modeWord}`,
          toastLabel: `已${candidate.strategyLabel}${modeWord}`
        });
        if (!ok) return false;

        if (alternatives.length > 0 || usedAcoustic) {
          const postState = useEditorStore.getState();
          const postTier = postState.tg.tiers[tierIndex];
          const committedCuts =
            usedAcoustic && postTier?.kind === 'intervalTier'
              ? Array.from({ length: candidate.texts.length - 1 }, (_, i) => {
                  const iv = postTier.intervals[itemIndex + i];
                  return iv ? iv.xmax : (cuts?.[i] ?? ivSnapshot.xmin);
                })
              : [];
          const sessionId = ++reviewSessionSeqRef.current;
          commitSmartSplitBarState(
            {
              sessionId,
              originCursor,
              originEntryId,
              tierIndex,
              tierName: postTier?.name ?? '',
              startItemIndex: itemIndex,
              currentCount: candidate.texts.length,
              originalXmin: ivSnapshot.xmin,
              originalXmax: ivSnapshot.xmax,
              activeXmin: ivSnapshot.xmin,
              activeXmax: ivSnapshot.xmax,
              originalTokens: [...candidate.texts],
              originalSourceText: sourceText,
              activeCandidate: candidate,
              alternatives,
              usedAcoustic,
              useAcousticPref: useAcoustic,
              cuts: committedCuts,
              cutConfidences: usedAcoustic ? cutConfidences : [],
              candidatePeaks: usedAcoustic ? candidatePeaks : [],
              pinnedCutTimes: new Map(),
              docVersionAtCommit: postState.docVersion,
              tabId: postState.activeTabId,
              corpusEntryId: postState.corpusActiveEntryId,
              busy: false
            },
            { clearHistoryMap: true }
          );
        } else {
          commitSmartSplitBarState(null, { clearHistoryMap: true });
        }
        return true;
      },
      [audioBuffer, splitIntervalWithCuts, commitSmartSplitBarState]
    );

    const runManualTextSplit = useCallback(
      async (
        dlg: SplitEqualDialogState,
        texts: string[],
        granularity: SmartSplitGranularity,
        strategyLabel: string,
        useAcoustic: boolean,
        meta: { title: string; detailPrefix: string; toastLabel: string }
      ): Promise<boolean> => {
        if (texts.length < 2 || dlg.xmax <= dlg.xmin) return false;
        const seq = ++smartSplitRunSeqRef.current;
        const startState = useEditorStore.getState();
        const startTabId = startState.activeTabId;
        const startCorpusEntryId = startState.corpusActiveEntryId;
        const originCursor = startState.history.cursor;
        const originEntryId = getHistoryEntryKey(startState.history);
        const sourceText = resolveSplitSourceText(
          dlg.text,
          decodeTrigraphGlossSync(dlg.text)
        ).text;
        const profile = estimateSplitSegmentsAcousticProfile(texts, granularity);

        let cuts: number[] | null = null;
        let usedAcoustic = false;
        let cutConfidences: number[] = [];
        let candidatePeaks: CandidateSplitPeak[] = [];

        if (useAcoustic && audioBuffer) {
          try {
            const pauseAfterIndices = detectPauseAfterTokenIndices(sourceText, texts);
            const res = await alignSplitBoundariesAcoustically({
              audioBuffer,
              audioOffset: startState.audioOffset,
              xmin: dlg.xmin,
              xmax: dlg.xmax,
              granularity,
              durationWeights: profile.durationWeights,
              acousticClasses: profile.acousticClasses,
              pauseAfterIndices
            });
            if (res && res.usedAcoustic && res.cuts.length === texts.length - 1) {
              cuts = res.cuts;
              usedAcoustic = true;
              cutConfidences = res.cutConfidences;
              candidatePeaks = res.candidatePeaks;
            }
          } catch {
            cuts = null;
            usedAcoustic = false;
            cutConfidences = [];
            candidatePeaks = [];
          }

          if (seq !== smartSplitRunSeqRef.current) return false;
          const latest = useEditorStore.getState();
          if (
            latest.activeTabId !== startTabId ||
            latest.corpusActiveEntryId !== startCorpusEntryId
          ) {
            return false;
          }
          const curTier = latest.tg.tiers[dlg.tierIndex];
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
        }

        const finalMeta = usedAcoustic
          ? {
              title: `${meta.title}（按声音）`,
              detailPrefix: `${strategyLabel}按声音拆分为`,
              toastLabel: `已${strategyLabel}按声音拆分为`
            }
          : meta;

        const ok = splitIntervalWithCuts(dlg.tierIndex, dlg.itemIndex, texts, cuts, finalMeta);
        if (!ok) return false;

        if (usedAcoustic) {
          const postState = useEditorStore.getState();
          const postTier = postState.tg.tiers[dlg.tierIndex];
          const committedCuts =
            postTier?.kind === 'intervalTier'
              ? Array.from({ length: texts.length - 1 }, (_, i) => {
                  const iv = postTier.intervals[dlg.itemIndex + i];
                  return iv ? iv.xmax : (cuts?.[i] ?? dlg.xmin);
                })
              : [];
          const syntheticCandidate: SmartSplitCandidate = {
            id: `manual-${granularity}`,
            strategyLabel,
            menuLabel: `智能拆分：${strategyLabel}（${texts.length} 段）`,
            switchLabel: `改为${strategyLabel} ${texts.length} 段`,
            granularity,
            texts,
            durationWeights: profile.durationWeights,
            acousticClasses: profile.acousticClasses,
            confidence: 1,
            reason: ''
          };
          const sessionId = ++reviewSessionSeqRef.current;
          commitSmartSplitBarState(
            {
              sessionId,
              originCursor,
              originEntryId,
              tierIndex: dlg.tierIndex,
              tierName: postTier?.name ?? dlg.tierName,
              startItemIndex: dlg.itemIndex,
              currentCount: texts.length,
              originalXmin: dlg.xmin,
              originalXmax: dlg.xmax,
              activeXmin: dlg.xmin,
              activeXmax: dlg.xmax,
              originalTokens: [...texts],
              originalSourceText: sourceText,
              activeCandidate: syntheticCandidate,
              alternatives: [],
              usedAcoustic: true,
              useAcousticPref: true,
              cuts: committedCuts,
              cutConfidences,
              candidatePeaks,
              pinnedCutTimes: new Map(),
              docVersionAtCommit: postState.docVersion,
              tabId: postState.activeTabId,
              corpusEntryId: postState.corpusActiveEntryId,
              busy: false
            },
            { clearHistoryMap: true }
          );
        } else {
          commitSmartSplitBarState(null, { clearHistoryMap: true });
        }
        return true;
      },
      [audioBuffer, splitIntervalWithCuts, commitSmartSplitBarState]
    );

    const handleSmartSplitSwitch = useCallback(
      async (nextCandidate: SmartSplitCandidate) => {
        const bar = smartSplitBarRef.current;
        if (!bar || bar.busy) return;
        const initState = useEditorStore.getState();
        const initTier = initState.tg.tiers[bar.tierIndex];
        if (
          initState.activeTabId !== bar.tabId ||
          initState.corpusActiveEntryId !== bar.corpusEntryId ||
          !initTier ||
          initTier.kind !== 'intervalTier' ||
          initTier.name !== bar.tierName
        ) {
          commitSmartSplitBarState(null);
          return;
        }
        const seq = ++smartSplitRunSeqRef.current;

        let cuts: number[] | null = null;
        let usedAcoustic = false;
        let cutConfidences: number[] = [];
        let candidatePeaks: CandidateSplitPeak[] = [];

        if (bar.useAcousticPref && audioBuffer) {
          setSmartSplitBar((prev) => (prev ? { ...prev, busy: true } : null));
          try {
            const pauseAfterIndices = detectPauseAfterTokenIndices(
              bar.originalSourceText,
              nextCandidate.texts
            );
            const res = await alignSplitBoundariesAcoustically({
              audioBuffer,
              audioOffset: initState.audioOffset,
              xmin: bar.originalXmin,
              xmax: bar.originalXmax,
              granularity: nextCandidate.granularity,
              durationWeights: nextCandidate.durationWeights,
              acousticClasses: nextCandidate.acousticClasses,
              pauseAfterIndices
            });
            if (res && res.usedAcoustic && res.cuts.length === nextCandidate.texts.length - 1) {
              cuts = res.cuts;
              usedAcoustic = true;
              cutConfidences = res.cutConfidences;
              candidatePeaks = res.candidatePeaks;
            }
          } catch {
            cuts = null;
            usedAcoustic = false;
            cutConfidences = [];
            candidatePeaks = [];
          }

          if (seq !== smartSplitRunSeqRef.current) return;
          const latest = useEditorStore.getState();
          if (
            latest.docVersion !== bar.docVersionAtCommit ||
            latest.activeTabId !== bar.tabId ||
            latest.corpusActiveEntryId !== bar.corpusEntryId ||
            latest.tg.tiers[bar.tierIndex]?.name !== bar.tierName
          ) {
            commitSmartSplitBarState(null);
            return;
          }
        }

        const modeWord = usedAcoustic ? '按声音拆分为' : '拆分为';
        const ok = replaceJustSplitInterval(
          bar.tierIndex,
          bar.startItemIndex,
          bar.currentCount,
          bar.originalXmin,
          bar.originalXmax,
          nextCandidate.texts,
          cuts,
          {
            title: `切换拆分（${nextCandidate.strategyLabel}）`,
            detailPrefix: `${nextCandidate.strategyLabel}${modeWord}`,
            toastLabel: `已切换为${nextCandidate.strategyLabel}${modeWord}`
          }
        );

        if (!ok) {
          commitSmartSplitBarState(null);
          return;
        }

        const postState = useEditorStore.getState();
        const postTier = postState.tg.tiers[bar.tierIndex];
        const committedCuts =
          usedAcoustic && postTier?.kind === 'intervalTier'
            ? Array.from({ length: nextCandidate.texts.length - 1 }, (_, i) => {
                const iv = postTier.intervals[bar.startItemIndex + i];
                return iv ? iv.xmax : (cuts?.[i] ?? bar.originalXmin);
              })
            : [];
        const nextAlts = [
          bar.activeCandidate,
          ...bar.alternatives.filter((alt) => alt.id !== nextCandidate.id)
        ];
        commitSmartSplitBarState({
          ...bar,
          currentCount: nextCandidate.texts.length,
          activeXmin: bar.originalXmin,
          activeXmax: bar.originalXmax,
          originalTokens: [...nextCandidate.texts],
          activeCandidate: nextCandidate,
          alternatives: nextAlts,
          usedAcoustic,
          cuts: committedCuts,
          cutConfidences: usedAcoustic ? cutConfidences : [],
          candidatePeaks: usedAcoustic ? candidatePeaks : [],
          pinnedCutTimes: new Map(),
          docVersionAtCommit: postState.docVersion,
          busy: false
        });
      },
      [audioBuffer, replaceJustSplitInterval, commitSmartSplitBarState]
    );

    const handleSmartSplitRevertEqual = useCallback(() => {
      const bar = smartSplitBarRef.current;
      if (!bar || bar.busy || !bar.usedAcoustic) return;
      const curState = useEditorStore.getState();
      const curTier = curState.tg.tiers[bar.tierIndex];
      if (
        curState.activeTabId !== bar.tabId ||
        curState.corpusActiveEntryId !== bar.corpusEntryId ||
        !curTier ||
        curTier.kind !== 'intervalTier' ||
        curTier.name !== bar.tierName
      ) {
        commitSmartSplitBarState(null);
        return;
      }
      const activeRange = findIntervalRangeByBounds(
        curTier.intervals,
        bar.activeXmin,
        bar.activeXmax
      );
      if (!activeRange || activeRange.count < 2) {
        commitSmartSplitBarState(null);
        return;
      }
      const currentTexts = curTier.intervals
        .slice(activeRange.startIndex, activeRange.endIndex + 1)
        .map((iv) => iv.text);
      const ok = replaceContiguousSelectionWithCuts(
        bar.tierIndex,
        activeRange.startIndex,
        activeRange.endIndex,
        currentTexts,
        null,
        { label: '改用等分' }
      );
      if (!ok) {
        commitSmartSplitBarState(null);
        return;
      }
      const postState = useEditorStore.getState();
      commitSmartSplitBarState({
        ...bar,
        usedAcoustic: false,
        useAcousticPref: false,
        cuts: [],
        cutConfidences: [],
        candidatePeaks: [],
        pinnedCutTimes: new Map(),
        docVersionAtCommit: postState.docVersion,
        busy: false
      });
    }, [replaceContiguousSelectionWithCuts, commitSmartSplitBarState]);

    const handleReviewDeleteCut = useCallback(
      (cutIndex: number, cutTime: number) => {
        const bar = smartSplitBarRef.current;
        if (!bar || bar.busy || !bar.usedAcoustic) return;
        if (cutIndex < 0 || cutIndex >= bar.cuts.length) return;
        const preState = useEditorStore.getState();
        const preTier = preState.tg.tiers[bar.tierIndex];
        if (
          preState.activeTabId !== bar.tabId ||
          preState.corpusActiveEntryId !== bar.corpusEntryId ||
          !preTier ||
          preTier.kind !== 'intervalTier' ||
          preTier.name !== bar.tierName
        ) {
          commitSmartSplitBarState(null);
          return;
        }

        // Resolve exact interval boundary time so deleteBoundaryAt matches bit-for-bit
        const exactIv = preTier.intervals.find((iv) => Math.abs(iv.xmax - cutTime) <= 1e-4);
        const exactCutTime = exactIv ? exactIv.xmax : cutTime;

        deleteBoundaryAt(bar.tierIndex, exactCutTime);

        const postState = useEditorStore.getState();
        if (postState.docVersion === preState.docVersion) return;

        const postTier = postState.tg.tiers[bar.tierIndex];
        if (!postTier || postTier.kind !== 'intervalTier') {
          commitSmartSplitBarState(null);
          return;
        }
        const synced = syncReviewCutsWithIntervals(postTier.intervals, {
          originalXmin: bar.originalXmin,
          originalXmax: bar.originalXmax,
          activeXmin: bar.activeXmin,
          activeXmax: bar.activeXmax,
          prevCuts: bar.cuts,
          prevConfidences: bar.cutConfidences,
          prevPinnedCutTimes: bar.pinnedCutTimes
        });
        if (!synced) {
          // Collapsed to 1 segment: hide bar without wiping reviewHistoryMapRef so Undo restores it
          smartSplitBarRef.current = null;
          setSmartSplitBar(null);
          setHoveredReviewIntervalIdx(null);
          return;
        }
        const nextBar: SmartSplitBarState = {
          ...bar,
          startItemIndex: synced.startItemIndex,
          currentCount: synced.currentCount,
          activeXmin: synced.activeXmin,
          activeXmax: synced.activeXmax,
          cuts: synced.cuts,
          cutConfidences: synced.cutConfidences,
          pinnedCutTimes: synced.pinnedCutTimes,
          docVersionAtCommit: postState.docVersion,
          busy: false
        };
        commitSmartSplitBarState(nextBar);
      },
      [deleteBoundaryAt, commitSmartSplitBarState]
    );

    const handleReviewInsertPeak = useCallback(
      (peak: CandidateSplitPeak) => {
        const bar = smartSplitBarRef.current;
        if (!bar || bar.busy || !bar.usedAcoustic) return;
        const curState = useEditorStore.getState();
        const tier = curState.tg.tiers[bar.tierIndex];
        if (
          curState.activeTabId !== bar.tabId ||
          curState.corpusActiveEntryId !== bar.corpusEntryId ||
          !tier ||
          tier.kind !== 'intervalTier' ||
          tier.name !== bar.tierName
        ) {
          commitSmartSplitBarState(null);
          return;
        }

        const range = findIntervalRangeByBounds(tier.intervals, bar.originalXmin, bar.originalXmax);
        if (!range) return;

        let targetIdx = -1;
        for (let i = range.startIndex; i <= range.endIndex && i < tier.intervals.length; i += 1) {
          const iv = tier.intervals[i];
          if (iv.xmin + 1e-4 < peak.timeSec && peak.timeSec < iv.xmax - 1e-4) {
            targetIdx = i;
            break;
          }
        }
        if (targetIdx === -1) return;

        // Pure split only: never auto-pull subsequent texts
        const ok = splitInterval(bar.tierIndex, targetIdx, peak.timeSec, { exact: true });
        if (!ok) return;

        const postState = useEditorStore.getState();
        const postTier = postState.tg.tiers[bar.tierIndex];
        if (!postTier || postTier.kind !== 'intervalTier') return;

        const newCutTime = postTier.intervals[targetIdx]?.xmax ?? peak.timeSec;
        const synced = syncReviewCutsWithIntervals(postTier.intervals, {
          originalXmin: bar.originalXmin,
          originalXmax: bar.originalXmax,
          activeXmin: bar.activeXmin,
          activeXmax: bar.activeXmax,
          prevCuts: bar.cuts,
          prevConfidences: bar.cutConfidences,
          prevPinnedCutTimes: bar.pinnedCutTimes
        });
        if (!synced) return;

        const nextPeaks = bar.candidatePeaks.filter(
          (p) => Math.abs(p.timeSec - newCutTime) > 0.015 && Math.abs(p.timeSec - peak.timeSec) > 1e-5
        );

        const nextBar: SmartSplitBarState = {
          ...bar,
          startItemIndex: synced.startItemIndex,
          currentCount: synced.currentCount,
          activeXmin: synced.activeXmin,
          activeXmax: synced.activeXmax,
          cuts: synced.cuts,
          cutConfidences: synced.cutConfidences,
          candidatePeaks: nextPeaks,
          pinnedCutTimes: synced.pinnedCutTimes,
          docVersionAtCommit: postState.docVersion,
          busy: false
        };
        commitSmartSplitBarState(nextBar);
      },
      [splitInterval, commitSmartSplitBarState]
    );

    const handleReviewMarkEdgeBlankAndRealign = useCallback(
      async (edge: 'first' | 'last') => {
        const bar = smartSplitBarRef.current;
        if (!bar || bar.busy || bar.originalTokens.length < 2) return;
        const curState = useEditorStore.getState();
        const curTier = curState.tg.tiers[bar.tierIndex];
        if (
          curState.activeTabId !== bar.tabId ||
          curState.corpusActiveEntryId !== bar.corpusEntryId ||
          !curTier ||
          curTier.kind !== 'intervalTier' ||
          curTier.name !== bar.tierName
        ) {
          commitSmartSplitBarState(null);
          return;
        }

        const activeRange = findIntervalRangeByBounds(
          curTier.intervals,
          bar.activeXmin,
          bar.activeXmax
        );
        if (!activeRange || activeRange.count < 2) return;

        const blankIv =
          edge === 'first'
            ? curTier.intervals[activeRange.startIndex]
            : curTier.intervals[activeRange.endIndex];
        if (!blankIv) return;

        const newActiveXmin = edge === 'first' ? blankIv.xmax : bar.activeXmin;
        const newActiveXmax = edge === 'first' ? bar.activeXmax : blankIv.xmin;
        if (!Number.isFinite(newActiveXmin) || !Number.isFinite(newActiveXmax) || newActiveXmax - newActiveXmin <= 0.005) {
          showToast('剩余语音范围过短，无法继续重排', true);
          return;
        }

        const tokens = bar.originalTokens;
        const sameAsCandidate =
          tokens.length === bar.activeCandidate.texts.length &&
          tokens.every((t, i) => t === bar.activeCandidate.texts[i]);
        const profile = sameAsCandidate
          ? {
              durationWeights: bar.activeCandidate.durationWeights,
              acousticClasses: bar.activeCandidate.acousticClasses
            }
          : estimateSplitSegmentsAcousticProfile(tokens, bar.activeCandidate.granularity);

        const seq = ++smartSplitRunSeqRef.current;
        const startDocVersion = curState.docVersion;
        setSmartSplitBar((prev) => (prev ? { ...prev, busy: true } : null));

        let resCuts: number[] | null = null;
        let resConfidences: number[] = [];
        let resPeaks: CandidateSplitPeak[] = bar.candidatePeaks;
        let usedAcoustic = false;

        try {
          if (audioBuffer) {
            const pauseAfterIndices = detectPauseAfterTokenIndices(bar.originalSourceText, tokens);
            const res = await alignSplitBoundariesAcoustically({
              audioBuffer,
              audioOffset: curState.audioOffset,
              xmin: newActiveXmin,
              xmax: newActiveXmax,
              granularity: bar.activeCandidate.granularity,
              durationWeights: profile.durationWeights,
              acousticClasses: profile.acousticClasses,
              pauseAfterIndices
            });
            if (res && res.usedAcoustic && res.cuts.length === tokens.length - 1) {
              resCuts = res.cuts;
              resConfidences = res.cutConfidences;
              resPeaks = res.candidatePeaks;
              usedAcoustic = true;
            }
          }

          if (seq !== smartSplitRunSeqRef.current) return;
          const latest = useEditorStore.getState();
          if (
            latest.docVersion !== startDocVersion ||
            latest.activeTabId !== bar.tabId ||
            latest.corpusActiveEntryId !== bar.corpusEntryId ||
            latest.tg.tiers[bar.tierIndex]?.name !== bar.tierName
          ) {
            commitSmartSplitBarState(null);
            return;
          }

          const speechSegs = buildIntervalsFromCuts(newActiveXmin, newActiveXmax, tokens, resCuts);
          if (!speechSegs) {
            setSmartSplitBar((prev) => (prev ? { ...prev, busy: false } : null));
            showToast('剩余语音范围过短，无法继续重排', true);
            return;
          }

          const blankSeg = { xmin: blankIv.xmin, xmax: blankIv.xmax, text: '' };
          const combinedSegs =
            edge === 'first' ? [blankSeg, ...speechSegs] : [...speechSegs, blankSeg];

          const edgeLabel = edge === 'first' ? '首格' : '末格';
          const ok = replaceIntervalRangeWithSegments(
            bar.tierIndex,
            activeRange.startIndex,
            activeRange.endIndex,
            combinedSegs,
            {
              title: `${edgeLabel}标为空白并重排`,
              selectIndex: edge === 'first' ? activeRange.startIndex + 1 : activeRange.startIndex,
              toastMessage: usedAcoustic
                ? `已将${edgeLabel}标为空白，其余范围按声音重排 ${tokens.length} 字`
                : `已将${edgeLabel}标为空白，其余范围按等分重排 ${tokens.length} 字`
            }
          );
          if (!ok) {
            setSmartSplitBar((prev) => (prev ? { ...prev, busy: false } : null));
            return;
          }

          const postState = useEditorStore.getState();
          const postTier = postState.tg.tiers[bar.tierIndex];
          if (!postTier || postTier.kind !== 'intervalTier') return;

          const fullRange = findIntervalRangeByBounds(
            postTier.intervals,
            bar.originalXmin,
            bar.originalXmax
          );
          const nextActiveRange = findIntervalRangeByBounds(
            postTier.intervals,
            newActiveXmin,
            newActiveXmax
          );
          if (!fullRange || !nextActiveRange) return;

          const nextCuts: number[] = [];
          const nextConfidences: number[] = [];
          for (let i = fullRange.startIndex; i < fullRange.endIndex; i += 1) {
            nextCuts.push(postTier.intervals[i].xmax);
            const isSpeechInterior =
              i >= nextActiveRange.startIndex && i < nextActiveRange.endIndex;
            if (isSpeechInterior && usedAcoustic) {
              const speechCutIdx = i - nextActiveRange.startIndex;
              nextConfidences.push(resConfidences[speechCutIdx] ?? 1);
            } else {
              nextConfidences.push(1);
            }
          }

          const nextBar: SmartSplitBarState = {
            ...bar,
            startItemIndex: fullRange.startIndex,
            currentCount: fullRange.count,
            activeXmin: newActiveXmin,
            activeXmax: newActiveXmax,
            usedAcoustic: bar.usedAcoustic || usedAcoustic,
            cuts: nextCuts,
            cutConfidences: nextConfidences,
            candidatePeaks: resPeaks,
            pinnedCutTimes: new Map(),
            docVersionAtCommit: postState.docVersion,
            busy: false
          };
          commitSmartSplitBarState(nextBar);
        } catch {
          if (seq === smartSplitRunSeqRef.current) {
            setSmartSplitBar((prev) => (prev ? { ...prev, busy: false } : null));
          }
        }
      },
      [audioBuffer, replaceIntervalRangeWithSegments, commitSmartSplitBarState, showToast]
    );

    const handleReviewRefillTexts = useCallback(() => {
      const bar = smartSplitBarRef.current;
      if (!bar || bar.busy || bar.originalTokens.length === 0) return;
      const curState = useEditorStore.getState();
      const curTier = curState.tg.tiers[bar.tierIndex];
      if (
        curState.activeTabId !== bar.tabId ||
        curState.corpusActiveEntryId !== bar.corpusEntryId ||
        !curTier ||
        curTier.kind !== 'intervalTier' ||
        curTier.name !== bar.tierName
      ) {
        commitSmartSplitBarState(null);
        return;
      }

      const activeRange = findIntervalRangeByBounds(
        curTier.intervals,
        bar.activeXmin,
        bar.activeXmax
      );
      if (!activeRange || activeRange.count < 1) return;

      const refill = computeSequentialRefill(bar.originalTokens, activeRange.count);
      if (!refill) return;

      const toastMsg =
        refill.relation === 'exact'
          ? `已按顺序重填 ${bar.originalTokens.length} 个文字`
          : refill.relation === 'excess'
            ? `已重填 ${bar.originalTokens.length} 个文字，末尾多出 ${refill.diffCount} 格已留空`
            : `当前比原文少 ${refill.diffCount} 格，补切后再点「按顺序重填文字」即可自动归位`;

      const alreadyAligned = refill.texts.every(
        (txt, i) => curTier.intervals[activeRange.startIndex + i]?.text === txt
      );
      if (alreadyAligned) {
        showToast(
          refill.relation === 'shortage'
            ? toastMsg
            : `当前 ${bar.originalTokens.length} 个文字已按顺序对齐`
        );
        return;
      }

      const ok = refillIntervalRangeTexts(
        bar.tierIndex,
        activeRange.startIndex,
        activeRange.endIndex,
        refill.texts,
        {
          title: '按顺序重填文字',
          toastMessage: toastMsg
        }
      );
      if (!ok) return;

      const postState = useEditorStore.getState();
      commitSmartSplitBarState({
        ...bar,
        docVersionAtCommit: postState.docVersion,
        busy: false
      });
    }, [refillIntervalRangeTexts, commitSmartSplitBarState, showToast]);

    const handleReviewRealignRemaining = useCallback(async () => {
      const bar = smartSplitBarRef.current;
      if (!bar || bar.busy || !bar.usedAcoustic || !audioBuffer || bar.pinnedCutTimes.size === 0) {
        return;
      }
      const curState = useEditorStore.getState();
      const curTier = curState.tg.tiers[bar.tierIndex];
      if (
        curState.activeTabId !== bar.tabId ||
        curState.corpusActiveEntryId !== bar.corpusEntryId ||
        !curTier ||
        curTier.kind !== 'intervalTier' ||
        curTier.name !== bar.tierName
      ) {
        commitSmartSplitBarState(null);
        return;
      }
      const fullRange = findIntervalRangeByBounds(
        curTier.intervals,
        bar.originalXmin,
        bar.originalXmax
      );
      const activeRange = findIntervalRangeByBounds(
        curTier.intervals,
        bar.activeXmin,
        bar.activeXmax
      );
      if (!fullRange || !activeRange || activeRange.count < 2) {
        return;
      }

      const leadingOffset = activeRange.startIndex - fullRange.startIndex;
      const currentTexts = curTier.intervals
        .slice(activeRange.startIndex, activeRange.endIndex + 1)
        .map((iv) => iv.text);

      const pinnedCuts: PinnedCut[] = Array.from(bar.pinnedCutTimes.entries())
        .map(([globalIdx, timeSec]) => ({ cutIndex: globalIdx - leadingOffset, timeSec }))
        .filter((p) => p.cutIndex >= 0 && p.cutIndex < currentTexts.length - 1)
        .sort((a, b) => a.cutIndex - b.cutIndex);
      if (pinnedCuts.length === 0) {
        showToast('请在有效语音范围内调整至少一道边界后再重排');
        return;
      }

      const sameTexts =
        currentTexts.length === bar.activeCandidate.texts.length &&
        currentTexts.every((t, i) => t === bar.activeCandidate.texts[i]);
      const profile = sameTexts
        ? {
            durationWeights: bar.activeCandidate.durationWeights,
            acousticClasses: bar.activeCandidate.acousticClasses
          }
        : estimateSplitSegmentsAcousticProfile(currentTexts, bar.activeCandidate.granularity);

      const seq = ++smartSplitRunSeqRef.current;
      setSmartSplitBar((prev) => (prev ? { ...prev, busy: true } : null));

      try {
        const pauseAfterIndices = detectPauseAfterTokenIndices(
          bar.originalSourceText,
          currentTexts
        );
        const res = await alignSplitBoundariesAcoustically({
          audioBuffer,
          audioOffset: curState.audioOffset,
          xmin: bar.activeXmin,
          xmax: bar.activeXmax,
          granularity: bar.activeCandidate.granularity,
          durationWeights: profile.durationWeights,
          acousticClasses: profile.acousticClasses,
          pauseAfterIndices,
          pinnedCuts
        });

        if (seq !== smartSplitRunSeqRef.current) return;
        const latest = useEditorStore.getState();
        if (
          latest.docVersion !== bar.docVersionAtCommit ||
          latest.activeTabId !== bar.tabId ||
          latest.corpusActiveEntryId !== bar.corpusEntryId ||
          latest.tg.tiers[bar.tierIndex]?.name !== bar.tierName
        ) {
          commitSmartSplitBarState(null);
          return;
        }

        if (!res || !res.usedAcoustic || res.cuts.length !== currentTexts.length - 1) {
          setSmartSplitBar((prev) => (prev ? { ...prev, busy: false } : null));
          showToast('当前范围声音信号较弱，未调整其余边界');
          return;
        }

        const ok = replaceContiguousSelectionWithCuts(
          bar.tierIndex,
          activeRange.startIndex,
          activeRange.endIndex,
          currentTexts,
          res.cuts,
          { label: '按已调边界重排其余' }
        );
        if (!ok) {
          setSmartSplitBar((prev) => (prev ? { ...prev, busy: false } : null));
          return;
        }

        const postState = useEditorStore.getState();
        const postTier = postState.tg.tiers[bar.tierIndex];
        if (!postTier || postTier.kind !== 'intervalTier') return;

        const postFullRange = findIntervalRangeByBounds(
          postTier.intervals,
          bar.originalXmin,
          bar.originalXmax
        );
        const postActiveRange = findIntervalRangeByBounds(
          postTier.intervals,
          bar.activeXmin,
          bar.activeXmax
        );
        if (!postFullRange || !postActiveRange) return;

        const postLeadingOffset = postActiveRange.startIndex - postFullRange.startIndex;
        const committedCuts: number[] = [];
        const nextConfidences: number[] = [];
        for (let i = postFullRange.startIndex; i < postFullRange.endIndex; i += 1) {
          committedCuts.push(postTier.intervals[i].xmax);
          if (i >= postActiveRange.startIndex && i < postActiveRange.endIndex) {
            nextConfidences.push(res.cutConfidences[i - postActiveRange.startIndex] ?? 1);
          } else {
            nextConfidences.push(1);
          }
        }

        const nextPinned = new Map<number, number>();
        for (const p of pinnedCuts) {
          const globalCutIdx = p.cutIndex + postLeadingOffset;
          const committed = committedCuts[globalCutIdx] ?? p.timeSec;
          nextPinned.set(globalCutIdx, committed);
          if (globalCutIdx < nextConfidences.length) {
            nextConfidences[globalCutIdx] = 1;
          }
        }

        const nextBar: SmartSplitBarState = {
          ...bar,
          startItemIndex: postFullRange.startIndex,
          currentCount: postFullRange.count,
          cuts: committedCuts,
          cutConfidences: nextConfidences,
          candidatePeaks: res.candidatePeaks,
          pinnedCutTimes: nextPinned,
          docVersionAtCommit: postState.docVersion,
          busy: false
        };
        commitSmartSplitBarState(nextBar);
      } catch {
        if (seq === smartSplitRunSeqRef.current) {
          setSmartSplitBar((prev) => (prev ? { ...prev, busy: false } : null));
        }
      }
    }, [audioBuffer, replaceContiguousSelectionWithCuts, commitSmartSplitBarState, showToast]);

    const runRealignContiguousSelection = useCallback(async (): Promise<boolean> => {
      if (!audioBuffer || multiAnalysis.topology !== 'single-tier-contiguous') return false;
      const unit = multiAnalysis.units[0];
      if (!unit) return false;

      const startState = useEditorStore.getState();
      const tier = startState.tg.tiers[unit.tierIndex];
      if (!tier || tier.kind !== 'intervalTier') return false;

      const startIndex = unit.startItemIndex;
      const endIndex = unit.endItemIndex;
      if (endIndex <= startIndex || endIndex >= tier.intervals.length) return false;

      const slice = tier.intervals.slice(startIndex, endIndex + 1);
      const spanXmin = slice[0].xmin;
      const spanXmax = slice[slice.length - 1].xmax;
      if (!Number.isFinite(spanXmin) || !Number.isFinite(spanXmax) || spanXmax <= spanXmin) {
        return false;
      }

      const nonEmptyEntries = slice
        .map((iv, idx) => ({ idx, raw: iv.text, trimmed: iv.text.trim() }))
        .filter((e) => e.trimmed.length > 0);

      let targetTexts: string[] = [];
      let granularity: SmartSplitGranularity = 'syllable';
      let durationWeights: number[] = [];
      let acousticClasses: AcousticSegmentClass[] = [];
      let sourceText = '';
      let activeCandidate: SmartSplitCandidate;
      let alternatives: SmartSplitCandidate[] = [];

      if (nonEmptyEntries.length >= 2) {
        targetTexts = nonEmptyEntries.map((e) => e.raw);
        granularity = inferGranularityForTexts(targetTexts, tier.name);
        const profile = estimateSplitSegmentsAcousticProfile(targetTexts, granularity);
        durationWeights = profile.durationWeights;
        acousticClasses = profile.acousticClasses;

        // Reconstruct sourceText preserving empty-interval gaps as double-spaces for pause detection
        const pieces: string[] = [];
        for (let i = 0; i < nonEmptyEntries.length; i += 1) {
          if (i > 0) {
            const hadEmptyGap = nonEmptyEntries[i].idx - nonEmptyEntries[i - 1].idx > 1;
            pieces.push(hadEmptyGap ? '  ' : ' ');
          }
          pieces.push(nonEmptyEntries[i].raw);
        }
        sourceText = pieces.join('');
        activeCandidate = {
          id: `realign-${granularity}`,
          strategyLabel: '按声音',
          menuLabel: `重新按声音对齐（${targetTexts.length} 段）`,
          switchLabel: `按声音对齐 ${targetTexts.length} 段`,
          granularity,
          texts: targetTexts,
          durationWeights,
          acousticClasses,
          confidence: 1,
          reason: ''
        };
      } else if (nonEmptyEntries.length === 1) {
        const singleRaw = nonEmptyEntries[0].raw;
        const decoded = decodeTrigraphGlossSync(singleRaw);
        const peers = collectPeerTexts(tier.intervals, startIndex, 20);
        const plan = inferSmartSplit(singleRaw, decoded, {
          tierName: tier.name,
          peerTexts: peers,
          hasAudio: true
        });
        if (!plan.primary || plan.primary.texts.length < 2) {
          showToast('请至少选中两段含文字的区间，或一段可拆分的文字');
          return false;
        }
        activeCandidate = plan.primary;
        alternatives = plan.alternatives;
        targetTexts = plan.primary.texts;
        granularity = plan.primary.granularity;
        durationWeights = plan.primary.durationWeights;
        acousticClasses = plan.primary.acousticClasses;
        sourceText = resolveSplitSourceText(singleRaw, decoded).text;
      } else {
        showToast('选中的区间均为空白，无法按声音对齐文字');
        return false;
      }

      const seq = ++smartSplitRunSeqRef.current;
      const startTabId = startState.activeTabId;
      const startCorpusEntryId = startState.corpusActiveEntryId;
      const startDocVersion = startState.docVersion;
      const originCursor = startState.history.cursor;
      const originEntryId = getHistoryEntryKey(startState.history);

      try {
        const pauseAfterIndices = detectPauseAfterTokenIndices(sourceText, targetTexts);
        const res = await alignSplitBoundariesAcoustically({
          audioBuffer,
          audioOffset: startState.audioOffset,
          xmin: spanXmin,
          xmax: spanXmax,
          granularity,
          durationWeights,
          acousticClasses,
          pauseAfterIndices
        });

        if (seq !== smartSplitRunSeqRef.current) return false;
        const latest = useEditorStore.getState();
        if (
          latest.docVersion !== startDocVersion ||
          latest.activeTabId !== startTabId ||
          latest.corpusActiveEntryId !== startCorpusEntryId
        ) {
          return false;
        }

        if (!res || !res.usedAcoustic || res.cuts.length !== targetTexts.length - 1) {
          showToast('当前范围声音信号较弱，未找到清晰切分点');
          return false;
        }

        const ok = replaceContiguousSelectionWithCuts(
          unit.tierIndex,
          startIndex,
          endIndex,
          targetTexts,
          res.cuts,
          { label: '重新按声音对齐' }
        );
        if (!ok) return false;

        clearMultiSelection();
        const postState = useEditorStore.getState();
        const postTier = postState.tg.tiers[unit.tierIndex];
        const committedCuts =
          postTier?.kind === 'intervalTier'
            ? Array.from({ length: targetTexts.length - 1 }, (_, i) => {
                const iv = postTier.intervals[startIndex + i];
                return iv ? iv.xmax : res.cuts[i];
              })
            : res.cuts;

        const sessionId = ++reviewSessionSeqRef.current;
        const nextBar: SmartSplitBarState = {
          sessionId,
          originCursor,
          originEntryId,
          tierIndex: unit.tierIndex,
          tierName: postTier?.name ?? tier.name,
          startItemIndex: startIndex,
          currentCount: targetTexts.length,
          originalXmin: spanXmin,
          originalXmax: spanXmax,
          activeXmin: spanXmin,
          activeXmax: spanXmax,
          originalTokens: [...targetTexts],
          originalSourceText: sourceText,
          activeCandidate,
          alternatives,
          usedAcoustic: true,
          useAcousticPref: true,
          cuts: committedCuts,
          cutConfidences: res.cutConfidences,
          candidatePeaks: res.candidatePeaks,
          pinnedCutTimes: new Map(),
          docVersionAtCommit: postState.docVersion,
          tabId: postState.activeTabId,
          corpusEntryId: postState.corpusActiveEntryId,
          busy: false
        };
        commitSmartSplitBarState(nextBar, { clearHistoryMap: true });
        return true;
      } catch {
        showToast('重新按声音对齐失败，请重试', true);
        return false;
      }
    }, [
      audioBuffer,
      multiAnalysis,
      replaceContiguousSelectionWithCuts,
      clearMultiSelection,
      commitSmartSplitBarState,
      showToast
    ]);

    // Close inline editor & drag overlays immediately when entering read-only mode
    useEffect(() => {
      if (mode === 'read') {
        activeDragCancelRef.current?.();
        pendingInlineOpenRef.current = null;
        hoverSnapRef.current = null;
        svgRef.current?.classList.remove('shift-split');
        if (inlineTargetRef.current) closeInlineRef.current(true);
        setScrubPreviewing(false);
        setDragPreview(null);
        setIntervalDragPreview(null);
        setLoupeAnchor(null);
      }
    }, [mode]);

    // Close context menu when GlobalContextMenu opens or user clicks outside
    useEffect(() => {
      const onCloseStage = () => setCtxMenu(null);
      const onPointerDown = (e: PointerEvent) => {
        if ((e.target as HTMLElement | null)?.closest('.context-menu, .ctx-submenu-panel')) return;
        setCtxMenu(null);
      };
      window.addEventListener('tg-close-stage-ctx', onCloseStage);
      document.addEventListener('pointerdown', onPointerDown, true);
      return () => {
        window.removeEventListener('tg-close-stage-ctx', onCloseStage);
        document.removeEventListener('pointerdown', onPointerDown, true);
      };
    }, []);

    // Stage ResizeObserver (measures unzoomed CSS viewport of #stage so canvasScale is independent of uiScale)
    useEffect(() => {
      const el = stageRef.current;
      if (!el) return;
      const updateSize = () => {
        const z = uiScale > 0 ? uiScale : 1;
        const rect = el.getBoundingClientRect();
        const w = el.clientWidth > 0 ? el.clientWidth * z : rect.width || window.innerWidth;
        const h = el.clientHeight > 0 ? el.clientHeight * z : rect.height || window.innerHeight;
        setStageW(w);
        setStageH(h);
        const sidePad = w < 480 ? 12 : 24;
        setStageAvailableWidth(Math.max(260, Math.round(w - sidePad)));
      };
      updateSize();
      const raf = requestAnimationFrame(updateSize);
      const ro = new ResizeObserver(updateSize);
      ro.observe(el);
      return () => {
        cancelAnimationFrame(raf);
        ro.disconnect();
      };
    }, [uiScale, setStageAvailableWidth]);

    // Prefetch trigraphs from Rust tg-core whenever document changes
    useEffect(() => {
      let cancelled = false;
      void prefetchTrigraphCache(tg, getPlatformBridge()).then(() => {
        if (cancelled) return;
        const nextVersion = getTrigraphCacheVersion();
        if (nextVersion !== layoutTrigraphVersionRef.current) {
          setTrigraphTick(nextVersion);
        }
      });
      return () => {
        cancelled = true;
      };
    }, [tg, docVersion]);

    const activeTab = useMemo(
      () => tabs.find((t) => t.id === activeTabId) ?? null,
      [tabs, activeTabId]
    );

    // Compute ScoreLayout
    const layout = useMemo(() => {
      layoutTrigraphVersionRef.current = getTrigraphCacheVersion();
      const sidePad = stageW < 480 ? 12 : 24;
      const availableW = Math.max(260, stageW - sidePad);
      const effWidth =
        wrapMode === 'auto'
          ? widthAutoFit
            ? availableW
            : Math.min(targetWidth, availableW)
          : widthAutoFit
            ? availableW
            : targetWidth;
      const domMin = viewDomain && Number.isFinite(viewDomain.min) ? viewDomain.min : tg.xmin;
      const domMax = viewDomain && Number.isFinite(viewDomain.max) ? viewDomain.max : tg.xmax;
      const visibleDur = Number.isFinite(domMax - domMin) ? Math.max(0, domMax - domMin) : 0;
      const shortAudioMode = activeTab?.kind === 'corpus' && visibleDur > 0 && visibleDur <= 2.5;
      return computeLayout(tg, {
        wrapMode,
        targetWidth: effWidth,
        hasAudio: Boolean(audioName && audioBuffer),
        audioBuffer,
        audioOffset,
        showSpectrogram,
        tierOrder,
        scaleMode,
        tierScaleOverrides,
        tickPrecision,
        tickFixedDecimals,
        viewDomain,
        mode,
        hiddenTierIndices,
        isInteractive: true,
        floatingBarMode: mode === 'edit' && editInspectorMode === 'floating',
        allowSingleCompress: wrapMode === 'single' && !widthAutoFit,
        viewportHeight: stageH,
        shortAudioMode
      });
    }, [
      tg,
      trigraphTick,
      stageW,
      stageH,
      wrapMode,
      targetWidth,
      widthAutoFit,
      audioName,
      audioBuffer,
      audioOffset,
      showSpectrogram,
      tierOrder,
      scaleMode,
      tierScaleOverrides,
      tickPrecision,
      tickFixedDecimals,
      viewDomain,
      mode,
      editInspectorMode,
      hiddenTierIndices,
      activeTab?.kind
    ]);

    const layoutRef = useRef<ScoreLayout>(layout);
    layoutRef.current = layout;

    const svgHeight = useMemo(() => {
      if (!styleDoc.showLegendInExport || layout.width <= 0 || layout.height <= 0) {
        return layout.height;
      }
      const items = buildStyleLegendItems(styleDoc, tg);
      if (items.length === 0) return layout.height;
      const boxX = layout.padX;
      const innerAvailW = Math.max(180, layout.width - layout.padX * 2);
      const boxW = layout.width > 1200 ? Math.min(840, innerAvailW) : innerAvailW;
      const itemFont = `9px ${SANS_FONT_STACK}`;
      const swatchW = 14;
      const swatchGap = 5;
      const itemGapX = 14;
      const rowH = 16;
      const baseBottom = layout.height - layout.padBottom;
      const rowsTopY = baseBottom + 8 + 9;
      let curX = boxX;
      let curRow = 0;
      for (const item of items) {
        const labelW = Math.ceil(measurePx(item.label, itemFont));
        const entryW = swatchW + swatchGap + labelW;
        if (curX > boxX && curX + entryW > boxX + boxW) {
          curX = boxX;
          curRow += 1;
        }
        curX += entryW + itemGapX;
      }
      const contentEndY = rowsTopY + (curRow + 1) * rowH;
      const extraHeight = Math.ceil(contentEndY + 6 - baseBottom);
      return Math.ceil(layout.height + extraHeight);
    }, [layout, styleDoc, tg]);

    const svgHeightRef = useRef<number>(svgHeight);
    svgHeightRef.current = svgHeight;

    useEffect(() => {
      if (wrapMode === 'auto') {
        autoSwitchedToSingleRef.current = false;
      }
    }, [wrapMode]);

    useEffect(() => {
      autoSwitchedToSingleRef.current = false;
    }, [activeTabId]);

    const syncPlayheadDom = useCallback(
      (
        t: number,
        isVisible: boolean,
        curPlayRange: { start: number; end: number } | null
      ) => {
        const phSvg = playheadSvgRef.current;
        const phPath = playheadPathRef.current;
        const phCap = playheadCapRef.current;
        const curLayout = layoutRef.current;
        if (!phSvg || !phPath || !phCap) return;

        const hidePlayhead = () => {
          if (playheadVisibleRef.current !== false) {
            phSvg.style.display = 'none';
            playheadVisibleRef.current = false;
          }
        };

        if (!isVisible || !Number.isFinite(t) || curLayout.bands.length === 0) {
          hidePlayhead();
          return;
        }

        const isRangeEndEdge = Boolean(
          curPlayRange &&
            curPlayRange.end > curPlayRange.start &&
            Math.abs(t - curPlayRange.end) < 1e-9
        );
        const bi = findBandIndexForTime(
          curLayout.bands,
          t,
          isRangeEndEdge,
          lastPlayheadBandIdxRef.current
        );
        if (bi < 0) {
          hidePlayhead();
          return;
        }
        lastPlayheadBandIdxRef.current = bi;
        const band = curLayout.bands[bi];

        const bandTop = Math.floor(band.linearY - 6);
        const bandH = Math.max(1, Math.ceil(band.tiersBottomY + 6 - bandTop));
        const bandKey = `${bi}|${bandTop}|${bandH}|${curLayout.width}`;
        if (bandKey !== lastPlayheadBandKeyRef.current) {
          lastPlayheadBandKeyRef.current = bandKey;
          phSvg.setAttribute('width', String(curLayout.width));
          phSvg.setAttribute('height', String(bandH));
          phSvg.setAttribute('viewBox', `0 ${bandTop} ${curLayout.width} ${bandH}`);
          phSvg.style.transform = `translate3d(0, ${bandTop}px, 0)`;
        }

        const geom = buildPlayheadGeometry(band, t, curLayout.hideTicks);
        phPath.setAttribute('d', geom.pathD);
        phCap.setAttribute('points', geom.capPoints);

        if (playheadVisibleRef.current !== true) {
          phSvg.style.display = 'block';
          playheadVisibleRef.current = true;
        }
      },
      []
    );

    const maybeAutoFollowPlayhead = useCallback(
      (t: number, isPlaying: boolean, shouldFollow: boolean, force = false) => {
        if (!isPlaying || !shouldFollow || !Number.isFinite(t)) return;
        const now = performance.now();
        if (!force && now - lastAutoScrollMsRef.current < 240) return;

        const curLayout = layoutRef.current;
        const stageEl = stageRef.current;
        const sheetEl = sheetRef.current;
        if (!stageEl || !sheetEl || curLayout.bands.length === 0) return;

        const bi = findBandIndexForTime(
          curLayout.bands,
          t,
          false,
          lastAutoFollowBandIdxRef.current
        );
        if (bi < 0) return;

        // Throttle DOM geometry reads (getBoundingClientRect) so visible steady-state playback
        // NEVER forces a synchronous reflow on every 60fps rAF tick; still respond immediately on band wrap.
        const bandChanged = bi !== lastAutoFollowBandIdxRef.current;
        if (!force && !bandChanged && now - lastAutoFollowCheckMsRef.current < 120) {
          return;
        }
        lastAutoFollowCheckMsRef.current = now;
        lastAutoFollowBandIdxRef.current = bi;

        const band = curLayout.bands[bi];
        const stageRect = stageEl.getBoundingClientRect();
        const sheetRect = sheetEl.getBoundingClientRect();
        const fallbackZoom = getViewportZoom();
        const zStage =
          stageEl.offsetWidth > 0 && stageRect.width > 0
            ? stageRect.width / stageEl.offsetWidth
            : fallbackZoom;
        const zSheet =
          sheetEl.offsetWidth > 0 && sheetRect.width > 0
            ? sheetRect.width / sheetEl.offsetWidth
            : fallbackZoom;
        const x = fastElasticXInBand(band, t);
        const pxInStage = (sheetRect.left + x * zSheet - stageRect.left) / zStage;
        const bandTopInStage = (sheetRect.top + band.linearY * zSheet - stageRect.top) / zStage;
        const bandBotInStage = (sheetRect.top + band.tiersBottomY * zSheet - stageRect.top) / zStage;

        const viewW = stageEl.clientWidth;
        const viewH = stageEl.clientHeight;
        const maxScrollLeft = Math.max(0, stageEl.scrollWidth - viewW);
        const maxScrollTop = Math.max(0, stageEl.scrollHeight - viewH);
        const marginX = Math.min(84, viewW * 0.18);
        const marginY = 24;

        let nextLeft = stageEl.scrollLeft;
        let nextTop = stageEl.scrollTop;

        if (maxScrollLeft > 0 && (pxInStage < marginX || pxInStage > viewW - marginX)) {
          nextLeft = Math.max(
            0,
            Math.min(maxScrollLeft, stageEl.scrollLeft + (pxInStage - viewW * 0.25))
          );
        }

        if (maxScrollTop > 0) {
          const bandH = Math.max(0, bandBotInStage - bandTopInStage);
          if (bandH >= viewH - marginY * 2) {
            const alreadyCoveringView = bandTopInStage <= viewH * 0.35 && bandBotInStage >= viewH * 0.65;
            if (!alreadyCoveringView) {
              nextTop = Math.max(
                0,
                Math.min(maxScrollTop, stageEl.scrollTop + (bandTopInStage - 16))
              );
            }
          } else if (bandTopInStage < marginY) {
            nextTop = Math.max(
              0,
              Math.min(maxScrollTop, stageEl.scrollTop + (bandTopInStage - marginY))
            );
          } else if (bandBotInStage > viewH - marginY) {
            nextTop = Math.max(
              0,
              Math.min(maxScrollTop, stageEl.scrollTop + (bandBotInStage - (viewH - marginY)))
            );
          }
        }

        const needsScroll =
          Math.abs(nextLeft - stageEl.scrollLeft) > 8 || Math.abs(nextTop - stageEl.scrollTop) > 8;

        if (needsScroll) {
          lastAutoScrollMsRef.current = now;
          stageEl.scrollTo({ left: nextLeft, top: nextTop, behavior: 'smooth' });
        }
      },
      []
    );

    // Lightweight 60–120fps isolated playbackClock subscription: ZERO Zustand fanout & ZERO React re-renders!
    useEffect(() => {
      const initClock = getPlaybackClock();
      const initStore = useEditorStore.getState();
      currentTimeRef.current = initClock.currentTime;
      showPlayheadRef.current = initClock.showPlayhead;
      playingRef.current = initStore.playing;
      syncPlayheadDom(initClock.currentTime, initClock.showPlayhead, initStore.playRange);

      const unsubClock = subscribePlaybackClock((clk, prevClk) => {
        currentTimeRef.current = clk.currentTime;
        showPlayheadRef.current = clk.showPlayhead;
        const st = useEditorStore.getState();
        syncPlayheadDom(clk.currentTime, clk.showPlayhead, st.playRange);
        if (clk.currentTime !== prevClk.currentTime && st.playing) {
          maybeAutoFollowPlayhead(clk.currentTime, true, st.followPlayhead, false);
          if (st.followPlayhead) {
            const bi = findBandIndexForTime(layoutRef.current.bands, clk.currentTime, false);
            if (bi >= 0 && bi !== lastPlaybackBandIdxRef.current) {
              lastPlaybackBandIdxRef.current = bi;
              const curRange = visibleBandRangeRef.current;
              if (!curRange || bi >= curRange.end - DEFAULT_SPEC_PLAYBACK_LOOKAHEAD_BANDS) {
                requestSpectrogramWindowRef.current();
              }
            }
          }
        }
      });

      const unsubStore = useEditorStore.subscribe((state, prevState) => {
        playingRef.current = state.playing;
        followPlayheadRef.current = state.followPlayhead;
        if (state.playRange !== prevState.playRange) {
          const clk = getPlaybackClock();
          syncPlayheadDom(clk.currentTime, clk.showPlayhead, state.playRange);
        }
        if (state.playing && !prevState.playing) {
          lastPlaybackBandIdxRef.current = -1;
          maybeAutoFollowPlayhead(getPlaybackClock().currentTime, true, state.followPlayhead, true);
          if (state.followPlayhead) {
            requestSpectrogramWindowRef.current();
          }
        }
      });
      return () => {
        unsubClock();
        unsubStore();
      };
    }, [syncPlayheadDom, maybeAutoFollowPlayhead]);

    // Trigger auto-follow check if followPlayhead/layout/canvasScale toggles mid-playback
    useEffect(() => {
      if (playingRef.current) {
        maybeAutoFollowPlayhead(currentTimeRef.current, true, followPlayhead, true);
        if (followPlayhead) {
          requestSpectrogramWindowRef.current();
        }
      }
    }, [followPlayhead, layout, canvasScale, maybeAutoFollowPlayhead]);

    // P1-4: Preserve visual screen anchor after boundary/point drag commit triggers elastic layout reflow
    useLayoutEffect(() => {
      const anchor = pendingDragAnchorRef.current;
      if (!anchor) return;
      pendingDragAnchorRef.current = null;
      const stageEl = stageRef.current;
      const svg = svgRef.current;
      if (!stageEl || !svg || layout.width <= 0 || layout.height <= 0) return;

      const updatedBand =
        layout.bands.find(
          (b) =>
            b.bandIndex === anchor.bandIndex &&
            anchor.time >= b.startT - 1e-9 &&
            anchor.time <= b.endT + 1e-9
        ) ??
        layout.bands.find(
          (b) => anchor.time >= b.startT - 1e-9 && anchor.time <= b.endT + 1e-9
        );
      if (!updatedBand) return;

      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const scaleX = rect.width / layout.width;
      const scaleY = rect.height / (svgHeightRef.current || layout.height);
      const newSvgX =
        anchor.tierIndex !== undefined
          ? xForTierTime(updatedBand, anchor.tierIndex, anchor.time)
          : elasticXInBand(updatedBand, anchor.time);
      const newSvgY = (updatedBand.tiersTopY + updatedBand.tiersBottomY) / 2;
      const newClientX = rect.left + newSvgX * scaleX;
      const newClientY = rect.top + newSvgY * scaleY;
      const zStage = getElementRectScale(stageEl);
      const dx = (newClientX - anchor.clientX) / zStage;
      const dy = (newClientY - anchor.clientY) / zStage;
      if (Math.abs(dx) > 4) {
        stageEl.scrollLeft += dx;
      }
      if (Math.abs(dy) > 4) {
        stageEl.scrollTop += dy;
      }
    }, [layout]);

    useEffect(() => {
      setLayoutStore(layout);
    }, [layout, setLayoutStore]);

    const f0RangeOverride = useMemo(
      () => resolveF0RangeOverride(f0RangeMode, f0RangeCustom),
      [f0RangeMode, f0RangeCustom]
    );

    const canvasScaleRef = useRef<number>(canvasScale);
    canvasScaleRef.current = canvasScale;
    const prevSpecCanvasScaleRef = useRef<number>(canvasScale);
    const visibleBandRangeRef = useRef<VisibleBandRange | null>(null);
    const specHydrateDepsRef = useRef({ analysis, showSpectrogram, audioName, maxFreq });
    specHydrateDepsRef.current = { analysis, showSpectrogram, audioName, maxFreq };

    const applyEditingCloakToSvg = useCallback((svg: SVGSVGElement, target: InlineTarget | null) => {
      svg.querySelectorAll('.editing-cloak').forEach((n) => n.classList.remove('editing-cloak'));
      if (!target) return;
      if (target.kind === 'interval') {
        svg
          .querySelectorAll(
            `[data-role="interval"][data-tier="${target.tierIndex}"][data-idx="${target.itemIndex}"] [data-text-node]`
          )
          .forEach((n) => n.classList.add('editing-cloak'));
      } else if (target.kind === 'point') {
        svg
          .querySelectorAll(
            `[data-role="point"][data-tier="${target.tierIndex}"][data-idx="${target.itemIndex}"] [data-text-node]`
          )
          .forEach((n) => n.classList.add('editing-cloak'));
      } else if (target.kind === 'tier-name') {
        const n = svg.querySelector(`[data-tier-name-node="${target.tierIndex}"]`);
        if (n) n.classList.add('editing-cloak');
      }
    }, []);

    const computeActiveBandWindow = useCallback((targetLayout: ScoreLayout): VisibleBandRange | null => {
      if (targetLayout.bands.length === 0) return null;
      const stageEl = stageRef.current;
      const sheetEl = sheetRef.current;
      let viewTopY = 0;
      let viewBotY = typeof window !== 'undefined' ? window.innerHeight || 900 : 900;
      if (stageEl) {
        const zStage = getElementRectScale(stageEl);
        const zSheet =
          sheetEl && sheetEl.offsetWidth > 0
            ? getElementRectScale(sheetEl)
            : Math.max(0.05, canvasScaleRef.current || 1);
        const ratio = zSheet > 0 ? zStage / zSheet : 1;
        const clientH = stageEl.clientHeight > 0 ? stageEl.clientHeight : viewBotY;
        viewTopY = stageEl.scrollTop * ratio;
        viewBotY = (stageEl.scrollTop + clientH) * ratio;
      }
      return computeVisibleBandRange(
        targetLayout.bands,
        viewTopY,
        viewBotY,
        DEFAULT_BAND_OVERSCAN_PX
      );
    }, []);

    const hydrateSpecUrlsForRange = useCallback(
      (targetLayout: ScoreLayout, range: VisibleBandRange | null): Map<number, string> => {
        const urls = new Map<number, string>();
        const {
          analysis: curAnalysis,
          showSpectrogram: curShowSpec,
          audioName: curAudioName,
          maxFreq: curMaxFreq
        } = specHydrateDepsRef.current;
        if (!curAnalysis || !curShowSpec || !curAudioName || !range) return urls;
        const dpr = quantizeSpectrogramDpr(
          (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1) *
            Math.max(1, canvasScaleRef.current)
        );
        const start = Math.max(0, range.start);
        const end = Math.min(targetLayout.bands.length - 1, range.end);
        for (let bi = start; bi <= end; bi++) {
          const band = targetLayout.bands[bi];
          if (!band || band.specH <= 0) continue;
          const maxBandDpr = Math.max(0.5, 16000 / Math.max(1, band.bandContentW));
          const bandDpr = Math.min(dpr, maxBandDpr);
          const bandDprKey = bandDpr.toFixed(2);
          const segSig = band.linearSegs.map((s) => `${s.t0}:${s.t1}:${s.collapsed ? 1 : 0}`).join(',');
          const key = `${curAnalysis.sessionId}|${curMaxFreq}|${bandDprKey}|${Math.round(band.bandContentW)}|${band.specH}|${segSig}`;
          const cached = specCacheRef.current.get(key) ?? specUrlsRef.current.get(band.bandIndex);
          if (cached) {
            urls.set(band.bandIndex, cached);
            specUrlsRef.current.set(band.bandIndex, cached);
          }
        }
        return urls;
      },
      []
    );

    const syncVisibleBandsNow = useCallback(() => {
      const svg = svgRef.current;
      if (!svg) return;
      const curLayout = layoutRef.current;
      const nextRange = computeActiveBandWindow(curLayout);
      const prevRange = visibleBandRangeRef.current;
      if (
        prevRange &&
        nextRange &&
        prevRange.start === nextRange.start &&
        prevRange.end === nextRange.end
      ) {
        return;
      }
      visibleBandRangeRef.current = nextRange;
      const hydratedUrls = hydrateSpecUrlsForRange(curLayout, nextRange);
      const result = syncScoreSvgBandWindow(svg, nextRange, hydratedUrls);
      for (const bi of result.unmountedBands) {
        specImgMapRef.current.delete(bi);
      }
      for (const [bi, imgEl] of result.mountedSpecImages) {
        specImgMapRef.current.set(bi, imgEl);
      }
      if (result.mountedBands.length > 0 && inlineTargetRef.current) {
        applyEditingCloakToSvg(svg, inlineTargetRef.current);
      }
      flushInteractiveOverlayRef.current();
      requestSpectrogramWindowRef.current();
    }, [computeActiveBandWindow, hydrateSpecUrlsForRange, applyEditingCloakToSvg]);

    // Render virtualized screen SVG whenever structural layout changes (decoupled from canvasScale zoom & async spectrogram arrival!)
    useEffect(() => {
      const svg = svgRef.current;
      if (!svg) return;
      const st = useEditorStore.getState();

      const activeRange = computeActiveBandWindow(layout);
      visibleBandRangeRef.current = activeRange;

      // Synchronously hydrate already-cached band spectrograms for the active viewport window
      specUrlsRef.current = new Map();
      const initialSpecUrls = hydrateSpecUrlsForRange(layout, activeRange);

      const renderResult = renderScoreSvg(svg, {
        tg,
        layout,
        hasAudio: Boolean(audioName && audioBuffer),
        audioBuffer,
        audioOffset,
        analysis,
        maxFreq,
        f0RangeOverride,
        mode,
        selection,
        multiSelection,
        playRange,
        currentTime: currentTimeRef.current,
        showPlayhead: false,
        dragPreview: dragPreviewRef.current,
        intervalDragPreview: intervalDragPreviewRef.current,
        screenSpecUrls: initialSpecUrls,
        styleDoc,
        showStyleLegendPreview: styleDoc.showLegendInExport,
        vadOverlay,
        visibleBandRange: activeRange
      });

      specImgMapRef.current = new Map(renderResult.mountedSpecImages);
      if (inlineTargetRef.current) {
        applyEditingCloakToSvg(svg, inlineTargetRef.current);
      }

      // Force playhead overlay geometry refresh after layout changes
      lastPlayheadBandKeyRef.current = '';
      syncPlayheadDom(currentTimeRef.current, showPlayheadRef.current, st.playRange);
    }, [
      tg,
      layout,
      audioName,
      audioBuffer,
      audioOffset,
      analysis,
      maxFreq,
      f0RangeOverride,
      mode,
      styleDoc,
      showSpectrogram,
      syncPlayheadDom,
      computeActiveBandWindow,
      hydrateSpecUrlsForRange,
      applyEditingCloakToSvg
    ]);

    // Passive rAF-coalesced scroll listener to incrementally mount/unmount bands by viewport
    useEffect(() => {
      const stageEl = stageRef.current;
      if (!stageEl) return;
      let rafId: number | null = null;
      const onScroll = () => {
        if (rafId !== null) return;
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          syncVisibleBandsNow();
        });
      };
      stageEl.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        stageEl.removeEventListener('scroll', onScroll);
        if (rafId !== null) window.cancelAnimationFrame(rafId);
      };
    }, [syncVisibleBandsNow]);

    // Re-evaluate active band window synchronously when zoom scale or stage viewport height changes
    useEffect(() => {
      syncVisibleBandsNow();
    }, [canvasScale, uiScale, stageH, syncVisibleBandsNow]);

    // Quantized DPR bucket (1.0 / 1.5 / 2.0 / 3.0) so smooth Ctrl+Wheel zoom doesn't bust specCache on every 0.01 step
    const quantizedSpecDpr = quantizeSpectrogramDpr(
      (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1) * Math.max(1, canvasScale)
    );

    // Progressively render band spectrograms via Rust tg-dsp, prioritizing visible viewport bands first
    // and patching <image data-spec-band="..."> href in-place with ZERO full-SVG rebuilds!
    useEffect(() => {
      const scaleOnlyChange = prevSpecCanvasScaleRef.current !== canvasScale;
      prevSpecCanvasScaleRef.current = canvasScale;

      if (!analysis || !showSpectrogram || !audioName) {
        requestSpectrogramWindowRef.current = () => {};
        specUrlsRef.current = new Map();
        for (const imgEl of specImgMapRef.current.values()) {
          imgEl.setAttribute('visibility', 'hidden');
          imgEl.removeAttribute('href');
        }
        return;
      }
      let cancelled = false;
      let debounceTimer: number | null = null;
      const dpr = quantizedSpecDpr;
      const bridge = getPlatformBridge();

      const patchBandImage = (bandIndex: number, url: string) => {
        specUrlsRef.current.set(bandIndex, url);
        const imgEl = specImgMapRef.current.get(bandIndex);
        if (imgEl) {
          imgEl.setAttribute('href', url);
          imgEl.removeAttribute('visibility');
        }
      };

      const scheduler = createSpectrogramWindowScheduler({
        sessionId: analysis.sessionId,
        maxFreq,
        bridge,
        specCache: specCacheRef.current,
        cacheLimit: () => {
          const curRange = visibleBandRangeRef.current;
          const visibleSize = curRange ? curRange.end - curRange.start + 1 : 1;
          return computeSpectrogramCacheLimit(visibleSize, MAX_SPEC_CACHE_ENTRIES);
        },
        isPlaying: () => playingRef.current,
        patchBandImage,
        onError: (err) => {
          if (!cancelled) {
            console.error('Spectrogram band render failed:', err);
          }
        }
      });

      const requestCurrentWindow = () => {
        if (cancelled) return;
        const baseRange = visibleBandRangeRef.current ?? computeActiveBandWindow(layout);
        if (!baseRange) {
          void scheduler.setWindow([]);
          return;
        }
        const playbackLookaheadBands =
          playingRef.current && followPlayheadRef.current
            ? DEFAULT_SPEC_PLAYBACK_LOOKAHEAD_BANDS
            : 0;
        const targetRange = computeSpectrogramTargetWindow(layout.bands.length, baseRange, {
          overscanBands: DEFAULT_SPEC_OVERSCAN_BANDS,
          playbackLookaheadBands
        });
        if (!targetRange) {
          void scheduler.setWindow([]);
          return;
        }

        const visibleWindowSize = baseRange.end - baseRange.start + 1;
        const cacheLimit = computeSpectrogramCacheLimit(visibleWindowSize, MAX_SPEC_CACHE_ENTRIES);
        const missing: MissingSpectrogramBandJob[] = [];

        for (let bi = targetRange.start; bi <= targetRange.end; bi++) {
          const band = layout.bands[bi];
          if (!band || band.specH <= 0) continue;
          const maxBandDpr = Math.max(0.5, 16000 / Math.max(1, band.bandContentW));
          const bandDpr = Math.min(dpr, maxBandDpr);
          const bandDprKey = bandDpr.toFixed(2);
          const segSig = band.linearSegs.map((s) => `${s.t0}:${s.t1}:${s.collapsed ? 1 : 0}`).join(',');
          const key = `${analysis.sessionId}|${maxFreq}|${bandDprKey}|${Math.round(band.bandContentW)}|${band.specH}|${segSig}`;
          const cached = specCacheRef.current.get(key);
          if (cached) {
            // Refresh LRU order on cache hit & patch DOM synchronously if needed
            specCacheRef.current.delete(key);
            specCacheRef.current.set(key, cached);
            patchBandImage(band.bandIndex, cached);
          } else {
            missing.push({ band, key, bandDpr });
          }
        }

        // Prioritize bands nearest to the current viewport scroll center so visible audio renders immediately
        const stageEl = stageRef.current;
        const sheetEl = sheetRef.current;
        let viewportCenterY = 0;
        if (stageEl && sheetEl) {
          const zStage = getElementRectScale(stageEl);
          const zSheet = getElementRectScale(sheetEl);
          const ratio = zSheet > 0 ? zStage / zSheet : 1;
          viewportCenterY = (stageEl.scrollTop + stageEl.clientHeight * 0.5) * ratio;
        }
        missing.sort((a, b) => {
          const ay = (a.band.specY + a.band.specH * 0.5) - viewportCenterY;
          const by = (b.band.specY + b.band.specH * 0.5) - viewportCenterY;
          return Math.abs(ay) - Math.abs(by);
        });

        void scheduler.setWindow(missing, { cacheLimit }).catch((err) => {
          if (!cancelled) {
            console.error('Spectrogram band render failed:', err);
          }
        });
      };

      const startRender = () => {
        if (cancelled) return;
        requestSpectrogramWindowRef.current = requestCurrentWindow;
        requestCurrentWindow();
      };

      if (scaleOnlyChange) {
        // Debounce zoom DPR upgrades until wheel gesture settles (150ms)
        requestSpectrogramWindowRef.current = () => {};
        debounceTimer = window.setTimeout(startRender, 150);
      } else {
        startRender();
      }

      return () => {
        cancelled = true;
        requestSpectrogramWindowRef.current = () => {};
        if (debounceTimer !== null) window.clearTimeout(debounceTimer);
        scheduler.dispose();
      };
    }, [analysis, showSpectrogram, audioName, layout, maxFreq, uiScale, quantizedSpecDpr, computeActiveBandWindow]);

    // Fast overlay-only updates for selection, playRange, and VAD (virtualized to visibleBandRange)
    const flushInteractiveOverlay = useCallback(() => {
      const svg = svgRef.current;
      if (!svg) return;
      const layer = svg.querySelector('#selection-playhead-layer');
      renderInteractiveOverlay(layer, layout, {
        tg,
        styleDoc,
        selection,
        multiSelection,
        playRange,
        currentTime: currentTimeRef.current,
        showPlayhead: false,
        dragPreview: null,
        intervalDragPreview: null,
        hasAudio: Boolean(audioName && audioBuffer),
        vadOverlay,
        visibleBandRange: visibleBandRangeRef.current
      });
      syncPlayheadDom(currentTimeRef.current, showPlayheadRef.current, playRange);
    }, [
      layout,
      tg,
      styleDoc,
      selection,
      multiSelection,
      playRange,
      audioName,
      audioBuffer,
      vadOverlay,
      syncPlayheadDom
    ]);
    flushInteractiveOverlayRef.current = flushInteractiveOverlay;

    // Isolated drag preview updates mutate only #drag-preview-layer without rebuilding #selection-playhead-layer
    const flushDragPreviewOverlay = useCallback(() => {
      const svg = svgRef.current;
      if (!svg) return;
      const layer = svg.querySelector('#drag-preview-layer');
      renderDragPreviewOverlay(layer, layout, {
        dragPreview: dragPreviewRef.current,
        intervalDragPreview: intervalDragPreviewRef.current
      });
    }, [layout]);
    flushDragPreviewOverlayRef.current = flushDragPreviewOverlay;

    useEffect(() => {
      flushInteractiveOverlay();
    }, [flushInteractiveOverlay]);

    // Cloak underlying SVG text while inline-editing so text never bleeds/doubles behind <textarea>
    useEffect(() => {
      const svg = svgRef.current;
      if (!svg) return;
      applyEditingCloakToSvg(svg, inlineTarget);
      return () => {
        svg.querySelectorAll('.editing-cloak').forEach((n) => n.classList.remove('editing-cloak'));
      };
    }, [inlineTarget, tg, layout, mode, styleDoc, applyEditingCloakToSvg]);

    // Auto-resize inline <textarea> height cleanly as multi-line content grows
    useLayoutEffect(() => {
      const el = inlineRef.current;
      if (!el || !inlineTarget || !inlineBox) return;
      el.style.height = 'auto';
      el.style.height = `${Math.max(Math.round(inlineBox.h), el.scrollHeight + 2)}px`;
    }, [inlineTarget, inlineVal, inlineBox]);

    const pendingCanvasZoomAnchorRef = useRef<{
      relX: number;
      relY: number;
      pointerXInStage: number;
      pointerYInStage: number;
    } | null>(null);
    const pendingWidthZoomAnchorRef = useRef<{
      relX: number;
      pointerXInStage: number;
    } | null>(null);

    // Apply cursor-anchored scroll synchronously after canvasScale zoom commits (zero 1-frame flicker)
    useLayoutEffect(() => {
      const anchor = pendingCanvasZoomAnchorRef.current;
      if (!anchor) return;
      pendingCanvasZoomAnchorRef.current = null;
      const stageEl = stageRef.current;
      const sheetEl = sheetRef.current;
      if (!stageEl || !sheetEl) return;
      const curStageRect = stageEl.getBoundingClientRect();
      const curSheetRect = sheetEl.getBoundingClientRect();
      const curZStage = getElementRectScale(stageEl);
      const sheetLeftInScroll = stageEl.scrollLeft + (curSheetRect.left - curStageRect.left) / curZStage;
      const sheetTopInScroll = stageEl.scrollTop + (curSheetRect.top - curStageRect.top) / curZStage;
      const newSheetWInStage = curSheetRect.width / curZStage;
      const newSheetHInStage = curSheetRect.height / curZStage;
      stageEl.scrollLeft = Math.max(
        0,
        sheetLeftInScroll + anchor.relX * newSheetWInStage - anchor.pointerXInStage
      );
      stageEl.scrollTop = Math.max(
        0,
        sheetTopInScroll + anchor.relY * newSheetHInStage - anchor.pointerYInStage
      );
    }, [canvasScale]);

    // Apply horizontal cursor-anchored scroll synchronously after Alt+Wheel width reflow commits
    useLayoutEffect(() => {
      const anchor = pendingWidthZoomAnchorRef.current;
      if (!anchor) return;
      pendingWidthZoomAnchorRef.current = null;
      const stageEl = stageRef.current;
      const sheetEl = sheetRef.current;
      if (!stageEl || !sheetEl) return;
      const curStageRect = stageEl.getBoundingClientRect();
      const curSheetRect = sheetEl.getBoundingClientRect();
      const curZStage = getElementRectScale(stageEl);
      const sheetLeftInScroll = stageEl.scrollLeft + (curSheetRect.left - curStageRect.left) / curZStage;
      const newSheetWInStage = curSheetRect.width / curZStage;
      stageEl.scrollLeft = Math.max(
        0,
        sheetLeftInScroll + anchor.relX * newSheetWInStage - anchor.pointerXInStage
      );
    }, [layout]);

    // Smooth Ctrl/Meta + Wheel canvas zoom (synced with StatusBar 50%–200%, X+Y cursor-anchored)
    // and rAF-coalesced Alt + Wheel horizontal timeline width stretch/compress
    useEffect(() => {
      const stageEl = stageRef.current;
      if (!stageEl) return;

      let altWheelRaf: number | null = null;
      let altWheelPending: {
        dir: -1 | 1;
        steps: number;
        relX: number;
        pointerXInStage: number;
      } | null = null;

      const flushAltWheel = () => {
        altWheelRaf = null;
        const pend = altWheelPending;
        altWheelPending = null;
        if (!pend) return;
        const { dir, steps, relX, pointerXInStage } = pend;
        const st = useEditorStore.getState();
        const factor = Math.pow(dir > 0 ? 1.15 : 1 / 1.15, Math.min(4, Math.max(1, steps)));
        const curStageW = (stageEl.clientWidth || getLogicalViewportSize().width) * (st.uiScale || 1);
        const sidePad = curStageW < 480 ? 12 : 24;
        const availW = Math.max(260, Math.round(curStageW - sidePad));
        const renderedW = st.layout && st.layout.width > 0 ? Math.round(st.layout.width) : availW;
        const dom = st.viewDomain || { min: st.tg.xmin, max: st.tg.xmax };
        const dur = Math.max(
          0.1,
          (Number.isFinite(dom.max) ? dom.max : 1) - (Number.isFinite(dom.min) ? dom.min : 0)
        );
        const maxSingleW = Math.max(4800, Math.min(18000, Math.round(dur * 600)));

        if (st.wrapMode === 'auto') {
          const curEffW = st.widthAutoFit ? availW : Math.min(st.targetWidth, availW);
          if (dir > 0) {
            if (!st.widthAutoFit && curEffW < availW - 4) {
              const nextW = Math.max(curEffW + 24, Math.round(curEffW * factor));
              if (nextW >= availW - 4) {
                setWidthAutoFit(true);
              } else {
                setTargetWidth(nextW);
              }
            } else {
              const startW = Math.max(availW, renderedW);
              const nextW = Math.min(maxSingleW, Math.max(startW + 120, Math.round(startW * factor)));
              autoSwitchedToSingleRef.current = true;
              setWrapMode('single');
              setTargetWidth(nextW);
            }
          } else {
            const nextW = Math.max(280, Math.min(curEffW - 24, Math.round(curEffW * factor)));
            if (nextW === curEffW && !st.widthAutoFit) return;
            setTargetWidth(nextW);
          }
        } else {
          if (dir < 0 && !st.widthAutoFit && st.targetWidth < renderedW - 2) {
            if (autoSwitchedToSingleRef.current) {
              autoSwitchedToSingleRef.current = false;
              setWrapMode('auto');
              pendingWidthZoomAnchorRef.current = { relX, pointerXInStage };
            }
            return;
          }
          const baseW = st.widthAutoFit
            ? renderedW
            : dir > 0
              ? Math.max(st.targetWidth, renderedW)
              : Math.min(st.targetWidth, renderedW);
          const nextW =
            dir > 0
              ? Math.min(maxSingleW, Math.max(baseW + 32, Math.round(baseW * factor)))
              : Math.max(280, Math.min(baseW - 32, Math.round(baseW * factor)));
          if (dir < 0 && autoSwitchedToSingleRef.current && nextW <= availW) {
            autoSwitchedToSingleRef.current = false;
            setWrapMode('auto');
            pendingWidthZoomAnchorRef.current = { relX, pointerXInStage };
            return;
          }
          if (!st.widthAutoFit && nextW === st.targetWidth) return;
          setTargetWidth(nextW);
        }

        pendingWidthZoomAnchorRef.current = { relX, pointerXInStage };
      };

      const onWheel = (e: WheelEvent) => {
        const isCanvasWheel = (e.ctrlKey || e.metaKey) && !e.altKey;
        const isWidthWheel = e.altKey && !e.ctrlKey && !e.metaKey;
        if (!isCanvasWheel && !isWidthWheel) return;
        if (e.deltaY === 0) return;

        e.preventDefault();
        const sheetEl = sheetRef.current;
        if (!sheetEl) return;

        const zStage = getElementRectScale(stageEl);
        const stageRect = stageEl.getBoundingClientRect();
        const sheetRect = sheetEl.getBoundingClientRect();
        const pointerXInStage = (e.clientX - stageRect.left) / zStage;
        const pointerYInStage = (e.clientY - stageRect.top) / zStage;
        const relX = Math.max(0, Math.min(1, (e.clientX - sheetRect.left) / Math.max(1, sheetRect.width)));
        const relY = Math.max(0, Math.min(1, (e.clientY - sheetRect.top) / Math.max(1, sheetRect.height)));

        const st = useEditorStore.getState();

        if (isCanvasWheel) {
          const curScale = st.canvasScale;
          const isDiscreteNotch = e.deltaMode !== 0 || Math.abs(e.deltaY) >= 40;
          let nextScale: number;
          if (isDiscreteNotch) {
            nextScale = stepCanvasScale(curScale, e.deltaY < 0 ? 1 : -1);
          } else {
            const rawNext = clampCanvasScale(curScale * Math.exp(-e.deltaY * 0.008));
            const crossedOne = (curScale < 1 && rawNext > 1) || (curScale > 1 && rawNext < 1);
            nextScale = crossedOne || Math.abs(rawNext - 1) <= 0.012 ? 1 : rawNext;
          }
          if (Math.abs(nextScale - curScale) < 0.0005) return;
          pendingCanvasZoomAnchorRef.current = {
            relX,
            relY,
            pointerXInStage,
            pointerYInStage
          };
          setCanvasScale(nextScale);
          return;
        }

        const dir: -1 | 1 = e.deltaY < 0 ? 1 : -1;
        if (altWheelPending && altWheelPending.dir === dir) {
          altWheelPending.steps += 1;
          altWheelPending.relX = relX;
          altWheelPending.pointerXInStage = pointerXInStage;
        } else {
          altWheelPending = { dir, steps: 1, relX, pointerXInStage };
        }
        if (altWheelRaf === null) {
          altWheelRaf = requestAnimationFrame(flushAltWheel);
        }
      };

      stageEl.addEventListener('wheel', onWheel, { passive: false });
      return () => {
        if (altWheelRaf !== null) cancelAnimationFrame(altWheelRaf);
        stageEl.removeEventListener('wheel', onWheel);
      };
    }, [setCanvasScale, setWrapMode, setTargetWidth, setWidthAutoFit]);

    const closeInline = useCallback(
      (commit: boolean) => {
        const tgt = inlineTargetRef.current;
        if (!tgt) return;
        const owner = inlineOwnerRef.current;
        const finalVal = commit ? ipaIme.resolvePendingValue() : inlineValRef.current;
        pendingIpaQueueRef.current = [];
        inlineCaretReadyRef.current = false;
        ipaDrainActiveRef.current = false;
        if (ipaDrainRafRef.current !== null) {
          cancelAnimationFrame(ipaDrainRafRef.current);
          ipaDrainRafRef.current = null;
        }
        ipaIme.reset();
        inlineTargetRef.current = null;
        inlineOwnerRef.current = null;
        setInlineTarget(null);
        setInlineBox(null);

        if (!commit) return;
        const st = useEditorStore.getState();
        // Never write back an unfocused edit from a previous tab, corpus entry, or collection item!
        if (
          !owner ||
          st.activeTabId !== owner.tabId ||
          st.corpusActiveEntryId !== owner.corpusEntryId ||
          st.collectionActiveIdx !== owner.collectionActiveIdx
        ) {
          return;
        }

        const liveTg = st.tg;
        void primeTrigraphString(finalVal, getPlatformBridge()).then(() =>
          setTrigraphTick((n) => n + 1)
        );
        if (tgt.kind === 'interval') {
          const tier = liveTg.tiers[tgt.tierIndex];
          const cur = tier?.kind === 'intervalTier' ? tier.intervals[tgt.itemIndex] : undefined;
          if (
            tier &&
            cur &&
            (owner.origXmin === undefined || Math.abs(cur.xmin - owner.origXmin) <= 1e-6) &&
            (owner.origXmax === undefined || Math.abs(cur.xmax - owner.origXmax) <= 1e-6) &&
            cur.text !== finalVal
          ) {
            const tierName = formatTierLabel(tier.name, tgt.tierIndex);
            const oldText = cur.text;
            const focusT = cur.xmin;
            commitTgMutation(
              (_draft, ctx) => {
                const dTier = ctx.editTier(tgt.tierIndex);
                const target =
                  dTier?.kind === 'intervalTier' ? dTier.intervals[tgt.itemIndex] : undefined;
                if (!target || target.text === finalVal) return false;
                target.text = finalVal;
              },
              undefined,
              {
                type: 'edit-interval-text',
                title: '编辑区间文本',
                detail: `${tierName} · ${formatQuote(oldText)}→${formatQuote(finalVal)}`,
                icon: 'edit',
                tierName,
                focusTime: focusT
              }
            );
          }
        } else if (tgt.kind === 'point') {
          const tier = liveTg.tiers[tgt.tierIndex];
          const cur = tier?.kind === 'textTier' ? tier.points[tgt.itemIndex] : undefined;
          if (
            tier &&
            cur &&
            (owner.origTime === undefined || Math.abs(cur.number - owner.origTime) <= 1e-6) &&
            cur.mark !== finalVal
          ) {
            const tierName = formatTierLabel(tier.name, tgt.tierIndex);
            const oldMark = cur.mark;
            const ptTime = cur.number;
            commitTgMutation(
              (_draft, ctx) => {
                const dTier = ctx.editTier(tgt.tierIndex);
                const target =
                  dTier?.kind === 'textTier' ? dTier.points[tgt.itemIndex] : undefined;
                if (!target || target.mark === finalVal) return false;
                target.mark = finalVal;
              },
              undefined,
              {
                type: 'edit-point-text',
                title: '编辑标点文本',
                detail: `${tierName} · ${formatTimeSec(ptTime)} ${formatQuote(oldMark)}→${formatQuote(finalVal)}`,
                icon: 'edit',
                tierName,
                focusTime: ptTime
              }
            );
          }
        } else if (tgt.kind === 'tier-name') {
          const cur = liveTg.tiers[tgt.tierIndex];
          if (cur && cur.name !== finalVal) {
            const prevName = cur.name;
            commitTgMutation(
              (_draft, ctx) => {
                const dTier = ctx.editTier(tgt.tierIndex);
                if (!dTier || dTier.name === finalVal) return false;
                dTier.name = finalVal;
              },
              undefined,
              {
                type: 'rename-tier',
                title: '重命名层级',
                detail: `${formatQuote(prevName)}→${formatQuote(finalVal)}`,
                icon: 'edit',
                tierName: formatTierLabel(finalVal, tgt.tierIndex)
              }
            );
          }
        }
      },
      [ipaIme, commitTgMutation]
    );
    closeInlineRef.current = closeInline;

    const clearHoverGuide = useCallback(() => {
      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
        hoverRafRef.current = null;
      }
      pendingHoverEventRef.current = null;
      hoverSnapRef.current = null;
      const svg = svgRef.current;
      if (!svg) return;
      const hg = svg.querySelector('#hover-guide-layer');
      if (hg) {
        while (hg.firstChild) hg.removeChild(hg.firstChild);
      }
      svg.querySelectorAll<SVGElement>('[data-role="spec-area"]').forEach((node) => {
        if (node.style.cursor) node.style.cursor = '';
      });
    }, []);

    const openInline = useCallback(
      (tgt: InlineTarget, caretAtEnd = false) => {
        const st = useEditorStore.getState();
        const liveTg = st.tg;
        let box: (BoxRect & { align: 'center' | 'left' }) | null = null;
        let val = '';
        let origXmin: number | undefined;
        let origXmax: number | undefined;
        let origTime: number | undefined;

        if (tgt.kind === 'interval') {
          const iv = liveTg.tiers[tgt.tierIndex]?.intervals[tgt.itemIndex];
          if (!iv) return;
          val = iv.text;
          origXmin = iv.xmin;
          origXmax = iv.xmax;
          for (const band of layout.bands) {
            const tl = band.tiersLayout[tgt.tierIndex];
            if (!tl) continue;
            const vi =
              tl.visibleIvs?.find((v) => v.iv.origIdx === tgt.itemIndex && !v.clippedLeft) ||
              tl.visibleIvs?.find((v) => v.iv.origIdx === tgt.itemIndex);
            if (vi) {
              const ly = tl.y + (tl.laneOffsets?.[vi.iv.lane] || 0);
              const lh = tl.laneHeights?.[vi.iv.lane] || tl.h;
              const w = Math.max(vi.w, 128);
              const x = Math.max(6, Math.min(layout.width - w - 6, vi.x0 + (vi.w - w) / 2));
              box = { x, y: ly, w, h: Math.max(lh, 28), align: 'center' };
              break;
            }
            const vz = tl.visibleZeros?.find((v) => v.iv.origIdx === tgt.itemIndex);
            if (vz) {
              const w = 110;
              box = {
                x: Math.max(6, Math.min(layout.width - w - 6, vz.x - w / 2)),
                y: tl.y + 3,
                w,
                h: Math.max(26, tl.h - 6),
                align: 'center'
              };
              break;
            }
          }
        } else if (tgt.kind === 'point') {
          const pt = liveTg.tiers[tgt.tierIndex]?.points[tgt.itemIndex];
          if (!pt) return;
          val = pt.mark;
          origTime = pt.number;
          for (const band of layout.bands) {
            const tl = band.tiersLayout[tgt.tierIndex];
            if (!tl || tl.wireY === undefined) continue;
            const vp = tl.visiblePts?.find((v) => v.pt.origIdx === tgt.itemIndex);
            if (vp) {
              const w = Math.max(108, vp.boxW + 14);
              const h = Math.max(24, vp.boxH);
              const y = vp.rich && tl.levelY ? tl.y + tl.levelY[vp.level] : tl.wireY + 10;
              const centerX = vp.rich ? vp.bx + vp.boxW / 2 : vp.x;
              const x = Math.max(6, Math.min(layout.width - w - 6, centerX - w / 2));
              box = { x, y, w, h, align: 'center' };
              break;
            }
          }
        } else if (tgt.kind === 'tier-name') {
          const tier = liveTg.tiers[tgt.tierIndex];
          if (!tier) return;
          val = tier.name;
          const tl = layout.bands[0]?.tiersLayout[tgt.tierIndex];
          if (tl) {
            box = { ...tl.nameEditBox, w: Math.max(tl.nameEditBox.w, 108), align: 'left' };
          }
        }

        if (!box) return;
        clearHoverGuide();
        ipaIme.reset();
        const sessionOwner = {
          tabId: st.activeTabId,
          corpusEntryId: st.corpusActiveEntryId,
          collectionActiveIdx: st.collectionActiveIdx,
          origXmin,
          origXmax,
          origTime
        };
        pendingIpaQueueRef.current = [];
        inlineCaretReadyRef.current = false;
        ipaDrainActiveRef.current = false;
        if (ipaDrainRafRef.current !== null) {
          cancelAnimationFrame(ipaDrainRafRef.current);
          ipaDrainRafRef.current = null;
        }
        inlineOwnerRef.current = sessionOwner;
        inlineTargetRef.current = tgt;
        inlineValRef.current = val;
        setInlineTarget(tgt);
        setInlineBox(box);
        setInlineVal(val);
        requestAnimationFrame(() => {
          const el = inlineRef.current;
          if (!el || inlineOwnerRef.current !== sessionOwner) return;
          el.focus();
          if (caretAtEnd) el.setSelectionRange(val.length, val.length);
          else el.select();
          inlineCaretReadyRef.current = true;
          pumpIpaQueueRef.current();
        });
      },
      [layout, ipaIme, clearHoverGuide]
    );

    // Open inline editor synchronously before paint so the floating bar never flashes
    // across a frame gap when a newly created interval commits or a corpus entry activates.
    useLayoutEffect(() => {
      const pending = pendingInlineOpenRef.current;
      if (pending) {
        pendingInlineOpenRef.current = null;
        openInline(pending);
        return;
      }
      if (pendingAutoEditTarget) {
        const target = pendingAutoEditTarget;
        if (mode === 'edit') {
          openInline(
            { kind: target.kind, tierIndex: target.tierIndex, itemIndex: target.itemIndex },
            Boolean(target.caretAtEnd)
          );
        }
        clearPendingAutoEditTarget();
      }
    }, [tg, layout, openInline, pendingAutoEditTarget, clearPendingAutoEditTarget, mode]);

    const pumpIpaQueue = useCallback(() => {
      if (ipaDrainActiveRef.current) return;
      if (pendingIpaQueueRef.current.length === 0) return;
      if (!inlineTargetRef.current || !inlineRef.current || !inlineCaretReadyRef.current) {
        return;
      }
      ipaDrainActiveRef.current = true;
      const nextItem = pendingIpaQueueRef.current.shift()!;
      if (nextItem.owner === inlineOwnerRef.current && inlineRef.current) {
        ipaIme.clearComposing();
        ipaIme.insertAtCaret(nextItem.sym, nextItem.isTieBar);
      }
      if (pendingIpaQueueRef.current.length === 0) {
        ipaDrainActiveRef.current = false;
      } else {
        ipaDrainRafRef.current = requestAnimationFrame(() => {
          ipaDrainRafRef.current = null;
          ipaDrainActiveRef.current = false;
          pumpIpaQueueRef.current();
        });
      }
    }, [ipaIme]);
    pumpIpaQueueRef.current = pumpIpaQueue;

    const insertTextIntoInline = useCallback(
      (sym: string, isTieBar = false) => {
        if (!inlineTargetRef.current) {
          if (mode === 'edit' && selection && (selection.kind === 'interval' || selection.kind === 'point')) {
            openInline(selection, true);
            if (!inlineTargetRef.current) return;
          } else {
            showToast('请先进入编辑模式并双击区间或标点');
            return;
          }
        }
        pendingIpaQueueRef.current.push({
          sym,
          isTieBar,
          owner: inlineOwnerRef.current
        });
        pumpIpaQueue();
      },
      [mode, selection, openInline, pumpIpaQueue, showToast]
    );

    const pruneSpecCacheForSession = useCallback((sessionId: number) => {
      const prefix = `${sessionId}|`;
      for (const key of Array.from(specCacheRef.current.keys())) {
        if (key.startsWith(prefix)) {
          specCacheRef.current.delete(key);
        }
      }
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        insertIpaSymbol: insertTextIntoInline,
        pruneSpecCacheForSession,
        flushInlineEdit: () => closeInlineRef.current(true)
      }),
      [insertTextIntoInline, pruneSpecCacheForSession]
    );

    const scrollSelectionIntoStageView = useCallback(
      (sel: EditorSelection) => {
        const anchor = getSelectionAnchorRect(layout, sel);
        const stageEl = stageRef.current;
        const sheetEl = sheetRef.current;
        if (!anchor || !stageEl || !sheetEl) return;
        const zStage = getElementRectScale(stageEl);
        const zSheet = getElementRectScale(sheetEl);
        const sheetRect = sheetEl.getBoundingClientRect();
        const stageRect = stageEl.getBoundingClientRect();
        const elemLeft = (sheetRect.left + anchor.x * zSheet - stageRect.left) / zStage;
        const elemRight = (sheetRect.left + (anchor.x + anchor.w) * zSheet - stageRect.left) / zStage;
        const elemTop = (sheetRect.top + anchor.y * zSheet - stageRect.top) / zStage;
        const elemBottom = (sheetRect.top + (anchor.y + anchor.h) * zSheet - stageRect.top) / zStage;
        const padX = 48;
        const padY = 48;
        if (elemLeft < padX) {
          stageEl.scrollLeft += elemLeft - padX;
        } else if (elemRight > stageEl.clientWidth - padX) {
          stageEl.scrollLeft += elemRight - (stageEl.clientWidth - padX);
        }
        if (elemTop < padY) {
          stageEl.scrollTop += elemTop - padY;
        } else if (elemBottom > stageEl.clientHeight - padY) {
          stageEl.scrollTop += elemBottom - (stageEl.clientHeight - padY);
        }
      },
      [layout]
    );

    const scrollTimeIntoStageView = useCallback(
      (t: number) => {
        const stageEl = stageRef.current;
        const sheetEl = sheetRef.current;
        if (!stageEl || !sheetEl || !Number.isFinite(t) || layout.bands.length === 0) return;
        const lastIdx = layout.bands.length - 1;
        const band =
          layout.bands.find(
            (b, idx) => t >= b.startT - 1e-9 && (idx === lastIdx ? t <= b.endT + 1e-9 : t < b.endT)
          ) ?? layout.bands[0];
        if (!band) return;
        const clampedT = Math.max(band.startT, Math.min(band.endT, t));
        const x = elasticXInBand(band, clampedT);
        const zStage = getElementRectScale(stageEl);
        const zSheet = getElementRectScale(sheetEl);
        const sheetRect = sheetEl.getBoundingClientRect();
        const stageRect = stageEl.getBoundingClientRect();
        const pxInStage = (sheetRect.left + x * zSheet - stageRect.left) / zStage;
        const topInStage = (sheetRect.top + band.tiersTopY * zSheet - stageRect.top) / zStage;
        const botInStage = (sheetRect.top + band.tiersBottomY * zSheet - stageRect.top) / zStage;
        const padX = 48;
        const padY = 36;
        if (pxInStage < padX) {
          stageEl.scrollLeft += pxInStage - padX;
        } else if (pxInStage > stageEl.clientWidth - padX) {
          stageEl.scrollLeft += pxInStage - (stageEl.clientWidth - padX);
        }
        if (topInStage < padY) {
          stageEl.scrollTop += topInStage - padY;
        } else if (botInStage > stageEl.clientHeight - padY) {
          stageEl.scrollTop += botInStage - (stageEl.clientHeight - padY);
        }
      },
      [layout]
    );

    const lastHandledHistorySeqRef = useRef(0);
    useLayoutEffect(() => {
      if (!lastHistoryNav || lastHistoryNav.tabId !== activeTabId) return;
      if (lastHistoryNav.seq === lastHandledHistorySeqRef.current) return;
      lastHandledHistorySeqRef.current = lastHistoryNav.seq;
      if (lastHistoryNav.selection && getSelectionAnchorRect(layout, lastHistoryNav.selection)) {
        scrollSelectionIntoStageView(lastHistoryNav.selection);
      } else if (lastHistoryNav.focusTime !== undefined && Number.isFinite(lastHistoryNav.focusTime)) {
        scrollTimeIntoStageView(lastHistoryNav.focusTime);
      }
    }, [lastHistoryNav, activeTabId, layout, scrollSelectionIntoStageView, scrollTimeIntoStageView]);

    const findBestVisibleItemInTier = useCallback(
      (tierIndex: number, refT: number): EditorSelection => {
        const tier = tg.tiers[tierIndex];
        if (!tier) return null;
        if (tier.kind === 'intervalTier') {
          let containing: { itemIndex: number; bandIndex: number; clippedLeft: boolean } | null = null;
          let nearest: { itemIndex: number; bandIndex: number } | null = null;
          let nearestDist = Infinity;
          for (const band of layout.bands) {
            const tl = band.tiersLayout[tierIndex];
            if (!tl) continue;
            for (const vi of tl.visibleIvs || []) {
              const iv = vi.iv;
              if (refT >= iv.xmin && refT <= iv.xmax) {
                if (!containing || (!vi.clippedLeft && containing.clippedLeft)) {
                  containing = { itemIndex: iv.origIdx, bandIndex: band.bandIndex, clippedLeft: vi.clippedLeft };
                }
              }
              const d = Math.abs((iv.xmin + iv.xmax) / 2 - refT);
              if (d < nearestDist) {
                nearestDist = d;
                nearest = { itemIndex: iv.origIdx, bandIndex: band.bandIndex };
              }
            }
            for (const vz of tl.visibleZeros || []) {
              const d = Math.abs(vz.iv.xmin - refT);
              if (d < nearestDist) {
                nearestDist = d;
                nearest = { itemIndex: vz.iv.origIdx, bandIndex: band.bandIndex };
              }
            }
          }
          if (containing) {
            return { kind: 'interval', tierIndex, itemIndex: containing.itemIndex, bandIndex: containing.bandIndex };
          }
          return nearest ? { kind: 'interval', tierIndex, itemIndex: nearest.itemIndex, bandIndex: nearest.bandIndex } : null;
        }
        let nearest: { itemIndex: number; bandIndex: number } | null = null;
        let nearestDist = Infinity;
        for (const band of layout.bands) {
          const tl = band.tiersLayout[tierIndex];
          if (!tl) continue;
          for (const vp of tl.visiblePts || []) {
            const d = Math.abs(vp.pt.number - refT);
            if (d < nearestDist) {
              nearestDist = d;
              nearest = { itemIndex: vp.pt.origIdx, bandIndex: band.bandIndex };
            }
          }
        }
        return nearest ? { kind: 'point', tierIndex, itemIndex: nearest.itemIndex, bandIndex: nearest.bandIndex } : null;
      },
      [tg, layout]
    );

    const copyText = useCallback(
      (text: string, label: string) => {
        void getPlatformBridge()
          .writeClipboardText(text)
          .then(() => showToast(`已复制${label}`))
          .catch(() => showToast('剪贴板写入受限', true));
      },
      [showToast]
    );

    const applyPastedTextToSelection = useCallback(
      (snapSel: EditorSelection, rawClip: string) => {
        if (!snapSel || (snapSel.kind !== 'interval' && snapSel.kind !== 'point')) return;
        const clip = rawClip.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const st = useEditorStore.getState();
        const tier = st.tg.tiers[snapSel.tierIndex];
        const tierName = formatTierLabel(tier?.name, snapSel.tierIndex);
        if (snapSel.kind === 'interval') {
          const iv = tier?.intervals[snapSel.itemIndex];
          if (!iv) return;
          if (iv.text !== clip) {
            commitTgMutation(
              (_d, ctx) => {
                const dTier = ctx.editTier(snapSel.tierIndex);
                const target = dTier?.intervals[snapSel.itemIndex];
                if (!target || target.text === clip) return false;
                target.text = clip;
              },
              snapSel,
              {
                type: 'paste-text',
                title: '粘贴标注文本',
                detail: `${tierName} · →${formatQuote(clip)}`,
                icon: 'paste',
                tierName,
                focusTime: iv.xmin
              }
            );
          }
        } else {
          const pt = tier?.points[snapSel.itemIndex];
          if (!pt) return;
          if (pt.mark !== clip) {
            commitTgMutation(
              (_d, ctx) => {
                const dTier = ctx.editTier(snapSel.tierIndex);
                const target = dTier?.points[snapSel.itemIndex];
                if (!target || target.mark === clip) return false;
                target.mark = clip;
              },
              snapSel,
              {
                type: 'paste-text',
                title: '粘贴标注文本',
                detail: `${tierName} · →${formatQuote(clip)}`,
                icon: 'paste',
                tierName,
                focusTime: pt.number
              }
            );
          }
        }
        showToast('已粘贴文本');
      },
      [commitTgMutation, showToast]
    );

    // Web runtime: handle native `paste` event on canvas selection without triggering
    // browser clipboard-read permission prompts (Desktop uses native Tauri clipboard directly).
    useEffect(() => {
      if (isTauriRuntime()) return;
      const onPaste = (e: ClipboardEvent) => {
        if (e.defaultPrevented) return;
        if (inlineTargetRef.current) return;
        if (isEditableTarget(e.target)) return;
        const st = useEditorStore.getState();
        if (st.mode !== 'edit' || st.exportOpen || st.posterOpen || st.aboutOpen || st.shortcutsOpen) {
          return;
        }
        const snapSel = st.selection;
        if (!snapSel || (snapSel.kind !== 'interval' && snapSel.kind !== 'point')) return;
        const nativeSel = window.getSelection()?.toString() || '';
        if (nativeSel.length > 0) return;
        const clip = e.clipboardData?.getData('text/plain');
        if (clip === undefined || clip === null) return;
        e.preventDefault();
        applyPastedTextToSelection(snapSel, clip);
      };
      window.addEventListener('paste', onPaste);
      return () => window.removeEventListener('paste', onPaste);
    }, [applyPastedTextToSelection]);

    const syncAudioForSelection = useCallback(
      (sel: EditorSelection) => {
        if (!sel || sel.kind !== 'interval') return;
        const st = useEditorStore.getState();
        const iv = st.tg.tiers[sel.tierIndex]?.intervals[sel.itemIndex];
        if (!iv || iv.xmax <= iv.xmin) return;
        setPlayRange({ start: iv.xmin, end: iv.xmax });
        if (!st.playing) {
          setPlaybackTime(iv.xmin, true);
        }
      },
      [setPlayRange, setPlaybackTime]
    );

    const replayCurrent = useCallback(
      (withContext: boolean) => {
        const st = useEditorStore.getState();
        const curTg = st.tg;
        const sel = st.selection;
        let range: { start: number; end: number } | null = null;
        if (sel?.kind === 'interval') {
          const iv = curTg.tiers[sel.tierIndex]?.intervals[sel.itemIndex];
          if (iv && iv.xmax > iv.xmin) {
            range = { start: iv.xmin, end: iv.xmax };
          }
        }
        if (sel?.kind === 'boundary' || sel?.kind === 'spine') {
          const pad = withContext ? 0.25 : 0.2;
          const start = Math.max(curTg.xmin, sel.time - pad);
          const end = Math.min(curTg.xmax, sel.time + pad);
          if (end > start) {
            onStartPlayback(start, end);
          }
          return;
        }
        if (sel?.kind === 'point') {
          const pt = curTg.tiers[sel.tierIndex]?.points[sel.itemIndex];
          if (pt) {
            const pad = withContext ? 0.25 : 0.2;
            const s = Math.max(curTg.xmin, pt.number - pad);
            const e = Math.min(curTg.xmax, pt.number + pad);
            if (e > s) onStartPlayback(s, e);
            return;
          }
        }
        if (!range && st.playRange && st.playRange.end > st.playRange.start) {
          range = { start: st.playRange.start, end: st.playRange.end };
        }
        if (range) {
          const start = withContext ? Math.max(curTg.xmin, range.start - 0.25) : range.start;
          const end = withContext ? Math.min(curTg.xmax, range.end + 0.25) : range.end;
          if (end > start) onStartPlayback(start, end);
          return;
        }
        if (withContext && Number.isFinite(st.currentTime)) {
          const s = Math.max(curTg.xmin, st.currentTime - 0.25);
          const e = Math.min(curTg.xmax, st.currentTime + 0.25);
          if (e > s) onStartPlayback(s, e);
          return;
        }
        const fullBounds = resolveFullPlaybackBounds(
          curTg.xmin,
          curTg.xmax,
          st.audioOffset,
          st.audioDuration
        );
        if (fullBounds.max > fullBounds.min) {
          onStartPlayback(fullBounds.min, fullBounds.max, fullBounds.min);
        }
      },
      [onStartPlayback]
    );

    const snapTargetToZeroCrossing = useCallback(
      async (
        target:
          | { kind: 'boundary'; tierIndex: number; time: number; bandIndex?: number }
          | { kind: 'spine'; time: number; bandIndex?: number }
      ) => {
        const st = useEditorStore.getState();
        if (!st.analysis) {
          showToast('请先载入录音以使用过零点吸附');
          return;
        }
        try {
          const zt = await getPlatformBridge().findZeroCrossing(
            st.analysis.sessionId,
            target.time,
            0.008
          );
          if (!Number.isFinite(zt) || Math.abs(zt - target.time) <= 1e-9) {
            showToast('当前已位于最近过零点');
            return;
          }
          if (target.kind === 'boundary') {
            if (
              moveTierBoundary(target.tierIndex, target.time, zt, false, {
                coalesce: false,
                actionMeta: { type: 'snap-zero-crossing' },
                nextSelection: {
                  kind: 'boundary',
                  tierIndex: target.tierIndex,
                  time: zt,
                  bandIndex: target.bandIndex
                }
              })
            ) {
              notifyReviewInteriorBoundaryMoved(target.tierIndex, target.time, zt);
              showToast(`已吸附至过零点 (${formatPraatDouble(zt)} s)`);
            }
          } else {
            if (
              moveSharedTimestamp(target.time, zt, {
                coalesce: false,
                actionMeta: { type: 'snap-zero-crossing' },
                nextSelection: {
                  kind: 'spine',
                  time: zt,
                  bandIndex: target.bandIndex
                }
              })
            ) {
              showToast(`已跨层吸附至过零点 (${formatPraatDouble(zt)} s)`);
            }
          }
        } catch {
          showToast('过零点计算失败', true);
        }
      },
      [
        moveTierBoundary,
        moveSharedTimestamp,
        notifyReviewInteriorBoundaryMoved,
        setSelection,
        showToast
      ]
    );

    const selectInitialItemForKeyboard = useCallback(() => {
      if (!layout.bands.length) return;
      const order = layout.bands[0].displayOrder;
      const curT = currentTimeRef.current;
      const refT = Number.isFinite(curT) ? curT : Number.isFinite(tg.xmin) ? tg.xmin : 0;
      for (const ti of order) {
        const hit = findBestVisibleItemInTier(ti, refT);
        if (hit) {
          setSelection(hit);
          if (hit.kind === 'interval') {
            const iv = tg.tiers[hit.tierIndex]?.intervals[hit.itemIndex];
            if (iv) lastNavTimeRef.current = (iv.xmin + iv.xmax) / 2;
            syncAudioForSelection(hit);
          } else if (hit.kind === 'point') {
            const pt = tg.tiers[hit.tierIndex]?.points[hit.itemIndex];
            if (pt) lastNavTimeRef.current = pt.number;
          }
          scrollSelectionIntoStageView(hit);
          return;
        }
      }
      if (order.length > 0) {
        const fallback: EditorSelection = { kind: 'tier', tierIndex: order[0], bandIndex: 0 };
        setSelection(fallback);
        scrollSelectionIntoStageView(fallback);
      }
    }, [
      layout,
      tg,
      findBestVisibleItemInTier,
      setSelection,
      syncAudioForSelection,
      scrollSelectionIntoStageView
    ]);

    const stepSelection = useCallback(
      (
        dir: -1 | 1,
        axis: 'x' | 'y',
        openAfter: boolean,
        baseSel?: EditorSelection | InlineTarget
      ) => {
        const cur = baseSel ?? selection;
        if (!layout.bands.length) return;
        if (!cur) {
          selectInitialItemForKeyboard();
          return;
        }
        const order = layout.bands[0].displayOrder;

        if (axis === 'x') {
          if (cur.kind === 'tier-name') {
            const pos = order.indexOf(cur.tierIndex);
            const nextPos = pos + dir;
            if (nextPos < 0 || nextPos >= order.length) return;
            const nextTi = order[nextPos];
            const nextSel: EditorSelection = { kind: 'tier', tierIndex: nextTi, bandIndex: 0 };
            setSelection(nextSel);
            scrollSelectionIntoStageView(nextSel);
            if (openAfter) openInline({ kind: 'tier-name', tierIndex: nextTi });
            return;
          }
          if (cur.kind === 'tier') {
            const best = findBestVisibleItemInTier(cur.tierIndex, lastNavTimeRef.current);
            if (!best) return;
            setSelection(best);
            syncAudioForSelection(best);
            scrollSelectionIntoStageView(best);
            if (openAfter && (best.kind === 'interval' || best.kind === 'point')) openInline(best);
            return;
          }
          if (cur.kind === 'boundary' || cur.kind === 'spine') {
            const targetTi =
              cur.kind === 'boundary'
                ? cur.tierIndex
                : getTargetIntervalTierIndex(
                    tg,
                    null,
                    lastActiveTierIndex,
                    hiddenTierIndices,
                    layout.bands[0]?.finestIntervalTierIdx ?? -1
                  );
            const tier = tg.tiers[targetTi];
            if (!tier || tier.kind !== 'intervalTier' || tier.intervals.length === 0) return;
            const eps = 1e-9;
            let idx = -1;
            if (dir === -1) {
              idx = tier.intervals.findIndex((iv) => Math.abs(iv.xmax - cur.time) <= eps);
              if (idx === -1) {
                for (let k = tier.intervals.length - 1; k >= 0; k--) {
                  if (tier.intervals[k].xmin < cur.time - eps) {
                    idx = k;
                    break;
                  }
                }
              }
            } else {
              idx = tier.intervals.findIndex((iv) => Math.abs(iv.xmin - cur.time) <= eps);
              if (idx === -1) {
                idx = tier.intervals.findIndex((iv) => iv.xmax > cur.time + eps);
              }
            }
            if (idx === -1) return;
            let foundBand = cur.bandIndex ?? 0;
            for (const band of layout.bands) {
              const tl = band.tiersLayout[targetTi];
              if (!tl) continue;
              if (
                tl.visibleIvs?.some((v) => v.iv.origIdx === idx) ||
                tl.visibleZeros?.some((v) => v.iv.origIdx === idx)
              ) {
                foundBand = band.bandIndex;
                break;
              }
            }
            const iv = tier.intervals[idx];
            if (iv) lastNavTimeRef.current = (iv.xmin + iv.xmax) / 2;
            const nextSel: EditorSelection = {
              kind: 'interval',
              tierIndex: targetTi,
              itemIndex: idx,
              bandIndex: foundBand
            };
            setSelection(nextSel);
            syncAudioForSelection(nextSel);
            scrollSelectionIntoStageView(nextSel);
            if (openAfter) openInline({ kind: 'interval', tierIndex: targetTi, itemIndex: idx });
            return;
          }
          if (cur.kind !== 'interval' && cur.kind !== 'point') return;
          const tier = tg.tiers[cur.tierIndex];
          if (!tier) return;
          const len = cur.kind === 'interval' ? tier.intervals.length : tier.points.length;
          let nextIdx = cur.itemIndex + dir;
          while (nextIdx >= 0 && nextIdx < len) {
            let foundBand = -1;
            for (const band of layout.bands) {
              const tl = band.tiersLayout[cur.tierIndex];
              if (!tl) continue;
              if (cur.kind === 'interval') {
                if (
                  tl.visibleIvs?.some((v) => v.iv.origIdx === nextIdx) ||
                  tl.visibleZeros?.some((v) => v.iv.origIdx === nextIdx)
                ) {
                  foundBand = band.bandIndex;
                  break;
                }
              } else if (tl.visiblePts?.some((v) => v.pt.origIdx === nextIdx)) {
                foundBand = band.bandIndex;
                break;
              }
            }
            if (foundBand !== -1) {
              const nextSel: EditorSelection = {
                kind: cur.kind,
                tierIndex: cur.tierIndex,
                itemIndex: nextIdx,
                bandIndex: foundBand
              };
              if (cur.kind === 'interval') {
                const iv = tier.intervals[nextIdx];
                if (iv) lastNavTimeRef.current = (iv.xmin + iv.xmax) / 2;
              } else {
                const pt = tier.points[nextIdx];
                if (pt) lastNavTimeRef.current = pt.number;
              }
              setSelection(nextSel);
              syncAudioForSelection(nextSel);
              scrollSelectionIntoStageView(nextSel);
              if (openAfter) openInline({ kind: cur.kind, tierIndex: cur.tierIndex, itemIndex: nextIdx });
              return;
            }
            nextIdx += dir;
          }
          return;
        }

        // axis === 'y'
        const curTierIdx =
          cur.kind === 'interval' ||
          cur.kind === 'point' ||
          cur.kind === 'tier' ||
          cur.kind === 'tier-name' ||
          cur.kind === 'boundary'
            ? cur.tierIndex
            : order[0];

        if (cur.kind === 'tier' || cur.kind === 'tier-name') {
          const pos = order.indexOf(curTierIdx);
          const nextPos = pos + dir;
          if (nextPos < 0 || nextPos >= order.length) return;
          const nextTi = order[nextPos];
          const nextSel: EditorSelection = { kind: 'tier', tierIndex: nextTi, bandIndex: 0 };
          setSelection(nextSel);
          scrollSelectionIntoStageView(nextSel);
          if (openAfter) openInline({ kind: 'tier-name', tierIndex: nextTi });
          return;
        }

        let refT = lastNavTimeRef.current;
        if (cur.kind === 'interval') {
          const iv = tg.tiers[cur.tierIndex]?.intervals[cur.itemIndex];
          if (iv) refT = (iv.xmin + iv.xmax) / 2;
        } else if (cur.kind === 'point') {
          const pt = tg.tiers[cur.tierIndex]?.points[cur.itemIndex];
          if (pt) refT = pt.number;
        } else if (cur.kind === 'boundary' || cur.kind === 'spine') {
          refT = cur.time;
        }
        lastNavTimeRef.current = refT;

        const curPos = order.indexOf(curTierIdx);
        for (let pos = curPos + dir; pos >= 0 && pos < order.length; pos += dir) {
          const nextTi = order[pos];
          const best = findBestVisibleItemInTier(nextTi, refT);
          if (best) {
            setSelection(best);
            syncAudioForSelection(best);
            scrollSelectionIntoStageView(best);
            if (openAfter && (best.kind === 'interval' || best.kind === 'point')) {
              openInline({ kind: best.kind, tierIndex: best.tierIndex, itemIndex: best.itemIndex });
            }
            return;
          }
          if (!openAfter) {
            const fallbackSel: EditorSelection = { kind: 'tier', tierIndex: nextTi, bandIndex: 0 };
            setSelection(fallbackSel);
            scrollSelectionIntoStageView(fallbackSel);
            return;
          }
        }
      },
      [
        selection,
        layout,
        tg,
        lastActiveTierIndex,
        hiddenTierIndices,
        setSelection,
        syncAudioForSelection,
        openInline,
        selectInitialItemForKeyboard,
        findBestVisibleItemInTier,
        scrollSelectionIntoStageView
      ]
    );
    stepSelectionRef.current = stepSelection;

    const maybeAutoOpenInspector = useCallback(() => {
      const st = useEditorStore.getState();
      if (
        st.mode === 'edit' &&
        st.autoOpenInspectorOnSelect &&
        st.editInspectorMode === 'sidebar'
      ) {
        if (!st.sidebarOpen) {
          st.setSidebarTab('inspector');
          st.setSidebarOpen(true);
        } else if (st.sidebarTab === 'tiers') {
          st.setSidebarTab('inspector');
        }
      }
    }, []);

    const captureDragAnchor = useCallback(
      (band: BandLayout, bandIdx: number, time: number, tierIndex?: number) => {
        const svg = svgRef.current;
        const curLayout = layoutRef.current;
        if (!svg || curLayout.width <= 0 || curLayout.height <= 0) {
          pendingDragAnchorRef.current = null;
          return;
        }
        const rect = svg.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          pendingDragAnchorRef.current = null;
          return;
        }
        const scaleX = rect.width / curLayout.width;
        const scaleY = rect.height / (svgHeightRef.current || curLayout.height);
        const svgX =
          tierIndex !== undefined
            ? xForTierTime(band, tierIndex, time)
            : elasticXInBand(band, time);
        const svgY = (band.tiersTopY + band.tiersBottomY) / 2;
        pendingDragAnchorRef.current = {
          time,
          bandIndex: bandIdx,
          tierIndex,
          clientX: rect.left + svgX * scaleX,
          clientY: rect.top + svgY * scaleY
        };
      },
      []
    );

    const createIntervalInEmptySlot = useCallback(
      (ti: number, ii: number, rawT0: number, rawT1: number, bandIdx?: number, label = '划选新建区间') => {
        const tier = tg.tiers[ti];
        if (!tier || tier.kind !== 'intervalTier') return false;
        const iv = tier.intervals[ii];
        if (!iv || iv.text !== '' || iv.xmax <= iv.xmin) return false;

        let t0 = Math.max(iv.xmin, Math.min(iv.xmax, rawT0));
        let t1 = Math.max(iv.xmin, Math.min(iv.xmax, rawT1));
        const hasLeft = t0 > iv.xmin + 1e-9;
        const hasRight = t1 < iv.xmax - 1e-9;
        if (!hasLeft) t0 = iv.xmin;
        if (!hasRight) t1 = iv.xmax;
        if (t1 - t0 < 0.001) return false;

        const replacements: Array<{ xmin: number; xmax: number; text: string }> = [];
        if (hasLeft) replacements.push({ xmin: iv.xmin, xmax: t0, text: '' });
        const createdIdx = ii + replacements.length;
        replacements.push({ xmin: t0, xmax: t1, text: '' });
        if (hasRight) replacements.push({ xmin: t1, xmax: iv.xmax, text: '' });

        const curLayout = layoutRef.current;
        const midT = (t0 + t1) / 2;
        const targetBand =
          (bandIdx !== undefined ? curLayout.bands[bandIdx] : undefined) ??
          curLayout.bands.find((b) => midT >= b.startT - 1e-9 && midT <= b.endT + 1e-9);
        const resolvedBandIdx = targetBand?.bandIndex ?? bandIdx ?? 0;

        if (targetBand) {
          captureDragAnchor(targetBand, resolvedBandIdx, midT);
        }

        const nextSel: EditorSelection = {
          kind: 'interval',
          tierIndex: ti,
          itemIndex: createdIdx,
          bandIndex: resolvedBandIdx
        };

        const tierName = formatTierLabel(tier.name, ti);
        commitTgMutation(
          (_draft, ctx) => {
            const dTier = ctx.editTier(ti);
            if (!dTier || dTier.kind !== 'intervalTier' || !dTier.intervals[ii]) return false;
            dTier.intervals.splice(ii, 1, ...replacements);
            ctx.setNextPlayRange({ start: t0, end: t1 });
          },
          nextSel,
          {
            type: 'create-interval',
            title: label,
            detail: `${tierName} · ${formatTimeSpan(t0, t1)} (${formatDurationLabel(t1 - t0)})`,
            icon: 'createFromRange',
            tierName,
            focusTime: t0
          }
        );
        if (!useEditorStore.getState().playing) {
          setPlaybackTime(t0, true);
        }
        pendingInlineOpenRef.current = { kind: 'interval', tierIndex: ti, itemIndex: createdIdx };
        return true;
      },
      [tg, commitTgMutation, setPlayRange, setPlaybackTime, captureDragAnchor]
    );

    const createIntervalFromPlayRange = useCallback(
      (tierIndex: number, bandIdx?: number) => {
        if (mode !== 'edit' || !playRange || playRange.end - playRange.start < 0.001) return false;
        const tier = tg.tiers[tierIndex];
        if (!tier || tier.kind !== 'intervalTier') return false;

        const slotIdx = tier.intervals.findIndex(
          (iv) =>
            iv.text === '' &&
            iv.xmax > iv.xmin &&
            iv.xmin <= playRange.start + 1e-6 &&
            iv.xmax >= playRange.end - 1e-6
        );
        if (slotIdx === -1) {
          showToast('当前框选跨越已有边界或含非空文本，请在空白区间内框选后创建', true);
          return false;
        }

        const iv = tier.intervals[slotIdx];
        const clampEdge = (val: number) => {
          const c = Math.max(iv.xmin, Math.min(iv.xmax, val));
          if (c <= iv.xmin + 1e-9) return iv.xmin;
          if (c >= iv.xmax - 1e-9) return iv.xmax;
          if (layout.tToIdx.has(c)) return c;
          return Math.max(iv.xmin, Math.min(iv.xmax, Number(c.toFixed(6))));
        };
        const t0 = clampEdge(playRange.start);
        const t1 = clampEdge(playRange.end);
        if (t1 - t0 < 0.001) {
          showToast('当前框选跨越已有边界或含非空文本，请在空白区间内框选后创建', true);
          return false;
        }
        maybeAutoOpenInspector();
        return createIntervalInEmptySlot(tierIndex, slotIdx, t0, t1, bandIdx, '按选区新建区间');
      },
      [mode, playRange, tg, layout, showToast, maybeAutoOpenInspector, createIntervalInEmptySlot]
    );

    const resolveRemapAnchor = useCallback(
      (
        targetRange: { start: number; end: number } | null
      ): { tierIndex: number; itemIndex: number; xmin: number; xmax: number; text: string } | null => {
        const hiddenSet = new Set(hiddenTierIndices);
        const allHidden = tg.tiers.length > 0 && tg.tiers.every((_, i) => hiddenSet.has(i));
        const isVis = (ti: number) => allHidden || !hiddenSet.has(ti);

        // 1. Currently selected non-empty interval
        if (selection?.kind === 'interval' && isVis(selection.tierIndex)) {
          const tier = tg.tiers[selection.tierIndex];
          const iv = tier?.kind === 'intervalTier' ? tier.intervals[selection.itemIndex] : null;
          if (iv && iv.text !== '' && iv.xmax > iv.xmin) {
            return {
              tierIndex: selection.tierIndex,
              itemIndex: selection.itemIndex,
              xmin: iv.xmin,
              xmax: iv.xmax,
              text: iv.text
            };
          }
        }

        // 2. Remembered recent non-empty interval (preserved when sweeping spectrogram playRange)
        const remembered = lastBlockAnchorRef.current;
        if (remembered && remembered.tabId === activeTabId && isVis(remembered.tierIndex)) {
          const tier = tg.tiers[remembered.tierIndex];
          if (tier?.kind === 'intervalTier') {
            const direct = tier.intervals[remembered.itemIndex];
            if (
              direct &&
              direct.text !== '' &&
              Math.abs(direct.xmin - remembered.xmin) <= BLOCK_ALIGN_EPS &&
              Math.abs(direct.xmax - remembered.xmax) <= BLOCK_ALIGN_EPS
            ) {
              return {
                tierIndex: remembered.tierIndex,
                itemIndex: remembered.itemIndex,
                xmin: direct.xmin,
                xmax: direct.xmax,
                text: direct.text
              };
            }
            const fallbackIdx = tier.intervals.findIndex(
              (iv) =>
                iv.text === remembered.text &&
                iv.text !== '' &&
                Math.abs(iv.xmin - remembered.xmin) <= BLOCK_ALIGN_EPS &&
                Math.abs(iv.xmax - remembered.xmax) <= BLOCK_ALIGN_EPS
            );
            if (fallbackIdx !== -1) {
              const found = tier.intervals[fallbackIdx];
              return {
                tierIndex: remembered.tierIndex,
                itemIndex: fallbackIdx,
                xmin: found.xmin,
                xmax: found.xmax,
                text: found.text
              };
            }
          }
        }

        // 3. Fallback: best overlapping visible non-empty interval on the coarsest visible tier
        if (targetRange && targetRange.end > targetRange.start) {
          let best: {
            tierIndex: number;
            itemIndex: number;
            xmin: number;
            xmax: number;
            text: string;
            score: number;
          } | null = null;
          for (let ti = 0; ti < tg.tiers.length; ti++) {
            if (!isVis(ti)) continue;
            const tier = tg.tiers[ti];
            if (tier.kind !== 'intervalTier') continue;
            for (let ii = 0; ii < tier.intervals.length; ii++) {
              const iv = tier.intervals[ii];
              if (iv.text === '' || iv.xmax <= iv.xmin) continue;
              const overlap = Math.min(iv.xmax, targetRange.end) - Math.max(iv.xmin, targetRange.start);
              if (overlap <= 0) continue;
              const block = findAlignedBlock(
                tg,
                { xmin: iv.xmin, xmax: iv.xmax, tierIndex: ti, itemIndex: ii },
                hiddenTierIndices
              );
              const score =
                (block ? block.intervalSlices.length * 10 : 0) +
                overlap / Math.max(1e-6, iv.xmax - iv.xmin) -
                ti * 0.05;
              if (!best || score > best.score) {
                best = {
                  tierIndex: ti,
                  itemIndex: ii,
                  xmin: iv.xmin,
                  xmax: iv.xmax,
                  text: iv.text,
                  score
                };
              }
            }
          }
          if (best) {
            return {
              tierIndex: best.tierIndex,
              itemIndex: best.itemIndex,
              xmin: best.xmin,
              xmax: best.xmax,
              text: best.text
            };
          }
        }

        return null;
      },
      [tg, selection, hiddenTierIndices, activeTabId]
    );

    const remapBlockToPlayRange = useCallback(
      (tierIndex: number, itemIndex: number, bandIdx?: number) => {
        if (mode !== 'edit' || !playRange || playRange.end - playRange.start < 0.001) return false;
        const targetStart = Number(playRange.start.toFixed(6));
        const targetEnd = Number(playRange.end.toFixed(6));
        const res = transformAlignedBlock(tierIndex, itemIndex, targetStart, targetEnd, {
          mode: 'remap',
          bandIndex: bandIdx ?? selection?.bandIndex ?? 0
        });
        if (res.ok && res.changed) {
          if (!useEditorStore.getState().playing) {
            setPlaybackTime(res.finalXmin, true);
          }
          maybeAutoOpenInspector();
          return true;
        }
        return false;
      },
      [mode, playRange, transformAlignedBlock, selection?.bandIndex, setPlaybackTime, maybeAutoOpenInspector]
    );

    const buildBlockPreviewSlices = useCallback(
      (
        activeBand: BandLayout,
        block: AlignedBlock,
        newXmin: number,
        newXmax: number,
        blockedSide: 'left' | 'right' | null,
        blockerTierIndex: number | null
      ): BlockTierPreviewSlice[] => {
        const slices: BlockTierPreviewSlice[] = [];
        const clampedMin = Math.max(activeBand.startT, Math.min(activeBand.endT, newXmin));
        const clampedMax = Math.max(activeBand.startT, Math.min(activeBand.endT, newXmax));
        for (const islice of block.intervalSlices) {
          const tl = activeBand.tiersLayout[islice.tierIndex];
          if (!tl) continue;
          const mappedInterior = remapInteriorBoundaries(
            block.xmin,
            block.xmax,
            islice.interiorTimes,
            newXmin,
            newXmax
          );
          const interiorXs: number[] = [];
          const interiorLinXs: number[] = [];
          for (const it of mappedInterior) {
            if (it >= activeBand.startT - 1e-9 && it <= activeBand.endT + 1e-9) {
              interiorXs.push(xForTierTime(activeBand, islice.tierIndex, it));
              interiorLinXs.push(activeBand.linearXForTime(it));
            }
          }
          slices.push({
            tierIndex: islice.tierIndex,
            x0: xForTierTime(activeBand, islice.tierIndex, clampedMin),
            x1: xForTierTime(activeBand, islice.tierIndex, clampedMax),
            y0: tl.y,
            y1: tl.y + tl.h,
            interiorXs,
            interiorLinXs,
            blockedSide:
              blockedSide && blockerTierIndex === islice.tierIndex ? blockedSide : null
          });
        }
        for (const pslice of block.pointSlices) {
          const tl = activeBand.tiersLayout[pslice.tierIndex];
          const tier = tg.tiers[pslice.tierIndex];
          if (!tl || !tier || tier.kind !== 'textTier') continue;
          const pointXs: number[] = [];
          for (const pi of pslice.pointIndices) {
            const ptItem = tier.points[pi];
            if (!ptItem) continue;
            const mappedT = remapTimestampInBlock(
              block.xmin,
              block.xmax,
              ptItem.number,
              newXmin,
              newXmax
            );
            if (mappedT >= activeBand.startT - 1e-9 && mappedT <= activeBand.endT + 1e-9) {
              pointXs.push(xForTierTime(activeBand, pslice.tierIndex, mappedT));
            }
          }
          slices.push({
            tierIndex: pslice.tierIndex,
            x0: xForTierTime(activeBand, pslice.tierIndex, clampedMin),
            x1: xForTierTime(activeBand, pslice.tierIndex, clampedMax),
            y0: tl.y,
            y1: tl.y + tl.h,
            interiorXs: [],
            pointXs,
            blockedSide:
              blockedSide && blockerTierIndex === pslice.tierIndex ? blockedSide : null
          });
        }
        return slices;
      },
      [tg]
    );

    // Global keyboard shortcuts & 2D navigation
    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        if (isComposingEvent(e)) return;
        if (document.querySelector('.cust-key-btn.is-recording')) return;

        const hasOpenModal =
          exportOpen ||
          posterOpen ||
          aboutOpen ||
          shortcutsOpen ||
          Boolean(document.querySelector('.modal-backdrop.open'));

        const editable = isEditableTarget(e.target) || isEditableTarget(document.activeElement);

        // Input-allowed shortcuts (work inside InlineEditor / Inspector inputs too; plain letters stay typable)
        if (!hasOpenModal) {
          const allowInInput = !editable || isSafeInputShortcutEvent(e);
          if (allowInInput && matchesShortcut('replay-context', e, customShortcuts)) {
            e.preventDefault();
            replayCurrent(true);
            return;
          }
          if (allowInInput && matchesShortcut('replay-selection', e, customShortcuts)) {
            e.preventDefault();
            replayCurrent(false);
            return;
          }
          if (
            mode === 'edit' &&
            allowInInput &&
            (!editable || !e.defaultPrevented) &&
            matchesShortcut('ipa-cycle', e, customShortcuts)
          ) {
            e.preventDefault();
            cycleIpaMode();
            return;
          }
        }

        if (editable || hasOpenModal) return;
        if (e.defaultPrevented) return;
        if (e.target instanceof Element && e.target.closest('[data-a11y-control="true"]')) return;

        const stageKeyboardActive = isStageKeyboardScope({
          stageEl: stageRef.current,
          eventTarget: e.target,
          activeElement: document.activeElement,
          body: document.body,
          documentElement: document.documentElement
        });

        if (matchesZeroCrossingHoldDown(e, draggingRef.current, customShortcuts)) {
          zKeyDownRef.current = true;
        }
        if (e.key === 'Alt') {
          altKeyDownRef.current = true;
          if (!draggingRef.current && !inlineTargetRef.current && lastPointerRef.current) {
            refreshHoverGuideRef.current();
          }
        }
        if (e.key === 'Shift') {
          shiftKeyDownRef.current = true;
          if (!draggingRef.current && !inlineTargetRef.current) {
            svgRef.current?.classList.toggle('shift-split', mode === 'edit');
            if (lastPointerRef.current) refreshHoverGuideRef.current();
          }
        }

        const mod = e.ctrlKey || e.metaKey;
        const lower = e.key.toLowerCase();

        // Layered Escape: activeDrag -> spacePan -> styleBrush -> ctxMenu -> inline -> playRange -> selection (one layer per press)
        if (e.key === 'Escape' && !mod && !e.altKey && !e.shiftKey) {
          if (activeDragCancelRef.current) {
            e.preventDefault();
            activeDragCancelRef.current();
            return;
          }
          if (spacePanRef.current.held) {
            e.preventDefault();
            exitSpacePan(false);
            return;
          }
          if (rangeMarkModeRef.current || rangeMarkAnchorRef.current !== null) {
            e.preventDefault();
            setRangeMarkMode(false);
            setRangeMarkAnchor(null);
            announceLive('已退出单点区间选取模式', { immediate: true });
            return;
          }
          if (styleBrush) {
            e.preventDefault();
            clearStyleBrush();
            return;
          }
          if (ctxMenu) {
            e.preventDefault();
            setCtxMenu(null);
            return;
          }
          if (inlineTargetRef.current) {
            e.preventDefault();
            closeInlineRef.current(false);
            return;
          }
          if (smartSplitBar) {
            e.preventDefault();
            commitSmartSplitBarState(null, { clearHistoryMap: true });
            return;
          }
          if (multiSelection.length >= 2) {
            e.preventDefault();
            clearMultiSelection();
            return;
          }
          if (playRange) {
            e.preventDefault();
            setPlayRange(null);
            return;
          }
          if (selection) {
            e.preventDefault();
            setSelection(null);
            return;
          }
          return;
        }

        // Structural Mod+ shortcuts: Undo / Redo
        if (mod && !e.altKey && lower === 'z') {
          if (mode !== 'edit') return;
          e.preventDefault();
          if (e.shiftKey) redo();
          else undo();
          return;
        }
        if (mod && !e.altKey && lower === 'y') {
          if (mode !== 'edit') return;
          e.preventDefault();
          redo();
          return;
        }

        // Structural Mod+Home / Mod+End -> jump playhead to full start / end
        if (mod && !e.altKey && (e.key === 'Home' || e.key === 'End')) {
          e.preventDefault();
          const tTarget = e.key === 'Home' ? tg.xmin : tg.xmax;
          setPlaybackTime(tTarget, true);
          const stageEl = stageRef.current;
          if (stageEl) {
            if (e.key === 'Home') {
              stageEl.scrollTo({ left: 0, top: 0, behavior: 'smooth' });
            } else {
              stageEl.scrollTo({ left: stageEl.scrollWidth, top: stageEl.scrollHeight, behavior: 'smooth' });
            }
          }
          return;
        }

        // Structural Mod+Shift+ArrowLeft/Right (+ Alt ±1ms) -> cross-tier shared boundary/spine nudge
        if (
          mod &&
          e.shiftKey &&
          mode === 'edit' &&
          (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
          selection &&
          (selection.kind === 'boundary' || selection.kind === 'spine')
        ) {
          e.preventDefault();
          const dir: -1 | 1 = e.key === 'ArrowLeft' ? -1 : 1;
          const stepSec = e.altKey ? 0.001 : 0.01;
          const newT = Number((selection.time + dir * stepSec).toFixed(6));
          const nextSel: EditorSelection =
            selection.kind === 'boundary'
              ? {
                  kind: 'boundary',
                  tierIndex: selection.tierIndex,
                  time: newT,
                  bandIndex: selection.bandIndex
                }
              : {
                  kind: 'spine',
                  time: newT,
                  bandIndex: selection.bandIndex
                };
          moveSharedTimestamp(selection.time, newT, { nextSelection: nextSel });
          return;
        }

        // Structural Mod+C / Mod+Shift+C / Mod+X / Mod+V (guarded against native text selection)
        if (mod && !e.altKey && (lower === 'c' || lower === 'x' || lower === 'v') && selection) {
          const nativeSel = window.getSelection()?.toString() || '';
          if (nativeSel.length > 0) return;

          if (lower === 'c' && e.shiftKey) {
            if (selection.kind === 'interval') {
              const iv = tg.tiers[selection.tierIndex]?.intervals[selection.itemIndex];
              if (iv) {
                e.preventDefault();
                copyText(`${formatPraatDouble(iv.xmin)}\t${formatPraatDouble(iv.xmax)}`, '起止时间');
              }
            } else if (selection.kind === 'point') {
              const pt = tg.tiers[selection.tierIndex]?.points[selection.itemIndex];
              if (pt) {
                e.preventDefault();
                copyText(formatPraatDouble(pt.number), '时间戳');
              }
            } else if (selection.kind === 'boundary' || selection.kind === 'spine') {
              e.preventDefault();
              copyText(formatPraatDouble(selection.time), '边界时间');
            }
            return;
          }

          if (lower === 'c' && !e.shiftKey) {
            if (selection.kind === 'interval') {
              const iv = tg.tiers[selection.tierIndex]?.intervals[selection.itemIndex];
              if (iv) {
                e.preventDefault();
                copyText(iv.text, '区间文本');
              }
            } else if (selection.kind === 'point') {
              const pt = tg.tiers[selection.tierIndex]?.points[selection.itemIndex];
              if (pt) {
                e.preventDefault();
                copyText(pt.mark, '标点文本');
              }
            }
            return;
          }

          if (lower === 'x' && !e.shiftKey && mode === 'edit') {
            if (selection.kind === 'interval') {
              const tier = tg.tiers[selection.tierIndex];
              const tierName = formatTierLabel(tier?.name, selection.tierIndex);
              const iv = tier?.intervals[selection.itemIndex];
              if (iv) {
                e.preventDefault();
                copyText(iv.text, '区间文本（已剪切）');
                if (iv.text !== '') {
                  const oldText = iv.text;
                  commitTgMutation(
                    (_d, ctx) => {
                      const dTier = ctx.editTier(selection.tierIndex);
                      const target = dTier?.intervals[selection.itemIndex];
                      if (!target || target.text === '') return false;
                      target.text = '';
                    },
                    selection,
                    {
                      type: 'cut-text',
                      title: '剪切标注文本',
                      detail: `${tierName} · ${formatQuote(oldText)}`,
                      icon: 'cut',
                      tierName,
                      focusTime: iv.xmin
                    }
                  );
                }
              }
            } else if (selection.kind === 'point') {
              const tier = tg.tiers[selection.tierIndex];
              const tierName = formatTierLabel(tier?.name, selection.tierIndex);
              const pt = tier?.points[selection.itemIndex];
              if (pt) {
                e.preventDefault();
                copyText(pt.mark, '标点文本（已剪切）');
                if (pt.mark !== '') {
                  const oldMark = pt.mark;
                  commitTgMutation(
                    (_d, ctx) => {
                      const dTier = ctx.editTier(selection.tierIndex);
                      const target = dTier?.points[selection.itemIndex];
                      if (!target || target.mark === '') return false;
                      target.mark = '';
                    },
                    selection,
                    {
                      type: 'cut-text',
                      title: '剪切标注文本',
                      detail: `${tierName} · ${formatQuote(oldMark)}`,
                      icon: 'cut',
                      tierName,
                      focusTime: pt.number
                    }
                  );
                }
              }
            }
            return;
          }

          if (lower === 'v' && !e.shiftKey && mode === 'edit') {
            if (selection.kind === 'interval' || selection.kind === 'point') {
              if (!isTauriRuntime()) {
                // Let the browser dispatch a native `paste` event (handled above with zero permission prompt).
                return;
              }
              e.preventDefault();
              const snapSel = selection;
              void getPlatformBridge()
                .readClipboardText()
                .then((clip) => applyPastedTextToSelection(snapSel, clip))
                .catch(() => showToast('剪贴板读取受限', true));
            }
            return;
          }
        }

        // ====================================================================
        // Unified Rebindable Canvas Shortcuts (matchesShortcut)
        // ====================================================================

        // Shortcuts reference modal (default: ?, Mod+/, F1)
        if (matchesShortcut('shortcuts-modal', e, customShortcuts)) {
          e.preventDefault();
          setShortcutsOpen(!shortcutsOpen);
          return;
        }

        // Find / Replace (default: Mod+F / Mod+H)
        if (!e.defaultPrevented && matchesShortcut('find-open', e, customShortcuts)) {
          e.preventDefault();
          openFindBar(false);
          return;
        }
        if (!e.defaultPrevented && matchesShortcut('replace-open', e, customShortcuts)) {
          e.preventDefault();
          openFindBar(true);
          return;
        }

        // Playback stop & reset / toggle play (default: Shift+Space / Space)
        if (stageKeyboardActive && matchesShortcut('play-stop-reset', e, customShortcuts)) {
          e.preventDefault();
          const savedRange = playRange;
          const resetT = savedRange?.start ?? viewDomain?.min ?? tg.xmin;
          onStopPlayback();
          if (savedRange) setPlayRange(savedRange);
          setPlaybackTime(resetT, true);
          return;
        }
        // Hold Space + Drag Canvas Panning (only intercept when bare Space isn't rebound to another non-play-toggle action)
        const isPlainSpace =
          (e.code === 'Space' || e.key === ' ') &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey;
        if (
          stageKeyboardActive &&
          isPlainSpace &&
          !isSpaceReboundToOtherAction(mode, customShortcuts)
        ) {
          e.preventDefault();
          if (e.repeat || spacePanRef.current.held || draggingRef.current) {
            return;
          }
          const pan = spacePanRef.current;
          pan.held = true;
          pan.dragging = false;
          pan.didDrag = false;
          pan.downAt = performance.now();
          pan.shouldTogglePlayOnRelease = matchesShortcut('play-toggle', e, customShortcuts);
          clearHoverGuide();
          svgRef.current?.classList.remove('shift-split');
          stageRef.current?.classList.add('space-pan');
          return;
        }
        if (stageKeyboardActive && matchesShortcut('play-toggle', e, customShortcuts)) {
          e.preventDefault();
          if (e.repeat) return;
          onTogglePlay();
          return;
        }

        // Loop toggle (default: L)
        if (matchesShortcut('loop-toggle', e, customShortcuts)) {
          e.preventDefault();
          const nextLoop = !loop;
          setLoop(nextLoop);
          showToast(nextLoop ? '已开启循环播放' : '已关闭循环播放');
          return;
        }

        // Playback rate down / up (default: < / >)
        const isRateDown = matchesShortcut('rate-down', e, customShortcuts);
        const isRateUp = !isRateDown && matchesShortcut('rate-up', e, customShortcuts);
        if (isRateDown || isRateUp) {
          e.preventDefault();
          const nextRate = stepPlaybackRate(rate, isRateDown ? -1 : 1);
          setRate(nextRate);
          showToast(`播放倍速：${formatPlaybackRate(nextRate)}`);
          return;
        }

        // Seek playhead back / forward (default: , / .)
        const isSeekBack = matchesShortcut('seek-back', e, customShortcuts);
        const isSeekForward = !isSeekBack && matchesShortcut('seek-forward', e, customShortcuts);
        if (isSeekBack || isSeekForward) {
          e.preventDefault();
          if (e.repeat) return;
          const fullBounds = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration);
          const liveCurT = currentTimeRef.current;
          const base = Number.isFinite(liveCurT) ? liveCurT : fullBounds.min;
          const nextT = Math.max(
            fullBounds.min,
            Math.min(fullBounds.max, Number((base + (isSeekBack ? -0.1 : 0.1)).toFixed(6)))
          );
          if (playingRef.current) {
            const seekSpan = resolveSeekPlaybackSpan({
              nextT,
              tgXmin: tg.xmin,
              tgXmax: tg.xmax,
              audioOffset,
              audioDuration,
              playRange
            });
            if (seekSpan) {
              onStartPlayback(seekSpan.startT, seekSpan.endT, seekSpan.loopStartT);
            } else {
              onStopPlayback();
              setPlaybackTime(nextT, true);
            }
          } else {
            setPlaybackTime(nextT, true);
          }
          return;
        }

        // Jump to next / prev empty interval (default: N / Shift+N)
        const isEmptyNext = matchesShortcut('nav-empty-next', e, customShortcuts);
        const isEmptyPrev = !isEmptyNext && matchesShortcut('nav-empty-prev', e, customShortcuts);
        if (isEmptyNext || isEmptyPrev) {
          e.preventDefault();
          const ti = getTargetIntervalTierIndex(
            tg,
            selection,
            lastActiveTierIndex,
            hiddenTierIndices,
            layout.bands[0]?.finestIntervalTierIdx ?? -1
          );
          const tier = tg.tiers[ti];
          if (!tier || tier.kind !== 'intervalTier') {
            showToast('当前文档没有区间层');
            return;
          }
          const empties: number[] = [];
          tier.intervals.forEach((iv, idx) => {
            if (iv.text === '' && iv.xmax > iv.xmin) empties.push(idx);
          });
          if (empties.length === 0) {
            showToast(`「${tier.name || '当前层'}」没有空白区间`);
            return;
          }
          const curIdx =
            selection?.kind === 'interval' && selection.tierIndex === ti ? selection.itemIndex : -1;
          let targetIdx: number;
          let wrapped = false;
          if (!isEmptyPrev) {
            const after = empties.find((idx) => idx > curIdx);
            if (after !== undefined) {
              targetIdx = after;
            } else {
              targetIdx = empties[0];
              wrapped = curIdx !== -1;
            }
          } else {
            let before: number | undefined;
            for (let k = empties.length - 1; k >= 0; k--) {
              if (empties[k] < curIdx) {
                before = empties[k];
                break;
              }
            }
            if (before !== undefined) {
              targetIdx = before;
            } else {
              targetIdx = empties[empties.length - 1];
              wrapped = curIdx !== -1;
            }
          }
          let foundBand = 0;
          for (const band of layout.bands) {
            const tl = band.tiersLayout[ti];
            if (!tl) continue;
            if (tl.visibleIvs?.some((v) => v.iv.origIdx === targetIdx)) {
              foundBand = band.bandIndex;
              break;
            }
          }
          const iv = tier.intervals[targetIdx];
          if (iv) lastNavTimeRef.current = (iv.xmin + iv.xmax) / 2;
          const nextSel: EditorSelection = {
            kind: 'interval',
            tierIndex: ti,
            itemIndex: targetIdx,
            bandIndex: foundBand
          };
          setSelection(nextSel);
          syncAudioForSelection(nextSel);
          scrollSelectionIntoStageView(nextSel);
          if (wrapped) {
            showToast(isEmptyPrev ? '已循环回本层末尾空白区间' : '已循环回本层首个空白区间');
          }
          return;
        }

        // Locate playhead & select containing interval (default: G)
        if (matchesShortcut('locate-playhead', e, customShortcuts)) {
          e.preventDefault();
          const liveCurT = currentTimeRef.current;
          const t = Number.isFinite(liveCurT) ? liveCurT : tg.xmin;
          setPlaybackTime(t, true);
          const hiddenSet = new Set(hiddenTierIndices);
          const ti =
            selection &&
            'tierIndex' in selection &&
            !hiddenSet.has(selection.tierIndex) &&
            tg.tiers[selection.tierIndex]
              ? selection.tierIndex
              : !hiddenSet.has(lastActiveTierIndex) && tg.tiers[lastActiveTierIndex]
                ? lastActiveTierIndex
                : layout.bands[0]?.displayOrder[0] ?? 0;
          const hit = findBestVisibleItemInTier(ti, t);
          if (hit) {
            setSelection(hit);
            syncAudioForSelection(hit);
            scrollSelectionIntoStageView(hit);
          }
          return;
        }

        // Toggle Read / Edit mode (default: E)
        if (matchesShortcut('mode-toggle', e, customShortcuts)) {
          e.preventDefault();
          const nextMode = mode === 'edit' ? 'read' : 'edit';
          setMode(nextMode);
          showToast(nextMode === 'edit' ? '已进入编辑模式' : '已切换为只读模式');
          return;
        }

        // Zoom reset / focus (default: Shift+F / F)
        if (matchesShortcut('zoom-reset', e, customShortcuts)) {
          e.preventDefault();
          setViewDomain(null);
          return;
        }
        if (matchesShortcut('zoom-focus', e, customShortcuts)) {
          e.preventDefault();
          let targetDom: { min: number; max: number } | null = null;
          if (selection?.kind === 'interval') {
            const iv = tg.tiers[selection.tierIndex]?.intervals[selection.itemIndex];
            if (iv && iv.xmax > iv.xmin) targetDom = { min: iv.xmin, max: iv.xmax };
          }
          if (!targetDom && playRange && playRange.end > playRange.start) {
            targetDom = { min: playRange.start, max: playRange.end };
          }
          if (targetDom) {
            const already =
              viewDomain &&
              Math.abs(viewDomain.min - targetDom.min) < 1e-4 &&
              Math.abs(viewDomain.max - targetDom.max) < 1e-4;
            setViewDomain(already ? null : targetDom);
          } else if (viewDomain) {
            setViewDomain(null);
          }
          return;
        }

        // Scale & wrap toggles (default: V / W)
        if (matchesShortcut('scale-toggle', e, customShortcuts)) {
          e.preventDefault();
          const hasMixedOverrides = Object.keys(tierScaleOverrides).length > 0;
          const next =
            scaleMode === 'elastic'
              ? hasMixedOverrides
                ? 'mixed'
                : 'linear'
              : scaleMode === 'mixed'
                ? 'linear'
                : 'elastic';
          setScaleMode(next);
          showToast(
            next === 'linear'
              ? '时间比例：线性等比 (1:1)'
              : next === 'mixed'
                ? '时间比例：分层混合比例'
                : '时间比例：自适应双尺'
          );
          return;
        }
        if (matchesShortcut('wrap-toggle', e, customShortcuts)) {
          e.preventDefault();
          const next = wrapMode === 'auto' ? 'single' : 'auto';
          autoSwitchedToSingleRef.current = false;
          setWrapMode(next);
          showToast(next === 'single' ? '排版：单行长卷展开' : '排版：自动折行');
          return;
        }

        // Legend toggle (default: Alt+L)
        if (matchesShortcut('legend-toggle', e, customShortcuts)) {
          e.preventDefault();
          toggleLegend();
          return;
        }

        // Virtual IPA dock toggle (default: Alt+K)
        if (matchesShortcut('ipa-dock-toggle', e, customShortcuts)) {
          e.preventDefault();
          if (mode === 'edit') setIpaDockOpen(!ipaDockOpen);
          else showToast('音标键盘仅在编辑模式可用');
          return;
        }

        // Inline edit (default: Enter, F2; in read mode plays selected item)
        if (stageKeyboardActive && matchesShortcut('inline-edit', e, customShortcuts) && selection) {
          if (mode === 'edit') {
            if (selection.kind === 'interval' || selection.kind === 'point') {
              e.preventDefault();
              openInline(selection);
            } else if (selection.kind === 'tier') {
              e.preventDefault();
              openInline({ kind: 'tier-name', tierIndex: selection.tierIndex });
            }
            return;
          } else if (mode === 'read') {
            if (selection.kind === 'interval') {
              const iv = tg.tiers[selection.tierIndex]?.intervals[selection.itemIndex];
              if (iv && iv.xmax > iv.xmin) {
                e.preventDefault();
                setPlayRange({ start: iv.xmin, end: iv.xmax });
                onStartPlayback(iv.xmin, iv.xmax);
              }
            } else if (selection.kind === 'point') {
              const pt = tg.tiers[selection.tierIndex]?.points[selection.itemIndex];
              if (pt) {
                e.preventDefault();
                setPlayRange(null);
                const fullBounds = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration);
                if (fullBounds.max > pt.number) {
                  onStartPlayback(pt.number, fullBounds.max, fullBounds.min);
                }
              }
            }
            return;
          }
        }

        // Edit-only rebindable canvas actions
        if (mode === 'edit') {
          // Drop boundary across all visible interval tiers at playhead (default: Shift+B)
          if (matchesShortcut('tap-split-all-tiers', e, customShortcuts)) {
            e.preventDefault();
            const splitT = Number(currentTimeRef.current.toFixed(6));
            if (!Number.isFinite(splitT) || splitT <= tg.xmin + 1e-6 || splitT >= tg.xmax - 1e-6) {
              showToast('请先将播放头定位到文档内部时刻', true);
              return;
            }
            const hiddenSet = new Set(hiddenTierIndices);
            let visibleIntervalTiers = 0;
            let splitCount = 0;
            for (let ti = 0; ti < tg.tiers.length; ti++) {
              if (hiddenSet.has(ti)) continue;
              const t = tg.tiers[ti];
              if (t.kind !== 'intervalTier') continue;
              visibleIntervalTiers++;
              if (t.intervals.some((iv) => iv.xmin < splitT - 1e-6 && iv.xmax > splitT + 1e-6)) {
                splitCount++;
              }
            }
            if (visibleIntervalTiers === 0) {
              showToast('当前没有可见的区间层', true);
              return;
            }
            if (splitCount === 0) {
              showToast('该时刻在全部可见区间层已存在边界');
              return;
            }
            commitTgMutation(
              (draft, ctx) => {
                let applied = 0;
                for (let ti = 0; ti < draft.tiers.length; ti++) {
                  if (hiddenSet.has(ti)) continue;
                  const origTier = draft.tiers[ti];
                  if (origTier.kind !== 'intervalTier') continue;
                  const idx = origTier.intervals.findIndex(
                    (iv) => iv.xmin < splitT - 1e-6 && iv.xmax > splitT + 1e-6
                  );
                  if (idx !== -1) {
                    const t = ctx.editTier(ti);
                    if (!t || t.kind !== 'intervalTier') continue;
                    const iv = t.intervals[idx];
                    const right = { xmin: splitT, xmax: iv.xmax, text: '' };
                    iv.xmax = splitT;
                    t.intervals.splice(idx + 1, 0, right);
                    applied++;
                  }
                }
                if (applied === 0) return false;
              },
              undefined,
              {
                type: 'split-all-tiers',
                title: '全层落边界',
                detail: `${splitCount} 个区间层 · ${formatTimeSec(splitT)}`,
                icon: 'splitAllTiers',
                focusTime: splitT
              }
            );
            showToast(`已在 ${splitCount} 个区间层落边界 (${splitT.toFixed(3)} s)`);
            return;
          }

          // Drop boundary at playhead on active interval tier (default: B)
          if (matchesShortcut('tap-split-playhead', e, customShortcuts)) {
            e.preventDefault();
            const splitT = Number(currentTimeRef.current.toFixed(6));
            const ti = getTargetIntervalTierIndex(
              tg,
              selection,
              lastActiveTierIndex,
              hiddenTierIndices,
              layout.bands[0]?.finestIntervalTierIdx ?? -1
            );
            const tier = tg.tiers[ti];
            if (!tier || tier.kind !== 'intervalTier') {
              showToast('当前没有可见的区间层', true);
              return;
            }
            const idx = tier.intervals.findIndex(
              (iv) => Number.isFinite(splitT) && iv.xmin < splitT - 1e-6 && iv.xmax > splitT + 1e-6
            );
            if (idx !== -1) {
              splitInterval(ti, idx, splitT);
            } else if (
              selection?.kind === 'interval' &&
              !hiddenTierIndices.includes(selection.tierIndex)
            ) {
              splitInterval(selection.tierIndex, selection.itemIndex);
            } else {
              showToast('播放头未位于可切分区间内部');
            }
            return;
          }

          // Split selected interval at midpoint (default: S)
          if (matchesShortcut('split-mid', e, customShortcuts)) {
            if (selection?.kind === 'interval' && !hiddenTierIndices.includes(selection.tierIndex)) {
              e.preventDefault();
              splitInterval(selection.tierIndex, selection.itemIndex);
            }
            return;
          }

          // Add point at playhead on active TextTier (default: P)
          if (matchesShortcut('add-point-playhead', e, customShortcuts)) {
            e.preventDefault();
            const ti = getTargetTextTierIndex(tg, selection, lastActiveTierIndex, hiddenTierIndices);
            if (ti < 0) {
              showToast('当前没有可见的点层 (TextTier)');
              return;
            }
            const liveCurT = currentTimeRef.current;
            const idx = addPointAt(ti, Number.isFinite(liveCurT) ? liveCurT : tg.xmin);
            if (idx !== null && !playingRef.current) {
              pendingInlineOpenRef.current = { kind: 'point', tierIndex: ti, itemIndex: idx };
            }
            return;
          }

          // Remap aligned block (or active multi-selection) to current playRange (default: Shift+I)
          if (matchesShortcut('remap-block-to-playrange', e, customShortcuts)) {
            if (playRange && playRange.end - playRange.start >= 0.001) {
              e.preventDefault();
              if (multiAnalysis.count >= 2) {
                if (multiAnalysis.capabilities.canRemapToPlayRange) {
                  alignMultiSelectionBounds('to-range', playRange);
                } else {
                  showToast('分散复选区间不支持重映射到单一选区', true);
                }
                return;
              }
              const anchor = resolveRemapAnchor(playRange);
              if (anchor) {
                remapBlockToPlayRange(anchor.tierIndex, anchor.itemIndex, selection?.bandIndex);
              } else {
                showToast('请先选中一个非空区间，或在语谱图框选与标注块重叠的范围', true);
              }
            }
            return;
          }

          // Create interval from playRange (default: I)
          if (matchesShortcut('create-from-playrange', e, customShortcuts)) {
            if (playRange && playRange.end - playRange.start >= 0.001) {
              e.preventDefault();
              const ti = getTargetIntervalTierIndex(
                tg,
                selection,
                lastActiveTierIndex,
                hiddenTierIndices,
                layout.bands[0]?.finestIntervalTierIdx ?? -1
              );
              if (ti >= 0) {
                createIntervalFromPlayRange(ti, selection?.bandIndex);
              } else {
                showToast('当前文档没有区间层 (IntervalTier)', true);
              }
            }
            return;
          }

          // Select selected interval's left / right interior boundary (default: [ / ])
          const isSelectLeft = matchesShortcut('select-left-edge', e, customShortcuts);
          const isSelectRight = !isSelectLeft && matchesShortcut('select-right-edge', e, customShortcuts);
          if ((isSelectLeft || isSelectRight) && selection?.kind === 'interval') {
            e.preventDefault();
            const tier = tg.tiers[selection.tierIndex];
            const iv = tier?.intervals[selection.itemIndex];
            if (!tier || !iv) return;
            const edgeT = isSelectLeft ? iv.xmin : iv.xmax;
            if (edgeT <= tier.xmin + 1e-9 || edgeT >= tier.xmax - 1e-9) {
              showToast('该侧为层端点，无内部边界');
              return;
            }
            const nextSel: EditorSelection = {
              kind: 'boundary',
              tierIndex: selection.tierIndex,
              time: edgeT,
              bandIndex: selection.bandIndex
            };
            setSelection(nextSel);
            scrollSelectionIntoStageView(nextSel);
            return;
          }

          // Non-destructive merge left / right (default: Shift+M / M); in multi-select merges contiguous run
          const isMergeLeft = matchesShortcut('merge-left', e, customShortcuts);
          const isMergeRight = !isMergeLeft && matchesShortcut('merge-right', e, customShortcuts);
          if ((isMergeLeft || isMergeRight) && multiAnalysis.count >= 2) {
            e.preventDefault();
            if (multiAnalysis.capabilities.canMerge) {
              mergeMultiSelection();
            } else {
              showToast('仅支持合并同一层内的连续复选区间', true);
            }
            return;
          }
          if ((isMergeLeft || isMergeRight) && selection?.kind === 'interval') {
            e.preventDefault();
            const tier = tg.tiers[selection.tierIndex];
            if (!tier) return;
            if (isMergeLeft) {
              if (selection.itemIndex === 0) {
                showToast('首格无法向左合并');
                return;
              }
              mergeIntervalWith(selection.tierIndex, selection.itemIndex, -1);
            } else {
              if (selection.itemIndex >= tier.intervals.length - 1) {
                showToast('末格无法向右合并');
                return;
              }
              mergeIntervalWith(selection.tierIndex, selection.itemIndex, 1);
            }
            return;
          }

          // Shift interval texts without altering boundary times (default: Alt+< / Alt+>)
          const isAbsorbRightShift = matchesShortcut('edit.absorbRightTextAndShift', e, customShortcuts);
          const isShiftTextRight =
            !isAbsorbRightShift && matchesShortcut('edit.shiftTextRightFrom', e, customShortcuts);
          if ((isAbsorbRightShift || isShiftTextRight) && selection?.kind === 'interval' && multiAnalysis.count < 2) {
            e.preventDefault();
            if (isAbsorbRightShift) {
              if (!absorbRightTextAndShift(selection.tierIndex, selection.itemIndex)) {
                showToast('右侧没有可合并前移的文字');
              }
            } else if (!shiftTextRightFrom(selection.tierIndex, selection.itemIndex)) {
              const tier = tg.tiers[selection.tierIndex];
              const isLast = Boolean(tier && selection.itemIndex >= tier.intervals.length - 1);
              showToast(isLast ? '已在最末格，无法继续后移' : '当前格无文字可后移');
            }
            return;
          }

          // Snap boundary / spine to nearest audio zero-crossing (default: Z)
          if (
            !e.repeat &&
            !draggingRef.current &&
            selection &&
            (selection.kind === 'boundary' || selection.kind === 'spine') &&
            matchesShortcut('snap-zero-crossing', e, customShortcuts)
          ) {
            e.preventDefault();
            void snapTargetToZeroCrossing(selection);
            return;
          }
        }

        // Alt + seek-back / seek-forward -> fine ±10 ms playhead seek (preserves e.altKey + physical e.code on macOS!)
        if (!mod && e.altKey && !e.shiftKey) {
          const isFineBack = matchesAltVariantOfShortcut('seek-back', e, customShortcuts);
          const isFineFwd =
            !isFineBack && matchesAltVariantOfShortcut('seek-forward', e, customShortcuts);
          if (isFineBack || isFineFwd) {
            e.preventDefault();
            if (e.repeat) return;
            const fullBounds = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration);
            const liveCurT = currentTimeRef.current;
            const base = Number.isFinite(liveCurT) ? liveCurT : fullBounds.min;
            const nextT = Math.max(
              fullBounds.min,
              Math.min(fullBounds.max, Number((base + (isFineBack ? -0.01 : 0.01)).toFixed(6)))
            );
            if (playingRef.current) {
              const seekSpan = resolveSeekPlaybackSpan({
                nextT,
                tgXmin: tg.xmin,
                tgXmax: tg.xmax,
                audioOffset,
                audioDuration,
                playRange
              });
              if (seekSpan) {
                onStartPlayback(seekSpan.startT, seekSpan.endT, seekSpan.loopStartT);
              } else {
                onStopPlayback();
                setPlaybackTime(nextT, true);
              }
            } else {
              setPlaybackTime(nextT, true);
            }
            return;
          }
        }

        // Stop here for any other Mod+ shortcut (handled in App or browser)
        if (mod) return;

        // Structural Alt+1..6 -> right sidebar tabs (inspector / style / tiers / history / settings / plugins)
        // Structural Alt+7..9 -> pinned right-rail plugins (even when folded on short screens)
        if (e.altKey && !e.shiftKey) {
          if (
            e.code === 'Digit1' ||
            e.code === 'Digit2' ||
            e.code === 'Digit3' ||
            e.code === 'Digit4' ||
            e.code === 'Digit5' ||
            e.code === 'Digit6' ||
            e.code === 'Digit7' ||
            e.code === 'Digit8' ||
            e.code === 'Digit9'
          ) {
            const vadWasOpen = Boolean(vadBanner || vadOverlay);

            if (e.code === 'Digit6') {
              e.preventDefault();
              if (vadWasOpen) onCloseVad?.();
              const editorSt = useEditorStore.getState();
              const pluginSt = usePluginStore.getState();
              if (
                !vadWasOpen &&
                editorSt.sidebarOpen &&
                editorSt.sidebarTab === 'plugins' &&
                pluginSt.activePluginId === null
              ) {
                setSidebarOpen(false);
              } else {
                pluginSt.openPluginHub();
                setSidebarTab('plugins');
                setSidebarOpen(true);
              }
              return;
            }

            if (e.code === 'Digit7' || e.code === 'Digit8' || e.code === 'Digit9') {
              const slotIdx = e.code === 'Digit7' ? 0 : e.code === 'Digit8' ? 1 : 2;
              const pluginSt = usePluginStore.getState();
              const targetId = pluginSt.pinnedIds[slotIdx];
              if (!targetId || !pluginSt.plugins[targetId]?.enabled) return;
              e.preventDefault();
              if (vadWasOpen) onCloseVad?.();
              const editorSt = useEditorStore.getState();
              if (
                !vadWasOpen &&
                editorSt.sidebarOpen &&
                editorSt.sidebarTab === 'plugins' &&
                pluginSt.activePluginId === targetId
              ) {
                setSidebarOpen(false);
              } else {
                pluginSt.openPluginPanel(targetId);
                setSidebarTab('plugins');
                setSidebarOpen(true);
              }
              return;
            }

            e.preventDefault();
            if (vadWasOpen) onCloseVad?.();
            const tab: SidebarTab =
              e.code === 'Digit1'
                ? 'inspector'
                : e.code === 'Digit2'
                  ? 'style'
                  : e.code === 'Digit3'
                    ? 'tiers'
                    : e.code === 'Digit4'
                      ? 'history'
                      : 'settings';
            setSidebarTab(tab);
            setSidebarOpen(true);
            return;
          }
        }

        // Keyboard non-drag playback range mark start / end (Shift+[ / Shift+])
        if (stageKeyboardActive && e.shiftKey && !mod && !e.altKey && (e.code === 'BracketLeft' || e.key === '{')) {
          e.preventDefault();
          markRangeBoundaryFromKeyboard('start');
          return;
        }
        if (stageKeyboardActive && e.shiftKey && !mod && !e.altKey && (e.code === 'BracketRight' || e.key === '}')) {
          e.preventDefault();
          markRangeBoundaryFromKeyboard('end');
          return;
        }

        // Keyboard non-drag canvas panning (Alt + Arrow keys)
        if (
          stageKeyboardActive &&
          e.altKey &&
          !e.shiftKey &&
          !mod &&
          (e.key === 'ArrowLeft' ||
            e.key === 'ArrowRight' ||
            e.key === 'ArrowUp' ||
            e.key === 'ArrowDown')
        ) {
          e.preventDefault();
          const stepPx = 160;
          if (e.key === 'ArrowLeft') panStageBy(-stepPx, 0, '向左');
          else if (e.key === 'ArrowRight') panStageBy(stepPx, 0, '向右');
          else if (e.key === 'ArrowUp') panStageBy(0, -stepPx, '向上');
          else if (e.key === 'ArrowDown') panStageBy(0, stepPx, '向下');
          return;
        }

        // Structural Arrows (scoped to stage focus; Tab is left to native DOM focus traversal)
        if (stageKeyboardActive && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          e.preventDefault();
          const dir: -1 | 1 = e.key === 'ArrowLeft' ? -1 : 1;
          if (
            mode === 'edit' &&
            e.shiftKey &&
            selection &&
            (selection.kind === 'boundary' || selection.kind === 'point' || selection.kind === 'spine')
          ) {
            // Shift+Left/Right micro-nudge boundary, point, or spine by ±10 ms (±1 ms with Alt)
            const stepSec = e.altKey ? 0.001 : 0.01;
            if (selection.kind === 'boundary') {
              const newT = Number((selection.time + dir * stepSec).toFixed(6));
              if (
                moveTierBoundary(selection.tierIndex, selection.time, newT, false, {
                  nextSelection: {
                    kind: 'boundary',
                    tierIndex: selection.tierIndex,
                    time: newT,
                    bandIndex: selection.bandIndex
                  }
                })
              ) {
                notifyReviewInteriorBoundaryMoved(selection.tierIndex, selection.time, newT);
              }
            } else if (selection.kind === 'spine') {
              const newT = Number((selection.time + dir * stepSec).toFixed(6));
              moveSharedTimestamp(selection.time, newT, {
                nextSelection: {
                  kind: 'spine',
                  time: newT,
                  bandIndex: selection.bandIndex
                }
              });
            } else {
              const ti = selection.tierIndex;
              const pi = selection.itemIndex;
              const tier = tg.tiers[ti];
              const pt = tier?.points[pi];
              if (tier && pt) {
                const oldT = pt.number;
                const newT = Number(
                  Math.max(tier.xmin, Math.min(tier.xmax, oldT + dir * stepSec)).toFixed(6)
                );
                if (tier.points.some((p, i) => i !== pi && p.number === newT)) {
                  showToast('目标时刻已存在标点', true);
                } else if (Math.abs(newT - oldT) > 1e-9) {
                  const tierName = formatTierLabel(tier.name, ti);
                  commitTgMutation(
                    (_draft, ctx) => {
                      const dTier = ctx.editTier(ti);
                      if (!dTier || dTier.kind !== 'textTier') return false;
                      const targetPt = dTier.points[pi];
                      if (!targetPt) return false;
                      targetPt.number = newT;
                      dTier.points.sort((a, b) => a.number - b.number);
                      const newIdx = dTier.points.indexOf(targetPt);
                      ctx.setNextSelection({
                        kind: 'point',
                        tierIndex: ti,
                        itemIndex: Math.max(0, newIdx),
                        bandIndex: selection.bandIndex
                      });
                    },
                    undefined,
                    {
                      type: 'move-point',
                      title: '移动标注点',
                      detail: `${tierName} · ${formatTimeSec(oldT)} → ${formatTimeSec(newT)} (${formatDeltaTime(newT - oldT)})`,
                      icon: 'nudgeFine',
                      tierName,
                      focusTime: newT,
                      coalesce: {
                        key: `move-point:${ti}`,
                        originValue: oldT,
                        latestValue: newT,
                        chainPrevLatest: oldT,
                        formatMergedDetail: (orig, latest, count) => {
                          const o = Number(orig);
                          const l = Number(latest);
                          return `${tierName} · ${formatTimeSec(o)} → ${formatTimeSec(l)} (${formatDeltaTime(l - o)}${count > 1 ? ` · ${count}次` : ''})`;
                        }
                      }
                    }
                  );
                }
              }
            }
          } else if (!e.altKey) {
            stepSelection(dir, 'x', false);
          }
          return;
        }

        if (stageKeyboardActive && e.key === 'ArrowUp' && !e.altKey) {
          e.preventDefault();
          stepSelection(-1, 'y', false);
          return;
        }
        if (stageKeyboardActive && e.key === 'ArrowDown' && !e.altKey) {
          e.preventDefault();
          stepSelection(1, 'y', false);
          return;
        }

        // Structural Home / End -> first / last item in active tier
        if (stageKeyboardActive && (e.key === 'Home' || e.key === 'End') && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          const hiddenSet = new Set(hiddenTierIndices);
          const ti =
            selection &&
            'tierIndex' in selection &&
            !hiddenSet.has(selection.tierIndex) &&
            tg.tiers[selection.tierIndex]
              ? selection.tierIndex
              : !hiddenSet.has(lastActiveTierIndex) && tg.tiers[lastActiveTierIndex]
                ? lastActiveTierIndex
                : layout.bands[0]?.displayOrder[0] ?? 0;
          const tier = tg.tiers[ti];
          if (!tier) return;
          const wantFirst = e.key === 'Home';
          if (tier.kind === 'intervalTier' && tier.intervals.length > 0) {
            const idx = wantFirst ? 0 : tier.intervals.length - 1;
            const iv = tier.intervals[idx];
            if (iv) lastNavTimeRef.current = (iv.xmin + iv.xmax) / 2;
            const nextSel: EditorSelection = {
              kind: 'interval',
              tierIndex: ti,
              itemIndex: idx,
              bandIndex: wantFirst ? 0 : Math.max(0, layout.bands.length - 1)
            };
            setSelection(nextSel);
            syncAudioForSelection(nextSel);
            scrollSelectionIntoStageView(nextSel);
          } else if (tier.kind === 'textTier' && tier.points.length > 0) {
            const idx = wantFirst ? 0 : tier.points.length - 1;
            const pt = tier.points[idx];
            if (pt) lastNavTimeRef.current = pt.number;
            const nextSel: EditorSelection = {
              kind: 'point',
              tierIndex: ti,
              itemIndex: idx,
              bandIndex: wantFirst ? 0 : Math.max(0, layout.bands.length - 1)
            };
            setSelection(nextSel);
            scrollSelectionIntoStageView(nextSel);
          }
          return;
        }

        // Read-mode Enter fallback if inline-edit was rebound away from Enter
        if (stageKeyboardActive && e.key === 'Enter' && !e.shiftKey && !e.altKey && mode === 'read' && selection) {
          if (selection.kind === 'interval') {
            const iv = tg.tiers[selection.tierIndex]?.intervals[selection.itemIndex];
            if (iv && iv.xmax > iv.xmin) {
              e.preventDefault();
              setPlayRange({ start: iv.xmin, end: iv.xmax });
              onStartPlayback(iv.xmin, iv.xmax);
            }
          } else if (selection.kind === 'point') {
            const pt = tg.tiers[selection.tierIndex]?.points[selection.itemIndex];
            if (pt) {
              e.preventDefault();
              setPlayRange(null);
              const fullBounds = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration);
              if (fullBounds.max > pt.number) {
                onStartPlayback(pt.number, fullBounds.max, fullBounds.min);
              }
            }
          }
          return;
        }

        // Structural 4-Quadrant Backspace / Delete / Shift+Backspace / Shift+Delete
        if ((e.key === 'Delete' || e.key === 'Backspace') && !e.altKey && mode === 'edit' && multiAnalysis.count >= 2) {
          e.preventDefault();
          clearMultiSelectionText();
          return;
        }
        if ((e.key === 'Delete' || e.key === 'Backspace') && !e.altKey && mode === 'edit' && selection) {
          const isBackspace = e.key === 'Backspace';
          const isDelete = e.key === 'Delete';
          e.preventDefault();

          if (selection.kind === 'interval') {
            const ti = selection.tierIndex;
            const ii = selection.itemIndex;
            const tier = tg.tiers[ti];
            const iv = tier?.intervals[ii];
            if (!tier || !iv) return;

            const tierName = formatTierLabel(tier.name, ti);
            // Zero-duration interval
            if (iv.xmax <= iv.xmin) {
              const remLen = tier.intervals.length - 1;
              const nextIdx =
                remLen <= 0
                  ? -1
                  : isBackspace
                    ? Math.max(0, ii - 1)
                    : Math.min(remLen - 1, ii);
              const nextSel: EditorSelection =
                nextIdx >= 0
                  ? { kind: 'interval', tierIndex: ti, itemIndex: nextIdx, bandIndex: selection.bandIndex }
                  : null;
              commitTgMutation(
                (_draft, ctx) => {
                  const dTier = ctx.editTier(ti);
                  if (!dTier || !dTier.intervals[ii]) return false;
                  dTier.intervals.splice(ii, 1);
                },
                nextSel,
                {
                  type: 'delete-zero-interval',
                  title: '删除零时长区间',
                  detail: `${tierName} · ${formatTimeSec(iv.xmin)}`,
                  icon: 'trash',
                  tierName,
                  focusTime: iv.xmin
                }
              );
              return;
            }

            // Non-empty interval
            if (iv.text !== '') {
              const oldText = iv.text;
              if (!e.shiftKey) {
                commitTgMutation(
                  (_draft, ctx) => {
                    const dTier = ctx.editTier(ti);
                    const target = dTier?.intervals[ii];
                    if (!target || target.text === '') return false;
                    target.text = '';
                  },
                  selection,
                  {
                    type: 'clear-interval-text',
                    title: '清空区间文本',
                    detail: `${tierName} · 原${formatQuote(oldText)}`,
                    icon: 'clear',
                    tierName,
                    focusTime: iv.xmin
                  }
                );
                showToast(
                  isBackspace
                    ? '已清空文本（再按 Backspace 移除左边界）'
                    : '已清空文本（再按 Delete 移除右边界）'
                );
                return;
              }
              // Shift+Backspace: clear text & merge left; Shift+Delete: clear text & merge right
              if (isBackspace) {
                if (ii === 0) {
                  commitTgMutation(
                    (_draft, ctx) => {
                      const dTier = ctx.editTier(ti);
                      const target = dTier?.intervals[ii];
                      if (!target || target.text === '') return false;
                      target.text = '';
                    },
                    selection,
                    {
                      type: 'clear-interval-text',
                      title: '清空区间文本',
                      detail: `${tierName} · 原${formatQuote(oldText)}`,
                      icon: 'clear',
                      tierName,
                      focusTime: iv.xmin
                    }
                  );
                  showToast('首格无左边界可移除');
                  return;
                }
                const nextSel: EditorSelection = {
                  kind: 'interval',
                  tierIndex: ti,
                  itemIndex: ii - 1,
                  bandIndex: selection.bandIndex
                };
                commitTgMutation(
                  (_draft, ctx) => {
                    const dTier = ctx.editTier(ti);
                    if (!dTier) return false;
                    const prev = dTier.intervals[ii - 1];
                    const cur = dTier.intervals[ii];
                    if (!prev || !cur) return false;
                    prev.xmax = cur.xmax;
                    dTier.intervals.splice(ii, 1);
                  },
                  nextSel,
                  {
                    type: 'clear-and-remove-edge',
                    title: '清除并移除左界',
                    detail: `${tierName} · 原${formatQuote(oldText)}`,
                    icon: 'trash',
                    tierName,
                    focusTime: iv.xmin
                  }
                );
                return;
              }
              if (ii >= tier.intervals.length - 1) {
                commitTgMutation(
                  (_draft, ctx) => {
                    const dTier = ctx.editTier(ti);
                    const target = dTier?.intervals[ii];
                    if (!target || target.text === '') return false;
                    target.text = '';
                  },
                  selection,
                  {
                    type: 'clear-interval-text',
                    title: '清空区间文本',
                    detail: `${tierName} · 原${formatQuote(oldText)}`,
                    icon: 'clear',
                    tierName,
                    focusTime: iv.xmin
                  }
                );
                showToast('末格无右边界可移除');
                return;
              }
              commitTgMutation(
                (_draft, ctx) => {
                  const dTier = ctx.editTier(ti);
                  if (!dTier) return false;
                  const cur = dTier.intervals[ii];
                  const next = dTier.intervals[ii + 1];
                  if (!cur || !next) return false;
                  cur.xmax = next.xmax;
                  cur.text = next.text;
                  dTier.intervals.splice(ii + 1, 1);
                },
                selection,
                {
                  type: 'clear-and-remove-edge',
                  title: '清除并移除右界',
                  detail: `${tierName} · 原${formatQuote(oldText)}`,
                  icon: 'trash',
                  tierName,
                  focusTime: iv.xmax
                }
              );
              return;
            }

            // Empty interval
            if (isBackspace) {
              if (ii === 0) {
                showToast('首格无法移除左边界');
                return;
              }
              mergeIntervalWith(ti, ii, -1);
            } else {
              if (ii >= tier.intervals.length - 1) {
                showToast('末格无法移除右边界');
                return;
              }
              mergeIntervalWith(ti, ii, 1);
            }
            return;
          }

          if (selection.kind === 'boundary') {
            if (e.shiftKey) {
              deleteBoundaryAcrossAllTiers(selection.time);
            } else {
              deleteBoundaryAt(selection.tierIndex, selection.time);
            }
            return;
          }

          if (selection.kind === 'point') {
            const ti = selection.tierIndex;
            const pi = selection.itemIndex;
            const tier = tg.tiers[ti];
            const pt = tier?.points[pi];
            if (!tier || !pt) return;
            const tierName = formatTierLabel(tier.name, ti);
            if (e.shiftKey && isBackspace) {
              if (pt.mark !== '') {
                const oldMark = pt.mark;
                commitTgMutation(
                  (_draft, ctx) => {
                    const dTier = ctx.editTier(ti);
                    const target = dTier?.points[pi];
                    if (!target || target.mark === '') return false;
                    target.mark = '';
                  },
                  selection,
                  {
                    type: 'clear-point-text',
                    title: '清空标点文本',
                    detail: `${tierName} · ${formatTimeSec(pt.number)} 原${formatQuote(oldMark)}`,
                    icon: 'clear',
                    tierName,
                    focusTime: pt.number
                  }
                );
              }
              return;
            }
            const remLen = tier.points.length - 1;
            const nextIdx =
              remLen <= 0 ? -1 : isBackspace ? Math.max(0, pi - 1) : Math.min(remLen - 1, pi);
            const nextSel: EditorSelection =
              nextIdx >= 0
                ? { kind: 'point', tierIndex: ti, itemIndex: nextIdx, bandIndex: selection.bandIndex }
                : null;
            const ptTime = pt.number;
            const ptMark = pt.mark;
            commitTgMutation(
              (_draft, ctx) => {
                const dTier = ctx.editTier(ti);
                if (!dTier || !dTier.points[pi]) return false;
                dTier.points.splice(pi, 1);
              },
              nextSel,
              {
                type: 'delete-point',
                title: '删除标注点',
                detail: `${tierName} · ${formatTimeSec(ptTime)} ${formatQuote(ptMark)}`,
                icon: 'trash',
                tierName,
                focusTime: ptTime
              }
            );
            return;
          }

          if (selection.kind === 'tier') {
            if (e.shiftKey && isDelete) {
              removeTierWithUndoToast(selection.tierIndex);
            } else if (!e.shiftKey) {
              showToast('删除整层请按 Shift+Delete');
            }
            return;
          }

          if (selection.kind === 'spine') {
            if (e.shiftKey) {
              deleteBoundaryAcrossAllTiers(selection.time);
            }
            return;
          }
        }
      };

      const onKeyUp = (e: KeyboardEvent) => {
        if (matchesZeroCrossingHoldUp(e, customShortcuts)) zKeyDownRef.current = false;
        if (e.key === 'Alt') {
          altKeyDownRef.current = false;
          if (!draggingRef.current && !inlineTargetRef.current && lastPointerRef.current) {
            refreshHoverGuideRef.current();
          }
        }
        if (e.key === 'Shift') {
          shiftKeyDownRef.current = false;
          svgRef.current?.classList.remove('shift-split');
          if (!draggingRef.current && !inlineTargetRef.current && lastPointerRef.current) {
            refreshHoverGuideRef.current();
          }
        }
      };
      const onBlur = () => {
        zKeyDownRef.current = false;
        altKeyDownRef.current = false;
        shiftKeyDownRef.current = false;
        svgRef.current?.classList.remove('shift-split');
      };
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      window.addEventListener('blur', onBlur);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', onBlur);
      };
    }, [
      mode,
      exportOpen,
      posterOpen,
      aboutOpen,
      shortcutsOpen,
      customShortcuts,
      selection,
      multiSelection,
      multiAnalysis,
      lastActiveTierIndex,
      hiddenTierIndices,
      playRange,
      viewDomain,
      loop,
      rate,
      audioOffset,
      audioDuration,
      scaleMode,
      tierScaleOverrides,
      wrapMode,
      ipaDockOpen,
      ctxMenu,
      tg,
      layout,
      undo,
      redo,
      cycleIpaMode,
      onTogglePlay,
      onStopPlayback,
      onStartPlayback,
      setMode,
      setLoop,
      setRate,
      setScaleMode,
      setWrapMode,
      setViewDomain,
      setSelection,
      clearMultiSelection,
      clearMultiSelectionText,
      mergeMultiSelection,
      alignMultiSelectionBounds,
      setPlayRange,
      setPlaybackTime,
      setIpaDockOpen,
      toggleLegend,
      setSidebarOpen,
      setSidebarTab,
      setShortcutsOpen,
      openFindBar,
      stepSelection,
      findBestVisibleItemInTier,
      syncAudioForSelection,
      scrollSelectionIntoStageView,
      openInline,
      announceLive,
      panStageBy,
      markRangeBoundaryFromKeyboard,
      commitTgMutation,
      splitInterval,
      mergeIntervalWith,
      absorbRightTextAndShift,
      shiftTextRightFrom,
      deleteBoundaryAt,
      deleteBoundaryAcrossAllTiers,
      addPointAt,
      removeTierWithUndoToast,
      moveTierBoundary,
      moveSharedTimestamp,
      notifyReviewInteriorBoundaryMoved,
      smartSplitBar,
      commitSmartSplitBarState,
      createIntervalFromPlayRange,
      resolveRemapAnchor,
      remapBlockToPlayRange,
      replayCurrent,
      snapTargetToZeroCrossing,
      copyText,
      applyPastedTextToSelection,
      showToast,
      clearHoverGuide,
      exitSpacePan,
      styleBrush,
      clearStyleBrush,
      onCloseVad,
      vadBanner,
      vadOverlay
    ]);

    const svgPointFromEvent = useCallback((e: { clientX: number; clientY: number }) => {
      const svg = svgRef.current;
      const curLayout = layoutRef.current;
      if (!svg || curLayout.width <= 0 || curLayout.height <= 0) return { x: 0, y: 0 };
      const rect = svg.getBoundingClientRect();
      const viewH = svgHeightRef.current || curLayout.height;
      return {
        x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * curLayout.width,
        y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * viewH
      };
    }, []);

    const renderHoverAt = useCallback(
      (
        clientX: number,
        clientY: number,
        shiftKey: boolean,
        altKey: boolean,
        targetOverride?: Element | null
      ) => {
        clearHoverGuide();
        if (draggingRef.current || inlineTargetRef.current) return;
        const svg = svgRef.current;
        const hg = svg?.querySelector('#hover-guide-layer');
        if (!svg || !hg) return;

        const rawTarget = targetOverride ?? document.elementFromPoint(clientX, clientY);
        const target = rawTarget?.closest('[data-role]') as SVGElement | null;
        if (!target || !svg.contains(target)) return;

        const curLayout = layoutRef.current;
        const st = useEditorStore.getState();
        const role = target.getAttribute('data-role');
        const bandIdx = parseInt(target.getAttribute('data-band') || '0', 10);
        const band = curLayout.bands[bandIdx];
        if (!band) return;
        const pt = svgPointFromEvent({ clientX, clientY });

        const drawHoverNecks = (times: number[]) => {
          const anchorTopY = band.anchorH > 0 ? band.anchorY : band.linearY;
          if (times.length === 2 && Number.isFinite(times[0]) && Number.isFinite(times[1])) {
            renderTimeSpanFocus(hg, band, times[0], times[1], {
              fill: '#1D4ED8',
              fillOpacity: 0.065,
              yFrom: anchorTopY,
              yTo: band.tiersBottomY
            });
          }
          const drawn: number[] = [];
          for (const t of times) {
            if (!Number.isFinite(t) || t < band.startT || t > band.endT) continue;
            if (drawn.some((prev) => Math.abs(prev - t) <= 1e-12)) continue;
            drawn.push(t);
            const lx = band.linearXForTime(t);
            if (band.specH > 0) {
              svgEl(
                'line',
                {
                  x1: lx,
                  y1: band.specY,
                  x2: lx,
                  y2: band.anchorY,
                  stroke: '#1D4ED8',
                  'stroke-width': 1,
                  'stroke-dasharray': '3 2.5',
                  opacity: 0.48
                },
                hg
              );
            }
            const firstNeckBotY =
              band.transitionNecks.length > 0
                ? band.transitionNecks[band.transitionNecks.length - 1].botY
                : band.neckBotY;
            if (firstNeckBotY > anchorTopY) {
              renderTimePolyline(hg, band, t, anchorTopY, firstNeckBotY, {
                stroke: '#1D4ED8',
                strokeWidth: 1.35,
                opacity: 0.72,
                hideTicks: curLayout.hideTicks
              });
            }
          }
        };

        const drawAmberPreSnap = (
          snap: SnapResult,
          tl: NonNullable<BandLayout['tiersLayout'][number]>,
          isPointWire: boolean,
          isShiftSplit: boolean
        ) => {
          const anchorTopY = band.anchorH > 0 ? band.anchorY : band.linearY;
          const snapCoordX = getSnapCoordX(snap, tl.scaleMode);
          renderTimePolyline(hg, band, snap.t, anchorTopY, band.tiersBottomY, {
            stroke: '#B45309',
            strokeWidth: 1.5,
            neckStrokeWidth: 1.35,
            neckOpacity: 0.72,
            opacity: 0.92,
            hideTicks: curLayout.hideTicks
          });
          // Tier-local anchor glyph
          if (isPointWire && tl.wireY !== undefined) {
            svgEl(
              'polygon',
              {
                points: `${snapCoordX},${tl.wireY - 4.5} ${snapCoordX + 4.5},${tl.wireY} ${snapCoordX},${tl.wireY + 4.5} ${snapCoordX - 4.5},${tl.wireY}`,
                fill: '#FEF3C7',
                stroke: '#B45309',
                'stroke-width': 1.5
              },
              hg
            );
          } else {
            svgEl(
              'line',
              { x1: snapCoordX - 4, y1: tl.y, x2: snapCoordX + 4, y2: tl.y, stroke: '#B45309', 'stroke-width': 1.5 },
              hg
            );
            svgEl(
              'line',
              {
                x1: snapCoordX - 4,
                y1: tl.y + tl.h,
                x2: snapCoordX + 4,
                y2: tl.y + tl.h,
                stroke: '#B45309',
                'stroke-width': 1.5
              },
              hg
            );
            svgEl(
              'circle',
              {
                cx: snapCoordX,
                cy: tl.midY,
                r: 3.5,
                fill: '#B45309',
                stroke: '#FFFFFF',
                'stroke-width': 1
              },
              hg
            );
          }
          // Compact amber pill above tier
          const pillTxt = `${formatPraatDouble(snap.t)} s · ${isShiftSplit ? 'Shift 切分 · ' : ''}${snap.label}`;
          const pw = Math.ceil(measurePx(pillTxt, `9.5px ${MONO_FONT_STACK}`)) + 12;
          const px = Math.max(4, Math.min(curLayout.width - pw - 4, snapCoordX - pw / 2));
          const py = Math.max(2, tl.y - 19);
          svgEl(
            'rect',
            {
              x: px,
              y: py,
              width: pw,
              height: 16,
              fill: '#B45309',
              'fill-opacity': '0.94'
            },
            hg
          );
          svgEl(
            'text',
            {
              x: px + pw / 2,
              y: py + 11.2,
              'text-anchor': 'middle',
              'font-family': MONO_FONT_STACK,
              'font-size': '9.5',
              fill: '#FFFFFF'
            },
            hg
          ).textContent = pillTxt;
        };

        const drawMutedHairline = (
          clampedX: number,
          rawT: number,
          tl: NonNullable<BandLayout['tiersLayout'][number]>,
          isPointWire: boolean,
          isShiftSplit: boolean
        ) => {
          svgEl(
            'line',
            {
              x1: clampedX,
              y1: tl.y,
              x2: clampedX,
              y2: tl.y + tl.h,
              stroke: '#1D4ED8',
              'stroke-width': isShiftSplit ? 1.3 : 1,
              opacity: isShiftSplit ? 0.72 : 0.55,
              'stroke-dasharray': '3 2'
            },
            hg
          );
          if (isPointWire && tl.wireY !== undefined) {
            svgEl(
              'polygon',
              {
                points: `${clampedX},${tl.wireY - 4} ${clampedX + 4},${tl.wireY} ${clampedX},${tl.wireY + 4} ${clampedX - 4},${tl.wireY}`,
                fill: '#EEF3FF',
                stroke: '#1D4ED8',
                'stroke-width': 1.2,
                opacity: 0.85
              },
              hg
            );
          }
          const tagTxt = `${rawT.toFixed(3)} s${isShiftSplit ? ' · Shift 切分' : ''}`;
          const tw = Math.ceil(measurePx(tagTxt, `9.5px ${MONO_FONT_STACK}`)) + 10;
          const tx = Math.max(4, Math.min(curLayout.width - tw - 4, clampedX - tw / 2));
          const ty = Math.max(2, tl.y - 18);
          svgEl(
            'rect',
            {
              x: tx,
              y: ty,
              width: tw,
              height: 15,
              fill: '#FFFFFF',
              'fill-opacity': '0.9',
              stroke: '#C8C4BA',
              'stroke-width': '0.65'
            },
            hg
          );
          svgEl(
            'text',
            {
              x: tx + tw / 2,
              y: ty + 10.5,
              'text-anchor': 'middle',
              'font-family': MONO_FONT_STACK,
              'font-size': '9.5',
              fill: '#57554F'
            },
            hg
          ).textContent = tagTxt;
        };

        if (role === 'spec-area') {
          const clampedX = Math.max(band.originX, Math.min(band.originX + band.bandContentW, pt.x));
          const nearBnd =
            st.mode === 'edit'
              ? findNearbySelectedSpecBoundary(
                  st.tg,
                  st.selection,
                  st.multiSelection,
                  band,
                  clampedX,
                  st.hiddenTierIndices
                )
              : null;
          target.style.cursor = nearBnd ? 'ew-resize' : '';
          const aimX = nearBnd ? nearBnd.x : clampedX;
          const t = nearBnd ? nearBnd.time : timeFromLinearX(band, clampedX);
          const gapY = Math.max(band.specY + 14, Math.min(band.specY + band.specH - 14, pt.y));
          const strokeC = nearBnd ? '#2563EB' : '#141413';
          const op = nearBnd ? 0.85 : 0.48;

          // Hollow-gap crosshair inside spectrogram + full multi-neck polyline below
          renderTimePolyline(hg, band, t, band.waveY, band.tiersBottomY, {
            stroke: strokeC,
            strokeWidth: nearBnd ? 1.35 : 0.9,
            neckStrokeWidth: nearBnd ? 1.2 : 0.85,
            tierStrokeWidth: nearBnd ? 1.2 : 0.85,
            opacity: op,
            neckOpacity: nearBnd ? 0.85 : op * 0.85,
            tierOpacity: nearBnd ? 0.85 : op * 0.85,
            neckDashArray: nearBnd ? undefined : '2 2',
            tierDashArray: nearBnd ? undefined : '2 2',
            hideTicks: curLayout.hideTicks,
            gapWindow: {
              y0: Math.max(band.specY, gapY - 14),
              y1: Math.min(band.specY + band.specH, gapY + 14)
            }
          });
          svgEl('line', { x1: aimX - 7, y1: gapY, x2: aimX - 3, y2: gapY, stroke: strokeC, 'stroke-width': 1, opacity: op }, hg);
          svgEl('line', { x1: aimX + 3, y1: gapY, x2: aimX + 7, y2: gapY, stroke: strokeC, 'stroke-width': 1, opacity: op }, hg);

          // Live t (s) · f (Hz) readout badge inside top of spectrogram
          const freqHz = Math.round(
            Math.max(0, Math.min(st.maxFreq, (1 - (pt.y - band.specY) / Math.max(1, band.specH)) * st.maxFreq))
          );
          const readoutTxt = nearBnd
            ? st.multiSelection.length >= 2
              ? `${formatPraatDouble(t)} s · 拖拽所选复选边界`
              : `${formatPraatDouble(t)} s · 拖拽所选「${nearBnd.tierName}」边界`
            : `${t.toFixed(3)} s · ${freqHz} Hz`;
          const rw = Math.ceil(measurePx(readoutTxt, `9.5px ${MONO_FONT_STACK}`)) + 10;
          const rightBound = band.originX + band.bandContentW - 4;
          const rx = aimX + 8 + rw <= rightBound ? aimX + 8 : Math.max(band.originX + 4, aimX - rw - 8);
          const ry = band.specY + 4;
          svgEl('rect', {
            x: rx,
            y: ry,
            width: rw,
            height: 15,
            fill: nearBnd ? '#2563EB' : '#FFFFFF',
            'fill-opacity': nearBnd ? '0.94' : '0.88',
            stroke: nearBnd ? '#1D4ED8' : '#C8C4BA',
            'stroke-width': '0.7'
          }, hg);
          svgEl('text', {
            x: rx + rw / 2,
            y: ry + 10.5,
            'text-anchor': 'middle',
            'font-family': MONO_FONT_STACK,
            'font-size': '9.5',
            fill: nearBnd ? '#FFFFFF' : '#141413'
          }, hg).textContent = readoutTxt;
        } else if (role === 'linear-bar') {
          const clampedX = Math.max(band.originX, Math.min(band.originX + band.bandContentW, pt.x));
          const t = timeFromLinearX(band, clampedX);
          renderTimePolyline(hg, band, t, band.linearY, band.tiersBottomY, {
            stroke: '#141413',
            strokeWidth: 0.9,
            opacity: 0.35,
            dashArray: '2 2',
            hideTicks: curLayout.hideTicks
          });

          const readoutTxt = `${t.toFixed(3)} s`;
          const rw = Math.ceil(measurePx(readoutTxt, `9.5px ${MONO_FONT_STACK}`)) + 8;
          const rightBound = band.originX + band.bandContentW - 4;
          const rx = clampedX + 6 + rw <= rightBound ? clampedX + 6 : Math.max(band.originX + 4, clampedX - rw - 6);
          const ry = Math.max(2, band.linearY + 2);
          svgEl('rect', {
            x: rx,
            y: ry,
            width: rw,
            height: 14,
            fill: '#FFFFFF',
            'fill-opacity': '0.88',
            stroke: '#C8C4BA',
            'stroke-width': '0.65'
          }, hg);
          svgEl('text', {
            x: rx + rw / 2,
            y: ry + 10,
            'text-anchor': 'middle',
            'font-family': MONO_FONT_STACK,
            'font-size': '9.5',
            fill: '#141413'
          }, hg).textContent = readoutTxt;
        } else if (role === 'texttier-wire' && st.mode === 'edit') {
          const ti = parseInt(target.getAttribute('data-tier') || '0', 10);
          const tl = band.tiersLayout[ti];
          const tier = st.tg.tiers[ti];
          if (!tl || tl.wireY === undefined || !tier) return;
          const tierScale = getTierScaleInBand(band, ti);
          const clampedX = Math.max(band.originX, Math.min(band.originX + band.bandContentW, pt.x));
          const minAllowed = Math.max(tier.xmin, band.startT);
          const maxAllowed = Math.min(tier.xmax, band.endT);
          const snap = resolveSnap({
            tg: st.tg,
            band,
            pointerX: clampedX,
            coordSpace: tierScale,
            isAcousticTrack: false,
            minAllowed,
            maxAllowed,
            allowEndpoints: true,
            activeTierIndex: ti,
            playRange: st.playRange,
            currentTime: currentTimeRef.current,
            showPlayhead: showPlayheadRef.current,
            bypassAlt: altKey,
            hiddenTierIndices: st.hiddenTierIndices
          });
          if (snap) {
            hoverSnapRef.current = {
              bandIdx,
              ti,
              time: snap.t,
              x: getSnapCoordX(snap, tierScale),
              linX: snap.linX,
              label: snap.label
            };
            drawAmberPreSnap(snap, tl, true, false);
          } else {
            hoverSnapRef.current = null;
            const rawT = Math.max(minAllowed, Math.min(maxAllowed, timeFromTierX(band, ti, clampedX)));
            drawMutedHairline(clampedX, rawT, tl, true, false);
          }
        } else if (
          role === 'interval' &&
          st.mode === 'edit' &&
          (shiftKey || target.getAttribute('data-empty') === '1')
        ) {
          const ti = parseInt(target.getAttribute('data-tier') || '0', 10);
          const ii = parseInt(target.getAttribute('data-idx') || '0', 10);
          const tl = band.tiersLayout[ti];
          const iv = st.tg.tiers[ti]?.intervals[ii];
          if (!tl || !iv || iv.xmax <= iv.xmin) return;
          const tierScale = getTierScaleInBand(band, ti);
          const isShiftSplit = shiftKey;
          const snap = resolveSnap({
            tg: st.tg,
            band,
            pointerX: pt.x,
            coordSpace: tierScale,
            isAcousticTrack: false,
            minAllowed: iv.xmin,
            maxAllowed: iv.xmax,
            allowEndpoints: !isShiftSplit,
            activeTierIndex: ti,
            slotEdges: !isShiftSplit ? [iv.xmin, iv.xmax] : undefined,
            playRange: st.playRange,
            currentTime: currentTimeRef.current,
            showPlayhead: showPlayheadRef.current,
            bypassAlt: altKey,
            hiddenTierIndices: st.hiddenTierIndices
          });
          if (snap) {
            hoverSnapRef.current = {
              bandIdx,
              ti,
              time: snap.t,
              x: getSnapCoordX(snap, tierScale),
              linX: snap.linX,
              label: snap.label
            };
            drawAmberPreSnap(snap, tl, false, isShiftSplit);
          } else {
            hoverSnapRef.current = null;
            const xMin = xForTierTime(band, ti, Math.max(band.startT, iv.xmin));
            const xMax = xForTierTime(band, ti, Math.min(band.endT, iv.xmax));
            const clampedX = Math.max(Math.min(xMin, xMax), Math.min(Math.max(xMin, xMax), pt.x));
            const rawT = Math.max(iv.xmin, Math.min(iv.xmax, timeFromTierX(band, ti, clampedX)));
            drawMutedHairline(clampedX, rawT, tl, false, isShiftSplit);
          }
        } else if (role === 'interval') {
          const ti = parseInt(target.getAttribute('data-tier') || '0', 10);
          const ii = parseInt(target.getAttribute('data-idx') || '0', 10);
          const iv = st.tg.tiers[ti]?.intervals[ii];
          if (iv) drawHoverNecks([iv.xmin, iv.xmax]);
        } else if (role === 'boundary') {
          const t = parseFloat(target.getAttribute('data-time') || 'NaN');
          drawHoverNecks([t]);
        } else if (role === 'point') {
          const ti = parseInt(target.getAttribute('data-tier') || '0', 10);
          const pi = parseInt(target.getAttribute('data-idx') || '0', 10);
          const ptItem = st.tg.tiers[ti]?.points[pi];
          if (ptItem) drawHoverNecks([ptItem.number]);
        }
      },
      [clearHoverGuide, svgPointFromEvent]
    );

    refreshHoverGuideRef.current = () => {
      const lp = lastPointerRef.current;
      if (!lp) return;
      renderHoverAt(lp.clientX, lp.clientY, shiftKeyDownRef.current, altKeyDownRef.current);
    };

    const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
      lastPointerRef.current = { clientX: e.clientX, clientY: e.clientY };
      shiftKeyDownRef.current = e.shiftKey;
      altKeyDownRef.current = e.altKey;
      if (spacePanRef.current.held || draggingRef.current) {
        clearHoverGuide();
        if (hoveredReviewIntervalIdxRef.current !== null) setHoveredReviewIntervalIdx(null);
        return;
      }

      pendingHoverEventRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        target: e.target as Element | null
      };

      if (hoverRafRef.current !== null) return;
      hoverRafRef.current = requestAnimationFrame(() => {
        hoverRafRef.current = null;
        const ev = pendingHoverEventRef.current;
        pendingHoverEventRef.current = null;
        if (!ev || !lastPointerRef.current) return;
        if (spacePanRef.current.held || draggingRef.current || inlineTargetRef.current) {
          clearHoverGuide();
          if (hoveredReviewIntervalIdxRef.current !== null) setHoveredReviewIntervalIdx(null);
          return;
        }
        const st = useEditorStore.getState();
        svgRef.current?.classList.toggle('shift-split', st.mode === 'edit' && ev.shiftKey);
        renderHoverAt(
          ev.clientX,
          ev.clientY,
          ev.shiftKey,
          ev.altKey,
          ev.target?.isConnected ? ev.target : null
        );

        // On-demand candidate peak reveal: track hovered interval inside active acoustic review span
        const bar = smartSplitBarRef.current;
        if (
          !bar ||
          !bar.usedAcoustic ||
          st.mode !== 'edit' ||
          draggingRef.current ||
          st.activeTabId !== bar.tabId ||
          st.corpusActiveEntryId !== bar.corpusEntryId
        ) {
          if (hoveredReviewIntervalIdxRef.current !== null) setHoveredReviewIntervalIdx(null);
        } else {
          let nextHoverIdx: number | null = null;
          const pt = svgPointFromEvent({ clientX: ev.clientX, clientY: ev.clientY });
          const curLayout = layoutRef.current;
          const tier = st.tg.tiers[bar.tierIndex];
          if (tier && tier.kind === 'intervalTier' && tier.name === bar.tierName) {
            for (const band of curLayout.bands) {
              const tl = band.tiersLayout[bar.tierIndex];
              if (!tl) continue;
              if (pt.y >= tl.y - 11 && pt.y <= tl.y + tl.h) {
                const t = timeFromTierX(band, bar.tierIndex, pt.x);
                const endIdx = Math.min(
                  tier.intervals.length - 1,
                  bar.startItemIndex + bar.currentCount - 1
                );
                for (let i = bar.startItemIndex; i <= endIdx; i += 1) {
                  const iv = tier.intervals[i];
                  if (iv && t >= iv.xmin && t <= iv.xmax) {
                    nextHoverIdx = i;
                    break;
                  }
                }
                break;
              }
            }
          }
          if (nextHoverIdx !== hoveredReviewIntervalIdxRef.current) {
            setHoveredReviewIntervalIdx(nextHoverIdx);
          }
        }
      });
    };

    const beginDragAcousticSnapPeaks = (
      band: BandLayout,
      centerTime: number
    ): { getPeaks: () => AcousticSnapPeak[] | null; cancel: () => void } => {
      if (!audioBuffer || !smartAcousticSnap) {
        return { getPeaks: () => null, cancel: () => {} };
      }
      const halfSpan = 2.5;
      const winMin = Math.max(
        audioOffset,
        Math.min(band.startT, centerTime - halfSpan),
        centerTime - 4.0
      );
      const winMax = Math.min(
        audioOffset + audioBuffer.duration,
        Math.max(band.endT, centerTime + halfSpan),
        centerTime + 4.0
      );
      if (winMax <= winMin + 0.01) {
        return { getPeaks: () => null, cancel: () => {} };
      }
      let cancelled = false;
      let peaks: AcousticSnapPeak[] | null = getCachedAcousticSnapPeaks(
        audioBuffer,
        audioOffset,
        winMin,
        winMax
      );
      if (!peaks) {
        void prefetchAcousticSnapPeaks(audioBuffer, audioOffset, winMin, winMax).then((res) => {
          if (!cancelled && res.length > 0) {
            peaks = res;
          }
        });
      }
      return {
        getPeaks: () => peaks,
        cancel: () => {
          cancelled = true;
        }
      };
    };

    const startBoundaryDrag = (opts: {
      band: BandLayout;
      bandIdx: number;
      ti: number;
      origTime: number;
      shared: boolean;
      fromSpec: boolean;
      startClientX: number;
      startClientY: number;
    }) => {
      const { band, bandIdx, ti, origTime, shared, fromSpec, startClientX, startClientY } = opts;
      const tl = band.tiersLayout[ti];
      if (!tl) return;
      activeDragCancelRef.current?.();
      const initY0 = shared ? band.tiersTopY : tl.y;
      const initY1 = shared ? band.tiersBottomY : tl.y + tl.h;
      const { minAllowed, maxAllowed } = getBoundaryDragBounds(
        tg,
        ti,
        origTime,
        shared,
        hiddenTierIndices
      );
      const singleTierBounds = shared
        ? getBoundaryDragBounds(tg, ti, origTime, false, hiddenTierIndices)
        : { minAllowed, maxAllowed };
      let subBoundaryHintShown = false;

      setSelection({ kind: 'boundary', tierIndex: ti, time: origTime, bandIndex: bandIdx });
      clearHoverGuide();
      draggingRef.current = true;
      const prevBodyCursor = document.body.style.cursor;
      document.body.style.cursor = 'ew-resize';

      let latestTime = origTime;
      let latestBand = band;
      let latestBandIdx = bandIdx;
      let stickyTime: number | null = null;
      let lastClientX = startClientX;
      let lastClientY = startClientY;
      let dragActive = true;
      let moveSeq = 0;
      const acousticSnapSession = beginDragAcousticSnapPeaks(band, origTime);
      const zcGate = createZeroCrossingDragGate((cx, cy) => {
        void updateBoundaryAt(cx, cy);
      });

      const updateBoundaryAt = async (clientX: number, clientY: number) => {
        const curLayout = layoutRef.current;
        const curPt = svgPointFromEvent({ clientX, clientY });
        const { inputBand, isOriginBand } = resolveSingleEdgeInputBand(
          curLayout,
          curPt.y,
          band,
          minAllowed,
          maxAllowed,
          fromSpec
        );
        const rawT = isOriginBand
          ? continuousTimeFromBandX(inputBand, ti, curPt.x, fromSpec)
          : fromSpec
            ? timeFromLinearX(inputBand, curPt.x)
            : timeFromTierX(inputBand, ti, curPt.x);

        if (shared && !subBoundaryHintShown) {
          const hitRightSub =
            rawT > maxAllowed + 0.004 && maxAllowed < singleTierBounds.maxAllowed - 1e-6;
          const hitLeftSub =
            rawT < minAllowed - 0.004 && minAllowed > singleTierBounds.minAllowed + 1e-6;
          if (hitRightSub || hitLeftSub) {
            subBoundaryHintShown = true;
            const now = Date.now();
            if (now - lastSubBoundaryHintAtRef.current > 10000) {
              lastSubBoundaryHintAtRef.current = now;
              showToast(
                `受下层子边界阻挡，按住 ${IS_MAC ? '⌘' : 'Ctrl'} 拖拽可弹性缩放整块`
              );
            }
          }
        }
        let t = Math.max(minAllowed, Math.min(maxAllowed, rawT));
        const activeBand = resolveBandForTime(curLayout, t, inputBand);
        const activeTl = activeBand.tiersLayout[ti];
        if (!activeTl) return;
        const y0 = shared ? activeBand.tiersTopY : activeTl.y;
        const y1 = shared ? activeBand.tiersBottomY : activeTl.y + activeTl.h;
        const tierScale = fromSpec ? 'linear' : getTierScaleInBand(activeBand, ti);

        let snapX: number | null = null;
        let snapTime: number | null = null;
        let snapMode = false;
        let snapLabel: string | null = null;
        let exactSnapped = false;
        let seq = 0;

        if (zKeyDownRef.current && analysis) {
          stickyTime = null;
          if (zcGate.isInFlight()) {
            zcGate.queueLatest(clientX, clientY);
            return;
          }
          seq = ++moveSeq;
          const zt = await zcGate.run(analysis.sessionId, t, 0.008);
          if (!dragActive || seq !== moveSeq || zt === null || !Number.isFinite(zt)) return;
          t = Math.max(minAllowed, Math.min(maxAllowed, zt));
          snapMode = true;
          snapTime = t;
          snapLabel = '已吸附过零';
        } else {
          zcGate.clearPending();
          seq = ++moveSeq;
          const snapPtrX =
            activeBand.bandIndex === inputBand.bandIndex
              ? curPt.x
              : fromSpec
                ? activeBand.linearXForTime(t)
                : xForTierTime(activeBand, ti, t);
          const hit = resolveSnap({
            tg,
            band: activeBand,
            pointerX: snapPtrX,
            fromSpec,
            coordSpace: tierScale,
            isAcousticTrack: fromSpec,
            minAllowed,
            maxAllowed,
            allowEndpoints: false,
            activeTierIndex: ti,
            excludeOwnBoundaryTime: origTime,
            playRange,
            currentTime: currentTimeRef.current,
            showPlayhead: showPlayheadRef.current,
            bypassAlt: altKeyDownRef.current,
            stickyTime,
            hiddenTierIndices,
            acousticPeaks: acousticSnapSession.getPeaks()
          });
          if (hit) {
            t = hit.t;
            snapX = getSnapCoordX(hit, tierScale);
            snapTime = hit.t;
            snapMode = true;
            snapLabel = hit.label;
            exactSnapped = true;
            stickyTime = hit.t;
          } else {
            stickyTime = null;
          }
        }

        if (!dragActive || seq !== moveSeq) return;
        latestTime = exactSnapped
          ? t
          : Math.max(minAllowed, Math.min(maxAllowed, Number(t.toFixed(6))));
        latestBand = activeBand;
        latestBandIdx = activeBand.bandIndex;
        const x = snapX !== null ? snapX : xForTierTime(activeBand, ti, latestTime);
        const linX = activeBand.linearXForTime(latestTime);
        const origInActiveBand =
          origTime >= activeBand.startT - 1e-9 && origTime <= activeBand.endT + 1e-9;
        const origX = origInActiveBand ? xForTierTime(activeBand, ti, origTime) : undefined;
        const origLinearX = origInActiveBand ? activeBand.linearXForTime(origTime) : undefined;
        const loupeVisible = Boolean(audioBuffer && showMicroLoupe);

        setDragPreview({
          bandIndex: activeBand.bandIndex,
          x,
          linearX: linX,
          origTime,
          origX,
          origLinearX,
          y0,
          y1,
          cursorY: fromSpec ? curPt.y : undefined,
          snapX,
          snapTime,
          snapMode,
          snapLabel,
          showCompactTag: !loupeVisible,
          time: latestTime,
          coordSpace: tierScale
        });
        if (loupeVisible) {
          setLoupeAnchor({
            centerT: latestTime,
            anchorX: fromSpec ? linX : x,
            anchorTopY: fromSpec ? activeBand.waveY : y0,
            anchorBottomY: fromSpec ? activeBand.neckTopY : y1,
            snapLabel
          });
        }
      };

      if (audioBuffer && showMicroLoupe) {
        const initX = fromSpec ? band.linearXForTime(origTime) : xForTierTime(band, ti, origTime);
        setLoupeAnchor({
          centerT: origTime,
          anchorX: initX,
          anchorTopY: fromSpec ? band.waveY : initY0,
          anchorBottomY: fromSpec ? band.neckTopY : initY1,
          snapLabel: zKeyDownRef.current && analysis ? '已吸附过零' : null
        });
      }

      const moveRaf = createRafDragCoalescer((cx, cy) => {
        if (dragActive) void updateBoundaryAt(cx, cy);
      });
      const onMove = (ev: PointerEvent) => {
        if ((ev.buttons & 1) === 0) {
          cleanup(false);
          return;
        }
        lastClientX = ev.clientX;
        lastClientY = ev.clientY;
        altKeyDownRef.current = ev.altKey;
        moveRaf.schedule(ev.clientX, ev.clientY);
      };
      const onModKey = (ev: KeyboardEvent) => {
        if (ev.type === 'keydown' && ev.key === 'Escape') {
          ev.preventDefault();
          cleanup(false);
          return;
        }
        const curOverrides = useEditorStore.getState().customShortcuts;
        if (
          ev.type === 'keydown'
            ? matchesZeroCrossingHoldDown(ev, true, curOverrides)
            : matchesZeroCrossingHoldUp(ev, curOverrides)
        ) {
          zKeyDownRef.current = ev.type === 'keydown';
          void updateBoundaryAt(lastClientX, lastClientY);
        } else if (ev.key === 'Alt') {
          ev.preventDefault();
          altKeyDownRef.current = ev.type === 'keydown';
          void updateBoundaryAt(lastClientX, lastClientY);
        }
      };
      const cancelSelf = () => cleanup(false);
      activeDragCancelRef.current = cancelSelf;
      const cleanup = (commit: boolean) => {
        if (!dragActive) return;
        dragActive = false;
        moveRaf.cancel();
        if (activeDragCancelRef.current === cancelSelf) {
          activeDragCancelRef.current = null;
        }
        zcGate.cancel();
        acousticSnapSession.cancel();
        draggingRef.current = false;
        document.body.style.cursor = prevBodyCursor;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onModKey);
        window.removeEventListener('keyup', onModKey);
        window.removeEventListener('blur', onCancel);
        setDragPreview(null);
        setLoupeAnchor(null);
        if (commit && Math.abs(latestTime - origTime) > 1e-9) {
          captureDragAnchor(latestBand, latestBandIdx, latestTime, ti);
          if (
            !moveTierBoundary(ti, origTime, latestTime, shared, {
              coalesce: false,
              nextSelection: {
                kind: 'boundary',
                tierIndex: ti,
                time: latestTime,
                bandIndex: latestBandIdx
              }
            })
          ) {
            pendingDragAnchorRef.current = null;
          } else {
            notifyReviewInteriorBoundaryMoved(ti, origTime, latestTime);
          }
        } else if (commit) {
          maybeAutoOpenInspector();
        }
      };
      const onUp = () => cleanup(true);
      const onCancel = () => cleanup(false);

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onModKey);
      window.addEventListener('keyup', onModKey);
      window.addEventListener('blur', onCancel);
    };

    const startBlockResizeDrag = (opts: {
      band: BandLayout;
      bandIdx: number;
      block: AlignedBlock;
      side: 'left' | 'right';
      fromSpec: boolean;
      startClientX: number;
      startClientY: number;
    }) => {
      const { band, bandIdx, block, side, fromSpec, startClientX, startClientY } = opts;
      const anchorTi = block.anchorTierIndex;
      const anchorIi = block.anchorItemIndex;
      const anchorIv = tg.tiers[anchorTi]?.intervals[anchorIi];
      const anchorTl = band.tiersLayout[anchorTi];
      if (!anchorIv || !anchorTl) return;
      activeDragCancelRef.current?.();

      const safe = computeBlockSafeBounds(tg, block);
      const dragMin = side === 'left' ? safe.minXmin : block.xmin + safe.minDuration;
      const dragMax = side === 'left' ? block.xmax - safe.minDuration : safe.maxXmax;
      const origEdgeT = side === 'left' ? block.xmin : block.xmax;
      const fixedSide: 'left' | 'right' = side === 'left' ? 'right' : 'left';

      setSelection({ kind: 'interval', tierIndex: anchorTi, itemIndex: anchorIi, bandIndex: bandIdx });
      clearHoverGuide();
      draggingRef.current = true;
      const prevBodyCursor = document.body.style.cursor;
      document.body.style.cursor = 'ew-resize';

      let latestEdgeT = origEdgeT;
      let latestBand = band;
      let latestBandIdx = bandIdx;
      let stickyTime: number | null = null;
      let lastClientX = startClientX;
      let lastClientY = startClientY;
      let dragActive = true;
      let moveSeq = 0;
      const resizeAcousticSnap = beginDragAcousticSnapPeaks(band, origEdgeT);
      const zcGate = createZeroCrossingDragGate((cx, cy) => {
        void updateResizeAt(cx, cy);
      });

      const updateResizeAt = async (clientX: number, clientY: number) => {
        const curLayout = layoutRef.current;
        const curPt = svgPointFromEvent({ clientX, clientY });
        const { inputBand, isOriginBand } = resolveSingleEdgeInputBand(
          curLayout,
          curPt.y,
          band,
          dragMin,
          dragMax,
          fromSpec
        );
        const rawT = isOriginBand
          ? continuousTimeFromBandX(inputBand, anchorTi, curPt.x, fromSpec)
          : fromSpec
            ? timeFromLinearX(inputBand, curPt.x)
            : timeFromTierX(inputBand, anchorTi, curPt.x);

        let blockedSide: 'left' | 'right' | null = null;
        let blockerTierIndex: number | null = null;
        let blockedLabel: string | null = null;

        if (side === 'left') {
          if (rawT < safe.minXmin - 1e-6) {
            blockedSide = 'left';
            blockerTierIndex = safe.leftBlockerTierIndex;
            blockedLabel = safe.leftBlockerTierName
              ? `受「${safe.leftBlockerTierName}」阻挡`
              : '已达左边界';
          } else if (rawT > dragMax + 1e-6) {
            blockedSide = 'left';
            blockedLabel = '已达最小时长';
          }
        } else {
          if (rawT > safe.maxXmax + 1e-6) {
            blockedSide = 'right';
            blockerTierIndex = safe.rightBlockerTierIndex;
            blockedLabel = safe.rightBlockerTierName
              ? `受「${safe.rightBlockerTierName}」阻挡`
              : '已达右边界';
          } else if (rawT < dragMin - 1e-6) {
            blockedSide = 'right';
            blockedLabel = '已达最小时长';
          }
        }

        let t = Math.max(dragMin, Math.min(dragMax, rawT));
        const activeBand = resolveBandForTime(curLayout, t, inputBand);
        const activeTl = activeBand.tiersLayout[anchorTi];
        if (!activeTl) return;
        const tierScale = fromSpec ? 'linear' : getTierScaleInBand(activeBand, anchorTi);
        const tierDisplayScale = getTierScaleInBand(activeBand, anchorTi);

        let edgeSnapVisual: EdgeSnapVisual | null = null;
        let exactSnapped = false;
        let seq = 0;

        if (zKeyDownRef.current && analysis) {
          stickyTime = null;
          if (zcGate.isInFlight()) {
            zcGate.queueLatest(clientX, clientY);
            return;
          }
          seq = ++moveSeq;
          const zt = await zcGate.run(analysis.sessionId, t, 0.008);
          if (!dragActive || seq !== moveSeq || zt === null || !Number.isFinite(zt)) return;
          t = Math.max(dragMin, Math.min(dragMax, zt));
          exactSnapped = true;
          edgeSnapVisual = {
            x: xForTierTime(activeBand, anchorTi, t),
            linX: activeBand.linearXForTime(t),
            t,
            label: '已吸附过零'
          };
        } else if (!blockedSide) {
          zcGate.clearPending();
          seq = ++moveSeq;
          const snapPtrX =
            activeBand.bandIndex === inputBand.bandIndex
              ? curPt.x
              : fromSpec
                ? activeBand.linearXForTime(t)
                : xForTierTime(activeBand, anchorTi, t);
          const hit = resolveSnap({
            tg,
            band: activeBand,
            pointerX: snapPtrX,
            fromSpec,
            coordSpace: tierScale,
            isAcousticTrack: fromSpec,
            minAllowed: dragMin,
            maxAllowed: dragMax,
            allowEndpoints: true,
            activeTierIndex: anchorTi,
            excludeOwnBoundaryTime: origEdgeT,
            playRange,
            currentTime: currentTimeRef.current,
            showPlayhead: showPlayheadRef.current,
            bypassAlt: altKeyDownRef.current,
            stickyTime,
            hiddenTierIndices,
            acousticPeaks: resizeAcousticSnap.getPeaks()
          });
          if (hit) {
            t = hit.t;
            stickyTime = hit.t;
            exactSnapped = true;
            edgeSnapVisual = snapToEdgeVisual(hit, tierDisplayScale);
          } else {
            stickyTime = null;
          }
        } else {
          zcGate.clearPending();
          seq = ++moveSeq;
          stickyTime = null;
        }

        if (!dragActive || seq !== moveSeq) return;
        latestEdgeT = exactSnapped
          ? t
          : Math.max(dragMin, Math.min(dragMax, Number(t.toFixed(6))));
        latestBand = activeBand;
        latestBandIdx = activeBand.bandIndex;

        const newXmin = side === 'left' ? latestEdgeT : block.xmin;
        const newXmax = side === 'right' ? latestEdgeT : block.xmax;
        const clampedXmin = Math.max(activeBand.startT, Math.min(activeBand.endT, newXmin));
        const clampedXmax = Math.max(activeBand.startT, Math.min(activeBand.endT, newXmax));
        const x0 = xForTierTime(activeBand, anchorTi, clampedXmin);
        const x1 = xForTierTime(activeBand, anchorTi, clampedXmax);
        const linX0 =
          side === 'left' && edgeSnapVisual
            ? edgeSnapVisual.linX
            : activeBand.linearXForTime(clampedXmin);
        const linX1 =
          side === 'right' && edgeSnapVisual
            ? edgeSnapVisual.linX
            : activeBand.linearXForTime(clampedXmax);

        const blockSlices = buildBlockPreviewSlices(
          activeBand,
          block,
          newXmin,
          newXmax,
          blockedSide,
          blockerTierIndex
        );

        setIntervalDragPreview({
          bandIndex: activeBand.bandIndex,
          tierIndex: anchorTi,
          mode: 'block-resize',
          tStart: newXmin,
          tEnd: newXmax,
          x0,
          x1,
          linX0,
          linX1,
          y0: activeTl.y,
          y1: activeTl.y + activeTl.h,
          startSnap: side === 'left' ? edgeSnapVisual : null,
          endSnap: side === 'right' ? edgeSnapVisual : null,
          blockSlices,
          blockCount: block.tierIndices.length,
          blockedSide,
          blockedLabel,
          resizeFixedSide: fixedSide,
          text: anchorIv.text
        });

        if (audioBuffer && showMicroLoupe) {
          const anchorX = fromSpec
            ? side === 'left'
              ? linX0
              : linX1
            : side === 'left'
              ? x0
              : x1;
          setLoupeAnchor({
            centerT: latestEdgeT,
            anchorX,
            anchorTopY: fromSpec ? activeBand.waveY : activeTl.y,
            anchorBottomY: fromSpec ? activeBand.neckTopY : activeTl.y + activeTl.h,
            snapLabel: blockedLabel ?? edgeSnapVisual?.label ?? null
          });
        }
      };

      void updateResizeAt(startClientX, startClientY);

      const moveRaf = createRafDragCoalescer((cx, cy) => {
        if (dragActive) void updateResizeAt(cx, cy);
      });
      const onMove = (ev: PointerEvent) => {
        if ((ev.buttons & 1) === 0) {
          cleanup(false);
          return;
        }
        lastClientX = ev.clientX;
        lastClientY = ev.clientY;
        altKeyDownRef.current = ev.altKey;
        moveRaf.schedule(ev.clientX, ev.clientY);
      };
      const onModKey = (ev: KeyboardEvent) => {
        if (ev.type === 'keydown' && ev.key === 'Escape') {
          ev.preventDefault();
          cleanup(false);
          return;
        }
        const curOverrides = useEditorStore.getState().customShortcuts;
        if (
          ev.type === 'keydown'
            ? matchesZeroCrossingHoldDown(ev, true, curOverrides)
            : matchesZeroCrossingHoldUp(ev, curOverrides)
        ) {
          zKeyDownRef.current = ev.type === 'keydown';
          void updateResizeAt(lastClientX, lastClientY);
        } else if (ev.key === 'Alt') {
          ev.preventDefault();
          altKeyDownRef.current = ev.type === 'keydown';
          void updateResizeAt(lastClientX, lastClientY);
        }
      };
      const cancelSelf = () => cleanup(false);
      activeDragCancelRef.current = cancelSelf;
      const cleanup = (commit: boolean) => {
        if (!dragActive) return;
        dragActive = false;
        moveRaf.cancel();
        if (activeDragCancelRef.current === cancelSelf) {
          activeDragCancelRef.current = null;
        }
        zcGate.cancel();
        resizeAcousticSnap.cancel();
        draggingRef.current = false;
        document.body.style.cursor = prevBodyCursor;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onModKey);
        window.removeEventListener('keyup', onModKey);
        window.removeEventListener('blur', onCancel);
        setIntervalDragPreview(null);
        setLoupeAnchor(null);
        if (commit && Math.abs(latestEdgeT - origEdgeT) > 1e-9) {
          const newXmin = side === 'left' ? latestEdgeT : block.xmin;
          const newXmax = side === 'right' ? latestEdgeT : block.xmax;
          captureDragAnchor(latestBand, latestBandIdx, latestEdgeT, anchorTi);
          const res = transformAlignedBlock(anchorTi, anchorIi, newXmin, newXmax, {
            mode: 'resize',
            bandIndex: latestBandIdx
          });
          if (!res.ok) {
            pendingDragAnchorRef.current = null;
          } else if (!useEditorStore.getState().playing) {
            setPlaybackTime(res.finalXmin, true);
          }
        } else if (commit) {
          maybeAutoOpenInspector();
        }
      };
      const onUp = () => cleanup(true);
      const onCancel = () => cleanup(false);

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onModKey);
      window.addEventListener('keyup', onModKey);
      window.addEventListener('blur', onCancel);
    };

    const startMultiSyncDrag = (opts: {
      band: BandLayout;
      bandIdx: number;
      units: MultiSelectionUnit[];
      leadUnit: MultiSelectionUnit;
      action: MultiSyncAction;
      fromSpec: boolean;
      startClientX: number;
      startClientY: number;
      initialClientX?: number;
      initialClientY?: number;
    }) => {
      const {
        band,
        bandIdx,
        units,
        leadUnit,
        action,
        fromSpec,
        startClientX,
        startClientY,
        initialClientX,
        initialClientY
      } = opts;
      if (units.length === 0) return;
      activeDragCancelRef.current?.();

      const bounds = computeMultiSyncDeltaBounds(tg, units, action);
      const startPt = svgPointFromEvent({ clientX: startClientX, clientY: startClientY });
      const startT = continuousTimeFromBandX(band, leadUnit.tierIndex, startPt.x, fromSpec);
      const leadOrigEdgeT =
        action === 'left-edge'
          ? leadUnit.xmin
          : action === 'right-edge'
            ? leadUnit.xmax
            : leadUnit.xmin;

      clearHoverGuide();
      draggingRef.current = true;
      const prevBodyCursor = document.body.style.cursor;
      document.body.style.cursor = action === 'move' ? 'grabbing' : 'ew-resize';

      let latestDelta = 0;
      let latestBand = band;
      let latestBandIdx = bandIdx;
      let lastClientX = initialClientX ?? startClientX;
      let lastClientY = initialClientY ?? startClientY;
      let dragActive = true;
      let moveSeq = 0;
      const zcGate = createZeroCrossingDragGate((cx, cy) => {
        void updateSyncAt(cx, cy);
      });

      const syncLabelPrefix =
        action === 'move'
          ? `复选同步平移 (${multiAnalysis.count}项)`
          : action === 'left-edge'
            ? `复选同步调左界 (${multiAnalysis.count}项)`
            : `复选同步调右界 (${multiAnalysis.count}项)`;

      const updateSyncAt = async (clientX: number, clientY: number) => {
        const curLayout = layoutRef.current;
        const curPt = svgPointFromEvent({ clientX, clientY });
        const originBand = curLayout.bands[band.bandIndex] ?? band;
        const curT = continuousTimeFromBandX(originBand, leadUnit.tierIndex, curPt.x, fromSpec);
        const rawDelta = curT - startT;

        let blockedSide: 'left' | 'right' | null = null;
        let blockerTierIndex: number | null = null;
        let blockedLabel: string | null = null;

        if (bounds.maxDelta <= bounds.minDelta + 1e-9 && Math.abs(rawDelta) > 1e-4) {
          blockedSide = rawDelta < 0 ? 'left' : 'right';
          blockerTierIndex =
            rawDelta < 0 ? bounds.leftBlockerTierIndex : bounds.rightBlockerTierIndex;
          const bName = rawDelta < 0 ? bounds.leftBlockerTierName : bounds.rightBlockerTierName;
          blockedLabel = bName ? `受「${bName}」阻挡` : '无法继续移动';
        } else if (rawDelta < bounds.minDelta - 1e-6) {
          blockedSide = 'left';
          blockerTierIndex = bounds.leftBlockerTierIndex;
          blockedLabel = bounds.leftBlockerTierName
            ? `受「${bounds.leftBlockerTierName}」阻挡`
            : '已达左极限';
        } else if (rawDelta > bounds.maxDelta + 1e-6) {
          blockedSide = 'right';
          blockerTierIndex = bounds.rightBlockerTierIndex;
          blockedLabel = bounds.rightBlockerTierName
            ? `受「${bounds.rightBlockerTierName}」阻挡`
            : '已达右极限';
        }

        let delta = Math.max(bounds.minDelta, Math.min(bounds.maxDelta, rawDelta));
        let snapLabel: string | null = null;
        let seq = 0;

        if (zKeyDownRef.current && analysis) {
          if (zcGate.isInFlight()) {
            zcGate.queueLatest(clientX, clientY);
            return;
          }
          seq = ++moveSeq;
          const leadTargetT = leadOrigEdgeT + delta;
          const zt = await zcGate.run(analysis.sessionId, leadTargetT, 0.008);
          if (!dragActive || seq !== moveSeq || zt === null || !Number.isFinite(zt)) return;
          delta = Math.max(bounds.minDelta, Math.min(bounds.maxDelta, zt - leadOrigEdgeT));
          snapLabel = '已吸附过零';
        } else {
          zcGate.clearPending();
          seq = ++moveSeq;
        }

        if (!dragActive || seq !== moveSeq) return;
        latestDelta = Number(delta.toFixed(6));
        const prelimLeadA =
          action === 'right-edge' ? leadUnit.xmin : Number((leadUnit.xmin + latestDelta).toFixed(6));
        const prelimLeadB =
          action === 'left-edge' ? leadUnit.xmax : Number((leadUnit.xmax + latestDelta).toFixed(6));
        const activeBand = resolveBandForSpan(curLayout, prelimLeadA, prelimLeadB, originBand);
        const leadTl = activeBand.tiersLayout[leadUnit.tierIndex];
        if (!leadTl) return;
        latestBand = activeBand;
        latestBandIdx = activeBand.bandIndex;

        const leadNewA =
          action === 'right-edge' ? leadUnit.xmin : Number((leadUnit.xmin + latestDelta).toFixed(6));
        const leadNewB =
          action === 'left-edge' ? leadUnit.xmax : Number((leadUnit.xmax + latestDelta).toFixed(6));

        const multiUnitPreviews: MultiUnitPreviewBox[] = [];
        for (const u of units) {
          const utl = activeBand.tiersLayout[u.tierIndex];
          if (!utl) continue;
          const uNewA =
            action === 'right-edge' ? u.xmin : Number((u.xmin + latestDelta).toFixed(6));
          const uNewB =
            action === 'left-edge' ? u.xmax : Number((u.xmax + latestDelta).toFixed(6));
          const cA = Math.max(activeBand.startT, Math.min(activeBand.endT, uNewA));
          const cB = Math.max(activeBand.startT, Math.min(activeBand.endT, uNewB));
          const mappedInt = remapInteriorBoundaries(u.xmin, u.xmax, u.interiorTimes, uNewA, uNewB);
          const interiorXs: number[] = [];
          for (const it of mappedInt) {
            if (it >= activeBand.startT - 1e-9 && it <= activeBand.endT + 1e-9) {
              interiorXs.push(xForTierTime(activeBand, u.tierIndex, it));
            }
          }
          multiUnitPreviews.push({
            tierIndex: u.tierIndex,
            x0: xForTierTime(activeBand, u.tierIndex, cA),
            x1: xForTierTime(activeBand, u.tierIndex, cB),
            y0: utl.y,
            y1: utl.y + utl.h,
            interiorXs,
            blockedSide: blockedSide && blockerTierIndex === u.tierIndex ? blockedSide : null
          });
        }

        const cLeadA = Math.max(activeBand.startT, Math.min(activeBand.endT, leadNewA));
        const cLeadB = Math.max(activeBand.startT, Math.min(activeBand.endT, leadNewB));
        const x0 = xForTierTime(activeBand, leadUnit.tierIndex, cLeadA);
        const x1 = xForTierTime(activeBand, leadUnit.tierIndex, cLeadB);
        const linX0 = activeBand.linearXForTime(cLeadA);
        const linX1 = activeBand.linearXForTime(cLeadB);

        setIntervalDragPreview({
          bandIndex: activeBand.bandIndex,
          tierIndex: leadUnit.tierIndex,
          mode: 'multi-sync',
          tStart: leadNewA,
          tEnd: leadNewB,
          x0,
          x1,
          linX0,
          linX1,
          y0: leadTl.y,
          y1: leadTl.y + leadTl.h,
          multiUnitPreviews,
          multiSyncLabel: syncLabelPrefix,
          blockCount: multiAnalysis.count,
          blockedSide,
          blockedLabel,
          snapLabel
        });

        if (audioBuffer && showMicroLoupe) {
          const focusT =
            action === 'left-edge'
              ? leadNewA
              : action === 'right-edge'
                ? leadNewB
                : latestDelta >= 0
                  ? leadNewB
                  : leadNewA;
          const focusX =
            action === 'left-edge'
              ? x0
              : action === 'right-edge'
                ? x1
                : latestDelta >= 0
                  ? x1
                  : x0;
          setLoupeAnchor({
            centerT: focusT,
            anchorX: fromSpec ? activeBand.linearXForTime(focusT) : focusX,
            anchorTopY: fromSpec ? activeBand.waveY : leadTl.y,
            anchorBottomY: fromSpec ? activeBand.neckTopY : leadTl.y + leadTl.h,
            snapLabel: blockedLabel ?? snapLabel
          });
        }
      };

      void updateSyncAt(lastClientX, lastClientY);

      const moveRaf = createRafDragCoalescer((cx, cy) => {
        if (dragActive) void updateSyncAt(cx, cy);
      });
      const onMove = (ev: PointerEvent) => {
        if ((ev.buttons & 1) === 0) {
          cleanup(false);
          return;
        }
        lastClientX = ev.clientX;
        lastClientY = ev.clientY;
        altKeyDownRef.current = ev.altKey;
        moveRaf.schedule(ev.clientX, ev.clientY);
      };
      const onModKey = (ev: KeyboardEvent) => {
        if (ev.type === 'keydown' && ev.key === 'Escape') {
          ev.preventDefault();
          cleanup(false);
          return;
        }
        const curOverrides = useEditorStore.getState().customShortcuts;
        if (
          ev.type === 'keydown'
            ? matchesZeroCrossingHoldDown(ev, true, curOverrides)
            : matchesZeroCrossingHoldUp(ev, curOverrides)
        ) {
          zKeyDownRef.current = ev.type === 'keydown';
          void updateSyncAt(lastClientX, lastClientY);
        } else if (ev.key === 'Alt') {
          ev.preventDefault();
          altKeyDownRef.current = ev.type === 'keydown';
          void updateSyncAt(lastClientX, lastClientY);
        }
      };
      const cancelSelf = () => cleanup(false);
      activeDragCancelRef.current = cancelSelf;
      const cleanup = (commit: boolean) => {
        if (!dragActive) return;
        dragActive = false;
        moveRaf.cancel();
        if (activeDragCancelRef.current === cancelSelf) {
          activeDragCancelRef.current = null;
        }
        zcGate.cancel();
        draggingRef.current = false;
        document.body.style.cursor = prevBodyCursor;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onModKey);
        window.removeEventListener('keyup', onModKey);
        window.removeEventListener('blur', onCancel);
        setIntervalDragPreview(null);
        setLoupeAnchor(null);
        if (commit && Math.abs(latestDelta) > 1e-9) {
          captureDragAnchor(latestBand, latestBandIdx, leadUnit.xmin + latestDelta, leadUnit.tierIndex);
          const ok = syncTransformMultiSelection(action, latestDelta, {
            bandIndex: latestBandIdx,
            silentToast: true
          });
          if (!ok) {
            pendingDragAnchorRef.current = null;
          }
        }
      };
      const onUp = () => cleanup(true);
      const onCancel = () => cleanup(false);

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onModKey);
      window.addEventListener('keyup', onModKey);
      window.addEventListener('blur', onCancel);
    };

    const startBlockMoveDrag = (opts: {
      band: BandLayout;
      bandIdx: number;
      ti: number;
      ii: number;
      iv: TextGrid['tiers'][number]['intervals'][number];
      startClientX: number;
      startClientY: number;
      currentClientX: number;
      currentClientY: number;
    }) => {
      const { band, bandIdx, ti, ii, iv, startClientX, startClientY, currentClientX, currentClientY } =
        opts;
      const block = findAlignedBlock(
        tg,
        { xmin: iv.xmin, xmax: iv.xmax, tierIndex: ti, itemIndex: ii },
        hiddenTierIndices
      );
      if (!block) return;
      activeDragCancelRef.current?.();

      const safe = computeBlockSafeBounds(tg, block);
      const dur = block.xmax - block.xmin;
      const minXmin = safe.minXmin;
      const maxXmax = safe.maxXmax;
      const maxXmin = maxXmax - dur;

      const blockSlotEdges: number[] = [];
      if (safe.minXmin < block.xmin - 1e-9) blockSlotEdges.push(safe.minXmin);
      if (safe.maxXmax > block.xmax + 1e-9) blockSlotEdges.push(safe.maxXmax);

      const startPt = svgPointFromEvent({ clientX: startClientX, clientY: startClientY });
      const startDragT = continuousTimeFromBandX(band, ti, startPt.x);
      let latestXmin = block.xmin;
      let latestXmax = block.xmax;
      let latestBand = band;
      let latestBandIdx = bandIdx;
      let stickyStartTime: number | null = null;
      let stickyEndTime: number | null = null;
      let lastClientX = currentClientX;
      let lastClientY = currentClientY;
      let dragActive = true;
      let moveSeq = 0;
      const zcGate = createZeroCrossingDragGate((cx, cy) => {
        void updateBlockMoveAt(cx, cy);
      });

      clearHoverGuide();
      draggingRef.current = true;
      const prevBodyCursor = document.body.style.cursor;
      document.body.style.cursor = 'grabbing';

      const updateBlockMoveAt = async (clientX: number, clientY: number) => {
        const curLayout = layoutRef.current;
        const curPt = svgPointFromEvent({ clientX, clientY });
        const originBand = curLayout.bands[band.bandIndex] ?? band;
        const dt = continuousTimeFromBandX(originBand, ti, curPt.x) - startDragT;
        const uncXmin = block.xmin + dt;
        const uncXmax = block.xmax + dt;

        let blockedSide: 'left' | 'right' | null = null;
        let blockerTierIndex: number | null = null;
        let blockedLabel: string | null = null;

        if (maxXmin <= minXmin + 1e-9) {
          blockedSide = dt < 0 ? 'left' : 'right';
          blockerTierIndex = dt < 0 ? safe.leftBlockerTierIndex : safe.rightBlockerTierIndex;
          const bName = dt < 0 ? safe.leftBlockerTierName : safe.rightBlockerTierName;
          blockedLabel = bName ? `受「${bName}」非空区间阻挡` : '两侧均受阻挡';
        } else if (uncXmin < minXmin - 1e-6) {
          blockedSide = 'left';
          blockerTierIndex = safe.leftBlockerTierIndex;
          blockedLabel = safe.leftBlockerTierName
            ? `受「${safe.leftBlockerTierName}」阻挡`
            : '已达左边界';
        } else if (uncXmax > maxXmax + 1e-6) {
          blockedSide = 'right';
          blockerTierIndex = safe.rightBlockerTierIndex;
          blockedLabel = safe.rightBlockerTierName
            ? `受「${safe.rightBlockerTierName}」阻挡`
            : '已达右边界';
        }

        const rawNewXmin =
          maxXmin <= minXmin + 1e-9
            ? block.xmin
            : Math.max(minXmin, Math.min(maxXmin, uncXmin));
        const rawNewXmax = rawNewXmin + dur;

        const activeBand = resolveBandForSpan(curLayout, rawNewXmin, rawNewXmax, originBand);
        const activeTl = activeBand.tiersLayout[ti];
        if (!activeTl) return;
        const tierScale = getTierScaleInBand(activeBand, ti);

        let newXmin = rawNewXmin;
        let newXmax = rawNewXmax;
        let startSnapVisual: EdgeSnapVisual | null = null;
        let endSnapVisual: EdgeSnapVisual | null = null;
        let snappedStart = false;
        let snappedEnd = false;
        let seq = 0;

        if (maxXmin > minXmin + 1e-9) {
          if (zKeyDownRef.current && analysis) {
            stickyStartTime = null;
            stickyEndTime = null;
            if (zcGate.isInFlight()) {
              zcGate.queueLatest(clientX, clientY);
              return;
            }
            seq = ++moveSeq;
            const leadingRight = dt >= 0;
            const targetEdgeT = leadingRight ? rawNewXmax : rawNewXmin;
            const zt = await zcGate.run(analysis.sessionId, targetEdgeT, 0.008);
            if (!dragActive || seq !== moveSeq || zt === null || !Number.isFinite(zt)) return;
            const candidateXmin = leadingRight ? zt - dur : zt;
            newXmin = Math.max(minXmin, Math.min(maxXmin, candidateXmin));
            newXmax = newXmin + dur;
            if (leadingRight) {
              snappedEnd = true;
              endSnapVisual = {
                x: xForTierTime(activeBand, ti, newXmax),
                linX: activeBand.linearXForTime(newXmax),
                t: newXmax,
                label: '已吸附过零'
              };
            } else {
              snappedStart = true;
              startSnapVisual = {
                x: xForTierTime(activeBand, ti, newXmin),
                linX: activeBand.linearXForTime(newXmin),
                t: newXmin,
                label: '已吸附过零'
              };
            }
          } else if (!blockedSide) {
            zcGate.clearPending();
            seq = ++moveSeq;
            const dual = resolveDualEdgeSnap({
              tg,
              band: activeBand,
              rawXmin: rawNewXmin,
              duration: dur,
              coordSpace: tierScale,
              isAcousticTrack: false,
              minXmin,
              maxXmax,
              activeTierIndex: ti,
              excludeStartTime: block.xmin,
              excludeEndTime: block.xmax,
              slotEdges: blockSlotEdges,
              playRange,
              currentTime: currentTimeRef.current,
              showPlayhead: showPlayheadRef.current,
              bypassAlt: altKeyDownRef.current,
              stickyStartTime,
              stickyEndTime,
              hiddenTierIndices
            });
            newXmin = dual.newXmin;
            newXmax = dual.newXmax;
            startSnapVisual = snapToEdgeVisual(dual.startSnap, tierScale);
            endSnapVisual = snapToEdgeVisual(dual.endSnap, tierScale);
            snappedStart = Boolean(dual.startSnap);
            snappedEnd = Boolean(dual.endSnap);
            stickyStartTime = dual.startSnap?.t ?? null;
            stickyEndTime = dual.endSnap?.t ?? null;
          } else {
            zcGate.clearPending();
            seq = ++moveSeq;
            stickyStartTime = null;
            stickyEndTime = null;
          }
        } else {
          zcGate.clearPending();
          seq = ++moveSeq;
        }

        if (!dragActive || seq !== moveSeq) return;
        if (!snappedStart && !snappedEnd) {
          newXmin = Math.max(
            minXmin,
            Math.min(Math.max(minXmin, maxXmin), Number(newXmin.toFixed(6)))
          );
          newXmax = dur >= 1e-5 ? Number((newXmin + dur).toFixed(6)) : newXmin + dur;
          if (newXmax > maxXmax) {
            newXmax = maxXmax;
            newXmin = Math.max(minXmin, newXmax - dur);
          }
        } else if (snappedStart && !snappedEnd) {
          newXmax = dur >= 1e-5 ? Number((newXmin + dur).toFixed(6)) : newXmin + dur;
          if (newXmax > maxXmax) newXmax = maxXmax;
        } else if (snappedEnd && !snappedStart) {
          newXmin = dur >= 1e-5 ? Number((newXmax - dur).toFixed(6)) : newXmax - dur;
          if (newXmin < minXmin) newXmin = minXmin;
        }

        latestXmin = newXmin;
        latestXmax = newXmax;
        latestBand = activeBand;
        latestBandIdx = activeBand.bandIndex;

        const clampedXmin = Math.max(activeBand.startT, Math.min(activeBand.endT, latestXmin));
        const clampedXmax = Math.max(activeBand.startT, Math.min(activeBand.endT, latestXmax));
        const x0 = xForTierTime(activeBand, ti, clampedXmin);
        const x1 = xForTierTime(activeBand, ti, clampedXmax);
        const linX0 = startSnapVisual
          ? startSnapVisual.linX
          : activeBand.linearXForTime(clampedXmin);
        const linX1 = endSnapVisual
          ? endSnapVisual.linX
          : activeBand.linearXForTime(clampedXmax);

        const blockSlices = buildBlockPreviewSlices(
          activeBand,
          block,
          latestXmin,
          latestXmax,
          blockedSide,
          blockerTierIndex
        );

        setIntervalDragPreview({
          bandIndex: activeBand.bandIndex,
          tierIndex: ti,
          mode: 'block-move',
          tStart: latestXmin,
          tEnd: latestXmax,
          x0,
          x1,
          linX0,
          linX1,
          y0: activeTl.y,
          y1: activeTl.y + activeTl.h,
          startSnap: startSnapVisual,
          endSnap: endSnapVisual,
          blockSlices,
          blockCount: block.tierIndices.length,
          blockedSide,
          blockedLabel,
          text: iv.text
        });

        if (audioBuffer && showMicroLoupe) {
          const anchorRight =
            endSnapVisual && !startSnapVisual
              ? true
              : startSnapVisual && !endSnapVisual
                ? false
                : dt >= 0;
          const loupeSnapLabel =
            blockedLabel ??
            (startSnapVisual && endSnapVisual
              ? '双端对齐'
              : (anchorRight ? endSnapVisual?.label : startSnapVisual?.label) ??
                startSnapVisual?.label ??
                endSnapVisual?.label ??
                null);
          setLoupeAnchor({
            centerT: anchorRight ? latestXmax : latestXmin,
            anchorX: anchorRight ? x1 : x0,
            anchorTopY: activeTl.y,
            anchorBottomY: activeTl.y + activeTl.h,
            snapLabel: loupeSnapLabel
          });
        }
      };

      void updateBlockMoveAt(currentClientX, currentClientY);

      const moveRaf = createRafDragCoalescer((cx, cy) => {
        if (dragActive) void updateBlockMoveAt(cx, cy);
      });
      const onMove = (ev: PointerEvent) => {
        if ((ev.buttons & 1) === 0) {
          cleanup(false);
          return;
        }
        lastClientX = ev.clientX;
        lastClientY = ev.clientY;
        altKeyDownRef.current = ev.altKey;
        moveRaf.schedule(ev.clientX, ev.clientY);
      };
      const onModKey = (ev: KeyboardEvent) => {
        if (ev.type === 'keydown' && ev.key === 'Escape') {
          ev.preventDefault();
          cleanup(false);
          return;
        }
        const curOverrides = useEditorStore.getState().customShortcuts;
        if (
          ev.type === 'keydown'
            ? matchesZeroCrossingHoldDown(ev, true, curOverrides)
            : matchesZeroCrossingHoldUp(ev, curOverrides)
        ) {
          zKeyDownRef.current = ev.type === 'keydown';
          void updateBlockMoveAt(lastClientX, lastClientY);
        } else if (ev.key === 'Alt') {
          ev.preventDefault();
          altKeyDownRef.current = ev.type === 'keydown';
          void updateBlockMoveAt(lastClientX, lastClientY);
        }
      };
      const cancelSelf = () => cleanup(false);
      activeDragCancelRef.current = cancelSelf;
      const cleanup = (commit: boolean) => {
        if (!dragActive) return;
        dragActive = false;
        moveRaf.cancel();
        if (activeDragCancelRef.current === cancelSelf) {
          activeDragCancelRef.current = null;
        }
        zcGate.cancel();
        draggingRef.current = false;
        document.body.style.cursor = prevBodyCursor;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onModKey);
        window.removeEventListener('keyup', onModKey);
        window.removeEventListener('blur', onCancel);
        setIntervalDragPreview(null);
        setLoupeAnchor(null);

        if (commit) {
          if (maxXmin <= minXmin + 1e-9) {
            showToast('两侧相邻区间均为非空，无法跨层平移', true);
          } else if (Math.abs(latestXmin - block.xmin) > 1e-9) {
            captureDragAnchor(latestBand, latestBandIdx, (latestXmin + latestXmax) / 2);
            const res = transformAlignedBlock(ti, ii, latestXmin, latestXmax, {
              mode: 'move',
              bandIndex: latestBandIdx,
              silentToast: true
            });
            if (!res.ok) {
              pendingDragAnchorRef.current = null;
            } else if (!useEditorStore.getState().playing) {
              setPlaybackTime(res.finalXmin, true);
            }
          }
        }
      };
      const onUp = () => cleanup(true);
      const onCancel = () => cleanup(false);

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onModKey);
      window.addEventListener('keyup', onModKey);
      window.addEventListener('blur', onCancel);
    };

    const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
      if (spacePanRef.current.held) {
        e.preventDefault();
        return;
      }
      // Middle-click direct audition on interval or point (zero mode-switch)
      if (e.button === 1) {
        const midEl = (e.target as Element).closest('[data-role]');
        const midRole = midEl?.getAttribute('data-role');
        if (midEl && midRole === 'interval') {
          e.preventDefault();
          const ti = parseInt(midEl.getAttribute('data-tier') || '0', 10);
          const ii = parseInt(midEl.getAttribute('data-idx') || '0', 10);
          const iv = tg.tiers[ti]?.intervals[ii];
          if (iv && iv.xmax > iv.xmin) {
            setPlayRange({ start: iv.xmin, end: iv.xmax });
            onStartPlayback(iv.xmin, iv.xmax);
          }
        } else if (midEl && midRole === 'point') {
          e.preventDefault();
          const ti = parseInt(midEl.getAttribute('data-tier') || '0', 10);
          const pi = parseInt(midEl.getAttribute('data-idx') || '0', 10);
          const ptItem = tg.tiers[ti]?.points[pi];
          if (ptItem) {
            onStartPlayback(
              Math.max(tg.xmin, ptItem.number - 0.2),
              Math.min(tg.xmax, ptItem.number + 0.2)
            );
          }
        }
        return;
      }

      if (e.button !== 0) return;
      stageRef.current?.focus({ preventScroll: true });
      setCtxMenu(null);
      if (inlineTarget) closeInline(true);
      altKeyDownRef.current = e.altKey;

      // VAD preview segment direct click (audition) or Alt+click (exclude/restore false positive)
      if (vadOverlay?.active && onVadSegmentClick) {
        const vadHit = (e.target as Element).closest('[data-vad-seg-index]');
        if (vadHit) {
          const segIdx = parseInt(vadHit.getAttribute('data-vad-seg-index') || '', 10);
          if (Number.isFinite(segIdx) && segIdx >= 0) {
            e.preventDefault();
            e.stopPropagation();
            onVadSegmentClick(segIdx, e.altKey);
            return;
          }
        }
      }

      const el = (e.target as Element).closest('[data-role]');

      // Format brush (styleBrush) click-to-apply interception
      if (styleBrush) {
        e.preventDefault();
        if (!el) return;
        const brushRole = el.getAttribute('data-role');
        const brushBandIdx = parseInt(el.getAttribute('data-band') || '0', 10);
        const brushBand = layoutRef.current.bands[brushBandIdx];

        if (styleBrush.kind === 'interval') {
          if (brushRole === 'interval') {
            const ti = parseInt(el.getAttribute('data-tier') || '0', 10);
            const ii = parseInt(el.getAttribute('data-idx') || '0', 10);
            if (tg.tiers[ti]?.intervals[ii]) {
              setIntervalStyle(ti, ii, styleBrush.patch, { label: '格式刷涂色' });
              if (!styleBrush.sticky) clearStyleBrush();
            }
          } else {
            showToast('当前格式刷仅适用于区间，按 Esc 可退出');
          }
          return;
        }

        if (styleBrush.kind === 'boundary') {
          if (brushRole === 'boundary') {
            const ti = parseInt(el.getAttribute('data-tier') || '0', 10);
            const time = parseFloat(el.getAttribute('data-time') || 'NaN');
            if (Number.isFinite(time) && tg.tiers[ti]) {
              setBoundaryStyle(ti, time, styleBrush.patch);
              if (!styleBrush.sticky) clearStyleBrush();
            }
          } else if (brushRole === 'spine-tick') {
            const time = parseFloat(el.getAttribute('data-time') || 'NaN');
            if (Number.isFinite(time)) {
              setBoundaryStyle(null, time, styleBrush.patch);
              if (!styleBrush.sticky) clearStyleBrush();
            }
          } else if (brushRole === 'spec-area' && brushBand) {
            const ptSpec = svgPointFromEvent(e);
            const hit = findNearbySpecBoundary(
              tg,
              selection,
              lastActiveTierIndex,
              brushBand,
              ptSpec.x,
              hiddenTierIndices
            );
            if (hit) {
              setBoundaryStyle(hit.tierIndex, hit.time, styleBrush.patch);
              if (!styleBrush.sticky) clearStyleBrush();
            } else {
              showToast('当前格式刷仅适用于边界，按 Esc 可退出');
            }
          } else {
            showToast('当前格式刷仅适用于边界，按 Esc 可退出');
          }
          return;
        }

        if (styleBrush.kind === 'point') {
          if (brushRole === 'point') {
            const ti = parseInt(el.getAttribute('data-tier') || '0', 10);
            const pi = parseInt(el.getAttribute('data-idx') || '0', 10);
            if (tg.tiers[ti]?.points[pi]) {
              setPointStyle(ti, pi, styleBrush.patch);
              if (!styleBrush.sticky) clearStyleBrush();
            }
          } else {
            showToast('当前格式刷仅适用于标点，按 Esc 可退出');
          }
          return;
        }

        if (styleBrush.kind === 'tier') {
          if (brushRole === 'tier-header') {
            const ti = parseInt(el.getAttribute('data-tier') || '0', 10);
            if (tg.tiers[ti]) {
              setTierStyle(ti, styleBrush.patch);
              if (!styleBrush.sticky) clearStyleBrush();
            }
          } else {
            showToast('当前格式刷仅适用于层级标签，按 Esc 可退出');
          }
          return;
        }
        return;
      }

      if (!el) {
        lastBlockAnchorRef.current = null;
        setSelection(null);
        setPlayRange(null);
        return;
      }

      const role = el.getAttribute('data-role');
      const bandIdx = parseInt(el.getAttribute('data-band') || '0', 10);
      const band = layoutRef.current.bands[bandIdx];
      const pt = svgPointFromEvent(e);

      if (role === 'tier-scale-toggle') {
        e.preventDefault();
        e.stopPropagation();
        const ti = parseInt(el.getAttribute('data-tier') || '0', 10);
        const curScale = band
          ? getTierScaleInBand(band, ti)
          : layoutRef.current.tierScales[ti] ?? (scaleMode === 'linear' ? 'linear' : 'elastic');
        const nextScale = curScale === 'linear' ? 'elastic' : 'linear';
        setTierScaleMode(ti, nextScale);
        const tierLabel = formatTierLabel(tg.tiers[ti]?.name, ti);
        showToast(
          nextScale === 'linear'
            ? `${tierLabel}：已设为线性等比 (1:1)`
            : `${tierLabel}：已设为自适应双尺`
        );
        return;
      }

      if (role === 'boundary' && mode === 'edit' && band) {
        e.preventDefault();
        const ti = parseInt(el.getAttribute('data-tier') || '0', 10);
        const origTime = parseFloat(el.getAttribute('data-time') || '0');
        if (multiAnalysis.count >= 2) {
          const multiBnd = resolveMultiBoundaryAction(multiAnalysis.units, ti, origTime);
          if (multiBnd) {
            startMultiSyncDrag({
              band,
              bandIdx,
              units: multiAnalysis.units,
              leadUnit: multiBnd.unit,
              action: multiBnd.side === 'left' ? 'left-edge' : 'right-edge',
              fromSpec: false,
              startClientX: e.clientX,
              startClientY: e.clientY
            });
            return;
          }
        }
        if (e.ctrlKey || e.metaKey) {
          const resolved = resolveBlockForBoundaryDrag(
            tg,
            ti,
            origTime,
            selection,
            hiddenTierIndices
          );
          if (resolved) {
            startBlockResizeDrag({
              band,
              bandIdx,
              block: resolved.block,
              side: resolved.side,
              fromSpec: false,
              startClientX: e.clientX,
              startClientY: e.clientY
            });
            return;
          }
        }
        startBoundaryDrag({
          band,
          bandIdx,
          ti,
          origTime,
          shared: e.shiftKey,
          fromSpec: false,
          startClientX: e.clientX,
          startClientY: e.clientY
        });
        return;
      }

      if (role === 'point' && band) {
        const ti = parseInt(el.getAttribute('data-tier') || '0', 10);
        const pi = parseInt(el.getAttribute('data-idx') || '0', 10);
        setSelection({ kind: 'point', tierIndex: ti, itemIndex: pi, bandIndex: bandIdx });
        if (mode !== 'edit') return;
        e.preventDefault();

        const origPt = tg.tiers[ti]?.points[pi];
        const initTl = band.tiersLayout[ti];
        if (!origPt || !initTl) return;
        activeDragCancelRef.current?.();

        const startX = e.clientX;
        let moved = false;
        let prevBodyCursor = '';
        let latestTime = origPt.number;
        let latestBand = band;
        let latestBandIdx = bandIdx;
        let stickyTime: number | null = null;
        let lastClientX = e.clientX;
        let lastClientY = e.clientY;
        let dragActive = true;
        let moveSeq = 0;
        const tierMin = tg.tiers[ti].xmin;
        const tierMax = tg.tiers[ti].xmax;
        const pointAcousticSnap = beginDragAcousticSnapPeaks(band, origPt.number);
        const zcGate = createZeroCrossingDragGate((cx, cy) => {
          void updatePointAt(cx, cy);
        });

        const updatePointAt = async (clientX: number, clientY: number) => {
          const curLayout = layoutRef.current;
          const curPt = svgPointFromEvent({ clientX, clientY });
          const { inputBand, isOriginBand } = resolveSingleEdgeInputBand(
            curLayout,
            curPt.y,
            band,
            tierMin,
            tierMax,
            false
          );
          const rawT = isOriginBand
            ? continuousTimeFromBandX(inputBand, ti, curPt.x, false)
            : timeFromTierX(inputBand, ti, curPt.x);
          let t = Math.max(tierMin, Math.min(tierMax, rawT));
          const activeBand = resolveBandForTime(curLayout, t, inputBand);
          const activeTl = activeBand.tiersLayout[ti];
          if (!activeTl) return;

          const tierScale = getTierScaleInBand(activeBand, ti);
          let snapX: number | null = null;
          let snapTime: number | null = null;
          let snapMode = false;
          let snapLabel: string | null = null;
          let exactSnapped = false;
          let seq = 0;

          if (zKeyDownRef.current && analysis) {
            stickyTime = null;
            if (zcGate.isInFlight()) {
              zcGate.queueLatest(clientX, clientY);
              return;
            }
            seq = ++moveSeq;
            const zt = await zcGate.run(analysis.sessionId, t, 0.008);
            if (!dragActive || seq !== moveSeq || zt === null || !Number.isFinite(zt)) return;
            t = Math.max(tierMin, Math.min(tierMax, zt));
            snapMode = true;
            snapTime = t;
            snapLabel = '已吸附过零';
          } else {
            zcGate.clearPending();
            seq = ++moveSeq;
            const snapPtrX =
              activeBand.bandIndex === inputBand.bandIndex
                ? curPt.x
                : xForTierTime(activeBand, ti, t);
            const hit = resolveSnap({
              tg,
              band: activeBand,
              pointerX: snapPtrX,
              coordSpace: tierScale,
              isAcousticTrack: false,
              minAllowed: tierMin,
              maxAllowed: tierMax,
              allowEndpoints: true,
              activeTierIndex: ti,
              excludePoint: { tierIndex: ti, time: origPt.number },
              playRange,
              currentTime: currentTimeRef.current,
              showPlayhead: showPlayheadRef.current,
              bypassAlt: altKeyDownRef.current,
              stickyTime,
              hiddenTierIndices,
              acousticPeaks: pointAcousticSnap.getPeaks()
            });
            if (hit) {
              t = hit.t;
              snapX = getSnapCoordX(hit, tierScale);
              snapTime = hit.t;
              snapMode = true;
              snapLabel = hit.label;
              exactSnapped = true;
              stickyTime = hit.t;
            } else {
              stickyTime = null;
            }
          }

          if (!dragActive || seq !== moveSeq) return;
          latestTime = exactSnapped
            ? t
            : Math.max(tierMin, Math.min(tierMax, Number(t.toFixed(6))));
          latestBand = activeBand;
          latestBandIdx = activeBand.bandIndex;
          const x = snapX !== null ? snapX : xForTierTime(activeBand, ti, latestTime);
          const origInActiveBand =
            origPt.number >= activeBand.startT - 1e-9 && origPt.number <= activeBand.endT + 1e-9;
          const origX = origInActiveBand ? xForTierTime(activeBand, ti, origPt.number) : undefined;
          const origLinearX = origInActiveBand
            ? activeBand.linearXForTime(origPt.number)
            : undefined;
          const loupeVisible = Boolean(audioBuffer && showMicroLoupe);

          setDragPreview({
            bandIndex: activeBand.bandIndex,
            x,
            linearX: activeBand.linearXForTime(latestTime),
            origTime: origPt.number,
            origX,
            origLinearX,
            y0: activeTl.y,
            y1: activeTl.y + activeTl.h,
            cursorY: curPt.y,
            snapX,
            snapTime,
            snapMode,
            snapLabel,
            showCompactTag: !loupeVisible,
            time: latestTime,
            coordSpace: tierScale
          });
          if (loupeVisible) {
            setLoupeAnchor({
              centerT: latestTime,
              anchorX: x,
              anchorTopY: activeTl.y,
              anchorBottomY: activeTl.y + activeTl.h,
              snapLabel
            });
          }
        };

        const moveRaf = createRafDragCoalescer((cx, cy) => {
          if (dragActive) void updatePointAt(cx, cy);
        });
        const onMove = (ev: PointerEvent) => {
          if ((ev.buttons & 1) === 0) {
            cleanup(false);
            return;
          }
          lastClientX = ev.clientX;
          lastClientY = ev.clientY;
          altKeyDownRef.current = ev.altKey;
          if (!moved && Math.abs(ev.clientX - startX) < 4) return;
          if (!moved) {
            moved = true;
            draggingRef.current = true;
            clearHoverGuide();
            prevBodyCursor = document.body.style.cursor;
            document.body.style.cursor = 'ew-resize';
          }
          moveRaf.schedule(ev.clientX, ev.clientY);
        };
        const onModKey = (ev: KeyboardEvent) => {
          if (ev.type === 'keydown' && ev.key === 'Escape') {
            ev.preventDefault();
            cleanup(false);
            return;
          }
          const curOverrides = useEditorStore.getState().customShortcuts;
          if (
            ev.type === 'keydown'
              ? matchesZeroCrossingHoldDown(ev, true, curOverrides)
              : matchesZeroCrossingHoldUp(ev, curOverrides)
          ) {
            zKeyDownRef.current = ev.type === 'keydown';
            if (moved) void updatePointAt(lastClientX, lastClientY);
          } else if (ev.key === 'Alt') {
            ev.preventDefault();
            altKeyDownRef.current = ev.type === 'keydown';
            if (moved) void updatePointAt(lastClientX, lastClientY);
          }
        };
        const cancelSelf = () => cleanup(false);
        activeDragCancelRef.current = cancelSelf;
        const cleanup = (commit: boolean) => {
          if (!dragActive) return;
          dragActive = false;
          moveRaf.cancel();
          if (activeDragCancelRef.current === cancelSelf) {
            activeDragCancelRef.current = null;
          }
          zcGate.cancel();
          pointAcousticSnap.cancel();
          draggingRef.current = false;
          if (moved) {
            document.body.style.cursor = prevBodyCursor;
          }
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          window.removeEventListener('keydown', onModKey);
          window.removeEventListener('keyup', onModKey);
          window.removeEventListener('blur', onCancel);
          setDragPreview(null);
          setLoupeAnchor(null);
          if (commit && !moved) {
            maybeAutoOpenInspector();
          } else if (commit && moved && Math.abs(latestTime - origPt.number) > 1e-9) {
            const tier = tg.tiers[ti];
            if (tier.points.some((p, i) => i !== pi && p.number === latestTime)) {
              showToast('目标时刻已存在标点', true);
              return;
            }
            captureDragAnchor(latestBand, latestBandIdx, latestTime, ti);
            const tierName = formatTierLabel(tier.name, ti);
            const oldT = origPt.number;
            commitTgMutation(
              (_draft, ctx) => {
                const dTier = ctx.editTier(ti);
                if (!dTier || dTier.kind !== 'textTier') return false;
                const p = dTier.points[pi];
                if (!p) return false;
                p.number = latestTime;
                dTier.points.sort((a, b) => a.number - b.number);
                const nextIdx = dTier.points.indexOf(p);
                ctx.setNextSelection({
                  kind: 'point',
                  tierIndex: ti,
                  itemIndex: Math.max(0, nextIdx),
                  bandIndex: latestBandIdx
                });
              },
              undefined,
              {
                type: 'move-point',
                title: '移动标注点',
                detail: `${tierName} · ${formatTimeSec(oldT)} → ${formatTimeSec(latestTime)} (${formatDeltaTime(latestTime - oldT)})`,
                icon: 'nudgeFine',
                tierName,
                focusTime: latestTime
              }
            );
          }
        };
        const onUp = () => cleanup(true);
        const onCancel = () => cleanup(false);

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
        window.addEventListener('keydown', onModKey);
        window.addEventListener('keyup', onModKey);
        window.addEventListener('blur', onCancel);
        return;
      }

      if (role === 'interval' && band) {
        const ti = parseInt(el.getAttribute('data-tier') || '0', 10);
        const ii = parseInt(el.getAttribute('data-idx') || '0', 10);
        const tier = tg.tiers[ti];
        const iv = tier?.intervals[ii];
        if (!tier || !iv) return;

        // Shift+Click split with unified magnetic snap + exact IEEE-754 passthrough
        if (mode === 'edit' && e.shiftKey) {
          e.preventDefault();
          const hs = hoverSnapRef.current;
          let splitSnapT: number | null = null;
          if (
            !e.altKey &&
            hs &&
            hs.bandIdx === bandIdx &&
            hs.ti === ti &&
            hs.time > iv.xmin + 1e-9 &&
            hs.time < iv.xmax - 1e-9
          ) {
            splitSnapT = hs.time;
          } else {
            const hit = resolveSnap({
              tg,
              band,
              pointerX: pt.x,
              coordSpace: getTierScaleInBand(band, ti),
              isAcousticTrack: false,
              minAllowed: iv.xmin,
              maxAllowed: iv.xmax,
              allowEndpoints: false,
              activeTierIndex: ti,
              playRange,
              currentTime: currentTimeRef.current,
              showPlayhead: showPlayheadRef.current,
              bypassAlt: e.altKey,
              hiddenTierIndices
            });
            if (hit) splitSnapT = hit.t;
          }
          const targetT = splitSnapT !== null ? splitSnapT : timeFromTierX(band, ti, pt.x);
          splitInterval(ti, ii, targetT, { exact: splitSnapT !== null });
          return;
        }

        // Mod+Click (multi-select toggle) vs Mod+Drag (block move / multi-sync move) disambiguation (4px threshold)
        const isModGesture = Boolean(e.ctrlKey || e.metaKey);
        const isInActiveMulti =
          multiAnalysis.count >= 2 && isIntervalInMultiSelection(multiAnalysis.items, ti, ii);
        if (mode === 'edit' && (isModGesture || isInActiveMulti)) {
          e.preventDefault();
          activeDragCancelRef.current?.();
          const downClientX = e.clientX;
          const downClientY = e.clientY;
          let resolvedGesture = false;

          const detachWait = () => {
            if (activeDragCancelRef.current === onWaitCancel) {
              activeDragCancelRef.current = null;
            }
            window.removeEventListener('pointermove', onWaitMove);
            window.removeEventListener('pointerup', onWaitUp);
            window.removeEventListener('pointercancel', onWaitCancel);
            window.removeEventListener('keydown', onWaitKey);
            window.removeEventListener('blur', onWaitCancel);
          };

          const onWaitMove = (ev: PointerEvent) => {
            if (resolvedGesture) return;
            if ((ev.buttons & 1) === 0) {
              onWaitCancel();
              return;
            }
            const dist = Math.hypot(ev.clientX - downClientX, ev.clientY - downClientY);
            if (dist < 4) return;
            resolvedGesture = true;
            detachWait();

            if (isInActiveMulti) {
              const leadUnit =
                multiAnalysis.units.find(
                  (u) => u.tierIndex === ti && ii >= u.startItemIndex && ii <= u.endItemIndex
                ) ?? multiAnalysis.units[0];
              if (leadUnit) {
                startMultiSyncDrag({
                  band,
                  bandIdx,
                  units: multiAnalysis.units,
                  leadUnit,
                  action: 'move',
                  fromSpec: false,
                  startClientX: downClientX,
                  startClientY: downClientY,
                  initialClientX: ev.clientX,
                  initialClientY: ev.clientY
                });
              }
            } else if (iv.text !== '' && iv.xmax > iv.xmin) {
              setSelection({ kind: 'interval', tierIndex: ti, itemIndex: ii, bandIndex: bandIdx });
              startBlockMoveDrag({
                band,
                bandIdx,
                ti,
                ii,
                iv,
                startClientX: downClientX,
                startClientY: downClientY,
                currentClientX: ev.clientX,
                currentClientY: ev.clientY
              });
            }
          };

          const onWaitUp = () => {
            if (resolvedGesture) return;
            resolvedGesture = true;
            detachWait();
            if (isModGesture) {
              toggleMultiSelectInterval(ti, ii, bandIdx);
            } else {
              // Plain click on a multi-selected interval exits multi-selection and focuses it
              setSelection({ kind: 'interval', tierIndex: ti, itemIndex: ii, bandIndex: bandIdx });
              if (iv.xmax > iv.xmin) {
                setPlayRange({ start: iv.xmin, end: iv.xmax });
                if (!useEditorStore.getState().playing) {
                  setPlaybackTime(iv.xmin, true);
                }
              }
              maybeAutoOpenInspector();
            }
          };

          const onWaitCancel = () => {
            if (resolvedGesture) return;
            resolvedGesture = true;
            detachWait();
          };

          const onWaitKey = (ev: KeyboardEvent) => {
            if (ev.key === 'Escape') {
              ev.preventDefault();
              onWaitCancel();
            }
          };

          activeDragCancelRef.current = onWaitCancel;
          window.addEventListener('pointermove', onWaitMove);
          window.addEventListener('pointerup', onWaitUp);
          window.addEventListener('pointercancel', onWaitCancel);
          window.addEventListener('keydown', onWaitKey);
          window.addEventListener('blur', onWaitCancel);
          return;
        }

        if (mode === 'edit') e.preventDefault();
        setSelection({ kind: 'interval', tierIndex: ti, itemIndex: ii, bandIndex: bandIdx });
        const keepSubPlayRange =
          mode === 'edit' &&
          iv.text === '' &&
          iv.xmax > iv.xmin &&
          Boolean(
            playRange &&
              playRange.end - playRange.start >= 0.001 &&
              iv.xmin <= playRange.start + 1e-6 &&
              iv.xmax >= playRange.end - 1e-6 &&
              (playRange.start > iv.xmin + 1e-4 || playRange.end < iv.xmax - 1e-4)
          );
        if (iv.xmax > iv.xmin && !keepSubPlayRange) {
          setPlayRange({ start: iv.xmin, end: iv.xmax });
          if (!useEditorStore.getState().playing) {
            setPlaybackTime(iv.xmin, true);
          }
        }

        if (mode !== 'edit' || iv.xmax <= iv.xmin) {
          if (mode === 'edit') maybeAutoOpenInspector();
          return;
        }

        const tl = band.tiersLayout[ti];
        if (!tl) return;
        const startClientX = e.clientX;
        const startedWithAlt = e.altKey;
        const initHoverSnap = hoverSnapRef.current;

        if (iv.text === '') {
          // Empty-interval horizontal sweep-create with persistent startSnap + cross-band support
          activeDragCancelRef.current?.();
          let startT: number;
          let startSnapped = false;
          let startSnapLabel = '';

          if (
            !e.altKey &&
            initHoverSnap &&
            initHoverSnap.bandIdx === bandIdx &&
            initHoverSnap.ti === ti &&
            initHoverSnap.time >= iv.xmin - 1e-12 &&
            initHoverSnap.time <= iv.xmax + 1e-12
          ) {
            startT = initHoverSnap.time;
            startSnapped = true;
            startSnapLabel = initHoverSnap.label;
          } else {
            const startHit = resolveSnap({
              tg,
              band,
              pointerX: pt.x,
              coordSpace: getTierScaleInBand(band, ti),
              isAcousticTrack: false,
              minAllowed: iv.xmin,
              maxAllowed: iv.xmax,
              allowEndpoints: true,
              activeTierIndex: ti,
              slotEdges: [iv.xmin, iv.xmax],
              playRange,
              currentTime: currentTimeRef.current,
              showPlayhead: showPlayheadRef.current,
              bypassAlt: e.altKey,
              hiddenTierIndices
            });
            if (startHit) {
              startT = startHit.t;
              startSnapped = true;
              startSnapLabel = startHit.label;
            } else {
              const rawStartT = Math.max(iv.xmin, Math.min(iv.xmax, timeFromTierX(band, ti, pt.x)));
              startT = Math.max(iv.xmin, Math.min(iv.xmax, Number(rawStartT.toFixed(6))));
            }
          }

          let moved = false;
          let prevBodyCursor = '';
          let latestEndT = startT;
          let endSnapped = false;
          let stickyEndTime: number | null = null;
          let latestBandIdx = bandIdx;
          let lastClientX = e.clientX;
          let lastClientY = e.clientY;
          let dragActive = true;
          let moveSeq = 0;
          const createAcousticSnap = beginDragAcousticSnapPeaks(band, startT);
          const zcGate = createZeroCrossingDragGate((cx, cy) => {
            void updateCreateAt(cx, cy);
          });

          const updateCreateAt = async (clientX: number, clientY: number) => {
            const curLayout = layoutRef.current;
            const curPt = svgPointFromEvent({ clientX, clientY });
            const { inputBand, isOriginBand } = resolveSingleEdgeInputBand(
              curLayout,
              curPt.y,
              band,
              iv.xmin,
              iv.xmax,
              false
            );
            const rawEndT = isOriginBand
              ? continuousTimeFromBandX(inputBand, ti, curPt.x, false)
              : timeFromTierX(inputBand, ti, curPt.x);
            let endT = Math.max(iv.xmin, Math.min(iv.xmax, rawEndT));
            const activeBand = resolveBandForTime(curLayout, endT, inputBand);
            const activeTl = activeBand.tiersLayout[ti];
            if (!activeTl) return;
            const activeVi = activeTl.visibleIvs?.find((v) => v.iv.origIdx === ii);
            const laneY0 = activeVi
              ? activeTl.y + (activeTl.laneOffsets?.[activeVi.iv.lane] || 0)
              : activeTl.y;
            const laneY1 = activeVi
              ? laneY0 + (activeTl.laneHeights?.[activeVi.iv.lane] || activeTl.h)
              : activeTl.y + activeTl.h;

            const tierScale = getTierScaleInBand(activeBand, ti);
            let endSnapVisual: EdgeSnapVisual | null = null;
            let exactEnd = false;
            let curEndSnapped = false;
            let seq = 0;

            if (zKeyDownRef.current && analysis) {
              stickyEndTime = null;
              if (zcGate.isInFlight()) {
                zcGate.queueLatest(clientX, clientY);
                return;
              }
              seq = ++moveSeq;
              const zt = await zcGate.run(analysis.sessionId, endT, 0.008);
              if (!dragActive || seq !== moveSeq || zt === null || !Number.isFinite(zt)) return;
              endT = Math.max(iv.xmin, Math.min(iv.xmax, zt));
              curEndSnapped = true;
              endSnapVisual = {
                x: xForTierTime(activeBand, ti, endT),
                linX: activeBand.linearXForTime(endT),
                t: endT,
                label: '已吸附过零'
              };
            } else {
              zcGate.clearPending();
              seq = ++moveSeq;
              const snapPtrX =
                activeBand.bandIndex === inputBand.bandIndex
                  ? curPt.x
                  : xForTierTime(activeBand, ti, endT);
              const hit = resolveSnap({
                tg,
                band: activeBand,
                pointerX: snapPtrX,
                coordSpace: tierScale,
                isAcousticTrack: false,
                minAllowed: iv.xmin,
                maxAllowed: iv.xmax,
                allowEndpoints: true,
                activeTierIndex: ti,
                slotEdges: [iv.xmin, iv.xmax],
                playRange,
                currentTime: currentTimeRef.current,
                showPlayhead: showPlayheadRef.current,
                bypassAlt: altKeyDownRef.current,
                stickyTime: stickyEndTime,
                hiddenTierIndices,
                acousticPeaks: createAcousticSnap.getPeaks()
              });
              if (hit && Math.abs(hit.t - startT) > 1e-9) {
                endT = hit.t;
                stickyEndTime = hit.t;
                exactEnd = true;
                curEndSnapped = true;
                endSnapVisual = snapToEdgeVisual(hit, tierScale);
              } else {
                stickyEndTime = null;
              }
            }

            if (!dragActive || seq !== moveSeq) return;
            if (!exactEnd) {
              endT = Math.max(iv.xmin, Math.min(iv.xmax, Number(endT.toFixed(6))));
            }
            latestEndT = endT;
            endSnapped = curEndSnapped;
            latestBandIdx = activeBand.bandIndex;

            const tStart = Math.min(startT, latestEndT);
            const tEnd = Math.max(startT, latestEndT);
            const endIsRight = latestEndT >= startT;

            const startInActiveBand =
              startT >= activeBand.startT - 1e-9 && startT <= activeBand.endT + 1e-9;
            const liveStartSnapVisual: EdgeSnapVisual | null =
              startSnapped && startInActiveBand
                ? {
                    x: xForTierTime(activeBand, ti, startT),
                    linX: activeBand.linearXForTime(startT),
                    t: startT,
                    label: startSnapLabel
                  }
                : null;

            const leftSnap = endIsRight ? liveStartSnapVisual : endSnapVisual;
            const rightSnap = endIsRight ? endSnapVisual : liveStartSnapVisual;

            const clampedTStart = Math.max(activeBand.startT, Math.min(activeBand.endT, tStart));
            const clampedTEnd = Math.max(activeBand.startT, Math.min(activeBand.endT, tEnd));
            const x0 = xForTierTime(activeBand, ti, clampedTStart);
            const x1 = xForTierTime(activeBand, ti, clampedTEnd);
            const linX0 = leftSnap ? leftSnap.linX : activeBand.linearXForTime(clampedTStart);
            const linX1 = rightSnap ? rightSnap.linX : activeBand.linearXForTime(clampedTEnd);

            setIntervalDragPreview({
              bandIndex: activeBand.bandIndex,
              tierIndex: ti,
              mode: 'create',
              tStart,
              tEnd,
              x0,
              x1,
              linX0,
              linX1,
              y0: laneY0,
              y1: laneY1,
              startSnap: leftSnap,
              endSnap: rightSnap
            });

            if (audioBuffer && showMicroLoupe) {
              setLoupeAnchor({
                centerT: latestEndT,
                anchorX: endIsRight ? x1 : x0,
                anchorTopY: laneY0,
                anchorBottomY: laneY1,
                snapLabel: endSnapVisual?.label ?? null
              });
            }
          };

          const moveRaf = createRafDragCoalescer((cx, cy) => {
            if (dragActive) void updateCreateAt(cx, cy);
          });
          const onMove = (ev: PointerEvent) => {
            if ((ev.buttons & 1) === 0) {
              cleanup(false);
              return;
            }
            lastClientX = ev.clientX;
            lastClientY = ev.clientY;
            altKeyDownRef.current = ev.altKey;
            if (!moved && Math.abs(ev.clientX - startClientX) < 5) return;
            if (!moved) {
              moved = true;
              draggingRef.current = true;
              clearHoverGuide();
              prevBodyCursor = document.body.style.cursor;
              document.body.style.cursor = 'var(--cursor-time-ibeam)';
            }
            moveRaf.schedule(ev.clientX, ev.clientY);
          };

          const onModKey = (ev: KeyboardEvent) => {
            if (ev.type === 'keydown' && ev.key === 'Escape') {
              ev.preventDefault();
              cleanup(false);
              return;
            }
            const curOverrides = useEditorStore.getState().customShortcuts;
            if (
              ev.type === 'keydown'
                ? matchesZeroCrossingHoldDown(ev, true, curOverrides)
                : matchesZeroCrossingHoldUp(ev, curOverrides)
            ) {
              zKeyDownRef.current = ev.type === 'keydown';
              if (moved) void updateCreateAt(lastClientX, lastClientY);
            } else if (ev.key === 'Alt') {
              ev.preventDefault();
              altKeyDownRef.current = ev.type === 'keydown';
              if (moved) void updateCreateAt(lastClientX, lastClientY);
            }
          };

          const cancelSelf = () => cleanup(false);
          activeDragCancelRef.current = cancelSelf;
          const cleanup = (commit: boolean) => {
            if (!dragActive) return;
            dragActive = false;
            moveRaf.cancel();
            if (activeDragCancelRef.current === cancelSelf) {
              activeDragCancelRef.current = null;
            }
            zcGate.cancel();
            createAcousticSnap.cancel();
            draggingRef.current = false;
            if (moved) {
              document.body.style.cursor = prevBodyCursor;
            }
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onCancel);
            window.removeEventListener('keydown', onModKey);
            window.removeEventListener('keyup', onModKey);
            window.removeEventListener('blur', onCancel);
            setIntervalDragPreview(null);
            setLoupeAnchor(null);

            if (commit && !moved) {
              maybeAutoOpenInspector();
              if (startedWithAlt && iv.xmax > iv.xmin) {
                setPlayRange({ start: iv.xmin, end: iv.xmax });
                onStartPlayback(iv.xmin, iv.xmax);
              }
            } else if (commit && moved) {
              let t0 = Math.min(startT, latestEndT);
              let t1 = Math.max(startT, latestEndT);
              // Only flush tiny near-edge residuals when neither side intentionally snapped and Alt is not held
              if (!startSnapped && !endSnapped && !altKeyDownRef.current) {
                const curBand = layoutRef.current.bands[latestBandIdx] ?? band;
                const xIvMin = xForTierTime(curBand, ti, iv.xmin);
                const xIvMax = xForTierTime(curBand, ti, iv.xmax);
                const xT0 = xForTierTime(curBand, ti, t0);
                const xT1 = xForTierTime(curBand, ti, t1);
                if (
                  t0 - iv.xmin < 0.002 ||
                  (iv.xmin >= curBand.startT - 1e-9 && Math.abs(xT0 - xIvMin) < 3)
                ) {
                  t0 = iv.xmin;
                }
                if (
                  iv.xmax - t1 < 0.002 ||
                  (iv.xmax <= curBand.endT + 1e-9 && Math.abs(xIvMax - xT1) < 3)
                ) {
                  t1 = iv.xmax;
                }
              }
              if (t1 - t0 >= 0.001) {
                createIntervalInEmptySlot(ti, ii, t0, t1, latestBandIdx, '划选新建区间');
              }
            }
          };
          const onUp = () => cleanup(true);
          const onCancel = () => cleanup(false);

          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
          window.addEventListener('pointercancel', onCancel);
          window.addEventListener('keydown', onModKey);
          window.addEventListener('keyup', onModKey);
          window.addEventListener('blur', onCancel);
          return;
        }

        // Non-empty interval whole-interval horizontal translation / slide (with empty-neighbor flush & dual-edge snap)
        const prevIv =
          ii > 0 && Math.abs(tier.intervals[ii - 1].xmax - iv.xmin) < 1e-7
            ? tier.intervals[ii - 1]
            : null;
        const nextIv =
          ii + 1 < tier.intervals.length && Math.abs(tier.intervals[ii + 1].xmin - iv.xmax) < 1e-7
            ? tier.intervals[ii + 1]
            : null;
        const prevIsEmpty = Boolean(prevIv && prevIv.text === '');
        const nextIsEmpty = Boolean(nextIv && nextIv.text === '');
        const dur = iv.xmax - iv.xmin;
        const MIN_NEIGHBOR_DUR = 0.001;
        let minXmin = prevIv
          ? prevIsEmpty
            ? prevIv.xmin
            : prevIv.xmin + MIN_NEIGHBOR_DUR
          : iv.xmin > tier.xmin + 1e-9
            ? tier.xmin
            : iv.xmin;
        if (!prevIv && ii > 0 && tier.intervals[ii - 1].xmax <= iv.xmin + 1e-9) {
          minXmin = Math.max(minXmin, tier.intervals[ii - 1].xmax);
        }
        let maxXmax = nextIv
          ? nextIsEmpty
            ? nextIv.xmax
            : nextIv.xmax - MIN_NEIGHBOR_DUR
          : iv.xmax < tier.xmax - 1e-9
            ? tier.xmax
            : iv.xmax;
        if (!nextIv && ii + 1 < tier.intervals.length && tier.intervals[ii + 1].xmin >= iv.xmax - 1e-9) {
          maxXmax = Math.min(maxXmax, tier.intervals[ii + 1].xmin);
        }
        const maxXmin = maxXmax - dur;

        if (maxXmin <= minXmin + 1e-9) {
          maybeAutoOpenInspector();
          if (startedWithAlt && iv.xmax > iv.xmin) {
            setPlayRange({ start: iv.xmin, end: iv.xmax });
            onStartPlayback(iv.xmin, iv.xmax);
          }
          return;
        }

        activeDragCancelRef.current?.();
        const slotEdges: number[] = [];
        if (prevIsEmpty && prevIv) slotEdges.push(prevIv.xmin);
        if (nextIsEmpty && nextIv) slotEdges.push(nextIv.xmax);

        const startDragT = continuousTimeFromBandX(band, ti, pt.x);
        let moved = false;
        let prevBodyCursor = '';
        let latestXmin = iv.xmin;
        let latestXmax = iv.xmax;
        let latestBand = band;
        let latestBandIdx = bandIdx;
        let stickyStartTime: number | null = null;
        let stickyEndTime: number | null = null;
        let lastClientX = e.clientX;
        let lastClientY = e.clientY;
        let dragActive = true;
        let moveSeq = 0;
        const zcGate = createZeroCrossingDragGate((cx, cy) => {
          void updateMoveAt(cx, cy);
        });

        const updateMoveAt = async (clientX: number, clientY: number) => {
          const curLayout = layoutRef.current;
          const curPt = svgPointFromEvent({ clientX, clientY });
          const originBand = curLayout.bands[band.bandIndex] ?? band;
          const dt = continuousTimeFromBandX(originBand, ti, curPt.x) - startDragT;
          const rawNewXmin = Math.max(minXmin, Math.min(maxXmin, iv.xmin + dt));
          const rawNewXmax = rawNewXmin + dur;

          const activeBand = resolveBandForSpan(curLayout, rawNewXmin, rawNewXmax, originBand);
          const activeTl = activeBand.tiersLayout[ti];
          if (!activeTl) return;
          const activeVi = activeTl.visibleIvs?.find((v) => v.iv.origIdx === ii);
          const laneY0 = activeVi
            ? activeTl.y + (activeTl.laneOffsets?.[activeVi.iv.lane] || 0)
            : activeTl.y;
          const laneY1 = activeVi
            ? laneY0 + (activeTl.laneHeights?.[activeVi.iv.lane] || activeTl.h)
            : activeTl.y + activeTl.h;

          const tierScale = getTierScaleInBand(activeBand, ti);

          let newXmin = rawNewXmin;
          let newXmax = rawNewXmax;
          let startSnapVisual: EdgeSnapVisual | null = null;
          let endSnapVisual: EdgeSnapVisual | null = null;
          let snappedStart = false;
          let snappedEnd = false;
          let seq = 0;

          if (zKeyDownRef.current && analysis) {
            stickyStartTime = null;
            stickyEndTime = null;
            if (zcGate.isInFlight()) {
              zcGate.queueLatest(clientX, clientY);
              return;
            }
            seq = ++moveSeq;
            const leadingRight = dt >= 0;
            const targetEdgeT = leadingRight ? rawNewXmax : rawNewXmin;
            const zt = await zcGate.run(analysis.sessionId, targetEdgeT, 0.008);
            if (!dragActive || seq !== moveSeq || zt === null || !Number.isFinite(zt)) return;
            const candidateXmin = leadingRight ? zt - dur : zt;
            newXmin = Math.max(minXmin, Math.min(maxXmin, candidateXmin));
            newXmax = newXmin + dur;
            if (leadingRight) {
              snappedEnd = true;
              endSnapVisual = {
                x: xForTierTime(activeBand, ti, newXmax),
                linX: activeBand.linearXForTime(newXmax),
                t: newXmax,
                label: '已吸附过零'
              };
            } else {
              snappedStart = true;
              startSnapVisual = {
                x: xForTierTime(activeBand, ti, newXmin),
                linX: activeBand.linearXForTime(newXmin),
                t: newXmin,
                label: '已吸附过零'
              };
            }
          } else {
            zcGate.clearPending();
            seq = ++moveSeq;
            const dual = resolveDualEdgeSnap({
              tg,
              band: activeBand,
              rawXmin: rawNewXmin,
              duration: dur,
              coordSpace: tierScale,
              isAcousticTrack: false,
              minXmin,
              maxXmax,
              activeTierIndex: ti,
              excludeStartTime: iv.xmin,
              excludeEndTime: iv.xmax,
              slotEdges,
              playRange,
              currentTime: currentTimeRef.current,
              showPlayhead: showPlayheadRef.current,
              bypassAlt: altKeyDownRef.current,
              stickyStartTime,
              stickyEndTime,
              hiddenTierIndices
            });
            newXmin = dual.newXmin;
            newXmax = dual.newXmax;
            startSnapVisual = snapToEdgeVisual(dual.startSnap, tierScale);
            endSnapVisual = snapToEdgeVisual(dual.endSnap, tierScale);
            snappedStart = Boolean(dual.startSnap);
            snappedEnd = Boolean(dual.endSnap);
            stickyStartTime = dual.startSnap?.t ?? null;
            stickyEndTime = dual.endSnap?.t ?? null;
          }

          if (!dragActive || seq !== moveSeq) return;
          if (!snappedStart && !snappedEnd) {
            newXmin = Math.max(minXmin, Math.min(maxXmin, Number(newXmin.toFixed(6))));
            newXmax = dur >= 1e-5 ? Number((newXmin + dur).toFixed(6)) : newXmin + dur;
            if (newXmax > maxXmax) {
              newXmax = maxXmax;
              newXmin = Math.max(minXmin, newXmax - dur);
            }
          } else if (snappedStart && !snappedEnd) {
            newXmax = dur >= 1e-5 ? Number((newXmin + dur).toFixed(6)) : newXmin + dur;
            if (newXmax > maxXmax) newXmax = maxXmax;
          } else if (snappedEnd && !snappedStart) {
            newXmin = dur >= 1e-5 ? Number((newXmax - dur).toFixed(6)) : newXmax - dur;
            if (newXmin < minXmin) newXmin = minXmin;
          }

          latestXmin = newXmin;
          latestXmax = newXmax;
          latestBand = activeBand;
          latestBandIdx = activeBand.bandIndex;

          const clampedXmin = Math.max(activeBand.startT, Math.min(activeBand.endT, latestXmin));
          const clampedXmax = Math.max(activeBand.startT, Math.min(activeBand.endT, latestXmax));
          const x0 = xForTierTime(activeBand, ti, clampedXmin);
          const x1 = xForTierTime(activeBand, ti, clampedXmax);
          const linX0 = startSnapVisual ? startSnapVisual.linX : activeBand.linearXForTime(clampedXmin);
          const linX1 = endSnapVisual ? endSnapVisual.linX : activeBand.linearXForTime(clampedXmax);

          const compressWarningSide: 'left' | 'right' | null =
            latestXmin < iv.xmin - 1e-6 && prevIv && !prevIsEmpty
              ? 'left'
              : latestXmax > iv.xmax + 1e-6 && nextIv && !nextIsEmpty
                ? 'right'
                : null;

          setIntervalDragPreview({
            bandIndex: activeBand.bandIndex,
            tierIndex: ti,
            mode: 'move',
            tStart: latestXmin,
            tEnd: latestXmax,
            x0,
            x1,
            linX0,
            linX1,
            y0: laneY0,
            y1: laneY1,
            startSnap: startSnapVisual,
            endSnap: endSnapVisual,
            compressWarningSide,
            text: iv.text
          });

          if (audioBuffer && showMicroLoupe) {
            const anchorRight = endSnapVisual && !startSnapVisual ? true : startSnapVisual && !endSnapVisual ? false : dt >= 0;
            const loupeSnapLabel =
              startSnapVisual && endSnapVisual
                ? '双端对齐'
                : (anchorRight ? endSnapVisual?.label : startSnapVisual?.label) ??
                  startSnapVisual?.label ??
                  endSnapVisual?.label ??
                  null;
            setLoupeAnchor({
              centerT: anchorRight ? latestXmax : latestXmin,
              anchorX: anchorRight ? x1 : x0,
              anchorTopY: laneY0,
              anchorBottomY: laneY1,
              snapLabel: loupeSnapLabel
            });
          }
        };

        const moveRaf = createRafDragCoalescer((cx, cy) => {
          if (dragActive) void updateMoveAt(cx, cy);
        });
        const onMove = (ev: PointerEvent) => {
          if ((ev.buttons & 1) === 0) {
            cleanup(false);
            return;
          }
          lastClientX = ev.clientX;
          lastClientY = ev.clientY;
          altKeyDownRef.current = ev.altKey;
          if (!moved && Math.abs(ev.clientX - startClientX) < 5) return;
          if (!moved) {
            moved = true;
            draggingRef.current = true;
            clearHoverGuide();
            prevBodyCursor = document.body.style.cursor;
            document.body.style.cursor = 'grabbing';
          }
          moveRaf.schedule(ev.clientX, ev.clientY);
        };

        const onModKey = (ev: KeyboardEvent) => {
          if (ev.type === 'keydown' && ev.key === 'Escape') {
            ev.preventDefault();
            cleanup(false);
            return;
          }
          const curOverrides = useEditorStore.getState().customShortcuts;
          if (
            ev.type === 'keydown'
              ? matchesZeroCrossingHoldDown(ev, true, curOverrides)
              : matchesZeroCrossingHoldUp(ev, curOverrides)
          ) {
            zKeyDownRef.current = ev.type === 'keydown';
            if (moved) void updateMoveAt(lastClientX, lastClientY);
          } else if (ev.key === 'Alt') {
            ev.preventDefault();
            altKeyDownRef.current = ev.type === 'keydown';
            if (moved) void updateMoveAt(lastClientX, lastClientY);
          }
        };

        const cancelSelf = () => cleanup(false);
        activeDragCancelRef.current = cancelSelf;
        const cleanup = (commit: boolean) => {
          if (!dragActive) return;
          dragActive = false;
          moveRaf.cancel();
          if (activeDragCancelRef.current === cancelSelf) {
            activeDragCancelRef.current = null;
          }
          zcGate.cancel();
          draggingRef.current = false;
          if (moved) {
            document.body.style.cursor = prevBodyCursor;
          }
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          window.removeEventListener('keydown', onModKey);
          window.removeEventListener('keyup', onModKey);
          window.removeEventListener('blur', onCancel);
          setIntervalDragPreview(null);
          setLoupeAnchor(null);

          if (commit && !moved) {
            maybeAutoOpenInspector();
            if (startedWithAlt && iv.xmax > iv.xmin) {
              setPlayRange({ start: iv.xmin, end: iv.xmax });
              onStartPlayback(iv.xmin, iv.xmax);
            }
          } else if (commit && moved && Math.abs(latestXmin - iv.xmin) > 1e-9) {
            const dropPrev = Boolean(prevIsEmpty && prevIv && latestXmin - prevIv.xmin <= 1e-9);
            const dropNext = Boolean(nextIsEmpty && nextIv && nextIv.xmax - latestXmax <= 1e-9);
            const finalXmin = dropPrev && prevIv ? prevIv.xmin : latestXmin;
            const finalXmax = dropNext && nextIv ? nextIv.xmax : latestXmax;

            captureDragAnchor(latestBand, latestBandIdx, (finalXmin + finalXmax) / 2, ti);
            const nextSel: EditorSelection = {
              kind: 'interval',
              tierIndex: ti,
              itemIndex: dropPrev ? Math.max(0, ii - 1) : ii,
              bandIndex: latestBandIdx
            };
            const tierName = formatTierLabel(tier.name, ti);
            const textHint = iv.text ? formatQuote(iv.text, 8) : '';
            commitTgMutation(
              (_draft, ctx) => {
                const draftTier = ctx.editTier(ti);
                if (!draftTier || draftTier.kind !== 'intervalTier') return false;
                const targetIv = draftTier.intervals[ii];
                if (!targetIv) return false;
                targetIv.xmin = finalXmin;
                targetIv.xmax = finalXmax;
                if (dropNext) {
                  draftTier.intervals.splice(ii + 1, 1);
                } else if (nextIv && draftTier.intervals[ii + 1]) {
                  draftTier.intervals[ii + 1].xmin = finalXmax;
                }
                if (dropPrev) {
                  draftTier.intervals.splice(ii - 1, 1);
                } else if (prevIv && draftTier.intervals[ii - 1]) {
                  draftTier.intervals[ii - 1].xmax = finalXmin;
                }
                ctx.setNextPlayRange({ start: finalXmin, end: finalXmax });
              },
              nextSel,
              {
                type: 'slide-interval',
                title: '平移区间',
                detail: `${tierName}${textHint} · ${formatDeltaTime(finalXmin - iv.xmin)}`,
                icon: 'navHorizontal',
                tierName,
                focusTime: finalXmin
              }
            );
            if (!useEditorStore.getState().playing) {
              setPlaybackTime(finalXmin, true);
            }
          }
        };
        const onUp = () => cleanup(true);
        const onCancel = () => cleanup(false);

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
        window.addEventListener('keydown', onModKey);
        window.addEventListener('keyup', onModKey);
        window.addEventListener('blur', onCancel);
        return;
      }

      if (role === 'tier-header') {
        const ti = parseInt(el.getAttribute('data-tier') || '0', 10);
        setSelection({ kind: 'tier', tierIndex: ti, bandIndex: bandIdx });
        if (mode === 'edit') {
          maybeAutoOpenInspector();
        } else {
          const st = useEditorStore.getState();
          if (st.autoOpenInspectorOnSelect && st.editInspectorMode === 'sidebar') {
            if (!st.sidebarOpen) {
              st.setSidebarTab('inspector');
              st.setSidebarOpen(true);
            } else if (st.sidebarTab === 'tiers') {
              st.setSidebarTab('inspector');
            }
          }
        }
        return;
      }

      if (role === 'spine-tick') {
        const t = parseFloat(el.getAttribute('data-time') || '0');
        if (mode === 'edit') {
          setSelection({ kind: 'spine', time: t, bandIndex: bandIdx });
          maybeAutoOpenInspector();
        } else {
          setPlayRange(null);
          setPlaybackTime(t, true);
        }
        return;
      }

      if (role === 'texttier-wire' && mode === 'edit' && band) {
        e.preventDefault();
        const ti = parseInt(el.getAttribute('data-tier') || '0', 10);
        const tier = tg.tiers[ti];
        if (!tier || tier.kind !== 'textTier') return;
        const hs = hoverSnapRef.current;
        let snapT: number | null = null;
        if (!e.altKey && hs && hs.bandIdx === bandIdx && hs.ti === ti) {
          snapT = hs.time;
        } else {
          const hit = resolveSnap({
            tg,
            band,
            pointerX: pt.x,
            coordSpace: getTierScaleInBand(band, ti),
            isAcousticTrack: false,
            minAllowed: Math.max(tier.xmin, band.startT),
            maxAllowed: Math.min(tier.xmax, band.endT),
            allowEndpoints: true,
            activeTierIndex: ti,
            playRange,
            currentTime: currentTimeRef.current,
            showPlayhead: showPlayheadRef.current,
            bypassAlt: e.altKey,
            hiddenTierIndices
          });
          if (hit) snapT = hit.t;
        }
        const targetT = snapT !== null ? snapT : timeFromTierX(band, ti, pt.x);
        const idx = addPointAt(ti, targetT, { exact: snapT !== null });
        if (idx !== null) {
          maybeAutoOpenInspector();
          pendingInlineOpenRef.current = { kind: 'point', tierIndex: ti, itemIndex: idx };
        }
        return;
      }

      if ((role === 'linear-bar' || role === 'spec-area') && band) {
        e.preventDefault();
        // In edit mode, only boundaries belonging to the current selection / multi-selection
        // can be grabbed directly on the spectrogram; unselected areas always drag-select audio.
        if (role === 'spec-area' && mode === 'edit') {
          const hit = findNearbySelectedSpecBoundary(
            tg,
            selection,
            multiSelection,
            band,
            pt.x,
            hiddenTierIndices
          );
          if (hit) {
            if (multiAnalysis.count >= 2) {
              const multiBnd = resolveMultiBoundaryAction(
                multiAnalysis.units,
                hit.tierIndex,
                hit.time
              );
              if (multiBnd) {
                startMultiSyncDrag({
                  band,
                  bandIdx,
                  units: multiAnalysis.units,
                  leadUnit: multiBnd.unit,
                  action: multiBnd.side === 'left' ? 'left-edge' : 'right-edge',
                  fromSpec: true,
                  startClientX: e.clientX,
                  startClientY: e.clientY
                });
                return;
              }
            }
            if (e.ctrlKey || e.metaKey) {
              const resolved = resolveBlockForBoundaryDrag(
                tg,
                hit.tierIndex,
                hit.time,
                selection,
                hiddenTierIndices
              );
              if (resolved) {
                startBlockResizeDrag({
                  band,
                  bandIdx,
                  block: resolved.block,
                  side: resolved.side,
                  fromSpec: true,
                  startClientX: e.clientX,
                  startClientY: e.clientY
                });
                return;
              }
            }
            startBoundaryDrag({
              band,
              bandIdx,
              ti: hit.tierIndex,
              origTime: hit.time,
              shared: hit.isSpine || e.shiftKey,
              fromSpec: true,
              startClientX: e.clientX,
              startClientY: e.clientY
            });
            return;
          }
        }

        activeDragCancelRef.current?.();
        clearHoverGuide();
        draggingRef.current = true;
        const prevBodyCursor = document.body.style.cursor;
        document.body.style.cursor = 'var(--cursor-time-ibeam)';

        const startSnap = resolveSnap({
          tg,
          band,
          pointerX: pt.x,
          fromSpec: true,
          minAllowed: tg.xmin,
          maxAllowed: tg.xmax,
          allowEndpoints: true,
          currentTime: currentTimeRef.current,
          showPlayhead: showPlayheadRef.current,
          bypassAlt: e.altKey,
          hiddenTierIndices
        });
        const t0 = startSnap
          ? startSnap.t
          : Math.max(tg.xmin, Math.min(tg.xmax, timeFromLinearX(band, pt.x)));

        // Non-drag single-pointer click-start / click-end playback range mode
        if (rangeMarkModeRef.current) {
          draggingRef.current = false;
          document.body.style.cursor = prevBodyCursor;
          const anchor = rangeMarkAnchorRef.current;
          if (anchor === null) {
            setRangeMarkAnchor(t0);
            setPlaybackTime(t0, true);
            announceLive(`已标记播放区间起点 ${t0.toFixed(3)} 秒，请点击终点`, { immediate: true });
            showToast(`区间起点 ${t0.toFixed(3)} s · 请单击终点`);
          } else {
            const a = Math.min(anchor, t0);
            const b = Math.max(anchor, t0);
            if (b - a < 0.001) {
              setRangeMarkAnchor(t0);
              setPlaybackTime(t0, true);
              announceLive('起点与终点重合，请点击其他位置作为终点', { immediate: true });
            } else {
              setPlayRange({ start: a, end: b });
              setPlaybackTime(a, true);
              setRangeMarkAnchor(null);
              setRangeMarkMode(false);
            }
          }
          return;
        }
        const startClientX = e.clientX;
        let dragged = false;
        let latestT = t0;
        let stickyEndTime: number | null = null;
        let sweepActive = true;

        if (!(mode === 'edit' && selection?.kind === 'tier')) {
          setSelection(null);
        }
        setPlaybackTime(t0, true);

        const onMove = (ev: PointerEvent) => {
          if (!sweepActive) return;
          if ((ev.buttons & 1) === 0) {
            cleanupSweep(false);
            return;
          }
          if (!dragged && Math.abs(ev.clientX - startClientX) < 4) return;
          dragged = true;
          const curPt = svgPointFromEvent(ev);
          const activeBand = resolveBandAtY(layoutRef.current, curPt.y, band);
          const endSnap = resolveSnap({
            tg,
            band: activeBand,
            pointerX: curPt.x,
            fromSpec: true,
            minAllowed: tg.xmin,
            maxAllowed: tg.xmax,
            allowEndpoints: true,
            currentTime: currentTimeRef.current,
            showPlayhead: showPlayheadRef.current,
            bypassAlt: ev.altKey,
            stickyTime: stickyEndTime,
            hiddenTierIndices
          });
          stickyEndTime = endSnap?.t ?? null;
          const t1 = endSnap
            ? endSnap.t
            : Math.max(tg.xmin, Math.min(tg.xmax, timeFromLinearX(activeBand, curPt.x)));
          latestT = t1;
          const a = Math.min(t0, t1);
          const b = Math.max(t0, t1);
          if (b - a >= 0.001) {
            setPlayRange({ start: a, end: b });
            setPlaybackTime(a, true);
          }
        };

        const cancelSweepSelf = () => cleanupSweep(false);
        activeDragCancelRef.current = cancelSweepSelf;
        const cleanupSweep = (commit: boolean) => {
          if (!sweepActive) return;
          sweepActive = false;
          if (activeDragCancelRef.current === cancelSweepSelf) {
            activeDragCancelRef.current = null;
          }
          draggingRef.current = false;
          document.body.style.cursor = prevBodyCursor;
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          window.removeEventListener('keydown', onKey);
          window.removeEventListener('blur', onCancel);
          if (!commit || !dragged || Math.abs(latestT - t0) < 0.001) {
            setPlayRange(null);
            setPlaybackTime(t0, true);
          } else {
            const a = Math.min(t0, latestT);
            const b = Math.max(t0, latestT);
            setPlayRange({ start: a, end: b });
            setPlaybackTime(a, true);
          }
        };
        const onUp = () => cleanupSweep(true);
        const onCancel = () => cleanupSweep(false);
        const onKey = (ev: KeyboardEvent) => {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            cleanupSweep(false);
          }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
        window.addEventListener('keydown', onKey);
        window.addEventListener('blur', onCancel);
      }
    };

    const handleSvgDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
      if (spacePanRef.current.held || styleBrush) {
        e.preventDefault();
        return;
      }
      const el = (e.target as Element).closest('[data-role]');
      if (!el) return;
      const role = el.getAttribute('data-role');
      const ti = parseInt(el.getAttribute('data-tier') || '0', 10);
      const idx = parseInt(el.getAttribute('data-idx') || '0', 10);

      if (role === 'linear-bar' || role === 'spec-area') {
        const bandIdx = parseInt(el.getAttribute('data-band') || '0', 10);
        const band = layout.bands[bandIdx];
        if (!band) return;
        const pt = svgPointFromEvent(e);
        const fullBounds = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration);
        const t = Math.max(fullBounds.min, Math.min(fullBounds.max, timeFromLinearX(band, pt.x)));
        if (playRange && t >= playRange.start && t <= playRange.end) {
          onStartPlayback(playRange.start, playRange.end, playRange.start);
        } else {
          setPlayRange(null);
          if (fullBounds.max > t) {
            onStartPlayback(t, fullBounds.max, fullBounds.min);
          }
        }
        return;
      }

      if (mode === 'read') {
        if (role === 'interval') {
          const iv = tg.tiers[ti]?.intervals[idx];
          if (iv && iv.xmax > iv.xmin) {
            setPlayRange({ start: iv.xmin, end: iv.xmax });
            onStartPlayback(iv.xmin, iv.xmax);
          }
        } else if (role === 'point') {
          const pt = tg.tiers[ti]?.points[idx];
          if (pt) {
            setPlayRange(null);
            const fullBounds = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration);
            if (fullBounds.max > pt.number) {
              onStartPlayback(pt.number, fullBounds.max, fullBounds.min);
            }
          }
        }
        return;
      }

      if (role === 'interval') openInline({ kind: 'interval', tierIndex: ti, itemIndex: idx });
      else if (role === 'point') openInline({ kind: 'point', tierIndex: ti, itemIndex: idx });
      else if (role === 'tier-header') openInline({ kind: 'tier-name', tierIndex: ti });
    };

    const handleContextMenu = (e: React.MouseEvent<SVGSVGElement>) => {
      if (draggingRef.current) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      if (spacePanRef.current.held) return;
      if (inlineTarget) closeInline(true);
      const pt = svgPointFromEvent(e);
      const target = (e.target as Element).closest('[data-role]');
      const isEdit = mode === 'edit';
      const hint = (id: string): string | undefined =>
        getEffectiveShortcutHint(id, customShortcuts) || undefined;
      const items: ContextMenuItem[] = [];

      if (target) {
        const role = target.getAttribute('data-role');
        const bandIdx = parseInt(target.getAttribute('data-band') || '0', 10);
        const band = layout.bands[bandIdx];

        if ((role === 'spec-area' || role === 'linear-bar') && band) {
          const clickT = Math.max(tg.xmin, Math.min(tg.xmax, timeFromLinearX(band, pt.x)));
          const hasRange = Boolean(playRange && playRange.end - playRange.start >= 0.001);
          const targetTi = getTargetIntervalTierIndex(
            tg,
            selection,
            lastActiveTierIndex,
            hiddenTierIndices,
            band.finestIntervalTierIdx
          );
          if (hasRange && playRange) {
            items.push(
              {
                label: '播放选区',
                icon: 'play',
                shortcut: hint('replay-selection'),
                action: () => onStartPlayback(playRange.start, playRange.end)
              },
              {
                label: '循环播放',
                icon: 'loop',
                shortcut: hint('loop-toggle'),
                action: () => {
                  setLoop(true);
                  onStartPlayback(playRange.start, playRange.end);
                }
              }
            );
          } else {
            items.push({
              label: `从此处播放 (${clickT.toFixed(3)} s)`,
              icon: 'play',
              action: () => {
                setPlayRange(null);
                const fullBounds = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration);
                if (fullBounds.max > clickT) {
                  onStartPlayback(clickT, fullBounds.max, fullBounds.min);
                }
              }
            });
          }
          items.push({ divider: true });
          if (isEdit) {
            items.push({
              label: '按当前框选创建区间',
              icon: 'createFromRange',
              shortcut: hint('create-from-playrange'),
              disabled: !hasRange || targetTi < 0,
              action: () => {
                if (targetTi >= 0) createIntervalFromPlayRange(targetTi, bandIdx);
              }
            });
            if (hasRange && playRange) {
              const remapAnchor = resolveRemapAnchor(playRange);
              const differsFromRange = Boolean(
                remapAnchor &&
                  (Math.abs(remapAnchor.xmin - playRange.start) > 1e-4 ||
                    Math.abs(remapAnchor.xmax - playRange.end) > 1e-4)
              );
              if (remapAnchor && differsFromRange) {
                const shortLabel =
                  remapAnchor.text.length > 10
                    ? `${remapAnchor.text.slice(0, 10)}…`
                    : remapAnchor.text;
                items.push({
                  label: `将「${shortLabel}」跨层重映射到此选区`,
                  icon: 'nudgeShared',
                  shortcut: hint('remap-block-to-playrange'),
                  action: () =>
                    remapBlockToPlayRange(remapAnchor.tierIndex, remapAnchor.itemIndex, bandIdx)
                });
              }
            }
          }
          items.push(
            {
              label: '局部放大到此段',
              icon: 'zoomIn',
              shortcut: hint('zoom-focus'),
              disabled: !hasRange,
              action: () => {
                if (playRange) setViewDomain({ min: playRange.start, max: playRange.end });
              }
            },
            {
              label: '恢复全长',
              icon: 'zoomReset',
              shortcut: hint('zoom-reset'),
              disabled: !viewDomain,
              action: () => setViewDomain(null)
            },
            { divider: true },
            ...(onOpenVad
              ? [
                  {
                    label: hasRange && playRange
                      ? '在选区内检测语音 (VAD)…'
                      : '全录音语音检测 (VAD)…',
                    icon: 'vadDetect' as IconName,
                    shortcut: hint('toggle-vad-panel'),
                    action: () =>
                      hasRange && playRange
                        ? onOpenVad({ scopeMode: 'range', range: playRange })
                        : onOpenVad({ scopeMode: 'all' })
                  },
                  { divider: true } as ContextMenuItem
                ]
              : []),
            {
              label: '导出此段插图…',
              icon: 'export',
              action: () => openExportModal(hasRange ? 'selection' : 'view')
            }
          );
        } else if (role === 'interval') {
          const ti = parseInt(target.getAttribute('data-tier') || '0', 10);
          const ii = parseInt(target.getAttribute('data-idx') || '0', 10);
          const tier = tg.tiers[ti];
          const iv = tier?.intervals[ii];
          if (iv && isEdit && multiAnalysis.count >= 2 && isIntervalInMultiSelection(multiAnalysis.items, ti, ii)) {
            const caps = multiAnalysis.capabilities;
            if (caps.canMerge) {
              items.push({
                label: `合并所选区间 (${multiAnalysis.count} 段)`,
                icon: 'mergeRight',
                shortcut: hint('merge-right'),
                action: () => mergeMultiSelection()
              });
            }
            if (multiAnalysis.topology === 'single-tier-contiguous' && audioBuffer) {
              items.push({
                label: '重新按声音对齐',
                title: '仅对选中的这几段重新按声音对齐边界，不影响前后区间',
                icon: 'splitEqual',
                action: () => void runRealignContiguousSelection()
              });
            }
            if (caps.canAlignBounds) {
              items.push(
                {
                  label: '对齐左右边界至主选区间',
                  icon: 'nudgeShared',
                  action: () => alignMultiSelectionBounds('to-primary')
                },
                {
                  label: '对齐左右边界至合并范围',
                  icon: 'nudgeShared',
                  action: () => alignMultiSelectionBounds('to-envelope')
                }
              );
            }
            if (caps.canRemapToPlayRange && playRange) {
              items.push({
                label: `将所选重映射到当前选区 (${playRange.start.toFixed(2)}–${playRange.end.toFixed(2)}s)`,
                icon: 'nudgeShared',
                shortcut: hint('remap-block-to-playrange'),
                action: () => alignMultiSelectionBounds('to-range', playRange)
              });
            }
            if (caps.canClearText) {
              items.push({
                label: `批量清空文本 (${multiAnalysis.nonEmptyCount} 项)`,
                icon: 'clear',
                shortcut: 'Del',
                action: () => clearMultiSelectionText()
              });
            }
            if (items.length > 0) items.push({ divider: true });
            items.push({
              label: `取消复选 (当前已选 ${multiAnalysis.count} 项)`,
              icon: 'CloseIcon',
              shortcut: 'Esc',
              action: () => clearMultiSelection()
            });
          } else if (iv) {
            setSelection({ kind: 'interval', tierIndex: ti, itemIndex: ii, bandIndex: bandIdx });
            if (isEdit) {
              const splitSnap =
                band && iv.xmax > iv.xmin
                  ? resolveSnap({
                      tg,
                      band,
                      pointerX: pt.x,
                      coordSpace: getTierScaleInBand(band, ti),
                      isAcousticTrack: false,
                      minAllowed: iv.xmin,
                      maxAllowed: iv.xmax,
                      allowEndpoints: false,
                      activeTierIndex: ti,
                      playRange,
                      currentTime: currentTimeRef.current,
                      showPlayhead: showPlayheadRef.current,
                      bypassAlt: false,
                      hiddenTierIndices
                    })
                  : null;
              const splitTargetT = splitSnap
                ? splitSnap.t
                : band
                  ? Number(timeFromTierX(band, ti, pt.x).toFixed(6))
                  : NaN;
              const canCreateFromRange = Boolean(
                iv.text === '' &&
                  iv.xmax > iv.xmin &&
                  playRange &&
                  playRange.end - playRange.start >= 0.001 &&
                  iv.xmin <= playRange.start + 1e-6 &&
                  iv.xmax >= playRange.end - 1e-6
              );
              if (canCreateFromRange) {
                items.push({
                  label: '按当前框选创建区间',
                  icon: 'createFromRange',
                  shortcut: hint('create-from-playrange'),
                  action: () => createIntervalFromPlayRange(ti, bandIdx)
                });
              }
              const canRemapToRange = Boolean(
                iv.text !== '' &&
                  iv.xmax > iv.xmin &&
                  playRange &&
                  playRange.end - playRange.start >= 0.001 &&
                  (Math.abs(playRange.start - iv.xmin) > 1e-4 ||
                    Math.abs(playRange.end - iv.xmax) > 1e-4)
              );
              if (canRemapToRange && playRange) {
                items.push({
                  label: `跨层重映射到当前选区 (${playRange.start.toFixed(2)}–${playRange.end.toFixed(2)}s)`,
                  icon: 'nudgeShared',
                  shortcut: hint('remap-block-to-playrange'),
                  action: () => remapBlockToPlayRange(ti, ii, bandIdx)
                });
              }

              const otherIntervalTiers = tg.tiers
                .map((t, idx) => ({ t, idx }))
                .filter(({ t, idx }) => idx !== ti && t.kind === 'intervalTier');

              const copySpanChildren: ContextMenuItem[] = [];
              otherIntervalTiers.forEach(({ t, idx: targetTi }, pos) => {
                const tierLabel = `${t.displayNum ?? targetTi + 1}. ${t.name || '未命名'}`;
                if (pos > 0) copySpanChildren.push({ divider: true });
                copySpanChildren.push(
                  {
                    label: tierLabel,
                    badge: '含文本',
                    action: () => copyIntervalSpanToTier(ti, ii, targetTi, true)
                  },
                  {
                    label: tierLabel,
                    badge: '仅边界',
                    action: () => copyIntervalSpanToTier(ti, ii, targetTi, false)
                  }
                );
              });

              const decodedIvText = decodeTrigraphGlossSync(iv.text);
              const splitSourceText = resolveSplitSourceText(iv.text, decodedIvText).text;
              const splitCharCount = splitTextIntoChars(splitSourceText).length;
              const splitWordCount = splitTextByDelimiter(splitSourceText, {
                preset: 'whitespace'
              }).length;
              const peerTexts = collectPeerTexts(tier.intervals, ii, 20);
              const smartPlan = inferSmartSplit(iv.text, decodedIvText, {
                tierName: tier.name,
                peerTexts,
                hasAudio: Boolean(audioBuffer)
              });

              items.push(
                { label: '编辑文本', icon: 'edit', shortcut: '双击', action: () => openInline({ kind: 'interval', tierIndex: ti, itemIndex: ii }) },
                {
                  label: splitSnap ? `在此处切分（${splitSnap.label}）` : '在此处切分',
                  icon: 'split',
                  disabled: !(splitTargetT > iv.xmin && splitTargetT < iv.xmax),
                  action: () => splitInterval(ti, ii, splitTargetT, { exact: Boolean(splitSnap) })
                },
                { label: '从正中切分', icon: 'split', shortcut: hint('split-mid'), disabled: iv.xmax <= iv.xmin, action: () => splitInterval(ti, ii) },
                ...(onOpenVad && iv.xmax > iv.xmin && (iv.text.trim() === '' || iv.xmax - iv.xmin >= 0.4)
                  ? [
                      {
                        label: '区间内语音检测 (VAD)…',
                        icon: 'vadDetect' as IconName,
                        action: () =>
                          onOpenVad({
                            scopeMode: 'interval',
                            writeMode: 'split-interval',
                            tierIndex: ti,
                            itemIndex: ii
                          })
                      }
                    ]
                  : []),
                ...(smartPlan.primary
                  ? [
                      {
                        label: smartPlan.primary.menuLabel,
                        icon: 'splitEqual' as IconName,
                        disabled: iv.xmax <= iv.xmin,
                        action: () =>
                          void runSmartSplit(
                            ti,
                            ii,
                            iv,
                            smartPlan.primary!,
                            smartPlan.alternatives,
                            smartSplitUseAcoustic
                          )
                      }
                    ]
                  : []),
                {
                  label: '等分该区间',
                  icon: 'splitEqual',
                  disabled: iv.xmax <= iv.xmin,
                  children: [
                    {
                      label: '等分为 2 段',
                      action: () => splitIntervalEqualN(ti, ii, 2)
                    },
                    {
                      label: '等分为 3 段',
                      action: () => splitIntervalEqualN(ti, ii, 3)
                    },
                    {
                      label: '等分为 4 段',
                      action: () => splitIntervalEqualN(ti, ii, 4)
                    },
                    { divider: true },
                    {
                      label: splitCharCount >= 2 ? `按字数等分（${splitCharCount} 段）` : '按字数等分',
                      disabled: iv.xmax <= iv.xmin || splitCharCount < 2,
                      action: () => splitIntervalByChars(ti, ii)
                    },
                    {
                      label:
                        splitWordCount >= 2 ? `按空格分词等分（${splitWordCount} 段）` : '按空格分词等分',
                      disabled: iv.xmax <= iv.xmin || splitWordCount < 2,
                      action: () => splitIntervalByDelimiter(ti, ii, { preset: 'whitespace' })
                    },
                    { divider: true },
                    {
                      label: '自定义等分…',
                      action: () => {
                        setSplitEqualDialog({
                          tierIndex: ti,
                          itemIndex: ii,
                          tierName: tier.name || `层 ${ti + 1}`,
                          text: iv.text,
                          xmin: iv.xmin,
                          xmax: iv.xmax,
                          peerTexts
                        });
                      }
                    }
                  ]
                },
                { divider: true },
                { label: '向左合并', icon: 'mergeLeft', shortcut: hint('merge-left'), disabled: ii === 0, action: () => mergeIntervalWith(ti, ii, -1) },
                { label: '向右合并', icon: 'mergeRight', shortcut: hint('merge-right'), disabled: ii >= tier.intervals.length - 1, action: () => mergeIntervalWith(ti, ii, 1) },
                { divider: true },
                {
                  label: '合并文字并前移',
                  title: '将右格文字并入当前格，后续文字依次前移，不改边界时间',
                  icon: 'mergeRight',
                  shortcut: hint('edit.absorbRightTextAndShift'),
                  disabled:
                    ii + 1 >= tier.intervals.length ||
                    tier.intervals[ii + 1].text.trim().length === 0,
                  action: () => {
                    absorbRightTextAndShift(ti, ii);
                  }
                },
                {
                  label: '文字整体后移',
                  title: '空出当前格，后续文字依次右移一格，不改边界时间',
                  icon: 'navHorizontal',
                  shortcut: hint('edit.shiftTextRightFrom'),
                  disabled: iv.text.trim().length === 0 || ii >= tier.intervals.length - 1,
                  action: () => {
                    shiftTextRightFrom(ti, ii);
                  }
                },
                { divider: true },
                ...(otherIntervalTiers.length > 0
                  ? [
                      {
                        label: '复制到层',
                        icon: 'projectToTier' as IconName,
                        disabled: iv.xmax <= iv.xmin,
                        children: copySpanChildren
                      }
                    ]
                  : []),
                {
                  label: '清空文本',
                  icon: 'clear',
                  shortcut: 'Del',
                  disabled: iv.text === '',
                  action: () => {
                    const tierName = formatTierLabel(tier.name, ti);
                    const oldText = iv.text;
                    commitTgMutation(
                      (_d, ctx) => {
                        const dTier = ctx.editTier(ti);
                        const target = dTier?.intervals[ii];
                        if (!target || target.text === '') return false;
                        target.text = '';
                      },
                      { kind: 'interval', tierIndex: ti, itemIndex: ii, bandIndex: bandIdx },
                      {
                        type: 'clear-interval-text',
                        title: '清空区间文本',
                        detail: `${tierName} · 原${formatQuote(oldText)}`,
                        icon: 'clear',
                        tierName,
                        focusTime: iv.xmin
                      }
                    );
                  }
                },
                { divider: true }
              );
            }
            const isZoomedHere = Boolean(
              viewDomain && Math.abs(viewDomain.min - iv.xmin) < 1e-4 && Math.abs(viewDomain.max - iv.xmax) < 1e-4
            );
            items.push(
              {
                label: '播放该区间',
                icon: 'play',
                shortcut: hint('replay-selection'),
                disabled: iv.xmax <= iv.xmin,
                action: () => {
                  setPlayRange({ start: iv.xmin, end: iv.xmax });
                  onStartPlayback(iv.xmin, iv.xmax);
                }
              },
              {
                label: '带语境播放 (±250 ms)',
                icon: 'playContext',
                shortcut: hint('replay-context'),
                disabled: iv.xmax <= iv.xmin,
                action: () => {
                  const s = Math.max(tg.xmin, iv.xmin - 0.25);
                  const en = Math.min(tg.xmax, iv.xmax + 0.25);
                  if (en > s) onStartPlayback(s, en);
                }
              },
              {
                label: '循环播放该区间',
                icon: 'loop',
                disabled: iv.xmax <= iv.xmin,
                action: () => {
                  setLoop(true);
                  setPlayRange({ start: iv.xmin, end: iv.xmax });
                  onStartPlayback(iv.xmin, iv.xmax);
                }
              },
              isZoomedHere
                ? { label: '显示全长视图', icon: 'zoomReset', shortcut: hint('zoom-focus'), action: () => setViewDomain(null) }
                : { label: '放大查看该区间', icon: 'zoomIn', shortcut: hint('zoom-focus'), disabled: iv.xmax <= iv.xmin, action: () => setViewDomain({ min: iv.xmin, max: iv.xmax }) },
              { divider: true },
              { label: '复制文本', icon: 'copy', shortcut: formatKeyCombo('Mod+C'), disabled: iv.text === '', action: () => copyText(iv.text, '区间文本') },
              {
                label: '复制起止时间',
                icon: 'copyTime',
                shortcut: formatKeyCombo('Mod+Shift+C'),
                action: () => copyText(`${formatPraatDouble(iv.xmin)}\t${formatPraatDouble(iv.xmax)}`, '起止时间')
              }
            );
            if (!isEdit) items.push({ divider: true }, { label: '切换到编辑模式', icon: 'edit', shortcut: hint('mode-toggle'), action: () => setMode('edit') });
          }
        } else if (role === 'point') {
          const ti = parseInt(target.getAttribute('data-tier') || '0', 10);
          const pi = parseInt(target.getAttribute('data-idx') || '0', 10);
          const p = tg.tiers[ti]?.points[pi];
          if (p) {
            setSelection({ kind: 'point', tierIndex: ti, itemIndex: pi, bandIndex: bandIdx });
            const playPointContext = () => {
              const s = Math.max(tg.xmin, p.number - 0.25);
              const en = Math.min(tg.xmax, p.number + 0.25);
              if (en > s) onStartPlayback(s, en);
            };
            if (isEdit) {
              items.push(
                { label: '编辑标记', icon: 'edit', shortcut: '双击', action: () => openInline({ kind: 'point', tierIndex: ti, itemIndex: pi }) },
                { label: '带语境播放 (±250 ms)', icon: 'playContext', shortcut: hint('replay-context'), action: playPointContext },
                { label: '从此点播放', icon: 'play', action: () => { setPlayRange(null); const fb = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration); if (fb.max > p.number) onStartPlayback(p.number, fb.max, fb.min); } },
                { label: '复制标记文本', icon: 'copy', shortcut: formatKeyCombo('Mod+C'), disabled: p.mark === '', action: () => copyText(p.mark, '标记文本') },
                { label: '复制时间戳', icon: 'copyTime', action: () => copyText(formatPraatDouble(p.number), '时间戳') },
                { divider: true },
                {
                  label: '删除此点',
                  icon: 'trash',
                  shortcut: 'Del',
                  danger: true,
                  action: () => {
                    const tierName = formatTierLabel(tg.tiers[ti]?.name, ti);
                    const ptTime = p.number;
                    const ptMark = p.mark;
                    commitTgMutation(
                      (_d, ctx) => {
                        const dTier = ctx.editTier(ti);
                        if (!dTier || !dTier.points[pi]) return false;
                        dTier.points.splice(pi, 1);
                      },
                      null,
                      {
                        type: 'delete-point',
                        title: '删除标注点',
                        detail: `${tierName} · ${formatTimeSec(ptTime)} ${formatQuote(ptMark)}`,
                        icon: 'trash',
                        tierName,
                        focusTime: ptTime
                      }
                    );
                  }
                }
              );
            } else {
              items.push(
                { label: '带语境播放 (±250 ms)', icon: 'playContext', shortcut: hint('replay-context'), action: playPointContext },
                { label: '从此点播放', icon: 'play', action: () => { setPlayRange(null); const fb = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration); if (fb.max > p.number) onStartPlayback(p.number, fb.max, fb.min); } },
                { label: '复制标记文本', icon: 'copy', disabled: p.mark === '', action: () => copyText(p.mark, '标记文本') },
                { label: '复制时间戳', icon: 'copyTime', action: () => copyText(formatPraatDouble(p.number), '时间戳') },
                { divider: true },
                { label: '切换到编辑模式', icon: 'edit', shortcut: hint('mode-toggle'), action: () => setMode('edit') }
              );
            }
          }
        } else if (role === 'boundary') {
          const ti = parseInt(target.getAttribute('data-tier') || '0', 10);
          const time = parseFloat(target.getAttribute('data-time') || '0');
          if (Number.isFinite(time)) {
            const auditionBoundary = () => {
              const s = Math.max(tg.xmin, time - 0.2);
              const en = Math.min(tg.xmax, time + 0.2);
              if (en > s) onStartPlayback(s, en);
            };
            if (isEdit) {
              setSelection({ kind: 'boundary', tierIndex: ti, time, bandIndex: bandIdx });
              const otherIntervalTiers = tg.tiers
                .map((t, idx) => ({ t, idx }))
                .filter(({ t, idx }) => idx !== ti && t.kind === 'intervalTier');
              items.push(
                { label: '试听跨越边界 (±200 ms)', icon: 'playContext', action: auditionBoundary },
                { label: '从此处播放', icon: 'play', action: () => { setPlayRange(null); const fb = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration); if (fb.max > time) onStartPlayback(time, fb.max, fb.min); } },
                { label: '复制边界时间', icon: 'copyTime', action: () => copyText(formatPraatDouble(time), '边界时间') },
                { divider: true },
                {
                  label: '吸附最近过零点',
                  icon: 'zeroCross',
                  shortcut: hint('snap-zero-crossing'),
                  disabled: !analysis,
                  action: () => void snapTargetToZeroCrossing({ kind: 'boundary', tierIndex: ti, time, bandIndex: bandIdx })
                },
                ...(otherIntervalTiers.length > 0
                  ? [
                      {
                        label: '将边界复制到层',
                        icon: 'projectToTier' as IconName,
                        children: otherIntervalTiers.map(({ t, idx: targetTi }) => ({
                          label: `${t.displayNum ?? targetTi + 1}. ${t.name || '未命名'}`,
                          action: () => projectBoundaryToTier(targetTi, time)
                        }))
                      }
                    ]
                  : []),
                { divider: true },
                {
                  label: '删除边界（合并两侧）',
                  icon: 'delBoundary',
                  shortcut: 'Del',
                  danger: true,
                  disabled:
                    Boolean(tg.tiers[ti]) &&
                    (time <= tg.tiers[ti].xmin + 1e-9 || time >= tg.tiers[ti].xmax - 1e-9),
                  action: () => deleteBoundaryAt(ti, time)
                },
                {
                  label: '删界并后移文字',
                  title: '删除这道边界，但保留左侧文字，把右侧文字顺次右移',
                  icon: 'delBoundary',
                  disabled:
                    Boolean(tg.tiers[ti]) &&
                    (time <= tg.tiers[ti].xmin + 1e-9 || time >= tg.tiers[ti].xmax - 1e-9),
                  action: () => {
                    deleteBoundaryAndPushText(ti, time);
                  }
                },
                {
                  label: '跨层删除对齐边界',
                  icon: 'delBoundaryAll',
                  shortcut: 'Shift+Del',
                  danger: true,
                  disabled: time <= tg.xmin + 1e-9 || time >= tg.xmax - 1e-9,
                  action: () => deleteBoundaryAcrossAllTiers(time)
                }
              );
            } else {
              items.push(
                { label: '试听跨越边界 (±200 ms)', icon: 'playContext', action: auditionBoundary },
                { label: '从此处播放', icon: 'play', action: () => { setPlayRange(null); const fb = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration); if (fb.max > time) onStartPlayback(time, fb.max, fb.min); } },
                { label: '复制边界时间', icon: 'copyTime', action: () => copyText(formatPraatDouble(time), '边界时间') },
                { divider: true },
                { label: '切换到编辑模式', icon: 'edit', shortcut: hint('mode-toggle'), action: () => setMode('edit') }
              );
            }
          }
        } else if (role === 'texttier-wire') {
          const ti = parseInt(target.getAttribute('data-tier') || '0', 10);
          const tier = tg.tiers[ti];
          const wireSnap =
            band && tier && isEdit
              ? resolveSnap({
                  tg,
                  band,
                  pointerX: pt.x,
                  coordSpace: getTierScaleInBand(band, ti),
                  isAcousticTrack: false,
                  minAllowed: Math.max(tier.xmin, band.startT),
                  maxAllowed: Math.min(tier.xmax, band.endT),
                  allowEndpoints: true,
                  activeTierIndex: ti,
                  playRange,
                  currentTime: currentTimeRef.current,
                  showPlayhead: showPlayheadRef.current,
                  bypassAlt: false,
                  hiddenTierIndices
                })
              : null;
          const clickT = wireSnap
            ? wireSnap.t
            : band
              ? Number(timeFromTierX(band, ti, pt.x).toFixed(6))
              : 0;
          if (isEdit) {
            items.push({
              label: wireSnap
                ? `在此处添加标点 (${clickT.toFixed(3)} s · ${wireSnap.label})`
                : `在此处添加标点 (${clickT.toFixed(3)} s)`,
              icon: 'addPointTier',
              action: () => {
                const idx = addPointAt(ti, clickT, { exact: Boolean(wireSnap) });
                if (idx !== null) {
                  maybeAutoOpenInspector();
                  pendingInlineOpenRef.current = { kind: 'point', tierIndex: ti, itemIndex: idx };
                }
              }
            });
          }
          items.push({
            label: '从此处播放',
            icon: 'play',
            action: () => {
              setPlayRange(null);
              const fb = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration);
              if (fb.max > clickT) onStartPlayback(clickT, fb.max, fb.min);
            }
          });
          if (!isEdit) {
            items.push({ divider: true }, { label: '切换到编辑模式', icon: 'edit', shortcut: hint('mode-toggle'), action: () => setMode('edit') });
          }
        } else if (role === 'spine-tick') {
          const t = parseFloat(target.getAttribute('data-time') || '0');
          if (Number.isFinite(t)) {
            if (isEdit) {
              setSelection({ kind: 'spine', time: t, bandIndex: bandIdx });
            }
            items.push(
              { label: `复制时刻 (${formatPraatDouble(t)})`, icon: 'copyTime', action: () => copyText(formatPraatDouble(t), '时间戳') },
              {
                label: '从此精确时刻播放',
                icon: 'play',
                action: () => {
                  setPlayRange(null);
                  const fb = resolveFullPlaybackBounds(tg.xmin, tg.xmax, audioOffset, audioDuration);
                  if (fb.max > t) onStartPlayback(t, fb.max, fb.min);
                }
              }
            );
            if (isEdit) {
              items.push(
                { divider: true },
                {
                  label: '跨层吸附过零点',
                  icon: 'zeroCross',
                  shortcut: hint('snap-zero-crossing'),
                  disabled: !analysis,
                  action: () => void snapTargetToZeroCrossing({ kind: 'spine', time: t, bandIndex: bandIdx })
                },
                {
                  label: '跨层删除对齐边界',
                  icon: 'delBoundaryAll',
                  shortcut: 'Shift+Del',
                  danger: true,
                  action: () => deleteBoundaryAcrossAllTiers(t)
                }
              );
            }
          }
        } else if (role === 'tier-header') {
          const ti = parseInt(target.getAttribute('data-tier') || '0', 10);
          const tier = tg.tiers[ti];
          const curTierScale = band
            ? getTierScaleInBand(band, ti)
            : layout.tierScales[ti] ?? (scaleMode === 'linear' ? 'linear' : 'elastic');
          const tierScaleSubmenu: ContextMenuItem = {
            label: '时间比例',
            icon: 'toggleScale',
            children: [
              {
                label: '线性等比 (1:1)',
                badge: curTierScale === 'linear' ? '当前' : undefined,
                action: () => setTierScaleMode(ti, 'linear')
              },
              {
                label: '自适应双尺',
                badge: curTierScale === 'elastic' ? '当前' : undefined,
                action: () => setTierScaleMode(ti, 'elastic')
              },
              ...(tg.tiers.length >= 2
                ? [
                    { divider: true } as ContextMenuItem,
                    {
                      label: '智能分配全部层级',
                      action: () => applySmartMixedScale()
                    }
                  ]
                : [])
            ]
          };
          if (isEdit && tier) {
            setSelection({ kind: 'tier', tierIndex: ti, bandIndex: bandIdx });
            items.push(
              { label: '重命名层', icon: 'edit', shortcut: '双击', action: () => openInline({ kind: 'tier-name', tierIndex: ti }) },
              tierScaleSubmenu,
              { label: '上移一层', icon: 'up', disabled: ti === 0, action: () => moveTier(ti, -1) },
              { label: '下移一层', icon: 'down', disabled: ti >= tg.tiers.length - 1, action: () => moveTier(ti, 1) },
              { divider: true },
              { label: '在上方插入区间层', icon: 'addIntervalTier', action: () => insertTierAt(ti, 'intervalTier') },
              { label: '在下方插入区间层', icon: 'addIntervalTier', action: () => insertTierAt(ti + 1, 'intervalTier') },
              { label: '在下方插入点层', icon: 'addPointTier', action: () => insertTierAt(ti + 1, 'textTier') },
              ...(activeCorpusItemCount > 1 && onBatchInsertCorpusTier
                ? [
                    {
                      label: '批量增加层（全部词条）',
                      icon: 'addIntervalTier' as IconName,
                      badge: `${activeCorpusItemCount}条`,
                      children: [
                        {
                          label: '在上方插入区间层（全部词条）',
                          icon: 'addIntervalTier' as IconName,
                          action: () =>
                            onBatchInsertCorpusTier({
                              kind: 'intervalTier',
                              position: 'above',
                              anchorTierIndex: ti
                            })
                        },
                        {
                          label: '在下方插入区间层（全部词条）',
                          icon: 'addIntervalTier' as IconName,
                          action: () =>
                            onBatchInsertCorpusTier({
                              kind: 'intervalTier',
                              position: 'below',
                              anchorTierIndex: ti
                            })
                        },
                        {
                          label: '在下方插入点层（全部词条）',
                          icon: 'addPointTier' as IconName,
                          action: () =>
                            onBatchInsertCorpusTier({
                              kind: 'textTier',
                              position: 'below',
                              anchorTierIndex: ti
                            })
                        },
                        { divider: true },
                        {
                          label: '在末尾追加区间层（全部词条）',
                          icon: 'addIntervalTier' as IconName,
                          action: () =>
                            onBatchInsertCorpusTier({
                              kind: 'intervalTier',
                              position: 'end'
                            })
                        },
                        {
                          label: '在末尾追加点层（全部词条）',
                          icon: 'addPointTier' as IconName,
                          action: () =>
                            onBatchInsertCorpusTier({
                              kind: 'textTier',
                              position: 'end'
                            })
                        }
                      ]
                    }
                  ]
                : []),
              { divider: true },
              { label: '复制层级（含文本）', icon: 'duplicateTier', action: () => duplicateTier(ti, { copyText: true }) },
              {
                label: '仅复制边界新建层',
                icon: 'duplicateTier',
                disabled: tier.kind !== 'intervalTier',
                action: () => duplicateTier(ti, { copyText: false })
              },
              {
                label: '从区间派生点层（中点）',
                icon: 'derivePointTier',
                disabled: tier.kind !== 'intervalTier',
                action: () => derivePointTierFromIntervals(ti, 'mid')
              },
              {
                label: '对齐微偏边界 (< 5 ms)',
                icon: 'normalize',
                action: () => {
                  const res = alignMicroBoundaries(ti, 0.005);
                  const fb = formatAlignMicroFeedback(res, tier.name || `第 ${ti + 1} 层`);
                  showToast(fb.message, fb.isError);
                }
              },
              { divider: true },
              { label: '隐藏此层', icon: 'hideTier', action: () => toggleTierVisibility(ti) },
              { label: '清空本层文本', icon: 'clear', action: () => clearTierText(ti) },
              { label: '删除该层', icon: 'trash', shortcut: 'Shift+Del', danger: true, action: () => removeTierWithUndoToast(ti) },
              ...(activeCorpusItemCount > 1 && onBatchDeleteCorpusTier
                ? [
                    {
                      label: '批量删除该层（全部词条）',
                      icon: 'trash' as IconName,
                      badge: `${activeCorpusItemCount}条`,
                      danger: true,
                      disabled: tg.tiers.length <= 1,
                      action: () => onBatchDeleteCorpusTier(ti)
                    }
                  ]
                : [])
            );
          } else if (tier) {
            items.push(
              tierScaleSubmenu,
              { label: '复制层名', icon: 'copy', disabled: !tier.name, action: () => copyText(tier.name, '层名') },
              { label: '隐藏此层', icon: 'hideTier', action: () => toggleTierVisibility(ti) },
              { divider: true },
              {
                label: '切换到编辑模式',
                icon: 'edit',
                shortcut: hint('mode-toggle'),
                action: () => {
                  setMode('edit');
                  setSelection({ kind: 'tier', tierIndex: ti, bandIndex: bandIdx });
                }
              }
            );
          }
        }
      }

      if (items.length === 0) {
        // Let GlobalContextMenu handle blank stage / SVG background right-click
        setCtxMenu(null);
        return;
      }

      (e.nativeEvent as MouseEvent & { __tgCtxHandled?: boolean }).__tgCtxHandled = true;
      window.dispatchEvent(new Event('tg-close-global-ctx'));
      setCtxMenu({ clientX: e.clientX, clientY: e.clientY, items });
    };

    // Cue CSS class calculation
    const focusClass = !selection
      ? 'focus-none'
      : selection.kind === 'point'
        ? 'focus-point'
        : selection.kind === 'tier'
          ? tg.tiers[selection.tierIndex]?.kind === 'textTier'
            ? 'focus-point'
            : 'focus-interval'
          : selection.kind === 'interval' || selection.kind === 'boundary'
            ? 'focus-interval'
            : 'focus-none';

    // Floating Contextual Edit Bar geometry (positioned outside the entire owning Band so it NEVER covers adjacent tiers)
    const showFloatingBar = editInspectorMode === 'floating';
    const selectionAnchor =
      mode === 'edit' &&
      showFloatingBar &&
      selection &&
      !inlineTarget &&
      !pendingAutoEditTarget &&
      !corpusSwitching &&
      !audioLoading &&
      (!hasDragPreview || scrubPreviewing) &&
      !hasIntervalDragPreview
        ? getSelectionAnchor(layout, selection)
        : null;
    const anchorRect = selectionAnchor?.rect ?? null;
    const anchorBand = selectionAnchor?.band ?? null;

    const hasFloatingBarContent = Boolean(selection && anchorRect && anchorBand);

    const floatingSelectionKey = useMemo(() => {
      if (!selection) return 'none';
      if (multiAnalysis.count >= 2 && selection.kind === 'interval') {
        return `multi:${multiAnalysis.count}:${multiAnalysis.envelopeXmin}:${multiAnalysis.envelopeXmax}`;
      }
      if (selection.kind === 'interval' || selection.kind === 'point') {
        return `${selection.kind}:${selection.tierIndex}:${selection.itemIndex}`;
      }
      if (selection.kind === 'boundary') {
        return `boundary:${selection.tierIndex}:${selection.time}`;
      }
      if (selection.kind === 'spine') {
        return `spine:${selection.time}`;
      }
      return `tier:${selection.tierIndex}`;
    }, [selection, multiAnalysis.count, multiAnalysis.envelopeXmin, multiAnalysis.envelopeXmax]);

    const [floatingManualPos, setFloatingManualPos] = useState<{ left: number; top: number } | null>(null);
    const [isFloatingBarDragging, setIsFloatingBarDragging] = useState(false);
    const floatingManualPosRef = useRef(floatingManualPos);
    floatingManualPosRef.current = floatingManualPos;
    const floatingDragCleanupRef = useRef<(() => void) | null>(null);
    const [floatingPos, setFloatingPos] = useState<{ left: number; top: number } | null>(null);
    const floatingPosRef = useRef(floatingPos);
    floatingPosRef.current = floatingPos;
    const lastFloatingAutoRef = useRef<{
      left: number;
      top: number;
      dock: 'below-band' | 'above-band' | 'bottom-dock' | 'top-dock';
      bandIndex: number;
    } | null>(null);

    const clampFloatingPosToStage = useCallback(
      (rawLeft: number, rawTop: number): { left: number; top: number } => {
        const wrapEl = stageWrapRef.current;
        const stageEl = stageRef.current;
        const barEl = floatingBarRef.current;
        if (!wrapEl || !stageEl) {
          return { left: Math.round(rawLeft), top: Math.round(rawTop) };
        }
        const wrapScale = getElementRectScale(wrapEl);
        const wrapRect = wrapEl.getBoundingClientRect();
        const stageRect = stageEl.getBoundingClientRect();
        const barW = barEl ? barEl.offsetWidth : 480;
        const barH = barEl ? barEl.offsetHeight : 60;
        const stageLeft = (stageRect.left - wrapRect.left) / wrapScale + stageEl.clientLeft;
        const stageTop = (stageRect.top - wrapRect.top) / wrapScale + stageEl.clientTop;
        const stageRight = stageLeft + stageEl.clientWidth;
        const stageBottom = stageTop + stageEl.clientHeight;
        const edgePad = 6;
        const minL = stageLeft + edgePad;
        const maxL = Math.max(minL, stageRight - barW - edgePad);
        const minT = stageTop + edgePad;
        const maxT = Math.max(minT, stageBottom - barH - edgePad);
        return {
          left: Math.round(Math.max(minL, Math.min(maxL, rawLeft))),
          top: Math.round(Math.max(minT, Math.min(maxT, rawTop)))
        };
      },
      []
    );

    // Cancel any in-flight drag when selection changes (keep user's pinned custom position)
    useEffect(() => {
      floatingDragCleanupRef.current?.();
      floatingDragCleanupRef.current = null;
      setIsFloatingBarDragging(false);
    }, [floatingSelectionKey]);

    useEffect(() => {
      return () => {
        floatingDragCleanupRef.current?.();
        floatingDragCleanupRef.current = null;
      };
    }, []);

    const handleFloatingBarDragStart = useCallback(
      (e: React.PointerEvent<HTMLElement>) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        floatingDragCleanupRef.current?.();

        const wrapEl = stageWrapRef.current;
        const startClientX = e.clientX;
        const startClientY = e.clientY;
        const basePos = floatingManualPosRef.current ?? floatingPosRef.current ?? { left: 12, top: 12 };
        const originLeft = basePos.left;
        const originTop = basePos.top;
        const prevCursor = document.body.style.cursor;
        const prevSelect = document.body.style.userSelect;
        let moved = false;

        const onMove = (ev: PointerEvent) => {
          if ((ev.buttons & 1) === 0) {
            finish();
            return;
          }
          const z = wrapEl ? getElementRectScale(wrapEl) : 1;
          const dx = (ev.clientX - startClientX) / z;
          const dy = (ev.clientY - startClientY) / z;
          if (!moved) {
            if (Math.hypot(dx, dy) < 2) return;
            moved = true;
            document.body.style.cursor = 'grabbing';
            document.body.style.userSelect = 'none';
            setIsFloatingBarDragging(true);
          }
          setFloatingManualPos(clampFloatingPosToStage(originLeft + dx, originTop + dy));
        };

        const onKey = (ev: KeyboardEvent) => {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            finish();
          }
        };

        const finish = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', finish);
          window.removeEventListener('pointercancel', finish);
          window.removeEventListener('keydown', onKey);
          window.removeEventListener('blur', finish);
          document.body.style.cursor = prevCursor;
          document.body.style.userSelect = prevSelect;
          setIsFloatingBarDragging(false);
          floatingDragCleanupRef.current = null;
        };

        floatingDragCleanupRef.current = finish;
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', finish);
        window.addEventListener('pointercancel', finish);
        window.addEventListener('keydown', onKey);
        window.addEventListener('blur', finish);
      },
      [clampFloatingPosToStage]
    );

    const handleFloatingBarDragReset = useCallback(() => {
      floatingDragCleanupRef.current?.();
      floatingDragCleanupRef.current = null;
      setIsFloatingBarDragging(false);
      lastFloatingAutoRef.current = null;
      setFloatingManualPos(null);
      announceLive('浮动工具栏已恢复默认位置');
    }, [announceLive]);

    const handleFloatingBarNudge = useCallback(
      (dx: number, dy: number) => {
        const basePos =
          floatingManualPosRef.current ?? floatingPosRef.current ?? { left: 12, top: 12 };
        const nextPos = clampFloatingPosToStage(basePos.left + dx, basePos.top + dy);
        setFloatingManualPos(nextPos);
      },
      [clampFloatingPosToStage]
    );

    const handleFloatingBarDock = useCallback(
      (target: FloatingDockTarget) => {
        if (target === 'reset') {
          handleFloatingBarDragReset();
          return;
        }
        const wrapEl = stageWrapRef.current;
        const stageEl = stageRef.current;
        const barEl = floatingBarRef.current;
        if (!wrapEl || !stageEl) return;
        const wrapScale = getElementRectScale(wrapEl);
        const wrapRect = wrapEl.getBoundingClientRect();
        const stageRect = stageEl.getBoundingClientRect();
        const barWidth = barEl ? barEl.offsetWidth : 480;
        const barHeight = barEl ? barEl.offsetHeight : 60;
        const stageLeft = (stageRect.left - wrapRect.left) / wrapScale + stageEl.clientLeft;
        const stageTop = (stageRect.top - wrapRect.top) / wrapScale + stageEl.clientTop;
        const docked = computeFloatingDockPosition({
          target,
          stageLeft,
          stageTop,
          stageWidth: stageEl.clientWidth,
          stageHeight: stageEl.clientHeight,
          barWidth,
          barHeight,
          edgePad: 8
        });
        setFloatingManualPos(clampFloatingPosToStage(docked.left, docked.top));
        announceLive(target === 'top' ? '浮动工具栏已停靠至顶部' : '浮动工具栏已停靠至底部');
      },
      [clampFloatingPosToStage, handleFloatingBarDragReset, announceLive]
    );

    const handleOpenSplitModalFromFloating = useCallback(
      (ti: number, ii: number) => {
        const tier = tg.tiers[ti];
        const iv = tier?.intervals[ii];
        if (!tier || !iv || iv.xmax <= iv.xmin) return;
        setSplitEqualDialog({
          tierIndex: ti,
          itemIndex: ii,
          tierName: tier.name || `层 ${ti + 1}`,
          text: iv.text,
          xmin: iv.xmin,
          xmax: iv.xmax,
          peerTexts: collectPeerTexts(tier.intervals, ii)
        });
      },
      [tg]
    );

    useLayoutEffect(() => {
      if (!anchorRect || !anchorBand || !selection || !hasFloatingBarContent) {
        setFloatingPos(null);
        lastFloatingAutoRef.current = null;
        return;
      }

      const computePos = () => {
        const barEl = floatingBarRef.current;
        const wrapEl = stageWrapRef.current;
        const stageEl = stageRef.current;
        const sheetEl = sheetRef.current;
        if (!wrapEl || !stageEl || !sheetEl) return;

        const barW = barEl ? barEl.offsetWidth : 480;
        const barH = barEl ? barEl.offsetHeight : 60;

        // If user manually dragged the bar, keep it where placed while clamping inside visible stage bounds
        if (floatingManualPosRef.current) {
          const clampedManual = clampFloatingPosToStage(
            floatingManualPosRef.current.left,
            floatingManualPosRef.current.top
          );
          if (
            clampedManual.left !== floatingManualPosRef.current.left ||
            clampedManual.top !== floatingManualPosRef.current.top
          ) {
            setFloatingManualPos(clampedManual);
          }
        }

        const wrapScale = getElementRectScale(wrapEl);
        const sheetScale = getElementRectScale(sheetEl);
        const wrapRect = wrapEl.getBoundingClientRect();
        const stageRect = stageEl.getBoundingClientRect();
        const sheetRect = sheetEl.getBoundingClientRect();

        // Visible stage client area in stageWrapEl-local CSS pixels (excludes scrollbars)
        const stageLeft = (stageRect.left - wrapRect.left) / wrapScale + stageEl.clientLeft;
        const stageTop = (stageRect.top - wrapRect.top) / wrapScale + stageEl.clientTop;
        const stageVisW = stageEl.clientWidth;
        const stageVisH = stageEl.clientHeight;
        const stageRight = stageLeft + stageVisW;
        const stageBottom = stageTop + stageVisH;

        const sidePad = 12;
        const minLeft = stageLeft + sidePad;
        const maxLeft = Math.max(minLeft, stageRight - barW - sidePad);
        const safeTop = Math.max(stageTop + 10, styleBrush ? 44 : 10);
        const safeBottom = Math.max(safeTop + barH, stageBottom - 12);

        const sheetOriginX = sheetRect.left + sheetEl.clientLeft * sheetScale;
        const sheetOriginY = sheetRect.top + sheetEl.clientTop * sheetScale;
        const toWrapX = (sx: number) => (sheetOriginX + sx * sheetScale - wrapRect.left) / wrapScale;
        const toWrapY = (sy: number) => (sheetOriginY + sy * sheetScale - wrapRect.top) / wrapScale;

        const selLeft = toWrapX(anchorRect.x);
        const selRight = toWrapX(anchorRect.x + anchorRect.w);
        const selTop = toWrapY(anchorRect.y);
        const selBottom = toWrapY(anchorRect.y + anchorRect.h);
        const selCenterX = (selLeft + selRight) * 0.5;

        // Measure the currently edited band's vertical bounds (waveform/spectrogram/ruler + all tiers)
        const bandTopSvg = Math.min(
          anchorBand.linearY,
          anchorBand.waveH > 0 ? anchorBand.waveY : anchorBand.linearY,
          anchorBand.tiersTopY
        );
        const isLastBand = anchorBand.bandIndex >= layout.bands.length - 1;
        const nextBand = !isLastBand ? layout.bands[anchorBand.bandIndex + 1] : null;
        const hasEmbeddedLegend = Boolean(layout.legendItems && layout.legendItems.length > 0);
        const bandBottomSvg =
          isLastBand && hasEmbeddedLegend
            ? Math.max(anchorBand.tiersBottomY, layout.height - Math.max(0, layout.padBottom ?? 0))
            : anchorBand.tiersBottomY;

        const bandTopWrap = toWrapY(bandTopSvg);
        const bandBottomWrap = toWrapY(bandBottomSvg);

        const clampX = (x: number) => Math.max(minLeft, Math.min(maxLeft, x));
        const prevAuto = lastFloatingAutoRef.current;

        // Strategy A1: Place directly below the currently edited band (in the inter-row gap or below the last tier)
        // Guarantees 0% occlusion of the active band's waveform, spectrogram, time ruler, and all tiers.
        let belowBandTop: number | null = null;
        {
          let candidateTop = bandBottomWrap + 8;
          if (nextBand) {
            const nextTopSvg = Math.min(
              nextBand.linearY,
              nextBand.waveH > 0 ? nextBand.waveY : nextBand.linearY,
              nextBand.tiersTopY
            );
            const nextTopWrap = toWrapY(nextTopSvg);
            const gap = nextTopWrap - bandBottomWrap;
            if (gap >= barH + 12) {
              candidateTop = bandBottomWrap + Math.min(14, Math.max(8, (gap - barH) * 0.45));
            }
          }
          if (candidateTop >= safeTop && candidateTop + barH <= safeBottom) {
            belowBandTop = candidateTop;
          }
        }

        // Strategy A2: If the active band sits near the bottom of the viewport, place directly above the active band
        let aboveBandTop: number | null = null;
        if (belowBandTop === null) {
          const candidateTop = bandTopWrap - 10 - barH;
          if (candidateTop >= safeTop && candidateTop + barH <= safeBottom) {
            aboveBandTop = candidateTop;
          }
        }

        let dock: 'below-band' | 'above-band' | 'bottom-dock' | 'top-dock';
        let chosenLeft: number;
        let chosenTop: number;

        if (belowBandTop !== null || aboveBandTop !== null) {
          dock = belowBandTop !== null ? 'below-band' : 'above-band';
          chosenTop = belowBandTop !== null ? belowBandTop : aboveBandTop!;
          const idealLeft = clampX(selCenterX - barW / 2);
          if (
            prevAuto &&
            prevAuto.dock === dock &&
            prevAuto.bandIndex === anchorBand.bandIndex
          ) {
            const stableLeft = clampX(prevAuto.left);
            // Anti-jitter deadzone: keep horizontal position steady while browsing nearby intervals in the same row
            if (selCenterX >= stableLeft + 24 && selCenterX <= stableLeft + barW - 24) {
              chosenLeft = stableLeft;
            } else {
              chosenLeft = idealLeft;
            }
          } else {
            chosenLeft = idealLeft;
          }
        } else {
          // Strategy B: Single band exceeds viewport height -> dock cleanly at viewport edge with selection avoidance
          const centerLeft = clampX(stageLeft + (stageVisW - barW) / 2);
          const bottomDockTop = Math.max(safeTop, safeBottom - barH);
          const topDockTop = safeTop;

          const bottomConflicts = selBottom + 16 >= bottomDockTop && selTop <= bottomDockTop + barH + 8;
          const topConflicts = selTop - 16 <= topDockTop + barH && selBottom >= topDockTop - 8;

          const keepTopHysteresis =
            prevAuto?.dock === 'top-dock' && !topConflicts && selBottom + 32 >= bottomDockTop;

          if (keepTopHysteresis) {
            dock = 'top-dock';
            chosenTop = topDockTop;
            chosenLeft = centerLeft;
          } else if (!bottomConflicts) {
            dock = 'bottom-dock';
            chosenTop = bottomDockTop;
            chosenLeft = centerLeft;
          } else if (!topConflicts) {
            dock = 'top-dock';
            chosenTop = topDockTop;
            chosenLeft = centerLeft;
          } else {
            // Very short viewport where both edges overlap the selection: pick less vertical overlap & dodge X
            const overlapLen = (a0: number, a1: number, b0: number, b1: number) =>
              Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
            const topOv = overlapLen(topDockTop, topDockTop + barH, selTop - 8, selBottom + 8);
            const botOv = overlapLen(bottomDockTop, bottomDockTop + barH, selTop - 8, selBottom + 8);
            if (topOv <= botOv) {
              dock = 'top-dock';
              chosenTop = topDockTop;
            } else {
              dock = 'bottom-dock';
              chosenTop = bottomDockTop;
            }
            const rightCand = clampX(selRight + 14);
            const leftCand = clampX(selLeft - barW - 14);
            const xOverlap = (l: number) => overlapLen(l, l + barW, selLeft - 10, selRight + 10);
            chosenLeft = centerLeft;
            let bestXOv = xOverlap(centerLeft);
            for (const cand of [rightCand, leftCand]) {
              const ov = xOverlap(cand);
              if (ov < bestXOv) {
                bestXOv = ov;
                chosenLeft = cand;
              }
            }
          }
        }

        const next = { left: Math.round(chosenLeft), top: Math.round(chosenTop) };
        lastFloatingAutoRef.current = {
          left: next.left,
          top: next.top,
          dock,
          bandIndex: anchorBand.bandIndex
        };
        setFloatingPos((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
      };

      computePos();
      const barEl = floatingBarRef.current;
      const stageEl = stageRef.current;
      const sheetEl = sheetRef.current;
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(computePos) : null;
      if (ro && barEl) ro.observe(barEl);
      if (ro && stageEl) ro.observe(stageEl);
      if (ro && sheetEl) ro.observe(sheetEl);
      if (stageEl) stageEl.addEventListener('scroll', computePos, { passive: true });
      window.addEventListener('resize', computePos, { passive: true });
      return () => {
        ro?.disconnect();
        if (stageEl) stageEl.removeEventListener('scroll', computePos);
        window.removeEventListener('resize', computePos);
      };
    }, [
      anchorRect?.x,
      anchorRect?.y,
      anchorRect?.w,
      anchorRect?.h,
      anchorBand?.bandIndex,
      anchorBand?.linearY,
      anchorBand?.tiersBottomY,
      selection,
      hasFloatingBarContent,
      floatingBarConfig,
      floatingBarDensity,
      layout.bands,
      layout.width,
      layout.height,
      layout.padBottom,
      stageW,
      stageH,
      canvasScale,
      uiScale,
      styleBrush,
      smartSplitBar,
      clampFloatingPosToStage
    ]);

    const showBlankQuickStart = Boolean(
      activeTab?.isBlankPlaceholder && !dismissedBlankTabIds.has(activeTab.id)
    );

    const handleStagePointerDownCapture = (e: React.PointerEvent<HTMLElement>) => {
      if (!spacePanRef.current.held) return;
      if ((e.target as HTMLElement | null)?.closest('.modal-backdrop')) return;
      if (e.button !== 0) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const stageEl = stageRef.current;
      if (!stageEl) return;

      e.preventDefault();
      e.stopPropagation();
      setCtxMenu(null);
      if (inlineTargetRef.current) closeInlineRef.current(true);

      spacePanDragCleanupRef.current?.();

      const pan = spacePanRef.current;
      pan.dragging = true;
      pan.didDrag = true;
      suppressNextStageClickRef.current = true;
      stageEl.classList.add('space-pan-dragging');

      const pointerId = e.pointerId;
      try {
        stageEl.setPointerCapture(pointerId);
      } catch {
        // ignore if pointer capture is unsupported
      }

      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const startScrollLeft = stageEl.scrollLeft;
      const startScrollTop = stageEl.scrollTop;
      const prevBodyCursor = document.body.style.cursor;
      document.body.style.cursor = 'grabbing';

      let active = true;

      const onMove = (ev: PointerEvent) => {
        if (!active) return;
        if ((ev.buttons & 1) === 0) {
          stopDrag();
          return;
        }
        const z = getElementRectScale(stageEl);
        stageEl.scrollLeft = startScrollLeft - (ev.clientX - startClientX) / z;
        stageEl.scrollTop = startScrollTop - (ev.clientY - startClientY) / z;
      };

      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          stopDrag();
          exitSpacePan(false);
        }
      };

      const stopDrag = () => {
        if (!active) return;
        active = false;
        pan.dragging = false;
        stageEl.classList.remove('space-pan-dragging');
        document.body.style.cursor = prevBodyCursor;
        try {
          if (stageEl.hasPointerCapture(pointerId)) {
            stageEl.releasePointerCapture(pointerId);
          }
        } catch {
          // ignore
        }
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', stopDrag);
        window.removeEventListener('pointercancel', stopDrag);
        window.removeEventListener('keydown', onKey);
        window.removeEventListener('blur', stopDrag);
        spacePanDragCleanupRef.current = null;
        window.setTimeout(() => {
          suppressNextStageClickRef.current = false;
        }, 0);
      };

      spacePanDragCleanupRef.current = stopDrag;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', stopDrag);
      window.addEventListener('pointercancel', stopDrag);
      window.addEventListener('keydown', onKey);
      window.addEventListener('blur', stopDrag);
    };

    return (
      <div
        ref={stageWrapRef}
        className="stage-inner-wrap"
      >
        {topBanner}
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {liveAnnouncement}
        </div>
        <div
          className="stage-a11y-controls"
          role="toolbar"
          aria-label="画布区间选点与平移控制"
        >
          <button
            type="button"
            className={`stage-a11y-btn${rangeMarkMode ? ' is-active' : ''}`}
            data-a11y-control="true"
            aria-pressed={rangeMarkMode}
            title="开启后依次单击声学区设置播放区间起点与终点（键盘：Shift+[ 标记起点，Shift+] 标记终点）"
            onClick={() => {
              if (rangeMarkMode) {
                setRangeMarkMode(false);
                setRangeMarkAnchor(null);
                announceLive('已退出单点区间选取模式', { immediate: true });
              } else {
                setRangeMarkMode(true);
                setRangeMarkAnchor(null);
                announceLive('已开启单点区间选取模式，请依次单击声学区设置起点与终点', {
                  immediate: true
                });
              }
            }}
          >
            {rangeMarkMode
              ? rangeMarkAnchor !== null
                ? `点击终点 (起点 ${rangeMarkAnchor.toFixed(2)}s)`
                : '点击起点…'
              : '点选区间'}
          </button>
          {(playRange || rangeMarkAnchor !== null) && (
            <button
              type="button"
              className="stage-a11y-btn"
              data-a11y-control="true"
              title="清除当前播放区间"
              aria-label="清除播放区间"
              onClick={() => {
                setPlayRange(null);
                setRangeMarkAnchor(null);
                setRangeMarkMode(false);
              }}
            >
              清除区间
            </button>
          )}
          <span className="stage-a11y-sep" aria-hidden="true" />
          <div className="stage-a11y-pan-group" role="group" aria-label="画布方向平移">
            <button
              type="button"
              className="stage-a11y-btn stage-a11y-pan-btn"
              data-a11y-control="true"
              title="向左平移画布 (Alt+←)"
              aria-label="向左平移画布"
              onClick={() => panStageBy(-160, 0, '向左')}
            >
              <UiIcon name="arrow-left" size={12} />
            </button>
            <button
              type="button"
              className="stage-a11y-btn stage-a11y-pan-btn"
              data-a11y-control="true"
              title="向上平移画布 (Alt+↑)"
              aria-label="向上平移画布"
              onClick={() => panStageBy(0, -160, '向上')}
            >
              <UiIcon name="up" size={12} />
            </button>
            <button
              type="button"
              className="stage-a11y-btn stage-a11y-pan-btn"
              data-a11y-control="true"
              title="向下平移画布 (Alt+↓)"
              aria-label="向下平移画布"
              onClick={() => panStageBy(0, 160, '向下')}
            >
              <UiIcon name="down" size={12} />
            </button>
            <button
              type="button"
              className="stage-a11y-btn stage-a11y-pan-btn"
              data-a11y-control="true"
              title="向右平移画布 (Alt+→)"
              aria-label="向右平移画布"
              onClick={() => panStageBy(160, 0, '向右')}
            >
              <UiIcon name="arrow-right" size={12} />
            </button>
          </div>
        </div>
        {vadBanner && (
          <div className="vad-stage-banner" role="status" aria-live="polite">
            <div className="vad-stage-banner-left">
              <span className="vad-stage-banner-dot" aria-hidden="true" />
              <span className="vad-stage-banner-text">
                {vadBanner.extracting
                  ? `VAD 预览 · 正在分析声学特征（已检出 ${vadBanner.keptCount} 段）`
                  : vadBanner.extractIncomplete
                    ? `VAD 预览 · 分析已中断，特征未完成（局部检出 ${vadBanner.keptCount} 段）`
                    : `VAD 预览 · 检出 ${vadBanner.keptCount} 个有声段（总 ${vadBanner.speechDurSec.toFixed(1)}s / 占比 ${vadBanner.ratioPct}%）`}
              </span>
              <span className="vad-stage-banner-hint">
                {vadBanner.writeLockedReason
                  ? '原文件解析损坏 · 只读保护中'
                  : '单击预览段试听 · Alt+单击剔除'}
              </span>
            </div>
            <div className="vad-stage-banner-actions">
              {onApplyVad && (() => {
                const applyDisabled =
                  vadBanner.extracting ||
                  Boolean(vadBanner.extractIncomplete) ||
                  Boolean(vadBanner.writeLockedReason) ||
                  vadBanner.keptCount <= 0;
                return (
                  <button
                    type="button"
                    className="vad-stage-banner-btn vad-stage-banner-btn-apply"
                    disabled={applyDisabled}
                    title={
                      vadBanner.writeLockedReason
                        ? vadBanner.writeLockedReason
                        : vadBanner.extractIncomplete
                          ? '长录音分块提取已取消且尚未完成，请重新提取完整特征后再写入'
                          : vadBanner.isReadOnly
                            ? '自动切换至编辑模式并将预览边界写入 TextGrid'
                            : '将预览边界写入 TextGrid (Enter)'
                    }
                    onClick={() => onApplyVad()}
                  >
                    {vadBanner.writeLockedReason
                      ? '只读保护中'
                      : vadBanner.extractIncomplete
                        ? '特征未完成'
                        : vadBanner.isReadOnly
                          ? `进入编辑并写入 (${vadBanner.keptCount})`
                          : `应用写入 (${vadBanner.keptCount}) Enter`}
                  </button>
                );
              })()}
              <button
                type="button"
                className="vad-stage-banner-btn"
                onClick={() => onCloseVad?.()}
              >
                退出 Esc
              </button>
            </div>
          </div>
        )}
        {styleBrush && (
          <div className="fb-brush-banner" role="status" aria-live="polite">
            <span className="fb-brush-banner-dot" aria-hidden="true" />
            <span className="fb-brush-banner-text">
              {styleBrush.sticky
                ? `格式刷已锁定：连续点击目标${
                    styleBrush.kind === 'interval'
                      ? '区间'
                      : styleBrush.kind === 'boundary'
                        ? '边界'
                        : styleBrush.kind === 'point'
                          ? '标点'
                          : '层级标签'
                  }应用样式（按 Esc 退出）`
                : `格式刷已就绪：点击目标${
                    styleBrush.kind === 'interval'
                      ? '区间'
                      : styleBrush.kind === 'boundary'
                        ? '边界'
                        : styleBrush.kind === 'point'
                          ? '标点'
                          : '层级标签'
                  }应用样式（按 Esc 退出）`}
            </span>
            <button
              type="button"
              className="fb-brush-banner-btn"
              onClick={() =>
                setStyleBrush({
                  ...styleBrush,
                  sticky: !styleBrush.sticky
                })
              }
            >
              {styleBrush.sticky ? '改为单次' : '锁定连涂'}
            </button>
            <button
              type="button"
              className="fb-brush-banner-btn is-exit"
              onClick={() => clearStyleBrush()}
            >
              退出
            </button>
          </div>
        )}
        {showBlankQuickStart && activeTab && !vadBanner && (
          <div className="blank-quickstart-strip" role="status">
            <div className="blank-quickstart-content">
              <span>
                拖入 <strong>.wav</strong> / <strong>.TextGrid</strong> 文件，或在空白槽内拖拽划出新区间 · 按{' '}
                <kbd>{getEffectiveShortcutHint('shortcuts-modal', customShortcuts) || '?'}</kbd> 查看快捷键
              </span>
            </div>
            <div className="blank-quickstart-actions">
              {Boolean(audioName && audioBuffer) &&
                onOpenVad &&
                tg.tiers.length === 1 &&
                tg.tiers[0].kind === 'intervalTier' &&
                tg.tiers[0].intervals.length === 1 &&
                tg.tiers[0].intervals[0].text.trim() === '' && (
                  <button
                    type="button"
                    className="blank-quickstart-vad-btn"
                    onClick={() => onOpenVad({ scopeMode: 'all' })}
                  >
                    <UiIcon name="vadDetect" size={13} />
                    <span>自动检测语音段 (VAD)</span>
                  </button>
                )}
              <button
                type="button"
                className="blank-quickstart-dismiss"
                onClick={() =>
                  setDismissedBlankTabIds((prev) => {
                    const next = new Set(prev);
                    next.add(activeTab.id);
                    return next;
                  })
                }
              >
                知道了
              </button>
            </div>
          </div>
        )}

        {layout.maxTransitionNecks >= 2 &&
          dismissedNeckBannerSig !== `${activeTabId}:${layout.tierScales.join(',')}` && (
            <div className="mixed-neck-banner" role="status" aria-live="polite">
              <span className="mixed-neck-banner-text">
                当前谱面有 {layout.maxTransitionNecks} 条线性与双尺交替过渡带，将线性层归拢至上方可减少斜向折返。
              </span>
              <button
                type="button"
                className="mixed-neck-banner-btn"
                onClick={() => groupLinearTiersOnTop()}
              >
                线性层归拢至上方
              </button>
              <button
                type="button"
                className="mixed-neck-banner-dismiss"
                title="收起提示"
                aria-label="收起多过渡带提示"
                onClick={() =>
                  setDismissedNeckBannerSig(`${activeTabId}:${layout.tierScales.join(',')}`)
                }
              >
                <CloseIcon size={11} />
              </button>
            </div>
          )}

        <main
          ref={stageRef}
          id="stage"
          tabIndex={0}
          aria-label="标注画布工作区"
          className={`stage${styleBrush ? ' is-style-brush' : ''}`}
          onPointerDownCapture={handleStagePointerDownCapture}
          onClickCapture={(e) => {
            if (spacePanRef.current.held || suppressNextStageClickRef.current) {
              e.preventDefault();
              e.stopPropagation();
              suppressNextStageClickRef.current = false;
            }
          }}
          onClick={(e) => {
            if (e.target === stageRef.current && !styleBrush) {
              setCtxMenu(null);
              if (inlineTarget) closeInline(true);
              setSelection(null);
              setPlayRange(null);
            }
          }}
        >
        {(() => {
          const sheetScale = Number((canvasScale / (uiScale || 1)).toFixed(4));
          const isScaled = Math.abs(sheetScale - 1) >= 0.001;
          return (
            <div
              ref={sheetRef}
              id="sheet"
              className="sheet"
              style={isScaled ? { zoom: sheetScale } : undefined}
            >
            <svg
              ref={svgRef}
              id="score-svg"
              xmlns="http://www.w3.org/2000/svg"
              tabIndex={0}
              role="region"
              aria-label={`TextGrid 声学与标注画布，${mode === 'edit' ? '编辑模式' : '查看模式'}，共 ${tg.tiers.length} 层；使用方向键导航，回车编辑文本`}
              width={layout.width}
              height={svgHeight}
              viewBox={`0 0 ${layout.width} ${svgHeight}`}
              className={`${mode === 'edit' ? 'mode-edit' : ''} cue-${cueMode} ${focusClass}${styleBrush ? ' is-style-brush' : ''}`}
              onPointerDown={handleSvgPointerDown}
              onPointerMove={handleSvgPointerMove}
              onPointerLeave={(e) => {
                lastPointerRef.current = null;
                clearHoverGuide();
                const nextTarget = e.relatedTarget as Element | null;
                if (!nextTarget?.closest?.('.smart-split-review-svg')) {
                  if (hoveredReviewIntervalIdxRef.current !== null) {
                    setHoveredReviewIntervalIdx(null);
                  }
                }
              }}
              onDoubleClick={handleSvgDoubleClick}
              onContextMenu={handleContextMenu}
            />

            {/* GPU-isolated band-local playhead overlay: zero DOM mutations on #score-svg at 60fps */}
            <svg
              ref={playheadSvgRef}
              className="playhead-live-svg"
              aria-hidden="true"
              style={PLAYHEAD_SVG_STATIC_STYLE}
            >
              <path
                ref={playheadPathRef}
                fill="none"
                stroke="#B91C1C"
                strokeWidth={1.6}
                strokeLinecap="butt"
              />
              <polygon ref={playheadCapRef} fill="#B91C1C" />
            </svg>

            {/* Post-split acoustic review overlay: aligned via exact band & tier coordinate mapping */}
            {smartSplitBar &&
              smartSplitBar.usedAcoustic &&
              mode === 'edit' &&
              activeTabId === smartSplitBar.tabId &&
              corpusActiveEntryId === smartSplitBar.corpusEntryId &&
              tg.tiers[smartSplitBar.tierIndex]?.kind === 'intervalTier' &&
              tg.tiers[smartSplitBar.tierIndex]?.name === smartSplitBar.tierName && (
              <svg
                className="smart-split-review-svg"
                width={layout.width}
                height={layout.height}
                viewBox={`0 0 ${layout.width} ${layout.height}`}
                aria-hidden="false"
              >
                {(() => {
                  const renderedCutIndices = new Set<number>();
                  const renderedPeakTimes: number[] = [];
                  const nodes: React.ReactNode[] = [];
                  const reviewTier = tg.tiers[smartSplitBar.tierIndex];
                  const activeReviewIvIdx =
                    hoveredReviewIntervalIdx ??
                    (selection?.kind === 'interval' &&
                    selection.tierIndex === smartSplitBar.tierIndex
                      ? selection.itemIndex
                      : null);
                  const hoveredIv =
                    activeReviewIvIdx !== null &&
                    reviewTier?.kind === 'intervalTier' &&
                    activeReviewIvIdx >= smartSplitBar.startItemIndex &&
                    activeReviewIvIdx <
                      smartSplitBar.startItemIndex + smartSplitBar.currentCount
                      ? reviewTier.intervals[activeReviewIvIdx] ?? null
                      : null;
                  const visiblePeaks = hoveredIv
                    ? selectIntervalReviewPeaks(
                        smartSplitBar.candidatePeaks,
                        hoveredIv,
                        smartSplitBar.cuts,
                        { edgeMarginSec: 0.015, minPeakSpacingSec: 0.035, maxCount: 2 }
                      )
                    : [];

                  for (const band of layout.bands) {
                    const tl = band.tiersLayout[smartSplitBar.tierIndex];
                    if (!tl) continue;

                    // 1. On-demand candidate split peaks (▾): inside hovered or selected review interval (max 2, >= 35ms apart)
                    for (let pIdx = 0; pIdx < visiblePeaks.length; pIdx += 1) {
                      const peak = visiblePeaks[pIdx];
                      const t = peak.timeSec;
                      if (renderedPeakTimes.some((rt) => Math.abs(rt - t) < 1e-6)) continue;
                      if (t < band.startT - 1e-6 || t > band.endT + 1e-6) continue;
                      if (
                        t <= band.startT + 1e-6 &&
                        band.bandIndex > 0 &&
                        t < band.endT - 1e-6
                      ) {
                        continue;
                      }

                      renderedPeakTimes.push(t);
                      const px = xForTierTime(band, smartSplitBar.tierIndex, t);
                      const tipY = tl.y + 1;
                      const baseY = tl.y - 5.5;
                      const pinnedHoverIdx = activeReviewIvIdx;

                      nodes.push(
                        <g
                          key={`ss-peak-${t.toFixed(6)}`}
                          className="ss-review-peak"
                          role="button"
                          tabIndex={0}
                          data-a11y-control="true"
                          aria-label={`在 ${t.toFixed(3)} 秒处插入备选切分边界`}
                          onFocus={() => {
                            if (
                              pinnedHoverIdx !== null &&
                              hoveredReviewIntervalIdxRef.current !== pinnedHoverIdx
                            ) {
                              setHoveredReviewIntervalIdx(pinnedHoverIdx);
                            }
                          }}
                          onPointerEnter={() => {
                            if (
                              pinnedHoverIdx !== null &&
                              hoveredReviewIntervalIdxRef.current !== pinnedHoverIdx
                            ) {
                              setHoveredReviewIntervalIdx(pinnedHoverIdx);
                            }
                          }}
                          onPointerLeave={(e) => {
                            const nextTarget = e.relatedTarget as Element | null;
                            if (
                              !nextTarget?.closest?.('#score-svg') &&
                              !nextTarget?.closest?.('.smart-split-review-svg')
                            ) {
                              setHoveredReviewIntervalIdx(null);
                            }
                          }}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleReviewInsertPeak(peak);
                            announceLive(`已在 ${t.toFixed(3)} 秒处插入备选切分边界`, {
                              immediate: true
                            });
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ' || e.code === 'Space') {
                              e.preventDefault();
                              e.stopPropagation();
                              handleReviewInsertPeak(peak);
                              announceLive(`已在 ${t.toFixed(3)} 秒处插入备选切分边界`, {
                                immediate: true
                              });
                            }
                          }}
                        >
                          <title>备选切分位置 · 点击在此处切开区间（不移动文字）</title>
                          <line
                            className="ss-review-peak-guide"
                            x1={px}
                            y1={tl.y + 1}
                            x2={px}
                            y2={tl.y + tl.h}
                          />
                          <rect
                            className="ss-review-peak-hit"
                            x={px - 8}
                            y={baseY - 4}
                            width={16}
                            height={14}
                          />
                          <polygon
                            className="ss-review-peak-tri"
                            points={`${px - 4.5},${baseY} ${px + 4.5},${baseY} ${px},${tipY}`}
                          />
                        </g>
                      );
                    }

                    // 2. Interior cuts: pinned cobalt dot OR uncertain amber line + 14px dot
                    for (let cIdx = 0; cIdx < smartSplitBar.cuts.length; cIdx += 1) {
                      if (renderedCutIndices.has(cIdx)) continue;
                      const cutT = smartSplitBar.cuts[cIdx];
                      if (cutT < band.startT - 1e-6 || cutT > band.endT + 1e-6) continue;
                      if (
                        cutT <= band.startT + 1e-6 &&
                        band.bandIndex > 0 &&
                        cutT < band.endT - 1e-6
                      ) {
                        continue;
                      }

                      renderedCutIndices.add(cIdx);
                      const bx = xForTierTime(band, smartSplitBar.tierIndex, cutT);
                      const isPinned = smartSplitBar.pinnedCutTimes.has(cIdx);
                      const conf = smartSplitBar.cutConfidences[cIdx] ?? 1;

                      if (isPinned) {
                        nodes.push(
                          <g key={`ss-pin-${cIdx}`} className="ss-review-pin">
                            <title>已手动调准此边界</title>
                            <circle
                              className="ss-review-pin-dot"
                              cx={bx}
                              cy={tl.y}
                              r={3.5}
                            />
                          </g>
                        );
                      } else if (conf < UNCERTAIN_CUT_THRESHOLD) {
                        nodes.push(
                          <g key={`ss-uncertain-${cIdx}`} className="ss-review-uncertain">
                            <line
                              className="ss-review-uncertain-line"
                              x1={bx}
                              y1={tl.y}
                              x2={bx}
                              y2={tl.y + tl.h}
                            />
                            <g
                              className="ss-review-uncertain-dot"
                              role="button"
                              tabIndex={0}
                              data-a11y-control="true"
                              aria-label={`删除 ${cutT.toFixed(3)} 秒处的不确定边界`}
                              transform={`translate(${bx}, ${tl.y})`}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                e.preventDefault();
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleReviewDeleteCut(cIdx, cutT);
                                announceLive(`已删除 ${cutT.toFixed(3)} 秒处的不确定边界`, {
                                  immediate: true
                                });
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ' || e.code === 'Space') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  handleReviewDeleteCut(cIdx, cutT);
                                  announceLive(`已删除 ${cutT.toFixed(3)} 秒处的不确定边界`, {
                                    immediate: true
                                  });
                                }
                              }}
                            >
                              <title>此处边界不太确定 · 点击删除此边界</title>
                              <circle className="ss-review-uncertain-bg" cx={0} cy={0} r={7} />
                              <circle className="ss-review-uncertain-core" cx={0} cy={0} r={2.1} />
                              <path
                                className="ss-review-uncertain-x"
                                d="M-2.6 -2.6L2.6 2.6M2.6 -2.6L-2.6 2.6"
                              />
                            </g>
                          </g>
                        );
                      }
                    }
                  }

                  return nodes;
                })()}
              </svg>
            )}

            {/* Exact Sub-Pixel Inline Editor */}
            {inlineTarget && inlineBox && (
              <>
                <textarea
                  ref={inlineRef}
                  className="inline-editor visible"
                  aria-label={formatInlineEditorLabel(tg, inlineTarget)}
                  spellCheck={false}
                  value={inlineVal}
                  style={{
                    left: Math.round(inlineBox.x),
                    top: Math.round(inlineBox.y),
                    width: Math.round(inlineBox.w),
                    minHeight: Math.round(inlineBox.h),
                    textAlign: inlineBox.align
                  }}
                  onChange={(e) => setInlineVal(e.target.value)}
                  onCompositionStart={ipaIme.onCompositionStart}
                  onCompositionEnd={ipaIme.onCompositionEnd}
                  onKeyDown={ipaIme.onKeyDown}
                  onKeyUp={ipaIme.onKeyUp}
                  onBlur={(e) => {
                    ipaIme.onBlur();
                    if (isIpaRelatedElement(e.relatedTarget)) {
                      return;
                    }
                    closeInline(true);
                  }}
                />
                <IpaModePill
                  ime={ipaIme}
                  style={{
                    left: Math.round(inlineBox.x),
                    top: Math.max(2, Math.round(inlineBox.y - 18))
                  }}
                />
              </>
            )}

            {/* Live Dual-Scale (±40 ms / ±150 ms) Floating Acoustic Micro-Loupe (imperative ref-driven) */}
            <AcousticMicroLoupe
              ref={loupeRef}
              anchor={null}
              audioBuffer={audioBuffer}
              audioOffset={audioOffset}
              analysis={analysis}
              showSpectrogram={showSpectrogram}
              maxFreq={maxFreq}
              cueMode={cueMode}
              f0RangeOverride={f0RangeOverride}
              layoutWidth={layout.width}
              stageRef={stageRef}
              sheetRef={sheetRef}
            />
          </div>
          );
        })()}

          {/* Live Rust-Backed Yunlong / Praat Candidate Popover */}
          <IpaImePopover ime={ipaIme} />

          {/* Right-Click Context Menu (Standard Desktop Cascading Submenus via Portal) */}
          {ctxMenu &&
            typeof document !== 'undefined' &&
            createPortal(
              <div
                ref={ctxMenuRef}
                className="context-menu open"
                role="menu"
                style={{
                  left: ctxMenuPos ? ctxMenuPos.x : 0,
                  top: ctxMenuPos ? ctxMenuPos.y : 0,
                  ...(ctxMenuPos?.maxHeight ? { maxHeight: ctxMenuPos.maxHeight } : undefined),
                  ...(ctxMenuPos ? undefined : { visibility: 'hidden' })
                }}
                onMouseDown={(e) => e.preventDefault()}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  (e.nativeEvent as MouseEvent & { __tgCtxHandled?: boolean }).__tgCtxHandled =
                    true;
                }}
              >
                {ctxMenu.items.map((item, idx) =>
                  item.divider ? (
                    <div key={`div-${idx}`} className="menu-divider" />
                  ) : item.children && item.children.length > 0 ? (
                    <div
                      key={`${item.label}-${idx}`}
                      ref={(el) => {
                        submenuAnchorRefs.current[idx] = el;
                      }}
                      className="ctx-submenu-wrap"
                      onMouseEnter={() => {
                        cancelSubmenuClose();
                        if (!item.disabled) setOpenSubmenuIdx(idx);
                      }}
                      onMouseLeave={scheduleSubmenuClose}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        aria-haspopup="menu"
                        aria-expanded={openSubmenuIdx === idx && !item.disabled}
                        className={`ctx-submenu-trigger${openSubmenuIdx === idx ? ' is-open' : ''}`}
                        disabled={item.disabled}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          cancelSubmenuClose();
                          if (!item.disabled) {
                            setOpenSubmenuIdx((prev) => (prev === idx ? null : idx));
                          }
                        }}
                      >
                        <span className="ctx-item-main">
                          <span className="ctx-item-icon" aria-hidden="true">
                            {item.icon ? <UiIcon name={item.icon} size={14} /> : null}
                          </span>
                          <span>{item.label}</span>
                        </span>
                        <span className="ctx-submenu-arrow">
                          <SubmenuChevronIcon size={12} />
                        </span>
                      </button>
                      {openSubmenuIdx === idx && !item.disabled && (
                        <CtxSubmenuPanel
                          anchorEl={submenuAnchorRefs.current[idx] ?? null}
                          items={item.children}
                          onMouseEnter={cancelSubmenuClose}
                          onMouseLeave={scheduleSubmenuClose}
                          onSelectItem={(child) => {
                            cancelSubmenuClose();
                            setCtxMenu(null);
                            child.action?.();
                          }}
                        />
                      )}
                    </div>
                  ) : (
                    <button
                      key={`${item.label}-${idx}`}
                      type="button"
                      role="menuitem"
                      className={item.danger ? 'danger' : ''}
                      title={item.title}
                      disabled={item.disabled}
                      onMouseEnter={() => {
                        if (openSubmenuIdx !== null && submenuCloseTimerRef.current === null) {
                          scheduleSubmenuClose();
                        }
                      }}
                      onClick={() => {
                        cancelSubmenuClose();
                        setCtxMenu(null);
                        item.action?.();
                      }}
                    >
                      <span className="ctx-item-main">
                        <span className="ctx-item-icon" aria-hidden="true">
                          {item.icon ? <UiIcon name={item.icon} size={14} /> : null}
                        </span>
                        <span>{item.label}</span>
                      </span>
                      {item.shortcut && <span className="shortcut">{item.shortcut}</span>}
                    </button>
                  )
                )}
              </div>,
              getOverlayPortalContainer(stageRef.current)
            )}
          {/* Custom Architectural Equal-Split Slider Modal */}
          <SplitEqualModal
            state={splitEqualDialog}
            hasAudio={Boolean(audioBuffer)}
            useAcoustic={smartSplitUseAcoustic}
            onToggleAcoustic={setSmartSplitUseAcoustic}
            onCancel={() => setSplitEqualDialog(null)}
            onConfirm={(payload) => {
              const dlg = splitEqualDialog;
              setSplitEqualDialog(null);
              if (!dlg) return;
              if (payload.mode === 'count') {
                splitIntervalEqualN(dlg.tierIndex, dlg.itemIndex, payload.count);
              } else if (payload.mode === 'smart') {
                const plan = inferSmartSplit(dlg.text, decodeTrigraphGlossSync(dlg.text), {
                  tierName: dlg.tierName,
                  peerTexts: dlg.peerTexts,
                  hasAudio: Boolean(audioBuffer)
                });
                const alts = [
                  ...(plan.primary ? [plan.primary] : []),
                  ...plan.alternatives
                ].filter((c) => c.id !== payload.candidate.id);
                void runSmartSplit(
                  dlg.tierIndex,
                  dlg.itemIndex,
                  { xmin: dlg.xmin, xmax: dlg.xmax, text: dlg.text },
                  payload.candidate,
                  alts,
                  payload.useAcoustic
                );
              } else if (payload.mode === 'chars') {
                void runManualTextSplit(
                  dlg,
                  payload.texts,
                  'syllable',
                  '按字数',
                  Boolean(payload.useAcoustic),
                  {
                    title: '按字数等分区间',
                    detailPrefix: '按字数等分为',
                    toastLabel: '已按字数等分为'
                  }
                );
              } else {
                void runManualTextSplit(
                  dlg,
                  payload.texts,
                  'delimiter',
                  `按${payload.delimiterLabel}分词`,
                  Boolean(payload.useAcoustic),
                  {
                    title: '按分词等分区间',
                    detailPrefix: `按${payload.delimiterLabel}分词等分为`,
                    toastLabel: `已按${payload.delimiterLabel}分词等分为`
                  }
                );
              }
            }}
          />
        </main>

        {/* Non-occluding Viewport-Aware Floating Action Bar (decoupled from #sheet zoom & scroll) */}
        {selection && anchorRect && anchorBand && hasFloatingBarContent && (
          <FloatingActionBar
            ref={floatingBarRef}
            selection={selection}
            multiAnalysis={multiAnalysis}
            audioBuffer={audioBuffer}
            visible={Boolean(floatingManualPos || floatingPos)}
            position={floatingManualPos ?? floatingPos ?? { left: 12, top: 12 }}
            isDragging={isFloatingBarDragging}
            isPinned={Boolean(floatingManualPos)}
            onDragHandlePointerDown={handleFloatingBarDragStart}
            onDragHandleDoubleClick={handleFloatingBarDragReset}
            onNudgePosition={handleFloatingBarNudge}
            onDockPosition={handleFloatingBarDock}
            onStartPlayback={onStartPlayback}
            onOpenInline={openInline}
            onCopyText={copyText}
            onShowScrubPreview={showScrubPreviewLine}
            onClearScrubPreview={clearScrubPreview}
            onRunSmartSplit={runSmartSplit}
            onOpenSplitModal={handleOpenSplitModalFromFloating}
            onRealignContiguousSelection={runRealignContiguousSelection}
            onOpenVad={onOpenVad}
            corpusItemCount={activeCorpusItemCount}
            onBatchDeleteCorpusTier={onBatchDeleteCorpusTier}
            onBatchInsertCorpusTier={onBatchInsertCorpusTier}
          />
        )}

        {/* Post-split acoustic review & strategy floating bar */}
        {smartSplitBar &&
          activeTabId === smartSplitBar.tabId &&
          corpusActiveEntryId === smartSplitBar.corpusEntryId &&
          tg.tiers[smartSplitBar.tierIndex]?.kind === 'intervalTier' &&
          tg.tiers[smartSplitBar.tierIndex]?.name === smartSplitBar.tierName &&
          (() => {
            const canUndoNow = canUndoTimeline(history);
            const canRedoNow = canRedoTimeline(history);
            const reviewTier = tg.tiers[smartSplitBar.tierIndex];
            const activeRange =
              reviewTier?.kind === 'intervalTier'
                ? findIntervalRangeByBounds(
                    reviewTier.intervals,
                    smartSplitBar.activeXmin,
                    smartSplitBar.activeXmax
                  )
                : null;
            const fullRange =
              reviewTier?.kind === 'intervalTier'
                ? findIntervalRangeByBounds(
                    reviewTier.intervals,
                    smartSplitBar.originalXmin,
                    smartSplitBar.originalXmax
                  )
                : null;

            const tokenCount = smartSplitBar.originalTokens.length;
            const activeSlotCount = activeRange?.count ?? smartSplitBar.currentCount;
            const slotCountMismatch = tokenCount > 0 && activeSlotCount !== tokenCount;

            const textsNeedRefill = Boolean(
              activeRange &&
                reviewTier?.kind === 'intervalTier' &&
                tokenCount > 0 &&
                (activeRange.count !== tokenCount ||
                  smartSplitBar.originalTokens.some(
                    (tok, i) => reviewTier.intervals[activeRange.startIndex + i]?.text !== tok
                  ))
            );

            let edgeBlankAction: 'first' | 'last' | null = null;
            if (
              activeRange &&
              activeRange.count >= 2 &&
              selection?.kind === 'interval' &&
              selection.tierIndex === smartSplitBar.tierIndex
            ) {
              if (selection.itemIndex === activeRange.startIndex) {
                edgeBlankAction = 'first';
              } else if (selection.itemIndex === activeRange.endIndex) {
                edgeBlankAction = 'last';
              }
            }

            const leadingOffset =
              activeRange && fullRange ? activeRange.startIndex - fullRange.startIndex : 0;
            const hasActivePinnedCuts =
              smartSplitBar.usedAcoustic &&
              activeRange !== null &&
              Array.from(smartSplitBar.pinnedCutTimes.keys()).some(
                (globalIdx) =>
                  globalIdx >= leadingOffset && globalIdx < leadingOffset + activeRange.count - 1
              );

            const uncertainCount = smartSplitBar.usedAcoustic
              ? smartSplitBar.cutConfidences.reduce(
                  (acc, c, idx) =>
                    acc +
                    (!smartSplitBar.pinnedCutTimes.has(idx) && c < UNCERTAIN_CUT_THRESHOLD ? 1 : 0),
                  0
                )
              : 0;

            return (
              <div
                className="smart-split-bar"
                role="status"
                aria-live="polite"
                onMouseDown={(e) => e.preventDefault()}
              >
                <div className="smart-split-bar-left">
                  <div className="smart-split-bar-history">
                    <button
                      type="button"
                      className="smart-split-bar-icon-btn"
                      title={`撤销 (${IS_MAC ? '⌘Z' : 'Ctrl+Z'})`}
                      aria-label="撤销"
                      disabled={!canUndoNow || smartSplitBar.busy}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        undo();
                      }}
                    >
                      <UiIcon name="undo" size={13} />
                    </button>
                    <button
                      type="button"
                      className="smart-split-bar-icon-btn"
                      title={`重做 (${IS_MAC ? '⌘⇧Z' : 'Ctrl+Y'})`}
                      aria-label="重做"
                      disabled={!canRedoNow || smartSplitBar.busy}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        redo();
                      }}
                    >
                      <UiIcon name="redo" size={13} />
                    </button>
                  </div>
                  <div className="smart-split-bar-lead">
                    <span className="smart-split-bar-msg">
                      {smartSplitBar.usedAcoustic
                        ? `已按声音拆为 ${smartSplitBar.currentCount} 段`
                        : `已${smartSplitBar.activeCandidate.strategyLabel}拆为 ${smartSplitBar.currentCount} 段`}
                    </span>
                    {tokenCount > 0 && (
                      <span
                        className={`smart-split-bar-count${slotCountMismatch ? ' is-mismatch' : ''}`}
                        title={
                          slotCountMismatch
                            ? `原文字共 ${tokenCount} 项，当前有效语音格共 ${activeSlotCount} 格`
                            : `原文字与当前有效语音格一一对应（${tokenCount} 格）`
                        }
                      >
                        {tokenCount} 字 / {activeSlotCount} 有效格
                      </span>
                    )}
                    {uncertainCount > 0 && (
                      <span className="smart-split-bar-badge">
                        {uncertainCount} 处不太确定
                      </span>
                    )}
                  </div>
                </div>
                <div className="smart-split-bar-actions">
                  {edgeBlankAction && (
                    <button
                      type="button"
                      className="smart-split-bar-btn is-primary"
                      title="将此格清空留作非语音，用剩余真实语音重新按声音对齐全部文字"
                      disabled={smartSplitBar.busy}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        void handleReviewMarkEdgeBlankAndRealign(edgeBlankAction);
                      }}
                    >
                      {edgeBlankAction === 'first' ? '首格标为空白并重排' : '末格标为空白并重排'}
                    </button>
                  )}
                  {tokenCount >= 2 && (
                    <button
                      type="button"
                      className={`smart-split-bar-btn${textsNeedRefill && !edgeBlankAction ? ' is-primary' : ''}`}
                      title="按原字序重新填入当前有效语音格，不改动任何边界"
                      disabled={smartSplitBar.busy}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        handleReviewRefillTexts();
                      }}
                    >
                      按顺序重填文字
                    </button>
                  )}
                  {hasActivePinnedCuts && (
                    <button
                      type="button"
                      className="smart-split-bar-btn"
                      title="保持刚调准的边界不动，重新按声音对齐其余边界"
                      disabled={smartSplitBar.busy}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        void handleReviewRealignRemaining();
                      }}
                    >
                      按已调边界重排其余
                    </button>
                  )}
                  {smartSplitBar.alternatives.slice(0, 2).map((alt) => (
                    <button
                      key={alt.id}
                      type="button"
                      className="smart-split-bar-btn"
                      disabled={smartSplitBar.busy}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        void handleSmartSplitSwitch(alt);
                      }}
                    >
                      {alt.switchLabel}
                    </button>
                  ))}
                  {smartSplitBar.usedAcoustic && (
                    <button
                      type="button"
                      className="smart-split-bar-btn secondary"
                      title="取消按声音切分，改为按时间均匀等分"
                      disabled={smartSplitBar.busy}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        handleSmartSplitRevertEqual();
                      }}
                    >
                      改用等分
                    </button>
                  )}
                  <button
                    type="button"
                    className="smart-split-bar-done"
                    title="结束本次审阅并隐藏辅助标记"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      commitSmartSplitBarState(null, { clearHistoryMap: true });
                    }}
                  >
                    完成
                  </button>
                </div>
              </div>
            );
          })()}
      </div>
    );
}
