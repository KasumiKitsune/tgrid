/**
 * klatt-lf-synth — Built-in Tokyo Pitch Accent Lexicon, Kanji Normalizer &
 * Pluggable External Japanese Lexicon / Accent-Kernel Hook
 */

import type { JapaneseLexiconResolver, JapaneseLexiconResult } from './types.js';

export interface TokyoAccentLexiconEntry {
  accent?: number;
  finalWa?: boolean;
  split?: readonly string[];
}

export type KanaTuple = readonly [cons: string, vowel: string, romaji: string];
export type RomajiTuple = readonly [
  pattern: string,
  cons: string,
  vowel: string,
  kana: string,
  romaji: string,
];

let externalLexiconResolver: JapaneseLexiconResolver | null = null;

/**
 * Register a pluggable external Japanese lexicon / morphological reading &
 * pitch-accent resolver (e.g., Kuromoji, UniDic, or custom domain glossary).
 * Pass `null` to clear and revert to built-in rules.
 */
export function registerJapaneseLexicon(resolver: JapaneseLexiconResolver | null): void {
  if (resolver === null || resolver === undefined) {
    externalLexiconResolver = null;
    return;
  }
  if (typeof resolver !== 'function') {
    throw new TypeError('registerJapaneseLexicon expects a resolver function or null.');
  }
  externalLexiconResolver = resolver;
}

/**
 * Clear any registered external Japanese lexicon resolver.
 */
export function clearJapaneseLexicon(): void {
  externalLexiconResolver = null;
}

/**
 * Retrieve the currently active external Japanese lexicon resolver, or `null`.
 */
export function getJapaneseLexicon(): JapaneseLexiconResolver | null {
  return externalLexiconResolver;
}

export function katakanaToHiraganaPreserveChoon(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (str[i] === 'ヴ') {
      out += 'ゔ';
    } else if (code >= 0x30a1 && code <= 0x30f6) {
      out += String.fromCharCode(code - 0x60);
    } else {
      out += str[i];
    }
  }
  return out;
}

export const KANA_DIGRAPHS: Readonly<Record<string, KanaTuple>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, KanaTuple>, {
    きゃ: ['kj', 'a', 'kya'] as const, きゅ: ['kj', 'u', 'kyu'] as const, きょ: ['kj', 'o', 'kyo'] as const,
    ぎゃ: ['gj', 'a', 'gya'] as const, ぎゅ: ['gj', 'u', 'gyu'] as const, ぎょ: ['gj', 'o', 'gyo'] as const,
    しゃ: ['ɕ',  'a', 'sha'] as const, しゅ: ['ɕ',  'u', 'shu'] as const, しょ: ['ɕ',  'o', 'sho'] as const,
    じゃ: ['dʑ', 'a', 'ja'] as const,  じゅ: ['dʑ', 'u', 'ju'] as const,  じょ: ['dʑ', 'o', 'jo'] as const,
    ぢゃ: ['dʑ', 'a', 'ja'] as const,  ぢゅ: ['dʑ', 'u', 'ju'] as const,  ぢょ: ['dʑ', 'o', 'jo'] as const,
    ちゃ: ['tɕ', 'a', 'cha'] as const, ちゅ: ['tɕ', 'u', 'chu'] as const, ちょ: ['tɕ', 'o', 'cho'] as const,
    にゃ: ['ɲ',  'a', 'nya'] as const, にゅ: ['ɲ',  'u', 'nyu'] as const, にょ: ['ɲ',  'o', 'nyo'] as const,
    ひゃ: ['ç',  'a', 'hya'] as const, ひゅ: ['ç',  'u', 'hyu'] as const, ひょ: ['ç',  'o', 'hyo'] as const,
    びゃ: ['bj', 'a', 'bya'] as const, びゅ: ['bj', 'u', 'byu'] as const, びょ: ['bj', 'o', 'byo'] as const,
    ぴゃ: ['pj', 'a', 'pya'] as const, ぴゅ: ['pj', 'u', 'pyu'] as const, ぴょ: ['pj', 'o', 'pyo'] as const,
    みゃ: ['mj', 'a', 'mya'] as const, みゅ: ['mj', 'u', 'myu'] as const, みょ: ['mj', 'o', 'myo'] as const,
    りゃ: ['ɾj', 'a', 'rya'] as const, りゅ: ['ɾj', 'u', 'ryu'] as const, りょ: ['ɾj', 'o', 'ryo'] as const,
    ふぁ: ['ɸ',  'a', 'fa'] as const,  ふぃ: ['ɸ',  'i', 'fi'] as const,  ふぇ: ['ɸ',  'e', 'fe'] as const,  ふぉ: ['ɸ',  'o', 'fo'] as const,
    てぃ: ['t',  'i', 'ti'] as const,  でぃ: ['d',  'i', 'di'] as const,  とぅ: ['t',  'u', 'tu'] as const,  どぅ: ['d',  'u', 'du'] as const,
    しぇ: ['ɕ',  'e', 'she'] as const, じぇ: ['dʑ', 'e', 'je'] as const,  ちぇ: ['tɕ', 'e', 'che'] as const,
    うぃ: ['w',  'i', 'wi'] as const,  うぇ: ['w',  'e', 'we'] as const,  うぉ: ['w',  'o', 'wo'] as const,
    ゔぁ: ['b',  'a', 'va'] as const,  ゔぃ: ['b',  'i', 'vi'] as const,  ゔぇ: ['b',  'e', 've'] as const,  ゔぉ: ['b',  'o', 'vo'] as const,
  })
);

