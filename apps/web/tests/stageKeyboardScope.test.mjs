import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SHORTCUT_GROUPS,
  isEditableTarget,
  isInteractiveTarget,
  isStageKeyboardScope
} from '../src/shortcuts/registry.ts';

function makeMockElement({
  tagName = 'DIV',
  attrs = {},
  isContentEditable = false,
  parent = null,
  matchesSelector = null
} = {}) {
  const el = {
    tagName: tagName.toUpperCase(),
    isContentEditable,
    parentElement: parent,
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) && attrs[name] !== null;
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    closest(selector) {
      if (typeof matchesSelector === 'function' && matchesSelector(selector)) {
        return el;
      }
      if (parent && typeof parent.closest === 'function') {
        return parent.closest(selector);
      }
      return null;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentElement ?? null;
      }
      return false;
    }
  };
  return el;
}

test('isInteractiveTarget matches native interactive and editable elements', () => {
  assert.equal(isInteractiveTarget(makeMockElement({ tagName: 'BUTTON' })), true);
  assert.equal(isInteractiveTarget(makeMockElement({ tagName: 'SUMMARY' })), true);
  assert.equal(isInteractiveTarget(makeMockElement({ tagName: 'INPUT' })), true);
  assert.equal(isInteractiveTarget(makeMockElement({ tagName: 'SELECT' })), true);
  assert.equal(isInteractiveTarget(makeMockElement({ tagName: 'TEXTAREA' })), true);
  assert.equal(
    isInteractiveTarget(makeMockElement({ tagName: 'A', attrs: { href: 'https://example.com' } })),
    true
  );
  assert.equal(
    isInteractiveTarget(makeMockElement({ tagName: 'DIV', isContentEditable: true })),
    true
  );
  assert.equal(
    isInteractiveTarget(makeMockElement({ tagName: 'DIV', attrs: { contenteditable: 'true' } })),
    true
  );
  assert.equal(
    isInteractiveTarget(makeMockElement({ tagName: 'DIV', attrs: { contenteditable: '' } })),
    true
  );
  assert.equal(
    isInteractiveTarget(
      makeMockElement({ tagName: 'DIV', attrs: { contenteditable: 'plaintext-only' } })
    ),
    true
  );
});

test('isInteractiveTarget matches all required ARIA widget roles', () => {
  const roles = [
    'button',
    'link',
    'tab',
    'menuitem',
    'checkbox',
    'radio',
    'switch',
    'slider',
    'combobox',
    'listbox',
    'option'
  ];

  for (const role of roles) {
    assert.equal(
      isInteractiveTarget(makeMockElement({ tagName: 'DIV', attrs: { role } })),
      true,
      `expected role="${role}" to be interactive`
    );
    assert.equal(
      isInteractiveTarget(makeMockElement({ tagName: 'SPAN', attrs: { role: role.toUpperCase() } })),
      true,
      `expected case-insensitive role="${role}" to be interactive`
    );
  }
});

test('isInteractiveTarget matches descendants inside interactive controls via closest()', () => {
  const button = makeMockElement({
    tagName: 'BUTTON',
    matchesSelector: (sel) => sel.includes('button')
  });
  const iconSpan = makeMockElement({ tagName: 'SPAN', parent: button });
  const textNode = { parentElement: iconSpan };

  assert.equal(isInteractiveTarget(iconSpan), true);
  assert.equal(isInteractiveTarget(textNode), true);
});

test('isInteractiveTarget returns false for non-interactive elements and anchors without href', () => {
  assert.equal(isInteractiveTarget(null), false);
  assert.equal(isInteractiveTarget(undefined), false);
  assert.equal(isInteractiveTarget(makeMockElement({ tagName: 'MAIN', attrs: { id: 'stage' } })), false);
  assert.equal(isInteractiveTarget(makeMockElement({ tagName: 'BODY' })), false);
  assert.equal(isInteractiveTarget(makeMockElement({ tagName: 'DIV' })), false);
  assert.equal(isInteractiveTarget(makeMockElement({ tagName: 'SPAN' })), false);
  assert.equal(isInteractiveTarget(makeMockElement({ tagName: 'A' })), false);
  assert.equal(
    isInteractiveTarget(makeMockElement({ tagName: 'DIV', attrs: { role: 'region' } })),
    false
  );
  assert.equal(
    isInteractiveTarget(makeMockElement({ tagName: 'MAIN', attrs: { role: 'main' } })),
    false
  );
  // isEditableTarget remains focused on text entry controls only
  assert.equal(isEditableTarget(makeMockElement({ tagName: 'BUTTON' })), false);
});

