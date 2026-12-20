import type { AudioAnalysisSummary, PlatformBridge, TextGrid, ZipEntryInput } from '../bridge/types';
import {
  computeLayout,
  resolveTierScaleKey,
  resolveTierScaleMode,
  type BandLayout,
  type GlobalScaleMode,
  type ScoreLayout,
  type TierScaleMode
} from '../layout/computeLayout.ts';
import {
  SVG_NS,
  formatCaptionTimeText,
  getExportPalette,
  resolveScreenCueOpacities
} from '../layout/legendCore.ts';
import {
  IPA_COMPAT_FONT_STACK,
  IPA_FONT_STACK,
  MONO_COMPAT_FONT_STACK,
  SANS_COMPAT_FONT_STACK,
  SERIF_COMPAT_FONT_STACK,
  SERIF_FONT_STACK,
  SYMBOL_COMPAT_FONT_STACK,
  formatDisplayTick,
  prefetchTrigraphCache
} from '../layout/richText.ts';
import {
  renderScoreSvg,
  type BandSpecRenderResult,
  type EditorSelection
} from './renderScoreSvg.ts';
import type { F0RangeBounds } from '../utils/f0Range';
import {
  detectReferencedIpaFonts,
  ensureIpaFontsLoaded,
  estimateEmbeddedFontBytes,
  injectIpaFontsIntoSvg
} from '../utils/ipaFontEmbed.ts';
import { buildHybridVectorPdfFromSvg, type PdfRawImage } from '../utils/pdfWriter.ts';
import { createDefaultStyleDocument, hasAnyCustomStyle } from '../style/palettes.ts';
import { propagateStylesOnTierChange } from '../style/reconcileStyle.ts';
import type { StyleDocument } from '../style/types';
import { resolveExportBandConcurrency, runBoundedPool } from '../utils/boundedPool.ts';

export type ExportFormat = 'pdf' | 'svg' | 'png';
export type ExportColorMode = 'color' | 'bw-gray' | 'bw-pattern';
export type ExportF0ScaleMode = 'hz' | 'log' | 'semitone' | 't-value';
export type ExportPresetId =
  | 'journal-bw'
  | 'paper-color'
  | 'match-canvas'
  | 'screen'
  | 'journal'
  | 'slides'
  | 'lines';

export interface ExportPrefs {
  format: ExportFormat;
  rangeMode: 'all' | 'view' | 'selection' | 'custom';
  customStart: number | null;
  customEnd: number | null;
  specMode: 'contour' | 'external-zip' | 'curves-only' | 'embed-defs';
  dpi: 300 | 600;
  /** Backwards-compatible multiplier kept in sync with `dpi` (300 -> 3, 600 -> 6). */
  pngScale: 2 | 3 | 6;
  pngShowBackdrop: boolean;
  widthPreset: 'window' | 'single-col' | 'full-col' | 'single-line';
  colorMode: ExportColorMode;
  /** Backwards-compatible palette key kept in sync with `colorMode`. */
  palette: 'warm' | 'bw';
  transparentBg: boolean;
  presentationBoost: boolean;
  // Independent acoustic layer toggles
  showWaveform: boolean;
  showSpectrogram: boolean;
  showPitch: boolean;
  showFormants: boolean;
  // Acoustic & time calibration
  zeroRelativeTime: boolean;
  f0ScaleMode: ExportF0ScaleMode;
  /** Max formant bandwidth filter in Hz (default 450; 0 disables filtering). */
  formantMaxBandwidthHz: number;
  // Annotation & typography
  trigraphMode: 'ipa-only' | 'dual' | 'raw-only';
  hideMetaSymbols: boolean;
  hideStretchCues: boolean;
  hideScaleBadges: boolean;
  showCaption: boolean;
  showLinearScaleBar: boolean;
  scaleMode: 'follow' | 'linear' | 'mixed' | 'adaptive';
  tickPrecision: '2' | '3' | 'full' | 'none';
  tickFixedDecimals: boolean;
  marginPreset: 'tight' | 'standard' | 'wide';
  specDynRange: 45 | 52 | 58;
  contourLevels: 4 | 6 | 8;
  semanticGroups: boolean;
  roundCoords: boolean;
  fontStrategy: 'ipa' | 'serif';
  svgFontMode: 'embed' | 'compat';
  // Unified legend controls
  legendMode: 'full' | 'compact' | 'off';
  showAcousticLegend: boolean;
  showStyleLegend: boolean;
  legendLang: 'zh' | 'en';
  activePreset: ExportPresetId | null;
}

export const EXPORT_STORAGE_KEY = 'textgrid_export_prefs_v1';
const MAX_CANVAS_DIM = 16384;
const MAX_CANVAS_AREA = 16384 * 8192;
const CM_PER_INCH = 2.54;
const PT_PER_INCH = 72;
const CSS_PX_PER_INCH = 96;
const PT_PER_CM = PT_PER_INCH / CM_PER_INCH;

const VALID_PRESETS = new Set<ExportPresetId>([
  'journal-bw',
  'paper-color',
  'match-canvas',
  'screen',
  'journal',
  'slides',
  'lines'
]);

export const DEFAULT_EXPORT_PREFS: ExportPrefs = {
  format: 'png',
  rangeMode: 'all',
  customStart: null,
  customEnd: null,
  specMode: 'embed-defs',
  dpi: 300,
  pngScale: 3,
  pngShowBackdrop: true,
  widthPreset: 'full-col',
  colorMode: 'color',
  palette: 'warm',
  transparentBg: false,
  presentationBoost: false,
  showWaveform: true,
  showSpectrogram: true,
  showPitch: true,
  showFormants: true,
  zeroRelativeTime: false,
  f0ScaleMode: 'hz',
  formantMaxBandwidthHz: 450,
  trigraphMode: 'ipa-only',
  hideMetaSymbols: true,
  hideStretchCues: false,
  hideScaleBadges: false,
  showCaption: false,
  showLinearScaleBar: true,
  scaleMode: 'follow',
  tickPrecision: '3',
  tickFixedDecimals: false,
  marginPreset: 'standard',
  specDynRange: 52,
  contourLevels: 6,
  semanticGroups: true,
  roundCoords: true,
  fontStrategy: 'ipa',
  svgFontMode: 'embed',
  legendMode: 'compact',
  showAcousticLegend: true,
  showStyleLegend: true,
  legendLang: 'zh',
  activePreset: 'paper-color'
};

export function loadExportPrefs(): ExportPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(EXPORT_STORAGE_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      const r = raw as Record<string, unknown>;
      const merged: ExportPrefs = { ...DEFAULT_EXPORT_PREFS, ...(r as Partial<ExportPrefs>) };

      // Format migration
      if (r.format !== 'pdf' && r.format !== 'svg' && r.format !== 'png') {
        merged.format = DEFAULT_EXPORT_PREFS.format;
      }

      // DPI <-> pngScale migration & synchronization
      if (r.dpi === 300 || r.dpi === 600) {
        merged.dpi = r.dpi;
        merged.pngScale = r.dpi === 600 ? 6 : 3;
      } else {
        const legacyScale = Number(r.pngScale);
        if (legacyScale === 6) {
          merged.dpi = 600;
          merged.pngScale = 6;
        } else {
          merged.dpi = 300;
          merged.pngScale = legacyScale === 2 ? 2 : 3;
        }
      }

      // colorMode <-> palette migration & synchronization
      if (r.colorMode === 'color' || r.colorMode === 'bw-gray' || r.colorMode === 'bw-pattern') {
        merged.colorMode = r.colorMode;
        merged.palette = r.colorMode === 'color' ? 'warm' : 'bw';
      } else if (r.palette === 'bw') {
        merged.colorMode = 'bw-gray';
        merged.palette = 'bw';
      } else {
        merged.colorMode = 'color';
        merged.palette = 'warm';
      }

      // Independent acoustic toggles migration
      if (typeof r.showWaveform !== 'boolean') merged.showWaveform = true;
      if (typeof r.showSpectrogram !== 'boolean') {
        merged.showSpectrogram = r.pngShowBackdrop !== false && r.specMode !== 'curves-only';
      }
      if (typeof r.showPitch !== 'boolean') merged.showPitch = true;
      if (typeof r.showFormants !== 'boolean') merged.showFormants = true;

      // Time & acoustic calibration
      merged.zeroRelativeTime = Boolean(r.zeroRelativeTime);
      if (
        r.f0ScaleMode !== 'hz' &&
        r.f0ScaleMode !== 'log' &&
        r.f0ScaleMode !== 'semitone' &&
        r.f0ScaleMode !== 't-value'
      ) {
        merged.f0ScaleMode = 'hz';
      }
      const bwHz = Number(r.formantMaxBandwidthHz);
      merged.formantMaxBandwidthHz =
        Number.isFinite(bwHz) && bwHz >= 0 ? Math.min(2000, Math.round(bwHz)) : 450;

      // Legend unification
      if (typeof r.showAcousticLegend !== 'boolean') {
        merged.showAcousticLegend = merged.legendMode !== 'off';
      }
      if (typeof r.showStyleLegend !== 'boolean') {
        merged.showStyleLegend = true;
      }

      // Dynamic range & typography
      const dr = Number(r.specDynRange);
      if (dr !== 45 && dr !== 52 && dr !== 58) {
        merged.specDynRange = dr === 40 ? 45 : 52;
      }
      merged.fontStrategy = r.fontStrategy === 'serif' ? 'serif' : 'ipa';
      merged.svgFontMode = r.svgFontMode === 'compat' ? 'compat' : 'embed';

      // Preset validation
      if (typeof r.activePreset === 'string' && VALID_PRESETS.has(r.activePreset as ExportPresetId)) {
        merged.activePreset = r.activePreset as ExportPresetId;
      } else {
        merged.activePreset = null;
      }

      // Never carry single-file custom time bounds across sessions
      merged.customStart = null;
      merged.customEnd = null;
      if (merged.rangeMode === 'custom') {
        merged.rangeMode = 'all';
      }
      return merged;
    }
  } catch {
    // ignore storage failures
  }
  return { ...DEFAULT_EXPORT_PREFS };
}

