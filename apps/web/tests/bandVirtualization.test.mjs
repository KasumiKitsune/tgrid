import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { computeLayout } from '../src/layout/computeLayout.ts';
import {
  DEFAULT_BAND_OVERSCAN_PX,
  computeVisibleBandRange,
  renderScoreSvg,
  syncScoreSvgBandWindow
} from '../src/render/renderScoreSvg.ts';
import { createDefaultStyleDocument } from '../src/style/palettes.ts';
import { WARM_PALETTE } from '../src/layout/legendCore.ts';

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
}

function withFakeSvgDocument(fn) {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElementNS(_ns, tag) {
      return new FakeSvgElement(tag);
    },
    createElement() {
      return { getContext: () => null };
    }
  };
  try {
    return fn();
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
}

function countAllNodes(root) {
  let count = 1;
  for (const child of root.children) {
    count += countAllNodes(child);
  }
  return count;
}

function collectNodes(root, predicate, out = []) {
  if (predicate(root)) out.push(root);
  for (const child of root.children) {
    collectNodes(child, predicate, out);
  }
  return out;
}

function serializeSvgTree(node) {
  const attrs = Array.from(node.attributes.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => ` ${k}="${v}"`)
    .join('');
  if (node.children.length === 0 && !node.textContent) {
    return `<${node.tagName}${attrs}/>`;
  }
  const inner = node.children.map(serializeSvgTree).join('') + (node.textContent || '');
  return `<${node.tagName}${attrs}>${inner}</${node.tagName}>`;
}

function createFakeAudioBuffer(length, sampleRate) {
  const ch0 = new Float32Array(length);
  return {
    numberOfChannels: 1,
    length,
    sampleRate,
    duration: length / sampleRate,
    getChannelData(c) {
      if (c !== 0) throw new RangeError('channel out of bounds');
      return ch0;
    }
  };
}

function makeLargeStyledTextGrid(tiersCount, intervalsPerTier) {
  const step = 0.25;
  const totalDur = intervalsPerTier * step;
  const tiers = [];
  for (let t = 0; t < tiersCount; t++) {
    const intervals = [];
    for (let i = 0; i < intervalsPerTier; i++) {
      intervals.push({
        xmin: Number((i * step).toFixed(4)),
        xmax: Number(((i + 1) * step).toFixed(4)),
        text: i % 5 === 0 ? '' : `seg_${t}_${i}`
      });
    }
    tiers.push({
      name: t === 0 ? 'words' : `phones_${t}`,
      kind: 'intervalTier',
      xmin: 0,
      xmax: totalDur,
      intervals,
      points: []
    });
  }
  return { xmin: 0, xmax: totalDur, tiers };
}

function makeExportCtx() {
  return {
    palette: WARM_PALETTE,
    transparentBg: false,
    fontFamily: 'sans-serif',
    fontScale: 1,
    strokeScale: 1,
    trigraphMode: 'ipa-only',
    hideMetaSymbols: false,
    hideStretchCues: false,
    legendMode: 'off',
    legendLang: 'en',
    showCaption: false,
    captionTitle: '',
    captionTimeText: '',
    showLinearScaleBar: false,
    semanticGroups: true,
    sanitizeId: (s) => s,
    computeScaleBar: () => null,
    specStrategy: 'raster-png',
    specOpacity: 1,
    pitchOpacity: 0.65,
    formantOpacity: 0,
    bandSpecResults: new Map()
  };
}

test('computeVisibleBandRange returns exact intersecting range with overscan and handles edge cases', () => {
  assert.equal(computeVisibleBandRange([], 0, 900, 400), null);

  const tg = makeLargeStyledTextGrid(2, 400);
  const layout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 960,
    isInteractive: true,
    mode: 'edit'
  });
  assert.ok(layout.bands.length >= 20, `expected >= 20 bands, got ${layout.bands.length}`);

  const topRange = computeVisibleBandRange(layout.bands, 0, 900, DEFAULT_BAND_OVERSCAN_PX);
  assert.ok(topRange);
  assert.equal(topRange.start, 0);
  assert.ok(topRange.end < layout.bands.length - 1, 'top viewport should not include all bands');

  const midBand = layout.bands[Math.floor(layout.bands.length / 2)];
  const midRange = computeVisibleBandRange(
    layout.bands,
    midBand.linearY,
    midBand.linearY + 900,
    300
  );
  assert.ok(midRange);
  assert.ok(midRange.start > 0);
  assert.ok(midRange.start <= midBand.bandIndex && midBand.bandIndex <= midRange.end);
  assert.ok(midRange.end < layout.bands.length - 1);

  // Past document bottom clamps to last band
  const pastBottom = computeVisibleBandRange(
    layout.bands,
    layout.height + 5000,
    layout.height + 5900,
    100
  );
  assert.deepEqual(pastBottom, {
    start: layout.bands.length - 1,
    end: layout.bands.length - 1
  });
});

