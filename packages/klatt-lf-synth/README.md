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

### Highlights in v0.3.1 (Unified Klatt-LF Source-Tract Continuity & Zero-Coloration Upgrade)

- **Unified `klatt-syn` / `klsyn88` Source-Tract DSP Kernel (`./dsp`)**: Pitch-synchronous parameter latching (`periodBoundary`), zero post-cascade fixed-EQ / comb-reflection coloration, unity-DC `LpFilter1(3000 Hz)` dynamic spectral tilt, sample-rate-invariant `LpNoiseSource` aerodynamic turbulence with 50% glottal-cycle modulation, Fant (1997) open-glottis `B1/B2` tracheal damping, live coarticulated parallel formant bank (`-F2..F6 + AB`) for consonants, smooth `-48 dB` oral stop-closure attenuation, and static whole-utterance active-voiced RMS normalization.
- **Trilingual Coarticulation Continuity & dB-Domain Crossfades (`./frontends`)**: Continuous tongue formant trajectories across voiceless closures and fricatives (eliminating backward splices at `tVoicingOnset`), multi-knot linear-in-dB (`10–20 ms`) `ah/af <-> av` crossfades with soft `Rd` relaxation, and uninterrupted voiced sonorant liaisons.

### Highlights in v0.3.0 (Acoustic, Prosodic, 6-Persona & Code-Switching Overhaul)

- **6 Biomechanical Human Voice Personas & Anti-Vocoder Coupling (`./dsp`)**:
  - Built-in anatomical personas (`female`, `female_warm`, `female_bright`, `male`, `male_bright`, `male_deep`) with non-uniform formant/bandwidth geometry, subglottal chest coupling, dynamic larynx-height $F_0 \leftrightarrow \text{VT}$ tracking, effort-coupled spectral tilt, and pure modal phonation (`HNR > 37 dB` broadband, zero breathy/creaky rasp).
- **Mandarin PENTA Prosody, Half-T4 Sandhi, Erhua & Crisp Affricates (`./frontends/mandarin`)**:
  - Xu Yi PENTA cross-syllable pitch carryover, `T4 + T4 -> 53 + 51` half-fall sandhi, connected-speech pure low-falling `T3` (`21`), lexical Erhua coalescence (`一点儿 -> yì diǎnr`), continuous voiced zero-initial glides (`[j, w, ɥ]`), pure `-ing -> [iŋ]` & `-ian -> [iɛn]` trajectories, unrounded retroflex `[ʐ]`, and silent-closure + transient-burst affricates (`z, c, zh, ch, j, q`).
- **Native Inline Trilingual Code-Switching (`./frontends`)**:
  - Seamless single-speaker vocal-tract synthesis across mixed Mandarin/Japanese/English utterances (e.g. `我今天用 C++ 写了一个超轻量的 TTS engine，日本語のテストも 100% pass しました！` and `Please check the schedule, 明日の morning meeting はキャンセルになりました。`) with context-aware `100%` verbalization, post-English Japanese topic particle `は -> wa`, and click-free transitions.
- **De-Buzzed Fant LF Glottal Source & De-Boxed 24 kHz Vocal Tract (`./dsp`)**:
  - Smooth mucosal zipper closure rounding on the LF return phase eliminates metallic sawtooth harmonic comb buzz (`2.5–6 kHz`), paired with gated open-phase synchronous glottal chink breathiness (`> 2.35 kHz`), soft-wall $F_1$ damping (`380–750 Hz`), dipole-shaped zero-DC consonant bursts, and a `250 ms` phrase-scale loudness leveler that preserves syllable stress contrast.
- **Natural Stress-Timed American English (`./frontends/english`)**:
  - **Segmental & Allophonic Fidelity**: Crisp dipole release puffs on phrase-final stops (`/p, t, k, b, d, g/`), cross-word `/t, d/ + /j/` palatalization (`meet you`), strict pre-consonantal unreleased stops (`[p̚, t̚, k̚]`), vowel-coarticulated glottal `/h/`, American pre-voiceless `/aɪ/` raising (`nice, light, right`), labial locus equations, and 4-way sibilant vs. interdental spectral separation (`/s, ʃ/` vs. `/θ, ð/`).
  - **Pierrehumbert Intonation & Connected Reduction**: Multi-tier punctuation pauses, low anacrusis lead-ins, $L+H^*$ arched stepping heads with sagging unstressed valleys, $L\text{-}H\%$ comma continuation lifts, $L^* H\text{-}H\%$ Yes/No question rises, phonemic vowel-lookahead weak forms (`the hour` vs. `the university`, `to`), and an expanded **1,099-word lexicon** with intervocalic alveolar flaps (`DX` `[ɾ]` in `water, better, city`) plus compound/suffix G2P.
