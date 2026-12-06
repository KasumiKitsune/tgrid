import type { AcousticSnapPeak, TextGrid } from '../bridge/types.ts';
import {
  elasticXInBand,
  timeFromElasticX,
  timeFromLinearX,
  type BandLayout,
  type TierScaleMode
} from '../layout/computeLayout.ts';

export type SnapTargetKind =
  | 'cross-tier-boundary'
  | 'slot-edge'
  | 'point'
  | 'play-range'
  | 'playhead'
  | 'acoustic-edge';

export interface SnapResult {
  t: number;
  x: number;
  linX: number;
  kind: SnapTargetKind;
  priority: number;
  label: string;
  sourceTiers: string[];
  exact: boolean;
  distPx: number;
}

export interface SnapContext {
  tg: TextGrid;
  band: BandLayout;
  pointerX: number;
  /** Coordinate space of the active drag surface ('linear' | 'elastic'). Falls back to `fromSpec` if omitted. */
  coordSpace?: TierScaleMode;
  /** True when dragging directly on the acoustic spectrogram / waveform track. Falls back to `fromSpec`. */
  isAcousticTrack?: boolean;
  /** Legacy flag preserved for backward compatibility (`true` => linear acoustic track). */
  fromSpec?: boolean;
  minAllowed: number;
  maxAllowed: number;
  allowEndpoints?: boolean;
  activeTierIndex?: number;
  excludeOwnBoundaryTime?: number;
  excludePoint?: { tierIndex: number; time: number };
  slotEdges?: number[];
  playRange?: { start: number; end: number } | null;
  currentTime?: number;
  showPlayhead?: boolean;
  bypassAlt?: boolean;
  stickyTime?: number | null;
  hiddenTierIndices?: number[];
  acousticPeaks?: readonly AcousticSnapPeak[] | null;
}

export interface DualEdgeSnapContext {
  tg: TextGrid;
  band: BandLayout;
  rawXmin: number;
  duration: number;
  coordSpace?: TierScaleMode;
  isAcousticTrack?: boolean;
  fromSpec?: boolean;
  minXmin: number;
  maxXmax: number;
  activeTierIndex?: number;
  excludeStartTime?: number;
  excludeEndTime?: number;
  slotEdges?: number[];
  playRange?: { start: number; end: number } | null;
  currentTime?: number;
  showPlayhead?: boolean;
  bypassAlt?: boolean;
  stickyStartTime?: number | null;
  stickyEndTime?: number | null;
  hiddenTierIndices?: number[];
}

export function getSnapCoordX(snap: Pick<SnapResult, 'x' | 'linX'>, coordSpace: TierScaleMode): number {
  return coordSpace === 'linear' ? snap.linX : snap.x;
}

function resolveSnapSpace(ctx: {
  coordSpace?: TierScaleMode;
  isAcousticTrack?: boolean;
  fromSpec?: boolean;
}): { isLinearSpace: boolean; isAcoustic: boolean } {
  const isAcoustic = ctx.isAcousticTrack ?? Boolean(ctx.fromSpec);
  const isLinearSpace = ctx.coordSpace ? ctx.coordSpace === 'linear' : isAcoustic;
  return { isLinearSpace, isAcoustic };
}

export interface DualEdgeSnapResult {
  newXmin: number;
  newXmax: number;
  startSnap: SnapResult | null;
  endSnap: SnapResult | null;
}

interface RawCandidate {
  t: number;
  kind: SnapTargetKind;
  priority: number;
  label: string;
  tierName?: string;
}

interface MergedCandidate {
  t: number;
  kind: SnapTargetKind;
  priority: number;
  label: string;
  sourceTiers: string[];
  x: number;
  linX: number;
  targetX: number;
  distPx: number;
}

const TIME_COINCIDE_EPS = 1e-12;
const STRICT_BOUND_EPS = 1e-9;
const MAX_ACOUSTIC_SNAP_DT_SEC = 0.035;

function isDynamicCursorCandidate(c: Pick<MergedCandidate, 'priority' | 'kind'>): boolean {
  return c.priority >= 4 || c.kind === 'playhead' || c.kind === 'play-range';
}

