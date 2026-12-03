import type { TextGrid, Tier } from '../bridge/types';

export const BLOCK_ALIGN_EPS = 1e-5;
export const BLOCK_MIN_SEG_DUR = 0.001;
const FLUSH_EPS_SEC = 1e-6;
const POINT_MIN_GAP_SEC = 1e-6;

export interface BlockAnchorSpan {
  xmin: number;
  xmax: number;
  tierIndex?: number;
  itemIndex?: number;
}

export interface AlignedBlockIntervalSlice {
  tierIndex: number;
  tierName: string;
  startItemIndex: number;
  endItemIndex: number;
  tierOldA: number;
  tierOldB: number;
  isExactSingle: boolean;
  interiorTimes: number[];
  prevItemIndex: number | null;
  prevIsEmpty: boolean;
  nextItemIndex: number | null;
  nextIsEmpty: boolean;
}

export type AlignedTierSlice = AlignedBlockIntervalSlice;

export interface AlignedBlockPointSlice {
  tierIndex: number;
  tierName: string;
  pointIndices: number[];
}

export interface AlignedBlock {
  xmin: number;
  xmax: number;
  anchorTierIndex: number;
  anchorItemIndex: number;
  intervalSlices: AlignedBlockIntervalSlice[];
  pointSlices: AlignedBlockPointSlice[];
  tierIndices: number[];
}

export interface BlockSafeBounds {
  minXmin: number;
  maxXmax: number;
  minDuration: number;
  maxSubIntervalCount: number;
  leftBlockerTierIndex: number | null;
  leftBlockerTierName: string | null;
  leftBlockerIsNonEmpty: boolean;
  rightBlockerTierIndex: number | null;
  rightBlockerTierName: string | null;
  rightBlockerIsNonEmpty: boolean;
}

export type BlockTransformMode = 'move' | 'resize' | 'remap';

export interface BlockClampResult {
  targetXmin: number;
  targetXmax: number;
  clampedLeft: boolean;
  clampedRight: boolean;
  clampedMinWidth: boolean;
  blockerTierIndex: number | null;
  blockerTierName: string | null;
  changed: boolean;
}

export interface AppliedBlockTransformResult {
  changed: boolean;
  nextAnchorItemIndex: number;
  affectedTierCount: number;
  finalXmin: number;
  finalXmax: number;
}

export interface ResolvedBoundaryBlock {
  block: AlignedBlock;
  side: 'left' | 'right';
}

export interface SimpleSelectionHint {
  kind: string;
  tierIndex?: number;
  itemIndex?: number;
}

function roundTime6(t: number): number {
  return Number(t.toFixed(6));
}

function formatTierNameFallback(tier: Tier, tierIndex: number): string {
  const trimmed = tier.name?.trim();
  return trimmed || `层 ${tierIndex + 1}`;
}

export function isTierVisible(
  tierCount: number,
  tierIndex: number,
  hiddenSet: Set<number>
): boolean {
  if (tierCount <= 0 || tierIndex < 0 || tierIndex >= tierCount) return false;
  return !hiddenSet.has(tierIndex);
}

/**
 * Identify all visible tiers participating in the aligned nested time block [xmin, xmax]:
 * - Interval tiers with either an exact matching single interval [a, b] or a contiguous
 *   sequence of sub-intervals spanning [a, b], containing at least one non-empty interval
 *   (or being the explicit anchor tier).
 * - Strictly excludes hidden tiers, wider parent tiers crossing a/b, and half-overlapping tiers.
 * - Point tiers (TextTier) with points inside [a - eps, b + eps].
 */
