/**
 * Phonetics Synth Lab — Mandarin Hanzi-to-Pinyin & Polyphone Disambiguation Resolver
 *
 * Self-contained TypeScript module backed directly by `pinyin-pro` (preserving
 * the exact polyphone candidate data shape expected by `labModal.js`, `uiPanel.js`,
 * and `tests/hanziToPinyin.test.mjs`), plus lightweight zero-WASM `parsePinyinSequence`,
 * `formatMarkedPinyin`, and `convertArabicNumberToMandarin` helpers.
 */

import { pinyin as defaultPinyin } from 'pinyin-pro';

export interface PolyphoneCandidateOption {
  num: string;
  marked: string;
}

export type UtteranceItemKind = 'hanzi' | 'pause' | 'pinyin' | 'number';

export interface UtteranceResolvedItem {
  index: number;
  kind: UtteranceItemKind;
  char: string;
  pinyinNum: string;
  pinyinMarked: string;
  defaultNum: string;
  candidates: PolyphoneCandidateOption[];
  isPolyphone: boolean;
  overridden: boolean;
}

export interface UtteranceResolution {
  raw: string;
  hasHanzi: boolean;
  displayText: string;
  pinyin: string;
  markedPinyin: string;
  hanziCount: number;
  polyphoneCount: number;
  items: UtteranceResolvedItem[];
}

export type PolyphoneOverrideInput =
  | Readonly<Record<string | number, string>>
  | ReadonlyMap<number | string, string>;

export interface ResolveUtteranceOptions {
  lexicalNeutralTone?: boolean;
}

export interface MandarinParseOptions {
  lexicalNeutralTone?: boolean;
}

export interface MandarinNumberSyllable {
  char: string;
  pinyinNum: string;
  pinyinMarked: string;
}

export interface ParsedPinyinToken {
  kind: 'syllable' | 'pause';
  raw?: string;
  hanzi?: string;
  pinyin?: string;
  marked?: string;
  initial?: string;
  final?: string;
  tone?: number;
  surfaceTone?: number;
  text?: string;
  durationSec?: number;
}

export type HanziResolverFn = (
  rawInput: string,
  options?: MandarinParseOptions
) => UtteranceResolution | string | null | undefined;

export interface PinyinProAllEntry {
  origin: string;
  pinyin?: string;
  result?: string;
  isZh?: boolean;
  polyphonic?: string[];
  [key: string]: unknown;
}

export interface PinyinEngineOptions {
  multiple?: boolean;
  type?: 'string' | 'array' | 'all';
  toneType?: 'symbol' | 'num' | 'none';
  v?: boolean;
  toneSandhi?: boolean | { yi?: boolean; bu?: boolean; thirdTone?: boolean };
}

export type CustomPinyinEngineFn = (
  word: string,
  options?: PinyinEngineOptions
) => string | string[] | readonly PinyinProAllEntry[];

export type PinyinEngineFn = typeof defaultPinyin | CustomPinyinEngineFn;

export type MandarinInputLike =
  | string
  | UtteranceResolution
  | {
      pinyin?: string;
      text?: string;
      input?: string;
      items?: readonly UtteranceResolvedItem[];
      [key: string]: unknown;
    };

function frozenNullProto<T>(entries: Record<string, T>): Readonly<Record<string, T>> {
  return Object.freeze(Object.assign(Object.create(null) as Record<string, T>, entries));
}

const HANZI_RE = /\p{Script=Han}/u;
const PAUSE_CHAR_RE = /^[，。、；：！？,.;!?/|\n]$/;
const PUNCT_RUN_RE = /[\/,，、;；:：|。\.?!？！\n]+/g;
const PINYIN_DIACRITIC_RE = /[āáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ]/i;

