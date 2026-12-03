import type { TextGrid, Tier } from '../../bridge/types';
import { measurePx, splitGraphemes } from '../../layout/richText';
import {
  IPA_CHAR_RE,
  POSTER_CJK_SERIF_STACK,
  POSTER_DISPLAY_SANS_STACK,
  POSTER_IPA_STACK,
  POSTER_MONO_STACK,
  POSTER_SANS_STACK,
  VINYL_END_DEG,
  VINYL_R_VINYL_EDGE,
  VINYL_START_DEG,
  VINYL_TOTAL_DEG,
  escapeXml,
  fmtNum,
  formatPosterCellText,
  humanizePosterPointMark,
  isAuxiliaryVadTier,
  isSilentOrPauseToken,
  polarPtVinyl,
  renderPrintMarksSvg,
  resolvePosterText,
  svgArcPathVinyl,
  truncateByGraphemes
} from './polarSolver';
import {
  POSTER_BLEED_PT,
  type PolarDiscRasterResult,
  type PolarLayout,
  type PosterAutoCopy,
  type PosterConfig
} from './types';

// Disciplined 3-spot-ink Swiss archival palette (exact match to render_vinyl_poster.py)
const COL = {
  paper: '#F0ECE4',
  paperInner: '#F5F2EB',
  paperEdge: '#EAE4D8',
  ink: '#1B1918',
  vermilion: '#C83B23',
  prussian: '#244662',
  ochre: '#C39E61',
  slate: '#6E6760',
  ivory: '#EFEAE1',
  metal: '#D6D1C7',
  metalDark: '#7C766D',
  gold: '#D49A3A'
} as const;

type AcousticRegime = 'speech' | 'whisper' | 'breath' | 'sil';

interface UtteranceEntry {
  t0: number;
  t1: number;
  rawLabel: string;
  label: string;
  isBreath: boolean;
  regime: AcousticRegime;
  secondaryText: string;
}

interface TelemetryBar {
  name: string;
  pct: number;
  durS: number;
  style: 'vermilion' | 'prussian' | 'slate' | 'outline';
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

function renderCottonFibersPath(w: number, h: number, bleed: number): string {
  const rng = mulberry32(20260606);
  const segs: string[] = [];
  const xMin = -bleed + 10;
  const xSpan = w + 2 * bleed - 20;
  const yMin = -bleed + 10;
  const ySpan = h + 2 * bleed - 20;
  for (let i = 0; i < 320; i++) {
    const x0 = xMin + rng() * xSpan;
    const y0 = yMin + rng() * ySpan;
    const ln = 2.8 + rng() * 6.5;
    const ang = rng() * Math.PI;
    const x1 = x0 + ln * Math.cos(ang);
    const y1 = y0 + ln * Math.sin(ang);
    segs.push(`M${fmtNum(x0, 1)} ${fmtNum(y0, 1)}L${fmtNum(x1, 1)} ${fmtNum(y1, 1)}`);
  }
  return segs.join('');
}

function linearTimeToDeg(t: number, tMin: number, duration: number): number {
  const frac = Math.max(0, Math.min(1, (t - tMin) / Math.max(1e-6, duration)));
  return VINYL_START_DEG + frac * VINYL_TOTAL_DEG;
}

/**
 * Renders grapheme-by-grapheme curved text centered at `centerDeg` along radius `r`.
 * Automatically flips reading direction in the lower hemisphere so labels never appear upside down.
 */
function renderCurvedArcTextSvg(opts: {
  cx: number;
  cy: number;
  r: number;
  centerDeg: number;
  text: string;
  fontSize: number;
  fontWeight: number | string;
  fontFamily: string;
  fill: string;
  fillOpacity?: number;
  letterSpacing?: number;
  maxArcDeg?: number;
  flipBottom?: boolean;
}): string {
  const {
    cx,
    cy,
    r,
    centerDeg,
    text,
    fontSize,
    fontWeight,
    fontFamily,
    fill,
    fillOpacity = 1,
    letterSpacing = 0.5,
    maxArcDeg,
    flipBottom = true
  } = opts;
  if (!text || r <= 1) return '';

  const centerRad = (centerDeg * Math.PI) / 180;
  const lowerHemi = flipBottom && Math.sin(centerRad) > 0.02;
  const rEff = lowerHemi ? r + fontSize * 0.04 : r;

  let effSize = fontSize;
  let dispText = text;
  const maxArcPx =
    maxArcDeg && maxArcDeg > 0 ? Math.max(8, ((maxArcDeg * Math.PI) / 180) * rEff) : Infinity;

  const measureTotal = (s: string, fs: number): { gs: string[]; ws: number[]; total: number } => {
    const gs = splitGraphemes(s);
    const ws = gs.map((g) => {
      const gf = IPA_CHAR_RE.test(g) ? POSTER_IPA_STACK : fontFamily;
      return Math.max(fs * 0.28, measurePx(g, `${fontWeight} ${fs.toFixed(1)}px ${gf}`));
    });
    const total = ws.reduce((a, b) => a + b, 0) + Math.max(0, gs.length - 1) * letterSpacing;
    return { gs, ws, total };
  };

  let measured = measureTotal(dispText, effSize);
  if (measured.total > maxArcPx) {
    const ratio = maxArcPx / measured.total;
    if (ratio >= 0.62) {
      effSize = Math.max(5.2, fontSize * ratio);
      measured = measureTotal(dispText, effSize);
    } else {
      effSize = Math.max(5.4, fontSize * 0.72);
      dispText = truncateByGraphemes(
        dispText,
        maxArcPx,
        `${fontWeight} ${effSize.toFixed(1)}px ${fontFamily}`
      );
      measured = measureTotal(dispText, effSize);
    }
  }

  const { gs, ws, total } = measured;
  if (!gs.length) return '';

  const opAttr = fillOpacity < 0.999 ? ` fill-opacity="${fmtNum(fillOpacity, 2)}"` : '';
  const parts: string[] = [];
  let cursor = 0;

  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    const gw = ws[i];
    const localMid = cursor + gw * 0.5;
    cursor += gw + letterSpacing;
    if (g.trim() === '') continue;

    const offsetPx = localMid - total * 0.5;
    const dDeg = ((offsetPx / rEff) * 180) / Math.PI;
    const deg = lowerHemi ? centerDeg - dDeg : centerDeg + dDeg;
    const [px, py] = polarPtVinyl(cx, cy, rEff, deg);
    const rotDeg = deg + (lowerHemi ? -90 : 90);
    const gf = IPA_CHAR_RE.test(g) ? POSTER_IPA_STACK : fontFamily;

    parts.push(
      `<text x="0" y="0" transform="translate(${fmtNum(px)} ${fmtNum(py)}) rotate(${fmtNum(rotDeg)})" font-family="${escapeXml(gf)}" font-size="${fmtNum(effSize, 1)}" font-weight="${fontWeight}" fill="${fill}"${opAttr} text-anchor="middle" dominant-baseline="central">${escapeXml(g)}</text>`
    );
  }
  return parts.join('');
}

/**
 * Dieter Rams / Braun SK4 straight-wand tonearm docked cleanly in the 12 o'clock open wedge,
 * touching the 0.00s lead-in groove (exact 0.5x port of _render_braun_tonearm_layers).
 */
