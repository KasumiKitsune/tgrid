import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  resolveExportBandConcurrency,
  resolveStageBandConcurrency,
  runBoundedPool
} from '../src/utils/boundedPool.ts';
import {
  DEFAULT_EXPORT_PREFS,
  renderOffscreenExport,
  rgbaToPngDataUrlAsync
} from '../src/render/exporter.ts';
import {
  DEFAULT_SPEC_OVERSCAN_BANDS,
  DEFAULT_SPEC_PLAYBACK_LOOKAHEAD_BANDS,
  computeSpectrogramCacheLimit,
  computeSpectrogramTargetWindow,
  createSpectrogramWindowScheduler,
  loadScoreStageSpectrogramBands
} from '../src/render/spectrogramLoader.ts';
import {
  DEFAULT_BAND_OVERSCAN_PX,
  computeVisibleBandRange
} from '../src/render/renderScoreSvg.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

class FakeSvgElement {
  constructor(tag) {
    this.tagName = tag;
    this.attributes = new Map();
    this.children = [];
    this.textContent = '';
    this.firstChild = null;
    this.dataset = {};
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  appendChild(child) {
    this.children.push(child);
    this.firstChild = this.children[0] ?? null;
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    this.firstChild = this.children[0] ?? null;
    return child;
  }

  serialize() {
    const attrs = Array.from(this.attributes.entries())
      .map(([k, v]) => ` ${k}="${String(v).replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`)
      .join('');
    if (this.children.length === 0 && !this.textContent) {
      return `<${this.tagName}${attrs}/>`;
    }
    const inner = this.children.map((c) => c.serialize()).join('') + this.textContent;
    return `<${this.tagName}${attrs}>${inner}</${this.tagName}>`;
  }
}

class FakeImageData {
  constructor(data, width, height) {
    this.data = data;
    this.width = width;
    this.height = height;
  }
}

class FakeXMLSerializer {
  serializeToString(node) {
    return node.serialize();
  }
}

async function withMockBrowserEnv(canvasFactory, fn) {
  const prevDoc = globalThis.document;
  const prevImageData = globalThis.ImageData;
  const prevXMLSerializer = globalThis.XMLSerializer;

  globalThis.ImageData = FakeImageData;
  globalThis.XMLSerializer = FakeXMLSerializer;
  globalThis.document = {
    createElementNS(_ns, tag) {
      return new FakeSvgElement(tag);
    },
    createElement(tag) {
      if (tag === 'canvas') {
        return canvasFactory();
      }
      return new FakeSvgElement(tag);
    }
  };

  try {
    return await fn();
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevImageData === undefined) delete globalThis.ImageData;
    else globalThis.ImageData = prevImageData;
    if (prevXMLSerializer === undefined) delete globalThis.XMLSerializer;
    else globalThis.XMLSerializer = prevXMLSerializer;
  }
}

function makeFakeCanvas({ useToBlob = true, toBlobReturnsNull = false, toBlobThrows = false, onEncode } = {}) {
  let lastImgData = null;
  const canvas = {
    width: 0,
    height: 0,
    getContext(kind) {
      if (kind !== '2d') return null;
      return {
        putImageData(imgData) {
          lastImgData = imgData;
        },
        measureText(str) {
          return { width: String(str).length * 7 };
        }
      };
    },
    toDataURL(mime = 'image/png') {
      const marker = lastImgData ? `${lastImgData.data[0]}` : '0';
      onEncode?.('toDataURL', marker);
      const bytes = Buffer.from(`SYNC_PNG_${marker}`);
      return `data:${mime};base64,${bytes.toString('base64')}`;
    }
  };
  if (useToBlob) {
    canvas.toBlob = (cb, mime = 'image/png') => {
      if (toBlobThrows) {
        throw new Error('toBlob failure');
      }
      const marker = lastImgData ? `${lastImgData.data[0]}` : '0';
      onEncode?.('toBlob', marker);
      setTimeout(() => {
        if (toBlobReturnsNull) {
          cb(null);
          return;
        }
        const bytes = Buffer.from(`ASYNC_PNG_${marker}`);
        cb(new Blob([bytes], { type: mime }));
      }, 2);
    };
  }
  return canvas;
}

function makeMultiBandTextGrid(durationSec = 24) {
  const intervals = [];
  const count = Math.round(durationSec * 2);
  const step = durationSec / count;
  for (let i = 0; i < count; i++) {
    intervals.push({
      xmin: i * step,
      xmax: (i + 1) * step,
      text: `w${i + 1}`
    });
  }
  return {
    xmin: 0,
    xmax: durationSec,
    tiers: [
      {
        name: 'words',
        kind: 'intervalTier',
        xmin: 0,
        xmax: durationSec,
        intervals,
        points: []
      }
    ]
  };
}

function makeFakeAnalysis(durationSec = 24) {
  return {
    sessionId: 42,
    sampleRate: 16000,
    sampleCount: Math.round(durationSec * 16000),
    duration: durationSec,
    offset: 0,
    peakAmplitude: 0.8,
    specMaxDb: -10,
    f0Floor: 75,
    f0Ceil: 500,
    pitchTrack: [],
    formantTrack: [],
    intensityTrack: []
  };
}

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeBand(bandIndex, specY = bandIndex * 100) {
  return {
    bandIndex,
    originX: 40,
    bandContentW: 400,
    specY,
    specH: 80,
    linearSegs: [{ x0: 40, x1: 440, t0: bandIndex * 2, t1: (bandIndex + 1) * 2, collapsed: false }]
  };
}