export const KANA_MONOGRAPHS: Readonly<Record<string, KanaTuple>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, KanaTuple>, {
    あ: ['zero', 'a', 'a'] as const,   い: ['zero', 'i', 'i'] as const,   う: ['zero', 'u', 'u'] as const,   え: ['zero', 'e', 'e'] as const,   お: ['zero', 'o', 'o'] as const,
    か: ['k',    'a', 'ka'] as const,  き: ['k',    'i', 'ki'] as const,  く: ['k',    'u', 'ku'] as const,  け: ['k',    'e', 'ke'] as const,  こ: ['k',    'o', 'ko'] as const,
    が: ['g',    'a', 'ga'] as const,  ぎ: ['g',    'i', 'gi'] as const,  ぐ: ['g',    'u', 'gu'] as const,  げ: ['g',    'e', 'ge'] as const,  ご: ['g',    'o', 'go'] as const,
    さ: ['s',    'a', 'sa'] as const,  し: ['ɕ',    'i', 'shi'] as const, す: ['s',    'u', 'su'] as const,  せ: ['s',    'e', 'se'] as const,  そ: ['s',    'o', 'so'] as const,
    ざ: ['dz',   'a', 'za'] as const,  じ: ['dʑ',   'i', 'ji'] as const,  ず: ['dz',   'u', 'zu'] as const,  ぜ: ['dz',   'e', 'ze'] as const,  ぞ: ['dz',   'o', 'zo'] as const,
    た: ['t',    'a', 'ta'] as const,  ち: ['tɕ',   'i', 'chi'] as const, つ: ['ts',   'u', 'tsu'] as const, て: ['t',    'e', 'te'] as const,  と: ['t',    'o', 'to'] as const,
    だ: ['d',    'a', 'da'] as const,  ぢ: ['dʑ',   'i', 'ji'] as const,  づ: ['dz',   'u', 'zu'] as const,  で: ['d',    'e', 'de'] as const,  ど: ['d',    'o', 'do'] as const,
    な: ['n',    'a', 'na'] as const,  に: ['ɲ',    'i', 'ni'] as const,  ぬ: ['n',    'u', 'nu'] as const,  ね: ['n',    'e', 'ne'] as const,  の: ['n',    'o', 'no'] as const,
    は: ['h',    'a', 'ha'] as const,  ひ: ['ç',    'i', 'hi'] as const,  ふ: ['ɸ',    'u', 'fu'] as const,  へ: ['h',    'e', 'he'] as const,  ほ: ['h',    'o', 'ho'] as const,
    ば: ['b',    'a', 'ba'] as const,  び: ['b',    'i', 'bi'] as const,  ぶ: ['b',    'u', 'bu'] as const,  べ: ['b',    'e', 'be'] as const,  ぼ: ['b',    'o', 'bo'] as const,
    ぱ: ['p',    'a', 'pa'] as const,  ぴ: ['p',    'i', 'pi'] as const,  ぷ: ['p',    'u', 'pu'] as const,  ぺ: ['p',    'e', 'pe'] as const,  ぽ: ['p',    'o', 'po'] as const,
    ま: ['m',    'a', 'ma'] as const,  み: ['m',    'i', 'mi'] as const,  む: ['m',    'u', 'mu'] as const,  め: ['m',    'e', 'me'] as const,  も: ['m',    'o', 'mo'] as const,
    や: ['j',    'a', 'ya'] as const,  ゆ: ['j',    'u', 'yu'] as const,  よ: ['j',    'o', 'yo'] as const,
    ら: ['ɾ',    'a', 'ra'] as const,  り: ['ɾ',    'i', 'ri'] as const,  る: ['ɾ',    'u', 'ru'] as const,  れ: ['ɾ',    'e', 're'] as const,  ろ: ['ɾ',    'o', 'ro'] as const,
    わ: ['w',    'a', 'wa'] as const,  ゐ: ['zero', 'i', 'i'] as const,   ゑ: ['zero', 'e', 'e'] as const,   を: ['zero', 'o', 'o'] as const,
    ゔ: ['b',    'u', 'vu'] as const,
    ぁ: ['zero', 'a', 'a'] as const,   ぃ: ['zero', 'i', 'i'] as const,   ぅ: ['zero', 'u', 'u'] as const,   ぇ: ['zero', 'e', 'e'] as const,   ぉ: ['zero', 'o', 'o'] as const,
  })
);

