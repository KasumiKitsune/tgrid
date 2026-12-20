import wasmUrl from '../wasm-pkg/tg_wasm_bg.wasm?url';
import { setModelBridgeHooks } from '../plugins/modelStore';
import { executeWasmRpc, initWasmRuntime } from './wasmExecutor';
import { WasmWorkerClient } from './wasmWorkerClient';
import type {
  PackedAudioAnalysisRpcResult,
  PackedVadChunkRpcResult,
  VadTrackBuffers,
  WasmRpcMethod
} from './wasmRpcProtocol';
import type {
  AcousticSnapPeak,
  AcousticSnapResult,
  AcousticSplitParams,
  AcousticSplitResult,
  ActiveModelsInfo,
  AudioAnalysisSummary,
  AudioSummary,
  CollectionFormat,
  CollectionItem,
  ContourBox,
  ContourPath,
  CorpusDirScanResult,
  DroppedPathInfo,
  EngineInfo,
  FinetuneEpochMetrics,
  FinetuneOutputResult,
  FinetunePrepareSummary,
  FinetuneSampleStats,
  FinetuneSessionConfig,
  FormantPoint,
  IntensityPoint,
  IpaCandidate,
  IpaConvertResult,
  IpaSymbolInfo,
  LinearSeg,
  ModelProfileMeta,
  NativeFileFilter,
  NativeFileStat,
  NativeOpenedFile,
  ParseOptions,
  ParseOutcome,
  ParseRepairIssue,
  ParsedDocument,
  PitchPoint,
  PlatformBridge,
  PraatMatch,
  SliceOptions,
  SpectrogramRgbaResult,
  TextGrid,
  TextGridFormat,
  TierDiagnostics,
  VadParams,
  VadPosteriorTrack,
  VadSegmentResult,
  YunlongStepResult,
  ZipEntryInput
} from './types';

const PACKED_AUDIO_ANALYSIS_MAGIC = 0x53414754; // "TGAS" little-endian
const PACKED_AUDIO_ANALYSIS_VERSION = 1;
const PACKED_AUDIO_ANALYSIS_HEADER_BYTES = 80;
const HOST_IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * Unpacks a little-endian binary frame emitted by `tg-wasm::{load_pcm_session_packed,
 * load_wav_session_packed, compute_session_acoustics_packed}` into an `AudioAnalysisSummary`.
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

function resolveAudioAnalysisRpcResult(res: PackedAudioAnalysisRpcResult): AudioAnalysisSummary {
  if (res.kind === 'packed') {
    return unpackAudioAnalysisSummaryLe(new Uint8Array(res.buffer));
  }
  return res.summary;
}

function unpackVadPosteriorChunkLe(packed: Uint8Array): VadPosteriorTrack {
  if (packed.byteLength < 16) {
    return {
      hopMs: 10,
      originSec: 0,
      numFrames: 0,
      pVad: new Uint8Array(0),
      pObstruent: new Uint8Array(0),
      pStopCl: new Uint8Array(0)
    };
  }
  const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const hopMs = dv.getUint32(0, true);
  const numFrames = dv.getUint32(4, true);
  const originSec = dv.getFloat64(8, true);
  const o1 = 16;
  const o2 = o1 + numFrames;
  const o3 = o2 + numFrames;
  const o4 = o3 + numFrames;
  if (o4 > packed.byteLength) {
    throw new Error('Truncated packed VAD posterior chunk');
  }
  return {
    hopMs,
    originSec,
    numFrames,
    pVad: packed.subarray(o1, o2),
    pObstruent: packed.subarray(o2, o3),
    pStopCl: packed.subarray(o3, o4)
  };
}

function unpackRgba(packed: Uint8Array): SpectrogramRgbaResult {
  if (packed.length < 8) {
    return { width: 0, height: 0, rgba: new Uint8ClampedArray(0) };
  }
  const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const width = dv.getUint32(0, false);
  const height = dv.getUint32(4, false);
  const rgba = new Uint8ClampedArray(packed.buffer, packed.byteOffset + 8, packed.byteLength - 8);
  return { width, height, rgba };
}

/**
 * Unpacks `[u32 meta_json_len LE][meta_json utf-8][tgnn_bytes...]` emitted by
 * `tg-wasm::finetune_finish_session` (unified Little-Endian header matching `src-tauri`).
 */
function unpackFinetuneFinish(packed: Uint8Array): FinetuneOutputResult {
  if (packed.byteLength < 4) {
    throw new Error('Invalid finetune finish payload');
  }
  const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const metaLen = dv.getUint32(0, true);
  const metaEnd = 4 + metaLen;
  if (metaEnd > packed.byteLength) {
    throw new Error('Truncated finetune finish metadata');
  }
  const metaJson = new TextDecoder('utf-8').decode(packed.subarray(4, metaEnd));
  const meta = JSON.parse(metaJson) as Omit<FinetuneOutputResult, 'tgnnBytes'>;
  const tgnnBytes = packed.slice(metaEnd);
  return {
    ...meta,
    tgnnBytes
  };
}

const warnedDesktopOnlyMethods = new Set<string>();

function looksLikeBomlessUtf16(bytes: Uint8Array): boolean {
  const checkWindow = (limit: number): boolean => {
    const len = Math.min(bytes.length, limit);
    const totalPairs = Math.floor(len / 2);
    if (totalPairs < 2) return false;
    let beAscii = 0;
    let leAscii = 0;
    for (let i = 0; i + 1 < len; i += 2) {
      const b0 = bytes[i];
      const b1 = bytes[i + 1];
      if (b0 === 0 && b1 !== 0 && b1 < 0x80) {
        beAscii++;
      } else if (b1 === 0 && b0 !== 0 && b0 < 0x80) {
        leAscii++;
      }
    }
    const dom = Math.max(beAscii, leAscii);
    const opp = Math.min(beAscii, leAscii);
    return (
      dom >= 2 &&
      dom * 10 >= totalPairs * 3 &&
      (opp === 0 || (opp * 20 <= totalPairs && opp * 6 <= dom))
    );
  };
  return checkWindow(256) || checkWindow(1024);
}

type WebLegacyEncoding = 'gb18030' | 'shift_jis' | 'big5' | 'euc-kr' | 'windows-1252';

interface WebDecodeResult {
  bytes: Uint8Array;
  transcoded: boolean;
  detectedEncoding?: string;
  encodingConfidence?: number;
  hadEncodingReplacements?: boolean;
  forced?: boolean;
  overrideWasmForcedEncoding?: boolean;
}

const WEB_LEGACY_CANDIDATES: readonly WebLegacyEncoding[] = [
  'gb18030',
  'shift_jis',
  'big5',
  'euc-kr',
  'windows-1252'
];

