/**
 * Isolated 60–120 Hz playback clock pub-sub store.
 *
 * Keeping high-frequency `currentTime` / `showPlayhead` ticks outside the monolithic
 * `useEditorStore` Zustand state prevents every rAF frame from cloning root state and
 * re-evaluating 700+ mounted Zustand selectors across the UI during audio playback.
 */

export interface PlaybackClockState {
  currentTime: number;
  showPlayhead: boolean;
}

export type PlaybackClockListener = (
  state: PlaybackClockState,
  prev: PlaybackClockState
) => void;

let currentState: PlaybackClockState = {
  currentTime: 0,
  showPlayhead: false
};

const listeners = new Set<PlaybackClockListener>();

export function getPlaybackClock(): PlaybackClockState {
  return currentState;
}

export function setPlaybackClock(currentTime: number, showPlayhead: boolean): void {
  if (
    currentState.currentTime === currentTime &&
    currentState.showPlayhead === showPlayhead
  ) {
    return;
  }
  const prev = currentState;
  currentState = { currentTime, showPlayhead };
  if (listeners.size === 0) return;
  for (const fn of listeners) {
    try {
      fn(currentState, prev);
    } catch {
      // Isolate listener errors so playhead & readout stay in sync
    }
  }
}

export function subscribePlaybackClock(listener: PlaybackClockListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
