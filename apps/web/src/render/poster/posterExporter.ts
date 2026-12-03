import type { TextGrid } from '../../bridge/types';
import { isTauriRuntime } from '../../bridge/PlatformBridge';
import { prefetchTrigraphCache } from '../../layout/richText';
import { ensureIpaFontsLoaded, injectIpaFontsIntoSvg } from '../../utils/ipaFontEmbed';
import { buildSinglePageJpegPdf } from '../../utils/pdfWriter';
import {
  computeEffectivePngScale,
  getBaseStem,
  triggerBlobDownload
} from '../exporter';
import type { EditorSelection } from '../renderScoreSvg';
import {
  BAUHAUS_R_SPEC1,
  BAUHAUS_START_DEG,
  BAUHAUS_TOTAL_DEG,
  VINYL_R_LABEL,
  VINYL_R_SPEC_IN,
  VINYL_R_SPEC_OUT,
  VINYL_R_VINYL_EDGE,
  VINYL_R_WAVE_IN,
  VINYL_START_DEG,
  VINYL_TOTAL_DEG,
  cleanPosterTierName,
  derivePosterAutoCopy,
  extractPolarWaveformBins,
  extractVoicedPitchRuns,
  isAuxiliaryVadTier,
  isSilentOrPauseToken,
  isTierIpaLike,
  parseWaveformPathToBins,
  resolvePosterText,
  tierHasCombiningMarks
} from './polarSolver';
import { renderPolarSpectrogramRaster } from './polarSpectrogram';
import {
  computePosterAcousticMetrics,
  fetchPosterSpecMatrix,
  type PosterAcousticMetrics,
  type PosterSpecMatrix
} from './posterAcoustics';
import { renderBauhausPosterSvg } from './renderBauhausSvg';
import { renderBraunStripPosterSvg } from './renderBraunStripSvg';
import { renderFoldingFanPosterSvg } from './renderFoldingFanSvg';
import { renderRisographPosterSvg } from './renderRisographSvg';
import { renderVinylPosterSvg } from './renderVinylSvg';
import {
  POSTER_TEMPLATE_ORDER,
  type PolarDiscRasterResult,
  type PolarLayout,
  type PolarPointPlacement,
  type PolarRingBand,
  type PosterPrefs,
  type PosterRangeMode,
  type PosterRenderInput,
  type PosterResult,
  type PosterTemplateId
} from './types';

export const POSTER_STORAGE_KEY = 'tgrid-poster-prefs-v1';

export const DEFAULT_POSTER_PREFS: PosterPrefs = {
  template: 'vinyl',
  framing: 'poster_3_4',
  bgMode: 'paper',
  includeBleed: false,
  rangeMode: 'all',
  showSpectrogram: true,
  showWaveform: true,
  showPitch: true,
  pngScale: 3,
  pureVisual: false,
  bgSeed: 202612
};

export function loadPosterPrefs(): PosterPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(POSTER_STORAGE_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      const r = raw as Record<string, unknown>;
      const tplRaw = r.template;
      const template: PosterTemplateId =
        typeof tplRaw === 'string' && POSTER_TEMPLATE_ORDER.includes(tplRaw as PosterTemplateId)
          ? (tplRaw as PosterTemplateId)
          : 'vinyl';
      return {
        template,
        framing: r.framing === 'emblem_1_1' ? 'emblem_1_1' : 'poster_3_4',
        bgMode: r.bgMode === 'transparent' ? 'transparent' : 'paper',
        includeBleed: Boolean(r.includeBleed),
        rangeMode:
          r.rangeMode === 'view' || r.rangeMode === 'selection' || r.rangeMode === 'all'
            ? r.rangeMode
            : 'all',
        showSpectrogram: typeof r.showSpectrogram === 'boolean' ? r.showSpectrogram : true,
        showWaveform: typeof r.showWaveform === 'boolean' ? r.showWaveform : true,
        showPitch: typeof r.showPitch === 'boolean' ? r.showPitch : true,
        pngScale: r.pngScale === 2 || r.pngScale === 3 || r.pngScale === 4 ? r.pngScale : 3,
        pureVisual: Boolean(r.pureVisual),
        bgSeed: typeof r.bgSeed === 'number' && Number.isFinite(r.bgSeed) ? Math.floor(Math.abs(r.bgSeed)) : Math.floor(Math.random() * 900000) + 100000
      };
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_POSTER_PREFS };
}

