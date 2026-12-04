import {
  createDefaultMandarinConfig,
  type IpaConversionOptions,
  type IpaGranularConfig,
  type IpaPreset,
  type IpaToneStyle,
  type MandarinIpaConfigOverrides,
  type MandarinTone,
  type NeutralToneMark,
  type ParsedPinyinSyllable,
  type PinyinFormat
} from './types.js';

// ---------------------------------------------------------------------------
// Tone Diacritic Tables
// ---------------------------------------------------------------------------

const TONE_CHAR_INFO: Record<string, { base: string; tone: MandarinTone }> = {
  ā: { base: 'a', tone: 1 }, á: { base: 'a', tone: 2 }, ǎ: { base: 'a', tone: 3 }, à: { base: 'a', tone: 4 },
  ō: { base: 'o', tone: 1 }, ó: { base: 'o', tone: 2 }, ǒ: { base: 'o', tone: 3 }, ò: { base: 'o', tone: 4 },
  ē: { base: 'e', tone: 1 }, é: { base: 'e', tone: 2 }, ě: { base: 'e', tone: 3 }, è: { base: 'e', tone: 4 },
  ī: { base: 'i', tone: 1 }, í: { base: 'i', tone: 2 }, ǐ: { base: 'i', tone: 3 }, ì: { base: 'i', tone: 4 },
  ū: { base: 'u', tone: 1 }, ú: { base: 'u', tone: 2 }, ǔ: { base: 'u', tone: 3 }, ù: { base: 'u', tone: 4 },
  ǖ: { base: 'v', tone: 1 }, ǘ: { base: 'v', tone: 2 }, ǚ: { base: 'v', tone: 3 }, ǜ: { base: 'v', tone: 4 },
  ü: { base: 'v', tone: 0 },
  ê: { base: 'ê', tone: 0 }, ế: { base: 'ê', tone: 2 }, ề: { base: 'ê', tone: 4 },
  ń: { base: 'n', tone: 2 }, ň: { base: 'n', tone: 3 }, ǹ: { base: 'n', tone: 4 },
  ḿ: { base: 'm', tone: 2 }
};

const VOWEL_TONE_MARKS: Record<string, readonly [string, string, string, string, string]> = {
  a: ['a', 'ā', 'á', 'ǎ', 'à'],
  o: ['o', 'ō', 'ó', 'ǒ', 'ò'],
  e: ['e', 'ē', 'é', 'ě', 'è'],
  i: ['i', 'ī', 'í', 'ǐ', 'ì'],
  u: ['u', 'ū', 'ú', 'ǔ', 'ù'],
  v: ['ü', 'ǖ', 'ǘ', 'ǚ', 'ǜ'],
  ê: ['ê', 'ê̄', 'ế', 'ê̌', 'ề'],
  n: ['n', 'n', 'ń', 'ň', 'ǹ'],
  m: ['m', 'm', 'ḿ', 'm', 'm']
};

const ONE_CHAR_INITIALS = new Set('bpmfdtnlgkhjqxrzcs'.split(''));
const LABIALS = new Set(['b', 'p', 'm', 'f']);
const PALATALS = new Set(['j', 'q', 'x']);
const ALVEOLARS = new Set(['z', 'c', 's']);
const RETROFLEXES = new Set(['zh', 'ch', 'sh', 'r']);
const INTERJECTIONS = new Set(['m', 'n', 'ng', 'hm', 'hng', 'ê']);

const VALID_FINALS = new Set([
  'a', 'o', 'e', 'i', 'u', 'v', 'ê', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong',
  'ia', 'ie', 'iao', 'iu', 'iou', 'ian', 'in', 'iang', 'ing', 'iong',
  'ua', 'uo', 'uai', 'ui', 'uei', 'uan', 'un', 'uen', 'uang', 'ueng',
  've', 'van', 'vn', 'er',
  'yi', 'ya', 'ye', 'yao', 'you', 'yan', 'yin', 'yang', 'ying', 'yong', 'yo',
  'wu', 'wa', 'wo', 'wai', 'wei', 'wan', 'wen', 'wang', 'weng',
  'yu', 'yue', 'yuan', 'yun'
]);

