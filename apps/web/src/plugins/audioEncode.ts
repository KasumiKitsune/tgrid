/**
 * Pure TypeScript audio encoding helpers for TGrid plugins.
 * Kept dependency-free so plugins and unit tests can run in Browser, Tauri, or Node.js.
 */

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i) & 0xff);
  }
}

/**
 * Encodes a mono floating-point PCM array (range [-1, 1]) into a standard
 * uncompressed 16-bit signed PCM RIFF/WAVE Uint8Array.
 */
export function encodeMonoPcmToWav(pcm: Float32Array, sampleRate: number): Uint8Array {
  if (!(pcm instanceof Float32Array)) {
    throw new TypeError('encodeMonoPcmToWav: pcm 必须是 Float32Array');
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`encodeMonoPcmToWav: sampleRate 必须是正有限数，收到 ${String(sampleRate)}`);
  }

  const sr = Math.max(1, Math.round(sampleRate));
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sr * blockAlign;
  const dataByteLength = pcm.length * bytesPerSample;
  const totalByteLength = 44 + dataByteLength;

  const buffer = new ArrayBuffer(totalByteLength);
  const view = new DataView(buffer);

  // RIFF chunk descriptor
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, 'WAVE');

  // fmt sub-chunk
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (Linear PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  // data sub-chunk
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < pcm.length; i++) {
    const raw = pcm[i];
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    const sample = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, Math.max(-32768, Math.min(32767, sample)), true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

/**
 * Probes WAV duration (seconds) from a RIFF/WAVE byte buffer without decoding audio.
 * Returns null if the bytes are not a valid PCM/WAV stream.
 */
export function probeWavDurationBytes(bytes: Uint8Array): number | null {
  if (bytes.byteLength < 44) return null;
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x41 ||
    bytes[10] !== 0x56 ||
    bytes[11] !== 0x45
  ) {
    return null;
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12;
  let byteRate = 0;
  let dataBytes = 0;

  while (pos + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(
      bytes[pos],
      bytes[pos + 1],
      bytes[pos + 2],
      bytes[pos + 3]
    );
    const chunkSize = dv.getUint32(pos + 4, true);
    pos += 8;

    if (id === 'fmt ' && pos + 16 <= bytes.byteLength) {
      const channels = dv.getUint16(pos + 2, true);
      const sr = dv.getUint32(pos + 4, true);
      const br = dv.getUint32(pos + 8, true);
      const bps = dv.getUint16(pos + 14, true);
      byteRate = br > 0 ? br : channels > 0 && sr > 0 && bps >= 8 ? sr * channels * (bps / 8) : 0;
    } else if (id === 'data') {
      dataBytes = chunkSize > 0 && chunkSize !== 0xffffffff ? chunkSize : Math.max(0, bytes.byteLength - pos);
      if (byteRate > 0) break;
    }

    const step = chunkSize + (chunkSize & 1);
    if (step < 0 || pos + step > bytes.byteLength) break;
    pos += step;
  }

  if (byteRate > 0 && dataBytes > 0) {
    const dur = dataBytes / byteRate;
    if (Number.isFinite(dur) && dur > 0) return dur;
  }
  return null;
}
