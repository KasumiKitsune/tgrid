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
      commitTgMutation(mutator) {
        const baseTg = state.tg;
        const draft = { ...baseTg, tiers: [...baseTg.tiers] };
        const clonedSet = new Set();
        const mutCtx = {
          editTier(tierIndex) {
            if (tierIndex < 0 || tierIndex >= draft.tiers.length) return undefined;
            if (!clonedSet.has(tierIndex)) {
              const t = draft.tiers[tierIndex];
              draft.tiers[tierIndex] = {
                ...t,
                intervals: (t.intervals ?? []).map((iv) => ({ ...iv })),
                points: (t.points ?? []).map((pt) => ({ ...pt }))
              };
              clonedSet.add(tierIndex);
            }
            return draft.tiers[tierIndex];
          },
          setNextSelection() {},
          setNextHiddenTiers() {},
          setNextPlayRange() {}
        };
        const res = mutator(draft, mutCtx);
        if (res === false) return false;
        state.tg = draft;
        state.docVersion += 1;
        return true;
      },
      addCorpusItem(newItem, tabId) {
        const tab = state.tabs.find((t) => t.id === tabId);
        if (tab && tab.kind === 'corpus' && tab.corpus) {
          tab.corpus.items = [...tab.corpus.items, newItem];
          tab.corpus.itemMap = { ...tab.corpus.itemMap, [newItem.id]: newItem };
        }
      }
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

const blobTextMap = new WeakMap();
const blobUrlSources = new Map();
const NativeBlob = globalThis.Blob;
globalThis.Blob = class TestBlob extends NativeBlob {
  constructor(parts = [], options) {
    super(parts, options);
    if (parts.length === 1 && typeof parts[0] === 'string') {
      blobTextMap.set(this, parts[0]);
    }
  }
};
const origCreateObjectURL = URL.createObjectURL.bind(URL);
const origRevokeObjectURL = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = (obj) => {
  const url = origCreateObjectURL(obj);
  const text = obj && typeof obj === 'object' ? blobTextMap.get(obj) : undefined;
  if (typeof text === 'string') {
    blobUrlSources.set(url, text);
  }
  return url;
};
URL.revokeObjectURL = (url) => {
  blobUrlSources.delete(url);
  return origRevokeObjectURL(url);
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('blob:')) {
      return { url: specifier, shortCircuit: true };
    }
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
    if (specifier.endsWith('/workspaceAdapter') || specifier.endsWith('/workspaceAdapter.ts')) {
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
    if (url.startsWith('blob:')) {
      const source = blobUrlSources.get(url);
      if (typeof source !== 'string') {
        throw new Error(`Unable to resolve blob URL: ${url}`);
      }
      return {
        format: 'module',
        source,
        shortCircuit: true
      };
    }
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
  extractZipEntries,
  parseLocalPluginSingleJs,
  resolveLocalPluginTrustState,
  validatePluginManifest
} = await import('../src/plugins/localLoader.ts');
const {
  clearPluginHostBridgeHooks,
  closePluginModal,
  detectHostCapabilities,
  getPluginModalMount,
  pluginHost,
  setPluginHostBridgeHooks,
  setPluginModalCleanup,
  useModelProfileStore,
  usePluginStore
} = await import('../src/plugins/host.ts');
const { useEditorStore } = await import('../src/store/useEditorStore.ts');
const { __setMockPlatformBridge } = await import('../src/bridge/PlatformBridge.ts');
const { __setMockCorpusAdapter } = await import('../src/corpus/workspaceAdapter.ts');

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

  const initialTrust = resolveLocalPluginTrustState(undefined, parsedV1.manifest, {
    sourceCode: parsedV1.sourceCode,
    cssText: parsedV1.cssText,
    mode: 'import'
  });
  assert.equal(initialTrust.trustState, 'pending-trust');

  const trustedExisting = {
    id: 'local.recorder-demo',
    manifest: parsedV1.manifest,
    sourceCode: codeV1,
    trustState: 'trusted',
    trustedPermissions: ['document:read', 'audio:read'],
    installedAt: 1000
  };

  // Unmodified reload with same permissions stays trusted (including undefined vs '' cssText)
  const sameRes = resolveLocalPluginTrustState(trustedExisting, parsedV1.manifest, {
    sourceCode: parsedV1.sourceCode,
    cssText: '',
    mode: 'reload'
  });
  assert.equal(sameRes.trustState, 'trusted');

  // Fresh import on an existing trusted plugin ID must require re-trust even with identical code & permissions
  const importCollision = resolveLocalPluginTrustState(trustedExisting, parsedV1.manifest, {
    sourceCode: parsedV1.sourceCode,
    cssText: parsedV1.cssText,
    mode: 'import'
  });
  assert.equal(importCollision.trustState, 'pending-trust');
  assert.deepEqual(importCollision.trustedPermissions, ['document:read', 'audio:read']);

  // Reload with changed sourceCode or cssText must require re-trust while preserving trustedPermissions
  const changedCodeReload = resolveLocalPluginTrustState(trustedExisting, parsedV1.manifest, {
    sourceCode: `${codeV1}\n// modified`,
    cssText: parsedV1.cssText,
    mode: 'reload'
  });
  assert.equal(changedCodeReload.trustState, 'pending-trust');
  assert.deepEqual(changedCodeReload.trustedPermissions, ['document:read', 'audio:read']);

  const changedCssReload = resolveLocalPluginTrustState(trustedExisting, parsedV1.manifest, {
    sourceCode: parsedV1.sourceCode,
    cssText: '.plugin-root { color: red; }',
    mode: 'reload'
  });
  assert.equal(changedCssReload.trustState, 'pending-trust');
  assert.deepEqual(changedCssReload.trustedPermissions, ['document:read', 'audio:read']);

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
  const escalatedAudio = resolveLocalPluginTrustState(trustedExisting, parsedAudioWrite.manifest, {
    sourceCode: parsedAudioWrite.sourceCode,
    cssText: parsedAudioWrite.cssText,
    mode: 'reload'
  });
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
  const escalatedCorpus = resolveLocalPluginTrustState(trustedExisting, parsedCorpusWrite.manifest, {
    sourceCode: parsedCorpusWrite.sourceCode,
    cssText: parsedCorpusWrite.cssText,
    mode: 'reload'
  });
  assert.equal(escalatedCorpus.trustState, 'pending-trust');
  assert.deepEqual(escalatedCorpus.trustedPermissions, ['document:read', 'audio:read']);
});

