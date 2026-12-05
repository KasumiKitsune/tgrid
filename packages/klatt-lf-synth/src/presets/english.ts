/**
 * klatt-lf-synth — English Acoustic Contrast Examples (`klatt-lf-synth/presets/english`)
 *
 * Extracted into an independent `presets/english` subpath module so core
 * speech synthesis consumers do not bundle acoustic contrast example metadata unless needed.
 */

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
