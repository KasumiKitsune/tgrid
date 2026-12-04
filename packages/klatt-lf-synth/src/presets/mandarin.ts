/**
 * klatt-lf-synth — Curated Mandarin Teaching Presets & Tiered Practice Bank
 *
 * Extracted into an opt-in subpath (`klatt-lf-synth/presets/mandarin`) so pure
 * synthesis consumers of `klatt-lf-synth/frontends/mandarin` do not bundle
 * ~440 lines of pedagogical quiz metadata.
 */

import type { MandarinCompileOverrides } from '../frontends/mandarin/types.js';

export interface MandarinPresetItem {
  id: string;
  text: string;
  pinyin: string;
  title: string;
}

export interface MandarinPresetGroup {
  group: string;
  description?: string;
  items: readonly MandarinPresetItem[];
}

export interface PracticeQuizItem {
  id: string;
  level: 'L1' | 'L2' | 'L3';
  title: string;
  text: string;
  pinyin: string;
  focusHint: string;
  overrides?: MandarinCompileOverrides;
}

export type MandarinPracticeQuizItem = PracticeQuizItem;

export const MANDARIN_PRESETS: readonly MandarinPresetGroup[] = Object.freeze([
  {
    group: '送气与不送气对比',
    description: '观察清塞音除阻冲直条与送气段（浊音起振时间）的声学差异',
    items: [
      { id: 'ba-pa', title: 'bā / pā（双唇清塞音）', text: '八 趴', pinyin: 'ba1 / pa1' },
      { id: 'da-ta', title: 'dā / tā（舌尖清塞音）', text: '搭 他', pinyin: 'da1 / ta1' },
      { id: 'ga-ka', title: 'gā / kā（舌根清塞音）', text: '嘎 咖', pinyin: 'ga1 / ka1' },
      { id: 'tian-qian', title: 'tián / qián（齐齿呼送气塞音与塞擦音）', text: '田 钱', pinyin: 'tian2 / qian2' },
    ],
  },
  {
    group: '三套咝音对比',
    description: '对比舌尖前、舌尖后（卷舌）与舌面擦音/塞擦音的高频能量中心',
    items: [
      { id: 'za-zha-jia', title: 'zā / zhā / jiā（三套不送气塞擦音）', text: '扎 渣 家', pinyin: 'za1 / zha1 / jia1' },
      { id: 'si-shi-xi', title: 'sī / shī / xī（三套清擦音）', text: '思 诗 西', pinyin: 'si1 / shi1 / xi1' },
      { id: 'ca-cha-qia', title: 'cā / chā / qiā（三套送气塞擦音）', text: '擦 插 掐', pinyin: 'ca1 / cha1 / qia1' },
    ],
  },
  {
    group: '四声与上声',
    description: '观察基频调型、上声连读变调及连续去声的自然下倾',
    items: [
      { id: 'ma-4tones', title: 'mā / má / mǎ / mà（四声全调型）', text: '妈 麻 马 骂', pinyin: 'ma1 / ma2 / ma3 / ma4' },
      { id: 'ni-hao', title: 'nǐ hǎo（双上声连读变调）', text: '你好', pinyin: 'ni3 hao3' },
      { id: 'shi-jie', title: 'shì jiè（双去声自然下倾）', text: '世界', pinyin: 'shi4 jie4' },
    ],
  },
  {
    group: '前后鼻韵尾',
    description: '观察元音向前后鼻韵尾过渡时 F2 走向与反共振谷的差异',
    items: [
      { id: 'ban-bang', title: 'bān / bāng（前鼻音与后鼻音）', text: '班 帮', pinyin: 'ban1 / bang1' },
      { id: 'xian-xiang', title: 'xiān / xiāng（齐齿呼前后鼻对照）', text: '先 香', pinyin: 'xian1 / xiang1' },
      { id: 'bin-bing', title: 'bīn / bīng（高元音前后鼻过渡）', text: '宾 兵', pinyin: 'bin1 / bing1' },
    ],
  },
  {
    group: '复元音与圆唇动程',
    description: '追踪三合复元音、圆唇化卷舌擦音与撮口呼第二、三共振峰动程',
    items: [
      { id: 'guai-huai', title: 'guāi / huài（三合复元音动程）', text: '乖 坏', pinyin: 'guai1 / huai4' },
      { id: 'shuang-lv', title: 'shuāng / lǜ（圆唇卷舌与撮口呼）', text: '双 绿', pinyin: 'shuang1 / lv4' },
      { id: 'dui-shui', title: 'duì / shuǐ（合口复韵母中元音过渡）', text: '对 水', pinyin: 'dui4 / shui3' },
    ],
  },
]);

