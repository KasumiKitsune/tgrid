import {
  buildIpaOptionsFromConfig,
  formatPinyinSyllable,
  parsePinyinSyllable,
  pinyinSyllableToIpa
} from './ipaRules.js';
import {
  applyPunctuationModeToUnits,
  isWholeSilenceTag,
  parseExplicitChaoTone,
  type ExplicitToneParse
} from './pinyin.js';
import { applyMandarinSandhi, type SandhiSyllableInput } from './sandhi.js';
import {
  createDefaultMandarinConfig,
  type ConvertedSyllableUnit,
  type ConvertTextOptions,
  type ConvertTextResult,
  type MandarinConvertOptions,
  type MandarinIpaConfig,
  type MandarinTone,
  type ParsedPinyinSyllable,
  type PolyphoneCandidate,
  type PolyphoneOverrideMap
} from './types.js';

export { isWholeSilenceTag };

// ---------------------------------------------------------------------------
// Lazy-loaded pinyin-pro Bridge (0 KB initial bundle cost)
// ---------------------------------------------------------------------------

type InternalPinyinProModule = typeof import('pinyin-pro');

export interface PinyinProAllItem {
  origin: string;
  pinyin: string;
  polyphonic: string[];
  result: string;
}

export interface PinyinProModule {
  pinyin(
    text: string,
    options: { type: 'all'; toneType?: 'symbol' | 'num' | 'none'; toneSandhi?: boolean }
  ): PinyinProAllItem[];
  segment(
    text: string,
    options: { format?: number; toneType?: 'symbol' | 'num' | 'none'; toneSandhi?: boolean }
  ): Array<Array<{ origin: string; result: string }>>;
  OutputFormat: {
    readonly AllArray: number;
  };
}

let cachedPinyinPro: InternalPinyinProModule | null = null;
let loadingPromise: Promise<InternalPinyinProModule> | null = null;

async function loadInternalPinyinPro(): Promise<InternalPinyinProModule> {
  if (cachedPinyinPro) return cachedPinyinPro;
  if (!loadingPromise) {
    loadingPromise = import('pinyin-pro')
      .then((mod) => {
        cachedPinyinPro = mod;
        return mod;
      })
      .catch((err: unknown) => {
        loadingPromise = null;
        throw new Error(
          'mandarin-ipa: Optional peer dependency "pinyin-pro" is not installed. ' +
            'Install it via `npm install pinyin-pro` to convert Hanzi text, or import ' +
            '`mandarin-ipa/pinyin` for zero-dependency Pinyin-to-IPA conversion.',
          { cause: err }
        );
      });
  }
  return loadingPromise;
}

export async function loadPinyinPro(): Promise<PinyinProModule> {
  return (await loadInternalPinyinPro()) as unknown as PinyinProModule;
}

// ---------------------------------------------------------------------------
// Character / Pattern Constants
// ---------------------------------------------------------------------------

const HANZI_RE = /\p{Script=Han}/u;
const PUNCT_RE = /^\p{P}$/u;
const CHAO_TONE_RE = /[˥˦˧˨˩]/;

const INLINE_SILENCE_TAG_RE =
  /^(?:<(?:sil|sp|pau|unk|nsn)>|\[(?:sil|sp|pau|sigh|breath|noise|cough|laugh|pause)\])/i;

// Words starting with 儿 where 儿 is a full syllable (never erhua suffix)
const NON_ERHUA_PREFIX_WORDS = new Set([
  '儿童', '儿子', '儿女', '儿歌', '儿科', '儿媳', '儿戏', '儿孙',
  '儿时', '儿化', '儿郎', '儿茶', '儿马', '儿辈', '儿皇帝'
]);

// Compounds ending in 儿 where 儿 is literary/full syllable ér (never erhua suffix)
const NON_ERHUA_SUFFIX_WORDS = new Set([
  '女儿', '婴儿', '幼儿', '少儿', '孤儿', '健儿', '宠儿', '胎儿',
  '男儿', '小儿', '育儿', '患儿', '产儿', '乳儿', '弃儿', '娇儿',
  '骄儿', '爱儿', '痴儿', '呆儿', '傻儿', '孩儿', '徒儿', '侄儿',
  '孙儿', '吾儿', '我儿', '托儿', '早产儿', '新生儿', '混血儿',
  '幸运儿', '弄潮儿', '宁馨儿'
]);

const DIGIT_CHARS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;

// ---------------------------------------------------------------------------
// Digit -> Mandarin Verbalization Helpers
// ---------------------------------------------------------------------------

