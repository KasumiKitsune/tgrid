import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

// Install minimal browser globals + ESM hooks so plugins/host.ts, plugins/localLoader.ts,
// plugins/types.ts, and plugins/audioEncode.ts can be imported and tested directly under `node --test`.
const localStorageBacking = new Map();
globalThis.localStorage = {
  get length() {
    return localStorageBacking.size;
  },
  key(index) {
    return Array.from(localStorageBacking.keys())[index] ?? null;
  },
  getItem(key) {
    return localStorageBacking.has(key) ? localStorageBacking.get(key) : null;
  },
  setItem(key, value) {
    localStorageBacking.set(String(key), String(value));
  },
  removeItem(key) {
    localStorageBacking.delete(String(key));
  },
  clear() {
    localStorageBacking.clear();
  }
};

const STUB_MODULES = {
  'virtual:stub-platform-bridge': `
    let mockBridge = {
      async buildZipStore() { return new Uint8Array(); },
      async openExternalUrl() {},
      async loadPcmSession(samples, sampleRate, offset) {
        return {
          sessionId: 42,
          sampleRate,
          sampleCount: samples.length,
          duration: samples.length / sampleRate,
          offset,
          peakAmplitude: 0.5,
          specMaxDb: -12,
          f0Floor: 70,
          f0Ceil: 360,
          pitchTrack: [{ t: offset + 0.01, f0: 180 }],
          formantTrack: [{ t: offset + 0.01, freqs: [500, 1500, 2500] }]
        };
      },
      async removeAudioSession() {}
    };
    export function __setMockPlatformBridge(next) {
      mockBridge = { ...mockBridge, ...next };
    }
    export function isTauriRuntime() { return false; }
    export function getPlatformBridge() { return mockBridge; }
  `,
  'virtual:stub-editor-store': `
    const listeners = new Set();
    const state = {
      tabs: [],
      activeTabId: 'tab-1',
      tg: { name: 'test.TextGrid', xmin: 0, xmax: 1, tiers: [] },
      filename: 'test.TextGrid',
      currentFilePath: null,
      selection: null,
      multiSelection: [],
      lastActiveTierIndex: 0,
      hiddenTierIndices: [],
      viewDomain: null,
      playRange: null,
      currentTime: 0,
      mode: 'edit',
      docVersion: 1,
      ribbonTab: 'annotate',
      audioName: 'sample.wav',
      audioSampleRate: 16000,
      audioDuration: 1.0,
      audioOffset: 0,
      audioFilePath: null,
      analysis: null,
      f0RangeMode: 'auto',
      f0RangeCustom: [75, 450],
      setRibbonTab(t) { state.ribbonTab = t; },
      setSidebarTab() {},
      setSidebarOpen() {},
      showToast() {},
      setPlaybackTime() {},
      setViewDomain() {},
      setSelection() {},
      commitTgMutation() { return false; }
    };
    export const useEditorStore = {
      getState: () => state,
      setState(patch) {
        const next = typeof patch === 'function' ? patch(state) : patch;
        Object.assign(state, next);
        for (const fn of Array.from(listeners)) {
          fn(state);
        }
      },
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      }
    };
  `,
  'virtual:stub-tab-audio': `
    export function getTabAudioBuffer() { return null; }
  `,
  'virtual:stub-vad-cache': `
    export function invalidateAllVadCaches() {}
    export function mixAudioBufferToMono() { return new Float32Array(0); }
  `,
  'virtual:stub-acoustic-snap': `
    export function invalidateAcousticSnapCache() {}
  `,
  'virtual:stub-corpus-adapter': `
    const adapters = new Map();
    export function __setMockCorpusAdapter(projectId, adapter) {
      if (adapter) adapters.set(projectId, adapter);
      else adapters.delete(projectId);
    }
    export function getCorpusAdapter(projectId) {
      return adapters.get(projectId) ?? null;
    }
  `
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('/PlatformBridge') || specifier.endsWith('/PlatformBridge.ts')) {
      return { url: 'virtual:stub-platform-bridge', shortCircuit: true };
    }
    if (specifier.endsWith('/useEditorStore') || specifier.endsWith('/useEditorStore.ts')) {
      return { url: 'virtual:stub-editor-store', shortCircuit: true };
    }
    if (specifier.endsWith('/tabAudioStore')) {
      return { url: 'virtual:stub-tab-audio', shortCircuit: true };
    }
    if (specifier.endsWith('/vadCache')) {
      return { url: 'virtual:stub-vad-cache', shortCircuit: true };
    }
    if (specifier.endsWith('/acousticSnapClient')) {
      return { url: 'virtual:stub-acoustic-snap', shortCircuit: true };
    }
    if (specifier.endsWith('/workspaceAdapter')) {
      return { url: 'virtual:stub-corpus-adapter', shortCircuit: true };
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const base = path.resolve(parentDir, specifier);
      if (!path.extname(base)) {
        for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
          if (existsSync(base + ext)) {
            return { url: pathToFileURL(base + ext).href, shortCircuit: true };
          }
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url in STUB_MODULES) {
      return {
        format: 'module',
        source: STUB_MODULES[url],
        shortCircuit: true
      };
    }
    return nextLoad(url, context);
  }
});

