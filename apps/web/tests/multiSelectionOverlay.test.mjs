import test from 'node:test';
import assert from 'node:assert/strict';

import { computeLayout } from '../src/layout/computeLayout.ts';
import { renderInteractiveOverlay } from '../src/render/renderScoreSvg.ts';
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
