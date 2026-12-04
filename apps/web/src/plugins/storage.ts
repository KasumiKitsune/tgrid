import type { LocalPluginRecord, PluginBlobStorage, PluginHostPrefs } from './types';
import { getSharedDB, type DBSchema, type IDBPDatabase } from '../utils/idbClient.ts';

export const PLUGIN_PREFS_STORAGE_KEY = 'tg_plugins_prefs_v1';
export const PLUGIN_SETTING_PREFIX = 'tg_plugin:';
export const MAX_PINNED_PLUGINS = 3;

export const PLUGIN_IDB_NAME = 'tgrid_plugins_v1';
export const PLUGIN_IDB_VERSION = 1;
const STORE_LOCAL_PLUGINS = 'localPlugins';
const STORE_PLUGIN_BLOBS = 'pluginBlobs';

interface StoredBlobRow {
  compositeKey: string;
  pluginId: string;
  key: string;
  data: Uint8Array;
  updatedAt: number;
}

// Graceful in-memory fallback when IndexedDB is unavailable or blocked (e.g. file://).
const memoryLocalPlugins = new Map<string, LocalPluginRecord>();
const memoryBlobs = new Map<string, StoredBlobRow>();

let idbAvailability: boolean | null = null;

function sanitizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0 && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function loadPluginHostPrefs(): PluginHostPrefs {
  try {
    const rawText = localStorage.getItem(PLUGIN_PREFS_STORAGE_KEY);
    if (!rawText) {
      return { enabledIds: [], pinnedIds: [], lastActivePluginId: null };
    }
    const raw = JSON.parse(rawText);
    if (!raw || typeof raw !== 'object') {
      return { enabledIds: [], pinnedIds: [], lastActivePluginId: null };
    }
    const obj = raw as Record<string, unknown>;
    const enabledIds = sanitizeStringArray(obj.enabledIds);
    const pinnedIds = sanitizeStringArray(obj.pinnedIds).slice(0, MAX_PINNED_PLUGINS);
    const lastActivePluginId =
      typeof obj.lastActivePluginId === 'string' && obj.lastActivePluginId.trim().length > 0
        ? obj.lastActivePluginId
        : null;
    const knownBuiltinIds = Array.isArray(obj.knownBuiltinIds)
      ? sanitizeStringArray(obj.knownBuiltinIds)
      : undefined;
    const ribbonTabIds = Array.isArray(obj.ribbonTabIds)
      ? sanitizeStringArray(obj.ribbonTabIds)
      : undefined;
    const knownRibbonPluginIds = Array.isArray(obj.knownRibbonPluginIds)
      ? sanitizeStringArray(obj.knownRibbonPluginIds)
      : undefined;
    return {
      enabledIds,
      pinnedIds,
      lastActivePluginId,
      ...(knownBuiltinIds !== undefined ? { knownBuiltinIds } : {}),
      ...(ribbonTabIds !== undefined ? { ribbonTabIds } : {}),
      ...(knownRibbonPluginIds !== undefined ? { knownRibbonPluginIds } : {})
    };
  } catch {
    return { enabledIds: [], pinnedIds: [], lastActivePluginId: null };
  }
}

export function savePluginHostPrefs(prefs: PluginHostPrefs): void {
  try {
    const knownBuiltinIds =
      prefs.knownBuiltinIds !== undefined
        ? sanitizeStringArray(prefs.knownBuiltinIds)
        : undefined;
    const ribbonTabIds =
      prefs.ribbonTabIds !== undefined
        ? sanitizeStringArray(prefs.ribbonTabIds)
        : undefined;
    const knownRibbonPluginIds =
      prefs.knownRibbonPluginIds !== undefined
        ? sanitizeStringArray(prefs.knownRibbonPluginIds)
        : undefined;
    const sanitized: PluginHostPrefs = {
      enabledIds: sanitizeStringArray(prefs.enabledIds),
      pinnedIds: sanitizeStringArray(prefs.pinnedIds).slice(0, MAX_PINNED_PLUGINS),
      lastActivePluginId: prefs.lastActivePluginId ?? null,
      ...(knownBuiltinIds !== undefined ? { knownBuiltinIds } : {}),
      ...(ribbonTabIds !== undefined ? { ribbonTabIds } : {}),
      ...(knownRibbonPluginIds !== undefined ? { knownRibbonPluginIds } : {})
    };
    localStorage.setItem(PLUGIN_PREFS_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function buildSettingKey(pluginId: string, key: string): string {
  return `${PLUGIN_SETTING_PREFIX}${pluginId}:${key}`;
}

export function getPluginSetting<T>(pluginId: string, key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(buildSettingKey(pluginId, key));
    if (raw === null) return fallback;
    const parsed = JSON.parse(raw);
    return parsed as T;
  } catch {
    return fallback;
  }
}

export function setPluginSetting<T>(pluginId: string, key: string, value: T): void {
  try {
    localStorage.setItem(buildSettingKey(pluginId, key), JSON.stringify(value));
  } catch {
    // Ignore storage errors
  }
}

export function removePluginSetting(pluginId: string, key: string): void {
  try {
    localStorage.removeItem(buildSettingKey(pluginId, key));
  } catch {
    // Ignore storage errors
  }
}

export function clearPluginSettings(pluginId: string): void {
  try {
    const prefix = `${PLUGIN_SETTING_PREFIX}${pluginId}:`;
    const toDelete: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        toDelete.push(k);
      }
    }
    for (const k of toDelete) {
      localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage errors
  }
}

interface PluginDBSchema extends DBSchema {
  localPlugins: {
    key: string;
    value: LocalPluginRecord;
  };
  pluginBlobs: {
    key: string;
    value: StoredBlobRow;
    indexes: {
      pluginId: string;
    };
  };
}

async function openPluginDb(): Promise<IDBPDatabase<PluginDBSchema> | null> {
  if (idbAvailability === false) return null;
  if (typeof indexedDB === 'undefined') {
    idbAvailability = false;
    return null;
  }
  let wasBlocked = false;
  const db = await getSharedDB<PluginDBSchema>(PLUGIN_IDB_NAME, PLUGIN_IDB_VERSION, {
    upgrade(upgradeDb) {
      if (!upgradeDb.objectStoreNames.contains(STORE_LOCAL_PLUGINS)) {
        upgradeDb.createObjectStore(STORE_LOCAL_PLUGINS, { keyPath: 'id' });
      }
      if (!upgradeDb.objectStoreNames.contains(STORE_PLUGIN_BLOBS)) {
        const blobStore = upgradeDb.createObjectStore(STORE_PLUGIN_BLOBS, {
          keyPath: 'compositeKey'
        });
        blobStore.createIndex('pluginId', 'pluginId', { unique: false });
      }
    },
    blocked() {
      wasBlocked = true;
    }
  });
  if (db) {
    idbAvailability = true;
  } else if (!wasBlocked) {
    idbAvailability = false;
  }
  return db;
}

export async function probePluginIndexedDb(): Promise<boolean> {
  return (await openPluginDb()) !== null;
}

export function isPluginIndexedDbAvailable(): boolean {
  if (idbAvailability !== null) return idbAvailability;
  return typeof indexedDB !== 'undefined';
}

export async function loadAllLocalPluginRecords(): Promise<LocalPluginRecord[]> {
  const db = await openPluginDb();
  if (!db) {
    return Array.from(memoryLocalPlugins.values()).map((r) => ({ ...r }));
  }
  try {
    const rows = await db.getAll(STORE_LOCAL_PLUGINS);
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export async function saveLocalPluginRecord(record: LocalPluginRecord): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.storage?.persist === 'function') {
      void navigator.storage.persist().catch(() => {});
    }
  } catch {
    // ignore
  }
  const db = await openPluginDb();
  if (!db) {
    memoryLocalPlugins.set(record.id, record);
    return;
  }
  await db.put(STORE_LOCAL_PLUGINS, record);
}

