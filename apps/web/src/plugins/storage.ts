import type { LocalPluginRecord, PluginBlobStorage, PluginHostPrefs } from './types';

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

function openPluginDb(): Promise<IDBDatabase | null> {
  if (idbAvailability === false) return Promise.resolve(null);
  if (typeof indexedDB === 'undefined') {
    idbAvailability = false;
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(PLUGIN_IDB_NAME, PLUGIN_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_LOCAL_PLUGINS)) {
          db.createObjectStore(STORE_LOCAL_PLUGINS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_PLUGIN_BLOBS)) {
          const blobStore = db.createObjectStore(STORE_PLUGIN_BLOBS, { keyPath: 'compositeKey' });
          blobStore.createIndex('pluginId', 'pluginId', { unique: false });
        }
      };
      req.onsuccess = () => {
        idbAvailability = true;
        resolve(req.result);
      };
      req.onerror = () => {
        idbAvailability = false;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      idbAvailability = false;
      resolve(null);
    }
  });
}

export async function probePluginIndexedDb(): Promise<boolean> {
  const db = await openPluginDb();
  if (!db) return false;
  try {
    db.close();
  } catch {
    // ignore
  }
  return true;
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
  return new Promise((resolve) => {
    let settled = false;
    const finish = (rows: LocalPluginRecord[]) => {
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
      const tx = db.transaction(STORE_LOCAL_PLUGINS, 'readonly');
      const req = tx.objectStore(STORE_LOCAL_PLUGINS).getAll();
      let resultRows: LocalPluginRecord[] = [];
      req.onsuccess = () => {
        resultRows = Array.isArray(req.result) ? (req.result as LocalPluginRecord[]) : [];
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
      const tx = db.transaction(STORE_LOCAL_PLUGINS, 'readwrite');
      tx.objectStore(STORE_LOCAL_PLUGINS).put(record);
      tx.oncomplete = () => finish();
      tx.onerror = () => finish(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => finish(tx.error ?? new Error('IndexedDB transaction aborted'));
    } catch (err) {
      finish(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export async function deleteLocalPluginRecord(pluginId: string): Promise<void> {
  const db = await openPluginDb();
  if (!db) {
    memoryLocalPlugins.delete(pluginId);
    return;
  }
  memoryLocalPlugins.delete(pluginId);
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
      const tx = db.transaction(STORE_LOCAL_PLUGINS, 'readwrite');
      tx.objectStore(STORE_LOCAL_PLUGINS).delete(pluginId);
      tx.oncomplete = () => finish();
      tx.onerror = () => finish(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => finish(tx.error ?? new Error('IndexedDB transaction aborted'));
    } catch (err) {
      finish(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function makeBlobCompositeKey(pluginId: string, key: string): string {
  return `${pluginId}::${key}`;
}

export async function deleteAllPluginBlobs(pluginId: string): Promise<void> {
  const db = await openPluginDb();
  if (!db) {
    for (const [k, row] of memoryBlobs.entries()) {
      if (row.pluginId === pluginId) {
        memoryBlobs.delete(k);
      }
    }
    return;
  }
  for (const [k, row] of memoryBlobs.entries()) {
    if (row.pluginId === pluginId) {
      memoryBlobs.delete(k);
    }
  }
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
      const tx = db.transaction(STORE_PLUGIN_BLOBS, 'readwrite');
      const store = tx.objectStore(STORE_PLUGIN_BLOBS);
      const req = store.index('pluginId').getAllKeys(IDBKeyRange.only(pluginId));
      req.onsuccess = () => {
        const keys = (req.result as IDBValidKey[]) || [];
        for (const k of keys) {
          store.delete(k);
        }
      };
      tx.oncomplete = () => finish();
      tx.onerror = () => finish(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => finish(tx.error ?? new Error('IndexedDB transaction aborted'));
    } catch (err) {
      finish(err instanceof Error ? err : new Error(String(err)));
    }
  });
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
      return new Promise((resolve) => {
        let settled = false;
        const finish = (value: Uint8Array | null) => {
          if (settled) return;
          settled = true;
          try {
            db.close();
          } catch {
            // ignore
          }
          resolve(value);
        };
        try {
          const tx = db.transaction(STORE_PLUGIN_BLOBS, 'readonly');
          const req = tx.objectStore(STORE_PLUGIN_BLOBS).get(compositeKey);
          let resultBytes: Uint8Array | null = null;
          req.onsuccess = () => {
            const row = req.result as StoredBlobRow | undefined;
            if (row && row.data) {
              resultBytes =
                row.data instanceof Uint8Array
                  ? row.data.slice()
                  : new Uint8Array(row.data as ArrayBufferLike);
            }
          };
          req.onerror = () => finish(null);
          tx.oncomplete = () => finish(resultBytes);
          tx.onerror = () => finish(null);
          tx.onabort = () => finish(null);
        } catch {
          finish(null);
        }
      });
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
          const tx = db.transaction(STORE_PLUGIN_BLOBS, 'readwrite');
          tx.objectStore(STORE_PLUGIN_BLOBS).put(row);
          tx.oncomplete = () => finish();
          tx.onerror = () => finish(tx.error ?? new Error('IndexedDB transaction failed'));
          tx.onabort = () => finish(tx.error ?? new Error('IndexedDB transaction aborted'));
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      });
    },

    async delete(key: string): Promise<void> {
      const compositeKey = makeBlobCompositeKey(pluginId, key);
      const db = await openPluginDb();
      if (!db) {
        memoryBlobs.delete(compositeKey);
        return;
      }
      memoryBlobs.delete(compositeKey);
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
          const tx = db.transaction(STORE_PLUGIN_BLOBS, 'readwrite');
          tx.objectStore(STORE_PLUGIN_BLOBS).delete(compositeKey);
          tx.oncomplete = () => finish();
          tx.onerror = () => finish(tx.error ?? new Error('IndexedDB transaction failed'));
          tx.onabort = () => finish(tx.error ?? new Error('IndexedDB transaction aborted'));
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      });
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
      return new Promise((resolve) => {
        let settled = false;
        const finish = (keys: string[]) => {
          if (settled) return;
          settled = true;
          try {
            db.close();
          } catch {
            // ignore
          }
          resolve(keys);
        };
        try {
          const tx = db.transaction(STORE_PLUGIN_BLOBS, 'readonly');
          const req = tx.objectStore(STORE_PLUGIN_BLOBS).index('pluginId').getAll(IDBKeyRange.only(pluginId));
          let resultKeys: string[] = [];
          req.onsuccess = () => {
            const rows = (req.result as StoredBlobRow[]) || [];
            resultKeys = rows.map((r) => r.key).sort();
          };
          req.onerror = () => finish([]);
          tx.oncomplete = () => finish(resultKeys);
          tx.onerror = () => finish([]);
          tx.onabort = () => finish([]);
        } catch {
          finish([]);
        }
      });
    },

    async clear(): Promise<void> {
      await deleteAllPluginBlobs(pluginId);
    }
  };
}
