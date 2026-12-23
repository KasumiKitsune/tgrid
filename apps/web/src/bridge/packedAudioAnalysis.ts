import type {
  AudioAnalysisSummary,
  FormantPoint,
  IntensityPoint,
  PitchPoint
} from './types';

const PACKED_AUDIO_ANALYSIS_MAGIC = 0x53414754; // "TGAS" little-endian
const PACKED_AUDIO_ANALYSIS_VERSION = 1;
const PACKED_AUDIO_ANALYSIS_HEADER_BYTES = 80;
const HOST_IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * Unpacks a little-endian TGAS v1 binary frame emitted by `tg-dsp` / `tg-wasm`
 * (`load_pcm_session_packed`, `load_wav_session_packed`, `compute_session_acoustics_packed`)
 * into an `AudioAnalysisSummary`.
 */
export function unpackAudioAnalysisSummaryLe(packed: Uint8Array): AudioAnalysisSummary {
  if (packed.byteLength < PACKED_AUDIO_ANALYSIS_HEADER_BYTES) {
    throw new Error(
      `Truncated packed audio analysis header: expected at least ${PACKED_AUDIO_ANALYSIS_HEADER_BYTES} bytes, got ${packed.byteLength}`
    );
  }
  const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic !== PACKED_AUDIO_ANALYSIS_MAGIC) {
    throw new Error(`Invalid packed audio analysis magic: 0x${magic.toString(16)}`);
  }
  const version = dv.getUint32(4, true);
  if (version !== PACKED_AUDIO_ANALYSIS_VERSION) {
    throw new Error(`Unsupported packed audio analysis version: ${version}`);
  }

  const sessionId = dv.getUint32(8, true);
  const sampleRate = dv.getUint32(12, true);
  const sampleCount = dv.getUint32(16, true) + dv.getUint32(20, true) * 4294967296;
  const duration = dv.getFloat64(24, true);
  const offset = dv.getFloat64(32, true);
  const peakAmplitude = dv.getFloat32(40, true);
  const pitchLen = dv.getUint32(44, true);
  const specMaxDb = dv.getFloat64(48, true);
  const f0Floor = dv.getFloat64(56, true);
  const f0Ceil = dv.getFloat64(64, true);
  const formantLen = dv.getUint32(72, true);
  const intensityLen = dv.getUint32(76, true);

  const pitchBytes = pitchLen * 16;
  const formantBytes = formantLen * 32;
  const intensityBytes = intensityLen * 16;
  const expectedBytes =
    PACKED_AUDIO_ANALYSIS_HEADER_BYTES + pitchBytes + formantBytes + intensityBytes;
  if (!Number.isSafeInteger(expectedBytes) || packed.byteLength < expectedBytes) {
    throw new Error(
      `Truncated packed audio analysis payload: expected ${expectedBytes} bytes, got ${packed.byteLength}`
    );
  }

  const pitchTrack = new Array<PitchPoint>(pitchLen);
  const formantTrack = new Array<FormantPoint>(formantLen);
  const intensityTrack = new Array<IntensityPoint>(intensityLen);

  const canUseFloat64View = HOST_IS_LITTLE_ENDIAN && (packed.byteOffset & 7) === 0;
  if (canUseFloat64View) {
    const totalF64 = pitchLen * 2 + formantLen * 4 + intensityLen * 2;
    const f64 = new Float64Array(
      packed.buffer,
      packed.byteOffset + PACKED_AUDIO_ANALYSIS_HEADER_BYTES,
      totalF64
    );
    let idx = 0;
    for (let i = 0; i < pitchLen; i++) {
      const t = f64[idx++];
      const rawF0 = f64[idx++];
      pitchTrack[i] = { t, f0: rawF0 === rawF0 ? rawF0 : null };
    }
    for (let i = 0; i < formantLen; i++) {
      const t = f64[idx++];
      const f1 = f64[idx++];
      const f2 = f64[idx++];
      const f3 = f64[idx++];
      let freqs: number[];
      if (f1 !== f1) {
        freqs = [];
      } else if (f2 !== f2) {
        freqs = [f1];
      } else if (f3 !== f3) {
        freqs = [f1, f2];
      } else {
        freqs = [f1, f2, f3];
      }
      formantTrack[i] = { t, freqs };
    }
    for (let i = 0; i < intensityLen; i++) {
      const t = f64[idx++];
      const db = f64[idx++];
      intensityTrack[i] = { t, db };
    }
  } else {
    let pos = PACKED_AUDIO_ANALYSIS_HEADER_BYTES;
    for (let i = 0; i < pitchLen; i++) {
      const t = dv.getFloat64(pos, true);
      const rawF0 = dv.getFloat64(pos + 8, true);
      pos += 16;
      pitchTrack[i] = { t, f0: rawF0 === rawF0 ? rawF0 : null };
    }
    for (let i = 0; i < formantLen; i++) {
      const t = dv.getFloat64(pos, true);
      const f1 = dv.getFloat64(pos + 8, true);
      const f2 = dv.getFloat64(pos + 16, true);
      const f3 = dv.getFloat64(pos + 24, true);
      pos += 32;
      let freqs: number[];
      if (f1 !== f1) {
        freqs = [];
      } else if (f2 !== f2) {
        freqs = [f1];
      } else if (f3 !== f3) {
        freqs = [f1, f2];
      } else {
        freqs = [f1, f2, f3];
      }
      formantTrack[i] = { t, freqs };
    }
    for (let i = 0; i < intensityLen; i++) {
      const t = dv.getFloat64(pos, true);
      const db = dv.getFloat64(pos + 8, true);
      pos += 16;
      intensityTrack[i] = { t, db };
    }
  }

  return {
    sessionId,
    sampleRate,
    sampleCount,
    duration,
    offset,
    peakAmplitude,
    specMaxDb,
    f0Floor,
    f0Ceil,
    pitchTrack,
    formantTrack,
    intensityTrack
  };
}
