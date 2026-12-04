import { openDB, type DBSchema, type IDBPDatabase, type OpenDBCallbacks } from 'idb';

export type { DBSchema, IDBPDatabase, OpenDBCallbacks, StoreNames } from 'idb';

interface CachedDBEntry {
  version: number;
  promise: Promise<IDBPDatabase<unknown> | null>;
}

const dbCache = new Map<string, CachedDBEntry>();
const resolvedDbCache = new Map<string, IDBPDatabase<unknown>>();
let boundIndexedDbFactory: IDBFactory | undefined =
  typeof indexedDB !== 'undefined' ? indexedDB : undefined;

function hasNativeIdbClasses(): boolean {
  return (
    typeof IDBRequest !== 'undefined' &&
    typeof IDBDatabase !== 'undefined' &&
    typeof IDBTransaction !== 'undefined' &&
    typeof IDBObjectStore !== 'undefined' &&
    typeof IDBIndex !== 'undefined'
  );
}

function safeCloseDb(db: { close(): void } | null | undefined): void {
  if (!db) return;
  try {
    db.close();
  } catch {
    // ignore close errors
  }
}

function syncFactoryBinding(): void {
  const currentFactory = typeof indexedDB !== 'undefined' ? indexedDB : undefined;
  if (currentFactory !== boundIndexedDbFactory) {
    resetSharedDBCache();
    boundIndexedDbFactory = currentFactory;
  }
}

function evictEntry(name: string, targetEntry: CachedDBEntry): void {
  if (dbCache.get(name) === targetEntry) {
    dbCache.delete(name);
    resolvedDbCache.delete(name);
  }
}

/**
 * Lightweight IDBPDatabase-compatible adapter for minimal Node.js test mocks
 * that supply `globalThis.indexedDB` without native DOM `IDB*` classes or `addEventListener`.
 */
function promisifyMockReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function wrapMockIndex(rawIdx: IDBIndex) {
  return {
    get: (q: IDBValidKey | IDBKeyRange) => promisifyMockReq(rawIdx.get(q)),
    getAll: (q?: IDBValidKey | IDBKeyRange | null, count?: number) =>
      promisifyMockReq(rawIdx.getAll(q, count)),
    getAllKeys: (q?: IDBValidKey | IDBKeyRange | null, count?: number) =>
      promisifyMockReq(rawIdx.getAllKeys(q, count))
  };
}

function wrapMockStore(rawStore: IDBObjectStore) {
  return {
    get: (q: IDBValidKey | IDBKeyRange) => promisifyMockReq(rawStore.get(q)),
    getAll: (q?: IDBValidKey | IDBKeyRange | null, count?: number) =>
      promisifyMockReq(rawStore.getAll(q, count)),
    getAllKeys: (q?: IDBValidKey | IDBKeyRange | null, count?: number) =>
      promisifyMockReq(rawStore.getAllKeys(q, count)),
    put: (v: unknown, k?: IDBValidKey) =>
      promisifyMockReq(k !== undefined ? rawStore.put(v, k) : rawStore.put(v)),
    delete: (k: IDBValidKey | IDBKeyRange) => promisifyMockReq(rawStore.delete(k)),
    clear: () => promisifyMockReq(rawStore.clear()),
    index: (idxName: string) => wrapMockIndex(rawStore.index(idxName))
  };
}

function wrapMockDb<Schema extends DBSchema>(rawDb: IDBDatabase): IDBPDatabase<Schema> {
  const transaction = (storeNames: string | string[], mode: IDBTransactionMode = 'readonly') => {
    const rawTx = rawDb.transaction(storeNames, mode);
    const done = new Promise<void>((resolve, reject) => {
      rawTx.oncomplete = () => resolve();
      rawTx.onerror = () => reject(rawTx.error ?? new Error('IndexedDB transaction failed'));
      rawTx.onabort = () => reject(rawTx.error ?? new Error('IndexedDB transaction aborted'));
    });
    // Prevent Node unhandledRejection when caller handles an earlier op rejection
    done.catch(() => {});
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    const objectStore = (storeName: string) => wrapMockStore(rawTx.objectStore(storeName));
    return {
      mode,
      done,
      abort: () => rawTx.abort(),
      objectStore,
      get store() {
        return names.length === 1 ? objectStore(names[0]) : undefined;
      }
    };
  };

  const runSingle = async <T>(
    storeName: string,
    mode: IDBTransactionMode,
    fn: (store: ReturnType<typeof wrapMockStore>) => Promise<T>
  ): Promise<T> => {
    const tx = transaction(storeName, mode);
    const [res] = await Promise.all([
      fn(tx.objectStore(storeName)),
      mode === 'readwrite' ? tx.done : Promise.resolve()
    ]);
    return res;
  };

  return {
    objectStoreNames: rawDb.objectStoreNames,
    createObjectStore: rawDb.createObjectStore.bind(rawDb),
    close: () => rawDb.close(),
    transaction,
    get: (s: string, q: IDBValidKey | IDBKeyRange) => runSingle(s, 'readonly', (st) => st.get(q)),
    getAll: (s: string, q?: IDBValidKey | IDBKeyRange | null, c?: number) =>
      runSingle(s, 'readonly', (st) => st.getAll(q, c)),
    getAllKeys: (s: string, q?: IDBValidKey | IDBKeyRange | null, c?: number) =>
      runSingle(s, 'readonly', (st) => st.getAllKeys(q, c)),
    getAllFromIndex: (s: string, idx: string, q?: IDBValidKey | IDBKeyRange | null, c?: number) =>
      runSingle(s, 'readonly', (st) => st.index(idx).getAll(q, c)),
    getAllKeysFromIndex: (
      s: string,
      idx: string,
      q?: IDBValidKey | IDBKeyRange | null,
      c?: number
    ) => runSingle(s, 'readonly', (st) => st.index(idx).getAllKeys(q, c)),
    put: (s: string, v: unknown, k?: IDBValidKey) =>
      runSingle(s, 'readwrite', (st) => st.put(v, k)),
    delete: (s: string, k: IDBValidKey | IDBKeyRange) =>
      runSingle(s, 'readwrite', (st) => st.delete(k)),
    clear: (s: string) => runSingle(s, 'readwrite', (st) => st.clear())
  } as unknown as IDBPDatabase<Schema>;
}

