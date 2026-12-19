import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getPlatformBridge, type IpaSymbolInfo } from '../bridge/PlatformBridge';
import { useEditorStore } from '../store/useEditorStore';
import { getLogicalViewportSize, getViewportZoom } from '../utils/uiScale';
import { CloseIcon, UiIcon } from './Icons';
import { findSmartTieBarSplit } from './useIpaIme';

interface KeySpecObj {
  sym: string;
  sub?: string;
  wide?: boolean;
  tiebar?: boolean;
}
type KeySpec = string | KeySpecObj;

interface KeyGroup {
  label: string;
  keys: KeySpec[];
}

const STORAGE_RECENT = 'tg_ipa_recent';
const DEFAULT_RECENT = ['ə', 'ɛ', 'ɔ', 'ɑ', 'ʃ', 'ʂ', 'ɕ', 'ŋ', 'ʰ', 'ː', 'ʔ', 'ɿ', 'ʅ', '˥'];
const AUX_TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'tel']);
const FLOAT_MIN_WIDTH = 420;
const FLOAT_MIN_HEIGHT = 220;
const FLOAT_STEP_WIDTH = 40;
const FLOAT_STEP_HEIGHT = 32;
export const FLOAT_SIZE_PRESETS: ReadonlyArray<{
  id: 'compact' | 'default' | 'expanded';
  label: string;
  width: number;
  height: number;
}> = [
  { id: 'compact', label: '紧凑', width: 520, height: 260 },
  { id: 'default', label: '默认', width: 720, height: 340 },
  { id: 'expanded', label: '展开', width: 920, height: 420 }
];

