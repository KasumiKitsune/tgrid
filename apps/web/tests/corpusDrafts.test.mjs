import test from 'node:test';
import assert from 'node:assert/strict';
import { CorpusAudioCache } from '../src/corpus/audioCache.ts';
import {
  CorpusDraftManager,
  getCorpusUnsavedSummary,
  hasExternalFileConflict,
  mergeItemWithDraft
} from '../src/corpus/draftManager.ts';
import {
  CORPUS_AUDIO_EXTENSIONS,
  normalizeCorpusId,
  parseProjectFile,
  reconcileProjectWithScan,
  sanitizeFlatCorpusRelPath,
  serializeProjectFile
} from '../src/corpus/projectCodec.ts';
import {
  buildWebCorpusRootKey,
  closeRecoveryDatabase,
  computeCorpusDirFingerprint,
  deleteItemDraftRecovery,
  deleteProjectRecovery,
  enqueueProjectRecoveryOp,
  getRecoveryStorageStats,
  listRecoveryProjects,
  loadProjectRecovery,
  probeRecoveryStorage,
  saveItemDraftRecovery,
  saveProjectRecoveryMeta,
  shouldSkipRecovery
} from '../src/corpus/recoveryStore.ts';
import {
  buildCorpusZipFromEntries,
  buildTauriCorpusRootKey,
  createWebFallbackCorpusAdapter,
  createWebFsaCorpusAdapterFromHandle,
  disposeCorpusAdapter,
  openTauriCorpusAdapter,
  WEB_FSA_SCAN_PROBE_CONCURRENCY
} from '../src/corpus/workspaceAdapter.ts';
import {
  commitToTimeline,
  createHistoryTimeline,
  isTimelineDirty,
  produceTgMutation,
  setTimelineCursor
} from '../src/store/historyModel.ts';

function makeSampleTg(text = 'a') {
  return {
    name: '001_ba.TextGrid',
    xmin: 0,
    xmax: 1.0,
    tiers: [
      {
        kind: 'intervalTier',
        name: '字词',
        xmin: 0,
        xmax: 1.0,
        intervals: [{ xmin: 0, xmax: 1.0, text }],
        points: []
      }
    ]
  };
}

function makeFakeFile(name, contentBytes, webkitRelativePath = '', lastModified = 1700000000000) {
  const u8 =
    contentBytes instanceof Uint8Array
      ? contentBytes
      : new TextEncoder().encode(String(contentBytes));
  const f = new File([u8], name, { lastModified });
  if (webkitRelativePath) {
    Object.defineProperty(f, 'webkitRelativePath', {
      value: webkitRelativePath,
      configurable: true
    });
  }
  return f;
}

function createCaseSensitiveMockFsaDir(dirName, initialFiles, writable = true) {
  const files = new Map();
  for (const [name, content] of Object.entries(initialFiles)) {
    const u8 =
      content instanceof Uint8Array ? content.slice() : new TextEncoder().encode(String(content));
    files.set(name, { bytes: u8, lastModified: 1700000000000 });
  }

  function makeHandle(name) {
    return {
      kind: 'file',
      name,
      async getFile() {
        const entry = files.get(name);
        if (!entry) {
          throw new Error(`NotFoundError: ${name}`);
        }
        return new File([entry.bytes], name, { lastModified: entry.lastModified });
      },
      async createWritable() {
        let pending = new Uint8Array(0);
        return {
          async write(data) {
            if (data instanceof Uint8Array) {
              pending = data.slice();
            } else if (ArrayBuffer.isView(data)) {
              pending = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
            } else if (data instanceof ArrayBuffer) {
              pending = new Uint8Array(data).slice();
            } else {
              pending = new TextEncoder().encode(String(data));
            }
          },
          async close() {
            files.set(name, { bytes: pending, lastModified: Date.now() });
          },
          async abort() {}
        };
      }
    };
  }

  const dirHandle = {
    kind: 'directory',
    name: dirName,
    async queryPermission() {
      return writable ? 'granted' : 'denied';
    },
    async requestPermission() {
      return writable ? 'granted' : 'denied';
    },
    async *entries() {
      for (const name of files.keys()) {
        yield [name, makeHandle(name)];
      }
    },
    async getFileHandle(name, options) {
      if (name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
        throw new TypeError(`Invalid file name: ${name}`);
      }
      if (files.has(name)) {
        return makeHandle(name);
      }
      if (options?.create) {
        files.set(name, { bytes: new Uint8Array(0), lastModified: Date.now() });
        return makeHandle(name);
      }
      throw new Error(`NotFoundError: ${name}`);
    }
  };

  return { dirHandle, files };
}

