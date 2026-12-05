/**
 * klatt-lf-synth — Unified Multilingual Phonetics Frontend Registry (zh / ja / en / ipa)
 *
 * Pure zero-dependency acoustic trajectory & ground-truth compiler registry.
 * Pedagogical demo presets live in the opt-in `klatt-lf-synth/presets` subpath
 * so core synthesis bundles stay lean.
 */

import {
  SUPPORTED_VOICES,
  VOICE_PROFILES,
  isSupportedVoice,
  resolveVoiceProfile,
  resolveVoiceGender,
  type SynthesisKnot,
  type SynthesisPlan,
  type VoiceGender,
  type VoiceProfile,
} from './dsp.js';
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

import {
  DEFAULT_IPA_MODIFIERS,
  IPA_CONSONANT_TABLE_FEMALE,
  IPA_VOWEL_TABLE_FEMALE,
  buildIpaProsodyPlan,
  chaoLevelToSemitones,
  compileIpaFromTokens,
  compileIpaUtterance,
  isUniversalIpaString,
  parseIpaSequence,
  resolveIpaConsonantSpec,
  resolveIpaVowelTarget,
  xsampaToIpa,
  type CompileIpaResult,
  type ConcaveCircumflexMode,
  type IpaBoundaryKind,
  type IpaCompileOverrides,
  type IpaConsonantAcousticSpec,
  type IpaFormantQuad,
  type IpaGroundTruth,
  type IpaInputFormat,
  type IpaInputLike,
  type IpaParseOptions,
  type IpaPhonationMode,
  type IpaProsodyOptions,
  type IpaProsodyPlan,
  type IpaProsodySample,
  type IpaSandhiMode,
  type IpaScheduledItem,
  type IpaSegmentCategory,
  type IpaSegmentModifiers,
  type IpaStructuredInput,
  type IpaSyllableProsodySpan,
  type IpaVowelAcousticTarget,
  type NormalizedToneSpec,
  type ParsedIpaPauseToken,
  type ParsedIpaSegment,
  type ParsedIpaSyllableToken,
  type ParsedIpaToken,
  type ToneDiacriticMode,
  type ToneNumberMode,
} from './frontends/ipa.js';

export type {
  MandarinPresetGroup,
  MandarinPresetItem,
} from './presets/mandarin.js';
export type {
  JapanesePresetGroup,
  JapanesePresetItem,
} from './presets/japanese.js';
export type {
  EnglishPresetGroup,
  EnglishPresetItem,
} from './presets/english.js';
export type {
  IpaPresetGroup,
  IpaPresetItem,
} from './presets/ipa.js';

export type PhoneticsLanguage = 'zh' | 'ja' | 'en' | 'ipa';

export type MultilingualGroundTruth =
  | MandarinGroundTruth
  | JapaneseGroundTruth
  | EnglishGroundTruth
  | IpaGroundTruth;

export interface MultilingualCompileOverrides
  extends MandarinCompileOverrides,
    JapaneseCompileOverrides,
    EnglishCompileOverrides,
    IpaCompileOverrides {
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
  xsampa?: string;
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
  | IpaInputLike
  | readonly (
      | ParsedPinyinToken
      | ParsedJapaneseToken
      | ParsedEnglishToken
      | ParsedIpaToken
    )[];

export interface CompileMultilingualResult {
  plan: SynthesisPlan;
  groundTruth: MultilingualGroundTruth;
  tokens:
    | ParsedPinyinToken[]
    | ParsedJapaneseToken[]
    | ParsedEnglishToken[]
    | ParsedIpaToken[];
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
    hasLexicalTone?: boolean;
    format?: IpaInputFormat;
  };
}

export interface LanguageFrontendDescriptor<
  TCompileResult =
    | CompileMandarinResult
    | CompileJapaneseResult
    | CompileEnglishResult
    | CompileIpaResult,
  TToken =
    | ParsedPinyinToken
    | ParsedJapaneseToken
    | ParsedEnglishToken
    | ParsedIpaToken,
  TVowelMap =
    | typeof MANDARIN_VOWEL_FORMANTS
    | typeof JAPANESE_VOWEL_FORMANTS
    | typeof ENGLISH_VOWEL_FORMANTS
    | typeof IPA_VOWEL_TABLE_FEMALE,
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
  readonly ipa: LanguageFrontendDescriptor<
    CompileIpaResult,
    ParsedIpaToken,
    typeof IPA_VOWEL_TABLE_FEMALE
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
    ipa: 'ipa',
    xsampa: 'ipa',
    'x-sampa': 'ipa',
    phonetic: 'ipa',
  })
);

const HANZI_RE = /\p{Script=Han}/u;
const PINYIN_DIACRITIC_RE = /[āáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜüńňǹḿ]/i;
const INLINE_PHONETIC_SPAN_RE =
  /(?<![A-Za-z0-9])\/(?![\s/])(?:[^/\r\n]*[^\s/]|[^\s/\r\n])\/(?![A-Za-z0-9])|\[(?![\s\]])(?:[^\]\r\n]*[^\s\]]|[^\s\]\r\n])\]/gu;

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

function isDelimitedPhoneticText(s: string): boolean {
  return (
    (s.startsWith('/') && s.endsWith('/') && s.length >= 2) ||
    (s.startsWith('[') && s.endsWith(']') && s.length >= 2)
  );
}

