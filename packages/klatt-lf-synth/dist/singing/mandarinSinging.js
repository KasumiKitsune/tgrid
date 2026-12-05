/**
 * klatt-lf-synth/singing — Mandarin Lyric Polyphone Disambiguation & Erhua Singing Decomposition
 *
 * Implements:
 *  1. Cross-note whole-phrase Mandarin polyphone disambiguation (`resolveMandarinSingingLyrics`):
 *     Reconstructs contiguous Hanzi clauses across melisma/tie tokens (`-`, `~`, `ー`, `_slur_`)
 *     so split words like `长(G3) - (A3) 亭(C4)` resolve to `chang2 ting2` while `长(G3) 大(A3)`
 *     resolves to `zhang3 da4`, with zero external runtime dependencies via unified `builtinHanzi`.
 *  2. Singing-specific Erhua (`儿化韵`) decomposition (`decomposeMandarinSingingSyllable` &
 *     `computeErhuaSingingSplit`):
 *     Unlike speech where rhotic coloration starts early, singing erhua (`"花儿"`, `"鸟儿"`,
 *     `"一点儿"`, `"hua1r"`) sustains a 100% pure non-retroflex primary vowel nucleus across
 *     the first 82%–88% of the note (and 100% of intermediate melisma notes), gliding smoothly
 *     into `offglideKey = 'er_r'` (low F3 ~1555–1710 Hz `[ɚ]`) only in the final 60–100 ms.
 */
import { SINGING_HANZI_PINYIN, SINGING_POLYPHONE_PHRASES, applyContextualPolyphoneRules, getBuiltinSingingHanziMap, getBuiltinSingingPhraseBuckets, getBuiltinSingingPolyphonePhrases, } from '../frontends/mandarin/builtinHanzi.js';
import { decomposeFinal, formatMarkedPinyin, getHanziResolver, getVowelPhoneIpa, parsePinyinSequence, } from '../frontends/mandarin/parser.js';
export { SINGING_HANZI_PINYIN, SINGING_POLYPHONE_PHRASES };
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const HANZI_CHAR_RE = /\p{Script=Han}/u;
const MELISMA_TOKENS = new Set(['-', '~', 'ー', '_slur_']);
const REST_TOKENS = new Set([
    '',
    'r',
    'rest',
    'sil',
    '_',
    '0',
    'breath',
    'br',
    'inhale',
    '换气',
    '吸气',
    '^',
]);
/**
 * Compute the singing duration split for an erhua (`儿化韵`) note so that:
 *  - The first 82%–88%+ of the note sustains a pure non-retroflex main vowel nucleus.
 *  - Only the final 60–100 ms (on standard notes >= 360 ms) glides smoothly into `er_r` `[ɚ]`.
 */