function createInMemoryIdbEnv() {
  const databases = new Map();
  let openCount = 0;
  let closeCount = 0;

  class MockIDBKeyRange {
    constructor(onlyValue) {
      this._only = onlyValue;
    }
    static only(val) {
      return new MockIDBKeyRange(val);
    }
    matches(val) {
      return val === this._only;
    }
  }

  function makeAsyncReq(computeFn, tx) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
    tx._pending += 1;
    queueMicrotask(() => {
      if (tx._aborted) return;
      try {
        req.result = computeFn();
        if (typeof req.onsuccess === 'function') {
          req.onsuccess({ target: req });
        }
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === 'function') {
          req.onerror({ target: req });
        }
      } finally {
        tx._pending -= 1;
        tx._maybeComplete();
      }
    });
    return req;
  }

  function createObjectStoreFacade(storeMeta, tx) {
    return {
      put(val) {
        return makeAsyncReq(() => {
          const k = val[storeMeta.keyPath];
          storeMeta.records.set(k, structuredClone(val));
          return k;
        }, tx);
      },
      get(key) {
        return makeAsyncReq(() => {
          const v = storeMeta.records.get(key);
          return v === undefined ? undefined : structuredClone(v);
        }, tx);
      },
      delete(key) {
        return makeAsyncReq(() => {
          storeMeta.records.delete(key);
          return undefined;
        }, tx);
      },
      getAll() {
        return makeAsyncReq(() => {
          return Array.from(storeMeta.records.values()).map((v) => structuredClone(v));
        }, tx);
      },
      index(indexName) {
        const keyPath = storeMeta.indexes.get(indexName);
        if (!keyPath) throw new Error(`Index not found: ${indexName}`);
        return {
          getAll(range) {
            return makeAsyncReq(() => {
              const out = [];
              for (const v of storeMeta.records.values()) {
                if (!range || range.matches(v[keyPath])) {
                  out.push(structuredClone(v));
                }
              }
              return out;
            }, tx);
          },
          getAllKeys(range) {
            return makeAsyncReq(() => {
              const out = [];
              for (const [k, v] of storeMeta.records.entries()) {
                if (!range || range.matches(v[keyPath])) {
                  out.push(k);
                }
              }
              return out;
            }, tx);
          }
        };
      }
    };
  }

  const indexedDB = {
    open(name, version = 1) {
      openCount += 1;
      const req = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null
      };

      queueMicrotask(() => {
        let dbMeta = databases.get(name);
        const isUpgrade = !dbMeta || dbMeta.version < version;
        if (!dbMeta) {
          dbMeta = { version, stores: new Map() };
          databases.set(name, dbMeta);
        } else {
          dbMeta.version = version;
        }

        let closed = false;
        const db = {
          onversionchange: null,
          onclose: null,
          objectStoreNames: {
            contains(storeName) {
              return dbMeta.stores.has(storeName);
            }
          },
          createObjectStore(storeName, opts) {
            const storeMeta = {
              keyPath: opts?.keyPath ?? 'key',
              records: new Map(),
              indexes: new Map()
            };
            dbMeta.stores.set(storeName, storeMeta);
            return {
              createIndex(idxName, idxKeyPath) {
                storeMeta.indexes.set(idxName, idxKeyPath);
              }
            };
          },
          transaction(storeNames) {
            if (closed) {
              const err = new Error('InvalidStateError: Connection is closing');
              err.name = 'InvalidStateError';
              throw err;
            }
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            for (const s of names) {
              if (!dbMeta.stores.has(s)) {
                throw new Error(`NotFoundError: store ${s}`);
              }
            }
            const tx = {
              _pending: 0,
              _aborted: false,
              _completed: false,
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore(s) {
                if (!names.includes(s)) {
                  throw new Error(`Store ${s} not in transaction scope`);
                }
                return createObjectStoreFacade(dbMeta.stores.get(s), tx);
              },
              abort() {
                if (tx._completed || tx._aborted) return;
                tx._aborted = true;
                queueMicrotask(() => {
                  if (typeof tx.onabort === 'function') tx.onabort({});
                });
              },
              _maybeComplete() {
                if (tx._aborted || tx._completed || tx._pending > 0) return;
                setTimeout(() => {
                  if (tx._aborted || tx._completed || tx._pending > 0) return;
                  tx._completed = true;
                  if (typeof tx.oncomplete === 'function') tx.oncomplete({});
                }, 0);
              }
            };
            queueMicrotask(() => tx._maybeComplete());
            return tx;
          },
          close() {
            if (!closed) {
              closed = true;
              closeCount += 1;
            }
          }
        };

        req.result = db;
        if (isUpgrade && typeof req.onupgradeneeded === 'function') {
          req.onupgradeneeded({ target: req });
        }
        if (typeof req.onsuccess === 'function') {
          req.onsuccess({ target: req });
        }
      });

      return req;
    }
  };

  return {
    indexedDB,
    IDBKeyRange: MockIDBKeyRange,
    getStats() {
      return { openCount, closeCount };
    }
  };
}

test('draftManager: multi-item staging, isolation across projects, merge view, and cleanup', () => {
  const manager = new CorpusDraftManager();
  const tgA = makeSampleTg('pa');
  const tgB = makeSampleTg('ta');
  const tgOther = makeSampleTg('ka');

  manager.setDraft('proj_1', {
    itemId: '001_ba',
    tgRelPath: '001_ba.TextGrid',
    tg: tgA,
    format: 'longText',
    baseFingerprint: { size: 120, modifiedMs: 1000 },
    hadDiskTextGrid: true,
    ipaPreview: 'pa',
    statusOverride: 'done',
    noteOverride: '已复核',
    updatedAt: 1001
  });
  manager.setDraft('proj_1', {
    itemId: '002_da',
    tgRelPath: '002_da.TextGrid',
    tg: tgB,
    format: 'shortText',
    baseFingerprint: null,
    hadDiskTextGrid: false,
    ipaPreview: 'ta',
    updatedAt: 1002
  });
  manager.setDraft('proj_2', {
    itemId: '003_ga',
    tgRelPath: '003_ga.TextGrid',
    tg: tgOther,
    format: 'longText',
    baseFingerprint: null,
    hadDiskTextGrid: false,
    ipaPreview: 'ka',
    updatedAt: 1003
  });

  assert.equal(manager.getDirtyCount('proj_1'), 2);
  assert.equal(manager.getDirtyCount('proj_2'), 1);
  assert.deepEqual(manager.getUnsavedItemIds('proj_1'), ['001_ba', '002_da']);
  assert.equal(manager.isProjectDirty('proj_1'), true);
  assert.equal(manager.getDraft('proj_1', '001_ba')?.tg, tgA);

  // Merge view applies draft preview/status/note without mutating base record
  const baseItem = {
    id: '001_ba',
    audioRelPath: '001_ba.wav',
    tgRelPath: '001_ba.TextGrid',
    hasTextGrid: true,
    status: 'todo',
    duration: 1.0,
    label: '001_ba',
    ipaPreview: '',
    note: '',
    updatedAt: 500
  };
  const merged = mergeItemWithDraft(baseItem, manager.getDraft('proj_1', '001_ba'));
  assert.equal(merged.status, 'done');
  assert.equal(merged.ipaPreview, 'pa');
  assert.equal(merged.note, '已复核');
  assert.equal(merged.updatedAt, 1001);
  assert.equal(baseItem.status, 'todo');

  // Race protection: keep newer draft if user edited during async save
  const tgA2 = makeSampleTg('pa2');
  manager.setDraft('proj_1', {
    ...manager.getDraft('proj_1', '001_ba'),
    tg: tgA2,
    updatedAt: 2000
  });
  assert.equal(manager.clearDraftIfUnchanged('proj_1', '001_ba', tgA), false);
  assert.equal(manager.hasDraft('proj_1', '001_ba'), true);
  assert.equal(manager.clearDraftIfUnchanged('proj_1', '001_ba', tgA2, 2000), true);
  assert.equal(manager.hasDraft('proj_1', '001_ba'), false);
  assert.equal(manager.getDirtyCount('proj_1'), 1);

  manager.clearProject('proj_1');
  assert.equal(manager.getDirtyCount('proj_1'), 0);
  assert.equal(manager.isProjectDirty('proj_1'), false);
  assert.equal(manager.getDirtyCount('proj_2'), 1);
});

