import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_ROOT = path.resolve(__dirname, '..');
const STYLES_DIR = path.resolve(__dirname, '../src/styles');
const BUILTIN_PLUGINS_DIR = path.resolve(__dirname, '../src/plugins/builtin');

// Runtime CSS custom properties injected dynamically via inline styles or @tgrid/icons.
const RUNTIME_CUSTOM_PROPERTIES = new Set([
  '--corpus-sidebar-w',
  '--sidebar-w',
  '--split-pct',
  '--rw-pct',
  '--sp-range-pct',
  '--tg-range-pct',
  '--psl-pct',
  '--tgi-stroke',
  '--tgi-stroke-muted',
  '--tgi-stroke-hover',
]);

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripDataUrls(css) {
  return css.replace(/url\(["']?data:[^)]+\)/g, 'url()');
}

function listStylesheets() {
  return fs
    .readdirSync(STYLES_DIR)
    .filter((f) => f.endsWith('.css'))
    .sort();
}

function walkCssFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkCssFiles(full));
    } else if (entry.name.endsWith('.css')) {
      out.push(full);
    }
  }
  return out.sort();
}

function listAllStylesheetEntries() {
  const coreEntries = listStylesheets().map((f) => ({
    label: f,
    fullPath: path.join(STYLES_DIR, f),
    isTokens: f === 'tokens.css',
  }));
  const pluginEntries = walkCssFiles(BUILTIN_PLUGINS_DIR).map((fullPath) => ({
    label: path.relative(WEB_ROOT, fullPath),
    fullPath,
    isTokens: false,
  }));
  return [...coreEntries, ...pluginEntries];
}

function parseRootTokens(tokensCss) {
  const clean = stripCssComments(tokensCss);
  const rootMatch = clean.match(/:root\s*\{([\s\S]*?)\}/);
  assert.ok(rootMatch, 'tokens.css must define a :root block');
  const map = new Map();
  for (const m of rootMatch[1].matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g)) {
    map.set(m[1], m[2].trim());
  }
  return map;
}

function collectAllDefinedCustomProps(entries) {
  const defined = new Set();
  for (const entry of entries) {
    const clean = stripCssComments(fs.readFileSync(entry.fullPath, 'utf8'));
    for (const m of clean.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
      defined.add(m[1]);
    }
  }
  return defined;
}

