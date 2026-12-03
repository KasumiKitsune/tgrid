import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// Install lightweight browser storage + ESM loader hooks (compatible with Node 20/22.14+/24)
// so vad.ts and vadCache.ts can be imported directly under `node --experimental-strip-types --test`.
const storageMap = new Map();
globalThis.localStorage = {
  get length() {
    return storageMap.size;
  },
  key(index) {
    return Array.from(storageMap.keys())[index] ?? null;
  },
  getItem(k) {
    return storageMap.has(k) ? storageMap.get(k) : null;
  },
  setItem(k, v) {
    storageMap.set(String(k), String(v));
  },
  removeItem(k) {
    storageMap.delete(String(k));
  },
  clear() {
    storageMap.clear();
  }
};

const LOADER_SOURCE = `
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const STUB_MODULES = {
  'virtual:vad-test-bridge': \`
    let currentBridge = {
      async detectSpeechSegmentsNn() { return []; },
      async extractVadPosteriorsChunk(_sessionId, startSec, endSec) {
        const numFrames = Math.max(1, Math.round((endSec - startSec) * 100));
        return {
          hopMs: 10,
          originSec: startSec,
          numFrames,
          pVad: new Uint8Array(numFrames),
          pObstruent: new Uint8Array(numFrames),
          pStopCl: new Uint8Array(numFrames)
        };
      },
      async extractVadPosteriorsPcm(samples, sampleRate, originSec = 0) {
        const numFrames = Math.max(1, Math.round((samples.length / sampleRate) * 100));
        return {
          hopMs: 10,
          originSec,
          numFrames,
          pVad: new Uint8Array(numFrames),
          pObstruent: new Uint8Array(numFrames),
          pStopCl: new Uint8Array(numFrames)
        };
      }
    };
    export function __setMockVadBridge(overrides) {
      currentBridge = { ...currentBridge, ...overrides };
    }
    export function isTauriRuntime() { return false; }
    export function getPlatformBridge() { return currentBridge; }
  \`,
  'virtual:vad-test-editor-store': \`
    const state = { acousticEngineMode: 'neural' };
    export const useEditorStore = {
      getState: () => state,
      setState(patch) { Object.assign(state, patch); }
    };
  \`
};

export async function resolve(specifier, context, nextResolve) {
  if (
    specifier === 'virtual:vad-test-bridge' ||
    specifier.endsWith('/PlatformBridge') ||
    specifier.endsWith('/PlatformBridge.ts')
  ) {
    return { url: 'virtual:vad-test-bridge', shortCircuit: true };
  }
  if (
    specifier === 'virtual:vad-test-editor-store' ||
    specifier.endsWith('/useEditorStore') ||
    specifier.endsWith('/useEditorStore.ts')
  ) {
    return { url: 'virtual:vad-test-editor-store', shortCircuit: true };
  }
  if (
    (specifier.startsWith('./') || specifier.startsWith('../')) &&
    context.parentURL?.startsWith('file:')
  ) {
    const parentDir = path.dirname(fileURLToPath(context.parentURL));
    const base = path.resolve(parentDir, specifier);
    if (!path.extname(base)) {
      for (const ext of ['.ts', '.js', '.mjs']) {
        if (existsSync(base + ext)) {
          return { url: pathToFileURL(base + ext).href, shortCircuit: true };
        }
      }
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url in STUB_MODULES) {
    return {
      format: 'module',
      source: STUB_MODULES[url],
      shortCircuit: true
    };
  }
  return nextLoad(url, context);
}
`;

register(`data:text/javascript;base64,${Buffer.from(LOADER_SOURCE, 'utf8').toString('base64')}`);

const { __setMockVadBridge } = await import('virtual:vad-test-bridge');
const {
  VAD_PRESETS,
  applyVadPreset,
  createDefaultVadParams,
  detectVadPreset,
  extractRuleFeatureTrack,
  postprocessNeuralTrack,
  postprocessRuleTrack
} = await import('../src/audio/vadPostprocess.ts');
const {
  DEFAULT_VAD_LABEL_CONFIG,
  applyVadWritePlan,
  buildSeamlessScopeIntervals,
  countOverwrittenTextIntervals,
  getDefaultVadTarget,
  snapVadSegmentsZeroCrossing,
  spliceScopeIntervalsIntoTier,
  suggestUniqueVadTierName
} = await import('../src/audio/vadWriter.ts');
const {
  VadCacheStaleError,
  ensureNeuralVadTrack,
  ensureRuleVadTrack,
  getCachedVadTracks,
  getVadCacheGeneration,
  invalidateAllVadCaches,
  invalidateVadCache,
  setVadNeuralModelFingerprint,
  subscribeVadCacheGeneration
} = await import('../src/audio/vadCache.ts');
const { detectSpeechSegments, detectSpeechSegmentsAsync } = await import('../src/audio/vad.ts');
const { scanTextGridQa } = await import('../src/utils/qaDiagnostics.ts');
const { formatVadHistoryDetail } = await import('../src/store/historyModel.ts');

