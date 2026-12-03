import type { TextGrid, Tier } from '../../bridge/types';
import { measurePx, splitGraphemes } from '../../layout/richText';
import {
  IPA_CHAR_RE,
  POSTER_CJK_SERIF_STACK,
  POSTER_DISPLAY_SANS_STACK,
  POSTER_IPA_STACK,
  POSTER_MONO_STACK,
  POSTER_SANS_STACK,
  escapeXml,
  fmtNum,
  formatPosterCellText,
  isAuxiliaryVadTier,
  isSilentOrPauseToken,
  isTierIpaLike,
  renderPrintMarksSvg,
  resolvePosterText,
  truncateByGraphemes
} from './polarSolver';
import {
  renderRisoAcousticBandDataUrl,
  type PosterSpecMatrix,
  type RisoPieceBreak,
  type RisoPieceSegment
} from './posterAcoustics';
import { POSTER_BLEED_PT, type PosterAutoCopy, type PosterConfig } from './types';

export interface RenderRisographParams {
  tg: TextGrid;
  tMin: number;
  tMax: number;
  config: PosterConfig;
  autoCopy: PosterAutoCopy;
  specMatrix: PosterSpecMatrix | null;
  waveformBins: Array<[number, number]> | null;
  f0Runs: Array<Array<{ t: number; normF0: number }>>;
  hasAudio: boolean;
  audioSampleRate: number;
  previewMode: boolean;
}

/**
 * Calibrated Authentic Risograph Soy-Ink Palette (1:1 parity with render_riso_v2.py):
 * Munken Cream 240g + Sunflower Yellow + Fluorescent Pink + Aqua-Cyan + Deep Indigo-Navy
 */
const RISO = {
  paper: '#F6F1E7',
  paperLight: '#FAF6EE',
  paperDeep: '#EDE4D3',
  creamKo: '#F6F2E8',
  yellow: '#F6C810',
  pink: '#F6386F',
  cyan: '#059AC3',
  navy: '#182A46',
  muted: '#536275'
} as const;

type InkKey = 'pink' | 'yellow' | 'cyan';

/** Physical 4-drum mechanical misregistration offsets (0.5x scale of 1800x2400px master). */
const PLATE_OFFSET: Record<InkKey, { dx: number; dy: number }> = {
  yellow: { dx: 2.0, dy: 1.5 },
  pink: { dx: -1.5, dy: -1.0 },
  cyan: { dx: 1.5, dy: -1.5 }
};

/** Exact 6-card kinetic ink / contrasting underprint pairing cycle from render_riso_v2.py. */
const CARD_INK_CYCLE: ReadonlyArray<{ ink: InkKey; under: InkKey }> = [
  { ink: 'pink', under: 'yellow' },
  { ink: 'yellow', under: 'pink' },
  { ink: 'cyan', under: 'yellow' },
  { ink: 'pink', under: 'cyan' },
  { ink: 'yellow', under: 'cyan' },
  { ink: 'cyan', under: 'pink' }
];

const STAGGER_DY_PT: readonly number[] = [0, 21, -7, 18, 4, 23];

const TONE_VOWEL_MAP: Record<string, string[]> = {
  a: ['ā', 'á', 'ǎ', 'à', 'a'],
  e: ['ē', 'é', 'ě', 'è', 'e'],
  i: ['ī', 'í', 'ǐ', 'ì', 'i'],
  o: ['ō', 'ó', 'ǒ', 'ò', 'o'],
  u: ['ū', 'ú', 'ǔ', 'ù', 'u'],
  v: ['ǖ', 'ǘ', 'ǚ', 'ǜ', 'ü'],
  ü: ['ǖ', 'ǘ', 'ǚ', 'ǜ', 'ü']
};

const COMBINING_CHECK_RE = /\p{M}/u;
const NON_IPA_BRACKET_RE =
  /^(?:S\d+|SPK\s*[A-Za-z0-9]+|Speaker\s*[A-Za-z0-9]+|chuckle|laugh|laughter|breath|inhale|exhale|pause|sil|silence|sp|spn|sigh|cough|throat|tsk|click|lip|sniff|noise|music|whisper)$/i;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function renderRisoCottonFibersPath(w: number, h: number, bleed: number): string {
  const rng = mulberry32(202801);
  const segs: string[] = [];
  const xMin = -bleed + 8;
  const xSpan = w + 2 * bleed - 16;
  const yMin = -bleed + 8;
  const ySpan = h + 2 * bleed - 16;
  for (let i = 0; i < 360; i++) {
    const x0 = xMin + rng() * xSpan;
    const y0 = yMin + rng() * ySpan;
    const ln = 2.6 + rng() * 7.2;
    const ang = rng() * Math.PI * 2;
    segs.push(
      `M${fmtNum(x0, 1)} ${fmtNum(y0, 1)}L${fmtNum(x0 + Math.cos(ang) * ln, 1)} ${fmtNum(y0 + Math.sin(ang) * ln, 1)}`
    );
  }
  return segs.join('');
}

function cleanDisplayTierName(raw: string): string {
  return raw
    .trim()
    .replace(/[_]+/g, ' ')
    .replace(/\s{2,}/g, ' ');
}

function formatSpeakerTag(rawName: string, speakerIdx: number): string {
  const cleaned = cleanDisplayTierName(rawName || '');
  if (!cleaned) return `S${speakerIdx + 1}`;
  const m = cleaned.match(/^(?:speaker|spk)\s*([A-Za-z0-9]+)$/i);
  if (m) return `S${m[1].toUpperCase()}`;
  const zh = cleaned.match(/^说话人\s*([A-Za-z0-9甲乙丙丁]+)$/);
  if (zh) return `S${zh[1]}`;
  return cleaned;
}

function syllableNumericToToneMark(syl: string): string {
  const m = syl.trim().match(/^([a-zA-ZüÜvV]+)([0-5])$/);
  if (!m) return syl.trim();
  const letters = m[1].toLowerCase().replace(/v/g, 'ü');
  const tone = parseInt(m[2], 10);
  if (tone === 0 || tone === 5) return letters;
  const idx = tone - 1;
  let targetPos = -1;
  if (letters.includes('a')) targetPos = letters.indexOf('a');
  else if (letters.includes('o')) targetPos = letters.indexOf('o');
  else if (letters.includes('e')) targetPos = letters.indexOf('e');
  else if (letters.includes('iu')) targetPos = letters.indexOf('u');
  else if (letters.includes('ui')) targetPos = letters.indexOf('i');
  else {
    for (let i = letters.length - 1; i >= 0; i--) {
      if (TONE_VOWEL_MAP[letters[i]]) {
        targetPos = i;
        break;
      }
    }
  }
  if (targetPos < 0) return letters;
  const ch = letters[targetPos];
  const marked = TONE_VOWEL_MAP[ch]?.[idx] || ch;
  return letters.slice(0, targetPos) + marked + letters.slice(targetPos + 1);
}

function formatPronunciation(rawList: string[], wordText: string): string {
  const joined = rawList.filter(Boolean).join(' ').trim();
  if (!joined) return '';
  if (/^[A-Z0-9\s]+$/.test(joined) && joined.includes(' ')) {
    if (wordText && /[A-Za-z]/.test(wordText)) {
      return wordText.replace(/([a-z])([A-Z])/g, '$1 · $2').toLowerCase();
    }
    return joined.toLowerCase();
  }
  return rawList
    .map((part) => part.split(/\s+/).map(syllableNumericToToneMark).join(' '))
    .join(' ');
}

