import type { PlatformBridge } from '../bridge/types';
import type { BandLayout } from '../layout/computeLayout.ts';
import { rgbaToPngDataUrlAsync } from './exporter.ts';
import { resolveStageBandConcurrency, runBoundedPool } from '../utils/boundedPool.ts';

export interface MissingSpectrogramBandJob {
  band: BandLayout;
  key: string;
  bandDpr: number;
}

export interface SpectrogramBandRange {
  start: number;
  end: number;
}

export interface SpectrogramTargetWindowOptions {
  /** Fixed vertical overscan in bands above and below the visible band window (default: 2). */
  overscanBands?: number;
  /** Optional forward lookahead in bands along the playback direction (default: 0). */
  playbackLookaheadBands?: number;
}

export const DEFAULT_SPEC_OVERSCAN_BANDS = 2;
export const DEFAULT_SPEC_PLAYBACK_LOOKAHEAD_BANDS = 2;
export const MIN_SPEC_CACHE_ENTRIES = 48;
export const DEFAULT_MAX_SPEC_CACHE_ENTRIES = 384;

/**
 * Computes the clamped inclusive band range to demand-render spectrograms for,
 * expanding the visible band window by bounded vertical overscan and optional
 * playback forward lookahead.
 */
export function computeSpectrogramTargetWindow(
  bandCount: number,
  visibleRange: SpectrogramBandRange | null | undefined,
  options?: SpectrogramTargetWindowOptions
): SpectrogramBandRange | null {
  if (bandCount <= 0 || !visibleRange) return null;
  const overscan = Math.max(0, Math.floor(options?.overscanBands ?? DEFAULT_SPEC_OVERSCAN_BANDS));
  const lookahead = Math.max(0, Math.floor(options?.playbackLookaheadBands ?? 0));
  const baseStart = Math.max(0, Math.min(bandCount - 1, Math.floor(visibleRange.start)));
  const baseEnd = Math.max(baseStart, Math.min(bandCount - 1, Math.floor(visibleRange.end)));
  const start = Math.max(0, baseStart - overscan);
  const end = Math.min(bandCount - 1, baseEnd + overscan + lookahead);
  return { start, end };
}

/**
 * Computes a viewport-proportional LRU cache limit bounded within
 * `[MIN_SPEC_CACHE_ENTRIES, maxEntries]` so memory stays O(visible_bands)
 * regardless of total document length.
 */
export function computeSpectrogramCacheLimit(
  visibleWindowSize: number,
  maxEntries: number = DEFAULT_MAX_SPEC_CACHE_ENTRIES
): number {
  const safeMax = Math.max(MIN_SPEC_CACHE_ENTRIES, Math.floor(Number.isFinite(maxEntries) ? maxEntries : DEFAULT_MAX_SPEC_CACHE_ENTRIES));
  const safeWindow = Math.max(1, Math.floor(Number.isFinite(visibleWindowSize) ? visibleWindowSize : 1));
  return Math.min(safeMax, Math.max(MIN_SPEC_CACHE_ENTRIES, safeWindow * 4));
}

export interface LoadScoreStageSpectrogramBandsParams {
  missing: readonly MissingSpectrogramBandJob[];
  sessionId: number;
  maxFreq: number;
  bridge: Pick<PlatformBridge, 'renderSpectrogramRgba'>;
  specCache: Map<string, string>;
  cacheLimit: number;
  isCancelled: () => boolean;
  isPlaying: () => boolean;
  patchBandImage: (bandIndex: number, url: string) => void;
  encodePngAsync?: (width: number, height: number, rgba: Uint8ClampedArray) => Promise<string>;
  yieldToEventLoop?: (isPlaying: boolean) => Promise<void>;
  hardwareConcurrency?: number;
}

export interface CreateSpectrogramWindowSchedulerParams {
  sessionId: number;
  maxFreq: number;
  bridge: Pick<PlatformBridge, 'renderSpectrogramRgba'>;
  specCache: Map<string, string>;
  cacheLimit: number | (() => number);
  isPlaying: () => boolean;
  patchBandImage: (bandIndex: number, url: string) => void;
  encodePngAsync?: (width: number, height: number, rgba: Uint8ClampedArray) => Promise<string>;
  yieldToEventLoop?: (isPlaying: boolean) => Promise<void>;
  hardwareConcurrency?: number;
  onError?: (err: unknown) => void;
}

export interface SpectrogramWindowUpdateOptions {
  cacheLimit?: number;
}