export function saveExportPrefs(prefs: ExportPrefs): void {
  try {
    const syncedPalette: 'warm' | 'bw' = prefs.colorMode === 'color' ? 'warm' : 'bw';
    const syncedPngScale: 2 | 3 | 6 = prefs.dpi === 600 ? 6 : 3;
    const toSave: ExportPrefs = {
      ...prefs,
      palette: syncedPalette,
      pngScale: syncedPngScale,
      rangeMode: prefs.rangeMode === 'custom' ? 'all' : prefs.rangeMode,
      customStart: null,
      customEnd: null
    };
    localStorage.setItem(EXPORT_STORAGE_KEY, JSON.stringify(toSave));
  } catch {
    // ignore
  }
}

export function applyPresetToPrefs(
  cur: ExportPrefs,
  presetId: ExportPresetId,
  ctx: {
    tickPrecision: string;
    tickFixedDecimals?: boolean;
    legendOpen: boolean;
    cueMode?: 'auto' | 'pitch' | 'formant' | 'plain';
  }
): ExportPrefs {
  const next: ExportPrefs = { ...cur, activePreset: presetId };

  if (presetId === 'journal-bw') {
    next.format = 'pdf';
    next.dpi = 600;
    next.pngScale = 6;
    next.colorMode = 'bw-pattern';
    next.palette = 'bw';
    next.transparentBg = false;
    next.presentationBoost = false;
    next.widthPreset = 'single-col';
    next.tickFixedDecimals = true;
    next.marginPreset = 'standard';
    next.trigraphMode = 'ipa-only';
    next.hideMetaSymbols = true;
    next.hideStretchCues = true;
    next.showWaveform = true;
    next.showSpectrogram = true;
    next.showPitch = true;
    next.showFormants = true;
    next.specMode = 'embed-defs';
    next.specDynRange = 52;
    next.pngShowBackdrop = true;
    next.showLinearScaleBar = true;
    next.legendMode = 'compact';
    next.showAcousticLegend = true;
    next.showStyleLegend = true;
  } else if (presetId === 'paper-color') {
    next.format = 'png';
    next.dpi = 300;
    next.pngScale = 3;
    next.colorMode = 'color';
    next.palette = 'warm';
    next.transparentBg = false;
    next.presentationBoost = false;
    next.widthPreset = 'full-col';
    next.tickFixedDecimals = true;
    next.marginPreset = 'standard';
    next.trigraphMode = 'ipa-only';
    next.hideMetaSymbols = true;
    next.hideStretchCues = true;
    next.showWaveform = true;
    next.showSpectrogram = true;
    next.showPitch = true;
    next.showFormants = true;
    next.specMode = 'embed-defs';
    next.specDynRange = 52;
    next.pngShowBackdrop = true;
    next.showLinearScaleBar = true;
    next.legendMode = 'compact';
    next.showAcousticLegend = true;
    next.showStyleLegend = true;
  } else if (presetId === 'match-canvas' || presetId === 'screen') {
    next.colorMode = 'color';
    next.palette = 'warm';
    next.transparentBg = false;
    next.presentationBoost = false;
    next.widthPreset = 'window';
    next.scaleMode = 'follow';
    next.tickPrecision =
      ctx.tickPrecision === '2' || ctx.tickPrecision === '3' || ctx.tickPrecision === 'full'
        ? ctx.tickPrecision
        : '3';
    next.tickFixedDecimals = Boolean(ctx.tickFixedDecimals);
    next.marginPreset = 'standard';
    next.trigraphMode = 'dual';
    next.hideMetaSymbols = false;
    next.hideStretchCues = false;
    next.showCaption = false;
    next.specDynRange = 52;
    next.specMode = 'embed-defs';
    next.pngShowBackdrop = true;
    next.dpi = 300;
    next.pngScale = 3;
    next.showWaveform = true;
    next.showSpectrogram = true;
    if (ctx.cueMode) {
      const sc = resolveScreenCueOpacities(ctx.cueMode, null);
      next.showPitch = sc.pitch > 0.01;
      next.showFormants = sc.formant > 0.01;
    } else {
      next.showPitch = true;
      next.showFormants = true;
    }
    next.legendMode = ctx.legendOpen ? 'full' : 'off';
    next.showAcousticLegend = ctx.legendOpen;
    next.showStyleLegend = true;
  } else if (presetId === 'journal') {
    next.colorMode = 'bw-gray';
    next.palette = 'bw';
    next.transparentBg = false;
    next.presentationBoost = false;
    next.widthPreset = 'full-col';
    next.tickFixedDecimals = true;
    next.marginPreset = 'standard';
    next.trigraphMode = 'ipa-only';
    next.hideMetaSymbols = true;
    next.hideStretchCues = true;
    next.showWaveform = true;
    next.showSpectrogram = true;
    next.showPitch = true;
    next.showFormants = true;
    next.specMode = 'contour';
    next.contourLevels = 6;
    next.specDynRange = 52;
    next.dpi = 600;
    next.pngScale = 6;
    next.pngShowBackdrop = true;
    next.showLinearScaleBar = true;
    next.legendMode = 'compact';
    next.showAcousticLegend = true;
    next.showStyleLegend = true;
  } else if (presetId === 'slides') {
    next.colorMode = 'color';
    next.palette = 'warm';
    next.transparentBg = false;
    next.presentationBoost = true;
    next.widthPreset = 'full-col';
    next.tickFixedDecimals = false;
    next.marginPreset = 'standard';
    next.trigraphMode = 'ipa-only';
    next.hideMetaSymbols = true;
    next.hideStretchCues = true;
    next.showWaveform = true;
    next.showSpectrogram = true;
    next.showPitch = true;
    next.showFormants = true;
    next.specMode = 'embed-defs';
    next.contourLevels = 6;
    next.specDynRange = 52;
    next.dpi = 300;
    next.pngScale = 3;
    next.pngShowBackdrop = true;
    next.legendMode = 'full';
    next.showAcousticLegend = true;
    next.showStyleLegend = true;
  } else if (presetId === 'lines') {
    next.specMode = 'curves-only';
    next.pngShowBackdrop = false;
    next.showSpectrogram = false;
    next.showWaveform = true;
    next.showPitch = true;
    next.showFormants = true;
    next.presentationBoost = false;
    next.trigraphMode = 'ipa-only';
    next.hideMetaSymbols = true;
    next.hideStretchCues = true;
    next.legendMode = 'compact';
    next.showAcousticLegend = true;
  }
  return next;
}

export function sanitizeSvgId(name: string): string {
  const cleaned = String(name || 'tier')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9_\u4e00-\u9fff-]/g, '')
    .slice(0, 28);
  return cleaned || 'tier';
}

function makeShortExportIdPrefix(seed: string): string {
  // Deterministic 32-bit FNV-1a hash -> 6-char hex prefix so multiple exported SVGs never collide on IDs
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `tg-${h.toString(16).padStart(8, '0').slice(0, 6)}-`;
}

const COMPACT_GEO_ATTRS = new Set([
  'x', 'y', 'x1', 'y1', 'x2', 'y2', 'width', 'height',
  'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points', 'viewBox',
  'transform', 'stroke-width', 'font-size', 'opacity', 'fill-opacity', 'stroke-opacity'
]);

export function compactSvgMarkup(svgStr: string): string {
  if (!svgStr) return '';
  return svgStr.replace(/<([A-Za-z][A-Za-z0-9:-]*)(\s+[^>]*?)?(\/?)>/g, (full, tag, attrs, selfClose) => {
    if (!attrs) return full;
    const cleanAttrs = attrs.replace(
      /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*"([^"]*)"/g,
      (attrFull: string, name: string, val: string) => {
        if (!COMPACT_GEO_ATTRS.has(name)) return attrFull;
        const compacted = val.replace(/-?\d+\.\d+/g, (numStr) => {
          const n = Number(numStr);
          if (!Number.isFinite(n)) return numStr;
          const s = n.toFixed(2).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
          return s === '-0' ? '0' : s;
        });
        return `${name}="${compacted}"`;
      }
    );
    return `<${tag}${cleanAttrs}${selfClose}>`;
  });
}