test('draftManager: undo back to history baseline clears staged draft automatically', () => {
  const manager = new CorpusDraftManager();
  const baseTg = makeSampleTg('原文本');
  let timeline = createHistoryTimeline('open', baseTg.name, {
    tg: baseTg,
    selection: null,
    hiddenTierIndices: [],
    playRange: null
  });
  assert.equal(isTimelineDirty(timeline), false);

  // User edits text -> timeline becomes dirty -> staged in draftManager
  const mutated = produceTgMutation(baseTg, (_draft, ctx) => {
    const tier = ctx.editTier(0);
    tier.intervals[0] = { ...tier.intervals[0], text: '新文本' };
  });
  timeline = commitToTimeline(
    timeline,
    {
      type: 'edit-interval-text',
      title: '编辑区间文本',
      icon: 'text'
    },
    {
      tg: mutated.nextTg,
      selection: null,
      hiddenTierIndices: [],
      playRange: null
    }
  );
  assert.equal(isTimelineDirty(timeline), true);

  const stillDirtyAfterEdit = manager.syncDraftWithDirtyState('proj_undo', '001_ba', {
    isTgDirty: isTimelineDirty(timeline),
    hasMetaOverride: false,
    draft: {
      itemId: '001_ba',
      tgRelPath: '001_ba.TextGrid',
      tg: mutated.nextTg,
      format: 'longText',
      baseFingerprint: { size: 100, modifiedMs: 5000 },
      hadDiskTextGrid: true,
      ipaPreview: '新文本',
      updatedAt: 5010
    }
  });
  assert.equal(stillDirtyAfterEdit, true);
  assert.equal(manager.getDirtyCount('proj_undo'), 1);

  // User presses Ctrl+Z back to baseline -> timeline clean -> draft auto-cleared
  timeline = setTimelineCursor(timeline, -1);
  assert.equal(isTimelineDirty(timeline), false);

  const stillDirtyAfterUndo = manager.syncDraftWithDirtyState('proj_undo', '001_ba', {
    isTgDirty: isTimelineDirty(timeline),
    hasMetaOverride: false
  });
  assert.equal(stillDirtyAfterUndo, false);
  assert.equal(manager.hasDraft('proj_undo', '001_ba'), false);
  assert.equal(manager.getDirtyCount('proj_undo'), 0);

  // If status/note metadata was still overridden despite TextGrid undo, draft remains staged
  manager.setDraft('proj_undo', {
    itemId: '001_ba',
    tgRelPath: '001_ba.TextGrid',
    tg: baseTg,
    format: 'longText',
    baseFingerprint: { size: 100, modifiedMs: 5000 },
    hadDiskTextGrid: true,
    ipaPreview: '原文本',
    statusOverride: 'doubt',
    updatedAt: 5020
  });
  const keptForMeta = manager.syncDraftWithDirtyState('proj_undo', '001_ba', {
    isTgDirty: false,
    hasMetaOverride: true
  });
  assert.equal(keptForMeta, true);
  assert.equal(manager.getDirtyCount('proj_undo'), 1);
});

test('recoveryStore: FNV-1a directory fingerprint prevents same-name folder and multi-speaker collisions', () => {
  const hashA = computeCorpusDirFingerprint('词表', ['001_ba.wav', '002_pa.wav', '001_ba.TextGrid']);
  const hashAReordered = computeCorpusDirFingerprint('词表', [
    '001_BA.TEXTGRID',
    '002_pa.WAV',
    '001_ba.wav',
    '001_ba.wav'
  ]);
  const hashB = computeCorpusDirFingerprint('词表', ['101_ma.wav', '102_na.wav']);
  const hashOtherDir = computeCorpusDirFingerprint('词表二', [
    '001_ba.wav',
    '002_pa.wav',
    '001_ba.TextGrid'
  ]);

  assert.match(hashA, /^[0-9a-f]{8}$/);
  assert.equal(hashA, hashAReordered);
  assert.notEqual(hashA, hashB);
  assert.notEqual(hashA, hashOtherDir);

  // Multi-speaker same-template folders (SpeakerA/词表 vs SpeakerB/词表) with different audio byte sizes must NOT collide
  const speakerAHash = computeCorpusDirFingerprint('词表', [
    { name: '001_ba.wav', sizeBytes: 84120 },
    { name: '002_pa.wav', sizeBytes: 91200 }
  ]);
  const speakerBHash = computeCorpusDirFingerprint('词表', [
    { name: '001_ba.wav', sizeBytes: 76400 },
    { name: '002_pa.wav', sizeBytes: 88320 }
  ]);
  assert.notEqual(speakerAHash, speakerBHash);

  const fsaKeyA = buildWebCorpusRootKey('web-fsa', '词表', ['001_ba.wav', '002_pa.wav']);
  const fsaKeyB = buildWebCorpusRootKey('web-fsa', '词表', ['101_ma.wav', '102_na.wav']);
  const fallbackKeyA = buildWebCorpusRootKey('web-fallback', '词表', ['001_ba.wav', '002_pa.wav']);

  assert.ok(fsaKeyA.startsWith('web-fsa:词表:'));
  assert.ok(fallbackKeyA.startsWith('web-fallback:词表:'));
  assert.notEqual(fsaKeyA, fsaKeyB);
  assert.notEqual(fsaKeyA, fallbackKeyA);
});

test('hasExternalFileConflict: detects external edits, creation, and deletion accurately', () => {
  const base = { size: 512, modifiedMs: 1700000000000 };

  assert.equal(
    hasExternalFileConflict(base, { exists: true, size: 512, modifiedMs: 1700000000000 }),
    false
  );
  assert.equal(
    hasExternalFileConflict(base, { exists: true, size: 640, modifiedMs: 1700000000000 }),
    true
  );
  assert.equal(
    hasExternalFileConflict(base, { exists: true, size: 512, modifiedMs: 1700000005000 }),
    true
  );
  assert.equal(
    hasExternalFileConflict(base, { exists: false, size: 0, modifiedMs: 0 }),
    true
  );
  assert.equal(
    hasExternalFileConflict(null, { exists: false, size: 0, modifiedMs: 0 }, false),
    false
  );
  assert.equal(
    hasExternalFileConflict(null, { exists: true, size: 256, modifiedMs: 1700000001000 }, false),
    true
  );
  assert.equal(
    hasExternalFileConflict(null, { exists: true, size: 256, modifiedMs: 1700000001000 }),
    true
  );
  assert.equal(hasExternalFileConflict(base, null), false);
});

test('recoveryStore: degrades silently when IndexedDB is unavailable and skips sample projects', async () => {
  assert.equal(shouldSkipRecovery('sample:dialect-demo'), true);
  assert.equal(shouldSkipRecovery('tauri:c:/corpus/demo'), false);

  const probe = await probeRecoveryStorage(true);
  assert.equal(probe.available, false);
  assert.equal(probe.degraded, true);

  const stats = await getRecoveryStorageStats();
  assert.equal(stats.degraded, true);
  assert.equal(stats.totalBytes, 0);
  assert.equal(stats.draftCount, 0);
  assert.equal(stats.snapshotCount, 0);
});

