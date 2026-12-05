import React, { useCallback, useEffect, useRef } from 'react';
import { IpaImePopover } from './IpaImePopover';
import {
  isIpaRelatedElement,
  useIpaIme,
  type IpaEditableElement
} from './useIpaIme';

const SUPPORTED_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'tel']);

const GLOBAL_IME_CONTAINER_SELECTOR = [
  '.plugin-esm-mount',
  '.plugin-modal-mount',
  '.plugin-modal-body',
  '.plugin-settings-form',
  '.find-replace-bar'
].join(', ');

/**
 * Determines whether a DOM element should be automatically enhanced with T·Grid's
 * built-in IPA IME (Yunlong / Praat trigraphs + floating candidate popover).
 *
 * Covers all sidebar plugin panels, plugin modals (built-in & third-party),
 * plugin settings inputs, and Find/Replace fields while excluding editors that
 * already own a dedicated `useIpaIme` instance (ScoreStage inline editor & Inspector).
 */
export function isGlobalIpaImeTarget(target: EventTarget | null): target is IpaEditableElement {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const el = target as Element;

  if (el instanceof HTMLInputElement) {
    if (el.disabled || el.readOnly) return false;
    const inputType = (el.type || 'text').toLowerCase();
    if (!SUPPORTED_INPUT_TYPES.has(inputType)) return false;
    if (el.closest('.scrub-field') || el.classList.contains('hub-search-input')) return false;
  } else if (el instanceof HTMLTextAreaElement) {
    if (el.disabled || el.readOnly) return false;
  } else {
    return false;
  }

  if (
    el.id === 'inline-editor' ||
    el.hasAttribute('data-tg-ime-managed') ||
    el.hasAttribute('data-tg-ime-ignore') ||
    el.closest('#stage') ||
    el.closest('.inspector-panel')
  ) {
    return false;
  }

  return Boolean(el.closest(GLOBAL_IME_CONTAINER_SELECTOR));
}

const noop = () => {};

/**
 * Host-level IPA IME bridge mounted once in `App.tsx`.
 * Automatically provides Yunlong & Praat IPA input (with floating candidate popover)
 * inside any plugin sidebar panel, plugin modal, or auxiliary text input without
 * requiring plugins to integrate IME hooks individually.
 */
export const GlobalPluginIpaIme: React.FC = () => {
  const activeElRef = useRef<IpaEditableElement | null>(null);

  // Keep `active: true` so focusing a plugin input and typing immediately never races
  // against a post-render React effect reset; buffers are reset synchronously on target switch/blur.
  const ime = useIpaIme({
    textareaRef: activeElRef,
    value: '',
    onChangeValue: noop,
    active: true,
    uncontrolledDom: true
  });

  const imeRef = useRef(ime);
  imeRef.current = ime;

  const detachActive = useCallback(() => {
    if (!activeElRef.current) return;
    activeElRef.current = null;
    imeRef.current.reset();
  }, []);

  const attachTarget = useCallback((el: IpaEditableElement) => {
    if (activeElRef.current === el) return;
    if (activeElRef.current) {
      imeRef.current.reset();
    }
    activeElRef.current = el;
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;

    // Sync if an eligible plugin input is already focused on mount
    if (isGlobalIpaImeTarget(document.activeElement)) {
      attachTarget(document.activeElement);
    }

    const onFocusIn = (e: FocusEvent) => {
      if (isGlobalIpaImeTarget(e.target)) {
        attachTarget(e.target);
        return;
      }
      if (!isIpaRelatedElement(e.target)) {
        detachActive();
      }
    };

    const onFocusOut = (e: FocusEvent) => {
      if (e.target !== activeElRef.current) return;
      if (isIpaRelatedElement(e.relatedTarget)) return;
      if (isGlobalIpaImeTarget(e.relatedTarget)) return;
      imeRef.current.onBlur();
      detachActive();
    };

    const onKeyDownCapture = (e: KeyboardEvent) => {
      const target = e.target;
      const curActive = document.activeElement;
      const candidate = isGlobalIpaImeTarget(target)
        ? target
        : isGlobalIpaImeTarget(curActive)
          ? curActive
          : null;

      if (!candidate) return;
      if (activeElRef.current !== candidate) {
        attachTarget(candidate);
      }
      imeRef.current.handleNativeKeyDown(e);
    };

    const onCompositionStart = (e: CompositionEvent) => {
      if (e.target === activeElRef.current || isGlobalIpaImeTarget(e.target)) {
        imeRef.current.onCompositionStart();
      }
    };

    const onCompositionEnd = (e: CompositionEvent) => {
      if (e.target === activeElRef.current || isGlobalIpaImeTarget(e.target)) {
        imeRef.current.onCompositionEnd();
      }
    };

    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('keydown', onKeyDownCapture, true);
    document.addEventListener('compositionstart', onCompositionStart, true);
    document.addEventListener('compositionend', onCompositionEnd, true);

    return () => {
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('keydown', onKeyDownCapture, true);
      document.removeEventListener('compositionstart', onCompositionStart, true);
      document.removeEventListener('compositionend', onCompositionEnd, true);
    };
  }, [attachTarget, detachActive]);

  return <IpaImePopover ime={ime} />;
};