const COMMON_SIMPLIFIED_CJK = new Set(
  '的一是不了在人有我他这个们中来上大为和国地到以说时要就出会可也你对生能而子那得于着下自之年过发后作里用道行所然家种事成方多经么去法学如都同现当没动面起看定天分还进好小部其些主样理心她本前开但因只从想实日军者意无力它与长把机十民第公此已工使情明性知全三又关点正业外将两高间由问很最重并物手应战向头文体政美相见被利什二等产或新己制身果加西斯月话合回特代内信表化老给世位次度门任常先海通教儿原东声提立及比员解水名真论处走义各入几口认条平系气题活尔更别打女变四神总何电数安少报才结反受目太量再感建务做接必场件计管期市直德资命山金指克许统区保至队形社便空决治展马科司五基眼书非则听白却界达光放强即像难且权思王象完设式色路记南品住告类求据程北边死张该交规万取拉格望觉术领共确传师观清今切院让识候带导争运笑飞风步改收根干造言联持组每济车亲极林服快办议往元英士证近失转夫令布复包江音调字词句段语停顿静音辅母韵标京'
);

const COMMON_TRADITIONAL_CJK = new Set(
  '體國學語聲調說時會這們來為過發後種經麼現當動開實無長機點業兩高間問最重應戰見產製華話內電數報結愛萬規觀識導運飛車親辦議證轉復書聽寫讀廣東臺灣臺北粵閩客標註音韻詞彙區間層級邊界時間檔選單設定顯示編輯'
);

const COMMON_HANGUL = new Set(
  '이다는은가에의를를하한고지도로서수있기사어그아나시보대제정안녕세요감음성조말글한국어자모발화구간층경계시간단문장표기시작끝없것등중전후내외상하좌우소'
);

const PRAAT_PREFIX_MARKERS = [
  'ooTextFile',
  'TextGrid',
  'IntervalTier',
  'TextTier',
  'Collection',
  'xmin',
  'xmax',
  'tiers?',
  'item [',
  'item[',
  '&lt;exists&gt;',
  'Praat chronological'
];

const PRAAT_STRUCTURAL_MARKERS = [
  'ooTextFile',
  'TextGrid',
  'IntervalTier',
  'TextTier',
  'Collection',
  'xmin',
  'xmax',
  'tiers?',
  'item [',
  'intervals [',
  'points [',
  'text =',
  'mark =',
  'number =',
  '&lt;exists&gt;'
];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Matches `tg_core::recovery::compute_bytes_hash` (`{crc32:08x}{fnv1a64:016x}`)
 * so `originalBytesHash` is identical across Tauri and Web/WASM even when Web
 * pre-transcodes legacy CJK encodings before calling WASM.
 */
function computeOriginalBytesHash(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  let fnv = 0xcbf29ce484222325n;
  const fnvPrime = 0x100000001b3n;
  const mask64 = 0xffffffffffffffffn;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    crc = CRC32_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
    fnv = ((fnv ^ BigInt(b)) * fnvPrime) & mask64;
  }
  const crcHex = ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
  const fnvHex = fnv.toString(16).padStart(16, '0');
  return `${crcHex}${fnvHex}`;
}

function isBinaryPraatBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x6f &&
    bytes[1] === 0x6f &&
    bytes[2] === 0x42 &&
    bytes[3] === 0x69 &&
    bytes[4] === 0x6e &&
    bytes[5] === 0x61 &&
    bytes[6] === 0x72 &&
    bytes[7] === 0x79 &&
    bytes[8] === 0x46 &&
    bytes[9] === 0x69 &&
    bytes[10] === 0x6c &&
    bytes[11] === 0x65
  );
}

function normalizeForcedCjkEncoding(raw: string): 'gb18030' | 'big5' | 'shift_jis' | 'euc-kr' | null {
  switch (raw) {
    case 'gb18030':
    case 'gbk':
    case 'gb2312':
      return 'gb18030';
    case 'big5':
      return 'big5';
    case 'shift_jis':
    case 'shift-jis':
    case 'sjis':
      return 'shift_jis';
    case 'euc-kr':
    case 'euckr':
      return 'euc-kr';
    default:
      return null;
  }
}

function hasPraatMarkersInPrefix(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 4096);
  let ascii = '';
  for (let i = 0; i < limit; i++) {
    const b = bytes[i];
    ascii += b < 0x80 ? String.fromCharCode(b) : ' ';
  }
  const lower = ascii.toLowerCase();
  for (const marker of PRAAT_PREFIX_MARKERS) {
    if (lower.includes(marker.toLowerCase())) {
      return true;
    }
  }
  return false;
}

function extractScoringSample(bytes: Uint8Array): Uint8Array {
  const maxSample = 65536;
  if (bytes.length <= maxSample) return bytes;
  let end = maxSample;
  for (let i = maxSample - 1; i >= maxSample - 4096 && i > 0; i--) {
    if (bytes[i] === 0x0a) {
      end = i + 1;
      break;
    }
  }
  return bytes.subarray(0, end);
}