export interface SpectrogramWindowScheduler {
  /**
   * Replaces the pending queue with the uncached jobs in the new target window.
   * Cancels any stale out-of-window queued jobs before IPC dispatch, while keeping
   * in-flight jobs that remain inside the new window without duplicating them.
   */
  setWindow: (
    jobs: readonly MissingSpectrogramBandJob[],
    options?: SpectrogramWindowUpdateOptions
  ) => Promise<void>;
  /** Cancels pending queued jobs and ignores late responses for the current window. */
  cancel: () => void;
  /** Permanently disposes the scheduler (e.g. on React effect cleanup). */
  dispose: () => void;
  /** Resolves once all currently active in-flight and queued jobs have settled. */
  whenIdle: () => Promise<void>;
  /** Number of spectrogram jobs currently in flight across IPC / PNG encoding. */
  getInFlightCount: () => number;
}

function defaultYieldToEventLoop(isPlaying: boolean): Promise<void> {
  const delayMs = isPlaying ? 16 : 0;
  return new Promise<void>((resolve) => {
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      window.setTimeout(resolve, delayMs);
    } else {
      setTimeout(resolve, delayMs);
    }
  });
}

function writeSpecCacheLru(
  specCache: Map<string, string>,
  key: string,
  url: string,
  cacheLimit: number
): void {
  if (specCache.has(key)) {
    specCache.delete(key);
  }
  specCache.set(key, url);
  const limit = Math.max(1, Math.floor(Number.isFinite(cacheLimit) ? cacheLimit : 1));
  while (specCache.size > limit) {
    const oldestKey = specCache.keys().next().value;
    if (oldestKey === undefined) break;
    specCache.delete(oldestKey);
  }
}

/**
 * Stateful viewport-windowed spectrogram demand scheduler.
 *
 * - Accepts target band windows and drains only the current active window through `runBoundedPool`.
 * - Cancels stale out-of-window queued jobs on every window update before IPC dispatch.
 * - Deduplicates in-flight band keys so overlapping scroll steps never repeat DSP work.
 * - Preserves adaptive concurrency (up to 4 idle, up to 2 playing), 16ms playback yields,
 *   and bounded LRU cache eviction.
 */
export function createSpectrogramWindowScheduler(
  params: CreateSpectrogramWindowSchedulerParams
): SpectrogramWindowScheduler {
  const {
    sessionId,
    maxFreq,
    bridge,
    specCache,
    isPlaying,
    patchBandImage,
    encodePngAsync = rgbaToPngDataUrlAsync,
    yieldToEventLoop = defaultYieldToEventLoop,
    hardwareConcurrency,
    onError
  } = params;

  let activeGeneration = 0;
  let disposed = false;
  let overrideCacheLimit: number | undefined;
  let activeWindowKeys = new Set<string>();
  const inFlightKeys = new Set<string>();
  const inFlightPromises = new Map<string, Promise<void>>();
  const activePoolRuns = new Set<Promise<void>>();

  const resolveCacheLimit = (): number => {
    if (overrideCacheLimit !== undefined) return overrideCacheLimit;
    return typeof params.cacheLimit === 'function' ? params.cacheLimit() : params.cacheLimit;
  };

  const setWindow = (
    jobs: readonly MissingSpectrogramBandJob[],
    options?: SpectrogramWindowUpdateOptions
  ): Promise<void> => {
    if (disposed) return Promise.resolve();

    if (options?.cacheLimit !== undefined) {
      overrideCacheLimit = options.cacheLimit;
    }

    const runGen = ++activeGeneration;
    const nextWindowKeys = new Set<string>();
    const toDispatch: MissingSpectrogramBandJob[] = [];
    const seenDispatchKeys = new Set<string>();

    for (const job of jobs) {
      nextWindowKeys.add(job.key);
      const cached = specCache.get(job.key);
      if (cached) {
        writeSpecCacheLru(specCache, job.key, cached, resolveCacheLimit());
        patchBandImage(job.band.bandIndex, cached);
        continue;
      }
      if (inFlightKeys.has(job.key) || seenDispatchKeys.has(job.key)) {
        continue;
      }
      seenDispatchKeys.add(job.key);
      toDispatch.push(job);
    }

    activeWindowKeys = nextWindowKeys;

    const keptInFlightPromises: Promise<void>[] = [];
    for (const key of nextWindowKeys) {
      const existing = inFlightPromises.get(key);
      if (existing) keptInFlightPromises.push(existing);
    }

    if (toDispatch.length === 0) {
      return keptInFlightPromises.length > 0
        ? Promise.all(keptInFlightPromises).then(() => undefined)
        : Promise.resolve();
    }

    let thisRunInFlight = 0;
    const isRunCancelled = () => disposed || runGen !== activeGeneration;

    const poolPromise = runBoundedPool(
      toDispatch,
      async (job) => {
        if (isRunCancelled() || !activeWindowKeys.has(job.key)) return;
        const cached = specCache.get(job.key);
        if (cached) {
          writeSpecCacheLru(specCache, job.key, cached, resolveCacheLimit());
          patchBandImage(job.band.bandIndex, cached);
          return;
        }
        if (inFlightKeys.has(job.key)) return;

        inFlightKeys.add(job.key);
        thisRunInFlight++;

        const workPromise = (async () => {
          try {
            const { band, key, bandDpr } = job;
            const segs = band.linearSegs.map((s) => ({
              x0: s.x0,
              x1: s.x1,
              t0: s.t0,
              t1: s.t1,
              collapsed: s.collapsed
            }));
            const rgbaRes = await bridge.renderSpectrogramRgba(
              sessionId,
              segs,
              band.originX,
              band.bandContentW,
              band.specH,
              maxFreq,
              bandDpr,
              52,
              'warm'
            );
            if (disposed || !activeWindowKeys.has(key)) return;

            const url = await encodePngAsync(rgbaRes.width, rgbaRes.height, rgbaRes.rgba);
            if (disposed || !activeWindowKeys.has(key)) return;

            if (url) {
              writeSpecCacheLru(specCache, key, url, resolveCacheLimit());
              patchBandImage(band.bandIndex, url);
            }
          } catch (err) {
            if (!disposed && activeWindowKeys.has(job.key)) {
              if (onError) {
                onError(err);
              } else {
                throw err;
              }
            }
          } finally {
            thisRunInFlight = Math.max(0, thisRunInFlight - 1);
            inFlightKeys.delete(job.key);
            inFlightPromises.delete(job.key);
          }
        })();

        inFlightPromises.set(job.key, workPromise);
        await workPromise;
      },
      {
        concurrency: () => {
          const cap = resolveStageBandConcurrency(isPlaying(), hardwareConcurrency);
          const otherGenInFlight = Math.max(0, inFlightKeys.size - thisRunInFlight);
          return Math.max(1, cap - otherGenInFlight);
        },
        isCancelled: isRunCancelled,
        onBatchYield: () => yieldToEventLoop(isPlaying())
      }
    ).then(() => undefined);

    activePoolRuns.add(poolPromise);
    const trackedPool = poolPromise.finally(() => {
      activePoolRuns.delete(poolPromise);
    });

    if (keptInFlightPromises.length === 0) {
      return trackedPool;
    }
    return Promise.all([trackedPool, ...keptInFlightPromises]).then(() => undefined);
  };

  const cancel = () => {
    activeGeneration++;
    activeWindowKeys = new Set<string>();
  };

  const dispose = () => {
    disposed = true;
    activeGeneration++;
    activeWindowKeys = new Set<string>();
  };

  const whenIdle = async (): Promise<void> => {
    while (activePoolRuns.size > 0 || inFlightPromises.size > 0) {
      const pending = [
        ...Array.from(activePoolRuns),
        ...Array.from(inFlightPromises.values())
      ];
      if (pending.length === 0) break;
      await Promise.allSettled(pending);
    }
  };

  return {
    setWindow,
    cancel,
    dispose,
    whenIdle,
    getInFlightCount: () => inFlightKeys.size
  };
}

