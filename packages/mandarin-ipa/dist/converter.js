import { buildIpaOptionsFromConfig, countPinyinToneDiacritics, formatPinyinSyllable, parsePinyinSyllable, pinyinSyllableToIpa } from './ipaRules.js';
import { applyPunctuationModeToUnits, isWholeSilenceTag, parseExplicitChaoTone, parseExplicitMultiDigitChao } from './pinyin.js';
import { applyMandarinSandhi } from './sandhi.js';
import { createDefaultMandarinConfig } from './types.js';
export { isWholeSilenceTag };
let cachedPinyinPro = null;
let loadingPromise = null;
async function loadInternalPinyinPro() {
    if (cachedPinyinPro)
        return cachedPinyinPro;
    if (!loadingPromise) {
        loadingPromise = import('pinyin-pro')
            .then((mod) => {
            cachedPinyinPro = mod;
            return mod;
        })
            .catch((err) => {
            loadingPromise = null;
            throw new Error('mandarin-ipa: Optional peer dependency "pinyin-pro" is not installed. ' +
                'Install it via `npm install pinyin-pro` to convert Hanzi text, or import ' +
                '`mandarin-ipa/pinyin` for zero-dependency Pinyin-to-IPA conversion.', { cause: err });
        });
    }
    return loadingPromise;
}
export async function loadPinyinPro() {
    return (await loadInternalPinyinPro());
}
// ---------------------------------------------------------------------------
// Character / Pattern Constants
// ---------------------------------------------------------------------------
const HANZI_RE = /\p{Script=Han}/u;
const LATIN_LETTER_RE = /\p{Script=Latin}/u;
const COMBINING_MARK_RE = /\p{Mn}/u;
const PUNCT_RE = /^\p{P}$/u;
const CHAO_TONE_RE = /[˥˦˧˨˩]/;
const INLINE_SILENCE_TAG_RE = /^(?:<(?:sil|sp|pau|unk|nsn)>|\[(?:sil|sp|pau|sigh|breath|noise|cough|laugh|pause)\])/i;
function isErChar(ch) {
    return ch === '儿' || ch === '兒';
}
function normalizeErChar(ch) {
    return ch === '兒' ? '儿' : ch;
}
// Words starting with 儿 (2-, 3-, or 4-char) where 儿 is a full syllable (never erhua suffix)
const NON_ERHUA_PREFIX_WORDS = new Set([
    '儿童', '儿子', '儿女', '儿歌', '儿科', '儿媳', '儿戏', '儿孙',
    '儿时', '儿化', '儿郎', '儿茶', '儿马', '儿辈',
    '儿皇帝', '儿媳妇', '儿童节', '儿女情',
    '儿女情长', '儿孙满堂', '儿戏人生'
]);
// 3-char compounds with 儿 in the middle where 儿 is a full syllable (never erhua suffix)
const NON_ERHUA_MID3_WORDS = new Set([
    '小儿科', '托儿所', '孤儿院', '婴儿车', '幼儿园', '产儿科',
    '育儿嫂', '育儿经', '弃儿院', '少儿版', '女儿国', '女儿红',
    '女儿家', '孩儿面', '男儿身', '妇儿科'
]);
// 4-char idioms / compounds with 儿 in medial position where 儿 is a full syllable
const NON_ERHUA_4CHAR_WORDS = new Set([
    '生儿育女', '养儿防老', '有儿有女', '无儿无女', '一儿一女',
    '小儿麻痹', '小儿难养', '小儿推拿', '小儿感冒', '妇儿医院',
    '妻儿老小', '孤儿寡母', '男儿本色', '宠儿娇女', '痴儿呆女'
]);
// Colloquial 3-char erhua words that legitimately rhotacize despite blanket 孩儿/小儿 suffix guards
const ERHUA_ALLOW_SUFFIX_WORDS = new Set([
    '小孩儿', '女孩儿', '男孩儿', '小小儿',
    '乖孩儿', '好孩儿', '傻孩儿',
    '酒托儿', '饭托儿', '医托儿', '婚托儿', '车托儿', '号托儿',
    '房托儿', '茶托儿', '花托儿', '杯托儿', '底托儿'
]);
// Compounds ending in 儿 (2-, 3-, or 4-char) where 儿 is literary/full syllable ér (never erhua suffix)
const NON_ERHUA_SUFFIX_WORDS = new Set([
    '女儿', '婴儿', '幼儿', '少儿', '孤儿', '健儿', '宠儿', '胎儿',
    '男儿', '小儿', '育儿', '患儿', '产儿', '乳儿', '弃儿', '娇儿',
    '骄儿', '爱儿', '痴儿', '呆儿', '傻儿', '孩儿', '徒儿', '侄儿',
    '孙儿', '吾儿', '我儿', '妻儿', '妇儿', '生儿', '养儿',
    '早产儿', '新生儿', '混血儿', '幸运儿', '弄潮儿', '宁馨儿',
    '流浪儿', '巨大儿', '足月儿', '连体儿', '独生儿', '私生儿',
    '遗腹儿', '试管儿', '畸形儿', '低重儿', '死胎儿', '红孩儿',
    '早产婴儿', '试管婴儿', '低体重儿', '超低重儿', '巨大胎儿',
    // Traditional variants (after 兒 -> 儿 normalization)
    '嬰儿', '寵儿', '產儿', '棄儿', '嬌儿', '驕儿', '愛儿', '癡儿',
    '孫儿', '婦儿', '早產儿', '連體儿', '獨生儿', '紅孩儿'
]);
const DIGIT_CHARS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
function integerToChinese(numStr) {
    const cleaned = numStr.replace(/^0+/, '');
    if (!cleaned)
        return { text: '零', isDigitFallback: false };
    const n = Number(cleaned);
    if (!Number.isSafeInteger(n) || n > 999_999_999_999) {
        return {
            text: Array.from(numStr)
                .map((d) => DIGIT_CHARS[Number(d)] ?? d)
                .join(''),
            isDigitFallback: true
        };
    }
    if (n < 10)
        return { text: DIGIT_CHARS[n], isDigitFallback: false };
    if (n < 20)
        return { text: n === 10 ? '十' : '十' + DIGIT_CHARS[n % 10], isDigitFallback: false };
    if (n < 100) {
        const tens = Math.floor(n / 10);
        const ones = n % 10;
        return {
            text: DIGIT_CHARS[tens] + '十' + (ones > 0 ? DIGIT_CHARS[ones] : ''),
            isDigitFallback: false
        };
    }
    const units = ['', '十', '百', '千'];
    const convertUnder10000 = (val, leadingZero) => {
        if (val === 0)
            return '';
        const digits = String(val).padStart(4, '0').split('').map(Number);
        let res = '';
        let needZero = leadingZero;
        let started = false;
        for (let i = 0; i < 4; i++) {
            const d = digits[i];
            const u = units[3 - i];
            if (d === 0) {
                if (started)
                    needZero = true;
            }
            else {
                if (needZero) {
                    res += '零';
                    needZero = false;
                }
                if (d === 1 && u === '十' && !started && !leadingZero) {
                    res += '十';
                }
                else {
                    res += DIGIT_CHARS[d] + u;
                }
                started = true;
            }
        }
        return res;
    };
    const yi = Math.floor(n / 100_000_000);
    const wan = Math.floor((n % 100_000_000) / 10_000);
    const rem = n % 10_000;
    if (yi > 0) {
        let res = convertUnder10000(yi, false) + '亿';
        if (wan > 0) {
            res += convertUnder10000(wan, wan < 1000) + '万';
            if (rem > 0) {
                res += convertUnder10000(rem, rem < 1000);
            }
        }
        else if (rem > 0) {
            res += convertUnder10000(rem, true);
        }
        return { text: res, isDigitFallback: false };
    }
    if (wan > 0) {
        const high = convertUnder10000(wan, false) + '万';
        if (rem === 0)
            return { text: high, isDigitFallback: false };
        const low = convertUnder10000(rem, rem < 1000);
        return { text: high + low, isDigitFallback: false };
    }
    return { text: convertUnder10000(rem, false), isDigitFallback: false };
}
function toDigitByDigitChars(numStr) {
    const out = [];
    for (const d of numStr) {
        const ch = DIGIT_CHARS[Number(d)];
        if (ch !== undefined) {
            // Lock citation tone on 一 in digit-by-digit readings (3.14 -> sān diǎn yī sì, 1998年 -> yī jiú jiǔ bā nián)
            out.push({ char: ch, lockTone: ch === '一' });
        }
    }
    return out;
}
function pushVerbalizedText(out, text, lockYi) {
    for (const ch of Array.from(text)) {
        out.push({ char: ch, lockTone: lockYi && ch === '一' });
    }
}
function verbalizeNumberToken(numStr, nextChar, isNegative, isPercent) {
    const out = [];
    if (isNegative) {
        out.push({ char: '负', lockTone: false });
    }
    if (isPercent) {
        pushVerbalizedText(out, '百分之', false);
    }
    // Multi-dot tokens (versions, dates, IPs like 1.2.3, 2026.12.04, 192.168.1.1) -> verbalize all segments separated by 点
    const dotParts = numStr.split('.');
    if (dotParts.length >= 3) {
        for (let sIdx = 0; sIdx < dotParts.length; sIdx++) {
            if (sIdx > 0)
                out.push({ char: '点', lockTone: false });
            out.push(...toDigitByDigitChars(dotParts[sIdx]));
        }
        return out;
    }
    // Single decimal (e.g. 3.14 -> 三点一四, 3.5 -> 三点五 allowing diǎn+wǔ sandhi -> sān dián wǔ)
    if (dotParts.length === 2) {
        const cleanInt = (dotParts[0] || '0').replace(/,/g, '');
        const intRes = integerToChinese(cleanInt);
        pushVerbalizedText(out, intRes.text, intRes.isDigitFallback || cleanInt === '1');
        out.push({ char: '点', lockTone: false });
        out.push(...toDigitByDigitChars(dotParts[1] || ''));
        return out;
    }
    const hasCommas = numStr.includes(',');
    const cleanNum = hasCommas ? numStr.replace(/,/g, '') : numStr;
    // Year (e.g. 2026年 -> 二零二六年, 1998年 -> 一九九八年)
    if (!hasCommas && !isNegative && !isPercent && cleanNum.length === 4 && nextChar === '年') {
        out.push(...toDigitByDigitChars(cleanNum));
        return out;
    }
    // Phone / code with leading zeros (e.g. 007, 014) -> digit-by-digit
    if (!hasCommas &&
        !isNegative &&
        !isPercent &&
        cleanNum.length > 1 &&
        cleanNum.startsWith('0')) {
        out.push(...toDigitByDigitChars(cleanNum));
        return out;
    }
    const intRes = integerToChinese(cleanNum);
    if (intRes.isDigitFallback) {
        out.push(...toDigitByDigitChars(cleanNum));
    }
    else {
        pushVerbalizedText(out, intRes.text, false);
    }
    return out;
}
const AOE_ZERO_FINALS = new Set([
    'a', 'o', 'e', 'ê', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'er'
]);
const INLINE_INTERJECTIONS = new Set(['m', 'n', 'ng', 'hm', 'hng']);
function tryParseSingleInlineSyllable(raw) {
    if (!raw || raw.length > 14)
        return null;
    if (/[6-9_]/.test(raw))
        return null;
    if (raw.startsWith("'") || raw.endsWith("'"))
        return null;
    const diacriticCount = countPinyinToneDiacritics(raw);
    if (diacriticCount > 1)
        return null;
    // 1. Explicit Chao tone letters (e.g. ma˥˥, wo˨˩, hua˥˥r, e˧˥'r) — linear scan, no backtracking regex
    if (CHAO_TONE_RE.test(raw)) {
        let endIdx = raw.length;
        let trailingR = false;
        if (endIdx >= 3 &&
            (raw[endIdx - 1] === 'r' || raw[endIdx - 1] === 'R') &&
            raw[endIdx - 2] === "'" &&
            CHAO_TONE_RE.test(raw[endIdx - 3])) {
            trailingR = true;
            endIdx -= 2;
        }
        else if (endIdx >= 2 &&
            (raw[endIdx - 1] === 'r' || raw[endIdx - 1] === 'R') &&
            CHAO_TONE_RE.test(raw[endIdx - 2])) {
            trailingR = true;
            endIdx -= 1;
        }
        let chaoStart = endIdx;
        while (chaoStart > 0 && CHAO_TONE_RE.test(raw[chaoStart - 1])) {
            chaoStart--;
        }
        if (chaoStart === endIdx || chaoStart === 0)
            return null;
        const body = raw.slice(0, chaoStart);
        const chaoStr = raw.slice(chaoStart, endIdx);
        if (/[0-9]/.test(body) || CHAO_TONE_RE.test(body) || countPinyinToneDiacritics(body) > 0) {
            return null;
        }
        const chao = parseExplicitChaoTone(chaoStr);
        if (!chao)
            return null;
        const base = parsePinyinSyllable(body);
        if (!base.isValid)
            return null;
        if (trailingR && (base.isErhua || base.bare === 'er'))
            return null;
        return {
            raw,
            bare: base.bare,
            initial: base.initial,
            final: base.final,
            tone: chao.tone,
            isErhua: base.isErhua || trailingR,
            lockedTone: true,
            explicitHalfThird: chao.isHalfThird,
            hasToneCue: true
        };
    }
    // 2. Explicit multi-digit Chao numbers (55, 35, 214, 21, 51) optionally followed by 'r or r
    let digitEnd = raw.length;
    let trailingRAfterDigits = false;
    if (digitEnd >= 4 &&
        (raw[digitEnd - 1] === 'r' || raw[digitEnd - 1] === 'R') &&
        raw[digitEnd - 2] === "'" &&
        /[0-9]/.test(raw[digitEnd - 3])) {
        trailingRAfterDigits = true;
        digitEnd -= 2;
    }
    else if (digitEnd >= 3 &&
        (raw[digitEnd - 1] === 'r' || raw[digitEnd - 1] === 'R') &&
        /[0-9]/.test(raw[digitEnd - 2])) {
        trailingRAfterDigits = true;
        digitEnd -= 1;
    }
    let digitStart = digitEnd;
    while (digitStart > 0 && /[0-9]/.test(raw[digitStart - 1])) {
        digitStart--;
    }
    const digitLen = digitEnd - digitStart;
    if (digitLen >= 2) {
        const body = raw.slice(0, digitStart);
        const digits = raw.slice(digitStart, digitEnd);
        if (!body || /[0-9]/.test(body) || countPinyinToneDiacritics(body) > 0)
            return null;
        if (/^[A-Z]$/.test(body))
            return null;
        const chao = parseExplicitMultiDigitChao(digits);
        if (!chao)
            return null;
        const base = parsePinyinSyllable(body);
        if (!base.isValid)
            return null;
        if (trailingRAfterDigits && (base.isErhua || base.bare === 'er'))
            return null;
        return {
            raw,
            bare: base.bare,
            initial: base.initial,
            final: base.final,
            tone: chao.tone,
            isErhua: base.isErhua || trailingRAfterDigits,
            lockedTone: true,
            explicitHalfThird: chao.isHalfThird,
            hasToneCue: true
        };
    }
    // 3. Standard single-digit tone ([0-5], [0-5]r, [0-5]'r) or tone diacritic / neutral syllable
    const withoutValidTrailingDigit = raw.replace(/[0-5](?:'?r)?$/i, '');
    if (/[0-9]/.test(withoutValidTrailingDigit))
        return null;
    const hasExplicitDigit = withoutValidTrailingDigit.length !== raw.length;
    if (hasExplicitDigit && diacriticCount > 0)
        return null;
    // Guard single-letter all-caps technical codes (A1, O2, M4, N2, E1) from numeric Pinyin parsing
    if (/^[A-Z][0-5](?:'?r)?$/.test(raw))
        return null;
    const strippedForApostropheCheck = raw.replace(/[0-5]$/i, '').replace(/[0-5]?'r$/i, '');
    if (strippedForApostropheCheck.includes("'"))
        return null;
    const parsed = parsePinyinSyllable(raw);
    if (!parsed.isValid)
        return null;
    return {
        raw,
        bare: parsed.bare,
        initial: parsed.initial,
        final: parsed.final,
        tone: parsed.tone,
        isErhua: parsed.isErhua,
        lockedTone: false,
        explicitHalfThird: false,
        hasToneCue: hasExplicitDigit || diacriticCount > 0
    };
}
function segmentInlinePinyinPiece(piece) {
    const single = tryParseSingleInlineSyllable(piece);
    if (single) {
        return [{ ...single, relStart: 0, relEnd: piece.length }];
    }
    const n = piece.length;
    if (n < 2 || n > 120)
        return null;
    const dp = new Array(n + 1).fill(null);
    const bestCost = new Array(n + 1).fill(Infinity);
    bestCost[0] = 0;
    for (let p = 0; p < n; p++) {
        if (!Number.isFinite(bestCost[p]))
            continue;
        let sPos = p;
        let hadApostrophe = false;
        if (p > 0 && piece[sPos] === "'") {
            hadApostrophe = true;
            sPos++;
            if (sPos >= n)
                continue;
        }
        const maxEnd = Math.min(n, sPos + 12);
        for (let end = sPos + 1; end <= maxEnd; end++) {
            const sub = piece.slice(sPos, end);
            const syl = tryParseSingleInlineSyllable(sub);
            if (!syl)
                continue;
            if (INLINE_INTERJECTIONS.has(syl.bare))
                continue;
            let stepCost = 10;
            if (sPos > 0 && !hadApostrophe && AOE_ZERO_FINALS.has(syl.bare)) {
                stepCost += 3;
            }
            if (syl.hasToneCue)
                stepCost -= 1;
            if (syl.isErhua && end < n)
                stepCost += 1;
            const nextCost = bestCost[p] + stepCost;
            if (nextCost < bestCost[end]) {
                bestCost[end] = nextCost;
                dp[end] = {
                    prev: p,
                    syl: { ...syl, relStart: sPos, relEnd: end }
                };
            }
        }
    }
    if (!dp[n])
        return null;
    const result = [];
    let cur = n;
    while (cur > 0) {
        const node = dp[cur];
        result.push(node.syl);
        cur = node.prev;
    }
    result.reverse();
    return result;
}
function tryParseInlinePinyinWord(word) {
    const normalized = word.normalize('NFC').replace(/\u2019/g, "'");
    if (!normalized || normalized.includes('_') || /[6-9]/.test(normalized))
        return null;
    // Require at least one explicit Mandarin tone cue (diacritic, tone digit, or Chao tone letter)
    // so plain ASCII/Latin words (hello, VOT, F0, Über) remain untouched as kind: 'latin'.
    const hasAnyCue = CHAO_TONE_RE.test(normalized) ||
        /[0-5]/.test(normalized) ||
        countPinyinToneDiacritics(normalized) > 0;
    if (!hasAnyCue)
        return null;
    if (/^[A-Z][0-9]+$/.test(normalized))
        return null;
    if (normalized.includes('-')) {
        const parts = normalized.split('-');
        if (parts.some((p) => p.length === 0))
            return null;
        const all = [];
        let offset = 0;
        for (const part of parts) {
            const segs = segmentInlinePinyinPiece(part);
            if (!segs)
                return null;
            for (const s of segs) {
                all.push({ ...s, relStart: s.relStart + offset, relEnd: s.relEnd + offset });
            }
            offset += part.length + 1;
        }
        if (!all.some((s) => s.hasToneCue))
            return null;
        return { normalized, syllables: all };
    }
    const syls = segmentInlinePinyinPiece(normalized);
    if (!syls || !syls.some((s) => s.hasToneCue))
        return null;
    return { normalized, syllables: syls };
}
function tokenizeMixedText(text, digitMode, chars = Array.from(text)) {
    const chunks = [];
    const pushHanzi = (item) => {
        const last = chunks[chunks.length - 1];
        if (last && last.kind === 'hanzi-run') {
            last.items.push(item);
        }
        else {
            chunks.push({ kind: 'hanzi-run', items: [item] });
        }
    };
    let i = 0;
    while (i < chars.length) {
        const ch = chars[i];
        // Whitespace ends current Hanzi run; newlines and multi-space/tab separators emit prosodic domain breaks
        if (/^\s+$/.test(ch)) {
            const wsStart = i;
            while (i < chars.length && /^\s+$/.test(chars[i]))
                i++;
            const ws = chars.slice(wsStart, i).join('');
            if (ws.includes('\n') || ws.includes('\r') || ws.includes('\t') || ws.length >= 2) {
                chunks.push({ kind: 'break', text: ws, start: wsStart, end: i });
            }
            continue;
        }
        // Inline silence / paralinguistic tags (<sil>, <pau>, [sigh], etc.) — O(1) bounded window
        if (ch === '<' || ch === '[') {
            const rest = chars.slice(i, i + 16).join('');
            const tagMatch = rest.match(INLINE_SILENCE_TAG_RE);
            if (tagMatch) {
                const tagLen = Array.from(tagMatch[0]).length;
                chunks.push({ kind: 'silence', text: tagMatch[0], start: i, end: i + tagLen });
                i += tagLen;
                continue;
            }
        }
        // Hanzi character (with optional explicit Chao tone letters like 妈˥˥; digits after Hanzi are NEVER swallowed as tones)
        if (HANZI_RE.test(ch)) {
            const charIndex = i;
            let rawText = ch;
            let explicitTone;
            let explicitHalfThird = false;
            i++;
            // Check immediate Chao tone suffix (e.g. 妈˥˥)
            if (i < chars.length && CHAO_TONE_RE.test(chars[i])) {
                let j = i;
                while (j < chars.length && CHAO_TONE_RE.test(chars[j]))
                    j++;
                const toneStr = chars.slice(i, j).join('');
                const parsed = parseExplicitChaoTone(toneStr);
                if (parsed) {
                    explicitTone = parsed.tone;
                    explicitHalfThird = parsed.isHalfThird;
                    rawText += toneStr;
                    i = j;
                }
            }
            const item = {
                char: ch,
                charIndex,
                sourceCharStart: charIndex,
                sourceCharEnd: i,
                rawText,
                explicitTone,
                explicitHalfThird
            };
            const prevWasWhitespace = charIndex > 0 && /^\s+$/.test(chars[charIndex - 1]);
            if (prevWasWhitespace) {
                chunks.push({ kind: 'hanzi-run', items: [item] });
            }
            else {
                pushHanzi(item);
            }
            continue;
        }
        // Digits & signed/percent/thousands/decimal/multi-dot numbers
        const isNegSign = (ch === '-' || ch === '\u2212') &&
            i + 1 < chars.length &&
            /[0-9]/.test(chars[i + 1]) &&
            (i === 0 || !/[0-9\p{Script=Latin}\-\u2212]/u.test(chars[i - 1]));
        if (/[0-9]/.test(ch) || isNegSign) {
            const start = i;
            const numStart = isNegSign ? i + 1 : i;
            let j = numStart;
            // Check for valid thousands-comma integer prefix: ^\d{1,3}(?:,\d{3})+$
            let commaEnd = numStart;
            while (commaEnd < chars.length && /[0-9,]/.test(chars[commaEnd])) {
                commaEnd++;
            }
            while (commaEnd > numStart && chars[commaEnd - 1] === ',') {
                commaEnd--;
            }
            const commaCandidate = chars.slice(numStart, commaEnd).join('');
            if (commaCandidate.includes(',') && /^\d{1,3}(?:,\d{3})+$/.test(commaCandidate)) {
                j = commaEnd;
                // Allow single decimal suffix after thousands-formatted integer (e.g. 1,000.5)
                if (j + 1 < chars.length && chars[j] === '.' && /[0-9]/.test(chars[j + 1])) {
                    j++;
                    while (j < chars.length && /[0-9]/.test(chars[j]))
                        j++;
                }
            }
            else {
                while (j < chars.length &&
                    (/[0-9]/.test(chars[j]) ||
                        (chars[j] === '.' && j + 1 < chars.length && /[0-9]/.test(chars[j + 1])))) {
                    j++;
                }
            }
            const rawNumPart = chars.slice(numStart, j).join('');
            const dotCount = (rawNumPart.match(/\./g) ?? []).length;
            // Do not interpret leading `-` as negative sign on multi-dot version/date/IP strings
            if (isNegSign && dotCount >= 2) {
                chunks.push({ kind: 'punctuation', text: ch, start: i, end: i + 1 });
                i++;
                continue;
            }
            // Attach trailing percentage sign (% or fullwidth ％) on single/decimal numbers
            let isPercent = false;
            if (dotCount <= 1 && j < chars.length && (chars[j] === '%' || chars[j] === '％')) {
                isPercent = true;
                j++;
            }
            const fullRaw = chars.slice(start, j).join('');
            const nextChar = j < chars.length ? chars[j] : '';
            i = j;
            if (digitMode === 'verbalize') {
                const verbalized = verbalizeNumberToken(rawNumPart, nextChar, isNegSign, isPercent);
                const prevWasWhitespace = start > 0 && /^\s+$/.test(chars[start - 1]);
                verbalized.forEach((vc, idx) => {
                    const item = {
                        char: vc.char,
                        charIndex: -1,
                        sourceCharStart: start,
                        sourceCharEnd: j,
                        rawText: vc.char,
                        fromDigit: true,
                        lockDigitTone: vc.lockTone
                    };
                    if (idx === 0 && prevWasWhitespace) {
                        chunks.push({ kind: 'hanzi-run', items: [item] });
                    }
                    else {
                        pushHanzi(item);
                    }
                });
            }
            else {
                chunks.push({ kind: 'digit', text: fullRaw, start, end: j });
            }
            continue;
        }
        // Latin word / accented Latin (café, Über) / code (F0, VOT) or inline Pinyin (nǐ, huār, NI3, lu:4, ni3hao3, ma˥˥)
        if (LATIN_LETTER_RE.test(ch)) {
            const start = i;
            let j = i + 1;
            while (j < chars.length) {
                const cj = chars[j];
                if (LATIN_LETTER_RE.test(cj) ||
                    COMBINING_MARK_RE.test(cj) ||
                    /[0-9_'\u2019-]/.test(cj) ||
                    CHAO_TONE_RE.test(cj)) {
                    j++;
                    continue;
                }
                // Allow u: / U: ASCII ü notation (lu:4, nu:3, LU:4, lu:e4) without swallowing ordinary colons (shuō:nǐ, menu:item)
                if (cj === ':' &&
                    j > start &&
                    (chars[j - 1] === 'u' || chars[j - 1] === 'U') &&
                    (j === start + 1 || /[lnjqxLNJQX]/.test(chars[j - 2])) &&
                    (j + 1 >= chars.length ||
                        !LATIN_LETTER_RE.test(chars[j + 1]) ||
                        /[eErR]/.test(chars[j + 1]))) {
                    j++;
                    continue;
                }
                break;
            }
            while (j > i + 1 && /['\u2019-]/.test(chars[j - 1])) {
                j--;
            }
            const word = chars.slice(i, j).join('');
            const parsedInline = tryParseInlinePinyinWord(word);
            if (parsedInline) {
                chunks.push({
                    kind: 'pinyin-latin',
                    text: word,
                    normalized: parsedInline.normalized,
                    syllables: parsedInline.syllables,
                    start,
                    end: j
                });
            }
            else {
                chunks.push({ kind: 'latin', text: word, start, end: j });
            }
            i = j;
            continue;
        }
        // Punctuation
        if (PUNCT_RE.test(ch)) {
            chunks.push({ kind: 'punctuation', text: ch, start: i, end: i + 1 });
            i++;
            continue;
        }
        // Other symbol
        chunks.push({ kind: 'other', text: ch, start: i, end: i + 1 });
        i++;
    }
    return chunks;
}
// ---------------------------------------------------------------------------
// Erhua Word-Aware Detection
// ---------------------------------------------------------------------------
function shouldMergeErhuaAt(chars, normChars, wordIds, posInWords, wordLengths, idx) {
    if (idx <= 0 || !isErChar(chars[idx]))
        return false;
    if (isErChar(chars[idx - 1]))
        return false;
    // 儿 starting a multi-char lexical word (儿童, 儿子, 儿歌, 儿科...)
    if (posInWords[idx] === 0 && wordLengths[idx] >= 2)
        return false;
    for (let len = 2; len <= 4; len++) {
        if (idx + len <= normChars.length) {
            const prefix = normChars.slice(idx, idx + len).join('');
            if (NON_ERHUA_PREFIX_WORDS.has(prefix))
                return false;
        }
    }
    // If 儿 shares a wordId with the FOLLOWING character (e.g. 儿+童, 托+儿+所), never merge backward
    if (idx + 1 < chars.length && wordIds[idx] === wordIds[idx + 1])
        return false;
    // 3-char compounds with medial 儿 (小儿科, 托儿所, 孤儿院, 婴儿车, 幼儿园...)
    if (idx + 1 < normChars.length) {
        const mid3 = normChars[idx - 1] + '儿' + normChars[idx + 1];
        if (NON_ERHUA_MID3_WORDS.has(mid3))
            return false;
    }
    // 4-char idioms / compounds with medial 儿 (生儿育女, 养儿防老, 有儿有女, 无儿无女, 一儿一女...)
    if (idx + 2 < normChars.length) {
        const idiomPos1 = normChars[idx - 1] + '儿' + normChars[idx + 1] + normChars[idx + 2];
        if (NON_ERHUA_4CHAR_WORDS.has(idiomPos1))
            return false;
    }
    if (idx >= 2 && idx + 1 < normChars.length) {
        const idiomPos2 = normChars[idx - 2] + normChars[idx - 1] + '儿' + normChars[idx + 1];
        if (NON_ERHUA_4CHAR_WORDS.has(idiomPos2))
            return false;
    }
    // Colloquial 3-char erhua allowlist (小孩儿, 女孩儿, 男孩儿, 小小儿, 酒托儿, 饭托儿...)
    if (idx >= 2) {
        const allow3 = normChars[idx - 2] + normChars[idx - 1] + '儿';
        if (ERHUA_ALLOW_SUFFIX_WORDS.has(allow3))
            return true;
    }
    // Known literary non-erhua compounds ending in 儿 (2-, 3-, and 4-char: 女儿, 妻儿, 流浪儿, 早产儿, 独生儿...)
    for (let len = 2; len <= 4; len++) {
        if (idx + 1 >= len) {
            const suffix = normChars.slice(idx + 1 - len, idx + 1).join('');
            if (NON_ERHUA_SUFFIX_WORDS.has(suffix))
                return false;
        }
    }
    return true;
}
function isTrailingErhuaDictEntry(keyChars, syls) {
    return (keyChars.length >= 2 &&
        isErChar(keyChars[keyChars.length - 1]) &&
        syls.length === keyChars.length - 1 &&
        parsePinyinSyllable(syls[syls.length - 1]).isErhua);
}
export function parseCustomDictWithDiagnostics(raw) {
    const dict = {};
    const errors = [];
    if (typeof raw !== 'string')
        return { dict, errors };
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed || trimmed.startsWith('#'))
            continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx <= 0) {
            errors.push({
                line: i + 1,
                text: trimmed,
                message: `第 ${i + 1} 行缺少「=」或词条为空，格式应为「词语=pīn yīn」`
            });
            continue;
        }
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim();
        if (!key || !val) {
            errors.push({
                line: i + 1,
                text: trimmed,
                message: `第 ${i + 1} 行词条或拼音为空，格式应为「词语=pīn yīn」`
            });
            continue;
        }
        const keyChars = Array.from(key);
        const syls = val.split(/\s+/).filter(Boolean);
        const matchesLen = syls.length === keyChars.length || isTrailingErhuaDictEntry(keyChars, syls);
        if (!matchesLen) {
            errors.push({
                line: i + 1,
                text: trimmed,
                message: `第 ${i + 1} 行「${key}」音节数（${syls.length}）与字数（${keyChars.length}）不匹配，请用空格分隔每个音节`
            });
            continue;
        }
        const badSyl = syls.find((s) => !parsePinyinSyllable(s).isValid);
        if (badSyl) {
            errors.push({
                line: i + 1,
                text: trimmed,
                message: `第 ${i + 1} 行「${key}」包含无法识别的拼音「${badSyl}」`
            });
            continue;
        }
        dict[key] = val;
    }
    return { dict, errors };
}
const EMPTY_COMPILED_DICT = {
    sig: '',
    byFirstChar: new Map(),
    size: 0
};
const compiledCustomDictCache = new WeakMap();
function compileCustomDict(customDict) {
    if (!customDict || typeof customDict !== 'object')
        return EMPTY_COMPILED_DICT;
    const keys = Object.keys(customDict);
    if (keys.length === 0)
        return EMPTY_COMPILED_DICT;
    let sig = '';
    const rawEntries = [];
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const v = customDict[k];
        if (typeof v === 'string') {
            rawEntries.push([k, v]);
            sig += `${k}\0${v}\n`;
        }
    }
    if (rawEntries.length === 0)
        return EMPTY_COMPILED_DICT;
    const cached = compiledCustomDictCache.get(customDict);
    if (cached && cached.sig === sig) {
        return cached;
    }
    const entries = [];
    for (let i = 0; i < rawEntries.length; i++) {
        const k = rawEntries[i][0].trim();
        const v = rawEntries[i][1].trim();
        if (!k || !v)
            continue;
        const keyChars = Array.from(k);
        const syls = v.split(/\s+/).filter(Boolean);
        const trailingErhuaMerged = isTrailingErhuaDictEntry(keyChars, syls);
        if ((syls.length === keyChars.length || trailingErhuaMerged) &&
            syls.every((s) => parsePinyinSyllable(s).isValid)) {
            entries.push({ key: k, chars: keyChars, syllables: syls, trailingErhuaMerged });
        }
    }
    entries.sort((a, b) => b.chars.length - a.chars.length);
    const byFirstChar = new Map();
    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const first = entry.chars[0];
        let bucket = byFirstChar.get(first);
        if (!bucket) {
            bucket = [];
            byFirstChar.set(first, bucket);
        }
        bucket.push(entry);
    }
    const compiled = { sig, byFirstChar, size: entries.length };
    compiledCustomDictCache.set(customDict, compiled);
    return compiled;
}
const singleCharPolyphoneCache = new Map();
function getCachedSingleCharPolyphones(pinyinMod, ch) {
    const cached = singleCharPolyphoneCache.get(ch);
    if (cached !== undefined)
        return cached;
    const raw = pinyinMod.pinyin(ch, {
        multiple: true,
        type: 'array',
        toneType: 'num',
        v: true
    });
    const list = Array.isArray(raw) ? raw : [];
    if (singleCharPolyphoneCache.size < 24000) {
        singleCharPolyphoneCache.set(ch, list);
    }
    return list;
}
// ---------------------------------------------------------------------------
// Polyphone Override Lookup
// ---------------------------------------------------------------------------
function getPolyphoneOverride(overrides, intervalIndex, charIndex) {
    if (!overrides || typeof overrides !== 'object' || charIndex < 0)
        return undefined;
    const scopedKey = `${intervalIndex}:${charIndex}`;
    const plainKey = String(charIndex);
    let raw;
    if (overrides instanceof Map) {
        raw =
            overrides.get(scopedKey) ??
                (intervalIndex === 0 ? overrides.get(plainKey) ?? overrides.get(charIndex) : undefined);
    }
    else {
        const rec = overrides;
        if (Object.hasOwn(rec, scopedKey)) {
            raw = rec[scopedKey];
        }
        else if (intervalIndex === 0 && Object.hasOwn(rec, plainKey)) {
            raw = rec[plainKey];
        }
    }
    return typeof raw === 'string' ? raw : undefined;
}
export async function convertMandarinText(sourceText, configOrOptions, extraOptions) {
    if (typeof sourceText !== 'string') {
        return {
            sourceText: '',
            pinyinText: '',
            ipaText: '',
            syllables: [],
            polyphones: []
        };
    }
    const trimmed = sourceText.trim();
    if (!trimmed) {
        return {
            sourceText,
            pinyinText: '',
            ipaText: '',
            syllables: [],
            polyphones: []
        };
    }
    // Whole-utterance silence/paralinguistic tag passthrough
    if (isWholeSilenceTag(trimmed)) {
        const trimmedIdx = sourceText.indexOf(trimmed);
        const startOffset = trimmedIdx > 0 ? Array.from(sourceText.slice(0, trimmedIdx)).length : 0;
        const trimmedLen = Array.from(trimmed).length;
        return {
            sourceText,
            pinyinText: trimmed,
            ipaText: trimmed,
            syllables: [
                {
                    kind: 'silence',
                    sourceText: trimmed,
                    pinyin: trimmed,
                    ipa: trimmed,
                    durationWeight: 1.0,
                    acousticClass: 'other',
                    sourceCharStart: startOffset,
                    sourceCharEnd: startOffset + trimmedLen
                }
            ],
            polyphones: []
        };
    }
    const config = createDefaultMandarinConfig(configOrOptions);
    // Preserve caller's customDict object reference when provided so WeakMap cache hits
    const customDictRef = configOrOptions?.customDict ?? config.customDict;
    const inlineOpts = configOrOptions;
    const intervalIndex = extraOptions?.intervalIndex ?? inlineOpts?.intervalIndex ?? 0;
    const timeSec = extraOptions?.timeSec ?? inlineOpts?.timeSec;
    const polyphoneOverrides = extraOptions?.polyphoneOverrides ?? inlineOpts?.polyphoneOverrides;
    const skipPolyphones = Boolean(extraOptions?.skipPolyphones ?? inlineOpts?.skipPolyphones);
    const sourceChars = Array.from(sourceText);
    const chunks = tokenizeMixedText(sourceText, config.digitMode, sourceChars);
    const needsPinyinPro = chunks.some((c) => c.kind === 'hanzi-run');
    const mod = needsPinyinPro ? await loadInternalPinyinPro() : null;
    const customDictCompiled = needsPinyinPro ? compileCustomDict(customDictRef) : EMPTY_COMPILED_DICT;
    const intermediate = [];
    const polyphones = [];
    let nextWordId = 1;
    for (const chunk of chunks) {
        if (chunk.kind === 'pinyin-latin') {
            const wid = nextWordId++;
            const sylCount = chunk.syllables.length;
            const sameLen = Array.from(chunk.text).length === Array.from(chunk.normalized).length;
            for (let sIdx = 0; sIdx < sylCount; sIdx++) {
                const syl = chunk.syllables[sIdx];
                const sylStart = sameLen
                    ? chunk.start + Array.from(chunk.normalized.slice(0, syl.relStart)).length
                    : chunk.start;
                const sylEnd = sameLen
                    ? chunk.start + Array.from(chunk.normalized.slice(0, syl.relEnd)).length
                    : chunk.end;
                intermediate.push({
                    kind: 'hanzi',
                    sourceText: sylCount === 1 ? chunk.text : syl.raw,
                    char: '',
                    charIndex: -1,
                    sourceCharStart: sylStart,
                    sourceCharEnd: sylEnd,
                    initial: syl.initial,
                    final: syl.final,
                    bare: syl.bare,
                    tone: syl.tone,
                    isErhua: syl.isErhua,
                    isValid: true,
                    lockedTone: syl.lockedTone,
                    explicitHalfThird: syl.explicitHalfThird,
                    wordId: wid,
                    posInWord: sIdx,
                    wordLength: sylCount,
                    rawText: sylCount === 1 ? chunk.text : syl.raw
                });
            }
            continue;
        }
        if (chunk.kind !== 'hanzi-run') {
            intermediate.push({
                kind: chunk.kind,
                sourceText: chunk.text,
                char: chunk.text,
                charIndex: -1,
                sourceCharStart: chunk.start,
                sourceCharEnd: chunk.end,
                initial: '',
                final: '',
                bare: '',
                tone: 0,
                isErhua: false,
                isValid: false,
                lockedTone: true,
                explicitHalfThird: false,
                rawText: chunk.text
            });
            continue;
        }
        const pinyinMod = mod;
        const items = chunk.items;
        const runChars = items.map((it) => it.char);
        const runStr = runChars.join('');
        // 1. Single-pass word segmentation + disambiguation (sandhi off; handled by sandhi.ts)
        const segPinyins = [];
        const wordIds = [];
        const posInWords = [];
        const wordLengths = [];
        const hasSegmentApi = typeof pinyinMod.segment === 'function' &&
            pinyinMod.OutputFormat != null &&
            pinyinMod.OutputFormat.AllArray !== undefined;
        let allResult = null;
        if (hasSegmentApi) {
            const segResult = pinyinMod.segment(runStr, {
                format: pinyinMod.OutputFormat.AllArray,
                toneType: 'num',
                toneSandhi: false
            });
            for (const segWord of segResult) {
                const wid = nextWordId++;
                const wLen = segWord.length;
                for (let p = 0; p < wLen; p++) {
                    segPinyins.push(segWord[p].result);
                    wordIds.push(wid);
                    posInWords.push(p);
                    wordLengths.push(wLen);
                }
            }
        }
        // Fallback alignment guard (also handles pinyin-pro < 3.24 lacking segment() / OutputFormat.AllArray)
        if (segPinyins.length < items.length) {
            allResult = pinyinMod.pinyin(runStr, {
                type: 'all',
                toneType: 'num',
                toneSandhi: false,
                v: true
            });
            while (segPinyins.length < items.length) {
                const idx = segPinyins.length;
                segPinyins.push(allResult[idx]?.pinyin || allResult[idx]?.result || items[idx].char);
                wordIds.push(nextWordId++);
                posInWords.push(0);
                wordLengths.push(1);
            }
        }
        // 2. Apply customDict longest-match overrides via first-char indexed buckets
        const customLocked = new Array(items.length).fill(false);
        const customAbsorbed = new Array(items.length).fill(false);
        if (customDictCompiled.size > 0) {
            const byFirstChar = customDictCompiled.byFirstChar;
            let pos = 0;
            while (pos < items.length) {
                const bucket = byFirstChar.get(runChars[pos]);
                let matched = false;
                if (bucket) {
                    for (let bIdx = 0; bIdx < bucket.length; bIdx++) {
                        const entry = bucket[bIdx];
                        const len = entry.chars.length;
                        if (pos + len > items.length)
                            continue;
                        let ok = true;
                        for (let k = 1; k < len; k++) {
                            if (runChars[pos + k] !== entry.chars[k]) {
                                ok = false;
                                break;
                            }
                        }
                        if (ok) {
                            const wid = nextWordId++;
                            if (entry.trailingErhuaMerged) {
                                const sylLen = entry.syllables.length;
                                for (let k = 0; k < sylLen; k++) {
                                    segPinyins[pos + k] = entry.syllables[k];
                                    wordIds[pos + k] = wid;
                                    posInWords[pos + k] = k;
                                    wordLengths[pos + k] = sylLen;
                                    customLocked[pos + k] = true;
                                }
                                customLocked[pos + len - 1] = true;
                                customAbsorbed[pos + len - 1] = true;
                            }
                            else {
                                for (let k = 0; k < len; k++) {
                                    segPinyins[pos + k] = entry.syllables[k];
                                    wordIds[pos + k] = wid;
                                    posInWords[pos + k] = k;
                                    wordLengths[pos + k] = len;
                                    customLocked[pos + k] = true;
                                }
                            }
                            pos += len;
                            matched = true;
                            break;
                        }
                    }
                }
                if (!matched)
                    pos++;
            }
        }
        // 3. Build per-character syllable records + prepare polyphone candidates (emitted after Step 4 erhua merge)
        const polyphoneFormat = config.pinyinFormat === 'toneless' ? 'tone-marks' : config.pinyinFormat;
        const runTokens = [];
        for (let k = 0; k < items.length; k++) {
            const item = items[k];
            if (customAbsorbed[k] && runTokens.length > 0) {
                const prevTok = runTokens[runTokens.length - 1];
                prevTok.sourceText += item.rawText;
                prevTok.rawText += item.rawText;
                prevTok.sourceCharEnd = item.sourceCharEnd;
                continue;
            }
            let chosenRaw = segPinyins[k] ?? allResult?.[k]?.pinyin ?? '';
            let lockedTone = customLocked[k] || Boolean(item.lockDigitTone);
            let explicitHalfThird = false;
            // Apply per-occurrence polyphone override if present and valid
            const userOverride = getPolyphoneOverride(polyphoneOverrides, intervalIndex, item.charIndex);
            if (userOverride) {
                const overrideParsed = parsePinyinSyllable(userOverride);
                if (overrideParsed.isValid) {
                    chosenRaw = userOverride;
                    lockedTone = true;
                }
            }
            const parsed = parsePinyinSyllable(chosenRaw);
            let tone = parsed.tone;
            const bare = parsed.bare;
            // Explicit inline tone suffix (e.g. 妈˥˥) overrides tone & locks against sandhi
            if (item.explicitTone !== undefined) {
                tone = item.explicitTone;
                explicitHalfThird = Boolean(item.explicitHalfThird);
                lockedTone = true;
            }
            // Prepare deduplicated polyphone candidate (skip synthetic verbalized digits, customDict-locked hits, and skipPolyphones)
            let polyphoneCandidate;
            if (!skipPolyphones && !item.fromDigit && !customLocked[k] && item.charIndex >= 0) {
                const rawPoly = allResult !== null
                    ? (allResult[k]?.polyphonic ?? [])
                    : getCachedSingleCharPolyphones(pinyinMod, item.char);
                if (rawPoly.length > 1) {
                    const uniqueKeySet = new Set();
                    const seenFormatted = new Set();
                    const formattedCandidates = [];
                    const addCandidate = (candRaw) => {
                        const cp = parsePinyinSyllable(candRaw);
                        if (!cp.isValid)
                            return;
                        const dedupeKey = `${cp.bare}:${cp.tone}`;
                        if (uniqueKeySet.has(dedupeKey))
                            return;
                        const formatted = formatPinyinSyllable(cp, polyphoneFormat, config.neutralTone.mark);
                        if (!formatted || seenFormatted.has(formatted))
                            return;
                        uniqueKeySet.add(dedupeKey);
                        seenFormatted.add(formatted);
                        formattedCandidates.push(formatted);
                    };
                    const selectedFormatted = formatPinyinSyllable({ bare, tone, isErhua: parsed.isErhua }, polyphoneFormat, config.neutralTone.mark);
                    if (parsed.isValid && selectedFormatted) {
                        uniqueKeySet.add(`${bare}:${tone}`);
                        seenFormatted.add(selectedFormatted);
                        formattedCandidates.push(selectedFormatted);
                    }
                    for (const p of rawPoly) {
                        addCandidate(p);
                    }
                    if (formattedCandidates.length > 1) {
                        const ctxStart = Math.max(0, item.charIndex - 3);
                        const ctxEnd = Math.min(sourceChars.length, item.charIndex + 4);
                        polyphoneCandidate = {
                            intervalIndex,
                            charIndex: item.charIndex,
                            char: item.char,
                            context: sourceChars.slice(ctxStart, ctxEnd).join(''),
                            selectedPinyin: selectedFormatted,
                            candidates: formattedCandidates,
                            timeSec
                        };
                    }
                }
            }
            runTokens.push({
                kind: 'hanzi',
                sourceText: item.rawText,
                char: item.char,
                charIndex: item.charIndex,
                sourceCharStart: item.sourceCharStart,
                sourceCharEnd: item.sourceCharEnd,
                initial: parsed.initial,
                final: parsed.final,
                bare,
                tone,
                isErhua: parsed.isErhua,
                isValid: parsed.isValid,
                lockedTone,
                explicitHalfThird,
                fromDigit: item.fromDigit,
                runCharIndex: k,
                wordId: wordIds[k],
                posInWord: posInWords[k],
                wordLength: wordLengths[k],
                rawText: item.rawText,
                polyphoneCandidate
            });
        }
        // 4. Word-aware erhua merging (花儿 -> huār / xua˞˥˥, while preserving 儿童/儿子/女儿/婴儿/耳儿/1儿)
        let survivingTokens;
        if (config.erhua === 'auto') {
            const merged = [];
            let normRunChars = null;
            for (let k = 0; k < runTokens.length; k++) {
                const cur = runTokens[k];
                const prev = merged.length > 0 ? merged[merged.length - 1] : undefined;
                if (prev &&
                    !prev.isErhua &&
                    !prev.fromDigit &&
                    prev.isValid &&
                    prev.bare !== 'er' &&
                    isErChar(cur.char) &&
                    cur.bare === 'er' &&
                    !cur.lockedTone &&
                    cur.runCharIndex !== undefined) {
                    if (normRunChars === null) {
                        normRunChars = runChars.map(normalizeErChar);
                    }
                    if (shouldMergeErhuaAt(runChars, normRunChars, wordIds, posInWords, wordLengths, cur.runCharIndex)) {
                        prev.isErhua = true;
                        prev.sourceText += cur.sourceText;
                        prev.sourceCharEnd = cur.sourceCharEnd;
                        continue;
                    }
                }
                merged.push(cur);
            }
            survivingTokens = merged;
        }
        else {
            survivingTokens = runTokens;
        }
        for (const tok of survivingTokens) {
            if (tok.polyphoneCandidate) {
                polyphones.push(tok.polyphoneCandidate);
            }
        }
        intermediate.push(...survivingTokens);
    }
    // 5. Apply Mandarin tone sandhi across all tokens (non-Hanzi & invalid Hanzi act as domain breaks)
    const sandhiInputs = intermediate.map((tok) => {
        const isValidSyllable = tok.kind === 'hanzi' && tok.isValid && tok.bare.length > 0;
        return {
            char: tok.char,
            bare: isValidSyllable ? tok.bare : '',
            tone: tok.tone,
            isHanzi: isValidSyllable && tok.char.length > 0,
            isDomainBreak: !isValidSyllable,
            isErhua: tok.isErhua,
            wordId: tok.wordId,
            posInWord: tok.posInWord,
            wordLength: tok.wordLength,
            lockedTone: tok.lockedTone || !isValidSyllable,
            explicitHalfThird: tok.explicitHalfThird
        };
    });
    const sandhiOutputs = applyMandarinSandhi(sandhiInputs, config.sandhi);
    // 6. Format Pinyin & IPA for every token
    const baseIpaOptions = buildIpaOptionsFromConfig(config);
    const rawUnits = [];
    let prevHanziTone;
    for (let i = 0; i < intermediate.length; i++) {
        const tok = intermediate[i];
        const so = sandhiOutputs[i];
        if (tok.kind === 'break') {
            prevHanziTone = undefined;
            continue;
        }
        if (tok.kind === 'hanzi') {
            const parsedForFormat = {
                bare: tok.bare,
                tone: so.tone,
                isErhua: tok.isErhua
            };
            const pinyinOut = tok.isValid && tok.bare
                ? formatPinyinSyllable(parsedForFormat, config.pinyinFormat, config.neutralTone.mark)
                : tok.sourceText;
            // Reuse already-parsed initial/final/isValid directly so zero-initial 'e' + erhua
            // never collides with independent syllable 'er' (e.g. 鹅儿 -> ɤ˞˧˥, not ɑɻ˧˥)
            const parsedFull = {
                raw: tok.bare +
                    (tok.isErhua ? (tok.bare === 'e' ? "'r" : 'r') : '') +
                    String(so.tone),
                initial: tok.initial,
                final: tok.final,
                bare: tok.bare,
                tone: so.tone,
                isErhua: tok.isErhua,
                isValid: tok.isValid
            };
            const ipaOut = parsedFull.isValid
                ? pinyinSyllableToIpa(parsedFull, {
                    ...baseIpaOptions,
                    isHalfThird: so.isHalfThird,
                    prevTone: prevHanziTone
                })
                : tok.sourceText;
            prevHanziTone = tok.isValid ? so.tone : undefined;
            rawUnits.push({
                kind: 'hanzi',
                sourceText: tok.sourceText,
                pinyin: pinyinOut,
                ipa: ipaOut,
                tone: so.tone,
                isHalfThird: so.isHalfThird,
                isErhua: tok.isErhua,
                durationWeight: so.tone === 0 ? 0.72 : tok.isErhua ? 1.15 : 1.0,
                acousticClass: 'syllable',
                sourceCharStart: tok.sourceCharStart,
                sourceCharEnd: tok.sourceCharEnd
            });
        }
        else if (tok.kind === 'latin') {
            prevHanziTone = undefined;
            rawUnits.push({
                kind: 'latin',
                sourceText: tok.sourceText,
                pinyin: tok.sourceText,
                ipa: config.latinInIpa === 'keep' ? tok.sourceText : '',
                durationWeight: Math.max(0.8, Math.min(2.2, tok.sourceText.length * 0.45)),
                acousticClass: 'syllable',
                sourceCharStart: tok.sourceCharStart,
                sourceCharEnd: tok.sourceCharEnd
            });
        }
        else if (tok.kind === 'digit' || tok.kind === 'silence' || tok.kind === 'other') {
            prevHanziTone = undefined;
            rawUnits.push({
                kind: tok.kind,
                sourceText: tok.sourceText,
                pinyin: tok.sourceText,
                ipa: tok.sourceText,
                durationWeight: 0.9,
                acousticClass: 'other',
                sourceCharStart: tok.sourceCharStart,
                sourceCharEnd: tok.sourceCharEnd
            });
        }
        else if (tok.kind === 'punctuation') {
            prevHanziTone = undefined;
            rawUnits.push({
                kind: 'punctuation',
                sourceText: tok.sourceText,
                pinyin: tok.sourceText,
                ipa: tok.sourceText,
                durationWeight: 0.35,
                acousticClass: 'other',
                sourceCharStart: tok.sourceCharStart,
                sourceCharEnd: tok.sourceCharEnd
            });
        }
    }
    // 7. Apply punctuationMode ('ignore' | 'attach-prev' | 'keep')
    const finalUnits = applyPunctuationModeToUnits(rawUnits, config.punctuationMode);
    const pinyinParts = finalUnits.map((u) => u.pinyin).filter((s) => s.length > 0);
    const ipaParts = finalUnits.map((u) => u.ipa).filter((s) => s.length > 0);
    return {
        sourceText,
        pinyinText: pinyinParts.join(' '),
        ipaText: ipaParts.join(' '),
        syllables: finalUnits,
        polyphones
    };
}
/**
 * Extract context-disambiguated polyphone candidates from Mandarin Hanzi text.
 */
export async function extractPolyphones(sourceText, configOrOptions, extraOptions) {
    const result = await convertMandarinText(sourceText, configOrOptions, extraOptions);
    return result.polyphones;
}
/**
 * High-level convenience helper returning the converted IPA string for Hanzi / mixed text.
 */
export async function mandarinToIpa(sourceText, overrides) {
    const result = await convertMandarinText(sourceText, overrides, { skipPolyphones: true });
    return result.ipaText;
}
/**
 * High-level convenience helper returning the sandhi-resolved Pinyin string for Hanzi / mixed text.
 */
export async function mandarinToPinyin(sourceText, overrides) {
    const result = await convertMandarinText(sourceText, overrides, { skipPolyphones: true });
    return result.pinyinText;
}
