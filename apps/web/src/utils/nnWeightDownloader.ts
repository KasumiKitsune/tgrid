/**
 * Mode A Externalized Built-in NN Weight Downloader & Local Cache
 *
 * Downloads `tgrid-seg-3.0.tgnn` (~3.66 MB, with graceful fallback to `tgrid-seg-2.0.tgnn`)
 * and `tgrid-vad-1.0.tgnn` (195 KB) on demand via a China-accessible multi-mirror fallback chain,
 * verifies `.tgnn` v2/v3 binary header + exact length + IEEE CRC32 + pinned SHA-256,
 * persists locally (IndexedDB on Web; Tauri `app_data_dir/models/` on Desktop),
 * and registers into `tg_core::nn` via `PlatformBridge`.
 * Also supports an offline manual `.tgnn` file picker fallback for custom drop-in weights.
 */

import { getPlatformBridge } from '../bridge/PlatformBridge';

function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

export type BuiltinNnWeightKind = 'seg' | 'vad';

export interface BuiltinNnWeightFallbackSpec {
  filename: string;
  label: string;
  expectedBytes: number;
  maxBytes: number;
  expectedVersion: number;
  expectedArchId: number;
  sha256: string;
}

export interface BuiltinNnWeightSpec {
  kind: BuiltinNnWeightKind;
  filename: string;
  label: string;
  expectedBytes: number;
  maxBytes: number;
  expectedVersion: number;
  expectedArchId: number;
  /** Required pinned SHA-256 hex digest for built-in remote/cached downloads. */
  sha256: string;
  errorToken: 'NN_WEIGHTS_NOT_LOADED:seg2' | 'NN_WEIGHTS_NOT_LOADED:vad1';
  fallback?: BuiltinNnWeightFallbackSpec;
}

export const TGRID_GITHUB_OWNER = 'KasumiKitsune';
export const TGRID_GITHUB_REPO = 'tgrid';
export const TGRID_GITHUB_BRANCH = 'main';
const WEIGHTS_REPO_REL_DIR = 'crates/tg-core/src/nn/weights';

export const BUILTIN_NN_WEIGHT_SPECS: Record<BuiltinNnWeightKind, BuiltinNnWeightSpec> = {
  seg: {
    kind: 'seg',
    filename: 'tgrid-seg-3.0.tgnn',
    label: 'TGrid-Seg 3.0 声学切分模型',
    expectedBytes: 3661496,
    maxBytes: 4_900_000,
    expectedVersion: 3,
    expectedArchId: 4,
    sha256: '20260aae09b6512177b68e4b0449722a5b6f1e0b5c16eb65a64b04424f0d2881',
    errorToken: 'NN_WEIGHTS_NOT_LOADED:seg2',
    fallback: {
      filename: 'tgrid-seg-2.0.tgnn',
      label: 'TGrid-AcouSeg 2.0 声学切分模型（兼容回退）',
      expectedBytes: 731008,
      maxBytes: 1_000_000,
      expectedVersion: 2,
      expectedArchId: 3,
      sha256: 'd4c19ed34300a5a44cd5e24cb5a349764ddb0c56b94412fe51e23bab51ec0e3d'
    }
  },
  vad: {
    kind: 'vad',
    filename: 'tgrid-vad-1.0.tgnn',
    label: 'TGrid-VAD 1.0 神经人声检测模型',
    expectedBytes: 194676,
    maxBytes: 512_000,
    expectedVersion: 2,
    expectedArchId: 2,
    sha256: '85b2d0f587ba308645c166f57cf931502c79c766cecbb9aeee124baadd8f4ed0',
    errorToken: 'NN_WEIGHTS_NOT_LOADED:vad1'
  }
};

export interface NnWeightDownloadProgress {
  kind: BuiltinNnWeightKind;
  phase: 'checking-cache' | 'downloading' | 'verifying' | 'registering' | 'ready' | 'error';
  mirrorIndex?: number;
  mirrorCount?: number;
  mirrorLabel?: string;
  loadedBytes?: number;
  totalBytes?: number;
  message: string;
}