const { encodeMonoPcmToWav, probeWavDurationBytes } = await import('../src/plugins/audioEncode.ts');
const { ALL_PLUGIN_PERMISSIONS, PLUGIN_PERMISSION_LABELS } = await import('../src/plugins/types.ts');
const {
  parseLocalPluginSingleJs,
  resolveLocalPluginTrustState
} = await import('../src/plugins/localLoader.ts');
const {
  clearPluginHostBridgeHooks,
  detectHostCapabilities,
  getPluginModalMount,
  pluginHost,
  setPluginHostBridgeHooks,
  setPluginModalCleanup,
  usePluginStore
} = await import('../src/plugins/host.ts');
const { useEditorStore } = await import('../src/store/useEditorStore.ts');
const { __setMockPlatformBridge } = await import('../src/bridge/PlatformBridge.ts');

function readAscii(bytes, offset, len) {
  return String.fromCharCode(...bytes.subarray(offset, offset + len));
}

function makeSampleSummary(overrides = {}) {
  return {
    sessionId: 7,
    sampleRate: 16000,
    sampleCount: 16000,
    duration: 1.0,
    offset: 0,
    peakAmplitude: 0.85,
    specMaxDb: -6,
    f0Floor: 75,
    f0Ceil: 380,
    pitchTrack: [
      { t: 0.1, f0: 145.5 },
      { t: 0.2, f0: null },
      { t: 0.3, f0: 162.0 }
    ],
    formantTrack: [
      { t: 0.1, freqs: [520, 1480, 2650] },
      { t: 0.2, freqs: [490, 1520, 2700] }
    ],
    ...overrides
  };
}

// ============================================================================
// 1. encodeMonoPcmToWav & probeWavDurationBytes
// ============================================================================

test('encodeMonoPcmToWav writes valid RIFF/WAVE 16-bit PCM header, clamps extremes, guards NaN/Inf, and round-trips duration', () => {
  const sampleRate = 16000;
  // 0.5 seconds = 8000 samples
  const pcm = new Float32Array(8000);
  pcm[0] = 0;
  pcm[1] = 1.0;
  pcm[2] = -1.0;
  pcm[3] = 2.5; // clamp -> +32767
  pcm[4] = -3.2; // clamp -> -32768
  pcm[5] = Number.NaN; // guard -> 0
  pcm[6] = Number.POSITIVE_INFINITY; // guard -> 0
  pcm[7] = Number.NEGATIVE_INFINITY; // guard -> 0

  const wav = encodeMonoPcmToWav(pcm, sampleRate);
  assert.equal(wav.byteLength, 44 + pcm.length * 2);

  // RIFF / WAVE / fmt / data headers
  assert.equal(readAscii(wav, 0, 4), 'RIFF');
  assert.equal(readAscii(wav, 8, 4), 'WAVE');
  assert.equal(readAscii(wav, 12, 4), 'fmt ');
  assert.equal(readAscii(wav, 36, 4), 'data');

  const dv = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(dv.getUint32(4, true), 36 + pcm.length * 2); // RIFF chunkSize
  assert.equal(dv.getUint32(16, true), 16); // fmt chunkSize
  assert.equal(dv.getUint16(20, true), 1); // AudioFormat = 1 (PCM)
  assert.equal(dv.getUint16(22, true), 1); // NumChannels = 1
  assert.equal(dv.getUint32(24, true), sampleRate); // SampleRate
  assert.equal(dv.getUint32(28, true), sampleRate * 2); // ByteRate
  assert.equal(dv.getUint16(32, true), 2); // BlockAlign
  assert.equal(dv.getUint16(34, true), 16); // BitsPerSample
  assert.equal(dv.getUint32(40, true), pcm.length * 2); // data chunkSize

  // Verify sample values (clamping + NaN/Infinity protection)
  assert.equal(dv.getInt16(44 + 0 * 2, true), 0);
  assert.equal(dv.getInt16(44 + 1 * 2, true), 32767);
  assert.equal(dv.getInt16(44 + 2 * 2, true), -32768);
  assert.equal(dv.getInt16(44 + 3 * 2, true), 32767);
  assert.equal(dv.getInt16(44 + 4 * 2, true), -32768);
  assert.equal(dv.getInt16(44 + 5 * 2, true), 0);
  assert.equal(dv.getInt16(44 + 6 * 2, true), 0);
  assert.equal(dv.getInt16(44 + 7 * 2, true), 0);

  // Exact duration round-trip
  const probed = probeWavDurationBytes(wav);
  assert.equal(probed, 0.5);

  // Also test odd sampleRate rounding (e.g. 22050.4 -> 22050)
  const pcmOdd = new Float32Array(22050);
  const wavOdd = encodeMonoPcmToWav(pcmOdd, 22050.4);
  assert.equal(probeWavDurationBytes(wavOdd), 1.0);
});

