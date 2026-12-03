export interface SlipInterval {
  xmin: number;
  xmax: number;
  text: string;
}

export interface ContiguousRun {
  /** Inclusive start index of the contiguous non-empty speech interval run. */
  start: number;
  /** Inclusive end index of the contiguous non-empty speech interval run. */
  end: number;
}

export interface AbsorbRightTextResult {
  changed: boolean;
  intervals: SlipInterval[];
  affectedRange: ContiguousRun | null;
  emptiedTailIndex: number;
}

export interface ShiftTextRightResult {
  changed: boolean;
  intervals: SlipInterval[];
  affectedRange: ContiguousRun | null;
  mergedTail: boolean;
}

export interface SplitAndPullTextResult {
  changed: boolean;
  intervals: SlipInterval[];
  newRightIndex: number;
  pulledCount: number;
  emptiedTailIndex: number;
}

export interface DeleteBoundaryAndPushResult {
  changed: boolean;
  intervals: SlipInterval[];
  mergedIndex: number;
  pushedCount: number;
}

const MIN_SPLIT_MARGIN_SEC = 1e-4;
const DEFAULT_BOUNDARY_EPS_SEC = 1e-6;
const CONTIGUITY_EPS_SEC = 1e-6;

/**
 * Standard phonetic / forced-alignment silence & pause markers (case-insensitive)
 * that act as uncrossable, unmergeable firewalls during text-slip operations.
 */
export const SILENCE_MARKER_RE =
  /^(?:sp|sil|pau|<sil>|<pau>|<sp>|\[sil\]|\[pau\]|\[sp\]|\{sil\}|\{pau\}|\{sp\}|<eps>|\[eps\]|#|_|\.{2,})$/i;

/**
 * Matches CJK ideographs, Kana, Hangul, CJK punctuation, and fullwidth forms
 * where adjacent tokens should concatenate directly without an inserted space.
 */
const CJK_OR_FULLWIDTH_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303F\uFF00-\uFFEF]/u;

/**
 * Punctuation indicating a clause/phrase pause in source text.
 * Note: IPA length mark U+02D0 (ː) is intentionally excluded so phonetic
 * transcriptions like "aː" are never mistaken for a colon pause.
 */
const PAUSE_PUNCT_CLASS = '，。、；：！？,.;:!?—…';
const PAUSE_GAP_RE = new RegExp(`[${PAUSE_PUNCT_CLASS}\\r\\n]|\\s{2,}`);
const PAUSE_TRAILING_RE = new RegExp(`[${PAUSE_PUNCT_CLASS}]+\\s*$`);

export function isSilenceMarkerText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && SILENCE_MARKER_RE.test(trimmed);
}

function isNonEmptyInterval(iv: SlipInterval | undefined): boolean {
  return Boolean(iv && iv.text.trim().length > 0);
}

function isSpeechInterval(iv: SlipInterval | undefined): boolean {
  return Boolean(iv && iv.text.trim().length > 0 && !isSilenceMarkerText(iv.text));
}

function areIntervalsContiguous(
  left: SlipInterval | undefined,
  right: SlipInterval | undefined
): boolean {
  if (!left || !right) return false;
  if (!Number.isFinite(left.xmax) || !Number.isFinite(right.xmin)) return false;
  return Math.abs(left.xmax - right.xmin) <= CONTIGUITY_EPS_SEC;
}

function cloneIntervals(intervals: readonly SlipInterval[]): SlipInterval[] {
  return intervals.map((iv) => ({ xmin: iv.xmin, xmax: iv.xmax, text: iv.text }));
}

/**
 * Join two interval texts cleanly:
 * - If one side is empty/whitespace-only, return the other side unchanged.
 * - If an explicit `joinSep` is supplied, always join with it.
 * - Otherwise, concatenate seamlessly when either boundary character is CJK/fullwidth
 *   (e.g. `我` + `爱` -> `我爱`), or when whitespace is already present at the seam;
 *   insert a single space between Latin/ASCII/IPA sequences (e.g. `t` + `a` -> `t a`).
 */
