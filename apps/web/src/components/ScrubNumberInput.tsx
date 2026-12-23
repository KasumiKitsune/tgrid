import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { isComposingEvent } from '../shortcuts/registry';

interface ScrubNumberInputBaseProps {
  id?: string;
  value: number;
  min?: number;
  max?: number;
  strictMin?: boolean;
  strictMax?: boolean;
  stepSec?: number;
  fineStepSec?: number;
  coarseStepSec?: number;
  decimals?: number;
  disabled?: boolean;
  variant?: 'floating' | 'sidebar';
  className?: string;
  title?: string;
  formatValue?: (val: number) => string;
  onScrubPreview?: (val: number) => void;
  onScrubEnd?: () => void;
  onCommit: (val: number) => boolean | void;
}

type ScrubNumberInputNamingProps =
  | { label: string; ariaLabel?: string; ariaLabelledBy?: string }
  | { label?: string; ariaLabel: string; ariaLabelledBy?: string }
  | { label?: string; ariaLabel?: string; ariaLabelledBy: string };

export type ScrubNumberInputProps = ScrubNumberInputBaseProps & ScrubNumberInputNamingProps;

const STRICT_EPS = 1e-4;
const DRAG_THRESHOLD_PX = 3;

function normalizeSafeStep(rawStep: number | undefined, fallback: number): number {
  return typeof rawStep === 'number' && Number.isFinite(rawStep) && rawStep > 0
    ? rawStep
    : fallback;
}

