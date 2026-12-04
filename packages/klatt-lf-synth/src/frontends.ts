/**
 * klatt-lf-synth — Unified Multilingual Phonetics Frontend Registry (zh / ja / en)
 *
 * Pure zero-dependency acoustic trajectory & ground-truth compiler registry.
 * Pedagogical demo presets and tiered segmentation quiz banks live in the opt-in
 * `klatt-lf-synth/presets` subpath so core synthesis bundles stay lean.
 */

import type { SynthesisPlan } from './dsp.js';
import {
  compileMandarinUtterance,
  parsePinyinSequence,
  convertArabicNumberToMandarin,
  registerHanziResolver,
  clearHanziResolver,
  getHanziResolver,
  MANDARIN_NEUTRAL_TONE_WORDS,
  VOWEL_FORMANTS as MANDARIN_VOWEL_FORMANTS,
  CONSONANT_SPECS_FEMALE as MANDARIN_CONSONANT_SPECS_FEMALE,
  type CompileMandarinResult,
  type GroundTruthEvent,
  type GroundTruthPhone,
  type GroundTruthSyllable,
  type HanziResolverFn,
  type MandarinCompileOverrides,
  type MandarinGroundTruth,
  type MandarinInputLike,
  type ParsedPinyinToken,
  type PhoneticsVoice,
  type TargetGuide,
  type TargetGuideSegment,
} from './frontends/mandarin.js';

import {
  compileJapaneseUtterance,
  parseJapaneseSequence,
  registerJapaneseLexicon,
  clearJapaneseLexicon,
  getJapaneseLexicon,
  JAPANESE_VOWEL_FORMANTS,
  JAPANESE_CONSONANT_SPECS_FEMALE,
  type CompileJapaneseResult,
  type JapaneseCompileOverrides,
  type JapaneseGroundTruth,
  type JapaneseLexiconResolver,
  type JapaneseLexiconResult,
  type ParsedJapaneseToken,
} from './frontends/japanese.js';

import {
  compileEnglishUtterance,
  parseEnglishSequence,
  registerEnglishG2P,
  clearEnglishG2P,
  getEnglishG2P,
  ENGLISH_LEXICON,
  ENGLISH_VOWEL_FORMANTS,
  ENGLISH_CONSONANT_SPECS,
  type CompileEnglishResult,
  type EnglishCompileOverrides,
  type EnglishG2PResolver,
  type EnglishG2PResult,
  type EnglishGroundTruth,
  type EnglishInputLike,
  type ParsedEnglishToken,
} from './frontends/english.js';

export type {
  MandarinPresetGroup,
  MandarinPresetItem,
  PracticeQuizItem,
  MandarinPracticeQuizItem,
} from './presets/mandarin.js';
export type {
  JapanesePresetGroup,
  JapanesePresetItem,
  JapanesePracticeQuizItem,
} from './presets/japanese.js';
export type {
  EnglishPresetGroup,
  EnglishPresetItem,
  EnglishPracticeQuizItem,
} from './presets/english.js';

export type PhoneticsLanguage = 'zh' | 'ja' | 'en';

export type MultilingualGroundTruth =
  | MandarinGroundTruth
  | JapaneseGroundTruth
  | EnglishGroundTruth;

export interface MultilingualCompileOverrides
  extends MandarinCompileOverrides,
    JapaneseCompileOverrides,
    EnglishCompileOverrides {
  lang?: PhoneticsLanguage | 'auto' | string;
}

export interface MultilingualStructuredInput {
  lang?: string;
  text?: string;
  input?: string;
  pinyin?: string;
  kana?: string;
  romaji?: string;
  ipa?: string;
  arpabet?: string;
  items?: readonly unknown[];
  tokens?: readonly unknown[];
  [key: string]: unknown;
}

export type MultilingualCompileInput =
  | string
  | MultilingualStructuredInput
  | MandarinInputLike
  | EnglishInputLike
  | readonly (ParsedPinyinToken | ParsedJapaneseToken | ParsedEnglishToken)[];

export interface CompileMultilingualResult {
  plan: SynthesisPlan;
  groundTruth: MultilingualGroundTruth;
  tokens: ParsedPinyinToken[] | ParsedJapaneseToken[] | ParsedEnglishToken[];
  meta: {
    lang: PhoneticsLanguage;
    voice: PhoneticsVoice;
    f0Ref: number;
    vtScale: number;
    speed: number;
    syllableCount: number;
    toneSandhi?: boolean;
    lexicalNeutralTone?: boolean;
    devoicing?: boolean;
    moraCount?: number;
  };
}