test('screen mode mounts only viewport+overscan bands, keeps persistent scaffold, and exportCtx bypasses virtualization', () => {
  const tg = makeLargeStyledTextGrid(2, 500);
  const styleDoc = createDefaultStyleDocument();
  const layout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 960,
    isInteractive: true,
    mode: 'edit'
  });
  assert.ok(layout.bands.length >= 25, `expected >= 25 bands, got ${layout.bands.length}`);

  withFakeSvgDocument(() => {
    const svg = new FakeSvgElement('svg');
    const windowRange = computeVisibleBandRange(layout.bands, 0, 900, 360);
    assert.ok(windowRange);

    const firstRes = renderScoreSvg(svg, {
      tg,
      layout,
      hasAudio: false,
      audioBuffer: null,
      audioOffset: 0,
      analysis: null,
      maxFreq: 5000,
      mode: 'edit',
      selection: null,
      playRange: null,
      currentTime: 0,
      showPlayhead: false,
      dragPreview: null,
      styleDoc,
      visibleBandRange: windowRange
    });

    // Root SVG preserves full document dimensions regardless of mounted band window
    assert.equal(svg.getAttribute('width'), String(layout.width));
    assert.equal(svg.getAttribute('height'), String(Math.ceil(layout.height)));
    assert.equal(svg.getAttribute('viewBox'), `0 0 ${layout.width} ${Math.ceil(layout.height)}`);

    const graphicRoot = svg.children.find((c) => c.getAttribute('id') === 'pure-graphic');
    const interactiveLayer = svg.children.find((c) => c.getAttribute('id') === 'interactive-layer');
    const hoverLayer = interactiveLayer?.children.find((c) => c.getAttribute('id') === 'hover-guide-layer');
    const styleLegend = svg.children.find((c) => c.getAttribute('id') === 'style-legend-preview');
    assert.ok(graphicRoot, 'expected #pure-graphic in screen scaffold');
    assert.ok(interactiveLayer, 'expected #interactive-layer in screen scaffold');
    assert.ok(hoverLayer, 'expected #hover-guide-layer in screen scaffold');
    assert.ok(styleLegend, 'expected #style-legend-preview in screen scaffold');

    const expectedCount = windowRange.end - windowRange.start + 1;
    assert.equal(graphicRoot.children.length, expectedCount);
    assert.equal(firstRes.mountedBands.length, expectedCount);
    assert.ok(expectedCount < layout.bands.length, 'virtualized screen mode must mount fewer than total bands');

    // Second screen render reuses the exact same scaffold elements instead of clearing svg
    renderScoreSvg(svg, {
      tg,
      layout,
      hasAudio: false,
      audioBuffer: null,
      audioOffset: 0,
      analysis: null,
      maxFreq: 5000,
      mode: 'edit',
      selection: null,
      playRange: null,
      currentTime: 0,
      showPlayhead: false,
      dragPreview: null,
      styleDoc,
      visibleBandRange: windowRange
    });
    assert.equal(
      svg.children.find((c) => c.getAttribute('id') === 'pure-graphic'),
      graphicRoot,
      'expected #pure-graphic scaffold element to persist across screen re-renders'
    );
    assert.equal(
      svg.children.find((c) => c.getAttribute('id') === 'interactive-layer'),
      interactiveLayer,
      'expected #interactive-layer scaffold element to persist across screen re-renders'
    );

    // Export mode MUST bypass visibleBandRange and match full export byte-for-byte
    const expSvgWithRange = new FakeSvgElement('svg');
    const expSvgFull = new FakeSvgElement('svg');
    const exportCtx = makeExportCtx();

    renderScoreSvg(expSvgWithRange, {
      tg,
      layout,
      hasAudio: false,
      audioBuffer: null,
      audioOffset: 0,
      analysis: null,
      maxFreq: 5000,
      mode: 'read',
      selection: null,
      playRange: null,
      currentTime: 0,
      showPlayhead: false,
      dragPreview: null,
      styleDoc,
      exportCtx,
      visibleBandRange: windowRange
    });
    renderScoreSvg(expSvgFull, {
      tg,
      layout,
      hasAudio: false,
      audioBuffer: null,
      audioOffset: 0,
      analysis: null,
      maxFreq: 5000,
      mode: 'read',
      selection: null,
      playRange: null,
      currentTime: 0,
      showPlayhead: false,
      dragPreview: null,
      styleDoc,
      exportCtx
    });

    const expContent = expSvgWithRange.children.find((c) => c.getAttribute('id') === 'score-content');
    assert.equal(
      expContent.children.length,
      layout.bands.length,
      'exportCtx must bypass virtualization and mount every band'
    );
    assert.equal(
      serializeSvgTree(expSvgWithRange),
      serializeSvgTree(expSvgFull),
      'export SVG output must be byte-for-byte identical regardless of visibleBandRange'
    );
  });
});

