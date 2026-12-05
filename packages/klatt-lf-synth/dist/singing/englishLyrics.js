/**
 * klatt-lf-synth/singing — English Singing Lyric Parser, Multi-Syllable `+` Continuation,
 * Cross-Beat Liaison (Resyllabification), & Acoustic Locus Helpers
 *
 * Zero external dependencies: reuses `src/frontends/english/{parser,acousticTables,lexicon}`.
 */
import { CONSONANT_SPECS, ENGLISH_VOWEL_FORMANTS, VOWEL_DEFS, } from '../frontends/english/acousticTables.js';
import { ENGLISH_LEXICON } from '../frontends/english/lexicon.js';
import { formatPhoneIpa, isAspiratedOnsetStop, parseArpabetString, parseEnglishSequence, } from '../frontends/english/parser.js';
export const MELISMA_LYRIC_TOKENS = new Set(['-', '~', 'ー', '_slur_']);
export const SYLLABLE_CONT_TOKENS = new Set(['+']);
const KANA_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FFー]/u;
const HANZI_CHAR_RE = /\p{Script=Han}/u;
const IPA_SINGING_RE = /[ʃʒθðŋɹɻɫɪɛæɑɒɔʊʌɐəɜɚɝɨˈˌːʰɡɾ]/u;
// Closed/constricted English consonants that MUST keep anatomical low F1 (250–360 Hz)
// with `f1Tracking = false` before `tBeat` or in codas (SINGING_ARCHITECTURE.md Law 3).
export const ENGLISH_CLOSED_CONSONANT_SPECS = new Set([
    'M',
    'N',
    'NG',
    'L_CLEAR',
    'L_DARK',
    'R',
    'B',
    'D',
    'G',
    'V',
    'Z',
    'ZH',
    'DH',
    'JH',
    'DX',
    'W',
    'Y',
]);
// Open-throated central vowel [ɜ] used during the sustained 80–86% core of ER/AXR
// (e.g. "world" /wɜ˞ld/, "her", "bird") before rhotic coloring at the tail.
export const ENGLISH_SINGING_EXTRA_VOWELS = Object.freeze({
    female: Object.freeze({
        ER_OPEN: [545, 1455, 2420, 3860],
        AXR_OPEN: [525, 1495, 2460, 3890],
        AX_OPEN: [582, 1510, 2790, 3995],
        AX_LAT: [472, 1165, 2830, 4010],
    }),
    male: Object.freeze({
        ER_OPEN: [475, 1265, 2105, 3380],
        AXR_OPEN: [462, 1310, 2145, 3405],
        AX_OPEN: [508, 1325, 2465, 3480],
        AX_LAT: [412, 1015, 2495, 3485],
    }),
});
const BOUND_SECOND_SYLLABLES = new Set([
    'kle',
    'tle',
    'ble',
    'ple',
    'gle',
    'dle',
    'fle',
    'zle',
    'bove',
    'der',
    'ter',
    'ver',
    'mer',
    'ner',
    'ber',
    'per',
    'mond',
    'ning',
    'sic',
    'py',
    'ty',
    'vy',
    'dy',
    'ny',
    'ly',
    'ry',
    'ven',
    'gel',
]);
const STANDALONE_SYLLABLE_ARPABET = Object.freeze({
    twin: 'T W IH1 N',
    kle: 'K AX0 L',
    lit: 'L IH1 T',
    tle: 'DX AX0 L',
    ble: 'B AX0 L',
    ple: 'P AX0 L',
    gle: 'G AX0 L',
    dle: 'D AX0 L',
    fle: 'F AX0 L',
    zle: 'Z AX0 L',
    won: 'W AH1 N',
    der: 'D AXR0',
    ter: 'T AXR0',
    ver: 'V AXR0',
    mer: 'M AXR0',
    ner: 'N AXR0',
    ber: 'B AXR0',
    per: 'P AXR0',
    bove: 'B AH1 V',
    dia: 'D AY1',
    mond: 'M AX0 N D',
    ning: 'N IH0 NG',
    sic: 'S IH0 K',
    ven: 'V AX0 N',
    gel: 'JH AX0 L',
});
// Multi-syllable overrides where standard orthographic fallback needs exact syllable splits for singing
const SINGING_WORD_SYLLABLES_OVERRIDE = Object.freeze({
    twinkle: ['T W IH1 NG', 'K AX0 L'],
    little: ['L IH1', 'DX AX0 L'],
    wonder: ['W AH1 N', 'D AXR0'],
    above: ['AX0', 'B AH1 V'],
    diamond: ['D AY1', 'AX0', 'M AX0 N D'],
    beauty: ['B Y UW1', 'T IY0'],
    heaven: ['HH EH1', 'V AX0 N'],
    angel: ['EY1 N', 'JH AX0 L'],
    gentle: ['JH EH1 N', 'T AX0 L'],
    sparkle: ['S P AA1 R', 'K AX0 L'],
    cradle: ['K R EY1', 'D AX0 L'],
    candle: ['K AE1 N', 'D AX0 L'],
});
const UNAMBIGUOUS_ENGLISH_WORDS = new Set([
    'the', 'and', 'are', 'for', 'not', 'with', 'what', 'how', 'who', 'why', 'when', 'where',
    'all', 'out', 'up', 'in', 'on', 'at', 'by', 'my', 'sky', 'fly', 'try', 'cry', 'high',
    'sigh', 'night', 'light', 'right', 'bright', 'star', 'stars', 'far', 'heart', 'world',
    'word', 'bird', 'girl', 'love', 'above', 'give', 'live', 'like', 'time', 'life', 'shine',
    'fine', 'mine', 'diamond', 'twinkle', 'little', 'wonder', 'dream', 'dreams', 'sweet',
    'sing', 'ring', 'king', 'wing', 'spring', 'summer', 'morning', 'forever', 'rainbow',
    'heaven', 'angel', 'flower', 'river', 'happy', 'music', 'beauty', 'clear', 'near', 'dear',
    'hear', 'fear', 'your', 'our', 'their', 'this', 'that', 'from', 'into', 'over', 'under',
    'never', 'ever', 'away', 'today', 'tonight', 'blue', 'true', 'new', 'now', 'down', 'town',
]);
const WEAK_ENGLISH_OVERLAP_WORDS = new Set([
    'i', 'a', 'you', 'me', 'he', 'she', 'we', 'so', 'to', 'do', 'no', 'go', 'be', 'song', 'long',
]);
const MANDARIN_ZERO_FINALS = new Set([
    'a', 'o', 'e', 'er', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng',
    'yi', 'ya', 'ye', 'yao', 'you', 'yan', 'yin', 'yang', 'ying', 'yong',
    'wu', 'wa', 'wo', 'wai', 'wei', 'wan', 'wen', 'wang', 'weng',
    'yu', 'yue', 'yuan', 'yun',
]);
function isStrictMandarinPinyin(lower) {
    if (MANDARIN_ZERO_FINALS.has(lower))
        return true;
    const m = lower.match(/^(zh|ch|sh|[bpmfdtnlgkhjqxrzcs])([a-züv]+)$/);
    if (!m)
        return false;
    const ini = m[1];
    const fin = m[2].replace(/ü/g, 'v');
    if ('bpmf'.includes(ini)) {
        if (ini === 'f')
            return /^(a|o|ei|ou|an|en|ang|eng|u)$/.test(fin);
        return /^(a|o|ai|ei|ao|ou|an|en|ang|eng|i|ie|iao|iu|ian|in|ing|u)$/.test(fin);
    }
    if ('dtnl'.includes(ini)) {
        return /^(a|e|ai|ei|ao|ou|an|en|ang|eng|ong|i|ia|ie|iao|iu|ian|in|iang|ing|u|uo|ui|uan|un|v|ve|ue)$/.test(fin);
    }
    if ('gkh'.includes(ini)) {
        return /^(a|e|ai|ei|ao|ou|an|en|ang|eng|ong|u|ua|uo|uai|ui|uan|un|uang)$/.test(fin);
    }
    if ('jqx'.includes(ini)) {
        return /^(i|ia|ie|iao|iu|ian|in|iang|ing|iong|u|ue|uan|un|v|ve)$/.test(fin);
    }
    if (ini === 'r') {
        return /^(e|i|ao|ou|an|en|ang|eng|ong|u|ua|uo|ui|uan|un)$/.test(fin);
    }
    // zh, ch, sh, z, c, s
    return /^(a|e|i|ai|ei|ao|ou|an|en|ang|eng|ong|u|ua|uo|uai|ui|uan|un|uang)$/.test(fin);
}
function isStrictJapaneseRomaji(lower) {
    return /^(?:(?:[kstnhmyrwgzdbp]|[kgnhbpmr]y|sh|ch|ts|j|f)[aiueo]|[aiueo]|n(?![aiueoy]))+$/.test(lower);
}
function hasDistinctiveEnglishOrthography(lower) {
    if (UNAMBIGUOUS_ENGLISH_WORDS.has(lower))
        return true;
    if (BOUND_SECOND_SYLLABLES.has(lower))
        return true;
    // Clusters and digraphs impossible in Mandarin Pinyin and Japanese Romaji
    if (/^(st|sk|sp|str|spr|spl|skr|skw|tw|dw|kw|pl|pr|bl|br|tr|dr|kl|kr|gl|gr|fl|fr|thr|shr|sw|sl|sm|sn|cl|cr|wh|th|kn|wr|ph)/.test(lower)) {
        return true;
    }
    if (/(gh|ck|dg|th|wh|ph)/.test(lower))
        return true;
    if (/(le|ve|ce|se|ze|ge|re|ke|te|pe|be)$/.test(lower) && lower !== 're' && lower !== 'se' && lower !== 'te' && lower !== 'ke' && lower !== 'ge' && lower !== 'be') {
        return true;
    }
    // Closed consonant endings impossible in Mandarin (-n/-ng/er) and Japanese (-n)
    if (/[bcdfklmpstvwxz]$/.test(lower))
        return true;
    if (lower.endsWith('r') && lower !== 'er')
        return true;
    return false;
}
function isArpabetLyricString(raw) {
    const parts = raw.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0)
        return false;
    if (parts.some((p) => /^[A-Z]{2,3}[012]$/.test(p)))
        return true;
    if (parts.length >= 2 && parts.every((p) => /^[A-Z_]+[012]?$/.test(p)))
        return true;
    return false;
}
/**
 * Auto-detect `'zh' | 'ja' | 'en'` from score note lyrics without false positives on
 * Mandarin Pinyin (`chun, guang, xing`) or Japanese Romaji (`sakura`).
 */