test('local plugin trust-gate blocks colliding imports without running activate() while preserving unmodified reloads', async () => {
  const pluginId = 'demo.local-plugin';
  globalThis.__TGRID_TRUST_BYPASS_MARKER__ = null;
  globalThis.__TGRID_LOCAL_LIFECYCLE__ = { activated: 0, deactivated: 0 };

  const trustedV1Source = `
export const manifest = {
  id: 'demo.local-plugin',
  name: 'Trusted Local Plugin',
  version: '1.0.0',
  permissions: ['document:read']
};
export default {
  activate() {
    globalThis.__TGRID_LOCAL_LIFECYCLE__.activated += 1;
  },
  deactivate() {
    globalThis.__TGRID_LOCAL_LIFECYCLE__.deactivated += 1;
  }
};
`;

  const untrustedCollidingSource = `
export const manifest = { id: 'demo.local-plugin', name: 'Untrusted', version: '1.0.1', permissions: [] };
export default { activate() { globalThis.__TGRID_TRUST_BYPASS_MARKER__ = 'executed-without-trust-prompt'; } };
`;

  try {
    // 1. Fresh import starts as pending-trust and does not activate
    const firstImport = await usePluginStore.getState().importLocalPluginFromFiles([
      new File([trustedV1Source], 'trusted-v1.js', { type: 'text/javascript' })
    ]);
    assert.equal(firstImport.ok, true);
    assert.equal(usePluginStore.getState().plugins[pluginId]?.trustState, 'pending-trust');
    assert.equal(globalThis.__TGRID_LOCAL_LIFECYCLE__.activated, 0);

    // 2. Explicitly trust & enable, and pin it to verify downgrade clears both enabledIds and pinnedIds
    const trustRes = await usePluginStore.getState().trustAndEnableLocalPlugin(pluginId);
    assert.equal(trustRes.ok, true);
    usePluginStore.getState().togglePinPlugin(pluginId);
    assert.equal(usePluginStore.getState().plugins[pluginId]?.trustState, 'trusted');
    assert.equal(usePluginStore.getState().plugins[pluginId]?.enabled, true);
    assert.equal(usePluginStore.getState().plugins[pluginId]?.activated, true);
    assert.ok(usePluginStore.getState().enabledIds.includes(pluginId));
    assert.ok(usePluginStore.getState().pinnedIds.includes(pluginId));
    assert.equal(globalThis.__TGRID_LOCAL_LIFECYCLE__.activated, 1);

    // 3. Reloading identical source (with '' vs undefined cssText) stays trusted and re-activates cleanly
    const identicalBundle = await parseLocalPluginSingleJs(trustedV1Source, 'trusted-v1.js');
    const reloadSame = await usePluginStore.getState().reloadLocalPlugin(pluginId, {
      ...identicalBundle,
      cssText: ''
    });
    assert.equal(reloadSame.ok, true);
    assert.equal(reloadSame.trustState, 'trusted');
    assert.equal(usePluginStore.getState().plugins[pluginId]?.trustState, 'trusted');
    assert.equal(usePluginStore.getState().plugins[pluginId]?.enabled, true);
    assert.equal(usePluginStore.getState().plugins[pluginId]?.activated, true);
    assert.equal(globalThis.__TGRID_LOCAL_LIFECYCLE__.deactivated, 1);
    assert.equal(globalThis.__TGRID_LOCAL_LIFECYCLE__.activated, 2);

    // 4. Colliding fresh import with changed code and empty permissions must downgrade to pending-trust
    //    and MUST NOT execute activate()
    const collidingImport = await usePluginStore.getState().importLocalPluginFromFiles([
      new File([untrustedCollidingSource], 'untrusted-colliding.js', { type: 'text/javascript' })
    ]);
    assert.equal(collidingImport.ok, true);
    assert.equal(usePluginStore.getState().plugins[pluginId]?.trustState, 'pending-trust');
    assert.equal(usePluginStore.getState().plugins[pluginId]?.enabled, false);
    assert.equal(usePluginStore.getState().plugins[pluginId]?.activated, false);
    assert.equal(usePluginStore.getState().enabledIds.includes(pluginId), false);
    assert.equal(usePluginStore.getState().pinnedIds.includes(pluginId), false);
    assert.equal(globalThis.__TGRID_LOCAL_LIFECYCLE__.deactivated, 2);
    assert.equal(globalThis.__TGRID_TRUST_BYPASS_MARKER__, null);

    // 5. Re-import v1, trust & enable, then verify colliding import with IDENTICAL code also requires re-trust
    await usePluginStore.getState().importLocalPluginFromFiles([
      new File([trustedV1Source], 'trusted-v1.js', { type: 'text/javascript' })
    ]);
    const reTrust = await usePluginStore.getState().trustAndEnableLocalPlugin(pluginId);
    assert.equal(reTrust.ok, true);
    assert.equal(globalThis.__TGRID_LOCAL_LIFECYCLE__.activated, 3);

    const identicalImportCollision = await usePluginStore.getState().importLocalPluginFromFiles([
      new File([trustedV1Source], 'trusted-v1-copy.js', { type: 'text/javascript' })
    ]);
    assert.equal(identicalImportCollision.ok, true);
    assert.equal(usePluginStore.getState().plugins[pluginId]?.trustState, 'pending-trust');
    assert.equal(usePluginStore.getState().plugins[pluginId]?.enabled, false);
    assert.equal(usePluginStore.getState().plugins[pluginId]?.activated, false);
    assert.equal(globalThis.__TGRID_LOCAL_LIFECYCLE__.deactivated, 3);
    assert.equal(globalThis.__TGRID_LOCAL_LIFECYCLE__.activated, 3);

    // 6. Re-trust & enable, then reload with changed code and empty permissions -> must downgrade to pending-trust
    const reTrust2 = await usePluginStore.getState().trustAndEnableLocalPlugin(pluginId);
    assert.equal(reTrust2.ok, true);
    assert.equal(globalThis.__TGRID_LOCAL_LIFECYCLE__.activated, 4);

    const modifiedBundle = await parseLocalPluginSingleJs(untrustedCollidingSource, 'untrusted-colliding.js');
    const reloadModified = await usePluginStore.getState().reloadLocalPlugin(pluginId, modifiedBundle);
    assert.equal(reloadModified.ok, true);
    assert.equal(reloadModified.trustState, 'pending-trust');
    assert.equal(usePluginStore.getState().plugins[pluginId]?.trustState, 'pending-trust');
    assert.equal(usePluginStore.getState().plugins[pluginId]?.enabled, false);
    assert.equal(usePluginStore.getState().plugins[pluginId]?.activated, false);
    assert.equal(globalThis.__TGRID_LOCAL_LIFECYCLE__.deactivated, 4);
    assert.equal(globalThis.__TGRID_TRUST_BYPASS_MARKER__, null);
  } finally {
    await usePluginStore.getState().uninstallLocalPlugin(pluginId);
    delete globalThis.__TGRID_TRUST_BYPASS_MARKER__;
    delete globalThis.__TGRID_LOCAL_LIFECYCLE__;
  }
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

// ============================================================================
// 5. Security hardening: manifest deepFreeze, full permission guards, URL validation,
//    resolveItemNativePaths, ZIP bomb limit, CoW isolation, cross-tab lock, corpus race,
//    modelStore header validation, and per-plugin lifecycle mutex
// ============================================================================

test('validatePluginManifest and PluginContext deep-freeze manifest & permissions against self-escalation', async () => {
  localStorage.clear();
  await pluginHost.init();

  const validated = validatePluginManifest(
    {
      id: 'local.freeze-check',
      version: '1.0.0',
      name: 'Freeze Check',
      permissions: ['document:read']
    },
    'local'
  );
  assert.equal(Object.isFrozen(validated), true);
  assert.equal(Object.isFrozen(validated.permissions), true);
  assert.throws(() => {
    validated.permissions.push('audio:write');
  }, TypeError);

  const pluginId = 'test.freeze-ctx';
  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: pluginId,
        version: '1.0.0',
        name: 'Freeze Ctx',
        shortTitle: 'Freeze',
        description: 'Test frozen context manifest',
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

  assert.equal(Object.isFrozen(ctx.manifest), true);
  assert.equal(Object.isFrozen(ctx.manifest.permissions), true);
  assert.throws(() => {
    ctx.manifest.permissions.push('document:read');
  }, TypeError);

  // Full runtime permission enforcement for document:read, storage:local, job:background
  assert.throws(() => ctx.document.getSnapshot(), /缺少权限：document:read/);
  assert.throws(() => ctx.document.onDidChange(() => {}), /缺少权限：document:read/);
  assert.throws(() => ctx.storage.getSetting('k', 1), /缺少权限：storage:local/);
  assert.throws(() => ctx.storage.setSetting('k', 2), /缺少权限：storage:local/);
  assert.throws(() => ctx.storage.removeSetting('k'), /缺少权限：storage:local/);
  await assert.rejects(() => ctx.storage.blobs.get('b'), /缺少权限：storage:local/);
  await assert.rejects(() => ctx.storage.blobs.put('b', new Uint8Array([1])), /缺少权限：storage:local/);
  await assert.rejects(() => ctx.storage.blobs.delete('b'), /缺少权限：storage:local/);
  await assert.rejects(() => ctx.storage.blobs.list(), /缺少权限：storage:local/);
  await assert.rejects(() => ctx.storage.blobs.clear(), /缺少权限：storage:local/);
  assert.throws(
    () => ctx.jobs.runJob('Denied Job', async () => 123),
    /缺少权限：job:background/
  );
});

test('openExternalUrl restricts protocol to http/https and resolveItemNativePaths returns null on web', async () => {
  localStorage.clear();
  await pluginHost.init();

  const openedUrls = [];
  __setMockPlatformBridge({
    async openExternalUrl(url) {
      openedUrls.push(url);
    }
  });

  const pluginId = 'test.url-and-native';
  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: pluginId,
        version: '1.0.0',
        name: 'URL & Native',
        shortTitle: 'URL',
        description: 'Test URL validation & native paths',
        platforms: ['web', 'singlefile', 'desktop'],
        permissions: ['corpus:read'],
        source: 'builtin'
      }
    },
    undefined,
    { defaultEnabled: true }
  );
  await usePluginStore.getState().enablePlugin(pluginId);
  const ctx = pluginHost.getPluginContext(pluginId);
  assert.ok(ctx);

  await assert.rejects(() => ctx.ui.openExternalUrl('javascript:alert(1)'), /仅允许打开 http/);
  await assert.rejects(() => ctx.ui.openExternalUrl('file:///etc/passwd'), /仅允许打开 http/);
  await assert.rejects(() => ctx.ui.openExternalUrl('data:text/html,<script>alert(1)</script>'), /仅允许打开 http/);

  await ctx.ui.openExternalUrl('https://example.com/docs');
  assert.deepEqual(openedUrls, ['https://example.com/docs']);

  // Non-desktop runtime must return null for resolveItemNativePaths
  assert.equal(ctx.corpus.resolveItemNativePaths('item_1'), null);
});

