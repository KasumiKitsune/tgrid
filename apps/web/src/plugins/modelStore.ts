import { create } from 'zustand';
import { invalidateAllVadCaches } from '../audio/vadCache';
import { invalidateAcousticSnapCache } from '../utils/acousticSnapClient';

// ============================================================================
// Constants & Types
// ============================================================================

export const MODEL_IDB_NAME = 'tgrid_models_v1';
export const MODEL_IDB_VERSION = 1;
const STORE_MODEL_PROFILES = 'modelProfiles';

export const ACTIVE_MODELS_STORAGE_KEY = 'tg_active_models_v1';

const TGNN_HEADER_BYTES = 64;
const TGNN_LAYER_DESC_V2_BYTES = 20;
const TGNN_VERSION_V2 = 2;
const TGNN_ARCH_VAD_V2 = 2;
const TGNN_ARCH_SEG_V2 = 3;

export type ModelKind = 'seg' | 'vad';

export interface CustomModelSummary {
  speechSec: number;
  boundaryCount: number;
  fileCount: number;
  beforeScore: number;
  afterScore: number;
}

export interface CustomModelProfile {
  id: string;
  name: string;
  kind: ModelKind;
  createdAt: number;
  sizeBytes: number;
  source: 'trained' | 'imported';
  modelTag?: string;
  summary?: CustomModelSummary;
}

export interface SaveCustomModelProfileInput {
  name: string;
  kind: ModelKind;
  source: 'trained' | 'imported';
  bytes: Uint8Array;
  modelTag?: string;
  summary?: CustomModelSummary;
}

export interface ActiveModelsPref {
  segId: string | null;
  vadId: string | null;
}

export interface InspectedTgnnHeader {
  kind: ModelKind;
  version: number;
  archId: number;
  sampleRate: number;
  hopSamples: number;
  inDim: number;
  outDim: number;
  hiddenDim: number;
  numLayers: number;
  weightBytes: number;
  channelCount: number;
  crc32: number;
  modelTag: string;
}

export interface TgnnInspectResult {
  kind?: ModelKind;
  archId?: number;
  arch_id?: number;
  version?: number;
  modelTag?: string;
  model_tag?: string;
  sizeBytes?: number;
}

/**
 * Runtime bridge hooks populated by the platform bridge layer (WASM / Tauri native).
 * Kept decoupled from `PlatformBridge.ts` so model storage and plugin context stay
 * independent of native/WASM initialization order.
 */
export interface ModelBridgeHooks {
  setActiveSegModelBytes?: (bytes: Uint8Array, profileId?: string) => Promise<unknown> | unknown;
  setActiveVadModelBytes?: (bytes: Uint8Array, profileId?: string) => Promise<unknown> | unknown;
  resetBuiltinModel?: (kind: ModelKind) => Promise<unknown> | unknown;
  inspectTgnnBytes?: (
    bytes: Uint8Array
  ) => Promise<TgnnInspectResult | null | undefined> | TgnnInspectResult | null | undefined;
}

interface StoredModelProfileRow {
  id: string;
  meta: CustomModelProfile;
  bytes: Uint8Array;
}

// ============================================================================
// Pure-JS `.tgnn v2` Header Parser & CRC32 Verification
// ============================================================================

const CRC32_TABLE = (() => {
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
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function decodeUtf8Bytes(slice: Uint8Array): string {
  if (slice.length === 0) return '';
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(slice);
    } catch {
      // fall back to basic char decode
    }
  }
  let out = '';
  for (let i = 0; i < slice.length; i++) {
    out += String.fromCharCode(slice[i]);
  }
  return out;
}

function archIdToModelKind(archId: number): ModelKind | null {
  if (archId === TGNN_ARCH_VAD_V2) return 'vad';
  if (archId === TGNN_ARCH_SEG_V2) return 'seg';
  return null;
}

/**
 * Parses and validates a 64-byte `.tgnn v2` binary header (magic, version, arch_id,
 * exact byte length, and IEEE 802.3 CRC32 payload checksum).
 */
