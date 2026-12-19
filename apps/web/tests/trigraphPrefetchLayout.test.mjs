import test from 'node:test';
import assert from 'node:assert/strict';

import { computeLayout } from '../src/layout/computeLayout.ts';
import {
  FONT_TEXT,
  decodeTrigraphGlossSync,
  getTrigraphCacheVersion,
  layoutRichText,
  prefetchTrigraphCache
} from '../src/layout/richText.ts';
import { renderScoreSvg } from '../src/render/renderScoreSvg.ts';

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

async function withFakeSvgDocument(fn) {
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
    return await fn();
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
}

function makeIntervalTextGrid(texts, points = []) {
  const tiers = [
    {
      name: 'words',
      kind: 'intervalTier',
      xmin: 0,
      xmax: Math.max(1, texts.length),
      intervals: texts.map((text, idx) => ({
        xmin: idx,
        xmax: idx + 1,
        text
      })),
      points: []
    }
  ];
  if (points.length > 0) {
    tiers.push({
      name: 'tones',
      kind: 'textTier',
      xmin: 0,
      xmax: Math.max(1, texts.length),
      intervals: [],
      points: points.map((mark, idx) => ({
        number: idx + 0.5,
        mark
      }))
    });
  }
  return {
    xmin: 0,
    xmax: Math.max(1, texts.length),
    tiers
  };
}

function makeMockBridge(decodeMap, onDecode) {
  const calls = [];
  return {
    calls,
    async decodePraatTrigraphs(text) {
      calls.push(text);
      if (onDecode) {
        return onDecode(text);
      }
      if (Object.prototype.hasOwnProperty.call(decodeMap, text)) {
        return { text: decodeMap[text], changed: true };
      }
      return { text, changed: false };
    }
  };
}

function createScoreStagePrefetchHarness(bridge) {
  let trigraphTick = getTrigraphCacheVersion();
  let layoutTrigraphVersionRef = getTrigraphCacheVersion();
  let layoutRuns = 0;
  let renderRuns = 0;
  let lastLayout = null;
  let cancelActiveEffect = null;
  let currentTg = null;

  const svg = new FakeSvgElement('svg');

  function runLayoutAndRender(tg) {
    layoutTrigraphVersionRef = getTrigraphCacheVersion();
    layoutRuns += 1;
    lastLayout = computeLayout(tg, {
      wrapMode: 'auto',
      targetWidth: 960,
      isInteractive: true,
      mode: 'edit'
    });
    renderRuns += 1;
    renderScoreSvg(svg, {
      tg,
      layout: lastLayout,
      hasAudio: false,
      audioBuffer: null,
      audioOffset: 0,
      analysis: null,
      maxFreq: 5000,
      mode: 'edit',
      selection: null,
      multiSelection: null,
      playRange: null,
      currentTime: 0,
      showPlayhead: false
    });
  }

  function applyEdit(tg) {
    currentTg = tg;
    if (cancelActiveEffect) cancelActiveEffect();
    runLayoutAndRender(tg);

    let cancelled = false;
    cancelActiveEffect = () => {
      cancelled = true;
    };

    const effectDone = prefetchTrigraphCache(tg, bridge).then(() => {
      if (cancelled) return false;
      const nextVersion = getTrigraphCacheVersion();
      if (nextVersion !== layoutTrigraphVersionRef) {
        trigraphTick = nextVersion;
        runLayoutAndRender(currentTg);
        return true;
      }
      return false;
    });

    return effectDone;
  }

  return {
    applyEdit,
    getStats() {
      return { trigraphTick, layoutTrigraphVersionRef, layoutRuns, renderRuns, lastLayout };
    }
  };
}

test('plain text without backslashes leaves trigraph cache version unchanged and skips bridge', async () => {
  const startVersion = getTrigraphCacheVersion();
  const bridge = makeMockBridge({});
  const tg = makeIntervalTextGrid(['hello', 'world', 'plain text']);

  const changed = await prefetchTrigraphCache(tg, bridge);

  assert.equal(changed, false);
  assert.equal(getTrigraphCacheVersion(), startVersion);
  assert.equal(bridge.calls.length, 0);
});

