import { pinyin } from 'pinyin-pro';
import { parsePinyinSequence } from './mandarinFrontend.js';

const HANZI_RE = /\p{Script=Han}/u;
const PAUSE_CHAR_RE = /^[，。、；：！？,.;!?/|\n]$/;

const DIACRITIC_MAP = Object.freeze({
  'ā': ['a', 1], 'á': ['a', 2], 'ǎ': ['a', 3], 'à': ['a', 4],
  'ō': ['o', 1], 'ó': ['o', 2], 'ǒ': ['o', 3], 'ò': ['o', 4],
  'ē': ['e', 1], 'é': ['e', 2], 'ě': ['e', 3], 'è': ['e', 4],
  'ī': ['i', 1], 'í': ['i', 2], 'ǐ': ['i', 3], 'ì': ['i', 4],
  'ū': ['u', 1], 'ú': ['u', 2], 'ǔ': ['u', 3], 'ù': ['u', 4],
  'ǖ': ['v', 1], 'ǘ': ['v', 2], 'ǚ': ['v', 3], 'ǜ': ['v', 4],
  'ü': ['v', 0],
  'ń': ['n', 2], 'ň': ['n', 3], 'ǹ': ['n', 4],
  'ḿ': ['m', 2],
});

const TONE_MARKS = Object.freeze({
  a: ['a', 'ā', 'á', 'ǎ', 'à', 'a'],
  o: ['o', 'ō', 'ó', 'ǒ', 'ò', 'o'],
  e: ['e', 'ē', 'é', 'ě', 'è', 'e'],
  i: ['i', 'ī', 'í', 'ǐ', 'ì', 'i'],
  u: ['u', 'ū', 'ú', 'ǔ', 'ù', 'u'],
  v: ['ü', 'ǖ', 'ǘ', 'ǚ', 'ǜ', 'ü'],
  n: ['n', 'n', 'ń', 'ň', 'ǹ', 'n'],
  m: ['m', 'm', 'ḿ', 'm', 'm', 'm'],
});

const INITIALS_ORDERED = Object.freeze([
  'zh', 'ch', 'sh',
  'b', 'p', 'm', 'f',
  'd', 't', 'n', 'l',
  'g', 'k', 'h',
  'j', 'q', 'x',
  'r', 'z', 'c', 's',
  'y', 'w',
]);

// Finals supported by mandarinFrontend.js decomposeFinal()
const VALID_FINALS = new Set([
  'a', 'o', 'e', 'i', 'u', 'v', 'er',
  'ai', 'ei', 'ao', 'ou',
  'an', 'en', 'ang', 'eng', 'ong',
  'ia', 'ie', 'io', 'iao', 'iu', 'iou', 'ian', 'in', 'iang', 'ing', 'iong',
  'ua', 'uo', 'uai', 'ui', 'uei', 'uan', 'un', 'uen', 'uang', 'ueng',
  've', 'van', 'vn',
]);

const ZERO_INITIAL_FINALS = new Set([
  'a', 'o', 'e', 'er',
  'ai', 'ei', 'ao', 'ou',
  'an', 'en', 'ang', 'eng',
]);

const UNSYNTHESIZABLE_BASES = new Set(['r', 'ng', 'm', 'n', 'hm', 'hng', 'ê']);

const INTERJECTION_FALLBACK_MAP = Object.freeze({
  ng: 'en',
  n: 'en',
  m: 'en',
  hm: 'hen',
  hng: 'heng',
  ê: 'ei',
});

const NON_LABIAL_O_INITIALS = new Set(['', 'b', 'p', 'm', 'f', 'l', 'y']);
const PALATAL_OR_ALVEOLAR_V_INITIALS = new Set(['n', 'l', 'j', 'q', 'x', 'y']);
const INVALID_I_INITIALS = new Set(['g', 'k', 'h', 'f', 'w']);

const dictCandidateCache = new Map();

/**
 * Check whether the given string contains at least one CJK Han ideograph.
 */
export function containsHanzi(input) {
  return typeof input === 'string' && HANZI_RE.test(input);
}

/**
 * Format a normalized ASCII base (using `v` for `n/l + ü`, `u` for `j/q/x/y + ü`)
 * and tone (1-5) into standard diacritic-marked Pinyin.
 */