export function parseTgnnV2Header(bytes: Uint8Array): InspectedTgnnHeader {
  if (bytes.byteLength < TGNN_HEADER_BYTES) {
    throw new Error('模型文件已损坏或内容不完整，请重新导出后再试');
  }

  if (
    bytes[0] !== 0x54 || // 'T'
    bytes[1] !== 0x47 || // 'G'
    bytes[2] !== 0x4e || // 'N'
    bytes[3] !== 0x4e // 'N'
  ) {
    throw new Error('不是有效的 TGrid 模型文件，请选择正确的 .tgnn 文件');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true);
  if (version !== TGNN_VERSION_V2) {
    throw new Error('模型文件格式不兼容或版本不支持');
  }

  const archId = view.getUint16(6, true);
  const kind = archIdToModelKind(archId);
  if (!kind) {
    throw new Error('模型文件格式不兼容或版本不支持');
  }

  const sampleRate = view.getUint32(8, true);
  const hopSamples = view.getUint16(12, true);
  const inDim = view.getUint16(14, true);
  const outDim = view.getUint16(16, true);
  const hiddenDim = view.getUint16(18, true);
  const numLayers = view.getUint16(20, true);
  const weightBytes = view.getUint32(24, true);
  const channelCount = view.getUint32(28, true);
  const crc32Expected = view.getUint32(32, true);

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
    throw new Error('模型文件已损坏，请重新导出后再试');
  }

  const expectedTotal =
    TGNN_HEADER_BYTES +
    numLayers * TGNN_LAYER_DESC_V2_BYTES +
    channelCount * 8 +
    weightBytes;
  if (bytes.byteLength !== expectedTotal) {
    throw new Error('模型文件已损坏或内容不完整，请重新导出后再试');
  }

  const crc32Actual = crc32Ieee(bytes.subarray(TGNN_HEADER_BYTES));
  if (crc32Actual !== crc32Expected) {
    throw new Error('模型文件已损坏，请重新导出后再试');
  }

  const tagRaw = bytes.subarray(36, 64);
  let tagEnd = tagRaw.length;
  for (let i = 0; i < tagRaw.length; i++) {
    if (tagRaw[i] === 0) {
      tagEnd = i;
      break;
    }
  }
  const modelTag = decodeUtf8Bytes(tagRaw.subarray(0, tagEnd)).trim();

  return {
    kind,
    version,
    archId,
    sampleRate,
    hopSamples,
    inDim,
    outDim,
    hiddenDim,
    numLayers,
    weightBytes,
    channelCount,
    crc32: crc32Expected,
    modelTag
  };
}

// ============================================================================
// IndexedDB Storage with Graceful In-Memory Fallback (file:// safe)
// ============================================================================

const memoryProfiles = new Map<string, StoredModelProfileRow>();
let modelIdbAvailability: boolean | null = null;

function cloneUint8Array(raw: Uint8Array | ArrayBufferLike): Uint8Array {
  if (raw instanceof Uint8Array) {
    return raw.slice();
  }
  return new Uint8Array(raw).slice();
}

function openModelDb(): Promise<IDBDatabase | null> {
  if (modelIdbAvailability === false) return Promise.resolve(null);
  if (typeof indexedDB === 'undefined') {
    modelIdbAvailability = false;
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(MODEL_IDB_NAME, MODEL_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_MODEL_PROFILES)) {
          db.createObjectStore(STORE_MODEL_PROFILES, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        modelIdbAvailability = true;
        resolve(req.result);
      };
      req.onerror = () => {
        modelIdbAvailability = false;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      modelIdbAvailability = false;
      resolve(null);
    }
  });
}

async function idbLoadAllModelRows(): Promise<StoredModelProfileRow[]> {
  const db = await openModelDb();
  if (!db) {
    return Array.from(memoryProfiles.values()).map((r) => ({
      id: r.id,
      meta: { ...r.meta },
      bytes: r.bytes.slice()
    }));
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (rows: StoredModelProfileRow[]) => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // ignore
      }
      resolve(rows);
    };
    try {
      const tx = db.transaction(STORE_MODEL_PROFILES, 'readonly');
      const req = tx.objectStore(STORE_MODEL_PROFILES).getAll();
      let resultRows: StoredModelProfileRow[] = [];
      req.onsuccess = () => {
        const rawRows = Array.isArray(req.result) ? (req.result as StoredModelProfileRow[]) : [];
        const rows: StoredModelProfileRow[] = [];
        for (const row of rawRows) {
          if (row && typeof row.id === 'string' && row.meta && row.bytes) {
            rows.push({
              id: row.id,
              meta: { ...row.meta },
              bytes: cloneUint8Array(row.bytes)
            });
          }
        }
        resultRows = rows;
      };
      req.onerror = () => finish([]);
      tx.oncomplete = () => finish(resultRows);
      tx.onerror = () => finish([]);
      tx.onabort = () => finish([]);
    } catch {
      finish([]);
    }
  });
}