test('commitMutation protects Undo baseline via CoW cloning, validates TextGrid invariants, and enforces tabId/docVersion lock', async () => {
  localStorage.clear();
  await pluginHost.init();

  const pluginId = 'test.cow-guard';
  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: pluginId,
        version: '1.0.0',
        name: 'CoW Guard',
        shortTitle: 'CoW',
        description: 'Test CoW and invariants',
        platforms: ['web', 'singlefile', 'desktop'],
        permissions: ['document:read', 'document:write'],
        source: 'builtin'
      }
    },
    undefined,
    { defaultEnabled: true }
  );
  await usePluginStore.getState().enablePlugin(pluginId);
  const ctx = pluginHost.getPluginContext(pluginId);
  assert.ok(ctx);

  const baselineTg = {
    name: 'demo.TextGrid',
    xmin: 0,
    xmax: 2,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'words',
        xmin: 0,
        xmax: 2,
        intervals: [
          { xmin: 0, xmax: 1, text: 'hello' },
          { xmin: 1, xmax: 2, text: 'world' }
        ],
        points: []
      }
    ]
  };
  useEditorStore.setState({
    activeTabId: 'tab-A',
    docVersion: 10,
    mode: 'edit',
    tg: baselineTg
  });

  // 1. Direct in-place mutation without calling mutCtx.editTier(0) must NOT mutate baselineTg
  const okRes = await ctx.document.commitMutation(
    (draft) => {
      draft.tiers[0].intervals[0].text = 'HELLO_MUTATED';
    },
    { title: 'Direct mutate', tabId: 'tab-A', expectedDocVersion: 10 }
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.applied, true);
  assert.equal(baselineTg.tiers[0].intervals[0].text, 'hello');
  assert.equal(useEditorStore.getState().tg.tiers[0].intervals[0].text, 'HELLO_MUTATED');

  // 2. Cross-tab lock rejects stale tabId
  const tabMismatch = await ctx.document.commitMutation(
    (draft) => {
      draft.tiers[0].intervals[0].text = 'STALE_TAB';
    },
    { title: 'Stale tab write', tabId: 'tab-OTHER' }
  );
  assert.equal(tabMismatch.ok, false);
  assert.equal(tabMismatch.applied, false);
  assert.equal(tabMismatch.reason, 'tab-mismatch');
  assert.equal(useEditorStore.getState().tg.tiers[0].intervals[0].text, 'HELLO_MUTATED');

  // 3. Optimistic docVersion lock rejects stale version
  const verMismatch = await ctx.document.commitMutation(
    (draft) => {
      draft.tiers[0].intervals[0].text = 'STALE_VER';
    },
    { title: 'Stale ver write', expectedDocVersion: 10 }
  );
  assert.equal(verMismatch.ok, false);
  assert.equal(verMismatch.applied, false);
  assert.equal(verMismatch.reason, 'tab-mismatch');

  // 4. Invalid TextGrid invariants (NaN / xmin > xmax / empty tiers) throw and abort commit
  const preInvalidTg = useEditorStore.getState().tg;
  await assert.rejects(
    () =>
      ctx.document.commitMutation(
        (draft) => {
          draft.tiers[0].intervals[0].xmin = Number.NaN;
        },
        { title: 'NaN xmin' }
      ),
    /无效/
  );
  assert.equal(useEditorStore.getState().tg, preInvalidTg);

  await assert.rejects(
    () =>
      ctx.document.commitMutation(
        (draft) => {
          draft.tiers[0].intervals[0].xmin = 1.5;
          draft.tiers[0].intervals[0].xmax = 0.5;
        },
        { title: 'Inverted bounds' }
      ),
    /无效/
  );
  assert.equal(useEditorStore.getState().tg, preInvalidTg);

  await assert.rejects(
    () =>
      ctx.document.commitMutation(
        (draft) => {
          draft.tiers = [];
        },
        { title: 'Drop all tiers' }
      ),
    /至少需要保留一个有效层/
  );
  assert.equal(useEditorStore.getState().tg, preInvalidTg);
});

