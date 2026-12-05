/**
 * klatt-lf-synth — Mandarin Pinyin & Hanzi Fallback Parser + Final Trajectory Segmenter
 */
import { clamp, CONSONANT_SPECS_FEMALE } from './acousticTables.js';
import { MANDARIN_NEUTRAL_TONE_WORDS, applyContextualPolyphoneRules, getBuiltinHanziMap, getBuiltinSpeechPhraseKeys, getBuiltinSpeechPhrases, } from './builtinHanzi.js';
export { MANDARIN_NEUTRAL_TONE_WORDS };
function frozenNullProto(entries) {
    return Object.freeze(Object.assign(Object.create(null), entries));
}
// ---------------------------------------------------------------------------
// Pinyin Diacritic & Tone-Number Parser
// ---------------------------------------------------------------------------
const DIACRITIC_MAP = frozenNullProto({
    'ā': ['a', 1], 'á': ['a', 2], 'ǎ': ['a', 3], 'à': ['a', 4],
    'ō': ['o', 1], 'ó': ['o', 2], 'ǒ': ['o', 3], 'ò': ['o', 4],
    'ē': ['e', 1], 'é': ['e', 2], 'ě': ['e', 3], 'è': ['e', 4],
    'ī': ['i', 1], 'í': ['i', 2], 'ǐ': ['i', 3], 'ì': ['i', 4],
    'ū': ['u', 1], 'ú': ['u', 2], 'ǔ': ['u', 3], 'ù': ['u', 4],
    'ǖ': ['v', 1], 'ǘ': ['v', 2], 'ǚ': ['v', 3], 'ǜ': ['v', 4],
    'ü': ['v', 0], 'ń': ['n', 2], 'ň': ['n', 3], 'ǹ': ['n', 4], 'ḿ': ['m', 2],
});
const TONE_MARKS = frozenNullProto({
    a: ['a', 'ā', 'á', 'ǎ', 'à', 'a'],
    o: ['o', 'ō', 'ó', 'ǒ', 'ò', 'o'],
    e: ['e', 'ē', 'é', 'ě', 'è', 'e'],
    i: ['i', 'ī', 'í', 'ǐ', 'ì', 'i'],
    u: ['u', 'ū', 'ú', 'ǔ', 'ù', 'u'],
    v: ['ü', 'ǖ', 'ǘ', 'ǚ', 'ǜ', 'ü'],
    n: ['n', 'n', 'ń', 'ň', 'ǹ', 'n'],
    m: ['m', 'm', 'ḿ', 'm', 'm', 'm'],
});
const INITIALS_ORDERED = [
    'zh', 'ch', 'sh',
    'b', 'p', 'm', 'f',
    'd', 't', 'n', 'l',
    'g', 'k', 'h',
    'j', 'q', 'x',
    'r', 'z', 'c', 's',
    'y', 'w',
];
export function formatMarkedPinyin(base, tone) {
    const t = clamp(tone | 0, 1, 5);
    const orthoBase = /^[jqxy]v/.test(base) ? base[0] + 'u' + base.slice(2) : base;
    const display = orthoBase.replace(/v/g, 'ü');
    if (t === 5)
        return display;
    const vowels = 'aoeiuv';
    let idx = -1;
    for (const v of ['a', 'o', 'e']) {
        const pos = orthoBase.indexOf(v);
        if (pos >= 0) {
            idx = pos;
            break;
        }
    }
    if (idx < 0) {
        for (let i = orthoBase.length - 1; i >= 0; i--) {
            if (vowels.includes(orthoBase[i])) {
                idx = i;
                break;
            }
        }
    }
    if (idx < 0) {
        for (const ch of ['n', 'm']) {
            const pos = orthoBase.indexOf(ch);
            if (pos >= 0) {
                idx = pos;
                break;
            }
        }
    }
    if (idx < 0)
        return display;
    const ch = orthoBase[idx];
    const marks = Object.hasOwn(TONE_MARKS, ch) ? TONE_MARKS[ch] : undefined;
    const marked = marks ? marks[t] ?? ch : ch;
    return (orthoBase.slice(0, idx) + marked + orthoBase.slice(idx + 1)).replace(/v/g, 'ü');
}
function normalizeSyllableToken(rawToken) {
    let hanzi = '';
    let body = rawToken.trim();
    const annotMatch = body.match(/^([^\x00-\x7F]+)[\(\[]([a-zA-Z:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ0-5]+)[\)\]]$/);
    if (annotMatch) {
        hanzi = annotMatch[1];
        body = annotMatch[2];
    }
    let tone = 0;
    let ascii = '';
    const normalizedBody = body.normalize('NFC').toLowerCase().replace(/u:/g, 'v');
    for (const ch of normalizedBody) {
        if (Object.hasOwn(DIACRITIC_MAP, ch)) {
            const [baseCh, t] = DIACRITIC_MAP[ch];
            ascii += baseCh;
            if (t > 0)
                tone = t;
        }
        else if (ch >= 'a' && ch <= 'z') {
            ascii += ch;
        }
        else if (ch >= '1' && ch <= '5') {
            tone = Number(ch);
        }
    }
    if (!ascii)
        return null;
    if (tone === 0)
        tone = 5;
    let initial = '';
    let final = ascii;
    for (const ini of INITIALS_ORDERED) {
        if (ascii.startsWith(ini) && ascii.length > ini.length) {
            initial = ini;
            final = ascii.slice(ini.length);
            break;
        }
    }
    if (initial === 'y') {
        if (final.startsWith('u')) {
            final = 'v' + final.slice(1);
        }
        else if (final === 'i' || final === 'in' || final === 'ing') {
            // yi -> i, yin -> in, ying -> ing
        }
        else if (!final.startsWith('i')) {
            final = 'i' + final;
        }
    }
    else if (initial === 'w') {
        if (final === 'u') {
            // wu -> u
        }
        else if (!final.startsWith('u')) {
            final = 'u' + final;
        }
    }
    else if (initial === 'j' || initial === 'q' || initial === 'x') {
        if (final.startsWith('u')) {
            final = 'v' + final.slice(1);
        }
    }
    const marked = formatMarkedPinyin(ascii, tone);
    return {
        kind: 'syllable',
        raw: rawToken,
        hanzi,
        pinyin: ascii + tone,
        marked,
        initial,
        final,
        tone,
        surfaceTone: tone,
    };
}
const HANZI_CHAR_RE = /\p{Script=Han}/u;
const HANZI_RUN_RE = /^\p{Script=Han}+/u;
const PUNCT_RUN_RE = /[\/,，、;；:：|。\.?!？！\n]+/g;
/**
 * Natural Mandarin prosodic pause hierarchy across punctuation tiers:
 * - Enumeration comma (顿号 `、`): ~0.16s
 * - Comma / slash / colon (`，`, `,`, `/`, `：`, `:`): ~0.24s
 * - Semicolon (`；`, `;`): ~0.28s
 * - Major sentence / question / exclamation (`。`, `.`, `？`, `?`, `！`, `!`, `\n`): ~0.34s
 */
