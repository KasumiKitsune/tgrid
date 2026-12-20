import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const wasmPath = path.resolve(__dirname, '../src/wasm-pkg/tg_wasm_bg.wasm');
const wasmJsPath = path.resolve(__dirname, '../src/wasm-pkg/tg_wasm.js');
const vadWeightsPath = path.resolve(__dirname, '../../../crates/tg-core/src/nn/weights/tgrid-vad-1.0.tgnn');
const hasBuiltWasm = existsSync(wasmPath) && existsSync(wasmJsPath);
const wasmSkipReason = hasBuiltWasm ? false : 'tg-wasm pkg not built in desktop-only CI';
const wasmDataUrl = hasBuiltWasm
  ? `data:application/wasm;base64,${readFileSync(wasmPath).toString('base64')}`
  : 'data:application/wasm;base64,';

const VIRTUAL_MODULES = {
  'virtual:tg-wasm-url': `export default ${JSON.stringify(wasmDataUrl)};`,
  'virtual:stub-model-store': `export function setModelBridgeHooks() {}`
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('tg_wasm_bg.wasm?url')) {
      return { url: 'virtual:tg-wasm-url', shortCircuit: true };
    }
    if (specifier.endsWith('/plugins/modelStore') || specifier.endsWith('/plugins/modelStore.ts')) {
      return { url: 'virtual:stub-model-store', shortCircuit: true };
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
    if (url in VIRTUAL_MODULES) {
      return {
        format: 'module',
        source: VIRTUAL_MODULES[url],
        shortCircuit: true
      };
    }
    return nextLoad(url, context);
  }
});

const webBridgeMod = hasBuiltWasm ? await import('../src/bridge/WebWasmBridge.ts') : null;
const executorMod = hasBuiltWasm ? await import('../src/bridge/wasmExecutor.ts') : null;
const WebWasmBridge = webBridgeMod?.WebWasmBridge ?? null;
const executeWasmRpc = executorMod?.executeWasmRpc ?? null;

/**
 * In-process mock Web Worker that routes RPC requests through `executeWasmRpc`
 * asynchronously, records all request/response Transferable lists, enforces
 * real ArrayBuffer detachment semantics via `structuredClone(..., { transfer })`,
 * and supports simulating crashes (`triggerCrash`) and pausing responses.
 */
class MockRpcWorker {
  constructor() {
    this.onmessage = null;
    this.onerror = null;
    this.onmessageerror = null;
    this.terminated = false;
    this.paused = false;
    this.postedRequests = [];
    this.responseTransfers = [];
  }

  postMessage(msg, transfer = []) {
    if (this.terminated) return;
    // Enforce browser structuredClone + transfer detachment semantics on the caller side
    const clonedReq = structuredClone(msg, { transfer });
    this.postedRequests.push({ method: clonedReq.method, transferCount: transfer.length });

    if (this.paused) {
      return;
    }

    queueMicrotask(async () => {
      if (this.terminated) return;
      try {
        const { result, transfer: resTransfer = [] } = await executeWasmRpc(
          clonedReq.method,
          clonedReq.args
        );
        if (this.terminated) return;
        this.responseTransfers.push({
          method: clonedReq.method,
          transferCount: resTransfer.length
        });
        const response = structuredClone(
          { id: clonedReq.id, ok: true, result },
          { transfer: resTransfer }
        );
        this.onmessage?.({ data: response });
      } catch (err) {
        if (this.terminated) return;
        const message = err instanceof Error ? err.message : String(err);
        this.onmessage?.({ data: { id: clonedReq.id, ok: false, error: message } });
      }
    });
  }

  triggerCrash(message = 'simulated worker OOM') {
    this.onerror?.({ message });
  }

  terminate() {
    this.terminated = true;
  }
}