// ============================================================================
// 1. Bounded worker pool unit tests
// ============================================================================

test('resolveExportBandConcurrency and resolveStageBandConcurrency enforce safe bounds', () => {
  assert.equal(resolveExportBandConcurrency(1), 2);
  assert.equal(resolveExportBandConcurrency(2), 2);
  assert.equal(resolveExportBandConcurrency(3), 3);
  assert.equal(resolveExportBandConcurrency(8), 4);
  assert.equal(resolveExportBandConcurrency(16), 4);
  assert.equal(resolveExportBandConcurrency(NaN), 4);

  assert.equal(resolveStageBandConcurrency(true, 16), 2);
  assert.equal(resolveStageBandConcurrency(false, 16), 4);
  assert.equal(resolveStageBandConcurrency(false, 2), 2);
});

test('runBoundedPool respects concurrency cap, preserves output order under out-of-order completion, and dispatches in order', async () => {
  const items = [0, 1, 2, 3, 4, 5, 6, 7];
  const dispatched = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const results = await runBoundedPool(
    items,
    async (item) => {
      dispatched.push(item);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Reverse latency so later items finish earlier
      await new Promise((r) => setTimeout(r, (items.length - item) * 4));
      inFlight--;
      return `res-${item}`;
    },
    { concurrency: 3 }
  );

  assert.deepEqual(dispatched, items, 'jobs must be dispatched in input order');
  assert.equal(maxInFlight, 3, 'peak concurrency must match configured cap');
  assert.deepEqual(
    results,
    items.map((i) => `res-${i}`),
    'results must preserve original input order'
  );
});

test('runBoundedPool adapts dynamically when concurrency drops mid-run', async () => {
  const items = [0, 1, 2, 3, 4, 5, 6, 7];
  let limit = 4;
  let inFlight = 0;
  let maxAfterDrop = 0;
  let dropped = false;
  const deferreds = items.map(() => makeDeferred());

  const runPromise = runBoundedPool(
    items,
    async (item) => {
      inFlight++;
      if (dropped) {
        maxAfterDrop = Math.max(maxAfterDrop, inFlight);
      }
      const val = await deferreds[item].promise;
      inFlight--;
      return val;
    },
    { concurrency: () => limit }
  );

  // Wait for initial 4 jobs to be dispatched
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(inFlight, 4);

  // Drop limit to 2 (e.g. playback started)
  limit = 2;
  dropped = true;

  // Complete first two jobs: inFlight drops 4 -> 3 -> 2, so NO new jobs should start yet
  deferreds[0].resolve('a');
  deferreds[1].resolve('b');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(inFlight, 2);

  // Complete job 2: inFlight drops 2 -> 1 -> immediately dispatches job 4 (back to 2)
  deferreds[2].resolve('c');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(inFlight, 2);

  // Resolve all remaining jobs
  for (let i = 3; i < items.length; i++) {
    deferreds[i].resolve(`v${i}`);
    await new Promise((r) => setTimeout(r, 5));
  }

  const out = await runPromise;
  assert.equal(out.length, items.length);
  assert.ok(maxAfterDrop <= 2, `expected concurrency after drop <= 2, got ${maxAfterDrop}`);
});

test('runBoundedPool propagates first rejection immediately without hanging or dispatching remaining jobs', async () => {
  const dispatched = [];
  const stalled = makeDeferred();
  const boom = new Error('band 1 exploded');

  await assert.rejects(
    () =>
      runBoundedPool(
        [0, 1, 2, 3, 4, 5],
        async (item) => {
          dispatched.push(item);
          if (item === 0) {
            // Never resolves — pool must NOT hang waiting for this sibling
            return await stalled.promise;
          }
          if (item === 1) {
            throw boom;
          }
          await new Promise((r) => setTimeout(r, 15));
          return item;
        },
        { concurrency: 3 }
      ),
    (err) => err === boom
  );

  // At most initial batch of 3 was dispatched; items 3, 4, 5 were never started
  assert.ok(dispatched.length <= 3, `expected <= 3 dispatched, got ${dispatched.length}`);
  assert.ok(!dispatched.includes(3) && !dispatched.includes(4) && !dispatched.includes(5));
});

// ============================================================================
// 2. Async PNG encoding helper tests
// ============================================================================