function resolvePunctPauseSec(punct) {
    if (/[。\.?!？！\n]/.test(punct))
        return 0.34;
    if (/[;；]/.test(punct))
        return 0.28;
    if (/[,，\/:：]/.test(punct))
        return 0.24;
    if (/[、]/.test(punct))
        return 0.16;
    return 0.14;
}
const NON_ERHUA_DISYLLABLES = new Set([
    '女儿', '婴儿', '幼儿', '孤儿', '胎儿', '少儿', '健儿', '宠儿', '男儿', '产儿', '患儿', '弃儿', '生儿', '血儿', '儿女', '儿子', '儿童',
]);
export const MANDARIN_BRIDGE_FUNC_HANZI = new Set([
    '的', '了', '着', '过', '在', '和', '与', '把', '被', '给', '向', '往', '于',
]);
export const MANDARIN_MODAL_PARTICLE_HANZI = new Set([
    '呀', '啊', '吧', '呢', '吗', '啦', '嘛',
]);
const RESULTATIVE_VERBS_BEFORE_GUO = new Set([
    '拂', '吹', '走', '穿', '跨', '越', '掠', '飞', '流', '飘', '路', '度', '迈', '划', '擦', '漫', '淌', '闪',
]);
const OVERRIDDEN_SYLLABLE_TOKENS = new WeakSet();
export function classifyMandarinProsodicSyntax(tokens) {
    const map = new Map();
    const groups = [];
    let cur = [];
    for (const tk of tokens) {
        if (tk.kind === 'pause') {
            if (cur.length > 0)
                groups.push(cur);
            cur = [];
        }
        else {
            cur.push(tk);
        }
    }
    if (cur.length > 0)
        groups.push(cur);
    for (const grp of groups) {
        const L = grp.length;
        const boundaryStrengths = new Array(L).fill(0);
        if (L >= 6) {
            for (let i = 0; i < L; i++) {
                const tok = grp[i];
                const nextTok = i + 1 < L ? grp[i + 1] : null;
                const rem = L - 1 - i;
                const nextIsClitic = Boolean(nextTok && nextTok.surfaceTone === 5);
                if (tok.footRole === 'foot_fin' &&
                    (i + 1) % 4 === 0 &&
                    rem >= 2 &&
                    !nextIsClitic) {
                    if (L >= 8 && i === 3 && nextTok?.footRole === 'foot_ini') {
                        boundaryStrengths[i] = 2;
                    }
                    else {
                        boundaryStrengths[i] = 1;
                    }
                }
            }
        }
        for (let i = 0; i < L; i++) {
            const tok = grp[i];
            const hz = tok.hanzi ?? '';
            const sb = boundaryStrengths[i];
            const isVerbBridgeBeforeBoundary = L >= 6 && i + 1 < L && boundaryStrengths[i + 1] >= 1 && tok.surfaceTone !== 5;
            const isLightBridgeFunc = L >= 4 &&
                i > 0 &&
                i < L - 1 &&
                sb === 0 &&
                hz.length > 0 &&
                MANDARIN_BRIDGE_FUNC_HANZI.has(hz);
            const isFinalModalParticle = L >= 2 &&
                i === L - 1 &&
                hz.length > 0 &&
                MANDARIN_MODAL_PARTICLE_HANZI.has(hz);
            map.set(tok, {
                sylIdxInPhrase: i,
                phraseSylCount: L,
                senseBoundaryStrength: sb,
                isVerbBridgeBeforeBoundary,
                isLightBridgeFunc,
                isFinalModalParticle,
            });
        }
    }
    return map;
}
/**
 * Coalesce Mandarin rhotacized suffix `儿` (`dian3 + er2/er5 -> dian3r`, `hua1 + er2/er5 -> hua1r`)
 * into a single erhua syllable while preserving lexical non-erhua words like `女儿 (nǚ ér)`.
 */