function integerToChinese(numStr: string): string {
  const cleaned = numStr.replace(/^0+/, '');
  if (!cleaned) return '零';
  const n = Number(cleaned);
  if (!Number.isSafeInteger(n) || n > 99999999) {
    return Array.from(numStr)
      .map((d) => DIGIT_CHARS[Number(d)] ?? d)
      .join('');
  }
  if (n < 10) return DIGIT_CHARS[n];
  if (n < 20) return n === 10 ? '十' : '十' + DIGIT_CHARS[n % 10];
  if (n < 100) {
    const tens = Math.floor(n / 10);
    const ones = n % 10;
    return DIGIT_CHARS[tens] + '十' + (ones > 0 ? DIGIT_CHARS[ones] : '');
  }

  const units = ['', '十', '百', '千'];
  const convertUnder10000 = (val: number, leadingZero: boolean): string => {
    if (val === 0) return '';
    const digits = String(val).padStart(4, '0').split('').map(Number);
    let res = '';
    let needZero = leadingZero;
    let started = false;
    for (let i = 0; i < 4; i++) {
      const d = digits[i];
      const u = units[3 - i];
      if (d === 0) {
        if (started) needZero = true;
      } else {
        if (needZero) {
          res += '零';
          needZero = false;
        }
        if (d === 1 && u === '十' && !started && !leadingZero) {
          res += '十';
        } else {
          res += DIGIT_CHARS[d] + u;
        }
        started = true;
      }
    }
    return res;
  };

  const wan = Math.floor(n / 10000);
  const rem = n % 10000;
  if (wan > 0) {
    const high = convertUnder10000(wan, false) + '万';
    if (rem === 0) return high;
    const low = convertUnder10000(rem, rem < 1000);
    return high + low;
  }
  return convertUnder10000(rem, false);
}

function verbalizeNumberToken(
  numStr: string,
  prevChar: string,
  nextChar: string
): { text: string; lockDigitTones: boolean } {
  // Decimal (e.g. 3.14 -> 三点一四)
  if (numStr.includes('.')) {
    const [intPart, fracPart] = numStr.split('.');
    const intZh = integerToChinese(intPart || '0');
    const fracZh = Array.from(fracPart || '')
      .map((d) => DIGIT_CHARS[Number(d)] ?? '')
      .join('');
    return { text: intZh + '点' + fracZh, lockDigitTones: true };
  }

  // Year (e.g. 2026年 -> 二零二六年, 1998年 -> 一九九八年)
  if (numStr.length === 4 && nextChar === '年') {
    return {
      text: Array.from(numStr)
        .map((d) => DIGIT_CHARS[Number(d)] ?? '')
        .join(''),
      lockDigitTones: true
    };
  }

  // Phone / code with leading zeros (e.g. 007, 014) -> digit-by-digit
  if (numStr.length > 1 && numStr.startsWith('0')) {
    return {
      text: Array.from(numStr)
        .map((d) => DIGIT_CHARS[Number(d)] ?? '')
        .join(''),
      lockDigitTones: true
    };
  }

  // Ordinal after 第 always uses 二, never 两
  if (prevChar === '第') {
    return { text: integerToChinese(numStr), lockDigitTones: false };
  }

  return { text: integerToChinese(numStr), lockDigitTones: false };
}

// ---------------------------------------------------------------------------
// Explicit Numeric Tone Suffix Parsing on Inline Latin Pinyin (ma35, lv4, ni214)
// ---------------------------------------------------------------------------

function parseExplicitNumericTone(str: string): ExplicitToneParse | null {
  switch (str) {
    case '1':
    case '55':
      return { tone: 1, isHalfThird: false };
    case '2':
    case '35':
      return { tone: 2, isHalfThird: false };
    case '3':
    case '214':
      return { tone: 3, isHalfThird: false };
    case '21':
      return { tone: 3, isHalfThird: true };
    case '4':
    case '51':
      return { tone: 4, isHalfThird: false };
    case '0':
    case '5':
      return { tone: 0, isHalfThird: false };
    default:
      return null;
  }
}

