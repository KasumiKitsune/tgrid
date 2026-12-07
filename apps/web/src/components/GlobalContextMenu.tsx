import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getPlatformBridge, isTauriRuntime } from '../bridge/PlatformBridge';
import { formatKeyCombo, getEffectiveShortcutHint } from '../shortcuts/registry';
import { useEditorStore } from '../store/useEditorStore';
import {
  bindFloatingOverlay,
  createVirtualPointReference,
  getOverlayPortalContainer,
  type FloatingOverlayPosition
} from '../utils/floatingPosition';
import { UiIcon, type IconName } from './Icons';

interface GlobalMenuItem {
  label?: string;
  icon?: IconName;
  shortcut?: string;
  disabled?: boolean;
  divider?: boolean;
  action?: () => void;
}

interface GlobalContextMenuProps {
  onOpenTextGridPicker: () => void;
  onOpenAudioPicker: () => void;
}

function isEditableField(el: Element | null): el is HTMLElement {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    const t = (el.type || 'text').toLowerCase();
    return ['text', 'number', 'search', 'url', 'email', 'tel', 'password'].includes(t);
  }
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return false;
}

function resolveEditableElement(
  target: HTMLElement | null
): HTMLInputElement | HTMLTextAreaElement | HTMLElement | null {
  if (!target) return null;
  const inputOrTextarea = target.closest('input, textarea');
  if (inputOrTextarea instanceof HTMLTextAreaElement) return inputOrTextarea;
  if (inputOrTextarea instanceof HTMLInputElement) {
    return isEditableField(inputOrTextarea) ? inputOrTextarea : null;
  }
  if (target.isContentEditable) {
    const host = target.closest(
      '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'
    );
    return host instanceof HTMLElement ? host : target;
  }
  return null;
}

