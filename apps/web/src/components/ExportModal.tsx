import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPlatformBridge, isTauriRuntime } from '../bridge/PlatformBridge';
import { useEditorStore } from '../store/useEditorStore';
import { resolveEffectiveF0Range, resolveF0RangeOverride } from '../utils/f0Range';
import { injectIpaFontsIntoSvg } from '../utils/ipaFontEmbed';
import { getElementRectScale } from '../utils/uiScale';
import {
  applyPresetToPrefs,
  buildExportZipBytes,
  formatByteSize,
  generateLatexSnippet,
  getBaseStem,
  loadExportPrefs,
  renderOffscreenExport,
  renderOffscreenPdfBlob,
  renderOffscreenPngBlob,
  saveExportPrefs,
  triggerBlobDownload,
  type ExportColorMode,
  type ExportF0ScaleMode,
  type ExportFormat,
  type ExportPrefs,
  type ExportPresetId,
  type ExportRenderOutput
} from '../render/exporter';
import { formatPraatDouble } from '../layout/richText';
import { buildStyleLegendItems } from '../style/resolveStyle';
import type { StyleLegendItem } from '../style/types';
import { CloseIcon, UiIcon } from './Icons';
import { ScrubNumberInput } from './ScrubNumberInput';

interface ExportModalProps {
  audioBuffer: AudioBuffer | null;
}

type ProofZoomMode = 'fit' | 'print' | 'pixel' | 'custom';

const CSS_PX_PER_CM = 96 / 2.54;
const MAX_PROOF_ZOOM = 6;
const MIN_PROOF_ZOOM = 0.04;

const waitNextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });

const SwatchMiniPreview: React.FC<{ item: StyleLegendItem }> = ({ item }) => {
  if (item.kind === 'point') {
    const color = item.fill || item.borderColor || '#141413';
    const shape = item.pointShape ?? 'circle';
    return (
      <svg className="export-legend-swatch-svg" width="16" height="12" viewBox="0 0 16 12" aria-hidden="true">
        <line
          x1="8"
          y1="1"
          x2="8"
          y2="11"
          stroke={color}
          strokeWidth="1.2"
          strokeDasharray={item.borderDash === 'dashed' ? '2,1.5' : item.borderDash === 'dotted' ? '1,1.5' : undefined}
        />
        {shape === 'diamond' ? (
          <polygon points="8,2.5 11.5,6 8,9.5 4.5,6" fill={color} />
        ) : shape === 'triangle' ? (
          <polygon points="8,2.5 11.5,9.5 4.5,9.5" fill={color} />
        ) : shape === 'square' ? (
          <rect x="5" y="3" width="6" height="6" fill={color} />
        ) : shape === 'cross' ? (
          <path d="M5.2,3.2 L10.8,8.8 M10.8,3.2 L5.2,8.8" stroke={color} strokeWidth="1.5" />
        ) : (
          <circle cx="8" cy="6" r="3.2" fill={color} />
        )}
      </svg>
    );
  }

  const fg = item.patternColor || item.borderColor || '#141413';
  const dash =
    item.borderDash === 'dashed' ? '3,2' : item.borderDash === 'dotted' ? '1.2,1.5' : undefined;

  return (
    <svg className="export-legend-swatch-svg" width="16" height="12" viewBox="0 0 16 12" aria-hidden="true">
      <rect
        x="0.75"
        y="0.75"
        width="14.5"
        height="10.5"
        fill={item.fill}
        fillOpacity={item.fillOpacity}
        stroke={item.borderColor}
        strokeWidth="1"
        strokeDasharray={dash}
      />
      {item.pattern === 'hatch-diag' && (
        <path d="M1,11 L11,1 M6,11 L15,2 M1,6 L6,1" stroke={fg} strokeWidth="0.9" opacity="0.72" />
      )}
      {item.pattern === 'hatch-back' && (
        <path d="M1,1 L11,11 M6,1 L15,10 M1,6 L6,11" stroke={fg} strokeWidth="0.9" opacity="0.72" />
      )}
      {item.pattern === 'crosshatch' && (
        <path
          d="M1,11 L11,1 M6,11 L15,2 M1,1 L11,11 M6,1 L15,10"
          stroke={fg}
          strokeWidth="0.75"
          opacity="0.68"
        />
      )}
      {item.pattern === 'dots' && (
        <g fill={fg} opacity="0.78">
          <circle cx="4.5" cy="4" r="0.9" />
          <circle cx="8.5" cy="4" r="0.9" />
          <circle cx="12.5" cy="4" r="0.9" />
          <circle cx="6.5" cy="8" r="0.9" />
          <circle cx="10.5" cy="8" r="0.9" />
        </g>
      )}
      {item.pattern === 'stripes-v' && (
        <path d="M4,1 V11 M8,1 V11 M12,1 V11" stroke={fg} strokeWidth="0.9" opacity="0.7" />
      )}
      {item.pattern === 'stripes-h' && (
        <path d="M1,4 H15 M1,8 H15" stroke={fg} strokeWidth="0.9" opacity="0.7" />
      )}
    </svg>
  );
};

