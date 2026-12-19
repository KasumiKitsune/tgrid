export interface BoundedPoolOptions {
  /** Maximum concurrent workers (fixed number or dynamic getter evaluated before each dispatch). */
  concurrency: number | (() => number);
  /** Optional cancellation predicate; stops dispatching new jobs when it returns true. */
  isCancelled?: () => boolean;
  /**
   * Optional hook invoked to yield to the event loop after each completed batch
   * (every `concurrency` completed jobs while more work remains).
   */
  onBatchYield?: (completedCount: number) => void | Promise<void>;
}

/**
 * Resolve bounded per-band IPC concurrency for offscreen exports and previews.
 * Keeps peak RGBA buffer memory bounded while utilizing multiple Tokio spawn_blocking threads.
 */
export function resolveExportBandConcurrency(hardwareConcurrency?: number): number {
  const hw =
    hardwareConcurrency !== undefined
      ? hardwareConcurrency
      : typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
        ? navigator.hardwareConcurrency
        : 4;
  const normalized = Number.isFinite(hw) && hw > 0 ? Math.floor(hw) : 4;
  return Math.min(4, Math.max(2, normalized));
}

/**
 * Resolve adaptive per-band IPC concurrency for interactive ScoreStage loading.
 * Caps at 2 workers during playback to keep 60fps playhead motion smooth, and up to 4 when idle.
 */
export function resolveStageBandConcurrency(isPlaying: boolean, hardwareConcurrency?: number): number {
  if (isPlaying) return 2;
  return resolveExportBandConcurrency(hardwareConcurrency);
}

/**
 * Process an ordered list of jobs with bounded concurrency.
 *
 * - Dispatches jobs strictly from the front of `items` (preserving priority order).
 * - Evaluates dynamic `concurrency` before every dispatch so workers can adapt mid-run.
 * - Preserves deterministic output ordering (`results[index]` matches `items[index]`).
 * - Stops dispatching immediately on cancellation or first error.
 * - Propagates the first rejection immediately without hanging on remaining workers.
 */
export function runBoundedPool<T, R>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<R>,
  options: BoundedPoolOptions
): Promise<R[]> {
  if (items.length === 0 || options.isCancelled?.()) {
    return Promise.resolve([]);
  }

  const getLimit = (): number => {
    const raw = typeof options.concurrency === 'function' ? options.concurrency() : options.concurrency;
    return Math.max(1, Number.isFinite(raw) ? Math.floor(raw) : 1);
  };

  return new Promise<R[]>((resolve, reject) => {
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    let inFlight = 0;
    let settledCount = 0;
    let completedSinceYield = 0;
    let yielding = false;
    let aborted = false;
    let finished = false;

    const finishResolve = (value: R[]) => {
      if (finished) return;
      finished = true;
      resolve(value);
    };

    const fail = (err: unknown) => {
      if (aborted) return;
      aborted = true;
      if (finished) return;
      finished = true;
      reject(err);
    };

    const dispatch = () => {
      if (aborted || finished || yielding) return;

      if (options.isCancelled?.()) {
        if (inFlight === 0) finishResolve(results);
        return;
      }

      if (nextIndex >= items.length && inFlight === 0) {
        finishResolve(results);
        return;
      }

      while (
        !aborted &&
        !finished &&
        !yielding &&
        !options.isCancelled?.() &&
        nextIndex < items.length &&
        inFlight < getLimit()
      ) {
        const index = nextIndex++;
        const item = items[index];
        inFlight++;

        Promise.resolve()
          .then(() => worker(item, index))
          .then(
            (value) => {
              inFlight--;
              if (aborted || finished) return;

              results[index] = value;
              settledCount++;
              completedSinceYield++;

              if (options.isCancelled?.()) {
                if (inFlight === 0) finishResolve(results);
                return;
              }

              if (nextIndex >= items.length && inFlight === 0) {
                finishResolve(results);
                return;
              }

              const limit = getLimit();
              if (
                options.onBatchYield &&
                nextIndex < items.length &&
                completedSinceYield >= limit &&
                !yielding
              ) {
                completedSinceYield = 0;
                yielding = true;
                Promise.resolve()
                  .then(() => options.onBatchYield!(settledCount))
                  .then(
                    () => {
                      yielding = false;
                      if (aborted || finished) return;
                      if (options.isCancelled?.()) {
                        if (inFlight === 0) finishResolve(results);
                        return;
                      }
                      if (nextIndex >= items.length && inFlight === 0) {
                        finishResolve(results);
                        return;
                      }
                      dispatch();
                    },
                    (err) => {
                      yielding = false;
                      fail(err);
                    }
                  );
                return;
              }

              dispatch();
            },
            (err) => {
              inFlight--;
              fail(err);
            }
          );
      }
    };

    dispatch();
  });
}