function tryParseLatinPinyinWithTone(word: string): {
  bare: string;
  tone: MandarinTone;
  isErhua: boolean;
  isHalfThird: boolean;
} | null {
  // Only parse numeric tone suffix on pure lowercase Latin Pinyin syllables (e.g. ma3, lv4, ni214),
  // never on uppercase technical acronyms like F0/VOT or after ordinary Hanzi.
  const m = /^([a-züê']+)([0-9]+)$/.exec(word);
  if (!m) return null;
  const [, body, digits] = m;
  const toneParsed = parseExplicitNumericTone(digits);
  if (!toneParsed) return null;
  const sylParsed = parsePinyinSyllable(body);
  if (!sylParsed.isValid) return null;
  return {
    bare: sylParsed.bare,
    tone: toneParsed.tone,
    isErhua: sylParsed.isErhua,
    isHalfThird: toneParsed.isHalfThird
  };
}

// ---------------------------------------------------------------------------
// Raw Mixed-Text Tokenizer
// ---------------------------------------------------------------------------

interface RawHanziChar {
  char: string;
  charIndex: number; // -1 for synthetic verbalized digit chars
  sourceCharStart: number;
  sourceCharEnd: number;
  rawText: string;
  explicitTone?: MandarinTone;
  explicitHalfThird?: boolean;
  fromDigit?: boolean;
  lockDigitTone?: boolean;
}

type RawChunk =
  | { kind: 'hanzi-run'; items: RawHanziChar[] }
  | {
      kind: 'pinyin-latin';
      text: string;
      bare: string;
      tone: MandarinTone;
      isErhua: boolean;
      isHalfThird: boolean;
      start: number;
      end: number;
    }
  | { kind: 'break'; text: string; start: number; end: number }
  | { kind: 'silence'; text: string; start: number; end: number }
  | { kind: 'punctuation'; text: string; start: number; end: number }
  | { kind: 'latin'; text: string; start: number; end: number }
  | { kind: 'digit'; text: string; start: number; end: number }
  | { kind: 'other'; text: string; start: number; end: number };

function tokenizeMixedText(text: string, digitMode: 'keep' | 'verbalize'): RawChunk[] {
  const chars = Array.from(text);
  const chunks: RawChunk[] = [];

  const pushHanzi = (item: RawHanziChar) => {
    const last = chunks[chunks.length - 1];
    if (last && last.kind === 'hanzi-run') {
      last.items.push(item);
    } else {
      chunks.push({ kind: 'hanzi-run', items: [item] });
    }
  };

  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];

    // Whitespace ends current Hanzi run; newlines and multi-space/tab separators emit prosodic domain breaks
    if (/^\s+$/.test(ch)) {
      const wsStart = i;
      while (i < chars.length && /^\s+$/.test(chars[i])) i++;
      const ws = chars.slice(wsStart, i).join('');
      if (ws.includes('\n') || ws.includes('\r') || ws.includes('\t') || ws.length >= 2) {
        chunks.push({ kind: 'break', text: ws, start: wsStart, end: i });
      }
      continue;
    }

    // Inline silence / paralinguistic tags (<sil>, <pau>, [sigh], etc.)
    if (ch === '<' || ch === '[') {
      const rest = chars.slice(i).join('');
      const tagMatch = rest.match(INLINE_SILENCE_TAG_RE);
      if (tagMatch) {
        const tagLen = Array.from(tagMatch[0]).length;
        chunks.push({ kind: 'silence', text: tagMatch[0], start: i, end: i + tagLen });
        i += tagLen;
        continue;
      }
    }

    // Hanzi character (with optional explicit Chao tone letters like 妈˥˥; digits after Hanzi are NEVER swallowed as tones)
    if (HANZI_RE.test(ch)) {
      const charIndex = i;
      let rawText = ch;
      let explicitTone: MandarinTone | undefined;
      let explicitHalfThird = false;
      i++;

      // Check immediate Chao tone suffix (e.g. 妈˥˥)
      if (i < chars.length && CHAO_TONE_RE.test(chars[i])) {
        let j = i;
        while (j < chars.length && CHAO_TONE_RE.test(chars[j])) j++;
        const toneStr = chars.slice(i, j).join('');
        const parsed = parseExplicitChaoTone(toneStr);
        if (parsed) {
          explicitTone = parsed.tone;
          explicitHalfThird = parsed.isHalfThird;
          rawText += toneStr;
          i = j;
        }
      }

      const item: RawHanziChar = {
        char: ch,
        charIndex,
        sourceCharStart: charIndex,
        sourceCharEnd: i,
        rawText,
        explicitTone,
        explicitHalfThird
      };
      const prevWasWhitespace = charIndex > 0 && /^\s+$/.test(chars[charIndex - 1]);
      if (prevWasWhitespace) {
        chunks.push({ kind: 'hanzi-run', items: [item] });
      } else {
        pushHanzi(item);
      }
      continue;
    }

    // Digits (strictly follow digitMode: 'verbalize' -> Chinese numerals, 'keep' -> raw digits)
    if (/[0-9]/.test(ch)) {
      const start = i;
      let j = i;
      while (
        j < chars.length &&
        (/[0-9]/.test(chars[j]) ||
          (chars[j] === '.' && j + 1 < chars.length && /[0-9]/.test(chars[j + 1])))
      ) {
        j++;
      }
      const numStr = chars.slice(i, j).join('');
      const prevChar = start > 0 ? chars[start - 1] : '';
      const nextChar = j < chars.length ? chars[j] : '';
      i = j;

      if (digitMode === 'verbalize') {
        const { text: zh, lockDigitTones } = verbalizeNumberToken(numStr, prevChar, nextChar);
        const prevWasWhitespace = start > 0 && /^\s+$/.test(chars[start - 1]);
        const zhChars = Array.from(zh);
        zhChars.forEach((zc, idx) => {
          const item: RawHanziChar = {
            char: zc,
            charIndex: -1,
            sourceCharStart: start,
            sourceCharEnd: j,
            rawText: zc,
            fromDigit: true,
            lockDigitTone: lockDigitTones
          };
          if (idx === 0 && prevWasWhitespace) {
            chunks.push({ kind: 'hanzi-run', items: [item] });
          } else {
            pushHanzi(item);
          }
        });
      } else {
        chunks.push({ kind: 'digit', text: numStr, start, end: j });
      }
      continue;
    }

    // Latin word / code (e.g. F0, VOT, Hz, TextGrid) or numeric-tone Pinyin syllable (e.g. ma3, lv4, ni214)
    if (/[A-Za-züê]/.test(ch)) {
      const start = i;
      let j = i;
      while (j < chars.length && /[A-Za-züê0-9_'-]/.test(chars[j])) {
        j++;
      }
      while (j > i + 1 && /['-]/.test(chars[j - 1])) {
        j--;
      }
      const word = chars.slice(i, j).join('');
      const pinyinTone = tryParseLatinPinyinWithTone(word);
      if (pinyinTone) {
        chunks.push({
          kind: 'pinyin-latin',
          text: word,
          bare: pinyinTone.bare,
          tone: pinyinTone.tone,
          isErhua: pinyinTone.isErhua,
          isHalfThird: pinyinTone.isHalfThird,
          start,
          end: j
        });
      } else {
        chunks.push({ kind: 'latin', text: word, start, end: j });
      }
      i = j;
      continue;
    }

    // Punctuation
    if (PUNCT_RE.test(ch)) {
      chunks.push({ kind: 'punctuation', text: ch, start: i, end: i + 1 });
      i++;
      continue;
    }

    // Other symbol
    chunks.push({ kind: 'other', text: ch, start: i, end: i + 1 });
    i++;
  }

  return chunks;
}

// ---------------------------------------------------------------------------
// Erhua Word-Aware Detection
// ---------------------------------------------------------------------------

function shouldMergeErhuaAt(
  chars: readonly string[],
  wordIds: readonly number[],
  posInWords: readonly number[],
  wordLengths: readonly number[],
  idx: number
): boolean {
  if (idx <= 0 || chars[idx] !== '儿') return false;
  if (chars[idx - 1] === '儿') return false;

  // 儿 starting a multi-char lexical word (儿童, 儿子, 儿歌, 儿科...)
  if (posInWords[idx] === 0 && wordLengths[idx] >= 2) return false;
  if (idx + 1 < chars.length && NON_ERHUA_PREFIX_WORDS.has(chars[idx] + chars[idx + 1])) {
    return false;
  }

  // Known literary non-erhua compounds ending in 儿 (女儿, 婴儿, 早产儿, 新生儿...)
  const prev2 = chars[idx - 1] + '儿';
  if (NON_ERHUA_SUFFIX_WORDS.has(prev2)) return false;
  if (idx >= 2) {
    const prev3 = chars[idx - 2] + chars[idx - 1] + '儿';
    if (NON_ERHUA_SUFFIX_WORDS.has(prev3)) return false;
  }

  // If 儿 shares a wordId with the FOLLOWING character (e.g. 儿+童), never merge backward
  if (idx + 1 < chars.length && wordIds[idx] === wordIds[idx + 1]) return false;

  return true;
}

// ---------------------------------------------------------------------------
// Custom Dictionary Longest-Match Pre-pass
// ---------------------------------------------------------------------------

interface CustomMatchEntry {
  key: string;
  chars: string[];
  syllables: string[];
  trailingErhuaMerged: boolean;
}

export interface CustomDictDiagnostic {
  line: number;
  text: string;
  message: string;
}

function isTrailingErhuaDictEntry(keyChars: readonly string[], syls: readonly string[]): boolean {
  return (
    keyChars.length >= 2 &&
    keyChars[keyChars.length - 1] === '儿' &&
    syls.length === keyChars.length - 1 &&
    parsePinyinSyllable(syls[syls.length - 1]).isErhua
  );
}

export function parseCustomDictWithDiagnostics(raw: string): {
  dict: Record<string, string>;
  errors: CustomDictDiagnostic[];
} {
  const dict: Record<string, string> = {};
  const errors: CustomDictDiagnostic[] = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) {
      errors.push({
        line: i + 1,
        text: trimmed,
        message: `第 ${i + 1} 行缺少「=」或词条为空，格式应为「词语=pīn yīn」`
      });
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!key || !val) {
      errors.push({
        line: i + 1,
        text: trimmed,
        message: `第 ${i + 1} 行词条或拼音为空，格式应为「词语=pīn yīn」`
      });
      continue;
    }
    const keyChars = Array.from(key);
    const syls = val.split(/\s+/).filter(Boolean);
    const matchesLen = syls.length === keyChars.length || isTrailingErhuaDictEntry(keyChars, syls);
    if (!matchesLen) {
      errors.push({
        line: i + 1,
        text: trimmed,
        message: `第 ${i + 1} 行「${key}」音节数（${syls.length}）与字数（${keyChars.length}）不匹配，请用空格分隔每个音节`
      });
      continue;
    }
    const badSyl = syls.find((s) => !parsePinyinSyllable(s).isValid);
    if (badSyl) {
      errors.push({
        line: i + 1,
        text: trimmed,
        message: `第 ${i + 1} 行「${key}」包含无法识别的拼音「${badSyl}」`
      });
      continue;
    }
    dict[key] = val;
  }
  return { dict, errors };
}

