# mandarin-ipa

Phonologically accurate Mandarin Chinese (Putonghua) **Hanzi & Pinyin → IPA** transcription engine for JavaScript and TypeScript. Extracted from [T·Grid](https://github.com/kasumikitsune/tgrid), designed for corpus linguistics, Praat/MFA speech annotation, TTS frontends, and language learning tools.

面向语音学标注、语料库语言学、语音合成前端与教学工具的普通话**汉字/拼音 → 国际音标（IPA）**开源引擎（抽离自 [T·Grid](https://github.com/kasumikitsune/tgrid)），支持汉学派、宽式、严式三套音标体系、韵律连读变调、北京话儿化音系合并及轻声弱化/清塞音浊化。

---

## Highlights / 核心特性

- **Dual Entrypoints / 双入口按需架构**
  - `mandarin-ipa`: Full Hanzi / Pinyin / digits / silence-tag mixed-text transcription; lazily loads optional `pinyin-pro` via dynamic `import('pinyin-pro')` only when Hanzi or verbalized digits are encountered.
  - `mandarin-ipa/pinyin`: **Zero external dependencies** (`~19.2 KB` minified + gzipped), providing strict Mandarin phonotactic syllable parsing/formatting, multi-syllable Pinyin sandhi (`convertPinyinSequence`), erhua rhotacization, and IPA conversion.
- **Three Phonetic Transcription Schools / 三套音标学派与细粒度开关**
  - `'sinological'` (赵元任/罗常培汉学派传统: `ɿ / ʅ`, `ʈʂ / ʐ`, `ɤ`, `ɡ`)
  - `'broad'` (宽式音位标音: `ɹ̩ / ɻ̩`, `tʂ / ɻ`, `po`, ASCII `g`)
  - `'strict'` (严式语音标音: tie-bars `ʈ͡ʂ / t͡ɕ / t͡s`, fricative syllabic `z̩ / ʐ̩`, `ɑŋ / ʊŋ`, tone-conditioned mid-vowel compression `t͡ɕiu˥˥` vs `t͡ɕioʊ˨˩˦`)
  - Every phonetic detail (`apicalVowel`, `rInitial`, `retroflex`, `tieBar`, `narrowVowels`, `scriptG`, `zeroInitial`) can be individually overridden.
- **Prosodic & Morphological Sandhi / 连读变调与词法轻声**
  - Consecutive T3 sandhi respecting word boundaries (`展览馆` 2+1 `zhán lán guǎn` vs `纸老虎` / `水很冷` 1+2 `zhǐ láo hǔ` / `shuǐ hén lěng`, 4+ syllable prosodic feet `小展览馆` `xiǎo zhán lán guǎn`), plus optional half-third `˨˩` (`21`).
  - Morphological `一` (`yi`) & `不` (`bu`) sandhi: distinguishes ordinals/counting (`第一 dì yī`, `一二三 yī èr sān`), reduplication (`看一看 kàn yi kàn`, `好不好 hǎo bu hǎo`), V-不-C potential complements (`看不见 kàn bu jiàn`), and Subject+不+Verb (`他不来 tā bù lái`, `我不去 wǒ bú qù`).
  - Particle neutralization (`我的 wǒ de`, `走了 zǒu le`, `去过 qù guo`) while preserving lexical full-tone compounds (`获得 huò dé`, `酒吧 jiǔ bā`).
- **Word-Aware Beijing Erhua / 词法感知的儿化音系**
  - Merges genuine erhua suffixes (`花儿 huār → xua˞˥˥`, `一点儿 yì diǎnr → i˥˩ tia˞˨˩˦`, `字儿 zìr → tsə˞˥˩`, `鹅儿 é'r → ɤ˞˧˥`, nasalized `-ŋr → ã˞ / ə̃˞ / ũ˞`) while keeping non-erhua words intact (`儿童 ér tóng`, `儿子 ér zi`, `女儿 nǚ ér`, `婴儿 yīng ér`).
- **Neutral-Tone Vowel Reduction & Obstruent Voicing / 轻声央化与清塞音弱化浊化**
  - Optional `neutralTone.reduceVowel` (`ɤ → ə`, `a / ya / wa / ia / ua → ɐ / jɐ / wɐ / iɐ / uɐ`, enabled by default).
  - Optional `neutralTone.voicingInNeutral` (default `false`): voices unaspirated stops and affricates `b, d, g, j, z, zh` in neutral-tone syllables (`tone === 0`) to `[b, d, ɡ/g, dʑ/d͡ʑ, dz/d͡z, ɖʐ/ɖ͡ʐ/dʐ/d͡ʐ]`, while keeping aspirated `p, t, k, q, c, ch` voiceless aspirated.

---

## Installation / 安装

```bash
# Full Hanzi + Pinyin support (installs optional peer dependency pinyin-pro)
# 完整汉字 + 拼音混排转写（安装可选依赖 pinyin-pro）
npm install mandarin-ipa pinyin-pro

# Zero-dependency Pinyin-only usage
# 仅使用 ./pinyin 纯拼音零依赖模式（无需安装 pinyin-pro）
npm install mandarin-ipa
```

---

## Quick Start / 快速上手

### 1. Hanzi & Mixed Text (`mandarin-ipa`)

```ts
import {
  mandarinToIpa,
  mandarinToPinyin,
  convertMandarinText,
  extractPolyphones
} from 'mandarin-ipa';

// Default Sinological IPA with Chao contour tone letters
await mandarinToIpa('我说妈这个词。');
// => "wo˨˩˦ ʂuo˥˥ ma˥˥ ʈʂɤ˥˩ kə tsʰɿ˧˥"

// Switch preset & enable half-third tone + neutral-tone unaspirated voicing
await mandarinToIpa('爸爸看着我的桌子。', {
  ipaPreset: 'strict',
  sandhi: { halfThirdTone: true },
  neutralTone: { voicingInNeutral: true }
});
// => "pa˥˩ bɐ kʰan˥˩ ɖ͡ʐə wɔ˨˩ də ʈ͡ʂuɔ˥˥ d͡zz̩"

// Rich structured output with syllable units, character offsets & polyphone candidates
const res = await convertMandarinText('银行2026年 <pau> 花儿开了', {
  customDict: { 重庆: 'chóng qìng' }
});
// res.pinyinText => "yín háng èr líng èr liù nián <pau> huār kāi le"
// res.ipaText    => "in˧˥ xaŋ˧˥ ɚ˥˩ liŋ˧˥ ɚ˥˩ liou˥˩ niɛn˧˥ <pau> xua˞˥˥ kʰai˥˥ lə"

// Inspect polyphonic characters and candidate readings in context
const polyphones = await extractPolyphones('音乐让人快乐');
// polyphones[0] => { char: '乐', charIndex: 1, selectedPinyin: 'yuè', candidates: ['yuè', 'lè', ...] }
```

### 2. Zero-Dependency Pinyin Subpath (`mandarin-ipa/pinyin`)

```ts
import {
  pinyinToIpa,
  convertPinyinSequence,
  pinyinSyllableToIpa,
  parsePinyinSyllable,
  formatPinyinSyllable,
  buildIpaOptionsFromConfig
} from 'mandarin-ipa/pinyin';

// Multi-syllable Pinyin phrase -> T3 sandhi -> Pinyin & IPA (zero external dependencies)
const seq = convertPinyinSequence("ni3 hao3, xi1'an1!", {
  punctuationMode: 'attach-prev'
});
// seq.pinyinText => "ní hǎo, xī ān!"
// seq.ipaText    => "ni˧˥ xau˨˩˦, ɕi˥˥ an˥˥!"

// Prosodic word spacing resolves 1+2 vs 2+1 3rd-tone sandhi in Pinyin
convertPinyinSequence('zhǐ lǎohǔ').pinyinText;   // => "zhǐ láo hǔ" (1+2)
convertPinyinSequence('zhǎnlǎn guǎn').pinyinText; // => "zhán lán guǎn" (2+1)

// Single-syllable conversion with granular overrides
const opts = buildIpaOptionsFromConfig({
  ipaPreset: 'broad',
  neutralTone: { voicingInNeutral: true }
});
pinyinSyllableToIpa('zhe0', opts); // => "dʐə"
pinyinSyllableToIpa('ge0', opts);  // => "gə"
```

---

## Configuration Reference / 配置项说明

All high-level functions (`mandarinToIpa`, `mandarinToPinyin`, `convertMandarinText`, `convertPinyinSequence`, `pinyinToIpa`, `buildIpaOptionsFromConfig`, `createDefaultMandarinConfig`) accept **deep-partial overrides** (`MandarinConvertOptions` / `MandarinIpaConfigOverrides`) and automatically merge with defaults:

| Option | Type | Default | Description / 说明 |
| --- | --- | --- | --- |
| `ipaPreset` | `'sinological' \| 'broad' \| 'strict'` | `'sinological'` | Phonetic transcription preset / 音标学派预设 |
| `ipaToneStyle` | `'chao-contour' \| 'chao-single' \| 'superscript' \| 'digits' \| 'none'` | `'chao-contour'` | Tone notation (`˥˥`, `˥`, `⁵⁵`, `55`, or none) |
| `pinyinFormat` | `'tone-marks' \| 'tone-numbers' \| 'tone-numbers-v' \| 'toneless'` | `'tone-marks'` | Formatted Pinyin style (`lǜ`, `lü4`, `lv4`, `lü`) |
| `erhua` | `'auto' \| 'off'` | `'auto'` | Word-aware Beijing erhua merging in Hanzi mode |
| `zeroInitial` | `'bare' \| 'glottal'` | `'bare'` | Prepend `ʔ` on zero-initial `a/o/e/ê/er` finals (`ʔan˥˥`, `ʔɚ˧˥`) |
| `punctuationMode` | `'ignore' \| 'attach-prev' \| 'keep'` | `'ignore'` | Punctuation handling in output tokens |
| `digitMode` | `'verbalize' \| 'keep'` | `'verbalize'` | Verbalize Arabic digits to Chinese numerals in Hanzi mode |
| `latinInIpa` | `'keep' \| 'skip'` | `'keep'` | Keep or omit non-Pinyin Latin tokens (e.g. `F0`, `VOT`) in IPA |
| `sandhi.thirdTone` | `boolean` | `true` | Prosodic T3 + T3 → T2 + T3 sandhi |
| `sandhi.halfThirdTone` | `boolean` | `false` | Output half-third `˨˩` / `²¹` / `21` before non-T3 syllables |
| `sandhi.yiSandhi` | `boolean` | `true` | Morphological `一` sandhi (Hanzi mode) |
| `sandhi.buSandhi` | `boolean` | `true` | Morphological `不` sandhi (Hanzi mode) |
| `sandhi.neutralParticles` | `boolean` | `true` | Lexical particle & aspectual neutralization (`的/地/得/了/着/过/吧/吗/呢/啊`) |
| `sandhi.reduplication` | `boolean` | `true` | Reduplication tone sandhi (`AA`, `AA+儿`, `ABB`, `AABB`, `ABAB`) |
| `neutralTone.mark` | `'none' \| 'dot' \| 'zero'` | `'none'` | Neutral tone suffix (`꜋/꜊/꜉/꜌`, `·`, `0` / `⁰`) |
| `neutralTone.reduceVowel` | `boolean` | `true` | Centralize neutral `e → ə` and `a/ya/wa/ia/ua → ɐ/jɐ/wɐ/iɐ/uɐ` |
| `neutralTone.voicingInNeutral` | `boolean` | `false` | Voice unaspirated `b/d/g/j/z/zh` in neutral tone (`tone === 0`) |
| `ipaGranular` | `Partial<IpaGranularConfig>` | *(per preset)* | Override `apicalVowel`, `rInitial`, `retroflex`, `tieBar`, `narrowVowels`, `scriptG` |
| `customDict` | `Record<string, string>` | `{}` | Longest-match word Pinyin overrides (supports 2-char erhua like `{ 花儿: 'huār' }`) |
| `polyphoneOverrides` | `Map \| Record` | `undefined` | Per-occurrence character reading override (`"charIndex"` when `intervalIndex === 0`, or `"intervalIndex:charIndex"` for any interval) |

---

## Ecosystem Comparison & Honest Linguistic Boundaries / 生态对比与语言学边界说明

### Comparison with Existing JS/TS Packages / 与现有库对比

| Capability / 维度 | `mandarin-ipa` (`.`) | `mandarin-ipa/pinyin` | `pinyin-to-ipa` | `pinyin-pro` |
| --- | --- | --- | --- | --- |
| Direct Hanzi → IPA | Yes (via lazy `pinyin-pro`) | No (Pinyin input) | No (single Pinyin syllable/word) | Hanzi → Pinyin only (no IPA) |
| Runtime Dependencies | `pinyin-pro` (optional peer) | **0 dependencies** | External dict/tables | Self-contained (~319 KB CJS/ESM dict) |
| IPA Transcription Schools | `sinological` / `broad` / `strict` + 6 granular toggles | `sinological` / `broad` / `strict` + 6 granular toggles | Single fixed scheme | N/A |
| Prosodic 3+ T3 Sandhi (2+1 vs 1+2) | Word- & lexicon-aware | Word-spacing-aware | No | Basic pair T3 option |
| Morphological `一` / `不` / Particle Sandhi | Context-aware (`第一`, `看不见`, `酒吧`, `获得`) | Surface Pinyin tones only (see below) | No | Basic `一` / `不` sandhi |
| Beijing Erhua Rhotacization | Word-aware (`花儿` vs `女儿/儿童`) + full rhotic table | Orthographic `-r` / `'r` + full rhotic table | Limited / non-rhotacized | No IPA rhotics |
| Neutral-Tone Obstruent Voicing | Configurable (`voicingInNeutral`) | Configurable (`voicingInNeutral`) | No | N/A |

### Honest Linguistic Boundaries / 客观局限与边界说明

1. **Pure Pinyin Mode (`mandarin-ipa/pinyin`, `convertPinyinSequence`) Without Hanzi Glyphs / 纯拼音模式缺少汉字字形时的同音词法边界**
   - In Mandarin phonology, **Third Tone Sandhi** (`T3 + T3 → T2 + T3`) and **Half-Third Tone** (`T3 → 21` before non-T3) apply across the board phonologically, so `convertPinyinSequence` executes them automatically (and uses Pinyin word spacing/apostrophes to distinguish `zhǐ lǎohǔ` `[1+2]` from `zhǎnlǎn guǎn` `[2+1]`).
   - By contrast, **`一` (`yi1`) sandhi, `不` (`bu4`) sandhi, and modal/structural particle neutralization are morpho-lexical rules bound to specific Hanzi morphemes**, NOT general phonological rules over the syllables `yi1` or `bu4`:
     - **`yi1` homophony (`第一` vs `一天` vs `医生`)**: Without Hanzi glyphs, `yi1` in `yī shēng` (`医生`) or `yī yuàn` (`医院`) is indistinguishable from `一` in `yī tiān` (`一天 → yì tiān`), and `di4 yi1 ming2` cannot distinguish ordinal `第一名` (`dì yī míng`, retains citation T1) from `递一名` (`dì yì míng`, changes to T4).
     - **`bu4` homophony (`看不见` vs `看部件` vs `部队`)**: Without Hanzi glyphs, `bu4` in `bù duì` (`部队`) is indistinguishable from `不对` (`bú duì`), and `kan4 bu4 jian4` cannot distinguish the V-不-C potential complement `看不见` (`kàn bu jiàn`, neutralizes `bu` to tone 0) from verb + noun `看部件` (`kàn bù jiàn`, retains citation T4).
     - **Space-separated 3-T3 ambiguity**: Space-separated `zhi3 lao3 hu3` lacks Hanzi lexical heads (`纸` + `老虎`), so it defaults to `2+1` (`zhí láo hǔ`) unless written with Pinyin word grouping (`zhǐ lǎohǔ → zhǐ láo hǔ`).
   - Therefore, `convertPinyinSequence` **intentionally avoids mutating `yi1` / `bu4` or guessing neutral particles** in pure Pinyin input so ordinary words like `医生 (yī shēng)` and `部队 (bù duì)` are never corrupted. When morpho-lexical sandhi is required, either pass Hanzi text to `convertMandarinText` / `mandarinToIpa`, or write surface sandhi/neutral tones directly in Pinyin (`kàn bu jiàn`, `yí gè`).

2. **Syntactic vs. Lexical Disambiguation in Hanzi Mode / 汉字模式的句法歧义边界**
   - `mandarin-ipa` combines `pinyin-pro` word segmentation with curated prosodic/morphological lexicons rather than running a heavy neural constituency parser. Rare classical readings, personal names, or syntactically ambiguous strings (e.g., `行` or `长` in unusual proper nouns) can be deterministically pinned via `customDict` or per-character `polyphoneOverrides`.

---

## Bundle Size / 打包体积数据

Measured directly on the compiled ESM output in `dist/` using `esbuild` minification and `gzip -9` (excluding optional peer dependency `pinyin-pro`, which is dynamically imported on demand only in Hanzi mode):

| Entrypoint / Module | Raw Size (`dist/`) | Minified (`esbuild`) | Minified + `gzip -9` | External Dependencies |
| --- | ---: | ---: | ---: | --- |
| **`mandarin-ipa/pinyin`** *(complete reachable graph: 4 ESM modules)* | **123,105 B (120.22 KB)** | **63,426 B (61.94 KB)** | **19,617 B (19.16 KB)** | **0 (Zero-dep)** |
| **`mandarin-ipa`** *(complete reachable graph: 6 ESM modules)* | **178,366 B (174.19 KB)** | **85,425 B (83.42 KB)** | **26,556 B (25.93 KB)** | Optional lazy `pinyin-pro` |
| `dist/types.js` | 4,508 B (4.40 KB) | 2,452 B (2.39 KB) | 853 B (0.83 KB) | — |
| `dist/ipaRules.js` | 26,111 B (25.50 KB) | 15,854 B (15.48 KB) | 4,430 B (4.33 KB) | — |
| `dist/sandhi.js` | 56,642 B (55.31 KB) | 31,638 B (30.90 KB) | 9,746 B (9.52 KB) | — |
| `dist/pinyin.js` *(subpath entry module)* | 35,844 B (35.00 KB) | 13,482 B (13.17 KB) | 4,753 B (4.64 KB) | — |
| `dist/converter.js` *(Hanzi & mixed-text engine)* | 55,079 B (53.79 KB) | 21,649 B (21.14 KB) | 7,846 B (7.66 KB) | Dynamic `import('pinyin-pro')` |
| `dist/index.js` *(main re-export entry)* | 182 B (0.18 KB) | 350 B (0.34 KB) | 193 B (0.19 KB) | — |

---

## License / 开源协议

[MIT](./LICENSE) © 2026 KasumiKitsune & T·Grid Contributors