export function computeLinearScaleBarSpec(band: BandLayout): { sec: number; pxLen: number; label: string } | null {
  if (!band.linearSegs.length) return null;
  let totalDt = 0;
  let totalDx = 0;
  for (const seg of band.linearSegs) {
    if (seg.collapsed) continue;
    const dt = seg.t1 - seg.t0;
    const dx = seg.x1 - seg.x0;
    if (dt > 0 && dx > 0) {
      totalDt += dt;
      totalDx += dx;
    }
  }
  if (totalDt <= 0 || totalDx <= 0) return null;
  const pxPerSec = totalDx / totalDt;
  const candidates = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10];
  const maxBarPx = Math.min(140, band.bandContentW * 0.45);
  let chosen = candidates[0];
  let bestScore = Infinity;
  for (const sec of candidates) {
    const px = sec * pxPerSec;
    if (px > maxBarPx) continue;
    const score = Math.abs(px - 88);
    if (score < bestScore) {
      bestScore = score;
      chosen = sec;
    }
  }
  const pxLen = chosen * pxPerSec;
  const label = chosen < 1 ? `${Math.round(chosen * 1000)} ms` : `${chosen} s`;
  return { sec: chosen, pxLen, label };
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '约 1 KB';
  if (bytes < 1024) return `约 ${bytes} B`;
  if (bytes < 1024 * 1024) return `约 ${Math.round(bytes / 1024)} KB`;
  return `约 ${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function rgbaToPngDataUrl(width: number, height: number, rgba: Uint8ClampedArray): string {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return '';
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const copy = new Uint8ClampedArray(width * height * 4);
  copy.set(rgba.subarray(0, width * height * 4));
  const imgData = new ImageData(copy, width, height);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/png');
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(reader.error ?? new Error('Failed to encode PNG blob'));
      reader.readAsDataURL(blob);
    });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return `data:${blob.type || 'image/png'};base64,${btoa(parts.join(''))}`;
}

export async function rgbaToPngDataUrlAsync(
  width: number,
  height: number,
  rgba: Uint8ClampedArray
): Promise<string> {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return '';
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    const copy = new Uint8ClampedArray(width * height * 4);
    copy.set(rgba.subarray(0, width * height * 4));
    const imgData = new ImageData(copy, width, height);
    ctx.putImageData(imgData, 0, 0);

    if (typeof canvas.toBlob === 'function') {
      try {
        const blob = await new Promise<Blob | null>((resolve) => {
          canvas.toBlob((result) => resolve(result), 'image/png');
        });
        if (blob) {
          const dataUrl = await blobToDataUrl(blob);
          if (dataUrl) return dataUrl;
        }
      } catch {
        // Fall back to synchronous toDataURL when toBlob fails or is unsupported
      }
    }
    return canvas.toDataURL('image/png');
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function rgbaToPngBytesAsync(
  width: number,
  height: number,
  rgba: Uint8ClampedArray
): Promise<Uint8Array> {
  const expectedLen = width * height * 4;
  if (width <= 0 || height <= 0 || rgba.length < expectedLen) return new Uint8Array(0);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return new Uint8Array(0);
    let imgPixels: Uint8ClampedArray<ArrayBuffer>;
    if (
      rgba.buffer instanceof ArrayBuffer &&
      rgba.byteOffset === 0 &&
      rgba.byteLength === expectedLen &&
      rgba.buffer.byteLength === expectedLen
    ) {
      imgPixels = rgba as Uint8ClampedArray<ArrayBuffer>;
    } else {
      const copy = new Uint8ClampedArray(expectedLen);
      copy.set(rgba.subarray(0, expectedLen));
      imgPixels = copy;
    }
    const imgData = new ImageData(imgPixels, width, height);
    ctx.putImageData(imgData, 0, 0);

    if (typeof canvas.toBlob === 'function') {
      try {
        const blob = await new Promise<Blob | null>((resolve) => {
          canvas.toBlob((result) => resolve(result), 'image/png');
        });
        if (blob) {
          const ab = await blob.arrayBuffer();
          if (ab.byteLength > 0) return new Uint8Array(ab);
        }
      } catch {
        // Fall back to synchronous toDataURL when toBlob fails or is unsupported
      }
    }
    return dataUrlToUint8Array(canvas.toDataURL('image/png'));
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const idx = dataUrl.indexOf(',');
  if (idx === -1) return new Uint8Array(0);
  const bin = atob(dataUrl.slice(idx + 1));
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

// ---------------------------------------------------------------------------
// PNG pHYs DPI Chunk Injector (IEEE 802.3 CRC32)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32Bytes(buf: Uint8Array, start = 0, end = buf.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readUint32BE(buf: Uint8Array, off: number): number {
  return ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
}

function writeUint32BE(buf: Uint8Array, off: number, val: number): void {
  buf[off] = (val >>> 24) & 0xff;
  buf[off + 1] = (val >>> 16) & 0xff;
  buf[off + 2] = (val >>> 8) & 0xff;
  buf[off + 3] = val & 0xff;
}

/**
 * Inject (or replace) a standard PNG `pHYs` chunk immediately after `IHDR` so Word, LaTeX,
 * Adobe Illustrator, and macOS Preview read exact physical print DPI (e.g. 300 or 600 DPI).
 */
export function injectPngPhysDpi(pngBytes: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
  const safeDpi = Math.max(72, Math.min(2400, Number.isFinite(dpi) ? dpi : 300));
  if (
    pngBytes.length < 33 ||
    pngBytes[0] !== 0x89 ||
    pngBytes[1] !== 0x50 ||
    pngBytes[2] !== 0x4e ||
    pngBytes[3] !== 0x47
  ) {
    const copy = new Uint8Array(pngBytes.byteLength);
    copy.set(pngBytes);
    return copy;
  }

  const ppm = Math.max(1, Math.round(safeDpi / 0.0254));
  const physChunk = new Uint8Array(21);
  writeUint32BE(physChunk, 0, 9);
  physChunk[4] = 0x70; // 'p'
  physChunk[5] = 0x48; // 'H'
  physChunk[6] = 0x59; // 'Y'
  physChunk[7] = 0x73; // 's'
  writeUint32BE(physChunk, 8, ppm);
  writeUint32BE(physChunk, 12, ppm);
  physChunk[16] = 1; // unit specifier: meter
  writeUint32BE(physChunk, 17, crc32Bytes(physChunk, 4, 17));

  const ihdrLen = readUint32BE(pngBytes, 8);
  const ihdrEnd = 8 + 4 + 4 + ihdrLen + 4;
  if (ihdrEnd > pngBytes.length) {
    const copy = new Uint8Array(pngBytes.byteLength);
    copy.set(pngBytes);
    return copy;
  }

  // Collect remaining chunks while stripping any pre-existing pHYs chunk
  const tailParts: Uint8Array[] = [];
  let tailTotal = 0;
  let cursor = ihdrEnd;
  while (cursor + 12 <= pngBytes.length) {
    const chunkLen = readUint32BE(pngBytes, cursor);
    const chunkEnd = cursor + 12 + chunkLen;
    if (chunkEnd > pngBytes.length) break;
    const isPhys =
      pngBytes[cursor + 4] === 0x70 &&
      pngBytes[cursor + 5] === 0x48 &&
      pngBytes[cursor + 6] === 0x59 &&
      pngBytes[cursor + 7] === 0x73;
    if (!isPhys) {
      const slice = pngBytes.subarray(cursor, chunkEnd);
      tailParts.push(slice);
      tailTotal += slice.byteLength;
    }
    cursor = chunkEnd;
  }
  if (cursor < pngBytes.length) {
    const rem = pngBytes.subarray(cursor);
    tailParts.push(rem);
    tailTotal += rem.byteLength;
  }

  const out = new Uint8Array(ihdrEnd + physChunk.byteLength + tailTotal);
  out.set(pngBytes.subarray(0, ihdrEnd), 0);
  out.set(physChunk, ihdrEnd);
  let pos = ihdrEnd + physChunk.byteLength;
  for (const part of tailParts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

/**
 * Rewrite the root `<svg>` tag with explicit target pixel `width` and `height` while preserving
 * `viewBox="0 0 logicalW logicalH"` so WebKit / Safari / macOS WKWebView rasterizes vectors
 * natively at 300/600 DPI instead of 1× upscaling.
 */
export function resizeSvgMarkupForRaster(
  svgMarkup: string,
  logicalW: number,
  logicalH: number,
  pixelW: number,
  pixelH: number
): string {
  return svgMarkup.replace(/<svg\b([^>]*)>/i, (_full, attrs: string) => {
    let next = attrs;
    if (/\bviewBox\s*=\s*"[^"]*"/i.test(next)) {
      // preserve existing viewBox
    } else {
      next += ` viewBox="0 0 ${logicalW} ${logicalH}"`;
    }
    if (/\bwidth\s*=\s*"[^"]*"/i.test(next)) {
      next = next.replace(/\bwidth\s*=\s*"[^"]*"/i, `width="${pixelW}"`);
    } else {
      next += ` width="${pixelW}"`;
    }
    if (/\bheight\s*=\s*"[^"]*"/i.test(next)) {
      next = next.replace(/\bheight\s*=\s*"[^"]*"/i, `height="${pixelH}"`);
    } else {
      next += ` height="${pixelH}"`;
    }
    return `<svg${next}>`;
  });
}

// ---------------------------------------------------------------------------
// Dimension, Scale & DPI Computations
// ---------------------------------------------------------------------------

export function computePhysicalDimensions(
  widthPreset: ExportPrefs['widthPreset'],
  logicalWidth: number,
  logicalHeight: number
): { widthCm: number; heightCm: number; pageWidthPt: number; pageHeightPt: number } {
  const safeW = Math.max(1, logicalWidth);
  const safeH = Math.max(1, logicalHeight);
  let widthCm: number;
  if (widthPreset === 'single-col') {
    widthCm = 8.5;
  } else if (widthPreset === 'full-col') {
    widthCm = 17.0;
  } else {
    widthCm = (safeW / CSS_PX_PER_INCH) * CM_PER_INCH;
  }
  const heightCm = widthCm * (safeH / safeW);
  const pageWidthPt = widthCm * PT_PER_CM;
  const pageHeightPt = heightCm * PT_PER_CM;
  return {
    widthCm: Number(widthCm.toFixed(2)),
    heightCm: Number(heightCm.toFixed(2)),
    pageWidthPt: Number(pageWidthPt.toFixed(2)),
    pageHeightPt: Number(pageHeightPt.toFixed(2))
  };
}

export function computeEffectivePngScale(
  w: number,
  h: number,
  requestedScale: number
): { effectiveScale: number; scaleCapped: boolean } {
  const safeW = Math.max(1, w);
  const safeH = Math.max(1, h);
  const maxByW = MAX_CANVAS_DIM / safeW;
  const maxByH = MAX_CANVAS_DIM / safeH;
  const maxByArea = Math.sqrt(MAX_CANVAS_AREA / (safeW * safeH));
  const limit = Math.min(maxByW, maxByH, maxByArea);
  if (requestedScale <= limit) {
    return { effectiveScale: Number(requestedScale.toFixed(4)), scaleCapped: false };
  }
  // Allow downscaling below 1.0 when logical dimensions exceed MAX_CANVAS_DIM so canvas never crashes
  const capped = Math.max(0.1, Math.min(limit, Math.floor(limit * 100) / 100));
  return { effectiveScale: Number(capped.toFixed(4)), scaleCapped: true };
}

function computeRequestedRasterScale(
  widthPreset: ExportPrefs['widthPreset'],
  logicalWidth: number,
  dpi: number,
  legacyPngScale?: number
): { requestedDpi: number; requestedScale: number } {
  const safeW = Math.max(1, logicalWidth);
  const targetDpi = Number.isFinite(dpi) && dpi >= 72 ? dpi : legacyPngScale === 6 ? 600 : 300;
  if (widthPreset === 'single-col' || widthPreset === 'full-col') {
    const widthCm = widthPreset === 'single-col' ? 8.5 : 17.0;
    const targetPxW = (widthCm / CM_PER_INCH) * targetDpi;
    return { requestedDpi: targetDpi, requestedScale: targetPxW / safeW };
  }
  return { requestedDpi: targetDpi, requestedScale: targetDpi / CSS_PX_PER_INCH };
}

export interface ExportMetrics {
  logicalWidth: number;
  logicalHeight: number;
  pixelWidth: number;
  pixelHeight: number;
  widthCm: number;
  heightCm: number;
  pageWidthPt: number;
  pageHeightPt: number;
  requestedDpi: number;
  effectiveDpi: number;
  effectiveScale: number;
  scaleCapped: boolean;
  aspectRatio: number;
  isUltraWide: boolean;
}

export interface ExportSceneInput {
  bridge: PlatformBridge;
  tg: TextGrid;
  filename: string;
  prefs: ExportPrefs;
  tierIndices: number[];
  previewMode: boolean;
  stageWidth: number;
  uiWrapMode: 'auto' | 'single';
  uiScaleMode: GlobalScaleMode;
  uiTierScaleOverrides?: Record<string, TierScaleMode> | null;
  uiTargetWidth: number;
  uiWidthAutoFit?: boolean;
  viewDomain: { min: number; max: number } | null;
  playRange: { start: number; end: number } | null;
  selection: EditorSelection;
  hasAudio: boolean;
  audioBuffer: AudioBuffer | null;
  audioOffset: number;
  analysis: AudioAnalysisSummary | null;
  showSpectrogram: boolean;
  cueMode: 'auto' | 'pitch' | 'formant' | 'plain';
  tierOrder: 'raw' | 'spec';
  maxFreq: number;
  f0RangeOverride?: F0RangeBounds | null;
  forceSpecStrategy?: string;
  styleDoc?: StyleDocument | null;
  bwPrintMode?: boolean;
  showStyleLegend?: boolean;
  embedProjectMetadata?: boolean;
}

export interface ExportRenderOutput {
  svgMarkup: string;
  layout: ScoreLayout;
  /** Range- and tier-sliced TextGrid actually rendered. */
  slicedTg: TextGrid;
  specStrategy: string;
  effectiveScale: number;
  scaleCapped: boolean;
  externalAssets: Array<{ name: string; data?: Uint8Array; estimatedBytes?: number }>;
  estimatedBytes: number;
  // Truthful publication & pixel metrics
  metrics: ExportMetrics;
  logicalWidth: number;
  logicalHeight: number;
  pixelWidth: number;
  pixelHeight: number;
  widthCm: number;
  heightCm: number;
  pageWidthPt: number;
  pageHeightPt: number;
  requestedDpi: number;
  effectiveDpi: number;
  aspectRatio: number;
  isUltraWide: boolean;
  /** Resolved time bounds of the exported slice (in seconds). */
  rangeStart: number;
  rangeEnd: number;
}

export type ExportPreviewResult = ExportRenderOutput;

export function getBaseStem(filename: string): string {
  return (filename || 'TextGrid').replace(/\.[^.]+$/, '') || 'TextGrid';
}

export interface ExportWidthSpec {
  wrapMode: 'auto' | 'single';
  targetWidth: number;
  singleLineAutoWidth: boolean;
  allowSingleCompress: boolean;
}

export function resolveExportWidthSpec(
  widthPreset: ExportPrefs['widthPreset'],
  dur: number,
  ui?: {
    uiWrapMode: 'auto' | 'single';
    uiWidthAutoFit?: boolean;
    uiTargetWidth: number;
    stageWidth: number;
  },
  rangeMode?: ExportPrefs['rangeMode']
): ExportWidthSpec {
  if (widthPreset === 'window') {
    const rawW = ui
      ? ui.uiWidthAutoFit
        ? ui.stageWidth
        : Math.min(ui.uiTargetWidth, ui.stageWidth)
      : 900;
    const saneWindowW = Math.max(480, Math.min(1200, Math.round(rawW || 900)));
    // Never blindly inherit unbounded single-line strip for full-file or long (>6 s) exports.
    // Reserve unbounded single-line strip exclusively for explicit `widthPreset === 'single-line'`.
    const allowCompactSingle =
      Boolean(ui) &&
      ui!.uiWrapMode === 'single' &&
      rangeMode !== 'all' &&
      Number.isFinite(dur) &&
      dur <= 6;
    if (allowCompactSingle) {
      return {
        wrapMode: 'single',
        targetWidth: saneWindowW,
        singleLineAutoWidth: false,
        allowSingleCompress: true
      };
    }
    return {
      wrapMode: 'auto',
      targetWidth: saneWindowW,
      singleLineAutoWidth: false,
      allowSingleCompress: false
    };
  }
  if (widthPreset === 'single-col') {
    // 8.5 cm journal single-column figure at publication-comfortable logical width
    return { wrapMode: 'auto', targetWidth: 460, singleLineAutoWidth: false, allowSingleCompress: false };
  }
  if (widthPreset === 'single-line') {
    // Explicit continuous strip: derive actual width from content/annotation density inside computeLayout
    return { wrapMode: 'single', targetWidth: 900, singleLineAutoWidth: true, allowSingleCompress: false };
  }
  // 'full-col' (17.0 cm journal two-column full-width figure)
  return { wrapMode: 'auto', targetWidth: 900, singleLineAutoWidth: false, allowSingleCompress: false };
}

interface InternalExportCoreResult extends ExportRenderOutput {
  svgEl: SVGSVGElement;
  rawImages?: Map<string, PdfRawImage>;
}

interface RenderOffscreenExportCoreOptions {
  skipSvgFontEmbed?: boolean;
  skipSvgSerialization?: boolean;
}

async function renderOffscreenExportCore(
  input: ExportSceneInput,
  options: RenderOffscreenExportCoreOptions = {}
): Promise<InternalExportCoreResult> {
  const skipSvgFontEmbed = Boolean(options.skipSvgFontEmbed);
  const skipSvgSerialization = Boolean(options.skipSvgSerialization);
  const { bridge, tg, prefs, previewMode } = input;
  const gMin = Number.isFinite(tg.xmin) ? tg.xmin : 0;
  const gMax = Number.isFinite(tg.xmax) ? tg.xmax : gMin + 1;

  let tMin: number | undefined;
  let tMax: number | undefined;
  if (prefs.rangeMode === 'view' && input.viewDomain) {
    tMin = input.viewDomain.min;
    tMax = input.viewDomain.max;
  } else if (prefs.rangeMode === 'selection') {
    if (input.playRange && input.playRange.end > input.playRange.start) {
      tMin = input.playRange.start;
      tMax = input.playRange.end;
    } else if (input.selection?.kind === 'interval') {
      const iv = tg.tiers[input.selection.tierIndex]?.intervals[input.selection.itemIndex];
      if (iv && iv.xmax > iv.xmin) {
        tMin = iv.xmin;
        tMax = iv.xmax;
      }
    }
  } else if (
    prefs.rangeMode === 'custom' &&
    prefs.customStart !== null &&
    prefs.customEnd !== null &&
    prefs.customEnd > prefs.customStart + 1e-6
  ) {
    tMin = Math.max(gMin, prefs.customStart);
    tMax = Math.min(gMax, prefs.customEnd);
  }

  const vtg = await bridge.sliceTextGrid(tg, {
    tierIndices: input.tierIndices.length ? input.tierIndices : undefined,
    tMin,
    tMax
  });
  const rangeStart = Number.isFinite(vtg.xmin) ? vtg.xmin : 0;
  const rangeEnd = Number.isFinite(vtg.xmax) ? vtg.xmax : rangeStart + 1;

  const isSliced =
    tMin !== undefined ||
    tMax !== undefined ||
    vtg.tiers.length !== tg.tiers.length ||
    (input.tierIndices.length > 0 && input.tierIndices.some((tierIdx, pos) => tierIdx !== pos));
  const baseAlignedStyleDoc: StyleDocument | null = input.styleDoc
    ? isSliced && hasAnyCustomStyle(input.styleDoc)
      ? propagateStylesOnTierChange(input.styleDoc, tg, vtg)
      : input.styleDoc
    : null;
  const ipaVariant = prefs.fontStrategy === 'serif' ? 'serif' : 'sans';
  await Promise.all([prefetchTrigraphCache(vtg, bridge), ensureIpaFontsLoaded([ipaVariant])]);

  const dur = Math.max(0.05, rangeEnd - rangeStart);

  const widthSpec = resolveExportWidthSpec(
    prefs.widthPreset,
    dur,
    {
      uiWrapMode: input.uiWrapMode,
      uiWidthAutoFit: input.uiWidthAutoFit,
      uiTargetWidth: input.uiTargetWidth,
      stageWidth: input.stageWidth
    },
    prefs.rangeMode
  );
  const wrapMode = widthSpec.wrapMode;
  const targetWidth = widthSpec.targetWidth;

  const effectiveScaleMode: GlobalScaleMode =
    prefs.scaleMode === 'follow'
      ? input.uiScaleMode
      : prefs.scaleMode === 'linear'
        ? 'linear'
        : prefs.scaleMode === 'mixed'
          ? 'mixed'
          : 'elastic';

  // Remap tierScaleOverrides onto the sliced vtg tier order/keys when exporting a subset of tiers
  const effectiveTierScaleOverrides: Record<string, TierScaleMode> | null =
    effectiveScaleMode === 'mixed' && input.uiTierScaleOverrides
      ? (() => {
          const out: Record<string, TierScaleMode> = {};
          const srcIndices =
            input.tierIndices.length > 0 ? input.tierIndices : tg.tiers.map((_, i) => i);
          for (let newIdx = 0; newIdx < vtg.tiers.length; newIdx++) {
            const origIdx = srcIndices[newIdx] ?? newIdx;
            const resolved = resolveTierScaleMode(tg, origIdx, 'mixed', input.uiTierScaleOverrides);
            out[resolveTierScaleKey(vtg, newIdx)] = resolved;
          }
          return out;
        })()
      : null;

  // Resolve unified colorMode / palette / bwPrintMode
  const effectiveColorMode: ExportColorMode =
    prefs.colorMode === 'bw-gray' || prefs.colorMode === 'bw-pattern'
      ? prefs.colorMode
      : prefs.palette === 'bw'
        ? input.bwPrintMode
          ? 'bw-pattern'
          : 'bw-gray'
        : input.bwPrintMode
          ? 'bw-pattern'
          : 'color';
  const effectivePaletteKey: 'warm' | 'bw' = effectiveColorMode === 'color' ? 'warm' : 'bw';
  const effectiveBwPrintMode = effectiveColorMode === 'bw-pattern';

  // Independent acoustic layer toggles (default all enabled when audio is present)
  const wantWaveform = Boolean(input.hasAudio && input.audioBuffer && prefs.showWaveform !== false);
  const wantSpecBackdrop = Boolean(input.hasAudio && input.analysis && prefs.showSpectrogram !== false);
  const wantPitch = Boolean(input.hasAudio && input.analysis && prefs.showPitch !== false);
  const wantFormants = Boolean(input.hasAudio && input.analysis && prefs.showFormants !== false);
  const specPanelAvailable = wantSpecBackdrop || wantPitch || wantFormants;
  const effectiveHasAudio = wantWaveform || specPanelAvailable;

  let specStrategy = 'curves-only';
  if (specPanelAvailable) {
    if (!wantSpecBackdrop) {
      specStrategy = 'curves-only';
    } else if (prefs.format === 'png') {
      specStrategy = prefs.pngShowBackdrop ? 'raster-png' : 'curves-only';
    } else if (prefs.format === 'pdf') {
      specStrategy =
        prefs.specMode === 'contour'
          ? 'contour'
          : prefs.specMode === 'curves-only'
            ? 'curves-only'
            : 'raster-png';
    } else {
      specStrategy = prefs.specMode;
    }
  }
  if (input.forceSpecStrategy) {
    specStrategy = input.forceSpecStrategy;
  }

  const fontFamily = prefs.fontStrategy === 'serif' ? SERIF_FONT_STACK : IPA_FONT_STACK;
  const isCompatSvg = prefs.format === 'svg' && prefs.svgFontMode === 'compat';
  const exportFontFamily = isCompatSvg
    ? prefs.fontStrategy === 'serif'
      ? SERIF_COMPAT_FONT_STACK
      : IPA_COMPAT_FONT_STACK
    : fontFamily;
  const fontScale = prefs.presentationBoost ? 1.14 : 1;
  const strokeScale = prefs.presentationBoost ? 1.25 : 1;
  const captionHeight = prefs.showCaption ? 26 : 0;
  const scaleBarExtraH =
    prefs.showLinearScaleBar && (effectiveScaleMode === 'linear' || effectiveScaleMode === 'mixed')
      ? 22
      : 0;

  const waveformOpacity = wantWaveform ? (effectivePaletteKey === 'bw' ? 0.92 : 0.85) : 0;
  const cueOps = {
    spec: wantSpecBackdrop && specStrategy !== 'curves-only' ? 1 : 0,
    pitch: wantPitch ? 1 : 0,
    formant: wantFormants ? 0.9 : 0
  };

  const effectiveLegendMode: 'full' | 'compact' | 'off' =
    prefs.showAcousticLegend === false || prefs.legendMode === 'off' ? 'off' : prefs.legendMode;
  const effectiveShowStyleLegend =
    input.showStyleLegend !== undefined ? input.showStyleLegend : prefs.showStyleLegend !== false;

  const layout = computeLayout(vtg, {
    wrapMode,
    targetWidth,
    hasAudio: effectiveHasAudio,
    audioBuffer: wantWaveform ? input.audioBuffer : null,
    audioOffset: input.audioOffset,
    showWaveform: wantWaveform,
    showSpectrogram: specPanelAvailable,
    tierOrder: input.tierOrder,
    scaleMode: effectiveScaleMode,
    tierScaleOverrides: effectiveTierScaleOverrides,
    tickPrecision: prefs.tickPrecision,
    tickFixedDecimals: prefs.tickFixedDecimals,
    zeroTimeOffset: prefs.zeroRelativeTime ? rangeStart : undefined,
    viewDomain: null,
    mode: 'read',
    allowSingleCompress: widthSpec.allowSingleCompress,
    singleLineAutoWidth: widthSpec.singleLineAutoWidth,
    marginPreset: prefs.marginPreset,
    captionHeight,
    scaleBarExtraH,
    richOpts: {
      hideMetaSymbols: prefs.hideMetaSymbols,
      trigraphMode: prefs.trigraphMode,
      fontFamily,
      fontScale
    },
    fontScale,
    legendConfig:
      effectiveLegendMode !== 'off'
        ? {
            mode: effectiveLegendMode,
            lang: prefs.legendLang,
            hasAudio: effectiveHasAudio,
            analysis: input.analysis,
            maxFreq: input.maxFreq,
            specStrategy,
            waveformOpacity,
            specOpacity: cueOps.spec,
            pitchOpacity: cueOps.pitch,
            formantOpacity: cueOps.formant,
            f0ScaleMode: prefs.f0ScaleMode,
            trigraphMode: prefs.trigraphMode,
            hideMetaSymbols: prefs.hideMetaSymbols,
            hideStretchCues: prefs.hideStretchCues
          }
        : null
  });

  const reqRaster = computeRequestedRasterScale(
    prefs.widthPreset,
    layout.width,
    prefs.dpi,
    prefs.pngScale
  );
  const scaleCheck = computeEffectivePngScale(layout.width, layout.height, reqRaster.requestedScale);

  // Target spectrogram raster scale: crisp at target DPI without excessive memory
  const rasterScale = previewMode
    ? 1.75
    : prefs.format === 'png' || prefs.format === 'pdf'
      ? Math.max(1.5, Math.min(6, scaleCheck.effectiveScale))
      : Math.max(2, Math.min(4, reqRaster.requestedScale));

  const stem = getBaseStem(input.filename);
  const idPrefix = previewMode
    ? 'exp-prev-'
    : makeShortExportIdPrefix(
        `${stem}|${rangeStart.toFixed(4)}|${rangeEnd.toFixed(4)}|${vtg.tiers.map((t) => t.name).join(',')}|${prefs.widthPreset}|${effectiveColorMode}`
      );
  const externalAssets: Array<{ name: string; data?: Uint8Array; estimatedBytes?: number }> = [];
  const bandSpecResults = new Map<number, BandSpecRenderResult>();
  let rawImages: Map<string, PdfRawImage> | undefined;
  let embeddedSpecRasterBytes = 0;

  if (specPanelAvailable && input.analysis && specStrategy !== 'curves-only' && cueOps.spec > 0.001) {
    const sessionId = input.analysis.sessionId;
    const specBands = layout.bands.filter((band) => band.specH > 0);
    const useRawPdfRgba = !previewMode && prefs.format === 'pdf' && specStrategy === 'raster-png';
    const useRawZipPngBytes = !previewMode && specStrategy === 'external-zip';
    type PerBandComputed =
      | { bandIndex: number; kind: 'contour'; paths: Awaited<ReturnType<PlatformBridge['computeBandContours']>> }
      | { bandIndex: number; kind: 'raw-rgba'; width: number; height: number; rgba: Uint8ClampedArray }
      | { bandIndex: number; kind: 'png-bytes'; pngBytes: Uint8Array }
      | { bandIndex: number; kind: 'raster'; dataUrl: string; approxPngBytes: number };

    const computedList = await runBoundedPool<BandLayout, PerBandComputed>(
      specBands,
      async (band) => {
        const segs = band.linearSegs.map((s) => ({
          x0: s.x0,
          x1: s.x1,
          t0: s.t0,
          t1: s.t1,
          collapsed: s.collapsed
        }));
        if (specStrategy === 'contour') {
          const maxCols = previewMode ? 720 : 1800;
          const colDensity = previewMode ? 0.44 : 0.56;
          const cols = Math.max(140, Math.min(maxCols, Math.round(band.bandContentW * colDensity)));
          const rows = Math.max(52, Math.min(84, Math.round(band.specH * 0.68)));
          const paths = await bridge.computeBandContours(
            sessionId,
            segs,
            band.originX,
            band.bandContentW,
            input.maxFreq,
            cols,
            rows,
            prefs.specDynRange,
            true,
            { x: band.originX, y: band.specY, width: band.bandContentW, height: band.specH },
            prefs.contourLevels,
            effectivePaletteKey
          );
          return { bandIndex: band.bandIndex, kind: 'contour', paths };
        }
        const scale = specStrategy === 'raster-png' ? rasterScale : previewMode ? 1.5 : rasterScale;
        const rgbaRes = await bridge.renderSpectrogramRgba(
          sessionId,
          segs,
          band.originX,
          band.bandContentW,
          band.specH,
          input.maxFreq,
          scale,
          prefs.specDynRange,
          effectivePaletteKey
        );
        if (useRawPdfRgba) {
          return {
            bandIndex: band.bandIndex,
            kind: 'raw-rgba',
            width: rgbaRes.width,
            height: rgbaRes.height,
            rgba: rgbaRes.rgba
          };
        }
        if (useRawZipPngBytes) {
          const pngBytes = await rgbaToPngBytesAsync(rgbaRes.width, rgbaRes.height, rgbaRes.rgba);
          return { bandIndex: band.bandIndex, kind: 'png-bytes', pngBytes };
        }
        const dataUrl = await rgbaToPngDataUrlAsync(rgbaRes.width, rgbaRes.height, rgbaRes.rgba);
        const approxPngBytes = Math.round(dataUrl.length * 0.75);
        return { bandIndex: band.bandIndex, kind: 'raster', dataUrl, approxPngBytes };
      },
      { concurrency: resolveExportBandConcurrency() }
    );

    const computedByBandIndex = new Map<number, PerBandComputed>();
    for (const entry of computedList) {
      computedByBandIndex.set(entry.bandIndex, entry);
    }

    for (const band of specBands) {
      const entry = computedByBandIndex.get(band.bandIndex);
      if (!entry) continue;
      if (entry.kind === 'contour') {
        bandSpecResults.set(band.bandIndex, { kind: 'contour', paths: entry.paths });
      } else if (entry.kind === 'raw-rgba') {
        const token = `tgrid-rgba://band-${band.bandIndex}`;
        if (!rawImages) rawImages = new Map<string, PdfRawImage>();
        rawImages.set(token, { width: entry.width, height: entry.height, rgba: entry.rgba });
        const approxPngBytes = Math.round(
          entry.width * entry.height * (effectivePaletteKey === 'bw' ? 0.42 : 0.72)
        );
        embeddedSpecRasterBytes += approxPngBytes;
        bandSpecResults.set(band.bandIndex, { kind: 'raster-png', dataUrl: token });
      } else if (entry.kind === 'png-bytes') {
        const bNum = band.bandIndex + 1;
        const fname = `${stem}_spec_band${bNum}.png`;
        embeddedSpecRasterBytes += entry.pngBytes.byteLength;
        externalAssets.push({ name: fname, data: entry.pngBytes });
        bandSpecResults.set(band.bandIndex, { kind: 'external-zip', relHref: `./${fname}` });
      } else {
        const bNum = band.bandIndex + 1;
        const { dataUrl, approxPngBytes } = entry;
        embeddedSpecRasterBytes += approxPngBytes;
        if (specStrategy === 'embed-defs') {
          bandSpecResults.set(band.bandIndex, { kind: 'embed-defs', defId: `${idPrefix}spec-band-${bNum}`, dataUrl });
        } else if (specStrategy === 'external-zip') {
          const fname = `${stem}_spec_band${bNum}.png`;
          externalAssets.push({ name: fname, estimatedBytes: Math.round(approxPngBytes * 2.2) });
          bandSpecResults.set(band.bandIndex, { kind: 'raster-png', dataUrl });
        } else {
          bandSpecResults.set(band.bandIndex, { kind: 'raster-png', dataUrl });
        }
      }
    }
  }

  const exportStyleDoc: StyleDocument | null =
    prefs.format === 'svg' && input.embedProjectMetadata
      ? {
          ...(baseAlignedStyleDoc ?? createDefaultStyleDocument()),
          layoutPrefs: {
            scaleMode: effectiveScaleMode,
            ...(effectiveTierScaleOverrides && Object.keys(effectiveTierScaleOverrides).length > 0
              ? { tierScaleOverrides: effectiveTierScaleOverrides }
              : {})
          }
        }
      : baseAlignedStyleDoc;

  const offSvg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
  offSvg.setAttribute('xmlns', SVG_NS);

  const zeroOffset = prefs.zeroRelativeTime ? rangeStart : 0;
  const captionStart = prefs.zeroRelativeTime ? 0 : rangeStart;
  const captionEnd = prefs.zeroRelativeTime ? Math.max(0, rangeEnd - rangeStart) : rangeEnd;

  renderScoreSvg(offSvg, {
    tg: vtg,
    layout,
    hasAudio: effectiveHasAudio,
    audioBuffer: wantWaveform ? input.audioBuffer : null,
    audioOffset: input.audioOffset,
    analysis: input.analysis,
    maxFreq: input.maxFreq,
    f0RangeOverride: input.f0RangeOverride ?? null,
    mode: 'read',
    selection: null,
    playRange: null,
    currentTime: 0,
    showPlayhead: false,
    dragPreview: null,
    styleDoc: exportStyleDoc,
    exportCtx: {
      palette: getExportPalette(effectivePaletteKey),
      colorMode: effectiveColorMode,
      transparentBg: prefs.transparentBg,
      fontFamily: exportFontFamily,
      sansFontFamily: isCompatSvg ? SANS_COMPAT_FONT_STACK : undefined,
      monoFontFamily: isCompatSvg ? MONO_COMPAT_FONT_STACK : undefined,
      symbolFontFamily: isCompatSvg ? SYMBOL_COMPAT_FONT_STACK : undefined,
      fontScale,
      strokeScale,
      trigraphMode: prefs.trigraphMode,
      hideMetaSymbols: prefs.hideMetaSymbols,
      hideStretchCues: prefs.hideStretchCues,
      hideScaleBadges: prefs.hideScaleBadges,
      legendMode: effectiveLegendMode,
      legendLang: prefs.legendLang,
      showCaption: prefs.showCaption,
      captionTitle: stem,
      captionTimeText: formatCaptionTimeText(captionStart, captionEnd, prefs.legendLang, (v) => {
        const prec = String(prefs.tickPrecision);
        if (prefs.tickFixedDecimals && (prec === '2' || prec === '3' || prec === '4')) {
          return formatDisplayTick(v, prec, true);
        }
        return formatDisplayTick(v, '3');
      }),
      showLinearScaleBar: prefs.showLinearScaleBar,
      semanticGroups: prefs.semanticGroups,
      idPrefix,
      sanitizeId: sanitizeSvgId,
      computeScaleBar: computeLinearScaleBarSpec,
      specStrategy,
      waveformOpacity,
      specOpacity: cueOps.spec,
      pitchOpacity: cueOps.pitch,
      formantOpacity: cueOps.formant,
      f0ScaleMode: prefs.f0ScaleMode,
      zeroTimeOffset: zeroOffset,
      formantMaxBandwidthHz: prefs.formantMaxBandwidthHz,
      bandSpecResults,
      bwPrintMode: effectiveBwPrintMode,
      showStyleLegend: effectiveShowStyleLegend,
      embedProjectMetadata: prefs.format === 'svg' && Boolean(input.embedProjectMetadata),
      metadataFilename: input.filename
    }
  });

  const renderedHeight = Number(offSvg.getAttribute('height'));
  const finalLayout: ScoreLayout =
    Number.isFinite(renderedHeight) && renderedHeight > layout.height
      ? { ...layout, height: renderedHeight }
      : layout;

  const finalReqRaster = computeRequestedRasterScale(
    prefs.widthPreset,
    finalLayout.width,
    prefs.dpi,
    prefs.pngScale
  );
  const finalScaleCheck = computeEffectivePngScale(
    finalLayout.width,
    finalLayout.height,
    finalReqRaster.requestedScale
  );
  const phys = computePhysicalDimensions(prefs.widthPreset, finalLayout.width, finalLayout.height);
  const pixelWidth = Math.min(
    MAX_CANVAS_DIM,
    Math.max(1, Math.round(finalLayout.width * finalScaleCheck.effectiveScale))
  );
  const pixelHeight = Math.min(
    MAX_CANVAS_DIM,
    Math.max(1, Math.round(finalLayout.height * finalScaleCheck.effectiveScale))
  );
  const effectiveDpi = Math.max(1, Math.round((pixelWidth / Math.max(0.01, phys.widthCm)) * CM_PER_INCH));
  const aspectRatio = Number((finalLayout.width / Math.max(1, finalLayout.height)).toFixed(2));
  const isUltraWide = aspectRatio > 5;

  const metrics: ExportMetrics = {
    logicalWidth: finalLayout.width,
    logicalHeight: finalLayout.height,
    pixelWidth,
    pixelHeight,
    widthCm: phys.widthCm,
    heightCm: phys.heightCm,
    pageWidthPt: phys.pageWidthPt,
    pageHeightPt: phys.pageHeightPt,
    requestedDpi: finalReqRaster.requestedDpi,
    effectiveDpi,
    effectiveScale: finalScaleCheck.effectiveScale,
    scaleCapped: finalScaleCheck.scaleCapped,
    aspectRatio,
    isUltraWide
  };

  let svgMarkup = '';
  let svgBytes = 0;
  if (!skipSvgSerialization) {
    svgMarkup = '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(offSvg);
    if (prefs.roundCoords) svgMarkup = compactSvgMarkup(svgMarkup);

    const shouldEmbedFonts =
      !skipSvgFontEmbed && (prefs.format === 'png' || (prefs.format === 'svg' && prefs.svgFontMode !== 'compat'));
    if (!previewMode && shouldEmbedFonts) {
      svgMarkup = await injectIpaFontsIntoSvg(svgMarkup);
    }

    svgBytes = new TextEncoder().encode(svgMarkup).length;
    if (previewMode && prefs.format === 'svg' && prefs.svgFontMode !== 'compat') {
      svgBytes += estimateEmbeddedFontBytes(detectReferencedIpaFonts(svgMarkup));
    }
  }

  // Truthful format-aware byte size estimation
  let estimatedBytes = svgBytes;
  if (prefs.format === 'svg' && specStrategy === 'external-zip') {
    const assetSum = externalAssets.reduce((acc, a) => acc + (a.data ? a.data.length : a.estimatedBytes || 0), 0);
    estimatedBytes = svgBytes + assetSum + 512;
  } else if (prefs.format === 'png') {
    // Separate noisy spectrogram area from flat vector annotation area (which PNG compresses ~40:1)
    let specLogicalArea = 0;
    if (cueOps.spec > 0.001) {
      for (const b of finalLayout.bands) {
        if (b.specH > 0) specLogicalArea += b.bandContentW * b.specH;
      }
    }
    const totalLogicalArea = Math.max(1, finalLayout.width * finalLayout.height);
    const specRatio = Math.min(1, specLogicalArea / totalLogicalArea);
    const totalPixels = pixelWidth * pixelHeight;
    const specPixels = totalPixels * specRatio;
    const flatPixels = totalPixels - specPixels;
    const specBpp = effectivePaletteKey === 'bw' ? 0.42 : 0.72;
    const flatBpp = effectivePaletteKey === 'bw' ? 0.018 : 0.028;
    estimatedBytes = Math.max(8192, Math.round(specPixels * specBpp + flatPixels * flatBpp + 4096));
  } else if (prefs.format === 'pdf') {
    // Hybrid vector PDF: FlateDecode-compressed vector stream + lossless spectrogram XObjects + glyph cache
    const vectorMarkupBytes = Math.max(1024, svgBytes - Math.round(embeddedSpecRasterBytes * 1.34));
    const compressedVectorBytes = Math.round(vectorMarkupBytes * 0.26);
    const specPdfBytes =
      previewMode && embeddedSpecRasterBytes > 0
        ? Math.round(embeddedSpecRasterBytes * Math.pow(Math.max(1, scaleCheck.effectiveScale / 1.75), 1.4) * 0.85)
        : Math.round(embeddedSpecRasterBytes * 0.85);
    const glyphOverhead = Math.min(140_000, Math.max(8192, Math.round(finalLayout.bands.length * 14_000)));
    estimatedBytes = Math.max(6144, compressedVectorBytes + specPdfBytes + glyphOverhead);
  }

  return {
    svgEl: offSvg,
    rawImages,
    svgMarkup,
    layout: finalLayout,
    slicedTg: vtg,
    specStrategy,
    effectiveScale: finalScaleCheck.effectiveScale,
    scaleCapped: finalScaleCheck.scaleCapped,
    externalAssets,
    estimatedBytes,
    metrics,
    logicalWidth: metrics.logicalWidth,
    logicalHeight: metrics.logicalHeight,
    pixelWidth: metrics.pixelWidth,
    pixelHeight: metrics.pixelHeight,
    widthCm: metrics.widthCm,
    heightCm: metrics.heightCm,
    pageWidthPt: metrics.pageWidthPt,
    pageHeightPt: metrics.pageHeightPt,
    requestedDpi: metrics.requestedDpi,
    effectiveDpi: metrics.effectiveDpi,
    aspectRatio: metrics.aspectRatio,
    isUltraWide: metrics.isUltraWide,
    rangeStart,
    rangeEnd
  };
}