function renderBraunTonearmSvg(cx: number, cy: number, rDisc: number): string {
  const pivX = cx - 21.0;
  const pivY = cy - rDisc - 77.0; // (429, 280) at 900x1200
  const [tipX, tipY] = polarPtVinyl(cx, cy, rDisc - 2.0, VINYL_START_DEG);

  const dx = tipX - pivX;
  const dy = tipY - pivY;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;

  const hsAng = Math.atan2(uy, ux) + (14.0 * Math.PI) / 180;
  const hux = Math.cos(hsAng);
  const huy = Math.sin(hsAng);
  const hnx = -huy;
  const hny = hux;

  const hsLen = 20.0;
  const wristX = tipX - hux * hsLen;
  const wristY = tipY - huy * hsLen;

  const wdx = wristX - pivX;
  const wdy = wristY - pivY;
  const wlen = Math.hypot(wdx, wdy) || 1;
  const wux = wdx / wlen;
  const wuy = wdy / wlen;
  const wnx = -wuy;
  const wny = wux;

  const polyStr = (pts: Array<[number, number]>): string =>
    pts.map(([x, y]) => `${fmtNum(x)},${fmtNum(y)}`).join(' ');

  // Counterweight cylinder behind pivot
  const c0x = pivX - wux * 15.0;
  const c0y = pivY - wuy * 15.0;
  const c1x = pivX - wux * 31.0;
  const c1y = pivY - wuy * 31.0;
  const cwPoly = polyStr([
    [c0x + wnx * 5.5, c0y + wny * 5.5],
    [c1x + wnx * 5.5, c1y + wny * 5.5],
    [c1x - wnx * 5.5, c1y - wny * 5.5],
    [c0x - wnx * 5.5, c0y - wny * 5.5]
  ]);

  // Tapered monolithic Braun headshell
  const hsPoly = polyStr([
    [wristX + hnx * 2.0, wristY + hny * 2.0],
    [wristX + hux * 5.0 + hnx * 3.75, wristY + huy * 5.0 + hny * 3.75],
    [wristX + hux * (hsLen - 2.0) + hnx * 2.6, wristY + huy * (hsLen - 2.0) + hny * 2.6],
    [wristX + hux * (hsLen - 2.0) - hnx * 2.6, wristY + huy * (hsLen - 2.0) - hny * 2.6],
    [wristX + hux * 5.0 - hnx * 3.75, wristY + huy * 5.0 - hny * 3.75],
    [wristX - hnx * 2.0, wristY - hny * 2.0]
  ]);

  // Wand endpoints & counterweight calibration groove
  const wandStartX = pivX - wux * 16.0;
  const wandStartY = pivY - wuy * 16.0;
  const wandEndX = wristX + wux * 1.0;
  const wandEndY = wristY + wuy * 1.0;

  const metalStartX = pivX - wux * 14.0;
  const metalStartY = pivY - wuy * 14.0;

  const mx = pivX - wux * 20.5;
  const my = pivY - wuy * 20.5;

  return (
    `<g id="braun-tonearm">` +
    // Subtle physical offset drop shadow (pure vector, zero feGaussianBlur)
    `<g transform="translate(1.5 2.0)" opacity="0.16">` +
    `<circle cx="${fmtNum(pivX)}" cy="${fmtNum(pivY)}" r="13.2" fill="${COL.ink}"/>` +
    `<polygon points="${cwPoly}" fill="${COL.ink}"/>` +
    `<line x1="${fmtNum(wandStartX)}" y1="${fmtNum(wandStartY)}" x2="${fmtNum(wandEndX)}" y2="${fmtNum(wandEndY)}" stroke="${COL.ink}" stroke-width="3.0" stroke-linecap="round"/>` +
    `<polygon points="${hsPoly}" fill="${COL.ink}"/>` +
    `</g>` +
    // Charcoal structural body (turret, counterweight, wand casing, headshell)
    `<circle cx="${fmtNum(pivX)}" cy="${fmtNum(pivY)}" r="13.0" fill="${COL.ink}"/>` +
    `<polygon points="${cwPoly}" fill="${COL.ink}"/>` +
    `<polygon points="${hsPoly}" fill="${COL.ink}"/>` +
    `<line x1="${fmtNum(wandStartX)}" y1="${fmtNum(wandStartY)}" x2="${fmtNum(wandEndX)}" y2="${fmtNum(wandEndY)}" stroke="${COL.ink}" stroke-width="2.6" stroke-linecap="round"/>` +
    // Brushed metallic aluminum wand core, gimbal ring, center cap & counterweight index line
    `<line x1="${fmtNum(metalStartX)}" y1="${fmtNum(metalStartY)}" x2="${fmtNum(wristX)}" y2="${fmtNum(wristY)}" stroke="${COL.metal}" stroke-width="1.2" stroke-linecap="round" stroke-opacity="0.9"/>` +
    `<circle cx="${fmtNum(pivX)}" cy="${fmtNum(pivY)}" r="8.0" fill="none" stroke="${COL.metal}" stroke-width="1.1" stroke-opacity="0.88"/>` +
    `<circle cx="${fmtNum(pivX)}" cy="${fmtNum(pivY)}" r="2.75" fill="${COL.metal}" fill-opacity="0.92"/>` +
    `<line x1="${fmtNum(mx + wnx * 5.25)}" y1="${fmtNum(my + wny * 5.25)}" x2="${fmtNum(mx - wnx * 5.25)}" y2="${fmtNum(my - wny * 5.25)}" stroke="${COL.metal}" stroke-width="1.1" stroke-opacity="0.88"/>` +
    // Vermilion stylus tracking tip docked on 0.00s lead-in groove
    `<circle cx="${fmtNum(tipX)}" cy="${fmtNum(tipY)}" r="1.8" fill="${COL.vermilion}"/>` +
    `</g>`
  );
}

function classifyVadLabel(raw: string): AcousticRegime {
  const s = resolvePosterText(raw).toLowerCase();
  if (!s || isSilentOrPauseToken(s)) return 'sil';
  if (/whisper|fric|sibil|轻声|耳语|气声/.test(s)) return 'whisper';
  if (/breath|inhale|exhale|sigh|cough|tsk|换气|吸气|叹气/.test(s)) return 'breath';
  return 'speech';
}

function isBreathRawLabel(raw: string): boolean {
  const s = resolvePosterText(raw).toLowerCase();
  return /^\[?(?:breath|inhale|exhale|sigh)\]?$/.test(s) || s === '(换气)';
}

function extractAcousticModel(
  tg: TextGrid,
  layout: PolarLayout,
  config: PosterConfig
): {
  vadTier: Tier | null;
  primaryTier: Tier | null;
  secondaryTier: Tier | null;
  secondaryIsIpa: boolean;
  utterances: UtteranceEntry[];
  telemetryBars: TelemetryBar[];
  totalPrimaryCount: number;
  totalSecondaryCount: number;
} {
  const tMin = layout.tMin;
  const tMax = layout.tMax;
  const duration = Math.max(0.01, tMax - tMin);

  const hasIntervalRings = config.intervalTierIndices.length > 0 && layout.rings.length > 0;

  // 1. Locate optional VAD tier anywhere in TextGrid (only when interval tiers are active)
  const vadTier = hasIntervalRings ? (tg.tiers.find((t) => isAuxiliaryVadTier(t)) ?? null) : null;

  // 2. Respect user's chosen tier order from layout.rings (up to 2 tiers), with zero fallback to tier 0
  const primaryRing = hasIntervalRings ? layout.rings[0] : null;
  const primaryTier = primaryRing ? tg.tiers[primaryRing.tierIdx] : null;

  const secondaryRing = hasIntervalRings ? (layout.rings[1] ?? null) : null;
  const secondaryTier = secondaryRing ? tg.tiers[secondaryRing.tierIdx] : null;
  const secondaryIsIpa = Boolean(secondaryRing?.isIpaLike);

  const regimeAtTime = (tMid: number, rawLabel: string): AcousticRegime => {
    if (isBreathRawLabel(rawLabel)) return 'breath';
    if (vadTier) {
      for (const iv of vadTier.intervals) {
        if (tMid >= iv.xmin - 1e-3 && tMid <= iv.xmax + 1e-3) {
          return classifyVadLabel(iv.text);
        }
      }
    }
    return classifyVadLabel(rawLabel);
  };

  // 3. Build utterance entries with grouped secondary tier (IPA / phonemes)
  const utterances: UtteranceEntry[] = [];
  let totalSecondaryCount = 0;

  if (secondaryTier) {
    for (const iv of secondaryTier.intervals) {
      const a = Math.max(tMin, iv.xmin);
      const b = Math.min(tMax, iv.xmax);
      if (b <= a + 1e-6) continue;
      if (!isSilentOrPauseToken(iv.text) && !isBreathRawLabel(iv.text)) {
        totalSecondaryCount++;
      }
    }
  }

  if (primaryTier) {
    const stripSpk = /speaker|说话人|spk|甲|乙/i.test(primaryTier.name || '');
    for (const iv of primaryTier.intervals) {
      const a = Math.max(tMin, iv.xmin);
      const b = Math.min(tMax, iv.xmax);
      if (b <= a + 1e-6) continue;
      const raw = resolvePosterText(iv.text);
      if (!raw || isSilentOrPauseToken(raw)) continue;

      const isBreath = isBreathRawLabel(raw);
      const label = isBreath
        ? 'BREATH'
        : formatPosterCellText(raw, { stripSpeakerTag: stripSpk }) || raw;
      if (!label) continue;

      const tMid = 0.5 * (a + b);
      const regime = regimeAtTime(tMid, raw);

      let secondaryText = '';
      if (!isBreath && secondaryTier) {
        const subTokens: string[] = [];
        for (const sub of secondaryTier.intervals) {
          const sMid = 0.5 * (sub.xmin + sub.xmax);
          if (sMid < a - 1e-3 || sMid > b + 1e-3) continue;
          const sRaw = resolvePosterText(sub.text);
          if (!sRaw || isSilentOrPauseToken(sRaw) || sRaw.startsWith('[')) continue;
          const sFmt = formatPosterCellText(sRaw, { dropPureParalinguistic: true });
          if (sFmt) subTokens.push(sFmt);
        }
        if (subTokens.length > 0) {
          secondaryText = secondaryIsIpa ? `/${subTokens.join(' ')}/` : subTokens.join(' ');
        }
      }

      utterances.push({
        t0: a,
        t1: b,
        rawLabel: raw,
        label,
        isBreath,
        regime,
        secondaryText
      });
    }
  }

  // 4. Compute dynamic acoustic telemetry bars (4 proportional bars)
  const totals: Record<AcousticRegime, number> = { speech: 0, whisper: 0, breath: 0, sil: 0 };
  if (vadTier) {
    for (const iv of vadTier.intervals) {
      const a = Math.max(tMin, iv.xmin);
      const b = Math.min(tMax, iv.xmax);
      if (b <= a + 1e-6) continue;
      const reg = classifyVadLabel(iv.text);
      totals[reg] += b - a;
    }
  } else if (primaryTier) {
    let activeTotal = 0;
    for (const u of utterances) {
      const dt = Math.max(0, u.t1 - u.t0);
      totals[u.regime] += dt;
      activeTotal += dt;
    }
    totals.sil = Math.max(0, duration - activeTotal);
  } else {
    totals.sil = duration;
  }

  const accounted = totals.speech + totals.whisper + totals.breath + totals.sil;
  const denom = Math.max(duration, accounted, 1e-6);

  const telemetryBars: TelemetryBar[] = [
    {
      name: 'VOICED SPEECH',
      pct: (totals.speech / denom) * 100,
      durS: totals.speech,
      style: 'vermilion'
    },
    {
      name: 'WHISPER / FRIC',
      pct: (totals.whisper / denom) * 100,
      durS: totals.whisper,
      style: 'prussian'
    },
    {
      name: 'BREATH INTAKE',
      pct: (totals.breath / denom) * 100,
      durS: totals.breath,
      style: 'slate'
    },
    {
      name: 'ROOM SILENCE',
      pct: (totals.sil / denom) * 100,
      durS: totals.sil,
      style: 'outline'
    }
  ];

  return {
    vadTier,
    primaryTier,
    secondaryTier,
    secondaryIsIpa,
    utterances,
    telemetryBars,
    totalPrimaryCount: utterances.filter((u) => !u.isBreath).length,
    totalSecondaryCount
  };
}

/**
 * Fallback procedural deep-charcoal vinyl disc when no audio spectrogram raster is provided:
 * concentric micro-grooves + subtle anisotropic butterfly specular highlights.
 */
