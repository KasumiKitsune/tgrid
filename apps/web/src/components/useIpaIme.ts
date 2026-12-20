import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getPlatformBridge,
  type IpaCandidate,
  type PraatMatch
} from '../bridge/PlatformBridge';
import { splitGraphemes } from '../layout/richText';
import { matchesShortcut } from '../shortcuts/registry';
import { useEditorStore, type IpaInputMode } from '../store/useEditorStore';

const CONSONANT_BASES = new Set(
  Array.from(
    'bcdfghjklmnpqrstvwxzʈɖɟɡɢʔʡɱɳɲŋɴʙʀɾɽⱱɺɸβθðʃʒʂʐçʝɣχʁħʕʜʢɦɧʋɹɻɰʍɥɕʑɭʎʟɫɬɮɓɗᶑʄɠʛʘǀǃǂǁȶȡȵȴ'
  )
);

export function findSmartTieBarSplit(before: string): { splitAt: number } | null {
  if (!before || before.length < 2) return null;
  const gs = splitGraphemes(before);
  if (gs.length < 2) return null;
  const g1 = gs[gs.length - 2];
  const g2 = gs[gs.length - 1];
  const b1 = Array.from(g1)[0];
  const b2 = Array.from(g2)[0];
  if (
    !g1.includes('\u0361') &&
    !g1.includes('\u035C') &&
    !g2.includes('\u0361') &&
    !g2.includes('\u035C') &&
    CONSONANT_BASES.has(b1) &&
    CONSONANT_BASES.has(b2)
  ) {
    return { splitAt: before.length - g2.length };
  }
  return null;
}

export const IPA_POPOVER_PAGE_SIZE = 6;

export function isCombiningDiacritic(sym: string): boolean {
  if (!sym || sym.length === 0) return false;
  const cp = sym.codePointAt(0) || 0;
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x20d0 && cp <= 0x20ff)
  );
}

export function formatIpaDisplayGlyph(sym: string): string {
  if (!sym) return '';
  if (sym === '\u0361') return '\u25CC\u0361\u25CC';
  if (sym === '\u035C') return '\u25CC\u035C\u25CC';
  if (isCombiningDiacritic(sym)) return '\u25CC' + sym;
  return sym;
}

export function isIpaRelatedElement(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return Boolean(
    el.closest('.ipa-dock') ||
      el.closest('.ipa-popover') ||
      el.closest('.ipa-mode-pill') ||
      el.closest('.ipa-ctrl-noblur') ||
      el.closest('.context-menu')
  );
}

function isEnterKey(e: { key?: string; code?: string }): boolean {
  return e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter';
}

export type IpaEditableElement = HTMLTextAreaElement | HTMLInputElement;

