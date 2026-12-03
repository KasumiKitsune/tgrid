import type { TextGrid, Tier } from '../../bridge/types';
import { measurePx, splitGraphemes } from '../../layout/richText';
import {
  IPA_CHAR_RE,
  POSTER_CJK_SERIF_STACK,
  POSTER_IPA_STACK,
  POSTER_MONO_STACK,
  POSTER_SANS_STACK,
  cleanPosterTierName,
  countActiveIntervals,
  escapeXml,
  fmtNum,
  formatPosterCellText,
  hasCombiningMarks,
  humanizePosterPointMark,
  isAuxiliaryVadTier,
  isSilentOrPauseToken,
  isTierIpaLike,
  renderPrintMarksSvg,
  resolvePosterText,
  truncateByGraphemes
} from './polarSolver';
import { renderFanSpectrogramRaster, type PosterSpecMatrix } from './posterAcoustics';
import { POSTER_BLEED_PT, type PosterAutoCopy, type PosterConfig } from './types';

export interface RenderFoldingFanParams {
  tg: TextGrid;
  tMin: number;
  tMax: number;
  config: PosterConfig;
  autoCopy: PosterAutoCopy;
  specMatrix: PosterSpecMatrix | null;
  waveformBins: Array<[number, number]> | null;
  f0Runs: Array<Array<{ t: number; normF0: number }>>;
  hasAudio: boolean;
  maxFreq: number;
  previewMode: boolean;
}

/**
 * Song/Ming 135° Open Folding Fan geometry tuned for gallery-grade vertical rhythm on 900×1200 pt:
 * - Upper-left pine-soot calligraphy title + carved cinnabar seal + top-right colophon: y = 56..166
 * - Open 135° folding fan + outer numbered scholarly medallions: y = 274..809
 * - Two-zone Song/Ming scholarly annotation directory + scroll-mounted colophon: y = 874..1154
 */
const FAN = {
  cx: 374,
  cy: 744,
  degStart: -128,
  degEnd: 7,
  rHead: 52,
  rCadenceIn: 146.5,
  rCadenceOut: 150.2,
  rSpecIn: 156,
  rSpecOut: 244,
  rBridgeOut: 274,
  rLeafOut: 432,
  rRimOut: 439.5,
  rBadge: 462
};

const PAL = {
  paper: '#F6F1E6',
  paperHi: '#FCF9F2',
  paperEdge: '#ECE4D4',
  paperRule: '#D8CFC0',
  titleInk: '#1E2D38',
  inkDeep: '#232422',
  inkMid: '#585146',
  inkSoft: '#7C7365',
  bambooDeep: '#6B5336',
  bambooDark: '#836846',
  bambooMid: '#AA8655',
  bambooLight: '#CCB898',
  jadeDeep: '#1A484E',
  jadeRim: '#265E64',
  jadeMid: '#467D80',
  sealRed: '#B83B2A',
  sealDark: '#8E2B1E',
  f0Cinnabar: '#C8432E'
};

/** Song/Ming mineral pigment cycle shared 1:1 by fan-rim medallions & bottom directory. */
const POINT_PIGMENT_CYCLE = [PAL.sealRed, PAL.bambooMid, PAL.jadeRim, PAL.inkDeep];

const COMBINING_RE = /\p{M}/gu;
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/g;

interface FanRingStyle {
  swatchFill: string;
  swatchStroke: string;
  bandBaseFill: string | null;
  cellFillEven: string;
  cellFillOdd: string;
  accentColor: string;
  textColor: string;
  guideColor: string;
  cadenceColor: string;
}

/**
 * Song/Ming silk wash palette per ring:
 * - Outermost ring gets a continuous serene celadon-jade silk glaze (`石青淡染`) anchoring against the azurite brocade rim,
 *   while inner rings use warm Xuan-ivory & subtle mineral washes without heavy dark inner bars.
 */