export function findAlignedBlock(
  tg: TextGrid,
  anchor: BlockAnchorSpan,
  hiddenTierIndices: readonly number[] = []
): AlignedBlock | null {
  const a = anchor.xmin;
  const b = anchor.xmax;
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a + 1e-9) {
    return null;
  }

  const hiddenSet = new Set(hiddenTierIndices);
  const tierCount = tg.tiers.length;
  const intervalSlices: AlignedBlockIntervalSlice[] = [];
  const pointSlices: AlignedBlockPointSlice[] = [];

  for (let ti = 0; ti < tierCount; ti++) {
    if (!isTierVisible(tierCount, ti, hiddenSet)) continue;
    const tier = tg.tiers[ti];
    const tierName = formatTierNameFallback(tier, ti);

    if (tier.kind === 'intervalTier') {
      const ivs = tier.intervals;
      if (ivs.length === 0) continue;

      let startIdx = -1;
      for (let i = 0; i < ivs.length; i++) {
        if (Math.abs(ivs[i].xmin - a) <= BLOCK_ALIGN_EPS && ivs[i].xmax > ivs[i].xmin + 1e-12) {
          startIdx = i;
          break;
        }
      }
      if (startIdx === -1) continue;

      let endIdx = -1;
      for (let j = startIdx; j < ivs.length; j++) {
        if (j > startIdx && Math.abs(ivs[j - 1].xmax - ivs[j].xmin) > BLOCK_ALIGN_EPS) {
          break;
        }
        if (Math.abs(ivs[j].xmax - b) <= BLOCK_ALIGN_EPS) {
          endIdx = j;
          break;
        }
        if (ivs[j].xmax > b + BLOCK_ALIGN_EPS) {
          break;
        }
      }
      if (endIdx === -1 || endIdx < startIdx) continue;

      let hasNonEmpty = false;
      for (let k = startIdx; k <= endIdx; k++) {
        if (ivs[k].text !== '') {
          hasNonEmpty = true;
          break;
        }
      }
      if (!hasNonEmpty && ti !== anchor.tierIndex) {
        continue;
      }

      const interiorTimes: number[] = [];
      for (let k = startIdx; k < endIdx; k++) {
        interiorTimes.push(ivs[k].xmax);
      }

      const prevItemIndex =
        startIdx > 0 && Math.abs(ivs[startIdx - 1].xmax - ivs[startIdx].xmin) <= BLOCK_ALIGN_EPS
          ? startIdx - 1
          : null;
      const prevIsEmpty = prevItemIndex !== null && ivs[prevItemIndex].text === '';

      const nextItemIndex =
        endIdx + 1 < ivs.length &&
        Math.abs(ivs[endIdx + 1].xmin - ivs[endIdx].xmax) <= BLOCK_ALIGN_EPS
          ? endIdx + 1
          : null;
      const nextIsEmpty = nextItemIndex !== null && ivs[nextItemIndex].text === '';

      intervalSlices.push({
        tierIndex: ti,
        tierName,
        startItemIndex: startIdx,
        endItemIndex: endIdx,
        tierOldA: ivs[startIdx].xmin,
        tierOldB: ivs[endIdx].xmax,
        isExactSingle: startIdx === endIdx,
        interiorTimes,
        prevItemIndex,
        prevIsEmpty,
        nextItemIndex,
        nextIsEmpty
      });
    } else if (tier.kind === 'textTier') {
      const pointIndices: number[] = [];
      for (let pi = 0; pi < tier.points.length; pi++) {
        const t = tier.points[pi].number;
        if (Number.isFinite(t) && t >= a - BLOCK_ALIGN_EPS && t <= b + BLOCK_ALIGN_EPS) {
          pointIndices.push(pi);
        }
      }
      if (pointIndices.length > 0) {
        pointSlices.push({
          tierIndex: ti,
          tierName,
          pointIndices
        });
      }
    }
  }

  if (intervalSlices.length === 0) {
    return null;
  }

  const anchorSlice =
    (anchor.tierIndex !== undefined
      ? intervalSlices.find((s) => s.tierIndex === anchor.tierIndex)
      : undefined) ??
    intervalSlices.find((s) => s.isExactSingle) ??
    intervalSlices[0];

  const anchorItemIndex =
    anchor.tierIndex === anchorSlice.tierIndex &&
    anchor.itemIndex !== undefined &&
    anchor.itemIndex >= anchorSlice.startItemIndex &&
    anchor.itemIndex <= anchorSlice.endItemIndex
      ? anchor.itemIndex
      : anchorSlice.startItemIndex;

  const tierIndices = [
    ...intervalSlices.map((s) => s.tierIndex),
    ...pointSlices.map((s) => s.tierIndex)
  ].sort((x, y) => x - y);

  return {
    xmin: a,
    xmax: b,
    anchorTierIndex: anchorSlice.tierIndex,
    anchorItemIndex,
    intervalSlices,
    pointSlices,
    tierIndices
  };
}

/**
 * Compute the intersection of safe movement bounds [minXmin, maxXmax] across all
 * participating tiers in the aligned block:
 * - Adjacent empty intervals may be consumed completely down to their far edge.
 * - Adjacent non-empty intervals act as a hard stop (Hard Clamp) at block.xmin / block.xmax.
 * - Outside unselected TextTier points act as hard stops so moving points never cross them.
 * - Enforces minimum total width based on maximum sub-interval count across fine tiers.
 */