async function idbGetModelRow(id: string): Promise<StoredModelProfileRow | null> {
  const db = await openModelDb();
  if (!db) {
    const mem = memoryProfiles.get(id);
    return mem
      ? { id: mem.id, meta: { ...mem.meta }, bytes: mem.bytes.slice() }
      : null;
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (row: StoredModelProfileRow | null) => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // ignore
      }
      resolve(row);
    };
    try {
      const tx = db.transaction(STORE_MODEL_PROFILES, 'readonly');
      const req = tx.objectStore(STORE_MODEL_PROFILES).get(id);
      let resultRow: StoredModelProfileRow | null = null;
      req.onsuccess = () => {
        const row = req.result as StoredModelProfileRow | undefined;
        if (row && row.meta && row.bytes) {
          resultRow = {
            id: row.id,
            meta: { ...row.meta },
            bytes: cloneUint8Array(row.bytes)
          };
        }
      };
      req.onerror = () => finish(null);
      tx.oncomplete = () => finish(resultRow);
      tx.onerror = () => finish(null);
      tx.onabort = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

async function idbPutModelRow(row: StoredModelProfileRow): Promise<void> {
  const normalized: StoredModelProfileRow = {
    id: row.id,
    meta: { ...row.meta },
    bytes: row.bytes.slice()
  };
  const db = await openModelDb();
  if (!db) {
    memoryProfiles.set(normalized.id, normalized);
    return;
  }
  memoryProfiles.delete(normalized.id);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // ignore
      }
      if (err !== undefined) {
        reject(err);
      } else {
        resolve();
      }
    };
    try {
      const tx = db.transaction(STORE_MODEL_PROFILES, 'readwrite');
      tx.objectStore(STORE_MODEL_PROFILES).put(normalized);
      tx.oncomplete = () => finish();
      tx.onerror = () => finish(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => finish(tx.error ?? new Error('IndexedDB transaction aborted'));
    } catch (err) {
      finish(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

async function idbDeleteModelRow(id: string): Promise<void> {
  const db = await openModelDb();
  if (!db) {
    memoryProfiles.delete(id);
    return;
  }
  memoryProfiles.delete(id);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      try {
        db.close();
      } catch {
        // ignore
      }
      if (err !== undefined) {
        reject(err);
      } else {
        resolve();
      }
    };
    try {
      const tx = db.transaction(STORE_MODEL_PROFILES, 'readwrite');
      tx.objectStore(STORE_MODEL_PROFILES).delete(id);
      tx.oncomplete = () => finish();
      tx.onerror = () => finish(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => finish(tx.error ?? new Error('IndexedDB transaction aborted'));
    } catch (err) {
      finish(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

// ============================================================================
// Active Model Persistence (localStorage)
// ============================================================================

export function loadActiveModelsPref(): ActiveModelsPref {
  try {
    const raw = localStorage.getItem(ACTIVE_MODELS_STORAGE_KEY);
    if (!raw) return { segId: null, vadId: null };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { segId: null, vadId: null };
    }
    const obj = parsed as Record<string, unknown>;
    const segId =
      typeof obj.segId === 'string' && obj.segId.trim().length > 0 ? obj.segId : null;
    const vadId =
      typeof obj.vadId === 'string' && obj.vadId.trim().length > 0 ? obj.vadId : null;
    return { segId, vadId };
  } catch {
    return { segId: null, vadId: null };
  }
}

export function saveActiveModelsPref(pref: ActiveModelsPref): void {
  try {
    const sanitized: ActiveModelsPref = {
      segId: pref.segId ?? null,
      vadId: pref.vadId ?? null
    };
    localStorage.setItem(ACTIVE_MODELS_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

// ============================================================================
// Bridge Adapter Registry
// ============================================================================

let bridgeHooks: ModelBridgeHooks = {};
let appliedSegId: string | null = null;
let appliedVadId: string | null = null;

function invalidateCachesForKind(kind: ModelKind): void {
  if (kind === 'vad') {
    invalidateAllVadCaches();
  } else {
    invalidateAcousticSnapCache();
  }
}

async function pushModelBytesToBridge(
  kind: ModelKind,
  bytes: Uint8Array,
  profileId?: string
): Promise<boolean> {
  if (kind === 'seg') {
    if (!bridgeHooks.setActiveSegModelBytes) return false;
    await bridgeHooks.setActiveSegModelBytes(bytes, profileId);
    return true;
  }
  if (!bridgeHooks.setActiveVadModelBytes) return false;
  await bridgeHooks.setActiveVadModelBytes(bytes, profileId);
  return true;
}

async function resetModelInBridge(kind: ModelKind): Promise<boolean> {
  if (!bridgeHooks.resetBuiltinModel) return false;
  await bridgeHooks.resetBuiltinModel(kind);
  return true;
}

/**
 * Registers platform bridge hooks (`setActiveSegModelBytes`, `setActiveVadModelBytes`,
 * `resetBuiltinModel`, `inspectTgnnBytes`). If the model store is already hydrated with
 * active custom profiles, they are immediately synced to the newly registered bridge.
 */
export function setModelBridgeHooks(hooks: ModelBridgeHooks): void {
  bridgeHooks = { ...hooks };

  // If hydration already finished before the bridge registered, sync active custom models now.
  const state = useModelProfileStore.getState();
  if (state.hydrated) {
    if (state.activeSegId && appliedSegId !== state.activeSegId && bridgeHooks.setActiveSegModelBytes) {
      void syncSingleActiveModel('seg', state.activeSegId);
    }
    if (state.activeVadId && appliedVadId !== state.activeVadId && bridgeHooks.setActiveVadModelBytes) {
      void syncSingleActiveModel('vad', state.activeVadId);
    }
  }
}

export function getModelBridgeHooks(): ModelBridgeHooks {
  return { ...bridgeHooks };
}

async function syncSingleActiveModel(kind: ModelKind, id: string): Promise<void> {
  const isStillActiveTarget = (): boolean => {
    const cur = useModelProfileStore.getState();
    return kind === 'seg' ? cur.activeSegId === id : cur.activeVadId === id;
  };
  try {
    const row = await idbGetModelRow(id);
    if (!isStillActiveTarget()) return;
    if (!row || row.meta.kind !== kind) return;
    const pushed = await pushModelBytesToBridge(kind, row.bytes, id);
    if (!isStillActiveTarget()) return;
    if (pushed) {
      if (kind === 'seg') appliedSegId = id;
      else appliedVadId = id;
      invalidateCachesForKind(kind);
    }
  } catch {
    if (!isStillActiveTarget()) return;
    // Fall back safely to built-in model if previously saved weights fail to load
    try {
      await resetModelInBridge(kind);
    } catch {
      // ignore
    }
    if (!isStillActiveTarget()) return;
    if (kind === 'seg') {
      appliedSegId = null;
      useModelProfileStore.setState((s) => {
        if (s.activeSegId !== id) return s;
        saveActiveModelsPref({ segId: null, vadId: s.activeVadId });
        return { activeSegId: null };
      });
    } else {
      appliedVadId = null;
      useModelProfileStore.setState((s) => {
        if (s.activeVadId !== id) return s;
        saveActiveModelsPref({ segId: s.activeSegId, vadId: null });
        return { activeVadId: null };
      });
    }
    invalidateCachesForKind(kind);
  }
}

// ============================================================================
// Zustand Store: useModelProfileStore
// ============================================================================

export interface ModelProfileStoreState {
  hydrated: boolean;
  profiles: CustomModelProfile[];
  activeSegId: string | null;
  activeVadId: string | null;
  busy: boolean;

  hydrate: () => Promise<void>;
  saveAndActivateProfile: (input: SaveCustomModelProfileInput) => Promise<CustomModelProfile>;
  restoreModelProfile: (profile: CustomModelProfile, bytes: Uint8Array) => Promise<void>;
  activateProfile: (id: string) => Promise<void>;
  resetToBuiltin: (kind: ModelKind) => Promise<void>;
  deleteProfile: (id: string) => Promise<void>;
  renameProfile: (id: string, name: string) => Promise<void>;
  readProfileBytes: (id: string) => Promise<Uint8Array | null>;
  importTgnnBytes: (
    bytes: Uint8Array,
    fallbackName: string,
    options?: { activate?: boolean }
  ) => Promise<CustomModelProfile>;
}

let hydratePromise: Promise<void> | null = null;
let busyDepth = 0;

function generateProfileId(kind: ModelKind): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `mdl_${kind}_${Date.now().toString(36)}_${rand}`;
}

function normalizeDisplayName(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/\.tgnn$/i, '').trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function defaultModelName(kind: ModelKind): string {
  return kind === 'vad' ? '自定义语音检测模型' : '自定义声学边界模型';
}

function sortProfilesDesc(list: CustomModelProfile[]): CustomModelProfile[] {
  return [...list].sort((a, b) => b.createdAt - a.createdAt);
}

export const useModelProfileStore = create<ModelProfileStoreState>((set, get) => {
  const withBusy = async <T>(fn: () => Promise<T>): Promise<T> => {
    busyDepth += 1;
    if (busyDepth === 1) {
      set({ busy: true });
    }
    try {
      return await fn();
    } finally {
      busyDepth = Math.max(0, busyDepth - 1);
      if (busyDepth === 0) {
        set({ busy: false });
      }
    }
  };

  return {
    hydrated: false,
    profiles: [],
    activeSegId: null,
    activeVadId: null,
    busy: false,

    hydrate: async () => {
      if (get().hydrated) return;
      if (hydratePromise) return hydratePromise;

      hydratePromise = (async () => {
        const rows = await idbLoadAllModelRows();
        const rowMap = new Map<string, StoredModelProfileRow>();
        const profiles: CustomModelProfile[] = [];
        for (const r of rows) {
          rowMap.set(r.id, r);
          profiles.push(r.meta);
        }
        const sortedProfiles = sortProfilesDesc(profiles);

        const pref = loadActiveModelsPref();
        let activeSegId =
          pref.segId && rowMap.get(pref.segId)?.meta.kind === 'seg' ? pref.segId : null;
        let activeVadId =
          pref.vadId && rowMap.get(pref.vadId)?.meta.kind === 'vad' ? pref.vadId : null;

        if (activeSegId) {
          const segRow = rowMap.get(activeSegId);
          if (segRow) {
            try {
              const pushed = await pushModelBytesToBridge('seg', segRow.bytes, activeSegId);
              if (pushed) {
                appliedSegId = activeSegId;
                invalidateAcousticSnapCache();
              }
            } catch {
              activeSegId = null;
              appliedSegId = null;
              try {
                await resetModelInBridge('seg');
              } catch {
                // ignore
              }
              invalidateAcousticSnapCache();
            }
          }
        }

        if (activeVadId) {
          const vadRow = rowMap.get(activeVadId);
          if (vadRow) {
            try {
              const pushed = await pushModelBytesToBridge('vad', vadRow.bytes, activeVadId);
              if (pushed) {
                appliedVadId = activeVadId;
                invalidateAllVadCaches();
              }
            } catch {
              activeVadId = null;
              appliedVadId = null;
              try {
                await resetModelInBridge('vad');
              } catch {
                // ignore
              }
              invalidateAllVadCaches();
            }
          }
        }

        if (activeSegId !== pref.segId || activeVadId !== pref.vadId) {
          saveActiveModelsPref({ segId: activeSegId, vadId: activeVadId });
        }

        set({
          hydrated: true,
          profiles: sortedProfiles,
          activeSegId,
          activeVadId
        });
      })();

      try {
        await hydratePromise;
      } finally {
        hydratePromise = null;
      }
    },

    saveAndActivateProfile: async (input) => {
      return withBusy(async () => {
        if (!get().hydrated) {
          await get().hydrate();
        }
        if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength === 0) {
          throw new Error('模型权重数据为空，无法保存');
        }

        const bytesCopy = input.bytes.slice();
        const header = parseTgnnV2Header(bytesCopy);
        if (header.kind !== input.kind) {
          throw new Error(
            `模型架构与目标类型不匹配：文件内容为 ${header.kind} 模型，不能作为 ${input.kind} 模型保存`
          );
        }
        const effectiveTag = input.modelTag || header.modelTag || undefined;
        const id = generateProfileId(header.kind);
        const name = normalizeDisplayName(input.name, defaultModelName(header.kind));
        const profile: CustomModelProfile = {
          id,
          name,
          kind: header.kind,
          createdAt: Date.now(),
          sizeBytes: bytesCopy.byteLength,
          source: input.source,
          ...(effectiveTag ? { modelTag: effectiveTag } : {}),
          ...(input.summary ? { summary: { ...input.summary } } : {})
        };

        // Push to active inference engine first so invalid weights fail before persisting.
        const pushed = await pushModelBytesToBridge(input.kind, bytesCopy, id);

        await idbPutModelRow({ id, meta: profile, bytes: bytesCopy });
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.storage?.persist === 'function') {
            void navigator.storage.persist().catch(() => {});
          }
        } catch {
          // ignore
        }

        const cur = get();
        const nextSegId = input.kind === 'seg' ? id : cur.activeSegId;
        const nextVadId = input.kind === 'vad' ? id : cur.activeVadId;

        if (pushed) {
          if (input.kind === 'seg') appliedSegId = id;
          else appliedVadId = id;
        }

        saveActiveModelsPref({ segId: nextSegId, vadId: nextVadId });
        set((s) => ({
          profiles: sortProfilesDesc([profile, ...s.profiles.filter((p) => p.id !== id)]),
          activeSegId: nextSegId,
          activeVadId: nextVadId
        }));

        invalidateCachesForKind(input.kind);
        return profile;
      });
    },

    restoreModelProfile: async (profile, bytes) => {
      return withBusy(async () => {
        if (!get().hydrated) {
          await get().hydrate();
        }
        if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
          throw new Error('模型权重数据为空，无法恢复');
        }

        const bytesCopy = bytes.slice();
        let validatedKind: ModelKind | null = null;
        let inspectedTag: string | undefined;

        if (bridgeHooks.inspectTgnnBytes) {
          const inspected = await bridgeHooks.inspectTgnnBytes(bytesCopy);
          if (inspected) {
            if (inspected.kind === 'seg' || inspected.kind === 'vad') {
              validatedKind = inspected.kind;
            } else {
              const rawArch = inspected.archId ?? inspected.arch_id;
              if (typeof rawArch === 'number') {
                validatedKind = archIdToModelKind(rawArch);
              }
            }
            const rawTag = inspected.modelTag ?? inspected.model_tag;
            if (typeof rawTag === 'string' && rawTag.trim().length > 0) {
              inspectedTag = rawTag.trim();
            }
          }
        }
        if (!validatedKind) {
          const header = parseTgnnV2Header(bytesCopy);
          validatedKind = header.kind;
          if (!inspectedTag && header.modelTag) {
            inspectedTag = header.modelTag;
          }
        }

        const kind: ModelKind = validatedKind;
        const id =
          typeof profile.id === 'string' && profile.id.trim().length > 0
            ? profile.id.trim()
            : generateProfileId(kind);
        const restored: CustomModelProfile = {
          id,
          name: normalizeDisplayName(profile.name, inspectedTag || defaultModelName(kind)),
          kind,
          createdAt:
            typeof profile.createdAt === 'number' && Number.isFinite(profile.createdAt)
              ? profile.createdAt
              : Date.now(),
          sizeBytes: bytesCopy.byteLength,
          source: profile.source === 'trained' ? 'trained' : 'imported',
          ...(profile.modelTag || inspectedTag
            ? { modelTag: profile.modelTag || inspectedTag }
            : {}),
          ...(profile.summary ? { summary: { ...profile.summary } } : {})
        };

        await idbPutModelRow({ id, meta: restored, bytes: bytesCopy });
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.storage?.persist === 'function') {
            void navigator.storage.persist().catch(() => {});
          }
        } catch {
          // ignore
        }

        set((s) => ({
          profiles: sortProfilesDesc([restored, ...s.profiles.filter((p) => p.id !== id)])
        }));
      });
    },

    activateProfile: async (id) => {
      return withBusy(async () => {
        if (!get().hydrated) {
          await get().hydrate();
        }
        const row = await idbGetModelRow(id);
        if (!row) {
          throw new Error(`未找到模型配置：${id}`);
        }
        const kind = row.meta.kind;
        const pushed = await pushModelBytesToBridge(kind, row.bytes, id);
        if (pushed) {
          if (kind === 'seg') appliedSegId = id;
          else appliedVadId = id;
        }

        const cur = get();
        const nextSegId = kind === 'seg' ? id : cur.activeSegId;
        const nextVadId = kind === 'vad' ? id : cur.activeVadId;
        saveActiveModelsPref({ segId: nextSegId, vadId: nextVadId });
        set({
          activeSegId: nextSegId,
          activeVadId: nextVadId
        });

        invalidateCachesForKind(kind);
      });
    },

    resetToBuiltin: async (kind) => {
      return withBusy(async () => {
        if (!get().hydrated) {
          await get().hydrate();
        }
        await resetModelInBridge(kind);
        if (kind === 'seg') appliedSegId = null;
        else appliedVadId = null;

        const cur = get();
        const nextSegId = kind === 'seg' ? null : cur.activeSegId;
        const nextVadId = kind === 'vad' ? null : cur.activeVadId;
        saveActiveModelsPref({ segId: nextSegId, vadId: nextVadId });
        set({
          activeSegId: nextSegId,
          activeVadId: nextVadId
        });

        invalidateCachesForKind(kind);
      });
    },

    deleteProfile: async (id) => {
      return withBusy(async () => {
        if (!get().hydrated) {
          await get().hydrate();
        }
        const cur = get();
        if (cur.activeSegId === id) {
          await get().resetToBuiltin('seg');
        }
        if (cur.activeVadId === id) {
          await get().resetToBuiltin('vad');
        }
        await idbDeleteModelRow(id);
        set((s) => ({
          profiles: s.profiles.filter((p) => p.id !== id)
        }));
      });
    },

    renameProfile: async (id, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      return withBusy(async () => {
        if (!get().hydrated) {
          await get().hydrate();
        }
        const row = await idbGetModelRow(id);
        if (!row) return;
        const updatedMeta: CustomModelProfile = {
          ...row.meta,
          name: trimmed
        };
        await idbPutModelRow({ id, meta: updatedMeta, bytes: row.bytes });
        set((s) => ({
          profiles: s.profiles.map((p) => (p.id === id ? updatedMeta : p))
        }));
      });
    },

    readProfileBytes: async (id) => {
      const row = await idbGetModelRow(id);
      return row ? row.bytes.slice() : null;
    },

    importTgnnBytes: async (bytes, fallbackName, options) => {
      return withBusy(async () => {
        if (!get().hydrated) {
          await get().hydrate();
        }
        if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
          throw new Error('模型文件为空，无法导入');
        }

        let kind: ModelKind | null = null;
        let modelTag: string | undefined;

        if (bridgeHooks.inspectTgnnBytes) {
          const inspected = await bridgeHooks.inspectTgnnBytes(bytes);
          if (inspected) {
            if (inspected.kind === 'seg' || inspected.kind === 'vad') {
              kind = inspected.kind;
            } else {
              const rawArch = inspected.archId ?? inspected.arch_id;
              if (typeof rawArch === 'number') {
                kind = archIdToModelKind(rawArch);
              }
            }
            const rawTag = inspected.modelTag ?? inspected.model_tag;
            if (typeof rawTag === 'string' && rawTag.trim().length > 0) {
              modelTag = rawTag.trim();
            }
          }
        }

        if (!kind) {
          const header = parseTgnnV2Header(bytes);
          kind = header.kind;
          if (!modelTag && header.modelTag) {
            modelTag = header.modelTag;
          }
        }

        const displayName = normalizeDisplayName(
          fallbackName,
          modelTag || defaultModelName(kind)
        );

        if (options?.activate === false) {
          const bytesCopy = bytes.slice();
          const id = generateProfileId(kind);
          const profile: CustomModelProfile = {
            id,
            name: displayName,
            kind,
            createdAt: Date.now(),
            sizeBytes: bytesCopy.byteLength,
            source: 'imported',
            ...(modelTag ? { modelTag } : {})
          };
          await idbPutModelRow({ id, meta: profile, bytes: bytesCopy });
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.storage?.persist === 'function') {
            void navigator.storage.persist().catch(() => {});
          }
        } catch {
          // ignore
        }
          set((s) => ({
            profiles: sortProfilesDesc([profile, ...s.profiles.filter((p) => p.id !== id)])
          }));
          return profile;
        }

        return get().saveAndActivateProfile({
          name: displayName,
          kind,
          source: 'imported',
          bytes,
          modelTag
        });
      });
    }
  };
});
