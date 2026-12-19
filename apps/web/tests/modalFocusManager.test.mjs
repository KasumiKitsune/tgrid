import test from 'node:test';
import assert from 'node:assert/strict';

import {
  focusInitialElement,
  getOpenModalCount,
  getTabbableElements,
  handleFocusTrapKeyDown,
  isTopmostOpenModal,
  registerOpenModal,
  unregisterOpenModal
} from '../src/utils/modalFocusManager.ts';

/**
 * Lightweight mock DOM environment for testing modal focus & inert helpers under Node.js.
 */
function createMockDom() {
  let activeElement = null;

  class MockElement {
    constructor(tagName, opts = {}) {
      this.tagName = tagName.toUpperCase();
      this.attrs = new Map();
      this.children = [];
      this.parentNode = null;
      this.isConnected = opts.isConnected ?? true;
      this.tabIndex = opts.tabIndex ?? (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A'].includes(this.tagName) ? 0 : -1);
      this.disabled = Boolean(opts.disabled);
      this.inert = Boolean(opts.inert);
      this.open = Boolean(opts.open);
      this.style = { display: opts.display ?? 'block', visibility: opts.visibility ?? 'visible' };
      this.visibleRects = opts.visibleRects ?? [{ width: 10, height: 10 }];
      this.classListSet = new Set((opts.className ?? '').split(/\s+/).filter(Boolean));
      this.id = opts.id ?? '';
      if (opts.attrs) {
        for (const [k, v] of Object.entries(opts.attrs)) {
          this.attrs.set(k, v);
        }
      }
      if (opts.disabled) this.attrs.set('disabled', '');
      if (opts.inert) this.attrs.set('inert', '');
      if (opts.hidden) this.attrs.set('hidden', '');
      if (opts.tabindex !== undefined) {
        this.attrs.set('tabindex', String(opts.tabindex));
        this.tabIndex = Number(opts.tabindex);
      }
      if (opts.autofocus) this.attrs.set('autofocus', '');
    }

    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    hasAttribute(name) {
      return this.attrs.has(name);
    }

    getAttribute(name) {
      return this.attrs.has(name) ? this.attrs.get(name) : null;
    }

    setAttribute(name, value) {
      this.attrs.set(name, String(value));
      if (name === 'inert') this.inert = true;
    }

    removeAttribute(name) {
      this.attrs.delete(name);
      if (name === 'inert') this.inert = false;
    }

    focus() {
      if (!this.isConnected || this.inert || this.hasAttribute('inert')) return;
      activeElement = this;
    }

    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    getClientRects() {
      return this.visibleRects;
    }

    matches(selector) {
      const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
      return parts.some((part) => {
        if (part === ':disabled') return this.disabled || this.hasAttribute('disabled');
        if (part === '[inert]') return this.inert || this.hasAttribute('inert');
        if (part === '[hidden]') return this.hasAttribute('hidden');
        if (part === '[autofocus]') return this.hasAttribute('autofocus');
        if (part === '[tabindex]') return this.hasAttribute('tabindex');
        if (part.startsWith('.')) {
          const classes = part.slice(1).split('.');
          return classes.every((c) => this.classListSet.has(c));
        }
        if (part === 'dialog.tg-modal-shell' || part === 'dialog.tg-modal-shell[open]') {
          const isShell = this.tagName === 'DIALOG' && this.classListSet.has('tg-modal-shell');
          return part.includes('[open]') ? isShell && this.open : isShell;
        }
        if (part.startsWith('button')) return this.tagName === 'BUTTON' && !this.disabled;
        if (part.startsWith('input')) return this.tagName === 'INPUT' && !this.disabled;
        if (part.startsWith('a[href]')) return this.tagName === 'A' && this.hasAttribute('href');
        return false;
      });
    }

    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }

    querySelectorAll(selector) {
      const results = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) results.push(child);
          walk(child);
        }
      };
      walk(this);
      return results;
    }

    compareDocumentPosition(other) {
      // Flatten root tree to determine following/preceding
      let root = this;
      while (root.parentNode) root = root.parentNode;
      const flat = [];
      const walk = (n) => {
        flat.push(n);
        for (const c of n.children) walk(c);
      };
      walk(root);
      const a = flat.indexOf(this);
      const b = flat.indexOf(other);
      if (a < b) return 4; // DOCUMENT_POSITION_FOLLOWING
      if (a > b) return 2; // DOCUMENT_POSITION_PRECEDING
      return 0;
    }
  }

  const body = new MockElement('BODY');
  const mockDocument = {
    body,
    get activeElement() {
      return activeElement;
    },
    set activeElement(el) {
      activeElement = el;
    },
    querySelectorAll(selector) {
      return body.querySelectorAll(selector);
    }
  };
  const mockWindow = {
    getComputedStyle(el) {
      return el.style;
    }
  };

  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const prevHTMLElement = globalThis.HTMLElement;

  globalThis.document = mockDocument;
  globalThis.window = mockWindow;
  globalThis.HTMLElement = MockElement;

  const restore = () => {
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
    globalThis.HTMLElement = prevHTMLElement;
  };

  return { MockElement, body, mockDocument, restore };
}

