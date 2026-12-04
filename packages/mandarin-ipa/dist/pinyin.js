import { buildIpaOptionsFromConfig, countPinyinToneDiacritics, formatIpaTone, formatPinyinSyllable, parsePinyinSyllable, pinyinSyllableToIpa } from './ipaRules.js';
import { applyMandarinSandhi } from './sandhi.js';
import { createDefaultMandarinConfig, DEFAULT_MANDARIN_CONFIG, getPresetIpaGranular } from './types.js';
export { applyMandarinSandhi, buildIpaOptionsFromConfig, countPinyinToneDiacritics, createDefaultMandarinConfig, DEFAULT_MANDARIN_CONFIG, formatIpaTone, formatPinyinSyllable, getPresetIpaGranular, parsePinyinSyllable, pinyinSyllableToIpa };
// ---------------------------------------------------------------------------
// Shared Silence & Punctuation Utilities (Zero External Dependencies)
// ---------------------------------------------------------------------------
const WHOLE_SILENCE_TAG_RE = /^(?:sil|sp|pau|nsn|unk|<sil>|<sp>|<pau>|<unk>|<nsn>|\[sil\]|\[sp\]|\[pau\]|\[sigh\]|\[breath\]|\[noise\]|\[cough\]|\[laugh\]|\[pause\]|#|_|\.{2,})$/i;
const INLINE_SILENCE_TAG_RE = /^(?:<(?:sil|sp|pau|unk|nsn)>|\[(?:sil|sp|pau|sigh|breath|noise|cough|laugh|pause)\])/i;
const PUNCT_RE = /^\p{P}$/u;
const OPENING_PUNCT_RE = /^[“‘（《【「『〈〔〖〘〚([{<«‹]$/u;
const COMBINING_MARK_RE = /^\p{Mn}$/u;
const LETTER_BASE_RE = /^\p{L}$/u;
const CHAO_TONE_CHAR_RE = /^[˥˦˧˨˩]$/u;
const PINYIN_LETTER_RE = /^[A-Za-züÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜêếềńňǹḿĀÁǍÀŌÓǑÒĒÉĚÈĪÍǏÌŪÚǓÙǕǗǙǛÊẾỀŃŇǸḾ]$/u;
const PINYIN_VOWEL_RE = /^[aeiouüêAEIOUÜÊāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜếềĀÁǍÀŌÓǑÒĒÉĚÈĪÍǏÌŪÚǓÙǕǗǙǛẾỀ]$/u;
const PINYIN_LEFT_QUOTE_NEXT_RE = /^[aoeêrAOEÊRāáǎàōóǒòēéěèếềĀÁǍÀŌÓǑÒĒÉĚÈẾỀ]$/u;
const PINYIN_TOKEN_CHAR_RE = /^[A-Za-züÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜêếềńňǹḿĀÁǍÀŌÓǑÒĒÉĚÈĪÍǏÌŪÚǓÙǕǗǙǛÊẾỀŃŇǸḾ0-9:'\u0300\u0301\u0302\u0304\u0308\u030c˥˦˧˨˩-]$/u;
const BREVE_TO_CARON = {
    ă: 'ǎ', ĕ: 'ě', ĭ: 'ǐ', ŏ: 'ǒ', ŭ: 'ǔ',
    Ă: 'Ǎ', Ĕ: 'Ě', Ĭ: 'Ǐ', Ŏ: 'Ǒ', Ŭ: 'Ǔ'
};
export function isWholeSilenceTag(text) {
    if (typeof text !== 'string')
        return true;
    const trimmed = text.trim();
    return trimmed.length === 0 || WHOLE_SILENCE_TAG_RE.test(trimmed);
}
function attachTrailingPunctToUnit(out, punctSrc, punctPinyin, punctIpa, punctEnd) {
    const last = out[out.length - 1];
    last.sourceText += punctSrc;
    if (last.pinyin)
        last.pinyin += punctPinyin;
    if (last.ipa) {
        last.ipa += punctIpa;
    }
    else if (punctIpa) {
        // Attach IPA punctuation to the nearest preceding unit with non-empty IPA
        // so punctuation after latinInIpa:'skip' tokens is never silently dropped.
        let ipaTarget;
        for (let k = out.length - 2; k >= 0; k--) {
            if (out[k].ipa) {
                ipaTarget = out[k];
                break;
            }
        }
        if (ipaTarget) {
            ipaTarget.ipa += punctIpa;
        }
        else {
            last.ipa = punctIpa;
        }
    }
    if (punctEnd !== undefined) {
        last.sourceCharEnd =
            last.sourceCharEnd !== undefined ? Math.max(last.sourceCharEnd, punctEnd) : punctEnd;
    }
}
export function applyPunctuationModeToUnits(units, mode) {
    if (mode === 'keep') {
        return units.map((u) => ({ ...u }));
    }
    if (mode === 'ignore') {
        return units.filter((u) => u.kind !== 'punctuation').map((u) => ({ ...u }));
    }
    // 'attach-prev'
    const out = [];
    const pendingLeading = [];
    for (const unit of units) {
        if (unit.kind === 'punctuation') {
            const isOpening = OPENING_PUNCT_RE.test(unit.sourceText);
            if (out.length === 0 || isOpening || pendingLeading.length > 0) {
                pendingLeading.push(unit);
            }
            else {
                attachTrailingPunctToUnit(out, unit.sourceText, unit.pinyin, unit.ipa, unit.sourceCharEnd);
            }
        }
        else {
            const cloned = { ...unit };
            if (pendingLeading.length > 0) {
                const leadSrc = pendingLeading.map((p) => p.sourceText).join('');
                const leadPinyin = pendingLeading.map((p) => p.pinyin).join('');
                const leadIpa = pendingLeading.map((p) => p.ipa).join('');
                const leadStart = pendingLeading[0].sourceCharStart;
                cloned.sourceText = leadSrc + cloned.sourceText;
                if (cloned.pinyin)
                    cloned.pinyin = leadPinyin + cloned.pinyin;
                if (cloned.ipa) {
                    cloned.ipa = leadIpa + cloned.ipa;
                }
                else if (leadIpa) {
                    cloned.ipa = leadIpa;
                }
                if (leadStart !== undefined) {
                    cloned.sourceCharStart =
                        cloned.sourceCharStart !== undefined
                            ? Math.min(leadStart, cloned.sourceCharStart)
                            : leadStart;
                }
                pendingLeading.length = 0;
            }
            out.push(cloned);
        }
    }
    if (pendingLeading.length > 0) {
        const remSrc = pendingLeading.map((p) => p.sourceText).join('');
        const remPinyin = pendingLeading.map((p) => p.pinyin).join('');
        const remIpa = pendingLeading.map((p) => p.ipa).join('');
        const first = pendingLeading[0];
        const last = pendingLeading[pendingLeading.length - 1];
        if (out.length > 0) {
            attachTrailingPunctToUnit(out, remSrc, remPinyin, remIpa, last.sourceCharEnd);
        }
        else {
            out.push({
                ...first,
                sourceText: remSrc,
                pinyin: remPinyin,
                ipa: remIpa,
                sourceCharStart: first.sourceCharStart,
                sourceCharEnd: last.sourceCharEnd
            });
        }
    }
    return out;
}
export function parseExplicitChaoTone(str) {
    switch (str) {
        case '˥˥':
        case '˥':
            return { tone: 1, isHalfThird: false };
        case '˧˥':
        case '˨˥':
            return { tone: 2, isHalfThird: false };
        case '˨˩˦':
        case '˨˩˧':
            return { tone: 3, isHalfThird: false };
        case '˨˩':
        case '˩˩':
            return { tone: 3, isHalfThird: true };
        case '˥˩':
        case '˥˨':
        case '˦˩':
            return { tone: 4, isHalfThird: false };
        default:
            return null;
    }
}
export function parseExplicitMultiDigitChao(str) {
    switch (str) {
        case '55':
            return { tone: 1, isHalfThird: false };
        case '35':
            return { tone: 2, isHalfThird: false };
        case '214':
            return { tone: 3, isHalfThird: false };
        case '21':
            return { tone: 3, isHalfThird: true };
        case '51':
            return { tone: 4, isHalfThird: false };
        default:
            return null;
    }
}
function normalizeFullwidthAscii(ch) {
    const code = ch.charCodeAt(0);
    if ((code >= 0xff21 && code <= 0xff3a) || // Ａ-Ｚ
        (code >= 0xff41 && code <= 0xff5a) || // ａ-ｚ
        (code >= 0xff10 && code <= 0xff19) // ０-９
    ) {
        return String.fromCharCode(code - 0xfee0);
    }
    return ch;
}
function buildNormalizedCharStream(input) {
    const origChars = Array.from(input);
    const normChars = [];
    const origStarts = [];
    const origEnds = [];
    let k = 0;
    while (k < origChars.length) {
        const base = normalizeFullwidthAscii(origChars[k]);
        if (LETTER_BASE_RE.test(base) &&
            k + 1 < origChars.length &&
            COMBINING_MARK_RE.test(origChars[k + 1])) {
            let end = k + 1;
            while (end < origChars.length && COMBINING_MARK_RE.test(origChars[end])) {
                end++;
            }
            const marks = origChars.slice(k + 1, end);
            // Canonicalize reversed diaeresis + tone order on u/U (e.g. u\u0304\u0308 -> u\u0308\u0304 -> ǖ)
            if ((base === 'u' || base === 'U') && marks.includes('\u0308')) {
                const diaeresisFirst = [];
                const restMarks = [];
                for (const m of marks) {
                    if (m === '\u0308')
                        diaeresisFirst.push(m);
                    else
                        restMarks.push(m);
                }
                marks.splice(0, marks.length, ...diaeresisFirst, ...restMarks);
            }
            // Normalize combining breve (\u0306) to caron (\u030c) on Pinyin vowels
            if (/^[aeiouvAEIOUVüÜ]$/.test(base)) {
                for (let m = 0; m < marks.length; m++) {
                    if (marks[m] === '\u0306')
                        marks[m] = '\u030c';
                }
            }
            const composed = (base + marks.join('')).normalize('NFC');
            const composedChars = Array.from(composed).map((c) => BREVE_TO_CARON[c] ?? c);
            const rawSpan = end - k;
            if (composedChars.length === 1) {
                normChars.push(composedChars[0]);
                origStarts.push(k);
                origEnds.push(end);
            }
            else if (composedChars.length === rawSpan) {
                for (let t = 0; t < composedChars.length; t++) {
                    normChars.push(composedChars[t]);
                    origStarts.push(k + t);
                    origEnds.push(k + t + 1);
                }
            }
            else {
                for (let t = 0; t < composedChars.length; t++) {
                    normChars.push(composedChars[t]);
                    origStarts.push(t === 0 ? k : k + (rawSpan - (composedChars.length - t)));
                    origEnds.push(t === composedChars.length - 1 ? end : k + (rawSpan - (composedChars.length - 1 - t)));
                }
            }
            k = end;
        }
        else {
            const norm = BREVE_TO_CARON[base] ?? base;
            normChars.push(norm);
            origStarts.push(k);
            origEnds.push(k + 1);
            k++;
        }
    }
    // Contextual curly-apostrophe normalization: map internal ’ (and ‘ before a/o/e/ê/r) to ASCII '
    // while leaving opening/closing quotation marks (‘nǐ hǎo’) intact as punctuation.
    for (let idx = 1; idx < normChars.length - 1; idx++) {
        const ch = normChars[idx];
        if (ch !== '\u2019' && ch !== '\u2018')
            continue;
        const prev = normChars[idx - 1];
        const next = normChars[idx + 1];
        const prevIsPinyinBody = PINYIN_LETTER_RE.test(prev) || COMBINING_MARK_RE.test(prev) || /^[0-5]$/.test(prev);
        if (!prevIsPinyinBody)
            continue;
        if (ch === '\u2019' && PINYIN_LETTER_RE.test(next)) {
            normChars[idx] = "'";
        }
        else if (ch === '\u2018' && PINYIN_LEFT_QUOTE_NEXT_RE.test(next)) {
            normChars[idx] = "'";
        }
    }
    return { origChars, normChars, origStarts, origEnds };
}
function isUmlautColonAt(chars, tokenStart, colonIdx) {
    if (colonIdx < tokenStart + 2)
        return false;
    const prev = chars[colonIdx - 1];
    if (prev !== 'u' && prev !== 'U')
        return false;
    const beforeU = chars[colonIdx - 2].toLowerCase();
    return (beforeU === 'n' ||
        beforeU === 'l' ||
        beforeU === 'j' ||
        beforeU === 'q' ||
        beforeU === 'x' ||
        beforeU === 'y');
}
const AOE_ZERO_FINALS = new Set([
    'a', 'o', 'e', 'ê', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'er'
]);
const INTERJECTION_BARES = new Set(['m', 'n', 'ng', 'hm', 'hng', 'ê']);
// Linear, non-backtracking regexes for explicit Chao tone letters and 5-level multi-digit Chao numbers
// (supports both tone-after-erhua like "zhuang'r214" / "huar˥˥" and tone-before-erhua like "hua˥˥r" / "hua214r").
const CHAO_SYLLABLE_RE = /^([^˥˦˧˨˩]+)([˥˦˧˨˩]+)('?[rR])?$/u;
const MULTI_NUM_CHAO_RE = /^([A-Za-züÜāáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜêếềńňǹḿĀÁǍÀŌÓǑÒĒÉĚÈĪÍǏÌŪÚǓÙǕǗǙǛÊẾỀŃŇǸḾ:'\u0300\u0301\u0302\u0304\u0308\u030c]+)(214|55|35|21|51)('?[rR])?$/u;
function tryParseSinglePinyinPiece(raw) {
    const s = raw.trim();
    if (!s || s.length > 20)
        return null;
    const diacriticCount = countPinyinToneDiacritics(s);
    if (diacriticCount > 1)
        return null;
    // 1. Explicit Chao tone letters (e.g. ma˥˥, wo˨˩, hua˥˥r, e˧˥'r)
    const chaoMatch = CHAO_SYLLABLE_RE.exec(s);
    if (chaoMatch) {
        const [, body, chaoStr, trailingR] = chaoMatch;
        const chao = parseExplicitChaoTone(chaoStr);
        if (!chao || /[0-9]/.test(body))
            return null;
        const sylToParse = trailingR ? body + trailingR : body;
        const base = parsePinyinSyllable(sylToParse);
        if (!base.isValid)
            return null;
        if (diacriticCount > 0 && base.tone !== chao.tone)
            return null;
        return {
            raw: s,
            bare: base.bare,
            initial: base.initial,
            final: base.final,
            tone: chao.tone,
            isErhua: base.isErhua,
            lockedTone: true,
            explicitHalfThird: chao.isHalfThird,
            hasToneMark: true
        };
    }
    // 2. Explicit 5-level multi-digit Chao numbers (55, 35, 214, 21, 51), before or after erhua r/'r
    const multiNumMatch = MULTI_NUM_CHAO_RE.exec(s);
    if (multiNumMatch) {
        const [, body, chaoDigits, trailingR] = multiNumMatch;
        const chao = parseExplicitMultiDigitChao(chaoDigits);
        if (!chao || /[0-9]/.test(body))
            return null;
        const sylToParse = trailingR ? body + trailingR : body;
        const base = parsePinyinSyllable(sylToParse);
        if (!base.isValid)
            return null;
        if (diacriticCount > 0 && base.tone !== chao.tone)
            return null;
        return {
            raw: s,
            bare: base.bare,
            initial: base.initial,
            final: base.final,
            tone: chao.tone,
            isErhua: base.isErhua,
            lockedTone: true,
            explicitHalfThird: chao.isHalfThird,
            hasToneMark: true
        };
    }
    // 3. Reject digits appearing in the middle of a syllable (except trailing [0-5], [0-5]r, [0-5]'r)
    const trailingDigitMatch = /([0-5])('?[rR])?$/.exec(s);
    const withoutValidTrailingDigit = trailingDigitMatch
        ? s.slice(0, trailingDigitMatch.index)
        : s;
    if (/[0-9]/.test(withoutValidTrailingDigit)) {
        return null;
    }
    // Reject conflicting diacritic + numeric tone (e.g. mā2, mā0, mā5)
    if (trailingDigitMatch && diacriticCount > 0) {
        const d = Number(trailingDigitMatch[1]);
        const numTone = (d >= 1 && d <= 4 ? d : 0);
        const diacriticBase = parsePinyinSyllable(withoutValidTrailingDigit);
        if (!diacriticBase.isValid || diacriticBase.tone !== numTone) {
            return null;
        }
    }
    const parsed = parsePinyinSyllable(s);
    if (!parsed.isValid)
        return null;
    return {
        raw: s,
        bare: parsed.bare,
        initial: parsed.initial,
        final: parsed.final,
        tone: parsed.tone,
        isErhua: parsed.isErhua,
        lockedTone: false,
        explicitHalfThird: false,
        hasToneMark: diacriticCount > 0 || Boolean(trailingDigitMatch)
    };
}
function segmentPinyinPiece(piece) {
    const n = piece.length;
    if (n === 0)
        return null;
    const single = tryParseSinglePinyinPiece(piece);
    if (single)
        return [{ syl: single, start: 0, end: n }];
    if (n < 2)
        return null;
    const dp = new Array(n + 1).fill(null);
    dp[0] = { cost: 0, tieScore: 0, prev: -1, syl: null, start: 0, end: 0 };
    for (let p = 0; p < n; p++) {
        const cur = dp[p];
        if (!cur)
            continue;
        const maxEnd = Math.min(n, p + 14);
        for (let q = maxEnd; q > p; q--) {
            const slice = piece.slice(p, q);
            if (slice.startsWith("'") || slice.endsWith("'"))
                continue;
            const syl = tryParseSinglePinyinPiece(slice);
            if (!syl)
                continue;
            // Prevent untoned bare interjections (m, n, ng, hm, hng, ê) from matching inside
            // multi-syllable connected Latin words (e.g. "am", "ham", "him") so English stays latin.
            if (INTERJECTION_BARES.has(syl.bare) && !syl.hasToneMark) {
                continue;
            }
            // Base cost = 10 per syllable (strongly favors minimal syllable count / maximal onset+rime),
            // +2 if a mid-word syllable uses erhua before the end of the connected word,
            // +3 if a non-initial syllable starts with zero-initial a/o/e without an apostrophe.
            let stepCost = 10;
            if (syl.isErhua && q < n)
                stepCost += 2;
            if (p > 0 && syl.initial === '' && AOE_ZERO_FINALS.has(syl.final))
                stepCost += 3;
            if (INTERJECTION_BARES.has(syl.bare))
                stepCost += 6;
            // Tie-breaker (lower is better): prefer fewer zero-initial splits and prefer coda-keeping (-n/-ng).
            const stepTie = (p > 0 && syl.initial === '' && AOE_ZERO_FINALS.has(syl.final) ? 4 : 0) +
                (syl.final.endsWith('n') || syl.final.endsWith('ng') ? 0 : 1);
            const nextCost = cur.cost + stepCost;
            const nextTie = cur.tieScore + stepTie;
            const existing = dp[q];
            if (!existing ||
                nextCost < existing.cost ||
                (nextCost === existing.cost && nextTie <= existing.tieScore)) {
                dp[q] = {
                    cost: nextCost,
                    tieScore: nextTie,
                    prev: p,
                    syl,
                    start: p,
                    end: q
                };
            }
        }
    }
    if (!dp[n])
        return null;
    const result = [];
    let cursor = n;
    while (cursor > 0) {
        const node = dp[cursor];
        if (!node || !node.syl)
            return null;
        result.push({ syl: node.syl, start: node.start, end: node.end });
        cursor = node.prev;
    }
    result.reverse();
    return result;
}
function splitPinyinWordPieces(chars) {
    const n = chars.length;
    const pieces = [];
    let pieceStart = 0;
    for (let k = 0; k < n; k++) {
        const ch = chars[k];
        let isSeparator = false;
        if (ch === '-') {
            isSeparator = true;
        }
        else if (ch === "'") {
            // Keep erhua "'r" intact when NOT followed by a vowel (handles "é'r-men", "yi1dian3'rde",
            // "zhuang'r214ma1", "é'r") while splitting syllable-initial r- (e.g. "gè'rén").
            const isErhuaApostrophe = k > pieceStart &&
                k + 1 < n &&
                (chars[k + 1] === 'r' || chars[k + 1] === 'R') &&
                (k + 2 >= n || !PINYIN_VOWEL_RE.test(chars[k + 2]));
            isSeparator = !isErhuaApostrophe;
        }
        if (isSeparator) {
            if (k > pieceStart) {
                pieces.push({ start: pieceStart, end: k });
            }
            pieceStart = k + 1;
        }
    }
    if (n > pieceStart) {
        pieces.push({ start: pieceStart, end: n });
    }
    return pieces;
}
function parsePinyinWordToken(wordNormChars) {
    if (wordNormChars.length === 0)
        return null;
    const pieces = splitPinyinWordPieces(wordNormChars);
    if (pieces.length === 0)
        return null;
    // Fast path: single unsplit piece that directly parses as one valid syllable (e.g. "é'r", "e2'r", "huār")
    if (pieces.length === 1 && pieces[0].start === 0 && pieces[0].end === wordNormChars.length) {
        const direct = tryParseSinglePinyinPiece(wordNormChars.join(''));
        if (direct)
            return [{ syl: direct, start: 0, end: wordNormChars.length }];
    }
    const collected = [];
    for (const span of pieces) {
        const pieceStr = wordNormChars.slice(span.start, span.end).join('');
        const segs = segmentPinyinPiece(pieceStr);
        if (!segs)
            return null;
        for (const seg of segs) {
            collected.push({
                syl: seg.syl,
                start: span.start + seg.start,
                end: span.start + seg.end
            });
        }
    }
    return collected.length > 0 ? collected : null;
}
/**
 * Zero-dependency multi-syllable Pinyin phrase/sentence converter.
 * Parses space-, apostrophe-, or connected multi-syllable Pinyin strings,
 * runs prosodic tone sandhi (`applyMandarinSandhi`), and formats both Pinyin and IPA.
 */
export function convertPinyinSequence(pinyinText, overrides) {
    const rawInput = typeof pinyinText === 'string' ? pinyinText : '';
    const config = createDefaultMandarinConfig(overrides);
    const trimmed = rawInput.trim();
    if (!trimmed) {
        return {
            sourceText: rawInput,
            pinyinText: '',
            ipaText: '',
            syllables: []
        };
    }
    if (WHOLE_SILENCE_TAG_RE.test(trimmed)) {
        const trimmedIdx = rawInput.indexOf(trimmed);
        const leadingCpLen = Array.from(rawInput.slice(0, trimmedIdx)).length;
        const trimmedCpLen = Array.from(trimmed).length;
        return {
            sourceText: rawInput,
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
                    sourceCharStart: leadingCpLen,
                    sourceCharEnd: leadingCpLen + trimmedCpLen
                }
            ]
        };
    }
    const { origChars, normChars, origStarts, origEnds } = buildNormalizedCharStream(rawInput);
    const normLen = normChars.length;
    const intermediate = [];
    let nextWordId = 1;
    let i = 0;
    while (i < normLen) {
        const ch = normChars[i];
        // Whitespace: single space separates Pinyin words; newline/tab/multi-space emits prosodic domain break
        if (/^\s+$/.test(ch)) {
            const wsStart = i;
            while (i < normLen && /^\s+$/.test(normChars[i]))
                i++;
            const origStart = origStarts[wsStart];
            const origEnd = origEnds[i - 1];
            const ws = origChars.slice(origStart, origEnd).join('');
            if (ws.includes('\n') || ws.includes('\r') || ws.includes('\t') || ws.length >= 2) {
                intermediate.push({
                    kind: 'break',
                    sourceText: ws,
                    sourceCharStart: origStart,
                    sourceCharEnd: origEnd,
                    initial: '',
                    final: '',
                    bare: '',
                    tone: 0,
                    isErhua: false,
                    lockedTone: true,
                    explicitHalfThird: false
                });
            }
            continue;
        }
        // Inline silence tags (<sil>, <pau>, [sigh], etc.) — bounded 16-char slice avoids O(N²)
        if (ch === '<' || ch === '[') {
            const rest = normChars.slice(i, i + 16).join('');
            const tagMatch = INLINE_SILENCE_TAG_RE.exec(rest);
            if (tagMatch) {
                const tagLen = tagMatch[0].length;
                const origStart = origStarts[i];
                const origEnd = origEnds[i + tagLen - 1];
                intermediate.push({
                    kind: 'silence',
                    sourceText: origChars.slice(origStart, origEnd).join(''),
                    sourceCharStart: origStart,
                    sourceCharEnd: origEnd,
                    initial: '',
                    final: '',
                    bare: '',
                    tone: 0,
                    isErhua: false,
                    lockedTone: true,
                    explicitHalfThird: false
                });
                i += tagLen;
                continue;
            }
        }
        // Pure numeric token
        if (/^[0-9]$/.test(ch)) {
            const start = i;
            let j = i;
            while (j < normLen &&
                (/^[0-9]$/.test(normChars[j]) ||
                    (normChars[j] === '.' && j + 1 < normLen && /^[0-9]$/.test(normChars[j + 1])))) {
                j++;
            }
            const origStart = origStarts[start];
            const origEnd = origEnds[j - 1];
            const numStr = normChars.slice(start, j).join('');
            intermediate.push({
                kind: 'digit',
                sourceText: numStr,
                sourceCharStart: origStart,
                sourceCharEnd: origEnd,
                initial: '',
                final: '',
                bare: '',
                tone: 0,
                isErhua: false,
                lockedTone: true,
                explicitHalfThird: false
            });
            i = j;
            continue;
        }
        // Pinyin word or Latin token (must start with a letter; lone Chao tones & combining marks fall through to 'other')
        if (PINYIN_LETTER_RE.test(ch)) {
            const start = i;
            let j = i + 1;
            while (j < normLen) {
                const nextCh = normChars[j];
                if (nextCh === ':') {
                    if (!isUmlautColonAt(normChars, start, j))
                        break;
                    j++;
                    continue;
                }
                if (nextCh === '-') {
                    // Do not swallow double-hyphen "--" so it breaks prosodic domains as punctuation
                    if (j + 1 < normLen && normChars[j + 1] === '-')
                        break;
                    j++;
                    continue;
                }
                if (!PINYIN_TOKEN_CHAR_RE.test(nextCh))
                    break;
                j++;
            }
            while (j > start + 1) {
                const lastCh = normChars[j - 1];
                if (lastCh === "'" || lastCh === '-') {
                    j--;
                }
                else if (lastCh === ':' && !isUmlautColonAt(normChars, start, j - 1)) {
                    j--;
                }
                else {
                    break;
                }
            }
            let wordSlice = normChars.slice(start, j);
            let parsedSyllables = parsePinyinWordToken(wordSlice);
            // Handle hyphenated Pinyin+digit like "nǐ-123" by splitting at the hyphen when prefix is valid Pinyin
            if (!parsedSyllables) {
                for (let h = 1; h < wordSlice.length - 1; h++) {
                    if (wordSlice[h] === '-' && /^[0-9]$/.test(wordSlice[h + 1])) {
                        const prefixParsed = parsePinyinWordToken(wordSlice.slice(0, h));
                        if (prefixParsed && prefixParsed.length > 0) {
                            j = start + h;
                            wordSlice = wordSlice.slice(0, h);
                            parsedSyllables = prefixParsed;
                        }
                        break;
                    }
                }
            }
            if (parsedSyllables && parsedSyllables.length > 0) {
                const wid = nextWordId++;
                const wLen = parsedSyllables.length;
                for (let p = 0; p < wLen; p++) {
                    const seg = parsedSyllables[p];
                    const ps = seg.syl;
                    const sylOrigStart = origStarts[start + seg.start];
                    const sylOrigEnd = origEnds[start + seg.end - 1];
                    intermediate.push({
                        kind: 'hanzi',
                        sourceText: origChars.slice(sylOrigStart, sylOrigEnd).join(''),
                        sourceCharStart: sylOrigStart,
                        sourceCharEnd: sylOrigEnd,
                        initial: ps.initial,
                        final: ps.final,
                        bare: ps.bare,
                        tone: ps.tone,
                        isErhua: ps.isErhua,
                        lockedTone: ps.lockedTone,
                        explicitHalfThird: ps.explicitHalfThird,
                        wordId: wid,
                        posInWord: p,
                        wordLength: wLen
                    });
                }
            }
            else {
                const origStart = origStarts[start];
                const origEnd = origEnds[j - 1];
                intermediate.push({
                    kind: 'latin',
                    sourceText: origChars.slice(origStart, origEnd).join(''),
                    sourceCharStart: origStart,
                    sourceCharEnd: origEnd,
                    initial: '',
                    final: '',
                    bare: '',
                    tone: 0,
                    isErhua: false,
                    lockedTone: true,
                    explicitHalfThird: false
                });
            }
            i = j;
            continue;
        }
        // Punctuation
        if (PUNCT_RE.test(ch)) {
            const origStart = origStarts[i];
            const origEnd = origEnds[i];
            intermediate.push({
                kind: 'punctuation',
                sourceText: origChars.slice(origStart, origEnd).join(''),
                sourceCharStart: origStart,
                sourceCharEnd: origEnd,
                initial: '',
                final: '',
                bare: '',
                tone: 0,
                isErhua: false,
                lockedTone: true,
                explicitHalfThird: false
            });
            i++;
            continue;
        }
        // Lone Chao tone letter sequences (e.g. '˥˥') -> kind: 'other'
        if (CHAO_TONE_CHAR_RE.test(ch)) {
            const start = i;
            let j = i + 1;
            while (j < normLen && CHAO_TONE_CHAR_RE.test(normChars[j]))
                j++;
            const origStart = origStarts[start];
            const origEnd = origEnds[j - 1];
            intermediate.push({
                kind: 'other',
                sourceText: origChars.slice(origStart, origEnd).join(''),
                sourceCharStart: origStart,
                sourceCharEnd: origEnd,
                initial: '',
                final: '',
                bare: '',
                tone: 0,
                isErhua: false,
                lockedTone: true,
                explicitHalfThird: false
            });
            i = j;
            continue;
        }
        // Other character (including lone combining marks)
        const origStart = origStarts[i];
        const origEnd = origEnds[i];
        intermediate.push({
            kind: 'other',
            sourceText: origChars.slice(origStart, origEnd).join(''),
            sourceCharStart: origStart,
            sourceCharEnd: origEnd,
            initial: '',
            final: '',
            bare: '',
            tone: 0,
            isErhua: false,
            lockedTone: true,
            explicitHalfThird: false
        });
        i++;
    }
    const sandhiInputs = intermediate.map((tok) => ({
        char: '',
        bare: tok.bare,
        tone: tok.tone,
        isHanzi: false,
        isErhua: tok.isErhua,
        isDomainBreak: tok.kind !== 'hanzi',
        wordId: tok.wordId,
        posInWord: tok.posInWord,
        wordLength: tok.wordLength,
        lockedTone: tok.lockedTone,
        explicitHalfThird: tok.explicitHalfThird
    }));
    const sandhiOutputs = applyMandarinSandhi(sandhiInputs, config.sandhi);
    const baseIpaOptions = buildIpaOptionsFromConfig(config);
    const rawUnits = [];
    let prevTone;
    for (let idx = 0; idx < intermediate.length; idx++) {
        const tok = intermediate[idx];
        const so = sandhiOutputs[idx];
        if (tok.kind === 'break') {
            prevTone = undefined;
            continue;
        }
        if (tok.kind === 'hanzi') {
            const pinyinOut = formatPinyinSyllable({ bare: tok.bare, tone: so.tone, isErhua: tok.isErhua }, config.pinyinFormat, config.neutralTone.mark);
            const parsedFull = {
                raw: tok.bare +
                    (tok.isErhua ? (tok.bare === 'e' ? "'r" : 'r') : '') +
                    String(so.tone),
                initial: tok.initial,
                final: tok.final,
                bare: tok.bare,
                tone: so.tone,
                isErhua: tok.isErhua,
                isValid: true
            };
            const ipaOut = pinyinSyllableToIpa(parsedFull, {
                ...baseIpaOptions,
                isHalfThird: so.isHalfThird,
                prevTone
            });
            prevTone = so.tone;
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
            prevTone = undefined;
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
            prevTone = undefined;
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
            prevTone = undefined;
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
    const finalUnits = applyPunctuationModeToUnits(rawUnits, config.punctuationMode);
    const pinyinParts = finalUnits.map((u) => u.pinyin).filter((s) => s.length > 0);
    const ipaParts = finalUnits.map((u) => u.ipa).filter((s) => s.length > 0);
    return {
        sourceText: rawInput,
        pinyinText: pinyinParts.join(' '),
        ipaText: ipaParts.join(' '),
        syllables: finalUnits
    };
}
/**
 * Convenience zero-dependency helper returning only the converted IPA string for a Pinyin sequence.
 */
export function pinyinToIpa(pinyinText, overrides) {
    return convertPinyinSequence(pinyinText, overrides).ipaText;
}