export interface LanguageFrontendDescriptor<
  TCompileResult = CompileMandarinResult | CompileJapaneseResult | CompileEnglishResult,
  TToken = ParsedPinyinToken | ParsedJapaneseToken | ParsedEnglishToken,
  TVowelMap = typeof MANDARIN_VOWEL_FORMANTS | typeof JAPANESE_VOWEL_FORMANTS | typeof ENGLISH_VOWEL_FORMANTS,
> {
  readonly lang: PhoneticsLanguage;
  readonly name: string;
  readonly shortLabel: string;
  readonly compileUtterance: (input: any, overrides?: any) => TCompileResult;
  readonly parseSequence: (input: any) => TToken[];
  readonly vowelFormants: TVowelMap;
}

export interface LanguageFrontendMap {
  readonly zh: LanguageFrontendDescriptor<
    CompileMandarinResult,
    ParsedPinyinToken,
    typeof MANDARIN_VOWEL_FORMANTS
  >;
  readonly ja: LanguageFrontendDescriptor<
    CompileJapaneseResult,
    ParsedJapaneseToken,
    typeof JAPANESE_VOWEL_FORMANTS
  >;
  readonly en: LanguageFrontendDescriptor<
    CompileEnglishResult,
    ParsedEnglishToken,
    typeof ENGLISH_VOWEL_FORMANTS
  >;
}

const LANG_ALIASES: Readonly<Record<string, PhoneticsLanguage>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, PhoneticsLanguage>, {
    zh: 'zh',
    'zh-cn': 'zh',
    'zh-hans': 'zh',
    'zh-hant': 'zh',
    cmn: 'zh',
    chinese: 'zh',
    mandarin: 'zh',
    ja: 'ja',
    'ja-jp': 'ja',
    jp: 'ja',
    jpn: 'ja',
    japanese: 'ja',
    en: 'en',
    'en-us': 'en',
    'en-gb': 'en',
    eng: 'en',
    english: 'en',
  })
);

const HANZI_RE = /\p{Script=Han}/u;
const PINYIN_DIACRITIC_RE = /[āáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜüńňǹḿ]/i;

const PINYIN_INITIALS = [
  'zh', 'ch', 'sh',
  'b', 'p', 'm', 'f',
  'd', 't', 'n', 'l',
  'g', 'k', 'h',
  'j', 'q', 'x',
  'r', 'z', 'c', 's',
  'y', 'w',
] as const;

const PINYIN_VALID_FINALS = new Set([
  'a', 'o', 'e', 'i', 'u', 'v', 'er',
  'ai', 'ei', 'ao', 'ou',
  'an', 'en', 'ang', 'eng', 'ong',
  'ia', 'ie', 'io', 'iao', 'iu', 'iou', 'ian', 'in', 'iang', 'ing', 'iong',
  'ua', 'uo', 'uai', 'ui', 'uei', 'uan', 'un', 'uen', 'uang', 'ueng',
  've', 'van', 'vn',
]);

const PINYIN_ZERO_INITIAL_FINALS = new Set([
  'a', 'o', 'e', 'er',
  'ai', 'ei', 'ao', 'ou',
  'an', 'en', 'ang', 'eng',
]);

const COMMON_ENGLISH_WORDS = new Set([
  'the', 'be', 'to', 'of', 'and', 'a', 'in', 'that', 'have', 'it', 'for', 'not',
  'on', 'with', 'he', 'as', 'you', 'do', 'at', 'this', 'but', 'his', 'by', 'from',
  'they', 'we', 'say', 'her', 'she', 'or', 'an', 'will', 'my', 'one', 'all', 'would',
  'there', 'their', 'what', 'so', 'up', 'out', 'if', 'about', 'who', 'get', 'which',
  'go', 'me', 'when', 'make', 'can', 'like', 'time', 'no', 'just', 'him', 'know',
  'take', 'people', 'into', 'year', 'your', 'good', 'some', 'could', 'them', 'see',
  'other', 'than', 'then', 'now', 'look', 'only', 'come', 'its', 'over', 'think',
  'also', 'back', 'after', 'use', 'two', 'how', 'our', 'work', 'first', 'well', 'way',
  'even', 'new', 'want', 'because', 'any', 'these', 'give', 'day', 'most', 'us',
  'hello', 'world', 'quick', 'brown', 'fox', 'is', 'are', 'was', 'were', 'where',
  'why', 'nice', 'meet', 'please', 'thank', 'thanks', 'yes', 'apple', 'water',
  'constructor', 'sheep', 'ship', 'light', 'right', 'feel', 'milk', 'pat', 'bat',
  'ready', 'love', 'done', 'move', 'walk', 'talk', 'table', 'orange', 'mother',
  'father', 'brother', 'should', 'though', 'through', 'tough', 'cough', 'enough',
  'thought', 'nation', 'education', 'information', 'doubt', 'debt', 'island',
  'listen', 'often', 'friend', 'word', 'cat', 'dog', 'book', 'house', 'school',
]);