export function computeErhuaSingingSplit(rimeDurSec) {
    const safeDur = Math.max(0.04, Number(rimeDurSec) || 0.5);
    let erhuaOffglideDurSec;
    if (safeDur >= 0.36) {
        erhuaOffglideDurSec = clamp(safeDur * 0.15, 0.060, Math.min(0.100, safeDur * 0.178));
    }
    else {
        erhuaOffglideDurSec = clamp(safeDur * 0.15, Math.min(0.024, safeDur * 0.18), safeDur * 0.18);
    }
    const mainVowelDurSec = Math.max(0.02, safeDur - erhuaOffglideDurSec);
    const nonRetroflexRatio = mainVowelDurSec / safeDur;
    return {
        mainVowelDurSec,
        erhuaOffglideDurSec,
        nonRetroflexRatio,
    };
}
function resolveStemSingingVowelKeys(initial, stemFinal) {
    const decomp = decomposeFinal(initial, stemFinal, 1);
    const segs = decomp.segments;
    let medialKey = null;
    let nucleusKey = 'a_mid';
    let offglideKey = null;
    if (segs.length === 1) {
        nucleusKey = segs[0].v;
    }
    else if (segs.length === 2) {
        if (segs[0].fixedSec !== undefined) {
            medialKey = segs[0].v;
            nucleusKey = segs[1].v;
        }
        else if (stemFinal === 'e') {
            // Open-syllable 'e' (歌, 河): sustain steady 'e_mid' rather than treating 'e_mid' as a short offglide
            nucleusKey = 'e_mid';
            offglideKey = null;
        }
        else if (stemFinal === 'er') {
            nucleusKey = 'er_r';
            offglideKey = null;
        }
        else {
            nucleusKey = segs[0].v;
            offglideKey = segs[1].v;
        }
    }
    else if (segs.length >= 3) {
        medialKey = segs[0].v;
        nucleusKey = segs[1].v;
        offglideKey = segs[segs.length - 1].v;
    }
    return {
        medialKey,
        nucleusKey,
        offglideKey,
        coda: decomp.coda,
    };
}
function lookupSingleHanziPinyin(ch) {
    const ext = getHanziResolver();
    if (ext) {
        const res = ext(ch, { lexicalNeutralTone: false });
        const item = res?.items?.[0];
        if (item?.pinyinNum && item.overridden !== false) {
            return item.pinyinNum;
        }
        const singingMap = getBuiltinSingingHanziMap();
        if (Object.hasOwn(singingMap, ch)) {
            return singingMap[ch];
        }
        if (item?.pinyinNum) {
            return item.pinyinNum;
        }
    }
    const singingMap = getBuiltinSingingHanziMap();
    if (Object.hasOwn(singingMap, ch)) {
        return singingMap[ch];
    }
    const parsed = parsePinyinSequence(ch, { lexicalNeutralTone: false });
    const syl = parsed.find((t) => t.kind === 'syllable');
    return syl?.pinyin ?? 'a1';
}
/**
 * Decompose a single Mandarin singing syllable (Pinyin such as `"hua1r"`, `"chang2"`,
 * `"dian3r"` or Hanzi such as `"花儿"`, `"鸟儿"`, `"一点儿"`) into singing sub-syllabic targets.
 *
 * For erhua syllables (`isErhua = true`), `nucleusKey` is strictly the pure non-retroflex
 * stem vowel (e.g. `a_mid` for `花儿`, `a_back` for `鸟儿`, `ian_e` for `一点儿`),
 * and `offglideKey` is `'er_r'` so retroflexion is deferred to the final 60–100 ms.
 */