function resolveAcousticPeakSnap(
  ctx: SnapContext,
  isAllowed: (t: number) => boolean
): SnapResult | null {
  const peaks = ctx.acousticPeaks;
  if (!peaks || peaks.length === 0 || ctx.bypassAlt) return null;

  const { band, pointerX } = ctx;
  const { isLinearSpace, isAcoustic } = resolveSnapSpace(ctx);
  const cursorT = isLinearSpace
    ? timeFromLinearX(band, pointerX)
    : timeFromElasticX(band, pointerX);
  if (!Number.isFinite(cursorT)) return null;

  const baseTol = isAcoustic ? 8.5 : isLinearSpace ? 9.0 : 9.5;
  const searchPx = baseTol + 3.0;
  const leftEdgeT = isLinearSpace
    ? timeFromLinearX(band, pointerX - searchPx)
    : timeFromElasticX(band, pointerX - searchPx);
  const rightEdgeT = isLinearSpace
    ? timeFromLinearX(band, pointerX + searchPx)
    : timeFromElasticX(band, pointerX + searchPx);
  const avgSecPerPx =
    band.bandContentW > 0 && band.endT > band.startT
      ? (band.endT - band.startT) / band.bandContentW
      : 0;
  const leftDt = Math.max(
    MAX_ACOUSTIC_SNAP_DT_SEC,
    Number.isFinite(leftEdgeT) ? cursorT - leftEdgeT : 0,
    searchPx * avgSecPerPx
  );
  const rightDt = Math.max(
    MAX_ACOUSTIC_SNAP_DT_SEC,
    Number.isFinite(rightEdgeT) ? rightEdgeT - cursorT : 0,
    searchPx * avgSecPerPx
  );

  const minT = cursorT - leftDt;
  const maxT = cursorT + rightDt;

  // Binary search first peak with timeSec >= minT (O(log N))
  let lo = 0;
  let hi = peaks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (peaks[mid].timeSec < minT) lo = mid + 1;
    else hi = mid;
  }

  let bestPeak: AcousticSnapPeak | null = null;
  let bestSnappedT = NaN;
  let bestDistPx = Infinity;
  let bestX = 0;
  let bestLinX = 0;
  let bestEffStrength = -1;

  for (let i = lo; i < peaks.length; i++) {
    const p = peaks[i];
    if (p.timeSec > maxT) break;
    const candT = Number(p.timeSec.toFixed(6));
    if (!isAllowed(p.timeSec) || !isAllowed(candT)) continue;

    const x = elasticXInBand(band, candT);
    const linX = band.linearXForTime(candT);
    const targetX = isLinearSpace ? linX : x;
    const distPx = Math.abs(pointerX - targetX);
    const isSticky =
      ctx.stickyTime != null &&
      (Math.abs(p.timeSec - ctx.stickyTime) <= 1e-6 || Math.abs(candT - ctx.stickyTime) <= 1e-6);
    const effTol = baseTol + (isSticky ? 2 : 0);
    if (distPx > effTol) continue;

    const effStrength = p.strength * (p.kind === 'syllable' ? 1.06 : 1.0);
    if (
      !bestPeak ||
      distPx < bestDistPx - 2 ||
      (Math.abs(distPx - bestDistPx) <= 2 && effStrength > bestEffStrength)
    ) {
      bestPeak = p;
      bestSnappedT = candT;
      bestDistPx = distPx;
      bestX = x;
      bestLinX = linX;
      bestEffStrength = effStrength;
    }
  }

  if (!bestPeak || !isAllowed(bestSnappedT)) return null;

  return {
    t: bestSnappedT,
    x: bestX,
    linX: bestLinX,
    kind: 'acoustic-edge',
    priority: 5,
    label: '声学边界',
    sourceTiers: [],
    exact: true,
    distPx: bestDistPx
  };
}

function formatTierNamesLabel(names: string[], suffix = ''): string {
  if (names.length === 0) return suffix ? `对齐${suffix}` : '对齐边界';
  if (names.length === 1) return `对齐「${names[0]}」${suffix}`;
  if (names.length === 2) return `对齐「${names[0]} · ${names[1]}」${suffix}`;
  return `对齐「${names[0]} · ${names[1]}」等 ${names.length} 层${suffix}`;
}