function makePosteriorTrack(numFrames, filler) {
  const pVad = new Uint8Array(numFrames);
  const pObstruent = new Uint8Array(numFrames);
  const pStopCl = new Uint8Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const res = filler(f);
    pVad[f] = res.vad ?? 0;
    pObstruent[f] = res.obs ?? 0;
    pStopCl[f] = res.stop ?? 0;
  }
  return {
    hopMs: 10,
    originSec: 0,
    numFrames,
    pVad,
    pObstruent,
    pStopCl
  };
}

function makeFakeAudioBuffer(mono, sampleRate = 16000) {
  return {
    sampleRate,
    length: mono.length,
    duration: mono.length / sampleRate,
    numberOfChannels: 1,
    getChannelData() {
      return mono;
    }
  };
}

function assertSeamlessTier(tier, docMin, docMax) {
  assert.equal(tier.kind, 'intervalTier');
  assert.ok(Math.abs(tier.xmin - docMin) < 1e-9);
  assert.ok(Math.abs(tier.xmax - docMax) < 1e-9);
  assert.ok(tier.intervals.length > 0);
  assert.ok(Math.abs(tier.intervals[0].xmin - tier.xmin) < 1e-9);
  assert.ok(Math.abs(tier.intervals[tier.intervals.length - 1].xmax - tier.xmax) < 1e-9);
  for (let i = 0; i < tier.intervals.length; i++) {
    const iv = tier.intervals[i];
    assert.ok(iv.xmax - iv.xmin >= 0.005 - 1e-9, `interval #${i} too short: ${(iv.xmax - iv.xmin) * 1000}ms`);
    if (i > 0) {
      assert.equal(iv.xmin, tier.intervals[i - 1].xmax, `gap/overlap at interval #${i}`);
    }
  }
}

test('neural hysteresis expands through lowProbTh and obsProtectTh and bridges stop closure', () => {
  const track = makePosteriorTrack(200, (f) => {
    if (f >= 20 && f < 25) return { vad: 20, obs: 64, stop: 0 };
    if (f >= 25 && f < 50) return { vad: 204, obs: 10, stop: 0 };
    if (f >= 50 && f < 60) return { vad: 12, obs: 0, stop: 153 };
    if (f >= 60 && f < 85) return { vad: 192, obs: 10, stop: 0 };
    if (f >= 85 && f < 92) return { vad: 52, obs: 0, stop: 0 };
    if (f >= 140 && f < 143) return { vad: 220, obs: 0, stop: 0 };
    return { vad: 5, obs: 0, stop: 0 };
  });

  const params = createDefaultVadParams('standard', 'neural');
  params.padMs = 0;
  params.mergeGapMs = 40;

  const segs = postprocessNeuralTrack(track, params, { audioDuration: 2.0, audioOffset: 0 });
  assert.equal(segs.length, 1);
  assert.ok(Math.abs(segs[0].start - 0.20) < 1e-6, `expected obs-protected start 0.20, got ${segs[0].start}`);
  assert.ok(Math.abs(segs[0].end - 0.92) < 1e-6, `expected low-tail end 0.92, got ${segs[0].end}`);

  const noBridge = { ...params, maxStopGapMs: 0 };
  const splitSegs = postprocessNeuralTrack(track, noBridge, { audioDuration: 2.0, audioOffset: 0 });
  assert.equal(splitSegs.length, 2);
  assert.ok(Math.abs(splitSegs[0].end - 0.50) < 1e-6);
  assert.ok(Math.abs(splitSegs[1].start - 0.60) < 1e-6);
});

test('presets are strictly monotonic and round-trip detectVadPreset', () => {
  const tight = createDefaultVadParams('tight', 'neural');
  const std = createDefaultVadParams('standard', 'neural');
  const loose = createDefaultVadParams('loose', 'neural');

  assert.equal(detectVadPreset(tight), 'tight');
  assert.equal(detectVadPreset(std), 'standard');
  assert.equal(detectVadPreset(loose), 'loose');
  assert.equal(detectVadPreset({ ...std, minSpeechMs: 95 }), 'custom');
  assert.equal(detectVadPreset(applyVadPreset({ ...std, minSpeechMs: 95 }, 'loose')), 'loose');

  assert.ok(VAD_PRESETS.tight.highProbTh > VAD_PRESETS.standard.highProbTh);
  assert.ok(VAD_PRESETS.standard.highProbTh > VAD_PRESETS.loose.highProbTh);
  assert.ok(VAD_PRESETS.tight.obsProtectTh > VAD_PRESETS.standard.obsProtectTh);
  assert.ok(VAD_PRESETS.standard.obsProtectTh > VAD_PRESETS.loose.obsProtectTh);
});

