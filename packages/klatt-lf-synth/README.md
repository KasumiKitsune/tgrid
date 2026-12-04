# klatt-lf-synth

**Zero-dependency physical vocal-tract speech synthesis & millisecond-accurate Ground-Truth phonetic timeline engine (Mandarin · Japanese · English)**  
**零依赖物理声道语音合成与毫秒级真值音素边界引擎（普通话 · 日语 · 英语）**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![ESM Only](https://img.shields.io/badge/module-ESM-brightgreen.svg)](./package.json)
[![TypeScript](https://img.shields.io/badge/types-included-blue.svg)](./tsconfig.json)

[English](#english) | [中文说明](#中文说明)

---

## English

`klatt-lf-synth` is a standalone, pure-JavaScript (ES Module) acoustic-articulatory formant speech synthesizer coupled with deterministic, millisecond-accurate **Ground-Truth phonetic boundary compilers** for **Mandarin Chinese (`zh`)**, **Japanese (`ja`)**, and **American English (`en`)**.

Unlike black-box neural TTS models whose internal frame alignments must be estimated post-hoc, `klatt-lf-synth` compiles every utterance into explicit biomechanical control knots and exact acoustic landmark timestamps (`0 .. duration` with zero gaps) before synthesizing audio through a physical Fant LF glottal source and normal-form complex-pole Klatt vocal tract. Every stop closure, burst/release, voice onset time (VOT), nasal/lateral coupling, tap, and devoiced vowel in the output waveform aligns deterministically with its returned `groundTruth` phone and syllable intervals.

### Scope & Honest Positioning

- **Designed for**: acoustic phonetics education, articulatory/formant synthesis research, deterministic stimulus generation (VOT / formant / pitch accent / tone sandhi continuum manipulation), forced-aligner & VAD ground-truth benchmarking, and interactive spectrogram segmentation training.
- **Not a general-purpose neural reading TTS**:
  - **English (`./frontends/english`)** is purpose-built for **phonetics experiments, minimal-pair contrasts, and direct phonetic transcription driving**. It features first-class **IPA** (`/ˈʃiːp / ˈʃɪp/`) and **ARPAbet** (`SH IY1 P / SH IH1 P`) parsers, a curated **574-word phonetics teaching lexicon**, morphophonemic inflection rules (`-s/-ed/-ing`), and a lightweight rule-based fallback G2P. For arbitrary open-vocabulary English orthography with irregular spellings, pass **IPA** or **ARPAbet** directly (or pre-convert text via an external G2P dictionary such as CMUdict) rather than relying on the lightweight orthographic fallback.
  - **Mandarin (`./frontends/mandarin` + optional `./hanzi`)** natively parses tone-numbered (`ba1 pa1`) and diacritic (`bā pā`) Pinyin plus a built-in zero-dependency high-frequency Hanzi table. Installing the optional peer dependency `pinyin-pro` and importing `klatt-lf-synth/hanzi` unlocks full CJK Hanzi coverage, phrase-context polyphone disambiguation, candidate enumeration, and per-character reading overrides.
  - **Japanese (`./frontends/japanese`)** natively parses Hiragana, Katakana, Hepburn/Kunrei Romaji (with `'` accent-nucleus markers and `=` accentual-phrase boundaries), and core teaching Kanji compounds. For unrestricted Japanese Kanji text, convert Kanji to Kana or accented Romaji upstream (e.g., via MeCab / Kuromoji) before compilation.

### Physical Acoustic Architecture

1. **4x-Oversampled Continuous-Phase Fant LF Glottal Source (`./dsp`)**
   - Cached zero-net-flow bisection lookup table parameterized by $R_d$, dynamic open-phase envelope, physiological micro-jitter, shimmer, delayed micro-vibrato, phrase-final creak, and polyphase sinc decimation.
2. **Multi-Scale Biomechanical Trajectory Smoother**
   - Shape-preserving PCHIP interpolation + $O(N)$ 3-pass boxcar filtering that decouples fast aerodynamic source landmarks (stop release, glottal adduction) from slower tongue/jaw formant inertia.
3. **Unconditionally Stable Normal-Form Complex-Pole Vocal Tract ($F_1 \dots F_7$)**
   - 1 ms control-rate coefficient updates with sample-level linear interpolation, vowel-height wall-loss damping, dynamic open-phase tracheal coupling ($\Delta BW_1, \Delta BW_2$), velopharyngeal nasal damping, exact algebraic pole-zero cancellation branches (**nasal**, **lateral**, and **piriform fossa notch**), compensated in-tract aspiration ($A_H$), and occlusion-scaled neck-wall voice-bar murmur radiation.
4. **Click-Free Front-Cavity Consonant Synthesizer**
   - Pre-resonator plosive burst excitation (eliminating broadband click splatter), sub-cavity antiresonance zeros, coarticulated locus-to-vowel pole glides, aerodynamic eddy flutter, and pitch-synchronous voiced fricative modulation.
5. **Mastering & Peak Protection**
   - 6-step anti-masking spectral balance, phrase-scale prosody-preserving loudness leveling, optional studio ambient floor (`noiseFloorDb`), and an $O(N)$ monotonic-deque 5 ms lookahead peak limiter.

### Installation

```bash
npm install klatt-lf-synth

# Optional: install pinyin-pro only if you need full Chinese Hanzi & polyphone disambiguation via `klatt-lf-synth/hanzi`
npm install pinyin-pro
```

### Subpath Exports

| Subpath | Runtime Env | Dependencies | Description |
| :--- | :--- | :--- | :--- |
| `klatt-lf-synth` | Node & Browser | **0** | Zero-dependency barrel re-exporting `./dsp` and `./frontends`. |
| `klatt-lf-synth/dsp` | Node & Browser | **0** | Pure physical Fant LF + normal-form Klatt vocal-tract DSP synthesis kernel. |
| `klatt-lf-synth/frontends` | Node & Browser | **0** | Multilingual router (`zh` / `ja` / `en`) + all three phonetic trajectory & `groundTruth` compilers. |
| `klatt-lf-synth/frontends/mandarin` | Node & Browser | **0** | Standalone Mandarin Pinyin frontend (T3 foot sandhi, `一/不` sandhi, neutral tone, rhotacization). |
| `klatt-lf-synth/frontends/japanese` | Node & Browser | **0** | Standalone Japanese frontend (unrounded `[ɯᵝ]`, 4-way moraic nasal, high-vowel devoicing, Tokyo pitch accent). |
| `klatt-lf-synth/frontends/english` | Node & Browser | **0** | Standalone English frontend (IPA / ARPAbet / 574-word lexicon, VOT allophones, pre-fortis clipping, `/ɹ, l, ɫ/`). |
| `klatt-lf-synth/hanzi` | Node & Browser | `pinyin-pro` *(optional peer)* | Hanzi-to-Pinyin phrase disambiguation, polyphone candidates & manual override bridge. |
| `klatt-lf-synth/browser` | Browser & Node* | **0** | Lightweight WebAudio audition player (`playPcm`, 4 ms fade-out `stop`) & async scheduler (`synthesizeAsync`). |

*\*`synthesizeAsync` / `synthesizeMultilingualAsync` in `klatt-lf-synth/browser` work in both Node.js and browsers; `playPcm` uses `AudioContext` when available in browser environments.*

### Quick Start

#### 1. Zero-Dependency Synthesis & Millisecond Ground-Truth Alignment

```js
import { compileMultilingualUtterance, synthesizeFromPlan } from 'klatt-lf-synth';

// Drive English directly with IPA, ARPAbet, or lexicon minimal pairs
const { plan, groundTruth, meta } = compileMultilingualUtterance('/ˈʃiːp / ˈʃɪp/', {
  lang: 'en',
  voice: 'female',
  speed: 1.0,
});

const { pcm, sampleRate, duration, curves } = synthesizeFromPlan(plan, {
  sampleRate: 24000,
  oversample: 4,
});

console.log(meta); // { lang: 'en', voice: 'female', f0Ref: 212, ... }
console.log(pcm.length, sampleRate, duration);

// Seamless 0..duration phone intervals with exact acoustic roles
for (const phone of groundTruth.phones) {
  console.log(`${phone.xmin.toFixed(3)}s -> ${phone.xmax.toFixed(3)}s [${phone.role}] ${phone.text || '<sil>'}`);
}
```

#### 2. Tree-Shaking a Single Language Frontend

```js
import { synthesizeFromPlan } from 'klatt-lf-synth/dsp';
import { compileJapaneseUtterance } from 'klatt-lf-synth/frontends/japanese';

// Compare Japanese high-vowel devoicing (i̥ / ɯ̥) ON vs OFF with identical random seed
const devoiced = compileJapaneseUtterance('すき', { voice: 'female', devoicing: true, seed: 42 });
const voiced = compileJapaneseUtterance('すき', { voice: 'female', devoicing: false, seed: 42 });

const audioDevoiced = synthesizeFromPlan(devoiced.plan, { sampleRate: 24000 });
const audioVoiced = synthesizeFromPlan(voiced.plan, { sampleRate: 24000 });
```

#### 3. Mandarin Hanzi & Polyphone Disambiguation (`klatt-lf-synth/hanzi`)

```js
import { resolveUtteranceInput } from 'klatt-lf-synth/hanzi';
import { compileMandarinUtterance } from 'klatt-lf-synth/frontends/mandarin';
import { synthesizeFromPlan } from 'klatt-lf-synth/dsp';

// Phrase-context disambiguation: '银行行长' -> 'yin2 hang2 hang2 zhang3'
const res = resolveUtteranceInput('银行行长');
console.log(res.markedPinyin); // 'yín háng háng zhǎng'
console.log(res.items[1].candidates); // [{ num: 'hang2', marked: 'háng' }, { num: 'xing2', marked: 'xíng' }, ...]

// Override character index 1 if needed, then compile & synthesize
const overridden = resolveUtteranceInput('银行行长', { 1: 'xing2' });
const compiled = compileMandarinUtterance(overridden, { voice: 'male', toneSandhi: true });
const { pcm } = synthesizeFromPlan(compiled.plan, { sampleRate: 24000 });
```

#### 4. Browser WebAudio Playback & Async Synthesis (`klatt-lf-synth/browser`)

```js
import { synthesizeAsync, playPcm, stop, disposeAudioRuntime } from 'klatt-lf-synth/browser';

const result = await synthesizeAsync('ni3 hao3 / shi4 jie4', { lang: 'zh', voice: 'female' });
await playPcm(result.pcm, result.sampleRate, (playing) => {
  console.log('Playing:', playing);
});

// Click-free 4 ms linear ramp stop & teardown when unmounting UI
stop();
disposeAudioRuntime();
```

---

## 中文说明

`klatt-lf-synth` 是一个零外部运行时依赖、纯原生 ES Module 实现的**物理声道共振峰语音合成与毫秒级真值（Ground-Truth）音素边界生成引擎**，支持 **普通话（`zh`）**、**日语（`ja`）** 与 **美式英语（`en`）**，同时适用于 Node.js 与现代浏览器环境。

与端到端神经网络黑盒 TTS 需要事后借助强制对齐器（Forced Aligner）近似反推音素边界不同，`klatt-lf-synth` 先由声学音系前端将文本或音标精确编译为生物力学控制轨迹（`SynthesisPlan`）与无缝覆盖 `0 .. duration` 的音节/音素/声学事件时间轴（`groundTruth`），再经由 4 倍过采样 Fant LF 声门源与正规形复极点 Klatt 声道模型合成浮点波形。因此，输出音频中的每一处塞音闭塞、除阻冲直条、嗓音起始时间（VOT）、鼻音/边音极零点耦合、闪音触拍及高元音清化，在物理波形上都与返回的毫秒级真值边界严格对齐。

### 适用场景与客观边界说明

- **核心适用场景**：实验语音学与声学教学演示（VOT 连续统、共振峰偏移、声调连读变调、日语拍节与高低音调、高元音清化 A/B 对比）、强制对齐与端点检测（VAD）算法的真值基准评测、语图仪切分训练刺激合成。
- **前端能力边界（非大词表神经朗读 TTS）**：
  - **英语前端（`./frontends/english`）**：专为**语音学实验、最小对立组对比与音标直通驱动**打造，支持 **标准 IPA**（如 `/ˈʃiːp / ˈʃɪp/`、`/ˈθɪŋk / ˈðɪs/`）与 **ARPAbet**（如 `SH IY1 P / SH IH1 P`）直接输入，内置 **574 词语音学教学词表**、词尾屈折形态音系规则（清浊同化 `-s/-ed`、不完全爆破等）及轻量级规则回退 G2P。**它不是面向任意生僻英语拼写文章的大词表神经网络通用朗读 TTS**——若需合成词表外复杂不规则拼写词汇，建议直接传入 IPA / ARPAbet 音标（或前置接入 CMUdict 等外部词典）。
  - **普通话前端（`./frontends/mandarin` + 可选 `./hanzi`）**：零依赖支持数字标调（`ba1 pa1`）、符号标调（`bā pā`）、三声韵律词左分支/右分支变调、`一/不` 变调、儿化音与轻声词表及常用汉字零依赖回退；按需安装可选对等依赖 `pinyin-pro` 并引入 `klatt-lf-synth/hanzi` 后，即可获得全量汉字词组级多音字消歧、候选音列举与单字读音手动覆写能力。
  - **日语前端（`./frontends/japanese`）**：零依赖支持平假名、片假名、Hepburn/Kunrei 罗马音（支持 `'` 声调核标记与 `=` 韵律短语边界）及常用教学日文汉字，精确建模扁唇不圆唇 `/ɯ/`（`[ɯᵝ]`）、四部位同部位拨音同化（`[m, n, ŋ, ɰ̃]`）、高元音清化（`devoicing` 开关）与东京方言高低音调下倾（Downstep）；开放域任意日文汉字长句建议先转为假名或带调核罗马音后传入。

### 物理声学模型架构

1. **4 倍过采样连续相位 Fant LF 声门源（`./dsp`）**：基于零净流量二分查找缓存表的 $R_d$ 参数化声门脉冲，内置开相呼吸包络、生理微抖动（Jitter/Shimmer）、延迟微颤音、句末嘎裂音（Creak）与多相 Sinc 抽取滤波。
2. **多时间尺度生物力学轨迹平滑器**：采用保形分段三次 Hermite 插值（PCHIP）与 $O(N)$ 三通均值滤波，将快速的声源空气动力学地标（塞音除阻、声带内收）与较慢的舌体/下颌共振峰惯性解耦。
3. **无条件稳定正规形复极点级联/并联声道（$F_1 \dots F_7$）**：1 ms 控制率系数更新与采样级线性插值，涵盖元音高度管壁损耗、声门开相气管耦合阻尼增量（$\Delta BW_1, \Delta BW_2$）、软腭鼻化阻尼、**鼻音 / 边音 / 梨状窝（Piriform Fossa）代数极零点分支**、声道内送气噪声补偿（$A_H$）与闭塞期颈壁浊声杠（Voice Bar）辐射。
4. **无咔嗒声前腔辅音瞬态合成器**：谐振器前激励爆破瞬态（消除宽带数字咔嗒伪影）、前腔反共振零点、协同发音轨迹滑移、湍流涡旋调制与基音同步浊擦音建模。
5. **6 步反掩蔽母带链与前瞻限幅**：保留句级韵律起伏的响度均衡、可选录音室底噪（`noiseFloorDb`）以及 $O(N)$ 单调队列 5 ms 前瞻峰值限幅器。

### 精确打包体积（Bundle Size）

测算环境：`terser`（`--module --compress --mangle`）+ `gzip -9`。分别列出各公开子路径**单文件自身体积**与**包含内部子模块后的完整自包含闭包体积**：

#### 各 `dist/*.js` 模块单文件体积

| 子路径入口 | 对应产物文件 | 原始体积 (Raw) | Terser 压缩 | Gzip -9 |
| :--- | :--- | ---: | ---: | ---: |
| `.` *(聚合入口文件)* | `dist/index.js` | 324 B (0.32 KiB) | 51 B (0.05 KiB) | 55 B (0.05 KiB) |
| `./dsp` | `dist/dsp.js` | 75,614 B (73.84 KiB) | 29,109 B (28.43 KiB) | 11,102 B (10.84 KiB) |
| `./frontends` *(注册表文件)* | `dist/frontends.js` | 12,952 B (12.65 KiB) | 7,504 B (7.33 KiB) | 3,008 B (2.94 KiB) |
| `./frontends/mandarin` | `dist/frontends/mandarin.js` | 137,391 B (134.17 KiB) | 74,315 B (72.57 KiB) | 24,087 B (23.52 KiB) |
| `./frontends/japanese` | `dist/frontends/japanese.js` | 116,646 B (113.91 KiB) | 61,777 B (60.33 KiB) | 20,047 B (19.58 KiB) |
| `./frontends/english` | `dist/frontends/english.js` | 144,666 B (141.28 KiB) | 71,153 B (69.49 KiB) | 24,682 B (24.10 KiB) |
| `./hanzi` *(不含外部 `pinyin-pro`)* | `dist/hanzi.js` | 20,337 B (19.86 KiB) | 8,673 B (8.47 KiB) | 3,408 B (3.33 KiB) |
| `./browser` *(运行时调度文件)* | `dist/browser.js` | 9,638 B (9.41 KiB) | 2,994 B (2.92 KiB) | 1,294 B (1.26 KiB) |

#### 按需导入内部依赖完整闭包体积（Self-Contained Closures）

| 导入组合场景 | 包含的内部模块 | 原始体积 (Raw) | Terser 压缩 | Gzip -9 |
| :--- | :--- | ---: | ---: | ---: |
| `klatt-lf-synth/dsp` | `dsp` | 75,614 B (73.84 KiB) | 29,109 B (28.43 KiB) | 11,102 B (10.84 KiB) |
| `dsp` + `frontends/mandarin` *(单语按需)* | `dsp` + `mandarin` | 213,005 B (208.01 KiB) | 103,425 B (101.00 KiB) | 35,055 B (34.23 KiB) |
| `dsp` + `frontends/japanese` *(单语按需)* | `dsp` + `japanese` | 192,260 B (187.75 KiB) | 90,887 B (88.76 KiB) | 30,997 B (30.27 KiB) |
| `dsp` + `frontends/english` *(单语按需)* | `dsp` + `english` | 220,280 B (215.12 KiB) | 100,263 B (97.91 KiB) | 35,736 B (34.90 KiB) |
| `klatt-lf-synth/frontends` *(三语全集)* | `frontends` + `zh/ja/en` | 411,655 B (402.01 KiB) | 214,752 B (209.72 KiB) | 70,954 B (69.29 KiB) |
| `klatt-lf-synth` *(主入口零依赖全集)* | `index` + `dsp` + `frontends` | 487,593 B (476.17 KiB) | 243,914 B (238.20 KiB) | 81,971 B (80.05 KiB) |
| `klatt-lf-synth/hanzi` + `mandarin` | `hanzi` + `mandarin` *(peer 外部)* | 157,728 B (154.03 KiB) | 82,989 B (81.04 KiB) | 27,334 B (26.69 KiB) |
| `klatt-lf-synth/browser` *(含三语与 DSP)* | `browser` + `dsp` + `frontends` | 496,907 B (485.26 KiB) | 246,857 B (241.07 KiB) | 83,046 B (81.10 KiB) |

### 开发与校验命令

```bash
# 同步构建 src/ -> dist/ 并校验全部子路径产物
npm run build

# 严格模式 TypeScript + checkJs + 消费者导入类型校验
npm run typecheck

# 运行 Node 原生测试套件
npm test
```

### License

[MIT](./LICENSE) © 2026 KasumiKitsune & T·Grid Contributors
