/**
 * klatt-lf-synth/presets/singing — Curated Public-Domain Trilingual Singing Score Presets
 *
 * Pure frozen data & lightweight lookup helpers with zero runtime imports from `./singing`
 * or `./dsp`, keeping tree-shaken preset bundles minimal while preserving full TypeScript types.
 */

import type { PhoneticsVoice } from '../dsp.js';
import type {
  MandarinSingingToneMode,
  SingingLanguage,
  SingingStyle,
} from '../singing.js';

export type SingingPresetCategory = 'folk' | 'classical' | 'ballad' | 'pop';

export interface SingingPresetItem {
  readonly id: string;
  readonly lang: SingingLanguage;
  readonly title: string;
  readonly subtitle: string;
  readonly category: SingingPresetCategory;
  readonly voice: PhoneticsVoice;
  readonly style: SingingStyle;
  readonly bpm: number;
  readonly key?: string;
  readonly toneMode?: MandarinSingingToneMode;
  readonly highlights: readonly string[];
  readonly description: string;
  readonly lyricsPreview: string;
  readonly dsl: string;
}

export interface SingingPresetGroup {
  readonly lang: SingingLanguage;
  readonly group: string;
  readonly description: string;
  readonly items: readonly SingingPresetItem[];
}

export interface SingingPresetsByLang {
  readonly zh: readonly SingingPresetItem[];
  readonly ja: readonly SingingPresetItem[];
  readonly en: readonly SingingPresetItem[];
}

function freezePreset(item: SingingPresetItem): SingingPresetItem {
  return Object.freeze({
    ...item,
    highlights: Object.freeze([...item.highlights]),
  });
}