test('padding resolves adjacent collisions cleanly at midpoint and honors audioOffset + partial scope', () => {
  const track = makePosteriorTrack(120, (f) => {
    if ((f >= 20 && f < 40) || (f >= 50 && f < 70)) return { vad: 220 };
    return { vad: 0 };
  });

  const params = createDefaultVadParams('standard', 'neural');
  params.mergeGapMs = 50;
  params.padMs = 80;

  const audioOffset = 10.0;
  const fullSegs = postprocessNeuralTrack(track, params, {
    audioDuration: 1.2,
    audioOffset
  });
  assert.equal(fullSegs.length, 2);
  assert.ok(Math.abs(fullSegs[0].start - 10.12) < 1e-6);
  assert.ok(Math.abs(fullSegs[0].end - 10.45) < 1e-6);
  assert.ok(Math.abs(fullSegs[1].start - 10.45) < 1e-6);
  assert.ok(Math.abs(fullSegs[1].end - 10.78) < 1e-6);

  const scopedSegs = postprocessNeuralTrack(track, params, {
    audioDuration: 1.2,
    audioOffset,
    scopeStart: 10.48,
    scopeEnd: 10.90
  });
  assert.equal(scopedSegs.length, 1);
  assert.ok(scopedSegs[0].start >= 10.48 - 1e-9);
  assert.ok(scopedSegs[0].end <= 10.90 + 1e-9);
});

test('classic rule feature extraction and postprocessing detects speech bursts cleanly', () => {
  const sr = 16000;
  const duration = 2.0;
  const mono = new Float32Array(sr * duration);
  for (let i = Math.floor(0.5 * sr); i < Math.floor(1.1 * sr); i++) {
    mono[i] = 0.4 * Math.sin((2 * Math.PI * 220 * i) / sr);
  }
  const ruleTrack = extractRuleFeatureTrack(mono, sr, 0, 20, 10);
  assert.ok(ruleTrack.numFrames >= 195);
  assert.equal(ruleTrack.pNorm.length, ruleTrack.numFrames);

  const params = createDefaultVadParams('standard', 'classic');
  const segs = postprocessRuleTrack(ruleTrack, params, {
    audioDuration: duration,
    audioOffset: 2.0
  });
  assert.equal(segs.length, 1);
  assert.ok(segs[0].start >= 2.45 && segs[0].start <= 2.55);
  assert.ok(segs[0].end >= 3.05 && segs[0].end <= 3.15);
});

test('classic rich DSP rule track preserves anterior sibilant shh while rejecting DC + 50Hz hum & desk thuds', () => {
  const sr = 16000;
  const mono = new Float32Array(sr * 3);
  for (let i = 0; i < mono.length; i++) {
    const t = i / sr;
    mono[i] = 0.02 + 0.008 * Math.sin(2 * Math.PI * 50 * t) + (Math.sin(i * 12.9898) * 0.0004);
  }
  let z = 0.1234;
  for (let i = Math.floor(1.0 * sr); i < Math.floor(1.35 * sr); i++) {
    z = (z * 16807) % 2147483647;
    const wn = (z / 1073741823.5) - 1.0;
    const prev = mono[i - 1] ?? 0;
    mono[i] += 0.09 * (wn - 0.92 * prev);
  }
  const rt = extractRuleFeatureTrack(mono, sr, 0, 20, 10);
  const segs = postprocessRuleTrack(rt, createDefaultVadParams('standard', 'classic'), {
    audioDuration: 3.0,
    audioOffset: 0
  });
  assert.equal(segs.length, 1);
  assert.ok(Math.abs(segs[0].start - 1.0) < 0.08, `start=${segs[0].start}`);
  assert.ok(Math.abs(segs[0].end - 1.35) < 0.08, `end=${segs[0].end}`);
});

test('getDefaultVadTarget implements approved smart target recommendation rules', () => {
  const blankSingleDoc = {
    name: 'blank.TextGrid',
    xmin: 0,
    xmax: 5,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'Layer1',
        xmin: 0,
        xmax: 5,
        intervals: [{ xmin: 0, xmax: 5, text: '' }],
        points: []
      }
    ]
  };
  const t1 = getDefaultVadTarget(blankSingleDoc, null, 'all');
  assert.equal(t1.mode, 'overwrite-tier');
  assert.equal(t1.targetTierIndex, 0);

  const annotatedDoc = {
    ...blankSingleDoc,
    tiers: [
      {
        ...blankSingleDoc.tiers[0],
        intervals: [
          { xmin: 0, xmax: 2, text: 'hello' },
          { xmin: 2, xmax: 5, text: '' }
        ]
      }
    ]
  };
  const t2 = getDefaultVadTarget(annotatedDoc, null, 'all');
  assert.equal(t2.mode, 'new-tier');
  assert.equal(t2.newTierName, 'VAD');

  const t3 = getDefaultVadTarget(
    annotatedDoc,
    { kind: 'interval', tierIndex: 0, itemIndex: 1 },
    undefined
  );
  assert.equal(t3.mode, 'split-interval');
  assert.equal(t3.targetTierIndex, 0);
  assert.equal(t3.intervalIndex, 1);

  const withVad = {
    ...annotatedDoc,
    tiers: [
      ...annotatedDoc.tiers,
      { kind: 'intervalTier', name: 'VAD', xmin: 0, xmax: 5, intervals: [], points: [] },
      { kind: 'intervalTier', name: 'VAD 2', xmin: 0, xmax: 5, intervals: [], points: [] }
    ]
  };
  assert.equal(suggestUniqueVadTierName(withVad, 'VAD'), 'VAD 3');
});