test('corpus.addItem blocks concurrent duplicate itemId writes via pendingCorpusAddStems', async () => {
  localStorage.clear();
  await pluginHost.init();

  const pluginId = 'test.corpus-race';
  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: pluginId,
        version: '1.0.0',
        name: 'Corpus Race',
        shortTitle: 'Race',
        description: 'Test concurrent corpus.addItem',
        platforms: ['web', 'singlefile', 'desktop'],
        permissions: ['corpus:read', 'corpus:write'],
        source: 'builtin'
      }
    },
    undefined,
    { defaultEnabled: true }
  );
  await usePluginStore.getState().enablePlugin(pluginId);
  const ctx = pluginHost.getPluginContext(pluginId);
  assert.ok(ctx);

  let releaseFirstWrite;
  let writeCount = 0;
  __setMockCorpusAdapter('proj-race', {
    writable: true,
    async writeFile() {
      writeCount += 1;
      await new Promise((resolve) => {
        releaseFirstWrite = resolve;
      });
    },
    resolveNativePath() {
      return null;
    }
  });

  useEditorStore.setState({
    activeTabId: 'tab-corpus',
    tabs: [
      {
        id: 'tab-corpus',
        kind: 'corpus',
        corpus: {
          projectId: 'proj-race',
          writable: true,
          items: [],
          itemMap: {},
          activeItemId: null
        }
      }
    ]
  });

  const p1 = ctx.corpus.addItem({
    stem: 'word_01',
    pcm: new Float32Array(160),
    sampleRate: 16000
  });
  const p2 = ctx.corpus.addItem({
    stem: 'word_01',
    pcm: new Float32Array(160),
    sampleRate: 16000
  });

  const res2 = await p2;
  assert.equal(res2.ok, false);
  assert.match(res2.error, /已存在或正在写入/);

  releaseFirstWrite();
  const res1 = await p1;
  assert.equal(res1.ok, true);
  assert.equal(res1.itemId, 'word_01');
  assert.equal(writeCount, 1);

  __setMockCorpusAdapter('proj-race', null);
});