test('rgbaToPngDataUrlAsync uses canvas.toBlob when available, falls back to toDataURL, and releases backing store', async () => {
  const rgba = new Uint8ClampedArray([77, 10, 20, 255, 77, 10, 20, 255, 77, 10, 20, 255, 77, 10, 20, 255]);

  // 1) toBlob path
  const calls1 = [];
  let canvas1 = null;
  const url1 = await withMockBrowserEnv(
    () => {
      canvas1 = makeFakeCanvas({ useToBlob: true, onEncode: (kind) => calls1.push(kind) });
      return canvas1;
    },
    () => rgbaToPngDataUrlAsync(2, 2, rgba)
  );
  assert.deepEqual(calls1, ['toBlob']);
  assert.ok(url1.startsWith('data:image/png;base64,'));
  assert.equal(Buffer.from(url1.split(',')[1], 'base64').toString('utf8'), 'ASYNC_PNG_77');
  assert.equal(canvas1.width, 0, 'canvas backing store width must be cleared after toBlob');
  assert.equal(canvas1.height, 0, 'canvas backing store height must be cleared after toBlob');

  // 2) Fallback when toBlob returns null
  const calls2 = [];
  let canvas2 = null;
  const url2 = await withMockBrowserEnv(
    () => {
      canvas2 = makeFakeCanvas({ useToBlob: true, toBlobReturnsNull: true, onEncode: (kind) => calls2.push(kind) });
      return canvas2;
    },
    () => rgbaToPngDataUrlAsync(2, 2, rgba)
  );
  assert.deepEqual(calls2, ['toBlob', 'toDataURL']);
  assert.equal(Buffer.from(url2.split(',')[1], 'base64').toString('utf8'), 'SYNC_PNG_77');
  assert.equal(canvas2.width, 0);
  assert.equal(canvas2.height, 0);

  // 3) Fallback when toBlob is absent
  const calls3 = [];
  let canvas3 = null;
  const url3 = await withMockBrowserEnv(
    () => {
      canvas3 = makeFakeCanvas({ useToBlob: false, onEncode: (kind) => calls3.push(kind) });
      return canvas3;
    },
    () => rgbaToPngDataUrlAsync(2, 2, rgba)
  );
  assert.deepEqual(calls3, ['toDataURL']);
  assert.equal(Buffer.from(url3.split(',')[1], 'base64').toString('utf8'), 'SYNC_PNG_77');
  assert.equal(canvas3.width, 0);
  assert.equal(canvas3.height, 0);

  // 4) Fallback when toBlob throws
  const calls4 = [];
  let canvas4 = null;
  const url4 = await withMockBrowserEnv(
    () => {
      canvas4 = makeFakeCanvas({ useToBlob: true, toBlobThrows: true, onEncode: (kind) => calls4.push(kind) });
      return canvas4;
    },
    () => rgbaToPngDataUrlAsync(2, 2, rgba)
  );
  assert.deepEqual(calls4, ['toDataURL']);
  assert.equal(Buffer.from(url4.split(',')[1], 'base64').toString('utf8'), 'SYNC_PNG_77');
  assert.equal(canvas4.width, 0);
  assert.equal(canvas4.height, 0);
});

// ============================================================================
// 3. renderOffscreenExport integration & regression tests (raster + contour)
// ============================================================================

test('renderOffscreenExport runs renderSpectrogramRgba concurrently within cap and preserves externalAssets band order', async () => {
  const tg = makeMultiBandTextGrid(24);
  const analysis = makeFakeAnalysis(24);
  const expectedCap = resolveExportBandConcurrency();

  let inFlight = 0;
  let maxInFlight = 0;
  let callIndex = 0;
  const encodeKinds = [];

  const bridge = {
    async sliceTextGrid(inputTg) {
      return inputTg;
    },
    async renderSpectrogramRgba(_sessionId, segs) {
      const idx = callIndex++;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Reverse delay: later bands finish much faster than earlier bands
      const t0 = segs[0]?.t0 ?? idx;
      const delayMs = Math.max(4, Math.round((28 - t0) * 1.5));
      await new Promise((r) => setTimeout(r, delayMs));
      inFlight--;
      // Encode deterministic band marker in pixel 0 based on segment start time
      const marker = Math.round(t0 * 10) % 255;
      const rgba = new Uint8ClampedArray([marker, 0, 0, 255, marker, 0, 0, 255, marker, 0, 0, 255, marker, 0, 0, 255]);
      return { width: 2, height: 2, rgba };
    },
    async computeBandContours() {
      throw new Error('unexpected computeBandContours call in external-zip mode');
    }
  };

  const result = await withMockBrowserEnv(
    () => makeFakeCanvas({ useToBlob: true, onEncode: (kind) => encodeKinds.push(kind) }),
    () =>
      renderOffscreenExport({
        bridge,
        tg,
        filename: 'long_recording.TextGrid',
        hasAudio: true,
        audioBuffer: null,
        audioOffset: 0,
        analysis,
        maxFreq: 5000,
        tierOrder: [0],
        tierIndices: [0],
        selection: null,
        playRange: null,
        viewDomain: null,
        uiScaleMode: 'linear',
        uiWrapMode: 'auto',
        uiWidthAutoFit: false,
        uiTargetWidth: 460,
        stageWidth: 460,
        bwPrintMode: false,
        prefs: {
          ...DEFAULT_EXPORT_PREFS,
          format: 'svg',
          specMode: 'external-zip',
          widthPreset: 'single-col',
          showWaveform: false,
          showSpectrogram: true,
          showPitch: false,
          showFormants: false,
          svgFontMode: 'compat',
          legendMode: 'off'
        },
        previewMode: false
      })
  );

  const bandCount = result.layout.bands.filter((b) => b.specH > 0).length;
  assert.ok(bandCount >= 6, `expected >= 6 bands for multi-band export test, got ${bandCount}`);
  assert.ok(
    maxInFlight >= 2,
    `regression: renderOffscreenExportCore must dispatch renderSpectrogramRgba concurrently (got maxInFlight=${maxInFlight})`
  );
  assert.ok(
    maxInFlight <= expectedCap,
    `expected maxInFlight (${maxInFlight}) <= concurrency cap (${expectedCap})`
  );
  assert.ok(encodeKinds.every((k) => k === 'toBlob'), 'expected async toBlob PNG encoding');

  // Verify externalAssets are strictly ordered band1..bandN with matching band payloads
  assert.equal(result.externalAssets.length, bandCount);
  const specBands = result.layout.bands.filter((b) => b.specH > 0);
  for (let i = 0; i < specBands.length; i++) {
    const band = specBands[i];
    const asset = result.externalAssets[i];
    assert.equal(asset.name, `long_recording_spec_band${band.bandIndex + 1}.png`);
    const expectedMarker = Math.round((band.linearSegs[0]?.t0 ?? 0) * 10) % 255;
    assert.equal(
      Buffer.from(asset.data).toString('utf8'),
      `ASYNC_PNG_${expectedMarker}`,
      `band ${band.bandIndex + 1} asset payload must match its own band despite out-of-order completion`
    );
  }
});