const TAB_LAYOUTS: Record<string, KeyGroup[]> = {
  consonants: [
    { label: '塞音/鼻音', keys: ['p', 'b', 't', 'd', 'ʈ', 'ɖ', 'c', 'ɟ', 'k', 'ɡ', 'q', 'ɢ', 'ʔ', '|sep|', 'm', 'ɱ', 'n', 'ɳ', 'ɲ', 'ŋ', 'ɴ'] },
    { label: '擦音', keys: ['ɸ', 'β', 'f', 'v', 'θ', 'ð', 's', 'z', 'ʃ', 'ʒ', 'ʂ', 'ʐ', 'ɕ', 'ʑ', 'ç', 'ʝ', 'x', 'ɣ', 'χ', 'ʁ', 'ħ', 'ʕ', 'h', 'ɦ'] },
    { label: '闪颤/边/近', keys: ['ʙ', 'r', 'ʀ', 'ɾ', 'ɽ', 'ⱱ', '|sep|', 'l', 'ɭ', 'ʎ', 'ʟ', 'ɫ', 'ɬ', 'ɮ', '|sep|', 'ʋ', 'ɹ', 'ɻ', 'j', 'ɰ', 'w', 'ʍ', 'ɥ'] },
    {
      label: '塞擦音',
      keys: [
        { sym: 'ts', wide: true }, { sym: 'dz', wide: true }, { sym: 'tʃ', wide: true }, { sym: 'dʒ', wide: true },
        { sym: 'tʂ', wide: true }, { sym: 'dʐ', wide: true }, { sym: 'tɕ', wide: true }, { sym: 'dʑ', wide: true },
        { sym: 'pf', wide: true }, { sym: 'kx', wide: true }, '|sep|',
        { sym: 't\u0361s', wide: true }, { sym: 't\u0361ʃ', wide: true }, { sym: 't\u0361ʂ', wide: true }, { sym: 't\u0361ɕ', wide: true },
        { sym: '\u0361', tiebar: true, wide: true }
      ]
    },
    { label: '内爆/搭嘴', keys: ['ɓ', 'ɗ', 'ʄ', 'ɠ', 'ʛ', '|sep|', 'ʘ', 'ǀ', 'ǃ', 'ǂ', 'ǁ'] }
  ],
  vowels: [
    { label: '闭 / 次闭', keys: ['i', 'y', '|sep|', 'ɨ', 'ʉ', '|sep|', 'ɯ', 'u', '|sep|', 'ɪ', 'ʏ', 'ʊ'] },
    { label: '半闭 / 央', keys: ['e', 'ø', '|sep|', 'ɘ', 'ɵ', '|sep|', 'ɤ', 'o', '|sep|', 'ə', 'ɚ', 'ɝ'] },
    { label: '半开', keys: ['ɛ', 'œ', '|sep|', 'ɜ', 'ɞ', '|sep|', 'ʌ', 'ɔ'] },
    { label: '次开 / 开', keys: ['æ', 'ɐ', '|sep|', 'a', 'ɶ', '|sep|', 'ɑ', 'ɒ'] }
  ],
  sinology: [
    { label: '舌尖元音', keys: ['ɿ', 'ʅ', 'ʮ', 'ʯ', '|sep|', { sym: 'z\u0329', wide: true }, { sym: 'ʐ\u0329', wide: true }] },
    { label: '汉藏特字', keys: ['ȶ', 'ȡ', 'ȵ', 'ȴ', '|sep|', 'ᴀ', 'ᴇ', '∅'] },
    { label: '旧式合体', keys: ['ʦ', 'ʣ', 'ʧ', 'ʤ', 'ʨ', 'ʥ', 'ꭧ', 'ꭦ'] },
    {
      label: '四角调类',
      keys: [
        { sym: '꜀', sub: '阴平', wide: true }, { sym: '꜁', sub: '阳平', wide: true },
        { sym: '꜂', sub: '阴上', wide: true }, { sym: '꜃', sub: '阳上', wide: true },
        { sym: '꜄', sub: '阴去', wide: true }, { sym: '꜅', sub: '阳去', wide: true },
        { sym: '꜆', sub: '阴入', wide: true }, { sym: '꜇', sub: '阳入', wide: true }
      ]
    },
    { label: '高频修饰', keys: ['ʰ', 'ʱ', 'ʷ', 'ʲ', 'ˠ', 'ⁿ', 'ˡ', '\u031A', '\u0303', '\u0329', 'ː', 'ˑ', 'ˈ', 'ˌ'] }
  ],
  tones: [
    {
      label: '五度右竖',
      keys: [
        { sym: '˥', sub: '5' }, { sym: '˦', sub: '4' }, { sym: '˧', sub: '3' }, { sym: '˨', sub: '2' }, { sym: '˩', sub: '1' },
        '|sep|',
        { sym: '꜈', sub: '·5' }, { sym: '꜉', sub: '·4' }, { sym: '꜊', sub: '·3' }, { sym: '꜋', sub: '·2' }, { sym: '꜌', sub: '·1' }
      ]
    },
    {
      label: '常用调值',
      keys: [
        { sym: '˥˥', sub: '55', wide: true }, { sym: '˧˥', sub: '35', wide: true }, { sym: '˨˩˦', sub: '214', wide: true },
        { sym: '˥˩', sub: '51', wide: true }, { sym: '˨˩', sub: '21', wide: true }, { sym: '˧˧', sub: '33', wide: true },
        { sym: '˨˨', sub: '22', wide: true }, { sym: '˩˧', sub: '13', wide: true }, { sym: '˦˨', sub: '42', wide: true },
        { sym: '˧˩', sub: '31', wide: true }, { sym: '˥˧', sub: '53', wide: true }, { sym: '˨˦', sub: '24', wide: true },
        { sym: '˧˩˧', sub: '313', wide: true }
      ]
    },
    {
      label: '左竖变调',
      keys: [
        { sym: '꜒', sub: '5' }, { sym: '꜓', sub: '4' }, { sym: '꜔', sub: '3' }, { sym: '꜕', sub: '2' }, { sym: '꜖', sub: '1' },
        '|sep|', '꜍', '꜎', '꜏', '꜐', '꜑'
      ]
    },
    { label: '声调/韵律', keys: ['\u030B', '\u0301', '\u0304', '\u0300', '\u030F', '\u030C', '\u0302', '|sep|', 'ˈ', 'ˌ', 'ː', 'ˑ', '‿', '|', '‖', '↗', '↘', 'ꜛ', 'ꜜ'] }
  ],
  diacritics: [
    { label: '发声/除阻', keys: ['\u0325', '\u030A', '\u032C', 'ʰ', '\u0324', '\u0330', '\u031A', 'ʼ', 'ⁿ', 'ˡ'] },
    { label: '次要调音', keys: ['\u0303', 'ʷ', 'ʲ', 'ˠ', 'ˤ', '\u0334', '˞'] },
    { label: '舌位/唇形', keys: ['\u031F', '\u0320', '\u0308', '\u033D', '\u031D', '\u031E', '\u0339', '\u031C', '\u0318', '\u0319'] },
    { label: '部位/连字', keys: ['\u032A', '\u033A', '\u033B', '\u033C', '\u0329', '\u030D', '\u032F', '\u0306', '|sep|', { sym: '\u0361', tiebar: true, wide: true }, { sym: '\u035C', tiebar: true, wide: true }] }
  ]
};

const TABS = [
  { id: 'consonants', label: '辅音' },
  { id: 'vowels', label: '元音' },
  { id: 'sinology', label: '汉藏/方言' },
  { id: 'tones', label: '声调' },
  { id: 'diacritics', label: '附加符' }
];