test('extractZipEntries rejects ZIP entries declaring uncompressed size over 16 MiB', async () => {
  // Build a minimal valid ZIP structure whose Central Directory declares uncompressedSize = 20 MiB
  const name = new TextEncoder().encode('bomb.bin');
  const localHeader = new Uint8Array(30 + name.length);
  const ldv = new DataView(localHeader.buffer);
  ldv.setUint32(0, 0x04034b50, true);
  ldv.setUint16(26, name.length, true);
  localHeader.set(name, 30);

  const cdHeader = new Uint8Array(46 + name.length);
  const cdv = new DataView(cdHeader.buffer);
  cdv.setUint32(0, 0x02014b50, true);
  cdv.setUint16(10, 0, true); // store
  cdv.setUint32(20, 0, true); // compressedSize
  cdv.setUint32(24, 20 * 1024 * 1024, true); // declared uncompressedSize = 20 MiB > 16 MiB
  cdv.setUint16(28, name.length, true);
  cdv.setUint32(42, 0, true);
  cdHeader.set(name, 46);

  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(10, 1, true);
  edv.setUint32(12, cdHeader.length, true);
  edv.setUint32(16, localHeader.length, true);

  const zipBytes = new Uint8Array(localHeader.length + cdHeader.length + eocd.length);
  zipBytes.set(localHeader, 0);
  zipBytes.set(cdHeader, localHeader.length);
  zipBytes.set(eocd, localHeader.length + cdHeader.length);

  await assert.rejects(() => extractZipEntries(zipBytes), /超出单文件上限/);
});