test('syncScoreSvgBandWindow mounts/unmounts bands incrementally, cleans up clipPaths, and hydrates cached spectrograms', () => {
  const tg = makeLargeStyledTextGrid(1, 240);
  const audioBuffer = createFakeAudioBuffer(Math.ceil(tg.xmax * 16000), 16000);
  const layout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 960,
    hasAudio: true,
    audioBuffer,
    audioOffset: 0,
    showSpectrogram: true,
    scaleMode: 'linear',
    isInteractive: true,
    mode: 'edit'
  });
  assert.ok(layout.bands.length >= 12, `expected >= 12 bands, got ${layout.bands.length}`);

  const analysis = {
    sessionId: 42,
    sampleRate: 16000,
    duration: tg.xmax,
    f0Floor: 65,
    f0Ceil: 400,
    pitchTrack: [],
    formantTrack: []
  };

  withFakeSvgDocument(() => {
    const svg = new FakeSvgElement('svg');
    const initialRange = { start: 0, end: 3 };
    const initialUrls = new Map([[0, 'blob:spec-0'], [2, 'blob:spec-2']]);

    const initRes = renderScoreSvg(svg, {
      tg,
      layout,
      hasAudio: true,
      audioBuffer,
      audioOffset: 0,
      analysis,
      maxFreq: 5000,
      mode: 'edit',
      selection: null,
      playRange: null,
      currentTime: 0,
      showPlayhead: false,
      dragPreview: null,
      screenSpecUrls: initialUrls,
      visibleBandRange: initialRange
    });

    const defs = svg.children.find((c) => c.tagName === 'defs');
    const graphicRoot = svg.children.find((c) => c.getAttribute('id') === 'pure-graphic');
    assert.equal(graphicRoot.children.length, 4);
    assert.equal(initRes.mountedSpecImages.size, 4);
    assert.equal(initRes.mountedSpecImages.get(0).getAttribute('href'), 'blob:spec-0');
    assert.equal(initRes.mountedSpecImages.get(1).getAttribute('visibility'), 'hidden');
    const clipCountAtInit = collectNodes(defs, (n) => n.tagName === 'clipPath').length;

    // Keep reference to band 2 DOM node to verify it is NOT rebuilt on overlapping scroll
    const band2Node = graphicRoot.children.find((c) => c.getAttribute('data-band') === '2');
    assert.ok(band2Node);

    // Scroll to [2, 6]: bands 0,1 unmount; band 2,3 stay; bands 4,5,6 mount
    const scrollUrls = new Map([[4, 'blob:spec-4'], [6, 'blob:spec-6']]);
    const step1 = syncScoreSvgBandWindow(svg, { start: 2, end: 6 }, scrollUrls);
    assert.deepEqual(step1.unmountedBands.sort((a, b) => a - b), [0, 1]);
    assert.deepEqual(step1.mountedBands, [4, 5, 6]);
    assert.equal(graphicRoot.children.length, 5);
    assert.equal(
      graphicRoot.children.find((c) => c.getAttribute('data-band') === '2'),
      band2Node,
      'overlapping band 2 must remain mounted without rebuild'
    );
    assert.equal(step1.mountedSpecImages.get(4).getAttribute('href'), 'blob:spec-4');
    assert.equal(step1.mountedSpecImages.get(5).getAttribute('visibility'), 'hidden');

    // Verify no leaked clipPaths for unmounted bands 0 and 1
    const clipIdsAfterStep1 = new Set(
      collectNodes(defs, (n) => n.tagName === 'clipPath').map((n) => n.getAttribute('id'))
    );
    assert.equal(clipIdsAfterStep1.has('spec-clip-0'), false, 'spec-clip-0 must be removed on unmount');
    assert.equal(clipIdsAfterStep1.has('spec-clip-1'), false, 'spec-clip-1 must be removed on unmount');
    assert.equal(clipIdsAfterStep1.has('spec-clip-4'), true, 'spec-clip-4 must be mounted');
    for (const id of clipIdsAfterStep1) {
      assert.ok(
        !id.startsWith('ivc-0-') && !id.startsWith('ivc-1-'),
        `unexpected leaked interval clipPath ${id}`
      );
    }

    // Scroll far away and back to [0, 3]: <defs> clipPath count must not grow unboundedly
    syncScoreSvgBandWindow(svg, { start: 7, end: 11 });
    syncScoreSvgBandWindow(svg, { start: 0, end: 3 });
    const clipCountAfterRoundTrip = collectNodes(defs, (n) => n.tagName === 'clipPath').length;
    assert.equal(
      clipCountAfterRoundTrip,
      clipCountAtInit,
      'clipPath count in <defs> must return to baseline after scrolling back'
    );
  });
});

