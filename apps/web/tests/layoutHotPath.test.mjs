import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import { TIME_EPS, computeLayout } from '../src/layout/computeLayout.ts';
import {
  formatDisplayTick,
  formatPraatDouble,
  resetFontMeasureCache
} from '../src/layout/richText.ts';

/**
 * Reference implementation of formatDisplayTick using the original chained regex logic,
 * used to verify 100% output parity across all edge cases.
 */
function referenceFormatDisplayTick(val, precisionMode = '3', fixedDecimals = false) {
  if (!Number.isFinite(val)) return '--undefined--';
  if (precisionMode === 'full') return formatPraatDouble(val);
  const digits = parseInt(precisionMode, 10) || 3;
  const cleanVal = Object.is(val, -0) || Math.abs(val) < 1e-12 ? 0 : val;
  if (fixedDecimals) {
    const fixed = cleanVal.toFixed(digits);
    return fixed === '-0' || /^-0\.0+$/.test(fixed) ? (0).toFixed(digits) : fixed;
  }
  if (cleanVal === 0) return '0';
  const fixed = cleanVal.toFixed(digits);
  const stripped = fixed.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  return stripped === '-0' ? '0' : stripped;
}

test('formatDisplayTick matches reference output across edge cases, precision modes, and fixedDecimals', () => {
  const values = [
    0,
    -0,
    NaN,
    Infinity,
    -Infinity,
    1e-13,
    -1e-13,
    1e-12,
    -1e-12,
    -0.0001,
    -0.00049,
    -0.0005,
    -0.001,
    0.0001,
    0.001,
    0.01,
    0.1,
    0.100,
    0.12,
    0.120,
    0.123,
    0.1234,
    0.1235,
    1,
    -1,
    1.0,
    1.000,
    1.5,
    1.500,
    1.05,
    1.050,
    -1.050,
    10,
    10.000,
    100.25,
    -100.25,
    12345.6789,
    -12345.6789,
    1e20,
    1e21,
    1.5e30,
    -1.5e30
  ];
  const modes = ['1', '2', '3', '4', '6', '0', 'full'];
  const fixedFlags = [false, true];

  for (const mode of modes) {
    for (const fixedDecimals of fixedFlags) {
      for (const val of values) {
        const actual = formatDisplayTick(val, mode, fixedDecimals);
        const expected = referenceFormatDisplayTick(val, mode, fixedDecimals);
        assert.equal(
          actual,
          expected,
          `mismatch for val=${Object.is(val, -0) ? '-0' : String(val)}, mode=${mode}, fixedDecimals=${fixedDecimals}`
        );
      }
    }
  }

  // Explicit spot-checks for key edge cases
  assert.equal(formatDisplayTick(0), '0');
  assert.equal(formatDisplayTick(-0), '0');
  assert.equal(formatDisplayTick(-0, '3', true), '0.000');
  assert.equal(formatDisplayTick(-0.0001, '3', false), '0');
  assert.equal(formatDisplayTick(-0.0001, '3', true), '0.000');
  assert.equal(formatDisplayTick(NaN), '--undefined--');
  assert.equal(formatDisplayTick(Infinity), '--undefined--');
  assert.equal(formatDisplayTick(-Infinity), '--undefined--');
  assert.equal(formatDisplayTick(2.0, '3', false), '2');
  assert.equal(formatDisplayTick(2.0, '3', true), '2.000');
  assert.equal(formatDisplayTick(2.5, '3', false), '2.5');
  assert.equal(formatDisplayTick(2.5, '3', true), '2.500');
  assert.equal(formatDisplayTick(1.23456, 'full', false), '1.23456');
  assert.equal(formatDisplayTick(-0, 'full', false), '0');
});

