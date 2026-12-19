import type { Interval, TextGrid, Tier } from '../bridge/types.ts';
import { cloneStyleDocument } from './palettes.ts';
import { TIME_MATCH_EPS } from './resolveStyle.ts';
import type {
  BoundaryStyleOverride,
  IntervalStyleOverride,
  PointStyleOverride,
  ReconcileReport,
  StyleDocument,
  TierStylePatch
} from './types.ts';

const FUZZY_THRESHOLD = 0.45;
const MIN_FUZZY_INTERVAL_IOU = 0.25;
const BOUNDARY_INSIDE_EPS = 1e-6;

let splitIdSeq = 0;
function nextDerivedId(baseId: string, suffix: number): string {
  splitIdSeq += 1;
  return `${baseId}-s${suffix}-${splitIdSeq}`;
}

function normalizedLevenshteinSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (la === 0 && lb === 0) return 1;
  if (la === 0 || lb === 0) return 0;

  let prev = new Array<number>(lb + 1);
  let curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j += 1) prev[j] = j;

  for (let i = 1; i <= la; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return 1 - prev[lb] / Math.max(la, lb);
}

function intervalIoU(aMin: number, aMax: number, bMin: number, bMax: number): number {
  const inter = Math.max(0, Math.min(aMax, bMax) - Math.max(aMin, bMin));
  if (inter <= 0) return 0;
  const union = Math.max(aMax, bMax) - Math.min(aMin, bMin);
  if (union <= 0) return 0;
  return inter / union;
}

// ============================================================================
// Live edit propagation helpers (pure functions)
// ============================================================================

/**
 * Propagate interval overrides when interval `origIndex` on `tierIndex` is split
 * into `newIntervals` (length >= 1).
 * - Non-empty child segments inherit the original interval style.
 * - Empty/silence child segments do NOT inherit color blocks.
 * - Subsequent interval indices on the same tier shift by `(newIntervals.length - 1)`.
 */
export function propagateStylesOnSplit(
  doc: StyleDocument,
  tierIndex: number,
  tierName: string,
  origIndex: number,
  origXmin: number,
  origXmax: number,
  newIntervals: readonly Interval[]
): StyleDocument {
  if (newIntervals.length === 0) return doc;
  const delta = newIntervals.length - 1;
  const next = cloneStyleDocument(doc);

  let sourceOverride: IntervalStyleOverride | null = null;
  const updatedOverrides: IntervalStyleOverride[] = [];

  for (const ov of next.intervalOverrides) {
    const isSameTier = ov.tierIndex === tierIndex;
    const isTarget =
      isSameTier &&
      (ov.itemIndex === origIndex ||
        (Math.abs(ov.xmin - origXmin) <= TIME_MATCH_EPS &&
          Math.abs(ov.xmax - origXmax) <= TIME_MATCH_EPS));

    if (isTarget) {
      sourceOverride = ov;
      continue;
    }

    if (isSameTier && ov.itemIndex > origIndex) {
      updatedOverrides.push({
        ...ov,
        tierName,
        itemIndex: ov.itemIndex + delta
      });
    } else {
      updatedOverrides.push(ov);
    }
  }

  if (sourceOverride) {
    let emitted = 0;
    for (let k = 0; k < newIntervals.length; k += 1) {
      const child = newIntervals[k];
      if (child.text.trim().length === 0) continue;
      updatedOverrides.push({
        id: emitted === 0 ? sourceOverride.id : nextDerivedId(sourceOverride.id, k),
        tierIndex,
        tierName,
        itemIndex: origIndex + k,
        xmin: child.xmin,
        xmax: child.xmax,
        textSnapshot: child.text,
        style: { ...sourceOverride.style }
      });
      emitted += 1;
    }
  }

  next.intervalOverrides = updatedOverrides;
  return next;
}

/**
 * Propagate interval & boundary overrides when contiguous intervals
 * `[startIndex..endIndex]` on `tierIndex` are merged into `mergedInterval`.
 * - Priority for inherited style: `primaryIndex` (if styled) -> first non-empty styled
 *   interval -> first styled interval in range.
 * - Subsequent interval indices shift left by `(endIndex - startIndex)`.
 * - Tier-specific boundary overrides strictly inside the merged span are removed.
 */
export function propagateStylesOnMerge(
  doc: StyleDocument,
  tierIndex: number,
  tierName: string,
  startIndex: number,
  endIndex: number,
  mergedInterval: Interval,
  primaryIndex?: number
): StyleDocument {
  if (endIndex < startIndex) return doc;
  const removedCount = endIndex - startIndex;
  const next = cloneStyleDocument(doc);

  const inRange: IntervalStyleOverride[] = [];
  const kept: IntervalStyleOverride[] = [];

  for (const ov of next.intervalOverrides) {
    if (ov.tierIndex === tierIndex && ov.itemIndex >= startIndex && ov.itemIndex <= endIndex) {
      inRange.push(ov);
    } else if (ov.tierIndex === tierIndex && ov.itemIndex > endIndex) {
      kept.push({
        ...ov,
        tierName,
        itemIndex: ov.itemIndex - removedCount
      });
    } else {
      kept.push(ov);
    }
  }

  if (inRange.length > 0) {
    let chosen: IntervalStyleOverride | undefined;
    if (primaryIndex !== undefined) {
      chosen = inRange.find((o) => o.itemIndex === primaryIndex);
    }
    if (!chosen) {
      chosen = inRange.find((o) => o.textSnapshot.trim().length > 0);
    }
    if (!chosen) {
      chosen = inRange[0];
    }

    kept.push({
      id: chosen.id,
      tierIndex,
      tierName,
      itemIndex: startIndex,
      xmin: mergedInterval.xmin,
      xmax: mergedInterval.xmax,
      textSnapshot: mergedInterval.text,
      style: { ...chosen.style }
    });
  }

  next.intervalOverrides = kept;

  // Remove tier-specific boundary overrides eliminated inside the merged interval
  next.boundaryOverrides = next.boundaryOverrides.filter((b) => {
    if (b.tierIndex !== tierIndex) return true;
    return !(
      b.time > mergedInterval.xmin + BOUNDARY_INSIDE_EPS &&
      b.time < mergedInterval.xmax - BOUNDARY_INSIDE_EPS
    );
  });

  return next;
}

/**
 * Propagate boundary & adjacent interval overrides when a boundary moves from
 * `oldTime` to `newTime`. When `linked` is true, aligned boundaries & adjacent
 * interval edges across visible tiers (plus shared global boundary overrides) move together.
 */
