<div align="center">
  <img src="docs/pictures/logo.svg" width="300" alt="T·Grid Logo" />
  <h1>T·Grid (TGrid) — TextGrid Editor</h1>
  <p><strong>T·Grid（TGrid）</strong>是面向语言学与语音学研究的免费开源 <strong>Praat TextGrid / Collection</strong> 可视化标注编辑器与出版级插图导出工具</p>

  <p>
    <a href="https://github.com/KasumiKitsune/tgrid/releases/latest" title="前往 Releases 下载 Windows 安装包（x64 / ARM64）"><img src="docs/pictures/btn-download-win.svg" alt="Windows 安装包" height="42" /></a>
    &nbsp;&nbsp;
    <a href="https://github.com/KasumiKitsune/tgrid/releases/latest" title="前往 Releases 下载 macOS Apple Silicon (M1-M4) DMG"><img src="docs/pictures/btn-download-mac-arm.svg" alt="macOS (Apple 芯片)" height="42" /></a>
    &nbsp;&nbsp;
    <a href="https://github.com/KasumiKitsune/tgrid/releases/latest" title="前往 Releases 下载 macOS Intel (x86_64) DMG"><img src="docs/pictures/btn-download-mac-intel.svg" alt="macOS (Intel 旧款)" height="42" /></a>
  </p>
  <p>
    <sub>也可直接通过浏览器打开 <a href="https://kasumikitsune.github.io/tgrid/">在线版</a>、查阅 <a href="https://kasumikitsune.github.io/tgrid/guide.html">使用指南</a>、<a href="https://kasumikitsune.github.io/tgrid/models.html">声学模型评测</a> 或查看独立开源 <a href="https://kasumikitsune.github.io/tgrid/packages.html">npm 工具包</a>（本地运行，无需上传语料）</sub>
  </p>

  <p>
    <img src="docs/pictures/workspace-preview.jpg" width="900" alt="T·Grid 工作区界面：双尺折行视图、语谱图与拼音/IPA 标注" />
    <br />
    <sub>双尺折行视图：上方 1:1 波形、宽带语谱图与基频/共振峰曲线，下方按字宽舒展的汉字、拼音与国际音标标注层</sub>
  </p>
</div>

---

## 核心功能

<table>
  <tr>
    <td width="50%" valign="top">
      <p>
        <img src="docs/pictures/feat-acoustic.svg" width="28" height="28" align="absmiddle" alt="" />
        &nbsp;<strong>切音与声学查看</strong><br />
        <sub>双尺折行视图、声学参考线与 Praat 格式体检</sub>
      </p>
      <ul>
        <li><strong>双尺折行排版</strong>：声学视图保持 1:1 真实时间，下方标注层按字宽舒展并折叠长静默。</li>
        <li><strong>精细声学切音</strong>：叠加基频 F₀ 与共振峰参考曲线，拖动边界随行弹出微距窗，支持交互式有声段检测。</li>
        <li><strong>Praat 完整兼容</strong>：直接读写各类 <code>.TextGrid</code> 与 <code>.Collection</code>，自动标出空隙、重叠等异常边界。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <p>
        <img src="docs/pictures/feat-transcribe.svg" width="28" height="28" align="absmiddle" alt="" />
        &nbsp;<strong>批量标注与国际音标</strong><br />
        <sub>田野字表连续标注与多方案音标转写</sub>
      </p>
      <ul>
        <li><strong>字表项目模式</strong>：直接打开含录音与词表的文件夹，按词条连续审听、切音并标记进度状态。</li>
        <li><strong>多方案国际音标</strong>：支持云龙国际音标、Praat 反斜杠编码与虚拟音标键盘，支持整文档双向批转换。</li>
        <li><img src="apps/web/src/plugins/builtin/mandarin-pinyin-ipa/icon.svg" width="16" height="16" align="absmiddle" alt="" /> <strong>普通话汉字→拼音/IPA</strong>：内置方言学、宽式、严式三套方案，支持多音字逐项校对与连读变调。</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p>
        <img src="docs/pictures/feat-plugins.svg" width="28" height="28" align="absmiddle" alt="" />
        &nbsp;<strong>方言适配与插件扩展</strong><br />
        <sub>自适配声学模型、插件工作台与配置迁移</sub>
      </p>
      <ul>
        <li><img src="apps/web/src/plugins/builtin/dialect-finetune/icon.svg" width="16" height="16" align="absmiddle" alt="" /> <strong>方言模型适配</strong>：基于已校对的方言标注在应用内微调切分与有声段检测模型，支持多模型切换与导出分享。</li>
        <li><strong>可扩展插件体系</strong>：支持导入本地插件，自由扩展右侧栏快捷位与顶部独立功能区页签。</li>
        <li><strong>配置备份与迁移</strong>：统一导出与恢复软件设置、快捷键、自定义词表、方言模型与已装插件。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <p>
        <img src="docs/pictures/feat-export.svg" width="28" height="28" align="absmiddle" alt="" />
        &nbsp;<strong>期刊谱图与声纹海报</strong><br />
        <sub>学术样式定制、矢量出图与课程展示</sub>
      </p>
      <ul>
        <li><strong>学术样式定制</strong>：自由配置层级配色、底纹与字体，按层与时段精准截取展示片段。</li>
        <li><strong>期刊出版出图</strong>：内置单栏、通栏、幻灯片与纯黑白印刷版幅，导出纯矢量 SVG、图文分离包与高清 PNG。</li>
        <li><strong>声纹海报模板</strong>：附带 5 套声纹海报排版模板，适合课程展示、学术海报与语音纪念。</li>
      </ul>
    </td>
  </tr>
