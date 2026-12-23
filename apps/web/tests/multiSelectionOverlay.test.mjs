import test from 'node:test';
import assert from 'node:assert/strict';

import { computeLayout } from '../src/layout/computeLayout.ts';
import {
  renderDragPreviewOverlay,
  renderInteractiveOverlay
} from '../src/render/renderScoreSvg.ts';
import {
  renderVadPreviewOverlay,
  renderVadPreviewOverlayAllBands
} from '../src/render/renderVadOverlay.ts';
import { createDefaultStyleDocument } from '../src/style/palettes.ts';
import { setTierStylePatch } from '../src/style/resolveStyle.ts';

class FakeSvgElement {
  constructor(tag) {
    this.tagName = tag;
    this.attributes = new Map();
    this.children = [];
    this.textContent = '';
  }

  get firstChild() {
    return this.children.length > 0 ? this.children[0] : null;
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
    return child;
  }

  removeChild(child) {
    if (this.children.length > 0 && this.children[this.children.length - 1] === child) {
      this.children.pop();
    } else if (this.children.length > 0 && this.children[0] === child) {
      this.children.shift();
    } else {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
    }
    return child;
  }
}

// O(1) clearing variant for tight benchmark loops without shifting thousands of elements
class FastFakeSvgElement extends FakeSvgElement {
  get firstChild() {
    return this.children.length > 0 ? this.children[this.children.length - 1] : null;
  }
}