function renderProceduralVinylDiscSvg(
  cx: number,
  cy: number,
  rDisc: number,
  rLabel: number,
  idPfx: string
): string {
  const parts: string[] = [];
  parts.push(
    `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(rDisc)}" fill="#161413" stroke="#2D2926" stroke-width="1.2"/>`,
    `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(rDisc - 2.2)}" fill="none" stroke="rgba(255,250,242,0.10)" stroke-width="0.6"/>`
  );

  // Anisotropic butterfly sheen wedges at -38 deg and +142 deg
  for (const ang of [-38, 142]) {
    const [x1, y1] = polarPtVinyl(cx, cy, rDisc - 1, ang - 24);
    const [x2, y2] = polarPtVinyl(cx, cy, rDisc - 1, ang + 24);
    const [ix2, iy2] = polarPtVinyl(cx, cy, rLabel + 2, ang + 24);
    const [ix1, iy1] = polarPtVinyl(cx, cy, rLabel + 2, ang - 24);
    const d =
      `M${fmtNum(x1)} ${fmtNum(y1)}` +
      `A${fmtNum(rDisc - 1)} ${fmtNum(rDisc - 1)} 0 0 1 ${fmtNum(x2)} ${fmtNum(y2)}` +
      `L${fmtNum(ix2)} ${fmtNum(iy2)}` +
      `A${fmtNum(rLabel + 2)} ${fmtNum(rLabel + 2)} 0 0 0 ${fmtNum(ix1)} ${fmtNum(iy1)}Z`;
    parts.push(`<path d="${d}" fill="url(#${idPfx}vinyl-sheen)"/>`);
  }

  // Concentric micro-grooves (r = rLabel + 12 .. rDisc - 5)
  for (let r = rLabel + 12; r <= rDisc - 5; r += 2.6) {
    const isBandBreak = Math.abs(r - (rLabel + 24)) < 1.4 || Math.abs(r - (rDisc - 24)) < 1.4;
    const op = isBandBreak ? 0.24 : r % 5.2 < 2.6 ? 0.085 : 0.045;
    parts.push(
      `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(r, 1)}" fill="none" stroke="#EAE2D3" stroke-opacity="${fmtNum(op, 3)}" stroke-width="${isBandBreak ? '0.65' : '0.4'}"/>`
    );
  }
  return parts.join('');
}

