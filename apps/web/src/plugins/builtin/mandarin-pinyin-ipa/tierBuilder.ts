import type { Interval, TextGrid, Tier } from '../../../bridge/types.ts';
import { computeEqualSplitCuts, roundSplitTimeClean } from '../../../utils/intervalSplit.ts';
import {
  convertMandarinText,
  isWholeSilenceTag,
  type PolyphoneOverrideMap
} from 'mandarin-ipa';
import type {
  AlignMode,
  ConversionPreviewRow,
  ConvertedSyllableUnit,
  MandarinPluginConfig,
  PolyphoneCandidate
} from './types.ts';

const BOUNDARY_EPS = 1e-6;
const MIN_INTERVAL_DUR = 1e-9;

export interface AcousticCutsByRole {
  pinyin?: ReadonlyMap<number, readonly number[]>;
  ipa?: ReadonlyMap<number, readonly number[]>;
}

export interface BuildPreviewOptions {
  selectedIntervalIndices?: readonly number[];
  playRange?: { start: number; end: number } | null;
  polyphoneOverrides?: PolyphoneOverrideMap;
  /** Precomputed interior acoustic cuts keyed by ConversionPreviewRow.intervalIndex */
  acousticCutsByInterval?: ReadonlyMap<number, readonly number[]>;
  /** Per-role precomputed interior acoustic cuts (prevents desync when pinyin & ipa active units differ) */
  acousticCutsByRole?: AcousticCutsByRole;
}

export interface PlannedTierAction {
  role: 'pinyin' | 'ipa';
  mode: 'create' | 'update';
  targetTierName: string;
  existingTierIndex?: number;
  insertAfterTierIndex: number;
  intervals: Interval[];
}

export interface MandarinConversionPlan {
  rows: ConversionPreviewRow[];
  polyphones: PolyphoneCandidate[];
  tierActions: PlannedTierAction[];
  summary: {
    totalRows: number;
    convertedRows: number;
    polyphoneCount: number;
    createdTierNames: string[];
    updatedTierNames: string[];
  };
}

export interface TierMutationContext {
  editTier: (tierIndex: number) => Tier | undefined;
}

// ---------------------------------------------------------------------------
// Tier Name Deduplication & Split Cut Computation
// ---------------------------------------------------------------------------

export function deduplicateTierName(
  baseName: string,
  existingNames: ReadonlySet<string>
): string {
  const clean = baseName.trim() || 'tier';
  if (!existingNames.has(clean)) return clean;
  let suffix = 2;
  while (existingNames.has(`${clean}_${suffix}`)) {
    suffix++;
  }
  return `${clean}_${suffix}`;
}

export function computeWeightedSplitCuts(
  xmin: number,
  xmax: number,
  weights: readonly number[]
): number[] | null {
  const count = weights.length;
  if (
    !Number.isFinite(xmin) ||
    !Number.isFinite(xmax) ||
    xmax <= xmin ||
    count < 2
  ) {
    return null;
  }

  const totalWeight = weights.reduce(
    (sum, w) => sum + (Number.isFinite(w) && w > 0 ? w : 1),
    0
  );
  if (totalWeight <= 0) {
    return computeEqualSplitCuts(xmin, xmax, count);
  }

  // Check if all weights are effectively uniform -> delegate to computeEqualSplitCuts
  const firstW = Number.isFinite(weights[0]) && weights[0] > 0 ? weights[0] : 1;
  const isUniform = weights.every(
    (w) => Math.abs((Number.isFinite(w) && w > 0 ? w : 1) - firstW) < 1e-6
  );
  if (isUniform) {
    return computeEqualSplitCuts(xmin, xmax, count);
  }

  const span = xmax - xmin;
  const minStep = span / count;
  if (minStep <= 1e-7) return null;
  const useRound = minStep >= 1e-4;

  const cuts: number[] = [xmin];
  let accum = 0;
  for (let k = 0; k < count - 1; k++) {
    const w = Number.isFinite(weights[k]) && weights[k] > 0 ? weights[k] : 1;
    accum += w;
    const rawT = xmin + (span * accum) / totalWeight;
    const t = useRound ? roundSplitTimeClean(rawT) : rawT;
    if (t <= cuts[cuts.length - 1] + MIN_INTERVAL_DUR || t >= xmax - MIN_INTERVAL_DUR) {
      return computeEqualSplitCuts(xmin, xmax, count);
    }
    cuts.push(t);
  }
  cuts.push(xmax);
  return cuts;
}

function validateAcousticCuts(
  xmin: number,
  xmax: number,
  expectedInteriorCount: number,
  cuts?: readonly number[]
): number[] | null {
  if (!cuts || cuts.length !== expectedInteriorCount) return null;
  const full: number[] = [xmin];
  for (const c of cuts) {
    if (!Number.isFinite(c)) return null;
    if (c <= full[full.length - 1] + MIN_INTERVAL_DUR || c >= xmax - MIN_INTERVAL_DUR) {
      return null;
    }
    full.push(c);
  }
  full.push(xmax);
  return full;
}

