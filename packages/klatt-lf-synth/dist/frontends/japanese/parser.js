/**
 * klatt-lf-synth — Pure-Rule Hiragana, Katakana & Hepburn/Kunrei Romaji Mora Parser
 * and Phonological Context Resolver (Sokuon, 4-Way Moraic Nasal, Loanword Digraphs,
 * Labiodental Voiced Fricative /v/, Zero-Dep High-Freq Kanji Fallback & Devoicing)
 */
import { ACCENT_CHARS, ENCLITIC_PARTICLES_SORTED, JAPANESE_KANJI_RE, KANA_DIGRAPHS, KANA_MONOGRAPHS, KANJI_PHRASE_REPLACEMENTS, MACRON_MAP, ROMAJI_CV_TABLE, TOKYO_ACCENT_LEXICON, getJapaneseLexicon, katakanaToHiraganaPreserveChoon, resolveBunsetsuStemAndParticle, resolveSurfaceChunkToSubWords, } from './lexicon.js';
export const VOICELESS_OBSTRUENTS = new Set([
    'p',
    'pj',
    't',
    'k',
    'kj',
    'ts',
    'tɕ',
    's',
    'ɕ',
    'ç',
    'ɸ',
    'h',
]);
/**
 * Extended Kana Digraphs covering true labiodental [v] (ヴァ/ヴィ/ヴェ/ヴォ) and
 * complete modern Japanese loanword digraphs (シェ/ジェ/チェ/ツァ/ツィ/ツェ/ツォ/
 * ティ/ディ/トゥ/ドゥ/ファ/フィ/フェ/フォ/ウィ/ウェ/ウォ).
 */
const EXTENDED_KANA_DIGRAPHS = Object.freeze(Object.assign(Object.create(null), KANA_DIGRAPHS, {
    ゔぁ: ['v', 'a', 'va'],
    ゔぃ: ['v', 'i', 'vi'],
    ゔぅ: ['v', 'u', 'vu'],
    ゔぇ: ['v', 'e', 've'],
    ゔぉ: ['v', 'o', 'vo'],
    ゔゅ: ['v', 'u', 'vyu'],
    つぁ: ['ts', 'a', 'tsa'],
    つぃ: ['ts', 'i', 'tsi'],
    つぇ: ['ts', 'e', 'tse'],
    つぉ: ['ts', 'o', 'tso'],
    しぇ: ['ɕ', 'e', 'she'],
    じぇ: ['dʑ', 'e', 'je'],
    ちぇ: ['tɕ', 'e', 'che'],
    てぃ: ['t', 'i', 'ti'],
    でぃ: ['d', 'i', 'di'],
    とぅ: ['t', 'u', 'tu'],
    どぅ: ['d', 'u', 'du'],
    ふぁ: ['ɸ', 'a', 'fa'],
    ふぃ: ['ɸ', 'i', 'fi'],
    ふぇ: ['ɸ', 'e', 'fe'],
    ふぉ: ['ɸ', 'o', 'fo'],
    うぃ: ['w', 'i', 'wi'],
    うぇ: ['w', 'e', 'we'],
    うぉ: ['w', 'o', 'wo'],
}));
const EXTENDED_KANA_MONOGRAPHS = Object.freeze(Object.assign(Object.create(null), KANA_MONOGRAPHS, {
    ゔ: ['v', 'u', 'vu'],
}));
const EXTENDED_ROMAJI_CV_TABLE = Object.freeze([
    ['thi', 't', 'i', 'てぃ', 'ti'],
    ['dhi', 'd', 'i', 'でぃ', 'di'],
    ['twu', 't', 'u', 'とぅ', 'tu'],
    ['dwu', 'd', 'u', 'どぅ', 'du'],
    ['vyu', 'v', 'u', 'ゔゅ', 'vyu'],
    ...ROMAJI_CV_TABLE.map((entry) => {
        const [pat, , vowel, kana, rom] = entry;
        if (pat === 'va' || pat === 'vi' || pat === 'vu' || pat === 've' || pat === 'vo') {
            return [pat, 'v', vowel, kana, rom];
        }
        return entry;
    }),
]);
/**
 * Compact zero-dependency built-in Tokyo pitch-accent high-frequency Kanji fallback (~156 entries).
 * Active whenever no external `registerJapaneseLexicon` resolver is registered (`getJapaneseLexicon() === null`).
 */