test('WebWasmBridge routes RPC calls through Worker with Transferable binary outputs and non-detached inputs', { skip: wasmSkipReason }, async () => {
  const mockWorker = new MockRpcWorker();
  const bridge = new WebWasmBridge({ createWorker: () => mockWorker });

  const info = await bridge.getEngineInfo();
  assert.equal(bridge.executionMode, 'worker');
  assert.equal(bridge.pendingRpcCount, 0);
  assert.ok(typeof info.version === 'string' && info.version.length > 0);

  // 1. Caller-owned Float32Array PCM must NOT be detached by loadPcmSessionLazy
  const sr = 16000;
  const pcm = new Float32Array(sr * 2);
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / sr);
  }
  const summary = await bridge.loadPcmSessionLazy(pcm, sr, 0);
  assert.equal(pcm.byteLength, sr * 2 * 4, 'caller PCM Float32Array must remain attached');
  assert.ok(summary.sessionId > 0);

  // 2. renderSpectrogramRgba transfers packed RGBA buffer back from worker
  const acoustics = await bridge.computeSessionAcoustics(summary.sessionId);
  assert.ok(acoustics.duration > 1.9);
  const spec = await bridge.renderSpectrogramRgba(
    summary.sessionId,
    [{ t0: 0, t1: 2, x0: 0, x1: 200 }],
    0,
    200,
    64,
    5000,
    1,
    70,
    'grayscale'
  );
  assert.equal(spec.width, 200);
  assert.equal(spec.height, 64);
  assert.equal(spec.rgba.byteLength, 200 * 64 * 4);

  // 3. serializeTextGrid & buildZipStore transfer binary outputs without detaching caller entry buffers
  const tg = {
    xmin: 0,
    xmax: 1,
    tiers: [
      {
        kind: 'intervalTier',
        name: 'words',
        xmin: 0,
        xmax: 1,
        intervals: [{ xmin: 0, xmax: 1, text: 'hello' }]
      }
    ]
  };
  const serialized = await bridge.serializeTextGrid(tg, 'longText');
  assert.ok(serialized instanceof Uint8Array && serialized.byteLength > 20);
  const zipEntryBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const zipBytes = await bridge.buildZipStore([{ name: 'demo.bin', data: zipEntryBytes }]);
  assert.equal(zipEntryBytes.byteLength, 8, 'caller ZipEntryInput buffer must remain attached');
  assert.equal(zipBytes[0], 0x50); // 'P'
  assert.equal(zipBytes[1], 0x4b); // 'K'

  // 4. extractVadPosteriorsChunk & finetuneFinishSession transfer binary outputs (when VAD weights exist)
  if (existsSync(vadWeightsPath)) {
    const vadWeights = new Uint8Array(readFileSync(vadWeightsPath));
    const origLen = vadWeights.byteLength;
    await bridge.saveAndRegisterNnWeights('vad', vadWeights);
    assert.equal(vadWeights.byteLength, origLen, 'caller model weights buffer must remain attached');

    const vadChunk = await bridge.extractVadPosteriorsChunk(summary.sessionId, 0, 2);
    assert.ok(vadChunk.numFrames > 0);
    assert.equal(vadChunk.pVad.length, vadChunk.numFrames);

    const ftId = await bridge.finetuneCreateSession('vad', {
      intensity: 'conservative',
      blankIsSilence: true
    });
    await bridge.finetuneAddSampleSession(ftId, summary.sessionId, [0.5, 1.0], [0.5], [[0.2, 1.8]]);
    await bridge.finetunePrepareSession(ftId);
    const epochMetrics = await bridge.finetuneStepEpoch(ftId);
    assert.equal(epochMetrics.epoch, 1);
    const ftOut = await bridge.finetuneFinishSession(ftId, 'worker-test-vad');
    assert.ok(ftOut.tgnnBytes instanceof Uint8Array && ftOut.tgnnBytes.byteLength > 0);
    await bridge.finetuneDropSession(ftId);
  }

  await bridge.removeAudioSession(summary.sessionId);

  // Verify Transferable lists were used on binary response methods
  const transferByMethod = new Map(
    mockWorker.responseTransfers.map((r) => [r.method, r.transferCount])
  );
  assert.ok((transferByMethod.get('computeSessionAcoustics') ?? 0) >= 1);
  assert.ok((transferByMethod.get('renderSpectrogramRgba') ?? 0) >= 1);
  assert.ok((transferByMethod.get('serializeTextGrid') ?? 0) >= 1);
  assert.ok((transferByMethod.get('buildZipStore') ?? 0) >= 1);
  if (existsSync(vadWeightsPath)) {
    assert.ok((transferByMethod.get('extractVadPosteriorsChunk') ?? 0) >= 1);
    assert.ok((transferByMethod.get('finetuneFinishSession') ?? 0) >= 1);
  }

  assert.equal(bridge.pendingRpcCount, 0);
  bridge.dispose();
});

test('WebWasmBridge rejects in-flight RPCs on worker crash, leaks zero pending entries, and recovers on next init()', { skip: wasmSkipReason }, async () => {
  const workers = [];
  const bridge = new WebWasmBridge({
    createWorker: () => {
      const w = new MockRpcWorker();
      workers.push(w);
      return w;
    }
  });

  await bridge.init();
  assert.equal(workers.length, 1);
  assert.equal(bridge.executionMode, 'worker');

  // Pause worker so two requests stay in flight, then trigger a crash
  workers[0].paused = true;
  const p1 = bridge.getEngineInfo();
  const p2 = bridge.hasPraatTrigraphs('a\\bs');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(bridge.pendingRpcCount, 2);

  workers[0].triggerCrash('simulated worker crash');

  await assert.rejects(p1, /tg-wasm worker crashed: simulated worker crash/);
  await assert.rejects(p2, /tg-wasm worker crashed: simulated worker crash/);
  assert.equal(workers[0].terminated, true);
  assert.equal(bridge.pendingRpcCount, 0, 'pending RPC map must be cleared on crash');

  // Next call must cleanly reinitialize a fresh worker and succeed
  const info = await bridge.getEngineInfo();
  assert.equal(workers.length, 2, 'bridge must spawn a replacement worker after crash');
  assert.equal(bridge.executionMode, 'worker');
  assert.equal(bridge.pendingRpcCount, 0);
  assert.ok(typeof info.version === 'string' && info.version.length > 0);

  bridge.dispose();
});

