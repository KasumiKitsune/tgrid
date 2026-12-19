import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const weightsDir = path.join(repoRoot, 'crates', 'tg-core', 'src', 'nn', 'weights');

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.endsWith('/PlatformBridge') ||
      specifier.endsWith('/PlatformBridge.ts') ||
      specifier === '../bridge/PlatformBridge'
    ) {
      return { url: 'virtual:stub-platform-bridge-v3', shortCircuit: true };
    }
    if (specifier === '../audio/vadCache') {
      return { url: 'virtual:stub-vad-cache-v3', shortCircuit: true };
    }
    if (specifier === '../utils/acousticSnapClient') {
      return { url: 'virtual:stub-snap-client-v3', shortCircuit: true };
    }
    if (specifier === '../utils/idbClient.ts' || specifier === '../utils/idbClient') {
      return { url: 'virtual:stub-idb-client-v3', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'virtual:stub-platform-bridge-v3') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function getPlatformBridge() {
            return {
              async init() {},
              async getBuiltinNnWeightsStatus() { return { segLoaded: false, vadLoaded: false }; },
              async saveAndRegisterNnWeights(kind, bytes) {
                if (typeof globalThis.__tgridTestOnRegister === 'function') {
                  globalThis.__tgridTestOnRegister(kind, bytes);
                }
                return { ok: true, byteLen: bytes.byteLength };
              },
              async setActiveSegModelBytes(_id, bytes) { return { byteLen: bytes.byteLength }; },
              async setActiveVadModelBytes(_id, bytes) { return { byteLen: bytes.byteLength }; }
            };
          }
        `
      };
    }
    if (url === 'virtual:stub-vad-cache-v3') {
      return { format: 'module', shortCircuit: true, source: 'export function invalidateAllVadCaches() {}' };
    }
    if (url === 'virtual:stub-snap-client-v3') {
      return { format: 'module', shortCircuit: true, source: 'export function invalidateAcousticSnapCache() {}' };
    }
    if (url === 'virtual:stub-idb-client-v3') {
      return { format: 'module', shortCircuit: true, source: 'export async function getSharedDB() { return null; }' };
    }
    return nextLoad(url, context);
  }
});

const downloaderUrl = pathToFileURL(
  path.join(repoRoot, 'apps', 'web', 'src', 'utils', 'nnWeightDownloader.ts')
).href;
const modelStoreUrl = pathToFileURL(
  path.join(repoRoot, 'apps', 'web', 'src', 'plugins', 'modelStore.ts')
).href;

const {
  BUILTIN_NN_WEIGHT_SPECS,
  ensureBuiltinNnWeights,
  getNnWeightMirrorUrls,
  isNnWeightsNotLoadedError,
  validateBuiltinTgnnBytes
} = await import(downloaderUrl);
const { parseTgnnV2Header } = await import(modelStoreUrl);

function computeCrc32Ieee(bytes) {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

test('BUILTIN_NN_WEIGHT_SPECS defaults seg to tgrid-seg-3.0.tgnn with pinned SHA-256 and v2 fallback', () => {
  const segSpec = BUILTIN_NN_WEIGHT_SPECS.seg;
  const seg3Bytes = readFileSync(path.join(weightsDir, 'tgrid-seg-3.0.tgnn'));
  const expectedSeg3Sha256 = createHash('sha256').update(seg3Bytes).digest('hex');

  assert.equal(segSpec.filename, 'tgrid-seg-3.0.tgnn');
  assert.equal(segSpec.expectedVersion, 3);
  assert.equal(segSpec.expectedArchId, 4);
  assert.equal(segSpec.maxBytes, 4_900_000);
  assert.equal(segSpec.sha256, expectedSeg3Sha256);
  assert.ok(segSpec.fallback);
  assert.equal(segSpec.fallback.filename, 'tgrid-seg-2.0.tgnn');
  assert.equal(segSpec.fallback.expectedVersion, 2);
  assert.equal(segSpec.fallback.expectedArchId, 3);
  assert.equal(
    segSpec.fallback.sha256,
    createHash('sha256').update(readFileSync(path.join(weightsDir, 'tgrid-seg-2.0.tgnn'))).digest('hex')
  );
  assert.equal(
    BUILTIN_NN_WEIGHT_SPECS.vad.sha256,
    createHash('sha256').update(readFileSync(path.join(weightsDir, 'tgrid-vad-1.0.tgnn'))).digest('hex')
  );

  const mirrors = getNnWeightMirrorUrls('seg');
  assert.ok(mirrors.length >= 5);
  assert.ok(mirrors.every((m) => m.url.endsWith('tgrid-seg-3.0.tgnn')));

  assert.equal(isNnWeightsNotLoadedError('NN_WEIGHTS_NOT_LOADED:seg2'), 'seg');
  assert.equal(isNnWeightsNotLoadedError('NN_WEIGHTS_NOT_LOADED:seg3'), 'seg');
  assert.equal(isNnWeightsNotLoadedError('NN_WEIGHTS_NOT_LOADED:vad1'), 'vad');
});

test('validateBuiltinTgnnBytes & parseTgnnV2Header validate real tgrid-seg-3.0.tgnn, v2 fallback, and drop-in edits', () => {
  const seg3Bytes = new Uint8Array(readFileSync(path.join(weightsDir, 'tgrid-seg-3.0.tgnn')));
  const seg2Bytes = new Uint8Array(readFileSync(path.join(weightsDir, 'tgrid-seg-2.0.tgnn')));
  const vad1Bytes = new Uint8Array(readFileSync(path.join(weightsDir, 'tgrid-vad-1.0.tgnn')));

  // Real shipped Seg 3.0 (.tgnn v3, arch_id=4)
  const v3Summary = validateBuiltinTgnnBytes(seg3Bytes, 'seg', {
    expectedVersion: 3,
    expectedArchId: 4,
    maxBytes: 4_900_000
  });
  assert.equal(v3Summary.kind, 'seg');
  assert.equal(v3Summary.version, 3);
  assert.equal(v3Summary.archId, 4);

  const v3Hdr = parseTgnnV2Header(seg3Bytes);
  assert.equal(v3Hdr.kind, 'seg');
  assert.equal(v3Hdr.version, 3);
  assert.equal(v3Hdr.archId, 4);
  assert.equal(v3Hdr.inDim, 64);
  assert.equal(v3Hdr.outDim, 29);
  assert.ok(v3Hdr.modelTag.length > 0);

  // Real shipped Seg 2.0 fallback (.tgnn v2, arch_id=3) & VAD 1.0 (.tgnn v2, arch_id=2)
  const v2Hdr = parseTgnnV2Header(seg2Bytes);
  assert.equal(v2Hdr.kind, 'seg');
  assert.equal(v2Hdr.version, 2);
  assert.equal(v2Hdr.archId, 3);

  const vadHdr = parseTgnnV2Header(vad1Bytes);
  assert.equal(vadHdr.kind, 'vad');
  assert.equal(vadHdr.version, 2);
  assert.equal(vadHdr.archId, 2);

  // Simulated 1-file drop-in edited Seg 3.0 weight (modified payload + recomputed IEEE CRC32) must pass
  const edited = seg3Bytes.slice();
  edited[edited.length - 1] ^= 0x01;
  // Before CRC recompute -> must reject
  assert.throws(() => validateBuiltinTgnnBytes(edited, 'seg'), /CRC32/);
  assert.throws(() => parseTgnnV2Header(edited), /损坏/);

  // After CRC recompute -> must pass as valid drop-in v3
  const newCrc = computeCrc32Ieee(edited.subarray(64));
  new DataView(edited.buffer, edited.byteOffset, edited.byteLength).setUint32(32, newCrc, true);
  const editedSummary = validateBuiltinTgnnBytes(edited, 'seg', {
    expectedVersion: 3,
    expectedArchId: 4,
    maxBytes: 4_900_000
  });
  assert.equal(editedSummary.crc32, newCrc);
  assert.equal(parseTgnnV2Header(edited).crc32, newCrc);
});

async function withMockedGhfastServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const origFetch = globalThis.fetch;

  globalThis.fetch = (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (
      urlStr.startsWith('https://ghfast.top/') ||
      urlStr.startsWith('https://raw.githubusercontent.com/')
    ) {
      const targetPath = new URL(urlStr).pathname;
      return origFetch(`${baseUrl}${targetPath}`, init);
    }
    // Fail other mirrors immediately without touching external network
    return Promise.reject(new Error(`Blocked mirror in test: ${urlStr}`));
  };

  try {
    await fn({ baseUrl });
  } finally {
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('ensureBuiltinNnWeights rejects tampered CRC-valid seg v3 and fails closed when sha256 is missing', async () => {
  const seg3Bytes = new Uint8Array(readFileSync(path.join(weightsDir, 'tgrid-seg-3.0.tgnn')));
  const tamperedSegBytes = seg3Bytes.slice();
  tamperedSegBytes.set(Buffer.from('TAMPERED-SEG3-MARKER', 'ascii'), 36);
  tamperedSegBytes[tamperedSegBytes.length - 1] ^= 0x01;
  new DataView(tamperedSegBytes.buffer).setUint32(
    32,
    computeCrc32Ieee(tamperedSegBytes.subarray(64)),
    true
  );

  // Sanity: tampered file still passes header/length/CRC32 validation
  validateBuiltinTgnnBytes(tamperedSegBytes, 'seg', {
    expectedVersion: 3,
    expectedArchId: 4,
    maxBytes: BUILTIN_NN_WEIGHT_SPECS.seg.maxBytes
  });

  let registeredCount = 0;
  globalThis.__tgridTestOnRegister = () => {
    registeredCount += 1;
  };

  try {
    await withMockedGhfastServer((req, res) => {
      if (req.url && req.url.endsWith('tgrid-seg-3.0.tgnn')) {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(tamperedSegBytes.byteLength)
        });
        res.end(Buffer.from(tamperedSegBytes));
      } else {
        res.writeHead(404);
        res.end();
      }
    }, async () => {
      const errors = [];
      const segOk = await ensureBuiltinNnWeights('seg', {
        forceDownload: true,
        onProgress: (p) => {
          if (p.phase === 'error') errors.push(p.message);
        }
      });
      assert.equal(segOk, false);
      assert.equal(registeredCount, 0);
      assert.ok(
        errors.some((m) => m.includes('SHA-256 mismatch')),
        `Expected error message to contain "SHA-256 mismatch", got: ${JSON.stringify(errors)}`
      );
    });

    // Fail closed if sha256 is ever cleared/missing
    const origSha = BUILTIN_NN_WEIGHT_SPECS.seg.sha256;
    BUILTIN_NN_WEIGHT_SPECS.seg.sha256 = '';
    try {
      await withMockedGhfastServer((req, res) => {
        if (req.url && req.url.endsWith('tgrid-seg-3.0.tgnn')) {
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(seg3Bytes.byteLength)
          });
          res.end(Buffer.from(seg3Bytes));
        } else {
          res.writeHead(404);
          res.end();
        }
      }, async () => {
        const errors = [];
        const ok = await ensureBuiltinNnWeights('seg', {
          forceDownload: true,
          onProgress: (p) => {
            if (p.phase === 'error') errors.push(p.message);
          }
        });
        assert.equal(ok, false);
        assert.equal(registeredCount, 0);
        assert.ok(
          errors.some((m) => m.includes('Missing pinned SHA-256')),
          `Expected error message to contain "Missing pinned SHA-256", got: ${JSON.stringify(errors)}`
        );
      });
    } finally {
      BUILTIN_NN_WEIGHT_SPECS.seg.sha256 = origSha;
    }
  } finally {
    delete globalThis.__tgridTestOnRegister;
  }
});

test('ensureBuiltinNnWeights aborts oversized streams and Content-Length exceeding maxBytes', async () => {
  const maxBytes = BUILTIN_NN_WEIGHT_SPECS.seg.maxBytes;

  // 1. Stream 6,000,000 bytes (exceeding maxBytes = 4,900,000) without Content-Length
  await withMockedGhfastServer((req, res) => {
    if (req.url && req.url.endsWith('tgrid-seg-3.0.tgnn')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      const chunk = Buffer.alloc(64 * 1024, 0x41);
      let sent = 0;
      const targetBytes = 6_000_000;
      const pushMore = () => {
        while (sent < targetBytes && !res.destroyed) {
          const remaining = targetBytes - sent;
          const slice = remaining >= chunk.length ? chunk : chunk.subarray(0, remaining);
          sent += slice.length;
          if (!res.write(slice)) {
            res.once('drain', pushMore);
            return;
          }
        }
        if (!res.destroyed) res.end();
      };
      pushMore();
    } else {
      res.writeHead(404);
      res.end();
    }
  }, async () => {
    let maxLoadedBytes = 0;
    const errors = [];
    const ok = await ensureBuiltinNnWeights('seg', {
      forceDownload: true,
      onProgress: (p) => {
        if (p.phase === 'downloading') {
          maxLoadedBytes = Math.max(maxLoadedBytes, p.loadedBytes || 0);
        }
        if (p.phase === 'error') errors.push(p.message);
      }
    });
    assert.equal(ok, false);
    assert.ok(
      maxLoadedBytes <= maxBytes,
      `Expected maxLoadedBytes (${maxLoadedBytes}) <= maxBytes (${maxBytes})`
    );
    assert.ok(
      errors.some((m) => m.includes('maxBytes')),
      `Expected error message to mention maxBytes, got: ${JSON.stringify(errors)}`
    );
  });

  // 2. Reject immediately when Content-Length exceeds maxBytes
  await withMockedGhfastServer((req, res) => {
    if (req.url && req.url.endsWith('tgrid-seg-3.0.tgnn')) {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(maxBytes + 1024)
      });
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  }, async () => {
    let maxLoadedBytes = 0;
    const errors = [];
    const ok = await ensureBuiltinNnWeights('seg', {
      forceDownload: true,
      onProgress: (p) => {
        if (p.phase === 'downloading') {
          maxLoadedBytes = Math.max(maxLoadedBytes, p.loadedBytes || 0);
        }
        if (p.phase === 'error') errors.push(p.message);
      }
    });
    assert.equal(ok, false);
    assert.equal(maxLoadedBytes, 0);
    assert.ok(
      errors.some((m) => m.includes('maxBytes')),
      `Expected error message to mention maxBytes, got: ${JSON.stringify(errors)}`
    );
  });
});

test('ensureBuiltinNnWeights downloads and registers genuine pinned seg v3 weights', async () => {
  const seg3Bytes = new Uint8Array(readFileSync(path.join(weightsDir, 'tgrid-seg-3.0.tgnn')));
  let registeredBytes = null;
  globalThis.__tgridTestOnRegister = (_kind, bytes) => {
    registeredBytes = bytes;
  };

  try {
    await withMockedGhfastServer((req, res) => {
      if (req.url && req.url.endsWith('tgrid-seg-3.0.tgnn')) {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(seg3Bytes.byteLength)
        });
        res.end(Buffer.from(seg3Bytes));
      } else {
        res.writeHead(404);
        res.end();
      }
    }, async () => {
      const ok = await ensureBuiltinNnWeights('seg', { forceDownload: true });
      assert.equal(ok, true);
      assert.ok(registeredBytes);
      assert.equal(registeredBytes.byteLength, seg3Bytes.byteLength);
    });
  } finally {
    delete globalThis.__tgridTestOnRegister;
  }
});