function withFakeSvgDocument(fn, ElCtor = FakeSvgElement) {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElementNS(_ns, tag) {
      return new ElCtor(tag);
    },
    createElement() {
      return { getContext: () => null };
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

function serializeLayer(layer) {
  return layer.children.map((node) => ({
    tag: node.tagName,
    attrs: Object.fromEntries([...node.attributes.entries()].sort(([a], [b]) => a.localeCompare(b)))
  }));
}

function makeBaseInput(overrides = {}) {
  return {
    selection: null,
    multiSelection: [],
    playRange: null,
    currentTime: 0,
    showPlayhead: false,
    dragPreview: null,
    intervalDragPreview: null,
    hasAudio: false,
    ...overrides
  };
}

function makeTwoTierTextGrid() {
  return {
    xmin: 0,
    xmax: 4.0,
    tiers: [
      {
        name: 'words',
        kind: 'intervalTier',
        xmin: 0,
        xmax: 4.0,
        intervals: [
          { xmin: 0.0, xmax: 1.0, text: 'one' },
          { xmin: 1.0, xmax: 2.0, text: 'two' },
          { xmin: 2.0, xmax: 3.0, text: 'three' },
          { xmin: 3.0, xmax: 4.0, text: 'four' }
        ],
        points: []
      },
      {
        name: 'phones',
        kind: 'intervalTier',
        xmin: 0,
        xmax: 4.0,
        intervals: [
          { xmin: 0.0, xmax: 0.5, text: 'w' },
          { xmin: 0.5, xmax: 1.0, text: 'a' },
          { xmin: 1.0, xmax: 2.0, text: 't' },
          { xmin: 2.0, xmax: 3.0, text: 's' },
          { xmin: 3.0, xmax: 4.0, text: 'f' }
        ],
        points: []
      }
    ]
  };
}

test('renderInteractiveOverlay preserves exact secondary/primary SVG nodes, layer order, and primary exclusion', () => {
  const tg = makeTwoTierTextGrid();
  const layout = computeLayout(tg, {
    wrapMode: 'single',
    targetWidth: 960,
    hasAudio: false,
    scaleMode: 'elastic'
  });

  const selection = { kind: 'interval', tierIndex: 0, itemIndex: 1 };
  const multiSelection = [
    { tierIndex: 0, itemIndex: 0 },
    { tierIndex: 0, itemIndex: 1 }, // primary
    { tierIndex: 0, itemIndex: 3 },
    { tierIndex: 1, itemIndex: 2 }
  ];

  withFakeSvgDocument(() => {
    const layer = new FakeSvgElement('g');
    renderInteractiveOverlay(
      layer,
      layout,
      makeBaseInput({ selection, multiSelection })
    );

    const nodes = serializeLayer(layer);
    const band = layout.bands[0];
    const tl0 = band.tiersLayout[0];
    const tl1 = band.tiersLayout[1];

    const expectedSecondary = [
      { tl: tl0, origIdx: 0 },
      { tl: tl0, origIdx: 3 },
      { tl: tl1, origIdx: 2 }
    ];

    // First 6 nodes: 3 secondary highlights, each followed by its 4x4 corner dot
    let cursor = 0;
    for (const { tl, origIdx } of expectedSecondary) {
      const vi = tl.visibleIvs.find((v) => v.iv.origIdx === origIdx);
      assert.ok(vi, `expected visible interval origIdx=${origIdx}`);
      const ly = tl.y + (tl.laneOffsets?.[vi.iv.lane] || 0);
      const lh = tl.laneHeights?.[vi.iv.lane] || tl.h;

      assert.deepEqual(nodes[cursor], {
        tag: 'rect',
        attrs: {
          fill: '#2563EB',
          'fill-opacity': '0.11',
          height: String(lh - 1),
          stroke: '#2563EB',
          'stroke-dasharray': '4 2',
          'stroke-width': '1.5',
          width: String(Math.max(1, vi.w - 1)),
          x: String(vi.x0 + 0.5),
          y: String(ly + 0.5)
        }
      });
      cursor++;

      assert.ok(vi.w >= 10);
      assert.deepEqual(nodes[cursor], {
        tag: 'rect',
        attrs: {
          fill: '#2563EB',
          height: '4',
          opacity: '0.85',
          width: '4',
          x: String(vi.x0 + 2),
          y: String(ly + 2)
        }
      });
      cursor++;
    }

    // Primary interval must NOT appear as a secondary dashed highlight
    const primaryVi = tl0.visibleIvs.find((v) => v.iv.origIdx === 1);
    assert.ok(primaryVi);
    const secondaryRectsAtPrimaryX = nodes.filter(
      (n) =>
        n.tag === 'rect' &&
        n.attrs['stroke-dasharray'] === '4 2' &&
        Math.abs(Number(n.attrs.x) - (primaryVi.x0 + 0.5)) < 1e-6 &&
        Math.abs(Number(n.attrs.y) - (tl0.y + 0.5)) < 1e-6
    );
    assert.equal(secondaryRectsAtPrimaryX.length, 0, 'primary interval must be excluded from secondary highlights');

    // Immediately after secondary highlights: primary 5x5 corner dot
    const primaryLy = tl0.y + (tl0.laneOffsets?.[primaryVi.iv.lane] || 0);
    assert.deepEqual(nodes[cursor], {
      tag: 'rect',
      attrs: {
        fill: '#1D4ED8',
        height: '5',
        width: '5',
        x: String(primaryVi.x0 + 2),
        y: String(primaryLy + 2)
      }
    });
    cursor++;

    // Remaining nodes belong to the primary selection overlay (drawn strictly after multi-selection)
    assert.ok(nodes.length > cursor, 'expected primary selection overlay nodes after multi-selection');
    const primaryOverlayRect = nodes
      .slice(cursor)
      .find((n) => n.tag === 'rect' && n.attrs.stroke === '#1D4ED8');
    assert.ok(primaryOverlayRect, 'expected primary selection focus rect after primary corner dot');
  });
});

test('renderInteractiveOverlay highlights intervals clipped across multiple wrapped bands', () => {
  const tg = {
    xmin: 0,
    xmax: 20.0,
    tiers: [
      {
        name: 'phrases',
        kind: 'intervalTier',
        xmin: 0,
        xmax: 20.0,
        intervals: [
          { xmin: 0.0, xmax: 10.0, text: 'long_span_A' },
          { xmin: 10.0, xmax: 20.0, text: 'long_span_B' }
        ],
        points: []
      },
      {
        name: 'beats',
        kind: 'intervalTier',
        xmin: 0,
        xmax: 20.0,
        intervals: Array.from({ length: 40 }, (_, i) => ({
          xmin: i * 0.5,
          xmax: (i + 1) * 0.5,
          text: `b${i}`
        })),
        points: []
      }
    ]
  };

  const layout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 420,
    hasAudio: false,
    scaleMode: 'elastic'
  });

  // Count how many bands contain interval 0 of tier 0
  const bandsWithSpanA = layout.bands.filter((b) =>
    (b.tiersLayout[0]?.visibleIvs || []).some((vi) => vi.iv.origIdx === 0)
  );
  assert.ok(
    bandsWithSpanA.length >= 2,
    `expected long_span_A to span >= 2 bands, got ${bandsWithSpanA.length}`
  );

  withFakeSvgDocument(() => {
    const layer = new FakeSvgElement('g');
    renderInteractiveOverlay(
      layer,
      layout,
      makeBaseInput({
        selection: { kind: 'interval', tierIndex: 1, itemIndex: 0 },
        multiSelection: [
          { tierIndex: 0, itemIndex: 0 }, // secondary, clipped across multiple bands
          { tierIndex: 1, itemIndex: 0 } // primary
        ]
      })
    );

    const secondaryHighlightRects = layer.children.filter(
      (n) =>
        n.tagName === 'rect' &&
        n.getAttribute('stroke') === '#2563EB' &&
        n.getAttribute('stroke-dasharray') === '4 2'
    );
    assert.equal(
      secondaryHighlightRects.length,
      bandsWithSpanA.length,
      'clipped secondary interval must be highlighted in every band where it is visible'
    );
  });
});