test('getCorpusUnsavedSummary: unifies unsaved count across staged items, active dirty item, index dirty, and readonly mode', () => {
  const twoDirty = getCorpusUnsavedSummary(
    {
      activeItemId: '003_听',
      writable: true,
      dirtyCount: 1,
      unsavedItemIds: ['001_东'],
      projectIndexDirty: false
    },
    true
  );
  assert.equal(twoDirty.unsavedCount, 2);
  assert.equal(twoDirty.hasPendingSave, true);
  assert.equal(twoDirty.hasAnyUnsaved, true);
  assert.equal(twoDirty.isCurrentUnsaved, true);
  assert.equal(twoDirty.otherUnsavedCount, 1);

  const deduped = getCorpusUnsavedSummary(
    {
      activeItemId: '003_听',
      writable: true,
      dirtyCount: 1,
      unsavedItemIds: ['003_听'],
      projectIndexDirty: false
    },
    true
  );
  assert.equal(deduped.unsavedCount, 1);
  assert.equal(deduped.otherUnsavedCount, 0);

  const indexOnly = getCorpusUnsavedSummary(
    {
      activeItemId: '003_听',
      writable: true,
      dirtyCount: 0,
      unsavedItemIds: [],
      projectIndexDirty: true
    },
    false
  );
  assert.equal(indexOnly.unsavedCount, 0);
  assert.equal(indexOnly.projectIndexDirty, true);
  assert.equal(indexOnly.hasPendingSave, true);
  assert.equal(indexOnly.hasAnyUnsaved, true);

  const readonlyPending = getCorpusUnsavedSummary(
    {
      activeItemId: '003_听',
      writable: false,
      dirtyCount: 3,
      unsavedItemIds: [],
      projectIndexDirty: false
    },
    false
  );
  assert.equal(readonlyPending.unsavedCount, 0);
  assert.equal(readonlyPending.hasPendingSave, false);
  assert.equal(readonlyPending.readonlyPendingCount, 3);
  assert.equal(readonlyPending.hasAnyUnsaved, true);
});

test('P0-1: sanitizeFlatCorpusRelPath, NFC normalizeCorpusId, parseProjectFile & adapter path security', async () => {
  // Valid flat filenames
  assert.equal(sanitizeFlatCorpusRelPath('001_ba.TextGrid', ['textgrid']), '001_ba.TextGrid');
  assert.equal(sanitizeFlatCorpusRelPath('001_ba.textgrid', ['.TextGrid']), '001_ba.textgrid');
  assert.equal(sanitizeFlatCorpusRelPath('001_ba.flac', CORPUS_AUDIO_EXTENSIONS), '001_ba.flac');
  assert.equal(
    sanitizeFlatCorpusRelPath('.tgrid-project.json', null, { allowProjectFile: true }),
    '.tgrid-project.json'
  );

  // Rejections: traversal, slashes, drive letters, leading dot, control chars, wrong extension
  assert.equal(sanitizeFlatCorpusRelPath('../001_ba.TextGrid', ['textgrid']), null);
  assert.equal(sanitizeFlatCorpusRelPath('sub/001_ba.TextGrid', ['textgrid']), null);
  assert.equal(sanitizeFlatCorpusRelPath('sub\\001_ba.TextGrid', ['textgrid']), null);
  assert.equal(sanitizeFlatCorpusRelPath('C:001_ba.TextGrid', ['textgrid']), null);
  assert.equal(sanitizeFlatCorpusRelPath('C:\\corpus\\001_ba.TextGrid', ['textgrid']), null);
  assert.equal(sanitizeFlatCorpusRelPath('.hidden.TextGrid', ['textgrid']), null);
  assert.equal(sanitizeFlatCorpusRelPath('.tgrid-project.json', ['textgrid']), null);
  assert.equal(sanitizeFlatCorpusRelPath('.tgrid-project.json'), null);
  assert.equal(sanitizeFlatCorpusRelPath('001_ba.TextGrid\n', ['textgrid']), null);
  assert.equal(sanitizeFlatCorpusRelPath('001\x00ba.TextGrid', ['textgrid']), null);
  assert.equal(sanitizeFlatCorpusRelPath('important.docx', ['textgrid']), null);
  assert.equal(sanitizeFlatCorpusRelPath('payload.sh', CORPUS_AUDIO_EXTENSIONS), null);

  // macOS NFD vs NFC stem normalization
  const nfdStem = '001_cafe\u0301.wav';
  const nfcStem = '001_caf\u00e9.TextGrid';
  assert.equal(normalizeCorpusId(nfdStem), normalizeCorpusId(nfcStem));
  assert.equal(normalizeCorpusId('\u1100\u1161.wav'), normalizeCorpusId('가.TextGrid'));

  // Malicious .tgrid-project.json sanitization
  const maliciousJson = new TextEncoder().encode(
    JSON.stringify({
      schemaVersion: 1,
      projectName: 'test',
      updatedAt: '2026-01-01T00:00:00Z',
      tierTemplate: [{ name: '字词', kind: 'intervalTier' }],
      activeItemId: '../../etc/passwd',
      items: {
        '001_ba': {
          audioRelPath: '../../secret.wav',
          tgRelPath: '../overwrite_me.txt',
          status: 'done',
          duration: 1.2
        },
        '../../evil_key': {
          audioRelPath: 'evil.wav',
          tgRelPath: 'evil.TextGrid',
          status: 'done',
          duration: 1.0
        }
      }
    })
  );
  const parsedProj = parseProjectFile(maliciousJson);
  assert.ok(parsedProj);
  assert.equal(parsedProj.activeItemId, null);
  assert.equal(parsedProj.items['../../evil_key'], undefined);
  assert.equal(parsedProj.items['001_ba'].audioRelPath, '');
  assert.equal(parsedProj.items['001_ba'].tgRelPath, '');

  const reconciled = reconcileProjectWithScan(
    {
      dirPath: '/corpus',
      dirName: 'corpus',
      audioFiles: [{ relPath: '001_ba.wav', stem: '001_ba', duration: 1.2, sizeBytes: 1000, modifiedMs: 1 }],
      textGridFiles: [],
      hasProjectFile: true,
      projectFileRelPath: '.tgrid-project.json',
      wordListFiles: []
    },
    parsedProj
  );
  assert.equal(reconciled.items.length, 1);
  assert.equal(reconciled.items[0].tgRelPath, '001_ba.TextGrid');

  // Tauri adapter double interception + ZIP export poison filtering
  const writtenPaths = [];
  const mockBridge = {
    async writeNativeFileAtomic(path) {
      writtenPaths.push(path);
      return true;
    },
    async readNativeFileIfExists() {
      return null;
    },
    async buildZipStore(entries) {
      for (const e of entries) {
        if (e.name.includes('..') || e.name.includes('/') || e.name.includes('\\')) {
          throw new Error(`Unsafe ZIP entry: ${e.name}`);
        }
      }
      return new Uint8Array([80, 75, 5, 6]);
    }
  };
  const tauriAdapter = await openTauriCorpusAdapter(mockBridge, '/home/user/corpus', {
    platform: 'linux'
  });
  try {
    assert.equal(tauriAdapter.resolveNativePath('../outside.TextGrid'), null);
    assert.equal(tauriAdapter.resolveNativePath('sub/nested.TextGrid'), null);
    assert.equal(tauriAdapter.resolveNativePath('important.docx'), null);
    assert.equal(
      tauriAdapter.resolveNativePath('001_ba.TextGrid'),
      '/home/user/corpus/001_ba.TextGrid'
    );
    await assert.rejects(() =>
      tauriAdapter.writeFile('../outside.TextGrid', new Uint8Array([1]))
    );
    await assert.rejects(() =>
      tauriAdapter.writeFile('important.docx', new Uint8Array([1]))
    );
    assert.equal(writtenPaths.length, 0);

    const zipRes = await buildCorpusZipFromEntries(mockBridge, [
      { relPath: '../poison.TextGrid', bytes: new Uint8Array([1]) },
      { relPath: '001_ba.TextGrid', bytes: new Uint8Array([2, 3]) },
      { relPath: '.tgrid-project.json', bytes: serializeProjectFile({
        projectId: 'p1',
        rootKey: 'k1',
        projectName: 'corpus',
        writable: false,
        defaultSaveFormat: 'longText',
        tierTemplate: [{ name: '字词', kind: 'intervalTier' }],
        items: reconciled.items,
        itemMap: reconciled.itemMap,
        activeItemId: '001_ba',
        filter: { query: '', status: 'all' },
        options: reconciled.options,
        sidebarOpen: true,
        sidebarWidth: 272,
        dirtyCount: 1,
        unsavedItemIds: ['001_ba'],
        projectIndexDirty: false,
        recoveryDegraded: false,
        pendingRecoveryCount: 0,
        loadSeq: 0,
        saveStatus: 'idle'
      }) }
    ]);
    assert.equal(zipRes.fileCount, 2);
  } finally {
    disposeCorpusAdapter(tauriAdapter.projectId);
  }
});

