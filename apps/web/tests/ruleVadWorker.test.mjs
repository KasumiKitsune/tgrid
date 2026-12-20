import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// Lightweight browser storage + ESM loader hooks (matching vadPostprocess.test.mjs)
// so vad.ts and vadCache.ts can be imported directly under Node.js.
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
  'virtual:rule-vad-test-bridge': \`
    let currentBridge = {
      async detectSpeechSegmentsNn() {
        throw new Error('simulated neural failure');
      },
      async extractVadPosteriorsChunk() {
        throw new Error('simulated neural failure');
      },
      async extractVadPosteriorsPcm() {
        throw new Error('simulated neural failure');
      }
    };
    export function isTauriRuntime() { return false; }
    export function getPlatformBridge() { return currentBridge; }
  \`,
  'virtual:rule-vad-test-editor-store': \`
    const state = { acousticEngineMode: 'classic' };
    export const useEditorStore = {
      getState: () => state,
      setState(patch) { Object.assign(state, patch); }
    };
  \`
};

export async function resolve(specifier, context, nextResolve) {
  if (
    specifier.endsWith('/PlatformBridge') ||
    specifier.endsWith('/PlatformBridge.ts')
  ) {
    return { url: 'virtual:rule-vad-test-bridge', shortCircuit: true };
  }
  if (
    specifier.endsWith('/useEditorStore') ||
    specifier.endsWith('/useEditorStore.ts')
  ) {
    return { url: 'virtual:rule-vad-test-editor-store', shortCircuit: true };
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

const {
  extractRuleFeatureTrack,
  VAD_PROB_FRAME_MS_SYMBOL
} = await import('../src/audio/vadPostprocess.ts');
const { collectRuleTrackTransferables } = await import('../src/audio/ruleVadWorker.ts');
const {
  RuleVadWorkerClient,
  extractRuleFeatureTrackAsync,
  setDefaultRuleVadWorkerClient
} = await import('../src/audio/ruleVadWorkerClient.ts');
const {
  ensureRuleVadTrack,
  getCachedVadTracks,
  invalidateAllVadCaches
} = await import('../src/audio/vadCache.ts');
const {
  detectSpeechSegments,
  detectSpeechSegmentsAsync
} = await import('../src/audio/vad.ts');

/**
 * Deterministic speech + sibilant + silence fixture for bit-for-bit comparison.
 */
function makeSpeechFixture(sampleRate = 16000, durationSec = 2.5) {
  const len = Math.round(sampleRate * durationSec);
  const pcm = new Float32Array(len);
  let seed = 0x12345678;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    let sample = 0.002 * nextRand();
    // Voiced vowel burst [0.35s, 1.05s]
    if (t >= 0.35 && t <= 1.05) {
      sample +=
        0.22 * Math.sin(2 * Math.PI * 165 * t) +
        0.14 * Math.sin(2 * Math.PI * 660 * t) +
        0.08 * Math.sin(2 * Math.PI * 1320 * t);
    }
    // Second burst with high-frequency sibilant tail [1.50s, 2.15s]
    if (t >= 1.5 && t <= 1.95) {
      sample +=
        0.2 * Math.sin(2 * Math.PI * 190 * t) +
        0.12 * Math.sin(2 * Math.PI * 760 * t);
    } else if (t > 1.95 && t <= 2.15) {
      sample += 0.08 * nextRand() * Math.sin(2 * Math.PI * 4200 * t);
    }
    pcm[i] = sample;
  }
  return pcm;
}

/**
 * In-process mock Web Worker enforcing real structuredClone + Transferable
 * detachment semantics on both incoming requests and outgoing responses.
 */
class MockRuleVadWorker {
  constructor() {
    this.onmessage = null;
    this.onerror = null;
    this.onmessageerror = null;
    this.terminated = false;
    this.paused = false;
    this.requestTransfers = [];
    this.responseTransfers = [];
    this.progressMessagesSent = 0;
  }

  postMessage(msg, transfer = []) {
    if (this.terminated) return;
    const clonedReq = structuredClone(msg, { transfer });
    this.requestTransfers.push(transfer.length);
    if (this.paused) return;

    setTimeout(() => {
      if (this.terminated) return;
      try {
        const track = extractRuleFeatureTrack(
          clonedReq.mono,
          clonedReq.sampleRate,
          clonedReq.originSec,
          clonedReq.frameMs,
          clonedReq.hopMs,
          (progress) => {
            if (this.terminated) return;
            this.progressMessagesSent++;
            this.onmessage?.({
              data: structuredClone({ type: 'progress', id: clonedReq.id, progress })
            });
          }
        );
        if (this.terminated) return;
        const resTransfer = collectRuleTrackTransferables(track);
        this.responseTransfers.push(resTransfer.length);
        const clonedRes = structuredClone(
          { type: 'result', id: clonedReq.id, track },
          { transfer: resTransfer }
        );
        this.onmessage?.({ data: clonedRes });
      } catch (err) {
        if (this.terminated) return;
        const message = err instanceof Error ? err.message : String(err);
        this.onmessage?.({
          data: { type: 'error', id: clonedReq.id, error: message }
        });
      }
    }, 0);
  }

  triggerCrash(message = 'simulated worker OOM') {
    this.onerror?.({ message });
  }

  terminate() {
    this.terminated = true;
  }
}

const RULE_TRACK_ARRAY_KEYS = [
  'logE',
  'zcr',
  'pNorm',
  'speechDb',
  'localSnrDb',
  'voicing',
  'sibilantScore',
  'formantRatioDb',
  'sfm',
  'crestDb',
  'onsetJumpDb',
  'specFlux'
];

function assertTracksBitIdentical(actual, expected) {
  assert.equal(actual.hopMs, expected.hopMs);
  assert.equal(actual.frameMs, expected.frameMs);
  assert.equal(actual.originSec, expected.originSec);
  assert.equal(actual.durationSec, expected.durationSec);
  assert.equal(actual.numFrames, expected.numFrames);
  assert.equal(actual.noiseFloorDb, expected.noiseFloorDb);
  assert.equal(actual.peakEnergyDb, expected.peakEnergyDb);

  for (const key of RULE_TRACK_ARRAY_KEYS) {
    const a = actual[key];
    const b = expected[key];
    assert.ok(a, `actual.${key} must exist`);
    assert.ok(b, `expected.${key} must exist`);
    assert.equal(a.length, b.length, `${key} length mismatch`);
    for (let i = 0; i < b.length; i++) {
      assert.equal(a[i], b[i], `${key}[${i}] mismatch`);
    }
  }
}

test('extractRuleFeatureTrackAsync matches sync baseline bit-for-bit, transfers all 12 arrays, preserves caller PCM, re-tags pNorm, and emits incremental progress', async () => {
  const sr = 16000;
  const mono = makeSpeechFixture(sr, 2.5);
  const sampleBefore = mono[12345];
  const expected = extractRuleFeatureTrack(mono, sr, 0.25, 20, 10);

  const mockWorker = new MockRuleVadWorker();
  const client = new RuleVadWorkerClient({ createWorker: () => mockWorker });
  const progressEvents = [];

  const actual = await extractRuleFeatureTrackAsync(mono, sr, 0.25, 20, 10, {
    client,
    onProgress: (p) => progressEvents.push(p)
  });

  // Caller PCM must remain attached and readable
  assert.equal(mono.byteLength, sr * 2.5 * 4);
  assert.equal(mono[12345], sampleBefore);

  // Worker transfer counts: 1 PCM buffer in, all 12 typed array buffers out
  assert.deepEqual(mockWorker.requestTransfers, [1]);
  assert.deepEqual(mockWorker.responseTransfers, [12]);

  // Bit-for-bit numerical equivalence across all 12 typed arrays and scalars
  assertTracksBitIdentical(actual, expected);

  // VAD_PROB_FRAME_MS_SYMBOL must be re-applied on the main thread after structuredClone
  assert.equal(actual.pNorm[VAD_PROB_FRAME_MS_SYMBOL], 20);

  // Incremental progress events fired across stages with monotonic ratios
  assert.ok(progressEvents.length >= 5, `expected >= 5 progress events, got ${progressEvents.length}`);
  assert.ok(progressEvents[0].ratio > 0 && progressEvents[0].ratio < 1);
  assert.equal(progressEvents[progressEvents.length - 1].ratio, 1);
  for (let i = 1; i < progressEvents.length; i++) {
    assert.ok(progressEvents[i].ratio >= progressEvents[i - 1].ratio);
  }

  // Subarray slice also must not detach parent buffer
  const slice = mono.subarray(4000, 20000);
  const expectedSlice = extractRuleFeatureTrack(slice, sr, 0, 20, 10);
  const actualSlice = await extractRuleFeatureTrackAsync(slice, sr, 0, 20, 10, { client });
  assert.equal(mono.byteLength, sr * 2.5 * 4, 'parent buffer of subarray must remain attached');
  assertTracksBitIdentical(actualSlice, expectedSlice);

  client.dispose();
});

test('AbortSignal mid-extraction terminates worker immediately, rejects with AbortError, and lazily respawns a clean worker', async () => {
  const workers = [];
  const client = new RuleVadWorkerClient({
    createWorker: () => {
      const w = new MockRuleVadWorker();
      if (workers.length === 0) {
        w.paused = true;
      }
      workers.push(w);
      return w;
    }
  });

  const sr = 16000;
  const mono = makeSpeechFixture(sr, 1.2);

  // 1. Pre-aborted signal rejects immediately without spawning a worker
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    extractRuleFeatureTrackAsync(mono, sr, 0, 20, 10, {
      client,
      signal: preAborted.signal
    }),
    (err) => err?.name === 'AbortError'
  );
  assert.equal(workers.length, 0, 'pre-aborted request must not spawn a worker');

  // 2. Abort mid-extraction terminates active worker immediately
  const controller = new AbortController();
  const inFlight = extractRuleFeatureTrackAsync(mono, sr, 0, 20, 10, {
    client,
    signal: controller.signal
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(workers.length, 1);
  assert.equal(workers[0].terminated, false);
  assert.equal(client.isWorkerAlive, true);

  const t0 = performance.now();
  controller.abort();
  await assert.rejects(inFlight, (err) => err?.name === 'AbortError');
  const settleMs = performance.now() - t0;
  assert.ok(settleMs < 50, `abort settlement should be < 50ms, took ${settleMs.toFixed(1)}ms`);
  assert.equal(workers[0].terminated, true, 'aborted worker must be terminated');
  assert.equal(client.isWorkerAlive, false);
  assert.equal(client.pendingCount, 0);

  // 3. Subsequent extraction lazily respawns a fresh worker and succeeds
  const expected = extractRuleFeatureTrack(mono, sr, 0, 20, 10);
  const recovered = await extractRuleFeatureTrackAsync(mono, sr, 0, 20, 10, { client });
  assert.equal(workers.length, 2, 'must spawn a replacement worker after abort');
  assert.equal(workers[1].terminated, false);
  assertTracksBitIdentical(recovered, expected);
  assert.equal(recovered.pNorm[VAD_PROB_FRAME_MS_SYMBOL], 20);

  client.dispose();
});

test('RuleVadWorkerClient recovers from worker crash and spawns a fresh worker on next request', async () => {
  const workers = [];
  const client = new RuleVadWorkerClient({
    createWorker: () => {
      const w = new MockRuleVadWorker();
      if (workers.length === 0) {
        w.paused = true;
      }
      workers.push(w);
      return w;
    }
  });

  const sr = 16000;
  const mono = makeSpeechFixture(sr, 1.0);
  const p1 = extractRuleFeatureTrackAsync(mono, sr, 0, 20, 10, { client });
  await new Promise((r) => setTimeout(r, 0));
  workers[0].triggerCrash('simulated OOM');

  await assert.rejects(p1, /rule-vad worker crashed: simulated OOM/);
  assert.equal(workers[0].terminated, true);
  assert.equal(client.pendingCount, 0);

  const expected = extractRuleFeatureTrack(mono, sr, 0, 20, 10);
  const actual = await extractRuleFeatureTrackAsync(mono, sr, 0, 20, 10, { client });
  assert.equal(workers.length, 2);
  assertTracksBitIdentical(actual, expected);

  client.dispose();
});

test('RuleVadWorkerClient falls back cleanly to in-thread execution when Worker is undefined or creation throws', async () => {
  assert.equal(typeof globalThis.Worker, 'undefined');
  const sr = 16000;
  const mono = makeSpeechFixture(sr, 1.0);
  const expected = extractRuleFeatureTrack(mono, sr, 0, 20, 10);

  // 1. Default Node.js environment without Worker
  const noWorkerClient = new RuleVadWorkerClient();
  const progress1 = [];
  const track1 = await extractRuleFeatureTrackAsync(mono, sr, 0, 20, 10, {
    client: noWorkerClient,
    onProgress: (p) => progress1.push(p)
  });
  assert.equal(noWorkerClient.executionMode, 'direct');
  assertTracksBitIdentical(track1, expected);
  assert.equal(track1.pNorm[VAD_PROB_FRAME_MS_SYMBOL], 20);
  assert.ok(progress1.length >= 5);

  // 2. Worker factory throws (e.g. CSP restriction)
  const throwingClient = new RuleVadWorkerClient({
    createWorker: () => {
      throw new Error('CSP blocked worker creation');
    }
  });
  const track2 = await extractRuleFeatureTrackAsync(mono, sr, 0, 20, 10, {
    client: throwingClient
  });
  assert.equal(throwingClient.executionMode, 'direct');
  assertTracksBitIdentical(track2, expected);
});

test('ensureRuleVadTrack uses worker, preserves single-channel AudioBuffer, reports progress, and isolates ruleTrack from neural cache invalidation', async () => {
  const sr = 16000;
  const channel0 = makeSpeechFixture(sr, 2.0);
  const sampleBefore = channel0[8000];
  const mockAudioBuffer = {
    numberOfChannels: 1,
    length: channel0.length,
    sampleRate: sr,
    duration: channel0.length / sr,
    getChannelData: (idx) => {
      assert.equal(idx, 0);
      return channel0;
    }
  };

  const mockWorker = new MockRuleVadWorker();
  const client = new RuleVadWorkerClient({ createWorker: () => mockWorker });
  setDefaultRuleVadWorkerClient(client);

  try {
    const progressUpdates = [];
    const track = await ensureRuleVadTrack({
      sessionId: 77701,
      audioBuffer: mockAudioBuffer,
      audioDuration: mockAudioBuffer.duration,
      onProgress: (p) => progressUpdates.push(p)
    });

    // Single-channel AudioBuffer samples remain attached and readable
    assert.equal(channel0.byteLength, sr * 2.0 * 4);
    assert.equal(channel0[8000], sampleBefore);

    // Worker ran once and transferred all 12 arrays
    assert.equal(mockWorker.requestTransfers.length, 1);
    assert.deepEqual(mockWorker.responseTransfers, [12]);

    // Exact equivalence + Symbol tag preserved
    const expected = extractRuleFeatureTrack(channel0, sr, 0, 20, 10);
    assertTracksBitIdentical(track, expected);
    assert.equal(track.pNorm[VAD_PROB_FRAME_MS_SYMBOL], 20);

    // Progress updated incrementally before completion
    assert.ok(progressUpdates.length >= 5);
    assert.equal(progressUpdates[0].ratio, 0);
    assert.ok(progressUpdates.some((p) => p.ratio > 0 && p.ratio < 1));
    assert.equal(progressUpdates[progressUpdates.length - 1].ratio, 1);

    // Neural cache invalidation must preserve cached ruleTrack
    invalidateAllVadCaches();
    const cached = getCachedVadTracks(77701, mockAudioBuffer);
    assert.equal(cached.ruleTrack, track);

    // Second call hits cache without posting another worker request
    const cachedTrack = await ensureRuleVadTrack({
      sessionId: 77701,
      audioBuffer: mockAudioBuffer,
      audioDuration: mockAudioBuffer.duration
    });
    assert.equal(cachedTrack, track);
    assert.equal(mockWorker.requestTransfers.length, 1);
  } finally {
    setDefaultRuleVadWorkerClient(null);
  }
});

test('detectSpeechSegmentsAsync routes classic mode and neural fallback through worker without detaching caller PCM', async () => {
  const sr = 16000;
  const mono = makeSpeechFixture(sr, 2.5);
  const sampleBefore = mono[10000];
  const syncSegs = detectSpeechSegments(mono, sr);
  assert.ok(syncSegs.length >= 2, `expected >= 2 speech segments, got ${syncSegs.length}`);

  const mockWorker = new MockRuleVadWorker();
  const client = new RuleVadWorkerClient({ createWorker: () => mockWorker });
  setDefaultRuleVadWorkerClient(client);

  try {
    // 1. Classic mode
    const classicProgress = [];
    const classicSegs = await detectSpeechSegmentsAsync(mono, sr, {
      engineMode: 'classic',
      onProgress: (done, total) => classicProgress.push([done, total])
    });
    assert.deepEqual(classicSegs, syncSegs);
    assert.equal(mono.byteLength, sr * 2.5 * 4);
    assert.equal(mono[10000], sampleBefore);
    assert.equal(mockWorker.requestTransfers.length, 1);
    assert.ok(classicProgress.length >= 5);

    // 2. Neural mode failure falls back to worker-offloaded rule VAD
    const fallbackSegs = await detectSpeechSegmentsAsync(mono, sr, {
      engineMode: 'neural'
    });
    assert.deepEqual(fallbackSegs, syncSegs);
    assert.equal(mockWorker.requestTransfers.length, 2);
  } finally {
    setDefaultRuleVadWorkerClient(null);
  }
});