const compiledCustomDictCache = new WeakMap<
  Record<string, string>,
  { sig: string; entries: CustomMatchEntry[] }
>();

function compileCustomDict(customDict?: Record<string, string>): CustomMatchEntry[] {
  if (!customDict) return [];
  const rawEntries = Object.entries(customDict);
  if (rawEntries.length === 0) return [];

  const sig = rawEntries.map(([k, v]) => `${k}\0${v}`).join('\n');
  const cached = compiledCustomDictCache.get(customDict);
  if (cached && cached.sig === sig) {
    return cached.entries;
  }

  const entries: CustomMatchEntry[] = [];
  for (const [key, value] of rawEntries) {
    const k = key.trim();
    const v = value.trim();
    if (!k || !v) continue;
    const keyChars = Array.from(k);
    const syls = v.split(/\s+/).filter(Boolean);
    const trailingErhuaMerged = isTrailingErhuaDictEntry(keyChars, syls);
    if (syls.length === keyChars.length || trailingErhuaMerged) {
      entries.push({ key: k, chars: keyChars, syllables: syls, trailingErhuaMerged });
    }
  }
  entries.sort((a, b) => b.chars.length - a.chars.length);
  compiledCustomDictCache.set(customDict, { sig, entries });
  return entries;
}

// ---------------------------------------------------------------------------
// Polyphone Override Lookup
// ---------------------------------------------------------------------------