export function detectSingingLanguage(notes) {
    for (const nt of notes) {
        const lyr = String(nt.lyric ?? '').trim();
        if (!lyr || MELISMA_LYRIC_TOKENS.has(lyr))
            continue;
        if (SYLLABLE_CONT_TOKENS.has(lyr))
            return 'en';
        if (KANA_CHAR_RE.test(lyr))
            return 'ja';
        if (HANZI_CHAR_RE.test(lyr))
            return 'zh';
        if ((lyr.startsWith('/') && lyr.endsWith('/') && lyr.length > 2) ||
            (lyr.startsWith('[') && lyr.endsWith(']') && lyr.length > 2) ||
            IPA_SINGING_RE.test(lyr) ||
            isArpabetLyricString(lyr)) {
            return 'en';
        }
    }
    let enStrong = 0;
    let enWeak = 0;
    let zhStrong = 0;
    let jaStrong = 0;
    let hasUppercasePronounI = false;
    for (const nt of notes) {
        const raw = String(nt.lyric ?? '').trim();
        if (!raw || MELISMA_LYRIC_TOKENS.has(raw) || SYLLABLE_CONT_TOKENS.has(raw))
            continue;
        const stripped = raw.replace(/^[^A-Za-z0-9üv']+|[^A-Za-z0-9üv']+$/g, '');
        if (!stripped)
            continue;
        const lower = stripped.toLowerCase();
        if (lower === 'r' || lower === 'rest' || lower === 'sil' || lower === 'br' || lower === 'breath') {
            continue;
        }
        // Explicit Mandarin Pinyin tone digit (e.g. mo4, chun1, lv4)
        if (/^[a-züv]+[1-5]$/.test(lower)) {
            return 'zh';
        }
        if (stripped === 'I') {
            hasUppercasePronounI = true;
            enWeak += 2;
        }
        const isEnDistinct = hasDistinctiveEnglishOrthography(lower);
        const isZhPy = isStrictMandarinPinyin(lower);
        const isJaRom = isStrictJapaneseRomaji(lower);
        if (isEnDistinct && !isZhPy && !isJaRom) {
            enStrong += 3;
        }
        else if (isEnDistinct) {
            enStrong += 2;
        }
        else if (WEAK_ENGLISH_OVERLAP_WORDS.has(lower)) {
            enWeak += 1;
        }
        if (isZhPy && !isJaRom && !UNAMBIGUOUS_ENGLISH_WORDS.has(lower)) {
            zhStrong += 3;
        }
        else if (isZhPy && isJaRom) {
            // Single CV syllables shared by Pinyin & Romaji (e.g. ma, ni, ta, ha, mi, na)
            zhStrong += 1;
            jaStrong += 1;
        }
        if (isJaRom && !isZhPy && !UNAMBIGUOUS_ENGLISH_WORDS.has(lower)) {
            jaStrong += 3;
        }
    }
    if (enStrong > 0 && enStrong >= zhStrong && enStrong >= jaStrong) {
        return 'en';
    }
    if (enStrong === 0 && zhStrong === 0 && jaStrong === 0 && (hasUppercasePronounI || enWeak >= 2)) {
        return 'en';
    }
    if (jaStrong > zhStrong) {
        return 'ja';
    }
    if (zhStrong > 0) {
        return 'zh';
    }
    if (enWeak > 0 && hasUppercasePronounI) {
        return 'en';
    }
    return jaStrong > 0 ? 'ja' : 'zh';
}
export function resolveEnglishOnsetSpecKey(sym, idxInOnset, onsetSyms, stress, forceAsp, wordInitial, fromLiaison = false) {
    if (sym === 'P' || sym === 'T' || sym === 'K') {
        if (fromLiaison)
            return `${sym}_UNASP`;
        const asp = isAspiratedOnsetStop(sym, idxInOnset, onsetSyms, stress, forceAsp, wordInitial);
        return asp ? `${sym}_ASP` : `${sym}_UNASP`;
    }
    if (sym === 'L' || sym === 'L_CLEAR')
        return 'L_CLEAR';
    if (sym === 'L_DARK')
        return fromLiaison ? 'L_CLEAR' : 'L_DARK';
    return Object.hasOwn(CONSONANT_SPECS, sym) ? sym : 'T_UNASP';
}
export function resolveEnglishCodaSpecKey(sym) {
    if (sym === 'P')
        return 'P_UNASP';
    if (sym === 'T')
        return 'T_UNASP';
    if (sym === 'K')
        return 'K_UNASP';
    if (sym === 'L' || sym === 'L_DARK' || sym === 'L_CLEAR')
        return 'L_DARK';
    return Object.hasOwn(CONSONANT_SPECS, sym) ? sym : 'T_UNASP';
}
function buildSyllableSpecFromToken(tok, displayText) {
    const onsetSyms = tok.onset ?? [];
    const forceAspArr = tok.onsetForceAsp ?? [];
    const stress = tok.stress ?? 1;
    const wordInitial = tok.wordInitial !== false;
    const wordFinal = tok.wordFinal !== false;
    const nucleus = tok.nucleus ?? 'AA';
    const codaSyms = tok.coda ?? [];
    const onset = onsetSyms.map((sym, idx) => {
        const specKey = resolveEnglishOnsetSpecKey(sym, idx, onsetSyms, stress, Boolean(forceAspArr[idx]), wordInitial && idx === 0, false);
        const afterS = idx > 0 && onsetSyms[idx - 1] === 'S';
        const ipa = formatPhoneIpa(sym, 'onset', afterS, stress > 0, wordInitial && idx === 0, Boolean(forceAspArr[idx]));
        return { sym, specKey, ipa };
    });
    const coda = codaSyms.map((rawSym) => {
        const sym = rawSym === 'L' ? 'L_DARK' : rawSym;
        const specKey = resolveEnglishCodaSpecKey(sym);
        const ipa = formatPhoneIpa(sym, 'coda', false, stress > 0, false, false);
        return { sym, specKey, ipa };
    });
    const vDef = Object.hasOwn(VOWEL_DEFS, nucleus) ? VOWEL_DEFS[nucleus] : VOWEL_DEFS.AA;
    const isDiphthong = Boolean(vDef.diphthong);
    const isSyllabicRhotic = nucleus === 'ER' || nucleus === 'AXR';
    let primaryVowelKey = nucleus;
    let offglideVowelKey = null;
    if (isDiphthong) {
        primaryVowelKey = `${nucleus}_1`;
        offglideVowelKey = `${nucleus}_2`;
    }
    else if (nucleus === 'ER') {
        primaryVowelKey = 'ER_OPEN';
        offglideVowelKey = 'ER';
    }
    else if (nucleus === 'AXR') {
        primaryVowelKey = 'AXR_OPEN';
        offglideVowelKey = 'AXR';
    }
    else if (nucleus === 'AX') {
        const beforeDarkL = coda.length > 0 && coda[0].sym === 'L_DARK';
        primaryVowelKey = beforeDarkL ? 'AX_LAT' : coda.length === 0 ? 'AX_OPEN' : 'AX';
        offglideVowelKey = null;
    }
    else {
        primaryVowelKey = nucleus;
        offglideVowelKey = null;
    }
    const stressMark = stress === 1 ? 'ˈ' : stress === 2 ? 'ˌ' : '';
    const nucIpa = vDef.ipa;
    const ipaStr = `${stressMark}${onset.map((c) => c.ipa).join('')}${nucIpa}${coda.map((c) => c.ipa).join('')}`;
    return {
        word: tok.word || displayText,
        displayText,
        phoneticText: ipaStr,
        stress,
        wordInitial,
        wordFinal,
        onset,
        nucleus,
        primaryVowelKey,
        offglideVowelKey,
        isDiphthong,
        isSyllabicRhotic,
        coda,
    };
}
function rebuildSyllablePhoneticText(syl) {
    const vDef = Object.hasOwn(VOWEL_DEFS, syl.nucleus) ? VOWEL_DEFS[syl.nucleus] : VOWEL_DEFS.AA;
    const stressMark = syl.stress === 1 ? 'ˈ' : syl.stress === 2 ? 'ˌ' : '';
    syl.phoneticText = `${stressMark}${syl.onset.map((c) => c.ipa).join('')}${vDef.ipa}${syl.coda.map((c) => c.ipa).join('')}`;
}
function fitParsedSyllablesToSlots(rawSyls, slotCount) {
    const syls = rawSyls.map((s) => ({
        ...s,
        onset: [...(s.onset ?? [])],
        onsetForceAsp: [...(s.onsetForceAsp ?? [])],
        coda: [...(s.coda ?? [])],
    }));
    if (syls.length <= slotCount || slotCount <= 0) {
        return syls;
    }
    // Pass 1: Remove medial onsetless/codaless hiatus schwa (e.g. "di-a-mond" -> "dia-mond" on 2 notes)
    while (syls.length > slotCount) {
        let removed = false;
        for (let k = 1; k < syls.length - 1; k++) {
            const mid = syls[k];
            if ((mid.stress ?? 0) === 0 &&
                (mid.onset?.length ?? 0) === 0 &&
                (mid.coda?.length ?? 0) === 0 &&
                (mid.nucleus === 'AX' || mid.nucleus === 'IX')) {
                syls.splice(k, 1);
                removed = true;
                break;
            }
        }
        if (!removed)
            break;
    }
    // Pass 2: Fold trailing onsetless schwa/rhotic (e.g. "fire" / "flower" on 1 note -> diphthong + R)
    while (syls.length > slotCount && syls.length >= 2) {
        const last = syls[syls.length - 1];
        const prev = syls[syls.length - 2];
        if ((last.onset?.length ?? 0) === 0 && (last.stress ?? 0) === 0) {
            if (last.nucleus === 'AXR' && !(prev.coda ?? []).includes('R')) {
                prev.coda = [...(prev.coda ?? []), 'R', ...(last.coda ?? [])];
            }
            else {
                prev.coda = [...(prev.coda ?? []), ...(last.coda ?? [])];
            }
            prev.wordFinal = true;
            syls.pop();
        }
        else {
            break;
        }
    }
    // Pass 3: General fallback merge into final slot so final consonants are preserved
    while (syls.length > slotCount && syls.length >= 2) {
        const last = syls.pop();
        const prev = syls[syls.length - 1];
        prev.coda = [...(prev.coda ?? []), ...(last.onset ?? []), ...(last.coda ?? [])];
        prev.wordFinal = true;
    }
    return syls;
}
function cleanWordSurface(raw) {
    return raw.replace(/^[,.;:!?'"“”‘’()]+|[,.;:!?'"“”‘’()]+$/g, '');
}
function parseWordIntoTokens(rawWord, nextWordRaw, isBoundStandalone = false) {
    const trimmed = rawWord.trim();
    if (!trimmed)
        return parseArpabetString('AA1', 'ah');
    // Direct /IPA/ or [IPA] or ARPAbet input
    if ((trimmed.startsWith('/') && trimmed.endsWith('/') && trimmed.length > 2) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']') && trimmed.length > 2) ||
        IPA_SINGING_RE.test(trimmed) ||
        isArpabetLyricString(trimmed)) {
        const direct = parseEnglishSequence(trimmed).filter((t) => t.kind === 'syllable');
        if (direct.length > 0)
            return direct;
    }
    const clean = cleanWordSurface(trimmed).replace(/^-+|-+$/g, '');
    const lower = clean.toLowerCase();
    if (!lower)
        return parseArpabetString('AA1', trimmed || 'ah');
    // Context-sensitive articles in singing ('a', 'an', 'the')
    if (!isBoundStandalone) {
        if (lower === 'a') {
            return parseArpabetString('AX0', clean);
        }
        if (lower === 'an') {
            return parseArpabetString('AX0 N', clean);
        }
        if (lower === 'the') {
            let nextStartsVowel = false;
            if (nextWordRaw) {
                const nxtClean = cleanWordSurface(nextWordRaw).replace(/^-+|-+$/g, '');
                if (nxtClean) {
                    const nxtSyls = parseEnglishSequence(nxtClean).filter((t) => t.kind === 'syllable');
                    if (nxtSyls.length > 0 && (nxtSyls[0].onset?.length ?? 0) === 0) {
                        nextStartsVowel = true;
                    }
                }
            }
            return parseArpabetString(nextStartsVowel ? 'DH IY0' : 'DH AX0', clean);
        }
    }
    // Singing multi-syllable curated split overrides
    if (Object.hasOwn(SINGING_WORD_SYLLABLES_OVERRIDE, lower)) {
        const arpaSyls = SINGING_WORD_SYLLABLES_OVERRIDE[lower];
        return arpaSyls.map((arpa, idx) => {
            const parsed = parseArpabetString(arpa, idx === 0 ? clean : `${clean}(${idx + 1})`)[0];
            parsed.word = clean;
            parsed.syllableIndex = idx;
            parsed.wordSylCount = arpaSyls.length;
            parsed.wordInitial = idx === 0;
            parsed.wordFinal = idx === arpaSyls.length - 1;
            return parsed;
        });
    }
    // Standalone bound syllable fragment (e.g. 'kle', 'tle', 'bove', 'der', 'mond')
    if (Object.hasOwn(STANDALONE_SYLLABLE_ARPABET, lower)) {
        return parseArpabetString(STANDALONE_SYLLABLE_ARPABET[lower], clean);
    }
    const seq = parseEnglishSequence(clean).filter((t) => t.kind === 'syllable');
    if (seq.length > 0)
        return seq;
    return parseArpabetString('AA1', clean);
}
function isRestNote(note, parsedMidi) {
    if (parsedMidi === null)
        return true;
    const lyr = String(note.lyric ?? '').trim().toLowerCase();
    return lyr === 'r' || lyr === 'rest' || lyr === 'sil';
}
function findNextLexicalWord(notes, parsedMidis, afterIdx) {
    for (let j = afterIdx; j < notes.length; j++) {
        if (isRestNote(notes[j], parsedMidis[j]))
            return null;
        const lyr = String(notes[j].lyric ?? '').trim();
        if (!lyr || MELISMA_LYRIC_TOKENS.has(lyr) || SYLLABLE_CONT_TOKENS.has(lyr))
            continue;
        return lyr;
    }
    return null;
}
/**
 * Resolve all notes in an English `VocalScore` into structured syllables, handling:
 *  1. Multi-syllable words across `+` continuation notes (`"twinkle" +`, `"wonder" +`, `"above" +`, `"diamond" +`)
 *     including melisma `-` interleaved within a word (`"wonder" - +`).
 *  2. Split-syllable note pairs (`"twin" "kle"`, `"lit" "tle"`, `"won" "der"`, `"a" "bove"`, `"dia" "mond"`,
 *     or hyphenated `"twin-" "-kle"`).
 *  3. Direct `/IPA/` or ARPAbet (`"S K AY1"`).
 */