export function smartJoinText(left: string, right: string, joinSep?: string): string {
  const leftHasText = left.trim().length > 0;
  const rightHasText = right.trim().length > 0;
  if (!leftHasText && !rightHasText) return '';
  if (!leftHasText) return right;
  if (!rightHasText) return left;

  if (joinSep !== undefined) {
    return `${left}${joinSep}${right}`;
  }

  const leftChars = Array.from(left);
  const rightChars = Array.from(right);
  const lastChar = leftChars[leftChars.length - 1];
  const firstChar = rightChars[0];

  if (/\s/.test(lastChar) || /\s/.test(firstChar)) {
    return `${left}${right}`;
  }
  if (CJK_OR_FULLWIDTH_RE.test(lastChar) || CJK_OR_FULLWIDTH_RE.test(firstChar)) {
    return `${left}${right}`;
  }
  return `${left} ${right}`;
}

/**
 * Find the maximal time-contiguous run `[start, end]` (inclusive) of non-empty
 * speech intervals (`text.trim().length > 0` and not a silence marker like `sil`/`sp`)
 * containing `anchorIndex`.
 *
 * This acts as the safety brake for all text-slipping operations so shifting
 * never crosses an empty interval, a silence marker (`sil`, `sp`, `pau`, etc.),
 * or a physical time hole (`|ivs[k].xmax - ivs[k+1].xmin| > 1e-6`).
 */
export function findContiguousNonEmptyRun(
  intervals: readonly SlipInterval[],
  anchorIndex: number
): ContiguousRun | null {
  if (!Number.isInteger(anchorIndex) || anchorIndex < 0 || anchorIndex >= intervals.length) {
    return null;
  }
  if (!isSpeechInterval(intervals[anchorIndex])) {
    return null;
  }

  let start = anchorIndex;
  while (
    start > 0 &&
    isSpeechInterval(intervals[start - 1]) &&
    areIntervalsContiguous(intervals[start - 1], intervals[start])
  ) {
    start -= 1;
  }

  let end = anchorIndex;
  while (
    end + 1 < intervals.length &&
    isSpeechInterval(intervals[end + 1]) &&
    areIntervalsContiguous(intervals[end], intervals[end + 1])
  ) {
    end += 1;
  }

  return { start, end };
}

/**
 * Operation 1 ("合并文字并前移"):
 * Merge `intervals[itemIndex + 1].text` into `intervals[itemIndex].text` without
 * modifying any time boundaries, then shift texts in `itemIndex + 2 .. run.end`
 * one slot to the left and clear `run.end` to `""`.
 * Refuses to merge into/from silence markers (`sil`/`sp`) or across physical time holes.
 */
export function absorbRightTextAndShift(
  intervals: readonly SlipInterval[],
  itemIndex: number,
  joinSep?: string
): AbsorbRightTextResult {
  if (
    !Number.isInteger(itemIndex) ||
    itemIndex < 0 ||
    itemIndex + 1 >= intervals.length ||
    isSilenceMarkerText(intervals[itemIndex].text) ||
    !isSpeechInterval(intervals[itemIndex + 1]) ||
    !areIntervalsContiguous(intervals[itemIndex], intervals[itemIndex + 1])
  ) {
    return {
      changed: false,
      intervals: cloneIntervals(intervals),
      affectedRange: null,
      emptiedTailIndex: -1
    };
  }

  const rightRun = findContiguousNonEmptyRun(intervals, itemIndex + 1);
  if (!rightRun) {
    return {
      changed: false,
      intervals: cloneIntervals(intervals),
      affectedRange: null,
      emptiedTailIndex: -1
    };
  }

  const next = cloneIntervals(intervals);
  next[itemIndex].text = smartJoinText(
    intervals[itemIndex].text,
    intervals[itemIndex + 1].text,
    joinSep
  );

  for (let i = itemIndex + 1; i < rightRun.end; i += 1) {
    next[i].text = intervals[i + 1].text;
  }
  next[rightRun.end].text = '';

  return {
    changed: true,
    intervals: next,
    affectedRange: { start: itemIndex, end: rightRun.end },
    emptiedTailIndex: rightRun.end
  };
}

/**
 * Operation 2 ("文字整体后移"):
 * Keep all time boundaries unchanged, clear `intervals[itemIndex].text` to `""`,
 * and shift texts in `itemIndex .. run.end` one slot to the right:
 * - If `run.end + 1` exists, is genuinely empty (`""`), and is time-contiguous,
 *   the tail text moves cleanly into `run.end + 1` without touching subsequent runs.
 * - If `run.end` stops at the tier end, at a silence marker (`sil`/`sp`), or at a
 *   physical time gap, merge the last two speech texts into `run.end` so zero text
 *   is lost and silence markers remain untouched.
 */
