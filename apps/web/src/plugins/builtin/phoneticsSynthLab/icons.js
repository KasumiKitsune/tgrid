/**
 * T·Grid 外部插件「声学发音与标注室」(phonetics-synth-lab) 矢量图标库
 *
 * 视觉规范（与 @tgrid/icons 同源，建筑级双色仪器图标体系）：
 * - 统一画布：viewBox="0 0 16 16"，主体严格落在 1.8..14.2 光学安全区内
 * - 统一线条：stroke-width="1.55"、stroke-linecap="round"、stroke-linejoin="round"、fill="none"
 * - 双色语义层（严禁内联 <style>）：
 *   · .psl-ico-fill     柔和双色底衬（静止低透明，悬停渐盈，按压加深）
 *   · .psl-ico-accent   焦点声学元素（悬停与按压高亮切换主题蓝 / 琥珀金）
 *   · .psl-ico-dot      实心焦点圆点（纯填充无描边，避免悬停误增粗）
 *   · .psl-ico-lift / .psl-ico-nudge-* / .psl-ico-rotate-ccw / .psl-ico-spin-cw / .psl-ico-expand
 *     对应各图标专属的物理微动效路径
 * - RIBBON_ICONS：供 getRibbonGroups 的 ctrl.iconSvg 使用，严禁包含 <style>
 * - UI_ICONS：供右侧栏面板与声学实验室弹窗使用，采用 currentColor 自动适配深浅按钮
 */

const UI_SVG_OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">';

const RIBBON_SVG_OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" class="psl-ico psl-ribbon-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">';

/**
 * 顶部功能区声明式按钮图标（严禁包含 <style> 标签，全部内联属性与语义类名）
 */
