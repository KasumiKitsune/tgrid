/**
 * klatt-lf-synth — Opt-In Acoustic Contrast Examples & Singing Score Presets (`/presets`)
 *
 * Keeps curated minimal-pair acoustic demonstrations and public-domain singing scores
 * cleanly decoupled from the core DSP & frontend trajectory bundles.
 */

import type { PhoneticsLanguage } from './frontends.js';
import { parsePinyinSequence } from './frontends/mandarin/parser.js';
import { parseEnglishSequence } from './frontends/english/parser.js';
import { isUniversalIpaString } from './frontends/ipa/tokenizer.js';
import {
  MANDARIN_PRESETS,
  type MandarinPresetGroup,
  type MandarinPresetItem,
} from './presets/mandarin.js';
import {
  JAPANESE_PRESETS,
  type JapanesePresetGroup,
  type JapanesePresetItem,
} from './presets/japanese.js';
import {
  ENGLISH_PRESETS,
  type EnglishPresetGroup,
  type EnglishPresetItem,
} from './presets/english.js';
import {
  IPA_PRESETS,
  type IpaPresetGroup,
  type IpaPresetItem,
} from './presets/ipa.js';
import {
  MANDARIN_SINGING_PRESETS,
  JAPANESE_SINGING_PRESETS,
  ENGLISH_SINGING_PRESETS,
  SINGING_PRESETS,
  SINGING_PRESETS_BY_LANG,
  SINGING_PRESET_GROUPS,
  getSingingPresets,
  getSingingPresetById,
  type SingingPresetCategory,
  type SingingPresetItem,
  type SingingPresetGroup,
  type SingingPresetsByLang,
} from './presets/singing.js';

declare module './presets/singing.js' {
  interface SingingPresetsByLang {
    readonly ipa: readonly SingingPresetItem[];
  }
}

