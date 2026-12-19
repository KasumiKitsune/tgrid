import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  focusElementSafely,
  focusInitialElement,
  handleFocusTrapKeyDown,
  isTopmostOpenModal,
  registerOpenModal,
  unregisterOpenModal
} from '../utils/modalFocusManager';

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  ariaLabelledBy?: string;
  ariaLabel?: string;
  className?: string;
  closeOnBackdropClick?: boolean;
  closeOnEscape?: boolean;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export const ModalShell: React.FC<ModalShellProps> = ({
  open,
  onClose,
  ariaLabelledBy,
  ariaLabel,
  className,
  closeOnBackdropClick = true,
  closeOnEscape = true,
  initialFocusRef,
  children
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backdropDownRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const initialFocusRefHolder = useRef(initialFocusRef);
  initialFocusRefHolder.current = initialFocusRef;

  useIsomorphicLayoutEffect(() => {
    const el = dialogRef.current;
    if (!open || !el) return;

    const activeBeforeOpen =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const previouslyFocused =
      activeBeforeOpen && !el.contains(activeBeforeOpen) ? activeBeforeOpen : null;

    // Open in non-modal mode (without Top-Layer showModal()) so the topmost tab/title bar,
    // bottom status bar (IPA mode switcher), floating IpaDock, and IPA candidate popovers
    // remain visible and interactive while modals are open.
    if (!el.open) {
      if (typeof el.show === 'function') {
        try {
          el.show();
        } catch {
          el.setAttribute('open', '');
        }
      } else {
        el.setAttribute('open', '');
      }
    }

    registerOpenModal(el);
    focusInitialElement(el, initialFocusRefHolder.current?.current ?? null);

    return () => {
      backdropDownRef.current = false;
      unregisterOpenModal(el);
      if (el.open) {
        if (typeof el.close === 'function') {
          try {
            el.close();
          } catch {
            el.removeAttribute('open');
          }
        } else {
          el.removeAttribute('open');
        }
      } else if (el.hasAttribute('open')) {
        el.removeAttribute('open');
      }

      if (previouslyFocused && previouslyFocused.isConnected) {
        const currentActive =
          typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        const activeInsideOtherOpenModal = Boolean(
          currentActive &&
            currentActive !== el &&
            currentActive.closest('dialog.tg-modal-shell[open]')
        );
        if (!activeInsideOtherOpenModal) {
          focusElementSafely(previouslyFocused);
        }
      }
    };
  }, [open]);

  // Trap Tab/Shift+Tab in capture phase so stopPropagation() in non-inert chrome
  // (e.g. .tabstrip-area) cannot bypass the topmost open ModalShell's focus trap.
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onWindowKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const el = dialogRef.current;
      if (!el || !el.open || !isTopmostOpenModal(el)) return;
      handleFocusTrapKeyDown(e, el);
    };
    window.addEventListener('keydown', onWindowKeyDownCapture, true);
    return () => window.removeEventListener('keydown', onWindowKeyDownCapture, true);
  }, [open]);

  // Handle Escape in bubble phase so inner transient overlays can intercept it first.
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onWindowKeyDown = (e: KeyboardEvent) => {
      const el = dialogRef.current;
      if (!el || !el.open) return;

      if (!closeOnEscape || e.key !== 'Escape' || e.defaultPrevented) return;
      if (e.isComposing || e.keyCode === 229) return;

      // Defer to active transient overlays (IPA IME popover, select menus, context menus, shortcut recorder)
      if (
        document.querySelector(
          '.ipa-popover.visible, .tg-select-menu, .context-menu.open, .wlr-cselect-menu, .cust-key-btn.is-recording'
        )
      ) {
        return;
      }

      // Only the topmost (last in DOM order) open ModalShell should handle Escape
      if (!isTopmostOpenModal(el)) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [open, closeOnEscape]);

  if (!open) return null;

  const markBackdropDown = (e: React.MouseEvent<HTMLDialogElement> | React.PointerEvent<HTMLDialogElement>) => {
    backdropDownRef.current = e.button === 0 && e.target === dialogRef.current;
  };

  const handleClick = (e: React.MouseEvent<HTMLDialogElement>) => {
    const shouldClose =
      closeOnBackdropClick &&
      backdropDownRef.current &&
      e.target === dialogRef.current;
    backdropDownRef.current = false;
    if (shouldClose) {
      onClose();
    }
  };

  const handleCancel = (e: React.SyntheticEvent<HTMLDialogElement>) => {
    e.preventDefault();
    if (closeOnEscape) {
      onClose();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === 'Escape' && !closeOnEscape) {
      e.preventDefault();
    }
  };

  const classes = ['tg-modal-shell', 'modal-backdrop', 'open', className]
    .filter(Boolean)
    .join(' ');

  const dialogEl = (
    <dialog
      ref={dialogRef}
      className={classes}
      tabIndex={-1}
      aria-modal="true"
      aria-labelledby={ariaLabelledBy}
      aria-label={ariaLabel}
      onPointerDownCapture={markBackdropDown}
      onMouseDownCapture={markBackdropDown}
      onClick={handleClick}
      onCancel={handleCancel}
      onKeyDown={handleKeyDown}
    >
      {children}
    </dialog>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(dialogEl, document.body);
  }
  return dialogEl;
};
