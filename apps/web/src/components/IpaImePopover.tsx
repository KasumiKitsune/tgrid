import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getEffectiveShortcutHint } from '../shortcuts/registry';
import { useEditorStore } from '../store/useEditorStore';
import {
  bindFloatingOverlay,
  createVirtualRectReference,
  getOverlayPortalContainer,
  type FloatingOverlayPosition
} from '../utils/floatingPosition';
import {
  IPA_POPOVER_PAGE_SIZE,
  formatIpaDisplayGlyph,
  type IpaImeState
} from './useIpaIme';
import { UiIcon } from './Icons';

function hasWritableInputFocus(): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.activeElement;
  if (el instanceof HTMLInputElement) {
    return !el.disabled && !el.readOnly;
  }
  if (el instanceof HTMLTextAreaElement) {
    return !el.disabled && !el.readOnly && el.id !== 'inline-editor';
  }
  return false;
}

interface IpaModePillProps {
  ime: IpaImeState;
  style?: React.CSSProperties;
  className?: string;
}

export const IpaModePill: React.FC<IpaModePillProps> = ({ ime, style, className = '' }) => {
  const editorMode = useEditorStore((s) => s.mode);
  const customShortcuts = useEditorStore((s) => s.customShortcuts);
  if (ime.ipaMode === 'off') return null;
  if (editorMode === 'read' && !hasWritableInputFocus()) return null;

  const ipaTempEnHint = getEffectiveShortcutHint('ipa-temp-en', customShortcuts);
  const ipaCycleHint = getEffectiveShortcutHint('ipa-cycle', customShortcuts);
  const tempHintSuffix = ipaTempEnHint ? `或按 ${ipaTempEnHint}` : '';
  const cycleHintSuffix = ipaCycleHint ? `（${ipaCycleHint} 切换方案）` : '';

  const stateClass = ime.ipaTempEn
    ? 'is-en'
    : ime.ipaMode === 'praat'
      ? 'is-praat'
      : '';

  return (
    <button
      type="button"
      tabIndex={-1}
      className={`ipa-mode-pill ${stateClass} ${className}`.trim()}
      style={style}
      title={
        ime.ipaMode === 'yunlong'
          ? `点击${tempHintSuffix}临时切换英文 / 云龙国际音标${cycleHintSuffix}`
          : `点击${tempHintSuffix}临时切换英文 / Praat 音标输入${cycleHintSuffix}`
      }
      onMouseDown={(e) => {
        e.preventDefault();
        ime.toggleTempEn();
      }}
    >
      {ime.ipaTempEn ? 'EN' : ime.ipaMode === 'yunlong' ? '云龙 IPA' : 'Praat'}
    </button>
  );
};

interface IpaImePopoverProps {
  ime: IpaImeState;
}

export const IpaImePopover: React.FC<IpaImePopoverProps> = ({ ime }) => {
  const editorMode = useEditorStore((s) => s.mode);
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<FloatingOverlayPosition | null>(null);
  const blockedInReadMode = editorMode === 'read' && !hasWritableInputFocus();

  useLayoutEffect(() => {
    if (!ime.showPopover || !ime.anchorRect || blockedInReadMode) {
      setPos(null);
      return;
    }
    const el = popRef.current;
    if (!el) return;
    const virtualRef = createVirtualRectReference(ime.anchorRect);
    return bindFloatingOverlay(virtualRef, el, setPos, {
      placement: 'bottom-start',
      offsetPx: 6,
      padding: 8,
      shiftCrossAxis: true,
      flipAlignment: false
    });
  }, [
    blockedInReadMode,
    ime.showPopover,
    ime.anchorRect,
    ime.ylBuf,
    ime.ylCands.length,
    ime.prPrefix,
    ime.prMatches.length,
    ime.popPage
  ]);

  if (!ime.showPopover || !ime.anchorRect || blockedInReadMode) return null;

  const isYunlong = Boolean(ime.ylBuf);
  const totalCount = isYunlong ? ime.ylCands.length : ime.prMatches.length;
  const start = ime.popPage * IPA_POPOVER_PAGE_SIZE;
  const ylSlice = isYunlong ? ime.ylCands.slice(start, start + IPA_POPOVER_PAGE_SIZE) : [];
  const prSlice = !isYunlong ? ime.prMatches.slice(start, start + IPA_POPOVER_PAGE_SIZE) : [];

  const node = (
    <div
      ref={popRef}
      className="ipa-popover visible"
      style={{
        left: pos ? pos.x : 0,
        top: pos ? pos.y : 0,
        visibility: pos ? 'visible' : 'hidden'
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="ipa-pop-head">
        <span className="ipa-pop-buf">{isYunlong ? ime.ylBuf : `\\${ime.prPrefix ?? ''}`}</span>
        <span className="ipa-pop-meta">
          <span>{isYunlong ? '云龙音标' : 'Praat 音标'}</span>
          {ime.totalPages > 1 ? (
            <>
              <button
                type="button"
                className="ipa-pop-page-btn"
                disabled={ime.popPage === 0}
                title="上一页 (PageUp / -)"
                aria-label="上一页"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => ime.stepPopPage(-1)}
              >
                <UiIcon name="nudge-left" size={11} />
              </button>
              <span>
                {ime.popPage + 1}/{ime.totalPages}
              </span>
              <button
                type="button"
                className="ipa-pop-page-btn"
                disabled={ime.popPage >= ime.totalPages - 1}
                title="下一页 (PageDown / =)"
                aria-label="下一页"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => ime.stepPopPage(1)}
              >
                <UiIcon name="nudge-right" size={11} />
              </button>
            </>
          ) : (
            <span>{totalCount} 项</span>
          )}
        </span>
      </div>
      <div className="ipa-pop-list">
        {isYunlong
          ? ylSlice.map((c, idx) => (
              <div
                key={`${c.code}-${start + idx}`}
                className={`ipa-pop-item ${idx === ime.popIdx ? 'active' : ''}`}
                onClick={() => ime.selectCandidate(c.text)}
              >
                <span className="ipa-pop-idx">{idx + 1}</span>
                <span className="ipa-pop-glyph">{formatIpaDisplayGlyph(c.text)}</span>
                <span className="ipa-pop-desc">{c.code}</span>
                {c.suffix && <span className="ipa-pop-suffix">+{c.suffix}</span>}
              </div>
            ))
          : prSlice.map((m, idx) => (
              <div
                key={`${m.code}-${start + idx}`}
                className={`ipa-pop-item ${idx === ime.popIdx ? 'active' : ''}`}
                onClick={() => ime.selectCandidate(m.ch)}
              >
                <span className="ipa-pop-idx">{idx + 1}</span>
                <span className="ipa-pop-glyph">{formatIpaDisplayGlyph(m.ch)}</span>
                <span className="ipa-pop-desc">\{m.code}</span>
              </div>
            ))}
      </div>
      <div className="ipa-pop-foot">
        {isYunlong ? (
          <>
            <span>Space 选定 · Alt+1–6 快选{ime.totalPages > 1 ? ' · -/= 翻页' : ''}</span>
            <span>Ctrl+Enter 原码</span>
          </>
        ) : (
          <>
            <span>补齐第2字符自动转 · Alt+1–6 快选</span>
            <span>\\ 输入反斜杠</span>
          </>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(node, getOverlayPortalContainer(document.activeElement))
    : node;
};