export type NnWeightProgressListener = (p: NnWeightDownloadProgress) => void;

const progressListeners = new Set<NnWeightProgressListener>();
const inflightDownloads = new Map<BuiltinNnWeightKind, Promise<boolean>>();
const loadedInSession = new Set<BuiltinNnWeightKind>();

const IDB_NAME = 'tgrid_nn_weights_cache_v1';
const IDB_STORE = 'weights';
const MIRROR_TIMEOUT_MS = 25_000;

const TGNN_HEADER_BYTES = 64;
const TGNN_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Ieee(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = TGNN_CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ValidatedTgnnSummary {
  kind: BuiltinNnWeightKind;
  version: number;
  archId: number;
  byteLength: number;
  crc32: number;
}

/**
 * Validates `.tgnn v2` (`arch_id=2|3`) and `.tgnn v3` (`arch_id=4`) container integrity:
 * magic, version/arch compatibility, budget cap, exact structural byte length, and IEEE 802.3 CRC32.
 */
export function validateBuiltinTgnnBytes(
  bytes: Uint8Array,
  expectedKind?: BuiltinNnWeightKind,
  opts?: { expectedVersion?: number; expectedArchId?: number; maxBytes?: number }
): ValidatedTgnnSummary {
  if (bytes.byteLength < TGNN_HEADER_BYTES) {
    throw new Error(`Invalid TGNN size (${bytes.byteLength} B)`);
  }
  if (
    bytes[0] !== 0x54 || // 'T'
    bytes[1] !== 0x47 || // 'G'
    bytes[2] !== 0x4e || // 'N'
    bytes[3] !== 0x4e // 'N'
  ) {
    throw new Error(`Invalid TGNN magic (${bytes.byteLength} B)`);
  }
  if (opts?.maxBytes && bytes.byteLength > opts.maxBytes) {
    throw new Error(`TGNN exceeds budget (${bytes.byteLength} B > ${opts.maxBytes} B)`);
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint16(4, true);
  const archId = dv.getUint16(6, true);
  const sampleRate = dv.getUint32(8, true);
  const hopSamples = dv.getUint16(12, true);
  const inDim = dv.getUint16(14, true);
  const outDim = dv.getUint16(16, true);
  const hiddenDim = dv.getUint16(18, true);
  const numLayers = dv.getUint16(20, true);
  const weightBytes = dv.getUint32(24, true);
  const channelCount = dv.getUint32(28, true);
  const crcExpected = dv.getUint32(32, true);

  let kind: BuiltinNnWeightKind;
  let layerDescBytes: number;
  if (version === 3 && archId === 4) {
    kind = 'seg';
    layerDescBytes = 24;
  } else if (version === 2 && archId === 3) {
    kind = 'seg';
    layerDescBytes = 20;
  } else if (version === 2 && archId === 2) {
    kind = 'vad';
    layerDescBytes = 20;
  } else {
    throw new Error(`Unsupported TGNN version=${version} arch_id=${archId}`);
  }

  if (expectedKind && kind !== expectedKind) {
    throw new Error(`TGNN kind mismatch (expected ${expectedKind}, got ${kind})`);
  }
  if (opts?.expectedVersion !== undefined && version !== opts.expectedVersion) {
    throw new Error(`TGNN version mismatch (expected v${opts.expectedVersion}, got v${version})`);
  }
  if (opts?.expectedArchId !== undefined && archId !== opts.expectedArchId) {
    throw new Error(`TGNN arch mismatch (expected ${opts.expectedArchId}, got ${archId})`);
  }
  if (
    sampleRate === 0 ||
    hopSamples === 0 ||
    inDim === 0 ||
    outDim === 0 ||
    hiddenDim === 0 ||
    numLayers === 0 ||
    weightBytes === 0 ||
    channelCount === 0
  ) {
    throw new Error('Corrupted TGNN header dimensions');
  }

  const expectedTotal =
    TGNN_HEADER_BYTES + numLayers * layerDescBytes + channelCount * 8 + weightBytes;
  if (bytes.byteLength !== expectedTotal) {
    throw new Error(`Truncated/corrupted TGNN length (expected ${expectedTotal}, got ${bytes.byteLength})`);
  }

  const crcActual = crc32Ieee(bytes.subarray(TGNN_HEADER_BYTES));
  if (crcActual !== crcExpected) {
    throw new Error(
      `TGNN CRC32 mismatch (expected 0x${crcExpected.toString(16)}, got 0x${crcActual.toString(16)})`
    );
  }

  return { kind, version, archId, byteLength: bytes.byteLength, crc32: crcExpected };
}

export function subscribeNnWeightDownloadProgress(listener: NnWeightProgressListener): () => void {
  progressListeners.add(listener);
  return () => {
    progressListeners.delete(listener);
  };
}

function emitProgress(p: NnWeightDownloadProgress): void {
  for (const fn of progressListeners) {
    try {
      fn(p);
    } catch {
      // ignore listener errors
    }
  }
}

export function isNnWeightsNotLoadedError(err: unknown): BuiltinNnWeightKind | null {
  const msg = String(err instanceof Error ? err.message : err ?? '');
  if (msg.includes('NN_WEIGHTS_NOT_LOADED:seg2') || msg.includes('NN_WEIGHTS_NOT_LOADED:seg3')) {
    return 'seg';
  }
  if (msg.includes('NN_WEIGHTS_NOT_LOADED:vad1')) return 'vad';
  return null;
}

/**
 * Build the China-accessible multi-mirror URL chain for a repository file.
 * Ordered: same-origin -> jsDelivr (cdn/fastly/gcore) -> ghfast.top -> raw.githubusercontent.com.
 */
export function buildChinaMirrorUrls(
  sameOriginRelPath: string,
  repoRelPath: string
): Array<{ label: string; url: string }> {
  const urls: Array<{ label: string; url: string }> = [];
  const isFileProtocol =
    typeof window !== 'undefined' && window.location?.protocol === 'file:';
  if (!isFileProtocol && sameOriginRelPath) {
    urls.push({ label: '同源节点', url: sameOriginRelPath });
  }
  const ghPath = `${TGRID_GITHUB_OWNER}/${TGRID_GITHUB_REPO}@${TGRID_GITHUB_BRANCH}/${repoRelPath}`;
  const rawUrl = `https://raw.githubusercontent.com/${TGRID_GITHUB_OWNER}/${TGRID_GITHUB_REPO}/${TGRID_GITHUB_BRANCH}/${repoRelPath}`;
  urls.push(
    { label: 'jsDelivr CDN', url: `https://cdn.jsdelivr.net/gh/${ghPath}` },
    { label: 'jsDelivr Fastly', url: `https://fastly.jsdelivr.net/gh/${ghPath}` },
    { label: 'jsDelivr GCore', url: `https://gcore.jsdelivr.net/gh/${ghPath}` },
    { label: 'GHFast 镜像', url: `https://ghfast.top/${rawUrl}` },
    { label: 'GitHub Raw', url: rawUrl }
  );
  return urls;
}

export function getNnWeightMirrorUrls(
  kind: BuiltinNnWeightKind,
  filenameOverride?: string
): Array<{ label: string; url: string }> {
  const filename = filenameOverride || BUILTIN_NN_WEIGHT_SPECS[kind].filename;
  return buildChinaMirrorUrls(
    `./models/${filename}`,
    `${WEIGHTS_REPO_REL_DIR}/${filename}`
  );
}

// Compact pure-JS SHA-256 fallback for insecure contexts (e.g. file:// singlefile HTML)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function sha256FallbackHex(bytes: Uint8Array): string {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('');
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // Fall through to pure-JS SHA-256
    }
  }
  return sha256FallbackHex(bytes);
}

function openWeightsIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readCachedWeightsIdb(kind: BuiltinNnWeightKind): Promise<Uint8Array | null> {
  const db = await openWeightsIdb();
  if (!db) return null;
  try {
    return await new Promise<Uint8Array | null>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(kind);
      req.onsuccess = () => {
        const val = req.result;
        if (val instanceof Uint8Array) resolve(val);
        else if (val instanceof ArrayBuffer) resolve(new Uint8Array(val));
        else resolve(null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}

async function writeCachedWeightsIdb(kind: BuiltinNnWeightKind, bytes: Uint8Array): Promise<void> {
  const db = await openWeightsIdb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(bytes, kind);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore cache write failure
  } finally {
    db.close();
  }
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  maxBytes: number,
  onChunk?: (loaded: number, total?: number) => void
): Promise<Uint8Array> {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new Error(`Invalid maxBytes limit (${maxBytes})`);
  }
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const resp = await fetch(url, {
      cache: 'force-cache',
      signal: ctrl?.signal
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const contentLen = Number(resp.headers.get('content-length') || '0');
    const total = Number.isFinite(contentLen) && contentLen > 0 ? contentLen : undefined;
    if (total !== undefined && total > maxBytes) {
      ctrl?.abort();
      try {
        await resp.body?.cancel();
      } catch {
        // ignore cancel errors
      }
      throw new Error(`Response exceeds maxBytes (${total} B > ${maxBytes} B)`);
    }
    if (resp.body && typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader();
      const chunks: Uint8Array[] = [];
      let loaded = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            const nextLoaded = loaded + value.byteLength;
            if (nextLoaded > maxBytes) {
              ctrl?.abort();
              try {
                await reader.cancel();
              } catch {
                // ignore cancel errors
              }
              throw new Error(`Response stream exceeds maxBytes (${nextLoaded} B > ${maxBytes} B)`);
            }
            chunks.push(value);
            loaded = nextLoaded;
            onChunk?.(loaded, total);
          }
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // ignore releaseLock errors
        }
      }
      const out = new Uint8Array(loaded);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
      }
      return out;
    }
    const buf = new Uint8Array(await resp.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(`Response exceeds maxBytes (${buf.byteLength} B > ${maxBytes} B)`);
    }
    onChunk?.(buf.byteLength, total ?? buf.byteLength);
    return buf;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function registerBytesWithBridge(kind: BuiltinNnWeightKind, bytes: Uint8Array): Promise<boolean> {
  const bridge = getPlatformBridge();
  if (typeof bridge.saveAndRegisterNnWeights === 'function') {
    const res = await bridge.saveAndRegisterNnWeights(kind, bytes);
    return Boolean(res?.ok);
  }
  if (kind === 'seg') {
    const isV3 = bytes.byteLength >= 8 && bytes[4] === 3 && bytes[5] === 0;
    await bridge.setActiveSegModelBytes(isV3 ? 'builtin-seg3' : 'builtin-seg2', bytes);
    return true;
  }
  await bridge.setActiveVadModelBytes('builtin-vad1', bytes);
  return true;
}