export function propagateStylesOnBoundaryMove(
  doc: StyleDocument,
  tierIndex: number,
  _tierName: string,
  oldTime: number,
  newTime: number,
  linked: boolean,
  hiddenTierIndices?: readonly number[]
): StyleDocument {
  if (Math.abs(newTime - oldTime) <= 1e-12) return doc;
  const hiddenSet =
    hiddenTierIndices && hiddenTierIndices.length > 0 ? new Set(hiddenTierIndices) : null;
  const next = cloneStyleDocument(doc);

  next.boundaryOverrides = next.boundaryOverrides.map((ov) => {
    if (ov.tierIndex !== null && hiddenSet?.has(ov.tierIndex)) return ov;
    const matchesTier = linked ? true : ov.tierIndex === tierIndex;
    if (matchesTier && Math.abs(ov.time - oldTime) <= TIME_MATCH_EPS) {
      return { ...ov, time: newTime };
    }
    return ov;
  });

  next.intervalOverrides = next.intervalOverrides.map((ov) => {
    if (hiddenSet?.has(ov.tierIndex)) return ov;
    if (!linked && ov.tierIndex !== tierIndex) return ov;
    let xmin = ov.xmin;
    let xmax = ov.xmax;
    let changed = false;
    if (Math.abs(ov.xmin - oldTime) <= TIME_MATCH_EPS) {
      xmin = newTime;
      changed = true;
    }
    if (Math.abs(ov.xmax - oldTime) <= TIME_MATCH_EPS) {
      xmax = newTime;
      changed = true;
    }
    return changed ? { ...ov, xmin, xmax } : ov;
  });

  return next;
}

interface IntervalBounds {
  xmin: number;
  xmax: number;
}

function ensureSortedFiniteNumbers(values: readonly number[]): readonly number[] {
  let prev = -Infinity;
  let sorted = true;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (!Number.isFinite(v) || v < prev) {
      sorted = false;
      break;
    }
    prev = v;
  }
  if (sorted) return values;
  const copy: number[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (Number.isFinite(v)) copy.push(v);
  }
  copy.sort((a, b) => a - b);
  return copy;
}

function hasSortedTimeWithinEps(
  sortedTimes: readonly number[],
  target: number,
  eps: number
): boolean {
  const len = sortedTimes.length;
  if (len === 0 || !Number.isFinite(target)) return false;

  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedTimes[mid] < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  return (
    (lo < len && Math.abs(sortedTimes[lo] - target) <= eps) ||
    (lo > 0 && Math.abs(sortedTimes[lo - 1] - target) <= eps)
  );
}

function hasSortedIntervalWithinEps(
  sortedRanges: readonly IntervalBounds[],
  xmin: number,
  xmax: number,
  eps: number
): boolean {
  const len = sortedRanges.length;
  if (len === 0 || !Number.isFinite(xmin) || !Number.isFinite(xmax)) return false;

  let lo = 0;
  let hi = len;
  const minX = xmin - eps;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedRanges[mid].xmin < minX) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  while (lo > 0 && Math.abs(sortedRanges[lo - 1].xmin - xmin) <= eps) {
    lo -= 1;
  }

  for (let j = lo; j < len; j += 1) {
    const ref = sortedRanges[j];
    if (ref.xmin > xmin && ref.xmin - xmin > eps) break;
    if (Math.abs(ref.xmin - xmin) <= eps && Math.abs(ref.xmax - xmax) <= eps) {
      return true;
    }
  }
  return false;
}

function ensureSortedFiniteIntervals(
  intervals: readonly IntervalBounds[]
): readonly IntervalBounds[] {
  let prevXmin = -Infinity;
  let sorted = true;
  for (let i = 0; i < intervals.length; i += 1) {
    const iv = intervals[i];
    if (!Number.isFinite(iv.xmin) || !Number.isFinite(iv.xmax) || iv.xmin < prevXmin) {
      sorted = false;
      break;
    }
    prevXmin = iv.xmin;
  }
  if (sorted) return intervals;

  const copy: IntervalBounds[] = [];
  for (let i = 0; i < intervals.length; i += 1) {
    const iv = intervals[i];
    if (Number.isFinite(iv.xmin) && Number.isFinite(iv.xmax)) {
      copy.push({ xmin: iv.xmin, xmax: iv.xmax });
    }
  }
  copy.sort((a, b) => a.xmin - b.xmin);
  return copy;
}

function forEachMatchedIntervalIndex(
  refs: readonly IntervalBounds[],
  queries: readonly IntervalBounds[],
  eps: number,
  onMatch: (queryIndex: number) => void
): void {
  if (refs.length === 0 || queries.length === 0) return;

  const sortedRefs = ensureSortedFiniteIntervals(refs);
  if (sortedRefs.length === 0) return;

  let queriesSorted = true;
  let prevXmin = -Infinity;
  for (let i = 0; i < queries.length; i += 1) {
    const q = queries[i];
    if (!Number.isFinite(q.xmin) || !Number.isFinite(q.xmax) || q.xmin < prevXmin) {
      queriesSorted = false;
      break;
    }
    prevXmin = q.xmin;
  }

  let windowStart = 0;
  if (queriesSorted) {
    for (let i = 0; i < queries.length; i += 1) {
      const q = queries[i];
      while (
        windowStart < sortedRefs.length &&
        sortedRefs[windowStart].xmin < q.xmin &&
        q.xmin - sortedRefs[windowStart].xmin > eps
      ) {
        windowStart += 1;
      }
      for (let j = windowStart; j < sortedRefs.length; j += 1) {
        const ref = sortedRefs[j];
        if (ref.xmin > q.xmin && ref.xmin - q.xmin > eps) break;
        if (Math.abs(ref.xmin - q.xmin) <= eps && Math.abs(ref.xmax - q.xmax) <= eps) {
          onMatch(i);
          break;
        }
      }
    }
    return;
  }

  const indexedQueries: Array<{ xmin: number; xmax: number; index: number }> = [];
  for (let i = 0; i < queries.length; i += 1) {
    const q = queries[i];
    if (Number.isFinite(q.xmin) && Number.isFinite(q.xmax)) {
      indexedQueries.push({ xmin: q.xmin, xmax: q.xmax, index: i });
    }
  }
  indexedQueries.sort((a, b) => a.xmin - b.xmin);

  for (let i = 0; i < indexedQueries.length; i += 1) {
    const q = indexedQueries[i];
    while (
      windowStart < sortedRefs.length &&
      sortedRefs[windowStart].xmin < q.xmin &&
      q.xmin - sortedRefs[windowStart].xmin > eps
    ) {
      windowStart += 1;
    }
    for (let j = windowStart; j < sortedRefs.length; j += 1) {
      const ref = sortedRefs[j];
      if (ref.xmin > q.xmin && ref.xmin - q.xmin > eps) break;
      if (Math.abs(ref.xmin - q.xmin) <= eps && Math.abs(ref.xmax - q.xmax) <= eps) {
        onMatch(q.index);
        break;
      }
    }
  }
}

