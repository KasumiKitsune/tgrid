import type { AudioAnalysisSummary, Interval, LinearSeg, TextGrid, TextPoint, Tier } from '../bridge/types.ts';
import {
  FONT_PT,
  FONT_TEXT,
  FONT_TICK,
  FONT_TIER,
  IPA_FONT_STACK,
  MONO_FONT_STACK,
  SANS_FONT_STACK,
  buildDisplayTickStrings,
  formatDisplayTick,
  layoutRichText,
  measurePx,
  tokenWidth,
  type RichLayoutOptions,
  type RichTextLayout
} from './richText.ts';
import {
  collectActiveLegendItems,
  computeLegendLayout,
  type EmbeddedLegendLayout,
  type F0ScaleMode,
  type LegendCatalogItem
} from './legendCore.ts';

export type { RichTextLayout };

/** Floating-point boundary clustering tolerance (0.1 ms = 1e-4 s). */
export const TIME_EPS = 1e-4;

/**
 * Binary-search lookup for the nearest clustered spine timestamp within `eps`.
 */
export function findNearestSpineIndex(
  spineT: readonly number[],
  t: number,
  eps = TIME_EPS
): number | undefined {
  const n = spineT.length;
  if (n === 0 || !Number.isFinite(t)) return undefined;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spineT[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  let bestIdx = lo;
  let bestDist = Math.abs(spineT[lo] - t);
  if (lo > 0) {
    const prevDist = Math.abs(spineT[lo - 1] - t);
    if (prevDist < bestDist) {
      bestDist = prevDist;
      bestIdx = lo - 1;
    }
  }
  return bestDist <= eps ? bestIdx : undefined;
}

function clusterSpineTimestamps(
  rawTs: number[],
  pinnedEdges: number[],
  eps = TIME_EPS
): { spineT: number[]; tToIdx: Map<number, number> } {
  const sorted = rawTs.filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
  const tToIdx = new Map<number, number>();
  if (sorted.length === 0) {
    tToIdx.set(0, 0);
    return { spineT: [0], tToIdx };
  }

  // Guard degenerate ultra-short domains (e.g., total duration <= TIME_EPS) so two distinct
  // pinned domain endpoints never collapse into a single zero-width column.
  const sortedPinned = Array.from(new Set(pinnedEdges.filter((t) => Number.isFinite(t)))).sort(
    (a, b) => a - b
  );
  if (
    sortedPinned.length === 2 &&
    sortedPinned[1] > sortedPinned[0] &&
    sortedPinned[1] - sortedPinned[0] <= eps &&
    sorted[0] >= sortedPinned[0] - 1e-12 &&
    sorted[sorted.length - 1] <= sortedPinned[1] + 1e-12
  ) {
    const spineT = [sortedPinned[0], sortedPinned[1]];
    tToIdx.set(spineT[0], 0);
    tToIdx.set(spineT[1], 1);
    for (const t of sorted) {
      const idx = Math.abs(t - spineT[0]) <= Math.abs(t - spineT[1]) ? 0 : 1;
      if (!tToIdx.has(t)) tToIdx.set(t, idx);
    }
    return { spineT, tToIdx };
  }

  const pinnedSet = new Set(sortedPinned);
  const spineT: number[] = [];

  let i = 0;
  while (i < sorted.length) {
    const anchor = sorted[i];
    let j = i + 1;
    while (j < sorted.length && sorted[j] - anchor <= eps) {
      j++;
    }
    // Choose canonical representative for cluster sorted[i..j-1]:
    // 1. Prefer an exact pinned global/view endpoint if present in the cluster.
    // 2. Otherwise pick the most frequent exact timestamp (tie-break: earliest).
    let rep: number | null = null;
    for (let k = i; k < j; k++) {
      if (pinnedSet.has(sorted[k])) {
        rep = sorted[k];
        break;
      }
    }
    if (rep === null) {
      let bestVal = sorted[i];
      let bestCount = 0;
      let curVal = sorted[i];
      let curCount = 0;
      for (let k = i; k < j; k++) {
        if (sorted[k] === curVal) {
          curCount++;
        } else {
          if (curCount > bestCount) {
            bestCount = curCount;
            bestVal = curVal;
          }
          curVal = sorted[k];
          curCount = 1;
        }
      }
      if (curCount > bestCount) {
        bestVal = curVal;
      }
      rep = bestVal;
    }

    const colIdx = spineT.length;
    spineT.push(rep);
    tToIdx.set(rep, colIdx);
    for (let k = i; k < j; k++) {
      tToIdx.set(sorted[k], colIdx);
    }
    i = j;
  }

  return { spineT, tToIdx };
}

export type TierScaleMode = 'linear' | 'elastic';
export type GlobalScaleMode = 'elastic' | 'mixed' | 'linear';

export interface TransitionNeck {
  neckIndex: number;
  direction: 'l2e' | 'e2l';
  topY: number;
  botY: number;
  isPrimary: boolean;
}

export type BandCoordSliceKind = 'linear' | 'elastic' | 'neck-l2e' | 'neck-e2l' | 'tick-spine';

export interface BandCoordSlice {
  kind: BandCoordSliceKind;
  y0: number;
  y1: number;
  neckIndex?: number;
  isPrimary?: boolean;
}

export interface PositionedInterval extends Interval {
  origIdx: number;
  lane: number;
}

export interface PositionedPoint extends TextPoint {
  origIdx: number;
}

export interface VisibleInterval {
  iv: PositionedInterval;
  x0: number;
  x1: number;
  w: number;
  clippedLeft: boolean;
  clippedRight: boolean;
  rich: RichTextLayout | null;
  linW: number;
  stretchRatio: number;
  isStretched: boolean;
}

export interface VisibleZero {
  iv: PositionedInterval;
  x: number;
  rich: RichTextLayout | null;
}

export interface VisiblePoint {
  pt: PositionedPoint;
  x: number;
  bx: number;
  rich: RichTextLayout | null;
  boxW: number;
  boxH: number;
  level: number;
}

export interface IntervalTierMeta {
  kind: 'intervalTier';
  normalIvs: PositionedInterval[];
  zeroIvs: PositionedInterval[];
  laneCount: number;
  gaps: Array<{ xmin: number; xmax: number }>;
  overlaps: Array<{ xmin: number; xmax: number }>;
  unrepairedEmpty: boolean;
}

export interface TextTierMeta {
  kind: 'textTier';
  finitePts: PositionedPoint[];
}

export type TierMeta = IntervalTierMeta | TextTierMeta;

export interface BoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TierLayout {
  tierIndex: number;
  tier: Tier;
  meta: TierMeta;
  scaleMode: TierScaleMode;
  y: number;
  h: number;
  midY: number;
  wireY?: number;
  headerBox: BoxRect;
  nameEditBox: BoxRect;
  laneOffsets?: number[];
  laneHeights?: number[];
  visibleIvs?: VisibleInterval[];
  visibleZeros?: VisibleZero[];
  visiblePts?: VisiblePoint[];
  levelY?: number[];
}

export interface SpineCol {
  globalIdx: number;
  t: number;
  x: number;
  label: string;
  usage: number;
  linearUsage: number;
  elasticUsage: number;
  labelVisible: boolean;
  isSliverEdge?: boolean;
}

export interface IsolatedPointTick {
  t: number;
  x: number;
  label: string;
  labelVisible: boolean;
}

export interface BandLinearSeg extends LinearSeg {
  globalIdx: number;
  collapsed: boolean;
  isStretched: boolean;
}

export interface BandLayout {
  bandIndex: number;
  startIdx: number;
  endIdx: number;
  startT: number;
  endT: number;
  gutterW: number;
  originX: number;
  bandContentW: number;
  linearY: number;
  linearH: number;
  waveY: number;
  waveH: number;
  specY: number;
  specH: number;
  anchorY: number;
  anchorH: number;
  neckTopY: number;
  neckBotY: number;
  tickSpineTopY: number;
  tickSpineBotY: number;
  tiersTopY: number;
  tiersBottomY: number;
  transitionNecks: TransitionNeck[];
  coordSlices: BandCoordSlice[];
  hasMixedScales: boolean;
  hasAnyElasticTier: boolean;
  hasAnyLinearTier: boolean;
  effectiveScaleMode: GlobalScaleMode;
  spineCols: SpineCol[];
  isolatedPointTicks: IsolatedPointTick[];
  linearSegs: BandLinearSeg[];
  linearXForTime: (t: number) => number;
  /** Sparse array indexed by original tierIndex; hidden tiers are undefined. */
  tiersLayout: Array<TierLayout | undefined>;
  displayOrder: number[];
  finestIntervalTierIdx: number;
}

export interface ScoreLayout {
  width: number;
  height: number;
  padX: number;
  padTop: number;
  padBottom: number;
  captionHeight: number;
  scaleBarExtraH: number;
  hideTicks: boolean;
  tickPrecision?: '2' | '3' | '4' | 'full' | 'none';
  tickFixedDecimals?: boolean;
  zeroTimeOffset?: number;
  isTinyView: boolean;
  scaleMode: GlobalScaleMode;
  effectiveScaleMode: GlobalScaleMode;
  tierScales: TierScaleMode[];
  maxTransitionNecks: number;
  legendItems: LegendCatalogItem[] | null;
  legendLayout: EmbeddedLegendLayout | null;
  spineT: number[];
  tToIdx: Map<number, number>;
  colCollapsed: boolean[];
  bands: BandLayout[];
}

export interface ComputeLayoutOptions {
  wrapMode: 'auto' | 'single';
  targetWidth: number;
  hasAudio: boolean;
  audioBuffer?: AudioBuffer | null;
  audioOffset?: number;
  showWaveform?: boolean;
  showSpectrogram?: boolean;
  tierOrder?: 'raw' | 'spec';
  scaleMode?: GlobalScaleMode;
  tierScaleOverrides?: Record<string, TierScaleMode> | null;
  tickPrecision?: '2' | '3' | '4' | 'full' | 'none';
  tickFixedDecimals?: boolean;
  zeroTimeOffset?: number;
  viewDomain?: { min: number; max: number } | null;
  mode?: 'read' | 'edit';
  marginPreset?: 'tight' | 'standard' | 'wide';
  captionHeight?: number;
  scaleBarExtraH?: number;
  richOpts?: RichLayoutOptions | null;
  fontScale?: number;
  hiddenTierIndices?: number[];
  isInteractive?: boolean;
  floatingBarMode?: boolean;
  allowSingleCompress?: boolean;
  /** When true in single-line mode, derive canvas width from actual content density rather than stretching to targetWidth. */
  singleLineAutoWidth?: boolean;
  viewportHeight?: number;
  shortAudioMode?: boolean;
  legendConfig?: {
    mode: 'full' | 'compact' | 'off';
    lang: 'zh' | 'en';
    hasAudio: boolean;
    analysis: AudioAnalysisSummary | null;
    maxFreq: number;
    specStrategy: string;
    waveformOpacity?: number;
    specOpacity: number;
    pitchOpacity: number;
    formantOpacity: number;
    f0ScaleMode?: F0ScaleMode;
    trigraphMode: 'ipa-only' | 'dual' | 'raw-only';
    hideMetaSymbols: boolean;
    hideStretchCues: boolean;
  } | null;
}

/**
 * Resolve a stable key for per-tier scale overrides, matching `StyleDocument.tierStyles` rules:
 * prefer unique non-empty tier name; fall back to `#<index>` when empty or duplicated.
 */
export function resolveTierScaleKey(tg: TextGrid, tierIndex: number): string {
  const tier = tg.tiers[tierIndex];
  if (!tier) return `#${tierIndex}`;
  const trimmed = tier.name.trim();
  if (!trimmed) return `#${tierIndex}`;
  let dupCount = 0;
  for (let i = 0; i < tg.tiers.length; i++) {
    if (tg.tiers[i].name === tier.name) dupCount++;
  }
  return dupCount === 1 ? tier.name : `#${tierIndex}`;
}

export function resolveTierScaleMode(
  tg: TextGrid,
  tierIndex: number,
  globalScaleMode: GlobalScaleMode,
  tierScaleOverrides?: Record<string, TierScaleMode> | null
): TierScaleMode {
  if (globalScaleMode === 'linear') return 'linear';
  if (globalScaleMode === 'elastic') return 'elastic';
  if (tierScaleOverrides) {
    const key = resolveTierScaleKey(tg, tierIndex);
    const direct = tierScaleOverrides[key];
    if (direct === 'linear' || direct === 'elastic') return direct;
    const byIdx = tierScaleOverrides[`#${tierIndex}`];
    if (byIdx === 'linear' || byIdx === 'elastic') return byIdx;
    const tier = tg.tiers[tierIndex];
    if (tier && tier.name) {
      const byName = tierScaleOverrides[tier.name];
      if (byName === 'linear' || byName === 'elastic') return byName;
    }
  }
  return 'elastic';
}

interface AudioEnergyCache {
  length: number;
  sampleRate: number;
  globalPeak: number;
  winSamples: number;
  blockRms: Float32Array;
  superSize: number;
  superMaxRms: Float32Array;
}

const audioEnergyCache = new WeakMap<AudioBuffer, AudioEnergyCache>();

function getAudioEnergyCache(buffer: AudioBuffer): AudioEnergyCache {
  const cached = audioEnergyCache.get(buffer);
  if (cached && cached.length === buffer.length && cached.sampleRate === buffer.sampleRate) {
    return cached;
  }
  const ch = buffer.getChannelData(0);
  const len = ch.length;
  const sr = buffer.sampleRate;
  const winSamples = Math.max(64, Math.round(sr * 0.025));
  const numBlocks = Math.max(1, Math.ceil(len / winSamples));
  const blockRms = new Float32Array(numBlocks);
  const sampleStep = Math.max(1, Math.floor(winSamples / 64));
  let globalPeak = 0;

  for (let b = 0; b < numBlocks; b++) {
    const ws = b * winSamples;
    const we = Math.min(len, ws + winSamples);
    let sumSq = 0;
    let count = 0;
    for (let i = ws; i < we; i += sampleStep) {
      const v = ch[i];
      const av = v < 0 ? -v : v;
      if (av > globalPeak) globalPeak = av;
      sumSq += v * v;
      count++;
    }
    blockRms[b] = count > 0 ? Math.sqrt(sumSq / count) : 0;
  }

  const superSize = 16; // 400 ms per superblock
  const numSuper = Math.ceil(numBlocks / superSize);
  const superMaxRms = new Float32Array(numSuper);
  for (let sb = 0; sb < numSuper; sb++) {
    const s0 = sb * superSize;
    const s1 = Math.min(numBlocks, s0 + superSize);
    let mx = 0;
    for (let b = s0; b < s1; b++) {
      if (blockRms[b] > mx) mx = blockRms[b];
    }
    superMaxRms[sb] = mx;
  }

  const entry: AudioEnergyCache = {
    length: len,
    sampleRate: sr,
    globalPeak,
    winSamples,
    blockRms,
    superSize,
    superMaxRms
  };
  audioEnergyCache.set(buffer, entry);
  return entry;
}

/**
 * O(1)-amortized cached acoustic energy check: returns true if the audio slice [tStart, tEnd]
 * contains audible speech/sound energy rather than genuine silence.
 */
function hasAudibleEnergy(
  buffer: AudioBuffer | null | undefined,
  audioOffset: number,
  tStart: number,
  tEnd: number
): boolean {
  if (!buffer) return false;
  const sr = buffer.sampleRate;
  if (!(sr > 0) || buffer.length === 0) return false;
  const cache = getAudioEnergyCache(buffer);
  if (cache.globalPeak < 1e-4) return false;

  const edgeTrim = Math.min(0.035, Math.max(0, (tEnd - tStart) * 0.1));
  const s0 = Math.max(0, Math.floor((tStart + edgeTrim - audioOffset) * sr));
  const s1 = Math.min(buffer.length, Math.ceil((tEnd - edgeTrim - audioOffset) * sr));
  if (s1 <= s0) return false;

  const rmsThreshold = Math.max(0.008, cache.globalPeak * 0.055);
  const b0 = Math.floor(s0 / cache.winSamples);
  const b1 = Math.min(cache.blockRms.length - 1, Math.floor((s1 - 1) / cache.winSamples));

  const { blockRms, superSize, superMaxRms } = cache;
  let b = b0;
  // Head partial superblock
  const firstFullSuper = Math.ceil(b0 / superSize);
  const headEnd = Math.min(b1 + 1, firstFullSuper * superSize);
  while (b < headEnd) {
    if (blockRms[b] >= rmsThreshold) return true;
    b++;
  }
  // Full interior superblocks
  const lastFullSuper = Math.floor((b1 + 1) / superSize);
  for (let sb = firstFullSuper; sb < lastFullSuper; sb++) {
    if (superMaxRms[sb] >= rmsThreshold) return true;
  }
  // Tail partial superblock
  b = Math.max(b, lastFullSuper * superSize);
  while (b <= b1) {
    if (blockRms[b] >= rmsThreshold) return true;
    b++;
  }
  return false;
}

function lowerBoundNum(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBoundNum(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function checkAndInsertSortedTickX(sortedXs: number[], x: number, minGap: number): boolean {
  const n = sortedXs.length;
  if (n === 0) {
    sortedXs.push(x);
    return true;
  }
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedXs[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && x - sortedXs[lo - 1] < minGap) return false;
  if (lo < n && sortedXs[lo] - x < minGap) return false;
  sortedXs.splice(lo, 0, x);
  return true;
}

export function computeLayout(tg: TextGrid, options: ComputeLayoutOptions): ScoreLayout {
  const {
    wrapMode,
    targetWidth,
    hasAudio,
    audioBuffer = null,
    audioOffset = 0,
    showWaveform = true,
    showSpectrogram = true,
    tierOrder = 'raw',
    scaleMode = 'elastic',
    tierScaleOverrides = null,
    tickPrecision = '3',
    tickFixedDecimals = false,
    zeroTimeOffset = 0,
    viewDomain = null,
    mode = 'read',
    marginPreset = 'standard',
    captionHeight = 0,
    scaleBarExtraH = 0,
    richOpts = null,
    fontScale = 1,
    hiddenTierIndices,
    isInteractive = false,
    floatingBarMode = false,
    allowSingleCompress = false,
    singleLineAutoWidth = false,
    viewportHeight = 0,
    shortAudioMode = false,
    legendConfig = null
  } = options;

  const rawHiddenSet = new Set(
    (hiddenTierIndices ?? []).filter(
      (i) => Number.isInteger(i) && i >= 0 && i < tg.tiers.length
    )
  );
  const visibleIndices = tg.tiers.map((_, i) => i).filter((i) => !rawHiddenSet.has(i));
  const hiddenSet = visibleIndices.length > 0 ? rawHiddenSet : new Set<number>();
  const isTierVisible = (ti: number) => !hiddenSet.has(ti);

  const tierScales: TierScaleMode[] = tg.tiers.map((_, ti) =>
    resolveTierScaleMode(tg, ti, scaleMode, tierScaleOverrides)
  );
  let visibleLinearCount = 0;
  let visibleElasticCount = 0;
  for (let ti = 0; ti < tg.tiers.length; ti++) {
    if (!isTierVisible(ti)) continue;
    if (tierScales[ti] === 'linear') visibleLinearCount++;
    else visibleElasticCount++;
  }
  const hasMixedTiers = visibleLinearCount > 0 && visibleElasticCount > 0;
  const effectiveScaleMode: GlobalScaleMode = hasMixedTiers
    ? 'mixed'
    : visibleLinearCount > 0 && visibleElasticCount === 0
      ? 'linear'
      : visibleElasticCount > 0 && visibleLinearCount === 0
        ? 'elastic'
        : scaleMode;
  const isLinear = effectiveScaleMode === 'linear';
  const showSpec = hasAudio && showSpectrogram;
  const showWave = hasAudio && showWaveform;
  const isCompactView = targetWidth < 680;
  const isTinyView = targetWidth < 460;
  const basePadX = isTinyView ? 10 : isCompactView ? 14 : 24;
  const basePadTop = isTinyView ? 12 : 20;
  const basePadBot = isTinyView ? 16 : 24;
  const PAD_X = marginPreset === 'tight' ? 10 : marginPreset === 'wide' ? 36 : basePadX;
  const PAD_TOP = marginPreset === 'tight' ? 10 : marginPreset === 'wide' ? 28 : basePadTop;
  const PAD_BOTTOM = marginPreset === 'tight' ? 12 : marginPreset === 'wide' ? 32 : basePadBot;

  const WAVE_H = showSpec ? (showWave ? (isTinyView ? 20 : 24) : 0) : showWave ? 34 : 0;
  const LINEAR_NECK_H = 8;
  const TIER_GAP = 7;
  const baseBandGap =
    marginPreset === 'tight' ? 20 : marginPreset === 'wide' ? 40 : isTinyView ? 24 : 32;
  const BAND_GAP =
    isInteractive && floatingBarMode ? Math.max(baseBandGap, 54) : baseBandGap;
  const MIN_COL_W = isTinyView ? 17 : 19;
  const MIN_FLOOR_W = isTinyView ? 16 : 18;
  const SILENCE_THRESHOLD = shortAudioMode ? 1.5 : 0.5;
  const SILENCE_COLLAPSE_W = isTinyView ? 46 : 52;

  const fontFamily = richOpts?.fontFamily || IPA_FONT_STACK;
  const textFontMeasure =
    fontScale !== 1 || fontFamily !== IPA_FONT_STACK
      ? `${(12.5 * fontScale).toFixed(2)}px ${fontFamily}`
      : FONT_TEXT;
  const ptFontMeasure =
    fontScale !== 1 || fontFamily !== IPA_FONT_STACK
      ? `${(11.5 * fontScale).toFixed(2)}px ${fontFamily}`
      : FONT_PT;
  const tierFontMeasure =
    fontScale !== 1 ? `500 ${(12 * fontScale).toFixed(2)}px ${SANS_FONT_STACK}` : FONT_TIER;
  const tickFontMeasure =
    fontScale !== 1 ? `${(10.5 * fontScale).toFixed(2)}px ${MONO_FONT_STACK}` : FONT_TICK;
  const effectiveRichOpts = richOpts ? { ...richOpts, fontScale } : null;
  const pass1UnwrappedCache = new Map<string, RichTextLayout>();
  const richFontScale = effectiveRichOpts?.fontScale || 1;
  const pass1SpaceUpgradeExtra = effectiveRichOpts?.hideMetaSymbols
    ? 0
    : Math.max(
        0,
        tokenWidth({ kind: 'space-meta', str: '␣' }, textFontMeasure, richFontScale) -
          tokenWidth({ kind: 'text', str: ' ' }, textFontMeasure, richFontScale)
      );
  const hideTicks = tickPrecision === 'none';

  const hasViewSlice = Boolean(
    viewDomain &&
      Number.isFinite(viewDomain.min) &&
      Number.isFinite(viewDomain.max) &&
      viewDomain.max > viewDomain.min
  );
  const vMin = hasViewSlice ? viewDomain!.min : -Infinity;
  const vMax = hasViewSlice ? viewDomain!.max : Infinity;

  const rawTs: number[] = [];
  const addTs = (t: number) => {
    if (Number.isFinite(t) && t >= vMin - TIME_EPS && t <= vMax + TIME_EPS) {
      const clamped = hasViewSlice ? Math.max(vMin, Math.min(vMax, t)) : t;
      rawTs.push(clamped);
    }
  };
  const pinnedEdges: number[] = [];
  if (hasViewSlice) {
    rawTs.push(vMin, vMax);
    pinnedEdges.push(vMin, vMax);
  } else {
    addTs(tg.xmin);
    addTs(tg.xmax);
    if (Number.isFinite(tg.xmin)) pinnedEdges.push(tg.xmin);
    if (Number.isFinite(tg.xmax)) pinnedEdges.push(tg.xmax);
  }
  for (let ti = 0; ti < tg.tiers.length; ti++) {
    if (!isTierVisible(ti)) continue;
    const tier = tg.tiers[ti];
    addTs(tier.xmin);
    addTs(tier.xmax);
    if (tier.kind === 'intervalTier') {
      for (const iv of tier.intervals) {
        addTs(iv.xmin);
        addTs(iv.xmax);
      }
    }
  }

  let clustered = clusterSpineTimestamps(rawTs, pinnedEdges, TIME_EPS);
  if (clustered.spineT.length <= 2) {
    const ptTimes: number[] = [];
    for (let ti = 0; ti < tg.tiers.length; ti++) {
      if (!isTierVisible(ti)) continue;
      const tier = tg.tiers[ti];
      if (tier.kind !== 'textTier') continue;
      for (const pt of tier.points) {
        if (Number.isFinite(pt.number) && pt.number >= vMin && pt.number <= vMax) {
          ptTimes.push(pt.number);
        }
      }
    }
    ptTimes.sort((a, b) => a - b);
    let lastAdded = -Infinity;
    let addedAny = false;
    for (const t of ptTimes) {
      if (t - lastAdded >= 0.25) {
        rawTs.push(t);
        lastAdded = t;
        addedAny = true;
      }
    }
    if (addedAny) {
      clustered = clusterSpineTimestamps(rawTs, pinnedEdges, TIME_EPS);
    }
  }

  const spineT = clustered.spineT;
  const totalDur = Math.max(0, spineT[spineT.length - 1] - spineT[0]);
  const tToIdx = clustered.tToIdx;
  const snapIdx = (t: number): number | undefined => {
    const direct = tToIdx.get(t);
    if (direct !== undefined) return direct;
    return findNearestSpineIndex(spineT, t, TIME_EPS);
  };

  const spineUsage = new Array<number>(spineT.length).fill(0);
  const spineLinearUsage = new Array<number>(spineT.length).fill(0);
  const spineElasticUsage = new Array<number>(spineT.length).fill(0);
  // Precompute snapped spine column indices once per raw interval and point (-1 = unsnapped)
  const rawIvMinIdx: Array<Int32Array | null> = new Array(tg.tiers.length).fill(null);
  const rawIvMaxIdx: Array<Int32Array | null> = new Array(tg.tiers.length).fill(null);
  const rawPtIdx: Array<Int32Array | null> = new Array(tg.tiers.length).fill(null);
  for (let ti = 0; ti < tg.tiers.length; ti++) {
    if (!isTierVisible(ti)) continue;
    const tier = tg.tiers[ti];
    const isTierLin = tierScales[ti] === 'linear';
    const used = new Set<number>();
    if (Number.isFinite(tier.xmin) && Math.abs(tier.xmin - tg.xmin) > TIME_EPS) {
      const idx = snapIdx(tier.xmin);
      if (idx !== undefined) used.add(idx);
    }
    if (Number.isFinite(tier.xmax) && Math.abs(tier.xmax - tg.xmax) > TIME_EPS) {
      const idx = snapIdx(tier.xmax);
      if (idx !== undefined) used.add(idx);
    }
    if (tier.kind === 'intervalTier') {
      const ivs = tier.intervals;
      const minArr = new Int32Array(ivs.length);
      const maxArr = new Int32Array(ivs.length);
      for (let i = 0; i < ivs.length; i++) {
        const iv = ivs[i];
        const aIdx = snapIdx(iv.xmin);
        if (aIdx !== undefined) {
          minArr[i] = aIdx;
          used.add(aIdx);
        } else {
          minArr[i] = -1;
        }
        const bIdx = snapIdx(iv.xmax);
        if (bIdx !== undefined) {
          maxArr[i] = bIdx;
          used.add(bIdx);
        } else {
          maxArr[i] = -1;
        }
      }
      rawIvMinIdx[ti] = minArr;
      rawIvMaxIdx[ti] = maxArr;
    } else {
      const pts = tier.points;
      const pArr = new Int32Array(pts.length);
      for (let i = 0; i < pts.length; i++) {
        const pIdx = snapIdx(pts[i].number);
        if (pIdx !== undefined) {
          pArr[i] = pIdx;
          used.add(pIdx);
        } else {
          pArr[i] = -1;
        }
      }
      rawPtIdx[ti] = pArr;
    }
    used.forEach((idx) => {
      spineUsage[idx]++;
      if (isTierLin) spineLinearUsage[idx]++;
      else spineElasticUsage[idx]++;
    });
  }

  let maxTierNameW = 28;
  for (let ti = 0; ti < tg.tiers.length; ti++) {
    if (!isTierVisible(ti)) continue;
    const t = tg.tiers[ti];
    const w = t.name === '' ? 14 : measurePx(t.name, tierFontMeasure);
    if (w > maxTierNameW) maxTierNameW = w;
  }
  const mixedBadgeExtraW = hasMixedTiers && !isTinyView ? 22 : 0;
  const gutterMin = isTinyView ? 68 : isCompactView ? 84 : 102;
  const gutterMax = isTinyView ? 92 : isCompactView ? 124 + mixedBadgeExtraW : 192 + mixedBadgeExtraW;
  const GUTTER_FULL = Math.min(
    gutterMax,
    Math.max(gutterMin, Math.ceil((isTinyView ? 40 : 54) + maxTierNameW + 12 + mixedBadgeExtraW))
  );
  const GUTTER_SUBSEQUENT = isTinyView ? 44 : GUTTER_FULL;

  const ANGLE_RAD = (52 * Math.PI) / 180;
  const timeOffset = Number.isFinite(zeroTimeOffset) ? zeroTimeOffset : 0;
  const displaySpineT = timeOffset !== 0 ? spineT.map((t) => t - timeOffset) : spineT;
  const tickStrings = hideTicks
    ? spineT.map(() => '')
    : buildDisplayTickStrings(displaySpineT, tickPrecision, tickFixedDecimals);
  const isoTickFontMeasure =
    fontScale !== 1 ? `${(9.5 * fontScale).toFixed(2)}px ${MONO_FONT_STACK}` : `9.5px ${MONO_FONT_STACK}`;

  // Pre-compute disambiguated labels for all isolated TextTier point ticks so SPINE_H & RIGHT_OVERHANG
  // reserve full vertical/horizontal clearance before band layout runs (P1-3).
  // In mixed mode, linear TextTiers stay 1:1 aligned to the spectrogram and do not crowd the main elastic spine.
  const globalIsoTimeSet = new Set<number>();
  const globalMinT = spineT[0];
  const globalMaxT = spineT[spineT.length - 1];
  for (let ti = 0; ti < tg.tiers.length; ti++) {
    if (!isTierVisible(ti)) continue;
    if (hasMixedTiers && tierScales[ti] === 'linear') continue;
    const tier = tg.tiers[ti];
    if (tier.kind !== 'textTier') continue;
    const pArr = rawPtIdx[ti];
    for (let pi = 0; pi < tier.points.length; pi++) {
      const t = tier.points[pi].number;
      if (
        Number.isFinite(t) &&
        t >= globalMinT - TIME_EPS &&
        t <= globalMaxT + TIME_EPS &&
        (pArr ? pArr[pi] < 0 : snapIdx(t) === undefined)
      ) {
        globalIsoTimeSet.add(t);
      }
    }
  }
  const globalIsoTimes = Array.from(globalIsoTimeSet).sort((a, b2) => a - b2);
  const globalIsoLabels: string[] = hideTicks
    ? globalIsoTimes.map(() => '')
    : globalIsoTimes.map((t) => formatDisplayTick(t - timeOffset, tickPrecision, tickFixedDecimals));
  if (!hideTicks && globalIsoTimes.length > 0 && tickPrecision !== 'full') {
    const allSpineLabelSet = new Set<string>(tickStrings);
    const baseDigits = parseInt(tickPrecision, 10) || 3;
    for (let d = baseDigits + 1; d <= 6; d++) {
      const colliding = new Set<number>();
      for (let i = 0; i < globalIsoTimes.length; i++) {
        if (allSpineLabelSet.has(globalIsoLabels[i])) colliding.add(i);
        if (i > 0 && globalIsoLabels[i] === globalIsoLabels[i - 1]) {
          colliding.add(i - 1);
          colliding.add(i);
        }
      }
      if (colliding.size === 0) break;
      colliding.forEach((idx) => {
        globalIsoLabels[idx] = formatDisplayTick(
          globalIsoTimes[idx] - timeOffset,
          String(d),
          tickFixedDecimals
        );
      });
    }
  }
  const globalIsoLabelMap = new Map<number, string>();
  for (let i = 0; i < globalIsoTimes.length; i++) {
    globalIsoLabelMap.set(globalIsoTimes[i], globalIsoLabels[i]);
  }

  let maxTickW = 22;
  if (!hideTicks) {
    for (const s of tickStrings) {
      const w = measurePx(s, tickFontMeasure);
      if (w > maxTickW) maxTickW = w;
    }
    for (const s of globalIsoLabels) {
      const w = measurePx(s, isoTickFontMeasure);
      if (w > maxTickW) maxTickW = w;
    }
  }
  // +17 reserves a clean ~9 px breathing gap above -52° tick tops below the neck separator rule
  const SPINE_H = hideTicks ? 8 : Math.ceil(maxTickW * Math.sin(ANGLE_RAD)) + 17;
  // Reserve clean right margin for the right-side F0 vertical axis when spectrogram is shown
  const minSpecRightOverhang = showSpec ? (isTinyView ? 26 : 36) : 10;
  const RIGHT_OVERHANG = hideTicks
    ? minSpecRightOverhang
    : Math.max(
        minSpecRightOverhang,
        Math.min(isTinyView ? 26 : 58, Math.ceil(maxTickW * Math.cos(ANGLE_RAD)) + (isTinyView ? 8 : 18))
      );

  const tierMeta: TierMeta[] = tg.tiers.map((tier) => {
    if (tier.kind === 'intervalTier') {
      const finiteIvs: PositionedInterval[] = tier.intervals
        .map((iv, idx) => ({ ...iv, origIdx: idx, lane: 0 }))
        .filter((iv) => Number.isFinite(iv.xmin) && Number.isFinite(iv.xmax))
        .sort((a, b) => a.xmin - b.xmin || a.xmax - b.xmax);

      const normalIvs: PositionedInterval[] = [];
      const zeroIvs: PositionedInterval[] = [];
      for (const iv of finiteIvs) (iv.xmin === iv.xmax ? zeroIvs : normalIvs).push(iv);

      const laneEnds: number[] = [];
      for (const iv of normalIvs) {
        let placed = -1;
        for (let l = 0; l < laneEnds.length; l++) {
          if (laneEnds[l] <= iv.xmin) {
            placed = l;
            break;
          }
        }
        if (placed === -1) {
          placed = laneEnds.length;
          laneEnds.push(iv.xmax);
        } else {
          laneEnds[placed] = iv.xmax;
        }
        iv.lane = placed;
      }
      const laneCount = Math.max(1, laneEnds.length);

      const gaps: Array<{ xmin: number; xmax: number }> = [];
      const overlaps: Array<{ xmin: number; xmax: number }> = [];
      if (normalIvs.length > 0 && Number.isFinite(tier.xmin) && Number.isFinite(tier.xmax)) {
        const pts: Array<{ t: number; d: number }> = [];
        for (const iv of normalIvs) {
          pts.push({ t: iv.xmin, d: 1 });
          pts.push({ t: iv.xmax, d: -1 });
        }
        pts.sort((a, b) => a.t - b.t || a.d - b.d);
        let curT = tier.xmin;
        let active = 0;
        let pi = 0;
        while (pi < pts.length) {
          const nextT = pts[pi].t;
          if (nextT > curT) {
            const segA = Math.max(curT, tier.xmin);
            const segB = Math.min(nextT, tier.xmax);
            if (segB > segA && active === 0) gaps.push({ xmin: segA, xmax: segB });
            if (active >= 2) overlaps.push({ xmin: curT, xmax: nextT });
          }
          while (pi < pts.length && pts[pi].t === nextT) {
            active += pts[pi].d;
            pi++;
          }
          curT = nextT;
        }
        if (curT < tier.xmax && active === 0) gaps.push({ xmin: curT, xmax: tier.xmax });
      }
      return {
        kind: 'intervalTier',
        normalIvs,
        zeroIvs,
        laneCount,
        gaps,
        overlaps,
        unrepairedEmpty: tier.intervals.length === 0
      };
    }

    const finitePts: PositionedPoint[] = tier.points
      .map((pt, idx) => ({ ...pt, origIdx: idx }))
      .filter((pt) => Number.isFinite(pt.number))
      .sort((a, b) => a.number - b.number);
    return { kind: 'textTier', finitePts };
  });

  // Align precomputed snapped spine indices with sorted tierMeta arrays (-1 = unsnapped)
  const tierNormalMinIdx: Array<Int32Array | null> = new Array(tg.tiers.length).fill(null);
  const tierNormalMaxIdx: Array<Int32Array | null> = new Array(tg.tiers.length).fill(null);
  const tierZeroIdx: Array<Int32Array | null> = new Array(tg.tiers.length).fill(null);
  const tierPtIdx: Array<Int32Array | null> = new Array(tg.tiers.length).fill(null);
  for (let ti = 0; ti < tg.tiers.length; ti++) {
    if (!isTierVisible(ti)) continue;
    const tm = tierMeta[ti];
    if (tm.kind === 'intervalTier') {
      const rMin = rawIvMinIdx[ti];
      const rMax = rawIvMaxIdx[ti];
      const nLen = tm.normalIvs.length;
      const nMin = new Int32Array(nLen);
      const nMax = new Int32Array(nLen);
      for (let i = 0; i < nLen; i++) {
        const iv = tm.normalIvs[i];
        nMin[i] = rMin ? rMin[iv.origIdx] : (snapIdx(iv.xmin) ?? -1);
        nMax[i] = rMax ? rMax[iv.origIdx] : (snapIdx(iv.xmax) ?? -1);
      }
      tierNormalMinIdx[ti] = nMin;
      tierNormalMaxIdx[ti] = nMax;
      const zLen = tm.zeroIvs.length;
      const zArr = new Int32Array(zLen);
      for (let i = 0; i < zLen; i++) {
        const z = tm.zeroIvs[i];
        zArr[i] = rMin ? rMin[z.origIdx] : (snapIdx(z.xmin) ?? -1);
      }
      tierZeroIdx[ti] = zArr;
    } else {
      const rPt = rawPtIdx[ti];
      const pLen = tm.finitePts.length;
      const pArr = new Int32Array(pLen);
      for (let i = 0; i < pLen; i++) {
        const pt = tm.finitePts[i];
        pArr[i] = rPt ? rPt[pt.origIdx] : (snapIdx(pt.number) ?? -1);
      }
      tierPtIdx[ti] = pArr;
    }
  }
  const vMinIdx = hasViewSlice ? (snapIdx(vMin) ?? -1) : -1;
  const vMaxIdx = hasViewSlice ? (snapIdx(vMax) ?? -1) : -1;

  const numCols = Math.max(0, spineT.length - 1);
  const colCollapsed = new Array<boolean>(numCols).fill(false);
  const colIsCrossSliver = new Array<boolean>(numCols).fill(false);
  const dx = new Array<number>(numCols).fill(MIN_COL_W);
  const dxWrap = new Array<number>(numCols).fill(MIN_COL_W);
  const colFloor = new Array<number>(numCols).fill(MIN_COL_W);
  const maxBandContentW = Math.max(120, targetWidth - PAD_X * 2 - GUTTER_FULL - RIGHT_OVERHANG);

  if (isLinear) {
    const totalSpanT = Math.max(1e-6, spineT[spineT.length - 1] - spineT[0]);
    const basePxPerSec = maxBandContentW / totalSpanT;
    const linearPxPerSec =
      wrapMode === 'single'
        ? basePxPerSec
        : Math.max(basePxPerSec, Math.min(480, Math.max(220, (numCols * 22) / totalSpanT)));
    for (let i = 0; i < numCols; i++) {
      dx[i] = Math.max(0, spineT[i + 1] - spineT[i]) * linearPxPerSec;
      dxWrap[i] = dx[i];
      colFloor[i] = dx[i];
    }
  } else {
    const minSliverW = isTinyView ? 3 : 4;
    // Activity across ALL visible tiers determines synchronous long-silence folding;
    // elastic-only flags isolate elastic stretching weights so linear tiers never distort elastic columns.
    const colHasAnyVisibleText = new Array<boolean>(numCols).fill(false);
    const colHasActiveText = new Array<boolean>(numCols).fill(false);
    const colHasAnomaly = new Array<boolean>(numCols).fill(false);
    const colExactAtom = new Array<boolean>(numCols).fill(false);
    const colInteriorPt = new Array<boolean>(numCols).fill(false);
    let hasAnyActiveTextAll = false;

    // O((C + sum(I + P)) log C) sweep-line + difference-array column classification
    const diffAnyText = new Int32Array(numCols + 1);
    const diffActiveText = new Int32Array(numCols + 1);
    const diffAnomaly = new Int32Array(numCols + 1);

    const markAnomalyRange = (gx0: number, gx1: number) => {
      if (numCols === 0 || gx1 <= gx0) return;
      // Columns i where spineT[i+1] > gx0 + 1e-12 && spineT[i] < gx1 - 1e-12
      const firstOver = Math.max(0, upperBoundNum(spineT, gx0 + 1e-12) - 1);
      const lastOver = Math.min(numCols, lowerBoundNum(spineT, gx1 - 1e-12));
      if (firstOver < lastOver) {
        diffAnomaly[firstOver] += 1;
        diffAnomaly[lastOver] -= 1;
      }
    };

    for (let ti = 0; ti < tg.tiers.length; ti++) {
      if (!isTierVisible(ti)) continue;
      const isElasticTier = tierScales[ti] === 'elastic';
      const tm = tierMeta[ti];
      if (tm.kind === 'intervalTier') {
        const nMin = tierNormalMinIdx[ti]!;
        const nMax = tierNormalMaxIdx[ti]!;
        for (let ii = 0; ii < tm.normalIvs.length; ii++) {
          const iv = tm.normalIvs[ii];
          const aIdx = nMin[ii];
          const bIdx = nMax[ii];
          const sA = aIdx >= 0 ? spineT[aIdx] : iv.xmin;
          const sB = bIdx >= 0 ? spineT[bIdx] : iv.xmax;
          if (sB <= sA) continue;
          const firstIdx = aIdx >= 0 ? aIdx : lowerBoundNum(spineT, sA);
          const lastIdx = bIdx >= 0 ? bIdx : upperBoundNum(spineT, sB) - 1;
          if (firstIdx < lastIdx) {
            const cStart = Math.max(0, firstIdx);
            const cEnd = Math.min(numCols, lastIdx);
            if (cStart < cEnd) {
              if (
                isElasticTier &&
                cEnd === cStart + 1 &&
                Math.abs(sA - spineT[cStart]) <= 1e-12 &&
                Math.abs(sB - spineT[cEnd]) <= 1e-12
              ) {
                colExactAtom[cStart] = true;
              }
              if (iv.text !== '') {
                diffAnyText[cStart] += 1;
                diffAnyText[cEnd] -= 1;
                if (isElasticTier) {
                  diffActiveText[cStart] += 1;
                  diffActiveText[cEnd] -= 1;
                }
              }
            }
          }
        }
        for (const g of tm.gaps) {
          markAnomalyRange(g.xmin, g.xmax);
        }
        for (const ov of tm.overlaps) {
          markAnomalyRange(ov.xmin, ov.xmax);
        }
        const zIdxs = tierZeroIdx[ti]!;
        for (let zi = 0; zi < tm.zeroIvs.length; zi++) {
          const z = tm.zeroIvs[zi];
          const zIdx = zIdxs[zi];
          const sZ = zIdx >= 0 ? spineT[zIdx] : z.xmin;
          // Mark any column i with spineT[i] - 1e-12 <= sZ <= spineT[i+1] + 1e-12
          const firstC = Math.max(0, lowerBoundNum(spineT, sZ - 1e-12) - 1);
          const lastC = Math.min(numCols, upperBoundNum(spineT, sZ + 1e-12));
          for (let c = firstC; c < lastC; c++) {
            if (sZ >= spineT[c] - 1e-12 && sZ <= spineT[c + 1] + 1e-12) {
              colHasAnomaly[c] = true;
            }
          }
        }
      } else {
        const pIdxs = tierPtIdx[ti]!;
        for (let pi = 0; pi < tm.finitePts.length; pi++) {
          if (pIdxs[pi] >= 0) continue;
          const pt = tm.finitePts[pi];
          const ptT = pt.number;
          const col = upperBoundNum(spineT, ptT) - 1;
          if (col >= 0 && col < numCols && ptT > spineT[col] && ptT < spineT[col + 1]) {
            colHasAnyVisibleText[col] = true;
            if (isElasticTier) {
              colHasActiveText[col] = true;
              if (pt.mark !== '') colInteriorPt[col] = true;
            }
          }
        }
      }
    }

    let accAny = 0;
    let accActive = 0;
    let accAnom = 0;
    for (let i = 0; i < numCols; i++) {
      accAny += diffAnyText[i];
      accActive += diffActiveText[i];
      accAnom += diffAnomaly[i];
      if (accAny > 0) colHasAnyVisibleText[i] = true;
      if (accActive > 0) colHasActiveText[i] = true;
      if (accAnom > 0) colHasAnomaly[i] = true;
      if (colHasAnyVisibleText[i]) hasAnyActiveTextAll = true;
    }

    for (let i = 0; i < numCols; i++) {
      const a = spineT[i];
      const b = spineT[i + 1];
      const dt = b - a;
      const hasAnyText = colHasAnyVisibleText[i];
      const hasActiveText = colHasActiveText[i];
      const hasAnomaly = colHasAnomaly[i];
      const isExactSingleTierAtom = colExactAtom[i];
      const hasInteriorPoint = colInteriorPt[i];
      const hasAudible =
        Boolean(hasAudio && audioBuffer) &&
        (!hasAnyText || dt >= 0.25) &&
        hasAudibleEnergy(audioBuffer, audioOffset, a, b);

      // Only fold a pause when the document has actual annotations, ALL visible tiers (linear + elastic)
      // are silent, the column contains no structural anomaly, AND (if audio is loaded) has no audible energy.
      const shouldCollapse =
        !(shortAudioMode && totalDur <= 2.5) &&
        hasAnyActiveTextAll &&
        !hasAnyText &&
        !hasAnomaly &&
        dt >= SILENCE_THRESHOLD &&
        !hasAudible;

      if (shouldCollapse) {
        colCollapsed[i] = true;
        dx[i] = SILENCE_COLLAPSE_W;
        colFloor[i] = SILENCE_COLLAPSE_W;
      } else {
        // Short unfolded empty pauses (< 0.5s) or unannotated audio use linear-friendly weight;
        // labeled segments use gentler dt^0.72 curve (vs 0.55) to suppress baseline drift.
        const naturalW = !hasActiveText
          ? Math.round(8 + 130 * Math.max(dt, 0.001))
          : Math.round(10 + 62 * Math.pow(Math.max(dt, 0.001), 0.72));
        if (!isExactSingleTierAtom && !hasInteriorPoint) {
          // Pure cross-tier overlap sliver (or linear-only subdivision inside an elastic interval):
          // exempt from MIN_COL_W=19px inflation; scale cleanly by true duration.
          colIsCrossSliver[i] = true;
          const sliverW = Math.min(naturalW, Math.max(minSliverW, Math.round(dt * 110)));
          dx[i] = sliverW;
          colFloor[i] = sliverW;
        } else {
          dx[i] = Math.max(MIN_COL_W, naturalW);
          // Protect unfolded long voiced/regular columns from being flattened to 19px during water-filling
          const acousticFloor =
            !hasActiveText && hasAudible
              ? Math.min(Math.round(maxBandContentW * 0.32), Math.max(MIN_FLOOR_W, Math.round(dt * 64)))
              : dt >= 0.25
                ? Math.min(
                    Math.round(maxBandContentW * 0.2),
                    Math.max(MIN_FLOOR_W, Math.round(8 + (hasAudible ? 22 : 14) * dt))
                  )
                : MIN_FLOOR_W;
          colFloor[i] = Math.min(dx[i], acousticFloor);
        }
      }
    }

    const MAX_SINGLE_INTERVAL_W =
      wrapMode === 'single' ? 360 : Math.min(360, Math.max(120, Math.floor(maxBandContentW * 0.72)));
    const MAX_GLOSS_INTERVAL_W =
      wrapMode === 'single' ? 440 : Math.min(440, Math.max(120, Math.floor(maxBandContentW * 0.85)));

    tg.tiers.forEach((_tier, ti) => {
      if (!isTierVisible(ti)) return;
      if (tierScales[ti] !== 'elastic') return;
      const tm = tierMeta[ti];
      if (tm.kind === 'intervalTier') {
        const nMin = tierNormalMinIdx[ti]!;
        const nMax = tierNormalMaxIdx[ti]!;
        for (let ii = 0; ii < tm.normalIvs.length; ii++) {
          const iv = tm.normalIvs[ii];
          if (iv.text === '') continue;
          const aIdx = iv.xmin < vMin ? vMinIdx : nMin[ii];
          const bIdx = iv.xmax > vMax ? vMaxIdx : nMax[ii];
          if (aIdx < 0 || bIdx < 0 || bIdx <= aIdx) continue;
          let curSpanW = 0;
          let curFloorSpanW = 0;
          for (let c = aIdx; c < bIdx; c++) {
            curSpanW += dx[c];
            curFloorSpanW += colFloor[c];
          }
          let unwrapped = pass1UnwrappedCache.get(iv.text);
          if (!unwrapped) {
            unwrapped = layoutRichText(iv.text, 0, textFontMeasure, mode, effectiveRichOpts);
            pass1UnwrappedCache.set(iv.text, unwrapped);
          }
          const capW = unwrapped.gloss ? MAX_GLOSS_INTERVAL_W : MAX_SINGLE_INTERVAL_W;
          const textPad = unwrapped.width <= 24 ? 16 : 22;
          const floorPad = unwrapped.width <= 24 ? 14 : 20;
          const desiredW = Math.min(unwrapped.width + textPad, Math.max(curSpanW, capW));
          const desiredFloorW = Math.min(unwrapped.width + floorPad, Math.max(curFloorSpanW, capW));
          if (curSpanW < desiredW || curFloorSpanW < desiredFloorW) {
            let useAll = true;
            for (let c = aIdx; c < bIdx; c++) {
              if (!colCollapsed[c]) {
                useAll = false;
                break;
              }
            }
            let totalWeight = 0;
            for (let c = aIdx; c < bIdx; c++) {
              if (!useAll && colCollapsed[c]) continue;
              totalWeight += Math.max(1e-4, spineT[c + 1] - spineT[c]);
            }
            if (totalWeight > 0) {
              const extraDx = Math.max(0, desiredW - curSpanW);
              const extraFloor = Math.max(0, desiredFloorW - curFloorSpanW);
              for (let c = aIdx; c < bIdx; c++) {
                if (!useAll && colCollapsed[c]) continue;
                const w = Math.max(1e-4, spineT[c + 1] - spineT[c]);
                const share = w / totalWeight;
                if (extraDx > 0) dx[c] += extraDx * share;
                if (extraFloor > 0) colFloor[c] += extraFloor * share;
              }
            }
          }
        }
        if (tm.zeroIvs.length > 0) {
          let hasNonEmptyZero = false;
          for (let zi = 0; zi < tm.zeroIvs.length; zi++) {
            if (tm.zeroIvs[zi].text !== '') {
              hasNonEmptyZero = true;
              break;
            }
          }
          if (hasNonEmptyZero) {
            // Build sorted xmin/xmax arrays of non-empty normalIvs in O(N) once per tier
            // so each zero-length interval checks left/right neighbors in O(log N).
            const labeledXmins: number[] = [];
            const labeledXmaxs: number[] = [];
            let xmaxSorted = true;
            let prevXmax = -Infinity;
            for (let ii = 0; ii < tm.normalIvs.length; ii++) {
              const iv = tm.normalIvs[ii];
              if (iv.text === '') continue;
              labeledXmins.push(iv.xmin);
              labeledXmaxs.push(iv.xmax);
              if (iv.xmax < prevXmax) xmaxSorted = false;
              prevXmax = iv.xmax;
            }
            if (!xmaxSorted) labeledXmaxs.sort((a, b) => a - b);

            const hasWithinEps = (sortedArr: readonly number[], target: number): boolean => {
              const n = sortedArr.length;
              if (n === 0) return false;
              const idx = lowerBoundNum(sortedArr, target);
              if (idx < n && Math.abs(sortedArr[idx] - target) <= TIME_EPS) return true;
              if (idx > 0 && Math.abs(sortedArr[idx - 1] - target) <= TIME_EPS) return true;
              return false;
            };

            const zIdxs = tierZeroIdx[ti]!;
            for (let zi = 0; zi < tm.zeroIvs.length; zi++) {
              const zIv = tm.zeroIvs[zi];
              if (zIv.text === '') continue;
              const zIdx = zIdxs[zi];
              if (zIdx < 0) continue;
              const zRich = layoutRichText(zIv.text, 120, ptFontMeasure, mode, effectiveRichOpts);
              const halfNeed = Math.min(84, Math.ceil((zRich.width + 8) / 2) + 4);
              const cL = zIdx - 1;
              const cR = zIdx;
              if (cL >= 0 && !colCollapsed[cL]) {
                const hasLabeledLeft = hasWithinEps(labeledXmaxs, zIv.xmin);
                const targetL = hasLabeledLeft
                  ? dx[cL] + Math.min(36, Math.ceil(halfNeed * 0.65))
                  : Math.max(dx[cL], halfNeed);
                const floorL = hasLabeledLeft
                  ? colFloor[cL] + Math.min(28, Math.ceil(halfNeed * 0.55))
                  : Math.max(colFloor[cL], Math.min(72, halfNeed));
                dx[cL] = Math.max(dx[cL], targetL);
                colFloor[cL] = Math.min(dx[cL], Math.max(colFloor[cL], floorL));
              }
              if (cR < numCols && !colCollapsed[cR]) {
                const hasLabeledRight = hasWithinEps(labeledXmins, zIv.xmin);
                const targetR = hasLabeledRight
                  ? dx[cR] + Math.min(36, Math.ceil(halfNeed * 0.65))
                  : Math.max(dx[cR], halfNeed);
                const floorR = hasLabeledRight
                  ? colFloor[cR] + Math.min(28, Math.ceil(halfNeed * 0.55))
                  : Math.max(colFloor[cR], Math.min(72, halfNeed));
                dx[cR] = Math.max(dx[cR], targetR);
                colFloor[cR] = Math.min(dx[cR], Math.max(colFloor[cR], floorR));
              }
            }
          }
        }
      }
    });

    // Bounded Point Tier width feedback (P0-4): allow adjacent non-empty points within the same column
    // (or immediately adjacent columns) to gently widen their host column by up to +16 px so nearby
    // short marks (e.g. H* / L-) stay cleanly on one row instead of prematurely stacking.
    if (numCols > 0) {
      const MAX_PT_COL_FEEDBACK = 16;
      const ptColExtra = new Float64Array(numCols);
      const findColForTime = (t: number): number => {
        if (t < spineT[0] || t > spineT[numCols]) return -1;
        let lo = 0;
        let hi = numCols - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (t < spineT[mid]) hi = mid - 1;
          else if (t > spineT[mid + 1]) lo = mid + 1;
          else return mid;
        }
        return -1;
      };
      for (let ti = 0; ti < tg.tiers.length; ti++) {
        if (!isTierVisible(ti)) continue;
        if (tierScales[ti] !== 'elastic') continue;
        const tm = tierMeta[ti];
        if (tm.kind !== 'textTier') continue;
        const marked = tm.finitePts.filter(
          (pt) => pt.mark !== '' && pt.number >= spineT[0] && pt.number <= spineT[numCols]
        );
        if (marked.length < 2) continue;
        const widths = marked.map((pt) => {
          const r = layoutRichText(pt.mark, 160, ptFontMeasure, mode, effectiveRichOpts);
          return Math.max(18, Math.ceil(r.width) + 10);
        });
        for (let k = 0; k < marked.length - 1; k++) {
          const p0 = marked[k];
          const p1 = marked[k + 1];
          if (p1.number <= p0.number) continue;
          const c0 = findColForTime(p0.number);
          const c1 = findColForTime(p1.number);
          if (c0 < 0 || c1 < 0) continue;
          const needDist = (widths[k] + widths[k + 1]) / 2 + 3;
          if (c0 === c1 && !colCollapsed[c0]) {
            const dtCol = spineT[c0 + 1] - spineT[c0];
            if (dtCol <= 0) continue;
            const curDist = ((p1.number - p0.number) / dtCol) * dx[c0];
            if (curDist < needDist) {
              const reqColW = (needDist * dtCol) / (p1.number - p0.number);
              const add = Math.min(MAX_PT_COL_FEEDBACK, Math.max(0, reqColW - dx[c0]));
              if (add > ptColExtra[c0]) ptColExtra[c0] = add;
            }
          } else if (c1 === c0 + 1 && !colCollapsed[c0] && !colCollapsed[c1]) {
            const dt0 = spineT[c0 + 1] - spineT[c0];
            const dt1 = spineT[c1 + 1] - spineT[c1];
            if (dt0 <= 0 || dt1 <= 0) continue;
            const curDist =
              ((spineT[c0 + 1] - p0.number) / dt0) * dx[c0] +
              ((p1.number - spineT[c1]) / dt1) * dx[c1];
            if (curDist < needDist) {
              const deficit = needDist - curDist;
              const halfAdd = Math.min(MAX_PT_COL_FEEDBACK, deficit * 0.65);
              if (halfAdd > ptColExtra[c0]) ptColExtra[c0] = halfAdd;
              if (halfAdd > ptColExtra[c1]) ptColExtra[c1] = halfAdd;
            }
          }
        }
      }
      for (let c = 0; c < numCols; c++) {
        if (ptColExtra[c] > 0) {
          dx[c] += ptColExtra[c];
          colFloor[c] += ptColExtra[c];
        }
        if (colFloor[c] > dx[c]) colFloor[c] = dx[c];
      }
    }

    // Dual-constraint wrapping envelope for mixed mode: dxWrap[i] = max(dxElastic[i], dxLinear[i])
    // using a moderate physical density (160-280 px/s) so linear tiers stay legible without over-wrapping.
    if (hasMixedTiers) {
      let activeDur = 0;
      let activeCnt = 0;
      for (let i = 0; i < numCols; i++) {
        if (!colCollapsed[i]) {
          activeDur += Math.max(0, spineT[i + 1] - spineT[i]);
          activeCnt++;
        }
      }
      const mixedLinearPxPerSec =
        activeDur > 1e-6
          ? Math.max(160, Math.min(280, (activeCnt * 18) / activeDur))
          : 200;
      for (let i = 0; i < numCols; i++) {
        if (colCollapsed[i]) {
          dxWrap[i] = dx[i];
        } else {
          const dxLin = Math.max(0, spineT[i + 1] - spineT[i]) * mixedLinearPxPerSec;
          dxWrap[i] = Math.max(dx[i], dxLin);
        }
      }
    } else {
      for (let i = 0; i < numCols; i++) dxWrap[i] = dx[i];
    }
  }

  let finestIntervalTierIdx = -1;
  let maxIvCount = -1;
  tg.tiers.forEach((t, ti) => {
    if (!isTierVisible(ti)) return;
    if (t.kind === 'intervalTier' && t.intervals.length > maxIvCount) {
      maxIvCount = t.intervals.length;
      finestIntervalTierIdx = ti;
    }
  });

  const displayOrder = tg.tiers.map((_, i) => i).filter((i) => isTierVisible(i));
  if (showSpec && tierOrder === 'spec') {
    displayOrder.sort((a, b) => {
      const ta = tg.tiers[a];
      const tb = tg.tiers[b];
      const score = (t: Tier) => (t.kind === 'textTier' ? 1e6 + t.points.length : t.intervals.length);
      return score(tb) - score(ta) || a - b;
    });
  }

  const bands: Array<{ startIdx: number; endIdx: number }> = [];
  if (wrapMode === 'single' || numCols === 0) {
    bands.push({ startIdx: 0, endIdx: spineT.length - 1 });
  } else {
    const prefW = new Float64Array(numCols + 1);
    const prefFloor = new Float64Array(numCols + 1);
    for (let i = 0; i < numCols; i++) {
      prefW[i + 1] = prefW[i] + dxWrap[i];
      prefFloor[i + 1] = prefFloor[i] + colFloor[i];
    }

    const availW0 = maxBandContentW;
    const availWRest = Math.max(130, targetWidth - PAD_X * 2 - GUTTER_SUBSEQUENT - RIGHT_OVERHANG);

    const diffEmpty = new Float64Array(numCols + 1);
    const diffText = new Float64Array(numCols + 1);
    const diffTextCount = new Int32Array(numCols + 1);
    const edgeOrphanPen = new Float64Array(numCols + 1);
    for (let ti = 0; ti < tg.tiers.length; ti++) {
      if (!isTierVisible(ti)) continue;
      const tm = tierMeta[ti];
      if (tm.kind !== 'intervalTier') continue;
      const nMin = tierNormalMinIdx[ti]!;
      const nMax = tierNormalMaxIdx[ti]!;
      for (let ii = 0; ii < tm.normalIvs.length; ii++) {
        const iv = tm.normalIvs[ii];
        if (iv.xmax <= vMin || iv.xmin >= vMax) continue;
        const aIdx = iv.xmin < vMin ? 0 : nMin[ii];
        const bIdx = iv.xmax > vMax ? numCols : nMax[ii];
        if (aIdx >= 0 && bIdx >= 0 && bIdx - aIdx >= 2) {
          const ivW = prefW[bIdx] - prefW[aIdx];
          const spanRatio = ivW / Math.max(1, availWRest);
          if (iv.text === '') {
            diffEmpty[aIdx + 1] += 14;
            diffEmpty[bIdx] -= 14;
          } else {
            const w =
              spanRatio >= 0.92
                ? 20
                : spanRatio > 0.62
                  ? Math.round(108 - ((spanRatio - 0.62) / 0.3) * (108 - 20))
                  : 108;
            diffText[aIdx + 1] += w;
            diffText[bIdx] -= w;
            diffTextCount[aIdx + 1] += 1;
            diffTextCount[bIdx] -= 1;
            // Typographic widow/orphan guard: penalize cutting a multi-column text interval
            // right after its first 1-2 columns or right before its last 1-2 columns so a
            // new utterance never dangles 1-2 syllables at the end of a band.
            if (bIdx - aIdx >= 3) {
              const denom = Math.max(1, ivW);
              const baseW = prefW[aIdx];
              const endW = prefW[bIdx];
              for (let k = aIdx + 1; k < bIdx; k++) {
                if (k - aIdx <= 2 || (prefW[k] - baseW) / denom < 0.22) {
                  if (edgeOrphanPen[k] < 68) edgeOrphanPen[k] = 68;
                } else {
                  break;
                }
              }
              for (let k = bIdx - 1; k > aIdx; k--) {
                if (bIdx - k <= 2 || (endW - prefW[k]) / denom < 0.22) {
                  if (edgeOrphanPen[k] < 68) edgeOrphanPen[k] = 68;
                } else {
                  break;
                }
              }
            }
          }
        }
      }
    }
    const cutPenalty = new Float64Array(numCols + 1);
    let accEmpty = 0;
    let accText = 0;
    let accTextCount = 0;
    for (let k = 1; k < numCols; k++) {
      accEmpty += diffEmpty[k];
      accText += diffText[k];
      accTextCount += diffTextCount[k];
      // Diminishing multi-tier cut penalty: cutting 2+ stacked text tiers (e.g. vad + text)
      // should not blindly override severe line-balance defects.
      const effectiveTextPen =
        accTextCount <= 1
          ? accText
          : Math.min(185, (accText / accTextCount) * (1 + 0.45 * (accTextCount - 1)));
      cutPenalty[k] = effectiveTextPen + edgeOrphanPen[k] + Math.min(36, accEmpty);
    }

    const breakCost = new Float64Array(numCols + 1);
    for (let k = 1; k < numCols; k++) {
      const pauseBonus =
        (colCollapsed[k - 1] ? 28 : 0) +
        (k < numCols && colCollapsed[k] ? 10 : 0);
      breakCost[k] =
        cutPenalty[k] - Math.min(spineUsage[k], 4) * 14 - pauseBonus;
    }

    if (prefW[numCols] <= availW0) {
      bands.push({ startIdx: 0, endIdx: numCols });
    } else {
      const estBands = Math.max(2, 1 + Math.ceil((prefW[numCols] - availW0) / availWRest));
      const targetFillRatio = Math.max(
        0.68,
        Math.min(0.94, prefW[numCols] / (availW0 + (estBands - 1) * availWRest))
      );
      const dp = new Float64Array(numCols + 1);
      dp.fill(Infinity);
      dp[numCols] = 0;
      const nextIdx = new Int32Array(numCols + 1);
      const BAND_BASE = 36;

      const elasticMaxFill = isLinear ? 1.0 : 1.07;
      for (let i = numCols - 1; i >= 0; i--) {
        const avail = i === 0 ? availW0 : availWRest;
        let maxK = i + 1;
        while (
          maxK < numCols &&
          prefW[maxK + 1] - prefW[i] <= avail * elasticMaxFill &&
          (isLinear || prefFloor[maxK + 1] - prefFloor[i] <= avail * 0.95)
        ) {
          maxK++;
        }
        let bestCost = Infinity;
        let bestK = maxK;
        for (let k = i + 1; k <= maxK; k++) {
          const runW = prefW[k] - prefW[i];
          const fill = runW / avail;
          const overCompress = fill > 1.0 ? 280 * Math.pow(fill - 1.0, 2) + 45 * (fill - 1.0) : 0;
          let cost: number;
          if (k === numCols) {
            const shortage = i > 0 ? Math.max(0, targetFillRatio - fill) : 0;
            const orphanGuard =
              i > 0 && fill < 0.55 ? 320 * Math.pow(0.55 - fill, 2) + 80 * (0.55 - fill) : 0;
            cost =
              BAND_BASE +
              overCompress +
              (i > 0 ? 280 * shortage * shortage + orphanGuard : 0);
          } else {
            const dev = Math.max(0, targetFillRatio - fill);
            const excess = Math.max(0, Math.min(1.0, fill) - targetFillRatio);
            const shortGuard =
              fill < 0.62 && k < maxK
                ? 520 * Math.pow(0.62 - fill, 2) +
                  (fill < 0.45 ? 900 * Math.pow(0.45 - fill, 2) : 0)
                : 0;
            cost =
              BAND_BASE +
              breakCost[k] +
              260 * dev * dev +
              75 * Math.pow(Math.max(0, 1 - fill), 2) +
              30 * excess * excess +
              overCompress +
              shortGuard +
              dp[k];
          }
          if (cost < bestCost) {
            bestCost = cost;
            bestK = k;
          }
        }
        dp[i] = bestCost;
        nextIdx[i] = bestK;
      }

      let cur = 0;
      while (cur < numCols) {
        const next = nextIdx[cur] > cur && nextIdx[cur] <= numCols ? nextIdx[cur] : cur + 1;
        bands.push({ startIdx: cur, endIdx: next });
        cur = next;
      }
    }
  }

  // Elastic spectrogram height in single-band interactive mode: clamp(108px, 28vh, 220px).
  // Multi-band views and offline exports retain fixed publication height.
  const baseSpecH = isTinyView ? 88 : 108;
  const SPEC_H = showSpec
    ? isInteractive && bands.length === 1 && viewportHeight > 0
      ? Math.round(Math.max(baseSpecH, Math.min(220, viewportHeight * 0.28)))
      : baseSpecH
    : 0;
  const ANCHOR_H = showSpec ? 8 : 0;
  const LINEAR_H = showSpec ? WAVE_H + SPEC_H + ANCHOR_H : showWave ? 34 : 11;

  // Precompute per-tier interval prefix-max-xmax (for exact O(log I + K_band) band slicing even with overlaps),
  // O(1) collapsed-column prefix sum, and O(1) non-empty-onset lookup for band boundary point deferral.
  const tierPrefixMaxXmax: Array<Float64Array | null> = tierMeta.map((tm, ti) => {
    if (!isTierVisible(ti) || tm.kind !== 'intervalTier' || tm.normalIvs.length === 0) return null;
    const arr = new Float64Array(tm.normalIvs.length);
    const nMax = tierNormalMaxIdx[ti]!;
    let mx = -Infinity;
    for (let i = 0; i < tm.normalIvs.length; i++) {
      const maxIdx = nMax[i];
      const sMax = maxIdx >= 0 ? spineT[maxIdx] : tm.normalIvs[i].xmax;
      if (sMax > mx) mx = sMax;
      arr[i] = mx;
    }
    return arr;
  });

  const prefCollapsed = new Int32Array(numCols + 1);
  for (let i = 0; i < numCols; i++) {
    prefCollapsed[i + 1] = prefCollapsed[i] + (colCollapsed[i] ? 1 : 0);
  }

  const spineHasNonEmptyOnset = new Uint8Array(spineT.length);
  for (let ti = 0; ti < tg.tiers.length; ti++) {
    if (!isTierVisible(ti)) continue;
    const tm = tierMeta[ti];
    if (tm.kind !== 'intervalTier') continue;
    const nMin = tierNormalMinIdx[ti]!;
    for (let ii = 0; ii < tm.normalIvs.length; ii++) {
      if (tm.normalIvs[ii].text === '') continue;
      const idx = nMin[ii];
      if (idx >= 0 && idx < spineHasNonEmptyOnset.length) {
        spineHasNonEmptyOnset[idx] = 1;
      }
    }
  }

  let curY = PAD_TOP + captionHeight;
  let totalSvgW = 0;

  const bandLayouts: BandLayout[] = bands.map((b, bandIndex) => {
    const gutterW = bandIndex === 0 ? GUTTER_FULL : GUTTER_SUBSEQUENT;
    const originX = PAD_X + gutterW;
    const startT = spineT[b.startIdx];
    const endT = spineT[b.endIdx];
    const bandCols = Math.max(0, b.endIdx - b.startIdx);

    // 1. Determine band total content width (including single-band interactive expansion)
    let rawBandW = 0;
    let collapsedSum = 0;
    let activeSum = 0;
    let activeColCount = 0;
    for (let i = b.startIdx; i < b.endIdx; i++) {
      rawBandW += dxWrap[i];
      if (colCollapsed[i]) collapsedSum += dxWrap[i];
      else {
        activeSum += dxWrap[i];
        activeColCount++;
      }
    }
    let bandContentW = Math.max(40, rawBandW);
    const isShortSingleBand =
      shortAudioMode &&
      isInteractive &&
      wrapMode === 'auto' &&
      bands.length === 1 &&
      totalDur > 0 &&
      totalDur <= 2.5;
    const bandAvailW = Math.max(120, targetWidth - PAD_X * 2 - gutterW - RIGHT_OVERHANG);
    if (!isLinear && bandCols > 0) {
      if (wrapMode === 'single' && singleLineAutoWidth) {
        // Content-driven single-line strip: derive width from actual annotation/audio density
        // rather than blindly stretching sparse pauses or exploding long monologues.
        const MIN_STRIP_W = Math.max(480, Math.min(bandAvailW, 680));
        const MAX_STRIP_W = 5800;
        if (rawBandW < MIN_STRIP_W && activeSum > 0) {
          // Gentle floor expansion for very short utterances without over-stretching
          const maxStretch = Math.min(MIN_STRIP_W, rawBandW * 1.45);
          bandContentW = Math.max(40, maxStretch);
        } else if (rawBandW > MAX_STRIP_W && activeSum > 0) {
          let activeFloorSum = 0;
          for (let i = b.startIdx; i < b.endIdx; i++) {
            if (!colCollapsed[i]) activeFloorSum += colFloor[i];
          }
          const targetActive = Math.max(activeFloorSum, MAX_STRIP_W - collapsedSum);
          bandContentW = Math.max(40, collapsedSum + targetActive);
        } else {
          bandContentW = Math.max(40, rawBandW);
        }
      } else if (
        wrapMode === 'single' ||
        (wrapMode === 'auto' && bands.length === 1 && isInteractive)
      ) {
        const rawTargetActive = maxBandContentW - collapsedSum;
        const targetActive = isShortSingleBand
          ? Math.max(
              0,
              Math.min(maxBandContentW, Math.max(660, Math.round(totalDur * 520))) - collapsedSum
            )
          : wrapMode === 'single' || (hasAudio && activeColCount <= 2)
            ? rawTargetActive
            : Math.min(rawTargetActive, 220 + activeColCount * 145);
        if (activeSum > 0 && targetActive > activeSum) {
          bandContentW = Math.max(40, collapsedSum + targetActive);
        } else if (
          wrapMode === 'single' &&
          allowSingleCompress &&
          activeSum > 0 &&
          targetActive < activeSum
        ) {
          let activeFloorSum = 0;
          for (let i = b.startIdx; i < b.endIdx; i++) {
            if (!colCollapsed[i]) activeFloorSum += colFloor[i];
          }
          const compressedActive = Math.max(activeFloorSum, targetActive);
          bandContentW = Math.max(40, collapsedSum + compressedActive);
        }
      } else if (wrapMode === 'auto' && bands.length > 1 && activeSum > 0) {
        // Publication-grade multi-band right-edge justification:
        // - Mildly over-budget bands (from DP elastic lookahead) smoothly compress to bandAvailW
        //   down to their readability floor.
        // - Non-last bands fill the full column measure (bandAvailW) so right edges align cleanly.
        // - Last band only justifies to bandAvailW when already nearly full (>= 85%),
        //   otherwise ends naturally at its own comfortable width like paragraph typography.
        const isLastBand = bandIndex === bands.length - 1;
        const fillRatio = rawBandW / bandAvailW;
        if (rawBandW > bandAvailW) {
          let bandFloorSum = 0;
          for (let i = b.startIdx; i < b.endIdx; i++) {
            bandFloorSum += colCollapsed[i] ? dxWrap[i] : colFloor[i];
          }
          bandContentW = Math.max(40, Math.max(bandAvailW, bandFloorSum));
        } else if (!isLastBand) {
          if (fillRatio >= 0.4) {
            bandContentW = bandAvailW;
          }
        } else if (fillRatio >= 0.85) {
          bandContentW = bandAvailW;
        } else {
          bandContentW = Math.max(40, Math.round(rawBandW));
        }
      }
    }

    // 2. Compute strictly physical linear track widths and piecewise-anchored elastic column widths
    const linearSegs: BandLinearSeg[] = [];
    const colW = new Float64Array(bandCols);

    if (bandCols > 0) {
      if (isLinear) {
        let cxLin = originX;
        for (let k = 0; k < bandCols; k++) {
          const gi = b.startIdx + k;
          const w = dx[gi];
          colW[k] = w;
          linearSegs.push({
            globalIdx: gi,
            t0: spineT[gi],
            t1: spineT[gi + 1],
            x0: cxLin,
            x1: cxLin + w,
            collapsed: false,
            isStretched: false
          });
          cxLin += w;
        }
        bandContentW = Math.max(40, cxLin - originX);
      } else {
        let activeTime = 0;
        let collapsedCount = 0;
        for (let i = b.startIdx; i < b.endIdx; i++) {
          if (colCollapsed[i]) collapsedCount++;
          else activeTime += spineT[i + 1] - spineT[i];
        }
        // Keep collapsed silence width identical between linear & elastic tracks whenever feasible
        const breakLinearW =
          collapsedCount === 0
            ? 0
            : activeColCount === 0
              ? bandContentW / collapsedCount
              : Math.min(
                  SILENCE_COLLAPSE_W,
                  Math.max(20, Math.floor((bandContentW * 0.4) / collapsedCount)),
                  Math.max(16, (bandContentW - 20) / collapsedCount)
                );
        const availLinearW =
          activeColCount === 0 ? 0 : Math.max(20, bandContentW - breakLinearW * collapsedCount);
        const linW = new Float64Array(bandCols);
        const fl = new Float64Array(bandCols);
        let totalActiveFloor = 0;
        for (let k = 0; k < bandCols; k++) {
          const gi = b.startIdx + k;
          const dt = spineT[gi + 1] - spineT[gi];
          if (colCollapsed[gi]) {
            linW[k] = breakLinearW;
            fl[k] = breakLinearW;
          } else {
            linW[k] =
              activeTime > 0
                ? (dt / activeTime) * availLinearW
                : availLinearW / Math.max(1, bandCols - collapsedCount);
            fl[k] = colFloor[gi];
            totalActiveFloor += fl[k];
          }
        }

        // Global Minimum-Shear Optimal Redistribution (O(N) Weighted PAVA Isotonic Projection):
        // Minimizes weighted sum of squared horizontal neck displacements sum_j w_j * (X[j] - X_lin[j])^2
        // subject to exact endpoints X[0]=0, X[n]=availLinearW, readability floors colW[k] >= fl[k],
        // and rigid preservation of collapsed silence widths.
        if (activeColCount === 0) {
          for (let k = 0; k < bandCols; k++) colW[k] = linW[k];
        } else if (totalActiveFloor >= availLinearW - 1e-6) {
          const scale = availLinearW / Math.max(1e-6, totalActiveFloor);
          for (let k = 0; k < bandCols; k++) {
            colW[k] = colCollapsed[b.startIdx + k] ? breakLinearW : fl[k] * scale;
          }
        } else {
          // Group boundaries separated by collapsed silence columns into rigid super-nodes
          // so collapsed columns always retain exact width `breakLinearW` (Y[k+1] === Y[k]).
          // Blend physical linear widths with normalized elastic natural widths (alpha = 0.60)
          // so short phonemes never collapse into skinny slivers next to giant long vowels,
          // while global PAVA still anchors multi-tier boundaries close to their linear positions.
          const ELASTIC_HARMONY_ALPHA = wrapMode === 'single' ? 0.5 : 0.62;
          let sumActiveDx = 0;
          for (let k = 0; k < bandCols; k++) {
            const gi = b.startIdx + k;
            if (!colCollapsed[gi]) sumActiveDx += dx[gi];
          }
          const numNodes = bandCols + 1;
          const prefLin = new Float64Array(numNodes);
          const prefFl = new Float64Array(numNodes);
          for (let k = 0; k < bandCols; k++) {
            const gi = b.startIdx + k;
            let targetColW = linW[k];
            if (!colCollapsed[gi] && sumActiveDx > 1e-6) {
              const normDx = (dx[gi] / sumActiveDx) * availLinearW;
              targetColW = (1 - ELASTIC_HARMONY_ALPHA) * linW[k] + ELASTIC_HARMONY_ALPHA * normDx;
            }
            prefLin[k + 1] = prefLin[k] + targetColW;
            prefFl[k + 1] = prefFl[k] + fl[k];
          }
          const totalSlack = Math.max(0, bandContentW - prefFl[bandCols]);

          // Build super-nodes (merging consecutive nodes across collapsed columns)
          const nodeGroup = new Int32Array(numNodes);
          let groupCount = 0;
          nodeGroup[0] = 0;
          for (let k = 0; k < bandCols; k++) {
            if (colCollapsed[b.startIdx + k]) {
              nodeGroup[k + 1] = groupCount;
            } else {
              groupCount++;
              nodeGroup[k + 1] = groupCount;
            }
          }
          const G = groupCount + 1;

          // Target Y[g] = weighted average of (prefLin[j] - prefFl[j]) over member boundaries j
          // Higher weight on multi-tier shared boundaries anchors major word/utterance lines closer to vertical.
          const grpSumWY = new Float64Array(G);
          const grpSumW = new Float64Array(G);
          for (let j = 0; j < numNodes; j++) {
            const g = nodeGroup[j];
            const gi = b.startIdx + j;
            const isEndpoint = j === 0 || j === bandCols;
            const usageW = isEndpoint ? 1e6 : spineUsage[gi] >= 2 ? 2.4 : 1.0;
            const yTarget = isEndpoint
              ? j === 0
                ? 0
                : totalSlack
              : prefLin[j] - prefFl[j];
            grpSumWY[g] += usageW * yTarget;
            grpSumW[g] += usageW;
          }

          // Pool Adjacent Violators Algorithm (PAVA) on internal groups [1 .. G-2] clamped to [0, totalSlack]
          interface PavaBlock {
            start: number;
            end: number;
            sumWY: number;
            sumW: number;
            val: number;
          }
          const stack: PavaBlock[] = [];
          for (let g = 1; g < G - 1; g++) {
            const w = grpSumW[g];
            const wy = grpSumWY[g];
            const rawVal = wy / Math.max(1e-9, w);
            const block: PavaBlock = {
              start: g,
              end: g,
              sumWY: wy,
              sumW: w,
              val: Math.max(0, Math.min(totalSlack, rawVal))
            };
            stack.push(block);
            while (stack.length >= 2) {
              const top = stack[stack.length - 1];
              const prev = stack[stack.length - 2];
              if (prev.val > top.val) {
                prev.end = top.end;
                prev.sumWY += top.sumWY;
                prev.sumW += top.sumW;
                prev.val = Math.max(0, Math.min(totalSlack, prev.sumWY / Math.max(1e-9, prev.sumW)));
                stack.pop();
              } else {
                break;
              }
            }
          }

          const grpY = new Float64Array(G);
          grpY[0] = 0;
          grpY[G - 1] = totalSlack;
          for (const blk of stack) {
            for (let g = blk.start; g <= blk.end; g++) {
              grpY[g] = blk.val;
            }
          }

          for (let k = 0; k < bandCols; k++) {
            if (colCollapsed[b.startIdx + k]) {
              colW[k] = breakLinearW;
            } else {
              const dy = Math.max(0, grpY[nodeGroup[k + 1]] - grpY[nodeGroup[k]]);
              colW[k] = fl[k] + dy;
            }
          }
        }

        let lx = originX;
        for (let k = 0; k < bandCols; k++) {
          const gi = b.startIdx + k;
          const w = linW[k];
          const elasticW = colW[k];
          const isStretched =
            !colCollapsed[gi] && w > 0.5 && elasticW / w > 1.6 && elasticW - w >= 8;
          linearSegs.push({
            globalIdx: gi,
            t0: spineT[gi],
            t1: spineT[gi + 1],
            x0: lx,
            x1: lx + w,
            collapsed: colCollapsed[gi],
            isStretched
          });
          lx += w;
        }
      }
    } else {
      linearSegs.push({
        globalIdx: b.startIdx,
        t0: startT,
        t1: endT,
        x0: originX,
        x1: originX + bandContentW,
        collapsed: false,
        isStretched: false
      });
    }

    const linearXForTime = (t: number) => {
      const n = linearSegs.length;
      if (n === 0) return originX;
      if (t <= linearSegs[0].t0) return linearSegs[0].x0;
      const last = linearSegs[n - 1];
      if (t >= last.t1) return last.x1;
      let lo = 0;
      let hi = n - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const seg = linearSegs[mid];
        if (t < seg.t0) hi = mid - 1;
        else if (t > seg.t1) lo = mid + 1;
        else {
          const dt = seg.t1 - seg.t0;
          return dt <= 0 ? seg.x0 : seg.x0 + ((t - seg.t0) / dt) * (seg.x1 - seg.x0);
        }
      }
      return originX;
    };

    const spineCols: SpineCol[] = [];
    let cx = originX;
    for (let i = b.startIdx; i <= b.endIdx; i++) {
      const isSliverEdge =
        !isLinear &&
        spineUsage[i] === 1 &&
        ((i > 0 && colIsCrossSliver[i - 1]) || (i < numCols && colIsCrossSliver[i]));
      spineCols.push({
        globalIdx: i,
        t: spineT[i],
        x: cx,
        label: tickStrings[i],
        usage: spineUsage[i],
        linearUsage: spineLinearUsage[i],
        elasticUsage: spineElasticUsage[i],
        labelVisible: false,
        ...(isSliverEdge ? { isSliverEdge: true } : {})
      });
      if (i < b.endIdx) cx += colW[i - b.startIdx];
    }
    bandContentW = Math.max(40, cx - originX);
    const bandTotalW = originX + bandContentW + RIGHT_OVERHANG + PAD_X;
    if (bandTotalW > totalSvgW) totalSvgW = bandTotalW;
    const xForGlobalIdx = (gi: number) => spineCols[gi - b.startIdx].x;
    const elasticXLocal = (t: number) => {
      const n = spineCols.length;
      if (n === 0) return originX;
      if (t <= spineCols[0].t) return spineCols[0].x;
      const last = spineCols[n - 1];
      if (t >= last.t) return last.x;
      let lo = 0;
      let hi = n - 2;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const c0 = spineCols[mid];
        const c1 = spineCols[mid + 1];
        if (t < c0.t) hi = mid - 1;
        else if (t > c1.t) lo = mid + 1;
        else {
          const dt = c1.t - c0.t;
          return dt <= 0 ? c0.x : c0.x + ((t - c0.t) / dt) * (c1.x - c0.x);
        }
      }
      return originX;
    };

    const placedTickXs: number[] = [];
    if (!hideTicks) {
      // -52° rotated 10.5px monospace labels need ~23px horizontal pitch (~18px normal clearance)
      // in standard/wide views so adjacent labels never crowd into a grey fence.
      const MIN_TICK_GAP = Math.ceil((isCompactView ? 20 : 23) * fontScale);
      const minMajorGap = Math.ceil((isCompactView ? 18 : 20) * fontScale);
      const minEndpointGap = Math.ceil(18 * fontScale);
      const tickOrder = spineCols.map((col, idx) => {
        let prio = 0;
        if (Math.abs(col.t - tg.xmin) <= TIME_EPS || Math.abs(col.t - tg.xmax) <= TIME_EPS) prio = 4;
        else if (idx === 0 || idx === spineCols.length - 1) prio = 3;
        else if (col.usage >= 3) prio = 2;
        else if (col.usage >= 2) prio = 1;
        return { idx, x: col.x, prio };
      });
      tickOrder.sort((a, b2) => b2.prio - a.prio || a.idx - b2.idx);
      for (const item of tickOrder) {
        const minGap =
          item.prio >= 3 ? minEndpointGap : item.prio >= 2 ? minMajorGap : MIN_TICK_GAP;
        if (
          checkAndInsertSortedTickX(placedTickXs, item.x, minGap) ||
          (item.idx === 0 && placedTickXs.length === 0)
        ) {
          spineCols[item.idx].labelVisible = true;
          if (placedTickXs.length === 0) placedTickXs.push(item.x);
        }
      }
    }

    const isoTimeSet = new Set<number>();
    for (let ti = 0; ti < tg.tiers.length; ti++) {
      if (!isTierVisible(ti)) continue;
      if (hasMixedTiers && tierScales[ti] === 'linear') continue;
      const tm = tierMeta[ti];
      if (tm.kind !== 'textTier') continue;
      const pts = tm.finitePts;
      // Binary search first point with number >= startT - TIME_EPS
      let pLo = 0;
      let pHi = pts.length;
      const minT = startT - TIME_EPS;
      while (pLo < pHi) {
        const mid = (pLo + pHi) >>> 1;
        if (pts[mid].number < minT) pLo = mid + 1;
        else pHi = mid;
      }
      const pIdxs = tierPtIdx[ti]!;
      const maxT = endT + TIME_EPS;
      for (let pi = pLo; pi < pts.length; pi++) {
        const t = pts[pi].number;
        if (t > maxT) break;
        if ((bandIndex === 0 ? t >= minT : t > startT) && pIdxs[pi] < 0) {
          isoTimeSet.add(t);
        }
      }
    }
    const isoTimes = Array.from(isoTimeSet).sort((a, b2) => a - b2);
    const isoLabels: string[] = hideTicks
      ? isoTimes.map(() => '')
      : isoTimes.map(
          (t) =>
            globalIsoLabelMap.get(t) ??
            formatDisplayTick(t - timeOffset, tickPrecision, tickFixedDecimals)
        );
    const isolatedPointTicks: IsolatedPointTick[] = [];
    const isoTickGap = Math.ceil(19 * fontScale);
    for (let i = 0; i < isoTimes.length; i++) {
      const t = isoTimes[i];
      const x = isLinear ? linearXForTime(t) : elasticXLocal(t);
      const label = isoLabels[i];
      const labelVisible = !hideTicks && checkAndInsertSortedTickX(placedTickXs, x, isoTickGap);
      isolatedPointTicks.push({ t, x, label, labelVisible });
    }

    // Dynamic neck height based on maximum horizontal shear in this band (strict straight-line legibility)
    let maxShear = 0;
    if (!isLinear) {
      for (let i = 0; i < spineCols.length; i++) {
        const col = spineCols[i];
        const shear = Math.abs(linearXForTime(col.t) - col.x);
        if (shear > maxShear) maxShear = shear;
      }
    }
    const maxPrimaryNeckH = wrapMode === 'single' ? 54 : 46;
    const bandNeckH = isLinear
      ? LINEAR_NECK_H
      : Math.round(
          Math.max(
            18,
            Math.min(maxPrimaryNeckH, 18 + Math.max(0, maxShear - 18) * 0.2)
          )
        );
    const secondaryNeckH = Math.round(
      Math.max(12, Math.min(24, 12 + Math.max(0, maxShear - 18) * 0.09))
    );

    const linearY = curY;
    const waveY = linearY;
    const specY = linearY + WAVE_H;
    const anchorY = specY + SPEC_H;
    const acousticBotY = linearY + LINEAR_H;

    const tiersLayout = new Array<TierLayout | undefined>(tg.tiers.length);

    const layoutSingleTier = (ti: number, tierScale: TierScaleMode, tierY: number): number => {
      const tier = tg.tiers[ti];
      const tm = tierMeta[ti];
      const isTierLinear = tierScale === 'linear';
      const xForIdxOrT = (gi: number, t: number) => {
        if (isTierLinear) return linearXForTime(t);
        if (gi >= b.startIdx && gi <= b.endIdx) return xForGlobalIdx(gi);
        return elasticXLocal(t);
      };

      if (tm.kind === 'intervalTier') {
        const visibleIvs: VisibleInterval[] = [];
        const baseLaneH = Math.round(32 * fontScale);
        const laneMaxH = new Array<number>(tm.laneCount).fill(baseLaneH);
        const normalIvs = tm.normalIvs;
        const nMin = tierNormalMinIdx[ti]!;
        const nMax = tierNormalMaxIdx[ti]!;
        const pMax = tierPrefixMaxXmax[ti];
        // Binary search first interval whose prefix-max snapped xmax > startT (O(log I), exact even with overlaps)
        let ivStart = 0;
        if (pMax && normalIvs.length > 0) {
          let lo = 0;
          let hi = normalIvs.length;
          while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (pMax[mid] <= startT) lo = mid + 1;
            else hi = mid;
          }
          ivStart = lo;
        }
        const stopXmin = endT + TIME_EPS;
        for (let ii = ivStart; ii < normalIvs.length; ii++) {
          const iv = normalIvs[ii];
          if (iv.xmin > stopXmin) break;
          const aIdx = nMin[ii];
          const bIdx = nMax[ii];
          const ivMinT = aIdx >= 0 ? spineT[aIdx] : iv.xmin;
          const ivMaxT = bIdx >= 0 ? spineT[bIdx] : iv.xmax;
          if (ivMaxT <= startT || ivMinT >= endT) continue;
          const clippedLeft = ivMinT < startT;
          const clippedRight = ivMaxT > endT;
          const x0 = clippedLeft ? originX : xForIdxOrT(aIdx, iv.xmin);
          const x1 = clippedRight ? originX + bandContentW : xForIdxOrT(bIdx, iv.xmax);
          const w = Math.max(1.5, x1 - x0);
          const showText = !clippedLeft && iv.text !== '';
          const horizMargin = isTierLinear
            ? (w < 72 ? 4 : Math.min(10, Math.max(5, Math.round(w * 0.14))))
            : Math.min(14, Math.max(w <= 24 ? 5 : 8, Math.round(w * 0.2)));
          const richMaxW = Math.max(14, w - horizMargin);
          let rich: RichTextLayout | null = null;
          if (showText) {
            const unwrapped = pass1UnwrappedCache.get(iv.text);
            const spaceMargin =
              pass1SpaceUpgradeExtra > 0 &&
              (iv.text.indexOf(' ') !== -1 || iv.text.indexOf('\\') !== -1)
                ? pass1SpaceUpgradeExtra
                : 0;
            if (
              unwrapped &&
              unwrapped.lines.length === 1 &&
              unwrapped.lines[0].tokens.length > 0 &&
              unwrapped.width + spaceMargin <= richMaxW
            ) {
              rich = unwrapped;
            } else {
              rich = layoutRichText(iv.text, richMaxW, textFontMeasure, mode, effectiveRichOpts);
            }
          }
          const needH = rich
            ? Math.max(baseLaneH, rich.height + Math.round((rich.gloss ? 16 : 12) * fontScale))
            : baseLaneH;
          if (needH > laneMaxH[iv.lane]) laneMaxH[iv.lane] = needH;

          const segT0 = Math.max(ivMinT, startT);
          const segT1 = Math.min(ivMaxT, endT);
          const linW = Math.max(0, linearXForTime(segT1) - linearXForTime(segT0));
          // O(1) collapsed column check via prefix sum
          const colA = Math.max(b.startIdx, aIdx >= 0 ? aIdx : lowerBoundNum(spineT, segT0));
          const colB = Math.min(b.endIdx, bIdx >= 0 ? bIdx : upperBoundNum(spineT, segT1) - 1);
          const hasCollapsedCol = colB > colA && prefCollapsed[colB] - prefCollapsed[colA] > 0;
          const stretchRatio = !isTierLinear && !hasCollapsedCol && linW > 0.5 ? w / linW : 1;
          const isStretched =
            !isTierLinear && !hasCollapsedCol && stretchRatio > 1.6 && w - linW >= 8;

          visibleIvs.push({
            iv,
            x0,
            x1,
            w,
            clippedLeft,
            clippedRight,
            rich,
            linW,
            stretchRatio,
            isStretched
          });
        }

        const visibleZeros: VisibleZero[] = [];
        if (tm.zeroIvs.length > 0) {
          const zIdxs = tierZeroIdx[ti]!;
          let zLo = 0;
          let zHi = tm.zeroIvs.length;
          const minZt = startT - TIME_EPS;
          while (zLo < zHi) {
            const mid = (zLo + zHi) >>> 1;
            if (tm.zeroIvs[mid].xmin < minZt) zLo = mid + 1;
            else zHi = mid;
          }
          const maxZt = endT + TIME_EPS;
          for (let zi = zLo; zi < tm.zeroIvs.length; zi++) {
            const iv = tm.zeroIvs[zi];
            if (iv.xmin > maxZt) break;
            const zIdx = zIdxs[zi];
            const zt = zIdx >= 0 ? spineT[zIdx] : iv.xmin;
            if ((bandIndex === 0 ? zt >= startT : zt > startT) && zt <= endT) {
              visibleZeros.push({
                iv,
                x: xForIdxOrT(zIdx, iv.xmin),
                rich:
                  iv.text !== ''
                    ? layoutRichText(iv.text, 120, ptFontMeasure, mode, effectiveRichOpts)
                    : null
              });
            }
          }
        }

        const laneOffsets: number[] = [];
        let totalH = 0;
        for (let l = 0; l < tm.laneCount; l++) {
          laneOffsets.push(totalH);
          totalH += laneMaxH[l];
        }
        if (visibleZeros.length > 0 && totalH < 36) totalH = 36;

        const headerBox = { x: PAD_X, y: tierY, w: gutterW - 8, h: totalH };
        const midY = tierY + totalH / 2;
        const nameEditBox = { x: PAD_X + 44, y: midY - 12, w: Math.max(66, gutterW - 52), h: 24 };

        tiersLayout[ti] = {
          tierIndex: ti,
          tier,
          meta: tm,
          scaleMode: tierScale,
          y: tierY,
          h: totalH,
          midY,
          headerBox,
          nameEditBox,
          laneOffsets,
          laneHeights: laneMaxH,
          visibleIvs,
          visibleZeros
        };
        return totalH;
      }

      const bandLeft = originX;
      const bandRight = originX + bandContentW;

      const includeStartBoundary = bandIndex === 0 || spineHasNonEmptyOnset[b.startIdx] === 1;
      const hasNextBand = bandIndex < bands.length - 1;
      const deferEndBoundary =
        hasNextBand && endT < tg.xmax && spineHasNonEmptyOnset[b.endIdx] === 1;

      const maxFlagW = Math.min(184, Math.max(88, bandContentW));
      const visiblePts: VisiblePoint[] = [];
      if (tm.finitePts.length > 0) {
        const pIdxs = tierPtIdx[ti]!;
        let pLo = 0;
        let pHi = tm.finitePts.length;
        const minPt = startT - TIME_EPS;
        while (pLo < pHi) {
          const mid = (pLo + pHi) >>> 1;
          if (tm.finitePts[mid].number < minPt) pLo = mid + 1;
          else pHi = mid;
        }
        const maxPt = endT + TIME_EPS;
        for (let pi = pLo; pi < tm.finitePts.length; pi++) {
          const pt = tm.finitePts[pi];
          if (pt.number > maxPt) break;
          const pIdx = pIdxs[pi];
          const pT = pIdx >= 0 ? spineT[pIdx] : pt.number;
          if (
            !(includeStartBoundary ? pT >= startT : pT > startT) ||
            !(deferEndBoundary ? pT < endT : pT <= endT)
          ) {
            continue;
          }
          const x = isTierLinear ? linearXForTime(pt.number) : xForIdxOrT(pIdx, pt.number);
          const rich =
            pt.mark !== ''
              ? layoutRichText(pt.mark, Math.max(48, maxFlagW - 10), ptFontMeasure, mode, effectiveRichOpts)
              : null;
          const boxW = rich ? Math.max(18, Math.ceil(rich.width) + 10) : 0;
          const boxH = rich ? Math.max(20, rich.height + 6) : 0;
          let bx = x - boxW / 2;
          if (bx + boxW > bandRight) bx = bandRight - boxW;
          if (bx < bandLeft) bx = bandLeft;
          visiblePts.push({ pt, x, bx, rich, boxW, boxH, level: 0 });
        }
      }

      const levelRightEdge: number[] = [];
      const levelMaxH: number[] = [];
      for (const vp of visiblePts) {
        if (!vp.rich) {
          vp.level = -1;
          continue;
        }
        const left = vp.bx;
        const right = vp.bx + vp.boxW;
        let lvl = 0;
        while (lvl < levelRightEdge.length && levelRightEdge[lvl] + 3 > left) lvl++;
        vp.level = lvl;
        levelRightEdge[lvl] = right;
        levelMaxH[lvl] = Math.max(levelMaxH[lvl] || 0, vp.boxH);
      }

      const wireOffsetY = 12;
      let extraStemH = 14;
      const levelY: number[] = [];
      for (let l = 0; l < levelMaxH.length; l++) {
        const top =
          wireOffsetY +
          11 +
          (l === 0 ? 0 : levelY[l - 1] - wireOffsetY - 11 + levelMaxH[l - 1] + 5);
        levelY.push(top);
        extraStemH = top + levelMaxH[l] + 4;
      }
      const totalH = Math.max(28, extraStemH);
      const wireY = tierY + wireOffsetY;
      const headerBox = { x: PAD_X, y: wireY - 12, w: gutterW - 8, h: 24 };
      const nameEditBox = { x: PAD_X + 44, y: wireY - 12, w: Math.max(66, gutterW - 52), h: 24 };

      tiersLayout[ti] = {
        tierIndex: ti,
        tier,
        meta: tm,
        scaleMode: tierScale,
        y: tierY,
        h: totalH,
        wireY,
        midY: wireY,
        headerBox,
        nameEditBox,
        visiblePts,
        levelY
      };
      return totalH;
    };

    const transitionNecks: TransitionNeck[] = [];
    const coordSlices: BandCoordSlice[] = [];
    let neckTopY = acousticBotY;
    let neckBotY = acousticBotY + bandNeckH;
    let tickSpineTopY = neckBotY;
    let tickSpineBotY = neckBotY + SPINE_H;
    let tiersTopY = tickSpineBotY;
    let tiersBottomY = tiersTopY;

    if (!hasMixedTiers || displayOrder.length === 0) {
      // Pure all-linear or pure all-elastic layout (100% pixel-identical to legacy geometry)
      neckTopY = acousticBotY;
      neckBotY = neckTopY + bandNeckH;
      tickSpineTopY = neckBotY;
      tickSpineBotY = tickSpineTopY + SPINE_H;
      tiersTopY = tickSpineBotY;

      let ty = tiersTopY;
      for (const ti of displayOrder) {
        const h = layoutSingleTier(ti, isLinear ? 'linear' : 'elastic', ty);
        ty += h + TIER_GAP;
      }
      if (displayOrder.length === 0) ty += 28;
      else ty -= TIER_GAP;
      tiersBottomY = ty;

      if (isLinear) {
        coordSlices.push({ kind: 'linear', y0: linearY, y1: neckBotY });
        coordSlices.push({ kind: 'tick-spine', y0: tickSpineTopY, y1: tickSpineBotY });
        coordSlices.push({ kind: 'linear', y0: tiersTopY, y1: tiersBottomY });
      } else {
        transitionNecks.push({
          neckIndex: 0,
          direction: 'l2e',
          topY: neckTopY,
          botY: neckBotY,
          isPrimary: true
        });
        coordSlices.push({ kind: 'linear', y0: linearY, y1: neckTopY });
        coordSlices.push({
          kind: 'neck-l2e',
          y0: neckTopY,
          y1: neckBotY,
          neckIndex: 0,
          isPrimary: true
        });
        coordSlices.push({ kind: 'tick-spine', y0: tickSpineTopY, y1: tickSpineBotY });
        coordSlices.push({ kind: 'elastic', y0: tiersTopY, y1: tiersBottomY });
      }
    } else {
      // Genuine mixed-scale layout: group contiguous same-coordinate tiers into Coordinate Runs
      // and insert automatic transition necks only where coordinate spaces switch.
      const runs: Array<{ mode: TierScaleMode; tierIndices: number[] }> = [];
      for (const ti of displayOrder) {
        const m = tierScales[ti];
        const prev = runs[runs.length - 1];
        if (prev && prev.mode === m) prev.tierIndices.push(ti);
        else runs.push({ mode: m, tierIndices: [ti] });
      }

      const NECK_STUB = 3;
      let curBandY = acousticBotY;
      let prevSpace: TierScaleMode = 'linear';
      let hasPlacedPrimary = false;
      let firstTierY = -1;

      // Start with the top acoustic linear slice
      coordSlices.push({ kind: 'linear', y0: linearY, y1: curBandY });

      for (let ri = 0; ri < runs.length; ri++) {
        const run = runs[ri];
        if (run.mode !== prevSpace) {
          const dir: 'l2e' | 'e2l' = prevSpace === 'linear' ? 'l2e' : 'e2l';
          const isPrimary = !hasPlacedPrimary && dir === 'l2e';
          const nH = isPrimary ? bandNeckH : secondaryNeckH;

          // Leave a crisp 3px vertical stub below the previous tier run before slanting
          if (ri > 0) {
            curBandY += NECK_STUB;
            const prevSlice = coordSlices[coordSlices.length - 1];
            if (prevSlice && prevSlice.kind === prevSpace) {
              prevSlice.y1 = curBandY;
            }
          }

          const nTop = curBandY;
          const nBot = nTop + nH;
          const neckIndex = transitionNecks.length;
          transitionNecks.push({
            neckIndex,
            direction: dir,
            topY: nTop,
            botY: nBot,
            isPrimary
          });
          coordSlices.push({
            kind: dir === 'l2e' ? 'neck-l2e' : 'neck-e2l',
            y0: nTop,
            y1: nBot,
            neckIndex,
            isPrimary
          });
          curBandY = nBot;

          if (isPrimary) {
            neckTopY = nTop;
            neckBotY = nBot;
            tickSpineTopY = curBandY;
            tickSpineBotY = curBandY + SPINE_H;
            coordSlices.push({ kind: 'tick-spine', y0: tickSpineTopY, y1: tickSpineBotY });
            curBandY = tickSpineBotY;
            hasPlacedPrimary = true;
          } else {
            // Leave a crisp 3px vertical landing stub above the next tier run after slanting
            const runSliceStart = curBandY;
            curBandY += NECK_STUB;
            coordSlices.push({ kind: run.mode, y0: runSliceStart, y1: curBandY });
          }
          prevSpace = run.mode;
        } else if (ri === 0 && run.mode === 'linear') {
          // Linear tiers directly below acoustic track: 8px crisp vertical connector
          curBandY += LINEAR_NECK_H;
        }

        const runSliceStartY = curBandY;
        let ty = curBandY;
        if (firstTierY < 0) firstTierY = ty;
        for (let k = 0; k < run.tierIndices.length; k++) {
          const ti = run.tierIndices[k];
          const h = layoutSingleTier(ti, run.mode, ty);
          ty += h;
          if (k < run.tierIndices.length - 1) ty += TIER_GAP;
        }
        curBandY = ty;

        const lastSlice = coordSlices[coordSlices.length - 1];
        if (lastSlice && lastSlice.kind === run.mode) {
          lastSlice.y1 = curBandY;
        } else {
          coordSlices.push({ kind: run.mode, y0: runSliceStartY, y1: curBandY });
        }
      }

      tiersTopY = firstTierY >= 0 ? firstTierY : tickSpineBotY;
      tiersBottomY = curBandY;
    }

    const bandObj: BandLayout = {
      bandIndex,
      startIdx: b.startIdx,
      endIdx: b.endIdx,
      startT,
      endT,
      gutterW,
      originX,
      bandContentW,
      linearY,
      linearH: LINEAR_H,
      waveY,
      waveH: WAVE_H,
      specY,
      specH: SPEC_H,
      anchorY,
      anchorH: ANCHOR_H,
      neckTopY,
      neckBotY,
      tickSpineTopY,
      tickSpineBotY,
      tiersTopY,
      tiersBottomY,
      transitionNecks,
      coordSlices,
      hasMixedScales: hasMixedTiers,
      hasAnyElasticTier: visibleElasticCount > 0,
      hasAnyLinearTier: visibleLinearCount > 0,
      effectiveScaleMode,
      spineCols,
      isolatedPointTicks,
      linearSegs,
      linearXForTime,
      tiersLayout,
      displayOrder,
      finestIntervalTierIdx
    };
    curY = tiersBottomY + BAND_GAP;
    return bandObj;
  });

  const maxTransitionNecks = bandLayouts.reduce(
    (acc, band) => Math.max(acc, band.transitionNecks.length),
    0
  );

  const baseWidth = Math.max(260, Math.ceil(totalSvgW));
  const baseBottomY = Math.ceil(curY - BAND_GAP + scaleBarExtraH);
  let legendItems: LegendCatalogItem[] | null = null;
  let legendLayout: EmbeddedLegendLayout | null = null;

  if (legendConfig && legendConfig.mode !== 'off') {
    legendItems = collectActiveLegendItems(
      tg,
      { bands: bandLayouts, scaleMode: effectiveScaleMode },
      {
        isExport: true,
        lang: legendConfig.lang,
        hasAudio: legendConfig.hasAudio,
        analysis: legendConfig.analysis,
        maxFreq: legendConfig.maxFreq,
        specStrategy: legendConfig.specStrategy,
        waveformOpacity: legendConfig.waveformOpacity,
        specOpacity: legendConfig.specOpacity,
        pitchOpacity: legendConfig.pitchOpacity,
        formantOpacity: legendConfig.formantOpacity,
        f0ScaleMode: legendConfig.f0ScaleMode,
        trigraphMode: legendConfig.trigraphMode,
        hideMetaSymbols: legendConfig.hideMetaSymbols,
        hideStretchCues: legendConfig.hideStretchCues
      }
    );
    legendLayout = computeLegendLayout(legendItems, {
      legendMode: legendConfig.mode,
      lang: legendConfig.lang,
      scaleMode: effectiveScaleMode,
      figureWidth: baseWidth,
      padX: PAD_X,
      topY: baseBottomY,
      fontScale
    });
  }

  const legendExtraH = legendLayout ? legendLayout.height : 0;

  return {
    width: baseWidth,
    height: Math.max(120, Math.ceil(baseBottomY + legendExtraH + PAD_BOTTOM)),
    padX: PAD_X,
    padTop: PAD_TOP,
    padBottom: PAD_BOTTOM,
    captionHeight,
    scaleBarExtraH,
    hideTicks,
    tickPrecision,
    tickFixedDecimals,
    zeroTimeOffset: timeOffset,
    isTinyView,
    scaleMode,
    effectiveScaleMode,
    tierScales,
    maxTransitionNecks,
    legendItems,
    legendLayout,
    spineT,
    tToIdx,
    colCollapsed,
    bands: bandLayouts
  };
}