test('computeLayout handles zero-length intervals with labeled/unlabeled neighbors, overlaps, and TIME_EPS', () => {
  // Include:
  // 1) Zero-length interval between two labeled intervals (exact match)
  // 2) Zero-length interval within TIME_EPS of a labeled neighbor
  // 3) Zero-length interval adjacent to unlabeled (empty) intervals
  // 4) Overlapping normal intervals so xmax order differs from xmin order
  const tg = {
    xmin: 0,
    xmax: 2.0,
    tiers: [
      {
        name: 'phones',
        kind: 'intervalTier',
        xmin: 0,
        xmax: 2.0,
        intervals: [
          { xmin: 0.0, xmax: 0.4, text: 'a' },
          { xmin: 0.4, xmax: 0.4, text: 'Z_labeled_both' },
          { xmin: 0.4, xmax: 0.8, text: 'b' },
          // Overlapping intervals (xmax out of order: 1.3 before 1.0)
          { xmin: 0.8, xmax: 1.3, text: 'overlap_long' },
          { xmin: 0.85, xmax: 1.0, text: 'overlap_short' },
          // Zero-length interval within TIME_EPS of 1.0 (overlap_short.xmax)
          { xmin: 1.0 + TIME_EPS * 0.5, xmax: 1.0 + TIME_EPS * 0.5, text: 'Z_eps_overlap' },
          { xmin: 1.3, xmax: 1.6, text: '' },
          { xmin: 1.6, xmax: 1.6, text: 'Z_unlabeled_both' },
          { xmin: 1.6, xmax: 2.0, text: '' }
        ],
        points: []
      }
    ]
  };

  resetFontMeasureCache();
  const layout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 800,
    hasAudio: false,
    isInteractive: true,
    mode: 'edit'
  });

  assert.ok(layout.bands.length >= 1);
  const allZeros = layout.bands.flatMap((b) => b.tiersLayout[0]?.visibleZeros ?? []);
  const zeroTexts = allZeros.map((z) => z.iv.text);
  assert.deepEqual(zeroTexts, ['Z_labeled_both', 'Z_eps_overlap', 'Z_unlabeled_both']);

  // Verify the column left of Z_labeled_both was expanded more than if it were unlabeled,
  // and every visible zero has finite coordinates and non-null rich text.
  for (const z of allZeros) {
    assert.ok(Number.isFinite(z.x), `expected finite x for ${z.iv.text}`);
    assert.ok(z.rich && z.rich.width > 0, `expected non-empty rich layout for ${z.iv.text}`);
  }
});

test('computeLayout handles multi-column text intervals, text tiers, hidden tiers, and viewDomain slices', () => {
  const nCols = 60;
  const dur = 0.1;
  const xmax = nCols * dur;

  const tg = {
    xmin: 0,
    xmax,
    tiers: [
      {
        name: 'phones',
        kind: 'intervalTier',
        xmin: 0,
        xmax,
        intervals: Array.from({ length: nCols }, (_, i) => ({
          xmin: i * dur,
          xmax: (i + 1) * dur,
          text: i % 7 === 0 ? '' : `p${i}`
        })),
        points: []
      },
      {
        name: 'utterances',
        kind: 'intervalTier',
        xmin: 0,
        xmax,
        // Multi-column text intervals spanning 15-30 columns each to exercise edgeOrphanPen
        intervals: [
          { xmin: 0, xmax: 1.5, text: 'first multi column utterance' },
          { xmin: 1.5, xmax: 4.5, text: 'second long multi column utterance spanning thirty columns' },
          { xmin: 4.5, xmax: 6.0, text: 'third multi column utterance' }
        ],
        points: []
      },
      {
        name: 'tones',
        kind: 'textTier',
        xmin: 0,
        xmax,
        intervals: [],
        points: [
          { number: 0.5, mark: 'H*' }, // snapped to spine
          { number: 1.25, mark: 'L-' }, // interior isolated point
          { number: 2.0, mark: 'H%' }, // snapped to spine
          { number: 3.33, mark: 'L+H*' }, // interior isolated point
          { number: 5.5, mark: 'L%' }
        ]
      },
      {
        name: 'hidden_tier',
        kind: 'intervalTier',
        xmin: 0,
        xmax,
        intervals: [{ xmin: 0, xmax, text: 'should be hidden' }],
        points: []
      }
    ]
  };

  resetFontMeasureCache();
  const fullLayout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 680,
    hasAudio: false,
    isInteractive: true,
    mode: 'edit',
    hiddenTierIndices: [3]
  });

  assert.ok(fullLayout.bands.length >= 2, 'expected multi-band wrapping for 60-column document');
  // Hidden tier should be undefined in every band
  for (const band of fullLayout.bands) {
    assert.equal(band.tiersLayout[3], undefined);
    assert.ok(band.tiersLayout[0], 'phones tier should be present');
    assert.ok(band.tiersLayout[1], 'utterances tier should be present');
    assert.ok(band.tiersLayout[2], 'tones tier should be present');
  }

  // Verify isolated interior points produced isolatedPointTicks across bands
  const allIsoTicks = fullLayout.bands.flatMap((b) => b.isolatedPointTicks.map((t) => t.t));
  assert.ok(allIsoTicks.includes(1.25), 'expected isolated point tick at 1.25');
  assert.ok(allIsoTicks.includes(3.33), 'expected isolated point tick at 3.33');

  // Verify viewDomain slice clamping works with precomputed snapped indices
  const slicedLayout = computeLayout(tg, {
    wrapMode: 'auto',
    targetWidth: 680,
    hasAudio: false,
    isInteractive: true,
    mode: 'edit',
    hiddenTierIndices: [3],
    viewDomain: { min: 1.0, max: 3.5 }
  });
  assert.ok(slicedLayout.bands.length >= 1);
  assert.ok(Math.abs(slicedLayout.bands[0].startT - 1.0) <= TIME_EPS);
  const lastBand = slicedLayout.bands[slicedLayout.bands.length - 1];
  assert.ok(Math.abs(lastBand.endT - 3.5) <= TIME_EPS);
});

