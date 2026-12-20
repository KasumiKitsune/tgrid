import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from 'zustand/vanilla';
import {
  applyCorpusItemMetaPatches,
  CORPUS_BATCH_CONCURRENCY,
  createThrottledUpdater,
  PerPathWriteQueue,
  runBoundedPool
} from '../src/corpus/asyncPool.ts';
import {
  createWebFallbackCorpusAdapter,
  createWebFsaCorpusAdapterFromHandle,
  disposeCorpusAdapter,
  openTauriCorpusAdapter
} from '../src/corpus/workspaceAdapter.ts';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('PerPathWriteQueue: distinct paths execute concurrently, same/case-alias/NFC-NFD paths serialize strictly, errors isolate, and map cleans up', async () => {
  const queue = new PerPathWriteQueue();
  let inFlight = 0;
  let peakInFlight = 0;

  // 1. Distinct paths run concurrently
  await Promise.all(
    ['a.TextGrid', 'b.TextGrid', 'c.TextGrid', 'd.TextGrid'].map((path) =>
      queue.enqueue(path, async () => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await sleep(15);
        inFlight -= 1;
      })
    )
  );
  assert.ok(peakInFlight >= 2, `expected concurrent distinct-path execution, got peak=${peakInFlight}`);
  assert.equal(queue.activeQueueCount, 0, 'queue map should clean up settled distinct-path entries');

  // 2. Identical path, case-insensitive alias, and NFC/NFD alias strictly serialize in FIFO order
  const events = [];
  let samePathInFlight = 0;
  let samePathPeak = 0;

  const p1 = queue.enqueue('001_cafe\u0301.TextGrid', async () => {
    samePathInFlight += 1;
    samePathPeak = Math.max(samePathPeak, samePathInFlight);
    events.push('start-1');
    await sleep(20);
    events.push('end-1');
    samePathInFlight -= 1;
    return 'one';
  });
  const p2 = queue.enqueue('001_caf\u00e9.textgrid', async () => {
    samePathInFlight += 1;
    samePathPeak = Math.max(samePathPeak, samePathInFlight);
    events.push('start-2');
    await sleep(5);
    events.push('end-2');
    samePathInFlight -= 1;
    throw new Error('simulated write error');
  });
  const p3 = queue.enqueue('001_CAF\u00c9.TextGrid', async () => {
    samePathInFlight += 1;
    samePathPeak = Math.max(samePathPeak, samePathInFlight);
    events.push('start-3');
    await sleep(5);
    events.push('end-3');
    samePathInFlight -= 1;
    return 'three';
  });

  assert.equal(await p1, 'one');
  await assert.rejects(() => p2, /simulated write error/);
  assert.equal(await p3, 'three');

  assert.equal(samePathPeak, 1, 'same-path/alias writes must never overlap');
  assert.deepEqual(events, ['start-1', 'end-1', 'start-2', 'end-2', 'start-3', 'end-3']);
  assert.equal(queue.activeQueueCount, 0, 'queue map should be empty after all promises settle');
});

test('runBoundedPool: enforces concurrency limit, preserves result order, and aborts early on cancellation or permission failure', async () => {
  const items = Array.from({ length: 40 }, (_, i) => i);
  let inFlight = 0;
  let peakInFlight = 0;

  const { results, aborted, completedCount } = await runBoundedPool(
    items,
    async (item) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await sleep(2 + ((items.length - item) % 4) * 2);
      inFlight -= 1;
      return item * 10;
    },
    { concurrency: 6 }
  );

  assert.equal(aborted, false);
  assert.equal(completedCount, 40);
  assert.ok(peakInFlight > 1 && peakInFlight <= 6, `expected 1 < peak <= 6, got ${peakInFlight}`);
  assert.deepEqual(
    results,
    items.map((i) => i * 10)
  );

  // Early abort via control.abort() (e.g., permission-denied)
  const started = [];
  const abortRes = await runBoundedPool(
    Array.from({ length: 50 }, (_, i) => i),
    async (item, _idx, control) => {
      started.push(item);
      await sleep(5);
      if (item === 2) {
        control.abort();
        return 'permission-denied';
      }
      return 'saved';
    },
    { concurrency: 4 }
  );
  assert.equal(abortRes.aborted, true);
  assert.ok(started.length < 20, `expected early stop after abort, started ${started.length} items`);

  // External cancellation via shouldAbort()
  let cancelled = false;
  let externalStarted = 0;
  const cancelRes = await runBoundedPool(
    Array.from({ length: 50 }, (_, i) => i),
    async (item) => {
      externalStarted += 1;
      await sleep(5);
      if (item === 3) cancelled = true;
      return item;
    },
    { concurrency: 4, shouldAbort: () => cancelled }
  );
  assert.equal(cancelRes.aborted, true);
  assert.ok(externalStarted < 20, `expected early stop on shouldAbort, started ${externalStarted}`);
});

