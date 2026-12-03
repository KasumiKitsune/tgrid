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
 *   resuming from `currentTime` if inside `[start, end - 0.002)`, with `loopStartT = playRange.start`.
 * - No explicit `playRange`: plays/loops full document/audio `[fullMin, fullMax]`
 *   (NOT truncated by `viewDomain`), resuming from `currentTime` if inside
 *   `[fullMin, fullMax - 0.002)`, with `loopStartT = fullMin`.
 */
export function resolvePlaybackSpan(input: PlaybackRangeInput): ResolvedPlaybackSpan | null {
  const { tgXmin, tgXmax, audioOffset = 0, audioDuration = 0, playRange, currentTime } = input;

  if (
    playRange &&
    Number.isFinite(playRange.start) &&
    Number.isFinite(playRange.end) &&
    playRange.end > playRange.start
  ) {
    const startT =
      typeof currentTime === 'number' &&
      Number.isFinite(currentTime) &&
      currentTime >= playRange.start &&
      currentTime < playRange.end - RESUME_END_EPS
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

  const startT =
    typeof currentTime === 'number' &&
    Number.isFinite(currentTime) &&
    currentTime >= fullMin &&
    currentTime < fullMax - RESUME_END_EPS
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
 * Preserves explicit `playRange` if `nextT` lies within it; otherwise continues to
 * full document/audio `fullMax` with `loopStartT = fullMin` (never truncated by `viewDomain`).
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

  if (
    playRange &&
    Number.isFinite(playRange.start) &&
    Number.isFinite(playRange.end) &&
    playRange.end > playRange.start &&
    nextT >= playRange.start - 1e-6 &&
    nextT < playRange.end - RESUME_END_EPS
  ) {
    return {
      startT: Math.max(playRange.start, nextT),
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
  if (fullMax <= nextT + RESUME_END_EPS) return null;

  return {
    startT: Math.max(fullMin, nextT),
    endT: fullMax,
    loopStartT: fullMin,
    isExplicitRange: false
  };
}