export function resolveEnglishNoteLyrics(notes, parsedMidis) {
    const n = notes.length;
    const out = new Array(n).fill(null);
    let i = 0;
    while (i < n) {
        const note = notes[i];
        const midi = parsedMidis[i];
        const rawLyric = String(note.lyric ?? '').trim();
        if (isRestNote(note, midi)) {
            out[i] = {
                kind: 'rest',
                displayText: note.breath ? 'breath' : '',
                phoneticText: '',
            };
            i++;
            continue;
        }
        if (MELISMA_LYRIC_TOKENS.has(rawLyric)) {
            out[i] = {
                kind: 'melisma',
                displayText: '-',
                phoneticText: '-',
            };
            i++;
            continue;
        }
        // Orphan '+' without a preceding multi-syllable head degrades gracefully to melisma
        if (SYLLABLE_CONT_TOKENS.has(rawLyric)) {
            out[i] = {
                kind: 'melisma',
                displayText: '-',
                phoneticText: '-',
                isContinuationPlus: true,
            };
            i++;
            continue;
        }
        // Collect any subsequent `+` (and interleaved `-` melisma) notes belonging to this word
        const slotNoteIndices = [i];
        let scan = i + 1;
        while (scan < n) {
            if (isRestNote(notes[scan], parsedMidis[scan]))
                break;
            const scanLyr = String(notes[scan].lyric ?? '').trim();
            if (SYLLABLE_CONT_TOKENS.has(scanLyr)) {
                slotNoteIndices.push(scan);
                scan++;
            }
            else if (MELISMA_LYRIC_TOKENS.has(scanLyr)) {
                out[scan] = {
                    kind: 'melisma',
                    displayText: '-',
                    phoneticText: '-',
                };
                scan++;
            }
            else {
                break;
            }
        }
        // Check if there are NO `+` continuations, and `i` + `scan` form a manual split-syllable word
        // (e.g. `twin` + `kle`, `lit` + `tle`, `won` + `der`, `a` + `bove`, `dia` + `mond`, or `twin-` + `kle`)
        if (slotNoteIndices.length === 1 &&
            scan < n &&
            !isRestNote(notes[scan], parsedMidis[scan]) &&
            !rawLyric.startsWith('/') &&
            !rawLyric.startsWith('[') &&
            !isArpabetLyricString(rawLyric)) {
            const nextRaw = String(notes[scan].lyric ?? '').trim();
            if (nextRaw &&
                !MELISMA_LYRIC_TOKENS.has(nextRaw) &&
                !SYLLABLE_CONT_TOKENS.has(nextRaw) &&
                !nextRaw.startsWith('/') &&
                !isArpabetLyricString(nextRaw)) {
                const hasExplicitHyphen = rawLyric.endsWith('-') || nextRaw.startsWith('-');
                const c1 = cleanWordSurface(rawLyric).replace(/^-+|-+$/g, '').toLowerCase();
                const c2 = cleanWordSurface(nextRaw).replace(/^-+|-+$/g, '').toLowerCase();
                const joined = c1 + c2;
                const isKnownSplitWord = Boolean(c1 && c2) &&
                    (hasExplicitHyphen ||
                        (BOUND_SECOND_SYLLABLES.has(c2) &&
                            (Object.hasOwn(SINGING_WORD_SYLLABLES_OVERRIDE, joined) ||
                                Object.hasOwn(ENGLISH_LEXICON, joined))));
                if (isKnownSplitWord) {
                    const splitNoteIndices = [i, scan];
                    const dispParts = [
                        cleanWordSurface(rawLyric) || rawLyric,
                        cleanWordSurface(nextRaw) || nextRaw,
                    ];
                    let scanAfter = scan + 1;
                    while (scanAfter < n && !isRestNote(notes[scanAfter], parsedMidis[scanAfter])) {
                        const lAfter = String(notes[scanAfter].lyric ?? '').trim();
                        if (MELISMA_LYRIC_TOKENS.has(lAfter)) {
                            out[scanAfter] = { kind: 'melisma', displayText: '-', phoneticText: '-' };
                            scanAfter++;
                        }
                        else {
                            break;
                        }
                    }
                    const nextWordAfterPair = findNextLexicalWord(notes, parsedMidis, scanAfter);
                    const rawTokens = parseWordIntoTokens(joined, nextWordAfterPair, false);
                    const fitted = fitParsedSyllablesToSlots(rawTokens, splitNoteIndices.length);
                    for (let sIdx = 0; sIdx < splitNoteIndices.length; sIdx++) {
                        const nIdx = splitNoteIndices[sIdx];
                        const pTok = fitted[Math.min(sIdx, fitted.length - 1)];
                        const disp = dispParts[sIdx];
                        const sylSpec = buildSyllableSpecFromToken(pTok, disp);
                        sylSpec.wordInitial = sIdx === 0;
                        sylSpec.wordFinal = sIdx === splitNoteIndices.length - 1;
                        out[nIdx] = {
                            kind: 'lyric',
                            displayText: disp,
                            phoneticText: sylSpec.phoneticText,
                            syllable: sylSpec,
                        };
                    }
                    i = scanAfter;
                    continue;
                }
            }
        }
        const nextWordAfter = findNextLexicalWord(notes, parsedMidis, scan);
        const rawTokens = parseWordIntoTokens(rawLyric || 'ah', nextWordAfter, false);
        const fitted = fitParsedSyllablesToSlots(rawTokens, slotNoteIndices.length);
        const cleanDispHead = cleanWordSurface(rawLyric) || rawLyric || 'ah';
        for (let sIdx = 0; sIdx < slotNoteIndices.length; sIdx++) {
            const nIdx = slotNoteIndices[sIdx];
            if (sIdx < fitted.length) {
                const pTok = fitted[sIdx];
                const disp = sIdx === 0
                    ? cleanDispHead
                    : `${cleanDispHead}(${sIdx + 1})`;
                const sylSpec = buildSyllableSpecFromToken(pTok, disp);
                sylSpec.wordInitial = sIdx === 0;
                sylSpec.wordFinal = sIdx === slotNoteIndices.length - 1;
                out[nIdx] = {
                    kind: 'lyric',
                    displayText: disp,
                    phoneticText: sylSpec.phoneticText,
                    syllable: sylSpec,
                    isContinuationPlus: sIdx > 0,
                };
            }
            else {
                // If user wrote more '+' than syllables in word, sustain last syllable smoothly
                out[nIdx] = {
                    kind: 'melisma',
                    displayText: '-',
                    phoneticText: '-',
                    isContinuationPlus: true,
                };
            }
        }
        i = scan;
    }
    return out.map((item) => item ?? {
        kind: 'rest',
        displayText: '',
        phoneticText: '',
    });
}
/**
 * Apply English Cross-Beat Liaison (Resyllabification):
 * When a syllable's final note (after any melisma chain) ends with a linkable consonant
 * (e.g. `up` `-P`, `like` `-K`, `in` `-N`, `what` `-T`, `hold` `-D` in `hold on`, `diamond` `-D` in `diamond in`)
 * and the immediately following note is `legato`, pitched, non-rest, non-melisma, and has
 * ZERO onset consonants (`onset.length === 0`, e.g. `above`, `a`, `in`, `on`),
 * transfer that final coda consonant into the next note's pre-utterance `onset`!
 */
