import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { deflateSync, zipSync } from 'fflate';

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
  'virtual:zip-test-platform-bridge': `
    export function isTauriRuntime() { return false; }
    export function getPlatformBridge() {
      return {
        async buildZipStore() { return new Uint8Array(); },
        async openExternalUrl() {}
      };
    }
  `,
  'virtual:zip-test-editor-store': `
    export const useEditorStore = {
      getState: () => ({
        tabs: [],
        activeTabId: 'tab-1',
        tg: { xmin: 0, xmax: 1, tiers: [] },
        rehydrateFromStorage() {}
      }),
      subscribe: () => () => {}
    };
  `,
  'virtual:zip-test-tab-audio': `export function getTabAudioBuffer() { return null; }`,
  'virtual:zip-test-vad-cache': `
    export function invalidateAllVadCaches() {}
    export function mixAudioBufferToMono() { return new Float32Array(0); }
  `,
  'virtual:zip-test-acoustic-snap': `export function invalidateAcousticSnapCache() {}`,
  'virtual:zip-test-corpus-adapter': `export function getCorpusAdapter() { return null; }`
};

if (typeof nodeModule.registerHooks === 'function') {
  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      const clean = specifier.replace(/\.tsx?$/, '');
      if (clean.endsWith('/PlatformBridge')) {
        return { url: 'virtual:zip-test-platform-bridge', shortCircuit: true };
      }
      if (clean.endsWith('/useEditorStore')) {
        return { url: 'virtual:zip-test-editor-store', shortCircuit: true };
      }
      if (clean.endsWith('/tabAudioStore')) {
        return { url: 'virtual:zip-test-tab-audio', shortCircuit: true };
      }
      if (clean.endsWith('/vadCache')) {
        return { url: 'virtual:zip-test-vad-cache', shortCircuit: true };
      }
      if (clean.endsWith('/acousticSnapClient')) {
        return { url: 'virtual:zip-test-acoustic-snap', shortCircuit: true };
      }
      if (clean.endsWith('/workspaceAdapter')) {
        return { url: 'virtual:zip-test-corpus-adapter', shortCircuit: true };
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

const { extractZipEntries, parseLocalPluginZip } = await import('../src/plugins/localLoader.ts');
const { inspectBackupBytes } = await import('../src/utils/backupManager.ts');

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

/**
 * Helper to build a custom ZIP32 archive with explicit local headers, central directory
 * entries, and EOCD so we can craft spoofed sizes, overlapping offsets, and malformed structures.
 */
function buildCraftedZip({ localBlocks, cdEntries }) {
  const localTotal = localBlocks.reduce((acc, b) => acc + b.byteLength, 0);
  const cdTotal = cdEntries.reduce((acc, c) => acc + c.byteLength, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, cdEntries.length, true);
  edv.setUint16(10, cdEntries.length, true);
  edv.setUint32(12, cdTotal, true);
  edv.setUint32(16, localTotal, true);

  const out = new Uint8Array(localTotal + cdTotal + eocd.length);
  let offset = 0;
  for (const b of localBlocks) {
    out.set(b, offset);
    offset += b.byteLength;
  }
  for (const c of cdEntries) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  out.set(eocd, offset);
  return out;
}

function makeLocalBlock(nameStr, payload, method, declaredUncompSize) {
  const name = textEncoder.encode(nameStr);
  const block = new Uint8Array(30 + name.length + payload.byteLength);
  const dv = new DataView(block.buffer);
  dv.setUint32(0, 0x04034b50, true);
  dv.setUint16(4, 20, true);
  dv.setUint16(8, method, true);
  dv.setUint32(18, payload.byteLength, true);
  dv.setUint32(22, declaredUncompSize, true);
  dv.setUint16(26, name.length, true);
  block.set(name, 30);
  block.set(payload, 30 + name.length);
  return block;
}

function makeCdEntry(nameStr, method, compSize, uncompSize, localHeaderOffset) {
  const name = textEncoder.encode(nameStr);
  const cd = new Uint8Array(46 + name.length);
  const dv = new DataView(cd.buffer);
  dv.setUint32(0, 0x02014b50, true);
  dv.setUint16(4, 20, true);
  dv.setUint16(6, 20, true);
  dv.setUint16(10, method, true);
  dv.setUint32(20, compSize, true);
  dv.setUint32(24, uncompSize, true);
  dv.setUint16(28, name.length, true);
  dv.setUint32(42, localHeaderOffset, true);
  cd.set(name, 46);
  return cd;
}

// Precompute a 50 MiB zero payload compressed with DEFLATE (~51 KiB) once for bomb tests
const FIFTY_MIB_ZERO_DEFLATED = deflateSync(new Uint8Array(50 * 1024 * 1024), { level: 9 });

test('extractZipEntries promptly rejects spoofed zero-size overlapping DEFLATE bomb', async () => {
  // Build a ~51 KiB DEFLATE ZIP with 10 entries all pointing to offset 0 (50 MiB inflated zeros, declared uncompSize = 0)
  const localBlock = makeLocalBlock('bomb_0.bin', FIFTY_MIB_ZERO_DEFLATED, 8, 0);
  const cdEntries = [];
  for (let i = 0; i < 10; i += 1) {
    cdEntries.push(makeCdEntry(`bomb_${i}.bin`, 8, FIFTY_MIB_ZERO_DEFLATED.byteLength, 0, 0));
  }
  const zipBytes = buildCraftedZip({ localBlocks: [localBlock], cdEntries });

  const t0 = performance.now();
  await assert.rejects(
    () =>
      extractZipEntries(zipBytes, {
        maxEntryBytes: 1024 * 1024,
        maxTotalBytes: 1024 * 1024,
        maxEntries: 16
      }),
    /上限|重叠|损坏|mismatch|limit|overlap/i
  );
  assert.ok(performance.now() - t0 < 500, 'must abort promptly without decompressing 500 MiB');
});

test('extractZipEntries aborts non-overlapping spoofed zero-size DEFLATE stream within one chunk', async () => {
  const localBlock = makeLocalBlock('single_bomb.bin', FIFTY_MIB_ZERO_DEFLATED, 8, 0);
  const cdEntry = makeCdEntry('single_bomb.bin', 8, FIFTY_MIB_ZERO_DEFLATED.byteLength, 0, 0);
  const zipBytes = buildCraftedZip({ localBlocks: [localBlock], cdEntries: [cdEntry] });

  const t0 = performance.now();
  await assert.rejects(
    () =>
      extractZipEntries(zipBytes, {
        maxEntryBytes: 1024 * 1024,
        maxTotalBytes: 1024 * 1024,
        maxEntries: 16
      }),
    /上限|mismatch/i
  );
  assert.ok(performance.now() - t0 < 500, 'must abort promptly on streaming byte cap');
});

test('extractZipEntries aborts DEFLATE stream whose actual output exceeds maxEntryBytes or maxTotalBytes', async () => {
  // Declared uncompSize is 512 KiB (under 1 MiB maxEntryBytes), but actual stream inflates to 50 MiB
  const localBlock = makeLocalBlock('sneaky.bin', FIFTY_MIB_ZERO_DEFLATED, 8, 512 * 1024);
  const cdEntry = makeCdEntry(
    'sneaky.bin',
    8,
    FIFTY_MIB_ZERO_DEFLATED.byteLength,
    512 * 1024,
    0
  );
  const zipBytes = buildCraftedZip({ localBlocks: [localBlock], cdEntries: [cdEntry] });

  const t0 = performance.now();
  await assert.rejects(
    () =>
      extractZipEntries(zipBytes, {
        maxEntryBytes: 1024 * 1024,
        maxTotalBytes: 1024 * 1024,
        maxEntries: 16
      }),
    /上限|mismatch/i
  );
  assert.ok(performance.now() - t0 < 500, 'must abort promptly when actual stream exceeds limit');
});

test('extractZipEntries rejects declared-versus-actual size mismatch for DEFLATE and STORE', async () => {
  // DEFLATE: declares 1024 bytes, actually inflates to 16 bytes
  const smallPayload = deflateSync(new Uint8Array(16).fill(0x41));
  const localDeflate = makeLocalBlock('short.txt', smallPayload, 8, 1024);
  const cdDeflate = makeCdEntry('short.txt', 8, smallPayload.byteLength, 1024, 0);
  const deflateZip = buildCraftedZip({ localBlocks: [localDeflate], cdEntries: [cdDeflate] });

  await assert.rejects(() => extractZipEntries(deflateZip), /不匹配|mismatch/i);

  // STORE: declares uncompSize=100, compSize=10
  const raw10 = new Uint8Array(10).fill(0x42);
  const localStore = makeLocalBlock('store.txt', raw10, 0, 100);
  const cdStore = makeCdEntry('store.txt', 0, raw10.byteLength, 100, 0);
  const storeZip = buildCraftedZip({ localBlocks: [localStore], cdEntries: [cdStore] });

  await assert.rejects(() => extractZipEntries(storeZip), /不匹配|mismatch/i);
});

test('extractZipEntries rejects overlapping local header ranges at distinct offsets', async () => {
  // Craft two local blocks where entry 1 claims a compressed size that overlaps entry 2's local header
  const payloadA = new Uint8Array(64).fill(0x61);
  const payloadB = new Uint8Array(32).fill(0x62);
  const blockA = makeLocalBlock('a.txt', payloadA, 0, payloadA.byteLength);
  const blockB = makeLocalBlock('b.txt', payloadB, 0, payloadB.byteLength);

  // Entry A's compSize is inflated by 10 bytes so its dataEnd overlaps blockB's start
  const cdA = makeCdEntry('a.txt', 0, payloadA.byteLength + 10, payloadA.byteLength + 10, 0);
  const cdB = makeCdEntry('b.txt', 0, payloadB.byteLength, payloadB.byteLength, blockA.byteLength);

  const zipBytes = buildCraftedZip({
    localBlocks: [blockA, blockB],
    cdEntries: [cdA, cdB]
  });

  await assert.rejects(() => extractZipEntries(zipBytes), /重叠|overlap/i);
});

test('extractZipEntries rejects missing EOCD record and truncated Central Directory', async () => {
  // Missing EOCD: valid LFH bytes with no 0x06054b50 footer
  const noEocd = makeLocalBlock('orphan.txt', textEncoder.encode('hello'), 0, 5);
  await assert.rejects(() => extractZipEntries(noEocd), /EOCD|损坏/i);

  // Truncated Central Directory: EOCD claims 2 entries, but only 1 CD record exists
  const block = makeLocalBlock('one.txt', textEncoder.encode('hello'), 0, 5);
  const cd = makeCdEntry('one.txt', 0, 5, 5, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, 2, true);
  edv.setUint16(10, 2, true);
  edv.setUint32(12, cd.byteLength, true);
  edv.setUint32(16, block.byteLength, true);

  const truncatedCdZip = new Uint8Array(block.byteLength + cd.byteLength + eocd.byteLength);
  truncatedCdZip.set(block, 0);
  truncatedCdZip.set(cd, block.byteLength);
  truncatedCdZip.set(eocd, block.byteLength + cd.byteLength);

  await assert.rejects(() => extractZipEntries(truncatedCdZip), /截断|损坏/i);
});

test('extractZipEntries and parseLocalPluginZip handle valid STORE and DEFLATE plugin archives with root unwrapping', async () => {
  const manifestJson = JSON.stringify({
    id: 'local.zip-test-plugin',
    version: '1.0.0',
    name: 'Zip Test Plugin',
    shortTitle: 'ZipTest',
    description: 'Valid plugin archive test',
    main: 'main.js',
    style: 'style.css',
    platforms: ['web', 'singlefile', 'desktop'],
    permissions: ['document:read']
  });
  const mainJs = 'export const plugin = { activate() {} };\n'.repeat(20);
  const cssText = '.zip-test { color: var(--fg-primary); }\n';

  const zipBytes = zipSync({
    'my-plugin/manifest.json': [textEncoder.encode(manifestJson), { level: 0 }], // STORE
    'my-plugin/main.js': [textEncoder.encode(mainJs), { level: 6 }], // DEFLATE
    'my-plugin/style.css': [textEncoder.encode(cssText), { level: 6 }], // DEFLATE
    'my-plugin/empty.txt': [new Uint8Array(0), { level: 0 }], // empty STORE
    'my-plugin/.DS_Store': [new Uint8Array([1, 2, 3]), { level: 0 }],
    '__MACOSX/my-plugin/._manifest.json': [new Uint8Array([4, 5, 6]), { level: 0 }]
  });

  const entries = await extractZipEntries(zipBytes);
  assert.deepEqual(Array.from(entries.keys()).sort(), [
    'empty.txt',
    'main.js',
    'manifest.json',
    'style.css'
  ]);
  assert.equal(textDecoder.decode(entries.get('main.js')), mainJs);
  assert.equal(entries.get('empty.txt').byteLength, 0);

  const parsed = await parseLocalPluginZip(zipBytes, 'my-plugin.tgplugin');
  assert.equal(parsed.manifest.id, 'local.zip-test-plugin');
  assert.equal(parsed.sourceCode, mainJs);
  assert.equal(parsed.cssText, cssText);
});

test('inspectBackupBytes extracts valid STORE and DEFLATE backup archives and rejects crafted bombs', async () => {
  const manifestObj = {
    app: 'tgrid',
    schemaVersion: 1,
    appVersion: '0.3.1',
    createdAt: 1732920000000,
    includesSettings: true,
    includesAssets: false,
    appSettings: { tg_ui_scale_v1: '1.0' }
  };
  const backupJsonBytes = textEncoder.encode(JSON.stringify(manifestObj));

  for (const level of [0, 6]) {
    const archiveBytes = zipSync({
      'backup.json': [backupJsonBytes, { level }]
    });
    const inspected = await inspectBackupBytes(archiveBytes, `valid-level-${level}.tgrid-backup`);
    assert.equal(inspected.format, 'archive');
    assert.equal(inspected.appSettingsCount, 1);
    assert.equal(inspected.manifest.appVersion, '0.3.1');
  }

  // Crafted overlapping bomb passed to inspectBackupBytes must reject promptly
  const localBlock = makeLocalBlock('backup.json', FIFTY_MIB_ZERO_DEFLATED, 8, 0);
  const cdEntries = [
    makeCdEntry('backup.json', 8, FIFTY_MIB_ZERO_DEFLATED.byteLength, 0, 0),
    makeCdEntry('extra.bin', 8, FIFTY_MIB_ZERO_DEFLATED.byteLength, 0, 0)
  ];
  const bombBackup = buildCraftedZip({ localBlocks: [localBlock], cdEntries });

  const t0 = performance.now();
  await assert.rejects(() => inspectBackupBytes(bombBackup, 'bomb.tgrid-backup'), /损坏|不受支持/);
  assert.ok(performance.now() - t0 < 500, 'inspectBackupBytes must abort bomb promptly');
});