test('renderInteractiveOverlay handles custom borders, hidden tiers, deduplication, and primaryInMulti edge cases', () => {
  const tg = makeTwoTierTextGrid();
  let styleDoc = createDefaultStyleDocument('warm-academic');
  styleDoc = setTierStylePatch(styleDoc, 'phones', {
    intervalDefault: {
      swatchId: 's6',
      borderWidth: 2
    }
  });

  // 1. Custom border secondary highlight vs default dashed highlight
  const fullLayout = computeLayout(tg, {
    wrapMode: 'single',
    targetWidth: 960,
    hasAudio: false,
    scaleMode: 'elastic'
  });

  withFakeSvgDocument(() => {
    const layer = new FakeSvgElement('g');
    renderInteractiveOverlay(
      layer,
      fullLayout,
      makeBaseInput({
        tg,
        styleDoc,
        selection: { kind: 'interval', tierIndex: 0, itemIndex: 0 },
        multiSelection: [
          { tierIndex: 0, itemIndex: 0 }, // primary
          { tierIndex: 0, itemIndex: 2 }, // default border
          { tierIndex: 1, itemIndex: 2 } // custom border on tier 1
        ]
      })
    );

    const defaultSecRects = layer.children.filter(
      (n) => n.tagName === 'rect' && n.getAttribute('fill-opacity') === '0.11' && n.getAttribute('stroke') === '#2563EB'
    );
    const customSecTints = layer.children.filter(
      (n) => n.tagName === 'rect' && n.getAttribute('fill-opacity') === '0.08' && n.getAttribute('fill') === '#2563EB'
    );
    assert.equal(defaultSecRects.length, 1);
    assert.equal(customSecTints.length, 1);
  });

  // 2. Hidden tier + out-of-bounds tier + duplicate multiSelection entries
  const hiddenLayout = computeLayout(tg, {
    wrapMode: 'single',
    targetWidth: 960,
    hasAudio: false,
    scaleMode: 'elastic',
    hiddenTierIndices: [0]
  });
  assert.equal(hiddenLayout.bands[0].tiersLayout[0], undefined);

  withFakeSvgDocument(() => {
    const layer = new FakeSvgElement('g');
    assert.doesNotThrow(() => {
      renderInteractiveOverlay(
        layer,
        hiddenLayout,
        makeBaseInput({
          selection: null,
          multiSelection: [
            { tierIndex: 0, itemIndex: 0 }, // hidden tier
            { tierIndex: 99, itemIndex: 0 }, // out-of-bounds tier
            { tierIndex: 1, itemIndex: 2 },
            { tierIndex: 1, itemIndex: 2 }, // duplicate
            { tierIndex: 1, itemIndex: 3 }
          ]
        })
      );
    });

    const secRects = layer.children.filter(
      (n) => n.tagName === 'rect' && n.getAttribute('stroke-dasharray') === '4 2'
    );
    assert.equal(secRects.length, 2, 'duplicate entries must be deduplicated and hidden/missing tiers skipped');

    const primaryDots = layer.children.filter(
      (n) => n.tagName === 'rect' && n.getAttribute('fill') === '#1D4ED8' && n.getAttribute('width') === '5'
    );
    assert.equal(primaryDots.length, 0, 'primaryInMulti must be false when selection is null');
  });

  // 3. Non-interval selection and primary interval outside multiSelection -> primaryInMulti stays false
  withFakeSvgDocument(() => {
    for (const sel of [
      { kind: 'tier', tierIndex: 0 },
      { kind: 'interval', tierIndex: 0, itemIndex: 3 } // not in multiSelection below
    ]) {
      const layer = new FakeSvgElement('g');
      renderInteractiveOverlay(
        layer,
        fullLayout,
        makeBaseInput({
          selection: sel,
          multiSelection: [
            { tierIndex: 0, itemIndex: 0 },
            { tierIndex: 0, itemIndex: 1 }
          ]
        })
      );
      const secRects = layer.children.filter(
        (n) => n.tagName === 'rect' && n.getAttribute('stroke-dasharray') === '4 2'
      );
      assert.equal(secRects.length, 2, 'both multiSelection items must render as secondary');

      const primaryDots = layer.children.filter(
        (n) => n.tagName === 'rect' && n.getAttribute('fill') === '#1D4ED8' && n.getAttribute('width') === '5'
      );
      assert.equal(primaryDots.length, 0, 'no 5x5 primary corner dot when primary is not in multiSelection');
    }
  });
});