test('2x2000 styled TextGrid achieves >= 80% reduction in screen render time and mounted SVG node count', () => {
  const tg = makeLargeStyledTextGrid(2, 2000);
  const styleDoc = createDefaultStyleDocument();
  const layout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 960,
    isInteractive: true,
    mode: 'edit'
  });
  assert.ok(layout.bands.length >= 100, `expected >= 100 bands for 2x2000, got ${layout.bands.length}`);

  const windowRange = computeVisibleBandRange(layout.bands, 0, 900, DEFAULT_BAND_OVERSCAN_PX);
  assert.ok(windowRange);

  withFakeSvgDocument(() => {
    const fullSvg = new FakeSvgElement('svg');
    const virtSvg = new FakeSvgElement('svg');

    // Warm up JIT once
    renderScoreSvg(virtSvg, {
      tg,
      layout,
      hasAudio: false,
      audioBuffer: null,
      audioOffset: 0,
      analysis: null,
      maxFreq: 5000,
      mode: 'edit',
      selection: null,
      playRange: null,
      currentTime: 0,
      showPlayhead: false,
      dragPreview: null,
      styleDoc,
      visibleBandRange: windowRange
    });

    const tFull0 = performance.now();
    renderScoreSvg(fullSvg, {
      tg,
      layout,
      hasAudio: false,
      audioBuffer: null,
      audioOffset: 0,
      analysis: null,
      maxFreq: 5000,
      mode: 'edit',
      selection: null,
      playRange: null,
      currentTime: 0,
      showPlayhead: false,
      dragPreview: null,
      styleDoc
    });
    const fullMs = performance.now() - tFull0;
    const fullNodes = countAllNodes(fullSvg);

    const tVirt0 = performance.now();
    renderScoreSvg(virtSvg, {
      tg,
      layout,
      hasAudio: false,
      audioBuffer: null,
      audioOffset: 0,
      analysis: null,
      maxFreq: 5000,
      mode: 'edit',
      selection: null,
      playRange: null,
      currentTime: 0,
      showPlayhead: false,
      dragPreview: null,
      styleDoc,
      visibleBandRange: windowRange
    });
    const virtMs = performance.now() - tVirt0;
    const virtNodes = countAllNodes(virtSvg);

    const timeReduction = 1 - virtMs / Math.max(0.001, fullMs);
    const nodeReduction = 1 - virtNodes / Math.max(1, fullNodes);

    assert.ok(
      nodeReduction >= 0.8,
      `expected >= 80% node reduction, got ${(nodeReduction * 100).toFixed(1)}% (${fullNodes} -> ${virtNodes})`
    );
    assert.ok(
      timeReduction >= 0.8,
      `expected >= 80% render time reduction, got ${(timeReduction * 100).toFixed(1)}% (${fullMs.toFixed(2)}ms -> ${virtMs.toFixed(2)}ms)`
    );
    assert.ok(virtNodes < 8000, `expected < 8000 live SVG nodes, got ${virtNodes}`);
  });
});

