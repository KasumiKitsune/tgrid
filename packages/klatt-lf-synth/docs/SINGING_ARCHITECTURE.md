# `klatt-lf-synth/singing` 歌唱合成物理与韵律架构蓝图（v0.4.1 权威基准文档）

> 本文档完整固化前期声学研究与阶段一、阶段二、阶段三真耳闭环调优成果，作为 `klatt-lf-synth v0.4.1` 物理歌唱合成系统的权威设计规范。

## 1. 核心架构红线（双轨分叉原则）

- **严禁污染说话管线**：`synthesize()` / `compileMandarinUtterance()` / `compileJapaneseUtterance()` / `compileEnglishUtterance()` 及其全部说话回归单测保持 100% 独立，绝不在说话韵律层硬塞音高或等比拉伸音节。
- **共享底座，中层分叉**：
  - **共享层**：中/日/英三语无调词法解析与声学靶值表（`VOWEL_FORMANTS`、`CONSONANT_SPECS`）+ `v0.3.1+` 统一物理合成核（`synthesizeFromPlan`：4x 过采样 Fant LF 声门源、基音同步锁存、开声门气管阻尼、零固定染色 EQ）。
  - **独立歌唱层（`src/singing/` → `klatt-lf-synth/singing`）**：
    - `pitchParser.ts`：科学音名（支持 `F#4` / `F♯4` / `Eb4`）、MIDI、简谱（`@key` + `#4` / `b7` / `1'` / `5,`）、头部指令（`@bpm`, `@lang`, `@voice`, `@style`, `@tonemode`, `@transpose`, `@f1tracking`）及音符表现力修饰符（`~` 滑音、`^`/`[sigh]` 句尾叹息、`*`/`!` 润腔开关、`[dyn=...]`）解析；
    - `englishLyrics.ts`：三语自动识别、英语多音节词 `+` 自动分音节续接、冠词音位变体（`the + 元音 → /ðiː/`）与跨拍连诵重音节化（`applyEnglishCrossBeatLiaison`）；
    - `mandarinSinging.ts`：跨花腔连音的整句多音字上下文消歧（900+ 古风/民歌字词表 + 4→2 字词组匹配）与儿化韵（`花儿 / 鸟儿 / 一点儿`）延迟卷舌归韵切分；
    - `pitchModel.ts`：Saitou 二阶弹簧-阻尼音高状态机、五声调“依字行腔”与“倒字”智能润腔、连续声门开商偏置 `rdDelta`、AM-FM 耦合颤音与零相位双向平滑强弱动态包络（`buildSmoothDynamicsContour`）；
    - `acoustics.ts`：高音光滑 `F1–F0` 开颌追踪、男声低胸声闭元音保护与换声区 `M1/M2` 强混 vs 弱头声 `Rd` 分化、防碰撞带宽展宽；
    - `compiler.ts`：P-Center 拍前辅音簇调度与中/日/英三语亚音节轨迹编译。
  - **零导入三语曲谱预设层（`src/presets/singing.ts` → `klatt-lf-synth/presets/singing`）**：
    - 纯数据深冻结导出 11 首中/日/英公有领域代表曲谱（覆盖全部 6 组声道与声部参数预设与 3 种演唱风格），零运行时导入（`gzip -9` 仅 `5.99 KiB`），与 `./frontends` 及 `./singing` 完全解耦。
  - **浏览器异步运行时（`src/browser.ts` → `klatt-lf-synth/browser`）**：
    - 提供零 Worker 的 `singAsync(score, options)` 宏任务异步调度器，输出与同步 `sing()` 逐样本一致，无缝衔接 `playPcm` / `stop`。

## 2. 六大核心声学与语言学铁律（实听验证锁死）

1. **P-Center 元音踩拍与复辅音簇拍前堆叠**：
   - 音符拍点 `tBeat` 严格锚定元音起振点；词首单辅音或英语 2–3 复辅音簇（`tw-, st-, sk-, str-`）逆序排布在 `[tBeat - preUtteranceSec, tBeat]`（前置借时不超过前音符 `42%`）。
   - 英语 `/s/ + P/T/K` 簇严格去送气（短闭塞 `~28 ms` + 短 VOT `~12 ms`）；英语清塞音 `burstPeakMul = 1.50–1.65`（软腭 `/k/` 二阶高通紧致冲直条防向 `/p/` 偏移）。
2. **成阻态 vs 开口态分离定律**：
   - 高音光滑开颌追踪（女声 $F_1 \ge F_0 + 38\text{ Hz}$，男声 `>258 Hz` 时 $F_1 \ge F_0 + 34\text{ Hz}$）**仅作用于开口元音**；
   - 所有闭口/成阻辅音（`m, n, ng, l, r, b, d, g, v, z, [ɾ]` 弹音、拨音 `ん`、鼻韵尾 `-n/-ng`）**严禁开启 `f1Tracking`**，成阻段保持解剖学低 `F1`（`200–358 Hz`）与幅度微凹；男声在 `G2–A3 (98–220 Hz)` 完全关闭 `f1Tracking` 抬升以保护闭元音 `/i, u/` 纯度。
