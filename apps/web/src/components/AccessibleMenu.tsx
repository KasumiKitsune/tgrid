import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react';
import { createPortal } from 'react-dom';
import { isComposingEvent } from '../shortcuts/registry';
import {
  bindFloatingOverlay,
  createVirtualPointReference,
  getOverlayPortalContainer,
  type FloatingOverlayOptions,
  type FloatingOverlayPosition,
  type ReferenceElement
} from '../utils/floatingPosition';

export interface AccessibleMenuAnchorPoint {
  clientX: number;
  clientY: number;
}

export interface AccessibleMenuProps {
  open: boolean;
  onClose: () => void;
  anchorEl?: ReferenceElement | null;
  anchorPoint?: AccessibleMenuAnchorPoint | null;
  portalTarget?: Element | null;
  restoreFocusTo?: HTMLElement | null;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  id?: string;
  className?: string;
  floatingOptions?: FloatingOverlayOptions;
  autoFocusFirstItem?: boolean;
  onContextMenu?: React.MouseEventHandler<HTMLDivElement>;
  children: React.ReactNode;
}

export interface AccessibleMenuItemProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  role?: 'menuitem' | 'menuitemcheckbox' | 'menuitemradio';
}

export interface AccessibleMenuSeparatorProps
  extends React.HTMLAttributes<HTMLDivElement> {}

const MENU_ITEM_SELECTOR =
  '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';

function getEnabledMenuItems(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)).filter(
    (el) =>
      !el.hasAttribute('disabled') &&
      el.getAttribute('aria-disabled') !== 'true' &&
      el.tabIndex !== undefined
  );
}

function syncRovingTabIndex(items: HTMLElement[], activeEl: HTMLElement | null): void {
  items.forEach((item, idx) => {
    const isTarget = activeEl ? item === activeEl : idx === 0;
    item.tabIndex = isTarget ? 0 : -1;
  });
}

export const AccessibleMenuItem = React.forwardRef<
  HTMLButtonElement,
  AccessibleMenuItemProps
>(function AccessibleMenuItem(
  { role = 'menuitem', type = 'button', tabIndex = -1, ...rest },
  ref
) {
  return <button ref={ref} type={type} role={role} tabIndex={tabIndex} {...rest} />;
});

export const AccessibleMenuSeparator: React.FC<AccessibleMenuSeparatorProps> = ({
  className = 'menu-divider',
  ...rest
}) => <div role="separator" className={className} {...rest} />;