function isValidMandarinPinyinBase(rawBase: string): boolean {
  const ascii = String(rawBase || '').toLowerCase().replace(/u:/g, 'v').replace(/ü/g, 'v');
  if (!ascii || !/^[a-z]+$/.test(ascii)) return false;

  let initial = '';
  let final = ascii;
  for (const ini of PINYIN_INITIALS) {
    if (ascii.startsWith(ini) && ascii.length > ini.length) {
      initial = ini;
      final = ascii.slice(ini.length);
      break;
    }
  }

  if (initial === 'y') {
    if (final.startsWith('u')) final = 'v' + final.slice(1);
    else if (final !== 'i' && final !== 'in' && final !== 'ing' && !final.startsWith('i')) final = 'i' + final;
  } else if (initial === 'w') {
    if (final !== 'u' && !final.startsWith('u')) final = 'u' + final;
  } else if (initial === 'j' || initial === 'q' || initial === 'x') {
    if (final.startsWith('u')) final = 'v' + final.slice(1);
  }

  if (!PINYIN_VALID_FINALS.has(final)) return false;
  if (!initial && !PINYIN_ZERO_INITIAL_FINALS.has(final)) return false;
  return true;
}

export const SUPPORTED_LANGUAGES: readonly PhoneticsLanguage[] = Object.freeze(['zh', 'ja', 'en']);

export const LANGUAGE_FRONTENDS: LanguageFrontendMap = Object.freeze(
  Object.assign(Object.create(null) as LanguageFrontendMap, {
    zh: Object.freeze({
      lang: 'zh' as const,
      name: '普通话',
      shortLabel: '普通话',
      compileUtterance: compileMandarinUtterance,
      parseSequence: parsePinyinSequence,
      vowelFormants: MANDARIN_VOWEL_FORMANTS,
    }),
    ja: Object.freeze({
      lang: 'ja' as const,
      name: '日语',
      shortLabel: '日语',
      compileUtterance: compileJapaneseUtterance,
      parseSequence: parseJapaneseSequence,
      vowelFormants: JAPANESE_VOWEL_FORMANTS,
    }),
    en: Object.freeze({
      lang: 'en' as const,
      name: '英语',
      shortLabel: '英语',
      compileUtterance: compileEnglishUtterance,
      parseSequence: parseEnglishSequence,
      vowelFormants: ENGLISH_VOWEL_FORMANTS,
    }),
  })
);

export function normalizeLanguageCode(lang?: string | null): PhoneticsLanguage | null {
  if (!lang || typeof lang !== 'string') return null;
  const key = lang.trim().toLowerCase();
  return Object.hasOwn(LANG_ALIASES, key) ? LANG_ALIASES[key]! : null;
}

export function detectLanguage(
  input: MultilingualCompileInput | null | undefined,
  explicitLang: string | null = null
): PhoneticsLanguage {
  const norm = normalizeLanguageCode(explicitLang);
  if (norm) return norm;

  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const rec = input as Record<string, unknown>;
    if (typeof rec.lang === 'string') {
      const objNorm = normalizeLanguageCode(rec.lang);
      if (objNorm) return objNorm;
    }
    if ((rec.kana || rec.romaji) && !rec.pinyin) return 'ja';
    if ((rec.ipa || rec.arpabet) && !rec.pinyin && !rec.kana) return 'en';
  }

  const rec =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : null;

  const text =
    typeof input === 'string'
      ? input
      : String(
          rec?.text ||
            rec?.ipa ||
            rec?.arpabet ||
            rec?.kana ||
            rec?.romaji ||
            rec?.pinyin ||
            rec?.input ||
            ''
        );

  if (/[\u3040-\u309F\u30A0-\u30FFー]/.test(text)) return 'ja';
  if (HANZI_RE.test(text)) return 'zh';

  const trimmed = text.trim();
  if (
    /[θðɹɪʊæʌɜɚɝˈˌɫʃʒ]/.test(text) ||
    (/^\/.+\/$/.test(trimmed) && !/[1-5]/.test(trimmed))
  ) {
    return 'en';
  }
  if (
    /\b(IY|IH|EY|EH|AE|AA|AO|OW|UH|UW|AH|AX|AXR|ER|AY|AW|OY|TH|DH|SH|ZH|CH|JH|DX)[012]?\b/.test(
      text
    )
  ) {
    return 'en';
  }

  if (PINYIN_DIACRITIC_RE.test(trimmed)) return 'zh';

  const latinWords = trimmed.match(/[a-zA-Z]+(?::)?[0-5]?/g);
  if (latinWords && latinWords.length > 0) {
    let toneMarkedPinyinCount = 0;
    let nonPinyinCount = 0;
    let commonEnglishCount = 0;

    for (const tok of latinWords) {
      const lower = tok.toLowerCase();
      const toneMatch = lower.match(/^([a-z:]+)([1-5])$/);
      if (toneMatch) {
        if (isValidMandarinPinyinBase(toneMatch[1]!)) {
          toneMarkedPinyinCount++;
        } else {
          nonPinyinCount++;
        }
        continue;
      }
      if (COMMON_ENGLISH_WORDS.has(lower)) {
        commonEnglishCount++;
      }
      if (!isValidMandarinPinyinBase(lower)) {
        nonPinyinCount++;
      }
    }

    if (toneMarkedPinyinCount > 0 && nonPinyinCount === 0) return 'zh';
    if (nonPinyinCount > 0 || commonEnglishCount > 0) return 'en';
  }

  return 'zh';
}