export function shiftTextRightFrom(
  intervals: readonly SlipInterval[],
  itemIndex: number,
  joinSep?: string
): ShiftTextRightResult {
  const run = findContiguousNonEmptyRun(intervals, itemIndex);
  if (!run) {
    return {
      changed: false,
      intervals: cloneIntervals(intervals),
      affectedRange: null,
      mergedTail: false
    };
  }

  const canSpillIntoTrailingEmpty =
    run.end + 1 < intervals.length &&
    !isNonEmptyInterval(intervals[run.end + 1]) &&
    areIntervalsContiguous(intervals[run.end], intervals[run.end + 1]);

  // Case A: a time-contiguous empty slot exists right after the speech run -> spill cleanly into it
  if (canSpillIntoTrailingEmpty) {
    const next = cloneIntervals(intervals);
    next[itemIndex].text = '';
    for (let i = itemIndex; i <= run.end; i += 1) {
      next[i + 1].text = intervals[i].text;
    }
    return {
      changed: true,
      intervals: next,
      affectedRange: { start: itemIndex, end: run.end + 1 },
      mergedTail: false
    };
  }

  // Case B: run stops at tier end, silence firewall, or physical time gap
  if (itemIndex >= run.end) {
    // Only a single tail speech cell remains before the barrier; clearing it would discard text.
    return {
      changed: false,
      intervals: cloneIntervals(intervals),
      affectedRange: null,
      mergedTail: false
    };
  }

  const next = cloneIntervals(intervals);
  next[itemIndex].text = '';
  for (let i = itemIndex + 1; i < run.end; i += 1) {
    next[i].text = intervals[i - 1].text;
  }
  next[run.end].text = smartJoinText(
    intervals[run.end - 1].text,
    intervals[run.end].text,
    joinSep
  );

  return {
    changed: true,
    intervals: next,
    affectedRange: { start: itemIndex, end: run.end },
    mergedTail: true
  };
}

/**
 * Operation 3 ("补充切分并前移文字"):
 * Insert a new boundary at `splitTime` inside `intervals[itemIndex]`
 * (requiring `xmin + 1e-4 < splitTime < xmax - 1e-4`).
 * The left half keeps `intervals[itemIndex].text`. If a time-contiguous non-empty
 * speech run immediately follows at `itemIndex + 1 .. run.end`, all of its texts pull
 * left by one slot (filling the newly created right half and emptying the tail).
 */
export function splitIntervalAndPullText(
  intervals: readonly SlipInterval[],
  itemIndex: number,
  splitTime: number
): SplitAndPullTextResult {
  if (
    !Number.isInteger(itemIndex) ||
    itemIndex < 0 ||
    itemIndex >= intervals.length ||
    !Number.isFinite(splitTime)
  ) {
    return {
      changed: false,
      intervals: cloneIntervals(intervals),
      newRightIndex: -1,
      pulledCount: 0,
      emptiedTailIndex: -1
    };
  }

  const target = intervals[itemIndex];
  if (
    !Number.isFinite(target.xmin) ||
    !Number.isFinite(target.xmax) ||
    splitTime <= target.xmin + MIN_SPLIT_MARGIN_SEC ||
    splitTime >= target.xmax - MIN_SPLIT_MARGIN_SEC
  ) {
    return {
      changed: false,
      intervals: cloneIntervals(intervals),
      newRightIndex: -1,
      pulledCount: 0,
      emptiedTailIndex: -1
    };
  }

  const rightNeighborContiguous =
    itemIndex + 1 < intervals.length && areIntervalsContiguous(target, intervals[itemIndex + 1]);
  const rightRun = rightNeighborContiguous
    ? findContiguousNonEmptyRun(intervals, itemIndex + 1)
    : null;

  const next = cloneIntervals(intervals);
  const newRightIndex = itemIndex + 1;

  next[itemIndex].xmax = splitTime;
  next.splice(newRightIndex, 0, {
    xmin: splitTime,
    xmax: target.xmax,
    text: ''
  });

  if (!rightRun) {
    return {
      changed: true,
      intervals: next,
      newRightIndex,
      pulledCount: 0,
      emptiedTailIndex: -1
    };
  }

  // Original indices [itemIndex + 1 .. rightRun.end] shifted to [itemIndex + 2 .. rightRun.end + 1]
  // Pull them left by 1 into [itemIndex + 1 .. rightRun.end], and empty [rightRun.end + 1].
  const pulledCount = rightRun.end - itemIndex;
  for (let origIdx = itemIndex + 1; origIdx <= rightRun.end; origIdx += 1) {
    next[origIdx].text = intervals[origIdx].text;
  }
  const emptiedTailIndex = rightRun.end + 1;
  next[emptiedTailIndex].text = '';

  return {
    changed: true,
    intervals: next,
    newRightIndex,
    pulledCount,
    emptiedTailIndex
  };
}