export interface ReconcileOptions {
  pinnedIntervalTiers?: ReadonlyMap<string, number>;
  pinnedBoundaryTiers?: ReadonlyMap<string, number | null>;
  pinnedPointTiers?: ReadonlyMap<string, number>;
  protectedIntervals?: ReadonlySet<string>;
  protectedBoundaries?: ReadonlySet<string>;
  protectedPoints?: ReadonlySet<string>;
  skipOrphanedFuzzyRecovery?: boolean;
}

/**
 * General structural change synchronizer (tier add/delete/reorder/rename,
 * arbitrary interval/point insert/delete). Remaps `#<index>` tier styles and
 * reconciles all object overrides against `nextTg`.
 *
 * When `explicitTierMap` is provided (mapping surviving `prevTierIndex -> nextTierIndex`),
 * exact tier identity is used instead of name/kind heuristics so duplicate-named or
 * empty-named tiers never swap or inherit deleted-tier styles.
 */
export function propagateStylesOnTierChange(
  doc: StyleDocument,
  prevTg: TextGrid,
  nextTg: TextGrid,
  explicitTierMap?: ReadonlyMap<number, number>
): StyleDocument {
  const next = cloneStyleDocument(doc);

  const prevToNextTier = new Map<number, number>();
  const usedNextTiers = new Set<number>();

  if (explicitTierMap) {
    for (const [pi, ni] of explicitTierMap.entries()) {
      if (
        Number.isInteger(pi) &&
        Number.isInteger(ni) &&
        pi >= 0 &&
        pi < prevTg.tiers.length &&
        ni >= 0 &&
        ni < nextTg.tiers.length &&
        !usedNextTiers.has(ni) &&
        prevTg.tiers[pi].kind === nextTg.tiers[ni].kind
      ) {
        prevToNextTier.set(pi, ni);
        usedNextTiers.add(ni);
      }
    }
  } else {
    // Build prevTierIndex -> nextTierIndex map by (name, kind) occurrence order
    for (let pi = 0; pi < prevTg.tiers.length; pi += 1) {
      const pt = prevTg.tiers[pi];
      for (let ni = 0; ni < nextTg.tiers.length; ni += 1) {
        if (usedNextTiers.has(ni)) continue;
        const nt = nextTg.tiers[ni];
        if (nt.name === pt.name && nt.kind === pt.kind) {
          prevToNextTier.set(pi, ni);
          usedNextTiers.add(ni);
          break;
        }
      }
    }

    // Fallback for renamed tier at the same position with same kind
    for (let pi = 0; pi < prevTg.tiers.length; pi += 1) {
      if (prevToNextTier.has(pi)) continue;
      const pt = prevTg.tiers[pi];
      if (
        pi < nextTg.tiers.length &&
        !usedNextTiers.has(pi) &&
        nextTg.tiers[pi].kind === pt.kind
      ) {
        prevToNextTier.set(pi, pi);
        usedNextTiers.add(pi);
      }
    }
  }

  // Remap index-keyed `#<n>` tierStyles and renamed tierStyle keys
  const remappedTierStyles: Record<string, TierStylePatch> = {};
  for (const [key, patch] of Object.entries(next.tierStyles)) {
    const idxMatch = /^#(\d+)$/.exec(key);
    if (idxMatch) {
      const oldIdx = Number(idxMatch[1]);
      const newIdx = prevToNextTier.get(oldIdx);
      if (newIdx !== undefined) {
        remappedTierStyles[`#${newIdx}`] = patch;
      }
    } else {
      const prevMatchingIndices: number[] = [];
      for (let pi = 0; pi < prevTg.tiers.length; pi += 1) {
        if (prevTg.tiers[pi].name === key) prevMatchingIndices.push(pi);
      }
      if (prevMatchingIndices.length > 0) {
        const mappedNextIndices = prevMatchingIndices
          .map((pi) => prevToNextTier.get(pi))
          .filter((ni): ni is number => ni !== undefined);
        if (mappedNextIndices.length > 0) {
          const sameNameSurvives = mappedNextIndices.some(
            (ni) => nextTg.tiers[ni].name === key
          );
          const targetName = sameNameSurvives
            ? key
            : nextTg.tiers[mappedNextIndices[0]].name;
          remappedTierStyles[targetName] = patch;
        }
      } else if (nextTg.tiers.some((t) => t.name === key)) {
        remappedTierStyles[key] = patch;
      }
    }
  }
  next.tierStyles = remappedTierStyles;

  // Identify pre-existing unstyled elements in prevTg that survived unchanged in nextTg,
  // preventing deleted overrides from fuzzy-hijacking adjacent uncolored bystanders.
  const protectedIntervals = new Set<string>();
  const protectedBoundaries = new Set<string>();
  const protectedPoints = new Set<string>();

  const intervalOverridesByTier = new Map<
    number,
    { itemIndices: Set<number>; ranges: IntervalBounds[] }
  >();
  for (const ov of doc.intervalOverrides) {
    let entry = intervalOverridesByTier.get(ov.tierIndex);
    if (!entry) {
      entry = { itemIndices: new Set<number>(), ranges: [] };
      intervalOverridesByTier.set(ov.tierIndex, entry);
    }
    entry.itemIndices.add(ov.itemIndex);
    if (Number.isFinite(ov.xmin) && Number.isFinite(ov.xmax)) {
      entry.ranges.push({ xmin: ov.xmin, xmax: ov.xmax });
    }
  }
  for (const entry of intervalOverridesByTier.values()) {
    entry.ranges.sort((a, b) => a.xmin - b.xmin);
  }

  const boundaryOverrideTimesByTier = new Map<number, number[]>();
  const globalBoundaryOverrideTimes: number[] = [];
  for (const ov of doc.boundaryOverrides) {
    if (!Number.isFinite(ov.time)) continue;
    if (ov.tierIndex === null) {
      globalBoundaryOverrideTimes.push(ov.time);
    } else {
      let times = boundaryOverrideTimesByTier.get(ov.tierIndex);
      if (!times) {
        times = [];
        boundaryOverrideTimesByTier.set(ov.tierIndex, times);
      }
      times.push(ov.time);
    }
  }
  globalBoundaryOverrideTimes.sort((a, b) => a - b);
  for (const times of boundaryOverrideTimesByTier.values()) {
    times.sort((a, b) => a - b);
  }

  const pointOverridesByTier = new Map<number, { itemIndices: Set<number>; times: number[] }>();
  for (const ov of doc.pointOverrides) {
    let entry = pointOverridesByTier.get(ov.tierIndex);
    if (!entry) {
      entry = { itemIndices: new Set<number>(), times: [] };
      pointOverridesByTier.set(ov.tierIndex, entry);
    }
    entry.itemIndices.add(ov.itemIndex);
    if (Number.isFinite(ov.time)) {
      entry.times.push(ov.time);
    }
  }
  for (const entry of pointOverridesByTier.values()) {
    entry.times.sort((a, b) => a - b);
  }

  for (const [prevTi, nextTi] of prevToNextTier.entries()) {
    const prevTier = prevTg.tiers[prevTi];
    const nextTier = nextTg.tiers[nextTi];
    if (prevTier.kind === 'intervalTier' && nextTier.kind === 'intervalTier') {
      const tierIntervalOverrides = intervalOverridesByTier.get(prevTi);
      const unstyledPrevIntervals = tierIntervalOverrides
        ? prevTier.intervals.filter(
            (iv, pi) =>
              !tierIntervalOverrides.itemIndices.has(pi) &&
              !hasSortedIntervalWithinEps(
                tierIntervalOverrides.ranges,
                iv.xmin,
                iv.xmax,
                TIME_MATCH_EPS
              )
          )
        : prevTier.intervals;

      forEachMatchedIntervalIndex(
        unstyledPrevIntervals,
        nextTier.intervals,
        TIME_MATCH_EPS,
        (ni) => {
          protectedIntervals.add(`${nextTi}:${ni}`);
        }
      );

      const tierBoundaryOverrideTimes = boundaryOverrideTimesByTier.get(prevTi);
      const prevTimes = collectTierBoundaryTimes(prevTier);
      const unstyledPrevTimes = tierBoundaryOverrideTimes
        ? prevTimes.filter(
            (t) => !hasSortedTimeWithinEps(tierBoundaryOverrideTimes, t, TIME_MATCH_EPS)
          )
        : prevTimes;
      const sortedUnstyledPrevTimes = ensureSortedFiniteNumbers(unstyledPrevTimes);
      const nextTimes = collectTierBoundaryTimes(nextTier);
      for (let ci = 0; ci < nextTimes.length; ci += 1) {
        if (hasSortedTimeWithinEps(sortedUnstyledPrevTimes, nextTimes[ci], TIME_MATCH_EPS)) {
          protectedBoundaries.add(`${nextTi}:${ci}`);
        }
      }
    } else if (prevTier.kind === 'textTier' && nextTier.kind === 'textTier') {
      const tierPointOverrides = pointOverridesByTier.get(prevTi);
      const unstyledPrevPointTimes: number[] = [];
      for (let pi = 0; pi < prevTier.points.length; pi += 1) {
        const pt = prevTier.points[pi];
        if (
          tierPointOverrides &&
          (tierPointOverrides.itemIndices.has(pi) ||
            hasSortedTimeWithinEps(tierPointOverrides.times, pt.number, TIME_MATCH_EPS))
        ) {
          continue;
        }
        if (Number.isFinite(pt.number)) {
          unstyledPrevPointTimes.push(pt.number);
        }
      }
      const sortedUnstyledPrevPointTimes = ensureSortedFiniteNumbers(unstyledPrevPointTimes);
      for (let ni = 0; ni < nextTier.points.length; ni += 1) {
        if (
          hasSortedTimeWithinEps(
            sortedUnstyledPrevPointTimes,
            nextTier.points[ni].number,
            TIME_MATCH_EPS
          )
        ) {
          protectedPoints.add(`${nextTi}:${ni}`);
        }
      }
    }
  }

  const prevGlobalTimes = collectAllBoundaryTimes(prevTg);
  const unstyledGlobalTimes =
    globalBoundaryOverrideTimes.length > 0
      ? prevGlobalTimes.filter(
          (t) => !hasSortedTimeWithinEps(globalBoundaryOverrideTimes, t, TIME_MATCH_EPS)
        )
      : prevGlobalTimes;
  const sortedUnstyledGlobalTimes = ensureSortedFiniteNumbers(unstyledGlobalTimes);
  const nextGlobalTimes = collectAllBoundaryTimes(nextTg);
  for (let ci = 0; ci < nextGlobalTimes.length; ci += 1) {
    if (hasSortedTimeWithinEps(sortedUnstyledGlobalTimes, nextGlobalTimes[ci], TIME_MATCH_EPS)) {
      protectedBoundaries.add(`global:${ci}`);
    }
  }

  // Partition active overrides: mapped tiers are pinned to their exact mapped tier;
  // unmapped (deleted) tiers are moved straight to orphaned so they never bleed into
  // surviving duplicate/empty-named tiers.
  const pinnedIntervalTiers = new Map<string, number>();
  const pinnedBoundaryTiers = new Map<string, number | null>();
  const pinnedPointTiers = new Map<string, number>();

  const activeIntervals: IntervalStyleOverride[] = [];
  const deletedTierIntervals: IntervalStyleOverride[] = [];
  for (const ov of next.intervalOverrides) {
    const mapped = prevToNextTier.get(ov.tierIndex);
    if (mapped !== undefined) {
      const remapped = { ...ov, tierIndex: mapped, tierName: nextTg.tiers[mapped].name };
      activeIntervals.push(remapped);
      pinnedIntervalTiers.set(remapped.id, mapped);
    } else {
      deletedTierIntervals.push(ov);
    }
  }
  next.intervalOverrides = activeIntervals;

  const activeBoundaries: BoundaryStyleOverride[] = [];
  const deletedTierBoundaries: BoundaryStyleOverride[] = [];
  for (const ov of next.boundaryOverrides) {
    if (ov.tierIndex === null) {
      activeBoundaries.push(ov);
      pinnedBoundaryTiers.set(ov.id, null);
      continue;
    }
    const mapped = prevToNextTier.get(ov.tierIndex);
    if (mapped !== undefined) {
      const remapped = { ...ov, tierIndex: mapped, tierName: nextTg.tiers[mapped].name };
      activeBoundaries.push(remapped);
      pinnedBoundaryTiers.set(remapped.id, mapped);
    } else {
      deletedTierBoundaries.push(ov);
    }
  }
  next.boundaryOverrides = activeBoundaries;

  const activePoints: PointStyleOverride[] = [];
  const deletedTierPoints: PointStyleOverride[] = [];
  for (const ov of next.pointOverrides) {
    const mapped = prevToNextTier.get(ov.tierIndex);
    if (mapped !== undefined) {
      const remapped = { ...ov, tierIndex: mapped, tierName: nextTg.tiers[mapped].name };
      activePoints.push(remapped);
      pinnedPointTiers.set(remapped.id, mapped);
    } else {
      deletedTierPoints.push(ov);
    }
  }
  next.pointOverrides = activePoints;

  // Remap existing orphaned overrides that belong to surviving mapped tiers;
  // hold aside unmapped orphans so they don't cross-match duplicate-named tiers.
  const heldOrphanIntervals: IntervalStyleOverride[] = [];
  const heldOrphanBoundaries: BoundaryStyleOverride[] = [];
  const heldOrphanPoints: PointStyleOverride[] = [];

  if (next.orphaned) {
    const remappedOrphanIntervals: IntervalStyleOverride[] = [];
    for (const ov of next.orphaned.intervals) {
      const mapped = prevToNextTier.get(ov.tierIndex);
      if (mapped !== undefined) {
        const remapped = { ...ov, tierIndex: mapped, tierName: nextTg.tiers[mapped].name };
        remappedOrphanIntervals.push(remapped);
        pinnedIntervalTiers.set(remapped.id, mapped);
      } else {
        heldOrphanIntervals.push(ov);
      }
    }

    const remappedOrphanBoundaries: BoundaryStyleOverride[] = [];
    for (const ov of next.orphaned.boundaries) {
      if (ov.tierIndex === null) {
        remappedOrphanBoundaries.push(ov);
        pinnedBoundaryTiers.set(ov.id, null);
        continue;
      }
      const mapped = prevToNextTier.get(ov.tierIndex);
      if (mapped !== undefined) {
        const remapped = { ...ov, tierIndex: mapped, tierName: nextTg.tiers[mapped].name };
        remappedOrphanBoundaries.push(remapped);
        pinnedBoundaryTiers.set(remapped.id, mapped);
      } else {
        heldOrphanBoundaries.push(ov);
      }
    }

    const remappedOrphanPoints: PointStyleOverride[] = [];
    for (const ov of next.orphaned.points) {
      const mapped = prevToNextTier.get(ov.tierIndex);
      if (mapped !== undefined) {
        const remapped = { ...ov, tierIndex: mapped, tierName: nextTg.tiers[mapped].name };
        remappedOrphanPoints.push(remapped);
        pinnedPointTiers.set(remapped.id, mapped);
      } else {
        heldOrphanPoints.push(ov);
      }
    }

    next.orphaned = {
      intervals: remappedOrphanIntervals,
      boundaries: remappedOrphanBoundaries,
      points: remappedOrphanPoints
    };
  }

  const reconciled = reconcileStyleDocument(next, nextTg, {
    pinnedIntervalTiers,
    pinnedBoundaryTiers,
    pinnedPointTiers,
    protectedIntervals,
    protectedBoundaries,
    protectedPoints,
    skipOrphanedFuzzyRecovery: true
  }).doc;

  const extraIntervals = [...deletedTierIntervals, ...heldOrphanIntervals];
  const extraBoundaries = [...deletedTierBoundaries, ...heldOrphanBoundaries];
  const extraPoints = [...deletedTierPoints, ...heldOrphanPoints];

  if (extraIntervals.length > 0 || extraBoundaries.length > 0 || extraPoints.length > 0) {
    reconciled.orphaned = {
      intervals: [...(reconciled.orphaned?.intervals ?? []), ...extraIntervals],
      boundaries: [...(reconciled.orphaned?.boundaries ?? []), ...extraBoundaries],
      points: [...(reconciled.orphaned?.points ?? []), ...extraPoints]
    };
  }

  return reconciled;
}