test('getTabbableElements filters disabled, hidden, inert, negative tabindex and orders positive tabindex first', () => {
  const { MockElement, body, restore } = createMockDom();
  try {
    const dialog = body.appendChild(new MockElement('DIALOG', { className: 'tg-modal-shell', open: true }));
    const btn1 = dialog.appendChild(new MockElement('BUTTON', { id: 'btn1' }));
    dialog.appendChild(new MockElement('BUTTON', { id: 'disabled-btn', disabled: true }));
    dialog.appendChild(new MockElement('BUTTON', { id: 'hidden-btn', display: 'none' }));
    dialog.appendChild(new MockElement('BUTTON', { id: 'zero-rect-btn', visibleRects: [] }));
    dialog.appendChild(new MockElement('DIV', { id: 'neg-tab', tabindex: -1 }));
    const inertWrap = dialog.appendChild(new MockElement('DIV', { inert: true }));
    inertWrap.appendChild(new MockElement('BUTTON', { id: 'inside-inert' }));
    const region = dialog.appendChild(new MockElement('DIV', { id: 'scroll-region', tabindex: 0 }));
    const posBtn = dialog.appendChild(new MockElement('BUTTON', { id: 'pos-tab', tabindex: 2 }));
    const posBtn1 = dialog.appendChild(new MockElement('BUTTON', { id: 'pos-tab-1', tabindex: 1 }));

    const tabbables = getTabbableElements(dialog);
    assert.deepEqual(
      tabbables.map((el) => el.id),
      ['pos-tab-1', 'pos-tab', 'btn1', 'scroll-region']
    );
    assert.equal(btn1.id, 'btn1');
    assert.equal(region.id, 'scroll-region');
    assert.equal(posBtn.id, 'pos-tab');
    assert.equal(posBtn1.id, 'pos-tab-1');
  } finally {
    restore();
  }
});

test('focusInitialElement prioritizes initialFocusEl, autofocus, first tabbable, then dialog fallback', () => {
  const { MockElement, body, mockDocument, restore } = createMockDom();
  try {
    const dialog = body.appendChild(new MockElement('DIALOG', { className: 'tg-modal-shell', open: true, tabindex: -1 }));
    const btn1 = dialog.appendChild(new MockElement('BUTTON', { id: 'first' }));
    const autoBtn = dialog.appendChild(new MockElement('BUTTON', { id: 'auto', autofocus: true }));
    const customBtn = dialog.appendChild(new MockElement('BUTTON', { id: 'custom' }));

    // 1. Explicit initialFocusEl wins
    focusInitialElement(dialog, customBtn);
    assert.equal(mockDocument.activeElement, customBtn);

    // 2. Autofocus wins when no initialFocusEl and activeElement is outside dialog
    mockDocument.activeElement = body;
    focusInitialElement(dialog, null);
    assert.equal(mockDocument.activeElement, autoBtn);

    // 3. First tabbable wins when no autofocus
    autoBtn.removeAttribute('autofocus');
    mockDocument.activeElement = body;
    focusInitialElement(dialog, null);
    assert.equal(mockDocument.activeElement, btn1);

    // 4. Dialog itself wins when there are no tabbable children
    const emptyDialog = body.appendChild(new MockElement('DIALOG', { className: 'tg-modal-shell', open: true, tabindex: -1 }));
    mockDocument.activeElement = body;
    focusInitialElement(emptyDialog, null);
    assert.equal(mockDocument.activeElement, emptyDialog);
  } finally {
    restore();
  }
});