export function insertTextIntoDomInput(
  el: IpaEditableElement,
  sym: string,
  isTieBar = false
): boolean {
  if (el.disabled || el.readOnly) return false;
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
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (nativeSetter) {
    nativeSetter.call(el, nextVal);
  } else {
    el.value = nextVal;
  }
  try {
    el.setSelectionRange(nextCaret, nextCaret);
  } catch {
    // ignore selection range errors on unsupported input types
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  try {
    if (document.activeElement !== el) {
      el.focus();
    }
    el.setSelectionRange(nextCaret, nextCaret);
  } catch {
    // ignore focus / selection range errors
  }
  return true;
}

export interface UseIpaImeOptions {
  textareaRef: React.RefObject<IpaEditableElement | null>;
  value: string;
  onChangeValue: (nextVal: string) => void;
  active?: boolean;
  /** When true, reads/writes directly against an uncontrolled DOM input/textarea (e.g. plugin fields) */
  uncontrolledDom?: boolean;
  onUnhandledKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
}

export interface IpaImeState {
  ipaMode: IpaInputMode;
  ipaTempEn: boolean;
  ylBuf: string;
  ylCands: IpaCandidate[];
  prPrefix: string | null;
  prMatches: PraatMatch[];
  popPage: number;
  totalPages: number;
  popIdx: number;
  showPopover: boolean;
  anchorRect: DOMRect | null;
  lastCompositionEndAtRef: React.MutableRefObject<number>;
  insertAtCaret: (sym: string, isTieBar?: boolean) => boolean;
  clearComposing: () => void;
  reset: () => void;
  resolvePendingValue: () => string;
  selectCandidate: (text: string) => void;
  stepPopPage: (delta: -1 | 1) => void;
  toggleTempEn: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  handleNativeKeyDown: (e: KeyboardEvent) => boolean;
  onKeyUp: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onBlur: () => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
}

interface QueuedKeySnapshot {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  keyCode: number;
  syntheticEvent?: React.KeyboardEvent<HTMLTextAreaElement>;
}

export function useIpaIme({
  textareaRef,
  value,
  onChangeValue,
  active = true,
  uncontrolledDom = false,
  onUnhandledKeyDown
}: UseIpaImeOptions): IpaImeState {
  const ipaMode = useEditorStore((s) => s.ipaMode);
  const cycleIpaMode = useEditorStore((s) => s.cycleIpaMode);
  const customShortcuts = useEditorStore((s) => s.customShortcuts);

  const osComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef<number>(-Infinity);
  const sessionGenRef = useRef<number>(0);
  const keyQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingOpsRef = useRef<number>(0);
  const pendingPraatOpenRef = useRef<boolean>(false);

  const valueRef = useRef(value);
  valueRef.current = value;
  const ipaModeRef = useRef(ipaMode);
  ipaModeRef.current = ipaMode;
  const activeRef = useRef(active);
  activeRef.current = active;
  const onUnhandledRef = useRef(onUnhandledKeyDown);
  onUnhandledRef.current = onUnhandledKeyDown;

  const [ipaTempEn, setIpaTempEn] = useState(false);
  const ipaTempEnRef = useRef(ipaTempEn);
  ipaTempEnRef.current = ipaTempEn;

  const [ylBuf, setYlBuf] = useState('');
  const [ylCands, setYlCands] = useState<IpaCandidate[]>([]);
  const [prPrefix, setPrPrefix] = useState<string | null>(null);
  const [prMatches, setPrMatches] = useState<PraatMatch[]>([]);
  const [popPage, setPopPage] = useState(0);
  const [popIdx, setPopIdx] = useState(0);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);

  const ylBufRef = useRef(ylBuf);
  ylBufRef.current = ylBuf;
  const ylCandsRef = useRef(ylCands);
  ylCandsRef.current = ylCands;
  const prPrefixRef = useRef(prPrefix);
  prPrefixRef.current = prPrefix;
  const prMatchesRef = useRef(prMatches);
  prMatchesRef.current = prMatches;
  const popPageRef = useRef(popPage);
  popPageRef.current = popPage;
  const popIdxRef = useRef(popIdx);
  popIdxRef.current = popIdx;

  const refreshAnchorRect = useCallback(() => {
    const el = textareaRef.current;
    if (el) {
      setAnchorRect(el.getBoundingClientRect());
    }
  }, [textareaRef]);

  const clearBuffersOnly = useCallback(() => {
    setYlBuf('');
    setYlCands((prev) => (prev.length === 0 ? prev : []));
    setPrPrefix(null);
    setPrMatches((prev) => (prev.length === 0 ? prev : []));
    setPopPage(0);
    setPopIdx(0);
    ylBufRef.current = '';
    ylCandsRef.current = [];
    prPrefixRef.current = null;
    prMatchesRef.current = [];
    popPageRef.current = 0;
    popIdxRef.current = 0;
    pendingPraatOpenRef.current = false;
  }, []);

  const clearComposing = useCallback(() => {
    sessionGenRef.current += 1;
    keyQueueRef.current = Promise.resolve();
    pendingOpsRef.current = 0;
    clearBuffersOnly();
  }, [clearBuffersOnly]);

  const reset = useCallback(() => {
    sessionGenRef.current += 1;
    keyQueueRef.current = Promise.resolve();
    pendingOpsRef.current = 0;
    osComposingRef.current = false;
    lastCompositionEndAtRef.current = -Infinity;
    clearBuffersOnly();
  }, [clearBuffersOnly]);

  const totalItems = ylBuf ? ylCands.length : prPrefix !== null ? prMatches.length : 0;
  const totalPages = Math.max(1, Math.ceil(totalItems / IPA_POPOVER_PAGE_SIZE));

  const stepPopPage = useCallback((delta: -1 | 1) => {
    const len = ylBufRef.current
      ? ylCandsRef.current.length
      : prPrefixRef.current !== null
        ? prMatchesRef.current.length
        : 0;
    const pages = Math.max(1, Math.ceil(len / IPA_POPOVER_PAGE_SIZE));
    const nextPage = Math.max(0, Math.min(pages - 1, popPageRef.current + delta));
    popPageRef.current = nextPage;
    popIdxRef.current = 0;
    setPopPage(nextPage);
    setPopIdx(0);
  }, []);

  // Reset composing buffers, session generation, OS IME guard & temporary English toggle if mode/activity changes
  useEffect(() => {
    reset();
    setIpaTempEn(false);
    ipaTempEnRef.current = false;
  }, [ipaMode, active, reset]);

  useEffect(() => {
    const onWindowBlur = () => {
      osComposingRef.current = false;
    };
    window.addEventListener('blur', onWindowBlur);
    return () => window.removeEventListener('blur', onWindowBlur);
  }, []);

  const showPopover = Boolean(active && (ylBuf || prPrefix !== null));

  // Keep popover anchored if the viewport resizes or a scroll container moves
  useEffect(() => {
    if (!showPopover) return;
    refreshAnchorRect();
    const onRelayout = () => refreshAnchorRect();
    window.addEventListener('resize', onRelayout);
    window.addEventListener('scroll', onRelayout, true);
    return () => {
      window.removeEventListener('resize', onRelayout);
      window.removeEventListener('scroll', onRelayout, true);
    };
  }, [showPopover, refreshAnchorRect]);

  const insertAtCaretWithGen = useCallback(
    (sym: string, expectedGen: number, isTieBar = false): boolean => {
      if (expectedGen !== sessionGenRef.current) return false;
      const el = textareaRef.current;
      if (!el) return false;
      if (uncontrolledDom) {
        const ok = insertTextIntoDomInput(el, sym, isTieBar);
        if (ok) {
          valueRef.current = el.value ?? '';
          onChangeValue(valueRef.current);
        }
        return ok;
      }
      const curVal = valueRef.current;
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
      valueRef.current = nextVal;
      onChangeValue(nextVal);
      requestAnimationFrame(() => {
        if (expectedGen !== sessionGenRef.current || !textareaRef.current) return;
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextCaret, nextCaret);
      });
      return true;
    },
    [textareaRef, onChangeValue, uncontrolledDom]
  );

  const insertAtCaret = useCallback(
    (sym: string, isTieBar = false): boolean => {
      return insertAtCaretWithGen(sym, sessionGenRef.current, isTieBar);
    },
    [insertAtCaretWithGen]
  );

  const selectCandidate = useCallback(
    (text: string) => {
      const gen = sessionGenRef.current;
      insertAtCaretWithGen(text, gen);
      clearComposing();
    },
    [insertAtCaretWithGen, clearComposing]
  );

  const resolvePendingValue = useCallback((): string => {
    const el = textareaRef.current;
    const curVal = uncontrolledDom && el ? (el.value ?? '') : valueRef.current;
    const buf = ylBufRef.current;
    const cands = ylCandsRef.current;
    const pfx = prPrefixRef.current;
    let commitStr = '';
    if (buf && cands.length > 0) {
      const globalIdx = popPageRef.current * IPA_POPOVER_PAGE_SIZE + popIdxRef.current;
      commitStr = cands[globalIdx]?.text || cands[0].text;
    } else if (pfx !== null) {
      commitStr = '\\' + pfx;
    }
    if (!commitStr) return curVal;
    if (el) {
      const start = el.selectionStart ?? curVal.length;
      const end = el.selectionEnd ?? curVal.length;
      return curVal.slice(0, start) + commitStr + curVal.slice(end);
    }
    return curVal + commitStr;
  }, [textareaRef, uncontrolledDom]);

  const toggleTempEn = useCallback(() => {
    const gen = sessionGenRef.current;
    if (ylBufRef.current && ylCandsRef.current.length > 0) {
      const gIdx = popPageRef.current * IPA_POPOVER_PAGE_SIZE + popIdxRef.current;
      insertAtCaretWithGen(ylCandsRef.current[gIdx]?.text || ylCandsRef.current[0].text, gen);
    }
    clearComposing();
    const afterGen = sessionGenRef.current;
    setIpaTempEn((v) => {
      const next = !v;
      ipaTempEnRef.current = next;
      return next;
    });
    requestAnimationFrame(() => {
      if (afterGen !== sessionGenRef.current) return;
      textareaRef.current?.focus();
    });
  }, [insertAtCaretWithGen, clearComposing, textareaRef]);

  const forwardUnhandled = useCallback(
    (snap: QueuedKeySnapshot, gen: number) => {
      if (gen !== sessionGenRef.current) return;
      const handler = onUnhandledRef.current;
      if (!handler || !snap.syntheticEvent) return;
      const el = textareaRef.current;
      if (snap.syntheticEvent.currentTarget || !el) {
        handler(snap.syntheticEvent);
        return;
      }
      const patched = Object.create(snap.syntheticEvent) as React.KeyboardEvent<HTMLTextAreaElement>;
      Object.defineProperty(patched, 'currentTarget', { value: el, configurable: true });
      handler(patched);
    },
    [textareaRef]
  );

  const processKeyStepAsync = useCallback(
    async (snap: QueuedKeySnapshot, gen: number) => {
      if (gen !== sessionGenRef.current || !activeRef.current) return;

      const curMode = ipaModeRef.current;
      const curTempEn = ipaTempEnRef.current;
      const curYlBuf = ylBufRef.current;
      const curYlCands = ylCandsRef.current;
      const curPrPrefix = prPrefixRef.current;
      const curPrMatches = prMatchesRef.current;
      const curPopPage = popPageRef.current;
      const curPopIdx = popIdxRef.current;

      const isPopOpen = Boolean(curYlBuf || curPrPrefix !== null);
      const popListLen = curYlBuf ? curYlCands.length : curPrPrefix !== null ? curPrMatches.length : 0;
      const curTotalPages = Math.max(1, Math.ceil(popListLen / IPA_POPOVER_PAGE_SIZE));

      // Alt + 1..6 quick candidate selection
      if (isPopOpen && popListLen > 0 && snap.altKey && !snap.ctrlKey && !snap.metaKey) {
        const digit =
          snap.key >= '1' && snap.key <= '6'
            ? parseInt(snap.key, 10)
            : /^Digit[1-6]$/.test(snap.code)
              ? parseInt(snap.code.slice(5), 10)
              : 0;
        if (digit >= 1 && digit <= IPA_POPOVER_PAGE_SIZE) {
          const targetIdx = curPopPage * IPA_POPOVER_PAGE_SIZE + (digit - 1);
          if (curYlBuf && curYlCands[targetIdx]) {
            insertAtCaretWithGen(curYlCands[targetIdx].text, gen);
            clearBuffersOnly();
            return;
          }
          if (curPrPrefix !== null && curPrMatches[targetIdx]) {
            insertAtCaretWithGen(curPrMatches[targetIdx].ch, gen);
            clearBuffersOnly();
            return;
          }
        }
      }

      if (isPopOpen) {
        if (snap.key === 'Escape') {
          clearBuffersOnly();
          return;
        }
        if (snap.key === 'ArrowDown' || snap.key === 'ArrowUp') {
          if (popListLen > 0) {
            let cur =
              curPopPage * IPA_POPOVER_PAGE_SIZE +
              curPopIdx +
              (snap.key === 'ArrowDown' ? 1 : -1);
            if (cur < 0) cur = popListLen - 1;
            if (cur >= popListLen) cur = 0;
            const nextPage = Math.floor(cur / IPA_POPOVER_PAGE_SIZE);
            const nextIdx = cur % IPA_POPOVER_PAGE_SIZE;
            popPageRef.current = nextPage;
            popIdxRef.current = nextIdx;
            setPopPage(nextPage);
            setPopIdx(nextIdx);
            return;
          }
        }
        if (snap.key === 'PageDown' || snap.key === 'PageUp') {
          if (popListLen > 0) {
            const nextPage =
              snap.key === 'PageDown'
                ? Math.min(curTotalPages - 1, curPopPage + 1)
                : Math.max(0, curPopPage - 1);
            popPageRef.current = nextPage;
            popIdxRef.current = 0;
            setPopPage(nextPage);
            setPopIdx(0);
            return;
          }
        }
        if (isEnterKey(snap) && (snap.ctrlKey || snap.metaKey) && !snap.altKey) {
          const raw = curYlBuf ? curYlBuf : '\\' + (curPrPrefix ?? '');
          clearBuffersOnly();
          if (raw) insertAtCaretWithGen(raw, gen);
          return;
        }
        if (
          (snap.key === ' ' && !snap.altKey && !snap.ctrlKey && !snap.metaKey) ||
          (isEnterKey(snap) && !snap.ctrlKey && !snap.metaKey && !snap.shiftKey && !snap.altKey)
        ) {
          if (
            isEnterKey(snap) &&
            (snap.keyCode === 229 || performance.now() - lastCompositionEndAtRef.current < 80)
          ) {
            return;
          }
          const globalIdx = curPopPage * IPA_POPOVER_PAGE_SIZE + curPopIdx;
          if (curYlBuf && curYlCands[globalIdx]) {
            insertAtCaretWithGen(curYlCands[globalIdx].text, gen);
            clearBuffersOnly();
          } else if (curPrPrefix !== null && curPrMatches[globalIdx]) {
            insertAtCaretWithGen(curPrMatches[globalIdx].ch, gen);
            clearBuffersOnly();
          }
          return;
        }
        if (snap.key === 'Backspace') {
          if (curYlBuf) {
            const nextBuf = curYlBuf.slice(0, -1);
            if (!nextBuf) {
              clearBuffersOnly();
            } else {
              ylBufRef.current = nextBuf;
              setYlBuf(nextBuf);
              const cands = await getPlatformBridge().getYunlongCandidates(nextBuf);
              if (gen !== sessionGenRef.current) return;
              ylCandsRef.current = cands;
              setYlCands(cands);
              popPageRef.current = 0;
              popIdxRef.current = 0;
              setPopPage(0);
              setPopIdx(0);
              refreshAnchorRect();
            }
          } else if (curPrPrefix !== null) {
            if (curPrPrefix === '') {
              clearBuffersOnly();
            } else {
              prPrefixRef.current = '';
              setPrPrefix('');
              const ms = await getPlatformBridge().getPraatMatches();
              if (gen !== sessionGenRef.current) return;
              prMatchesRef.current = ms;
              setPrMatches(ms);
              popPageRef.current = 0;
              popIdxRef.current = 0;
              setPopPage(0);
              setPopIdx(0);
              refreshAnchorRect();
            }
          }
          return;
        }
      }

      // Yunlong / Praat \xx character interception
      if (!snap.ctrlKey && !snap.metaKey && !snap.altKey && snap.key.length === 1 && !curTempEn) {
        if (curMode === 'yunlong') {
          if (
            curYlBuf &&
            (snap.key === '-' || snap.key === '=') &&
            curTotalPages > 1 &&
            !curYlCands.some((c) => c.suffix.startsWith(snap.key))
          ) {
            const nextPage =
              snap.key === '-'
                ? Math.max(0, curPopPage - 1)
                : Math.min(curTotalPages - 1, curPopPage + 1);
            popPageRef.current = nextPage;
            popIdxRef.current = 0;
            setPopPage(nextPage);
            setPopIdx(0);
            return;
          }

          refreshAnchorRect();
          const res = await getPlatformBridge().stepYunlongChar(curYlBuf, snap.key);
          if (gen !== sessionGenRef.current) return;
          if (res.action === 'passthrough') {
            insertAtCaretWithGen(snap.key, gen);
            clearBuffersOnly();
          } else if (res.action === 'commit' || res.action === 'commit_and_literal') {
            if (res.commit) insertAtCaretWithGen(res.commit, gen);
            clearBuffersOnly();
          } else if (res.action === 'compose' || res.action === 'commit_and_compose') {
            if (res.commit) insertAtCaretWithGen(res.commit, gen);
            ylBufRef.current = res.buffer;
            setYlBuf(res.buffer);
            const cands = await getPlatformBridge().getYunlongCandidates(res.buffer);
            if (gen !== sessionGenRef.current) return;
            ylCandsRef.current = cands;
            setYlCands(cands);
            popPageRef.current = 0;
            popIdxRef.current = 0;
            setPopPage(0);
            setPopIdx(0);
            refreshAnchorRect();
          }
          return;
        }

        if (curMode === 'praat') {
          if (curPrPrefix === null && snap.key === '\\') {
            refreshAnchorRect();
            prPrefixRef.current = '';
            setPrPrefix('');
            pendingPraatOpenRef.current = false;
            const ms = await getPlatformBridge().getPraatMatches();
            if (gen !== sessionGenRef.current) return;
            prMatchesRef.current = ms;
            setPrMatches(ms);
            popPageRef.current = 0;
            popIdxRef.current = 0;
            setPopPage(0);
            setPopIdx(0);
            return;
          }
          if (curPrPrefix === '') {
            if (snap.key === '\\') {
              clearBuffersOnly();
              insertAtCaretWithGen('\\', gen);
              return;
            }
            refreshAnchorRect();
            prPrefixRef.current = snap.key;
            setPrPrefix(snap.key);
            const ms = await getPlatformBridge().getPraatMatches(snap.key);
            if (gen !== sessionGenRef.current) return;
            if (ms.length === 0) {
              insertAtCaretWithGen('\\' + snap.key, gen);
              clearBuffersOnly();
            } else {
              prMatchesRef.current = ms;
              setPrMatches(ms);
              popPageRef.current = 0;
              popIdxRef.current = 0;
              setPopPage(0);
              setPopIdx(0);
            }
            return;
          }
          if (curPrPrefix !== null && curPrPrefix.length === 1) {
            if (
              (snap.key === '-' || snap.key === '=') &&
              curTotalPages > 1 &&
              !curPrMatches.some((m) => m.code[1] === snap.key)
            ) {
              const nextPage =
                snap.key === '-'
                  ? Math.max(0, curPopPage - 1)
                  : Math.min(curTotalPages - 1, curPopPage + 1);
              popPageRef.current = nextPage;
              popIdxRef.current = 0;
              setPopPage(nextPage);
              setPopIdx(0);
              return;
            }
            if (snap.key === '\\') {
              insertAtCaretWithGen('\\' + curPrPrefix, gen);
              refreshAnchorRect();
              prPrefixRef.current = '';
              setPrPrefix('');
              const ms = await getPlatformBridge().getPraatMatches();
              if (gen !== sessionGenRef.current) return;
              prMatchesRef.current = ms;
              setPrMatches(ms);
              popPageRef.current = 0;
              popIdxRef.current = 0;
              setPopPage(0);
              setPopIdx(0);
              return;
            }
            const seq = '\\' + curPrPrefix + snap.key;
            const dec = await getPlatformBridge().decodePraatTrigraphs(seq);
            if (gen !== sessionGenRef.current) return;
            insertAtCaretWithGen(dec.changed ? dec.text : seq, gen);
            clearBuffersOnly();
            return;
          }
          // Non-prefixed character in praat mode that arrived while a prior sequence just completed:
          // insert literally since browser default was prevented when enqueued.
          insertAtCaretWithGen(snap.key, gen);
          return;
        }
      }

      forwardUnhandled(snap, gen);
    },
    [clearBuffersOnly, forwardUnhandled, insertAtCaretWithGen, refreshAnchorRect]
  );

  const enqueueKeyStep = useCallback(
    (snap: QueuedKeySnapshot) => {
      const gen = sessionGenRef.current;
      pendingOpsRef.current += 1;
      keyQueueRef.current = keyQueueRef.current
        .then(async () => {
          await processKeyStepAsync(snap, gen);
        })
        .catch(() => {})
        .finally(() => {
          if (gen === sessionGenRef.current && pendingOpsRef.current > 0) {
            pendingOpsRef.current -= 1;
          }
        });
    },
    [processKeyStepAsync]
  );

  const processKeyDownEvent = useCallback(
    (
      e: React.KeyboardEvent<HTMLTextAreaElement> | KeyboardEvent,
      syntheticEvent?: React.KeyboardEvent<HTMLTextAreaElement>
    ): boolean => {
      const nativeComposing = Boolean(
        ('nativeEvent' in e ? e.nativeEvent.isComposing : e.isComposing) || e.keyCode === 229
      );
      if (nativeComposing) return false;
      if (osComposingRef.current) {
        if (e.ctrlKey || e.metaKey || !activeRef.current) {
          osComposingRef.current = false;
        } else {
          return false;
        }
      }

      const curMode = ipaModeRef.current;
      const curTempEn = ipaTempEnRef.current;

      if (matchesShortcut('ipa-cycle', e, customShortcuts)) {
        e.preventDefault();
        e.stopPropagation();
        clearComposing();
        cycleIpaMode();
        return true;
      }

      if (curMode !== 'off' && matchesShortcut('ipa-temp-en', e, customShortcuts)) {
        e.preventDefault();
        e.stopPropagation();
        toggleTempEn();
        return true;
      }

      const snap: QueuedKeySnapshot = {
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        keyCode: e.keyCode,
        syntheticEvent
      };

      const hasInFlight = pendingOpsRef.current > 0;
      const curYlBuf = ylBufRef.current;
      const curYlCands = ylCandsRef.current;
      const curPrPrefix = prPrefixRef.current;
      const curPrMatches = prMatchesRef.current;
      const isPopOpen = Boolean(curYlBuf || curPrPrefix !== null);

      // If an earlier IME key is still awaiting IPC, serialize all follow-up editing/commit keys
      // behind it in the queue so fast typing (e.g. char + Tab/Enter/Space/Backspace) never races or leaks!
      if (hasInFlight && curMode !== 'off' && !curTempEn) {
        e.preventDefault();
        if (
          uncontrolledDom ||
          e.key === 'Escape' ||
          e.key === 'Tab' ||
          isEnterKey(e) ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown'
        ) {
          e.stopPropagation();
        }
        enqueueKeyStep(snap);
        return true;
      }

      // Synchronous popover navigation & selection when queue is idle
      if (isPopOpen) {
        const popListLen = curYlBuf ? curYlCands.length : curPrPrefix !== null ? curPrMatches.length : 0;
        if (popListLen > 0 && e.altKey && !e.ctrlKey && !e.metaKey) {
          const digit =
            e.key >= '1' && e.key <= '6'
              ? parseInt(e.key, 10)
              : /^Digit[1-6]$/.test(e.code)
                ? parseInt(e.code.slice(5), 10)
                : 0;
          if (digit >= 1 && digit <= IPA_POPOVER_PAGE_SIZE) {
            const targetIdx = popPageRef.current * IPA_POPOVER_PAGE_SIZE + (digit - 1);
            if ((curYlBuf && curYlCands[targetIdx]) || (curPrPrefix !== null && curPrMatches[targetIdx])) {
              e.preventDefault();
              if (uncontrolledDom) e.stopPropagation();
              void processKeyStepAsync(snap, sessionGenRef.current);
              return true;
            }
          }
        }

        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          clearComposing();
          return true;
        }
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'PageDown' || e.key === 'PageUp') && popListLen > 0) {
          e.preventDefault();
          if (uncontrolledDom) e.stopPropagation();
          void processKeyStepAsync(snap, sessionGenRef.current);
          return true;
        }
        if (isEnterKey(e) && (e.ctrlKey || e.metaKey) && !e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          void processKeyStepAsync(snap, sessionGenRef.current);
          return true;
        }
        if (
          (e.key === ' ' && !e.altKey && !e.ctrlKey && !e.metaKey) ||
          (isEnterKey(e) && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey)
        ) {
          e.preventDefault();
          if (uncontrolledDom) e.stopPropagation();
          void processKeyStepAsync(snap, sessionGenRef.current);
          return true;
        }
        if (e.key === 'Backspace') {
          e.preventDefault();
          if (uncontrolledDom) e.stopPropagation();
          enqueueKeyStep(snap);
          return true;
        }
      }

      // Printable character interception in Yunlong / Praat modes
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 && !curTempEn) {
        if (curMode === 'yunlong') {
          e.preventDefault();
          if (uncontrolledDom) e.stopPropagation();
          enqueueKeyStep(snap);
          return true;
        }
        if (curMode === 'praat') {
          if (curPrPrefix !== null || pendingPraatOpenRef.current || e.key === '\\') {
            e.preventDefault();
            if (uncontrolledDom) e.stopPropagation();
            if (curPrPrefix === null && e.key === '\\') {
              pendingPraatOpenRef.current = true;
            }
            enqueueKeyStep(snap);
            return true;
          }
        }
      }

      if (syntheticEvent) {
        onUnhandledKeyDown?.(syntheticEvent);
      }
      return false;
    },
    [
      clearComposing,
      customShortcuts,
      cycleIpaMode,
      enqueueKeyStep,
      onUnhandledKeyDown,
      processKeyStepAsync,
      toggleTempEn,
      uncontrolledDom
    ]
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      processKeyDownEvent(e, e);
    },
    [processKeyDownEvent]
  );

  const handleNativeKeyDown = useCallback(
    (e: KeyboardEvent): boolean => {
      return processKeyDownEvent(e, undefined);
    },
    [processKeyDownEvent]
  );

  const onKeyUp = useCallback((_e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Bare Shift toggle intentionally removed to avoid conflicts with OS IME switching
  }, []);

  const onBlur = useCallback(() => {
    osComposingRef.current = false;
  }, []);

  const onCompositionStart = useCallback(() => {
    osComposingRef.current = true;
    clearComposing();
  }, [clearComposing]);

  const onCompositionEnd = useCallback(() => {
    osComposingRef.current = false;
    lastCompositionEndAtRef.current = performance.now();
  }, []);

  return useMemo(
    () => ({
      ipaMode,
      ipaTempEn,
      ylBuf,
      ylCands,
      prPrefix,
      prMatches,
      popPage,
      totalPages,
      popIdx,
      showPopover,
      anchorRect,
      lastCompositionEndAtRef,
      insertAtCaret,
      clearComposing,
      reset,
      resolvePendingValue,
      selectCandidate,
      stepPopPage,
      toggleTempEn,
      onKeyDown,
      handleNativeKeyDown,
      onKeyUp,
      onBlur,
      onCompositionStart,
      onCompositionEnd
    }),
    [
      ipaMode,
      ipaTempEn,
      ylBuf,
      ylCands,
      prPrefix,
      prMatches,
      popPage,
      totalPages,
      popIdx,
      showPopover,
      anchorRect,
      insertAtCaret,
      clearComposing,
      reset,
      resolvePendingValue,
      selectCandidate,
      stepPopPage,
      toggleTempEn,
      onKeyDown,
      handleNativeKeyDown,
      onKeyUp,
      onBlur,
      onCompositionStart,
      onCompositionEnd
    ]
  );
}