const DIACRITIC_MAP = frozenNullProto<readonly [string, number]>({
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

const TONE_MARKS = frozenNullProto<readonly string[]>({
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

const INTERJECTION_FALLBACK_MAP = frozenNullProto<string>({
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

export const MANDARIN_NEUTRAL_TONE_WORDS: Readonly<
  Record<string, readonly [string, string]>
> = frozenNullProto<readonly [string, string]>({
  东西: ['dong1', 'xi5'],
  知道: ['zhi1', 'dao5'],
  先生: ['xian1', 'sheng5'],
  朋友: ['peng2', 'you5'],
  地方: ['di4', 'fang5'],
  玻璃: ['bo1', 'li5'],
  葡萄: ['pu2', 'tao5'],
  时候: ['shi2', 'hou5'],
  什么: ['shen2', 'me5'],
  怎么: ['zen3', 'me5'],
  喜欢: ['xi3', 'huan5'],
  明白: ['ming2', 'bai5'],
  我们: ['wo3', 'men5'],
  你们: ['ni3', 'men5'],
  他们: ['ta1', 'men5'],
  她们: ['ta1', 'men5'],
  它们: ['ta1', 'men5'],
  咱们: ['zan2', 'men5'],
  这个: ['zhe4', 'ge5'],
  那个: ['na4', 'ge5'],
  这么: ['zhe4', 'me5'],
  那么: ['na4', 'me5'],
  觉得: ['jue2', 'de5'],
  姑娘: ['gu1', 'niang5'],
  裙子: ['qun2', 'zi5'],
  柿子: ['shi4', 'zi5'],
  孩子: ['hai2', 'zi5'],
  桌子: ['zhuo1', 'zi5'],
  椅子: ['yi3', 'zi5'],
  名字: ['ming2', 'zi5'],
  日子: ['ri4', 'zi5'],
});

const NON_ERHUA_DISYLLABLES = new Set([
  '女儿', '婴儿', '幼儿', '孤儿', '胎儿', '少儿', '健儿', '宠儿', '男儿', '产儿', '患儿', '弃儿',
  '生儿', '血儿', '儿女', '儿子', '儿童',
]);

const LIANG4_NOUN_FIRST_CHARS = new Set([
  '轻', '重', '容', '能', '音', '流', '质', '数', '力', '产', '销', '热', '电', '雨', '分', '定',
  '变', '微', '批', '海', '大', '高', '低', '小',
]);

const ZH_DIGIT_TABLE: ReadonlyArray<readonly [string, string]> = Object.freeze([
  ['零', 'ling2'],
  ['一', 'yi1'],
  ['二', 'er4'],
  ['三', 'san1'],
  ['四', 'si4'],
  ['五', 'wu3'],
  ['六', 'liu4'],
  ['七', 'qi1'],
  ['八', 'ba1'],
  ['九', 'jiu3'],
]);

interface NormalizedSyllable {
  num: string;
  marked: string;
  base: string;
  tone: number;
}

const dictCandidateCache = new Map<string, PolyphoneCandidateOption[]>();
let activePinyinEngine: PinyinEngineFn = defaultPinyin;
let externalHanziResolver: HanziResolverFn | null = null;

/**
 * Inject a custom `pinyin-pro` (or compatible) engine function, or pass `null`
 * to restore the default `pinyin-pro` engine. Clears cached dictionary candidates.
 */
export function registerPinyinEngine(pinyinFn: PinyinEngineFn | null): void {
  activePinyinEngine = typeof pinyinFn === 'function' ? pinyinFn : defaultPinyin;
  dictCandidateCache.clear();
}

/**
 * Return the currently active Pinyin engine function.
 */
export function getPinyinEngine(): PinyinEngineFn {
  return activePinyinEngine;
}

/**
 * Asynchronously load and register a Pinyin engine and ensure the Hanzi resolver is installed.
 */
export async function loadPinyinEngineAsync(
  loader?: () => Promise<PinyinEngineFn | { pinyin: PinyinEngineFn }>
): Promise<PinyinEngineFn> {
  if (loader) {
    const modOrFn = await loader();
    const fn = typeof modOrFn === 'function' ? modOrFn : modOrFn.pinyin;
    registerPinyinEngine(fn);
    installHanziResolver();
    return fn;
  }
  registerPinyinEngine(defaultPinyin);
  installHanziResolver();
  return defaultPinyin;
}

/**
 * Register a custom Hanzi resolver hook (or `null` to fall back to klatt-lf-synth WASM built-in Hanzi lexicon).
 */
export function registerHanziResolver(resolverFn: HanziResolverFn | null): void {
  externalHanziResolver = typeof resolverFn === 'function' ? resolverFn : null;
}

/**
 * Clear any registered Hanzi resolver hook.
 */
export function clearHanziResolver(): void {
  externalHanziResolver = null;
}

/**
 * Return the currently registered Hanzi resolver hook (or `null`).
 */
export function getHanziResolver(): HanziResolverFn | null {
  return externalHanziResolver;
}

/**
 * Check whether the given string contains at least one CJK Han ideograph.
 */
export function containsHanzi(input: string): boolean {
  return typeof input === 'string' && HANZI_RE.test(input);
}

/**
 * Format a normalized ASCII base (using `v` for `n/l + ü`, `u` for `j/q/x/y + ü`)
 * and tone (1-5) into standard diacritic-marked Pinyin.
 */
export function formatMarkedPinyin(base: string, tone: number): string {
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
      if (vowels.includes(orthoBase[i]!)) {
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

  const ch = orthoBase[idx]!;
  const marks = Object.hasOwn(TONE_MARKS, ch) ? TONE_MARKS[ch] : undefined;
  const marked = marks ? marks[t] ?? ch : ch;
  return (orthoBase.slice(0, idx) + marked + orthoBase.slice(idx + 1)).replace(/v/g, 'ü');
}

function makeMandarinNumSyllable(char: string, pinyinNum: string): MandarinNumberSyllable {
  const m = pinyinNum.match(/^([a-z]+)([1-5])$/);
  const marked = m ? formatMarkedPinyin(m[1]!, Number(m[2])) : pinyinNum;
  return { char, pinyinNum, pinyinMarked: marked };
}

function intUnder10000ToMandarin(
  n: number,
  forceLeadingOneForTen = false
): MandarinNumberSyllable[] {
  const out: MandarinNumberSyllable[] = [];
  const qian = Math.floor(n / 1000);
  const bai = Math.floor((n % 1000) / 100);
  const shi = Math.floor((n % 100) / 10);
  const ge = n % 10;
  let needZero = false;

  if (qian > 0) {
    const [ch, py] = ZH_DIGIT_TABLE[qian]!;
    out.push(makeMandarinNumSyllable(ch, py));
    out.push(makeMandarinNumSyllable('千', 'qian1'));
  }
  if (bai > 0) {
    const [ch, py] = ZH_DIGIT_TABLE[bai]!;
    out.push(makeMandarinNumSyllable(ch, py));
    out.push(makeMandarinNumSyllable('百', 'bai3'));
  } else if (qian > 0 && (shi > 0 || ge > 0)) {
    needZero = true;
  }
  if (shi > 0) {
    if (needZero) {
      out.push(makeMandarinNumSyllable('零', 'ling2'));
      needZero = false;
    }
    if (shi > 1 || qian > 0 || bai > 0 || forceLeadingOneForTen) {
      const [ch, py] = ZH_DIGIT_TABLE[shi]!;
      out.push(makeMandarinNumSyllable(ch, py));
    }
    out.push(makeMandarinNumSyllable('十', 'shi2'));
  } else if ((qian > 0 || bai > 0) && ge > 0) {
    needZero = true;
  }
  if (ge > 0) {
    if (needZero) {
      out.push(makeMandarinNumSyllable('零', 'ling2'));
    }
    const [ch, py] = ZH_DIGIT_TABLE[ge]!;
    out.push(makeMandarinNumSyllable(ch, py));
  }
  return out;
}

/**
 * Convert an Arabic numeral string (year or cardinal/decimal) into Mandarin syllable readings.
 */
export function convertArabicNumberToMandarin(
  numStr: string,
  options: { isYear?: boolean } = {}
): MandarinNumberSyllable[] {
  const raw = String(numStr ?? '').trim();
  if (!raw) return [];
  const isYear = Boolean(options.isYear);

  if (isYear && /^\d{4}$/.test(raw)) {
    return Array.from(raw).map((d) => {
      const [ch, py] = ZH_DIGIT_TABLE[Number(d)]!;
      return makeMandarinNumSyllable(ch, py);
    });
  }

  const out: MandarinNumberSyllable[] = [];
  let body = raw;
  if (body.startsWith('-')) {
    out.push(makeMandarinNumSyllable('负', 'fu4'));
    body = body.slice(1);
  }
  const dotIdx = body.indexOf('.');
  const intPart = dotIdx >= 0 ? body.slice(0, dotIdx) : body;
  const fracPart = dotIdx >= 0 ? body.slice(dotIdx + 1) : '';

  if (/^\d+$/.test(intPart)) {
    if (intPart.length > 8 || (intPart.length > 1 && intPart.startsWith('0'))) {
      for (const d of intPart) {
        const [ch, py] = ZH_DIGIT_TABLE[Number(d)]!;
        out.push(makeMandarinNumSyllable(ch, py));
      }
    } else {
      const val = Number(intPart);
      if (val === 0) {
        out.push(makeMandarinNumSyllable('零', 'ling2'));
      } else if (val < 10000) {
        out.push(...intUnder10000ToMandarin(val, false));
      } else {
        const wan = Math.floor(val / 10000);
        const rem = val % 10000;
        out.push(...intUnder10000ToMandarin(wan, false));
        out.push(makeMandarinNumSyllable('万', 'wan4'));
        if (rem > 0) {
          if (rem < 1000) out.push(makeMandarinNumSyllable('零', 'ling2'));
          out.push(...intUnder10000ToMandarin(rem, true));
        }
      }
    }
  }

  if (fracPart && /^\d+$/.test(fracPart)) {
    out.push(makeMandarinNumSyllable('点', 'dian3'));
    for (const d of fracPart) {
      const [ch, py] = ZH_DIGIT_TABLE[Number(d)]!;
      out.push(makeMandarinNumSyllable(ch, py));
    }
  }
  return out;
}

function resolvePunctPauseSec(punct: string): number {
  if (/[。\.?!？！\n]/.test(punct)) return 0.34;
  if (/[;；]/.test(punct)) return 0.28;
  if (/[,，\/:：]/.test(punct)) return 0.24;
  if (/[、]/.test(punct)) return 0.16;
  return 0.14;
}

function decomposeMandarinBase(ascii: string): { initial: string; final: string } | null {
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
  if (initial && final.startsWith('v') && !PALATAL_OR_ALVEOLAR_V_INITIALS.has(initial)) {
    return null;
  }
  if (final === 'o' && !NON_LABIAL_O_INITIALS.has(initial)) return null;
  if (final === 'e' && initial === 'w') return null;
  if (final === 'i' && INVALID_I_INITIALS.has(initial)) return null;

  return { initial, final };
}

function normalizeSyllableToken(rawToken: string): ParsedPinyinToken | null {
  let hanzi = '';
  let body = rawToken.trim();

  const annotMatch = body.match(
    /^([^\x00-\x7F]+)[\(\[]([a-zA-Z:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ0-5]+)[\)\]]$/
  );
  if (annotMatch) {
    hanzi = annotMatch[1]!;
    body = annotMatch[2]!;
  }

  let tone = 0;
  let ascii = '';
  const normalizedBody = body.normalize('NFC').toLowerCase().replace(/u:/g, 'v');
  for (const ch of normalizedBody) {
    if (Object.hasOwn(DIACRITIC_MAP, ch)) {
      const [baseCh, t] = DIACRITIC_MAP[ch]!;
      ascii += baseCh;
      if (t > 0) tone = t;
    } else if (ch >= 'a' && ch <= 'z') {
      ascii += ch;
    } else if (ch >= '1' && ch <= '5') {
      tone = Number(ch);
    } else if (ch === '0') {
      tone = 5;
    }
  }

  if (!ascii) return null;
  if (tone === 0) tone = 5;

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
    } else if (final === 'i' || final === 'in' || final === 'ing') {
      // yi -> i, yin -> in, ying -> ing
    } else if (!final.startsWith('i')) {
      final = 'i' + final;
    }
  } else if (initial === 'w') {
    if (final === 'u') {
      // wu -> u
    } else if (!final.startsWith('u')) {
      final = 'u' + final;
    }
  } else if (initial === 'j' || initial === 'q' || initial === 'x') {
    if (final.startsWith('u')) {
      final = 'v' + final.slice(1);
    }
  }

  const marked = formatMarkedPinyin(ascii, tone);
  return {
    kind: 'syllable',
    raw: rawToken,
    hanzi,
    pinyin: ascii + tone,
    marked,
    initial,
    final,
    tone,
    surfaceTone: tone,
  };
}

function coalesceErhuaTokens(tokens: ParsedPinyinToken[]): ParsedPinyinToken[] {
  const out: ParsedPinyinToken[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i]!;
    const nxt = i + 1 < tokens.length ? tokens[i + 1] : null;
    if (
      cur.kind === 'syllable' &&
      nxt &&
      nxt.kind === 'syllable' &&
      cur.final !== 'er' &&
      !(cur.final && cur.final.endsWith('r')) &&
      nxt.final === 'er' &&
      !nxt.initial &&
      (nxt.hanzi === '儿' || nxt.tone === 5 || nxt.raw === 'er5')
    ) {
      const pairHz = (cur.hanzi || '') + (nxt.hanzi || '');
      if (!(pairHz.length === 2 && NON_ERHUA_DISYLLABLES.has(pairHz))) {
        const stemTone = cur.tone ?? 1;
        const baseNoTone = (cur.pinyin ?? '').replace(/[0-5]$/, '');
        out.push({
          ...cur,
          hanzi: cur.hanzi && nxt.hanzi ? cur.hanzi + nxt.hanzi : cur.hanzi,
          final: `${cur.final ?? 'a'}r`,
          pinyin: `${baseNoTone}r${stemTone}`,
          marked: `${cur.marked ?? baseNoTone}r`,
          text: nxt.text || cur.text,
        });
        i += 1;
        continue;
      }
    }
    out.push(cur);
  }
  return out;
}

/**
 * Lightweight pure-TS Mandarin Pinyin sequence tokenizer (zero WASM dependency).
 * Supports tone numbers (`ba1`), diacritics (`bā`), `u:`/`ü`, annotated `汉(pinyin)` tokens,
 * Hanzi strings (via `resolveUtteranceInput`), and pause punctuation.
 */
export function parsePinyinSequence(
  input: MandarinInputLike,
  options: MandarinParseOptions = {}
): ParsedPinyinToken[] {
  const lexicalNeutralTone = options.lexicalNeutralTone !== false;
  if (!input) return [];

  if (typeof input === 'object' && Array.isArray(input.items) && input.items.length > 0) {
    const tokens: ParsedPinyinToken[] = [];
    for (const it of input.items) {
      if (!it) continue;
      if (it.kind === 'pause') {
        if (tokens.length > 0 && tokens[tokens.length - 1]!.kind !== 'pause') {
          const ch = String(it.char || '/');
          tokens.push({ kind: 'pause', text: ch, durationSec: resolvePunctPauseSec(ch) });
        }
        continue;
      }
      const pyParts = String(it.pinyinNum || '').trim().split(/\s+/).filter(Boolean);
      for (let k = 0; k < pyParts.length; k++) {
        const parsed = normalizeSyllableToken(pyParts[k]!);
        if (parsed) {
          if ((it.kind === 'hanzi' || it.kind === 'number') && k === 0 && it.char) {
            parsed.hanzi = it.char;
          }
          tokens.push(parsed);
        }
      }
    }
    while (tokens.length > 0 && tokens[tokens.length - 1]!.kind === 'pause') {
      tokens.pop();
    }
    return coalesceErhuaTokens(tokens);
  }

  let rawStr = '';
  let hanziChars: string[] = [];
  if (typeof input === 'string') {
    rawStr = input;
  } else if (typeof input === 'object') {
    const obj = input as { pinyin?: string; input?: string; text?: string };
    rawStr = String(obj.pinyin || obj.input || obj.text || '');
    if (typeof obj.text === 'string' && obj.text.trim()) {
      hanziChars = Array.from(obj.text).filter((ch) => HANZI_RE.test(ch));
    }
  }

  const trimmed = rawStr.trim();
  if (!trimmed) return [];

  // Check for Hanzi without explicit inline annotations `汉(py)`
  const hasAnnotated = trimmed.split(/\s+/).some((tok) =>
    /^([^\x00-\x7F]+)[\(\[]([a-zA-Z:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ0-5]+)[\)\]]$/.test(tok)
  );
  if (containsHanzi(trimmed) && !hasAnnotated) {
    const resolved = resolveUtteranceInput(trimmed, null, { lexicalNeutralTone });
    return parsePinyinSequence(resolved, { lexicalNeutralTone });
  }

  const parts = trimmed
    .replace(/\r\n?/g, '\n')
    .replace(/[uUüÜ]:/g, 'v')
    .replace(PUNCT_RUN_RE, (m) => ` ${m} `)
    .split(/\s+/)
    .filter(Boolean);

  const tokens: ParsedPinyinToken[] = [];
  let hzIdx = 0;
  for (const part of parts) {
    if (/^[\/,，、;；:：|。\.?!？！\n]+$/.test(part)) {
      if (tokens.length > 0 && tokens[tokens.length - 1]!.kind !== 'pause') {
        tokens.push({ kind: 'pause', text: part, durationSec: resolvePunctPauseSec(part) });
      }
      continue;
    }
    const subParts = part.split('-').filter(Boolean);
    for (const sp of subParts) {
      const parsed = normalizeSyllableToken(sp);
      if (parsed) {
        if (!parsed.hanzi && hzIdx < hanziChars.length) {
          parsed.hanzi = hanziChars[hzIdx++]!;
        }
        tokens.push(parsed);
      }
    }
  }
  while (tokens.length > 0 && tokens[tokens.length - 1]!.kind === 'pause') {
    tokens.pop();
  }
  return coalesceErhuaTokens(tokens);
}

function invokeEngineArray(ch: string): string[] {
  const fn = activePinyinEngine as CustomPinyinEngineFn;
  const raw = fn(ch, { multiple: true, type: 'array', toneType: 'num', v: true });
  if (Array.isArray(raw)) {
    return raw.map((item) =>
      typeof item === 'string'
        ? item
        : String((item as PinyinProAllEntry).pinyin ?? (item as PinyinProAllEntry).result ?? '')
    );
  }
  if (typeof raw === 'string') {
    return raw.trim().split(/\s+/).filter(Boolean);
  }
  return [];
}

function isAllEntryArray(arr: readonly unknown[]): arr is readonly PinyinProAllEntry[] {
  return arr.length > 0 && typeof arr[0] === 'object' && arr[0] !== null && 'origin' in arr[0];
}

function invokeEngineAll(rawText: string): PinyinProAllEntry[] {
  const fn = activePinyinEngine as CustomPinyinEngineFn;
  const raw = fn(rawText, { type: 'all', toneType: 'num', v: true });
  if (Array.isArray(raw)) {
    if (raw.length === 0) return [];
    if (isAllEntryArray(raw)) {
      return Array.from(raw);
    }
    const chars = Array.from(rawText);
    const strArr = raw.map((item) => String(item ?? ''));
    return chars.map((ch, idx) => ({
      origin: ch,
      pinyin: strArr[idx] ?? '',
    }));
  }
  if (typeof raw === 'string') {
    const tokens = raw.trim().split(/\s+/).filter(Boolean);
    const chars = Array.from(rawText);
    let tIdx = 0;
    return chars.map((ch) => ({
      origin: ch,
      pinyin: HANZI_RE.test(ch) ? (tokens[tIdx++] ?? '') : '',
    }));
  }
  return [];
}

function normalizeSyllable(
  rawToken: string,
  options: { allowInterjectionFallback?: boolean } = {}
): NormalizedSyllable | null {
  const allowInterjectionFallback = Boolean(options.allowInterjectionFallback);
  const rawStr = String(rawToken ?? '').trim();
  if (!rawStr) return null;

  const s = rawStr.normalize('NFC').toLowerCase().replace(/u:/g, 'v');
  let tone = 0;
  let hasExplicitTone = false;
  let ascii = '';
  let seenDigit = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (Object.hasOwn(DIACRITIC_MAP, ch)) {
      if (seenDigit) return null;
      const [baseCh, t] = DIACRITIC_MAP[ch]!;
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

  // Orthographic ü/u normalization: v only for n/l, u after j/q/x/y
  if (/^[jqxy]v/.test(ascii)) {
    ascii = ascii[0] + 'u' + ascii.slice(2);
  } else if (/^[nl]ue$/.test(ascii)) {
    ascii = ascii[0] + 've';
  }

  if (UNSYNTHESIZABLE_BASES.has(ascii)) {
    if (allowInterjectionFallback && Object.hasOwn(INTERJECTION_FALLBACK_MAP, ascii)) {
      ascii = INTERJECTION_FALLBACK_MAP[ascii]!;
    } else {
      return null;
    }
  }

  if (!decomposeMandarinBase(ascii)) {
    // Handle explicit tone-marked erhua syllable tokens in mixed pinyin (e.g. huar1, huār)
    if (hasExplicitTone && ascii.length > 2 && ascii !== 'er' && ascii.endsWith('r')) {
      const stem = ascii.slice(0, -1);
      if (decomposeMandarinBase(stem)) {
        const stemMarked = formatMarkedPinyin(stem, tone);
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
    marked: formatMarkedPinyin(ascii, tone),
    base: ascii,
    tone,
  };
}

function getDictionaryCandidates(ch: string): PolyphoneCandidateOption[] {
  const cached = dictCandidateCache.get(ch);
  if (cached) return cached;

  const list = invokeEngineArray(ch);
  const deduped: PolyphoneCandidateOption[] = [];
  const seen = new Set<string>();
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

function resolveHanziCandidates(
  ch: string,
  contextRaw: string,
  lexicalNeutralTone = true
): {
  defaultNum: string;
  defaultMarked: string;
  candidates: PolyphoneCandidateOption[];
} {
  const dictCandidates = getDictionaryCandidates(ch);
  let defaultCand: { num: string; marked: string } | null = normalizeSyllable(contextRaw);

  if (!defaultCand) {
    if (dictCandidates.length > 0) {
      const fallback = normalizeSyllable(contextRaw, { allowInterjectionFallback: true });
      const matchesDict = fallback && dictCandidates.some((c) => c.num === fallback.num);
      defaultCand = matchesDict ? fallback : dictCandidates[0]!;
    } else {
      defaultCand = normalizeSyllable(contextRaw, { allowInterjectionFallback: true });
    }
  }

  if (!defaultCand) {
    return { defaultNum: '', defaultMarked: '', candidates: [] };
  }

  if (
    !lexicalNeutralTone &&
    defaultCand.num.endsWith('5') &&
    dictCandidates.length > 0 &&
    /^[1-4]$/.test(dictCandidates[0]!.num.slice(-1))
  ) {
    const stem = defaultCand.num.slice(0, -1);
    const sameStemCitation = dictCandidates.find(
      (c) => c.num.slice(0, -1) === stem && /^[1-4]$/.test(c.num.slice(-1))
    );
    if (sameStemCitation) {
      defaultCand = sameStemCitation;
    }
  }

  const candidates: PolyphoneCandidateOption[] = [
    { num: defaultCand.num, marked: defaultCand.marked },
  ];
  const seen = new Set<string>([defaultCand.num]);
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

function lookupOverride(
  polyphoneOverrides: PolyphoneOverrideInput | undefined,
  index: number
): string | undefined {
  if (!polyphoneOverrides) return undefined;
  if (polyphoneOverrides instanceof Map) {
    const mapView = polyphoneOverrides as ReadonlyMap<number | string, string>;
    if (mapView.has(index)) return mapView.get(index);
    return mapView.get(String(index));
  }
  if (typeof polyphoneOverrides === 'object') {
    const rec = polyphoneOverrides as Readonly<Record<string | number, string>>;
    if (Object.hasOwn(rec, index)) return rec[index];
    if (Object.hasOwn(rec, String(index))) return rec[String(index)];
  }
  return undefined;
}

function makePauseItem(ch: string): UtteranceResolvedItem {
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

function parseNonHanziSegment(
  segment: string,
  outItems: UtteranceResolvedItem[],
  nextHanzi = ''
): void {
  const normalized = segment.replace(/\r\n?/g, '\n');
  const chars = Array.from(normalized);
  let tokenBuf = '';

  const flushToken = (isAtSegmentEnd = false): void => {
    if (!tokenBuf) return;
    const rawTok = tokenBuf;
    tokenBuf = '';

    if (/^\d+(?:\.\d+)?$/.test(rawTok)) {
      const isYear = isAtSegmentEnd && nextHanzi === '年' && /^\d{4}$/.test(rawTok);
      const numSyls = convertArabicNumberToMandarin(rawTok, { isYear });
      for (const ns of numSyls) {
        outItems.push({
          index: -1,
          kind: 'number',
          char: ns.char,
          pinyinNum: ns.pinyinNum,
          pinyinMarked: ns.pinyinMarked,
          defaultNum: ns.pinyinNum,
          candidates: [{ num: ns.pinyinNum, marked: ns.pinyinMarked }],
          isPolyphone: false,
          overridden: false,
        });
      }
      return;
    }

    const subParts = rawTok.split('-').filter(Boolean);
    for (let sIdx = 0; sIdx < subParts.length; sIdx++) {
      const part = subParts[sIdx]!;
      let cleaned = part.normalize('NFC').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}:]+$/gu, '');
      if (cleaned.endsWith(':') && !/[uU]:$/.test(cleaned)) {
        cleaned = cleaned.replace(/:+$/, '');
      }
      if (!cleaned) continue;

      if (/^\d+$/.test(cleaned)) {
        const isYear =
          isAtSegmentEnd &&
          sIdx === subParts.length - 1 &&
          nextHanzi === '年' &&
          /^\d{4}$/.test(cleaned);
        const numSyls = convertArabicNumberToMandarin(cleaned, { isYear });
        for (const ns of numSyls) {
          outItems.push({
            index: -1,
            kind: 'number',
            char: ns.char,
            pinyinNum: ns.pinyinNum,
            pinyinMarked: ns.pinyinMarked,
            defaultNum: ns.pinyinNum,
            candidates: [{ num: ns.pinyinNum, marked: ns.pinyinMarked }],
            isPolyphone: false,
            overridden: false,
          });
        }
        continue;
      }

      // Never swallow uppercase English acronyms (AI, LA, OK) or unmarked English words (he, go)
      if (/^[A-Z]+$/.test(cleaned)) continue;
      const hasExplicitTone = /[0-5]$/.test(cleaned) || PINYIN_DIACRITIC_RE.test(cleaned);
      if (!hasExplicitTone) continue;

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
    const ch = chars[i]!;
    if (ch === '.' && /^\d+$/.test(tokenBuf) && i + 1 < chars.length && /\d/.test(chars[i + 1]!)) {
      tokenBuf += ch;
      continue;
    }
    if (PAUSE_CHAR_RE.test(ch)) {
      flushToken(false);
      outItems.push(makePauseItem(ch));
      continue;
    }
    if (ch === ':') {
      const prev = i > 0 ? chars[i - 1] : '';
      if (prev !== 'u' && prev !== 'U' && prev !== 'ü' && prev !== 'Ü') {
        flushToken(false);
        outItems.push(makePauseItem(ch));
        continue;
      }
    }
    if (/^\s$/.test(ch)) {
      const restIsSpace = chars.slice(i + 1).every((c) => /^\s$/.test(c));
      flushToken(restIsSpace);
      continue;
    }
    tokenBuf += ch;
  }
  flushToken(true);
}

function applyCompoundPolyphoneFixups(items: UtteranceResolvedItem[]): void {
  for (let i = 0; i + 1 < items.length; i++) {
    const cur = items[i]!;
    const nxt = items[i + 1]!;
    if (cur.kind !== 'hanzi' || nxt.kind !== 'hanzi') continue;
    if (nxt.char === '量' && !nxt.overridden && LIANG4_NOUN_FIRST_CHARS.has(cur.char)) {
      nxt.pinyinNum = 'liang4';
      nxt.pinyinMarked = 'liàng';
      nxt.defaultNum = 'liang4';
      if (!nxt.candidates.some((c) => c.num === 'liang4')) {
        nxt.candidates.unshift({ num: 'liang4', marked: 'liàng' });
      }
    }
  }
}

function applyLexicalNeutralTonesToItems(items: UtteranceResolvedItem[]): void {
  for (let i = 0; i < items.length; i++) {
    const cur = items[i]!;
    if (i + 1 < items.length && cur.kind === 'hanzi' && items[i + 1]!.kind === 'hanzi') {
      const nxt = items[i + 1]!;
      if (!nxt.overridden) {
        const pair = cur.char + nxt.char;
        if (Object.hasOwn(MANDARIN_NEUTRAL_TONE_WORDS, pair)) {
          if (pair === '一个' && !cur.overridden) {
            cur.pinyinNum = 'yi2';
            cur.pinyinMarked = 'yí';
            cur.defaultNum = 'yi2';
          }
          const targetPy = MANDARIN_NEUTRAL_TONE_WORDS[pair]![1];
          const norm = normalizeSyllable(targetPy);
          if (norm) {
            nxt.pinyinNum = norm.num;
            nxt.pinyinMarked = norm.marked;
            nxt.defaultNum = norm.num;
            if (!nxt.candidates.some((c) => c.num === norm.num)) {
              nxt.candidates.unshift({ num: norm.num, marked: norm.marked });
            }
          }
        }
      }
    }
    if (
      i + 2 < items.length &&
      cur.kind === 'hanzi' &&
      items[i + 1]!.kind === 'hanzi' &&
      items[i + 2]!.kind === 'hanzi' &&
      items[i + 1]!.char === '不' &&
      !items[i + 1]!.overridden
    ) {
      const mid = items[i + 1]!;
      const third = items[i + 2]!;
      const tri = cur.char + mid.char + third.char;
      if (
        tri === '看不见' ||
        tri === '听不见' ||
        tri === '对不起' ||
        tri === '来不及' ||
        tri === '差不多' ||
        tri === '了不起' ||
        tri === '说不定' ||
        tri === '买不起' ||
        cur.char === third.char
      ) {
        mid.pinyinNum = 'bu5';
        mid.pinyinMarked = 'bu';
        mid.defaultNum = 'bu5';
        if (!mid.candidates.some((c) => c.num === 'bu5')) {
          mid.candidates.unshift({ num: 'bu5', marked: 'bu' });
        }
      }
    }
  }
}

/**
 * Resolve raw Hanzi, Pinyin, or mixed text into normalized tone-number Pinyin,
 * diacritic Pinyin, and per-character polyphone metadata for Mandarin synthesis.
 */
export function resolveUtteranceInput(
  rawInput: string,
  polyphoneOverrides: PolyphoneOverrideInput | null = null,
  options: ResolveUtteranceOptions = {}
): UtteranceResolution {
  const lexicalNeutralTone = options.lexicalNeutralTone !== false;
  const raw = typeof rawInput === 'string' ? rawInput : String(rawInput ?? '');
  const hasHanzi = containsHanzi(raw);

  if (!hasHanzi) {
    const trimmed = raw.trim();
    let markedPinyin = '';
    if (trimmed) {
      const parsedTokens = parsePinyinSequence(trimmed, { lexicalNeutralTone });
      if (parsedTokens.length > 0) {
        markedPinyin = parsedTokens
          .map((tok) => (tok.kind === 'pause' ? '/' : tok.marked || tok.pinyin || ''))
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

  const allEntries = invokeEngineAll(raw);
  const rawItems: UtteranceResolvedItem[] = [];
  let pendingNonZh = '';
  let hanziIndex = 0;

  for (const entry of allEntries) {
    const ch = entry.origin;
    if (!HANZI_RE.test(ch)) {
      pendingNonZh += ch;
      continue;
    }

    if (pendingNonZh) {
      parseNonHanziSegment(pendingNonZh, rawItems, ch);
      pendingNonZh = '';
    }

    const idx = hanziIndex++;
    const { defaultNum, defaultMarked, candidates } = resolveHanziCandidates(
      ch,
      entry.pinyin || entry.result || '',
      lexicalNeutralTone
    );

    const rawOverride = lookupOverride(polyphoneOverrides ?? undefined, idx);
    const overrideNorm = rawOverride !== undefined ? normalizeSyllable(rawOverride) : null;
    const hasActiveOverride = Boolean(overrideNorm && overrideNorm.num !== defaultNum);

    rawItems.push({
      index: idx,
      kind: 'hanzi',
      char: ch,
      pinyinNum: hasActiveOverride && overrideNorm ? overrideNorm.num : defaultNum,
      pinyinMarked: hasActiveOverride && overrideNorm ? overrideNorm.marked : defaultMarked,
      defaultNum,
      candidates,
      isPolyphone: candidates.length > 1,
      overridden: hasActiveOverride,
    });
  }

  if (pendingNonZh) {
    parseNonHanziSegment(pendingNonZh, rawItems, '');
  }

  const items: UtteranceResolvedItem[] = [];
  for (const item of rawItems) {
    if (item.kind === 'pause') {
      if (items.length === 0 || items[items.length - 1]!.kind === 'pause') {
        continue;
      }
    }
    items.push(item);
  }
  while (items.length > 0 && items[items.length - 1]!.kind === 'pause') {
    items.pop();
  }

  applyCompoundPolyphoneFixups(items);
  if (lexicalNeutralTone) {
    applyLexicalNeutralTonesToItems(items);
  }

  const hanziItems = items.filter((it) => it.kind === 'hanzi');
  const hanziCount = hanziItems.length;
  const polyphoneCount = hanziItems.filter((it) => it.isPolyphone).length;
  const displayText = items
    .filter((it) => it.kind === 'hanzi' || it.kind === 'number')
    .map((it) => it.char)
    .join('');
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

/**
 * Asynchronous counterpart of `resolveUtteranceInput`.
 */
export async function resolveUtteranceInputAsync(
  rawInput: string,
  polyphoneOverrides: PolyphoneOverrideInput | null = null,
  options: ResolveUtteranceOptions = {}
): Promise<UtteranceResolution> {
  return resolveUtteranceInput(rawInput, polyphoneOverrides, options);
}

/**
 * Serialize a resolved `UtteranceResolution` into klatt-mandarin annotated tokens (`重(chong2) 庆(qing4)`),
 * preserving exact Hanzi-to-syllable alignment, polyphone overrides, and punctuation pauses.
 */
export function formatResolutionForMandarinCompiler(res: UtteranceResolution): string {
  if (!res || !Array.isArray(res.items) || res.items.length === 0) {
    return String(res?.pinyin ?? '').trim();
  }
  const parts: string[] = [];
  for (const it of res.items) {
    if (!it) continue;
    if (it.kind === 'pause') {
      const sym = String(it.char || '/').trim() || '/';
      parts.push(sym);
      continue;
    }
    const pyStr = String(it.pinyinNum || '').trim();
    if (!pyStr) continue;
    if ((it.kind === 'hanzi' || it.kind === 'number') && it.char) {
      const subPys = pyStr.split(/\s+/).filter(Boolean);
      if (subPys.length === 1) {
        parts.push(`${it.char}(${subPys[0]})`);
      } else if (subPys.length > 1) {
        parts.push(`${it.char}(${subPys[0]})`, ...subPys.slice(1));
      }
    } else {
      parts.push(pyStr);
    }
  }
  return parts.join(' ');
}

/**
 * Explicitly install or re-install `resolveUtteranceInput` as the active Hanzi resolver
 * for `compileMandarinUtterance` / `compileMultilingualUtterance` in `klattAdapter`.
 */
export function installHanziResolver(): void {
  registerHanziResolver((rawInput: string, resolverOpts?: MandarinParseOptions) =>
    resolveUtteranceInput(rawInput, undefined, resolverOpts)
  );
}

// Register full pinyin-pro resolver on module load
installHanziResolver();