function isCombining(sym: string): boolean {
  if (!sym || sym.length !== 1) return false;
  const cp = sym.codePointAt(0) || 0;
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x20d0 && cp <= 0x20ff)
  );
}

function isMicroGlyph(sym: string): boolean {
  if (!sym || sym.length !== 1) return false;
  const cp = sym.codePointAt(0) || 0;
  return cp >= 0xa700 && cp <= 0xa716;
}

function displayGlyph(sym: string): string {
  if (sym === '\u0361') return '\u25CC\u0361\u25CC';
  if (sym === '\u035C') return '\u25CC\u035C\u25CC';
  if (isCombining(sym)) return '\u25CC' + sym;
  return sym;
}

function isElementInsideDock(el: Element | null): boolean {
  if (!el) return false;
  return el.id === 'ipa-dock' || Boolean(el.closest('#ipa-dock'));
}

function isConnectedEditable(
  el: HTMLInputElement | HTMLTextAreaElement | null
): el is HTMLInputElement | HTMLTextAreaElement {
  return Boolean(el && el.isConnected && !el.disabled && !el.readOnly);
}

/**
 * Checks whether an element is a standalone auxiliary text input
 * (such as FindReplaceBar's search/replace inputs, corpus filter box, or plugin fields)
 * rather than the canvas inline editor or right-sidebar annotation textarea.
 */
