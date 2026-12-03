import type { Interval, TextGrid, Tier } from '../../bridge/types';
import { measurePx } from '../../layout/richText';
import {
  IPA_CHAR_RE,
  POSTER_DISPLAY_SANS_STACK,
  POSTER_IPA_STACK,
  POSTER_MONO_STACK,
  POSTER_SANS_STACK,
  escapeXml,
  fmtNum,
  formatPosterCellText,
  humanizePosterPointMark,
  isAuxiliaryVadTier,
  isSilentOrPauseToken,
  isTierIpaLike,
  renderPrintMarksSvg,
  resolvePosterText,
  truncateByGraphemes
} from './polarSolver';
import {
  renderBraunSpectrogramDataUrl,
  type PosterAcousticMetrics,
  type PosterSpecMatrix
} from './posterAcoustics';
import { POSTER_BLEED_PT, type PosterAutoCopy, type PosterConfig } from './types';

export interface RenderBraunStripParams {
  tg: TextGrid;
  tMin: number;
  tMax: number;
  config: PosterConfig;
  autoCopy: PosterAutoCopy;
  specMatrix: PosterSpecMatrix | null;
  waveformBins: Array<[number, number]> | null;
  f0Runs: Array<Array<{ t: number; normF0: number }>>;
  metrics: PosterAcousticMetrics;
  hasAudio: boolean;
  audioSampleRate: number;
  maxFreq: number;
  previewMode: boolean;
}

/**
 * 1962 Dieter Rams / Braun Kronberg Industrial Palette
 * 1:1 faithful to the finalized gallery-grade Braun Strip Poster (0.5x scale: 900x1200 pt).
 */
const BRAUN = {
  chassisTop: '#E4E2DC',
  chassisMid: '#DFDDD6',
  chassisBot: '#D6D4CC',
  tapePaper: '#F3F1ED',
  graphite: '#1D1D1B',
  orange: '#DF4822',
  teal: '#2D5E6B',
  slate: '#74736E',
  creamKo: '#F4F2EE',
  seamLight: '#F6F5F1'
} as const;

