import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState
} from 'react';
import { isComposingEvent } from '../shortcuts/registry';

export interface NumberFieldHandle {
  cancel: () => void;
  focus: () => void;
  blur: () => void;
}

export interface NumberFieldProps {
  value: number;
  onCommit: (val: number) => boolean | void;
  /** Optional live update callback invoked when user types a valid finite number. */
  onChangeValue?: (val: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Clamp parsed value to [min, max] before invoking onCommit (default: true). */
  clampOnCommit?: boolean;
  /** Custom value formatter (e.g. formatPraatDouble). */
  formatValue?: (val: number) => string;
  disabled?: boolean;
  ariaLabel?: string;
  title?: string;
  className?: string;
  id?: string;
  placeholder?: string;
}

export const NumberField = forwardRef<NumberFieldHandle, NumberFieldProps>(
  (
    {
      value,
      onCommit,
      onChangeValue,
      min,
      max,
      step,
      clampOnCommit = true,
      formatValue,
      disabled = false,
      ariaLabel,
      title,
      className,
      id,
      placeholder
    },
    ref
  ) => {
    const inputRef = useRef<HTMLInputElement>(null);
    const focusedRef = useRef(false);
    const suppressBlurCommitRef = useRef(false);

    const formatDisplay = useCallback(
      (v: number): string => {
        if (!Number.isFinite(v)) return '';
        if (formatValue) return formatValue(v);
        return String(Object.is(v, -0) ? 0 : v);
      },
      [formatValue]
    );

    const clampValue = useCallback(
      (raw: number): number => {
        let next = raw;
        if (min !== undefined && Number.isFinite(min)) {
          next = Math.max(min, next);
        }
        if (max !== undefined && Number.isFinite(max)) {
          next = Math.min(max, next);
        }
        return Object.is(next, -0) ? 0 : next;
      },
      [min, max]
    );

    const [draft, setDraft] = useState<string>(() => formatDisplay(value));

    useEffect(() => {
      if (!focusedRef.current) {
        setDraft(formatDisplay(value));
      }
    }, [value, formatDisplay]);

    const cancel = useCallback(() => {
      suppressBlurCommitRef.current = true;
      setDraft(formatDisplay(value));
      inputRef.current?.blur();
    }, [formatDisplay, value]);

    useImperativeHandle(
      ref,
      () => ({
        cancel,
        focus: () => inputRef.current?.focus(),
        blur: () => inputRef.current?.blur()
      }),
      [cancel]
    );

    const commitDraft = useCallback(
      (text: string) => {
        const parsed = parseFloat(text.trim());
        if (!Number.isFinite(parsed)) {
          setDraft(formatDisplay(value));
          return;
        }
        const next = clampOnCommit ? clampValue(parsed) : parsed;
        const res = onCommit(next);
        if (res === false) {
          setDraft(formatDisplay(value));
        } else {
          setDraft(formatDisplay(next));
        }
      },
      [clampOnCommit, clampValue, formatDisplay, onCommit, value]
    );

    const handleFocus = useCallback(() => {
      focusedRef.current = true;
      suppressBlurCommitRef.current = false;
    }, []);

    const handleBlur = useCallback(() => {
      focusedRef.current = false;
      if (suppressBlurCommitRef.current) {
        suppressBlurCommitRef.current = false;
        return;
      }
      commitDraft(draft);
    }, [commitDraft, draft]);

    const handleChange = useCallback(
      (e: React.ChangeEvent<HTMLInputElement>) => {
        const nextText = e.target.value;
        setDraft(nextText);
        if (onChangeValue) {
          const trimmed = nextText.trim();
          if (trimmed !== '' && trimmed !== '-' && trimmed !== '.' && trimmed !== '-.') {
            const parsed = Number(trimmed);
            if (Number.isFinite(parsed)) {
              onChangeValue(clampOnCommit ? clampValue(parsed) : parsed);
            }
          }
        }
      },
      [clampOnCommit, clampValue, onChangeValue]
    );

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (isComposingEvent(e)) return;

        if (e.key === 'Enter' || e.code === 'NumpadEnter') {
          e.preventDefault();
          e.stopPropagation();
          commitDraft(draft);
          suppressBlurCommitRef.current = true;
          inputRef.current?.blur();
          return;
        }

        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          cancel();
          return;
        }

        if (
          (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
          typeof step === 'number' &&
          Number.isFinite(step) &&
          step > 0
        ) {
          e.preventDefault();
          e.stopPropagation();
          const parsed = parseFloat(draft.trim());
          const base = Number.isFinite(parsed)
            ? parsed
            : Number.isFinite(value)
              ? value
              : 0;
          const dir = e.key === 'ArrowUp' ? 1 : -1;
          const rawNext = base + dir * step;
          const next = clampValue(Number(rawNext.toPrecision(12)));
          const res = onCommit(next);
          if (res === false) {
            setDraft(formatDisplay(value));
          } else {
            setDraft(formatDisplay(next));
          }
        }
      },
      [cancel, clampValue, commitDraft, draft, formatDisplay, onCommit, step, value]
    );

    const classes = ['tg-number-field', className ?? ''].filter(Boolean).join(' ');

    return (
      <input
        ref={inputRef}
        id={id}
        type="text"
        inputMode="decimal"
        className={classes}
        value={draft}
        disabled={disabled}
        aria-label={ariaLabel}
        title={title}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={handleChange}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
      />
    );
  }
);

NumberField.displayName = 'NumberField';
