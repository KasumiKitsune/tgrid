import React from 'react';

/**
 * Shared architectural square checkbox primitive.
 *
 * Usage guidelines (Checkbox vs ToggleSwitch):
 * - Use `Checkbox` for multi-item selection lists, batch/repair checklists, and
 *   export/print configuration options.
 * - Use `ToggleSwitch` for immediate binary mode or feature switches that take
 *   effect directly on the canvas or workspace.
 */
export interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: React.ReactNode;
  disabled?: boolean;
  ariaLabel?: string;
  title?: string;
  className?: string;
  inputClassName?: string;
  tone?: 'ink' | 'blue';
  stopPropagation?: boolean;
  onLabelClick?: React.MouseEventHandler<HTMLLabelElement>;
  id?: string;
}

export const Checkbox: React.FC<CheckboxProps> = ({
  checked,
  onChange,
  label,
  disabled = false,
  ariaLabel,
  title,
  className,
  inputClassName,
  tone = 'ink',
  stopPropagation = false,
  onLabelClick,
  id
}) => {
  const inputClasses = [
    'tg-checkbox-input',
    tone === 'blue' ? 'tone-blue' : '',
    inputClassName ?? '',
    label === undefined ? className ?? '' : ''
  ]
    .filter(Boolean)
    .join(' ');

  const inputEl = (
    <input
      id={id}
      type="checkbox"
      className={inputClasses}
      checked={checked}
      disabled={disabled}
      aria-label={ariaLabel}
      title={label === undefined ? title : undefined}
      onClick={stopPropagation ? (e) => e.stopPropagation() : undefined}
      onChange={(e) => {
        if (!disabled) onChange(e.target.checked);
      }}
    />
  );

  if (label === undefined) {
    return inputEl;
  }

  const labelClasses = [
    'tg-checkbox',
    disabled ? 'is-disabled' : '',
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <label className={labelClasses} title={title} onClick={onLabelClick}>
      {inputEl}
      <span className="tg-checkbox-label">{label}</span>
    </label>
  );
};
