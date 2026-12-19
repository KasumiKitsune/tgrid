import React, { forwardRef } from 'react';

export interface RangeSliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  density?: 'standard' | 'compact';
  tone?: 'ink' | 'blue' | 'teal';
  disabled?: boolean;
  ariaLabel?: string;
  ariaValueText?: string;
  title?: string;
  id?: string;
  className?: string;
  style?: React.CSSProperties;
  /** Optional explicit progress percentage (0-100); defaults to linear (value - min) / (max - min) * 100. */
  progressPct?: number;
}

export const RangeSlider = forwardRef<HTMLInputElement, RangeSliderProps>(
  (
    {
      value,
      min,
      max,
      step = 1,
      onChange,
      density = 'standard',
      tone = 'blue',
      disabled = false,
      ariaLabel,
      ariaValueText,
      title,
      id,
      className,
      style,
      progressPct
    },
    ref
  ) => {
    const rawPct =
      progressPct !== undefined && Number.isFinite(progressPct)
        ? progressPct
        : max > min && Number.isFinite(value)
          ? ((value - min) / (max - min)) * 100
          : 0;
    const clampedPct = Math.max(0, Math.min(100, rawPct));

    const classes = [
      'tg-range',
      density === 'compact' ? 'is-compact' : '',
      `tone-${tone}`,
      className ?? ''
    ]
      .filter(Boolean)
      .join(' ');

    const mergedStyle = {
      ...style,
      '--tg-range-pct': `${clampedPct.toFixed(2)}%`
    } as React.CSSProperties;

    return (
      <input
        ref={ref}
        id={id}
        type="range"
        className={classes}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-valuetext={ariaValueText}
        title={title}
        style={mergedStyle}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    );
  }
);

RangeSlider.displayName = 'RangeSlider';
