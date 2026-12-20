import React from 'react';
import { computeResizedWidth } from '../utils/a11yAnnouncements';
import { UiIcon } from './Icons';

export interface PanelResizerProps {
  /** Edge className such as 'sidebar-resizer' or 'corpus-resizer' */
  className: string;
  /** Which side of the viewport this panel sits on ('left' widens on ArrowRight; 'right' widens on ArrowLeft) */
  side: 'left' | 'right';
  width: number;
  minWidth: number;
  maxWidth: number;
  defaultWidth: number;
  step?: number;
  ariaLabel: string;
  panelName: string;
  title?: string;
  disabled?: boolean;
  onResize: (nextWidth: number) => void;
  onReset: () => void;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
}

export const PanelResizer: React.FC<PanelResizerProps> = ({
  className,
  side,
  width,
  minWidth,
  maxWidth,
  defaultWidth,
  step = 16,
  ariaLabel,
  panelName,
  title,
  disabled = false,
  onResize,
  onReset,
  onPointerDown
}) => {
  const safeMin = Math.min(minWidth, maxWidth);
  const safeMax = Math.max(minWidth, maxWidth);
  const clampedNow = Math.max(safeMin, Math.min(safeMax, Math.round(width)));

  const applyDelta = (delta: number) => {
    if (disabled) return;
    const next = computeResizedWidth({
      currentWidth: clampedNow,
      delta,
      minWidth: safeMin,
      maxWidth: safeMax
    });
    onResize(next);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const stepSize = e.shiftKey ? step * 2 : step;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      applyDelta(side === 'right' ? stepSize : -stepSize);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      applyDelta(side === 'left' ? stepSize : -stepSize);
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      onResize(safeMin);
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      onResize(safeMax);
    } else if (e.key === 'Enter' || e.key === '0') {
      e.preventDefault();
      e.stopPropagation();
      onReset();
    }
  };

  const stopDragPropagation = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
  };

  const stopDoubleClickPropagation = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
  };

  const atMin = clampedNow <= safeMin;
  const atMax = clampedNow >= safeMax;
  const isDefault = Math.abs(clampedNow - Math.round(defaultWidth)) <= 1;

  return (
    <div
      className={`${className} panel-resizer panel-resizer-${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuenow={clampedNow}
      aria-valuemin={safeMin}
      aria-valuemax={safeMax}
      tabIndex={disabled ? -1 : 0}
      title={title ?? '左右拖拽或按左右方向键调整宽度，双击或按回车恢复默认'}
      data-a11y-control="true"
      onPointerDown={onPointerDown}
      onDoubleClick={onReset}
      onKeyDown={handleKeyDown}
    >
      {!disabled && (
        <div
          className="panel-resizer-controls"
          role="group"
          aria-label={`${panelName}宽度调节按钮`}
        >
          <button
            type="button"
            className="panel-resizer-btn"
            data-a11y-control="true"
            disabled={atMin}
            title={`缩窄${panelName}`}
            aria-label={`缩窄${panelName}`}
            onPointerDown={stopDragPropagation}
            onDoubleClick={stopDoubleClickPropagation}
            onClick={(e) => {
              e.stopPropagation();
              applyDelta(-step);
            }}
          >
            <UiIcon name="stepper-minus" size={12} />
          </button>
          <button
            type="button"
            className="panel-resizer-btn"
            data-a11y-control="true"
            disabled={isDefault}
            title={`恢复${panelName}默认宽度`}
            aria-label={`恢复${panelName}默认宽度`}
            onPointerDown={stopDragPropagation}
            onDoubleClick={stopDoubleClickPropagation}
            onClick={(e) => {
              e.stopPropagation();
              onReset();
            }}
          >
            <UiIcon name="reset" size={12} />
          </button>
          <button
            type="button"
            className="panel-resizer-btn"
            data-a11y-control="true"
            disabled={atMax}
            title={`加宽${panelName}`}
            aria-label={`加宽${panelName}`}
            onPointerDown={stopDragPropagation}
            onDoubleClick={stopDoubleClickPropagation}
            onClick={(e) => {
              e.stopPropagation();
              applyDelta(step);
            }}
          >
            <UiIcon name="stepper-plus" size={12} />
          </button>
        </div>
      )}
    </div>
  );
};
