const TABBABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'audio[controls]',
  'video[controls]',
  '[contenteditable]:not([contenteditable="false"])',
  'details > summary:first-of-type',
  '[tabindex]'
].join(',');

interface SavedInertState {
  hadInertAttr: boolean;
  prevInertProp: boolean;
  prevAriaHidden: string | null;
}

const openModalStack: HTMLDialogElement[] = [];
const managedInertElements = new Map<HTMLElement, SavedInertState>();

function isElementHiddenOrInert(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.hasAttribute('hidden')) return true;
  if (typeof el.matches === 'function') {
    try {
      if (el.matches(':disabled')) return true;
    } catch {
      // ignore unsupported selector in minimal DOM mocks
    }
  }
  if (typeof el.closest === 'function') {
    if (el.closest('[inert]') || el.closest('[hidden]')) return true;
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return true;
    }
  }
  if (typeof el.getClientRects === 'function') {
    if (el.getClientRects().length === 0) return true;
  }
  return false;
}

function isSkippedRadio(el: HTMLElement, container: HTMLElement): boolean {
  if (
    typeof HTMLInputElement !== 'undefined' &&
    el instanceof HTMLInputElement &&
    el.type === 'radio' &&
    el.name
  ) {
    if (el.checked) return false;
    const scope = el.form ?? container;
    const radios = scope.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    let firstEnabled: HTMLInputElement | null = null;
    for (const r of radios) {
      if (r.name !== el.name || r.disabled) continue;
      if (r.checked) return true;
      if (!firstEnabled) firstEnabled = r;
    }
    if (firstEnabled && firstEnabled !== el) return true;
  }
  return false;
}

/**
 * Returns all visible, enabled, non-inert tabbable elements inside `container`
 * in sequential keyboard navigation order (positive tabindexes first, then 0 in DOM order).
 */
export function getTabbableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR));
  const items: Array<{ el: HTMLElement; tabIndex: number; order: number }> = [];

  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i];
    const attr = el.getAttribute('tabindex');
    if (attr !== null) {
      const parsed = Number.parseInt(attr, 10);
      if (Number.isNaN(parsed) || parsed < 0) continue;
    }
    if (el.tabIndex < 0) continue;
    if (isElementHiddenOrInert(el)) continue;
    if (isSkippedRadio(el, container)) continue;

    items.push({ el, tabIndex: el.tabIndex > 0 ? el.tabIndex : 0, order: i });
  }

  items.sort((a, b) => {
    if (a.tabIndex === b.tabIndex) return a.order - b.order;
    if (a.tabIndex === 0) return 1;
    if (b.tabIndex === 0) return -1;
    return a.tabIndex - b.tabIndex;
  });

  return items.map((item) => item.el);
}

/**
 * Focuses an element safely without scrolling the viewport.
 */
export function focusElementSafely(el: HTMLElement | null | undefined): boolean {
  if (!el || !el.isConnected) return false;
  try {
    el.focus({ preventScroll: true });
  } catch {
    try {
      el.focus();
    } catch {
      return false;
    }
  }
  return typeof document === 'undefined' ? true : document.activeElement === el;
}

/**
 * Places initial focus inside `dialog` when opened:
 * 1. `initialFocusEl` (from `initialFocusRef`) if provided and inside `dialog`
 * 2. Preserves an already-focused descendant inside `dialog` (if not `dialog` itself)
 * 3. First visible `[autofocus]` descendant inside `dialog`
 * 4. First tabbable descendant inside `dialog`
 * 5. Falls back to `dialog` itself (requires `tabIndex={-1}` on `<dialog>`)
 */
export function focusInitialElement(
  dialog: HTMLElement,
  initialFocusEl?: HTMLElement | null
): void {
  if (
    initialFocusEl &&
    initialFocusEl.isConnected &&
    dialog.contains(initialFocusEl) &&
    !isElementHiddenOrInert(initialFocusEl)
  ) {
    if (focusElementSafely(initialFocusEl)) return;
  }

  const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
  if (active && active !== dialog && dialog.contains(active) && !isElementHiddenOrInert(active)) {
    return;
  }

  const autoFocusCandidates = Array.from(dialog.querySelectorAll<HTMLElement>('[autofocus]'));
  for (const candidate of autoFocusCandidates) {
    if (!isElementHiddenOrInert(candidate) && focusElementSafely(candidate)) {
      return;
    }
  }

  const tabbables = getTabbableElements(dialog);
  if (tabbables.length > 0 && focusElementSafely(tabbables[0])) {
    return;
  }

  focusElementSafely(dialog);
}

/**
 * Intercepts `Tab` and `Shift+Tab` to wrap keyboard focus within `dialog`.
 * Caller should invoke this only for the topmost open modal dialog.
 */