export function applyEnglishCrossBeatLiaison(resolved, legatoFlags) {
    for (let i = 0; i < resolved.length - 1; i++) {
        const cur = resolved[i];
        if (cur.kind !== 'lyric' || !cur.syllable)
            continue;
        // Walk to the end of any melisma chain attached to `cur`
        let tailNoteIdx = i;
        while (tailNoteIdx + 1 < resolved.length && resolved[tailNoteIdx + 1].kind === 'melisma') {
            tailNoteIdx++;
        }
        const nextIdx = tailNoteIdx + 1;
        if (nextIdx >= resolved.length)
            continue;
        const nxt = resolved[nextIdx];
        if (nxt.kind !== 'lyric' || !nxt.syllable)
            continue;
        if (!legatoFlags[nextIdx])
            continue;
        const curCoda = cur.syllable.coda;
        const nxtOnset = nxt.syllable.onset;
        if (curCoda.length === 0 || nxtOnset.length > 0)
            continue;
        const lastCoda = curCoda[curCoda.length - 1];
        // Velar nasal /ŋ/ cannot form a legal English syllable onset
        if (lastCoda.sym === 'NG')
            continue;
        const moved = curCoda.pop();
        const onsetSym = moved.sym === 'L_DARK' ? 'L_CLEAR' : moved.sym;
        const onsetSpecKey = resolveEnglishOnsetSpecKey(onsetSym, 0, [onsetSym], nxt.syllable.stress, false, false, true);
        const onsetIpa = onsetSym === 'L_CLEAR'
            ? 'l'
            : onsetSym === 'P' || onsetSym === 'T' || onsetSym === 'K'
                ? onsetSym.toLowerCase()
                : moved.ipa;
        nxtOnset.unshift({
            sym: onsetSym,
            specKey: onsetSpecKey,
            ipa: onsetIpa,
            fromLiaison: true,
        });
        nxt.liaisonEventLabel = `${cur.displayText} → ${nxt.displayText} [${onsetIpa}] 跨拍连诵`;
        rebuildSyllablePhoneticText(cur.syllable);
        rebuildSyllablePhoneticText(nxt.syllable);
        cur.phoneticText = cur.syllable.phoneticText;
        nxt.phoneticText = nxt.syllable.phoneticText;
    }
}
/**
 * Estimate raw pre-utterance duration and segment breakdown for an English onset cluster
 * (`0..3` consonants), enforcing post-`/s/` de-aspiration (`~28 ms` closure + `~12 ms` VOT).
 */