test('createThrottledUpdater: coalesces rapid updates, delivers final value on flush, and suppresses pending on cancel', async () => {
  const emitted = [];
  const updater = createThrottledUpdater((val) => emitted.push(val), 40);

  for (let i = 1; i <= 500; i++) {
    updater.push(i);
  }
  // Leading edge emits immediately (1), remaining 499 are coalesced into pending
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0], 1);

  updater.flush();
  assert.deepEqual(emitted, [1, 500]);

  // Cancel prevents pending timer from firing
  updater.push(501);
  updater.cancel();
  await sleep(60);
  assert.deepEqual(emitted, [1, 500]);
});

test('TauriCorpusAdapter: concurrent writes on distinct paths, serial writes on same path, and bounded parallel deterministic exportModifiedZip', async () => {
  const disk = new Map();
  let writeInFlight = 0;
  let writePeak = 0;
  let readInFlight = 0;
  let readPeak = 0;
  const samePathEvents = [];

  const mockBridge = {
    async writeNativeFileAtomic(fullPath, bytes) {
      writeInFlight += 1;
      writePeak = Math.max(writePeak, writeInFlight);
      const isSame = fullPath.toLowerCase().endsWith('/same.textgrid');
      const tag = new TextDecoder().decode(bytes);
      if (isSame) samePathEvents.push(`start:${tag}`);
      // First write on same path sleeps longer to prove second write waits for it
      await sleep(tag === 'v1' ? 20 : 8);
      disk.set(fullPath, bytes.slice());
      if (isSame) samePathEvents.push(`end:${tag}`);
      writeInFlight -= 1;
      return true;
    },
    async readNativeFileIfExists(fullPath) {
      readInFlight += 1;
      readPeak = Math.max(readPeak, readInFlight);
      const name = fullPath.split('/').pop() || '';
      const num = parseInt(name, 10) || 0;
      await sleep(2 + ((30 - (num % 30)) % 5) * 2);
      readInFlight -= 1;
      return disk.get(fullPath) ?? null;
    },
    async buildZipStore(entries) {
      return new TextEncoder().encode(entries.map((e) => e.name).join('\n'));
    }
  };

  const adapter = await openTauriCorpusAdapter(mockBridge, '/corpus/demo', { platform: 'linux' });
  assert.ok(adapter);
  try {
    // Concurrent writes across distinct paths
    const distinctPaths = Array.from({ length: 24 }, (_, i) => `${String(24 - i).padStart(3, '0')}.TextGrid`);
    await Promise.all(
      distinctPaths.map((p) => adapter.writeFile(p, new TextEncoder().encode(`content:${p}`)))
    );
    assert.ok(writePeak >= 4, `expected concurrent distinct Tauri writes, got peak=${writePeak}`);

    // Serialized writes on same path & case-insensitive alias
    await Promise.all([
      adapter.writeFile('same.TextGrid', new TextEncoder().encode('v1')),
      adapter.writeFile('SAME.textgrid', new TextEncoder().encode('v2'))
    ]);
    assert.deepEqual(samePathEvents, ['start:v1', 'end:v1', 'start:v2', 'end:v2']);

    // Bounded parallel exportModifiedZip with deterministic sorted ordering
    const zip = await adapter.exportModifiedZip(mockBridge);
    assert.ok(readPeak > 1, `expected parallel ZIP reads (peak > 1), got ${readPeak}`);
    assert.ok(
      readPeak <= CORPUS_BATCH_CONCURRENCY,
      `expected ZIP read peak (${readPeak}) <= ${CORPUS_BATCH_CONCURRENCY}`
    );
    const entryNames = new TextDecoder().decode(zip.bytes).split('\n');
    const sortedCopy = [...entryNames].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    assert.deepEqual(entryNames, sortedCopy, 'ZIP entries must be deterministically ordered');
  } finally {
    disposeCorpusAdapter(adapter.projectId);
  }
});