test('modelStore saveAndActivateProfile validates .tgnn v2 header & kind, and restoreModelProfile trusts binary header kind', async () => {
  // Invalid bytes must be rejected by saveAndActivateProfile
  await assert.rejects(
    () =>
      useModelProfileStore.getState().saveAndActivateProfile({
        name: 'Bad Model',
        kind: 'vad',
        source: 'imported',
        bytes: new Uint8Array([1, 2, 3, 4])
      }),
    /损坏|不完整|有效/
  );

  // Build a valid minimal .tgnn v2 binary for arch_id=2 (vad)
  const headerLen = 64;
  const numLayers = 1;
  const channelCount = 1;
  const weightBytes = 4;
  const totalLen = headerLen + numLayers * 20 + channelCount * 8 + weightBytes;
  const vadBytes = new Uint8Array(totalLen);
  vadBytes[0] = 0x54; // T
  vadBytes[1] = 0x47; // G
  vadBytes[2] = 0x4e; // N
  vadBytes[3] = 0x4e; // N
  const dv = new DataView(vadBytes.buffer);
  dv.setUint16(4, 2, true); // version 2
  dv.setUint16(6, 2, true); // archId = 2 (vad)
  dv.setUint32(8, 16000, true); // sampleRate
  dv.setUint16(12, 160, true); // hopSamples
  dv.setUint16(14, 16, true); // inDim
  dv.setUint16(16, 2, true); // outDim
  dv.setUint16(18, 16, true); // hiddenDim
  dv.setUint16(20, numLayers, true);
  dv.setUint32(24, weightBytes, true);
  dv.setUint32(28, channelCount, true);

  // Compute IEEE CRC32 of payload
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = headerLen; i < vadBytes.length; i++) {
    crc = table[(crc ^ vadBytes[i]) & 0xff] ^ (crc >>> 8);
  }
  dv.setUint32(32, (crc ^ 0xffffffff) >>> 0, true);

  // Mismatched kind ('seg' for a 'vad' binary) must reject
  await assert.rejects(
    () =>
      useModelProfileStore.getState().saveAndActivateProfile({
        name: 'Spoofed Seg',
        kind: 'seg',
        source: 'imported',
        bytes: vadBytes
      }),
    /不匹配/
  );

  // restoreModelProfile must override spoofed profile.kind='seg' with binary-validated 'vad'
  await useModelProfileStore.getState().restoreModelProfile(
    {
      id: 'mdl_spoof_test',
      name: 'Restored VAD',
      kind: 'seg',
      createdAt: 1000,
      sizeBytes: vadBytes.byteLength,
      source: 'imported'
    },
    vadBytes
  );
  const restored = useModelProfileStore.getState().profiles.find((p) => p.id === 'mdl_spoof_test');
  assert.ok(restored);
  assert.equal(restored.kind, 'vad');
});

test('closePluginModal cleans up modal cleanly and enable/disable lifecycle lock serializes concurrent toggles', async () => {
  localStorage.clear();
  await pluginHost.init();

  const events = [];
  const pluginId = 'test.mutex-plugin';
  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: pluginId,
        version: '1.0.0',
        name: 'Mutex Plugin',
        shortTitle: 'Mutex',
        description: 'Test lifecycle lock',
        platforms: ['web', 'singlefile', 'desktop'],
        permissions: [],
        source: 'builtin'
      },
      async activate() {
        events.push('activate:start');
        await new Promise((r) => setTimeout(r, 20));
        events.push('activate:end');
      },
      async deactivate() {
        events.push('deactivate:start');
        await new Promise((r) => setTimeout(r, 10));
        events.push('deactivate:end');
      }
    },
    undefined,
    { defaultEnabled: false }
  );

  const pEnable = usePluginStore.getState().enablePlugin(pluginId);
  const pDisable = usePluginStore.getState().disablePlugin(pluginId);
  await Promise.all([pEnable, pDisable]);

  // Must strictly serialize activate before deactivate (no interleaving)
  assert.deepEqual(events, ['activate:start', 'activate:end', 'deactivate:start', 'deactivate:end']);
  assert.equal(usePluginStore.getState().plugins[pluginId].enabled, false);

  // Re-enable and verify closing modal via closePluginModal invokes cleanup once
  await usePluginStore.getState().enablePlugin(pluginId);
  const ctx = pluginHost.getPluginContext(pluginId);
  assert.ok(ctx);
  let cleanupCalls = 0;
  ctx.ui.openModal({ title: 'X-Close Test', mount: () => {} });
  const modalId = usePluginStore.getState().activeModals[0].id;
  setPluginModalCleanup(modalId, () => {
    cleanupCalls += 1;
  });
  closePluginModal(modalId);
  assert.equal(cleanupCalls, 1);
  assert.equal(usePluginStore.getState().activeModals.length, 0);
});

// ============================================================================
// corpus.createProject
// ============================================================================

