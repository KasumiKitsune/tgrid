import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

import {
  BACKUP_SCHEMA_VERSION,
  EXCLUDED_BACKUP_LOCAL_KEYS,
  countCustomDictEntriesFromPluginSettings,
  isBackupableAppSettingKey,
  isZipSignature,
  mergeMandarinPluginConfigJson,
  sanitizeBackupLocalPluginEntry,
  sanitizePluginPrefs,
  validateBackupManifestShape
} from '../src/utils/backupCore.ts';
import {
  loadPersistedSession,
  normalizePathKey,
  savePersistedSession
} from '../src/utils/sessionPersistence.ts';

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
    export function isTauriRuntime() { return false; }
    export function getPlatformBridge() {
      return {
        async buildZipStore() { return new Uint8Array(); },
        async openExternalUrl() {}
      };
    }
  `,
  'virtual:stub-editor-store': `
    let rehydrateCalls = 0;
    const state = {
      tabs: [],
      activeTabId: 'tab-1',
      tg: { xmin: 0, xmax: 1, tiers: [] },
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
      audioName: '',
      audioSampleRate: 16000,
      audioDuration: 0,
      audioOffset: 0,
      audioFilePath: null,
      analysis: null,
      get __rehydrateCalls() { return rehydrateCalls; },
      __resetRehydrateCalls() { rehydrateCalls = 0; },
      rehydrateFromStorage() { rehydrateCalls += 1; },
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
      subscribe: () => () => {}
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
    export function getCorpusAdapter() { return null; }
  `
};

if (typeof nodeModule.registerHooks === 'function') {
  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      const clean = specifier.replace(/\.tsx?$/, '');
      if (clean.endsWith('/PlatformBridge')) {
        return { url: 'virtual:stub-platform-bridge', shortCircuit: true };
      }
      if (clean.endsWith('/useEditorStore')) {
        return { url: 'virtual:stub-editor-store', shortCircuit: true };
      }
      if (clean.endsWith('/tabAudioStore')) {
        return { url: 'virtual:stub-tab-audio', shortCircuit: true };
      }
      if (clean.endsWith('/vadCache')) {
        return { url: 'virtual:stub-vad-cache', shortCircuit: true };
      }
      if (clean.endsWith('/acousticSnapClient')) {
        return { url: 'virtual:stub-acoustic-snap', shortCircuit: true };
      }
      if (clean.endsWith('/workspaceAdapter')) {
        return { url: 'virtual:stub-corpus-adapter', shortCircuit: true };
      }
      if (
        (specifier.startsWith('./') || specifier.startsWith('../')) &&
        context.parentURL?.startsWith('file:')
      ) {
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
}

const {
  applyBackupRestore,
  collectBackupInventory,
  inspectBackupBytes,
  mergePluginHostPrefs,
  requestPersistentStorage,
  requestPersistentStorageOnce
} = await import('../src/utils/backupManager.ts');
const { setModelBridgeHooks, useModelProfileStore } = await import('../src/plugins/modelStore.ts');
const { usePluginStore, pluginHost } = await import('../src/plugins/host.ts');
const {
  PLUGIN_PREFS_STORAGE_KEY,
  createPluginBlobStorage,
  loadAllLocalPluginRecords,
  loadPluginHostPrefs,
  saveLocalPluginRecord
} = await import('../src/plugins/storage.ts');
const { parseLocalPluginSingleJs, stripSingleRootDirectory } = await import(
  '../src/plugins/localLoader.ts'
);
const { useEditorStore } = await import('../src/store/useEditorStore.ts');

function makeValidTgnnBytes(kind = 'seg', modelTag = 'test-dialect') {
  const headerSize = 64;
  const numLayers = 1;
  const channelCount = 1;
  const weightBytes = 16;
  const payloadSize = numLayers * 20 + channelCount * 8 + weightBytes;
  const buf = new Uint8Array(headerSize + payloadSize);
  const view = new DataView(buf.buffer);

  buf[0] = 0x54;
  buf[1] = 0x47;
  buf[2] = 0x4e;
  buf[3] = 0x4e;
  view.setUint16(4, 2, true);
  view.setUint16(6, kind === 'vad' ? 2 : 3, true);
  view.setUint32(8, 16000, true);
  view.setUint16(12, 160, true);
  view.setUint16(14, 13, true);
  view.setUint16(16, 2, true);
  view.setUint16(18, 16, true);
  view.setUint16(20, numLayers, true);
  view.setUint32(24, weightBytes, true);
  view.setUint32(28, channelCount, true);

  for (let i = headerSize; i < buf.length; i++) {
    buf[i] = (i * 17) & 0xff;
  }

  let crc = 0xffffffff;
  for (let i = headerSize; i < buf.length; i++) {
    crc ^= buf[i];
    for (let k = 0; k < 8; k++) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  view.setUint32(32, (crc ^ 0xffffffff) >>> 0, true);

  const tagBytes = new TextEncoder().encode(modelTag);
  buf.set(tagBytes.subarray(0, 28), 36);
  return buf;
}

test('isBackupableAppSettingKey includes TGrid preferences and excludes session/draft/volatile keys', () => {
  assert.equal(isBackupableAppSettingKey('tg_ui_scale_v1'), true);
  assert.equal(isBackupableAppSettingKey('tg_f0_range_prefs_v1'), true);
  assert.equal(isBackupableAppSettingKey('textgrid_export_prefs_v1'), true);
  assert.equal(isBackupableAppSettingKey('tg_ipa_recent'), true);

  assert.equal(isBackupableAppSettingKey('tg_last_session_v1'), false);
  assert.equal(isBackupableAppSettingKey('tgrid_last_dir_v1'), false);
  assert.equal(isBackupableAppSettingKey('tg_has_opened_v1'), false);
  assert.equal(isBackupableAppSettingKey('tg_plugins_prefs_v1'), false);
  assert.equal(isBackupableAppSettingKey('tg_active_models_v1'), false);
  assert.equal(isBackupableAppSettingKey('tg_plugin:tgrid.mandarin-pinyin-ipa:config'), false);
  assert.equal(isBackupableAppSettingKey('unrelated_key'), false);

  assert.equal(EXCLUDED_BACKUP_LOCAL_KEYS.has('tg_last_session_v1'), true);
});

test('countCustomDictEntriesFromPluginSettings counts non-empty customDict entries', () => {
  const count = countCustomDictEntriesFromPluginSettings({
    'tg_plugin:tgrid.mandarin-pinyin-ipa:config': JSON.stringify({
      ipaPreset: 'sinological',
      customDict: { 银行: 'yín háng', 乐清: 'yuè qīng', '': 'ignored' }
    })
  });
  assert.equal(count, 2);
  assert.equal(countCustomDictEntriesFromPluginSettings(undefined), 0);
});

test('mergeMandarinPluginConfigJson preserves existing local customDict entries in merge mode', () => {
  const existing = JSON.stringify({
    ipaPreset: 'broad',
    customDict: { 本土词: 'běn tǔ cí', 银行: 'xíng' }
  });
  const incoming = JSON.stringify({
    ipaPreset: 'sinological',
    customDict: { 银行: 'yín háng', 新词: 'xīn cí' }
  });
  const merged = JSON.parse(mergeMandarinPluginConfigJson(existing, incoming));
  assert.equal(merged.ipaPreset, 'sinological');
  assert.deepEqual(merged.customDict, {
    本土词: 'běn tǔ cí',
    银行: 'yín háng',
    新词: 'xīn cí'
  });
});

test('validateBackupManifestShape validates schema and rejects non-TGrid JSON', () => {
  const valid = validateBackupManifestShape({
    app: 'tgrid',
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: '0.2.1',
    createdAt: 1732920000000,
    includesSettings: true,
    includesAssets: false,
    appSettings: { tg_ui_scale_v1: '1.1' }
  });
  assert.equal(valid.app, 'tgrid');
  assert.equal(valid.schemaVersion, 1);
  assert.equal(valid.includesSettings, true);

  assert.throws(() => validateBackupManifestShape([]), /备份文件内容无效/);
  assert.throws(
    () => validateBackupManifestShape({ app: 'other', schemaVersion: 1 }),
    /不是 TGrid 备份文件/
  );
  assert.throws(
    () => validateBackupManifestShape({ app: 'tgrid', schemaVersion: 99 }),
    /不受当前版本支持/
  );

  assert.equal(isZipSignature(new Uint8Array([0x50, 0x4b, 0x03, 0x04])), true);
  assert.equal(isZipSignature(new Uint8Array([0x7b, 0x22, 0x61, 0x22])), false);
});

test('sanitizePluginPrefs deeply sanitizes non-plain objects, corrupted arrays, and boolean dictionaries', () => {
  assert.deepEqual(sanitizePluginPrefs([1, 2, 3]), {
    enabledIds: [],
    pinnedIds: [],
    lastActivePluginId: null
  });
  assert.deepEqual(sanitizePluginPrefs('corrupted'), {
    enabledIds: [],
    pinnedIds: [],
    lastActivePluginId: null
  });

  const fromCorruptArrays = sanitizePluginPrefs({
    enabledIds: ['builtin.a', '', 123, null, 'builtin.a', '  builtin.b  '],
    pinnedIds: ['p1', 'p2', 'p3', 'p4'],
    lastActivePluginId: 999,
    ribbonTabIds: 'not-an-array'
  });
  assert.deepEqual(fromCorruptArrays, {
    enabledIds: ['builtin.a', 'builtin.b'],
    pinnedIds: ['p1', 'p2', 'p3'],
    lastActivePluginId: null
  });

  const fromBoolDict = sanitizePluginPrefs({
    enabled: { 'plugin.alpha': true, 'plugin.beta': false, 'plugin.bad': 'yes' },
    pinned: { 'plugin.alpha': true },
    ribbonTabs: { 'plugin.alpha': true, 'plugin.beta': false }
  });
  assert.deepEqual(fromBoolDict, {
    enabledIds: ['plugin.alpha'],
    pinnedIds: ['plugin.alpha'],
    lastActivePluginId: null,
    ribbonTabIds: ['plugin.alpha']
  });
});

test('mergePluginHostPrefs preserves and merges ribbonTabIds and knownRibbonPluginIds', () => {
  const merged = mergePluginHostPrefs(
    {
      enabledIds: ['builtin.a', 'local.one'],
      pinnedIds: ['builtin.a'],
      lastActivePluginId: 'builtin.a',
      knownBuiltinIds: ['builtin.a'],
      ribbonTabIds: ['builtin.a'],
      knownRibbonPluginIds: ['builtin.a']
    },
    {
      enabledIds: ['builtin.a', 'builtin.b'],
      pinnedIds: ['builtin.b', 'local.one', 'local.extra'],
      lastActivePluginId: 'builtin.b',
      knownBuiltinIds: ['builtin.b'],
      ribbonTabIds: ['builtin.b', 'builtin.a'],
      knownRibbonPluginIds: ['builtin.b']
    }
  );

  assert.deepEqual(merged.enabledIds, ['builtin.a', 'local.one', 'builtin.b']);
  assert.deepEqual(merged.pinnedIds, ['builtin.a', 'builtin.b', 'local.one']);
  assert.equal(merged.lastActivePluginId, 'builtin.a');
  assert.deepEqual(merged.knownBuiltinIds, ['builtin.a', 'builtin.b']);
  assert.deepEqual(merged.ribbonTabIds, ['builtin.a', 'builtin.b']);
  assert.deepEqual(merged.knownRibbonPluginIds, ['builtin.a', 'builtin.b']);
});

test('applyBackupRestore preserves model IDs, keeps repeated merge idempotent, restores ribbonTabIds & activeModels, and cleans blobs on overwrite', async () => {
  localStorage.clear();

  pluginHost.registerBuiltinPlugin(
    {
      manifest: {
        id: 'test.builtin-ribbon',
        version: '1.0.0',
        name: 'Test Ribbon Plugin',
        shortTitle: 'Test',
        description: 'Test',
        platforms: ['web', 'singlefile', 'desktop'],
        permissions: [],
        source: 'builtin',
        contributes: {
          ribbonTab: { id: 'main', label: '测试页签', defaultVisible: false }
        }
      }
    },
    undefined,
    { defaultEnabled: true, defaultPinned: false }
  );
  await usePluginStore.getState().init();

  const segBytes = makeValidTgnnBytes('seg', 'wenzhou-seg');
  const vadBytes = makeValidTgnnBytes('vad', 'wenzhou-vad');

  const bundle = {
    format: 'archive',
    fileName: 'test.tgrid-backup',
    createdAt: 1732920000000,
    appVersion: '0.2.1',
    includesSettings: true,
    includesAssets: true,
    appSettingsCount: 0,
    pluginSettingsCount: 1,
    customDictCount: 0,
    modelCount: 2,
    modelBytes: segBytes.byteLength + vadBytes.byteLength,
    localPluginCount: 0,
    manifest: {
      app: 'tgrid',
      schemaVersion: BACKUP_SCHEMA_VERSION,
      appVersion: '0.2.1',
      createdAt: 1732920000000,
      includesSettings: true,
      includesAssets: true,
      appSettings: {},
      pluginSettings: {
        'tg_plugin:test.builtin-ribbon:opt': JSON.stringify('enabled')
      },
      pluginPrefs: {
        enabledIds: ['test.builtin-ribbon'],
        pinnedIds: ['test.builtin-ribbon'],
        lastActivePluginId: 'test.builtin-ribbon',
        knownBuiltinIds: ['test.builtin-ribbon'],
        ribbonTabIds: ['test.builtin-ribbon'],
        knownRibbonPluginIds: ['test.builtin-ribbon']
      },
      activeModels: {
        segId: 'mdl_seg_orig_001',
        vadId: null
      },
      models: [
        {
          profile: {
            id: 'mdl_seg_orig_001',
            name: '温州话边界模型',
            kind: 'seg',
            createdAt: 1732900000000,
            sizeBytes: segBytes.byteLength,
            source: 'trained'
          },
          fileName: 'models/01_mdl_seg_orig_001.tgnn'
        },
        {
          profile: {
            id: 'mdl_vad_orig_002',
            name: '温州话语音检测模型',
            kind: 'vad',
            createdAt: 1732900001000,
            sizeBytes: vadBytes.byteLength,
            source: 'trained'
          },
          fileName: 'models/02_mdl_vad_orig_002.tgnn'
        }
      ],
      localPlugins: []
    },
    modelFiles: new Map([
      ['models/01_mdl_seg_orig_001.tgnn', segBytes],
      ['models/02_mdl_vad_orig_002.tgnn', vadBytes]
    ])
  };

  const pushedBridgeCalls = [];
  setModelBridgeHooks({
    setActiveSegModelBytes: (_bytes, profileId) => {
      pushedBridgeCalls.push({ kind: 'seg', profileId });
    },
    setActiveVadModelBytes: (_bytes, profileId) => {
      pushedBridgeCalls.push({ kind: 'vad', profileId });
    },
    resetBuiltinModel: () => {}
  });

  useEditorStore.getState().__resetRehydrateCalls?.();

  // First merge restore
  const res1 = await applyBackupRestore(bundle, 'merge');
  assert.equal(res1.restoredModels, 2);
  assert.equal(res1.restoredPluginSettings, 1);
  assert.equal(res1.needsReloadHint, true);
  assert.equal(useEditorStore.getState().__rehydrateCalls, 1);

  const modelState1 = useModelProfileStore.getState();
  assert.equal(modelState1.profiles.length, 2);
  assert.ok(
    modelState1.profiles.some((p) => p.id === 'mdl_seg_orig_001' && p.name === '温州话边界模型')
  );
  assert.ok(
    modelState1.profiles.some((p) => p.id === 'mdl_vad_orig_002' && p.name === '温州话语音检测模型')
  );
  assert.equal(modelState1.activeSegId, 'mdl_seg_orig_001');
  assert.equal(modelState1.activeVadId, null);
  assert.deepEqual(pushedBridgeCalls, [{ kind: 'seg', profileId: 'mdl_seg_orig_001' }]);

  const storedPrefs = loadPluginHostPrefs();
  assert.ok(storedPrefs.ribbonTabIds?.includes('test.builtin-ribbon'));
  assert.ok(usePluginStore.getState().ribbonTabIds.includes('test.builtin-ribbon'));
  assert.ok(usePluginStore.getState().pinnedIds.includes('test.builtin-ribbon'));

  // Second identical merge restore MUST be 100% idempotent with ZERO duplicate `（恢复）` models
  const res2 = await applyBackupRestore(bundle, 'merge');
  assert.equal(res2.restoredModels, 0);
  const modelState2 = useModelProfileStore.getState();
  assert.equal(modelState2.profiles.length, 2);
  assert.equal(
    modelState2.profiles.some((p) => p.name.includes('（恢复）')),
    false
  );

  // Overwrite restore must also delete blobs belonging to removed local plugins
  await saveLocalPluginRecord({
    id: 'local.old-blob-plugin',
    manifest: {
      id: 'local.old-blob-plugin',
      version: '1.0.0',
      name: 'Old Local',
      shortTitle: 'Old',
      description: '',
      platforms: ['web', 'singlefile', 'desktop'],
      permissions: [],
      source: 'local'
    },
    sourceCode: 'export const plugin = {};',
    trustState: 'pending-trust',
    trustedPermissions: [],
    installedAt: Date.now()
  });
  const blobApi = createPluginBlobStorage('local.old-blob-plugin');
  await blobApi.put('cache.bin', new Uint8Array([1, 2, 3]));
  assert.deepEqual(await blobApi.list(), ['cache.bin']);

  // In overwrite mode with activeModels.segId = null, activeSegId resets back to built-in (null)
  const overwriteBundle = {
    ...bundle,
    manifest: {
      ...bundle.manifest,
      activeModels: { segId: null, vadId: 'mdl_vad_orig_002' }
    }
  };
  const res3 = await applyBackupRestore(overwriteBundle, 'overwrite');
  assert.equal(res3.restoredModels, 2);
  assert.deepEqual(await blobApi.list(), []);
  assert.equal(useModelProfileStore.getState().activeSegId, null);
  assert.equal(useModelProfileStore.getState().activeVadId, 'mdl_vad_orig_002');
  assert.ok(localStorage.getItem(PLUGIN_PREFS_STORAGE_KEY));
});

test('applyBackupRestore overwrite explicitly removes PLUGIN_PREFS_STORAGE_KEY when !manifest.pluginPrefs, skips corrupted localPlugins, and guards collectBackupInventory', async () => {
  localStorage.clear();
  localStorage.setItem(
    PLUGIN_PREFS_STORAGE_KEY,
    JSON.stringify({ enabledIds: ['test.builtin-ribbon'], pinnedIds: ['test.builtin-ribbon'], lastActivePluginId: 'test.builtin-ribbon', ribbonTabIds: ['test.builtin-ribbon'] })
  );

  // Save a broken record missing manifest in memory store to verify collectBackupInventory optional chaining
  await saveLocalPluginRecord({
    id: 'local.broken-in-db',
    manifest: undefined,
    sourceCode: 'export const broken = 1;',
    trustState: 'pending-trust',
    trustedPermissions: [],
    installedAt: Date.now()
  });
  const invBefore = await collectBackupInventory();
  assert.ok(invBefore.localPluginBytes >= 10);

  const rawBackupJson = new TextEncoder().encode(
    JSON.stringify({
      app: 'tgrid',
      schemaVersion: BACKUP_SCHEMA_VERSION,
      appVersion: '0.2.1',
      createdAt: 1732920000000,
      includesSettings: true,
      includesAssets: true,
      appSettings: { tg_ui_scale_v1: '1.2' },
      localPlugins: [
        { id: 'local.no-manifest', sourceCode: 'export default {}' },
        { id: 'local.no-name', manifest: { id: 'local.no-name', name: '   ' }, sourceCode: 'x' },
        { id: 'local.mismatch', manifest: { id: 'local.other', name: 'Mismatch' }, sourceCode: 'x' },
        { id: '../evil', manifest: { id: '../evil', name: 'Traversal' }, sourceCode: 'x' },
        {
          id: 'local.good-restored',
          manifest: {
            id: 'local.good-restored',
            version: '1.0.0',
            name: 'Good Restored Plugin',
            iconSvg: '<svg viewBox="0 0 16 16"></svg>'
          },
          sourceCode: 'export const plugin = {};',
          installedAt: 1732920000000
        }
      ]
    })
  );

  assert.equal(sanitizeBackupLocalPluginEntry({ id: 'a', sourceCode: 'x' }), null);

  const inspected = await inspectBackupBytes(rawBackupJson, 'clean-overwrite.json');
  assert.equal(inspected.localPluginCount, 1);
  assert.equal(inspected.manifest.pluginPrefs, undefined);

  const res = await applyBackupRestore(inspected, 'overwrite');
  assert.equal(res.restoredAppSettings, 1);
  assert.equal(res.restoredLocalPlugins, 1);

  assert.equal(localStorage.getItem(PLUGIN_PREFS_STORAGE_KEY), null);
  assert.deepEqual(usePluginStore.getState().pinnedIds, []);
  assert.deepEqual(usePluginStore.getState().ribbonTabIds, []);

  const recordsAfter = await loadAllLocalPluginRecords();
  assert.equal(recordsAfter.length, 1);
  assert.equal(recordsAfter[0].id, 'local.good-restored');
  assert.equal(recordsAfter[0].trustState, 'pending-trust');
});

test('requestPersistentStorage allows manual retry even after requestPersistentStorageOnce failed', async () => {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let persistCalls = 0;
  let grantedState = false;

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {
      storage: {
        async persisted() {
          return grantedState;
        },
        async persist() {
          persistCalls += 1;
          if (persistCalls >= 2) {
            grantedState = true;
          }
          return grantedState;
        }
      }
    }
  });

  try {
    const first = await requestPersistentStorageOnce();
    assert.equal(first, false);
    const callsAfterFirst = persistCalls;
    assert.ok(callsAfterFirst >= 1);

    const silentRetry = await requestPersistentStorageOnce();
    assert.equal(silentRetry, false);
    assert.equal(persistCalls, callsAfterFirst);

    const manualRetry = await requestPersistentStorage();
    assert.equal(manualRetry, true);
    assert.equal(persistCalls, callsAfterFirst + 1);
  } finally {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, 'navigator', prevDescriptor);
    } else {
      delete globalThis.navigator;
    }
  }
});

test('sessionPersistence normalizes NFD/NFC paths and preserves Collection active sub-object index', () => {
  localStorage.clear();
  const nfcPath = '/Users/linguist/Corpus/01_m\u01CE.Collection';
  const nfdPath = '/Users/linguist/Corpus/01_ma\u030C.Collection';
  assert.equal(normalizePathKey(nfcPath), normalizePathKey(nfdPath));

  savePersistedSession({
    version: 1,
    activeIndex: 1,
    tabs: [
      {
        kind: 'single',
        filePath: nfcPath,
        collectionActiveIdx: 4,
        audioFilePath: '/Users/linguist/Corpus/01_m\u01CE.wav',
        viewDomain: { min: 0.5, max: 2.5 }
      },
      {
        kind: 'single',
        filePath: nfdPath,
        collectionActiveIdx: 1
      },
      {
        kind: 'corpus',
        dirPath: '/Users/linguist/SessionA',
        activeItemId: '02_\u1100\u1161'
      }
    ]
  });

  const loaded = loadPersistedSession();
  assert.ok(loaded);
  assert.equal(loaded.tabs.length, 2);
  assert.equal(loaded.activeIndex, 0);
  assert.equal(loaded.tabs[0].kind, 'single');
  if (loaded.tabs[0].kind === 'single') {
    assert.equal(loaded.tabs[0].collectionActiveIdx, 4);
    assert.equal(loaded.tabs[0].audioFilePath, '/Users/linguist/Corpus/01_m\u01CE.wav');
    assert.deepEqual(loaded.tabs[0].viewDomain, { min: 0.5, max: 2.5 });
  }
  if (loaded.tabs[1].kind === 'corpus') {
    assert.equal(loaded.tabs[1].activeItemId, '02_\uAC00');
  }
});

test('parseLocalPluginSingleJs statically parses manifest without executing top-level JS', async () => {
  globalThis.__TGRID_UNTRUSTED_EXECUTED__ = false;

  const maliciousJs = `
    globalThis.__TGRID_UNTRUSTED_EXECUTED__ = true;
    throw new Error('Untrusted JS must never execute during import');
    export const manifest = {
      id: 'local.static-demo',
      version: '1.2.0',
      name: 'Static Demo',
      permissions: ['document:read'],
    };
  `;
  const parsed = await parseLocalPluginSingleJs(maliciousJs, 'static-demo.mjs');
  assert.equal(globalThis.__TGRID_UNTRUSTED_EXECUTED__, false);
  assert.equal(parsed.manifest.id, 'local.static-demo');
  assert.equal(parsed.manifest.version, '1.2.0');
  assert.deepEqual(parsed.manifest.permissions, ['document:read']);

  const commentJs = `
    /* @tgrid-manifest { "id": "local.comment-demo", "version": "0.3.0", "name": "Comment Demo" } */
    globalThis.__TGRID_UNTRUSTED_EXECUTED__ = true;
  `;
  const parsedComment = await parseLocalPluginSingleJs(commentJs, 'comment.js');
  assert.equal(globalThis.__TGRID_UNTRUSTED_EXECUTED__, false);
  assert.equal(parsedComment.manifest.id, 'local.comment-demo');

  const dynamicJs = `
    globalThis.__TGRID_UNTRUSTED_EXECUTED__ = true;
    export const manifest = computeManifestAtRuntime();
  `;
  const parsedFallback = await parseLocalPluginSingleJs(dynamicJs, 'my_tool.mjs');
  assert.equal(globalThis.__TGRID_UNTRUSTED_EXECUTED__, false);
  assert.equal(parsedFallback.manifest.id, 'local.my_tool');
  assert.equal(parsedFallback.manifest.version, '0.1.0');
  assert.deepEqual(parsedFallback.manifest.permissions, []);
});

test('stripSingleRootDirectory ignores .DS_Store and Thumbs.db when unwrapping single folder', () => {
  const entries = new Map([
    ['.DS_Store', new Uint8Array([1])],
    ['Thumbs.db', new Uint8Array([2])],
    ['my-plugin/manifest.json', new Uint8Array([3])],
    ['my-plugin/main.js', new Uint8Array([4])],
    ['my-plugin/.DS_Store', new Uint8Array([5])]
  ]);
  const unwrapped = stripSingleRootDirectory(entries);
  assert.deepEqual(Array.from(unwrapped.keys()).sort(), ['main.js', 'manifest.json']);
});