function sanitizeRawMark(raw: string): string {
  return resolvePosterText(raw)
    .replace(/\((?:[^()]{0,36})\)/g, '')
    .replace(/\b(?:IntervalTier|TextTier|meanF0|F0_max|F0_min|ZCR|peakDb)\b/gi, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function humanizePointForStamp(rawMark: string, customNote?: string): string {
  if (customNote && customNote.trim()) return customNote.trim();
  const s = resolvePosterText(rawMark);
  if (!s) return '';

  if (/^!?T1(?:\[|\b)/.test(s)) return '一声 55';
  if (/^!?T2(?:\[|\b)/.test(s)) return '二声 35';
  if (/^!?T3(?:\[|\b)/.test(s)) return '三声 21';
  if (/^!?T4(?:\[|\b)/.test(s)) return '四声 51';
  if (/^T0(?:\[|\b)/.test(s)) return '轻声';
  if (s === 'H*') return '重音焦点';
  if (s === '!H*') return '次重音';
  if (s.includes('H-L%') || s.includes('B4')) return '句末降调';
  if (s.includes('H-') || s.includes('L-')) return '短语停顿';

  if (/retroflex[_ ]?sibilant/i.test(s)) return '卷舌音 ʂ';
  if (/dental[_ ]?sibilant/i.test(s)) return '平舌音 s';
  if (/contrastive[_ ]?focus|intensity[_ ]?max/i.test(s)) return '重读强调';
  if (/chuckle|laugh/i.test(s)) return '轻笑回应';
  if (/final[_ ]?falling/i.test(s)) return '句末降调';
  if (/emphatic/i.test(s)) return '高调回应';
  if (/^Turn\d+[_ ]?Speaker[_ ]?[A-Za-z0-9]+[_ ]?onset$/i.test(s)) return '';
  if (/^Turn\d+[_ ]?Speaker[_ ]?[A-Za-z0-9]+/i.test(s)) {
    const rest = s.replace(/^Turn\d+[_ ]?Speaker[_ ]?[A-Za-z0-9]+[_ ]*/i, '').trim();
    if (!rest || /^onset$/i.test(rest)) return '';
    return sanitizeRawMark(rest);
  }
  return sanitizeRawMark(s);
}

function extractBracketIpa(str: string): string[] {
  const matches: string[] = [];
  const re = /\[([^\]]+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(str)) !== null) {
    const inner = m[1].trim();
    if (!inner || NON_IPA_BRACKET_RE.test(inner)) continue;
    if (
      IPA_CHAR_RE.test(inner) ||
      COMBINING_CHECK_RE.test(inner) ||
      (/^[a-zːˈˌ.]+$/i.test(inner) && inner.length <= 5)
    ) {
      matches.push(inner);
    }
  }
  return matches;
}

function stripBracketIpaForCard(str: string): { cleanText: string; hasChuckle: boolean; hasParaling: boolean } {
  const hasChuckle = /\[(chuckle|laugh|laughter)\]/i.test(str);
  const hasParaling = /\[(breath|inhale|exhale|sigh|tsk|cough|whisper|chuckle|laugh)\]/i.test(str);
  const cleanText = str.replace(/\s*\[[^\]]+\]/g, '').replace(/"/g, '').trim();
  return { cleanText, hasChuckle, hasParaling };
}

interface PiecewiseAxis {
  segments: RisoPieceSegment[];
  breaks: RisoPieceBreak[];
  timeToX: (t: number) => number;
  xToTime: (x: number) => number;
}

function buildPiecewiseTimeAxis(
  xmin: number,
  xmax: number,
  activeIntervals: Array<{ xmin: number; xmax: number }>,
  pixelLeft: number,
  pixelRight: number
): PiecewiseAxis {
  const totalWidth = pixelRight - pixelLeft;
  const totalDur = Math.max(0.05, xmax - xmin);

  if (!activeIntervals.length) {
    return {
      segments: [{ t0: xmin, t1: xmax, x0: pixelLeft, x1: pixelRight }],
      breaks: [],
      timeToX: (t) => pixelLeft + ((Math.max(xmin, Math.min(xmax, t)) - xmin) / totalDur) * totalWidth,
      xToTime: (x) => xmin + ((Math.max(pixelLeft, Math.min(pixelRight, x)) - pixelLeft) / totalWidth) * totalDur
    };
  }

  const pad = Math.min(0.045, totalDur * 0.018);
  const sorted = activeIntervals
    .map((iv) => ({ t0: Math.max(xmin, iv.xmin - pad), t1: Math.min(xmax, iv.xmax + pad) }))
    .filter((iv) => iv.t1 > iv.t0)
    .sort((a, b) => a.t0 - b.t0);

  const merged: Array<{ t0: number; t1: number }> = [];
  for (const iv of sorted) {
    if (!merged.length || iv.t0 > merged[merged.length - 1].t1 + 0.001) {
      merged.push({ t0: iv.t0, t1: iv.t1 });
    } else {
      merged[merged.length - 1].t1 = Math.max(merged[merged.length - 1].t1, iv.t1);
    }
  }

  const rawParts: Array<{ type: 'time' | 'break'; t0: number; t1: number }> = [];
  let cursor = xmin;
  for (const m of merged) {
    if (m.t0 > cursor + 1e-4) {
      const gapDur = m.t0 - cursor;
      const isInternal = cursor > xmin + 1e-3 && m.t0 < xmax - 1e-3;
      rawParts.push({ type: gapDur >= 0.75 && isInternal ? 'break' : 'time', t0: cursor, t1: m.t0 });
    }
    rawParts.push({ type: 'time', t0: m.t0, t1: m.t1 });
    cursor = m.t1;
  }
  if (xmax > cursor + 1e-4) {
    rawParts.push({ type: xmax - cursor >= 1.1 ? 'break' : 'time', t0: cursor, t1: xmax });
  }

  const parts: Array<{ type: 'time' | 'break'; t0: number; t1: number }> = [];
  for (const p of rawParts) {
    if (p.type === 'time' && parts.length && parts[parts.length - 1].type === 'time') {
      parts[parts.length - 1].t1 = p.t1;
    } else {
      parts.push({ ...p });
    }
  }

  const breakCount = parts.filter((p) => p.type === 'break').length;
  const breakGapPx = breakCount > 0 ? Math.min(22, Math.floor((totalWidth * 0.14) / breakCount)) : 0;
  const availSpeechPx = totalWidth - breakCount * breakGapPx;
  const totalSpeechDur = Math.max(
    0.05,
    parts.filter((p) => p.type === 'time').reduce((acc, p) => acc + (p.t1 - p.t0), 0)
  );

  const segments: RisoPieceSegment[] = [];
  const breaks: RisoPieceBreak[] = [];
  let xCursor = pixelLeft;
  for (const p of parts) {
    if (p.type === 'break') {
      const xNext = xCursor + breakGapPx;
      breaks.push({ t0: p.t0, t1: p.t1, dur: p.t1 - p.t0, x0: xCursor, x1: xNext, xc: (xCursor + xNext) * 0.5 });
      xCursor = xNext;
    } else {
      const w = ((p.t1 - p.t0) / totalSpeechDur) * availSpeechPx;
      segments.push({ t0: p.t0, t1: p.t1, x0: xCursor, x1: xCursor + w });
      xCursor += w;
    }
  }

  const timeToX = (t: number): number => {
    const c = Math.max(xmin, Math.min(xmax, t));
    for (const seg of segments) {
      if (c >= seg.t0 - 1e-5 && c <= seg.t1 + 1e-5) {
        const r = (c - seg.t0) / Math.max(1e-6, seg.t1 - seg.t0);
        return seg.x0 + r * (seg.x1 - seg.x0);
      }
    }
    for (const br of breaks) {
      if (c >= br.t0 && c <= br.t1) {
        const r = (c - br.t0) / Math.max(1e-6, br.t1 - br.t0);
        return br.x0 + r * (br.x1 - br.x0);
      }
    }
    return pixelRight;
  };

  const xToTime = (x: number): number => {
    const c = Math.max(pixelLeft, Math.min(pixelRight, x));
    for (const seg of segments) {
      if (c >= seg.x0 && c <= seg.x1) {
        const r = (c - seg.x0) / Math.max(1e-6, seg.x1 - seg.x0);
        return seg.t0 + r * (seg.t1 - seg.t0);
      }
    }
    for (const br of breaks) {
      if (c >= br.x0 && c <= br.x1) return br.t1;
    }
    return xmin;
  };

  return { segments, breaks, timeToX, xToTime };
}

interface RisoCard {
  index: number;
  num: string;
  xmin: number;
  xmax: number;
  mainText: string;
  topRightTag: string;
  ipaLine: string;
  stampText: string;
  ink: InkKey;
  under: InkKey;
  isParaling: boolean;
  speakerIdx: number;
}

interface RisoModel {
  cards: RisoCard[];
  isDialogueMode: boolean;
  speakerBreakdownLine: string;
  allSpeechIntervals: Array<{ xmin: number; xmax: number }>;
}

function inferStampFromText(text: string, speakerIdx: number, isDialogue: boolean, isParaling: boolean): string {
  if (isParaling) return '非言语声学';
  if (/[？?]$/.test(text)) return '升调疑问';
  if (/[！!]$/.test(text)) return '洪亮发话';
  if (/[…]+/.test(text)) return '拖音应答';
  if (isDialogue) return speakerIdx === 0 ? '发话轮次' : '回应轮次';
  return '语段印记';
}

function buildRisoCards(params: {
  intervalTiers: Tier[];
  sortedPoints: Array<{ idx: number; time: number; mark: string }>;
  pointNotes: Record<string, string>;
  tMin: number;
  tMax: number;
}): RisoModel {
  const { intervalTiers, sortedPoints, pointNotes, tMin, tMax } = params;
  const duration = Math.max(0.01, tMax - tMin);

  const nonVadTiers = intervalTiers.filter((t) => !isAuxiliaryVadTier(t));
  const effIntervalTiers = nonVadTiers.length > 0 ? nonVadTiers : intervalTiers;

  const allSpeechIntervals: Array<{ xmin: number; xmax: number }> = [];
  for (const t of effIntervalTiers) {
    for (const iv of t.intervals) {
      if (iv.xmax <= tMin + 1e-6 || iv.xmin >= tMax - 1e-6) continue;
      if (!isSilentOrPauseToken(iv.text)) {
        allSpeechIntervals.push({ xmin: Math.max(tMin, iv.xmin), xmax: Math.min(tMax, iv.xmax) });
      }
    }
  }

  // Detect parallel multi-speaker dialogue (explicit speaker tiers, or two non-hierarchical, low-overlap tiers)
  const speakerTiers = effIntervalTiers.filter((t) => /speaker|说话人|spk|甲|乙/i.test(t.name || ''));
  const hasHierarchicalName = (t: Tier) =>
    /phrase|utterance|sentence|word|syllable|pinyin|jyutping|gloss|tone|morph|词|句|字|音节|拼音|粤拼/i.test(
      t.name || ''
    );
  let lowOverlapTwoTiers = false;
  if (
    effIntervalTiers.length === 2 &&
    !isTierIpaLike(effIntervalTiers[0]) &&
    !isTierIpaLike(effIntervalTiers[1]) &&
    !hasHierarchicalName(effIntervalTiers[0]) &&
    !hasHierarchicalName(effIntervalTiers[1])
  ) {
    const ivs0 = effIntervalTiers[0].intervals.filter(
      (iv) => iv.xmax > tMin + 1e-6 && iv.xmin < tMax - 1e-6 && !isSilentOrPauseToken(iv.text)
    );
    const ivs1 = effIntervalTiers[1].intervals.filter(
      (iv) => iv.xmax > tMin + 1e-6 && iv.xmin < tMax - 1e-6 && !isSilentOrPauseToken(iv.text)
    );
    if (ivs0.length >= 2 && ivs1.length >= 2) {
      let dur0 = 0;
      let dur1 = 0;
      let overlap = 0;
      for (const a of ivs0) dur0 += Math.min(tMax, a.xmax) - Math.max(tMin, a.xmin);
      for (const b of ivs1) dur1 += Math.min(tMax, b.xmax) - Math.max(tMin, b.xmin);
      for (const a of ivs0) {
        const a0 = Math.max(tMin, a.xmin);
        const a1 = Math.min(tMax, a.xmax);
        for (const b of ivs1) {
          const ov = Math.min(a1, Math.min(tMax, b.xmax)) - Math.max(a0, Math.max(tMin, b.xmin));
          if (ov > 0) overlap += ov;
        }
      }
      const minDur = Math.max(1e-4, Math.min(dur0, dur1));
      lowOverlapTwoTiers = overlap / minDur < 0.35;
    }
  }

  if (speakerTiers.length >= 2 || lowOverlapTwoTiers) {
    const spkList = speakerTiers.length >= 2 ? speakerTiers : effIntervalTiers;
    const auxIpaTier = effIntervalTiers.find((t) => !spkList.includes(t) && isTierIpaLike(t)) ?? null;
    const rawTurns: Array<{
      speakerIdx: number;
      speakerTag: string;
      xmin: number;
      xmax: number;
      rawText: string;
    }> = [];

    const spkDurs = spkList.map(() => 0);

    spkList.forEach((st, sIdx) => {
      const spTag = formatSpeakerTag(st.name || '', sIdx);
      for (const iv of st.intervals) {
        if (iv.xmax <= tMin + 1e-6 || iv.xmin >= tMax - 1e-6) continue;
        if (isSilentOrPauseToken(iv.text)) continue;
        const cleanedSpoken = formatPosterCellText(iv.text, { stripSpeakerTag: true, dropPureParalinguistic: true });
        if (!cleanedSpoken) continue;
        const a = Math.max(tMin, iv.xmin);
        const b = Math.min(tMax, iv.xmax);
        spkDurs[sIdx] += b - a;
        rawTurns.push({
          speakerIdx: sIdx,
          speakerTag: spTag,
          xmin: a,
          xmax: b,
          rawText: resolvePosterText(iv.text)
        });
      }
    });
    rawTurns.sort((a, b) => a.xmin - b.xmin);

    const mergedTurns: typeof rawTurns = [];
    for (const turn of rawTurns) {
      const prev = mergedTurns[mergedTurns.length - 1];
      const gap = prev ? turn.xmin - prev.xmax : 999;
      const combinedLen = prev ? splitGraphemes(prev.rawText).length + splitGraphemes(turn.rawText).length : 0;
      if (prev && prev.speakerIdx === turn.speakerIdx && gap < 0.45 && combinedLen <= 22 && rawTurns.length > 6) {
        prev.xmax = turn.xmax;
        prev.rawText = `${prev.rawText} ${turn.rawText}`;
      } else {
        mergedTurns.push({ ...turn });
      }
    }

    let finalTurns = mergedTurns;
    if (finalTurns.length > 6) {
      const groupSize = Math.ceil(finalTurns.length / 6);
      const grouped: typeof rawTurns = [];
      for (let i = 0; i < finalTurns.length; i += groupSize) {
        const chunk = finalTurns.slice(i, i + groupSize);
        grouped.push({
          speakerIdx: chunk[0].speakerIdx,
          speakerTag: chunk[0].speakerTag,
          xmin: chunk[0].xmin,
          xmax: chunk[chunk.length - 1].xmax,
          rawText: chunk.map((c) => c.rawText).join(' ')
        });
      }
      finalTurns = grouped.slice(0, 6);
    }

    const cards: RisoCard[] = finalTurns.map((turn, idx) => {
      const pair = CARD_INK_CYCLE[idx % CARD_INK_CYCLE.length];
      const bracketIpa = extractBracketIpa(turn.rawText);
      const { cleanText, hasChuckle, hasParaling } = stripBracketIpaForCard(turn.rawText);
      const mainText = cleanText || turn.rawText;

      let ipaTokens = bracketIpa;
      if (!ipaTokens.length && auxIpaTier) {
        ipaTokens = auxIpaTier.intervals
          .filter(
            (iv) =>
              Math.min(turn.xmax, iv.xmax) - Math.max(turn.xmin, iv.xmin) > 0.006 && !isSilentOrPauseToken(iv.text)
          )
          .map((iv) => formatPosterCellText(iv.text, { preferRomanPart: true, dropPureParalinguistic: true }))
          .filter(Boolean);
      }

      const matchedPts = sortedPoints
        .filter((p) => p.time >= turn.xmin - 0.08 && p.time <= turn.xmax + 0.08)
        .map((p) => humanizePointForStamp(p.mark, pointNotes[String(p.idx)]))
        .filter(Boolean);
      if (hasChuckle && !matchedPts.includes('轻笑回应')) {
        matchedPts.unshift('轻笑回应');
      }

      const stampText =
        matchedPts[0] || inferStampFromText(mainText, turn.speakerIdx, true, hasParaling && !ipaTokens.length);
      const roleWord = turn.speakerIdx === 0 ? '发话' : '回应';

      return {
        index: idx,
        num: String(idx + 1).padStart(2, '0'),
        xmin: turn.xmin,
        xmax: turn.xmax,
        mainText,
        topRightTag: `${turn.speakerTag} · ${roleWord}`,
        ipaLine: ipaTokens.length ? ipaTokens.join(' ') : '',
        stampText,
        ink: pair.ink,
        under: pair.under,
        isParaling: hasParaling && !ipaTokens.length,
        speakerIdx: turn.speakerIdx
      };
    });

    const parts = spkList.slice(0, 3).map((st, idx) => {
      const pct = Math.round((spkDurs[idx] / duration) * 100);
      return `${formatSpeakerTag(st.name || '', idx)} ${pct}% (${spkDurs[idx].toFixed(2)}s)`;
    });
    const spokenSum = spkDurs.reduce((a, b) => a + b, 0);
    const pausePct = Math.max(0, 100 - Math.round((spokenSum / duration) * 100));
    if (pausePct >= 5) parts.push(`PAUSE ${pausePct}%`);

    return {
      cards,
      isDialogueMode: true,
      speakerBreakdownLine: parts.join('  ·  '),
      allSpeechIntervals
    };
  }

  // 0 interval tiers: draw 0 interval cards instead of inventing placeholder segments
  if (effIntervalTiers.length === 0) {
    return {
      cards: [],
      isDialogueMode: false,
      speakerBreakdownLine: `0 INTERVAL TIERS  ·  ${duration.toFixed(2)}s SPAN${
        sortedPoints.length ? `  ·  ${sortedPoints.length} LANDMARKS` : ''
      }`,
      allSpeechIntervals
    };
  }

  // Respect user's chosen tier order: effIntervalTiers[0] is always the primary card tier
  const wordTier = effIntervalTiers[0];
  const remaining = effIntervalTiers.slice(1);

  const pinyinTier = remaining.find((t) => /pinyin|arpabet|拼音|注音|syllable|音节/i.test(t.name || '')) ?? null;
  const restAfterPy = remaining.filter((t) => t !== pinyinTier);
  const ipaTier =
    restAfterPy.find((t) => /phoneme|broad|narrow|ipa|音位|音素|音标/i.test(t.name || '')) ??
    restAfterPy.find((t) => isTierIpaLike(t)) ??
    restAfterPy[0] ??
    null;

  let rawWords = wordTier.intervals
    .filter((iv) => iv.xmax > tMin + 1e-6 && iv.xmin < tMax - 1e-6 && !isSilentOrPauseToken(iv.text))
    .map((iv) => {
      const raw = resolvePosterText(iv.text);
      const isPara = /^\[.*\]$/.test(raw.trim());
      const cleaned = formatPosterCellText(iv.text, { stripSpeakerTag: true, dropPureParalinguistic: false });
      return {
        xmin: Math.max(tMin, iv.xmin),
        xmax: Math.min(tMax, iv.xmax),
        text: cleaned || raw,
        isPara
      };
    })
    .filter((w) => w.text.length > 0);

  if (rawWords.length === 0) {
    rawWords = [{ xmin: tMin, xmax: tMax, text: cleanDisplayTierName(wordTier.name || '语音片段'), isPara: false }];
  }

  // Cap at 6 cards for gallery-grade kinetic clarity
  if (rawWords.length > 6) {
    const groupSize = Math.ceil(rawWords.length / 6);
    const grouped: typeof rawWords = [];
    for (let i = 0; i < rawWords.length; i += groupSize) {
      const chunk = rawWords.slice(i, i + groupSize);
      grouped.push({
        xmin: chunk[0].xmin,
        xmax: chunk[chunk.length - 1].xmax,
        text: chunk.map((c) => c.text).join(' '),
        isPara: chunk.every((c) => c.isPara)
      });
    }
    rawWords = grouped.slice(0, 6);
  }

  const wordTierLabel = cleanDisplayTierName(wordTier.name || 'UTTERANCE').toUpperCase();

  const cards: RisoCard[] = rawWords.map((w, idx) => {
    const pair = CARD_INK_CYCLE[idx % CARD_INK_CYCLE.length];
    const overlapOk = (iv: { xmin: number; xmax: number }) =>
      Math.min(w.xmax, iv.xmax) - Math.max(w.xmin, iv.xmin) > 0.006;

    const pyList = pinyinTier
      ? pinyinTier.intervals
          .filter((iv) => overlapOk(iv) && !isSilentOrPauseToken(iv.text))
          .map((iv) => formatPosterCellText(iv.text, { preferRomanPart: true, dropPureParalinguistic: true }))
          .filter(Boolean)
      : [];
    const pyFormatted = formatPronunciation(pyList, w.text);

    const ipaList = ipaTier
      ? ipaTier.intervals
          .filter((iv) => overlapOk(iv) && !isSilentOrPauseToken(iv.text))
          .map((iv) => formatPosterCellText(iv.text, { preferRomanPart: true, dropPureParalinguistic: true }))
          .filter(Boolean)
      : [];

    const matchedTones = sortedPoints
      .filter((p) => p.time >= w.xmin - 0.025 && p.time <= w.xmax + 0.025)
      .map((p) => humanizePointForStamp(p.mark, pointNotes[String(p.idx)]))
      .filter(Boolean);
    const primaryTones = matchedTones.filter((t) => t !== '短语停顿');
    const chosenTone = (primaryTones[0] || matchedTones[0] || '').trim();

    const topRightTag = w.isPara
      ? 'PARALING'
      : pyFormatted && !/[\u3400-\u9fff]/.test(pyFormatted) && pyFormatted.length <= 16
        ? pyFormatted
        : wordTierLabel.slice(0, 12);

    const ipaLine = ipaList.length ? ipaList.join(' ') : pyFormatted && pyFormatted !== topRightTag ? pyFormatted : '';
    const stampText = chosenTone || inferStampFromText(w.text, -1, false, w.isPara);

    return {
      index: idx,
      num: String(idx + 1).padStart(2, '0'),
      xmin: w.xmin,
      xmax: w.xmax,
      mainText: w.text,
      topRightTag,
      ipaLine,
      stampText,
      ink: pair.ink,
      under: pair.under,
      isParaling: w.isPara,
      speakerIdx: -1
    };
  });

  const activeDur = rawWords.reduce((acc, w) => acc + (w.xmax - w.xmin), 0);
  const speechPct = Math.min(100, Math.round((activeDur / duration) * 100));
  const tierNames = effIntervalTiers
    .map((t) => cleanDisplayTierName(t.name).toUpperCase())
    .filter(Boolean)
    .slice(0, 3);
  const speakerBreakdownLine = `${cards.length} CARDS  ·  SPEECH ${speechPct}% (${activeDur.toFixed(2)}s)  ·  ${
    tierNames.join(' / ') || 'VOICEPRINT'
  }`;

  return {
    cards,
    isDialogueMode: false,
    speakerBreakdownLine,
    allSpeechIntervals
  };
}

function wrapCardText(text: string, maxW: number, fontSize: number): { lines: string[]; effFontSize: number } {
  let fs = fontSize;
  const tryWrap = (f: number): string[] => {
    const css = `900 ${f.toFixed(1)}px ${POSTER_SANS_STACK}`;
    if (measurePx(text, css) <= maxW) return [text];
    const gs = splitGraphemes(text);
    if (gs.length <= 2) return [text];

    let bestSplit = Math.ceil(gs.length / 2);
    let minScore = Infinity;
    for (let i = 1; i < gs.length; i++) {
      const left = gs.slice(0, i).join('').trim();
      const right = gs.slice(i).join('').trim();
      if (!left || !right) continue;
      const w1 = measurePx(left, css);
      const w2 = measurePx(right, css);
      if (w1 > maxW * 1.15 || w2 > maxW * 1.15) continue;

      const prevChar = gs[i - 1];
      const nextChar = gs[i];
      const punctBonus = /[，。！？、；：,\s]/.test(prevChar) ? -110 : 0;
      const orphanPenalty =
        splitGraphemes(right).length <= 1 ||
        (splitGraphemes(right).length === 2 && /[！？。，?!.]/.test(gs[gs.length - 1]))
          ? 70
          : 0;
      const latinSplitPenalty =
        /[A-Za-zāáǎàēéěèīíǐìōóǒòūúǔùüǖǘǚǜ]/.test(prevChar) && /[A-Za-zāáǎàēéěèīíǐìōóǒòūúǔùüǖǘǚǜ]/.test(nextChar)
          ? 95
          : 0;
      const balancePenalty = Math.abs(w1 - w2) * 0.25;
      const score = Math.max(w1, w2) + punctBonus + orphanPenalty + latinSplitPenalty + balancePenalty;
      if (score < minScore) {
        minScore = score;
        bestSplit = i;
      }
    }
    return [gs.slice(0, bestSplit).join('').trim(), gs.slice(bestSplit).join('').trim()];
  };

  let lines = tryWrap(fs);
  while (
    lines.some((ln) => measurePx(ln, `900 ${fs.toFixed(1)}px ${POSTER_SANS_STACK}`) > maxW) &&
    fs > 11.5
  ) {
    fs -= 0.8;
    lines = tryWrap(fs);
  }
  if (lines.length === 2 && splitGraphemes(text).length <= 4 && fs >= 14.0) {
    const oneLineFs = Math.max(13.0, fs - 1.5);
    if (measurePx(text, `900 ${oneLineFs.toFixed(1)}px ${POSTER_SANS_STACK}`) <= maxW) {
      return { lines: [text], effFontSize: oneLineFs };
    }
  }
  const finalCss = `900 ${fs.toFixed(1)}px ${POSTER_SANS_STACK}`;
  lines = lines.map((ln) => truncateByGraphemes(ln, maxW + 1.5, finalCss));
  return { lines, effFontSize: fs };
}

/** 3-drum misregistered Risograph corner bullseye target (Pink / Cyan / Yellow). */
function renderRegBullseyeSvg(cx: number, cy: number, r = 5.0, transparentBg = false): string {
  const arm = r * 1.65;
  const drawDrum = (col: string, dx: number, dy: number, op: number) =>
    `<g transform="translate(${fmtNum(dx)} ${fmtNum(dy)})" stroke="${col}" stroke-opacity="${op}" stroke-width="0.85" fill="none">` +
    `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(r)}"/>` +
    `<line x1="${fmtNum(cx - arm)}" y1="${fmtNum(cy)}" x2="${fmtNum(cx + arm)}" y2="${fmtNum(cy)}"/>` +
    `<line x1="${fmtNum(cx)}" y1="${fmtNum(cy - arm)}" x2="${fmtNum(cx)}" y2="${fmtNum(cy + arm)}"/>` +
    `</g>`;
  return (
    `<g ${transparentBg ? 'opacity="0.88"' : 'style="mix-blend-mode:multiply"'}>` +
    `<circle cx="${fmtNum(cx + PLATE_OFFSET.yellow.dx * 0.5)}" cy="${fmtNum(cy + PLATE_OFFSET.yellow.dy * 0.5)}" r="1.4" fill="${RISO.yellow}" fill-opacity="0.90"/>` +
    drawDrum(RISO.pink, PLATE_OFFSET.pink.dx * 0.65, PLATE_OFFSET.pink.dy * 0.65, 0.85) +
    drawDrum(RISO.cyan, PLATE_OFFSET.cyan.dx * 0.65, PLATE_OFFSET.cyan.dy * 0.65, 0.85) +
    `</g>`
  );
}

/** Single-ink Navy registration bullseye used inside the bottom Venn proof. */
function renderNavyBullseyeSvg(cx: number, cy: number, r = 8.0, op = 0.72): string {
  const arm = r * 1.65;
  return (
    `<g stroke="${RISO.navy}" stroke-opacity="${op}" stroke-width="0.85" fill="none">` +
    `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(r)}"/>` +
    `<line x1="${fmtNum(cx - arm)}" y1="${fmtNum(cy)}" x2="${fmtNum(cx + arm)}" y2="${fmtNum(cy)}"/>` +
    `<line x1="${fmtNum(cx)}" y1="${fmtNum(cy - arm)}" x2="${fmtNum(cx)}" y2="${fmtNum(cy + arm)}"/>` +
    `</g>`
  );
}

export function renderRisographPosterSvg(params: RenderRisographParams): {
  svgMarkup: string;
  widthPt: number;
  heightPt: number;
  trimWidthPt: number;
  trimHeightPt: number;
  bleedPt: number;
  activeIntervalCount: number;
  activePointCount: number;
} {
  const {
    tg,
    tMin,
    tMax,
    config,
    autoCopy,
    specMatrix,
    waveformBins,
    f0Runs,
    hasAudio,
    audioSampleRate,
    previewMode
  } = params;

  const isEmblem = config.framing === 'emblem_1_1';
  const isTransparent = config.bgMode === 'transparent';
  const showEditorial = !isEmblem && !config.pureVisual;
  const trimW = 900.0;
  const trimH = isEmblem ? 900.0 : 1200.0;
  const bleed = config.includeBleed ? POSTER_BLEED_PT : 0;
  const widthPt = trimW + 2 * bleed;
  const heightPt = trimH + 2 * bleed;
  const idPfx = previewMode ? 'pv-rs-' : 'ex-rs-';
  const duration = Math.max(0.01, tMax - tMin);

  const intervalEntries = config.intervalTierIndices
    .filter((idx) => idx >= 0 && idx < tg.tiers.length && tg.tiers[idx].kind === 'intervalTier')
    .slice(0, 6)
    .map((tierIdx) => ({ tierIdx, tier: tg.tiers[tierIdx] }));
  const intervalTiers = intervalEntries.map((e) => e.tier);

  const pointTier =
    config.pointTierIndex !== null &&
    config.pointTierIndex >= 0 &&
    config.pointTierIndex < tg.tiers.length &&
    tg.tiers[config.pointTierIndex].kind === 'textTier'
      ? tg.tiers[config.pointTierIndex]
      : null;

  const sortedPoints = pointTier
    ? pointTier.points
        .filter((pt) => pt.number >= tMin - 1e-7 && pt.number <= tMax + 1e-7)
        .sort((a, b) => a.number - b.number)
        .map((pt, idx) => ({ idx, time: pt.number, mark: pt.mark }))
    : [];

  const model = buildRisoCards({
    intervalTiers,
    sortedPoints,
    pointNotes: config.copy.pointNotes,
    tMin,
    tMax
  });

  // Exact 0.5x margins from render_riso_v2.py (96..1704 px -> 48..852 pt)
  const xL = 48.0;
  const xR = 852.0;
  const spanW = xR - xL;

  const timeAxis = buildPiecewiseTimeAxis(tMin, tMax, model.allSpeechIntervals, xL, xR);

  // Vertical stage coordinates (1:1 0.5x match for 900x1200 poster; cleanly centered for pureVisual / emblem)
  const waveH = isEmblem ? 50.0 : 56.0;
  const specH = isEmblem ? 104.0 : 103.0;
  const blockH = isEmblem ? 118.0 : 132.0;
  const pureRibbonSpan = isEmblem ? 190.0 : 185.0;
  const pureStaggerExtra = isEmblem ? 16.6 : 23.0;
  const pureGraphicTotalH =
    model.cards.length > 0
      ? waveH + 4.0 + specH + pureRibbonSpan + blockH + pureStaggerExtra
      : waveH + 4.0 + specH;
  const waveTop = config.pureVisual
    ? Math.round((trimH - pureGraphicTotalH) * 0.5)
    : isEmblem
      ? 82.0
      : 221.0;
  const specTop = waveTop + waveH + 4.0;
  const specBot = specTop + specH;

  const ribTopY = specBot + 21.0;
  const blockBaseY = config.pureVisual ? specBot + pureRibbonSpan : isEmblem ? 430.0 : 569.0;

  const yRowIpa = isEmblem ? 658.0 : 782.5;
  const yRowStamp = isEmblem ? 726.0 : 857.5;
  const yRowTime = isEmblem ? 778.0 : 917.5;

  // --------------------------------------------------------------------------
  // <defs>: Munken Cream Paper + Pure-SVG Rotated C2 Halftone Dot Screens
  // (Zero <feGaussianBlur> / <feTurbulence> filters!)
  // --------------------------------------------------------------------------
  const grainDotColor = config.bgMode === 'transparent' ? '#FFFFFF' : RISO.paper;
  const mkHalftonePattern = (id: string, angle: number, spacing: number, radius: number, color: string, opacity: number) =>
    `<pattern id="${idPfx}${id}" width="${fmtNum(spacing, 2)}" height="${fmtNum(spacing, 2)}" patternUnits="userSpaceOnUse" patternTransform="rotate(${angle})">` +
    `<circle cx="${fmtNum(spacing * 0.5, 2)}" cy="${fmtNum(spacing * 0.5, 2)}" r="${fmtNum(radius, 2)}" fill="${color}" fill-opacity="${fmtNum(opacity, 2)}"/>` +
    `</pattern>`;

  const defs =
    `<radialGradient id="${idPfx}paper-grad" gradientUnits="userSpaceOnUse" cx="${fmtNum(trimW * 0.5)}" cy="${fmtNum(trimH * 0.42)}" r="${fmtNum(trimW * 0.9)}">` +
    `<stop offset="0%" stop-color="${RISO.paperLight}"/>` +
    `<stop offset="68%" stop-color="${RISO.paper}"/>` +
    `<stop offset="100%" stop-color="${RISO.paperDeep}"/>` +
    `</radialGradient>` +
    `<pattern id="${idPfx}ink-grain" width="4.5" height="4.5" patternUnits="userSpaceOnUse">` +
    `<circle cx="1.1" cy="1.1" r="0.45" fill="${grainDotColor}" fill-opacity="0.14"/>` +
    `<circle cx="3.3" cy="3.2" r="0.38" fill="${grainDotColor}" fill-opacity="0.10"/>` +
    `</pattern>` +
    `<pattern id="${idPfx}paper-tooth" width="12" height="12" patternUnits="userSpaceOnUse">` +
    `<circle cx="2.2" cy="3.0" r="0.52" fill="#B5A388" fill-opacity="0.09"/>` +
    `<circle cx="8.4" cy="9.2" r="0.42" fill="#9A8970" fill-opacity="0.08"/>` +
    `</pattern>` +
    // Burst & Venn rich halftone screens (Yellow 15°, Pink 45°, Cyan 75°)
    mkHalftonePattern('ht-y-burst', 15, 4.2, 1.48, RISO.yellow, 0.90) +
    mkHalftonePattern('ht-p-burst', 45, 4.0, 1.24, RISO.pink, 0.78) +
    mkHalftonePattern('ht-c-venn', 75, 4.0, 1.44, RISO.cyan, 0.88) +
    mkHalftonePattern('ht-p-venn', 45, 4.0, 1.44, RISO.pink, 0.88) +
    mkHalftonePattern('ht-y-venn', 15, 4.0, 1.48, RISO.yellow, 0.90) +
    // Translucent ribbon & sine-wave halftone screens
    mkHalftonePattern('ht-y-rib', 15, 3.8, 1.26, RISO.yellow, 0.76) +
    mkHalftonePattern('ht-p-rib', 45, 3.6, 1.06, RISO.pink, 0.68) +
    mkHalftonePattern('ht-c-rib', 75, 3.6, 1.06, RISO.cyan, 0.68) +
    // Card off-register underprint halftone screens
    mkHalftonePattern('ht-y-under', 15, 3.8, 1.42, RISO.yellow, 0.86) +
    mkHalftonePattern('ht-p-under', 45, 3.8, 1.22, RISO.pink, 0.72) +
    mkHalftonePattern('ht-c-under', 75, 3.8, 1.22, RISO.cyan, 0.72) +
    // Step wedge 70% / 42% / 20% density halftone screens for Pink, Yellow, Cyan
    mkHalftonePattern('sw-p-70', 45, 3.8, 1.42, RISO.pink, 0.92) +
    mkHalftonePattern('sw-p-42', 45, 3.8, 1.08, RISO.pink, 0.86) +
    mkHalftonePattern('sw-p-20', 45, 3.8, 0.74, RISO.pink, 0.82) +
    mkHalftonePattern('sw-y-70', 15, 3.8, 1.44, RISO.yellow, 0.94) +
    mkHalftonePattern('sw-y-42', 15, 3.8, 1.10, RISO.yellow, 0.88) +
    mkHalftonePattern('sw-y-20', 15, 3.8, 0.76, RISO.yellow, 0.84) +
    mkHalftonePattern('sw-c-70', 75, 3.8, 1.42, RISO.cyan, 0.92) +
    mkHalftonePattern('sw-c-42', 75, 3.8, 1.08, RISO.cyan, 0.86) +
    mkHalftonePattern('sw-c-20', 75, 3.8, 0.74, RISO.cyan, 0.82);

  // --------------------------------------------------------------------------
  // #paper-bg (Munken 240g Cream Stock; omitted when bgMode === 'transparent')
  // --------------------------------------------------------------------------
  const paperBgGroup =
    config.bgMode === 'transparent'
      ? ''
      : `<g id="paper-bg">` +
        `<rect x="${fmtNum(-bleed)}" y="${fmtNum(-bleed)}" width="${fmtNum(widthPt)}" height="${fmtNum(heightPt)}" fill="url(#${idPfx}paper-grad)"/>` +
        `<rect x="${fmtNum(-bleed)}" y="${fmtNum(-bleed)}" width="${fmtNum(widthPt)}" height="${fmtNum(heightPt)}" fill="url(#${idPfx}paper-tooth)"/>` +
        `<path d="${renderRisoCottonFibersPath(trimW, trimH, bleed)}" fill="none" stroke="rgba(182,167,142,0.16)" stroke-width="0.56"/>` +
        `</g>`;

  // --------------------------------------------------------------------------
  // #registration-marks (4 corner 3-drum Risograph bullseyes; purely graphic, retained in pureVisual)
  // --------------------------------------------------------------------------
  const regMarksGroup =
    `<g id="registration-marks">` +
    renderRegBullseyeSvg(56, 51, 5.0, isTransparent) +
    renderRegBullseyeSvg(trimW - 56, 51, 5.0, isTransparent) +
    renderRegBullseyeSvg(56, trimH - 51, 5.0, isTransparent) +
    renderRegBullseyeSvg(trimW - 56, trimH - 51, 5.0, isTransparent) +
    `</g>`;

  // --------------------------------------------------------------------------
  // #acoustic-traces (Borderless Kinetic 3-Drum Acoustic River + Clean Time Axis)
  // --------------------------------------------------------------------------
  const acousticParts: string[] = [];

  const hasAnyAcousticLayer =
    hasAudio && (config.showSpectrogram || config.showWaveform || (config.showPitch && f0Runs.length > 0));
  const bandRaster = hasAnyAcousticLayer
    ? renderRisoAcousticBandDataUrl({
        spec: specMatrix,
        waveformBins,
        f0Runs,
        showSpectrogram: config.showSpectrogram,
        showWaveform: config.showWaveform,
        showPitch: config.showPitch,
        hasAudio,
        tMin,
        tMax,
        contentLeft: xL,
        contentW: spanW,
        waveTop,
        waveH,
        specTop,
        specH,
        segments: timeAxis.segments,
        breaks: timeAxis.breaks,
        timeToX: timeAxis.timeToX,
        xToTime: timeAxis.xToTime,
        previewMode
      })
    : null;
  if (bandRaster?.dataUrl) {
    acousticParts.push(
      `<image x="${fmtNum(bandRaster.xPt)}" y="${fmtNum(bandRaster.yPt)}" width="${fmtNum(bandRaster.widthPt)}" height="${fmtNum(bandRaster.heightPt)}" href="${bandRaster.dataUrl}" preserveAspectRatio="none"${isTransparent ? ' opacity="0.96"' : ' style="mix-blend-mode:multiply"'}/>`
    );
  }

  // Crisp bottom acoustic baseline (always anchors ribbons/band; ticks & time labels hidden in pureVisual)
  const axisY = specBot + 3.0;
  if (!config.pureVisual || model.cards.length > 0 || hasAnyAcousticLayer) {
    acousticParts.push(
      `<line x1="${fmtNum(xL)}" y1="${fmtNum(axisY)}" x2="${fmtNum(xR)}" y2="${fmtNum(axisY)}" stroke="${RISO.navy}" stroke-opacity="0.85" stroke-width="0.85"/>`
    );
  }
  if (!config.pureVisual) {

    if (timeAxis.breaks.length === 0) {
      const minorStep = duration <= 2.5 ? 0.25 : duration <= 5.5 ? 0.5 : duration <= 14 ? 1.0 : duration <= 30 ? 2.0 : 5.0;
      const majorEvery = minorStep < 1 ? 2 : duration <= 5.5 ? 1 : 2;
      const tickCss = `600 7.2px ${POSTER_MONO_STACK}`;
      let lastLabelR = -100;
      let stepIdx = 0;
      for (let dt = 0; dt <= duration + 1e-4; dt += minorStep, stepIdx++) {
        const tVal = tMin + dt;
        const px = timeAxis.timeToX(tVal);
        const isMajor = stepIdx % majorEvery === 0;
        acousticParts.push(
          `<line x1="${fmtNum(px)}" y1="${fmtNum(axisY)}" x2="${fmtNum(px)}" y2="${fmtNum(axisY + (isMajor ? 5.2 : 3.4))}" stroke="${RISO.navy}" stroke-opacity="${isMajor ? '0.82' : '0.52'}" stroke-width="0.72"/>`
        );
        if (isMajor) {
          const lbl = `${tVal.toFixed(1)}s`;
          const lw = measurePx(lbl, tickCss);
          const cx = Math.max(xL + lw * 0.5, Math.min(xR - lw * 0.5, px));
          if (cx - lw * 0.5 >= lastLabelR + 10) {
            lastLabelR = cx + lw * 0.5;
            acousticParts.push(
              `<text x="${fmtNum(cx)}" y="${fmtNum(axisY + 14.5)}" text-anchor="middle" font-size="7.2" font-weight="600" fill="${RISO.navy}" fill-opacity="0.72" font-family="${escapeXml(POSTER_MONO_STACK)}">${lbl}</text>`
            );
          }
        }
      }
    } else {
      let lastLabelX = -100;
      timeAxis.segments.forEach((seg, idx) => {
        const sx = seg.x0;
        if (sx - lastLabelX >= 40) {
          acousticParts.push(
            `<line x1="${fmtNum(sx)}" y1="${fmtNum(axisY)}" x2="${fmtNum(sx)}" y2="${fmtNum(axisY + 5.0)}" stroke="${RISO.navy}" stroke-opacity="0.82" stroke-width="0.72"/>`,
            `<text x="${fmtNum(sx)}" y="${fmtNum(axisY + 14.5)}" text-anchor="${idx === 0 ? 'start' : 'middle'}" font-size="7.2" font-weight="600" fill="${RISO.navy}" fill-opacity="0.72" font-family="${escapeXml(POSTER_MONO_STACK)}">${seg.t0.toFixed(1)}s</text>`
          );
          lastLabelX = sx;
        }
        if (idx === timeAxis.segments.length - 1 && seg.x1 - lastLabelX >= 36) {
          acousticParts.push(
            `<line x1="${fmtNum(seg.x1)}" y1="${fmtNum(axisY)}" x2="${fmtNum(seg.x1)}" y2="${fmtNum(axisY + 5.0)}" stroke="${RISO.navy}" stroke-opacity="0.82" stroke-width="0.72"/>`,
            `<text x="${fmtNum(seg.x1)}" y="${fmtNum(axisY + 14.5)}" text-anchor="end" font-size="7.2" font-weight="600" fill="${RISO.navy}" fill-opacity="0.72" font-family="${escapeXml(POSTER_MONO_STACK)}">${seg.t1.toFixed(1)}s</text>`
          );
        }
      });
    }
  }

  // --------------------------------------------------------------------------
  // Card Column Geometry (up to 6 kinetic staggered cards across xL..xR)
  // --------------------------------------------------------------------------
  const cards = model.cards;
  const nCards = Math.max(1, cards.length);
  const cardGap = 11.0; // 22px / 2
  const availW = spanW - cardGap * (nCards - 1);

  const weights = cards.map((c) => {
    const gLen = splitGraphemes(c.mainText).length;
    const isLatin = /[A-Za-z]/.test(c.mainText);
    const textW = Math.max(0.95, 0.78 + gLen * (isLatin ? 0.08 : 0.105));
    const durW = Math.max(0.85, Math.min(1.45, ((c.xmax - c.xmin) / duration) * nCards));
    return Math.max(0.92, Math.min(1.65, textW * 0.72 + durW * 0.28));
  });
  const weightSum = weights.reduce((a, b) => a + b, 0) || 1;

  let curX = xL;
  const cardLayouts = cards.map((card, i) => {
    const cw = (weights[i] / weightSum) * availW;
    const x0 = curX;
    const x1 = curX + cw;
    const xc = x0 + cw * 0.5;
    curX = x1 + cardGap;

    const dy = (isEmblem ? 0.72 : 1.0) * STAGGER_DY_PT[i % STAGGER_DY_PT.length];
    const y0 = blockBaseY + dy;
    const y1 = y0 + blockH;
    const topX0 = timeAxis.timeToX(card.xmin);
    const topX1 = Math.max(topX0 + 8.0, timeAxis.timeToX(card.xmax));

    return { ...card, cw, x0, x1, xc, y0, y1, topX0, topX1 };
  });

  // --------------------------------------------------------------------------
  // #overprint-ribbons (Translucent S-Curve Bezier Ribbons; retained in pureVisual)
  // --------------------------------------------------------------------------
  const ribbonParts: string[] = [];

  if (cardLayouts.length > 0) {
    // Sweeping Translucent S-Curve Bezier Halftone Ink Ribbons
    const ribPatternMap: Record<InkKey, { pat: string; tint: string; tintOp: number }> = {
      pink: { pat: `url(#${idPfx}ht-p-rib)`, tint: RISO.pink, tintOp: 0.20 },
      cyan: { pat: `url(#${idPfx}ht-c-rib)`, tint: RISO.cyan, tintOp: 0.20 },
      yellow: { pat: `url(#${idPfx}ht-y-rib)`, tint: RISO.yellow, tintOp: 0.28 }
    };

    for (const cl of cardLayouts) {
      const off = PLATE_OFFSET[cl.ink];
      const rm = ribPatternMap[cl.ink];
      const tx0 = cl.topX0;
      const tx1 = cl.topX1;
      const bx0 = cl.x0 + 4.0;
      const bx1 = cl.x1 - 4.0;
      const y0 = ribTopY;
      const y1 = cl.y0 + 3.0;
      const ym1 = y0 + (y1 - y0) * 0.44;
      const ym2 = y0 + (y1 - y0) * 0.68;

      const ribD =
        `M ${fmtNum(tx0)} ${fmtNum(y0)} ` +
        `L ${fmtNum(tx1)} ${fmtNum(y0)} ` +
        `C ${fmtNum(tx1 + 7.0)} ${fmtNum(ym1)}, ${fmtNum(bx1 + 6.0)} ${fmtNum(ym2)}, ${fmtNum(bx1)} ${fmtNum(y1)} ` +
        `L ${fmtNum(bx0)} ${fmtNum(y1)} ` +
        `C ${fmtNum(bx0 - 6.0)} ${fmtNum(ym2)}, ${fmtNum(tx0 - 7.0)} ${fmtNum(ym1)}, ${fmtNum(tx0)} ${fmtNum(y0)} Z`;

      ribbonParts.push(
        `<g transform="translate(${off.dx} ${off.dy})">` +
          `<path d="${ribD}" fill="${rm.tint}" fill-opacity="${rm.tintOp}"/>` +
          `<path d="${ribD}" fill="${rm.pat}"/>` +
          `</g>`
      );
    }
  }

  // --------------------------------------------------------------------------
  // #annotation-layers (Dancing Staggered Risograph Utterance Cards)
  // --------------------------------------------------------------------------
  const cardParts: string[] = [];
  const underPatMap: Record<InkKey, { pat: string; tint: string; tintOp: number }> = {
    yellow: { pat: `url(#${idPfx}ht-y-under)`, tint: RISO.yellow, tintOp: 0.34 },
    pink: { pat: `url(#${idPfx}ht-p-under)`, tint: RISO.pink, tintOp: 0.24 },
    cyan: { pat: `url(#${idPfx}ht-c-under)`, tint: RISO.cyan, tintOp: 0.24 }
  };
  const knockoutCream = config.bgMode === 'transparent' ? '#FFFFFF' : RISO.creamKo;

  if (cardLayouts.length > 0) {
    for (const cl of cardLayouts) {
      const up = underPatMap[cl.under];
      const mainColor = RISO[cl.ink];
      const fgColor = cl.ink === 'yellow' ? RISO.navy : knockoutCream;

      // 1. Deliberate +4.5pt off-register contrasting halftone underprint shadow
      cardParts.push(
        `<g ${isTransparent ? 'opacity="0.86"' : 'style="mix-blend-mode:multiply"'}>` +
          `<rect x="${fmtNum(cl.x0 + 4.5)}" y="${fmtNum(cl.y0 + 4.5)}" width="${fmtNum(cl.cw)}" height="${fmtNum(blockH)}" fill="${up.tint}" fill-opacity="${up.tintOp}"/>` +
          `<rect x="${fmtNum(cl.x0 + 4.5)}" y="${fmtNum(cl.y0 + 4.5)}" width="${fmtNum(cl.cw)}" height="${fmtNum(blockH)}" fill="${up.pat}"/>` +
          `</g>`
      );

      // 2. Opaque paper knockout so saturated soy-ink card stays luminous over crossing ribbons
      if (!isTransparent) {
        cardParts.push(
          `<rect x="${fmtNum(cl.x0)}" y="${fmtNum(cl.y0)}" width="${fmtNum(cl.cw)}" height="${fmtNum(blockH)}" fill="${RISO.paper}"/>`
        );
      }

      // 3. Main saturated Riso soy-ink card body + subtle stencil grain
      cardParts.push(
        `<rect x="${fmtNum(cl.x0)}" y="${fmtNum(cl.y0)}" width="${fmtNum(cl.cw)}" height="${fmtNum(blockH)}" fill="${mainColor}" fill-opacity="${cl.ink === 'yellow' ? '0.98' : '0.96'}"/>`,
        `<rect x="${fmtNum(cl.x0)}" y="${fmtNum(cl.y0)}" width="${fmtNum(cl.cw)}" height="${fmtNum(blockH)}" fill="url(#${idPfx}ink-grain)"/>`
      );

      // 4-6. Card typography (hidden in pureVisual so cards remain pure duotone Riso ink blocks)
      if (!config.pureVisual) {
        // 4. Corner index number (top-left) & speaker / tier tag (top-right)
        cardParts.push(
          `<text x="${fmtNum(cl.x0 + 9.0)}" y="${fmtNum(cl.y0 + 18.0)}" font-size="12.0" font-weight="900" fill="${fgColor}" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}">${cl.num}</text>`
        );
        if (cl.topRightTag) {
          const maxTagW = Math.max(24, cl.cw - 36);
          const tagDisp = truncateByGraphemes(cl.topRightTag, maxTagW, `700 7.2px ${POSTER_SANS_STACK}`);
          cardParts.push(
            `<text x="${fmtNum(cl.x1 - 9.0)}" y="${fmtNum(cl.y0 + 16.5)}" text-anchor="end" font-size="7.2" font-weight="700" letter-spacing="0.3" fill="${fgColor}" fill-opacity="0.88" font-family="${escapeXml(POSTER_SANS_STACK)}">${escapeXml(tagDisp)}</text>`
          );
        }

        // 5. Bold centered 1- or 2-line display phrase
        const maxTextW = Math.max(28, cl.cw - 16);
        const gLen = splitGraphemes(cl.mainText).length;
        const baseFs = gLen <= 4 ? 21.0 : gLen <= 8 ? 18.0 : 15.5;
        const { lines, effFontSize } = wrapCardText(cl.mainText, maxTextW, baseFs);
        const lineStep = effFontSize * 1.28;
        const centerY = cl.y0 + blockH * 0.54;
        const firstLineY = centerY - ((lines.length - 1) * lineStep) * 0.5;
        lines.forEach((ln, li) => {
          cardParts.push(
            `<text x="${fmtNum(cl.xc)}" y="${fmtNum(firstLineY + li * lineStep)}" text-anchor="middle" dominant-baseline="central" font-size="${fmtNum(effFontSize)}" font-weight="900" letter-spacing="0.4" fill="${fgColor}" font-family="${escapeXml(POSTER_SANS_STACK)}">${escapeXml(ln)}</text>`
          );
        });

        // 6. Subtle bottom duration inside card (`0.00–0.97s`)
        cardParts.push(
          `<text x="${fmtNum(cl.xc)}" y="${fmtNum(cl.y1 - 9.5)}" text-anchor="middle" font-size="6.8" font-weight="600" fill="${fgColor}" fill-opacity="0.86" font-family="${escapeXml(POSTER_MONO_STACK)}">${cl.xmin.toFixed(2)}–${cl.xmax.toFixed(2)}s</text>`
        );
      }
    }
  } else if (config.pureVisual && !hasAnyAcousticLayer) {
    // Pure-visual 0-tier + 0-audio fallback: iconic centered 3-drum Risograph Venn overprint emblem (never blank)
    const vcx = trimW * 0.5;
    const vcy = trimH * 0.5;
    const vr = isEmblem ? 102.0 : 118.0;
    cardParts.push(
      `<g id="riso-pure-venn" ${isTransparent ? 'opacity="0.86"' : 'style="mix-blend-mode:multiply"'}>` +
        `<circle cx="${fmtNum(vcx - vr * 0.54)}" cy="${fmtNum(vcy - vr * 0.32)}" r="${vr}" fill="${RISO.pink}" fill-opacity="0.22"/>` +
        `<circle cx="${fmtNum(vcx - vr * 0.54)}" cy="${fmtNum(vcy - vr * 0.32)}" r="${vr}" fill="url(#${idPfx}ht-p-venn)"/>` +
        `<circle cx="${fmtNum(vcx + vr * 0.54)}" cy="${fmtNum(vcy - vr * 0.32)}" r="${vr}" fill="${RISO.cyan}" fill-opacity="0.22"/>` +
        `<circle cx="${fmtNum(vcx + vr * 0.54)}" cy="${fmtNum(vcy - vr * 0.32)}" r="${vr}" fill="url(#${idPfx}ht-c-venn)"/>` +
        `<circle cx="${fmtNum(vcx)}" cy="${fmtNum(vcy + vr * 0.52)}" r="${vr}" fill="${RISO.yellow}" fill-opacity="0.26"/>` +
        `<circle cx="${fmtNum(vcx)}" cy="${fmtNum(vcy + vr * 0.52)}" r="${vr}" fill="url(#${idPfx}ht-y-venn)"/>` +
        `</g>` +
        renderNavyBullseyeSvg(vcx, vcy, 16.0, 0.72)
    );
  }

  // --------------------------------------------------------------------------
  // #point-markers (Lower Rhythmic Phonetic & Rubber-Stamp Cascade)
  // --------------------------------------------------------------------------
  const cascadeParts: string[] = [];

  if (!config.pureVisual && cardLayouts.length > 0) {
    // Horizontal dashed row guides
    for (const ry of [yRowIpa - 17.0, yRowStamp - 24.0, yRowTime - 14.0]) {
      cascadeParts.push(
        `<line x1="${fmtNum(xL)}" y1="${fmtNum(ry)}" x2="${fmtNum(xR)}" y2="${fmtNum(ry)}" stroke="${RISO.navy}" stroke-opacity="0.34" stroke-width="0.6" stroke-dasharray="2.0 2.5"/>`
      );
    }

    // Vertical stems dropping from each staggered card center + anchor dot
    for (const cl of cardLayouts) {
      const stemTop = cl.y1 + 8.0;
      const stemBot = yRowIpa - 20.0;
      if (stemBot > stemTop + 2) {
        cascadeParts.push(
          `<line x1="${fmtNum(cl.xc)}" y1="${fmtNum(stemTop)}" x2="${fmtNum(cl.xc)}" y2="${fmtNum(stemBot)}" stroke="${RISO.navy}" stroke-opacity="0.44" stroke-width="0.72"/>`,
          `<circle cx="${fmtNum(cl.xc)}" cy="${fmtNum(stemBot)}" r="2.0" fill="${RISO.navy}" fill-opacity="0.48"/>`
        );
      }

      // Row 1: IPA / Secondary transcription (clean 1- or 2-line wrap)
      if (cl.ipaLine) {
        const toks = cl.ipaLine.split(/\s+/).filter(Boolean);
        const isIpa = IPA_CHAR_RE.test(cl.ipaLine) || toks.length >= 2;
        const ipaLines =
          toks.length > 6
            ? [
                (isIpa ? '/' : '') + toks.slice(0, Math.ceil(toks.length / 2)).join(' '),
                toks.slice(Math.ceil(toks.length / 2)).join(' ') + (isIpa ? '/' : '')
              ]
            : [isIpa ? `/${cl.ipaLine}/` : cl.ipaLine];
        const maxIpaW = Math.max(24, cl.cw - 4);
        let ipaFs = 8.6;
        const longestW = Math.max(...ipaLines.map((il) => measurePx(il, `500 ${ipaFs.toFixed(1)}px ${POSTER_IPA_STACK}`)));
        if (longestW > maxIpaW && longestW > 0) {
          ipaFs = Math.max(6.8, ipaFs * (maxIpaW / longestW));
        }
        const startY = ipaLines.length === 1 ? yRowIpa + 4.0 : yRowIpa - 2.5;
        ipaLines.forEach((il, li) => {
          const disp = truncateByGraphemes(il, maxIpaW, `500 ${ipaFs.toFixed(1)}px ${POSTER_IPA_STACK}`);
          cascadeParts.push(
            `<text x="${fmtNum(cl.xc)}" y="${fmtNum(startY + li * 13.5)}" text-anchor="middle" font-size="${fmtNum(ipaFs)}" font-weight="500" fill="${RISO.navy}" fill-opacity="0.88" font-family="${escapeXml(POSTER_IPA_STACK)}">${escapeXml(disp)}</text>`
          );
        });
      } else {
        const emptyLabel = cl.isParaling ? '— 非言语声学 —' : '— 声学语段 —';
        const emptyCol = cl.ink === 'cyan' ? RISO.cyan : RISO.pink;
        cascadeParts.push(
          `<text x="${fmtNum(cl.xc)}" y="${fmtNum(yRowIpa + 4.0)}" text-anchor="middle" font-size="8.0" font-weight="700" fill="${emptyCol}" fill-opacity="0.82" font-family="${escapeXml(POSTER_SANS_STACK)}">${emptyLabel}</text>`
        );
      }

      // Row 2: Playful Riso Stamp Pill (outline frame for Pink/Cyan; solid Yellow fill + Navy text for Yellow)
      const stFont = IPA_CHAR_RE.test(cl.stampText) ? POSTER_IPA_STACK : POSTER_SANS_STACK;
      const maxStampTextW = Math.max(28, cl.cw - 18);
      let stFs = 9.0;
      while (measurePx(cl.stampText, `700 ${stFs.toFixed(1)}px ${stFont}`) > maxStampTextW && stFs > 7.2) {
        stFs -= 0.4;
      }
      const dispStamp = truncateByGraphemes(cl.stampText, maxStampTextW, `700 ${stFs.toFixed(1)}px ${stFont}`);
      const stTextW = measurePx(dispStamp, `700 ${stFs.toFixed(1)}px ${stFont}`);
      const pw = Math.min(cl.cw - 2, Math.max(62.0, stTextW + 17.0));
      const ph = 21.0;

      if (cl.ink === 'yellow') {
        cascadeParts.push(
          `<rect x="${fmtNum(cl.xc - pw * 0.5)}" y="${fmtNum(yRowStamp - ph * 0.5)}" width="${fmtNum(pw)}" height="${fmtNum(ph)}" fill="${RISO.yellow}" ${isTransparent ? 'fill-opacity="0.88"' : 'fill-opacity="0.92" style="mix-blend-mode:multiply"'}/>`,
          `<text x="${fmtNum(cl.xc)}" y="${fmtNum(yRowStamp)}" text-anchor="middle" dominant-baseline="central" font-size="${fmtNum(stFs)}" font-weight="700" letter-spacing="0.5" fill="${RISO.navy}" font-family="${escapeXml(stFont)}">${escapeXml(dispStamp)}</text>`
        );
      } else {
        const col = RISO[cl.ink];
        cascadeParts.push(
          `<rect x="${fmtNum(cl.xc - pw * 0.5)}" y="${fmtNum(yRowStamp - ph * 0.5)}" width="${fmtNum(pw)}" height="${fmtNum(ph)}" fill="none" stroke="${col}" stroke-width="1.25"/>`,
          `<text x="${fmtNum(cl.xc)}" y="${fmtNum(yRowStamp)}" text-anchor="middle" dominant-baseline="central" font-size="${fmtNum(stFs)}" font-weight="700" letter-spacing="0.5" fill="${col}" font-family="${escapeXml(stFont)}">${escapeXml(dispStamp)}</text>`
        );
      }

      // Row 3: Millisecond Duration
      const durMs = Math.round((cl.xmax - cl.xmin) * 1000);
      cascadeParts.push(
        `<text x="${fmtNum(cl.xc)}" y="${fmtNum(yRowTime + 4.5)}" text-anchor="middle" font-size="7.6" font-weight="600" fill="${RISO.navy}" fill-opacity="0.76" font-family="${escapeXml(POSTER_MONO_STACK)}">${durMs} ms</text>`
      );
    }
  }

  // --------------------------------------------------------------------------
  // #editorial-copy (Top Kinetic Double-Drum Masthead + Bottom Printmaker's Proof Strip)
  // --------------------------------------------------------------------------
  let editorialGroup = '';
  if (showEditorial) {
    const edParts: string[] = [];

    // --- A. TOP PLAYFUL KINETIC MASTHEAD (y = 41..210) ---
    // Right Sunflower Yellow + Fluorescent Pink dual halftone burst behind Chinese title
    edParts.push(
      `<g id="riso-masthead-burst" ${isTransparent ? 'opacity="0.86"' : 'style="mix-blend-mode:multiply"'}>` +
        `<circle cx="774" cy="116" r="63" fill="${RISO.yellow}" fill-opacity="0.22"/>` +
        `<circle cx="774" cy="116" r="63" fill="url(#${idPfx}ht-y-burst)"/>` +
        `<circle cx="706" cy="133" r="36" fill="${RISO.pink}" fill-opacity="0.16"/>` +
        `<circle cx="706" cy="133" r="36" fill="url(#${idPfx}ht-p-burst)"/>` +
        `</g>`
    );

    // Left monumental two-line double-struck title: RISO / VOICE (Pink + Cyan multiply -> electric violet on paper; clean opacity on transparent)
    const mastheadTextOp = isTransparent ? ' fill-opacity="0.82"' : '';
    edParts.push(
      `<g id="riso-masthead-title"${isTransparent ? '' : ' style="mix-blend-mode:multiply"'}>` +
        `<text x="68" y="114" font-size="72" font-weight="900" letter-spacing="-1.5" fill="${RISO.pink}"${mastheadTextOp} font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}">RISO</text>` +
        `<text x="73" y="118" font-size="72" font-weight="900" letter-spacing="-1.5" fill="${RISO.cyan}"${mastheadTextOp} font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}">RISO</text>` +
        `<text x="68" y="186" font-size="72" font-weight="900" letter-spacing="-1.5" fill="${RISO.pink}"${mastheadTextOp} font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}">VOICE</text>` +
        `<text x="73" y="190" font-size="72" font-weight="900" letter-spacing="-1.5" fill="${RISO.cyan}"${mastheadTextOp} font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}">VOICE</text>` +
        `</g>`
    );

    // Right bold CJK Serif title (dynamic title, auto-fitted so it never touches RISO / VOICE)
    const rawTitle = config.copy.title.trim() || autoCopy.title || '孔版印画';
    let zhFs = 41.0;
    const maxTitleW = 390.0;
    while (measurePx(rawTitle, `900 ${zhFs.toFixed(1)}px ${POSTER_CJK_SERIF_STACK}`) > maxTitleW && zhFs > 22.0) {
      zhFs -= 1.5;
    }
    const dispTitle = truncateByGraphemes(rawTitle, maxTitleW, `900 ${zhFs.toFixed(1)}px ${POSTER_CJK_SERIF_STACK}`);
    edParts.push(
      `<text x="832" y="110" text-anchor="end" font-size="${fmtNum(zhFs)}" font-weight="900" letter-spacing="2.8" fill="${RISO.navy}" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}">${escapeXml(dispTitle)}</text>`
    );

    // Right subtitle / quote
    const rawSub = config.copy.subtitle.trim() || autoCopy.subtitle;
    const subQuote = rawSub ? (rawSub.startsWith('「') ? rawSub : `「${rawSub}」`) : '';
    if (subQuote) {
      const dispSub = truncateByGraphemes(subQuote, 430, `700 12.2px ${POSTER_CJK_SERIF_STACK}`);
      edParts.push(
        `<text x="832" y="142" text-anchor="end" font-size="12.2" font-weight="700" letter-spacing="0.5" fill="${RISO.navy}" fill-opacity="0.92" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}">${escapeXml(dispSub)}</text>`
      );
    }

    // Right 3-color acoustic legend pills (声波起伏 WAVE / 声音频谱 SPEC / 声调曲线 F0)
    const legendItems: Array<{ label: string; color: string; on: boolean }> = [
      { label: '声调曲线 F0', color: RISO.yellow, on: hasAudio && config.showPitch && f0Runs.length > 0 },
      { label: '声音频谱 SPEC', color: RISO.cyan, on: hasAudio && config.showSpectrogram },
      { label: '声波起伏 WAVE', color: RISO.pink, on: hasAudio && config.showWaveform }
    ].filter((it) => it.on);

    let legX = 832.0;
    const legY = 171.0;
    const legCss = `700 8.2px ${POSTER_SANS_STACK}`;
    for (const item of legendItems) {
      const lw = measurePx(item.label, legCss);
      const lx = legX - lw;
      edParts.push(
        `<text x="${fmtNum(lx)}" y="${fmtNum(legY)}" font-size="8.2" font-weight="700" fill="${RISO.navy}" fill-opacity="0.88" font-family="${escapeXml(POSTER_SANS_STACK)}">${escapeXml(item.label)}</text>`,
        `<circle cx="${fmtNum(lx - 7.5)}" cy="${fmtNum(legY - 2.8)}" r="3.5" fill="${item.color}"${isTransparent ? ' fill-opacity="0.90"' : ' style="mix-blend-mode:multiply"'}/>`
      );
      legX = lx - 22.0;
    }

    // --- F. BOTTOM RISOGRAPH PRINTMAKER'S PROOF STRIP (y = 972..1132) ---
    edParts.push(
      `<line x1="${fmtNum(xL)}" y1="972.5" x2="${fmtNum(xR)}" y2="972.5" stroke="${RISO.navy}" stroke-width="1.35"/>`
    );

    // Left: 3-Drum 4-Step Density Step Wedge Calibration Strip (100% / 70% / 42% / 20%)
    edParts.push(
      `<text x="${fmtNum(xL)}" y="995" font-size="7.5" font-weight="700" letter-spacing="0.5" fill="${RISO.navy}" font-family="${escapeXml(POSTER_MONO_STACK)}">DRUM DENSITY STEP WEDGE  ·  SOY-INK CALIBRATION</text>`
    );

    const drumRows: Array<{ label: string; solid: string; pats: [string, string, string] }> = [
      { label: 'FLUO PINK', solid: RISO.pink, pats: ['sw-p-70', 'sw-p-42', 'sw-p-20'] },
      { label: 'SUNFLOWER', solid: RISO.yellow, pats: ['sw-y-70', 'sw-y-42', 'sw-y-20'] },
      { label: 'AQUA CYAN', solid: RISO.cyan, pats: ['sw-c-70', 'sw-c-42', 'sw-c-20'] }
    ];
    drumRows.forEach((dr, rowI) => {
      const ry = 1008.0 + rowI * 21.0;
      edParts.push(
        `<text x="${fmtNum(xL)}" y="${fmtNum(ry + 10.0)}" font-size="6.8" font-weight="600" fill="${RISO.navy}" fill-opacity="0.85" font-family="${escapeXml(POSTER_MONO_STACK)}">${dr.label}</text>`
      );
      for (let sI = 0; sI < 4; sI++) {
        const bx = xL + 56.0 + sI * 38.0;
        const fillAttr = sI === 0 ? dr.solid : `url(#${idPfx}${dr.pats[sI - 1]})`;
        edParts.push(
          `<rect x="${fmtNum(bx)}" y="${fmtNum(ry)}" width="34" height="14" fill="${fillAttr}"${isTransparent ? ' fill-opacity="0.90"' : ' style="mix-blend-mode:multiply"'}/>`
        );
      }
    });
    // Subtle step density percentage ticks beneath the 4 columns
    ['100%', '70%', '42%', '20%'].forEach((pct, sI) => {
      const cx = xL + 56.0 + sI * 38.0 + 17.0;
      edParts.push(
        `<text x="${fmtNum(cx)}" y="1080" text-anchor="middle" font-size="6.2" font-weight="600" fill="${RISO.navy}" fill-opacity="0.56" font-family="${escapeXml(POSTER_MONO_STACK)}">${pct}</text>`
      );
    });

    // Center: Dynamic Acoustic Stats Summary (x = 314..694)
    const cxStats = 314.0;
    const maxStatsW = 374.0;
    const srLabel =
      hasAudio && audioSampleRate > 0
        ? `${(audioSampleRate / 1000).toFixed(audioSampleRate % 1000 === 0 ? 0 : 1)} KHZ`
        : 'TEXTGRID VECTOR';
    const sideTag = (autoCopy.sideLabel || 'RISO VOICEPRINT').toUpperCase();
    const statLine1 = truncateByGraphemes(
      `${sideTag}  ·  ${duration.toFixed(2)} SEC  ·  ${srLabel}`,
      maxStatsW,
      `700 7.5px ${POSTER_MONO_STACK}`
    );
    const statLine2 = truncateByGraphemes(
      model.speakerBreakdownLine,
      maxStatsW,
      `600 7.4px ${POSTER_MONO_STACK}`
    );
    const f0PointCount = f0Runs.reduce((acc, run) => acc + run.length, 0);
    const statLine3Raw =
      hasAudio && f0PointCount > 0
        ? `F0 CONTOUR ${f0Runs.length} VOICED RUNS (${f0PointCount} PTS)  ·  WINDOW ${tMin.toFixed(2)}–${tMax.toFixed(2)}S`
        : `TIERS ${intervalEntries.length} INTERVAL  ·  ${sortedPoints.length} POINT LANDMARKS  ·  ${tMin.toFixed(2)}–${tMax.toFixed(2)}S`;
    const statLine3 = truncateByGraphemes(statLine3Raw, maxStatsW, `600 7.0px ${POSTER_MONO_STACK}`);
    const statLine4Raw =
      config.copy.footer.trim() || 'RISO MZ-1070  ·  4-DRUM OVERPRINT  ·  SOY INK  ·  MUNKEN 240G';
    const statLine4 = truncateByGraphemes(statLine4Raw, maxStatsW, `700 7.2px ${POSTER_MONO_STACK}`);

    edParts.push(
      `<text x="${fmtNum(cxStats)}" y="995" font-size="7.5" font-weight="700" letter-spacing="0.4" fill="${RISO.navy}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(statLine1)}</text>`,
      `<text x="${fmtNum(cxStats)}" y="1017" font-size="7.4" font-weight="600" fill="${RISO.navy}" fill-opacity="0.85" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(statLine2)}</text>`,
      `<text x="${fmtNum(cxStats)}" y="1036" font-size="7.0" font-weight="600" fill="${RISO.navy}" fill-opacity="0.72" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(statLine3)}</text>`,
      `<text x="${fmtNum(cxStats)}" y="1062" font-size="7.2" font-weight="700" letter-spacing="0.3" fill="${RISO.pink}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(statLine4)}</text>`
    );

    // Right: Iconic 3-Circle Venn Soy-Ink Overprint Registration Proof
    const vcx = 770.0;
    const vcy = 1047.0;
    const vr = 31.0;
    edParts.push(
      `<g id="riso-venn-proof" ${isTransparent ? 'opacity="0.82"' : 'style="mix-blend-mode:multiply"'}>` +
        `<circle cx="${fmtNum(vcx - 17.0)}" cy="${fmtNum(vcy - 10.0)}" r="${vr}" fill="${RISO.pink}" fill-opacity="0.22"/>` +
        `<circle cx="${fmtNum(vcx - 17.0)}" cy="${fmtNum(vcy - 10.0)}" r="${vr}" fill="url(#${idPfx}ht-p-venn)"/>` +
        `<circle cx="${fmtNum(vcx + 17.0)}" cy="${fmtNum(vcy - 10.0)}" r="${vr}" fill="${RISO.cyan}" fill-opacity="0.22"/>` +
        `<circle cx="${fmtNum(vcx + 17.0)}" cy="${fmtNum(vcy - 10.0)}" r="${vr}" fill="url(#${idPfx}ht-c-venn)"/>` +
        `<circle cx="${fmtNum(vcx)}" cy="${fmtNum(vcy + 16.0)}" r="${vr}" fill="${RISO.yellow}" fill-opacity="0.26"/>` +
        `<circle cx="${fmtNum(vcx)}" cy="${fmtNum(vcy + 16.0)}" r="${vr}" fill="url(#${idPfx}ht-y-venn)"/>` +
        `</g>` +
        renderNavyBullseyeSvg(vcx, vcy, 8.0, 0.72)
    );

    editorialGroup = `<g id="editorial-copy">${edParts.join('')}</g>`;
  }

  const printMarksGroup = config.includeBleed ? renderPrintMarksSvg(trimW, trimH, bleed) : '';

  const emblemOffsetY =
    isEmblem && !config.pureVisual
      ? Math.round((trimH - ((cardLayouts.length > 0 ? yRowTime : specBot) + 18 + waveTop)) * 0.5)
      : 0;

  const svgMarkup =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtNum(widthPt)}pt" height="${fmtNum(heightPt)}pt" viewBox="${fmtNum(-bleed)} ${fmtNum(-bleed)} ${fmtNum(widthPt)} ${fmtNum(heightPt)}">` +
    `<defs>${defs}</defs>` +
    paperBgGroup +
    regMarksGroup +
    (isEmblem ? `<g transform="translate(0 ${fmtNum(emblemOffsetY)})">` : '') +
    `<g id="acoustic-traces">${acousticParts.join('')}</g>` +
    `<g id="overprint-ribbons" ${isTransparent ? 'opacity="0.84"' : 'style="mix-blend-mode:multiply"'}>${ribbonParts.join('')}</g>` +
    `<g id="annotation-layers">${cardParts.join('')}</g>` +
    `<g id="point-markers">${cascadeParts.join('')}</g>` +
    (isEmblem ? '</g>' : '') +
    editorialGroup +
    printMarksGroup +
    `</svg>`;

  return {
    svgMarkup,
    widthPt,
    heightPt,
    trimWidthPt: trimW,
    trimHeightPt: trimH,
    bleedPt: bleed,
    activeIntervalCount: intervalEntries.length,
    activePointCount: sortedPoints.length
  };
}