test('P0-2: createWebFallbackCorpusAdapter drills down only for single corpus subdirectory and never clobbers multi-speaker folders', async () => {
  // Single corpus subdirectory under wrapper folder -> safe 1-level drill-down
  const singleSubFiles = [
    makeFakeFile('README.txt', 'notes', 'ExportWrapper/README.txt'),
    makeFakeFile('001.wav', 'WAV_SPEAKER_A', 'ExportWrapper/SpeakerA/001.wav'),
    makeFakeFile('001.TextGrid', 'TG_SPEAKER_A', 'ExportWrapper/SpeakerA/001.TextGrid')
  ];
  const singleAdapter = createWebFallbackCorpusAdapter(singleSubFiles);
  assert.ok(singleAdapter);
  try {
    assert.equal(singleAdapter.projectName, 'SpeakerA');
    const scan = await singleAdapter.scan();
    assert.equal(scan.audioFiles.length, 1);
    assert.equal(scan.audioFiles[0].relPath, '001.wav');
    const readBytes = await singleAdapter.readFile('001.wav');
    assert.equal(new TextDecoder().decode(readBytes), 'WAV_SPEAKER_A');
  } finally {
    disposeCorpusAdapter(singleAdapter.projectId);
  }

  // Multi-subdirectory with colliding filenames -> must NEVER flatten by file.name and overwrite SpeakerA with SpeakerB
  const multiSubFiles = [
    makeFakeFile('001.wav', 'SPEAKER_A_AUDIO', 'MultiCorpus/SpeakerA/001.wav'),
    makeFakeFile('001.wav', 'SPEAKER_B_AUDIO', 'MultiCorpus/SpeakerB/001.wav')
  ];
  const multiAdapter = createWebFallbackCorpusAdapter(multiSubFiles);
  assert.ok(multiAdapter);
  try {
    const scan = await multiAdapter.scan();
    assert.equal(scan.audioFiles.length, 0);
    assert.equal(scan.textGridFiles.length, 0);
  } finally {
    disposeCorpusAdapter(multiAdapter.projectId);
  }
});

test('P0-3: Linux case-sensitive WebFsa handles, Tauri rootKey case handling, and unified audio priority', async () => {
  // 1. WebFsaCorpusAdapter exact handle priority on Linux case-sensitive FS
  const { dirHandle, files } = createCaseSensitiveMockFsaDir('linux_corpus', {
    '001.TextGrid': 'UPPER_CONTENT',
    '001.textgrid': 'lower_content',
    '001.wav': new Uint8Array(64)
  });
  const fsaAdapter = await createWebFsaCorpusAdapterFromHandle(dirHandle);
  assert.ok(fsaAdapter);
  try {
    await fsaAdapter.scan();
    const lowerRead = new TextDecoder().decode(await fsaAdapter.readFile('001.textgrid'));
    const upperRead = new TextDecoder().decode(await fsaAdapter.readFile('001.TextGrid'));
    assert.equal(lowerRead, 'lower_content');
    assert.equal(upperRead, 'UPPER_CONTENT');

    // Writing 001.textgrid must update ONLY 001.textgrid and leave 001.TextGrid untouched
    await fsaAdapter.writeFile('001.textgrid', new TextEncoder().encode('updated_lower'));
    assert.equal(new TextDecoder().decode(files.get('001.textgrid').bytes), 'updated_lower');
    assert.equal(new TextDecoder().decode(files.get('001.TextGrid').bytes), 'UPPER_CONTENT');

    // Path traversal / arbitrary file overwrite blocked at FSA handle layer too
    await assert.rejects(() =>
      fsaAdapter.writeFile('../escape.TextGrid', new Uint8Array([1]))
    );
    await assert.rejects(() =>
      fsaAdapter.writeFile('notes.txt', new Uint8Array([1]))
    );
  } finally {
    disposeCorpusAdapter(fsaAdapter.projectId);
  }

  // 2. Tauri rootKey: lowercase on Windows/macOS, case-sensitive on Linux
  assert.equal(
    buildTauriCorpusRootKey('/home/alice/Corpus', 'linux'),
    'tauri:/home/alice/Corpus'
  );
  assert.notEqual(
    buildTauriCorpusRootKey('/home/alice/Corpus', 'linux'),
    buildTauriCorpusRootKey('/home/alice/corpus', 'linux')
  );
  assert.equal(
    buildTauriCorpusRootKey('/Users/Alice/Corpus', 'darwin'),
    buildTauriCorpusRootKey('/users/alice/corpus', 'darwin')
  );
  assert.equal(
    buildTauriCorpusRootKey('C:\\Users\\Alice\\Corpus', 'linux'),
    'tauri:c:/users/alice/corpus'
  );

  // 3. Unified audio priority wav > flac > mp3 > m4a > ogg > aac > opus + case-collision warnings
  const priorityPairs = [
    ['wav', 'flac'],
    ['flac', 'mp3'],
    ['mp3', 'm4a'],
    ['m4a', 'ogg'],
    ['ogg', 'aac'],
    ['aac', 'opus']
  ];
  for (const [higher, lower] of priorityPairs) {
    const rec = reconcileProjectWithScan(
      {
        dirPath: '/p',
        dirName: 'p',
        audioFiles: [
          { relPath: `001.${lower}`, stem: '001', duration: null, sizeBytes: 100, modifiedMs: 1 },
          { relPath: `001.${higher}`, stem: '001', duration: null, sizeBytes: 100, modifiedMs: 1 }
        ],
        textGridFiles: [],
        hasProjectFile: false,
        projectFileRelPath: '.tgrid-project.json',
        wordListFiles: []
      },
      null
    );
    assert.equal(rec.items.length, 1);
    assert.equal(rec.items[0].audioRelPath, `001.${higher}`);
  }

  const caseCollisionScan = reconcileProjectWithScan(
    {
      dirPath: '/linux',
      dirName: 'linux',
      audioFiles: [
        { relPath: '001_ba.wav', stem: '001_ba', duration: null, sizeBytes: 100, modifiedMs: 1 },
        { relPath: '001_BA.wav', stem: '001_BA', duration: null, sizeBytes: 100, modifiedMs: 1 }
      ],
      textGridFiles: [
        { relPath: '001_ba.textgrid', stem: '001_ba', sizeBytes: 50, modifiedMs: 1 },
        { relPath: '001_ba.TextGrid', stem: '001_ba', sizeBytes: 50, modifiedMs: 1 }
      ],
      hasProjectFile: false,
      projectFileRelPath: '.tgrid-project.json',
      wordListFiles: []
    },
    null
  );
  assert.ok(caseCollisionScan.warnings.length >= 2);
});

