import type { AudioAnalysisSummary, TextGrid, Tier } from '../../bridge/types';
import {
  IPA_FONT_STACK,
  MONO_FONT_STACK,
  SANS_FONT_STACK,
  decodeTrigraphGlossSync,
  measurePx,
  splitGraphemes
} from '../../layout/richText';
import type {
  PolarRingBand,
  PosterAutoCopy,
  PosterTemplateId
} from './types';

export const POSTER_SANS_STACK = SANS_FONT_STACK;
export const POSTER_CJK_SERIF_STACK =
  '"Source Han Serif SC", "Noto Serif CJK SC", "Noto Serif SC", "Noto Serif CJK TC", "Noto Serif CJK JP", "Songti SC", "STZhongsong", "STSong", "FZXiaoBiaoSong-B05S", "SimSun", "DejaVu Serif", serif';
export const POSTER_DISPLAY_SANS_STACK =
  '"Inter", "Helvetica Neue", "Arial Black", "Segoe UI", "Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
export const POSTER_IPA_STACK = IPA_FONT_STACK;
export const POSTER_MONO_STACK = MONO_FONT_STACK;

// Vinyl core radii (exact Swiss/Braun geometry)
export const VINYL_START_DEG = -72.0;
export const VINYL_TOTAL_DEG = 324.0;
export const VINYL_END_DEG = VINYL_START_DEG + VINYL_TOTAL_DEG; // +252.0 deg
export const VINYL_R_LABEL = 58.0;
export const VINYL_R_WAVE_IN = 68.0;
export const VINYL_R_SPEC_IN = 81.0;
export const VINYL_R_SPEC_OUT = 136.5;
export const VINYL_R_VINYL_EDGE = 144.0;

// Bauhaus core radii (exact Weimar 1923 geometry, spanning full [96..189] band when scaled to R_SPEC1 = 189)
export const BAUHAUS_START_DEG = -106.0;
export const BAUHAUS_TOTAL_DEG = 224.0;
export const BAUHAUS_R_SPEC1 = 144.0;
export const BAUHAUS_R_SPEC0 = (96.0 / 189.0) * BAUHAUS_R_SPEC1;

const COMBINING_RE = /\p{M}/u;
export const IPA_CHAR_RE =
  /[\u00E6\u00E7\u00F0\u00F8\u0127\u014B\u0153\u0188\u0199\u01A5\u01AD\u01C0-\u01C3\u0221\u0234-\u0236\u0241\u0250-\u02AF\u02B0-\u02FF\u0300-\u036F\u03B2\u03B8\u03C7\u1D00-\u1DBF\u1DC4-\u1DC9\u203F\u2C71\uA700-\uA71F\uA7F9\uAB66\uAB67]/;
const IPA_NAME_RE = /ipa|phon|音标|音素|音位|宽式|严式|窄式/i;

