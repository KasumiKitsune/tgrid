import type { Interval, TextGrid, Tier } from '../../bridge/types';
import { measurePx, splitGraphemes } from '../../layout/richText';
import {
  BAUHAUS_R_SPEC0,
  BAUHAUS_R_SPEC1,
  BAUHAUS_START_DEG,
  BAUHAUS_TOTAL_DEG,
  IPA_CHAR_RE,
  POSTER_DISPLAY_SANS_STACK,
  POSTER_IPA_STACK,
  POSTER_MONO_STACK,
  POSTER_SANS_STACK,
  countActiveIntervals,
  escapeXml,
  fmtNum,
  formatPosterCellText,
  humanizePosterPointMark,
  isSilentOrPauseToken,
  renderPrintMarksSvg,
  resolvePosterText,
  truncateByGraphemes
} from './polarSolver';
import {
  POSTER_BLEED_PT,
  type PolarDiscRasterResult,
  type PolarLayout,
  type PosterAutoCopy,
  type PosterConfig
} from './types';

// 1923 Weimar Bauhaus Stone Lithography Palette (exact 1:1 match to render_bauhaus_poster.py)
const PAL = {
  paper: '#EEE8DA', // PAPER_WEIMAR
  ivoryKo: '#EFEADD', // IVORY_KO reverse-knockout paper ivory
  ink: '#171615', // INK_BLACK carbon lampblack
  red: '#D63422', // INK_RED signal vermilion
  blue: '#1B4B8C', // INK_BLUE cobalt ultramarine
  yellow: '#E0A918', // INK_YELLOW cadmium ochre-yellow
  slate: '#6A645A', // INK_SLATE warm drafting graphite
  sandSoft: '#E5DEC9',
  sandLine: '#CFC7B4'
};

// Asymmetric 224 deg Bauhaus Sundial geometry (aligned to POSTER_TEMPLATE_REGISTRY.bauhaus.sweepDeg = 224)
const FRAME_XL = 48.0;
const FRAME_XR = 852.0;
const FRAME_YTOP = 48.0;
const FRAME_YBOT = 1152.0;

const DIAL_CX = 280.0;
const DIAL_CY = 740.0;
const DIAL_SWEEP_DEG = BAUHAUS_TOTAL_DEG; // 224.0 deg
const DIAL_START_DEG = -DIAL_SWEEP_DEG * 0.5; // -112.0 deg
const DIAL_END_DEG = DIAL_START_DEG + DIAL_SWEEP_DEG; // +112.0 deg

// Concentric acoustic ring radii; R_SPEC0 matches BAUHAUS_R_SPEC0/BAUHAUS_R_SPEC1 proportion so discRaster fills 100%
const R_SPEC1 = 189.0;
const R_SPEC0 = (BAUHAUS_R_SPEC0 / BAUHAUS_R_SPEC1) * R_SPEC1;
const R_F0_0 = 199.0;
const R_F0_1 = 230.0;
const R_WAVE_MID = 214.0;
const R_WAVE_AMP = 17.0;
const R_SECT0 = 241.0;
const R_SECT1 = 293.0;
const R_DIAL = 305.0;
const R_TICK_LBL = 324.0;
const R_STOP_GLYPH = 344.0;

const TRIAD_CYCLE: Array<'red' | 'yellow' | 'blue'> = ['red', 'yellow', 'blue'];

type KandinskyKind = 'p' | 't' | 'k';

interface SundialMarker {
  t0: number;
  t1: number;
  tMid: number;
  kind: KandinskyKind;
  primary: string;
  secondary: string;
  phoneme: string;
  isRange: boolean;
}

export interface RenderBauhausParams {
  tg: TextGrid;
  layout: PolarLayout;
  config: PosterConfig;
  autoCopy: PosterAutoCopy;
  discRaster: PolarDiscRasterResult | null;
  waveformBins: Array<[number, number]> | null;
  f0Runs: Array<Array<{ t: number; normF0: number }>>;
  hasAudio: boolean;
  audioSampleRate: number;
  maxFreq: number;
  previewMode: boolean;
}