test('P0-5: WebFSA & WebFallback rootKey ignores newly saved .TextGrid files and distinguishes audio sizes', async () => {
  // WebFsa: saving 001.TextGrid and reopening produces identical rootKey
  const { dirHandle: fsaDirBefore } = createCaseSensitiveMockFsaDir('词表', {
    '001_ba.wav': new Uint8Array(1024),
    '002_pa.wav': new Uint8Array(2048)
  });
  const adapterBefore = await createWebFsaCorpusAdapterFromHandle(fsaDirBefore);
  await adapterBefore.scan();
  const keyBeforeSave = adapterBefore.rootKey;
  disposeCorpusAdapter(adapterBefore.projectId);

  const { dirHandle: fsaDirAfter } = createCaseSensitiveMockFsaDir('词表', {
    '001_ba.wav': new Uint8Array(1024),
    '002_pa.wav': new Uint8Array(2048),
    '001_ba.TextGrid': 'File type = "ooTextFile"\n',
    '.tgrid-project.json': '{}'
  });
  const adapterAfter = await createWebFsaCorpusAdapterFromHandle(fsaDirAfter);
  await adapterAfter.scan();
  assert.equal(adapterAfter.rootKey, keyBeforeSave);
  disposeCorpusAdapter(adapterAfter.projectId);

  // SpeakerB with same filenames & folder name '词表' but different WAV byte sizes gets distinct rootKey
  const { dirHandle: fsaSpeakerB } = createCaseSensitiveMockFsaDir('词表', {
    '001_ba.wav': new Uint8Array(1536),
    '002_pa.wav': new Uint8Array(2048)
  });
  const adapterSpeakerB = await createWebFsaCorpusAdapterFromHandle(fsaSpeakerB);
  await adapterSpeakerB.scan();
  assert.notEqual(adapterSpeakerB.rootKey, keyBeforeSave);
  disposeCorpusAdapter(adapterSpeakerB.projectId);

  // WebFallback: same guarantee (no drift when .TextGrid appears, distinct across speakers)
  const fbBefore = createWebFallbackCorpusAdapter([
    makeFakeFile('001_ba.wav', new Uint8Array(1024), '词表/001_ba.wav'),
    makeFakeFile('002_pa.wav', new Uint8Array(2048), '词表/002_pa.wav')
  ]);
  const fbAfter = createWebFallbackCorpusAdapter([
    makeFakeFile('001_ba.wav', new Uint8Array(1024), '词表/001_ba.wav'),
    makeFakeFile('002_pa.wav', new Uint8Array(2048), '词表/002_pa.wav'),
    makeFakeFile('001_ba.TextGrid', 'tg', '词表/001_ba.TextGrid')
  ]);
  const fbSpeakerB = createWebFallbackCorpusAdapter([
    makeFakeFile('001_ba.wav', new Uint8Array(4096), '词表/001_ba.wav'),
    makeFakeFile('002_pa.wav', new Uint8Array(2048), '词表/002_pa.wav')
  ]);
  try {
    assert.equal(fbBefore.rootKey, fbAfter.rootKey);
    assert.notEqual(fbBefore.rootKey, fbSpeakerB.rootKey);
  } finally {
    disposeCorpusAdapter(fbBefore.projectId);
    disposeCorpusAdapter(fbAfter.projectId);
    disposeCorpusAdapter(fbSpeakerB.projectId);
  }
});