export const AccessibleMenu: React.FC<AccessibleMenuProps> = ({
  open,
  onClose,
  anchorEl = null,
  anchorPoint = null,
  portalTarget = null,
  restoreFocusTo = null,
  ariaLabel,
  ariaLabelledBy,
  id,
  className,
  floatingOptions,
  autoFocusFirstItem = true,
  onContextMenu,
  children
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<FloatingOverlayPosition | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const anchorElRef = useRef(anchorEl);
  anchorElRef.current = anchorEl;
  const restoreFocusToRef = useRef(restoreFocusTo);
  restoreFocusToRef.current = restoreFocusTo;
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const hasAutoFocusedRef = useRef(false);

  const restoreFocus = useCallback(() => {
    const explicit = restoreFocusToRef.current;
    const anchor = anchorElRef.current instanceof HTMLElement ? anchorElRef.current : null;
    const prev = previousFocusRef.current;
    const target =
      (explicit && explicit.isConnected ? explicit : null) ??
      (anchor && anchor.isConnected ? anchor : null) ??
      (prev && prev.isConnected ? prev : null);
    if (target) {
      target.focus();
    }
  }, []);

  // Capture previously focused element when transitioning closed -> open
  useLayoutEffect(() => {
    if (open) {
      hasAutoFocusedRef.current = false;
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
        previousFocusRef.current = document.activeElement;
      } else {
        previousFocusRef.current = null;
      }
    } else {
      hasAutoFocusedRef.current = false;
      setPos(null);
    }
  }, [open]);

  // Bind zoom-aware floating position via bindFloatingOverlay
  const placement = floatingOptions?.placement ?? 'bottom-start';
  const offsetPx = floatingOptions?.offsetPx ?? 4;
  const crossAxisOffsetPx = floatingOptions?.crossAxisOffsetPx ?? 0;
  const padding = floatingOptions?.padding ?? 8;
  const matchReferenceWidth = floatingOptions?.matchReferenceWidth ?? false;
  const minWidthFloor = floatingOptions?.minWidthFloor ?? 120;
  const maxWidthCap = floatingOptions?.maxWidthCap ?? 260;
  const maxHeightCap = floatingOptions?.maxHeightCap;
  const minHeightFloor = floatingOptions?.minHeightFloor ?? 72;
  const shiftCrossAxis = floatingOptions?.shiftCrossAxis ?? true;
  const flipAlignment = floatingOptions?.flipAlignment ?? true;
  const pointX = anchorPoint?.clientX;
  const pointY = anchorPoint?.clientY;

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const menuEl = menuRef.current;
    if (!menuEl) return;

    const reference: ReferenceElement | null =
      anchorPoint && pointX !== undefined && pointY !== undefined
        ? createVirtualPointReference(pointX, pointY)
        : anchorEl ?? null;
    if (!reference) return;

    return bindFloatingOverlay(reference, menuEl, setPos, {
      placement,
      offsetPx,
      crossAxisOffsetPx,
      padding,
      matchReferenceWidth,
      minWidthFloor,
      maxWidthCap,
      maxHeightCap,
      minHeightFloor,
      shiftCrossAxis,
      flipAlignment
    });
  }, [
    open,
    anchorEl,
    anchorPoint,
    pointX,
    pointY,
    placement,
    offsetPx,
    crossAxisOffsetPx,
    padding,
    matchReferenceWidth,
    minWidthFloor,
    maxWidthCap,
    maxHeightCap,
    minHeightFloor,
    shiftCrossAxis,
    flipAlignment
  ]);

  const isPositioned = pos !== null;

  // Initialize roving tabindex and move focus into the menu once positioned
  useEffect(() => {
    if (!open || !isPositioned) return;
    const menuEl = menuRef.current;
    if (!menuEl) return;
    const items = getEnabledMenuItems(menuEl);
    syncRovingTabIndex(items, items[0] ?? null);

    if (autoFocusFirstItem && !hasAutoFocusedRef.current) {
      hasAutoFocusedRef.current = true;
      const target = items[0] ?? menuEl;
      target.focus({ preventScroll: true });
    }
  }, [open, isPositioned, autoFocusFirstItem]);

  // Capture-phase Escape handler so dismissing a menu never dismisses enclosing modals
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!openRef.current || isComposingEvent(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onCloseRef.current();
        restoreFocus();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, restoreFocus]);

  // Outside pointerdown dismissal (ignoring clicks inside the menu or its anchor trigger)
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (anchorElRef.current instanceof Node && anchorElRef.current.contains(target)) return;
      onCloseRef.current();
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [open]);

  const focusItemAt = useCallback((items: HTMLElement[], idx: number) => {
    const target = items[idx];
    if (!target) return;
    syncRovingTabIndex(items, target);
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: 'nearest' });
  }, []);

  const handleMenuKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (isComposingEvent(e)) return;
      const menuEl = menuRef.current;
      if (!menuEl) return;

      const items = getEnabledMenuItems(menuEl);
      if (e.key === 'Tab') {
        onCloseRef.current();
        return;
      }

      if (items.length === 0) return;

      const activeEl =
        typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
      const curIdx = activeEl ? items.indexOf(activeEl) : -1;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        const nextIdx = curIdx < 0 ? 0 : (curIdx + 1) % items.length;
        focusItemAt(items, nextIdx);
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const prevIdx = curIdx < 0 ? items.length - 1 : (curIdx - 1 + items.length) % items.length;
        focusItemAt(items, prevIdx);
        return;
      }

      if (e.key === 'Home') {
        e.preventDefault();
        e.stopPropagation();
        focusItemAt(items, 0);
        return;
      }

      if (e.key === 'End') {
        e.preventDefault();
        e.stopPropagation();
        focusItemAt(items, items.length - 1);
        return;
      }

      if (e.key === 'Enter' || e.key === ' ') {
        if (curIdx >= 0) {
          e.preventDefault();
          e.stopPropagation();
          items[curIdx].click();
        }
      }
    },
    [focusItemAt]
  );

  const handleFocusCapture = useCallback((e: React.FocusEvent<HTMLDivElement>) => {
    const menuEl = menuRef.current;
    if (!menuEl) return;
    const target = e.target as HTMLElement | null;
    if (!target || target === menuEl) return;
    const items = getEnabledMenuItems(menuEl);
    if (items.includes(target)) {
      syncRovingTabIndex(items, target);
    }
  }, []);

  if (!open || typeof document === 'undefined') {
    return null;
  }

  const portalAnchor =
    portalTarget ?? (anchorEl instanceof Element ? anchorEl : null);

  return createPortal(
    <div
      ref={menuRef}
      id={id}
      className={className}
      role="menu"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      tabIndex={-1}
      style={{
        left: pos ? pos.x : 0,
        top: pos ? pos.y : 0,
        ...(pos?.maxHeight !== undefined ? { maxHeight: pos.maxHeight } : undefined),
        ...(pos?.minWidth !== undefined ? { minWidth: pos.minWidth } : undefined),
        ...(pos?.maxWidth !== undefined ? { maxWidth: pos.maxWidth } : undefined),
        visibility: pos ? 'visible' : 'hidden'
      }}
      onKeyDown={handleMenuKeyDown}
      onFocusCapture={handleFocusCapture}
      onContextMenu={onContextMenu}
    >
      {children}
    </div>,
    getOverlayPortalContainer(portalAnchor)
  );
};