export async function renderOffscreenExport(input: ExportSceneInput): Promise<ExportRenderOutput> {
  const { svgEl: _unused, rawImages: _rawUnused, ...out } = await renderOffscreenExportCore(input, {
    skipSvgFontEmbed: false,
    skipSvgSerialization: false
  });
  return out;
}

// ---------------------------------------------------------------------------
// High-Resolution PNG Export (WebKit-Safe Rasterization + pHYs DPI Injection)
// ---------------------------------------------------------------------------

export interface ExportPngFromSvgOptions {
  logicalWidth: number;
  logicalHeight: number;
  pixelWidth: number;
  pixelHeight: number;
  dpi: number;
  transparentBg?: boolean;
}

export interface ExportPngResult {
  blob: Blob;
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  dpi: number;
}

export async function exportPngFromSvg(
  svgMarkup: string,
  opts: ExportPngFromSvgOptions
): Promise<ExportPngResult> {
  const w = Math.min(MAX_CANVAS_DIM, Math.max(1, Math.round(opts.pixelWidth)));
  const h = Math.min(MAX_CANVAS_DIM, Math.max(1, Math.round(opts.pixelHeight)));
  const resizedSvg = resizeSvgMarkupForRaster(
    svgMarkup,
    opts.logicalWidth,
    opts.logicalHeight,
    w,
    h
  );
  const url = URL.createObjectURL(new Blob([resizedSvg], { type: 'image/svg+xml;charset=utf-8' }));

  const rawPngBytes = await new Promise<Uint8Array>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          reject(new Error('无法创建 PNG 渲染画布'));
          return;
        }
        if (!opts.transparentBg) {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
        }
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        canvas.toBlob((blob) => {
          if (!blob) {
            reject(new Error('画布生成图像失败'));
            return;
          }
          blob
            .arrayBuffer()
            .then((ab) => resolve(new Uint8Array(ab)))
            .catch(reject);
        }, 'image/png');
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('图像渲染失败'));
    };
    img.src = url;
  });

  const dpi = Math.max(72, Math.round(opts.dpi || 300));
  const bytes = injectPngPhysDpi(rawPngBytes, dpi);
  const blob = new Blob([bytes], { type: 'image/png' });
  return { blob, bytes, width: w, height: h, dpi };
}

