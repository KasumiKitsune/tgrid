import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { createPortal } from 'react-dom';
import { isComposingEvent } from '../shortcuts/registry';
import {
  bindFloatingOverlay,
  getOverlayPortalContainer,
  type FloatingOverlayPosition,
  type Placement
} from '../utils/floatingPosition';
import { ChevronIcon } from './Icons';

export interface CustomSelectOption<T extends string = string> {
  value: T;
  label: string;
  meta?: string;
  disabled?: boolean;
  title?: string;
}

export interface CustomSelectProps<T extends string = string> {
  value: T;
  options: ReadonlyArray<CustomSelectOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  size?: 'default' | 'compact';
  align?: 'left' | 'right';
  placement?: Placement;
  minWidthFloor?: number;
  ariaLabel?: string;
  title?: string;
  className?: string;
  menuClassName?: string;
  maxMenuHeight?: number;
}

const VIEWPORT_MARGIN = 8;
const MENU_GAP = 4;

export function CustomSelect<T extends string = string>({
  value,
  options,
  onChange,
  placeholder = '请选择',
  disabled = false,
  size = 'default',
  align = 'left',
  placement,
  minWidthFloor = 120,
  ariaLabel,
  title,
  className,
  menuClassName,
  maxMenuHeight = 240
}: CustomSelectProps<T>): React.ReactElement {
  const baseId = useId();
  const labelId = `${baseId}-label`;
  const valueId = `${baseId}-value`;
  const listboxId = `${baseId}-listbox`;
  const getOptionId = (idx: number) => `${baseId}-opt-${idx}`;

  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  openRef.current = open;
  const [focusedIndex, setFocusedIndex] = useState<number>(-1);
  const [pos, setPos] = useState<FloatingOverlayPosition | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  optionRefs.current.length = options.length;

  const selectedIndex = useMemo(
    () => options.findIndex((opt) => opt.value === value),
    [options, value]
  );
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const findNextEnabledIndex = useCallback(
    (start: number, delta: 1 | -1): number => {
      const len = options.length;
      if (len === 0) return -1;
      for (let step = 0; step < len; step++) {
        const idx = (start + delta * step + len) % len;
        if (!options[idx]?.disabled) return idx;
      }
      return -1;
    },
    [options]
  );

  const findEdgeEnabledIndex = useCallback(
    (fromEnd: boolean): number => {
      const len = options.length;
      if (len === 0) return -1;
      if (!fromEnd) {
        for (let i = 0; i < len; i++) {
          if (!options[i]?.disabled) return i;
        }
      } else {
        for (let i = len - 1; i >= 0; i--) {
          if (!options[i]?.disabled) return i;
        }
      }
      return -1;
    },
    [options]
  );

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const btn = triggerRef.current;
    const menu = menuRef.current;
    if (!btn || !menu) return;

    const safeMaxMenuH =
      typeof maxMenuHeight === 'number' && Number.isFinite(maxMenuHeight) && maxMenuHeight >= 72
        ? maxMenuHeight
        : 240;

    return bindFloatingOverlay(btn, menu, setPos, {
      placement: placement ?? (align === 'right' ? 'bottom-end' : 'bottom-start'),
      offsetPx: MENU_GAP,
      padding: VIEWPORT_MARGIN,
      matchReferenceWidth: true,
      minWidthFloor,
      maxWidthCap: 260,
      maxHeightCap: safeMaxMenuH,
      minHeightFloor: 72,
      shiftCrossAxis: false
    });
  }, [open, align, placement, minWidthFloor, maxMenuHeight, options.length, size]);

  const isPositioned = pos !== null;

  useEffect(() => {
    if (!open || !isPositioned) return;
    if (focusedIndex >= 0) {
      optionRefs.current[focusedIndex]?.scrollIntoView({ block: 'nearest' });
    }
  }, [open, isPositioned, focusedIndex]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  // Register Escape capture listener on mount so open dropdown menus inside modals
  // cleanly dismiss without closing the enclosing modal.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!openRef.current) return;
      if (isComposingEvent(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, []);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [open]);

  const openMenu = useCallback(
    (initialIdx?: number) => {
      if (disabled || options.length === 0) return;
      const start =
        initialIdx !== undefined && initialIdx >= 0 && !options[initialIdx]?.disabled
          ? initialIdx
          : selectedIndex >= 0 && !options[selectedIndex]?.disabled
            ? selectedIndex
            : findEdgeEnabledIndex(false);
      setFocusedIndex(start);
      setOpen(true);
    },
    [disabled, findEdgeEnabledIndex, options, selectedIndex]
  );

  const selectIndex = useCallback(
    (idx: number) => {
      const opt = options[idx];
      if (!opt || opt.disabled) return;
      if (opt.value !== value) {
        onChange(opt.value);
      }
      setOpen(false);
      triggerRef.current?.focus();
    },
    [onChange, options, value]
  );

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || isComposingEvent(e)) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      if (!open) {
        openMenu();
      } else {
        const next = findNextEnabledIndex(focusedIndex < 0 ? 0 : focusedIndex + 1, 1);
        if (next >= 0) setFocusedIndex(next);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (!open) {
        openMenu();
      } else {
        const prev = findNextEnabledIndex(
          focusedIndex < 0 ? options.length - 1 : focusedIndex - 1,
          -1
        );
        if (prev >= 0) setFocusedIndex(prev);
      }
      return;
    }

    if (e.key === 'Home' && open) {
      e.preventDefault();
      e.stopPropagation();
      const first = findEdgeEnabledIndex(false);
      if (first >= 0) setFocusedIndex(first);
      return;
    }

    if (e.key === 'End' && open) {
      e.preventDefault();
      e.stopPropagation();
      const last = findEdgeEnabledIndex(true);
      if (last >= 0) setFocusedIndex(last);
      return;
    }

    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (!open) {
        openMenu();
      } else if (focusedIndex >= 0) {
        selectIndex(focusedIndex);
      } else {
        setOpen(false);
      }
      return;
    }

    if (e.key === 'Tab' && open) {
      setOpen(false);
    }
  };

  const triggerClasses = [
    'tg-select-trigger',
    size === 'compact' ? 'is-compact' : '',
    open ? 'is-open' : '',
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ');

  const menuClasses = [
    'tg-select-menu',
    size === 'compact' ? 'is-compact' : '',
    pos?.placement.startsWith('top') ? 'is-up' : '',
    menuClassName ?? ''
  ]
    .filter(Boolean)
    .join(' ');

  const activeOptionId =
    open && focusedIndex >= 0 && focusedIndex < options.length
      ? getOptionId(focusedIndex)
      : undefined;

  const menuNode =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            className={menuClasses}
            role="listbox"
            aria-label={ariaLabel}
            style={{
              left: pos ? pos.x : 0,
              top: pos ? pos.y : 0,
              minWidth: pos?.minWidth ?? minWidthFloor,
              maxWidth: pos?.maxWidth ?? 260,
              maxHeight: pos?.maxHeight ?? maxMenuHeight,
              visibility: pos ? 'visible' : 'hidden'
            }}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isFocused = idx === focusedIndex;
              return (
                <button
                  key={`${opt.value}-${idx}`}
                  id={getOptionId(idx)}
                  ref={(el) => {
                    optionRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  disabled={opt.disabled}
                  aria-selected={isSelected}
                  title={opt.title ?? opt.label}
                  className={`tg-select-option${isSelected ? ' selected' : ''}${
                    isFocused ? ' is-focused' : ''
                  }`}
                  onMouseEnter={() => {
                    if (!opt.disabled) setFocusedIndex(idx);
                  }}
                  onMouseDown={(e) => {
                    // Keep focus behavior crisp without blur flicker before click
                    e.preventDefault();
                  }}
                  onClick={() => selectIndex(idx)}
                >
                  <span className="tg-select-option-label">{opt.label}</span>
                  {opt.meta && <span className="tg-select-option-meta">{opt.meta}</span>}
                </button>
              );
            })}
          </div>,
          getOverlayPortalContainer(triggerRef.current)
        )
      : null;

  const displayLabel = selectedOption?.label ?? placeholder;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClasses}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={activeOptionId}
        aria-labelledby={ariaLabel ? `${labelId} ${valueId}` : undefined}
        title={title ?? selectedOption?.title ?? displayLabel}
        onClick={() => {
          if (open) {
            setOpen(false);
          } else {
            openMenu();
          }
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        {ariaLabel && (
          <span id={labelId} className="sr-only">
            {ariaLabel}
          </span>
        )}
        <span
          id={valueId}
          className={`tg-select-value${!selectedOption ? ' is-placeholder' : ''}`}
        >
          {displayLabel}
        </span>
        <ChevronIcon />
      </button>
      {menuNode}
    </>
  );
}
