# klatt-lf-synth

**Zero-dependency physical vocal-tract speech synthesis & millisecond-accurate Ground-Truth phonetic timeline engine (Mandarin · Japanese · English)**  
**零依赖物理声道语音合成与毫秒级真值音素边界引擎（普通话 · 日语 · 英语）**

[![npm version](https://img.shields.io/npm/v/klatt-lf-synth.svg)](https://www.npmjs.com/package/klatt-lf-synth)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![ESM Only](https://img.shields.io/badge/module-ESM-brightgreen.svg)](./package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](./tsconfig.json)

[English](#english) | [中文说明](#中文说明)

## English

`klatt-lf-synth` is a standalone, pure TypeScript/ESM acoustic-articulatory formant speech synthesizer paired with deterministic, millisecond-accurate **Ground-Truth phonetic boundary compilers** for **Mandarin Chinese (`zh`)**, **Japanese (`ja`)**, and **American English (`en`)**.

Unlike black-box neural TTS models whose internal frame alignments must be estimated post-hoc, `klatt-lf-synth` compiles every utterance into explicit biomechanical control knots and exact acoustic landmark timestamps (`0 .. duration` with zero gaps) before synthesizing audio through a 4x-oversampled Fant LF glottal source and normal-form complex-pole Klatt vocal tract. Every stop closure, burst/release, voice onset time (VOT), nasal/lateral pole-zero coupling, tap, and devoiced vowel in the output waveform aligns deterministically with its returned `groundTruth` phone and syllable intervals—and exports directly to **16/32-bit `.wav`**, **Praat `.TextGrid`**, and **`.tsv`** files.

### Highlights in v0.2.0

- **100% Single-Source Modular TypeScript**: Full `src/**/*.ts` DAG architecture compiled with `"strict": true` and `"verbatimModuleSyntax": true`, guaranteeing zero drift between runtime `.js` and `.d.ts` declarations.
- **One-Call Synthesis & Scientific Dataset Exporters (`/export`)**: Added root `synthesize()` and `synthesizeToWav()`, plus `encodeWav()` (16-bit PCM with optional TPDF dither & lossless 32-bit IEEE Float), `groundTruthToTextGrid()` (Praat UTF-8 Long Text `.TextGrid` with syllable/word, phone, and optional event tiers), and `groundTruthToTsv()` (Audacity Label Track / MFA TSV).
- **Pluggable External G2P & Pitch-Accent Lexicons**: Inject full open-vocabulary dictionaries (e.g., CMUdict for English via `registerEnglishG2P`, UniDic/MeCab/Kuromoji pitch-accent lexicons for Japanese via `registerJapaneseLexicon`, custom/lazy Pinyin engines via `registerPinyinEngine` / `loadPinyinEngineAsync`, and citation-vs-conversational Mandarin toggle `lexicalNeutralTone`).
- **Leaner Core Frontends via `/presets` Decoupling**: Teaching minimal-pair presets and L1/L2/L3 segmentation quiz banks moved out of `/frontends` into the opt-in `klatt-lf-synth/presets` subpath, shrinking core `/frontends` and `/frontends/mandarin` bundles.

### Scope & Honest Positioning

- **Designed for**: acoustic phonetics education, articulatory/formant synthesis research, deterministic stimulus continuum generation (VOT, formant locus, pitch accent, tone sandhi), forced-aligner & VAD ground-truth benchmarking, and interactive spectrogram segmentation training.
- **Phonetic Frontend Coverage**:
  - **English (`./frontends/english`)**: First-class **IPA** (`/ˈʃiːp / ˈʃɪp/`) and **ARPAbet** (`SH IY1 P / SH IH1 P`) parsers, a curated **574-word phonetics lexicon**, morphophonemic inflection rules (`-s/-ed/-ing`), and a pluggable `registerEnglishG2P(word => ...)` hook for attaching external dictionaries like CMUdict.
  - **Mandarin (`./frontends/mandarin` + optional `./hanzi`)**: Parses tone-numbered (`ba1 pa1`) and diacritic (`bā pā`) Pinyin plus high-frequency Hanzi out of the box, with `lexicalNeutralTone` control (`true` by default; `false` preserves citation tones while keeping phonological T3/`一`/`不` sandhi). Adding optional `pinyin-pro` + `klatt-lf-synth/hanzi` unlocks full CJK Hanzi polyphone disambiguation.
  - **Japanese (`./frontends/japanese`)**: Parses Hiragana, Katakana, Hepburn/Kunrei Romaji (with `'` accent-nucleus markers and `=` phrase boundaries), core Kanji compounds, and arbitrary open-domain Kanji/pitch-accent dictionaries via `registerJapaneseLexicon(surface => ...)`.

### Installation

```bash
npm install klatt-lf-synth

# Optional: install pinyin-pro only if you need full CJK Hanzi polyphone disambiguation via `klatt-lf-synth/hanzi`
npm install pinyin-pro
```

### Subpath Exports

| Subpath | Runtime Env | Dependencies | Description |
| :--- | :--- | :--- | :--- |
| `klatt-lf-synth` | Node & Browser | **0** | One-call `synthesize()`, `synthesizeToWav()`, plus `./dsp`, `./frontends`, and `./export`. |
| `klatt-lf-synth/dsp` | Node & Browser | **0** | Pure 4x-oversampled Fant LF glottal source + normal-form Klatt vocal-tract DSP kernel. |
| `klatt-lf-synth/export` | Node & Browser | **0** | `encodeWav` (16-bit PCM / 32-bit IEEE Float), `groundTruthToTextGrid` (Praat), and `groundTruthToTsv`. |
| `klatt-lf-synth/frontends` | Node & Browser | **0** | Multilingual router (`zh` / `ja` / `en`) + pure trajectory & `groundTruth` compilers. |
| `klatt-lf-synth/frontends/mandarin` | Node & Browser | **0** | Standalone Mandarin frontend (T3 foot sandhi, `一/不` sandhi, `lexicalNeutralTone`, erhua). |
| `klatt-lf-synth/frontends/japanese` | Node & Browser | **0** | Standalone Japanese frontend (`[ɯᵝ]`, 4-way moraic nasal, devoicing, Tokyo pitch accent, `registerJapaneseLexicon`). |
| `klatt-lf-synth/frontends/english` | Node & Browser | **0** | Standalone English frontend (IPA / ARPAbet / lexicon, `registerEnglishG2P`, VOT allophones, pre-fortis clipping). |
| `klatt-lf-synth/presets` | Node & Browser | **0** | Opt-in minimal-pair presets & L1/L2/L3 segmentation quiz banks (`getLanguagePresets`, `extractPresetInput`). |
| `klatt-lf-synth/presets/mandarin` | Node & Browser | **0** | Standalone Mandarin teaching presets & 42-item practice bank. |
| `klatt-lf-synth/presets/japanese` | Node & Browser | **0** | Standalone Japanese teaching presets & practice bank. |
| `klatt-lf-synth/presets/english` | Node & Browser | **0** | Standalone English teaching presets & practice bank. |
| `klatt-lf-synth/hanzi` | Node & Browser | `pinyin-pro` *(optional)* | Sync & async Hanzi-to-Pinyin phrase disambiguation, `registerPinyinEngine`, and polyphone overrides. |
| `klatt-lf-synth/browser` | Browser & Node* | **0** | Click-free WebAudio audition player (`playPcm`, 4 ms fade-out `stop`) & async scheduler (`synthesizeAsync`). |

### Quick Start

#### 1. Two-Line Synthesis + Praat `.TextGrid` & Lossless `.wav` Export

```ts
import { writeFileSync } from 'node:fs';
import { synthesizeToWav } from 'klatt-lf-synth';

// Auto-detects language ('zh' | 'ja' | 'en') or accepts explicit `lang`
const { wav, textGrid, tsv, groundTruth } = synthesizeToWav('/ˈʃiːp / ˈʃɪp/', {
  voice: 'female',
  sampleRate: 24000,
  bitDepth: 32, // 16 (PCM Int16) or 32 (lossless IEEE Float32)
  textGridOptions: { includeEventsTier: true },
});

writeFileSync('sheep_ship.wav', wav);
writeFileSync('sheep_ship.TextGrid', textGrid, 'utf8');
writeFileSync('sheep_ship.tsv', tsv, 'utf8');
console.log(`Exported ${groundTruth.phones.length} gapless phone intervals.`);
```

#### 2. Pluggable External Dictionaries (CMUdict & Japanese Pitch Accent)

```ts
import { synthesize } from 'klatt-lf-synth';
import { registerEnglishG2P } from 'klatt-lf-synth/frontends/english';
import { registerJapaneseLexicon } from 'klatt-lf-synth/frontends/japanese';

// Plug in CMUdict or any custom G2P (returns ARPAbet string, ARPAbet[], or IPA string; null falls back)
const customCmu: Record<string, string> = {
  klatt: 'K L AE1 T',
  formant: 'F AO1 R M AH0 N T',
};
registerEnglishG2P((word) => customCmu[word] ?? null);

// Plug in an external Japanese Kanji + Tokyo pitch-accent dictionary (longest-prefix match supported)
registerJapaneseLexicon((surface) => {
  if (surface.startsWith('音声学')) {
    return { kana: 'おんせいがく', accent: 3, length: 3 };
  }
  return null;
});

const enAudio = synthesize('Klatt formant', { lang: 'en' });
const jaAudio = synthesize('音声学', { lang: 'ja', devoicing: true });
```

#### 3. Tree-Shaking a Single Language + Mandarin Citation vs. Neutral-Tone Control

```ts
import { synthesizeFromPlan } from 'klatt-lf-synth/dsp';
import { compileMandarinUtterance } from 'klatt-lf-synth/frontends/mandarin';
import { installHanziResolver } from 'klatt-lf-synth/hanzi';

installHanziResolver();

// Conversational neutral tone (default): 东西 -> dōng xi (tone 1 + tone 5)
const conversational = compileMandarinUtterance('东西', { lexicalNeutralTone: true });

// Strict citation tone: 东西 -> dōng xī (tone 1 + tone 1), while preserving T3/一/不 sandhi
const citation = compileMandarinUtterance('东西', { lexicalNeutralTone: false });

const { pcm } = synthesizeFromPlan(conversational.plan, { sampleRate: 24000 });
```

#### 4. Opt-In Pedagogical Minimal-Pair Presets (`klatt-lf-synth/presets`)

```ts
import { getLanguagePresets, extractPresetInput } from 'klatt-lf-synth/presets';
import { synthesize } from 'klatt-lf-synth';

const jaPack = getLanguagePresets('ja');
const firstPreset = jaPack.presets[0]!.items[0]!;
const { pcm } = synthesize(extractPresetInput(firstPreset, 'ja'), { lang: 'ja' });
```

## 中文说明

`klatt-lf-synth` 是一个**零运行时依赖**、**100% 纯 TypeScript 模块化构建**的物理声道共振峰语音合成器与**毫秒级真值音素边界（Ground-Truth Alignment）引擎**，原生支持**普通话（`zh`）**、**日语（`ja`）**与**美式英语（`en`）**。

与必须依赖事后强制对齐（Forced Alignment）估算音素边界的黑盒神经网络 TTS 不同，`klatt-lf-synth` 先将发音输入编译为精确的声学解剖学控制轨迹与无缝覆盖 `0 .. duration` 的音节/拍（Mora）/音素时间轴，再驱动 **4 倍过采样连续相位 Fant LF 声门源**与**正规形复共轭极点 Klatt 级联/并联声道滤波器（含鼻音、边音、梨状窝零极点抵消支路）**生成波形，支持一键导出科研级 **16/32-bit `.wav`**、**Praat `.TextGrid`** 与 **`.tsv`** 标注文件。

### v0.2.0 核心升级

1. **100% 单一真源模块化 TypeScript 架构**：彻底消除手写 `.d.ts` 与巨石 `.js` 文件，全量 `src/**/*.ts` 开启 `strict: true` 与 `verbatimModuleSyntax: true` 编译构建。
2. **高层一键合成与科研数据导出模块（`/export`）**：主入口新增 `synthesize()` 与 `synthesizeToWav()`；新增零依赖子路径 `klatt-lf-synth/export`，内置支持 16-bit PCM（可选 TPDF 抖动）与 32-bit IEEE Float 无损浮点编码的 `encodeWav()`、生成标准 Praat UTF-8 `.TextGrid` 双层/三层标注的 `groundTruthToTextGrid()`，以及兼容 Audacity / MFA 评测脚本的 `groundTruthToTsv()`。
3. **可插拔外部词典与 G2P 扩展钩子**：
   - 英语：`registerEnglishG2P(word => ...)` 支持挂载完整 CMUdict 或自定义 G2P（支持返回 ARPAbet 字符串、音素数组或 IPA，未命中自动回退内置词典与规则）。
   - 日语：`registerJapaneseLexicon(surface => ...)` 支持挂载外部汉字读音与东京方言高低音调核（Pitch Accent）词典，支持最长前缀扫描。
   - 普通话：新增 `lexicalNeutralTone?: boolean` 开关（默认 `true` 启用口语词表轻声；设为 `false` 保留原调字表读音，同时不影响三声变调与“一/不”音系变调），并在 `klatt-lf-synth/hanzi` 提供 `registerPinyinEngine` 与异步按需加载 `loadPinyinEngineAsync`。
4. **教学预设题库按需剥离（`/presets`）**：将三语最小对立组演示与 L1/L2/L3 切分练习题库从 `/frontends` 剥离至可选子路径 `klatt-lf-synth/presets`（及 `/presets/{mandarin,japanese,english}`），纯语音合成场景不再捆绑教学文案。

### 精确打包体积（Self-Contained Closures）

以下为使用 Rollup 打包各子路径完整内部闭包（`pinyin-pro` 保持 external）后，经 esbuild minify 与 `gzip -9` 实测的真实体积：

| 导入入口 | Raw 闭包 | Minified | Gzip (`-9`) | 说明 |
| :--- | ---: | ---: | ---: | :--- |
| `klatt-lf-synth` | 536.55 KiB | 227.55 KiB | **76.82 KiB** | 全量主入口（`synthesize` + `./dsp` + 三语 `./frontends` + `./export`） |
| `klatt-lf-synth/dsp` | 80.61 KiB | 29.05 KiB | **11.99 KiB** | 纯 Fant LF + Klatt 物理声道合成内核 |
| `klatt-lf-synth/export` | 14.67 KiB | 6.13 KiB | **2.41 KiB** | 16/32-bit WAV + Praat `.TextGrid` + `.tsv` 导出工具 |
| `klatt-lf-synth/frontends` | 439.30 KiB | 191.36 KiB | **62.37 KiB** | 三语完整前端（剥离 `/presets` 后较 v0.1.0 缩减 ~7 KiB gzip） |
| `klatt-lf-synth/frontends/mandarin` | 136.65 KiB | 59.63 KiB | **19.10 KiB** | 仅普通话声学轨迹编译器（较 v0.1.0 缩减 4.42 KiB gzip） |
| `klatt-lf-synth/frontends/japanese` | 129.12 KiB | 60.02 KiB | **18.80 KiB** | 仅日语声学轨迹编译器 |
| `klatt-lf-synth/frontends/english` | 165.62 KiB | 66.93 KiB | **23.22 KiB** | 仅英语声学轨迹编译器 |
| `klatt-lf-synth/presets` | 176.44 KiB | 118.21 KiB | **33.98 KiB** | 可选三语教学预设与练习题库聚合包 |
| `klatt-lf-synth/presets/mandarin` | 21.98 KiB | 24.64 KiB | **5.85 KiB** | 仅普通话预设与 42 道分级切分题 |
| `klatt-lf-synth/presets/japanese` | 14.62 KiB | 14.91 KiB | **3.71 KiB** | 仅日语预设与分级切分题 |
| `klatt-lf-synth/presets/english` | 9.91 KiB | 10.92 KiB | **3.13 KiB** | 仅英语预设与分级切分题 |
| `klatt-lf-synth/hanzi` | 79.07 KiB | 38.51 KiB | **11.64 KiB** | 汉字多音字消歧桥接层（不含 `pinyin-pro` 词典） |
| `klatt-lf-synth/browser` | 518.01 KiB | 219.28 KiB | **73.87 KiB** | WebAudio 播放器 + 异步调度 + 三语前端 + DSP |

### 开发与校验命令

```bash
# 编译 src/**/*.ts -> dist/**/*.{js,d.ts}
npm run build

# 严格模式源码类型检查 + 外部消费者全子路径类型契约检查
npm run typecheck

# 运行全量单元测试套件（Node >= 18）
npm test
```

### License

[MIT](./LICENSE) © 2026 KasumiKitsune & T·Grid Contributors