test('handleFocusTrapKeyDown wraps Tab and Shift+Tab within dialog and pulls escaped focus back', () => {
  const { MockElement, body, mockDocument, restore } = createMockDom();
  try {
    const outsideBtn = body.appendChild(new MockElement('BUTTON', { id: 'outside' }));
    const dialog = body.appendChild(new MockElement('DIALOG', { className: 'tg-modal-shell', open: true, tabindex: -1 }));
    const card = dialog.appendChild(new MockElement('DIV', { id: 'card', tabindex: -1 }));
    const first = card.appendChild(new MockElement('BUTTON', { id: 'first' }));
    const middle = card.appendChild(new MockElement('BUTTON', { id: 'middle' }));
    const last = card.appendChild(new MockElement('BUTTON', { id: 'last' }));

    const makeKeyEvent = (shiftKey = false) => {
      let prevented = false;
      return {
        key: 'Tab',
        shiftKey,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        }
      };
    };

    // Shift+Tab from first -> wraps to last
    mockDocument.activeElement = first;
    const ev1 = makeKeyEvent(true);
    handleFocusTrapKeyDown(ev1, dialog);
    assert.equal(ev1.defaultPrevented, true);
    assert.equal(mockDocument.activeElement, last);

    // Tab from last -> wraps to first
    mockDocument.activeElement = last;
    const ev2 = makeKeyEvent(false);
    handleFocusTrapKeyDown(ev2, dialog);
    assert.equal(ev2.defaultPrevented, true);
    assert.equal(mockDocument.activeElement, first);

    // Tab from middle -> does not prevent default (lets browser move naturally)
    mockDocument.activeElement = middle;
    const ev3 = makeKeyEvent(false);
    handleFocusTrapKeyDown(ev3, dialog);
    assert.equal(ev3.defaultPrevented, false);

    // Shift+Tab from non-tabbable card container preceding first -> wraps to last
    mockDocument.activeElement = card;
    const ev4 = makeKeyEvent(true);
    handleFocusTrapKeyDown(ev4, dialog);
    assert.equal(ev4.defaultPrevented, true);
    assert.equal(mockDocument.activeElement, last);

    // Focus escaped outside dialog -> Tab pulls to first, Shift+Tab pulls to last
    mockDocument.activeElement = outsideBtn;
    const ev5 = makeKeyEvent(false);
    handleFocusTrapKeyDown(ev5, dialog);
    assert.equal(ev5.defaultPrevented, true);
    assert.equal(mockDocument.activeElement, first);

    mockDocument.activeElement = outsideBtn;
    const ev6 = makeKeyEvent(true);
    handleFocusTrapKeyDown(ev6, dialog);
    assert.equal(ev6.defaultPrevented, true);
    assert.equal(mockDocument.activeElement, last);
  } finally {
    restore();
  }
});