interface StructuralBandItem {
  t: number;
  kind: 'cross-tier-boundary' | 'point';
  priority: 1 | 3;
  tierIndex: number;
  tierName: string;
  x: number;
  linX: number;
}

interface BandStructuralSnapCache {
  tg: TextGrid;
  byHiddenKey: Map<string, StructuralBandItem[]>;
}

const bandSnapCache = new WeakMap<BandLayout, BandStructuralSnapCache>();

function getBandStructuralItems(
  tg: TextGrid,
  band: BandLayout,
  hiddenTierIndices?: number[]
): StructuralBandItem[] {
  const hiddenKey =
    hiddenTierIndices && hiddenTierIndices.length > 0
      ? hiddenTierIndices.join(',')
      : '';
  let entry = bandSnapCache.get(band);
  if (!entry || entry.tg !== tg) {
    entry = { tg, byHiddenKey: new Map() };
    bandSnapCache.set(band, entry);
  }
  const hit = entry.byHiddenKey.get(hiddenKey);
  if (hit) return hit;

  const hiddenSet = new Set(hiddenTierIndices ?? []);
  const allHidden = tg.tiers.length > 0 && tg.tiers.every((_, i) => hiddenSet.has(i));
  const isTierVisible = (ti: number) => allHidden || !hiddenSet.has(ti);
  const bMin = band.startT - STRICT_BOUND_EPS;
  const bMax = band.endT + STRICT_BOUND_EPS;
  const items: StructuralBandItem[] = [];

  for (let ti = 0; ti < tg.tiers.length; ti++) {
    if (!isTierVisible(ti)) continue;
    const tier = tg.tiers[ti];
    const tierName = tier.name || `层 ${ti + 1}`;
    if (tier.kind === 'intervalTier') {
      const seen = new Set<number>();
      const pushB = (t: number) => {
        if (!Number.isFinite(t) || t < bMin || t > bMax || seen.has(t)) return;
        seen.add(t);
        items.push({
          t,
          kind: 'cross-tier-boundary',
          priority: 1,
          tierIndex: ti,
          tierName,
          x: elasticXInBand(band, t),
          linX: band.linearXForTime(t)
        });
      };
      pushB(tier.xmin);
      pushB(tier.xmax);
      // Use already-sliced band visibleIvs when available (O(K_band) instead of O(N))!
      const tl = band.tiersLayout[ti];
      if (tl?.visibleIvs) {
        for (const vi of tl.visibleIvs) {
          pushB(vi.iv.xmin);
          pushB(vi.iv.xmax);
        }
        if (tl.visibleZeros) {
          for (const vz of tl.visibleZeros) {
            pushB(vz.iv.xmin);
          }
        }
      } else {
        for (const iv of tier.intervals) {
          if (iv.xmax < bMin) continue;
          if (iv.xmin > bMax) break;
          pushB(iv.xmin);
          pushB(iv.xmax);
        }
      }
    } else {
      const tl = band.tiersLayout[ti];
      if (tl?.visiblePts) {
        for (const vp of tl.visiblePts) {
          const t = vp.pt.number;
          if (!Number.isFinite(t) || t < bMin || t > bMax) continue;
          items.push({
            t,
            kind: 'point',
            priority: 3,
            tierIndex: ti,
            tierName,
            x: elasticXInBand(band, t),
            linX: band.linearXForTime(t)
          });
        }
      } else {
        for (const pt of tier.points) {
          const t = pt.number;
          if (!Number.isFinite(t) || t < bMin || t > bMax) continue;
          items.push({
            t,
            kind: 'point',
            priority: 3,
            tierIndex: ti,
            tierName,
            x: elasticXInBand(band, t),
            linX: band.linearXForTime(t)
          });
        }
      }
    }
  }

  items.sort((a, b) => a.t - b.t || a.priority - b.priority);
  entry.byHiddenKey.set(hiddenKey, items);
  return items;
}