/**
 * Operation 4 ("删界并后移文字"):
 * Delete the time-contiguous interior boundary matching `boundaryTime` (within `eps`)
 * between `leftIdx` and `leftIdx + 1`, merging time span to `[left.xmin, right.xmax]`:
 * - Enforces `|left.xmax - right.xmin| <= 1e-6` so physical time holes are never swallowed.
 * - Refuses to merge a speech interval with a silence marker (`sil`/`sp`/`pau`).
 * - If one side is empty and the other is non-empty: keep the non-empty text directly.
 * - If both are speech: keep `left.text` in the merged cell and push `right.text`
 *   together with its contiguous speech run one slot right (into the trailing empty
 *   contiguous slot if one exists; otherwise merging the final two speech texts inside
 *   the speech run so zero text is lost and silence barriers stay intact).
 */
export function deleteBoundaryAndPushText(
  intervals: readonly SlipInterval[],
  boundaryTime: number,
  eps = DEFAULT_BOUNDARY_EPS_SEC,
  joinSep?: string
): DeleteBoundaryAndPushResult {
  if (!Number.isFinite(boundaryTime) || intervals.length < 2) {
    return {
      changed: false,
      intervals: cloneIntervals(intervals),
      mergedIndex: -1,
      pushedCount: 0
    };
  }

  const safeEps = Number.isFinite(eps) && eps >= 0 ? eps : DEFAULT_BOUNDARY_EPS_SEC;
  let leftIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < intervals.length - 1; i += 1) {
    if (!areIntervalsContiguous(intervals[i], intervals[i + 1])) continue;
    const dist = Math.abs(intervals[i].xmax - boundaryTime);
    if (dist <= safeEps && dist < bestDist) {
      bestDist = dist;
      leftIdx = i;
    }
  }

  if (leftIdx === -1) {
    return {
      changed: false,
      intervals: cloneIntervals(intervals),
      mergedIndex: -1,
      pushedCount: 0
    };
  }

  const left = intervals[leftIdx];
  const right = intervals[leftIdx + 1];
  const leftNonEmpty = isNonEmptyInterval(left);
  const rightNonEmpty = isNonEmptyInterval(right);
  const leftSilence = isSilenceMarkerText(left.text);
  const rightSilence = isSilenceMarkerText(right.text);
  const leftSpeech = isSpeechInterval(left);
  const rightSpeech = isSpeechInterval(right);

  // Silence firewall: never fuse speech with a silence marker (`他` + `sil` -> `他sil`) or push `sp` into speech
  if ((leftSpeech && rightSilence) || (leftSilence && rightSpeech)) {
    return {
      changed: false,
      intervals: cloneIntervals(intervals),
      mergedIndex: -1,
      pushedCount: 0
    };
  }

  const next = cloneIntervals(intervals);
  next[leftIdx].xmax = right.xmax;
  next.splice(leftIdx + 1, 1);

  if (!leftNonEmpty && !rightNonEmpty) {
    next[leftIdx].text = '';
    return {
      changed: true,
      intervals: next,
      mergedIndex: leftIdx,
      pushedCount: 0
    };
  }

  if (!leftNonEmpty && rightNonEmpty) {
    next[leftIdx].text = right.text;
    return {
      changed: true,
      intervals: next,
      mergedIndex: leftIdx,
      pushedCount: 0
    };
  }

  if (leftNonEmpty && !rightNonEmpty) {
    next[leftIdx].text = left.text;
    return {
      changed: true,
      intervals: next,
      mergedIndex: leftIdx,
      pushedCount: 0
    };
  }

  if (leftSilence && rightSilence) {
    next[leftIdx].text = left.text;
    return {
      changed: true,
      intervals: next,
      mergedIndex: leftIdx,
      pushedCount: 0
    };
  }

  // Both left and right are speech intervals.
  const origRightRun = findContiguousNonEmptyRun(intervals, leftIdx + 1)!;
  const textsToPush: string[] = [];
  for (let i = leftIdx + 1; i <= origRightRun.end; i += 1) {
    textsToPush.push(intervals[i].text);
  }

  const canSpillIntoTrailingEmpty =
    origRightRun.end + 1 < intervals.length &&
    !isNonEmptyInterval(intervals[origRightRun.end + 1]) &&
    areIntervalsContiguous(intervals[origRightRun.end], intervals[origRightRun.end + 1]);

  // Case A: a time-contiguous empty slot exists right after origRightRun
  // (located at index `origRightRun.end` in `next` after removing `leftIdx + 1`).
  if (canSpillIntoTrailingEmpty) {
    next[leftIdx].text = left.text;
    for (let j = 0; j < textsToPush.length; j += 1) {
      next[leftIdx + 1 + j].text = textsToPush[j];
    }
    return {
      changed: true,
      intervals: next,
      mergedIndex: leftIdx,
      pushedCount: textsToPush.length
    };
  }

  // Case B: origRightRun stops at tier end, silence firewall, or physical time gap -> no trailing empty slot.
  // Available speech slots after mergedIndex in `next`: `textsToPush.length - 1`.
  const availableSlots = textsToPush.length - 1;
  if (availableSlots <= 0) {
    // Merged cell is the final cell of the speech run: preserve both speech texts in it.
    next[leftIdx].text = smartJoinText(left.text, right.text, joinSep);
    return {
      changed: true,
      intervals: next,
      mergedIndex: leftIdx,
      pushedCount: 0
    };
  }

  next[leftIdx].text = left.text;
  for (let j = 0; j < availableSlots - 1; j += 1) {
    next[leftIdx + 1 + j].text = textsToPush[j];
  }
  const tailSlotIdx = leftIdx + availableSlots;
  next[tailSlotIdx].text = smartJoinText(
    textsToPush[textsToPush.length - 2],
    textsToPush[textsToPush.length - 1],
    joinSep
  );

  return {
    changed: true,
    intervals: next,
    mergedIndex: leftIdx,
    pushedCount: textsToPush.length
  };
}

