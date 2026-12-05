import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  ariaLabelledBy?: string;
  ariaLabel?: string;
  className?: string;
  closeOnBackdropClick?: boolean;
  closeOnEscape?: boolean;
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
  children
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backdropDownRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useIsomorphicLayoutEffect(() => {
    const el = dialogRef.current;
    if (!open || !el) return;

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

    return () => {
      backdropDownRef.current = false;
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
    };
  }, [open]);

  // Close the topmost open ModalShell on Escape when no higher transient popover/menu consumes it.
  useEffect(() => {
    if (!open || !closeOnEscape || typeof window === 'undefined') return;
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (e.isComposing || e.keyCode === 229) return;
      const el = dialogRef.current;
      if (!el || !el.open) return;

      // Defer to active transient overlays (IPA IME popover, select menus, context menus, shortcut recorder)
      if (
        document.querySelector(
          '.ipa-popover.visible, .tg-select-menu, .context-menu.open, .wlr-cselect-menu, .cust-key-btn.is-recording'
        )
      ) {
        return;
      }

      // Only the topmost (last in DOM order) open ModalShell should handle Escape
      const openShells = document.querySelectorAll('dialog.tg-modal-shell[open]');
      if (openShells.length > 0 && openShells[openShells.length - 1] !== el) {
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