export function resolveSnap(ctx: SnapContext): SnapResult | null {
  if (ctx.bypassAlt) return null;

  const { tg, band, pointerX, minAllowed, maxAllowed, allowEndpoints = false } = ctx;
  const { isLinearSpace, isAcoustic } = resolveSnapSpace(ctx);

  const isAllowed = (t: number): boolean => {
    if (!Number.isFinite(t)) return false;
    if (t < band.startT - STRICT_BOUND_EPS || t > band.endT + STRICT_BOUND_EPS) return false;
    if (allowEndpoints) {
      return t >= minAllowed - TIME_COINCIDE_EPS && t <= maxAllowed + TIME_COINCIDE_EPS;
    }
    return t > minAllowed + STRICT_BOUND_EPS && t < maxAllowed - STRICT_BOUND_EPS;
  };

  const slotEdges = ctx.slotEdges ?? [];
  const isSlotEdge = (t: number) =>
    slotEdges.some((se) => Number.isFinite(se) && Math.abs(se - t) <= TIME_COINCIDE_EPS);

  // O(1) cached band-local structural candidates (already sorted by t with precomputed x/linX!)
  const structural = getBandStructuralItems(tg, band, ctx.hiddenTierIndices);

  // Binary search structural items in [minAllowed, maxAllowed] (O(log M))
  const loBoundT = Math.max(band.startT, minAllowed) - STRICT_BOUND_EPS;
  const hiBoundT = Math.min(band.endT, maxAllowed) + STRICT_BOUND_EPS;
  let sLo = 0;
  let sHi = structural.length;
  while (sLo < sHi) {
    const mid = (sLo + sHi) >>> 1;
    if (structural[mid].t < loBoundT) sLo = mid + 1;
    else sHi = mid;
  }

  // Filter structural items + collect dynamic candidates (keeping exact semantics & tie-breaking)
  const raw: Array<RawCandidate & { x?: number; linX?: number }> = [];
  for (let i = sLo; i < structural.length; i++) {
    const item = structural[i];
    if (item.t > hiBoundT) break;
    if (!isAllowed(item.t)) continue;
    if (item.kind === 'cross-tier-boundary') {
      if (item.tierIndex === ctx.activeTierIndex) {
        if (
          ctx.excludeOwnBoundaryTime !== undefined &&
          Math.abs(item.t - ctx.excludeOwnBoundaryTime) <= TIME_COINCIDE_EPS
        ) {
          continue;
        }
        if (isSlotEdge(item.t)) continue;
      }
    } else if (
      ctx.excludePoint &&
      ctx.excludePoint.tierIndex === item.tierIndex &&
      Math.abs(item.t - ctx.excludePoint.time) <= TIME_COINCIDE_EPS
    ) {
      continue;
    }
    raw.push({
      t: item.t,
      kind: item.kind,
      priority: item.priority,
      label: '',
      tierName: item.tierName,
      x: item.x,
      linX: item.linX
    });
  }

  // P2: Active slot edges
  for (const se of slotEdges) {
    if (!isAllowed(se)) continue;
    raw.push({
      t: se,
      kind: 'slot-edge',
      priority: 2,
      label: '对齐 本层边界'
    });
  }

  // P4: Play range & playhead reference lines
  if (ctx.playRange) {
    if (isAllowed(ctx.playRange.start)) {
      raw.push({
        t: ctx.playRange.start,
        kind: 'play-range',
        priority: 4,
        label: '对齐 选区起点'
      });
    }
    if (isAllowed(ctx.playRange.end)) {
      raw.push({
        t: ctx.playRange.end,
        kind: 'play-range',
        priority: 4,
        label: '对齐 选区终点'
      });
    }
  }
  if (ctx.showPlayhead && ctx.currentTime !== undefined && isAllowed(ctx.currentTime)) {
    raw.push({
      t: ctx.currentTime,
      kind: 'playhead',
      priority: 4,
      label: '对齐 播放头'
    });
  }

  if (raw.length === 0) {
    return resolveAcousticPeakSnap(ctx, isAllowed);
  }

  // Sort by timestamp and group coincident timestamps (<= 1e-12)
  raw.sort((a, b) => a.t - b.t || a.priority - b.priority);

  const merged: MergedCandidate[] = [];
  let gi = 0;
  while (gi < raw.length) {
    const groupStart = gi;
    const anchorT = raw[gi].t;
    gi++;
    while (gi < raw.length && Math.abs(raw[gi].t - anchorT) <= TIME_COINCIDE_EPS) {
      gi++;
    }

    let bestPriority = Infinity;
    for (let k = groupStart; k < gi; k++) {
      if (raw[k].priority < bestPriority) bestPriority = raw[k].priority;
    }

    let rep = raw[groupStart];
    for (let k = groupStart; k < gi; k++) {
      if (raw[k].priority === bestPriority) {
        rep = raw[k];
        break;
      }
    }

    const sourceTiers: string[] = [];
    if (bestPriority === 1 || bestPriority === 3) {
      const seenNames = new Set<string>();
      for (let k = groupStart; k < gi; k++) {
        const item = raw[k];
        if (item.priority === bestPriority && item.tierName && !seenNames.has(item.tierName)) {
          seenNames.add(item.tierName);
          sourceTiers.push(item.tierName);
        }
      }
    }

    const label =
      bestPriority === 1
        ? formatTierNamesLabel(sourceTiers)
        : bestPriority === 3
          ? formatTierNamesLabel(sourceTiers, '标点')
          : rep.label;

    const x = rep.x !== undefined ? rep.x : elasticXInBand(band, rep.t);
    const linX = rep.linX !== undefined ? rep.linX : band.linearXForTime(rep.t);
    const targetX = isLinearSpace ? linX : x;
    merged.push({
      t: rep.t,
      kind: rep.kind,
      priority: bestPriority,
      label,
      sourceTiers,
      x,
      linX,
      targetX,
      distPx: Math.abs(pointerX - targetX)
    });
  }

  // Sort by targetX to compute unique adjacent STRUCTURAL pixel gaps (excluding dynamic P4 playhead / playRange)
  merged.sort((a, b) => a.targetX - b.targetX || a.priority - b.priority);
  const uniqueXs: number[] = [];
  for (const c of merged) {
    if (isDynamicCursorCandidate(c)) continue;
    if (uniqueXs.length === 0 || Math.abs(c.targetX - uniqueXs[uniqueXs.length - 1]) > 1e-6) {
      uniqueXs.push(c.targetX);
    }
  }

  const getMinAdjacentGapPx = (c: MergedCandidate): number => {
    if (isDynamicCursorCandidate(c)) {
      if (uniqueXs.length <= 1) return Infinity;
      let lo = 0;
      let hi = uniqueXs.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (uniqueXs[mid] < c.targetX) lo = mid + 1;
        else hi = mid;
      }
      // For dynamic cursors (playhead / play-range), only measure surrounding structural crowd density
      // (distance between adjacent structural boundaries straddling it) so sitting next to a single boundary
      // neither kills P1 nor creates degenerate negative/zero structural gap.
      if (lo > 0 && lo < uniqueXs.length) {
        return Math.abs(uniqueXs[lo] - uniqueXs[lo - 1]);
      }
      return Infinity;
    }

    if (uniqueXs.length <= 1) return Infinity;
    const targetX = c.targetX;
    let lo = 0;
    let hi = uniqueXs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (uniqueXs[mid] < targetX - 1e-6) lo = mid + 1;
      else hi = mid;
    }
    const idx = lo;
    const leftGap = idx > 0 ? Math.abs(uniqueXs[idx] - uniqueXs[idx - 1]) : Infinity;
    const rightGap = idx < uniqueXs.length - 1 ? Math.abs(uniqueXs[idx + 1] - uniqueXs[idx]) : Infinity;
    return Math.min(leftGap, rightGap);
  };

  // Find closest structural candidate to check linear density guard if needed
  let closestStructuralCand: MergedCandidate | null = null;
  for (let i = 0; i < merged.length; i++) {
    const c = merged[i];
    if (isDynamicCursorCandidate(c)) continue;
    if (!closestStructuralCand || c.distPx < closestStructuralCand.distPx) {
      closestStructuralCand = c;
    }
  }
  if (closestStructuralCand) {
    const closestGap = getMinAdjacentGapPx(closestStructuralCand);
    if (isAcoustic && closestGap < 4) {
      return resolveAcousticPeakSnap(ctx, isAllowed);
    }
  }

  const inRange: MergedCandidate[] = [];
  for (const c of merged) {
    const gap = getMinAdjacentGapPx(c);
    let tol: number;
    if (isAcoustic) {
      if (gap < 4) continue;
      tol = Math.min(6, Math.max(2.5, gap * 0.35));
    } else if (isLinearSpace) {
      if (gap < 3) continue;
      tol = Math.min(8, Math.max(3.5, gap * 0.38));
    } else {
      tol = Math.min(10, Math.max(4, gap * 0.42));
    }
    const isSticky =
      ctx.stickyTime != null && Math.abs(c.t - ctx.stickyTime) <= TIME_COINCIDE_EPS;
    const effTol = tol + (isSticky ? 2 : 0);
    if (c.distPx <= effTol) {
      inRange.push(c);
    }
  }

  if (inRange.length === 0) {
    return resolveAcousticPeakSnap(ctx, isAllowed);
  }

  let bestDist = Infinity;
  for (const c of inRange) {
    if (c.distPx < bestDist) bestDist = c.distPx;
  }

  const eligible = inRange.filter((c) => c.distPx <= bestDist + 2);
  eligible.sort((a, b) => a.priority - b.priority || a.distPx - b.distPx);
  const win = eligible[0];

  return {
    t: win.t,
    x: win.x,
    linX: win.linX,
    kind: win.kind,
    priority: win.priority,
    label: win.label,
    sourceTiers: win.sourceTiers,
    exact: true,
    distPx: win.distPx
  };
}