- **Agile Tokyo Japanese Acoustics & Continuous Fujisaki Prosody (`./frontends/japanese`)**:
  - **Segmental Clarity**: True `~21 ms` apico-alveolar tap `[ɾ]` (`ら行`, eliminating `[d]` stop plosion), bright alveolo-palatal `[ɕ, tɕ, dʑ]` & alveolar `[ts]` dipole sibilants, unrounded compressed `[ɯᵝ]`, and seamless high-vowel devoicing (`[i̥, ɯ̥]`) with natural breathy `-desu / -masu` tails.
  - **Bunsetsu Prosody**: Second-order critically damped **Fujisaki continuous $F_0$ contours**, enclitic particle attachment (`が/は/を/に/へ/で/と/も/の` with automatic `は -> wa`, `へ -> e`, preserving `桜が L H H H` vs. `橋が L H* L` vs. `箸が H* L L`), and calibrated Sokuon `っ` closure & `13.5 ms` unaspirated VOT.

### Installation

```bash
npm install klatt-lf-synth

# Optional: install pinyin-pro only if you need full CJK Hanzi polyphone disambiguation via `klatt-lf-synth/hanzi`
npm install pinyin-pro
```

### Subpath Exports

| Subpath | Runtime Env | Dependencies | Description |
| :--- | :--- | :--- | :--- |
| `klatt-lf-synth` | 638.28 KiB | 271.28 KiB | **90.04 KiB** | 全量主入口（`synthesize` + `./dsp` + 三语 `./frontends` + `./export`） |
| `klatt-lf-synth/dsp` | 88.95 KiB | 31.67 KiB | **12.96 KiB** | 纯模态 Fant LF 声门源 + Klatt 去闷罐物理声道内核 |
| `klatt-lf-synth/export` | 14.67 KiB | 6.13 KiB | **2.40 KiB** | 16/32-bit WAV + Praat `.TextGrid` + `.tsv` 导出工具 |
| `klatt-lf-synth/frontends` | 532.67 KiB | 232.34 KiB | **74.64 KiB** | 三语完整前端（含英语 1,099 词表与扩展钩子，不含教学题库） |
| `klatt-lf-synth/frontends/mandarin` | 136.65 KiB | 59.63 KiB | **18.88 KiB** | 仅普通话声学轨迹编译器 |
| `klatt-lf-synth/frontends/japanese` | 159.49 KiB | 74.32 KiB | **22.11 KiB** | 仅日语声学与 Fujisaki 音调轨迹编译器 |
| `klatt-lf-synth/frontends/english` | 228.59 KiB | 93.16 KiB | **32.08 KiB** | 仅英语声学、Pierrehumbert 语调与 1,099 词编译器 |
| `klatt-lf-synth/presets` | 204.98 KiB | 136.08 KiB | **39.76 KiB** | 可选三语教学预设与练习题库聚合包 |
| `klatt-lf-synth/presets/mandarin` | 21.98 KiB | 24.64 KiB | **5.83 KiB** | 仅普通话预设与 42 道分级切分题 |
| `klatt-lf-synth/presets/japanese` | 14.62 KiB | 14.91 KiB | **3.70 KiB** | 仅日语预设与分级切分题 |
| `klatt-lf-synth/presets/english` | 9.91 KiB | 10.92 KiB | **3.10 KiB** | 仅英语预设与分级切分题 |
| `klatt-lf-synth/hanzi` | 79.07 KiB | 38.51 KiB | **11.52 KiB** | 汉字多音字消歧桥接层（不含 `pinyin-pro` 词典） |
| `klatt-lf-synth/browser` | 619.09 KiB | 262.82 KiB | **87.15 KiB** | WebAudio 播放器 + 异步调度 + 三语前端 + DSP |

### Quick Start

#### 1. Two-Line Synthesis + Praat `.TextGrid` & Lossless `.wav` Export