test('isStageKeyboardScope allows stage/body focus and blocks focused interactive or sidebar controls', () => {
  const body = makeMockElement({ tagName: 'BODY' });
  const docEl = makeMockElement({ tagName: 'HTML' });
  const stage = makeMockElement({ tagName: 'MAIN', attrs: { id: 'stage' }, parent: body });
  const svgCanvas = makeMockElement({ tagName: 'SVG', parent: stage });
  const stageButton = makeMockElement({ tagName: 'BUTTON', parent: stage });
  const toolbarButton = makeMockElement({ tagName: 'BUTTON', parent: body });
  const sidebarTab = makeMockElement({ tagName: 'DIV', attrs: { role: 'tab' }, parent: body });
  const sidebarSlider = makeMockElement({ tagName: 'DIV', attrs: { role: 'slider' }, parent: body });
  const sidebarList = makeMockElement({ tagName: 'DIV', attrs: { tabindex: '0' }, parent: body });

  // Focus on #stage or non-interactive descendant inside #stage -> allowed
  assert.equal(
    isStageKeyboardScope({
      stageEl: stage,
      eventTarget: stage,
      activeElement: stage,
      body,
      documentElement: docEl
    }),
    true
  );
  assert.equal(
    isStageKeyboardScope({
      stageEl: stage,
      eventTarget: svgCanvas,
      activeElement: svgCanvas,
      body,
      documentElement: docEl
    }),
    true
  );

  // Focus on body / documentElement / null (e.g., Safari after clicking a button) -> allowed
  assert.equal(
    isStageKeyboardScope({
      stageEl: stage,
      eventTarget: body,
      activeElement: body,
      body,
      documentElement: docEl
    }),
    true
  );
  assert.equal(
    isStageKeyboardScope({
      stageEl: stage,
      eventTarget: docEl,
      activeElement: null,
      body,
      documentElement: docEl
    }),
    true
  );

  // Focus on toolbar button, sidebar tab, sidebar slider, or button inside #stage -> blocked
  for (const ctrl of [toolbarButton, sidebarTab, sidebarSlider, stageButton]) {
    assert.equal(
      isStageKeyboardScope({
        stageEl: stage,
        eventTarget: ctrl,
        activeElement: ctrl,
        body,
        documentElement: docEl
      }),
      false
    );
  }

  // Event target on body while activeElement is still a focused button -> blocked
  assert.equal(
    isStageKeyboardScope({
      stageEl: stage,
      eventTarget: body,
      activeElement: toolbarButton,
      body,
      documentElement: docEl
    }),
    false
  );

  // Focus on a focusable non-interactive container outside #stage (e.g., sidebar panel) -> blocked
  assert.equal(
    isStageKeyboardScope({
      stageEl: stage,
      eventTarget: sidebarList,
      activeElement: sidebarList,
      body,
      documentElement: docEl
    }),
    false
  );
});

test('shortcut help descriptions document arrow keys for stage navigation and Tab for control focus', () => {
  const playbackGroup = SHORTCUT_GROUPS.find((g) => g.id === 'playback-nav');
  assert.ok(playbackGroup, 'playback-nav shortcut group should exist');

  const navHoriz = playbackGroup.entries.find((entry) => entry.id === 'nav-horizontal');
  const navTab = playbackGroup.entries.find((entry) => entry.id === 'nav-tab');

  assert.ok(navHoriz, 'nav-horizontal entry should exist');
  assert.ok(navTab, 'nav-tab entry should exist');
  assert.match(navHoriz.description || '', /方向键/);
  assert.match(navHoriz.description || '', /Tab/);
  assert.match(navTab.description || '', /控件焦点/);
  assert.match(navTab.description || '', /方向键/);
});

test('ScoreStage.tsx has no activeElement.blur() in Space handlers, no global Tab trap, and focusable #stage', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const scoreStagePath = path.resolve(__dirname, '../src/components/ScoreStage.tsx');
  const src = fs.readFileSync(scoreStagePath, 'utf8');

  assert.equal(
    src.includes('document.activeElement.blur()'),
    false,
    'ScoreStage.tsx must not call document.activeElement.blur()'
  );
  assert.equal(
    /if\s*\(\s*e\.key\s*===\s*'Tab'\s*&&\s*!e\.altKey\s*\)/.test(src),
    false,
    'ScoreStage.tsx must not globally intercept Tab / Shift+Tab in window keydown'
  );
  assert.match(
    src,
    /<main[\s\S]*?id="stage"[\s\S]*?tabIndex=\{0\}[\s\S]*?aria-label=/,
    '<main id="stage"> must have tabIndex={0} and aria-label'
  );
});