export function decomposeMandarinSingingSyllable(lyricOrPinyin) {
    const trimmed = String(lyricOrPinyin ?? '').trim();
    let pyInput = trimmed;
    const annotMatch = trimmed.match(/^([^\x00-\x7F]+)[\(\[]([a-zA-Z:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ0-5]+)[\)\]]$/);
    if (annotMatch) {
        pyInput = annotMatch[2];
    }
    else if (HANZI_CHAR_RE.test(trimmed)) {
        const hanziOnly = Array.from(trimmed).filter((c) => HANZI_CHAR_RE.test(c));
        if (hanziOnly.length >= 2 && hanziOnly[hanziOnly.length - 1] === '儿') {
            const stemChar = hanziOnly[hanziOnly.length - 2];
            const stemPy = lookupSingleHanziPinyin(stemChar);
            const toneDigit = stemPy.match(/[1-5]$/)?.[0] ?? '1';
            const stemBase = stemPy.replace(/[0-5]$/, '');
            pyInput = `${stemBase}r${toneDigit}`;
        }
        else if (hanziOnly.length > 0) {
            pyInput = lookupSingleHanziPinyin(hanziOnly[0]);
        }
    }
    const parsed = parsePinyinSequence(pyInput, { lexicalNeutralTone: false });
    const syl = parsed.find((t) => t.kind === 'syllable');
    const initial = syl?.initial ?? '';
    const final = syl?.final ?? 'a';
    const lexicalTone = syl?.tone ?? 1;
    const isErhua = final.length >= 2 && final.endsWith('r') && final !== 'er';
    const stemFinal = isErhua ? final.slice(0, -1) : final;
    const stemKeys = resolveStemSingingVowelKeys(initial, stemFinal);
    // Reconstruct canonical orthographic base for tone-number and marked pinyin
    let orthoStem = initial + stemFinal;
    if (initial === 'y') {
        if (stemFinal === 'v')
            orthoStem = 'yu';
        else if (stemFinal.startsWith('v'))
            orthoStem = 'yu' + stemFinal.slice(1);
        else if (stemFinal === 'i' || stemFinal === 'in' || stemFinal === 'ing')
            orthoStem = 'y' + stemFinal;
        else if (stemFinal.startsWith('i'))
            orthoStem = 'y' + stemFinal.slice(1);
        else
            orthoStem = 'y' + stemFinal;
    }
    else if (initial === 'w') {
        if (stemFinal === 'u')
            orthoStem = 'wu';
        else if (stemFinal.startsWith('u'))
            orthoStem = 'w' + stemFinal.slice(1);
        else
            orthoStem = 'w' + stemFinal;
    }
    else if ((initial === 'j' || initial === 'q' || initial === 'x') && stemFinal.startsWith('v')) {
        orthoStem = initial + 'u' + stemFinal.slice(1);
    }
    const markedStem = formatMarkedPinyin(orthoStem, lexicalTone);
    const pinyin = isErhua ? `${orthoStem}${lexicalTone}r` : `${orthoStem}${lexicalTone}`;
    const marked = isErhua ? `${markedStem}r` : markedStem;
    const ipa = getVowelPhoneIpa(initial, final);
    if (isErhua) {
        // Pure non-retroflex stem nucleus + deferred 'er_r' tail offglide
        let erhuaNucleus = stemKeys.nucleusKey;
        if (erhuaNucleus === 'er_a')
            erhuaNucleus = 'a_mid';
        else if (erhuaNucleus === 'er_e' || erhuaNucleus === 'er_onset')
            erhuaNucleus = 'e_mid';
        return {
            initial,
            final,
            stemFinal,
            lexicalTone,
            pinyin,
            marked,
            ipa,
            medialKey: stemKeys.medialKey,
            nucleusKey: erhuaNucleus,
            offglideKey: 'er_r',
            coda: null,
            isErhua: true,
        };
    }
    return {
        initial,
        final,
        stemFinal,
        lexicalTone,
        pinyin,
        marked,
        ipa,
        medialKey: stemKeys.medialKey,
        nucleusKey: stemKeys.nucleusKey,
        offglideKey: stemKeys.offglideKey,
        coda: stemKeys.coda,
        isErhua: false,
    };
}
/**
 * Resolve an entire score's Mandarin note lyrics with cross-melisma phrase polyphone
 * disambiguation and singing erhua decomposition.
 */
