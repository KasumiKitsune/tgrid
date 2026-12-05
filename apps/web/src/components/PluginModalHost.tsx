import React, { useEffect, useRef, useState } from 'react';
import {
  closePluginModal,
  getPluginModalMount,
  setPluginModalCleanup,
  usePluginStore,
  type Disposable,
  type PluginModalDescriptor
} from '../plugins';
import { CloseIcon, UiIcon } from './Icons';
import { ModalShell } from './ModalShell';
import '../styles/pluginsPanel.css';

interface PluginModalDialogProps {
  modal: PluginModalDescriptor;
}

const PluginModalDialog: React.FC<PluginModalDialogProps> = ({ modal }) => {
  const mountRef = useRef<HTMLDivElement>(null);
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
      ? `min(${safeMaxHeight}px, calc(var(--modal-avail-h, calc(var(--vh, 100vh) - 57px)) - 24px))`
      : 'calc(var(--modal-avail-h, calc(var(--vh, 100vh) - 57px)) - 24px)'
  };

  return (
    <ModalShell
      open
      onClose={() => closePluginModal(modal.id)}
      ariaLabelledBy={`plugin-modal-title-${modal.id}`}
      className="plugin-modal-backdrop"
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
    </ModalShell>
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

  if (activeModals.length === 0) return null;

  return (
    <>
      {activeModals.map((modal) => (
        <PluginModalDialog key={modal.id} modal={modal} />
      ))}
    </>
  );
};