export function computeBlockSafeBounds(
  tg: TextGrid,
  block: AlignedBlock,
  minSegDur = BLOCK_MIN_SEG_DUR
): BlockSafeBounds {
  let minXmin = Number.isFinite(tg.xmin) ? tg.xmin : -Infinity;
  let maxXmax = Number.isFinite(tg.xmax) ? tg.xmax : Infinity;
  let maxSubIntervalCount = 1;

  let leftBlockerTierIndex: number | null = null;
  let leftBlockerTierName: string | null = null;
  let leftBlockerIsNonEmpty = false;

  let rightBlockerTierIndex: number | null = null;
  let rightBlockerTierName: string | null = null;
  let rightBlockerIsNonEmpty = false;

  for (const slice of block.intervalSlices) {
    const tier = tg.tiers[slice.tierIndex];
    if (!tier || tier.kind !== 'intervalTier') continue;

    const subCount = slice.endItemIndex - slice.startItemIndex + 1;
    if (subCount > maxSubIntervalCount) {
      maxSubIntervalCount = subCount;
    }

    let tierMin: number;
    let tierLeftNonEmpty = false;
    if (slice.prevItemIndex !== null) {
      const prevIv = tier.intervals[slice.prevItemIndex];
      if (slice.prevIsEmpty) {
        tierMin = prevIv.xmin;
      } else {
        tierMin = block.xmin;
        tierLeftNonEmpty = true;
      }
    } else if (slice.startItemIndex > 0) {
      tierMin = Math.max(tier.xmin, tier.intervals[slice.startItemIndex - 1].xmax);
    } else {
      tierMin = tier.xmin;
    }

    if (
      tierMin > minXmin + 1e-12 ||
      (Math.abs(tierMin - minXmin) <= 1e-12 && tierLeftNonEmpty && !leftBlockerIsNonEmpty)
    ) {
      minXmin = tierMin;
      leftBlockerTierIndex = slice.tierIndex;
      leftBlockerTierName = slice.tierName;
      leftBlockerIsNonEmpty = tierLeftNonEmpty;
    }

    let tierMax: number;
    let tierRightNonEmpty = false;
    if (slice.nextItemIndex !== null) {
      const nextIv = tier.intervals[slice.nextItemIndex];
      if (slice.nextIsEmpty) {
        tierMax = nextIv.xmax;
      } else {
        tierMax = block.xmax;
        tierRightNonEmpty = true;
      }
    } else if (slice.endItemIndex + 1 < tier.intervals.length) {
      tierMax = Math.min(tier.xmax, tier.intervals[slice.endItemIndex + 1].xmin);
    } else {
      tierMax = tier.xmax;
    }

    if (
      tierMax < maxXmax - 1e-12 ||
      (Math.abs(tierMax - maxXmax) <= 1e-12 && tierRightNonEmpty && !rightBlockerIsNonEmpty)
    ) {
      maxXmax = tierMax;
      rightBlockerTierIndex = slice.tierIndex;
      rightBlockerTierName = slice.tierName;
      rightBlockerIsNonEmpty = tierRightNonEmpty;
    }
  }

  for (const ps of block.pointSlices) {
    const tier = tg.tiers[ps.tierIndex];
    if (!tier || tier.kind !== 'textTier') continue;

    if (Number.isFinite(tier.xmin) && tier.xmin > minXmin + 1e-12) {
      minXmin = tier.xmin;
      leftBlockerTierIndex = ps.tierIndex;
      leftBlockerTierName = ps.tierName;
      leftBlockerIsNonEmpty = false;
    }
    if (Number.isFinite(tier.xmax) && tier.xmax < maxXmax - 1e-12) {
      maxXmax = tier.xmax;
      rightBlockerTierIndex = ps.tierIndex;
      rightBlockerTierName = ps.tierName;
      rightBlockerIsNonEmpty = false;
    }

    const movingSet = new Set(ps.pointIndices);
    const firstMovingTime =
      ps.pointIndices.length > 0 && tier.points[ps.pointIndices[0]]
        ? tier.points[ps.pointIndices[0]].number
        : block.xmin;
    const lastMovingTime =
      ps.pointIndices.length > 0 && tier.points[ps.pointIndices[ps.pointIndices.length - 1]]
        ? tier.points[ps.pointIndices[ps.pointIndices.length - 1]].number
        : block.xmax;

    for (let pi = 0; pi < tier.points.length; pi++) {
      if (movingSet.has(pi)) continue;
      const ot = tier.points[pi].number;
      if (!Number.isFinite(ot)) continue;

      if (ot <= firstMovingTime) {
        const leftStop = Math.min(block.xmin, roundTime6(ot + POINT_MIN_GAP_SEC));
        if (
          leftStop > minXmin + 1e-12 ||
          (Math.abs(leftStop - minXmin) <= 1e-12 && !leftBlockerIsNonEmpty)
        ) {
          minXmin = leftStop;
          leftBlockerTierIndex = ps.tierIndex;
          leftBlockerTierName = ps.tierName;
          leftBlockerIsNonEmpty = true;
        }
      }
      if (ot >= lastMovingTime) {
        const rightStop = Math.max(block.xmax, roundTime6(ot - POINT_MIN_GAP_SEC));
        if (
          rightStop < maxXmax - 1e-12 ||
          (Math.abs(rightStop - maxXmax) <= 1e-12 && !rightBlockerIsNonEmpty)
        ) {
          maxXmax = rightStop;
          rightBlockerTierIndex = ps.tierIndex;
          rightBlockerTierName = ps.tierName;
          rightBlockerIsNonEmpty = true;
        }
      }
    }

    if (ps.pointIndices.length > 1) {
      // Ensure compressed width can accommodate (k - 1) * 1e-6 spacing for point tier too
      const minPointSpanCount = Math.ceil(
        ((ps.pointIndices.length - 1) * POINT_MIN_GAP_SEC) / Math.max(1e-5, minSegDur)
      );
      if (minPointSpanCount > maxSubIntervalCount) {
        maxSubIntervalCount = minPointSpanCount;
      }
    }
  }

  const origDur = Math.max(0, block.xmax - block.xmin);
  const rawMinDur = maxSubIntervalCount * Math.max(1e-5, minSegDur);
  const minDuration = Math.min(origDur, rawMinDur);

  return {
    minXmin,
    maxXmax,
    minDuration,
    maxSubIntervalCount,
    leftBlockerTierIndex,
    leftBlockerTierName,
    leftBlockerIsNonEmpty,
    rightBlockerTierIndex,
    rightBlockerTierName,
    rightBlockerIsNonEmpty
  };
}

/**
 * Clamp a requested target [rawXmin, rawXmax] against the block's safe bounds.
 */