export const RIBBON_ICONS = Object.freeze({
  /** 发音试听 / 示范 */
  speak:
    `${RIBBON_SVG_OPEN}` +
    '<path class="psl-ico-fill" fill="#1D4ED8" stroke="none" fill-opacity="0.11" d="M2.2 6.35 C2.2 5.9 2.56 5.55 3.0 5.55 H4.95 L8.25 2.95 C8.62 2.66 9.15 2.93 9.15 3.4 V12.6 C9.15 13.07 8.62 13.34 8.25 13.05 L4.95 10.45 H3.0 C2.56 10.45 2.2 10.1 2.2 9.65 Z" />' +
    '<path d="M2.2 6.35 C2.2 5.9 2.56 5.55 3.0 5.55 H4.95 L8.25 2.95 C8.62 2.66 9.15 2.93 9.15 3.4 V12.6 C9.15 13.07 8.62 13.34 8.25 13.05 L4.95 10.45 H3.0 C2.56 10.45 2.2 10.1 2.2 9.65 Z" />' +
    '<path class="psl-ico-accent psl-ico-nudge-r psl-ico-w1" stroke="#1D4ED8" d="M11.1 5.9 A2.9 2.9 0 0 1 11.1 10.1" />' +
    '<path class="psl-ico-accent psl-ico-nudge-r psl-ico-w2" stroke="#1D4ED8" d="M12.85 4.05 A5.4 5.4 0 0 1 12.85 11.95" />' +
    '</svg>',

  /** 生成到画布观察语谱图 */
  toCanvas:
    `${RIBBON_SVG_OPEN}` +
    '<rect class="psl-ico-fill" fill="#1D4ED8" stroke="none" fill-opacity="0.11" x="2.4" y="4.0" width="11.2" height="9.5" rx="1.6" />' +
    '<path d="M2.4 8.6 V11.9 C2.4 12.78 3.12 13.5 4.0 13.5 H12.0 C12.88 13.5 13.6 12.78 13.6 11.9 V5.6 C13.6 4.72 12.88 4.0 12.0 4.0 H9.2" />' +
    '<path class="psl-ico-accent psl-ico-lift" stroke="#1D4ED8" d="M4.6 10.65 L6.35 8.55 L8.0 11.05 L9.8 7.75 L11.55 10.15" />' +
    '<path class="psl-ico-accent psl-ico-nudge-br" stroke="#1D4ED8" d="M2.4 2.4 L6.4 6.4" />' +
    '<path class="psl-ico-accent psl-ico-nudge-br" stroke="#1D4ED8" d="M3.7 6.4 H6.4 V3.7" />' +
    '</svg>',

  /** 打开声学实验室 */
  lab:
    `${RIBBON_SVG_OPEN}` +
    '<rect class="psl-ico-fill" fill="#1D4ED8" stroke="none" fill-opacity="0.11" x="2.1" y="2.4" width="11.8" height="8.6" rx="1.8" />' +
    '<rect x="2.1" y="2.4" width="11.8" height="8.6" rx="1.8" />' +
    '<path d="M8 11.0 V13.5" />' +
    '<path d="M5.2 13.5 H10.8" />' +
    '<path class="psl-ico-accent psl-ico-lift" stroke="#1D4ED8" d="M3.9 7.8 C5.0 7.8 5.45 4.7 6.75 4.7 C8.05 4.7 8.3 8.55 9.5 8.55 C10.6 8.55 11.0 6.1 12.1 6.1" />' +
    '<circle class="psl-ico-accent psl-ico-dot psl-ico-expand" cx="6.75" cy="4.7" r="0.9" fill="#1D4ED8" stroke="none" />' +
    '</svg>',

  /** 出标注练习题 */
  quiz:
    `${RIBBON_SVG_OPEN}` +
    '<path class="psl-ico-fill" fill="#1D4ED8" stroke="none" fill-opacity="0.11" d="M2.6 3.7 C2.6 2.98 3.18 2.4 3.9 2.4 H10.5 C11.22 2.4 11.8 2.98 11.8 3.7 V12.3 C11.8 13.02 11.22 13.6 10.5 13.6 H3.9 C3.18 13.6 2.6 13.02 2.6 12.3 Z" />' +
    '<path d="M8.1 13.6 H3.9 C3.18 13.6 2.6 13.02 2.6 12.3 V3.7 C2.6 2.98 3.18 2.4 3.9 2.4 H10.5 C11.22 2.4 11.8 2.98 11.8 3.7 V6.1" />' +
    '<path d="M4.8 5.2 H9.6" />' +
    '<path d="M4.8 8.0 H7.7" />' +
    '<path class="psl-ico-accent psl-ico-lift" stroke="#1D4ED8" d="M10.35 8.8 C10.35 7.8 11.08 7.2 11.98 7.2 C12.88 7.2 13.55 7.82 13.55 8.6 C13.55 9.28 13.08 9.68 12.4 9.98 C12.08 10.12 11.9 10.38 11.9 10.8 V11.05" />' +
    '<circle class="psl-ico-accent psl-ico-dot psl-ico-lift" cx="11.9" cy="13.05" r="0.92" fill="#1D4ED8" stroke="none" />' +
    '</svg>',

  /** 核对答案与诊断 */
  grade:
    `${RIBBON_SVG_OPEN}` +
    '<path class="psl-ico-fill" fill="#1D4ED8" stroke="none" fill-opacity="0.11" d="M2.6 3.7 C2.6 2.98 3.18 2.4 3.9 2.4 H10.5 C11.22 2.4 11.8 2.98 11.8 3.7 V12.3 C11.8 13.02 11.22 13.6 10.5 13.6 H3.9 C3.18 13.6 2.6 13.02 2.6 12.3 Z" />' +
    '<path d="M8.3 13.6 H3.9 C3.18 13.6 2.6 13.02 2.6 12.3 V3.7 C2.6 2.98 3.18 2.4 3.9 2.4 H10.5 C11.22 2.4 11.8 2.98 11.8 3.7 V6.5" />' +
    '<path d="M4.8 5.2 H9.6" />' +
    '<path d="M4.8 8.0 H7.7" />' +
    '<path class="psl-ico-accent psl-ico-expand" stroke="#1D4ED8" d="M9.0 11.15 L10.7 12.85 L13.85 9.15" />' +
    '</svg>',
});

/**
 * 右侧栏面板与实验室弹窗内部 UI 图标（纯 currentColor 双色自适应深浅按钮）
 */