async function verifySpecBytes(
  kind: BuiltinNnWeightKind,
  bytes: Uint8Array,
  target: Pick<
    BuiltinNnWeightSpec,
    'expectedVersion' | 'expectedArchId' | 'maxBytes' | 'sha256'
  >
): Promise<boolean> {
  validateBuiltinTgnnBytes(bytes, kind, {
    expectedVersion: target.expectedVersion,
    expectedArchId: target.expectedArchId,
    maxBytes: target.maxBytes
  });
  const expectedSha256 = target.sha256?.trim().toLowerCase();
  if (!expectedSha256) {
    throw new Error(`Missing pinned SHA-256 digest for ${kind}`);
  }
  const hash = await computeSha256Hex(bytes);
  if (hash !== expectedSha256) {
    throw new Error(`SHA-256 mismatch (got ${hash.slice(0, 12)}…)`);
  }
  return true;
}

/**
 * Ensures the built-in `.tgnn` weights for `kind` (`'seg'` or `'vad'`) are loaded into `tg_core::nn`.
 * Fast-paths in <1 ms when already registered or cached locally; otherwise downloads from the
 * China-accessible multi-mirror chain (preferring `tgrid-seg-3.0.tgnn` with graceful fallback to
 * `tgrid-seg-2.0.tgnn`), verifies TGNN CRC32 and pinned SHA-256, and persists to local cache.
 */