const BUILTIN_HIGH_FREQ_KANJI_FALLBACK = Object.freeze([
    // Multi-character lyrical, conversational & everyday compounds
    ['千本桜', "せんぼんざ'くら"],
    ['北海道', "ほっか'いどう"],
    ['大丈夫', "だいじょ'うぶ"],
    ['物語', "ものが'たり"],
    ['思い出', 'おもいで='],
    ['夕焼け', 'ゆうやけ='],
    ['桜色', 'さくらいろ='],
    ['青空', "あおぞ'ら"],
    ['夜空', "よぞ'ら"],
    ['星空', "ほしぞ'ら"],
    ['春風', 'はるかぜ='],
    ['花火', "は'なび"],
    ['月光', 'げっこう='],
    ['月夜', "つき'よ"],
    ['太陽', "た'いよう"],
    ['東京', 'とうきょう='],
    ['京都', "きょ'うと"],
    ['大阪', 'おおさか='],
    ['沖縄', 'おきなわ='],
    ['日本', "にほ'ん"],
    ['世界', "せ'かい"],
    ['時代', 'じだい='],
    ['未来', "み'らい"],
    ['過去', "か'こ"],
    ['現在', "げ'んざい"],
    ['季節', "き'せつ"],
    ['今日', "きょ'う"],
    ['明日', "あした'"],
    ['昨日', "きの'う"],
    ['今朝', "け'さ"],
    ['今夜', "こ'んや"],
    ['今年', 'ことし='],
    ['去年', "きょ'ねん"],
    ['来年', 'らいねん='],
    ['今週', 'こんしゅう='],
    ['来週', 'らいしゅう='],
    ['先週', 'せんしゅう='],
    ['夕方', 'ゆうがた='],
    ['午前', "ご'ぜん"],
    ['午後', "ご'ご"],
    ['時間', 'じかん='],
    ['電話', 'でんわ='],
    ['電車', 'でんしゃ='],
    ['音楽', "お'んがく"],
    ['言葉', "ことば'"],
    ['先生', "せんせ'い"],
    ['学生', 'がくせい='],
    ['元気', "げ'んき"],
    ['気持ち', 'きもち='],
    ['大切', 'たいせつ='],
    ['本当', 'ほんとう='],
    ['彼女', "か'のじょ"],
    ['人々', "ひと'びと"],
    ['子供', 'こども='],
    ['大人', 'おとな='],
    ['名前', 'なまえ='],
    ['自分', 'じぶん='],
    ['笑顔', "え'がお"],
    ['希望', 'きぼう='],
    ['約束', 'やくそく='],
    ['記憶', 'きおく='],
    ['奇跡', "き'せき"],
    ['運命', "う'んめい"],
    ['自由', "じゆ'う"],
    ['平和', 'へいわ='],
    ['幸せ', 'しあわせ='],
    ['最初', 'さいしょ='],
    ['最後', "さ'いご"],
    ['部屋', "へや'"],
    ['場所', 'ばしょ='],
    ['公園', 'こうえん='],
    ['病院', 'びょういん='],
    ['空港', 'くうこう='],
    ['写真', 'しゃしん='],
    ['手紙', 'てがみ='],
    ['切手', 'きって='],
    ['新聞', 'しんぶん='],
    ['料理', "りょ'うり"],
    ['紅茶', 'こうちゃ='],
    ['緑茶', 'りょくちゃ='],
    ['生活', 'せいかつ='],
    ['旅行', 'りょこう='],
    ['練習', 'れんしゅう='],
    ['勉強', 'べんきょう='],
    ['意味', "い'み"],
    ['理由', 'りゆう='],
    // Common verbs & adjectives with okurigana
    ['分かりました', "わかりま'した"],
    ['歌います', "うたいま'す"],
    ['話します', "はなしま'す"],
    ['聞きます', "ききま'す"],
    ['思います', "おもいま'す"],
    ['帰ります', "かえりま'す"],
    ['会いたい', "あいた'い"],
    ['美しい', "うつくし'い"],
    ['嬉しい', "うれし'い"],
    ['悲しい', 'かなしい='],
    ['楽しい', "たのし'い"],
    ['優しい', 'やさしい='],
    ['明るい', 'あかるい='],
    ['忘れる', 'わすれる='],
    ['輝く', "かがや'く"],
    ['歌う', 'うたう='],
    ['買って', 'かって='],
    ['買う', 'かう='],
    ['見る', "み'る"],
    ['来る', "く'る"],
    ['食べる', "たべ'る"],
    ['話す', "はな'す"],
    ['聞く', 'きく='],
    ['聴く', 'きく='],
    ['書く', "か'く"],
    ['読む', "よ'む"],
    ['歩く', "ある'く"],
    ['走る', "はし'る"],
    ['笑う', 'わらう='],
    ['泣く', 'なく='],
    ['思う', "おも'う"],
    ['知る', 'しる='],
    ['分かる', "わか'る"],
    ['会う', "あ'う"],
    ['待つ', "ま'つ"],
    ['帰る', "か'える"],
    ['届く', "とど'く"],
    ['暗い', 'くらい='],
    ['白い', "しろ'い"],
    ['黒い', "くろ'い"],
    ['赤い', 'あかい='],
    ['青い', "あお'い"],
    ['遠い', 'とおい='],
    ['強い', "つよ'い"],
    ['弱い', "よわ'い"],
    ['若い', "わか'い"],
    ['早い', "はや'い"],
    ['速い', "はや'い"],
    // Core high-frequency single-Kanji nouns & pronouns
    ['桜', 'さくら='],
    ['心', "ここ'ろ"],
    ['春', "は'る"],
    ['夏', "なつ'"],
    ['秋', "あ'き"],
    ['冬', "ふゆ'"],
    ['空', "そ'ら"],
    ['海', "う'み"],
    ['風', 'かぜ='],
    ['光', "ひかり'"],
    ['夢', "ゆめ'"],
    ['愛', "あ'い"],
    ['声', "こ'え"],
    ['歌', "うた'"],
    ['花', "はな'"],
    ['月', "つき'"],
    ['雪', "ゆき'"],
    ['夜', "よ'る"],
    ['朝', "あ'さ"],
    ['私', 'わたし='],
    ['君', 'きみ='],
    ['僕', "ぼ'く"],
    ['彼', "か'れ"],
    ['人', 'ひと='],
    ['星', 'ほし='],
    ['雲', "く'も"],
    ['虹', "にじ'"],
    ['森', 'もり='],
    ['鳥', 'とり='],
    ['猫', "ね'こ"],
    ['犬', "いぬ'"],
    ['涙', "な'みだ"],
    ['命', "い'のち"],
    ['翼', 'つばさ='],
    ['家', "いえ'"],
    ['国', 'くに='],
    ['町', "まち'"],
    ['街', "まち'"],
    ['道', 'みち='],
    ['窓', "ま'ど"],
    ['扉', 'とびら='],
    ['父', "ちち'"],
    ['母', "は'は"],
    ['兄', "あ'に"],
    ['姉', "あ'ね"],
    ['弟', "おとうと'"],
    ['妹', "いもうと'"],
    ['誰', "だ'れ"],
    ['何', "な'に"],
]);
const COMBINED_KANJI_FALLBACK_SORTED = Object.freeze((() => {
    const merged = new Map();
    // Built-in core lexicon replacements take priority on exact surface collisions
    for (const [k, v] of BUILTIN_HIGH_FREQ_KANJI_FALLBACK) {
        merged.set(k, v);
    }
    for (const [k, v] of KANJI_PHRASE_REPLACEMENTS) {
        merged.set(k, v);
    }
    return Array.from(merged.entries()).sort((a, b) => b[0].length - a[0].length);
})());
const BOUNDARY_PARTICLES_AFTER_KANJI_LOCAL = Object.freeze([
    'からは',
    'までは',
    'でした',
    'ですね',
    'ですよ',
    'ですか',
    'には',
    'では',
    'とは',
    'にも',
    'でも',
    'から',
    'まで',
    'より',
    'だけ',
    'です',
    'が',
    'は',
    'を',
    'に',
    'へ',
    'で',
    'と',
    'も',
    'の',
    'や',
]);
function normalizeDecomposedVu(str) {
    return str.replace(/ウ(?:\u3099|゛)/g, 'ヴ').replace(/う(?:\u3099|゛)/g, 'ゔ');
}
export function isJapaneseSyllableToken(tok) {
    return tok.kind === 'syllable';
}
export function isJapanesePauseToken(tok) {
    return tok.kind === 'pause';
}
function countKanaMoras(hira) {
    const chars = Array.from(hira);
    let count = 0;
    let i = 0;
    while (i < chars.length) {
        const ch = chars[i];
        const two = i + 1 < chars.length ? ch + chars[i + 1] : '';
        if (two && EXTENDED_KANA_DIGRAPHS[two]) {
            count += 1;
            i += 2;
            continue;
        }
        if (ch === 'っ' || ch === 'ん' || ch === 'ー' || EXTENDED_KANA_MONOGRAPHS[ch]) {
            count += 1;
        }
        i += 1;
    }
    return count;
}
const FALLBACK_STEM_ACCENTS = Object.freeze((() => {
    const map = new Map();
    for (const [, rawReading] of BUILTIN_HIGH_FREQ_KANJI_FALLBACK) {
        const clean = katakanaToHiraganaPreserveChoon(rawReading).replace(/['’↓＼˥*=]/g, '');
        if (!clean || clean.includes(' '))
            continue;
        if (rawReading.endsWith('=')) {
            map.set(clean, { accent: 0 });
            continue;
        }
        const tickIdx = rawReading.search(/['’↓＼˥*]/);
        if (tickIdx > 0) {
            const prefixHira = katakanaToHiraganaPreserveChoon(rawReading.slice(0, tickIdx));
            map.set(clean, { accent: countKanaMoras(prefixHira) });
        }
    }
    // High-frequency standalone kana words (also crucial for post-pause F0 tests like なみだ / いのち)
    map.set('なみだ', { accent: 1 });
    map.set('いのち', { accent: 1 });
    map.set('ざくら', { accent: 1 });
    map.set('ことば', { accent: 3 });
    map.set('きのう', { accent: 2 });
    map.set('じだい', { accent: 0 });
    map.set('せかい', { accent: 1 });
    map.set('ひかり', { accent: 3 });
    map.set('でんわ', { accent: 0 });
    map.set('じかん', { accent: 0 });
    map.set('きみ', { accent: 0 });
    map.set('うた', { accent: 2 });
    map.set('こえ', { accent: 1 });
    map.set('あい', { accent: 1 });
    map.set('ゆめ', { accent: 2 });
    map.set('よる', { accent: 1 });
    map.set('あさ', { accent: 1 });
    map.set('つき', { accent: 2 });
    return map;
})());
function resolveExtendedBunsetsu(cleanKanaKey) {
    const base = resolveBunsetsuStemAndParticle(cleanKanaKey);
    if (base.stemEntry)
        return base;
    const directFallback = FALLBACK_STEM_ACCENTS.get(cleanKanaKey);
    if (directFallback) {
        return { stemEntry: directFallback, stemKana: cleanKanaKey, particle: null };
    }
    for (const p of ENCLITIC_PARTICLES_SORTED) {
        if (cleanKanaKey.length > p.kana.length + 1 && cleanKanaKey.endsWith(p.kana)) {
            const stem = cleanKanaKey.slice(0, cleanKanaKey.length - p.kana.length);
            const stemEntry = TOKYO_ACCENT_LEXICON.get(stem) ?? FALLBACK_STEM_ACCENTS.get(stem);
            if (stemEntry && !stemEntry.split && !stemEntry.isCopula) {
                return { stemEntry, stemKana: stem, particle: p };
            }
        }
    }
    return base;
}
function matchLocalBoundaryParticle(rest) {
    const hira = katakanaToHiraganaPreserveChoon(rest);
    for (const p of BOUNDARY_PARTICLES_AFTER_KANJI_LOCAL) {
        if (hira.startsWith(p))
            return p;
    }
    return null;
}
function startsWithLocalContentWord(str) {
    if (!str)
        return false;
    if (JAPANESE_KANJI_RE.test(str[0]))
        return true;
    const restHira = katakanaToHiraganaPreserveChoon(str).replace(/['’↓＼˥*=]/g, '');
    if (restHira.length < 2)
        return false;
    for (let len = Math.min(restHira.length, 8); len >= 2; len--) {
        const sub = restHira.slice(0, len);
        const ent = TOKYO_ACCENT_LEXICON.get(sub) ?? FALLBACK_STEM_ACCENTS.get(sub);
        if (ent && !ent.isCopula)
            return true;
    }
    return false;
}
function applyZeroDepHighFreqKanjiFallback(chunk) {
    if (!JAPANESE_KANJI_RE.test(chunk))
        return chunk;
    const chars = Array.from(chunk);
    let out = '';
    let pos = 0;
    while (pos < chars.length) {
        let matchedRep = null;
        let matchedEnd = pos;
        for (const [k, v] of COMBINED_KANJI_FALLBACK_SORTED) {
            const kChars = Array.from(k);
            if (pos + kChars.length > chars.length)
                continue;
            let same = true;
            for (let j = 0; j < kChars.length; j++) {
                if (chars[pos + j] !== kChars[j]) {
                    same = false;
                    break;
                }
            }
            if (!same)
                continue;
            const startsWithKanji = JAPANESE_KANJI_RE.test(kChars[0]);
            const endsWithKanji = JAPANESE_KANJI_RE.test(kChars[kChars.length - 1]);
            const prevChar = pos > 0 ? chars[pos - 1] : '';
            const nextChar = pos + kChars.length < chars.length ? chars[pos + kChars.length] : '';
            const leftBlocked = Boolean(startsWithKanji && prevChar && JAPANESE_KANJI_RE.test(prevChar));
            const rightBlocked = Boolean(endsWithKanji && nextChar && JAPANESE_KANJI_RE.test(nextChar));
            if (!leftBlocked && !rightBlocked) {
                matchedRep = v;
                matchedEnd = pos + kChars.length;
                break;
            }
        }
        if (matchedRep !== null) {
            if (out.length > 0 && !/\s$/.test(out)) {
                out += ' ';
            }
            const restStr = chars.slice(matchedEnd).join('');
            const part = matchLocalBoundaryParticle(restStr);
            // Genitive の neutralizes Odaka nouns (e.g. 光' + の -> ひかり=の)
            if (part === 'の' && /['’↓＼˥*]$/.test(matchedRep)) {
                const cleanStem = katakanaToHiraganaPreserveChoon(matchedRep).replace(/['’↓＼˥*=]/g, '');
                if (countKanaMoras(cleanStem) >= 2) {
                    matchedRep = `${matchedRep.slice(0, -1)}=`;
                }
            }
            out += matchedRep;
            pos = matchedEnd;
            if (part) {
                const partLen = Array.from(part).length;
                const afterPartStr = chars.slice(pos + partLen).join('');
                out += chars.slice(pos, pos + partLen).join('');
                pos += partLen;
                if (afterPartStr.length > 0 && startsWithLocalContentWord(afterPartStr)) {
                    out += ' ';
                }
            }
            else if (pos < chars.length && startsWithLocalContentWord(restStr)) {
                out += ' ';
            }
        }
        else {
            out += chars[pos];
            pos += 1;
        }
    }
    return out;
}
export function parseWordToMoras(rawWord) {
    let w = normalizeDecomposedVu(rawWord.trim());
    if (!w)
        return [];
    let forceHeiban = false;
    if (w.endsWith('=')) {
        forceHeiban = true;
        w = w.slice(0, -1);
    }
    if (!w)
        return [];
    const hadMarkerBeforeTrailingHa = !isAsciiOnly(w) &&
        w.endsWith('は') &&
        /['’↓＼˥*=].*は$/.test(rawWord);
    const hadMarkerBeforeTrailingHe = !isAsciiOnly(w) &&
        w.endsWith('へ') &&
        /['’↓＼˥*=].*へ$/.test(rawWord);
    const isAsciiWord = isAsciiOnly(w);
    const rawMoras = [];
    if (isAsciiWord) {
        const s = w.toLowerCase();
        let i = 0;
        while (i < s.length) {
            const ch = s[i];
            if (ch === '=') {
                forceHeiban = true;
                i++;
                continue;
            }
            if (ch === '-') {
                const last = rawMoras[rawMoras.length - 1];
                if (last && last.vowel) {
                    rawMoras.push({ type: 'R', kana: 'ー', romaji: 'ー', accentAfter: false });
                }
                i++;
                continue;
            }
            if (ACCENT_CHARS.has(ch)) {
                const last = rawMoras[rawMoras.length - 1];
                if (last)
                    last.accentAfter = true;
                i++;
                continue;
            }
            let normRest = '';
            const macronAtPos = new Set();
            for (let p = i; p < Math.min(s.length, i + 6); p++) {
                const c = s[p];
                const mac = MACRON_MAP[c];
                if (mac) {
                    macronAtPos.add(normRest.length);
                    normRest += mac;
                }
                else {
                    normRest += c;
                }
            }
            if (normRest.startsWith('tch') ||
                normRest.startsWith('cch') ||
                (normRest.length >= 2 &&
                    normRest[0] === normRest[1] &&
                    'kstpzdgbcfhjv'.includes(normRest[0]))) {
                rawMoras.push({ type: 'Q', kana: 'っ', romaji: 'Q', accentAfter: false });
                i += 1;
                continue;
            }
            if (ch === 'm' && i + 1 < s.length && 'bpm'.includes(s[i + 1])) {
                rawMoras.push({ type: 'N', kana: 'ん', romaji: 'n', accentAfter: false });
                i += 1;
                continue;
            }
            if (ch === 'n') {
                const nextCh = s[i + 1] ?? '';
                const nextNorm = MACRON_MAP[nextCh] ?? nextCh;
                if (!nextCh) {
                    rawMoras.push({ type: 'N', kana: 'ん', romaji: 'n', accentAfter: false });
                    i += 1;
                    continue;
                }
                if (ACCENT_CHARS.has(nextCh)) {
                    const afterTick = s[i + 2] ?? '';
                    const afterNorm = MACRON_MAP[afterTick] ?? afterTick;
                    const isDisambiguator = Boolean(afterNorm && 'aiueoy'.includes(afterNorm));
                    rawMoras.push({
                        type: 'N',
                        kana: 'ん',
                        romaji: 'n',
                        accentAfter: !isDisambiguator,
                    });
                    i += 2;
                    continue;
                }
                if (!'aiueoy'.includes(nextNorm)) {
                    rawMoras.push({ type: 'N', kana: 'ん', romaji: 'n', accentAfter: false });
                    i += 1;
                    continue;
                }
            }
            let matched = null;
            for (const entry of EXTENDED_ROMAJI_CV_TABLE) {
                if (normRest.startsWith(entry[0])) {
                    matched = entry;
                    break;
                }
            }
            if (matched) {
                const [pat, cons, vowel, kana, rom] = matched;
                const hadMacron = macronAtPos.has(pat.length - 1);
                i += pat.length;
                let accentOnFirst = false;
                while (i < s.length && ACCENT_CHARS.has(s[i])) {
                    accentOnFirst = true;
                    i++;
                }
                rawMoras.push({
                    type: 'cv',
                    cons,
                    vowel,
                    kana,
                    romaji: rom || pat,
                    accentAfter: accentOnFirst,
                });
                if (hadMacron) {
                    rawMoras.push({ type: 'R', kana: 'ー', romaji: vowel, accentAfter: false });
                }
            }
            else {
                i++;
            }
        }
    }
    else {
        const origChars = Array.from(w);
        const hiraStr = katakanaToHiraganaPreserveChoon(w);
        const hiraChars = Array.from(hiraStr);
        let i = 0;
        while (i < hiraChars.length) {
            const ch = hiraChars[i];
            if (ch === '=') {
                forceHeiban = true;
                i++;
                continue;
            }
            if (ACCENT_CHARS.has(ch)) {
                const last = rawMoras[rawMoras.length - 1];
                if (last)
                    last.accentAfter = true;
                i++;
                continue;
            }
            if (ch === 'っ') {
                rawMoras.push({ type: 'Q', kana: origChars[i] ?? 'っ', romaji: 'Q', accentAfter: false });
                i++;
                continue;
            }
            if (ch === 'ん') {
                let acc = false;
                const disp = origChars[i] ?? 'ん';
                i++;
                while (i < hiraChars.length && ACCENT_CHARS.has(hiraChars[i])) {
                    acc = true;
                    i++;
                }
                rawMoras.push({ type: 'N', kana: disp, romaji: 'n', accentAfter: acc });
                continue;
            }
            if (ch === 'ー') {
                let acc = false;
                i++;
                while (i < hiraChars.length && ACCENT_CHARS.has(hiraChars[i])) {
                    acc = true;
                    i++;
                }
                rawMoras.push({ type: 'R', kana: 'ー', romaji: 'ー', accentAfter: acc });
                continue;
            }
            const two = i + 1 < hiraChars.length ? ch + hiraChars[i + 1] : '';
            const digraph = two ? EXTENDED_KANA_DIGRAPHS[two] : undefined;
            if (digraph) {
                const [cons, vowel, rom] = digraph;
                const disp = (origChars[i] ?? '') + (origChars[i + 1] ?? '');
                i += 2;
                let acc = false;
                while (i < hiraChars.length && ACCENT_CHARS.has(hiraChars[i])) {
                    acc = true;
                    i++;
                }
                rawMoras.push({ type: 'cv', cons, vowel, kana: disp, romaji: rom, accentAfter: acc });
                continue;
            }
            const monograph = EXTENDED_KANA_MONOGRAPHS[ch];
            if (monograph) {
                const [cons, vowel, rom] = monograph;
                const disp = origChars[i] ?? ch;
                i += 1;
                let acc = false;
                while (i < hiraChars.length && ACCENT_CHARS.has(hiraChars[i])) {
                    acc = true;
                    i++;
                }
                rawMoras.push({ type: 'cv', cons, vowel, kana: disp, romaji: rom, accentAfter: acc });
                continue;
            }
            i++;
        }
    }
    if (rawMoras.length === 0)
        return [];
    const cleanKanaKey = katakanaToHiraganaPreserveChoon(rawMoras.map((m) => m.kana).join(''));
    const directLexEntry = TOKYO_ACCENT_LEXICON.get(cleanKanaKey) ??
        (getJapaneseLexicon() === null ? FALLBACK_STEM_ACCENTS.get(cleanKanaKey) : undefined);
    const bunsetsu = resolveExtendedBunsetsu(cleanKanaKey);
    // Convert topic particle は -> wa and directional particle へ -> e
    const shouldReadFinalWa = Boolean((directLexEntry && directLexEntry.finalWa) ||
        (bunsetsu.particle && bunsetsu.particle.finalWa) ||
        (!directLexEntry && hadMarkerBeforeTrailingHa) ||
        (!directLexEntry &&
            rawMoras.length >= 4 &&
            (cleanKanaKey.endsWith('には') ||
                cleanKanaKey.endsWith('では') ||
                cleanKanaKey.endsWith('とは') ||
                cleanKanaKey.endsWith('からは') ||
                cleanKanaKey.endsWith('までは'))));
    if (shouldReadFinalWa) {
        const lastM = rawMoras[rawMoras.length - 1];
        if (lastM.type === 'cv' && lastM.cons === 'h' && lastM.vowel === 'a') {
            lastM.cons = 'w';
            lastM.romaji = 'wa';
        }
    }
    const shouldReadFinalE = Boolean((directLexEntry && directLexEntry.finalE) ||
        (bunsetsu.particle && bunsetsu.particle.finalE) ||
        (!directLexEntry && hadMarkerBeforeTrailingHe));
    if (shouldReadFinalE) {
        const lastM = rawMoras[rawMoras.length - 1];
        if (lastM.type === 'cv' && lastM.cons === 'h' && lastM.vowel === 'e') {
            lastM.cons = 'zero';
            lastM.romaji = 'e';
        }
    }
    let explicitAccent = null;
    for (let idx = 0; idx < rawMoras.length; idx++) {
        if (rawMoras[idx].accentAfter) {
            explicitAccent = idx + 1;
            break;
        }
    }
    const totalMoras = rawMoras.length;
    let accentKernel = 0;
    if (forceHeiban) {
        // If Heiban stem is followed by enclitic copula です/でした (e.g. がくせい=です),
        // Tokyo Japanese places the accent on で (stemMoras + 1) so final す is L and devoices.
        if (bunsetsu.particle && bunsetsu.particle.copula) {
            const stemMoras = countKanaMoras(bunsetsu.stemKana);
            accentKernel = stemMoras + 1;
        }
        else {
            accentKernel = 0;
        }
    }
    else if (explicitAccent !== null) {
        accentKernel = explicitAccent;
    }
    else if (directLexEntry && typeof directLexEntry.accent === 'number') {
        accentKernel = directLexEntry.accent;
    }
    else if (bunsetsu.stemEntry && typeof bunsetsu.stemEntry.accent === 'number') {
        const stemAcc = bunsetsu.stemEntry.accent;
        const stemMoras = countKanaMoras(bunsetsu.stemKana);
        if (bunsetsu.particle && bunsetsu.particle.copula) {
            accentKernel = stemAcc === 0 ? stemMoras + 1 : stemAcc;
        }
        else if (bunsetsu.particle &&
            bunsetsu.particle.flattenOdaka &&
            stemMoras >= 2 &&
            stemAcc === stemMoras) {
            // Genitive の neutralizes Odaka nouns (e.g. やま' + の -> やまの= Heiban)
            accentKernel = 0;
        }
        else {
            accentKernel = stemAcc;
        }
    }
    else {
        accentKernel = 0;
    }
    const moraPitches = new Array(totalMoras);
    for (let mIdx = 0; mIdx < totalMoras; mIdx++) {
        const pos = mIdx + 1;
        if (totalMoras === 1) {
            moraPitches[mIdx] = accentKernel === 1 ? 'H*' : 'H';
        }
        else if (accentKernel === 1) {
            moraPitches[mIdx] = pos === 1 ? 'H*' : 'L';
        }
        else if (accentKernel === 0) {
            moraPitches[mIdx] = pos === 1 ? 'L' : 'H';
        }
        else {
            if (pos === 1)
                moraPitches[mIdx] = 'L';
            else if (pos < accentKernel)
                moraPitches[mIdx] = 'H';
            else if (pos === accentKernel)
                moraPitches[mIdx] = 'H*';
            else
                moraPitches[mIdx] = 'L';
        }
    }
    const syllables = [];
    let pendingGeminate = false;
    let pendingGemPitch = null;
    let pendingGemKana = '';
    for (let idx = 0; idx < rawMoras.length; idx++) {
        const rm = rawMoras[idx];
        const mPitch = moraPitches[idx];
        if (rm.type === 'Q') {
            pendingGeminate = true;
            pendingGemPitch = mPitch;
            pendingGemKana += rm.kana;
            continue;
        }
        if (rm.type === 'R') {
            const prev = syllables[syllables.length - 1];
            if (prev && prev.unitType === 'cv') {
                prev.long = true;
                prev.moraCount += 1;
                prev.moraPitches.push(mPitch);
                prev.kana += rm.kana;
                prev.romaji += prev.vowel;
                if (mPitch === 'H*')
                    prev.accentedMoraOffset = prev.moraPitches.length - 1;
            }
            continue;
        }
        if (rm.type === 'N') {
            syllables.push({
                kind: 'syllable',
                unitType: 'N',
                cons: 'N',
                vowel: '',
                geminate: false,
                long: false,
                moraCount: 1,
                moraPitches: [mPitch],
                accentedMoraOffset: mPitch === 'H*' ? 0 : -1,
                wordAccent: accentKernel,
                wordMoras: totalMoras,
                kana: rm.kana,
                romaji: 'n',
                isApInitial: false,
                isApFinal: false,
            });
            continue;
        }
        const cons = rm.cons ?? 'zero';
        const vowel = rm.vowel ?? 'a';
        const prev = syllables[syllables.length - 1];
        if (!pendingGeminate && cons === 'zero' && prev && prev.unitType === 'cv' && !prev.long) {
            const sameVowel = prev.vowel === vowel;
            const isOu = prev.vowel === 'o' && vowel === 'u';
            const isEi = prev.vowel === 'e' && vowel === 'i';
            if (sameVowel || isOu || isEi) {
                prev.long = true;
                prev.moraCount += 1;
                prev.moraPitches.push(mPitch);
                prev.kana += rm.kana;
                prev.romaji += rm.romaji;
                if (mPitch === 'H*')
                    prev.accentedMoraOffset = prev.moraPitches.length - 1;
                continue;
            }
        }
        const gemConsRom = pendingGeminate
            ? rm.romaji.startsWith('ch')
                ? 't' + rm.romaji
                : (rm.romaji[0] ?? '') + rm.romaji
            : rm.romaji;
        const pitches = pendingGeminate && pendingGemPitch ? [pendingGemPitch, mPitch] : [mPitch];
        syllables.push({
            kind: 'syllable',
            unitType: 'cv',
            cons,
            vowel,
            geminate: pendingGeminate,
            long: false,
            moraCount: pendingGeminate ? 2 : 1,
            moraPitches: pitches,
            accentedMoraOffset: pitches.indexOf('H*'),
            wordAccent: accentKernel,
            wordMoras: totalMoras,
            kana: pendingGemKana + rm.kana,
            romaji: gemConsRom,
            isApInitial: false,
            isApFinal: false,
        });
        pendingGeminate = false;
        pendingGemPitch = null;
        pendingGemKana = '';
    }
    if (pendingGeminate && syllables.length > 0) {
        const last = syllables[syllables.length - 1];
        last.glottalCut = true;
        last.kana += pendingGemKana;
    }
    for (let k = 0; k < syllables.length; k++) {
        syllables[k].isApInitial = k === 0;
        syllables[k].isApFinal = k === syllables.length - 1;
    }
    return syllables;
}
function isAsciiOnly(w) {
    return /^[a-zA-ZāīūēōâîûêôĀĪŪĒŌ'’↓＼˥*\-=]+$/.test(w);
}
const JP_DIGIT_KANA = [
    "ぜ'ろ", "い'ち", "に'", 'さん=', "よ'ん", "ご'", "ろ'く", "な'な", "は'ち", "きゅ'う",
];
function intToJapaneseKana(n) {
    if (!Number.isFinite(n) || n < 0)
        return '';
    if (n === 0)
        return "ぜ'ろ";
    if (n === 100)
        return "ひゃ'く";
    if (n === 1000)
        return "せ'ん";
    if (n < 10)
        return JP_DIGIT_KANA[n] ?? '';
    const parts = [];
    let rem = Math.trunc(n);
    if (rem >= 1000) {
        const th = Math.floor(rem / 1000);
        rem %= 1000;
        parts.push(th === 1 ? 'せん' : th === 3 ? 'さんぜん' : th === 8 ? 'はっせん' : `${(JP_DIGIT_KANA[th] ?? '').replace(/'|=/g, '')}せん`);
    }
    if (rem >= 100) {
        const h = Math.floor(rem / 100);
        rem %= 100;
        parts.push(h === 1 ? "ひゃ'く" : h === 3 ? 'さんびゃく' : h === 6 ? 'ろっぴゃく' : h === 8 ? 'はっぴゃく' : `${(JP_DIGIT_KANA[h] ?? '').replace(/'|=/g, '')}ひゃく`);
    }
    if (rem >= 10) {
        const t = Math.floor(rem / 10);
        rem %= 10;
        parts.push(t === 1 ? "じゅ'う" : `${(JP_DIGIT_KANA[t] ?? '').replace(/'|=/g, '')}じゅう`);
    }
    if (rem > 0) {
        parts.push(JP_DIGIT_KANA[rem] ?? '');
    }
    return parts.join('');
}
function normalizeJapaneseInlineTokens(src) {
    let out = normalizeDecomposedVu(src)
        .replace(/(\d+)\s*[%％]/g, (_m, d) => ` ${intToJapaneseKana(Number(d))} パーセ'ント `)
        .replace(/[%％]/g, " パーセ'ント ")
        .replace(/\b\d{1,4}\b/g, (d) => ` ${intToJapaneseKana(Number(d))} `);
    // Leading topic particle は directly before Katakana/Kanji or になりました (e.g. "morning meeting はキャンセルになりました")
    out = out.replace(/(^|[\s,，、/|])は(?=[ァ-ヴー\p{Script=Han}]|になり|です|でし)/gu, '$1わ ');
    return out;
}
export function parseJapaneseSequence(input) {
    let rawStr = '';
    if (typeof input === 'string') {
        rawStr = input;
    }
    else if (input && typeof input === 'object') {
        rawStr = String(input.kana ||
            input.phonetic ||
            input.romaji ||
            input.roman ||
            input.pinyin ||
            input.text ||
            input.input ||
            '');
    }
    const useBuiltInKanjiFallback = getJapaneseLexicon() === null;
    const parts = normalizeJapaneseInlineTokens(rawStr)
        .trim()
        .split(/([\/,，、;；|。\.?!？！\n]+|\s+)/)
        .filter((p) => p.length > 0);
    const tokens = [];
    for (const part of parts) {
        if (/^[\/,，、;；|。\.?!？！\n]+$/.test(part)) {
            const isQuestion = /[?？]/.test(part);
            const lastTok = tokens[tokens.length - 1];
            if (isQuestion && lastTok && lastTok.kind === 'syllable') {
                lastTok.isQuestionFinal = true;
            }
            if (lastTok && lastTok.kind !== 'pause') {
                const isMajor = /[。\.?!？！\n;；]/.test(part);
                const isMinorClause = /[\/,，、|]/.test(part);
                const pauseTok = {
                    kind: 'pause',
                    durationSec: isMajor ? 0.34 : isMinorClause ? 0.24 : 0.16,
                    isMajor,
                };
                tokens.push(pauseTok);
            }
            continue;
        }
        if (/^\s+$/.test(part))
            continue;
        const expandedChunk = useBuiltInKanjiFallback ? applyZeroDepHighFreqKanjiFallback(part) : part;
        const subChunks = expandedChunk.trim().split(/\s+/).filter(Boolean);
        for (const sc of subChunks) {
            const subWords = resolveSurfaceChunkToSubWords(sc);
            for (const sw of subWords) {
                const syls = parseWordToMoras(sw);
                for (const sy of syls) {
                    tokens.push(sy);
                }
            }
        }
    }
    while (tokens.length > 0 && tokens[tokens.length - 1].kind === 'pause') {
        tokens.pop();
    }
    return tokens;
}
export function resolveMoraicNasalAllophone(nextSyl) {
    if (!nextSyl || nextSyl.kind !== 'syllable') {
        return { phoneLabel: 'ɰ̃', vowelKey: 'N_uvular', wNas: 0.76, nasZeroFemale: 1180 };
    }
    const c = nextSyl.cons;
    if (c === 'p' || c === 'pj' || c === 'b' || c === 'bj' || c === 'm' || c === 'mj') {
        return { phoneLabel: 'm', vowelKey: 'N_m', wNas: 0.92, nasZeroFemale: 790 };
    }
    if (c === 'v') {
        return { phoneLabel: 'm', vowelKey: 'N_m', wNas: 0.88, nasZeroFemale: 820 };
    }
    if (c === 'tɕ' || c === 'dʑ' || c === 'ɲ') {
        return { phoneLabel: 'n', vowelKey: 'N_np', wNas: 0.90, nasZeroFemale: 1640 };
    }
    if (c === 't' || c === 'd' || c === 'n' || c === 'ɾ' || c === 'ɾj' || c === 'ts' || c === 'dz') {
        return { phoneLabel: 'n', vowelKey: 'N_n', wNas: 0.90, nasZeroFemale: 1520 };
    }
    if (c === 'k' || c === 'kj' || c === 'g' || c === 'gj') {
        const frontVelar = nextSyl.vowel === 'i' || c === 'kj' || c === 'gj';
        return {
            phoneLabel: 'ŋ',
            vowelKey: frontVelar ? 'N_ng_i' : 'N_ng',
            wNas: 0.90,
            nasZeroFemale: 2180,
        };
    }
    return { phoneLabel: 'ɰ̃', vowelKey: 'N_uvular', wNas: 0.76, nasZeroFemale: 1180 };
}
export function annotatePhraseProsodyAndDevoicing(tokens, devoicingEnabled) {
    const phrases = [];
    let cur = [];
    for (const t of tokens) {
        if (isJapanesePauseToken(t)) {
            if (cur.length > 0)
                phrases.push(cur);
            cur = [];
        }
        else if (isJapaneseSyllableToken(t)) {
            cur.push(t);
        }
    }
    if (cur.length > 0)
        phrases.push(cur);
    for (const phr of phrases) {
        const totalSyls = phr.length;
        const totalMorasInPhrase = phr.reduce((acc, s) => acc + s.moraCount, 0);
        // Pass 1: Phrase boundary & Fujisaki catathesis metadata
        let catathesisSteps = 0;
        let seenAccentInCurrentAp = false;
        for (let i = 0; i < totalSyls; i++) {
            const sy = phr[i];
            if (sy.isApInitial && i > 0) {
                catathesisSteps += seenAccentInCurrentAp ? 1.0 : 0.25;
            }
            if (sy.isApInitial) {
                seenAccentInCurrentAp = false;
            }
            sy.isPhraseInitial = i === 0;
            sy.isPhraseFinal = i === totalSyls - 1;
            sy.phrasePos = totalSyls > 1 ? i / (totalSyls - 1) : 0.0;
            sy.phraseMoras = totalMorasInPhrase;
            sy.downstepLevel = catathesisSteps;
            sy.devoiced = false;
            if (sy.moraPitches.includes('H*'))
                seenAccentInCurrentAp = true;
        }
        // Pass 2: Context-sensitive High-Vowel Devoicing ([i̥, ɯ̥])
        let prevDevoiced = false;
        for (let i = 0; i < totalSyls; i++) {
            const sy = phr[i];
            if (devoicingEnabled &&
                !prevDevoiced &&
                totalMorasInPhrase >= 2 &&
                sy.unitType === 'cv' &&
                !sy.long &&
                (sy.vowel === 'i' || sy.vowel === 'u') &&
                VOICELESS_OBSTRUENTS.has(sy.cons)) {
                const vowelPitch = sy.moraPitches[sy.moraPitches.length - 1];
                const isLowMora = vowelPitch === 'L';
                const nextSy = phr[i + 1];
                const prevSy = i > 0 ? phr[i - 1] : null;
                const beforeVoiceless = Boolean(nextSy &&
                    nextSy.unitType === 'cv' &&
                    !nextSy.geminate &&
                    VOICELESS_OBSTRUENTS.has(nextSy.cons));
                const isFinalSu = Boolean(sy.isPhraseFinal && sy.cons === 's' && sy.vowel === 'u' && i > 0 && !sy.isQuestionFinal);
                const isCopulaBeforeParticle = sy.cons === 's' &&
                    sy.vowel === 'u' &&
                    Boolean(prevSy && (prevSy.romaji === 'de' || prevSy.romaji === 'ma')) &&
                    Boolean(nextSy &&
                        nextSy.isPhraseFinal &&
                        (nextSy.romaji === 'ne' || nextSy.romaji === 'yo' || nextSy.romaji === 'ka'));
                if (isLowMora && (beforeVoiceless || isFinalSu || isCopulaBeforeParticle)) {
                    sy.devoiced = true;
                }
            }
            prevDevoiced = Boolean(sy.devoiced);
        }
    }
}