function setReactInputValue(el: HTMLInputElement | HTMLTextAreaElement, nextValue: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function getEditableSelection(el: HTMLInputElement | HTMLTextAreaElement): {
  supported: boolean;
  start: number;
  end: number;
  selectedText: string;
} {
  try {
    const start = el.selectionStart;
    const end = el.selectionEnd;
    if (start !== null && end !== null) {
      return {
        supported: true,
        start,
        end,
        selectedText: el.value.slice(start, end)
      };
    }
  } catch {
    // input[type="number"] does not expose selectionStart/selectionEnd in Chromium
  }
  const winSel = window.getSelection()?.toString() || '';
  return {
    supported: false,
    start: 0,
    end: el.value.length,
    selectedText: winSel
  };
}

export const GlobalContextMenu: React.FC<GlobalContextMenuProps> = ({
  onOpenTextGridPicker,
  onOpenAudioPicker
}) => {
  const [menu, setMenu] = useState<{
    clientX: number;
    clientY: number;
    portalTarget: HTMLElement | null;
    items: GlobalMenuItem[];
  } | null>(null);
  const [pos, setPos] = useState<FloatingOverlayPosition | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const isDesktop = isTauriRuntime();

    const closeMenu = () => setMenu(null);

    const onContextMenu = (e: MouseEvent) => {
      const tagged = e as MouseEvent & { __tgCtxHandled?: boolean };
      if (tagged.__tgCtxHandled) {
        setMenu(null);
        return;
      }

      const target = e.target as HTMLElement | null;
      const editableEl = resolveEditableElement(target);

      // 1. Editable text/number inputs, textareas, and contenteditable elements
      if (editableEl) {
        if (!isDesktop) {
          // On Web, allow the browser's native editing menu rather than swallowing it with stage menu
          setMenu(null);
          return;
        }

        e.preventDefault();
        window.dispatchEvent(new Event('tg-close-stage-ctx'));

        const cutShortcut = formatKeyCombo('Mod+X');
        const copyShortcut = formatKeyCombo('Mod+C');
        const pasteShortcut = formatKeyCombo('Mod+V');
        const selectAllShortcut = formatKeyCombo('Mod+A');

        let items: GlobalMenuItem[];

        if (editableEl instanceof HTMLInputElement || editableEl instanceof HTMLTextAreaElement) {
          const el = editableEl;
          const initialSel = getEditableSelection(el);
          if (document.activeElement !== el) {
            el.focus({ preventScroll: true });
          }
          const sel =
            initialSel.selectedText.length > 0 ? initialSel : getEditableSelection(el);
          const readonlyOrDisabled = el.readOnly || el.disabled;
          const hasSel = sel.selectedText.length > 0;
          const hasValue = el.value.length > 0;

          items = [
            {
              label: '剪切',
              icon: 'cut',
              shortcut: cutShortcut,
              disabled: readonlyOrDisabled || (sel.supported ? !hasSel : !hasValue),
              action: () => {
                const cur = getEditableSelection(el);
                if (cur.supported) {
                  if (!cur.selectedText) return;
                  void getPlatformBridge().writeClipboardText(cur.selectedText).catch(() => {});
                  const next = el.value.slice(0, cur.start) + el.value.slice(cur.end);
                  setReactInputValue(el, next);
                  requestAnimationFrame(() => {
                    el.focus();
                    el.setSelectionRange(cur.start, cur.start);
                  });
                  return;
                }

                // Unsupported selection indices (e.g. <input type="number">):
                // Never clear the whole box unless the full value is selected.
                const selectedPart = cur.selectedText || sel.selectedText;
                if (selectedPart.length > 0 && selectedPart === el.value) {
                  void getPlatformBridge().writeClipboardText(el.value).catch(() => {});
                  setReactInputValue(el, '');
                  requestAnimationFrame(() => el.focus());
                  return;
                }

                el.focus({ preventScroll: true });
                const beforeVal = el.value;
                let execCutOk = false;
                try {
                  execCutOk = document.execCommand('cut');
                } catch {
                  execCutOk = false;
                }

                if (selectedPart) {
                  void getPlatformBridge().writeClipboardText(selectedPart).catch(() => {});
                }

                if (execCutOk && el.value !== beforeVal) {
                  setReactInputValue(el, el.value);
                  requestAnimationFrame(() => el.focus());
                  return;
                }

                // Fallback when execCommand('cut') is unavailable: safely copy selection without destroying unselected digits
                const safeCopy = selectedPart || el.value;
                if (safeCopy) {
                  void getPlatformBridge().writeClipboardText(safeCopy).catch(() => {});
                }
                requestAnimationFrame(() => el.focus());
              }
            },
            {
              label: '复制',
              icon: 'copy',
              shortcut: copyShortcut,
              disabled: !hasSel && !(!sel.supported && hasValue),
              action: () => {
                const cur = getEditableSelection(el);
                const textToCopy = cur.supported
                  ? cur.selectedText
                  : cur.selectedText || sel.selectedText || el.value;
                if (textToCopy) {
                  void getPlatformBridge().writeClipboardText(textToCopy).catch(() => {});
                }
              }
            },
            {
              label: '粘贴',
              icon: 'paste',
              shortcut: pasteShortcut,
              disabled: readonlyOrDisabled,
              action: () => {
                void getPlatformBridge()
                  .readClipboardText()
                  .then((clip) => {
                    if (clip === undefined || clip === null) return;
                    const cur = getEditableSelection(el);
                    if (cur.supported) {
                      const next = el.value.slice(0, cur.start) + clip + el.value.slice(cur.end);
                      const caret = cur.start + clip.length;
                      setReactInputValue(el, next);
                      requestAnimationFrame(() => {
                        el.focus();
                        el.setSelectionRange(caret, caret);
                      });
                    } else {
                      const trimmed = clip.trim();
                      el.focus({ preventScroll: true });
                      let inserted = false;
                      try {
                        inserted = document.execCommand('insertText', false, trimmed);
                      } catch {
                        inserted = false;
                      }
                      if (inserted) {
                        setReactInputValue(el, el.value);
                      } else {
                        setReactInputValue(el, trimmed);
                      }
                      requestAnimationFrame(() => el.focus());
                    }
                  })
                  .catch(() => {
                    useEditorStore.getState().showToast('无法读取剪贴板内容', true);
                  });
              }
            },
            { divider: true },
            {
              label: '全选',
              icon: 'selectAll',
              shortcut: selectAllShortcut,
              disabled: !hasValue,
              action: () => {
                el.focus();
                el.select();
              }
            }
          ];
        } else {
          // contenteditable element on Desktop
          const ce = editableEl;
          const winSel = window.getSelection();
          const savedRange =
            winSel &&
            winSel.rangeCount > 0 &&
            (ce === winSel.anchorNode || ce.contains(winSel.anchorNode))
              ? winSel.getRangeAt(0).cloneRange()
              : null;
          const selectedText = savedRange ? savedRange.toString() : '';
          const readonlyOrDisabled =
            ce.getAttribute('aria-readonly') === 'true' ||
            ce.getAttribute('aria-disabled') === 'true';
          const hasSel = selectedText.length > 0;
          const hasValue = (ce.textContent || '').length > 0;

          const restoreRange = () => {
            ce.focus({ preventScroll: true });
            if (savedRange) {
              const s = window.getSelection();
              if (s) {
                s.removeAllRanges();
                s.addRange(savedRange);
              }
            }
          };

          items = [
            {
              label: '剪切',
              icon: 'cut',
              shortcut: cutShortcut,
              disabled: readonlyOrDisabled || !hasSel,
              action: () => {
                if (!selectedText) return;
                void getPlatformBridge().writeClipboardText(selectedText).catch(() => {});
                restoreRange();
                let deleted = false;
                try {
                  deleted = document.execCommand('delete');
                } catch {
                  deleted = false;
                }
                if (!deleted && savedRange) {
                  savedRange.deleteContents();
                  ce.dispatchEvent(new Event('input', { bubbles: true }));
                }
              }
            },
            {
              label: '复制',
              icon: 'copy',
              shortcut: copyShortcut,
              disabled: !hasSel,
              action: () => {
                if (selectedText) {
                  void getPlatformBridge().writeClipboardText(selectedText).catch(() => {});
                }
              }
            },
            {
              label: '粘贴',
              icon: 'paste',
              shortcut: pasteShortcut,
              disabled: readonlyOrDisabled,
              action: () => {
                void getPlatformBridge()
                  .readClipboardText()
                  .then((clip) => {
                    if (clip === undefined || clip === null) return;
                    restoreRange();
                    let inserted = false;
                    try {
                      inserted = document.execCommand('insertText', false, clip);
                    } catch {
                      inserted = false;
                    }
                    if (!inserted) {
                      const s = window.getSelection();
                      if (s && s.rangeCount > 0) {
                        const r = s.getRangeAt(0);
                        r.deleteContents();
                        const node = document.createTextNode(clip);
                        r.insertNode(node);
                        r.setStartAfter(node);
                        r.collapse(true);
                        s.removeAllRanges();
                        s.addRange(r);
                      } else {
                        ce.append(clip);
                      }
                      ce.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                  })
                  .catch(() => {
                    useEditorStore.getState().showToast('无法读取剪贴板内容', true);
                  });
              }
            },
            { divider: true },
            {
              label: '全选',
              icon: 'selectAll',
              shortcut: selectAllShortcut,
              disabled: !hasValue,
              action: () => {
                ce.focus({ preventScroll: true });
                const range = document.createRange();
                range.selectNodeContents(ce);
                const s = window.getSelection();
                if (s) {
                  s.removeAllRanges();
                  s.addRange(range);
                }
              }
            }
          ];
        }

        setMenu({ clientX: e.clientX, clientY: e.clientY, portalTarget: target, items });
        return;
      }

      // 2. Blank stage / canvas area (.stage or empty #score-svg background)
      const inStage = Boolean(target?.closest('.stage'));
      if (
        inStage &&
        !target?.closest('.floating-bar, .fb-arch-host, .ipa-popover, .context-menu, .ctx-submenu-panel')
      ) {
        e.preventDefault();
        window.dispatchEvent(new Event('tg-close-stage-ctx'));

        const st = useEditorStore.getState();
        const openFilesHint = getEffectiveShortcutHint('open-files', st.customShortcuts);
        const openAudioHint = getEffectiveShortcutHint('open-audio', st.customShortcuts);
        const zoomResetHint = getEffectiveShortcutHint('zoom-reset', st.customShortcuts);
        const scaleToggleHint = getEffectiveShortcutHint('scale-toggle', st.customShortcuts);
        const legendToggleHint = getEffectiveShortcutHint('legend-toggle', st.customShortcuts);
        const exportFigureHint = getEffectiveShortcutHint('export-figure', st.customShortcuts);

        const items: GlobalMenuItem[] = [
          {
            label: '打开文件…',
            icon: 'folder',
            shortcut: openFilesHint || undefined,
            action: onOpenTextGridPicker
          },
          {
            label: '加载音频…',
            icon: 'waveform',
            shortcut: openAudioHint || undefined,
            action: onOpenAudioPicker
          },
          { divider: true }
        ];

        if (st.viewDomain) {
          items.push({
            label: '显示全长',
            icon: 'zoomReset',
            shortcut: zoomResetHint || undefined,
            action: () => useEditorStore.getState().setViewDomain(null)
          });
        }

        items.push(
          {
            label:
              st.scaleMode === 'elastic'
                ? '切换分层混合比例'
                : st.scaleMode === 'mixed'
                  ? '切换全线性对齐 (1:1)'
                  : '切换自适应双尺',
            icon: 'toggleScale',
            shortcut: scaleToggleHint || undefined,
            action: () =>
              useEditorStore
                .getState()
                .setScaleMode(
                  st.scaleMode === 'elastic'
                    ? 'mixed'
                    : st.scaleMode === 'mixed'
                      ? 'linear'
                      : 'elastic'
                )
          },
          {
            label: st.legendOpen ? '隐藏图例导读' : '图例导读',
            icon: 'legend',
            shortcut: legendToggleHint || undefined,
            action: () => useEditorStore.getState().toggleLegend()
          },
          { divider: true },
          {
            label: '导出谱面图像…',
            icon: 'export',
            shortcut: exportFigureHint || undefined,
            action: () => useEditorStore.getState().setExportOpen(true)
          },
          { divider: true },
          {
            label: '关于 T·Grid…',
            icon: 'info',
            action: () => useEditorStore.getState().setAboutOpen(true)
          }
        );

        setMenu({ clientX: e.clientX, clientY: e.clientY, portalTarget: target, items });
        return;
      }

      // 3. Anywhere else on Desktop: block Edge's default context menu silently
      if (isDesktop) {
        e.preventDefault();
        setMenu(null);
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
      setMenu(null);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };

    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('tg-close-global-ctx', closeMenu);

    return () => {
      document.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('tg-close-global-ctx', closeMenu);
    };
  }, [onOpenTextGridPicker, onOpenAudioPicker]);

  useLayoutEffect(() => {
    if (!menu) {
      setPos(null);
      return;
    }
    const el = menuRef.current;
    if (!el) return;
    const virtualRef = createVirtualPointReference(menu.clientX, menu.clientY);
    return bindFloatingOverlay(virtualRef, el, setPos, {
      placement: 'bottom-start',
      offsetPx: 0,
      padding: 8,
      maxHeightCap: Number.POSITIVE_INFINITY,
      minHeightFloor: 120,
      shiftCrossAxis: true
    });
  }, [menu]);

  if (!menu || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      className="context-menu open"
      style={{
        left: pos ? pos.x : 0,
        top: pos ? pos.y : 0,
        ...(pos?.maxHeight ? { maxHeight: pos.maxHeight } : undefined),
        ...(pos ? undefined : { visibility: 'hidden' })
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {menu.items.map((item, idx) =>
        item.divider ? (
          <div key={`gdiv-${idx}`} className="menu-divider" />
        ) : (
          <button
            key={`${item.label}-${idx}`}
            type="button"
            disabled={item.disabled}
            onClick={() => {
              setMenu(null);
              item.action?.();
            }}
          >
            <span className="ctx-item-main">
              <span className="ctx-item-icon" aria-hidden="true">
                {item.icon ? <UiIcon name={item.icon} size={14} /> : null}
              </span>
              <span>{item.label}</span>
            </span>
            {item.shortcut && <span className="shortcut">{item.shortcut}</span>}
          </button>
        )
      )}
    </div>,
    getOverlayPortalContainer(menu.portalTarget)
  );
};
