import test from 'node:test';
import assert from 'node:assert/strict';

import { computeLayout } from '../src/layout/computeLayout.ts';
import {
  FONT_TEXT,
  IPA_FONT_STACK,
  SERIF_FONT_STACK,
  layoutRichText,
  prefetchTrigraphCache,
  resetFontMeasureCache,
  tokenWidth
} from '../src/layout/richText.ts';

function withMockCanvas(measureFn, fn) {
  const prevDoc = globalThis.document;
  let measureCalls = 0;
  let activeFont = '';
  const ctx = {
    get font() {
      return activeFont;
    },
    set font(v) {
      activeFont = String(v);
    },
    measureText(text) {
      measureCalls += 1;
      return { width: measureFn(String(text), activeFont) };
    }
  };
  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') {
        return { getContext: () => ctx };
      }
      return { getContext: () => null };
    }
  };
  resetFontMeasureCache();
  try {
    return fn({
      getMeasureCalls: () => measureCalls,
      resetMeasureCalls: () => {
        measureCalls = 0;
      }
    });
  } finally {
    resetFontMeasureCache();
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
}

function makeIntervalTextGrid(texts, dur = 0.4) {
  return {
    xmin: 0,
    xmax: texts.length * dur,
    tiers: [
      {
        name: 'words',
        kind: 'intervalTier',
        xmin: 0,
        xmax: texts.length * dur,
        intervals: texts.map((text, idx) => ({
          xmin: idx * dur,
          xmax: (idx + 1) * dur,
          text
        })),
        points: []
      }
    ]
  };
}

function computeExpectedRichMaxW(w, isTierLinear) {
  const horizMargin = isTierLinear
    ? w < 72
      ? 4
      : Math.min(10, Math.max(5, Math.round(w * 0.14)))
    : Math.min(14, Math.max(w <= 24 ? 5 : 8, Math.round(w * 0.2)));
  return Math.max(14, w - horizMargin);
}

test('Pass 2 layout reuse matches direct layoutRichText across diverse labels, modes, and options', async () => {
  const trigraphLabel = 'cache-eq-\\as';
  const tg = makeIntervalTextGrid([
    'alpha',
    'pʰaː',
    'foo bar',
    'a  b',
    ' lead',
    'trail ',
    'line1\nline2',
    'top\n\nbot',
    '\u0007',
    'a_very_long_interval_label_that_must_wrap_across_multiple_lines_in_narrow_boxes',
    trigraphLabel,
    ''
  ]);

  const bridge = {
    async decodePraatTrigraphs(text) {
      if (text === trigraphLabel) return { text: 'cache-eq-ɑ', changed: true };
      return { text, changed: false };
    }
  };
  await prefetchTrigraphCache(tg, bridge);

  const configs = [
    { scaleMode: 'elastic', mode: 'edit', fontScale: 1, richOpts: null },
    { scaleMode: 'elastic', mode: 'read', fontScale: 1, richOpts: { hideMetaSymbols: true } },
    { scaleMode: 'elastic', mode: 'edit', fontScale: 1.25, richOpts: { hideMetaSymbols: false } },
    { scaleMode: 'elastic', mode: 'edit', fontScale: 1.25, richOpts: null },
    { scaleMode: 'linear', mode: 'edit', fontScale: 1, richOpts: { hideMetaSymbols: false } }
  ];

  for (const cfg of configs) {
    resetFontMeasureCache();
    const layout = computeLayout(tg, {
      wrapMode: 'auto',
      targetWidth: 640,
      hasAudio: false,
      isInteractive: true,
      scaleMode: cfg.scaleMode,
      mode: cfg.mode,
      fontScale: cfg.fontScale,
      richOpts: cfg.richOpts
    });

    const fontFamily = cfg.richOpts?.fontFamily || IPA_FONT_STACK;
    const textFontMeasure =
      cfg.fontScale !== 1 || fontFamily !== IPA_FONT_STACK
        ? `${(12.5 * cfg.fontScale).toFixed(2)}px ${fontFamily}`
        : FONT_TEXT;
    const effectiveRichOpts = cfg.richOpts ? { ...cfg.richOpts, fontScale: cfg.fontScale } : null;
    const isLinear = cfg.scaleMode === 'linear';

    let checkedCount = 0;
    for (const band of layout.bands) {
      for (const tier of band.tiersLayout) {
        if (!tier || !tier.visibleIvs) continue;
        for (const vis of tier.visibleIvs) {
          if (vis.clippedLeft || vis.iv.text === '') {
            assert.equal(vis.rich, null);
            continue;
          }
          const richMaxW = computeExpectedRichMaxW(vis.w, isLinear);
          const expected = layoutRichText(
            vis.iv.text,
            richMaxW,
            textFontMeasure,
            cfg.mode,
            effectiveRichOpts
          );
          assert.deepEqual(
            vis.rich,
            expected,
            `mismatch for "${vis.iv.text}" under ${JSON.stringify(cfg)}`
          );
          checkedCount += 1;
        }
      }
    }
    assert.ok(checkedCount >= 10, 'expected to verify all non-empty visible intervals');
  }
});