export function elasticXInBand(band: BandLayout, t: number): number {
  const cols = band.spineCols;
  const n = cols.length;
  if (n === 0) return band.originX;
  if (t <= cols[0].t) return cols[0].x;
  const last = cols[n - 1];
  if (t >= last.t) return last.x;
  let lo = 0;
  let hi = n - 2;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const c0 = cols[mid];
    const c1 = cols[mid + 1];
    if (t < c0.t) hi = mid - 1;
    else if (t > c1.t) lo = mid + 1;
    else {
      const dt = c1.t - c0.t;
      return dt <= 0 ? c0.x : c0.x + ((t - c0.t) / dt) * (c1.x - c0.x);
    }
  }
  return band.originX;
}

export function timeFromElasticX(band: BandLayout, x: number): number {
  const cols = band.spineCols;
  const n = cols.length;
  if (n === 0) return 0;
  if (x <= cols[0].x) return cols[0].t;
  const last = cols[n - 1];
  if (x >= last.x) return last.t;
  let lo = 0;
  let hi = n - 2;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const c0 = cols[mid];
    const c1 = cols[mid + 1];
    if (x < c0.x) hi = mid - 1;
    else if (x > c1.x) lo = mid + 1;
    else {
      const dx = c1.x - c0.x;
      return dx <= 0 ? c0.t : c0.t + ((x - c0.x) / dx) * (c1.t - c0.t);
    }
  }
  return last.t;
}

