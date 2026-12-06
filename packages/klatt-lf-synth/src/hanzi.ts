/**
 * klatt-lf-synth — Mandarin Hanzi-to-Pinyin & Polyphone Disambiguation Bridge
 *
 * Dual-mode synchronous & asynchronous peer-dependency bridge (`pinyin-pro` or
 * user-injected `registerPinyinEngine`) providing phrase-context polyphone
 * disambiguation, per-character candidate options, user polyphone overrides,
 * configurable lexical neutral-tone resolution, and Arabic number verbalization.
 */

type DefaultPinyinFn = typeof import('pinyin-pro').pinyin;
import { getBuiltinHanziMap } from './frontends/mandarin/builtinHanzi.js';
import {
  parsePinyinSequence,
  convertArabicNumberToMandarin,
  MANDARIN_NEUTRAL_TONE_WORDS,
  registerHanziResolver,
} from './frontends/mandarin/parser.js';
import type { MandarinParseOptions } from './frontends/mandarin/types.js';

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

export type PinyinEngineFn = DefaultPinyinFn | CustomPinyinEngineFn;

function frozenNullProto<T>(entries: Record<string, T>): Readonly<Record<string, T>> {
  return Object.freeze(Object.assign(Object.create(null) as Record<string, T>, entries));
}

const HANZI_RE = /\p{Script=Han}/u;
const PAUSE_CHAR_RE = /^[，。、；：！？,.;!?/|\n]$/;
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

// Finals supported by mandarinFrontend decomposeFinal()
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

interface NormalizedSyllable {
  num: string;
  marked: string;
  base: string;
  tone: number;
}

const dictCandidateCache = new Map<string, PolyphoneCandidateOption[]>();
let loadedDefaultPinyin: PinyinEngineFn | null = null;
let pendingPinyinLoad: Promise<PinyinEngineFn> | null = null;
let nodeSyncAttempted = false;

const builtinFallbackPinyinEngine: CustomPinyinEngineFn = (word, options) => {
  const map = getBuiltinHanziMap(true);
  const chars = Array.from(String(word ?? ''));
  if (options?.type === 'all') {
    return chars.map((ch) => {
      const py = Object.hasOwn(map, ch) ? map[ch] : '';
      return {
        origin: ch,
        pinyin: py,
        result: py,
        isZh: Boolean(py),
        polyphonic: py ? [py] : [],
      };
    });
  }
  if (options?.type === 'array') {
    return chars.map((ch) => (Object.hasOwn(map, ch) ? map[ch] : '')).filter(Boolean);
  }
  return chars
    .map((ch) => (Object.hasOwn(map, ch) ? map[ch] : ''))
    .filter(Boolean)
    .join(' ');
};

function tryLoadDefaultPinyinSyncInNode(): PinyinEngineFn | null {
  if (loadedDefaultPinyin) return loadedDefaultPinyin;
  if (nodeSyncAttempted) return null;
  nodeSyncAttempted = true;
  try {
    const proc = (
      globalThis as unknown as {
        process?: {
          versions?: { node?: string };
          getBuiltinModule?: (id: string) => {
            createRequire?: (url: string) => (id: string) => { pinyin?: PinyinEngineFn };
          };
        };
      }
    ).process;
    if (!proc?.versions?.node || typeof proc.getBuiltinModule !== 'function') {
      return null;
    }
    const modBuiltin = proc.getBuiltinModule('node:module');
    if (typeof modBuiltin?.createRequire !== 'function') return null;
    const req = modBuiltin.createRequire(import.meta.url);
    const pkgName = 'pinyin' + '-pro';
    const loaded = req(pkgName);
    if (loaded && typeof loaded.pinyin === 'function') {
      loadedDefaultPinyin = loaded.pinyin;
      return loadedDefaultPinyin;
    }
  } catch {
    // Optional peer dependency not installed or running in non-Node runtime
  }
  return null;
}

let activePinyinEngine: PinyinEngineFn | null = null;

function resolveActivePinyinEngine(): CustomPinyinEngineFn {
  if (activePinyinEngine) return activePinyinEngine as CustomPinyinEngineFn;
  const nodeLoaded = tryLoadDefaultPinyinSyncInNode();
  if (nodeLoaded) {
    activePinyinEngine = nodeLoaded;
    return nodeLoaded as CustomPinyinEngineFn;
  }
  return builtinFallbackPinyinEngine;
}