function formatMarkedSyllable(base, tone) {
  const t = tone >= 1 && tone <= 5 ? tone | 0 : 5;
  const orthoBase = /^[jqxy]v/.test(base) ? base[0] + 'u' + base.slice(2) : base;
  const display = orthoBase.replace(/v/g, 'ü');
  if (t === 5) return display;

  const vowels = 'aoeiuv';
  let idx = -1;
  for (const v of ['a', 'o', 'e']) {
    const pos = orthoBase.indexOf(v);
    if (pos >= 0) {
      idx = pos;
      break;
    }
  }
  if (idx < 0) {
    // Handles iu -> ú, ui -> ī, and single i/u/ü
    for (let i = orthoBase.length - 1; i >= 0; i--) {
      if (vowels.includes(orthoBase[i])) {
        idx = i;
        break;
      }
    }
  }
  if (idx < 0) {
    for (const ch of ['n', 'm']) {
      const pos = orthoBase.indexOf(ch);
      if (pos >= 0) {
        idx = pos;
        break;
      }
    }
  }
  if (idx < 0) return display;

  const ch = orthoBase[idx];
  const marked = TONE_MARKS[ch] ? TONE_MARKS[ch][t] : ch;
  return (orthoBase.slice(0, idx) + marked + orthoBase.slice(idx + 1)).replace(/v/g, 'ü');
}

/**
 * Mirror mandarinFrontend.js initial/final decomposition and verify the syllable
 * hits a real formant trajectory in decomposeFinal() rather than falling back.
 */
function decomposeMandarinBase(ascii) {
  if (!ascii || UNSYNTHESIZABLE_BASES.has(ascii)) return null;

  let initial = '';
  let final = ascii;
  for (const ini of INITIALS_ORDERED) {
    if (ascii.startsWith(ini) && ascii.length > ini.length) {
      initial = ini;
      final = ascii.slice(ini.length);
      break;
    }
  }

  if (initial === 'y') {
    if (final.startsWith('u')) {
      final = 'v' + final.slice(1);
    } else if (final !== 'i' && final !== 'in' && final !== 'ing' && !final.startsWith('i')) {
      final = 'i' + final;
    }
  } else if (initial === 'w') {
    if (final !== 'u' && !final.startsWith('u')) {
      final = 'u' + final;
    }
  } else if (initial === 'j' || initial === 'q' || initial === 'x') {
    if (final.startsWith('u')) {
      final = 'v' + final.slice(1);
    }
  }

  if (!VALID_FINALS.has(final)) return null;
  if (!initial && !ZERO_INITIAL_FINALS.has(final)) return null;
  if (initial && final.startsWith('v') && !PALATAL_OR_ALVEOLAR_V_INITIALS.has(initial)) return null;
  if (final === 'o' && !NON_LABIAL_O_INITIALS.has(initial)) return null;
  if (final === 'e' && initial === 'w') return null;
  if (final === 'i' && INVALID_I_INITIALS.has(initial)) return null;

  return { initial, final };
}

/**
 * Normalize a single Pinyin syllable (tone number, diacritic, or `u:`/`ü`) into
 * the canonical form expected by mandarinFrontend.js (`num` + `marked`).
 */
function normalizeSyllable(rawToken, options = {}) {
  const allowInterjectionFallback = Boolean(options.allowInterjectionFallback);
  const rawStr = String(rawToken ?? '').trim();
  if (!rawStr) return null;

  const s = rawStr.normalize('NFC').toLowerCase().replace(/u:/g, 'v');
  let tone = 0;
  let hasExplicitTone = false;
  let ascii = '';
  let seenDigit = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (DIACRITIC_MAP[ch]) {
      if (seenDigit) return null;
      const [baseCh, t] = DIACRITIC_MAP[ch];
      ascii += baseCh;
      if (t > 0) {
        tone = t;
        hasExplicitTone = true;
      }
    } else if (ch >= 'a' && ch <= 'z') {
      if (seenDigit) return null;
      ascii += ch;
    } else if (ch >= '0' && ch <= '5') {
      if (seenDigit || !ascii) return null;
      tone = ch === '0' ? 5 : Number(ch);
      hasExplicitTone = true;
      seenDigit = true;
    } else if (ch === 'ê' && allowInterjectionFallback) {
      if (seenDigit) return null;
      ascii += ch;
    } else {
      return null;
    }
  }

  if (!ascii) return null;
  if (tone === 0) tone = 5;

  // Apply orthographic ü/u normalization: v only for n/l, u after j/q/x/y
  if (/^[jqxy]v/.test(ascii)) {
    ascii = ascii[0] + 'u' + ascii.slice(2);
  } else if (/^[nl]ue$/.test(ascii)) {
    ascii = ascii[0] + 've';
  }

  if (UNSYNTHESIZABLE_BASES.has(ascii)) {
    if (allowInterjectionFallback && INTERJECTION_FALLBACK_MAP[ascii]) {
      ascii = INTERJECTION_FALLBACK_MAP[ascii];
    } else {
      return null;
    }
  }

  if (!decomposeMandarinBase(ascii)) {
    // Handle explicit tone-marked erhua syllable tokens in mixed pinyin (e.g. huar1, huār)
    if (hasExplicitTone && ascii.length > 2 && ascii !== 'er' && ascii.endsWith('r')) {
      const stem = ascii.slice(0, -1);
      if (decomposeMandarinBase(stem)) {
        const stemMarked = formatMarkedSyllable(stem, tone);
        return {
          num: `${stem}${tone} er5`,
          marked: `${stemMarked}r`,
          base: stem,
          tone,
        };
      }
    }
    return null;
  }

  return {
    num: `${ascii}${tone}`,
    marked: formatMarkedSyllable(ascii, tone),
    base: ascii,
    tone,
  };
}

