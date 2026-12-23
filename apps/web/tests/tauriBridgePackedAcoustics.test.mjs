import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

let mockInvokeHandler = async () => {
  throw new Error('Unexpected invoke call without mock handler');
};

const VIRTUAL_MODULES = {
  'virtual:tauri-core': `
    export async function invoke(cmd, args) {
      return globalThis.__TGRID_TEST_TAURI_INVOKE__(cmd, args);
    }
  `,
  'virtual:stub-model-store': `export function setModelBridgeHooks() {}`
};

globalThis.__TGRID_TEST_TAURI_INVOKE__ = (cmd, args) => mockInvokeHandler(cmd, args);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@tauri-apps/api/core') {
      return { url: 'virtual:tauri-core', shortCircuit: true };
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

const { TauriBridge } = await import('../src/bridge/TauriBridge.ts');
const { unpackAudioAnalysisSummaryLe } = await import('../src/bridge/packedAudioAnalysis.ts');

const PACKED_MAGIC = 0x53414754; // "TGAS" LE
const PACKED_VERSION = 1;
const HEADER_BYTES = 80;

/**
 * Encodes an `AudioAnalysisSummary` into a TGAS v1 little-endian binary frame,
 * matching `tg_dsp::pack_audio_analysis_tracks_le`.
 */
function encodePackedAudioAnalysisLe(summary) {
  const pitchLen = summary.pitchTrack.length;
  const formantLen = summary.formantTrack.length;
  const intensityLen = summary.intensityTrack.length;
  const totalBytes = HEADER_BYTES + pitchLen * 16 + formantLen * 32 + intensityLen * 16;
  const buf = new ArrayBuffer(totalBytes);
  const dv = new DataView(buf);

  dv.setUint32(0, PACKED_MAGIC, true);
  dv.setUint32(4, PACKED_VERSION, true);
  dv.setUint32(8, summary.sessionId, true);
  dv.setUint32(12, summary.sampleRate, true);
  dv.setUint32(16, summary.sampleCount >>> 0, true);
  dv.setUint32(20, Math.floor(summary.sampleCount / 4294967296) >>> 0, true);
  dv.setFloat64(24, summary.duration, true);
  dv.setFloat64(32, summary.offset, true);
  dv.setFloat32(40, summary.peakAmplitude, true);
  dv.setUint32(44, pitchLen, true);
  dv.setFloat64(48, summary.specMaxDb, true);
  dv.setFloat64(56, summary.f0Floor, true);
  dv.setFloat64(64, summary.f0Ceil, true);
  dv.setUint32(72, formantLen, true);
  dv.setUint32(76, intensityLen, true);

  let pos = HEADER_BYTES;
  for (const pt of summary.pitchTrack) {
    dv.setFloat64(pos, pt.t, true);
    dv.setFloat64(pos + 8, pt.f0 === null ? Number.NaN : pt.f0, true);
    pos += 16;
  }
  for (const pt of summary.formantTrack) {
    dv.setFloat64(pos, pt.t, true);
    dv.setFloat64(pos + 8, pt.freqs.length > 0 ? pt.freqs[0] : Number.NaN, true);
    dv.setFloat64(pos + 16, pt.freqs.length > 1 ? pt.freqs[1] : Number.NaN, true);
    dv.setFloat64(pos + 24, pt.freqs.length > 2 ? pt.freqs[2] : Number.NaN, true);
    pos += 32;
  }
  for (const pt of summary.intensityTrack) {
    dv.setFloat64(pos, pt.t, true);
    dv.setFloat64(pos + 8, pt.db, true);
    pos += 16;
  }

  return new Uint8Array(buf);
}

function makeFixtureSummary(sessionId = 7) {
  return {
    sessionId,
    sampleRate: 16000,
    sampleCount: 48000,
    duration: 3.0,
    offset: 1.25,
    peakAmplitude: Math.fround(0.8125),
    specMaxDb: -4.5,
    f0Floor: 75.0,
    f0Ceil: 500.0,
    pitchTrack: [
      { t: 1.26, f0: null },
      { t: 1.27, f0: 182.5 },
      { t: 1.28, f0: null },
      { t: 1.29, f0: 194.25 }
    ],
    formantTrack: [
      { t: 1.26, freqs: [] },
      { t: 1.27, freqs: [520.5] },
      { t: 1.28, freqs: [540.0, 1620.25] },
      { t: 1.29, freqs: [550.0, 1650.0, 2550.75] }
    ],
    intensityTrack: [
      { t: 1.26, db: 42.125 },
      { t: 1.27, db: 68.5 },
      { t: 1.28, db: 65.25 }
    ]
  };
}

function unpackRequestFrame(frame) {
  assert.ok(frame instanceof Uint8Array);
  const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const metaLen = dv.getUint32(0, true);
  const meta = JSON.parse(new TextDecoder().decode(frame.subarray(4, 4 + metaLen)));
  const payload = frame.subarray(4 + metaLen);
  return { meta, payload };
}