export function clampBlockTargetSpan(
  block: AlignedBlock,
  safe: BlockSafeBounds,
  rawXmin: number,
  rawXmax: number,
  mode: BlockTransformMode = 'remap'
): BlockClampResult {
  const origDur = block.xmax - block.xmin;
  let targetXmin = Math.min(rawXmin, rawXmax);
  let targetXmax = Math.max(rawXmin, rawXmax);
  let clampedLeft = false;
  let clampedRight = false;
  let clampedMinWidth = false;

  if (mode === 'move') {
    const dur = origDur;
    const maxAllowedStart = safe.maxXmax - dur;
    if (maxAllowedStart < safe.minXmin - 1e-12) {
      return {
        targetXmin: block.xmin,
        targetXmax: block.xmax,
        clampedLeft: true,
        clampedRight: true,
        clampedMinWidth: false,
        blockerTierIndex: safe.leftBlockerTierIndex ?? safe.rightBlockerTierIndex,
        blockerTierName: safe.leftBlockerTierName ?? safe.rightBlockerTierName,
        changed: false
      };
    }
    if (targetXmin < safe.minXmin - 1e-12) {
      targetXmin = safe.minXmin;
      clampedLeft = true;
    }
    if (targetXmin > maxAllowedStart + 1e-12) {
      targetXmin = maxAllowedStart;
      clampedRight = true;
    }
    targetXmax = targetXmin + dur;
    if (targetXmax > safe.maxXmax) {
      targetXmax = safe.maxXmax;
      targetXmin = Math.max(safe.minXmin, targetXmax - dur);
    }
  } else {
    if (targetXmin < safe.minXmin - 1e-12) {
      targetXmin = safe.minXmin;
      clampedLeft = true;
    }
    if (targetXmax > safe.maxXmax + 1e-12) {
      targetXmax = safe.maxXmax;
      clampedRight = true;
    }
    if (targetXmin > safe.maxXmax - safe.minDuration) {
      targetXmin = Math.max(safe.minXmin, safe.maxXmax - safe.minDuration);
      clampedRight = true;
    }
    if (targetXmax < safe.minXmin + safe.minDuration) {
      targetXmax = Math.min(safe.maxXmax, safe.minXmin + safe.minDuration);
      clampedLeft = true;
    }
    if (targetXmax - targetXmin < safe.minDuration - 1e-12) {
      clampedMinWidth = true;
      const anchorLeftFixed = Math.abs(rawXmin - block.xmin) <= 1e-9;
      const anchorRightFixed = Math.abs(rawXmax - block.xmax) <= 1e-9;
      if (anchorLeftFixed && !anchorRightFixed) {
        targetXmax = Math.min(safe.maxXmax, targetXmin + safe.minDuration);
      } else if (anchorRightFixed && !anchorLeftFixed) {
        targetXmin = Math.max(safe.minXmin, targetXmax - safe.minDuration);
      } else {
        const mid = (targetXmin + targetXmax) * 0.5;
        targetXmin = Math.max(safe.minXmin, mid - safe.minDuration * 0.5);
        targetXmax = Math.min(safe.maxXmax, targetXmin + safe.minDuration);
        if (targetXmax - targetXmin < safe.minDuration) {
          targetXmin = Math.max(safe.minXmin, targetXmax - safe.minDuration);
        }
      }
    }
  }

  let blockerTierIndex: number | null = null;
  let blockerTierName: string | null = null;
  if (clampedLeft && !clampedRight) {
    blockerTierIndex = safe.leftBlockerTierIndex;
    blockerTierName = safe.leftBlockerTierName;
  } else if (clampedRight && !clampedLeft) {
    blockerTierIndex = safe.rightBlockerTierIndex;
    blockerTierName = safe.rightBlockerTierName;
  } else if (clampedLeft && clampedRight) {
    blockerTierIndex = safe.leftBlockerTierIndex ?? safe.rightBlockerTierIndex;
    blockerTierName = safe.leftBlockerTierName ?? safe.rightBlockerTierName;
  }

  const changed =
    targetXmax > targetXmin + 1e-9 &&
    (Math.abs(targetXmin - block.xmin) > 1e-9 || Math.abs(targetXmax - block.xmax) > 1e-9);

  return {
    targetXmin,
    targetXmax,
    clampedLeft,
    clampedRight,
    clampedMinWidth,
    blockerTierIndex,
    blockerTierName,
    changed
  };
}

/**
 * Resolve any non-strictly-increasing contiguous conflict runs in `pts[0 .. m + 1]`
 * (where `pts[0] = newA` and `pts[m + 1] = newB` are fixed endpoints) by finding each
 * conflict segment's nearest valid anchors `(leftAnchor, rightAnchor)` and linearly
 * re-interpolating with uniform steps between them.
 */
function enforceStrictMonotonicInterior(pts: number[]): void {
  const last = pts.length - 1;
  if (last < 2 || pts[last] <= pts[0]) return;

  for (let pass = 0; pass <= last + 2; pass++) {
    let badIdx = -1;
    for (let k = 1; k <= last; k++) {
      if (!(pts[k] > pts[k - 1])) {
        badIdx = k;
        break;
      }
    }
    if (badIdx === -1) return;

    // Identify contiguous conflict span around badIdx; outer bounds 0 and `last` stay anchored
    let L = Math.max(0, badIdx - 2);
    let R = Math.min(last, badIdx + 1);
    while (R < last && !(pts[R] > pts[R - 1])) {
      R++;
    }

    // Expand anchors until leftAnchor < rightAnchor and anchors sit cleanly inside [pts[0], pts[last]]
    while (pts[R] <= pts[L]) {
      if (R < last) R++;
      else if (L > 0) L--;
      else break;
    }

    // Re-interpolate evenly between (pts[L], pts[R]); if step is sub-ULP, expand anchors once more
    for (let expandGuard = 0; expandGuard <= last; expandGuard++) {
      const leftAnchor = pts[L];
      const rightAnchor = pts[R];
      const count = R - L;
      const step = (rightAnchor - leftAnchor) / count;
      const canRound = step >= 2e-6;

      for (let j = L + 1; j < R; j++) {
        const interp = leftAnchor + ((rightAnchor - leftAnchor) * (j - L)) / count;
        pts[j] = canRound ? roundTime6(interp) : interp;
      }

      let localStrict = true;
      for (let j = L + 1; j <= R; j++) {
        if (!(pts[j] > pts[j - 1])) {
          localStrict = false;
          break;
        }
      }
      if (localStrict || (L === 0 && R === last)) {
        break;
      }
      if (L > 0) L--;
      if (R < last) R++;
    }
  }
}

/**
 * Map interior boundary timestamps from [oldA, oldB] to [newA, newB] via affine scaling
 * (or exact rigid shift when width is preserved), guaranteeing strict monotonicity and
 * minimum sub-interval spacing.
 */