export async function deleteLocalPluginRecord(pluginId: string): Promise<void> {
  const db = await openPluginDb();
  memoryLocalPlugins.delete(pluginId);
  if (!db) {
    return;
  }
  await db.delete(STORE_LOCAL_PLUGINS, pluginId);
}

function makeBlobCompositeKey(pluginId: string, key: string): string {
  return `${pluginId}::${key}`;
}

export async function deleteAllPluginBlobs(pluginId: string): Promise<void> {
  const db = await openPluginDb();
  for (const [k, row] of memoryBlobs.entries()) {
    if (row.pluginId === pluginId) {
      memoryBlobs.delete(k);
    }
  }
  if (!db) {
    return;
  }
  const tx = db.transaction(STORE_PLUGIN_BLOBS, 'readwrite');
  const keys = await tx.store.index('pluginId').getAllKeys(IDBKeyRange.only(pluginId));
  await Promise.all(keys.map((k) => tx.store.delete(k)));
  await tx.done;
}

export function createPluginBlobStorage(pluginId: string): PluginBlobStorage {
  return {
    async get(key: string): Promise<Uint8Array | null> {
      const compositeKey = makeBlobCompositeKey(pluginId, key);
      const db = await openPluginDb();
      if (!db) {
        const row = memoryBlobs.get(compositeKey);
        return row ? row.data.slice() : null;
      }
      try {
        const row = await db.get(STORE_PLUGIN_BLOBS, compositeKey);
        if (row && row.data) {
          return row.data instanceof Uint8Array
            ? row.data.slice()
            : new Uint8Array(row.data as ArrayBufferLike);
        }
        return null;
      } catch {
        return null;
      }
    },

    async put(key: string, data: Uint8Array): Promise<void> {
      const compositeKey = makeBlobCompositeKey(pluginId, key);
      const row: StoredBlobRow = {
        compositeKey,
        pluginId,
        key,
        data: data.slice(),
        updatedAt: Date.now()
      };
      const db = await openPluginDb();
      if (!db) {
        memoryBlobs.set(compositeKey, row);
        return;
      }
      memoryBlobs.delete(compositeKey);
      await db.put(STORE_PLUGIN_BLOBS, row);
    },

    async delete(key: string): Promise<void> {
      const compositeKey = makeBlobCompositeKey(pluginId, key);
      const db = await openPluginDb();
      memoryBlobs.delete(compositeKey);
      if (!db) {
        return;
      }
      await db.delete(STORE_PLUGIN_BLOBS, compositeKey);
    },

    async list(): Promise<string[]> {
      const db = await openPluginDb();
      if (!db) {
        const keys: string[] = [];
        for (const row of memoryBlobs.values()) {
          if (row.pluginId === pluginId) keys.push(row.key);
        }
        return keys.sort();
      }
      try {
        const rows = await db.getAllFromIndex(
          STORE_PLUGIN_BLOBS,
          'pluginId',
          IDBKeyRange.only(pluginId)
        );
        return (rows || []).map((r) => r.key).sort();
      } catch {
        return [];
      }
    },

    async clear(): Promise<void> {
      await deleteAllPluginBlobs(pluginId);
    }
  };
}