export function timeFromLinearX(band: BandLayout, x: number): number {
  const segs = band.linearSegs;
  const n = segs.length;
  if (n === 0) return band.startT;
  if (x <= segs[0].x0) return segs[0].t0;
  const last = segs[n - 1];
  if (x >= last.x1) return last.t1;
  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const seg = segs[mid];
    if (x < seg.x0) hi = mid - 1;
    else if (x > seg.x1) lo = mid + 1;
    else {
      const w = seg.x1 - seg.x0;
      return w <= 0 ? seg.t0 : seg.t0 + ((x - seg.x0) / w) * (seg.t1 - seg.t0);
    }
  }
  return last.t1;
}

export function getTierScaleInBand(band: BandLayout, tierIndex: number): TierScaleMode {
  const tl = band.tiersLayout[tierIndex];
  if (tl) return tl.scaleMode;
  return band.effectiveScaleMode === 'linear' ? 'linear' : 'elastic';
}

export function xForTierTime(band: BandLayout, tierIndex: number, t: number): number {
  return getTierScaleInBand(band, tierIndex) === 'linear'
    ? band.linearXForTime(t)
    : elasticXInBand(band, t);
}

export function timeFromTierX(band: BandLayout, tierIndex: number, x: number): number {
  return getTierScaleInBand(band, tierIndex) === 'linear'
    ? timeFromLinearX(band, x)
    : timeFromElasticX(band, x);
}