export function remapInteriorBoundaries(
  oldA: number,
  oldB: number,
  interiorTimes: readonly number[],
  newA: number,
  newB: number,
  minSegDur = BLOCK_MIN_SEG_DUR
): number[] {
  const m = interiorTimes.length;
  if (m === 0) return [];

  const loBound = Math.min(newA, newB);
  const hiBound = Math.max(newA, newB);
  const oldDur = oldB - oldA;
  const newDur = newB - newA;

  // Safe clamp inside [newA, newB] when target span is degenerate (never return stale out-of-range timestamps!)
  if (!Number.isFinite(newDur) || newDur <= 1e-9) {
    if (Number.isFinite(newA) && Number.isFinite(newB) && newB > newA) {
      return Array.from({ length: m }, (_, i) =>
        Math.max(newA, Math.min(newB, newA + (newDur * (i + 1)) / (m + 1)))
      );
    }
    const safeVal = Number.isFinite(loBound) ? loBound : 0;
    return new Array<number>(m).fill(safeVal);
  }

  const segCount = m + 1;
  const useRound = newDur / segCount >= 1e-5;

  if (!Number.isFinite(oldDur) || oldDur <= 1e-12) {
    const evenPts = new Array<number>(m + 2);
    evenPts[0] = newA;
    evenPts[m + 1] = newB;
    for (let i = 0; i < m; i++) {
      const interp = newA + (newDur * (i + 1)) / segCount;
      evenPts[i + 1] = useRound ? roundTime6(interp) : interp;
    }
    enforceStrictMonotonicInterior(evenPts);
    return evenPts.slice(1, m + 1);
  }

  const isPureShift = Math.abs(newDur - oldDur) <= 1e-9;
  const dt = newA - oldA;
  const scale = newDur / oldDur;
  const raw = new Array<number>(m);

  for (let i = 0; i < m; i++) {
    const t = interiorTimes[i];
    const mapped = isPureShift ? t + dt : newA + (t - oldA) * scale;
    const rounded = useRound ? roundTime6(mapped) : mapped;
    raw[i] = Math.max(newA, Math.min(newB, rounded));
  }

  // Enforce proportional minimum segment floor
  const effMin = Math.min(Math.max(0, minSegDur), newDur / (segCount * 2));
  const pts = new Array<number>(m + 2);
  pts[0] = newA;
  pts[m + 1] = newB;
  for (let i = 0; i < m; i++) {
    const lo = pts[i] + effMin;
    const hi = newB - (m - i) * effMin;
    let val = raw[i];
    if (val < lo) val = lo;
    if (val > hi) val = hi;
    pts[i + 1] = Math.max(newA, Math.min(newB, val));
  }

  // Guaranteed strict monotonicity via conflict-segment linear re-interpolation between valid anchors
  enforceStrictMonotonicInterior(pts);

  return pts.slice(1, m + 1);
}

/**
 * Map a single timestamp (e.g. a TextTier point) from [oldA, oldB] to [newA, newB].
 */
export function remapTimestampInBlock(
  oldA: number,
  oldB: number,
  t: number,
  newA: number,
  newB: number
): number {
  const loBound = Math.min(newA, newB);
  const hiBound = Math.max(newA, newB);
  if (Math.abs(t - oldA) <= BLOCK_ALIGN_EPS) return newA;
  if (Math.abs(t - oldB) <= BLOCK_ALIGN_EPS) return newB;
  const oldDur = oldB - oldA;
  const newDur = newB - newA;
  if (!Number.isFinite(oldDur) || oldDur <= 1e-12 || !Number.isFinite(newDur) || newDur <= 1e-9) {
    return Math.max(loBound, Math.min(hiBound, newA));
  }
  const isPureShift = Math.abs(newDur - oldDur) <= 1e-9;
  const raw = isPureShift ? t + (newA - oldA) : newA + ((t - oldA) / oldDur) * newDur;
  const rounded = newDur >= 1e-4 ? roundTime6(raw) : raw;
  return Math.max(loBound, Math.min(hiBound, rounded));
}

/**
 * Resolve which aligned block and which edge ('left' | 'right') should be elastically resized
 * when Mod+dragging a boundary at `origTime` on `tierIndex`.
 * Prefers the widest visible aligned block touching `origTime` (so dragging 4.75s from a fine
 * sub-tier still resizes the enclosing 3-tier block cleanly).
 */
export function resolveBlockForBoundaryDrag(
  tg: TextGrid,
  tierIndex: number,
  origTime: number,
  selection: SimpleSelectionHint | null | undefined,
  hiddenTierIndices: readonly number[] = []
): ResolvedBoundaryBlock | null {
  if (!Number.isFinite(origTime)) return null;
  const hiddenSet = new Set(hiddenTierIndices);
  const tierCount = tg.tiers.length;

  const candidates: Array<{ block: AlignedBlock; side: 'left' | 'right'; priority: number }> = [];
  const seenSpans = new Set<string>();

  const tryCandidate = (
    candTierIdx: number,
    candItemIdx: number,
    xmin: number,
    xmax: number,
    side: 'left' | 'right',
    isSelected: boolean
  ) => {
    const key = `${side}:${xmin.toFixed(6)}:${xmax.toFixed(6)}`;
    if (seenSpans.has(key)) return;
    seenSpans.add(key);

    const block = findAlignedBlock(
      tg,
      { xmin, xmax, tierIndex: candTierIdx, itemIndex: candItemIdx },
      hiddenTierIndices
    );
    if (!block) return;

    const span = xmax - xmin;
    const priority =
      (isSelected ? 1000 : 0) +
      block.intervalSlices.length * 100 +
      (block.intervalSlices.some((s) => s.interiorTimes.length > 0) ? 50 : 0) +
      span;
    candidates.push({ block, side, priority });
  };

  // First inspect the explicitly selected interval if it touches origTime
  if (
    selection &&
    selection.kind === 'interval' &&
    selection.tierIndex !== undefined &&
    selection.itemIndex !== undefined
  ) {
    const selTier = tg.tiers[selection.tierIndex];
    const selIv = selTier?.kind === 'intervalTier' ? selTier.intervals[selection.itemIndex] : null;
    if (
      selIv &&
      isTierVisible(tierCount, selection.tierIndex, hiddenSet) &&
      selIv.text !== '' &&
      selIv.xmax > selIv.xmin
    ) {
      if (Math.abs(selIv.xmin - origTime) <= BLOCK_ALIGN_EPS) {
        tryCandidate(
          selection.tierIndex,
          selection.itemIndex,
          selIv.xmin,
          selIv.xmax,
          'left',
          true
        );
      } else if (Math.abs(selIv.xmax - origTime) <= BLOCK_ALIGN_EPS) {
        tryCandidate(
          selection.tierIndex,
          selection.itemIndex,
          selIv.xmin,
          selIv.xmax,
          'right',
          true
        );
      }
    }
  }

  // Scan all visible interval tiers for non-empty intervals starting or ending at origTime
  for (let ti = 0; ti < tierCount; ti++) {
    if (!isTierVisible(tierCount, ti, hiddenSet)) continue;
    const tier = tg.tiers[ti];
    if (tier.kind !== 'intervalTier') continue;

    for (let ii = 0; ii < tier.intervals.length; ii++) {
      const iv = tier.intervals[ii];
      if (iv.text === '' || iv.xmax <= iv.xmin) continue;
      if (Math.abs(iv.xmin - origTime) <= BLOCK_ALIGN_EPS) {
        tryCandidate(ti, ii, iv.xmin, iv.xmax, 'left', false);
      } else if (Math.abs(iv.xmax - origTime) <= BLOCK_ALIGN_EPS) {
        tryCandidate(ti, ii, iv.xmin, iv.xmax, 'right', false);
      }
    }
  }

  if (candidates.length === 0) return null;

  // Prefer candidates that include the dragged tierIndex
  const containingDragged = candidates.filter((c) =>
    c.block.intervalSlices.some((s) => s.tierIndex === tierIndex)
  );
  const pool = containingDragged.length > 0 ? containingDragged : candidates;
  pool.sort((a, b) => b.priority - a.priority);

  return { block: pool[0].block, side: pool[0].side };
}