function isUniversalIpaTextCandidate(s: string): boolean {
  const trimmed = s.trim();
  if (!trimmed) return false;
  // In un-delimited prose, ASCII 'q' and 'y' belong to English/Pinyin/Romaji orthography
  // ("The quick brown fox", "you", "qu1", "kyoto"); inside /.../ or [...] they are IPA [q], [y].
  const probe = isDelimitedPhoneticText(trimmed) ? trimmed : trimmed.replace(/[qyQY]/g, '');
  return Boolean(probe && isUniversalIpaString(probe));
}

function isInlinePhoneticSpanCandidate(span: string): boolean {
  if (span.startsWith('/') && span.endsWith('/')) {
    const inner = span.slice(1, -1).trim();
    if (!inner || /^\d+(?:\.\d+)?$/.test(inner)) return false;
    return (
      isUniversalIpaString(span) ||
      /[θðɹɪʊæʌɜɚɝˈˌɫʃʒːɡɾ]/u.test(inner) ||
      /^[a-zA-Z\sˈˌː.|]+$/.test(inner)
    );
  }
  if (span.startsWith('[') && span.endsWith(']')) {
    const inner = span.slice(1, -1).trim();
    if (!inner || /^[0-9+\-=:.,\s]+$/.test(inner) || /^[A-Z0-9_-]+$/.test(inner)) return false;
    return isUniversalIpaString(span) || /[θðɹɪʊæʌɜɚɝˈˌɫʃʒːɡɾ]/u.test(inner);
  }
  return false;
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
    ipa: Object.freeze({
      lang: 'ipa' as const,
      name: '国际音标',
      shortLabel: 'IPA',
      compileUtterance: compileIpaUtterance,
      parseSequence: parseIpaSequence,
      vowelFormants: IPA_VOWEL_TABLE_FEMALE,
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

  if (Array.isArray(input)) {
    const firstSyl = input.find(
      (tk) => tk && typeof tk === 'object' && (tk as { kind?: string }).kind === 'syllable'
    ) as Record<string, unknown> | undefined;
    if (firstSyl && typeof firstSyl.nucleus === 'object' && firstSyl.nucleus !== null) {
      return 'ipa';
    }
    if (firstSyl && typeof firstSyl.arpabet === 'string') return 'en';
    if (firstSyl && typeof firstSyl.kana === 'string') return 'ja';
    return 'zh';
  }

  if (input && typeof input === 'object') {
    const rec = input as Record<string, unknown>;
    if (typeof rec.lang === 'string') {
      const objNorm = normalizeLanguageCode(rec.lang);
      if (objNorm) return objNorm;
    }
    if (typeof rec.xsampa === 'string' && rec.xsampa.trim().length > 0) {
      return 'ipa';
    }
    if ((rec.kana || rec.romaji) && !rec.pinyin) return 'ja';
    if (rec.arpabet && !rec.pinyin && !rec.kana) return 'en';
    if (rec.ipa && !rec.pinyin && !rec.kana) {
      return isUniversalIpaString(String(rec.ipa)) ? 'ipa' : 'en';
    }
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
            rec?.xsampa ||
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
  if (isUniversalIpaTextCandidate(trimmed)) {
    return 'ipa';
  }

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

export interface CodeSwitchSpan {
  lang: PhoneticsLanguage;
  text: string;
  pauseAfterSec: number;
}

const KANA_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FFー]/;

function isAllExplicitMandarinPinyinChunk(chunk: string): boolean {
  const words = chunk.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  for (const rawW of words) {
    const cleaned = rawW.replace(
      /^[^A-Za-z0-9:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ]+|[^A-Za-z0-9:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ]+$/g,
      ''
    );
    if (!cleaned) return false;
    if (/^[A-Z]{2,}$/.test(cleaned)) return false;
    if (PINYIN_DIACRITIC_RE.test(cleaned)) continue;
    const m = cleaned.toLowerCase().match(/^([a-z:]+)([1-5])$/);
    if (!m || !isValidMandarinPinyinBase(m[1]!)) return false;
  }
  return true;
}

function shouldSegmentAsMixedString(rawText: string): boolean {
  const s = rawText.trim();
  if (!s) return false;

  const inlineSpans: string[] = [];
  const textWithoutPhoneticSpans = s.replace(INLINE_PHONETIC_SPAN_RE, (m) => {
    if (isInlinePhoneticSpanCandidate(m)) {
      inlineSpans.push(m);
      return ' ';
    }
    return m;
  });

  const outsideHasContent = /[\p{Script=Han}\u3040-\u309F\u30A0-\u30FFーA-Za-z]/u.test(
    textWithoutPhoneticSpans
  );
  if (inlineSpans.length > 0 && outsideHasContent) {
    return true;
  }
  if (/^[/[].*[/\]]$/.test(s) && !outsideHasContent) {
    return false;
  }

  const hasKana = KANA_CHAR_RE.test(textWithoutPhoneticSpans);
  const hasHan = HANZI_RE.test(textWithoutPhoneticSpans);
  const hasLatin = /[A-Za-z]/.test(textWithoutPhoneticSpans);

  if (hasKana && hasLatin) return true;

  if (hasHan && hasKana) {
    const clauses = textWithoutPhoneticSpans
      .split(/[,，、;；|。?!？！\n]+|\.(?=\s|$)/)
      .filter((c) => c.trim().length > 0);
    if (clauses.length >= 2) {
      const someJa = clauses.some((c) => KANA_CHAR_RE.test(c));
      const somePureHan = clauses.some((c) => HANZI_RE.test(c) && !KANA_CHAR_RE.test(c));
      if (someJa && somePureHan) return true;
    }
  }

  if (hasHan && !hasKana && hasLatin) {
    const latinChunks =
      textWithoutPhoneticSpans.match(
        /[A-Za-z][A-Za-z0-9'+#.-]*(?:\s+[A-Za-z][A-Za-z0-9'+#.-]*)*/g
      ) || [];
    for (const lc of latinChunks) {
      if (!isAllExplicitMandarinPinyinChunk(lc)) return true;
    }
  }

  return false;
}

function getMixedPunctPauseSec(punct: string): number {
  if (/[.。!！?？\n]/.test(punct)) return 0.340;
  if (/[;；]/.test(punct)) return 0.275;
  if (/[，、]/.test(punct)) return 0.250;
  return 0.230;
}

export function segmentCodeSwitchedUtterance(rawText: string): CodeSwitchSpan[] {
  const s = rawText.trim();
  const savedPhoneticSpans: Array<{ lang: 'ipa' | 'en'; text: string }> = [];
  const protectedText = s.replace(INLINE_PHONETIC_SPAN_RE, (m) => {
    if (!isInlinePhoneticSpanCandidate(m)) return m;
    const spanLang: 'ipa' | 'en' = isUniversalIpaString(m) ? 'ipa' : 'en';
    const idx = savedPhoneticSpans.length;
    savedPhoneticSpans.push({ lang: spanLang, text: m });
    return ` \uE000PHON${idx}\uE001 `;
  });

  const rawPieces = protectedText.split(/([,，、;；|。?!？！\n]+|\.(?=\s|$))/);
  const clauses: Array<{ body: string; punct: string }> = [];

  for (let i = 0; i < rawPieces.length; i++) {
    const piece = rawPieces[i]!;
    if (!piece || !piece.trim()) continue;
    if (/^([,，、;；|。?!？！\n]+|\.)$/.test(piece.trim())) {
      if (clauses.length > 0) {
        clauses[clauses.length - 1]!.punct += piece.trim();
      }
      continue;
    }
    clauses.push({ body: piece.trim(), punct: '' });
  }

  const spans: CodeSwitchSpan[] = [];
  const tokenRegex =
    /\uE000PHON\d+\uE001|(?:[\u3040-\u309F\u30A0-\u30FFー]+|\p{Script=Han}+(?=[\u3040-\u309F\u30A0-\u30FFー]))+(?:\p{Script=Han}+)?|\d+(?:\.\d+)?\s*[%％]|\p{Script=Han}+|[A-Za-z][A-Za-z0-9'+#.-]*(?:\s+[A-Za-z][A-Za-z0-9'+#.-]*)*|\d+(?:\.\d+)?/gu;

  for (let cIdx = 0; cIdx < clauses.length; cIdx++) {
    const { body, punct } = clauses[cIdx]!;
    const matches = Array.from(body.matchAll(tokenRegex)).map((m) => m[0].trim()).filter(Boolean);
    if (matches.length === 0) continue;

    const clauseChunks: Array<{ lang: PhoneticsLanguage; text: string }> = [];

    for (let mIdx = 0; mIdx < matches.length; mIdx++) {
      const tok = matches[mIdx]!;
      const phonMatch = tok.match(/^\uE000PHON(\d+)\uE001$/);
      if (phonMatch) {
        const saved = savedPhoneticSpans[Number(phonMatch[1]!)];
        if (saved) {
          clauseChunks.push({ lang: saved.lang, text: saved.text });
        }
        continue;
      }

      const prevLang: PhoneticsLanguage | null =
        clauseChunks.length > 0
          ? clauseChunks[clauseChunks.length - 1]!.lang
          : spans.length > 0
            ? spans[spans.length - 1]!.lang
            : null;

      if (KANA_CHAR_RE.test(tok)) {
        let jaText = tok;
        if (
          clauseChunks.length > 0 &&
          clauseChunks[clauseChunks.length - 1]!.lang === 'en' &&
          /^は(?=[\u30A0-\u30FF\p{Script=Han}]|$|\s)/u.test(jaText)
        ) {
          jaText = 'わ' + jaText.slice(1);
        }
        clauseChunks.push({ lang: 'ja', text: jaText });
        continue;
      }

      if (/^\d+(?:\.\d+)?\s*[%％]$/.test(tok)) {
        const numVal = tok.replace(/\s*[%％]$/, '');
        let numLang: PhoneticsLanguage = prevLang && prevLang !== 'ipa' ? prevLang : 'en';
        if ((!prevLang || prevLang === 'ipa') && mIdx + 1 < matches.length) {
          const nextTok = matches[mIdx + 1]!;
          if (KANA_CHAR_RE.test(nextTok)) numLang = 'ja';
          else if (HANZI_RE.test(nextTok)) numLang = 'zh';
        }
        if (numLang === 'zh') {
          clauseChunks.push({
            lang: 'zh',
            text: numVal === '100' ? '百分之百' : `百分之${numVal}`,
          });
        } else {
          clauseChunks.push({ lang: numLang, text: `${numVal}%` });
        }
        continue;
      }

      if (/^\d+(?:\.\d+)?$/.test(tok)) {
        let numLang: PhoneticsLanguage = prevLang && prevLang !== 'ipa' ? prevLang : 'zh';
        if (mIdx + 1 < matches.length) {
          const nextTok = matches[mIdx + 1]!;
          if (KANA_CHAR_RE.test(nextTok)) numLang = 'ja';
          else if (HANZI_RE.test(nextTok)) numLang = 'zh';
          else if (/[A-Za-z]/.test(nextTok)) numLang = 'en';
        }
        clauseChunks.push({ lang: numLang, text: tok });
        continue;
      }

      if (HANZI_RE.test(tok)) {
        const clauseHasKana = KANA_CHAR_RE.test(body);
        const nextIsKana = mIdx + 1 < matches.length && KANA_CHAR_RE.test(matches[mIdx + 1]!);
        if (clauseHasKana && (prevLang === 'ja' || nextIsKana)) {
          clauseChunks.push({ lang: 'ja', text: tok });
        } else {
          clauseChunks.push({ lang: 'zh', text: tok });
        }
        continue;
      }

      if (isAllExplicitMandarinPinyinChunk(tok)) {
        clauseChunks.push({ lang: 'zh', text: tok });
      } else {
        clauseChunks.push({ lang: 'en', text: tok });
      }
    }

    const mergedClause: Array<{ lang: PhoneticsLanguage; text: string }> = [];
    for (const ch of clauseChunks) {
      if (mergedClause.length > 0 && mergedClause[mergedClause.length - 1]!.lang === ch.lang) {
        const prev = mergedClause[mergedClause.length - 1]!;
        if (ch.lang === 'ipa') {
          const cleanPrev = prev.text.replace(/^[/[]+|[/\]]+$/g, '').trim();
          const cleanNext = ch.text.replace(/^[/[]+|[/\]]+$/g, '').trim();
          prev.text = `/${cleanPrev} | ${cleanNext}/`;
        } else {
          const sep =
            ch.lang === 'en' ||
            /[A-Za-z0-9%％]$/.test(prev.text) ||
            /^[A-Za-z0-9]/.test(ch.text)
              ? ' '
              : '';
          prev.text = `${prev.text}${sep}${ch.text}`;
        }
      } else {
        mergedClause.push({ ...ch });
      }
    }

    if (mergedClause.length === 0) continue;

    if (/[?？]/.test(punct)) {
      const lastChunk = mergedClause[mergedClause.length - 1]!;
      if (lastChunk.lang === 'ipa') {
        const cleanIpa = lastChunk.text.replace(/^[/[]+|[/\]]+$/g, '').trim();
        lastChunk.text = `/${cleanIpa} ?/`;
      } else {
        lastChunk.text += lastChunk.lang === 'en' ? '?' : '？';
      }
    }

    const isLastClause = cIdx === clauses.length - 1;
    for (let k = 0; k < mergedClause.length; k++) {
      const isClauseEnd = k === mergedClause.length - 1;
      spans.push({
        lang: mergedClause[k]!.lang,
        text: mergedClause[k]!.text,
        pauseAfterSec: isClauseEnd && !isLastClause ? getMixedPunctPauseSec(punct) : 0.022,
      });
    }
  }

  return spans;
}

function clampNum(v: number, lo: number, hi: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

function compileMixedLanguageUtterance(
  spans: readonly CodeSwitchSpan[],
  overrides: MultilingualCompileOverrides
): CompileMultilingualResult {
  const profile = resolveVoiceProfile(overrides.voice);
  const voice = profile.id;
  const gender = profile.gender;
  const userF0Scale = clampNum(overrides.f0Scale ?? 1.0, 0.7, 1.4, 1.0);
  const vtScale = clampNum(overrides.vtScale ?? 1.0, 0.82, 1.18, 1.0);
  const speed = clampNum(overrides.speed ?? 1.0, 0.5, 2.5, 1.0);
  const baseSeed = typeof overrides.seed === 'number' && Number.isFinite(overrides.seed)
    ? overrides.seed | 0
    : 20260601;

  // Unified vocal-tract & speaker pitch reference across zh / ja / en / ipa
  const unifiedBaseF0 = gender === 'male' ? 128.0 : 222.0;
  const unifiedF0Ref = unifiedBaseF0 * profile.f0Scale * userF0Scale;
  const unifiedPlanVtScale =
    voice === 'female' || voice === 'male'
      ? vtScale
      : clampNum(vtScale / profile.highFormantScale, 0.76, 1.28, vtScale);

  const langBaseF0Map: Record<PhoneticsLanguage, number> = {
    zh: gender === 'male' ? 136.0 : 232.0,
    ja: gender === 'male' ? 128.0 : 220.0,
    en: gender === 'male' ? 122.0 : 212.0,
    ipa: gender === 'male' ? 132.0 : 225.0,
  };

  const compiledSpans: Array<{
    span: CodeSwitchSpan;
    res: CompileMultilingualResult;
    trimStart: number;
    trimEnd: number;
  }> = [];

  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i]!;
    const fe = LANGUAGE_FRONTENDS[sp.lang];
    const spanF0Scale = clampNum(
      userF0Scale * (unifiedBaseF0 / langBaseF0Map[sp.lang]),
      0.7,
      1.4,
      userF0Scale
    );
    const spanOverrides: Record<string, unknown> = {
      ...overrides,
      lang: sp.lang,
      voice,
      f0Scale: spanF0Scale,
      vtScale,
      speed,
      seed: baseSeed + i * 7919,
    };
    if (sp.lang === 'ipa' && overrides.f0 === undefined) {
      spanOverrides.f0 = unifiedF0Ref;
    }
    const res = fe.compileUtterance(sp.text, spanOverrides) as CompileMultilingualResult;
    const phones = res.groundTruth.phones;
    const activePhones = phones.filter((p) => p.role !== 'silence' && p.text !== '');
    if (activePhones.length === 0) continue;

    const firstPhoneMin = activePhones[0]!.xmin;
    const firstStopMin =
      res.plan.stopClosures.length > 0 ? res.plan.stopClosures[0]!.start : Infinity;
    const firstConsMin =
      res.plan.consonants.length > 0 ? Number(res.plan.consonants[0]!.start ?? Infinity) : Infinity;
    const rawActiveStart = Math.max(0.0, Math.min(firstPhoneMin, firstStopMin, firstConsMin));

    const lastPhoneMax = activePhones[activePhones.length - 1]!.xmax;
    const lastStopMax =
      res.plan.stopClosures.length > 0
        ? res.plan.stopClosures[res.plan.stopClosures.length - 1]!.end
        : 0.0;
    const lastConsMax =
      res.plan.consonants.length > 0
        ? Number(res.plan.consonants[res.plan.consonants.length - 1]!.end ?? 0.0)
        : 0.0;
    const rawActiveEnd = Math.min(
      res.plan.duration,
      Math.max(lastPhoneMax, lastStopMax, lastConsMax)
    );

    compiledSpans.push({
      span: sp,
      res,
      trimStart: rawActiveStart,
      trimEnd: Math.max(rawActiveStart + 0.010, rawActiveEnd),
    });
  }

  if (compiledSpans.length === 0) {
    return LANGUAGE_FRONTENDS.zh.compileUtterance('', overrides) as CompileMultilingualResult;
  }
  if (compiledSpans.length === 1) {
    return compiledSpans[0]!.res;
  }

  const leadSil = 0.075 / speed;
  const tailSil = 0.115 / speed;
  let outCursor = leadSil;

  const allKnots: SynthesisKnot[] = [];
  const allLandmarks: number[] = [];
  const allStopClosures: Array<{ start: number; end: number }> = [];
  const allConsonants: Array<Record<string, unknown>> = [];
  const rawPhones: GroundTruthPhone[] = [
    { xmin: 0.0, xmax: leadSil, text: '', role: 'silence' },
  ];
  const activeSyllables: GroundTruthSyllable[] = [];
  const allEvents: GroundTruthEvent[] = [];
  const allGuideSegments: TargetGuideSegment[] = [];
  const allTokens: any[] = [];

  const getFormantsFromKnot = (k: SynthesisKnot | undefined): [number, number, number, number] => [
    Number(k?.f1 ?? (gender === 'male' ? 440 : 500)),
    Number(k?.f2 ?? (gender === 'male' ? 1320 : 1520)),
    Number(k?.f3 ?? (gender === 'male' ? 2380 : 2720)),
    Number(k?.f4 ?? (gender === 'male' ? 3420 : 3920)),
  ];

  const getSpanFirstVoicedF0 = (item: (typeof compiledSpans)[number]): number => {
    const active = item.res.plan.knots.filter(
      (k) => k.t >= item.trimStart - 0.003 && k.t <= item.trimEnd + 0.004
    );
    const voiced =
      active.find((k) => Number(k.av ?? 0) > 0.08 && Number.isFinite(Number(k.f0))) ||
      item.res.plan.knots.find(
        (k) => k.t >= item.trimStart && Number(k.av ?? 0) > 0.08 && Number.isFinite(Number(k.f0))
      ) ||
      active[0];
    const f0Val = Number(voiced?.f0);
    return Number.isFinite(f0Val) && f0Val > 40 ? f0Val : unifiedF0Ref;
  };

  const getSpanLastVoicedF0 = (spanKnots: readonly SynthesisKnot[]): number => {
    for (let kIdx = spanKnots.length - 1; kIdx >= 0; kIdx--) {
      const k = spanKnots[kIdx]!;
      const f0Val = Number(k.f0);
      if (Number(k.av ?? 0) > 0.08 && Number.isFinite(f0Val) && f0Val > 40) {
        return f0Val;
      }
    }
    const fallback = Number(spanKnots[spanKnots.length - 1]?.f0);
    return Number.isFinite(fallback) && fallback > 40 ? fallback : unifiedF0Ref * 0.92;
  };

  const firstEntryKnot =
    compiledSpans[0]!.res.plan.knots.find((k) => k.t >= compiledSpans[0]!.trimStart) ||
    compiledSpans[0]!.res.plan.knots[0];
  const firstEntryF0 = getSpanFirstVoicedF0(compiledSpans[0]!);
  const initForm = getFormantsFromKnot(firstEntryKnot);
  allKnots.push({
    t: 0.0,
    f0: firstEntryF0,
    av: 0.0,
    ah: 0.0,
    rd: 1.24,
    wNas: 0.0,
    wLat: 0.0,
    voicedStop: 0.0,
    f1: initForm[0],
    f2: initForm[1],
    f3: initForm[2],
    f4: initForm[3],
  });

  let lastExitForm: [number, number, number, number] = initForm;

  for (let i = 0; i < compiledSpans.length; i++) {
    const curItem = compiledSpans[i]!;
    const { span, res, trimStart, trimEnd } = curItem;
    const spanDur = trimEnd - trimStart;
    const outStart = outCursor;
    const outEnd = outStart + spanDur;
    const shift = outStart - trimStart;

    allTokens.push(...(res.tokens as any[]));

    const spanKnots = res.plan.knots.filter(
      (k) => k.t >= trimStart - 0.003 && k.t <= trimEnd + 0.004
    );
    const entryVoicedF0 = getSpanFirstVoicedF0(curItem);
    const exitVoicedF0 = getSpanLastVoicedF0(spanKnots);
    const entryForm = getFormantsFromKnot(spanKnots[0] || res.plan.knots[0]);
    const exitForm = getFormantsFromKnot(
      spanKnots[spanKnots.length - 1] || res.plan.knots[res.plan.knots.length - 1]
    );

    allKnots.push({
      t: Math.max(0.001, outStart - 0.002),
      f0: entryVoicedF0,
      av: 0.0,
      ah: 0.0,
      rd: 1.22,
      wNas: 0.0,
      wLat: 0.0,
      voicedStop: 0.0,
      f1: entryForm[0],
      f2: entryForm[1],
      f3: entryForm[2],
      f4: entryForm[3],
    });

    for (const k of spanKnots) {
      const tMapped = Math.max(outStart, Math.min(outEnd, k.t + shift));
      const patchedF0 = k.t < trimStart && Number(k.av ?? 0) === 0 ? entryVoicedF0 : k.f0;
      allKnots.push({ ...k, t: tMapped, f0: patchedF0 });
    }

    allKnots.push({
      t: outEnd + 0.002,
      f0: exitVoicedF0 * 0.98,
      av: 0.0,
      ah: 0.0,
      rd: 1.32,
      wNas: 0.0,
      wLat: 0.0,
      voicedStop: 0.0,
      f1: exitForm[0],
      f2: exitForm[1],
      f3: exitForm[2],
      f4: exitForm[3],
    });
    lastExitForm = exitForm;

    for (const lm of res.plan.landmarks) {
      if (lm >= trimStart - 1e-4 && lm <= trimEnd + 1e-4) {
        allLandmarks.push(Math.max(outStart, Math.min(outEnd, lm + shift)));
      }
    }

    for (const sc of res.plan.stopClosures) {
      const s0 = Math.max(trimStart, sc.start);
      const s1 = Math.min(trimEnd, sc.end);
      if (s1 - s0 > 1e-4) {
        allStopClosures.push({ start: s0 + shift, end: s1 + shift });
      }
    }

    for (const c of res.plan.consonants) {
      const cStart = Number(c.start ?? 0);
      const cEnd = Number(c.end ?? 0);
      const s0 = Math.max(trimStart, cStart);
      const s1 = Math.min(trimEnd + 0.006, cEnd);
      if (s1 - s0 > 1e-4) {
        allConsonants.push({ ...c, start: s0 + shift, end: s1 + shift });
      }
    }

    const spanAudiblePhones: GroundTruthPhone[] = [];
    for (const ph of res.groundTruth.phones) {
      const p0 = Math.max(trimStart, ph.xmin);
      const p1 = Math.min(trimEnd, ph.xmax);
      if (p1 - p0 > 1e-5) {
        const shiftedPhone: GroundTruthPhone = {
          ...ph,
          xmin: p0 + shift,
          xmax: p1 + shift,
        };
        rawPhones.push(shiftedPhone);
        if (shiftedPhone.role !== 'silence' && shiftedPhone.text !== '') {
          spanAudiblePhones.push(shiftedPhone);
        }
      }
    }

    for (const sy of res.groundTruth.syllables as GroundTruthSyllable[]) {
      const isPauseSyl = !sy.text && !sy.pinyin && !(sy as any).phonetic && !(sy as any).kana;
      if (isPauseSyl) continue;
      const s0 = Math.max(trimStart, sy.xmin);
      const s1 = Math.min(trimEnd, sy.xmax);
      if (s1 - s0 > 1e-4) {
        activeSyllables.push({
          ...sy,
          xmin: s0 + shift,
          xmax: s1 + shift,
        });
      }
    }

    for (const ev of res.groundTruth.events) {
      if (ev.t >= trimStart - 1e-4 && ev.t <= trimEnd + 1e-4) {
        allEvents.push({
          ...ev,
          t: Math.max(outStart, Math.min(outEnd, ev.t + shift)),
        });
      }
    }

    if (
      res.groundTruth.targetGuide?.segments &&
      res.groundTruth.targetGuide.segments.length === spanAudiblePhones.length
    ) {
      for (const seg of res.groundTruth.targetGuide.segments) {
        allGuideSegments.push({ ...seg });
      }
    } else {
      for (const ph of spanAudiblePhones) {
        allGuideSegments.push({
          label: ph.text,
          pinyinPart: ph.text,
          role: ph.role,
          hint: `${span.lang.toUpperCase()} 音段 [${ph.text}]`,
        });
      }
    }

    outCursor = outEnd;
    if (i < compiledSpans.length - 1) {
      const gapDur = span.pauseAfterSec / speed;
      const nextOut = outCursor + gapDur;
      rawPhones.push({
        xmin: outCursor,
        xmax: nextOut,
        text: '',
        role: 'silence',
      });
      const nextItem = compiledSpans[i + 1]!;
      const nextEntryVoicedF0 = getSpanFirstVoicedF0(nextItem);
      const nextFirstKnot =
        nextItem.res.plan.knots.find((k) => k.t >= nextItem.trimStart) ||
        nextItem.res.plan.knots[0];
      const nextForm = getFormantsFromKnot(nextFirstKnot);
      if (gapDur > 0.060) {
        const tMid = outCursor + gapDur * 0.45;
        const tPre = Math.max(tMid + 0.008, nextOut - Math.min(0.032, gapDur * 0.32));
        allKnots.push({
          t: tMid,
          f0: nextEntryVoicedF0,
          av: 0.0,
          ah: 0.0,
          rd: 1.24,
          wNas: 0.0,
          wLat: 0.0,
          voicedStop: 0.0,
          f1: 0.5 * (exitForm[0] + nextForm[0]),
          f2: 0.5 * (exitForm[1] + nextForm[1]),
          f3: 0.5 * (exitForm[2] + nextForm[2]),
          f4: 0.5 * (exitForm[3] + nextForm[3]),
        });
        if (tPre < nextOut - 0.004) {
          allKnots.push({
            t: tPre,
            f0: nextEntryVoicedF0,
            av: 0.0,
            ah: 0.0,
            rd: 1.22,
            wNas: 0.0,
            wLat: 0.0,
            voicedStop: 0.0,
            f1: 0.2 * exitForm[0] + 0.8 * nextForm[0],
            f2: 0.2 * exitForm[1] + 0.8 * nextForm[1],
            f3: 0.2 * exitForm[2] + 0.8 * nextForm[2],
            f4: 0.2 * exitForm[3] + 0.8 * nextForm[3],
          });
        }
      } else if (gapDur > 0.012) {
        allKnots.push({
          t: outCursor + gapDur * 0.55,
          f0: nextEntryVoicedF0,
          av: 0.0,
          ah: 0.0,
          rd: 1.22,
          wNas: 0.0,
          wLat: 0.0,
          voicedStop: 0.0,
          f1: 0.35 * exitForm[0] + 0.65 * nextForm[0],
          f2: 0.35 * exitForm[1] + 0.65 * nextForm[1],
          f3: 0.35 * exitForm[2] + 0.65 * nextForm[2],
          f4: 0.35 * exitForm[3] + 0.65 * nextForm[3],
        });
      }
      outCursor = nextOut;
    }
  }

  const totalDuration = outCursor + tailSil;
  rawPhones.push({
    xmin: outCursor,
    xmax: totalDuration,
    text: '',
    role: 'silence',
  });
  allKnots.push({
    t: totalDuration,
    f0: unifiedF0Ref * 0.88,
    av: 0.0,
    ah: 0.0,
    rd: 1.42,
    wNas: 0.0,
    wLat: 0.0,
    voicedStop: 0.0,
    f1: lastExitForm[0],
    f2: lastExitForm[1],
    f3: lastExitForm[2],
    f4: lastExitForm[3],
  });

  allKnots.sort((a, b) => a.t - b.t);
  allLandmarks.sort((a, b) => a - b);
  allEvents.sort((a, b) => a.t - b.t);

  const mergedPhones: GroundTruthPhone[] = [];
  for (const ph of rawPhones) {
    const isSil = ph.role === 'silence' || ph.text === '';
    if (mergedPhones.length === 0) {
      mergedPhones.push({ ...ph, xmin: 0.0 });
      continue;
    }
    const prev = mergedPhones[mergedPhones.length - 1]!;
    const prevIsSil = prev.role === 'silence' || prev.text === '';
    if (isSil && prevIsSil) {
      prev.xmax = Math.max(prev.xmax, ph.xmax);
    } else {
      const xmin = prev.xmax;
      if (ph.xmax > xmin + 1e-5) {
        mergedPhones.push({ ...ph, xmin });
      }
    }
  }
  if (mergedPhones.length > 0) {
    mergedPhones[mergedPhones.length - 1]!.xmax = totalDuration;
  }

  activeSyllables.sort((a, b) => a.xmin - b.xmin);
  const fullSyllables: GroundTruthSyllable[] = [];
  let sCur = 0.0;
  for (const sy of activeSyllables) {
    if (sy.xmin > sCur + 1e-4) {
      fullSyllables.push({
        xmin: sCur,
        xmax: sy.xmin,
        text: '',
        pinyin: '',
        tone: 0,
      });
    }
    const xmin =
      fullSyllables.length > 0 ? fullSyllables[fullSyllables.length - 1]!.xmax : sy.xmin;
    if (sy.xmax > xmin + 1e-4) {
      fullSyllables.push({ ...sy, xmin });
      sCur = sy.xmax;
    }
  }
  if (totalDuration > sCur + 1e-4) {
    fullSyllables.push({
      xmin: sCur,
      xmax: totalDuration,
      text: '',
      pinyin: '',
      tone: 0,
    });
  }
  if (fullSyllables.length > 0) {
    fullSyllables[fullSyllables.length - 1]!.xmax = totalDuration;
  }

  let boundaryCount = 0;
  let lastBnd = -1;
  for (let i = 0; i < mergedPhones.length - 1; i++) {
    const t = mergedPhones[i]!.xmax;
    if (t <= 0.002 || t >= totalDuration - 0.002) continue;
    if (lastBnd >= 0 && t - lastBnd <= 0.001) continue;
    boundaryCount++;
    lastBnd = t;
  }

  const reindexedGuideSegments: TargetGuideSegment[] = allGuideSegments.map((seg) => ({
    ...seg,
  }));

  const targetGuide: TargetGuide = {
    segments: reindexedGuideSegments,
    segmentCount: reindexedGuideSegments.length,
    boundaryCount,
    summary: `本题目标：切出 ${reindexedGuideSegments.length} 个音段（共 ${boundaryCount} 条边界），静音与闭塞留空`,
    ruleSummary: '多语种混合句统一声道拼接：静音与清塞音闭塞留空，按音段顺序切出各语段辅音与元音边界',
  };

  const dominantLang = compiledSpans[0]!.span.lang;

  return {
    plan: {
      duration: totalDuration,
      voice,
      f0Ref: unifiedF0Ref,
      vtScale: unifiedPlanVtScale,
      seed: baseSeed,
      noiseFloorDb:
        typeof overrides.noiseFloorDb === 'number' && Number.isFinite(overrides.noiseFloorDb)
          ? overrides.noiseFloorDb
          : null,
      knots: allKnots,
      landmarks: allLandmarks,
      stopClosures: allStopClosures,
      consonants: allConsonants,
    },
    groundTruth: {
      duration: totalDuration,
      syllables: fullSyllables,
      phones: mergedPhones,
      events: allEvents,
      targetGuide,
    },
    tokens: allTokens,
    meta: {
      lang: dominantLang,
      voice,
      f0Ref: unifiedF0Ref,
      vtScale,
      speed,
      syllableCount: activeSyllables.length,
    },
  };
}

export function compileMultilingualUtterance(
  input: MultilingualCompileInput,
  overrides: MultilingualCompileOverrides = {}
): CompileMultilingualResult {
  const reqLang = typeof overrides?.lang === 'string' ? overrides.lang.trim().toLowerCase() : '';
  const recObj =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : null;
  const objLang = typeof recObj?.lang === 'string' ? recObj.lang.trim().toLowerCase() : '';

  if (
    typeof input === 'string' &&
    (!reqLang || reqLang === 'auto' || reqLang === 'mix' || reqLang === 'mixed') &&
    shouldSegmentAsMixedString(input)
  ) {
    const spans = segmentCodeSwitchedUtterance(input);
    const distinctLangs = new Set(spans.map((s) => s.lang));
    if (spans.length >= 2 && distinctLangs.size >= 2) {
      return compileMixedLanguageUtterance(spans, overrides);
    }
  }

  let lang: PhoneticsLanguage = 'zh';
  if (overrides && overrides.lang === 'auto') {
    lang = detectLanguage(input, null);
  } else if (overrides && overrides.lang) {
    lang = normalizeLanguageCode(overrides.lang) || 'zh';
  } else if (recObj) {
    if (typeof recObj.lang === 'string') {
      lang = normalizeLanguageCode(recObj.lang) || 'zh';
    } else if (typeof recObj.xsampa === 'string' && recObj.xsampa.trim().length > 0) {
      lang = 'ipa';
    } else if (typeof recObj.ipa === 'string' && isUniversalIpaString(recObj.ipa)) {
      lang = 'ipa';
    }
  }

  const fe = LANGUAGE_FRONTENDS[lang] || LANGUAGE_FRONTENDS.zh;
  let effectiveOverrides: Record<string, unknown> = { ...overrides };
  if (lang === 'ipa') {
    const isExplicitXsampa =
      reqLang === 'xsampa' ||
      reqLang === 'x-sampa' ||
      (!reqLang && (objLang === 'xsampa' || objLang === 'x-sampa'));
    if (isExplicitXsampa && !effectiveOverrides.format) {
      effectiveOverrides.format = 'xsampa';
    } else if (
      recObj &&
      typeof recObj.xsampa === 'string' &&
      recObj.xsampa.trim().length > 0 &&
      !effectiveOverrides.format
    ) {
      effectiveOverrides.format = 'xsampa';
    }
    if (
      effectiveOverrides.f0 === undefined &&
      typeof overrides.f0Scale === 'number' &&
      Number.isFinite(overrides.f0Scale)
    ) {
      const prof = resolveVoiceProfile(overrides.voice);
      const scale = clampNum(overrides.f0Scale, 0.7, 1.4, 1.0);
      effectiveOverrides.f0 = (prof.gender === 'male' ? 132.0 : 225.0) * prof.f0Scale * scale;
    }
  }

  const result = fe.compileUtterance(input, effectiveOverrides) as CompileMultilingualResult;
  if (result && result.meta && !result.meta.lang) {
    result.meta.lang = lang;
  }
  return result;
}

export {
  SUPPORTED_VOICES,
  VOICE_PROFILES,
  isSupportedVoice,
  resolveVoiceProfile,
  resolveVoiceGender,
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
  DEFAULT_IPA_MODIFIERS,
  IPA_VOWEL_TABLE_FEMALE,
  IPA_CONSONANT_TABLE_FEMALE,
  xsampaToIpa,
  isUniversalIpaString,
  parseIpaSequence,
  chaoLevelToSemitones,
  buildIpaProsodyPlan,
  resolveIpaVowelTarget,
  resolveIpaConsonantSpec,
  compileIpaFromTokens,
  compileIpaUtterance,
};

export type {
  VoiceGender,
  VoiceProfile,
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
  IpaInputFormat,
  ToneDiacriticMode,
  ToneNumberMode,
  ConcaveCircumflexMode,
  IpaSandhiMode,
  IpaSegmentCategory,
  IpaPhonationMode,
  NormalizedToneSpec,
  IpaSegmentModifiers,
  ParsedIpaSegment,
  ParsedIpaSyllableToken,
  IpaBoundaryKind,
  ParsedIpaPauseToken,
  ParsedIpaToken,
  IpaParseOptions,
  IpaStructuredInput,
  IpaInputLike,
  IpaProsodySample,
  IpaSyllableProsodySpan,
  IpaProsodyPlan,
  IpaProsodyOptions,
  IpaScheduledItem,
  IpaFormantQuad,
  IpaVowelAcousticTarget,
  IpaConsonantAcousticSpec,
  IpaCompileOverrides,
  IpaGroundTruth,
  CompileIpaResult,
};
