/**
 * klatt-lf-synth — Opt-In Acoustic Contrast Examples & Singing Score Presets (`/presets`)
 *
 * Keeps curated minimal-pair acoustic demonstrations and public-domain singing scores
 * cleanly decoupled from the core DSP & frontend trajectory bundles.
 */
import { parsePinyinSequence } from './frontends/mandarin/parser.js';
import { parseEnglishSequence } from './frontends/english/parser.js';
import { isUniversalIpaString } from './frontends/ipa/tokenizer.js';
import { MANDARIN_PRESETS, } from './presets/mandarin.js';
import { JAPANESE_PRESETS, } from './presets/japanese.js';
import { ENGLISH_PRESETS, } from './presets/english.js';
import { IPA_PRESETS, } from './presets/ipa.js';
import { MANDARIN_SINGING_PRESETS, JAPANESE_SINGING_PRESETS, ENGLISH_SINGING_PRESETS, SINGING_PRESETS, SINGING_PRESETS_BY_LANG, SINGING_PRESET_GROUPS, getSingingPresets, getSingingPresetById, } from './presets/singing.js';
const PRESET_LANG_ALIASES = Object.freeze(Object.assign(Object.create(null), {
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
    ipa: 'ipa',
    xsampa: 'ipa',
    'x-sampa': 'ipa',
    phonetic: 'ipa',
}));
function normalizeLanguageCode(lang) {
    if (!lang || typeof lang !== 'string')
        return null;
    const key = lang.trim().toLowerCase();
    return Object.hasOwn(PRESET_LANG_ALIASES, key) ? PRESET_LANG_ALIASES[key] : null;
}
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
    }),
    ja: Object.freeze({
        lang: 'ja',
        name: '日语',
        shortLabel: '日语',
        presets: normalizePresetGroups(JAPANESE_PRESETS),
    }),
    en: Object.freeze({
        lang: 'en',
        name: '英语',
        shortLabel: '英语',
        presets: normalizePresetGroups(ENGLISH_PRESETS),
    }),
    ipa: Object.freeze({
        lang: 'ipa',
        name: '国际音标',
        shortLabel: 'IPA',
        presets: normalizePresetGroups(IPA_PRESETS),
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
    if (code === 'ipa') {
        return String(item.ipa || item.xsampa || item.text || '').trim();
    }
    return String(item.pinyin ||
        item.kana ||
        item.romaji ||
        item.xsampa ||
        item.ipa ||
        item.arpabet ||
        item.text ||
        '').trim();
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
        (item.pinyin
            ? 'zh'
            : item.kana || item.romaji
                ? 'ja'
                : item.xsampa
                    ? 'ipa'
                    : item.ipa
                        ? isUniversalIpaString(item.ipa)
                            ? 'ipa'
                            : 'en'
                        : item.arpabet
                            ? 'en'
                            : 'zh');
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
    if (code === 'ipa') {
        return String(item.ipa || item.xsampa || item.text || item.input || '').trim();
    }
    return '';
}
export { MANDARIN_PRESETS, JAPANESE_PRESETS, ENGLISH_PRESETS, IPA_PRESETS, MANDARIN_SINGING_PRESETS, JAPANESE_SINGING_PRESETS, ENGLISH_SINGING_PRESETS, SINGING_PRESETS, SINGING_PRESETS_BY_LANG, SINGING_PRESET_GROUPS, getSingingPresets, getSingingPresetById, };