// Tuple: [sinological, broad, narrow]
type FinalTriplet = readonly [string, string, string];

const ZERO_YW_FINALS: Record<string, FinalTriplet> = {
  yi: ['i', 'i', 'i'], ya: ['ja', 'ja', 'ja'], ye: ['jɛ', 'je', 'jɛ'],
  yao: ['jau', 'jau', 'jɑʊ'], you: ['jou', 'jou', 'joʊ'], yan: ['jɛn', 'jan', 'jɛn'],
  yin: ['in', 'in', 'in'], yang: ['jaŋ', 'jaŋ', 'jɑŋ'], ying: ['iŋ', 'iŋ', 'iŋ'],
  yong: ['juŋ', 'yŋ', 'jʊŋ'], yo: ['jo', 'jo', 'jo'],
  yu: ['y', 'y', 'y'], yue: ['ɥɛ', 'ɥe', 'ɥɛ'], yuan: ['ɥɛn', 'ɥan', 'ɥɛn'], yun: ['yn', 'yn', 'yn'],
  wu: ['u', 'u', 'u'], wa: ['wa', 'wa', 'wa'], wo: ['wo', 'wo', 'wɔ'],
  wai: ['wai', 'wai', 'waɪ'], wei: ['wei', 'wei', 'weɪ'], wan: ['wan', 'wan', 'wan'],
  wen: ['wən', 'wən', 'wən'], wang: ['waŋ', 'waŋ', 'wɑŋ'], weng: ['wəŋ', 'wəŋ', 'wəŋ'],
  er: ['ɚ', 'ɚ', 'ɑɻ']
};

const CORE_FINALS: Record<string, FinalTriplet> = {
  a: ['a', 'a', 'a'], o: ['o', 'o', 'ɔ'], e: ['ɤ', 'ɤ', 'ɤ'],
  i: ['i', 'i', 'i'], u: ['u', 'u', 'u'], v: ['y', 'y', 'y'],
  ai: ['ai', 'ai', 'aɪ'], ei: ['ei', 'ei', 'eɪ'], ao: ['au', 'au', 'ɑʊ'], ou: ['ou', 'ou', 'oʊ'],
  an: ['an', 'an', 'an'], en: ['ən', 'ən', 'ən'], ang: ['aŋ', 'aŋ', 'ɑŋ'], eng: ['əŋ', 'əŋ', 'əŋ'],
  ong: ['uŋ', 'uŋ', 'ʊŋ'],
  ia: ['ia', 'ia', 'ia'], ie: ['iɛ', 'ie', 'iɛ'], iao: ['iau', 'iau', 'iɑʊ'],
  iu: ['iou', 'iou', 'ioʊ'], iou: ['iou', 'iou', 'ioʊ'],
  ian: ['iɛn', 'ian', 'iɛn'], in: ['in', 'in', 'in'], iang: ['iaŋ', 'iaŋ', 'iɑŋ'],
  ing: ['iŋ', 'iŋ', 'iŋ'], iong: ['yuŋ', 'yŋ', 'iʊŋ'],
  ua: ['ua', 'ua', 'ua'], uo: ['uo', 'uo', 'uɔ'], uai: ['uai', 'uai', 'uaɪ'],
  ui: ['uei', 'uei', 'ueɪ'], uei: ['uei', 'uei', 'ueɪ'],
  uan: ['uan', 'uan', 'uan'], un: ['uən', 'uən', 'uən'], uen: ['uən', 'uən', 'uən'],
  uang: ['uaŋ', 'uaŋ', 'uɑŋ'], ueng: ['uəŋ', 'uəŋ', 'uəŋ'],
  ve: ['yɛ', 'ye', 'yɛ'], van: ['yɛn', 'yan', 'yɛn'], vn: ['yn', 'yn', 'yn'],
  er: ['ɚ', 'ɚ', 'ɑɻ']
};