/**
 * Inject a custom `pinyin-pro` (or compatible) engine function, or pass `null`
 * to restore the default `pinyin-pro` engine. Clears cached dictionary candidates.
 */
export function registerPinyinEngine(pinyinFn: PinyinEngineFn | null): void {
  activePinyinEngine = typeof pinyinFn === 'function' ? pinyinFn : loadedDefaultPinyin;
  dictCandidateCache.clear();
}

/**
 * Return the currently active Pinyin engine function.
 */
export function getPinyinEngine(): PinyinEngineFn {
  return resolveActivePinyinEngine();
}

/**
 * Asynchronously load and register a Pinyin engine (either via custom loader or dynamic `import('pinyin-pro')`)
 * and ensure the Hanzi resolver is installed on the Mandarin frontend.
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
  if (loadedDefaultPinyin) {
    registerPinyinEngine(loadedDefaultPinyin);
    installHanziResolver();
    return loadedDefaultPinyin;
  }
  if (!pendingPinyinLoad) {
    pendingPinyinLoad = import('pinyin-pro')
      .then((mod) => {
        loadedDefaultPinyin = mod.pinyin;
        registerPinyinEngine(mod.pinyin);
        installHanziResolver();
        return mod.pinyin;
      })
      .catch((err) => {
        pendingPinyinLoad = null;
        throw err;
      });
  }
  return pendingPinyinLoad;
}

function invokeEngineArray(ch: string): string[] {
  const fn = resolveActivePinyinEngine();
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
  const fn = resolveActivePinyinEngine();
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
function formatMarkedSyllable(base: string, tone: number): string {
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
  const marks = Object.hasOwn(TONE_MARKS, ch) ? TONE_MARKS[ch] : undefined;
  const marked = marks ? marks[t] ?? ch : ch;
  return (orthoBase.slice(0, idx) + marked + orthoBase.slice(idx + 1)).replace(/v/g, 'ü');
}

/**
 * Mirror Mandarin initial/final decomposition and verify the syllable
 * hits a real formant trajectory in decomposeFinal() rather than falling back.
 */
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