export const UI_ICONS = Object.freeze({
  /** 试听 */
  play:
    `${UI_SVG_OPEN}` +
    '<path class="psl-ico-fill psl-ico-nudge-r" fill="currentColor" stroke="none" fill-opacity="0.14" d="M4.4 3.55 C4.4 2.82 5.2 2.38 5.82 2.76 L12.55 7.21 C13.15 7.6 13.15 8.4 12.55 8.79 L5.82 13.24 C5.2 13.62 4.4 13.18 4.4 12.45 Z" />' +
    '<path class="psl-ico-accent psl-ico-nudge-r" d="M4.4 3.55 C4.4 2.82 5.2 2.38 5.82 2.76 L12.55 7.21 C13.15 7.6 13.15 8.4 12.55 8.79 L5.82 13.24 C5.2 13.62 4.4 13.18 4.4 12.45 Z" />' +
    '</svg>',

  /** 停止 */
  stop:
    `${UI_SVG_OPEN}` +
    '<rect class="psl-ico-fill psl-ico-expand" fill="currentColor" stroke="none" fill-opacity="0.16" x="3.6" y="3.6" width="8.8" height="8.8" rx="2.0" />' +
    '<rect class="psl-ico-accent psl-ico-expand" x="3.6" y="3.6" width="8.8" height="8.8" rx="2.0" />' +
    '</svg>',

  /** 原声 / 对照 A/B 切换 */
  compare:
    `${UI_SVG_OPEN}` +
    '<rect class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.10" x="2.6" y="3.2" width="10.8" height="9.6" rx="1.8" />' +
    '<path class="psl-ico-accent psl-ico-nudge-r" d="M3.0 5.3 H13.0" />' +
    '<path class="psl-ico-accent psl-ico-nudge-r" d="M10.4 2.9 L13.0 5.3 L10.4 7.7" />' +
    '<path class="psl-ico-nudge-l" d="M13.0 10.7 H3.0" />' +
    '<path class="psl-ico-nudge-l" d="M5.6 8.3 L3.0 10.7 L5.6 13.1" />' +
    '</svg>',

  /** 导入画布 */
  toCanvas:
    `${UI_SVG_OPEN}` +
    '<rect class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.11" x="2.4" y="4.0" width="11.2" height="9.5" rx="1.6" />' +
    '<path d="M2.4 8.6 V11.9 C2.4 12.78 3.12 13.5 4.0 13.5 H12.0 C12.88 13.5 13.6 12.78 13.6 11.9 V5.6 C13.6 4.72 12.88 4.0 12.0 4.0 H9.2" />' +
    '<path class="psl-ico-accent psl-ico-lift" d="M4.6 10.65 L6.35 8.55 L8.0 11.05 L9.8 7.75 L11.55 10.15" />' +
    '<path class="psl-ico-accent psl-ico-nudge-br" d="M2.4 2.4 L6.4 6.4" />' +
    '<path class="psl-ico-accent psl-ico-nudge-br" d="M3.7 6.4 H6.4 V3.7" />' +
    '</svg>',

  /** 声学实验室 */
  lab:
    `${UI_SVG_OPEN}` +
    '<rect class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.11" x="2.1" y="2.4" width="11.8" height="8.6" rx="1.8" />' +
    '<rect x="2.1" y="2.4" width="11.8" height="8.6" rx="1.8" />' +
    '<path d="M8 11.0 V13.5" />' +
    '<path d="M5.2 13.5 H10.8" />' +
    '<path class="psl-ico-accent psl-ico-lift" d="M3.9 7.8 C5.0 7.8 5.45 4.7 6.75 4.7 C8.05 4.7 8.3 8.55 9.5 8.55 C10.6 8.55 11.0 6.1 12.1 6.1" />' +
    '<circle class="psl-ico-accent psl-ico-dot psl-ico-expand" cx="6.75" cy="4.7" r="0.9" fill="currentColor" stroke="none" />' +
    '</svg>',

  /** 标注练习 */
  practice:
    `${UI_SVG_OPEN}` +
    '<rect class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.12" x="2.3" y="10.1" width="5.4" height="3.3" rx="0.6" />' +
    '<path class="psl-ico-fill psl-ico-lift" fill="currentColor" stroke="none" fill-opacity="0.15" d="M8.1 7.7 L8.65 5.65 L11.85 2.45 C12.25 2.05 12.9 2.05 13.3 2.45 C13.7 2.85 13.7 3.5 13.3 3.9 L10.1 7.1 Z" />' +
    '<path d="M2.3 12.0 H13.7" />' +
    '<path d="M2.3 9.9 V13.5" />' +
    '<path d="M7.7 9.9 V13.5" />' +
    '<path d="M13.7 9.9 V13.5" />' +
    '<path class="psl-ico-accent psl-ico-lift" d="M8.1 7.7 L8.65 5.65 L11.85 2.45 C12.25 2.05 12.9 2.05 13.3 2.45 C13.7 2.85 13.7 3.5 13.3 3.9 L10.1 7.1 Z" />' +
    '</svg>',

  /** 换一道题 / 出一道新题 */
  newQuiz:
    `${UI_SVG_OPEN}` +
    '<circle class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.10" cx="8" cy="8" r="5.0" />' +
    '<g class="psl-ico-spin-cw">' +
    '<path class="psl-ico-accent" d="M3.7 5.0 A5.2 5.2 0 0 1 12.95 6.4" />' +
    '<path class="psl-ico-accent" d="M10.65 6.55 H13.2 V4.0" />' +
    '<path d="M12.3 11.0 A5.2 5.2 0 0 1 3.05 9.6" />' +
    '<path d="M5.35 9.45 H2.8 V12.0" />' +
    '</g>' +
    '</svg>',

  /** 核对答案 */
  grade:
    `${UI_SVG_OPEN}` +
    '<path class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.11" d="M2.6 3.7 C2.6 2.98 3.18 2.4 3.9 2.4 H10.5 C11.22 2.4 11.8 2.98 11.8 3.7 V12.3 C11.8 13.02 11.22 13.6 10.5 13.6 H3.9 C3.18 13.6 2.6 13.02 2.6 12.3 Z" />' +
    '<path d="M8.3 13.6 H3.9 C3.18 13.6 2.6 13.02 2.6 12.3 V3.7 C2.6 2.98 3.18 2.4 3.9 2.4 H10.5 C11.22 2.4 11.8 2.98 11.8 3.7 V6.5" />' +
    '<path d="M4.8 5.2 H9.6" />' +
    '<path d="M4.8 8.0 H7.7" />' +
    '<path class="psl-ico-accent psl-ico-expand" d="M9.0 11.15 L10.7 12.85 L13.85 9.15" />' +
    '</svg>',

  /** 查看解析 */
  reveal:
    `${UI_SVG_OPEN}` +
    '<path class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.11" d="M2.1 8 C3.5 4.85 5.6 3.65 8 3.65 C10.4 3.65 12.5 4.85 13.9 8 C12.5 11.15 10.4 12.35 8 12.35 C5.6 12.35 3.5 11.15 2.1 8 Z" />' +
    '<path d="M2.1 8 C3.5 4.85 5.6 3.65 8 3.65 C10.4 3.65 12.5 4.85 13.9 8 C12.5 11.15 10.4 12.35 8 12.35 C5.6 12.35 3.5 11.15 2.1 8 Z" />' +
    '<circle class="psl-ico-accent psl-ico-expand" cx="8" cy="8" r="2.2" />' +
    '<circle class="psl-ico-accent psl-ico-dot psl-ico-expand" cx="8" cy="8" r="0.82" fill="currentColor" stroke="none" />' +
    '</svg>',

  /** 定位到语谱图 */
  jump:
    `${UI_SVG_OPEN}` +
    '<circle class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.11" cx="8" cy="8" r="4.3" />' +
    '<circle cx="8" cy="8" r="4.3" />' +
    '<path d="M8 1.9 V3.8" />' +
    '<path d="M8 12.2 V14.1" />' +
    '<path d="M1.9 8 H3.8" />' +
    '<path d="M12.2 8 H14.1" />' +
    '<circle class="psl-ico-accent psl-ico-dot psl-ico-expand" cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" />' +
    '</svg>',

  /** 恢复默认 */
  reset:
    `${UI_SVG_OPEN}` +
    '<circle class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.10" cx="8.1" cy="8.1" r="4.8" />' +
    '<g class="psl-ico-rotate-ccw">' +
    '<path class="psl-ico-accent" d="M2.8 3.1 V6.2 H5.9" />' +
    '<path class="psl-ico-accent" d="M3.45 6.1 A5.15 5.15 0 1 1 4.1 11.0" />' +
    '</g>' +
    '<circle class="psl-ico-accent psl-ico-dot" cx="8.1" cy="8.1" r="1.05" fill="currentColor" stroke="none" />' +
    '</svg>',

  /** 女声声道 */
  female:
    `${UI_SVG_OPEN}` +
    '<circle class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.12" cx="8" cy="5.9" r="3.45" />' +
    '<circle cx="8" cy="5.9" r="3.45" />' +
    '<path class="psl-ico-accent psl-ico-lift" d="M8 9.4 V13.9" />' +
    '<path class="psl-ico-accent psl-ico-lift" d="M5.7 11.7 H10.3" />' +
    '</svg>',

  /** 男声声道 */
  male:
    `${UI_SVG_OPEN}` +
    '<circle class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.12" cx="6.4" cy="9.6" r="3.45" />' +
    '<circle cx="6.4" cy="9.6" r="3.45" />' +
    '<path class="psl-ico-accent psl-ico-nudge-tr" d="M8.9 7.1 L13.3 2.7" />' +
    '<path class="psl-ico-accent psl-ico-nudge-tr" d="M9.8 2.7 H13.3 V6.2" />' +
    '</svg>',

  /** 调参 */
  sliders:
    `${UI_SVG_OPEN}` +
    '<path d="M2.3 4.0 H4.9" />' +
    '<path d="M8.3 4.0 H13.7" />' +
    '<circle class="psl-ico-fill psl-ico-nudge-r" fill="currentColor" stroke="none" fill-opacity="0.16" cx="6.6" cy="4.0" r="1.55" />' +
    '<circle class="psl-ico-accent psl-ico-nudge-r" cx="6.6" cy="4.0" r="1.55" />' +
    '<path d="M2.3 8.0 H8.9" />' +
    '<path d="M12.3 8.0 H13.7" />' +
    '<circle class="psl-ico-fill psl-ico-nudge-l" fill="currentColor" stroke="none" fill-opacity="0.16" cx="10.6" cy="8.0" r="1.55" />' +
    '<circle class="psl-ico-accent psl-ico-nudge-l" cx="10.6" cy="8.0" r="1.55" />' +
    '<path d="M2.3 12.0 H3.9" />' +
    '<path d="M7.3 12.0 H13.7" />' +
    '<circle class="psl-ico-fill psl-ico-nudge-r" fill="currentColor" stroke="none" fill-opacity="0.16" cx="5.6" cy="12.0" r="1.55" />' +
    '<circle class="psl-ico-accent psl-ico-nudge-r" cx="5.6" cy="12.0" r="1.55" />' +
    '</svg>',

  /** 波形 / 声学 */
  wave:
    `${UI_SVG_OPEN}` +
    '<rect class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.10" x="2.0" y="4.2" width="12.0" height="7.6" rx="2.0" />' +
    '<path class="psl-ico-bar psl-ico-w1" d="M2.5 6.6 V9.4" />' +
    '<path class="psl-ico-bar psl-ico-w2" d="M5.25 4.4 V11.6" />' +
    '<path class="psl-ico-accent psl-ico-bar psl-ico-w3" d="M8.0 2.4 V13.6" />' +
    '<path class="psl-ico-bar psl-ico-w2" d="M10.75 4.6 V11.4" />' +
    '<path class="psl-ico-bar psl-ico-w1" d="M13.5 6.5 V9.5" />' +
    '</svg>',

  /** 声学提示 */
  hint:
    `${UI_SVG_OPEN}` +
    '<path class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.12" d="M5.9 10.6 C5.9 9.5 4.35 8.35 4.35 6.1 A3.65 3.65 0 1 1 11.65 6.1 C11.65 8.35 10.1 9.5 10.1 10.6 Z" />' +
    '<path d="M5.9 10.6 C5.9 9.5 4.35 8.35 4.35 6.1 A3.65 3.65 0 1 1 11.65 6.1 C11.65 8.35 10.1 9.5 10.1 10.6" />' +
    '<path class="psl-ico-accent psl-ico-lift" d="M8 5.0 V7.7" />' +
    '<path class="psl-ico-accent psl-ico-expand" d="M6.7 6.3 H9.3" />' +
    '<path class="psl-ico-accent" d="M6.2 12.1 H9.8" />' +
    '<path class="psl-ico-accent" d="M6.9 13.7 H9.1" />' +
    '</svg>',

  /** 合格 */
  check:
    `${UI_SVG_OPEN}` +
    '<g class="psl-ico-tone-ok">' +
    '<circle class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.12" cx="8" cy="8" r="5.6" />' +
    '<circle cx="8" cy="8" r="5.6" />' +
    '<path class="psl-ico-accent psl-ico-expand" d="M5.35 8.15 L7.15 9.95 L10.75 6.15" />' +
    '</g>' +
    '</svg>',

  /** 偏误 */
  warn:
    `${UI_SVG_OPEN}` +
    '<g class="psl-ico-tone-warn">' +
    '<path class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.13" d="M7.15 3.1 L2.35 11.7 C1.98 12.36 2.46 13.2 3.22 13.2 H12.78 C13.54 13.2 14.02 12.36 13.65 11.7 L8.85 3.1 C8.47 2.42 7.53 2.42 7.15 3.1 Z" />' +
    '<path d="M7.15 3.1 L2.35 11.7 C1.98 12.36 2.46 13.2 3.22 13.2 H12.78 C13.54 13.2 14.02 12.36 13.65 11.7 L8.85 3.1 C8.47 2.42 7.53 2.42 7.15 3.1 Z" />' +
    '<path class="psl-ico-accent psl-ico-lift" d="M8 6.35 V9.25" />' +
    '<circle class="psl-ico-accent psl-ico-dot" cx="8" cy="11.2" r="0.9" fill="currentColor" stroke="none" />' +
    '</g>' +
    '</svg>',

  /** 漏切 */
  miss:
    `${UI_SVG_OPEN}` +
    '<g class="psl-ico-tone-err">' +
    '<circle class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.11" cx="8" cy="8" r="5.4" />' +
    '<circle cx="8" cy="8" r="5.5" stroke-dasharray="2.3 2.0" />' +
    '<path class="psl-ico-accent psl-ico-expand" d="M5.9 5.9 L10.1 10.1" />' +
    '<path class="psl-ico-accent psl-ico-expand" d="M10.1 5.9 L5.9 10.1" />' +
    '</g>' +
    '</svg>',

  /** 关闭 */
  close:
    `${UI_SVG_OPEN}` +
    '<circle class="psl-ico-fill" fill="currentColor" stroke="none" fill-opacity="0.10" cx="8" cy="8" r="6.0" />' +
    '<path class="psl-ico-accent psl-ico-expand" d="M4.3 4.3 L11.7 11.7" />' +
    '<path class="psl-ico-accent psl-ico-expand" d="M11.7 4.3 L4.3 11.7" />' +
    '</svg>',
});