const PRESET_LANG_ALIASES: Readonly<Record<string, PhoneticsLanguage>> = Object.freeze(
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

function normalizeLanguageCode(lang?: string | null): PhoneticsLanguage | null {
  if (!lang || typeof lang !== 'string') return null;
  const key = lang.trim().toLowerCase();
  return Object.hasOwn(PRESET_LANG_ALIASES, key) ? PRESET_LANG_ALIASES[key]! : null;
}

export type MultilingualPresetItem =
  | MandarinPresetItem
  | JapanesePresetItem
  | EnglishPresetItem
  | IpaPresetItem;

export interface NormalizedPresetGroup<TItem = MultilingualPresetItem> {
  readonly group: string;
  readonly desc: string;
  readonly description: string;
  readonly items: readonly TItem[];
}

export interface LanguagePresetPack<TPreset = MultilingualPresetItem> {
  readonly lang: PhoneticsLanguage;
  readonly name: string;
  readonly shortLabel: string;
  readonly presets: readonly NormalizedPresetGroup<TPreset>[];
}

export interface LanguagePresetMap {
  readonly zh: LanguagePresetPack<MandarinPresetItem>;
  readonly ja: LanguagePresetPack<JapanesePresetItem>;
  readonly en: LanguagePresetPack<EnglishPresetItem>;
  readonly ipa: LanguagePresetPack<IpaPresetItem>;
}

function normalizePresetGroups<T extends object>(
  groups: readonly { group: string; desc?: string; description?: string; items: readonly T[] }[]
): readonly NormalizedPresetGroup<T>[] {
  return Object.freeze(
    (groups || []).map((grp) =>
      Object.freeze({
        group: String(grp.group || ''),
        desc: String(grp.desc ?? grp.description ?? ''),
        description: String(grp.description ?? grp.desc ?? ''),
        items: Object.freeze((grp.items || []).map((item) => Object.freeze({ ...item }))),
      })
    )
  );
}

export const LANGUAGE_PRESETS: LanguagePresetMap = Object.freeze(
  Object.assign(Object.create(null) as LanguagePresetMap, {
    zh: Object.freeze({
      lang: 'zh' as const,
      name: '普通话',
      shortLabel: '普通话',
      presets: normalizePresetGroups(MANDARIN_PRESETS),
    }),
    ja: Object.freeze({
      lang: 'ja' as const,
      name: '日语',
      shortLabel: '日语',
      presets: normalizePresetGroups(JAPANESE_PRESETS),
    }),
    en: Object.freeze({
      lang: 'en' as const,
      name: '英语',
      shortLabel: '英语',
      presets: normalizePresetGroups(ENGLISH_PRESETS),
    }),
    ipa: Object.freeze({
      lang: 'ipa' as const,
      name: '国际音标',
      shortLabel: 'IPA',
      presets: normalizePresetGroups(IPA_PRESETS),
    }),
  })
);

export function getLanguagePresets<L extends PhoneticsLanguage>(lang: L): LanguagePresetMap[L];
export function getLanguagePresets(lang?: string | null): LanguagePresetPack;
export function getLanguagePresets(lang: string | null = 'zh'): LanguagePresetPack {
  const code = normalizeLanguageCode(lang) || 'zh';
  return LANGUAGE_PRESETS[code];
}

export interface PresetLikeObject {
  input?: string;
  text?: string;
  pinyin?: string;
  kana?: string;
  romaji?: string;
  ipa?: string;
  xsampa?: string;
  arpabet?: string;
  lang?: string;
}

export function extractPresetInput(
  item: string | PresetLikeObject | null | undefined,
  lang: string | null = null
): string {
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
  if (code === 'ipa') {
    return String(item.ipa || item.xsampa || item.text || '').trim();
  }

  return String(
    item.pinyin ||
      item.kana ||
      item.romaji ||
      item.xsampa ||
      item.ipa ||
      item.arpabet ||
      item.text ||
      ''
  ).trim();
}

function formatMandarinSub(pinyinStr: string): string {
  const raw = String(pinyinStr || '').trim();
  if (!raw) return '';
  const toks = parsePinyinSequence(raw);
  const parts: string[] = [];
  for (const tk of toks) {
    if (tk.kind === 'pause') {
      parts.push('/');
    } else if (tk.marked) {
      parts.push(tk.marked);
    }
  }
  return parts.join(' ') || raw;
}

function formatEnglishIpaSub(textStr: string): string {
  const raw = String(textStr || '').trim();
  if (!raw) return '';
  const toks = parseEnglishSequence(raw);
  if (!toks || toks.length === 0) return '';
  const parts: string[] = [];
  let curWord = '';
  let lastWordKey: string | null = null;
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
    const sylTok = tk as unknown as Record<string, unknown>;
    const wKey = `${String(sylTok.word || '')}:${Number(sylTok.wordSylCount || 1)}`;
    const isNewWord =
      Boolean(sylTok.wordInitial) || sylTok.syllableIndex === 0 || wKey !== lastWordKey;
    if (isNewWord && curWord) {
      parts.push(curWord);
      curWord = '';
    }
    curWord += String(sylTok.ipa || '');
    lastWordKey = wKey;
  }
  flushWord();
  const body = parts.join(' ').trim();
  return body ? `/${body}/` : '';
}

export function extractPresetDisplaySub(
  item: PresetLikeObject | null | undefined,
  lang: string | null = null
): string {
  if (!item || typeof item !== 'object') return '';

  const code =
    normalizeLanguageCode(lang) ||
    normalizeLanguageCode(item.lang) ||
    (item.pinyin
      ? 'zh'
      : item.kana || item.romaji
        ? 'ja'
        : item.xsampa
          ? 'ipa'
          : item.ipa
            ? isUniversalIpaString(item.ipa)
              ? 'ipa'
              : 'en'
            : item.arpabet
              ? 'en'
              : 'zh');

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
    return formatEnglishIpaSub(String(item.text || item.input || ''));
  }
  if (code === 'ipa') {
    return String(item.ipa || item.xsampa || item.text || item.input || '').trim();
  }
  return '';
}

export {
  MANDARIN_PRESETS,
  JAPANESE_PRESETS,
  ENGLISH_PRESETS,
  IPA_PRESETS,
  MANDARIN_SINGING_PRESETS,
  JAPANESE_SINGING_PRESETS,
  ENGLISH_SINGING_PRESETS,
  SINGING_PRESETS,
  SINGING_PRESETS_BY_LANG,
  SINGING_PRESET_GROUPS,
  getSingingPresets,
  getSingingPresetById,
};

export type {
  MandarinPresetGroup,
  MandarinPresetItem,
  JapanesePresetGroup,
  JapanesePresetItem,
  EnglishPresetGroup,
  EnglishPresetItem,
  IpaPresetGroup,
  IpaPresetItem,
  SingingPresetCategory,
  SingingPresetItem,
  SingingPresetGroup,
  SingingPresetsByLang,
};