export const MANDARIN_SINGING_PRESETS: readonly SingingPresetItem[] = Object.freeze([
  freezePreset({
    id: 'zh_molihua',
    lang: 'zh',
    title: '茉莉花',
    subtitle: '江南民歌 · 五声徵调式',
    category: 'folk',
    voice: 'female',
    style: 'ballad',
    bpm: 86,
    key: 'D',
    toneMode: 'ornamental',
    highlights: ['依字行腔', '一字多音拖腔', '女高音开颌追踪'],
    description:
      'Classic Jiangnan pentatonic folk melody showcasing ornamental grace scoops, melisma ties (-), breath rests, and high-D5 open-jaw F1-F0 tracking on /i/. / 经典江南五声徵调式民歌，展示依字行腔润腔、一字多音拖腔、自然换气与高音 D5 闭元音开颌共鸣追踪。',
    lyricsPreview: '好一朵美丽的茉莉花，芬芳美丽满枝桠，又香又白人人夸',
    dsl: [
      '@bpm 86 @lang zh @voice female @style ballad @tonemode ornamental @key D4',
      "3/1 好  3/0.5 一  5/0.5 朵  6/0.5 美  1'/0.5 丽  1'/0.5 的  6/0.5 -  |  5/1 茉  5/0.5 莉  6/0.5 -  5/1.5 花  0/0.5 换气",
      '5/1 芬  5/1 芳  5/1 美  3/0.5 丽  5/0.5 -  |  6/1 满  6/1 枝  5/1.5 ya1  0/0.5 换气',
      '3/1 又  2/0.5 香  3/0.5 又  5/1 白  3/0.5 人  2/0.5 人  |  1/1 夸  1/0.5 -  2/0.5 -  1/2 -',
    ].join('\n'),
  }),
  freezePreset({
    id: 'zh_shuidiao_guofeng',
    lang: 'zh',
    title: '水调歌头·明月几时有',
    subtitle: '苏轼宋词 · 古风五声雅乐谱曲',
    category: 'classical',
    voice: 'female_warm',
    style: 'classical',
    bpm: 72,
    key: 'Eb',
    toneMode: 'ornamental',
    highlights: ['古典诗词平仄', '依字行腔', '鼻韵尾归韵延迟'],
    description:
      'Public-domain classical pentatonic setting of Su Shi Ci poetry highlighting warm mezzo timbre, tonal ornament inflections, and deferred nasal codas on sustained rhymes. / 苏轼千古名篇五声古风雅乐谱曲，展现温润女中音色、平仄依字行腔润腔及长音鼻韵尾延迟归韵。',
    lyricsPreview: '明月几时有，把酒问青天，但愿人长久，千里共婵娟',
    dsl: [
      '@bpm 72 @lang zh @voice female_warm @style classical @tonemode ornamental @key Eb4',
      '5,/1 明  6,/1 -  1/1 月  |  2/1 几  3/1.5 时  2/0.5 -  1/1.5 有  0/0.5 换气',
      '3/1 把  2/1 酒  3/1 问  5/1 -  |  6/1.5 青  5/0.5 -  5/1.5 天  0/0.5 换气',
      '6/1 但  5/1 愿  3/1 人  |  2/1 长  3/0.5 -  2/0.5 -  1/1.5 久  0/0.5 换气',
      '2/1 千  3/1 里  5/1 共  |  3/1 婵  2/0.5 -  1/0.5 -  1/2 娟',
    ].join('\n'),
  }),
  freezePreset({
    id: 'zh_songbie',
    lang: 'zh',
    title: '送别',
    subtitle: '李叔同词 · 经典学堂乐歌',
    category: 'ballad',
    voice: 'male',
    style: 'ballad',
    bpm: 76,
    key: 'Eb',
    toneMode: 'ornamental',
    highlights: ['男中音换声区过渡', '跨连音多音字消歧', '渐进颤音'],
    description:
      'Lyrical school-song ballad demonstrating baritone chest-to-passaggio registration (Eb3-Eb4) and whole-phrase polyphone disambiguation across melisma ties (长 - 亭 -> cháng tíng). / 李叔同经典学堂乐歌，展示男中音胸声至换声区平滑过渡及跨连音多音字“长 - 亭”上下文消歧。',
    lyricsPreview: '长亭外，古道边，芳草碧连天，晚风拂柳笛声残，夕阳山外山',
    dsl: [
      '@bpm 76 @lang zh @voice male @style ballad @tonemode ornamental @key Eb3',
      "5/1 长  3/0.5 -  5/0.5 亭  1'/2 外  |  6/1 古  1'/1 道  5/1.5 边  0/0.5 换气",
      '5/1 芳  1/0.5 草  2/0.5 碧  3/1 连  2/0.5 -  1/0.5 -  |  2/3.5 天  0/0.5 换气',
      "5/1 晚  3/0.5 -  5/0.5 风  1'/1.5 拂  7/0.5 柳  |  6/1 笛  1'/1 声  5/1.5 残  0/0.5 换气",
      '5/1 夕  2/1 阳  3/1.5 山  2/0.5 外  |  1/3 山',
    ].join('\n'),
  }),
  freezePreset({
    id: 'zh_canghai',
    lang: 'zh',
    title: '沧海一声笑',
    subtitle: '五声宫调式 · 豪迈江湖风',
    category: 'pop',
    voice: 'male_bright',
    style: 'pop',
    bpm: 88,
    key: 'A',
    toneMode: 'neutral',
    highlights: ['五声下行乐句', '男高音胸混共鸣', '纯旋律声调中和'],
    description:
      'Heroic descending pentatonic Gong-mode phrases in bright tenor tessitura (E3-F#4), showcasing firm chest-mix glottal closure and pure melody-driven neutral tone mode. / 五声宫调式经典下行豪迈乐句，展示明亮男高音 C#4-F#4 胸混声坚实闭合与纯旋律声调模式。',
    lyricsPreview: '沧海一声笑，滔滔两岸潮',
    dsl: [
      '@bpm 88 @lang zh @voice male_bright @style pop @tonemode neutral @key A3',
      '6/1.5 沧  5/0.5 海  3/1 一  2/1 声  |  1/3.5 笑  0/0.5 换气',
      '3/1.5 滔  2/0.5 滔  1/1 两  6,/1 岸  |  5,/3.5 潮',
    ].join('\n'),
  }),
  freezePreset({
    id: 'zh_huaer_jianpu',
    lang: 'zh',
    title: '花儿漫山开',
    subtitle: '西北风轻快民谣 · 简谱与儿化韵展示',
    category: 'folk',
    voice: 'female_bright',
    style: 'pop',
    bpm: 108,
    key: 'F',
    toneMode: 'ornamental',
    highlights: ['@key 简谱解析', '儿化韵延迟卷舌', '轻声多音字消歧'],
    description:
      'Upbeat Northwest-flavored folk tune in @key F4 Jianpu notation highlighting 85% pure-vowel Erhua sustaining with deferred retroflex coda (花儿, 鸟儿) and neutral-tone polyphone 着 (zhe). / 轻快西北风简谱民谣，展示 @key F4 简谱解析、花儿/鸟儿 85% 纯元音核与句尾延迟卷舌归韵及多音字“唱着歌”消歧。',
    lyricsPreview: '红花儿开满山，春风轻轻吹，鸟儿唱着歌，朵朵向阳开',
    dsl: [
      '@bpm 108 @lang zh @voice female_bright @style pop @tonemode ornamental @key F4',
      '5,/1 红  1/1.5 花儿  2/0.5 -  3/1 开  |  2/1 满  1/2.5 山  0/0.5 换气',
      '3/1 春  5/1 风  3/1 轻  2/1 轻  |  5/2 吹  3/1.5 -  0/0.5 换气',
      '5/1 鸟儿  6/1 唱  5/1 着  3/1 -  |  2/3.5 歌  0/0.5 换气',
      '1/1 朵  2/1 朵  3/1 向  2/0.5 阳  1/0.5 -  |  1/3 开',
    ].join('\n'),
  }),
]);

