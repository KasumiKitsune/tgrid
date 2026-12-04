/**
 * T·Grid 外部插件「声学发音与标注室」(phonetics-synth-lab)
 * 声学原理对照实验 (Acoustic Principles Lab) 定制微缩声学示意图库
 *
 * 视觉规范（对齐 T·Grid Swiss / Braun 精密仪器双色体系，与 icons.js 同源）：
 * - 画布：viewBox="0 0 36 20"，width="36"，height="20"，光学安全区严格落在 1.5..34.5 × 1.8..18.2
 * - 线条：stroke-width 1.35–1.55、stroke-linecap="round"、stroke-linejoin="round"、fill="none"
 * - 辅助基准线：stroke-width="0.85"、opacity="0.28"、stroke-dasharray="2 2"
 * - 配色：全程使用 currentColor / var(--psl-glyph-accent, currentColor) / var(--psl-glyph-muted, currentColor)
 *   与低透明填充（0.10–0.14），自动适配卡片 .is-on（钴蓝）与 .is-bypass（暖灰/琥珀）双态着色
 * - 严禁内联 <style> 标签
 */

export const PRINCIPLE_KEYS = Object.freeze([
  'openPhaseBreath',
  'fastLandmarks',
  'piriformNotch',
  'unvoicedPostMix',
  'eddyFlutter',
  'allPassPhase',
]);

const GLYPH_SVG_OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" class="psl-p-glyph" viewBox="0 0 36 20" width="36" height="20" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';

const ACCENT = 'var(--psl-glyph-accent, currentColor)';
const MUTED = 'var(--psl-glyph-muted, currentColor)';