export async function ensureBuiltinNnWeights(
  kind: BuiltinNnWeightKind,
  opts?: { onProgress?: NnWeightProgressListener; forceDownload?: boolean }
): Promise<boolean> {
  if (!opts?.forceDownload && loadedInSession.has(kind)) {
    return true;
  }

  const existing = inflightDownloads.get(kind);
  if (existing) return existing;

  const task = (async (): Promise<boolean> => {
    const spec = BUILTIN_NN_WEIGHT_SPECS[kind];
    const report = (p: NnWeightDownloadProgress) => {
      emitProgress(p);
      opts?.onProgress?.(p);
    };

    try {
      const bridge = getPlatformBridge();
      await bridge.init();

      // 1. Check if backend already has built-in weights (embedded or auto-loaded from app_data_dir/models/)
      if (!opts?.forceDownload && typeof bridge.getBuiltinNnWeightsStatus === 'function') {
        try {
          const status = await bridge.getBuiltinNnWeightsStatus();
          const alreadyLoaded = kind === 'seg' ? status.segLoaded : status.vadLoaded;
          if (alreadyLoaded) {
            loadedInSession.add(kind);
            return true;
          }
        } catch {
          // Proceed to local cache / download
        }
      }

      // 2. Check Web IndexedDB cache (upgrade stale v2 cache to v3 when online, keeping v2 as fallback)
      let cachedFallback: Uint8Array | null = null;
      if (!opts?.forceDownload && !isTauriRuntime()) {
        report({
          kind,
          phase: 'checking-cache',
          message: `正在检查本地缓存：${spec.label}…`
        });
        const cached = await readCachedWeightsIdb(kind);
        if (cached) {
          let matchesPrimary = false;
          try {
            await verifySpecBytes(kind, cached, spec);
            matchesPrimary = true;
          } catch {
            matchesPrimary = false;
          }
          if (matchesPrimary) {
            report({
              kind,
              phase: 'registering',
              message: `正在载入本地模型：${spec.label}…`
            });
            if (await registerBytesWithBridge(kind, cached)) {
              loadedInSession.add(kind);
              report({ kind, phase: 'ready', message: `${spec.label} 已就绪` });
              return true;
            }
          } else if (spec.fallback) {
            try {
              await verifySpecBytes(kind, cached, spec.fallback);
              cachedFallback = cached;
            } catch {
              cachedFallback = null;
            }
          }
        }
      }

      // Helper to download and verify a target spec across the China mirror chain
      const tryDownloadTarget = async (
        target: Pick<
          BuiltinNnWeightSpec,
          'filename' | 'label' | 'expectedBytes' | 'maxBytes' | 'expectedVersion' | 'expectedArchId' | 'sha256'
        >
      ): Promise<{ bytes: Uint8Array | null; lastErr: unknown }> => {
        const mirrors = getNnWeightMirrorUrls(kind, target.filename);
        let lastErr: unknown = null;
        for (let i = 0; i < mirrors.length; i++) {
          const m = mirrors[i];
          report({
            kind,
            phase: 'downloading',
            mirrorIndex: i,
            mirrorCount: mirrors.length,
            mirrorLabel: m.label,
            loadedBytes: 0,
            totalBytes: target.expectedBytes,
            message: `正在下载 ${target.label}（${m.label} ${i + 1}/${mirrors.length}）…`
          });
          try {
            const bytes = await fetchWithTimeout(m.url, MIRROR_TIMEOUT_MS, target.maxBytes, (loaded, total) => {
              report({
                kind,
                phase: 'downloading',
                mirrorIndex: i,
                mirrorCount: mirrors.length,
                mirrorLabel: m.label,
                loadedBytes: loaded,
                totalBytes: total ?? target.expectedBytes,
                message: `正在下载 ${target.label}（${Math.round(loaded / 1024)} / ${Math.round((total ?? target.expectedBytes) / 1024)} KB）…`
              });
            });
            report({
              kind,
              phase: 'verifying',
              mirrorIndex: i,
              mirrorCount: mirrors.length,
              mirrorLabel: m.label,
              message: `正在校验 ${target.label} 完整性…`
            });
            await verifySpecBytes(kind, bytes, target);
            return { bytes, lastErr: null };
          } catch (err) {
            lastErr = err;
          }
        }
        return { bytes: null, lastErr };
      };

      // 3. Download primary model (`tgrid-seg-3.0.tgnn` / `tgrid-vad-1.0.tgnn`)
      const primaryRes = await tryDownloadTarget(spec);
      let finalBytes = primaryRes.bytes;
      let finalLabel = spec.label;
      let lastErr = primaryRes.lastErr;

      // 4. Graceful fallback to cached v2 or remote v2 mirror chain if primary seg v3 failed
      if (!finalBytes && cachedFallback && spec.fallback) {
        finalBytes = cachedFallback;
        finalLabel = spec.fallback.label;
      } else if (!finalBytes && spec.fallback) {
        const fbRes = await tryDownloadTarget(spec.fallback);
        if (fbRes.bytes) {
          finalBytes = fbRes.bytes;
          finalLabel = spec.fallback.label;
        } else if (fbRes.lastErr) {
          lastErr = lastErr ?? fbRes.lastErr;
        }
      }

      if (finalBytes) {
        report({
          kind,
          phase: 'registering',
          message: `正在注册并缓存 ${finalLabel}…`
        });
        const ok = await registerBytesWithBridge(kind, finalBytes);
        if (!ok) throw new Error('Bridge rejected NN weight registration');
        if (!isTauriRuntime()) {
          await writeCachedWeightsIdb(kind, finalBytes);
        }
        loadedInSession.add(kind);
        report({ kind, phase: 'ready', message: `${finalLabel} 已就绪` });
        return true;
      }

      report({
        kind,
        phase: 'error',
        message: `模型下载失败（${String(lastErr instanceof Error ? lastErr.message : lastErr)}），可离线导入本地 .tgnn 文件`
      });
      return false;
    } finally {
      inflightDownloads.delete(kind);
    }
  })();

  inflightDownloads.set(kind, task);
  return task;
}