// Finals taking optional glottal onset ʔ in zero-initial position
const GLOTTAL_ELIGIBLE_FINALS = new Set([
  'a', 'o', 'e', 'ê', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng'
]);

// Erhua final table: [sinological, broad, narrow]
const ERHUA_YW_FINALS: Record<string, FinalTriplet> = {
  yi: ['iə˞', 'iə˞', 'iə˞'], ya: ['ja˞', 'ja˞', 'ja˞'], ye: ['jɛ˞', 'je˞', 'jɛ˞'],
  yao: ['jau˞', 'jau˞', 'jɑʊ˞'], you: ['jou˞', 'jou˞', 'joʊ˞'], yan: ['ja˞', 'ja˞', 'ja˞'],
  yin: ['iə˞', 'iə˞', 'iə˞'], yang: ['ja\u0303˞', 'ja\u0303˞', 'jɑ\u0303˞'],
  ying: ['iə\u0303˞', 'iə\u0303˞', 'iə\u0303˞'], yong: ['ju\u0303˞', 'ju\u0303˞', 'jʊ\u0303˞'],
  yu: ['yə˞', 'yə˞', 'yə˞'], yue: ['ɥɛ˞', 'ɥe˞', 'ɥɛ˞'], yuan: ['ɥa˞', 'ɥa˞', 'ɥa˞'],
  yun: ['yə˞', 'yə˞', 'yə˞'], wu: ['u˞', 'u˞', 'u˞'], wa: ['wa˞', 'wa˞', 'wa˞'],
  wo: ['wo˞', 'wo˞', 'wɔ˞'], wai: ['wa˞', 'wa˞', 'wa˞'], wei: ['wə˞', 'wə˞', 'wə˞'],
  wan: ['wa˞', 'wa˞', 'wa˞'], wen: ['wə˞', 'wə˞', 'wə˞'],
  wang: ['wa\u0303˞', 'wa\u0303˞', 'wɑ\u0303˞'], weng: ['wə\u0303˞', 'wə\u0303˞', 'wə\u0303˞']
};

const ERHUA_CORE_FINALS: Record<string, FinalTriplet> = {
  a: ['a˞', 'a˞', 'a˞'], o: ['o˞', 'o˞', 'ɔ˞'], e: ['ɤ˞', 'ɤ˞', 'ɤ˞'], u: ['u˞', 'u˞', 'u˞'],
  i: ['iə˞', 'iə˞', 'iə˞'], v: ['yə˞', 'yə˞', 'yə˞'],
  ia: ['ia˞', 'ia˞', 'ia˞'], ua: ['ua˞', 'ua˞', 'ua˞'], uo: ['uo˞', 'uo˞', 'uɔ˞'],
  ie: ['iɛ˞', 'ie˞', 'iɛ˞'], ve: ['yɛ˞', 'ye˞', 'yɛ˞'],
  ao: ['au˞', 'au˞', 'ɑʊ˞'], iao: ['iau˞', 'iau˞', 'iɑʊ˞'],
  ou: ['ou˞', 'ou˞', 'oʊ˞'], iu: ['iou˞', 'iou˞', 'ioʊ˞'], iou: ['iou˞', 'iou˞', 'ioʊ˞'],
  ai: ['a˞', 'a˞', 'a˞'], an: ['a˞', 'a˞', 'a˞'],
  uai: ['ua˞', 'ua˞', 'ua˞'], uan: ['ua˞', 'ua˞', 'ua˞'],
  ian: ['ia˞', 'ia˞', 'ia˞'], van: ['ya˞', 'ya˞', 'ya˞'],
  ei: ['ə˞', 'ə˞', 'ə˞'], en: ['ə˞', 'ə˞', 'ə˞'],
  ui: ['uə˞', 'uə˞', 'uə˞'], uei: ['uə˞', 'uə˞', 'uə˞'],
  un: ['uə˞', 'uə˞', 'uə˞'], uen: ['uə˞', 'uə˞', 'uə˞'],
  in: ['iə˞', 'iə˞', 'iə˞'], vn: ['yə˞', 'yə˞', 'yə˞'],
  ang: ['a\u0303˞', 'a\u0303˞', 'ɑ\u0303˞'], iang: ['ia\u0303˞', 'ia\u0303˞', 'iɑ\u0303˞'],
  uang: ['ua\u0303˞', 'ua\u0303˞', 'uɑ\u0303˞'], eng: ['ə\u0303˞', 'ə\u0303˞', 'ə\u0303˞'],
  ing: ['iə\u0303˞', 'iə\u0303˞', 'iə\u0303˞'], ueng: ['uə\u0303˞', 'uə\u0303˞', 'uə\u0303˞'],
  ong: ['u\u0303˞', 'u\u0303˞', 'ʊ\u0303˞'], iong: ['yu\u0303˞', 'yu\u0303˞', 'iʊ\u0303˞'],
  er: ['ɚ˞', 'ɚ˞', 'ɚ˞']
};