test('zoom levels 0.25..3.0 keep visible bands mounted with zero blank canvas', () => {
  const tg = makeLargeStyledTextGrid(2, 160);
  const styleDoc = createDefaultStyleDocument();
  const layout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 960,
    isInteractive: true,
    mode: 'edit'
  });
  assert.ok(layout.bands.length >= 6, `expected >= 6 bands, got ${layout.bands.length}`);

  const viewportH = 700;
  const zoomLevels = [0.25, 0.5, 1.0, 2.0, 3.0];

  withFakeSvgDocument(() => {
    const svg = new FakeSvgElement('svg');
    let prevMountedCount = Infinity;

    const initialRange = computeVisibleBandRange(layout.bands, 0, viewportH / 1.0, DEFAULT_BAND_OVERSCAN_PX);
    assert.ok(initialRange);
    renderScoreSvg(svg, {
      tg,
      layout,
      hasAudio: false,
      audioBuffer: null,
      audioOffset: 0,
      analysis: null,
      maxFreq: 5000,
      mode: 'edit',
      selection: null,
      playRange: null,
      currentTime: 0,
      showPlayhead: false,
      dragPreview: null,
      styleDoc,
      visibleBandRange: initialRange
    });

    for (const zoom of zoomLevels) {
      const range = computeVisibleBandRange(layout.bands, 0, viewportH / zoom, DEFAULT_BAND_OVERSCAN_PX);
      assert.ok(range, `expected non-null band range at zoom=${zoom}`);
      assert.ok(range.end >= range.start, `expected non-empty band range at zoom=${zoom}`);

      syncScoreSvgBandWindow(svg, range);
      const pureGraphic = collectNodes(svg, (n) => n.getAttribute('id') === 'pure-graphic')[0];
      assert.ok(pureGraphic, 'expected #pure-graphic container');
      const mountedBands = pureGraphic.children.filter(
        (n) => n.tagName === 'g' && n.getAttribute('data-band') !== null
      );
      const expectedCount = range.end - range.start + 1;
      assert.equal(mountedBands.length, expectedCount, `mounted band count mismatch at zoom=${zoom}`);
      assert.ok(mountedBands.length > 0, `canvas must never be blank at zoom=${zoom}`);
      // As zoom increases from 0.25 -> 3.0, visible span shrinks monotonically
      assert.ok(
        mountedBands.length <= prevMountedCount,
        `expected monotonic visible count as zoom rises (zoom=${zoom}, ${mountedBands.length} > ${prevMountedCount})`
      );
      prevMountedCount = mountedBands.length;
    }

    // Zooming back out from 3.0 -> 0.5 must immediately remount all newly visible bands
    const zoomedOutRange = computeVisibleBandRange(layout.bands, 0, viewportH / 0.5, DEFAULT_BAND_OVERSCAN_PX);
    assert.ok(zoomedOutRange);
    syncScoreSvgBandWindow(svg, zoomedOutRange);
    const pureGraphic = collectNodes(svg, (n) => n.getAttribute('id') === 'pure-graphic')[0];
    const zoomedOutMounted = pureGraphic.children.filter(
      (n) => n.tagName === 'g' && n.getAttribute('data-band') !== null
    );
    assert.equal(zoomedOutMounted.length, zoomedOutRange.end - zoomedOutRange.start + 1);
    assert.ok(zoomedOutMounted.length >= prevMountedCount);
  });
});