test('renderOffscreenExport runs computeBandContours concurrently within cap and preserves band ordering', async () => {
  const tg = makeMultiBandTextGrid(24);
  const analysis = makeFakeAnalysis(24);
  const expectedCap = resolveExportBandConcurrency();

  let inFlight = 0;
  let maxInFlight = 0;

  const bridge = {
    async sliceTextGrid(inputTg) {
      return inputTg;
    },
    async renderSpectrogramRgba() {
      throw new Error('unexpected renderSpectrogramRgba call in contour mode');
    },
    async computeBandContours(_sessionId, segs, _originX, _w, _maxFreq, _cols, _rows, _dyn, _smooth, rect) {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const t0 = segs[0]?.t0 ?? 0;
      const delayMs = Math.max(4, Math.round((28 - t0) * 1.5));
      await new Promise((r) => setTimeout(r, delayMs));
      inFlight--;
      return [
        {
          d: `M${rect.x} ${rect.y}L${rect.x + 10} ${rect.y + 10}`,
          fill: '#123456',
          opacity: 0.5
        }
      ];
    }
  };

  const result = await withMockBrowserEnv(
    () => makeFakeCanvas({ useToBlob: true }),
    () =>
      renderOffscreenExport({
        bridge,
        tg,
        filename: 'contour_test.TextGrid',
        hasAudio: true,
        audioBuffer: null,
        audioOffset: 0,
        analysis,
        maxFreq: 5000,
        tierOrder: [0],
        tierIndices: [0],
        selection: null,
        playRange: null,
        viewDomain: null,
        uiScaleMode: 'linear',
        uiWrapMode: 'auto',
        uiWidthAutoFit: false,
        uiTargetWidth: 460,
        stageWidth: 460,
        bwPrintMode: false,
        prefs: {
          ...DEFAULT_EXPORT_PREFS,
          format: 'svg',
          specMode: 'contour',
          widthPreset: 'single-col',
          showWaveform: false,
          showSpectrogram: true,
          showPitch: false,
          showFormants: false,
          svgFontMode: 'compat',
          legendMode: 'off'
        },
        previewMode: false
      })
  );

  const bandCount = result.layout.bands.filter((b) => b.specH > 0).length;
  assert.ok(bandCount >= 6);
  assert.ok(
    maxInFlight >= 2,
    `regression: renderOffscreenExportCore must dispatch computeBandContours concurrently (got maxInFlight=${maxInFlight})`
  );
  assert.ok(maxInFlight <= expectedCap);
  assert.ok(result.svgMarkup.includes('#123456'));
});

test('renderOffscreenExport propagates band IPC rejection cleanly without hanging', async () => {
  const tg = makeMultiBandTextGrid(24);
  const analysis = makeFakeAnalysis(24);
  const expectedErr = new Error('IPC spectrogram failure on band 2');
  let callCount = 0;

  const bridge = {
    async sliceTextGrid(inputTg) {
      return inputTg;
    },
    async renderSpectrogramRgba() {
      const idx = callCount++;
      if (idx === 1) {
        throw expectedErr;
      }
      // Keep sibling pending longer than the rejection to ensure no hang
      await new Promise((r) => setTimeout(r, 80));
      return { width: 2, height: 2, rgba: new Uint8ClampedArray(16) };
    }
  };

  await assert.rejects(
    () =>
      withMockBrowserEnv(
        () => makeFakeCanvas({ useToBlob: true }),
        () =>
          renderOffscreenExport({
            bridge,
            tg,
            filename: 'err_test.TextGrid',
            hasAudio: true,
            audioBuffer: null,
            audioOffset: 0,
            analysis,
            maxFreq: 5000,
            tierOrder: [0],
            tierIndices: [0],
            selection: null,
            playRange: null,
            viewDomain: null,
            uiScaleMode: 'linear',
            uiWrapMode: 'auto',
            uiWidthAutoFit: false,
            uiTargetWidth: 460,
            stageWidth: 460,
            bwPrintMode: false,
            prefs: {
              ...DEFAULT_EXPORT_PREFS,
              format: 'svg',
              specMode: 'embed-defs',
              widthPreset: 'single-col',
              showWaveform: false,
              showSpectrogram: true,
              showPitch: false,
              showFormants: false,
              svgFontMode: 'compat',
              legendMode: 'off'
            },
            previewMode: false
          })
      ),
    (err) => err === expectedErr
  );
});

