import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeLayout,
  computeSmartMixedTierScales,
  getTierScaleInBand,
  timeFromTierX,
  xForTierTime
} from '../src/layout/computeLayout.ts';
import { extractRuleFeatureTrack } from '../src/audio/vadPostprocess.ts';
import {
  renderVadPreviewOverlay,
  renderVadPreviewOverlayAllBands
} from '../src/render/renderVadOverlay.ts';

class FakeSvgElement {
  constructor(tag) {
    this.tagName = tag;
    this.attributes = new Map();
    this.children = [];
    this.textContent = '';
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }
}

function withFakeSvgDocument(fn) {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElementNS(_ns, tag) {
      return new FakeSvgElement(tag);
    }
  };
  try {
    return fn();
  } finally {
    if (prevDoc === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDoc;
    }
  }
}

function collectNodes(root, predicate, out = []) {
  for (const child of root.children) {
    if (predicate(child)) out.push(child);
    collectNodes(child, predicate, out);
  }
  return out;
}

function makeIntervalTier(name, intervals, xmin = 0, xmax = 2.0) {
  return {
    name,
    kind: 'intervalTier',
    xmin,
    xmax,
    intervals,
    points: []
  };
}

function makeTextTier(name, points, xmin = 0, xmax = 2.0) {
  return {
    name,
    kind: 'textTier',
    xmin,
    xmax,
    intervals: [],
    points
  };
}

function makeThreeTierTextGrid() {
  return {
    xmin: 0,
    xmax: 2.0,
    tiers: [
      makeIntervalTier('words', [
        { xmin: 0.0, xmax: 0.6, text: 'alpha' },
        { xmin: 0.6, xmax: 1.4, text: 'beta' },
        { xmin: 1.4, xmax: 2.0, text: '' }
      ]),
      makeIntervalTier('phones', [
        { xmin: 0.0, xmax: 0.15, text: 'a' },
        { xmin: 0.15, xmax: 0.6, text: 'lfa' },
        { xmin: 0.6, xmax: 0.9, text: 'be' },
        { xmin: 0.9, xmax: 1.4, text: 'ta' },
        { xmin: 1.4, xmax: 2.0, text: '' }
      ]),
      makeTextTier('events', [
        { number: 0.15, mark: 'onset' },
        { number: 0.9, mark: 'release' }
      ])
    ]
  };
}

function makeSampleVadState(overrides = {}) {
  return {
    active: true,
    segments: [
      { index: 0, start: 0.68, end: 1.05, excluded: false },
      { index: 1, start: 1.12, end: 1.32, excluded: true }
    ],
    activeSegmentIndex: 0,
    hoveredSegmentIndex: null,
    scope: { start: 0.6, end: 1.4, isPartial: true },
    targetTierIndex: 1,
    showProbabilityCurve: true,
    probCurve: new Uint8Array(200).fill(180),
    probHopMs: 10,
    probOriginSec: 0,
    audioOffset: 0,
    highProbTh: 0.5,
    lowProbTh: 0.25,
    ...overrides
  };
}

test('partial-scope VAD overlay does not crash when a non-target tier is hidden', () => {
  const tg = makeThreeTierTextGrid();
  const layout = computeLayout(tg, {
    wrapMode: 'single',
    targetWidth: 960,
    hasAudio: true,
    showSpectrogram: true,
    scaleMode: 'elastic',
    hiddenTierIndices: [0]
  });

  assert.equal(layout.bands[0].tiersLayout[0], undefined);
  assert.ok(layout.bands[0].tiersLayout[1]);
  assert.ok(layout.bands[0].tiersLayout[2]);

  withFakeSvgDocument(() => {
    const layer = new FakeSvgElement('g');
    assert.doesNotThrow(() => {
      renderVadPreviewOverlayAllBands(layer, layout, makeSampleVadState({ targetTierIndex: 1 }));
    });

    const segRects = collectNodes(
      layer,
      (n) => n.tagName === 'rect' && n.getAttribute('data-vad-seg-index') !== null
    );
    assert.equal(segRects.length, 2);

    const tl1 = layout.bands[0].tiersLayout[1];
    assert.ok(tl1);
    const targetFillRects = collectNodes(
      layer,
      (n) =>
        n.tagName === 'rect' &&
        n.getAttribute('fill') === '#0D9488' &&
        Math.abs(Number(n.getAttribute('y')) - (tl1.y + 0.5)) < 1e-6
    );
    assert.equal(targetFillRects.length, 1);
  });
});