function probeCoincidentEdgeSnap(
  ctx: DualEdgeSnapContext,
  edgeTime: number,
  minAllowed: number,
  maxAllowed: number,
  excludeOwnBoundaryTime?: number
): SnapResult | null {
  const { isLinearSpace, isAcoustic } = resolveSnapSpace(ctx);
  const ptrX = isLinearSpace
    ? ctx.band.linearXForTime(edgeTime)
    : elasticXInBand(ctx.band, edgeTime);
  const res = resolveSnap({
    tg: ctx.tg,
    band: ctx.band,
    pointerX: ptrX,
    coordSpace: isLinearSpace ? 'linear' : 'elastic',
    isAcousticTrack: isAcoustic,
    fromSpec: ctx.fromSpec,
    minAllowed,
    maxAllowed,
    allowEndpoints: true,
    activeTierIndex: ctx.activeTierIndex,
    excludeOwnBoundaryTime,
    slotEdges: ctx.slotEdges,
    playRange: ctx.playRange,
    currentTime: ctx.currentTime,
    showPlayhead: ctx.showPlayhead,
    bypassAlt: false,
    stickyTime: edgeTime,
    hiddenTierIndices: ctx.hiddenTierIndices
  });
  if (res && Math.abs(res.t - edgeTime) <= STRICT_BOUND_EPS) {
    return res;
  }
  return null;
}

