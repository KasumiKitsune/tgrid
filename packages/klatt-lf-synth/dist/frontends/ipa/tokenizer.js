export const DEFAULT_IPA_MODIFIERS = Object.freeze({
    aspirated: false,
    breathy: false,
    creaky: false,
    voiceless: false,
    nasalized: false,
    labialized: false,
    palatalized: false,
    velarized: false,
    pharyngealized: false,
    rhotic: false,
    unreleased: false,
    syllabic: false,
    nonSyllabic: false,
    centralized: false,
    dental: false,
    advanced: false,
    retracted: false,
    lengthMul: 1.0,
});
const VOWEL_OPENNESS = Object.freeze({
    // Open (6)
    a: 6.0,
    'ɑ': 6.0,
    'ᴀ': 6.0,
    'æ': 5.8,
    'ɶ': 5.8,
    'ɒ': 5.8,
    'ɐ': 5.6,
    // Open-mid (5)
    'ɛ': 5.0,
    'œ': 5.0,
    'ɜ': 5.0,
    'ɞ': 5.0,
    'ʌ': 5.0,
    'ɔ': 5.0,
    'ᴇ': 4.8,
    // Close-mid / Mid (4)
    e: 4.0,
    'ø': 4.0,
    'ɘ': 4.0,
    'ɵ': 4.0,
    'ɤ': 4.0,
    o: 4.0,
    'ə': 3.8,
    'ɚ': 3.8,
    // Near-close (3)
    'ɪ': 3.0,
    'ʏ': 3.0,
    'ʊ': 3.0,
    // Close (2)
    i: 2.0,
    y: 2.0,
    'ɨ': 2.0,
    'ʉ': 2.0,
    'ɯ': 2.0,
    'ɯᵝ': 2.0,
    u: 2.0,
    // Sinological apical vowels (1.6)
    'ɿ': 1.6,
    'ʅ': 1.6,
    'ʮ': 1.6,
    'ʯ': 1.6,
});
const HIGH_MEDIAL_VOWELS = new Set([
    'i', 'y', 'ɨ', 'ʉ', 'ɯ', 'ɯᵝ', 'u', 'ɪ', 'ʏ', 'ʊ',
]);
const CONSONANT_INVENTORY = Object.freeze({
    // Stops (oral, glottal, implosive, prenasalized)
    p: { category: 'stop', voiced: false },
    b: { category: 'stop', voiced: true },
    t: { category: 'stop', voiced: false },
    d: { category: 'stop', voiced: true },
    'ʈ': { category: 'stop', voiced: false },
    'ɖ': { category: 'stop', voiced: true },
    'ȶ': { category: 'stop', voiced: false },
    'ȡ': { category: 'stop', voiced: true },
    c: { category: 'stop', voiced: false },
    'ɟ': { category: 'stop', voiced: true },
    k: { category: 'stop', voiced: false },
    'ɡ': { category: 'stop', voiced: true },
    q: { category: 'stop', voiced: false },
    'ɢ': { category: 'stop', voiced: true },
    'ʡ': { category: 'stop', voiced: false },
    'ʔ': { category: 'stop', voiced: false },
    'ɓ': { category: 'stop', voiced: true },
    'ɗ': { category: 'stop', voiced: true },
    'ʄ': { category: 'stop', voiced: true },
    'ɠ': { category: 'stop', voiced: true },
    'ʛ': { category: 'stop', voiced: true },
    'ᵐb': { category: 'stop', voiced: true },
    'ⁿd': { category: 'stop', voiced: true },
    'ᵑɡ': { category: 'stop', voiced: true },
    kp: { category: 'stop', voiced: false },
    'ɡb': { category: 'stop', voiced: true },
    // Nasals
    m: { category: 'nasal', voiced: true },
    'ɱ': { category: 'nasal', voiced: true },
    n: { category: 'nasal', voiced: true },
    'ɳ': { category: 'nasal', voiced: true },
    'ȵ': { category: 'nasal', voiced: true },
    'ɲ': { category: 'nasal', voiced: true },
    'ŋ': { category: 'nasal', voiced: true },
    'ɴ': { category: 'nasal', voiced: true },
    // Trills
    'ʙ': { category: 'trill', voiced: true },
    r: { category: 'trill', voiced: true },
    'ʀ': { category: 'trill', voiced: true },
    // Taps / Flaps
    'ⱱ': { category: 'tap', voiced: true },
    'ɾ': { category: 'tap', voiced: true },
    'ɽ': { category: 'tap', voiced: true },
    'ɺ': { category: 'tap', voiced: true },
    // Fricatives (central & lateral)
    'ɸ': { category: 'fricative', voiced: false },
    'β': { category: 'fricative', voiced: true },
    f: { category: 'fricative', voiced: false },
    v: { category: 'fricative', voiced: true },
    'θ': { category: 'fricative', voiced: false },
    'ð': { category: 'fricative', voiced: true },
    s: { category: 'fricative', voiced: false },
    z: { category: 'fricative', voiced: true },
    'ʃ': { category: 'fricative', voiced: false },
    'ʒ': { category: 'fricative', voiced: true },
    'ʂ': { category: 'fricative', voiced: false },
    'ʐ': { category: 'fricative', voiced: true },
    'ɕ': { category: 'fricative', voiced: false },
    'ʑ': { category: 'fricative', voiced: true },
    'ç': { category: 'fricative', voiced: false },
    'ʝ': { category: 'fricative', voiced: true },
    x: { category: 'fricative', voiced: false },
    'ɣ': { category: 'fricative', voiced: true },
    'χ': { category: 'fricative', voiced: false },
    'ʁ': { category: 'fricative', voiced: true },
    'ħ': { category: 'fricative', voiced: false },
    'ʕ': { category: 'fricative', voiced: true },
    'ʜ': { category: 'fricative', voiced: false },
    'ʢ': { category: 'fricative', voiced: true },
    h: { category: 'fricative', voiced: false },
    'ɦ': { category: 'fricative', voiced: true },
    'ɬ': { category: 'fricative', voiced: false },
    'ɮ': { category: 'fricative', voiced: true },
    // Affricates
    pf: { category: 'affricate', voiced: false },
    bv: { category: 'affricate', voiced: true },
    ts: { category: 'affricate', voiced: false },
    dz: { category: 'affricate', voiced: true },
    'tʃ': { category: 'affricate', voiced: false },
    'dʒ': { category: 'affricate', voiced: true },
    'ʈʂ': { category: 'affricate', voiced: false },
    'ɖʐ': { category: 'affricate', voiced: true },
    'dʐ': { category: 'affricate', voiced: true },
    'tɕ': { category: 'affricate', voiced: false },
    'dʑ': { category: 'affricate', voiced: true },
    'tɬ': { category: 'affricate', voiced: false },
    'dɮ': { category: 'affricate', voiced: true },
    'cç': { category: 'affricate', voiced: false },
    'ɟʝ': { category: 'affricate', voiced: true },
    kx: { category: 'affricate', voiced: false },
    'ɡɣ': { category: 'affricate', voiced: true },
    'tθ': { category: 'affricate', voiced: false },
    'dð': { category: 'affricate', voiced: true },
    'qχ': { category: 'affricate', voiced: false },
    // Liquids (lateral approximants)
    l: { category: 'liquid', voiced: true },
    'ɭ': { category: 'liquid', voiced: true },
    'ȴ': { category: 'liquid', voiced: true },
    'ʎ': { category: 'liquid', voiced: true },
    'ʟ': { category: 'liquid', voiced: true },
    // Glides / Central approximants
    'ʋ': { category: 'glide', voiced: true },
    'ɹ': { category: 'glide', voiced: true },
    'ɻ': { category: 'glide', voiced: true },
    j: { category: 'glide', voiced: true },
    'ɥ': { category: 'glide', voiced: true },
    'ɰ': { category: 'glide', voiced: true },
    w: { category: 'glide', voiced: true },
    'ʍ': { category: 'glide', voiced: false },
});
const HOMORGANIC_AFFRICATES = new Set([
    'ts',
    'dz',
    'tʃ',
    'dʒ',
    'tɕ',
    'dʑ',
    'ʈʂ',
    'ɖʐ',
    'dʐ',
    'pf',
    'bv',
    'tɬ',
    'dɮ',
    'cç',
    'ɟʝ',
    'kx',
]);
const MEDIAL_GLIDE_BASES = new Set(['j', 'w', 'ɥ', 'ɰ']);
// Ordered from longest to shortest prefix for greedy X-SAMPA matching
const XSAMPA_RULES = [
    ['|||', '‖'],
    ['J\\_<', 'ʄ'],
    ['G\\_<', 'ʛ'],
    ['b_<', 'ɓ'],
    ['d_<', 'ɗ'],
    ['g_<', 'ɠ'],
    ['_?\\', 'ˤ'],
    ['ts\\', 't͡ɕ'],
    ['dz\\', 'd͡ʑ'],
    ['r\\`', 'ɻ'],
    ['||', '‖'],
    ['p\\', 'ɸ'],
    ['B\\', 'ʙ'],
    ['t`', 'ʈ'],
    ['d`', 'ɖ'],
    ['s`', 'ʂ'],
    ['z`', 'ʐ'],
    ['n`', 'ɳ'],
    ['l`', 'ɭ'],
    ['r`', 'ɽ'],
    ['s\\', 'ɕ'],
    ['z\\', 'ʑ'],
    ['j\\', 'ʝ'],
    ['G\\', 'ɢ'],
    ['X\\', 'ħ'],
    ['?\\', 'ʕ'],
    ['h\\', 'ɦ'],
    ['r\\', 'ɹ'],
    ['K\\', 'ɮ'],
    ['J\\', 'ɟ'],
    ['N\\', 'ɴ'],
    ['R\\', 'ʀ'],
    ['L\\', 'ʟ'],
    ['v\\', 'ʋ'],
    ['M\\', 'ɰ'],
    ['H\\', 'ʜ'],
    ['<\\', 'ʢ'],
    ['>\\', 'ʡ'],
    ['@`', 'ɚ'],
    ['@\\', 'ɘ'],
    ['3`', 'ɝ'],
    ['3\\', 'ɞ'],
    [':\\', 'ˑ'],
    ['_h', 'ʰ'],
    ['_t', '\u0324'],
    ['_k', '\u0330'],
    ['_0', '\u0325'],
    ['_v', '\u032C'],
    ['_~', '\u0303'],
    ['_w', 'ʷ'],
    ['_j', 'ʲ'],
    ['_G', 'ˠ'],
    ['_}', '\u031A'],
    ['_=', '\u0329'],
    ['_X', '\u0306'],
    ['_d', '\u032A'],
    ['_+', '\u031F'],
    ['_-', '\u0320'],
    ['_^', '\u032F'],
    ['_"', '\u0308'],
    ['_T', '˥'],
    ['_H', '˦'],
    ['_M', '˧'],
    ['_L', '˨'],
    ['_B', '˩'],
    ['_R', '˩˥'],
    ['_F', '˥˩'],
    ['__', '\u0361'],
    ['<R>', '↗'],
    ['<F>', '↘'],
    ['B', 'β'],
    ['C', 'ç'],
    ['D', 'ð'],
    ['F', 'ɱ'],
    ['G', 'ɣ'],
    ['H', 'ɥ'],
    ['J', 'ɲ'],
    ['K', 'ɬ'],
    ['L', 'ʎ'],
    ['N', 'ŋ'],
    ['P', 'ʋ'],
    ['R', 'ʁ'],
    ['S', 'ʃ'],
    ['T', 'θ'],
    ['W', 'ʍ'],
    ['X', 'χ'],
    ['Z', 'ʒ'],
    ['?', 'ʔ'],
    ['4', 'ɾ'],
    ['5', 'ɫ'],
    ['g', 'ɡ'],
    ['I', 'ɪ'],
    ['Y', 'ʏ'],
    ['E', 'ɛ'],
    ['{', 'æ'],
    ['2', 'ø'],
    ['9', 'œ'],
    ['&', 'ɶ'],
    ['1', 'ɨ'],
    ['}', 'ʉ'],
    ['@', 'ə'],
    ['3', 'ɜ'],
    ['6', 'ɐ'],
    ['M', 'ɯ'],
    ['7', 'ɤ'],
    ['8', 'ɵ'],
    ['V', 'ʌ'],
    ['O', 'ɔ'],
    ['A', 'ɑ'],
    ['Q', 'ɒ'],
    ['U', 'ʊ'],
    ['~', '\u0303'],
    ['=', '\u0329'],
    [':', 'ː'],
    ['"', 'ˈ'],
    ['%', 'ˌ'],
    ['`', '˞'],
];
function isVowelBase(base) {
    return Object.hasOwn(VOWEL_OPENNESS, base);
}
function isConsonantBase(base) {
    return Object.hasOwn(CONSONANT_INVENTORY, base);
}
export function xsampaToIpa(raw) {
    if (!raw)
        return '';
    let out = '';
    let i = 0;
    let lastBaseKind = 'boundary';
    while (i < raw.length) {
        const ch = raw[i];
        // Context-sensitive X-SAMPA apostrophe: palatalization after consonant, primary stress at syllable onset
        if (ch === "'") {
            if (lastBaseKind === 'consonant') {
                out += 'ʲ';
            }
            else {
                out += 'ˈ';
                lastBaseKind = 'boundary';
            }
            i += 1;
            continue;
        }
        // Inter-consonantal tie-bar shorthand (e.g. t_s, d_z, t_S, d_Z, k_p) when not a modifier prefix
        if (ch === '_' &&
            lastBaseKind === 'consonant' &&
            i + 1 < raw.length &&
            !XSAMPA_RULES.some(([pat]) => pat.startsWith('_') && raw.startsWith(pat, i))) {
            out += '\u0361';
            i += 1;
            continue;
        }
        let matched = false;
        for (const [pat, rep] of XSAMPA_RULES) {
            if (raw.startsWith(pat, i)) {
                out += rep;
                i += pat.length;
                matched = true;
                const repChars = Array.from(rep);
                const lastRep = repChars[repChars.length - 1] ?? '';
                if (lastRep === 'ˈ' || lastRep === 'ˌ' || lastRep === '‖') {
                    lastBaseKind = 'boundary';
                }
                else if (isVowelBase(lastRep) || lastRep === 'ɚ' || lastRep === 'ɝ') {
                    lastBaseKind = 'vowel';
                }
                else if (isConsonantBase(lastRep) || lastRep === 'ɫ') {
                    lastBaseKind = 'consonant';
                }
                break;
            }
        }
        if (matched)
            continue;
        out += ch;
        if (/\s|[.|‖,;/[\]-]/.test(ch)) {
            lastBaseKind = 'boundary';
        }
        else if (isVowelBase(ch)) {
            lastBaseKind = 'vowel';
        }
        else if (isConsonantBase(ch)) {
            lastBaseKind = 'consonant';
        }
        i += 1;
    }
    return out;
}
export function isUniversalIpaString(raw) {
    const s = raw.trim();
    if (!s)
        return false;
    const nfd = s.normalize('NFD').replace(/c\u0327/g, 'ç');
    // Strong tonal / prosodic / non-English modifier & tie-bar markers
    if (/[\u02E5-\u02E9\uA708-\uA71C↓↑↗↘\u2016⁰¹²³⁴⁵\u1DC4-\u1DC9\u030B\u030F\u0325\u030A\u0324\u0330\u0329\u030D\u032F\u031A\u0361\u035C\u032A\u031F\u0320\u0334ʰʱʷʲˠˤˀᵝᵐⁿᵑ]/.test(nfd)) {
        return true;
    }
    // Nasalization tilde on vowels/sonorants (excluding Spanish ñ/Ñ in plain words unless bracketed)
    if (/[aeiouyɑɔɛəɐɯɤœøɶɨʉɪʏʊᴀᴇ]\u0303/i.test(nfd) || nfd === '\u0303') {
        return true;
    }
    // Non-American-English cross-linguistic & sinological segmental symbols
    if (/[ɕʑʂʐʈɖɟɢχʁħʕɸβçʝɬɮɲɳɴɾɽʀʙⱱɺɯɤʏøœɶɨʉɘɵɞɐɒɿʅʮʯᴀᴇȶȡȵȴʔɦɥɰʋʍʦʣʧʤʨʥꭧꭦɓɗʄɠʛʡʜʢ]/.test(nfd)) {
        return true;
    }
    const isBracketed = /^[\/\[]([\s\S]+)[\/\]]$/.test(s);
    if (isBracketed) {
        const inner = s.slice(1, -1);
        const innerNfd = inner.normalize('NFD');
        // Multi-digit or single-digit Chao/Mandarin tone numbers, glottal '?5', or tone diacritics inside /.../ or [...]
        if (/[0-5]/.test(inner) || /[\u0300-\u0304\u030B\u030C\u030F\u1DC4-\u1DC9]/.test(innerNfd)) {
            return true;
        }
        // High front rounded /y/ or uvular /q/ inside phonetic brackets (never used in American English IPA)
        if (/[yq]/.test(inner)) {
            return true;
        }
    }
    // Unbracketed string combining dedicated IPA vowel/consonant glyphs with tone digits (e.g. "sɪk5")
    if (/[ɪʊæʌəɚɑɔʃʒθðŋɡ][a-zɪʊæʌəɚɑɔʃʒθðŋɡː?]*[0-5]/.test(nfd)) {
        return true;
    }
    return false;
}
const HOMOGLYPH_CHAR_MAP = Object.freeze({
    g: 'ɡ', // U+0067 -> U+0261
    '\u0430': 'a', // Cyrillic small a -> Latin a
    '𝑎': 'a', // U+1D44E mathematical italic small a -> Latin a
    'ɩ': 'ɪ', // U+0269 -> U+026A
    'ɷ': 'ʊ', // U+0277 -> U+028A
    'ʦ': 't͡s',
    'ʣ': 'd͡z',
    'ʧ': 't͡ʃ',
    'ʤ': 'd͡ʒ',
    'ʨ': 't͡ɕ',
    'ʥ': 'd͡ʑ',
    'ꭧ': 'ʈ͡ʂ',
    'ꭦ': 'ɖ͡ʐ',
    // Greek misuses -> canonical IPA (preserving official IPA β, θ, χ!)
    'γ': 'ɣ',
    'ε': 'ɛ',
    'φ': 'ɸ',
    'η': 'ŋ',
    'λ': 'ʎ',
});
/**
 * Selective NFD + homoglyph / legacy ligature / sinological aspiration & colon normalization.
 */