/**
 * Fetch and cache deduplicated valid dictionary readings for a single Hanzi.
 */
function getDictionaryCandidates(ch) {
  const cached = dictCandidateCache.get(ch);
  if (cached) return cached;

  const rawList = pinyin(ch, { multiple: true, type: 'array', toneType: 'num', v: true });
  const list = Array.isArray(rawList) ? rawList : [];

  const deduped = [];
  const seen = new Set();
  for (const item of list) {
    const norm = normalizeSyllable(item);
    if (!norm || seen.has(norm.num)) continue;
    seen.add(norm.num);
    deduped.push({ num: norm.num, marked: norm.marked });
  }

  if (deduped.length === 0) {
    for (const item of list) {
      const norm = normalizeSyllable(item, { allowInterjectionFallback: true });
      if (!norm || seen.has(norm.num)) continue;
      seen.add(norm.num);
      deduped.push({ num: norm.num, marked: norm.marked });
    }
  }

  dictCandidateCache.set(ch, deduped);
  return deduped;
}

/**
 * Resolve default reading + deduplicated candidate list (default always first).
 */
function resolveHanziCandidates(ch, contextRaw) {
  const dictCandidates = getDictionaryCandidates(ch);
  let defaultCand = normalizeSyllable(contextRaw);

  if (!defaultCand) {
    if (dictCandidates.length > 0) {
      // Only apply interjection fallback to contextRaw if dictionary itself fell back
      const fallback = normalizeSyllable(contextRaw, { allowInterjectionFallback: true });
      const matchesDict = fallback && dictCandidates.some((c) => c.num === fallback.num);
      defaultCand = matchesDict ? fallback : dictCandidates[0];
    } else {
      defaultCand = normalizeSyllable(contextRaw, { allowInterjectionFallback: true });
    }
  }

  if (!defaultCand) {
    return { defaultNum: '', defaultMarked: '', candidates: [] };
  }

  const candidates = [{ num: defaultCand.num, marked: defaultCand.marked }];
  const seen = new Set([defaultCand.num]);
  for (const cand of dictCandidates) {
    if (seen.has(cand.num)) continue;
    seen.add(cand.num);
    candidates.push(cand);
  }

  return {
    defaultNum: defaultCand.num,
    defaultMarked: defaultCand.marked,
    candidates,
  };
}

function lookupOverride(polyphoneOverrides, index) {
  if (!polyphoneOverrides) return undefined;
  if (polyphoneOverrides instanceof Map) {
    if (polyphoneOverrides.has(index)) return polyphoneOverrides.get(index);
    return polyphoneOverrides.get(String(index));
  }
  if (typeof polyphoneOverrides === 'object') {
    return polyphoneOverrides[index] ?? polyphoneOverrides[String(index)];
  }
  return undefined;
}

function makePauseItem(ch) {
  return {
    index: -1,
    kind: 'pause',
    char: ch,
    pinyinNum: '/',
    pinyinMarked: '/',
    defaultNum: '/',
    candidates: [],
    isPolyphone: false,
    overridden: false,
  };
}

/**
 * Parse a contiguous non-Hanzi span into pause items and valid Pinyin tokens.
 */