export function resolveDualEdgeSnap(ctx: DualEdgeSnapContext): DualEdgeSnapResult {
  const maxStart = Math.max(ctx.minXmin, ctx.maxXmax - ctx.duration);
  const clampedStart = Math.max(ctx.minXmin, Math.min(maxStart, ctx.rawXmin));
  const clampedEnd = clampedStart + ctx.duration;

  if (ctx.bypassAlt || !Number.isFinite(ctx.duration) || ctx.duration <= 0) {
    return {
      newXmin: clampedStart,
      newXmax: clampedEnd,
      startSnap: null,
      endSnap: null
    };
  }

  const { isLinearSpace, isAcoustic } = resolveSnapSpace(ctx);
  const coordSpace: TierScaleMode = isLinearSpace ? 'linear' : 'elastic';
  const startPtrX = isLinearSpace
    ? ctx.band.linearXForTime(clampedStart)
    : elasticXInBand(ctx.band, clampedStart);
  const endPtrX = isLinearSpace
    ? ctx.band.linearXForTime(clampedEnd)
    : elasticXInBand(ctx.band, clampedEnd);

  const startCand = resolveSnap({
    tg: ctx.tg,
    band: ctx.band,
    pointerX: startPtrX,
    coordSpace,
    isAcousticTrack: isAcoustic,
    fromSpec: ctx.fromSpec,
    minAllowed: ctx.minXmin,
    maxAllowed: maxStart,
    allowEndpoints: true,
    activeTierIndex: ctx.activeTierIndex,
    excludeOwnBoundaryTime: ctx.excludeStartTime,
    slotEdges: ctx.slotEdges,
    playRange: ctx.playRange,
    currentTime: ctx.currentTime,
    showPlayhead: ctx.showPlayhead,
    bypassAlt: false,
    stickyTime: ctx.stickyStartTime,
    hiddenTierIndices: ctx.hiddenTierIndices
  });

  const endCand = resolveSnap({
    tg: ctx.tg,
    band: ctx.band,
    pointerX: endPtrX,
    coordSpace,
    isAcousticTrack: isAcoustic,
    fromSpec: ctx.fromSpec,
    minAllowed: ctx.minXmin + ctx.duration,
    maxAllowed: ctx.maxXmax,
    allowEndpoints: true,
    activeTierIndex: ctx.activeTierIndex,
    excludeOwnBoundaryTime: ctx.excludeEndTime,
    slotEdges: ctx.slotEdges,
    playRange: ctx.playRange,
    currentTime: ctx.currentTime,
    showPlayhead: ctx.showPlayhead,
    bypassAlt: false,
    stickyTime: ctx.stickyEndTime,
    hiddenTierIndices: ctx.hiddenTierIndices
  });

  if (!startCand && !endCand) {
    return {
      newXmin: clampedStart,
      newXmax: clampedEnd,
      startSnap: null,
      endSnap: null
    };
  }

  let useStart: boolean;
  if (startCand && !endCand) {
    useStart = true;
  } else if (!startCand && endCand) {
    useStart = false;
  } else {
    const s = startCand!;
    const e = endCand!;
    if (Math.abs(s.distPx - e.distPx) <= 2) {
      useStart = s.priority <= e.priority;
    } else {
      useStart = s.distPx <= e.distPx;
    }
  }

  if (useStart && startCand) {
    const newXmin = startCand.t;
    const newXmax = newXmin + ctx.duration;
    if (newXmin < ctx.minXmin - TIME_COINCIDE_EPS || newXmax > ctx.maxXmax + TIME_COINCIDE_EPS) {
      return { newXmin: clampedStart, newXmax: clampedEnd, startSnap: null, endSnap: null };
    }
    const pairedEnd =
      endCand && Math.abs(endCand.t - newXmax) <= STRICT_BOUND_EPS
        ? endCand
        : probeCoincidentEdgeSnap(
            ctx,
            newXmax,
            ctx.minXmin + ctx.duration,
            ctx.maxXmax,
            ctx.excludeEndTime
          );
    return {
      newXmin,
      newXmax: pairedEnd ? pairedEnd.t : newXmax,
      startSnap: startCand,
      endSnap: pairedEnd
    };
  }

  if (endCand) {
    const newXmax = endCand.t;
    const newXmin = newXmax - ctx.duration;
    if (newXmin < ctx.minXmin - TIME_COINCIDE_EPS || newXmax > ctx.maxXmax + TIME_COINCIDE_EPS) {
      return { newXmin: clampedStart, newXmax: clampedEnd, startSnap: null, endSnap: null };
    }
    const pairedStart =
      startCand && Math.abs(startCand.t - newXmin) <= STRICT_BOUND_EPS
        ? startCand
        : probeCoincidentEdgeSnap(ctx, newXmin, ctx.minXmin, maxStart, ctx.excludeStartTime);
    return {
      newXmin: pairedStart ? pairedStart.t : newXmin,
      newXmax,
      startSnap: pairedStart,
      endSnap: endCand
    };
  }

  return {
    newXmin: clampedStart,
    newXmax: clampedEnd,
    startSnap: null,
    endSnap: null
  };
}