function buildSegmentsForRow(
  row: ConversionPreviewRow,
  role: 'pinyin' | 'ipa',
  alignMode: AlignMode,
  acousticCuts?: readonly number[]
): Interval[] {
  const joinedText = role === 'pinyin' ? row.pinyinText : row.ipaText;
  if (alignMode === 'mirror-1to1') {
    return [{ xmin: row.xmin, xmax: row.xmax, text: joinedText }];
  }

  const rawSyllables = row.syllables ?? [];
  const activeSyllables = rawSyllables.filter((u) => {
    const t = role === 'pinyin' ? u.pinyin : u.ipa;
    return t.length > 0;
  });

  if (activeSyllables.length < 2) {
    return [{ xmin: row.xmin, xmax: row.xmax, text: joinedText }];
  }

  const texts = activeSyllables.map((u) => (role === 'pinyin' ? u.pinyin : u.ipa));
  const weights = activeSyllables.map((u) => u.durationWeight);

  let cuts: number[] | null = null;
  if (alignMode === 'split-acoustic') {
    cuts = validateAcousticCuts(row.xmin, row.xmax, texts.length - 1, acousticCuts);
  }
  if (!cuts) {
    cuts = computeWeightedSplitCuts(row.xmin, row.xmax, weights);
  }
  if (!cuts) {
    return [{ xmin: row.xmin, xmax: row.xmax, text: joinedText }];
  }

  return texts.map((text, idx) => ({
    xmin: cuts![idx],
    xmax: cuts![idx + 1],
    text
  }));
}

// ---------------------------------------------------------------------------
// Strict Contiguous Praat Tiling Normalization & Span Merging
// ---------------------------------------------------------------------------

export interface PlannedSpan {
  xmin: number;
  xmax: number;
  segments: Interval[];
}

export function normalizeContiguousIntervals(
  rawIntervals: readonly Interval[],
  tierXmin: number,
  tierXmax: number
): Interval[] {
  if (!Number.isFinite(tierXmin) || !Number.isFinite(tierXmax) || tierXmax <= tierXmin) {
    return [];
  }
  if (rawIntervals.length === 0) {
    return [{ xmin: tierXmin, xmax: tierXmax, text: '' }];
  }

  const sorted = rawIntervals
    .map((iv) => ({
      xmin: Math.max(tierXmin, Math.min(tierXmax, iv.xmin)),
      xmax: Math.max(tierXmin, Math.min(tierXmax, iv.xmax)),
      text: iv.text ?? ''
    }))
    .filter((iv) => iv.xmax - iv.xmin > MIN_INTERVAL_DUR)
    .sort((a, b) => a.xmin - b.xmin || a.xmax - b.xmax);

  if (sorted.length === 0) {
    return [{ xmin: tierXmin, xmax: tierXmax, text: '' }];
  }

  const out: Interval[] = [];
  let cursor = tierXmin;

  for (const iv of sorted) {
    let segStart = iv.xmin;
    const segEnd = iv.xmax;

    // Snap micro-gap / micro-overlap to cursor
    if (Math.abs(segStart - cursor) <= BOUNDARY_EPS) {
      segStart = cursor;
    } else if (segStart > cursor + BOUNDARY_EPS) {
      // Fill gap with empty interval
      out.push({ xmin: cursor, xmax: segStart, text: '' });
      cursor = segStart;
    } else if (segStart < cursor) {
      // Clamp overlap forward
      segStart = cursor;
    }

    if (segEnd - segStart <= MIN_INTERVAL_DUR) {
      continue;
    }

    out.push({ xmin: segStart, xmax: segEnd, text: iv.text });
    cursor = segEnd;
  }

  if (out.length === 0) {
    return [{ xmin: tierXmin, xmax: tierXmax, text: '' }];
  }

  // Ensure exact terminal closure at tierXmax
  if (tierXmax - cursor > BOUNDARY_EPS) {
    out.push({ xmin: cursor, xmax: tierXmax, text: '' });
  } else {
    out[out.length - 1].xmax = tierXmax;
  }

  // Exact boundary equality pass (gap === 0)
  out[0].xmin = tierXmin;
  for (let i = 1; i < out.length; i++) {
    out[i].xmin = out[i - 1].xmax;
  }
  out[out.length - 1].xmax = tierXmax;

  return out.filter((iv) => iv.xmax - iv.xmin > MIN_INTERVAL_DUR);
}

