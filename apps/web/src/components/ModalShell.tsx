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

  useIsomorphicLayoutEffect(() => {
    const el = dialogRef.current;
    if (!open || !el) return;

    if (!el.open) {
      if (el.isConnected && typeof el.showModal === 'function') {
        try {
          el.showModal();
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