/**
 * Manual offline fallback: install a user-selected local `.tgnn` file (v3 or v2 for seg; v2 for vad)
 * and cache it persistently.
 */
export async function installManualNnWeightBytes(
  kind: BuiltinNnWeightKind,
  bytes: Uint8Array
): Promise<{ ok: boolean; error?: string }> {
  try {
    validateBuiltinTgnnBytes(bytes, kind, { maxBytes: BUILTIN_NN_WEIGHT_SPECS[kind].maxBytes });
  } catch (err) {
    return {
      ok: false,
      error: `所选文件不是有效的 ${kind === 'seg' ? 'Seg (v3/v2)' : 'VAD'} TGNN 权重文件（${String(err instanceof Error ? err.message : err)}）`
    };
  }
  const ok = await registerBytesWithBridge(kind, bytes);
  if (!ok) {
    return { ok: false, error: '模型注册失败' };
  }
  if (!isTauriRuntime()) {
    await writeCachedWeightsIdb(kind, bytes);
  }
  loadedInSession.add(kind);
  return { ok: true };
}

/**
 * Opens a browser/native `.tgnn` file picker for offline weight installation.
 */
export async function pickAndInstallManualNnWeights(
  kind: BuiltinNnWeightKind
): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> {
  const bridge = getPlatformBridge();
  if (isTauriRuntime()) {
    const opened = await bridge.openNativeFileDialog(
      [{ name: 'TGrid NN Weights', extensions: ['tgnn'] }],
      { title: `选择本地 ${BUILTIN_NN_WEIGHT_SPECS[kind].filename} 模型文件`, multiple: false }
    );
    if (!opened || opened.length === 0) return { ok: false, cancelled: true };
    return installManualNnWeightBytes(kind, opened[0].bytes);
  }
  if (typeof document === 'undefined') return { ok: false, error: '当前环境不支持文件选择器' };
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.tgnn';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve({ ok: false, cancelled: true });
        return;
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        resolve(await installManualNnWeightBytes(kind, bytes));
      } catch (err) {
        resolve({ ok: false, error: String(err) });
      }
    };
    input.oncancel = () => resolve({ ok: false, cancelled: true });
    input.click();
  });
}