test('WebFsaCorpusAdapter: concurrent writes across distinct paths and strict serialization on same/case-alias path', async () => {
  const files = new Map();
  let inFlight = 0;
  let peakInFlight = 0;
  const sameEvents = [];

  function makeHandle(name) {
    return {
      kind: 'file',
      name,
      async getFile() {
        const bytes = files.get(name) ?? new Uint8Array(0);
        return new File([bytes], name, { lastModified: Date.now() });
      },
      async createWritable() {
        let pending = new Uint8Array(0);
        return {
          async write(data) {
            pending = data instanceof Uint8Array ? data.slice() : new Uint8Array(data);
          },
          async close() {
            inFlight += 1;
            peakInFlight = Math.max(peakInFlight, inFlight);
            const tag = new TextDecoder().decode(pending);
            if (name.toLowerCase() === 'same.textgrid') sameEvents.push(`start:${tag}`);
            await sleep(tag === 'first' ? 20 : 8);
            files.set(name, pending);
            if (name.toLowerCase() === 'same.textgrid') sameEvents.push(`end:${tag}`);
            inFlight -= 1;
          },
          async abort() {}
        };
      }
    };
  }

  const dirHandle = {
    kind: 'directory',
    name: 'fsa_parallel',
    async queryPermission() {
      return 'granted';
    },
    async *entries() {
      for (const name of files.keys()) yield [name, makeHandle(name)];
    },
    async getFileHandle(name, opts) {
      if (files.has(name)) return makeHandle(name);
      if (opts?.create) {
        files.set(name, new Uint8Array(0));
        return makeHandle(name);
      }
      throw new Error(`NotFound: ${name}`);
    }
  };

  const adapter = await createWebFsaCorpusAdapterFromHandle(dirHandle);
  assert.ok(adapter);
  try {
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        adapter.writeFile(`${String(i + 1).padStart(3, '0')}.TextGrid`, new TextEncoder().encode(`d${i}`))
      )
    );
    assert.ok(peakInFlight >= 2, `expected concurrent WebFSA writes, got peak=${peakInFlight}`);

    await Promise.all([
      adapter.writeFile('same.TextGrid', new TextEncoder().encode('first')),
      adapter.writeFile('same.textgrid', new TextEncoder().encode('second'))
    ]);
    assert.deepEqual(sameEvents, ['start:first', 'end:first', 'start:second', 'end:second']);
  } finally {
    disposeCorpusAdapter(adapter.projectId);
  }
});