const SILENT_TOKEN_RE =
  /^(?:sil|sp|spn|pau|pause|silence|<sil>|<eps>|<p:>|<sp>|\[pause\]|\[sil\]|\[silence\]|\(pause\)|\(sil\)|#+|_+|—+)$/i;

const VAD_TIER_NAME_RE = /^(?:vad|voice[_ -]?activity|speech[_ -]?activity)$/i;
const VAD_LABEL_RE =
  /^(?:speech|sil|sp|spn|voice|voiced|unvoiced|noise|breath|sigh|cough|laugh|chuckle|whisper|music|non[_ -]?speech|pau|pause)$/i;

const PARALING_MAP: Array<[RegExp, string]> = [
  [/^\[?(?:chuckle|laugh|laughter)\]?$/i, '(轻笑)'],
  [/^\[?(?:breath|inhale|exhale)\]?$/i, '(换气)'],
  [/^\[?(?:sigh)\]?$/i, '(叹气)'],
  [/^\[?(?:cough|throat)\]?$/i, '(轻咳)'],
  [/^\[?(?:tsk|click|lip)\]?$/i, '(啧声)'],
  [/^\[?(?:sniff)\]?$/i, '(吸气)']
];

export function escapeXml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtNum(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return '0';
  const s = n.toFixed(digits).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  return s === '-0' ? '0' : s;
}

export function resolvePosterText(raw: string): string {
  if (!raw) return '';
  const decoded = decodeTrigraphGlossSync(raw) ?? raw;
  return decoded.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** True when a raw interval label represents acoustic silence / pause rather than lexical content. */
export function isSilentOrPauseToken(raw: string): boolean {
  const s = resolvePosterText(raw);
  if (!s) return true;
  return SILENT_TOKEN_RE.test(s);
}

/** True when an interval tier is a machine VAD / activity segmentation tier (`speech`/`sil`/`breath`) rather than linguistic text. */
export function isAuxiliaryVadTier(tier: Tier | undefined): boolean {
  if (!tier || tier.kind !== 'intervalTier') return false;
  if (VAD_TIER_NAME_RE.test((tier.name || '').trim())) return true;
  let total = 0;
  let vadHits = 0;
  for (const iv of tier.intervals) {
    const s = resolvePosterText(iv.text);
    if (!s) continue;
    total++;
    if (VAD_LABEL_RE.test(s)) vadHits++;
  }
  return total >= 2 && vadHits / total >= 0.85;
}

/** Clean display tier name without raw snake_case underscores. */
export function cleanPosterTierName(raw: string, fallback = ''): string {
  const s = (raw || '').trim().replace(/[_]+/g, ' ').replace(/\s{2,}/g, ' ');
  return s || fallback;
}

/**
 * Formats an interval label for poster display:
 * - Maps pure silence tokens (`sil`, `sp`, `[pause]`, `<eps>`) to `""`.
 * - Converts paralinguistic stage tags (`[chuckle]`, `[breath]`, `[sigh]`, `[tsk]`) to natural `(轻笑)`, `(换气)`...
 * - Cleans `汉字_粤拼/拼音` tokens (`我_ngo5` -> `ngo5` when `preferRomanPart`, else `我 ngo5`).
 * - Optionally strips redundant `[S1]`/`[S2]` speaker tags.
 */
export function formatPosterCellText(
  raw: string,
  opts?: { stripSpeakerTag?: boolean; preferRomanPart?: boolean; dropPureParalinguistic?: boolean }
): string {
  let s = resolvePosterText(raw);
  if (!s || SILENT_TOKEN_RE.test(s)) return '';

  // Strip embedded [pause] / [sil] tags inside multi-token strings
  s = s.replace(/\[(?:pause|sil|silence|sp)\]/gi, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!s || SILENT_TOKEN_RE.test(s)) return '';

  if (opts?.stripSpeakerTag) {
    s = s.replace(/^\[(?:S\d+|SPK\s*[A-Za-z0-9]+|Speaker\s*[A-Za-z0-9]+)\]\s*/i, '').trim();
    if (!s || SILENT_TOKEN_RE.test(s)) return '';
  }

  // Pure paralinguistic interval (e.g. `[breath]`, `[sigh]`, `[tsk] [sigh]`)
  for (const [re, zh] of PARALING_MAP) {
    if (re.test(s)) {
      return opts?.dropPureParalinguistic ? '' : zh;
    }
  }
  const multiBracket = s.match(/^(?:\[[a-zA-Z_]+\]\s*)+$/);
  if (multiBracket) {
    if (opts?.dropPureParalinguistic) return '';
    const tags = Array.from(s.matchAll(/\[([a-zA-Z_]+)\]/g)).map((m) => {
      for (const [re, zh] of PARALING_MAP) {
        if (re.test(m[1])) return zh;
      }
      return '';
    }).filter(Boolean);
    return Array.from(new Set(tags)).join(' ');
  }

  // Inline paralinguistic prefix/suffix inside spoken turn: `[chuckle] 呵哼，` -> `(轻笑) 呵哼，`
  s = s
    .replace(/\[(?:chuckle|laugh|laughter)\]\s*/gi, '(轻笑) ')
    .replace(/\[(?:breath|inhale|exhale)\]\s*/gi, '(换气) ')
    .replace(/\[(?:sigh)\]\s*/gi, '(叹气) ')
    .replace(/\[(?:cough|throat)\]\s*/gi, '(轻咳) ')
    .replace(/\[(?:tsk|click|lip)\]\s*/gi, '(啧声) ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Compound `汉字_粤拼/拼音` token (e.g. `我_ngo5`, `蠟_laap6`)
  const cjkRomanMatch = s.match(/^([\u3400-\u9fff\uf900-\ufaff]+)_([A-Za-z0-9ː˥˦˧˨˩]+)$/);
  if (cjkRomanMatch) {
    return opts?.preferRomanPart ? cjkRomanMatch[2] : `${cjkRomanMatch[1]} ${cjkRomanMatch[2]}`;
  }

  return s;
}

/** Unified scholarly point-tier landmark formatter shared across all 5 posters. */
export function humanizePosterPointMark(
  rawMark: string,
  customNote?: string
): { shortTag: string; primaryTag: string; detailNote: string; combinedFull: string } {
  const cleanRaw = resolvePosterText(rawMark);
  const note = (customNote || '').trim();

  if (note) {
    const pTag = cleanRaw.replace(/[_]+/g, ' ').trim() || '标点';
    return {
      shortTag: note,
      primaryTag: pTag,
      detailNote: note,
      combinedFull: pTag && pTag !== note ? `${pTag} · ${note}` : note
    };
  }
  if (!cleanRaw) {
    return { shortTag: '', primaryTag: '', detailNote: '', combinedFull: '' };
  }

  const turnOnset = cleanRaw.match(/^Turn(\d+)[_ ]?Speaker[_ ]?([A-Za-z0-9]+)[_ ]?onset$/i);
  if (turnOnset) {
    const p = `轮次 ${turnOnset[1]} 起始`;
    const d = `Speaker ${turnOnset[2].toUpperCase()}`;
    return { shortTag: p, primaryTag: p, detailNote: d, combinedFull: `${p} · ${d}` };
  }

  const toneMatch = cleanRaw.match(/^(!?)T([0-6])(?:\[(\d+)\])?$/i);
  if (toneMatch) {
    const bang = toneMatch[1] ? '阶降' : '';
    const tNum = toneMatch[2];
    const digits = toneMatch[3] || '';
    const shortMap: Record<string, string> = {
      '1': '一声',
      '2': '二声',
      '3': '三声',
      '4': '四声',
      '5': '五声',
      '6': '六声',
      '0': '轻声'
    };
    const descMap: Record<string, string> = {
      '1': `${bang}一声高平调`,
      '2': `${bang}二声扬升调`,
      '3': `${bang}三声低降调`,
      '4': `${bang}四声全降调`,
      '5': `${bang}轻声/阳上调`,
      '6': `${bang}阳去低平调`,
      '0': '轻声短弱调'
    };
    const sTag = tNum === '0' ? '轻声' : digits ? `${shortMap[tNum] || tNum} ${digits}` : shortMap[tNum] || cleanRaw;
    const dNote = descMap[tNum] || (digits ? `调值 ${digits}` : '');
    return {
      shortTag: sTag,
      primaryTag: cleanRaw,
      detailNote: dNote,
      combinedFull: dNote ? `${cleanRaw} · ${dNote}` : cleanRaw
    };
  }

  if (/^H\*$/i.test(cleanRaw)) {
    return { shortTag: '重音焦点', primaryTag: 'H*', detailNote: '语调重音峰', combinedFull: 'H* · 语调重音峰' };
  }
  if (/^!H\*$/i.test(cleanRaw)) {
    return { shortTag: '次重音', primaryTag: '!H*', detailNote: '次重音阶降', combinedFull: '!H* · 次重音阶降' };
  }
  if (/^L\+H\*$/i.test(cleanRaw)) {
    return { shortTag: '升调焦点', primaryTag: 'L+H*', detailNote: '对比升调重音', combinedFull: 'L+H* · 对比升调重音' };
  }
  if (/^[HL]-\s*\/\s*B[23]$/i.test(cleanRaw)) {
    return { shortTag: '短语停顿', primaryTag: cleanRaw, detailNote: '词界微停顿', combinedFull: `${cleanRaw} · 词界微停顿` };
  }
  if (/H-L%|L-L%|B4/i.test(cleanRaw)) {
    return { shortTag: '句末降调', primaryTag: cleanRaw, detailNote: '句末边界降调', combinedFull: `${cleanRaw} · 句末边界降调` };
  }
  if (/L-H%|H-H%/i.test(cleanRaw)) {
    return { shortTag: '句末升调', primaryTag: cleanRaw, detailNote: '疑问/延续升调', combinedFull: `${cleanRaw} · 疑问/延续升调` };
  }
  if (/retroflex[_ ]?sibilant/i.test(cleanRaw)) {
    return { shortTag: '卷舌擦音 ʂ', primaryTag: '卷舌擦音 ʂ', detailNote: 'Retroflex sibilant', combinedFull: '卷舌擦音 ʂ · Retroflex' };
  }
  if (/dental[_ ]?sibilant/i.test(cleanRaw)) {
    return { shortTag: '平舌擦音 s', primaryTag: '平舌擦音 s', detailNote: 'Dental sibilant', combinedFull: '平舌擦音 s · Dental' };
  }
  if (/contrastive[_ ]?focus|intensity[_ ]?max/i.test(cleanRaw)) {
    return { shortTag: '重读强调', primaryTag: '重读焦点峰', detailNote: 'Contrastive focus', combinedFull: '重读焦点峰 · Contrastive focus' };
  }
  if (/chuckle|laugh/i.test(cleanRaw)) {
    return { shortTag: '轻笑回应', primaryTag: '轻笑起音', detailNote: 'Paralinguistic chuckle', combinedFull: '轻笑起音 · Chuckle' };
  }
  if (/final[_ ]?falling/i.test(cleanRaw)) {
    return { shortTag: '句末降调', primaryTag: '句末降调', detailNote: 'Final falling contour', combinedFull: '句末降调 · Final fall' };
  }
  if (/emphatic/i.test(cleanRaw)) {
    return { shortTag: '高调强调', primaryTag: '高调回应', detailNote: 'Emphatic response', combinedFull: '高调回应 · Emphatic' };
  }

  const humanized = cleanRaw.replace(/[_]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return { shortTag: humanized, primaryTag: humanized, detailNote: '', combinedFull: humanized };
}

export function hasCombiningMarks(s: string): boolean {
  return COMBINING_RE.test(s);
}

export function isTierIpaLike(tier: Tier): boolean {
  if (IPA_NAME_RE.test(tier.name || '')) return true;
  let hits = 0;
  let total = 0;
  for (const iv of tier.intervals) {
    const t = formatPosterCellText(iv.text);
    if (!t) continue;
    total++;
    if (IPA_CHAR_RE.test(t)) hits++;
  }
  return total > 0 && hits / total >= 0.22;
}

export function tierHasCombiningMarks(tier: Tier): boolean {
  for (const iv of tier.intervals) {
    const t = formatPosterCellText(iv.text);
    if (t && COMBINING_RE.test(t)) return true;
  }
  return false;
}

/** Vinyl polar coordinates: 0 deg = 3 o'clock, clockwise positive. */
export function polarPtVinyl(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

/** SVG circular arc stroke path using Vinyl angle convention. */
export function svgArcPathVinyl(cx: number, cy: number, r: number, deg0: number, deg1: number): string {
  if (deg1 <= deg0 + 1e-4) return '';
  const large = deg1 - deg0 > 180 ? 1 : 0;
  const [x0, y0] = polarPtVinyl(cx, cy, r, deg0);
  const [x1, y1] = polarPtVinyl(cx, cy, r, deg1);
  return `M ${fmtNum(x0)} ${fmtNum(y0)} A ${fmtNum(r)} ${fmtNum(r)} 0 ${large} 1 ${fmtNum(x1)} ${fmtNum(y1)}`;
}

export function truncateByGraphemes(text: string, maxWidth: number, fontCss: string): string {
  if (measurePx(text, fontCss) <= maxWidth) return text;
  const gs = splitGraphemes(text);
  const ell = '…';
  while (gs.length > 1 && measurePx(gs.join('') + ell, fontCss) > maxWidth) {
    gs.pop();
  }
  const cand = gs.join('') + ell;
  return measurePx(cand, fontCss) <= maxWidth ? cand : gs[0] || ell;
}

/** Direct min/max waveform envelope extraction from decoded AudioBuffer. */
export function extractPolarWaveformBins(
  audioBuffer: AudioBuffer | null,
  audioOffset: number,
  tMin: number,
  tMax: number,
  nBins: number
): Array<[number, number]> | null {
  if (!audioBuffer || audioBuffer.length === 0 || tMax <= tMin) return null;
  const sr = audioBuffer.sampleRate;
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;
  const len = ch0.length;

  const sStart = Math.max(0, Math.min(len - 1, Math.floor((tMin - audioOffset) * sr)));
  const sEnd = Math.max(sStart + 1, Math.min(len, Math.ceil((tMax - audioOffset) * sr)));
  if (sEnd <= sStart) return null;

  const rawMin = new Float32Array(nBins);
  const rawMax = new Float32Array(nBins);
  let peak = 1e-6;
  const span = sEnd - sStart;

  for (let k = 0; k < nBins; k++) {
    const i0 = sStart + Math.floor((k / nBins) * span);
    const i1 = Math.max(i0 + 1, sStart + Math.floor(((k + 1) / nBins) * span));
    const end = Math.min(len, i1);
    let mn = 0;
    let mx = 0;
    const step = end - i0 > 240 ? Math.floor((end - i0) / 120) : 1;
    for (let i = i0; i < end; i += step) {
      const v = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    rawMin[k] = mn;
    rawMax[k] = mx;
    const a = Math.max(Math.abs(mn), Math.abs(mx));
    if (a > peak) peak = a;
  }

  const bins: Array<[number, number]> = new Array(nBins);
  for (let k = 0; k < nBins; k++) {
    bins[k] = [rawMin[k] / peak, rawMax[k] / peak];
  }
  return bins;
}

/** Fallback waveform bin extraction from Rust `computeWaveformPath` SVG path if AudioBuffer is unavailable. */
export function parseWaveformPathToBins(
  svgPath: string,
  y: number,
  h: number,
  nBins: number
): Array<[number, number]> | null {
  if (!svgPath || h <= 0) return null;
  const coords: Array<[number, number]> = [];
  const re = /[ML]\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(svgPath)) !== null) {
    coords.push([parseFloat(m[1]), parseFloat(m[2])]);
  }
  if (coords.length < 4) return null;
  const midY = y + h * 0.5;
  const halfH = Math.max(1, h * 0.48);
  let xMin = Infinity;
  let xMax = -Infinity;
  for (const [cx] of coords) {
    if (cx < xMin) xMin = cx;
    if (cx > xMax) xMax = cx;
  }
  const xSpan = Math.max(1, xMax - xMin);
  const mins = new Float32Array(nBins);
  const maxs = new Float32Array(nBins);
  for (const [cx, cy] of coords) {
    const b = Math.max(0, Math.min(nBins - 1, Math.floor(((cx - xMin) / xSpan) * nBins)));
    const amp = (midY - cy) / halfH;
    if (amp < mins[b]) mins[b] = amp;
    if (amp > maxs[b]) maxs[b] = amp;
  }
  return Array.from({ length: nBins }, (_, i) => [
    Math.max(-1, Math.min(1, mins[i])),
    Math.max(-1, Math.min(1, maxs[i]))
  ]);
}

/** Extract contiguous voiced F0 runs normalized into [0, 1] using [f0Floor, f0Ceil]. */
export function extractVoicedPitchRuns(
  analysis: AudioAnalysisSummary | null,
  tMin: number,
  tMax: number,
  f0RangeOverride?: { floor: number; ceil: number } | null
): Array<Array<{ t: number; normF0: number }>> {
  if (!analysis || !analysis.pitchTrack || analysis.pitchTrack.length < 2) return [];
  const floor = f0RangeOverride ? f0RangeOverride.floor : Math.max(50, analysis.f0Floor || 75);
  const ceil = f0RangeOverride
    ? Math.max(floor + 25, f0RangeOverride.ceil)
    : Math.max(floor + 80, analysis.f0Ceil || 480);
  const span = ceil - floor;

  const runs: Array<Array<{ t: number; normF0: number }>> = [];
  let cur: Array<{ t: number; normF0: number }> = [];
  let lastT = -Infinity;

  for (const pt of analysis.pitchTrack) {
    if (pt.t < tMin - 1e-6 || pt.t > tMax + 1e-6) continue;
    if (pt.f0 !== null && Number.isFinite(pt.f0) && pt.f0 > 0) {
      if (cur.length > 0 && pt.t - lastT > 0.045) {
        if (cur.length >= 2) runs.push(cur);
        cur = [];
      }
      const normF0 = Math.max(0, Math.min(1, (pt.f0 - floor) / span));
      cur.push({ t: pt.t, normF0 });
      lastT = pt.t;
    } else {
      if (cur.length >= 2) runs.push(cur);
      cur = [];
    }
  }
  if (cur.length >= 2) runs.push(cur);
  return runs;
}

function cleanQuoteClause(raw: string, maxGraphemes: number): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  const gs = splitGraphemes(cleaned);
  if (gs.length <= maxGraphemes) return cleaned;
  let cut = gs.slice(0, maxGraphemes - 1).join('').trim();
  cut = cut.replace(/[\s,，、：:([{"'“‘「【]+$/, '');
  const openSq = (cut.match(/\[/g) || []).length;
  const closeSq = (cut.match(/\]/g) || []).length;
  if (openSq > closeSq) {
    const lastIdx = cut.lastIndexOf('[');
    if (lastIdx > 2) cut = cut.slice(0, lastIdx).trim();
  }
  const openPar = (cut.match(/\(/g) || []).length;
  const closePar = (cut.match(/\)/g) || []).length;
  if (openPar > closePar) {
    const lastIdx = cut.lastIndexOf('(');
    if (lastIdx > 2) cut = cut.slice(0, lastIdx).trim();
  }
  const dqCount = (cut.match(/"/g) || []).length;
  if (dqCount % 2 === 1) {
    const lastIdx = cut.lastIndexOf('"');
    if (lastIdx > 2) cut = cut.slice(0, lastIdx).trim();
  }
  const sqCount = (cut.match(/'/g) || []).length;
  if (sqCount % 2 === 1) {
    const lastIdx = cut.lastIndexOf("'");
    if (lastIdx > 2) cut = cut.slice(0, lastIdx).trim();
  }
  cut = cut.replace(/[\s,，、：:([{"'“‘「【]+$/, '');
  return (cut || gs.slice(0, maxGraphemes - 1).join('')) + '…';
}

function joinClausesCleanly(clauses: string[], maxGraphemes: number): string {
  if (!clauses.length) return '';
  if (clauses.length === 1) return cleanQuoteClause(clauses[0], maxGraphemes);
  const picked: string[] = [];
  let accLen = 0;
  for (let i = 0; i < clauses.length; i++) {
    const c = clauses[i];
    const cLen = splitGraphemes(c).length;
    const sep = picked.length > 0 && !/[。？！，、,.?!]$/.test(picked[picked.length - 1]) ? ' ' : '';
    const nextLen = accLen + sep.length + cLen;
    if (picked.length > 0 && nextLen > maxGraphemes) {
      break;
    }
    picked.push(c);
    accLen = nextLen;
  }
  const joined = picked.reduce((acc, c, idx) => {
    if (idx === 0) return c;
    return /[。？！，、,.?!]$/.test(acc) ? `${acc}${c}` : `${acc} ${c}`;
  }, '');
  if (picked.length < clauses.length) {
    const trimmed = joined.replace(/[。，、,.]+$/, '');
    return cleanQuoteClause(trimmed, maxGraphemes - 1).replace(/…$/, '') + '…';
  }
  return cleanQuoteClause(joined, maxGraphemes);
}

const ZH_LAYER_NUM = ['', '单', '双', '三', '四', '五', '六', '七'];

/** Derive clean, jargon-free museum exhibition copy dynamically from the current TextGrid. */
export function derivePosterAutoCopy(params: {
  tg: TextGrid;
  filename: string;
  template: PosterTemplateId;
  tMin: number;
  tMax: number;
  rings: PolarRingBand[];
  pointTierName: string | null;
  hasAudio: boolean;
  audioSampleRate: number;
}): PosterAutoCopy {
  const { tg, filename, template, tMin, tMax, rings, pointTierName, hasAudio, audioSampleRate } = params;
  const dur = Math.max(0, tMax - tMin);
  const stem = (filename || tg.name || 'TextGrid').replace(/\.[^.]+$/, '') || 'TextGrid';
  const totalLayers = rings.length + (pointTierName ? 1 : 0);

  // Pick the first genuinely linguistic ring (skip auxiliary VAD tiers if user manually checked one)
  const contentRings = rings.filter((r) => !isAuxiliaryVadTier(tg.tiers[r.tierIdx]));
  const quoteRings = contentRings.length > 0 ? contentRings : rings;

  const extractCleanClauses = (tier: Tier) =>
    tier.intervals
      .filter((iv) => iv.xmax > tMin + 1e-7 && iv.xmin < tMax - 1e-7 && !isSilentOrPauseToken(iv.text))
      .map((iv) => ({
        t: iv.xmin,
        text: formatPosterCellText(iv.text, { stripSpeakerTag: true, dropPureParalinguistic: true })
          .replace(/^\([^)]+\)\s*/, '')
          .trim()
      }))
      .filter((item) => item.text.length > 0);

  const clauses: string[] = [];
  if (quoteRings.length > 0) {
    const r0Tier = tg.tiers[quoteRings[0].tierIdx];
    const r0Active = extractCleanClauses(r0Tier);

    const isTwoSpeaker =
      quoteRings.length >= 2 &&
      /speaker|说话人|spk|甲|乙/i.test(`${tg.tiers[quoteRings[0].tierIdx]?.name || ''} ${tg.tiers[quoteRings[1].tierIdx]?.name || ''}`);

    if ((quoteRings.length === 2 && r0Active.length >= 2 && !quoteRings[1].isIpaLike) || isTwoSpeaker) {
      const r1Tier = tg.tiers[quoteRings[1].tierIdx];
      const r1Active = extractCleanClauses(r1Tier);
      const merged = [...r0Active, ...r1Active].sort((a, b) => a.t - b.t);
      for (const item of merged) clauses.push(item.text);
    } else {
      for (const item of r0Active) clauses.push(item.text);
    }
  }

  const shortQuote = clauses.length > 0 ? joinClausesCleanly(clauses, 26) : cleanQuoteClause(stem, 24);
  const centerQuote = clauses.length > 0 ? joinClausesCleanly(clauses, 15) : cleanQuoteClause(stem, 15);

  const srStr =
    hasAudio && audioSampleRate > 0
      ? `${(audioSampleRate / 1000).toFixed(audioSampleRate % 1000 === 0 ? 0 : 1)} kHz`
      : '无音频底图';

  const layerPhrase =
    totalLayers > 1 ? `${totalLayers} 层声学与标注拆解` : totalLayers === 1 ? '单层语音标注展开' : '声学声纹图谱';

  const zhCount = ZH_LAYER_NUM[totalLayers] || `${totalLayers}`;
  let title: string;
  let subtitle: string;
  let sideLabel: string;

  if (template === 'vinyl') {
    title = totalLayers > 0 ? '声纹唱片' : '声纹唱片档案';
    subtitle = `「${shortQuote}」 · ${dur.toFixed(2)} 秒${hasAudio ? '语音' : '标注'} · ${layerPhrase}`;
    sideLabel = `SIDE A  ·  ${dur.toFixed(2)} SEC  ·  33⅓`;
  } else if (template === 'bauhaus') {
    title = totalLayers > 0 ? `${zhCount}层声学拆解` : '声学几何展开';
    subtitle = `「${shortQuote}」 · ${dur.toFixed(2)} 秒${hasAudio ? '语音' : '标注'} · ${layerPhrase}`;
    sideLabel = `BAUHAUS WEIMAR  ·  ${hasAudio && audioSampleRate > 0 ? `${srStr} 语音手稿` : '语音标注手稿'}`;
  } else if (template === 'braun_strip') {
    title = shortQuote || '语音声谱记录';
    subtitle = `${hasAudio && audioSampleRate > 0 ? `${srStr} 采样` : '无音频底图'} · ${
      totalLayers > 0 ? `${totalLayers} 层标注记录` : '声学纸带记录'
    }`;
    sideLabel = `VOICE RECORDER · ${dur.toFixed(2)}s`;
  } else if (template === 'folding_fan') {
    title = '弦外之音';
    const fanKind = quoteRings.length === 2 ? '双人对话扇谱' : totalLayers > 0 ? '语音朗读' : '声纹扇面';
    subtitle = `「${shortQuote}」 · ${dur.toFixed(2)} 秒${fanKind}`;
    sideLabel = `折扇声谱 · ${dur.toFixed(2)}s`;
  } else {
    title = '声音印画';
    subtitle = shortQuote;
    sideLabel = `RISOGRAPH SOUND PRINT  ·  ${dur.toFixed(2)}s`;
  }

  const footer = `时长 ${dur.toFixed(2)} 秒 (${tMin.toFixed(2)}–${tMax.toFixed(2)}s) · ${srStr} · ${stem}`;

  return {
    title,
    subtitle,
    footer,
    centerQuote,
    sideLabel
  };
}

export function countActiveIntervals(tier: Tier, tMin: number, tMax: number): number {
  let count = 0;
  for (const iv of tier.intervals) {
    if (iv.xmax <= tMin + 1e-7 || iv.xmin >= tMax - 1e-7) continue;
    if (!isSilentOrPauseToken(iv.text)) count++;
  }
  return count;
}

export function renderPrintMarksSvg(trimW: number, trimH: number, bleed: number): string {
  const markLen = 6.0;
  const gap = 2.0;
  const c = '#161514';
  const lines: string[] = [];

  const corners: Array<[number, number, number, number]> = [
    [0, 0, -1, -1],
    [trimW, 0, 1, -1],
    [0, trimH, -1, 1],
    [trimW, trimH, 1, 1]
  ];
  for (const [x, y, sx, sy] of corners) {
    lines.push(
      `<line x1="${fmtNum(x + sx * gap)}" y1="${fmtNum(y)}" x2="${fmtNum(x + sx * (gap + markLen))}" y2="${fmtNum(y)}" stroke="${c}" stroke-width="0.45"/>`
    );
    lines.push(
      `<line x1="${fmtNum(x)}" y1="${fmtNum(y + sy * gap)}" x2="${fmtNum(x)}" y2="${fmtNum(y + sy * (gap + markLen))}" stroke="${c}" stroke-width="0.45"/>`
    );
  }

  const regPos: Array<[number, number]> = [
    [trimW * 0.5, -bleed * 0.55],
    [trimW * 0.5, trimH + bleed * 0.55],
    [-bleed * 0.55, trimH * 0.5],
    [trimW + bleed * 0.55, trimH * 0.5]
  ];
  for (const [rx, ry] of regPos) {
    lines.push(
      `<circle cx="${fmtNum(rx)}" cy="${fmtNum(ry)}" r="1.8" fill="none" stroke="${c}" stroke-width="0.35"/>` +
        `<line x1="${fmtNum(rx - 3.2)}" y1="${fmtNum(ry)}" x2="${fmtNum(rx + 3.2)}" y2="${fmtNum(ry)}" stroke="${c}" stroke-width="0.35"/>` +
        `<line x1="${fmtNum(rx)}" y1="${fmtNum(ry - 3.2)}" x2="${fmtNum(rx)}" y2="${fmtNum(ry + 3.2)}" stroke="${c}" stroke-width="0.35"/>`
    );
  }

  return `<g id="print-marks">${lines.join('')}</g>`;
}