export async function renderOffscreenPngBlob(
  input: ExportSceneInput
): Promise<{
  blob: Blob;
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  effectiveScale: number;
  scaleCapped: boolean;
  dpi: number;
  widthCm: number;
  heightCm: number;
  metrics: ExportMetrics;
}> {
  const pre = await renderOffscreenExport({
    ...input,
    prefs: { ...input.prefs, format: 'png', svgFontMode: 'embed' },
    previewMode: false
  });
  const res = await exportPngFromSvg(pre.svgMarkup, {
    logicalWidth: pre.logicalWidth,
    logicalHeight: pre.logicalHeight,
    pixelWidth: pre.pixelWidth,
    pixelHeight: pre.pixelHeight,
    dpi: pre.effectiveDpi,
    transparentBg: input.prefs.transparentBg
  });
  return {
    blob: res.blob,
    bytes: res.bytes,
    width: res.width,
    height: res.height,
    effectiveScale: pre.effectiveScale,
    scaleCapped: pre.scaleCapped,
    dpi: res.dpi,
    widthCm: pre.widthCm,
    heightCm: pre.heightCm,
    metrics: pre.metrics
  };
}

// ---------------------------------------------------------------------------
// Hybrid Vector PDF Export
// ---------------------------------------------------------------------------

export interface ExportPdfFromSvgOptions {
  pageWidthPt: number;
  pageHeightPt: number;
  title?: string;
  subject?: string;
  dpi?: number;
  rawImages?: Map<string, PdfRawImage>;
}