function getFanRingStyle(
  ti: number,
  nTiers: number,
  isIpa: boolean,
  isPinyin: boolean
): FanRingStyle {
  const isOutermost = ti === nTiers - 1;
  if (nTiers === 1) {
    return {
      swatchFill: PAL.jadeRim,
      swatchStroke: 'none',
      bandBaseFill: 'rgba(62,114,118,0.095)',
      cellFillEven: 'rgba(45,102,107,0.045)',
      cellFillOdd: 'rgba(255,253,248,0.22)',
      accentColor: PAL.jadeRim,
      textColor: '#1B383C',
      guideColor: PAL.jadeRim,
      cadenceColor: PAL.jadeRim
    };
  }
  if (nTiers === 2) {
    if (ti === 0) {
      return {
        swatchFill: PAL.inkDeep,
        swatchStroke: 'none',
        bandBaseFill: null,
        cellFillEven: 'rgba(186,162,126,0.13)',
        cellFillOdd: 'rgba(186,162,126,0.07)',
        accentColor: PAL.bambooMid,
        textColor: '#26221D',
        guideColor: PAL.inkMid,
        cadenceColor: PAL.bambooMid
      };
    }
    return {
      swatchFill: PAL.jadeRim,
      swatchStroke: 'none',
      bandBaseFill: 'rgba(64,116,120,0.105)',
      cellFillEven: 'rgba(45,102,107,0.065)',
      cellFillOdd: 'rgba(255,253,248,0.20)',
      accentColor: PAL.jadeRim,
      textColor: '#1B383C',
      guideColor: PAL.jadeRim,
      cadenceColor: PAL.jadeRim
    };
  }
  // 3..6 tier scholarly hierarchy (matching the reference scroll aesthetic)
  if (isOutermost) {
    return {
      swatchFill: PAL.jadeMid,
      swatchStroke: 'none',
      bandBaseFill: 'rgba(64,118,122,0.115)',
      cellFillEven: 'rgba(45,102,107,0.055)',
      cellFillOdd: 'rgba(255,253,248,0.18)',
      accentColor: PAL.jadeMid,
      textColor: '#193C40',
      guideColor: PAL.jadeRim,
      cadenceColor: PAL.jadeMid
    };
  }
  if (ti === 0) {
    return {
      swatchFill: PAL.inkDeep,
      swatchStroke: 'none',
      bandBaseFill: null,
      cellFillEven: 'rgba(190,168,134,0.13)',
      cellFillOdd: 'rgba(190,168,134,0.065)',
      accentColor: PAL.bambooDark,
      textColor: '#28231D',
      guideColor: PAL.inkMid,
      cadenceColor: PAL.inkDeep
    };
  }
  if (ti === 1) {
    return {
      swatchFill: PAL.jadeRim,
      swatchStroke: 'none',
      bandBaseFill: null,
      cellFillEven: 'rgba(58,112,116,0.085)',
      cellFillOdd: 'rgba(58,112,116,0.042)',
      accentColor: PAL.jadeRim,
      textColor: '#1E393D',
      guideColor: PAL.jadeRim,
      cadenceColor: PAL.jadeRim
    };
  }
  if (isPinyin || (ti === 2 && !isIpa)) {
    return {
      swatchFill: PAL.bambooMid,
      swatchStroke: 'none',
      bandBaseFill: null,
      cellFillEven: 'rgba(176,144,96,0.10)',
      cellFillOdd: 'rgba(176,144,96,0.045)',
      accentColor: PAL.bambooMid,
      textColor: '#4B4032',
      guideColor: '#8B6D43',
      cadenceColor: PAL.bambooMid
    };
  }
  return {
    swatchFill: PAL.paperHi,
    swatchStroke: PAL.bambooDark,
    bandBaseFill: 'rgba(220,210,192,0.14)',
    cellFillEven: 'rgba(255,254,250,0.36)',
    cellFillOdd: 'rgba(178,164,138,0.06)',
    accentColor: PAL.bambooLight,
    textColor: '#363029',
    guideColor: PAL.inkSoft,
    cadenceColor: PAL.bambooDark
  };
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function polarXY(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = degToRad(deg);
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function arcPathD(cx: number, cy: number, r: number, d1: number, d2: number): string {
  if (Math.abs(d2 - d1) < 1e-4) return '';
  const [x1, y1] = polarXY(cx, cy, r, d1);
  const [x2, y2] = polarXY(cx, cy, r, d2);
  const large = Math.abs(d2 - d1) > 180 ? 1 : 0;
  const sweep = d2 >= d1 ? 1 : 0;
  return `M ${fmtNum(x1)} ${fmtNum(y1)} A ${fmtNum(r)} ${fmtNum(r)} 0 ${large} ${sweep} ${fmtNum(x2)} ${fmtNum(y2)}`;
}

function sectorPathD(cx: number, cy: number, rIn: number, rOut: number, d1: number, d2: number): string {
  if (d2 <= d1 + 1e-4) return '';
  const [ox1, oy1] = polarXY(cx, cy, rOut, d1);
  const [ox2, oy2] = polarXY(cx, cy, rOut, d2);
  const [ix2, iy2] = polarXY(cx, cy, rIn, d2);
  const [ix1, iy1] = polarXY(cx, cy, rIn, d1);
  const large = Math.abs(d2 - d1) > 180 ? 1 : 0;
  return (
    `M ${fmtNum(ox1)} ${fmtNum(oy1)} ` +
    `A ${fmtNum(rOut)} ${fmtNum(rOut)} 0 ${large} 1 ${fmtNum(ox2)} ${fmtNum(oy2)} ` +
    `L ${fmtNum(ix2)} ${fmtNum(iy2)} ` +
    `A ${fmtNum(rIn)} ${fmtNum(rIn)} 0 ${large} 0 ${fmtNum(ix1)} ${fmtNum(iy1)} Z`
  );
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function renderXuanPaperFibersPath(w: number, h: number, bleed: number, seed: number): string {
  const rng = mulberry32((seed ^ 0x9e3779b9) >>> 0);
  const segs: string[] = [];
  const xMin = -bleed + 8;
  const xSpan = w + 2 * bleed - 16;
  const yMin = -bleed + 8;
  const ySpan = h + 2 * bleed - 16;
  for (let i = 0; i < 360; i++) {
    const x = xMin + rng() * xSpan;
    const y = yMin + rng() * ySpan;
    const len = 3 + rng() * 8.5;
    const ang = rng() * Math.PI * 2;
    const cx = x + Math.cos(ang + 0.3) * len * 0.5;
    const cy = y + Math.sin(ang + 0.3) * len * 0.5;
    const ex = x + Math.cos(ang) * len;
    const ey = y + Math.sin(ang) * len;
    segs.push(`M${fmtNum(x, 1)} ${fmtNum(y, 1)}Q${fmtNum(cx, 1)} ${fmtNum(cy, 1)} ${fmtNum(ex, 1)} ${fmtNum(ey, 1)}`);
  }
  return segs.join('');
}

/**
 * Fixed Handcrafted Song/Ming Scroll Painting Backdrop (`宋明卷轴定版山水底纹`):
 * Clean, poised modern Song/Ming editorial flat-wash backdrop:
 *   1. Soft warm rice-paper silk halos (`素绢暖晕`)
 *   2. Upper-right poised Song drifting cloud-scroll (`右上天青流云`, harmonious echo of mid-left bank)
 *   3. Mid-left flat-top river-mist cloud bank with Ruyi hook (`左中平远汀渚云头`)
 *   4. Bottom layered Song scroll foothills aligned cleanly to the `y = 1134` colophon rule
 *      with gentle misty-base fade (`烟岚淡隐山脚`, zero pill-cutout or hairline misalignment)
 */
function renderSongScrollBackdropSvg(opts: {
  idPfx: string;
  trimW: number;
  trimH: number;
  bleed: number;
  isEmblem: boolean;
  dirBottomY: number;
  seed: number;
}): { defs: string; markup: string } {
  const { idPfx, trimW, trimH, bleed, isEmblem, dirBottomY, seed } = opts;
  const rng = mulberry32(seed ^ 0x517cc1b7);
  const jitter = (span: number) => (rng() - 0.5) * span;
  const xL = -bleed - 4;
  const xR = trimW + bleed + 4;
  const yB = trimH + bleed + 4;

  const defs =
    `<linearGradient id="${idPfx}bg-cloud-tr" x1="0" y1="0" x2="1" y2="0.85">` +
    `<stop offset="0%" stop-color="#C6CEC7"/><stop offset="100%" stop-color="#D4DAD3"/>` +
    `</linearGradient>` +
    `<linearGradient id="${idPfx}bg-cloud-ml" x1="0" y1="0" x2="1" y2="0.9">` +
    `<stop offset="0%" stop-color="#BCC5BD"/><stop offset="100%" stop-color="#C7D0C7"/>` +
    `</linearGradient>` +
    `<linearGradient id="${idPfx}bg-jade" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="#7D9189" stop-opacity="0.90"/>` +
    `<stop offset="72%" stop-color="#8FA199" stop-opacity="0.72"/>` +
    `<stop offset="100%" stop-color="#9EAEA6" stop-opacity="0.28"/>` +
    `</linearGradient>` +
    `<linearGradient id="${idPfx}bg-ochre" x1="0.1" y1="0" x2="0.2" y2="1">` +
    `<stop offset="0%" stop-color="#E4BDA6" stop-opacity="0.88"/>` +
    `<stop offset="76%" stop-color="#ECD0BD" stop-opacity="0.68"/>` +
    `<stop offset="100%" stop-color="#F2DFD0" stop-opacity="0.26"/>` +
    `</linearGradient>` +
    `<linearGradient id="${idPfx}bg-far-sand" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="#EBE1D2" stop-opacity="0.82"/>` +
    `<stop offset="100%" stop-color="#F3ECE0" stop-opacity="0.18"/>` +
    `</linearGradient>` +
    `<linearGradient id="${idPfx}bg-slope" x1="0" y1="0" x2="0.85" y2="1">` +
    `<stop offset="0%" stop-color="#D5D8D0" stop-opacity="0.72"/>` +
    `<stop offset="100%" stop-color="#E1E2DA" stop-opacity="0.58"/>` +
    `</linearGradient>`;

  const parts: string[] = [];

  if (isEmblem) {
    const trY = 96 + jitter(24);
    const trX = 842 + jitter(20);
    const mlY = 642 + jitter(28);
    const mlX = 122 + jitter(24);
    const jMidX = 584 + jitter(48);
    parts.push(
      `<circle cx="${fmtNum(776 + jitter(28))}" cy="${fmtNum(96 + jitter(22))}" r="${fmtNum(196 + jitter(24))}" fill="#EFE7D8" fill-opacity="0.70"/>`,
      `<circle cx="${fmtNum(10 + jitter(24))}" cy="${fmtNum(488 + jitter(30))}" r="${fmtNum(192 + jitter(24))}" fill="#EFE7D8" fill-opacity="0.56"/>`,
      // Poised upper-right flat-base Song drifting cloud (mirrors mid-left bank harmoniously)
      `<path d="M ${fmtNum(xR)} ${fmtNum(trY)} ` +
        `L ${fmtNum(trX)} ${fmtNum(trY)} ` +
        `C ${fmtNum(trX - 50)} ${fmtNum(trY)}, ${fmtNum(trX - 80)} ${fmtNum(trY + 36)}, ${fmtNum(trX - 80)} ${fmtNum(trY + 88)} ` +
        `L 852 ${fmtNum(trY + 88)} ` +
        `A 9 9 0 0 0 852 ${fmtNum(trY + 70)} ` +
        `L ${fmtNum(trX - 28)} ${fmtNum(trY + 70)} ` +
        `A 8 8 0 0 1 ${fmtNum(trX - 28)} ${fmtNum(trY + 54)} ` +
        `L ${fmtNum(xR)} ${fmtNum(trY + 54)} Z" fill="url(#${idPfx}bg-cloud-tr)"/>`,
      // Mid-left flat-top cloud bank with Ruyi hook
      `<path d="M ${fmtNum(xL)} ${fmtNum(mlY)} L ${fmtNum(mlX)} ${fmtNum(mlY)} ` +
        `C ${fmtNum(mlX + 46)} ${fmtNum(mlY)}, ${fmtNum(mlX + 76)} ${fmtNum(mlY + 32)}, ${fmtNum(mlX + 76)} ${fmtNum(mlY + 76)} ` +
        `L 74 ${fmtNum(mlY + 76)} A 9 9 0 0 1 74 ${fmtNum(mlY + 58)} ` +
        `L ${fmtNum(mlX + 2)} ${fmtNum(mlY + 58)} A 8 8 0 0 0 ${fmtNum(mlX + 2)} ${fmtNum(mlY + 42)} ` +
        `L ${fmtNum(xL)} ${fmtNum(mlY + 42)} Z" fill="url(#${idPfx}bg-cloud-ml)"/>`,
      // Bottom misty-base mineral foothills
      `<path d="M ${fmtNum(656 + jitter(36))} ${fmtNum(yB)} C ${fmtNum(728 + jitter(24))} ${fmtNum(824 + jitter(16))}, ${fmtNum(824 + jitter(20))} ${fmtNum(804 + jitter(16))}, ${fmtNum(xR)} ${fmtNum(810 + jitter(16))} L ${fmtNum(xR)} ${fmtNum(yB)} Z" fill="url(#${idPfx}bg-ochre)"/>`,
      `<path d="M ${fmtNum(456 + jitter(36))} ${fmtNum(yB)} C ${fmtNum(jMidX - 54)} ${fmtNum(822 + jitter(16))}, ${fmtNum(jMidX + 52)} ${fmtNum(822 + jitter(16))}, ${fmtNum(718 + jitter(36))} ${fmtNum(yB)} Z" fill="url(#${idPfx}bg-jade)"/>`
    );
    return { defs, markup: `<g>${parts.join('')}</g>` };
  }

  // Standard 3:4 Song/Ming Scroll Painting Composition (900x1200)
  // 1. Expansive warm rice-paper silk halos
  parts.push(
    `<circle cx="${fmtNum(696 + jitter(34))}" cy="${fmtNum(96 + jitter(24))}" r="${fmtNum(258 + jitter(26))}" fill="#EFE7D8" fill-opacity="0.70"/>`,
    `<circle cx="${fmtNum(-8 + jitter(26))}" cy="${fmtNum(528 + jitter(34))}" r="${fmtNum(244 + jitter(26))}" fill="#EFE7D8" fill-opacity="0.54"/>`,
    `<circle cx="${fmtNum(48 + jitter(24))}" cy="${fmtNum(656 + jitter(32))}" r="${fmtNum(142 + jitter(22))}" fill="#F0E5D3" fill-opacity="0.72"/>`
  );

  // 2. Upper-right poised Song drifting cloud-scroll (`右上天青流云`)
  const trY = 184 + jitter(34);
  const trX = 808 + jitter(26);
  const trMistTailD =
    `M ${fmtNum(trX - 96)} ${fmtNum(trY + 110)} C ${fmtNum(trX - 134 - jitter(16))} ${fmtNum(trY + 112)}, ${fmtNum(trX - 170 - jitter(22))} ${fmtNum(trY + 124)}, ${fmtNum(trX - 196 - jitter(24))} ${fmtNum(trY + 140)} ` +
    `C ${fmtNum(trX - 164)} ${fmtNum(trY + 132)}, ${fmtNum(trX - 130)} ${fmtNum(trY + 132)}, ${fmtNum(trX - 96)} ${fmtNum(trY + 134)} Z`;
  const trCloudD =
    `M ${fmtNum(xR)} ${fmtNum(trY)} ` +
    `L ${fmtNum(trX)} ${fmtNum(trY)} ` +
    `C ${fmtNum(trX - 60)} ${fmtNum(trY)}, ${fmtNum(trX - 98)} ${fmtNum(trY + 52)}, ${fmtNum(trX - 98)} ${fmtNum(trY + 134)} ` +
    `L 838 ${fmtNum(trY + 134)} ` +
    `A 13 13 0 0 0 838 ${fmtNum(trY + 108)} ` +
    `L ${fmtNum(trX - 22)} ${fmtNum(trY + 108)} ` +
    `A 12 12 0 0 1 ${fmtNum(trX - 22)} ${fmtNum(trY + 84)} ` +
    `L ${fmtNum(xR)} ${fmtNum(trY + 84)} Z`;
  parts.push(
    `<path d="${trMistTailD}" fill="#E7E2D6" fill-opacity="0.82"/>`,
    `<path d="${trCloudD}" fill="url(#${idPfx}bg-cloud-tr)"/>`
  );

  // 3. Mid-left flat-top Song river-mist cloud bank with Ruyi return hook (`平远汀渚云头`)
  const mlY = 682 + jitter(36);
  const mlX = 142 + jitter(24);
  const mlTailD =
    `M ${fmtNum(mlX + 100)} ${fmtNum(mlY + 104)} C ${fmtNum(mlX + 146 + jitter(18))} ${fmtNum(mlY + 106)}, ${fmtNum(mlX + 194 + jitter(24))} ${fmtNum(mlY + 120)}, ${fmtNum(mlX + 228 + jitter(26))} ${fmtNum(mlY + 140)} ` +
    `C ${fmtNum(mlX + 190)} ${fmtNum(mlY + 130)}, ${fmtNum(mlX + 144)} ${fmtNum(mlY + 130)}, ${fmtNum(mlX + 100)} ${fmtNum(mlY + 132)} Z`;
  const mlCloudD =
    `M ${fmtNum(xL)} ${fmtNum(mlY)} ` +
    `L ${fmtNum(mlX)} ${fmtNum(mlY)} ` +
    `C ${fmtNum(mlX + 60)} ${fmtNum(mlY)}, ${fmtNum(mlX + 102)} ${fmtNum(mlY + 52)}, ${fmtNum(mlX + 102)} ${fmtNum(mlY + 132)} ` +
    `L 94 ${fmtNum(mlY + 132)} ` +
    `A 13 13 0 0 1 94 ${fmtNum(mlY + 106)} ` +
    `L ${fmtNum(mlX + 12)} ${fmtNum(mlY + 106)} ` +
    `A 12 12 0 0 0 ${fmtNum(mlX + 12)} ${fmtNum(mlY + 82)} ` +
    `L ${fmtNum(xL)} ${fmtNum(mlY + 82)} Z`;
  parts.push(
    `<path d="${mlTailD}" fill="#E7E2D6" fill-opacity="0.86"/>`,
    `<path d="${mlCloudD}" fill="url(#${idPfx}bg-cloud-ml)"/>`
  );

  // 4. Bottom Song Scroll Layered Foothills — flush with `y = 1134` colophon rule,
  // with misty-base fade (`烟岚淡隐山脚`) and zero artificial white pill cutout!
  const yColophon = 1134.0;
  const safeJadeTopY = Math.min(1096, Math.max(dirBottomY + 18, 1068 + jitter(22)));
  const safeOchreTopY = Math.min(1068, Math.max(dirBottomY + 12, 1004 + jitter(26)));
  const farPeakY = Math.max(dirBottomY + 14, safeJadeTopY - 18 + jitter(14));
  const farShiftX = jitter(44);
  const jadeShiftX = jitter(48);
  const ochreShiftX = jitter(36);

  // 4a. Warm sand distant ridge
  parts.push(
    `<path d="M ${fmtNum(484 + farShiftX)} ${fmtNum(yColophon)} ` +
      `C ${fmtNum(548 + farShiftX)} ${fmtNum(farPeakY)}, ${fmtNum(684 + farShiftX)} ${fmtNum(farPeakY)}, ${fmtNum(752 + farShiftX)} ${fmtNum(yColophon)} Z" fill="url(#${idPfx}bg-far-sand)"/>`
  );

  // 4b. Right warm terracotta-ochre hill (`浅赭石远丘`)
  parts.push(
    `<path d="M ${fmtNum(686 + ochreShiftX)} ${fmtNum(yColophon)} ` +
      `C ${fmtNum(724 + ochreShiftX)} ${fmtNum(safeOchreTopY + 32)}, ${fmtNum(804 + ochreShiftX * 0.5)} ${fmtNum(safeOchreTopY - 6)}, ${fmtNum(xR)} ${fmtNum(safeOchreTopY)} ` +
      `L ${fmtNum(xR)} ${fmtNum(yColophon)} Z" fill="url(#${idPfx}bg-ochre)"/>`
  );

  // 4c. Central pine-jade mountain (`松青主峰`, softly fading into mist at y=1134)
  parts.push(
    `<path d="M ${fmtNum(368 + jadeShiftX)} ${fmtNum(yColophon)} ` +
      `C ${fmtNum(422 + jadeShiftX)} ${fmtNum(safeJadeTopY - 4)}, ${fmtNum(584 + jadeShiftX)} ${fmtNum(safeJadeTopY - 4)}, ${fmtNum(646 + jadeShiftX)} ${fmtNum(yColophon)} Z" fill="url(#${idPfx}bg-jade)"/>`
  );

  // 4d. Gentle pale-celadon foreground slope sweeping smoothly across the lower-left footer
  const lfTopY = Math.min(1108, Math.max(dirBottomY + 28, 1086 + jitter(16)));
  const lfReachX = 452 + jitter(40);
  parts.push(
    `<path d="M ${fmtNum(xL)} ${fmtNum(lfTopY + 28)} ` +
      `C 64 ${fmtNum(lfTopY - 6)}, 196 ${fmtNum(lfTopY - 4)}, ${fmtNum(292 + jitter(24))} ${fmtNum(lfTopY + 34)} ` +
      `C ${fmtNum(356 + jitter(24))} ${fmtNum(lfTopY + 60)}, ${fmtNum(lfReachX - 44)} ${fmtNum(yB - 24)}, ${fmtNum(lfReachX)} ${fmtNum(yB)} ` +
      `L ${fmtNum(xL)} ${fmtNum(yB)} Z" fill="url(#${idPfx}bg-slope)"/>`
  );

  return { defs, markup: `<g>${parts.join('')}</g>` };
}

function visualBaseUnits(str: string): number {
  const s = str.replace(COMBINING_RE, '');
  const cjkCount = (s.match(CJK_RE) || []).length;
  const otherCount = Math.max(0, splitGraphemes(s).length - cjkCount);
  return cjkCount * 1.04 + otherCount * 0.58;
}

function isBoundaryBreakMark(rawMark: string): boolean {
  const m = resolvePosterText(rawMark);
  if (!m) return false;
  return (
    /^(H-|L-|H-L%|L-L%|L-H%|H-H%|%[HL]|B[1-4])(\s*\/\s*B[1-4])?$/i.test(m) ||
    /\/\s*B[1-4]$/i.test(m)
  );
}

interface FanSlice {
  t0: number;
  t1: number;
  dur: number;
  anyText: boolean;
  isEdgeSilence: boolean;
  isLongSilence: boolean;
  weight: number;
}

interface FanCadenceSpan {
  a: number;
  b: number;
  tierIdx: number;
  activeOrder: number;
  isEmpty: boolean;
}

interface FanScaleMap {
  xmin: number;
  xmax: number;
  totalDur: number;
  slices: FanSlice[];
  cleanKnots: number[];
  knotInnerDeg: number[];
  knotOuterDeg: number[];
  timeToInnerDeg: (t: number) => number;
  timeToOuterDeg: (t: number) => number;
  primaryRibTimes: number[];
  longSilences: FanSlice[];
  cadenceSpans: FanCadenceSpan[];
}

function buildFanDualScaleMap(
  intervalTiers: Tier[],
  tMin: number,
  tMax: number,
  tierPreferRoman: boolean[],
  tierStripSpeaker: boolean[]
): FanScaleMap {
  const totalDur = Math.max(0.001, tMax - tMin);
  const { degStart, degEnd, rBridgeOut, rLeafOut } = FAN;
  const spanDeg = degEnd - degStart;
  const spanRad = degToRad(spanDeg);

  const nonVadTiers = intervalTiers.filter((t) => !isAuxiliaryVadTier(t));
  const speechCheckTiers = nonVadTiers.length > 0 ? nonVadTiers : intervalTiers;

  const timeSet = new Set<number>([tMin, tMax]);
  for (const tier of intervalTiers) {
    for (const iv of tier.intervals) {
      if (iv.xmax <= tMin + 1e-7 || iv.xmin >= tMax - 1e-7) continue;
      const a = Math.max(tMin, Math.min(tMax, iv.xmin));
      const b = Math.max(tMin, Math.min(tMax, iv.xmax));
      timeSet.add(Number(a.toFixed(6)));
      timeSet.add(Number(b.toFixed(6)));
    }
  }

  const knots = Array.from(timeSet).sort((a, b) => a - b);
  const cleanKnots: number[] = [knots[0]];
  for (let i = 1; i < knots.length; i++) {
    if (knots[i] - cleanKnots[cleanKnots.length - 1] > 0.0005) {
      cleanKnots.push(knots[i]);
    }
  }
  if (cleanKnots.length < 2) cleanKnots.push(tMax);
  else cleanKnots[cleanKnots.length - 1] = tMax;

  const sliceCount = Math.max(1, cleanKnots.length - 1);
  const slices: FanSlice[] = [];
  for (let i = 0; i < sliceCount; i++) {
    const t0 = cleanKnots[i];
    const t1 = cleanKnots[i + 1];
    const dur = Math.max(0.0001, t1 - t0);
    const tMid = 0.5 * (t0 + t1);
    let anyText = false;
    for (const tier of speechCheckTiers) {
      if (tier.intervals.some((iv) => iv.xmin <= tMid && tMid <= iv.xmax && !isSilentOrPauseToken(iv.text))) {
        anyText = true;
        break;
      }
    }
    const isEdgeSilence = !anyText && (i === 0 || i === sliceCount - 1);
    const isLongSilence = !anyText && dur >= 0.42;
    slices.push({ t0, t1, dur, anyText, isEdgeSilence, isLongSilence, weight: 0 });
  }

  const activeDurSum = slices.reduce((acc, s) => acc + (s.anyText ? s.dur : 0), 0) || totalDur;
  for (const s of slices) {
    if (!s.anyText) {
      if (s.isEdgeSilence) {
        s.weight = Math.min(0.006, (s.dur / totalDur) * 0.14);
      } else if (s.isLongSilence) {
        s.weight = totalDur > 12 ? 0.014 : 0.022;
      } else {
        s.weight = Math.max(0.006, Math.min(0.015, (s.dur / totalDur) * 0.4));
      }
    } else {
      s.weight = Math.pow(s.dur / activeDurSum, 0.7);
    }
  }

  // Four-pass minimum fan-cell arc width solver (aware of 2-line wrapping on tall rings!)
  const nTiers = Math.max(1, intervalTiers.length);
  const leafThick = rLeafOut - rBridgeOut;
  for (let pass = 0; pass < 4; pass++) {
    const wTotal = slices.reduce((a, b) => a + b.weight, 0) || 1;
    for (const s of slices) s.weight /= wTotal;

    for (let ti = intervalTiers.length - 1; ti >= 0; ti--) {
      const tier = intervalTiers[ti];
      const rIn = rBridgeOut + (ti / nTiers) * leafThick;
      const rOut = rBridgeOut + ((ti + 1) / nTiers) * leafThick;
      const rMid = 0.5 * (rIn + rOut);
      const rThick = rOut - rIn;
      const canWrapTwoLines = rThick >= 29.0;
      const fontSize = nTiers >= 5 ? (ti === 0 ? 12.2 : ti === 1 ? 12.8 : ti === 2 ? 10.8 : 11.8) : 13.0;

      for (const iv of tier.intervals) {
        const txt = formatPosterCellText(iv.text, {
          preferRomanPart: tierPreferRoman[ti],
          stripSpeakerTag: tierStripSpeaker[ti]
        });
        if (!txt) continue;
        const a = Math.max(tMin, iv.xmin);
        const b = Math.min(tMax, iv.xmax);
        if (b <= a + 1e-5) continue;
        const covered = slices.filter((s) => s.t1 > a + 1e-5 && s.t0 < b - 1e-5);
        if (!covered.length) continue;

        const units = visualBaseUnits(txt);
        // When a ring is tall enough for 2 concentric arc lines, long phrases need ~56% single-line width!
        const lineFactor = canWrapTwoLines && units > 5.2 ? 0.56 : 0.94;
        const neededPx =
          units <= 3.0
            ? Math.max(24.0, units * fontSize + 14)
            : Math.min(rMid * spanRad * 0.72, units * fontSize * lineFactor + 20);
        const minShare = neededPx / (rMid * spanRad);
        const curShare = covered.reduce((acc, s) => acc + s.weight, 0);
        if (curShare < minShare && curShare > 0) {
          const deficit = minShare - curShare;
          const activeCov = covered.filter((s) => s.anyText);
          const targets = activeCov.length > 0 ? activeCov : covered;
          const tSum = targets.reduce((acc, s) => acc + s.weight, 0) || targets.length;
          for (const s of targets) {
            s.weight += deficit * (s.weight / tSum);
          }
        }
      }
    }
  }

  const finalW = slices.reduce((a, b) => a + b.weight, 0) || 1;
  const knotOuterDeg: number[] = [degStart];
  let acc = 0;
  for (const s of slices) {
    acc += s.weight / finalW;
    knotOuterDeg.push(degStart + acc * spanDeg);
  }
  knotOuterDeg[knotOuterDeg.length - 1] = degEnd;
  const knotInnerDeg = cleanKnots.map((t) => degStart + ((t - tMin) / totalDur) * spanDeg);

  const timeToInnerDeg = (t: number): number => {
    const tc = Math.max(tMin, Math.min(tMax, t));
    return degStart + ((tc - tMin) / totalDur) * spanDeg;
  };

  const timeToOuterDeg = (t: number): number => {
    if (t <= cleanKnots[0]) return knotOuterDeg[0];
    if (t >= cleanKnots[cleanKnots.length - 1]) return knotOuterDeg[knotOuterDeg.length - 1];
    let lo = 0;
    let hi = cleanKnots.length - 2;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (t < cleanKnots[mid]) hi = mid - 1;
      else if (t > cleanKnots[mid + 1]) lo = mid + 1;
      else {
        const span = cleanKnots[mid + 1] - cleanKnots[mid] || 1e-6;
        const frac = (t - cleanKnots[mid]) / span;
        return knotOuterDeg[mid] + frac * (knotOuterDeg[mid + 1] - knotOuterDeg[mid]);
      }
    }
    return knotOuterDeg[Math.min(lo, knotOuterDeg.length - 1)];
  };

  // Primary bamboo ribs aligned to word/speaker tier boundaries
  const ribTimesSet = new Set<number>([tMin, tMax]);
  const primaryTier = intervalTiers.length >= 2 ? intervalTiers[1] : intervalTiers[0];
  if (primaryTier) {
    for (const iv of primaryTier.intervals) {
      if (iv.xmax <= tMin + 1e-7 || iv.xmin >= tMax - 1e-7) continue;
      ribTimesSet.add(Number(Math.max(tMin, Math.min(tMax, iv.xmin)).toFixed(6)));
      ribTimesSet.add(Number(Math.max(tMin, Math.min(tMax, iv.xmax)).toFixed(6)));
    }
  }
  if (intervalTiers.length >= 2) {
    for (const iv of intervalTiers[0].intervals) {
      if (iv.xmax <= tMin + 1e-7 || iv.xmin >= tMax - 1e-7) continue;
      ribTimesSet.add(Number(Math.max(tMin, Math.min(tMax, iv.xmin)).toFixed(6)));
      ribTimesSet.add(Number(Math.max(tMin, Math.min(tMax, iv.xmax)).toFixed(6)));
    }
  }
  if (ribTimesSet.size <= 2) {
    for (let k = 1; k < 10; k++) {
      ribTimesSet.add(tMin + (k / 10) * totalDur);
    }
  }

  const primaryRibTimes = Array.from(ribTimesSet)
    .filter((t) => t >= tMin && t <= tMax)
    .sort((a, b) => a - b);

  // Cap bamboo rib density gracefully so 28s monologues never turn into a solid brown comb
  const minRibGapDeg = totalDur > 15 ? 4.4 : 3.0;
  const filteredRibTimes: number[] = [primaryRibTimes[0]];
  for (let i = 1; i < primaryRibTimes.length - 1; i++) {
    const t = primaryRibTimes[i];
    const prev = filteredRibTimes[filteredRibTimes.length - 1];
    if (
      Math.abs(timeToOuterDeg(t) - timeToOuterDeg(prev)) >= minRibGapDeg &&
      Math.abs(timeToOuterDeg(tMax) - timeToOuterDeg(t)) >= 1.8
    ) {
      filteredRibTimes.push(t);
    }
  }
  filteredRibTimes.push(tMax);

  // Build 1:1 true-duration cadence spans for inner rim + subtle silk warp bridge ribbons
  const cadenceSpans: FanCadenceSpan[] = [];
  if (intervalTiers.length > 0) {
    const r0NonSil = intervalTiers[0].intervals.filter(
      (iv) => iv.xmax > tMin + 1e-7 && iv.xmin < tMax - 1e-7 && !isSilentOrPauseToken(iv.text)
    );
    const isUmbrella = intervalTiers.length >= 3 && r0NonSil.length <= 2;

    if (isUmbrella || intervalTiers.length === 1) {
      const refIdx = isUmbrella ? 1 : 0;
      const refTier = intervalTiers[refIdx];
      let order = 0;
      for (const iv of refTier.intervals) {
        const a = Math.max(tMin, iv.xmin);
        const b = Math.min(tMax, iv.xmax);
        if (b <= a + 1e-7) continue;
        const isEmpty = isSilentOrPauseToken(iv.text);
        cadenceSpans.push({
          a,
          b,
          tierIdx: refIdx,
          activeOrder: isEmpty ? -1 : order++,
          isEmpty
        });
      }
    } else {
      const candCount = Math.min(2, intervalTiers.length);
      const rawSpans: Array<{ a: number; b: number; tierIdx: number; ivIdx: number; isEmpty: boolean }> = [];
      for (const s of slices) {
        const mid = 0.5 * (s.t0 + s.t1);
        let chosenTier = -1;
        let chosenIv = -1;
        for (let k = 0; k < candCount; k++) {
          const ivIdx = intervalTiers[k].intervals.findIndex(
            (iv) => iv.xmin - 1e-6 <= mid && mid <= iv.xmax + 1e-6 && !isSilentOrPauseToken(iv.text)
          );
          if (ivIdx >= 0) {
            chosenTier = k;
            chosenIv = ivIdx;
            break;
          }
        }
        const isEmpty = chosenTier < 0;
        const prev = rawSpans[rawSpans.length - 1];
        if (
          prev &&
          prev.isEmpty === isEmpty &&
          prev.tierIdx === chosenTier &&
          prev.ivIdx === chosenIv &&
          Math.abs(prev.b - s.t0) <= 1e-5
        ) {
          prev.b = s.t1;
        } else {
          rawSpans.push({ a: s.t0, b: s.t1, tierIdx: chosenTier, ivIdx: chosenIv, isEmpty });
        }
      }
      let order = 0;
      for (const sp of rawSpans) {
        cadenceSpans.push({
          a: sp.a,
          b: sp.b,
          tierIdx: sp.tierIdx,
          activeOrder: sp.isEmpty ? -1 : order++,
          isEmpty: sp.isEmpty
        });
      }
    }
  }

  const longSilences = slices.filter((s) => s.isLongSilence && !s.isEdgeSilence);

  return {
    xmin: tMin,
    xmax: tMax,
    totalDur,
    slices,
    cleanKnots,
    knotInnerDeg,
    knotOuterDeg,
    timeToInnerDeg,
    timeToOuterDeg,
    primaryRibTimes: filteredRibTimes,
    longSilences,
    cadenceSpans
  };
}

function splitBalancedTwoArcLines(text: string, fontCss: string): [string, string] {
  const gs = splitGraphemes(text);
  if (gs.length <= 2) return [text, ''];
  const fullW = measurePx(text, fontCss);
  const halfW = fullW * 0.5;
  let bestIdx = Math.ceil(gs.length * 0.5);
  let bestScore = Infinity;

  for (let i = 1; i < gs.length; i++) {
    const l1 = gs.slice(0, i).join('').trim();
    const l2 = gs.slice(i).join('').trim();
    if (!l1 || !l2) continue;
    const w1 = measurePx(l1, fontCss);
    const w2 = measurePx(l2, fontCss);
    const prev = gs[i - 1];
    const next = gs[i];
    const hasSpaces = text.includes(' ');
    const punctBonus = /[，。！？、；：,?!)\s]/.test(prev) ? -28 : 0;
    const toneOrModPenalty = /[ʰ-˿̀-ͯ]/.test(next) ? 160 : 0;
    const midTokenPenalty =
      (hasSpaces && prev.trim() !== '' && next.trim() !== '' ? 85 : 0) +
      (/[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next) ? 45 : 0);
    const midWordPenalty = toneOrModPenalty + midTokenPenalty;
    const orphanPenalty = splitGraphemes(l2).length <= 1 ? 28 : 0;
    const score = Math.abs(w1 - halfW) + Math.abs(w2 - halfW) * 0.9 + punctBonus + midWordPenalty + orphanPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return [gs.slice(0, bestIdx).join('').trim(), gs.slice(bestIdx).join('').trim()];
}

function renderSingleArcLineSvg(opts: {
  cx: number;
  cy: number;
  rLine: number;
  degMid: number;
  text: string;
  effSize: number;
  fontWeight: string;
  fontFamily: string;
  fill: string;
  letterSpacing: number;
}): string {
  const { cx, cy, rLine, degMid, text, effSize, fontWeight, fontFamily, fill, letterSpacing } = opts;
  if (!text) return '';
  const FULLWIDTH_PUNC_RE = /^[，。、！？；：]$/;
  const gs = splitGraphemes(text);
  const widths = gs.map((g) => {
    const gFont = IPA_CHAR_RE.test(g) ? POSTER_IPA_STACK : fontFamily;
    const effCss = `${fontWeight} ${effSize.toFixed(1)}px ${gFont}`;
    if (g.trim() === '') return Math.max(effSize * 0.22, measurePx(' ', effCss));
    const measured = Math.max(effSize * 0.15, measurePx(g, effCss));
    return FULLWIDTH_PUNC_RE.test(g) ? measured * 0.72 : measured;
  });
  const totalW = widths.reduce((a, b) => a + b, 0) + Math.max(0, gs.length - 1) * letterSpacing;

  let cursor = 0;
  const out: string[] = [];
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    const gw = widths[i];
    const cxLocal = cursor + gw * 0.5;
    cursor += gw + letterSpacing;
    if (!g.trim()) continue;
    const s = cxLocal - totalW * 0.5;
    const dDeg = ((s / rLine) * 180) / Math.PI;
    const angDeg = degMid + dDeg;
    const rotDeg = angDeg + 90;
    const [px, py] = polarXY(cx, cy, rLine, angDeg);
    const gFont = IPA_CHAR_RE.test(g) ? POSTER_IPA_STACK : fontFamily;
    out.push(
      `<text x="0" y="0" transform="translate(${fmtNum(px)} ${fmtNum(py)}) rotate(${fmtNum(rotDeg)})" font-family="${escapeXml(gFont)}" font-size="${fmtNum(effSize)}" font-weight="${fontWeight}" fill="${fill}" text-anchor="middle" dominant-baseline="central">${escapeXml(g)}</text>`
    );
  }
  return out.join('');
}

/**
 * Zero-<textPath> curved arc text placement along the upper fan arch (`-128°..+7°`),
 * now with **2-line concentric arc wrapping** when `rThick >= 28 pt` so full dialogue turns
 * (`外卖到楼下啦！` / `你要不要顺便拿一下快递？`) never suffer premature `…` truncation!
 */
function renderFanCurvedArcTextSvg(opts: {
  cx: number;
  cy: number;
  rMid: number;
  rThick: number;
  deg1: number;
  deg2: number;
  text: string;
  fontSize: number;
  fontWeight: string;
  fontFamily: string;
  fill: string;
  letterSpacing: number;
}): string {
  const { cx, cy, rMid, rThick, deg1, deg2, text, fontSize, fontWeight, fontFamily, fill, letterSpacing } = opts;
  if (!text) return '';
  const dSpan = deg2 - deg1;
  const padDeg = Math.min(1.2, dSpan * 0.08);
  const availArc = rMid * degToRad(Math.max(0, dSpan - 2 * padDeg)) - 6;
  if (availArc < 5.0) return '';
  const degMid = 0.5 * (deg1 + deg2);

  let effSize = Math.min(fontSize, rThick * 0.68);
  const baseCss = `${fontWeight} ${effSize.toFixed(1)}px ${fontFamily}`;
  const gsInit = splitGraphemes(text);
  const rawW = measurePx(text, baseCss) + Math.max(0, gsInit.length - 1) * letterSpacing;

  // Check if 2-line concentric arc wrapping yields cleaner, larger, untruncated calligraphy
  const isShortParenTag = /^\([^()]{1,4}\)$/.test(text.trim());
  if (!isShortParenTag && rawW > availArc * 1.28 && rThick >= 28.0 && gsInit.length >= 5 && availArc >= 20.0) {
    let twoFs = Math.min(fontSize * 0.92, (rThick - 7.0) * 0.41);
    twoFs = Math.max(7.4, twoFs);
    const twoCss = `${fontWeight} ${twoFs.toFixed(1)}px ${fontFamily}`;
    const [rawL1, rawL2] = splitBalancedTwoArcLines(text, twoCss);
    if (rawL1 && rawL2) {
      const w1 = measurePx(rawL1, twoCss) * 1.04 + Math.max(0, splitGraphemes(rawL1).length - 1) * (letterSpacing * 0.5);
      const w2 = measurePx(rawL2, twoCss) * 1.04 + Math.max(0, splitGraphemes(rawL2).length - 1) * (letterSpacing * 0.5);
      const maxLineW = Math.max(w1, w2);
      if (maxLineW > availArc) {
        const scale = availArc / maxLineW;
        twoFs = Math.max(6.8, twoFs * Math.max(0.58, scale));
      }
      const finalTwoCss = `${fontWeight} ${twoFs.toFixed(1)}px ${fontFamily}`;
      const l1 = truncateByGraphemes(rawL1, availArc + 2, finalTwoCss);
      const l2 = truncateByGraphemes(rawL2, availArc + 2, finalTwoCss);
      const lineGap = Math.min(rThick * 0.42, twoFs * 1.28);
      return (
        renderSingleArcLineSvg({
          cx,
          cy,
          rLine: rMid + lineGap * 0.5,
          degMid,
          text: l1,
          effSize: twoFs,
          fontWeight,
          fontFamily,
          fill,
          letterSpacing: letterSpacing * 0.6
        }) +
        renderSingleArcLineSvg({
          cx,
          cy,
          rLine: rMid - lineGap * 0.5,
          degMid,
          text: l2,
          effSize: twoFs,
          fontWeight,
          fontFamily,
          fill,
          letterSpacing: letterSpacing * 0.6
        })
      );
    }
  }

  let display = text;
  if (rawW > availArc && rawW > 0) {
    const ratio = availArc / rawW;
    if (ratio >= 0.60) {
      effSize = Math.max(7.2, effSize * ratio);
    } else {
      if (availArc < 7.5) return '';
      effSize = Math.max(7.2, effSize * 0.64);
      display = truncateByGraphemes(text, availArc, `${fontWeight} ${effSize.toFixed(1)}px ${fontFamily}`);
    }
  }

  return renderSingleArcLineSvg({
    cx,
    cy,
    rLine: rMid,
    degMid,
    text: display,
    effSize,
    fontWeight,
    fontFamily,
    fill,
    letterSpacing
  });
}

/**
 * Sculpted Song/Ming bamboo outer master guard rib (`大骨`) with tapered shaft,
 * rounded handle extension behind the pivot, and sunlit bevel highlight.
 */
function renderBambooGuardRibSvg(opts: {
  cx: number;
  cy: number;
  deg: number;
  rHead: number;
  rSpecIn: number;
  rRimOut: number;
  sideSign: 1 | -1;
  gradId: string;
}): string {
  const { cx, cy, deg, rHead, rSpecIn, rRimOut, sideSign, gradId } = opts;
  const rad = degToRad(deg);
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const nx = -uy * sideSign;
  const ny = ux * sideSign;

  const pt = (along: number, across: number): [number, number] => [
    cx + along * ux + across * nx,
    cy + along * uy + across * ny
  ];

  const tailA = pt(-rHead * 0.92, 2.2);
  const tailTip = pt(-rHead * 1.04, 0.0);
  const tailB = pt(-rHead * 0.92, -2.2);
  const pivOut = pt(0, 3.0);
  const pivIn = pt(0, -2.6);
  const waistOut = pt(rSpecIn - 2, 3.4);
  const waistIn = pt(rSpecIn - 2, -1.6);
  const leafStartOut = pt(rSpecIn + 5, 2.8);
  const leafStartIn = pt(rSpecIn + 5, -0.7);
  const tipOut = pt(rRimOut + 1.2, 2.1);
  const tipIn = pt(rRimOut + 1.2, -0.5);

  const d =
    `M ${fmtNum(tailTip[0])} ${fmtNum(tailTip[1])} ` +
    `Q ${fmtNum(tailA[0])} ${fmtNum(tailA[1])} ${fmtNum(pivOut[0])} ${fmtNum(pivOut[1])} ` +
    `L ${fmtNum(waistOut[0])} ${fmtNum(waistOut[1])} ` +
    `L ${fmtNum(leafStartOut[0])} ${fmtNum(leafStartOut[1])} ` +
    `L ${fmtNum(tipOut[0])} ${fmtNum(tipOut[1])} ` +
    `L ${fmtNum(tipIn[0])} ${fmtNum(tipIn[1])} ` +
    `L ${fmtNum(leafStartIn[0])} ${fmtNum(leafStartIn[1])} ` +
    `L ${fmtNum(waistIn[0])} ${fmtNum(waistIn[1])} ` +
    `L ${fmtNum(pivIn[0])} ${fmtNum(pivIn[1])} ` +
    `Q ${fmtNum(tailB[0])} ${fmtNum(tailB[1])} ${fmtNum(tailTip[0])} ${fmtNum(tailTip[1])} Z`;

  const hi0 = pt(-rHead * 0.72, 0.7);
  const hi1 = pt(rSpecIn - 3, 1.3);
  const hi2 = pt(rRimOut - 2, 0.9);

  return (
    `<path d="${d}" fill="url(#${gradId})" stroke="${PAL.bambooDeep}" stroke-width="0.58" stroke-linejoin="round"/>` +
    `<polyline points="${fmtNum(hi0[0])},${fmtNum(hi0[1])} ${fmtNum(hi1[0])},${fmtNum(hi1[1])} ${fmtNum(hi2[0])},${fmtNum(hi2[1])}" fill="none" stroke="rgba(255,250,238,0.46)" stroke-width="0.65" stroke-linecap="round"/>`
  );
}

function solveFanPointAngles(
  sortedPoints: Array<{ number: number; mark: string }>,
  scaleMap: FanScaleMap
): Array<{ idx: number; time: number; rawMark: string; mark: string; isBreak: boolean; trueDeg: number; badgeDeg: number }> {
  const { degStart, degEnd, rBadge } = FAN;
  const totalDeg = degEnd - degStart;
  const items = sortedPoints.map((pt, idx) => {
    const trueDeg = scaleMap.timeToOuterDeg(pt.number);
    return {
      idx,
      time: pt.number,
      rawMark: pt.mark,
      mark: resolvePosterText(pt.mark) || `P${idx + 1}`,
      isBreak: isBoundaryBreakMark(pt.mark),
      trueDeg,
      badgeDeg: Math.max(degStart + 1.8, Math.min(degEnd - 1.8, trueDeg))
    };
  });

  if (items.length >= 2) {
    const badgeR = items.length <= 16 ? 7.8 : 6.6;
    const geomMinSep = (((2 * badgeR + 5.2) / rBadge) * 180) / Math.PI;
    const minSep = Math.max(2.1, Math.min(geomMinSep, (totalDeg - 4.0) / Math.max(1, items.length * 1.05)));
    const loClamp = degStart + 1.6;
    const hiClamp = degEnd - 1.6;

    for (let iter = 0; iter < 42; iter++) {
      let moved = false;
      for (let i = 0; i < items.length - 1; i++) {
        const gap = items[i + 1].badgeDeg - items[i].badgeDeg;
        if (gap < minSep) {
          const push = (minSep - gap) * 0.52;
          items[i].badgeDeg = Math.max(loClamp, items[i].badgeDeg - push);
          items[i + 1].badgeDeg = Math.min(hiClamp, items[i + 1].badgeDeg + push);
          moved = true;
        }
      }
      for (let i = 1; i < items.length; i++) {
        if (items[i].badgeDeg < items[i - 1].badgeDeg + minSep) {
          items[i].badgeDeg = Math.min(hiClamp, items[i - 1].badgeDeg + minSep);
        }
      }
      for (let i = items.length - 2; i >= 0; i--) {
        if (items[i].badgeDeg > items[i + 1].badgeDeg - minSep) {
          items[i].badgeDeg = Math.max(loClamp, items[i + 1].badgeDeg - minSep);
        }
      }
      if (!moved) break;
    }
  }

  return items;
}

export function renderFoldingFanPosterSvg(params: RenderFoldingFanParams): {
  svgMarkup: string;
  widthPt: number;
  heightPt: number;
  trimWidthPt: number;
  trimHeightPt: number;
  bleedPt: number;
  activeIntervalCount: number;
  activePointCount: number;
} {
  const {
    tg,
    tMin,
    tMax,
    config,
    autoCopy,
    specMatrix,
    waveformBins,
    f0Runs,
    hasAudio,
    maxFreq,
    previewMode
  } = params;

  const isEmblem = config.framing === 'emblem_1_1';
  const trimW = 900.0;
  const trimH = isEmblem ? 900.0 : 1200.0;
  const bleed = config.includeBleed ? POSTER_BLEED_PT : 0;
  const widthPt = trimW + 2 * bleed;
  const heightPt = trimH + 2 * bleed;
  const idPfx = previewMode ? 'pv-ff-' : 'ex-ff-';
  const marginX = 56.0;

  const {
    cx,
    cy,
    degStart,
    degEnd,
    rHead,
    rCadenceIn,
    rCadenceOut,
    rSpecIn,
    rSpecOut,
    rBridgeOut,
    rLeafOut,
    rRimOut,
    rBadge
  } = FAN;

  const intervalEntries = config.intervalTierIndices
    .filter((idx) => idx >= 0 && idx < tg.tiers.length && tg.tiers[idx].kind === 'intervalTier')
    .slice(0, 6)
    .map((tierIdx) => ({ tierIdx, tier: tg.tiers[tierIdx] }));
  const intervalTiers = intervalEntries.map((e) => e.tier);

  const pointTier =
    config.pointTierIndex !== null &&
    config.pointTierIndex >= 0 &&
    config.pointTierIndex < tg.tiers.length &&
    tg.tiers[config.pointTierIndex].kind === 'textTier'
      ? tg.tiers[config.pointTierIndex]
      : null;

  const sortedPoints = pointTier
    ? pointTier.points
        .filter((pt) => pt.number >= tMin - 1e-7 && pt.number <= tMax + 1e-7)
        .sort((a, b) => a.number - b.number)
    : [];

  const nTiers = intervalTiers.length;
  const hasParentCjk =
    nTiers >= 2 && intervalTiers[0].intervals.some((iv) => /[\u3400-\u9fff]/.test(iv.text));
  const tierPreferRoman = intervalTiers.map(
    (t, ti) => hasParentCjk && ti >= 1 && /syllable|pinyin|jyutping|音节|拼音|粤拼/i.test(t.name || '')
  );
  const tierStripSpeaker = intervalTiers.map((t) => /speaker|说话人|spk|甲|乙/i.test(t.name || ''));

  const scaleMap = buildFanDualScaleMap(intervalTiers, tMin, tMax, tierPreferRoman, tierStripSpeaker);
  const resolvedPoints = solveFanPointAngles(sortedPoints, scaleMap);

  const ringMeta = intervalTiers.map((tier, ti) => {
    const isIpa = isTierIpaLike(tier);
    const isPinyin = /拼音|pinyin|jyutping|arpabet/i.test(tier.name || '') || tierPreferRoman[ti];
    const style = getFanRingStyle(ti, nTiers, isIpa, isPinyin);
    let maxUnits = 0;
    for (const iv of tier.intervals) {
      if (iv.xmax <= tMin + 1e-7 || iv.xmin >= tMax - 1e-7) continue;
      const t = formatPosterCellText(iv.text, {
        preferRomanPart: tierPreferRoman[ti],
        stripSpeakerTag: tierStripSpeaker[ti]
      });
      if (t) maxUnits = Math.max(maxUnits, visualBaseUnits(t));
    }
    const isPhraseTier = !isPpaShortOnly(isIpa, isPinyin, maxUnits, nTiers);
    return { tier, isIpa, isPinyin, isPhraseTier, style };
  });

  function isPpaShortOnly(isIpa: boolean, isPinyin: boolean, maxUnits: number, totalTiers: number): boolean {
    if (isIpa && maxUnits <= 3.4) return true;
    if (isPinyin && maxUnits <= 3.4) return true;
    return maxUnits <= 3.0 && totalTiers >= 3;
  }

  // Compute bottom directory vertical extent BEFORE rendering background so hills clear all text rows!
  const ySec = 874.0;
  const totalLayers = nTiers + (pointTier ? 1 : 0);
  const tierRowStep = totalLayers >= 7 ? 18.0 : 20.0;
  const minNoteY = totalLayers <= 3 ? ySec + 110.0 : totalLayers === 4 ? ySec + 128.0 : ySec + 152.0;
  const leftZoneBotY = Math.max(minNoteY, ySec + 39.0 + (totalLayers + 0.3) * tierRowStep) + 36.0;

  let rightZoneBotY = ySec + 45.0;
  if (resolvedPoints.length > 0) {
    const shownCnt = Math.min(30, resolvedPoints.length);
    const half = Math.ceil(shownCnt / 2);
    const rStep =
      half <= 5 ? 28.0 : half === 6 ? 25.5 : Math.max(13.8, Math.min(22.5, 190.0 / Math.max(1, half - 1)));
    rightZoneBotY = ySec + 41.0 + Math.max(0, half - 1) * rStep + 12.0;
  } else if (nTiers > 0) {
    // Temporal index fallback (compact up to 10 items = 5 rows max so Song hills breathe gracefully!)
    let activeItemCnt = 0;
    if (nTiers === 2) {
      for (let k = 0; k < 2; k++) activeItemCnt += countActiveIntervals(intervalTiers[k], tMin, tMax);
    } else {
      activeItemCnt = countActiveIntervals(intervalTiers[Math.min(1, nTiers - 1)], tMin, tMax);
    }
    const half = Math.ceil(Math.min(10, activeItemCnt) / 2);
    const rStep = half <= 4 ? 26.5 : 23.5;
    rightZoneBotY = ySec + 41.0 + Math.max(0, half - 1) * rStep + 12.0;
  }
  const dirBottomY = Math.max(leftZoneBotY, rightZoneBotY);

  // Constrained deterministic Song/Ming scroll painting backdrop driven by config.bgSeed
  const bgSeed = config.bgSeed ?? 202612;
  const landscapeBg =
    config.bgMode === 'transparent'
      ? { defs: '', markup: '' }
      : renderSongScrollBackdropSvg({
          idPfx,
          trimW,
          trimH,
          bleed,
          isEmblem,
          dirBottomY,
          seed: bgSeed
        });

  // --------------------------------------------------------------------------
  // <defs>: Xuan paper vignette, bamboo shading, azurite brocade, jade pivot, spec clip
  // --------------------------------------------------------------------------
  const specClipD = sectorPathD(cx, cy, rSpecIn, rSpecOut, degStart, degEnd);
  const defs = [
    `<radialGradient id="${idPfx}xuan-bg" gradientUnits="userSpaceOnUse" cx="380" cy="390" r="880">`,
    `<stop offset="0%" stop-color="#FCF9F2"/>`,
    `<stop offset="64%" stop-color="${PAL.paper}"/>`,
    `<stop offset="100%" stop-color="${PAL.paperEdge}"/>`,
    `</radialGradient>`,
    `<radialGradient id="${idPfx}leaf-grad" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${rLeafOut}">`,
    `<stop offset="${fmtNum((rSpecIn / rLeafOut) * 100)}%" stop-color="#FAF6EC" stop-opacity="0.96"/>`,
    `<stop offset="${fmtNum(((rSpecIn + 0.42 * (rLeafOut - rSpecIn)) / rLeafOut) * 100)}%" stop-color="#FDFBF5" stop-opacity="0.98"/>`,
    `<stop offset="100%" stop-color="#F7F2E6" stop-opacity="0.99"/>`,
    `</radialGradient>`,
    `<radialGradient id="${idPfx}mist-base" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${rSpecIn + 22}">`,
    `<stop offset="${fmtNum((rSpecIn / (rSpecIn + 22)) * 100)}%" stop-color="#366E72" stop-opacity="0.14"/>`,
    `<stop offset="100%" stop-color="#366E72" stop-opacity="0"/>`,
    `</radialGradient>`,
    `<linearGradient id="${idPfx}brocade-grad" gradientUnits="userSpaceOnUse" x1="${cx - 320}" y1="${cy - 340}" x2="${cx + 420}" y2="${cy + 60}">`,
    `<stop offset="0%" stop-color="#1D4B51"/>`,
    `<stop offset="50%" stop-color="${PAL.jadeRim}"/>`,
    `<stop offset="100%" stop-color="#194349"/>`,
    `</linearGradient>`,
    `<linearGradient id="${idPfx}bamboo-guard" x1="0%" y1="100%" x2="100%" y2="0%">`,
    `<stop offset="0%" stop-color="#735A3A"/>`,
    `<stop offset="46%" stop-color="#A7885C"/>`,
    `<stop offset="78%" stop-color="#C9B28C"/>`,
    `<stop offset="100%" stop-color="#9A7E56"/>`,
    `</linearGradient>`,
    `<radialGradient id="${idPfx}bamboo-head" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy + 14}" r="${rHead + 8}">`,
    `<stop offset="0%" stop-color="#E0CCA9"/>`,
    `<stop offset="62%" stop-color="#BA9D72"/>`,
    `<stop offset="100%" stop-color="#8B6F4B"/>`,
    `</radialGradient>`,
    `<radialGradient id="${idPfx}pivot-bezel" cx="35%" cy="30%" r="70%">`,
    `<stop offset="0%" stop-color="#C6A678"/>`,
    `<stop offset="55%" stop-color="#856945"/>`,
    `<stop offset="100%" stop-color="#523E26"/>`,
    `</radialGradient>`,
    `<radialGradient id="${idPfx}pivot-jade" cx="35%" cy="32%" r="70%">`,
    `<stop offset="0%" stop-color="#609B9C"/>`,
    `<stop offset="58%" stop-color="${PAL.jadeRim}"/>`,
    `<stop offset="100%" stop-color="#15373B"/>`,
    `</radialGradient>`,
    `<clipPath id="${idPfx}spec-clip"><path d="${specClipD}"/></clipPath>`,
    `<pattern id="${idPfx}xuan-tooth" width="14" height="14" patternUnits="userSpaceOnUse">` +
    `<circle cx="2.8" cy="3.6" r="0.48" fill="#8C7E68" fill-opacity="0.068"/>` +
    `<circle cx="9.6" cy="10.2" r="0.40" fill="#706452" fill-opacity="0.058"/>` +
    `</pattern>`,
    landscapeBg.defs
  ].join('');

  // --------------------------------------------------------------------------
  // #paper-bg (Xuan silk paper + Constrained Procedural Song/Ming Landscape + Mulberry Fibers)
  // --------------------------------------------------------------------------
  const paperBgGroup =
    config.bgMode === 'transparent'
      ? ''
      : `<g id="paper-bg">` +
        `<rect x="${fmtNum(-bleed)}" y="${fmtNum(-bleed)}" width="${fmtNum(widthPt)}" height="${fmtNum(heightPt)}" fill="url(#${idPfx}xuan-bg)"/>` +
        `<rect x="${fmtNum(-bleed)}" y="${fmtNum(-bleed)}" width="${fmtNum(widthPt)}" height="${fmtNum(heightPt)}" fill="url(#${idPfx}xuan-tooth)"/>` +
        `<g style="mix-blend-mode:multiply">${landscapeBg.markup}</g>` +
        `<path d="${renderXuanPaperFibersPath(trimW, trimH, bleed, bgSeed)}" fill="none" stroke="rgba(160,144,118,0.072)" stroke-width="0.48"/>` +
        `</g>`;

  // --------------------------------------------------------------------------
  // #fan-base (Ambient Shadow, Scalloped Bamboo Head, Opaque Xuan Fan Leaf, Fold Pleats, Inner Time Ticks)
  // --------------------------------------------------------------------------
  const fanBaseParts: string[] = [];

  fanBaseParts.push(
    `<g transform="translate(2.4 4.5)">` +
      `<path d="${sectorPathD(cx, cy, rSpecIn, rRimOut, degStart, degEnd)}" fill="rgba(38,32,22,0.06)"/>` +
      `</g>`
  );

  // Opaque Xuan-silk fan leaf substrate (cleanly shields fan interior from any outer wash)
  fanBaseParts.push(
    `<path d="${sectorPathD(cx, cy, rSpecIn, rLeafOut, degStart, degEnd)}" fill="url(#${idPfx}leaf-grad)"/>`,
    `<path d="${sectorPathD(cx, cy, rSpecIn, rSpecIn + 22, degStart, degEnd)}" fill="url(#${idPfx}mist-base)"/>`
  );

  // Subtle alternating folded-paper pleat highlights along primary bamboo ribs
  const ribs = scaleMap.primaryRibTimes;
  for (let i = 0; i < ribs.length - 1; i++) {
    const d1 = scaleMap.timeToOuterDeg(ribs[i]);
    const d2 = scaleMap.timeToOuterDeg(ribs[i + 1]);
    const pleatFill = i % 2 === 0 ? 'rgba(255,255,252,0.34)' : 'rgba(176,160,132,0.042)';
    const pleatPath = sectorPathD(cx, cy, rBridgeOut, rLeafOut, d1, d2);
    if (pleatPath) fanBaseParts.push(`<path d="${pleatPath}" fill="${pleatFill}"/>`);
  }

  // Carved Scalloped Bamboo Head (`扇头`) behind Pivot
  const headDeg1 = degStart + 180;
  const headDeg2 = degEnd + 180;
  const headRibCount = 11;
  let headWaveD = `M ${cx} ${cy}`;
  for (let i = 0; i <= headRibCount; i++) {
    const dA = headDeg1 + (i / headRibCount) * (headDeg2 - headDeg1);
    const [tx, ty] = polarXY(cx, cy, rHead, dA);
    if (i === 0) {
      headWaveD += ` L ${fmtNum(tx)} ${fmtNum(ty)}`;
    } else {
      const dPrev = headDeg1 + ((i - 0.5) / headRibCount) * (headDeg2 - headDeg1);
      const [mx, my] = polarXY(cx, cy, rHead + 5.2, dPrev);
      headWaveD += ` Q ${fmtNum(mx)} ${fmtNum(my)} ${fmtNum(tx)} ${fmtNum(ty)}`;
    }
  }
  headWaveD += ' Z';

  fanBaseParts.push(
    `<g transform="translate(1.4 2.6)"><path d="${headWaveD}" fill="rgba(42,32,20,0.08)"/></g>`,
    `<path d="${headWaveD}" fill="url(#${idPfx}bamboo-head)" fill-opacity="0.58" stroke="${PAL.bambooDark}" stroke-width="0.95"/>`
  );
  for (let i = 0; i < headRibCount; i++) {
    const dA = headDeg1 + (i / headRibCount) * (headDeg2 - headDeg1);
    const dB = headDeg1 + ((i + 1) / headRibCount) * (headDeg2 - headDeg1);
    if (i % 2 === 0) {
      const [ax, ay] = polarXY(cx, cy, rHead, dA);
      const [bx, by] = polarXY(cx, cy, rHead, dB);
      fanBaseParts.push(
        `<path d="M ${cx} ${cy} L ${fmtNum(ax)} ${fmtNum(ay)} L ${fmtNum(bx)} ${fmtNum(by)} Z" fill="rgba(255,250,238,0.24)"/>`
      );
    }
    if (i > 0) {
      const [tx, ty] = polarXY(cx, cy, rHead, dA);
      fanBaseParts.push(
        `<line x1="${cx}" y1="${cy}" x2="${fmtNum(tx)}" y2="${fmtNum(ty)}" stroke="${PAL.bambooDark}" stroke-width="0.72" opacity="0.58"/>`
      );
    }
  }
  fanBaseParts.push(
    `<path d="${arcPathD(cx, cy, 18.5, headDeg1, headDeg2)}" fill="none" stroke="${PAL.bambooDeep}" stroke-width="0.65" opacity="0.44"/>`
  );

  // 1:1 True-Duration Inner Cadence Arc (`rCadenceIn..rCadenceOut`)
  if (scaleMap.cadenceSpans.length > 0) {
    for (const sp of scaleMap.cadenceSpans) {
      const d0 = scaleMap.timeToInnerDeg(sp.a);
      const d1 = scaleMap.timeToInnerDeg(sp.b);
      if (d1 - d0 <= 0.18) continue;
      let fill: string;
      if (sp.isEmpty) {
        fill = 'rgba(182,169,146,0.28)';
      } else if (nTiers === 2) {
        fill = ringMeta[sp.tierIdx]?.style.cadenceColor || PAL.jadeRim;
      } else {
        fill = sp.activeOrder % 2 === 0 ? PAL.jadeRim : PAL.bambooMid;
      }
      const p = sectorPathD(cx, cy, rCadenceIn, rCadenceOut, d0 + 0.08, d1 - 0.08);
      if (p) fanBaseParts.push(`<path d="${p}" fill="${fill}" opacity="${sp.isEmpty ? '0.62' : '0.88'}"/>`);
    }
  }

  // Inner true-time scale ticks along `rCadenceIn`
  if (!config.pureVisual) {
    const stepSec =
      scaleMap.totalDur <= 2.5
        ? 0.5
        : scaleMap.totalDur <= 6.0
          ? 1.0
          : scaleMap.totalDur <= 14.0
            ? 2.0
            : Math.ceil(scaleMap.totalDur / 6);
    const firstTick = Math.ceil((tMin + stepSec * 0.25) / stepSec) * stepSec;
    const tickFontCss = `500 7.8px ${POSTER_MONO_STACK}`;
    const rTickText = rCadenceIn - 12.2;
    const arcSpanPx = degToRad(degEnd - degStart) * rTickText;
    let lastTickRightPx = 10.0;
    for (let t = firstTick; t < tMax - stepSec * 0.2; t += stepSec) {
      const deg = scaleMap.timeToInnerDeg(t);
      const [x1, y1] = polarXY(cx, cy, rCadenceIn - 4.2, deg);
      const [x2, y2] = polarXY(cx, cy, rCadenceIn, deg);
      const [tx, ty] = polarXY(cx, cy, rTickText, deg);
      const lbl = Math.abs(t - Math.round(t)) < 0.05 ? `${Math.round(t)}s` : `${t.toFixed(1)}s`;
      const lblW = measurePx(lbl, tickFontCss);
      const arcPosPx = degToRad(deg - degStart) * rTickText;
      const boxLeftPx = arcPosPx - lblW * 0.5;
      const boxRightPx = arcPosPx + lblW * 0.5;
      const showTickLabel = boxLeftPx >= lastTickRightPx + 7.0 && boxRightPx <= arcSpanPx - 10.0;
      fanBaseParts.push(
        `<line x1="${fmtNum(x1)}" y1="${fmtNum(y1)}" x2="${fmtNum(x2)}" y2="${fmtNum(y2)}" stroke="#8F7858" stroke-width="0.72" opacity="0.74"/>`
      );
      if (showTickLabel) {
        lastTickRightPx = boxRightPx;
        fanBaseParts.push(
          `<text x="${fmtNum(tx)}" y="${fmtNum(ty)}" text-anchor="middle" dominant-baseline="central" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.8" font-weight="500" fill="#73634D" opacity="0.90">${lbl}</text>`
        );
      }
    }
  }

  // 4-Tick Calibrated Frequency Scale along right guard outer normal (`0k / 1k / mid / max`, matching reference!)
  if (hasAudio && config.showSpectrogram && !config.pureVisual) {
    const rightNormRad = degToRad(degEnd + 90);
    const nx = Math.cos(rightNormRad);
    const ny = Math.sin(rightNormRad);
    const maxK = maxFreq / 1000;
    const fmtKhz = (v: number) => (Math.abs(v - Math.round(v)) < 0.06 ? `${Math.round(v)}k` : `${v.toFixed(1)}k`);
    const freqStops: Array<[number, string]> = [
      [0, '0k'],
      [0.25, fmtKhz(maxK * 0.25)],
      [0.5, fmtKhz(maxK * 0.5)],
      [1, fmtKhz(maxK)]
    ];
    for (const [frac, lbl] of freqStops) {
      const rf = rSpecIn + frac * (rSpecOut - rSpecIn);
      const [ex, ey] = polarXY(cx, cy, rf, degEnd);
      fanBaseParts.push(
        `<line x1="${fmtNum(ex + nx * 3.0)}" y1="${fmtNum(ey + ny * 3.0)}" x2="${fmtNum(ex + nx * 6.4)}" y2="${fmtNum(ey + ny * 6.4)}" stroke="#6A8585" stroke-width="0.68" opacity="0.78"/>`,
        `<text x="${fmtNum(ex + nx * 13.8)}" y="${fmtNum(ey + ny * 13.8)}" text-anchor="middle" dominant-baseline="central" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="6.8" font-weight="500" fill="#64736F" opacity="0.88">${escapeXml(lbl)}</text>`
      );
    }
  }

  // --------------------------------------------------------------------------
  // #acoustic-traces (Mineral Ink-Wash Spectrogram + Mountain Silhouettes + Cinnabar F0 + Silk Warp + Bamboo Ribs)
  // --------------------------------------------------------------------------
  const acousticParts: string[] = [];

  if (hasAudio && config.showSpectrogram && specMatrix) {
    const mistZones = scaleMap.longSilences.map((s) => ({
      u0: (s.t0 - scaleMap.xmin) / scaleMap.totalDur,
      u1: (s.t1 - scaleMap.xmin) / scaleMap.totalDur
    }));
    const fanRaster = renderFanSpectrogramRaster({
      spec: specMatrix,
      waveformBins: config.showWaveform ? waveformBins : null,
      cx,
      cy,
      degStart,
      degEnd,
      rSpecIn,
      rSpecOut,
      mistZones,
      previewMode
    });
    if (fanRaster?.dataUrl) {
      acousticParts.push(
        `<g clip-path="url(#${idPfx}spec-clip)">` +
          `<image x="${fmtNum(fanRaster.xPt)}" y="${fmtNum(fanRaster.yPt)}" width="${fmtNum(fanRaster.widthPt)}" height="${fmtNum(fanRaster.heightPt)}" href="${fanRaster.dataUrl}" preserveAspectRatio="none"/>` +
          `</g>`
      );
    }
  } else {
    for (const frac of [0.25, 0.5, 0.75]) {
      const rGuide = rSpecIn + frac * (rSpecOut - rSpecIn);
      acousticParts.push(
        `<path d="${arcPathD(cx, cy, rGuide, degStart, degEnd)}" fill="none" stroke="#89B1AE" stroke-width="0.55" stroke-dasharray="2.4 3.2" opacity="0.58"/>`
      );
    }
  }

  // Song Ink-Wash Layered Mountain Silhouettes & Ridge Line (from real waveformBins)
  if (hasAudio && config.showWaveform && waveformBins && waveformBins.length >= 4) {
    const envLen = 220;
    const rawEnv = new Float32Array(envLen);
    let peak = 0.05;
    for (let i = 0; i < envLen; i++) {
      const wi = Math.min(waveformBins.length - 1, Math.floor((i / envLen) * waveformBins.length));
      const amp = Math.max(Math.abs(waveformBins[wi][0]), Math.abs(waveformBins[wi][1]));
      rawEnv[i] = amp;
      if (amp > peak) peak = amp;
    }
    const smoothEnv = new Float32Array(envLen);
    const farEnv = new Float32Array(envLen);
    for (let i = 0; i < envLen; i++) {
      let sum = 0;
      let wSum = 0;
      for (let k = -4; k <= 4; k++) {
        const idx = Math.max(0, Math.min(envLen - 1, i + k));
        const w = 5 - Math.abs(k);
        sum += (rawEnv[idx] / peak) * w;
        wSum += w;
      }
      smoothEnv[i] = sum / wSum;
      let fSum = 0;
      let fwSum = 0;
      for (let k = -9; k <= 9; k++) {
        const idx = Math.max(0, Math.min(envLen - 1, i + k));
        const w = 10 - Math.abs(k);
        fSum += (rawEnv[idx] / peak) * w;
        fwSum += w;
      }
      farEnv[i] = fSum / fwSum;
    }

    const farPts: string[] = [];
    for (let i = 0; i <= envLen - 1; i++) {
      const u = i / (envLen - 1);
      const deg = degStart + u * (degEnd - degStart);
      const rFar = rSpecIn + 12 + farEnv[i] * (rSpecOut - rSpecIn - 16);
      const [px, py] = polarXY(cx, cy, rFar, deg);
      farPts.push(`${i === 0 ? 'M' : 'L'}${fmtNum(px, 1)} ${fmtNum(py, 1)}`);
    }
    for (let i = envLen - 1; i >= 0; i--) {
      const u = i / (envLen - 1);
      const deg = degStart + u * (degEnd - degStart);
      const [px, py] = polarXY(cx, cy, rSpecIn, deg);
      farPts.push(`L${fmtNum(px, 1)} ${fmtNum(py, 1)}`);
    }
    acousticParts.push(`<path d="${farPts.join('')}Z" fill="rgba(72,129,131,0.062)"/>`);

    const fillPts: string[] = [];
    for (let i = 0; i <= envLen - 1; i++) {
      const u = i / (envLen - 1);
      const deg = degStart + u * (degEnd - degStart);
      const rCrest = rSpecIn + 5 + smoothEnv[i] * (rSpecOut - rSpecIn - 10);
      const [px, py] = polarXY(cx, cy, rCrest, deg);
      fillPts.push(`${i === 0 ? 'M' : 'L'}${fmtNum(px, 1)} ${fmtNum(py, 1)}`);
    }
    for (let i = envLen - 1; i >= 0; i--) {
      const u = i / (envLen - 1);
      const deg = degStart + u * (degEnd - degStart);
      const [px, py] = polarXY(cx, cy, rSpecIn, deg);
      fillPts.push(`L${fmtNum(px, 1)} ${fmtNum(py, 1)}`);
    }
    acousticParts.push(`<path d="${fillPts.join('')}Z" fill="rgba(45,102,107,0.095)"/>`);

    const ridgeRuns: string[] = [];
    let curRun: string[] = [];
    for (let i = 0; i < envLen; i++) {
      const u = i / (envLen - 1);
      const t = scaleMap.xmin + u * scaleMap.totalDur;
      const inSil = scaleMap.longSilences.some((s) => t > s.t0 + 0.04 && t < s.t1 - 0.04);
      if (inSil || smoothEnv[i] < 0.022) {
        if (curRun.length >= 2) ridgeRuns.push(curRun.join(''));
        curRun = [];
        continue;
      }
      const deg = degStart + u * (degEnd - degStart);
      const rCrest = rSpecIn + 6 + smoothEnv[i] * (rSpecOut - rSpecIn - 10);
      const [px, py] = polarXY(cx, cy, rCrest, deg);
      curRun.push(`${curRun.length === 0 ? 'M' : 'L'}${fmtNum(px, 1)} ${fmtNum(py, 1)}`);
    }
    if (curRun.length >= 2) ridgeRuns.push(curRun.join(''));
    if (ridgeRuns.length > 0) {
      acousticParts.push(
        `<path d="${ridgeRuns.join('')}" fill="none" stroke="rgba(28,74,80,0.50)" stroke-width="1.0" stroke-linecap="round" stroke-linejoin="round"/>`
      );
    }
  }

  // F0 Pitch Cinnabar Silk Stroke (luminous Xuan halo + warm vermilion-cinnabar core)
  if (hasAudio && config.showPitch && f0Runs.length > 0) {
    for (const run of f0Runs) {
      const pts: Array<[number, number]> = [];
      for (const pt of run) {
        const deg = scaleMap.timeToInnerDeg(pt.t);
        const rF = rSpecIn + 9 + Math.max(0, Math.min(1, pt.normF0)) * (rSpecOut - rSpecIn - 17);
        pts.push(polarXY(cx, cy, rF, deg));
      }
      if (pts.length >= 2) {
        let d = `M${fmtNum(pts[0][0], 1)} ${fmtNum(pts[0][1], 1)}`;
        for (let i = 1; i < pts.length - 1; i++) {
          const mx = 0.5 * (pts[i][0] + pts[i + 1][0]);
          const my = 0.5 * (pts[i][1] + pts[i + 1][1]);
          d += `Q${fmtNum(pts[i][0], 1)} ${fmtNum(pts[i][1], 1)} ${fmtNum(mx, 1)} ${fmtNum(my, 1)}`;
        }
        const last = pts[pts.length - 1];
        d += `L${fmtNum(last[0], 1)} ${fmtNum(last[1], 1)}`;
        acousticParts.push(
          `<path d="${d}" fill="none" stroke="${PAL.paperHi}" stroke-opacity="0.82" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`,
          `<path d="${d}" fill="none" stroke="${PAL.f0Cinnabar}" stroke-opacity="0.92" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>`
        );
      }
    }
  }

  // Tinted silk warp ribbons inside the dual-scale bridge (`rSpecOut..rBridgeOut`)
  if (nTiers > 0 && scaleMap.cadenceSpans.length > 0) {
    const rCp1 = rSpecOut + (rBridgeOut - rSpecOut) * 0.4;
    const rCp2 = rSpecOut + (rBridgeOut - rSpecOut) * 0.62;
    for (const sp of scaleMap.cadenceSpans) {
      if (sp.isEmpty) continue;
      const dl0 = scaleMap.timeToInnerDeg(sp.a);
      const dl1 = scaleMap.timeToInnerDeg(sp.b);
      const dv0 = scaleMap.timeToOuterDeg(sp.a);
      const dv1 = scaleMap.timeToOuterDeg(sp.b);
      if (dv1 - dv0 < 0.25) continue;
      const [p0sX, p0sY] = polarXY(cx, cy, rSpecOut, dl0);
      const [c1sX, c1sY] = polarXY(cx, cy, rCp1, dl0);
      const [c2sX, c2sY] = polarXY(cx, cy, rCp2, dv0);
      const [p3sX, p3sY] = polarXY(cx, cy, rBridgeOut, dv0);
      const [p3eX, p3eY] = polarXY(cx, cy, rBridgeOut, dv1);
      const [c2eX, c2eY] = polarXY(cx, cy, rCp2, dv1);
      const [c1eX, c1eY] = polarXY(cx, cy, rCp1, dl1);
      const [p0eX, p0eY] = polarXY(cx, cy, rSpecOut, dl1);
      const ribColor =
        nTiers === 2
          ? ringMeta[sp.tierIdx]?.style.cadenceColor || PAL.jadeRim
          : sp.activeOrder % 2 === 0
            ? PAL.jadeRim
            : PAL.bambooMid;
      const dRib =
        `M${fmtNum(p0sX)} ${fmtNum(p0sY)}` +
        `C${fmtNum(c1sX)} ${fmtNum(c1sY)} ${fmtNum(c2sX)} ${fmtNum(c2sY)} ${fmtNum(p3sX)} ${fmtNum(p3sY)}` +
        `A${fmtNum(rBridgeOut)} ${fmtNum(rBridgeOut)} 0 0 1 ${fmtNum(p3eX)} ${fmtNum(p3eY)}` +
        `C${fmtNum(c2eX)} ${fmtNum(c2eY)} ${fmtNum(c1eX)} ${fmtNum(c1eY)} ${fmtNum(p0eX)} ${fmtNum(p0eY)}` +
        `A${fmtNum(rSpecOut)} ${fmtNum(rSpecOut)} 0 0 0 ${fmtNum(p0sX)} ${fmtNum(p0sY)}Z`;
      acousticParts.push(`<path d="${dRib}" fill="${ribColor}" fill-opacity="0.068"/>`);
    }
  }

  // Dual-scale Bamboo Ribs
  ribs.forEach((t, idx) => {
    const isGuard = idx === 0 || idx === ribs.length - 1;
    if (isGuard) return;

    const dIn = scaleMap.timeToInnerDeg(t);
    const dOut = scaleMap.timeToOuterDeg(t);

    const [pBaseX, pBaseY] = polarXY(cx, cy, 8, dIn);
    const [pStickEndX, pStickEndY] = polarXY(cx, cy, rSpecIn, dIn);
    const [s1x, s1y] = polarXY(cx, cy, rSpecOut, dIn);
    const [c1x, c1y] = polarXY(cx, cy, rSpecOut + 12, dIn);
    const [c2x, c2y] = polarXY(cx, cy, rBridgeOut - 12, dOut);
    const [b0x, b0y] = polarXY(cx, cy, rBridgeOut, dOut);
    const [l0x, l0y] = polarXY(cx, cy, rLeafOut, dOut);

    acousticParts.push(
      `<line x1="${fmtNum(pBaseX)}" y1="${fmtNum(pBaseY)}" x2="${fmtNum(pStickEndX)}" y2="${fmtNum(pStickEndY)}" stroke="${PAL.bambooDark}" stroke-width="1.0" stroke-opacity="0.56"/>`,
      `<line x1="${fmtNum(pStickEndX)}" y1="${fmtNum(pStickEndY)}" x2="${fmtNum(s1x)}" y2="${fmtNum(s1y)}" stroke="${PAL.bambooMid}" stroke-width="0.68" stroke-opacity="0.32"/>`,
      `<path d="M ${fmtNum(s1x)} ${fmtNum(s1y)} C ${fmtNum(c1x)} ${fmtNum(c1y)}, ${fmtNum(c2x)} ${fmtNum(c2y)}, ${fmtNum(b0x)} ${fmtNum(b0y)} L ${fmtNum(l0x)} ${fmtNum(l0y)}" fill="none" stroke="${PAL.bambooDark}" stroke-width="0.82" stroke-opacity="0.55"/>`,
      `<circle cx="${fmtNum(s1x)}" cy="${fmtNum(s1y)}" r="1.15" fill="${PAL.jadeRim}" opacity="0.58"/>`,
      `<circle cx="${fmtNum(b0x)}" cy="${fmtNum(b0y)}" r="1.15" fill="${PAL.bambooDark}" opacity="0.60"/>`
    );
  });

  // Secondary dashed bamboo bridge lines (capped on dense monologues to stay airy)
  const syllableTier = intervalTiers.length >= 3 ? intervalTiers[2] : null;
  if (syllableTier && syllableTier.intervals.length <= 48) {
    for (const iv of syllableTier.intervals) {
      for (const rawT of [iv.xmin, iv.xmax]) {
        const t = Math.max(tMin, Math.min(tMax, rawT));
        if (ribs.some((pt) => Math.abs(pt - t) < 0.005)) continue;
        const dIn = scaleMap.timeToInnerDeg(t);
        const dOut = scaleMap.timeToOuterDeg(t);
        const [p1x, p1y] = polarXY(cx, cy, rSpecOut, dIn);
        const [c1x, c1y] = polarXY(cx, cy, rSpecOut + 11, dIn);
        const [c2x, c2y] = polarXY(cx, cy, rBridgeOut - 11, dOut);
        const [p2x, p2y] = polarXY(cx, cy, rBridgeOut, dOut);
        acousticParts.push(
          `<path d="M ${fmtNum(p1x)} ${fmtNum(p1y)} C ${fmtNum(c1x)} ${fmtNum(c1y)}, ${fmtNum(c2x)} ${fmtNum(c2y)}, ${fmtNum(p2x)} ${fmtNum(p2y)}" fill="none" stroke="#AE9878" stroke-width="0.58" stroke-dasharray="2.2 1.8" opacity="0.50"/>`
        );
      }
    }
  }

  // --------------------------------------------------------------------------
  // #annotation-layers (Ring Silk Washes, Typography, Brocade Rim, Master Guards)
  // --------------------------------------------------------------------------
  const annotationParts: string[] = [];

  const ringWeights = intervalTiers.map((_, idx) =>
    nTiers >= 5 ? [0.90, 0.98, 0.98, 1.02, 1.12, 1.0][idx] || 1.0 : nTiers === 3 ? [0.96, 0.98, 1.06][idx] : 1.0
  );
  const totalRingW = ringWeights.reduce((a, b) => a + b, 0) || 1;
  const leafSpan = rLeafOut - rBridgeOut;
  const ringBounds: Array<{ rIn: number; rOut: number; rMid: number }> = [];

  let rCursor = rBridgeOut;
  for (let i = 0; i < nTiers; i++) {
    const rNext =
      i === nTiers - 1 ? rLeafOut : rCursor + (ringWeights[i] / totalRingW) * leafSpan;
    ringBounds.push({ rIn: rCursor, rOut: rNext, rMid: 0.5 * (rCursor + rNext) });
    rCursor = rNext;
  }

  ringMeta.forEach(({ tier, isIpa, isPinyin, isPhraseTier, style }, ti) => {
    const { rIn, rOut, rMid } = ringBounds[ti];
    const rThick = rOut - rIn;
    const activeCnt = countActiveIntervals(tier, tMin, tMax);
    const isUtterance = ti === 0 && nTiers >= 2 && activeCnt <= 2 && scaleMap.totalDur <= 16;
    let activeCellCounter = 0;

    // Continuous outer-ring celadon mineral silk glaze (matching 3a451046.jpeg!)
    if (style.bandBaseFill) {
      const bandP = sectorPathD(cx, cy, rIn, rOut, degStart, degEnd);
      if (bandP) annotationParts.push(`<path d="${bandP}" fill="${style.bandBaseFill}"/>`);
    }

    for (const iv of tier.intervals) {
      const a = Math.max(tMin, iv.xmin);
      const b = Math.min(tMax, iv.xmax);
      if (b <= a + 1e-6) continue;
      const d1 = scaleMap.timeToOuterDeg(a);
      const d2 = scaleMap.timeToOuterDeg(b);
      const dSpan = d2 - d1;
      if (dSpan <= 0.15) continue;

      const cellArcPx = rMid * degToRad(dSpan);

      // Suppress dense sub-cell hairlines when cells become narrower than 6.5 pt on long monologues
      if (!ribs.some((pt) => Math.abs(pt - a) < 0.004) && cellArcPx >= 6.5) {
        const [ax, ay] = polarXY(cx, cy, rIn, d1);
        const [bx, by] = polarXY(cx, cy, rOut, d1);
        annotationParts.push(
          `<line x1="${fmtNum(ax)}" y1="${fmtNum(ay)}" x2="${fmtNum(bx)}" y2="${fmtNum(by)}" stroke="${PAL.bambooLight}" stroke-width="0.58" opacity="0.58"/>`
        );
      }

      const txt = formatPosterCellText(iv.text, {
        preferRomanPart: tierPreferRoman[ti],
        stripSpeakerTag: tierStripSpeaker[ti],
        dropPureParalinguistic: isIpa
      });
      if (!txt) continue;

      const idxActive = activeCellCounter++;
      const gLen = splitGraphemes(txt).length;
      const isNarrowNuance =
        isIpa && ti === nTiers - 1 && !txt.includes(' ') && gLen <= 3 && hasCombiningMarks(txt);

      const cellPath = sectorPathD(cx, cy, rIn + 0.35, rOut - 0.35, d1 + 0.06, d2 - 0.06);
      if (cellPath) {
        if (isUtterance) {
          annotationParts.push(`<path d="${cellPath}" fill="#F6F2E8" opacity="0.94"/>`);
        }
        const cellFill = isNarrowNuance
          ? 'rgba(184,59,42,0.12)'
          : idxActive % 2 === 0
            ? style.cellFillEven
            : style.cellFillOdd;
        annotationParts.push(`<path d="${cellPath}" fill="${cellFill}"/>`);
      }

      if (isNarrowNuance) {
        const filletPath = sectorPathD(cx, cy, rIn + 0.35, rIn + 1.9, d1 + 0.1, d2 - 0.1);
        if (filletPath) {
          annotationParts.push(`<path d="${filletPath}" fill="${PAL.sealRed}" opacity="0.82"/>`);
        }
      }

      if (config.pureVisual) continue;

      const dMid = 0.5 * (d1 + d2);
      const units = visualBaseUnits(txt);

      let fontFamily = POSTER_CJK_SERIF_STACK;
      let fontSize = nTiers <= 2 ? 14.0 : nTiers === 3 ? 13.4 : 12.8;
      const fill = isNarrowNuance ? PAL.sealDark : style.textColor;
      let fontWeight = '600';

      if (isIpa) {
        fontFamily = POSTER_IPA_STACK;
        fontSize = ti === nTiers - 1 ? 12.6 : 11.8;
        fontWeight = ti === nTiers - 1 ? '600' : '500';
      } else if (isPinyin) {
        fontFamily = POSTER_SANS_STACK;
        fontSize = txt.includes(' ') ? 10.2 : 11.0;
        fontWeight = '500';
      } else if (isUtterance) {
        fontSize = nTiers <= 3 ? 13.8 : 12.6;
        fontWeight = '600';
      }

      const useCurvedArc = isUtterance || isPhraseTier || units > 2.4 || txt.includes(' ');
      if (!useCurvedArc) {
        if (cellArcPx < 4.5) continue;
        const uprightFont = !isIpa && IPA_CHAR_RE.test(txt) ? POSTER_IPA_STACK : fontFamily;
        const effBase = Math.min(fontSize, rThick * 0.68);
        const baseCss = `${fontWeight} ${effBase.toFixed(1)}px ${uprightFont}`;
        const measuredW = measurePx(txt, baseCss);
        const sideMargin = Math.min(8.5, Math.max(3.2, cellArcPx * 0.2));
        const maxBoxW = Math.min(Math.max(4.0, cellArcPx - sideMargin), rThick * 0.9);
        let effSize = effBase;
        let display = txt;
        if (measuredW > maxBoxW && measuredW > 0) {
          const ratio = maxBoxW / measuredW;
          if (ratio >= 0.56) {
            effSize = Math.max(6.4, effBase * ratio);
          } else {
            if (cellArcPx < 6.2) continue;
            effSize = Math.max(6.6, effBase * 0.62);
            display = truncateByGraphemes(
              txt,
              Math.max(5, maxBoxW),
              `${fontWeight} ${effSize.toFixed(1)}px ${uprightFont}`
            );
          }
        }
        const [px, py] = polarXY(cx, cy, rMid, dMid);
        annotationParts.push(
          `<text x="${fmtNum(px)}" y="${fmtNum(py)}" text-anchor="middle" dominant-baseline="central" font-family="${escapeXml(uprightFont)}" font-size="${fmtNum(effSize)}" font-weight="${fontWeight}" fill="${fill}">${escapeXml(display)}</text>`
        );
      } else {
        annotationParts.push(
          renderFanCurvedArcTextSvg({
            cx,
            cy,
            rMid,
            rThick: Math.max(12, rThick - 2),
            deg1: d1,
            deg2: d2,
            text: txt,
            fontSize,
            fontWeight,
            fontFamily,
            fill,
            letterSpacing: isUtterance ? (units <= 16 ? 1.8 : 0.8) : nTiers <= 2 ? 0.3 : 0.18
          })
        );
      }
    }
  });

  // Long Silence Mist Bands + Refined '//' Marks
  for (const s of scaleMap.longSilences) {
    const dInMid = 0.5 * (scaleMap.timeToInnerDeg(s.t0) + scaleMap.timeToInnerDeg(s.t1));
    const dOut1 = scaleMap.timeToOuterDeg(s.t0);
    const dOut2 = scaleMap.timeToOuterDeg(s.t1);
    const dOutMid = 0.5 * (dOut1 + dOut2);
    const mistSec = sectorPathD(cx, cy, rBridgeOut, rLeafOut, dOut1, dOut2);
    if (mistSec) {
      annotationParts.push(`<path d="${mistSec}" fill="${PAL.paper}" fill-opacity="0.62"/>`);
    }
    if (!config.pureVisual) {
      const [mix, miy] = polarXY(cx, cy, 0.5 * (rSpecIn + rSpecOut), dInMid);
      const [mox, moy] = polarXY(cx, cy, 0.5 * (rBridgeOut + rLeafOut), dOutMid);
      annotationParts.push(
        `<text x="${fmtNum(mix)}" y="${fmtNum(miy)}" text-anchor="middle" dominant-baseline="central" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="9.4" fill="#5D8384" opacity="0.64">//</text>`,
        `<text x="${fmtNum(mox)}" y="${fmtNum(moy)}" text-anchor="middle" dominant-baseline="central" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="9.8" fill="#A2937C" opacity="0.64">//</text>`
      );
    }
  }

  // Concentric Fan Arcs & Double-Trimmed Azurite Brocade Outer Rim (`石青锦边`)
  annotationParts.push(
    `<path d="${arcPathD(cx, cy, rSpecIn, degStart, degEnd)}" fill="none" stroke="${PAL.bambooDark}" stroke-width="0.95" opacity="0.78"/>`,
    `<path d="${arcPathD(cx, cy, rSpecOut, degStart, degEnd)}" fill="none" stroke="#537D80" stroke-width="0.88" opacity="0.76"/>`,
    `<path d="${arcPathD(cx, cy, rBridgeOut, degStart, degEnd)}" fill="none" stroke="${PAL.bambooDark}" stroke-width="0.95" opacity="0.78"/>`
  );
  for (let i = 0; i < nTiers - 1; i++) {
    const borderCol = i === nTiers - 2 ? '#4D7C80' : '#9B876A';
    annotationParts.push(
      `<path d="${arcPathD(cx, cy, ringBounds[i].rOut, degStart, degEnd)}" fill="none" stroke="${borderCol}" stroke-width="0.82" opacity="0.72"/>`
    );
  }
  annotationParts.push(
    `<path d="${sectorPathD(cx, cy, rLeafOut - 1.5, rLeafOut, degStart, degEnd)}" fill="#C9AE7E" opacity="0.78"/>`,
    `<path d="${sectorPathD(cx, cy, rLeafOut, rRimOut, degStart, degEnd)}" fill="url(#${idPfx}brocade-grad)" opacity="0.96"/>`,
    `<path d="${arcPathD(cx, cy, rLeafOut, degStart, degEnd)}" fill="none" stroke="#183F44" stroke-width="0.65" opacity="0.62"/>`,
    `<path d="${arcPathD(cx, cy, rRimOut, degStart, degEnd)}" fill="none" stroke="#14363B" stroke-width="0.75" opacity="0.78"/>`
  );

  // Sculpted Master Bamboo Guard Ribs (`左右大骨`)
  annotationParts.push(
    renderBambooGuardRibSvg({
      cx,
      cy,
      deg: degStart,
      rHead,
      rSpecIn,
      rRimOut,
      sideSign: -1,
      gradId: `${idPfx}bamboo-guard`
    }),
    renderBambooGuardRibSvg({
      cx,
      cy,
      deg: degEnd,
      rHead,
      rSpecIn,
      rRimOut,
      sideSign: 1,
      gradId: `${idPfx}bamboo-guard`
    })
  );

  // Left-edge refined Song-style tier index + clean name guides along left guard outer normal
  const pushRingGuide = (rCenter: number, idxLabel: string | null, text: string, color: string) => {
    const [ex, ey] = polarXY(cx, cy, rCenter, degStart);
    const normalRad = degToRad(degStart - 90);
    const nx = Math.cos(normalRad);
    const ny = Math.sin(normalRad);
    const gx = ex + nx * 12.5;
    const gy = ey + ny * 12.5;
    const tickX0 = ex + nx * 3.8;
    const tickY0 = ey + ny * 3.8;
    const tickX1 = ex + nx * 8.2;
    const tickY1 = ey + ny * 8.2;
    const maxW = Math.max(44, gx - 24);
    const cleanText = cleanPosterTierName(text, text);
    const fullLabel = idxLabel ? `${idxLabel} ${cleanText}` : cleanText;
    const shortLbl = truncateByGraphemes(fullLabel, maxW, `600 9.8px ${POSTER_CJK_SERIF_STACK}`);
    annotationParts.push(
      `<line x1="${fmtNum(tickX0)}" y1="${fmtNum(tickY0)}" x2="${fmtNum(tickX1)}" y2="${fmtNum(tickY1)}" stroke="${color}" stroke-width="0.78" opacity="0.68"/>`,
      `<text x="${fmtNum(gx)}" y="${fmtNum(gy)}" text-anchor="end" dominant-baseline="central" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="9.8" font-weight="600" letter-spacing="0.3" fill="${color}">${escapeXml(shortLbl)}</text>`
    );
  };
  if (!config.pureVisual) {
    pushRingGuide(
      0.5 * (rSpecIn + rSpecOut),
      null,
      hasAudio && config.showSpectrogram ? '青绿声谱' : '时序弧度',
      PAL.jadeRim
    );
    ringMeta.forEach(({ tier, style }, ti) => {
      pushRingGuide(
        ringBounds[ti].rMid,
        String(ti + 1).padStart(2, '0'),
        cleanPosterTierName(tier.name, `第 ${ti + 1} 层`),
        style.guideColor
      );
    });
    if (pointTier) {
      pushRingGuide(
        rRimOut + 2,
        String(nTiers + 1).padStart(2, '0'),
        cleanPosterTierName(pointTier.name, '声学事件'),
        PAL.sealRed
      );
    }
  }

  // --------------------------------------------------------------------------
  // #point-markers (Outer Rim Numbered Scholarly Seal Medallions + Carved Jade/Brass Pivot Rivet)
  // --------------------------------------------------------------------------
  const pointParts: string[] = [];
  if (resolvedPoints.length > 0) {
    const badgeR = resolvedPoints.length <= 16 ? 8.0 : 6.6;
    const numFs = resolvedPoints.length >= 100 ? 6.2 : resolvedPoints.length <= 16 ? 7.8 : 6.7;

    for (const pt of resolvedPoints) {
      const pigment = POINT_PIGMENT_CYCLE[pt.idx % POINT_PIGMENT_CYCLE.length];
      const [ax, ay] = polarXY(cx, cy, rRimOut + 0.8, pt.trueDeg);
      const [s0x, s0y] = polarXY(cx, cy, rRimOut + 3.2, pt.trueDeg);
      const [s1x, s1y] = polarXY(cx, cy, rBadge - badgeR - 1.2, pt.badgeDeg);
      const [bx, by] = polarXY(cx, cy, rBadge, pt.badgeDeg);

      pointParts.push(
        `<circle cx="${fmtNum(ax)}" cy="${fmtNum(ay)}" r="2.3" fill="${pigment}" stroke="${PAL.paperHi}" stroke-width="0.9"/>`,
        `<line x1="${fmtNum(s0x)}" y1="${fmtNum(s0y)}" x2="${fmtNum(s1x)}" y2="${fmtNum(s1y)}" stroke="${pigment}" stroke-opacity="0.65" stroke-width="0.82"/>`,
        ...(pt.isBreak
          ? [
              `<circle cx="${fmtNum(bx)}" cy="${fmtNum(by)}" r="${fmtNum(badgeR + 1.8)}" fill="none" stroke="${pigment}" stroke-opacity="0.46" stroke-width="0.65"/>`
            ]
          : []),
        `<circle cx="${fmtNum(bx)}" cy="${fmtNum(by)}" r="${fmtNum(badgeR)}" fill="${pigment}"/>`,
        `<circle cx="${fmtNum(bx)}" cy="${fmtNum(by)}" r="${fmtNum(badgeR - 1.5)}" fill="none" stroke="${PAL.paperHi}" stroke-opacity="0.36" stroke-width="0.45"/>`,
        ...(!config.pureVisual
          ? [
              `<text x="${fmtNum(bx)}" y="${fmtNum(by)}" text-anchor="middle" dominant-baseline="central" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="${fmtNum(numFs)}" font-weight="800" fill="${PAL.paperHi}">${pt.idx + 1}</text>`
            ]
          : [])
      );
    }
  }

  // Carved Ox-Horn / Aged Brass & Celadon Jade Pivot Rivet (`扇钉`)
  pointParts.push(
    `<circle cx="${fmtNum(cx + 0.9)}" cy="${fmtNum(cy + 1.4)}" r="8.8" fill="rgba(36,28,18,0.15)"/>`,
    `<circle cx="${cx}" cy="${cy}" r="8.2" fill="url(#${idPfx}pivot-bezel)" stroke="#473620" stroke-width="0.75"/>`,
    `<circle cx="${cx}" cy="${cy}" r="5.3" fill="#E3CFA9" stroke="#7A603E" stroke-width="0.5"/>`,
    `<circle cx="${cx}" cy="${cy}" r="3.0" fill="url(#${idPfx}pivot-jade)" stroke="#16393D" stroke-width="0.4"/>`,
    `<circle cx="${fmtNum(cx - 0.95)}" cy="${fmtNum(cy - 0.95)}" r="0.85" fill="#FAF7EF" opacity="0.84"/>`
  );

  // --------------------------------------------------------------------------
  // #editorial-copy (Upper-Left Song/Ming Title + Seal + Top-Right Colophon + Bottom 2-Zone Directory)
  // --------------------------------------------------------------------------
  let editorialGroup = '';
  if (!isEmblem && !config.pureVisual) {
    const titleStr = truncateByGraphemes(
      config.copy.title.trim() || autoCopy.title,
      450,
      `700 58px ${POSTER_CJK_SERIF_STACK}`
    );
    const subStr = truncateByGraphemes(
      config.copy.subtitle.trim() || autoCopy.subtitle,
      610,
      `400 14.2px ${POSTER_CJK_SERIF_STACK}`
    );
    const footStr = config.copy.footer.trim() || autoCopy.footer;

    const titleGs = splitGraphemes(titleStr);
    const titleMeasuredW =
      measurePx(titleStr, `700 58px ${POSTER_CJK_SERIF_STACK}`) + Math.max(0, titleGs.length - 1) * 9.0;
    const sealX = Math.min(710, Math.max(140, marginX + titleMeasuredW + 18));

    const edParts: string[] = [
      // Upper-left Song/Ming pine-soot calligraphy title lockup
      `<text x="${marginX}" y="114" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="58" font-weight="700" letter-spacing="9" fill="${PAL.titleInk}">${escapeXml(titleStr)}</text>`,
      // Carved Cinnabar White-Text Seal Stamp 「听竹」
      `<g transform="translate(${fmtNum(sealX)}, 70)">` +
        `<path d="M 3.2,1.1 L 26.6,0.8 C 28.4,0.9 29.4,2.0 29.5,3.9 L 29.3,38.4 C 29.1,40.2 28.0,41.2 26.1,41.4 L 3.8,41.1 C 1.8,40.9 0.9,39.8 0.8,37.8 L 1.0,3.8 C 1.1,2.0 1.9,1.2 3.2,1.1 Z" fill="${PAL.sealRed}" opacity="0.94"/>` +
        `<path d="M 4.1,4.2 L 25.9,4.2 L 25.9,37.8 L 4.1,37.8 Z" fill="none" stroke="${PAL.paperHi}" stroke-width="0.76" stroke-dasharray="18 1.5 12 1.4 16 1.6" opacity="0.78"/>` +
        `<circle cx="2.3" cy="15.2" r="0.58" fill="${PAL.paper}" opacity="0.46"/>` +
        `<circle cx="27.6" cy="29.4" r="0.62" fill="${PAL.paper}" opacity="0.42"/>` +
        `<circle cx="15.4" cy="1.8" r="0.46" fill="${PAL.paper}" opacity="0.38"/>` +
        `<g transform="translate(15.0, 13.4) scale(0.92, 1.04)">` +
          `<text x="0" y="0" text-anchor="middle" dominant-baseline="central" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="14.2" font-weight="700" fill="${PAL.paperHi}">听</text>` +
        `</g>` +
        `<g transform="translate(15.0, 29.0) scale(0.92, 1.04)">` +
          `<text x="0" y="0" text-anchor="middle" dominant-baseline="central" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="14.2" font-weight="700" fill="${PAL.paperHi}">竹</text>` +
        `</g>` +
        `</g>`,
      `<text x="${marginX + 2}" y="152" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="14.2" letter-spacing="0.8" fill="#5D554A">${escapeXml(subStr)}</text>`,

      // Top-right Song/Ming archival colophon
      `<text x="${trimW - marginX}" y="76" text-anchor="end" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="10.2" font-weight="600" letter-spacing="1.2" fill="${PAL.inkMid}">${escapeXml(autoCopy.sideLabel)}</text>`,
      `<rect x="${trimW - marginX - 68}" y="86" width="50" height="1.8" fill="${PAL.bambooMid}" opacity="0.86"/>`,
      `<rect x="${trimW - marginX - 15}" y="86" width="15" height="1.8" fill="${PAL.jadeRim}" opacity="0.86"/>`,
      `<text x="${trimW - marginX}" y="102" text-anchor="end" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.5" letter-spacing="0.7" fill="#857B6C">${totalLayers > 0 ? `${String(totalLayers).padStart(2, '0')} LAYERS` : 'ACOUSTIC FAN'}  ·  ${hasAudio ? `0–${(maxFreq / 1000).toFixed(0)} kHz` : 'TEXTGRID ONLY'}</text>`
    ];

    // ------------------------------------------------------------------------
    // Bottom Two-Zone Song/Ming Scholarly Annotation Directory (`ySec = 874`)
    // ------------------------------------------------------------------------
    const lx0 = marginX;
    const leftEndX = 308.0;

    edParts.push(
      `<rect x="${lx0}" y="${ySec}" width="42" height="2.4" fill="${PAL.jadeRim}"/>`,
      `<rect x="${lx0 + 45}" y="${ySec}" width="11" height="2.4" fill="${PAL.sealRed}"/>`,
      `<text x="${lx0}" y="${ySec + 18}" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="10.6" font-weight="700" letter-spacing="0.7" fill="${PAL.inkDeep}">${totalLayers > 0 ? `${totalLayers} 层拆解  ·  由内向外` : '扇面声学  ·  由内向外'}</text>`
    );

    ringMeta.forEach(({ tier, style }, i) => {
      const ry = ySec + 39.0 + i * tierRowStep;
      const cnt = countActiveIntervals(tier, tMin, tMax);
      const swStroke =
        style.swatchStroke !== 'none'
          ? ` stroke="${style.swatchStroke}" stroke-width="0.8"`
          : '';
      const dispName = cleanPosterTierName(tier.name, `第 ${i + 1} 层`);
      edParts.push(
        `<rect x="${lx0}" y="${fmtNum(ry - 4.5)}" width="9" height="9" rx="1.2" fill="${style.swatchFill}"${swStroke}/>`,
        `<text x="${lx0 + 15}" y="${fmtNum(ry)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.8" font-weight="600" fill="${PAL.inkSoft}" dominant-baseline="central">${String(i + 1).padStart(2, '0')}</text>`,
        `<text x="${lx0 + 34}" y="${fmtNum(ry)}" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="8.8" font-weight="600" fill="${PAL.inkDeep}" dominant-baseline="central">${escapeXml(truncateByGraphemes(dispName, 132, `600 8.8px ${POSTER_CJK_SERIF_STACK}`))}</text>`,
        `<text x="${leftEndX}" y="${fmtNum(ry)}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="7.4" fill="${PAL.inkSoft}" text-anchor="end" dominant-baseline="central">${cnt} 个区间</text>`
      );
    });
    if (pointTier) {
      const ry = ySec + 39.0 + nTiers * tierRowStep;
      const ptName = cleanPosterTierName(pointTier.name, '声学事件');
      edParts.push(
        `<circle cx="${lx0 + 4.5}" cy="${fmtNum(ry)}" r="4.5" fill="${PAL.sealRed}"/>`,
        `<text x="${lx0 + 15}" y="${fmtNum(ry)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.8" font-weight="600" fill="${PAL.inkSoft}" dominant-baseline="central">${String(nTiers + 1).padStart(2, '0')}</text>`,
        `<text x="${lx0 + 34}" y="${fmtNum(ry)}" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="8.8" font-weight="600" fill="${PAL.inkDeep}" dominant-baseline="central">${escapeXml(truncateByGraphemes(ptName, 132, `600 8.8px ${POSTER_CJK_SERIF_STACK}`))}</text>`,
        `<text x="${leftEndX}" y="${fmtNum(ry)}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="7.4" fill="${PAL.inkSoft}" text-anchor="end" dominant-baseline="central">${resolvedPoints.length} 个标点</text>`
      );
    }

    const noteLineY = Math.max(minNoteY, ySec + 39.0 + (totalLayers + 0.3) * tierRowStep);
    const acousticDesc = hasAudio
      ? `0–${(maxFreq / 1000).toFixed(0)} kHz 青绿频谱 · 朱砂基频 · 远山轮廓`
      : '纯宣纸时序扇面（未载入录音）';
    edParts.push(
      `<line x1="${lx0}" y1="${fmtNum(noteLineY)}" x2="${leftEndX}" y2="${fmtNum(noteLineY)}" stroke="${PAL.paperRule}" stroke-width="0.65"/>`,
      `<text x="${lx0}" y="${fmtNum(noteLineY + 15)}" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="7.8" font-weight="700" fill="${PAL.inkDeep}" dominant-baseline="central">扇面声景</text>`,
      `<text x="${lx0 + 46}" y="${fmtNum(noteLineY + 15)}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="7.4" fill="${PAL.inkSoft}" dominant-baseline="central">${escapeXml(acousticDesc)}</text>`,
      `<text x="${lx0}" y="${fmtNum(noteLineY + 32.5)}" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="7.8" font-weight="700" fill="${PAL.inkDeep}" dominant-baseline="central">竹骨连线</text>`,
      `<text x="${lx0 + 46}" y="${fmtNum(noteLineY + 32.5)}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="7.4" fill="${PAL.inkSoft}" dominant-baseline="central">连接内弧物理时长与外弧自适应字格</text>`
    );

    // Right Zone (`x = 340..844`): 2-Column Numbered Scholarly Directory
    const rx0 = 340.0;
    const colGap = 20.0;
    const colW = (trimW - marginX - rx0 - colGap) * 0.5;
    const maxRows = 30;

    if (resolvedPoints.length > 0) {
      const shownPts = resolvedPoints.slice(0, maxRows);
      const overflow = resolvedPoints.length - shownPts.length;
      const half = Math.ceil(shownPts.length / 2);
      const rowStep =
        half <= 5
          ? 28.0
          : half === 6
            ? 25.5
            : Math.max(13.8, Math.min(22.5, 190.0 / Math.max(1, half - 1)));
      const badgeR = shownPts.length <= 16 ? 7.4 : 5.8;
      const rowFs = shownPts.length <= 16 ? 8.2 : 6.8;
      const ptHeadName = cleanPosterTierName(pointTier?.name || '', '声学事件');

      edParts.push(
        `<rect x="${rx0}" y="${ySec}" width="62" height="2.4" fill="${PAL.sealRed}"/>`,
        `<text x="${rx0}" y="${ySec + 18}" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="10.6" font-weight="700" letter-spacing="0.6" fill="${PAL.inkDeep}">${escapeXml(ptHeadName)}  ·  01–${String(resolvedPoints.length).padStart(2, '0')}${overflow > 0 ? ` (+${overflow})` : ''}</text>`,
        `<text x="${trimW - marginX}" y="${ySec + 18}" text-anchor="end" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.6" fill="#827768">${tMin.toFixed(2)} – ${tMax.toFixed(2)}s</text>`
      );

      for (let i = 0; i < shownPts.length; i++) {
        const pt = shownPts[i];
        const colI = i < half ? 0 : 1;
        const rowI = i < half ? i : i - half;
        const cxCol = rx0 + colI * (colW + colGap);
        const ey = ySec + 41.0 + rowI * rowStep;
        const pigment = POINT_PIGMENT_CYCLE[pt.idx % POINT_PIGMENT_CYCLE.length];
        const customNote = (config.copy.pointNotes[String(pt.idx)] || '').trim();
        const hm = humanizePosterPointMark(pt.rawMark, customNote);

        if (rowI > 0) {
          edParts.push(
            `<line x1="${fmtNum(cxCol)}" y1="${fmtNum(ey - rowStep * 0.5)}" x2="${fmtNum(cxCol + colW)}" y2="${fmtNum(ey - rowStep * 0.5)}" stroke="${PAL.paperRule}" stroke-opacity="0.72" stroke-width="0.55"/>`
          );
        }
        const labelFont = IPA_CHAR_RE.test(hm.primaryTag) ? POSTER_IPA_STACK : POSTER_CJK_SERIF_STACK;
        edParts.push(
          `<circle cx="${fmtNum(cxCol + 7.5)}" cy="${fmtNum(ey)}" r="${fmtNum(badgeR)}" fill="${pigment}"/>`,
          `<circle cx="${fmtNum(cxCol + 7.5)}" cy="${fmtNum(ey)}" r="${fmtNum(badgeR - 1.4)}" fill="none" stroke="${PAL.paperHi}" stroke-opacity="0.34" stroke-width="0.42"/>`,
          `<text x="${fmtNum(cxCol + 7.5)}" y="${fmtNum(ey)}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="${fmtNum(rowFs - 0.5)}" font-weight="800" fill="${PAL.paperHi}" text-anchor="middle" dominant-baseline="central">${pt.idx + 1}</text>`,
          `<text x="${fmtNum(cxCol + 50)}" y="${fmtNum(ey)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="${fmtNum(rowFs - 0.5)}" fill="${PAL.inkSoft}" text-anchor="end" dominant-baseline="central">${pt.time.toFixed(2)}s</text>`,
          `<text x="${fmtNum(cxCol + 58)}" y="${fmtNum(ey)}" font-family="${escapeXml(labelFont)}" font-size="${fmtNum(rowFs)}" font-weight="600" fill="${PAL.inkDeep}" dominant-baseline="central">${escapeXml(truncateByGraphemes(hm.primaryTag, hm.detailNote ? 86 : colW - 60, `600 ${rowFs}px ${labelFont}`))}</text>`
        );
        if (hm.detailNote) {
          const noteFont = IPA_CHAR_RE.test(hm.detailNote) ? POSTER_IPA_STACK : POSTER_CJK_SERIF_STACK;
          edParts.push(
            `<text x="${fmtNum(cxCol + colW)}" y="${fmtNum(ey)}" font-family="${escapeXml(noteFont)}" font-size="${fmtNum(rowFs - 0.3)}" fill="${PAL.inkMid}" text-anchor="end" dominant-baseline="central">${escapeXml(truncateByGraphemes(hm.detailNote, 96, `400 ${rowFs - 0.3}px ${noteFont}`))}</text>`
          );
        }
      }
    } else if (nTiers > 0) {
      interface TemporalIndexItem {
        xmin: number;
        xmax: number;
        text: string;
        pigment: string;
      }
      const items: TemporalIndexItem[] = [];
      let heading = '';

      if (nTiers === 2) {
        heading = '双人对白  ·  时序索引';
        for (let k = 0; k < 2; k++) {
          const pig = ringMeta[k].style.swatchFill;
          for (const iv of intervalTiers[k].intervals) {
            if (iv.xmax <= tMin + 1e-7 || iv.xmin >= tMax - 1e-7) continue;
            const txt = formatPosterCellText(iv.text, { stripSpeakerTag: tierStripSpeaker[k] });
            if (!txt) continue;
            items.push({ xmin: Math.max(tMin, iv.xmin), xmax: Math.min(tMax, iv.xmax), text: txt, pigment: pig });
          }
        }
        items.sort((a, b) => a.xmin - b.xmin);
      } else {
        const srcIdx = intervalTiers[0] && countActiveIntervals(intervalTiers[0], tMin, tMax) >= 2 ? 0 : Math.min(1, nTiers - 1);
        const srcTier = intervalTiers[srcIdx];
        heading = `${cleanPosterTierName(srcTier.name, '主层级')}  ·  时序索引`;
        let order = 0;
        for (const iv of srcTier.intervals) {
          if (iv.xmax <= tMin + 1e-7 || iv.xmin >= tMax - 1e-7) continue;
          const txt = formatPosterCellText(iv.text, { preferRomanPart: tierPreferRoman[srcIdx] });
          if (!txt) continue;
          const pig = order++ % 2 === 0 ? PAL.jadeRim : PAL.bambooMid;
          items.push({ xmin: Math.max(tMin, iv.xmin), xmax: Math.min(tMax, iv.xmax), text: txt, pigment: pig });
        }
      }

      const shown = items.slice(0, 10);
      const overflow = items.length - shown.length;
      const half = Math.ceil(shown.length / 2);
      const rowStep = half <= 4 ? 26.5 : 23.5;

      edParts.push(
        `<rect x="${rx0}" y="${ySec}" width="62" height="2.4" fill="${PAL.sealRed}"/>`,
        `<text x="${rx0}" y="${ySec + 18}" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="10.6" font-weight="700" letter-spacing="0.6" fill="${PAL.inkDeep}">${escapeXml(heading)}${overflow > 0 ? ` (+${overflow})` : ''}</text>`,
        `<text x="${trimW - marginX}" y="${ySec + 18}" text-anchor="end" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.6" fill="#827768">${tMin.toFixed(2)} – ${tMax.toFixed(2)}s</text>`
      );

      for (let i = 0; i < shown.length; i++) {
        const item = shown[i];
        const colI = i < half ? 0 : 1;
        const rowI = i < half ? i : i - half;
        const cxCol = rx0 + colI * (colW + colGap);
        const ey = ySec + 41.0 + rowI * rowStep;

        if (rowI > 0) {
          edParts.push(
            `<line x1="${fmtNum(cxCol)}" y1="${fmtNum(ey - rowStep * 0.5)}" x2="${fmtNum(cxCol + colW)}" y2="${fmtNum(ey - rowStep * 0.5)}" stroke="${PAL.paperRule}" stroke-opacity="0.72" stroke-width="0.55"/>`
          );
        }
        edParts.push(
          `<rect x="${fmtNum(cxCol)}" y="${fmtNum(ey - 6.5)}" width="13" height="13" rx="1.6" fill="${item.pigment}"/>`,
          `<text x="${fmtNum(cxCol + 6.5)}" y="${fmtNum(ey)}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="7.2" font-weight="800" fill="${PAL.paperHi}" text-anchor="middle" dominant-baseline="central">${i + 1}</text>`,
          `<text x="${fmtNum(cxCol + 20)}" y="${fmtNum(ey)}" font-family="${escapeXml(IPA_CHAR_RE.test(item.text) ? POSTER_IPA_STACK : POSTER_CJK_SERIF_STACK)}" font-size="8.4" font-weight="600" fill="${PAL.inkDeep}" dominant-baseline="central">${escapeXml(truncateByGraphemes(item.text, colW - 88, `600 8.4px ${IPA_CHAR_RE.test(item.text) ? POSTER_IPA_STACK : POSTER_CJK_SERIF_STACK}`))}</text>`,
          `<text x="${fmtNum(cxCol + colW)}" y="${fmtNum(ey)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.2" fill="${PAL.inkSoft}" text-anchor="end" dominant-baseline="central">${item.xmin.toFixed(2)}–${item.xmax.toFixed(2)}s</text>`
        );
      }
    }

    // Bottom quiet scroll-mounted colophon hairline + edition footer
    edParts.push(
      `<line x1="${marginX}" y1="1134" x2="${trimW - marginX}" y2="1134" stroke="${PAL.paperRule}" stroke-opacity="0.82" stroke-width="0.6"/>`,
      `<text x="${marginX}" y="1151" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="8.0" letter-spacing="0.4" fill="#6F6556" dominant-baseline="central">${escapeXml(truncateByGraphemes(footStr, 560, `400 8.0px ${POSTER_CJK_SERIF_STACK}`))}</text>`,
      `<text x="${trimW - marginX}" y="1151" text-anchor="end" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.0" letter-spacing="1.2" fill="#8C8070" dominant-baseline="central">SONG / MING FOLDING FAN EDITION</text>`
    );

    editorialGroup = `<g id="editorial-copy">${edParts.join('')}</g>`;
  }

  // Emblem 1:1 centers the full open folding fan + outer medallions inside 900×900
  const emblemOpen = isEmblem
    ? `<g transform="translate(450 456) scale(1.02) translate(-450 -540)">`
    : '';
  const emblemClose = isEmblem ? '</g>' : '';

  const printMarksGroup = config.includeBleed ? renderPrintMarksSvg(trimW, trimH, bleed) : '';

  if (!isEmblem) {
    fanBaseParts.push(
      `<g id="cinnabar-silk-tassel" opacity="0.92">` +
        `<path d="M ${fmtNum(cx - 2)} ${fmtNum(cy + 14)} C ${fmtNum(cx - 6)} ${fmtNum(cy + 34)}, ${fmtNum(cx + 3)} ${fmtNum(cy + 48)}, ${fmtNum(cx - 1)} ${fmtNum(cy + 62)}" fill="none" stroke="${PAL.sealRed}" stroke-width="1.35" stroke-linecap="round"/>` +
        `<circle cx="${fmtNum(cx - 1)}" cy="${fmtNum(cy + 65)}" r="3.4" fill="${PAL.sealRed}"/>` +
        `<path d="M ${fmtNum(cx - 2.6)} ${fmtNum(cy + 69)} Q ${fmtNum(cx - 5.5)} ${fmtNum(cy + 90)} ${fmtNum(cx - 6.8)} ${fmtNum(cy + 106)} ` +
        `M ${fmtNum(cx - 1.2)} ${fmtNum(cy + 69)} Q ${fmtNum(cx - 2.6)} ${fmtNum(cy + 92)} ${fmtNum(cx - 3.2)} ${fmtNum(cy + 110)} ` +
        `M ${fmtNum(cx)} ${fmtNum(cy + 69)} Q ${fmtNum(cx - 0.4)} ${fmtNum(cy + 93)} ${fmtNum(cx - 0.6)} ${fmtNum(cy + 112)} ` +
        `M ${fmtNum(cx + 1.2)} ${fmtNum(cy + 69)} Q ${fmtNum(cx + 2.0)} ${fmtNum(cy + 92)} ${fmtNum(cx + 2.4)} ${fmtNum(cy + 109)} ` +
        `M ${fmtNum(cx + 2.5)} ${fmtNum(cy + 69)} Q ${fmtNum(cx + 4.8)} ${fmtNum(cy + 89)} ${fmtNum(cx + 5.8)} ${fmtNum(cy + 105)}" ` +
        `fill="none" stroke="${PAL.sealRed}" stroke-width="0.9" stroke-linecap="round" stroke-opacity="0.88"/>` +
        `</g>`
    );
  }

  const svgMarkup =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtNum(widthPt)}pt" height="${fmtNum(heightPt)}pt" viewBox="${fmtNum(-bleed)} ${fmtNum(-bleed)} ${fmtNum(widthPt)} ${fmtNum(heightPt)}">` +
    `<defs>${defs}</defs>` +
    paperBgGroup +
    emblemOpen +
    `<g id="fan-base">${fanBaseParts.join('')}</g>` +
    `<g id="acoustic-traces">${acousticParts.join('')}</g>` +
    `<g id="annotation-layers">${annotationParts.join('')}</g>` +
    `<g id="point-markers">${pointParts.join('')}</g>` +
    emblemClose +
    editorialGroup +
    printMarksGroup +
    `</svg>`;

  return {
    svgMarkup,
    widthPt,
    heightPt,
    trimWidthPt: trimW,
    trimHeightPt: trimH,
    bleedPt: bleed,
    activeIntervalCount: intervalEntries.length,
    activePointCount: sortedPoints.length
  };
}