test('uncached valid trigraphs advance cache version once and cached trigraphs skip refresh', async () => {
  const intervalKey = 'trigraph-valid-iv-\\as';
  const pointKey = 'trigraph-valid-pt-\\sw';
  const bridge = makeMockBridge({
    [intervalKey]: 'trigraph-valid-iv-ɑ',
    [pointKey]: 'trigraph-valid-pt-ə'
  });
  const tg = makeIntervalTextGrid([intervalKey], [pointKey]);

  const v0 = getTrigraphCacheVersion();
  assert.equal(decodeTrigraphGlossSync(intervalKey), null);
  assert.equal(decodeTrigraphGlossSync(pointKey), null);

  const firstChanged = await prefetchTrigraphCache(tg, bridge);
  const v1 = getTrigraphCacheVersion();

  assert.equal(firstChanged, true);
  assert.ok(v1 > v0, 'expected trigraphCacheVersion to advance for new decoded trigraphs');
  assert.equal(bridge.calls.length, 2);
  assert.equal(decodeTrigraphGlossSync(intervalKey), 'trigraph-valid-iv-ɑ');
  assert.equal(decodeTrigraphGlossSync(pointKey), 'trigraph-valid-pt-ə');

  const rich = layoutRichText(intervalKey, 200, FONT_TEXT, 'edit');
  assert.equal(rich.gloss, 'trigraph-valid-iv-ɑ');

  const secondChanged = await prefetchTrigraphCache(tg, bridge);
  assert.equal(secondChanged, false);
  assert.equal(getTrigraphCacheVersion(), v1);
  assert.equal(bridge.calls.length, 2, 'cached trigraphs should not query bridge again');
});

test('non-trigraph literal backslashes do not increment trigraphCacheVersion or re-query bridge', async () => {
  const literalKey = 'C:\\Users\\not-a-trigraph-001';
  const bridge = makeMockBridge({});
  const tg = makeIntervalTextGrid([literalKey]);

  const v0 = getTrigraphCacheVersion();
  const firstChanged = await prefetchTrigraphCache(tg, bridge);

  assert.equal(firstChanged, false);
  assert.equal(getTrigraphCacheVersion(), v0);
  assert.equal(decodeTrigraphGlossSync(literalKey), null);
  assert.equal(bridge.calls.length, 1);

  const secondChanged = await prefetchTrigraphCache(tg, bridge);
  assert.equal(secondChanged, false);
  assert.equal(getTrigraphCacheVersion(), v0);
  assert.equal(bridge.calls.length, 1, 'cached null entry should prevent repeat bridge calls');
});