export function handleFocusTrapKeyDown(e: KeyboardEvent, dialog: HTMLElement): void {
  if (e.key !== 'Tab' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;

  const tabbables = getTabbableElements(dialog);
  if (tabbables.length === 0) {
    e.preventDefault();
    focusElementSafely(dialog);
    return;
  }

  const first = tabbables[0];
  const last = tabbables[tabbables.length - 1];
  const active =
    typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;

  // If focus escaped outside the dialog, pull it back to the appropriate end.
  if (!active || !dialog.contains(active)) {
    e.preventDefault();
    focusElementSafely(e.shiftKey ? last : first);
    return;
  }

  if (tabbables.length === 1) {
    e.preventDefault();
    focusElementSafely(first);
    return;
  }

  if (e.shiftKey) {
    if (active === first || active === dialog) {
      e.preventDefault();
      focusElementSafely(last);
      return;
    }
    if (
      !tabbables.includes(active) &&
      typeof active.compareDocumentPosition === 'function' &&
      (active.compareDocumentPosition(first) & 4) !== 0
    ) {
      // `active` is a non-tabbable container preceding/wrapping `first` (e.g. `.modal-card[tabindex="-1"]`)
      e.preventDefault();
      focusElementSafely(last);
      return;
    }
  } else {
    if (active === last || active === dialog) {
      e.preventDefault();
      focusElementSafely(first);
      return;
    }
    if (
      !tabbables.includes(active) &&
      typeof last.compareDocumentPosition === 'function' &&
      (last.compareDocumentPosition(active) & 4) !== 0
    ) {
      // `active` is a non-tabbable node after `last`
      e.preventDefault();
      focusElementSafely(first);
      return;
    }
  }
}

function setElementInert(el: HTMLElement): void {
  if (!managedInertElements.has(el)) {
    managedInertElements.set(el, {
      hadInertAttr: el.hasAttribute('inert'),
      prevInertProp: Boolean((el as HTMLElement & { inert?: boolean }).inert),
      prevAriaHidden: el.getAttribute('aria-hidden')
    });
  }
  try {
    (el as HTMLElement & { inert?: boolean }).inert = true;
  } catch {
    // ignore in minimal environments
  }
  el.setAttribute('inert', '');
  el.setAttribute('aria-hidden', 'true');
}

function restoreElementInert(el: HTMLElement): void {
  const saved = managedInertElements.get(el);
  if (!saved) return;
  managedInertElements.delete(el);
  try {
    (el as HTMLElement & { inert?: boolean }).inert = saved.prevInertProp;
  } catch {
    // ignore in minimal environments
  }
  if (!saved.hadInertAttr) {
    el.removeAttribute('inert');
  }
  if (saved.prevAriaHidden === null) {
    el.removeAttribute('aria-hidden');
  } else {
    el.setAttribute('aria-hidden', saved.prevAriaHidden);
  }
}

function collectBackgroundInertTargets(): HTMLElement[] {
  if (typeof document === 'undefined') return [];

  // In TGrid's app shell, `.workspace-body` and `.ribbon-bar` sit behind the modal backdrop
  // (`top: 32px; bottom: 25px; z-index: var(--z-modal)` = 400), while `.tabbar`/`.titlebar`,
  // `.app-status-bar`, portaled `.ipa-dock.floating` (`var(--z-floating-dock)` = 440), and
  // portaled `.ipa-popover` (`var(--z-popover)` = 480) must stay visible and interactive above
  // open modals.
  const scopedTargets = Array.from(
    document.querySelectorAll<HTMLElement>('.workspace-body, .ribbon-bar')
  );
  if (scopedTargets.length > 0) {
    return scopedTargets;
  }

  // Fallback for isolated mounts / test harnesses without `.workspace-body`:
  const body = document.body;
  if (!body) return [];
  const fallback: HTMLElement[] = [];
  for (const child of Array.from(body.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const tag = child.tagName.toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE') continue;
    if (
      child.matches(
        'dialog.tg-modal-shell, .ipa-dock.floating, .ipa-popover, .tg-select-menu, .context-menu, .wlr-cselect-menu'
      )
    ) {
      continue;
    }
    fallback.push(child);
  }
  return fallback;
}

/**
 * Re-synchronizes `inert` and `aria-hidden="true"` across background workspace containers
 * and lower modals in a nested modal stack.
 */
export function syncModalInertState(): void {
  // Prune any disconnected dialogs from the stack
  for (let i = openModalStack.length - 1; i >= 0; i--) {
    if (!openModalStack[i].isConnected) {
      openModalStack.splice(i, 1);
    }
  }

  const desiredInert = new Set<HTMLElement>();
  if (openModalStack.length > 0) {
    for (const bg of collectBackgroundInertTargets()) {
      desiredInert.add(bg);
    }
    // Lower dialogs behind the topmost open dialog should also be inert
    for (let i = 0; i < openModalStack.length - 1; i++) {
      desiredInert.add(openModalStack[i]);
    }
  }

  // Restore elements that no longer need to be inert
  for (const el of Array.from(managedInertElements.keys())) {
    if (!desiredInert.has(el)) {
      restoreElementInert(el);
    }
  }

  // Apply inert to newly covered elements
  for (const el of desiredInert) {
    setElementInert(el);
  }
}

export function registerOpenModal(dialog: HTMLDialogElement): void {
  const existingIdx = openModalStack.indexOf(dialog);
  if (existingIdx !== -1) {
    openModalStack.splice(existingIdx, 1);
  }
  openModalStack.push(dialog);
  syncModalInertState();
}

export function unregisterOpenModal(dialog: HTMLDialogElement): void {
  const idx = openModalStack.indexOf(dialog);
  if (idx !== -1) {
    openModalStack.splice(idx, 1);
  }
  syncModalInertState();
}

export function isTopmostOpenModal(dialog: HTMLDialogElement): boolean {
  if (openModalStack.length > 0) {
    return openModalStack[openModalStack.length - 1] === dialog;
  }
  if (typeof document === 'undefined') return false;
  const openShells = document.querySelectorAll('dialog.tg-modal-shell[open]');
  return openShells.length > 0 && openShells[openShells.length - 1] === dialog;
}

export function getOpenModalCount(): number {
  return openModalStack.length;
}
