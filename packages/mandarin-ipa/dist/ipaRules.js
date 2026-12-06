import { createDefaultMandarinConfig } from './types.js';
// ---------------------------------------------------------------------------
// Tone Diacritic Tables & Prototype-Safe Helpers
// ---------------------------------------------------------------------------
function createNullProtoMap(entries) {
    return Object.freeze(Object.assign(Object.create(null), entries));
}
const COMBINING_DIACRITIC_RE = /[\u0300-\u036f]/;
/**
 * Normalize Unicode combining marks for Pinyin:
 * handles NFD inputs and reversed combining order (e.g. `u\u0304\u0308` -> `ǖ`, `e\u0304\u0302` -> `ê\u0304`).
 * Fast-path: pure ASCII or already-composed NFC strings without combining marks return immediately.
 */
function normalizePinyinUnicode(input) {
    if (!COMBINING_DIACRITIC_RE.test(input))
        return input;
    return input
        .normalize('NFD')
        .replace(/([uU])([\u0304\u0301\u030c\u0300])\u0308/g, '$1\u0308$2')
        .replace(/([eE])([\u0304\u0301\u030c\u0300])\u0302/g, '$1\u0302$2')
        .normalize('NFC');
}
const COMBINING_TONE_MAP = createNullProtoMap({
    '\u0304': 1,
    '\u0301': 2,
    '\u030c': 3,
    '\u0300': 4
});
const TONE_CHAR_INFO = createNullProtoMap({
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
});
const VOWEL_TONE_MARKS = createNullProtoMap({
    a: ['a', 'ā', 'á', 'ǎ', 'à'],
    o: ['o', 'ō', 'ó', 'ǒ', 'ò'],
    e: ['e', 'ē', 'é', 'ě', 'è'],
    i: ['i', 'ī', 'í', 'ǐ', 'ì'],
    u: ['u', 'ū', 'ú', 'ǔ', 'ù'],
    v: ['ü', 'ǖ', 'ǘ', 'ǚ', 'ǜ'],
    ê: ['ê', 'ê\u0304', 'ế', 'ê\u030c', 'ề'],
    n: ['n', 'n\u0304', 'ń', 'ň', 'ǹ'],
    m: ['m', 'm\u0304', 'ḿ', 'm\u030c', 'm\u0300']
});
const ONE_CHAR_INITIALS = new Set('bpmfdtnlgkhjqxrzcs'.split(''));
const LABIALS = new Set(['b', 'p', 'm', 'f']);
const PALATALS = new Set(['j', 'q', 'x']);
const ALVEOLARS = new Set(['z', 'c', 's']);
const RETROFLEXES = new Set(['zh', 'ch', 'sh', 'r']);
const INTERJECTIONS = new Set(['m', 'n', 'ng', 'hm', 'hng', 'ê']);
// Strict Mandarin (initial -> allowed finals) phonotactic table covering all ~415 standard Putonghua
// syllables plus attested dictionary/dialectal syllables (lo, dei, fiao, biang, nia, cei, etc.).
// Palatal finals use normalized 'v'/'ve'/'van'/'vn' keys.
const VALID_FINALS_BY_INITIAL = new Map([
    [
        '',
        new Set([
            'a', 'o', 'e', 'er', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng',
            'yi', 'ya', 'ye', 'yao', 'you', 'yan', 'yin', 'yang', 'ying', 'yong', 'yo',
            'yu', 'yue', 'yuan', 'yun',
            'wu', 'wa', 'wo', 'wai', 'wei', 'wan', 'wen', 'wang', 'weng'
        ])
    ],
    ['b', new Set(['a', 'o', 'ai', 'ei', 'ao', 'an', 'en', 'ang', 'eng', 'i', 'ie', 'iao', 'ian', 'in', 'iang', 'ing', 'u'])],
    ['p', new Set(['a', 'o', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'i', 'ie', 'iao', 'ian', 'in', 'ing', 'u'])],
    ['m', new Set(['a', 'o', 'e', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'i', 'ie', 'iao', 'iu', 'ian', 'in', 'ing', 'u'])],
    ['f', new Set(['a', 'o', 'ei', 'ou', 'an', 'en', 'ang', 'eng', 'iao', 'u'])],
    ['d', new Set(['a', 'e', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong', 'i', 'ia', 'ie', 'iao', 'iu', 'ian', 'ing', 'u', 'uo', 'ui', 'uan', 'un'])],
    ['t', new Set(['a', 'e', 'ai', 'ei', 'ao', 'ou', 'an', 'ang', 'eng', 'ong', 'i', 'ie', 'iao', 'ian', 'ing', 'u', 'uo', 'ui', 'uan', 'un'])],
    ['n', new Set(['a', 'e', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong', 'i', 'ia', 'ie', 'iao', 'iu', 'ian', 'in', 'iang', 'ing', 'u', 'uo', 'uan', 'un', 'v', 've'])],
    ['l', new Set(['a', 'o', 'e', 'ai', 'ei', 'ao', 'ou', 'an', 'ang', 'eng', 'ong', 'i', 'ia', 'ie', 'iao', 'iu', 'ian', 'in', 'iang', 'ing', 'u', 'uo', 'uan', 'un', 'v', 've'])],
    ['g', new Set(['a', 'e', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong', 'u', 'ua', 'uo', 'uai', 'ui', 'uan', 'un', 'uang'])],
    ['k', new Set(['a', 'e', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong', 'u', 'ua', 'uo', 'uai', 'ui', 'uan', 'un', 'uang'])],
    ['h', new Set(['a', 'e', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong', 'u', 'ua', 'uo', 'uai', 'ui', 'uan', 'un', 'uang'])],
    ['j', new Set(['i', 'ia', 'ie', 'iao', 'iu', 'ian', 'in', 'iang', 'ing', 'iong', 'v', 've', 'van', 'vn'])],
    ['q', new Set(['i', 'ia', 'ie', 'iao', 'iu', 'ian', 'in', 'iang', 'ing', 'iong', 'v', 've', 'van', 'vn'])],
    ['x', new Set(['i', 'ia', 'ie', 'iao', 'iu', 'ian', 'in', 'iang', 'ing', 'iong', 'v', 've', 'van', 'vn'])],
    ['zh', new Set(['a', 'e', 'i', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong', 'u', 'ua', 'uo', 'uai', 'ui', 'uan', 'un', 'uang'])],
    ['ch', new Set(['a', 'e', 'i', 'ai', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong', 'u', 'ua', 'uo', 'uai', 'ui', 'uan', 'un', 'uang'])],
    ['sh', new Set(['a', 'e', 'i', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'u', 'ua', 'uo', 'uai', 'ui', 'uan', 'un', 'uang'])],
    ['r', new Set(['e', 'i', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong', 'u', 'ua', 'uo', 'ui', 'uan', 'un'])],
    ['z', new Set(['a', 'e', 'i', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong', 'u', 'uo', 'ui', 'uan', 'un'])],
    ['c', new Set(['a', 'e', 'i', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong', 'u', 'uo', 'ui', 'uan', 'un'])],
    ['s', new Set(['a', 'e', 'i', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong', 'u', 'uo', 'ui', 'uan', 'un'])]
]);
const ZERO_YW_FINALS = createNullProtoMap({
    yi: ['i', 'i', 'i'], ya: ['ja', 'ja', 'ja'], ye: ['jɛ', 'je', 'jɛ'],
    yao: ['jau', 'jau', 'jɑʊ'], you: ['jou', 'jou', 'joʊ'], yan: ['jɛn', 'jan', 'jɛn'],
    yin: ['in', 'in', 'in'], yang: ['jaŋ', 'jaŋ', 'jɑŋ'], ying: ['iŋ', 'iŋ', 'iŋ'],
    yong: ['ɥuŋ', 'ɥuŋ', 'ɥʊŋ'], yo: ['jo', 'jo', 'jɔ'],
    yu: ['y', 'y', 'y'], yue: ['ɥɛ', 'ɥe', 'ɥɛ'], yuan: ['ɥɛn', 'ɥan', 'ɥɛn'], yun: ['yn', 'yn', 'yn'],
    wu: ['u', 'u', 'u'], wa: ['wa', 'wa', 'wa'], wo: ['wo', 'wo', 'wɔ'],
    wai: ['wai', 'wai', 'waɪ'], wei: ['wei', 'wei', 'weɪ'], wan: ['wan', 'wan', 'wan'],
    wen: ['wən', 'wən', 'wən'], wang: ['waŋ', 'waŋ', 'wɑŋ'], weng: ['wəŋ', 'wəŋ', 'wəŋ'],
    er: ['ɚ', 'ɚ', 'ɑɻ']
});
const CORE_FINALS = createNullProtoMap({
    a: ['a', 'a', 'a'], o: ['o', 'o', 'ɔ'], e: ['ɤ', 'ɤ', 'ɤ'],
    i: ['i', 'i', 'i'], u: ['u', 'u', 'u'], v: ['y', 'y', 'y'],
    ai: ['ai', 'ai', 'aɪ'], ei: ['ei', 'ei', 'eɪ'], ao: ['au', 'au', 'ɑʊ'], ou: ['ou', 'ou', 'oʊ'],
    an: ['an', 'an', 'an'], en: ['ən', 'ən', 'ən'], ang: ['aŋ', 'aŋ', 'ɑŋ'], eng: ['əŋ', 'əŋ', 'əŋ'],
    ong: ['uŋ', 'uŋ', 'ʊŋ'],
    ia: ['ia', 'ia', 'ia'], ie: ['iɛ', 'ie', 'iɛ'], iao: ['iau', 'iau', 'iɑʊ'],
    iu: ['iou', 'iou', 'ioʊ'], iou: ['iou', 'iou', 'ioʊ'],
    ian: ['iɛn', 'ian', 'iɛn'], in: ['in', 'in', 'in'], iang: ['iaŋ', 'iaŋ', 'iɑŋ'],
    ing: ['iŋ', 'iŋ', 'iŋ'], iong: ['yuŋ', 'yuŋ', 'yʊŋ'],
    ua: ['ua', 'ua', 'ua'], uo: ['uo', 'uo', 'uɔ'], uai: ['uai', 'uai', 'uaɪ'],
    ui: ['uei', 'uei', 'ueɪ'], uei: ['uei', 'uei', 'ueɪ'],
    uan: ['uan', 'uan', 'uan'], un: ['uən', 'uən', 'uən'], uen: ['uən', 'uən', 'uən'],
    uang: ['uaŋ', 'uaŋ', 'uɑŋ'], ueng: ['uəŋ', 'uəŋ', 'uəŋ'],
    ve: ['yɛ', 'ye', 'yɛ'], van: ['yɛn', 'yan', 'yɛn'], vn: ['yn', 'yn', 'yn']
});
// Finals taking optional glottal onset ʔ in zero-initial position
const GLOTTAL_ELIGIBLE_FINALS = new Set([
    'a', 'o', 'e', 'ê', 'er', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng'
]);
// Erhua final table: [sinological, broad, narrow]
const ERHUA_YW_FINALS = createNullProtoMap({
    yi: ['iə˞', 'iə˞', 'iə˞'], ya: ['ja˞', 'ja˞', 'ja˞'], ye: ['jɛ˞', 'je˞', 'jɛ˞'],
    yao: ['jau˞', 'jau˞', 'jɑʊ˞'], you: ['jou˞', 'jou˞', 'joʊ˞'], yan: ['ja˞', 'ja˞', 'ja˞'],
    yin: ['iə˞', 'iə˞', 'iə˞'], yang: ['ja\u0303˞', 'ja\u0303˞', 'jɑ\u0303˞'],
    ying: ['iə\u0303˞', 'iə\u0303˞', 'iə\u0303˞'], yong: ['ɥu\u0303˞', 'ɥu\u0303˞', 'ɥʊ\u0303˞'],
    yo: ['jo˞', 'jo˞', 'jɔ˞'],
    yu: ['yə˞', 'yə˞', 'yə˞'], yue: ['ɥɛ˞', 'ɥe˞', 'ɥɛ˞'], yuan: ['ɥa˞', 'ɥa˞', 'ɥa˞'],
    yun: ['yə˞', 'yə˞', 'yə˞'], wu: ['u˞', 'u˞', 'u˞'], wa: ['wa˞', 'wa˞', 'wa˞'],
    wo: ['wo˞', 'wo˞', 'wɔ˞'], wai: ['wa˞', 'wa˞', 'wa˞'], wei: ['wə˞', 'wə˞', 'wə˞'],
    wan: ['wa˞', 'wa˞', 'wa˞'], wen: ['wə˞', 'wə˞', 'wə˞'],
    wang: ['wa\u0303˞', 'wa\u0303˞', 'wɑ\u0303˞'], weng: ['wə\u0303˞', 'wə\u0303˞', 'wə\u0303˞']
});
const ERHUA_CORE_FINALS = createNullProtoMap({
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
    ong: ['u\u0303˞', 'u\u0303˞', 'ʊ\u0303˞'], iong: ['yu\u0303˞', 'yu\u0303˞', 'yʊ\u0303˞'],
    er: ['ɚ', 'ɚ', 'ɑɻ']
});
function pickTriplet(t, preset, narrow) {
    return narrow ? t[2] : preset === 'broad' ? t[1] : t[0];
}
// ---------------------------------------------------------------------------
// Syllable Parsing & Formatting
// ---------------------------------------------------------------------------
export function countPinyinToneDiacritics(input) {
    if (typeof input !== 'string' || !input)
        return 0;
    const s = normalizePinyinUnicode(input).toLowerCase();
    let count = 0;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (COMBINING_TONE_MAP[ch] !== undefined) {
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
export function parsePinyinSyllable(input) {
    if (typeof input !== 'string') {
        return { raw: '', initial: '', final: '', bare: '', tone: 0, isErhua: false, isValid: false };
    }
    const raw = input.trim();
    if (!raw) {
        return { raw, initial: '', final: '', bare: '', tone: 0, isErhua: false, isValid: false };
    }
    let s = normalizePinyinUnicode(raw).toLowerCase().replace(/u:/g, 'v');
    let hasNumericTone = false;
    let numericTone = 0;
    let trailingR = false;
    if (s.length > 3 && /[0-5]'r$/.test(s)) {
        trailingR = true;
        hasNumericTone = true;
        const d = Number(s[s.length - 3]);
        numericTone = (d >= 1 && d <= 4 ? d : 0);
        s = s.slice(0, -3);
    }
    else if (s.length > 2 && /[0-5]r$/.test(s)) {
        trailingR = true;
        hasNumericTone = true;
        const d = Number(s[s.length - 2]);
        numericTone = (d >= 1 && d <= 4 ? d : 0);
        s = s.slice(0, -2);
    }
    else if (/[0-5]$/.test(s)) {
        hasNumericTone = true;
        const d = Number(s[s.length - 1]);
        numericTone = (d >= 1 && d <= 4 ? d : 0);
        s = s.slice(0, -1);
    }
    let diacriticCount = 0;
    let diacriticTone = 0;
    let toneCarrierBase = '';
    let decoded = '';
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        const combTone = COMBINING_TONE_MAP[ch];
        if (combTone !== undefined) {
            const prevBase = decoded.length > 0 ? decoded[decoded.length - 1] : '';
            if (prevBase === 'ê' || prevBase === 'm' || prevBase === 'n') {
                diacriticCount++;
                diacriticTone = combTone;
                toneCarrierBase = prevBase;
                continue;
            }
            // Stray combining tone mark on non-carrier character -> keep so validation rejects it
            decoded += ch;
            continue;
        }
        const info = TONE_CHAR_INFO[ch];
        if (info) {
            decoded += info.base;
            if (info.tone !== 0) {
                diacriticCount++;
                diacriticTone = info.tone;
                toneCarrierBase = info.base;
            }
        }
        else {
            decoded += ch;
        }
    }
    // Reject multiple tone diacritics (e.g. bāò, xīān) or conflicting diacritic + numeric tone (e.g. mā2, mā0, ê̄2)
    if (diacriticCount > 1 || (diacriticCount === 1 && hasNumericTone && diacriticTone !== numericTone)) {
        return { raw, initial: '', final: '', bare: '', tone: 0, isErhua: false, isValid: false };
    }
    const tone = diacriticCount > 0 ? diacriticTone : numericTone;
    let isErhua = trailingR;
    if (!isErhua && decoded.length > 2 && decoded.endsWith("'r")) {
        isErhua = true;
        decoded = decoded.slice(0, -2);
    }
    else if (!isErhua && decoded.length > 1 && decoded !== 'er' && decoded.endsWith('r')) {
        isErhua = true;
        decoded = decoded.slice(0, -1);
    }
    if (!decoded) {
        return { raw, initial: '', final: '', bare: '', tone, isErhua, isValid: false };
    }
    // Reject stray apostrophes anywhere in the decoded syllable (e.g. '''a''', 'a, a', xi'an)
    if (decoded.includes("'")) {
        return { raw, initial: '', final: '', bare: '', tone, isErhua, isValid: false };
    }
    if (INTERJECTIONS.has(decoded)) {
        // Disallow erhua on interjections / syllabic nasals (e.g. Mr, nr, hmr, ngr, hngr, êr)
        if (isErhua) {
            return { raw, initial: '', final: '', bare: '', tone, isErhua, isValid: false };
        }
        return {
            raw,
            initial: decoded.startsWith('h') ? 'h' : '',
            final: decoded.startsWith('h') ? decoded.slice(1) : decoded,
            bare: decoded,
            tone,
            isErhua: false,
            isValid: true
        };
    }
    // Nasal consonants (m/n) may only bear tone diacritics in syllabic nasal interjections
    if (toneCarrierBase === 'm' || toneCarrierBase === 'n') {
        return { raw, initial: '', final: '', bare: '', tone, isErhua, isValid: false };
    }
    // Normalize non-standard zero-initial yv/yve/yvan/yvn (yü/yüe/yüan/yün) to canonical yu/yue/yuan/yun
    if (decoded.startsWith('yv')) {
        decoded = 'yu' + decoded.slice(2);
    }
    let initial = '';
    let final = decoded;
    if (decoded.startsWith('zh') || decoded.startsWith('ch') || decoded.startsWith('sh')) {
        initial = decoded.slice(0, 2);
        final = decoded.slice(2);
    }
    else if (decoded.length >= 2 && ONE_CHAR_INITIALS.has(decoded[0])) {
        initial = decoded[0];
        final = decoded.slice(1);
    }
    let canonicalBare = decoded;
    if (PALATALS.has(initial) && (final.startsWith('u') || final.startsWith('v'))) {
        // Keep canonical orthographic bare with 'u' (ju/jue/juan/jun) and phonological final with 'v'
        canonicalBare = initial + 'u' + final.slice(1);
        final = 'v' + final.slice(1);
    }
    const allowedFinals = VALID_FINALS_BY_INITIAL.get(initial);
    const isValid = Boolean(allowedFinals && allowedFinals.has(final));
    return { raw, initial, final, bare: canonicalBare, tone, isErhua, isValid };
}
export function formatPinyinSyllable(parsed, format, neutralMark = 'none') {
    if (!parsed || typeof parsed.bare !== 'string' || !parsed.bare)
        return '';
    const { bare, tone, isErhua } = parsed;
    const normalizedBare = normalizePinyinUnicode(bare).replace(/u:/gi, 'v').replace(/ü/gi, 'v');
    const orthoBare = /^[jqxy]v/.test(normalizedBare)
        ? normalizedBare[0] + 'u' + normalizedBare.slice(2)
        : normalizedBare;
    // Distinguish zero-initial e + erhua (e.g. 鹅儿 -> é'r) from independent syllable er (儿 -> ér)
    const rSuffix = isErhua ? (orthoBare === 'e' ? "'r" : 'r') : '';
    if (format === 'toneless')
        return orthoBare.replace(/v/g, 'ü') + rSuffix;
    if (format === 'tone-numbers' || format === 'tone-numbers-v') {
        const base = format === 'tone-numbers-v' ? orthoBare : orthoBare.replace(/v/g, 'ü');
        const digit = tone >= 1 && tone <= 4 ? String(tone) : neutralMark === 'zero' ? '0' : '';
        return base + rSuffix + digit;
    }
    if (tone < 1 || tone > 4)
        return orthoBare.replace(/v/g, 'ü') + rSuffix;
    const chars = Array.from(orthoBare);
    let targetIdx = -1;
    for (const v of ['a', 'o', 'e', 'ê']) {
        const idx = chars.indexOf(v);
        if (idx !== -1) {
            targetIdx = idx;
            break;
        }
    }
    if (targetIdx === -1) {
        const iu = orthoBare.indexOf('iu');
        const ui = orthoBare.indexOf('ui');
        if (iu !== -1)
            targetIdx = iu + 1;
        else if (ui !== -1)
            targetIdx = ui + 1;
    }
    if (targetIdx === -1) {
        for (const v of ['i', 'u', 'v', 'n', 'm']) {
            const idx = chars.indexOf(v);
            if (idx !== -1) {
                targetIdx = idx;
                break;
            }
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
const TONE_TABLES = createNullProtoMap({
    'chao-contour': ['', '˥˥', '˧˥', '˨˩˦', '˥˩'],
    'chao-single': ['', '˥', '˧˥', '˨˩˦', '˥˩'],
    superscript: ['', '⁵⁵', '³⁵', '²¹⁴', '⁵¹'],
    digits: ['', '55', '35', '214', '51']
});
const CHAO_NEUTRAL_DOTS = createNullProtoMap({
    0: '꜋', 1: '꜋', 2: '꜊', 3: '꜉', 4: '꜌'
});
export function formatIpaTone(tone, style, neutralMark = 'none', isHalfThird = false, prevTone) {
    if (style === 'none')
        return '';
    const hasStyle = TONE_TABLES[style] !== undefined;
    const resolvedStyle = hasStyle
        ? style
        : 'chao-contour';
    const table = TONE_TABLES[resolvedStyle];
    if (tone === 0) {
        if (neutralMark === 'none')
            return '';
        if (neutralMark === 'zero')
            return resolvedStyle === 'superscript' ? '⁰' : '0';
        if (neutralMark === 'dot') {
            return resolvedStyle === 'chao-contour' || resolvedStyle === 'chao-single'
                ? (CHAO_NEUTRAL_DOTS[prevTone ?? 0] ?? CHAO_NEUTRAL_DOTS[0])
                : '·';
        }
        return '';
    }
    if (tone === 3 && isHalfThird) {
        return resolvedStyle === 'superscript' ? '²¹' : resolvedStyle === 'digits' ? '21' : '˨˩';
    }
    return table[tone] ?? '';
}
const SIMPLE_INITIAL_IPA = createNullProtoMap({
    b: 'p', p: 'pʰ', m: 'm', f: 'f', d: 't', t: 'tʰ', n: 'n', l: 'l',
    g: 'k', k: 'kʰ', h: 'x', x: 'ɕ', s: 's', sh: 'ʂ'
});
const VOICED_NEUTRAL_SIMPLE_INITIAL_IPA = createNullProtoMap({
    b: 'b',
    d: 'd',
    g: 'ɡ'
});
function mapInitialToIpa(initial, g, voiceInNeutral = false) {
    if (!initial)
        return '';
    if (voiceInNeutral && VOICED_NEUTRAL_SIMPLE_INITIAL_IPA[initial]) {
        return VOICED_NEUTRAL_SIMPLE_INITIAL_IPA[initial];
    }
    if (SIMPLE_INITIAL_IPA[initial])
        return SIMPLE_INITIAL_IPA[initial];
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
function mapApicalVowel(isRetroflex, style) {
    if (style === 'sinological')
        return isRetroflex ? 'ʅ' : 'ɿ';
    if (style === 'strict-fricative')
        return isRetroflex ? 'ʐ\u0329' : 'z\u0329';
    return isRetroflex ? 'ɻ\u0329' : 'ɹ\u0329';
}
function mapFinalToIpa(parsed, options) {
    const { initial, final, tone, isErhua } = parsed;
    const { preset, granular, zeroInitial } = options;
    const narrow = granular.narrowVowels;
    const glottal = initial === '' && zeroInitial === 'glottal' && GLOTTAL_ELIGIBLE_FINALS.has(final) ? 'ʔ' : '';
    if (final === 'm')
        return 'm\u0329';
    if (final === 'n')
        return 'n\u0329';
    if (final === 'ng')
        return 'ŋ\u030d';
    if (final === 'ê')
        return glottal + 'ɛ';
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
            return glottal + pickTriplet(ERHUA_YW_FINALS[final], preset, narrow);
        }
        if (ERHUA_CORE_FINALS[final]) {
            return glottal + pickTriplet(ERHUA_CORE_FINALS[final], preset, narrow);
        }
        return glottal + final + '˞';
    }
    // Tone-conditioned mid-vowel compression in strict narrow mode (T1/T2 compress after consonant initials;
    // zero-initial you/wei/wen and T3/T4/T0 preserve the mid vowel)
    if (narrow && initial !== '' && (tone === 1 || tone === 2)) {
        if (final === 'iu' || final === 'iou')
            return 'iu';
        if (final === 'ui' || final === 'uei')
            return 'ui';
        if (final === 'un' || final === 'uen')
            return 'un';
    }
    if (initial === '' && ZERO_YW_FINALS[final]) {
        return glottal + pickTriplet(ZERO_YW_FINALS[final], preset, narrow);
    }
    if (CORE_FINALS[final]) {
        return glottal + pickTriplet(CORE_FINALS[final], preset, narrow);
    }
    return glottal + final;
}
export function pinyinSyllableToIpa(input, options) {
    const parsed = typeof input === 'string' ? parsePinyinSyllable(input) : input;
    if (!parsed || !parsed.isValid)
        return typeof input === 'string' ? input : (parsed?.raw ?? '');
    // For ri in strict-fricative / strict-approximant modes, coordinate initial + apical vowel
    // into a single syllabic segment (ʐ̩ or ɻ̩) to avoid duplicate ʐʐ̩/ɻɻ̩ or contradictory ɻʐ̩/ʐɻ̩.
    const isCoordinatedStrictRi = parsed.initial === 'r' &&
        parsed.final === 'i' &&
        !parsed.isErhua &&
        options.granular.apicalVowel !== 'sinological';
    const isInterjectionH = parsed.initial === 'h' && (parsed.final === 'm' || parsed.final === 'ng');
    const voiceInNeutral = parsed.tone === 0 && Boolean(options.neutralTone.voicingInNeutral);
    const initialIpa = isCoordinatedStrictRi
        ? ''
        : isInterjectionH
            ? 'h'
            : mapInitialToIpa(parsed.initial, options.granular, voiceInNeutral);
    let finalIpa = mapFinalToIpa(parsed, options);
    if (parsed.tone === 0 && options.neutralTone.reduceVowel && !parsed.isErhua) {
        if (parsed.final === 'e') {
            finalIpa = finalIpa.replace('ɤ', 'ə');
        }
        else if (parsed.final === 'a' ||
            parsed.final === 'ya' ||
            parsed.final === 'wa' ||
            parsed.final === 'ia' ||
            parsed.final === 'ua') {
            finalIpa = finalIpa.replace(/a$/, 'ɐ');
        }
    }
    const toneSuffix = formatIpaTone(parsed.tone, options.toneStyle, options.neutralTone.mark, Boolean(options.isHalfThird), options.prevTone);
    const out = initialIpa + finalIpa + toneSuffix;
    return options.granular.scriptG ? out.replace(/g/g, 'ɡ') : out.replace(/ɡ/g, 'g');
}
export function buildIpaOptionsFromConfig(config, extra) {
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