export function normalizeIpaString(raw, options = {}) {
    let s = raw;
    // In pinyin diacritic mode, preserve ü-series as front rounded vowel y before NFD turns ü into u+U+0308
    if (options.toneDiacriticMode === 'pinyin') {
        s = s
            .replace(/ǖ/g, 'y\u0304')
            .replace(/ǘ/g, 'y\u0301')
            .replace(/ǚ/g, 'y\u030C')
            .replace(/ǜ/g, 'y\u0300')
            .replace(/ü/g, 'y');
    }
    // Selective NFD: decompose precomposed tone/nasal/centralized vowels, then immediately restore ç (U+00E7)
    s = s.normalize('NFD').replace(/c([\p{M}]*?)\u0327/gu, 'ç$1');
    // Character-level homoglyphs & legacy single-codepoint affricate ligatures
    let mapped = '';
    for (const ch of Array.from(s)) {
        mapped += Object.hasOwn(HOMOGLYPH_CHAR_MAP, ch) ? HOMOGLYPH_CHAR_MAP[ch] : ch;
    }
    s = mapped;
    // Sinological turned-comma aspiration: [ptktsʈc...]+ʻ (U+02BB) -> ʰ (U+02B0)
    s = s.replace(/([ptkʈcȶqtsʂɕʃ\u0361\u035C]+)\u02BB/gu, '$1ʰ');
    // Segment-following ASCII ':' or fullwidth '：' -> IPA length mark 'ː'
    s = s.replace(/([^\s|‖,.;!?↗↘ˈˌꜛꜜ↑↓/\[\]])[:：]/gu, '$1ː');
    // Disambiguate '?' between glottal stop 'ʔ' (inter-segmental, pre-tone like [ma?5]/[zə?2], word-initial ?V)
    // vs phrase-final question boundary '?'
    s = s.replace(/([^\s|‖,.;!?↗↘/\[\]0-5⁰¹²³⁴⁵˥˦˧˨˩꜒꜓꜔꜕꜖])\?(?=[0-5⁰¹²³⁴⁵˥˦˧˨˩꜒꜓꜔꜕꜖\u031A]|[^\s|‖,.;!?↗↘/\[\]])/gu, '$1ʔ');
    s = s.replace(/(^|[\s|‖,.;/\[\]ˈˌ])(\?)(?=[a-zA-Z\u00C0-\u02AF\u1D00-\u1DBF])/gu, '$1ʔ');
    return s;
}
const RIGHT_CHAO_MAP = Object.freeze({
    '˥': 5,
    '˦': 4,
    '˧': 3,
    '˨': 2,
    '˩': 1,
});
const LEFT_CHAO_MAP = Object.freeze({
    '꜒': 5,
    '꜓': 4,
    '꜔': 3,
    '꜕': 2,
    '꜖': 1,
});
const SUPERSCRIPT_DIGIT_MAP = Object.freeze({
    '⁰': 0,
    '¹': 1,
    '²': 2,
    '³': 3,
    '⁴': 4,
    '⁵': 5,
});
function createMutableModifiers() {
    return {
        aspirated: false,
        breathy: false,
        creaky: false,
        voiceless: false,
        voicedOverride: false,
        nasalized: false,
        labialized: false,
        palatalized: false,
        velarized: false,
        pharyngealized: false,
        rhotic: false,
        unreleased: false,
        syllabic: false,
        nonSyllabic: false,
        centralized: false,
        dental: false,
        advanced: false,
        retracted: false,
        lengthMul: 1.0,
    };
}
function freezeModifiers(m) {
    if (!m.aspirated &&
        !m.breathy &&
        !m.creaky &&
        !m.voiceless &&
        !m.nasalized &&
        !m.labialized &&
        !m.palatalized &&
        !m.velarized &&
        !m.pharyngealized &&
        !m.rhotic &&
        !m.unreleased &&
        !m.syllabic &&
        !m.nonSyllabic &&
        !m.centralized &&
        !m.dental &&
        !m.advanced &&
        !m.retracted &&
        m.lengthMul === 1.0) {
        return DEFAULT_IPA_MODIFIERS;
    }
    return Object.freeze({
        aspirated: m.aspirated,
        breathy: m.breathy,
        creaky: m.creaky,
        voiceless: m.voiceless,
        nasalized: m.nasalized,
        labialized: m.labialized,
        palatalized: m.palatalized,
        velarized: m.velarized,
        pharyngealized: m.pharyngealized,
        rhotic: m.rhotic,
        unreleased: m.unreleased,
        syllabic: m.syllabic,
        nonSyllabic: m.nonSyllabic,
        centralized: m.centralized,
        dental: m.dental,
        advanced: m.advanced,
        retracted: m.retracted,
        lengthMul: m.lengthMul,
    });
}
function mergeMutableModifiers(a, b) {
    return {
        aspirated: a.aspirated || b.aspirated,
        breathy: a.breathy || b.breathy,
        creaky: a.creaky || b.creaky,
        voiceless: a.voiceless || b.voiceless,
        voicedOverride: a.voicedOverride || b.voicedOverride,
        nasalized: a.nasalized || b.nasalized,
        labialized: a.labialized || b.labialized,
        palatalized: a.palatalized || b.palatalized,
        velarized: a.velarized || b.velarized,
        pharyngealized: a.pharyngealized || b.pharyngealized,
        rhotic: a.rhotic || b.rhotic,
        unreleased: a.unreleased || b.unreleased,
        syllabic: a.syllabic || b.syllabic,
        nonSyllabic: a.nonSyllabic || b.nonSyllabic,
        centralized: a.centralized || b.centralized,
        dental: a.dental || b.dental,
        advanced: a.advanced || b.advanced,
        retracted: a.retracted || b.retracted,
        lengthMul: b.lengthMul !== 1.0 ? b.lengthMul : a.lengthMul,
    };
}
function applyModifierChar(ch, mods) {
    switch (ch) {
        case 'ʰ':
            mods.aspirated = true;
            return true;
        case 'ʱ':
        case '\u0324':
            mods.breathy = true;
            return true;
        case '\u0330':
        case 'ˀ':
            mods.creaky = true;
            return true;
        case '\u0325':
        case '\u030A':
            mods.voiceless = true;
            return true;
        case '\u032C':
            mods.voicedOverride = true;
            return true;
        case '\u0303':
            mods.nasalized = true;
            return true;
        case 'ʷ':
            mods.labialized = true;
            return true;
        case 'ʲ':
        case '\u0321':
            mods.palatalized = true;
            return true;
        case 'ˠ':
        case '\u0334':
            mods.velarized = true;
            return true;
        case 'ˤ':
            mods.pharyngealized = true;
            return true;
        case '˞':
            mods.rhotic = true;
            return true;
        case '\u031A':
            mods.unreleased = true;
            return true;
        case '\u0329':
        case '\u030D':
            mods.syllabic = true;
            return true;
        case '\u032F':
        case '\u0311':
            mods.nonSyllabic = true;
            return true;
        case '\u0308':
            mods.centralized = true;
            return true;
        case '\u032A':
            mods.dental = true;
            return true;
        case '\u031F':
            mods.advanced = true;
            return true;
        case '\u0320':
        case '\u0331':
            mods.retracted = true;
            return true;
        case 'ː':
            mods.lengthMul = 1.65;
            return true;
        case 'ˑ':
            mods.lengthMul = 1.28;
            return true;
        case '\u0306':
            mods.lengthMul = 0.58;
            return true;
        default:
            return false;
    }
}
function isCombiningToneMark(ch) {
    const cp = ch.codePointAt(0) ?? 0;
    return (cp === 0x030b ||
        cp === 0x0301 ||
        cp === 0x0304 ||
        cp === 0x0300 ||
        cp === 0x030f ||
        cp === 0x030c ||
        cp === 0x0302 ||
        (cp >= 0x1dc4 && cp <= 0x1dc9));
}
function resolveBaseInfo(rawBase, mods) {
    let base = rawBase;
    if (base === 'ɫ') {
        base = 'l';
        mods.velarized = true;
    }
    else if (base === 'ɚ') {
        mods.rhotic = true;
    }
    else if (base === 'ɝ') {
        base = 'ɜ';
        mods.rhotic = true;
    }
    // Canonicalize syllabic dental/retroflex voiced fricatives [z̩, ʐ̩, z̩ʷ, ʐ̩ʷ] -> sinological apical vowels
    if (mods.syllabic && (base === 'z' || base === 'ʐ')) {
        if (base === 'z') {
            base = mods.labialized ? 'ʮ' : 'ɿ';
        }
        else {
            base = mods.labialized ? 'ʯ' : 'ʅ';
        }
        mods.syllabic = false;
        mods.labialized = false;
    }
    if (isVowelBase(base)) {
        const voiced = !mods.voiceless;
        return { base, category: 'vowel', voiced };
    }
    const info = CONSONANT_INVENTORY[base];
    if (info) {
        const voiced = mods.voiceless ? false : mods.voicedOverride ? true : info.voiced;
        return { base, category: info.category, voiced };
    }
    return { base, category: 'stop', voiced: false };
}
function toParsedSegment(atom) {
    const voiced = atom.mods.voiceless
        ? false
        : atom.mods.voicedOverride
            ? true
            : atom.voiced;
    return {
        raw: atom.raw,
        base: atom.base,
        category: atom.category,
        voiced,
        modifiers: freezeModifiers(atom.mods),
    };
}
function scanWordAtoms(word) {
    const cps = Array.from(word);
    const rawAtoms = [];
    let i = 0;
    let pendingPreCreaky = false;
    while (i < cps.length) {
        const ch = cps[i];
        if (ch === '.' || ch === '-') {
            rawAtoms.push({ kind: 'dot', raw: ch });
            i += 1;
            continue;
        }
        if (ch === 'ˈ' || ch === 'ˌ') {
            rawAtoms.push({ kind: 'stress', raw: ch, stress: ch === 'ˈ' ? 1 : 2 });
            i += 1;
            continue;
        }
        if (ch === 'ꜜ' || ch === '↓') {
            rawAtoms.push({ kind: 'downstep', raw: ch });
            i += 1;
            continue;
        }
        if (ch === 'ꜛ' || ch === '↑') {
            rawAtoms.push({ kind: 'upstep', raw: ch });
            i += 1;
            continue;
        }
        // Trailing tone cluster: Chao right/left letters or 0..5 / superscript digits
        if (Object.hasOwn(RIGHT_CHAO_MAP, ch) ||
            Object.hasOwn(LEFT_CHAO_MAP, ch) ||
            (ch >= '0' && ch <= '5') ||
            Object.hasOwn(SUPERSCRIPT_DIGIT_MAP, ch)) {
            let rawTone = '';
            const rightChao = [];
            const leftChao = [];
            const digits = [];
            while (i < cps.length) {
                const tc = cps[i];
                if (Object.hasOwn(RIGHT_CHAO_MAP, tc)) {
                    rightChao.push(RIGHT_CHAO_MAP[tc]);
                    rawTone += tc;
                    i += 1;
                }
                else if (Object.hasOwn(LEFT_CHAO_MAP, tc)) {
                    leftChao.push(LEFT_CHAO_MAP[tc]);
                    rawTone += tc;
                    i += 1;
                }
                else if (tc >= '0' && tc <= '5') {
                    digits.push(tc.charCodeAt(0) - 48);
                    rawTone += tc;
                    i += 1;
                }
                else if (Object.hasOwn(SUPERSCRIPT_DIGIT_MAP, tc)) {
                    digits.push(SUPERSCRIPT_DIGIT_MAP[tc]);
                    rawTone += tc;
                    i += 1;
                }
                else {
                    break;
                }
            }
            rawAtoms.push({
                kind: 'toneTrail',
                raw: rawTone,
                rightChao,
                leftChao,
                digits,
            });
            continue;
        }
        // Pre-glottalization marker before segment
        if (ch === 'ˀ' && rawAtoms.length === 0) {
            pendingPreCreaky = true;
            i += 1;
            continue;
        }
        // Prenasalized stops: ᵐb, ⁿd, ᵑɡ
        let baseStr = ch;
        let rawStr = pendingPreCreaky ? 'ˀ' + ch : ch;
        if ((ch === 'ᵐ' && cps[i + 1] === 'b') ||
            (ch === 'ⁿ' && cps[i + 1] === 'd') ||
            (ch === 'ᵑ' && cps[i + 1] === 'ɡ')) {
            baseStr = ch + cps[i + 1];
            rawStr = (pendingPreCreaky ? 'ˀ' : '') + baseStr;
            i += 2;
        }
        else {
            i += 1;
        }
        const mods = createMutableModifiers();
        if (pendingPreCreaky) {
            mods.creaky = true;
            pendingPreCreaky = false;
        }
        const toneDiacritics = [];
        let tiedToNext = false;
        // Collect unordered post-base combining marks, superscript modifiers, compressed ᵝ, and tie-bars
        while (i < cps.length) {
            const mc = cps[i];
            if (mc === '\u0361' || mc === '\u035C') {
                tiedToNext = true;
                rawStr += mc;
                i += 1;
                continue;
            }
            if (mc === 'ᵝ' && baseStr === 'ɯ') {
                baseStr = 'ɯᵝ';
                rawStr += mc;
                i += 1;
                continue;
            }
            if (isCombiningToneMark(mc)) {
                toneDiacritics.push(mc);
                rawStr += mc;
                i += 1;
                continue;
            }
            if (applyModifierChar(mc, mods)) {
                rawStr += mc;
                i += 1;
                continue;
            }
            // Skip any stray unknown non-spacing combining mark gracefully while preserving raw
            if (/\p{M}/u.test(mc)) {
                rawStr += mc;
                i += 1;
                continue;
            }
            break;
        }
        const prevAtom = rawAtoms[rawAtoms.length - 1];
        const tiedFromPrev = Boolean(prevAtom && prevAtom.kind === 'seg' && prevAtom.tiedToNext);
        // Do not turn [d͡z̩] second half into standalone vowel before tie-bar fusion
        if (tiedFromPrev && (baseStr === 'z' || baseStr === 'ʐ') && mods.syllabic) {
            const info = CONSONANT_INVENTORY[baseStr];
            rawAtoms.push({
                kind: 'seg',
                raw: rawStr,
                base: baseStr,
                category: info.category,
                voiced: info.voiced,
                mods,
                tiedToNext,
                tiedFromPrev: true,
                toneDiacritics,
            });
            continue;
        }
        const resolved = resolveBaseInfo(baseStr, mods);
        rawAtoms.push({
            kind: 'seg',
            raw: rawStr,
            base: resolved.base,
            category: resolved.category,
            voiced: resolved.voiced,
            mods,
            tiedToNext,
            tiedFromPrev,
            toneDiacritics,
        });
    }
    // Pass 1: Fuse explicit tie-bar pairs (͡ U+0361 / ͜ U+035C), even if ◌̪ etc. intervened
    const tieMerged = [];
    for (let idx = 0; idx < rawAtoms.length; idx++) {
        const cur = rawAtoms[idx];
        const nxt = rawAtoms[idx + 1];
        if (cur.kind === 'seg' && cur.tiedToNext && nxt && nxt.kind === 'seg') {
            const pairBase = cur.base + nxt.base;
            const mergedMods = mergeMutableModifiers(cur.mods, nxt.mods);
            const pairInfo = CONSONANT_INVENTORY[pairBase];
            const category = pairInfo
                ? pairInfo.category
                : cur.category === 'stop' && nxt.category === 'fricative'
                    ? 'affricate'
                    : cur.category;
            const baseVoiced = pairInfo ? pairInfo.voiced : cur.voiced && nxt.voiced;
            const voiced = mergedMods.voiceless
                ? false
                : mergedMods.voicedOverride
                    ? true
                    : baseVoiced;
            tieMerged.push({
                kind: 'seg',
                raw: cur.raw + nxt.raw,
                base: pairBase,
                category,
                voiced,
                mods: mergedMods,
                tiedToNext: nxt.tiedToNext,
                tiedFromPrev: false,
                toneDiacritics: [...cur.toneDiacritics, ...nxt.toneDiacritics],
            });
            idx += 1;
            continue;
        }
        tieMerged.push(cur);
    }
    // Pass 2: Contextual homorganic affricate disambiguation without explicit tie-bar
    // Merge at word-initial, valid syllable-onset positions (before nucleus/glide), or when aspirated (e.g. /tsʰ/),
    // while preserving word-final untied codas like /kæts/ -> ['t', 's'].
    const isSyllabicAtom = (a) => (a.category === 'vowel' && !a.mods.nonSyllabic) || a.mods.syllabic;
    const hasPrecedingSyllabic = (pos) => {
        for (let k = pos - 1; k >= 0; k--) {
            const a = tieMerged[k];
            if (a.kind === 'seg' && isSyllabicAtom(a))
                return true;
        }
        return false;
    };
    const hasFollowingSyllabicInSpan = (pos) => {
        for (let k = pos; k < tieMerged.length; k++) {
            const a = tieMerged[k];
            if (a.kind === 'dot' || a.kind === 'stress')
                return false;
            if (a.kind === 'seg' && isSyllabicAtom(a))
                return true;
        }
        return false;
    };
    const out = [];
    for (let idx = 0; idx < tieMerged.length; idx++) {
        const cur = tieMerged[idx];
        const nxt = tieMerged[idx + 1];
        if (cur.kind === 'seg' &&
            nxt &&
            nxt.kind === 'seg' &&
            !cur.mods.unreleased &&
            cur.mods.lengthMul === 1.0 &&
            !cur.mods.syllabic &&
            !nxt.mods.syllabic) {
            const pairBase = cur.base + nxt.base;
            if (HOMORGANIC_AFFRICATES.has(pairBase)) {
                const hasAspiration = cur.mods.aspirated || nxt.mods.aspirated || nxt.mods.breathy;
                const atWordOnset = !hasPrecedingSyllabic(idx);
                const beforeSyllabic = hasFollowingSyllabicInSpan(idx + 2);
                if (hasAspiration || atWordOnset || beforeSyllabic) {
                    const mergedMods = mergeMutableModifiers(cur.mods, nxt.mods);
                    const info = CONSONANT_INVENTORY[pairBase];
                    const voiced = mergedMods.voiceless
                        ? false
                        : mergedMods.voicedOverride
                            ? true
                            : info.voiced;
                    out.push({
                        kind: 'seg',
                        raw: cur.raw + nxt.raw,
                        base: pairBase,
                        category: 'affricate',
                        voiced,
                        mods: mergedMods,
                        tiedToNext: false,
                        tiedFromPrev: false,
                        toneDiacritics: [...cur.toneDiacritics, ...nxt.toneDiacritics],
                    });
                    idx += 1;
                    continue;
                }
            }
        }
        out.push(cur);
    }
    return out;
}
const UVULAR_RHOTIC_PRE_BASES = new Set(['p', 'b', 't', 'd', 'k', 'ɡ', 'f', 'v']);
function isValidComplexOnset(cluster) {
    const n = cluster.length;
    if (n === 0)
        return true;
    for (const c of cluster) {
        if (c.mods.unreleased)
            return false;
    }
    if (n === 1)
        return true;
    if (n === 2) {
        const c0 = cluster[0];
        const c1 = cluster[1];
        const isC0Obstruent = (c0.category === 'stop' || c0.category === 'fricative' || c0.category === 'affricate') &&
            c0.base !== 'ʔ';
        const isC1Approximant = c1.category === 'glide' ||
            c1.category === 'liquid' ||
            c1.category === 'tap' ||
            c1.category === 'trill' ||
            (c1.base === 'ʁ' && UVULAR_RHOTIC_PRE_BASES.has(c0.base));
        if (isC0Obstruent && isC1Approximant) {
            // Cross-linguistically disallowed alveolar stop + lateral onset (*tl-, *dl-)
            if ((c0.base === 't' || c0.base === 'd') && c1.base === 'l') {
                return false;
            }
            return true;
        }
        // Nasal / liquid / uvular rhotic + palatal/labial glide (mj, nj, lj, lɥ, mɥ, ʁw, nw, lw)
        if ((c0.category === 'nasal' || c0.category === 'liquid' || c0.base === 'ʁ') &&
            MEDIAL_GLIDE_BASES.has(c1.base)) {
            return true;
        }
        // Sibilant + voiceless stop or nasal (sp, st, sk, sm, sn, ʃp, ʃt)
        if ((c0.base === 's' || c0.base === 'ʃ') &&
            (c1.base === 'p' || c1.base === 't' || c1.base === 'k' || c1.base === 'm' || c1.base === 'n')) {
            return true;
        }
        return false;
    }
    if (n === 3) {
        const [c0, c1, c2] = cluster;
        const isSibilant = c0.base === 's' || c0.base === 'ʃ';
        const isVoicelessStop = c1.base === 'p' || c1.base === 't' || c1.base === 'k';
        const isApproximant = c2.category === 'glide' ||
            c2.category === 'liquid' ||
            c2.category === 'tap' ||
            c2.category === 'trill' ||
            c2.base === 'ʁ';
        if (isSibilant && isVoicelessStop && isApproximant) {
            return true;
        }
        // French/Romance obstruent + liquid/rhotic + medial glide (e.g. plɥi, bʁɥi, tʁwa)
        const isC0Obstruent = (c0.category === 'stop' || c0.category === 'fricative') && c0.base !== 'ʔ';
        const isC1LiquidOrRhotic = c1.category === 'liquid' ||
            c1.category === 'tap' ||
            c1.category === 'trill' ||
            (c1.base === 'ʁ' && UVULAR_RHOTIC_PRE_BASES.has(c0.base));
        if (isC0Obstruent && isC1LiquidOrRhotic && MEDIAL_GLIDE_BASES.has(c2.base)) {
            return true;
        }
        return false;
    }
    return false;
}
function createEmptySyllableChunk() {
    return {
        segs: [],
        stress: 0,
        toneTrails: [],
        downstepAfter: false,
        upstepBefore: false,
        rawParts: [],
    };
}
/**
 * Split a sequence of vocalic atoms (when uninterrupted by consonants) into 1 or more syllable nuclei spans
 * so hiatus like /koala/ -> [ko, a], while single-peak diphthongs/triphthongs/geminates stay in 1 syllable.
 */