/**
 * Scan `sourceText` in order against `tokens` and return token indices `i`
 * where a phrase pause (pause punctuation such as `，。、；：！？,.;:!?—…`,
 * a line break, or 2+ whitespace characters) appears between `tokens[i]` and
 * `tokens[i + 1]` (or trailing on `tokens[i]`).
 */
export function detectPauseAfterTokenIndices(
  sourceText: string,
  tokens: readonly string[]
): number[] {
  if (!sourceText || tokens.length < 2) return [];

  const spans: Array<{ start: number; end: number } | null> = [];
  let cursor = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) {
      spans.push(null);
      continue;
    }
    const pos = sourceText.indexOf(tok, cursor);
    if (pos !== -1) {
      spans.push({ start: pos, end: pos + tok.length });
      cursor = pos + tok.length;
    } else {
      const trimmed = tok.trim();
      const trimmedPos = trimmed ? sourceText.indexOf(trimmed, cursor) : -1;
      if (trimmedPos !== -1) {
        spans.push({ start: trimmedPos, end: trimmedPos + trimmed.length });
        cursor = trimmedPos + trimmed.length;
      } else {
        spans.push(null);
      }
    }
  }

  const pauseAfterIndices: number[] = [];
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const curSpan = spans[i];
    const nextSpan = spans[i + 1];
    if (curSpan && nextSpan && nextSpan.start >= curSpan.end) {
      const gap = sourceText.slice(curSpan.end, nextSpan.start);
      if (PAUSE_GAP_RE.test(gap) || PAUSE_TRAILING_RE.test(tokens[i])) {
        pauseAfterIndices.push(i);
      }
    } else if (PAUSE_TRAILING_RE.test(tokens[i])) {
      pauseAfterIndices.push(i);
    }
  }

  return pauseAfterIndices;
}

export interface ReviewRangeMatch {
  startIndex: number;
  endIndex: number;
  count: number;
}

