import { useLayoutEffect, useRef } from 'react';
import type React from 'react';

export interface UseInertCollapseOptions<T extends HTMLElement = HTMLElement> {
  /** Whether the collapsible region is currently open/visible. */
  open: boolean;
  /** Optional external ref to share with the collapsible container element. */
  ref?: React.RefObject<T | null>;
  /**
   * Optional resolver returning the element (e.g., rail toggle button) that should
   * receive keyboard focus when the region collapses while focus is inside it.
   */
  getReturnFocusTarget?: () => HTMLElement | null;
  /**
   * Whether to include `aria-hidden={!open}` in `collapseProps` (defaults to `true`).
   * Set to `false` inside live regions (such as `Toast`) so assistive technologies
   * continue announcing updates reliably.
   */
  setAriaHidden?: boolean;
}

export interface InertCollapseProps {
  inert: boolean;
  'aria-hidden'?: boolean;
}

export interface UseInertCollapseResult<T extends HTMLElement = HTMLElement> {
  ref: React.RefObject<T | null>;
  collapseProps: InertCollapseProps;
  collapseClassName: string;
}

/**
 * Shared accessibility hook for collapsible panes and transient overlays that remain
 * mounted during CSS collapse animations.
 *
 * - Applies native HTML `inert` (and optional `aria-hidden`) while collapsed so hidden
 *   descendants leave both the sequential tab order and accessibility tree immediately.
 * - Detects when `open` transitions from `true` to `false` while `document.activeElement`
 *   is inside the container, cleanly blurring the hidden descendant and returning focus
 *   to the associated toggle control when available.
 */
export function useInertCollapse<T extends HTMLElement = HTMLElement>(
  options: UseInertCollapseOptions<T>
): UseInertCollapseResult<T> {
  const { open, ref: externalRef, getReturnFocusTarget, setAriaHidden = true } = options;
  const internalRef = useRef<T | null>(null);
  const paneRef = externalRef ?? internalRef;

  const prevOpenRef = useRef(open);
  const returnFocusTargetRef = useRef(getReturnFocusTarget);
  returnFocusTargetRef.current = getReturnFocusTarget;

  // Capture whether focus is inside the pane *before* React commits `inert={true}`,
  // because browsers may synchronously blur active descendants when `inert` is applied.
  const activeWasInsideBeforeCommit = useRef(false);
  if (prevOpenRef.current && !open && typeof document !== 'undefined') {
    const el = paneRef.current;
    const activeEl = document.activeElement;
    activeWasInsideBeforeCommit.current = Boolean(el && activeEl && el.contains(activeEl));
  } else if (open) {
    activeWasInsideBeforeCommit.current = false;
  }

  useLayoutEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (!wasOpen || open || typeof document === 'undefined') {
      return;
    }

    const el = paneRef.current;
    const activeEl = document.activeElement as HTMLElement | null;
    const stillInside = Boolean(el && activeEl && el.contains(activeEl));

    if (stillInside || activeWasInsideBeforeCommit.current) {
      activeWasInsideBeforeCommit.current = false;
      if (stillInside && activeEl && typeof activeEl.blur === 'function') {
        activeEl.blur();
      }
      const target = returnFocusTargetRef.current?.();
      if (target && target.isConnected && typeof target.focus === 'function') {
        target.focus();
      }
    }
  }, [open, paneRef]);

  const collapseProps: InertCollapseProps = setAriaHidden
    ? { inert: !open, 'aria-hidden': !open }
    : { inert: !open };

  const collapseClassName = open
    ? 'collapsible-pane is-open'
    : 'collapsible-pane is-collapsed';

  return {
    ref: paneRef,
    collapseProps,
    collapseClassName
  };
}