function pickTriplet(t: FinalTriplet, preset: IpaPreset, narrow: boolean): string {
  return narrow ? t[2] : preset === 'broad' ? t[1] : t[0];
}

// ---------------------------------------------------------------------------
// Syllable Parsing & Formatting
// ---------------------------------------------------------------------------

export function countPinyinToneDiacritics(input: string): number {
  const s = input.normalize('NFC').toLowerCase();
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\u0304' || ch === '\u030c') {
      count++;
      continue;
    }
    const info = TONE_CHAR_INFO[ch];
    if (info && info.tone !== 0) {
      count++;
    }
  }
  return count;
}

export function parsePinyinSyllable(input: string): ParsedPinyinSyllable {
  const raw = input.trim();
  if (!raw) {
    return { raw, initial: '', final: '', bare: '', tone: 0, isErhua: false, isValid: false };
  }

  let s = raw.normalize('NFC').toLowerCase().replace(/u:/g, 'v');
  let tone: MandarinTone = 0;
  let trailingR = false;

  if (s.length > 3 && /[0-5]'r$/.test(s)) {
    trailingR = true;
    const d = Number(s[s.length - 3]);
    tone = (d >= 1 && d <= 4 ? d : 0) as MandarinTone;
    s = s.slice(0, -3);
  } else if (s.length > 2 && /[0-5]r$/.test(s)) {
    trailingR = true;
    const d = Number(s[s.length - 2]);
    tone = (d >= 1 && d <= 4 ? d : 0) as MandarinTone;
    s = s.slice(0, -2);
  } else if (/[0-5]$/.test(s)) {
    const d = Number(s[s.length - 1]);
    tone = (d >= 1 && d <= 4 ? d : 0) as MandarinTone;
    s = s.slice(0, -1);
  }

  s = s.replace(/ê\u0304/g, () => ((tone = 1), 'ê')).replace(/ê\u030c/g, () => ((tone = 3), 'ê'));

  let decoded = '';
  for (const ch of s) {
    const info = TONE_CHAR_INFO[ch];
    if (info) {
      decoded += info.base;
      if (info.tone !== 0 && tone === 0) tone = info.tone;
    } else {
      decoded += ch;
    }
  }
  decoded = decoded.replace(/^'+|'+$/g, '');

  let isErhua = trailingR;
  if (!isErhua && decoded.length > 2 && decoded.endsWith("'r")) {
    isErhua = true;
    decoded = decoded.slice(0, -2);
  } else if (!isErhua && decoded.length > 1 && decoded !== 'er' && decoded.endsWith('r')) {
    isErhua = true;
    decoded = decoded.slice(0, -1);
  }
  if (!decoded) {
    return { raw, initial: '', final: '', bare: '', tone, isErhua, isValid: false };
  }

  if (INTERJECTIONS.has(decoded)) {
    return {
      raw,
      initial: decoded.startsWith('h') ? 'h' : '',
      final: decoded.startsWith('h') ? decoded.slice(1) : decoded,
      bare: decoded,
      tone,
      isErhua,
      isValid: true
    };
  }

  let initial = '';
  let final = decoded;
  if (decoded.startsWith('zh') || decoded.startsWith('ch') || decoded.startsWith('sh')) {
    initial = decoded.slice(0, 2);
    final = decoded.slice(2);
  } else if (decoded.length >= 2 && ONE_CHAR_INITIALS.has(decoded[0])) {
    initial = decoded[0];
    final = decoded.slice(1);
  }

  if (PALATALS.has(initial) && final.startsWith('u')) {
    final = 'v' + final.slice(1);
  }

  return { raw, initial, final, bare: decoded, tone, isErhua, isValid: VALID_FINALS.has(final) };
}