test('hideMetaSymbols=false respects spaceUpgradeExtra boundary instead of reusing unwrapped layout', () => {
  withMockCanvas(
    (text) => {
      let w = 0;
      for (const ch of text) {
        if (ch === ' ') w += 4;
        else if (ch === '␣') w += 14;
        else w += 8;
      }
      return w;
    },
    () => {
      const label = 'aa bb';
      const unwrappedShowMeta = layoutRichText(label, 0, FONT_TEXT, 'edit', {
        hideMetaSymbols: false
      });
      const spaceUpgradeExtra =
        tokenWidth({ kind: 'space-meta', str: '␣' }, FONT_TEXT, 1) -
        tokenWidth({ kind: 'text', str: ' ' }, FONT_TEXT, 1);
      assert.ok(spaceUpgradeExtra > 5, 'expected non-trivial spaceUpgradeExtra');

      // Pick a boundary maxWidth strictly between unwrapped.width and unwrapped.width + spaceUpgradeExtra
      const boundaryMaxW = unwrappedShowMeta.width + spaceUpgradeExtra * 0.5;
      const directWrapped = layoutRichText(label, boundaryMaxW, FONT_TEXT, 'edit', {
        hideMetaSymbols: false
      });
      assert.equal(
        directWrapped.lines.length,
        2,
        'direct layoutRichText should wrap when unwrapped.width + spaceUpgradeExtra > maxWidth'
      );

      // Force computeLayout to produce a box where richMaxW falls strictly inside
      // [unwrapped.width, unwrapped.width + spaceUpgradeExtra) on an elastic tier (so Pass 1 runs).
      const tg = makeIntervalTextGrid(Array.from({ length: 12 }, () => label), 0.1);
      let hitBoundaryWindow = false;
      for (let targetWidth = 460; targetWidth <= 820; targetWidth += 10) {
        const layoutShow = computeLayout(tg, {
          wrapMode: 'single',
          scaleMode: 'elastic',
          targetWidth,
          hasAudio: false,
          isInteractive: true,
          allowSingleCompress: true,
          mode: 'edit',
          richOpts: { hideMetaSymbols: false }
        });
        const tier = layoutShow.bands[0].tiersLayout[0];
        assert.ok(tier && tier.visibleIvs);
        for (const vis of tier.visibleIvs) {
          const richMaxW = computeExpectedRichMaxW(vis.w, false);
          const expected = layoutRichText(label, richMaxW, FONT_TEXT, 'edit', {
            hideMetaSymbols: false
          });
          assert.deepEqual(vis.rich, expected);
          if (
            richMaxW >= unwrappedShowMeta.width &&
            richMaxW < unwrappedShowMeta.width + spaceUpgradeExtra
          ) {
            hitBoundaryWindow = true;
            assert.equal(
              vis.rich.lines.length,
              2,
              'interval in spaceUpgradeExtra boundary window must wrap instead of reusing unwrapped'
            );
          }
        }
        if (hitBoundaryWindow) break;
      }
      assert.ok(
        hitBoundaryWindow,
        'expected test sweep to hit [unwrapped.width, unwrapped.width + spaceUpgradeExtra) window'
      );

      // With hideMetaSymbols: true, spaceUpgradeExtra is 0 so boundaryMaxW stays single-line
      const directHideMeta = layoutRichText(label, boundaryMaxW, FONT_TEXT, 'edit', {
        hideMetaSymbols: true
      });
      assert.equal(directHideMeta.lines.length, 1);
    }
  );
});