function parseNonHanziSegment(segment, outItems) {
  const normalized = segment.replace(/\r\n?/g, '\n');
  const chars = Array.from(normalized);
  let tokenBuf = '';

  const flushToken = () => {
    if (!tokenBuf) return;
    const rawTok = tokenBuf;
    tokenBuf = '';

    // Split hyphenated pinyin (e.g. ba1-pa1) like parsePinyinSequence
    const subParts = rawTok.split('-').filter(Boolean);
    for (const part of subParts) {
      let cleaned = part.normalize('NFC').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}:]+$/gu, '');
      if (cleaned.endsWith(':') && !/[uU]:$/.test(cleaned)) {
        cleaned = cleaned.replace(/:+$/, '');
      }
      if (!cleaned || /^[A-Z]$/.test(cleaned)) continue;

      const norm = normalizeSyllable(cleaned);
      if (!norm) continue;

      outItems.push({
        index: -1,
        kind: 'pinyin',
        char: cleaned,
        pinyinNum: norm.num,
        pinyinMarked: norm.marked,
        defaultNum: norm.num,
        candidates: [{ num: norm.num, marked: norm.marked }],
        isPolyphone: false,
        overridden: false,
      });
    }
  };

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (PAUSE_CHAR_RE.test(ch)) {
      flushToken();
      outItems.push(makePauseItem(ch));
      continue;
    }
    if (ch === ':') {
      const prev = i > 0 ? chars[i - 1] : '';
      if (prev !== 'u' && prev !== 'U' && prev !== 'ü' && prev !== 'Ü') {
        flushToken();
        outItems.push(makePauseItem(ch));
        continue;
      }
    }
    if (/^\s$/.test(ch)) {
      flushToken();
      continue;
    }
    tokenBuf += ch;
  }
  flushToken();
}

/**
 * Resolve raw Hanzi, Pinyin, or mixed text into normalized tone-number Pinyin,
 * diacritic Pinyin, and per-character polyphone metadata for Phonetics Synth Lab.
 */
export function resolveUtteranceInput(rawInput, polyphoneOverrides = {}) {
  const raw = typeof rawInput === 'string' ? rawInput : String(rawInput ?? '');
  const hasHanzi = containsHanzi(raw);

  if (!hasHanzi) {
    const trimmed = raw.trim();
    let markedPinyin = '';
    if (trimmed) {
      const parsedTokens = parsePinyinSequence(trimmed);
      if (parsedTokens.length > 0) {
        markedPinyin = parsedTokens
          .map((tok) => (tok.kind === 'pause' ? '/' : (tok.marked || tok.pinyin || '')))
          .filter(Boolean)
          .join(' ');
      }
    }
    return {
      raw,
      hasHanzi: false,
      displayText: '',
      pinyin: trimmed,
      markedPinyin,
      hanziCount: 0,
      polyphoneCount: 0,
      items: [],
    };
  }

  const allEntries = pinyin(raw, { type: 'all', toneType: 'num', v: true });
  const rawItems = [];
  let pendingNonZh = '';
  let hanziIndex = 0;

  for (const entry of allEntries) {
    const ch = entry.origin;
    if (!HANZI_RE.test(ch)) {
      pendingNonZh += ch;
      continue;
    }

    if (pendingNonZh) {
      parseNonHanziSegment(pendingNonZh, rawItems);
      pendingNonZh = '';
    }

    const idx = hanziIndex++;
    const { defaultNum, defaultMarked, candidates } = resolveHanziCandidates(
      ch,
      entry.pinyin || entry.result || ''
    );

    const rawOverride = lookupOverride(polyphoneOverrides, idx);
    const overrideNorm = rawOverride !== undefined ? normalizeSyllable(rawOverride) : null;
    const hasActiveOverride = Boolean(overrideNorm && overrideNorm.num !== defaultNum);

    rawItems.push({
      index: idx,
      kind: 'hanzi',
      char: ch,
      pinyinNum: hasActiveOverride ? overrideNorm.num : defaultNum,
      pinyinMarked: hasActiveOverride ? overrideNorm.marked : defaultMarked,
      defaultNum,
      candidates,
      isPolyphone: candidates.length > 1,
      overridden: hasActiveOverride,
    });
  }

  if (pendingNonZh) {
    parseNonHanziSegment(pendingNonZh, rawItems);
  }

  // Collapse consecutive pauses and strip leading/trailing pauses
  const items = [];
  for (const item of rawItems) {
    if (item.kind === 'pause') {
      if (items.length === 0 || items[items.length - 1].kind === 'pause') {
        continue;
      }
    }
    items.push(item);
  }
  while (items.length > 0 && items[items.length - 1].kind === 'pause') {
    items.pop();
  }

  const hanziItems = items.filter((it) => it.kind === 'hanzi');
  const hanziCount = hanziItems.length;
  const polyphoneCount = hanziItems.filter((it) => it.isPolyphone).length;
  const displayText = hanziItems.map((it) => it.char).join('');
  const pinyinStr = items.map((it) => it.pinyinNum).filter(Boolean).join(' ');
  const markedPinyin = items.map((it) => it.pinyinMarked).filter(Boolean).join(' ');

  return {
    raw,
    hasHanzi: true,
    displayText,
    pinyin: pinyinStr,
    markedPinyin,
    hanziCount,
    polyphoneCount,
    items,
  };
}