function resolveSpansForOverwrite(sortedSpans: readonly PlannedSpan[]): readonly PlannedSpan[] {
  let hasOverlap = false;
  for (let i = 1; i < sortedSpans.length; i++) {
    if (sortedSpans[i].xmin < sortedSpans[i - 1].xmax - BOUNDARY_EPS) {
      hasOverlap = true;
      break;
    }
  }
  if (!hasOverlap) {
    return sortedSpans;
  }

  // Merge only overlapping span clusters in order so later spans take precedence
  const resolved: PlannedSpan[] = [];
  let i = 0;
  while (i < sortedSpans.length) {
    const first = sortedSpans[i];
    const clusterXmin = first.xmin;
    let clusterXmax = first.xmax;
    let j = i + 1;
    while (j < sortedSpans.length && sortedSpans[j].xmin < clusterXmax - BOUNDARY_EPS) {
      if (sortedSpans[j].xmax > clusterXmax) {
        clusterXmax = sortedSpans[j].xmax;
      }
      j++;
    }

    if (j === i + 1) {
      resolved.push(first);
    } else {
      let clusterIntervals = normalizeContiguousIntervals(
        first.segments.length > 0
          ? first.segments
          : [{ xmin: first.xmin, xmax: first.xmax, text: '' }],
        first.xmin,
        first.xmax
      );
      let currentEnd = first.xmax;

      for (let k = i + 1; k < j; k++) {
        const span = sortedSpans[k];
        const nextEnd = Math.max(currentEnd, span.xmax);
        const next: Interval[] = [];
        let inserted = false;
        for (const iv of clusterIntervals) {
          if (iv.xmax <= span.xmin + BOUNDARY_EPS) {
            next.push({ ...iv });
            continue;
          }
          if (iv.xmin >= span.xmax - BOUNDARY_EPS) {
            if (!inserted) {
              for (const seg of span.segments) next.push({ ...seg });
              inserted = true;
            }
            next.push({ ...iv });
            continue;
          }
          if (iv.xmin < span.xmin - BOUNDARY_EPS) {
            next.push({ xmin: iv.xmin, xmax: span.xmin, text: iv.text });
          }
          if (!inserted) {
            for (const seg of span.segments) next.push({ ...seg });
            inserted = true;
          }
          if (iv.xmax > span.xmax + BOUNDARY_EPS) {
            next.push({ xmin: span.xmax, xmax: iv.xmax, text: iv.text });
          }
        }
        if (!inserted) {
          for (const seg of span.segments) next.push({ ...seg });
        }
        clusterIntervals = normalizeContiguousIntervals(next, clusterXmin, nextEnd);
        currentEnd = nextEnd;
      }

      resolved.push({
        xmin: clusterXmin,
        xmax: clusterXmax,
        segments: clusterIntervals
      });
    }
    i = j;
  }

  return resolved;
}