export const ROMAJI_CV_TABLE: readonly RomajiTuple[] = Object.freeze([
  ['shya', 'ɕ', 'a', 'しゃ', 'sha'], ['shyu', 'ɕ', 'u', 'しゅ', 'shu'], ['shyo', 'ɕ', 'o', 'しょ', 'sho'],
  ['chya', 'tɕ', 'a', 'ちゃ', 'cha'], ['chyu', 'tɕ', 'u', 'ちゅ', 'chu'], ['chyo', 'tɕ', 'o', 'ちょ', 'cho'],
  ['kya', 'kj', 'a', 'きゃ', 'kya'], ['kyu', 'kj', 'u', 'きゅ', 'kyu'], ['kyo', 'kj', 'o', 'きょ', 'kyo'],
  ['gya', 'gj', 'a', 'ぎゃ', 'gya'], ['gyu', 'gj', 'u', 'ぎゅ', 'gyu'], ['gyo', 'gj', 'o', 'ぎょ', 'gyo'],
  ['sha', 'ɕ',  'a', 'しゃ', 'sha'], ['shu', 'ɕ',  'u', 'しゅ', 'shu'], ['sho', 'ɕ',  'o', 'しょ', 'sho'], ['she', 'ɕ', 'e', 'しぇ', 'she'], ['shi', 'ɕ', 'i', 'し', 'shi'],
  ['sya', 'ɕ',  'a', 'しゃ', 'sha'], ['syu', 'ɕ',  'u', 'しゅ', 'shu'], ['syo', 'ɕ',  'o', 'しょ', 'sho'],
  ['cha', 'tɕ', 'a', 'ちゃ', 'cha'], ['chu', 'tɕ', 'u', 'ちゅ', 'chu'], ['cho', 'tɕ', 'o', 'ちょ', 'cho'], ['che', 'tɕ', 'e', 'ちぇ', 'che'], ['chi', 'tɕ', 'i', 'ち', 'chi'],
  ['tya', 'tɕ', 'a', 'ちゃ', 'cha'], ['tyu', 'tɕ', 'u', 'ちゅ', 'chu'], ['tyo', 'tɕ', 'o', 'ちょ', 'cho'],
  ['cya', 'tɕ', 'a', 'ちゃ', 'cha'], ['cyu', 'tɕ', 'u', 'ちゅ', 'chu'], ['cyo', 'tɕ', 'o', 'ちょ', 'cho'],
  ['tsu', 'ts', 'u', 'つ',   'tsu'], ['tsa', 'ts', 'a', 'つぁ', 'tsa'], ['tsi', 'ts', 'i', 'つぃ', 'tsi'], ['tse', 'ts', 'e', 'つぇ', 'tse'], ['tso', 'ts', 'o', 'つぉ', 'tso'],
  ['jya', 'dʑ', 'a', 'じゃ', 'ja'],  ['jyu', 'dʑ', 'u', 'じゅ', 'ju'],  ['jyo', 'dʑ', 'o', 'じょ', 'jo'],
  ['zya', 'dʑ', 'a', 'じゃ', 'ja'],  ['zyu', 'dʑ', 'u', 'じゅ', 'ju'],  ['zyo', 'dʑ', 'o', 'じょ', 'jo'],
  ['dya', 'dʑ', 'a', 'ぢゃ', 'ja'],  ['dyu', 'dʑ', 'u', 'ぢゅ', 'ju'],  ['dyo', 'dʑ', 'o', 'ぢょ', 'jo'],
  ['nya', 'ɲ',  'a', 'にゃ', 'nya'], ['nyu', 'ɲ',  'u', 'にゅ', 'nyu'], ['nyo', 'ɲ',  'o', 'にょ', 'nyo'],
  ['hya', 'ç',  'a', 'ひゃ', 'hya'], ['hyu', 'ç',  'u', 'ひゅ', 'hyu'], ['hyo', 'ç',  'o', 'ひょ', 'hyo'],
  ['bya', 'bj', 'a', 'びゃ', 'bya'], ['byu', 'bj', 'u', 'びゅ', 'byu'], ['byo', 'bj', 'o', 'びょ', 'byo'],
  ['pya', 'pj', 'a', 'ぴゃ', 'pya'], ['pyu', 'pj', 'u', 'ぴゅ', 'pyu'], ['pyo', 'pj', 'o', 'ぴょ', 'pyo'],
  ['mya', 'mj', 'a', 'みゃ', 'mya'], ['myu', 'mj', 'u', 'みゅ', 'myu'], ['myo', 'mj', 'o', 'みょ', 'myo'],
  ['rya', 'ɾj', 'a', 'りゃ', 'rya'], ['ryu', 'ɾj', 'u', 'りゅ', 'ryu'], ['ryo', 'ɾj', 'o', 'りょ', 'ryo'],
  ['ja',  'dʑ', 'a', 'じゃ', 'ja'],  ['ju',  'dʑ', 'u', 'じゅ', 'ju'],  ['jo',  'dʑ', 'o', 'じょ', 'jo'],  ['je', 'dʑ', 'e', 'じぇ', 'je'],  ['ji', 'dʑ', 'i', 'じ', 'ji'],
  ['ka',  'k',  'a', 'か',   'ka'],  ['ki',  'k',  'i', 'き',   'ki'],  ['ku',  'k',  'u', 'く',   'ku'],  ['ke', 'k',  'e', 'け',   'ke'],  ['ko', 'k',  'o', 'こ', 'ko'],
  ['ga',  'g',  'a', 'が',   'ga'],  ['gi',  'g',  'i', 'ぎ',   'gi'],  ['gu',  'g',  'u', 'ぐ',   'gu'],  ['ge', 'g',  'e', 'げ',   'ge'],  ['go', 'g',  'o', 'ご', 'go'],
  ['sa',  's',  'a', 'さ',   'sa'],  ['si',  'ɕ',  'i', 'し',   'shi'], ['su',  's',  'u', 'す',   'su'],  ['se', 's',  'e', 'せ',   'se'],  ['so', 's',  'o', 'そ', 'so'],
  ['za',  'dz', 'a', 'ざ',   'za'],  ['zi',  'dʑ', 'i', 'じ',   'ji'],  ['zu',  'dz', 'u', 'ず',   'zu'],  ['ze', 'dz', 'e', 'ぜ',   'ze'],  ['zo', 'dz', 'o', 'ぞ', 'zo'],
  ['ta',  't',  'a', 'た',   'ta'],  ['ti',  'tɕ', 'i', 'ち',   'chi'], ['tu',  'ts', 'u', 'つ',   'tsu'], ['te', 't',  'e', 'て',   'te'],  ['to', 't',  'o', 'と', 'to'],
  ['da',  'd',  'a', 'だ',   'da'],  ['di',  'dʑ', 'i', 'ぢ',   'ji'],  ['du',  'dz', 'u', 'づ',   'zu'],  ['de', 'd',  'e', 'で',   'de'],  ['do', 'd',  'o', 'ど', 'do'],
  ['na',  'n',  'a', 'な',   'na'],  ['ni',  'ɲ',  'i', 'に',   'ni'],  ['nu',  'n',  'u', 'ぬ',   'nu'],  ['ne', 'n',  'e', 'ね',   'ne'],  ['no', 'n',  'o', 'の', 'no'],
  ['ha',  'h',  'a', 'は',   'ha'],  ['hi',  'ç',  'i', 'ひ',   'hi'],  ['hu',  'ɸ',  'u', 'ふ',   'fu'],  ['he', 'h',  'e', 'へ',   'he'],  ['ho', 'h',  'o', 'ほ', 'ho'],
  ['fa',  'ɸ',  'a', 'ふぁ', 'fa'],  ['fi',  'ɸ',  'i', 'ふぃ', 'fi'],  ['fu',  'ɸ',  'u', 'ふ',   'fu'],  ['fe', 'ɸ',  'e', 'ふぇ', 'fe'],  ['fo', 'ɸ',  'o', 'ふぉ', 'fo'],
  ['ba',  'b',  'a', 'ば',   'ba'],  ['bi',  'b',  'i', 'び',   'bi'],  ['bu',  'b',  'u', 'ぶ',   'bu'],  ['be', 'b',  'e', 'べ',   'be'],  ['bo', 'b',  'o', 'ぼ', 'bo'],
  ['pa',  'p',  'a', 'ぱ',   'pa'],  ['pi',  'p',  'i', 'ぴ',   'pi'],  ['pu',  'p',  'u', 'ぷ',   'pu'],  ['pe', 'p',  'e', 'ぺ',   'pe'],  ['po', 'p',  'o', 'ぽ', 'po'],
  ['ma',  'm',  'a', 'ま',   'ma'],  ['mi',  'm',  'i', 'み',   'mi'],  ['mu',  'm',  'u', 'む',   'mu'],  ['me', 'm',  'e', 'め',   'me'],  ['mo', 'm',  'o', 'も', 'mo'],
  ['ya',  'j',  'a', 'や',   'ya'],  ['yu',  'j',  'u', 'ゆ',   'yu'],  ['yo',  'j',  'o', 'よ',   'yo'],
  ['ra',  'ɾ',  'a', 'ら',   'ra'],  ['ri',  'ɾ',  'i', 'り',   'ri'],  ['ru',  'ɾ',  'u', 'る',   'ru'],  ['re', 'ɾ',  'e', 'れ',   're'],  ['ro', 'ɾ',  'o', 'ろ', 'ro'],
  ['la',  'ɾ',  'a', 'ら',   'ra'],  ['li',  'ɾ',  'i', 'り',   'ri'],  ['lu',  'ɾ',  'u', 'る',   'ru'],  ['le', 'ɾ',  'e', 'れ',   're'],  ['lo', 'ɾ',  'o', 'ろ', 'ro'],
  ['wa',  'w',  'a', 'わ',   'wa'],  ['wi',  'w',  'i', 'うぃ', 'wi'],  ['we',  'w',  'e', 'うぇ', 'we'],  ['wo', 'zero', 'o', 'を',  'o'],
  ['va',  'b',  'a', 'ゔぁ', 'va'],  ['vi',  'b',  'i', 'ゔぃ', 'vi'],  ['vu',  'b',  'u', 'ゔ',   'vu'],  ['ve', 'b',  'e', 'ゔぇ', 've'],  ['vo', 'b',  'o', 'ゔぉ', 'vo'],
  ['a', 'zero', 'a', 'あ', 'a'], ['i', 'zero', 'i', 'い', 'i'], ['u', 'zero', 'u', 'う', 'u'], ['e', 'zero', 'e', 'え', 'e'], ['o', 'zero', 'o', 'お', 'o'],
] as const);

