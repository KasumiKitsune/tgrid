/**
 * klatt-lf-synth — Japanese Acoustic Contrast Examples (`klatt-lf-synth/presets/japanese`)
 *
 * Extracted from the core Japanese phonetics frontend so library consumers
 * importing `klatt-lf-synth/frontends/japanese` do not bundle pedagogical copy
 * unless explicitly importing `klatt-lf-synth/presets/japanese`.
 */
export const JAPANESE_PRESETS = Object.freeze([
    Object.freeze({
        group: '五元音与不圆唇 /ɯ/',
        description: '观察日语五元音共振峰格局，重点对比扁唇不圆唇「う [ɯᵝ]」较高的 F2（女声 ~1445 Hz）',
        items: Object.freeze([
            Object.freeze({
                id: 'ja-5vowels',
                title: 'あ い う え お（五元音标准格局）',
                text: 'あ / い / う / え / お',
                kana: 'あ / い / う / え / お',
                romaji: 'a / i / u / e / o',
            }),
            Object.freeze({
                id: 'ja-u-contrast',
                title: 'う / お / い（不圆唇 [ɯᵝ] 与圆唇 [o] 对照）',
                text: 'う / お / い',
                kana: 'う / お / い',
                romaji: 'u / o / i',
            }),
            Object.freeze({
                id: 'ja-sakura-vowels',
                title: 'さくら（三拍平板型元音与闪音衔接）',
                text: 'さくら',
                kana: 'さくら=',
                romaji: 'sakura=',
            }),
        ]),
    }),
    Object.freeze({
        group: '促音 っ 与长音 ー 拍长对立',
        description: '对比日语等时拍（Mora）韵律下促音双倍闭塞/擦音张力与长元音双拍时长',
        items: Object.freeze([
            Object.freeze({
                id: 'ja-kite-kitte',
                title: 'きて / きって（单塞音 vs 促音闭塞延长）',
                text: 'きて / きって',
                kana: "き'て / きって",
                romaji: "ki'te / kitte",
            }),
            Object.freeze({
                id: 'ja-saka-sakka',
                title: 'さか / さっか（词中 k vs kk 静默闭塞比）',
                text: 'さか / さっか',
                kana: "さか' / さっか=",
                romaji: "saka' / sakka=",
            }),
            Object.freeze({
                id: 'ja-obasan-obaasan',
                title: 'おばさん / おばあさん（短元音 vs 双拍长元音）',
                text: 'おばさん / おばあさん',
                kana: "おばさん= / おば'あさん",
                romaji: "obasan= / oba'asan",
            }),
            Object.freeze({
                id: 'ja-zashi-zasshi',
                title: 'ざし / ざっし（擦音持阻促音延长 [ɕː]）',
                text: 'ざし / ざっし',
                kana: "ざ'し / ざっし=",
                romaji: "za'shi / zasshi=",
            }),
        ]),
    }),
    Object.freeze({
        group: '东京方言高低音调核（Pitch Accent）',
        description: '观察头高型（HL）、尾高型（LH*）与平板型（LH）的基频降阶核及初头低下现象',
        items: Object.freeze([
            Object.freeze({
                id: 'ja-hashi-3way',
                title: "は'し / はし' / はし=（筷子・桥・边缘）",
                text: '箸 / 橋 / 端',
                kana: "は'し / はし' / はし=",
                romaji: "ha'shi / hashi' / hashi=",
            }),
            Object.freeze({
                id: 'ja-hashiga-3way',
                title: "は'しが / はし'が / はし=が（接助词后尾高与平板分流）",
                text: '箸が / 橋が / 端が',
                kana: "は'しが / はし'が / はし=が",
                romaji: "ha'shiga / hashi'ga / hashi=ga",
            }),
            Object.freeze({
                id: 'ja-ame-pair',
                title: "あ'め / あめ=（雨 [HL] vs 糖 [LH]）",
                text: '雨 / 飴',
                kana: "あ'め / あめ=",
                romaji: "a'me / ame=",
            }),
        ]),
    }),
    Object.freeze({
        group: '清浊塞音 VOT 与浊声杠对立',
        description: '观察日语音首清塞音弱送气中短 VOT（~30–40 ms）与浊塞音低频浊声杠（Voice Bar）',
        items: Object.freeze([
            Object.freeze({
                id: 'ja-kaki-gaki',
                title: 'かき / がき（清塞音 k vs 浊塞音 g 浊声杠）',
                text: '柿 / ガキ',
                kana: 'かき= / がき=',
                romaji: 'kaki= / gaki=',
            }),
            Object.freeze({
                id: 'ja-tada-paba',
                title: 'た / だ / ぱ / ば（舌尖与双唇清浊塞音对照）',
                text: 'た / だ / ぱ / ば',
                kana: 'た / だ / ぱ / ば',
                romaji: 'ta / da / pa / ba',
            }),
            Object.freeze({
                id: 'ja-arigatou',
                title: "ありがと'う（词中 が 柔和鼻化/通音化与长音降阶）",
                text: 'ありがとう',
                kana: "ありがと'う",
                romaji: "arigato'u",
            }),
        ]),
    }),
    Object.freeze({
        group: '特色擦音・塞擦音・闪音与拗音',
        description: '对比齿龈/龈腭咝音、双唇擦音 ふ [ɸ]、硬腭擦音 ひ [ç]、24ms 舌尖闪音 [ɾ] 及拗音滑音',
        items: Object.freeze([
            Object.freeze({
                id: 'ja-sibilants-affricates',
                title: 'さ / しゃ / た / ちゃ / つ（齿龈与龈腭咝音塞擦音）',
                text: 'さ / しゃ / た / ちゃ / つ',
                kana: 'さ / しゃ / た / ちゃ / つ',
                romaji: 'sa / sha / ta / cha / tsu',
            }),
            Object.freeze({
                id: 'ja-fu-hi-ha',
                title: 'ふ / ひ / は（[ɸɯ]・[çi]・[ha] 三种同位擦音）',
                text: 'ふ / ひ / は',
                kana: 'ふ / ひ / は',
                romaji: 'fu / hi / ha',
            }),
            Object.freeze({
                id: 'ja-rarirurero',
                title: 'らりるれろ（极短促舌尖闪音 [ɾ] 连读）',
                text: 'らりるれろ',
                kana: 'らりるれろ',
                romaji: 'rarirurero',
            }),
            Object.freeze({
                id: 'ja-yoon',
                title: 'きゃ / しゃ / ちゃ / にゃ / りゃ（拗音硬腭滑音）',
                text: 'きゃ / しゃ / ちゃ / にゃ / りゃ',
                kana: 'きゃ / しゃ / ちゃ / にゃ / りゃ',
                romaji: 'kya / sha / cha / nya / rya',
            }),
        ]),
    }),
    Object.freeze({
        group: '拨音 ん 协同同化与高元音清化',
        description: '观察拨音 ん 四种同部位鼻音同位音 [m/n/ŋ/ɰ̃]，以及清辅音间高元音 i̥/ɯ̥ 自然清化',
        items: Object.freeze([
            Object.freeze({
                id: 'ja-moraic-n-4way',
                title: 'さんぽ / あんない / てんき / にほん（拨音四向同化）',
                text: '散歩 / 案内 / 天気 / 日本',
                kana: "さんぽ= / あんな'い / て'んき / にほ'ん",
                romaji: "sanpo= / anna'i / te'nki / niho'n",
            }),
            Object.freeze({
                id: 'ja-devoicing-trio',
                title: 'すき / です / ます（高元音 [ɯ̥] 清化现象）',
                text: '好き / です / ます',
                kana: "すき' / で'す / ま'す",
                romaji: "suki' / de'su / ma'su",
            }),
            Object.freeze({
                id: 'ja-konnichiwa-tenki',
                title: 'こんにちは、いい天気ですね（日常自然问候语流）',
                text: 'こんにちは、いい天気ですね',
                kana: "こんにち'は、い'い て'んきですね",
                romaji: "konnichi'wa, i'i te'nki desu ne",
            }),
        ]),
    }),
]);
export const PRESETS = JAPANESE_PRESETS;