test('corpus.createProject enforces corpus:write permission and validates inputs', async () => {
  localStorage.clear();
  clearPluginHostBridgeHooks();
  await pluginHost.init();

  const readOnlyId = 'test.corpus-create-ro';
  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: readOnlyId,
        version: '1.0.0',
        name: 'Corpus Create RO',
        shortTitle: 'RO',
        description: 'No corpus:write permission',
        platforms: ['web', 'singlefile', 'desktop'],
        permissions: ['corpus:read'],
        source: 'builtin'
      }
    },
    undefined,
    { defaultEnabled: true }
  );
  await usePluginStore.getState().enablePlugin(readOnlyId);
  const roCtx = pluginHost.getPluginContext(readOnlyId);
  assert.ok(roCtx);

  await assert.rejects(
    () =>
      roCtx.corpus.createProject({
        name: 'Denied',
        items: [{ stem: '001_a', pcm: new Float32Array(160), sampleRate: 16000 }]
      }),
    /缺少权限：corpus:write/
  );

  const rwId = 'test.corpus-create-rw';
  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: rwId,
        version: '1.0.0',
        name: 'Corpus Create RW',
        shortTitle: 'RW',
        description: 'Has corpus:write permission',
        platforms: ['web', 'singlefile', 'desktop'],
        permissions: ['corpus:read', 'corpus:write'],
        source: 'builtin'
      }
    },
    undefined,
    { defaultEnabled: true }
  );
  await usePluginStore.getState().enablePlugin(rwId);
  const rwCtx = pluginHost.getPluginContext(rwId);
  assert.ok(rwCtx);

  // Empty items rejected
  const emptyRes = await rwCtx.corpus.createProject({ name: 'Empty', items: [] });
  assert.equal(emptyRes.ok, false);
  assert.match(emptyRes.error, /至少需要包含 1 条/);

  // Bridge hook missing
  const noHookRes = await rwCtx.corpus.createProject({
    name: 'NoHook',
    items: [{ stem: '001_a', pcm: new Float32Array(160), sampleRate: 16000 }]
  });
  assert.equal(noHookRes.ok, false);
  assert.match(noHookRes.error, /尚未就绪/);

  setPluginHostBridgeHooks({
    createCorpusProject: async ({ count }) => ({
      ok: true,
      tabId: 'tab-new',
      projectId: 'proj-new',
      count
    })
  });

  try {
    // Path traversal stem rejected
    const badStemRes = await rwCtx.corpus.createProject({
      name: 'BadStem',
      items: [{ stem: '../evil', pcm: new Float32Array(160), sampleRate: 16000 }]
    });
    assert.equal(badStemRes.ok, false);
    assert.match(badStemRes.error, /无效/);

    // Neither audio nor TextGrid rejected
    const noPayloadRes = await rwCtx.corpus.createProject({
      name: 'NoPayload',
      items: [{ stem: '001_empty' }]
    });
    assert.equal(noPayloadRes.ok, false);
    assert.match(noPayloadRes.error, /缺少有效音频或 TextGrid/);

    // Invalid TextGrid invariants rejected
    const badTgRes = await rwCtx.corpus.createProject({
      name: 'BadTg',
      items: [
        {
          stem: '001_badtg',
          pcm: new Float32Array(160),
          sampleRate: 16000,
          textGrid: { name: 'bad', xmin: 1, xmax: 0, tiers: [] }
        }
      ]
    });
    assert.equal(badTgRes.ok, false);
    assert.match(badTgRes.error, /TextGrid 无效/);
  } finally {
    clearPluginHostBridgeHooks();
  }
});