function resolveNonCollidingPointTimes(
  rawMapped: readonly number[],
  ptLo: number,
  ptHi: number,
  outsideTimes: readonly number[]
): number[] {
  const k = rawMapped.length;
  if (k === 0) return [];

  const lo = Math.min(ptLo, ptHi);
  const hi = Math.max(ptLo, ptHi);
  const avail = hi - lo;
  const effStep =
    k <= 1
      ? 0
      : avail >= (k - 1) * POINT_MIN_GAP_SEC
        ? POINT_MIN_GAP_SEC
        : avail > 0
          ? avail / (k - 1)
          : 0;
  const useRound = effStep >= POINT_MIN_GAP_SEC || k === 1;

  const out = new Array<number>(k);
  for (let j = 0; j < k; j++) {
    const minJ = lo + j * effStep;
    const maxJ = hi - (k - 1 - j) * effStep;
    const floorJ = j === 0 ? minJ : out[j - 1] + effStep;
    let v = Math.max(floorJ, Math.min(maxJ, rawMapped[j]));
    if (useRound && hi - lo >= (k - 1) * POINT_MIN_GAP_SEC) {
      v = roundTime6(v);
      if (j > 0 && v < out[j - 1] + POINT_MIN_GAP_SEC - 1e-12) {
        v = roundTime6(out[j - 1] + POINT_MIN_GAP_SEC);
      }
    }
    out[j] = Math.max(lo, Math.min(hi, v));
  }

  // Backward pass if rounding pushed the tail past `hi`
  for (let j = k - 1; j >= 0; j--) {
    const maxJ = hi - (k - 1 - j) * effStep;
    if (out[j] > maxJ + 1e-12) {
      out[j] = useRound && effStep >= POINT_MIN_GAP_SEC ? roundTime6(maxJ) : maxJ;
    }
    if (j < k - 1 && out[j] > out[j + 1] - effStep + 1e-12) {
      const pulled = out[j + 1] - effStep;
      out[j] =
        useRound && effStep >= POINT_MIN_GAP_SEC
          ? Math.max(lo, roundTime6(out[j + 1] - POINT_MIN_GAP_SEC))
          : Math.max(lo, pulled);
    }
  }

  // Nudge single/edge points away from any outside point within 1e-6 if room exists
  if (outsideTimes.length > 0) {
    for (let j = 0; j < k; j++) {
      if (!outsideTimes.some((ot) => Math.abs(ot - out[j]) < POINT_MIN_GAP_SEC - 1e-12)) {
        continue;
      }
      const leftLim = j === 0 ? lo : out[j - 1] + effStep;
      const rightLim = j === k - 1 ? hi : out[j + 1] - effStep;
      const candRight = roundTime6(out[j] + POINT_MIN_GAP_SEC);
      const candLeft = roundTime6(out[j] - POINT_MIN_GAP_SEC);
      if (
        candRight <= rightLim + 1e-12 &&
        !outsideTimes.some((ot) => Math.abs(ot - candRight) < POINT_MIN_GAP_SEC - 1e-12)
      ) {
        out[j] = candRight;
      } else if (
        candLeft >= leftLim - 1e-12 &&
        !outsideTimes.some((ot) => Math.abs(ot - candLeft) < POINT_MIN_GAP_SEC - 1e-12)
      ) {
        out[j] = candLeft;
      }
    }
  }

  return out;
}

/**
 * Apply the validated block transform to draft tiers (via `editTier` mutator callback,
 * compatible with `historyModel.produceTgMutation` and `useEditorStore.commitTgMutation`).
 * Handles:
 * - Per-tier exact [tierOldA, tierOldB] preservation on fixed edges and neighbor seams (zero 8µs cross-tier overlap/gap)
 * - Rigid shift & proportional affine scaling of interior sub-boundaries
 * - Consuming adjacent empty intervals (`dropPrev` / `dropNext`) when flushed to their far edge
 * - Inserting new empty gap intervals when moving away from non-empty neighbors or tier bounds
 * - Remapping, de-colliding (>= 1e-6), and re-sorting TextTier points inside the block without crossing outside points
 */
