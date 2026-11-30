# T·Grid 插件开发指南

> 本文档面向语音学研究者、实验室技术人员与扩展开发者，说明如何为 **T·Grid** 编写、调试并分发本地插件（`.tgplugin` 扩展包、本地插件文件夹或单文件 ES 模块 `.js`）。

---

## 目录

1. [一、插件能力概览](#一插件能力概览)
2. [二、插件包目录结构与分发形式](#二插件包目录结构与分发形式)
3. [三、`manifest.json` 字段与权限说明](#三manifestjson-字段与权限说明)
4. [四、生命周期与 `PluginContext` 接口参考](#四生命周期与-plugincontext-接口参考)
5. [五、扩展右侧栏视图与顶部功能区页签](#五扩展右侧栏视图与顶部功能区页签)
6. [六、完整可运行示例：批量清理区间首尾空格](#六完整可运行示例批量清理区间首尾空格)
7. [七、安装、信任授权、热重载与打包分发](#七安装信任授权热重载与打包分发)

---

## 一、插件能力概览

T·Grid 的插件宿主允许在不修改主程序源码的前提下，扩展面向特定语言、方言或实验流程的标注工具，常见用途包括：

- **标注文本批处理与质检**：如清理区间首尾空白、统一标点或音标体例、批量核查特定音位表拼写规范。
- **转写与派生层生成**：读取汉字层、拼音层或音素层，按规则或词表生成对应的宽式/严式国际音标层或韵律标注层（可完整纳入撤销/重做历史）。
- **字表项目批处理**：遍历当前打开的字表项目词条，读取对应 `.TextGrid` 与音频字节执行批量统计或辅助整理。
- **自定义声学模型管理**：读取、导入、切换或管理符合 `.tgnn v2` 规范的自定义切分与有声段检测模型。
- **界面扩展**：向右侧栏提供专属工作面板（用户可将其固定到右侧快捷栏 `Alt+7..9`），并可声明独立的顶部功能区页签（Ribbon Tab）。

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
| `audio:read` | 读取当前录音的元数据、已解码音频缓冲或指定时段的单声道 PCM 采样。 | — |
| `corpus:read` | 读取当前打开的字表项目词条列表、词条 `.TextGrid` 与录音字节。 | — |
| `models:read` | 查看自定义声学模型列表、当前激活模型及读取模型字节。 | — |
| `models:write` | 注册、激活、重命名、删除自定义 `.tgnn v2` 模型或恢复默认模型。 | 敏感权限 |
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
- `ctx.capabilities`：宿主环境能力信息，包含 `platform`（`'web' | 'singlefile' | 'desktop'`）、`engineBackend`（`'tauri-native' | 'wasm'`）、`hasNativeFs`、`hasFileSystemAccessApi`、`hasIndexedDb`、`hasWorkers`、`hasSubprocess`。

#### 1. `ctx.document` — 标注文档读写

- `getSnapshot()`：返回当前文档快照，常用字段包括：
  - `tg`：当前 `TextGrid` 对象（`{ name, xmin, xmax, tiers }`；每层为 `{ kind: 'intervalTier' | 'textTier', name, xmin, xmax, intervals: [{ xmin, xmax, text }], points: [{ number, mark }] }`）
  - `filename`、`tabId`、`mode`（`'read' | 'edit'`）、`isCorpus`、`docVersion`
  - `selection`、`multiSelection`、`lastActiveTierIndex`、`currentTime`、`viewDomain`、`playRange`
- `onDidChange(cb)`：订阅文档内容变更或标签页切换事件，回调参数为 `{ docVersion, tabId }`，返回 `{ dispose() }`（插件停用时宿主亦会自动清理）。
- `commitMutation(mutator, opts)`：原子提交对 `TextGrid` 的修改（需声明 `document:write` 权限）：
  - `mutator(draft, mutCtx)`：在可写副本 `draft` 上原地修改；若实际未产生变化可返回 `false` 跳过提交。
  - `opts`：`{ title, detail?, icon?, tierName?, focusTime?, nextSelection?, styleUpdater? }`，其中 `title` 会显示在「历史记录」与撤销提示中。
  - 返回 `Promise<{ ok: boolean; reason?: 'read-only' | 'no-change' | 'invalid' | 'permission-denied' }>`。

#### 2. `ctx.audio` — 音频读取

- `getActiveAudioMeta()`：返回 `{ name, sampleRate, duration, offset, sessionId, nativePath }`。
- `getAudioBuffer()`：返回当前标签页已解码的 `AudioBuffer | null`。
- `getMonoPcm(startSec?, endSec?)`：返回 `Promise<{ samples: Float32Array; sampleRate: number; originSec: number } | null>`，省略起止时间时返回全段单声道采样。

#### 3. `ctx.corpus` — 字表项目访问

- `getActiveCorpus()`：若当前标签页为字表项目，返回项目状态对象，否则返回 `null`。
- `listItems(filter?)`：按可选条件 `{ status?, query? }` 列出词条记录。
- `readItemTextGrid(itemId)`：读取指定词条的 `TextGrid`（当前打开词条直接返回内存最新状态）。
- `readItemAudioBytes(itemId)`：读取指定词条录音原始字节 `Uint8Array | null`。
- `resolveItemNativePaths(itemId)`：桌面端返回 `{ tgPath, audioPath }`，浏览器端返回 `null`。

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

#### 7. `ctx.ui` — 轻提示与视图联动

- `showToast(message, isError?, action?)`：在编辑器底部弹出操作提示（`isError` 为 `true` 时以错误样式显示）。
- `jumpToTime(sec, tierIndex?)`：将播放头跳转至指定秒数，必要时平移视口，并可选选中对应层与区间。
- `openExternalUrl(url)`：在浏览器新标签页或桌面默认浏览器中打开外部链接。

---

## 五、扩展右侧栏视图与顶部功能区页签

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

---

## 七、安装、信任授权、热重载与打包分发

### 7.1 导入与权限确认

1. 在 T·Grid 中按 `Alt+6` 打开右侧「插件中心」，点击顶部的导入按钮选择 `.tgplugin` / `.zip` / `.js` 文件或本地插件文件夹（桌面端亦支持直接将 `.tgplugin` 文件拖入主窗口）。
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