function splitHiatusVowelRun(vowels) {
    if (vowels.length <= 1)
        return [vowels.slice()];
    // Two identical vowels in sequence (e.g. [áà] -> aa) form a single bimoraic long vowel
    if (vowels.length === 2 &&
        vowels[0].base === vowels[1].base &&
        !vowels[0].mods.nonSyllabic &&
        !vowels[1].mods.nonSyllabic) {
        return [vowels.slice()];
    }
    const groups = [];
    let idx = 0;
    while (idx < vowels.length) {
        const v0 = vowels[idx];
        const v1 = vowels[idx + 1];
        if (!v1) {
            groups.push([v0]);
            break;
        }
        if (v0.base === v1.base && !v0.mods.nonSyllabic && !v1.mods.nonSyllabic) {
            groups.push([v0, v1]);
            idx += 2;
            continue;
        }
        const o0 = (VOWEL_OPENNESS[v0.base] ?? 3.0) + (v0.mods.lengthMul > 1.0 ? 3.0 : 0);
        const o1 = (VOWEL_OPENNESS[v1.base] ?? 3.0) + (v1.mods.lengthMul > 1.0 ? 3.0 : 0);
        const v2 = vowels[idx + 2];
        // Rising sonority: high medial vowel + more open nucleus (+ optional falling offglide)
        if ((HIGH_MEDIAL_VOWELS.has(v0.base) || v0.mods.nonSyllabic) &&
            !v1.mods.nonSyllabic &&
            o1 >= o0) {
            if (v2) {
                const o2 = VOWEL_OPENNESS[v2.base] ?? 3.0;
                if ((HIGH_MEDIAL_VOWELS.has(v2.base) || v2.base === 'ə' || v2.mods.nonSyllabic) && o2 < o1) {
                    groups.push([v0, v1, v2]);
                    idx += 3;
                    continue;
                }
            }
            groups.push([v0, v1]);
            idx += 2;
            continue;
        }
        // Falling sonority: open/mid nucleus + higher/central offglide (e.g. aɪ, aʊ, eɪ, oʊ, ɔːi, ai, au)
        if (o0 > o1 &&
            (HIGH_MEDIAL_VOWELS.has(v1.base) || v1.base === 'ə' || v1.base === 'ɚ' || v1.mods.nonSyllabic)) {
            // However, if v1 is immediately followed by a more open vowel v2 (e.g. /aia/), v1 acts as onset/medial of v2!
            if (v2 && !v2.mods.nonSyllabic && (VOWEL_OPENNESS[v2.base] ?? 3.0) > o1) {
                groups.push([v0]);
                idx += 1;
                continue;
            }
            groups.push([v0, v1]);
            idx += 2;
            continue;
        }
        // Otherwise hiatus boundary (e.g. /ko.a/, /te.a/)
        groups.push([v0]);
        idx += 1;
    }
    return groups;
}
/**
 * Syllabify a continuous sub-span of segments (with no internal hard boundaries) via SSP + MOP.
 */
