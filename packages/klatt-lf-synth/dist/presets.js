/**
 * klatt-lf-synth — Opt-In Teaching Presets & Segmentation Practice Quiz Banks (`/presets`)
 *
 * Keeps curated minimal-pair demonstrations and L1/L2/L3 practice quizzes cleanly
 * decoupled from the core DSP & frontend trajectory bundles.
 */
import { parsePinyinSequence } from './frontends/mandarin/parser.js';
import { parseEnglishSequence } from './frontends/english/parser.js';
const PRESET_LANG_ALIASES = {
    zh: 'zh',
    'zh-cn': 'zh',
    'zh-hans': 'zh',
    'zh-hant': 'zh',
    cmn: 'zh',
    chinese: 'zh',
    mandarin: 'zh',
    ja: 'ja',
    'ja-jp': 'ja',
    jp: 'ja',
    jpn: 'ja',
    japanese: 'ja',
    en: 'en',
    'en-us': 'en',
    'en-gb': 'en',
    eng: 'en',
    english: 'en',
};
function normalizeLanguageCode(lang) {
    if (!lang || typeof lang !== 'string')
        return null;
    const key = lang.trim().toLowerCase();
    return Object.hasOwn(PRESET_LANG_ALIASES, key) ? PRESET_LANG_ALIASES[key] : null;
}
import { MANDARIN_PRESETS, PRACTICE_BANK, MANDARIN_PRACTICE_BANK, } from './presets/mandarin.js';
import { JAPANESE_PRESETS, JAPANESE_PRACTICE_BANK, } from './presets/japanese.js';
import { ENGLISH_PRESETS, ENGLISH_PRACTICE_BANK, } from './presets/english.js';
function normalizePresetGroups(groups) {
    return Object.freeze((groups || []).map((grp) => Object.freeze({
        group: String(grp.group || ''),
        desc: String(grp.desc ?? grp.description ?? ''),
        description: String(grp.description ?? grp.desc ?? ''),
        items: Object.freeze((grp.items || []).map((item) => Object.freeze({ ...item }))),
    })));
}
export const LANGUAGE_PRESETS = Object.freeze(Object.assign(Object.create(null), {
    zh: Object.freeze({
        lang: 'zh',
        name: '普通话',
        shortLabel: '普通话',
        presets: normalizePresetGroups(MANDARIN_PRESETS),
        practiceBank: MANDARIN_PRACTICE_BANK,
    }),
    ja: Object.freeze({
        lang: 'ja',
        name: '日语',
        shortLabel: '日语',
        presets: normalizePresetGroups(JAPANESE_PRESETS),
        practiceBank: JAPANESE_PRACTICE_BANK,
    }),
    en: Object.freeze({
        lang: 'en',
        name: '英语',
        shortLabel: '英语',
        presets: normalizePresetGroups(ENGLISH_PRESETS),
        practiceBank: ENGLISH_PRACTICE_BANK,
    }),
}));
export function getLanguagePresets(lang = 'zh') {
    const code = normalizeLanguageCode(lang) || 'zh';
    return LANGUAGE_PRESETS[code];
}
export function extractPresetInput(item, lang = null) {
    if (typeof item === 'string')
        return item.trim();
    if (!item || typeof item !== 'object')
        return '';
    if (typeof item.input === 'string' && item.input.trim()) {
        return item.input.trim();
    }
    const code = normalizeLanguageCode(lang) || normalizeLanguageCode(item.lang);
    if (code === 'zh') {
        return String(item.pinyin || item.text || '').trim();
    }
    if (code === 'ja') {
        return String(item.kana || item.romaji || item.text || '').trim();
    }
    if (code === 'en') {
        const rawText = typeof item.text === 'string' ? item.text.trim() : '';
        if (rawText && !/[\u4e00-\u9fff\u3040-\u30ff]/.test(rawText)) {
            return rawText;
        }
        return String(item.ipa || item.arpabet || rawText || '').trim();
    }
    return String(item.pinyin || item.kana || item.romaji || item.ipa || item.arpabet || item.text || '').trim();
}
function formatMandarinSub(pinyinStr) {
    const raw = String(pinyinStr || '').trim();
    if (!raw)
        return '';
    const toks = parsePinyinSequence(raw);
    const parts = [];
    for (const tk of toks) {
        if (tk.kind === 'pause') {
            parts.push('/');
        }
        else if (tk.marked) {
            parts.push(tk.marked);
        }
    }
    return parts.join(' ') || raw;
}
function formatEnglishIpaSub(textStr) {
    const raw = String(textStr || '').trim();
    if (!raw)
        return '';
    const toks = parseEnglishSequence(raw);
    if (!toks || toks.length === 0)
        return '';
    const parts = [];
    let curWord = '';
    let lastWordKey = null;
    const flushWord = () => {
        if (curWord) {
            parts.push(curWord);
            curWord = '';
        }
        lastWordKey = null;
    };
    for (const tk of toks) {
        if (tk.kind === 'pause') {
            flushWord();
            parts.push('/');
            continue;
        }
        const sylTok = tk;
        const wKey = `${String(sylTok.word || '')}:${Number(sylTok.wordSylCount || 1)}`;
        const isNewWord = Boolean(sylTok.wordInitial) || sylTok.syllableIndex === 0 || wKey !== lastWordKey;
        if (isNewWord && curWord) {
            parts.push(curWord);
            curWord = '';
        }
        curWord += String(sylTok.ipa || '');
        lastWordKey = wKey;
    }
    flushWord();
    const body = parts.join(' ').trim();
    return body ? `/${body}/` : '';
}
export function extractPresetDisplaySub(item, lang = null) {
    if (!item || typeof item !== 'object')
        return '';
    const code = normalizeLanguageCode(lang) ||
        normalizeLanguageCode(item.lang) ||
        (item.pinyin ? 'zh' : item.kana || item.romaji ? 'ja' : item.ipa || item.arpabet ? 'en' : 'zh');
    if (code === 'zh') {
        const py = String(item.pinyin || item.input || '').trim();
        return formatMandarinSub(py);
    }
    if (code === 'ja') {
        return String(item.romaji || item.kana || item.input || '').trim();
    }
    if (code === 'en') {
        if (typeof item.ipa === 'string' && item.ipa.trim())
            return item.ipa.trim();
        if (typeof item.arpabet === 'string' && item.arpabet.trim())
            return item.arpabet.trim();
        return formatEnglishIpaSub(String(item.text || item.input || ''));
    }
    return '';
}
export { MANDARIN_PRESETS, PRACTICE_BANK, MANDARIN_PRACTICE_BANK, JAPANESE_PRESETS, JAPANESE_PRACTICE_BANK, ENGLISH_PRESETS, ENGLISH_PRACTICE_BANK, };