test('registerOpenModal / unregisterOpenModal manages background inertness and nested modal stack without disabling chrome or floating IPA overlays', () => {
  const { MockElement, body, restore } = createMockDom();
  try {
    const app = body.appendChild(new MockElement('DIV', { id: 'app' }));
    const tabbar = app.appendChild(new MockElement('DIV', { className: 'tabbar' }));
    const ribbon = app.appendChild(new MockElement('DIV', { className: 'ribbon-bar' }));
    const workspace = app.appendChild(new MockElement('DIV', { className: 'workspace-body' }));
    const statusBar = app.appendChild(new MockElement('FOOTER', { className: 'app-status-bar' }));
    const floatingDock = body.appendChild(new MockElement('SECTION', { className: 'ipa-dock open floating' }));
    const ipaPopover = body.appendChild(new MockElement('DIV', { className: 'ipa-popover visible' }));

    const modal1 = body.appendChild(new MockElement('DIALOG', { className: 'tg-modal-shell', open: true }));
    const modal2 = body.appendChild(new MockElement('DIALOG', { className: 'tg-modal-shell', open: true }));

    registerOpenModal(modal1);
    assert.equal(getOpenModalCount(), 1);
    assert.equal(isTopmostOpenModal(modal1), true);
    assert.equal(workspace.hasAttribute('inert'), true);
    assert.equal(workspace.getAttribute('aria-hidden'), 'true');
    assert.equal(ribbon.hasAttribute('inert'), true);
    assert.equal(ribbon.getAttribute('aria-hidden'), 'true');
    // Chrome and floating IPA overlays must remain interactive
    assert.equal(tabbar.hasAttribute('inert'), false);
    assert.equal(statusBar.hasAttribute('inert'), false);
    assert.equal(floatingDock.hasAttribute('inert'), false);
    assert.equal(ipaPopover.hasAttribute('inert'), false);

    // Nested modal2 opens on top of modal1
    registerOpenModal(modal2);
    assert.equal(getOpenModalCount(), 2);
    assert.equal(isTopmostOpenModal(modal2), true);
    assert.equal(isTopmostOpenModal(modal1), false);
    assert.equal(modal1.hasAttribute('inert'), true);
    assert.equal(modal1.getAttribute('aria-hidden'), 'true');
    assert.equal(modal2.hasAttribute('inert'), false);

    // Closing modal2 restores modal1 while keeping workspace inert
    unregisterOpenModal(modal2);
    assert.equal(getOpenModalCount(), 1);
    assert.equal(isTopmostOpenModal(modal1), true);
    assert.equal(modal1.hasAttribute('inert'), false);
    assert.equal(modal1.getAttribute('aria-hidden'), null);
    assert.equal(workspace.hasAttribute('inert'), true);

    // Closing modal1 clears inert and aria-hidden from workspace and ribbon
    unregisterOpenModal(modal1);
    assert.equal(getOpenModalCount(), 0);
    assert.equal(workspace.hasAttribute('inert'), false);
    assert.equal(workspace.getAttribute('aria-hidden'), null);
    assert.equal(ribbon.hasAttribute('inert'), false);
    assert.equal(ribbon.getAttribute('aria-hidden'), null);
  } finally {
    restore();
  }
});

test('ModalShell traps Tab in capture phase and Topbar guards stopPropagation while a modal is open', async () => {
  const { readFileSync } = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const modalShellSrc = readFileSync(path.resolve(dir, '../src/components/ModalShell.tsx'), 'utf8');
  const topbarSrc = readFileSync(path.resolve(dir, '../src/components/Topbar.tsx'), 'utf8');

  assert.match(
    modalShellSrc,
    /window\.addEventListener\('keydown',\s*onWindowKeyDownCapture,\s*true\)/,
    'ModalShell must trap Tab in the capture phase'
  );
  assert.match(
    modalShellSrc,
    /window\.addEventListener\('keydown',\s*onWindowKeyDown\)/,
    'ModalShell must keep Escape handling in the bubble phase'
  );
  assert.match(
    topbarSrc,
    /getOpenModalCount\(\)\s*===\s*0/,
    'Topbar .tabstrip-area must not stopPropagation on Tab when a modal is open'
  );

  // Runtime check: focus inside non-inert .tabstrip-area is pulled back into topmost open modal on Tab
  const { MockElement, body, mockDocument, restore } = createMockDom();
  try {
    const app = body.appendChild(new MockElement('DIV', { className: 'app-shell' }));
    const tabstrip = app.appendChild(new MockElement('DIV', { className: 'tabstrip-area' }));
    const tabBtn = tabstrip.appendChild(new MockElement('BUTTON', { id: 'tab-1' }));
    const dialog = body.appendChild(new MockElement('DIALOG', { className: 'tg-modal-shell', open: true }));
    const modalFirst = dialog.appendChild(new MockElement('BUTTON', { id: 'modal-first' }));
    const modalLast = dialog.appendChild(new MockElement('BUTTON', { id: 'modal-last' }));

    registerOpenModal(dialog);
    mockDocument.activeElement = tabBtn;

    let prevented = false;
    handleFocusTrapKeyDown(
      {
        key: 'Tab',
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        }
      },
      dialog
    );
    assert.equal(prevented, true);
    assert.equal(mockDocument.activeElement, modalFirst);

    mockDocument.activeElement = tabBtn;
    prevented = false;
    handleFocusTrapKeyDown(
      {
        key: 'Tab',
        shiftKey: true,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        }
      },
      dialog
    );
    assert.equal(prevented, true);
    assert.equal(mockDocument.activeElement, modalLast);

    unregisterOpenModal(dialog);
  } finally {
    restore();
  }
});
