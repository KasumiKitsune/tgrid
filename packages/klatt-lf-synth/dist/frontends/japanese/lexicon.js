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
    ['科学者', "かが'くしゃ"],
    ['科学', "か'がく"],
    ['作りました', "つくりま'した"],
    ['作ります', "つくりま'す"],
    ['食べませんか', "たべませ'んか"],
    ['飲みませんか', "のみませ'んか"],
    ['行きませんか', "いきませ'んか"],
    ['複雑な', 'ふくざつ=な'],
    ['複雑', 'ふくざつ='],
    ['実験', 'じっけ=ん'],
    ['資料', "し'りょう"],
    ['一緒に', 'いっしょ=に'],
    ['一緒', 'いっしょ='],
    ['比べて', 'くらべ=て'],
    ['比べる', 'くらべ=る'],
    ['買った', 'かった='],
    ['買う', 'かう='],
    ['持って', "も'って"],
    ['持つ', "も'つ"],
    ['降りました', "ふりま'した"],
    ['降る', "ふ'る"],
    ['前に', "ま'えに"],
    ['近く', "ちか'く"],
    ['近い', "ちか'い"],
    ['甘い', 'あまい='],
    ['三つ', "みっつ'"],
    ['一つ', "ひと'つ"],
    ['二つ', "ふた'つ"],
    ['四つ', "よっつ'"],
    ['五つ', "いつ'つ"],
    ['鏡', "かがみ'"],
    ['蟹', 'かに='],
    ['作る', "つく'る"],
    ['前', "ま'え"],
    ['百', "ひゃ'く"],
    ['おはようございます', "おはよ=う ございま'す"],
    ['ありがとうございます', "あり'がとう ございま'す"],
    ['ありがとうございました', "あり'がとう ございま'した"],
    ['こんにちは', 'こんにちは='],
    ['こんばんは', 'こんばんは='],
    ['いい天気ですね', "い'い て'んきですね"],
    ['いい天気', "い'い て'んき"],
    ['好きでした', "すき'でした"],
    ['好きです', "すき'です"],
    ['いいです', "い'いです"],
    ['元気です', "げ'んきです"],
    ['綺麗です', "き'れいです"],
    ['静かです', "し'ずかです"],
    ['富士山', "ふ'じさん"],
    ['新幹線', "しんか'んせん"],
    ['日本語', 'にほんご='],
    ['咲きました', "さきま'した"],
    ['咲きます', "さきま'す"],
    ['行きました', "いきま'した"],
    ['行きます', "いきま'す"],
    ['来ました', "きま'した"],
    ['来ます', "きま'す"],
    ['食べました', "たべま'した"],
    ['食べます', "たべま'す"],
    ['飲みました', "のみま'した"],
    ['飲みます', "のみま'す"],
    ['見ました', "みま'した"],
    ['見ます', "みま'す"],
    ['美味しい', "おいし'い"],
    ['新しい', "あたらし'い"],
    ['暖かい', "あたたか'い"],
    ['涼しい', "すずし'い"],
    ['大きい', "おおき'い"],
    ['小さい', "ちいさ'い"],
    ['大好き', "だ'いすき"],
    ['友達', 'ともだち='],
    ['家族', "か'ぞく"],
    ['会社', 'かいしゃ='],
    ['仕事', 'しごと='],
    ['音楽', "お'んがく"],
    ['映画', 'えいが='],
    ['天気', "て'んき"],
    ['元気', "げ'んき"],
    ['先生', "せんせ'い"],
    ['学生', 'がくせい='],
    ['東京', 'とうきょう='],
    ['綺麗', "き'れい"],
    ['静か', "し'ずか"],
    ['有名', 'ゆうめい='],
    ['桜', 'さくら='],
    ['散歩', 'さんぽ='],
    ['案内', "あんな'い"],
    ['日本', "にほ'ん"],
    ['今日', "きょ'う"],
    ['明日', "あした'"],
    ['毎日', "ま'いにち"],
    ['大学', 'だいがく='],
    ['電車', 'でんしゃ='],
    ['雑誌', 'ざっし='],
    ['作家', 'さっか='],
    ['切手', 'きって='],
    ['切符', 'きっぷ='],
    ['来て', "き'て"],
    ['来た', 'きた='],
    ['来る', "く'る"],
    ['行く', 'いく='],
    ['見る', "み'る"],
    ['食べる', "たべ'る"],
    ['飲む', "の'む"],
    ['咲く', 'さく='],
    ['高い', "たか'い"],
    ['暑い', "あつ'い"],
    ['寒い', "さむ'い"],
    ['津波', 'つなみ='],
    ['地図', "ち'ず"],
    ['七時', "しちじ'"],
    ['好き', "すき'"],
    ['私', 'わたし='],
    ['僕', "ぼ'く"],
    ['心', "こころ'"],
    ['空', "そ'ら"],
    ['花', "はな'"],
    ['山', "やま'"],
    ['川', "かわ'"],
    ['海', "う'み"],
    ['風', 'かぜ='],
    ['雪', "ゆき'"],
    ['月', "つき'"],
    ['水', 'みず='],
    ['お茶', 'おちゃ='],
    ['駅', "え'き"],
    ['車', 'くるま='],
    ['今', "い'ま"],
    ['朝', "あ'さ"],
    ['昼', "ひる'"],
    ['夜', "よ'る"],
    ['春', "は'る"],
    ['夏', "なつ'"],
    ['秋', "あ'き"],
    ['冬', "ふゆ'"],
    ['雨', "あ'め"],
    ['飴', 'あめ='],
    ['箸', "は'し"],
    ['橋', "はし'"],
    ['端', 'はし='],
    ['坂', "さか'"],
    ['柿', 'かき='],
    ['牡蠣', "か'き"],
]);
export const KANJI_PHRASE_REPLACEMENTS_SORTED = Object.freeze([...KANJI_PHRASE_REPLACEMENTS].sort((a, b) => b[0].length - a[0].length));
export const TOKYO_ACCENT_LEXICON = new Map([
    ['かがくしゃ', { accent: 3 }],
    ['かがく', { accent: 1 }],
    ['かがみ', { accent: 3 }],
    ['かに', { accent: 0 }],
    ['くらべて', { accent: 0 }],
    ['くらべる', { accent: 0 }],
    ['ふくざつな', { accent: 0 }],
    ['ふくざつ', { accent: 0 }],
    ['じっけん', { accent: 0 }],
    ['しりょう', { accent: 1 }],
    ['みっつ', { accent: 3 }],
    ['ひとつ', { accent: 2 }],
    ['ふたつ', { accent: 3 }],
    ['つくりました', { accent: 4 }],
    ['つくります', { accent: 4 }],
    ['つくる', { accent: 2 }],
    ['かった', { accent: 0 }],
    ['もって', { accent: 1 }],
    ['いっしょに', { accent: 0 }],
    ['いっしょ', { accent: 0 }],
    ['ふる', { accent: 1 }],
    ['まえに', { accent: 1 }],
    ['まえ', { accent: 1 }],
    ['ちかく', { accent: 2 }],
    ['ちかくで', { accent: 2 }],
    ['あまい', { accent: 0 }],
    ['たべませんか', { accent: 4 }],
    ['てすと', { accent: 1 }],
    ['てすとも', { accent: 1 }],
    ['きゃんせる', { accent: 1 }],
    ['ぱーせんと', { accent: 3 }],
    ['ひゃく', { accent: 2 }],
    ['しました', { accent: 3 }],
    ['になりました', { accent: 4 }],
    ['なりました', { accent: 3 }],
    ['あしたの', { accent: 0 }],
    ['はしの', { accent: 2 }],
    ['あめが', { accent: 1 }],
    ['あめを', { accent: 0 }],
    ['こんにちは', { accent: 0, finalWa: true }],
    ['こんばんは', { accent: 0, finalWa: true }],
    ['わたしは', { accent: 0, finalWa: true }],
    ['ぼくは', { accent: 1, finalWa: true }],
    ['きょうは', { accent: 1, finalWa: true }],
    ['あしたは', { accent: 3, finalWa: true }],
    ['これは', { accent: 0, finalWa: true }],
    ['それは', { accent: 0, finalWa: true }],
    ['あれは', { accent: 0, finalWa: true }],
    ['ここは', { accent: 0, finalWa: true }],
    ['そこは', { accent: 0, finalWa: true }],
    ['てんきは', { accent: 1, finalWa: true }],
    ['げんきは', { accent: 1, finalWa: true }],
    ['とうきょうは', { accent: 0, finalWa: true }],
    ['さくらは', { accent: 0, finalWa: true }],
    ['にほんは', { accent: 2, finalWa: true }],
    ['にほんごは', { accent: 0, finalWa: true }],
    ['ふじさんは', { accent: 1, finalWa: true }],
    ['では', { accent: 1, finalWa: true }],
    ['には', { accent: 1, finalWa: true }],
    ['とは', { accent: 1, finalWa: true }],
    ['ありがとうございます', { split: ["あり'がとう", "ございま'す"] }],
    ['ありがとうございました', { split: ["あり'がとう", "ございま'した"] }],
    ['おはようございます', { split: ['おはよ=う', "ございま'す"] }],
    ['さくらがきれいにさきました', { split: ['さくら=が', "き'れいに", "さきま'した"] }],
    ['とうきょうからしんかんせんでいきます', { split: ['とうきょう=から', "しんか'んせんで", "いきま'す"] }],
    ['ふじさんととうきょうのてんきはいいです', { split: ["ふ'じさんと", 'とうきょう=の', "て'んきは", "い'いです"] }],
    ['いいてんきですね', { split: ["い'い", "て'んきですね"] }],
    ['いいてんきです', { split: ["い'い", "て'んきです"] }],
    ['ありがとう', { accent: 2 }],
    ['ございます', { accent: 4 }],
    ['ございました', { accent: 4 }],
    ['おはよう', { accent: 0 }],
    ['さようなら', { accent: 4 }],
    ['すみません', { accent: 4 }],
    ['てんきですね', { accent: 1 }],
    ['てんきです', { accent: 1 }],
    ['てんき', { accent: 1 }],
    ['げんきです', { accent: 1 }],
    ['げんき', { accent: 1 }],
    ['きれいです', { accent: 1 }],
    ['きれいに', { accent: 1 }],
    ['きれい', { accent: 1 }],
    ['しずかです', { accent: 1 }],
    ['しずかに', { accent: 1 }],
    ['しずか', { accent: 1 }],
    ['さくら', { accent: 0 }],
    ['さくらが', { accent: 0 }],
    ['さきました', { accent: 3 }],
    ['さきます', { accent: 3 }],
    ['いきます', { accent: 3 }],
    ['いきました', { accent: 3 }],
    ['きます', { accent: 2 }],
    ['きました', { accent: 2 }],
    ['たべます', { accent: 3 }],
    ['たべました', { accent: 3 }],
    ['のみます', { accent: 3 }],
    ['のみました', { accent: 3 }],
    ['みます', { accent: 2 }],
    ['みました', { accent: 2 }],
    ['しんかんせん', { accent: 3 }],
    ['しんかんせんで', { accent: 3 }],
    ['とうきょう', { accent: 0 }],
    ['とうきょうの', { accent: 0 }],
    ['とうきょうから', { accent: 0 }],
    ['とうきょうに', { accent: 0 }],
    ['とうきょうへ', { accent: 0, finalE: true }],
    ['ふじさん', { accent: 1 }],
    ['ふじさんと', { accent: 1 }],
    ['ふじさんが', { accent: 1 }],
    ['ふじさんの', { accent: 1 }],
    ['にほんご', { accent: 0 }],
    ['にほん', { accent: 2 }],
    ['にほんへ', { accent: 2, finalE: true }],
    ['せんせい', { accent: 3 }],
    ['がくせい', { accent: 0 }],
    ['かいしゃ', { accent: 0 }],
    ['しごと', { accent: 0 }],
    ['ともだち', { accent: 0 }],
    ['かぞく', { accent: 1 }],
    ['おんがく', { accent: 1 }],
    ['えいが', { accent: 0 }],
    ['だいがく', { accent: 0 }],
    ['でんしゃ', { accent: 0 }],
    ['わたし', { accent: 0 }],
    ['ぼく', { accent: 1 }],
    ['はは', { accent: 1 }],
    ['ちち', { accent: 2 }],
    ['さんぽ', { accent: 0 }],
    ['あんない', { accent: 3 }],
    ['おばさん', { accent: 0 }],
    ['おばあさん', { accent: 2 }],
    ['おじさん', { accent: 0 }],
    ['おじいさん', { accent: 2 }],
    ['おねえさん', { accent: 2 }],
    ['おにいさん', { accent: 2 }],
    ['きて', { accent: 1 }],
    ['きた', { accent: 0 }],
    ['きって', { accent: 0 }],
    ['きっぷ', { accent: 0 }],
    ['さか', { accent: 2 }],
    ['さっか', { accent: 0 }],
    ['ざし', { accent: 1 }],
    ['ざっし', { accent: 0 }],
    ['かき', { accent: 0 }],
    ['がき', { accent: 0 }],
    ['ちず', { accent: 1 }],
    ['つなみ', { accent: 0 }],
    ['しちじ', { accent: 3 }],
    ['そら', { accent: 1 }],
    ['こころ', { accent: 3 }],
    ['やま', { accent: 2 }],
    ['かわ', { accent: 2 }],
    ['うみ', { accent: 1 }],
    ['はな', { accent: 2 }],
    ['かぜ', { accent: 0 }],
    ['ゆき', { accent: 2 }],
    ['みず', { accent: 0 }],
    ['おちゃ', { accent: 0 }],
    ['えき', { accent: 1 }],
    ['くるま', { accent: 0 }],
    ['すき', { accent: 2 }],
    ['だいすき', { accent: 1 }],
    ['すきです', { accent: 2 }],
    ['すきでした', { accent: 2 }],
    ['いいです', { accent: 1 }],
    ['いいでした', { accent: 1 }],
    ['おいしい', { accent: 3 }],
    ['あたらしい', { accent: 4 }],
    ['おおきい', { accent: 3 }],
    ['ちいさい', { accent: 3 }],
    ['たかい', { accent: 2 }],
    ['あつい', { accent: 2 }],
    ['さむい', { accent: 2 }],
    ['とても', { accent: 0 }],
    ['すごく', { accent: 2 }],
    ['すこし', { accent: 2 }],
    ['です', { accent: 1, isCopula: true }],
    ['でした', { accent: 1, isCopula: true }],
    ['ですね', { accent: 1, isCopula: true }],
    ['ですよ', { accent: 1, isCopula: true }],
    ['ですか', { accent: 1, isCopula: true }],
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
/**
 * Enclitic case, topic, binding, and conjunctive particles (sorted longest first)
 * that attach prosodically to the preceding noun/stem within a single Accentual Phrase.
 */
export const ENCLITIC_PARTICLES_SORTED = Object.freeze([
    { kana: 'からは', finalWa: true },
    { kana: 'までは', finalWa: true },
    { kana: 'でした', copula: true },
    { kana: 'ですね', copula: true },
    { kana: 'ですよ', copula: true },
    { kana: 'ですか', copula: true },
    { kana: 'には', finalWa: true },
    { kana: 'では', finalWa: true },
    { kana: 'とは', finalWa: true },
    { kana: 'へは', finalWa: true },
    { kana: 'にも' },
    { kana: 'でも' },
    { kana: 'から' },
    { kana: 'まで' },
    { kana: 'より' },
    { kana: 'だけ' },
    { kana: 'です', copula: true },
    { kana: 'は', finalWa: true },
    { kana: 'へ', finalE: true },
    { kana: 'が' },
    { kana: 'を' },
    { kana: 'に' },
    { kana: 'で' },
    { kana: 'と' },
    { kana: 'も' },
    { kana: 'の', flattenOdaka: true },
    { kana: 'や' },
    { kana: 'ね' },
    { kana: 'よ' },
    { kana: 'か' },
]);
const BOUNDARY_PARTICLES_AFTER_KANJI = Object.freeze([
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
/**
 * Resolve stem + enclitic particle prosody when a Bunsetsu word is not an atomic root
 * in TOKYO_ACCENT_LEXICON (e.g. "てんきは", "とうきょうの", "ふじさんと", "さくらが", "がくせいです").
 */
export function resolveBunsetsuStemAndParticle(cleanKanaKey) {
    const direct = TOKYO_ACCENT_LEXICON.get(cleanKanaKey);
    if (direct) {
        return { stemEntry: direct, stemKana: cleanKanaKey, particle: null };
    }
    for (const p of ENCLITIC_PARTICLES_SORTED) {
        if (cleanKanaKey.length > p.kana.length + 1 && cleanKanaKey.endsWith(p.kana)) {
            const stem = cleanKanaKey.slice(0, cleanKanaKey.length - p.kana.length);
            const stemEntry = TOKYO_ACCENT_LEXICON.get(stem);
            if (stemEntry && !stemEntry.split && !stemEntry.isCopula) {
                return { stemEntry, stemKana: stem, particle: p };
            }
        }
    }
    return { stemEntry: null, stemKana: cleanKanaKey, particle: null };
}
function matchBoundaryParticleAt(str, pos) {
    const rest = katakanaToHiraganaPreserveChoon(str.slice(pos));
    for (const p of BOUNDARY_PARTICLES_AFTER_KANJI) {
        if (rest.startsWith(p)) {
            return p;
        }
    }
    return null;
}
function startsWithContentWord(str, pos) {
    if (pos >= str.length)
        return false;
    if (JAPANESE_KANJI_RE.test(str[pos]))
        return true;
    const restHira = katakanaToHiraganaPreserveChoon(str.slice(pos)).replace(/['’↓＼˥*=]/g, '');
    if (restHira.length < 2)
        return false;
    for (let len = Math.min(restHira.length, 8); len >= 2; len--) {
        const sub = restHira.slice(0, len);
        const ent = TOKYO_ACCENT_LEXICON.get(sub);
        if (ent && !ent.isCopula)
            return true;
    }
    return false;
}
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
    const src = String(raw || '');
    if (!JAPANESE_KANJI_RE.test(src))
        return src;
    const chars = Array.from(src);
    let out = '';
    let pos = 0;
    while (pos < chars.length) {
        let matchedRep = null;
        let matchedEnd = pos;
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
                matchedRep = v;
                matchedEnd = pos + kChars.length;
                break;
            }
        }
        if (matchedRep !== null) {
            if (out.length > 0 && !/\s$/.test(out)) {
                out += ' ';
            }
            out += matchedRep;
            pos = matchedEnd;
            // Attach trailing enclitic particle(s) onto this Bunsetsu, then insert AP boundary
            // space if another content word immediately follows (e.g. "桜がきれいに咲きました").
            const restStr = chars.slice(pos).join('');
            const part = matchBoundaryParticleAt(restStr, 0);
            if (part) {
                const partLen = Array.from(part).length;
                const afterPartStr = chars.slice(pos + partLen).join('');
                out += chars.slice(pos, pos + partLen).join('');
                pos += partLen;
                if (afterPartStr.length > 0 && startsWithContentWord(afterPartStr, 0)) {
                    out += ' ';
                }
            }
            else if (pos < chars.length && startsWithContentWord(restStr, 0)) {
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
function segmentConnectedKanaBunsetsu(cleanHira) {
    const n = cleanHira.length;
    if (n < 5)
        return null;
    const memo = new Map();
    const solve = (idx) => {
        if (idx === n)
            return [];
        if (memo.has(idx))
            return memo.get(idx);
        // Try longest stem (+ optional enclitic particle) first so compound words stay intact
        const maxStemEnd = Math.min(n, idx + 9);
        for (let stemEnd = maxStemEnd; stemEnd >= idx + 2; stemEnd--) {
            const stem = cleanHira.slice(idx, stemEnd);
            const stemEnt = TOKYO_ACCENT_LEXICON.get(stem);
            if (!stemEnt || stemEnt.isCopula)
                continue;
            // Option A: stem + enclitic particle (preferred Bunsetsu boundary!)
            for (const p of ENCLITIC_PARTICLES_SORTED) {
                const pEnd = stemEnd + p.kana.length;
                if (pEnd <= n && cleanHira.slice(stemEnd, pEnd) === p.kana) {
                    const rest = solve(pEnd);
                    if (rest !== null) {
                        const res = [cleanHira.slice(idx, pEnd), ...rest];
                        memo.set(idx, res);
                        return res;
                    }
                }
            }
            // Option B: standalone known lexicon word (adverb, adjective, verb, greeting)
            const rest = solve(stemEnd);
            if (rest !== null) {
                const res = [stem, ...rest];
                memo.set(idx, res);
                return res;
            }
        }
        memo.set(idx, null);
        return null;
    };
    const parts = solve(0);
    return parts && parts.length >= 2 ? parts : null;
}
export function expandKnownConnectedPhrases(word) {
    const cleanHira = katakanaToHiraganaPreserveChoon(word).replace(/['’↓＼˥*=]/g, '');
    const entry = TOKYO_ACCENT_LEXICON.get(cleanHira);
    if (entry && entry.split && !EXPLICIT_ACCENT_MARKER_RE.test(word)) {
        return entry.split;
    }
    if (!EXPLICIT_ACCENT_MARKER_RE.test(word) && !entry) {
        const singleBunsetsu = resolveBunsetsuStemAndParticle(cleanHira);
        if (singleBunsetsu.stemEntry) {
            return [word];
        }
        if (/^[ぁ-んー]+$/.test(cleanHira)) {
            const segmented = segmentConnectedKanaBunsetsu(cleanHira);
            if (segmented) {
                return segmented;
            }
        }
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
            const restStr = chars.slice(pos).join('');
            const part = matchBoundaryParticleAt(restStr, 0);
            if (part) {
                const partLen = Array.from(part).length;
                const afterPartStr = chars.slice(pos + partLen).join('');
                assembled += chars.slice(pos, pos + partLen).join('');
                pos += partLen;
                if (afterPartStr.length > 0 && startsWithContentWord(afterPartStr, 0)) {
                    assembled += ' ';
                }
            }
            else if (pos < chars.length && startsWithContentWord(restStr, 0)) {
                assembled += ' ';
            }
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