export interface CandidatePeakLike {
  timeSec: number;
  strength?: number;
  score?: number;
}

export interface SyncedReviewCuts {
  startItemIndex: number;
  currentCount: number;
  cuts: number[];
  cutConfidences: number[];
  pinnedCutTimes: Map<number, number>;
  activeXmin: number;
  activeXmax: number;
}

export interface SequentialRefillResult {
  texts: string[];
  relation: 'exact' | 'excess' | 'shortage';
  diffCount: number;
}

/**
 * Locate the contiguous interval slice `[startIndex, endIndex]` in `intervals`
 * whose first `xmin` aligns with `xmin` and last `xmax` aligns with `xmax`.
 */
export function findIntervalRangeByBounds(
  intervals: readonly SlipInterval[],
  xmin: number,
  xmax: number,
  eps = DEFAULT_BOUNDARY_EPS_SEC
): ReviewRangeMatch | null {
  if (!Number.isFinite(xmin) || !Number.isFinite(xmax) || xmax <= xmin) {
    return null;
  }
  let startIndex = -1;
  let endIndex = -1;
  for (let i = 0; i < intervals.length; i += 1) {
    if (startIndex === -1 && Math.abs(intervals[i].xmin - xmin) <= eps) {
      startIndex = i;
    }
    if (startIndex !== -1 && Math.abs(intervals[i].xmax - xmax) <= eps) {
      endIndex = i;
      break;
    }
    if (intervals[i].xmin > xmax + eps) {
      break;
    }
  }
  if (startIndex === -1 || endIndex === -1 || endIndex < startIndex) {
    return null;
  }
  return {
    startIndex,
    endIndex,
    count: endIndex - startIndex + 1
  };
}

/**
 * Synchronize a post-split review state's interior cuts, confidences, pins, and
 * active speech sub-span `[activeXmin, activeXmax]` against the latest tier intervals.
 * Returns `null` when `[originalXmin, originalXmax]` no longer aligns or collapsed to < 2 intervals.
 */
export function syncReviewCutsWithIntervals(
  intervals: readonly SlipInterval[],
  params: {
    originalXmin: number;
    originalXmax: number;
    activeXmin: number;
    activeXmax: number;
    prevCuts: readonly number[];
    prevConfidences: readonly number[];
    prevPinnedCutTimes: ReadonlyMap<number, number>;
    minCount?: number;
  }
): SyncedReviewCuts | null {
  const minCount = params.minCount ?? 2;
  const range = findIntervalRangeByBounds(intervals, params.originalXmin, params.originalXmax);
  if (!range || range.count < minCount) {
    return null;
  }

  const cuts: number[] = [];
  for (let i = range.startIndex; i < range.endIndex; i += 1) {
    cuts.push(intervals[i].xmax);
  }

  const usedPrev = new Set<number>();
  const cutConfidences: number[] = [];
  const pinnedCutTimes = new Map<number, number>();

  for (let cIdx = 0; cIdx < cuts.length; cIdx += 1) {
    const t = cuts[cIdx];
    let bestOld = -1;
    let bestDist = Infinity;
    for (let oldIdx = 0; oldIdx < params.prevCuts.length; oldIdx += 1) {
      if (usedPrev.has(oldIdx)) continue;
      const dist = Math.abs(params.prevCuts[oldIdx] - t);
      if (dist <= 1e-4 && dist < bestDist) {
        bestDist = dist;
        bestOld = oldIdx;
      }
    }
    if (bestOld !== -1) {
      usedPrev.add(bestOld);
      cutConfidences.push(params.prevConfidences[bestOld] ?? 1);
      if (params.prevPinnedCutTimes.has(bestOld)) {
        pinnedCutTimes.set(cIdx, t);
      }
    } else {
      // User-inserted or manually moved cut is treated as confident
      cutConfidences.push(1);
    }
  }

  // Validate active speech sub-span [activeXmin, activeXmax] inside range
  let nextActiveXmin = params.originalXmin;
  let nextActiveXmax = params.originalXmax;
  const eps = DEFAULT_BOUNDARY_EPS_SEC;
  const hasActiveMin =
    params.activeXmin >= params.originalXmin - eps &&
    params.activeXmin < params.originalXmax - eps &&
    intervals
      .slice(range.startIndex, range.endIndex + 1)
      .some((iv) => Math.abs(iv.xmin - params.activeXmin) <= eps);
  const hasActiveMax =
    params.activeXmax > params.originalXmin + eps &&
    params.activeXmax <= params.originalXmax + eps &&
    intervals
      .slice(range.startIndex, range.endIndex + 1)
      .some((iv) => Math.abs(iv.xmax - params.activeXmax) <= eps);

  if (hasActiveMin) nextActiveXmin = params.activeXmin;
  if (hasActiveMax) nextActiveXmax = params.activeXmax;
  if (nextActiveXmax <= nextActiveXmin + eps) {
    nextActiveXmin = params.originalXmin;
    nextActiveXmax = params.originalXmax;
  }

  return {
    startItemIndex: range.startIndex,
    currentCount: range.count,
    cuts,
    cutConfidences,
    pinnedCutTimes,
    activeXmin: nextActiveXmin,
    activeXmax: nextActiveXmax
  };
}