test('encodeMonoPcmToWav and probeWavDurationBytes handle invalid arguments and malformed/short buffers', () => {
  assert.throws(() => encodeMonoPcmToWav([0, 0.1], 16000), TypeError);
  assert.throws(() => encodeMonoPcmToWav(null, 16000), TypeError);
  assert.throws(() => encodeMonoPcmToWav(new Float32Array(10), 0), RangeError);
  assert.throws(() => encodeMonoPcmToWav(new Float32Array(10), -16000), RangeError);
  assert.throws(() => encodeMonoPcmToWav(new Float32Array(10), Number.NaN), RangeError);
  assert.throws(() => encodeMonoPcmToWav(new Float32Array(10), Number.POSITIVE_INFINITY), RangeError);

  // Short / malformed WAV buffers return null
  assert.equal(probeWavDurationBytes(new Uint8Array(0)), null);
  assert.equal(probeWavDurationBytes(new Uint8Array(43)), null);
  assert.equal(probeWavDurationBytes(new Uint8Array(64)), null); // missing RIFF/WAVE signature

  // Empty data chunk (0 samples) yields null duration
  const emptyWav = encodeMonoPcmToWav(new Float32Array(0), 16000);
  assert.equal(probeWavDurationBytes(emptyWav), null);

  // Corrupt byteRate & zero fmt rates -> null
  const wav = encodeMonoPcmToWav(new Float32Array(1600), 16000);
  const dv = new DataView(wav.buffer);
  dv.setUint32(24, 0, true); // sampleRate = 0
  dv.setUint32(28, 0, true); // byteRate = 0
  assert.equal(probeWavDurationBytes(wav), null);
});

// ============================================================================
// 2. Permissions & localLoader trust-state escalation
// ============================================================================

test('ALL_PLUGIN_PERMISSIONS and PLUGIN_PERMISSION_LABELS include sensitive audio:write and corpus:write', () => {
  assert.ok(ALL_PLUGIN_PERMISSIONS.includes('audio:write'));
  assert.ok(ALL_PLUGIN_PERMISSIONS.includes('corpus:write'));

  assert.equal(PLUGIN_PERMISSION_LABELS['audio:write']?.sensitive, true);
  assert.equal(PLUGIN_PERMISSION_LABELS['corpus:write']?.sensitive, true);
  assert.ok(PLUGIN_PERMISSION_LABELS['audio:write']?.label.length > 0);
  assert.ok(PLUGIN_PERMISSION_LABELS['corpus:write']?.label.length > 0);
});