export const PRACTICE_BANK: Readonly<{
  L1: readonly PracticeQuizItem[];
  L2: readonly PracticeQuizItem[];
  L3: readonly PracticeQuizItem[];
}> = Object.freeze({
  L1: Object.freeze<PracticeQuizItem[]>([
    {
      id: 'l1-ba-pa',
      level: 'L1',
      title: '入门 · 双唇清塞音送气对立 bā pā',
      text: '八趴',
      pinyin: 'ba1 pa1',
      focusHint: '重点定位清不送气塞音 p (b) 的除阻冲直条，以及送气音 pʰ (p) 除阻后较长的送气段与浊音起振点。',
      overrides: { voice: 'female', speed: 0.92 },
    },
    {
      id: 'l1-da-ta',
      level: 'L1',
      title: '入门 · 舌尖清塞音送气对立 dā tā',
      text: '搭他',
      pinyin: 'da1 ta1',
      focusHint: '对比舌尖清不送气塞音 t (d) 的短促起振与送气音 tʰ (t) 除阻后的明显无周期送气段，闭塞阶段保持留空。',
      overrides: { voice: 'male', speed: 0.92 },
    },
    {
      id: 'l1-ge-ke',
      level: 'L1',
      title: '入门 · 舌根清塞音送气对立 gē kē',
      text: '哥科',
      pinyin: 'ge1 ke1',
      focusHint: '观察舌根清不送气塞音 k (g) 与送气音 kʰ (k) 的除阻爆破频率集中区，再向后央元音 ɤ (e) 过渡。',
      overrides: { voice: 'female', speed: 0.93 },
    },
    {
      id: 'l1-bo-po',
      level: 'L1',
      title: '入门 · 圆唇双唇清塞音 bō pō',
      text: '波坡',
      pinyin: 'bo1 po1',
      focusHint: '体会双唇清塞音 p / pʰ 后接圆唇复合韵母 uo (o) 时，元音前段第二共振峰较低并逐步展开的轨迹。',
      overrides: { voice: 'male', speed: 0.93 },
    },
    {
      id: 'l1-fa-hua',
      level: 'L1',
      title: '入门 · 唇齿与舌根擦音 fā huā',
      text: '发花',
      pinyin: 'fa1 hua1',
      focusHint: '区分唇齿清擦音 f 的宽频弱擦声与舌根清擦音 x (h) 较柔和的圆唇化摩擦起音边界。',
      overrides: { voice: 'female', speed: 0.94 },
    },
    {
      id: 'l1-sha-la',
      level: 'L1',
      title: '入门 · 卷舌擦音与边音 shā lā',
      text: '沙拉',
      pinyin: 'sha1 la1',
      focusHint: '对比卷舌清擦音 ʂ (sh) 的中高频湍流噪声带与边音 l 的浊音共振杠，准确切出声韵交界。',
      overrides: { voice: 'male', speed: 0.95 },
    },
    {
      id: 'l1-si-shi',
      level: 'L1',
      title: '入门 · 平翘舌擦音与舌尖元音 sī shī',
      text: '思诗',
      pinyin: 'si1 shi1',
      focusHint: '观察舌尖前擦音 s 极高频能量重心与卷舌擦音 ʂ (sh) 略低能量重心的差异，切分后接舌尖元音 ɿ / ʅ。',
      overrides: { voice: 'female', speed: 0.94 },
    },
    {
      id: 'l1-xi-fei',
      level: 'L1',
      title: '入门 · 舌面擦音与复韵母 xī fēi',
      text: '西飞',
      pinyin: 'xi1 fei1',
      focusHint: '对比舌面清擦音 ɕ (x) 的集中高频擦声与唇齿擦音 f 的弱噪声带，感受复韵母 eɪ 由前中向高前滑移的共振峰走势。',
      overrides: { voice: 'male', speed: 0.96 },
    },
    {
      id: 'l1-ma-na',
      level: 'L1',
      title: '入门 · 双唇与舌尖鼻声母 mā ná',
      text: '妈拿',
      pinyin: 'ma1 na2',
      focusHint: '在鼻声母 m 与 n 转入开口元音 a 的瞬间，观察低频鼻音杠切入高能量口腔元音共振峰的边界。',
      overrides: { voice: 'female', speed: 0.94 },
    },
    {
      id: 'l1-ni-li',
      level: 'L1',
      title: '入门 · 鼻音与边音齐齿对比 ní lí',
      text: '泥梨',
      pinyin: 'ni2 li2',
      focusHint: '识别舌尖鼻音 n 与边音 l 接高前元音 i 时的共振峰强弱台阶：n 高频明显更暗，l 与元音过渡更平滑。',
      overrides: { voice: 'male', speed: 0.95 },
    },
    {
      id: 'l1-mu-lu',
      level: 'L1',
      title: '入门 · 鼻音与边音合口对比 mù lù',
      text: '木路',
      pinyin: 'mu4 lu4',
      focusHint: '感受双唇鼻音 m 与边音 l 接圆唇高后元音 u 时的去声下降基频，定位声母释放进入元音的起点。',
      overrides: { voice: 'female', speed: 0.95 },
    },
    {
      id: 'l1-da-hai',
      level: 'L1',
      title: '入门 · 塞音擦音与复韵母 dà hǎi',
      text: '大海',
      pinyin: 'da4 hai3',
      focusHint: '先定位舌尖清不送气塞音 t (d) 的闭塞留空与除阻起振，再观察词中舌根擦音 x (h) 与复韵母 aɪ 的滑移轨迹。',
      overrides: { voice: 'male', speed: 0.94 },
    },
    {
      id: 'l1-wu-yu',
      level: 'L1',
      title: '入门 · 圆唇半元音与高元音 wū yú',
      text: '乌鱼',
      pinyin: 'wu1 yu2',
      focusHint: '对比合口半元音 w 接高后圆唇元音 u（第二共振峰极低）与撮口半元音 ɥ (y) 接高前圆唇元音 y（第二共振峰较高）的差异。',
      overrides: { voice: 'female', speed: 0.95 },
    },
    {
      id: 'l1-da-bai-mao',
      level: 'L1',
      title: '入门 · 三音节与复韵母过渡 dà bái māo',
      text: '大白猫',
      pinyin: 'da4 bai2 mao1',
      focusHint: '三字入门短语：依次切出两个清不送气塞音 t (d)、p (b) 的闭塞与除阻，并感受复韵母 aɪ 与 ɑʊ 相反的第二共振峰走向。',
      overrides: { voice: 'male', speed: 0.98 },
    },
  ]),
  L2: Object.freeze<PracticeQuizItem[]>([
    {
      id: 'l2-tian-qian',
      level: 'L2',
      title: '进阶 · 送气塞音与舌面塞擦音 tián qián',
      text: '田钱',
      pinyin: 'tian2 qian2',
      focusHint: '对比舌尖送气塞音 tʰ (t) 的纯气流送气段与舌面送气塞擦音 tɕʰ (q) 的高频擦声送气复合段，并切出词尾前鼻韵尾 n。',
      overrides: { voice: 'female', speed: 0.98 },
    },
    {
      id: 'l2-za-zha-jia',
      level: 'L2',
      title: '进阶 · 三套不送气塞擦音 zā zhā jiā',
      text: '扎渣家',
      pinyin: 'za1 zha1 jia1',
      focusHint: '连续区分舌尖前 ts (z)、卷舌 tʂ (zh) 与舌面 tɕ (j) 三套不送气塞擦音：先留空闭塞，再切出除阻至摩擦结束点。',
      overrides: { voice: 'male', speed: 0.97 },
    },
    {
      id: 'l2-ca-cha-qia',
      level: 'L2',
      title: '进阶 · 三套送气塞擦音 cā chā qiā',
      text: '擦插掐',
      pinyin: 'ca1 cha1 qia1',
      focusHint: '重点分辨 tsʰ (c)、tʂʰ (ch)、tɕʰ (q) 除阻后的强高频摩擦衔接送气段，将边界定在周期性浊音条纹建立处。',
      overrides: { voice: 'female', speed: 0.98 },
    },
    {
      id: 'l2-si-shi-xi',
      level: 'L2',
      title: '进阶 · 三套清擦音高频对立 sī shī xī',
      text: '丝师西',
      pinyin: 'si1 shi1 xi1',
      focusHint: '横向对比 s（高频尖锐）、ʂ（中高频偏厚）、ɕ（中上高频集中）三套清擦音的频谱重心，以及 ɿ / ʅ / i 元音共振峰。',
      overrides: { voice: 'male', speed: 0.99 },
    },
    {
      id: 'l2-zhi-chi',
      level: 'L2',
      title: '进阶 · 卷舌塞擦音送气对立 zhī chī',
      text: '知吃',
      pinyin: 'zhi1 chi1',
      focusHint: '同部位卷舌塞擦音对立：不送气 tʂ (zh) 摩擦短促即进入舌尖后元音 ʅ，送气 tʂʰ (ch) 除阻后有明显摩擦与送气延续。',
      overrides: { voice: 'female', speed: 0.97 },
    },
    {
      id: 'l2-ban-bang',
      level: 'L2',
      title: '进阶 · 前后鼻韵尾对比 bān bāng',
      text: '班帮',
      pinyin: 'ban1 bang1',
      focusHint: '聚焦元音转入前鼻尾 n 与后鼻尾 ŋ (-ng) 时的高频能量跌落点，体会低元音 a 向 ɑ 的音色与第二共振峰走向差异。',
      overrides: { voice: 'male', speed: 0.98 },
    },
    {
      id: 'l2-xian-xiang',
      level: 'L2',
      title: '进阶 · 齐齿呼前后鼻过渡 xiān xiāng',
      text: '先香',
      pinyin: 'xian1 xiang1',
      focusHint: '观察舌面擦音 ɕ (x) 后的韵母动程差异：xiān 中 iɛ 向高前鼻尾 n 靠拢，xiāng 中 iɑ 向低后鼻尾 ŋ 跌落。',
      overrides: { voice: 'female', speed: 0.99 },
    },
    {
      id: 'l2-zhen-zheng',
      level: 'L2',
      title: '进阶 · 央元音前后鼻韵尾 zhēn zhēng',
      text: '真征',
      pinyin: 'zhen1 zheng1',
      focusHint: '在相近的央元音 ə 环境中辨别前鼻音 n 与后鼻音 ŋ：注意词尾鼻化过渡时第二共振峰的一升一降。',
      overrides: { voice: 'male', speed: 1.00 },
    },
    {
      id: 'l2-wen-weng',
      level: 'L2',
      title: '进阶 · 合口呼前后鼻对比 wēn wēng',
      text: '温翁',
      pinyin: 'wen1 weng1',
      focusHint: '切分半元音滑音 w 起头后，对比央元音 ə 分别过渡到前鼻尾 n（F2 上扬）与后鼻尾 ŋ（F2 保持低位）的界限。',
      overrides: { voice: 'female', speed: 0.99 },
    },
    {
      id: 'l2-ri-er',
      level: 'L2',
      title: '进阶 · 卷舌浊擦音与卷舌元音 rì / ěr',
      text: '日耳',
      pinyin: 'ri4 / er3',
      focusHint: '观察卷舌浊擦音 ʐ (r) 兼有低频浊音杠与中高频摩擦的特征，以及停顿后卷舌元音 ɚ (er) 第三共振峰显著下压的轨迹。',
      overrides: { voice: 'male', speed: 0.96 },
    },
    {
      id: 'l2-re-cha',
      level: 'L2',
      title: '进阶 · 卷舌浊擦与送气塞擦 rè chá',
      text: '热茶',
      pinyin: 're4 cha2',
      focusHint: '对比词首卷舌浊擦音 ʐ (r) 全程带声带周期振动与词中送气卷舌塞擦音 tʂʰ (ch) 先闭塞除阻、无周期摩擦送气再起振的差异。',
      overrides: { voice: 'female', speed: 1.00 },
    },
    {
      id: 'l2-ni-hao',
      level: 'L2',
      title: '进阶 · 双上声变调与舌根擦音 nǐ hǎo',
      text: '你好',
      pinyin: 'ni3 hao3',
      focusHint: '观察双上声连读时首字自动转为阳平升调、词内舌根擦音 x (h) 呈现的柔和气流过渡，以及复韵母 ɑʊ 的开口收拢。',
      overrides: { voice: 'male', speed: 1.00 },
    },
    {
      id: 'l2-shi-jie',
      level: 'L2',
      title: '进阶 · 擦音塞擦与去声降阶 shì jiè',
      text: '世界',
      pinyin: 'shi4 jie4',
      focusHint: '先定位卷舌清擦音 ʂ (sh) 与舌尖后元音 ʅ，再切出舌面不送气塞擦音 tɕ (j) 前的闭塞空白，体会双去声的自然降阶。',
      overrides: { voice: 'female', speed: 1.01 },
    },
    {
      id: 'l2-piao-liang',
      level: 'L2',
      title: '进阶 · 三合复韵母与轻声 piào liang',
      text: '漂亮',
      pinyin: 'piao4 liang5',
      focusHint: '完整切分送气双唇塞音 pʰ (p)、三合复元音 iɑʊ (iao) 弧形轨迹、边音 l 及能量短弱的轻声后鼻音节。',
      overrides: { voice: 'male', speed: 1.02 },
    },
  ]),
  L3: Object.freeze<PracticeQuizItem[]>([
    {
      id: 'l3-ni-hao-shi-jie',
      level: 'L3',
      title: '综合 · 四字问候语流 nǐ hǎo shì jiè',
      text: '你好世界',
      pinyin: 'ni3 hao3 shi4 jie4',
      focusHint: '综合切分鼻音 n、舌根擦音 x (h)、卷舌擦音 ʂ (sh) 与舌面塞擦音 tɕ (j)，体会双上声变调与去声降阶衔接。',
      overrides: { voice: 'female', speed: 1.03, noiseFloorDb: -50 },
    },
    {
      id: 'l3-tian-qi-zhen-hao',
      level: 'L3',
      title: '综合 · 日常短句语流 tiān qì zhēn hǎo',
      text: '天气真好',
      pinyin: 'tian1 qi4 zhen1 hao3',
      focusHint: '在自然语流速度下连续分辨送气塞音 tʰ、送气舌面塞擦音 tɕʰ、不送气卷舌塞擦音 tʂ 与前鼻韵尾 n 的边界。',
      overrides: { voice: 'male', speed: 1.06, noiseFloorDb: -49 },
    },
    {
      id: 'l3-shuang-shou-geng-tian',
      level: 'L3',
      title: '综合 · 圆唇擦音与前后鼻衔接 shuāng shǒu gēng tián',
      text: '双手耕田',
      pinyin: 'shuang1 shou3 geng1 tian2',
      focusHint: '对比圆唇化卷舌擦音 ʂ (sh) 在 shuāng 与 shǒu 中的能量分布，以及舌根后鼻音 ŋ (-ng) 与舌尖前鼻音 n (-n) 的过渡。',
      overrides: { voice: 'female', speed: 1.04, noiseFloorDb: -50 },
    },
    {
      id: 'l3-zhi-shi-gai-bian',
      level: 'L3',
      title: '综合 · 六字自然语流 zhī shi gǎi biàn shì jiè',
      text: '知识改变世界',
      pinyin: 'zhi1 shi5 gai3 bian4 shi4 jie4',
      focusHint: '包含轻声短化音节 shi、两个不送气清塞音闭塞段 k / p 与多组卷舌/舌面咝音，考验连贯语流下的精确切分。',
      overrides: { voice: 'male', speed: 1.08, noiseFloorDb: -49 },
    },
    {
      id: 'l3-pu-tong-hua-ce-shi',
      level: 'L3',
      title: '综合 · 普通话水平测试语料',
      text: '普通话水平测试',
      pinyin: 'pu3 tong1 hua4 shui3 ping2 ce4 shi4',
      focusHint: '七音节标准测试语料：覆盖双唇与舌尖送气塞音 pʰ / tʰ、舌根擦音 x (h)、舌尖前送气塞擦音 tsʰ (c) 及多处后鼻韵尾 ŋ。',
      overrides: { voice: 'female', speed: 1.07 },
    },
    {
      id: 'l3-sheng-mu-yun-mu-qie-fen',
      level: 'L3',
      title: '综合 · 声母韵母切分语料',
      text: '声母韵母切分',
      pinyin: 'sheng1 mu3 yun4 mu3 qie1 fen1',
      focusHint: '包含卷舌擦音 ʂ、双唇鼻音 m、撮口半元音 ɥ、送气舌面塞擦音 tɕʰ (q) 与唇齿擦音 f，注意辨别前鼻音 n 与后鼻音 ŋ。',
      overrides: { voice: 'male', speed: 1.04 },
    },
    {
      id: 'l3-qian-hou-bi-yun-wei',
      level: 'L3',
      title: '综合 · 前后鼻韵尾对照语料',
      text: '前后鼻韵尾对照',
      pinyin: 'qian2 hou4 bi2 yun4 wei3 dui4 zhao4',
      focusHint: '依次切分送气舌面塞擦音 tɕʰ、舌根擦音 x、清不送气塞音 p / t、半元音 ɥ / w 与卷舌塞擦音 tʂ，聚焦三合/二合复韵母与前鼻尾 n。',
      overrides: { voice: 'female', speed: 1.05 },
    },
    {
      id: 'l3-ping-qiao-she-xun-lian',
      level: 'L3',
      title: '综合 · 平翘舌与送气综合训练',
      text: '平翘舌综合训练',
      pinyin: 'ping2 qiao4 she2 zong1 he2 xun4 lian4',
      focusHint: '同一语流中交替出现送气音 pʰ / tɕʰ、卷舌擦音 ʂ (sh)、舌尖前塞擦音 ts (z)、舌面擦音 ɕ (x) 与边音 l，注意前后鼻韵尾收束。',
      overrides: { voice: 'male', speed: 1.06 },
    },
    {
      id: 'l3-si-sheng-diao-zhi',
      level: 'L3',
      title: '综合 · 声调调值分析语料',
      text: '四声调值分析',
      pinyin: 'si4 sheng1 diao4 zhi2 fen1 xi1',
      focusHint: '依次呈现去声、阴平与阳平连读调型，练习舌尖前擦音 s、卷舌擦音 ʂ、卷舌塞擦音 tʂ 与舌面擦音 ɕ 的连续切分。',
      overrides: { voice: 'female', speed: 1.05 },
    },
    {
      id: 'l3-shan-qing-shui-xiu',
      level: 'L3',
      title: '综合 · 七字写景短句山青水秀风光好',
      text: '山青水秀风光好',
      pinyin: 'shan1 qing1 shui3 xiu4 feng1 guang1 hao3',
      focusHint: '较快自然语速下的七字连读：重点捕捉送气塞擦音 tɕʰ (q) 的摩擦与送气、复韵母 ueɪ / ioʊ 动程以及舌根清塞音 k (g) 闭塞。',
      overrides: { voice: 'male', speed: 1.11 },
    },
    {
      id: 'l3-chun-mian-bu-jue-xiao',
      level: 'L3',
      title: '综合 · 五言诗句春眠不觉晓',
      text: '春眠不觉晓',
      pinyin: 'chun1 mian2 bu4 jue2 xiao3',
      focusHint: '五言诗节奏朗读：感受送气卷舌塞擦音 tʂʰ (ch) 圆唇摩擦、鼻音 m 能量台阶、清塞音 p 除阻及撮口音节 tɕyɛ 与三合元音 iɑʊ。',
      overrides: { voice: 'female', speed: 0.99 },
    },
    {
      id: 'l3-chuang-qian-ming-yue-guang',
      level: 'L3',
      title: '综合 · 五言诗句窗前明月光',
      text: '窗前明月光',
      pinyin: 'chuang1 qian2 ming2 yue4 guang1',
      focusHint: '五言诗连读韵律：连续切分圆唇卷舌送气塞擦音 tʂʰ (ch)、舌面送气塞擦音 tɕʰ (q)、鼻音 m、撮口半元音 ɥ (yu) 与舌根清塞音 k (g)。',
      overrides: { voice: 'male', speed: 0.98 },
    },
    {
      id: 'l3-hai-shang-sheng-ming-yue',
      level: 'L3',
      title: '综合 · 五言诗句海上生明月',
      text: '海上生明月',
      pinyin: 'hai3 shang4 sheng1 ming2 yue4',
      focusHint: '对比半上声后的两次卷舌清擦音 ʂ (sh)、连续三个后鼻韵尾 ŋ (-ng) 的高频跌落点，以及句末撮口韵母 yɛ。',
      overrides: { voice: 'female', speed: 1.01 },
    },
    {
      id: 'l3-ke-xue-tan-suo',
      level: 'L3',
      title: '综合 · 七字现代短语科学探索无止境',
      text: '科学探索无止境',
      pinyin: 'ke1 xue2 tan4 suo3 wu2 zhi3 jing4',
      focusHint: '高语速七字综合挑战：接连出现舌根与舌尖送气塞音 kʰ / tʰ、清擦音 ɕ / s、半元音 w 与卷舌/舌面不送气塞擦音 tʂ / tɕ。',
      overrides: { voice: 'male', speed: 1.13, noiseFloorDb: -50 },
    },
  ]),
});

export const PRESETS = MANDARIN_PRESETS;
export const MANDARIN_PRACTICE_BANK = PRACTICE_BANK;
