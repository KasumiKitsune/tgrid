/**
 * klatt-lf-synth — Three-Layer English Parser (IPA + ARPAbet + External/Built-in G2P) & Syllabifier
 *
 * Implements Maximal Onset Principle syllabification, positional IPA formatting,
 * Wh-question vs Yes/No question clause detection, and seamless integration with
 * external `registerEnglishG2P` resolvers returning ARPAbet or IPA.
 */
import { CONSONANT_SPECS, VOWEL_DEFS } from './acousticTables.js';
import { ARPABET_CONSONANTS, ARPABET_VOWELS, ENGLISH_LEXICON, FUNCTION_WEAK_FORMS, fallbackEnglishWordToArpabet, resolveExternalEnglishG2P, } from './lexicon.js';
const VALID_ONSET_2 = new Set([
    'P_L', 'P_R', 'B_L', 'B_R', 'T_R', 'D_R', 'K_L', 'K_R', 'G_L', 'G_R',
    'F_L', 'F_R', 'TH_R', 'SH_R', 'T_W', 'D_W', 'K_W', 'G_W', 'S_W', 'TH_W',
    'S_P', 'S_T', 'S_K', 'S_M', 'S_N', 'S_L', 'S_F',
    'P_Y', 'B_Y', 'T_Y', 'D_Y', 'K_Y', 'G_Y', 'F_Y', 'V_Y', 'M_Y', 'N_Y', 'HH_Y', 'HH_W',
]);
const VALID_ONSET_3 = new Set([
    'S_P_R', 'S_P_L', 'S_T_R', 'S_K_R', 'S_K_W', 'S_K_Y', 'S_P_Y', 'S_T_Y',
]);
export function isValidEnglishOnset(consList) {
    const len = consList.length;
    if (len === 0)
        return true;
    if (len === 1)
        return consList[0] !== 'NG' && consList[0] !== 'L_DARK';
    if (len === 2)
        return VALID_ONSET_2.has(`${consList[0]}_${consList[1]}`);
    if (len === 3)
        return VALID_ONSET_3.has(`${consList[0]}_${consList[1]}_${consList[2]}`);
    return false;
}
const IPA_TOKEN_LIST = [
    ['t͡ʃ', { type: 'C', sym: 'CH' }],
    ['t͜ʃ', { type: 'C', sym: 'CH' }],
    ['d͡ʒ', { type: 'C', sym: 'JH' }],
    ['d͜ʒ', { type: 'C', sym: 'JH' }],
    ['tʃ', { type: 'C', sym: 'CH' }],
    ['dʒ', { type: 'C', sym: 'JH' }],
    ['pʰ', { type: 'C', sym: 'P', forceAsp: true }],
    ['tʰ', { type: 'C', sym: 'T', forceAsp: true }],
    ['kʰ', { type: 'C', sym: 'K', forceAsp: true }],
    ['hw', { type: 'CC', syms: ['HH', 'W'] }],
    ['eɪ', { type: 'V', sym: 'EY' }],
    ['aɪ', { type: 'V', sym: 'AY' }],
    ['ɑɪ', { type: 'V', sym: 'AY' }],
    ['ɔɪ', { type: 'V', sym: 'OY' }],
    ['oɪ', { type: 'V', sym: 'OY' }],
    ['aʊ', { type: 'V', sym: 'AW' }],
    ['ɑʊ', { type: 'V', sym: 'AW' }],
    ['oʊ', { type: 'V', sym: 'OW' }],
    ['əʊ', { type: 'V', sym: 'OW' }],
    ['ɜ˞ː', { type: 'V', sym: 'ER' }],
    ['ɝː', { type: 'V', sym: 'ER' }],
    ['ɜ˞', { type: 'V', sym: 'ER' }],
    ['ɜː', { type: 'V', sym: 'ER' }],
    ['ə˞', { type: 'V', sym: 'AXR' }],
    ['ɚ', { type: 'V', sym: 'AXR', defaultStress: 0 }],
    ['ɝ', { type: 'V', sym: 'ER' }],
    ['iː', { type: 'V', sym: 'IY' }],
    ['uː', { type: 'V', sym: 'UW' }],
    ['ɑː', { type: 'V', sym: 'AA' }],
    ['ɔː', { type: 'V', sym: 'AO' }],
    ['æː', { type: 'V', sym: 'AE' }],
    ['ɪ', { type: 'V', sym: 'IH' }],
    ['i', { type: 'V', sym: 'IY' }],
    ['ɛ', { type: 'V', sym: 'EH' }],
    ['e', { type: 'V', sym: 'EH' }],
    ['æ', { type: 'V', sym: 'AE' }],
    ['ɑ', { type: 'V', sym: 'AA' }],
    ['ɒ', { type: 'V', sym: 'AA' }],
    ['a', { type: 'V', sym: 'AE' }],
    ['ɔ', { type: 'V', sym: 'AO' }],
    ['ʌ', { type: 'V', sym: 'AH' }],
    ['ɐ', { type: 'V', sym: 'AH' }],
    ['ə', { type: 'V', sym: 'AX', defaultStress: 0 }],
    ['ɜ', { type: 'V', sym: 'ER' }],
    ['ʊ', { type: 'V', sym: 'UH' }],
    ['u', { type: 'V', sym: 'UW' }],
    ['o', { type: 'V', sym: 'OW' }],
    ['ɨ', { type: 'V', sym: 'IX', defaultStress: 0 }],
    ['ʃ', { type: 'C', sym: 'SH' }],
    ['ʒ', { type: 'C', sym: 'ZH' }],
    ['θ', { type: 'C', sym: 'TH' }],
    ['ð', { type: 'C', sym: 'DH' }],
    ['ŋ', { type: 'C', sym: 'NG' }],
    ['ɹ', { type: 'C', sym: 'R' }],
    ['ɻ', { type: 'C', sym: 'R' }],
    ['r', { type: 'C', sym: 'R' }],
    ['ɫ', { type: 'C', sym: 'L_DARK' }],
    ['l', { type: 'C', sym: 'L' }],
    ['ɡ', { type: 'C', sym: 'G' }],
    ['g', { type: 'C', sym: 'G' }],
    ['ɾ', { type: 'C', sym: 'DX' }],
    ['ʍ', { type: 'C', sym: 'W' }],
    ['p', { type: 'C', sym: 'P' }],
    ['b', { type: 'C', sym: 'B' }],
    ['t', { type: 'C', sym: 'T' }],
    ['d', { type: 'C', sym: 'D' }],
    ['k', { type: 'C', sym: 'K' }],
    ['f', { type: 'C', sym: 'F' }],
    ['v', { type: 'C', sym: 'V' }],
    ['s', { type: 'C', sym: 'S' }],
    ['z', { type: 'C', sym: 'Z' }],
    ['h', { type: 'C', sym: 'HH' }],
    ['ɦ', { type: 'C', sym: 'HH' }],
    ['m', { type: 'C', sym: 'M' }],
    ['n', { type: 'C', sym: 'N' }],
    ['w', { type: 'C', sym: 'W' }],
    ['j', { type: 'C', sym: 'Y' }],
];
const IPA_SPECIAL_RE = /[ʃʒθðŋɹɻɫɪɛæɑɒɔʊʌɐəɜɚɝɨˈˌːʰɡɾʍɦ͜͡]/;
export function isAspiratedOnsetStop(sym, idxInOnset, onsetArr, stress, forceAsp, wordInitial) {
    if (sym !== 'P' && sym !== 'T' && sym !== 'K')
        return false;
    const afterS = idxInOnset > 0 && onsetArr[idxInOnset - 1] === 'S';
    if (afterS)
        return false;
    if (forceAsp)
        return true;
    if (stress > 0)
        return true;
    if (wordInitial && idxInOnset === 0)
        return true;
    return false;
}
export function formatPhoneIpa(sym, position = 'onset', afterS = false, stressed = true, wordInitial = true, forceAsp = false) {
    if (Object.hasOwn(VOWEL_DEFS, sym))
        return VOWEL_DEFS[sym].ipa;
    if (sym === 'P' || sym === 'T' || sym === 'K') {
        const asp = position === 'onset' && !afterS && (forceAsp || stressed || wordInitial);
        const base = sym.toLowerCase();
        return asp ? `${base}ʰ` : base;
    }
    if (sym === 'L')
        return position === 'coda' ? 'ɫ' : 'l';
    if (sym === 'L_DARK')
        return 'ɫ';
    if (Object.hasOwn(CONSONANT_SPECS, sym))
        return CONSONANT_SPECS[sym].ipa;
    return sym.toLowerCase();
}
export function syllabifyWordPhones(rawItems, displayWord = '') {
    const items = rawItems.map((it) => ({ ...it }));
    const vIndices = [];
    for (let i = 0; i < items.length; i++) {
        if (items[i].type === 'V')
            vIndices.push(i);
    }
    if (vIndices.length === 0) {
        items.push({ type: 'V', sym: 'AX', stress: 0 });
        vIndices.push(items.length - 1);
    }
    const hasAnyExplicitStress = vIndices.some((idx) => items[idx].stress !== undefined);
    if (!hasAnyExplicitStress) {
        if (vIndices.length === 1) {
            const vIt = items[vIndices[0]];
            vIt.stress = vIt.defaultStress !== undefined ? vIt.defaultStress : 1;
        }
        else {
            let assigned = false;
            for (const idx of vIndices) {
                if (items[idx].sym !== 'AX' && items[idx].sym !== 'AXR' && items[idx].defaultStress !== 0) {
                    items[idx].stress = 1;
                    assigned = true;
                    break;
                }
                else {
                    items[idx].stress = 0;
                }
            }
            if (!assigned)
                items[vIndices[0]].stress = 1;
        }
    }
    else {
        for (const idx of vIndices) {
            if (items[idx].stress === undefined) {
                items[idx].stress = items[idx].defaultStress !== undefined ? items[idx].defaultStress : 0;
            }
        }
    }
    const numSyl = vIndices.length;
    const syllables = Array.from({ length: numSyl }, (_, k) => {
        const vItem = items[vIndices[k]];
        let vSym = vItem.sym;
        const stress = vItem.stress ?? 0;
        if (vSym === 'AH' && stress === 0)
            vSym = 'AX';
        if (vSym === 'ER' && stress === 0)
            vSym = 'AXR';
        if (vSym === 'AX' && stress > 0)
            vSym = 'AH';
        if (vSym === 'AXR' && stress > 0)
            vSym = 'ER';
        return {
            kind: 'syllable',
            word: displayWord,
            syllableIndex: k,
            wordSylCount: numSyl,
            wordInitial: k === 0,
            wordFinal: k === numSyl - 1,
            stress,
            onset: [],
            onsetForceAsp: [],
            nucleus: vSym,
            coda: [],
            ipa: '',
            arpabet: '',
            syllableText: '',
        };
    });
    for (let i = 0; i < vIndices[0]; i++) {
        syllables[0].onset.push(items[i].sym);
        syllables[0].onsetForceAsp.push(Boolean(items[i].forceAsp));
    }
    for (let k = 0; k < numSyl - 1; k++) {
        const cStart = vIndices[k] + 1;
        const cEnd = vIndices[k + 1];
        const cluster = items.slice(cStart, cEnd);
        if (cluster.length === 0)
            continue;
        let explicitSplit = -1;
        for (let m = 0; m < cluster.length; m++) {
            if (cluster[m].sylBreakBefore) {
                explicitSplit = m;
                break;
            }
        }
        if (explicitSplit < 0 && items[cEnd].sylBreakBeforeOnly) {
            explicitSplit = cluster.length;
        }
        let splitIdx = 0;
        if (explicitSplit >= 0 && isValidEnglishOnset(cluster.slice(explicitSplit).map((c) => c.sym))) {
            splitIdx = explicitSplit;
        }
        else {
            splitIdx = cluster.length;
            for (let m = 0; m < cluster.length; m++) {
                const cand = cluster.slice(m).map((c) => c.sym);
                if (isValidEnglishOnset(cand)) {
                    splitIdx = m;
                    break;
                }
            }
        }
        for (let m = 0; m < splitIdx; m++) {
            syllables[k].coda.push(cluster[m].sym);
        }
        for (let m = splitIdx; m < cluster.length; m++) {
            syllables[k + 1].onset.push(cluster[m].sym);
            syllables[k + 1].onsetForceAsp.push(Boolean(cluster[m].forceAsp));
        }
    }
    for (let i = vIndices[numSyl - 1] + 1; i < items.length; i++) {
        syllables[numSyl - 1].coda.push(items[i].sym);
    }
    for (let k = 0; k < numSyl; k++) {
        const s = syllables[k];
        for (let c = 0; c < s.coda.length; c++) {
            if (s.coda[c] === 'L')
                s.coda[c] = 'L_DARK';
        }
        const stressMark = s.stress === 1 ? 'ˈ' : s.stress === 2 ? 'ˌ' : '';
        const onsetIpa = s.onset
            .map((sym, idx) => formatPhoneIpa(sym, 'onset', idx > 0 && s.onset[idx - 1] === 'S', s.stress > 0, s.wordInitial && idx === 0, s.onsetForceAsp[idx] ?? false))
            .join('');
        const nucIpa = formatPhoneIpa(s.nucleus, 'nucleus', false, s.stress > 0, false, false);
        const codaIpa = s.coda
            .map((sym) => formatPhoneIpa(sym, 'coda', false, s.stress > 0, false, false))
            .join('');
        s.ipa = `${stressMark}${onsetIpa}${nucIpa}${codaIpa}`;
        s.arpabet = [
            ...s.onset,
            `${s.nucleus}${s.stress}`,
            ...s.coda.map((c) => (c === 'L_DARK' ? 'L' : c)),
        ].join(' ');
        s.syllableText =
            numSyl === 1
                ? displayWord || s.ipa
                : displayWord
                    ? k === 0
                        ? displayWord
                        : `${displayWord}(${k + 1})`
                    : s.ipa;
    }
    return syllables;
}
export function parseIpaWord(rawIpa, displayWord = '') {
    const s = rawIpa.replace(/^[/[\]]+|[/[\]]+$/g, '').trim();
    if (!s)
        return [];
    const items = [];
    let pendingStress = undefined;
    let pendingBreak = false;
    let i = 0;
    while (i < s.length) {
        const ch = s[i];
        if (ch === 'ˈ' || ch === "'") {
            pendingStress = 1;
            pendingBreak = items.some((it) => it.type === 'V');
            i++;
            continue;
        }
        if (ch === 'ˌ') {
            pendingStress = 2;
            pendingBreak = items.some((it) => it.type === 'V');
            i++;
            continue;
        }
        if (ch === '.' || ch === '-' || /\s/.test(ch)) {
            pendingBreak = items.some((it) => it.type === 'V');
            i++;
            continue;
        }
        if (ch === 'ː' || ch === ':') {
            if (items.length > 0 && items[items.length - 1].type === 'V') {
                const prev = items[items.length - 1];
                if (prev.sym === 'IH')
                    prev.sym = 'IY';
                else if (prev.sym === 'UH')
                    prev.sym = 'UW';
            }
            i++;
            continue;
        }
        if (ch === '˞') {
            if (items.length > 0 && items[items.length - 1].type === 'V') {
                const prev = items[items.length - 1];
                prev.sym = prev.sym === 'AX' ? 'AXR' : 'ER';
            }
            i++;
            continue;
        }
        let matched = false;
        for (const [pat, info] of IPA_TOKEN_LIST) {
            if (s.startsWith(pat, i)) {
                if (info.type === 'CC') {
                    info.syms.forEach((sym, idx) => {
                        items.push({
                            type: 'C',
                            sym,
                            sylBreakBefore: idx === 0 ? pendingBreak : false,
                        });
                    });
                    pendingBreak = false;
                }
                else if (info.type === 'C') {
                    items.push({
                        type: 'C',
                        sym: info.sym,
                        forceAsp: info.forceAsp,
                        sylBreakBefore: pendingBreak,
                    });
                    pendingBreak = false;
                }
                else {
                    items.push({
                        type: 'V',
                        sym: info.sym,
                        stress: pendingStress,
                        defaultStress: info.defaultStress,
                        sylBreakBeforeOnly: pendingBreak,
                    });
                    pendingStress = undefined;
                    pendingBreak = false;
                }
                i += pat.length;
                matched = true;
                break;
            }
        }
        if (!matched)
            i++;
    }
    if (items.length === 0)
        return [];
    return syllabifyWordPhones(items, displayWord || rawIpa.replace(/^[/[\]]+|[/[\]]+$/g, ''));
}
export function parseArpabetTokens(arpaTokens, displayWords = []) {
    const items = [];
    for (const raw of arpaTokens) {
        const clean = raw.toUpperCase().replace(/[^A-Z0-9_]/g, '');
        if (!clean)
            continue;
        const m = clean.match(/^([A-Z_]+)([012])?$/);
        if (!m)
            continue;
        const base = m[1];
        const stressDigit = m[2] !== undefined ? Number(m[2]) : undefined;
        if (ARPABET_VOWELS.has(base)) {
            const stress = stressDigit !== undefined ? stressDigit : base === 'AX' || base === 'AXR' ? 0 : 1;
            items.push({ type: 'V', sym: base, stress });
        }
        else if (ARPABET_CONSONANTS.has(base)) {
            items.push({ type: 'C', sym: base });
        }
    }
    if (items.length === 0)
        return [];
    const label = displayWords.length === 1 ? displayWords[0] : '';
    return syllabifyWordPhones(items, label);
}
export function parseArpabetString(arpaStr, displayWord = '') {
    return parseArpabetTokens(arpaStr.trim().split(/\s+/), displayWord ? [displayWord] : []);
}
function isValidArpabetPhoneList(tokens) {
    if (tokens.length === 0)
        return false;
    let hasStressDigit = false;
    let allUpper = true;
    let hasVowel = false;
    for (const tok of tokens) {
        if (tok !== tok.toUpperCase())
            allUpper = false;
        const m = tok.match(/^([A-Za-z_]+)([012])?$/);
        if (!m)
            return false;
        const base = m[1].toUpperCase();
        const isV = ARPABET_VOWELS.has(base);
        const isC = ARPABET_CONSONANTS.has(base);
        if (!isV && !isC)
            return false;
        if (isV)
            hasVowel = true;
        if (m[2] !== undefined)
            hasStressDigit = true;
    }
    if (hasStressDigit)
        return true;
    if (allUpper && tokens.length >= 2)
        return true;
    if (allUpper && tokens.length === 1 && hasVowel)
        return true;
    return false;
}
function parseExternalG2PResult(g2pRes, displayWord) {
    if (typeof g2pRes !== 'string') {
        const arr = g2pRes.map((t) => String(t).trim()).filter(Boolean);
        if (arr.length === 0)
            return [];
        if (isValidArpabetPhoneList(arr)) {
            return parseArpabetTokens(arr, displayWord ? [displayWord] : []);
        }
        return parseIpaWord(arr.join(''), displayWord);
    }
    const trimmed = g2pRes.trim();
    if (!trimmed)
        return [];
    if (trimmed.startsWith('/') || trimmed.startsWith('[') || IPA_SPECIAL_RE.test(trimmed)) {
        return parseIpaWord(trimmed, displayWord);
    }
    const parts = trimmed.split(/\s+/).filter(Boolean);
    if (isValidArpabetPhoneList(parts)) {
        return parseArpabetTokens(parts, displayWord ? [displayWord] : []);
    }
    return parseIpaWord(trimmed, displayWord);
}
function isArpabetSpan(words) {
    if (words.length === 0)
        return false;
    if (words.some((w) => /^[A-Za-z]{2,3}[012]$/.test(w)))
        return true;
    if (words.length >= 2 && words.every((w) => w === w.toUpperCase())) {
        const allValid = words.every((w) => {
            const m = w.match(/^([A-Z_]+)([012])?$/);
            return Boolean(m && (ARPABET_VOWELS.has(m[1]) || ARPABET_CONSONANTS.has(m[1])));
        });
        const hasDistinctiveArpa = words.some((w) => /^(SH|ZH|TH|DH|HH|NG|IY|IH|IX|EY|EH|AE|AA|AO|OW|OY|AW|AY|UH|UW|ER|AX|AXR|CH|JH|DX)$/.test(w));
        if (allValid && hasDistinctiveArpa)
            return true;
    }
    return false;
}
const WH_QUESTION_WORDS = new Set([
    'what', 'where', 'who', 'whom', 'whose', 'when', 'why', 'which', 'how',
    "what's", "where's", "who's", "when's", "why's", "how's",
    'whats', 'wheres', 'whos', 'whens', 'whys', 'hows',
]);
export function parseEnglishSequence(input) {
    let rawStr = '';
    let displayWordsHint = [];
    let forceIpaMode = false;
    let forceArpabetMode = false;
    if (typeof input === 'string') {
        rawStr = input;
    }
    else if (input && typeof input === 'object') {
        forceIpaMode = Boolean(input.ipa);
        forceArpabetMode = Boolean(!input.ipa && input.arpabet);
        rawStr = String(input.ipa || input.arpabet || input.phonetic || input.pinyin || input.text || input.input || '');
        if (typeof input.text === 'string' && rawStr !== input.text) {
            displayWordsHint = input.text
                .split(/[\s/,;|.?!，。？！；、]+/)
                .map((w) => w.trim())
                .filter(Boolean);
        }
    }
    let s = rawStr.trim();
    if (!s)
        return [];
    if ((s.startsWith('/') && s.endsWith('/') && s.length > 2) ||
        (s.startsWith('[') && s.endsWith(']') && s.length > 2)) {
        s = s.slice(1, -1).trim();
    }
    const rawClauses = s.split(/(\s+\/\s+|[,，、;；|。?!？！\n]+|\.(?=\s|$))/);
    const tokens = [];
    let hintWordCursor = 0;
    for (let cIdx = 0; cIdx < rawClauses.length; cIdx++) {
        const piece = rawClauses[cIdx];
        if (!piece || !piece.trim())
            continue;
        if (/^(\s*\/\s*|[,，、;；|。?!？！\n]+|\.)$/.test(piece)) {
            const isQuestion = /[?？]/.test(piece);
            if (isQuestion && tokens.length > 0) {
                let clauseStart = tokens.length;
                for (let j = tokens.length - 1; j >= 0; j--) {
                    if (tokens[j].kind === 'pause')
                        break;
                    clauseStart = j;
                }
                const firstClauseWord = clauseStart < tokens.length
                    ? String(tokens[clauseStart].word || '')
                        .toLowerCase()
                        .replace(/^[^a-z']+|[^a-z']+$/g, '')
                    : '';
                const isWhQuestion = WH_QUESTION_WORDS.has(firstClauseWord);
                for (let j = clauseStart; j < tokens.length; j++) {
                    if (isWhQuestion) {
                        tokens[j].isWhQuestion = true;
                    }
                    else {
                        tokens[j].inQuestionPhrase = true;
                    }
                }
            }
            if (tokens.length > 0 && tokens[tokens.length - 1].kind !== 'pause') {
                const isSlash = piece.includes('/');
                const isMajor = /[.。?!？！\n;；]/.test(piece);
                tokens.push({ kind: 'pause', durationSec: isSlash ? 0.175 : isMajor ? 0.170 : 0.135 });
            }
            continue;
        }
        const words = piece
            .trim()
            .split(/\s+/)
            .filter(Boolean);
        if (words.length === 0)
            continue;
        if (forceArpabetMode || (!forceIpaMode && isArpabetSpan(words))) {
            const hint = hintWordCursor < displayWordsHint.length ? [displayWordsHint[hintWordCursor++]] : [];
            const syls = parseArpabetTokens(words, hint);
            tokens.push(...syls);
            continue;
        }
        const isConnectedClause = words.length >= 2;
        const isIpaClause = forceIpaMode || IPA_SPECIAL_RE.test(piece) || /^[/[]/.test(rawStr.trim());
        for (let wIdx = 0; wIdx < words.length; wIdx++) {
            const rawW = words[wIdx];
            const stripped = rawW.replace(/^[/[\]]+|[/[\]]+$/g, '');
            if (!stripped)
                continue;
            if (isIpaClause || /^[/[].*[/\]]$/.test(rawW) || IPA_SPECIAL_RE.test(stripped)) {
                const disp = hintWordCursor < displayWordsHint.length ? displayWordsHint[hintWordCursor++] : stripped;
                const syls = parseIpaWord(stripped, disp);
                tokens.push(...syls);
                continue;
            }
            const lower = stripped.toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '');
            if (!lower)
                continue;
            const disp = hintWordCursor < displayWordsHint.length ? displayWordsHint[hintWordCursor++] : stripped;
            // Priority 1: Pluggable external G2P / dictionary hook (when registered)
            const extRes = resolveExternalEnglishG2P(stripped);
            if (extRes !== null) {
                const extSyls = parseExternalG2PResult(extRes, disp);
                if (extSyls.length > 0) {
                    tokens.push(...extSyls);
                    continue;
                }
            }
            // Priority 2: Built-in function-word weak forms, lexicon, morphophonemic inflections, and rule G2P
            let arpa = null;
            const isClauseFinal = wIdx === words.length - 1;
            if (isConnectedClause && !isClauseFinal && Object.hasOwn(FUNCTION_WEAK_FORMS, lower)) {
                if (lower === 'the' || lower === 'to') {
                    let nextStartsWithVowel = false;
                    if (wIdx + 1 < words.length) {
                        const nextClean = words[wIdx + 1].toLowerCase().replace(/[^a-z]/g, '');
                        const nextLex = Object.hasOwn(ENGLISH_LEXICON, nextClean) ? ENGLISH_LEXICON[nextClean] : null;
                        if (nextLex) {
                            const firstSym = nextLex.split(/\s+/)[0].replace(/[012]$/, '');
                            nextStartsWithVowel = ARPABET_VOWELS.has(firstSym);
                        }
                        else {
                            nextStartsWithVowel = /^[aeiou]/.test(nextClean);
                        }
                    }
                    if (lower === 'the' && nextStartsWithVowel)
                        arpa = 'DH IY0';
                    else if (lower === 'to' && nextStartsWithVowel)
                        arpa = 'T UW0';
                    else
                        arpa = FUNCTION_WEAK_FORMS[lower];
                }
                else {
                    arpa = FUNCTION_WEAK_FORMS[lower];
                }
            }
            else if (Object.hasOwn(ENGLISH_LEXICON, lower)) {
                arpa = ENGLISH_LEXICON[lower];
            }
            else {
                arpa = fallbackEnglishWordToArpabet(lower);
            }
            if (!arpa)
                continue;
            const syls = parseArpabetString(arpa, disp);
            tokens.push(...syls);
        }
    }
    while (tokens.length > 0 && tokens[tokens.length - 1].kind === 'pause') {
        tokens.pop();
    }
    return tokens;
}