export interface ExportPdfResult {
  blob: Blob;
  bytes: Uint8Array<ArrayBuffer>;
  pageWidthPt: number;
  pageHeightPt: number;
}

export async function exportPdfFromSvg(
  svgElOrMarkup: SVGSVGElement | string,
  opts: ExportPdfFromSvgOptions
): Promise<ExportPdfResult> {
  let svgEl: SVGSVGElement;
  if (typeof svgElOrMarkup === 'string') {
    const doc = new DOMParser().parseFromString(svgElOrMarkup, 'image/svg+xml');
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
      throw new Error('SVG 解析失败，无法生成矢量 PDF');
    }
    svgEl = root as unknown as SVGSVGElement;
  } else {
    svgEl = svgElOrMarkup;
  }

  const bytes = await buildHybridVectorPdfFromSvg(svgEl, opts.pageWidthPt, opts.pageHeightPt, {
    title: opts.title,
    subject: opts.subject,
    dpi: opts.dpi ?? 600,
    rawImages: opts.rawImages
  });
  return {
    blob: new Blob([bytes], { type: 'application/pdf' }),
    bytes,
    pageWidthPt: opts.pageWidthPt,
    pageHeightPt: opts.pageHeightPt
  };
}

export async function renderOffscreenPdfBlob(
  input: ExportSceneInput
): Promise<{
  blob: Blob;
  bytes: Uint8Array<ArrayBuffer>;
  widthCm: number;
  heightCm: number;
  pageWidthPt: number;
  pageHeightPt: number;
  dpi: number;
  metrics: ExportMetrics;
}> {
  const pre = await renderOffscreenExportCore(
    {
      ...input,
      prefs: { ...input.prefs, format: 'pdf' },
      previewMode: false
    },
    { skipSvgFontEmbed: true, skipSvgSerialization: true }
  );
  const stem = getBaseStem(input.filename);
  const rawImages = pre.rawImages;
  try {
    const pdf = await exportPdfFromSvg(pre.svgEl, {
      pageWidthPt: pre.pageWidthPt,
      pageHeightPt: pre.pageHeightPt,
      title: stem,
      subject: `Acoustic & TextGrid Figure (${pre.widthCm}×${pre.heightCm} cm)`,
      dpi: Math.max(300, input.prefs.dpi || 600),
      rawImages
    });
    return {
      blob: pdf.blob,
      bytes: pdf.bytes,
      widthCm: pre.widthCm,
      heightCm: pre.heightCm,
      pageWidthPt: pdf.pageWidthPt,
      pageHeightPt: pdf.pageHeightPt,
      dpi: input.prefs.dpi || 600,
      metrics: pre.metrics
    };
  } finally {
    rawImages?.clear();
    pre.rawImages = undefined;
  }
}

