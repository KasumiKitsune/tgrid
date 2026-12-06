import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { getPlatformBridge } from '../bridge/PlatformBridge';
import type { AudioAnalysisSummary, FormantPoint, PitchPoint } from '../bridge/types';
import { MONO_FONT_STACK } from '../layout/richText';
import type { F0RangeBounds } from '../utils/f0Range';
import { getElementRectScale } from '../utils/uiScale';

export interface MicroLoupeAnchor {
  centerT: number;
  anchorX: number;
  anchorTopY: number;
  anchorBottomY: number;
  snapLabel: string | null;
}

export interface AcousticMicroLoupeHandle {
  updateAnchor: (next: MicroLoupeAnchor | null) => void;
}

interface AcousticMicroLoupeProps {
  anchor: MicroLoupeAnchor | null;
  audioBuffer: AudioBuffer | null;
  audioOffset: number;
  analysis: AudioAnalysisSummary | null;
  showSpectrogram: boolean;
  maxFreq: number;
  cueMode?: 'auto' | 'pitch' | 'formant' | 'plain';
  f0RangeOverride?: F0RangeBounds | null;
  layoutWidth: number;
  stageRef: React.RefObject<HTMLElement | null>;
  sheetRef: React.RefObject<HTMLDivElement | null>;
}

const LOUPE_CSS_W = 260;
const WAVE_CSS_H = 44;
const BRIDGE_CSS_H = 9;
const SPEC_CSS_H = 82;
// 2x design coordinate grid (scaled dynamically to physical pixels via ctx.setTransform(dpr / 2, ...))
const LOUPE_W = 520;
const WAVE_H = 88;
const BRIDGE_H = 18;
const SPEC_H = 164;
const WAVE_HALF_WIN_SEC = 0.04; // ±40 ms (total 80 ms)
const SPEC_HALF_WIN_SEC = 0.15; // ±150 ms (total 300 ms)
const ZC_SNAP_WINDOW_SEC = 0.008; // ±8 ms zero-crossing snap radius (Spec §6.3)
const FOOT_H = 20;
const BORDER_H = 2;

function resolveSafeDpr(): number {
  if (typeof window === 'undefined') return 2;
  const raw = window.devicePixelRatio || 1;
  return Math.min(3, Math.max(1, Number.isFinite(raw) && raw > 0 ? raw : 1));
}

function getChannelArrays(buffer: AudioBuffer | null): Float32Array[] {
  if (!buffer || buffer.length === 0 || buffer.numberOfChannels <= 0) return [];
  const nCh = buffer.numberOfChannels;
  const out: Float32Array[] = [];
  for (let c = 0; c < nCh; c++) {
    out.push(buffer.getChannelData(c));
  }
  return out;
}

function readMonoSampleAt(channels: readonly Float32Array[], idx: number): number {
  const nCh = channels.length;
  if (nCh === 1) return channels[0][idx];
  if (nCh === 2) return 0.5 * (channels[0][idx] + channels[1][idx]);
  let sum = 0;
  for (let c = 0; c < nCh; c++) sum += channels[c][idx];
  return sum / nCh;
}

function lowerBoundByTime<T extends { t: number }>(arr: readonly T[], targetT: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid].t < targetT) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function findNearestFrame<T extends { t: number }>(
  arr: readonly T[],
  targetT: number,
  maxDistSec: number
): T | null {
  if (arr.length === 0) return null;
  const idx = lowerBoundByTime(arr, targetT);
  let best: T | null = null;
  let bestDist = maxDistSec;
  if (idx < arr.length) {
    const d = Math.abs(arr[idx].t - targetT);
    if (d <= bestDist) {
      bestDist = d;
      best = arr[idx];
    }
  }
  if (idx > 0) {
    const d = Math.abs(arr[idx - 1].t - targetT);
    if (d <= bestDist) {
      best = arr[idx - 1];
    }
  }
  return best;
}

function findNearestZeroCrossingInChannels(
  channels: readonly Float32Array[],
  sr: number,
  offset: number,
  centerT: number,
  maxWinSec: number
): number | null {
  if (channels.length === 0 || sr <= 0) return null;
  const len = channels[0].length;
  if (len < 2) return null;

  // Compute local peak across ±40 ms window to match drawCanvas noise-floor gate
  const peakStart = Math.max(0, Math.floor((centerT - WAVE_HALF_WIN_SEC - offset) * sr));
  const peakEnd = Math.min(len - 1, Math.ceil((centerT + WAVE_HALF_WIN_SEC - offset) * sr));
  let localPeak = 0.03;
  for (let i = peakStart; i <= peakEnd; i++) {
    const a = Math.abs(readMonoSampleAt(channels, i));
    if (a > localPeak) localPeak = a;
  }
  const zcNoiseFloor = Math.max(1.5e-4, localPeak * 0.018);

  const centerIdx = Math.round((centerT - offset) * sr);
  const maxRad = Math.max(2, Math.ceil(maxWinSec * sr));
  for (let d = 0; d <= maxRad; d++) {
    const offsets = d === 0 ? [0] : [-d, d];
    for (const off of offsets) {
      const i = centerIdx + off;
      if (i >= 0 && i + 1 < len) {
        const s0 = readMonoSampleAt(channels, i);
        const s1 = readMonoSampleAt(channels, i + 1);
        if ((s0 <= 0 && s1 > 0) || (s0 >= 0 && s1 < 0)) {
          if (Math.max(Math.abs(s0), Math.abs(s1)) < zcNoiseFloor) continue;
          const denom = Math.abs(s1 - s0);
          const frac = denom > 1e-12 ? Math.min(1, Math.max(0, Math.abs(s0) / denom)) : 0;
          const tZc = offset + (i + frac) / sr;
          if (Math.abs(tZc - centerT) <= maxWinSec) {
            return tZc;
          }
        }
      }
    }
  }
  return null;
}

