/**
 * Phonetics Synth Lab — Unified 3-Language Frontend Registry (zh / ja / en)
 *
 * Provides clean language routing, preset/quiz normalization, and metadata
 * helpers for T·Grid while keeping `dspKernel.js` 100% language-agnostic and
 * preserving complete backward compatibility with `mandarinFrontend.js`.
 */

import {
  compileMandarinUtterance,
  parsePinyinSequence,
  VOWEL_FORMANTS as MANDARIN_VOWEL_FORMANTS,
  MANDARIN_PRESETS,
  PRACTICE_BANK as MANDARIN_PRACTICE_BANK,
} from './mandarinFrontend.js';

import {
  compileJapaneseUtterance,
  parseJapaneseSequence,
  JAPANESE_VOWEL_FORMANTS,
  JAPANESE_PRESETS,
  JAPANESE_PRACTICE_BANK,
} from './japaneseFrontend.js';

import {
  compileEnglishUtterance,
  parseEnglishSequence,
  ENGLISH_VOWEL_FORMANTS,
  ENGLISH_PRESETS,
  ENGLISH_PRACTICE_BANK,
} from './englishFrontend.js';

const LANG_ALIASES = Object.freeze({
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
});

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

export const LANGUAGE_FRONTENDS = Object.freeze({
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
});

export function normalizeLanguageCode(lang) {
  if (!lang || typeof lang !== 'string') return null;
  return LANG_ALIASES[lang.trim().toLowerCase()] || null;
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