export function buildEnglishOnsetClusterPlan(syl, consonantVelocity) {
    if (!syl || syl.onset.length === 0) {
        return { segments: [], rawPreSec: 0.0, category: 'zero', startsVoiceless: false };
    }
    const velScale = Math.max(0.55, Math.min(1.65, 1.0 / Math.max(0.5, Math.min(2.0, consonantVelocity))));
    const len = syl.onset.length;
    const clusterMul = len >= 3 ? 0.66 : len === 2 ? 0.78 : 1.0;
    const segments = [];
    let totalSec = 0.0;
    for (let idx = 0; idx < len; idx++) {
        const item = syl.onset[idx];
        const spec = CONSONANT_SPECS[item.specKey] ?? CONSONANT_SPECS.T_UNASP;
        const afterS = idx > 0 && syl.onset[idx - 1].sym === 'S';
        const followedBySonorant = idx + 1 < len;
        let rawDur = 0.048;
        let closureFrac = 0.0;
        switch (spec.kind) {
            case 'stop_asp': {
                const cl = followedBySonorant ? 0.032 : 0.038;
                const vot = followedBySonorant ? 0.032 : syl.stress === 0 ? 0.030 : 0.044;
                rawDur = (cl + vot) * velScale;
                closureFrac = cl / (cl + vot);
                break;
            }
            case 'stop_unasp': {
                // Post-/s/ rule (star, sky, spy): short ~28 ms closure + ultra-short ~12 ms VOT!
                const cl = afterS
                    ? followedBySonorant
                        ? 0.024
                        : 0.028
                    : item.fromLiaison
                        ? 0.022
                        : 0.030;
                const vot = afterS ? 0.012 : item.fromLiaison ? 0.014 : 0.016;
                rawDur = (cl + vot) * velScale;
                closureFrac = cl / (cl + vot);
                break;
            }
            case 'stop_voiced': {
                const cl = (followedBySonorant ? 0.030 : item.fromLiaison ? 0.028 : 0.038) * (len >= 3 ? 0.85 : 1.0);
                const vot = 0.010;
                rawDur = (cl + vot) * velScale;
                closureFrac = cl / (cl + vot);
                break;
            }
            case 'affricate_voiceless': {
                const cl = 0.034 * clusterMul;
                const fr = 0.048 * clusterMul;
                rawDur = (cl + fr) * velScale;
                closureFrac = cl / (cl + fr);
                break;
            }
            case 'affricate_voiced': {
                const cl = 0.030 * clusterMul;
                const fr = 0.042 * clusterMul;
                rawDur = (cl + fr) * velScale;
                closureFrac = cl / (cl + fr);
                break;
            }
            case 'fricative': {
                const baseFric = spec.voiced
                    ? spec.ipa === 'ð'
                        ? 0.044
                        : 0.056
                    : spec.sibilant
                        ? len >= 2
                            ? 0.056
                            : 0.080
                        : 0.072;
                rawDur = baseFric * (len >= 3 ? 0.82 : len === 2 && !spec.sibilant ? 0.78 : 1.0) * velScale;
                break;
            }
            case 'glottal_fric': {
                rawDur = 0.056 * clusterMul * velScale;
                break;
            }
            case 'nasal': {
                rawDur = (item.fromLiaison ? 0.048 : 0.058) * clusterMul * velScale;
                break;
            }
            case 'lateral_clear':
            case 'lateral_dark': {
                rawDur = (followedBySonorant || idx > 0 ? 0.040 : item.fromLiaison ? 0.046 : 0.056) * velScale;
                break;
            }
            case 'approximant_r': {
                rawDur = (idx > 0 ? 0.038 : item.fromLiaison ? 0.044 : 0.058) * velScale;
                break;
            }
            case 'glide': {
                const prevWasVoiceless = idx > 0 && !segments[idx - 1].spec.voiced;
                rawDur = (prevWasVoiceless ? 0.026 : idx > 0 ? 0.034 : 0.046) * velScale;
                break;
            }
            case 'tap': {
                rawDur = 0.024 * velScale;
                break;
            }
        }
        segments.push({ item, spec, rawDurSec: rawDur, closureFrac });
        totalSec += rawDur;
    }
    const firstSpec = segments[0].spec;
    const lastSpec = segments[segments.length - 1].spec;
    const startsVoiceless = !firstSpec.voiced;
    const category = !lastSpec.voiced
        ? 'voiceless'
        : lastSpec.kind === 'glide' && len === 1
            ? 'zero'
            : 'voiced';
    return {
        segments,
        rawPreSec: totalSec,
        category,
        startsVoiceless,
    };
}
const LABIAL_CONSONANT_IPA = new Set(['pʰ', 'p', 'b', 'm', 'f', 'v']);
/**
 * Compute coarticulated locus formants (F1–F4 Hz) for an English consonant given the
 * adjacent vowel/sonorant formant target.
 */