test('renderInteractiveOverlay 2x2000 scaling benchmark stays well below O(N*M) baselines at M=500 and M=2000', () => {
  const makeIntervals = (count, dur = 0.25) =>
    Array.from({ length: count }, (_, i) => ({
      xmin: i * dur,
      xmax: (i + 1) * dur,
      text: `w${i}`
    }));

  const tg = {
    xmin: 0,
    xmax: 500,
    tiers: [
      { name: 'words', kind: 'intervalTier', xmin: 0, xmax: 500, intervals: makeIntervals(2000), points: [] },
      { name: 'phones', kind: 'intervalTier', xmin: 0, xmax: 500, intervals: makeIntervals(2000), points: [] }
    ]
  };

  const layout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 960,
    hasAudio: false,
    scaleMode: 'elastic'
  });
  assert.ok(layout.bands.length >= 100, `expected >= 100 wrapped bands, got ${layout.bands.length}`);

  const measureMedianMs = (M) =>
    withFakeSvgDocument(() => {
      const multiSelection = Array.from({ length: M }, (_, i) => ({
        tierIndex: i % 2,
        itemIndex: Math.floor(i / 2)
      }));
      const input = makeBaseInput({
        selection: { kind: 'interval', tierIndex: 0, itemIndex: 0 },
        multiSelection
      });
      const layer = new FastFakeSvgElement('g');

      for (let w = 0; w < 2; w++) renderInteractiveOverlay(layer, layout, input);

      const samples = [];
      for (let r = 0; r < 9; r++) {
        const t0 = performance.now();
        renderInteractiveOverlay(layer, layout, input);
        samples.push(performance.now() - t0);
      }
      samples.sort((a, b) => a - b);

      // Sanity check rendered secondary rect count matches M - 1 (since primary is excluded)
      const secRects = layer.children.filter(
        (n) => n.tagName === 'rect' && n.getAttribute('stroke-dasharray') === '4 2'
      );
      assert.equal(secRects.length, M - 1);

      return samples[Math.floor(samples.length / 2)];
    }, FastFakeSvgElement);

  const med500 = measureMedianMs(500);
  const med2000 = measureMedianMs(2000);

  // Baselines from bench-multiselection-overlay.txt were 28.46ms (M=500) and 116.65ms (M=2000).
  // With tier indexing, M=500 is ~3-4ms and M=2000 is ~8-10ms; use generous CI-safe ceilings that still catch O(N*M).
  assert.ok(
    med500 < 20,
    `expected M=500 median < 20ms (baseline 28.46ms), got ${med500.toFixed(2)}ms`
  );
  assert.ok(
    med2000 < 50,
    `expected M=2000 median < 50ms (baseline 116.65ms), got ${med2000.toFixed(2)}ms`
  );
});

