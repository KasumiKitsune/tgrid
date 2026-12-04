/**
 * klatt-lf-synth — Zero-Dependency Research Data Export Utilities (`/export`)
 *
 * Provides:
 *  - `encodeWav`: RIFF WAVE binary encoder supporting 16-bit PCM (with [-1, 1]
 *    clamping, symmetric quantization, and optional TPDF dither) and lossless
 *    32-bit IEEE Float (format code 3).
 *  - `groundTruthToTextGrid`: Praat UTF-8 Long Text `.TextGrid` serializer
 *    compatible with Mandarin / Japanese / English `groundTruth` timelines.
 *  - `groundTruthToTsv`: `start\tend\tlabel` TSV exporter compatible with
 *    Audacity Label Tracks and forced-alignment evaluation scripts.
 */

export interface WavEncodeOptions {
  sampleRate?: number;
  bitDepth?: 16 | 32;
  dither?: boolean;
}

export interface GroundTruthIntervalLike {
  xmin?: number;
  xmax?: number;
  start?: number;
  end?: number;
  text?: string;
  label?: string;
  pinyin?: string;
  phonetic?: string;
  kana?: string;
  romaji?: string;
  word?: string;
  role?: string;
}

export interface GroundTruthEventLike {
  t?: number;
  time?: number;
  number?: number;
  label?: string;
  mark?: string;
  text?: string;
  kind?: string;
}

export interface GroundTruthLike {
  duration?: number;
  xmin?: number;
  xmax?: number;
  syllables?: readonly GroundTruthIntervalLike[];
  moras?: readonly GroundTruthIntervalLike[];
  words?: readonly GroundTruthIntervalLike[];
  phones?: readonly GroundTruthIntervalLike[];
  events?: readonly GroundTruthEventLike[];
}

export interface TextGridExportOptions {
  xmin?: number;
  xmax?: number;
  includeEventsTier?: boolean;
  syllableTierName?: string;
  phoneTierName?: string;
  eventTierName?: string;
}

export interface TsvExportOptions {
  tier?: 'phones' | 'units';
  includeEmpty?: boolean;
}

interface NormalizedInterval {
  xmin: number;
  xmax: number;
  text: string;
}

interface NormalizedPoint {
  number: number;
  mark: string;
}

function writeAsciiFourCC(view: DataView, offset: number, fourCC: string): void {
  for (let i = 0; i < 4; i++) {
    view.setUint8(offset + i, fourCC.charCodeAt(i) & 0xff);
  }
}