/**
 * Pick up to `maxCount` (default 2) strongest candidate split peaks strictly inside
 * a single hovered review interval, enforcing `edgeMarginSec` (15ms) from interval edges
 * and existing cuts, and `minPeakSpacingSec` (35ms) between returned peaks.
 */
export function selectIntervalReviewPeaks<T extends CandidatePeakLike>(
  peaks: readonly T[],
  iv: { xmin: number; xmax: number },
  existingCuts: readonly number[],
  opts?: {
    edgeMarginSec?: number;
    minPeakSpacingSec?: number;
    maxCount?: number;
  }
): T[] {
  const edgeMargin = opts?.edgeMarginSec ?? 0.015;
  const minSpacing = opts?.minPeakSpacingSec ?? 0.035;
  const maxCount = opts?.maxCount ?? 2;
  if (maxCount <= 0 || iv.xmax - iv.xmin <= edgeMargin * 2) return [];

  const eligible = peaks.filter(
    (p) =>
      Number.isFinite(p.timeSec) &&
      p.timeSec > iv.xmin + edgeMargin &&
      p.timeSec < iv.xmax - edgeMargin &&
      !existingCuts.some((c) => Math.abs(c - p.timeSec) < edgeMargin)
  );
  if (eligible.length === 0) return [];

  const ranked = [...eligible].sort((a, b) => {
    const scoreDiff = (b.strength ?? b.score ?? 0) - (a.strength ?? a.score ?? 0);
    if (Math.abs(scoreDiff) > 1e-9) return scoreDiff;
    return a.timeSec - b.timeSec;
  });

  const picked: T[] = [];
  for (const cand of ranked) {
    if (picked.length >= maxCount) break;
    if (picked.some((p) => Math.abs(p.timeSec - cand.timeSec) < minSpacing)) continue;
    picked.push(cand);
  }

  picked.sort((a, b) => a.timeSec - b.timeSec);
  return picked;
}

/**
 * Compute deterministic 1-to-1 sequential refill texts from the immutable
 * `originalTokens` into `slotCount` active speech slots:
 * - `slotCount === N`: exact 1-to-1 mapping.
 * - `slotCount > N`: fills first `N` slots and clears trailing excess slots to `""`.
 * - `slotCount < N`: fills first `M - 1` slots and joins remaining tokens into the final slot.
 */
export function computeSequentialRefill(
  originalTokens: readonly string[],
  slotCount: number,
  joinSep?: string
): SequentialRefillResult | null {
  if (originalTokens.length === 0 || !Number.isInteger(slotCount) || slotCount <= 0) {
    return null;
  }
  const n = originalTokens.length;
  if (slotCount === n) {
    return {
      texts: [...originalTokens],
      relation: 'exact',
      diffCount: 0
    };
  }
  if (slotCount > n) {
    const texts = [...originalTokens];
    while (texts.length < slotCount) {
      texts.push('');
    }
    return {
      texts,
      relation: 'excess',
      diffCount: slotCount - n
    };
  }

  const texts = originalTokens.slice(0, slotCount - 1);
  let tail = originalTokens[slotCount - 1];
  for (let i = slotCount; i < n; i += 1) {
    tail = smartJoinText(tail, originalTokens[i], joinSep);
  }
  texts.push(tail);
  return {
    texts,
    relation: 'shortage',
    diffCount: n - slotCount
  };
}