function serializeTree(node) {
  const attrs = [...node.attributes.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}="${v}"`)
    .join(' ');
  const kids = node.children.map(serializeTree).join('');
  return `<${node.tagName}${attrs ? ' ' + attrs : ''}>${kids}${node.textContent || ''}</${node.tagName}>`;
}

function makeMultiBand200Fixture() {
  const makeIntervals = (count, dur = 0.25) =>
    Array.from({ length: count }, (_, i) => ({
      xmin: i * dur,
      xmax: (i + 1) * dur,
      text: `w${i}`
    }));
  const tg = {
    xmin: 0,
    xmax: 500,
    tiers: [
      { name: 'words', kind: 'intervalTier', xmin: 0, xmax: 500, intervals: makeIntervals(2000), points: [] },
      { name: 'phones', kind: 'intervalTier', xmin: 0, xmax: 500, intervals: makeIntervals(2000), points: [] }
    ]
  };
  const layout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 960,
    hasAudio: true,
    showSpectrogram: true,
    scaleMode: 'elastic'
  });
  return { tg, layout };
}

test('renderInteractiveOverlay with visibleBandRange renders only bands in [start, end] and matches full render for visible bands', () => {
  const { layout } = makeMultiBand200Fixture();
  assert.ok(layout.bands.length >= 100, `expected >= 100 bands, got ${layout.bands.length}`);

  const multiSelection = Array.from({ length: 400 }, (_, i) => ({
    tierIndex: i % 2,
    itemIndex: i * 4
  }));
  const visibleBandRange = { start: 10, end: 15 };
  const targetBand = layout.bands[12];
  const offscreenBand = layout.bands[0];

  const baseParams = makeBaseInput({
    selection: { kind: 'interval', tierIndex: 0, itemIndex: targetBand.tiersLayout[0].visibleIvs[0].iv.origIdx },
    multiSelection,
    playRange: { start: offscreenBand.startT, end: layout.bands[25].endT },
    showPlayhead: true,
    currentTime: targetBand.startT + 0.1
  });

  withFakeSvgDocument(() => {
    const fullLayer = new FakeSvgElement('g');
    renderInteractiveOverlay(fullLayer, layout, baseParams);

    const virtLayer = new FakeSvgElement('g');
    renderInteractiveOverlay(virtLayer, layout, {
      ...baseParams,
      visibleBandRange
    });

    assert.ok(virtLayer.children.length > 0, 'virtualized overlay must render visible bands');
    assert.ok(
      virtLayer.children.length < fullLayer.children.length / 4,
      `expected virtualized overlay (${virtLayer.children.length}) to emit far fewer nodes than full render (${fullLayer.children.length})`
    );

    // Every rendered element in virtLayer must fall vertically within bands [10..15]
    const minY = layout.bands[visibleBandRange.start].linearY - 30;
    const maxY = layout.bands[visibleBandRange.end].tiersBottomY + 30;
    for (const node of virtLayer.children) {
      const yAttr = node.getAttribute('y') ?? node.getAttribute('y1');
      if (yAttr !== null) {
        const y = Number(yAttr);
        assert.ok(
          y >= minY && y <= maxY,
          `unexpected offscreen node at y=${y} outside visible band Y range [${minY}, ${maxY}]`
        );
      }
    }

    // Playhead outside visibleBandRange must be omitted
    const playheadOutsideLayer = new FakeSvgElement('g');
    renderInteractiveOverlay(
      playheadOutsideLayer,
      layout,
      makeBaseInput({
        showPlayhead: true,
        currentTime: offscreenBand.startT + 0.1,
        visibleBandRange
      })
    );
    assert.equal(playheadOutsideLayer.children.length, 0, 'playhead in offscreen band must not render');

    // Exact match for a single-band range vs single-band full render
    const singleBand = layout.bands[12];
    const singleRange = { start: 12, end: 12 };
    const singleRangeLayer = new FakeSvgElement('g');
    renderInteractiveOverlay(singleRangeLayer, layout, {
      ...baseParams,
      visibleBandRange: singleRange
    });
    const singleBandLayout = { ...layout, bands: [singleBand] };
    const fullSingleBandLayer = new FakeSvgElement('g');
    renderInteractiveOverlay(fullSingleBandLayer, singleBandLayout, baseParams);
    assert.equal(
      serializeTree(singleRangeLayer),
      serializeTree(fullSingleBandLayer),
      'virtualized single-band overlay must match full-render output identically'
    );
  });
});

test('renderDragPreviewOverlay mutates only #drag-preview-layer without rebuilding #selection-playhead-layer', () => {
  const { layout } = makeMultiBand200Fixture();
  const multiSelection = Array.from({ length: 2000 }, (_, i) => ({
    tierIndex: i % 2,
    itemIndex: Math.floor(i / 2)
  }));
  const visibleBandRange = { start: 0, end: 5 };
  const band0 = layout.bands[0];
  const tl0 = band0.tiersLayout[0];

  withFakeSvgDocument(() => {
    const selLayer = new FastFakeSvgElement('g');
    const dragLayer = new FastFakeSvgElement('g');

    renderInteractiveOverlay(
      selLayer,
      layout,
      makeBaseInput({
        selection: { kind: 'interval', tierIndex: 0, itemIndex: 0 },
        multiSelection,
        visibleBandRange
      })
    );
    const snapshotChildren = [...selLayer.children];
    assert.ok(snapshotChildren.length > 0);

    // Run drag preview updates and verify selLayer children references are completely untouched
    const samples = [];
    for (let i = 0; i < 12; i++) {
      const x = band0.originX + 40 + i * 5;
      const t0 = performance.now();
      renderDragPreviewOverlay(dragLayer, layout, {
        dragPreview: {
          bandIndex: 0,
          tierIndex: 0,
          x,
          linearX: x,
          origX: band0.originX + 20,
          origLinearX: band0.originX + 20,
          origTime: band0.startT + 0.05,
          y0: tl0.y,
          y1: tl0.y + tl0.h,
          snapX: null,
          snapLabel: '',
          time: band0.startT + 0.1 + i * 0.01
        },
        intervalDragPreview: null
      });
      samples.push(performance.now() - t0);
    }

    assert.equal(selLayer.children.length, snapshotChildren.length);
    for (let i = 0; i < snapshotChildren.length; i++) {
      assert.equal(
        selLayer.children[i],
        snapshotChildren[i],
        '#selection-playhead-layer child node must not be removed or recreated during drag'
      );
    }
    assert.ok(dragLayer.children.length > 0, '#drag-preview-layer must contain drag preview nodes');

    samples.sort((a, b) => a - b);
    const medianMs = samples[Math.floor(samples.length / 2)];
    assert.ok(
      medianMs < 5,
      `Scenario A drag preview median expected < 5ms (target < 0.5ms), got ${medianMs.toFixed(3)}ms`
    );

    // Clearing drag preview empties #drag-preview-layer without touching #selection-playhead-layer
    renderDragPreviewOverlay(dragLayer, layout, {
      dragPreview: null,
      intervalDragPreview: null
    });
    assert.equal(dragLayer.children.length, 0);
    assert.equal(selLayer.children.length, snapshotChildren.length);
  }, FastFakeSvgElement);
});

test('VAD overlay binary search matches linear scan for sorted, unsorted, and overlapping segments and virtualizes bands', () => {
  const { layout } = makeMultiBand200Fixture();
  assert.ok(layout.bands.length >= 100);

  // Build 500 sorted non-overlapping segments across [0, 500]
  const sortedSegments = Array.from({ length: 500 }, (_, i) => ({
    index: i,
    start: i * 1.0 + 0.1,
    end: i * 1.0 + 0.85,
    excluded: i % 11 === 0
  }));

  // Build touching adjacent segments
  const touchingSegments = Array.from({ length: 50 }, (_, i) => ({
    index: i,
    start: i * 0.5,
    end: (i + 1) * 0.5,
    excluded: false
  }));

  // Build unsorted segments (same data shuffled deterministically)
  const unsortedSegments = [...sortedSegments.slice(0, 60)].reverse();

  // Build overlapping segments
  const overlappingSegments = [
    { index: 0, start: 0.2, end: 2.5, excluded: false },
    { index: 1, start: 1.0, end: 3.0, excluded: false },
    { index: 2, start: 1.5, end: 1.9, excluded: true },
    { index: 3, start: 2.8, end: 5.5, excluded: false }
  ];

  // Reference linear renderer for exact SVG equivalence check:
  // passing a dummy trailing out-of-order segment outside band range forces linear fallback in renderVadPreviewOverlay
  const probCurve = new Uint8Array(20000);
  for (let i = 0; i < probCurve.length; i++) {
    probCurve[i] = (i * 37) & 255;
  }

  withFakeSvgDocument(() => {
    const visibleBandRange = { start: 0, end: 5 };

    // 1. Sorted non-overlapping vs forced-linear (sentinel out-of-order segment at t=-10..-9)
    const sentinel = { index: 99999, start: -10, end: -9, excluded: false };
    for (const segList of [sortedSegments, touchingSegments]) {
      const binLayer = new FakeSvgElement('g');
      const linLayer = new FakeSvgElement('g');
      renderVadPreviewOverlayAllBands(
        binLayer,
        layout,
        {
          active: true,
          segments: segList,
          activeSegmentIndex: 2,
          hoveredSegmentIndex: 3,
          showProbabilityCurve: true,
          probCurve,
          highProbTh: 0.6,
          lowProbTh: 0.35
        },
        visibleBandRange
      );
      renderVadPreviewOverlayAllBands(
        linLayer,
        layout,
        {
          active: true,
          segments: [...segList, sentinel],
          activeSegmentIndex: 2,
          hoveredSegmentIndex: 3,
          showProbabilityCurve: true,
          probCurve,
          highProbTh: 0.6,
          lowProbTh: 0.35
        },
        visibleBandRange
      );
      assert.equal(
        serializeTree(binLayer),
        serializeTree(linLayer),
        'binary-searched VAD segment rendering must match linear scan byte-for-byte'
      );
      assert.equal(
        binLayer.children.length,
        6,
        'visibleBandRange [0..5] must emit exactly 6 .vad-overlay-band groups (regression against O(B x S) full-band scan)'
      );
    }

    // 2. Unsorted and overlapping segments must render all overlapping segments via linear fallback
    for (const segList of [unsortedSegments, overlappingSegments]) {
      const layer = new FakeSvgElement('g');
      renderVadPreviewOverlayAllBands(
        layer,
        layout,
        { active: true, segments: segList },
        { start: 0, end: 3 }
      );
      const renderedSegIndices = new Set();
      const collectSegs = (node) => {
        const idx = node.getAttribute('data-vad-seg-index');
        if (idx !== null) renderedSegIndices.add(Number(idx));
        for (const c of node.children) collectSegs(c);
      };
      collectSegs(layer);

      const maxT = layout.bands[3].endT;
      const minT = layout.bands[0].startT;
      const expectedIndices = new Set(
        segList
          .filter((s) => s.end > minT && s.start < maxT)
          .map((s) => s.index)
      );
      assert.deepEqual(
        [...renderedSegIndices].sort((a, b) => a - b),
        [...expectedIndices].sort((a, b) => a - b),
        'linear fallback must render every overlapping unsorted/overlapping segment'
      );
    }

    // 3. Single-band renderVadPreviewOverlay respects visibleBandRange
    const skippedLayer = new FakeSvgElement('g');
    renderVadPreviewOverlay(
      skippedLayer,
      layout.bands[20],
      layout,
      { active: true, segments: sortedSegments },
      visibleBandRange
    );
    assert.equal(skippedLayer.children.length, 0, 'renderVadPreviewOverlay must skip band outside visibleBandRange');

    // 4. Scenario B performance check: 200-band, 500-segment, 20,000-frame probCurve, 6 visible bands
    const perfLayer = new FastFakeSvgElement('g');
    const vadInput = makeBaseInput({
      visibleBandRange,
      vadOverlay: {
        active: true,
        segments: sortedSegments,
        activeSegmentIndex: 1,
        hoveredSegmentIndex: 2,
        showProbabilityCurve: true,
        probCurve,
        highProbTh: 0.6,
        lowProbTh: 0.35
      }
    });
    for (let w = 0; w < 2; w++) renderInteractiveOverlay(perfLayer, layout, vadInput);
    const samples = [];
    for (let r = 0; r < 9; r++) {
      const t0 = performance.now();
      renderInteractiveOverlay(perfLayer, layout, vadInput);
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const medVadMs = samples[Math.floor(samples.length / 2)];
    assert.ok(
      medVadMs < 10,
      `Scenario B virtualized VAD overlay median expected < 10ms (target < 1.5ms), got ${medVadMs.toFixed(3)}ms`
    );
  });
});