test('parseLocalPluginSingleJs and resolveLocalPluginTrustState recognize audio:write/corpus:write and require re-trust on escalation', async () => {
  const codeV1 = `
    export const manifest = {
      id: 'local.recorder-demo',
      version: '1.0.0',
      name: 'Recorder Demo',
      permissions: ['document:read', 'audio:read']
    };
  `;
  const parsedV1 = await parseLocalPluginSingleJs(codeV1, 'recorder.js');
  assert.deepEqual(parsedV1.manifest.permissions, ['document:read', 'audio:read']);

  const initialTrust = resolveLocalPluginTrustState(undefined, parsedV1.manifest);
  assert.equal(initialTrust.trustState, 'pending-trust');

  const trustedExisting = {
    id: 'local.recorder-demo',
    manifest: parsedV1.manifest,
    sourceCode: codeV1,
    trustState: 'trusted',
    trustedPermissions: ['document:read', 'audio:read'],
    installedAt: 1000
  };

  // Same permissions stay trusted
  const sameRes = resolveLocalPluginTrustState(trustedExisting, parsedV1.manifest);
  assert.equal(sameRes.trustState, 'trusted');

  // Escalating to audio:write must trigger pending-trust
  const codeWithAudioWrite = `
    export const manifest = {
      id: 'local.recorder-demo',
      version: '1.1.0',
      name: 'Recorder Demo',
      permissions: ['document:read', 'audio:read', 'audio:write']
    };
  `;
  const parsedAudioWrite = await parseLocalPluginSingleJs(codeWithAudioWrite, 'recorder.js');
  assert.deepEqual(parsedAudioWrite.manifest.permissions, [
    'document:read',
    'audio:read',
    'audio:write'
  ]);
  const escalatedAudio = resolveLocalPluginTrustState(trustedExisting, parsedAudioWrite.manifest);
  assert.equal(escalatedAudio.trustState, 'pending-trust');
  assert.deepEqual(escalatedAudio.trustedPermissions, ['document:read', 'audio:read']);

  // Escalating to corpus:write must trigger pending-trust
  const codeWithCorpusWrite = `
    export const manifest = {
      id: 'local.recorder-demo',
      version: '1.2.0',
      name: 'Recorder Demo',
      permissions: ['document:read', 'audio:read', 'corpus:write']
    };
  `;
  const parsedCorpusWrite = await parseLocalPluginSingleJs(codeWithCorpusWrite, 'recorder.js');
  assert.deepEqual(parsedCorpusWrite.manifest.permissions, [
    'document:read',
    'audio:read',
    'corpus:write'
  ]);
  const escalatedCorpus = resolveLocalPluginTrustState(trustedExisting, parsedCorpusWrite.manifest);
  assert.equal(escalatedCorpus.trustState, 'pending-trust');
  assert.deepEqual(escalatedCorpus.trustedPermissions, ['document:read', 'audio:read']);
});

// ============================================================================
// 3. Host capabilities (hasMicrophone)
// ============================================================================

test('detectHostCapabilities sets hasMicrophone based on secure context, mediaDevices, and file:// protocol', () => {
  const prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    // HTTPS / localhost web context with getUserMedia -> true
    Object.defineProperty(globalThis, 'window', {
      value: { location: { protocol: 'https:' }, isSecureContext: true },
      configurable: true,
      writable: true
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: { mediaDevices: { getUserMedia: async () => ({}) } },
      configurable: true,
      writable: true
    });
    const webCaps = detectHostCapabilities();
    assert.equal(webCaps.platform, 'web');
    assert.equal(webCaps.hasMicrophone, true);

    // Offline singlefile (file://) -> false even if isSecureContext were true
    Object.defineProperty(globalThis, 'window', {
      value: { location: { protocol: 'file:' }, isSecureContext: true },
      configurable: true,
      writable: true
    });
    const singlefileCaps = detectHostCapabilities();
    assert.equal(singlefileCaps.platform, 'singlefile');
    assert.equal(singlefileCaps.hasMicrophone, false);

    // Insecure HTTP context -> false
    Object.defineProperty(globalThis, 'window', {
      value: { location: { protocol: 'http:' }, isSecureContext: false },
      configurable: true,
      writable: true
    });
    const insecureCaps = detectHostCapabilities();
    assert.equal(insecureCaps.platform, 'web');
    assert.equal(insecureCaps.hasMicrophone, false);
  } finally {
    if (prevWindowDesc) Object.defineProperty(globalThis, 'window', prevWindowDesc);
    else delete globalThis.window;
    if (prevNavigatorDesc) Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
    else delete globalThis.navigator;
  }
});

