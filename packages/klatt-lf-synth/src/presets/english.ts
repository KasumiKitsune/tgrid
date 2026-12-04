/**
 * klatt-lf-synth — English Phonetics Teaching Presets & Tiered Practice Bank
 *
 * Extracted into an independent `presets/english` subpath module so core
 * speech synthesis consumers do not bundle host teaching/quiz copy unless needed.
 */

import type { EnglishCompileOverrides } from '../frontends/english/types.js';

export interface EnglishPresetItem {
  id: string;
  title: string;
  text: string;
  ipa?: string;
}

export interface EnglishPresetGroup {
  group: string;
  description?: string;
  items: readonly EnglishPresetItem[];
}

export interface EnglishPracticeQuizItem {
  id: string;
  level: 'L1' | 'L2' | 'L3';
  title: string;
  text: string;
  ipa?: string;
  focusHint: string;
  overrides?: EnglishCompileOverrides;
}

export const ENGLISH_PRESETS: readonly EnglishPresetGroup[] = Object.freeze<EnglishPresetGroup[]>([
  {
    group: '松紧元音与前元音时长对比',
    description:
      '观察松紧元音 /iː/ vs /ɪ/、/uː/ vs /ʊ/ 共振峰分布，以及词尾清浊塞音前的元音时长剪切（Pre-fortis Clipping）',
    items: [
      { id: 'en-sheep-ship', title: 'sheep / ship（紧长 /iː/ vs 松短 /ɪ/）', text: 'sheep / ship', ipa: '/ˈʃiːp / ˈʃɪp/' },
      { id: 'en-pool-pull', title: 'pool / pull（圆唇后元音 /uː/ vs /ʊ/ + 词尾暗 [ɫ]）', text: 'pool / pull', ipa: '/ˈpuːɫ / ˈpʊɫ/' },
      { id: 'en-beat-bead', title: 'beat / bead（清浊词尾前元音时长对比）', text: 'beat / bead', ipa: '/ˈbiːt / ˈbiːd/' },
      { id: 'en-cap-cab', title: 'cap / cab（低前元音 /æ/ 与词尾清浊对比）', text: 'cap / cab', ipa: '/ˈkʰæp / ˈkʰæb/' },
    ],
  },
  {
    group: '塞音送气与 /s/ 复辅音去送气',
    description: '对比词首送气清塞音 [pʰ, tʰ, kʰ]、浊塞音声杠 [b, d, ɡ] 以及 /s/ 后复辅音自动去送气 [sp, st, sk]',
    items: [
      { id: 'en-pat-bat-spy', title: 'pat / bat / spy（送气 [pʰ] · 浊音 [b] · 去送气 [sp]）', text: 'pat / bat / spy' },
      { id: 'en-tie-die-sty', title: 'tie / die / sty（齿龈塞音三向 VOT 对立）', text: 'tie / die / sty' },
      { id: 'en-coat-goat-sky', title: 'coat / goat / sky（软腭塞音与 /sk/ 复辅音）', text: 'coat / goat / sky' },
    ],
  },
  {
    group: '齿间擦音与咝音四向对立',
    description:
      '攻克英语标志性低幅弥散齿间擦音 /θ, ð/ 与高频尖锐齿龈咝音 /s, z/、唇齿音 /f, v/ 及龈后圆唇 /ʃ/',
    items: [
      { id: 'en-think-sink-fink', title: 'think / sink / fink（/θ/ vs /s/ vs /f/ 频谱与 F2 音征）', text: 'think / sink / fink' },
      { id: 'en-this-dis-zis', title: 'this / dis / zis（真浊齿间擦音 /ð/ vs /d/ vs /z/）', text: 'this / dis / zis' },
      { id: 'en-thin-shin-sin', title: 'thin / shin / sin（齿间 /θ/ · 龈后圆唇 /ʃ/ · 齿龈 /s/）', text: 'thin / shin / sin' },
      { id: 'en-fan-van-sip-zip', title: 'fan / van / sip / zip（唇齿与齿龈清浊擦音配对）', text: 'fan / van / sip / zip' },
    ],
  },
  {
    group: '流音王牌：卷舌 /ɹ/ 与明暗边音 /l ~ ɫ/',
    description:
      '观察美式近音 /ɹ/ 标志性第三共振峰 F3 深度下探（~1800 Hz），对比词首明边音 Clear /l/ 与词尾软腭化暗边音 Dark [ɫ]',
    items: [
      { id: 'en-light-right', title: 'light / right（词首明边音 /l/ vs 美式近音 /ɹ/ F3 落差）', text: 'light / right', ipa: '/ˈlaɪt / ˈɹaɪt/' },
      { id: 'en-lead-read-feel', title: 'lead / read / feel（明边音 · 近音 · 词尾暗边音 [ɫ]）', text: 'lead / read / feel' },
      { id: 'en-milk-ball-world', title: 'milk / ball / world（词尾软腭化暗边音与卷舌韵尾）', text: 'milk / ball / world' },
    ],
  },
  {
    group: '五大双元音饱满动程',
    description: '追踪英语五大双元音 /eɪ, aɪ, ɔɪ, aʊ, oʊ/ 在第一、二共振峰平面上的大幅平滑滑音轨迹',
    items: [
      { id: 'en-bait-bite-boy', title: 'bait / bite / boy（前滑双元音 /eɪ, aɪ, ɔɪ/）', text: 'bait / bite / boy' },
      { id: 'en-bout-boat-bought', title: 'bout / boat / bought（后圆唇双元音 /aʊ, oʊ/ vs /ɔː/）', text: 'bout / boat / bought' },
      { id: 'en-voice-choice-loud', title: 'voice / choice / loud（浊擦音/塞擦音 + 双元音动程）', text: 'voice / choice / loud' },
    ],
  },
  {
    group: '多音节重音移位与央元音弱读',
    description:
      '体验英语 Stress-Timed 重音等时波浪律动：主重音 H* 语调峰与非重读音节 /ə/ 的时长压缩与中心弱化',
    items: [
      { id: 'en-photo-family', title: 'photograph / photography / photographic（重音移位三联词）', text: 'photograph / photography / photographic' },
      { id: 'en-banana-support', title: 'banana / today / support（首尾央元音 /ə/ 弱读对比）', text: 'banana / today / support' },
      { id: 'en-hello-sentence', title: 'Hello world, nice to meet you（日常自然连读语流）', text: 'Hello world, nice to meet you' },
    ],
  },
]);