export function applyBlockTransformToDraft(
  editTier: (tierIndex: number) => Tier | undefined,
  block: AlignedBlock,
  targetXmin: number,
  targetXmax: number,
  minSegDur = BLOCK_MIN_SEG_DUR
): AppliedBlockTransformResult {
  const oldA = block.xmin;
  const oldB = block.xmax;
  if (
    !Number.isFinite(targetXmin) ||
    !Number.isFinite(targetXmax) ||
    targetXmax <= targetXmin + 1e-9 ||
    (Math.abs(targetXmin - oldA) <= 1e-9 && Math.abs(targetXmax - oldB) <= 1e-9)
  ) {
    return {
      changed: false,
      nextAnchorItemIndex: block.anchorItemIndex,
      affectedTierCount: 0,
      finalXmin: oldA,
      finalXmax: oldB
    };
  }

  const leftEdgeFixed = Math.abs(targetXmin - oldA) <= 1e-9;
  const rightEdgeFixed = Math.abs(targetXmax - oldB) <= 1e-9;

  let finalXmin = leftEdgeFixed ? oldA : roundTime6(targetXmin);
  let finalXmax = rightEdgeFixed ? oldB : roundTime6(targetXmax);
  if (finalXmax <= finalXmin + 1e-9) {
    finalXmin = targetXmin;
    finalXmax = targetXmax;
  }

  let changed = false;
  let affectedTierCount = 0;
  let nextAnchorItemIndex = block.anchorItemIndex;

  // First pass: check if all moving edges flush cleanly to a common empty neighbor edge within 1e-6
  let hardLeftFloor = -Infinity;
  let hardRightCeil = Infinity;
  for (const slice of block.intervalSlices) {
    const tier = editTier(slice.tierIndex);
    if (!tier || tier.kind !== 'intervalTier') continue;
    const prevIv = slice.prevItemIndex !== null ? tier.intervals[slice.prevItemIndex] : null;
    const nextIv = slice.nextItemIndex !== null ? tier.intervals[slice.nextItemIndex] : null;
    const sliceMin = prevIv
      ? slice.prevIsEmpty
        ? prevIv.xmin
        : prevIv.xmax
      : slice.startItemIndex > 0
        ? Math.max(tier.xmin, tier.intervals[slice.startItemIndex - 1].xmax)
        : tier.xmin;
    const sliceMax = nextIv
      ? slice.nextIsEmpty
        ? nextIv.xmax
        : nextIv.xmin
      : slice.endItemIndex + 1 < tier.intervals.length
        ? Math.min(tier.xmax, tier.intervals[slice.endItemIndex + 1].xmin)
        : tier.xmax;
    if (sliceMin > hardLeftFloor) hardLeftFloor = sliceMin;
    if (sliceMax < hardRightCeil) hardRightCeil = sliceMax;
  }

  if (!leftEdgeFixed) {
    for (const slice of block.intervalSlices) {
      const tier = editTier(slice.tierIndex);
      if (!tier || tier.kind !== 'intervalTier') continue;
      const prevIv = slice.prevItemIndex !== null ? tier.intervals[slice.prevItemIndex] : null;
      if (
        slice.prevIsEmpty &&
        prevIv &&
        finalXmin <= prevIv.xmin + FLUSH_EPS_SEC &&
        prevIv.xmin >= hardLeftFloor - 1e-12
      ) {
        finalXmin = prevIv.xmin;
      }
    }
  }

  if (!rightEdgeFixed) {
    for (const slice of block.intervalSlices) {
      const tier = editTier(slice.tierIndex);
      if (!tier || tier.kind !== 'intervalTier') continue;
      const nextIv = slice.nextItemIndex !== null ? tier.intervals[slice.nextItemIndex] : null;
      if (
        slice.nextIsEmpty &&
        nextIv &&
        finalXmax >= nextIv.xmax - FLUSH_EPS_SEC &&
        nextIv.xmax <= hardRightCeil + 1e-12
      ) {
        finalXmax = nextIv.xmax;
      }
    }
  }

  // Second pass: mutate each participating interval tier using its own exact [tierOldA, tierOldB]
  for (const slice of block.intervalSlices) {
    const tier = editTier(slice.tierIndex);
    if (!tier || tier.kind !== 'intervalTier') continue;

    const startIdx = slice.startItemIndex;
    const endIdx = slice.endItemIndex;
    const tierOldA =
      Number.isFinite(slice.tierOldA) ? slice.tierOldA : tier.intervals[startIdx].xmin;
    const tierOldB =
      Number.isFinite(slice.tierOldB) ? slice.tierOldB : tier.intervals[endIdx].xmax;

    const prevIv = slice.prevItemIndex !== null ? tier.intervals[slice.prevItemIndex] : null;
    const nextIv = slice.nextItemIndex !== null ? tier.intervals[slice.nextItemIndex] : null;

    let sliceA = leftEdgeFixed ? tierOldA : finalXmin;
    let sliceB = rightEdgeFixed ? tierOldB : finalXmax;
    let dropPrev = false;
    let dropNext = false;

    // Resolve left boundary against this tier's exact neighbor / domain
    if (slice.prevItemIndex !== null && prevIv) {
      if (slice.prevIsEmpty) {
        if (sliceA <= prevIv.xmin + FLUSH_EPS_SEC) {
          sliceA = prevIv.xmin;
          dropPrev = true;
        }
      } else {
        sliceA = Math.max(sliceA, prevIv.xmax);
        if (sliceA - prevIv.xmax <= FLUSH_EPS_SEC) {
          sliceA = prevIv.xmax;
        }
      }
    } else {
      const hardLeft =
        startIdx > 0 ? Math.max(tier.xmin, tier.intervals[startIdx - 1].xmax) : tier.xmin;
      sliceA = Math.max(sliceA, hardLeft);
      if (Math.abs(sliceA - tierOldA) <= FLUSH_EPS_SEC) {
        sliceA = tierOldA;
      } else if (Math.abs(sliceA - hardLeft) <= FLUSH_EPS_SEC) {
        sliceA = hardLeft;
      }
    }

    // Resolve right boundary against this tier's exact neighbor / domain
    if (slice.nextItemIndex !== null && nextIv) {
      if (slice.nextIsEmpty) {
        if (sliceB >= nextIv.xmax - FLUSH_EPS_SEC) {
          sliceB = nextIv.xmax;
          dropNext = true;
        }
      } else {
        sliceB = Math.min(sliceB, nextIv.xmin);
        if (nextIv.xmin - sliceB <= FLUSH_EPS_SEC) {
          sliceB = nextIv.xmin;
        }
      }
    } else {
      const hardRight =
        endIdx + 1 < tier.intervals.length
          ? Math.min(tier.xmax, tier.intervals[endIdx + 1].xmin)
          : tier.xmax;
      sliceB = Math.min(sliceB, hardRight);
      if (Math.abs(sliceB - tierOldB) <= FLUSH_EPS_SEC) {
        sliceB = tierOldB;
      } else if (Math.abs(sliceB - hardRight) <= FLUSH_EPS_SEC) {
        sliceB = hardRight;
      }
    }

    if (sliceB <= sliceA + 1e-9) {
      continue;
    }

    const mappedInterior = remapInteriorBoundaries(
      tierOldA,
      tierOldB,
      slice.interiorTimes,
      sliceA,
      sliceB,
      minSegDur
    );

    const subCount = endIdx - startIdx + 1;
    let sliceChanged = false;
    for (let k = 0; k < subCount; k++) {
      const iv = tier.intervals[startIdx + k];
      const nextIvA = k === 0 ? sliceA : mappedInterior[k - 1];
      const nextIvB = k === subCount - 1 ? sliceB : mappedInterior[k];
      if (Math.abs(iv.xmin - nextIvA) > 1e-12 || Math.abs(iv.xmax - nextIvB) > 1e-12) {
        sliceChanged = true;
      }
      iv.xmin = nextIvA;
      iv.xmax = nextIvB;
    }

    // Handle right side first (indices after endIdx do not shift startIdx)
    if (dropNext && slice.nextItemIndex !== null) {
      tier.intervals.splice(slice.nextItemIndex, 1);
      sliceChanged = true;
    } else if (
      slice.nextItemIndex !== null &&
      slice.nextIsEmpty &&
      tier.intervals[slice.nextItemIndex]
    ) {
      if (Math.abs(tier.intervals[slice.nextItemIndex].xmin - sliceB) > 1e-12) {
        tier.intervals[slice.nextItemIndex].xmin = sliceB;
        sliceChanged = true;
      }
    } else if (sliceB < tierOldB - FLUSH_EPS_SEC) {
      // Moved left away from a non-empty right neighbor or tier end -> fill newly opened gap using exact tierOldB
      tier.intervals.splice(endIdx + 1, 0, {
        xmin: sliceB,
        xmax: tierOldB,
        text: ''
      });
      sliceChanged = true;
    }

    // Handle left side (may shift indices by -1 or +1)
    let indexDelta = 0;
    if (dropPrev && slice.prevItemIndex !== null) {
      tier.intervals.splice(slice.prevItemIndex, 1);
      indexDelta = -1;
      sliceChanged = true;
    } else if (
      slice.prevItemIndex !== null &&
      slice.prevIsEmpty &&
      tier.intervals[slice.prevItemIndex]
    ) {
      if (Math.abs(tier.intervals[slice.prevItemIndex].xmax - sliceA) > 1e-12) {
        tier.intervals[slice.prevItemIndex].xmax = sliceA;
        sliceChanged = true;
      }
    } else if (sliceA > tierOldA + FLUSH_EPS_SEC) {
      // Moved right away from a non-empty left neighbor or tier start -> fill newly opened gap using exact tierOldA
      tier.intervals.splice(startIdx, 0, {
        xmin: tierOldA,
        xmax: sliceA,
        text: ''
      });
      indexDelta = 1;
      sliceChanged = true;
    }

    if (slice.tierIndex === block.anchorTierIndex) {
      nextAnchorItemIndex = Math.max(0, block.anchorItemIndex + indexDelta);
      finalXmin = sliceA;
      finalXmax = sliceB;
    }

    if (sliceChanged) {
      changed = true;
      affectedTierCount++;
    }
  }

  // Third pass: mutate participating point tiers with outside-blocker clamping and >= 1e-6 spacing
  for (const ps of block.pointSlices) {
    const tier = editTier(ps.tierIndex);
    if (!tier || tier.kind !== 'textTier') continue;

    const validIndices = ps.pointIndices
      .filter((pi) => pi >= 0 && pi < tier.points.length && Number.isFinite(tier.points[pi].number))
      .sort((a, b) => tier.points[a].number - tier.points[b].number);
    if (validIndices.length === 0) continue;

    const movingSet = new Set(validIndices);
    const firstOrigT = tier.points[validIndices[0]].number;
    const lastOrigT = tier.points[validIndices[validIndices.length - 1]].number;

    const outsideTimes: number[] = [];
    let ptLo = Number.isFinite(tier.xmin) ? Math.max(tier.xmin, finalXmin) : finalXmin;
    let ptHi = Number.isFinite(tier.xmax) ? Math.min(tier.xmax, finalXmax) : finalXmax;

    for (let pi = 0; pi < tier.points.length; pi++) {
      if (movingSet.has(pi)) continue;
      const ot = tier.points[pi].number;
      if (!Number.isFinite(ot)) continue;
      outsideTimes.push(ot);
      if (ot <= firstOrigT) {
        ptLo = Math.max(ptLo, roundTime6(ot + POINT_MIN_GAP_SEC));
      }
      if (ot >= lastOrigT) {
        ptHi = Math.min(ptHi, roundTime6(ot - POINT_MIN_GAP_SEC));
      }
    }

    if (ptHi < ptLo) {
      continue;
    }

    const rawMapped = validIndices.map((pi) =>
      remapTimestampInBlock(oldA, oldB, tier.points[pi].number, finalXmin, finalXmax)
    );
    const resolvedTimes = resolveNonCollidingPointTimes(rawMapped, ptLo, ptHi, outsideTimes);

    let tierTouched = false;
    for (let j = 0; j < validIndices.length; j++) {
      const pt = tier.points[validIndices[j]];
      const nextT = resolvedTimes[j];
      if (Math.abs(nextT - pt.number) > 1e-12) {
        pt.number = nextT;
        tierTouched = true;
      }
    }

    if (tierTouched) {
      tier.points.sort((a, b) => a.number - b.number);
      changed = true;
      affectedTierCount++;
    }
  }

  return {
    changed,
    nextAnchorItemIndex,
    affectedTierCount,
    finalXmin,
    finalXmax
  };
}