// ============================================================================
// 4. pluginHost runtime permission guards, analysis APIs, importAudio, openModal
// ============================================================================

test('pluginHost enforces audio:read, audio:write, and corpus:write runtime permission guards', async () => {
  localStorage.clear();
  await pluginHost.init();

  const noPermsId = 'test.no-perms';
  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: noPermsId,
        version: '1.0.0',
        name: 'No Perms',
        shortTitle: 'NoPerms',
        description: 'Test plugin with empty permissions',
        platforms: ['web', 'singlefile', 'desktop'],
        permissions: [],
        source: 'builtin'
      }
    },
    undefined,
    { defaultEnabled: true }
  );
  await usePluginStore.getState().enablePlugin(noPermsId);

  const ctx = pluginHost.getPluginContext(noPermsId);
  assert.ok(ctx);

  // audio:read guards
  assert.throws(() => ctx.audio.getAnalysisSummary(), /缺少权限：audio:read/);
  assert.throws(() => ctx.audio.onDidAnalysisChange(() => {}), /缺少权限：audio:read/);
  assert.throws(() => ctx.audio.getF0Range(), /缺少权限：audio:read/);
  await assert.rejects(
    () => ctx.audio.analyzePcm(new Float32Array([0.1, -0.1]), 16000),
    /缺少权限：audio:read/
  );

  // audio:write guard
  await assert.rejects(
    () =>
      ctx.audio.importAudio({
        pcm: new Float32Array([0.1, -0.1]),
        sampleRate: 16000,
        name: 'denied.wav'
      }),
    /缺少权限：audio:write/
  );

  // corpus:write guards
  await assert.rejects(
    () =>
      ctx.corpus.writeItemAudio('item_1', {
        pcm: new Float32Array([0.1, -0.1]),
        sampleRate: 16000
      }),
    /缺少权限：corpus:write/
  );
  await assert.rejects(
    () =>
      ctx.corpus.addItem({
        stem: 'new_item',
        pcm: new Float32Array([0.1, -0.1]),
        sampleRate: 16000
      }),
    /缺少权限：corpus:write/
  );
});