test('resetFontMeasureCache clears cached layouts and interned font IDs without stale collisions', () => {
  let widthPerChar = 7;
  withMockCanvas(
    (text, font) => text.length * (font.includes('Times New Roman') ? widthPerChar + 2 : widthPerChar),
    () => {
      const serifFont = `12.5px ${SERIF_FONT_STACK}`;
      const ipa1 = layoutRichText('test_label', 0, FONT_TEXT, 'edit');
      const serif1 = layoutRichText('test_label', 0, serifFont, 'edit');
      assert.ok(serif1.width > ipa1.width, 'distinct font stacks must not collide in fontIdMap');

      // Mutate underlying font metrics and reset cache
      widthPerChar = 13;
      resetFontMeasureCache();

      // Re-query in reverse order so fontId assignments swap (serif gets ID 0, IPA gets ID 1)
      const serif2 = layoutRichText('test_label', 0, serifFont, 'edit');
      const ipa2 = layoutRichText('test_label', 0, FONT_TEXT, 'edit');
      assert.ok(ipa2.width > ipa1.width, 'resetFontMeasureCache must invalidate cached IPA width');
      assert.ok(serif2.width > serif1.width, 'resetFontMeasureCache must invalidate cached serif width');
      assert.ok(serif2.width > ipa2.width, 'distinct fonts must remain distinct after reset');
    }
  );
});

test('layoutRichTextCache promotes LRU hits and retains hot entries past 16384 capacity', () => {
  withMockCanvas(
    (text) => text.length * 7,
    ({ getMeasureCalls, resetMeasureCalls }) => {
      const hotKeys = Array.from({ length: 12 }, (_, i) => `hot_entry_${i}`);
      // Insert an untouched cold sentinel first, then hot entries
      layoutRichText('cold_sentinel_0', 0, FONT_TEXT, 'edit');
      for (const k of hotKeys) {
        layoutRichText(k, 0, FONT_TEXT, 'edit');
      }

      // Flood cache past 16,384 entries while periodically touching hotKeys to promote them
      const totalCold = 18500;
      for (let i = 1; i <= totalCold; i++) {
        layoutRichText(`cold_item_${i}`, 0, FONT_TEXT, 'edit');
        if (i % 2000 === 0) {
          for (const k of hotKeys) {
            layoutRichText(k, 0, FONT_TEXT, 'edit');
          }
        }
      }

      // Hot entries must still be cached (0 measureText calls on lookup)
      resetMeasureCalls();
      for (const k of hotKeys) {
        layoutRichText(k, 0, FONT_TEXT, 'edit');
      }
      assert.equal(getMeasureCalls(), 0, 'promoted hot entries should remain resident in LRU cache');

      // Untouched oldest cold sentinel should have been evicted (>0 measureText calls)
      resetMeasureCalls();
      layoutRichText('cold_sentinel_0', 0, FONT_TEXT, 'edit');
      assert.ok(getMeasureCalls() > 0, 'untouched oldest entry should be evicted once cache overflows');
    }
  );
});

test('warm computeLayout on 2x4000 distinct intervals achieves full cache reuse without thrashing', () => {
  withMockCanvas(
    (text) => text.length * 7,
    ({ getMeasureCalls, resetMeasureCalls }) => {
      const nPerTier = 4000;
      const tiers = [0, 1].map((t) => ({
        name: `tier${t}`,
        kind: 'intervalTier',
        xmin: 0,
        xmax: nPerTier * 0.1,
        intervals: Array.from({ length: nPerTier }, (_, i) => ({
          xmin: i * 0.1,
          xmax: (i + 1) * 0.1,
          text: `t${t}_iv_${i}`
        })),
        points: []
      }));
      const tg = { xmin: 0, xmax: nPerTier * 0.1, tiers };
      const opts = {
        wrapMode: 'auto',
        targetWidth: 1120,
        hasAudio: false,
        isInteractive: true,
        mode: 'edit'
      };

      // Cold pass populates cache
      computeLayout(tg, opts);
      const coldCalls = getMeasureCalls();
      assert.ok(coldCalls > 0, 'cold pass should measure interval text');

      // Warm pass should reuse layoutRichTextCache and Pass 1 layouts without re-measuring interval text
      resetMeasureCalls();
      computeLayout(tg, opts);
      const warmCalls = getMeasureCalls();
      assert.ok(
        warmCalls < coldCalls * 0.05,
        `expected warm pass measureText calls (${warmCalls}) to be <5% of cold pass (${coldCalls})`
      );
    }
  );
});