export interface RenderVinylParams {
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

export function renderVinylPosterSvg(params: RenderVinylParams): {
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
  const trimW = 900.0;
  const trimH = isEmblem ? 900.0 : 1200.0;
  const bleed = config.includeBleed ? POSTER_BLEED_PT : 0;
  const widthPt = trimW + 2 * bleed;
  const heightPt = trimH + 2 * bleed;

  const idPfx = previewMode ? 'pv-v-' : 'ex-v-';

  // Exact 0.5x geometry from render_vinyl_poster.py (1800x2400 -> 900x1200)
  const xL = 48.0;
  const xR = 852.0;
  const yStageTop = 238.0;
  const yStageBot = 1003.0;
  const cx = 450.0;
  const cy = isEmblem ? 462.0 : 621.0;
  const rDisc = 264.0;
  const rLabel = 85.0;
  const rHole = 7.75;

  // Astrolabe radii (exact 0.5x)
  const rOrbit = rDisc + 12.0; // 276
  const rVad = rDisc + 23.0; // 287
  const rTickLbl = rDisc + 37.0; // 301
  const rUtt = rDisc + 59.0; // 323
  const rIpa = rDisc + 80.0; // 344
  const rOuterRef = rDisc + 94.0; // 358

  // In emblem 1:1 mode, scale the dial + astrolabe + tonearm cleanly inside 900x900
  const emblemScale = isEmblem ? 0.99 : 1.0;

  const tMin = layout.tMin;
  const tMax = layout.tMax;
  const duration = Math.max(0.01, tMax - tMin);

  const model = extractAcousticModel(tg, layout, config);
  const hasSpecActive = hasAudio && config.showSpectrogram;
  const hasWaveActive = hasAudio && config.showWaveform && Boolean(waveformBins && waveformBins.length >= 4);
  const hasPitchActive = hasAudio && config.showPitch && f0Runs.length > 0;

  // --------------------------------------------------------------------------
  // <defs>: Radial paper, soft contact shadow, rotated C2 halftone patterns, clips
  // (STRICTLY ZERO <feGaussianBlur> / <feTurbulence>!)
  // --------------------------------------------------------------------------
  const defs = [
    `<radialGradient id="${idPfx}paper-grad" gradientUnits="userSpaceOnUse" cx="${fmtNum(cx)}" cy="${fmtNum(cy - 20)}" r="780">`,
    `<stop offset="0%" stop-color="${COL.paperInner}"/>`,
    `<stop offset="72%" stop-color="${COL.paper}"/>`,
    `<stop offset="100%" stop-color="${COL.paperEdge}"/>`,
    `</radialGradient>`,
    // Subtle physical contact shadow beneath the 180g LP
    `<radialGradient id="${idPfx}disc-shadow" gradientUnits="userSpaceOnUse" cx="${fmtNum(cx + 4)}" cy="${fmtNum(cy + 6)}" r="${fmtNum(rDisc + 12)}">`,
    `<stop offset="0%" stop-color="${COL.ink}" stop-opacity="0.17"/>`,
    `<stop offset="91%" stop-color="${COL.ink}" stop-opacity="0.15"/>`,
    `<stop offset="96%" stop-color="${COL.ink}" stop-opacity="0.06"/>`,
    `<stop offset="100%" stop-color="${COL.ink}" stop-opacity="0"/>`,
    `</radialGradient>`,
    // Butterfly anisotropic vinyl specular gradient (fallback & subtle sheen)
    `<radialGradient id="${idPfx}vinyl-sheen" gradientUnits="userSpaceOnUse" cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(rDisc)}">`,
    `<stop offset="32%" stop-color="#FFF9EE" stop-opacity="0.02"/>`,
    `<stop offset="68%" stop-color="#FFF9EE" stop-opacity="0.09"/>`,
    `<stop offset="100%" stop-color="#FFF9EE" stop-opacity="0.02"/>`,
    `</radialGradient>`,
    // Rotated C2 halftone patterns (30 deg Prussian, 60 deg Ochre, 45 deg Slate/Wave, 15 deg Vermilion)
    `<pattern id="${idPfx}ht-prussian" width="4.8" height="4.8" patternUnits="userSpaceOnUse" patternTransform="rotate(30)">`,
    `<circle cx="2.4" cy="2.4" r="0.98" fill="${COL.prussian}" fill-opacity="0.135"/>`,
    `</pattern>`,
    `<pattern id="${idPfx}ht-prussian-wave" width="4.2" height="4.2" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">`,
    `<circle cx="2.1" cy="2.1" r="1.05" fill="${COL.prussian}" fill-opacity="0.165"/>`,
    `</pattern>`,
    `<pattern id="${idPfx}ht-ochre" width="4.8" height="4.8" patternUnits="userSpaceOnUse" patternTransform="rotate(60)">`,
    `<circle cx="2.4" cy="2.4" r="1.08" fill="${COL.ochre}" fill-opacity="0.185"/>`,
    `</pattern>`,
    `<pattern id="${idPfx}ht-slate" width="5.2" height="5.2" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">`,
    `<circle cx="2.6" cy="2.6" r="1.15" fill="${COL.slate}" fill-opacity="0.14"/>`,
    `</pattern>`,
    `<pattern id="${idPfx}ht-red" width="5.2" height="5.2" patternUnits="userSpaceOnUse" patternTransform="rotate(15)">`,
    `<circle cx="2.6" cy="2.6" r="1.15" fill="${COL.vermilion}" fill-opacity="0.15"/>`,
    `</pattern>`,
    `<pattern id="${idPfx}paper-tooth" width="12" height="12" patternUnits="userSpaceOnUse">`,
    `<circle cx="2.4" cy="3.2" r="0.42" fill="#7D7364" fill-opacity="0.06"/>`,
    `<circle cx="8.6" cy="9.1" r="0.36" fill="#635A4E" fill-opacity="0.05"/>`,
    `</pattern>`,
    `<clipPath id="${idPfx}stage-clip"><rect x="${fmtNum(xL)}" y="${fmtNum(yStageTop)}" width="${fmtNum(xR - xL)}" height="${fmtNum(yStageBot - yStageTop)}"/></clipPath>`,
    `<clipPath id="${idPfx}disc-clip"><circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(rDisc)}"/></clipPath>`
  ].join('');

  // --------------------------------------------------------------------------
  // #paper-bg + Middle Swiss Lithographic Stage (y = 238..1003)
  // --------------------------------------------------------------------------
  let swissLithoStage = '';
  if (!isEmblem) {
    const lithoParts: string[] = [];

    // 1. Asymmetric quadrant rotated halftone tonal fields
    lithoParts.push(
      `<rect x="${fmtNum(cx)}" y="${fmtNum(yStageTop)}" width="${fmtNum(xR - cx)}" height="${fmtNum(cy - yStageTop)}" fill="url(#${idPfx}ht-prussian)"/>`,
      `<rect x="${fmtNum(xL)}" y="${fmtNum(cy)}" width="${fmtNum(cx - xL)}" height="${fmtNum(yStageBot - cy)}" fill="url(#${idPfx}ht-ochre)"/>`
    );

    // 2. Giant halftone lithographic monograms ('A' top-left, '01' bottom-right complete & unclipped)
    lithoParts.push(
      `<text x="${fmtNum(xL - 6)}" y="${fmtNum(yStageTop + 188)}" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}" font-size="235" font-weight="900" fill="url(#${idPfx}ht-slate)">A</text>`,
      `<text x="${fmtNum(xR - 4)}" y="${fmtNum(yStageBot - 10)}" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}" font-size="176" font-weight="900" letter-spacing="-7" text-anchor="end" fill="url(#${idPfx}ht-red)">01</text>`
    );

    // 3. Real horizontal linear ghost waveform horizon running behind the vinyl disc at y = cy
    if (hasWaveActive && waveformBins) {
      const nB = waveformBins.length;
      const spanW = xR - xL;
      const ampPt = 74.0;
      const topPts: string[] = [];
      const botPts: string[] = [];
      const rmsUp: string[] = [];
      const rmsDn: string[] = [];

      for (let i = 0; i < nB; i++) {
        const px = xL + (i / Math.max(1, nB - 1)) * spanW;
        const [vmin, vmax] = waveformBins[i];
        topPts.push(`${i === 0 ? 'M' : 'L'}${fmtNum(px, 1)} ${fmtNum(cy - vmax * ampPt, 1)}`);
        botPts.push(`L${fmtNum(px, 1)} ${fmtNum(cy - vmin * ampPt, 1)}`);
        const env = Math.min(1, Math.max(Math.abs(vmin), Math.abs(vmax)));
        const rmsY = 6.0 + env * 82.0;
        rmsUp.push(`${i === 0 ? 'M' : 'L'}${fmtNum(px, 1)} ${fmtNum(cy - rmsY, 1)}`);
        rmsDn.push(`${i === 0 ? 'M' : 'L'}${fmtNum(px, 1)} ${fmtNum(cy + rmsY, 1)}`);
      }
      botPts.reverse();
      lithoParts.push(
        `<path d="${topPts.join('')}${botPts.join('')}Z" fill="url(#${idPfx}ht-prussian-wave)"/>`,
        `<path d="${rmsUp.join('')}" fill="none" stroke="${COL.vermilion}" stroke-opacity="0.18" stroke-width="0.6"/>`,
        `<path d="${rmsDn.join('')}" fill="none" stroke="${COL.vermilion}" stroke-opacity="0.18" stroke-width="0.6"/>`
      );
    } else {
      // Subtle acoustic horizon line when no audio is loaded
      lithoParts.push(
        `<line x1="${fmtNum(xL)}" y1="${fmtNum(cy - 6)}" x2="${fmtNum(xR)}" y2="${fmtNum(cy - 6)}" stroke="${COL.vermilion}" stroke-opacity="0.14" stroke-width="0.5"/>`,
        `<line x1="${fmtNum(xL)}" y1="${fmtNum(cy + 6)}" x2="${fmtNum(xR)}" y2="${fmtNum(cy + 6)}" stroke="${COL.vermilion}" stroke-opacity="0.14" stroke-width="0.5"/>`
      );
    }

    // 4. Concentric acoustic wavefront rings, quadrant dashed axes, modular crosshairs & corner L-brackets
    const crossPts: Array<[number, number]> = [
      [xL + 14, yStageTop + 14],
      [xR - 14, yStageTop + 14],
      [xL + 14, yStageBot - 14],
      [xR - 14, yStageBot - 14],
      [xL + 14, cy],
      [xR - 14, cy],
      [xL + 201, yStageTop + 14],
      [xR - 201, yStageTop + 14],
      [xL + 201, yStageBot - 14],
      [xR - 201, yStageBot - 14]
    ];
    const crossPath = crossPts
      .map(
        ([px, py]) =>
          `M${fmtNum(px - 4)} ${fmtNum(py)}H${fmtNum(px + 4)}M${fmtNum(px)} ${fmtNum(py - 4)}V${fmtNum(py + 4)}`
      )
      .join('');

    const b = 9.0;
    const bracketPath =
      `M${fmtNum(xL)} ${fmtNum(yStageTop + 0.5 + b)}V${fmtNum(yStageTop + 0.5)}H${fmtNum(xL + b)}` +
      `M${fmtNum(xR)} ${fmtNum(yStageTop + 0.5 + b)}V${fmtNum(yStageTop + 0.5)}H${fmtNum(xR - b)}` +
      `M${fmtNum(xL)} ${fmtNum(yStageBot - 0.5 - b)}V${fmtNum(yStageBot - 0.5)}H${fmtNum(xL + b)}` +
      `M${fmtNum(xR)} ${fmtNum(yStageBot - 0.5 - b)}V${fmtNum(yStageBot - 0.5)}H${fmtNum(xR - b)}`;

    lithoParts.push(
      `<g fill="none" stroke="${COL.slate}" stroke-opacity="0.34">`,
      `<line x1="${fmtNum(xL)}" y1="${fmtNum(cy)}" x2="${fmtNum(xR)}" y2="${fmtNum(cy)}" stroke-width="0.45" stroke-dasharray="1.5 3"/>`,
      `<line x1="${fmtNum(cx)}" y1="${fmtNum(yStageTop)}" x2="${fmtNum(cx)}" y2="${fmtNum(yStageBot)}" stroke-width="0.45" stroke-dasharray="1.5 3"/>`,
      `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="385" stroke-width="0.45" stroke-dasharray="1 4"/>`,
      `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="427.5" stroke-width="0.45"/>`,
      `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="470" stroke-width="0.45" stroke-dasharray="2 5"/>`,
      `<path d="${crossPath}" stroke-width="0.55"/>`,
      `<path d="${bracketPath}" stroke-width="0.72"/>`,
      `</g>`,
      // Vermilion registration bullseyes at top-right & bottom-left corners
      `<g fill="none" stroke="${COL.vermilion}" stroke-opacity="0.76" stroke-width="0.6">`,
      `<circle cx="${fmtNum(xR - 14)}" cy="${fmtNum(yStageTop + 14)}" r="2.75"/>`,
      `<circle cx="${fmtNum(xL + 14)}" cy="${fmtNum(yStageBot - 14)}" r="2.75"/>`,
      `</g>`,
      `<circle cx="${fmtNum(xR - 14)}" cy="${fmtNum(yStageTop + 14)}" r="0.85" fill="${COL.vermilion}" fill-opacity="0.8"/>`,
      `<circle cx="${fmtNum(xL + 14)}" cy="${fmtNum(yStageBot - 14)}" r="0.85" fill="${COL.vermilion}" fill-opacity="0.8"/>`
    );

    // 5. Corner & vertical acoustic side annotations
    if (!config.pureVisual) {
      const leftEdgeTxt = hasSpecActive
        ? `FREQ 0–${Math.round(maxFreq).toLocaleString('en-US')} HZ · LINEAR RADIAL`
        : hasAudio
          ? 'SPECTROGRAM OFF · PRESSED DISC'
          : 'TEXTGRID ONLY · NO AUDIO';
      const rightEdgeTxt = hasPitchActive
        ? 'F0 CONTOUR · AUTOCORRELATION'
        : 'RADIAL ASTROLABE · 324° TIME ARC';
      const bottomEdgeTxt = hasWaveActive
        ? `LINEAR TIME-DOMAIN GHOST · ${tMin.toFixed(2)}–${tMax.toFixed(2)}s`
        : `TIME ARC · ${tMin.toFixed(2)}–${tMax.toFixed(2)}s`;

      lithoParts.push(
        `<g font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="6.5" letter-spacing="0.5" fill="${COL.slate}" fill-opacity="0.58">`,
        `<text x="${fmtNum(xR - 24)}" y="${fmtNum(yStageTop + 15)}" text-anchor="end">ANECHOIC WAVEFRONT · 324°</text>`,
        `<text x="${fmtNum(xL + 24)}" y="${fmtNum(yStageBot - 12)}" text-anchor="start">${escapeXml(bottomEdgeTxt)}</text>`,
        `<text x="0" y="0" transform="translate(${fmtNum(xL + 11)} ${fmtNum(cy - 120)}) rotate(-90)" text-anchor="middle">${escapeXml(leftEdgeTxt)}</text>`,
        `<text x="0" y="0" transform="translate(${fmtNum(xR - 11)} ${fmtNum(cy + 120)}) rotate(90)" text-anchor="middle">${escapeXml(rightEdgeTxt)}</text>`,
        `</g>`
      );
    }

    swissLithoStage = `<g id="swiss-litho-stage" clip-path="url(#${idPfx}stage-clip)">${lithoParts.join('')}</g>`;
  }

  const paperBgGroup =
    config.bgMode === 'transparent'
      ? ''
      : `<g id="paper-bg">` +
        `<rect x="${fmtNum(-bleed)}" y="${fmtNum(-bleed)}" width="${fmtNum(widthPt)}" height="${fmtNum(heightPt)}" fill="url(#${idPfx}paper-grad)"/>` +
        `<rect x="${fmtNum(-bleed)}" y="${fmtNum(-bleed)}" width="${fmtNum(widthPt)}" height="${fmtNum(heightPt)}" fill="url(#${idPfx}paper-tooth)"/>` +
        `<path d="${renderCottonFibersPath(trimW, trimH, bleed)}" fill="none" stroke="rgba(97,87,71,0.032)" stroke-width="0.34"/>` +
        swissLithoStage +
        `</g>`;

  // --------------------------------------------------------------------------
  // #dial-base: Monumental 180g Vinyl Disc (rDisc = 264) + Vermilion Center Label (rLabel = 85)
  // --------------------------------------------------------------------------
  const dialBaseParts: string[] = [];

  // Subtle physical contact shadow beneath the 180g LP
  dialBaseParts.push(
    `<circle cx="${fmtNum(cx + 4)}" cy="${fmtNum(cy + 6)}" r="${fmtNum(rDisc + 12)}" fill="url(#${idPfx}disc-shadow)"/>`
  );

  // Vinyl Disc surface (only render spectrogram raster when showSpectrogram is enabled and audio is loaded)
  const useSpecRaster = hasSpecActive && Boolean(discRaster?.dataUrl);
  if (useSpecRaster && discRaster) {
    // Scale discRaster (whose inner disc radius is VINYL_R_VINYL_EDGE = 144) to fill rDisc = 264 cleanly
    const scaleFactor = rDisc / VINYL_R_VINYL_EDGE;
    const imgW = discRaster.widthPt * scaleFactor;
    const imgH = discRaster.heightPt * scaleFactor;
    const imgX = cx - imgW * 0.5;
    const imgY = cy - imgH * 0.5;
    dialBaseParts.push(
      `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(rDisc)}" fill="#161413"/>`,
      `<image x="${fmtNum(imgX)}" y="${fmtNum(imgY)}" width="${fmtNum(imgW)}" height="${fmtNum(imgH)}" href="${discRaster.dataUrl}" preserveAspectRatio="none" clip-path="url(#${idPfx}disc-clip)"/>`,
      // Delicate outer rim bevel & subtle groove micro-sheen
      `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(rDisc - 0.5)}" fill="none" stroke="#2D2926" stroke-width="1.0"/>`,
      `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(rDisc - 2.2)}" fill="none" stroke="rgba(255,250,242,0.12)" stroke-width="0.5"/>`
    );
  } else {
    dialBaseParts.push(renderProceduralVinylDiscSvg(cx, cy, rDisc, rLabel, idPfx));
  }

  // Acoustic overlays engraved onto the 264pt vinyl disc (F0 filament + polar waveform track)
  const acousticParts: string[] = [];
  const scaleToDisc = rDisc / VINYL_R_VINYL_EDGE;

  // Lead-in & lead-out subtle golden radial cuts
  for (const ed of [VINYL_START_DEG, VINYL_END_DEG]) {
    const [x0, y0] = polarPtVinyl(cx, cy, rLabel + 12, ed);
    const [x1, y1] = polarPtVinyl(cx, cy, rDisc - 5, ed);
    acousticParts.push(
      `<line x1="${fmtNum(x0)}" y1="${fmtNum(y0)}" x2="${fmtNum(x1)}" y2="${fmtNum(y1)}" stroke="${COL.gold}" stroke-opacity="0.34" stroke-width="0.55"/>`
    );
  }

  // Engraved polar needle waveform ring
  if (hasWaveActive && waveformBins) {
    const nBins = waveformBins.length;
    const rWaveMid = useSpecRaster ? 73.75 * scaleToDisc : rDisc - 16.0;
    const rWaveAmp = useSpecRaster ? 5.2 * scaleToDisc : 9.0;
    const outerPts: string[] = [];
    const innerPts: string[] = [];
    for (let k = 0; k < nBins; k++) {
      const [vmin, vmax] = waveformBins[k];
      const angK = VINYL_START_DEG + ((k + 0.5) / nBins) * VINYL_TOTAL_DEG;
      const [ox, oy] = polarPtVinyl(cx, cy, rWaveMid + vmax * rWaveAmp, angK);
      const [ix, iy] = polarPtVinyl(cx, cy, rWaveMid + vmin * rWaveAmp, angK);
      outerPts.push(`${k === 0 ? 'M' : 'L'}${fmtNum(ox, 1)} ${fmtNum(oy, 1)}`);
      innerPts.push(`L${fmtNum(ix, 1)} ${fmtNum(iy, 1)}`);
    }
    innerPts.reverse();
    acousticParts.push(
      `<path d="${svgArcPathVinyl(cx, cy, rWaveMid, VINYL_START_DEG, VINYL_END_DEG)}" fill="none" stroke="rgba(235,214,174,0.22)" stroke-width="0.45"/>`,
      `<path d="${outerPts.join('')}${innerPts.join('')}Z" fill="rgba(242,216,158,0.88)"/>`
    );
  }

  // Engraved F0 pitch filament
  if (hasPitchActive) {
    const rF0In = useSpecRaster ? 84.0 * scaleToDisc : rLabel + 24.0;
    const rF0Out = useSpecRaster ? 133.5 * scaleToDisc : rDisc - 32.0;
    for (const run of f0Runs) {
      if (run.length < 2) continue;
      const pts: string[] = [];
      for (let i = 0; i < run.length; i++) {
        const angF = linearTimeToDeg(run[i].t, tMin, duration);
        const rF = rF0In + run[i].normF0 * (rF0Out - rF0In);
        const [px, py] = polarPtVinyl(cx, cy, rF, angF);
        pts.push(`${i === 0 ? 'M' : 'L'}${fmtNum(px, 1)} ${fmtNum(py, 1)}`);
      }
      const d = pts.join('');
      acousticParts.push(
        `<path d="${d}" fill="none" stroke="rgba(16,14,12,0.85)" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>`,
        `<path d="${d}" fill="none" stroke="#FFF8E8" stroke-opacity="0.72" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
        `<path d="${d}" fill="none" stroke="#5CE1FF" stroke-opacity="0.96" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/>`
      );
    }
  }

  // Warm Vermilion Center Record Label (rLabel = 85, even-odd annulus so spindle hole is hollow when transparent!)
  const labelAnnulusPath =
    `M ${fmtNum(cx - rLabel)} ${fmtNum(cy)} ` +
    `a ${fmtNum(rLabel)} ${fmtNum(rLabel)} 0 1 0 ${fmtNum(2 * rLabel)} 0 ` +
    `a ${fmtNum(rLabel)} ${fmtNum(rLabel)} 0 1 0 ${fmtNum(-2 * rLabel)} 0 ` +
    `M ${fmtNum(cx - rHole)} ${fmtNum(cy)} ` +
    `a ${fmtNum(rHole)} ${fmtNum(rHole)} 0 1 0 ${fmtNum(2 * rHole)} 0 ` +
    `a ${fmtNum(rHole)} ${fmtNum(rHole)} 0 1 0 ${fmtNum(-2 * rHole)} 0 Z`;

  const srKhzShort =
    hasAudio && audioSampleRate > 0
      ? `${(audioSampleRate / 1000).toFixed(1)} KHZ`
      : hasAudio
        ? 'AUDIO'
        : 'TEXTGRID ONLY';
  const rawTitle = config.copy.title.trim() || autoCopy.title || '声纹唱片';
  const labelZhTitle = truncateByGraphemes(rawTitle, 96, `700 12px ${POSTER_CJK_SERIF_STACK}`);
  const labelCatRaw = autoCopy.centerQuote ? `01 / ${autoCopy.centerQuote}` : '01 / VOICEPRINT';
  const labelCat = truncateByGraphemes(
    labelCatRaw.toUpperCase(),
    112,
    `700 8.5px ${POSTER_DISPLAY_SANS_STACK}`
  );
  const labelDurStr = hasAudio
    ? `${duration.toFixed(2).padStart(5, '0')}s · ${srKhzShort} · MONO`
    : `${duration.toFixed(2).padStart(5, '0')}s · TEXTGRID ONLY`;

  dialBaseParts.push(
    `<path d="${labelAnnulusPath}" fill="${COL.vermilion}" fill-rule="evenodd"/>`,
    // Outer ring (rLabel - 4.5) and inner ring hugging spindle hole (r = 15)
    `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(rLabel - 4.5)}" fill="none" stroke="${COL.ink}" stroke-opacity="0.34" stroke-width="0.7"/>`,
    `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="15" fill="none" stroke="${COL.ink}" stroke-opacity="0.34" stroke-width="0.6"/>`,
    // Horizontal center hairline rules flanking the spindle
    `<line x1="${fmtNum(cx - 56)}" y1="${fmtNum(cy)}" x2="${fmtNum(cx - 19)}" y2="${fmtNum(cy)}" stroke="${COL.ivory}" stroke-opacity="0.72" stroke-width="0.6"/>`,
    `<line x1="${fmtNum(cx + 19)}" y1="${fmtNum(cy)}" x2="${fmtNum(cx + 56)}" y2="${fmtNum(cy)}" stroke="${COL.ivory}" stroke-opacity="0.72" stroke-width="0.6"/>`
  );

  if (!config.pureVisual) {
    dialBaseParts.push(
      // Curved ivory knockout perimeter typography
      renderCurvedArcTextSvg({
        cx,
        cy,
        r: rLabel - 11.0,
        centerDeg: -90,
        text: 'TGRID ACOUSTIC ARCHIVE · PRESSING 01',
        fontSize: 6.5,
        fontWeight: 500,
        fontFamily: POSTER_MONO_STACK,
        fill: COL.ivory,
        fillOpacity: 0.92,
        letterSpacing: 0.75,
        maxArcDeg: 148,
        flipBottom: true
      }),
      renderCurvedArcTextSvg({
        cx,
        cy,
        r: rLabel - 11.0,
        centerDeg: 90,
        text: 'VOICED SPEECH · BREATH · SIBILANT · WHISPER',
        fontSize: 6.0,
        fontWeight: 500,
        fontFamily: POSTER_MONO_STACK,
        fill: COL.ivory,
        fillOpacity: 0.92,
        letterSpacing: 0.55,
        maxArcDeg: 150,
        flipBottom: true
      }),
      // Center stacked ivory knockout typography
      `<text x="${fmtNum(cx)}" y="${fmtNum(cy - 39)}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="8.5" font-weight="600" letter-spacing="0.7" fill="${COL.ivory}" fill-opacity="0.94" text-anchor="middle" dominant-baseline="central">SIDE A · 33 ⅓ RPM</text>`,
      `<text x="${fmtNum(cx)}" y="${fmtNum(cy - 24)}" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="12" font-weight="700" letter-spacing="1.5" fill="${COL.ivory}" fill-opacity="0.95" text-anchor="middle" dominant-baseline="central">${escapeXml(labelZhTitle)}</text>`,
      `<text x="${fmtNum(cx)}" y="${fmtNum(cy + 24)}" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}" font-size="8.5" font-weight="700" letter-spacing="0.6" fill="${COL.ivory}" fill-opacity="0.94" text-anchor="middle" dominant-baseline="central">${escapeXml(labelCat)}</text>`,
      `<text x="${fmtNum(cx)}" y="${fmtNum(cy + 37)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="6.0" letter-spacing="0.25" fill="${COL.ivory}" fill-opacity="0.88" text-anchor="middle" dominant-baseline="central">${escapeXml(labelDurStr)}</text>`
    );
  }

  dialBaseParts.push(
    // Reverse-knockout spindle hole + charcoal rim
    `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(rHole)}" fill="${config.bgMode === 'transparent' ? 'none' : COL.paper}" stroke="${COL.ink}" stroke-opacity="0.75" stroke-width="1.3"/>`
  );

  // --------------------------------------------------------------------------
  // #astrolabe-rings: Open Swiss Archival Astrolabe Outer Ring (ZERO solid donut blocks!)
  // --------------------------------------------------------------------------
  const astroParts: string[] = [];

  // Fine orbit rail (rOrbit = 276) & outer reference hairline (rOuterRef = 358)
  astroParts.push(
    `<path d="${svgArcPathVinyl(cx, cy, rOrbit, VINYL_START_DEG, VINYL_END_DEG)}" fill="none" stroke="${COL.slate}" stroke-opacity="0.85" stroke-width="0.6"/>`,
    `<path d="${svgArcPathVinyl(cx, cy, rOuterRef, VINYL_START_DEG, VINYL_END_DEG)}" fill="none" stroke="${COL.slate}" stroke-opacity="0.46" stroke-width="0.45"/>`
  );

  // Adaptive precision time ticks along rOrbit = 276
  const majorStep =
    duration <= 8
      ? 1.0
      : duration <= 20
        ? 2.0
        : duration <= 60
          ? 5.0
          : duration <= 180
            ? 15.0
            : Math.ceil(duration / 10);
  const minorSubdiv = 4;
  const minorStep = majorStep / minorSubdiv;
  const nMinor = Math.floor(duration / minorStep);

  for (let i = 0; i <= nMinor; i++) {
    const dt = i * minorStep;
    const ang = linearTimeToDeg(tMin + dt, tMin, duration);
    const isMajor = i % minorSubdiv === 0;
    const r0 = rOrbit;
    const r1 = rOrbit + (isMajor ? 9.0 : 4.5);
    const [x0, y0] = polarPtVinyl(cx, cy, r0, ang);
    const [x1, y1] = polarPtVinyl(cx, cy, r1, ang);
    astroParts.push(
      `<line x1="${fmtNum(x0)}" y1="${fmtNum(y0)}" x2="${fmtNum(x1)}" y2="${fmtNum(y1)}" stroke="${COL.ink}" stroke-opacity="0.8" stroke-width="${isMajor ? '0.9' : '0.5'}"/>`
    );
    if (isMajor && !config.pureVisual) {
      const lblAng = i === 0 ? ang - 3.6 : ang;
      const lblTxt = `${(tMin + dt).toFixed(majorStep >= 1 ? 1 : 2)}s`;
      astroParts.push(
        renderCurvedArcTextSvg({
          cx,
          cy,
          r: rTickLbl,
          centerDeg: lblAng,
          text: lblTxt,
          fontSize: 8.5,
          fontWeight: 400,
          fontFamily: POSTER_MONO_STACK,
          fill: COL.slate,
          fillOpacity: 0.92,
          letterSpacing: 0.3,
          flipBottom: true
        })
      );
    }
  }
  // End-cap tick at VINYL_END_DEG
  {
    const [x0, y0] = polarPtVinyl(cx, cy, rOrbit - 2.0, VINYL_END_DEG);
    const [x1, y1] = polarPtVinyl(cx, cy, rOrbit + 10.0, VINYL_END_DEG);
    astroParts.push(
      `<line x1="${fmtNum(x0)}" y1="${fmtNum(y0)}" x2="${fmtNum(x1)}" y2="${fmtNum(y1)}" stroke="${COL.ink}" stroke-opacity="0.82" stroke-width="0.9"/>`
    );
  }

  // Slender acoustic state arcs along rVad = 287 (vermilion speech, Prussian whisper, dashed slate breath)
  const renderStateArc = (t0: number, t1: number, regime: AcousticRegime): void => {
    if (regime === 'sil') return;
    const a0 = linearTimeToDeg(t0, tMin, duration);
    const a1 = Math.max(a0 + 0.8, linearTimeToDeg(t1, tMin, duration));
    const d = svgArcPathVinyl(cx, cy, rVad, a0, a1);
    if (!d) return;
    if (regime === 'speech') {
      astroParts.push(`<path d="${d}" fill="none" stroke="${COL.vermilion}" stroke-width="3.75"/>`);
    } else if (regime === 'whisper') {
      astroParts.push(`<path d="${d}" fill="none" stroke="${COL.prussian}" stroke-width="2.75"/>`);
    } else if (regime === 'breath') {
      astroParts.push(
        `<path d="${d}" fill="none" stroke="${COL.slate}" stroke-width="2.25" stroke-dasharray="2 2.5"/>`
      );
    }
  };

  if (model.vadTier) {
    for (const iv of model.vadTier.intervals) {
      const a = Math.max(tMin, iv.xmin);
      const b = Math.min(tMax, iv.xmax);
      if (b <= a + 1e-6) continue;
      renderStateArc(a, b, classifyVadLabel(iv.text));
    }
  } else {
    for (const u of model.utterances) {
      renderStateArc(u.t0, u.t1, u.regime);
    }
  }

  // Open paper-ground curved utterances (rUtt = 323) & IPA/secondary tier (rIpa = 344) with radial start pins
  const nUtts = model.utterances.length;
  const baseUttFs = nUtts <= 10 ? 17.0 : nUtts <= 22 ? 12.5 : 9.5;
  const baseIpaFs = nUtts <= 10 ? 9.5 : nUtts <= 22 ? 7.6 : 6.4;

  for (let idx = 0; idx < model.utterances.length; idx++) {
    const u = model.utterances[idx];
    const angStart = linearTimeToDeg(u.t0, tMin, duration);
    const angEnd = linearTimeToDeg(u.t1, tMin, duration);
    const angMid = 0.5 * (angStart + angEnd);
    const spanDeg = Math.max(3.5, angEnd - angStart);

    // Slender radial start pin + dot from rVad + 2.5 to rUtt - 11
    const pinColor =
      u.regime === 'speech' ? COL.vermilion : u.regime === 'whisper' ? COL.prussian : COL.slate;
    const [p0x, p0y] = polarPtVinyl(cx, cy, rVad + 2.5, angStart);
    const [p1x, p1y] = polarPtVinyl(cx, cy, rUtt - 11.0, angStart);
    astroParts.push(
      `<line x1="${fmtNum(p0x)}" y1="${fmtNum(p0y)}" x2="${fmtNum(p1x)}" y2="${fmtNum(p1y)}" stroke="${pinColor}" stroke-width="0.65"${u.isBreath ? ' stroke-dasharray="1.3 1.8"' : ''}/>`,
      `<circle cx="${fmtNum(p0x)}" cy="${fmtNum(p0y)}" r="1.9" fill="${pinColor}"/>`
    );

    if (u.isBreath) {
      if (!config.pureVisual) {
        astroParts.push(
          renderCurvedArcTextSvg({
            cx,
            cy,
            r: rUtt + 2.0,
            centerDeg: angMid + 2.0,
            text: 'BREATH',
            fontSize: 8.5,
            fontWeight: 500,
            fontFamily: POSTER_MONO_STACK,
            fill: COL.slate,
            fillOpacity: 0.92,
            letterSpacing: 0.7,
            maxArcDeg: Math.max(14, spanDeg * 1.4),
            flipBottom: true
          })
        );
      }
      continue;
    }

    if (!config.pureVisual) {
      const uttFill = u.regime === 'speech' ? COL.ink : COL.prussian;
      const nudgeDeg = idx === 0 && spanDeg < 22 ? -1.2 : 0;
      astroParts.push(
        renderCurvedArcTextSvg({
          cx,
          cy,
          r: rUtt,
          centerDeg: angMid + nudgeDeg,
          text: u.label,
          fontSize: baseUttFs,
          fontWeight: 700,
          fontFamily: POSTER_CJK_SERIF_STACK,
          fill: uttFill,
          letterSpacing: 1.0,
          maxArcDeg: Math.max(16, spanDeg * 1.15),
          flipBottom: true
        })
      );

      if (u.secondaryText) {
        const ipaFill =
          idx === 0 && u.regime === 'speech'
            ? COL.vermilion
            : u.regime === 'speech'
              ? COL.slate
              : COL.prussian;
        const ipaOp = u.regime === 'speech' ? 0.92 : 0.84;
        astroParts.push(
          renderCurvedArcTextSvg({
            cx,
            cy,
            r: rIpa,
            centerDeg: angMid + nudgeDeg,
            text: u.secondaryText,
            fontSize: baseIpaFs,
            fontWeight: 400,
            fontFamily: model.secondaryIsIpa ? POSTER_IPA_STACK : POSTER_SANS_STACK,
            fill: ipaFill,
            fillOpacity: ipaOp,
            letterSpacing: 0.25,
            maxArcDeg: Math.max(18, spanDeg * 1.18),
            flipBottom: true
          })
        );
      }
    }
  }

  // Optional Point Tier markers (delicate vermilion radial ticks on outer reference orbit)
  if (layout.points.length > 0) {
    for (const pt of layout.points) {
      const ang = linearTimeToDeg(pt.time, tMin, duration);
      const [px0, py0] = polarPtVinyl(cx, cy, rOuterRef - 3.5, ang);
      const [px1, py1] = polarPtVinyl(cx, cy, rOuterRef + 5.5, ang);
      const [lx, ly] = polarPtVinyl(cx, cy, rOuterRef + 12.5, ang);
      const numStr = String(pt.idx + 1).padStart(2, '0');
      astroParts.push(
        `<line x1="${fmtNum(px0)}" y1="${fmtNum(py0)}" x2="${fmtNum(px1)}" y2="${fmtNum(py1)}" stroke="${COL.vermilion}" stroke-width="0.7"/>`,
        `<circle cx="${fmtNum(px0)}" cy="${fmtNum(py0)}" r="1.6" fill="${COL.vermilion}"/>`,
        ...(!config.pureVisual
          ? [
              `<text x="${fmtNum(lx)}" y="${fmtNum(ly)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="6.8" font-weight="700" fill="${COL.vermilion}" text-anchor="middle" dominant-baseline="central">${numStr}</text>`
            ]
          : [])
      );
    }
  }

  // 12 o'clock wedge lead-in labels (zero overlap with Braun tonearm)
  if (!config.pureVisual) {
    astroParts.push(
      `<text x="${fmtNum(cx - 61)}" y="${fmtNum(cy - rDisc - 43)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.0" letter-spacing="0.4" fill="${COL.vermilion}" fill-opacity="0.92">0.00s LEAD-IN</text>`,
      `<text x="${fmtNum(cx - 61)}" y="${fmtNum(cy - rDisc - 32)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="6.5" letter-spacing="0.3" fill="${COL.slate}" fill-opacity="0.88">324° GROOVE →</text>`
    );
  }

  // Dieter Rams / Braun SK4 straight-wand tonearm
  const tonearmSvg = renderBraunTonearmSvg(cx, cy, rDisc);

  // --------------------------------------------------------------------------
  // #editorial-copy: Top Swiss Archival Masthead (y=44..238) + Bottom 3-Col Colophon (y=1003..1157)
  // --------------------------------------------------------------------------
  let editorialGroup = '';
  if (!isEmblem && !config.pureVisual) {
    const edParts: string[] = [];

    // --- A. TOP SWISS ARCHIVAL MASTHEAD (y = 44 .. 238) ---
    const srMetaStr = hasAudio
      ? `${srKhzShort} · MONO`
      : 'TEXTGRID ONLY';
    const durMetaStr = `DURATION ${duration.toFixed(2).padStart(5, '0')} SEC`;
    const sideMetaStr = autoCopy.sideLabel || 'SIDE A · 33 ⅓ RPM';

    const titleZh = config.copy.title.trim() || autoCopy.title || '声纹唱片';
    const customSub = config.copy.subtitle.trim();

    // Derive up to 2 epigraph quote lines (preferring explicit subtitle override, else spoken utterances)
    let epLine1 = '';
    let epLine2 = '';
    if (customSub) {
      const splitParts = customSub.split(/[|/\\\n]+/).map((s) => s.trim()).filter(Boolean);
      epLine1 = splitParts[0] || customSub;
      epLine2 = splitParts[1] || '';
    } else {
      const spoken = model.utterances.filter((u) => !u.isBreath).map((u) => u.label);
      if (spoken.length >= 2) {
        const halfIdx = Math.ceil(spoken.length / 2);
        const s1 = spoken.slice(0, halfIdx).join('');
        const s2 = spoken.slice(halfIdx).join('');
        epLine1 = s1.startsWith('「') ? s1 : `「${s1}」`;
        epLine2 = s2.startsWith('「') ? s2 : `「${s2}」`;
      } else if (spoken.length === 1) {
        epLine1 = spoken[0].startsWith('「') ? spoken[0] : `「${spoken[0]}」`;
        epLine2 = autoCopy.subtitle || '';
      } else {
        epLine1 = autoCopy.subtitle || '';
      }
    }

    const subTagline = model.vadTier
      ? 'DYNAMIC STUDY · VOICED SPEECH TO WHISPER'
      : layout.rings.length > 0
        ? `ACOUSTIC STUDY · ${layout.rings.length} ${layout.rings.length === 1 ? 'TIER' : 'TIERS'} · 324° GROOVE`
        : 'ACOUSTIC STUDY · 324° GROOVE';

    const pivY = cy - rDisc - 77.0;

    edParts.push(
      // Top structural rule & 4-column equal-width telemetry bar
      `<line x1="${fmtNum(xL)}" y1="44" x2="${fmtNum(xR)}" y2="44" stroke="${COL.ink}" stroke-width="1.05"/>`,
      `<g font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="9" letter-spacing="0.6" fill="${COL.ink}" fill-opacity="0.88">`,
      `<text x="${fmtNum(xL)}" y="61">ARCHIVE NO. TG-01</text>`,
      `<text x="255" y="61">${escapeXml(srMetaStr)}</text>`,
      `<text x="470" y="61">${escapeXml(durMetaStr)}</text>`,
      `<text x="${fmtNum(xR)}" y="61" text-anchor="end">${escapeXml(sideMetaStr)}</text>`,
      `</g>`,
      `<line x1="${fmtNum(xL)}" y1="72" x2="${fmtNum(xR)}" y2="72" stroke="${COL.ink}" stroke-width="0.55"/>`,
      // Left monumental display title (font-size="66")
      `<text x="${fmtNum(xL - 1)}" y="146" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}" font-size="66" font-weight="900" letter-spacing="-1.0" fill="${COL.ink}">ANATOMY</text>`,
      `<text x="${fmtNum(xL - 1)}" y="215" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}" font-size="66" font-weight="900" letter-spacing="-1.0" fill="${COL.ink}">OF A VOICE</text>`,
      // Right carved vermilion white-in-red seal 「壹」
      `<rect x="${fmtNum(xR - 32)}" y="94" width="32" height="32" rx="2.5" fill="${COL.vermilion}"/>`,
      `<rect x="${fmtNum(xR - 29.5)}" y="96.5" width="27" height="27" rx="1.5" fill="none" stroke="${COL.paper}" stroke-width="0.9"/>`,
      `<text x="${fmtNum(xR - 16)}" y="110.5" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="19.5" font-weight="700" fill="${COL.paper}" text-anchor="middle" dominant-baseline="central">壹</text>`,
      // Right asymmetric Songti Chinese title
      `<text x="${fmtNum(xR - 43)}" y="120" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="36" font-weight="700" letter-spacing="3.0" fill="${COL.ink}" text-anchor="end">${escapeXml(truncateByGraphemes(titleZh, 320, `700 36px ${POSTER_CJK_SERIF_STACK}`))}</text>`,
      // Right epigraph / subtitle lines
      epLine1
        ? `<text x="${fmtNum(xR)}" y="158" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="13" font-weight="400" letter-spacing="0.75" fill="${COL.ink}" fill-opacity="0.90" text-anchor="end">${escapeXml(truncateByGraphemes(epLine1, 370, `400 13px ${POSTER_CJK_SERIF_STACK}`))}</text>`
        : '',
      epLine2
        ? `<text x="${fmtNum(xR)}" y="180" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="13" font-weight="400" letter-spacing="0.75" fill="${COL.prussian}" fill-opacity="0.95" text-anchor="end">${escapeXml(truncateByGraphemes(epLine2, 370, `400 13px ${POSTER_CJK_SERIF_STACK}`))}</text>`
        : '',
      `<text x="${fmtNum(xR)}" y="210" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="8.5" letter-spacing="0.5" fill="${COL.slate}" fill-opacity="0.92" text-anchor="end">${escapeXml(subTagline)}</text>`,
      // Bottom masthead heavy structural rule + vermilion 0.00s datum tick & vertical drop line
      `<line x1="${fmtNum(xL)}" y1="${fmtNum(yStageTop)}" x2="${fmtNum(xR)}" y2="${fmtNum(yStageTop)}" stroke="${COL.ink}" stroke-width="1.1"/>`,
      `<line x1="${fmtNum(cx - 21 - 14)}" y1="${fmtNum(yStageTop)}" x2="${fmtNum(cx - 21 + 14)}" y2="${fmtNum(yStageTop)}" stroke="${COL.vermilion}" stroke-width="2.2"/>`,
      `<line x1="${fmtNum(cx - 21)}" y1="${fmtNum(yStageTop)}" x2="${fmtNum(cx - 21)}" y2="${fmtNum(pivY - 13)}" stroke="${COL.vermilion}" stroke-width="0.65"/>`
    );

    // --- B. BOTTOM 3-COLUMN SWISS ARCHIVAL COLOPHON (y = 1003 .. 1157) ---
    edParts.push(
      `<line x1="${fmtNum(xL)}" y1="${fmtNum(yStageBot)}" x2="${fmtNum(xR)}" y2="${fmtNum(yStageBot)}" stroke="${COL.ink}" stroke-width="1.1"/>`,
      `<line x1="${fmtNum(xL)}" y1="1157" x2="${fmtNum(xR)}" y2="1157" stroke="${COL.ink}" stroke-width="0.6"/>`,
      `<line x1="389" y1="1014" x2="389" y2="1146" stroke="${COL.ink}" stroke-width="0.5"/>`,
      `<line x1="648" y1="1014" x2="648" y2="1146" stroke="${COL.ink}" stroke-width="0.5"/>`
    );

    // Column 1 (x = 48..380): 01 TRANSCRIPT & TIMECODE / POINT NOTES (up to 6 rows)
    const hasUtts = model.utterances.length > 0;
    const hasPts = layout.points.length > 0;
    const col1Heading =
      hasUtts && hasPts
        ? '01  TRANSCRIPT &amp; POINT NOTES'
        : hasPts
          ? '01  POINT NOTES &amp; TIMECODE'
          : '01  TRANSCRIPT &amp; TIMECODE';
    edParts.push(
      `<text x="${fmtNum(xL)}" y="1021" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="8.0" letter-spacing="0.6" fill="${COL.ink}" fill-opacity="0.90">${col1Heading}</text>`
    );

    if (hasUtts || hasPts) {
      const ptQuota = hasPts
        ? Math.min(layout.points.length, hasUtts ? (model.utterances.length <= 3 ? 6 - model.utterances.length : 3) : 6)
        : 0;
      const uttQuota = hasUtts ? Math.min(model.utterances.length, 6 - ptQuota) : 0;
      const shownUtts = model.utterances.slice(0, uttQuota);

      let shownPts: typeof layout.points = [];
      if (ptQuota > 0) {
        if (layout.points.length <= ptQuota) {
          shownPts = layout.points;
        } else {
          // Prioritize points carrying custom user notes so pointNotes are never hidden
          const noted = layout.points.filter((p) => p.note.trim() !== '');
          const unnoted = layout.points.filter((p) => p.note.trim() === '');
          shownPts = [...noted.slice(0, ptQuota), ...unnoted].slice(0, ptQuota).sort((a, b) => a.idx - b.idx);
        }
      }

      let rowY = 1039.5;
      for (const u of shownUtts) {
        const tc = `${u.t0.toFixed(2).padStart(4, '0')}–${u.t1.toFixed(2).padStart(4, '0')}s`;
        const dotCol =
          u.regime === 'speech'
            ? COL.vermilion
            : u.regime === 'whisper'
              ? COL.prussian
              : COL.slate;
        edParts.push(
          `<circle cx="${fmtNum(xL + 2.5)}" cy="${fmtNum(rowY - 2.5)}" r="2.0" fill="${dotCol}"/>`,
          `<text x="${fmtNum(xL + 11)}" y="${fmtNum(rowY)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="8.0" letter-spacing="0.2" fill="${COL.slate}">${escapeXml(tc)}</text>`
        );
        if (u.isBreath) {
          edParts.push(
            `<text x="${fmtNum(xL + 81)}" y="${fmtNum(rowY)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="8.0" letter-spacing="0.4" fill="${COL.slate}">[BREATH INTAKE]</text>`
          );
        } else {
          const dispLab = truncateByGraphemes(
            u.label,
            u.secondaryText ? 98 : 230,
            `700 10.5px ${POSTER_CJK_SERIF_STACK}`
          );
          const textCol = u.regime === 'speech' ? COL.ink : COL.prussian;
          edParts.push(
            `<text x="${fmtNum(xL + 81)}" y="${fmtNum(rowY)}" font-family="${escapeXml(POSTER_CJK_SERIF_STACK)}" font-size="10.5" font-weight="700" letter-spacing="0.5" fill="${textCol}">${escapeXml(dispLab)}</text>`
          );
        }
        if (u.secondaryText) {
          const shortIpa = truncateByGraphemes(
            u.secondaryText,
            142,
            `400 7.5px ${model.secondaryIsIpa ? POSTER_IPA_STACK : POSTER_SANS_STACK}`
          );
          edParts.push(
            `<text x="${fmtNum(xL + 185)}" y="${fmtNum(rowY)}" font-family="${escapeXml(model.secondaryIsIpa ? POSTER_IPA_STACK : POSTER_SANS_STACK)}" font-size="7.5" fill="${COL.slate}" fill-opacity="0.86">${escapeXml(shortIpa)}</text>`
          );
        }
        rowY += 18.5;
      }

      for (const pt of shownPts) {
        const hm = humanizePosterPointMark(pt.rawMark, pt.note);
        const numStr = String(pt.idx + 1).padStart(2, '0');
        const tc = `${pt.time.toFixed(2).padStart(5, '0')}s`;
        const disp = truncateByGraphemes(hm.combinedFull, 232, `600 8.5px ${POSTER_SANS_STACK}`);
        edParts.push(
          `<text x="${fmtNum(xL)}" y="${fmtNum(rowY)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.5" font-weight="700" fill="${COL.vermilion}">${numStr}</text>`,
          `<text x="${fmtNum(xL + 14)}" y="${fmtNum(rowY)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="8.0" fill="${COL.slate}">${escapeXml(tc)}</text>`,
          `<text x="${fmtNum(xL + 66)}" y="${fmtNum(rowY)}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="8.5" font-weight="600" fill="${COL.ink}">${escapeXml(disp)}</text>`
        );
        rowY += 18.5;
      }
    } else {
      edParts.push(
        `<text x="${fmtNum(xL)}" y="1044" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="8.0" fill="${COL.slate}">NO INTERVAL TRANSCRIPT IN RANGE</text>`
      );
    }

    // Column 2 (x = 406..636): 02 ACOUSTIC TELEMETRY
    const xZ2 = 406.0;
    edParts.push(
      `<text x="${fmtNum(xZ2)}" y="1021" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="8.0" letter-spacing="0.6" fill="${COL.ink}" fill-opacity="0.90">02  ACOUSTIC TELEMETRY</text>`
    );

    let by = 1041.0;
    const barMaxW = 225.0;
    for (const bar of model.telemetryBars) {
      const lbl = `${bar.name.padEnd(15, ' ')} ${bar.pct.toFixed(1).padStart(4, ' ')}% · ${bar.durS.toFixed(2)}s`;
      const bw = Math.max(3.0, barMaxW * (Math.min(100, Math.max(0, bar.pct)) / 100.0));
      edParts.push(
        `<text x="${fmtNum(xZ2)}" y="${fmtNum(by)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.5" letter-spacing="0.25" fill="${COL.ink}" fill-opacity="0.88" xml:space="preserve">${escapeXml(lbl)}</text>`
      );
      if (bar.style === 'outline') {
        edParts.push(
          `<rect x="${fmtNum(xZ2)}" y="${fmtNum(by + 3.5)}" width="${fmtNum(bw)}" height="4.0" fill="none" stroke="${COL.slate}" stroke-opacity="0.85" stroke-width="0.7"/>`
        );
      } else {
        const fill =
          bar.style === 'vermilion'
            ? COL.vermilion
            : bar.style === 'prussian'
              ? COL.prussian
              : COL.slate;
        edParts.push(
          `<rect x="${fmtNum(xZ2)}" y="${fmtNum(by + 3.5)}" width="${fmtNum(bw)}" height="4.0" fill="${fill}"/>`
        );
      }
      by += 22.0;
    }

    const f0TrackCount = f0Runs.reduce((acc, r) => acc + r.length, 0);
    const f0Line =
      hasPitchActive && f0TrackCount > 0
        ? `F0  CONTOUR ACTIVE · ${f0Runs.length} VOICED ARCS`
        : hasSpecActive
          ? `BAND  0–${Math.round(maxFreq).toLocaleString('en-US')} HZ · LINEAR`
          : hasAudio
            ? `AUDIO  ${config.showPitch ? 'UNVOICED' : 'PITCH & SPEC OFF'}`
            : 'MODE  TEXTGRID ONLY';
    const statsLine = `${model.totalPrimaryCount} SEG · ${model.totalSecondaryCount} SUB · ${duration.toFixed(2)}s · ${srKhzShort}`;
    edParts.push(
      `<text x="${fmtNum(xZ2)}" y="1131" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.5" letter-spacing="0.2" fill="${COL.ink}" fill-opacity="0.88">${escapeXml(f0Line)}</text>`,
      `<text x="${fmtNum(xZ2)}" y="1144" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.0" letter-spacing="0.2" fill="${COL.slate}" fill-opacity="0.90">${escapeXml(statsLine)}</text>`
    );

    // Column 3 (x = 665..852): 03 GROOVE ENCODING
    const xZ3 = 665.0;
    edParts.push(
      `<text x="${fmtNum(xZ3)}" y="1021" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="8.0" letter-spacing="0.6" fill="${COL.ink}" fill-opacity="0.90">03  GROOVE ENCODING</text>`
    );

    const encodingKeys: Array<[string, string]> = [
      [
        'SPECTROGRAM',
        hasSpecActive
          ? `0–${Math.round(maxFreq).toLocaleString('en-US')} HZ · LINEAR`
          : hasAudio
            ? 'SPECTROGRAM OFF'
            : 'TEXTGRID ONLY'
      ],
      [
        'PITCH TRACK',
        hasPitchActive && f0TrackCount > 0
          ? 'F0 FILAMENT · VOICED'
          : hasAudio && config.showPitch
            ? 'NO VOICED FRAMES'
            : 'OFF / NO AUDIO'
      ],
      [
        'DISC GROOVES',
        hasSpecActive ? 'CONCENTRIC · RADIAL SPEC' : 'CONCENTRIC · PRESSED DISC'
      ],
      [
        'OUTER TRACK',
        hasWaveActive ? 'NEEDLE WAVEFORM ±1.0' : 'OFF / NO AUDIO'
      ]
    ];
    let ky = 1041.0;
    for (const [kTitle, kDesc] of encodingKeys) {
      edParts.push(
        `<text x="${fmtNum(xZ3)}" y="${fmtNum(ky)}" font-family="${escapeXml(POSTER_SANS_STACK)}" font-size="7.5" font-weight="600" letter-spacing="0.4" fill="${COL.ink}" fill-opacity="0.90">${escapeXml(kTitle)}</text>`,
        `<text x="${fmtNum(xZ3)}" y="${fmtNum(ky + 9.5)}" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="7.0" letter-spacing="0.15" fill="${COL.slate}" fill-opacity="0.88">${escapeXml(kDesc)}</text>`
      );
      ky += 23.0;
    }

    const colophonStr =
      config.copy.footer.trim() || 'TGRID PRESS · ED. 01/01 · COTTON 300G';
    edParts.push(
      `<text x="${fmtNum(xZ3)}" y="1144" font-family="${escapeXml(POSTER_MONO_STACK)}" font-size="6.5" letter-spacing="0.3" fill="${COL.vermilion}" fill-opacity="0.92">${escapeXml(truncateByGraphemes(colophonStr, 187, `400 6.5px ${POSTER_MONO_STACK}`))}</text>`
    );

    editorialGroup = `<g id="editorial-copy">${edParts.join('')}</g>`;
  }

  // Wrap central dial + astrolabe + tonearm if emblem scaling is active
  const dialTransformOpen =
    emblemScale !== 1.0
      ? `<g transform="translate(${fmtNum(cx)} ${fmtNum(cy)}) scale(${fmtNum(emblemScale, 3)}) translate(${fmtNum(-cx)} ${fmtNum(-cy)})">`
      : '';
  const dialTransformClose = emblemScale !== 1.0 ? '</g>' : '';

  const printMarksGroup = config.includeBleed ? renderPrintMarksSvg(trimW, trimH, bleed) : '';

  const svgMarkup =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtNum(widthPt)}pt" height="${fmtNum(heightPt)}pt" viewBox="${fmtNum(-bleed)} ${fmtNum(-bleed)} ${fmtNum(widthPt)} ${fmtNum(heightPt)}">` +
    `<defs>${defs}</defs>` +
    paperBgGroup +
    dialTransformOpen +
    `<g id="dial-base">${dialBaseParts.join('')}</g>` +
    `<g id="acoustic-traces">${acousticParts.join('')}</g>` +
    `<g id="astrolabe-rings">${astroParts.join('')}</g>` +
    tonearmSvg +
    dialTransformClose +
    editorialGroup +
    printMarksGroup +
    `</svg>`;

  return {
    svgMarkup,
    widthPt,
    heightPt,
    trimWidthPt: trimW,
    trimHeightPt: trimH,
    bleedPt: bleed
  };
}