function isAuxiliaryInput(el: Element | null): boolean {
  if (!el || isElementInsideDock(el)) return false;
  if (el instanceof HTMLInputElement) {
    if (el.disabled || el.readOnly) return false;
    const inputType = (el.type || 'text').toLowerCase();
    if (!AUX_TEXT_INPUT_TYPES.has(inputType)) return false;
    if (el.closest('.scrub-field')) return false;
    return true;
  }
  if (el instanceof HTMLTextAreaElement) {
    if (el.disabled || el.readOnly) return false;
    if (el.id === 'inline-editor' || el.closest('#stage') || el.closest('.inspector-panel')) {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Checks whether an element outside #ipa-dock is an editable input or textarea
 * (auxiliary input, sidebar annotation textarea, or inline editor).
 */
function isTrackableEditable(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el || isElementInsideDock(el)) return false;
  if (el instanceof HTMLInputElement) {
    if (el.disabled || el.readOnly) return false;
    const inputType = (el.type || 'text').toLowerCase();
    if (!AUX_TEXT_INPUT_TYPES.has(inputType)) return false;
    if (el.closest('.scrub-field')) return false;
    return true;
  }
  if (el instanceof HTMLTextAreaElement) {
    if (el.disabled || el.readOnly) return false;
    return true;
  }
  return false;
}

function getFocusedAuxiliaryInput(): HTMLInputElement | HTMLTextAreaElement | null {
  if (typeof document === 'undefined') return null;
  const el = document.activeElement;
  if (!isTrackableEditable(el)) return null;
  return isAuxiliaryInput(el) ? el : null;
}

export function clampFloatSize(
  width: number,
  height: number,
  floatPos: { left: number; top: number },
  viewport: { width: number; height: number }
): { width: number; height: number; maxWidth: number; maxHeight: number } {
  const maxWidth = Math.max(FLOAT_MIN_WIDTH, Math.round(viewport.width - floatPos.left - 8));
  const maxHeight = Math.max(FLOAT_MIN_HEIGHT, Math.round(viewport.height - floatPos.top - 28));
  return {
    width: Math.round(Math.max(FLOAT_MIN_WIDTH, Math.min(maxWidth, width))),
    height: Math.round(Math.max(FLOAT_MIN_HEIGHT, Math.min(maxHeight, height))),
    maxWidth,
    maxHeight
  };
}

export function getNextRovingIndex(
  currentIndex: number,
  total: number,
  key: string,
  horizontalOnly = false
): number | null {
  if (total <= 0) return null;
  if (key === 'ArrowRight' || (!horizontalOnly && key === 'ArrowDown')) {
    return (currentIndex + 1) % total;
  }
  if (key === 'ArrowLeft' || (!horizontalOnly && key === 'ArrowUp')) {
    return (currentIndex - 1 + total) % total;
  }
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  return null;
}

function insertSymbolIntoAuxInput(
  el: HTMLInputElement | HTMLTextAreaElement,
  sym: string,
  isTieBar: boolean
): boolean {
  const curVal = el.value ?? '';
  const start = el.selectionStart ?? curVal.length;
  const end = el.selectionEnd ?? curVal.length;
  let nextVal = '';
  let nextCaret = start + sym.length;
  if (isTieBar && start === end) {
    const split = findSmartTieBarSplit(curVal.slice(0, start));
    if (split) {
      nextVal = curVal.slice(0, split.splitAt) + sym + curVal.slice(split.splitAt);
      nextCaret = start + sym.length;
    } else {
      nextVal = curVal.slice(0, start) + sym + curVal.slice(end);
    }
  } else {
    nextVal = curVal.slice(0, start) + sym + curVal.slice(end);
  }

  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (nativeSetter) {
    nativeSetter.call(el, nextVal);
  } else {
    el.value = nextVal;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  try {
    el.focus();
    el.setSelectionRange(nextCaret, nextCaret);
  } catch {
    // ignore selection range errors on unsupported input types
  }
  return true;
}

interface IpaDockProps {
  onInsertSymbol: (sym: string, isTieBar?: boolean) => void;
}

export const IpaDock: React.FC<IpaDockProps> = ({ onInsertSymbol }) => {
  const mode = useEditorStore((s) => s.mode);
  const ipaDockOpen = useEditorStore((s) => s.ipaDockOpen);
  const setIpaDockOpen = useEditorStore((s) => s.setIpaDockOpen);
  const ipaFloating = useEditorStore((s) => s.ipaFloating);
  const setIpaFloating = useEditorStore((s) => s.setIpaFloating);
  const sidebarOpen = useEditorStore((s) => s.sidebarOpen);
  const sidebarWidth = useEditorStore((s) => s.sidebarWidth);

  const [activeTab, setActiveTab] = useState('consonants');
  const [recentList, setRecentList] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_RECENT) || 'null');
      if (Array.isArray(saved) && saved.length > 0) {
        return saved.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, 14);
      }
    } catch {
      // ignore
    }
    return [...DEFAULT_RECENT];
  });
  const [inspected, setInspected] = useState<IpaSymbolInfo | null>(null);
  const [hasAuxEditableFocus, setHasAuxEditableFocus] = useState<boolean>(() =>
    Boolean(getFocusedAuxiliaryInput())
  );
  const [floatPos, setFloatPos] = useState<{ left: number; top: number }>(() => {
    const { width: vw, height: vh } = getLogicalViewportSize();
    const w = Math.min(840, vw - 64);
    return {
      left: Math.max(12, Math.round(vw - 46 - w - 12)),
      top: Math.max(48, Math.round(vh - 36 - 350))
    };
  });
  const [floatSize, setFloatSize] = useState<{ width: number; height: number } | null>(null);
  const [dockWidth, setDockWidth] = useState(840);
  const [activeRecentIdx, setActiveRecentIdx] = useState(0);
  const [activeGroupKeyIdx, setActiveGroupKeyIdx] = useState<Record<string, number>>({});
  const userPositionedRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const lastEditableRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const recentKeyRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const groupKeyRefs = useRef<Record<string, Array<HTMLButtonElement | null>>>({});
  const sizePresetIdxRef = useRef<number>(-1);
  const suppressResizeClickRef = useRef(false);
  const suppressResizeClickTimerRef = useRef<number | null>(null);

  const dockRef = useRef<HTMLElement>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      if (suppressResizeClickTimerRef.current !== null) {
        window.clearTimeout(suppressResizeClickTimerRef.current);
        suppressResizeClickTimerRef.current = null;
      }
    };
  }, []);

  // Track focus transitions so keyboard navigation into #ipa-dock preserves the last editable target
  // and read-only mode accurately reflects whether an auxiliary input (e.g. Find bar) is targeted.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (!ipaDockOpen) {
      lastEditableRef.current = null;
      setHasAuxEditableFocus(false);
      return;
    }

    const preserveTrackedInsideDock = () => {
      if (!isConnectedEditable(lastEditableRef.current)) {
        lastEditableRef.current = null;
      }
      setHasAuxEditableFocus(
        Boolean(lastEditableRef.current && isAuxiliaryInput(lastEditableRef.current))
      );
    };

    const syncTarget = (target: Element | null) => {
      if (isElementInsideDock(target)) {
        preserveTrackedInsideDock();
        return;
      }
      if (isTrackableEditable(target)) {
        lastEditableRef.current = target;
        setHasAuxEditableFocus(isAuxiliaryInput(target));
        return;
      }
      lastEditableRef.current = null;
      setHasAuxEditableFocus(false);
    };

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target instanceof Element ? e.target : document.activeElement;
      syncTarget(target);
    };

    const onFocusOut = (e: FocusEvent) => {
      const nextTarget = e.relatedTarget instanceof Element ? e.relatedTarget : null;
      syncTarget(nextTarget);
    };

    syncTarget(document.activeElement);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    return () => {
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
    };
  }, [ipaDockOpen, mode]);

  const inspectSymbol = useCallback((sym: string) => {
    void getPlatformBridge()
      .lookupIpaSymbol(sym)
      .then((info) => setInspected(info))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (ipaDockOpen && !inspected) {
      inspectSymbol('ə');
    }
  }, [ipaDockOpen, inspected, inspectSymbol]);

  // Measure dock width to gracefully wrap inspector bar on narrow widths (docked or resized floating)
  useEffect(() => {
    const el = dockRef.current;
    if (!el || !ipaDockOpen) return;
    const syncWidth = () => {
      if (el.offsetWidth > 0) setDockWidth(el.offsetWidth);
    };
    syncWidth();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncWidth) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [ipaDockOpen, ipaFloating]);

  // Smart default bottom-right positioning avoiding right sidebar & status bar; preserve manual drags
  useEffect(() => {
    if (!ipaDockOpen || !ipaFloating) return;
    const reposition = () => {
      const { width: vw, height: vh } = getLogicalViewportSize();
      const rightReserve = (sidebarOpen ? sidebarWidth + 38 : 38) + 12;
      const bottomReserve = 36;
      const defaultW = Math.min(840, Math.max(360, vw - rightReserve - 16));
      const measuredW = dockRef.current?.offsetWidth || defaultW;
      const measuredH = dockRef.current?.offsetHeight || Math.min(390, vh - 68);
      const targetW = floatSize ? Math.min(floatSize.width, vw - 24) : measuredW;
      const targetH = floatSize ? Math.min(floatSize.height, vh - 68) : measuredH;

      if (!userPositionedRef.current) {
        const smartRight = Math.max(12 + targetW, vw - rightReserve);
        const smartLeft = Math.max(12, Math.min(vw - targetW - 12, smartRight - targetW));
        const smartTop = Math.max(48, Math.min(vh - targetH - bottomReserve, vh - targetH - bottomReserve));
        setFloatPos({ left: Math.round(smartLeft), top: Math.round(smartTop) });
      } else {
        setFloatPos((prev) => ({
          left: Math.round(Math.max(8, Math.min(Math.max(8, vw - targetW - 8), prev.left))),
          top: Math.round(Math.max(48, Math.min(Math.max(48, vh - targetH - bottomReserve), prev.top)))
        }));
      }
      if (floatSize) {
        setFloatSize((prev) =>
          prev
            ? {
                width: Math.max(420, Math.min(vw - 24, prev.width)),
                height: Math.max(220, Math.min(vh - 68, prev.height))
              }
            : null
        );
      }
    };
    const raf = requestAnimationFrame(reposition);
    window.addEventListener('resize', reposition);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', reposition);
    };
  }, [ipaDockOpen, ipaFloating, sidebarOpen, sidebarWidth, floatSize?.width, floatSize?.height]);

  const recordRecent = (sym: string) => {
    if (!sym || sym.length > 4 || /^[\x00-\x7F]+$/.test(sym)) return;
    setRecentList((prev) => {
      if (prev[0] === sym) return prev;
      const next = [sym, ...prev.filter((x) => x !== sym)].slice(0, 14);
      try {
        localStorage.setItem(STORAGE_RECENT, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const isCanvasWriteBlocked = mode === 'read' && !hasAuxEditableFocus;

  const handleKeyPress = (sym: string, tiebar?: boolean) => {
    inspectSymbol(sym);
    const isTieBar = Boolean(tiebar || sym === '\u0361' || sym === '\u035C');

    // Allow inserting IPA symbols into focused normal text inputs (e.g. FindReplaceBar) even in read-only mode
    const auxInput = getFocusedAuxiliaryInput();
    if (auxInput) {
      insertSymbolIntoAuxInput(auxInput, sym, isTieBar);
      recordRecent(sym);
      return;
    }

    // When activated via keyboard while focus is inside #ipa-dock, insert into the tracked editable target
    if (typeof document !== 'undefined' && isElementInsideDock(document.activeElement)) {
      const tracked = lastEditableRef.current;
      if (tracked && !isConnectedEditable(tracked)) {
        lastEditableRef.current = null;
        setHasAuxEditableFocus(false);
      } else if (tracked) {
        if (isAuxiliaryInput(tracked)) {
          insertSymbolIntoAuxInput(tracked, sym, isTieBar);
          recordRecent(sym);
          return;
        }
        if (mode === 'read') {
          return;
        }
        try {
          tracked.focus();
        } catch {
          // ignore focus errors
        }
        recordRecent(sym);
        onInsertSymbol(sym, isTieBar);
        return;
      }
    }

    // In read-only mode without a focused or tracked auxiliary input, suppress canvas rewrite action & rewrite toast
    if (mode === 'read') {
      return;
    }

    recordRecent(sym);
    onInsertSymbol(sym, isTieBar);
  };

  const applyClampedFloatSize = useCallback(
    (nextWidth: number, nextHeight: number) => {
      userPositionedRef.current = true;
      const clamped = clampFloatSize(nextWidth, nextHeight, floatPos, getLogicalViewportSize());
      setFloatSize({ width: clamped.width, height: clamped.height });
    },
    [floatPos]
  );

  const cycleFloatSizePreset = useCallback(() => {
    const nextIdx = (sizePresetIdxRef.current + 1) % FLOAT_SIZE_PRESETS.length;
    sizePresetIdxRef.current = nextIdx;
    const preset = FLOAT_SIZE_PRESETS[nextIdx];
    applyClampedFloatSize(preset.width, preset.height);
  }, [applyClampedFloatSize]);

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, tabIdx: number) => {
    const nextIdx = getNextRovingIndex(tabIdx, TABS.length, e.key, true);
    if (nextIdx === null) return;
    e.preventDefault();
    setActiveTab(TABS[nextIdx].id);
    tabRefs.current[nextIdx]?.focus();
  };

  const handleRecentKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const nextIdx = getNextRovingIndex(idx, recentList.length, e.key);
    if (nextIdx === null) return;
    e.preventDefault();
    setActiveRecentIdx(nextIdx);
    recentKeyRefs.current[nextIdx]?.focus();
  };

  const handleGroupKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    groupKey: string,
    keyIdx: number,
    totalKeys: number
  ) => {
    const nextIdx = getNextRovingIndex(keyIdx, totalKeys, e.key);
    if (nextIdx === null) return;
    e.preventDefault();
    setActiveGroupKeyIdx((prev) => ({ ...prev, [groupKey]: nextIdx }));
    groupKeyRefs.current[groupKey]?.[nextIdx]?.focus();
  };

  const handleHeadDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!ipaFloating || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    dragCleanupRef.current?.();
    userPositionedRef.current = true;
    const startX = e.clientX;
    const startY = e.clientY;
    const origLeft = floatPos.left;
    const origTop = floatPos.top;
    const onMove = (ev: PointerEvent) => {
      const z = getViewportZoom();
      const { width: vw, height: vh } = getLogicalViewportSize();
      const w = dockRef.current?.offsetWidth || 840;
      const h = dockRef.current?.offsetHeight || 350;
      setFloatPos({
        left: Math.round(Math.max(8, Math.min(Math.max(8, vw - w - 8), origLeft + (ev.clientX - startX) / z))),
        top: Math.round(Math.max(48, Math.min(Math.max(48, vh - h - 28), origTop + (ev.clientY - startY) / z)))
      });
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      dragCleanupRef.current = null;
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const handleResizeCorner = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!ipaFloating) return;
    e.preventDefault();
    e.stopPropagation();
    dragCleanupRef.current?.();
    userPositionedRef.current = true;
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = dockRef.current?.offsetWidth || floatSize?.width || 840;
    const origH = dockRef.current?.offsetHeight || floatSize?.height || 360;
    let didDrag = false;
    const onMove = (ev: PointerEvent) => {
      if (!didDrag && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) {
        return;
      }
      didDrag = true;
      const z = getViewportZoom();
      const clamped = clampFloatSize(
        origW + (ev.clientX - startX) / z,
        origH + (ev.clientY - startY) / z,
        floatPos,
        getLogicalViewportSize()
      );
      setFloatSize({ width: clamped.width, height: clamped.height });
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      dragCleanupRef.current = null;
      if (didDrag) {
        suppressResizeClickRef.current = true;
        if (suppressResizeClickTimerRef.current !== null) {
          window.clearTimeout(suppressResizeClickTimerRef.current);
        }
        suppressResizeClickTimerRef.current = window.setTimeout(() => {
          suppressResizeClickRef.current = false;
          suppressResizeClickTimerRef.current = null;
        }, 0);
      }
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const handleResizeClick = () => {
    if (!ipaFloating) return;
    if (suppressResizeClickRef.current) {
      suppressResizeClickRef.current = false;
      if (suppressResizeClickTimerRef.current !== null) {
        window.clearTimeout(suppressResizeClickTimerRef.current);
        suppressResizeClickTimerRef.current = null;
      }
      return;
    }
    cycleFloatSizePreset();
  };

  const handleResizeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!ipaFloating) return;
    const curW = floatSize?.width ?? (dockRef.current?.offsetWidth || dockWidth || 840);
    const curH = floatSize?.height ?? (dockRef.current?.offsetHeight || 360);
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      applyClampedFloatSize(curW + FLOAT_STEP_WIDTH, curH);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      applyClampedFloatSize(curW - FLOAT_STEP_WIDTH, curH);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      applyClampedFloatSize(curW, curH + FLOAT_STEP_HEIGHT);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      applyClampedFloatSize(curW, curH - FLOAT_STEP_HEIGHT);
    } else if (e.key === 'Home') {
      e.preventDefault();
      sizePresetIdxRef.current = 0;
      applyClampedFloatSize(FLOAT_SIZE_PRESETS[0].width, FLOAT_SIZE_PRESETS[0].height);
    } else if (e.key === 'End') {
      e.preventDefault();
      const lastIdx = FLOAT_SIZE_PRESETS.length - 1;
      sizePresetIdxRef.current = lastIdx;
      applyClampedFloatSize(FLOAT_SIZE_PRESETS[lastIdx].width, FLOAT_SIZE_PRESETS[lastIdx].height);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      cycleFloatSizePreset();
    }
  };

  const groups = TAB_LAYOUTS[activeTab] || TAB_LAYOUTS.consonants;
  const isNarrowHead = dockWidth < 780;
  const readOnlyKeyTitle = isCanvasWriteBlocked
    ? '当前为只读模式，点击仅查看音标编码（聚焦查找框或切至编辑模式后可输入）'
    : undefined;
  const clampedActiveRecentIdx =
    recentList.length > 0 ? Math.min(activeRecentIdx, recentList.length - 1) : 0;
  const floatBounds = clampFloatSize(
    floatSize?.width ?? dockWidth,
    floatSize?.height ?? (dockRef.current?.offsetHeight || 360),
    floatPos,
    getLogicalViewportSize()
  );

  const dockNode = (
    <section
      ref={dockRef}
      id="ipa-dock"
      className={`ipa-dock ${ipaDockOpen ? 'open' : ''} ${ipaFloating ? 'floating' : ''} ${
        isNarrowHead ? 'is-narrow' : ''
      } ${isCanvasWriteBlocked ? 'is-readonly' : ''}`}
      style={
        ipaFloating
          ? {
              left: floatPos.left,
              top: floatPos.top,
              ...(floatSize
                ? {
                    width: floatSize.width,
                    height: floatSize.height,
                    maxHeight: floatSize.height
                  }
                : {})
            }
          : undefined
      }
      aria-label="国际音标虚拟键盘"
      onMouseDown={(e) => {
        // Keep focus inside active inline / inspector / find editor when interacting with IPA dock
        e.preventDefault();
      }}
    >
      <div className="ipa-dock-head" onPointerDown={handleHeadDrag}>
        <div className="ipa-tabs" role="tablist" aria-label="音标分类">
          {TABS.map((t, idx) => (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              type="button"
              role="tab"
              aria-selected={activeTab === t.id}
              tabIndex={activeTab === t.id ? 0 : -1}
              className={`compact ${activeTab === t.id ? 'active' : ''}`}
              onClick={() => setActiveTab(t.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="ipa-inspector" aria-live="polite">
          <span className="ipa-insp-glyph">{inspected ? inspected.display : 'ə'}</span>
          <span className="ipa-insp-name" title={inspected?.name || undefined}>
            {inspected
              ? inspected.name || '国际音标符号'
              : isCanvasWriteBlocked
                ? '只读模式：悬停或点击音标查看编码（聚焦查找框可输入）'
                : '悬停或点击音标查看云龙编码与 Praat 写法'}
          </span>
          <span className="ipa-insp-badges">
            {isCanvasWriteBlocked && (
              <span className="ipa-insp-badge uc" title="切至编辑模式或聚焦查找框后可输入音标">
                仅查编码
              </span>
            )}
            {inspected && inspected.yunlong.length > 0 && (
              <span className="ipa-insp-badge yl">云龙 {inspected.yunlong.join(' / ')}</span>
            )}
            {inspected && inspected.praat && (
              <span className="ipa-insp-badge pr">Praat {inspected.praat}</span>
            )}
            {inspected && <span className="ipa-insp-badge uc">{inspected.unicode}</span>}
          </span>
        </div>

        <div className="ipa-dock-actions">
          <button
            type="button"
            className="compact"
            title="切换底部停靠 / 悬浮小窗"
            onClick={() => setIpaFloating(!ipaFloating)}
          >
            <UiIcon name={ipaFloating ? 'dockBottom' : 'floatWin'} size={13} />
            <span>{ipaFloating ? '底部停靠' : '悬浮小窗'}</span>
          </button>
          <button
            type="button"
            className="icon-btn compact"
            aria-label="关闭音标盘"
            title="关闭音标盘"
            onClick={() => setIpaDockOpen(false)}
          >
            <CloseIcon />
          </button>
        </div>
      </div>

      <div className="ipa-recent-bar">
        <span className="ipa-recent-label">
          {isCanvasWriteBlocked ? '常用（只读查码）' : '常用/最近'}
        </span>
        <div className="ipa-recent-keys">
          {recentList.map((sym, idx) => (
            <button
              key={sym}
              ref={(el) => {
                recentKeyRefs.current[idx] = el;
              }}
              type="button"
              tabIndex={idx === clampedActiveRecentIdx ? 0 : -1}
              aria-disabled={isCanvasWriteBlocked || undefined}
              title={readOnlyKeyTitle}
              className={`ipa-key recent-key ${isCombining(sym) ? 'diacritic' : ''} ${
                isMicroGlyph(sym) ? 'micro-glyph' : ''
              }${isCanvasWriteBlocked ? ' is-readonly' : ''}`}
              onMouseEnter={() => inspectSymbol(sym)}
              onFocus={() => {
                setActiveRecentIdx(idx);
                inspectSymbol(sym);
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleKeyPress(sym)}
              onKeyDown={(e) => handleRecentKeyDown(e, idx)}
            >
              {displayGlyph(sym)}
            </button>
          ))}
        </div>
      </div>

      <div className="ipa-keys-body">
        {groups.map((grp) => {
          const groupKey = `${activeTab}:${grp.label}`;
          const totalClickableKeys = grp.keys.reduce(
            (count, spec) => (spec === '|sep|' ? count : count + 1),
            0
          );
          const activeIdx =
            totalClickableKeys > 0
              ? Math.min(activeGroupKeyIdx[groupKey] ?? 0, totalClickableKeys - 1)
              : 0;
          let keyIdx = 0;

          return (
            <div key={grp.label} className="ipa-group">
              <span className="ipa-group-lbl">{grp.label}</span>
              <div className="ipa-group-grid">
                {grp.keys.map((spec, idx) => {
                  if (spec === '|sep|') {
                    return <span key={`sep-${idx}`} className="ipa-key-sep" />;
                  }
                  const cfg: KeySpecObj = typeof spec === 'string' ? { sym: spec } : spec;
                  const curKeyIdx = keyIdx++;
                  return (
                    <button
                      key={`${cfg.sym}-${idx}`}
                      ref={(el) => {
                        if (!groupKeyRefs.current[groupKey]) {
                          groupKeyRefs.current[groupKey] = [];
                        }
                        groupKeyRefs.current[groupKey][curKeyIdx] = el;
                      }}
                      type="button"
                      tabIndex={curKeyIdx === activeIdx ? 0 : -1}
                      aria-disabled={isCanvasWriteBlocked || undefined}
                      title={readOnlyKeyTitle}
                      className={`ipa-key ${cfg.wide ? 'wide' : ''} ${isCombining(cfg.sym) ? 'diacritic' : ''} ${
                        isMicroGlyph(cfg.sym) ? 'micro-glyph' : ''
                      } ${cfg.tiebar ? 'tiebar' : ''}${isCanvasWriteBlocked ? ' is-readonly' : ''}`}
                      onMouseEnter={() => inspectSymbol(cfg.sym)}
                      onFocus={() => {
                        setActiveGroupKeyIdx((prev) =>
                          prev[groupKey] === curKeyIdx ? prev : { ...prev, [groupKey]: curKeyIdx }
                        );
                        inspectSymbol(cfg.sym);
                      }}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleKeyPress(cfg.sym, cfg.tiebar)}
                      onKeyDown={(e) =>
                        handleGroupKeyDown(e, groupKey, curKeyIdx, totalClickableKeys)
                      }
                    >
                      <span>{displayGlyph(cfg.sym)}</span>
                      {cfg.sub && <span className="ipa-key-sub">{cfg.sub}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      {ipaFloating && (
        <div
          className="ipa-dock-resizer"
          role="separator"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-label="调整音标盘大小"
          aria-valuemin={FLOAT_MIN_WIDTH}
          aria-valuemax={floatBounds.maxWidth}
          aria-valuenow={floatBounds.width}
          aria-valuetext={`${floatBounds.width} × ${floatBounds.height}`}
          title="拖拽或点击切换尺寸预设，方向键微调大小"
          onPointerDown={handleResizeCorner}
          onClick={handleResizeClick}
          onKeyDown={handleResizeKeyDown}
        />
      )}
    </section>
  );

  if (ipaFloating && typeof document !== 'undefined' && document.body) {
    return createPortal(dockNode, document.body);
  }
  return dockNode;
};