export function resolveMandarinSingingLyrics(rawNoteLyrics) {
    const count = rawNoteLyrics.length;
    const results = new Array(count).fill(null);
    let clauseSlots = [];
    const noteErhuaFlags = new Uint8Array(count);
    const noteDisplayTexts = new Array(count).fill('');
    let seenAnyLyric = false;
    const singingPhrases = getBuiltinSingingPolyphonePhrases();
    const phraseBuckets = getBuiltinSingingPhraseBuckets();
    const flushClause = () => {
        if (clauseSlots.length === 0)
            return;
        const chars = clauseSlots.map((s) => s.char);
        const clauseStr = chars.join('');
        const pinyins = new Array(chars.length);
        const locked = new Array(chars.length).fill(false);
        // 1. Optional external resolver baseline on the reconstructed melisma-free clause
        const ext = getHanziResolver();
        const extRes = ext ? ext(clauseStr, { lexicalNeutralTone: false }) : null;
        const extItems = extRes?.items?.filter((it) => it.kind === 'hanzi' || it.kind === 'number') ?? [];
        for (let k = 0; k < chars.length; k++) {
            const slot = clauseSlots[k];
            if (slot.explicitPinyin) {
                pinyins[k] = slot.explicitPinyin;
                locked[k] = true;
            }
            else if (extItems.length === chars.length && extItems[k]?.pinyinNum) {
                pinyins[k] = extItems[k].pinyinNum;
                if (extItems[k].overridden !== false) {
                    locked[k] = true;
                }
            }
            else {
                pinyins[k] = lookupSingleHanziPinyin(chars[k]);
            }
        }
        // 2. Longest-match singing polyphone phrase scan (4 -> 3 -> 2 chars)
        let pos = 0;
        while (pos < chars.length) {
            if (locked[pos]) {
                pos++;
                continue;
            }
            let matchedLen = 0;
            for (const bucket of phraseBuckets) {
                if (bucket.length === 0)
                    continue;
                const len = Array.from(bucket[0]).length;
                if (pos + len > chars.length)
                    continue;
                let hasLockedInside = false;
                for (let m = 0; m < len; m++) {
                    if (locked[pos + m]) {
                        hasLockedInside = true;
                        break;
                    }
                }
                if (hasLockedInside)
                    continue;
                const sub = chars.slice(pos, pos + len).join('');
                const pySeq = Object.hasOwn(singingPhrases, sub) ? singingPhrases[sub] : undefined;
                if (pySeq && pySeq.length === len) {
                    for (let m = 0; m < len; m++) {
                        pinyins[pos + m] = pySeq[m];
                        locked[pos + m] = true;
                    }
                    matchedLen = len;
                    break;
                }
            }
            pos += matchedLen > 0 ? matchedLen : 1;
        }
        // 3. Contextual fallback rules for remaining unlocked polyphones
        applyContextualPolyphoneRules(chars, pinyins, locked);
        // 4. Materialize per-note decompositions
        for (let k = 0; k < clauseSlots.length; k++) {
            const slot = clauseSlots[k];
            if (slot.noteIndex === null)
                continue;
            const ni = slot.noteIndex;
            let py = pinyins[k];
            if (noteErhuaFlags[ni] && !py.endsWith('r')) {
                const m = py.match(/^([a-z]+)([0-5])$/i);
                py = m ? `${m[1]}r${m[2]}` : `${py}r`;
            }
            const decomp = decomposeMandarinSingingSyllable(py);
            results[ni] = {
                index: ni,
                kind: 'lyric',
                rawLyric: String(rawNoteLyrics[ni] ?? ''),
                displayText: noteDisplayTexts[ni] || slot.char,
                phoneticText: decomp.marked,
                pinyin: decomp.pinyin,
                marked: decomp.marked,
                initial: decomp.initial,
                final: decomp.final,
                stemFinal: decomp.stemFinal,
                lexicalTone: decomp.lexicalTone,
                medialKey: decomp.medialKey,
                nucleusKey: decomp.nucleusKey,
                offglideKey: decomp.offglideKey,
                coda: decomp.coda,
                isErhua: decomp.isErhua,
            };
        }
        clauseSlots = [];
    };
    for (let i = 0; i < count; i++) {
        const rawOrig = String(rawNoteLyrics[i] ?? '');
        const raw = rawOrig.trim();
        const lower = raw.toLowerCase();
        if (REST_TOKENS.has(lower)) {
            flushClause();
            const isBreath = lower === '换气' ||
                lower === '吸气' ||
                lower === 'breath' ||
                lower === 'br' ||
                lower === 'inhale' ||
                lower === '^';
            results[i] = {
                index: i,
                kind: 'rest',
                rawLyric: rawOrig,
                displayText: isBreath ? '换气' : '',
                phoneticText: '',
                pinyin: '',
                marked: '',
                initial: '',
                final: '',
                stemFinal: '',
                lexicalTone: 0,
                medialKey: null,
                nucleusKey: 'a_mid',
                offglideKey: null,
                coda: null,
                isErhua: false,
            };
            continue;
        }
        if (MELISMA_TOKENS.has(raw) && seenAnyLyric) {
            // Melisma continuation: preserve active Hanzi clause across '-' / '~' / 'ー'!
            results[i] = {
                index: i,
                kind: 'melisma',
                rawLyric: rawOrig,
                displayText: '-',
                phoneticText: '-',
                pinyin: '',
                marked: '-',
                initial: '',
                final: '',
                stemFinal: '',
                lexicalTone: 0,
                medialKey: null,
                nucleusKey: 'a_mid',
                offglideKey: null,
                coda: null,
                isErhua: false,
            };
            continue;
        }
        seenAnyLyric = true;
        // Check annotated Hanzi like "长(zhang3)" or "花儿(hua1r)"
        const annotMatch = raw.match(/^([^\x00-\x7F]+)[\(\[]([a-zA-Z:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ0-5]+)[\)\]]$/);
        if (annotMatch) {
            const hzChars = Array.from(annotMatch[1]).filter((c) => HANZI_CHAR_RE.test(c));
            const expPy = annotMatch[2];
            const isEr = hzChars.length >= 2 && hzChars[hzChars.length - 1] === '儿';
            const mainChar = isEr ? hzChars[hzChars.length - 2] : (hzChars[0] ?? '啊');
            noteDisplayTexts[i] = hzChars.join('') || mainChar;
            noteErhuaFlags[i] = isEr || /r[0-5]?$/i.test(expPy) ? 1 : 0;
            clauseSlots.push({
                char: mainChar,
                noteIndex: i,
                explicitPinyin: expPy,
            });
            continue;
        }
        if (HANZI_CHAR_RE.test(raw)) {
            const hzChars = Array.from(raw).filter((c) => HANZI_CHAR_RE.test(c));
            if (hzChars.length >= 2 && hzChars[hzChars.length - 1] === '儿') {
                // Single-note erhua: "花儿", "鸟儿", or "一点儿"
                for (let p = 0; p < hzChars.length - 2; p++) {
                    clauseSlots.push({
                        char: hzChars[p],
                        noteIndex: null,
                        explicitPinyin: null,
                    });
                }
                const stemChar = hzChars[hzChars.length - 2];
                noteDisplayTexts[i] = hzChars.join('');
                noteErhuaFlags[i] = 1;
                clauseSlots.push({
                    char: stemChar,
                    noteIndex: i,
                    explicitPinyin: null,
                });
            }
            else {
                const ch = hzChars[0] ?? '啊';
                noteDisplayTexts[i] = ch;
                clauseSlots.push({
                    char: ch,
                    noteIndex: i,
                    explicitPinyin: null,
                });
            }
            continue;
        }
        // Pure Pinyin or Latin note token (e.g. "hua1r", "chang2", "a")
        flushClause();
        const decomp = decomposeMandarinSingingSyllable(raw || 'a1');
        results[i] = {
            index: i,
            kind: 'lyric',
            rawLyric: rawOrig,
            displayText: decomp.marked || raw || 'a',
            phoneticText: decomp.marked || decomp.ipa,
            pinyin: decomp.pinyin,
            marked: decomp.marked,
            initial: decomp.initial,
            final: decomp.final,
            stemFinal: decomp.stemFinal,
            lexicalTone: decomp.lexicalTone,
            medialKey: decomp.medialKey,
            nucleusKey: decomp.nucleusKey,
            offglideKey: decomp.offglideKey,
            coda: decomp.coda,
            isErhua: decomp.isErhua,
        };
    }
    flushClause();
    return results.map((r, idx) => {
        if (r)
            return r;
        const fallback = decomposeMandarinSingingSyllable('a1');
        return {
            index: idx,
            kind: 'lyric',
            rawLyric: String(rawNoteLyrics[idx] ?? ''),
            displayText: '啊',
            phoneticText: fallback.marked,
            pinyin: fallback.pinyin,
            marked: fallback.marked,
            initial: fallback.initial,
            final: fallback.final,
            stemFinal: fallback.stemFinal,
            lexicalTone: fallback.lexicalTone,
            medialKey: fallback.medialKey,
            nucleusKey: fallback.nucleusKey,
            offglideKey: fallback.offglideKey,
            coda: fallback.coda,
            isErhua: false,
        };
    });
}