test('P1-1 & P1-2: recoveryStore singleton IDB connection, per-project serial queue, and single-item Ctrl+S metaDelta cleanup', async (t) => {
  const env = createInMemoryIdbEnv();
  const prevIdb = globalThis.indexedDB;
  const prevKeyRange = globalThis.IDBKeyRange;
  globalThis.indexedDB = env.indexedDB;
  globalThis.IDBKeyRange = env.IDBKeyRange;

  t.after(() => {
    closeRecoveryDatabase();
    if (prevIdb === undefined) {
      delete globalThis.indexedDB;
    } else {
      globalThis.indexedDB = prevIdb;
    }
    if (prevKeyRange === undefined) {
      delete globalThis.IDBKeyRange;
    } else {
      globalThis.IDBKeyRange = prevKeyRange;
    }
  });

  const probe = await probeRecoveryStorage(true);
  assert.equal(probe.available, true);
  assert.equal(probe.degraded, false);

  const projectKey = 'tauri:/corpus/speaker_01';

  // 1. Race protection: fire-and-forget saveItemDraftRecovery + saveProjectRecoveryMeta
  // immediately followed by deleteProjectRecovery must NOT resurrect recovery records
  const unawaitedSave1 = saveItemDraftRecovery(
    {
      projectKey,
      itemId: '001_ba',
      tgRelPath: '001_ba.TextGrid',
      tg: makeSampleTg('pa'),
      format: 'longText',
      baseFingerprint: null,
      hadDiskTextGrid: false,
      ipaPreview: 'pa',
      statusOverride: 'done',
      updatedAt: 1000
    },
    {
      projectName: 'speaker_01',
      mode: 'tauri',
      nativeDirPath: '/corpus/speaker_01',
      metaDelta: {
        activeItemId: '001_ba',
        itemMeta: { '001_ba': { status: 'done', ipaPreview: 'pa' } }
      }
    }
  );
  const unawaitedMeta = saveProjectRecoveryMeta({
    projectKey,
    projectName: 'speaker_01',
    mode: 'tauri',
    draftCount: 1,
    metaDelta: {
      activeItemId: '001_ba',
      itemMeta: { '001_ba': { status: 'done', ipaPreview: 'pa' } }
    }
  });
  await deleteProjectRecovery(projectKey);
  await Promise.all([unawaitedSave1, unawaitedMeta]);

  const afterDiscard = await loadProjectRecovery(projectKey);
  assert.equal(afterDiscard, null);

  // 2. P1-2: Ctrl+S single-item save deletes itemId from proj.metaDelta.itemMeta
  // and drops projStore completely when no drafts or effective metaDelta remain
  void saveItemDraftRecovery(
    {
      projectKey,
      itemId: '001_ba',
      tgRelPath: '001_ba.TextGrid',
      tg: makeSampleTg('pa'),
      format: 'longText',
      baseFingerprint: null,
      hadDiskTextGrid: false,
      ipaPreview: 'pa',
      statusOverride: 'done',
      updatedAt: 2000
    },
    {
      projectName: 'speaker_01',
      mode: 'tauri',
      nativeDirPath: '/corpus/speaker_01',
      metaDelta: {
        activeItemId: '001_ba',
        itemMeta: {
          '001_ba': { status: 'done', ipaPreview: 'pa', updatedAt: 2000 }
        }
      }
    }
  );
  await deleteItemDraftRecovery(projectKey, '001_ba');

  const afterSingleSave = await loadProjectRecovery(projectKey);
  assert.equal(afterSingleSave, null);
  assert.equal((await listRecoveryProjects()).length, 0);

  // 3. When 2 items have itemMeta changes and only 1 is saved, the other item's metaDelta remains intact
  await saveItemDraftRecovery(
    {
      projectKey,
      itemId: '001_ba',
      tgRelPath: '001_ba.TextGrid',
      tg: makeSampleTg('pa'),
      format: 'longText',
      baseFingerprint: null,
      hadDiskTextGrid: false,
      ipaPreview: 'pa',
      updatedAt: 3000
    },
    {
      projectName: 'speaker_01',
      mode: 'tauri',
      metaDelta: {
        activeItemId: '001_ba',
        itemMeta: {
          '001_ba': { status: 'done', ipaPreview: 'pa' },
          '002_da': { status: 'doubt', note: '待复核' }
        }
      }
    }
  );
  await deleteItemDraftRecovery(projectKey, '001_ba');
  const partialBundle = await loadProjectRecovery(projectKey);
  assert.ok(partialBundle?.project);
  assert.equal(partialBundle.drafts.length, 0);
  assert.equal(partialBundle.project.metaDelta?.itemMeta?.['001_ba'], undefined);
  assert.equal(partialBundle.project.metaDelta?.itemMeta?.['002_da']?.status, 'doubt');

  await deleteProjectRecovery(projectKey);

  // 4. Healthy singleton IDB connection was reused across all operations (opened only once, never closed prematurely)
  const idbStats = env.getStats();
  assert.equal(idbStats.openCount, 1);
  assert.equal(idbStats.closeCount, 0);

  // Custom op ordering check via enqueueProjectRecoveryOp
  const order = [];
  const p1 = enqueueProjectRecoveryOp(projectKey, async () => {
    await new Promise((r) => setTimeout(r, 10));
    order.push('first');
  });
  const p2 = enqueueProjectRecoveryOp(projectKey, async () => {
    order.push('second');
  });
  await Promise.all([p1, p2]);
  assert.deepEqual(order, ['first', 'second']);
});

test('audioCache: protects active itemId from LRU eviction during preload or batch scans', () => {
  const evicted = [];
  const cache = new CorpusAudioCache(2, (sessionId, entry) => {
    evicted.push({ sessionId, itemId: entry.itemId });
  });

  const makeInput = (sessionId) => ({
    buffer: /** @type {any} */ ({ duration: 1.0, sampleRate: 16000 }),
    mono: new Float32Array(16),
    analysis: /** @type {any} */ ({ sessionId })
  });

  cache.set('proj_1', '001_active', makeInput(101));
  cache.setActiveItem('proj_1', '001_active');
  assert.equal(cache.getActiveItem('proj_1'), '001_active');

  cache.set('proj_1', '002_next', makeInput(102));
  // Touch 002_next so 001_active is at the head (oldest) of the Map
  cache.get('proj_1', '002_next');

  // Inserting 003_preload exceeds capacity=2 -> must evict 002_next and protect 001_active
  cache.set('proj_1', '003_preload', makeInput(103));
  assert.equal(cache.has('proj_1', '001_active'), true);
  assert.equal(cache.has('proj_1', '002_next'), false);
  assert.equal(cache.has('proj_1', '003_preload'), true);
  assert.deepEqual(evicted, [{ sessionId: 102, itemId: '002_next' }]);

  // Unpinning allows normal LRU eviction again
  cache.setActiveItem('proj_1', null);
  cache.get('proj_1', '003_preload');
  cache.set('proj_1', '004_other', makeInput(104));
  assert.equal(cache.has('proj_1', '001_active'), false);
  assert.equal(cache.has('proj_1', '004_other'), true);
});

function makeValidWavHeaderBytes(durationSec = 1.0, sampleRate = 16000) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = Math.round(durationSec * byteRate);
  const buf = new ArrayBuffer(44);
  const view = new DataView(buf);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  return { headerBytes: new Uint8Array(buf), totalSize: 44 + dataSize };
}

