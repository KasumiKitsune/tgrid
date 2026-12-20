import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '../src');

function readSrc(relPath) {
  return fs.readFileSync(path.join(SRC_DIR, relPath), 'utf8');
}

test('editor.css allows .transportbar to wrap cleanly below 420px while preserving 38px min-height', () => {
  const css = readSrc('styles/editor.css');

  const tbMatch = css.match(/\.transportbar\s*\{([^}]+)\}/);
  assert.ok(tbMatch, 'editor.css must define .transportbar');
  const tbBlock = tbMatch[1];
  assert.match(tbBlock, /height\s*:\s*auto;/, '.transportbar must use height: auto for reflow');
  assert.match(tbBlock, /min-height\s*:\s*38px;/, '.transportbar must preserve min-height: 38px on desktop');
  assert.match(tbBlock, /flex-wrap\s*:\s*wrap;/, '.transportbar must allow flex-wrap: wrap');
  assert.match(tbBlock, /container-name\s*:\s*transportbar;/, '.transportbar must remain a named container');

  const cqMatch = css.match(/@container\s+transportbar\s*\(max-width:\s*420px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(cqMatch, 'editor.css must define @container transportbar (max-width: 420px)');
  const cqBlock = cqMatch[1];
  assert.match(cqBlock, /\.transportbar\s+\.transport-left\s*\{[^}]*flex\s*:\s*1\s+1\s+100%/);
  assert.match(cqBlock, /\.transportbar\s+\.audio-meta\s*\{[^}]*flex\s*:\s*1\s+1\s+100%/);
  assert.match(cqBlock, /\.transportbar\s+\.audio-meta\s*\{[^}]*flex-wrap\s*:\s*wrap/);
});

test('ribbon.css sizes overflow and scroll controls to >=24px while keeping 28px .ribbon-tabrow', () => {
  const css = readSrc('styles/ribbon.css');

  const tabrowMatch = css.match(/\.ribbon-tabrow\s*\{([^}]+)\}/);
  assert.ok(tabrowMatch, 'ribbon.css must define .ribbon-tabrow');
  assert.match(tabrowMatch[1], /height\s*:\s*28px;/, '.ribbon-tabrow must stay at 28px height');

  const scrollBtnMatch = css.match(/\.ribbon-bar\s+button\.ribbon-tab-scroll-btn\s*\{([^}]+)\}/);
  assert.ok(scrollBtnMatch, 'ribbon.css must define .ribbon-bar button.ribbon-tab-scroll-btn');
  assert.match(scrollBtnMatch[1], /min-width\s*:\s*24px;/);
  assert.match(scrollBtnMatch[1], /min-height\s*:\s*24px;/);

  const overflowBtnMatch = css.match(/\.ribbon-bar\s+button\.ribbon-tab-overflow-btn\s*\{([^}]+)\}/);
  assert.ok(overflowBtnMatch, 'ribbon.css must define .ribbon-bar button.ribbon-tab-overflow-btn');
  assert.match(overflowBtnMatch[1], /min-width\s*:\s*24px;/);
  assert.match(overflowBtnMatch[1], /min-height\s*:\s*24px;/);
});

test('RightSidebar plugins rail button includes visible +{foldedPinCount} text in aria-label', () => {
  const tsx = readSrc('components/sidebar/RightSidebar.tsx');
  const btnMatch = tsx.match(/data-rail-tab="plugins"[\s\S]*?<\/button>/);
  assert.ok(btnMatch, 'RightSidebar.tsx must render button[data-rail-tab="plugins"]');
  const btnBlock = btnMatch[0];
  assert.match(
    btnBlock,
    /aria-label=\{\s*foldedPinCount\s*>\s*0\s*\?\s*`扩展插件 \+\$\{foldedPinCount\}/,
    'plugins rail button aria-label must include +{foldedPinCount} to match visible badge text'
  );
});