test('vadWriter enforces seamless intervals, zero QA diagnostics, preserves out-of-scope text, and supports all label modes', () => {
  const baseTg = {
    name: 'field.TextGrid',
    xmin: 0,
    xmax: 10,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'word',
        xmin: 0,
        xmax: 10,
        intervals: [
          { xmin: 0, xmax: 2.0, text: '已有开头' },
          { xmin: 2.0, xmax: 7.0, text: '' },
          { xmin: 7.0, xmax: 10.0, text: '已有结尾' }
        ],
        points: []
      }
    ]
  };

  const trickySegs = [
    { start: 2.002, end: 3.10 },
    { start: 3.102, end: 3.80 },
    { start: 4.50, end: 4.503 },
    { start: 5.00, end: 6.998 }
  ];

  const splitRes = applyVadWritePlan({
    tg: baseTg,
    segments: trickySegs,
    scopeStart: 2.0,
    scopeEnd: 7.0,
    target: { mode: 'split-interval', targetTierIndex: 0, intervalIndex: 1, newTierName: 'VAD' },
    labelConfig: { mode: 'speech-silence', speechLabel: 'sounding', silenceLabel: 'silent' }
  });
  assert.equal(splitRes.ok, true);
  assert.equal(splitRes.speechCount, 3);
  assertSeamlessTier(splitRes.nextTg.tiers[0], 0, 10);
  assert.equal(splitRes.nextTg.tiers[0].intervals[0].text, '已有开头');
  assert.equal(splitRes.nextTg.tiers[0].intervals[splitRes.nextTg.tiers[0].intervals.length - 1].text, '已有结尾');
  assert.equal(scanTextGridQa(splitRes.nextTg).counts.total, 0);

  const newTierRes = applyVadWritePlan({
    tg: baseTg,
    segments: [
      { start: 2.5, end: 3.5 },
      { start: 4.2, end: 5.8 }
    ],
    scopeStart: 2.0,
    scopeEnd: 7.0,
    target: { mode: 'new-tier', targetTierIndex: 0, newTierName: 'VAD' },
    labelConfig: { mode: 'numbered', speechLabel: '', silenceLabel: '', numberPrefix: 'S' }
  });
  assert.equal(newTierRes.ok, true);
  assert.equal(newTierRes.nextTg.tiers.length, 2);
  assert.equal(newTierRes.writtenTierName, 'VAD');
  assertSeamlessTier(newTierRes.nextTg.tiers[1], 0, 10);
  const nonEmptyTexts = newTierRes.nextTg.tiers[1].intervals
    .map((iv) => iv.text)
    .filter(Boolean);
  assert.deepEqual(nonEmptyTexts, ['S1', 'S2']);
  assert.equal(scanTextGridQa(newTierRes.nextTg).counts.total, 0);

  const warn = countOverwrittenTextIntervals(
    baseTg,
    { mode: 'overwrite-tier', targetTierIndex: 0, newTierName: 'VAD' },
    0,
    10
  );
  assert.equal(warn.nonEmptyCount, 2);

  const partialOverwrite = applyVadWritePlan({
    tg: baseTg,
    segments: [{ start: 3.0, end: 4.5 }],
    scopeStart: 2.5,
    scopeEnd: 6.5,
    target: { mode: 'overwrite-tier', targetTierIndex: 0, newTierName: 'VAD' },
    labelConfig: DEFAULT_VAD_LABEL_CONFIG
  });
  assert.equal(partialOverwrite.ok, true);
  assertSeamlessTier(partialOverwrite.nextTg.tiers[0], 0, 10);
  assert.equal(partialOverwrite.nextTg.tiers[0].intervals[0].text, '已有开头');
  assert.equal(
    partialOverwrite.nextTg.tiers[0].intervals[partialOverwrite.nextTg.tiers[0].intervals.length - 1].text,
    '已有结尾'
  );
  assert.equal(scanTextGridQa(partialOverwrite.nextTg).counts.total, 0);
});