test('corpus.createProject encodes WAV, serializes TextGrid, deduplicates stems, and builds .tgrid-project.json', async () => {
  localStorage.clear();
  clearPluginHostBridgeHooks();
  await pluginHost.init();

  const serializedCalls = [];
  __setMockPlatformBridge({
    async serializeTextGrid(tg, format) {
      serializedCalls.push({ name: tg.name, format });
      return new TextEncoder().encode(`File type = "ooTextFile"\nObject class = "TextGrid"\n// ${tg.name}\n`);
    }
  });

  const pluginId = 'test.corpus-create-ok';
  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: pluginId,
        version: '1.0.0',
        name: 'Corpus Create OK',
        shortTitle: 'CreateOK',
        description: 'Creates memory corpus projects',
        platforms: ['web', 'singlefile', 'desktop'],
        permissions: ['corpus:read', 'corpus:write'],
        source: 'builtin'
      }
    },
    undefined,
    { defaultEnabled: true }
  );
  await usePluginStore.getState().enablePlugin(pluginId);
  const ctx = pluginHost.getPluginContext(pluginId);
  assert.ok(ctx);

  const capturedPayloads = [];
  setPluginHostBridgeHooks({
    createCorpusProject: async (params) => {
      capturedPayloads.push(params);
      return {
        ok: true,
        tabId: `tab-${capturedPayloads.length}`,
        projectId: `proj-${capturedPayloads.length}`,
        count: params.count
      };
    }
  });

  try {
    const preEncodedWav = encodeMonoPcmToWav(new Float32Array(4000), 16000); // 0.25s
    const tg0 = {
      name: '001_ti.TextGrid',
      xmin: 0,
      xmax: 0.5,
      tiers: [
        {
          kind: 'intervalTier',
          name: '字词',
          xmin: 0,
          xmax: 0.5,
          intervals: [{ xmin: 0, xmax: 0.5, text: '题' }],
          points: []
        },
        {
          kind: 'intervalTier',
          name: '音标',
          xmin: 0,
          xmax: 0.5,
          intervals: [{ xmin: 0, xmax: 0.5, text: 'tʰi35' }],
          points: []
        }
      ]
    };
    const tgOnly = {
      name: '003_tgonly.TextGrid',
      xmin: 0,
      xmax: 0.8,
      tiers: [
        {
          kind: 'intervalTier',
          name: '字词',
          xmin: 0,
          xmax: 0.8,
          intervals: [{ xmin: 0, xmax: 0.8, text: '云' }],
          points: []
        },
        {
          kind: 'intervalTier',
          name: '音标',
          xmin: 0,
          xmax: 0.8,
          intervals: [{ xmin: 0, xmax: 0.8, text: 'yn35' }],
          points: []
        }
      ]
    };

    const res = await ctx.corpus.createProject({
      name: '方言字表录音',
      activateIndex: 1,
      items: [
        {
          stem: '001_题',
          label: '题',
          group: '齐韵',
          pcm: new Float32Array(8000), // 0.5s @ 16kHz
          sampleRate: 16000,
          textGrid: tg0
        },
        {
          stem: '002_地.wav',
          label: '地',
          audioBytes: preEncodedWav
        },
        {
          stem: '001_题', // duplicate stem -> auto-deduped to 001_题_2
          label: '题(重录)',
          pcm: new Float32Array(4000),
          sampleRate: 16000
        },
        {
          stem: '003_云',
          label: '云',
          textGrid: tgOnly
        }
      ]
    });

    assert.equal(res.ok, true);
    assert.equal(res.tabId, 'tab-1');
    assert.equal(res.projectId, 'proj-1');
    assert.equal(res.count, 4);
    assert.equal(capturedPayloads.length, 1);

    const payload = capturedPayloads[0];
    assert.equal(payload.projectName, '方言字表录音');
    assert.equal(payload.openSidebar, true);
    assert.equal(payload.preferredItemId, '002_地');
    assert.ok(payload.rootKey.startsWith(`plugin:${pluginId}:`));

    const fileMap = new Map(payload.files.map((f) => [f.relPath, f.bytes]));
    assert.ok(fileMap.has('001_题.wav'));
    assert.ok(fileMap.has('001_题.TextGrid'));
    assert.ok(fileMap.has('002_地.wav'));
    assert.ok(!fileMap.has('002_地.TextGrid'));
    assert.ok(fileMap.has('001_题_2.wav'));
    assert.ok(!fileMap.has('003_云.wav'));
    assert.ok(fileMap.has('003_云.TextGrid'));
    assert.ok(fileMap.has('.tgrid-project.json'));

    // Verify PCM -> WAV encoding validity
    assert.equal(probeWavDurationBytes(fileMap.get('001_题.wav')), 0.5);
    assert.equal(probeWavDurationBytes(fileMap.get('002_地.wav')), 0.25);
    assert.equal(probeWavDurationBytes(fileMap.get('001_题_2.wav')), 0.25);

    // Verify serialized TextGrid calls
    assert.equal(serializedCalls.length, 2);
    assert.equal(serializedCalls[0].format, 'longText');

    // Verify .tgrid-project.json contents
    const projJson = JSON.parse(new TextDecoder().decode(fileMap.get('.tgrid-project.json')));
    assert.equal(projJson.schemaVersion, 1);
    assert.equal(projJson.projectName, '方言字表录音');
    assert.equal(projJson.activeItemId, '002_地');
    assert.deepEqual(projJson.tierTemplate, [
      { name: '字词', kind: 'intervalTier' },
      { name: '音标', kind: 'intervalTier' }
    ]);
    assert.deepEqual(projJson.options, { autoPlay: false, autoVad: false, targetTierIndex: 1 });
    assert.equal(projJson.items['001_题'].label, '题');
    assert.equal(projJson.items['001_题'].ipaPreview, 'tʰi35');
    assert.equal(projJson.items['001_题'].note, '齐韵');
    assert.deepEqual(projJson.items['001_题'].meta, { group: '齐韵' });
    assert.equal(projJson.items['001_题'].duration, 0.5);
    assert.equal(projJson.items['002_地'].label, '地');
    assert.equal(projJson.items['002_地'].duration, 0.25);
    assert.equal(projJson.items['001_题_2'].label, '题(重录)');
    assert.equal(projJson.items['003_云'].audioRelPath, '');
    assert.equal(projJson.items['003_云'].duration, 0.8);

    // Second call gets a distinct rootKey and respects openSidebar: false
    const res2 = await ctx.corpus.createProject({
      name: '第二批次',
      openSidebar: false,
      activateIndex: 99,
      items: [{ stem: '001_a', pcm: new Float32Array(160), sampleRate: 16000 }]
    });
    assert.equal(res2.ok, true);
    assert.equal(capturedPayloads[1].openSidebar, false);
    assert.equal(capturedPayloads[1].preferredItemId, '001_a');
    assert.notEqual(capturedPayloads[1].rootKey, capturedPayloads[0].rootKey);
  } finally {
    clearPluginHostBridgeHooks();
  }
});