3. **亚音节 `85%–92%` 稳态核与花腔/儿化延迟归韵**：
   - 中文介音（`i/u/ü`）`<= 52 ms`；中/英双元音（`ai/ao`、`/aɪ, eɪ, oʊ, aʊ, ɔɪ/`）、英语音节核卷舌（`star / are`）与中文儿化韵（`花儿 -> a_mid + er_r`）前 `82%–92%`（及中间 `-` 花腔音符 100%）锁定纯非卷舌主元音核，仅在最末音符收尾 `50–105 ms` 归韵；`acoustics.ts` 通过 `nonRhoticW` 保护 `er_r / R_CODA` 低 `F3` 不被拉高。
4. **英语跨拍连诵（Liaison）与唯闭音词尾**：
   - 单辅音结尾词后接 `legato` 零声母元音词（如 `up above`, `like a`, `diamond in`）自动将尾辅音移交下一拍前导区实现不断气连诵；后接辅音词（如 `what you`, `world so`）塞音尾做 `22–28 ms` 唯闭音向心过渡；句末塞擦尾做轻柔微除阻（`burstAmp * 0.38`）。
5. **男声换声区（Passaggio `D4–G4`）强弱分化**：
   - 强唱（`dynamics >= 0.72`）推高换声点保持紧实胸混 `Rd ~ 0.85–1.14` 与 `BW1..BW3` 防碰撞展宽；弱唱（`dynamics <= 0.48`）平滑切入柔和头声 `Rd ~ 1.26–1.56`。
6. **中文古风“依字行腔”（`toneMode: 'ornamental'`）与字腹立柱铁律**：
   - 聚合整字跨 `-` 连音的总长 `syllableSpanDur`（`>= 0.20s` 且首音 `>= 0.14s` 即在首音激活润腔，拖腔音绝不重触发）；
   - 按进入音符的旋律音程 `deltaCents` 智能补偿“倒字”：
     - **阴平 `T1`**：平起稳立（`ornamentCents = 0`，阻尼比 `+0.06`，`rdDelta: -0.02`）；
     - **阳平 `T2`**：低起挑腔（下行倒字加深至 `-60..-68 cents`，大上跳收敛至 `-26..-32 cents`，长音尾微扬 `+15 cents`）；
     - **上声 `T3`**：微沉折回（`-38..-50 cents` 折腔包络，伴随柔和 `rdDelta: +0.06`）；
     - **去声 `T4`**：清脆高起冠音（上跳倒字加深至 `+72 cents`，前 `45 ms` 收紧 `rdDelta: -0.06`）+ 句尾休止前 `65 ms` 古风气声微叹落尾（`-32 cents`, `rdDelta: +0.14`, `ah ~ 0.018`）；
     - **轻声 `T5`**：轻起柔触（`rdDelta: +0.08`, 默认力度 `0.63`）；
   - **字腹立柱保护**：润腔严格收敛于音符前 `<= 28%` 与句尾收声段，音符中段 `[35%..78%]` 均值误差锁死在 `< 6 cents`（去颤音 `< 2.5 cents`）。

## 3. 分阶段路线图与发版验收记录

- [x] **阶段一（已完成，100/100 单测通过）**：搭建 `klatt-lf-synth/singing` 核心管线、简谱/音名双 DSL、Saitou 二阶 `F0` + AM-FM 颤音、高音 `F1` 追踪与中/日歌唱实听验收。
- [x] **阶段二（已完成，111/111 单测通过）**：完成英语歌词入乐（`+` 多音节续接、复辅音簇拍前堆叠、双元音/卷舌 `86/14` 稳态核、跨拍连诵）、男声三音色（`male / male_bright / male_deep`）胸声与换声区校准、平滑动态包络、中文跨花腔多音字消歧与儿化韵分解。
- [x] **阶段四（已完成，v0.4.1 高速歌声动力学与日语声韵对齐升级，133/133 单测通过）**：修复日语浊塞擦音 `dz/dʑ` 摩擦声源与 `く` 软腭爆破、自适应短音符 `omega` 刚度与 Saitou 预备弯音目标时长门限、高速辅音压缩下限放宽至 `0.35x` 与短音符敏捷缩放、单音符自动切分 `ん/ー/っ` 及 `leadSilenceSec: 0` 零偏移节拍对齐。
- [x] **阶段三（已完成，v0.4.0 正式发版，119/119 单测通过）**：
  - 完成古风/民歌 `toneMode: 'ornamental'` 依字行腔与“倒字”补偿精调、音符级叹息/润腔修饰符及浏览器异步 `singAsync`；
  - 完成零导入内置三语歌唱曲谱预设库 `klatt-lf-synth/presets/singing`（11 首公有领域曲目覆盖全部 6 种嗓音，`gzip -9` 仅 `5.99 KiB`）；
  - 完成中英双语 `README.md` 歌唱指南与全部 **15 个导出子路径**精确闭包体积核算（主入口 `146.63 KiB` gzipped，`./singing` `98.17 KiB` gzipped，`./dsp` `14.91 KiB` gzipped）。
