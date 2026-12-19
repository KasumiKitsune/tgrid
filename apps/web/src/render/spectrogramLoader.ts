import type { PlatformBridge } from '../bridge/types';
import type { BandLayout } from '../layout/computeLayout.ts';
import { rgbaToPngDataUrlAsync } from './exporter.ts';
import { resolveStageBandConcurrency, runBoundedPool } from '../utils/boundedPool.ts';

export interface MissingSpectrogramBandJob {
  band: BandLayout;
  key: string;
  bandDpr: number;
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
        if (specCache.has(key)) {
          specCache.delete(key);
        }
        specCache.set(key, url);
        while (specCache.size > cacheLimit) {
          const oldestKey = specCache.keys().next().value;
          if (oldestKey === undefined) break;
          specCache.delete(oldestKey);
        }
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
