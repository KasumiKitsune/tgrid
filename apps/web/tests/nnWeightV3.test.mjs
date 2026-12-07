import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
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
              async saveAndRegisterNnWeights(_kind, bytes) { return { ok: true, byteLen: bytes.byteLength }; },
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

test('BUILTIN_NN_WEIGHT_SPECS defaults seg to tgrid-seg-3.0.tgnn with v2 fallback and drop-in support', () => {
  const segSpec = BUILTIN_NN_WEIGHT_SPECS.seg;
  assert.equal(segSpec.filename, 'tgrid-seg-3.0.tgnn');
  assert.equal(segSpec.expectedVersion, 3);
  assert.equal(segSpec.expectedArchId, 4);
  assert.equal(segSpec.maxBytes, 4_900_000);
  // Unpinned sha256 allows 1-file drop-in replacement of tgrid-seg-3.0.tgnn without code edits
  assert.equal(segSpec.sha256, '');
  assert.ok(segSpec.fallback);
  assert.equal(segSpec.fallback.filename, 'tgrid-seg-2.0.tgnn');
  assert.equal(segSpec.fallback.expectedVersion, 2);
  assert.equal(segSpec.fallback.expectedArchId, 3);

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