function createTpdfPrng(seed = 0x6d2b79f5): () => number {
  let state = seed >>> 0 || 1;
  return (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Encode mono PCM samples into a standard RIFF WAVE byte array.
 *
 * Defaults to `sampleRate = 44100` Hz and `bitDepth = 16` (format code `1`),
 * and supports `bitDepth = 32` (IEEE 754 Float32, format code `3`) for lossless
 * scientific preservation.
 */
export function encodeWav(
  pcm: Float32Array | Float64Array | ArrayLike<number>,
  optionsOrSampleRate: WavEncodeOptions | number = {},
  maybeOptions?: Omit<WavEncodeOptions, 'sampleRate'>
): Uint8Array {
  const options: WavEncodeOptions =
    typeof optionsOrSampleRate === 'number'
      ? { ...(maybeOptions ?? {}), sampleRate: optionsOrSampleRate }
      : optionsOrSampleRate ?? {};
  const rawSr = options.sampleRate ?? 44100;
  if (!Number.isFinite(rawSr) || rawSr <= 0) {
    throw new RangeError(`Invalid WAV sampleRate: ${String(options.sampleRate)}`);
  }
  const sampleRate = Math.round(rawSr);
  if (sampleRate <= 0) {
    throw new RangeError(`Invalid WAV sampleRate: ${String(options.sampleRate)}`);
  }

  const bitDepth = options.bitDepth ?? 16;
  if (bitDepth !== 16 && bitDepth !== 32) {
    throw new RangeError(`Unsupported WAV bitDepth: ${String(bitDepth)} (expected 16 or 32)`);
  }

  const numChannels = 1;
  const bytesPerSample = bitDepth === 32 ? 4 : 2;
  const audioFormat = bitDepth === 32 ? 3 : 1;
  const numSamples = pcm ? pcm.length : 0;
  const dataSize = numSamples * numChannels * bytesPerSample;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  // RIFF chunk descriptor
  writeAsciiFourCC(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAsciiFourCC(view, 8, 'WAVE');

  // fmt subchunk (16-byte canonical layout)
  writeAsciiFourCC(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, audioFormat, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);

  // data subchunk
  writeAsciiFourCC(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  if (bitDepth === 32) {
    for (let i = 0; i < numSamples; i++) {
      const s = pcm[i];
      view.setFloat32(44 + i * 4, Number.isFinite(s) ? s : 0.0, true);
    }
  } else {
    const useDither = Boolean(options.dither);
    const rand = useDither ? createTpdfPrng(0x243f6a88 ^ numSamples) : null;
    for (let i = 0; i < numSamples; i++) {
      const raw = pcm[i];
      let clamped: number;
      if (Number.isNaN(raw)) {
        clamped = 0.0;
      } else if (raw > 1.0) {
        clamped = 1.0;
      } else if (raw < -1.0) {
        clamped = -1.0;
      } else {
        clamped = raw;
      }

      let scaled = clamped * 32767.0;
      if (rand) {
        scaled += (rand() - rand()) * 0.5;
      }
      // Symmetric zero-DC-bias quantization: +x and -x map to exact opposite integers
      let q = scaled >= 0.0 ? Math.round(scaled) : -Math.round(-scaled);
      if (Object.is(q, -0)) q = 0;
      if (q > 32767) q = 32767;
      else if (q < -32768) q = -32768;
      view.setInt16(44 + i * 2, q, true);
    }
  }

  return new Uint8Array(buffer);
}

// ---------------------------------------------------------------------------
// Praat `.TextGrid` & Audacity/Forced-Alignment `.tsv` Serialization
// ---------------------------------------------------------------------------

function roundTime(t: number): number {
  if (!Number.isFinite(t)) return 0;
  const r = Math.round(t * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function escapePraatString(value: string): string {
  return value.replace(/\0/g, '').replace(/"/g, '""');
}

function extractIntervalBounds(
  item: GroundTruthIntervalLike
): { start: number; end: number; text: string } | null {
  const rawStart = item.xmin ?? item.start;
  const rawEnd = item.xmax ?? item.end;
  if (
    typeof rawStart !== 'number' ||
    typeof rawEnd !== 'number' ||
    !Number.isFinite(rawStart) ||
    !Number.isFinite(rawEnd)
  ) {
    return null;
  }
  const text =
    item.text ??
    item.label ??
    item.phonetic ??
    item.pinyin ??
    item.kana ??
    item.romaji ??
    item.word ??
    '';
  return { start: rawStart, end: rawEnd, text: String(text) };
}

function resolveUnitTier(groundTruth: GroundTruthLike): {
  items: readonly GroundTruthIntervalLike[];
  defaultName: string;
} {
  if (Array.isArray(groundTruth.syllables) && groundTruth.syllables.length > 0) {
    return { items: groundTruth.syllables, defaultName: 'syllables' };
  }
  if (Array.isArray(groundTruth.moras) && groundTruth.moras.length > 0) {
    return { items: groundTruth.moras, defaultName: 'moras' };
  }
  if (Array.isArray(groundTruth.words) && groundTruth.words.length > 0) {
    return { items: groundTruth.words, defaultName: 'words' };
  }
  if (Array.isArray(groundTruth.syllables)) {
    return { items: groundTruth.syllables, defaultName: 'syllables' };
  }
  if (Array.isArray(groundTruth.moras)) {
    return { items: groundTruth.moras, defaultName: 'moras' };
  }
  if (Array.isArray(groundTruth.words)) {
    return { items: groundTruth.words, defaultName: 'words' };
  }
  return { items: [], defaultName: 'syllables' };
}

function inferDomainBounds(
  groundTruth: GroundTruthLike,
  options: TextGridExportOptions
): { xmin: number; xmax: number } {
  let xmin = 0;
  if (typeof options.xmin === 'number' && Number.isFinite(options.xmin)) {
    xmin = options.xmin;
  } else if (typeof groundTruth.xmin === 'number' && Number.isFinite(groundTruth.xmin)) {
    xmin = groundTruth.xmin;
  }

  let maxObserved = xmin;
  if (typeof groundTruth.xmax === 'number' && Number.isFinite(groundTruth.xmax)) {
    maxObserved = Math.max(maxObserved, groundTruth.xmax);
  }
  if (typeof groundTruth.duration === 'number' && Number.isFinite(groundTruth.duration)) {
    maxObserved = Math.max(maxObserved, xmin + groundTruth.duration);
  }

  const scanIntervals = (arr: readonly GroundTruthIntervalLike[] | undefined): void => {
    if (!Array.isArray(arr)) return;
    for (let i = 0; i < arr.length; i++) {
      const b = extractIntervalBounds(arr[i]);
      if (b && b.end > maxObserved) maxObserved = b.end;
    }
  };

  scanIntervals(groundTruth.syllables);
  scanIntervals(groundTruth.moras);
  scanIntervals(groundTruth.words);
  scanIntervals(groundTruth.phones);

  if (Array.isArray(groundTruth.events)) {
    for (let i = 0; i < groundTruth.events.length; i++) {
      const ev = groundTruth.events[i];
      const t = ev.t ?? ev.time ?? ev.number;
      if (typeof t === 'number' && Number.isFinite(t) && t > maxObserved) {
        maxObserved = t;
      }
    }
  }

  const xmax =
    typeof options.xmax === 'number' && Number.isFinite(options.xmax) ? options.xmax : maxObserved;

  const rMin = roundTime(xmin);
  let rMax = roundTime(xmax);
  if (rMax <= rMin) {
    rMax = roundTime(rMin + 0.001);
  }
  return { xmin: rMin, xmax: rMax };
}

function normalizeIntervals(
  rawItems: readonly GroundTruthIntervalLike[],
  xmin: number,
  xmax: number
): NormalizedInterval[] {
  const candidates: NormalizedInterval[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const b = extractIntervalBounds(rawItems[i]);
    if (!b) continue;
    const s = roundTime(Math.max(xmin, Math.min(xmax, b.start)));
    const e = roundTime(Math.max(xmin, Math.min(xmax, b.end)));
    if (e > s + 1e-7) {
      candidates.push({ xmin: s, xmax: e, text: b.text });
    }
  }

  candidates.sort((a, b) => (a.xmin !== b.xmin ? a.xmin - b.xmin : a.xmax - b.xmax));

  const out: NormalizedInterval[] = [];
  let cursor = xmin;
  const SNAP_EPS = 1e-5;

  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    let s = item.xmin;
    let e = item.xmax;

    if (Math.abs(s - cursor) <= SNAP_EPS) {
      s = cursor;
    } else if (s > cursor) {
      out.push({ xmin: cursor, xmax: s, text: '' });
      cursor = s;
    } else {
      s = cursor;
    }

    if (Math.abs(xmax - e) <= SNAP_EPS) {
      e = xmax;
    }

    if (e > s + 1e-7) {
      out.push({ xmin: s, xmax: e, text: item.text });
      cursor = e;
    }
  }

  if (out.length === 0) {
    return [{ xmin, xmax, text: '' }];
  }

  if (cursor < xmax) {
    if (xmax - cursor <= SNAP_EPS) {
      out[out.length - 1].xmax = xmax;
    } else {
      out.push({ xmin: cursor, xmax, text: '' });
    }
  }

  out[0].xmin = xmin;
  for (let i = 1; i < out.length; i++) {
    out[i].xmin = out[i - 1].xmax;
  }
  out[out.length - 1].xmax = xmax;

  return out;
}

function normalizePoints(
  rawEvents: readonly GroundTruthEventLike[],
  xmin: number,
  xmax: number
): NormalizedPoint[] {
  const rawPts: NormalizedPoint[] = [];
  for (let i = 0; i < rawEvents.length; i++) {
    const ev = rawEvents[i];
    const rawT = ev.t ?? ev.time ?? ev.number;
    if (typeof rawT !== 'number' || !Number.isFinite(rawT)) continue;
    const t = roundTime(Math.max(xmin, Math.min(xmax, rawT)));
    const mark = String(ev.label ?? ev.mark ?? ev.text ?? ev.kind ?? '');
    rawPts.push({ number: t, mark });
  }

  rawPts.sort((a, b) => a.number - b.number);

  const merged: NormalizedPoint[] = [];
  for (let i = 0; i < rawPts.length; i++) {
    const pt = rawPts[i];
    if (merged.length > 0 && Math.abs(pt.number - merged[merged.length - 1].number) <= 1e-7) {
      const prev = merged[merged.length - 1];
      if (pt.mark && pt.mark !== prev.mark) {
        prev.mark = prev.mark ? `${prev.mark} / ${pt.mark}` : pt.mark;
      }
    } else {
      merged.push({ number: pt.number, mark: pt.mark });
    }
  }
  return merged;
}

/**
 * Serialize a `groundTruth` timeline into a standard Praat UTF-8 Long Text `.TextGrid`.
 */
export function groundTruthToTextGrid(
  groundTruth: GroundTruthLike,
  options: TextGridExportOptions = {}
): string {
  const safeGt: GroundTruthLike = groundTruth ?? {};
  const { xmin, xmax } = inferDomainBounds(safeGt, options);

  const unitTier = resolveUnitTier(safeGt);
  const syllableTierName = options.syllableTierName ?? unitTier.defaultName;
  const phoneTierName = options.phoneTierName ?? 'phones';
  const eventTierName = options.eventTierName ?? 'events';

  const unitIntervals = normalizeIntervals(unitTier.items, xmin, xmax);
  const phoneIntervals = normalizeIntervals(
    Array.isArray(safeGt.phones) ? safeGt.phones : [],
    xmin,
    xmax
  );

  const hasEventsTier =
    Boolean(options.includeEventsTier) &&
    Array.isArray(safeGt.events) &&
    safeGt.events.length > 0;
  const eventPoints =
    hasEventsTier && safeGt.events ? normalizePoints(safeGt.events, xmin, xmax) : null;

  const tierCount = eventPoints !== null ? 3 : 2;
  const lines: string[] = [
    'File type = "ooTextFile"',
    'Object class = "TextGrid"',
    '',
    `xmin = ${xmin}`,
    `xmax = ${xmax}`,
    'tiers? <exists>',
    `size = ${tierCount}`,
    'item []:',
  ];

  const appendIntervalTier = (
    tierIndex: number,
    name: string,
    intervals: readonly NormalizedInterval[]
  ): void => {
    lines.push(`    item [${tierIndex}]:`);
    lines.push('        class = "IntervalTier"');
    lines.push(`        name = "${escapePraatString(name)}"`);
    lines.push(`        xmin = ${xmin}`);
    lines.push(`        xmax = ${xmax}`);
    lines.push(`        intervals: size = ${intervals.length}`);
    for (let i = 0; i < intervals.length; i++) {
      const iv = intervals[i];
      lines.push(`        intervals [${i + 1}]:`);
      lines.push(`            xmin = ${iv.xmin}`);
      lines.push(`            xmax = ${iv.xmax}`);
      lines.push(`            text = "${escapePraatString(iv.text)}"`);
    }
  };

  appendIntervalTier(1, syllableTierName, unitIntervals);
  appendIntervalTier(2, phoneTierName, phoneIntervals);

  if (eventPoints !== null) {
    lines.push('    item [3]:');
    lines.push('        class = "TextTier"');
    lines.push(`        name = "${escapePraatString(eventTierName)}"`);
    lines.push(`        xmin = ${xmin}`);
    lines.push(`        xmax = ${xmax}`);
    lines.push(`        points: size = ${eventPoints.length}`);
    for (let i = 0; i < eventPoints.length; i++) {
      const pt = eventPoints[i];
      lines.push(`        points [${i + 1}]:`);
      lines.push(`            number = ${pt.number}`);
      lines.push(`            mark = "${escapePraatString(pt.mark)}"`);
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Export `groundTruth` intervals as `start\tend\tlabel` TSV lines
 * compatible with Audacity Label Tracks and forced-alignment evaluation scripts.
 */
export function groundTruthToTsv(
  groundTruth: GroundTruthLike,
  options: TsvExportOptions = {}
): string {
  const safeGt: GroundTruthLike = groundTruth ?? {};
  const tier = options.tier ?? 'phones';
  const includeEmpty = Boolean(options.includeEmpty);

  const rawItems: readonly GroundTruthIntervalLike[] =
    tier === 'units'
      ? resolveUnitTier(safeGt).items
      : Array.isArray(safeGt.phones)
        ? safeGt.phones
        : resolveUnitTier(safeGt).items;

  const extracted: NormalizedInterval[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const b = extractIntervalBounds(rawItems[i]);
    if (!b) continue;
    const s = roundTime(b.start);
    const e = roundTime(b.end);
    if (e <= s + 1e-7) continue;
    const cleanLabel = b.text.replace(/[\t\r\n\0]+/g, ' ').trim();
    if (!includeEmpty && cleanLabel.length === 0) continue;
    extracted.push({ xmin: s, xmax: e, text: cleanLabel });
  }

  extracted.sort((a, b) => (a.xmin !== b.xmin ? a.xmin - b.xmin : a.xmax - b.xmax));

  if (extracted.length === 0) {
    return '';
  }

  const rows = new Array<string>(extracted.length);
  for (let i = 0; i < extracted.length; i++) {
    const iv = extracted[i];
    rows[i] = `${iv.xmin.toFixed(6)}\t${iv.xmax.toFixed(6)}\t${iv.text}`;
  }
  return `${rows.join('\n')}\n`;
}