export function formatPinyinSyllable(
  parsed: Pick<ParsedPinyinSyllable, 'bare' | 'tone' | 'isErhua'>,
  format: PinyinFormat,
  neutralMark: NeutralToneMark = 'none'
): string {
  const { bare, tone, isErhua } = parsed;
  if (!bare) return '';
  const orthoBare = /^[jqx]v/.test(bare) ? bare[0] + 'u' + bare.slice(2) : bare;
  // Distinguish zero-initial e + erhua (e.g. 鹅儿 -> é'r) from independent syllable er (儿 -> ér)
  const rSuffix = isErhua ? (orthoBare === 'e' ? "'r" : 'r') : '';

  if (format === 'toneless') return orthoBare.replace(/v/g, 'ü') + rSuffix;
  if (format === 'tone-numbers' || format === 'tone-numbers-v') {
    const base = format === 'tone-numbers-v' ? orthoBare : orthoBare.replace(/v/g, 'ü');
    const digit = tone >= 1 && tone <= 4 ? String(tone) : neutralMark === 'zero' ? '0' : '';
    return base + rSuffix + digit;
  }
  if (tone === 0) return orthoBare.replace(/v/g, 'ü') + rSuffix;

  const chars = Array.from(orthoBare);
  let targetIdx = -1;
  for (const v of ['a', 'o', 'e', 'ê']) {
    const idx = chars.indexOf(v);
    if (idx !== -1) { targetIdx = idx; break; }
  }
  if (targetIdx === -1) {
    const iu = orthoBare.indexOf('iu');
    const ui = orthoBare.indexOf('ui');
    if (iu !== -1) targetIdx = iu + 1;
    else if (ui !== -1) targetIdx = ui + 1;
  }
  if (targetIdx === -1) {
    for (const v of ['i', 'u', 'v', 'n', 'm']) {
      const idx = chars.indexOf(v);
      if (idx !== -1) { targetIdx = idx; break; }
    }
  }
  if (targetIdx !== -1 && VOWEL_TONE_MARKS[chars[targetIdx]]) {
    chars[targetIdx] = VOWEL_TONE_MARKS[chars[targetIdx]][tone];
  }
  return chars.join('').replace(/v/g, 'ü') + rSuffix;
}

// ---------------------------------------------------------------------------
// IPA Tone Suffixes, Initials & Finals
// ---------------------------------------------------------------------------

const TONE_TABLES: Record<Exclude<IpaToneStyle, 'none'>, readonly [string, string, string, string, string]> = {
  'chao-contour': ['', '˥˥', '˧˥', '˨˩˦', '˥˩'],
  'chao-single': ['', '˥', '˧˥', '˨˩˦', '˥˩'],
  superscript: ['', '⁵⁵', '³⁵', '²¹⁴', '⁵¹'],
  digits: ['', '55', '35', '214', '51']
};

const CHAO_NEUTRAL_DOTS: Record<MandarinTone, string> = { 0: '꜋', 1: '꜋', 2: '꜊', 3: '꜉', 4: '꜌' };

