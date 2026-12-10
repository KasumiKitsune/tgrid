# T·Grid 插件开发指南

> 本文档面向语音学研究者、实验室技术人员与扩展开发者，说明如何为 **T·Grid** 编写、调试并分发本地插件（`.tgplugin` 扩展包、本地插件文件夹或单文件 ES 模块 `.js`）。

---

## 目录

1. [一、插件能力概览](#一插件能力概览)
2. [二、插件包目录结构与分发形式](#二插件包目录结构与分发形式)
3. [三、`manifest.json` 字段与权限说明](#三manifestjson-字段与权限说明)
4. [四、生命周期与 `PluginContext` 接口参考](#四生命周期与-plugincontext-接口参考)
5. [五、扩展右侧栏视图、顶部功能区与图标规范](#五扩展右侧栏视图顶部功能区与图标规范)
6. [六、完整可运行示例：批量清理区间首尾空格](#六完整可运行示例批量清理区间首尾空格)
7. [七、安装、信任授权、热重载与打包分发](#七安装信任授权热重载与打包分发)

---

## 一、插件能力概览

T·Grid 的插件宿主允许在不修改主程序源码的前提下，扩展面向特定语言、方言或实验流程的标注工具，常见用途包括：

- **标注文本批处理与质检**：如清理区间首尾空白、统一标点或音标体例、批量核查特定音位表拼写规范。
- **转写与派生层生成**：读取汉字层、拼音层或音素层，按规则或词表生成对应的宽式/严式国际音标层或韵律标注层（可完整纳入撤销/重做历史）。
- **声学分析与语音实验**：读取或分析基频（F0）与共振峰轨迹、在交互式大图弹窗中绘图或导出 CSV，以及调用浏览器/桌面端麦克风录音并直接导入标签页或语料库。
- **字表项目批处理**：遍历当前打开的字表项目词条，读取或写入对应 `.TextGrid` 与伴随音频文件，或向可写语料库新增词条。
- **自定义声学模型管理**：读取、导入、切换或管理符合 `.tgnn v2 / v3` 规范的自定义切分与有声段检测模型。
- **界面扩展**：向右侧栏提供专属工作面板（用户可将其固定到右侧快捷栏 `Alt+7..9`），可声明独立的顶部功能区页签（Ribbon Tab），并可弹出可调整尺寸的大图/交互模态窗。

---

## 二、插件包目录结构与分发形式

T·Grid 支持三种等价的本地导入形式：**`.tgplugin` 压缩包**（标准 `.zip` 归档，改扩展名为 `.tgplugin` 便于识别）、**未打包的本地插件文件夹**，以及**单文件 ES 模块（`.js` / `.mjs`）**。

### 2.1 标准目录与 `.tgplugin` 包结构（推荐）

```text
trim-whitespace/
├── manifest.json   # 必需：插件元数据、权限声明、设置项与界面入口
├── main.js         # 必需：ES 模块入口（亦支持 index.js，或在 manifest.json 中用 main 指定）
├── icon.svg        # 可选：自定义矢量图标（亦可用 iconFile 指定文件名）
└── style.css       # 可选：插件专属样式表（亦支持 styles.css 或用 style 指定文件名）
```

> **压缩包规则**：`.tgplugin` / `.zip` 支持无压缩（Store）与常规压缩（Deflate）。归档内部既可以直接将 `manifest.json` 置于根目录，也可以统一包含在一层顶层目录（如 `trim-whitespace/manifest.json`）下，加载器会自动剥离单层外壳并忽略 macOS 的 `__MACOSX` 目录。

### 2.2 单文件 ES 模块（`.js` / `.mjs`）

对于体量较小的个人脚本，也可以省略 `manifest.json`，直接编写单个 `.js` 或 `.mjs` 文件并导出 `manifest` 与插件对象（可选导出 `cssText`）：

```js
export const manifest = {
  id: 'example.quick-tool',
  version: '1.0.0',
  name: '快捷批处理',
  shortTitle: '批处理',
  description: '单文件 ES 模块示例',
  permissions: ['document:read', 'document:write']
};

export const cssText = `.qt-wrap { padding: 12px; }`;

export default {
  mount(el, ctx) {
    // 渲染界面
  }
};
```

### 2.3 编写约束与常用数据结构速查（含 AI 辅助编写须知）

> 若将本文档直接提供给 AI 协助生成插件，请务必遵守以下运行时约束，生成的脚本即可直接拖入 T·Grid 运行、无需额外构建：

- **零构建纯原生 ES 模块**：外部本地插件由浏览器/WebView 原生 `import()` 直接执行，**不要使用 TypeScript 类型语法、JSX，也不要 `import` 外部 npm 包或宿主内部模块**；界面使用原生 DOM API，图表使用原生 `<canvas>` 或 `<svg>`。
- **CSS 命名隔离**：插件样式表会被注入全局文档，请为所有选择器加上专属前缀（如 `.myplugin-`），避免覆盖宿主样式；如需贴合编辑器主题，优先复用宿主 CSS 变量（`--ink`、`--ink-muted`、`--border`、`--bg-panel`、`--accent-blue` 等）。
- **`TextGrid` 数据结构速查**：
  - 顶层：`{ xmin: number, xmax: number, tiers: Tier[] }`
  - 区间层：`{ kind: 'intervalTier', name: string, xmin: number, xmax: number, intervals: Array<{ xmin: number, xmax: number, text: string }> }`
  - 标点层：`{ kind: 'textTier', name: string, xmin: number, xmax: number, points: Array<{ number: number, mark: string }> }`
- **声学轨迹时间对齐**：`AudioAnalysisSummary` 中 `pitchTrack`（约 `6 ms` 步长）与 `formantTrack`（约 `10 ms` 步长）帧率不同且长度不等，**合并导出或关联分析时须按时间戳 `t` 就近匹配**，切勿直接按相同数组下标一一对应。
- **写操作与录音前置判断**：写入标注/音频/语料库必须在 `manifest.permissions` 中声明对应权限（如 `document:write`、`audio:write`、`corpus:write`）；录音前应检查 `ctx.capabilities.hasMicrophone`。

---

## 三、`manifest.json` 字段与权限说明

### 3.1 `manifest.json` 字段一览

| 字段 | 必需 | 类型 | 说明 |
| :--- | :---: | :--- | :--- |
| `id` | 是 | `string` | 唯一标识符，须以字母或数字开头，仅可包含字母、数字、`.`、`_`、`-`（长度不超过 128，推荐反向域名如 `lab.trim-whitespace`）。 |
| `version` | 是 | `string` | 版本号（如 `"1.0.0"`）。 |
| `name` | 是 | `string` | 插件完整名称，显示在插件中心列表与权限确认框中。 |
| `shortTitle` | 否 | `string` | 简短标题（建议 2–6 字），用于侧栏标签与标题栏；省略时自动截取 `name` 前 8 个字符。 |
| `description` | 否 | `string` | 简明说明插件的语言学用途。 |
| `author` | 否 | `string` | 作者或课题组署名。 |
| `badgeChar` | 否 | `string` | 1 个展示字符，作为无自定义图标时的兜底徽标（默认取 `shortTitle` 首字）。 |
| `icon` / `iconFile` / `iconSvg` | 否 | `string` | 图标配置：可放置同目录 `icon.svg` 自动加载，或用 `iconFile` 指定 SVG 路径，或用 `iconSvg` 内联 `<svg>...</svg>`。 |
| `main` | 否 | `string` | 入口脚本相对路径，默认依次查找 `main.js`、`index.js`。 |
| `style` | 否 | `string` | 样式表相对路径，默认依次查找 `style.css`、`styles.css`。 |
| `platforms` | 否 | `string[]` | 适用运行环境，可选 `"web"`、`"singlefile"`、`"desktop"`；省略时默认三端均支持。 |
| `permissions` | 否 | `string[]` | 权限清单，遵循最小权限原则（见下表）。 |
| `settingsSchema` | 否 | `PluginSettingField[]` | 声明式设置表单，支持 `boolean`、`string`、`number`、`select`、`textarea` 五类控件；T·Grid 会自动在插件设置页渲染表单并持久化存储。 |
| `contributes` | 否 | `object` | 声明插件向宿主贡献的界面与扩展点，目前常用 `ribbonTab`（独立顶部功能区页签）。 |

### 3.2 权限清单（`permissions`）

安装本地插件前，T·Grid 会向用户明确展示插件申请的全部权限；若插件新版本扩展了权限范围，会要求用户重新确认授权。

| 权限标识 | 说明 | 敏感标记 |
| :--- | :--- | :---: |
| `document:read` | 读取当前 `TextGrid` 层级、区间、标点、选区与播放时间状态。 | — |
| `document:write` | 向当前 `TextGrid` 写入修改（新增/编辑层、文本或边界），所有写入均进入撤销历史。 | — |
| `audio:read` | 读取当前录音元数据、声学分析结果（F0/共振峰轨迹）与单声道 PCM 采样，以及调用 `analyzePcm`。 | — |
| `audio:write` | 将录音或生成的音频写入/导入当前或新建编辑器标签页。 | 敏感权限 |
| `corpus:read` | 读取当前打开的字表项目词条列表、词条 `.TextGrid` 与录音字节。 | — |
| `corpus:write` | 向当前可写语料库目录写入伴随音频或新增词条文件（`.wav` / `.TextGrid`）。 | 敏感权限 |
| `models:read` | 查看自定义声学模型列表、当前激活模型及读取模型字节。 | — |
| `models:write` | 注册、激活、重命名、删除自定义 `.tgnn v2 / v3` 模型或恢复默认模型。 | 敏感权限 |
| `storage:local` | 在当前插件隔离命名空间内保存键值设置与二进制数据。 | — |
| `job:background` | 在任务队列中运行带进度条与取消能力的异步任务。 | — |
| `native:subprocess` | 预留的桌面端本地进程调用权限（当前版本宿主尚未开放，`capabilities.hasSubprocess` 为 `false`）。 | 敏感权限 |

---

## 四、生命周期与 `PluginContext` 接口参考

### 4.1 入口脚本导出的钩子函数

入口脚本（`main.js`）以标准 ES 模块导出插件对象（支持 `export default { ... }`、`export const plugin = { ... }` 或直接具名导出钩子函数）：

| 钩子方法 | 调用时机 | 返回值 |
| :--- | :--- | :--- |
| `activate(ctx)` | 插件启用或重载时调用，可用于初始化状态或注册文档监听。 | `void \| Promise<void>` |
| `deactivate()` | 插件停用、卸载或重载前调用，用于清理定时器与外部引用。 | `void \| Promise<void>` |
| `mount(el, ctx)` | 用户在右侧栏打开插件主工作区时调用，`el` 为挂载容器。 | 可选返回清理函数 `() => void` 或 `{ dispose() }` |
| `mountSettings(el, ctx)` | 用户打开该插件设置页时调用（若未提供则使用 `settingsSchema` 自动表单）。 | 可选返回清理函数 `() => void` 或 `{ dispose() }` |
| `getRibbonGroups(ctx)` | 插件声明了 `contributes.ribbonTab` 时，返回声明式顶部功能区按钮分组。 | `PluginRibbonGroupSpec[]` |
| `mountRibbon(el, ctx)` | 插件声明了 `contributes.ribbonTab` 且未提供 `getRibbonGroups` 时，用于向顶部功能区挂载自定义 DOM。 | 可选返回清理函数 `() => void` 或 `{ dispose() }` |

### 4.2 `PluginContext` 完整接口

激活与挂载钩子都会收到专属的 `ctx` 对象，其只读属性与子模块如下：

- `ctx.pluginId` / `ctx.manifest`：当前插件 ID 与规范化后的 manifest 对象。
- `ctx.capabilities`：宿主环境能力信息，包含：
  - `platform`（`'web' | 'singlefile' | 'desktop'`）、`engineBackend`（`'tauri-native' | 'wasm'`）
  - `hasNativeFs`、`hasAppDataDir`、`hasFileSystemAccessApi`、`hasIndexedDb`、`hasWorkers`、`hasSubprocess`
  - `hasMicrophone`：`boolean`，在 HTTPS / `localhost` 安全上下文（浏览器提供 `navigator.mediaDevices.getUserMedia`）及 Tauri 桌面端下为 `true`；在离线 `file://` 单文件模式或非安全 HTTP 环境下为 `false`。

#### 1. `ctx.document` — 标注文档读写

- `getSnapshot()`：返回当前文档快照，常用字段包括：
  - `tg`：当前 `TextGrid` 对象（`{ name, xmin, xmax, tiers }`；每层为 `{ kind: 'intervalTier' | 'textTier', name, xmin, xmax, intervals: [{ xmin, xmax, text }], points: [{ number, mark }] }`）
  - `filename`、`tabId`、`mode`（`'read' | 'edit'`）、`isCorpus`、`docVersion`
  - `selection`、`multiSelection`、`lastActiveTierIndex`、`currentTime`、`viewDomain`、`playRange`
- `onDidChange(cb)`：订阅文档内容变更或标签页切换事件，回调参数为 `{ docVersion, tabId }`，返回 `{ dispose() }`（插件停用时宿主亦会自动清理）。
- `commitMutation(mutator, opts)`：原子提交对 `TextGrid` 的修改（需声明 `document:write` 权限）：
  - `mutator(draft, mutCtx)`：宿主在调用 `mutator` 前会自动对 `draft.tiers` 执行写时复制深拷贝（推荐仍通过 `mutCtx.editTier(tierIndex)` 获取目标层，但即使直接原地修改 `draft.tiers[i]` 亦不会污染撤销历史基线）；若实际未产生变化可返回 `false` 跳过提交。提交前宿主会校验 `TextGrid` 不变量（所有 `xmin`/`xmax`/标点时刻须为有限数、`xmin <= xmax` 且保留有效层），非法修改将拒绝提交并抛出异常。
  - `opts`：`{ title, detail?, icon?, tierName?, focusTime?, nextSelection?, styleUpdater?, tabId?, expectedDocVersion? }`，其中 `title` 会显示在「历史记录」与撤销提示中；异步处理后写回时建议传入发起时的 `tabId` / `expectedDocVersion` 作为跨标签页写回锁。
  - 返回 `Promise<{ ok: boolean; applied?: boolean; reason?: 'read-only' | 'no-change' | 'invalid' | 'permission-denied' | 'tab-mismatch' }>`（若传入的 `tabId` 或 `expectedDocVersion` 与当前激活文档不匹配，将拒绝写入并返回 `{ ok: false, applied: false, reason: 'tab-mismatch' }`）。

#### 2. `ctx.audio` — 音频读取、声学分析与导入

读取与分析接口均需声明 `audio:read` 权限：

- `getActiveAudioMeta()`：返回 `{ name, sampleRate, duration, offset, sessionId, nativePath }`。
- `getAudioBuffer()`：返回当前标签页已解码的 `AudioBuffer | null`。
- `getMonoPcm(startSec?, endSec?)`：返回 `Promise<{ samples: Float32Array; sampleRate: number; originSec: number } | null>`，省略起止时间时返回全段单声道采样。
- `getAnalysisSummary()`：返回当前激活音频声学分析结果的**只读深拷贝** `AudioAnalysisSummary | null`（修改返回值不会影响宿主内部状态），包含 `sessionId`、`sampleRate`、`sampleCount`、`duration`、`offset`、`peakAmplitude`、`specMaxDb`、`f0Floor`、`f0Ceil`、`pitchTrack`（`Array<{ t: number; f0: number | null }>`）与 `formantTrack`（`Array<{ t: number; freqs: number[] }>`）。
- `onDidAnalysisChange(cb)`：订阅宿主声学分析结果变更，回调参数为深拷贝的 `AudioAnalysisSummary | null`，返回 `{ dispose() }`（插件停用时自动清理）。
- `getF0Range()`：结合当前编辑器的基频量程设置与分析结果，返回有效上下限 `{ mode: 'auto' | 'male' | 'female' | 'custom', minHz: number, maxHz: number }`。
- `analyzePcm(samples, sampleRate, opts?)`：复用宿主 Rust/WASM 声学引擎分析指定的单声道 `samples: Float32Array`（`opts?: { offset?: number }`），返回 `Promise<AudioAnalysisSummary>`；宿主会在分析完成后自动释放临时音频 session（返回结果的 `sessionId` 为 `-1`）。

写入与导入接口需声明 `audio:write` 敏感权限：

- `importAudio({ bytes | pcm, sampleRate?, name, offset?, target?, syncBlankDuration? })`：将音频载入当前标签页（`target: 'active-tab'`，默认）或新建标签页（`target: 'new-tab'`）。
  - 音频源二选一：传已编码文件字节 `bytes: Uint8Array`，或传单声道 `pcm: Float32Array` 与 `sampleRate: number`（宿主会自动编码为 16-bit PCM WAV）；
  - `name` 为目标文件名（省略时默认 `'recording.wav'`）；`offset` 为起始偏移秒数（默认 `0`）；`syncBlankDuration` 默认为 `true`（导入后若目标文档为空白标注则同步更新其 `xmax`）；
  - 返回 `Promise<{ ok: boolean; tabId?: string; name?: string; duration?: number; sampleRate?: number; error?: string }>`。

#### 3. `ctx.corpus` — 字表项目读写

只读接口需声明 `corpus:read` 权限：

- `getActiveCorpus()`：若当前标签页为字表项目，返回项目状态对象，否则返回 `null`。
- `listItems(filter?)`：按可选条件 `{ status?, query? }` 列出词条记录。
- `readItemTextGrid(itemId)`：读取指定词条的 `TextGrid`（当前打开词条直接返回内存最新状态）。
- `readItemAudioBytes(itemId)`：读取指定词条录音原始字节 `Uint8Array | null`。
- `resolveItemNativePaths(itemId)`：桌面端返回 `{ tgPath: string | null, audioPath: string | null }`，浏览器/单文件等非桌面端直接返回 `null`（调用方应使用可选链，如 `ctx.corpus.resolveItemNativePaths(itemId)?.audioPath ?? null`）。

写入接口需声明 `corpus:write` 敏感权限（仅当当前语料库目录可写时生效）：

- `writeItemAudio(itemId, { bytes | pcm, sampleRate?, filename? }, { reloadIfActive? })`：为指定词条写入或替换伴随音频文件。支持传入 `bytes` 或 `pcm` + `sampleRate`；可选 `filename` 须为不含路径分隔符的扁平文件名；`reloadIfActive` 默认为 `true`（若该词条正在编辑中则自动重载波形与分析）。返回 `Promise<{ ok: boolean; audioName?: string; error?: string }>`。
- `addItem({ stem, audioBytes | pcm, sampleRate?, textGrid?, label?, switchToNew? })`：向当前可写语料库新增一条词条（音频写为 `<stem>.wav`，若提供 `textGrid` 则同步序列化为 `<stem>.TextGrid`；`label` 为词条显示标签；`switchToNew` 控制是否立即切换至新词条）。返回 `Promise<{ ok: boolean; itemId?: string; error?: string }>`。

#### 4. `ctx.models` — 自定义声学模型管理

需声明 `models:read`（查询/读取）与 `models:write`（保存/激活/删除/重置）权限：

- `getSnapshot()`、`listProfiles(kind?)`、`getActiveIds()`、`onDidChange(cb)`、`hydrate()`、`readProfileBytes(id)`
- `saveAndActivateProfile(input)`、`activateProfile(id)`、`resetToBuiltin(kind)`、`deleteProfile(id)`、`renameProfile(id, name)`、`importTgnnBytes(bytes, fallbackName, options?)`

#### 5. `ctx.storage` — 插件隔离存储

- `getSetting(key, fallback)` / `setSetting(key, value)` / `removeSetting(key)`：读写当前插件命名空间内的轻量配置项（与 `settingsSchema` 共用键名）。
- `blobs`：二进制持久化存储，提供 `get(key)`、`put(key, uint8Array)`、`delete(key)`、`list()`、`clear()` 异步方法。

#### 6. `ctx.jobs` — 后台任务与进度报告

- `runJob(title, async ({ jobId, signal, report }) => { ... })`：启动可取消的异步任务。任务内可通过 `report({ stage, ratio, detail })`（`ratio` 取值 `0..1`）向侧栏任务列表回报进度，并通过 `signal.aborted` 响应取消请求。返回 `{ jobId, promise, cancel }`。
- `listJobs()` / `cancelJob(jobId)`：查询或取消本插件任务。

#### 7. `ctx.ui` — 轻提示、文件保存与大图弹窗

- `showToast(message, isError?, action?)`：在编辑器底部弹出操作提示（`isError` 为 `true` 时以错误样式显示）。
- `jumpToTime(sec, tierIndex?)`：将播放头跳转至指定秒数，必要时平移视口，并可选选中对应层与区间。
- `openExternalUrl(url)`：在浏览器新标签页或桌面默认浏览器中打开外部链接。
- `saveFile({ defaultName, bytes, mimeType?, filters? })`：保存二进制导出文件（`bytes: Uint8Array`）。桌面端会弹出原生保存对话框，浏览器端自动触发文件下载；`filters` 可选指定 `Array<{ name: string; extensions: string[] }>`，省略时按 `defaultName` 扩展名自动推断。返回 `Promise<{ saved: boolean; path?: string; cancelled?: boolean; error?: string }>`。
- `openModal({ title, subtitle?, width?, maxHeight?, mount })`：打开居中的大图或交互式模态窗口（`width` 自动约束在 `300..1400` px，`maxHeight` 约束在 `200..1200` px）。`mount(el)` 接收弹窗内容容器并可返回清理函数或 `{ dispose() }`；该方法返回 `{ dispose() }`，当弹窗被关闭或插件被停用/卸载时宿主会自动执行清理。

---

## 五、扩展右侧栏视图、顶部功能区与图标规范

### 5.1 右侧栏视图（`mount(el, ctx)`）

在入口脚本中实现 `mount(el, ctx)`，即可在用户点击插件中心条目或右侧栏固定图标时渲染专属界面。建议：

- 在 `mount` 中订阅 `ctx.document.onDidChange(...)` 以保持统计信息与当前文档同步；
- 返回清理函数（或 `{ dispose() }`），在用户切换面板或停用插件时注销监听；
- 可使用 CSS 变量（如 `--ink`、`--ink-muted`、`--border`、`--bg-panel`）或 `style.css` 保持与编辑器一致的朴素学术风格；宿主会在激活插件时自动注入 `style.css`，停用时自动移除。

### 5.2 顶部功能区页签（Ribbon Tab）

若插件的高频操作适合直接放在顶部功能区，可在 `manifest.json` 中声明 `contributes.ribbonTab`：

```json
"contributes": {
  "ribbonTab": {
    "id": "trim-whitespace",
    "label": "空格清理",
    "defaultVisible": true,
    "order": 50
  }
}
```

声明后，提供以下任一种渲染方式即可（优先推荐使用声明式 `getRibbonGroups`）：

1. **声明式分组（`getRibbonGroups(ctx)`）**：返回 `PluginRibbonGroupSpec[]`，宿主自动套用顶部功能区的标准按钮排版（`big-button` 大图标按钮；相邻的 `small-button` / `toggle` 自动两行叠排），并在文档变动或插件设置变动（`tgrid-plugin-setting-changed`）时自动刷新状态：

```js
getRibbonGroups(ctx) {
  const { mode } = ctx.document.getSnapshot();
  return [
    {
      id: 'cleanup',
      label: '文本整理',
      controls: [
        {
          id: 'trim-all',
          kind: 'big-button',
          label: '清理全篇空格',
          title: '去除所有区间与标点文本的首尾空白字符',
          disabled: mode === 'read',
          onClick: () => trimDocument(ctx, false)
        },
        {
          id: 'trim-collapse',
          kind: 'small-button',
          label: '合并多余空格',
          disabled: mode === 'read',
          onClick: () => trimDocument(ctx, true)
        }
      ]
    }
  ];
}
```

2. **命令式挂载（`mountRibbon(el, ctx)`）**：若需要放置输入框、下拉框或实时状态条，可省略 `getRibbonGroups` 并实现 `mountRibbon(el, ctx)`，在 `el` 中自行构建 DOM 并返回清理函数。

> 用户可随时在插件中心开启或隐藏某个插件的顶部功能区页签。

### 5.3 图标与视觉设计规范（插件 Logo 与内部 Icon）

为保持与 T·Grid 原生界面的视觉统一并避免被宿主 SVG 安全净化规则误伤，请按用途区分**插件 Logo**、**功能区控件图标**与**面板内部图标**三类规范：

#### 1. 插件 Logo（`icon.svg` / `iconFile` / `manifest.iconSvg`）

- **画布与构图**：使用正方形 `viewBox`（推荐 `viewBox="0 0 32 32"` 或 `viewBox="0 0 100 100"`），**必须显式填写 `viewBox`**（缺省会被宿主回退为 `0 0 16 16` 导致裁切）。推荐采用与内置插件一致的 **92% 视觉占比纯扁平鹅卵石（Squircle）彩色底座**（无外描边）+ 内部高对比纯白主体图形 + 1–2 个点缀色几何元素，确保在 `16 px` 右侧栏固定槽与 `32 px` 插件中心均清晰可辨。
- **安全净化（严格白名单）**：宿主通过 `DOMParser` 对插件 SVG 执行递归白名单净化，仅放行基础几何与容器标签（`svg`、`g`、`path`、`rect`、`circle`、`ellipse`、`line`、`polyline`、`polygon`、`defs`、`linearGradient`、`radialGradient`、`stop`、`clipPath`、`mask`、`use`），自动为内部 `id` / `url(#...)` 加命名空间前缀；`<script>`、`<foreignObject>`、`<style>`、`<animate*>`、`<set>`、`on*` 事件、`style` 属性及 `javascript:`/`data:` URI 均会被彻底剥离，且 `<use>` 仅允许同文档 `#id` 引用。请使用标准内联 SVG 属性定义填充与描边。

可直接复用的 32×32 插件 Logo 模板：

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" fill="none">
  <style>
    .plg-root { transform-box: view-box; transform-origin: 16px 16px; transition: transform 0.28s cubic-bezier(0.34, 1.56, 0.64, 1); }
    .plg-mark { transform-box: view-box; transform-origin: 16px 16px; transition: transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1); }
    svg:hover .plg-root { transform: scale(1.05); }
    svg:hover .plg-mark { transform: translateY(-1.2px); }
    svg:active .plg-root { transform: scale(0.92); transition-duration: 0.1s; }
  </style>
  <g class="plg-root">
    <!-- 92% 视觉占比圆角鹅卵石底座（可按插件主题更换底色，如 #2563eb / #0D9488 / #D97706 / #7C3AED） -->
    <path fill="#2563eb" d="M16 1.28 C27.85 1.28 30.72 4.15 30.72 16 C30.72 27.85 27.85 30.72 16 30.72 C4.15 30.72 1.28 27.85 1.28 16 C1.28 4.15 4.15 1.28 16 1.28 Z" />
    <!-- 内部纯白高对比主体 + 琥珀金点缀（替换为当前插件语义图形） -->
    <path class="plg-mark" d="M8.5 18.5 Q12 10 16 16 T23.5 13.5" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="23.5" cy="13.5" r="2.2" fill="#fbbf24" />
  </g>
</svg>
```

#### 2. 顶部功能区控件图标（`getRibbonGroups` 中的 `ctrl.iconSvg`）

- **重要限制（禁写 `<style>`）**：宿主在渲染声明式 Ribbon 按钮时启用了 `stripStyle: true`，**会剥离 SVG 内的全部 `<style>` 标签**。因此严禁把 `stroke`/`fill` 写在 `<style>` 中，必须全部通过内联属性书写。
- **网格与线条标准**（与 `@tgrid/icons` 同源）：统一使用 `viewBox="0 0 16 16"`，图形主体落在 `2..14` 安全区内（四周留白 `2 px`），默认 `fill="none"`、`stroke="currentColor"`、`stroke-width="1.4"`、`stroke-linecap="round"`、`stroke-linejoin="round"`；如需局部强调语义元素，可对单个 `<path>` 使用 `#2563eb`（主蓝）或 `var(--accent-blue, #2563eb)`。

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
  <path d="M2.5 11.5 L5.5 7 L8.5 9.5 L13.5 4.5" />
  <circle cx="13.5" cy="4.5" r="1.2" fill="#2563eb" stroke="#2563eb" />
</svg>
```

#### 3. 插件内部 UI 图标（右侧栏面板 / 弹窗 / 命令式 Ribbon）

- **统一线性学术风格**：按钮与工具条内图标统一使用 `16×16` 线性 SVG（`stroke-width: 1.4`、圆角端点 `round`，推荐尺寸 `13–16 px`），**避免使用彩色 Emoji 充当操作按钮图标**。
- **配色与深色按钮适配**：图标主体默认使用 `stroke="currentColor"`（或常态 `#374151`、悬停 `#111827`），确保在浅色按钮与深色主按钮上都能自动反色保持清晰；可在插件 `style.css` 中为内部图标添加轻量悬停微动效（如关键语义线在父按钮 `:hover` 时高亮为 `var(--accent-blue, #2563eb)` 并做 `0.5–1 px` 轻移，`:active` 时 `scale(0.91)`）。

---

## 六、完整可运行示例：批量清理区间首尾空格

以下给出一个约 45 行主逻辑的完整语言学实用插件。新建文件夹 `trim-whitespace/`，放入下面三个文件即可直接导入运行。

### 1. `manifest.json`

```json
{
  "id": "lab.trim-whitespace",
  "version": "1.0.0",
  "name": "批量清理区间首尾空格",
  "shortTitle": "清空格",
  "description": "一键清除当前 TextGrid 各区间与标点文本的首尾空白，可选合并段内连续空格，支持单步撤销。",
  "author": "Phonetics Lab",
  "badgeChar": "洁",
  "platforms": ["web", "singlefile", "desktop"],
  "permissions": ["document:read", "document:write"],
  "contributes": {
    "ribbonTab": {
      "id": "trim-whitespace",
      "label": "空格清理",
      "defaultVisible": true,
      "order": 60
    }
  }
}
```

### 2. `icon.svg`

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
  <path d="M2.5 5.5H13.5M2.5 10.5H9.5" />
  <path d="M11 8.8L13.6 11.4M13.6 8.8L11 11.4" />
</svg>
```

### 3. `main.js`

```js
function countIssues(tg, collapseInner) {
  let count = 0;
  for (const tier of tg.tiers) {
    const items = tier.kind === 'intervalTier' ? tier.intervals : tier.points;
    for (const item of items) {
      const raw = tier.kind === 'intervalTier' ? item.text : item.mark;
      const next = normalizeText(raw, collapseInner);
      if (next !== raw) count++;
    }
  }
  return count;
}

function normalizeText(text, collapseInner) {
  const trimmed = String(text ?? '').trim();
  return collapseInner ? trimmed.replace(/[ \t\u3000]+/g, ' ') : trimmed;
}

async function runTrim(ctx, collapseInner) {
  let changed = 0;
  const res = await ctx.document.commitMutation(
    (draft) => {
      for (const tier of draft.tiers) {
        if (tier.kind === 'intervalTier') {
          for (const iv of tier.intervals) {
            const next = normalizeText(iv.text, collapseInner);
            if (next !== iv.text) { iv.text = next; changed++; }
          }
        } else {
          for (const pt of tier.points) {
            const next = normalizeText(pt.mark, collapseInner);
            if (next !== pt.mark) { pt.mark = next; changed++; }
          }
        }
      }
      return changed > 0;
    },
    { title: collapseInner ? '清理首尾与多余空格' : '清理区间首尾空格', detail: `更新 ${changed} 处文本` }
  );

  if (res.ok) ctx.ui.showToast(`已清理 ${changed} 处多余空白（可撤销）`);
  else if (res.reason === 'read-only') ctx.ui.showToast('当前处于只读模式，请先按 E 切换至编辑模式', true);
  else if (res.reason === 'no-change') ctx.ui.showToast('当前文档无需清理空白');
}

export default {
  mount(el, ctx) {
    let collapseInner = false;
    el.innerHTML = `
      <div style="padding:12px;display:flex;flex-direction:column;gap:10px;font-size:12.5px;">
        <div id="tw-summary" style="color:var(--ink-muted,#5c5951);"></div>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
          <input id="tw-collapse" type="checkbox" />
          <span>同时合并区间内部连续空格</span>
        </label>
        <button id="tw-run" type="button" class="primary">清理当前文档</button>
      </div>`;

    const summaryEl = el.querySelector('#tw-summary');
    const collapseEl = el.querySelector('#tw-collapse');
    const runBtn = el.querySelector('#tw-run');

    const render = () => {
      const snap = ctx.document.getSnapshot();
      const n = countIssues(snap.tg, collapseInner);
      summaryEl.textContent = n > 0
        ? `检测到 ${n} 处包含首尾${collapseInner ? '或多余' : ''}空白的标注项。`
        : '当前文档各层标注文本均整洁无多余空白。';
      runBtn.disabled = snap.mode === 'read' || n === 0;
    };

    collapseEl.addEventListener('change', () => { collapseInner = collapseEl.checked; render(); });
    runBtn.addEventListener('click', () => { void runTrim(ctx, collapseInner); });

    const sub = ctx.document.onDidChange(render);
    render();
    return () => sub.dispose();
  },

  getRibbonGroups(ctx) {
    const { tg, mode } = ctx.document.getSnapshot();
    const n = countIssues(tg, false);
    return [{
      id: 'trim-actions',
      label: '空白字符整理',
      controls: [
        {
          id: 'trim-edges',
          kind: 'big-button',
          label: n > 0 ? `清理首尾空格 (${n})` : '首尾已整洁',
          disabled: mode === 'read' || n === 0,
          onClick: () => runTrim(ctx, false)
        },
        {
          id: 'trim-inner',
          kind: 'small-button',
          label: '含段内连续空格',
          disabled: mode === 'read',
          onClick: () => runTrim(ctx, true)
        }
      ]
    }];
  }
};
```

### 4. 常用扩展代码片段

#### 片段 A：提取 F0 / 共振峰轨迹并在弹窗中绘图与导出 CSV（需 `audio:read`）

```js
function openPitchFormantModal(ctx) {
  const summary = ctx.audio.getAnalysisSummary();
  if (!summary) {
    ctx.ui.showToast('当前标签页尚未加载音频分析结果', true);
    return;
  }
  const f0Range = ctx.audio.getF0Range(); // { mode, minHz, maxHz }

  const modal = ctx.ui.openModal({
    title: 'F0 与共振峰轨迹预览',
    subtitle: `F0 量程 ${f0Range.minHz}–${f0Range.maxHz} Hz (${f0Range.mode})`,
    width: 760,
    maxHeight: 520,
    mount(el) {
      el.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:10px;padding:12px;">
          <canvas width="720" height="240" style="width:100%;border:1px solid var(--border,#ddd);"></canvas>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" id="btn-export-csv">导出 CSV</button>
          </div>
        </div>`;

      const canvas = el.querySelector('canvas');
      const c2d = canvas.getContext('2d');
      const dur = Math.max(0.01, summary.duration);
      c2d.strokeStyle = '#1f5a8a';
      c2d.beginPath();
      let started = false;
      for (const pt of summary.pitchTrack) {
        if (pt.f0 == null) { started = false; continue; }
        const x = ((pt.t - summary.offset) / dur) * canvas.width;
        const y = canvas.height - ((pt.f0 - f0Range.minHz) / Math.max(1, f0Range.maxHz - f0Range.minHz)) * canvas.height;
        if (!started) { c2d.moveTo(x, y); started = true; } else { c2d.lineTo(x, y); }
      }
      c2d.stroke();

      el.querySelector('#btn-export-csv').addEventListener('click', async () => {
        const lines = ['time_s,f0_hz,f1_hz,f2_hz,f3_hz'];
        const formants = summary.formantTrack;
        let fi = 0;
        const nearestFormant = (t) => {
          if (!formants.length) return [];
          while (fi + 1 < formants.length && Math.abs(formants[fi + 1].t - t) <= Math.abs(formants[fi].t - t)) {
            fi++;
          }
          return Math.abs(formants[fi].t - t) <= 0.015 ? (formants[fi].freqs ?? []) : [];
        };
        for (const p of summary.pitchTrack) {
          const fm = nearestFormant(p.t);
          lines.push(`${p.t.toFixed(4)},${p.f0 ?? ''},${fm[0] ?? ''},${fm[1] ?? ''},${fm[2] ?? ''}`);
        }
        const res = await ctx.ui.saveFile({
          defaultName: 'acoustic_track.csv',
          bytes: new TextEncoder().encode(lines.join('\n')),
          mimeType: 'text/csv;charset=utf-8',
          filters: [{ name: 'CSV 表格', extensions: ['csv'] }]
        });
        if (res.saved) ctx.ui.showToast(`已保存至 ${res.path}`);
      });

      const sub = ctx.audio.onDidAnalysisChange(() => modal.dispose());
      return () => sub.dispose();
    }
  });
}
```

#### 片段 B：检测麦克风能力并录制单声道 PCM 导入标签页（需 `audio:write`）

```js
async function recordAndImport(ctx, target = 'new-tab') {
  if (!ctx.capabilities.hasMicrophone) {
    ctx.ui.showToast('当前环境不支持麦克风录音（离线 file:// 单文件或非安全上下文）', true);
    return;
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const audioCtx = new AudioContext();
  const source = audioCtx.createMediaStreamSource(stream);
  const chunks = [];
  const processor = audioCtx.createScriptProcessor(4096, 1, 1);
  processor.onaudioprocess = (ev) => {
    chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
  };
  source.connect(processor);
  processor.connect(audioCtx.destination);

  // 演示：录制 2 秒后停止并合并为单声道 Float32Array
  await new Promise((r) => setTimeout(r, 2000));
  processor.disconnect();
  source.disconnect();
  stream.getTracks().forEach((t) => t.stop());
  const sampleRate = audioCtx.sampleRate;
  await audioCtx.close();

  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const pcm = new Float32Array(total);
  let pos = 0;
  for (const c of chunks) { pcm.set(c, pos); pos += c.length; }

  const res = await ctx.audio.importAudio({
    pcm,
    sampleRate,
    name: `mic_${Date.now()}.wav`,
    target, // 'active-tab' 或 'new-tab'
    syncBlankDuration: true
  });
  if (res.ok) {
    ctx.ui.showToast(`已导入录音：${res.name}（${res.duration?.toFixed(2)}s）`);
  } else {
    ctx.ui.showToast(res.error || '录音导入失败', true);
  }
}
```

---

## 七、安装、信任授权、热重载与打包分发

### 7.1 导入与权限确认

1. 在 T·Grid 中按 `Alt+6` 打开右侧「插件中心」，点击顶部的 `+ 导入` 按钮选择 `.tgplugin` / `.zip` / `.js` / `.mjs` 文件，或将上述插件文件直接拖入「插件中心」列表区域导入（主画布窗口拖放仅用于打开音频与 TextGrid 文件）；桌面端若需绑定原始磁盘路径以支持「热重载」与「打开位置」，请通过顶部的 `+ 导入` 或 `目录` 按钮从本地文件系统导入。
2. 新导入的本地插件默认处于「待信任」状态，此时不会执行插件脚本。
3. 在插件卡片中核对来源路径与权限清单，确认无误后点击「信任并启用」即可激活运行。
4. 若后续重新导入或重载该插件的新版本时新增了权限声明，T·Grid 会自动暂停激活并再次请用户确认新增权限。

### 7.2 固定快捷入口与顶部页签管理

- 在插件中心可将常用插件固定到右侧栏（最多 3 个固定槽位），固定后可按 `Alt+7`、`Alt+8`、`Alt+9` 直接展开或收起。
- 声明了 `contributes.ribbonTab` 的插件可在插件中心单独切换是否显示其顶部功能区页签。

### 7.3 开发期热重载

在桌面端以「导入插件文件夹」方式加载开发目录后，修改 `manifest.json`、`main.js` 或 `style.css` 后，只需在插件中心点击该插件的「重新加载」，宿主即会从原磁盘路径重新读取、校验并重启插件，无需重启整个软件。

### 7.4 打包为 `.tgplugin` 分发

将插件目录打包为标准 ZIP 文件并改后缀为 `.tgplugin` 即可发送给同事或课题组成员使用：

- **macOS / Linux**：
  ```bash
  cd trim-whitespace
  zip -r ../trim-whitespace.tgplugin manifest.json main.js icon.svg
  ```
- **Windows (PowerShell)**：
  ```powershell
  Compress-Archive -Path .\trim-whitespace\* -DestinationPath .\trim-whitespace.zip -Force
  Move-Item .\trim-whitespace.zip .\trim-whitespace.tgplugin -Force
  ```