export const PRESETS: typeof ENGLISH_PRESETS = ENGLISH_PRESETS;

export const ENGLISH_PRACTICE_BANK: Readonly<{
  L1: readonly EnglishPracticeQuizItem[];
  L2: readonly EnglishPracticeQuizItem[];
  L3: readonly EnglishPracticeQuizItem[];
}> = Object.freeze({
  L1: Object.freeze<EnglishPracticeQuizItem[]>([
    {
      id: 'en-l1-sheep-ship',
      level: 'L1',
      title: '入门 1：松紧高前元音 sheep / ship',
      text: 'sheep / ship',
      ipa: '/ˈʃiːp / ˈʃɪp/',
      focusHint: '定位龈后擦音 ʃ 的高频杂音结束点，对比紧长元音 iː 与松短元音 ɪ 的共振峰高度与时长。',
      overrides: { voice: 'female', speed: 0.94 },
    },
    {
      id: 'en-l1-pat-bat',
      level: 'L1',
      title: '入门 2：送气清塞音与浊塞音 pat / bat',
      text: 'pat / bat',
      ipa: '/ˈpʰæt / ˈbæt/',
      focusHint: '观察 pat 除阻后的长送气段（pʰ），对比 bat 闭塞期的低频浊音声杠与短促释放。',
      overrides: { voice: 'male', speed: 0.94 },
    },
    {
      id: 'en-l1-light-right',
      level: 'L1',
      title: '入门 3：边音与美式近音 light / right',
      text: 'light / right',
      ipa: '/ˈlaɪt / ˈɹaɪt/',
      focusHint: '观察 light 词首 l 的舌尖释放突变，对比 right 词首 ɹ 极低的第三共振峰（F3）平滑上滑进入双元音 aɪ。',
      overrides: { voice: 'female', speed: 0.95 },
    },
    {
      id: 'en-l1-beat-bead',
      level: 'L1',
      title: '入门 4：词尾清浊与前元音时长 beat / bead',
      text: 'beat / bead',
      ipa: '/ˈbiːt / ˈbiːd/',
      focusHint: '重点测量清塞音尾 t 前被剪切的较短 iː，对比浊塞音尾 d 前明显延长的饱满 iː。',
      overrides: { voice: 'female', speed: 0.95 },
    },
  ]),
  L2: Object.freeze<EnglishPracticeQuizItem[]>([
    {
      id: 'en-l2-think-sink',
      level: 'L2',
      title: '进阶 1：齿间擦音与鼻塞复韵尾 think / sink',
      text: 'think / sink',
      ipa: '/ˈθɪŋk / ˈsɪŋk/',
      focusHint: '对比 θ 低幅平坦的弥散摩擦与 s 7800Hz+ 强咝音，并切分后鼻音 ŋ 到软腭清塞音 k 的闭塞除阻。',
      overrides: { voice: 'female', speed: 0.98 },
    },
    {
      id: 'en-l2-pie-spy',
      level: 'L2',
      title: '进阶 2：/s/ 后复辅音去送气 pie / spy',
      text: 'pie / spy',
      ipa: '/ˈpʰaɪ / ˈspaɪ/',
      focusHint: '对比词首 pʰ 约 68 ms 的强送气段，以及 spy 中 s 闭塞后仅约 16 ms 的不送气短除阻 p。',
      overrides: { voice: 'male', speed: 0.98 },
    },
    {
      id: 'en-l2-banana-today',
      level: 'L2',
      title: '进阶 3：多音节重音与央元音弱读 banana / today',
      text: 'banana / today',
      ipa: '/bəˈnænə / təˈdeɪ/',
      focusHint: '观察非重读音节 ə 的超短时长与低能量，对比主重音音节 næ 与 deɪ 的饱满共振峰与基频拱峰。',
      overrides: { voice: 'female', speed: 1.0 },
    },
    {
      id: 'en-l2-feel-milk',
      level: 'L2',
      title: '进阶 4：词尾软腭化暗边音 feel / milk',
      text: 'feel / milk',
      ipa: '/ˈfiːɫ / ˈmɪɫk/',
      focusHint: '追踪前元音向词尾暗边音 ɫ 过渡时第二共振峰 F2 向 950 Hz 大幅下沉的软腭化轨迹。',
      overrides: { voice: 'male', speed: 0.98 },
    },
  ]),
  L3: Object.freeze<EnglishPracticeQuizItem[]>([
    {
      id: 'en-l3-hello-world',
      level: 'L3',
      title: '综合 1：经典日常问候语流',
      text: 'Hello world, nice to meet you',
      focusHint: '在连续语流中切分喉擦音 h、卷舌长元音 ɜ˞ + ɫd 韵尾，以及弱读功能词 tə 的自然过渡。',
      overrides: { voice: 'female', speed: 1.02, noiseFloorDb: -52 },
    },
    {
      id: 'en-l3-think-light-right',
      level: 'L3',
      title: '综合 2：齿间音与流音全明星短句',
      text: 'Think about this light and right voice',
      focusHint: '综合检验 θ/ð 清浊齿间擦音、ə 弱读连读、l/ɹ 流音 F3 对立以及双元音 ɔɪ 的切分精度。',
      overrides: { voice: 'male', speed: 1.02, noiseFloorDb: -50 },
    },
    {
      id: 'en-l3-photo-shift',
      level: 'L3',
      title: '综合 3：多音节重音移位对比',
      text: 'photograph / photography',
      focusHint: '对比 photograph 首音节重读与 photography 第二音节强送气 tʰɑː 重读导致的整词节奏重组。',
      overrides: { voice: 'female', speed: 1.0, noiseFloorDb: -52 },
    },
    {
      id: 'en-l3-phonetics-practice',
      level: 'L3',
      title: '综合 4：语音合成专业术语语流',
      text: 'English phonetics synthesis practice',
      focusHint: '挑战多音节学术词汇中的复辅音 pʰɹ/ŋɡl、齿间擦音 θ 与交替重音等时律动切分。',
      overrides: { voice: 'female', speed: 1.02, noiseFloorDb: -50 },
    },
  ]),
});

export const PRACTICE_BANK: typeof ENGLISH_PRACTICE_BANK = ENGLISH_PRACTICE_BANK;