export const AcousticMicroLoupe = forwardRef<AcousticMicroLoupeHandle, AcousticMicroLoupeProps>(
  function AcousticMicroLoupe(
    {
      anchor,
      audioBuffer,
      audioOffset,
      analysis,
      showSpectrogram,
      maxFreq,
      cueMode = 'auto',
      f0RangeOverride = null,
      layoutWidth,
      stageRef,
      sheetRef
    },
    ref
  ) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const timeSpanRef = useRef<HTMLSpanElement>(null);
  const tagSpanRef = useRef<HTMLSpanElement>(null);
  const specCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastSpecMetaRef = useRef<{
    sessionId: number;
    maxFreq: number;
    centerT: number;
    dpr: number;
  } | null>(null);
  const specInFlightRef = useRef(false);
  const pendingSpecRef = useRef<{
    centerT: number;
    sessionId: number;
    maxFreq: number;
    dpr: number;
  } | null>(null);
  const activeRunIdRef = useRef(0);
  const rafIdRef = useRef<number | null>(null);

  const [dpr, setDpr] = useState<number>(resolveSafeDpr);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let mql: MediaQueryList | null = null;
    const syncDpr = () => {
      const next = resolveSafeDpr();
      setDpr((prev) => (Math.abs(prev - next) > 1e-3 ? next : prev));
      watchDpr();
    };
    const watchDpr = () => {
      if (mql) {
        mql.removeEventListener?.('change', syncDpr);
      }
      if (typeof window.matchMedia === 'function') {
        mql = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
        mql.addEventListener?.('change', syncDpr);
      }
    };
    watchDpr();
    window.addEventListener('resize', syncDpr, { passive: true });
    return () => {
      window.removeEventListener('resize', syncDpr);
      if (mql) {
        mql.removeEventListener?.('change', syncDpr);
      }
    };
  }, []);

  const channelArrays = useMemo(() => getChannelArrays(audioBuffer), [audioBuffer]);

  const visible = Boolean(anchor && audioBuffer && audioBuffer.length > 0 && channelArrays.length > 0);
  const showSpec = Boolean(showSpectrogram && analysis);
  const totalCssH = WAVE_CSS_H + (showSpec ? BRIDGE_CSS_H + SPEC_CSS_H : 0);
  const physW = Math.max(1, Math.round(LOUPE_CSS_W * dpr));
  const physH = Math.max(1, Math.round(totalCssH * dpr));

  const lastPosRef = useRef<{ left: number; top: number }>({ left: 8, top: 8 });
  const boundsDirtyRef = useRef(true);
  const boundsCacheRef = useRef<{
    minLeft: number;
    maxLeft: number;
    visTop: number;
    visBottom: number;
  }>({
    minLeft: 8,
    maxLeft: 8,
    visTop: 0,
    visBottom: Number.POSITIVE_INFINITY
  });
  const prevVisibleRef = useRef(false);

  useEffect(() => {
    boundsDirtyRef.current = true;
  }, [layoutWidth, totalCssH, stageRef, sheetRef]);

  useEffect(() => {
    if (!visible) {
      prevVisibleRef.current = false;
      boundsDirtyRef.current = true;
      return;
    }
    const markDirty = () => {
      boundsDirtyRef.current = true;
    };
    const stageEl = stageRef.current;
    stageEl?.addEventListener('scroll', markDirty, { passive: true });
    window.addEventListener('resize', markDirty, { passive: true });
    return () => {
      stageEl?.removeEventListener('scroll', markDirty);
      window.removeEventListener('resize', markDirty);
    };
  }, [visible, stageRef]);

  const latestDrawRef = useRef<() => void>(() => {});

  const drawCanvas = useCallback(
    (curAnchor: MicroLoupeAnchor) => {
      const canvas = canvasRef.current;
      if (!canvas || !audioBuffer || audioBuffer.length === 0 || channelArrays.length === 0) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const W = LOUPE_W;
      const waveH = WAVE_H;
      const bridgeH = showSpec ? BRIDGE_H : 0;
      const specH = showSpec ? SPEC_H : 0;
      const specY = waveH + bridgeH;
      const H = specY + specH;
      const cx = W / 2;
      const scale2xToPhys = dpr / 2;
      const onePhysPx = 1 / scale2xToPhys;
      const alignHalfPhys = (v: number) =>
        (Math.floor(v * scale2xToPhys) + 0.5) / scale2xToPhys;

      if (canvas.width !== physW) canvas.width = physW;
      if (canvas.height !== physH) canvas.height = physH;

      ctx.save();
      ctx.setTransform(scale2xToPhys, 0, 0, scale2xToPhys, 0, 0);

      const centerT = curAnchor.centerT;
      const isSnapped = Boolean(curAnchor.snapLabel);
      const t0 = centerT - WAVE_HALF_WIN_SEC;
      const t1 = centerT + WAVE_HALF_WIN_SEC;
      const sr = audioBuffer.sampleRate;
      const len = channelArrays[0].length;
      const offset = audioOffset;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, W, H);

      // =======================================================================
      // 1. Upper section: ±40 ms high-resolution waveform + real zero-crossing teeth
      // =======================================================================
      ctx.fillStyle = '#FAF9F6';
      ctx.fillRect(0, 0, W, waveH);

      // Subtle ±20 ms vertical reference hairlines
      const xMinus20 = alignHalfPhys(W * 0.25);
      const xPlus20 = alignHalfPhys(W * 0.75);
      ctx.strokeStyle = '#EAE6DC';
      ctx.lineWidth = onePhysPx;
      ctx.beginPath();
      ctx.moveTo(xMinus20, 0);
      ctx.lineTo(xMinus20, waveH);
      ctx.moveTo(xPlus20, 0);
      ctx.lineTo(xPlus20, waveH);
      ctx.stroke();

      const midY = alignHalfPhys(waveH / 2);
      ctx.strokeStyle = '#CFCBC0';
      ctx.lineWidth = onePhysPx;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(W, midY);
      ctx.stroke();

      const exactStart = (t0 - offset) * sr;
      const exactEnd = (t1 - offset) * sr;
      const sStart = Math.floor(exactStart);
      const sEnd = Math.ceil(exactEnd);
      const totalSpan = Math.max(1e-6, exactEnd - exactStart);

      let localPeak = 0.03;
      const peakStart = Math.max(0, sStart);
      const peakEnd = Math.min(len - 1, sEnd);
      for (let i = peakStart; i <= peakEnd; i++) {
        const a = Math.abs(readMonoSampleAt(channelArrays, i));
        if (a > localPeak) localPeak = a;
      }

      // 1a. Real sub-sample zero-crossing short teeth on zero axis (Spec §6.4)
      // + nearest snap-ready zero crossing within ±8 ms
      const zcNoiseFloor = Math.max(1.5e-4, localPeak * 0.018);
      const zcScanStart = Math.max(0, sStart);
      const zcScanEnd = Math.min(len - 2, sEnd);
      let nearestZcX: number | null = null;
      let nearestZcDist = ZC_SNAP_WINDOW_SEC + 1e-6;
      const zcXs: number[] = [];

      let prevMonoSample =
        zcScanStart <= zcScanEnd ? readMonoSampleAt(channelArrays, zcScanStart) : 0;
      for (let i = zcScanStart; i <= zcScanEnd; i++) {
        const s0 = prevMonoSample;
        const s1 = readMonoSampleAt(channelArrays, i + 1);
        prevMonoSample = s1;
        if ((s0 <= 0 && s1 > 0) || (s0 >= 0 && s1 < 0)) {
          if (Math.max(Math.abs(s0), Math.abs(s1)) < zcNoiseFloor) continue;
          const denom = Math.abs(s1 - s0);
          const frac = denom > 1e-12 ? Math.abs(s0) / denom : 0;
          const samplePos = i + frac;
          const xZc = ((samplePos - exactStart) / totalSpan) * W;
          if (xZc >= 0 && xZc <= W) {
            zcXs.push(xZc);
            const tZc = offset + samplePos / sr;
            const dist = Math.abs(tZc - centerT);
            if (dist < nearestZcDist) {
              nearestZcDist = dist;
              nearestZcX = xZc;
            }
          }
        }
      }

      if (zcXs.length > 0) {
        ctx.save();
        ctx.strokeStyle = '#857F72';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        let lastDrawnX = -999;
        for (let k = 0; k < zcXs.length; k++) {
          const zx = zcXs[k];
          if (zx - lastDrawnX < 3.2 && (nearestZcX === null || Math.abs(zx - nearestZcX) > 0.5)) {
            continue;
          }
          ctx.moveTo(zx, midY - 5.5);
          ctx.lineTo(zx, midY + 5.5);
          lastDrawnX = zx;
        }
        ctx.stroke();
        ctx.restore();
      }

      // 1b. Sub-pixel exact sample-by-sample waveform, with device-pixel extrema-pair
      // fallback for ultrasonic 96/192 kHz recordings.
      const ampScale = waveH / 2 - 11;
      ctx.save();
      ctx.strokeStyle = '#141413';
      ctx.lineWidth = 1.55;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      if (totalSpan <= physW * 8) {
        let started = false;
        const iFrom = Math.max(0, sStart - 1);
        const iTo = Math.min(len - 1, sEnd + 1);
        for (let i = iFrom; i <= iTo; i++) {
          const x = ((i - exactStart) / totalSpan) * W;
          const y = midY - (readMonoSampleAt(channelArrays, i) / localPeak) * ampScale;
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
      } else {
        const samplesPerCol = totalSpan / physW;
        let started = false;
        for (let px = 0; px < physW; px++) {
          const c0 = Math.floor(exactStart + px * samplesPerCol);
          const c1 = Math.max(c0, Math.ceil(exactStart + (px + 1) * samplesPerCol));
          const i0 = Math.max(0, c0);
          const i1 = Math.min(len - 1, c1);
          if (i0 > i1 || c1 < 0 || c0 >= len) {
            started = false;
            continue;
          }
          const v0 = readMonoSampleAt(channelArrays, i0);
          let vMin = v0;
          let vMax = v0;
          let idxMin = i0;
          let idxMax = i0;
          for (let i = i0 + 1; i <= i1; i++) {
            const v = readMonoSampleAt(channelArrays, i);
            if (v < vMin) {
              vMin = v;
              idxMin = i;
            }
            if (v > vMax) {
              vMax = v;
              idxMax = i;
            }
          }
          const firstIdx = idxMin <= idxMax ? idxMin : idxMax;
          const secondIdx = idxMin <= idxMax ? idxMax : idxMin;
          const firstVal = idxMin <= idxMax ? vMin : vMax;
          const secondVal = idxMin <= idxMax ? vMax : vMin;
          const x1 = ((firstIdx - exactStart) / totalSpan) * W;
          const y1 = midY - (firstVal / localPeak) * ampScale;
          if (!started) {
            ctx.moveTo(x1, y1);
            started = true;
          } else {
            ctx.lineTo(x1, y1);
          }
          if (secondIdx !== firstIdx) {
            const x2 = ((secondIdx - exactStart) / totalSpan) * W;
            const y2 = midY - (secondVal / localPeak) * ampScale;
            ctx.lineTo(x2, y2);
          }
        }
      }
      ctx.stroke();
      ctx.restore();

      // 1c. Highlight nearest snap-ready zero crossing within ±8 ms
      if (nearestZcX !== null) {
        const lockedOnZc = nearestZcDist <= 0.0002 || curAnchor.snapLabel === '已吸附过零';
        ctx.save();
        if (lockedOnZc) {
          ctx.fillStyle = '#FEF3C7';
          ctx.strokeStyle = '#B45309';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(cx, midY, 4.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.strokeStyle = '#D97706';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(nearestZcX, midY - 8);
          ctx.lineTo(nearestZcX, midY + 8);
          ctx.stroke();
          ctx.fillStyle = '#FFFBEB';
          ctx.beginPath();
          ctx.arc(nearestZcX, midY, 3.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }

      // 1d. Clean backed ±20 ms micro-labels & ±40 ms corner scale pill
      ctx.save();
      ctx.font = `14px ${MONO_FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const [tx, lbl] of [
        [xMinus20, '-20ms'],
        [xPlus20, '+20ms']
      ] as const) {
        const tw = Math.ceil(ctx.measureText(lbl).width) + 8;
        ctx.fillStyle = 'rgba(250, 249, 246, 0.88)';
        ctx.fillRect(tx - tw / 2, 2, tw, 16);
        ctx.fillStyle = '#857F72';
        ctx.fillText(lbl, tx, 10.5);
      }
      ctx.restore();

      const drawScalePill = (label: string, topY: number) => {
        ctx.save();
        ctx.font = `16px ${MONO_FONT_STACK}`;
        const pillW = Math.ceil(ctx.measureText(label).width) + 12;
        const pillH = 22;
        const px = W - pillW - 6;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.fillRect(px, topY, pillW, pillH);
        ctx.strokeStyle = 'rgba(200, 196, 186, 0.65)';
        ctx.lineWidth = onePhysPx;
        ctx.strokeRect(
          alignHalfPhys(px),
          alignHalfPhys(topY),
          pillW - onePhysPx,
          pillH - onePhysPx
        );
        ctx.fillStyle = '#57534A';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, px + pillW / 2, topY + pillH / 2 + 0.5);
        ctx.restore();
      };
      drawScalePill('±40 ms', 5);

      // =======================================================================
      // 2. Dual-scale bridge strip + lower ±150 ms native HiDPI spectrogram
      //    + real-time F0 pitch & F1–F3 formant tracks
      // =======================================================================
      if (showSpec && analysis) {
        const focusHalfW = (WAVE_HALF_WIN_SEC / SPEC_HALF_WIN_SEC) * (W / 2);
        const boxL = cx - focusHalfW;
        const boxR = cx + focusHalfW;
        const specT0 = centerT - SPEC_HALF_WIN_SEC;
        const specSpanT = SPEC_HALF_WIN_SEC * 2;
        const specMidY = specY + specH * 0.5;

        // 2a. Connecting trapezoid bridge strip (waveH .. waveH + bridgeH)
        ctx.fillStyle = '#F6F4EE';
        ctx.fillRect(0, waveH, W, bridgeH);

        ctx.fillStyle = isSnapped ? 'rgba(180, 83, 9, 0.11)' : 'rgba(29, 78, 216, 0.09)';
        ctx.beginPath();
        ctx.moveTo(0, waveH);
        ctx.lineTo(W, waveH);
        ctx.lineTo(boxR, specY);
        ctx.lineTo(boxL, specY);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = isSnapped ? 'rgba(180, 83, 9, 0.62)' : 'rgba(29, 78, 216, 0.55)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(0, waveH);
        ctx.lineTo(boxL, specY);
        ctx.moveTo(W, waveH);
        ctx.lineTo(boxR, specY);
        ctx.stroke();

        // 2b. Lower spectrogram (±150 ms, native devicePixelRatio resolution)
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, specY, W, specH);

        const specCanvas = specCanvasRef.current;
        const meta = lastSpecMetaRef.current;
        const showPitchOverlay = cueMode === 'auto' || cueMode === 'pitch';
        const showFormantOverlay = cueMode === 'auto' || cueMode === 'formant';

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, specY, W, specH);
        ctx.clip();

        if (
          specCanvas &&
          meta &&
          meta.sessionId === analysis.sessionId &&
          meta.maxFreq === maxFreq
        ) {
          const shiftPx = ((meta.centerT - centerT) / specSpanT) * W;
          if (Math.abs(shiftPx) < W) {
            ctx.save();
            if (cueMode === 'pitch') ctx.globalAlpha = 0.56;
            ctx.imageSmoothingEnabled =
              Math.abs(shiftPx) >= 0.4 || Math.abs(meta.dpr - dpr) > 1e-3;
            ctx.drawImage(specCanvas, shiftPx, specY, W, specH);
            ctx.restore();
          }
        }

        // 2c. Subtle frequency & ±50/±100 ms ticks + left-margin kHz tags
        ctx.save();
        ctx.strokeStyle = 'rgba(87, 83, 74, 0.55)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (const dtMs of [-0.1, -0.05, 0.05, 0.1]) {
          const tx = cx + (dtMs / SPEC_HALF_WIN_SEC) * (W / 2);
          ctx.moveTo(tx, specY);
          ctx.lineTo(tx, specY + 5);
          ctx.moveTo(tx, specY + specH - 5);
          ctx.lineTo(tx, specY + specH);
        }
        for (let khz = 1; khz * 1000 < maxFreq; khz++) {
          const fy = specY + specH * (1 - (khz * 1000) / maxFreq);
          ctx.moveTo(0, fy);
          ctx.lineTo(khz % 2 === 0 ? 6 : 4, fy);
        }
        ctx.stroke();

        ctx.font = `14px ${MONO_FONT_STACK}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        for (const khz of [2, 4]) {
          if (khz * 1000 <= maxFreq * 0.92) {
            const fy = specY + specH * (1 - (khz * 1000) / maxFreq);
            const lbl = `${khz}k`;
            const lw = Math.ceil(ctx.measureText(lbl).width) + 6;
            ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
            ctx.fillRect(6, fy - 8, lw, 16);
            ctx.fillStyle = '#6E6A60';
            ctx.fillText(lbl, 9, fy + 0.5);
          }
        }
        ctx.restore();

        // 2d. Real-time F1–F3 formant track dots
        if (showFormantOverlay && analysis.formantTrack.length > 0 && maxFreq > 0) {
          const fmTrack: readonly FormantPoint[] = analysis.formantTrack;
          const idx0 = lowerBoundByTime(fmTrack, specT0 - 0.015);
          ctx.save();
          ctx.fillStyle = '#B91C1C';
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 1.6;
          for (let i = idx0; i < fmTrack.length; i++) {
            const frame = fmTrack[i];
            if (frame.t > centerT + SPEC_HALF_WIN_SEC + 0.015) break;
            const fx = ((frame.t - specT0) / specSpanT) * W;
            if (fx < 34 || fx > W + 4) continue;
            for (let k = 0; k < frame.freqs.length; k++) {
              const freq = frame.freqs[k];
              if (freq <= 0 || freq > maxFreq) continue;
              const fy = specY + specH * (1 - freq / maxFreq);
              if (Math.abs(fx - cx) < 8 && Math.abs(fy - specMidY) < 8) continue;
              ctx.beginPath();
              ctx.arc(fx, fy, 2.5, 0, Math.PI * 2);
              ctx.stroke();
              ctx.fill();
            }
          }
          ctx.restore();
        }

        // 2e. Real-time F0 pitch contour
        if (showPitchOverlay && analysis.pitchTrack.length > 0) {
          const pTrack: readonly PitchPoint[] = analysis.pitchTrack;
          const f0Floor = f0RangeOverride ? f0RangeOverride.floor : (analysis.f0Floor ?? 65);
          const f0Ceil = f0RangeOverride
            ? Math.max(f0Floor + 25, f0RangeOverride.ceil)
            : Math.max(f0Floor + 50, analysis.f0Ceil || 500);
          const idx0 = Math.max(0, lowerBoundByTime(pTrack, specT0 - 0.02) - 1);

          const runs: Array<Array<{ x: number; y: number }>> = [];
          let curRun: Array<{ x: number; y: number }> = [];
          let prevVoicedT = -999;

          for (let i = idx0; i < pTrack.length; i++) {
            const pt = pTrack[i];
            if (pt.t > centerT + SPEC_HALF_WIN_SEC + 0.02) break;
            if (pt.f0 === null || !Number.isFinite(pt.f0)) {
              if (curRun.length > 0) {
                runs.push(curRun);
                curRun = [];
              }
              continue;
            }
            if (curRun.length > 0 && pt.t - prevVoicedT > 0.018) {
              runs.push(curRun);
              curRun = [];
            }
            const px = ((pt.t - specT0) / specSpanT) * W;
            const clampedF0 = Math.max(f0Floor, Math.min(f0Ceil, pt.f0));
            const py =
              specY + specH - 12 - ((clampedF0 - f0Floor) / (f0Ceil - f0Floor)) * (specH - 24);
            curRun.push({ x: px, y: py });
            prevVoicedT = pt.t;
          }
          if (curRun.length > 0) runs.push(curRun);

          if (runs.length > 0) {
            ctx.save();
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';

            const strokeRuns = () => {
              ctx.beginPath();
              for (const run of runs) {
                if (run.length === 1) {
                  ctx.moveTo(run[0].x - 1.5, run[0].y);
                  ctx.lineTo(run[0].x + 1.5, run[0].y);
                } else {
                  ctx.moveTo(run[0].x, run[0].y);
                  for (let k = 1; k < run.length; k++) {
                    ctx.lineTo(run[k].x, run[k].y);
                  }
                }
              }
              ctx.stroke();
            };

            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = 5.2;
            strokeRuns();

            ctx.strokeStyle = cueMode === 'auto' ? 'rgba(29, 78, 216, 0.92)' : '#1D4ED8';
            ctx.lineWidth = 2.6;
            strokeRuns();
            ctx.restore();
          }
        }

        // 2f. Matching ±40 ms focus frame overlay inside the ±150 ms spectrogram
        ctx.fillStyle = isSnapped ? 'rgba(180, 83, 9, 0.05)' : 'rgba(29, 78, 216, 0.045)';
        ctx.fillRect(boxL, specY, boxR - boxL, specH);

        ctx.save();
        ctx.strokeStyle = isSnapped ? 'rgba(180, 83, 9, 0.65)' : 'rgba(29, 78, 216, 0.60)';
        ctx.lineWidth = 1.3;
        ctx.setLineDash([5, 3.5]);
        ctx.beginPath();
        ctx.moveTo(boxL, specY);
        ctx.lineTo(boxL, specY + specH);
        ctx.moveTo(boxR, specY);
        ctx.lineTo(boxR, specY + specH);
        ctx.stroke();
        ctx.restore();

        ctx.restore(); // end specRect clip

        // Crisp 1px dividers at wave/bridge and bridge/spec boundaries
        const waveLineY = alignHalfPhys(waveH);
        ctx.strokeStyle = '#C8C4BA';
        ctx.lineWidth = onePhysPx;
        ctx.beginPath();
        ctx.moveTo(0, waveLineY);
        ctx.lineTo(W, waveLineY);
        ctx.stroke();

        const specLineY = alignHalfPhys(specY);
        ctx.strokeStyle = '#141413';
        ctx.lineWidth = onePhysPx;
        ctx.beginPath();
        ctx.moveTo(0, specLineY);
        ctx.lineTo(W, specLineY);
        ctx.stroke();

        drawScalePill('±150 ms', specY + 6);
      }

      // =======================================================================
      // 3. Center crisp red (or amber when snapped) hollow reticle crosshair
      // =======================================================================
      const reticleColor = isSnapped ? '#B45309' : '#B91C1C';
      ctx.save();
      if (showSpec) {
        const specMidY = specY + specH * 0.5;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(cx, specY + 1);
        ctx.lineTo(cx, specMidY - 22);
        ctx.moveTo(cx, specMidY + 22);
        ctx.lineTo(cx, H);
        ctx.moveTo(cx - 13, specMidY);
        ctx.lineTo(cx - 5, specMidY);
        ctx.moveTo(cx + 5, specMidY);
        ctx.lineTo(cx + 13, specMidY);
        ctx.stroke();
      }

      ctx.strokeStyle = reticleColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (showSpec) {
        const specMidY = specY + specH * 0.5;
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, specMidY - 22);
        ctx.moveTo(cx, specMidY + 22);
        ctx.lineTo(cx, H);
        ctx.moveTo(cx - 12, specMidY);
        ctx.lineTo(cx - 5, specMidY);
        ctx.moveTo(cx + 5, specMidY);
        ctx.lineTo(cx + 12, specMidY);
      } else {
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, H);
      }
      ctx.stroke();
      ctx.restore();

      ctx.restore(); // end transform
    },
    [
      audioBuffer,
      channelArrays,
      audioOffset,
      showSpec,
      analysis,
      maxFreq,
      cueMode,
      f0RangeOverride,
      dpr,
      physW,
      physH
    ]
  );

  const anchorRef = useRef<MicroLoupeAnchor | null>(null);
  anchorRef.current = anchor;
  latestDrawRef.current = () => {
    if (anchorRef.current) drawCanvas(anchorRef.current);
  };

  const computeReadoutText = useCallback(
    (curAnchor: MicroLoupeAnchor | null): { snapLabel: string | null; text: string } => {
      const snapLabel = curAnchor?.snapLabel ?? null;
      if (!curAnchor || snapLabel) {
        return { snapLabel, text: snapLabel ?? '' };
      }
      const t = curAnchor.centerT;
      if (analysis && cueMode !== 'plain') {
        const pFrame = cueMode !== 'formant' ? findNearestFrame(analysis.pitchTrack, t, 0.009) : null;
        const voicedF0 =
          pFrame && pFrame.f0 !== null && Number.isFinite(pFrame.f0) ? Math.round(pFrame.f0) : null;
        const fmFrame =
          showSpec || cueMode === 'formant'
            ? findNearestFrame(analysis.formantTrack, t, 0.012)
            : null;
        const f1 =
          fmFrame &&
          fmFrame.freqs.length >= 1 &&
          Number.isFinite(fmFrame.freqs[0]) &&
          fmFrame.freqs[0] > 0
            ? Math.round(fmFrame.freqs[0])
            : null;
        const f2 =
          fmFrame &&
          fmFrame.freqs.length >= 2 &&
          Number.isFinite(fmFrame.freqs[1]) &&
          fmFrame.freqs[1] > 0
            ? Math.round(fmFrame.freqs[1])
            : null;

        if (cueMode === 'formant') {
          if (f1 !== null && f2 !== null) return { snapLabel: null, text: `F1 ${f1} · F2 ${f2} Hz` };
          if (f1 !== null) return { snapLabel: null, text: `F1 ${f1} Hz` };
        } else if (cueMode === 'pitch') {
          if (voicedF0 !== null) return { snapLabel: null, text: `F0 ${voicedF0} Hz` };
        } else {
          if (voicedF0 !== null && f1 !== null) return { snapLabel: null, text: `F0 ${voicedF0} · F1 ${f1} Hz` };
          if (voicedF0 !== null) return { snapLabel: null, text: `F0 ${voicedF0} Hz` };
          if (f1 !== null && f2 !== null) return { snapLabel: null, text: `F1 ${f1} · F2 ${f2} Hz` };
          if (f1 !== null) return { snapLabel: null, text: `F1 ${f1} Hz` };
        }
      }
      if (audioBuffer && channelArrays.length > 0 && channelArrays[0].length > 1) {
        const zcT = findNearestZeroCrossingInChannels(
          channelArrays,
          audioBuffer.sampleRate,
          audioOffset,
          t,
          ZC_SNAP_WINDOW_SEC
        );
        if (zcT !== null) {
          const dMs = (zcT - t) * 1000;
          const sign = dMs >= 0 ? '+' : '';
          return { snapLabel: null, text: `距过零 ${sign}${dMs.toFixed(1)} ms` };
        }
      }
      return { snapLabel: null, text: showSpec ? '波 ±40 / 谱 ±150 ms' : '波形 ±40 ms' };
    },
    [analysis, cueMode, showSpec, audioBuffer, channelArrays, audioOffset]
  );

  const positionAndSyncFooter = useCallback(
    (curAnchor: MicroLoupeAnchor) => {
      const loupeW = LOUPE_CSS_W + 2;
      const loupeH = totalCssH + FOOT_H + BORDER_H;

      if (!prevVisibleRef.current || boundsDirtyRef.current) {
        prevVisibleRef.current = true;
        boundsDirtyRef.current = false;

        let minLeft = 8;
        let maxLeft = Math.max(8, layoutWidth - loupeW - 8);
        let visTop = 0;
        let visBottom = Number.POSITIVE_INFINITY;

        const stageEl = stageRef.current;
        const sheetEl = sheetRef.current;
        if (stageEl && sheetEl) {
          const z = getElementRectScale(sheetEl);
          const stageRect = stageEl.getBoundingClientRect();
          const sheetRect = sheetEl.getBoundingClientRect();
          const visLeft = (stageRect.left - sheetRect.left) / z;
          const visRight = (stageRect.right - sheetRect.left) / z;
          visTop = (stageRect.top - sheetRect.top) / z;
          visBottom = (stageRect.bottom - sheetRect.top) / z;

          const clampedMin = Math.max(8, visLeft + 8);
          const clampedMax = Math.min(layoutWidth - loupeW - 8, visRight - loupeW - 8);
          if (clampedMin <= clampedMax) {
            minLeft = clampedMin;
            maxLeft = clampedMax;
          }
        }

        boundsCacheRef.current = { minLeft, maxLeft, visTop, visBottom };
      }

      const { minLeft, maxLeft, visTop, visBottom } = boundsCacheRef.current;
      const left = Math.round(Math.max(minLeft, Math.min(maxLeft, curAnchor.anchorX - loupeW / 2)));

      const belowTop = curAnchor.anchorBottomY + 10;
      let top: number;
      if (belowTop + loupeH <= visBottom - 8) {
        top = belowTop;
      } else {
        const aboveTop = curAnchor.anchorTopY - loupeH - 12;
        const minTop = Math.max(6, visTop + 6);
        top = aboveTop >= minTop ? aboveTop : Math.max(minTop, visBottom - loupeH - 8);
      }
      const roundedTop = Math.round(top);

      lastPosRef.current = { left, top: roundedTop };
      const rootEl = rootRef.current;
      if (rootEl) {
        rootEl.style.left = `${left}px`;
        rootEl.style.top = `${roundedTop}px`;
      }
      if (timeSpanRef.current) {
        timeSpanRef.current.textContent = `${curAnchor.centerT.toFixed(6)} s`;
      }
      if (tagSpanRef.current) {
        const r = computeReadoutText(curAnchor);
        tagSpanRef.current.textContent = r.text;
        tagSpanRef.current.className = `micro-loupe-tag ${r.snapLabel ? 'snapped' : ''}`;
      }
    },
    [totalCssH, layoutWidth, stageRef, sheetRef, computeReadoutText]
  );

  // Throttled / coalesced Rust spectrogram fetch (1 in-flight max, latest wins)
  const pumpSpectrogramFetch = useCallback(() => {
    if (specInFlightRef.current) return;
    const req = pendingSpecRef.current;
    if (!req) return;
    pendingSpecRef.current = null;

    const runId = activeRunIdRef.current;
    specInFlightRef.current = true;

    const bridge = getPlatformBridge();
    const t0 = req.centerT - SPEC_HALF_WIN_SEC;
    const t1 = req.centerT + SPEC_HALF_WIN_SEC;
    void bridge
      .renderSpectrogramRgba(
        req.sessionId,
        [{ x0: 0, x1: LOUPE_CSS_W, t0, t1, collapsed: false }],
        0,
        LOUPE_CSS_W,
        SPEC_CSS_H,
        req.maxFreq,
        req.dpr,
        52,
        'warm'
      )
      .then((res) => {
        if (runId !== activeRunIdRef.current || !anchorRef.current) return;
        if (res.width > 0 && res.height > 0 && res.rgba.length >= res.width * res.height * 4) {
          let off = specCanvasRef.current;
          if (!off) {
            off = document.createElement('canvas');
            specCanvasRef.current = off;
          }
          if (off.width !== res.width) off.width = res.width;
          if (off.height !== res.height) off.height = res.height;
          const octx = off.getContext('2d');
          if (octx) {
            const copy = new Uint8ClampedArray(res.width * res.height * 4);
            copy.set(res.rgba.subarray(0, res.width * res.height * 4));
            octx.putImageData(new ImageData(copy, res.width, res.height), 0, 0);
            lastSpecMetaRef.current = {
              sessionId: req.sessionId,
              maxFreq: req.maxFreq,
              centerT: req.centerT,
              dpr: req.dpr
            };
            latestDrawRef.current();
          }
        }
      })
      .catch(() => {
        // Ignore transient spectrogram errors during rapid dragging
      })
      .finally(() => {
        specInFlightRef.current = false;
        // Always pump any newly queued drag request even if activeRunIdRef incremented
        // across drag end -> new drag start while the previous fetch was in flight.
        if (pendingSpecRef.current && anchorRef.current) {
          if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = requestAnimationFrame(() => {
            rafIdRef.current = null;
            pumpSpectrogramFetch();
          });
        }
      });
  }, []);

  useEffect(() => {
    if (!visible || !anchor) {
      activeRunIdRef.current++;
      pendingSpecRef.current = null;
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      return;
    }

    drawCanvas(anchor);

    if (showSpec && analysis) {
      pendingSpecRef.current = {
        centerT: anchor.centerT,
        sessionId: analysis.sessionId,
        maxFreq,
        dpr
      };
      if (!specInFlightRef.current && rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(() => {
          rafIdRef.current = null;
          pumpSpectrogramFetch();
        });
      }
    }
  }, [visible, anchor, drawCanvas, showSpec, analysis, maxFreq, dpr, pumpSpectrogramFetch]);

  useEffect(() => {
    return () => {
      activeRunIdRef.current++;
      if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      updateAnchor(next: MicroLoupeAnchor | null) {
        anchorRef.current = next;
        const rootEl = rootRef.current;
        const hasBuf = Boolean(audioBuffer && audioBuffer.length > 0 && channelArrays.length > 0);
        if (!next || !hasBuf) {
          prevVisibleRef.current = false;
          boundsDirtyRef.current = true;
          activeRunIdRef.current++;
          pendingSpecRef.current = null;
          if (rafIdRef.current !== null) {
            cancelAnimationFrame(rafIdRef.current);
            rafIdRef.current = null;
          }
          if (rootEl) {
            rootEl.classList.remove('visible');
            rootEl.setAttribute('aria-hidden', 'true');
          }
          return;
        }
        if (rootEl) {
          rootEl.classList.add('visible');
          rootEl.setAttribute('aria-hidden', 'false');
        }
        positionAndSyncFooter(next);
        drawCanvas(next);
        if (showSpec && analysis) {
          pendingSpecRef.current = {
            centerT: next.centerT,
            sessionId: analysis.sessionId,
            maxFreq,
            dpr
          };
          if (!specInFlightRef.current && rafIdRef.current === null) {
            rafIdRef.current = requestAnimationFrame(() => {
              rafIdRef.current = null;
              pumpSpectrogramFetch();
            });
          }
        }
      }
    }),
    [audioBuffer, channelArrays, positionAndSyncFooter, drawCanvas, showSpec, analysis, maxFreq, dpr, pumpSpectrogramFetch]
  );

  useLayoutEffect(() => {
    if (!visible || !anchor) return;
    positionAndSyncFooter(anchor);
  }, [visible, anchor, positionAndSyncFooter]);

  const initialReadout = useMemo(() => computeReadoutText(anchor), [anchor, computeReadoutText]);

  return (
    <div
      ref={rootRef}
      className={`micro-loupe ${visible ? 'visible' : ''}`}
      style={{ left: lastPosRef.current.left, top: lastPosRef.current.top }}
      aria-hidden={!visible}
    >
      <canvas
        ref={canvasRef}
        width={physW}
        height={physH}
        style={{ width: `${LOUPE_CSS_W}px`, height: `${totalCssH}px` }}
      />
      <div className="micro-loupe-foot">
        <span ref={timeSpanRef} className="micro-loupe-time">
          {anchor ? `${anchor.centerT.toFixed(6)} s` : '0.000000 s'}
        </span>
        <span
          ref={tagSpanRef}
          className={`micro-loupe-tag ${initialReadout.snapLabel ? 'snapped' : ''}`}
        >
          {initialReadout.text}
        </span>
      </div>
    </div>
  );
});