function syllabifyContinuousSegments(segs) {
    if (segs.length === 0)
        return [];
    const rawBlocks = [];
    let i = 0;
    while (i < segs.length) {
        const s = segs[i];
        if (s.category === 'vowel') {
            const start = i;
            while (i < segs.length && segs[i].category === 'vowel') {
                i += 1;
            }
            rawBlocks.push({ start, end: i });
        }
        else if (s.mods.syllabic) {
            rawBlocks.push({ start: i, end: i + 1 });
            i += 1;
        }
        else {
            i += 1;
        }
    }
    if (rawBlocks.length === 0) {
        return [segs.slice()];
    }
    // Expand hiatus inside any multi-vowel block
    const blocks = [];
    for (const rb of rawBlocks) {
        const slice = segs.slice(rb.start, rb.end);
        if (slice.length > 1 && slice[0].category === 'vowel') {
            const subRuns = splitHiatusVowelRun(slice);
            let cursor = rb.start;
            for (const run of subRuns) {
                blocks.push({ start: cursor, end: cursor + run.length });
                cursor += run.length;
            }
        }
        else {
            blocks.push(rb);
        }
    }
    if (blocks.length === 1) {
        return [segs.slice()];
    }
    // Compute split indices between consecutive nucleus blocks via Maximum Onset Principle (MOP)
    const splitPoints = [0];
    for (let b = 0; b < blocks.length - 1; b++) {
        const prevEnd = blocks[b].end;
        const nextStart = blocks[b + 1].start;
        const interConsonants = segs.slice(prevEnd, nextStart);
        const m = interConsonants.length;
        if (m === 0) {
            splitPoints.push(nextStart);
            continue;
        }
        let chosenK = m;
        for (let k = 0; k < m; k++) {
            if (isValidComplexOnset(interConsonants.slice(k))) {
                chosenK = k;
                break;
            }
        }
        splitPoints.push(prevEnd + chosenK);
    }
    splitPoints.push(segs.length);
    const result = [];
    for (let sIdx = 0; sIdx < splitPoints.length - 1; sIdx++) {
        const chunk = segs.slice(splitPoints[sIdx], splitPoints[sIdx + 1]);
        if (chunk.length > 0)
            result.push(chunk);
    }
    return result;
}
function syllabifyWordAtoms(atoms) {
    // Step 1: Partition into hard-bounded spans (split by '.', stress ˈ/ˌ, trailing tones, downstep/upstep)
    const hardChunks = [];
    let cur = createEmptySyllableChunk();
    const flushCurrent = () => {
        if (cur.segs.length > 0 || cur.toneTrails.length > 0) {
            hardChunks.push(cur);
            cur = createEmptySyllableChunk();
        }
    };
    for (const atom of atoms) {
        if (atom.kind === 'dot') {
            flushCurrent();
            continue;
        }
        if (atom.kind === 'stress') {
            flushCurrent();
            cur.stress = atom.stress;
            cur.rawParts.push(atom.raw);
            continue;
        }
        if (atom.kind === 'upstep') {
            if (cur.segs.length > 0) {
                flushCurrent();
            }
            cur.upstepBefore = true;
            cur.rawParts.push(atom.raw);
            continue;
        }
        if (atom.kind === 'downstep') {
            if (cur.segs.length > 0) {
                cur.downstepAfter = true;
                cur.rawParts.push(atom.raw);
                flushCurrent();
            }
            else if (hardChunks.length > 0) {
                const prev = hardChunks[hardChunks.length - 1];
                prev.downstepAfter = true;
                prev.rawParts.push(atom.raw);
            }
            else {
                cur.downstepAfter = true;
                cur.rawParts.push(atom.raw);
            }
            continue;
        }
        if (atom.kind === 'toneTrail') {
            if (cur.segs.length > 0) {
                cur.toneTrails.push(atom);
                cur.rawParts.push(atom.raw);
                // Trailing tone forcibly closes the right syllable boundary!
                flushCurrent();
            }
            else if (hardChunks.length > 0) {
                const prev = hardChunks[hardChunks.length - 1];
                prev.toneTrails.push(atom);
                prev.rawParts.push(atom.raw);
            }
            else {
                cur.toneTrails.push(atom);
                cur.rawParts.push(atom.raw);
            }
            continue;
        }
        if (atom.kind === 'seg') {
            cur.segs.push(atom);
            cur.rawParts.push(atom.raw);
        }
    }
    flushCurrent();
    // Step 2: Within each hard-bounded chunk, run SSP + MOP automatic syllabification
    const finalChunks = [];
    for (const hc of hardChunks) {
        if (hc.segs.length === 0)
            continue;
        const subSegLists = syllabifyContinuousSegments(hc.segs);
        if (subSegLists.length <= 1) {
            finalChunks.push(hc);
            continue;
        }
        for (let k = 0; k < subSegLists.length; k++) {
            const subSegs = subSegLists[k];
            const isFirst = k === 0;
            const isLast = k === subSegLists.length - 1;
            const rawParts = [];
            if (isFirst && hc.upstepBefore)
                rawParts.push('ꜛ');
            if (isFirst && hc.stress === 1)
                rawParts.push('ˈ');
            if (isFirst && hc.stress === 2)
                rawParts.push('ˌ');
            for (const s of subSegs)
                rawParts.push(s.raw);
            if (isLast) {
                for (const tt of hc.toneTrails)
                    rawParts.push(tt.raw);
                if (hc.downstepAfter)
                    rawParts.push('ꜜ');
            }
            finalChunks.push({
                segs: subSegs,
                stress: isFirst ? hc.stress : 0,
                toneTrails: isLast ? hc.toneTrails : [],
                downstepAfter: isLast ? hc.downstepAfter : false,
                upstepBefore: isFirst ? hc.upstepBefore : false,
                rawParts,
            });
        }
    }
    return finalChunks;
}
function resolveDiacriticTargets(marks, diacriticMode, concaveMode) {
    if (marks.length === 0)
        return null;
    if (diacriticMode === 'pinyin') {
        const first = marks[0];
        switch (first) {
            case '\u0304':
                return [5, 5];
            case '\u0301':
                return [3, 5];
            case '\u030C':
                return [2, 1, 4];
            case '\u0300':
                return [5, 1];
            default:
                break;
        }
    }
    // IPA combining tone diacritics (supports contour marks & dual-level combinations like [áà] -> [4, 2])
    const singleLevels = [];
    for (const m of marks) {
        switch (m) {
            case '\u030B':
                singleLevels.push(5);
                break;
            case '\u0301':
                singleLevels.push(4);
                break;
            case '\u0304':
                singleLevels.push(3);
                break;
            case '\u0300':
                singleLevels.push(2);
                break;
            case '\u030F':
                singleLevels.push(1);
                break;
            case '\u030C':
                return [1, 5];
            case '\u0302':
                return [5, 1];
            case '\u1DC4':
                return [3, 5];
            case '\u1DC5':
                return [1, 3];
            case '\u1DC6':
                return [3, 1];
            case '\u1DC7':
                return [5, 3];
            case '\u1DC8':
                return concaveMode === 'strict-ipa' ? [3, 5, 3] : [2, 1, 4];
            case '\u1DC9':
                return [2, 1, 4];
            default:
                break;
        }
    }
    if (singleLevels.length === 0)
        return null;
    if (singleLevels.length === 1) {
        const lv = singleLevels[0];
        return [lv, lv];
    }
    return singleLevels.slice(0, 3);
}
function clampTargetsToThree(seq) {
    if (seq.length <= 3)
        return [...seq];
    return [seq[0], seq[Math.floor(seq.length / 2)], seq[seq.length - 1]];
}
function normalizeToneSpecForSyllable(chunk, coda, options) {
    const diacriticMode = options.toneDiacriticMode ?? 'ipa';
    const numberMode = options.toneNumberMode ?? 'chao';
    const concaveMode = options.concaveCircumflexMode ?? 'sinological';
    const rightChao = [];
    const leftChao = [];
    const digits = [];
    for (const tt of chunk.toneTrails) {
        if (tt.rightChao)
            rightChao.push(...tt.rightChao);
        if (tt.leftChao)
            leftChao.push(...tt.leftChao);
        if (tt.digits)
            digits.push(...tt.digits);
    }
    const allMarks = [];
    for (const s of chunk.segs) {
        allMarks.push(...s.toneDiacritics);
    }
    const diacriticTargets = resolveDiacriticTargets(allMarks, diacriticMode, concaveMode);
    const hasExplicitToneInput = rightChao.length > 0 ||
        leftChao.length > 0 ||
        digits.length > 0 ||
        diacriticTargets !== null;
    const lastCoda = coda[coda.length - 1];
    const hasGlottalStopCoda = Boolean(lastCoda && lastCoda.base === 'ʔ');
    const hasUnreleasedOralStopCoda = coda.some((c) => c.category === 'stop' && c.modifiers.unreleased);
    const hasTonalOralStopCoda = hasExplicitToneInput &&
        Boolean(lastCoda &&
            lastCoda.category === 'stop' &&
            (lastCoda.base === 'p' ||
                lastCoda.base === 't' ||
                lastCoda.base === 'k' ||
                lastCoda.base === 'ʈ' ||
                lastCoda.base === 'c' ||
                lastCoda.base === 'q'));
    const isChecked = hasGlottalStopCoda || hasUnreleasedOralStopCoda || hasTonalOralStopCoda;
    const attachFlags = (base) => {
        const spec = {
            kind: base.kind,
            targets: base.targets,
            isChecked,
            ...(base.sandhiTargets ? { sandhiTargets: base.sandhiTargets } : {}),
            ...(chunk.downstepAfter ? { downstepAfter: true } : {}),
            ...(chunk.upstepBefore ? { upstepBefore: true } : {}),
        };
        return spec;
    };
    const expandCitationTargets = (pts) => {
        const clamped = clampTargetsToThree(pts);
        if (clamped.length === 1) {
            return isChecked ? [clamped[0]] : [clamped[0], clamped[0]];
        }
        return clamped;
    };
    const classifyTargets = (pts) => {
        if (pts.length === 0)
            return 'neutral';
        if (isChecked)
            return 'checked';
        const allSame = pts.every((v) => v === pts[0]);
        return allSame ? 'level' : 'contour';
    };
    // Priority 1: Chao tone letters (right-stem citation + optional left-stem sandhi)
    if (rightChao.length > 0 || leftChao.length > 0) {
        if (rightChao.length > 0 && leftChao.length > 0) {
            const targets = expandCitationTargets(rightChao);
            const sandhiTargets = expandCitationTargets(leftChao);
            return attachFlags({
                kind: classifyTargets(sandhiTargets),
                targets,
                sandhiTargets,
            });
        }
        const sole = expandCitationTargets(rightChao.length > 0 ? rightChao : leftChao);
        return attachFlags({
            kind: classifyTargets(sole),
            targets: sole,
        });
    }
    // Priority 2: Numeric / superscript tone digits
    if (digits.length > 0) {
        if (digits.length === 1) {
            const d = digits[0];
            if (d === 0) {
                return attachFlags({ kind: 'neutral', targets: [] });
            }
            if (numberMode === 'mandarin' && !isChecked) {
                switch (d) {
                    case 1:
                        return attachFlags({ kind: 'level', targets: [5, 5] });
                    case 2:
                        return attachFlags({ kind: 'contour', targets: [3, 5] });
                    case 3:
                        return attachFlags({ kind: 'contour', targets: [2, 1, 4] });
                    case 4:
                        return attachFlags({ kind: 'contour', targets: [5, 1] });
                    case 5:
                        return attachFlags({ kind: 'neutral', targets: [] });
                    default:
                        break;
                }
            }
            if (isChecked) {
                return attachFlags({ kind: 'checked', targets: [d] });
            }
            return attachFlags({ kind: 'level', targets: [d, d] });
        }
        const nonZero = digits.filter((d) => d >= 1 && d <= 5);
        if (nonZero.length === 0) {
            return attachFlags({ kind: 'neutral', targets: [] });
        }
        const targets = clampTargetsToThree(nonZero);
        return attachFlags({
            kind: classifyTargets(targets),
            targets,
        });
    }
    // Priority 3: Combining tone diacritics
    if (diacriticTargets !== null) {
        const targets = isChecked && diacriticTargets.length === 2 && diacriticTargets[0] === diacriticTargets[1]
            ? [diacriticTargets[0]]
            : diacriticTargets;
        return attachFlags({
            kind: classifyTargets(targets),
            targets,
        });
    }
    // Unmarked or pitch-accent / stress-only syllable
    const kind = isChecked
        ? 'checked'
        : chunk.stress > 0 || chunk.downstepAfter || chunk.upstepBefore
            ? 'accent'
            : 'unmarked';
    return attachFlags({
        kind,
        targets: [],
    });
}
function formatCanonicalSegment(seg) {
    let s = seg.base;
    const m = seg.modifiers;
    if (m.dental)
        s += '\u032A';
    if (m.advanced)
        s += '\u031F';
    if (m.retracted)
        s += '\u0320';
    if (m.voiceless)
        s += '\u0325';
    if (m.breathy && seg.category === 'vowel')
        s += '\u0324';
    if (m.creaky)
        s += '\u0330';
    if (m.syllabic)
        s += '\u0329';
    if (m.nonSyllabic)
        s += '\u032F';
    if (m.centralized)
        s += '\u0308';
    if (m.nasalized)
        s += '\u0303';
    if (m.rhotic && seg.base !== 'ɚ')
        s += '˞';
    if (m.aspirated)
        s += 'ʰ';
    if (m.breathy && seg.category !== 'vowel')
        s += 'ʱ';
    if (m.labialized)
        s += 'ʷ';
    if (m.palatalized)
        s += 'ʲ';
    if (m.velarized)
        s += 'ˠ';
    if (m.pharyngealized)
        s += 'ˤ';
    if (m.unreleased)
        s += '\u031A';
    if (m.lengthMul > 1.5)
        s += 'ː';
    else if (m.lengthMul > 1.1)
        s += 'ˑ';
    else if (m.lengthMul < 0.8)
        s += '\u0306';
    return s;
}
const LEVEL_TO_CHAO_BAR = Object.freeze({
    5: '˥',
    4: '˦',
    3: '˧',
    2: '˨',
    1: '˩',
});
function buildSyllableToken(chunk, wordInitial, wordFinal, options) {
    const segs = chunk.segs;
    // Locate vocalic / syllabic span
    let nucStart = -1;
    let nucEnd = -1;
    for (let i = 0; i < segs.length; i++) {
        if (segs[i].category === 'vowel') {
            if (nucStart === -1)
                nucStart = i;
            nucEnd = i + 1;
        }
        else if (nucStart !== -1) {
            break;
        }
    }
    // Syllabic consonant nucleus (e.g. /m̩˨˩/, /ŋ̩˩˧/)
    if (nucStart === -1) {
        for (let i = 0; i < segs.length; i++) {
            if (segs[i].mods.syllabic) {
                nucStart = i;
                nucEnd = i + 1;
                break;
            }
        }
    }
    // Fallback sonorant promotion if a tonal/isolated syllable lacks an explicit syllabic mark (e.g. /m˨˩/)
    if (nucStart === -1) {
        for (let i = 0; i < segs.length; i++) {
            const cat = segs[i].category;
            if (cat === 'nasal' || cat === 'liquid' || cat === 'glide' || cat === 'trill') {
                segs[i].mods.syllabic = true;
                nucStart = i;
                nucEnd = i + 1;
                break;
            }
        }
    }
    let onsetAtoms;
    let medialAtoms = [];
    let nucleusSeg;
    let offglideAtoms = [];
    let codaAtoms;
    if (nucStart === -1) {
        onsetAtoms = segs.slice();
        codaAtoms = [];
        nucleusSeg = {
            raw: 'ə',
            base: 'ə',
            category: 'vowel',
            voiced: true,
            modifiers: DEFAULT_IPA_MODIFIERS,
        };
    }
    else {
        onsetAtoms = segs.slice(0, nucStart);
        const vocalicAtoms = segs.slice(nucStart, nucEnd);
        codaAtoms = segs.slice(nucEnd);
        // Move post-consonantal glides (e.g. /tʰjɛn/ -> onset [tʰ], medial [j]) into medial
        while (onsetAtoms.length >= 2 &&
            MEDIAL_GLIDE_BASES.has(onsetAtoms[onsetAtoms.length - 1].base)) {
            medialAtoms.unshift(onsetAtoms.pop());
        }
        // Move post-nucleus glides in coda start (e.g. /aj/, /aw/) into offglide if immediately after vowel
        while (codaAtoms.length > 0 &&
            MEDIAL_GLIDE_BASES.has(codaAtoms[0].base) &&
            vocalicAtoms[0].category === 'vowel') {
            offglideAtoms.push(codaAtoms.shift());
        }
        if (vocalicAtoms.length === 1) {
            nucleusSeg = toParsedSegment(vocalicAtoms[0]);
        }
        else if (vocalicAtoms.length === 2 &&
            vocalicAtoms[0].base === vocalicAtoms[1].base &&
            !vocalicAtoms[0].mods.nonSyllabic &&
            !vocalicAtoms[1].mods.nonSyllabic) {
            // Bimoraic geminate vowel (e.g. [áà] -> long [aː] carrying contour [4, 2])
            const mergedMods = mergeMutableModifiers(vocalicAtoms[0].mods, vocalicAtoms[1].mods);
            mergedMods.lengthMul = Math.max(1.65, mergedMods.lengthMul);
            nucleusSeg = {
                raw: vocalicAtoms[0].raw + vocalicAtoms[1].raw,
                base: vocalicAtoms[0].base,
                category: 'vowel',
                voiced: !mergedMods.voiceless,
                modifiers: freezeModifiers(mergedMods),
            };
        }
        else {
            // Partition multi-vowel complex into (medial, nucleus, offglide) by openness peak
            let bestIdx = 0;
            let bestScore = -Infinity;
            for (let k = 0; k < vocalicAtoms.length; k++) {
                const va = vocalicAtoms[k];
                let score = VOWEL_OPENNESS[va.base] ?? 3.0;
                if (va.mods.nonSyllabic)
                    score -= 10.0;
                if (va.mods.lengthMul > 1.0)
                    score += 3.0;
                if (va.mods.lengthMul < 1.0)
                    score -= 1.5;
                // Tie-break equal high vowels (e.g. /iu/, /ui/) in favor of second vowel as nucleus
                if (score > bestScore || (score === bestScore && HIGH_MEDIAL_VOWELS.has(vocalicAtoms[bestIdx].base))) {
                    bestScore = score;
                    bestIdx = k;
                }
            }
            medialAtoms.push(...vocalicAtoms.slice(0, bestIdx));
            nucleusSeg = toParsedSegment(vocalicAtoms[bestIdx]);
            offglideAtoms = [...vocalicAtoms.slice(bestIdx + 1), ...offglideAtoms];
        }
    }
    const onset = onsetAtoms.map(toParsedSegment);
    const medial = medialAtoms.map(toParsedSegment);
    const offglide = offglideAtoms.map(toParsedSegment);
    const coda = codaAtoms.map(toParsedSegment);
    const tone = normalizeToneSpecForSyllable(chunk, coda, options);
    // Build canonical IPA representation for this syllable
    let ipa = '';
    if (tone.upstepBefore)
        ipa += 'ꜛ';
    if (chunk.stress === 1)
        ipa += 'ˈ';
    else if (chunk.stress === 2)
        ipa += 'ˌ';
    for (const s of onset)
        ipa += formatCanonicalSegment(s);
    for (const s of medial)
        ipa += formatCanonicalSegment(s);
    ipa += formatCanonicalSegment(nucleusSeg);
    for (const s of offglide)
        ipa += formatCanonicalSegment(s);
    for (const s of coda)
        ipa += formatCanonicalSegment(s);
    const surfaceTargets = tone.sandhiTargets ?? tone.targets;
    if (surfaceTargets.length > 0) {
        if (tone.kind === 'checked' && surfaceTargets.length === 1) {
            ipa += LEVEL_TO_CHAO_BAR[Math.round(surfaceTargets[0])] ?? '';
        }
        else {
            for (const lv of surfaceTargets) {
                ipa += LEVEL_TO_CHAO_BAR[Math.round(lv)] ?? '';
            }
        }
    }
    if (tone.downstepAfter)
        ipa += 'ꜜ';
    const raw = chunk.rawParts.join('');
    return {
        kind: 'syllable',
        raw,
        ipa,
        onset,
        medial,
        nucleus: nucleusSeg,
        offglide,
        coda,
        stress: chunk.stress,
        tone,
        wordInitial,
        wordFinal,
    };
}
function splitTopLevelPieces(normalized) {
    const pieces = [];
    let buf = '';
    const cps = Array.from(normalized);
    let i = 0;
    const flushWord = () => {
        const trimmed = buf.replace(/^[\/\[\]]+|[\/\[\]]+$/g, '').trim();
        buf = '';
        if (trimmed) {
            pieces.push({ kind: 'word', raw: trimmed });
        }
    };
    while (i < cps.length) {
        const ch = cps[i];
        if (/\s/.test(ch)) {
            flushWord();
            i += 1;
            continue;
        }
        // Phonetic bracket delimiters surrounding words (e.g. "[maʔ5] [zəʔ2]")
        if (ch === '[' || ch === ']') {
            flushWord();
            i += 1;
            continue;
        }
        // Standalone slash separated by whitespace acts as minor boundary (e.g. "/ˈʃiːp / ˈʃɪp/")
        if (ch === '/') {
            const prevSpace = i === 0 || /\s/.test(cps[i - 1]);
            const nextSpace = i + 1 >= cps.length || /\s/.test(cps[i + 1]);
            flushWord();
            if (prevSpace && nextSpace && pieces.length > 0 && i + 1 < cps.length) {
                pieces.push({ kind: 'pause', raw: '/', boundary: 'minor', durationSec: 0.18 });
            }
            i += 1;
            continue;
        }
        if (ch === '‖') {
            flushWord();
            pieces.push({ kind: 'pause', raw: '‖', boundary: 'major', durationSec: 0.30 });
            i += 1;
            continue;
        }
        if (ch === '|') {
            flushWord();
            if (cps[i + 1] === '|') {
                pieces.push({ kind: 'pause', raw: '||', boundary: 'major', durationSec: 0.30 });
                i += 2;
            }
            else {
                pieces.push({ kind: 'pause', raw: '|', boundary: 'minor', durationSec: 0.18 });
                i += 1;
            }
            continue;
        }
        if (ch === '↗') {
            flushWord();
            pieces.push({ kind: 'pause', raw: '↗', boundary: 'question', durationSec: 0.26 });
            i += 1;
            continue;
        }
        if (ch === '↘') {
            flushWord();
            pieces.push({ kind: 'pause', raw: '↘', boundary: 'major', durationSec: 0.30 });
            i += 1;
            continue;
        }
        if (ch === ',' || ch === '，' || ch === '、' || ch === ';' || ch === '；') {
            flushWord();
            pieces.push({ kind: 'pause', raw: ch, boundary: 'minor', durationSec: 0.18 });
            i += 1;
            continue;
        }
        if (ch === '?' || ch === '？') {
            flushWord();
            pieces.push({ kind: 'pause', raw: ch, boundary: 'question', durationSec: 0.26 });
            i += 1;
            continue;
        }
        if (ch === '!' || ch === '！') {
            flushWord();
            pieces.push({ kind: 'pause', raw: ch, boundary: 'exclamation', durationSec: 0.26 });
            i += 1;
            continue;
        }
        if (ch === '。') {
            flushWord();
            pieces.push({ kind: 'pause', raw: ch, boundary: 'major', durationSec: 0.30 });
            i += 1;
            continue;
        }
        // Standalone or utterance-final '.' is a major pause; intra-word '.' is syllable delimiter
        if (ch === '.') {
            const prevSpace = i === 0 || /\s/.test(cps[i - 1]);
            const nextEndOrSpace = i + 1 >= cps.length || /\s/.test(cps[i + 1]);
            if (prevSpace && nextEndOrSpace) {
                flushWord();
                pieces.push({ kind: 'pause', raw: '.', boundary: 'major', durationSec: 0.30 });
                i += 1;
                continue;
            }
        }
        buf += ch;
        i += 1;
    }
    flushWord();
    return pieces;
}
export function parseIpaSequence(input, options = {}) {
    if (Array.isArray(input)) {
        return [...input];
    }
    let rawStr = '';
    let explicitXsampa = options.format === 'xsampa';
    if (typeof input === 'string') {
        rawStr = input;
    }
    else if (input && typeof input === 'object') {
        const rec = input;
        if (Array.isArray(rec.tokens)) {
            return [...rec.tokens];
        }
        if (typeof rec.xsampa === 'string' && rec.xsampa.trim().length > 0 && options.format !== 'ipa') {
            rawStr = rec.xsampa;
            explicitXsampa = true;
        }
        else {
            rawStr = String(rec.ipa ?? rec.xsampa ?? rec.text ?? rec.input ?? '');
        }
    }
    let trimmed = rawStr.trim();
    if ((trimmed.startsWith('/') && trimmed.endsWith('/') && trimmed.length >= 2) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']') && trimmed.length >= 2)) {
        trimmed = trimmed.slice(1, -1).trim();
    }
    if (!trimmed) {
        throw new Error('Empty IPA input');
    }
    const ipaSource = explicitXsampa ? xsampaToIpa(trimmed) : trimmed;
    const normalized = normalizeIpaString(ipaSource, options);
    const topPieces = splitTopLevelPieces(normalized);
    const out = [];
    for (const piece of topPieces) {
        if (piece.kind === 'pause') {
            const pauseTok = {
                kind: 'pause',
                raw: piece.raw,
                boundary: piece.boundary,
                durationSec: piece.durationSec,
            };
            out.push(pauseTok);
            continue;
        }
        const atoms = scanWordAtoms(piece.raw);
        const sylChunks = syllabifyWordAtoms(atoms);
        // Handle cross-word leading downstep (e.g. "/ma˥ ꜜma˥/") where ꜜ stood at start of second word
        if (atoms.length > 0 &&
            atoms[0].kind === 'downstep' &&
            sylChunks.length > 0 &&
            out.length > 0) {
            const prevTok = out[out.length - 1];
            if (prevTok.kind === 'syllable') {
                prevTok.tone = {
                    ...prevTok.tone,
                    downstepAfter: true,
                };
                sylChunks[0].downstepAfter = false;
            }
        }
        for (let sIdx = 0; sIdx < sylChunks.length; sIdx++) {
            const syl = buildSyllableToken(sylChunks[sIdx], sIdx === 0, sIdx === sylChunks.length - 1, options);
            out.push(syl);
        }
    }
    if (out.length === 0) {
        throw new Error('Empty IPA input');
    }
    return out;
}