export function mergeSpansIntoExistingTier(
  existingIntervals: readonly Interval[],
  tierXmin: number,
  tierXmax: number,
  spans: readonly PlannedSpan[],
  fillEmptyOnly: boolean
): Interval[] {
  const current = normalizeContiguousIntervals(existingIntervals, tierXmin, tierXmax);
  if (current.length === 0 || spans.length === 0) return current;

  const sortedSpans = spans
    .filter((span) => span.xmax - span.xmin > MIN_INTERVAL_DUR)
    .sort((a, b) => a.xmin - b.xmin);
  if (sortedSpans.length === 0) return current;

  const next: Interval[] = [];

  if (!fillEmptyOnly) {
    const resolvedSpans = resolveSpansForOverwrite(sortedSpans);
    let spanIdx = 0;
    let spanEmitted = false;

    for (const iv of current) {
      let remStart = iv.xmin;
      const remEnd = iv.xmax;
      let overlapped = false;

      // Flush any spans completely before this interval
      while (spanIdx < resolvedSpans.length && resolvedSpans[spanIdx].xmax <= remStart + BOUNDARY_EPS) {
        if (!spanEmitted) {
          for (const seg of resolvedSpans[spanIdx].segments) {
            next.push({ ...seg });
          }
        }
        spanIdx++;
        spanEmitted = false;
      }

      // Sweep all spans overlapping [remStart, remEnd]
      while (spanIdx < resolvedSpans.length) {
        const span = resolvedSpans[spanIdx];
        if (remEnd <= span.xmin + BOUNDARY_EPS) {
          break;
        }

        overlapped = true;

        // Left remainder before span.xmin
        if (remStart < span.xmin - BOUNDARY_EPS) {
          next.push({ xmin: remStart, xmax: span.xmin, text: iv.text });
        }

        if (!spanEmitted) {
          for (const seg of span.segments) {
            next.push({ ...seg });
          }
          spanEmitted = true;
        }

        if (span.xmax > remEnd + BOUNDARY_EPS) {
          // Span continues into subsequent intervals
          remStart = remEnd;
          break;
        }

        remStart = span.xmax;
        spanIdx++;
        spanEmitted = false;
      }

      if (!overlapped) {
        next.push({ ...iv });
      } else if (remEnd > remStart + BOUNDARY_EPS) {
        next.push({ xmin: remStart, xmax: remEnd, text: iv.text });
      }
    }

    // Flush any remaining spans completely after current
    while (spanIdx < resolvedSpans.length) {
      if (!spanEmitted) {
        for (const seg of resolvedSpans[spanIdx].segments) {
          next.push({ ...seg });
        }
      }
      spanIdx++;
      spanEmitted = false;
    }

    return normalizeContiguousIntervals(next, tierXmin, tierXmax);
  }

  // Fill empty only: preserve every non-empty existing sub-interval verbatim
  let spanIdx = 0;

  for (const iv of current) {
    if (iv.text.trim().length > 0) {
      // Existing interval already has annotation -> never overwrite
      next.push({ ...iv });
      while (spanIdx < sortedSpans.length && sortedSpans[spanIdx].xmax <= iv.xmax + BOUNDARY_EPS) {
        spanIdx++;
      }
      continue;
    }

    // Skip spans ending at or before iv.xmin
    while (spanIdx < sortedSpans.length && sortedSpans[spanIdx].xmax <= iv.xmin + BOUNDARY_EPS) {
      spanIdx++;
    }

    // Identify all spans overlapping this empty interval
    let endIdx = spanIdx;
    let hasOverlapInIv = false;
    let maxEndInIv = -Infinity;
    while (endIdx < sortedSpans.length && sortedSpans[endIdx].xmin < iv.xmax - BOUNDARY_EPS) {
      const sp = sortedSpans[endIdx];
      if (sp.xmax > iv.xmin + BOUNDARY_EPS) {
        if (maxEndInIv > -Infinity && sp.xmin < maxEndInIv - BOUNDARY_EPS) {
          hasOverlapInIv = true;
        }
        if (sp.xmax > maxEndInIv) {
          maxEndInIv = sp.xmax;
        }
      }
      endIdx++;
    }

    if (endIdx === spanIdx) {
      next.push({ ...iv });
      continue;
    }

    if (!hasOverlapInIv) {
      // Fast path: non-overlapping spans inside iv -> monotonic local cursor sweep
      let cursor = iv.xmin;
      let anyApplied = false;

      for (let k = spanIdx; k < endIdx; k++) {
        const span = sortedSpans[k];
        if (span.xmax <= cursor + BOUNDARY_EPS) continue;

        const overlapStart = Math.max(cursor, span.xmin);
        const overlapEnd = Math.min(iv.xmax, span.xmax);
        if (overlapEnd - overlapStart <= MIN_INTERVAL_DUR) continue;

        anyApplied = true;
        if (cursor < overlapStart - BOUNDARY_EPS) {
          next.push({ xmin: cursor, xmax: overlapStart, text: '' });
        }

        const clipped: Interval[] = [];
        for (const seg of span.segments) {
          const s0 = Math.max(overlapStart, seg.xmin);
          const s1 = Math.min(overlapEnd, seg.xmax);
          if (s1 - s0 > MIN_INTERVAL_DUR) {
            clipped.push({ xmin: s0, xmax: s1, text: seg.text });
          }
        }
        if (clipped.length > 0) {
          next.push(...clipped);
        } else {
          next.push({ xmin: overlapStart, xmax: overlapEnd, text: '' });
        }

        cursor = overlapEnd;
      }

      if (!anyApplied) {
        next.push({ ...iv });
      } else if (iv.xmax > cursor + BOUNDARY_EPS) {
        next.push({ xmin: cursor, xmax: iv.xmax, text: '' });
      }
    } else {
      // Slow path: overlapping planned spans inside iv -> apply sequentially so earlier
      // filled regions stay protected while remaining empty sub-regions remain fillable
      let subIntervals: Interval[] = [{ xmin: iv.xmin, xmax: iv.xmax, text: '' }];
      for (let k = spanIdx; k < endIdx; k++) {
        const span = sortedSpans[k];
        if (span.xmax <= iv.xmin + BOUNDARY_EPS) continue;
        const subNext: Interval[] = [];
        for (const sub of subIntervals) {
          if (sub.xmax <= span.xmin + BOUNDARY_EPS || sub.xmin >= span.xmax - BOUNDARY_EPS) {
            subNext.push(sub);
            continue;
          }
          if (sub.text.trim().length > 0) {
            subNext.push(sub);
            continue;
          }
          const overlapStart = Math.max(sub.xmin, span.xmin);
          const overlapEnd = Math.min(sub.xmax, span.xmax);
          if (sub.xmin < overlapStart - BOUNDARY_EPS) {
            subNext.push({ xmin: sub.xmin, xmax: overlapStart, text: '' });
          }
          const clipped: Interval[] = [];
          for (const seg of span.segments) {
            const s0 = Math.max(overlapStart, seg.xmin);
            const s1 = Math.min(overlapEnd, seg.xmax);
            if (s1 - s0 > MIN_INTERVAL_DUR) {
              clipped.push({ xmin: s0, xmax: s1, text: seg.text });
            }
          }
          if (clipped.length > 0) {
            subNext.push(...clipped);
          } else {
            subNext.push({ xmin: overlapStart, xmax: overlapEnd, text: '' });
          }
          if (sub.xmax > overlapEnd + BOUNDARY_EPS) {
            subNext.push({ xmin: overlapEnd, xmax: sub.xmax, text: '' });
          }
        }
        subIntervals = normalizeContiguousIntervals(subNext, iv.xmin, iv.xmax);
      }
      next.push(...subIntervals);
    }

    // Advance spanIdx past spans that cannot overlap any subsequent interval in current
    while (spanIdx < endIdx && sortedSpans[spanIdx].xmax <= iv.xmax + BOUNDARY_EPS) {
      spanIdx++;
    }
  }

  return normalizeContiguousIntervals(next, tierXmin, tierXmax);
}

// ---------------------------------------------------------------------------
// Preview Plan Builder (Pure — Never Mutates Source TextGrid)
// ---------------------------------------------------------------------------

function getSourceIntervalTier(tg: TextGrid, tierIndex: number): Tier | null {
  const tier = tg.tiers[tierIndex];
  if (!tier || tier.kind !== 'intervalTier') return null;
  return tier;
}

function selectTargetIntervalIndices(
  tier: Tier,
  config: MandarinPluginConfig,
  options?: BuildPreviewOptions
): number[] {
  const count = tier.intervals.length;
  if (config.tierScope === 'selected') {
    const selected = options?.selectedIntervalIndices ?? [];
    return selected.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < count);
  }
  if (config.tierScope === 'playRange' && options?.playRange) {
    const { start, end } = options.playRange;
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const iv = tier.intervals[i];
      if (iv.xmax > start + BOUNDARY_EPS && iv.xmin < end - BOUNDARY_EPS) {
        out.push(i);
      }
    }
    return out;
  }
  return Array.from({ length: count }, (_, i) => i);
}