function openCompatMockDB<Schema extends DBSchema>(
  name: string,
  version: number,
  callbacks: OpenDBCallbacks<Schema>
): Promise<IDBPDatabase<Schema> | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBPDatabase<Schema> | null) => {
      if (settled) return;
      settled = true;
      resolve(db);
    };
    try {
      const req = indexedDB.open(name, version);
      req.onupgradeneeded = (event) => {
        const ev = event as IDBVersionChangeEvent;
        callbacks.upgrade?.(
          wrapMockDb<Schema>(req.result),
          ev?.oldVersion ?? 0,
          ev?.newVersion ?? version,
          undefined as never,
          ev
        );
      };
      req.onsuccess = () => {
        const rawDb = req.result;
        const wrapped = wrapMockDb<Schema>(rawDb);
        rawDb.onversionchange = (event) => {
          callbacks.blocking?.(event?.oldVersion ?? version, event?.newVersion ?? null, event);
        };
        if ('onclose' in rawDb) {
          rawDb.onclose = () => {
            callbacks.terminated?.();
          };
        }
        finish(wrapped);
      };
      req.onerror = () => finish(null);
      req.onblocked = (event) => {
        const ev = event as IDBVersionChangeEvent;
        callbacks.blocked?.(ev?.oldVersion ?? version, ev?.newVersion ?? version, ev);
        finish(null);
      };
    } catch {
      finish(null);
    }
  });
}

/**
 * Returns a shared, singleton `idb` database connection cached by database name.
 * Gracefully resolves to `null` when `indexedDB` is unavailable, blocked, or restricted
 * (e.g. Node.js tests, `file://` sandbox, private browsing), and automatically evicts
 * cached connections on error, `blocking`, or `terminated`.
 */
export function getSharedDB<Schema extends DBSchema = DBSchema>(
  name: string,
  version: number,
  callbacks?: OpenDBCallbacks<Schema>
): Promise<IDBPDatabase<Schema> | null> {
  syncFactoryBinding();
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }

  const cached = dbCache.get(name);
  if (cached && cached.version === version) {
    return cached.promise as unknown as Promise<IDBPDatabase<Schema> | null>;
  }
  if (cached) {
    closeSharedDB(name);
  }

  const entry: CachedDBEntry = {
    version,
    promise: Promise.resolve(null)
  };
  dbCache.set(name, entry);

  const openTask = (async (): Promise<IDBPDatabase<unknown> | null> => {
    let blockedResolve: ((val: null) => void) | null = null;
    const blockedPromise = new Promise<null>((resolve) => {
      blockedResolve = resolve;
    });

    const wrappedCallbacks: OpenDBCallbacks<Schema> = {
      upgrade(db, oldVersion, newVersion, tx, event) {
        callbacks?.upgrade?.(db, oldVersion, newVersion, tx, event);
      },
      blocked(currentVersion, blockedVersion, event) {
        evictEntry(name, entry);
        callbacks?.blocked?.(currentVersion, blockedVersion, event);
        blockedResolve?.(null);
      },
      blocking(currentVersion, blockedVersion, event) {
        callbacks?.blocking?.(currentVersion, blockedVersion, event);
        closeSharedDB(name);
      },
      terminated() {
        evictEntry(name, entry);
        callbacks?.terminated?.();
      }
    };

    try {
      let db: IDBPDatabase<Schema> | null;
      if (hasNativeIdbClasses()) {
        const nativePromise = openDB<Schema>(name, version, wrappedCallbacks);
        nativePromise.then(
          (lateDb) => {
            if (dbCache.get(name) !== entry) {
              safeCloseDb(lateDb);
            }
          },
          () => {
            // suppress unhandled rejection if blockedPromise resolved first
          }
        );
        db = await Promise.race([nativePromise, blockedPromise]);
      } else {
        db = await openCompatMockDB<Schema>(name, version, wrappedCallbacks);
      }

      if (!db) {
        evictEntry(name, entry);
        return null;
      }

      if (dbCache.get(name) !== entry) {
        safeCloseDb(db);
        return null;
      }

      const stored = db as unknown as IDBPDatabase<unknown>;
      resolvedDbCache.set(name, stored);
      return stored;
    } catch {
      evictEntry(name, entry);
      return null;
    }
  })();

  entry.promise = openTask;
  return openTask as unknown as Promise<IDBPDatabase<Schema> | null>;
}

/**
 * Checks whether a resolved shared connection is currently cached for `name`.
 */
export function hasSharedDBConnection(name: string): boolean {
  syncFactoryBinding();
  return resolvedDbCache.has(name);
}

/**
 * Synchronously closes and evicts a single shared database connection from the cache.
 */
export function closeSharedDB(name: string): void {
  dbCache.delete(name);
  const resolved = resolvedDbCache.get(name);
  if (resolved) {
    resolvedDbCache.delete(name);
    safeCloseDb(resolved);
  }
}

/**
 * Synchronously closes and evicts all cached shared database connections.
 */
export function resetSharedDBCache(): void {
  dbCache.clear();
  for (const db of resolvedDbCache.values()) {
    safeCloseDb(db);
  }
  resolvedDbCache.clear();
}