test('snapVadSegmentsZeroCrossing keeps monotonic order, avoids sub-5ms slivers, and honors AbortSignal', async () => {
  const segs = [
    { start: 1.0, end: 1.5 },
    { start: 1.52, end: 2.0 }
  ];
  const snapped = await snapVadSegmentsZeroCrossing(segs, 0.0, 3.0, async (t) => t + 0.002);
  assert.equal(snapped.length, 2);
  assert.ok(snapped[0].end <= snapped[1].start);
  assert.ok(snapped[0].end - snapped[0].start >= 0.005);
  assert.ok(snapped[1].end - snapped[1].start >= 0.005);

  const built = buildSeamlessScopeIntervals(0, 3, snapped, DEFAULT_VAD_LABEL_CONFIG);
  assert.equal(built.speechCount, 2);
  assert.equal(built.intervals[0].xmin, 0);
  assert.equal(built.intervals[built.intervals.length - 1].xmax, 3);
  assert.ok(formatVadHistoryDetail('VAD', 2, 0, 3, false).includes('检出 2 个有声段'));

  const ac = new AbortController();
  let snapCalls = 0;
  await assert.rejects(
    () =>
      snapVadSegmentsZeroCrossing(
        [
          { start: 0.2, end: 0.5 },
          { start: 0.8, end: 1.2 },
          { start: 1.5, end: 1.9 }
        ],
        0,
        2.5,
        async (t) => {
          snapCalls++;
          if (snapCalls === 2) ac.abort();
          return t;
        },
        { signal: ac.signal }
      ),
    (err) => err?.name === 'AbortError'
  );
  assert.equal(snapCalls, 2);
});

// ============================================================================
// Block 3B Regression Tests: P0-3, P0-4, P0-5, P1-2, P1-3
// ============================================================================

test('P0-3a: split-interval intersects [scopeStart, scopeEnd] with srcIv and never overwrites outside sub-intervals into silence', () => {
  const tg = {
    name: 'split_partial.TextGrid',
    xmin: 0,
    xmax: 10,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'utterance',
        xmin: 0,
        xmax: 10,
        intervals: [
          { xmin: 0, xmax: 1.0, text: 'head' },
          { xmin: 1.0, xmax: 8.0, text: 'body-note' },
          { xmin: 8.0, xmax: 10.0, text: 'tail' }
        ],
        points: []
      }
    ]
  };

  const res = applyVadWritePlan({
    tg,
    segments: [{ start: 3.4, end: 4.4 }],
    scopeStart: 3.0,
    scopeEnd: 5.0,
    target: { mode: 'split-interval', targetTierIndex: 0, intervalIndex: 1, newTierName: 'VAD' },
    labelConfig: { mode: 'speech-silence', speechLabel: 'sounding', silenceLabel: 'silent' }
  });
  assert.equal(res.ok, true);
  assert.equal(res.speechCount, 1);
  assert.equal(scanTextGridQa(res.nextTg).counts.total, 0);

  const ivs = res.nextTg.tiers[0].intervals;
  assert.deepEqual(ivs[0], { xmin: 0, xmax: 1.0, text: 'head' });
  assert.deepEqual(ivs[1], { xmin: 1.0, xmax: 3.0, text: 'body-note' });
  assert.deepEqual(ivs[2], { xmin: 3.0, xmax: 3.4, text: 'silent' });
  assert.deepEqual(ivs[3], { xmin: 3.4, xmax: 4.4, text: 'sounding' });
  assert.deepEqual(ivs[4], { xmin: 4.4, xmax: 5.0, text: 'silent' });
  assert.deepEqual(ivs[5], { xmin: 5.0, xmax: 8.0, text: '' });
  assert.deepEqual(ivs[6], { xmin: 8.0, xmax: 10.0, text: 'tail' });
});