function getPolyphoneOverride(
  overrides: PolyphoneOverrideMap | undefined,
  intervalIndex: number,
  charIndex: number
): string | undefined {
  if (!overrides || charIndex < 0) return undefined;
  const scopedKey = `${intervalIndex}:${charIndex}`;
  const plainKey = String(charIndex);
  if (overrides instanceof Map) {
    return (
      overrides.get(scopedKey) ??
      (intervalIndex === 0 ? overrides.get(plainKey) ?? overrides.get(charIndex) : undefined)
    );
  }
  const rec = overrides as Readonly<Record<string, string>>;
  return rec[scopedKey] ?? (intervalIndex === 0 ? rec[plainKey] : undefined);
}

// ---------------------------------------------------------------------------
// Main Async Text Converter & High-Level Convenience APIs
// ---------------------------------------------------------------------------

interface IntermediateToken {
  kind: ConvertedSyllableUnit['kind'] | 'break';
  sourceText: string;
  char: string;
  charIndex: number;
  sourceCharStart: number;
  sourceCharEnd: number;
  bare: string;
  tone: MandarinTone;
  isErhua: boolean;
  lockedTone: boolean;
  explicitHalfThird: boolean;
  wordId?: number;
  posInWord?: number;
  wordLength?: number;
  rawText: string;
}