export interface SmartMixedScaleOptions {
  targetWidth?: number;
  fontScale?: number;
  hiddenTierIndices?: number[];
}

const ACOUSTIC_EVENT_TIER_RE =
  /event|burst|vot|onset|offset|acoustic|peak|f0|pitch|burst|release|爆破|事件|声学|极值/i;

/**
 * Automatically classifies tiers into 'linear' (1:1) vs 'elastic' (dual-scale) based on
 * linear-scale text crowding / overflow rate and tier granularity:
 * - Coarse tiers (utterances, sentences, words) and sparse acoustic-event point tiers -> 'linear'
 * - High-density phone / IPA / syllable tiers with text overflow at 1:1 scale -> 'elastic'
 */
const COARSE_TIER_NAME_RE =
  /(?:^|[_\s\-.])(vad|utterance|utt|turn|sent|sentence|phrase|clause|orth|ortho|transcript|transcription|text|speaker|spk)(?:$|[_\s\-.0-9])|话轮|句子|语句|转写|文本|说话人/i;
const FINE_PHONETIC_TIER_NAME_RE =
  /(?:^|[_\s\-.])(phone|phones|phoneme|phonemes|ipa|seg|segment|segments|allophone|initial|final|onset|rime|mora)(?:$|[_\s\-.0-9])|音素|音段|声韵|音标/i;