// ============================================================================
// 4. ScoreStage spectrogram loader concurrency, playback cap, LRU & cancellation
// ============================================================================

test('loadScoreStageSpectrogramBands runs concurrently up to idle/playback caps, preserves queue priority, yields per batch, and enforces LRU cacheLimit', async () => {
  const viewportOrder = [4, 3, 5, 2, 6, 1, 7, 0];
  const missing = viewportOrder.map((bandIndex) => ({
    band: makeFakeBand(bandIndex),
    key: `k-${bandIndex}`,
    bandDpr: 2
  }));

  // Idle run (cap 4)
  {
    const dispatchedOrder = [];
    const patched = [];
    const specCache = new Map();
    let inFlight = 0;
    let maxInFlight = 0;
    let yieldCount = 0;

    await loadScoreStageSpectrogramBands({
      missing,
      sessionId: 7,
      maxFreq: 5000,
      bridge: {
        async renderSpectrogramRgba(_sid, segs) {
          const bandIndex = Math.round(segs[0].t0 / 2);
          dispatchedOrder.push(bandIndex);
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((r) => setTimeout(r, 12));
          inFlight--;
          return { width: 2, height: 2, rgba: new Uint8ClampedArray([bandIndex, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]) };
        }
      },
      specCache,
      cacheLimit: 5,
      isCancelled: () => false,
      isPlaying: () => false,
      patchBandImage: (bandIndex, url) => patched.push({ bandIndex, url }),
      encodePngAsync: async (_w, _h, rgba) => `data:image/png;base64,band-${rgba[0]}`,
      yieldToEventLoop: async () => {
        yieldCount++;
        await new Promise((r) => setTimeout(r, 0));
      },
      hardwareConcurrency: 8
    });

    assert.deepEqual(dispatchedOrder, viewportOrder, 'must dispatch strictly in viewport-sorted priority order');
    assert.ok(
      maxInFlight >= 2 && maxInFlight <= 4,
      `regression: ScoreStage idle loader must run concurrently up to 4 (got ${maxInFlight})`
    );
    assert.equal(maxInFlight, 4);
    assert.equal(patched.length, missing.length);
    assert.equal(specCache.size, 5, 'LRU cacheLimit must be enforced');
    assert.ok(yieldCount >= 1 && yieldCount < missing.length, `expected batch yields, got ${yieldCount}`);
  }

  // Playing run (cap 2)
  {
    let inFlight = 0;
    let maxInFlight = 0;
    const specCache = new Map();
    const yieldPlayingFlags = [];

    await loadScoreStageSpectrogramBands({
      missing,
      sessionId: 7,
      maxFreq: 5000,
      bridge: {
        async renderSpectrogramRgba(_sid, segs) {
          const bandIndex = Math.round(segs[0].t0 / 2);
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((r) => setTimeout(r, 10));
          inFlight--;
          return { width: 2, height: 2, rgba: new Uint8ClampedArray([bandIndex, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]) };
        }
      },
      specCache,
      cacheLimit: 16,
      isCancelled: () => false,
      isPlaying: () => true,
      patchBandImage: () => {},
      encodePngAsync: async (_w, _h, rgba) => `data:image/png;base64,band-${rgba[0]}`,
      yieldToEventLoop: async (playing) => {
        yieldPlayingFlags.push(playing);
        await new Promise((r) => setTimeout(r, 0));
      },
      hardwareConcurrency: 8
    });

    assert.equal(maxInFlight, 2, 'playback mode must cap ScoreStage concurrency at 2');
    assert.ok(yieldPlayingFlags.length >= 1 && yieldPlayingFlags.every(Boolean));
  }
});

test('loadScoreStageSpectrogramBands stops dispatching queued bands and ignores late responses on cancellation', async () => {
  const missing = Array.from({ length: 8 }, (_, i) => ({
    band: makeFakeBand(i),
    key: `k-${i}`,
    bandDpr: 2
  }));

  let cancelled = false;
  const dispatched = [];
  const patched = [];
  const specCache = new Map();
  const ipcDeferreds = new Map();
  const encodeDeferred = makeDeferred();

  const runPromise = loadScoreStageSpectrogramBands({
    missing,
    sessionId: 99,
    maxFreq: 5000,
    bridge: {
      async renderSpectrogramRgba(_sid, segs) {
        const bandIndex = Math.round(segs[0].t0 / 2);
        dispatched.push(bandIndex);
        const d = makeDeferred();
        ipcDeferreds.set(bandIndex, d);
        return await d.promise;
      }
    },
    specCache,
    cacheLimit: 32,
    isCancelled: () => cancelled,
    isPlaying: () => false,
    patchBandImage: (bandIndex, url) => patched.push({ bandIndex, url }),
    encodePngAsync: async (_w, _h, rgba) => {
      if (rgba[0] === 0) {
        return await encodeDeferred.promise;
      }
      return `data:image/png;base64,band-${rgba[0]}`;
    },
    hardwareConcurrency: 8
  });

  // Wait for first batch of 4 bands to be dispatched
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(dispatched, [0, 1, 2, 3]);

  // Let band 0 finish IPC and enter async PNG encoding
  ipcDeferreds.get(0).resolve({
    width: 2,
    height: 2,
    rgba: new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255])
  });
  await new Promise((r) => setTimeout(r, 10));

  // Simulate effect cleanup (unmount or zoom/scroll re-trigger)
  cancelled = true;

  // Resolve late PNG encode for band 0 and late IPC responses for bands 1..3
  encodeDeferred.resolve('data:image/png;base64,stale-0');
  for (const idx of [1, 2, 3]) {
    ipcDeferreds.get(idx).resolve({
      width: 2,
      height: 2,
      rgba: new Uint8ClampedArray([idx, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255])
    });
  }

  await runPromise;

  assert.deepEqual(dispatched, [0, 1, 2, 3], 'queued bands 4..7 must never be dispatched after cancellation');
  assert.equal(specCache.size, 0, 'cancelled late responses must not mutate specCache');
  assert.equal(patched.length, 0, 'cancelled late responses must not mutate DOM via patchBandImage');
});