export const JAPANESE_SINGING_PRESETS: readonly SingingPresetItem[] = Object.freeze([
  freezePreset({
    id: 'ja_sakura',
    lang: 'ja',
    title: 'さくらさくら',
    subtitle: '日本古謡 · 都節音階',
    category: 'classical',
    voice: 'female',
    style: 'classical',
    bpm: 76,
    key: 'Am',
    highlights: ['都節五音音階', 'モーラ拍点対照', '舌尖弾音 [ɾ]'],
    description:
      'Traditional Edo-period melody built on the Miyako-bushi hemitonic pentatonic scale (B-C-E-F-A), showcasing crisp ~21 ms alveolar taps [ɾ] and compressed unrounded [ɯᵝ]. / 日本传统江户古谣都节音阶代表作，展示拍点精准对齐、敏捷舌尖齿龈闪音 [ɾ] 与非圆唇 [ɯᵝ] 共鸣。',
    lyricsPreview: 'さくら さくら やよいの そらは みわたす かぎり',
    dsl: [
      '@bpm 76 @lang ja @voice female @style classical',
      'A4/1 さ  A4/1 く  B4/2 ら  |  A4/1 さ  A4/1 く  B4/2 ら',
      'A4/1 や  B4/1 よ  C5/1 い  B4/1 の  |  A4/1 そ  B4/0.5 ら  A4/0.5 -  F4/1.5 わ  0/0.5 br',
      'E4/1 み  C4/1 わ  E4/1 た  F4/1 す  |  E4/1 か  E4/0.5 ぎ  C4/0.5 -  B3/2 り',
    ].join('\n'),
  }),
  freezePreset({
    id: 'ja_furusato',
    lang: 'ja',
    title: '故郷（ふるさと）',
    subtitle: '文部省唱歌 · 三拍子叙情名曲',
    category: 'ballad',
    voice: 'female_warm',
    style: 'ballad',
    bpm: 88,
    key: 'Eb',
    highlights: ['三拍子レガート', '有声撥音 ん 持続', '自然ブレス句読'],
    description:
      'Beloved triple-meter lyrical shoka (1914) in warm mezzo voice, featuring legato vowel transitions, natural phrase-boundary breaths, and pitched moraic nasal ん cadence. / 1914 年经典三拍子抒情唱歌，展示温暖女中音连贯母音过渡、自然换气分句与带音高拨音“ん”延音收束。',
    lyricsPreview: 'うさぎ おいし かのやま こぶな つりし かのかわ いつの ひにか かえらん',
    dsl: [
      '@bpm 88 @lang ja @voice female_warm @style ballad @key Eb4',
      '1/1 う  1/1 さ  1/1 ぎ  |  2/1.5 お  3/0.5 い  2/1 し  |  3/1 か  3/1 の  4/1 や  |  5/2 ま  0/1 br',
      '4/1 こ  5/1 ぶ  6/1 な  |  3/1.5 つ  4/0.5 り  3/1 し  |  2/1 か  2/1 の  7,/1 か  |  1/2 わ  0/1 br',
      '4/1 い  5/1 つ  6/1 の  |  3/1.5 ひ  4/0.5 に  3/1 か  |  2/1 か  2/1 え  7,/1 ら  |  1/2.5 ん',
    ].join('\n'),
  }),
  freezePreset({
    id: 'ja_haru_no_ogawa',
    lang: 'ja',
    title: '春の小川',
    subtitle: '文部省唱歌 · 軽快四拍子',
    category: 'pop',
    voice: 'female_bright',
    style: 'pop',
    bpm: 104,
    key: 'C',
    highlights: ['連続弾音 さらさら', '軟口蓋同化 れんげ [ŋ]', '明澄ソプラノ共鳴'],
    description:
      'Bright springtime pastoral song demonstrating rapid intervocalic alveolar taps (さらさら), velar nasal assimilation of moraic ん before [g] (れんげ), and crisp P-Center beat lock. / 明快春日唱歌，展示连续闪音“さらさら”、拨音“ん”在软腭浊塞音前的 [ŋ] 同化（れんげ）与清亮女声共鸣。',
    lyricsPreview: 'はるの おがわは さらさら いくよ きしの すみれや れんげの はなに',
    dsl: [
      '@bpm 104 @lang ja @voice female_bright @style pop',
      'E4/1 は  G4/1 る  A4/1 の  G4/1 -  |  E4/1 お  G4/1 が  C5/1 わ  C5/1 わ',
      'A4/1 さ  A4/1 ら  G4/1 さ  E4/1 ら  |  C4/1 い  D4/1 く  E4/1.5 よ  0/0.5 br',
      'E4/1 き  G4/1 し  A4/1 の  G4/1 -  |  E4/1 す  G4/1 み  C5/1 れ  C5/1 や',
      'A4/1 れ  A4/1 ん  G4/1 げ  E4/1 の  |  D4/1 は  E4/1 な  C4/2 に',
    ].join('\n'),
  }),
]);

