/**
 * klatt-lf-synth — Built-in Tokyo Pitch Accent Lexicon, Kanji Normalizer &
 * Pluggable External Japanese Lexicon / Accent-Kernel Hook
 */
let externalLexiconResolver = null;
/**
 * Register a pluggable external Japanese lexicon / morphological reading &
 * pitch-accent resolver (e.g., Kuromoji, UniDic, or custom domain glossary).
 * Pass `null` to clear and revert to built-in rules.
 */
export function registerJapaneseLexicon(resolver) {
    if (resolver === null || resolver === undefined) {
        externalLexiconResolver = null;
        return;
    }
    if (typeof resolver !== 'function') {
        throw new TypeError('registerJapaneseLexicon expects a resolver function or null.');
    }
    externalLexiconResolver = resolver;
}
/**
 * Clear any registered external Japanese lexicon resolver.
 */
export function clearJapaneseLexicon() {
    externalLexiconResolver = null;
}
/**
 * Retrieve the currently active external Japanese lexicon resolver, or `null`.
 */
export function getJapaneseLexicon() {
    return externalLexiconResolver;
}
export function katakanaToHiraganaPreserveChoon(str) {
    let out = '';
    for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        if (str[i] === 'ヴ') {
            out += 'ゔ';
        }
        else if (code >= 0x30a1 && code <= 0x30f6) {
            out += String.fromCharCode(code - 0x60);
        }
        else {
            out += str[i];
        }
    }
    return out;
}
export const KANA_DIGRAPHS = Object.freeze(Object.assign(Object.create(null), {
    きゃ: ['kj', 'a', 'kya'], きゅ: ['kj', 'u', 'kyu'], きょ: ['kj', 'o', 'kyo'],
    ぎゃ: ['gj', 'a', 'gya'], ぎゅ: ['gj', 'u', 'gyu'], ぎょ: ['gj', 'o', 'gyo'],
    しゃ: ['ɕ', 'a', 'sha'], しゅ: ['ɕ', 'u', 'shu'], しょ: ['ɕ', 'o', 'sho'],
    じゃ: ['dʑ', 'a', 'ja'], じゅ: ['dʑ', 'u', 'ju'], じょ: ['dʑ', 'o', 'jo'],
    ぢゃ: ['dʑ', 'a', 'ja'], ぢゅ: ['dʑ', 'u', 'ju'], ぢょ: ['dʑ', 'o', 'jo'],
    ちゃ: ['tɕ', 'a', 'cha'], ちゅ: ['tɕ', 'u', 'chu'], ちょ: ['tɕ', 'o', 'cho'],
    にゃ: ['ɲ', 'a', 'nya'], にゅ: ['ɲ', 'u', 'nyu'], にょ: ['ɲ', 'o', 'nyo'],
    ひゃ: ['ç', 'a', 'hya'], ひゅ: ['ç', 'u', 'hyu'], ひょ: ['ç', 'o', 'hyo'],
    びゃ: ['bj', 'a', 'bya'], びゅ: ['bj', 'u', 'byu'], びょ: ['bj', 'o', 'byo'],
    ぴゃ: ['pj', 'a', 'pya'], ぴゅ: ['pj', 'u', 'pyu'], ぴょ: ['pj', 'o', 'pyo'],
    みゃ: ['mj', 'a', 'mya'], みゅ: ['mj', 'u', 'myu'], みょ: ['mj', 'o', 'myo'],
    りゃ: ['ɾj', 'a', 'rya'], りゅ: ['ɾj', 'u', 'ryu'], りょ: ['ɾj', 'o', 'ryo'],
    ふぁ: ['ɸ', 'a', 'fa'], ふぃ: ['ɸ', 'i', 'fi'], ふぇ: ['ɸ', 'e', 'fe'], ふぉ: ['ɸ', 'o', 'fo'],
    てぃ: ['t', 'i', 'ti'], でぃ: ['d', 'i', 'di'], とぅ: ['t', 'u', 'tu'], どぅ: ['d', 'u', 'du'],
    しぇ: ['ɕ', 'e', 'she'], じぇ: ['dʑ', 'e', 'je'], ちぇ: ['tɕ', 'e', 'che'],
    うぃ: ['w', 'i', 'wi'], うぇ: ['w', 'e', 'we'], うぉ: ['w', 'o', 'wo'],
    ゔぁ: ['b', 'a', 'va'], ゔぃ: ['b', 'i', 'vi'], ゔぇ: ['b', 'e', 've'], ゔぉ: ['b', 'o', 'vo'],
}));
export const KANA_MONOGRAPHS = Object.freeze(Object.assign(Object.create(null), {
    あ: ['zero', 'a', 'a'], い: ['zero', 'i', 'i'], う: ['zero', 'u', 'u'], え: ['zero', 'e', 'e'], お: ['zero', 'o', 'o'],
    か: ['k', 'a', 'ka'], き: ['k', 'i', 'ki'], く: ['k', 'u', 'ku'], け: ['k', 'e', 'ke'], こ: ['k', 'o', 'ko'],
    が: ['g', 'a', 'ga'], ぎ: ['g', 'i', 'gi'], ぐ: ['g', 'u', 'gu'], げ: ['g', 'e', 'ge'], ご: ['g', 'o', 'go'],
    さ: ['s', 'a', 'sa'], し: ['ɕ', 'i', 'shi'], す: ['s', 'u', 'su'], せ: ['s', 'e', 'se'], そ: ['s', 'o', 'so'],
    ざ: ['dz', 'a', 'za'], じ: ['dʑ', 'i', 'ji'], ず: ['dz', 'u', 'zu'], ぜ: ['dz', 'e', 'ze'], ぞ: ['dz', 'o', 'zo'],
    た: ['t', 'a', 'ta'], ち: ['tɕ', 'i', 'chi'], つ: ['ts', 'u', 'tsu'], て: ['t', 'e', 'te'], と: ['t', 'o', 'to'],
    だ: ['d', 'a', 'da'], ぢ: ['dʑ', 'i', 'ji'], づ: ['dz', 'u', 'zu'], で: ['d', 'e', 'de'], ど: ['d', 'o', 'do'],
    な: ['n', 'a', 'na'], に: ['ɲ', 'i', 'ni'], ぬ: ['n', 'u', 'nu'], ね: ['n', 'e', 'ne'], の: ['n', 'o', 'no'],
    は: ['h', 'a', 'ha'], ひ: ['ç', 'i', 'hi'], ふ: ['ɸ', 'u', 'fu'], へ: ['h', 'e', 'he'], ほ: ['h', 'o', 'ho'],
    ば: ['b', 'a', 'ba'], び: ['b', 'i', 'bi'], ぶ: ['b', 'u', 'bu'], べ: ['b', 'e', 'be'], ぼ: ['b', 'o', 'bo'],
    ぱ: ['p', 'a', 'pa'], ぴ: ['p', 'i', 'pi'], ぷ: ['p', 'u', 'pu'], ぺ: ['p', 'e', 'pe'], ぽ: ['p', 'o', 'po'],
    ま: ['m', 'a', 'ma'], み: ['m', 'i', 'mi'], む: ['m', 'u', 'mu'], め: ['m', 'e', 'me'], も: ['m', 'o', 'mo'],
    や: ['j', 'a', 'ya'], ゆ: ['j', 'u', 'yu'], よ: ['j', 'o', 'yo'],
    ら: ['ɾ', 'a', 'ra'], り: ['ɾ', 'i', 'ri'], る: ['ɾ', 'u', 'ru'], れ: ['ɾ', 'e', 're'], ろ: ['ɾ', 'o', 'ro'],
    わ: ['w', 'a', 'wa'], ゐ: ['zero', 'i', 'i'], ゑ: ['zero', 'e', 'e'], を: ['zero', 'o', 'o'],
    ゔ: ['b', 'u', 'vu'],
    ぁ: ['zero', 'a', 'a'], ぃ: ['zero', 'i', 'i'], ぅ: ['zero', 'u', 'u'], ぇ: ['zero', 'e', 'e'], ぉ: ['zero', 'o', 'o'],
}));
export const ROMAJI_CV_TABLE = Object.freeze([
    ['shya', 'ɕ', 'a', 'しゃ', 'sha'], ['shyu', 'ɕ', 'u', 'しゅ', 'shu'], ['shyo', 'ɕ', 'o', 'しょ', 'sho'],
    ['chya', 'tɕ', 'a', 'ちゃ', 'cha'], ['chyu', 'tɕ', 'u', 'ちゅ', 'chu'], ['chyo', 'tɕ', 'o', 'ちょ', 'cho'],
    ['kya', 'kj', 'a', 'きゃ', 'kya'], ['kyu', 'kj', 'u', 'きゅ', 'kyu'], ['kyo', 'kj', 'o', 'きょ', 'kyo'],
    ['gya', 'gj', 'a', 'ぎゃ', 'gya'], ['gyu', 'gj', 'u', 'ぎゅ', 'gyu'], ['gyo', 'gj', 'o', 'ぎょ', 'gyo'],
    ['sha', 'ɕ', 'a', 'しゃ', 'sha'], ['shu', 'ɕ', 'u', 'しゅ', 'shu'], ['sho', 'ɕ', 'o', 'しょ', 'sho'], ['she', 'ɕ', 'e', 'しぇ', 'she'], ['shi', 'ɕ', 'i', 'し', 'shi'],
    ['sya', 'ɕ', 'a', 'しゃ', 'sha'], ['syu', 'ɕ', 'u', 'しゅ', 'shu'], ['syo', 'ɕ', 'o', 'しょ', 'sho'],
    ['cha', 'tɕ', 'a', 'ちゃ', 'cha'], ['chu', 'tɕ', 'u', 'ちゅ', 'chu'], ['cho', 'tɕ', 'o', 'ちょ', 'cho'], ['che', 'tɕ', 'e', 'ちぇ', 'che'], ['chi', 'tɕ', 'i', 'ち', 'chi'],
    ['tya', 'tɕ', 'a', 'ちゃ', 'cha'], ['tyu', 'tɕ', 'u', 'ちゅ', 'chu'], ['tyo', 'tɕ', 'o', 'ちょ', 'cho'],
    ['cya', 'tɕ', 'a', 'ちゃ', 'cha'], ['cyu', 'tɕ', 'u', 'ちゅ', 'chu'], ['cyo', 'tɕ', 'o', 'ちょ', 'cho'],
    ['tsu', 'ts', 'u', 'つ', 'tsu'], ['tsa', 'ts', 'a', 'つぁ', 'tsa'], ['tsi', 'ts', 'i', 'つぃ', 'tsi'], ['tse', 'ts', 'e', 'つぇ', 'tse'], ['tso', 'ts', 'o', 'つぉ', 'tso'],
    ['jya', 'dʑ', 'a', 'じゃ', 'ja'], ['jyu', 'dʑ', 'u', 'じゅ', 'ju'], ['jyo', 'dʑ', 'o', 'じょ', 'jo'],
    ['zya', 'dʑ', 'a', 'じゃ', 'ja'], ['zyu', 'dʑ', 'u', 'じゅ', 'ju'], ['zyo', 'dʑ', 'o', 'じょ', 'jo'],
    ['dya', 'dʑ', 'a', 'ぢゃ', 'ja'], ['dyu', 'dʑ', 'u', 'ぢゅ', 'ju'], ['dyo', 'dʑ', 'o', 'ぢょ', 'jo'],
    ['nya', 'ɲ', 'a', 'にゃ', 'nya'], ['nyu', 'ɲ', 'u', 'にゅ', 'nyu'], ['nyo', 'ɲ', 'o', 'にょ', 'nyo'],
    ['hya', 'ç', 'a', 'ひゃ', 'hya'], ['hyu', 'ç', 'u', 'ひゅ', 'hyu'], ['hyo', 'ç', 'o', 'ひょ', 'hyo'],
    ['bya', 'bj', 'a', 'びゃ', 'bya'], ['byu', 'bj', 'u', 'びゅ', 'byu'], ['byo', 'bj', 'o', 'びょ', 'byo'],
    ['pya', 'pj', 'a', 'ぴゃ', 'pya'], ['pyu', 'pj', 'u', 'ぴゅ', 'pyu'], ['pyo', 'pj', 'o', 'ぴょ', 'pyo'],
    ['mya', 'mj', 'a', 'みゃ', 'mya'], ['myu', 'mj', 'u', 'みゅ', 'myu'], ['myo', 'mj', 'o', 'みょ', 'myo'],
    ['rya', 'ɾj', 'a', 'りゃ', 'rya'], ['ryu', 'ɾj', 'u', 'りゅ', 'ryu'], ['ryo', 'ɾj', 'o', 'りょ', 'ryo'],
    ['ja', 'dʑ', 'a', 'じゃ', 'ja'], ['ju', 'dʑ', 'u', 'じゅ', 'ju'], ['jo', 'dʑ', 'o', 'じょ', 'jo'], ['je', 'dʑ', 'e', 'じぇ', 'je'], ['ji', 'dʑ', 'i', 'じ', 'ji'],
    ['ka', 'k', 'a', 'か', 'ka'], ['ki', 'k', 'i', 'き', 'ki'], ['ku', 'k', 'u', 'く', 'ku'], ['ke', 'k', 'e', 'け', 'ke'], ['ko', 'k', 'o', 'こ', 'ko'],
    ['ga', 'g', 'a', 'が', 'ga'], ['gi', 'g', 'i', 'ぎ', 'gi'], ['gu', 'g', 'u', 'ぐ', 'gu'], ['ge', 'g', 'e', 'げ', 'ge'], ['go', 'g', 'o', 'ご', 'go'],
    ['sa', 's', 'a', 'さ', 'sa'], ['si', 'ɕ', 'i', 'し', 'shi'], ['su', 's', 'u', 'す', 'su'], ['se', 's', 'e', 'せ', 'se'], ['so', 's', 'o', 'そ', 'so'],
    ['za', 'dz', 'a', 'ざ', 'za'], ['zi', 'dʑ', 'i', 'じ', 'ji'], ['zu', 'dz', 'u', 'ず', 'zu'], ['ze', 'dz', 'e', 'ぜ', 'ze'], ['zo', 'dz', 'o', 'ぞ', 'zo'],
    ['ta', 't', 'a', 'た', 'ta'], ['ti', 'tɕ', 'i', 'ち', 'chi'], ['tu', 'ts', 'u', 'つ', 'tsu'], ['te', 't', 'e', 'て', 'te'], ['to', 't', 'o', 'と', 'to'],
    ['da', 'd', 'a', 'だ', 'da'], ['di', 'dʑ', 'i', 'ぢ', 'ji'], ['du', 'dz', 'u', 'づ', 'zu'], ['de', 'd', 'e', 'で', 'de'], ['do', 'd', 'o', 'ど', 'do'],
    ['na', 'n', 'a', 'な', 'na'], ['ni', 'ɲ', 'i', 'に', 'ni'], ['nu', 'n', 'u', 'ぬ', 'nu'], ['ne', 'n', 'e', 'ね', 'ne'], ['no', 'n', 'o', 'の', 'no'],
    ['ha', 'h', 'a', 'は', 'ha'], ['hi', 'ç', 'i', 'ひ', 'hi'], ['hu', 'ɸ', 'u', 'ふ', 'fu'], ['he', 'h', 'e', 'へ', 'he'], ['ho', 'h', 'o', 'ほ', 'ho'],
    ['fa', 'ɸ', 'a', 'ふぁ', 'fa'], ['fi', 'ɸ', 'i', 'ふぃ', 'fi'], ['fu', 'ɸ', 'u', 'ふ', 'fu'], ['fe', 'ɸ', 'e', 'ふぇ', 'fe'], ['fo', 'ɸ', 'o', 'ふぉ', 'fo'],
    ['ba', 'b', 'a', 'ば', 'ba'], ['bi', 'b', 'i', 'び', 'bi'], ['bu', 'b', 'u', 'ぶ', 'bu'], ['be', 'b', 'e', 'べ', 'be'], ['bo', 'b', 'o', 'ぼ', 'bo'],
    ['pa', 'p', 'a', 'ぱ', 'pa'], ['pi', 'p', 'i', 'ぴ', 'pi'], ['pu', 'p', 'u', 'ぷ', 'pu'], ['pe', 'p', 'e', 'ぺ', 'pe'], ['po', 'p', 'o', 'ぽ', 'po'],
    ['ma', 'm', 'a', 'ま', 'ma'], ['mi', 'm', 'i', 'み', 'mi'], ['mu', 'm', 'u', 'む', 'mu'], ['me', 'm', 'e', 'め', 'me'], ['mo', 'm', 'o', 'も', 'mo'],
    ['ya', 'j', 'a', 'や', 'ya'], ['yu', 'j', 'u', 'ゆ', 'yu'], ['yo', 'j', 'o', 'よ', 'yo'],
    ['ra', 'ɾ', 'a', 'ら', 'ra'], ['ri', 'ɾ', 'i', 'り', 'ri'], ['ru', 'ɾ', 'u', 'る', 'ru'], ['re', 'ɾ', 'e', 'れ', 're'], ['ro', 'ɾ', 'o', 'ろ', 'ro'],
    ['la', 'ɾ', 'a', 'ら', 'ra'], ['li', 'ɾ', 'i', 'り', 'ri'], ['lu', 'ɾ', 'u', 'る', 'ru'], ['le', 'ɾ', 'e', 'れ', 're'], ['lo', 'ɾ', 'o', 'ろ', 'ro'],
    ['wa', 'w', 'a', 'わ', 'wa'], ['wi', 'w', 'i', 'うぃ', 'wi'], ['we', 'w', 'e', 'うぇ', 'we'], ['wo', 'zero', 'o', 'を', 'o'],
    ['va', 'b', 'a', 'ゔぁ', 'va'], ['vi', 'b', 'i', 'ゔぃ', 'vi'], ['vu', 'b', 'u', 'ゔ', 'vu'], ['ve', 'b', 'e', 'ゔぇ', 've'], ['vo', 'b', 'o', 'ゔぉ', 'vo'],
    ['a', 'zero', 'a', 'あ', 'a'], ['i', 'zero', 'i', 'い', 'i'], ['u', 'zero', 'u', 'う', 'u'], ['e', 'zero', 'e', 'え', 'e'], ['o', 'zero', 'o', 'お', 'o'],
]);
export const MACRON_MAP = Object.freeze(Object.assign(Object.create(null), {
    ā: 'a', â: 'a',
    ī: 'i', î: 'i',
    ū: 'u', û: 'u',
    ē: 'e', ê: 'e',
    ō: 'o', ô: 'o',
}));
export const ACCENT_CHARS = new Set(["'", '’', '↓', '＼', '˥', '*']);
export const JAPANESE_KANJI_RE = /\p{Script=Han}/u;
export const JAPANESE_KANJI_GLOBAL_RE = /\p{Script=Han}/gu;
const EXPLICIT_ACCENT_MARKER_RE = /['’↓＼˥*=]/;
export const KANJI_PHRASE_REPLACEMENTS = Object.freeze([
    ['おはようございます', "おはよ=う ございま'す"],
    ['ありがとうございます', "あり'がとう ございま'す"],
    ['ありがとうございました', "あり'がとう ございま'した"],
    ['こんにちは', 'こんにちは='],
    ['こんばんは', 'こんばんは='],
    ['いい天気ですね', "い'い て'んきですね"],
    ['いい天気', "い'い て'んき"],
    ['天気', "て'んき"],
    ['元気', "げ'んき"],
    ['先生', "せんせ'い"],
    ['学生', 'がくせい='],
    ['日本語', 'にほんご='],
    ['東京', 'とうきょう='],
    ['新幹線', "しんか'んせん"],
    ['行きます', "いきま'す"],
    ['咲きました', "さきま'した"],
    ['綺麗', "き'れい"],
    ['桜', 'さくら='],
    ['散歩', 'さんぽ='],
    ['案内', 'あんない='],
    ['日本', "にほ'ん"],
    ['今日', "きょ'う"],
    ['明日', "あした'"],
    ['毎日', "ま'いにち"],
    ['大学', 'だいがく='],
    ['電車', 'でんしゃ='],
    ['好き', "すき'"],
    ['春', "は'る"],
    ['夏', "なつ'"],
    ['秋', "あ'き"],
    ['冬', "ふゆ'"],
    ['雨', "あ'め"],
    ['飴', 'あめ='],
    ['箸', "は'し"],
    ['橋', "はし'"],
    ['端', 'はし='],
    ['柿', 'かき='],
    ['牡蠣', "か'き"],
]);
export const KANJI_PHRASE_REPLACEMENTS_SORTED = Object.freeze([...KANJI_PHRASE_REPLACEMENTS].sort((a, b) => b[0].length - a[0].length));
export const TOKYO_ACCENT_LEXICON = new Map([
    ['こんにちは', { accent: 0, finalWa: true }],
    ['こんばんは', { accent: 0, finalWa: true }],
    ['わたしは', { accent: 0, finalWa: true }],
    ['きょうは', { accent: 1, finalWa: true }],
    ['これは', { accent: 0, finalWa: true }],
    ['それは', { accent: 0, finalWa: true }],
    ['ありがとうございます', { split: ["あり'がとう", "ございま'す"] }],
    ['さくらがきれいにさきました', { split: ['さくら=が', "き'れいに", "さきま'した"] }],
    ['とうきょうからしんかんせんでいきます', { split: ['とうきょう=から', "しんか'んせんで", "いきま'す"] }],
    ['ありがとう', { accent: 2 }],
    ['ございます', { accent: 4 }],
    ['ございました', { accent: 4 }],
    ['おはよう', { accent: 0 }],
    ['さようなら', { accent: 4 }],
    ['すみません', { accent: 4 }],
    ['てんきですね', { accent: 1 }],
    ['てんき', { accent: 1 }],
    ['げんき', { accent: 1 }],
    ['きれい', { accent: 1 }],
    ['きれいに', { accent: 1 }],
    ['さくら', { accent: 0 }],
    ['さくらが', { accent: 0 }],
    ['さきました', { accent: 3 }],
    ['いきます', { accent: 3 }],
    ['いきました', { accent: 3 }],
    ['たべます', { accent: 3 }],
    ['のみます', { accent: 3 }],
    ['しんかんせん', { accent: 3 }],
    ['しんかんせんで', { accent: 3 }],
    ['とうきょう', { accent: 0 }],
    ['とうきょうから', { accent: 0 }],
    ['にほんご', { accent: 0 }],
    ['にほん', { accent: 2 }],
    ['せんせい', { accent: 3 }],
    ['がくせい', { accent: 0 }],
    ['さんぽ', { accent: 0 }],
    ['あんない', { accent: 3 }],
    ['おばさん', { accent: 0 }],
    ['おばあさん', { accent: 2 }],
    ['おじさん', { accent: 0 }],
    ['おじいさん', { accent: 2 }],
    ['おねえさん', { accent: 2 }],
    ['おにいさん', { accent: 2 }],
    ['きて', { accent: 1 }],
    ['きって', { accent: 0 }],
    ['さか', { accent: 2 }],
    ['さっか', { accent: 0 }],
    ['ざし', { accent: 1 }],
    ['ざっし', { accent: 0 }],
    ['かき', { accent: 0 }],
    ['がき', { accent: 0 }],
    ['すき', { accent: 2 }],
    ['すきです', { accent: 2 }],
    ['です', { accent: 1 }],
    ['ですね', { accent: 1 }],
    ['ます', { accent: 1 }],
    ['ました', { accent: 1 }],
    ['いい', { accent: 1 }],
    ['はる', { accent: 1 }],
    ['なつ', { accent: 2 }],
    ['あき', { accent: 1 }],
    ['ふゆ', { accent: 2 }],
    ['あめ', { accent: 0 }],
    ['はし', { accent: 0 }],
    ['らりるれろ', { accent: 0 }],
    ['あいうえお', { accent: 0 }],
    ['こーひー', { accent: 3 }],
    ['らーめん', { accent: 1 }],
]);
function insertAccentMarkerIntoKana(clean, accent) {
    if (accent === 0)
        return `${clean}=`;
    if (accent < 0)
        return clean;
    if (/^[a-zA-ZāīūēōâîûêôĀĪŪĒŌ\-]+$/.test(clean)) {
        const s = clean.toLowerCase();
        const moraEndOffsets = [];
        let i = 0;
        while (i < s.length) {
            const ch = s[i];
            if (ch === '-') {
                moraEndOffsets.push(i + 1);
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
                    'kstpzdgbcfhj'.includes(normRest[0]))) {
                moraEndOffsets.push(i + 1);
                i += 1;
                continue;
            }
            if (ch === 'm' && i + 1 < s.length && 'bpm'.includes(s[i + 1])) {
                moraEndOffsets.push(i + 1);
                i += 1;
                continue;
            }
            if (ch === 'n') {
                const nextCh = s[i + 1] ?? '';
                const nextNorm = MACRON_MAP[nextCh] ?? nextCh;
                if (!nextCh || !'aiueoy'.includes(nextNorm)) {
                    moraEndOffsets.push(i + 1);
                    i += 1;
                    continue;
                }
            }
            let matched = null;
            for (const entry of ROMAJI_CV_TABLE) {
                if (normRest.startsWith(entry[0])) {
                    matched = entry;
                    break;
                }
            }
            if (matched) {
                const pat = matched[0];
                const hadMacron = macronAtPos.has(pat.length - 1);
                const endPos = i + pat.length;
                moraEndOffsets.push(endPos);
                if (hadMacron) {
                    moraEndOffsets.push(endPos);
                }
                i = endPos;
            }
            else {
                i++;
            }
        }
        if (moraEndOffsets.length === 0)
            return clean;
        const idx = Math.min(accent, moraEndOffsets.length) - 1;
        const splitPos = moraEndOffsets[idx];
        return `${clean.slice(0, splitPos)}'${clean.slice(splitPos)}`;
    }
    const origChars = Array.from(clean);
    const hiraChars = Array.from(katakanaToHiraganaPreserveChoon(clean));
    const moraEndIndices = [];
    let i = 0;
    while (i < hiraChars.length) {
        const ch = hiraChars[i];
        const two = i + 1 < hiraChars.length ? ch + hiraChars[i + 1] : '';
        if (two && KANA_DIGRAPHS[two]) {
            moraEndIndices.push(i + 2);
            i += 2;
            continue;
        }
        if (ch === 'っ' || ch === 'ん' || ch === 'ー' || KANA_MONOGRAPHS[ch]) {
            moraEndIndices.push(i + 1);
            i += 1;
            continue;
        }
        i += 1;
    }
    if (moraEndIndices.length === 0)
        return clean;
    const targetIdx = Math.min(accent, moraEndIndices.length) - 1;
    const splitIdx = moraEndIndices[targetIdx];
    return `${origChars.slice(0, splitIdx).join('')}'${origChars.slice(splitIdx).join('')}`;
}
export function formatJapaneseLexiconResult(result) {
    if (typeof result === 'string') {
        const trimmed = result.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    if (result && typeof result === 'object' && typeof result.kana === 'string') {
        const rawKana = result.kana.trim();
        if (!rawKana)
            return null;
        if (result.accent === null || result.accent === undefined) {
            return rawKana;
        }
        if (typeof result.accent === 'number' && Number.isFinite(result.accent)) {
            const clean = rawKana.replace(/['’↓＼˥*=]/g, '');
            if (!clean)
                return null;
            return insertAccentMarkerIntoKana(clean, Math.trunc(result.accent));
        }
        return rawKana;
    }
    return null;
}
export function preprocessKanjiAndSplits(raw) {
    let s = String(raw || '');
    for (const [k, v] of KANJI_PHRASE_REPLACEMENTS_SORTED) {
        if (!s.includes(k))
            continue;
        const kChars = Array.from(k);
        const startsWithKanji = JAPANESE_KANJI_RE.test(kChars[0]);
        const endsWithKanji = JAPANESE_KANJI_RE.test(kChars[kChars.length - 1]);
        let out = '';
        let pos = 0;
        while (pos < s.length) {
            const idx = s.indexOf(k, pos);
            if (idx < 0) {
                out += s.slice(pos);
                break;
            }
            const prevChar = idx > 0 ? s[idx - 1] : '';
            const nextChar = idx + k.length < s.length ? s[idx + k.length] : '';
            const leftBlocked = Boolean(startsWithKanji && prevChar && JAPANESE_KANJI_RE.test(prevChar));
            const rightBlocked = Boolean(endsWithKanji && nextChar && JAPANESE_KANJI_RE.test(nextChar));
            if (leftBlocked || rightBlocked) {
                out += s.slice(pos, idx + 1);
                pos = idx + 1;
            }
            else {
                out += s.slice(pos, idx) + v;
                pos = idx + k.length;
            }
        }
        s = out;
    }
    return s;
}
export function expandKnownConnectedPhrases(word) {
    const cleanHira = katakanaToHiraganaPreserveChoon(word).replace(/['’↓＼˥*=]/g, '');
    const entry = TOKYO_ACCENT_LEXICON.get(cleanHira);
    if (entry && entry.split && !EXPLICIT_ACCENT_MARKER_RE.test(word)) {
        return entry.split;
    }
    return [word];
}
function assertNoUnsupportedKanji(text) {
    const unsupportedKanji = text.match(JAPANESE_KANJI_GLOBAL_RE);
    if (unsupportedKanji && unsupportedKanji.length > 0) {
        const uniq = Array.from(new Set(unsupportedKanji)).slice(0, 4);
        throw new Error(`暂不支持该日语汉字（如“${uniq.join('”“')}”），请改用平假名、片假名或罗马音输入。`);
    }
}
/**
 * Resolve a single whitespace/punctuation-free surface chunk into accent-marked
 * sub-words, prioritizing the registered external lexicon (if any) and falling
 * back smoothly to the built-in Tokyo accent & core Kanji tables.
 */
export function resolveSurfaceChunkToSubWords(chunk) {
    const resolver = externalLexiconResolver;
    if (!resolver) {
        const prepped = preprocessKanjiAndSplits(chunk);
        assertNoUnsupportedKanji(prepped);
        const out = [];
        for (const piece of prepped.trim().split(/\s+/).filter(Boolean)) {
            for (const sw of expandKnownConnectedPhrases(piece)) {
                out.push(sw);
            }
        }
        return out;
    }
    // 1. Direct lookup on the surface chunk when no explicit inline marker is present
    if (!EXPLICIT_ACCENT_MARKER_RE.test(chunk)) {
        const directRes = resolver(chunk);
        if (directRes !== null && directRes !== undefined) {
            const formatted = formatJapaneseLexiconResult(directRes);
            if (formatted !== null) {
                const prepped = JAPANESE_KANJI_RE.test(formatted)
                    ? preprocessKanjiAndSplits(formatted)
                    : formatted;
                assertNoUnsupportedKanji(prepped);
                return prepped.trim().split(/\s+/).filter(Boolean);
            }
        }
    }
    // 2. Pure Kana / Romaji chunk with null/undefined external result -> built-in fallback
    if (!JAPANESE_KANJI_RE.test(chunk)) {
        const prepped = preprocessKanjiAndSplits(chunk);
        assertNoUnsupportedKanji(prepped);
        const out = [];
        for (const piece of prepped.trim().split(/\s+/).filter(Boolean)) {
            for (const sw of expandKnownConnectedPhrases(piece)) {
                out.push(sw);
            }
        }
        return out;
    }
    // 3. Mixed Kanji+Kana chunk: longest-match scan with external priority -> built-in fallback
    const chars = Array.from(chunk);
    let assembled = '';
    let pos = 0;
    while (pos < chars.length) {
        let matchedText = null;
        let matchedEnd = pos;
        for (let end = chars.length; end > pos; end--) {
            if (pos === 0 && end === chars.length && !EXPLICIT_ACCENT_MARKER_RE.test(chunk)) {
                continue;
            }
            const candidate = chars.slice(pos, end).join('');
            if (!JAPANESE_KANJI_RE.test(candidate) || EXPLICIT_ACCENT_MARKER_RE.test(candidate)) {
                continue;
            }
            const extRes = resolver(candidate);
            if (extRes !== null && extRes !== undefined) {
                const formatted = formatJapaneseLexiconResult(extRes);
                if (formatted !== null) {
                    matchedText = formatted;
                    matchedEnd = end;
                    break;
                }
            }
        }
        if (matchedText === null && JAPANESE_KANJI_RE.test(chars[pos])) {
            for (const [k, v] of KANJI_PHRASE_REPLACEMENTS_SORTED) {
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
                    matchedText = v;
                    matchedEnd = pos + kChars.length;
                    break;
                }
            }
        }
        if (matchedText !== null) {
            if (assembled.length > 0 && !assembled.endsWith(' ')) {
                assembled += ' ';
            }
            assembled += matchedText;
            pos = matchedEnd;
        }
        else {
            assembled += chars[pos];
            pos += 1;
        }
    }
    assertNoUnsupportedKanji(assembled);
    const out = [];
    for (const piece of assembled.trim().split(/\s+/).filter(Boolean)) {
        for (const sw of expandKnownConnectedPhrases(piece)) {
            out.push(sw);
        }
    }
    return out;
}