function extractSelectorBlock(css, selector) {
  const clean = stripCssComments(css);
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]+)\\}`, 'm');
  const m = clean.match(re);
  return m ? m[1] : null;
}

test('tokens.css defines complete semantic color, z-index, typography, and 4px spacing scales', () => {
  const tokensRaw = fs.readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf8');
  const tokens = parseRootTokens(tokensRaw);

  // Required semantic green, shared blue tints, and semantic border tokens
  const requiredColorTokens = [
    '--accent-green',
    '--accent-green-soft',
    '--accent-green-border',
    '--accent-blue',
    '--accent-blue-vivid',
    '--accent-blue-hover',
    '--accent-blue-soft',
    '--accent-blue-tint',
    '--accent-blue-border',
    '--accent-blue-border-soft',
    '--accent-amber-border',
    '--accent-amber-border-strong',
    '--accent-red-border',
    '--accent-red-border-soft',
  ];
  for (const name of requiredColorTokens) {
    assert.ok(tokens.has(name), `tokens.css must define ${name}`);
  }

  // Required layered z-index scale tokens
  const requiredZTokens = [
    '--z-base',
    '--z-chrome',
    '--z-sidebar',
    '--z-floating',
    '--z-dropdown',
    '--z-modal',
    '--z-select',
    '--z-context-menu',
    '--z-popover',
    '--z-toast',
    '--z-tooltip',
  ];
  for (const name of requiredZTokens) {
    assert.ok(tokens.has(name), `tokens.css must define ${name}`);
    assert.match(tokens.get(name), /^-?\d+$/, `${name} must be an integer`);
  }

  // Verify strict layering order: base < chrome < sidebar < floating < dropdown < modal < select < popover < toast < tooltip
  const orderedLayers = [
    '--z-base',
    '--z-chrome',
    '--z-sidebar',
    '--z-floating',
    '--z-dropdown',
    '--z-modal',
    '--z-select',
    '--z-popover',
    '--z-toast',
    '--z-tooltip',
  ];
  for (let i = 1; i < orderedLayers.length; i++) {
    const prev = Number(tokens.get(orderedLayers[i - 1]));
    const curr = Number(tokens.get(orderedLayers[i]));
    assert.ok(
      prev < curr,
      `Expected ${orderedLayers[i - 1]} (${prev}) < ${orderedLayers[i]} (${curr})`
    );
  }

  // Typography scale: discrete integer px values only (zero sub-pixel)
  const textTokens = [...tokens.entries()].filter(([k]) => k.startsWith('--text-'));
  assert.ok(textTokens.length >= 6, 'tokens.css must define a discrete --text-* typography scale');
  for (const [k, v] of textTokens) {
    assert.match(v, /^\d+px$/, `${k} must be an integer px value, got "${v}"`);
  }

  // 4px spacing scale
  const spaceTokens = [...tokens.entries()].filter(
    ([k]) => k.startsWith('--space-') && k !== '--space-hairline'
  );
  assert.ok(spaceTokens.length >= 6, 'tokens.css must define a 4px --space-* scale');
  for (const [k, v] of spaceTokens) {
    const m = v.match(/^(\d+)px$/);
    assert.ok(m, `${k} must be an integer px value, got "${v}"`);
    assert.equal(Number(m[1]) % 4, 0, `${k} (${v}) must be a multiple of 4px`);
  }

  // ::selection must use var(--ink) and var(--bg-bar)
  const selectionBlock = extractSelectorBlock(tokensRaw, '::selection');
  assert.ok(selectionBlock, 'tokens.css must define ::selection');
  assert.match(selectionBlock, /background\s*:\s*var\(--ink\)/);
  assert.match(selectionBlock, /color\s*:\s*var\(--bg-bar\)/);
});

test('all 13 application stylesheets and built-in plugin stylesheets have zero hardcoded hex/rgb/rgba/hsl color literals', () => {
  const coreFiles = listStylesheets().filter((f) => f !== 'tokens.css');
  assert.equal(coreFiles.length, 13, 'Expected 13 application stylesheets alongside tokens.css');

  const pluginCss = walkCssFiles(BUILTIN_PLUGINS_DIR);
  assert.ok(pluginCss.length >= 3, 'Expected built-in plugin stylesheets under src/plugins/builtin');

  const entries = listAllStylesheetEntries().filter((e) => !e.isTokens);
  const violations = [];
  for (const entry of entries) {
    const clean = stripDataUrls(stripCssComments(fs.readFileSync(entry.fullPath, 'utf8')));
    for (const m of clean.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
      violations.push(`${entry.label}: hardcoded hex "${m[0]}"`);
    }
    for (const m of clean.matchAll(/\b(?:rgba?|hsla?)\([^)]+\)/g)) {
      violations.push(`${entry.label}: hardcoded color function "${m[0]}"`);
    }
  }

  assert.deepEqual(violations, [], `Found hardcoded color literals:\n${violations.slice(0, 20).join('\n')}`);
});

test('all stylesheets reference only defined CSS custom properties and zero color fallbacks', () => {
  const entries = listAllStylesheetEntries();
  const defined = collectAllDefinedCustomProps(entries);
  const violations = [];

  for (const entry of entries) {
    const clean = stripDataUrls(stripCssComments(fs.readFileSync(entry.fullPath, 'utf8')));
    for (const m of clean.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\)/g)) {
      const varName = m[1];
      const fallback = m[2]?.trim();
      if (!defined.has(varName) && !RUNTIME_CUSTOM_PROPERTIES.has(varName)) {
        violations.push(`${entry.label}: undefined CSS variable "${varName}"`);
      }
      if (fallback && /#[0-9a-fA-F]{3,8}|\b(?:rgba?|hsla?)\(/.test(fallback)) {
        violations.push(`${entry.label}: hardcoded color fallback in var(${varName}, ${fallback})`);
      }
    }
  }

  assert.deepEqual(violations, [], `Found invalid CSS variable usages:\n${violations.slice(0, 20).join('\n')}`);
});

test('all z-index declarations use var(--z-*) tokens with no 2600 collision and no raw 9999', () => {
  const entries = listAllStylesheetEntries().filter((e) => !e.isTokens);
  const violations = [];

  for (const entry of entries) {
    const clean = stripCssComments(fs.readFileSync(entry.fullPath, 'utf8'));
    for (const m of clean.matchAll(/\bz-index\s*:\s*([^;{}]+);/g)) {
      const val = m[1].trim();
      if (!/^var\(--z-[a-z0-9-]+\)(\s*!important)?$/.test(val)) {
        violations.push(`${entry.label}: non-tokenized z-index "${val}"`);
      }
    }
  }
  assert.deepEqual(violations, [], `Found raw z-index declarations:\n${violations.slice(0, 20).join('\n')}`);

  // Regression check for the specific formerly colliding/outlier selectors
  const tokens = parseRootTokens(fs.readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf8'));
  const stylePanelCss = fs.readFileSync(path.join(STYLES_DIR, 'stylePanel.css'), 'utf8');
  const editorCss = fs.readFileSync(path.join(STYLES_DIR, 'editor.css'), 'utf8');
  const prefsCss = fs.readFileSync(path.join(STYLES_DIR, 'preferences.css'), 'utf8');

  const popoverBlock = extractSelectorBlock(stylePanelCss, '.sp-color-popover');
  const selectBlock = extractSelectorBlock(editorCss, '.tg-select-menu');
  const qtipBlock = extractSelectorBlock(prefsCss, '.pref-qtip-portal');

  const popoverVar = popoverBlock?.match(/z-index\s*:\s*var\((--z-[a-z0-9-]+)\)/)?.[1];
  const selectVar = selectBlock?.match(/z-index\s*:\s*var\((--z-[a-z0-9-]+)\)/)?.[1];
  const qtipVar = qtipBlock?.match(/z-index\s*:\s*var\((--z-[a-z0-9-]+)\)/)?.[1];

  assert.ok(popoverVar, '.sp-color-popover must use a --z-* token');
  assert.ok(selectVar, '.tg-select-menu must use a --z-* token');
  assert.ok(qtipVar, '.pref-qtip-portal must use a --z-* token');

  const popoverZ = Number(tokens.get(popoverVar));
  const selectZ = Number(tokens.get(selectVar));
  const qtipZ = Number(tokens.get(qtipVar));

  assert.notEqual(popoverZ, selectZ, '.sp-color-popover and .tg-select-menu must not collide');
  assert.ok(qtipZ > popoverZ && qtipZ > selectZ, '.pref-qtip-portal tooltip must sit above popovers and select menus');
  assert.ok(qtipZ < 9999, '.pref-qtip-portal must not use raw 9999');
});

test('all font-size declarations use tokenized --text-* values with zero sub-pixel sizes', () => {
  const entries = listAllStylesheetEntries();
  const violations = [];

  for (const entry of entries) {
    const clean = stripCssComments(fs.readFileSync(entry.fullPath, 'utf8'));
    for (const m of clean.matchAll(/\bfont-size\s*:\s*([^;{}]+);/g)) {
      const val = m[1].trim();
      if (!/^var\(--text-[a-z0-9-]+\)(\s*!important)?$/.test(val)) {
        violations.push(`${entry.label}: non-tokenized font-size "${val}"`);
      }
      if (/\d+\.\d+px/.test(val)) {
        violations.push(`${entry.label}: sub-pixel font-size "${val}"`);
      }
    }
  }

  assert.deepEqual(violations, [], `Found font-size violations:\n${violations.slice(0, 20).join('\n')}`);
});

test('spacing declarations across application and built-in plugin stylesheets use shared 4px spacing tokens with zero positive raw px literals', () => {
  const entries = listAllStylesheetEntries().filter((e) => !e.isTokens);
  const violations = [];
  const spacingRe =
    /(?<![a-zA-Z0-9_-])(padding(?:-(?:top|right|bottom|left))?|margin(?:-(?:top|right|bottom|left))?|gap|row-gap|column-gap)\s*:\s*([^;{}]+);/g;

  for (const entry of entries) {
    const clean = stripCssComments(fs.readFileSync(entry.fullPath, 'utf8'));
    for (const m of clean.matchAll(spacingRe)) {
      const prop = m[1];
      const val = m[2].trim();
      for (const pm of val.matchAll(/(?<![a-zA-Z0-9_-])(-?\d+(?:\.\d+)?)px\b/g)) {
        const px = Number(pm[1]);
        if (px > 0) {
          violations.push(`${entry.label}: ${prop}: ${val}`);
          break;
        }
      }
    }
  }

  assert.deepEqual(violations, [], `Found raw positive px spacing literals:\n${violations.slice(0, 20).join('\n')}`);
});