</table>

---

## 独立开源工具包（可脱离 T·Grid 单独集成）

从 T·Grid 抽离出的两个 MIT 协议开源语音学工具库：`mandarin-ipa` 为纯 TypeScript / ESM 包（保留于本仓库 `packages/`，支持 Node.js ≥ 18、浏览器与 `esm.sh`）；`klatt-lf-synth`（v0.7.1）现已迁至独立 Rust 仓库 [`KasumiKitsune/klatt-lf-synth`](https://github.com/KasumiKitsune/klatt-lf-synth) 维护，同步发布 PyPI Python 轮子与 npm 同步/流式 WASM 包：

<table>
  <tr>
    <td width="50%" valign="top">
      <p>
        <strong><a href="https://www.npmjs.com/package/mandarin-ipa"><code>mandarin-ipa</code></a></strong>&nbsp;
        <a href="https://www.npmjs.com/package/mandarin-ipa"><img src="https://img.shields.io/npm/v/mandarin-ipa.svg" alt="mandarin-ipa npm version" align="absmiddle" /></a>
      </p>
      <p>普通话<strong>汉字 / 拼音 → 国际音标（IPA）</strong>引擎。支持汉学派、宽式、严式三套学派音标，内置词法感知的连续上声变调、<code>一/不</code>变调、北京话儿化音系与轻声弱化/清塞音浊化；<code>mandarin-ipa/pinyin</code> 子入口零外部依赖（~10 KB gzip）。</p>
      <pre><code>npm install mandarin-ipa pinyin-pro</code></pre>
      <p><sub><a href="packages/mandarin-ipa/README.md">包文档</a> · <a href="https://www.npmjs.com/package/mandarin-ipa">npm 主页</a> · <a href="https://kasumikitsune.github.io/tgrid/packages.html#mandarin-ipa">在线说明</a></sub></p>
    </td>
    <td width="50%" valign="top">
      <p>
        <strong><a href="https://www.npmjs.com/package/klatt-lf-synth"><code>klatt-lf-synth</code></a></strong>&nbsp;
        <a href="https://www.npmjs.com/package/klatt-lf-synth"><img src="https://img.shields.io/npm/v/klatt-lf-synth.svg" alt="klatt-lf-synth npm version" align="absmiddle" /></a>
      </p>
      <p>物理声道语音与歌唱合成及确定性音素/音符边界导出引擎（Rust 核心，4× 过采样 Fant LF 声门源 + Klatt 声道滤波器，发布包零外部运行时依赖）。内置 6 组人声音色、中/日/英三语混说与简谱/音名歌唱合成，支持导出 16/32-bit <code>.wav</code>、标准 Praat <code>.TextGrid</code> 与 <code>.tsv</code>，提供 PyPI Python 轮子与 npm 同步/流式 WASM。</p>
      <pre><code>npm install klatt-lf-synth   # 或 pip install klatt-lf-synth</code></pre>
      <p><sub><a href="https://github.com/KasumiKitsune/klatt-lf-synth">GitHub 仓库</a> · <a href="https://www.npmjs.com/package/klatt-lf-synth">npm 主页</a> · <a href="https://kasumikitsune.github.io/tgrid/packages.html#klatt-lf-synth">在线说明</a></sub></p>
    </td>
  </tr>
</table>

---

## 使用指南与文档

| 文档 | 说明 |
| :--- | :--- |
| **[T·Grid 使用指南](apps/web/public/guide.html)**（[在线阅览](https://kasumikitsune.github.io/tgrid/guide.html)） | 交互式图文手册，包含界面演示、日常标注流程、全部快捷键速查与期刊出图说明。 |
| **[T·Grid 插件开发指南](docs/PLUGIN_AUTHORING_GUIDE.md)** | 为课题组或开发者编写扩展插件的完整参考，附目录规范、接口说明与可运行示例。 |

<details>
<summary>开放格式与声学模型技术规范（5 份）</summary>

<br />

<div align="center">
  <p>
    <a href="docs/TEXTGRID_VISUALIZATION_SPEC_LITE.md" title="阅读双尺折行标注图核心规范（精简版）"><img src="docs/pictures/btn-spec-viz.svg" alt="双尺折行标注图规范" height="42" /></a>
    &nbsp;&nbsp;
    <a href="docs/PRAAT_TEXTGRID_AND_COLLECTION_SPEC.md" title="阅读 Praat TextGrid 与 Collection 文件格式规范"><img src="docs/pictures/btn-spec-format.svg" alt="Praat 文件格式规范" height="42" /></a>
  </p>
</div>

| 规范文档 | 内容概要 |
| :--- | :--- |
| **[双尺折行标注图：核心设计规范（精简版）](docs/TEXTGRID_VISUALIZATION_SPEC_LITE.md)** | 概述「1:1 真实时间声学视图 → 对齐连线区 → 按字宽舒展标注层」的核心规则与视觉底线。 |
| **[双尺折行标注图：完整可视化与交互编辑规范](docs/TEXTGRID_VISUALIZATION_AND_EDITOR_SPEC.md)** | 完整工程蓝图，涵盖就近借宽算法、多行均衡折行、声学计算基准与音频同步机制。 |
| **[Praat `.TextGrid` 与 `.Collection` 文件格式规范](docs/PRAAT_TEXTGRID_AND_COLLECTION_SPEC.md)** | 对照 Praat 源码核验的读写参考，涵盖长文本、短文本、二进制、按时间排序文本、独立单层及 `.Collection`。 |
| **[`TGrid-AcouSeg 2.0` 声学边界分割模型规范](docs/ACOUSEG_MODEL_SPEC.md)** | 说明 48 维声学特征前端、网络结构、`.tgnn v2` 协议、实测基准、应用内方言适配与训练复现（注：默认内置分割模型现已升级为 `.tgnn v3` 的 `TGrid-Seg 3.0`，`AcouSeg 2.0` 作为 v2 兼容回退）。 |
| **[`TGrid-VAD 1.0` 语音端点检测模型规范](docs/VAD_MODEL_SPEC.md)** | 说明共享 48 维前端、清辅音与塞音保护机制、多场景基准、应用内方言适配与训练复现。 |

</details>

本项目全部代码均以 **MIT 协议**开源，欢迎直接复用或二次开发。

<details>
<summary>面向开发者：项目结构与本地构建</summary>

### 仓库结构

```text
tgrid/
├── crates/
│   ├── tg-core/              # Praat 编解码、切片诊断、IPA 转换、等值轮廓、ZIP 打包
│   │   └── src/nn/           # TGrid-Seg 3.0 (v3 默认)、AcouSeg 2.0 (v2 回退)、VAD 1.0 推理与 finetune.rs
│   ├── tg-dsp/               # WAV 解码、语谱图、F0 基频、LPC 共振峰与会话缓存
│   └── tg-wasm/              # WebAssembly 绑定
├── packages/
│   ├── klatt-lf-synth/       # 旧版 v0.5.1 TS 归档（已移出 workspace；apps/web 直接从 npm 安装新版）
│   ├── mandarin-ipa/         # mandarin-ipa 普通话汉字/拼音转 IPA 引擎（npm）
│   └── tgrid-icons/          # @tgrid/icons SVG 图标与光标资源
├── apps/
│   ├── web/                  # React 19 + TypeScript + Vite 前端
│   │   ├── public/guide.html # 在线使用指南与演示页
│   │   └── src/
│   │       ├── corpus/       # 字表项目批量标注管理
│   │       ├── plugins/      # 插件宿主与内置插件（拼音/IPA、方言模型适配、phoneticsSynthLab）
│   │       └── render/poster/# 声纹海报模板渲染器
│   └── desktop/              # Tauri v2 桌面端外壳（Windows / macOS）
├── docs/
│   ├── PLUGIN_AUTHORING_GUIDE.md
│   ├── ACOUSEG_MODEL_SPEC.md
│   ├── VAD_MODEL_SPEC.md
│   ├── PRAAT_TEXTGRID_AND_COLLECTION_SPEC.md
│   ├── TEXTGRID_VISUALIZATION_SPEC_LITE.md
│   ├── TEXTGRID_VISUALIZATION_AND_EDITOR_SPEC.md
│   └── pictures/             # README 下载与文档入口矢量按钮
├── tools/
│   └── microseg-train/       # 声学边界分割与 VAD 模型离线训练、量化导出与微调脚手架
└── .github/workflows/
    ├── pages.yml             # 自动发布在线演示与使用指南
    └── release.yml           # 推送 v* 标签自动打包 macOS (Apple Silicon / Intel) 与 Windows 安装包
```

### 本地开发与测试

需要环境：**Node.js 22+**、**Rust (stable)** 与 `wasm32-unknown-unknown` 目标：

```bash
rustup target add wasm32-unknown-unknown
npm install

# 运行前端与插件逻辑测试
npm run test:web

# 运行 Rust 工作区单元测试（含 Praat 格式读写与模型数值对拍）
npm run test:rust

# 启动界面开发服务器
npm run dev:web

# 编译 Windows 独立 Release 可执行文件
npm run build:desktop-exe
```

</details>

---

## English Summary

**T·Grid (TGrid)** is a free, open-source visual editor and publication-grade figure exporter for **Praat `.TextGrid` and `.Collection`** files, built for phonetics and field linguistics research and teaching.

- **Acoustic Viewing & Segmentation**: Dual-scale wrapped layout pairing 1:1 waveforms and broadband spectrograms with readable annotation tiers, F₀ / formant overlays, a boundary loupe, interactive voice activity detection, and Praat format diagnostics.
- **Wordlist & IPA Transcription**: Batch folder workflow for wordlist annotation; Yunlong / Praat IPA input plus a built-in **Mandarin Hanzi→Pinyin/IPA** plugin (broad, narrow, and dialectology presets with polyphone review).
- **Dialect Adaptation & Plugins**: Built-in **Dialect Model Adaptation** plugin to fine-tune segmentation and VAD models from verified annotations, extensible local plugins, and unified configuration/model backup.
- **Publication Figures & Posters**: Journal-ready presets exporting pure vector SVG, split-layer packages, high-resolution PNG, and 5 voiceprint poster templates.

- **Standalone Open-Source Packages (MIT)**:
  - **[`mandarin-ipa`](https://www.npmjs.com/package/mandarin-ipa)** *(pure TypeScript/ESM, npm)*: Mandarin Chinese Hanzi & Pinyin to IPA converter (Sinological, Broad & Strict schools, prosodic T3/`一`/`不` sandhi, word-aware Beijing erhua, neutral-tone lenition; zero runtime dependencies on `mandarin-ipa/pinyin`).
  - **[`klatt-lf-synth`](https://github.com/KasumiKitsune/klatt-lf-synth)** *(v0.7.1, standalone Rust repo — PyPI Python wheels + npm sync/streaming WASM, zero runtime deps on published packages)*: Physical vocal-tract speech & singing synthesizer (Fant LF glottal source + Klatt resonators) with 6 voice personas, trilingual code-switching (`zh`/`ja`/`en`), and deterministic `.wav`, Praat `.TextGrid`, and `.tsv` alignment export.
- **Desktop Installers (Windows x64 / ARM64 & macOS Apple Silicon / Intel)**: [GitHub Releases](https://github.com/KasumiKitsune/tgrid/releases/latest)
- **Web App, Docs & LLM Index**: [Open T·Grid](https://kasumikitsune.github.io/tgrid/) · [User Guide](https://kasumikitsune.github.io/tgrid/guide.html) · [Acoustic Models](https://kasumikitsune.github.io/tgrid/models.html) · [npm Packages](https://kasumikitsune.github.io/tgrid/packages.html) · [llms.txt](https://kasumikitsune.github.io/tgrid/llms.txt)
- **Plugin Authoring Guide**: [docs/PLUGIN_AUTHORING_GUIDE.md](docs/PLUGIN_AUTHORING_GUIDE.md)
- **Open Specifications**: Dual-Scale Wrapped Score ([Lite Spec](docs/TEXTGRID_VISUALIZATION_SPEC_LITE.md) / [Full Engineering Spec](docs/TEXTGRID_VISUALIZATION_AND_EDITOR_SPEC.md)), [Praat TextGrid & Collection Format Spec](docs/PRAAT_TEXTGRID_AND_COLLECTION_SPEC.md), [TGrid-AcouSeg 2.0 Spec](docs/ACOUSEG_MODEL_SPEC.md) *(legacy v2 fallback; `TGrid-Seg 3.0` `.tgnn v3` is now the default built-in segmentation model)*, and [TGrid-VAD 1.0 Spec](docs/VAD_MODEL_SPEC.md)

## License

[MIT](./LICENSE)