const PRINCIPLE_GLYPHS = Object.freeze({
  /** 1. 声带张开时的自然漏气：LF 声门波 + 开相漏气微粒 vs 僵硬截顶脉冲 */
  openPhaseBreath: Object.freeze({
    on:
      `${GLYPH_SVG_OPEN}` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M2.0 16.0 H34.0" />` +
      `<path fill="${ACCENT}" fill-opacity="0.13" stroke="none" d="M6.5 16.0 C11.2 16.0 14.4 4.2 19.6 4.2 C23.0 4.2 24.4 13.8 26.8 16.0 Z" />` +
      `<path stroke="${ACCENT}" stroke-width="1.5" d="M2.5 16.0 H6.5 C11.2 16.0 14.4 4.2 19.6 4.2 C23.0 4.2 24.4 13.8 26.8 16.0 H33.5" />` +
      `<circle cx="10.0" cy="9.6" r="0.85" fill="${ACCENT}" opacity="0.52" stroke="none" />` +
      `<circle cx="12.6" cy="6.2" r="0.98" fill="${ACCENT}" opacity="0.74" stroke="none" />` +
      `<circle cx="15.8" cy="3.2" r="0.85" fill="${ACCENT}" opacity="0.92" stroke="none" />` +
      '</svg>',
    off:
      `${GLYPH_SVG_OPEN}` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M2.0 16.0 H34.0" />` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.30" stroke-dasharray="1.8 1.8" d="M9.0 6.8 H27.0" />` +
      `<path fill="${MUTED}" fill-opacity="0.11" stroke="none" d="M9.5 16.0 L11.4 7.8 C11.6 7.1 12.1 6.8 12.8 6.8 H23.2 C23.9 6.8 24.4 7.1 24.6 7.8 L26.5 16.0 Z" />` +
      `<path stroke="${MUTED}" stroke-width="1.4" d="M2.5 16.0 H9.5 L11.4 7.8 C11.6 7.1 12.1 6.8 12.8 6.8 H23.2 C23.9 6.8 24.4 7.1 24.6 7.8 L26.5 16.0 H33.5" />` +
      '</svg>',
  }),

  /** 2. 塞音除阻的瞬间清脆感：锐利垂直除阻爆发峰 vs 迟缓抹平斜坡 */
  fastLandmarks: Object.freeze({
    on:
      `${GLYPH_SVG_OPEN}` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M2.0 16.0 H34.0" />` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.24" stroke-dasharray="1.6 1.8" d="M13.5 5.2 V16.0" />` +
      `<path fill="${ACCENT}" fill-opacity="0.14" stroke="none" d="M12.8 16.0 L13.5 3.6 L16.4 13.5 C17.7 15.3 20.2 15.9 24.4 16.0 Z" />` +
      `<path stroke="${ACCENT}" stroke-width="1.5" d="M2.5 16.0 H12.8 L13.5 3.6 L16.4 13.5 C17.7 15.3 20.2 15.9 24.4 16.0 H33.5" />` +
      `<circle cx="13.5" cy="3.6" r="1.45" fill="${ACCENT}" stroke="none" />` +
      '</svg>',
    off:
      `${GLYPH_SVG_OPEN}` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M2.0 16.0 H34.0" />` +
      `<path fill="${MUTED}" fill-opacity="0.11" stroke="none" d="M6.0 16.0 C11.5 16.0 14.5 9.2 19.5 9.2 C24.5 9.2 27.5 16.0 32.5 16.0 Z" />` +
      `<path stroke="${MUTED}" stroke-width="1.4" d="M2.5 16.0 H6.0 C11.5 16.0 14.5 9.2 19.5 9.2 C24.5 9.2 27.5 16.0 32.5 16.0 H33.5" />` +
      '</svg>',
  }),

  /** 3. 喉腔高频柔和衰减：梨状窝高频反共振柔陷谷 vs 刺耳未衰减高频尖峰 */
  piriformNotch: Object.freeze({
    on:
      `${GLYPH_SVG_OPEN}` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M2.0 16.8 H34.0" />` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M20.6 8.5 Q25.8 7.7 30.8 11.2" />` +
      `<path fill="${ACCENT}" fill-opacity="0.10" stroke="none" d="M2.5 13.8 C5.2 12.6 6.8 5.2 10.4 5.2 C14.0 5.2 15.8 8.0 19.0 8.2 C22.0 8.4 23.4 13.8 25.8 13.8 C28.0 13.8 29.2 11.2 31.0 11.4 C32.2 11.5 32.9 12.4 33.5 13.2 L33.5 16.8 L2.5 16.8 Z" />` +
      `<path fill="${ACCENT}" fill-opacity="0.11" stroke="none" d="M20.8 8.8 C22.8 9.6 23.8 13.8 25.8 13.8 C27.8 13.8 29.0 11.4 30.8 11.4 L30.8 16.8 L20.8 16.8 Z" />` +
      `<path stroke="${ACCENT}" stroke-width="1.48" d="M2.5 13.8 C5.2 12.6 6.8 5.2 10.4 5.2 C14.0 5.2 15.8 8.0 19.0 8.2 C22.0 8.4 23.4 13.8 25.8 13.8 C28.0 13.8 29.2 11.2 31.0 11.4 C32.2 11.5 32.9 12.4 33.5 13.2" />` +
      `<circle cx="25.8" cy="13.8" r="1.15" fill="${ACCENT}" stroke="none" />` +
      '</svg>',
    off:
      `${GLYPH_SVG_OPEN}` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M2.0 16.8 H34.0" />` +
      `<path stroke="${MUTED}" stroke-width="0.9" opacity="0.38" stroke-dasharray="2 2" d="M20.2 9.1 C22.8 9.5 24.0 13.5 26.2 13.5 C28.2 13.5 29.4 11.5 31.8 11.9" />` +
      `<path fill="${MUTED}" fill-opacity="0.12" stroke="none" d="M19.0 9.0 C22.2 8.8 24.0 3.0 26.2 3.0 C28.4 3.0 29.8 9.8 33.5 12.4 L33.5 16.8 L19.0 16.8 Z" />` +
      `<path stroke="${MUTED}" stroke-width="1.45" d="M2.5 13.8 C5.2 12.6 6.8 6.4 10.4 6.4 C14.0 6.4 15.8 9.2 19.0 9.0 C22.2 8.8 24.0 3.0 26.2 3.0 C28.4 3.0 29.8 9.8 33.5 12.4" />` +
      '</svg>',
  }),

  /** 4. 清擦音独立混音：上下独立并行双轨（高频摩擦带 + 平滑元音波）vs 塌缩掩蔽单轨 */
  unvoicedPostMix: Object.freeze({
    on:
      `${GLYPH_SVG_OPEN}` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M2.0 10.0 H34.0" />` +
      `<rect x="3.0" y="2.4" width="30.0" height="5.4" rx="2.0" fill="${ACCENT}" fill-opacity="0.12" stroke="none" />` +
      `<path stroke="${ACCENT}" stroke-width="1.35" d="M4.0 5.1 L6.4 3.2 L8.8 7.0 L11.2 3.1 L13.6 7.0 L16.0 3.3 L18.4 6.9 L20.8 3.1 L23.2 7.0 L25.6 3.3 L28.0 6.9 L30.4 3.5 L32.2 5.1" />` +
      `<path stroke="${ACCENT}" stroke-width="1.45" opacity="0.82" d="M3.0 15.0 C5.8 12.2 8.2 12.2 11.0 15.0 C13.8 17.8 16.2 17.8 19.0 15.0 C21.8 12.2 24.2 12.2 27.0 15.0 C29.4 17.4 31.2 17.4 33.0 15.0" />` +
      '</svg>',
    off:
      `${GLYPH_SVG_OPEN}` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M2.0 10.0 H34.0" />` +
      `<rect x="3.0" y="8.0" width="30.0" height="4.0" rx="1.6" fill="${MUTED}" fill-opacity="0.11" stroke="none" />` +
      `<path stroke="${MUTED}" stroke-width="1.1" opacity="0.46" d="M4.0 10.0 L6.8 8.9 L9.6 11.1 L12.4 9.0 L15.2 11.0 L18.0 9.0 L20.8 11.1 L23.6 8.9 L26.4 11.0 L29.2 9.1 L32.0 10.0" />` +
      `<path stroke="${MUTED}" stroke-width="1.48" d="M3.0 10.2 C7.5 8.8 11.5 11.6 18.0 10.0 C24.5 8.4 28.5 11.4 33.0 9.9" />` +
      '</svg>',
  }),

  /** 5. 摩擦气流的自然起伏：有机涡流起伏包络波 vs 机械等幅锯齿静态嘶声 */
  eddyFlutter: Object.freeze({
    on:
      `${GLYPH_SVG_OPEN}` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.26" stroke-dasharray="2 2" d="M2.0 10.0 H34.0" />` +
      `<path fill="${ACCENT}" fill-opacity="0.12" stroke="none" d="M3.0 8.8 C7.5 6.8 9.2 3.2 13.0 3.2 C16.4 3.2 18.0 7.0 20.6 7.0 C23.2 7.0 24.4 4.4 27.0 4.4 C29.8 4.4 31.4 7.4 33.2 8.8 L33.2 11.2 C31.4 12.6 29.8 15.6 27.0 15.6 C24.4 15.6 23.2 13.0 20.6 13.0 C18.0 13.0 16.4 16.8 13.0 16.8 C9.2 16.8 7.5 13.2 3.0 11.2 Z" />` +
      `<path stroke="${ACCENT}" stroke-width="1.42" d="M3.0 10.0 C4.0 7.3 5.2 7.3 6.2 10.0 C7.3 14.8 8.5 14.8 9.6 10.0 C10.8 1.6 12.2 1.6 13.4 10.0 C14.5 17.7 15.9 17.7 17.0 10.0 C18.0 7.0 19.2 7.0 20.2 10.0 C21.2 13.2 22.2 13.2 23.2 10.0 C24.3 3.1 25.7 3.1 26.8 10.0 C27.9 16.1 29.1 16.1 30.2 10.0 C31.2 7.8 32.2 7.8 33.2 10.0" />` +
      '</svg>',
    off:
      `${GLYPH_SVG_OPEN}` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M2.5 5.6 H33.5" />` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M2.5 14.4 H33.5" />` +
      `<rect x="3.2" y="5.6" width="29.6" height="8.8" rx="1.2" fill="${MUTED}" fill-opacity="0.10" stroke="none" />` +
      `<path stroke="${MUTED}" stroke-width="1.38" d="M3.0 10.0 L4.8 5.6 L8.4 14.4 L12.0 5.6 L15.6 14.4 L19.2 5.6 L22.8 14.4 L26.4 5.6 L30.0 14.4 L31.8 10.0 H33.2" />` +
      '</svg>',
  }),

  /** 6. 声波相位自然扩散：温润衰减多涟漪扩散脉冲 vs 孤立针状零相位硬冲激 */
  allPassPhase: Object.freeze({
    on:
      `${GLYPH_SVG_OPEN}` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M2.0 10.0 H34.0" />` +
      `<path fill="${ACCENT}" fill-opacity="0.13" stroke="none" d="M5.2 10.0 C6.4 10.0 7.0 12.8 8.2 12.6 C9.4 12.4 10.0 4.0 12.6 4.0 C15.0 4.0 15.6 15.6 18.2 15.6 C20.6 15.6 21.2 6.4 23.6 6.4 C25.6 6.4 26.2 12.6 28.2 12.6 C29.8 12.6 30.6 9.4 32.0 9.8 L33.5 10.0 Z" />` +
      `<path stroke="${ACCENT}" stroke-width="1.48" d="M2.5 10.0 H5.2 C6.4 10.0 7.0 12.8 8.2 12.6 C9.4 12.4 10.0 4.0 12.6 4.0 C15.0 4.0 15.6 15.6 18.2 15.6 C20.6 15.6 21.2 6.4 23.6 6.4 C25.6 6.4 26.2 12.6 28.2 12.6 C29.8 12.6 30.6 9.4 32.0 9.8 L33.5 10.0" />` +
      '</svg>',
    off:
      `${GLYPH_SVG_OPEN}` +
      `<path stroke="${MUTED}" stroke-width="0.85" opacity="0.28" stroke-dasharray="2 2" d="M2.0 10.0 H34.0" />` +
      `<path fill="${MUTED}" fill-opacity="0.13" stroke="none" d="M16.4 10.0 L18.0 2.5 L19.6 10.0 Z" />` +
      `<path stroke="${MUTED}" stroke-width="1.5" d="M2.5 10.0 H16.8 L18.0 2.5 L19.2 10.0 H33.5" />` +
      '</svg>',
  }),
});

/**
 * Render an inline 36x20 acoustic schematic SVG for a principle card.
 * @param {string} key
 * @param {boolean} [active=true]
 * @returns {string}
 */
export function renderPrincipleGlyph(key, active = true) {
  const entry = PRINCIPLE_GLYPHS[key];
  if (!entry) return '';
  return active ? entry.on : entry.off;
}
