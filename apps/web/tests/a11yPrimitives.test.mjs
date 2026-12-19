import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');

function readWebFile(relPath) {
  return fs.readFileSync(path.join(WEB_ROOT, relPath), 'utf8');
}

test('CustomSelect uses useId, aria-labelledby (no trigger aria-label override), aria-controls, and aria-activedescendant', () => {
  const src = readWebFile('src/components/CustomSelect.tsx');
  assert.match(src, /\buseId\b/);
  assert.match(src, /aria-controls=\{open \? listboxId : undefined\}/);
  assert.match(src, /aria-activedescendant=\{activeOptionId\}/);
  assert.match(src, /aria-labelledby=\{ariaLabel \? `\$\{labelId\} \$\{valueId\}` : undefined\}/);
  assert.match(src, /<span id=\{labelId\} className="sr-only">/);
  assert.match(src, /id=\{listboxId\}/);
  assert.match(src, /id=\{getOptionId\(idx\)\}/);

  // Trigger button must not override visible selected value with aria-label
  const triggerStart = src.indexOf('ref={triggerRef}');
  assert.ok(triggerStart > 0);
  const triggerEnd = src.indexOf('</button>', triggerStart);
  const triggerBlock = src.slice(triggerStart, triggerEnd);
  assert.doesNotMatch(triggerBlock, /\baria-label=/);
});

test('FindReplaceBar and TransportBar reuse CustomSelect instead of duplicate listboxes', () => {
  const findSrc = readWebFile('src/components/FindReplaceBar.tsx');
  assert.match(findSrc, /import \{ CustomSelect/);
  assert.match(findSrc, /<CustomSelect[\s\S]*ariaLabel="查找层级范围"/);
  assert.doesNotMatch(findSrc, /role="listbox"/);

  const transportSrc = readWebFile('src/components/TransportBar.tsx');
  assert.match(transportSrc, /import \{ CustomSelect/);
  assert.match(transportSrc, /<CustomSelect[\s\S]*ariaLabel="播放倍速"/);
  assert.doesNotMatch(transportSrc, /role="listbox"/);
});

test('AccessibleMenu primitive provides menu/menuitem/separator roles, bindFloatingOverlay, roving keyboard navigation, and Escape focus restore', () => {
  const src = readWebFile('src/components/AccessibleMenu.tsx');
  assert.match(src, /bindFloatingOverlay/);
  assert.match(src, /isComposingEvent/);
  assert.match(src, /role="menu"/);
  assert.match(src, /role = 'menuitem'/);
  assert.match(src, /role="separator"/);
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', 'Escape']) {
    assert.match(src, new RegExp(`'${key}'`), `AccessibleMenu should handle ${key}`);
  }
  assert.doesNotMatch(src, /onMouseDown=\{\(e\) => e\.preventDefault\(\)\}/);
});

test('GlobalContextMenu, TabContextMenu, and RibbonBar detached popouts use AccessibleMenu', () => {
  for (const relPath of [
    'src/components/GlobalContextMenu.tsx',
    'src/components/TabContextMenu.tsx',
    'src/components/RibbonBar.tsx'
  ]) {
    const src = readWebFile(relPath);
    assert.match(src, /from '\.\/AccessibleMenu'/, `${relPath} should import AccessibleMenu`);
    assert.match(src, /<AccessibleMenu\b/, `${relPath} should render AccessibleMenu`);
    assert.match(src, /<AccessibleMenuItem\b/, `${relPath} should render AccessibleMenuItem`);
  }
});

test('Audited icon-only buttons expose explicit aria-label attributes', () => {
  const checks = [
    ['src/components/TransportBar.tsx', 'aria-label="停止并回到起点"'],
    ['src/components/ExportModal.tsx', 'aria-label="关闭"'],
    ['src/components/PosterModal.tsx', 'aria-label="关闭"'],
    ['src/components/sidebar/SettingsPanel.tsx', 'aria-label="收窄宽度"'],
    ['src/components/sidebar/SettingsPanel.tsx', 'aria-label="加宽宽度"'],
    ['src/components/FloatingActionBar.tsx', 'aria-label="快速播放"'],
    ['src/components/FloatingActionBar.tsx', 'aria-label="打开右侧属性栏"'],
    ['src/components/FloatingActionBar.tsx', 'aria-label="折叠为极窄迷你条"']
  ];
  for (const [relPath, expected] of checks) {
    const src = readWebFile(relPath);
    assert.ok(src.includes(expected), `${relPath} should include ${expected}`);
  }
});

test('Static packages.html and packages.js select uses aria-labelledby, option ids, aria-controls, and aria-activedescendant', () => {
  const html = readWebFile('public/packages.html');
  assert.match(html, /<span class="sr-only" id="speechLangFieldLabel">选择语种<\/span>/);
  assert.match(
    html,
    /class="cselect-trigger"[^>]*aria-labelledby="speechLangFieldLabel speechLangCode speechLangLabel"/
  );
  assert.doesNotMatch(html, /class="cselect-trigger"[^>]*aria-label="选择语种"/);
  assert.match(html, /id="speechLangListbox"\s+role="listbox"/);
  for (const optId of [
    'speechLangOpt-auto',
    'speechLangOpt-zh',
    'speechLangOpt-en',
    'speechLangOpt-ja',
    'speechLangOpt-ipa'
  ]) {
    assert.ok(html.includes(`id="${optId}"`), `packages.html should include id="${optId}"`);
  }

  const js = readWebFile('public/packages.js');
  assert.match(js, /setAttribute\('aria-controls', speechLangMenu\.id\)/);
  assert.match(js, /setAttribute\('aria-activedescendant', opt\.id\)/);
  assert.match(js, /removeAttribute\('aria-controls'\)/);
  assert.match(js, /removeAttribute\('aria-activedescendant'\)/);
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', 'Escape']) {
    assert.match(js, new RegExp(`'${key}'`), `packages.js should handle ${key}`);
  }
});