test('WebWasmBridge falls back to direct in-thread execution when Worker is undefined or creation throws', { skip: wasmSkipReason }, async () => {
  // 1. Default in Node.js where typeof Worker === 'undefined'
  assert.equal(typeof globalThis.Worker, 'undefined');
  const directBridge = new WebWasmBridge();
  const info1 = await directBridge.getEngineInfo();
  assert.equal(directBridge.executionMode, 'direct');
  assert.ok(typeof info1.version === 'string' && info1.version.length > 0);

  // 2. When worker creation throws (e.g., CSP restriction)
  const throwingBridge = new WebWasmBridge({
    createWorker: () => {
      throw new Error('CSP blocked Worker creation');
    }
  });
  const info2 = await throwingBridge.getEngineInfo();
  assert.equal(throwingBridge.executionMode, 'direct');
  assert.equal(info2.version, info1.version);
});

test('WebWasmBridge falls back to direct in-thread WASM when worker init RPC rejects', { skip: wasmSkipReason }, async () => {
  const workers = [];
  class FailingInitWorker extends MockRpcWorker {
    postMessage(msg, transfer = []) {
      const cloned = structuredClone(msg, { transfer });
      if (cloned.method === 'init') {
        queueMicrotask(() => {
          if (this.terminated) return;
          this.onmessage?.({
            data: { id: cloned.id, ok: false, error: 'blocked blob fetch in worker' }
          });
        });
        return;
      }
      super.postMessage(msg, transfer);
    }
  }

  const bridge = new WebWasmBridge({
    createWorker: () => {
      const w = new FailingInitWorker();
      workers.push(w);
      return w;
    }
  });

  const info = await bridge.getEngineInfo();
  assert.equal(workers.length, 1);
  assert.equal(workers[0].terminated, true, 'failed worker must be terminated on init RPC error');
  assert.equal(bridge.executionMode, 'direct');
  assert.equal(bridge.pendingRpcCount, 0);
  assert.ok(typeof info.version === 'string' && info.version.length > 0);
  bridge.dispose();
});

test('WebWasmBridge dispose() during in-flight init() terminates worker and avoids marking initialized', { skip: wasmSkipReason }, async () => {
  // 1. Dispose while createWorker() promise is still pending
  let resolveWorker;
  const createdWorkers = [];
  const bridge1 = new WebWasmBridge({
    createWorker: () => {
      if (createdWorkers.length === 0) {
        return new Promise((resolve) => {
          resolveWorker = resolve;
        });
      }
      const w = new MockRpcWorker();
      createdWorkers.push(w);
      return w;
    }
  });

  const pendingInit1 = bridge1.init();
  bridge1.dispose();
  const lateWorker = new MockRpcWorker();
  createdWorkers.push(lateWorker);
  resolveWorker(lateWorker);
  await pendingInit1;

  assert.equal(lateWorker.terminated, true, 'late worker must be terminated if disposed mid-spawn');
  assert.equal(bridge1.executionMode, 'direct');

  // Subsequent init() must spawn a fresh worker because bridge1 was not marked initialized
  await bridge1.init();
  assert.equal(createdWorkers.length, 2);
  assert.equal(bridge1.executionMode, 'worker');
  bridge1.dispose();

  // 2. Dispose while worker init RPC is in flight
  const workers2 = [];
  const bridge2 = new WebWasmBridge({
    createWorker: () => {
      const w = new MockRpcWorker();
      if (workers2.length === 0) {
        w.paused = true;
      }
      workers2.push(w);
      return w;
    }
  });

  const pendingInit2 = bridge2.init();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(workers2.length, 1);
  bridge2.dispose();
  await pendingInit2;

  assert.equal(workers2[0].terminated, true, 'in-flight worker must be terminated on dispose()');
  assert.equal(bridge2.executionMode, 'direct');

  // Subsequent init() must spawn a replacement worker (must not stick in direct fallback)
  await bridge2.init();
  assert.equal(workers2.length, 2);
  assert.equal(bridge2.executionMode, 'worker');
  bridge2.dispose();
});

test('WebWasmBridge invoke() falls back safely when worker crashes immediately after init()', { skip: wasmSkipReason }, async () => {
  const workers = [];
  const bridge = new WebWasmBridge({
    createWorker: () => {
      const w = new MockRpcWorker();
      workers.push(w);
      return w;
    }
  });

  const origInit = bridge.init.bind(bridge);
  bridge.init = async () => {
    await origInit();
    workers[0]?.triggerCrash('race crash right after init');
  };

  const info = await bridge.getEngineInfo();
  assert.equal(workers[0].terminated, true);
  assert.ok(typeof info.version === 'string' && info.version.length > 0);
  bridge.dispose();
});