test('concurrent prefetch race still triggers refresh when cancelled request populates cache after second layout', async () => {
  const raceKey1 = 'race-trigraph-\\as-001';
  let resolveFirst;
  let resolveSecond;
  const firstPromise = new Promise((resolve) => {
    resolveFirst = resolve;
  });
  const secondPromise = new Promise((resolve) => {
    resolveSecond = resolve;
  });

  let callCount = 0;
  const bridge = makeMockBridge({}, async (text) => {
    callCount += 1;
    if (callCount === 1) {
      await firstPromise;
    } else if (callCount === 2) {
      await secondPromise;
    }
    return { text: `${text}-decoded`, changed: true };
  });

  await withFakeSvgDocument(async () => {
    const harness = createScoreStagePrefetchHarness(bridge);

    // Edit 1 starts an in-flight prefetch for raceKey1.
    const edit1Done = harness.applyEdit(makeIntervalTextGrid([raceKey1]));
    assert.equal(harness.getStats().layoutRuns, 1);

    // Edit 2 arrives before Edit 1's bridge call resolves; Edit 1's effect is cancelled,
    // and Edit 2's layout runs while raceKey1 is still uncached.
    const edit2Done = harness.applyEdit(makeIntervalTextGrid([raceKey1, 'extra']));
    assert.equal(harness.getStats().layoutRuns, 2);

    // Edit 1's bridge call resolves first and populates trigraphDecodeCache.
    // Its cancelled effect must NOT trigger a refresh.
    resolveFirst();
    const edit1Refreshed = await edit1Done;
    assert.equal(edit1Refreshed, false, 'cancelled Edit 1 effect must not trigger refresh');
    assert.equal(harness.getStats().layoutRuns, 2);

    // Edit 2's bridge call resolves after cache was already populated by Edit 1
    // (setTrigraphCacheEntry sees prev === val). Comparing getTrigraphCacheVersion()
    // against layoutTrigraphVersionRef STILL detects the advance and triggers 1 refresh.
    resolveSecond();
    const edit2Refreshed = await edit2Done;
    assert.equal(edit2Refreshed, true, 'Edit 2 must refresh after cancelled Edit 1 populated cache');
    assert.equal(harness.getStats().layoutRuns, 3);
    assert.equal(harness.getStats().renderRuns, 3);
    assert.equal(decodeTrigraphGlossSync(raceKey1), `${raceKey1}-decoded`);
  });

  // Also test the race where Edit 1 populates the cache after Edit 2's layout
  // but before Edit 2's prefetchTrigraphCache starts (so pending.size === 0).
  const raceKey2 = 'race-trigraph-\\sw-002';
  let resolveRace2;
  const race2Promise = new Promise((resolve) => {
    resolveRace2 = resolve;
  });
  const bridge2 = makeMockBridge({}, async (text) => {
    await race2Promise;
    return { text: `${text}-decoded`, changed: true };
  });

  const vBeforeEdit2 = getTrigraphCacheVersion();
  const edit1Prefetch = prefetchTrigraphCache(makeIntervalTextGrid([raceKey2]), bridge2);
  // Edit 2's layout runs while cache is still at vBeforeEdit2:
  const layoutTrigraphVersionAtEdit2 = getTrigraphCacheVersion();
  assert.equal(layoutTrigraphVersionAtEdit2, vBeforeEdit2);

  // Edit 1 resolves and populates cache before Edit 2's prefetch starts:
  resolveRace2();
  const edit1Changed = await edit1Prefetch;
  assert.equal(edit1Changed, true);

  // Edit 2's prefetch sees pending.size === 0 and returns false, yet version comparison catches it:
  const edit2Changed = await prefetchTrigraphCache(makeIntervalTextGrid([raceKey2, 'b']), bridge2);
  assert.equal(edit2Changed, false);
  assert.notEqual(
    getTrigraphCacheVersion(),
    layoutTrigraphVersionAtEdit2,
    'version comparison catches cache advance even when second prefetch sees pending.size === 0'
  );
});

test('edit with no new trigraphs runs computeLayout and renderScoreSvg once instead of twice', async () => {
  const cachedKey = 'edit-cycle-trigraph-\\sw-002';
  const literalKey = 'edit-cycle-literal-\\zz-002';
  const bridge = makeMockBridge({
    [cachedKey]: 'edit-cycle-trigraph-ə-002'
  });

  await withFakeSvgDocument(async () => {
    const harness = createScoreStagePrefetchHarness(bridge);

    // 1. Plain text edit: 1 layout + 1 render (no duplicate pass)
    const plainRefreshed = await harness.applyEdit(makeIntervalTextGrid(['alpha', 'beta']));
    assert.equal(plainRefreshed, false);
    assert.equal(harness.getStats().layoutRuns, 1);
    assert.equal(harness.getStats().renderRuns, 1);

    // 2. Non-trigraph literal backslash edit: 1 layout + 1 render
    const literalRefreshed = await harness.applyEdit(makeIntervalTextGrid(['alpha', literalKey]));
    assert.equal(literalRefreshed, false);
    assert.equal(harness.getStats().layoutRuns, 2);
    assert.equal(harness.getStats().renderRuns, 2);

    // 3. Edit introducing a brand-new valid trigraph: 2 passes (initial + post-prefetch refresh)
    const newTrigraphRefreshed = await harness.applyEdit(
      makeIntervalTextGrid(['alpha', cachedKey])
    );
    assert.equal(newTrigraphRefreshed, true);
    assert.equal(harness.getStats().layoutRuns, 4);
    assert.equal(harness.getStats().renderRuns, 4);
    assert.equal(decodeTrigraphGlossSync(cachedKey), 'edit-cycle-trigraph-ə-002');

    // 4. Subsequent edit keeping the already-cached trigraph: only 1 pass!
    const cachedRefreshed = await harness.applyEdit(
      makeIntervalTextGrid(['alpha-edited', cachedKey])
    );
    assert.equal(cachedRefreshed, false);
    assert.equal(harness.getStats().layoutRuns, 5);
    assert.equal(harness.getStats().renderRuns, 5);
  });
});