test('ScoreStage keeps #sheet mounted across zoom and uses crisp CSS zoom (no transform: scale blur)', () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const scoreStagePath = path.resolve(testDir, '../src/components/ScoreStage.tsx');
  const src = fs.readFileSync(scoreStagePath, 'utf8');

  assert.equal(
    src.includes('sheet-zoom-sizer'),
    false,
    'ScoreStage must not conditionally wrap #sheet in .sheet-zoom-sizer (unmounts #score-svg across 100%)'
  );
  assert.match(
    src,
    /id="sheet"[\s\S]{0,220}style=\{isScaled \? \{ zoom: sheetScale \} : undefined\}/,
    'ScoreStage #sheet must use native CSS zoom for crisp vector SVG scaling'
  );
  assert.equal(
    /transform:\s*`scale\(\$\{sheetScale\}\)`/.test(src),
    false,
    'ScoreStage #sheet must not use CSS transform: scale() with GPU bitmap upscaling'
  );
  assert.equal(
    /id="sheet"[\s\S]{0,260}willChange:\s*'transform'/.test(src),
    false,
    'ScoreStage #sheet must not set willChange: transform'
  );
});

test('screen scaffold mounts #drag-preview-layer after #selection-playhead-layer and ScoreStage wires scroll overlay/demand refreshes', () => {
  const tg = makeLargeStyledTextGrid(2, 200);
  const styleDoc = createDefaultStyleDocument();
  const layout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 960,
    isInteractive: true,
    mode: 'edit'
  });
  const windowRange = computeVisibleBandRange(layout.bands, 0, 900, 360);
  assert.ok(windowRange);

  withFakeSvgDocument(() => {
    const svg = new FakeSvgElement('svg');
    const band0 = layout.bands[0];
    renderScoreSvg(svg, {
      tg,
      layout,
      hasAudio: false,
      audioBuffer: null,
      audioOffset: 0,
      analysis: null,
      maxFreq: 5000,
      mode: 'edit',
      selection: { kind: 'interval', tierIndex: 0, itemIndex: 0 },
      playRange: null,
      currentTime: 0,
      showPlayhead: false,
      dragPreview: {
        bandIndex: 0,
        tierIndex: 0,
        x: band0.originX + 40,
        linearX: band0.originX + 40,
        y0: band0.tiersTopY,
        y1: band0.tiersBottomY,
        snapX: null,
        snapLabel: '',
        time: band0.startT + 0.1
      },
      styleDoc,
      visibleBandRange: windowRange
    });

    const interactiveLayer = svg.children.find((c) => c.getAttribute('id') === 'interactive-layer');
    assert.ok(interactiveLayer);
    const layerIds = interactiveLayer.children.map((c) => c.getAttribute('id'));
    assert.deepEqual(
      layerIds,
      ['hover-guide-layer', 'selection-playhead-layer', 'drag-preview-layer'],
      'z-order inside #interactive-layer must be hover-guide-layer < selection-playhead-layer < drag-preview-layer'
    );

    const selLayer = interactiveLayer.children[1];
    const dragLayer = interactiveLayer.children[2];
    assert.ok(selLayer.children.length > 0, 'expected primary selection rendered in #selection-playhead-layer');
    assert.ok(dragLayer.children.length > 0, 'expected dragPreview rendered in #drag-preview-layer');
  });

  // Structural check on ScoreStage.tsx wiring
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const scoreStagePath = path.resolve(testDir, '../src/components/ScoreStage.tsx');
  const src = fs.readFileSync(scoreStagePath, 'utf8');
  assert.match(
    src,
    /const setDragPreview = useCallback\([\s\S]{0,300}flushDragPreviewOverlayRef\.current\(\)/,
    'setDragPreview must flush only #drag-preview-layer'
  );
  assert.match(
    src,
    /const setIntervalDragPreview = useCallback\([\s\S]{0,300}flushDragPreviewOverlayRef\.current\(\)/,
    'setIntervalDragPreview must flush only #drag-preview-layer'
  );
  assert.match(
    src,
    /const syncVisibleBandsNow = useCallback\([\s\S]{0,1200}flushInteractiveOverlayRef\.current\(\)[\s\S]{0,120}requestSpectrogramWindowRef\.current\(\)/,
    'syncVisibleBandsNow must refresh interactive overlay and spectrogram demand on visible band range change'
  );
});
