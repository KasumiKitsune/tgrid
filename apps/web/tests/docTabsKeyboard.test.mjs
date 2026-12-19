import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getNextFocusCandidateOnClose,
  resolvePostCloseFocusTabId,
  resolveTabNavIndex
} from '../src/utils/tabKeyboardNav.ts';

test('resolveTabNavIndex handles ArrowRight and ArrowLeft with wraparound', () => {
  assert.equal(resolveTabNavIndex(0, 3, 'ArrowRight'), 1);
  assert.equal(resolveTabNavIndex(1, 3, 'ArrowRight'), 2);
  assert.equal(resolveTabNavIndex(2, 3, 'ArrowRight'), 0);

  assert.equal(resolveTabNavIndex(2, 3, 'ArrowLeft'), 1);
  assert.equal(resolveTabNavIndex(1, 3, 'ArrowLeft'), 0);
  assert.equal(resolveTabNavIndex(0, 3, 'ArrowLeft'), 2);
});

test('resolveTabNavIndex handles Home and End keys', () => {
  assert.equal(resolveTabNavIndex(2, 4, 'Home'), 0);
  assert.equal(resolveTabNavIndex(0, 4, 'Home'), 0);
  assert.equal(resolveTabNavIndex(0, 4, 'End'), 3);
  assert.equal(resolveTabNavIndex(3, 4, 'End'), 3);
});

test('resolveTabNavIndex keeps focus on single tab without errors', () => {
  assert.equal(resolveTabNavIndex(0, 1, 'ArrowLeft'), 0);
  assert.equal(resolveTabNavIndex(0, 1, 'ArrowRight'), 0);
  assert.equal(resolveTabNavIndex(0, 1, 'Home'), 0);
  assert.equal(resolveTabNavIndex(0, 1, 'End'), 0);
});

test('resolveTabNavIndex returns null for unrelated keys or invalid bounds', () => {
  assert.equal(resolveTabNavIndex(0, 3, 'Tab'), null);
  assert.equal(resolveTabNavIndex(0, 3, 'Escape'), null);
  assert.equal(resolveTabNavIndex(0, 0, 'ArrowRight'), null);
  assert.equal(resolveTabNavIndex(-1, 3, 'ArrowRight'), null);
  assert.equal(resolveTabNavIndex(3, 3, 'ArrowLeft'), null);
});

test('getNextFocusCandidateOnClose prefers right neighbor and falls back to left neighbor', () => {
  const tabs = [{ id: 'tab-a' }, { id: 'tab-b' }, { id: 'tab-c' }];
  assert.equal(getNextFocusCandidateOnClose(tabs, 0), 'tab-b');
  assert.equal(getNextFocusCandidateOnClose(tabs, 1), 'tab-c');
  assert.equal(getNextFocusCandidateOnClose(tabs, 2), 'tab-b');
  assert.equal(getNextFocusCandidateOnClose([{ id: 'only' }], 0), null);
  assert.equal(getNextFocusCandidateOnClose(tabs, -1), null);
  assert.equal(getNextFocusCandidateOnClose(tabs, 3), null);
});

test('resolvePostCloseFocusTabId selects preferred remaining tab or active/first fallback', () => {
  const remaining = [{ id: 'tab-a' }, { id: 'tab-c' }];
  // Middle tab-b closed: preferred next is tab-c
  assert.equal(resolvePostCloseFocusTabId(remaining, 'tab-c', 'tab-a'), 'tab-c');
  // Preferred tab no longer present: falls back to activeTabId
  assert.equal(resolvePostCloseFocusTabId(remaining, 'tab-missing', 'tab-a'), 'tab-a');
  // Single tab closed and replaced with a new blank tab: falls back to activeTabId
  assert.equal(
    resolvePostCloseFocusTabId([{ id: 'tab-new' }], null, 'tab-new'),
    'tab-new'
  );
  // Active tab also missing: falls back to first remaining tab
  assert.equal(
    resolvePostCloseFocusTabId(remaining, null, 'tab-missing'),
    'tab-a'
  );
  // Empty list returns null
  assert.equal(resolvePostCloseFocusTabId([], 'tab-a', 'tab-a'), null);
});