function scoreLegacyCandidate(
  enc: WebLegacyEncoding,
  sample: Uint8Array,
  rawQuoteCount: number,
  isolatedHighCount: number,
  adjacentHighCount: number
): { enc: WebLegacyEncoding; score: number; replCount: number } {
  let decoded: string;
  try {
    decoded = new TextDecoder(enc, { fatal: false }).decode(sample);
  } catch {
    return { enc, score: -1e9, replCount: sample.length };
  }

  let replCount = 0;
  let ctrlCount = 0;
  let decodedQuoteCount = 0;
  let cjkUnified = 0;
  let cjkExtOrPua = 0;
  let cjkPunct = 0;
  let kana = 0;
  let halfKana = 0;
  let hangul = 0;
  let commonSimplifiedHit = 0;
  let commonTraditionalHit = 0;
  let commonHangulHit = 0;
  let latinAccentLetter = 0;
  let latinSymbolOdd = 0;

  for (const ch of decoded) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x22) {
      decodedQuoteCount++;
      continue;
    }
    if (cp < 0x80) {
      if (cp < 0x20 && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) {
        ctrlCount++;
      } else if (cp === 0x7f) {
        ctrlCount++;
      }
      continue;
    }
    if (cp === 0xfffd) {
      replCount++;
      continue;
    }
    if (cp <= 0x9f) {
      ctrlCount++;
      continue;
    }
    if (cp >= 0x4e00 && cp <= 0x9fff) {
      cjkUnified++;
      if (COMMON_SIMPLIFIED_CJK.has(ch)) commonSimplifiedHit++;
      if (COMMON_TRADITIONAL_CJK.has(ch)) commonTraditionalHit++;
    } else if (
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0xe000 && cp <= 0xf8ff) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      cp >= 0x20000
    ) {
      cjkExtOrPua++;
    } else if ((cp >= 0x3000 && cp <= 0x303f) || (cp >= 0xff01 && cp <= 0xff60)) {
      cjkPunct++;
    } else if (cp >= 0x3040 && cp <= 0x30ff) {
      kana++;
    } else if (cp >= 0xff65 && cp <= 0xff9f) {
      halfKana++;
    } else if (cp >= 0xac00 && cp <= 0xd7af) {
      hangul++;
      if (COMMON_HANGUL.has(ch)) commonHangulHit++;
    } else if (
      (cp >= 0x00c0 && cp <= 0x00ff && cp !== 0x00d7 && cp !== 0x00f7) ||
      cp === 0x0152 ||
      cp === 0x0153 ||
      cp === 0x0160 ||
      cp === 0x0161 ||
      cp === 0x0178 ||
      cp === 0x017d ||
      cp === 0x017e
    ) {
      latinAccentLetter++;
    } else if ((cp >= 0x00a0 && cp <= 0x00bf) || cp === 0x00d7 || cp === 0x00f7) {
      latinSymbolOdd++;
    }
  }

  let praatHits = 0;
  const lower = decoded.toLowerCase();
  for (const marker of PRAAT_STRUCTURAL_MARKERS) {
    if (lower.includes(marker.toLowerCase())) {
      praatHits++;
    }
  }

  let score =
    praatHits * 4 -
    replCount * 60 -
    ctrlCount * 20 -
    Math.abs(rawQuoteCount - decodedQuoteCount) * 40;

  const onlyIsolatedHighBytes = isolatedHighCount > 0 && adjacentHighCount === 0;

  if (enc === 'gb18030') {
    score +=
      cjkUnified * 3 +
      cjkPunct * 2 +
      commonSimplifiedHit * 8 -
      cjkExtOrPua * 4 -
      kana * 1;
    if (onlyIsolatedHighBytes) score -= 30;
  } else if (enc === 'big5') {
    score +=
      cjkUnified * 2.8 +
      cjkPunct * 2 +
      commonTraditionalHit * 10 +
      commonSimplifiedHit * 2 -
      cjkExtOrPua * 5;
    if (onlyIsolatedHighBytes) score -= 30;
  } else if (enc === 'shift_jis') {
    score += kana * 10 + cjkUnified * 2.5 + cjkPunct * 2 - halfKana * 4 - cjkExtOrPua * 4;
    if (kana === 0 && halfKana > cjkUnified) score -= 25;
  } else if (enc === 'euc-kr') {
    score +=
      hangul * 3 +
      commonHangulHit * 10 +
      cjkUnified * 1.5 +
      cjkPunct * 1.5 -
      cjkExtOrPua * 4;
    if (onlyIsolatedHighBytes) score -= 30;
  } else if (enc === 'windows-1252') {
    const isolatedLatinMatches =
      decoded.match(/[A-Za-z][\u00C0-\u00FF]|[\u00C0-\u00FF][A-Za-z]/g)?.length ?? 0;
    const consecutiveHighMatches = decoded.match(/[\u00A0-\u00FF]{2,}/g)?.length ?? 0;
    score +=
      isolatedLatinMatches * 8 +
      latinAccentLetter * 1.5 -
      latinSymbolOdd * 4 -
      consecutiveHighMatches * 6;
    if (onlyIsolatedHighBytes) score += 20;
  }

  return { enc, score, replCount };
}

/**
 * Web-side multi-encoding detector & transcoder using browser/Node native `TextDecoder`
 * (keeping WASM binary overhead at 0 KB since wasm32 disables `legacy-cjk-encoding`).
 *
 * - Passes binary Praat (`ooBinaryFile`), UTF-16 BOM / BOM-less UTF-16, UTF-8 BOM, and valid UTF-8
 *   directly to Rust/WASM.
 * - Handles forced legacy CJK encodings (`gb18030` / `big5` / `shift_jis` / `euc-kr`) by decoding
 *   in JS and re-encoding to UTF-8 for WASM.
 * - For non-UTF-8 8-bit Praat files (inspecting the first ~4 KB for Praat markers), scores
 *   `['gb18030', 'shift_jis', 'big5', 'euc-kr', 'windows-1252']` and transcodes the winner to UTF-8.
 */
export function decodePraatBytesForWeb(
  bytes: Uint8Array,
  forcedEncoding?: string | null
): WebDecodeResult {
  if (bytes.length === 0 || isBinaryPraatBytes(bytes)) {
    return { bytes, transcoded: false };
  }

  const trimmedForced = forcedEncoding?.trim().toLowerCase();
  if (trimmedForced) {
    const cjkEnc = normalizeForcedCjkEncoding(trimmedForced);
    if (!cjkEnc) {
      // utf-8, utf-16le, utf-16be, windows-1252 (and unsupported errors) are handled natively by Rust
      return { bytes, transcoded: false };
    }
    const decoded = new TextDecoder(cjkEnc, { fatal: false }).decode(bytes);
    const hadEncodingReplacements = decoded.includes('\uFFFD');
    return {
      bytes: new TextEncoder().encode(decoded),
      transcoded: true,
      detectedEncoding: cjkEnc,
      encodingConfidence: 1.0,
      hadEncodingReplacements,
      forced: true,
      overrideWasmForcedEncoding: true
    };
  }

  // Pass UTF-16BE / UTF-16LE / UTF-8 BOM directly to Rust
  if (
    (bytes.length >= 2 &&
      ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe))) ||
    (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
  ) {
    return { bytes, transcoded: false };
  }

  // Pass BOM-less UTF-16 directly to Rust (including lossy recovery for odd-tail / lone surrogates)
  if (looksLikeBomlessUtf16(bytes)) {
    return { bytes, transcoded: false };
  }

  // Fast path: pure ASCII needs no re-encoding
  let hasHighByte = false;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] >= 0x80) {
      hasHighByte = true;
      break;
    }
  }
  if (!hasHighByte) {
    return { bytes, transcoded: false };
  }

  // Valid UTF-8 passes straight to Rust
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { bytes, transcoded: false };
  } catch {
    // Non-UTF-8 8-bit legacy text: inspect first ~4 KB for Praat markers
  }

  if (!hasPraatMarkersInPrefix(bytes)) {
    return { bytes, transcoded: false };
  }

  const sample = extractScoringSample(bytes);
  let rawQuoteCount = 0;
  let isolatedHighCount = 0;
  let adjacentHighCount = 0;
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i];
    if (b === 0x22) {
      rawQuoteCount++;
    } else if (b >= 0x80) {
      const prevHigh = i > 0 && sample[i - 1] >= 0x80;
      const nextHigh = i + 1 < sample.length && sample[i + 1] >= 0x80;
      if (prevHigh || nextHigh) {
        adjacentHighCount++;
      } else {
        isolatedHighCount++;
      }
    }
  }

  const scored = WEB_LEGACY_CANDIDATES.map((enc) =>
    scoreLegacyCandidate(enc, sample, rawQuoteCount, isolatedHighCount, adjacentHighCount)
  ).sort((a, b) => b.score - a.score);

  const winner = scored[0];
  const runnerUp = scored[1];
  const decodedFull = new TextDecoder(winner.enc, { fatal: false }).decode(bytes);
  const hadEncodingReplacements = decodedFull.includes('\uFFFD');
  const margin = winner.score - (runnerUp ? runnerUp.score : 0);

  let confidence: number;
  if (hadEncodingReplacements) {
    confidence = 0.55;
  } else if (
    margin >= 10 ||
    (winner.enc === 'windows-1252' && isolatedHighCount > 0 && adjacentHighCount === 0)
  ) {
    confidence = Number(Math.min(0.96, 0.85 + Math.min(0.11, Math.max(0, margin) / 150)).toFixed(2));
  } else if (margin >= 4) {
    confidence = 0.78;
  } else {
    confidence = 0.65;
  }

  return {
    bytes: new TextEncoder().encode(decodedFull),
    transcoded: true,
    detectedEncoding: winner.enc,
    encodingConfidence: confidence,
    hadEncodingReplacements,
    forced: false,
    overrideWasmForcedEncoding: false
  };
}

