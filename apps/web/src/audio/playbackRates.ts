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
 * For non-standard rates between two presets, aligns monotonically to the
 * immediate next higher (+1) or lower (-1) preset without skipping a step.
 */
export function stepPlaybackRate(currentRate: number, delta: -1 | 1): PlaybackRate {
  const safe = clampPlaybackRate(currentRate);
  if (delta > 0) {
    for (let i = 0; i < PLAYBACK_RATES.length; i++) {
      if (PLAYBACK_RATES[i] > safe + 1e-6) {
        return PLAYBACK_RATES[i];
      }
    }
    return MAX_PLAYBACK_RATE;
  }
  for (let i = PLAYBACK_RATES.length - 1; i >= 0; i--) {
    if (PLAYBACK_RATES[i] < safe - 1e-6) {
      return PLAYBACK_RATES[i];
    }
  }
  return MIN_PLAYBACK_RATE;
}
