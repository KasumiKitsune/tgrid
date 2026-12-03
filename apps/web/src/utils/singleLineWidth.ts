export const SINGLE_LINE_WIDTH_MIN_PX = 280;
export const SINGLE_LINE_WIDTH_MAX_PX = 18000;
export const SINGLE_LINE_SLIDER_STEPS = 1000;

export const SINGLE_LINE_RATIO_STOPS = [
  0.25,
  0.35,
  0.5,
  0.65,
  0.8,
  0.9,
  1.0,
  1.25,
  1.5,
  2.0,
  2.5,
  3.0,
  4.0,
  5.0,
  6.5,
  8.0,
  10.0,
  12.5,
  16.0
] as const;

export interface SingleLineRatioBounds {
  availW: number;
  minRatio: number;
  maxRatio: number;
}

export interface SingleLineWidthControlState extends SingleLineRatioBounds {
  renderedW: number;
  effectiveW: number;
  ratio: number;
  pct: number;
  sliderPos: number;
  sliderProgressPct: number;
  baseTickPct: number;
  isSingleMode: boolean;
  isCustom: boolean;
  hitElasticFloor: boolean;
  minusDisabled: boolean;
  plusDisabled: boolean;
}

/** Clamp a single-line target width in pixels to T·Grid's supported layout bounds. */
export function clampSingleLineTargetWidth(widthPx: number): number {
  if (!Number.isFinite(widthPx)) return 1120;
  return Math.max(
    SINGLE_LINE_WIDTH_MIN_PX,
    Math.min(SINGLE_LINE_WIDTH_MAX_PX, Math.round(widthPx))
  );
}

/** Compute viewport-relative ratio bounds matching `[280px, 18000px]`. */
export function getSingleLineRatioBounds(stageAvailableWidth: number): SingleLineRatioBounds {
  const availW = Math.max(
    260,
    Number.isFinite(stageAvailableWidth) ? Math.round(stageAvailableWidth) : 1120
  );
  const minRatio = Math.max(0.25, Math.min(0.95, SINGLE_LINE_WIDTH_MIN_PX / availW));
  const maxRatio = Math.max(4, Math.min(16, SINGLE_LINE_WIDTH_MAX_PX / availW));
  return { availW, minRatio, maxRatio };
}

/** Map a viewport-relative width ratio onto the logarithmic slider range `[0, 1000]`. */
export function ratioToSliderPos(ratio: number, minRatio: number, maxRatio: number): number {
  if (!(maxRatio > minRatio)) return 0;
  const clamped = Math.max(minRatio, Math.min(maxRatio, Number.isFinite(ratio) ? ratio : 1));
  const t = Math.log(clamped / minRatio) / Math.log(maxRatio / minRatio);
  return Math.max(0, Math.min(SINGLE_LINE_SLIDER_STEPS, Math.round(t * SINGLE_LINE_SLIDER_STEPS)));
}

/** Map a logarithmic slider position `[0, 1000]` back to a clean ratio with a 100% detent. */
export function sliderPosToRatio(pos: number, minRatio: number, maxRatio: number): number {
  if (!(maxRatio > minRatio)) return minRatio;
  const clampedPos = Math.max(0, Math.min(SINGLE_LINE_SLIDER_STEPS, Number.isFinite(pos) ? pos : 0));
  const t = clampedPos / SINGLE_LINE_SLIDER_STEPS;
  const raw = minRatio * Math.pow(maxRatio / minRatio, t);
  if (Math.abs(raw - 1) <= 0.025) return 1;
  const rounded = Math.round(raw * 100) / 100;
  return Math.max(minRatio, Math.min(maxRatio, rounded));
}

/** Step cleanly to the next or previous ergonomic single-line width preset ratio. */
export function stepSingleLineRatio(
  currentRatio: number,
  dir: -1 | 1,
  minRatio: number,
  maxRatio: number
): number {
  const cur = Math.max(minRatio, Math.min(maxRatio, Number.isFinite(currentRatio) ? currentRatio : 1));
  if (dir > 0) {
    const minNext = Math.max(cur * 1.08, cur + 0.04);
    if (cur < 0.975 && minNext > 1 && minNext < 1.15 && 1 <= maxRatio) {
      return 1;
    }
    for (const stop of SINGLE_LINE_RATIO_STOPS) {
      if (stop < minRatio - 1e-6 || stop > maxRatio + 1e-6) continue;
      if (stop >= minNext) return stop;
    }
    return maxRatio;
  }

  const maxPrev = Math.min(cur / 1.08, cur - 0.04);
  if (cur > 1.025 && maxPrev < 1 && maxPrev > 0.87 && 1 >= minRatio) {
    return 1;
  }
  for (let i = SINGLE_LINE_RATIO_STOPS.length - 1; i >= 0; i--) {
    const stop = SINGLE_LINE_RATIO_STOPS[i];
    if (stop < minRatio - 1e-6 || stop > maxRatio + 1e-6) continue;
    if (stop <= maxPrev) return stop;
  }
  return minRatio;
}

/** Derive consistent Ribbon control state from editor layout and wrap settings. */
export function resolveSingleLineWidthState(params: {
  wrapMode: 'auto' | 'single';
  targetWidth: number;
  widthAutoFit: boolean;
  stageAvailableWidth: number;
  layoutWidth?: number | null;
}): SingleLineWidthControlState {
  const { wrapMode, targetWidth, widthAutoFit, stageAvailableWidth, layoutWidth } = params;
  const { availW, minRatio, maxRatio } = getSingleLineRatioBounds(stageAvailableWidth);
  const renderedW = layoutWidth && layoutWidth > 0 ? Math.round(layoutWidth) : availW;
  const isSingleMode = wrapMode === 'single';

  const hitElasticFloor = isSingleMode && !widthAutoFit && targetWidth < renderedW - 2;
  const effectiveW = !isSingleMode
    ? availW
    : widthAutoFit || hitElasticFloor
      ? renderedW
      : Math.max(targetWidth, renderedW);
  const ratio = effectiveW / availW;
  const pct = Math.round(ratio * 100);
  const sliderPos = ratioToSliderPos(ratio, minRatio, maxRatio);
  const sliderProgressPct = (sliderPos / SINGLE_LINE_SLIDER_STEPS) * 100;
  const baseTickPct = (ratioToSliderPos(1, minRatio, maxRatio) / SINGLE_LINE_SLIDER_STEPS) * 100;

  return {
    availW,
    minRatio,
    maxRatio,
    renderedW,
    effectiveW,
    ratio,
    pct,
    sliderPos,
    sliderProgressPct,
    baseTickPct,
    isSingleMode,
    isCustom: isSingleMode && !widthAutoFit,
    hitElasticFloor,
    minusDisabled:
      isSingleMode &&
      (hitElasticFloor || (!widthAutoFit && targetWidth <= SINGLE_LINE_WIDTH_MIN_PX)),
    plusDisabled: isSingleMode && !widthAutoFit && effectiveW >= SINGLE_LINE_WIDTH_MAX_PX
  };
}