function buildWebLegacyEncodingIssue(decoded: WebDecodeResult): ParseRepairIssue {
  const enc = decoded.detectedEncoding || 'windows-1252';
  const encLabel = enc.toUpperCase();
  const confidence = decoded.encodingConfidence ?? 0.65;
  const hadRepl = Boolean(decoded.hadEncodingReplacements);
  const severity = confidence >= 0.85 && !hadRepl ? 'safeAuto' : 'heuristicLossy';
  return {
    id: 'L1_LEGACY_ENCODING#1',
    code: 'L1_LEGACY_ENCODING',
    category: 'encoding',
    severity,
    summary: decoded.forced
      ? `已按指定编码 ${encLabel} 重新解码`
      : `检测到非 UTF-8 历史编码（${encLabel}）`,
    detail: hadRepl
      ? `按 ${encLabel} 解码时出现替换字符（U+FFFD），建议在恢复面板中切换编码重试。`
      : decoded.forced
        ? `已按指定的 ${encLabel} 编码解码并转为 UTF-8 解析。`
        : `文件非有效 UTF-8，已自动按 ${encLabel}（置信度 ${Math.round(confidence * 100)}%）解码。`,
    span: null,
    tierIndex: null,
    itemIndex: null,
    beforeSnippet: null,
    afterSnippet: null,
    applied: true,
    configurableStrategies: ['gb18030', 'big5', 'shift_jis', 'euc-kr', 'windows-1252', 'utf-8'],
    selectedStrategy: enc
  };
}

function warnDesktopOnly(method: string, detail?: string): void {
  if (!import.meta.env?.DEV || warnedDesktopOnlyMethods.has(method)) return;
  warnedDesktopOnlyMethods.add(method);
  const suffix = detail ? ` ${detail}` : '';
  console.warn(
    `[WebWasmBridge] ${method}() is desktop-only and unsupported in Web/WASM mode.${suffix}`
  );
}

function resolveWasmUrlForWorker(url: string): string {
  if (url.startsWith('data:') || url.startsWith('blob:') || /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(url)) {
    return url;
  }
  if (typeof location !== 'undefined' && typeof location.href === 'string' && location.href) {
    try {
      return new URL(url, location.href).href;
    } catch {
      return url;
    }
  }
  return url;
}

export interface WebWasmBridgeOptions {
  /** Optional custom worker factory (primarily for unit tests). */
  createWorker?: () => Worker | Promise<Worker>;
  /** Force direct in-thread WASM execution instead of spawning a Web Worker. */
  disableWorker?: boolean;
}

export class WebWasmBridge implements PlatformBridge {
  readonly kind = 'wasm' as const;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private hooksRegistered = false;
  private workerClient: WasmWorkerClient | null = null;
  private useDirectFallback = false;
  private initGeneration = 0;
  private readonly options: WebWasmBridgeOptions;

  constructor(options: WebWasmBridgeOptions = {}) {
    this.options = options;
  }

  get executionMode(): 'worker' | 'direct' {
    return this.workerClient && this.workerClient.isAlive ? 'worker' : 'direct';
  }

  get pendingRpcCount(): number {
    return this.workerClient?.pendingCount ?? 0;
  }