export function getEnglishConsonantLocus(spec, refVowelForm, gender, invVt, formantScale) {
    if (spec.kind === 'glottal_fric') {
        return [refVowelForm[0], refVowelForm[1], refVowelForm[2], refVowelForm[3]];
    }
    if (spec.velarNasal) {
        const f2Pivot = (gender === 'male' ? 1420.0 : 1680.0) * invVt * formantScale[1];
        const ngKey = refVowelForm[1] >= f2Pivot ? 'NG_FRONT' : 'NG_BACK';
        const ngRaw = ENGLISH_VOWEL_FORMANTS[gender][ngKey];
        const scaled = [
            ngRaw[0] * invVt * formantScale[0],
            ngRaw[1] * invVt * formantScale[1],
            ngRaw[2] * invVt * formantScale[2],
            ngRaw[3] * invVt * formantScale[3],
        ];
        return [
            scaled[0],
            0.65 * scaled[1] + 0.35 * refVowelForm[1],
            scaled[2],
            scaled[3],
        ];
    }
    const raw = gender === 'male' ? spec.locusM : spec.locusF;
    if (!raw) {
        return [refVowelForm[0], refVowelForm[1], refVowelForm[2], refVowelForm[3]];
    }
    const scaled = [
        raw[0] * invVt * formantScale[0],
        raw[1] * invVt * formantScale[1],
        raw[2] * invVt * formantScale[2],
        raw[3] * invVt * formantScale[3],
    ];
    if (spec.velar) {
        return [
            scaled[0],
            0.46 * scaled[1] + 0.54 * refVowelForm[1],
            0.72 * scaled[2] + 0.28 * refVowelForm[2],
            scaled[3],
        ];
    }
    if (LABIAL_CONSONANT_IPA.has(spec.ipa)) {
        return [
            scaled[0],
            0.42 * scaled[1] + 0.58 * refVowelForm[1],
            0.54 * scaled[2] + 0.46 * refVowelForm[2],
            scaled[3],
        ];
    }
    if (spec.kind === 'approximant_r') {
        return [
            scaled[0],
            0.72 * scaled[1] + 0.28 * refVowelForm[1],
            scaled[2],
            scaled[3],
        ];
    }
    return scaled;
}
