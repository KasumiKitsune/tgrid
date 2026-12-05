/**
 * klatt-lf-synth — Mandarin Acoustic Contrast Examples (`klatt-lf-synth/presets/mandarin`)
 *
 * Extracted into an opt-in subpath (`klatt-lf-synth/presets/mandarin`) so pure
 * synthesis consumers of `klatt-lf-synth/frontends/mandarin` do not bundle
 * minimal-pair acoustic example metadata.
 */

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

export const PRESETS: typeof MANDARIN_PRESETS = MANDARIN_PRESETS;