export const ExportModal: React.FC<ExportModalProps> = ({ audioBuffer }) => {
  const open = useEditorStore((s) => s.exportOpen);
  const setOpen = useEditorStore((s) => s.setExportOpen);
  const exportPresetRange = useEditorStore((s) => s.exportPresetRange);
  const clearExportPresetRange = useEditorStore((s) => s.clearExportPresetRange);
  const activeTabId = useEditorStore((s) => s.activeTabId);
  const collectionActiveIdx = useEditorStore((s) => s.collectionActiveIdx);
  const corpusActiveEntryId = useEditorStore((s) => s.corpusActiveEntryId);
  const tg = useEditorStore((s) => s.tg);
  const filename = useEditorStore((s) => s.filename);
  const wrapMode = useEditorStore((s) => s.wrapMode);
  const scaleMode = useEditorStore((s) => s.scaleMode);
  const tierScaleOverrides = useEditorStore((s) => s.tierScaleOverrides);
  const targetWidth = useEditorStore((s) => s.targetWidth);
  const widthAutoFit = useEditorStore((s) => s.widthAutoFit);
  const tickPrecision = useEditorStore((s) => s.tickPrecision);
  const tickFixedDecimals = useEditorStore((s) => s.tickFixedDecimals);
  const viewDomain = useEditorStore((s) => s.viewDomain);
  const playRange = useEditorStore((s) => s.playRange);
  const selection = useEditorStore((s) => s.selection);
  const legendOpen = useEditorStore((s) => s.legendOpen);
  const audioName = useEditorStore((s) => s.audioName);
  const audioOffset = useEditorStore((s) => s.audioOffset);
  const analysis = useEditorStore((s) => s.analysis);
  const showSpectrogram = useEditorStore((s) => s.showSpectrogram);
  const cueMode = useEditorStore((s) => s.cueMode);
  const tierOrder = useEditorStore((s) => s.tierOrder);
  const maxFreq = useEditorStore((s) => s.maxFreq);
  const f0RangeMode = useEditorStore((s) => s.f0RangeMode);
  const f0RangeCustom = useEditorStore((s) => s.f0RangeCustom);
  const styleDoc = useEditorStore((s) => s.styleDoc);
  const setStyleSwatchLabel = useEditorStore((s) => s.setStyleSwatchLabel);
  const upsertStyleRule = useEditorStore((s) => s.upsertStyleRule);
  const showToast = useEditorStore((s) => s.showToast);

  const [prefs, setPrefs] = useState<ExportPrefs>(() => loadExportPrefs());
  const [selectedTiers, setSelectedTiers] = useState<number[]>([]);
  const [embedProjectMetadata, setEmbedProjectMetadata] = useState<boolean>(true);
  const [advOpen, setAdvOpen] = useState(false);
  const [previewOut, setPreviewOut] = useState<ExportRenderOutput | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [busyAction, setBusyAction] = useState<'copy' | 'download' | null>(null);
  const [latexCopied, setLatexCopied] = useState(false);

  // Inline legend label rename micro-editor state
  const [editingLegendId, setEditingLegendId] = useState<string | null>(null);
  const [editingLegendText, setEditingLegendText] = useState('');

  // Proofing stage real-coordinate zoom & pan state
  const [zoomMode, setZoomMode] = useState<ProofZoomMode>('fit');
  const [customZoom, setCustomZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [stageSize, setStageSize] = useState({ w: 460, h: 420 });

  const stageRef = useRef<HTMLDivElement>(null);
  const backdropPointerDownRef = useRef(false);
  const lastDocKeyRef = useRef<string>('');
  const wasOpenRef = useRef<boolean>(false);
  const blobUrlRef = useRef<string | null>(null);
  const latexTimerRef = useRef<number | null>(null);

  const hasAudioWave = Boolean(audioName && audioBuffer);
  const hasAnalysis = Boolean(audioName && analysis);
  const hasAnyAcoustic = hasAudioWave || hasAnalysis;
  const hasSpecBackdropActive = hasAnalysis && prefs.showSpectrogram;

  const totalDuration = useMemo(() => {
    const start = Number.isFinite(tg.xmin) ? tg.xmin : 0;
    const end = Number.isFinite(tg.xmax) ? tg.xmax : start;
    return Math.max(0, end - start);
  }, [tg.xmin, tg.xmax]);

  const hasSelectionRange = Boolean(
    (playRange && playRange.end > playRange.start) ||
      (selection?.kind === 'interval' &&
        (tg.tiers[selection.tierIndex]?.intervals[selection.itemIndex]?.xmax ?? 0) >
          (tg.tiers[selection.tierIndex]?.intervals[selection.itemIndex]?.xmin ?? 0))
  );

  const docKey = useMemo(
    () =>
      `${activeTabId}|${collectionActiveIdx}|${corpusActiveEntryId ?? ''}|${filename}|${tg.tiers.map((t) => `${t.kind}:${t.name}`).join('|')}|${tg.xmin}|${tg.xmax}`,
    [activeTabId, collectionActiveIdx, corpusActiveEntryId, filename, tg.tiers, tg.xmin, tg.xmax]
  );

  const revokePreviewBlobUrl = useCallback(() => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    setPreviewBlobUrl(null);
  }, []);

  // Cleanup Blob URL & timers on unmount
  useEffect(() => {
    return () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
      if (latexTimerRef.current !== null) {
        window.clearTimeout(latexTimerRef.current);
      }
    };
  }, []);

  // Measure proofing stage dimensions accurately via ResizeObserver
  useEffect(() => {
    if (!open) return;
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) {
        setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, prefs.format, previewOut?.metrics.isUltraWide, previewOut?.metrics.scaleCapped]);

  // Sync tier selection & smart range guardrail ONLY when modal opens or active document changes
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setPreviewOut(null);
      setEditingLegendId(null);
      revokePreviewBlobUrl();
      return;
    }
    const justOpened = !wasOpenRef.current;
    const docChanged = docKey !== lastDocKeyRef.current;
    wasOpenRef.current = true;

    if (!justOpened && !docChanged && !exportPresetRange) {
      return;
    }

    if (docChanged) {
      lastDocKeyRef.current = docKey;
      setPreviewOut(null);
      revokePreviewBlobUrl();
      setSelectedTiers(tg.tiers.map((_, i) => i));
    } else {
      setSelectedTiers((prev) => {
        const valid = prev.filter((i) => i >= 0 && i < tg.tiers.length);
        return valid.length > 0 ? valid : tg.tiers.map((_, i) => i);
      });
    }

    if (exportPresetRange) {
      setPrefs((prev) => {
        const next: ExportPrefs = {
          ...prev,
          rangeMode: exportPresetRange,
          ...(docChanged ? { customStart: null, customEnd: null } : {})
        };
        saveExportPrefs(next);
        return next;
      });
      clearExportPresetRange();
    } else if (justOpened || docChanged) {
      setPrefs((prev) => {
        let nextRange = prev.rangeMode;
        let nextStart = prev.customStart;
        let nextEnd = prev.customEnd;
        if (docChanged) {
          if (nextRange === 'custom') nextRange = 'all';
          nextStart = null;
          nextEnd = null;
        }
        if (nextRange === 'view' && !viewDomain) nextRange = 'all';
        if (nextRange === 'selection' && !hasSelectionRange) nextRange = 'all';

        // Smart guardrail: for long recordings (> 6 s) without explicit user selection,
        // default to current viewport ('view') so opening ExportModal never explodes layout.
        if (!hasSelectionRange && totalDuration > 6 && viewDomain && nextRange === 'all') {
          nextRange = 'view';
        }

        if (
          nextRange === prev.rangeMode &&
          nextStart === prev.customStart &&
          nextEnd === prev.customEnd
        ) {
          return prev;
        }
        const next: ExportPrefs = {
          ...prev,
          rangeMode: nextRange,
          customStart: nextStart,
          customEnd: nextEnd
        };
        saveExportPrefs(next);
        return next;
      });
    }

    setZoomMode('fit');
    setPan({ x: 0, y: 0 });
    setEditingLegendId(null);
  }, [
    open,
    docKey,
    tg.tiers,
    totalDuration,
    exportPresetRange,
    clearExportPresetRange,
    viewDomain,
    hasSelectionRange,
    revokePreviewBlobUrl
  ]);

  const styleLegendItems = useMemo(() => {
    if (!styleDoc) return [];
    return buildStyleLegendItems(styleDoc, previewOut?.slicedTg ?? tg, prefs.legendLang, {
      colorMode: prefs.colorMode
    });
  }, [styleDoc, previewOut?.slicedTg, tg, prefs.legendLang, prefs.colorMode]);

  const updatePrefs = useCallback((patch: Partial<ExportPrefs>, clearPreset = true) => {
    setPrefs((prev) => {
      const next: ExportPrefs = {
        ...prev,
        ...patch,
        ...(clearPreset ? { activePreset: null } : {})
      };
      if (patch.colorMode !== undefined) {
        next.palette = patch.colorMode === 'color' ? 'warm' : 'bw';
      }
      if (patch.dpi !== undefined) {
        next.pngScale = patch.dpi === 600 ? 6 : 3;
      }
      if (patch.showSpectrogram !== undefined) {
        next.pngShowBackdrop = patch.showSpectrogram;
        if (patch.showSpectrogram && next.specMode === 'curves-only') {
          next.specMode = 'embed-defs';
        }
      }
      if (patch.format === 'pdf' && (next.specMode === 'external-zip' || next.specMode === 'curves-only')) {
        next.specMode = 'embed-defs';
      }
      saveExportPrefs(next);
      return next;
    });
  }, []);

  const handleApplyPreset = useCallback(
    (pid: ExportPresetId) => {
      const next = applyPresetToPrefs(prefs, pid, {
        tickPrecision,
        tickFixedDecimals,
        legendOpen,
        cueMode
      });
      if (pid === 'match-canvas') {
        if (styleDoc?.bwPrintMode) {
          next.colorMode = 'bw-pattern';
          next.palette = 'bw';
        }
        if (styleDoc && typeof styleDoc.showLegendInExport === 'boolean') {
          next.showStyleLegend = styleDoc.showLegendInExport;
        }
        next.showSpectrogram = showSpectrogram;
        next.pngShowBackdrop = showSpectrogram;
      }
      setPrefs(next);
      saveExportPrefs(next);
    },
    [prefs, tickPrecision, tickFixedDecimals, legendOpen, cueMode, styleDoc, showSpectrogram]
  );

  const buildInput = useCallback(
    (previewMode: boolean, overridePrefs?: ExportPrefs) => {
      const activePrefs = overridePrefs || prefs;
      return {
        bridge: getPlatformBridge(),
        tg,
        filename,
        prefs: activePrefs,
        tierIndices: selectedTiers.length ? selectedTiers : tg.tiers.map((_, i) => i),
        previewMode,
        stageWidth: Math.max(320, window.innerWidth - 56),
        uiWrapMode: wrapMode,
        uiScaleMode: scaleMode,
        uiTierScaleOverrides: tierScaleOverrides,
        uiTargetWidth: targetWidth,
        uiWidthAutoFit: widthAutoFit,
        viewDomain,
        playRange,
        selection,
        hasAudio: Boolean(audioName && (audioBuffer || analysis)),
        audioBuffer,
        audioOffset,
        analysis,
        showSpectrogram: activePrefs.showSpectrogram,
        cueMode,
        tierOrder,
        maxFreq,
        f0RangeOverride: resolveF0RangeOverride(f0RangeMode, f0RangeCustom),
        styleDoc,
        bwPrintMode: activePrefs.colorMode === 'bw-pattern',
        showStyleLegend: styleLegendItems.length > 0 && activePrefs.showStyleLegend,
        embedProjectMetadata: activePrefs.format === 'svg' && embedProjectMetadata
      };
    },
    [
      tg,
      filename,
      prefs,
      selectedTiers,
      wrapMode,
      scaleMode,
      tierScaleOverrides,
      targetWidth,
      widthAutoFit,
      viewDomain,
      playRange,
      selection,
      audioName,
      audioBuffer,
      audioOffset,
      analysis,
      cueMode,
      tierOrder,
      maxFreq,
      f0RangeMode,
      f0RangeCustom,
      styleDoc,
      styleLegendItems.length,
      embedProjectMetadata
    ]
  );

  // Debounced live proofing preview rendered into an isolated SVG Blob URL (<img src={blobUrl} />)
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setRendering(true);
    const timer = window.setTimeout(async () => {
      try {
        await waitNextFrame();
        if (cancelled) return;
        const res = await renderOffscreenExport(buildInput(true));
        if (cancelled) return;

        // Embed IPA fonts into isolated preview SVG unless user explicitly chose 'compat' SVG mode,
        // so isolated <img> rendering truthfully reflects embedded vs. non-embedded font output.
        const shouldEmbedPreviewFonts =
          prefs.format !== 'svg' || prefs.svgFontMode !== 'compat';
        const isolatedMarkup = shouldEmbedPreviewFonts
          ? await injectIpaFontsIntoSvg(res.svgMarkup)
          : res.svgMarkup;
        if (cancelled) return;

        const nextUrl = URL.createObjectURL(
          new Blob([isolatedMarkup], { type: 'image/svg+xml;charset=utf-8' })
        );
        if (blobUrlRef.current) {
          URL.revokeObjectURL(blobUrlRef.current);
        }
        blobUrlRef.current = nextUrl;
        setPreviewBlobUrl(nextUrl);
        setPreviewOut(res);
      } catch (err) {
        if (!cancelled) {
          showToast(`预览生成失败: ${String(err)}`, true);
        }
      } finally {
        if (!cancelled) setRendering(false);
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, buildInput, prefs.format, prefs.svgFontMode, showToast]);

  // Real zoom math relative to logical SVG coordinates (no fake 100% fit baseline, no height clamp)
  const logicalW = previewOut?.metrics.logicalWidth ?? 460;
  const logicalH = previewOut?.metrics.logicalHeight ?? 260;

  const fitZoom = useMemo(() => {
    const availW = Math.max(80, stageSize.w - 36);
    const availH = Math.max(80, stageSize.h - 56);
    return Math.min(availW / Math.max(1, logicalW), availH / Math.max(1, logicalH), 1);
  }, [stageSize.w, stageSize.h, logicalW, logicalH]);

  const printZoom = useMemo(() => {
    if (!previewOut) return 1;
    const printCssPx = previewOut.metrics.widthCm * CSS_PX_PER_CM;
    return printCssPx / Math.max(1, logicalW);
  }, [previewOut, logicalW]);

  const effectiveZoom = useMemo(() => {
    if (zoomMode === 'fit') return fitZoom;
    if (zoomMode === 'print') return printZoom;
    if (zoomMode === 'pixel') return 1;
    return customZoom;
  }, [zoomMode, fitZoom, printZoom, customZoom]);

  const fitPercent = Math.max(1, Math.round(fitZoom * 100));
  const currentPercent = Math.max(1, Math.round(effectiveZoom * 100));
  const paperW = Math.max(1, logicalW * effectiveZoom);
  const paperH = Math.max(1, logicalH * effectiveZoom);

  const zoomAt = useCallback(
    (targetZoom: number, clientX?: number, clientY?: number) => {
      const minZ = Math.min(MIN_PROOF_ZOOM, fitZoom * 0.5);
      const clamped = Math.max(minZ, Math.min(MAX_PROOF_ZOOM, Number(targetZoom.toFixed(4))));
      const prevZoom = effectiveZoom;
      if (Math.abs(clamped - prevZoom) < 1e-4) return;
      setZoomMode('custom');
      setCustomZoom(clamped);
      const stage = stageRef.current;
      if (clamped <= fitZoom + 0.001) {
        setPan({ x: 0, y: 0 });
      } else if (stage && clientX !== undefined && clientY !== undefined) {
        const z = getElementRectScale(stage);
        const rect = stage.getBoundingClientRect();
        const cx = (clientX - (rect.left + rect.width / 2)) / z;
        const cy = (clientY - (rect.top + rect.height / 2)) / z;
        const ratio = clamped / Math.max(1e-4, prevZoom);
        setPan((p) => ({
          x: cx - (cx - p.x) * ratio,
          y: cy - (cy - p.y) * ratio
        }));
      }
    },
    [effectiveZoom, fitZoom]
  );

  // Non-passive wheel listener for smooth cursor-anchored proofing zoom
  useEffect(() => {
    const stage = stageRef.current;
    if (!open || !stage) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = Math.max(-180, Math.min(180, e.deltaY));
      const factor = Math.exp(-delta * 0.0022);
      zoomAt(effectiveZoom * factor, e.clientX, e.clientY);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [open, effectiveZoom, zoomAt]);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input')) return;
    e.preventDefault();
    e.stopPropagation();
    backdropPointerDownRef.current = false;
    setDragging(true);
    const stageEl = stageRef.current;
    const pointerId = e.pointerId;
    try {
      stageEl?.setPointerCapture(pointerId);
    } catch {
      // ignore if pointer capture is unsupported
    }
    const startX = e.clientX;
    const startY = e.clientY;
    const origPan = { ...pan };
    const onMove = (ev: PointerEvent) => {
      const z = getElementRectScale(stageEl);
      setPan({ x: origPan.x + (ev.clientX - startX) / z, y: origPan.y + (ev.clientY - startY) / z });
    };
    const cleanup = () => {
      setDragging(false);
      backdropPointerDownRef.current = false;
      try {
        if (stageEl?.hasPointerCapture(pointerId)) {
          stageEl.releasePointerCapture(pointerId);
        }
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const commitLegendRename = useCallback(
    (item: StyleLegendItem) => {
      const trimmed = editingLegendText.trim();
      setEditingLegendId(null);
      if (!styleDoc) return;
      if (item.id.startsWith('swatch:') || item.id.startsWith('swatch-pt:')) {
        const swatchId = item.id.replace(/^swatch(?:-pt)?:/, '');
        setStyleSwatchLabel(swatchId, trimmed);
      } else if (item.id.startsWith('rule:') && trimmed.length > 0) {
        const ruleId = item.id.slice(5);
        const existing = styleDoc.rules.find((r) => r.id === ruleId);
        if (existing && existing.name !== trimmed) {
          upsertStyleRule({ ...existing, name: trimmed });
        }
      }
    },
    [editingLegendText, styleDoc, setStyleSwatchLabel, upsertStyleRule]
  );

  const handleDownload = async () => {
    if (busyAction) return;
    setBusyAction('download');
    const isDesktop = isTauriRuntime();
    const bridge = getPlatformBridge();
    const makeReveal = (savedPath: string) => ({
      label: '打开所在文件夹',
      onClick: () => {
        void bridge.revealInExplorer(savedPath).catch(() => {
          useEditorStore.getState().showToast('无法打开所在文件夹', true);
        });
      }
    });

    try {
      await waitNextFrame();
      const stem = getBaseStem(filename);
      if (prefs.format === 'pdf') {
        const res = await renderOffscreenPdfBlob(buildInput(false));
        const label = `已导出矢量 PDF (${res.widthCm.toFixed(1)}×${res.heightCm.toFixed(1)} cm)`;
        if (isDesktop) {
          const savedPath = await bridge.saveNativeFileDialog(
            `${stem}.pdf`,
            [{ name: '矢量文档 (PDF)', extensions: ['pdf'] }],
            res.bytes,
            { title: '导出矢量 PDF' }
          );
          if (savedPath) showToast(label, false, makeReveal(savedPath));
        } else {
          triggerBlobDownload(res.blob, `${stem}.pdf`);
          showToast(label);
        }
      } else if (prefs.format === 'png') {
        const res = await renderOffscreenPngBlob(buildInput(false));
        const label = `已导出高清 PNG (${res.width}×${res.height} px · ${res.dpi} DPI${res.scaleCapped ? ' · 已自动降倍' : ''})`;
        if (isDesktop) {
          const savedPath = await bridge.saveNativeFileDialog(
            `${stem}.png`,
            [{ name: '高清图片 (PNG)', extensions: ['png'] }],
            res.bytes,
            { title: '导出高清图片' }
          );
          if (savedPath) showToast(label, false, makeReveal(savedPath));
        } else {
          triggerBlobDownload(res.blob, `${stem}.png`);
          showToast(label);
        }
      } else {
        const res = await renderOffscreenExport(buildInput(false));
        if (res.specStrategy === 'external-zip') {
          const zipBytes = await buildExportZipBytes(
            bridge,
            stem,
            res.svgMarkup,
            res.externalAssets
          );
          const label = `已导出图文分离包 (.zip · 含 ${res.externalAssets.length} 张底图)`;
          if (isDesktop) {
            const savedPath = await bridge.saveNativeFileDialog(
              `${stem}_vector_bundle.zip`,
              [{ name: '图文分离压缩包 (ZIP)', extensions: ['zip'] }],
              zipBytes,
              { title: '导出图文分离包' }
            );
            if (savedPath) showToast(label, false, makeReveal(savedPath));
          } else {
            triggerBlobDownload(
              new Blob([zipBytes as BlobPart], { type: 'application/zip' }),
              `${stem}_vector_bundle.zip`
            );
            showToast(label);
          }
        } else {
          if (isDesktop) {
            const svgBytes = new TextEncoder().encode(res.svgMarkup);
            const savedPath = await bridge.saveNativeFileDialog(
              `${stem}.svg`,
              [{ name: '矢量图 (SVG)', extensions: ['svg'] }],
              svgBytes,
              { title: '导出矢量图' }
            );
            if (savedPath) showToast('已导出矢量图 (.svg)', false, makeReveal(savedPath));
          } else {
            triggerBlobDownload(
              new Blob([res.svgMarkup], { type: 'image/svg+xml;charset=utf-8' }),
              `${stem}.svg`
            );
            showToast('已导出矢量图 (.svg)');
          }
        }
      }
    } catch (err) {
      showToast(`导出失败: ${String(err)}`, true);
    } finally {
      setBusyAction(null);
    }
  };

  // Safari / macOS WKWebView gesture-safe Copy Image:
  // Kick off PNG rasterization synchronously and pass Promise<Blob> directly to ClipboardItem before any await.
  const handleCopyImage = async () => {
    if (busyAction) return;
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
      showToast('当前环境不支持复制图片到剪贴板', true);
      return;
    }
    setBusyAction('copy');
    const pngPromise = renderOffscreenPngBlob(buildInput(false));
    const blobPromise = pngPromise.then((res) => res.blob);
    blobPromise.catch(() => {});

    try {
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
      showToast(`已复制高清图片 (${png.width}×${png.height} px · ${png.dpi} DPI)`);
    } catch (err) {
      showToast(`复制图片失败: ${String(err)}`, true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyLatex = async () => {
    try {
      const f0Range =
        hasAnalysis && prefs.showPitch
          ? resolveEffectiveF0Range(analysis, f0RangeMode, f0RangeCustom)
          : null;
      const snippet = generateLatexSnippet({
        filename,
        widthCm:
          previewOut?.metrics.widthCm ?? (prefs.widthPreset === 'single-col' ? 8.5 : 17.0),
        captionTitle: getBaseStem(filename),
        rangeStart: previewOut ? previewOut.rangeStart : tg.xmin,
        rangeEnd: previewOut ? previewOut.rangeEnd : tg.xmax,
        maxFreq,
        f0Floor: f0Range?.floor,
        f0Ceil: f0Range?.ceil,
        lang: prefs.legendLang,
        format: prefs.format,
        zeroRelativeTime: prefs.zeroRelativeTime,
        f0ScaleMode: prefs.f0ScaleMode
      });
      await getPlatformBridge().writeClipboardText(snippet);
      setLatexCopied(true);
      if (latexTimerRef.current !== null) {
        window.clearTimeout(latexTimerRef.current);
      }
      latexTimerRef.current = window.setTimeout(() => {
        setLatexCopied(false);
        latexTimerRef.current = null;
      }, 2200);
      showToast('已复制 LaTeX 图表代码到剪贴板');
    } catch (err) {
      showToast(`复制 LaTeX 失败: ${String(err)}`, true);
    }
  };

  if (!open) return null;

  const metrics = previewOut?.metrics ?? null;
  const effectiveScaleCapped = Boolean(metrics?.scaleCapped && prefs.format !== 'svg');
  const showGuardBanner = Boolean(metrics && (metrics.isUltraWide || effectiveScaleCapped));
  const formatBadge =
    prefs.format === 'pdf'
      ? '矢量 PDF'
      : prefs.format === 'png'
        ? '位图 PNG'
        : prefs.specMode === 'external-zip' && hasSpecBackdropActive
          ? 'SVG + ZIP'
          : '矢量 SVG';

  const metricsLine = metrics
    ? prefs.format === 'svg'
      ? `${metrics.widthCm.toFixed(1)} × ${metrics.heightCm.toFixed(1)} cm · ${Math.round(metrics.pageWidthPt)} × ${Math.round(metrics.pageHeightPt)} pt`
      : `${metrics.widthCm.toFixed(1)} × ${metrics.heightCm.toFixed(1)} cm · ${metrics.effectiveDpi} DPI (${metrics.pixelWidth} × ${metrics.pixelHeight} px)`
    : '正在生成预览…';

  const primaryIcon =
    prefs.format === 'pdf'
      ? 'exportPdf'
      : prefs.format === 'png'
        ? 'exportPng'
        : prefs.specMode === 'external-zip' && hasSpecBackdropActive
          ? 'corpusExportZip'
          : 'exportSvg';

  const primaryLabel =
    busyAction === 'download'
      ? '正在导出…'
      : prefs.format === 'pdf'
        ? isTauriRuntime()
          ? '导出 PDF…'
          : '导出 PDF'
        : prefs.format === 'png'
          ? isTauriRuntime()
            ? '导出 PNG…'
            : '导出 PNG'
          : prefs.specMode === 'external-zip' && hasSpecBackdropActive
            ? isTauriRuntime()
              ? '导出分离包 (.zip)…'
              : '导出分离包 (.zip)'
            : isTauriRuntime()
              ? '导出 SVG…'
              : '导出 SVG';

  return (
    <div
      className="modal-backdrop open"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      onPointerDown={(e) => {
        backdropPointerDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdropPointerDownRef.current && e.target === e.currentTarget) {
          setOpen(false);
        }
        backdropPointerDownRef.current = false;
      }}
    >
      <div className="modal-card export-modal-card">
        <div className="modal-head">
          <span id="export-modal-title" className="modal-title">
            <UiIcon name="export" size={14} />
            <span>导出学术谱面</span>
          </span>
          <button
            type="button"
            className="icon-btn compact"
            title="关闭 (Esc)"
            onClick={() => setOpen(false)}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="export-split">
          {/* Left Proofing Stage */}
          <div className="export-preview-pane">
            {showGuardBanner && metrics && (
              <div className="export-guard-banner" role="status">
                <div className="export-guard-text">
                  <UiIcon name="warning" size={13} />
                  <span>
                    {metrics.isUltraWide && effectiveScaleCapped
                      ? `当前单行展开过宽（比例 ${metrics.aspectRatio}:1）且触及画布上限（已自动降倍至 ${metrics.effectiveDpi} DPI），放入论文后文字将难以辨认。`
                      : metrics.isUltraWide
                        ? `当前单行展开过宽（比例 ${metrics.aspectRatio}:1），放入论文后文字将难以辨认。`
                        : `已触及画布像素上限，已自动降倍至 ${metrics.effectiveDpi} DPI。`}
                  </span>
                </div>
                {prefs.widthPreset !== 'full-col' ? (
                  <button
                    type="button"
                    className="export-guard-action"
                    onClick={() => updatePrefs({ widthPreset: 'full-col' })}
                  >
                    改为通栏自动折行 (17 cm)
                  </button>
                ) : effectiveScaleCapped && prefs.dpi === 600 ? (
                  <button
                    type="button"
                    className="export-guard-action"
                    onClick={() => updatePrefs({ dpi: 300 })}
                  >
                    切换为 300 DPI
                  </button>
                ) : null}
              </div>
            )}

            <div
              ref={stageRef}
              className={`export-preview-stage ${dragging ? 'dragging' : ''}`}
              title="滚轮缩放 · 拖拽平移 · 双击适应窗口"
              onPointerDown={handleStagePointerDown}
              onDoubleClick={() => {
                setZoomMode('fit');
                setPan({ x: 0, y: 0 });
              }}
            >
              {rendering && (
                <span className="export-rendering-pill" aria-live="polite">
                  更新预览…
                </span>
              )}
              <div
                className={`export-preview-paper ${prefs.transparentBg ? 'checkerboard' : ''}`}
                style={{
                  width: `${paperW.toFixed(2)}px`,
                  height: `${paperH.toFixed(2)}px`,
                  transform: `translate(calc(-50% + ${pan.x.toFixed(1)}px), calc(-50% + ${pan.y.toFixed(1)}px))`
                }}
              >
                {previewBlobUrl && (
                  <img
                    src={previewBlobUrl}
                    alt="导出谱面校样预览"
                    className="export-preview-img"
                    draggable={false}
                  />
                )}
              </div>

              <div className="export-preview-zoom-bar" role="group" aria-label="校样缩放控制">
                <button
                  type="button"
                  className={zoomMode === 'fit' ? 'active' : ''}
                  title={`适应窗口（当前真实比例 ${fitPercent}%）`}
                  onClick={() => {
                    setZoomMode('fit');
                    setPan({ x: 0, y: 0 });
                  }}
                >
                  适应
                </button>
                <button
                  type="button"
                  className={zoomMode === 'print' ? 'active' : ''}
                  title={
                    metrics
                      ? `按物理尺寸 1:1 预览 (${metrics.widthCm.toFixed(1)} × ${metrics.heightCm.toFixed(1)} cm)`
                      : '按物理印刷尺寸 1:1 预览'
                  }
                  onClick={() => {
                    setZoomMode('print');
                    setPan({ x: 0, y: 0 });
                  }}
                >
                  实寸 1:1
                </button>
                <button
                  type="button"
                  className={`export-zoom-before-sep ${zoomMode === 'pixel' ? 'active' : ''}`}
                  title="100% 原始逻辑像素检视"
                  onClick={() => {
                    setZoomMode('pixel');
                    setPan({ x: 0, y: 0 });
                  }}
                >
                  100%
                </button>
                <span className="export-zoom-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="export-zoom-step"
                  title="缩小"
                  onClick={() => zoomAt(effectiveZoom / 1.25)}
                >
                  −
                </button>
                <button
                  type="button"
                  className="export-zoom-readout"
                  title="当前真实缩放比例（点击切换 200% / 400% / 适应窗口）"
                  onClick={() => {
                    if (currentPercent < 195) {
                      setZoomMode('custom');
                      setCustomZoom(2);
                    } else if (currentPercent < 395) {
                      setZoomMode('custom');
                      setCustomZoom(4);
                    } else {
                      setZoomMode('fit');
                      setPan({ x: 0, y: 0 });
                    }
                  }}
                >
                  {currentPercent}%
                </button>
                <button
                  type="button"
                  className="export-zoom-step"
                  title="放大（最高 600%）"
                  onClick={() => zoomAt(effectiveZoom * 1.25)}
                >
                  +
                </button>
              </div>
            </div>

            <div className="export-spec-bar">
              <div className="export-spec-left">
                <span className="export-format-badge">{formatBadge}</span>
                <span className="export-spec-metrics">{metricsLine}</span>
              </div>
              <strong className="export-spec-size">
                {previewOut ? formatByteSize(previewOut.estimatedBytes) : ''}
              </strong>
            </div>
          </div>

          {/* Right Sidebar: Top 3 Presets + 4 Clear Groups + 1 Collapsed Advanced Drawer */}
          <div className="export-controls-pane">
            {/* Top 3 Global Presets */}
            <div className="export-preset-cards" role="group" aria-label="快捷出版预设">
              {(
                [
                  ['journal-bw', '期刊黑白', 'PDF · 600 DPI · 底纹'],
                  ['paper-color', '论文/PPT 彩图', 'PDF · 300 DPI · 彩图'],
                  ['match-canvas', '与画布一致', '同步当前视窗与样式']
                ] as const
              ).map(([pid, title, sub]) => (
                <button
                  key={pid}
                  type="button"
                  className={`export-preset-card ${prefs.activePreset === pid ? 'active' : ''}`}
                  onClick={() => handleApplyPreset(pid)}
                >
                  <span className="export-preset-card-title">{title}</span>
                  <span className="export-preset-card-sub">{sub}</span>
                </button>
              ))}
            </div>

            {/* Group 1: 格式与精度 */}
            <div className="export-group">
              <span className="export-group-title">格式与精度</span>
              <div className="segmented export-format-seg" role="group" aria-label="输出格式">
                {(
                  [
                    ['pdf', '矢量 PDF（推荐）', 'exportPdf'],
                    ['svg', '矢量 SVG', 'exportSvg'],
                    ['png', '位图 PNG', 'exportPng']
                  ] as const
                ).map(([fmt, lbl, icon]) => (
                  <button
                    key={fmt}
                    type="button"
                    className={`compact ${prefs.format === fmt ? 'active' : ''}`}
                    onClick={() => updatePrefs({ format: fmt as ExportFormat }, false)}
                  >
                    <UiIcon name={icon} size={13} />
                    <span>{lbl}</span>
                  </button>
                ))}
              </div>

              {(prefs.format === 'png' || prefs.format === 'pdf') && (
                <>
                  <div
                    className="export-sub-row"
                    title={
                      prefs.format === 'pdf'
                        ? '控制混合矢量 PDF 中语谱图与中文 / IPA 字形栅格缓存的分辨率'
                        : undefined
                    }
                  >
                    <span className="setting-label">
                      {prefs.format === 'png' ? '图像精度' : '输出精度'}
                    </span>
                    <div className="segmented" role="group">
                      <button
                        type="button"
                        className={`compact ${prefs.dpi === 300 ? 'active' : ''}`}
                        onClick={() => updatePrefs({ dpi: 300 })}
                      >
                        300 DPI 标准
                      </button>
                      <button
                        type="button"
                        className={`compact ${prefs.dpi === 600 ? 'active' : ''}`}
                        onClick={() => updatePrefs({ dpi: 600 })}
                      >
                        600 DPI 印刷
                      </button>
                    </div>
                  </div>
                  {prefs.format === 'pdf' && (
                    <p className="export-font-hint">
                      控制语谱图底图与中文 / IPA 字形栅格缓存分辨率
                    </p>
                  )}
                </>
              )}

              {prefs.format === 'pdf' && hasSpecBackdropActive && (
                <div className="export-sub-row">
                  <span className="setting-label">语谱图样式</span>
                  <div className="segmented" role="group">
                    {(
                      [
                        ['embed-defs', '常规语谱图'],
                        ['contour', '等值轮廓']
                      ] as const
                    ).map(([mode, lbl]) => {
                      const active =
                        mode === 'contour'
                          ? prefs.specMode === 'contour'
                          : prefs.specMode !== 'contour';
                      return (
                        <button
                          key={mode}
                          type="button"
                          className={`compact ${active ? 'active' : ''}`}
                          onClick={() => updatePrefs({ specMode: mode })}
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {prefs.format === 'svg' && hasSpecBackdropActive && (
                <div className="export-sub-row">
                  <span className="setting-label">语谱图封装</span>
                  <div className="segmented" role="group">
                    {(
                      [
                        ['embed-defs', '单文件内嵌'],
                        ['contour', '等值轮廓'],
                        ['external-zip', '图文分离 ZIP']
                      ] as const
                    ).map(([mode, lbl]) => (
                      <button
                        key={mode}
                        type="button"
                        className={`compact ${prefs.specMode === mode ? 'active' : ''}`}
                        onClick={() => updatePrefs({ specMode: mode })}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Group 2: 内容范围与栏宽 */}
            <div className="export-group">
              <span className="export-group-title">内容范围与栏宽</span>

              <div className="export-sub-row">
                <span className="setting-label">时间范围</span>
                <div className="segmented" role="group">
                  {hasSelectionRange && (
                    <button
                      type="button"
                      className={`compact ${prefs.rangeMode === 'selection' ? 'active' : ''}`}
                      onClick={() => updatePrefs({ rangeMode: 'selection' }, false)}
                    >
                      当前选区
                    </button>
                  )}
                  <button
                    type="button"
                    className={`compact ${prefs.rangeMode === 'view' ? 'active' : ''}`}
                    disabled={!viewDomain}
                    onClick={() => updatePrefs({ rangeMode: 'view' }, false)}
                  >
                    当前视窗
                  </button>
                  <button
                    type="button"
                    className={`compact ${prefs.rangeMode === 'all' ? 'active' : ''}`}
                    onClick={() => updatePrefs({ rangeMode: 'all' }, false)}
                  >
                    全部时段
                  </button>
                  <button
                    type="button"
                    className={`compact ${prefs.rangeMode === 'custom' ? 'active' : ''}`}
                    onClick={() => {
                      const sVal = prefs.customStart ?? tg.xmin;
                      const eVal = prefs.customEnd ?? tg.xmax;
                      updatePrefs(
                        {
                          rangeMode: 'custom',
                          customStart: sVal,
                          customEnd: eVal
                        },
                        false
                      );
                    }}
                  >
                    自定起止
                  </button>
                </div>
              </div>

              {prefs.rangeMode === 'custom' && (
                <div className="export-custom-range">
                  <ScrubNumberInput
                    variant="sidebar"
                    label="起 (秒)"
                    value={prefs.customStart ?? tg.xmin}
                    min={tg.xmin}
                    max={Math.max(tg.xmin, prefs.customEnd ?? tg.xmax)}
                    strictMax={(prefs.customEnd ?? tg.xmax) > tg.xmin + 1e-4}
                    stepSec={0.01}
                    fineStepSec={0.001}
                    coarseStepSec={0.1}
                    decimals={6}
                    formatValue={formatPraatDouble}
                    onCommit={(val) => updatePrefs({ customStart: val }, false)}
                  />
                  <ScrubNumberInput
                    variant="sidebar"
                    label="止 (秒)"
                    value={prefs.customEnd ?? tg.xmax}
                    min={Math.min(tg.xmax, prefs.customStart ?? tg.xmin)}
                    max={tg.xmax}
                    strictMin={tg.xmax > (prefs.customStart ?? tg.xmin) + 1e-4}
                    stepSec={0.01}
                    fineStepSec={0.001}
                    coarseStepSec={0.1}
                    decimals={6}
                    formatValue={formatPraatDouble}
                    onCommit={(val) => updatePrefs({ customEnd: val }, false)}
                  />
                </div>
              )}

              <label className="export-check">
                <input
                  type="checkbox"
                  checked={prefs.zeroRelativeTime}
                  onChange={(e) => updatePrefs({ zeroRelativeTime: e.target.checked }, false)}
                />
                <span>时间轴从 0.00 s 起算</span>
              </label>

              <div className="export-block-stack">
                <span className="setting-label">版面宽度</span>
                <div className="export-grid-2" role="group">
                  {(
                    [
                      ['single-col', '期刊单栏 (8.5 cm)', '单栏自动折行'],
                      ['full-col', '期刊通栏 (17 cm)', '通栏自动折行'],
                      ['window', '适应视窗', '沿用当前版面'],
                      ['single-line', '单行长卷', '连续展开不折行']
                    ] as const
                  ).map(([val, title, sub]) => (
                    <button
                      key={val}
                      type="button"
                      className={`compact ${prefs.widthPreset === val ? 'active' : ''}`}
                      onClick={() => updatePrefs({ widthPreset: val })}
                    >
                      <span>{title}</span>
                      <span className="export-btn-sub">{sub}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="export-block-stack">
                <span className="setting-label">包含标注层</span>
                <div className="export-tier-chips">
                  {tg.tiers.map((tier, idx) => {
                    const checked = selectedTiers.includes(idx);
                    return (
                      <button
                        key={`${tier.name}-${idx}`}
                        type="button"
                        className={`export-tier-chip ${checked ? 'active' : ''}`}
                        onClick={() => {
                          setSelectedTiers((prev) => {
                            if (prev.includes(idx)) {
                              if (prev.length <= 1) return prev;
                              return prev.filter((i) => i !== idx);
                            }
                            return [...prev, idx].sort((a, b) => a - b);
                          });
                        }}
                      >
                        <span className="chip-box" />
                        <span className="export-tier-chip-text">
                          {idx + 1}. {tier.name || '∅'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {hasAnyAcoustic && (
                <div className="export-block-stack">
                  <span className="setting-label">声学图层（可独立叠合）</span>
                  <div className="export-tier-chips">
                    <button
                      type="button"
                      className={`export-tier-chip ${hasAudioWave && prefs.showWaveform ? 'active' : ''}`}
                      disabled={!hasAudioWave}
                      onClick={() => updatePrefs({ showWaveform: !prefs.showWaveform })}
                    >
                      <span className="chip-box" />
                      <span>波形</span>
                    </button>
                    <button
                      type="button"
                      className={`export-tier-chip ${hasAnalysis && prefs.showSpectrogram ? 'active' : ''}`}
                      disabled={!hasAnalysis}
                      onClick={() => updatePrefs({ showSpectrogram: !prefs.showSpectrogram })}
                    >
                      <span className="chip-box" />
                      <span>语谱图</span>
                    </button>
                    <button
                      type="button"
                      className={`export-tier-chip ${hasAnalysis && prefs.showPitch ? 'active' : ''}`}
                      disabled={!hasAnalysis}
                      onClick={() => updatePrefs({ showPitch: !prefs.showPitch })}
                    >
                      <span className="chip-box" />
                      <span>基频 F0</span>
                    </button>
                    <button
                      type="button"
                      className={`export-tier-chip ${hasAnalysis && prefs.showFormants ? 'active' : ''}`}
                      disabled={!hasAnalysis}
                      onClick={() => updatePrefs({ showFormants: !prefs.showFormants })}
                    >
                      <span className="chip-box" />
                      <span>共振峰</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Group 3: 色彩模式 (Unified 3-in-1) */}
            <div className="export-group">
              <span className="export-group-title">色彩模式</span>
              <div className="export-sub-row">
                <div className="segmented" role="group" aria-label="色彩模式">
                  {(
                    [
                      ['color', '彩色原稿'],
                      ['bw-gray', '纯黑白灰阶'],
                      ['bw-pattern', '黑白 + 底纹']
                    ] as const
                  ).map(([mode, lbl]) => (
                    <button
                      key={mode}
                      type="button"
                      className={`compact ${prefs.colorMode === mode ? 'active' : ''}`}
                      onClick={() => updatePrefs({ colorMode: mode as ExportColorMode })}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <label className="export-check">
                  <input
                    type="checkbox"
                    checked={prefs.transparentBg}
                    onChange={(e) => updatePrefs({ transparentBg: e.target.checked })}
                  />
                  <span>透明背景</span>
                </label>
              </div>
            </div>

            {/* Group 4: 底部图例 (Unified 2-in-1) */}
            <div className="export-group">
              <div className="export-group-head">
                <span className="export-group-title">底部图例</span>
                <div className="segmented" role="group" aria-label="图例语言">
                  <button
                    type="button"
                    className={`compact ${prefs.legendLang === 'zh' ? 'active' : ''}`}
                    onClick={() => updatePrefs({ legendLang: 'zh' }, false)}
                  >
                    中
                  </button>
                  <button
                    type="button"
                    className={`compact ${prefs.legendLang === 'en' ? 'active' : ''}`}
                    onClick={() => updatePrefs({ legendLang: 'en' }, false)}
                  >
                    EN
                  </button>
                </div>
              </div>

              <div className="export-check-list">
                <label className="export-check">
                  <input
                    type="checkbox"
                    checked={prefs.showAcousticLegend && prefs.legendMode !== 'off'}
                    onChange={(e) => {
                      const on = e.target.checked;
                      updatePrefs({
                        showAcousticLegend: on,
                        legendMode: on
                          ? prefs.legendMode === 'off'
                            ? 'compact'
                            : prefs.legendMode
                          : 'off'
                      });
                    }}
                  />
                  <span>声学符号图例</span>
                </label>

                {styleLegendItems.length > 0 && (
                  <>
                    <div className="export-sub-row" style={{ minHeight: 'auto' }}>
                      <label className="export-check">
                        <input
                          type="checkbox"
                          checked={prefs.showStyleLegend}
                          onChange={(e) => updatePrefs({ showStyleLegend: e.target.checked })}
                        />
                        <span>标注色块图例</span>
                      </label>
                      <span className="export-btn-sub">{styleLegendItems.length} 项</span>
                    </div>

                    {prefs.showStyleLegend && (
                      <div className="export-legend-chips">
                        {styleLegendItems.map((item) => {
                          const canRename =
                            item.id.startsWith('swatch:') ||
                            item.id.startsWith('swatch-pt:') ||
                            item.id.startsWith('rule:');
                          const isEditing = editingLegendId === item.id;
                          return (
                            <div key={item.id} className="export-legend-chip">
                              <SwatchMiniPreview item={item} />
                              {isEditing ? (
                                <input
                                  type="text"
                                  className="export-legend-rename-input"
                                  value={editingLegendText}
                                  autoFocus
                                  maxLength={36}
                                  placeholder="输入图例名称"
                                  onChange={(e) => setEditingLegendText(e.target.value)}
                                  onBlur={() => commitLegendRename(item)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitLegendRename(item);
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      setEditingLegendId(null);
                                    }
                                  }}
                                />
                              ) : (
                                <>
                                  <span className="export-legend-chip-label" title={item.label}>
                                    {item.label}
                                  </span>
                                  {canRename && (
                                    <button
                                      type="button"
                                      className="export-legend-rename-btn"
                                      title="修改此图例项名称"
                                      onClick={() => {
                                        setEditingLegendId(item.id);
                                        setEditingLegendText(item.label);
                                      }}
                                    >
                                      改名
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Collapsed Drawer: 高级声学与排版微调 */}
            <div className="export-group" style={{ borderBottom: 'none', paddingBottom: 0 }}>
              <button
                type="button"
                className="export-adv-toggle"
                aria-expanded={advOpen}
                onClick={() => setAdvOpen((v) => !v)}
              >
                <span>{advOpen ? '▾ 高级声学与排版微调' : '▸ 高级声学与排版微调'}</span>
              </button>

              {advOpen && (
                <div className="export-adv-body">
                  {hasAnalysis && (
                    <div className="export-adv-subgroup">
                      <span className="export-adv-subtitle">声学标尺与滤波</span>

                      <div className="export-sub-row">
                        <span className="setting-label">F0 纵轴标度</span>
                        <div className="segmented" role="group">
                          {(
                            [
                              ['hz', 'Hz'],
                              ['log', '对数 Hz'],
                              ['semitone', '半音 st'],
                              ['t-value', '五度值 T']
                            ] as const
                          ).map(([val, lbl]) => (
                            <button
                              key={val}
                              type="button"
                              className={`compact ${prefs.f0ScaleMode === val ? 'active' : ''}`}
                              onClick={() => updatePrefs({ f0ScaleMode: val as ExportF0ScaleMode })}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="export-sub-row">
                        <span className="setting-label">共振峰带宽</span>
                        <div className="segmented" role="group">
                          {(
                            [
                              [0, '不限'],
                              [400, '400 Hz'],
                              [450, '450 Hz'],
                              [500, '500 Hz']
                            ] as const
                          ).map(([val, lbl]) => (
                            <button
                              key={val}
                              type="button"
                              className={`compact ${prefs.formantMaxBandwidthHz === val ? 'active' : ''}`}
                              onClick={() => updatePrefs({ formantMaxBandwidthHz: val })}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="export-sub-row">
                        <span className="setting-label">语谱动态范围</span>
                        <div className="segmented" role="group">
                          {(
                            [
                              [45, '45 dB'],
                              [52, '52 dB'],
                              [58, '58 dB']
                            ] as const
                          ).map(([val, lbl]) => (
                            <button
                              key={val}
                              type="button"
                              className={`compact ${prefs.specDynRange === val ? 'active' : ''}`}
                              onClick={() => updatePrefs({ specDynRange: val })}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      </div>

                      {prefs.format !== 'png' && prefs.specMode === 'contour' && (
                        <div className="export-sub-row">
                          <span className="setting-label">等值线层数</span>
                          <div className="segmented" role="group">
                            {(
                              [
                                [4, '4 层'],
                                [6, '6 层'],
                                [8, '8 层']
                              ] as const
                            ).map(([val, lbl]) => (
                              <button
                                key={val}
                                type="button"
                                className={`compact ${prefs.contourLevels === val ? 'active' : ''}`}
                                onClick={() => updatePrefs({ contourLevels: val })}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="export-adv-subgroup">
                    <span className="export-adv-subtitle">比例、刻度与留白</span>

                    <div className="export-sub-row">
                      <span className="setting-label">比例尺模式</span>
                      <div className="segmented" role="group">
                        {(
                          [
                            ['follow', '跟随界面'],
                            ['linear', '线性'],
                            ['mixed', '混合'],
                            ['adaptive', '自适应']
                          ] as const
                        ).map(([val, lbl]) => (
                          <button
                            key={val}
                            type="button"
                            className={`compact ${prefs.scaleMode === val ? 'active' : ''}`}
                            onClick={() => updatePrefs({ scaleMode: val })}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="export-sub-row">
                      <span className="setting-label">时间刻度</span>
                      <div className="segmented" role="group">
                        {(
                          [
                            ['2', '两位'],
                            ['3', '三位'],
                            ['full', '完整'],
                            ['none', '隐藏']
                          ] as const
                        ).map(([val, lbl]) => (
                          <button
                            key={val}
                            type="button"
                            className={`compact ${prefs.tickPrecision === val ? 'active' : ''}`}
                            onClick={() => updatePrefs({ tickPrecision: val })}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>

                    <label
                      className={`export-check ${
                        prefs.tickPrecision === 'full' || prefs.tickPrecision === 'none'
                          ? 'is-disabled'
                          : ''
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={prefs.tickPrecision === 'full' || prefs.tickPrecision === 'none'}
                        checked={prefs.tickFixedDecimals}
                        onChange={(e) => updatePrefs({ tickFixedDecimals: e.target.checked })}
                      />
                      <span>固定小数位补零（如 10.30）</span>
                    </label>

                    <div className="export-sub-row">
                      <span className="setting-label">留白紧凑度</span>
                      <div className="segmented" role="group">
                        {(
                          [
                            ['tight', '紧凑'],
                            ['standard', '适中'],
                            ['wide', '宽裕']
                          ] as const
                        ).map(([val, lbl]) => (
                          <button
                            key={val}
                            type="button"
                            className={`compact ${prefs.marginPreset === val ? 'active' : ''}`}
                            onClick={() => updatePrefs({ marginPreset: val })}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>

                    {prefs.showAcousticLegend && prefs.legendMode !== 'off' && (
                      <div className="export-sub-row">
                        <span className="setting-label">图例详略</span>
                        <div className="segmented" role="group">
                          <button
                            type="button"
                            className={`compact ${prefs.legendMode === 'compact' ? 'active' : ''}`}
                            onClick={() => updatePrefs({ legendMode: 'compact' })}
                          >
                            仅符号
                          </button>
                          <button
                            type="button"
                            className={`compact ${prefs.legendMode === 'full' ? 'active' : ''}`}
                            onClick={() => updatePrefs({ legendMode: 'full' })}
                          >
                            结构与符号
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="export-adv-subgroup">
                    <span className="export-adv-subtitle">字体、音标与标注净化</span>

                    <div className="export-sub-row">
                      <span className="setting-label">字体策略</span>
                      <div className="segmented" role="group">
                        <button
                          type="button"
                          className={`compact ${prefs.fontStrategy === 'ipa' ? 'active' : ''}`}
                          onClick={() => updatePrefs({ fontStrategy: 'ipa' })}
                        >
                          无衬线音标体
                        </button>
                        <button
                          type="button"
                          className={`compact ${prefs.fontStrategy === 'serif' ? 'active' : ''}`}
                          onClick={() => updatePrefs({ fontStrategy: 'serif' })}
                        >
                          学术衬线体
                        </button>
                      </div>
                    </div>

                    {prefs.format === 'svg' && (
                      <div className="export-sub-row">
                        <span className="setting-label">SVG 字体</span>
                        <div className="segmented" role="group">
                          <button
                            type="button"
                            className={`compact ${prefs.svgFontMode === 'embed' ? 'active' : ''}`}
                            onClick={() => updatePrefs({ svgFontMode: 'embed' }, false)}
                          >
                            内嵌子集（推荐）
                          </button>
                          <button
                            type="button"
                            className={`compact ${prefs.svgFontMode === 'compat' ? 'active' : ''}`}
                            onClick={() => updatePrefs({ svgFontMode: 'compat' }, false)}
                          >
                            排版软件兼容
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="export-sub-row">
                      <span className="setting-label">三字母音标</span>
                      <div className="segmented" role="group">
                        {(
                          [
                            ['ipa-only', '仅显音标'],
                            ['dual', '音标对照'],
                            ['raw-only', '仅显原码']
                          ] as const
                        ).map(([val, lbl]) => (
                          <button
                            key={val}
                            type="button"
                            className={`compact ${prefs.trigraphMode === val ? 'active' : ''}`}
                            onClick={() => updatePrefs({ trigraphMode: val })}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="export-check-list">
                      <label className="export-check">
                        <input
                          type="checkbox"
                          checked={prefs.showCaption}
                          onChange={(e) => updatePrefs({ showCaption: e.target.checked })}
                        />
                        <span>添加题注标题与起止时间</span>
                      </label>
                      <label className="export-check">
                        <input
                          type="checkbox"
                          checked={prefs.showLinearScaleBar}
                          onChange={(e) => updatePrefs({ showLinearScaleBar: e.target.checked })}
                        />
                        <span>线性模式附时间比例尺条</span>
                      </label>
                      <label className="export-check">
                        <input
                          type="checkbox"
                          checked={prefs.hideMetaSymbols}
                          onChange={(e) => updatePrefs({ hideMetaSymbols: e.target.checked })}
                        />
                        <span>隐藏空格与折行元符号</span>
                      </label>
                      <label className="export-check">
                        <input
                          type="checkbox"
                          checked={prefs.hideStretchCues}
                          onChange={(e) => updatePrefs({ hideStretchCues: e.target.checked })}
                        />
                        <span>隐藏自适应拉伸提示</span>
                      </label>
                      <label className="export-check">
                        <input
                          type="checkbox"
                          checked={prefs.hideScaleBadges}
                          onChange={(e) => updatePrefs({ hideScaleBadges: e.target.checked })}
                        />
                        <span>隐藏混合模式 1:1 层标</span>
                      </label>
                      {prefs.format === 'svg' && (
                        <>
                          <label className="export-check">
                            <input
                              type="checkbox"
                              checked={prefs.semanticGroups}
                              onChange={(e) => updatePrefs({ semanticGroups: e.target.checked })}
                            />
                            <span>按层语义编组（便于 AI / Inkscape 编辑）</span>
                          </label>
                          <label className="export-check">
                            <input
                              type="checkbox"
                              checked={embedProjectMetadata}
                              onChange={(e) => setEmbedProjectMetadata(e.target.checked)}
                            />
                            <span>在 SVG 中内嵌工程数据（拖回可还原编辑）</span>
                          </label>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="export-modal-foot">
          <span className="export-foot-note">
            {busyAction === 'download'
              ? '正在生成出版级成图…'
              : busyAction === 'copy'
                ? '正在渲染高清剪贴板图像…'
                : '导出偏好自动记住，不会改动当前编辑画布。'}
          </span>
          <div className="export-foot-actions">
            <button
              type="button"
              className={latexCopied ? 'is-copied' : ''}
              disabled={Boolean(busyAction)}
              title="复制可直接粘贴到论文的 LaTeX figure 代码"
              onClick={handleCopyLatex}
            >
              <UiIcon name={latexCopied ? 'check' : 'copy'} size={13} />
              <span>{latexCopied ? '已复制 LaTeX' : '复制 LaTeX'}</span>
            </button>
            <button
              type="button"
              disabled={Boolean(busyAction)}
              title="复制高清 PNG 图像到剪贴板"
              onClick={handleCopyImage}
            >
              <UiIcon name="copy" size={13} />
              <span>{busyAction === 'copy' ? '正在复制…' : '复制图片'}</span>
            </button>
            <button
              type="button"
              className="primary"
              disabled={Boolean(busyAction)}
              onClick={handleDownload}
            >
              <UiIcon name={primaryIcon} size={14} />
              <span>{primaryLabel}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