export const MACRON_MAP: Readonly<Record<string, string>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, string>, {
    ā: 'a', â: 'a',
    ī: 'i', î: 'i',
    ū: 'u', û: 'u',
    ē: 'e', ê: 'e',
    ō: 'o', ô: 'o',
  })
);

export const ACCENT_CHARS: ReadonlySet<string> = new Set(["'", '’', '↓', '＼', '˥', '*']);

export const JAPANESE_KANJI_RE = /\p{Script=Han}/u;
export const JAPANESE_KANJI_GLOBAL_RE = /\p{Script=Han}/gu;
const EXPLICIT_ACCENT_MARKER_RE = /['’↓＼˥*=]/;

export const KANJI_PHRASE_REPLACEMENTS: readonly (readonly [string, string])[] = Object.freeze([
  ['おはようございます', "おはよ=う ございま'す"],
  ['ありがとうございます', "あり'がとう ございま'す"],
  ['ありがとうございました', "あり'がとう ございま'した"],
  ['こんにちは', 'こんにちは='],
  ['こんばんは', 'こんばんは='],
  ['いい天気ですね', "い'い て'んきですね"],
  ['いい天気', "い'い て'んき"],
  ['天気', "て'んき"],
  ['元気', "げ'んき"],
  ['先生', "せんせ'い"],
  ['学生', 'がくせい='],
  ['日本語', 'にほんご='],
  ['東京', 'とうきょう='],
  ['新幹線', "しんか'んせん"],
  ['行きます', "いきま'す"],
  ['咲きました', "さきま'した"],
  ['綺麗', "き'れい"],
  ['桜', 'さくら='],
  ['散歩', 'さんぽ='],
  ['案内', 'あんない='],
  ['日本', "にほ'ん"],
  ['今日', "きょ'う"],
  ['明日', "あした'"],
  ['毎日', "ま'いにち"],
  ['大学', 'だいがく='],
  ['電車', 'でんしゃ='],
  ['好き', "すき'"],
  ['春', "は'る"],
  ['夏', "なつ'"],
  ['秋', "あ'き"],
  ['冬', "ふゆ'"],
  ['雨', "あ'め"],
  ['飴', 'あめ='],
  ['箸', "は'し"],
  ['橋', "はし'"],
  ['端', 'はし='],
  ['柿', 'かき='],
  ['牡蠣', "か'き"],
] as const);

export const KANJI_PHRASE_REPLACEMENTS_SORTED: readonly (readonly [string, string])[] =
  Object.freeze([...KANJI_PHRASE_REPLACEMENTS].sort((a, b) => b[0].length - a[0].length));

export const TOKYO_ACCENT_LEXICON: ReadonlyMap<string, TokyoAccentLexiconEntry> = new Map<
  string,
  TokyoAccentLexiconEntry
>([
  ['こんにちは', { accent: 0, finalWa: true }],
  ['こんばんは', { accent: 0, finalWa: true }],
  ['わたしは', { accent: 0, finalWa: true }],
  ['きょうは', { accent: 1, finalWa: true }],
  ['これは', { accent: 0, finalWa: true }],
  ['それは', { accent: 0, finalWa: true }],
  ['ありがとうございます', { split: ["あり'がとう", "ございま'す"] }],
  ['さくらがきれいにさきました', { split: ['さくら=が', "き'れいに", "さきま'した"] }],
  ['とうきょうからしんかんせんでいきます', { split: ['とうきょう=から', "しんか'んせんで", "いきま'す"] }],
  ['ありがとう', { accent: 2 }],
  ['ございます', { accent: 4 }],
  ['ございました', { accent: 4 }],
  ['おはよう', { accent: 0 }],
  ['さようなら', { accent: 4 }],
  ['すみません', { accent: 4 }],
  ['てんきですね', { accent: 1 }],
  ['てんき', { accent: 1 }],
  ['げんき', { accent: 1 }],
  ['きれい', { accent: 1 }],
  ['きれいに', { accent: 1 }],
  ['さくら', { accent: 0 }],
  ['さくらが', { accent: 0 }],
  ['さきました', { accent: 3 }],
  ['いきます', { accent: 3 }],
  ['いきました', { accent: 3 }],
  ['たべます', { accent: 3 }],
  ['のみます', { accent: 3 }],
  ['しんかんせん', { accent: 3 }],
  ['しんかんせんで', { accent: 3 }],
  ['とうきょう', { accent: 0 }],
  ['とうきょうから', { accent: 0 }],
  ['にほんご', { accent: 0 }],
  ['にほん', { accent: 2 }],
  ['せんせい', { accent: 3 }],
  ['がくせい', { accent: 0 }],
  ['さんぽ', { accent: 0 }],
  ['あんない', { accent: 3 }],
  ['おばさん', { accent: 0 }],
  ['おばあさん', { accent: 2 }],
  ['おじさん', { accent: 0 }],
  ['おじいさん', { accent: 2 }],
  ['おねえさん', { accent: 2 }],
  ['おにいさん', { accent: 2 }],
  ['きて', { accent: 1 }],
  ['きって', { accent: 0 }],
  ['さか', { accent: 2 }],
  ['さっか', { accent: 0 }],
  ['ざし', { accent: 1 }],
  ['ざっし', { accent: 0 }],
  ['かき', { accent: 0 }],
  ['がき', { accent: 0 }],
  ['すき', { accent: 2 }],
  ['すきです', { accent: 2 }],
  ['です', { accent: 1 }],
  ['ですね', { accent: 1 }],
  ['ます', { accent: 1 }],
  ['ました', { accent: 1 }],
  ['いい', { accent: 1 }],
  ['はる', { accent: 1 }],
  ['なつ', { accent: 2 }],
  ['あき', { accent: 1 }],
  ['ふゆ', { accent: 2 }],
  ['あめ', { accent: 0 }],
  ['はし', { accent: 0 }],
  ['らりるれろ', { accent: 0 }],
  ['あいうえお', { accent: 0 }],
  ['こーひー', { accent: 3 }],
  ['らーめん', { accent: 1 }],
]);

function insertAccentMarkerIntoKana(clean: string, accent: number): string {
  if (accent === 0) return `${clean}=`;
  if (accent < 0) return clean;

  if (/^[a-zA-ZāīūēōâîûêôĀĪŪĒŌ\-]+$/.test(clean)) {
    const s = clean.toLowerCase();
    const moraEndOffsets: number[] = [];
    let i = 0;
    while (i < s.length) {
      const ch = s[i]!;
      if (ch === '-') {
        moraEndOffsets.push(i + 1);
        i++;
        continue;
      }
      let normRest = '';
      const macronAtPos = new Set<number>();
      for (let p = i; p < Math.min(s.length, i + 6); p++) {
        const c = s[p]!;
        const mac = MACRON_MAP[c];
        if (mac) {
          macronAtPos.add(normRest.length);
          normRest += mac;
        } else {
          normRest += c;
        }
      }
      if (
        normRest.startsWith('tch') ||
        normRest.startsWith('cch') ||
        (normRest.length >= 2 &&
          normRest[0] === normRest[1] &&
          'kstpzdgbcfhj'.includes(normRest[0]!))
      ) {
        moraEndOffsets.push(i + 1);
        i += 1;
        continue;
      }
      if (ch === 'm' && i + 1 < s.length && 'bpm'.includes(s[i + 1]!)) {
        moraEndOffsets.push(i + 1);
        i += 1;
        continue;
      }
      if (ch === 'n') {
        const nextCh = s[i + 1] ?? '';
        const nextNorm = MACRON_MAP[nextCh] ?? nextCh;
        if (!nextCh || !'aiueoy'.includes(nextNorm)) {
          moraEndOffsets.push(i + 1);
          i += 1;
          continue;
        }
      }
      let matched: RomajiTuple | null = null;
      for (const entry of ROMAJI_CV_TABLE) {
        if (normRest.startsWith(entry[0])) {
          matched = entry;
          break;
        }
      }
      if (matched) {
        const pat = matched[0];
        const hadMacron = macronAtPos.has(pat.length - 1);
        const endPos = i + pat.length;
        moraEndOffsets.push(endPos);
        if (hadMacron) {
          moraEndOffsets.push(endPos);
        }
        i = endPos;
      } else {
        i++;
      }
    }
    if (moraEndOffsets.length === 0) return clean;
    const idx = Math.min(accent, moraEndOffsets.length) - 1;
    const splitPos = moraEndOffsets[idx]!;
    return `${clean.slice(0, splitPos)}'${clean.slice(splitPos)}`;
  }

  const origChars = Array.from(clean);
  const hiraChars = Array.from(katakanaToHiraganaPreserveChoon(clean));
  const moraEndIndices: number[] = [];
  let i = 0;
  while (i < hiraChars.length) {
    const ch = hiraChars[i]!;
    const two = i + 1 < hiraChars.length ? ch + hiraChars[i + 1]! : '';
    if (two && KANA_DIGRAPHS[two]) {
      moraEndIndices.push(i + 2);
      i += 2;
      continue;
    }
    if (ch === 'っ' || ch === 'ん' || ch === 'ー' || KANA_MONOGRAPHS[ch]) {
      moraEndIndices.push(i + 1);
      i += 1;
      continue;
    }
    i += 1;
  }

  if (moraEndIndices.length === 0) return clean;
  const targetIdx = Math.min(accent, moraEndIndices.length) - 1;
  const splitIdx = moraEndIndices[targetIdx]!;
  return `${origChars.slice(0, splitIdx).join('')}'${origChars.slice(splitIdx).join('')}`;
}

export function formatJapaneseLexiconResult(result: JapaneseLexiconResult): string | null {
  if (typeof result === 'string') {
    const trimmed = result.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (result && typeof result === 'object' && typeof result.kana === 'string') {
    const rawKana = result.kana.trim();
    if (!rawKana) return null;
    if (result.accent === null || result.accent === undefined) {
      return rawKana;
    }
    if (typeof result.accent === 'number' && Number.isFinite(result.accent)) {
      const clean = rawKana.replace(/['’↓＼˥*=]/g, '');
      if (!clean) return null;
      return insertAccentMarkerIntoKana(clean, Math.trunc(result.accent));
    }
    return rawKana;
  }
  return null;
}

export function preprocessKanjiAndSplits(raw: string): string {
  let s = String(raw || '');
  for (const [k, v] of KANJI_PHRASE_REPLACEMENTS_SORTED) {
    if (!s.includes(k)) continue;
    const kChars = Array.from(k);
    const startsWithKanji = JAPANESE_KANJI_RE.test(kChars[0]!);
    const endsWithKanji = JAPANESE_KANJI_RE.test(kChars[kChars.length - 1]!);

    let out = '';
    let pos = 0;
    while (pos < s.length) {
      const idx = s.indexOf(k, pos);
      if (idx < 0) {
        out += s.slice(pos);
        break;
      }
      const prevChar = idx > 0 ? s[idx - 1]! : '';
      const nextChar = idx + k.length < s.length ? s[idx + k.length]! : '';
      const leftBlocked = Boolean(startsWithKanji && prevChar && JAPANESE_KANJI_RE.test(prevChar));
      const rightBlocked = Boolean(endsWithKanji && nextChar && JAPANESE_KANJI_RE.test(nextChar));
      if (leftBlocked || rightBlocked) {
        out += s.slice(pos, idx + 1);
        pos = idx + 1;
      } else {
        out += s.slice(pos, idx) + v;
        pos = idx + k.length;
      }
    }
    s = out;
  }
  return s;
}

export function expandKnownConnectedPhrases(word: string): readonly string[] {
  const cleanHira = katakanaToHiraganaPreserveChoon(word).replace(/['’↓＼˥*=]/g, '');
  const entry = TOKYO_ACCENT_LEXICON.get(cleanHira);
  if (entry && entry.split && !EXPLICIT_ACCENT_MARKER_RE.test(word)) {
    return entry.split;
  }
  return [word];
}

function assertNoUnsupportedKanji(text: string): void {
  const unsupportedKanji = text.match(JAPANESE_KANJI_GLOBAL_RE);
  if (unsupportedKanji && unsupportedKanji.length > 0) {
    const uniq = Array.from(new Set(unsupportedKanji)).slice(0, 4);
    throw new Error(
      `暂不支持该日语汉字（如“${uniq.join('”“')}”），请改用平假名、片假名或罗马音输入。`
    );
  }
}

/**
 * Resolve a single whitespace/punctuation-free surface chunk into accent-marked
 * sub-words, prioritizing the registered external lexicon (if any) and falling
 * back smoothly to the built-in Tokyo accent & core Kanji tables.
 */
export function resolveSurfaceChunkToSubWords(chunk: string): string[] {
  const resolver = externalLexiconResolver;

  if (!resolver) {
    const prepped = preprocessKanjiAndSplits(chunk);
    assertNoUnsupportedKanji(prepped);
    const out: string[] = [];
    for (const piece of prepped.trim().split(/\s+/).filter(Boolean)) {
      for (const sw of expandKnownConnectedPhrases(piece)) {
        out.push(sw);
      }
    }
    return out;
  }

  // 1. Direct lookup on the surface chunk when no explicit inline marker is present
  if (!EXPLICIT_ACCENT_MARKER_RE.test(chunk)) {
    const directRes = resolver(chunk);
    if (directRes !== null && directRes !== undefined) {
      const formatted = formatJapaneseLexiconResult(directRes);
      if (formatted !== null) {
        const prepped = JAPANESE_KANJI_RE.test(formatted)
          ? preprocessKanjiAndSplits(formatted)
          : formatted;
        assertNoUnsupportedKanji(prepped);
        return prepped.trim().split(/\s+/).filter(Boolean);
      }
    }
  }

  // 2. Pure Kana / Romaji chunk with null/undefined external result -> built-in fallback
  if (!JAPANESE_KANJI_RE.test(chunk)) {
    const prepped = preprocessKanjiAndSplits(chunk);
    assertNoUnsupportedKanji(prepped);
    const out: string[] = [];
    for (const piece of prepped.trim().split(/\s+/).filter(Boolean)) {
      for (const sw of expandKnownConnectedPhrases(piece)) {
        out.push(sw);
      }
    }
    return out;
  }

  // 3. Mixed Kanji+Kana chunk: longest-match scan with external priority -> built-in fallback
  const chars = Array.from(chunk);
  let assembled = '';
  let pos = 0;

  while (pos < chars.length) {
    let matchedText: string | null = null;
    let matchedEnd = pos;

    for (let end = chars.length; end > pos; end--) {
      if (pos === 0 && end === chars.length && !EXPLICIT_ACCENT_MARKER_RE.test(chunk)) {
        continue;
      }
      const candidate = chars.slice(pos, end).join('');
      if (!JAPANESE_KANJI_RE.test(candidate) || EXPLICIT_ACCENT_MARKER_RE.test(candidate)) {
        continue;
      }
      const extRes = resolver(candidate);
      if (extRes !== null && extRes !== undefined) {
        const formatted = formatJapaneseLexiconResult(extRes);
        if (formatted !== null) {
          matchedText = formatted;
          matchedEnd = end;
          break;
        }
      }
    }

    if (matchedText === null && JAPANESE_KANJI_RE.test(chars[pos]!)) {
      for (const [k, v] of KANJI_PHRASE_REPLACEMENTS_SORTED) {
        const kChars = Array.from(k);
        if (pos + kChars.length > chars.length) continue;
        let same = true;
        for (let j = 0; j < kChars.length; j++) {
          if (chars[pos + j] !== kChars[j]) {
            same = false;
            break;
          }
        }
        if (!same) continue;

        const startsWithKanji = JAPANESE_KANJI_RE.test(kChars[0]!);
        const endsWithKanji = JAPANESE_KANJI_RE.test(kChars[kChars.length - 1]!);
        const prevChar = pos > 0 ? chars[pos - 1]! : '';
        const nextChar = pos + kChars.length < chars.length ? chars[pos + kChars.length]! : '';
        const leftBlocked = Boolean(startsWithKanji && prevChar && JAPANESE_KANJI_RE.test(prevChar));
        const rightBlocked = Boolean(endsWithKanji && nextChar && JAPANESE_KANJI_RE.test(nextChar));
        if (!leftBlocked && !rightBlocked) {
          matchedText = v;
          matchedEnd = pos + kChars.length;
          break;
        }
      }
    }

    if (matchedText !== null) {
      if (assembled.length > 0 && !assembled.endsWith(' ')) {
        assembled += ' ';
      }
      assembled += matchedText;
      pos = matchedEnd;
    } else {
      assembled += chars[pos]!;
      pos += 1;
    }
  }

  assertNoUnsupportedKanji(assembled);
  const out: string[] = [];
  for (const piece of assembled.trim().split(/\s+/).filter(Boolean)) {
    for (const sw of expandKnownConnectedPhrases(piece)) {
      out.push(sw);
    }
  }
  return out;
}