const LATIN_TOKEN_RE = /^[A-Za-z][A-Za-z0-9'-]*$/;
const CJK_CHAR_RE = /[\u3400-\u9fff]/;

interface IndexedPointEntry {
  idx: number;
  badge: string;
  time: number;
  rawMark: string;
  primaryTag: string;
  shortLabel: string;
  detailNote: string;
  fullLabel: string;
  hasCustomNote: boolean;
}

interface TelemetryCard {
  tag: string;
  word: string;
  ipa: string;
  t0: number;
  t1: number;
  durMs: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function isPureLatinToken(text: string): boolean {
  return LATIN_TOKEN_RE.test(text.trim());
}

function hasCjkText(intervals: Interval[]): boolean {
  return intervals.some((iv) => CJK_CHAR_RE.test(resolvePosterText(iv.text)));
}

function buildSmoothF0Path(pts: Array<{ x: number; y: number }>): string {
  if (pts.length < 2) return '';
  if (pts.length === 2) {
    return `M${fmtNum(pts[0].x, 1)},${fmtNum(pts[0].y, 1)}L${fmtNum(pts[1].x, 1)},${fmtNum(pts[1].y, 1)}`;
  }
  const cmds: string[] = [`M${fmtNum(pts[0].x, 1)},${fmtNum(pts[0].y, 1)}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) * 0.5;
    const my = (pts[i].y + pts[i + 1].y) * 0.5;
    cmds.push(`Q${fmtNum(pts[i].x, 1)},${fmtNum(pts[i].y, 1)} ${fmtNum(mx, 1)},${fmtNum(my, 1)}`);
  }
  const last = pts[pts.length - 1];
  cmds.push(`L${fmtNum(last.x, 1)},${fmtNum(last.y, 1)}`);
  return cmds.join('');
}

/**
 * Serrated triangular tear-off bottom edge matching Python tooth_w=22, tooth_h=12 at 0.5x (11pt x 6pt).
 */
function buildSerratedTapeOutline(
  x: number,
  y: number,
  w: number,
  h: number,
  toothW = 11.0,
  toothH = 6.0
): string {
  const xR = x + w;
  const yBot = y + h;
  const segs: string[] = [`M ${fmtNum(x)} ${fmtNum(y)} L ${fmtNum(xR)} ${fmtNum(y)} L ${fmtNum(xR)} ${fmtNum(yBot)}`];
  let xCur = xR;
  while (xCur > x + 0.5) {
    const xMid = Math.max(x, xCur - toothW * 0.5);
    const xNxt = Math.max(x, xCur - toothW);
    segs.push(`L ${fmtNum(xMid, 1)} ${fmtNum(yBot + toothH, 1)} L ${fmtNum(xNxt, 1)} ${fmtNum(yBot, 1)}`);
    xCur = xNxt;
  }
  segs.push('Z');
  return segs.join(' ');
}

/**
 * Choose a natural split timestamp between PASS 01 and PASS 02 near the midpoint of [tMin, tMax].
 * Prefers the end of a pause/silence interval near the middle so PASS 02 starts crisply on speech.
 */
function choosePassSplitTime(
  primaryTier: Tier | null,
  intervalTiers: Tier[],
  tMin: number,
  tMax: number
): number {
  const dur = Math.max(1e-4, tMax - tMin);
  const mid = tMin + dur * 0.5;
  const searchTier = primaryTier ?? intervalTiers[0] ?? null;
  if (!searchTier || searchTier.kind !== 'intervalTier') {
    return mid;
  }

  // 1. Prefer a pause/silence interval whose center sits in [0.34, 0.66] of total duration
  let bestPauseSplit = mid;
  let bestPauseScore = Infinity;
  for (const iv of searchTier.intervals) {
    if (iv.xmax <= tMin + 1e-4 || iv.xmin >= tMax - 1e-4) continue;
    if (!isSilentOrPauseToken(iv.text)) continue;
    const a = Math.max(tMin, iv.xmin);
    const b = Math.min(tMax, iv.xmax);
    const c = 0.5 * (a + b);
    const rel = (c - tMin) / dur;
    if (rel >= 0.34 && rel <= 0.66) {
      const dist = Math.abs(c - mid);
      if (dist < bestPauseScore) {
        bestPauseScore = dist;
        bestPauseSplit = Math.round(b * 100) / 100;
      }
    }
  }
  if (bestPauseScore < Infinity && bestPauseSplit > tMin + dur * 0.25 && bestPauseSplit < tMax - dur * 0.25) {
    return bestPauseSplit;
  }

  // 2. Otherwise snap cleanly to an interval boundary near midpoint
  let bestBnd = mid;
  let bestBndDist = Infinity;
  for (const iv of searchTier.intervals) {
    const b = iv.xmax;
    const rel = (b - tMin) / dur;
    if (rel >= 0.38 && rel <= 0.62) {
      const d = Math.abs(b - mid);
      if (d < bestBndDist) {
        bestBndDist = d;
        bestBnd = b;
      }
    }
  }
  return bestBnd;
}

/**
 * Flush-mounted 1962 Dieter Rams analog rotary gauge (1:1 port of Python `_draw_analog_dial` at 0.5x).
 * Arc sweeps 270 deg clockwise from 135 deg (bottom-left) to 405 deg (bottom-right).
 */
function renderRamsAnalogDial(opts: {
  idPfx: string;
  cx: number;
  cy: number;
  radius: number;
  normVal: number;
  hasValue: boolean;
  title: string;
  valStr: string;
  minLbl: string;
  maxLbl: string;
  pureVisual: boolean;
}): string {
  const { idPfx, cx, cy, radius, normVal, hasValue, title, valStr, minLbl, maxLbl, pureVisual } = opts;
  const startDeg = 135.0;
  const sweepDeg = 270.0;
  const clampedNorm = hasValue ? clamp(normVal, 0, 1) : 0;
  const ptrDeg = startDeg + clampedNorm * sweepDeg;

  const ptAt = (r: number, deg: number): [number, number] => {
    const rad = (deg * Math.PI) / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
  };

  const parts: string[] = [];

  // 1. Off-white archival dial face + outer machined graphite bezel ring
  parts.push(
    `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(radius - 1.2)}" fill="url(#${idPfx}dial-face)"/>`,
    `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="${fmtNum(radius)}" fill="none" stroke="${BRAUN.graphite}" stroke-width="1.5"/>`
  );

  // 2. Inner hairline arc track (270 deg sweep)
  const rTrack = radius - 8.0;
  const [ax0, ay0] = ptAt(rTrack, startDeg);
  const [ax1, ay1] = ptAt(rTrack, startDeg + sweepDeg);
  parts.push(
    `<path d="M ${fmtNum(ax0)} ${fmtNum(ay0)} A ${fmtNum(rTrack)} ${fmtNum(rTrack)} 0 1 1 ${fmtNum(ax1)} ${fmtNum(ay1)}" fill="none" stroke="${BRAUN.graphite}" stroke-width="0.6" stroke-opacity="0.85"/>`
  );

  // 3. 25 precision radial graduation ticks (major every 6th tick)
  for (let i = 0; i <= 24; i++) {
    const deg = startDeg + (i / 24) * sweepDeg;
    const isMaj = i % 6 === 0;
    const r0 = radius - (isMaj ? 13.0 : 10.5);
    const r1 = radius - 5.0;
    const [x0, y0] = ptAt(r0, deg);
    const [x1, y1] = ptAt(r1, deg);
    parts.push(
      `<line x1="${fmtNum(x0)}" y1="${fmtNum(y0)}" x2="${fmtNum(x1)}" y2="${fmtNum(y1)}" stroke="${BRAUN.graphite}" stroke-width="${isMaj ? '1.05' : '0.55'}"/>`
    );
  }

  // 4. Signal Orange precision pointer needle + counterweight tail (parked at zero-stop when inactive)
  const [nx0, ny0] = ptAt(-7.0, ptrDeg);
  const [nx1, ny1] = ptAt(radius - 8.0, ptrDeg);
  parts.push(
    `<line x1="${fmtNum(nx0)}" y1="${fmtNum(ny0)}" x2="${fmtNum(nx1)}" y2="${fmtNum(ny1)}" stroke="${hasValue ? BRAUN.orange : BRAUN.slate}"${hasValue ? '' : ' stroke-opacity="0.45"'} stroke-width="1.85" stroke-linecap="round"/>`
  );

  // 5. Center machined spindle cap
  parts.push(
    `<circle cx="${fmtNum(cx)}" cy="${fmtNum(cy)}" r="5.5" fill="${BRAUN.graphite}"/>`,
    `<circle cx="${fmtNum(cx - 1.1)}" cy="${fmtNum(cy - 1.1)}" r="1.1" fill="${BRAUN.seamLight}" fill-opacity="0.35"/>`
  );

  // 6. Dial typography (title above hub, numeric readout below hub, min/max range at bottom)
  if (!pureVisual) {
    parts.push(
      `<text x="${fmtNum(cx)}" y="${fmtNum(cy - 18.5)}" text-anchor="middle" font-size="6.8" font-weight="600" letter-spacing="0.5" fill="${BRAUN.slate}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(title)}</text>`,
      `<text x="${fmtNum(cx)}" y="${fmtNum(cy + 23.5)}" text-anchor="middle" font-size="10.2" font-weight="700" letter-spacing="0.2" fill="${hasValue ? BRAUN.graphite : BRAUN.slate}" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}">${escapeXml(valStr)}</text>`,
      `<text x="${fmtNum(cx - radius + 8)}" y="${fmtNum(cy + radius - 6)}" text-anchor="start" font-size="5.6" font-weight="600" fill="${BRAUN.slate}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(minLbl)}</text>`,
      `<text x="${fmtNum(cx + radius - 8)}" y="${fmtNum(cy + radius - 6)}" text-anchor="end" font-size="5.6" font-weight="600" fill="${BRAUN.slate}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(maxLbl)}</text>`
    );
  }

  return parts.join('');
}

/**
 * Iconic Braun SK4 / T3 circular perforated speaker grille (far-right bay: x = 761..852, y = 64..266).
 */
function renderBraunCircleGrille(xStart: number, xEnd: number, yStart: number, yEnd: number): string {
  const parts: string[] = [];
  const step = 9.5;
  const r = 1.9;
  for (let gx = xStart; gx <= xEnd + 0.1; gx += step) {
    for (let gy = yStart; gy <= yEnd + 0.1; gy += step) {
      parts.push(
        `<circle cx="${fmtNum(gx + 0.3)}" cy="${fmtNum(gy + 0.35)}" r="${r}" fill="${BRAUN.seamLight}" fill-opacity="0.55"/>`,
        `<circle cx="${fmtNum(gx)}" cy="${fmtNum(gy)}" r="${r}" fill="${BRAUN.graphite}"/>`
      );
    }
  }
  return parts.join('');
}

/**
 * Pick the primary and secondary interval tiers strictly preserving the user's selected
 * `intervalTierIndices` order (up to 2 tracks). Returns nulls when 0 tiers are selected.
 */
function selectStripTiers(intervalTiers: Tier[]): {
  primaryTier: Tier | null;
  secondaryTier: Tier | null;
  isPhonemeChild: boolean;
} {
  if (intervalTiers.length === 0) {
    return { primaryTier: null, secondaryTier: null, isPhonemeChild: false };
  }

  const primaryTier = intervalTiers[0];
  const secondaryTier = intervalTiers[1] ?? null;

  let isPhonemeChild = false;
  if (secondaryTier && isTierIpaLike(secondaryTier)) {
    const pCount = primaryTier.intervals.filter((iv) => !isSilentOrPauseToken(iv.text)).length;
    const sCount = secondaryTier.intervals.filter((iv) => !isSilentOrPauseToken(iv.text)).length;
    isPhonemeChild = pCount > 0 && sCount >= pCount * 1.05;
  }

  return { primaryTier, secondaryTier, isPhonemeChild };
}

/**
 * Gather compact IPA string from secondary phoneme tier whose midpoints lie inside [t0, t1].
 */
function gatherIpaForSpan(ipaTier: Tier | null, t0: number, t1: number): string {
  if (!ipaTier || ipaTier.kind !== 'intervalTier') return '';
  const phs: string[] = [];
  for (const iv of ipaTier.intervals) {
    if (isSilentOrPauseToken(iv.text)) continue;
    const txt = formatPosterCellText(iv.text);
    if (!txt) continue;
    const mid = 0.5 * (iv.xmin + iv.xmax);
    if (mid >= t0 - 1e-3 && mid <= t1 + 1e-3) {
      phs.push(txt);
    }
  }
  return phs.join('');
}

/**
 * Assemble a clean human-readable quote for a pass header from primary tier intervals in [tStart, tEnd].
 */
function buildPassQuote(primaryTier: Tier | null, tStart: number, tEnd: number): string {
  if (!primaryTier || primaryTier.kind !== 'intervalTier') return '';
  const tokens: string[] = [];
  for (const iv of primaryTier.intervals) {
    const mid = 0.5 * (iv.xmin + iv.xmax);
    if (mid < tStart - 1e-3 || mid > tEnd + 1e-3) continue;
    if (isSilentOrPauseToken(iv.text)) continue;
    const txt = formatPosterCellText(iv.text);
    if (txt) tokens.push(txt);
  }
  if (tokens.length === 0) return '';
  // Join smartly: spaces around Latin tokens, tight between CJK characters
  let out = '';
  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i];
    if (i === 0) {
      out = cur;
      continue;
    }
    const prev = tokens[i - 1];
    const prevLatin = /[A-Za-z0-9]$/.test(prev);
    const curLatin = /^[A-Za-z0-9]/.test(cur);
    if (prevLatin || curLatin) {
      out += ' ' + cur;
    } else {
      out += cur;
    }
  }
  return out;
}

/**
 * Extract up to 5 telemetry highlight cards for the bottom 5-column matrix & determine highlighted spans.
 */