export function savePosterPrefs(prefs: PosterPrefs): void {
  try {
    localStorage.setItem(POSTER_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function getDefaultPosterTierSelection(tg: TextGrid): {
  intervalTierIndices: number[];
  pointTierIndex: number | null;
} {
  const allIntervals: number[] = [];
  const linguisticIntervals: number[] = [];
  let pointTierIndex: number | null = null;
  for (let i = 0; i < tg.tiers.length; i++) {
    const t = tg.tiers[i];
    if (t.kind === 'intervalTier') {
      allIntervals.push(i);
      if (!isAuxiliaryVadTier(t)) {
        linguisticIntervals.push(i);
      }
    } else if (t.kind === 'textTier' && pointTierIndex === null) {
      pointTierIndex = i;
    }
  }
  const chosen = linguisticIntervals.length > 0 ? linguisticIntervals : allIntervals;
  return { intervalTierIndices: chosen.slice(0, 5), pointTierIndex };
}

export function resolvePosterTimeRange(
  tg: TextGrid,
  rangeMode: PosterRangeMode,
  viewDomain: { min: number; max: number } | null,
  playRange: { start: number; end: number } | null,
  selection: EditorSelection
): { tMin: number; tMax: number; duration: number } {
  const gMin = Number.isFinite(tg.xmin) ? tg.xmin : 0;
  const gMax = Number.isFinite(tg.xmax) && tg.xmax > gMin ? tg.xmax : gMin + 1;

  let tMin = gMin;
  let tMax = gMax;

  if (rangeMode === 'view' && viewDomain && viewDomain.max > viewDomain.min + 1e-5) {
    tMin = Math.max(gMin, viewDomain.min);
    tMax = Math.min(gMax, viewDomain.max);
  } else if (rangeMode === 'selection') {
    if (playRange && playRange.end > playRange.start + 1e-5) {
      tMin = Math.max(gMin, playRange.start);
      tMax = Math.min(gMax, playRange.end);
    } else if (selection?.kind === 'interval') {
      const iv = tg.tiers[selection.tierIndex]?.intervals[selection.itemIndex];
      if (iv && iv.xmax > iv.xmin + 1e-5) {
        tMin = Math.max(gMin, iv.xmin);
        tMax = Math.min(gMax, iv.xmax);
      }
    }
  }

  if (tMax <= tMin + 1e-5) {
    tMin = gMin;
    tMax = gMax;
  }
  return { tMin, tMax, duration: Math.max(1e-4, tMax - tMin) };
}

interface PosterAcousticBundle {
  slicedTg: TextGrid;
  specMatrix: PosterSpecMatrix | null;
  discRaster: PolarDiscRasterResult | null;
  waveformBins: Array<[number, number]> | null;
  f0Runs: Array<Array<{ t: number; normF0: number }>>;
  metrics: PosterAcousticMetrics;
}

const MAX_POSTER_ACOUSTIC_CACHE = 6;
const posterAcousticCache = new Map<string, PosterAcousticBundle>();
const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;

function getObjectId(obj: object | null | undefined): number {
  if (!obj) return 0;
  let id = objectIds.get(obj);
  if (id === undefined) {
    id = nextObjectId++;
    objectIds.set(obj, id);
  }
  return id;
}

function setPosterAcousticCache(key: string, bundle: PosterAcousticBundle): void {
  if (posterAcousticCache.has(key)) {
    posterAcousticCache.delete(key);
  }
  posterAcousticCache.set(key, bundle);
  while (posterAcousticCache.size > MAX_POSTER_ACOUSTIC_CACHE) {
    const oldestKey = posterAcousticCache.keys().next().value;
    if (oldestKey !== undefined) posterAcousticCache.delete(oldestKey);
    else break;
  }
}

function buildPolarLayoutMeta(params: {
  template: 'vinyl' | 'bauhaus';
  tg: TextGrid;
  tMin: number;
  tMax: number;
  intervalTierIndices: number[];
  pointTierIndex: number | null;
  pointNotes: Record<string, string>;
  cx: number;
  cy: number;
}): PolarLayout {
  const { template, tg, tMin, tMax, intervalTierIndices, pointTierIndex, pointNotes, cx, cy } = params;
  const duration = Math.max(1e-4, tMax - tMin);
  const startDeg = template === 'vinyl' ? VINYL_START_DEG : BAUHAUS_START_DEG;
  const totalDeg = template === 'vinyl' ? VINYL_TOTAL_DEG : BAUHAUS_TOTAL_DEG;
  const endDeg = startDeg + totalDeg;

  const rings: PolarRingBand[] = intervalTierIndices
    .filter((idx) => idx >= 0 && idx < tg.tiers.length && tg.tiers[idx].kind === 'intervalTier')
    .slice(0, 6)
    .map((tierIdx, ringIndex) => {
      const tier = tg.tiers[tierIdx];
      return {
        tierIdx,
        ringIndex,
        name: cleanPosterTierName(tier.name, `层 ${ringIndex + 1}`),
        rIn: 0,
        rOut: 0,
        rMid: 0,
        fontSize: 10,
        isIpaLike: isTierIpaLike(tier),
        hasCombining: tierHasCombiningMarks(tier)
      };
    });

  let ring0IsUmbrella = false;
  if (rings.length >= 3 && !isAuxiliaryVadTier(tg.tiers[rings[0].tierIdx])) {
    const r0Tier = tg.tiers[rings[0].tierIdx];
    const r1Tier = tg.tiers[rings[1].tierIdx];
    const r0Active = r0Tier.intervals.filter(
      (iv) => iv.xmax > tMin + 1e-8 && iv.xmin < tMax - 1e-8 && !isSilentOrPauseToken(iv.text)
    );
    const r1Active = r1Tier.intervals.filter(
      (iv) => iv.xmax > tMin + 1e-8 && iv.xmin < tMax - 1e-8 && !isSilentOrPauseToken(iv.text)
    );
    if (r0Active.length <= 2 && r1Active.length >= Math.max(4, r0Active.length * 3)) {
      const cov = r0Active.reduce(
        (acc, iv) => acc + Math.max(0, Math.min(tMax, iv.xmax) - Math.max(tMin, iv.xmin)),
        0
      );
      if (cov / duration > 0.55) {
        ring0IsUmbrella = true;
      }
    }
  }

  const pointTier =
    pointTierIndex !== null &&
    pointTierIndex >= 0 &&
    pointTierIndex < tg.tiers.length &&
    tg.tiers[pointTierIndex].kind === 'textTier'
      ? tg.tiers[pointTierIndex]
      : null;

  const points: PolarPointPlacement[] = [];
  if (pointTier) {
    const rawPts = pointTier.points
      .filter((pt) => pt.number >= tMin - 1e-7 && pt.number <= tMax + 1e-7)
      .sort((a, b) => a.number - b.number);
    for (let i = 0; i < rawPts.length; i++) {
      const pt = rawPts[i];
      points.push({
        idx: i,
        time: pt.number,
        rawMark: pt.mark,
        mark: resolvePosterText(pt.mark) || `P${i + 1}`,
        note: (pointNotes[String(i)] || '').trim(),
        trueAngleDeg: 0,
        badgeAngleDeg: 0
      });
    }
  }

  return {
    template,
    cx,
    cy,
    startDeg,
    totalDeg,
    endDeg,
    tMin,
    tMax,
    duration,
    bnds: [],
    cols: [],
    thetaLin: [],
    thetaVar: [],
    rings,
    pointTierIdx: pointTier ? pointTierIndex : null,
    pointTierName: pointTier ? cleanPosterTierName(pointTier.name, '标点层') : null,
    points,
    rTone: 0,
    rTimeAxis: 0,
    rPlatter: 0,
    rBadge: 0,
    rBridgeOut: 0,
    ring0IsUmbrella,
    wordBoundaries: [],
    sylBoundaries: [],
    broadBoundaries: []
  };
}

/**
 * Main entry: renders the complete artistic voiceprint poster SVG (preview or full export quality).
 * Decouples heavy acoustic/spectrogram raster synthesis from lightweight copy/text SVG assembly
 * via a bounded LRU cache so copy/pureVisual edits do not recompute acoustic rasters.
 */
export async function renderPoster(input: PosterRenderInput): Promise<PosterResult> {
  const { bridge, tg, config, previewMode } = input;
  const { tMin, tMax, duration } = resolvePosterTimeRange(
    tg,
    config.rangeMode,
    input.viewDomain,
    input.playRange,
    input.selection
  );

  const isEmblem = config.framing === 'emblem_1_1';
  const sampleRate = input.audioSampleRate || input.analysis?.sampleRate || 0;
  const maxFreq = input.maxFreq || 8000;
  const isPolarTemplate = config.template === 'vinyl' || config.template === 'bauhaus';
  const cx = config.template === 'vinyl' ? 450.0 : isEmblem ? 450.0 : 472.0;
  const cy = config.template === 'vinyl' ? (isEmblem ? 478.0 : 568.0) : isEmblem ? 560.0 : 574.0;

  const dynKey = input.dynRange ?? '';
  const f0Key = input.f0RangeOverride
    ? `${input.f0RangeOverride.floor}:${input.f0RangeOverride.ceil}`
    : 'auto';
  const analysisKey = input.analysis
    ? `${input.analysis.sessionId}:${getObjectId(input.analysis)}:${input.analysis.f0Floor}:${input.analysis.f0Ceil}:${input.analysis.pitchTrack?.length ?? 0}`
    : '0';

  const acousticCacheKey = [
    getObjectId(tg),
    tg.tiers.length,
    input.hasAudio ? 1 : 0,
    getObjectId(input.audioBuffer),
    analysisKey,
    input.audioOffset,
    sampleRate,
    tMin.toFixed(6),
    tMax.toFixed(6),
    config.template,
    config.framing,
    config.bgMode,
    config.showSpectrogram ? 1 : 0,
    config.showWaveform ? 1 : 0,
    config.showPitch ? 1 : 0,
    dynKey,
    maxFreq,
    f0Key,
    previewMode ? 1 : 0
  ].join('|');

  let bundle = posterAcousticCache.get(acousticCacheKey);
  if (bundle) {
    // Refresh LRU order
    setPosterAcousticCache(acousticCacheKey, bundle);
  } else {
    // Slice to active time range while preserving original tier indices 1:1
    const [slicedTg] = await Promise.all([
      bridge.sliceTextGrid(tg, { tMin, tMax }),
      ensureIpaFontsLoaded(['sans'])
    ]);
    await prefetchTrigraphCache(slicedTg, bridge);

    const extractWaveform = async (nBins: number): Promise<Array<[number, number]> | null> => {
      if (!input.hasAudio || !config.showWaveform) return null;
      let bins = extractPolarWaveformBins(input.audioBuffer, input.audioOffset, tMin, tMax, nBins);
      if (!bins && input.analysis) {
        try {
          const wfPath = await bridge.computeWaveformPath(
            input.analysis.sessionId,
            [{ x0: 0, x1: nBins, t0: tMin, t1: tMax, collapsed: false }],
            0,
            100
          );
          bins = parseWaveformPathToBins(wfPath, 0, 100, nBins);
        } catch {
          bins = null;
        }
      }
      return bins;
    };

    const f0Runs =
      input.hasAudio && config.showPitch
        ? extractVoicedPitchRuns(input.analysis, tMin, tMax, input.f0RangeOverride)
        : [];

    if (!isPolarTemplate) {
      const [specMatrix, waveformBins] = await Promise.all([
        config.showSpectrogram && input.hasAudio && input.analysis
          ? fetchPosterSpecMatrix({
              bridge,
              analysis: input.analysis,
              hasAudio: input.hasAudio,
              showSpectrogram: config.showSpectrogram,
              tMin,
              tMax,
              maxFreq,
              dynRange: input.dynRange ?? 54,
              previewMode
            })
          : Promise.resolve(null),
        extractWaveform(previewMode ? 360 : 540)
      ]);
      const metrics =
        config.template === 'braun_strip'
          ? computePosterAcousticMetrics({
              hasAudio: input.hasAudio,
              audioBuffer: input.audioBuffer,
              audioOffset: input.audioOffset,
              analysis: input.analysis,
              tMin,
              tMax
            })
          : { peakDb: null, meanF0: null, medianF0: null };

      bundle = {
        slicedTg,
        specMatrix,
        discRaster: null,
        waveformBins,
        f0Runs,
        metrics
      };
    } else {
      // Bauhaus inner radius scaled so `R_SPEC1 / BAUHAUS_R_SPEC1` covers full `[96..189]` radial span
      const bauhausSpecIn = (96.0 / 189.0) * BAUHAUS_R_SPEC1;
      const [discRaster, waveformBins] = await Promise.all([
        config.showSpectrogram && input.hasAudio && input.analysis
          ? renderPolarSpectrogramRaster({
              style: config.template,
              bridge,
              analysis: input.analysis,
              hasAudio: input.hasAudio,
              showSpectrogram: config.showSpectrogram,
              tMin,
              tMax,
              maxFreq,
              dynRange: input.dynRange ?? (config.template === 'vinyl' ? 60 : 52),
              previewMode,
              cx,
              cy,
              startDeg: config.template === 'vinyl' ? VINYL_START_DEG : BAUHAUS_START_DEG,
              totalDeg: config.template === 'vinyl' ? VINYL_TOTAL_DEG : BAUHAUS_TOTAL_DEG,
              rLabel: VINYL_R_LABEL,
              rWaveIn: VINYL_R_WAVE_IN,
              rSpecIn: config.template === 'vinyl' ? VINYL_R_SPEC_IN : bauhausSpecIn,
              rSpecOut: config.template === 'vinyl' ? VINYL_R_SPEC_OUT : BAUHAUS_R_SPEC1,
              rVinylEdge: VINYL_R_VINYL_EDGE
            })
          : Promise.resolve(null),
        extractWaveform(
          config.template === 'vinyl' ? (previewMode ? 480 : 720) : previewMode ? 420 : 620
        )
      ]);

      bundle = {
        slicedTg,
        specMatrix: null,
        discRaster,
        waveformBins,
        f0Runs,
        metrics: { peakDb: null, meanF0: null, medianF0: null }
      };
    }

    setPosterAcousticCache(acousticCacheKey, bundle);
  }

  const { slicedTg, specMatrix, discRaster, waveformBins, f0Runs, metrics } = bundle;

  // --------------------------------------------------------------------------
  // Branch A: Linear & Fan Templates (`braun_strip`, `folding_fan`, `risograph`)
  // --------------------------------------------------------------------------
  if (
    config.template === 'braun_strip' ||
    config.template === 'folding_fan' ||
    config.template === 'risograph'
  ) {
    const validRings: PolarRingBand[] = config.intervalTierIndices
      .filter((idx) => idx >= 0 && idx < slicedTg.tiers.length && slicedTg.tiers[idx].kind === 'intervalTier')
      .slice(0, 6)
      .map((tierIdx, ringIndex) => {
        const tier = slicedTg.tiers[tierIdx];
        return {
          tierIdx,
          ringIndex,
          name: cleanPosterTierName(tier.name, `层 ${ringIndex + 1}`),
          rIn: 0,
          rOut: 0,
          rMid: 0,
          fontSize: 10,
          isIpaLike: isTierIpaLike(tier),
          hasCombining: tierHasCombiningMarks(tier)
        };
      });

    const pointTierObj =
      config.pointTierIndex !== null &&
      config.pointTierIndex >= 0 &&
      config.pointTierIndex < slicedTg.tiers.length &&
      slicedTg.tiers[config.pointTierIndex].kind === 'textTier'
        ? slicedTg.tiers[config.pointTierIndex]
        : null;

    const autoCopy = derivePosterAutoCopy({
      tg: slicedTg,
      filename: input.filename,
      template: config.template,
      tMin,
      tMax,
      rings: validRings,
      pointTierName: pointTierObj ? pointTierObj.name || '标点层' : null,
      hasAudio: input.hasAudio,
      audioSampleRate: sampleRate
    });

    const rendered =
      config.template === 'braun_strip'
        ? renderBraunStripPosterSvg({
            tg: slicedTg,
            tMin,
            tMax,
            config,
            autoCopy,
            specMatrix,
            waveformBins,
            f0Runs,
            metrics,
            hasAudio: input.hasAudio,
            audioSampleRate: sampleRate,
            maxFreq,
            previewMode
          })
        : config.template === 'folding_fan'
          ? renderFoldingFanPosterSvg({
              tg: slicedTg,
              tMin,
              tMax,
              config,
              autoCopy,
              specMatrix,
              waveformBins,
              f0Runs,
              hasAudio: input.hasAudio,
              maxFreq,
              previewMode
            })
          : renderRisographPosterSvg({
              tg: slicedTg,
              tMin,
              tMax,
              config,
              autoCopy,
              specMatrix,
              waveformBins,
              f0Runs,
              hasAudio: input.hasAudio,
              audioSampleRate: sampleRate,
              previewMode
            });

    const estimatedBytes = new TextEncoder().encode(rendered.svgMarkup).length;
    return {
      svgMarkup: rendered.svgMarkup,
      widthPt: rendered.widthPt,
      heightPt: rendered.heightPt,
      trimWidthPt: rendered.trimWidthPt,
      trimHeightPt: rendered.trimHeightPt,
      bleedPt: rendered.bleedPt,
      tMin,
      tMax,
      duration,
      estimatedBytes,
      autoCopy,
      activeIntervalCount: rendered.activeIntervalCount,
      activePointCount: rendered.activePointCount
    };
  }

  // --------------------------------------------------------------------------
  // Branch B: Polar Exhibition Templates (`vinyl`, `bauhaus`)
  // --------------------------------------------------------------------------
  const layout = buildPolarLayoutMeta({
    template: config.template,
    tg: slicedTg,
    tMin,
    tMax,
    intervalTierIndices: config.intervalTierIndices,
    pointTierIndex: config.pointTierIndex,
    pointNotes: config.copy.pointNotes,
    cx,
    cy
  });

  const autoCopy = derivePosterAutoCopy({
    tg: slicedTg,
    filename: input.filename,
    template: config.template,
    tMin,
    tMax,
    rings: layout.rings,
    pointTierName: layout.pointTierName,
    hasAudio: input.hasAudio,
    audioSampleRate: sampleRate
  });

  const rendered =
    config.template === 'vinyl'
      ? renderVinylPosterSvg({
          tg: slicedTg,
          layout,
          config,
          autoCopy,
          discRaster,
          waveformBins,
          f0Runs,
          hasAudio: input.hasAudio,
          audioSampleRate: sampleRate,
          maxFreq,
          previewMode
        })
      : renderBauhausPosterSvg({
          tg: slicedTg,
          layout,
          config,
          autoCopy,
          discRaster,
          waveformBins,
          f0Runs,
          hasAudio: input.hasAudio,
          audioSampleRate: sampleRate,
          maxFreq,
          previewMode
        });

  const estimatedBytes = new TextEncoder().encode(rendered.svgMarkup).length;

  return {
    ...rendered,
    tMin,
    tMax,
    duration,
    estimatedBytes,
    autoCopy,
    activeIntervalCount: layout.rings.length,
    activePointCount: layout.points.length
  };
}

export async function renderPosterPreview(input: PosterRenderInput): Promise<PosterResult> {
  return renderPoster({ ...input, previewMode: true });
}


export async function renderPosterPngBlob(input: PosterRenderInput): Promise<{
  blob: Blob;
  width: number;
  height: number;
  effectiveScale: number;
  scaleCapped: boolean;
}> {
  const res = await renderPoster({ ...input, previewMode: false });
  const embeddedSvg = await injectIpaFontsIntoSvg(res.svgMarkup);
  const { effectiveScale, scaleCapped } = computeEffectivePngScale(
    res.widthPt,
    res.heightPt,
    input.config.pngScale
  );
  const w = Math.max(1, Math.round(res.widthPt * effectiveScale));
  const h = Math.max(1, Math.round(res.heightPt * effectiveScale));

  const url = URL.createObjectURL(new Blob([embeddedSvg], { type: 'image/svg+xml;charset=utf-8' }));

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          reject(new Error('无法创建 2D 画布上下文'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        canvas.toBlob((blob) => {
          if (!blob) {
            reject(new Error('PNG 编码失败'));
            return;
          }
          resolve({ blob, width: w, height: h, effectiveScale, scaleCapped });
        }, 'image/png');
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      let detail = '';
      try {
        const parsed = new DOMParser().parseFromString(embeddedSvg, 'image/svg+xml');
        const errNode = parsed.querySelector('parsererror');
        if (errNode?.textContent) {
          detail = ` (${errNode.textContent.replace(/\s+/g, ' ').trim().slice(0, 140)})`;
        }
      } catch {
        // ignore
      }
      reject(new Error(`海报 SVG 光栅化失败${detail}`));
    };
    img.src = url;
  });
}

function buildPosterFileStem(filename: string, template: string, framing: string): string {
  const stem = getBaseStem(filename);
  const frameTag = framing === 'emblem_1_1' ? 'emblem' : 'poster';
  return `${stem}_${template}_${frameTag}`;
}

export async function exportPosterSvg(
  input: PosterRenderInput
): Promise<{ savedPath: string | null; filename: string; bytes: number }> {
  const res = await renderPoster({ ...input, previewMode: false });
  const embeddedSvg = await injectIpaFontsIntoSvg(res.svgMarkup);
  const svgBytes = new TextEncoder().encode(embeddedSvg);
  const fname = `${buildPosterFileStem(input.filename, input.config.template, input.config.framing)}.svg`;

  if (isTauriRuntime()) {
    const savedPath = await input.bridge.saveNativeFileDialog(
      fname,
      [{ name: '矢量海报 (SVG)', extensions: ['svg'] }],
      svgBytes,
      { title: '导出声纹海报 (SVG)' }
    );
    return { savedPath, filename: fname, bytes: svgBytes.length };
  }

  triggerBlobDownload(new Blob([embeddedSvg], { type: 'image/svg+xml;charset=utf-8' }), fname);
  return { savedPath: null, filename: fname, bytes: svgBytes.length };
}

export async function exportPosterPng(
  input: PosterRenderInput
): Promise<{
  savedPath: string | null;
  filename: string;
  width: number;
  height: number;
  effectiveScale: number;
  scaleCapped: boolean;
}> {
  const png = await renderPosterPngBlob(input);
  const fname = `${buildPosterFileStem(input.filename, input.config.template, input.config.framing)}.png`;

  if (isTauriRuntime()) {
    const bytes = new Uint8Array(await png.blob.arrayBuffer());
    const savedPath = await input.bridge.saveNativeFileDialog(
      fname,
      [{ name: '高清海报 (PNG)', extensions: ['png'] }],
      bytes,
      { title: '导出声纹海报 (PNG)' }
    );
    return {
      savedPath,
      filename: fname,
      width: png.width,
      height: png.height,
      effectiveScale: png.effectiveScale,
      scaleCapped: png.scaleCapped
    };
  }

  triggerBlobDownload(png.blob, fname);
  return {
    savedPath: null,
    filename: fname,
    width: png.width,
    height: png.height,
    effectiveScale: png.effectiveScale,
    scaleCapped: png.scaleCapped
  };
}

export async function copyPosterPngToClipboard(
  input: PosterRenderInput
): Promise<{ width: number; height: number }> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
    throw new Error('当前环境不支持复制图片到剪贴板');
  }
  // Start rendering synchronously and pass Promise<Blob> into ClipboardItem before any await
  // so Safari / macOS WKWebView user-activation gesture tokens do not expire during rasterization.
  const pngPromise = renderPosterPngBlob(input);
  const blobPromise = pngPromise.then((res) => res.blob);
  blobPromise.catch(() => {});

  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotAllowedError') {
      throw err;
    }
    const png = await pngPromise;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png.blob })]);
  }

  const png = await pngPromise;
  return { width: png.width, height: png.height };
}