// ============================================================================
// Three-tier external reconciliation
// ============================================================================

function findTargetTierIndex(
  tg: TextGrid,
  tierName: string,
  preferredIndex: number,
  expectedKind: Tier['kind']
): number {
  // 1. Exact name + kind match; if duplicate names exist, pick closest to preferredIndex
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < tg.tiers.length; i += 1) {
    const t = tg.tiers[i];
    if (t.kind === expectedKind && t.name === tierName) {
      const dist = Math.abs(i - preferredIndex);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
  }
  if (bestIdx >= 0) return bestIdx;

  // 2. Same preferred index & kind (tier may have been renamed externally)
  if (
    preferredIndex >= 0 &&
    preferredIndex < tg.tiers.length &&
    tg.tiers[preferredIndex].kind === expectedKind
  ) {
    return preferredIndex;
  }

  return -1;
}

function collectTierBoundaryTimes(tier: Tier): number[] {
  const times: number[] = [];
  if (tier.kind === 'intervalTier') {
    for (let i = 0; i < tier.intervals.length; i += 1) {
      const iv = tier.intervals[i];
      if (i === 0) times.push(iv.xmin);
      times.push(iv.xmax);
    }
  } else {
    for (const pt of tier.points) {
      times.push(pt.number);
    }
  }
  return times;
}