export function formatIpaTone(
  tone: MandarinTone,
  style: IpaToneStyle,
  neutralMark: NeutralToneMark = 'none',
  isHalfThird = false,
  prevTone?: MandarinTone
): string {
  if (style === 'none') return '';
  if (tone === 0) {
    if (neutralMark === 'none') return '';
    if (neutralMark === 'zero') return style === 'superscript' ? '⁰' : '0';
    return style === 'chao-contour' || style === 'chao-single'
      ? CHAO_NEUTRAL_DOTS[prevTone ?? 0]
      : '·';
  }
  if (tone === 3 && isHalfThird) {
    return style === 'superscript' ? '²¹' : style === 'digits' ? '21' : '˨˩';
  }
  return TONE_TABLES[style][tone];
}

const SIMPLE_INITIAL_IPA: Record<string, string> = {
  b: 'p', p: 'pʰ', m: 'm', f: 'f', d: 't', t: 'tʰ', n: 'n', l: 'l',
  g: 'k', k: 'kʰ', h: 'x', x: 'ɕ', s: 's', sh: 'ʂ'
};

const VOICED_NEUTRAL_SIMPLE_INITIAL_IPA: Record<string, string> = {
  b: 'b',
  d: 'd',
  g: 'ɡ'
};

function mapInitialToIpa(
  initial: string,
  g: IpaGranularConfig,
  voiceInNeutral = false
): string {
  if (!initial) return '';
  if (voiceInNeutral && VOICED_NEUTRAL_SIMPLE_INITIAL_IPA[initial]) {
    return VOICED_NEUTRAL_SIMPLE_INITIAL_IPA[initial];
  }
  if (SIMPLE_INITIAL_IPA[initial]) return SIMPLE_INITIAL_IPA[initial];
  const tie = g.tieBar ? '\u0361' : '';
  const retro = g.retroflex === 'ʈʂ' ? 'ʈ' : 't';
  const voicedRetro = g.retroflex === 'ʈʂ' ? 'ɖ' : 'd';
  switch (initial) {
    case 'j': return voiceInNeutral ? `d${tie}ʑ` : `t${tie}ɕ`;
    case 'q': return `t${tie}ɕʰ`;
    case 'z': return voiceInNeutral ? `d${tie}z` : `t${tie}s`;
    case 'c': return `t${tie}sʰ`;
    case 'zh': return voiceInNeutral ? `${voicedRetro}${tie}ʐ` : `${retro}${tie}ʂ`;
    case 'ch': return `${retro}${tie}ʂʰ`;
    case 'r': return g.rInitial;
    default: return initial;
  }
}

function mapApicalVowel(isRetroflex: boolean, style: IpaGranularConfig['apicalVowel']): string {
  if (style === 'sinological') return isRetroflex ? 'ʅ' : 'ɿ';
  if (style === 'strict-fricative') return isRetroflex ? 'ʐ\u0329' : 'z\u0329';
  return isRetroflex ? 'ɻ\u0329' : 'ɹ\u0329';
}