function buildTelemetryHighlights(opts: {
  primaryTier: Tier | null;
  secondaryTier: Tier | null;
  indexedPoints: IndexedPointEntry[];
  tMin: number;
  tMax: number;
}): {
  mode: 'codeswitch' | 'points' | 'nodes';
  highlightSpans: Array<{ t0: number; t1: number }>;
  cards: TelemetryCard[];
} {
  const { primaryTier, secondaryTier, indexedPoints, tMin, tMax } = opts;
  const ipaTier = secondaryTier && isTierIpaLike(secondaryTier) ? secondaryTier : null;

  const activeIvs =
    primaryTier && primaryTier.kind === 'intervalTier'
      ? primaryTier.intervals.filter((iv) => {
          if (iv.xmax <= tMin + 1e-4 || iv.xmin >= tMax - 1e-4) return false;
          return !isSilentOrPauseToken(iv.text) && formatPosterCellText(iv.text) !== '';
        })
      : [];

  // 1. Keep point cards visible whenever a point tier has active points (never swallowed by codeswitch mode)
  if (indexedPoints.length > 0) {
    const step = indexedPoints.length <= 5 ? 1 : indexedPoints.length / 5;
    const chosenPts: IndexedPointEntry[] = [];
    for (let i = 0; i < Math.min(5, indexedPoints.length); i++) {
      chosenPts.push(indexedPoints[Math.min(indexedPoints.length - 1, Math.floor(i * step))]);
    }
    const highlightSpans: Array<{ t0: number; t1: number }> = [];
    const cards: TelemetryCard[] = chosenPts.map((pt) => {
      const host = activeIvs.find((iv) => pt.time >= iv.xmin - 0.02 && pt.time <= iv.xmax + 0.02);
      const t0 = host ? Math.max(tMin, host.xmin) : Math.max(tMin, pt.time - 0.06);
      const t1 = host ? Math.min(tMax, host.xmax) : Math.min(tMax, pt.time + 0.06);
      highlightSpans.push({ t0, t1 });
      const rawIpa = gatherIpaForSpan(ipaTier, t0, t1);
      const cleanRaw = resolvePosterText(pt.rawMark);

      let word: string;
      let ipa: string;
      if (rawIpa) {
        word = pt.shortLabel || cleanRaw || `${pt.time.toFixed(2)}s`;
        ipa = `/${rawIpa}/`;
      } else if (pt.hasCustomNote) {
        const header = cleanRaw ? pt.primaryTag || cleanRaw : `${pt.time.toFixed(2)}s`;
        word = header;
        ipa = pt.detailNote && pt.detailNote !== header ? pt.detailNote : '';
      } else {
        word = pt.shortLabel || cleanRaw || `${pt.time.toFixed(2)}s`;
        if (pt.detailNote && pt.detailNote !== word) {
          ipa =
            pt.primaryTag && pt.primaryTag !== word && pt.primaryTag !== pt.detailNote
              ? `${pt.primaryTag} · ${pt.detailNote}`
              : pt.detailNote;
        } else {
          ipa = pt.fullLabel && pt.fullLabel !== word ? pt.fullLabel : '';
        }
      }

      return {
        tag: `PT-${pt.badge}`,
        word,
        ipa,
        t0,
        t1,
        durMs: Math.max(1, Math.round((t1 - t0) * 1000))
      };
    });
    return { mode: 'points', highlightSpans, cards };
  }

  if (primaryTier && primaryTier.kind === 'intervalTier') {
    // 2. Bilingual CJK + English Code-Switch Detection (when no point tier is active)
    const hasCjk = hasCjkText(activeIvs);
    const latinIvs = activeIvs.filter((iv) => isPureLatinToken(formatPosterCellText(iv.text)));
    if (hasCjk && latinIvs.length > 0) {
      // Group adjacent Latin syllables (gap <= 0.025s) into whole words (e.g. "de" + "fault" -> "default")
      const grouped: Array<{ word: string; t0: number; t1: number }> = [];
      for (const iv of latinIvs) {
        const w = formatPosterCellText(iv.text);
        const a = Math.max(tMin, iv.xmin);
        const b = Math.min(tMax, iv.xmax);
        const prev = grouped[grouped.length - 1];
        if (prev && a - prev.t1 <= 0.025 && prev.word.length <= 4 && w.length <= 6) {
          prev.word += w;
          prev.t1 = b;
        } else {
          grouped.push({ word: w, t0: a, t1: b });
        }
      }

      const highlightSpans = latinIvs.map((iv) => ({
        t0: Math.max(tMin, iv.xmin),
        t1: Math.min(tMax, iv.xmax)
      }));

      const picked = grouped.slice(0, 5);
      const cards: TelemetryCard[] = picked.map((g, idx) => {
        const rawIpa = gatherIpaForSpan(ipaTier, g.t0, g.t1);
        return {
          tag: `CS-${String(idx + 1).padStart(2, '0')}`,
          word: g.word,
          ipa: rawIpa ? `/${rawIpa}/` : '',
          t0: g.t0,
          t1: g.t1,
          durMs: Math.max(1, Math.round((g.t1 - g.t0) * 1000))
        };
      });
      return { mode: 'codeswitch', highlightSpans, cards };
    }

    // 3. General monolingual TextGrid: pick up to 5 longest/prominent content intervals evenly across utterance
    if (activeIvs.length > 0) {
      const ranked = [...activeIvs]
        .map((iv) => ({
          word: formatPosterCellText(iv.text),
          t0: Math.max(tMin, iv.xmin),
          t1: Math.min(tMax, iv.xmax),
          dur: Math.min(tMax, iv.xmax) - Math.max(tMin, iv.xmin)
        }))
        .sort((a, b) => b.dur - a.dur)
        .slice(0, Math.min(5, activeIvs.length))
        .sort((a, b) => a.t0 - b.t0);

      const highlightSpans = ranked.map((r) => ({ t0: r.t0, t1: r.t1 }));
      const cards: TelemetryCard[] = ranked.map((r, idx) => {
        const rawIpa = gatherIpaForSpan(ipaTier, r.t0, r.t1);
        return {
          tag: `ND-${String(idx + 1).padStart(2, '0')}`,
          word: r.word,
          ipa: rawIpa ? `/${rawIpa}/` : '',
          t0: r.t0,
          t1: r.t1,
          durMs: Math.max(1, Math.round((r.t1 - r.t0) * 1000))
        };
      });
      return { mode: 'nodes', highlightSpans, cards };
    }
  }

  return { mode: 'nodes', highlightSpans: [], cards: [] };
}

