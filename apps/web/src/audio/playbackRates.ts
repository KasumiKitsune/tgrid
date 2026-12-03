export const PLAYBACK_RATES = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0] as const;

export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

export const MIN_PLAYBACK_RATE = PLAYBACK_RATES[0];
export const MAX_PLAYBACK_RATE = PLAYBACK_RATES[PLAYBACK_RATES.length - 1];

/**
 * Clamp any numeric playback rate to the supported [0.25, 3.0] range.
 * Non-finite or non-positive inputs safely default to 1.0.
 */
export function clampPlaybackRate(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) return 1.0;
  return Math.max(MIN_PLAYBACK_RATE, Math.min(MAX_PLAYBACK_RATE, rate));
}

/**
 * Format a playback rate cleanly for UI labels:
 * 0.25×, 0.5×, 0.75×, 1.0×, 1.25×, 1.5×, 2.0×, 2.5×, 3.0×.
 */
export function formatPlaybackRate(rate: number): string {
  const safe = clampPlaybackRate(rate);
  if (Math.abs(safe * 10 - Math.round(safe * 10)) < 1e-6) {
    return `${safe.toFixed(1)}×`;
  }
  return `${safe.toFixed(2)}×`;
}

/**
 * Step down (-1) or up (+1) through the canonical PLAYBACK_RATES table.
 */
export function stepPlaybackRate(currentRate: number, delta: -1 | 1): PlaybackRate {
  const safe = clampPlaybackRate(currentRate);
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < PLAYBACK_RATES.length; i++) {
    const d = Math.abs(PLAYBACK_RATES[i] - safe);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  const nextIdx = Math.max(0, Math.min(PLAYBACK_RATES.length - 1, bestIdx + delta));
  return PLAYBACK_RATES[nextIdx];
}