// ============================================================================
// 5. Structural regression check on ScoreStage.tsx and exporter.ts
// ============================================================================

test('ScoreStage.tsx and exporter.ts use the bounded worker pool instead of sequential per-band awaits', async () => {
  const scoreStageSrc = await fs.readFile(
    path.resolve(__dirname, '../src/components/ScoreStage.tsx'),
    'utf8'
  );
  const exporterSrc = await fs.readFile(
    path.resolve(__dirname, '../src/render/exporter.ts'),
    'utf8'
  );

  assert.ok(
    scoreStageSrc.includes('createSpectrogramWindowScheduler('),
    'ScoreStage.tsx must use createSpectrogramWindowScheduler bounded worker pool'
  );
  assert.ok(
    !scoreStageSrc.includes('await bridge.renderSpectrogramRgba('),
    'ScoreStage.tsx must not revert to sequential await bridge.renderSpectrogramRgba in component loop'
  );

  assert.ok(
    exporterSrc.includes('runBoundedPool<BandLayout, PerBandComputed>('),
    'exporter.ts must execute per-band IPC through runBoundedPool'
  );
  assert.ok(
    exporterSrc.includes('await rgbaToPngDataUrlAsync('),
    'exporter.ts must use rgbaToPngDataUrlAsync for non-blocking PNG encoding'
  );
});

// ============================================================================
// 6. Viewport-windowed spectrogram demand scheduler regression tests
// ============================================================================

function makeBandLayoutList(count, bandHeight = 180) {
  return Array.from({ length: count }, (_, i) => ({
    bandIndex: i,
    originX: 40,
    bandContentW: 880,
    linearY: i * bandHeight,
    linearH: 100,
    tiersBottomY: i * bandHeight + bandHeight - 10,
    specY: i * bandHeight + 10,
    specH: 80,
    linearSegs: [{ x0: 40, x1: 920, t0: i * 2, t1: (i + 1) * 2, collapsed: false }]
  }));
}

test('createSpectrogramWindowScheduler dispatches only visible+overscan bands across 50/200/400-band layouts', async () => {
  for (const totalBands of [50, 200, 400]) {
    const bands = makeBandLayoutList(totalBands);
    const visibleRange = computeVisibleBandRange(bands, 0, 900, DEFAULT_BAND_OVERSCAN_PX);
    assert.ok(visibleRange);
    const targetRange = computeSpectrogramTargetWindow(bands.length, visibleRange, {
      overscanBands: DEFAULT_SPEC_OVERSCAN_BANDS,
      playbackLookaheadBands: 0
    });
    assert.ok(targetRange);
    const expectedCount = targetRange.end - targetRange.start + 1;
    assert.ok(
      expectedCount <= 13,
      `expected at most 13 windowed bands for ${totalBands}-band layout, got ${expectedCount}`
    );

    const dispatched = [];
    const encoded = [];
    const patched = [];
    const specCache = new Map();
    const cacheLimit = computeSpectrogramCacheLimit(visibleRange.end - visibleRange.start + 1);

    const scheduler = createSpectrogramWindowScheduler({
      sessionId: 11,
      maxFreq: 5000,
      bridge: {
        async renderSpectrogramRgba(_sid, segs) {
          const bi = Math.round(segs[0].t0 / 2);
          dispatched.push(bi);
          return { width: 2, height: 2, rgba: new Uint8ClampedArray([bi & 255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]) };
        }
      },
      specCache,
      cacheLimit,
      isPlaying: () => false,
      patchBandImage: (bandIndex, url) => patched.push({ bandIndex, url }),
      encodePngAsync: async (_w, _h, rgba) => {
        encoded.push(rgba[0]);
        return `data:image/png;base64,band-${rgba[0]}`;
      },
      yieldToEventLoop: async () => {},
      hardwareConcurrency: 8
    });

    const jobs = [];
    for (let bi = targetRange.start; bi <= targetRange.end; bi++) {
      jobs.push({ band: bands[bi], key: `k-${bi}`, bandDpr: 2 });
    }

    await scheduler.setWindow(jobs, { cacheLimit });
    await scheduler.whenIdle();

    assert.equal(dispatched.length, expectedCount, `only windowed bands may be dispatched (${totalBands} total)`);
    assert.equal(encoded.length, expectedCount, `only windowed bands may be PNG-encoded (${totalBands} total)`);
    assert.equal(patched.length, expectedCount);
    for (const bi of dispatched) {
      assert.ok(
        bi >= targetRange.start && bi <= targetRange.end,
        `offscreen band ${bi} must not be dispatched outside [${targetRange.start}..${targetRange.end}]`
      );
    }
    scheduler.dispose();
  }
});