async function buildManualRows(
  tg: TextGrid,
  config: MandarinPluginConfig,
  options?: BuildPreviewOptions
): Promise<ConversionPreviewRow[]> {
  const rawManual = config.manualText ?? '';
  const lines = rawManual
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return [];

  const refTier = getSourceIntervalTier(tg, config.sourceTierIndex);

  if (config.manualTargetMode === 'selected-interval') {
    const selIdx = options?.selectedIntervalIndices?.[0] ?? 0;
    const targetIv =
      refTier && selIdx >= 0 && selIdx < refTier.intervals.length
        ? refTier.intervals[selIdx]
        : { xmin: tg.xmin, xmax: tg.xmax, text: '' };
    const joined = lines.join(' ');
    const conv = await convertMandarinText(joined, config, {
      intervalIndex: selIdx,
      timeSec: (targetIv.xmin + targetIv.xmax) / 2,
      polyphoneOverrides: options?.polyphoneOverrides
    });
    return [
      {
        intervalIndex: selIdx,
        xmin: targetIv.xmin,
        xmax: targetIv.xmax,
        sourceText: joined,
        pinyinText: conv.pinyinText,
        ipaText: conv.ipaText,
        polyphones: conv.polyphones,
        syllables: conv.syllables
      }
    ];
  }

  if (config.manualTargetMode === 'non-empty-intervals' && refTier) {
    const nonEmpty: Array<{ index: number; iv: Interval }> = [];
    for (let i = 0; i < refTier.intervals.length; i++) {
      const iv = refTier.intervals[i];
      if (iv.text.trim().length === 0) continue;
      if (config.tierScope === 'playRange' && options?.playRange) {
        if (
          iv.xmax <= options.playRange.start + BOUNDARY_EPS ||
          iv.xmin >= options.playRange.end - BOUNDARY_EPS
        ) {
          continue;
        }
      }
      nonEmpty.push({ index: i, iv });
    }
    if (nonEmpty.length === 0) return [];

    // Single line across multiple non-empty intervals -> map syllables 1-by-1 when possible
    if (lines.length === 1 && nonEmpty.length >= 2) {
      const conv = await convertMandarinText(lines[0], config, {
        intervalIndex: nonEmpty[0].index,
        timeSec: (nonEmpty[0].iv.xmin + nonEmpty[0].iv.xmax) / 2,
        polyphoneOverrides: options?.polyphoneOverrides
      });
      const syls = conv.syllables;
      if (syls.length >= nonEmpty.length) {
        const rows: ConversionPreviewRow[] = [];
        const baseChunk = Math.floor(syls.length / nonEmpty.length);
        const remainder = syls.length % nonEmpty.length;
        let offset = 0;
        for (let k = 0; k < nonEmpty.length; k++) {
          const take = baseChunk + (k < remainder ? 1 : 0);
          const slice: ConvertedSyllableUnit[] = syls.slice(offset, offset + take);
          offset += take;
          const { index, iv } = nonEmpty[k];
          rows.push({
            intervalIndex: index,
            xmin: iv.xmin,
            xmax: iv.xmax,
            sourceText: slice.map((u) => u.sourceText).join(''),
            pinyinText: slice.map((u) => u.pinyin).filter(Boolean).join(' '),
            ipaText: slice.map((u) => u.ipa).filter(Boolean).join(' '),
            polyphones: k === 0 ? conv.polyphones : [],
            syllables: slice
          });
        }
        return rows;
      }
    }

    const pairCount = Math.min(lines.length, nonEmpty.length);
    const rows: ConversionPreviewRow[] = [];
    for (let k = 0; k < pairCount; k++) {
      const { index, iv } = nonEmpty[k];
      const line = lines[k];
      const conv = await convertMandarinText(line, config, {
        intervalIndex: index,
        timeSec: (iv.xmin + iv.xmax) / 2,
        polyphoneOverrides: options?.polyphoneOverrides
      });
      rows.push({
        intervalIndex: index,
        xmin: iv.xmin,
        xmax: iv.xmax,
        sourceText: line,
        pinyinText: conv.pinyinText,
        ipaText: conv.ipaText,
        polyphones: conv.polyphones,
        syllables: conv.syllables
      });
    }
    return rows;
  }

  // 'full-span' (or fallback when no reference tier exists)
  if (lines.length >= 2 && config.alignMode === 'mirror-1to1') {
    const cuts = computeEqualSplitCuts(tg.xmin, tg.xmax, lines.length);
    const rows: ConversionPreviewRow[] = [];
    for (let k = 0; k < lines.length; k++) {
      const xmin = cuts ? cuts[k] : tg.xmin;
      const xmax = cuts ? cuts[k + 1] : tg.xmax;
      const conv = await convertMandarinText(lines[k], config, {
        intervalIndex: k,
        timeSec: (xmin + xmax) / 2,
        polyphoneOverrides: options?.polyphoneOverrides
      });
      rows.push({
        intervalIndex: k,
        xmin,
        xmax,
        sourceText: lines[k],
        pinyinText: conv.pinyinText,
        ipaText: conv.ipaText,
        polyphones: conv.polyphones,
        syllables: conv.syllables
      });
    }
    return rows;
  }

  const joined = lines.join(' ');
  const conv = await convertMandarinText(joined, config, {
    intervalIndex: 0,
    timeSec: (tg.xmin + tg.xmax) / 2,
    polyphoneOverrides: options?.polyphoneOverrides
  });
  return [
    {
      intervalIndex: 0,
      xmin: tg.xmin,
      xmax: tg.xmax,
      sourceText: joined,
      pinyinText: conv.pinyinText,
      ipaText: conv.ipaText,
      polyphones: conv.polyphones,
      syllables: conv.syllables
    }
  ];
}

