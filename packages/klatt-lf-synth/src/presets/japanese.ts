/**
 * klatt-lf-synth — Curated Japanese Teaching Presets & Tiered Practice Bank
 *
 * Extracted from the core Japanese phonetics frontend so library consumers
 * importing `klatt-lf-synth/frontends/japanese` do not bundle pedagogical copy
 * unless explicitly importing `klatt-lf-synth/presets/japanese`.
 */

import type { JapaneseCompileOverrides } from '../frontends/japanese/types.js';

export interface JapanesePresetItem {
  id: string;
  title: string;
  text: string;
  kana: string;
  romaji: string;
}

export interface JapanesePresetGroup {
  group: string;
  description?: string;
  items: readonly JapanesePresetItem[];
}

export interface JapanesePracticeQuizItem {
  id: string;
  level: 'L1' | 'L2' | 'L3';
  title: string;
  text: string;
  kana: string;
  romaji: string;
  focusHint: string;
  overrides?: JapaneseCompileOverrides;
}

export const JAPANESE_PRESETS: readonly JapanesePresetGroup[] = Object.freeze([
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

export const PRESETS: typeof JAPANESE_PRESETS = JAPANESE_PRESETS;

export const JAPANESE_PRACTICE_BANK: Readonly<{
  L1: readonly JapanesePracticeQuizItem[];
  L2: readonly JapanesePracticeQuizItem[];
  L3: readonly JapanesePracticeQuizItem[];
}> = Object.freeze({
  L1: Object.freeze([
    Object.freeze({
      id: 'ja-l1-kaki-gaki',
      level: 'L1',
      title: '入门 1：清浊塞音与浊声杠 かき・がき',
      text: 'かき がき',
      kana: 'かき= / がき=',
      romaji: 'kaki= / gaki=',
      focusHint: '对比清塞音 k 的无声闭塞+中短送气除阻，与浊塞音 g 闭塞期明显的低频浊声杠（Voice Bar）。',
      overrides: Object.freeze({ voice: 'female' as const, speed: 0.94 }),
    }),
    Object.freeze({
      id: 'ja-l1-kite-kitte',
      level: 'L1',
      title: '入门 2：单辅音与促音拍长 きて・きって',
      text: 'きて きって',
      kana: "き'て / きって",
      romaji: "ki'te / kitte",
      focusHint: '观察促音「っ」前元音的干脆截断与约 2 倍时长的静默闭塞段，切分时静默闭塞留空。',
      overrides: Object.freeze({ voice: 'female' as const, speed: 0.95 }),
    }),
    Object.freeze({
      id: 'ja-l1-ame-accent',
      level: 'L1',
      title: "入门 3：东京高低音调 あ'め・あめ",
      text: '雨 飴',
      kana: "あ'め / あめ=",
      romaji: "a'me / ame=",
      focusHint: '追踪头高型「雨 (HL)」的基频骤降与平板型「飴 (LH)」的句首上升（初头低下），切出元音与鼻声母 m。',
      overrides: Object.freeze({ voice: 'male' as const, speed: 0.94 }),
    }),
    Object.freeze({
      id: 'ja-l1-rariru',
      level: 'L1',
      title: '入门 4：舌尖闪音 らりる',
      text: 'らりる',
      kana: 'らりる',
      romaji: 'rariru',
      focusHint: '精准定位约 24 ms 的极短促舌尖闪音 [ɾ] 能量下陷槽，以及「る」中不圆唇元音 [ɯ] 的高 F2。',
      overrides: Object.freeze({ voice: 'female' as const, speed: 0.94 }),
    }),
  ]),
  L2: Object.freeze([
    Object.freeze({
      id: 'ja-l2-obasan-obaasan',
      level: 'L2',
      title: '进阶 1：短元音与长元音拍长 おばさん・おばあさん',
      text: 'おばさん おばあさん',
      kana: "おばさん= / おば'あさん",
      romaji: "obasan= / oba'asan",
      focusHint: '对比单拍 [a] 与双拍长元音 [aː] 的稳态时长比，并切出词尾柔和鼻化拨音 [ɰ̃]。',
      overrides: Object.freeze({ voice: 'female' as const, speed: 0.98 }),
    }),
    Object.freeze({
      id: 'ja-l2-sanpo-tenki',
      level: 'L2',
      title: '进阶 2：拨音同部位同化 さんぽ・てんき',
      text: '散歩 天気',
      kana: "さんぽ= て'んき",
      romaji: "sanpo= te'nki",
      focusHint: '观察拨音「ん」在双唇音 p 前同化为低反共振 [m]，在软腭音 k 前同化为 [ŋ] 的频谱差异。',
      overrides: Object.freeze({ voice: 'male' as const, speed: 0.98 }),
    }),
    Object.freeze({
      id: 'ja-l2-fuyu-haru',
      level: 'L2',
      title: '进阶 3：双唇擦音与闪音 ふゆ・はる',
      text: '冬 春',
      kana: "ふゆ' は'る",
      romaji: "fuyu' ha'ru",
      focusHint: '区分柔和宽带双唇擦音 ふ [ɸ] 与声门擦音 は [h]，以及半元音 [j] 和闪音 [ɾ] 的平滑过渡。',
      overrides: Object.freeze({ voice: 'female' as const, speed: 0.98 }),
    }),
    Object.freeze({
      id: 'ja-l2-suki-desu',
      level: 'L2',
      title: '进阶 4：高元音清化 すき・です',
      text: '好きです',
      kana: "すき' で'す",
      romaji: "suki' de'su",
      focusHint: '注意清辅音间「す [sɯ̥]」与词尾「す [sɯ̥]」无基频周期竖纹但保留清晰共振峰气声的清化元音段。',
      overrides: Object.freeze({ voice: 'female' as const, speed: 1.0, devoicing: true }),
    }),
  ]),
  L3: Object.freeze([
    Object.freeze({
      id: 'ja-l3-konnichiwa',
      level: 'L3',
      title: '综合 1：日常问候自然句 こんにちは、いい天気ですね',
      text: 'こんにちは、いい天気ですね',
      kana: "こんにち'は、い'い て'んきですね",
      romaji: "konnichi'wa, i'i te'nki desu ne",
      focusHint: '综合切分拨音同化、龈腭塞擦音 [tɕ]、双拍长音 [iː]、清化元音 [ɯ̥] 及句末助词「ね」的自然语调。',
      overrides: Object.freeze({ voice: 'female' as const, speed: 1.02, noiseFloorDb: -50 }),
    }),
    Object.freeze({
      id: 'ja-l3-arigatou',
      level: 'L3',
      title: '综合 2：致谢敬语语流 ありがとうございます',
      text: 'ありがとうございます',
      kana: "ありがと'う ございま'す",
      romaji: "arigato'u gozaima'su",
      focusHint: '在男声自然语流中定位闪音 [ɾ]、词中柔和浊塞音 [g]、双拍长音 [oː]、浊塞擦音 [dz] 与词尾清化 [ɯ̥]。',
      overrides: Object.freeze({ voice: 'male' as const, speed: 1.02, noiseFloorDb: -50 }),
    }),
    Object.freeze({
      id: 'ja-l3-sakura',
      level: 'L3',
      title: '综合 3：春日叙事长句 さくらがきれいにさきました',
      text: 'さくらがきれいにさきました',
      kana: "さくら=が き'れいに さきま'した",
      romaji: "sakura=ga ki'reini sakima'shita",
      focusHint: '体会「さくらが(LHHH) → きれいに(H*LLL) → さきました(LHH*LL)」的连读降阶（Catathesis）与「し」清化。',
      overrides: Object.freeze({ voice: 'female' as const, speed: 1.03, noiseFloorDb: -49 }),
    }),
    Object.freeze({
      id: 'ja-l3-tokyo-shinkansen',
      level: 'L3',
      title: '综合 4：出行长句 とうきょうからしんかんせんでいきます',
      text: '東京から新幹線で行きます',
      kana: "とうきょう=から しんか'んせんで いきま'す",
      romaji: "toukyou=kara shinka'nsende ikima'su",
      focusHint: '高密度综合挑战：包含拗音长音 [kʲoː]、两处不同部位拨音（[ŋ] 与 [n]）、闪音及句末清化。',
      overrides: Object.freeze({ voice: 'male' as const, speed: 1.04, noiseFloorDb: -49 }),
    }),
  ]),
});

export const PRACTICE_BANK: typeof JAPANESE_PRACTICE_BANK = JAPANESE_PRACTICE_BANK;