test('pluginHost analysis APIs: defensive clone, getF0Range, onDidAnalysisChange, and analyzePcm auto-cleanup', async () => {
  localStorage.clear();
  await pluginHost.init();

  const pluginId = 'test.analysis-reader';
  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: pluginId,
        version: '1.0.0',
        name: 'Analysis Reader',
        shortTitle: 'Analysis',
        description: 'Test analysis APIs',
        platforms: ['web', 'singlefile', 'desktop'],
        permissions: ['audio:read'],
        source: 'builtin'
      }
    },
    undefined,
    { defaultEnabled: true }
  );
  await usePluginStore.getState().enablePlugin(pluginId);
  const ctx = pluginHost.getPluginContext(pluginId);
  assert.ok(ctx);

  // Set initial analysis in editor store
  const sourceAnalysis = makeSampleSummary({ f0Floor: 80, f0Ceil: 340 });
  useEditorStore.setState({
    analysis: sourceAnalysis,
    f0RangeMode: 'auto',
    f0RangeCustom: [75, 450]
  });

  // getAnalysisSummary returns a deep clone that cannot mutate store state
  const copy1 = ctx.audio.getAnalysisSummary();
  assert.ok(copy1);
  assert.equal(copy1.f0Floor, 80);
  assert.equal(copy1.pitchTrack.length, 3);
  assert.deepEqual(copy1.formantTrack[0].freqs, [520, 1480, 2650]);

  copy1.f0Floor = 999;
  copy1.pitchTrack[0].f0 = 999;
  copy1.pitchTrack.push({ t: 0.9, f0: 200 });
  copy1.formantTrack[0].freqs[0] = 9999;
  copy1.formantTrack[0].freqs.push(4000);

  const storeAnalysis = useEditorStore.getState().analysis;
  assert.equal(storeAnalysis.f0Floor, 80);
  assert.equal(storeAnalysis.pitchTrack[0].f0, 145.5);
  assert.equal(storeAnalysis.pitchTrack.length, 3);
  assert.deepEqual(storeAnalysis.formantTrack[0].freqs, [520, 1480, 2650]);

  // getF0Range reflects store analysis and f0RangeMode
  assert.deepEqual(ctx.audio.getF0Range(), { mode: 'auto', minHz: 80, maxHz: 340 });
  useEditorStore.setState({
    analysis: makeSampleSummary({ f0Floor: 90, f0Ceil: 620 }),
    f0RangeMode: 'auto'
  });
  assert.deepEqual(ctx.audio.getF0Range(), { mode: 'auto', minHz: 90, maxHz: 620 });

  useEditorStore.setState({ f0RangeMode: 'male' });
  assert.deepEqual(ctx.audio.getF0Range(), { mode: 'male', minHz: 75, maxHz: 300 });

  useEditorStore.setState({ f0RangeMode: 'custom', f0RangeCustom: [110, 420] });
  assert.deepEqual(ctx.audio.getF0Range(), { mode: 'custom', minHz: 110, maxHz: 420 });

  // onDidAnalysisChange fires with cloned summary on store analysis updates, and stops after dispose
  const observed = [];
  const sub = ctx.audio.onDidAnalysisChange((summary) => {
    if (summary) {
      summary.pitchTrack[0].f0 = -1; // verify callback also receives isolated clone
    }
    observed.push(summary);
  });

  const nextSummary = makeSampleSummary({ sessionId: 12, f0Floor: 105, f0Ceil: 410 });
  useEditorStore.setState({ analysis: nextSummary });
  assert.equal(observed.length, 1);
  assert.equal(observed[0].sessionId, 12);
  assert.equal(useEditorStore.getState().analysis.pitchTrack[0].f0, 145.5);

  // Unrelated store update does not re-trigger analysis listener
  useEditorStore.setState({ currentTime: 0.42 });
  assert.equal(observed.length, 1);

  // Clearing analysis emits null
  useEditorStore.setState({ analysis: null });
  assert.equal(observed.length, 2);
  assert.equal(observed[1], null);

  sub.dispose();
  useEditorStore.setState({ analysis: makeSampleSummary({ sessionId: 13 }) });
  assert.equal(observed.length, 2);

  // analyzePcm delegates to PlatformBridge.loadPcmSession and always releases temporary session
  const bridgeCalls = [];
  const removedSessions = [];
  __setMockPlatformBridge({
    async loadPcmSession(samples, sampleRate, offset) {
      bridgeCalls.push({ len: samples.length, sampleRate, offset });
      return makeSampleSummary({ sessionId: 99, sampleRate, offset });
    },
    async removeAudioSession(sessionId) {
      removedSessions.push(sessionId);
    }
  });

  const analyzed = await ctx.audio.analyzePcm(new Float32Array(320), 16000, { offset: 1.25 });
  assert.deepEqual(bridgeCalls, [{ len: 320, sampleRate: 16000, offset: 1.25 }]);
  assert.deepEqual(removedSessions, [99]);
  assert.equal(analyzed.sessionId, -1);
  assert.equal(analyzed.offset, 1.25);
});