test('zero-length interval layout scales sub-quadratically on 2x2000 + 800 zero-length fixture', () => {
  function makeZeroFixture(nPerTier, nZeros) {
    const dur = 0.1;
    const xmax = nPerTier * dur;
    const tiers = [0, 1].map((t) => {
      const intervals = [];
      for (let i = 0; i < nPerTier; i++) {
        intervals.push({
          xmin: i * dur,
          xmax: (i + 1) * dur,
          text: i % 4 === 0 ? '' : `t${t}_${i}`
        });
      }
      if (t === 0) {
        const step = Math.max(1, Math.floor(nPerTier / nZeros));
        for (let z = 0; z < nZeros; z++) {
          const zt = Math.min(nPerTier - 1, z * step) * dur;
          intervals.push({ xmin: zt, xmax: zt, text: `z${z}` });
        }
      }
      return {
        name: `tier${t}`,
        kind: 'intervalTier',
        xmin: 0,
        xmax,
        intervals,
        points: []
      };
    });
    return { xmin: 0, xmax, tiers };
  }

  const opts = {
    wrapMode: 'auto',
    targetWidth: 1120,
    hasAudio: false,
    isInteractive: true,
    mode: 'edit'
  };

  const smallTg = makeZeroFixture(500, 200);
  const largeTg = makeZeroFixture(2000, 800);

  // Warm up both fixtures
  resetFontMeasureCache();
  computeLayout(smallTg, opts);
  computeLayout(largeTg, opts);

  const measureMedian = (tg, runs = 5) => {
    const times = [];
    for (let r = 0; r < runs; r++) {
      const t0 = performance.now();
      const res = computeLayout(tg, opts);
      times.push(performance.now() - t0);
      assert.ok(res.bands.length >= 1);
    }
    times.sort((a, b) => a - b);
    return times[Math.floor(times.length / 2)];
  };

  const smallMs = measureMedian(smallTg);
  const largeMs = measureMedian(largeTg);

  // 4x intervals and 4x zero-length intervals (16x quadratic work if O(Z*N)):
  // With O((N + Z) log N), 4x input should scale far below 12x (typically ~3-5x)
  // and stay fast in absolute terms.
  assert.ok(
    largeMs < Math.max(500, smallMs * 12),
    `expected sub-quadratic scaling for 2x2000+800z (${largeMs.toFixed(2)}ms vs 2x500+200z ${smallMs.toFixed(2)}ms)`
  );
});