test('createSpectrogramWindowScheduler cancels stale queued bands on jump scroll and renders new window immediately', async () => {
  const bands = makeBandLayoutList(200);
  const dispatched = [];
  const encoded = [];
  const patched = [];
  const specCache = new Map();
  const ipcDeferreds = new Map();

  const scheduler = createSpectrogramWindowScheduler({
    sessionId: 22,
    maxFreq: 5000,
    bridge: {
      async renderSpectrogramRgba(_sid, segs) {
        const bi = Math.round(segs[0].t0 / 2);
        dispatched.push(bi);
        const d = makeDeferred();
        ipcDeferreds.set(bi, d);
        return await d.promise;
      }
    },
    specCache,
    cacheLimit: 48,
    isPlaying: () => false,
    patchBandImage: (bandIndex, url) => patched.push({ bandIndex, url }),
    encodePngAsync: async (_w, _h, rgba) => {
      encoded.push(rgba[0]);
      return `data:image/png;base64,b-${rgba[0]}`;
    },
    yieldToEventLoop: async () => {},
    hardwareConcurrency: 8
  });

  const windowA = Array.from({ length: 9 }, (_, i) => ({
    band: bands[i],
    key: `k-${i}`,
    bandDpr: 2
  }));
  const pA = scheduler.setWindow(windowA);

  // Wait for initial batch of 4 from [0..8] to be dispatched
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(dispatched, [0, 1, 2, 3]);

  // Jump scroll to [100..108] before [4..8] are dispatched
  const windowB = Array.from({ length: 9 }, (_, i) => ({
    band: bands[100 + i],
    key: `k-${100 + i}`,
    bandDpr: 2
  }));
  const pB = scheduler.setWindow(windowB);

  // Resolve stale in-flight [0..3]
  for (let i = 0; i < 4; i++) {
    ipcDeferreds.get(i).resolve({
      width: 2,
      height: 2,
      rgba: new Uint8ClampedArray([i, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255])
    });
  }

  // Drain all new [100..108] deferreds as they get dispatched
  const resolvedB = new Set();
  for (let round = 0; round < 20 && resolvedB.size < 9; round++) {
    await new Promise((r) => setTimeout(r, 5));
    for (let bi = 100; bi <= 108; bi++) {
      if (!resolvedB.has(bi) && ipcDeferreds.has(bi)) {
        resolvedB.add(bi);
        ipcDeferreds.get(bi).resolve({
          width: 2,
          height: 2,
          rgba: new Uint8ClampedArray([bi, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255])
        });
      }
    }
  }

  await Promise.all([pA, pB, scheduler.whenIdle()]);

  // Stale queued bands 4..8 must NEVER have been dispatched
  for (let stale = 4; stale <= 8; stale++) {
    assert.equal(dispatched.includes(stale), false, `stale queued band ${stale} must be cancelled before IPC`);
  }
  // Stale in-flight responses 0..3 must NOT have been PNG-encoded, cached, or patched
  for (let stale = 0; stale < 4; stale++) {
    assert.equal(specCache.has(`k-${stale}`), false, `stale in-flight band ${stale} must not mutate specCache`);
    assert.equal(encoded.includes(stale), false, `stale in-flight band ${stale} must skip PNG encoding`);
  }
  // New window [100..108] must all be cached and patched
  for (let bi = 100; bi <= 108; bi++) {
    assert.equal(specCache.has(`k-${bi}`), true, `new window band ${bi} must be cached`);
  }
  assert.equal(patched.filter((p) => p.bandIndex >= 100 && p.bandIndex <= 108).length, 9);
  scheduler.dispose();
});