export const ScrubNumberInput: React.FC<ScrubNumberInputProps> = ({
  id,
  label,
  ariaLabel,
  ariaLabelledBy,
  value,
  min,
  max,
  strictMin = false,
  strictMax = false,
  stepSec = 0.001,
  fineStepSec = 0.0001,
  coarseStepSec = 0.01,
  decimals = 6,
  disabled = false,
  variant = 'floating',
  className,
  title,
  formatValue,
  onScrubPreview,
  onScrubEnd,
  onCommit
}) => {
  const generatedId = useId();
  const inputId = id && id.trim().length > 0 ? id : generatedId;
  const normalizedLabel = typeof label === 'string' ? label.trim() : '';
  const normalizedAriaLabel = typeof ariaLabel === 'string' ? ariaLabel.trim() : '';
  const normalizedAriaLabelledBy = typeof ariaLabelledBy === 'string' ? ariaLabelledBy.trim() : '';

  const inputRef = useRef<HTMLInputElement>(null);
  const focusedRef = useRef(false);
  const scrubbingRef = useRef(false);
  const suppressBlurCommitRef = useRef(false);
  const suppressNextLabelClickRef = useRef(false);
  const suppressLabelResetTimerRef = useRef<number | null>(null);
  const unmountedRef = useRef(false);
  const activeCleanupRef = useRef<((notifyAbort?: boolean) => void) | null>(null);

  useEffect(() => {
    if (
      import.meta.env?.DEV &&
      !normalizedLabel &&
      !normalizedAriaLabel &&
      !normalizedAriaLabelledBy
    ) {
      console.warn(
        '[ScrubNumberInput] Missing accessible name: provide a non-empty `label`, `ariaLabel`, or `ariaLabelledBy`.'
      );
    }
  }, [normalizedLabel, normalizedAriaLabel, normalizedAriaLabelledBy]);

  const safeDecimals =
    typeof decimals === 'number' && Number.isFinite(decimals)
      ? Math.max(0, Math.min(12, Math.trunc(decimals)))
      : 6;

  const clampAndRound = useCallback(
    (raw: number): number => {
      const safeRaw = Number.isFinite(raw) ? raw : Number.isFinite(value) ? value : 0;
      let lo =
        min !== undefined && Number.isFinite(min) ? (strictMin ? min + STRICT_EPS : min) : -Infinity;
      let hi =
        max !== undefined && Number.isFinite(max) ? (strictMax ? max - STRICT_EPS : max) : Infinity;

      if (lo > hi) {
        if (
          min !== undefined &&
          max !== undefined &&
          Number.isFinite(min) &&
          Number.isFinite(max)
        ) {
          const mid = (min + max) / 2;
          lo = mid;
          hi = mid;
        } else {
          lo = -Infinity;
          hi = Infinity;
        }
      }

      const clamped = Math.min(hi, Math.max(lo, safeRaw));
      if (!Number.isFinite(clamped)) return 0;

      const factor = Math.pow(10, safeDecimals);
      let rounded = Math.round(clamped * factor) / factor;
      if (rounded < lo) rounded = Math.min(hi, lo);
      if (rounded > hi) rounded = Math.max(lo, hi);
      rounded = Number(rounded.toFixed(safeDecimals));
      if (!Number.isFinite(rounded)) return 0;
      return Object.is(rounded, -0) ? 0 : rounded;
    },
    [min, max, strictMin, strictMax, safeDecimals, value]
  );

  const formatDisplay = useCallback(
    (v: number): string => {
      if (!Number.isFinite(v)) return '';
      if (formatValue) return formatValue(v);
      const clean = Number(v.toFixed(safeDecimals));
      if (!Number.isFinite(clean)) return '';
      return String(Object.is(clean, -0) ? 0 : clean);
    },
    [formatValue, safeDecimals]
  );

  const [draft, setDraft] = useState<string>(() => formatDisplay(value));
  const [isFocused, setIsFocused] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);

  // Keep local draft synchronized when idle (neither typing nor scrubbing)
  useEffect(() => {
    if (!focusedRef.current && !scrubbingRef.current) {
      setDraft(formatDisplay(value));
    }
  }, [value, formatDisplay]);

  // Abort active scrub cleanly if disabled becomes true mid-drag
  useEffect(() => {
    if (disabled && activeCleanupRef.current) {
      activeCleanupRef.current(true);
      activeCleanupRef.current = null;
    }
  }, [disabled]);

  // Ensure global listeners, pointer capture, cursor locks & preview state are cleaned up on unmount
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (suppressLabelResetTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(suppressLabelResetTimerRef.current);
        suppressLabelResetTimerRef.current = null;
      }
      activeCleanupRef.current?.(true);
      activeCleanupRef.current = null;
    };
  }, []);

  const commitDraftValue = useCallback(
    (text: string) => {
      const parsed = parseFloat(text.trim());
      if (!Number.isFinite(parsed)) {
        setDraft(formatDisplay(value));
        return;
      }
      const next = clampAndRound(parsed);
      if (!Number.isFinite(next)) {
        setDraft(formatDisplay(value));
        return;
      }
      if (Number.isFinite(value) && Math.abs(next - value) <= 1e-12) {
        setDraft(formatDisplay(value));
        return;
      }
      const res = onCommit(next);
      if (res === false) {
        setDraft(formatDisplay(value));
      } else {
        setDraft(formatDisplay(next));
      }
    },
    [clampAndRound, formatDisplay, onCommit, value]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (disabled || e.button !== 0) return;

      const targetEl = e.target as Node | null;
      const isInputTarget = Boolean(inputRef.current && targetEl === inputRef.current);

      // If input is already focused and the user clicks inside it, allow normal text cursor/selection.
      if (isInputTarget && focusedRef.current) {
        return;
      }

      e.preventDefault();
      suppressNextLabelClickRef.current = false;
      if (suppressLabelResetTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(suppressLabelResetTimerRef.current);
        suppressLabelResetTimerRef.current = null;
      }
      activeCleanupRef.current?.(true);

      const hostEl = e.currentTarget;
      const pointerId = e.pointerId;
      const startY = e.clientY;
      const startVal = Number.isFinite(value) ? value : 0;
      let latestVal = startVal;
      let enteredScrub = false;
      let settled = false;
      let prevBodyCursor = '';
      let prevBodyUserSelect = '';

      const restoreBodyStyles = () => {
        if (enteredScrub && typeof document !== 'undefined') {
          document.body.style.cursor = prevBodyCursor;
          document.body.style.userSelect = prevBodyUserSelect;
        }
      };

      const releaseCapture = () => {
        try {
          if (hostEl.hasPointerCapture?.(pointerId)) {
            hostEl.releasePointerCapture(pointerId);
          }
        } catch {
          // ignore
        }
      };

      const cleanup = (notifyAbort = false) => {
        if (settled) return;
        settled = true;
        const wasScrubbing = enteredScrub;
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('blur', onWindowBlur);
        window.removeEventListener('keydown', onKeyDown, true);
        hostEl.removeEventListener('lostpointercapture', onLostPointerCapture);
        releaseCapture();
        restoreBodyStyles();
        if (scrubbingRef.current) {
          scrubbingRef.current = false;
          if (!unmountedRef.current) {
            setIsScrubbing(false);
          }
        }
        activeCleanupRef.current = null;
        if (wasScrubbing) {
          suppressNextLabelClickRef.current = true;
          if (typeof window !== 'undefined') {
            if (suppressLabelResetTimerRef.current !== null) {
              window.clearTimeout(suppressLabelResetTimerRef.current);
            }
            suppressLabelResetTimerRef.current = window.setTimeout(() => {
              suppressNextLabelClickRef.current = false;
              suppressLabelResetTimerRef.current = null;
            }, 0);
          }
        }
        if (notifyAbort && wasScrubbing) {
          if (!unmountedRef.current) {
            setDraft(formatDisplay(startVal));
          }
          onScrubEnd?.();
        }
      };

      const onKeyDown = (ke: KeyboardEvent) => {
        if (ke.key !== 'Escape') return;
        if (!enteredScrub || settled) return;
        ke.preventDefault();
        ke.stopPropagation();
        ke.stopImmediatePropagation();
        cleanup(true);
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (settled || ev.pointerId !== pointerId) return;
        if (!Number.isFinite(ev.clientY)) return;
        const deltaY = ev.clientY - startY;
        if (!enteredScrub) {
          if (Math.abs(deltaY) < DRAG_THRESHOLD_PX) return;
          enteredScrub = true;
          scrubbingRef.current = true;
          suppressNextLabelClickRef.current = true;
          setIsScrubbing(true);
          if (focusedRef.current && inputRef.current) {
            suppressBlurCommitRef.current = true;
            inputRef.current.blur();
          }
          prevBodyCursor = document.body.style.cursor;
          prevBodyUserSelect = document.body.style.userSelect;
          document.body.style.cursor = 'ns-resize';
          document.body.style.userSelect = 'none';
          try {
            hostEl.setPointerCapture(pointerId);
          } catch {
            // ignore synthetic events without capture support
          }
        }

        const deltaPx = startY - ev.clientY; // drag up increases, drag down decreases
        const step = ev.shiftKey
          ? normalizeSafeStep(fineStepSec, 0.0001)
          : ev.ctrlKey || ev.metaKey
            ? normalizeSafeStep(coarseStepSec, 0.01)
            : normalizeSafeStep(stepSec, 0.001);
        const rawNext = startVal + Math.round(deltaPx / 2) * step;
        if (!Number.isFinite(rawNext)) return;
        const nextVal = clampAndRound(rawNext);
        if (Number.isFinite(nextVal) && Math.abs(nextVal - latestVal) > 1e-12) {
          latestVal = nextVal;
          setDraft(formatDisplay(nextVal));
          onScrubPreview?.(nextVal);
        }
      };

      const finishPointer = (isCancel: boolean) => {
        if (settled) return;
        const wasScrubbing = enteredScrub;
        cleanup(false);

        if (!wasScrubbing) {
          if (!isCancel && !unmountedRef.current && inputRef.current) {
            inputRef.current.focus();
            inputRef.current.select();
          }
          return;
        }

        onScrubEnd?.();
        if (isCancel || !Number.isFinite(latestVal)) {
          if (!unmountedRef.current) {
            setDraft(formatDisplay(startVal));
          }
          return;
        }

        if (Math.abs(latestVal - startVal) > 1e-9) {
          const res = onCommit(latestVal);
          if (!unmountedRef.current) {
            if (res === false) {
              setDraft(formatDisplay(startVal));
            } else {
              setDraft(formatDisplay(latestVal));
            }
          }
        } else if (!unmountedRef.current) {
          setDraft(formatDisplay(startVal));
        }
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        finishPointer(false);
      };
      const onPointerCancel = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        finishPointer(true);
      };
      const onLostPointerCapture = () => {
        if (enteredScrub && !settled) {
          finishPointer(true);
        }
      };
      const onWindowBlur = () => {
        if (!settled) {
          finishPointer(true);
        }
      };

      activeCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('blur', onWindowBlur);
      window.addEventListener('keydown', onKeyDown, true);
      hostEl.addEventListener('lostpointercapture', onLostPointerCapture);
    },
    [
      disabled,
      value,
      fineStepSec,
      coarseStepSec,
      stepSec,
      clampAndRound,
      formatDisplay,
      onScrubPreview,
      onScrubEnd,
      onCommit
    ]
  );

  const handleFocus = useCallback(() => {
    focusedRef.current = true;
    suppressBlurCommitRef.current = false;
    setIsFocused(true);
  }, []);

  const handleBlur = useCallback(() => {
    focusedRef.current = false;
    setIsFocused(false);
    if (suppressBlurCommitRef.current) {
      suppressBlurCommitRef.current = false;
      return;
    }
    commitDraftValue(draft);
  }, [commitDraftValue, draft]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (isComposingEvent(e)) return;

      if (e.key === 'Enter' || e.code === 'NumpadEnter') {
        e.preventDefault();
        e.stopPropagation();
        commitDraftValue(draft);
        suppressBlurCommitRef.current = true;
        inputRef.current?.blur();
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setDraft(formatDisplay(value));
        suppressBlurCommitRef.current = true;
        inputRef.current?.blur();
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        const parsed = parseFloat(draft.trim());
        const base = Number.isFinite(parsed)
          ? parsed
          : Number.isFinite(value)
            ? value
            : 0;
        const step = e.shiftKey
          ? normalizeSafeStep(fineStepSec, 0.0001)
          : e.ctrlKey || e.metaKey
            ? normalizeSafeStep(coarseStepSec, 0.01)
            : normalizeSafeStep(stepSec, 0.001);
        const dir = e.key === 'ArrowUp' ? 1 : -1;
        const next = clampAndRound(base + dir * step);
        if (!Number.isFinite(next)) return;
        const res = onCommit(next);
        if (res === false) {
          setDraft(formatDisplay(value));
        } else {
          setDraft(formatDisplay(next));
        }
      }
    },
    [
      commitDraftValue,
      draft,
      formatDisplay,
      value,
      fineStepSec,
      coarseStepSec,
      stepSec,
      clampAndRound,
      onCommit
    ]
  );

  const handleLabelClick = useCallback((e: React.MouseEvent<HTMLLabelElement>) => {
    if (suppressNextLabelClickRef.current) {
      suppressNextLabelClickRef.current = false;
      if (suppressLabelResetTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(suppressLabelResetTimerRef.current);
        suppressLabelResetTimerRef.current = null;
      }
      e.preventDefault();
    }
  }, []);

  const defaultTitle =
    title ?? '上下拖拽微调数值（Shift 超精 / Ctrl 粗调），单击输入精确值';

  const rootClasses = [
    'scrub-field',
    `variant-${variant}`,
    isScrubbing ? 'is-scrubbing' : '',
    isFocused ? 'is-focused' : '',
    disabled ? 'is-disabled' : '',
    className || ''
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={rootClasses} title={defaultTitle} onPointerDown={handlePointerDown}>
      {normalizedLabel ? (
        <label htmlFor={inputId} className="scrub-label" onClick={handleLabelClick}>
          {label}
        </label>
      ) : null}
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        inputMode="decimal"
        className="scrub-input"
        aria-label={normalizedAriaLabel || undefined}
        aria-labelledby={normalizedAriaLabelledBy || undefined}
        value={draft}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => setDraft(e.target.value)}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
      />
    </div>
  );
};