test('pluginHost importAudio encodes PCM to valid WAV and forwards to bridge hooks', async () => {
  localStorage.clear();
  clearPluginHostBridgeHooks();
  await pluginHost.init();

  const pluginId = 'test.audio-writer';
  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: pluginId,
        version: '1.0.0',
        name: 'Audio Writer',
        shortTitle: 'Writer',
        description: 'Test audio import',
        platforms: ['web', 'singlefile', 'desktop'],
        permissions: ['audio:write'],
        source: 'builtin'
      }
    },
    undefined,
    { defaultEnabled: true }
  );
  await usePluginStore.getState().enablePlugin(pluginId);
  const ctx = pluginHost.getPluginContext(pluginId);
  assert.ok(ctx);

  try {
    // Missing bridge hook returns clean error
    const notReady = await ctx.audio.importAudio({
      pcm: new Float32Array(1600),
      sampleRate: 16000,
      name: 'not-ready.wav'
    });
    assert.equal(notReady.ok, false);
    assert.match(notReady.error, /尚未就绪/);

    // Register bridge hook and verify WAV encoding + forwarded options
    const captured = [];
    setPluginHostBridgeHooks({
      async importAudio(params) {
        captured.push(params);
        return {
          ok: true,
          tabId: 'tab-new-1',
          name: params.name,
          duration: probeWavDurationBytes(params.bytes) ?? 0,
          sampleRate: 16000
        };
      }
    });

    const pcm = new Float32Array(4000); // 0.25s at 16kHz
    pcm[0] = 0.5;
    pcm[1] = -0.5;
    const res = await ctx.audio.importAudio({
      pcm,
      sampleRate: 16000,
      name: 'mic_take_01.wav',
      offset: 0.5,
      target: 'new-tab',
      syncBlankDuration: false
    });

    assert.equal(res.ok, true);
    assert.equal(res.tabId, 'tab-new-1');
    assert.equal(res.name, 'mic_take_01.wav');
    assert.equal(res.duration, 0.25);

    assert.equal(captured.length, 1);
    const call = captured[0];
    assert.equal(call.name, 'mic_take_01.wav');
    assert.equal(call.offset, 0.5);
    assert.equal(call.target, 'new-tab');
    assert.equal(call.syncBlankDuration, false);
    assert.equal(readAscii(call.bytes, 0, 4), 'RIFF');
    assert.equal(readAscii(call.bytes, 8, 4), 'WAVE');
    assert.equal(probeWavDurationBytes(call.bytes), 0.25);

    // Invalid empty input returns ok:false without throwing
    const invalidRes = await ctx.audio.importAudio({
      pcm: new Float32Array(0),
      sampleRate: 16000,
      name: 'empty.wav'
    });
    assert.equal(invalidRes.ok, false);
  } finally {
    clearPluginHostBridgeHooks();
  }
});

test('pluginHost openModal tracks modal descriptors, runs cleanup on dispose/close, and cleans up on plugin disable', async () => {
  localStorage.clear();
  await pluginHost.init();

  const pluginId = 'test.modal-host';
  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: pluginId,
        version: '1.0.0',
        name: 'Modal Host',
        shortTitle: 'Modal',
        description: 'Test openModal lifecycle',
        platforms: ['web', 'singlefile', 'desktop'],
        permissions: [],
        source: 'builtin'
      }
    },
    undefined,
    { defaultEnabled: true }
  );
  await usePluginStore.getState().enablePlugin(pluginId);
  const ctx = pluginHost.getPluginContext(pluginId);
  assert.ok(ctx);

  // 1. Open modal and dispose manually
  let cleanupCalls1 = 0;
  const mountFn1 = () => {};
  const d1 = ctx.ui.openModal({
    title: '共振峰散点图',
    subtitle: 'F1 vs F2',
    width: 9999, // clamped to 1400
    maxHeight: 50, // clamped to 200
    mount: mountFn1
  });

  const modalsAfterOpen1 = usePluginStore.getState().activeModals;
  assert.equal(modalsAfterOpen1.length, 1);
  const desc1 = modalsAfterOpen1[0];
  assert.equal(desc1.pluginId, pluginId);
  assert.equal(desc1.title, '共振峰散点图');
  assert.equal(desc1.subtitle, 'F1 vs F2');
  assert.equal(desc1.width, 1400);
  assert.equal(desc1.maxHeight, 200);
  assert.equal(getPluginModalMount(desc1.id), mountFn1);

  setPluginModalCleanup(desc1.id, () => {
    cleanupCalls1 += 1;
  });

  d1.dispose();
  assert.equal(usePluginStore.getState().activeModals.length, 0);
  assert.equal(getPluginModalMount(desc1.id), null);
  assert.equal(cleanupCalls1, 1);

  // Calling dispose again is a no-op
  d1.dispose();
  assert.equal(cleanupCalls1, 1);

  // 2. Open modal and verify automatic cleanup when plugin is disabled
  let cleanupCalls2 = 0;
  ctx.ui.openModal({
    title: '音高曲线',
    mount: () => {}
  });
  const modalsAfterOpen2 = usePluginStore.getState().activeModals;
  assert.equal(modalsAfterOpen2.length, 1);
  const desc2 = modalsAfterOpen2[0];
  setPluginModalCleanup(desc2.id, () => {
    cleanupCalls2 += 1;
  });

  await usePluginStore.getState().disablePlugin(pluginId);
  assert.equal(usePluginStore.getState().activeModals.length, 0);
  assert.equal(getPluginModalMount(desc2.id), null);
  assert.equal(cleanupCalls2, 1);
});