export function getLanguageFrontend<L extends PhoneticsLanguage>(lang: L): LanguageFrontendMap[L];
export function getLanguageFrontend(lang?: string | null): LanguageFrontendDescriptor;
export function getLanguageFrontend(lang: string | null = 'zh'): LanguageFrontendDescriptor {
  const code = normalizeLanguageCode(lang) || 'zh';
  return LANGUAGE_FRONTENDS[code];
}

export function compileMultilingualUtterance(
  input: MultilingualCompileInput,
  overrides: MultilingualCompileOverrides = {}
): CompileMultilingualResult {
  let lang: PhoneticsLanguage = 'zh';
  if (overrides && overrides.lang === 'auto') {
    lang = detectLanguage(input, null);
  } else if (overrides && overrides.lang) {
    lang = normalizeLanguageCode(overrides.lang) || 'zh';
  } else if (input && typeof input === 'object' && !Array.isArray(input)) {
    const rec = input as Record<string, unknown>;
    if (typeof rec.lang === 'string') {
      lang = normalizeLanguageCode(rec.lang) || 'zh';
    }
  }

  const fe = LANGUAGE_FRONTENDS[lang] || LANGUAGE_FRONTENDS.zh;
  const result = fe.compileUtterance(input, overrides) as CompileMultilingualResult;
  if (result && result.meta && !result.meta.lang) {
    result.meta.lang = lang;
  }
  return result;
}

export {
  compileMandarinUtterance,
  parsePinyinSequence,
  convertArabicNumberToMandarin,
  registerHanziResolver,
  clearHanziResolver,
  getHanziResolver,
  MANDARIN_NEUTRAL_TONE_WORDS,
  MANDARIN_VOWEL_FORMANTS,
  MANDARIN_CONSONANT_SPECS_FEMALE,
  compileJapaneseUtterance,
  parseJapaneseSequence,
  registerJapaneseLexicon,
  clearJapaneseLexicon,
  getJapaneseLexicon,
  JAPANESE_VOWEL_FORMANTS,
  JAPANESE_CONSONANT_SPECS_FEMALE,
  compileEnglishUtterance,
  parseEnglishSequence,
  registerEnglishG2P,
  clearEnglishG2P,
  getEnglishG2P,
  ENGLISH_LEXICON,
  ENGLISH_VOWEL_FORMANTS,
  ENGLISH_CONSONANT_SPECS,
};

export type {
  CompileMandarinResult,
  GroundTruthEvent,
  GroundTruthPhone,
  GroundTruthSyllable,
  HanziResolverFn,
  MandarinCompileOverrides,
  MandarinGroundTruth,
  MandarinInputLike,
  ParsedPinyinToken,
  PhoneticsVoice,
  TargetGuide,
  TargetGuideSegment,
  CompileJapaneseResult,
  JapaneseCompileOverrides,
  JapaneseGroundTruth,
  JapaneseLexiconResolver,
  JapaneseLexiconResult,
  ParsedJapaneseToken,
  CompileEnglishResult,
  EnglishCompileOverrides,
  EnglishG2PResolver,
  EnglishG2PResult,
  EnglishGroundTruth,
  EnglishInputLike,
  ParsedEnglishToken,
};