export async function buildMandarinConversionPlan(
  tg: TextGrid,
  config: MandarinPluginConfig,
  options?: BuildPreviewOptions
): Promise<MandarinConversionPlan> {
  let rows: ConversionPreviewRow[] = [];
  const sourceTier = getSourceIntervalTier(tg, config.sourceTierIndex);

  if (config.inputMode === 'tier') {
    if (sourceTier) {
      const targetIndices = selectTargetIntervalIndices(sourceTier, config, options);
      const PHRASE_GAP_MAX_SEC = 0.15;

      // Group adjacent non-silence intervals (gap <= 0.15s) into continuous phrases so
      // single-char / short-word TextGrids preserve polyphone disambiguation, neutral tone & sandhi.
      const groups: Array<{ indices: number[]; isPhrase: boolean }> = [];
      for (const idx of targetIndices) {
        const iv = sourceTier.intervals[idx];
        const isSpeech = !isWholeSilenceTag(iv.text);
        if (!isSpeech) {
          groups.push({ indices: [idx], isPhrase: false });
          continue;
        }
        const prevGroup = groups[groups.length - 1];
        if (prevGroup && prevGroup.isPhrase) {
          const prevIdx = prevGroup.indices[prevGroup.indices.length - 1];
          const prevIv = sourceTier.intervals[prevIdx];
          const gap = iv.xmin - prevIv.xmax;
          if (idx === prevIdx + 1 && gap <= PHRASE_GAP_MAX_SEC + BOUNDARY_EPS) {
            prevGroup.indices.push(idx);
            continue;
          }
        }
        groups.push({ indices: [idx], isPhrase: true });
      }

      const lookupOverride = (
        overrides: PolyphoneOverrideMap | undefined,
        ivIdx: number,
        charIdx: number
      ): string | undefined => {
        if (!overrides || charIdx < 0) return undefined;
        const scopedKey = `${ivIdx}:${charIdx}`;
        const plainKey = String(charIdx);
        if (overrides instanceof Map) {
          return (
            overrides.get(scopedKey) ??
            (ivIdx === 0 ? overrides.get(plainKey) ?? overrides.get(charIdx) : undefined)
          );
        }
        const rec = overrides as Readonly<Record<string, string>>;
        const scopedVal = Object.hasOwn(rec, scopedKey) ? rec[scopedKey] : undefined;
        if (scopedVal !== undefined) return scopedVal;
        return ivIdx === 0 && Object.hasOwn(rec, plainKey) ? rec[plainKey] : undefined;
      };

      for (const group of groups) {
        if (!group.isPhrase || group.indices.length === 1) {
          const idx = group.indices[0];
          const iv = sourceTier.intervals[idx];
          const conv = await convertMandarinText(iv.text, config, {
            intervalIndex: idx,
            timeSec: (iv.xmin + iv.xmax) / 2,
            polyphoneOverrides: options?.polyphoneOverrides
          });
          rows.push({
            intervalIndex: idx,
            xmin: iv.xmin,
            xmax: iv.xmax,
            sourceText: iv.text,
            pinyinText: conv.pinyinText,
            ipaText: conv.ipaText,
            polyphones: conv.polyphones,
            syllables: conv.syllables
          });
          continue;
        }

        // Concatenate phrase intervals and track each interval's exact codepoint range
        const spans: Array<{
          intervalIndex: number;
          iv: Interval;
          charStart: number;
          charEnd: number;
          trimLeadingCount: number;
        }> = [];
        let phraseText = '';
        let cursorCp = 0;

        for (let g = 0; g < group.indices.length; g++) {
          const idx = group.indices[g];
          const iv = sourceTier.intervals[idx];
          const rawChars = Array.from(iv.text);
          let lead = 0;
          while (lead < rawChars.length && /^\s+$/.test(rawChars[lead])) lead++;
          let trail = rawChars.length;
          while (trail > lead && /^\s+$/.test(rawChars[trail - 1])) trail--;
          const piece = rawChars.slice(lead, trail).join('');
          const pieceLen = trail - lead;

          // Only insert a space separator when ASCII word/digit meets ASCII word/digit
          if (
            phraseText.length > 0 &&
            piece.length > 0 &&
            /[A-Za-z0-9]$/.test(phraseText) &&
            /^[A-Za-z0-9]/.test(piece)
          ) {
            phraseText += ' ';
            cursorCp += 1;
          }

          const charStart = cursorCp;
          phraseText += piece;
          cursorCp += pieceLen;
          spans.push({
            intervalIndex: idx,
            iv,
            charStart,
            charEnd: cursorCp,
            trimLeadingCount: lead
          });
        }

        // Remap per-interval polyphoneOverrides into phrase coordinates
        let phraseOverrides: Map<string, string> | undefined;
        if (options?.polyphoneOverrides) {
          phraseOverrides = new Map<string, string>();
          for (const sp of spans) {
            const rawLen = Array.from(sp.iv.text).length;
            for (let localChar = 0; localChar < rawLen; localChar++) {
              const ov = lookupOverride(options.polyphoneOverrides, sp.intervalIndex, localChar);
              if (ov && localChar >= sp.trimLeadingCount) {
                const phraseCharIdx = sp.charStart + (localChar - sp.trimLeadingCount);
                if (phraseCharIdx < sp.charEnd) {
                  phraseOverrides.set(`0:${phraseCharIdx}`, ov);
                }
              }
            }
          }
          if (phraseOverrides.size === 0) phraseOverrides = undefined;
        }

        const conv = await convertMandarinText(phraseText, config, {
          intervalIndex: 0,
          polyphoneOverrides: phraseOverrides
        });

        const unitsBySpan: ConvertedSyllableUnit[][] = spans.map(() => []);
        const polysBySpan: PolyphoneCandidate[][] = spans.map(() => []);

        const findSpanIndexForChar = (cpIdx: number): number => {
          for (let s = 0; s < spans.length; s++) {
            if (cpIdx >= spans[s].charStart && cpIdx < spans[s].charEnd) {
              return s;
            }
          }
          return spans.length - 1;
        };

        for (const unit of conv.syllables) {
          const cpIdx = unit.sourceCharStart ?? 0;
          const sIdx = findSpanIndexForChar(cpIdx);
          unitsBySpan[sIdx].push(unit);
        }

        for (const poly of conv.polyphones) {
          const sIdx = findSpanIndexForChar(poly.charIndex);
          const sp = spans[sIdx];
          polysBySpan[sIdx].push({
            ...poly,
            intervalIndex: sp.intervalIndex,
            charIndex: poly.charIndex - sp.charStart + sp.trimLeadingCount,
            timeSec: (sp.iv.xmin + sp.iv.xmax) / 2
          });
        }

        for (let s = 0; s < spans.length; s++) {
          const sp = spans[s];
          const slice = unitsBySpan[s];
          rows.push({
            intervalIndex: sp.intervalIndex,
            xmin: sp.iv.xmin,
            xmax: sp.iv.xmax,
            sourceText: sp.iv.text,
            pinyinText: slice.map((u) => u.pinyin).filter(Boolean).join(' '),
            ipaText: slice.map((u) => u.ipa).filter(Boolean).join(' '),
            polyphones: polysBySpan[s],
            syllables: slice
          });
        }
      }
    }
  } else {
    rows = await buildManualRows(tg, config, options);
  }

  const allPolyphones: PolyphoneCandidate[] = [];
  for (const r of rows) {
    allPolyphones.push(...r.polyphones);
  }

  const tierActions: PlannedTierAction[] = [];
  const reservedNames = new Set(tg.tiers.map((t) => t.name));
  const roles: Array<{ role: 'pinyin' | 'ipa'; enabled: boolean; desiredName: string }> = [
    { role: 'pinyin', enabled: config.generatePinyin, desiredName: config.pinyinTierName || 'pinyin' },
    { role: 'ipa', enabled: config.generateIpa, desiredName: config.ipaTierName || 'ipa' }
  ];

  const tierXmin = sourceTier ? sourceTier.xmin : tg.xmin;
  const tierXmax = sourceTier ? sourceTier.xmax : tg.xmax;
  const insertAfterTierIndex =
    sourceTier && config.sourceTierIndex >= 0 && config.sourceTierIndex < tg.tiers.length
      ? config.sourceTierIndex
      : tg.tiers.length - 1;

  for (const { role, enabled, desiredName } of roles) {
    if (!enabled) continue;

    // Build planned spans for active rows
    const roleCutsMap =
      role === 'pinyin'
        ? options?.acousticCutsByRole?.pinyin
        : options?.acousticCutsByRole?.ipa;
    const plannedSpans: PlannedSpan[] = rows.map((row) => ({
      xmin: row.xmin,
      xmax: row.xmax,
      segments: buildSegmentsForRow(
        row,
        role,
        config.alignMode,
        roleCutsMap?.get(row.intervalIndex) ??
          options?.acousticCutsByInterval?.get(row.intervalIndex)
      )
    }));

    const existingIdx =
      config.writeMode === 'create-new'
        ? -1
        : tg.tiers.findIndex((t) => t.kind === 'intervalTier' && t.name === desiredName);

    if (existingIdx >= 0) {
      const existingTier = tg.tiers[existingIdx];
      const mergedIntervals = mergeSpansIntoExistingTier(
        existingTier.intervals,
        existingTier.xmin,
        existingTier.xmax,
        plannedSpans,
        config.writeMode === 'fill-empty-only'
      );
      tierActions.push({
        role,
        mode: 'update',
        targetTierName: existingTier.name,
        existingTierIndex: existingIdx,
        insertAfterTierIndex,
        intervals: mergedIntervals
      });
    } else {
      const targetName = deduplicateTierName(desiredName, reservedNames);
      reservedNames.add(targetName);

      // Start from source tier geometry (empty text) when in tier mode so out-of-scope
      // boundaries remain mirrored cleanly, or blank [tierXmin, tierXmax] for manual mode
      const baseIntervals: Interval[] =
        config.inputMode === 'tier' && sourceTier
          ? sourceTier.intervals.map((iv) => ({ xmin: iv.xmin, xmax: iv.xmax, text: '' }))
          : [{ xmin: tierXmin, xmax: tierXmax, text: '' }];

      const builtIntervals = mergeSpansIntoExistingTier(
        baseIntervals,
        tierXmin,
        tierXmax,
        plannedSpans,
        false
      );

      tierActions.push({
        role,
        mode: 'create',
        targetTierName: targetName,
        insertAfterTierIndex,
        intervals: builtIntervals
      });
    }
  }

  const createdTierNames = tierActions
    .filter((a) => a.mode === 'create')
    .map((a) => a.targetTierName);
  const updatedTierNames = tierActions
    .filter((a) => a.mode === 'update')
    .map((a) => a.targetTierName);

  return {
    rows,
    polyphones: allPolyphones,
    tierActions,
    summary: {
      totalRows: rows.length,
      convertedRows: rows.filter((r) => r.sourceText.trim().length > 0).length,
      polyphoneCount: allPolyphones.length,
      createdTierNames,
      updatedTierNames
    }
  };
}