export const ENGLISH_SINGING_PRESETS: readonly SingingPresetItem[] = Object.freeze([
  freezePreset({
    id: 'en_twinkle_star',
    lang: 'en',
    title: 'Twinkle, Twinkle, Little Star',
    subtitle: 'Traditional Lullaby · Ah! vous dirai-je, maman (1761/1806)',
    category: 'folk',
    voice: 'female',
    style: 'pop',
    bpm: 96,
    key: 'C',
    highlights: ['Multi-Syllable + Split', 'Post-/s/ De-Aspiration', 'Cross-Beat Liaison'],
    description:
      'Showcases automatic "+" multi-syllable word splitting (twinkle, little, wonder, above, diamond), post-/s/ stop de-aspiration (star, sky), 86/14 diphthong steady cores, and cross-beat resyllabification (up above, like a, diamond in). / 展示英语多音节词“+”自动分音节续接、/s/+清塞音去送气、86/14 双元音稳态核与跨拍连读重音节化。',
    lyricsPreview: 'Twinkle, twinkle, little star, how I wonder what you are, up above the world so high, like a diamond in the sky',
    dsl: [
      '@bpm 96 @lang en @voice female @style pop',
      'C4/1 Twinkle  C4/1 +  G4/1 twinkle  G4/1 +  A4/1 little  A4/1 +  G4/2 star  0/0.5 br',
      'F4/1 how  F4/1 I  E4/1 wonder  E4/1 +  D4/1 what  D4/1 you  C4/2 are  0/0.5 br',
      'G4/1 up  G4/1 above  F4/1 +  F4/1 the  E4/1 world  E4/1 so  D4/2 high  0/0.5 br',
      'G4/1 like  G4/1 a  F4/1 diamond  F4/1 +  E4/1 in  E4/1 the  D4/2 sky',
    ].join('\n'),
  }),
  freezePreset({
    id: 'en_amazing_grace',
    lang: 'en',
    title: 'Amazing Grace',
    subtitle: 'John Newton (1779) · New Britain Pentatonic Tune (1829)',
    category: 'ballad',
    voice: 'female_warm',
    style: 'ballad',
    bpm: 84,
    key: 'C',
    highlights: ['3-Syllable + Chain', 'Sustained Diphthongs', 'Onset Consonant Clusters'],
    description:
      'Expressive triple-meter folk hymn in warm mezzo voice demonstrating 3-syllable "+" continuation (Amazing + +), pre-utterance onset clusters (grace, sweet, blind), slurred melismas, and sustained diphthongs (sound, found). / 经典五声三拍子英语赞美民谣，展示三音节“+”续接、复辅音拍前堆叠、连音圆滑过渡与双元音长音保持。',
    lyricsPreview: 'Amazing grace, how sweet the sound, that saved a wretch like me; I once was lost, but now am found, was blind, but now I see',
    dsl: [
      '@bpm 84 @lang en @voice female_warm @style ballad',
      'G3/1 Amazing  C4/2 +  E4/0.5 +  C4/0.5 -  |  E4/2 grace  D4/1 how  |  C4/2 sweet  A3/1 the  |  G3/1.5 sound  0/0.5 br  G3/1 that',
      'C4/2 saved  E4/0.5 a  C4/0.5 -  |  E4/2 wretch  D4/1 like  |  G4/2 me  0/0.5 br  E4/0.5 I',
      'G4/1.5 once  E4/0.5 -  G4/0.5 was  E4/0.5 -  |  C4/2 lost  G3/1 but  |  A3/1.5 now  C4/0.5 -  C4/0.5 am  A3/0.5 -  |  G3/1.5 found  0/0.5 br  G3/1 was',
      'C4/2 /blaɪnd/  E4/0.5 but  C4/0.5 -  |  E4/2 now  D4/1 I  |  C4/3 see',
    ].join('\n'),
  }),
  freezePreset({
    id: 'en_auld_lang_syne',
    lang: 'en',
    title: 'Auld Lang Syne (Should Old Acquaintance)',
    subtitle: 'Robert Burns (1788) · Traditional Scottish Pentatonic Air',
    category: 'folk',
    voice: 'male_deep',
    style: 'ballad',
    bpm: 84,
    key: 'C',
    highlights: ['Bass-Baritone G2-A3 Chest', 'Inline /IPA/ Syllables', 'Cross-Word Liaison'],
    description:
      'Rich bass-baritone (G2-A3) rendition of the traditional Scottish air preserving pure low-register close vowels without artificial F1 lift, combining lexicon words, inline /IPA/ syllables, and natural cross-word liaison. / 男低音（G2-A3）演绎经典苏格兰五声民谣，展示低胸声闭元音纯净度保护、内联 /IPA/ 音节与跨拍自然连读。',
    lyricsPreview: 'Should old acquaintance be forgot, and never brought to mind? Should old acquaintance be forgot, for days of auld lang syne',
    dsl: [
      '@bpm 84 @lang en @voice male_deep @style ballad',
      'G2/1 Should  |  C3/1.5 old  C3/0.5 /ə/  C3/1 /ˈkweɪn/  E3/1 /təns/  |  D3/1.5 be  C3/0.5 forgot  D3/1 +  E3/1 and',
      'C3/1.5 never  C3/0.5 +  E3/1 brought  G3/1 to  |  A3/2.5 mind  0/0.5 br  A3/1 Should',
      'G3/1.5 old  E3/0.5 /ə/  E3/1 /ˈkweɪn/  C3/1 /təns/  |  D3/1.5 be  C3/0.5 forgot  D3/1 +  E3/1 for',
      'C3/1.5 days  A2/0.5 of  A2/1 auld  G2/1 lang  |  C3/3 syne',
    ].join('\n'),
  }),
]);