function collectAllBoundaryTimes(tg: TextGrid): number[] {
  const raw: number[] = [];
  for (const tier of tg.tiers) {
    for (const t of collectTierBoundaryTimes(tier)) {
      raw.push(t);
    }
  }
  raw.sort((a, b) => a - b);
  const dedup: number[] = [];
  for (const t of raw) {
    if (dedup.length === 0 || Math.abs(t - dedup[dedup.length - 1]) > 1e-6) {
      dedup.push(t);
    }
  }
  return dedup;
}

/**
 * Three-tier reconciliation of a StyleDocument against an externally edited TextGrid:
 * - Level 1 (Exact): same tier + time within 1e-4s (or same index & time).
 * - Level 2 (Fuzzy):
 *     - Intervals: IoU >= 0.25 and IoU * 0.65 + textSimilarity * 0.25 + indexProximity * 0.10 >= 0.45
 *     - Boundaries / Points: proximity + text similarity within adaptive time window >= 0.45,
 *       with 1-to-1 occupancy deduplication so multiple overrides never claim the same target.
 * - Level 3 (Orphaned): unmatched overrides are preserved in `doc.orphaned` instead of discarded.
 */
export function reconcileStyleDocument(
  doc: StyleDocument,
  tg: TextGrid,
  opts?: ReconcileOptions
): { doc: StyleDocument; report: ReconcileReport } {
  const next = cloneStyleDocument(doc);
  const domainDuration = Math.max(0.1, tg.xmax - tg.xmin);
  const boundaryWindow = Math.max(0.15, Math.min(0.5, domainDuration * 0.05));

  const report: ReconcileReport = {
    exactMatches: 0,
    fuzzyMatches: 0,
    orphanedCount: 0,
    recoveredFromOrphaned: 0,
    details: {
      intervals: { exact: 0, fuzzy: 0, orphaned: 0 },
      boundaries: { exact: 0, fuzzy: 0, orphaned: 0 },
      points: { exact: 0, fuzzy: 0, orphaned: 0 }
    }
  };

  // --- 1. Intervals ---
  const intervalInputs: Array<{ ov: IntervalStyleOverride; fromOrphaned: boolean }> = [
    ...next.intervalOverrides.map((ov) => ({ ov, fromOrphaned: false })),
    ...(next.orphaned?.intervals ?? []).map((ov) => ({ ov, fromOrphaned: true }))
  ];
  const matchedIntervals: IntervalStyleOverride[] = [];
  const orphanedIntervals: IntervalStyleOverride[] = [];
  const occupiedIntervals = new Set<string>();
  const pendingIntervalFuzzy: Array<{
    ov: IntervalStyleOverride;
    targetTierIdx: number;
    fromOrphaned: boolean;
  }> = [];

  for (const entry of intervalInputs) {
    const { ov, fromOrphaned } = entry;
    const pinnedTier = opts?.pinnedIntervalTiers?.get(ov.id);
    const targetTierIdx =
      pinnedTier !== undefined
        ? pinnedTier >= 0 &&
          pinnedTier < tg.tiers.length &&
          tg.tiers[pinnedTier].kind === 'intervalTier'
          ? pinnedTier
          : -1
        : findTargetTierIndex(tg, ov.tierName, ov.tierIndex, 'intervalTier');
    if (targetTierIdx < 0) {
      orphanedIntervals.push(ov);
      continue;
    }
    const tier = tg.tiers[targetTierIdx];

    // Level 1: exact match
    let exactIdx = -1;
    if (ov.itemIndex >= 0 && ov.itemIndex < tier.intervals.length) {
      const iv = tier.intervals[ov.itemIndex];
      const key = `${targetTierIdx}:${ov.itemIndex}`;
      if (
        !occupiedIntervals.has(key) &&
        Math.abs(iv.xmin - ov.xmin) <= TIME_MATCH_EPS &&
        Math.abs(iv.xmax - ov.xmax) <= TIME_MATCH_EPS
      ) {
        exactIdx = ov.itemIndex;
      }
    }
    if (exactIdx < 0) {
      for (let ii = 0; ii < tier.intervals.length; ii += 1) {
        const key = `${targetTierIdx}:${ii}`;
        if (occupiedIntervals.has(key)) continue;
        const iv = tier.intervals[ii];
        if (
          Math.abs(iv.xmin - ov.xmin) <= TIME_MATCH_EPS &&
          Math.abs(iv.xmax - ov.xmax) <= TIME_MATCH_EPS
        ) {
          exactIdx = ii;
          break;
        }
      }
    }

    if (exactIdx >= 0) {
      const iv = tier.intervals[exactIdx];
      occupiedIntervals.add(`${targetTierIdx}:${exactIdx}`);
      matchedIntervals.push({
        ...ov,
        tierIndex: targetTierIdx,
        tierName: tier.name,
        itemIndex: exactIdx,
        xmin: iv.xmin,
        xmax: iv.xmax,
        textSnapshot: iv.text
      });
      report.details.intervals.exact += 1;
      if (fromOrphaned) report.recoveredFromOrphaned += 1;
    } else if (fromOrphaned && opts?.skipOrphanedFuzzyRecovery) {
      orphanedIntervals.push(ov);
    } else {
      pendingIntervalFuzzy.push({ ov, targetTierIdx, fromOrphaned });
    }
  }

  // Level 2: fuzzy interval matching (greedy best score >= 0.45 with IoU >= 0.25)
  const intervalCandidates: Array<{
    pendingIdx: number;
    targetTierIdx: number;
    itemIdx: number;
    score: number;
  }> = [];

  for (let p = 0; p < pendingIntervalFuzzy.length; p += 1) {
    const { ov, targetTierIdx } = pendingIntervalFuzzy[p];
    const tier = tg.tiers[targetTierIdx];
    const ovEmpty = ov.textSnapshot.trim().length === 0;
    for (let ii = 0; ii < tier.intervals.length; ii += 1) {
      const key = `${targetTierIdx}:${ii}`;
      if (occupiedIntervals.has(key)) continue;
      if (opts?.protectedIntervals?.has(key)) continue;
      const iv = tier.intervals[ii];
      const iou = intervalIoU(ov.xmin, ov.xmax, iv.xmin, iv.xmax);
      if (iou < MIN_FUZZY_INTERVAL_IOU) continue;
      const ivEmpty = iv.text.trim().length === 0;
      // Avoid awarding full 1.0 text similarity on two empty silence spans when overlap is weak
      const textSim =
        ovEmpty && ivEmpty ? 0.5 : normalizedLevenshteinSimilarity(ov.textSnapshot, iv.text);
      const idxProx = 1 / (1 + Math.abs(ii - ov.itemIndex));
      const score = iou * 0.65 + textSim * 0.25 + idxProx * 0.1;
      if (score >= FUZZY_THRESHOLD) {
        intervalCandidates.push({ pendingIdx: p, targetTierIdx, itemIdx: ii, score });
      }
    }
  }

  intervalCandidates.sort((a, b) => b.score - a.score);
  const matchedPendingIntervals = new Set<number>();

  for (const cand of intervalCandidates) {
    if (matchedPendingIntervals.has(cand.pendingIdx)) continue;
    const key = `${cand.targetTierIdx}:${cand.itemIdx}`;
    if (occupiedIntervals.has(key)) continue;

    const { ov, fromOrphaned } = pendingIntervalFuzzy[cand.pendingIdx];
    const tier = tg.tiers[cand.targetTierIdx];
    const iv = tier.intervals[cand.itemIdx];

    occupiedIntervals.add(key);
    matchedPendingIntervals.add(cand.pendingIdx);
    matchedIntervals.push({
      ...ov,
      tierIndex: cand.targetTierIdx,
      tierName: tier.name,
      itemIndex: cand.itemIdx,
      xmin: iv.xmin,
      xmax: iv.xmax,
      textSnapshot: iv.text
    });
    report.details.intervals.fuzzy += 1;
    if (fromOrphaned) report.recoveredFromOrphaned += 1;
  }

  for (let p = 0; p < pendingIntervalFuzzy.length; p += 1) {
    if (!matchedPendingIntervals.has(p)) {
      orphanedIntervals.push(pendingIntervalFuzzy[p].ov);
    }
  }
  report.details.intervals.orphaned = orphanedIntervals.length;

  // --- 2. Boundaries (with 1-to-1 occupancy deduplication & greedy best-score matching) ---
  const boundaryInputs: Array<{ ov: BoundaryStyleOverride; fromOrphaned: boolean }> = [
    ...next.boundaryOverrides.map((ov) => ({ ov, fromOrphaned: false })),
    ...(next.orphaned?.boundaries ?? []).map((ov) => ({ ov, fromOrphaned: true }))
  ];
  const matchedBoundaries: BoundaryStyleOverride[] = [];
  const orphanedBoundaries: BoundaryStyleOverride[] = [];
  const occupiedBoundaries = new Set<string>();
  const allTimes = collectAllBoundaryTimes(tg);
  const tierTimesCache = new Map<number, number[]>();
  const getTierTimes = (ti: number): number[] => {
    let cached = tierTimesCache.get(ti);
    if (!cached) {
      cached = collectTierBoundaryTimes(tg.tiers[ti]);
      tierTimesCache.set(ti, cached);
    }
    return cached;
  };

  const pendingBoundaryFuzzy: Array<{
    ov: BoundaryStyleOverride;
    targetTierIdx: number | null;
    targetTierName: string;
    candidateTimes: number[];
    scopePrefix: string;
    fromOrphaned: boolean;
  }> = [];

  for (const { ov, fromOrphaned } of boundaryInputs) {
    let targetTierIdx: number | null = null;
    let targetTierName = '';
    let candidateTimes: number[];
    let scopePrefix: string;

    if (ov.tierIndex === null) {
      candidateTimes = allTimes;
      scopePrefix = 'global';
    } else {
      const hasPinned = opts?.pinnedBoundaryTiers?.has(ov.id);
      const pinnedVal = hasPinned ? opts!.pinnedBoundaryTiers!.get(ov.id) : undefined;
      const foundIdx = hasPinned
        ? typeof pinnedVal === 'number' &&
          pinnedVal >= 0 &&
          pinnedVal < tg.tiers.length &&
          tg.tiers[pinnedVal].kind === 'intervalTier'
          ? pinnedVal
          : -1
        : findTargetTierIndex(tg, ov.tierName, ov.tierIndex, 'intervalTier');
      if (foundIdx < 0) {
        orphanedBoundaries.push(ov);
        continue;
      }
      targetTierIdx = foundIdx;
      targetTierName = tg.tiers[foundIdx].name;
      candidateTimes = getTierTimes(foundIdx);
      scopePrefix = String(foundIdx);
    }

    let exactCandIdx = -1;
    let bestExactDiff = Infinity;
    for (let ci = 0; ci < candidateTimes.length; ci += 1) {
      const key = `${scopePrefix}:${ci}`;
      if (occupiedBoundaries.has(key)) continue;
      const diff = Math.abs(candidateTimes[ci] - ov.time);
      if (diff <= TIME_MATCH_EPS && diff < bestExactDiff) {
        bestExactDiff = diff;
        exactCandIdx = ci;
      }
    }

    if (exactCandIdx >= 0) {
      occupiedBoundaries.add(`${scopePrefix}:${exactCandIdx}`);
      matchedBoundaries.push({
        ...ov,
        tierIndex: targetTierIdx,
        tierName: targetTierName,
        time: candidateTimes[exactCandIdx]
      });
      report.details.boundaries.exact += 1;
      if (fromOrphaned) report.recoveredFromOrphaned += 1;
    } else if (fromOrphaned && opts?.skipOrphanedFuzzyRecovery) {
      orphanedBoundaries.push(ov);
    } else {
      pendingBoundaryFuzzy.push({
        ov,
        targetTierIdx,
        targetTierName,
        candidateTimes,
        scopePrefix,
        fromOrphaned
      });
    }
  }

  const boundaryCandidates: Array<{
    pendingIdx: number;
    candIdx: number;
    score: number;
  }> = [];

  for (let p = 0; p < pendingBoundaryFuzzy.length; p += 1) {
    const { ov, candidateTimes, scopePrefix } = pendingBoundaryFuzzy[p];
    for (let ci = 0; ci < candidateTimes.length; ci += 1) {
      const key = `${scopePrefix}:${ci}`;
      if (occupiedBoundaries.has(key)) continue;
      if (opts?.protectedBoundaries?.has(key)) continue;
      const diff = Math.abs(candidateTimes[ci] - ov.time);
      if (diff > boundaryWindow) continue;
      const score = 1 - diff / boundaryWindow;
      if (score >= FUZZY_THRESHOLD) {
        boundaryCandidates.push({ pendingIdx: p, candIdx: ci, score });
      }
    }
  }

  boundaryCandidates.sort((a, b) => b.score - a.score);
  const matchedPendingBoundaries = new Set<number>();

  for (const cand of boundaryCandidates) {
    if (matchedPendingBoundaries.has(cand.pendingIdx)) continue;
    const entry = pendingBoundaryFuzzy[cand.pendingIdx];
    const key = `${entry.scopePrefix}:${cand.candIdx}`;
    if (occupiedBoundaries.has(key)) continue;

    occupiedBoundaries.add(key);
    matchedPendingBoundaries.add(cand.pendingIdx);
    matchedBoundaries.push({
      ...entry.ov,
      tierIndex: entry.targetTierIdx,
      tierName: entry.targetTierName,
      time: entry.candidateTimes[cand.candIdx]
    });
    report.details.boundaries.fuzzy += 1;
    if (entry.fromOrphaned) report.recoveredFromOrphaned += 1;
  }

  for (let p = 0; p < pendingBoundaryFuzzy.length; p += 1) {
    if (!matchedPendingBoundaries.has(p)) {
      orphanedBoundaries.push(pendingBoundaryFuzzy[p].ov);
    }
  }
  report.details.boundaries.orphaned = orphanedBoundaries.length;

  // --- 3. Points ---
  const pointInputs: Array<{ ov: PointStyleOverride; fromOrphaned: boolean }> = [
    ...next.pointOverrides.map((ov) => ({ ov, fromOrphaned: false })),
    ...(next.orphaned?.points ?? []).map((ov) => ({ ov, fromOrphaned: true }))
  ];
  const matchedPoints: PointStyleOverride[] = [];
  const orphanedPoints: PointStyleOverride[] = [];
  const occupiedPoints = new Set<string>();
  const pendingPointFuzzy: Array<{
    ov: PointStyleOverride;
    targetTierIdx: number;
    fromOrphaned: boolean;
  }> = [];

  for (const { ov, fromOrphaned } of pointInputs) {
    const pinnedTier = opts?.pinnedPointTiers?.get(ov.id);
    const targetTierIdx =
      pinnedTier !== undefined
        ? pinnedTier >= 0 &&
          pinnedTier < tg.tiers.length &&
          tg.tiers[pinnedTier].kind === 'textTier'
          ? pinnedTier
          : -1
        : findTargetTierIndex(tg, ov.tierName, ov.tierIndex, 'textTier');
    if (targetTierIdx < 0) {
      orphanedPoints.push(ov);
      continue;
    }
    const tier = tg.tiers[targetTierIdx];

    // Level 1: exact match
    let exactIdx = -1;
    for (let pi = 0; pi < tier.points.length; pi += 1) {
      if (occupiedPoints.has(`${targetTierIdx}:${pi}`)) continue;
      if (Math.abs(tier.points[pi].number - ov.time) <= TIME_MATCH_EPS) {
        exactIdx = pi;
        if (tier.points[pi].mark === ov.markSnapshot) break;
      }
    }

    if (exactIdx >= 0) {
      const pt = tier.points[exactIdx];
      occupiedPoints.add(`${targetTierIdx}:${exactIdx}`);
      matchedPoints.push({
        ...ov,
        tierIndex: targetTierIdx,
        tierName: tier.name,
        itemIndex: exactIdx,
        time: pt.number,
        markSnapshot: pt.mark
      });
      report.details.points.exact += 1;
      if (fromOrphaned) report.recoveredFromOrphaned += 1;
    } else if (fromOrphaned && opts?.skipOrphanedFuzzyRecovery) {
      orphanedPoints.push(ov);
    } else {
      pendingPointFuzzy.push({ ov, targetTierIdx, fromOrphaned });
    }
  }

  // Level 2: fuzzy point matching
  const pointCandidates: Array<{
    pendingIdx: number;
    targetTierIdx: number;
    itemIdx: number;
    score: number;
  }> = [];

  for (let p = 0; p < pendingPointFuzzy.length; p += 1) {
    const { ov, targetTierIdx } = pendingPointFuzzy[p];
    const tier = tg.tiers[targetTierIdx];
    const ovEmpty = ov.markSnapshot.trim().length === 0;
    for (let pi = 0; pi < tier.points.length; pi += 1) {
      const key = `${targetTierIdx}:${pi}`;
      if (occupiedPoints.has(key)) continue;
      if (opts?.protectedPoints?.has(key)) continue;
      const pt = tier.points[pi];
      const diff = Math.abs(pt.number - ov.time);
      if (diff > boundaryWindow) continue;
      const timeProx = Math.max(0, 1 - diff / boundaryWindow);
      const ptEmpty = pt.mark.trim().length === 0;
      const textSim =
        ovEmpty && ptEmpty ? 0.5 : normalizedLevenshteinSimilarity(ov.markSnapshot, pt.mark);
      const idxProx = 1 / (1 + Math.abs(pi - ov.itemIndex));
      const score = timeProx * 0.65 + textSim * 0.25 + idxProx * 0.1;
      if (score >= FUZZY_THRESHOLD) {
        pointCandidates.push({ pendingIdx: p, targetTierIdx, itemIdx: pi, score });
      }
    }
  }

  pointCandidates.sort((a, b) => b.score - a.score);
  const matchedPendingPoints = new Set<number>();

  for (const cand of pointCandidates) {
    if (matchedPendingPoints.has(cand.pendingIdx)) continue;
    const key = `${cand.targetTierIdx}:${cand.itemIdx}`;
    if (occupiedPoints.has(key)) continue;

    const { ov, fromOrphaned } = pendingPointFuzzy[cand.pendingIdx];
    const tier = tg.tiers[cand.targetTierIdx];
    const pt = tier.points[cand.itemIdx];

    occupiedPoints.add(key);
    matchedPendingPoints.add(cand.pendingIdx);
    matchedPoints.push({
      ...ov,
      tierIndex: cand.targetTierIdx,
      tierName: tier.name,
      itemIndex: cand.itemIdx,
      time: pt.number,
      markSnapshot: pt.mark
    });
    report.details.points.fuzzy += 1;
    if (fromOrphaned) report.recoveredFromOrphaned += 1;
  }

  for (let p = 0; p < pendingPointFuzzy.length; p += 1) {
    if (!matchedPendingPoints.has(p)) {
      orphanedPoints.push(pendingPointFuzzy[p].ov);
    }
  }
  report.details.points.orphaned = orphanedPoints.length;

  // Assemble result
  next.intervalOverrides = matchedIntervals;
  next.boundaryOverrides = matchedBoundaries;
  next.pointOverrides = matchedPoints;

  if (
    orphanedIntervals.length > 0 ||
    orphanedBoundaries.length > 0 ||
    orphanedPoints.length > 0
  ) {
    next.orphaned = {
      intervals: orphanedIntervals,
      boundaries: orphanedBoundaries,
      points: orphanedPoints
    };
  } else {
    delete next.orphaned;
  }

  report.exactMatches =
    report.details.intervals.exact +
    report.details.boundaries.exact +
    report.details.points.exact;
  report.fuzzyMatches =
    report.details.intervals.fuzzy +
    report.details.boundaries.fuzzy +
    report.details.points.fuzzy;
  report.orphanedCount =
    report.details.intervals.orphaned +
    report.details.boundaries.orphaned +
    report.details.points.orphaned;

  return { doc: next, report };
}