export async function convertMandarinText(
  sourceText: string,
  configOrOptions?: MandarinConvertOptions | MandarinIpaConfig,
  extraOptions?: ConvertTextOptions
): Promise<ConvertTextResult> {
  const trimmed = sourceText.trim();
  if (!trimmed) {
    return {
      sourceText,
      pinyinText: '',
      ipaText: '',
      syllables: [],
      polyphones: []
    };
  }

  // Whole-utterance silence/paralinguistic tag passthrough
  if (isWholeSilenceTag(trimmed)) {
    return {
      sourceText,
      pinyinText: trimmed,
      ipaText: trimmed,
      syllables: [
        {
          kind: 'silence',
          sourceText: trimmed,
          pinyin: trimmed,
          ipa: trimmed,
          durationWeight: 1.0,
          acousticClass: 'other'
        }
      ],
      polyphones: []
    };
  }

  const config = createDefaultMandarinConfig(configOrOptions);
  // Preserve caller's customDict object reference when provided so WeakMap cache hits
  const customDictRef = configOrOptions?.customDict ?? config.customDict;

  const inlineOpts = configOrOptions as ConvertTextOptions | undefined;
  const intervalIndex = extraOptions?.intervalIndex ?? inlineOpts?.intervalIndex ?? 0;
  const timeSec = extraOptions?.timeSec ?? inlineOpts?.timeSec;
  const polyphoneOverrides = extraOptions?.polyphoneOverrides ?? inlineOpts?.polyphoneOverrides;

  const chunks = tokenizeMixedText(sourceText, config.digitMode);
  const needsPinyinPro = chunks.some((c) => c.kind === 'hanzi-run');
  const mod = needsPinyinPro ? await loadInternalPinyinPro() : null;
  const customEntries = needsPinyinPro ? compileCustomDict(customDictRef) : [];

  const intermediate: IntermediateToken[] = [];
  const polyphones: PolyphoneCandidate[] = [];
  const sourceChars = Array.from(sourceText);
  let nextWordId = 1;

  for (const chunk of chunks) {
    if (chunk.kind === 'pinyin-latin') {
      intermediate.push({
        kind: 'hanzi',
        sourceText: chunk.text,
        char: '',
        charIndex: -1,
        sourceCharStart: chunk.start,
        sourceCharEnd: chunk.end,
        bare: chunk.bare,
        tone: chunk.tone,
        isErhua: chunk.isErhua,
        lockedTone: true,
        explicitHalfThird: chunk.isHalfThird,
        rawText: chunk.text
      });
      continue;
    }
    if (chunk.kind !== 'hanzi-run') {
      intermediate.push({
        kind: chunk.kind,
        sourceText: chunk.text,
        char: chunk.text,
        charIndex: -1,
        sourceCharStart: chunk.start,
        sourceCharEnd: chunk.end,
        bare: '',
        tone: 0,
        isErhua: false,
        lockedTone: true,
        explicitHalfThird: false,
        rawText: chunk.text
      });
      continue;
    }

    const pinyinMod = mod!;
    const items = chunk.items;
    const runChars = items.map((it) => it.char);
    const runStr = runChars.join('');

    // 1. Word segmentation + base word-level disambiguation (sandhi off; handled by sandhi.ts)
    const segResult = pinyinMod.segment(runStr, {
      format: pinyinMod.OutputFormat.AllArray,
      toneType: 'num',
      toneSandhi: false
    });
    const allResult = pinyinMod.pinyin(runStr, {
      type: 'all',
      toneType: 'num',
      toneSandhi: false
    });

    const segPinyins: string[] = [];
    const wordIds: number[] = [];
    const posInWords: number[] = [];
    const wordLengths: number[] = [];

    for (const segWord of segResult) {
      const wid = nextWordId++;
      const wLen = segWord.length;
      for (let p = 0; p < wLen; p++) {
        segPinyins.push(segWord[p].result);
        wordIds.push(wid);
        posInWords.push(p);
        wordLengths.push(wLen);
      }
    }

    // Fallback alignment guard in case segment output length ever differs
    while (segPinyins.length < items.length) {
      const idx = segPinyins.length;
      segPinyins.push(allResult[idx]?.pinyin ?? items[idx].char);
      wordIds.push(nextWordId++);
      posInWords.push(0);
      wordLengths.push(1);
    }

    // 2. Apply customDict longest-match overrides
    const customLocked = new Array<boolean>(items.length).fill(false);
    const customAbsorbed = new Array<boolean>(items.length).fill(false);
    if (customEntries.length > 0) {
      let pos = 0;
      while (pos < items.length) {
        let matched = false;
        for (const entry of customEntries) {
          const len = entry.chars.length;
          if (pos + len > items.length) continue;
          let ok = true;
          for (let k = 0; k < len; k++) {
            if (runChars[pos + k] !== entry.chars[k]) {
              ok = false;
              break;
            }
          }
          if (ok) {
            const wid = nextWordId++;
            if (entry.trailingErhuaMerged) {
              const sylLen = entry.syllables.length;
              for (let k = 0; k < sylLen; k++) {
                segPinyins[pos + k] = entry.syllables[k];
                wordIds[pos + k] = wid;
                posInWords[pos + k] = k;
                wordLengths[pos + k] = sylLen;
                customLocked[pos + k] = true;
              }
              customLocked[pos + len - 1] = true;
              customAbsorbed[pos + len - 1] = true;
            } else {
              for (let k = 0; k < len; k++) {
                segPinyins[pos + k] = entry.syllables[k];
                wordIds[pos + k] = wid;
                posInWords[pos + k] = k;
                wordLengths[pos + k] = len;
                customLocked[pos + k] = true;
              }
            }
            pos += len;
            matched = true;
            break;
          }
        }
        if (!matched) pos++;
      }
    }

    // 3. Build per-character syllable records + collect polyphone candidates
    const runTokens: IntermediateToken[] = [];
    for (let k = 0; k < items.length; k++) {
      const item = items[k];
      if (customAbsorbed[k] && runTokens.length > 0) {
        const prevTok = runTokens[runTokens.length - 1];
        prevTok.sourceText += item.rawText;
        prevTok.rawText += item.rawText;
        prevTok.sourceCharEnd = item.sourceCharEnd;
        continue;
      }
      let chosenRaw = segPinyins[k] ?? allResult[k]?.pinyin ?? '';
      let lockedTone = customLocked[k] || Boolean(item.lockDigitTone);
      let explicitHalfThird = false;

      // Apply per-occurrence polyphone override if present
      const userOverride = getPolyphoneOverride(polyphoneOverrides, intervalIndex, item.charIndex);
      if (userOverride) {
        chosenRaw = userOverride;
        lockedTone = true;
      }

      const parsed = parsePinyinSyllable(chosenRaw);
      let tone: MandarinTone = parsed.tone;
      const bare = parsed.bare;

      // Explicit inline tone suffix (e.g. 妈˥˥) overrides tone & locks against sandhi
      if (item.explicitTone !== undefined) {
        tone = item.explicitTone;
        explicitHalfThird = Boolean(item.explicitHalfThird);
        lockedTone = true;
      }

      // Collect deduplicated polyphone candidates (skip synthetic verbalized digits and customDict-locked hits)
      if (!item.fromDigit && !customLocked[k] && item.charIndex >= 0) {
        const rawPoly = allResult[k]?.polyphonic ?? [];
        const uniqueKeySet = new Set<string>();
        const formattedCandidates: string[] = [];

        const addCandidate = (candRaw: string) => {
          const cp = parsePinyinSyllable(candRaw);
          if (!cp.isValid) return;
          const dedupeKey = `${cp.bare}:${cp.tone}`;
          if (uniqueKeySet.has(dedupeKey)) return;
          uniqueKeySet.add(dedupeKey);
          formattedCandidates.push(
            formatPinyinSyllable(cp, config.pinyinFormat, config.neutralTone.mark)
          );
        };

        const selectedFormatted = formatPinyinSyllable(
          { bare, tone, isErhua: parsed.isErhua },
          config.pinyinFormat,
          config.neutralTone.mark
        );
        if (parsed.isValid) {
          uniqueKeySet.add(`${bare}:${tone}`);
          formattedCandidates.push(selectedFormatted);
        }
        for (const p of rawPoly) {
          addCandidate(p);
        }

        if (formattedCandidates.length > 1) {
          const ctxStart = Math.max(0, item.charIndex - 3);
          const ctxEnd = Math.min(sourceChars.length, item.charIndex + 4);
          polyphones.push({
            intervalIndex,
            charIndex: item.charIndex,
            char: item.char,
            context: sourceChars.slice(ctxStart, ctxEnd).join(''),
            selectedPinyin: selectedFormatted,
            candidates: formattedCandidates,
            timeSec
          });
        }
      }

      runTokens.push({
        kind: 'hanzi',
        sourceText: item.rawText,
        char: item.char,
        charIndex: item.charIndex,
        sourceCharStart: item.sourceCharStart,
        sourceCharEnd: item.sourceCharEnd,
        bare,
        tone,
        isErhua: parsed.isErhua,
        lockedTone,
        explicitHalfThird,
        wordId: wordIds[k],
        posInWord: posInWords[k],
        wordLength: wordLengths[k],
        rawText: item.rawText
      });
    }

    // 4. Word-aware erhua merging (花儿 -> huār / xua˞˥˥, while preserving 儿童/儿子/女儿/婴儿)
    if (config.erhua === 'auto') {
      const merged: IntermediateToken[] = [];
      for (let k = 0; k < runTokens.length; k++) {
        const cur = runTokens[k];
        if (
          cur.char === '儿' &&
          cur.bare === 'er' &&
          !cur.lockedTone &&
          merged.length > 0 &&
          shouldMergeErhuaAt(runChars, wordIds, posInWords, wordLengths, k)
        ) {
          const prev = merged[merged.length - 1];
          prev.isErhua = true;
          prev.sourceText += cur.sourceText;
          prev.sourceCharEnd = cur.sourceCharEnd;
        } else {
          merged.push(cur);
        }
      }
      intermediate.push(...merged);
    } else {
      intermediate.push(...runTokens);
    }
  }

  // 5. Apply Mandarin tone sandhi across all tokens (non-Hanzi tokens act as domain breaks)
  const sandhiInputs: SandhiSyllableInput[] = intermediate.map((tok) => ({
    char: tok.char,
    bare: tok.bare,
    tone: tok.tone,
    isHanzi: tok.kind === 'hanzi' && tok.char.length > 0,
    isDomainBreak: tok.kind !== 'hanzi',
    wordId: tok.wordId,
    posInWord: tok.posInWord,
    wordLength: tok.wordLength,
    lockedTone: tok.lockedTone,
    explicitHalfThird: tok.explicitHalfThird
  }));
  const sandhiOutputs = applyMandarinSandhi(sandhiInputs, config.sandhi);

  // 6. Format Pinyin & IPA for every token
  const baseIpaOptions = buildIpaOptionsFromConfig(config);
  const rawUnits: ConvertedSyllableUnit[] = [];
  let prevHanziTone: MandarinTone | undefined;

  for (let i = 0; i < intermediate.length; i++) {
    const tok = intermediate[i];
    const so = sandhiOutputs[i];

    if (tok.kind === 'break') {
      prevHanziTone = undefined;
      continue;
    }

    if (tok.kind === 'hanzi') {
      const parsedForFormat = {
        bare: tok.bare,
        tone: so.tone,
        isErhua: tok.isErhua
      };
      const pinyinOut = tok.bare
        ? formatPinyinSyllable(parsedForFormat, config.pinyinFormat, config.neutralTone.mark)
        : tok.sourceText;

      // Construct structured ParsedPinyinSyllable directly so zero-initial 'e' + erhua
      // never collides with independent syllable 'er' (e.g. 鹅儿 -> ɤ˞˧˥, not ɑɻ˧˥)
      const baseParsed = parsePinyinSyllable(tok.bare);
      const parsedFull: ParsedPinyinSyllable = {
        ...baseParsed,
        raw:
          tok.bare +
          (tok.isErhua ? (tok.bare === 'e' ? "'r" : 'r') : '') +
          String(so.tone),
        tone: so.tone,
        isErhua: tok.isErhua
      };
      const ipaOut = parsedFull.isValid
        ? pinyinSyllableToIpa(parsedFull, {
            ...baseIpaOptions,
            isHalfThird: so.isHalfThird,
            prevTone: prevHanziTone
          })
        : tok.sourceText;

      prevHanziTone = so.tone;

      rawUnits.push({
        kind: 'hanzi',
        sourceText: tok.sourceText,
        pinyin: pinyinOut,
        ipa: ipaOut,
        tone: so.tone,
        isHalfThird: so.isHalfThird,
        isErhua: tok.isErhua,
        durationWeight: so.tone === 0 ? 0.72 : tok.isErhua ? 1.15 : 1.0,
        acousticClass: 'syllable',
        sourceCharStart: tok.sourceCharStart,
        sourceCharEnd: tok.sourceCharEnd
      });
    } else if (tok.kind === 'latin') {
      prevHanziTone = undefined;
      rawUnits.push({
        kind: 'latin',
        sourceText: tok.sourceText,
        pinyin: tok.sourceText,
        ipa: config.latinInIpa === 'keep' ? tok.sourceText : '',
        durationWeight: Math.max(0.8, Math.min(2.2, tok.sourceText.length * 0.45)),
        acousticClass: 'syllable',
        sourceCharStart: tok.sourceCharStart,
        sourceCharEnd: tok.sourceCharEnd
      });
    } else if (tok.kind === 'digit' || tok.kind === 'silence' || tok.kind === 'other') {
      prevHanziTone = undefined;
      rawUnits.push({
        kind: tok.kind,
        sourceText: tok.sourceText,
        pinyin: tok.sourceText,
        ipa: tok.sourceText,
        durationWeight: 0.9,
        acousticClass: 'other',
        sourceCharStart: tok.sourceCharStart,
        sourceCharEnd: tok.sourceCharEnd
      });
    } else if (tok.kind === 'punctuation') {
      prevHanziTone = undefined;
      rawUnits.push({
        kind: 'punctuation',
        sourceText: tok.sourceText,
        pinyin: tok.sourceText,
        ipa: tok.sourceText,
        durationWeight: 0.35,
        acousticClass: 'other',
        sourceCharStart: tok.sourceCharStart,
        sourceCharEnd: tok.sourceCharEnd
      });
    }
  }

  // 7. Apply punctuationMode ('ignore' | 'attach-prev' | 'keep')
  const finalUnits = applyPunctuationModeToUnits(rawUnits, config.punctuationMode);

  const pinyinParts = finalUnits.map((u) => u.pinyin).filter((s) => s.length > 0);
  const ipaParts = finalUnits.map((u) => u.ipa).filter((s) => s.length > 0);

  return {
    sourceText,
    pinyinText: pinyinParts.join(' '),
    ipaText: ipaParts.join(' '),
    syllables: finalUnits,
    polyphones
  };
}

/**
 * Extract context-disambiguated polyphone candidates from Mandarin Hanzi text.
 */
export async function extractPolyphones(
  sourceText: string,
  configOrOptions?: MandarinConvertOptions | MandarinIpaConfig,
  extraOptions?: ConvertTextOptions
): Promise<PolyphoneCandidate[]> {
  const result = await convertMandarinText(sourceText, configOrOptions, extraOptions);
  return result.polyphones;
}

/**
 * High-level convenience helper returning the converted IPA string for Hanzi / mixed text.
 */
export async function mandarinToIpa(
  sourceText: string,
  overrides?: MandarinConvertOptions
): Promise<string> {
  const result = await convertMandarinText(sourceText, overrides);
  return result.ipaText;
}

/**
 * High-level convenience helper returning the sandhi-resolved Pinyin string for Hanzi / mixed text.
 */
export async function mandarinToPinyin(
  sourceText: string,
  overrides?: MandarinConvertOptions
): Promise<string> {
  const result = await convertMandarinText(sourceText, overrides);
  return result.pinyinText;
}