function coalesceErhuaTokens(tokens) {
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
        const cur = tokens[i];
        const nxt = i + 1 < tokens.length ? tokens[i + 1] : null;
        if (cur.kind === 'syllable' &&
            nxt &&
            nxt.kind === 'syllable' &&
            cur.final !== 'er' &&
            !(cur.final && cur.final.endsWith('r')) &&
            nxt.final === 'er' &&
            !nxt.initial &&
            (nxt.hanzi === '儿' || nxt.tone === 5 || nxt.raw === 'er5')) {
            const pairHz = (cur.hanzi || '') + (nxt.hanzi || '');
            if (!(pairHz.length === 2 && NON_ERHUA_DISYLLABLES.has(pairHz))) {
                const stemTone = cur.tone ?? 1;
                const baseNoTone = (cur.pinyin ?? '').replace(/[0-5]$/, '');
                const merged = {
                    ...cur,
                    hanzi: cur.hanzi && nxt.hanzi ? cur.hanzi + nxt.hanzi : cur.hanzi,
                    final: `${cur.final ?? 'a'}r`,
                    pinyin: `${baseNoTone}r${stemTone}`,
                    marked: `${cur.marked ?? baseNoTone}r`,
                    text: nxt.text || cur.text,
                };
                out.push(merged);
                i += 1;
                continue;
            }
        }
        out.push(cur);
    }
    return out;
}
function finalizeClauseBoundaries(tokens, rawContextText = '', lexicalNeutralTone = true) {
    const rawPunctRuns = rawContextText ? rawContextText.match(PUNCT_RUN_RE) ?? [] : [];
    // Strip leading punctuation runs that preceded the first syllable
    const leadMatch = rawContextText.match(/^\s*[\/,，、;；:：|。\.?!？！\n]+/);
    const effectiveRuns = leadMatch && rawPunctRuns.length > 0 ? rawPunctRuns.slice(1) : rawPunctRuns;
    let pauseIdx = 0;
    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (tok.kind !== 'pause')
            continue;
        const rawRun = effectiveRuns[pauseIdx] ?? '';
        pauseIdx++;
        const punct = rawRun.length > (tok.text?.length ?? 0) ? rawRun : (tok.text || '/');
        tok.text = punct;
        tok.durationSec = resolvePunctPauseSec(punct);
        if (i > 0 && tokens[i - 1].kind === 'syllable') {
            tokens[i - 1].text = punct;
        }
    }
    while (tokens.length > 0 && tokens[tokens.length - 1].kind === 'pause') {
        const popped = tokens.pop();
        if (popped?.text && tokens.length > 0 && tokens[tokens.length - 1].kind === 'syllable') {
            tokens[tokens.length - 1].text = popped.text;
        }
    }
    if (tokens.length > 0 && rawContextText) {
        const trailMatch = rawContextText.match(/([\/,，、;；:：|。\.?!？！]+)\s*$/);
        if (trailMatch) {
            for (let k = tokens.length - 1; k >= 0; k--) {
                if (tokens[k].kind === 'syllable') {
                    tokens[k].text = trailMatch[1];
                    break;
                }
            }
        }
    }
    const merged = coalesceErhuaTokens(tokens);
    if (lexicalNeutralTone) {
        let grpStart = 0;
        for (let i = 0; i <= merged.length; i++) {
            const isEnd = i === merged.length || merged[i].kind === 'pause';
            if (isEnd) {
                const spanLen = i - grpStart;
                if (spanLen >= 2) {
                    const lastTok = merged[i - 1];
                    if (lastTok.kind === 'syllable' &&
                        lastTok.hanzi &&
                        MANDARIN_MODAL_PARTICLE_HANZI.has(lastTok.hanzi) &&
                        !OVERRIDDEN_SYLLABLE_TOKENS.has(lastTok) &&
                        lastTok.tone !== 5) {
                        const stem = (lastTok.pinyin ?? '').replace(/[0-5]$/, '');
                        if (stem) {
                            lastTok.tone = 5;
                            lastTok.surfaceTone = 5;
                            lastTok.pinyin = `${stem}5`;
                            lastTok.marked = formatMarkedPinyin(stem, 5);
                        }
                    }
                }
                grpStart = i + 1;
            }
        }
    }
    return merged;
}
const ZH_DIGIT_TABLE = Object.freeze([
    ['零', 'ling2'],
    ['一', 'yi1'],
    ['二', 'er4'],
    ['三', 'san1'],
    ['四', 'si4'],
    ['五', 'wu3'],
    ['六', 'liu4'],
    ['七', 'qi1'],
    ['八', 'ba1'],
    ['九', 'jiu3'],
]);
function makeMandarinNumSyllable(char, pinyinNum) {
    const m = pinyinNum.match(/^([a-z]+)([1-5])$/);
    const marked = m ? formatMarkedPinyin(m[1], Number(m[2])) : pinyinNum;
    return { char, pinyinNum, pinyinMarked: marked };
}
function intUnder10000ToMandarin(n, forceLeadingOneForTen = false) {
    const out = [];
    const qian = Math.floor(n / 1000);
    const bai = Math.floor((n % 1000) / 100);
    const shi = Math.floor((n % 100) / 10);
    const ge = n % 10;
    let needZero = false;
    if (qian > 0) {
        out.push(makeMandarinNumSyllable(ZH_DIGIT_TABLE[qian][0], ZH_DIGIT_TABLE[qian][1]));
        out.push(makeMandarinNumSyllable('千', 'qian1'));
    }
    if (bai > 0) {
        out.push(makeMandarinNumSyllable(ZH_DIGIT_TABLE[bai][0], ZH_DIGIT_TABLE[bai][1]));
        out.push(makeMandarinNumSyllable('百', 'bai3'));
    }
    else if (qian > 0 && (shi > 0 || ge > 0)) {
        needZero = true;
    }
    if (shi > 0) {
        if (needZero) {
            out.push(makeMandarinNumSyllable('零', 'ling2'));
            needZero = false;
        }
        if (shi > 1 || qian > 0 || bai > 0 || forceLeadingOneForTen) {
            out.push(makeMandarinNumSyllable(ZH_DIGIT_TABLE[shi][0], ZH_DIGIT_TABLE[shi][1]));
        }
        out.push(makeMandarinNumSyllable('十', 'shi2'));
    }
    else if ((qian > 0 || bai > 0) && ge > 0) {
        needZero = true;
    }
    if (ge > 0) {
        if (needZero) {
            out.push(makeMandarinNumSyllable('零', 'ling2'));
        }
        out.push(makeMandarinNumSyllable(ZH_DIGIT_TABLE[ge][0], ZH_DIGIT_TABLE[ge][1]));
    }
    return out;
}
export function convertArabicNumberToMandarin(numStr, options = {}) {
    const raw = String(numStr ?? '').trim();
    if (!raw)
        return [];
    const isYear = Boolean(options.isYear);
    if (isYear && /^\d{4}$/.test(raw)) {
        return Array.from(raw).map((d) => {
            const [ch, py] = ZH_DIGIT_TABLE[Number(d)];
            return makeMandarinNumSyllable(ch, py);
        });
    }
    const out = [];
    let body = raw;
    if (body.startsWith('-')) {
        out.push(makeMandarinNumSyllable('负', 'fu4'));
        body = body.slice(1);
    }
    const dotIdx = body.indexOf('.');
    const intPart = dotIdx >= 0 ? body.slice(0, dotIdx) : body;
    const fracPart = dotIdx >= 0 ? body.slice(dotIdx + 1) : '';
    if (/^\d+$/.test(intPart)) {
        if (intPart.length > 8 || (intPart.length > 1 && intPart.startsWith('0'))) {
            for (const d of intPart) {
                const [ch, py] = ZH_DIGIT_TABLE[Number(d)];
                out.push(makeMandarinNumSyllable(ch, py));
            }
        }
        else {
            const val = Number(intPart);
            if (val === 0) {
                out.push(makeMandarinNumSyllable('零', 'ling2'));
            }
            else if (val < 10000) {
                out.push(...intUnder10000ToMandarin(val, false));
            }
            else {
                const wan = Math.floor(val / 10000);
                const rem = val % 10000;
                out.push(...intUnder10000ToMandarin(wan, false));
                out.push(makeMandarinNumSyllable('万', 'wan4'));
                if (rem > 0) {
                    if (rem < 1000)
                        out.push(makeMandarinNumSyllable('零', 'ling2'));
                    out.push(...intUnder10000ToMandarin(rem, true));
                }
            }
        }
    }
    if (fracPart && /^\d+$/.test(fracPart)) {
        out.push(makeMandarinNumSyllable('点', 'dian3'));
        for (const d of fracPart) {
            const [ch, py] = ZH_DIGIT_TABLE[Number(d)];
            out.push(makeMandarinNumSyllable(ch, py));
        }
    }
    return out;
}
let externalHanziResolver = null;
export function registerHanziResolver(resolverFn) {
    externalHanziResolver = typeof resolverFn === 'function' ? resolverFn : null;
}
export function clearHanziResolver() {
    externalHanziResolver = null;
}
export function getHanziResolver() {
    return externalHanziResolver;
}
function fallbackResolveHanziToTokens(rawStr, lexicalNeutralTone = true) {
    const s = String(rawStr || '');
    const tokens = [];
    let i = 0;
    const phraseDict = getBuiltinSpeechPhrases(lexicalNeutralTone);
    const phraseKeys = getBuiltinSpeechPhraseKeys(lexicalNeutralTone);
    const charMap = getBuiltinHanziMap(lexicalNeutralTone);
    const pushPause = (punctRun) => {
        if (tokens.length > 0 && tokens[tokens.length - 1].kind !== 'pause') {
            tokens.push({
                kind: 'pause',
                text: punctRun,
                durationSec: resolvePunctPauseSec(punctRun),
            });
        }
    };
    while (i < s.length) {
        const ch = s[i];
        if (/^[\s]+$/.test(ch) && ch !== '\n') {
            i++;
            continue;
        }
        const punctMatch = s.slice(i).match(/^[\/,，、;；:：|。\.?!？！\n]+/);
        if (punctMatch) {
            pushPause(punctMatch[0]);
            i += punctMatch[0].length;
            continue;
        }
        // Match Arabic numbers (year before 年 or cardinal)
        const numMatch = s.slice(i).match(/^\d+(?:\.\d+)?/);
        if (numMatch) {
            const numText = numMatch[0];
            const nextCh = s[i + numText.length] || '';
            const isYear = /^\d{4}$/.test(numText) && nextCh === '年';
            const numSyls = convertArabicNumberToMandarin(numText, { isYear });
            for (const ns of numSyls) {
                const parsed = normalizeSyllableToken(ns.pinyinNum);
                if (parsed) {
                    parsed.hanzi = ns.char;
                    tokens.push(parsed);
                }
            }
            i += numText.length;
            continue;
        }
        // Match contiguous Hanzi run via longest-first phrase dictionary + contextual polyphones + 3755+ char map
        const hanRunMatch = s.slice(i).match(HANZI_RUN_RE);
        if (hanRunMatch) {
            const runStr = hanRunMatch[0];
            const runChars = Array.from(runStr);
            const runLen = runChars.length;
            const pinyins = new Array(runLen).fill('');
            const locked = new Array(runLen).fill(false);
            let pos = 0;
            while (pos < runLen) {
                let matchedPhrase = null;
                for (let pkIdx = 0; pkIdx < phraseKeys.length; pkIdx++) {
                    const pk = phraseKeys[pkIdx];
                    if (runStr.startsWith(pk, pos)) {
                        matchedPhrase = pk;
                        break;
                    }
                }
                if (matchedPhrase) {
                    const pyArr = phraseDict[matchedPhrase];
                    const pLen = Array.from(matchedPhrase).length;
                    for (let k = 0; k < pLen; k++) {
                        pinyins[pos + k] = pyArr[k];
                        locked[pos + k] = true;
                    }
                    pos += pLen;
                    continue;
                }
                const c = runChars[pos];
                if (lexicalNeutralTone &&
                    c === '过' &&
                    pos > 0 &&
                    RESULTATIVE_VERBS_BEFORE_GUO.has(runChars[pos - 1])) {
                    pinyins[pos] = 'guo4';
                    locked[pos] = true;
                }
                else if (Object.hasOwn(charMap, c)) {
                    pinyins[pos] = charMap[c];
                }
                else {
                    locked[pos] = true;
                }
                pos++;
            }
            applyContextualPolyphoneRules(runChars, pinyins, locked);
            for (let k = 0; k < runLen; k++) {
                const py = pinyins[k];
                if (!py)
                    continue;
                const parsed = normalizeSyllableToken(py);
                if (parsed) {
                    parsed.hanzi = runChars[k];
                    tokens.push(parsed);
                }
            }
            i += runStr.length;
            continue;
        }
        // Non-Hanzi Latin span: only accept explicit tone-marked/numbered Pinyin (skip AI, LA, he, go)
        const latMatch = s.slice(i).match(/^[a-zA-Z:üÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ0-5-]+/);
        if (latMatch) {
            const span = latMatch[0];
            i += span.length;
            const subParts = span.split('-').filter(Boolean);
            for (const sp of subParts) {
                if (/^[A-Z]+$/.test(sp))
                    continue;
                const hasExplicitTone = /[1-5]$/.test(sp) || /[āáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜńňǹḿ]/i.test(sp);
                if (!hasExplicitTone)
                    continue;
                const parsed = normalizeSyllableToken(sp);
                if (parsed) {
                    tokens.push(parsed);
                }
            }
            continue;
        }
        i++;
    }
    return finalizeClauseBoundaries(tokens, s, lexicalNeutralTone);
}
function resolveCitationPinyinNum(item) {
    const cur = String(item.pinyinNum || '').trim();
    if (!cur || !cur.endsWith('5') || item.overridden)
        return cur;
    const stem = cur.slice(0, -1);
    if (Array.isArray(item.candidates)) {
        const citationCand = item.candidates.find((c) => typeof c?.num === 'string' &&
            c.num.slice(0, -1) === stem &&
            /^[1-4]$/.test(c.num.slice(-1)));
        if (citationCand)
            return citationCand.num;
    }
    const ch = String(item.char || '');
    const citChars = getBuiltinHanziMap(false);
    if (ch && Object.hasOwn(citChars, ch)) {
        const fb = citChars[ch];
        if (fb.slice(0, -1) === stem && /^[1-4]$/.test(fb.slice(-1))) {
            return fb;
        }
    }
    return cur;
}
function buildTokensFromResolvedItems(items, lexicalNeutralTone = true, rawContextText = '') {
    const tokens = [];
    for (const it of items) {
        if (!it)
            continue;
        if (it.kind === 'pause') {
            if (tokens.length > 0 && tokens[tokens.length - 1].kind !== 'pause') {
                const ch = String(it.char || '/');
                tokens.push({
                    kind: 'pause',
                    text: ch,
                    durationSec: resolvePunctPauseSec(ch),
                });
            }
            continue;
        }
        const rawPy = !lexicalNeutralTone && it.kind === 'hanzi'
            ? resolveCitationPinyinNum(it)
            : String(it.pinyinNum || '');
        const pyParts = rawPy.trim().split(/\s+/).filter(Boolean);
        for (let k = 0; k < pyParts.length; k++) {
            const parsed = normalizeSyllableToken(pyParts[k]);
            if (parsed) {
                if ((it.kind === 'hanzi' || it.kind === 'number') && k === 0 && it.char) {
                    parsed.hanzi = it.char;
                }
                if (it.overridden) {
                    OVERRIDDEN_SYLLABLE_TOKENS.add(parsed);
                }
                tokens.push(parsed);
            }
        }
    }
    return finalizeClauseBoundaries(tokens, rawContextText, lexicalNeutralTone);
}
export function parsePinyinSequence(input, options = {}) {
    const lexicalNeutralTone = options.lexicalNeutralTone !== false;
    let rawStr = '';
    let rawContextText = '';
    let hanziChars = [];
    if (typeof input === 'string') {
        rawStr = input;
        rawContextText = input;
    }
    else if (input && typeof input === 'object') {
        const maybeRaw = input.raw;
        rawContextText =
            typeof maybeRaw === 'string' && maybeRaw.length > 0
                ? maybeRaw
                : String(input.text || input.input || input.pinyin || '');
        if (Array.isArray(input.items) && input.items.length > 0) {
            return buildTokensFromResolvedItems(input.items, lexicalNeutralTone, rawContextText);
        }
        rawStr = String(input.pinyin || input.input || input.text || '');
        if (typeof input.text === 'string') {
            hanziChars = Array.from(input.text.replace(/\s+/g, '')).filter((c) => HANZI_CHAR_RE.test(c));
        }
    }
    // If rawStr itself contains Hanzi (e.g. direct compileMandarinUtterance("你好世界") or "2026年"),
    // resolve per-character with exact hanzi binding rather than stripping Hanzi!
    if (HANZI_CHAR_RE.test(rawStr) && !/[^\x00-\x7F]+[\(\[]/.test(rawStr)) {
        if (externalHanziResolver) {
            const resolved = externalHanziResolver(rawStr, { lexicalNeutralTone });
            if (resolved && Array.isArray(resolved.items) && resolved.items.length > 0) {
                return buildTokensFromResolvedItems(resolved.items, lexicalNeutralTone, rawStr);
            }
        }
        return fallbackResolveHanziToTokens(rawStr, lexicalNeutralTone);
    }
    const tokens = [];
    const parts = rawStr
        .trim()
        .split(/([\/,，、;；:：|。\.?!？！\n]+|\s+)/)
        .filter((p) => p.length > 0);
    for (const part of parts) {
        if (/^[\/,，、;；:：|。\.?!？！\n]+$/.test(part)) {
            if (tokens.length > 0 && tokens[tokens.length - 1].kind !== 'pause') {
                tokens.push({
                    kind: 'pause',
                    text: part,
                    durationSec: resolvePunctPauseSec(part),
                });
            }
            continue;
        }
        if (/^\s+$/.test(part))
            continue;
        // Standalone Arabic numbers in pure numeric/pinyin input (not tone-numbered pinyin)
        if (/^\d+(?:\.\d+)?$/.test(part)) {
            const numSyls = convertArabicNumberToMandarin(part, { isYear: false });
            for (const ns of numSyls) {
                const parsed = normalizeSyllableToken(ns.pinyinNum);
                if (parsed) {
                    parsed.hanzi = ns.char;
                    tokens.push(parsed);
                }
            }
            continue;
        }
        const subParts = part.split('-').filter(Boolean);
        for (const sp of subParts) {
            const parsed = normalizeSyllableToken(sp);
            if (parsed) {
                tokens.push(parsed);
            }
        }
    }
    // Only bind hanziChars from input.text when syllable count matches 1-to-1 (prevents misaligned subtitles!)
    if (hanziChars.length > 0) {
        const sylTokens = tokens.filter((t) => t.kind === 'syllable');
        if (sylTokens.length === hanziChars.length) {
            for (let k = 0; k < sylTokens.length; k++) {
                if (!sylTokens[k].hanzi) {
                    sylTokens[k].hanzi = hanziChars[k];
                }
            }
        }
    }
    finalizeClauseBoundaries(tokens, rawContextText || rawStr, lexicalNeutralTone);
    return tokens;
}
// ---------------------------------------------------------------------------
// Final Decomposition into Ordered Vowel / Coda Trajectory Segments
// ---------------------------------------------------------------------------
export function decomposeFinal(initial, final, surfaceTone = 1) {
    const isLabial = initial === 'b' || initial === 'p' || initial === 'm' || initial === 'f' || initial === 'w';
    const isRetroflex = initial === 'zh' || initial === 'ch' || initial === 'sh' || initial === 'r';
    const isAlveolarSib = initial === 'z' || initial === 'c' || initial === 's';
    const isDipTone34 = surfaceTone === 3 || surfaceTone === 30 || surfaceTone === 4 || surfaceTone === 40;
    const medSec = !initial ? 0.068 : initial === 'y' || initial === 'w' ? 0.022 : 0.050;
    if (final === 'i' && isRetroflex)
        return { segments: [{ v: 'zhi_ir', w: 1.0 }], coda: null };
    if (final === 'i' && isAlveolarSib)
        return { segments: [{ v: 'zi_i', w: 1.0 }], coda: null };
    if (final === 'er') {
        return {
            segments: [
                { v: 'er_onset', w: 0.34 },
                { v: 'er_r', w: 0.66 },
            ],
            coda: null,
        };
    }
    if (final === 'o') {
        if (isLabial) {
            return {
                segments: [
                    { v: 'u', w: 0.24, fixedSec: 0.050 },
                    { v: 'uo_o', w: 0.76 },
                ],
                coda: null,
            };
        }
        return {
            segments: [
                { v: 'u_off', w: 0.22, fixedSec: 0.042 },
                { v: 'o_round', w: 0.78 },
            ],
            coda: null,
        };
    }
    // Standard Mandarin open-syllable 'e' is dynamic back unrounded [ɯ̽ -> ɤ], not flat schwa!
    if (final === 'e') {
        return {
            segments: [
                { v: 'e_onset', w: 0.36 },
                { v: 'e_mid', w: 0.64 },
            ],
            coda: null,
        };
    }
    const map = frozenNullProto({
        a: { segments: [{ v: 'a_mid', w: 1.0 }], coda: null },
        i: { segments: [{ v: 'i', w: 1.0 }], coda: null },
        u: { segments: [{ v: 'u', w: 1.0 }], coda: null },
        v: { segments: [{ v: 'v', w: 1.0 }], coda: null },
        ai: { segments: [{ v: 'a_front', w: 0.56 }, { v: 'i_off', w: 0.44 }], coda: null },
        ei: { segments: [{ v: 'ei_e', w: 0.54 }, { v: 'i', w: 0.46 }], coda: null },
        ao: { segments: [{ v: 'a_back', w: 0.56 }, { v: 'u_off', w: 0.44 }], coda: null },
        ou: { segments: [{ v: 'ou_o', w: 0.52 }, { v: 'ou_u', w: 0.48 }], coda: null },
        an: { segments: [{ v: 'a_front', w: 1.0 }], coda: 'n' },
        en: { segments: [{ v: 'en_e', w: 1.0 }], coda: 'n' },
        ang: { segments: [{ v: 'a_back', w: 1.0 }], coda: 'ng' },
        eng: { segments: [{ v: isLabial ? 'eng_lab' : 'eng_e', w: 1.0 }], coda: 'ng' },
        ong: { segments: [{ v: 'ong_u', w: 1.0 }], coda: 'ng' },
        ia: { segments: [{ v: 'i', w: 0.26, fixedSec: medSec }, { v: 'a_mid', w: 0.74 }], coda: null },
        ie: { segments: [{ v: 'i', w: 0.26, fixedSec: medSec }, { v: 'ie_e', w: 0.74 }], coda: null },
        io: { segments: [{ v: 'i', w: 0.22, fixedSec: medSec }, { v: 'o_round', w: 0.78 }], coda: null },
        iao: { segments: [{ v: 'i', w: 0.22, fixedSec: medSec * 0.92 }, { v: 'a_back', w: 0.46 }, { v: 'u_off', w: 0.32 }], coda: null },
        iu: isDipTone34
            ? { segments: [{ v: 'i', w: 0.25, fixedSec: medSec * 0.92 }, { v: 'ou_o', w: 0.34 }, { v: 'ou_u', w: 0.41 }], coda: null }
            : { segments: [{ v: 'i', w: 0.30, fixedSec: medSec }, { v: 'iu_o', w: 0.26 }, { v: 'ou_u', w: 0.44 }], coda: null },
        iou: { segments: [{ v: 'i', w: 0.25, fixedSec: medSec * 0.92 }, { v: 'ou_o', w: 0.34 }, { v: 'ou_u', w: 0.41 }], coda: null },
        ian: { segments: [{ v: 'i', w: 0.18, fixedSec: medSec * 0.56 }, { v: 'ian_e', w: 0.82 }], coda: 'n' },
        in: { segments: [{ v: 'i', w: 1.0 }], coda: 'n' },
        iang: { segments: [{ v: 'i', w: 0.22, fixedSec: medSec * 0.78 }, { v: 'a_back', w: 0.78 }], coda: 'ng' },
        ing: { segments: [{ v: 'i', w: 1.0 }], coda: 'ng' },
        iong: { segments: [{ v: 'v', w: 0.25, fixedSec: medSec * 0.92 }, { v: 'ong_u', w: 0.75 }], coda: 'ng' },
        ua: { segments: [{ v: 'u', w: 0.26, fixedSec: medSec }, { v: 'a_mid', w: 0.74 }], coda: null },
        uo: { segments: [{ v: 'u', w: 0.26, fixedSec: medSec }, { v: 'uo_o', w: 0.74 }], coda: null },
        uai: { segments: [{ v: 'u', w: 0.22, fixedSec: medSec * 0.92 }, { v: 'a_front', w: 0.46 }, { v: 'i_off', w: 0.32 }], coda: null },
        ui: isDipTone34
            ? { segments: [{ v: 'u', w: 0.24, fixedSec: medSec * 0.92 }, { v: 'ei_e', w: 0.40 }, { v: 'i_off', w: 0.36 }], coda: null }
            : { segments: [{ v: 'u', w: 0.28, fixedSec: medSec }, { v: 'ui_e', w: 0.30 }, { v: 'i', w: 0.42 }], coda: null },
        uei: { segments: [{ v: 'u', w: 0.24, fixedSec: medSec * 0.92 }, { v: 'ei_e', w: 0.40 }, { v: 'i_off', w: 0.36 }], coda: null },
        uan: { segments: [{ v: 'u', w: 0.25, fixedSec: medSec }, { v: 'a_front', w: 0.75 }], coda: 'n' },
        un: isDipTone34
            ? { segments: [{ v: 'u', w: 0.30, fixedSec: 0.050 }, { v: 'en_e', w: 0.70 }], coda: 'n' }
            : { segments: [{ v: 'u', w: 0.38, fixedSec: 0.054 }, { v: 'en_e', w: 0.62 }], coda: 'n' },
        uen: { segments: [{ v: 'u', w: 0.30, fixedSec: 0.050 }, { v: 'en_e', w: 0.70 }], coda: 'n' },
        uang: { segments: [{ v: 'u', w: 0.25, fixedSec: medSec }, { v: 'a_back', w: 0.75 }], coda: 'ng' },
        ueng: { segments: [{ v: 'u', w: 0.26, fixedSec: 0.052 }, { v: 'eng_lab', w: 0.74 }], coda: 'ng' },
        ve: { segments: [{ v: 'v', w: 0.28, fixedSec: medSec }, { v: 've_e', w: 0.72 }], coda: null },
        van: { segments: [{ v: 'v', w: 0.28, fixedSec: medSec }, { v: 'yuan_e', w: 0.72 }], coda: 'n' },
        vn: { segments: [{ v: 'v', w: 1.0 }], coda: 'n' },
    });
    if (Object.hasOwn(map, final))
        return map[final];
    // Dynamic Putonghua Erhua rhotacized finals (-r): drop -n / -i offglide and plunge F3 to 1550-1720 Hz (`er_r`)
    if (final.length >= 2 && final.endsWith('r') && final !== 'er') {
        const stem = final.slice(0, -1);
        const fastMed = medSec * 0.52;
        if (stem === 'ian') {
            return { segments: [{ v: 'i', w: 0.16, fixedSec: fastMed }, { v: 'ian_e', w: 0.38 }, { v: 'er_r', w: 0.46 }], coda: null };
        }
        if (stem === 'van') {
            return { segments: [{ v: 'v', w: 0.18, fixedSec: fastMed }, { v: 'yuan_e', w: 0.38 }, { v: 'er_r', w: 0.44 }], coda: null };
        }
        if (stem === 'uan' || stem === 'uai' || stem === 'ua') {
            return { segments: [{ v: 'u', w: 0.18, fixedSec: fastMed }, { v: 'er_a', w: 0.38 }, { v: 'er_r', w: 0.44 }], coda: null };
        }
        if (stem === 'ia') {
            return { segments: [{ v: 'i', w: 0.18, fixedSec: fastMed }, { v: 'er_a', w: 0.38 }, { v: 'er_r', w: 0.44 }], coda: null };
        }
        if (stem === 'an' || stem === 'ai' || stem === 'a') {
            return { segments: [{ v: 'er_a', w: 0.52 }, { v: 'er_r', w: 0.48 }], coda: null };
        }
        if (stem === 'ao') {
            return { segments: [{ v: 'a_back', w: 0.44 }, { v: 'u_off', w: 0.18 }, { v: 'er_r', w: 0.38 }], coda: null };
        }
        if (stem === 'iao') {
            return { segments: [{ v: 'i', w: 0.16, fixedSec: fastMed }, { v: 'a_back', w: 0.38 }, { v: 'er_r', w: 0.46 }], coda: null };
        }
        if (stem === 'ou') {
            return { segments: [{ v: 'ou_o', w: 0.48 }, { v: 'er_r', w: 0.52 }], coda: null };
        }
        if (stem === 'iu' || stem === 'iou') {
            return { segments: [{ v: 'i', w: 0.18, fixedSec: fastMed }, { v: 'ou_o', w: 0.36 }, { v: 'er_r', w: 0.46 }], coda: null };
        }
        if (stem === 'i' || stem === 'in') {
            if (isRetroflex || isAlveolarSib) {
                return { segments: [{ v: 'er_e', w: 0.46 }, { v: 'er_r', w: 0.54 }], coda: null };
            }
            return { segments: [{ v: 'i', w: 0.30, fixedSec: fastMed }, { v: 'er_e', w: 0.24 }, { v: 'er_r', w: 0.46 }], coda: null };
        }
        if (stem === 'v' || stem === 'vn' || stem === 've') {
            return { segments: [{ v: 'v', w: 0.28, fixedSec: fastMed }, { v: 'er_e', w: 0.26 }, { v: 'er_r', w: 0.46 }], coda: null };
        }
        if (stem === 'ie') {
            return { segments: [{ v: 'i', w: 0.20, fixedSec: fastMed }, { v: 'ie_e', w: 0.34 }, { v: 'er_r', w: 0.46 }], coda: null };
        }
        if (stem === 'un' || stem === 'uen' || stem === 'ui' || stem === 'uei') {
            return { segments: [{ v: 'u', w: 0.24, fixedSec: fastMed }, { v: 'er_e', w: 0.30 }, { v: 'er_r', w: 0.46 }], coda: null };
        }
        if (stem === 'u') {
            return { segments: [{ v: 'u', w: 0.54 }, { v: 'er_r', w: 0.46 }], coda: null };
        }
        if (stem === 'uo' || stem === 'o') {
            return { segments: [{ v: 'uo_o', w: 0.52 }, { v: 'er_r', w: 0.48 }], coda: null };
        }
        if (stem === 'ang') {
            return { segments: [{ v: 'er_a', w: 0.54 }, { v: 'er_r', w: 0.46 }], coda: null };
        }
        if (stem === 'iang') {
            return { segments: [{ v: 'i', w: 0.18, fixedSec: fastMed }, { v: 'er_a', w: 0.38 }, { v: 'er_r', w: 0.44 }], coda: null };
        }
        if (stem === 'uang') {
            return { segments: [{ v: 'u', w: 0.18, fixedSec: fastMed }, { v: 'er_a', w: 0.38 }, { v: 'er_r', w: 0.44 }], coda: null };
        }
        if (stem === 'ing') {
            return { segments: [{ v: 'i', w: 0.32, fixedSec: fastMed }, { v: 'er_e', w: 0.22 }, { v: 'er_r', w: 0.46 }], coda: null };
        }
        if (stem === 'ong' || stem === 'iong') {
            return { segments: [{ v: 'ong_u', w: 0.50 }, { v: 'er_r', w: 0.50 }], coda: null };
        }
        return { segments: [{ v: 'er_e', w: 0.50 }, { v: 'er_r', w: 0.50 }], coda: null };
    }
    return { segments: [{ v: 'a_mid', w: 1.0 }], coda: null };
}
const LABIAL_INITIALS = new Set(['b', 'p', 'm', 'f']);
const ALVEOLAR_SIB_INITIALS = new Set(['z', 'c', 's']);
const RETROFLEX_INITIALS = new Set(['zh', 'ch', 'sh', 'r']);
const VOWEL_IPA_BY_FINAL = frozenNullProto({
    a: 'a',
    o: 'o',
    e: 'ɤ',
    i: 'i',
    u: 'u',
    v: 'y',
    er: 'ɚ',
    ê: 'ɛ',
    m: 'm̩',
    n: 'n̩',
    ng: 'ŋ̍',
    ai: 'aɪ',
    ei: 'eɪ',
    ao: 'ɑʊ',
    ou: 'oʊ',
    ia: 'ia',
    ie: 'iɛ',
    io: 'o',
    iao: 'iɑʊ',
    iu: 'ioʊ',
    iou: 'ioʊ',
    ua: 'ua',
    uo: 'uo',
    uai: 'uaɪ',
    ui: 'ueɪ',
    uei: 'ueɪ',
    ve: 'yɛ',
    an: 'a',
    en: 'ə',
    ang: 'ɑ',
    eng: 'ə',
    ong: 'ʊ',
    ian: 'iɛ',
    in: 'i',
    iang: 'iɑ',
    ing: 'i',
    iong: 'iʊ',
    uan: 'ua',
    un: 'uə',
    uen: 'uə',
    uang: 'uɑ',
    ueng: 'uə',
    van: 'yɛ',
    vn: 'y',
});
const GLIDE_VOWEL_IPA_BY_FINAL = frozenNullProto({
    i: 'i',
    ia: 'a',
    ie: 'ɛ',
    io: 'o',
    iao: 'ɑʊ',
    iu: 'oʊ',
    iou: 'oʊ',
    ian: 'ɛ',
    in: 'i',
    iang: 'ɑ',
    ing: 'i',
    iong: 'ʊ',
    v: 'y',
    ve: 'ɛ',
    van: 'ɛ',
    vn: 'y',
    u: 'u',
    ua: 'a',
    uo: 'o',
    uai: 'aɪ',
    ui: 'eɪ',
    uei: 'eɪ',
    uan: 'a',
    un: 'ə',
    uen: 'ə',
    uang: 'ɑ',
    ueng: 'ə',
});
/**
 * Map a parsed Mandarin initial + final pair to its IPA vowel-nucleus label.
 */
export function getVowelPhoneIpa(initial, final) {
    if (final.length >= 2 && final.endsWith('r') && final !== 'er') {
        const stem = final.slice(0, -1);
        if (stem === 'ian' || stem === 'ia')
            return 'iɐɚ';
        if (stem === 'uan' || stem === 'ua' || stem === 'uai')
            return 'uɐɚ';
        if (stem === 'van')
            return 'yɐɚ';
        if (stem === 'an' || stem === 'ai' || stem === 'a' || stem === 'ang')
            return 'ɐɚ';
        if (stem.startsWith('i'))
            return 'iɚ';
        if (stem.startsWith('u'))
            return 'uɚ';
        if (stem.startsWith('v'))
            return 'yɚ';
        return 'ɚ';
    }
    if (final === 'i') {
        if (ALVEOLAR_SIB_INITIALS.has(initial))
            return 'ɿ';
        if (RETROFLEX_INITIALS.has(initial))
            return 'ʅ';
    }
    if (final === 'o' && LABIAL_INITIALS.has(initial)) {
        return 'uo';
    }
    if ((initial === 'y' || initial === 'w') && Object.hasOwn(GLIDE_VOWEL_IPA_BY_FINAL, final)) {
        return GLIDE_VOWEL_IPA_BY_FINAL[final];
    }
    return ((Object.hasOwn(VOWEL_IPA_BY_FINAL, final) ? VOWEL_IPA_BY_FINAL[final] : null) ||
        final.replace(/v/g, 'y'));
}
export function selectInitialCode(initial, final) {
    if (!initial)
        return 'glottal';
    const startsWithU = final.startsWith('u') || final === 'ong';
    const startsWithI = final.startsWith('i');
    const startsWithV = final.startsWith('v');
    const startsWithE = final === 'e' || final === 'en' || final === 'eng' || final === 'ei';
    if (initial === 'b')
        return startsWithI ? 'b_i' : startsWithU ? 'b_u' : 'b';
    if (initial === 'p')
        return startsWithI ? 'p_i' : startsWithU ? 'p_u' : 'p';
    if (initial === 'm')
        return startsWithI ? 'm_i' : startsWithU ? 'm_u' : 'm';
    if (initial === 'f')
        return startsWithU ? 'f_u' : 'f';
    if (initial === 'd')
        return startsWithI ? 'd_i' : startsWithU ? 'd_u' : 'd';
    if (initial === 't')
        return startsWithI ? 't_i' : startsWithU ? 't_u' : 't';
    if (initial === 'n')
        return startsWithI || startsWithV ? 'n_i' : 'n';
    if (initial === 'l')
        return startsWithV ? 'l_v' : startsWithI ? 'l_i' : 'l';
    if (initial === 'g' && startsWithU)
        return 'g_u';
    if (initial === 'k' && startsWithU)
        return 'k_u';
    if (initial === 'zh' && startsWithU)
        return 'zh_u';
    if (initial === 'ch' && startsWithU)
        return 'ch_u';
    if (initial === 'sh' && startsWithU)
        return 'sh_u';
    if (initial === 'r' && startsWithU)
        return 'r_u';
    if (initial === 'z' && startsWithU)
        return 'z_u';
    if (initial === 'c' && startsWithU)
        return 'c_u';
    if (initial === 's' && startsWithU)
        return 's_u';
    if (initial === 'j')
        return startsWithV ? 'j_v' : 'j_cons';
    if (initial === 'q')
        return startsWithV ? 'q_v' : 'q';
    if (initial === 'x')
        return startsWithV ? 'x_v' : 'x';
    if (initial === 'y') {
        if (startsWithV)
            return 'y_v';
        if (final === 'iong')
            return 'y_iong';
        return 'y';
    }
    if (initial === 'h')
        return startsWithU ? 'h_u' : startsWithE ? 'h_e' : 'h_a';
    if (Object.hasOwn(CONSONANT_SPECS_FEMALE, initial))
        return initial;
    return 'glottal';
}