test('P0-3b: spliceScopeIntervalsIntoTier protects pre-existing narrow/single-space intervals and prevents dual-straddle text cloning', () => {
  const srcTier = {
    kind: 'intervalTier',
    name: 'phrase',
    xmin: 0,
    xmax: 10,
    intervals: [
      { xmin: 0, xmax: 0.5, text: '' },
      { xmin: 0.5, xmax: 0.503, text: '' },
      { xmin: 0.503, xmax: 1.0, text: ' ' },
      { xmin: 1.0, xmax: 8.0, text: '跨双边界原文' },
      { xmin: 8.0, xmax: 10.0, text: '末尾' }
    ],
    points: []
  };

  const { intervals: built } = buildSeamlessScopeIntervals(
    2.0,
    6.0,
    [{ start: 2.8, end: 4.2 }],
    DEFAULT_VAD_LABEL_CONFIG
  );
  const spliced = spliceScopeIntervalsIntoTier(srcTier, 2.0, 6.0, built);

  assert.deepEqual(spliced[1], { xmin: 0.5, xmax: 0.503, text: '' });
  assert.deepEqual(spliced[2], { xmin: 0.503, xmax: 1.0, text: ' ' });
  assert.deepEqual(spliced[3], { xmin: 1.0, xmax: 2.0, text: '跨双边界原文' });
  const rightRemnant = spliced.find((iv) => Math.abs(iv.xmin - 6.0) < 1e-6);
  assert.ok(rightRemnant);
  assert.equal(rightRemnant.text, '');

  const spaceStraddleTg = {
    name: 'space.TextGrid',
    xmin: 0,
    xmax: 5,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'pauses',
        xmin: 0,
        xmax: 5,
        intervals: [
          { xmin: 0, xmax: 1.998, text: 'ok' },
          { xmin: 1.998, xmax: 3.5, text: ' ' },
          { xmin: 3.5, xmax: 5.0, text: '' }
        ],
        points: []
      }
    ]
  };
  assert.equal(
    countOverwrittenTextIntervals(
      spaceStraddleTg,
      { mode: 'overwrite-tier', targetTierIndex: 0, newTierName: 'VAD' },
      2.0,
      4.5
    ).nonEmptyCount,
    1
  );

  const spaceWrite = applyVadWritePlan({
    tg: spaceStraddleTg,
    segments: [{ start: 2.4, end: 3.2 }],
    scopeStart: 2.0,
    scopeEnd: 4.5,
    target: { mode: 'overwrite-tier', targetTierIndex: 0, newTierName: 'VAD' },
    labelConfig: DEFAULT_VAD_LABEL_CONFIG
  });
  assert.equal(spaceWrite.ok, true);
  const spaceIv = spaceWrite.nextTg.tiers[0].intervals.find((iv) => iv.text === ' ');
  assert.ok(spaceIv, 'single-space interval must be preserved, not popped as empty');
  assert.ok(spaceIv.xmax - spaceIv.xmin >= 0.005 - 1e-9);
});

test('P0-3c: sub-5ms scope rejection and sub-5ms boundary remnant widening guarantee 100% scanTextGridQa pass', () => {
  const tg = {
    name: 'micro_guard.TextGrid',
    xmin: 0,
    xmax: 4,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'tier1',
        xmin: 0,
        xmax: 4,
        intervals: [
          { xmin: 0, xmax: 1.998, text: '' },
          { xmin: 1.998, xmax: 2.5, text: 'keepMe' },
          { xmin: 2.5, xmax: 4, text: '' }
        ],
        points: []
      }
    ]
  };

  for (const mode of ['new-tier', 'overwrite-tier', 'split-interval']) {
    const r = applyVadWritePlan({
      tg,
      segments: [],
      scopeStart: 2.0,
      scopeEnd: 2.003,
      target: { mode, targetTierIndex: 0, intervalIndex: 1, newTierName: 'VAD' },
      labelConfig: DEFAULT_VAD_LABEL_CONFIG
    });
    assert.equal(r.ok, false);
    assert.match(r.reason ?? '', /至少 5 ms/);
  }
  assert.equal(buildSeamlessScopeIntervals(1.0, 1.003, [], DEFAULT_VAD_LABEL_CONFIG).intervals.length, 0);

  const tightRes = applyVadWritePlan({
    tg,
    segments: [{ start: 2.0, end: 2.006 }],
    scopeStart: 2.0,
    scopeEnd: 2.006,
    target: { mode: 'overwrite-tier', targetTierIndex: 0, newTierName: 'VAD' },
    labelConfig: DEFAULT_VAD_LABEL_CONFIG
  });
  assert.equal(tightRes.ok, true);
  assertSeamlessTier(tightRes.nextTg.tiers[0], 0, 4);
  assert.equal(scanTextGridQa(tightRes.nextTg).counts.total, 0);
});

test('P0-4: sync detectSpeechSegments prevents zero-crossing overlap and clamp blocks NaN from marking full file as speech', () => {
  const sr = 16000;
  const mono = new Float32Array(sr * 2);
  for (let i = Math.floor(0.30 * sr); i < Math.floor(0.60 * sr); i++) {
    mono[i] = 0.45 * Math.sin((2 * Math.PI * 240 * i) / sr);
  }
  for (let i = Math.floor(0.85 * sr); i < Math.floor(1.15 * sr); i++) {
    mono[i] = 0.45 * Math.sin((2 * Math.PI * 240 * i) / sr);
  }

  const synced = detectSpeechSegments(mono, sr, {
    mergeGapMs: 100,
    padMs: 10,
    snapZeroCrossing: (t) => {
      if (t > 0.55 && t < 0.70) return 0.84;
      if (t > 0.75 && t < 0.95) return 0.70;
      return t;
    }
  });
  assert.equal(synced.length, 2);
  assert.ok(
    synced[0].end <= synced[1].start,
    `expected monotonic non-overlapping segments, got ${synced[0].end} > ${synced[1].start}`
  );
  assert.ok(synced[0].end - synced[0].start >= 0.005);
  assert.ok(synced[1].end - synced[1].start >= 0.005);

  const silentPosterior = makePosteriorTrack(300, () => ({ vad: 5, obs: 0, stop: 0 }));
  const nanNeuralParams = {
    ...createDefaultVadParams('standard', 'neural'),
    highProbTh: Number.NaN,
    lowProbTh: Number.NaN,
    obsProtectTh: Number.NaN,
    minSpeechMs: Number.NaN,
    mergeGapMs: Number.NaN,
    padMs: Number.NaN
  };
  assert.deepEqual(
    postprocessNeuralTrack(silentPosterior, nanNeuralParams, { audioDuration: 3.0 }),
    []
  );
});