test('createSpectrogramWindowScheduler deduplicates overlapping in-flight bands across small scroll steps', async () => {
  const bands = makeBandLayoutList(40);
  const dispatchCounts = new Map();
  const ipcDeferreds = new Map();
  const specCache = new Map();
  const patched = [];

  const scheduler = createSpectrogramWindowScheduler({
    sessionId: 33,
    maxFreq: 5000,
    bridge: {
      async renderSpectrogramRgba(_sid, segs) {
        const bi = Math.round(segs[0].t0 / 2);
        dispatchCounts.set(bi, (dispatchCounts.get(bi) || 0) + 1);
        const d = makeDeferred();
        ipcDeferreds.set(bi, d);
        return await d.promise;
      }
    },
    specCache,
    cacheLimit: 48,
    isPlaying: () => false,
    patchBandImage: (bandIndex, url) => patched.push({ bandIndex, url }),
    encodePngAsync: async (_w, _h, rgba) => `data:image/png;base64,b-${rgba[0]}`,
    yieldToEventLoop: async () => {},
    hardwareConcurrency: 8
  });

  // Initial window [0..5]: bands 0,1,2,3 start in-flight
  const p1 = scheduler.setWindow(
    [0, 1, 2, 3, 4, 5].map((bi) => ({ band: bands[bi], key: `k-${bi}`, bandDpr: 2 }))
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([...dispatchCounts.keys()].sort((a, b) => a - b), [0, 1, 2, 3]);

  // Small scroll step to [2..7]: bands 2 and 3 overlap and are still in-flight
  const p2 = scheduler.setWindow(
    [2, 3, 4, 5, 6, 7].map((bi) => ({ band: bands[bi], key: `k-${bi}`, bandDpr: 2 }))
  );

  // Resolve all dispatched deferreds as they appear
  const resolved = new Set();
  for (let round = 0; round < 20; round++) {
    await new Promise((r) => setTimeout(r, 5));
    for (const [bi, d] of ipcDeferreds.entries()) {
      if (!resolved.has(bi)) {
        resolved.add(bi);
        d.resolve({
          width: 2,
          height: 2,
          rgba: new Uint8ClampedArray([bi, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255])
        });
      }
    }
    if (resolved.size >= 8) break;
  }

  await Promise.all([p1, p2, scheduler.whenIdle()]);

  // Overlapping bands 2 and 3 must have been dispatched ONLY ONCE
  assert.equal(dispatchCounts.get(2), 1, 'in-flight band 2 must not be duplicated on overlapping scroll');
  assert.equal(dispatchCounts.get(3), 1, 'in-flight band 3 must not be duplicated on overlapping scroll');
  // Every band in [2..7] must end up cached and patched
  for (let bi = 2; bi <= 7; bi++) {
    assert.equal(specCache.has(`k-${bi}`), true, `band ${bi} must be cached after overlapping scroll`);
    assert.ok(patched.some((p) => p.bandIndex === bi), `band ${bi} must be patched`);
  }
  scheduler.dispose();
});

test('createSpectrogramWindowScheduler enforces playback lookahead, max concurrency 2, 16ms yields, and viewport-proportional LRU cap', async () => {
  const bands = makeBandLayoutList(400);
  const visibleRange = { start: 10, end: 18 }; // 9 visible bands
  const targetWithLookahead = computeSpectrogramTargetWindow(bands.length, visibleRange, {
    overscanBands: DEFAULT_SPEC_OVERSCAN_BANDS,
    playbackLookaheadBands: DEFAULT_SPEC_PLAYBACK_LOOKAHEAD_BANDS
  });
  assert.deepEqual(targetWithLookahead, { start: 8, end: 22 });

  const cacheLimit = computeSpectrogramCacheLimit(visibleRange.end - visibleRange.start + 1);
  assert.equal(cacheLimit, 48, 'viewport-proportional cacheLimit for 9 visible bands must be 48, not 400 or 512');

  let inFlight = 0;
  let maxInFlight = 0;
  const yieldPlayingFlags = [];
  const specCache = new Map();

  const scheduler = createSpectrogramWindowScheduler({
    sessionId: 44,
    maxFreq: 5000,
    bridge: {
      async renderSpectrogramRgba(_sid, segs) {
        const bi = Math.round(segs[0].t0 / 2);
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 8));
        inFlight--;
        return { width: 2, height: 2, rgba: new Uint8ClampedArray([bi & 255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]) };
      }
    },
    specCache,
    cacheLimit,
    isPlaying: () => true,
    patchBandImage: () => {},
    encodePngAsync: async (_w, _h, rgba) => `data:image/png;base64,b-${rgba[0]}`,
    yieldToEventLoop: async (playing) => {
      yieldPlayingFlags.push(playing);
      await new Promise((r) => setTimeout(r, 0));
    },
    hardwareConcurrency: 8
  });

  // Render lookahead window during playback
  const playbackJobs = [];
  for (let bi = targetWithLookahead.start; bi <= targetWithLookahead.end; bi++) {
    playbackJobs.push({ band: bands[bi], key: `k-${bi}`, bandDpr: 2 });
  }
  await scheduler.setWindow(playbackJobs, { cacheLimit });
  assert.equal(maxInFlight, 2, 'playback mode must cap scheduler concurrency at 2');
  assert.ok(yieldPlayingFlags.length >= 1 && yieldPlayingFlags.every(Boolean));
  assert.equal(specCache.has('k-21'), true, 'playback lookahead band +1 must be cached');
  assert.equal(specCache.has('k-22'), true, 'playback lookahead band +2 must be cached');

  // Scroll across 80 bands and verify LRU cap stays strictly bounded at 48
  for (let start = 30; start < 110; start += 10) {
    const stepJobs = Array.from({ length: 10 }, (_, i) => ({
      band: bands[start + i],
      key: `k-${start + i}`,
      bandDpr: 2
    }));
    await scheduler.setWindow(stepJobs, { cacheLimit });
    assert.ok(
      specCache.size <= cacheLimit,
      `specCache.size (${specCache.size}) must stay <= viewport-proportional cacheLimit (${cacheLimit})`
    );
  }
  assert.equal(specCache.size, cacheLimit);
  scheduler.dispose();
});