export const SINGING_PRESETS: readonly SingingPresetItem[] = Object.freeze([
  ...MANDARIN_SINGING_PRESETS,
  ...JAPANESE_SINGING_PRESETS,
  ...ENGLISH_SINGING_PRESETS,
]);

export const SINGING_PRESETS_BY_LANG: SingingPresetsByLang = Object.freeze(
  Object.assign(Object.create(null) as SingingPresetsByLang, {
    zh: MANDARIN_SINGING_PRESETS,
    ja: JAPANESE_SINGING_PRESETS,
    en: ENGLISH_SINGING_PRESETS,
  })
);

export const SINGING_PRESET_GROUPS: readonly SingingPresetGroup[] = Object.freeze([
  Object.freeze({
    lang: 'zh' as const,
    group: '普通话民歌与古风诗词',
    description: '五声调式民歌、宋词雅乐、学堂乐歌与简谱儿化韵示范',
    items: MANDARIN_SINGING_PRESETS,
  }),
  Object.freeze({
    lang: 'ja' as const,
    group: '日本語唱歌・古謡',
    description: '都節音階、三拍子レガート、弾音 [ɾ] と撥音「ん」の歌唱実演',
    items: JAPANESE_SINGING_PRESETS,
  }),
  Object.freeze({
    lang: 'en' as const,
    group: 'English Folk & Traditional Ballads',
    description: 'Multi-syllable "+" continuation, consonant clusters, diphthongs, and cross-beat liaison',
    items: ENGLISH_SINGING_PRESETS,
  }),
]);