/**
 * 渲染指定名称的内部 UI 图标（自动注入宽高、基类与无障碍属性）
 * @param {string} name 图标键名（优先匹配 UI_ICONS，兜底匹配 RIBBON_ICONS）
 * @param {number} [size=14] 渲染尺寸（px）
 * @param {string} [extraClass=''] 附加 CSS 类名
 * @returns {string} 可直接嵌入按钮/标签的 SVG 字符串；未找到时返回空字符串
 */
export function renderIcon(name, size = 14, extraClass = '') {
  const raw = UI_ICONS[name] ?? RIBBON_ICONS[name];
  if (!raw) return '';
  const px = Number.isFinite(Number(size)) && Number(size) > 0 ? Number(size) : 14;
  const safeExtra = String(extraClass || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-\s]/g, '');
  const cls = safeExtra ? `psl-ico ${safeExtra}` : 'psl-ico';
  return raw.replace(/<svg\b([^>]*)>/, (_, attrs) => {
    const cleaned = attrs
      .replace(/\sclass="[^"]*"/g, '')
      .replace(/\swidth="[^"]*"/g, '')
      .replace(/\sheight="[^"]*"/g, '')
      .replace(/\saria-hidden="[^"]*"/g, '');
    return `<svg class="${cls}" width="${px}" height="${px}" aria-hidden="true"${cleaned}>`;
  });
}
