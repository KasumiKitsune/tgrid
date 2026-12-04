/**
 * klatt-lf-synth — Unified Multilingual Phonetics Frontend Registry (zh / ja / en)
 *
 * Provides clean language routing, script auto-detection, preset/exercise metadata
 * normalization, and unified compilation across Mandarin, Japanese, and English
 * while keeping `dsp.js` 100% language-agnostic.
 */

import {
  compileMandarinUtterance,
  parsePinyinSequence,
  VOWEL_FORMANTS as MANDARIN_VOWEL_FORMANTS,
  MANDARIN_PRESETS,
  PRACTICE_BANK as MANDARIN_PRACTICE_BANK,
} from './frontends/mandarin.js';

import {
  compileJapaneseUtterance,
  parseJapaneseSequence,
  JAPANESE_VOWEL_FORMANTS,
  JAPANESE_PRESETS,
  JAPANESE_PRACTICE_BANK,
} from './frontends/japanese.js';

import {
  compileEnglishUtterance,
  parseEnglishSequence,
  ENGLISH_VOWEL_FORMANTS,
  ENGLISH_PRESETS,
  ENGLISH_PRACTICE_BANK,
} from './frontends/english.js';

const LANG_ALIASES = Object.freeze(
  Object.assign(Object.create(null), {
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
];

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

function isValidMandarinPinyinBase(rawBase) {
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

function normalizePresetGroups(groups) {
  return Object.freeze(
    (groups || []).map((grp) =>
      Object.freeze({
        ...grp,
        group: String(grp.group || ''),
        desc: String(grp.desc ?? grp.description ?? ''),
        description: String(grp.description ?? grp.desc ?? ''),
        items: Object.freeze((grp.items || []).map((item) => Object.freeze({ ...item }))),
      })
    )
  );
}

export const SUPPORTED_LANGUAGES = Object.freeze(['zh', 'ja', 'en']);

export const LANGUAGE_FRONTENDS = Object.freeze(
  Object.assign(Object.create(null), {
    zh: Object.freeze({
      lang: 'zh',
      name: '普通话',
      shortLabel: '普通话',
      compileUtterance: compileMandarinUtterance,
      parseSequence: parsePinyinSequence,
      vowelFormants: MANDARIN_VOWEL_FORMANTS,
      presets: normalizePresetGroups(MANDARIN_PRESETS),
      practiceBank: MANDARIN_PRACTICE_BANK,
    }),
    ja: Object.freeze({
      lang: 'ja',
      name: '日语',
      shortLabel: '日语',
      compileUtterance: compileJapaneseUtterance,
      parseSequence: parseJapaneseSequence,
      vowelFormants: JAPANESE_VOWEL_FORMANTS,
      presets: normalizePresetGroups(JAPANESE_PRESETS),
      practiceBank: JAPANESE_PRACTICE_BANK,
    }),
    en: Object.freeze({
      lang: 'en',
      name: '英语',
      shortLabel: '英语',
      compileUtterance: compileEnglishUtterance,
      parseSequence: parseEnglishSequence,
      vowelFormants: ENGLISH_VOWEL_FORMANTS,
      presets: normalizePresetGroups(ENGLISH_PRESETS),
      practiceBank: ENGLISH_PRACTICE_BANK,
    }),
  })
);

export function normalizeLanguageCode(lang) {
  if (!lang || typeof lang !== 'string') return null;
  const key = lang.trim().toLowerCase();
  return Object.hasOwn(LANG_ALIASES, key) ? LANG_ALIASES[key] : null;
}

export function detectLanguage(input, explicitLang = null) {
  const norm = normalizeLanguageCode(explicitLang);
  if (norm) return norm;

  if (input && typeof input === 'object') {
    if (input.lang) {
      const objNorm = normalizeLanguageCode(input.lang);
      if (objNorm) return objNorm;
    }
    if ((input.kana || input.romaji) && !input.pinyin) return 'ja';
    if ((input.ipa || input.arpabet) && !input.pinyin && !input.kana) return 'en';
  }

  const text =
    typeof input === 'string'
      ? input
      : String(
          input?.text ||
            input?.ipa ||
            input?.arpabet ||
            input?.kana ||
            input?.romaji ||
            input?.pinyin ||
            input?.input ||
            ''
        );

  // Hiragana, Katakana, or Chōonpu -> Japanese
  if (/[\u3040-\u309F\u30A0-\u30FFー]/.test(text)) return 'ja';

  // Pure Hanzi without Kana -> Mandarin
  if (HANZI_RE.test(text)) return 'zh';

  // IPA slashes (without Mandarin tone digits) or distinctive English IPA / ARPAbet tokens -> English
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

  // Pinyin tone diacritics -> Mandarin
  if (PINYIN_DIACRITIC_RE.test(trimmed)) return 'zh';

  // Distinguish tone-numbered Mandarin Pinyin vs. English Latin text
  const latinWords = trimmed.match(/[a-zA-Z]+(?::)?[0-5]?/g);
  if (latinWords && latinWords.length > 0) {
    let toneMarkedPinyinCount = 0;
    let nonPinyinCount = 0;
    let commonEnglishCount = 0;

    for (const tok of latinWords) {
      const lower = tok.toLowerCase();
      const toneMatch = lower.match(/^([a-z:]+)([1-5])$/);
      if (toneMatch) {
        if (isValidMandarinPinyinBase(toneMatch[1])) {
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

export function getLanguageFrontend(lang = 'zh') {
  const code = normalizeLanguageCode(lang) || 'zh';
  return LANGUAGE_FRONTENDS[code];
}

export function extractPresetInput(item, lang = null) {
  if (typeof item === 'string') return item.trim();
  if (!item || typeof item !== 'object') return '';
  if (typeof item.input === 'string' && item.input.trim()) {
    return item.input.trim();
  }

  const code = normalizeLanguageCode(lang) || normalizeLanguageCode(item.lang);
  if (code === 'zh') {
    return String(item.pinyin || item.text || '').trim();
  }
  if (code === 'ja') {
    return String(item.kana || item.romaji || item.text || '').trim();
  }
  if (code === 'en') {
    const rawText = typeof item.text === 'string' ? item.text.trim() : '';
    if (rawText && !/[\u4e00-\u9fff\u3040-\u30ff]/.test(rawText)) {
      return rawText;
    }
    return String(item.ipa || item.arpabet || rawText || '').trim();
  }

  return String(
    item.pinyin || item.kana || item.romaji || item.ipa || item.arpabet || item.text || ''
  ).trim();
}

function formatMandarinSub(pinyinStr) {
  const raw = String(pinyinStr || '').trim();
  if (!raw) return '';
  const toks = parsePinyinSequence(raw);
  const parts = [];
  for (const tk of toks) {
    if (tk.kind === 'pause') {
      parts.push('/');
    } else if (tk.marked) {
      parts.push(tk.marked);
    }
  }
  return parts.join(' ') || raw;
}

function formatEnglishIpaSub(textStr) {
  const raw = String(textStr || '').trim();
  if (!raw) return '';
  const toks = parseEnglishSequence(raw);
  if (!toks || toks.length === 0) return '';
  const parts = [];
  let curWord = '';
  let lastWordKey = null;
  const flushWord = () => {
    if (curWord) {
      parts.push(curWord);
      curWord = '';
    }
    lastWordKey = null;
  };

  for (const tk of toks) {
    if (tk.kind === 'pause') {
      flushWord();
      parts.push('/');
      continue;
    }
    const wKey = `${tk.word || ''}:${tk.wordSylCount || 1}`;
    const isNewWord = tk.wordInitial || tk.syllableIndex === 0 || wKey !== lastWordKey;
    if (isNewWord && curWord) {
      parts.push(curWord);
      curWord = '';
    }
    curWord += tk.ipa || '';
    lastWordKey = wKey;
  }
  flushWord();
  const body = parts.join(' ').trim();
  return body ? `/${body}/` : '';
}

export function extractPresetDisplaySub(item, lang = null) {
  if (!item || typeof item !== 'object') return '';

  const code =
    normalizeLanguageCode(lang) ||
    normalizeLanguageCode(item.lang) ||
    (item.pinyin ? 'zh' : item.kana || item.romaji ? 'ja' : item.ipa || item.arpabet ? 'en' : 'zh');

  if (code === 'zh') {
    const py = String(item.pinyin || item.input || '').trim();
    return formatMandarinSub(py);
  }
  if (code === 'ja') {
    return String(item.romaji || item.kana || item.input || '').trim();
  }
  if (code === 'en') {
    if (typeof item.ipa === 'string' && item.ipa.trim()) return item.ipa.trim();
    if (typeof item.arpabet === 'string' && item.arpabet.trim()) return item.arpabet.trim();
    return formatEnglishIpaSub(item.text || item.input || '');
  }
  return '';
}

export function compileMultilingualUtterance(input, overrides = {}) {
  let lang = 'zh';
  if (overrides && overrides.lang === 'auto') {
    lang = detectLanguage(input, null);
  } else if (overrides && overrides.lang) {
    lang = normalizeLanguageCode(overrides.lang) || 'zh';
  } else if (input && typeof input === 'object' && input.lang) {
    lang = normalizeLanguageCode(input.lang) || 'zh';
  }

  const fe = LANGUAGE_FRONTENDS[lang] || LANGUAGE_FRONTENDS.zh;
  const result = fe.compileUtterance(input, overrides);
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
  MANDARIN_NEUTRAL_TONE_WORDS,
  MANDARIN_PRESETS,
  MANDARIN_PRACTICE_BANK,
  MANDARIN_VOWEL_FORMANTS,
  MANDARIN_CONSONANT_SPECS_FEMALE,
} from './frontends/mandarin.js';

export {
  compileJapaneseUtterance,
  parseJapaneseSequence,
  JAPANESE_PRESETS,
  JAPANESE_PRACTICE_BANK,
  JAPANESE_VOWEL_FORMANTS,
  JAPANESE_CONSONANT_SPECS_FEMALE,
} from './frontends/japanese.js';

export {
  compileEnglishUtterance,
  parseEnglishSequence,
  ENGLISH_LEXICON,
  ENGLISH_PRESETS,
  ENGLISH_PRACTICE_BANK,
  ENGLISH_VOWEL_FORMANTS,
} from './frontends/english.js';