/**
 * Direct high-DPI PDF 1.4 export without triggering any OS / browser print dialog.
 * Rasterizes the font-embedded SVG at print resolution (≥ 3×, respecting 4× user setting
 * and browser canvas safety caps), encodes as high-quality RGB JPEG, and wraps into a
 * spec-compliant single-page PDF matching the poster's exact physical pt dimensions.
 */
export async function exportPosterPdf(input: PosterRenderInput): Promise<{
  savedPath: string | null;
  filename: string;
  bytes: number;
  width: number;
  height: number;
  widthMm: number;
  heightMm: number;
  effectiveScale: number;
  scaleCapped: boolean;
}> {
  const res = await renderPoster({ ...input, previewMode: false });
  const embeddedSvg = await injectIpaFontsIntoSvg(res.svgMarkup);
  const requestedScale = Math.max(input.config.pngScale, 3);
  const { effectiveScale, scaleCapped } = computeEffectivePngScale(
    res.widthPt,
    res.heightPt,
    requestedScale
  );
  const w = Math.max(1, Math.round(res.widthPt * effectiveScale));
  const h = Math.max(1, Math.round(res.heightPt * effectiveScale));

  const url = URL.createObjectURL(new Blob([embeddedSvg], { type: 'image/svg+xml;charset=utf-8' }));

  const jpegBytes = await new Promise<Uint8Array>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          reject(new Error('无法创建 2D 画布上下文'));
          return;
        }
        // Paint opaque white paper base so transparent-background posters never turn black in JPEG
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('PDF 图像编码失败'));
              return;
            }
            blob
              .arrayBuffer()
              .then((buf) => resolve(new Uint8Array(buf)))
              .catch(reject);
          },
          'image/jpeg',
          0.96
        );
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      let detail = '';
      try {
        const parsed = new DOMParser().parseFromString(embeddedSvg, 'image/svg+xml');
        const errNode = parsed.querySelector('parsererror');
        if (errNode?.textContent) {
          detail = ` (${errNode.textContent.replace(/\s+/g, ' ').trim().slice(0, 140)})`;
        }
      } catch {
        // ignore
      }
      reject(new Error(`海报 PDF 渲染失败${detail}`));
    };
    img.src = url;
  });

  const stem = buildPosterFileStem(input.filename, input.config.template, input.config.framing);
  const pdfBytes = buildSinglePageJpegPdf({
    jpegBytes,
    pixelWidth: w,
    pixelHeight: h,
    pageWidthPt: res.widthPt,
    pageHeightPt: res.heightPt,
    title: res.autoCopy.title || stem
  });
  const fname = `${stem}.pdf`;
  const widthMm = Math.round((res.widthPt * 25.4) / 72);
  const heightMm = Math.round((res.heightPt * 25.4) / 72);

  if (isTauriRuntime()) {
    const savedPath = await input.bridge.saveNativeFileDialog(
      fname,
      [{ name: '便携文档 (PDF)', extensions: ['pdf'] }],
      pdfBytes,
      { title: '保存声纹海报 (PDF)' }
    );
    return {
      savedPath,
      filename: fname,
      bytes: pdfBytes.length,
      width: w,
      height: h,
      widthMm,
      heightMm,
      effectiveScale,
      scaleCapped
    };
  }

  triggerBlobDownload(new Blob([pdfBytes], { type: 'application/pdf' }), fname);
  return {
    savedPath: null,
    filename: fname,
    bytes: pdfBytes.length,
    width: w,
    height: h,
    widthMm,
    heightMm,
    effectiveScale,
    scaleCapped
  };
}
