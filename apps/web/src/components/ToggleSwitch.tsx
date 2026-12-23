import React, { useId, useState } from 'react';

/**
 * Shared architectural toggle switch primitive.
 *
 * Usage guidelines (ToggleSwitch vs Checkbox):
 * - Use `ToggleSwitch` for immediate binary mode or feature switches that take
 *   effect directly in the workspace (e.g., display modes, auto-fit, pure visual mode).
 * - Use `Checkbox` for multi-item selection lists, batch/repair checklists, and
 *   export/print configuration options.
 */
export interface ToggleSwitchProps {
  label: React.ReactNode;
  help?: React.ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  title?: string;
  compact?: boolean;
  className?: string;
  ariaLabel?: string;
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  label,
  help,
  checked,
  onChange,
  disabled = false,
  title,
  compact = false,
  className,
  ariaLabel
}) => {
  const switchId = useId();
  const [pressed, setPressed] = useState(false);

  const rootClass = [
    'tg-switch',
    compact ? 'is-compact' : '',
    disabled ? 'is-disabled' : '',
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ');

  const labelEl = (
    <label className="tg-switch-label" htmlFor={switchId}>
      {label}
    </label>
  );

  return (
    <div className={rootClass} title={title}>
      {help ? (
        <div className="tg-switch-label-wrap">
          {labelEl}
          {help}
        </div>
      ) : (
        labelEl
      )}
      <span className="tg-switch-ctrl">
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          className={`tg-switch-in${pressed ? ' is-pressed' : ''}`}
          checked={checked}
          aria-checked={checked}
          aria-label={ariaLabel}
          disabled={disabled}
          onChange={(e) => {
            if (!disabled) onChange(e.target.checked);
          }}
          onKeyDown={(e) => {
            if ((e.code === 'Space' || e.key === ' ') && !disabled) {
              setPressed(true);
            }
          }}
          onKeyUp={(e) => {
            if (e.code === 'Space' || e.key === ' ') {
              setPressed(false);
            }
          }}
          onBlur={() => {
            if (pressed) setPressed(false);
          }}
        />
        <span className="tg-switch-track" aria-hidden="true">
          <span className="tg-switch-mark-i" />
          <span className="tg-switch-mark-o" />
          <span className="tg-switch-thumb" />
        </span>
      </span>
    </div>
  );
};
