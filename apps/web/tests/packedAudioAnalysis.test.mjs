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
const hasBuiltWasm = existsSync(wasmPath) && existsSync(wasmJsPath);
const wasmDataUrl = hasBuiltWasm
  ? `data:application/wasm;base64,${readFileSync(wasmPath).toString('base64')}`
  : 'data:application/wasm;base64,';

const wasmJsUrl = hasBuiltWasm ? pathToFileURL(wasmJsPath).href : '';

const VIRTUAL_MODULES = {
  'virtual:tg-wasm-url': `export default ${JSON.stringify(wasmDataUrl)};`,
  'virtual:stub-model-store': `export function setModelBridgeHooks() {}`,
  'virtual:tg-wasm-legacy-json-only': hasBuiltWasm
    ? `
      import * as realWasm from ${JSON.stringify(wasmJsUrl)};
      export * from ${JSON.stringify(wasmJsUrl)};
      export const load_pcm_session_packed = undefined;
      export const load_wav_session_packed = undefined;
      export const compute_session_acoustics_packed = undefined;
      export default realWasm.default;
    `
    : ''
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
      context.parentURL?.includes('fallback=legacy-json') &&
      (specifier.endsWith('/wasm-pkg/tg_wasm') || specifier.endsWith('/wasm-pkg/tg_wasm.js'))
    ) {
      return { url: 'virtual:tg-wasm-legacy-json-only', shortCircuit: true };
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

const packedMod = await import('../src/bridge/packedAudioAnalysis.ts');
const webBridgeMod = hasBuiltWasm ? await import('../src/bridge/WebWasmBridge.ts') : null;
const executorMod = hasBuiltWasm ? await import('../src/bridge/wasmExecutor.ts') : null;
const wasmMod = hasBuiltWasm ? await import('../src/wasm-pkg/tg_wasm.js') : null;
const hasPackedWasm =
  hasBuiltWasm &&
  typeof wasmMod?.load_pcm_session_packed === 'function' &&
  typeof wasmMod?.load_wav_session_packed === 'function' &&
  typeof wasmMod?.compute_session_acoustics_packed === 'function';
const wasmSkipReason = !hasBuiltWasm
  ? 'tg-wasm pkg not built in desktop-only CI'
  : !hasPackedWasm
    ? 'stale tg-wasm pkg missing *_packed exports; run npm run build:wasm'
    : false;
const legacyExecutorMod = hasPackedWasm
  ? await import('../src/bridge/wasmExecutor.ts?fallback=legacy-json')
  : null;

const WebWasmBridge = webBridgeMod?.WebWasmBridge ?? null;
const unpackAudioAnalysisSummaryLe =
  webBridgeMod?.unpackAudioAnalysisSummaryLe ?? packedMod.unpackAudioAnalysisSummaryLe;
const executeWasmRpc = executorMod?.executeWasmRpc ?? null;
const executeLegacyWasmRpc = legacyExecutorMod?.executeWasmRpc ?? null;

/** Build a synthetic 16 kHz mono signal with silence (unvoiced) + harmonic vowel-like tone (voiced). */
function buildTestPcm(sampleRate = 16000, durationSec = 0.8) {
  const len = Math.floor(sampleRate * durationSec);
  const pcm = new Float32Array(len);
  const silenceSamples = Math.floor(sampleRate * 0.2);
  for (let i = silenceSamples; i < len - silenceSamples; i++) {
    const t = i / sampleRate;
    pcm[i] =
      0.32 * Math.sin(2 * Math.PI * 180 * t) +
      0.18 * Math.sin(2 * Math.PI * 540 * t) +
      0.12 * Math.sin(2 * Math.PI * 1620 * t) +
      0.06 * Math.sin(2 * Math.PI * 2520 * t);
  }
  return pcm;
}

/** Encode mono Float32Array PCM into a standard 16-bit PCM WAV byte buffer. */
function encodeMonoWav16(samples, sampleRate) {
  const dataBytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);
  const writeAscii = (off, str) => {
    for (let i = 0; i < str.length; i++) dv.setUint8(off + i, str.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  dv.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeAscii(36, 'data');
  dv.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    dv.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return new Uint8Array(buf);
}

function assertSummariesEqual(actual, expected, { ignoreSessionId = false } = {}) {
  if (!ignoreSessionId) {
    assert.equal(actual.sessionId, expected.sessionId);
  }
  assert.equal(actual.sampleRate, expected.sampleRate);
  assert.equal(actual.sampleCount, expected.sampleCount);
  assert.equal(actual.duration, expected.duration);
  assert.equal(actual.offset, expected.offset);
  assert.equal(Math.fround(actual.peakAmplitude), Math.fround(expected.peakAmplitude));
  assert.equal(actual.specMaxDb, expected.specMaxDb);
  assert.equal(actual.f0Floor, expected.f0Floor);
  assert.equal(actual.f0Ceil, expected.f0Ceil);

  assert.equal(actual.pitchTrack.length, expected.pitchTrack.length);
  for (let i = 0; i < expected.pitchTrack.length; i++) {
    assert.equal(actual.pitchTrack[i].t, expected.pitchTrack[i].t);
    assert.equal(actual.pitchTrack[i].f0, expected.pitchTrack[i].f0);
  }

  assert.equal(actual.formantTrack.length, expected.formantTrack.length);
  for (let i = 0; i < expected.formantTrack.length; i++) {
    assert.equal(actual.formantTrack[i].t, expected.formantTrack[i].t);
    assert.deepEqual(actual.formantTrack[i].freqs, expected.formantTrack[i].freqs);
  }

  assert.equal(actual.intensityTrack.length, expected.intensityTrack.length);
  for (let i = 0; i < expected.intensityTrack.length; i++) {
    assert.equal(actual.intensityTrack[i].t, expected.intensityTrack[i].t);
    assert.equal(actual.intensityTrack[i].db, expected.intensityTrack[i].db);
  }
}

class MockTransferRecordingWorker {
  constructor() {
    this.onmessage = null;
    this.onerror = null;
    this.onmessageerror = null;
    this.terminated = false;
    this.responseTransfers = [];
  }

  postMessage(msg, transfer = []) {
    if (this.terminated) return;
    const clonedReq = structuredClone(msg, { transfer });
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
          transferCount: resTransfer.length,
          transferByteLengths: resTransfer.map((t) => (t instanceof ArrayBuffer ? t.byteLength : 0))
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

  terminate() {
    this.terminated = true;
  }
}

test(
  'Packed WASM acoustic endpoints round-trip identically to JSON endpoints (PCM, WAV, lazy acoustics)',
  { skip: wasmSkipReason },
  async () => {
    await executeWasmRpc('init', [wasmDataUrl]);
    const sr = 16000;
    const pcm = buildTestPcm(sr, 0.8);
    const wav = encodeMonoWav16(pcm, sr);
    const offset = 1.5;

    // 1. load_pcm_session_packed vs load_pcm_session_json
    const pcmJson = JSON.parse(wasmMod.load_pcm_session_json(pcm, sr, offset));
    const pcmPackedBytes = wasmMod.load_pcm_session_packed(pcm, sr, offset);
    const pcmUnpacked = unpackAudioAnalysisSummaryLe(pcmPackedBytes);
    assertSummariesEqual(pcmUnpacked, pcmJson, { ignoreSessionId: true });
    assert.ok(pcmUnpacked.pitchTrack.some((p) => p.f0 === null), 'must include unvoiced null pitch');
    assert.ok(pcmUnpacked.pitchTrack.some((p) => typeof p.f0 === 'number'), 'must include voiced pitch');
    assert.ok(pcmUnpacked.formantTrack.length > 0, 'must include formant frames');
    assert.ok(pcmUnpacked.intensityTrack.length > 0, 'must include intensity frames');
    wasmMod.remove_audio_session(pcmJson.sessionId);
    wasmMod.remove_audio_session(pcmUnpacked.sessionId);

    // 2. load_wav_session_packed vs load_wav_session_json
    const wavJson = JSON.parse(wasmMod.load_wav_session_json(wav, offset));
    const wavPackedBytes = wasmMod.load_wav_session_packed(wav, offset);
    const wavUnpacked = unpackAudioAnalysisSummaryLe(wavPackedBytes);
    assertSummariesEqual(wavUnpacked, wavJson, { ignoreSessionId: true });
    wasmMod.remove_audio_session(wavJson.sessionId);
    wasmMod.remove_audio_session(wavUnpacked.sessionId);

    // 3. compute_session_acoustics_packed vs compute_session_acoustics_json
    const lazyA = JSON.parse(wasmMod.load_pcm_session_lazy_json(pcm, sr, offset));
    const lazyB = JSON.parse(wasmMod.load_pcm_session_lazy_json(pcm, sr, offset));
    const acousticsJson = JSON.parse(wasmMod.compute_session_acoustics_json(lazyA.sessionId));
    const acousticsPackedBytes = wasmMod.compute_session_acoustics_packed(lazyB.sessionId);
    const acousticsUnpacked = unpackAudioAnalysisSummaryLe(acousticsPackedBytes);
    assertSummariesEqual(acousticsUnpacked, acousticsJson, { ignoreSessionId: true });
    // Cached second call should also match identically
    const acousticsCached = unpackAudioAnalysisSummaryLe(
      wasmMod.compute_session_acoustics_packed(lazyB.sessionId)
    );
    assertSummariesEqual(acousticsCached, acousticsUnpacked);

    wasmMod.remove_audio_session(lazyA.sessionId);
    wasmMod.remove_audio_session(lazyB.sessionId);
  }
);

test(
  'Worker transport transfers owned ArrayBuffer for loadPcmSession, loadWavSession, and computeSessionAcoustics',
  { skip: wasmSkipReason },
  async () => {
    const mockWorker = new MockTransferRecordingWorker();
    const bridge = new WebWasmBridge({ createWorker: () => mockWorker });
    const sr = 16000;
    const pcm = buildTestPcm(sr, 0.5);
    const wav = encodeMonoWav16(pcm, sr);

    const pcmSummary = await bridge.loadPcmSession(pcm, sr, 0.25);
    assert.ok(pcmSummary.sessionId > 0);
    assert.ok(pcmSummary.pitchTrack.length > 0);
    assert.ok(pcmSummary.formantTrack.length > 0);
    assert.ok((pcmSummary.intensityTrack?.length ?? 0) > 0);

    const wavSummary = await bridge.loadWavSession(wav, 0.25);
    assert.ok(wavSummary.sessionId > 0);
    assert.ok(wavSummary.pitchTrack.length > 0);

    const lazy = await bridge.loadPcmSessionLazy(pcm, sr, 0.25);
    const computed = await bridge.computeSessionAcoustics(lazy.sessionId);
    assertSummariesEqual(computed, pcmSummary, { ignoreSessionId: true });

    await bridge.removeAudioSession(pcmSummary.sessionId);
    await bridge.removeAudioSession(wavSummary.sessionId);
    await bridge.removeAudioSession(lazy.sessionId);

    const byMethod = new Map(mockWorker.responseTransfers.map((r) => [r.method, r]));
    for (const method of ['loadPcmSession', 'loadWavSession', 'computeSessionAcoustics']) {
      const rec = byMethod.get(method);
      assert.ok(rec, `expected transfer record for ${method}`);
      assert.equal(rec.transferCount, 1, `${method} must transfer 1 owned ArrayBuffer`);
      assert.ok(
        rec.transferByteLengths[0] > 80,
        `${method} transferred ArrayBuffer must contain header + track data`
      );
    }

    bridge.dispose();
  }
);

test(
  'wasmExecutor falls back cleanly to *_json exports when packed exports are absent',
  { skip: wasmSkipReason },
  async () => {
    await executeLegacyWasmRpc('init', [wasmDataUrl]);
    const sr = 16000;
    const pcm = buildTestPcm(sr, 0.4);
    const wav = encodeMonoWav16(pcm, sr);

    const pcmRes = await executeLegacyWasmRpc('loadPcmSession', [pcm, sr, 0]);
    assert.equal(pcmRes.transfer, undefined);
    assert.equal(pcmRes.result.kind, 'summary');
    assert.ok(pcmRes.result.summary.pitchTrack.length > 0);

    const wavRes = await executeLegacyWasmRpc('loadWavSession', [wav, 0]);
    assert.equal(wavRes.transfer, undefined);
    assert.equal(wavRes.result.kind, 'summary');
    assert.ok(wavRes.result.summary.pitchTrack.length > 0);

    const lazyRes = await executeLegacyWasmRpc('loadPcmSessionLazy', [pcm, sr, 0]);
    const acousticsRes = await executeLegacyWasmRpc('computeSessionAcoustics', [
      lazyRes.result.sessionId
    ]);
    assert.equal(acousticsRes.transfer, undefined);
    assert.equal(acousticsRes.result.kind, 'summary');
    assertSummariesEqual(acousticsRes.result.summary, pcmRes.result.summary, {
      ignoreSessionId: true
    });

    await executeLegacyWasmRpc('removeAudioSession', [pcmRes.result.sessionId]);
    await executeLegacyWasmRpc('removeAudioSession', [wavRes.result.sessionId]);
    await executeLegacyWasmRpc('removeAudioSession', [lazyRes.result.sessionId]);
  }
);

test(
  'unpackAudioAnalysisSummaryLe rejects truncated headers, invalid magic/version, and truncated payloads, and handles unaligned slices',
  { skip: wasmSkipReason },
  async () => {
    await executeWasmRpc('init', [wasmDataUrl]);
    const sr = 16000;
    const pcm = buildTestPcm(sr, 0.3);
    const packed = wasmMod.load_pcm_session_packed(pcm, sr, 0);
    const expected = unpackAudioAnalysisSummaryLe(packed);
    wasmMod.remove_audio_session(expected.sessionId);

    assert.throws(
      () => unpackAudioAnalysisSummaryLe(packed.subarray(0, 12)),
      /Truncated packed audio analysis header/
    );

    const badMagic = new Uint8Array(packed);
    badMagic[0] ^= 0xff;
    assert.throws(
      () => unpackAudioAnalysisSummaryLe(badMagic),
      /Invalid packed audio analysis magic/
    );

    const badVersion = new Uint8Array(packed);
    badVersion[4] = 99;
    assert.throws(
      () => unpackAudioAnalysisSummaryLe(badVersion),
      /Unsupported packed audio analysis version/
    );

    assert.throws(
      () => unpackAudioAnalysisSummaryLe(packed.subarray(0, packed.byteLength - 8)),
      /Truncated packed audio analysis payload/
    );

    // Unaligned byteOffset (offset = 3) must fall back to DataView cleanly
    const padded = new Uint8Array(packed.byteLength + 3);
    padded.set(packed, 3);
    const unaligned = unpackAudioAnalysisSummaryLe(padded.subarray(3));
    assertSummariesEqual(unaligned, expected);
  }
);

test('packedAudioAnalysis standalone decoder handles unvoiced pitch, variable formants, unaligned slices, and invalid frames without WASM', () => {
  if (webBridgeMod) {
    assert.equal(webBridgeMod.unpackAudioAnalysisSummaryLe, packedMod.unpackAudioAnalysisSummaryLe);
  }

  const headerBytes = 80;
  const pitchLen = 2;
  const formantLen = 4;
  const intensityLen = 2;
  const totalBytes = headerBytes + pitchLen * 16 + formantLen * 32 + intensityLen * 16;
  const buf = new ArrayBuffer(totalBytes);
  const dv = new DataView(buf);
  dv.setUint32(0, 0x53414754, true); // "TGAS"
  dv.setUint32(4, 1, true);
  dv.setUint32(8, 42, true);
  dv.setUint32(12, 16000, true);
  dv.setUint32(16, 32000, true);
  dv.setUint32(20, 0, true);
  dv.setFloat64(24, 2.0, true);
  dv.setFloat64(32, 0.5, true);
  dv.setFloat32(40, 0.75, true);
  dv.setUint32(44, pitchLen, true);
  dv.setFloat64(48, -3.25, true);
  dv.setFloat64(56, 75, true);
  dv.setFloat64(64, 500, true);
  dv.setUint32(72, formantLen, true);
  dv.setUint32(76, intensityLen, true);

  let pos = headerBytes;
  // Pitch: unvoiced (NaN -> null) and voiced
  dv.setFloat64(pos, 0.51, true);
  dv.setFloat64(pos + 8, Number.NaN, true);
  pos += 16;
  dv.setFloat64(pos, 0.52, true);
  dv.setFloat64(pos + 8, 210.5, true);
  pos += 16;

  // Formants: 0, 1, 2, 3 frequencies
  const formantFixtures = [
    [0.51, Number.NaN, Number.NaN, Number.NaN],
    [0.52, 510, Number.NaN, Number.NaN],
    [0.53, 520, 1520, Number.NaN],
    [0.54, 530, 1530, 2530]
  ];
  for (const [t, f1, f2, f3] of formantFixtures) {
    dv.setFloat64(pos, t, true);
    dv.setFloat64(pos + 8, f1, true);
    dv.setFloat64(pos + 16, f2, true);
    dv.setFloat64(pos + 24, f3, true);
    pos += 32;
  }

  // Intensity
  dv.setFloat64(pos, 0.51, true);
  dv.setFloat64(pos + 8, 40.5, true);
  pos += 16;
  dv.setFloat64(pos, 0.52, true);
  dv.setFloat64(pos + 8, 72.25, true);

  const packed = new Uint8Array(buf);
  const decoded = packedMod.unpackAudioAnalysisSummaryLe(packed);
  assert.equal(decoded.sessionId, 42);
  assert.equal(decoded.sampleRate, 16000);
  assert.equal(decoded.sampleCount, 32000);
  assert.equal(decoded.duration, 2.0);
  assert.equal(decoded.offset, 0.5);
  assert.equal(Math.fround(decoded.peakAmplitude), Math.fround(0.75));
  assert.equal(decoded.specMaxDb, -3.25);
  assert.equal(decoded.f0Floor, 75);
  assert.equal(decoded.f0Ceil, 500);
  assert.deepEqual(decoded.pitchTrack, [
    { t: 0.51, f0: null },
    { t: 0.52, f0: 210.5 }
  ]);
  assert.deepEqual(decoded.formantTrack, [
    { t: 0.51, freqs: [] },
    { t: 0.52, freqs: [510] },
    { t: 0.53, freqs: [520, 1520] },
    { t: 0.54, freqs: [530, 1530, 2530] }
  ]);
  assert.deepEqual(decoded.intensityTrack, [
    { t: 0.51, db: 40.5 },
    { t: 0.52, db: 72.25 }
  ]);

  // Unaligned byteOffset (offset = 3)
  const padded = new Uint8Array(packed.byteLength + 3);
  padded.set(packed, 3);
  assert.deepEqual(packedMod.unpackAudioAnalysisSummaryLe(padded.subarray(3)), decoded);

  // Truncated header & payload
  assert.throws(
    () => packedMod.unpackAudioAnalysisSummaryLe(packed.subarray(0, 16)),
    /Truncated packed audio analysis header/
  );
  assert.throws(
    () => packedMod.unpackAudioAnalysisSummaryLe(packed.subarray(0, packed.byteLength - 8)),
    /Truncated packed audio analysis payload/
  );
});