test('WebFsaCorpusAdapter: single-pass scan, bounded parallel probing, deterministic order, and per-file error resilience', async () => {
  const totalAudio = WEB_FSA_SCAN_PROBE_CONCURRENCY * 2 + 6;
  const entries = [];
  // Intentionally yield audio files in reverse order so out-of-order completion must still sort deterministically
  for (let i = totalAudio; i >= 1; i--) {
    const idx = String(i).padStart(3, '0');
    const name = `${idx}_item.wav`;
    const { headerBytes, totalSize } = makeValidWavHeaderBytes(0.5 + (i % 4) * 0.25);
    entries.push({
      name,
      headerBytes,
      totalSize,
      lastModified: 1700000000000 + i,
      // Vary delay so earlier items finish later than subsequent items
      delayMs: 2 + (i % 5) * 2,
      failGetFile: i === 3,
      failHeaderRead: i === 5
    });
  }

  let entriesCalls = 0;
  let totalGetFileCalls = 0;
  let inFlight = 0;
  let peakInFlight = 0;
  const getFileCallsByName = new Map();

  const dirHandle = {
    kind: 'directory',
    name: 'parallel_corpus',
    async queryPermission() {
      return 'granted';
    },
    async *entries() {
      entriesCalls++;
      // Mix in TextGrid and word list files in non-sorted order
      yield ['002_item.TextGrid', { kind: 'file', name: '002_item.TextGrid', async getFile() { throw new Error('unexpected'); } }];
      yield ['z_words.csv', { kind: 'file', name: 'z_words.csv', async getFile() { throw new Error('unexpected'); } }];
      yield ['a_words.tsv', { kind: 'file', name: 'a_words.tsv', async getFile() { throw new Error('unexpected'); } }];
      yield ['001_item.TextGrid', { kind: 'file', name: '001_item.TextGrid', async getFile() { throw new Error('unexpected'); } }];

      for (const entry of entries) {
        yield [
          entry.name,
          {
            kind: 'file',
            name: entry.name,
            async getFile() {
              totalGetFileCalls++;
              getFileCallsByName.set(entry.name, (getFileCallsByName.get(entry.name) ?? 0) + 1);
              inFlight++;
              if (inFlight > peakInFlight) peakInFlight = inFlight;
              try {
                await new Promise((r) => setTimeout(r, entry.delayMs));
                if (entry.failGetFile) {
                  throw new Error(`simulated getFile failure for ${entry.name}`);
                }
                return {
                  name: entry.name,
                  size: entry.totalSize,
                  lastModified: entry.lastModified,
                  slice(start = 0, end = entry.headerBytes.byteLength) {
                    return {
                      async arrayBuffer() {
                        inFlight++;
                        if (inFlight > peakInFlight) peakInFlight = inFlight;
                        try {
                          await new Promise((r) => setTimeout(r, entry.delayMs));
                          if (entry.failHeaderRead) {
                            throw new Error(`simulated header read failure for ${entry.name}`);
                          }
                          const sliceEnd = Math.min(end, entry.headerBytes.byteLength);
                          return entry.headerBytes.slice(start, sliceEnd).buffer;
                        } finally {
                          inFlight--;
                        }
                      }
                    };
                  }
                };
              } finally {
                inFlight--;
              }
            }
          }
        ];
      }
    },
    async getFileHandle() {
      throw new Error('not expected');
    }
  };

  const adapter = await createWebFsaCorpusAdapterFromHandle(dirHandle);
  assert.ok(adapter);
  // Creating the adapter must NOT scan the directory or call getFile()
  assert.equal(entriesCalls, 0);
  assert.equal(totalGetFileCalls, 0);

  try {
    const scan = await adapter.scan();

    // Single directory enumeration pass and exactly one getFile() per audio file
    assert.equal(entriesCalls, 1);
    assert.equal(totalGetFileCalls, totalAudio);
    for (const entry of entries) {
      assert.equal(getFileCallsByName.get(entry.name), 1, `expected 1 getFile() call for ${entry.name}`);
    }

    // Parallel execution occurred (fails if serial loop is reintroduced) and stayed within cap
    assert.ok(peakInFlight > 1, `expected parallel probing (peakInFlight > 1), got ${peakInFlight}`);
    assert.ok(
      peakInFlight <= WEB_FSA_SCAN_PROBE_CONCURRENCY,
      `expected peakInFlight (${peakInFlight}) <= ${WEB_FSA_SCAN_PROBE_CONCURRENCY}`
    );

    // Deterministic sorting regardless of yield / completion order
    assert.equal(scan.audioFiles.length, totalAudio);
    for (let i = 1; i < scan.audioFiles.length; i++) {
      assert.ok(scan.audioFiles[i - 1].relPath < scan.audioFiles[i].relPath);
    }
    assert.deepEqual(
      scan.textGridFiles.map((f) => f.relPath),
      ['001_item.TextGrid', '002_item.TextGrid']
    );
    assert.deepEqual(scan.wordListFiles, ['a_words.tsv', 'z_words.csv']);

    // Per-file error resilience: failed getFile() and failed header read stay isolated
    const item1 = scan.audioFiles.find((f) => f.relPath === '001_item.wav');
    assert.ok(item1);
    assert.equal(item1.duration, 0.75);
    assert.equal(item1.modifiedMs, 1700000000001);

    const item3 = scan.audioFiles.find((f) => f.relPath === '003_item.wav');
    assert.ok(item3);
    assert.equal(item3.sizeBytes, 0);
    assert.equal(item3.modifiedMs, 0);
    assert.equal(item3.duration, null);

    const item5 = scan.audioFiles.find((f) => f.relPath === '005_item.wav');
    assert.ok(item5);
    assert.ok(item5.sizeBytes > 0);
    assert.equal(item5.duration, null);

    // Final rootKey matches buildWebCorpusRootKey over the scanned audio files
    const expectedRootKey = buildWebCorpusRootKey(
      'web-fsa',
      'parallel_corpus',
      scan.audioFiles.map((f) => ({ name: f.relPath, sizeBytes: f.sizeBytes }))
    );
    assert.equal(adapter.rootKey, expectedRootKey);
  } finally {
    disposeCorpusAdapter(adapter.projectId);
  }
});

test('WebFsaCorpusAdapter: preserves 200-WAV header probe cap when wavCount > 200', async () => {
  const wavCount = 205;
  const { headerBytes, totalSize } = makeValidWavHeaderBytes(1.0);
  let headerReads = 0;

  const dirHandle = {
    kind: 'directory',
    name: 'large_corpus_205',
    async queryPermission() {
      return 'granted';
    },
    async *entries() {
      for (let i = 1; i <= wavCount; i++) {
        const name = `${String(i).padStart(3, '0')}.wav`;
        yield [
          name,
          {
            kind: 'file',
            name,
            async getFile() {
              return {
                name,
                size: totalSize,
                lastModified: 1700000000000 + i,
                slice() {
                  return {
                    async arrayBuffer() {
                      headerReads++;
                      return headerBytes.buffer;
                    }
                  };
                }
              };
            }
          }
        ];
      }
    },
    async getFileHandle() {
      throw new Error('not expected');
    }
  };

  const adapter = await createWebFsaCorpusAdapterFromHandle(dirHandle);
  assert.ok(adapter);
  try {
    const scan = await adapter.scan();
    assert.equal(scan.audioFiles.length, wavCount);
    assert.equal(headerReads, 0);
    assert.ok(scan.audioFiles.every((f) => f.duration === null && f.sizeBytes === totalSize));
  } finally {
    disposeCorpusAdapter(adapter.projectId);
  }
});