/** Standard math polar coordinates (0 deg = 3 o'clock, clockwise positive in SVG y-down). */
function polarSundial(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

/** SVG arc path in standard 3-o'clock=0 deg clockwise convention. */
function arcPathSundial(cx: number, cy: number, r: number, deg0: number, deg1: number): string {
  if (deg1 <= deg0 + 1e-4) return '';
  const large = deg1 - deg0 > 180 ? 1 : 0;
  const [x0, y0] = polarSundial(cx, cy, r, deg0);
  const [x1, y1] = polarSundial(cx, cy, r, deg1);
  return `M ${fmtNum(x0)} ${fmtNum(y0)} A ${fmtNum(r)} ${fmtNum(r)} 0 ${large} 1 ${fmtNum(x1)} ${fmtNum(y1)}`;
}

/** SVG annular sector path in standard 3-o'clock=0 deg clockwise convention. */
function sectorPathSundial(
  cx: number,
  cy: number,
  rIn: number,
  rOut: number,
  deg0: number,
  deg1: number
): string {
  if (deg1 <= deg0 + 1e-4) return '';
  const sweep = deg1 - deg0;
  const large = sweep > 180 ? 1 : 0;
  const [ox0, oy0] = polarSundial(cx, cy, rOut, deg0);
  const [ox1, oy1] = polarSundial(cx, cy, rOut, deg1);
  const [ix1, iy1] = polarSundial(cx, cy, rIn, deg1);
  const [ix0, iy0] = polarSundial(cx, cy, rIn, deg0);
  return (
    `M ${fmtNum(ox0)} ${fmtNum(oy0)} ` +
    `A ${fmtNum(rOut)} ${fmtNum(rOut)} 0 ${large} 1 ${fmtNum(ox1)} ${fmtNum(oy1)} ` +
    `L ${fmtNum(ix1)} ${fmtNum(iy1)} ` +
    `A ${fmtNum(rIn)} ${fmtNum(rIn)} 0 ${large} 0 ${fmtNum(ix0)} ${fmtNum(iy0)} Z`
  );
}

/** Pure-vector Kandinsky fundamental geometric shape: Square (Red), Equilateral Triangle (Yellow), Circle (Blue). */
function kandinskyGlyphSvg(x: number, y: number, kind: KandinskyKind, size: number): string {
  if (kind === 'p') {
    const s = size * 1.64;
    return `<rect x="${fmtNum(x - s * 0.5)}" y="${fmtNum(y - s * 0.5)}" width="${fmtNum(s)}" height="${fmtNum(s)}" fill="${PAL.red}"/>`;
  }
  if (kind === 't') {
    const r = size * 1.12;
    const pts: string[] = [];
    for (let i = 0; i < 3; i++) {
      const a = ((-90.0 + i * 120.0) * Math.PI) / 180;
      pts.push(`${fmtNum(x + r * Math.cos(a))},${fmtNum(y + r * Math.sin(a))}`);
    }
    return `<polygon points="${pts.join(' ')}" fill="${PAL.yellow}" stroke="${PAL.ink}" stroke-width="${fmtNum(Math.max(0.6, size * 0.13))}"/>`;
  }
  return `<circle cx="${fmtNum(x)}" cy="${fmtNum(y)}" r="${fmtNum(size * 0.92)}" fill="${PAL.blue}"/>`;
}

function classifyKandinskyKind(text: string, fallbackIdx: number): KandinskyKind {
  const s = text.toLowerCase();
  if (/p̚|p\u031a|bilabial|双唇|\/p\//.test(s)) return 'p';
  if (/t̚|t\u031a|alveolar|齿龈|\/t\//.test(s)) return 't';
  if (/k̚|k\u031a|velar|软腭|\/k\//.test(s)) return 'k';
  const mod = fallbackIdx % 3;
  return mod === 0 ? 'p' : mod === 1 ? 't' : 'k';
}

function isBreathToken(raw: string): boolean {
  const s = resolvePosterText(raw);
  return /^\[?(?:breath|inhale|exhale|sigh)\]?$/i.test(s);
}

/** Curved arc typography in standard 3-o'clock=0 deg sundial coordinates (zero <textPath>). */
function renderSundialArcText(opts: {
  cx: number;
  cy: number;
  r: number;
  deg0: number;
  deg1: number;
  text: string;
  fontSize: number;
  fontWeight: number | string;
  fontFamily: string;
  fill: string;
  letterSpacingPt?: number;
  flipBottom?: boolean;
}): string {
  const {
    cx,
    cy,
    r,
    deg0,
    deg1,
    text,
    fontSize,
    fontWeight,
    fontFamily,
    fill,
    letterSpacingPt = 0.8,
    flipBottom = true
  } = opts;
  if (!text || deg1 <= deg0 + 0.5) return '';

  const degMid = 0.5 * (deg0 + deg1);
  const radMid = (degMid * Math.PI) / 180;
  const isBottom = flipBottom && Math.sin(radMid) > 0.12;

  const rawArc = (((deg1 - deg0) * Math.PI) / 180) * r;
  if (rawArc < 6.0) return '';
  const edgePad = Math.min(12.0, Math.max(4.0, rawArc * 0.12));
  const availArc = Math.max(8.0, rawArc - edgePad);

  let effSize = fontSize;
  let displayText = text;
  const baseCss = `${fontWeight} ${effSize.toFixed(1)}px ${fontFamily}`;
  const rawW = measurePx(text, baseCss) + Math.max(0, splitGraphemes(text).length - 1) * letterSpacingPt;
  if (rawW > availArc && rawW > 0) {
    const ratio = availArc / rawW;
    if (ratio >= 0.56) {
      effSize = Math.max(6.2, fontSize * ratio);
    } else {
      effSize = Math.max(6.0, fontSize * 0.58);
      displayText = truncateByGraphemes(text, availArc, `${fontWeight} ${effSize.toFixed(1)}px ${fontFamily}`);
    }
  }

  const gs = splitGraphemes(displayText);
  const widths = gs.map((g) => {
    const gf = IPA_CHAR_RE.test(g) ? POSTER_IPA_STACK : fontFamily;
    const css = `${fontWeight} ${effSize.toFixed(1)}px ${gf}`;
    return g.trim() === ''
      ? Math.max(effSize * 0.28, measurePx(' ', css))
      : Math.max(effSize * 0.28, measurePx(g, css));
  });
  const totalW = widths.reduce((a, b) => a + b, 0) + Math.max(0, gs.length - 1) * letterSpacingPt;

  let cursor = 0;
  const out: string[] = [];
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    const gw = widths[i];
    const cxLocal = cursor + gw * 0.5;
    cursor += gw + letterSpacingPt;
    if (!g.trim()) continue;
    const s = cxLocal - totalW * 0.5;
    const dDeg = ((s / r) * 180) / Math.PI;
    const degC = isBottom ? degMid - dDeg : degMid + dDeg;
    const rotDeg = isBottom ? degC - 90.0 : degC + 90.0;
    const [px, py] = polarSundial(cx, cy, r, degC);
    const gf = IPA_CHAR_RE.test(g) ? POSTER_IPA_STACK : fontFamily;
    out.push(
      `<text x="0" y="0" transform="translate(${fmtNum(px)} ${fmtNum(py)}) rotate(${fmtNum(rotDeg)})" font-family="${escapeXml(gf)}" font-size="${fmtNum(effSize)}" font-weight="${fontWeight}" fill="${fill}" text-anchor="middle" dominant-baseline="central">${escapeXml(g)}</text>`
    );
  }
  return out.join('');
}

/** Pick the user's primary selected interval tier (Bauhaus supports 1 primary tier). */
function selectPrimaryPhraseTier(tg: TextGrid, intervalTierIndices: number[]): Tier | null {
  for (const idx of intervalTierIndices) {
    if (idx >= 0 && idx < tg.tiers.length) {
      const t = tg.tiers[idx];
      if (t && t.kind === 'intervalTier') return t;
    }
  }
  return null;
}

/** Find covering interval text from a syllable/word tier at time tMid. */
function findCoveringLabel(tier: Tier | null, tMid: number): string {
  if (!tier || tier.kind !== 'intervalTier') return '';
  for (const iv of tier.intervals) {
    if (tMid >= iv.xmin - 1e-4 && tMid <= iv.xmax + 1e-4) {
      const s = resolvePosterText(iv.text);
      if (s && !isSilentOrPauseToken(s)) return s;
    }
  }
  return '';
}

/** Dynamically extract outer-dial Kandinsky markers: user point tier first -> selected checked stops -> primary intervals. */
function extractSundialMarkers(
  tg: TextGrid,
  layout: PolarLayout,
  intervalTierIndices: number[],
  primaryTier: Tier | null
): { markers: SundialMarker[]; mode: 'checked_stops' | 'points' | 'segments'; heading: string } {
  // 1. Active Point Tier takes precedence only when user selected a point tier with points inside the slice
  if (layout.pointTierIdx !== null && layout.points.length > 0) {
    const pts: SundialMarker[] = layout.points.slice(0, 12).map((pt, idx) => {
      const hm = humanizePosterPointMark(pt.rawMark, pt.note);
      const primary = hm.shortTag || hm.primaryTag || `#${idx + 1}`;
      const secondary = hm.detailNote && hm.detailNote !== primary ? hm.detailNote : '';
      return {
        t0: pt.time,
        t1: pt.time,
        tMid: pt.time,
        kind: classifyKandinskyKind(`${pt.rawMark} ${pt.note}`, idx),
        primary,
        secondary,
        phoneme: hm.primaryTag || '',
        isRange: false
      };
    });
    return {
      markers: pts,
      mode: 'points',
      heading: `${(layout.pointTierName || 'LANDMARKS').toUpperCase()}  ·  标点标本表`
    };
  }

  // 2. When no point tier is selected, check selected interval tiers for unreleased stops (-p̚, -t̚, -k̚)
  const selectedTiers = intervalTierIndices
    .filter((idx) => idx >= 0 && idx < tg.tiers.length && tg.tiers[idx].kind === 'intervalTier')
    .map((idx) => tg.tiers[idx]);

  let phoneTier: Tier | null = null;
  let sylTier: Tier | null = null;
  for (const t of selectedTiers) {
    const nm = (t.name || '').toLowerCase();
    if (!phoneTier && (/phone|ipa|音素|音标/.test(nm) || t.intervals.some((iv) => /[ptk]\u031a|p̚|t̚|k̚/.test(iv.text)))) {
      phoneTier = t;
    }
    if (!sylTier && /syl|word|音节|词/.test(nm)) {
      sylTier = t;
    }
  }

  if (phoneTier) {
    const stops: SundialMarker[] = [];
    for (const iv of phoneTier.intervals) {
      if (iv.xmax <= layout.tMin + 1e-6 || iv.xmin >= layout.tMax - 1e-6) continue;
      const raw = resolvePosterText(iv.text);
      if (!/[ptk]\u031a|p̚|t̚|k̚/i.test(raw)) continue;
      const t0 = Math.max(layout.tMin, iv.xmin);
      const t1 = Math.min(layout.tMax, iv.xmax);
      const tMid = 0.5 * (t0 + t1);
      const cov = findCoveringLabel(sylTier ?? primaryTier, tMid);
      const parts = cov.split('_');
      const primary = parts[0] || raw;
      const secondary = parts.length > 1 ? parts[1] : '';
      stops.push({
        t0,
        t1,
        tMid,
        kind: classifyKandinskyKind(raw, stops.length),
        primary,
        secondary,
        phoneme: `/${raw}/`,
        isRange: true
      });
    }
    if (stops.length > 0) {
      return {
        markers: stops.slice(0, 12),
        mode: 'checked_stops',
        heading: 'UNRELEASED STOPS  ·  入声韵尾表'
      };
    }
  }

  // 3. Fallback: key active intervals from primary phrase/word tier
  if (primaryTier && primaryTier.kind === 'intervalTier') {
    const active: Interval[] = primaryTier.intervals.filter(
      (iv) =>
        iv.xmax > layout.tMin + 1e-6 &&
        iv.xmin < layout.tMax - 1e-6 &&
        !isSilentOrPauseToken(iv.text) &&
        !isBreathToken(iv.text)
    );
    const chosen =
      active.length <= 8
        ? active
        : Array.from({ length: 8 }, (_, k) => active[Math.min(active.length - 1, Math.round((k * (active.length - 1)) / 7))]);
    const segs: SundialMarker[] = chosen.map((iv, idx) => {
      const t0 = Math.max(layout.tMin, iv.xmin);
      const t1 = Math.min(layout.tMax, iv.xmax);
      const clean = formatPosterCellText(iv.text, { stripSpeakerTag: true }).replace(/[，。,.!?]+$/, '');
      const parts = clean.split(/\s+/);
      return {
        t0,
        t1,
        tMid: 0.5 * (t0 + t1),
        kind: classifyKandinskyKind(clean, idx),
        primary: parts[0] || clean || `#${idx + 1}`,
        secondary: parts.slice(1).join(' '),
        phoneme: `${(t1 - t0).toFixed(2)}s`,
        isRange: true
      };
    });
    return {
      markers: segs,
      mode: 'segments',
      heading: `${(primaryTier.name || 'SEGMENTS').toUpperCase()}  ·  语段标本表`
    };
  }

  return { markers: [], mode: 'segments', heading: 'SPECIMEN INDEX  ·  声学标本表' };
}

/** Choose clean major & minor tick intervals for arbitrary audio durations. */
function chooseTickSteps(duration: number): { majorStep: number; minorDiv: number } {
  if (duration <= 2.5) return { majorStep: 0.5, minorDiv: 5 };
  if (duration <= 12.0) return { majorStep: 1.0, minorDiv: 4 };
  if (duration <= 26.0) return { majorStep: 2.0, minorDiv: 4 };
  if (duration <= 65.0) return { majorStep: 5.0, minorDiv: 5 };
  if (duration <= 150.0) return { majorStep: 10.0, minorDiv: 5 };
  return { majorStep: 30.0, minorDiv: 6 };
}

export function renderBauhausPosterSvg(params: RenderBauhausParams): {
  svgMarkup: string;
  widthPt: number;
  heightPt: number;
  trimWidthPt: number;
  trimHeightPt: number;
  bleedPt: number;
} {
  const {
    tg,
    layout,
    config,
    autoCopy,
    discRaster,
    waveformBins,
    f0Runs,
    hasAudio,
    audioSampleRate,
    maxFreq,
    previewMode
  } = params;

  const isEmblem = config.framing === 'emblem_1_1';
  const isTransparent = config.bgMode === 'transparent';
  const trimW = 900.0;
  const trimH = isEmblem ? 900.0 : 1200.0;
  const bleed = config.includeBleed ? POSTER_BLEED_PT : 0;
  const widthPt = trimW + 2 * bleed;
  const heightPt = trimH + 2 * bleed;

  const cx = DIAL_CX;
  const cy = DIAL_CY;
  const idPfx = previewMode ? 'pv-b-' : 'ex-b-';

  const tMin = layout.tMin;
  const tMax = layout.tMax;
  const duration = Math.max(1e-4, layout.duration || tMax - tMin);
  const timeToDeg = (t: number): number =>
    DIAL_START_DEG + (Math.max(0, Math.min(1, (t - tMin) / duration)) * DIAL_SWEEP_DEG);

  // Moholy-Nagy -38 deg gnomon axis unit & normal vectors
  const beamRad = (-38.0 * Math.PI) / 180;
  const bux = Math.cos(beamRad);
  const buy = Math.sin(beamRad);
  const bnx = -buy; // points down-right
  const bny = bux;

  // Clip paths & pure-vector halftone patterns (strictly zero <feGaussianBlur> / <feTurbulence>)
  const specClipPath = sectorPathSundial(cx, cy, R_SPEC0, R_SPEC1, DIAL_START_DEG, DIAL_END_DEG);

  // Diagonal sunlit shadow band polygon along -38 deg, signed_n in [0..230], clipped to y >= 320 & frame
  const shS0 = -560.0;
  const shS1 = 920.0;
  const shW = 230.0;
  const shadowPolyPts = [
    [cx + shS0 * bux, cy + shS0 * buy],
    [cx + shS1 * bux, cy + shS1 * buy],
    [cx + shS1 * bux + shW * bnx, cy + shS1 * buy + shW * bny],
    [cx + shS0 * bux + shW * bnx, cy + shS0 * buy + shW * bny]
  ]
    .map(([x, y]) => `${fmtNum(x)},${fmtNum(y)}`)
    .join(' ');

  const defs =
    `<clipPath id="${idPfx}spec-clip"><path d="${specClipPath}"/></clipPath>` +
    `<clipPath id="${idPfx}bh-frame"><rect x="${FRAME_XL}" y="${FRAME_YTOP}" width="${FRAME_XR - FRAME_XL}" height="${fmtNum(trimH - 96)}"/></clipPath>` +
    `<clipPath id="${idPfx}bh-stage-below-hdr"><rect x="${FRAME_XL}" y="320" width="${FRAME_XR - FRAME_XL}" height="${fmtNum(trimH - 368)}"/></clipPath>` +
    `<clipPath id="${idPfx}bh-slab-in"><rect x="148" y="94" width="196" height="82"/></clipPath>` +
    `<clipPath id="${idPfx}bh-slab-out"><rect x="344" y="94" width="434" height="82"/></clipPath>` +
    // Rotated Cobalt halftone pattern (30 deg)
    `<pattern id="${idPfx}bh-ht-blue" width="5.2" height="5.2" patternUnits="userSpaceOnUse" patternTransform="rotate(30)">` +
    `<circle cx="2.6" cy="2.6" r="1.28" fill="${PAL.blue}" fill-opacity="0.22"/>` +
    `</pattern>` +
    // Inner denser Cobalt halftone core
    `<pattern id="${idPfx}bh-ht-blue-hi" width="5.2" height="5.2" patternUnits="userSpaceOnUse" patternTransform="rotate(30)">` +
    `<circle cx="2.6" cy="2.6" r="1.52" fill="${PAL.blue}" fill-opacity="0.16"/>` +
    `</pattern>` +
    // Rotated Cadmium Yellow halftone pattern (52 deg)
    `<pattern id="${idPfx}bh-ht-yellow" width="5.0" height="5.0" patternUnits="userSpaceOnUse" patternTransform="rotate(52)">` +
    `<circle cx="2.5" cy="2.5" r="1.32" fill="${PAL.yellow}" fill-opacity="0.26"/>` +
    `</pattern>` +
    // Rotated Signal Red halftone pattern (15 deg)
    `<pattern id="${idPfx}bh-ht-red" width="5.4" height="5.4" patternUnits="userSpaceOnUse" patternTransform="rotate(15)">` +
    `<circle cx="2.7" cy="2.7" r="1.22" fill="${PAL.red}" fill-opacity="0.18"/>` +
    `</pattern>` +
    // Fine archival cotton paper tooth (pure vector micro-dots)
    `<pattern id="${idPfx}bh-tooth" width="12" height="12" patternUnits="userSpaceOnUse">` +
    `<circle cx="2.4" cy="3.1" r="0.45" fill="#8C7E66" fill-opacity="0.065"/>` +
    `<circle cx="8.9" cy="8.4" r="0.38" fill="#706450" fill-opacity="0.055"/>` +
    `</pattern>`;

  // --------------------------------------------------------------------------
  // LAYER 1: CONSTRUCTIVIST STONE LITHOGRAPHY BACKGROUND
  // --------------------------------------------------------------------------
  const lithoBackdrop = isEmblem
    ? ''
    : `<g id="bauhaus-litho-stage" clip-path="url(#${idPfx}bh-frame)">` +
      // 1a. Upper-right Cobalt rotated halftone 1/4-circle sky sweep anchored at (852, 48)
      `<circle cx="${FRAME_XR}" cy="${FRAME_YTOP}" r="335" fill="url(#${idPfx}bh-ht-blue)" style="mix-blend-mode:multiply"/>` +
      `<circle cx="${FRAME_XR}" cy="${FRAME_YTOP}" r="210" fill="url(#${idPfx}bh-ht-blue-hi)" style="mix-blend-mode:multiply"/>` +
      // 1b. Moholy-Nagy -38 deg sunlit Cadmium Yellow halftone shadow plane (y >= 320)
      `<g clip-path="url(#${idPfx}bh-stage-below-hdr)">` +
      `<polygon points="${shadowPolyPts}" fill="url(#${idPfx}bh-ht-yellow)" style="mix-blend-mode:multiply"/>` +
      `</g>` +
      // 1c. Giant intact Red halftone numeral '02' cleanly inside right margin (hidden in pureVisual)
      (config.pureVisual
        ? ''
        : `<text x="${FRAME_XR - 3}" y="492" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}" font-size="192" font-weight="900" fill="url(#${idPfx}bh-ht-red)" text-anchor="end" letter-spacing="-7" style="mix-blend-mode:multiply">02</text>`) +
      // 1d. Constructivist architectural drafting grid & extended compass arcs
      `<g stroke="${PAL.slate}" stroke-opacity="0.30" stroke-width="0.55" fill="none">` +
      `<line x1="148" y1="${FRAME_YTOP}" x2="148" y2="${FRAME_YBOT}"/>` +
      `<line x1="280" y1="${FRAME_YTOP}" x2="280" y2="${FRAME_YBOT}"/>` +
      `<line x1="605" y1="${FRAME_YTOP}" x2="605" y2="${FRAME_YBOT}"/>` +
      `<line x1="777" y1="${FRAME_YTOP}" x2="777" y2="${FRAME_YBOT}"/>` +
      `<line x1="${FRAME_XL}" y1="322" x2="${FRAME_XR}" y2="322"/>` +
      `<line x1="${FRAME_XL}" y1="740" x2="${FRAME_XR}" y2="740"/>` +
      `<line x1="${FRAME_XL}" y1="920" x2="${FRAME_XR}" y2="920"/>` +
      `<g stroke-dasharray="1.5 4.0">` +
      `<path d="${arcPathSundial(cx, cy, 390, DIAL_START_DEG - 3, DIAL_END_DEG + 3)}"/>` +
      `<path d="${arcPathSundial(cx, cy, 445, DIAL_START_DEG - 3, DIAL_END_DEG + 3)}"/>` +
      `<path d="${arcPathSundial(cx, cy, 505, DIAL_START_DEG - 3, DIAL_END_DEG + 3)}"/>` +
      `</g>` +
      `</g>` +
      `</g>`;

  const paperBgGroup =
    config.bgMode === 'transparent'
      ? ''
      : `<g id="paper-bg">` +
        `<rect x="${fmtNum(-bleed)}" y="${fmtNum(-bleed)}" width="${fmtNum(widthPt)}" height="${fmtNum(heightPt)}" fill="${PAL.paper}"/>` +
        `<rect x="${fmtNum(-bleed)}" y="${fmtNum(-bleed)}" width="${fmtNum(widthPt)}" height="${fmtNum(heightPt)}" fill="url(#${idPfx}bh-tooth)"/>` +
        lithoBackdrop +
        `</g>`;

  // --------------------------------------------------------------------------
  // LAYER 3: POLAR LITHOGRAPHIC SPECTROGRAM, RADIAL WAVEFORM & VERMILION F0
  // --------------------------------------------------------------------------
  const dialBaseParts: string[] = [];
  const acousticParts: string[] = [];

  // 3a. Polar Spectrogram Ring (full 224-deg sweep [-112..+112 deg], full inner-to-outer radial match)
  if (hasAudio && config.showSpectrogram && discRaster?.dataUrl) {
    // discRaster was rasterized centered at (layout.cx, layout.cy), r = BAUHAUS_R_SPEC0..BAUHAUS_R_SPEC1,
    // spanning 12-o'clock [BAUHAUS_START_DEG..BAUHAUS_END_DEG].
    // Rotate midpoint to 0 deg (3 o'clock) and scale uniformly to R_SPEC0..R_SPEC1.
    const specScale = R_SPEC1 / BAUHAUS_R_SPEC1;
    const specRotDeg =
      DIAL_START_DEG + DIAL_SWEEP_DEG * 0.5 - (BAUHAUS_START_DEG + BAUHAUS_TOTAL_DEG * 0.5 - 90.0);
    dialBaseParts.push(
      `<g clip-path="url(#${idPfx}spec-clip)">`,
      isTransparent ? '' : `<path d="${specClipPath}" fill="${PAL.blue}" fill-opacity="0.06"/>`,
      `<g transform="translate(${fmtNum(cx)} ${fmtNum(cy)}) rotate(${fmtNum(specRotDeg)}) scale(${fmtNum(specScale, 4)}) translate(${fmtNum(-layout.cx)} ${fmtNum(-layout.cy)})"${isTransparent ? '' : ' style="mix-blend-mode:multiply"'}>` +
        `<image x="${fmtNum(discRaster.xPt)}" y="${fmtNum(discRaster.yPt)}" width="${fmtNum(discRaster.widthPt)}" height="${fmtNum(discRaster.heightPt)}" href="${discRaster.dataUrl}" preserveAspectRatio="none"/>` +
        `</g>`
    );
    for (let rS = R_SPEC0 + 12; rS < R_SPEC1; rS += 14) {
      dialBaseParts.push(
        `<path d="${arcPathSundial(cx, cy, rS, DIAL_START_DEG, DIAL_END_DEG)}" fill="none" stroke="${PAL.paper}" stroke-opacity="0.16" stroke-width="0.45"/>`
      );
    }
    dialBaseParts.push(`</g>`);
  } else {
    // Spectrogram disabled or no audio: clean Bauhaus architectural concentric guide arcs (zero fake waveforms)
    if (!isTransparent) {
      dialBaseParts.push(`<path d="${specClipPath}" fill="${PAL.sandSoft}" fill-opacity="0.45"/>`);
    }
    for (const frac of [0.25, 0.5, 0.75]) {
      const rGuide = R_SPEC0 + frac * (R_SPEC1 - R_SPEC0);
      dialBaseParts.push(
        `<path d="${arcPathSundial(cx, cy, rGuide, DIAL_START_DEG, DIAL_END_DEG)}" fill="none" stroke="${PAL.sandLine}" stroke-width="0.6" stroke-dasharray="2.0 2.5"/>`
      );
    }
  }

  // Structural rings bounding spectrogram, waveform, sectors & outer dial
  dialBaseParts.push(
    `<path d="${arcPathSundial(cx, cy, R_SPEC0, DIAL_START_DEG, DIAL_END_DEG)}" fill="none" stroke="${PAL.ink}" stroke-width="1.1"/>`,
    `<path d="${arcPathSundial(cx, cy, R_SPEC1, DIAL_START_DEG, DIAL_END_DEG)}" fill="none" stroke="${PAL.ink}" stroke-width="1.0"/>`,
    `<path d="${arcPathSundial(cx, cy, R_WAVE_MID, DIAL_START_DEG, DIAL_END_DEG)}" fill="none" stroke="${PAL.slate}" stroke-opacity="0.68" stroke-width="0.5"/>`,
    `<path d="${arcPathSundial(cx, cy, R_SECT0, DIAL_START_DEG, DIAL_END_DEG)}" fill="none" stroke="${PAL.ink}" stroke-width="0.75"/>`,
    `<path d="${arcPathSundial(cx, cy, R_SECT1, DIAL_START_DEG, DIAL_END_DEG)}" fill="none" stroke="${PAL.ink}" stroke-width="0.75"/>`,
    `<path d="${arcPathSundial(cx, cy, R_DIAL, DIAL_START_DEG, DIAL_END_DEG)}" fill="none" stroke="${PAL.ink}" stroke-width="1.1"/>`
  );

  // 3b. Needle-etched Carbon Black Radial Waveform (r = 214 +/- 17)
  if (hasAudio && config.showWaveform && waveformBins && waveformBins.length >= 4) {
    const nBins = waveformBins.length;
    const step = nBins > 450 ? 2 : 1;
    const wavePaths: string[] = [];
    for (let i = 0; i < nBins; i += step) {
      const [vmin, vmax] = waveformBins[i];
      const rIn = R_WAVE_MID + vmin * R_WAVE_AMP;
      const rOut = R_WAVE_MID + vmax * R_WAVE_AMP;
      if (Math.abs(rOut - rIn) < 0.6) continue;
      const ang = DIAL_START_DEG + (i / Math.max(1, nBins - 1)) * DIAL_SWEEP_DEG;
      const [x0, y0] = polarSundial(cx, cy, rIn, ang);
      const [x1, y1] = polarSundial(cx, cy, rOut, ang);
      wavePaths.push(`M${fmtNum(x0, 1)} ${fmtNum(y0, 1)}L${fmtNum(x1, 1)} ${fmtNum(y1, 1)}`);
    }
    if (wavePaths.length > 0) {
      acousticParts.push(
        `<path d="${wavePaths.join('')}" fill="none" stroke="${PAL.ink}" stroke-opacity="0.78" stroke-width="0.7"/>`
      );
    }
  }

  // 3c. Bold Vermilion F0 Pitch Contour Ribbon (r = 199..230)
  if (hasAudio && config.showPitch && f0Runs.length > 0) {
    for (const run of f0Runs) {
      if (run.length < 2) continue;
      const pts: string[] = [];
      for (let i = 0; i < run.length; i++) {
        const degT = timeToDeg(run[i].t);
        const norm = Math.max(0.02, Math.min(0.98, run[i].normF0));
        const rPt = R_F0_0 + norm * (R_F0_1 - R_F0_0);
        const [px, py] = polarSundial(cx, cy, rPt, degT);
        pts.push(`${i === 0 ? 'M' : 'L'}${fmtNum(px, 1)} ${fmtNum(py, 1)}`);
      }
      acousticParts.push(
        `<path d="${pts.join('')}" fill="none" stroke="${PAL.red}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`
      );
    }
  }

  // --------------------------------------------------------------------------
  // LAYER 4: BAUHAUS PRIMARY-TRIAD PHRASE SECTORS (r = 241..293)
  // --------------------------------------------------------------------------
  const ringsParts: string[] = [];
  const primaryTier = selectPrimaryPhraseTier(tg, config.intervalTierIndices);

  let speechDur = 0;
  let breathDur = 0;
  let silDur = 0;

  if (primaryTier && primaryTier.kind === 'intervalTier') {
    let spokenIdx = 0;
    const rSectMid = 0.5 * (R_SECT0 + R_SECT1);

    for (const iv of primaryTier.intervals) {
      const a = Math.max(tMin, iv.xmin);
      const b = Math.min(tMax, iv.xmax);
      if (b <= a + 1e-6) continue;
      const dt = b - a;
      const a0 = timeToDeg(a);
      const a1 = timeToDeg(b);

      const raw = resolvePosterText(iv.text);
      const isBreath = isBreathToken(raw);
      const isSil = isSilentOrPauseToken(raw);

      if (isBreath || isSil) {
        if (isBreath) breathDur += dt;
        else silDur += dt;

        if (a1 - a0 > 0.6) {
          ringsParts.push(
            `<path d="${arcPathSundial(cx, cy, rSectMid, a0, a1)}" fill="none" stroke="${PAL.slate}" stroke-width="0.9" stroke-dasharray="2.0 2.5"/>`
          );
          if (!config.pureVisual && isBreath && a1 - a0 > 5.0) {
            ringsParts.push(
              renderSundialArcText({
                cx,
                cy,
                r: rSectMid + 10.0,
                deg0: a0,
                deg1: a1,
                text: 'BREATH',
                fontSize: 7.0,
                fontWeight: 700,
                fontFamily: POSTER_MONO_STACK,
                fill: PAL.slate,
                letterSpacingPt: 0.5,
                flipBottom: true
              })
            );
          }
        }
        continue;
      }

      speechDur += dt;
      const colName = TRIAD_CYCLE[spokenIdx % 3];
      spokenIdx++;
      const fillCol = colName === 'red' ? PAL.red : colName === 'yellow' ? PAL.yellow : PAL.blue;
      const textCol = colName === 'yellow' ? PAL.ink : PAL.ivoryKo;

      const secPath = sectorPathSundial(cx, cy, R_SECT0, R_SECT1, a0, a1);
      if (!secPath) continue;

      // Authentic 1pt lithographic misregistration offset (-1, +1); clean opacity on transparent bg
      ringsParts.push(
        `<path d="${secPath}" transform="translate(-1 1)" fill="${fillCol}" ${isTransparent ? 'fill-opacity="0.88"' : 'fill-opacity="0.94" style="mix-blend-mode:multiply"'}/>`,
        `<path d="${secPath}" fill="none" stroke="${PAL.ink}" stroke-opacity="0.82" stroke-width="0.8"/>`
      );

      const cleanLab = formatPosterCellText(iv.text, { stripSpeakerTag: true }).replace(/[，。,.!?]+$/, '');
      if (!config.pureVisual && cleanLab) {
        const gLen = splitGraphemes(cleanLab).length;
        const baseFs = gLen <= 5 ? 16.5 : gLen <= 9 ? 13.8 : 12.2;
        ringsParts.push(
          renderSundialArcText({
            cx,
            cy,
            r: rSectMid,
            deg0: a0,
            deg1: a1,
            text: cleanLab,
            fontSize: baseFs,
            fontWeight: 700,
            fontFamily: POSTER_SANS_STACK,
            fill: textCol,
            letterSpacingPt: 1.0,
            flipBottom: true
          })
        );
      }
    }
  }

  // --------------------------------------------------------------------------
  // LAYER 5: OUTER PRECISION DIAL & KANDINSKY 3-PRIMITIVE MARKERS (r = 305..355)
  // --------------------------------------------------------------------------
  const pointDialParts: string[] = [];

  // 5a. Precision time ticks along R_DIAL = 305 (hidden in pureVisual)
  if (!config.pureVisual) {
    const { majorStep, minorDiv } = chooseTickSteps(duration);
    const minorStep = majorStep / minorDiv;
    const nMinor = Math.floor(duration / minorStep);
    for (let i = 0; i <= nMinor; i++) {
      const relT = i * minorStep;
      const t = tMin + relT;
      if (t > tMax + 1e-5) break;
      const ang = timeToDeg(t);
      const isMaj = i % minorDiv === 0;
      const [x0, y0] = polarSundial(cx, cy, R_DIAL, ang);
      const [x1, y1] = polarSundial(cx, cy, R_DIAL + (isMaj ? 10.0 : 4.5), ang);
      pointDialParts.push(
        `<line x1="${fmtNum(x0)}" y1="${fmtNum(y0)}" x2="${fmtNum(x1)}" y2="${fmtNum(y1)}" stroke="${PAL.ink}" stroke-opacity="0.88" stroke-width="${isMaj ? '1.0' : '0.5'}"/>`
      );
      if (isMaj) {
        const lbl = Number.isInteger(t) ? `${Math.round(t)}s` : `${t.toFixed(1)}s`;
        pointDialParts.push(
          renderSundialArcText({
            cx,
            cy,
            r: R_TICK_LBL,
            deg0: ang - 6.0,
            deg1: ang + 6.0,
            text: lbl,
            fontSize: 8.5,
            fontWeight: 700,
            fontFamily: POSTER_MONO_STACK,
            fill: PAL.slate,
            letterSpacingPt: 0.25,
            flipBottom: true
          })
        );
      }
    }
  }

  // Radial end-cap lines framing the 224 deg sundial
  const endCapOuterR = config.pureVisual ? R_DIAL : R_DIAL + 12.0;
  for (const edgeDeg of [DIAL_START_DEG, DIAL_END_DEG]) {
    const [x0, y0] = polarSundial(cx, cy, R_SPEC0, edgeDeg);
    const [x1, y1] = polarSundial(cx, cy, endCapOuterR, edgeDeg);
    pointDialParts.push(
      `<line x1="${fmtNum(x0)}" y1="${fmtNum(y0)}" x2="${fmtNum(x1)}" y2="${fmtNum(y1)}" stroke="${PAL.ink}" stroke-width="1.1"/>`
    );
  }

  // 5b. Kandinsky 3-Primitive Markers + Horizontal Callout Labels with anti-collision stagger
  const { markers, mode: markerMode, heading: specimenHeading } = extractSundialMarkers(
    tg,
    layout,
    config.intervalTierIndices,
    primaryTier
  );

  if (!config.pureVisual) {
    const placedYs: number[] = [];

    for (const mk of markers) {
      const ang = timeToDeg(mk.tMid);
      const [px0, py0] = polarSundial(cx, cy, R_DIAL + 1.0, ang);
      const [gxRaw, gyRaw] = polarSundial(cx, cy, R_STOP_GLYPH, ang);
      const [bxRaw, byRaw] = polarSundial(cx, cy, R_STOP_GLYPH + 13.0, ang);

      const isTopLeftHorn = ang < -90.0;
      const isBottomLeftHorn = ang > 90.0;

      let gx = gxRaw;
      let gy = gyRaw;
      let by = byRaw;

      if (isTopLeftHorn) {
        // Keep markers strictly right of the left Kandinsky legend (x <= 148) and above the dial top (y <= 384)
        gx = Math.max(166.0, gxRaw);
        by = Math.min(384.0, gyRaw);
      } else if (isBottomLeftHorn) {
        // Keep markers strictly right of bottom-left ACOUSTIC INDEX (x <= 198) and below the dial bottom (y >= 1098)
        gx = Math.max(218.0, gxRaw);
        by = Math.max(1098.0, byRaw);
      }

      // Multi-pass vertical anti-collision stagger, keeping top/bottom horns clear of the dial body
      const minY = isEmblem ? 305.0 : 336.0;
      const maxY = isEmblem ? 1165.0 : 1140.0;
      for (let iter = 0; iter < 6; iter++) {
        let hit = false;
        for (const prevY of placedYs) {
          if (Math.abs(by - prevY) < 15.0) {
            if (isTopLeftHorn) {
              by = Math.max(minY, prevY - 15.5);
            } else if (isBottomLeftHorn) {
              by = Math.min(maxY, prevY + 15.5);
            } else {
              by = by >= prevY ? prevY + 15.5 : prevY - 15.5;
            }
            hit = true;
          }
        }
        if (!hit) break;
      }
      by = Math.max(minY, Math.min(maxY, by));
      placedYs.push(by);

      let tx: number;
      if (isTopLeftHorn || isBottomLeftHorn) {
        // Architectural 2-segment elbow: radial tick along true angle to R_DIAL + 12, then clean leader to safe glyph
        const [bendX, bendY] = polarSundial(cx, cy, R_DIAL + 12.0, ang);
        gy = by;
        tx = gx + 10.0;
        pointDialParts.push(
          `<path d="M ${fmtNum(px0)} ${fmtNum(py0)} L ${fmtNum(bendX)} ${fmtNum(bendY)} L ${fmtNum(gx)} ${fmtNum(gy)}" fill="none" stroke="${PAL.ink}" stroke-opacity="0.78" stroke-width="0.8" stroke-linejoin="round"/>`,
          kandinskyGlyphSvg(gx, gy, mk.kind, 6.0)
        );
      } else {
        tx = Math.max(gx + 10.0, bxRaw + 4.0);
        pointDialParts.push(
          `<line x1="${fmtNum(px0)}" y1="${fmtNum(py0)}" x2="${fmtNum(gx)}" y2="${fmtNum(gy)}" stroke="${PAL.ink}" stroke-opacity="0.78" stroke-width="0.8"/>`,
          kandinskyGlyphSvg(gx, gy, mk.kind, 6.0)
        );
        if (Math.abs(by - gy) > 6.5) {
          pointDialParts.push(
            `<line x1="${fmtNum(gx + 5.0)}" y1="${fmtNum(gy)}" x2="${fmtNum(tx - 3.0)}" y2="${fmtNum(by)}" stroke="${PAL.ink}" stroke-opacity="0.45" stroke-width="0.6"/>`
          );
        }
      }

      const tagCol = mk.kind === 'p' ? PAL.red : mk.kind === 'k' ? PAL.blue : PAL.ink;
      const subLabel =
        markerMode === 'checked_stops'
          ? `${mk.phoneme}${mk.secondary ? ` ${mk.secondary}` : ''}`
          : mk.secondary || mk.phoneme;

      const maxRightX = isEmblem ? 795.0 : by >= 918.0 ? 606.0 : FRAME_XR - 6.0;
      const availTotalW = Math.max(24.0, maxRightX - tx);
      const priMaxW = Math.min(74.0, availTotalW);
      const priTrunc = truncateByGraphemes(mk.primary, priMaxW, `700 11.5px ${POSTER_SANS_STACK}`);
      const priW = measurePx(priTrunc, `700 11.5px ${POSTER_SANS_STACK}`);
      const remForSub = availTotalW - priW - 4.5;
      const subTrunc =
        subLabel && remForSub >= 18.0
          ? truncateByGraphemes(subLabel, Math.min(96.0, remForSub), `600 8.0px ${POSTER_IPA_STACK}`)
          : '';

      pointDialParts.push(
        `<text x="${fmtNum(tx)}" y="${fmtNum(by)}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="11.5" font-weight="700" fill="${PAL.ink}" dominant-baseline="central">${escapeXml(priTrunc)}</text>`
      );
      if (subTrunc) {
        pointDialParts.push(
          `<text x="${fmtNum(tx + priW + 4.5)}" y="${fmtNum(by + 0.5)}" font-family="${escapeXml(POSTER_IPA_STACK)}" font-size="8.0" font-weight="600" fill="${tagCol}" dominant-baseline="central">${escapeXml(subTrunc)}</text>`
        );
      }
    }
  }

  // --------------------------------------------------------------------------
  // LAYER 6: KANDINSKY PRIMARY CORE & MOHOLY-NAGY -38 deg GNOMON BEAM
  // --------------------------------------------------------------------------
  const coreParts: string[] = [];
  const sTailScale = isEmblem ? 0.78 : 1.0;

  // 6a. Kandinsky primary core (Cadmium Yellow disk + Cobalt Blue thick ring -> multiply Weimar olive on paper)
  coreParts.push(
    `<circle cx="${fmtNum(cx + 13.0)}" cy="${fmtNum(cy - 10.0)}" r="46.0" fill="${PAL.yellow}"${isTransparent ? ' fill-opacity="0.88"' : ' style="mix-blend-mode:multiply"'}/>`,
    `<circle cx="${fmtNum(cx - 8.0)}" cy="${fmtNum(cy + 7.0)}" r="59.0" fill="none" stroke="${PAL.blue}" stroke-width="4.25"${isTransparent ? ' stroke-opacity="0.88"' : ' style="mix-blend-mode:multiply"'}/>`
  );

  // 6b. Moholy-Nagy -38 deg Black & Vermilion dual-blade gnomon beam
  const makeBeamPoly = (s0: number, s1: number, nOff: number, thick: number): string => {
    const p0x = cx + s0 * bux + nOff * bnx;
    const p0y = cy + s0 * buy + nOff * bny;
    const p1x = cx + s1 * bux + nOff * bnx;
    const p1y = cy + s1 * buy + nOff * bny;
    return [
      [p0x - 0.5 * thick * bnx, p0y - 0.5 * thick * bny],
      [p1x - 0.5 * thick * bnx, p1y - 0.5 * thick * bny],
      [p1x + 0.5 * thick * bnx, p1y + 0.5 * thick * bny],
      [p0x + 0.5 * thick * bnx, p0y + 0.5 * thick * bny]
    ]
      .map(([x, y]) => `${fmtNum(x)},${fmtNum(y)}`)
      .join(' ');
  };

  // Parallel Signal Vermilion blade below black girder
  coreParts.push(`<polygon points="${makeBeamPoly(-210.0 * sTailScale, 74.0, 9.25, 9.0)}" fill="${PAL.red}"/>`);
  // Primary Carbon Black diagonal girder
  coreParts.push(`<polygon points="${makeBeamPoly(-245.0 * sTailScale, 110.0, 0.0, 7.0)}" fill="${PAL.ink}"/>`);
  // Parallel delicate drafting hairline above girder
  coreParts.push(
    `<line x1="${fmtNum(cx - 230.0 * sTailScale * bux - 8.0 * bnx)}" y1="${fmtNum(cy - 230.0 * sTailScale * buy - 8.0 * bny)}" x2="${fmtNum(cx + 125.0 * bux - 8.0 * bnx)}" y2="${fmtNum(cy + 125.0 * buy - 8.0 * bny)}" stroke="${PAL.ink}" stroke-width="0.8"/>`
  );

  // Central sundial pivot spindle + reverse-knockout center eyelet (transparent cutout in transparent mode)
  if (config.bgMode === 'transparent') {
    const spindleEvenOdd =
      `M ${fmtNum(cx - 9.0)} ${fmtNum(cy)} a 9 9 0 1 0 18 0 a 9 9 0 1 0 -18 0 ` +
      `M ${fmtNum(cx - 3.25)} ${fmtNum(cy)} a 3.25 3.25 0 1 0 6.5 0 a 3.25 3.25 0 1 0 -6.5 0 Z`;
    coreParts.push(`<path d="${spindleEvenOdd}" fill="${PAL.ink}" fill-rule="evenodd"/>`);
  } else {
    coreParts.push(
      `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="9.0" fill="${PAL.ink}"/>`,
      `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="3.25" fill="${PAL.ivoryKo}"/>`
    );
  }

  // --------------------------------------------------------------------------
  // LAYER 2 & LAYER 7: 1923 WEIMAR HEADER, LEFT RAIL LEGEND, ACOUSTIC INDEX & SPECIMEN TABLE
  // --------------------------------------------------------------------------
  let editorialGroup = '';
  if (!isEmblem && !config.pureVisual) {
    const edParts: string[] = [];

    const titleStr = (config.copy.title.trim() || autoCopy.title || 'ACOUSTIC SUNDIAL').toUpperCase();
    const quoteStr = config.copy.subtitle.trim() || autoCopy.centerQuote || autoCopy.subtitle;
    const srKhz = audioSampleRate > 0 ? `${Math.round(audioSampleRate / 1000)} KHZ` : 'NO AUDIO';
    const metaRight = autoCopy.sideLabel || `${duration.toFixed(2)}s · ${srKhz}`;

    // --- LAYER 2: 1923 WEIMAR CONSTRUCTIVIST HEADER (y = 48..322) ---
    edParts.push(
      // Top & bottom perimeter rules
      `<rect x="${FRAME_XL}" y="${FRAME_YTOP}" width="${FRAME_XR - FRAME_XL}" height="2" fill="${PAL.ink}"/>`,
      `<rect x="${FRAME_XL}" y="${FRAME_YBOT - 2}" width="${FRAME_XR - FRAME_XL}" height="2" fill="${PAL.ink}"/>`,
      // Left Cadmium Yellow vertical anchor column (x = 48..148, y = 48..322) + vertical mono stamp
      `<rect x="${FRAME_XL}" y="${FRAME_YTOP}" width="100" height="274" fill="${PAL.yellow}"${isTransparent ? ' fill-opacity="0.92"' : ' style="mix-blend-mode:multiply"'}/>`,
      `<text x="98" y="185" transform="rotate(-90 98 185)" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="8.0" font-weight="700" letter-spacing="1.2" fill="${PAL.ink}" text-anchor="middle" dominant-baseline="central">TGRID  ·  BAUHAUS SONOGRAM  ·  NO. 02</text>`,
      // Top metadata strip
      `<text x="161" y="69" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="8.0" font-weight="700" letter-spacing="0.8" fill="${PAL.ink}">WEIMAR 1923 / 2026</text>`,
      `<text x="768" y="69" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="8.0" font-weight="600" letter-spacing="0.5" fill="${PAL.slate}" text-anchor="end">${escapeXml(truncateByGraphemes(metaRight, 390, `600 8px ${POSTER_MONO_STACK}`))}</text>`,
      // Top-right Signal Vermilion seal block ('02' reverse-knockout)
      `<rect x="782" y="${FRAME_YTOP}" width="70" height="59" fill="${PAL.red}"${isTransparent ? ' fill-opacity="0.92"' : ' style="mix-blend-mode:multiply"'}/>`,
      `<text x="817" y="78" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}" font-size="38" font-weight="900" letter-spacing="-1.0" fill="${PAL.ivoryKo}" text-anchor="middle" dominant-baseline="central">02</text>`,
      // Vertical modernist Chinese title '包豪斯日晷' along right rail (x = 782..852)
      ...['包', '豪', '斯', '日', '晷'].map(
        (ch, idx) =>
          `<text x="817" y="${fmtNum(138 + idx * 36.5)}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="30" font-weight="800" fill="${PAL.ink}" text-anchor="middle" dominant-baseline="central">${ch}</text>`
      ),
      // Solid Carbon Black slab + Boolean Polarity-Flip monumental 'BAUHAUS'
      `<rect x="148" y="94" width="196" height="82" fill="${PAL.ink}"/>`,
      `<text x="160" y="160" clip-path="url(#${idPfx}bh-slab-in)" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}" font-size="72" font-weight="900" letter-spacing="-1.5" fill="${PAL.ivoryKo}">BAUHAUS</text>`,
      `<text x="160" y="160" clip-path="url(#${idPfx}bh-slab-out)" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}" font-size="72" font-weight="900" letter-spacing="-1.5" fill="${PAL.ink}">BAUHAUS</text>`,
      // Monumental 'SUNDIAL'
      `<text x="160" y="240" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}" font-size="72" font-weight="900" letter-spacing="-1.5" fill="${PAL.ink}">SUNDIAL</text>`,
      // Dynamic subtitle & quote anchored below SUNDIAL
      `<text x="161" y="275" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="8.6" font-weight="700" letter-spacing="0.5" fill="${PAL.blue}">${escapeXml(truncateByGraphemes(titleStr, 595, `700 8.6px ${POSTER_MONO_STACK}`))}</text>`,
      `<text x="161" y="294" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="11.8" font-weight="700" letter-spacing="0.4" fill="${PAL.ink}" fill-opacity="0.92">${escapeXml(truncateByGraphemes(quoteStr, 595, `700 11.8px ${POSTER_SANS_STACK}`))}</text>`,
      // Heavy full-width Black & Red double girders (y = 308 / 318)
      `<rect x="${FRAME_XL}" y="308" width="${FRAME_XR - FRAME_XL}" height="8" fill="${PAL.ink}"/>`,
      `<rect x="${FRAME_XL}" y="318" width="${FRAME_XR - FRAME_XL}" height="4" fill="${PAL.red}"/>`
    );

    // --- LAYER 7a: LEFT VERTICAL RAIL KANDINSKY LEGEND (x = 48..148, y = 359..520) ---
    const byKind = (k: KandinskyKind): string => {
      const items = markers
        .filter((m) => m.kind === k)
        .map((m) => m.primary)
        .filter(Boolean);
      const uniq = Array.from(new Set(items)).slice(0, 3);
      return uniq.length > 0 ? uniq.join(' · ') : '—';
    };

    const legendHdr = markerMode === 'checked_stops' ? 'CHECKED CODA' : 'KANDINSKY KEY';
    const legendItems: Array<{ kind: KandinskyKind; label: string; ex: string }> =
      markerMode === 'checked_stops'
        ? [
            { kind: 'p', label: '-p̚  BILABIAL', ex: byKind('p') },
            { kind: 't', label: '-t̚  ALVEOLAR', ex: byKind('t') },
            { kind: 'k', label: '-k̚  VELAR', ex: byKind('k') }
          ]
        : [
            { kind: 'p', label: 'SQUARE · RED', ex: byKind('p') },
            { kind: 't', label: 'TRIANGLE · YEL', ex: byKind('t') },
            { kind: 'k', label: 'CIRCLE · BLUE', ex: byKind('k') }
          ];

    edParts.push(
      `<text x="${FRAME_XL}" y="366" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.5" font-weight="700" letter-spacing="0.5" fill="${PAL.ink}">${legendHdr}</text>`,
      `<text x="${FRAME_XL}" y="378" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="6.5" font-weight="600" letter-spacing="0.4" fill="${PAL.slate}">KANDINSKY TRIAD</text>`
    );

    legendItems.forEach((item, i) => {
      const ky = 398 + i * 36;
      edParts.push(
        kandinskyGlyphSvg(FRAME_XL + 7.0, ky + 4.0, item.kind, 5.5),
        `<text x="${FRAME_XL + 18}" y="${fmtNum(ky + 2)}" font-family="${escapeXml(POSTER_IPA_STACK)}" font-size="8.0" font-weight="700" fill="${PAL.ink}" dominant-baseline="central">${escapeXml(truncateByGraphemes(item.label, 78, `700 8.0px ${POSTER_IPA_STACK}`))}</text>`,
        `<text x="${FRAME_XL + 18}" y="${fmtNum(ky + 15)}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="8.4" font-weight="700" fill="${PAL.slate}" dominant-baseline="central">${escapeXml(truncateByGraphemes(item.ex, 78, `700 8.4px ${POSTER_SANS_STACK}`))}</text>`
      );
    });

    // --- LAYER 7b: BOTTOM-LEFT ACOUSTIC INDEX (x = 48..198, y = 1030..1138) ---
    const totalTracked = Math.max(1e-4, speechDur + breathDur + silDur);
    const speechPct = (speechDur / totalTracked) * 100;
    const breathPct = (breathDur / totalTracked) * 100;
    const silPct = (silDur / totalTracked) * 100;

    const totalIntervals = primaryTier ? countActiveIntervals(primaryTier, tMin, tMax) : 0;

    const statLines = [
      `SPEECH  ${speechPct.toFixed(1).padStart(4, ' ')}% · ${speechDur.toFixed(2)}s`,
      `BREATH  ${breathPct.toFixed(1).padStart(4, ' ')}% · ${breathDur.toFixed(2)}s`,
      `SILENCE ${silPct.toFixed(1).padStart(4, ' ')}% · ${silDur.toFixed(2)}s`,
      hasAudio
        ? `AUDIO 0–${(maxFreq / 1000).toFixed(0)} KHZ · ${srKhz}${f0Runs.length > 0 ? ` · ${f0Runs.length} F0` : ''}`
        : `TIMELINE ${duration.toFixed(2)}s · NO AUDIO`,
      `${totalIntervals} INTERVALS · ${markers.length} MARKERS`
    ];

    edParts.push(
      `<text x="${FRAME_XL}" y="1036" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.5" font-weight="700" letter-spacing="0.5" fill="${PAL.ink}">ACOUSTIC INDEX</text>`
    );
    statLines.forEach((sl, i) => {
      const safeStat = truncateByGraphemes(sl, 150, `500 7.0px ${POSTER_MONO_STACK}`);
      edParts.push(
        `<text x="${FRAME_XL}" y="${fmtNum(1051 + i * 13.5)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.0" font-weight="500" letter-spacing="0.2" fill="${PAL.slate}">${escapeXml(safeStat)}</text>`
      );
    });

    // --- LAYER 7c: LOWER-RIGHT BAUHAUS SPECIMEN TABLE (x = 615..852, y = 930..1142) ---
    const xT = 615.0;
    edParts.push(
      `<line x1="${xT}" y1="930" x2="${FRAME_XR}" y2="930" stroke="${PAL.ink}" stroke-width="1.5"/>`,
      `<text x="${xT}" y="946" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="9.5" font-weight="700" letter-spacing="0.4" fill="${PAL.ink}">${escapeXml(truncateByGraphemes(specimenHeading, FRAME_XR - xT, `700 9.5px ${POSTER_SANS_STACK}`))}</text>`
    );

    const tableRows = markers.slice(0, 6);
    if (tableRows.length === 0) {
      edParts.push(
        `<line x1="${xT}" y1="963" x2="${FRAME_XR}" y2="963" stroke="${PAL.ink}" stroke-opacity="0.82" stroke-width="0.5"/>`,
        `<text x="${xT}" y="982" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.6" font-weight="600" fill="${PAL.slate}">NO MARKERS IN ACTIVE WINDOW</text>`
      );
    } else {
      for (let i = 0; i <= tableRows.length; i++) {
        const ruleY = 963 + i * 24;
        edParts.push(
          `<line x1="${xT}" y1="${ruleY}" x2="${FRAME_XR}" y2="${ruleY}" stroke="${PAL.ink}" stroke-opacity="0.82" stroke-width="0.5"/>`
        );
      }

      const hasAnySecondary = tableRows.some((r) => Boolean(r.secondary));
      const xCol1 = xT + 16.0;
      const xCol2 = hasAnySecondary ? xCol1 + 74.0 : xCol1 + 82.0;
      const col1MaxW = xCol2 - xCol1 - 8.0;
      const xCol3 = xCol2 + 50.0;
      const col2MaxW = xCol3 - xCol2 - 6.0;

      tableRows.forEach((st, i) => {
        const rowMidY = 975 + i * 24;
        const tagCol = st.kind === 'p' ? PAL.red : st.kind === 'k' ? PAL.blue : PAL.ink;
        const timeStr = st.isRange
          ? `${st.t0.toFixed(2)}–${st.t1.toFixed(2)}s`
          : `${st.tMid.toFixed(2)}s`;
        const timeW = measurePx(timeStr, `500 7.4px ${POSTER_MONO_STACK}`);
        const colRightLimit = FRAME_XR - timeW - 6.0;

        const priDisp = truncateByGraphemes(st.primary, col1MaxW, `700 10.6px ${POSTER_SANS_STACK}`);
        const secDisp =
          hasAnySecondary && st.secondary
            ? truncateByGraphemes(st.secondary, col2MaxW, `500 7.8px ${POSTER_MONO_STACK}`)
            : '';
        const phStartX = hasAnySecondary ? xCol3 : xCol2;
        const phMaxW = Math.max(18.0, colRightLimit - phStartX);
        const phDisp = st.phoneme
          ? truncateByGraphemes(st.phoneme, phMaxW, `600 8.2px ${POSTER_IPA_STACK}`)
          : '';

        edParts.push(
          kandinskyGlyphSvg(xT + 6.0, rowMidY, st.kind, 4.25),
          `<text x="${fmtNum(xCol1)}" y="${rowMidY}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="10.6" font-weight="700" fill="${PAL.ink}" dominant-baseline="central">${escapeXml(priDisp)}</text>`,
          secDisp
            ? `<text x="${fmtNum(xCol2)}" y="${rowMidY}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.8" fill="${PAL.slate}" dominant-baseline="central">${escapeXml(secDisp)}</text>`
            : '',
          phDisp
            ? `<text x="${fmtNum(phStartX)}" y="${rowMidY}" font-family="${escapeXml(POSTER_IPA_STACK)}" font-size="8.2" font-weight="600" fill="${tagCol}" dominant-baseline="central">${escapeXml(phDisp)}</text>`
            : '',
          `<text x="${FRAME_XR}" y="${rowMidY}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.4" fill="${PAL.slate}" text-anchor="end" dominant-baseline="central">${escapeXml(timeStr)}</text>`
        );
      });
    }

    // Archival Bauhaus colophon
    const footerStr = config.copy.footer?.trim() || 'BAUHAUS ARCHIVE · WEIMAR RAG 300G';
    edParts.push(
      `<text x="${xT}" y="1136" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="6.5" font-weight="700" letter-spacing="0.25" fill="${PAL.red}">${escapeXml(truncateByGraphemes(footerStr, FRAME_XR - xT, `700 6.5px ${POSTER_MONO_STACK}`))}</text>`
    );

    editorialGroup = `<g id="editorial-copy">${edParts.join('')}</g>`;
  }

  // 1:1 Emblem Mode: optically center & scale the asymmetric [-112..+112 deg] sundial + -38 deg gnomon inside 900x900
  const dialTransformOpen = isEmblem
    ? `<g transform="translate(450 450) scale(1.04) translate(${fmtNum(-(cx + 96.0))} ${fmtNum(-cy)})">`
    : '';
  const dialTransformClose = isEmblem ? '</g>' : '';

  const printMarksGroup = config.includeBleed ? renderPrintMarksSvg(trimW, trimH, bleed) : '';

  const svgMarkup =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtNum(widthPt)}pt" height="${fmtNum(heightPt)}pt" viewBox="${fmtNum(-bleed)} ${fmtNum(-bleed)} ${fmtNum(widthPt)} ${fmtNum(heightPt)}">` +
    `<defs>${defs}</defs>` +
    paperBgGroup +
    dialTransformOpen +
    `<g id="dial-base">${dialBaseParts.join('')}</g>` +
    `<g id="acoustic-traces">${acousticParts.join('')}</g>` +
    `<g id="interval-rings">${ringsParts.join('')}</g>` +
    `<g id="point-dial">${pointDialParts.join('')}</g>` +
    `<g id="gnomon-core">${coreParts.join('')}</g>` +
    dialTransformClose +
    editorialGroup +
    printMarksGroup +
    `</svg>`;

  return { svgMarkup, widthPt, heightPt, trimWidthPt: trimW, trimHeightPt: trimH, bleedPt: bleed };
}