test('P0-5 & P1-2: vadCache retries mid-flight generation change, throws VadCacheStaleError on excess churn, isolates neuralModelKey while keeping ruleTrack, and notifies subscribers', async () => {
  localStorage.clear();
  setVadNeuralModelFingerprint(null);
  invalidateVadCache(901);

  let notifyCount = 0;
  const unsub = subscribeVadCacheGeneration(() => {
    notifyCount += 1;
  });
  const genBefore = getVadCacheGeneration();
  invalidateAllVadCaches();
  assert.equal(getVadCacheGeneration(), genBefore + 1);
  assert.equal(notifyCount, 1);
  unsub();
  invalidateAllVadCaches();
  assert.equal(notifyCount, 1, 'unsubscribed listener must not be called');

  const sr = 16000;
  const pcm = new Float32Array(sr * 1);
  for (let i = 2000; i < 8000; i++) pcm[i] = 0.3 * Math.sin((2 * Math.PI * 200 * i) / sr);
  const fakeBuf = makeFakeAudioBuffer(pcm, sr);

  __setMockVadBridge({
    async extractVadPosteriorsChunk(_sid, startSec, endSec) {
      const count = Math.round((endSec - startSec) * 100);
      return {
        hopMs: 10,
        originSec: startSec,
        numFrames: count,
        pVad: new Uint8Array(count).fill(111),
        pObstruent: new Uint8Array(count),
        pStopCl: new Uint8Array(count)
      };
    }
  });

  await ensureRuleVadTrack({ sessionId: 901, audioBuffer: fakeBuf, audioDuration: 1.0 });
  await ensureRuleVadTrack({ sessionId: null, audioBuffer: fakeBuf, audioDuration: 1.0 });
  await ensureNeuralVadTrack({ sessionId: 901, audioBuffer: fakeBuf, audioDuration: 1.0 });
  assert.ok(getCachedVadTracks(901, fakeBuf).neuralTrack);
  assert.ok(getCachedVadTracks(901, fakeBuf).ruleTrack);

  localStorage.setItem('tg_active_models_v1', JSON.stringify({ segId: null, vadId: 'mdl_vad_custom_1' }));
  invalidateAllVadCaches();

  const afterSessionSwitch = getCachedVadTracks(901, fakeBuf);
  assert.equal(afterSessionSwitch.neuralTrack, null, 'neuralTrack must be invalidated on model switch');
  assert.ok(afterSessionSwitch.ruleTrack, 'classic ruleTrack must survive neural model switch');
  const afterBufSwitch = getCachedVadTracks(null, fakeBuf);
  assert.equal(afterBufSwitch.neuralTrack, null);
  assert.ok(afterBufSwitch.ruleTrack, 'WeakMap AudioBuffer ruleTrack must also survive');

  let switchedOnce = false;
  __setMockVadBridge({
    async extractVadPosteriorsChunk(_sid, startSec, endSec) {
      const count = Math.round((endSec - startSec) * 100);
      const fillVal = switchedOnce ? 210 : 70;
      if (!switchedOnce && startSec === 0) {
        switchedOnce = true;
        invalidateAllVadCaches();
      }
      return {
        hopMs: 10,
        originSec: startSec,
        numFrames: count,
        pVad: new Uint8Array(count).fill(fillVal),
        pObstruent: new Uint8Array(count),
        pStopCl: new Uint8Array(count)
      };
    }
  });

  const retriedTrack = await ensureNeuralVadTrack({
    sessionId: 902,
    audioDuration: 90.0,
    chunkSec: 30
  });
  assert.equal(retriedTrack.numFrames, 9000);
  assert.equal(retriedTrack.pVad[0], 210, 'must reflect new model generation');
  assert.equal(retriedTrack.pVad[4500], 210, 'middle chunk must NOT be zero-padded');
  assert.equal(retriedTrack.pVad[8999], 210, 'final chunk must NOT be zero-padded');

  __setMockVadBridge({
    async extractVadPosteriorsChunk(_sid, startSec, endSec) {
      invalidateAllVadCaches();
      const count = Math.round((endSec - startSec) * 100);
      return {
        hopMs: 10,
        originSec: startSec,
        numFrames: count,
        pVad: new Uint8Array(count).fill(99),
        pObstruent: new Uint8Array(count),
        pStopCl: new Uint8Array(count)
      };
    }
  });

  await assert.rejects(
    () => ensureNeuralVadTrack({ sessionId: 903, audioDuration: 60.0, chunkSec: 30 }),
    (err) => err instanceof VadCacheStaleError && err.name === 'VadCacheStaleError'
  );
});