const SINGING_PRESET_LANG_ALIASES: Readonly<Record<string, SingingLanguage>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, SingingLanguage>, {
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
  })
);

const EMPTY_SINGING_PRESETS: readonly SingingPresetItem[] = Object.freeze([]);

const SINGING_PRESET_BY_ID_MAP: ReadonlyMap<string, SingingPresetItem> = new Map(
  SINGING_PRESETS.map((item) => [item.id, item])
);

/**
 * Retrieve curated singing presets filtered by language (`'zh' | 'ja' | 'en'`),
 * or pass `'all'` / omit `lang` to return all 11 trilingual presets.
 */
export function getSingingPresets(
  lang?: SingingLanguage | 'all' | string | null
): readonly SingingPresetItem[] {
  if (lang === undefined || lang === null) {
    return SINGING_PRESETS;
  }
  const key = String(lang).trim().toLowerCase();
  if (!key || key === 'all' || key === 'auto' || key === '*') {
    return SINGING_PRESETS;
  }
  const normalized = SINGING_PRESET_LANG_ALIASES[key];
  return normalized ? SINGING_PRESETS_BY_LANG[normalized] : EMPTY_SINGING_PRESETS;
}

/**
 * Look up a single curated singing preset by its stable `id` (e.g. `'zh_molihua'`).
 */
export function getSingingPresetById(id: string): SingingPresetItem | undefined {
  if (!id || typeof id !== 'string') return undefined;
  return SINGING_PRESET_BY_ID_MAP.get(id.trim());
}