```ts
import { writeFileSync } from 'node:fs';
import { synthesizeToWav } from 'klatt-lf-synth';

// Auto-detects language ('zh' | 'ja' | 'en') or accepts explicit `lang`
const { wav, textGrid, tsv, groundTruth } = synthesizeToWav(
  'Hello world, nice to meet you. Where are you going? Are you ready?',
  {
    voice: 'female',
    sampleRate: 24000,
    bitDepth: 32, // 16 (PCM Int16) or 32 (lossless IEEE Float32)
    textGridOptions: { includeEventsTier: true },
  }
);

writeFileSync('utterance.wav', wav);
writeFileSync('utterance.TextGrid', textGrid, 'utf8');
writeFileSync('utterance.tsv', tsv, 'utf8');
console.log(`Exported ${groundTruth.phones.length} gapless phone intervals.`);
```

#### 2. Pluggable External Dictionaries (CMUdict & Japanese Pitch Accent)

```ts
import { synthesize } from 'klatt-lf-synth';
import { registerEnglishG2P } from 'klatt-lf-synth/frontends/english';
import { registerJapaneseLexicon } from 'klatt-lf-synth/frontends/japanese';

registerEnglishG2P((word) => (word === 'klatt' ? 'K L AE1 T' : null));
registerJapaneseLexicon((surface) =>
  surface.startsWith('音声学') ? { kana: 'おんせいがく', accent: 3, length: 3 } : null
);

const enAudio = synthesize('Klatt formant synthesis', { lang: 'en' });
const jaAudio = synthesize('音声学の研究', { lang: 'ja', devoicing: true });
```

## 中文说明

`klatt-lf-synth` 是一个**零运行时依赖**、**100% 纯 TypeScript 模块化构建**的物理声道共振峰语音合成器与**毫秒级真值音素边界（Ground-Truth Alignment）引擎**，原生支持**普通话（`zh`）**、**日语（`ja`）**与**美式英语（`en`）**。

### v0.3.1 统一 Klatt-LF 物理声道连续性与零染色内核升级

- **统一单一声道级联+并联架构与零后置染色（`./dsp`）**：引入基音周期同步参数锁存（`periodBoundary`）、`klsyn88` 下行共振峰能量守恒缩放、零后置固定多段均衡/零梳状早反射/零 `12.7 ms` 辅音回声、`LpFilter1(3000 Hz)` 恒定直流动态频谱倾斜、`LpNoiseSource` 气动湍流源与 50% 声门开闭调制、Fant (1997) 开声门 `B1/B2` 气管阻尼耦合、实时锁定说话人 `F2..F6` 的并联辅音共振峰组，以及全句静态有声段有效值归一（彻底消除 `250 ms` 滑窗呼吸抽吸效应）。
- **三语连续舌位轨迹与分贝域平滑交叠（`./frontends`）**：打通清闭塞/送气/擦音内部的连续舌位运动，消除 `tVoicingOnset` 处的反向跳变，采用 `10–20 ms` 分贝域线性起振/收尾与起振软 `Rd` 弛豫曲线，保持全浊响音跨词连读不断流。

### v0.3.0 声学与韵律自然度全面升级

1. **底层物理声门源去蜂鸣与 24 kHz 声道去闷罐（`./dsp`）**：
   - 在 Fant LF 返回相引入黏膜拉链平滑闭合核消除高频金属锯齿电音感，加入开相门控高频微气息耦合（`> 2.35 kHz`），削减 `350–750 Hz` 箱体浑浊度并移除 `1 kHz` 纸筒共鸣隆起，塞音除阻采用零直流偶极气压释放波，母带平整器拓宽至 `250 ms` 短语窗口以完整保留轻重音能量起伏。
2. **美式英语音段协同发音与重音计时语调重构（`./frontends/english`）**：
   - **音段精度**：补齐句末塞音 `/p, t, k, b, d, g/` 偶极微释气（消除吞尾音，同时严格保留辅音前失爆 `[p̚, t̚, k̚]`）、跨词 `/t, d/ + /j/` 腭化过渡（`meet you`）、`/h/` 全声道元音预置协同发音、清音前 `/aɪ/` 美式抬高（`nice, light, right`）、双唇轨迹方程及 `/s, ʃ/` 与 `/θ, ð/` 频谱重心解耦。
   - **韵律与词典**：细化多级标点停顿，重构 Pierrehumbert 五类语调曲线（句首弱起、$L+H^*$ 主重音拱起与重音间凹谷、逗号 $L\text{-}H\%$ 微扬延续调、一般疑问句 $L^* H\text{-}H\%$ 上扬），支持真实首音素前瞻功能词弱读（自动区分 `the hour` 与 `the university`），内置词典扩充至 **1,099 词**（含 `water, better, city` 等美式 `DX` 闪音及复合词/后缀 G2P）。