test('P1-3: classic rule track preserves borderline 60ms burst without -5ms bias and >34s neural path splits internal pause valleys', async () => {
  // 1a. Bare RuleFeatureTrack with 6 active frames (r0=50..r1=56 -> 60ms)
  const numFrames = 150;
  const logE = new Float32Array(numFrames).fill(-70);
  const zcr = new Float32Array(numFrames).fill(0.05);
  for (let f = 50; f < 56; f++) {
    logE[f] = -15;
  }
  const bareRuleTrack = {
    hopMs: 10,
    frameMs: 20,
    originSec: 0,
    durationSec: 1.51,
    numFrames,
    logE,
    zcr,
    noiseFloorDb: -70,
    peakEnergyDb: -15,
    pNorm: new Uint8Array(numFrames)
  };
  const ruleParams = createDefaultVadParams('standard', 'classic');
  ruleParams.minSpeechMs = 60;
  ruleParams.padMs = 0;

  const bareSegs = postprocessRuleTrack(bareRuleTrack, ruleParams, { audioDuration: 1.51 });
  assert.equal(bareSegs.length, 1, '6-frame (60ms) burst must survive minSpeechMs=60');
  assert.ok(Math.abs(bareSegs[0].start - 0.505) < 1e-6, `start=${bareSegs[0].start}`);
  assert.ok(Math.abs(bareSegs[0].end - 0.565) < 1e-6, `end=${bareSegs[0].end}`);

  // 1b. Rich-DSP RuleFeatureTrack on a realistic 60ms harmonic vowel syllable (F0=200Hz + F1=600Hz + F2=1500Hz):
  //     active frames trimmed to 6 frames (60ms), which previously shrank to 50ms < 60ms and got dropped!
  const sr = 16000;
  const monoShort = new Float32Array(sr * 2);
  for (let i = Math.floor(0.80 * sr); i < Math.floor(0.86 * sr); i++) {
    const t = i / sr;
    monoShort[i] =
      0.32 * Math.sin(2 * Math.PI * 200 * t) +
      0.24 * Math.sin(2 * Math.PI * 600 * t) +
      0.12 * Math.sin(2 * Math.PI * 1500 * t);
  }
  const richTrack = extractRuleFeatureTrack(monoShort, sr, 0, 20, 10);
  const richSegs = postprocessRuleTrack(richTrack, ruleParams, { audioDuration: 2.0 });
  assert.equal(richSegs.length, 1, 'borderline 60ms harmonic vowel syllable must survive minSpeechMs=60');
  assert.ok(richSegs[0].end - richSegs[0].start >= 0.060 - 1e-6);

  // 2. > 34s chunked neural path in detectSpeechSegmentsAsync splits internal pause valleys >= splitGapMs
  const longDur = 36.0;
  const longPcm = new Float32Array(sr * longDur);
  __setMockVadBridge({
    async extractVadPosteriorsPcm(samples, sampleRate, originSec = 0) {
      const n = Math.round((samples.length / sampleRate) * 100);
      const pVad = new Uint8Array(n).fill(5);
      const pObstruent = new Uint8Array(n);
      const pStopCl = new Uint8Array(n);
      for (let k = 0; k < n; k++) {
        const t = originSec + k * 0.01;
        if ((t >= 10.0 - 1e-6 && t < 11.0 - 1e-6) || (t >= 11.30 - 1e-6 && t < 12.30 - 1e-6)) {
          pVad[k] = 220;
        } else if (t >= 11.0 - 1e-6 && t < 11.30 - 1e-6) {
          pVad[k] = 56;
        }
      }
      return {
        hopMs: 10,
        originSec,
        numFrames: n,
        pVad,
        pObstruent,
        pStopCl
      };
    }
  });

  const longSegs = await detectSpeechSegmentsAsync(longPcm, sr, {
    engineMode: 'neural',
    splitGapMs: 250,
    mergeGapMs: 180,
    padMs: 0
  });
  assert.equal(
    longSegs.length,
    2,
    `expected >34s chunked neural VAD to split 300ms internal valley >= 250ms into 2 segments, got ${longSegs.length}`
  );
  assert.ok(Math.abs(longSegs[0].start - 10.0) < 0.02);
  assert.ok(Math.abs(longSegs[0].end - 11.0) < 0.02);
  assert.ok(Math.abs(longSegs[1].start - 11.3) < 0.02);
  assert.ok(Math.abs(longSegs[1].end - 12.3) < 0.02);
});