test('TauriBridge decodes packed TGAS v1 ArrayBuffer and Uint8Array responses for all four acoustic commands', async () => {
  const prevWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: {} };

  try {
    const bridge = new TauriBridge();
    const calls = [];
    const pcmFixture = makeFixtureSummary(11);
    const wavFixture = makeFixtureSummary(12);
    const wavFileFixture = makeFixtureSummary(13);
    const acousticsFixture = makeFixtureSummary(14);

    mockInvokeHandler = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'load_pcm_session') {
        // Return ArrayBuffer
        return encodePackedAudioAnalysisLe(pcmFixture).buffer;
      }
      if (cmd === 'load_wav_session') {
        // Return aligned Uint8Array
        return encodePackedAudioAnalysisLe(wavFixture);
      }
      if (cmd === 'load_wav_file_session') {
        // Return ArrayBuffer
        return encodePackedAudioAnalysisLe(wavFileFixture).buffer;
      }
      if (cmd === 'compute_session_acoustics') {
        // Return unaligned Uint8Array slice (byteOffset = 3)
        const bytes = encodePackedAudioAnalysisLe(acousticsFixture);
        const padded = new Uint8Array(bytes.byteLength + 3);
        padded.set(bytes, 3);
        return padded.subarray(3);
      }
      throw new Error(`Unexpected command: ${cmd}`);
    };

    const samples = new Float32Array([0.0, 0.25, -0.5, 0.75]);
    const pcmRes = await bridge.loadPcmSession(samples, 16000, 1.25);
    assert.deepEqual(pcmRes, pcmFixture);

    const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x01, 0x02]);
    const wavRes = await bridge.loadWavSession(wavBytes, 1.25);
    assert.deepEqual(wavRes, wavFixture);

    const wavFileRes = await bridge.loadWavFileSession('/tmp/example.wav', 1.25);
    assert.deepEqual(wavFileRes, wavFileFixture);

    const acousticsRes = await bridge.computeSessionAcoustics(14);
    assert.deepEqual(acousticsRes, acousticsFixture);

    assert.deepEqual(
      calls.map((c) => c.cmd),
      ['load_pcm_session', 'load_wav_session', 'load_wav_file_session', 'compute_session_acoustics']
    );

    const pcmReq = unpackRequestFrame(calls[0].args);
    assert.deepEqual(pcmReq.meta, { sampleRate: 16000, offset: 1.25 });
    assert.equal(pcmReq.payload.byteLength, samples.byteLength);

    const wavReq = unpackRequestFrame(calls[1].args);
    assert.deepEqual(wavReq.meta, { offset: 1.25 });
    assert.deepEqual(wavReq.payload, wavBytes);

    assert.deepEqual(calls[2].args, { path: '/tmp/example.wav', offset: 1.25 });
    assert.deepEqual(calls[3].args, { sessionId: 14 });
  } finally {
    globalThis.window = prevWindow;
  }
});

test('TauriBridge.loadWavFileSession returns null when __TAURI_INTERNALS__ is absent', async () => {
  const prevWindow = globalThis.window;
  globalThis.window = undefined;
  let invoked = false;
  mockInvokeHandler = async () => {
    invoked = true;
    return new ArrayBuffer(0);
  };

  try {
    const bridge = new TauriBridge();
    const res = await bridge.loadWavFileSession('/tmp/example.wav', 0);
    assert.equal(res, null);
    assert.equal(invoked, false);
  } finally {
    globalThis.window = prevWindow;
  }
});

test('TauriBridge and unpackAudioAnalysisSummaryLe reject truncated headers, invalid magic/version, and truncated payloads', async () => {
  const fixture = makeFixtureSummary(21);
  const packed = encodePackedAudioAnalysisLe(fixture);

  // Unaligned slice (byteOffset = 5) decodes identically
  const padded = new Uint8Array(packed.byteLength + 5);
  padded.set(packed, 5);
  assert.deepEqual(unpackAudioAnalysisSummaryLe(padded.subarray(5)), fixture);

  const bridge = new TauriBridge();

  // Truncated header
  mockInvokeHandler = async () => packed.subarray(0, 12).slice().buffer;
  await assert.rejects(
    () => bridge.computeSessionAcoustics(21),
    /Truncated packed audio analysis header/
  );

  // Invalid magic
  const badMagic = new Uint8Array(packed);
  badMagic[0] ^= 0xff;
  mockInvokeHandler = async () => badMagic;
  await assert.rejects(
    () => bridge.loadWavSession(new Uint8Array([1, 2, 3]), 0),
    /Invalid packed audio analysis magic/
  );

  // Unsupported version
  const badVersion = new Uint8Array(packed);
  badVersion[4] = 2;
  mockInvokeHandler = async () => badVersion;
  await assert.rejects(
    () => bridge.loadPcmSession(new Float32Array([0.1]), 16000, 0),
    /Unsupported packed audio analysis version/
  );

  // Truncated payload
  mockInvokeHandler = async () => packed.subarray(0, packed.byteLength - 8);
  await assert.rejects(
    () => bridge.computeSessionAcoustics(21),
    /Truncated packed audio analysis payload/
  );
});