3. **东京标准日语弹音、无声化与连续 Fujisaki 音调曲线（`./frontends/japanese`）**：
   - 修正 `ら行` 为约 `21 ms` 敏捷舌尖齿龈弹音 `[ɾ]`（彻底消除 `sakuda` 塞音爆破感），提亮龈腭音 `[ɕ, tɕ, dʑ]` 与 `[ts]` 偶极擦音谱重心，消除高元音无声化 `[i̥, ɯ̥]` 断层并实现句末 `です / ます` 柔和气声渐弱收尾；实现二阶临界阻尼 **Fujisaki 连续基频模型**与文节助词韵律依附（`が/は/を/に/へ/で/と/も/の` 自动继承前接词音调核并转写助词 `は -> wa`、`へ -> e`）。

### 精确打包体积（v0.3.0 Self-Contained Closures）

以下为使用 Rollup 打包各子路径完整内部闭包（`pinyin-pro` 保持 external）后，经 esbuild minify 与 `gzip -9` 实测的真实体积：

| 导入入口 | Raw 闭包 | Minified | Gzip (`-9`) | 说明 |
| :--- | ---: | ---: | ---: | :--- |
| `klatt-lf-synth` | 621.91 KiB | 267.04 KiB | **88.57 KiB** | 全量主入口（`synthesize` + `./dsp` + 三语 `./frontends` + `./export`） |
| `klatt-lf-synth/dsp` | 87.87 KiB | 31.38 KiB | **12.82 KiB** | 纯 Fant LF 去蜂鸣声门源 + Klatt 去闷罐物理声道内核 |
| `klatt-lf-synth/export` | 14.67 KiB | 6.13 KiB | **2.40 KiB** | 16/32-bit WAV + Praat `.TextGrid` + `.tsv` 导出工具 |
| `klatt-lf-synth/frontends` | 517.38 KiB | 228.41 KiB | **73.35 KiB** | 三语完整前端（含英语 1,099 词表与扩展钩子，不含教学题库） |
| `klatt-lf-synth/frontends/mandarin` | 136.65 KiB | 59.63 KiB | **18.88 KiB** | 仅普通话声学轨迹编译器 |
| `klatt-lf-synth/frontends/japanese` | 154.45 KiB | 73.31 KiB | **21.87 KiB** | 仅日语声学与 Fujisaki 音调轨迹编译器 |
| `klatt-lf-synth/frontends/english` | 218.37 KiB | 90.52 KiB | **31.10 KiB** | 仅英语声学、Pierrehumbert 语调与 1,099 词编译器 |
| `klatt-lf-synth/presets` | 202.65 KiB | 135.29 KiB | **39.51 KiB** | 可选三语教学预设与练习题库聚合包 |
| `klatt-lf-synth/presets/mandarin` | 21.98 KiB | 24.64 KiB | **5.83 KiB** | 仅普通话预设与 42 道分级切分题 |
| `klatt-lf-synth/presets/japanese` | 14.62 KiB | 14.91 KiB | **3.70 KiB** | 仅日语预设与分级切分题 |
| `klatt-lf-synth/presets/english` | 9.91 KiB | 10.92 KiB | **3.10 KiB** | 仅英语预设与分级切分题 |
| `klatt-lf-synth/hanzi` | 79.07 KiB | 38.51 KiB | **11.52 KiB** | 汉字多音字消歧桥接层（不含 `pinyin-pro` 词典） |
| `klatt-lf-synth/browser` | 602.72 KiB | 258.58 KiB | **85.73 KiB** | WebAudio 播放器 + 异步调度 + 三语前端 + DSP |

### 开发与校验命令

```bash
npm run build
npm run typecheck
npm test
```

### License

[MIT](./LICENSE) © 2026 KasumiKitsune & T·Grid Contributors