/**
 * Progressively renders viewport-prioritized spectrogram bands using a bounded worker pool.
 *
 * - Adapts worker concurrency dynamically: up to 2 during playback, up to 4 when idle.
 * - Yields to the event loop between completed batches to keep 60fps playhead updates smooth.
 * - Checks cancellation before IPC dispatch, before PNG encoding, and before mutating cache/DOM.
 * - Preserves exact LRU eviction semantics on `specCache` up to `cacheLimit`.
 */
export async function loadScoreStageSpectrogramBands(
  params: LoadScoreStageSpectrogramBandsParams
): Promise<void> {
  const {
    missing,
    sessionId,
    maxFreq,
    bridge,
    specCache,
    cacheLimit,
    isCancelled,
    isPlaying,
    patchBandImage,
    encodePngAsync = rgbaToPngDataUrlAsync,
    yieldToEventLoop = defaultYieldToEventLoop,
    hardwareConcurrency
  } = params;

  if (missing.length === 0 || isCancelled()) return;

  await runBoundedPool(
    missing,
    async ({ band, key, bandDpr }) => {
      if (isCancelled()) return;
      const segs = band.linearSegs.map((s) => ({
        x0: s.x0,
        x1: s.x1,
        t0: s.t0,
        t1: s.t1,
        collapsed: s.collapsed
      }));
      const rgbaRes = await bridge.renderSpectrogramRgba(
        sessionId,
        segs,
        band.originX,
        band.bandContentW,
        band.specH,
        maxFreq,
        bandDpr,
        52,
        'warm'
      );
      if (isCancelled()) return;

      const url = await encodePngAsync(rgbaRes.width, rgbaRes.height, rgbaRes.rgba);
      if (isCancelled()) return;

      if (url) {
        writeSpecCacheLru(specCache, key, url, cacheLimit);
        patchBandImage(band.bandIndex, url);
      }
    },
    {
      concurrency: () => resolveStageBandConcurrency(isPlaying(), hardwareConcurrency),
      isCancelled,
      onBatchYield: () => yieldToEventLoop(isPlaying())
    }
  );
}
