export interface TimeRange {
  start: number;
  end: number;
}

export interface ViewDomain {
  min: number;
  max: number;
}

export interface FullPlaybackBounds {
  min: number;
  max: number;
}

export interface PlaybackRangeInput {
  tgXmin: number;
  tgXmax: number;
  audioOffset?: number;
  audioDuration?: number;
  playRange?: TimeRange | null;
  /** Intentionally unused to truncate playback/loop; accepted for caller convenience. */
  viewDomain?: ViewDomain | null;
  currentTime?: number;
}

export interface ResolvedPlaybackSpan {
  startT: number;
  endT: number;
  loopStartT: number;
  isExplicitRange: boolean;
}

const RESUME_END_EPS = 0.002;

function computeEndMargin(span: number): number {
  if (span > RESUME_END_EPS) return RESUME_END_EPS;
  return Math.min(1e-6, Math.max(0, span * 0.1));
}

/**
 * Resolve the full document/audio playback bounds [fullMin, fullMax].
 * Covers [tgXmin, tgXmax], and expands to include the full audio extent when
 * loaded audio extends beyond the TextGrid domain.
 */
export function resolveFullPlaybackBounds(
  tgXmin: number,
  tgXmax: number,
  audioOffset = 0,
  audioDuration = 0
): FullPlaybackBounds {
  let min = Number.isFinite(tgXmin) ? tgXmin : 0;
  let max = Number.isFinite(tgXmax) ? tgXmax : min;
  if (max < min) {
    max = min;
  }
  if (Number.isFinite(audioDuration) && audioDuration > 0) {
    const audMin = Number.isFinite(audioOffset) ? audioOffset : 0;
    const audMax = audMin + audioDuration;
    if (audMin < min) min = audMin;
    if (audMax > max) max = audMax;
  }
  return { min, max };
}

/**
 * Resolve the effective playback start, end, and loop wrap-around start:
 * - Explicit valid `playRange`: plays/loops `[playRange.start, playRange.end]`,
 *   resuming from `currentTime` if inside `[start, end - eps)`, with `loopStartT = playRange.start`.
 * - No explicit `playRange`: plays/loops full document/audio `[fullMin, fullMax]`
 *   (NOT truncated by `viewDomain`), resuming from `currentTime` if inside
 *   `[fullMin, fullMax - eps)`, with `loopStartT = fullMin`.
 */
export function resolvePlaybackSpan(input: PlaybackRangeInput): ResolvedPlaybackSpan | null {
  const { tgXmin, tgXmax, audioOffset = 0, audioDuration = 0, playRange, currentTime } = input;

  if (
    playRange &&
    Number.isFinite(playRange.start) &&
    Number.isFinite(playRange.end) &&
    playRange.end > playRange.start
  ) {
    const rangeSpan = playRange.end - playRange.start;
    const rangeEps = computeEndMargin(rangeSpan);
    const startT =
      typeof currentTime === 'number' &&
      Number.isFinite(currentTime) &&
      currentTime >= playRange.start &&
      currentTime < playRange.end - rangeEps
        ? currentTime
        : playRange.start;
    return {
      startT,
      endT: playRange.end,
      loopStartT: playRange.start,
      isExplicitRange: true
    };
  }

  const { min: fullMin, max: fullMax } = resolveFullPlaybackBounds(
    tgXmin,
    tgXmax,
    audioOffset,
    audioDuration
  );
  if (fullMax <= fullMin) return null;

  const fullEps = computeEndMargin(fullMax - fullMin);
  const startT =
    typeof currentTime === 'number' &&
    Number.isFinite(currentTime) &&
    currentTime >= fullMin &&
    currentTime < fullMax - fullEps
      ? currentTime
      : fullMin;

  return {
    startT,
    endT: fullMax,
    loopStartT: fullMin,
    isExplicitRange: false
  };
}

/**
 * Resolve playback continuation bounds when seeking to `nextT` during active playback.
 * Preserves explicit `playRange` (including ultra-short <= 2 ms selections) if `nextT`
 * lies within it; guards negative `nextT` against empty/positive domains; otherwise
 * continues to full document/audio `fullMax` with `loopStartT = fullMin`.
 */
export function resolveSeekPlaybackSpan(input: {
  nextT: number;
  tgXmin: number;
  tgXmax: number;
  audioOffset?: number;
  audioDuration?: number;
  playRange?: TimeRange | null;
}): ResolvedPlaybackSpan | null {
  const { nextT, tgXmin, tgXmax, audioOffset = 0, audioDuration = 0, playRange } = input;
  if (!Number.isFinite(nextT)) return null;

  const { min: fullMin, max: fullMax } = resolveFullPlaybackBounds(
    tgXmin,
    tgXmax,
    audioOffset,
    audioDuration
  );

  const hasValidPlayRange = Boolean(
    playRange &&
      Number.isFinite(playRange.start) &&
      Number.isFinite(playRange.end) &&
      playRange.end > playRange.start
  );

  const minAllowedFloor = hasValidPlayRange ? Math.min(fullMin, playRange!.start) : fullMin;
  const safeNextT = nextT < 0 && minAllowedFloor >= 0 ? 0 : nextT;

  if (hasValidPlayRange) {
    const rStart = playRange!.start;
    const rEnd = playRange!.end;
    const rangeEps = computeEndMargin(rEnd - rStart);
    if (safeNextT >= rStart - 1e-6 && safeNextT < rEnd - rangeEps) {
      return {
        startT: Math.max(rStart, safeNextT),
        endT: rEnd,
        loopStartT: rStart,
        isExplicitRange: true
      };
    }
  }

  if (fullMax <= fullMin) return null;

  const clampedNextT = Math.max(fullMin, safeNextT);
  const fullEps = computeEndMargin(fullMax - fullMin);
  if (clampedNextT >= fullMax - fullEps) return null;

  return {
    startT: clampedNextT,
    endT: fullMax,
    loopStartT: fullMin,
    isExplicitRange: false
  };
}