  dispose(): void {
    this.initGeneration += 1;
    if (this.workerClient) {
      const client = this.workerClient;
      this.workerClient = null;
      client.dispose();
    }
    this.initialized = false;
    this.initPromise = null;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (!this.initPromise) {
      this.initPromise = this.doInit().catch((err) => {
        // Clear cached promise on failure so subsequent init() calls can retry cleanly.
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  private async spawnWorkerIfAvailable(): Promise<Worker | null> {
    if (this.options.disableWorker || this.useDirectFallback) {
      return null;
    }
    if (!this.options.createWorker && typeof Worker === 'undefined') {
      this.useDirectFallback = true;
      return null;
    }
    try {
      if (this.options.createWorker) {
        return await this.options.createWorker();
      }
      const mod = await import('./wasmWorker?worker&inline');
      return new mod.default();
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.warn(
          '[WebWasmBridge] Web Worker creation failed; falling back to direct in-thread WASM.',
          err
        );
      }
      this.useDirectFallback = true;
      return null;
    }
  }

  private async doInit(): Promise<void> {
    const gen = this.initGeneration;
    const worker = await this.spawnWorkerIfAvailable();
    if (gen !== this.initGeneration) {
      if (worker) {
        try {
          worker.terminate();
        } catch {
          // Ignore terminate errors during disposed init
        }
      }
      return;
    }

    if (worker) {
      const client = new WasmWorkerClient(worker, {
        onCrash: () => {
          if (this.workerClient === client) {
            this.workerClient = null;
            this.initialized = false;
            this.initPromise = null;
          }
        }
      });
      this.workerClient = client;
      try {
        await client.call<void>('init', [resolveWasmUrlForWorker(wasmUrl)]);
      } catch (err) {
        client.dispose();
        if (this.workerClient === client) {
          this.workerClient = null;
        }
        if (gen !== this.initGeneration) {
          return;
        }
        if (import.meta.env?.DEV) {
          console.warn(
            '[WebWasmBridge] Web Worker init RPC failed; falling back to direct in-thread WASM.',
            err
          );
        }
        this.useDirectFallback = true;
        await initWasmRuntime(wasmUrl);
      }
    } else {
      await initWasmRuntime(wasmUrl);
    }

    if (gen !== this.initGeneration) {
      if (this.workerClient) {
        const client = this.workerClient;
        this.workerClient = null;
        client.dispose();
      }
      return;
    }

    this.initialized = true;
    if (!this.hooksRegistered) {
      this.hooksRegistered = true;
      setModelBridgeHooks({
        setActiveSegModelBytes: (bytes: Uint8Array, profileId?: string) =>
          this.setActiveSegModelBytes(profileId?.trim() || 'custom-seg', bytes),
        setActiveVadModelBytes: (bytes: Uint8Array, profileId?: string) =>
          this.setActiveVadModelBytes(profileId?.trim() || 'custom-vad', bytes),
        resetBuiltinModel: (kind) => this.resetBuiltinModel(kind),
        inspectTgnnBytes: async (bytes) => {
          const meta = await this.inspectTgnnBytes(bytes);
          return {
            kind: meta.kind,
            modelTag: meta.modelTag,
            sizeBytes: meta.byteLen
          };
        }
      });
    }
  }

  private async invoke<T>(
    method: WasmRpcMethod,
    args: unknown[] = [],
    transfer?: Transferable[]
  ): Promise<T> {
    await this.init();
    if (this.workerClient && this.workerClient.isAlive) {
      return this.workerClient.call<T>(method, args, transfer);
    }
    await initWasmRuntime(wasmUrl);
    const out = await executeWasmRpc(method, args);
    return out.result as T;
  }

  async getEngineInfo(): Promise<EngineInfo> {
    return this.invoke<EngineInfo>('engineInfo');
  }

  async parsePraatFile(bytes: Uint8Array, filename: string): Promise<ParsedDocument> {
    const decoded = decodePraatBytesForWeb(bytes);
    return this.invoke<ParsedDocument>('parsePraat', [decoded.bytes, filename]);
  }

  async parsePraatFileWithRecovery(
    bytes: Uint8Array,
    filename?: string,
    options?: ParseOptions
  ): Promise<ParseOutcome> {
    const decoded = decodePraatBytesForWeb(bytes, options?.forcedEncoding);
    const effectiveOptions: ParseOptions = decoded.overrideWasmForcedEncoding
      ? { ...(options ?? {}), forcedEncoding: 'utf-8' }
      : (options ?? {});
    const outcome = await this.invoke<ParseOutcome>('parsePraatWithRecovery', [
      decoded.bytes,
      filename ?? undefined,
      JSON.stringify(effectiveOptions)
    ]);

    if (decoded.transcoded) {
      outcome.detectedEncoding = decoded.detectedEncoding ?? outcome.detectedEncoding;
      outcome.encodingConfidence = decoded.encodingConfidence ?? outcome.encodingConfidence;
      outcome.hadEncodingReplacements =
        outcome.hadEncodingReplacements || Boolean(decoded.hadEncodingReplacements);
      outcome.originalBytesHash = computeOriginalBytesHash(bytes);

      const hasLegacyEncodingIssue = outcome.issues.some((i) => i.code === 'L1_LEGACY_ENCODING');
      if (!hasLegacyEncodingIssue) {
        const encodingIssue = buildWebLegacyEncodingIssue(decoded);
        outcome.issues = [encodingIssue, ...outcome.issues];
        if (encodingIssue.severity === 'heuristicLossy') {
          outcome.mode = 'repaired';
        } else if (outcome.mode === 'strict') {
          outcome.mode = 'compatible';
        }
      } else if (outcome.mode === 'strict') {
        outcome.mode = outcome.hadEncodingReplacements ? 'repaired' : 'compatible';
      }
    }

    return outcome;
  }

  async parseTextGrid(bytes: Uint8Array): Promise<TextGrid> {
    const decoded = decodePraatBytesForWeb(bytes);
    return this.invoke<TextGrid>('parseTextGrid', [decoded.bytes]);
  }

  async serializeTextGrid(tg: TextGrid, format: TextGridFormat): Promise<Uint8Array> {
    const buf = await this.invoke<ArrayBuffer>('serializeTextGrid', [JSON.stringify(tg), format]);
    return new Uint8Array(buf);
  }

  async serializeCollection(items: CollectionItem[], format: CollectionFormat): Promise<Uint8Array> {
    const buf = await this.invoke<ArrayBuffer>('serializeCollection', [
      JSON.stringify(items),
      format
    ]);
    return new Uint8Array(buf);
  }

  async sliceTextGrid(tg: TextGrid, opts: SliceOptions): Promise<TextGrid> {
    return this.invoke<TextGrid>('sliceTextGrid', [JSON.stringify(tg), JSON.stringify(opts)]);
  }

  async scanDiagnostics(tg: TextGrid): Promise<TierDiagnostics[]> {
    return this.invoke<TierDiagnostics[]>('scanDiagnostics', [JSON.stringify(tg)]);
  }

  async buildZipStore(entries: ZipEntryInput[]): Promise<Uint8Array> {
    const names = entries.map((e) => e.name);
    const lengths = new Uint32Array(entries.length);
    let total = 0;
    for (let i = 0; i < entries.length; i++) {
      lengths[i] = entries[i].data.length;
      total += entries[i].data.length;
    }
    const flat = new Uint8Array(total);
    let off = 0;
    for (const e of entries) {
      flat.set(e.data, off);
      off += e.data.length;
    }
    // `lengths` and `flat` are newly allocated here and not held by callers, so transferring
    // them to the worker avoids a redundant copy without detaching any caller-owned buffers.
    const buf = await this.invoke<ArrayBuffer>(
      'buildZipStore',
      [JSON.stringify(names), lengths, flat],
      [lengths.buffer, flat.buffer]
    );
    return new Uint8Array(buf);
  }

  async decodePraatTrigraphs(input: string): Promise<IpaConvertResult> {
    return this.invoke<IpaConvertResult>('decodePraatTrigraphs', [input]);
  }

  async encodePraatTrigraphs(input: string): Promise<IpaConvertResult> {
    return this.invoke<IpaConvertResult>('encodePraatTrigraphs', [input]);
  }

  async hasPraatTrigraphs(input: string): Promise<boolean> {
    return this.invoke<boolean>('hasPraatTrigraphs', [input]);
  }

  async getYunlongCandidates(buffer: string): Promise<IpaCandidate[]> {
    return this.invoke<IpaCandidate[]>('getYunlongCandidates', [buffer]);
  }

  async stepYunlongChar(buffer: string, ch: string): Promise<YunlongStepResult> {
    return this.invoke<YunlongStepResult>('stepYunlongChar', [buffer, ch]);
  }

  async getPraatMatches(firstChar?: string): Promise<PraatMatch[]> {
    return this.invoke<PraatMatch[]>('getPraatMatches', [firstChar ?? '']);
  }

  async lookupIpaSymbol(sym: string): Promise<IpaSymbolInfo> {
    return this.invoke<IpaSymbolInfo>('lookupIpaSymbol', [sym]);
  }

  async summarizeAudio(samples: Float32Array, sampleRate: number): Promise<AudioSummary> {
    return this.invoke<AudioSummary>('summarizeAudio', [samples, Math.round(sampleRate)]);
  }

  async summarizeAudioSession(sessionId: number): Promise<AudioSummary> {
    return this.invoke<AudioSummary>('summarizeAudioSession', [sessionId]);
  }

  async loadPcmSession(
    samples: Float32Array,
    sampleRate: number,
    offset: number
  ): Promise<AudioAnalysisSummary> {
    const res = await this.invoke<PackedAudioAnalysisRpcResult>('loadPcmSession', [
      samples,
      Math.round(sampleRate),
      offset
    ]);
    return resolveAudioAnalysisRpcResult(res);
  }

  async loadPcmSessionLazy(
    samples: Float32Array,
    sampleRate: number,
    offset: number
  ): Promise<AudioAnalysisSummary> {
    return this.invoke<AudioAnalysisSummary>('loadPcmSessionLazy', [
      samples,
      Math.round(sampleRate),
      offset
    ]);
  }

  async loadWavSession(bytes: Uint8Array, offset: number): Promise<AudioAnalysisSummary> {
    const res = await this.invoke<PackedAudioAnalysisRpcResult>('loadWavSession', [bytes, offset]);
    return resolveAudioAnalysisRpcResult(res);
  }

  async loadWavSessionLazy(bytes: Uint8Array, offset: number): Promise<AudioAnalysisSummary> {
    return this.invoke<AudioAnalysisSummary>('loadWavSessionLazy', [bytes, offset]);
  }

  /**
   * Desktop-only: reads a WAV file directly from a native filesystem path.
   * Web/WASM returns `null` so callers fall back to `loadPcmSession()` or `loadWavSession()`.
   */
  async loadWavFileSession(_path: string, _offset: number): Promise<AudioAnalysisSummary | null> {
    warnDesktopOnly('loadWavFileSession', 'Use loadPcmSession() or loadWavSession() instead.');
    return null;
  }

  async loadWavFileSessionLazy(_path: string, _offset: number): Promise<AudioAnalysisSummary | null> {
    warnDesktopOnly('loadWavFileSessionLazy', 'Use loadPcmSessionLazy() or loadWavSessionLazy() instead.');
    return null;
  }

  async computeSessionAcoustics(sessionId: number): Promise<AudioAnalysisSummary> {
    const res = await this.invoke<PackedAudioAnalysisRpcResult>('computeSessionAcoustics', [
      sessionId
    ]);
    return resolveAudioAnalysisRpcResult(res);
  }

  async removeAudioSession(sessionId: number): Promise<void> {
    await this.invoke<void>('removeAudioSession', [sessionId]);
  }

  async clearAudioSession(): Promise<void> {
    await this.invoke<void>('clearAudioSession');
  }

  async renderSpectrogramRgba(
    sessionId: number,
    segs: LinearSeg[],
    bandOriginX: number,
    bandContentW: number,
    specH: number,
    maxFreq: number,
    scale: number,
    dynRange: number,
    paletteKey: string
  ): Promise<SpectrogramRgbaResult> {
    const packedBuf = await this.invoke<ArrayBuffer>('renderSpectrogramRgba', [
      sessionId,
      JSON.stringify(segs),
      bandOriginX,
      bandContentW,
      specH,
      maxFreq,
      scale,
      dynRange,
      paletteKey
    ]);
    return unpackRgba(new Uint8Array(packedBuf));
  }

  async computeBandContours(
    sessionId: number,
    segs: LinearSeg[],
    bandOriginX: number,
    bandContentW: number,
    maxFreq: number,
    cols: number,
    rows: number,
    dynRange: number,
    smooth: boolean,
    box: ContourBox,
    levels: number,
    paletteKey: string
  ): Promise<ContourPath[]> {
    return this.invoke<ContourPath[]>('computeBandContours', [
      sessionId,
      JSON.stringify(segs),
      bandOriginX,
      bandContentW,
      maxFreq,
      cols,
      rows,
      dynRange,
      smooth,
      JSON.stringify(box),
      levels,
      paletteKey
    ]);
  }

  async computeWaveformPath(
    sessionId: number,
    segs: LinearSeg[],
    y: number,
    h: number
  ): Promise<string> {
    return this.invoke<string>('computeWaveformPath', [sessionId, JSON.stringify(segs), y, h]);
  }

  async findZeroCrossing(sessionId: number, t: number, maxWindowSec: number): Promise<number> {
    return this.invoke<number>('findZeroCrossing', [sessionId, t, maxWindowSec]);
  }

  async alignSplitBoundaries(
    samples: Float32Array,
    params: AcousticSplitParams
  ): Promise<AcousticSplitResult> {
    const normalizedParams: AcousticSplitParams = {
      ...params,
      sampleRate: Math.round(params.sampleRate)
    };
    return this.invoke<AcousticSplitResult>('alignSplitBoundaries', [
      samples,
      JSON.stringify(normalizedParams)
    ]);
  }

  async alignSplitBoundariesSession(
    sessionId: number,
    params: AcousticSplitParams
  ): Promise<AcousticSplitResult> {
    const normalizedParams: AcousticSplitParams = {
      ...params,
      sampleRate: Math.round(params.sampleRate)
    };
    return this.invoke<AcousticSplitResult>('alignSplitBoundariesSession', [
      sessionId,
      JSON.stringify(normalizedParams)
    ]);
  }

  async detectSpeechSegmentsNn(
    samples: Float32Array,
    sampleRate: number,
    params?: VadParams
  ): Promise<VadSegmentResult[]> {
    return this.invoke<VadSegmentResult[]>('detectSpeechSegmentsNn', [
      samples,
      Math.round(sampleRate),
      JSON.stringify(params ?? {})
    ]);
  }

  async detectSpeechSegmentsNnSession(
    sessionId: number,
    params?: VadParams
  ): Promise<VadSegmentResult[]> {
    return this.invoke<VadSegmentResult[]>('detectSpeechSegmentsNnSession', [
      sessionId,
      JSON.stringify(params ?? {})
    ]);
  }

  async extractVadPosteriorsChunk(
    sessionId: number,
    startSec: number,
    endSec: number
  ): Promise<VadPosteriorTrack> {
    const res = await this.invoke<PackedVadChunkRpcResult>('extractVadPosteriorsChunk', [
      sessionId,
      startSec,
      endSec
    ]);
    if (res.kind === 'packed') {
      return unpackVadPosteriorChunkLe(new Uint8Array(res.buffer));
    }
    return {
      hopMs: res.hopMs,
      originSec: res.originSec,
      numFrames: res.numFrames,
      pVad: new Uint8Array(res.pVad),
      pObstruent: new Uint8Array(res.pObstruent),
      pStopCl: new Uint8Array(res.pStopCl)
    };
  }

  async extractVadPosteriorsPcm(
    samples: Float32Array,
    sampleRate: number,
    originSec = 0
  ): Promise<VadPosteriorTrack> {
    const res = await this.invoke<VadTrackBuffers>('extractVadPosteriorsPcm', [
      samples,
      Math.round(sampleRate),
      originSec
    ]);
    return {
      hopMs: res.hopMs,
      originSec: res.originSec,
      numFrames: res.numFrames,
      pVad: new Uint8Array(res.pVad),
      pObstruent: new Uint8Array(res.pObstruent),
      pStopCl: new Uint8Array(res.pStopCl)
    };
  }

  async extractAcousticSnapPeaks(
    samples: Float32Array,
    sampleRate: number,
    samplesOriginSec: number,
    xmin: number,
    xmax: number
  ): Promise<AcousticSnapPeak[]> {
    return this.invoke<AcousticSnapPeak[]>('extractAcousticSnapPeaks', [
      samples,
      Math.round(sampleRate),
      samplesOriginSec,
      xmin,
      xmax
    ]);
  }

  async extractAcousticSnapPeaksSession(
    sessionId: number,
    xmin: number,
    xmax: number
  ): Promise<AcousticSnapPeak[]> {
    return this.invoke<AcousticSnapPeak[]>('extractAcousticSnapPeaksSession', [
      sessionId,
      xmin,
      xmax
    ]);
  }

  async snapAcousticBoundary(
    samples: Float32Array,
    sampleRate: number,
    samplesOriginSec: number,
    targetTimeSec: number,
    windowSec = 0.045
  ): Promise<AcousticSnapResult> {
    return this.invoke<AcousticSnapResult>('snapAcousticBoundary', [
      samples,
      Math.round(sampleRate),
      samplesOriginSec,
      targetTimeSec,
      windowSec
    ]);
  }

  async snapAcousticBoundarySession(
    sessionId: number,
    targetTimeSec: number,
    windowSec = 0.045
  ): Promise<AcousticSnapResult> {
    return this.invoke<AcousticSnapResult>('snapAcousticBoundarySession', [
      sessionId,
      targetTimeSec,
      windowSec
    ]);
  }

  async getBuiltinNnWeightsStatus(): Promise<{ segLoaded: boolean; vadLoaded: boolean }> {
    return this.invoke<{ segLoaded: boolean; vadLoaded: boolean }>('getBuiltinNnWeightsStatus');
  }

  async saveAndRegisterNnWeights(
    kind: 'seg' | 'vad',
    bytes: Uint8Array
  ): Promise<{ ok: boolean; byteLen: number }> {
    return this.invoke<{ ok: boolean; byteLen: number }>('saveAndRegisterNnWeights', [kind, bytes]);
  }

  async setActiveSegModelBytes(profileId: string, bytes: Uint8Array): Promise<ModelProfileMeta> {
    return this.invoke<ModelProfileMeta>('setActiveSegModelBytes', [profileId, bytes]);
  }

  async setActiveVadModelBytes(profileId: string, bytes: Uint8Array): Promise<ModelProfileMeta> {
    return this.invoke<ModelProfileMeta>('setActiveVadModelBytes', [profileId, bytes]);
  }

  async resetBuiltinModel(kind: 'seg' | 'vad'): Promise<void> {
    await this.invoke<void>('resetBuiltinModel', [kind]);
  }

  async inspectTgnnBytes(bytes: Uint8Array): Promise<ModelProfileMeta> {
    return this.invoke<ModelProfileMeta>('inspectTgnnBytes', [bytes]);
  }

  async getActiveModelsInfo(): Promise<ActiveModelsInfo> {
    return this.invoke<ActiveModelsInfo>('getActiveModelsInfo');
  }

  async finetuneCreateSession(
    kind: 'seg' | 'vad',
    config: FinetuneSessionConfig
  ): Promise<number> {
    return this.invoke<number>('finetuneCreateSession', [kind, JSON.stringify(config)]);
  }

  async finetuneAddSamplePcm(
    sessionId: number,
    pcm: Float32Array,
    sampleRate: number,
    phoneBoundsSec: number[],
    sylBoundsSec: number[],
    speechSpansSec: Array<[number, number]>
  ): Promise<FinetuneSampleStats> {
    const phoneBounds = Float64Array.from(phoneBoundsSec);
    const sylBounds = Float64Array.from(sylBoundsSec);
    return this.invoke<FinetuneSampleStats>('finetuneAddSamplePcm', [
      sessionId,
      pcm,
      Math.round(sampleRate),
      phoneBounds,
      sylBounds,
      JSON.stringify(speechSpansSec)
    ]);
  }

  async finetuneAddSampleSession(
    finetuneSessionId: number,
    audioSessionId: number,
    phoneBoundsSec: number[],
    sylBoundsSec: number[],
    speechSpansSec: Array<[number, number]>
  ): Promise<FinetuneSampleStats> {
    const phoneBounds = Float64Array.from(phoneBoundsSec);
    const sylBounds = Float64Array.from(sylBoundsSec);
    return this.invoke<FinetuneSampleStats>('finetuneAddSampleSession', [
      finetuneSessionId,
      audioSessionId,
      phoneBounds,
      sylBounds,
      JSON.stringify(speechSpansSec)
    ]);
  }

  /**
   * Desktop-only: adds a finetuning sample directly from a native WAV path.
   * Web/WASM returns `null` so callers fall back to `finetuneAddSamplePcm()`.
   */
  async finetuneAddSampleWavFile(
    _sessionId: number,
    _wavPath: string,
    _phoneBoundsSec: number[],
    _sylBoundsSec: number[],
    _speechSpansSec: Array<[number, number]>
  ): Promise<FinetuneSampleStats | null> {
    warnDesktopOnly('finetuneAddSampleWavFile', 'Use finetuneAddSamplePcm() instead.');
    return null;
  }

  async finetunePrepareSession(sessionId: number): Promise<FinetunePrepareSummary> {
    return this.invoke<FinetunePrepareSummary>('finetunePrepareSession', [sessionId]);
  }

  async finetuneStepEpoch(sessionId: number): Promise<FinetuneEpochMetrics> {
    return this.invoke<FinetuneEpochMetrics>('finetuneStepEpoch', [sessionId]);
  }

  async finetuneFinishSession(
    sessionId: number,
    modelTag: string
  ): Promise<FinetuneOutputResult> {
    const packedBuf = await this.invoke<ArrayBuffer>('finetuneFinishSession', [
      sessionId,
      modelTag
    ]);
    return unpackFinetuneFinish(new Uint8Array(packedBuf));
  }

  async finetuneDropSession(sessionId: number): Promise<void> {
    await this.invoke<void>('finetuneDropSession', [sessionId]);
  }

  /**
   * Desktop-only: opens a native OS file picker.
   * Web/WASM returns `null` so callers fall back to browser `<input type="file">`.
   */
  async openNativeFileDialog(
    _filters: NativeFileFilter[],
    _options?: { title?: string; multiple?: boolean }
  ): Promise<NativeOpenedFile[] | null> {
    warnDesktopOnly('openNativeFileDialog');
    return null;
  }

  /**
   * Desktop-only: opens a native OS save-file dialog and writes bytes to disk.
   * Web/WASM returns `null` so callers fall back to browser Blob download.
   */
  async saveNativeFileDialog(
    _defaultName: string,
    _filters: NativeFileFilter[],
    _bytes: Uint8Array,
    _options?: { title?: string }
  ): Promise<string | null> {
    warnDesktopOnly('saveNativeFileDialog');
    return null;
  }

  /**
   * Desktop-only: reads a file from an absolute native filesystem path.
   * Web/WASM returns `null` (no direct OS filesystem access).
   */
  async readNativeFile(_path: string): Promise<NativeOpenedFile | null> {
    warnDesktopOnly('readNativeFile');
    return null;
  }

  /**
   * Desktop-only: reads file bytes if the native path exists.
   * Web/WASM returns `null` (no direct OS filesystem access).
   */
  async readNativeFileIfExists(_path: string): Promise<Uint8Array | null> {
    warnDesktopOnly('readNativeFileIfExists');
    return null;
  }

  /**
   * Desktop-only: stats a file on the native filesystem.
   * Web/WASM returns `null` (no direct OS filesystem access).
   */
  async statNativeFile(_path: string): Promise<NativeFileStat | null> {
    warnDesktopOnly('statNativeFile');
    return null;
  }

  /**
   * Desktop-only: inspects dropped OS filesystem paths (files vs directories).
   * Web/WASM returns `null` (browser drop events use `File` / `FileSystemEntry`).
   */
  async inspectDroppedPaths(_paths: string[]): Promise<DroppedPathInfo[] | null> {
    warnDesktopOnly('inspectDroppedPaths');
    return null;
  }

  /**
   * Desktop-only: writes bytes to a native filesystem path.
   * Web/WASM returns `false` (no direct OS filesystem access).
   */
  async writeNativeFile(_path: string, _bytes: Uint8Array): Promise<boolean> {
    warnDesktopOnly('writeNativeFile');
    return false;
  }

  /**
   * Desktop-only: atomically writes bytes to a native filesystem path.
   * Web/WASM returns `false` (no direct OS filesystem access).
   */
  async writeNativeFileAtomic(_path: string, _bytes: Uint8Array): Promise<boolean> {
    warnDesktopOnly('writeNativeFileAtomic');
    return false;
  }

  /**
   * Desktop-only: backs up an existing native file and atomically overwrites it.
   * Web/WASM returns `null` (no direct OS filesystem access).
   */
  async backupAndWriteNativeFileAtomic(
    _filePath: string,
    _bytes: Uint8Array
  ): Promise<{ backupPath: string } | null> {
    warnDesktopOnly('backupAndWriteNativeFileAtomic');
    return null;
  }

  /**
   * Desktop-only: opens a native OS directory picker.
   * Web/WASM returns `null` (browser directory access uses File System Access API / webkitdirectory).
   */
  async openNativeDirectoryDialog(_options?: {
    title?: string;
    defaultPath?: string;
  }): Promise<string | null> {
    warnDesktopOnly('openNativeDirectoryDialog');
    return null;
  }

  /**
   * Desktop-only: scans a native corpus directory on disk.
   * Web/WASM returns `null` (use Web workspace adapter instead).
   */
  async scanCorpusDir(_dir: string): Promise<CorpusDirScanResult | null> {
    warnDesktopOnly('scanCorpusDir');
    return null;
  }

  /**
   * Desktop-only: searches the native filesystem for companion audio next to a TextGrid path.
   * Web/WASM returns `null` (no direct OS filesystem access).
   */
  async findCompanionAudio(_tgPath: string): Promise<string | null> {
    warnDesktopOnly('findCompanionAudio');
    return null;
  }

  /**
   * Desktop-only: reveals a native path in the OS file manager (Explorer/Finder).
   * Web/WASM returns `false`.
   */
  async revealInExplorer(_path: string): Promise<boolean> {
    warnDesktopOnly('revealInExplorer');
    return false;
  }

  async syncManagedPluginDir(): Promise<string | null> {
    return null;
  }

  async readManagedPluginDir(): Promise<null> {
    return null;
  }

  async removeManagedPluginDir(): Promise<void> {
    // No-op on Web/WASM
  }

  async revealManagedPluginDir(): Promise<boolean> {
    warnDesktopOnly('revealManagedPluginDir');
    return false;
  }

  async openExternalUrl(url: string): Promise<void> {
    if (typeof url !== 'string' || !url.trim()) {
      throw new Error('openExternalUrl: URL 不能为空');
    }
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      throw new Error(`openExternalUrl: 无效的 URL：${url}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(
        `openExternalUrl: 仅允许打开 http:// 或 https:// 链接（拒绝协议 ${parsed.protocol}）`
      );
    }
    window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
  }

  /**
   * Desktop-only: reads a CLI file path argument passed at app launch.
   * Web/WASM returns `null`.
   */
  async getLaunchFileArg(): Promise<string | null> {
    warnDesktopOnly('getLaunchFileArg');
    return null;
  }

  async readClipboardText(): Promise<string> {
    return navigator.clipboard.readText();
  }

  async writeClipboardText(text: string): Promise<void> {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {
        // Fall through to execCommand fallback
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } finally {
      document.body.removeChild(ta);
    }
  }

  async revealMainWindow(): Promise<void> {
    // Web mode renders directly in the browser tab; no desktop splash reveal needed.
  }
}