test('partial-scope VAD overlay remains safe when the target tier itself is hidden', () => {
  const tg = makeThreeTierTextGrid();
  const layout = computeLayout(tg, {
    wrapMode: 'single',
    targetWidth: 960,
    hasAudio: true,
    showSpectrogram: true,
    scaleMode: 'elastic',
    hiddenTierIndices: [1]
  });

  assert.equal(layout.bands[0].tiersLayout[1], undefined);

  withFakeSvgDocument(() => {
    const layer = new FakeSvgElement('g');
    assert.doesNotThrow(() => {
      renderVadPreviewOverlayAllBands(layer, layout, makeSampleVadState({ targetTierIndex: 1 }));
    });

    const dashedLines = collectNodes(
      layer,
      (n) =>
        n.tagName === 'line' &&
        n.getAttribute('stroke') === '#0D9488' &&
        n.getAttribute('stroke-dasharray') === '3 2.5'
    );
    assert.equal(dashedLines.length, 4);
  });
});

test('new-tier VAD overlay with hidden tier 0 uses first visible tier for neck bridge', () => {
  const tg = makeThreeTierTextGrid();
  const layout = computeLayout(tg, {
    wrapMode: 'single',
    targetWidth: 960,
    hasAudio: true,
    showSpectrogram: true,
    scaleMode: 'elastic',
    hiddenTierIndices: [0]
  });

  const band = layout.bands[0];
  assert.equal(band.tiersLayout[0], undefined);
  assert.equal(band.displayOrder[0], 1);

  withFakeSvgDocument(() => {
    const layer = new FakeSvgElement('g');
    assert.doesNotThrow(() => {
      renderVadPreviewOverlayAllBands(
        layer,
        layout,
        makeSampleVadState({ targetTierIndex: null })
      );
    });

    const neckPolys = collectNodes(layer, (n) => n.tagName === 'polygon');
    assert.equal(neckPolys.length, 1);
    const pts = neckPolys[0].getAttribute('points') || '';
    const expectedBotX0 = xForTierTime(band, 1, 0.68);
    const expectedBotX1 = xForTierTime(band, 1, 1.05);
    assert.ok(pts.includes(`${expectedBotX1},${band.neckBotY}`));
    assert.ok(pts.includes(`${expectedBotX0},${band.neckBotY}`));
  });
});

test('all tiers hidden and zero-tier documents stay safe across layout, coord helpers, and VAD overlay', () => {
  const tg = makeThreeTierTextGrid();

  const allHiddenLayout = computeLayout(tg, {
    wrapMode: 'single',
    targetWidth: 960,
    hasAudio: true,
    scaleMode: 'mixed',
    tierScaleOverrides: { words: 'linear', phones: 'elastic', events: 'linear' },
    hiddenTierIndices: [0, 1, 2]
  });
  assert.equal(allHiddenLayout.bands[0].displayOrder.length, 3);

  const smartAllHidden = computeSmartMixedTierScales(tg, { hiddenTierIndices: [0, 1, 2] });
  assert.equal(Object.keys(smartAllHidden).length, 3);

  const emptyTg = { xmin: 0, xmax: 2.0, tiers: [] };
  const emptyLayout = computeLayout(emptyTg, {
    wrapMode: 'single',
    targetWidth: 960,
    hasAudio: true,
    scaleMode: 'mixed'
  });
  assert.equal(emptyLayout.bands[0].displayOrder.length, 0);
  assert.equal(emptyLayout.bands[0].tiersLayout.length, 0);
  assert.equal(getTierScaleInBand(emptyLayout.bands[0], 0), 'elastic');
  assert.ok(Number.isFinite(xForTierTime(emptyLayout.bands[0], 0, 0.5)));
  assert.ok(Number.isFinite(timeFromTierX(emptyLayout.bands[0], 0, emptyLayout.bands[0].originX + 40)));
  assert.deepEqual(computeSmartMixedTierScales(emptyTg), {});

  withFakeSvgDocument(() => {
    const layer = new FakeSvgElement('g');
    assert.doesNotThrow(() => {
      renderVadPreviewOverlayAllBands(layer, emptyLayout, makeSampleVadState({ targetTierIndex: 0 }));
    });

    const syntheticBand = {
      ...emptyLayout.bands[0],
      tiersLayout: new Array(3),
      displayOrder: []
    };
    const layer2 = new FakeSvgElement('g');
    assert.doesNotThrow(() => {
      renderVadPreviewOverlay(
        layer2,
        syntheticBand,
        emptyLayout,
        makeSampleVadState({ targetTierIndex: 1 })
      );
    });
  });
});