function mapFinalToIpa(
  parsed: ParsedPinyinSyllable,
  options: IpaConversionOptions
): string {
  const { initial, final, tone, isErhua } = parsed;
  const { preset, granular, zeroInitial } = options;
  const narrow = granular.narrowVowels;
  const glottal =
    initial === '' && zeroInitial === 'glottal' && GLOTTAL_ELIGIBLE_FINALS.has(final) ? 'ʔ' : '';

  if (final === 'm') return 'm\u0329';
  if (final === 'n') return 'n\u0329';
  if (final === 'ng') return 'ŋ\u030d';
  if (final === 'ê') return glottal + 'ɛ';

  // Apical vowels
  const isAlvApical = final === 'i' && ALVEOLARS.has(initial);
  const isRetApical = final === 'i' && RETROFLEXES.has(initial);
  if (isAlvApical || isRetApical) {
    return isErhua ? 'ə˞' : mapApicalVowel(isRetApical, granular.apicalVowel);
  }

  // Labial b/p/m/f + o
  if (final === 'o' && LABIALS.has(initial)) {
    const base = pickTriplet(['uo', 'o', 'uɔ'], preset, narrow);
    return isErhua ? base + '˞' : base;
  }

  // Erhua rhotacization
  if (isErhua) {
    if (initial === '' && ERHUA_YW_FINALS[final]) {
      return pickTriplet(ERHUA_YW_FINALS[final], preset, narrow);
    }
    if (ERHUA_CORE_FINALS[final]) {
      return glottal + pickTriplet(ERHUA_CORE_FINALS[final], preset, narrow);
    }
    return glottal + final + '˞';
  }

  // Tone-conditioned mid-vowel compression in strict narrow mode (T1/T2 compress; T3/T4/T0 preserve)
  if (narrow && (tone === 1 || tone === 2)) {
    if (initial === '' && final === 'you') return 'ju';
    if (initial === '' && final === 'wei') return 'wi';
    if (initial === '' && final === 'wen') return 'wun';
    if (final === 'iu' || final === 'iou') return 'iu';
    if (final === 'ui' || final === 'uei') return 'ui';
    if (final === 'un' || final === 'uen') return 'un';
  }

  if (initial === '' && ZERO_YW_FINALS[final]) {
    return pickTriplet(ZERO_YW_FINALS[final], preset, narrow);
  }
  if (CORE_FINALS[final]) {
    return glottal + pickTriplet(CORE_FINALS[final], preset, narrow);
  }
  return glottal + final;
}

export function pinyinSyllableToIpa(
  input: string | ParsedPinyinSyllable,
  options: IpaConversionOptions
): string {
  const parsed = typeof input === 'string' ? parsePinyinSyllable(input) : input;
  if (!parsed.isValid) return typeof input === 'string' ? input : parsed.raw;

  // For ri in strict-fricative / strict-approximant modes, coordinate initial + apical vowel
  // into a single syllabic segment (ʐ̩ or ɻ̩) to avoid duplicate ʐʐ̩/ɻɻ̩ or contradictory ɻʐ̩/ʐɻ̩.
  const isCoordinatedStrictRi =
    parsed.initial === 'r' &&
    parsed.final === 'i' &&
    !parsed.isErhua &&
    options.granular.apicalVowel !== 'sinological';
  const voiceInNeutral =
    parsed.tone === 0 && Boolean(options.neutralTone.voicingInNeutral);
  const initialIpa = isCoordinatedStrictRi
    ? ''
    : mapInitialToIpa(parsed.initial, options.granular, voiceInNeutral);
  let finalIpa = mapFinalToIpa(parsed, options);

  if (parsed.tone === 0 && options.neutralTone.reduceVowel && !parsed.isErhua) {
    if (parsed.final === 'e') finalIpa = finalIpa.replace('ɤ', 'ə');
    else if (parsed.final === 'a' || parsed.final === 'ya' || parsed.final === 'wa') {
      finalIpa = finalIpa.replace(/a$/, 'ɐ');
    }
  }

  const toneSuffix = formatIpaTone(
    parsed.tone,
    options.toneStyle,
    options.neutralTone.mark,
    Boolean(options.isHalfThird),
    options.prevTone
  );

  const out = initialIpa + finalIpa + toneSuffix;
  return options.granular.scriptG ? out.replace(/g/g, 'ɡ') : out.replace(/ɡ/g, 'g');
}

export function buildIpaOptionsFromConfig(
  config?: MandarinIpaConfigOverrides,
  extra?: { isHalfThird?: boolean; prevTone?: MandarinTone }
): IpaConversionOptions {
  const resolved = createDefaultMandarinConfig(config);
  return {
    preset: resolved.ipaPreset,
    toneStyle: resolved.ipaToneStyle,
    neutralTone: resolved.neutralTone,
    zeroInitial: resolved.zeroInitial,
    granular: resolved.ipaGranular,
    isHalfThird: extra?.isHalfThird,
    prevTone: extra?.prevTone
  };
}