// ---------------------------------------------------------------------------
// LaTeX Figure Snippet Generator
// ---------------------------------------------------------------------------

export interface LatexSnippetOptions {
  filename: string;
  widthCm: number;
  captionTitle: string;
  rangeStart: number;
  rangeEnd: number;
  maxFreq: number;
  f0Floor?: number;
  f0Ceil?: number;
  lang: 'zh' | 'en';
  format: ExportFormat;
  zeroRelativeTime?: boolean;
  f0ScaleMode?: ExportF0ScaleMode;
}

function escapeLatexText(str: string): string {
  return str
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([#$%&_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function sanitizeLatexLabel(str: string): string {
  const cleaned = str
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || 'acoustic-figure';
}

export function generateLatexSnippet(opts: LatexSnippetOptions): string {
  const stem = getBaseStem(opts.filename);
  const safeStem = stem.replace(/\s+/g, '_');
  const ext = opts.format === 'svg' ? 'svg' : opts.format === 'png' ? 'png' : 'pdf';
  const widthStr = Math.max(2, Number.isFinite(opts.widthCm) ? opts.widthCm : 17).toFixed(2);
  const t0 = opts.zeroRelativeTime ? 0 : opts.rangeStart;
  const t1 = opts.zeroRelativeTime ? Math.max(0, opts.rangeEnd - opts.rangeStart) : opts.rangeEnd;
  const dur = Math.max(0, t1 - t0);
  const maxKhz = Number((Math.max(1000, opts.maxFreq) / 1000).toFixed(1));
  const titleEsc = escapeLatexText(opts.captionTitle || stem);
  const labelKey = sanitizeLatexLabel(stem);

  const hasF0 =
    typeof opts.f0Floor === 'number' &&
    typeof opts.f0Ceil === 'number' &&
    Number.isFinite(opts.f0Floor) &&
    Number.isFinite(opts.f0Ceil) &&
    opts.f0Ceil > opts.f0Floor;

  const f0ScaleLabelZh: Record<ExportF0ScaleMode, string> = {
    hz: '线性 Hz',
    log: '对数 Hz',
    semitone: '半音 ST',
    't-value': '五度值 T-value'
  };
  const f0ScaleLabelEn: Record<ExportF0ScaleMode, string> = {
    hz: 'linear Hz',
    log: 'log Hz',
    semitone: 'semitones',
    't-value': 'Chao T-value'
  };

  let caption: string;
  if (opts.lang === 'en') {
    const parts: string[] = [
      `${titleEsc} (${t0.toFixed(3)}--${t1.toFixed(3)}\\,s, duration ${dur.toFixed(3)}\\,s)`,
      `broadband spectrogram 0--${maxKhz}\\,kHz`
    ];
    if (hasF0) {
      const modeTxt = opts.f0ScaleMode ? `, ${f0ScaleLabelEn[opts.f0ScaleMode]}` : '';
      parts.push(`$F_0$ range ${Math.round(opts.f0Floor!)}--${Math.round(opts.f0Ceil!)}\\,Hz${modeTxt}`);
    }
    caption = parts.join('; ') + '.';
  } else {
    const parts: string[] = [
      `${titleEsc}（${t0.toFixed(3)}--${t1.toFixed(3)}\\,s，时长 ${dur.toFixed(3)}\\,s）`,
      `宽带语谱图 0--${maxKhz}\\,kHz`
    ];
    if (hasF0) {
      const modeTxt = opts.f0ScaleMode ? `，${f0ScaleLabelZh[opts.f0ScaleMode]}` : '';
      parts.push(`基频范围 ${Math.round(opts.f0Floor!)}--${Math.round(opts.f0Ceil!)}\\,Hz${modeTxt}`);
    }
    caption = parts.join('；') + '。';
  }

  const includeLine =
    opts.format === 'svg'
      ? `  \\includesvg[width=${widthStr}cm]{${safeStem}} % requires \\usepackage{svg} (or export PDF for \\includegraphics)`
      : `  \\includegraphics[width=${widthStr}cm]{${safeStem}.${ext}}`;

  return [
    '\\begin{figure}[htbp]',
    '  \\centering',
    includeLine,
    `  \\caption{${caption}}`,
    `  \\label{fig:${labelKey}}`,
    '\\end{figure}'
  ].join('\n');
}

export async function buildExportZipBytes(
  bridge: PlatformBridge,
  stem: string,
  svgMarkup: string,
  externalAssets: Array<{ name: string; data?: Uint8Array }>
): Promise<Uint8Array> {
  const entries: ZipEntryInput[] = [
    { name: `${stem}.svg`, data: new TextEncoder().encode(svgMarkup) }
  ];
  for (const a of externalAssets) {
    if (a.data) entries.push({ name: a.name, data: a.data });
  }
  return bridge.buildZipStore(entries);
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