// ---------------------------------------------------------------------------
// Atomic produceTgMutation Applicator & Invariant Validator
// ---------------------------------------------------------------------------

function intervalsEqual(a: readonly Interval[], b: readonly Interval[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      Math.abs(a[i].xmin - b[i].xmin) > 1e-12 ||
      Math.abs(a[i].xmax - b[i].xmax) > 1e-12 ||
      a[i].text !== b[i].text
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Apply a precomputed `MandarinConversionPlan` inside `produceTgMutation(tg, (draft, ctx) => ...)`.
 * Returns `true` if any tier was created or modified, `false` if no-op.
 */
export function applyMandarinConversionPlan(
  draft: TextGrid,
  ctx: TierMutationContext,
  plan: MandarinConversionPlan
): boolean {
  if (plan.tierActions.length === 0) return false;
  let changed = false;

  // Step 1: Apply in-place updates BEFORE insertions so existingTierIndex stays valid
  for (const action of plan.tierActions) {
    if (action.mode !== 'update' || action.existingTierIndex === undefined) continue;
    const existing = draft.tiers[action.existingTierIndex];
    if (!existing || existing.kind !== 'intervalTier') continue;
    if (intervalsEqual(existing.intervals, action.intervals)) continue;

    const dTier = ctx.editTier(action.existingTierIndex);
    if (!dTier || dTier.kind !== 'intervalTier') continue;
    dTier.intervals = action.intervals.map((iv) => ({ ...iv }));
    changed = true;
  }

  // Step 2: Insert newly created tiers in order right after insertAfterTierIndex
  const createActions = plan.tierActions.filter((a) => a.mode === 'create');
  let insertOffset = 0;
  for (const action of createActions) {
    const newTier: Tier = {
      kind: 'intervalTier',
      name: action.targetTierName,
      xmin: action.intervals.length > 0 ? action.intervals[0].xmin : draft.xmin,
      xmax:
        action.intervals.length > 0
          ? action.intervals[action.intervals.length - 1].xmax
          : draft.xmax,
      intervals: action.intervals.map((iv) => ({ ...iv })),
      points: []
    };
    const insertIdx = Math.max(
      0,
      Math.min(draft.tiers.length, action.insertAfterTierIndex + 1 + insertOffset)
    );
    draft.tiers.splice(insertIdx, 0, newTier);
    insertOffset++;
    changed = true;
  }

  return changed;
}

/**
 * Validate Praat TextGrid contiguous tiling invariants for an IntervalTier:
 * - Non-empty intervals covering exact [tier.xmin, tier.xmax]
 * - Gap / overlap <= 1e-9
 * - Strictly positive duration (> 1e-12)
 */
export function validateContiguousTiling(tier: Tier): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (tier.kind !== 'intervalTier') {
    return { ok: true, errors };
  }
  if (tier.intervals.length === 0) {
    errors.push(`Tier "${tier.name}" has zero intervals.`);
    return { ok: false, errors };
  }
  if (Math.abs(tier.intervals[0].xmin - tier.xmin) > 1e-9) {
    errors.push(
      `Tier "${tier.name}" first interval xmin (${tier.intervals[0].xmin}) != tier.xmin (${tier.xmin}).`
    );
  }
  const last = tier.intervals[tier.intervals.length - 1];
  if (Math.abs(last.xmax - tier.xmax) > 1e-9) {
    errors.push(
      `Tier "${tier.name}" last interval xmax (${last.xmax}) != tier.xmax (${tier.xmax}).`
    );
  }
  for (let i = 0; i < tier.intervals.length; i++) {
    const iv = tier.intervals[i];
    if (!(iv.xmax - iv.xmin > 1e-12)) {
      errors.push(`Tier "${tier.name}" interval[${i}] has non-positive duration: [${iv.xmin}, ${iv.xmax}].`);
    }
    if (i > 0) {
      const prev = tier.intervals[i - 1];
      const diff = Math.abs(iv.xmin - prev.xmax);
      if (diff > 1e-9) {
        errors.push(
          `Tier "${tier.name}" gap/overlap of ${diff} between interval[${i - 1}].xmax (${prev.xmax}) and interval[${i}].xmin (${iv.xmin}).`
        );
      }
    }
  }
  return { ok: errors.length === 0, errors };
}
