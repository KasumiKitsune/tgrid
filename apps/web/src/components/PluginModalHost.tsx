import React, { useEffect, useRef, useState } from 'react';
import {
  closePluginModal,
  getPluginModalMount,
  setPluginModalCleanup,
  usePluginStore,
  type Disposable,
  type PluginModalDescriptor
} from '../plugins';
import { isComposingEvent } from '../shortcuts/registry';
import { CloseIcon, UiIcon } from './Icons';
import '../styles/pluginsPanel.css';

interface PluginModalDialogProps {
  modal: PluginModalDescriptor;
  stackIndex: number;
}

const PluginModalDialog: React.FC<PluginModalDialogProps> = ({ modal, stackIndex }) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const backdropPointerDownRef = useRef(false);
  const [mountError, setMountError] = useState<string | null>(null);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;
    setMountError(null);
    el.innerHTML = '';

    const mountFn = getPluginModalModalMountSafe(modal.id);
    if (!mountFn) return;

    let disposed = false;
    let rawCleanup: Disposable | (() => void) | void;

    const runCleanupOnce = () => {
      if (disposed) return;
      disposed = true;
      try {
        if (typeof rawCleanup === 'function') {
          rawCleanup();
        } else if (rawCleanup && typeof rawCleanup.dispose === 'function') {
          rawCleanup.dispose();
        }
      } catch {
        // Isolate plugin cleanup exceptions
      }
      if (mountRef.current) {
        mountRef.current.innerHTML = '';
      }
    };

    try {
      rawCleanup = mountFn(el);
      setPluginModalCleanup(modal.id, runCleanupOnce);
    } catch (err) {
      setMountError(err instanceof Error ? err.message : String(err));
      el.innerHTML = '';
    }

    return () => {
      runCleanupOnce();
    };
  }, [modal.id]);

  const safeWidth =
    typeof modal.width === 'number' && Number.isFinite(modal.width) && modal.width > 0
      ? Math.round(modal.width)
      : null;
  const safeMaxHeight =
    typeof modal.maxHeight === 'number' && Number.isFinite(modal.maxHeight) && modal.maxHeight > 0
      ? Math.round(modal.maxHeight)
      : null;

  const cardStyle: React.CSSProperties = {
    width: safeWidth
      ? `min(${safeWidth}px, calc(var(--vw, 100vw) - 24px))`
      : 'min(680px, calc(var(--vw, 100vw) - 24px))',
    maxHeight: safeMaxHeight
      ? `min(${safeMaxHeight}px, calc(var(--vh, 100vh) - 24px))`
      : 'calc(var(--vh, 100vh) - 24px)'
  };

  return (
    <div
      className="modal-backdrop open plugin-modal-backdrop"
      style={{ zIndex: 450 + stackIndex }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`plugin-modal-title-${modal.id}`}
      onPointerDown={(e) => {
        backdropPointerDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdropPointerDownRef.current && e.target === e.currentTarget) {
          closePluginModal(modal.id);
        }
        backdropPointerDownRef.current = false;
      }}
    >
      <div className="modal-card plugin-modal-card" style={cardStyle}>
        <div className="modal-head">
          <div className="plugin-modal-head-text">
            <span id={`plugin-modal-title-${modal.id}`} className="modal-title">
              <UiIcon name="plugins" size={14} />
              <span>{modal.title}</span>
            </span>
            {modal.subtitle && (
              <span className="plugin-modal-subtitle">{modal.subtitle}</span>
            )}
          </div>
          <button
            type="button"
            className="icon-btn compact"
            title="关闭 (Esc)"
            aria-label="关闭弹窗"
            onClick={() => closePluginModal(modal.id)}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="modal-body plugin-modal-body">
          {mountError ? (
            <div className="plugin-error-box" role="alert">
              <div className="plugin-error-title">
                <UiIcon name="warning" size={14} />
                <span>插件弹窗挂载失败</span>
              </div>
              <div className="plugin-error-msg">{mountError}</div>
            </div>
          ) : (
            <div ref={mountRef} className="plugin-modal-mount" />
          )}
        </div>
      </div>
    </div>
  );
};

function getPluginModalModalMountSafe(id: string) {
  try {
    return getPluginModalMount(id);
  } catch {
    return undefined;
  }
}

export const PluginModalHost: React.FC = () => {
  const activeModals = usePluginStore((s) => s.activeModals);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isComposingEvent(e)) return;
      const list = usePluginStore.getState().activeModals;
      const top = list[list.length - 1];
      if (!top) return;
      if (document.querySelector('.tg-select-menu, .ipa-popover.visible, .context-menu.open')) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      closePluginModal(top.id);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  if (activeModals.length === 0) return null;

  return (
    <>
      {activeModals.map((modal, idx) => (
        <PluginModalDialog key={modal.id} modal={modal} stackIndex={idx} />
      ))}
    </>
  );
};