test('mixed-scale layout with hidden tiers keeps xForTierTime/timeFromTierX and partial VAD overlay valid', () => {
  const tg = makeThreeTierTextGrid();
  const overrides = { words: 'linear', phones: 'elastic', events: 'linear' };

  for (const hidden of [[0], [1], [2], [0, 2]]) {
    const layout = computeLayout(tg, {
      wrapMode: 'auto',
      targetWidth: 520,
      hasAudio: true,
      showSpectrogram: true,
      scaleMode: 'mixed',
      tierScaleOverrides: overrides,
      hiddenTierIndices: hidden
    });

    assert.ok(layout.bands.length >= 1);
    for (const band of layout.bands) {
      for (let ti = 0; ti < tg.tiers.length; ti++) {
        const scale = getTierScaleInBand(band, ti);
        assert.ok(scale === 'linear' || scale === 'elastic');
        const midT = 0.5 * (band.startT + band.endT);
        const x = xForTierTime(band, ti, midT);
        const roundTripT = timeFromTierX(band, ti, x);
        assert.ok(Number.isFinite(x));
        assert.ok(Number.isFinite(roundTripT));
      }
    }

    withFakeSvgDocument(() => {
      const layer = new FakeSvgElement('g');
      assert.doesNotThrow(() => {
        renderVadPreviewOverlayAllBands(layer, layout, makeSampleVadState({ targetTierIndex: 1 }));
      });
      assert.doesNotThrow(() => {
        renderVadPreviewOverlayAllBands(layer, layout, makeSampleVadState({ targetTierIndex: null }));
      });
    });
  }
});

test('classic rule pNorm probability curve aligns peak x-coordinate to 20ms window center (+5ms over 10ms neural hop)', () => {
  const tg = makeThreeTierTextGrid();
  const layout = computeLayout(tg, {
    wrapMode: 'single',
    targetWidth: 2200, // wide enough that step === 1 (zero bin downsampling)
    hasAudio: true,
    showSpectrogram: false,
    scaleMode: 'linear'
  });
  const band = layout.bands[0];

  const parsePeakXFromStrokePath = (layer) => {
    const strokePaths = collectNodes(
      layer,
      (n) => n.tagName === 'path' && n.getAttribute('fill') === 'none'
    );
    assert.equal(strokePaths.length, 1);
    const d = strokePaths[0].getAttribute('d') || '';
    const coords = d
      .split(' ')
      .map((tok) => tok.replace(/^[ML]/, '').split(',').map(Number));
    let minY = Infinity;
    let peakX = 0;
    for (const [x, y] of coords) {
      if (y < minY) {
        minY = y;
        peakX = x;
      }
    }
    return peakX;
  };

  // Neural curve: peak at frame 50 -> (50 + 0.5) * 0.01 = 0.505s
  const neuralCurve = new Uint8Array(200);
  neuralCurve[50] = 250;

  // Classic rule pNorm from extractRuleFeatureTrack (tagged with 20ms frameMs): peak set at frame 50 -> 50 * 0.01 + 0.010 = 0.510s
  const ruleTrack = extractRuleFeatureTrack(new Float32Array(16000 * 2), 16000, 0, 20, 10);
  ruleTrack.pNorm.fill(0);
  ruleTrack.pNorm[50] = 250;

  withFakeSvgDocument(() => {
    const neuralLayer = new FakeSvgElement('g');
    renderVadPreviewOverlayAllBands(
      neuralLayer,
      layout,
      makeSampleVadState({
        segments: [],
        probCurve: neuralCurve,
        probHopMs: 10
      })
    );
    const neuralPeakX = parsePeakXFromStrokePath(neuralLayer);
    const expectedNeuralX = band.linearXForTime(0.505);
    assert.ok(
      Math.abs(neuralPeakX - expectedNeuralX) <= 0.15,
      `neural peakX=${neuralPeakX}, expected=${expectedNeuralX}`
    );

    const classicLayer = new FakeSvgElement('g');
    renderVadPreviewOverlayAllBands(
      classicLayer,
      layout,
      makeSampleVadState({
        segments: [],
        probCurve: ruleTrack.pNorm,
        probHopMs: 10
      })
    );
    const classicPeakX = parsePeakXFromStrokePath(classicLayer);
    const expectedClassicX = band.linearXForTime(0.510);
    assert.ok(
      Math.abs(classicPeakX - expectedClassicX) <= 0.15,
      `classic peakX=${classicPeakX}, expected=${expectedClassicX}`
    );
    assert.ok(
      classicPeakX > neuralPeakX + 2.0,
      'classic 20ms window center must sit +5ms right of 10ms neural cell center'
    );
  });
});

test('renderVadPreviewOverlay clamps out-of-bounds activeSegmentIndex onto last segment', () => {
  const tg = makeThreeTierTextGrid();
  const layout = computeLayout(tg, {
    wrapMode: 'single',
    targetWidth: 960,
    hasAudio: true,
    scaleMode: 'linear'
  });

  withFakeSvgDocument(() => {
    const layer = new FakeSvgElement('g');
    renderVadPreviewOverlayAllBands(
      layer,
      layout,
      makeSampleVadState({
        segments: [
          { index: 0, start: 0.2, end: 0.5, excluded: false },
          { index: 1, start: 0.8, end: 1.2, excluded: false }
        ],
        activeSegmentIndex: 99
      })
    );
    const selectedRects = collectNodes(
      layer,
      (n) =>
        n.tagName === 'rect' &&
        (n.getAttribute('class') || '').includes('vad-preview-seg is-selected')
    );
    assert.equal(selectedRects.length, 1);
    assert.equal(selectedRects[0].getAttribute('data-vad-seg-index'), '1');
  });
});
