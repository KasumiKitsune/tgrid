import type { TextGrid } from '../bridge/types';
import type { EditorSelection } from '../render/renderScoreSvg';

export interface PlayRangeSpan {
  start: number;
  end: number;
}

export type InlineAriaTarget =
  | { kind: 'interval'; tierIndex: number; itemIndex: number }
  | { kind: 'point'; tierIndex: number; itemIndex: number }
  | { kind: 'tier-name'; tierIndex: number };

export function formatSelectionAnnouncement(
  tg: TextGrid,
  selection: EditorSelection
): string {
  if (!selection) {
    return '已取消选中';
  }
  if (selection.kind === 'interval') {
    const tier = tg.tiers[selection.tierIndex];
    const iv = tier?.intervals[selection.itemIndex];
    if (!tier || !iv) return '';
    const tierName = tier.name || `第 ${selection.tierIndex + 1} 层`;
    const textPart = iv.text.trim() ? `内容：${iv.text}` : '内容为空';
    return `第 ${selection.tierIndex + 1} 层「${tierName}」，第 ${selection.itemIndex + 1} 个区间，${iv.xmin.toFixed(3)} 至 ${iv.xmax.toFixed(3)} 秒，${textPart}`;
  }
  if (selection.kind === 'point') {
    const tier = tg.tiers[selection.tierIndex];
    const pt = tier?.points[selection.itemIndex];
    if (!tier || !pt) return '';
    const tierName = tier.name || `第 ${selection.tierIndex + 1} 层`;
    const markPart = pt.mark.trim() ? `内容：${pt.mark}` : '内容为空';
    return `第 ${selection.tierIndex + 1} 层「${tierName}」，第 ${selection.itemIndex + 1} 个标点，${pt.number.toFixed(3)} 秒，${markPart}`;
  }
  if (selection.kind === 'boundary') {
    const tier = tg.tiers[selection.tierIndex];
    const tierName = tier?.name || `第 ${selection.tierIndex + 1} 层`;
    return `第 ${selection.tierIndex + 1} 层「${tierName}」，边界 ${selection.time.toFixed(3)} 秒`;
  }
  if (selection.kind === 'spine') {
    return `跨层对齐边界，${selection.time.toFixed(3)} 秒`;
  }
  if (selection.kind === 'tier') {
    const tier = tg.tiers[selection.tierIndex];
    const tierName = tier?.name || `第 ${selection.tierIndex + 1} 层`;
    const kindLabel = tier?.kind === 'textTier' ? '标点层' : '区间层';
    return `已选中第 ${selection.tierIndex + 1} 层「${tierName}」（${kindLabel}）`;
  }
  return '';
}

export function formatPlayRangeAnnouncement(playRange: PlayRangeSpan | null): string {
  if (!playRange || playRange.end <= playRange.start) {
    return '已清除播放区间';
  }
  const dur = Math.max(0, playRange.end - playRange.start);
  return `已选播放区间，${playRange.start.toFixed(3)} 至 ${playRange.end.toFixed(3)} 秒，时长 ${dur.toFixed(3)} 秒`;
}

export function formatInlineEditorLabel(
  tg: TextGrid,
  target: InlineAriaTarget | null
): string {
  if (!target) return '原地文本编辑框';
  const tier = tg.tiers[target.tierIndex];
  const tierName = tier?.name || `第 ${target.tierIndex + 1} 层`;
  if (target.kind === 'interval') {
    const iv = tier?.intervals[target.itemIndex];
    const span = iv ? `（${iv.xmin.toFixed(3)} 至 ${iv.xmax.toFixed(3)} 秒）` : '';
    return `编辑第 ${target.tierIndex + 1} 层「${tierName}」第 ${target.itemIndex + 1} 个区间文本${span}`;
  }
  if (target.kind === 'point') {
    const pt = tier?.points[target.itemIndex];
    const at = pt ? `（${pt.number.toFixed(3)} 秒）` : '';
    return `编辑第 ${target.tierIndex + 1} 层「${tierName}」第 ${target.itemIndex + 1} 个标点文本${at}`;
  }
  return `编辑第 ${target.tierIndex + 1} 层「${tierName}」名称`;
}

export function computeResizedWidth(params: {
  currentWidth: number;
  delta: number;
  minWidth: number;
  maxWidth: number;
}): number {
  const minW = Math.min(params.minWidth, params.maxWidth);
  const maxW = Math.max(params.minWidth, params.maxWidth);
  const raw = Math.round(params.currentWidth + params.delta);
  return Math.max(minW, Math.min(maxW, raw));
}

export type FloatingDockTarget = 'top' | 'bottom' | 'reset';

export function computeFloatingDockPosition(params: {
  target: Exclude<FloatingDockTarget, 'reset'>;
  stageLeft: number;
  stageTop: number;
  stageWidth: number;
  stageHeight: number;
  barWidth: number;
  barHeight: number;
  edgePad?: number;
}): { left: number; top: number } {
  const edgePad = params.edgePad ?? 8;
  const minL = params.stageLeft + edgePad;
  const maxL = Math.max(minL, params.stageLeft + params.stageWidth - params.barWidth - edgePad);
  const centeredLeft = params.stageLeft + (params.stageWidth - params.barWidth) / 2;
  const left = Math.round(Math.max(minL, Math.min(maxL, centeredLeft)));

  const minT = params.stageTop + edgePad;
  const maxT = Math.max(minT, params.stageTop + params.stageHeight - params.barHeight - edgePad);
  const top = Math.round(params.target === 'top' ? minT : maxT);
  return { left, top };
}
