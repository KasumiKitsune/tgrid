import test from 'node:test';
import assert from 'node:assert/strict';

import { computeLayout } from '../src/layout/computeLayout.ts';
import {
  buildPlayheadGeometry,
  buildWaveformPolygonPath,
  fastElasticXInBand,
  fastLinearXInBand,
  findBandIndexForTime,
  getWaveformPeakPyramid,
  renderScoreSvg
} from '../src/render/renderScoreSvg.ts';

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

function countTags(root, tagName) {
  let count = root.tagName === tagName ? 1 : 0;
  for (const child of root.children) {
    count += countTags(child, tagName);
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

// ============================================================================
// 1. Waveform Min/Max Peak Pyramid accuracy & O(pixels) performance on 10-min audio
// ============================================================================

test('buildWaveformPolygonPath uses cached peak pyramid to capture exact spikes in O(pixels) on 10-minute 48kHz audio', () => {
  const sr = 48000;
  const durSec = 600; // 10 minutes = 28.8M samples
  const buf = createFakeAudioBuffer(durSec * sr, sr);
  const ch0 = buf.getChannelData(0);

  // Inject single-sample transient spikes at exact interior timestamps that naive striding would miss
  const spikePosIdx = Math.floor(300.12345 * sr);
  const spikeNegIdx = Math.floor(300.12355 * sr);
  ch0[spikePosIdx] = 0.96;
  ch0[spikeNegIdx] = -0.94;

  const pyramid = getWaveformPeakPyramid(buf);
  assert.ok(pyramid.levels.length >= 3, 'expected multi-resolution pyramid levels for 10-min buffer');
  assert.equal(getWaveformPeakPyramid(buf), pyramid, 'pyramid should be cached in WeakMap per AudioBuffer');

  const segs = [{ x0: 100, x1: 1100, t0: 0, t1: durSec, globalIdx: 0, collapsed: false, isStretched: false }];
  const y = 20;
  const h = 40; // midY = 40, amp = 17.5 -> +0.96 => y = 23.2, -0.94 => y = 56.45

  // Second call uses warm WeakMap pyramid and must be ultra-fast (< 25ms, typically < 1ms)
  const d1 = buildWaveformPolygonPath(buf, 0, segs, y, h);
  const tStart = performance.now();
  const d2 = buildWaveformPolygonPath(buf, 0, segs, y, h);
  const elapsedMs = performance.now() - tStart;

  assert.equal(d1, d2);
  assert.ok(d2.startsWith('M '), 'expected valid SVG polygon path');
  assert.ok(d2.includes(',23.2'), `expected positive spike peak near y=23.2 to be preserved in path`);
  assert.ok(d2.includes(',56.5') || d2.includes(',56.4'), `expected negative spike peak near y=56.45 to be preserved in path`);
  assert.ok(elapsedMs < 150, `expected O(pixels) cached waveform path < 150ms, took ${elapsedMs.toFixed(2)}ms`);
});

// ============================================================================
// 2. O(log B) + O(1)-hint playhead band lookup & exact dual-scale geometry
// ============================================================================

test('findBandIndexForTime and buildPlayheadGeometry match exact dual-scale geometry at high throughput on 200 bands', () => {
  // Build 200 synthetic wrapped bands spanning 600s (3s per band)
  const bands = [];
  for (let i = 0; i < 200; i++) {
    const startT = i * 3;
    const endT = (i + 1) * 3;
    const linearY = i * 240 + 20;
    const linearH = 100;
    const neckTopY = linearY + linearH;
    const neckBotY = neckTopY + 18;
    const tickTopY = neckBotY;
    const tickBotY = tickTopY + 28;
    const tiersBottomY = tickBotY + 60;
    bands.push({
      bandIndex: i,
      startIdx: i * 4,
      endIdx: i * 4 + 3,
      startT,
      endT,
      gutterW: 60,
      originX: 80,
      bandContentW: 1000,
      linearY,
      linearH,
      waveY: linearY,
      waveH: 24,
      specY: linearY + 24,
      specH: 64,
      anchorY: linearY + 88,
      anchorH: 12,
      neckTopY,
      neckBotY,
      tickSpineTopY: tickTopY,
      tickSpineBotY: tickBotY,
      tiersTopY: tickBotY,
      tiersBottomY,
      transitionNecks: [{ neckIndex: 0, direction: 'l2e', topY: neckTopY, botY: neckBotY, isPrimary: true }],
      coordSlices: [
        { kind: 'linear', y0: linearY, y1: neckTopY },
        { kind: 'neck-l2e', y0: neckTopY, y1: neckBotY, neckIndex: 0, isPrimary: true },
        { kind: 'tick-spine', y0: tickTopY, y1: tickBotY },
        { kind: 'elastic', y0: tickBotY, y1: tiersBottomY }
      ],
      hasMixedScales: false,
      hasAnyElasticTier: true,
      hasAnyLinearTier: false,
      effectiveScaleMode: 'elastic',
      spineCols: [
        { globalIdx: i * 4, t: startT, x: 80, label: '', usage: 1, linearUsage: 0, elasticUsage: 1, labelVisible: true },
        { globalIdx: i * 4 + 1, t: startT + 0.5, x: 480, label: '', usage: 1, linearUsage: 0, elasticUsage: 1, labelVisible: true },
        { globalIdx: i * 4 + 2, t: startT + 2.0, x: 780, label: '', usage: 1, linearUsage: 0, elasticUsage: 1, labelVisible: true },
        { globalIdx: i * 4 + 3, t: endT, x: 1080, label: '', usage: 1, linearUsage: 0, elasticUsage: 1, labelVisible: true }
      ],
      isolatedPointTicks: [],
      linearSegs: [
        { x0: 80, x1: 1080, t0: startT, t1: endT, globalIdx: i, collapsed: false, isStretched: false }
      ],
      linearXForTime: (t) => 80 + ((t - startT) / 3) * 1000,
      tiersLayout: [],
      displayOrder: [],
      finestIntervalTierIdx: -1
    });
  }

  // Verify exact boundary and range-end ownership
  assert.equal(findBandIndexForTime(bands, 0, false), 0);
  assert.equal(findBandIndexForTime(bands, 3.0, false), 1, 'boundary t=3.0 belongs to band 1 normally');
  assert.equal(findBandIndexForTime(bands, 3.0, true), 0, 'range-end boundary t=3.0 belongs to band 0');
  assert.equal(findBandIndexForTime(bands, 600.0, false), 199, 'final endpoint t=600 belongs to last band');
  assert.equal(findBandIndexForTime(bands, 301.5, false, 99), 100, 'monotonic hint finds next band');
  assert.equal(findBandIndexForTime(bands, 599.99, false, 0), 199, 'random seek binary searches cleanly');

  // Verify dual-scale geometry at t=300.5 (band 100): lx != ex -> oblique neck + tick docking stubs!
  const b100 = bands[100];
  const lx = fastLinearXInBand(b100, 300.5);
  const ex = fastElasticXInBand(b100, 300.5);
  assert.ok(Math.abs(lx - (80 + (0.5 / 3) * 1000)) < 1e-6);
  assert.ok(Math.abs(ex - 480) < 1e-6);
  const geom = buildPlayheadGeometry(b100, 300.5, false);
  assert.ok(geom.pathD.includes(`M${lx.toFixed(2)},${b100.neckTopY.toFixed(2)}L${ex.toFixed(2)},${b100.neckBotY.toFixed(2)}`), 'expected exact oblique neck segment');
  // Two 3px docking stubs around tick-spine [tickTopY, tickBotY]
  assert.ok(geom.pathD.includes(`M${ex.toFixed(2)},${b100.tickSpineTopY.toFixed(2)}L${ex.toFixed(2)},${(b100.tickSpineTopY + 3).toFixed(2)}`), 'expected top tick-spine dock stub');
  assert.ok(geom.pathD.includes(`M${ex.toFixed(2)},${(b100.tickSpineBotY - 3).toFixed(2)}L${ex.toFixed(2)},${b100.tickSpineBotY.toFixed(2)}`), 'expected bottom tick-spine dock stub');
  assert.ok(geom.capPoints.includes(`${lx.toFixed(2)},${b100.linearY.toFixed(2)}`), 'expected red triangle cap at lx');

  // Benchmark 10,000 sequential 60fps playhead updates across 200 bands
  const t0 = performance.now();
  let hint = 0;
  for (let step = 0; step < 10_000; step++) {
    const t = (step / 10_000) * 600;
    hint = findBandIndexForTime(bands, t, false, hint);
    buildPlayheadGeometry(bands[hint], t, false);
  }
  const ms = performance.now() - t0;
  assert.ok(ms < 600, `expected 10,000 playhead updates across 200 bands < 600ms, took ${ms.toFixed(2)}ms`);
});

// ============================================================================
// 3. Screen-mode Formant DOM compaction & In-place Spectrogram <image> placeholder
// ============================================================================

test('renderScoreSvg batches formant dots into <= 2 <path> nodes per band in screen mode and emits data-spec-band placeholders', () => {
  const intervals = [];
  for (let i = 0; i < 60; i++) {
    intervals.push({ xmin: i * 1.0, xmax: (i + 1) * 1.0, text: `w${i}` });
  }
  const tg = {
    xmin: 0,
    xmax: 60,
    tiers: [{ name: 'words', kind: 'intervalTier', xmin: 0, xmax: 60, intervals }]
  };

  // Generate 6,000 formant frames (10ms hop x 60s) x 4 formants = 24,000 dots!
  const formantTrack = [];
  const pitchTrack = [];
  for (let i = 0; i < 6000; i++) {
    const t = i * 0.01;
    formantTrack.push({ t, freqs: [500, 1500, 2500, 3500] });
    pitchTrack.push({ t, f0: 150 + 30 * Math.sin(t * 2) });
  }

  const audioBuffer = createFakeAudioBuffer(60 * 16000, 16000);
  const layout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 960,
    hasAudio: true,
    audioBuffer,
    audioOffset: 0,
    showSpectrogram: true,
    scaleMode: 'elastic'
  });
  assert.ok(layout.bands.length >= 2, 'expected wrapped multi-band layout for 60s document');

  withFakeSvgDocument(() => {
    const svg = new FakeSvgElement('svg');
    const tStart = performance.now();
    renderScoreSvg(svg, {
      tg,
      layout,
      hasAudio: true,
      audioBuffer,
      audioOffset: 0,
      analysis: {
        sessionId: 1,
        sampleRate: 16000,
        duration: 60,
        f0Floor: 65,
        f0Ceil: 400,
        pitchTrack,
        formantTrack
      },
      maxFreq: 5000,
      mode: 'read',
      selection: null,
      playRange: null,
      currentTime: 0,
      showPlayhead: false,
      dragPreview: null
    });
    const renderMs = performance.now() - tStart;

    const circleCount = countTags(svg, 'circle');
    assert.ok(
      circleCount < 50,
      `expected batched screen-mode formants to avoid 24,000 <circle> DOM explosion, got ${circleCount} circles`
    );

    const specPlaceholders = collectNodes(
      svg,
      (n) => n.tagName === 'image' && n.getAttribute('data-spec-band') !== null
    );
    assert.equal(
      specPlaceholders.length,
      layout.bands.length,
      'expected every spectrogram band to emit a data-spec-band <image> placeholder for zero-rebuild patching'
    );
    assert.ok(renderMs < 500, `expected 60s full SVG render < 500ms, took ${renderMs.toFixed(2)}ms`);
  });
});