export function renderBraunStripPosterSvg(params: RenderBraunStripParams): {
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
    metrics,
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
  const idPfx = previewMode ? 'pv-bs-' : 'ex-bs-';
  const duration = Math.max(1e-4, tMax - tMin);

  // Active interval tiers & optional point tier
  const intervalEntries = config.intervalTierIndices
    .filter((idx) => idx >= 0 && idx < tg.tiers.length && tg.tiers[idx].kind === 'intervalTier')
    .slice(0, 6)
    .map((tierIdx) => ({ tierIdx, tier: tg.tiers[tierIdx] }));

  const pointTier =
    config.pointTierIndex !== null &&
    config.pointTierIndex >= 0 &&
    config.pointTierIndex < tg.tiers.length &&
    tg.tiers[config.pointTierIndex].kind === 'textTier'
      ? { tierIdx: config.pointTierIndex, tier: tg.tiers[config.pointTierIndex] }
      : null;

  // Preserve original sorted point index BEFORE filtering empty marks so pointNotes keys align 1:1 with PosterModal
  const indexedPoints: IndexedPointEntry[] = pointTier
    ? pointTier.tier.points
        .filter((pt) => pt.number >= tMin - 1e-7 && pt.number <= tMax + 1e-7)
        .sort((a, b) => a.number - b.number)
        .map((pt, origIdx) => ({ pt, origIdx }))
        .filter(
          ({ pt, origIdx }) =>
            resolvePosterText(pt.mark) !== '' ||
            Boolean((config.copy.pointNotes[String(origIdx)] || '').trim())
        )
        .map(({ pt, origIdx }) => {
          const customNote = (config.copy.pointNotes[String(origIdx)] || '').trim();
          const hm = humanizePosterPointMark(pt.mark, customNote);
          return {
            idx: origIdx,
            badge: String(origIdx + 1).padStart(2, '0'),
            time: pt.number,
            rawMark: pt.mark,
            primaryTag: hm.primaryTag || resolvePosterText(pt.mark),
            shortLabel: hm.shortTag || resolvePosterText(pt.mark),
            detailNote: hm.detailNote,
            fullLabel: hm.combinedFull || resolvePosterText(pt.mark),
            hasCustomNote: Boolean(customNote)
          };
        })
    : [];

  const { primaryTier, secondaryTier, isPhonemeChild } = selectStripTiers(intervalEntries.map((e) => e.tier));
  const telemetry = buildTelemetryHighlights({
    primaryTier,
    secondaryTier,
    indexedPoints,
    tMin,
    tMax
  });

  // --------------------------------------------------------------------------
  // Master Layout Coordinates (0.5x of 1800x2400 Python poster)
  // --------------------------------------------------------------------------
  const xL = 48;
  const xR = 852;
  const tL = 64;
  const tR = 836;
  const tapeW = tR - tL; // 772
  const slotY = isEmblem ? 30 : 287;
  const tTop = isEmblem ? 38 : 295;
  const tBot = isEmblem ? 842 : 1084;
  const tapeH = tBot - tTop; // 789 in 3:4, 804 in 1:1

  // --------------------------------------------------------------------------
  // <defs>: Warm brushed anodized aluminum gradient + micro-grain pattern +
  //         millimeter chart grid + dial face + slot shadow (ZERO SVG filters!)
  // --------------------------------------------------------------------------
  const defs =
    `<linearGradient id="${idPfx}alu" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="${BRAUN.chassisTop}"/>` +
    `<stop offset="44%" stop-color="${BRAUN.chassisMid}"/>` +
    `<stop offset="100%" stop-color="${BRAUN.chassisBot}"/>` +
    `</linearGradient>` +
    `<pattern id="${idPfx}brushed" width="32" height="4" patternUnits="userSpaceOnUse">` +
    `<line x1="0" y1="1.1" x2="32" y2="1.1" stroke="#1D1D1B" stroke-opacity="0.028" stroke-width="0.5"/>` +
    `<line x1="0" y1="2.9" x2="32" y2="2.9" stroke="#FFFFFF" stroke-opacity="0.055" stroke-width="0.45"/>` +
    `</pattern>` +
    `<radialGradient id="${idPfx}dial-face" cx="45%" cy="40%" r="62%">` +
    `<stop offset="0%" stop-color="#F7F5F1"/>` +
    `<stop offset="76%" stop-color="${BRAUN.tapePaper}"/>` +
    `<stop offset="100%" stop-color="#E8E6DF"/>` +
    `</radialGradient>` +
    `<linearGradient id="${idPfx}slot-sh" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="#1D1D1B" stop-opacity="0.22"/>` +
    `<stop offset="42%" stop-color="#1D1D1B" stop-opacity="0.07"/>` +
    `<stop offset="100%" stop-color="#1D1D1B" stop-opacity="0"/>` +
    `</linearGradient>` +
    `<pattern id="${idPfx}mm-grid" width="10" height="10" patternUnits="userSpaceOnUse">` +
    `<path d="M 10 0 L 0 0 0 10" fill="none" stroke="${BRAUN.teal}" stroke-opacity="0.09" stroke-width="0.45"/>` +
    `</pattern>` +
    `<pattern id="${idPfx}en-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
    `<line x1="0" y1="0" x2="0" y2="5" stroke="${BRAUN.orange}" stroke-opacity="0.18" stroke-width="1.4"/>` +
    `</pattern>`;

  // --------------------------------------------------------------------------
  // #paper-bg: Warm Gray Brushed Anodized Aluminum Chassis
  // --------------------------------------------------------------------------
  const paperBgGroup =
    config.bgMode === 'transparent'
      ? ''
      : `<g id="paper-bg">` +
        `<rect x="${fmtNum(-bleed)}" y="${fmtNum(-bleed)}" width="${fmtNum(widthPt)}" height="${fmtNum(heightPt)}" fill="url(#${idPfx}alu)"/>` +
        `<rect x="${fmtNum(-bleed)}" y="${fmtNum(-bleed)}" width="${fmtNum(widthPt)}" height="${fmtNum(heightPt)}" fill="url(#${idPfx}brushed)"/>` +
        `</g>`;

  const instrumentParts: string[] = [];
  const editorialParts: string[] = [];

  // --------------------------------------------------------------------------
  // #instrument-panel: Top Braun Kronberg Hardware Console (y = 44..288)
  // --------------------------------------------------------------------------
  if (!isEmblem) {
    // Top chassis horizontal hairline (y = 44)
    instrumentParts.push(
      `<line x1="${xL}" y1="44" x2="${xR}" y2="44" stroke="${BRAUN.graphite}" stroke-width="1.1"/>`
    );

    // Left Console Bay (x = 48..470): Nameplate pill + AC/PS headline + Chinese title + spec line
    instrumentParts.push(`<rect x="${xL}" y="63" width="103" height="18" fill="${BRAUN.orange}"/>`);

    if (!config.pureVisual) {
      const kHzStr =
        hasAudio && audioSampleRate > 0
          ? `${(audioSampleRate / 1000).toFixed(1).replace(/\.0$/, '')} KHZ`
          : 'TEXTGRID';
      editorialParts.push(
        `<text x="${xL + 51.5}" y="72.4" text-anchor="middle" dominant-baseline="central" font-size="8.4" font-weight="700" letter-spacing="0.6" fill="${BRAUN.creamKo}" font-family="${escapeXml(POSTER_MONO_STACK)}">BRAUN · TG-03</text>`,
        `<text x="${xL + 113}" y="75.5" font-size="7.3" font-weight="600" letter-spacing="0.5" fill="${BRAUN.slate}" font-family="${escapeXml(POSTER_MONO_STACK)}">KRONBERG PRECISION CHART RECORDER  ·  ${escapeXml(kHzStr)}</text>`
      );

      // Giant two-line industrial display title (ACOUSTIC / PAPER STRIP) safely bounded inside x = 48..470
      const maxHeadW = 422;
      const headCss = `900 54px ${POSTER_DISPLAY_SANS_STACK}`;
      const headScale = Math.min(1, maxHeadW / Math.max(1, measurePx('PAPER STRIP', headCss)));
      const headSize = 54 * headScale;
      editorialParts.push(
        `<text x="${xL}" y="142" font-size="${fmtNum(headSize, 1)}" font-weight="900" letter-spacing="-1.2" fill="${BRAUN.graphite}" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}">ACOUSTIC</text>`,
        `<text x="${xL}" y="201" font-size="${fmtNum(headSize, 1)}" font-weight="900" letter-spacing="-1.2" fill="${BRAUN.graphite}" font-family="${escapeXml(POSTER_DISPLAY_SANS_STACK)}">PAPER STRIP</text>`
      );

      // Dynamic Chinese title + teal technical parameter subtitle
      const titleStr = config.copy.title.trim() || autoCopy.title || '博朗声纹纸带';
      const sylCount = primaryTier ? primaryTier.intervals.filter((iv) => !isSilentOrPauseToken(iv.text)).length : 0;
      const phCount = secondaryTier ? secondaryTier.intervals.filter((iv) => !isSilentOrPauseToken(iv.text)).length : 0;
      const defaultSubBase =
        config.copy.subtitle.trim() ||
        autoCopy.subtitle ||
        (telemetry.mode === 'codeswitch' ? '中英语码切换线性声学记录' : '线性声学遥测记录');
      const durText = `${duration.toFixed(2).padStart(5, '0')}s`;
      const statSuffix =
        sylCount > 0 && phCount > 0
          ? `${durText} · ${sylCount} 音节 / ${phCount} 音素`
          : sylCount > 0
            ? `${durText} · ${sylCount} 区间`
            : durText;
      const fullSub = config.copy.subtitle.trim()
        ? config.copy.subtitle.trim()
        : `${defaultSubBase} · ${statSuffix}`;

      const zhTitleSize = 23.5;
      const zhCss = `700 ${zhTitleSize}px ${POSTER_SANS_STACK}`;
      const subCss = `700 9.6px ${POSTER_SANS_STACK}`;
      const zhW = measurePx(titleStr, zhCss);
      const subW = measurePx(fullSub, subCss);

      if (zhW + 12 + subW <= 430) {
        editorialParts.push(
          `<text x="${xL}" y="250" font-size="${zhTitleSize}" font-weight="700" letter-spacing="1.6" fill="${BRAUN.graphite}" font-family="${escapeXml(POSTER_SANS_STACK)}">${escapeXml(titleStr)}</text>`,
          `<text x="${fmtNum(xL + zhW + 12)}" y="248" font-size="9.6" font-weight="700" letter-spacing="0.25" fill="${BRAUN.teal}" font-family="${escapeXml(POSTER_SANS_STACK)}">${escapeXml(fullSub)}</text>`
        );
      } else {
        const safeTitle = truncateByGraphemes(titleStr, 424, `700 20px ${POSTER_SANS_STACK}`);
        const safeSub = truncateByGraphemes(fullSub, 424, subCss);
        editorialParts.push(
          `<text x="${xL}" y="244" font-size="20" font-weight="700" letter-spacing="1.0" fill="${BRAUN.graphite}" font-family="${escapeXml(POSTER_SANS_STACK)}">${escapeXml(safeTitle)}</text>`,
          `<text x="${xL}" y="264" font-size="9.6" font-weight="700" letter-spacing="0.25" fill="${BRAUN.teal}" font-family="${escapeXml(POSTER_SANS_STACK)}">${escapeXml(safeSub)}</text>`
        );
      }
    }

    // Center-Right Bay (x = 495..738): Dual Flush-Mounted Dieter Rams Analog Rotary Dials
    const extMetrics = metrics as PosterAcousticMetrics & { medianF0?: number | null; meanF0?: number | null };
    const hasMedianMetric = 'medianF0' in extMetrics && extMetrics.medianF0 !== undefined;
    const rawF0 = hasMedianMetric ? (extMetrics.medianF0 ?? null) : (extMetrics.meanF0 ?? null);
    const pitchEnabled = hasAudio && config.showPitch;
    const activeF0 = pitchEnabled && rawF0 !== null && Number.isFinite(rawF0) ? rawF0 : null;
    const peakActive = hasAudio && metrics.peakDb !== null && Number.isFinite(metrics.peakDb);
    const peakNorm = peakActive && metrics.peakDb !== null ? (metrics.peakDb + 30.0) / 30.0 : 0;
    const f0Norm = activeF0 !== null ? (activeF0 - 50.0) / 250.0 : 0;
    instrumentParts.push(
      renderRamsAnalogDial({
        idPfx,
        cx: 548,
        cy: 162,
        radius: 56,
        normVal: peakNorm,
        hasValue: peakActive,
        title: 'PEAK dBFS',
        valStr: peakActive && metrics.peakDb !== null ? metrics.peakDb.toFixed(2) : '—',
        minLbl: '-30',
        maxLbl: '0dB',
        pureVisual: config.pureVisual
      }),
      renderRamsAnalogDial({
        idPfx,
        cx: 679,
        cy: 162,
        radius: 56,
        normVal: f0Norm,
        hasValue: activeF0 !== null,
        title: hasMedianMetric ? 'MED F0 HZ' : 'MEAN F0 HZ',
        valStr: !pitchEnabled ? 'OFF' : activeF0 !== null ? activeF0.toFixed(1) : '—',
        minLbl: '50',
        maxLbl: '300',
        pureVisual: config.pureVisual
      })
    );

    // Far-Right Bay (x = 761..852, y = 64..266): Iconic Braun Circular Perforated Speaker Grille
    instrumentParts.push(renderBraunCircleGrille(764, 851, 67, 267));
  }

  // Machined dark graphite paper-feed slot (y = 287..296 in 3:4)
  instrumentParts.push(
    `<rect x="${xL}" y="${slotY}" width="${xR - xL}" height="9" fill="${BRAUN.graphite}"/>`,
    `<line x1="${xL}" y1="${slotY + 0.6}" x2="${xR}" y2="${slotY + 0.6}" stroke="#3B3A36" stroke-width="0.6"/>`
  );

  // --------------------------------------------------------------------------
  // #paper-strip: Sprocket-Punched Millimeter Chart-Recorder Paper Tape
  // --------------------------------------------------------------------------
  const holeYs: number[] = [];
  for (let sy = tTop + 17; sy <= tBot - 8; sy += 26) {
    holeYs.push(sy);
  }
  const holeR = 4.6;
  const outerTapePath = buildSerratedTapeOutline(tL, tTop, tapeW, tapeH, 11.0, 6.0);
  const tapeCutoutParts: string[] = [outerTapePath];
  for (const sy of holeYs) {
    for (const sx of [tL + 16, tR - 16]) {
      tapeCutoutParts.push(
        `M ${fmtNum(sx - holeR)} ${fmtNum(sy)} a ${holeR} ${holeR} 0 1 0 ${fmtNum(2 * holeR)} 0 a ${holeR} ${holeR} 0 1 0 ${fmtNum(-2 * holeR)} 0 Z`
      );
    }
  }

  // Stepped pure-vector contact shadow (zero <feGaussianBlur>!)
  const shPath1 = buildSerratedTapeOutline(tL + 2.2, tTop + 3.8, tapeW, tapeH, 11.0, 6.0);
  const shPath2 = buildSerratedTapeOutline(tL + 1.0, tTop + 1.9, tapeW, tapeH, 11.0, 6.0);

  const paperStripParts: string[] = [
    `<path d="${shPath1}" fill="${BRAUN.graphite}" fill-opacity="0.065"/>`,
    `<path d="${shPath2}" fill="${BRAUN.graphite}" fill-opacity="0.095"/>`,
    `<path d="${tapeCutoutParts.join(' ')}" fill="${BRAUN.tapePaper}" fill-rule="evenodd" stroke="#C8C6BE" stroke-width="0.55"/>`,
    // Subtle millimeter coordinate grid inside paper tape interior
    `<rect x="${tL + 30}" y="${tTop + 6}" width="${tapeW - 60}" height="${tapeH - 12}" fill="url(#${idPfx}mm-grid)"/>`,
    // Paper-feed slot cast shadow along top edge of tape
    `<rect x="${tL}" y="${tTop}" width="${tapeW}" height="14" fill="url(#${idPfx}slot-sh)"/>`
  ];

  // Subtle bevel rim around each punched sprocket hole
  for (const sy of holeYs) {
    for (const sx of [tL + 16, tR - 16]) {
      paperStripParts.push(
        `<circle cx="${fmtNum(sx)}" cy="${fmtNum(sy)}" r="${fmtNum(holeR + 0.15)}" fill="none" stroke="${BRAUN.graphite}" stroke-opacity="0.34" stroke-width="0.6"/>`
      );
    }
  }

  // --------------------------------------------------------------------------
  // Dual Synchronized Telemetry Passes (PASS 01 + Dashed Tear Divider + PASS 02)
  // --------------------------------------------------------------------------
  const acousticParts: string[] = [];
  const annotationParts: string[] = [];
  const pointParts: string[] = [];

  const passX0 = 103;
  const passX1 = 797;
  const passSpanW = passX1 - passX0; // 694
  const tSplit = choosePassSplitTime(
    primaryTier,
    intervalEntries.map((e) => e.tier),
    tMin,
    tMax
  );

  const renderStripPass = (
    passIdx: number,
    tStart: number,
    tEnd: number,
    yTop: number
  ) => {
    const tSpan = Math.max(1e-4, tEnd - tStart);
    const tToX = (t: number) => passX0 + ((t - tStart) / tSpan) * passSpanW;
    const xToTime = (x: number) => tStart + ((x - passX0) / passSpanW) * tSpan;

    // Exact 0.5x vertical layout inside pass (280 pt total height)
    const yHdr = yTop;
    const ySpec0 = yTop + 21;
    const ySpec1 = yTop + 121; // 100 pt spectrogram
    const specH = ySpec1 - ySpec0;
    const yWave0 = yTop + 126;
    const yWave1 = yTop + 181; // 55 pt waveform + F0 pen
    const waveH = yWave1 - yWave0;
    const ySyl0 = yTop + 186;
    const ySyl1 = secondaryTier ? yTop + 216 : yTop + 237; // 30 pt syllable row (or full 51 pt if single tier)
    const yIpa0 = ySyl1;
    const yIpa1 = yTop + 237; // 21 pt IPA / secondary row
    const yRuler = yTop + 252;

    // Pass header text (PASS 01 · 0.00–2.68s + aligned utterance quote)
    if (!config.pureVisual) {
      const passLabel = `PASS 0${passIdx + 1}  ·  ${tStart.toFixed(2)}–${tEnd.toFixed(2)}s`;
      editorialParts.push(
        `<text x="${passX0}" y="${fmtNum(yHdr + 12.5)}" font-size="7.5" font-weight="700" letter-spacing="0.6" fill="${BRAUN.orange}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(passLabel)}</text>`
      );
      const quote = buildPassQuote(primaryTier, tStart, tEnd);
      if (quote) {
        const safeQuote = truncateByGraphemes(quote, passSpanW - 146, `700 11.0px ${POSTER_SANS_STACK}`);
        editorialParts.push(
          `<text x="${passX0 + 143}" y="${fmtNum(yHdr + 13)}" font-size="11.0" font-weight="700" letter-spacing="0.35" fill="${BRAUN.graphite}" font-family="${escapeXml(POSTER_SANS_STACK)}">${escapeXml(safeQuote)}</text>`
        );
      }
    }

    // 1. High-resolution Linear Thermal-Ink Spectrogram (Cool-Teal + Carbon Graphite)
    const showSpec = hasAudio && config.showSpectrogram && Boolean(specMatrix);
    if (showSpec && specMatrix) {
      const specUrl = renderBraunSpectrogramDataUrl({
        spec: specMatrix,
        tMin,
        tMax,
        xLeft: passX0,
        trackWidth: passSpanW,
        specHeight: specH,
        xToTime,
        silenceBreakRangesPx: [],
        previewMode
      });
      if (specUrl) {
        acousticParts.push(
          `<image x="${passX0}" y="${fmtNum(ySpec0)}" width="${passSpanW}" height="${fmtNum(specH)}" preserveAspectRatio="none" href="${specUrl}"/>`
        );
      }
    } else {
      acousticParts.push(
        `<rect x="${passX0}" y="${fmtNum(ySpec0)}" width="${passSpanW}" height="${fmtNum(specH)}" fill="${BRAUN.tapePaper}" fill-opacity="0.55"/>`
      );
    }

    // 2. Translucent Braun Signal Orange highlight columns over code-switch / focus spans
    const passHighlights = telemetry.highlightSpans.filter((sp) => sp.t1 > tStart + 1e-4 && sp.t0 < tEnd - 1e-4);
    for (const sp of passHighlights) {
      const sx0 = clamp(tToX(sp.t0), passX0, passX1);
      const sx1 = clamp(tToX(sp.t1), passX0, passX1);
      const sw = Math.max(1.5, sx1 - sx0);
      acousticParts.push(
        `<rect x="${fmtNum(sx0)}" y="${fmtNum(ySpec0)}" width="${fmtNum(sw)}" height="${fmtNum(yWave1 - ySpec0)}" fill="${BRAUN.orange}" fill-opacity="0.085"/>`,
        `<rect x="${fmtNum(sx0)}" y="${fmtNum(ySpec0)}" width="${fmtNum(sw)}" height="${fmtNum(yWave1 - ySpec0)}" fill="url(#${idPfx}en-hatch)"/>`
      );
    }

    // Frequency axis micro-labels inside spectrogram (e.g. 8kHz, 4kHz, 1kHz)
    if (!config.pureVisual && showSpec) {
      const topK = `${(maxFreq / 1000).toFixed(1).replace(/\.0$/, '')}kHz`;
      const midK = `${(maxFreq / 2000).toFixed(1).replace(/\.0$/, '')}kHz`;
      const lowK = `${Math.max(0.5, Math.round(maxFreq / 8000 * 10) / 10).toFixed(1).replace(/\.0$/, '')}kHz`;
      const freqTicks: Array<[number, string]> = [
        [0.09, topK],
        [0.52, midK],
        [0.91, lowK]
      ];
      for (const [frac, flbl] of freqTicks) {
        acousticParts.push(
          `<text x="${passX0 + 4}" y="${fmtNum(ySpec0 + frac * specH)}" font-size="5.6" font-weight="600" fill="${BRAUN.slate}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(flbl)}</text>`
        );
      }
    }

    // 3. Linear Oscilloscope Waveform + Continuous Signal Orange F0 Pitch Pen Trace
    const yWmid = 0.5 * (yWave0 + yWave1);
    const wAmp = waveH * 0.44;
    if (hasAudio && config.showWaveform && waveformBins && waveformBins.length > 0) {
      const nb = waveformBins.length;
      const samples = Math.min(480, Math.max(180, Math.round(passSpanW * 0.65)));
      const cmds: string[] = [];
      for (let i = 0; i <= samples; i++) {
        const px = passX0 + (i / samples) * passSpanW;
        const t = xToTime(px);
        const bIdx = clamp(Math.round(((t - tMin) / duration) * (nb - 1)), 0, nb - 1);
        const [vMin, vMax] = waveformBins[bIdx];
        const yLo = yWmid - clamp(vMax, -1, 1) * wAmp;
        const yHi = yWmid - clamp(vMin, -1, 1) * wAmp;
        cmds.push(`M${fmtNum(px, 1)},${fmtNum(yLo, 1)}L${fmtNum(px, 1)},${fmtNum(yHi, 1)}`);
      }
      acousticParts.push(
        `<path d="${cmds.join('')}" stroke="${BRAUN.graphite}" stroke-opacity="0.80" stroke-width="0.68" stroke-linecap="round"/>`
      );
    }

    if (hasAudio && config.showPitch && f0Runs.length > 0) {
      for (const run of f0Runs) {
        let curPts: Array<{ x: number; y: number }> = [];
        const flush = () => {
          if (curPts.length >= 2) {
            const d = buildSmoothF0Path(curPts);
            acousticParts.push(
              `<path d="${d}" fill="none" stroke="${BRAUN.orange}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`
            );
          }
          curPts = [];
        };
        for (const pt of run) {
          if (pt.t < tStart - 1e-5 || pt.t > tEnd + 1e-5) {
            flush();
            continue;
          }
          const px = clamp(tToX(pt.t), passX0, passX1);
          const py = yWave1 - 4.0 - clamp(pt.normF0, 0, 1) * (waveH - 8.0);
          curPts.push({ x: px, y: py });
        }
        flush();
      }
    }

    // 4. Track Structural Borders & Time Ruler Ticks
    const hasIntervalTrack = Boolean(primaryTier && primaryTier.kind === 'intervalTier');
    const yRulerBase = hasIntervalTrack ? yIpa1 : yWave1;
    const yRulerLbl = hasIntervalTrack ? yRuler : yWave1 + 15;
    acousticParts.push(
      `<rect x="${passX0}" y="${fmtNum(ySpec0)}" width="${passSpanW}" height="${fmtNum(specH)}" fill="none" stroke="${BRAUN.graphite}" stroke-opacity="0.86" stroke-width="0.8"/>`,
      `<rect x="${passX0}" y="${fmtNum(yWave0)}" width="${passSpanW}" height="${fmtNum(waveH)}" fill="none" stroke="${BRAUN.graphite}" stroke-opacity="0.82" stroke-width="0.6"/>`,
      `<line x1="${passX0}" y1="${fmtNum(yWmid)}" x2="${passX1}" y2="${fmtNum(yWmid)}" stroke="${BRAUN.graphite}" stroke-opacity="0.34" stroke-width="0.45" stroke-dasharray="1.5 2.5"/>`,
      ...(hasIntervalTrack
        ? [
            `<rect x="${passX0}" y="${fmtNum(ySyl0)}" width="${passSpanW}" height="${fmtNum(yIpa1 - ySyl0)}" fill="none" stroke="${BRAUN.graphite}" stroke-opacity="0.85" stroke-width="0.72"/>`,
            ...(secondaryTier
              ? [`<line x1="${passX0}" y1="${fmtNum(ySyl1)}" x2="${passX1}" y2="${fmtNum(ySyl1)}" stroke="${BRAUN.graphite}" stroke-opacity="0.78" stroke-width="0.65"/>`]
              : [])
          ]
        : [])
    );

    // Calibrated Time Ruler Ticks (minor & major)
    const majorStep = tSpan <= 3.5 ? 0.5 : tSpan <= 7.5 ? 1.0 : tSpan <= 16 ? 2.0 : 5.0;
    const minorStep = majorStep / 5.0;
    const firstTick = Math.ceil((tStart - 1e-5) / minorStep) * minorStep;
    let lastLabelRight = -999;
    for (let tv = firstTick; tv <= tEnd + 1e-4; tv += minorStep) {
      const px = clamp(tToX(tv), passX0, passX1);
      const isMaj = Math.abs(tv / majorStep - Math.round(tv / majorStep)) < 1e-2;
      acousticParts.push(
        `<line x1="${fmtNum(px)}" y1="${fmtNum(yRulerBase)}" x2="${fmtNum(px)}" y2="${fmtNum(yRulerBase + (isMaj ? 6.5 : 3.0))}" stroke="${BRAUN.graphite}" stroke-opacity="0.82" stroke-width="${isMaj ? '0.8' : '0.45'}"/>`
      );
      if (isMaj && !config.pureVisual) {
        const lbl = `${tv.toFixed(1)}s`;
        const lw = measurePx(lbl, `500 6.5px ${POSTER_MONO_STACK}`);
        const tx = clamp(px, passX0 + lw * 0.5, passX1 - lw * 0.5);
        if (tx - lw * 0.5 >= lastLabelRight + 6) {
          acousticParts.push(
            `<text x="${fmtNum(tx)}" y="${fmtNum(yRulerLbl)}" text-anchor="middle" font-size="6.5" font-weight="500" fill="${BRAUN.slate}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(lbl)}</text>`
          );
          lastLabelRight = tx + lw * 0.5;
        }
      }
    }

    // 5. Primary Syllable / Word Cells + Secondary IPA Row (True-Time Aligned)
    const isSpanHighlighted = (a: number, b: number): boolean => {
      const mid = 0.5 * (a + b);
      return passHighlights.some((sp) => mid >= sp.t0 - 1e-3 && mid <= sp.t1 + 1e-3);
    };

    if (primaryTier && primaryTier.kind === 'intervalTier') {
      const passSyls = primaryTier.intervals.filter((iv) => {
        const mid = 0.5 * (iv.xmin + iv.xmax);
        return mid >= tStart - 1e-3 && mid <= tEnd + 1e-3;
      });

      let lastPrimaryRight = -999;
      let lastIpaRight = -999;

      for (const syl of passSyls) {
        const sx0 = clamp(tToX(syl.xmin), passX0, passX1);
        const sx1 = clamp(tToX(syl.xmax), passX0, passX1);
        const cw = sx1 - sx0;
        if (cw < 0.8) continue;
        const cxCell = 0.5 * (sx0 + sx1);
        const rawLab = formatPosterCellText(syl.text);
        const isPause = isSilentOrPauseToken(syl.text) || rawLab === '';
        const isHi = !isPause && isSpanHighlighted(syl.xmin, syl.xmax);

        // Vertical cell divider across syllable & IPA tracks
        if (sx0 > passX0 + 0.5) {
          annotationParts.push(
            `<line x1="${fmtNum(sx0)}" y1="${fmtNum(ySyl0)}" x2="${fmtNum(sx0)}" y2="${fmtNum(yIpa1)}" stroke="${BRAUN.slate}" stroke-opacity="0.72" stroke-width="0.52"/>`
          );
        }

        if (isHi) {
          // Solid Braun Signal Orange block with reverse-knockout cream typography!
          annotationParts.push(
            `<rect x="${fmtNum(sx0 + 0.5)}" y="${fmtNum(ySyl0 + 0.5)}" width="${fmtNum(Math.max(1.2, cw - 1.0))}" height="${fmtNum(ySyl1 - ySyl0 - 1.0)}" fill="${BRAUN.orange}"/>`
          );
          if (!config.pureVisual) {
            let fSz = cw >= 45 ? 11.5 : cw >= 28 ? 9.5 : 7.8;
            const fontStack = isPureLatinToken(rawLab) ? POSTER_DISPLAY_SANS_STACK : POSTER_SANS_STACK;
            const maxW = Math.max(4, cw - 3);
            const mw = measurePx(rawLab, `700 ${fSz.toFixed(1)}px ${fontStack}`);
            if (mw > maxW) fSz = Math.max(6.0, fSz * (maxW / Math.max(1, mw)));
            const disp = truncateByGraphemes(rawLab, maxW, `700 ${fSz.toFixed(1)}px ${fontStack}`);
            annotationParts.push(
              `<text x="${fmtNum(cxCell)}" y="${fmtNum(0.5 * (ySyl0 + ySyl1) + fSz * 0.35)}" text-anchor="middle" font-size="${fmtNum(fSz, 1)}" font-weight="700" fill="${BRAUN.creamKo}" font-family="${escapeXml(fontStack)}">${escapeXml(disp)}</text>`
            );
            lastPrimaryRight = sx1;
          }
        } else if (isPause) {
          if (!config.pureVisual && cw >= 22) {
            annotationParts.push(
              `<text x="${fmtNum(cxCell)}" y="${fmtNum(0.5 * (ySyl0 + ySyl1) + 2.2)}" text-anchor="middle" font-size="6.0" font-weight="600" letter-spacing="0.4" fill="${BRAUN.slate}" font-family="${escapeXml(POSTER_MONO_STACK)}">PAUSE</text>`
            );
          }
        } else if (!config.pureVisual) {
          let fSz = cw >= 21 ? 12.8 : cw >= 13 ? 10.4 : 8.2;
          const fontStack = IPA_CHAR_RE.test(rawLab) ? POSTER_IPA_STACK : POSTER_SANS_STACK;
          const maxW = Math.max(4, cw - 2.5);
          const mw = measurePx(rawLab, `700 ${fSz.toFixed(1)}px ${fontStack}`);
          if (mw > maxW) fSz = Math.max(6.0, fSz * (maxW / Math.max(1, mw)));
          const disp = truncateByGraphemes(rawLab, maxW, `700 ${fSz.toFixed(1)}px ${fontStack}`);
          const halfW = measurePx(disp, `700 ${fSz.toFixed(1)}px ${fontStack}`) * 0.5;
          if (cxCell - halfW >= lastPrimaryRight - 1.5) {
            annotationParts.push(
              `<text x="${fmtNum(cxCell)}" y="${fmtNum(0.5 * (ySyl0 + ySyl1) + fSz * 0.36)}" text-anchor="middle" font-size="${fmtNum(fSz, 1)}" font-weight="700" fill="${BRAUN.graphite}" font-family="${escapeXml(fontStack)}">${escapeXml(disp)}</text>`
            );
            lastPrimaryRight = cxCell + halfW;
          }
        }

        // Compact IPA grouped underneath each syllable (when secondaryTier is a phoneme child tier)
        if (!isPause && !config.pureVisual && secondaryTier && isPhonemeChild) {
          const ipaStr = gatherIpaForSpan(secondaryTier, syl.xmin, syl.xmax);
          if (ipaStr) {
            let ipaSz = cw >= 26 ? 7.0 : 5.6;
            const ipaCss = `500 ${ipaSz.toFixed(1)}px ${POSTER_IPA_STACK}`;
            const iw = measurePx(ipaStr, ipaCss);
            if (iw <= cw + 3.5) {
              const halfIpa = iw * 0.5;
              if (cxCell - halfIpa >= lastIpaRight + 1.0) {
                annotationParts.push(
                  `<text x="${fmtNum(cxCell)}" y="${fmtNum(0.5 * (yIpa0 + yIpa1) + ipaSz * 0.35)}" text-anchor="middle" font-size="${fmtNum(ipaSz, 1)}" font-weight="500" fill="${isHi ? BRAUN.orange : BRAUN.slate}" font-family="${escapeXml(POSTER_IPA_STACK)}">${escapeXml(ipaStr)}</text>`
                );
                lastIpaRight = cxCell + halfIpa;
              }
            }
          }
        }
      }
    }

    // Independent secondary tier rendering (when secondaryTier is NOT a child phoneme tier)
    if (secondaryTier && secondaryTier.kind === 'intervalTier' && !isPhonemeChild) {
      const secIpa = isTierIpaLike(secondaryTier);
      const secFont = secIpa ? POSTER_IPA_STACK : POSTER_SANS_STACK;
      let lastSecRight = -999;
      for (const iv of secondaryTier.intervals) {
        const mid = 0.5 * (iv.xmin + iv.xmax);
        if (mid < tStart - 1e-3 || mid > tEnd + 1e-3) continue;
        const sx0 = clamp(tToX(iv.xmin), passX0, passX1);
        const sx1 = clamp(tToX(iv.xmax), passX0, passX1);
        const cw = sx1 - sx0;
        if (cw < 1.2) continue;
        if (sx0 > passX0 + 0.5) {
          annotationParts.push(
            `<line x1="${fmtNum(sx0)}" y1="${fmtNum(yIpa0)}" x2="${fmtNum(sx0)}" y2="${fmtNum(yIpa1)}" stroke="${BRAUN.slate}" stroke-opacity="0.55" stroke-width="0.45"/>`
          );
        }
        if (config.pureVisual || isSilentOrPauseToken(iv.text)) continue;
        const txt = formatPosterCellText(iv.text);
        if (!txt) continue;
        let fSz = cw >= 24 ? 7.2 : 5.8;
        const maxW = Math.max(4, cw - 2.5);
        const disp = truncateByGraphemes(txt, maxW, `500 ${fSz.toFixed(1)}px ${secFont}`);
        const halfW = measurePx(disp, `500 ${fSz.toFixed(1)}px ${secFont}`) * 0.5;
        const cxCell = 0.5 * (sx0 + sx1);
        if (cxCell - halfW >= lastSecRight + 1.0) {
          annotationParts.push(
            `<text x="${fmtNum(cxCell)}" y="${fmtNum(0.5 * (yIpa0 + yIpa1) + fSz * 0.35)}" text-anchor="middle" font-size="${fmtNum(fSz, 1)}" font-weight="500" fill="${BRAUN.slate}" font-family="${escapeXml(secFont)}">${escapeXml(disp)}</text>`
          );
          lastSecRight = cxCell + halfW;
        }
      }
    }

    // Optional Point Tier Pinhead Needles along the spectrogram/waveform bridge
    if (indexedPoints.length > 0) {
      const passPts = indexedPoints.filter((pt) => pt.time >= tStart - 1e-4 && pt.time <= tEnd + 1e-4);
      const pinTipY = hasIntervalTrack ? ySyl0 : yWave1 + 5;
      for (const pt of passPts) {
        const px = clamp(tToX(pt.time), passX0, passX1);
        pointParts.push(
          `<line x1="${fmtNum(px)}" y1="${fmtNum(yWave1)}" x2="${fmtNum(px)}" y2="${fmtNum(pinTipY)}" stroke="${BRAUN.orange}" stroke-width="0.9"/>`,
          `<circle cx="${fmtNum(px)}" cy="${fmtNum(pinTipY)}" r="2.2" fill="${BRAUN.orange}"/>`
        );
      }
    }
  };

  // Render PASS 01, dashed perforation divider, and PASS 02
  const pass1Top = isEmblem ? 58 : 315;
  const dividerY = isEmblem ? 351 : 609;
  const pass2Top = isEmblem ? 365 : 623;

  renderStripPass(0, tMin, tSplit, pass1Top);
  paperStripParts.push(
    `<line x1="${tL + 32}" y1="${dividerY}" x2="${tR - 32}" y2="${dividerY}" stroke="${BRAUN.slate}" stroke-opacity="0.7" stroke-width="0.65" stroke-dasharray="4 3"/>`
  );
  renderStripPass(1, tSplit, tMax, pass2Top);

  // --------------------------------------------------------------------------
  // Inside-Tape 5-Column Code-Switch / Key-Node Telemetry Matrix (y = 934..1062 in 3:4)
  // --------------------------------------------------------------------------
  const matTop = isEmblem ? 672 : 934;
  const matBot = isEmblem ? 812 : 1062;
  const colW = passSpanW / 5.0;

  annotationParts.push(
    `<line x1="${passX0}" y1="${matTop}" x2="${passX1}" y2="${matTop}" stroke="${BRAUN.graphite}" stroke-opacity="0.88" stroke-width="1.1"/>`
  );
  for (let c = 1; c < 5; c++) {
    const cxLine = passX0 + c * colW;
    annotationParts.push(
      `<line x1="${fmtNum(cxLine)}" y1="${matTop + 27}" x2="${fmtNum(cxLine)}" y2="${matBot - 4}" stroke="${BRAUN.graphite}" stroke-opacity="0.72" stroke-width="0.52"/>`
    );
  }

  if (!config.pureVisual) {
    const matTitle =
      telemetry.mode === 'codeswitch'
        ? 'CODE-SWITCH TELEMETRY LOG  ·  英文语码切换节点索引'
        : telemetry.mode === 'points'
          ? 'EVENT TELEMETRY LOG  ·  声学标点事件索引'
          : 'ACOUSTIC TELEMETRY LOG  ·  重点声学节点索引';
    const matCount =
      telemetry.mode === 'points'
        ? `${telemetry.cards.length} / ${indexedPoints.length} POINTS  ·  ORANGE HIGHLIGHTS`
        : `${telemetry.cards.length} TOKENS DETECTED  ·  ORANGE HIGHLIGHTS`;

    editorialParts.push(
      `<text x="${passX0}" y="${matTop + 16}" font-size="9.0" font-weight="700" letter-spacing="0.4" fill="${BRAUN.graphite}" font-family="${escapeXml(POSTER_SANS_STACK)}">${escapeXml(matTitle)}</text>`,
      `<text x="${passX1}" y="${matTop + 16}" text-anchor="end" font-size="7.0" font-weight="700" letter-spacing="0.4" fill="${BRAUN.orange}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(matCount)}</text>`
    );

    const maxCardMs = Math.max(250, ...telemetry.cards.map((c) => c.durMs));
    for (let idx = 0; idx < Math.min(5, telemetry.cards.length); idx++) {
      const card = telemetry.cards[idx];
      const cx0 = passX0 + idx * colW + 9;
      const maxCardW = colW - 16;

      // Scale word neatly if long
      let wSize = 16.8;
      const wFont = IPA_CHAR_RE.test(card.word) ? POSTER_IPA_STACK : POSTER_DISPLAY_SANS_STACK;
      const wMeas = measurePx(card.word, `700 ${wSize.toFixed(1)}px ${wFont}`);
      if (wMeas > maxCardW) wSize = Math.max(10.5, wSize * (maxCardW / Math.max(1, wMeas)));
      const safeWord = truncateByGraphemes(card.word, maxCardW, `700 ${wSize.toFixed(1)}px ${wFont}`);
      const safeIpa = card.ipa ? truncateByGraphemes(card.ipa, maxCardW, `500 9.0px ${POSTER_IPA_STACK}`) : '—';
      const timeLine = `${card.t0.toFixed(2)}–${card.t1.toFixed(2)}s  (${card.durMs} ms)`;
      const barW = clamp((card.durMs / maxCardMs) * 90, 12, Math.min(92, maxCardW));

      editorialParts.push(
        `<text x="${fmtNum(cx0)}" y="${matTop + 41}" font-size="7.0" font-weight="700" letter-spacing="0.4" fill="${BRAUN.orange}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(card.tag)}</text>`,
        `<text x="${fmtNum(cx0)}" y="${matTop + 63}" font-size="${fmtNum(wSize, 1)}" font-weight="700" fill="${BRAUN.graphite}" font-family="${escapeXml(wFont)}">${escapeXml(safeWord)}</text>`,
        `<text x="${fmtNum(cx0)}" y="${matTop + 81}" font-size="9.0" font-weight="500" fill="${BRAUN.teal}" font-family="${escapeXml(POSTER_IPA_STACK)}">${escapeXml(safeIpa)}</text>`,
        `<text x="${fmtNum(cx0)}" y="${matTop + 98}" font-size="6.4" font-weight="500" fill="${BRAUN.slate}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(timeLine)}</text>`,
        `<rect x="${fmtNum(cx0)}" y="${matTop + 107}" width="${fmtNum(barW, 1)}" height="3.0" fill="${BRAUN.orange}"/>`
      );
    }
  }

  // --------------------------------------------------------------------------
  // Bottom Anodized Chassis Colophon (y = 1112..1157 in 3:4)
  // --------------------------------------------------------------------------
  const colTop = isEmblem ? 858 : 1112;
  const colBot = isEmblem ? 886 : 1157;
  const colMid = 0.5 * (colTop + colBot);

  instrumentParts.push(
    `<line x1="${xL}" y1="${colTop}" x2="${xR}" y2="${colTop}" stroke="${BRAUN.graphite}" stroke-width="0.8"/>`,
    `<line x1="${xL}" y1="${colBot}" x2="${xR}" y2="${colBot}" stroke="${BRAUN.graphite}" stroke-width="0.8"/>`,
    // Braun Signal Orange pilot power indicator dot
    `<circle cx="${xL + 4}" cy="${fmtNum(colMid)}" r="3.25" fill="${BRAUN.orange}"/>`
  );

  if (!config.pureVisual) {
    const leftFoot = config.copy.footer.trim() || 'BRAUN KRONBERG  ·  MODEL TG-03 ACOUSTIC STRIP';
    const rightFoot = 'EDITION 03/05  ·  TGRID INDUSTRIAL ARCHIVE';
    editorialParts.push(
      `<text x="${xL + 14}" y="${fmtNum(colMid + 2.8)}" font-size="7.5" font-weight="600" letter-spacing="0.5" fill="${BRAUN.graphite}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(truncateByGraphemes(leftFoot, 480, `600 7.5px ${POSTER_MONO_STACK}`))}</text>`,
      `<text x="${xR}" y="${fmtNum(colMid + 2.8)}" text-anchor="end" font-size="7.5" font-weight="600" letter-spacing="0.5" fill="${BRAUN.slate}" font-family="${escapeXml(POSTER_MONO_STACK)}">${escapeXml(rightFoot)}</text>`
    );
  }

  const editorialGroup = editorialParts.length > 0 ? `<g id="editorial-copy">${editorialParts.join('')}</g>` : '';
  const printMarksGroup = config.includeBleed ? renderPrintMarksSvg(trimW, trimH, bleed) : '';

  const svgMarkup =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtNum(widthPt)}pt" height="${fmtNum(heightPt)}pt" viewBox="${fmtNum(-bleed)} ${fmtNum(-bleed)} ${fmtNum(widthPt)} ${fmtNum(heightPt)}">` +
    `<defs>${defs}</defs>` +
    paperBgGroup +
    `<g id="instrument-panel">${instrumentParts.join('')}</g>` +
    `<g id="paper-strip">${paperStripParts.join('')}</g>` +
    `<g id="acoustic-traces">${acousticParts.join('')}</g>` +
    `<g id="annotation-layers">${annotationParts.join('')}</g>` +
    `<g id="point-markers">${pointParts.join('')}</g>` +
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
    activePointCount: indexedPoints.length
  };
}
