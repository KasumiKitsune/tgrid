import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(__dirname, '../src');

function readSrc(relPath) {
  return fs.readFileSync(path.join(WEB_SRC, relPath), 'utf8');
}

test('RightSidebar, CorpusSidebar, LegendDock, Toast, and RibbonBar adopt useInertCollapse without dynamic tabIndex hacks', () => {
  const targets = [
    'components/sidebar/RightSidebar.tsx',
    'components/CorpusSidebar.tsx',
    'components/LegendDock.tsx',
    'components/Toast.tsx',
    'components/RibbonBar.tsx'
  ];

  for (const rel of targets) {
    const src = readSrc(rel);
    assert.match(
      src,
      /useInertCollapse/,
      `${rel} must adopt the shared useInertCollapse hook`
    );
    assert.doesNotMatch(
      src,
      /tabIndex=\{\s*(?:effectiveOpen|sidebarOpen|legendOpen|!ribbonCollapsed)\s*\?\s*0\s*:\s*-1\s*\}/,
      `${rel} should rely on native inert instead of per-control tabIndex={open ? 0 : -1}`
    );
  }
});

test('Toast keeps outer role="status" aria-live="polite" container non-inert and clears stale action in store', () => {
  const toastSrc = readSrc('components/Toast.tsx');
  assert.match(toastSrc, /role="status"/);
  assert.match(toastSrc, /aria-live="polite"/);
  assert.match(toastSrc, /setAriaHidden:\s*false/);
  assert.doesNotMatch(toastSrc, /aria-hidden=/);

  const storeSrc = readSrc('store/useEditorStore.ts');
  assert.match(storeSrc, /toastCleanupTimeout/);
  assert.match(storeSrc, /visible:\s*false,\s*action:\s*null/);
});

test('editor.css, corpus.css, and ribbon.css apply delayed visibility: hidden transitions to collapsed panes', () => {
  const editorCss = readSrc('styles/editor.css');
  const corpusCss = readSrc('styles/corpus.css');
  const ribbonCss = readSrc('styles/ribbon.css');

  assert.match(editorCss, /\.collapsible-pane\.is-collapsed,\s*\.collapsible-pane\[inert\]\s*\{[\s\S]*?visibility:\s*hidden;/);
  assert.match(editorCss, /\.legend-dock\s*\{[\s\S]*?visibility:\s*hidden;[\s\S]*?visibility\s+0s\s+linear\s+220ms;/);
  assert.match(editorCss, /\.legend-dock\.visible\s*\{[\s\S]*?visibility:\s*visible;[\s\S]*?visibility\s+0s\s+linear\s+0s;/);
  assert.match(editorCss, /\.toast\s*\{[\s\S]*?visibility:\s*hidden;[\s\S]*?visibility\s+0s\s+linear\s+180ms;/);
  assert.match(editorCss, /\.toast\.visible\s*\{[\s\S]*?visibility:\s*visible;[\s\S]*?visibility\s+0s\s+linear\s+0s;/);
  assert.match(editorCss, /\.sidebar-pane\s*\{[\s\S]*?visibility:\s*visible;[\s\S]*?visibility\s+0s\s+linear\s+0s;/);
  assert.match(editorCss, /\.right-sidebar:not\(\.open\)\s+\.sidebar-pane\s*\{[\s\S]*?visibility:\s*hidden;[\s\S]*?visibility\s+0s\s+linear\s+220ms;/);

  assert.match(corpusCss, /\.corpus-pane\s*\{[\s\S]*?visibility:\s*visible;[\s\S]*?visibility\s+0s\s+linear\s+0s;/);
  assert.match(corpusCss, /\.corpus-sidebar:not\(\.open\)\s+\.corpus-pane\s*\{[\s\S]*?visibility:\s*hidden;[\s\S]*?visibility\s+0s\s+linear\s+220ms;/);

  assert.match(ribbonCss, /\.ribbon-panel-shell\s*\{[\s\S]*?visibility:\s*visible;[\s\S]*?visibility\s+0s\s+linear\s+0s;/);
  assert.match(ribbonCss, /\.ribbon-panel-shell\.is-collapsed\s*\{[\s\S]*?visibility:\s*hidden;[\s\S]*?visibility\s+0s\s+linear\s+160ms;/);
});