const PARALINGUISTIC_LABEL_RE =
  /^\[[^\]]{1,20}\]$|^(sil|silence|sp|spn|speech|whisper|breath|sigh|cough|laugh|chuckle|tsk|click|noise|pause|<eps>|<sil>|<sp>)$/i;

export function computeSmartMixedTierScales(
  tg: TextGrid,
  opts: SmartMixedScaleOptions | number = {}
): Record<string, TierScaleMode> {
  const result: Record<string, TierScaleMode> = {};
  if (!tg.tiers.length) return result;

  const parsedOpts: SmartMixedScaleOptions =
    typeof opts === 'number' ? {} : opts;
  const targetWidth = parsedOpts.targetWidth ?? 1080;
  const fontScale = parsedOpts.fontScale ?? 1;
  const hiddenSet = new Set(parsedOpts.hiddenTierIndices ?? []);
  const totalDur = Math.max(
    0.05,
    (Number.isFinite(tg.xmax) ? tg.xmax : 1) - (Number.isFinite(tg.xmin) ? tg.xmin : 0)
  );
  const contentW = Math.max(240, targetWidth - 180);
  const estPxPerSec =
    typeof opts === 'number' && Number.isFinite(opts) && opts > 20
      ? opts
      : Math.max(180, Math.min(360, contentW / Math.min(totalDur, 4.5)));

  const textFont =
    fontScale !== 1 ? `${(12.5 * fontScale).toFixed(2)}px ${IPA_FONT_STACK}` : FONT_TEXT;
  const ptFont =
    fontScale !== 1 ? `${(11.5 * fontScale).toFixed(2)}px ${IPA_FONT_STACK}` : FONT_PT;

  interface TierMetrics {
    ti: number;
    key: string;
    name: string;
    kind: Tier['kind'];
    count: number;
    overflowRate: number;
    rawOverflowRate: number;
    avgDur: number;
    medianDur: number;
    coarseHint: boolean;
    fineHint: boolean;
    assigned: TierScaleMode;
  }

  const metrics: TierMetrics[] = [];

  for (let ti = 0; ti < tg.tiers.length; ti++) {
    const tier = tg.tiers[ti];
    const key = resolveTierScaleKey(tg, ti);
    const coarseHint = COARSE_TIER_NAME_RE.test(tier.name);
    const fineHint = FINE_PHONETIC_TIER_NAME_RE.test(tier.name);

    if (tier.kind === 'intervalTier') {
      const nonEmpty = tier.intervals.filter(
        (iv) =>
          Number.isFinite(iv.xmin) &&
          Number.isFinite(iv.xmax) &&
          iv.xmax > iv.xmin &&
          iv.text.trim() !== ''
      );
      if (nonEmpty.length === 0) {
        metrics.push({
          ti,
          key,
          name: tier.name,
          kind: tier.kind,
          count: 0,
          overflowRate: 0,
          rawOverflowRate: 0,
          avgDur: totalDur,
          medianDur: totalDur,
          coarseHint,
          fineHint,
          assigned: 'linear'
        });
        continue;
      }

      let rawOverflowCount = 0;
      let weightedOverflow = 0;
      let weightSum = 0;
      let durSum = 0;
      const durs: number[] = [];

      for (const iv of nonEmpty) {
        const dt = iv.xmax - iv.xmin;
        durSum += dt;
        durs.push(dt);
        const trimmed = iv.text.trim();
        const isMetaLabel = PARALINGUISTIC_LABEL_RE.test(trimmed);
        // Paralinguistic tags ([breath], whisper, speech) in coarse VAD/utterance tiers
        // should not trick the classifier into treating a coarse tier as a dense phone tier.
        const itemWeight = isMetaLabel ? 0.3 : 1.0;
        weightSum += itemWeight;

        const linW = dt * estPxPerSec;
        const needW = measurePx(trimmed, textFont) + 12;
        if (needW > linW * 1.05 || linW < 18) {
          rawOverflowCount++;
          weightedOverflow += itemWeight;
        }
      }

      durs.sort((a, b) => a - b);
      const medianDur = durs[durs.length >> 1];
      const rawOverflowRate = rawOverflowCount / nonEmpty.length;
      const overflowRate = weightSum > 1e-6 ? weightedOverflow / weightSum : rawOverflowRate;
      const avgDur = durSum / nonEmpty.length;

      const overflowThresh = coarseHint ? 0.34 : fineHint ? 0.16 : 0.22;
      const isElastic =
        overflowRate >= overflowThresh ||
        (nonEmpty.length >= 4 && medianDur < 0.13 && overflowRate >= 0.1) ||
        (fineHint && medianDur < 0.16 && rawOverflowRate >= 0.12);

      metrics.push({
        ti,
        key,
        name: tier.name,
        kind: tier.kind,
        count: nonEmpty.length,
        overflowRate,
        rawOverflowRate,
        avgDur,
        medianDur,
        coarseHint,
        fineHint,
        assigned: isElastic ? 'elastic' : 'linear'
      });
    } else {
      const pts = tier.points
        .filter((p) => Number.isFinite(p.number))
        .slice()
        .sort((a, b) => a.number - b.number);
      const marked = pts.filter((p) => p.mark.trim() !== '');
      if (marked.length < 2) {
        metrics.push({
          ti,
          key,
          name: tier.name,
          kind: tier.kind,
          count: pts.length,
          overflowRate: 0,
          rawOverflowRate: 0,
          avgDur: totalDur,
          medianDur: totalDur,
          coarseHint,
          fineHint,
          assigned: 'linear'
        });
        continue;
      }
      const widths = marked.map((p) =>
        Math.max(18, Math.ceil(measurePx(p.mark.trim(), ptFont)) + 10)
      );
      let crowdPairs = 0;
      for (let i = 0; i < marked.length - 1; i++) {
        const dxLin = (marked[i + 1].number - marked[i].number) * estPxPerSec;
        const needDist = (widths[i] + widths[i + 1]) / 2 + 3;
        if (dxLin < needDist) crowdPairs++;
      }
      const crowdRate = crowdPairs / (marked.length - 1);
      const acousticHint = ACOUSTIC_EVENT_TIER_RE.test(tier.name);
      const isElastic = !acousticHint && crowdRate >= 0.35;
      metrics.push({
        ti,
        key,
        name: tier.name,
        kind: tier.kind,
        count: pts.length,
        overflowRate: crowdRate,
        rawOverflowRate: crowdRate,
        avgDur: totalDur / Math.max(1, pts.length),
        medianDur: totalDur / Math.max(1, pts.length),
        coarseHint,
        fineHint,
        assigned: isElastic ? 'elastic' : 'linear'
      });
    }
  }

  const visibleMetrics = metrics.filter((m) => !hiddenSet.has(m.ti));
  const visIv = visibleMetrics.filter((m) => m.kind === 'intervalTier' && m.count > 0);

  // Granularity Monotonicity Guard:
  // Prevent "sandwich inversions" (e.g. vad/text = elastic above syllable = linear above phoneme = elastic)
  // that inject 2-3 zig-zag transition necks when a coarse tier has occasional long words/tags.
  if (visIv.length >= 2) {
    const byGranularity = visIv
      .slice()
      .sort((a, b) => a.count - b.count || b.medianDur - a.medianDur || a.ti - b.ti);
    const finest = byGranularity[byGranularity.length - 1];

    // 1. In a multi-granularity hierarchy (finest has >= 2x segments of a coarse tier),
    //    coarse umbrella tiers stay linear unless severely overflowing (> 0.58).
    for (const m of byGranularity) {
      if (
        m !== finest &&
        finest.count >= m.count * 2.0 &&
        m.medianDur >= finest.medianDur * 1.8 &&
        m.overflowRate < 0.58
      ) {
        m.assigned = 'linear';
      }
    }

    // 2. Enforce monotone transition from linear (coarser) to elastic (finer):
    //    if a finer tier B is linear, any strictly coarser tier A above it in granularity
    //    must also remain linear unless A has extreme prose crowding (>= 0.65).
    let finestLinearIdx = -1;
    for (let i = 0; i < byGranularity.length; i++) {
      if (byGranularity[i].assigned === 'linear') finestLinearIdx = i;
    }
    if (finestLinearIdx > 0) {
      const refLin = byGranularity[finestLinearIdx];
      for (let i = 0; i < finestLinearIdx; i++) {
        const coarser = byGranularity[i];
        if (
          coarser.assigned === 'elastic' &&
          (coarser.count < refLin.count || coarser.medianDur > refLin.medianDur * 1.15)
        ) {
          coarser.assigned = 'linear';
        }
      }
    }
  }

  // Fallback contrast guard: if >= 2 visible tiers all ended up in the same bucket despite clear
  // granularity differences, keep the coarsest tier linear and the finest interval tier elastic.
  if (visibleMetrics.length >= 2) {
    const allSame = visibleMetrics.every((m) => m.assigned === visibleMetrics[0].assigned);
    if (allSame) {
      if (visIv.length >= 2) {
        const sortedByDensity = visIv
          .slice()
          .sort((a, b) => a.count - b.count || b.avgDur - a.avgDur || a.ti - b.ti);
        const coarsest = sortedByDensity[0];
        const finest = sortedByDensity[sortedByDensity.length - 1];
        if (finest.count >= coarsest.count * 1.5 || finest.overflowRate > coarsest.overflowRate + 0.08) {
          coarsest.assigned = 'linear';
          finest.assigned = 'elastic';
        }
      } else if (visibleMetrics.some((m) => m.kind === 'textTier') && visIv.length >= 1) {
        const ptMetric = visibleMetrics.find((m) => m.kind === 'textTier')!;
        const ivMetric = visIv[0];
        ptMetric.assigned = 'linear';
        ivMetric.assigned = 'elastic';
      }
    }
  }

  for (const m of metrics) {
    result[m.key] = m.assigned;
  }
  return result;
}