/**
 * Normalize a single Pinyin syllable (tone number, diacritic, or `u:`/`ü`) into
 * the canonical form expected by Mandarin frontend (`num` + `marked`).
 */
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
    const ch = s[i];
    if (Object.hasOwn(DIACRITIC_MAP, ch)) {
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
    if (allowInterjectionFallback && Object.hasOwn(INTERJECTION_FALLBACK_MAP, ascii)) {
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

/**
 * Resolve default reading + deduplicated candidate list (default always first).
 */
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
      defaultCand = matchesDict ? fallback : dictCandidates[0];
    } else {
      defaultCand = normalizeSyllable(contextRaw, { allowInterjectionFallback: true });
    }
  }

  if (!defaultCand) {
    return { defaultNum: '', defaultMarked: '', candidates: [] };
  }

  // When lexicalNeutralTone=false, restore citation tone for content characters whose
  // primary dictionary reading is full-toned (1..4) rather than a grammatical particle (5).
  if (
    !lexicalNeutralTone &&
    defaultCand.num.endsWith('5') &&
    dictCandidates.length > 0 &&
    /^[1-4]$/.test(dictCandidates[0].num.slice(-1))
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

/**
 * Parse a contiguous non-Hanzi span into pause items, Arabic-number Mandarin readings,
 * and valid explicit-tone Pinyin tokens (without swallowing English words like AI/LA/he/go).
 */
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

    // Standalone Arabic number (e.g. 2026年, 3月15日, 100块, 3.5)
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

    // Split hyphenated pinyin (e.g. ba1-pa1) like parsePinyinSequence
    const subParts = rawTok.split('-').filter(Boolean);
    for (let sIdx = 0; sIdx < subParts.length; sIdx++) {
      const part = subParts[sIdx];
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
    const ch = chars[i];
    if (ch === '.' && /^\d+$/.test(tokenBuf) && i + 1 < chars.length && /\d/.test(chars[i + 1])) {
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

/**
 * Apply canonical neutral-tone readings (e.g. 东西, 知道, 看不见) to non-overridden Hanzi items.
 */
const LIANG4_NOUN_FIRST_CHARS = new Set([
  '轻', '重', '容', '能', '音', '流', '质', '数', '力', '产', '销', '热', '电', '雨', '分', '定', '变', '微', '批', '海', '大', '高', '低', '小',
]);

function applyCompoundPolyphoneFixups(items: UtteranceResolvedItem[]): void {
  for (let i = 0; i + 1 < items.length; i++) {
    if (items[i].kind !== 'hanzi' || items[i + 1].kind !== 'hanzi') continue;
    // X + 量 (e.g. 超轻量 / 轻量 / 重量 / 音量 / 流量) -> liang4 (noun: weight/quantity/volume)
    if (
      items[i + 1].char === '量' &&
      !items[i + 1].overridden &&
      LIANG4_NOUN_FIRST_CHARS.has(items[i].char)
    ) {
      items[i + 1].pinyinNum = 'liang4';
      items[i + 1].pinyinMarked = 'liàng';
      items[i + 1].defaultNum = 'liang4';
      if (!items[i + 1].candidates.some((c) => c.num === 'liang4')) {
        items[i + 1].candidates.unshift({ num: 'liang4', marked: 'liàng' });
      }
    }
  }
}

function applyLexicalNeutralTonesToItems(items: UtteranceResolvedItem[]): void {
  for (let i = 0; i < items.length; i++) {
    // 2-character neutral-tone words
    if (
      i + 1 < items.length &&
      items[i].kind === 'hanzi' &&
      items[i + 1].kind === 'hanzi' &&
      !items[i + 1].overridden
    ) {
      const pair = items[i].char + items[i + 1].char;
      if (Object.hasOwn(MANDARIN_NEUTRAL_TONE_WORDS, pair)) {
        if (pair === '一个' && !items[i].overridden) {
          items[i].pinyinNum = 'yi2';
          items[i].pinyinMarked = 'yí';
          items[i].defaultNum = 'yi2';
        }
        const targetPy = MANDARIN_NEUTRAL_TONE_WORDS[pair][1];
        const norm = normalizeSyllable(targetPy);
        if (norm) {
          items[i + 1].pinyinNum = norm.num;
          items[i + 1].pinyinMarked = norm.marked;
          items[i + 1].defaultNum = norm.num;
          if (!items[i + 1].candidates.some((c) => c.num === norm.num)) {
            items[i + 1].candidates.unshift({ num: norm.num, marked: norm.marked });
          }
        }
      }
    }
    // 3-character potential complement neutral "不" (看不见 -> kan4 bu5 jian4)
    if (
      i + 2 < items.length &&
      items[i].kind === 'hanzi' &&
      items[i + 1].kind === 'hanzi' &&
      items[i + 2].kind === 'hanzi' &&
      items[i + 1].char === '不' &&
      !items[i + 1].overridden
    ) {
      const tri = items[i].char + items[i + 1].char + items[i + 2].char;
      if (
        tri === '看不见' ||
        tri === '听不见' ||
        tri === '对不起' ||
        tri === '来不及' ||
        tri === '差不多' ||
        tri === '了不起' ||
        tri === '说不定' ||
        tri === '买不起' ||
        items[i].char === items[i + 2].char
      ) {
        items[i + 1].pinyinNum = 'bu5';
        items[i + 1].pinyinMarked = 'bu';
        items[i + 1].defaultNum = 'bu5';
        if (!items[i + 1].candidates.some((c) => c.num === 'bu5')) {
          items[i + 1].candidates.unshift({ num: 'bu5', marked: 'bu' });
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

  // Collapse consecutive pauses and strip leading/trailing pauses
  const items: UtteranceResolvedItem[] = [];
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
 * Asynchronous counterpart of `resolveUtteranceInput`, supporting lazy engine initialization
 * alongside identical polyphone override and lexical neutral-tone semantics.
 */
export async function resolveUtteranceInputAsync(
  rawInput: string,
  polyphoneOverrides: PolyphoneOverrideInput | null = null,
  options: ResolveUtteranceOptions = {}
): Promise<UtteranceResolution> {
  if (!activePinyinEngine && containsHanzi(rawInput)) {
    try {
      await loadPinyinEngineAsync();
    } catch {
      // Fall back to built-in Hanzi lexicon when pinyin-pro is unavailable
    }
  }
  return resolveUtteranceInput(rawInput, polyphoneOverrides, options);
}

/**
 * Explicitly install or re-install `resolveUtteranceInput` as the active Hanzi resolver
 * for `compileMandarinUtterance` / `compileMultilingualUtterance`.
 */
export function installHanziResolver(): void {
  registerHanziResolver((rawInput: string, resolverOpts?: MandarinParseOptions) =>
    resolveUtteranceInput(rawInput, undefined, resolverOpts)
  );
}

// Register full pinyin-pro resolver with mandarinFrontend on module load
installHanziResolver();