test('WebFallbackCorpusAdapter: concurrent writes across distinct paths and serial writes on same path', async (t) => {
  let inFlight = 0;
  let peakInFlight = 0;
  const sameEvents = [];
  const storeRecords = new Map();

  // Minimal async IDB mock that introduces delay on put() to observe concurrency
  const prevIdb = globalThis.indexedDB;
  const prevKeyRange = globalThis.IDBKeyRange;
  class MockKeyRange {
    constructor(val) { this._val = val; }
    static only(val) { return new MockKeyRange(val); }
  }
  globalThis.IDBKeyRange = MockKeyRange;
  globalThis.indexedDB = {
    open(_name, version = 1) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        const db = {
          version,
          onversionchange: null,
          onclose: null,
          objectStoreNames: { contains: () => true },
          createObjectStore() { return { createIndex() {} }; },
          transaction() {
            const tx = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore() {
                return {
                  put(val) {
                    const r = { result: val.key, error: null, onsuccess: null, onerror: null };
                    inFlight += 1;
                    peakInFlight = Math.max(peakInFlight, inFlight);
                    const tag = new TextDecoder().decode(val.bytes);
                    const isSame = val.relPath.toLowerCase() === 'same.textgrid';
                    if (isSame) sameEvents.push(`start:${tag}`);
                    setTimeout(() => {
                      storeRecords.set(val.key, val);
                      if (isSame) sameEvents.push(`end:${tag}`);
                      inFlight -= 1;
                      r.onsuccess?.({ target: r });
                      tx.oncomplete?.({});
                    }, tag === 'fb1' ? 20 : 8);
                    return r;
                  }
                };
              }
            };
            return tx;
          },
          close() {}
        };
        req.result = db;
        req.onsuccess?.({ target: req });
      });
      return req;
    }
  };

  t.after(() => {
    if (prevIdb === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = prevIdb;
    if (prevKeyRange === undefined) delete globalThis.IDBKeyRange;
    else globalThis.IDBKeyRange = prevKeyRange;
  });

  const dummyFile = new File([new Uint8Array(16)], '001.wav');
  const adapter = createWebFallbackCorpusAdapter([dummyFile], 'fallback_parallel');
  assert.ok(adapter);
  try {
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        adapter.writeFile(`${String(i + 1).padStart(3, '0')}.TextGrid`, new TextEncoder().encode(`f${i}`))
      )
    );
    assert.ok(peakInFlight >= 2, `expected concurrent WebFallback writes, got peak=${peakInFlight}`);

    await Promise.all([
      adapter.writeFile('same.TextGrid', new TextEncoder().encode('fb1')),
      adapter.writeFile('SAME.textgrid', new TextEncoder().encode('fb2'))
    ]);
    assert.deepEqual(sameEvents, ['start:fb1', 'end:fb1', 'start:fb2', 'end:fb2']);
  } finally {
    disposeCorpusAdapter(adapter.projectId);
  }
});

test('applyCorpusItemMetaPatches: commits 500 patches in a single Zustand store notification and O(N) pass', () => {
  const count = 500;
  const items = [];
  const itemMap = {};
  for (let i = 0; i < count; i++) {
    const id = `item_${String(i).padStart(4, '0')}`;
    const rec = {
      id,
      audioRelPath: `${id}.wav`,
      tgRelPath: `${id}.TextGrid`,
      hasTextGrid: false,
      status: 'todo',
      duration: 1.0,
      label: id,
      ipaPreview: '',
      note: '',
      updatedAt: 0
    };
    items.push(rec);
    itemMap[id] = rec;
  }

  const store = createStore((set) => ({
    items,
    itemMap,
    batchUpdate(patches) {
      set((s) => {
        const updated = applyCorpusItemMetaPatches(s.items, s.itemMap, patches);
        return updated ? { items: updated.items, itemMap: updated.itemMap } : s;
      });
    }
  }));

  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });

  try {
    const patches = items.map((it, idx) => ({
      itemId: it.id,
      patch: { hasTextGrid: true, ipaPreview: `ipa_${idx}`, updatedAt: 1000 + idx }
    }));
    store.getState().batchUpdate(patches);

    assert.equal(notifications, 1, 'batched metadata commit should fire exactly 1 Zustand notification');
    const st = store.getState();
    assert.equal(st.items.length, count);
    assert.equal(st.itemMap['item_0000'].ipaPreview, 'ipa_0');
    assert.equal(st.itemMap['item_0499'].ipaPreview, 'ipa_499');
    assert.equal(st.items[499].hasTextGrid, true);

    // Unknown itemIds or empty patch list should be a no-op (no extra notification)
    store.getState().batchUpdate([{ itemId: 'nonexistent', patch: { ipaPreview: 'x' } }]);
    assert.equal(notifications, 1);
  } finally {
    unsub();
  }
});
