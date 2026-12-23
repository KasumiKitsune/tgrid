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
    '--z-floating-dock',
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

  // Verify strict layering order: base < chrome < sidebar < floating < dropdown < modal < floating-dock < select < popover < toast < tooltip
  const orderedLayers = [
    '--z-base',
    '--z-chrome',
    '--z-sidebar',
    '--z-floating',
    '--z-dropdown',
    '--z-modal',
    '--z-floating-dock',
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

  // Enforce strict ascending z-index order across overlay tiers
  const orderedOverlaySelectors = [
    '.modal-backdrop',
    '.ipa-dock.floating',
    '.tg-select-menu',
    '.context-menu',
    '.ctx-submenu-panel',
    '.ipa-popover',
  ];
  const resolvedOverlayLayers = orderedOverlaySelectors.map((selector) => {
    const block = extractSelectorBlock(editorCss, selector);
    const tokenName = block?.match(/z-index\s*:\s*var\((--z-[a-z0-9-]+)\)/)?.[1];
    assert.ok(tokenName, `${selector} must declare z-index with a --z-* token`);
    const zVal = Number(tokens.get(tokenName));
    assert.ok(Number.isFinite(zVal), `${selector} token ${tokenName} must resolve to a finite integer`);
    return { selector, tokenName, zVal };
  });
  for (let i = 1; i < resolvedOverlayLayers.length; i++) {
    const prev = resolvedOverlayLayers[i - 1];
    const curr = resolvedOverlayLayers[i];
    assert.ok(
      prev.zVal < curr.zVal,
      `Expected ${prev.selector} (${prev.tokenName}=${prev.zVal}) < ${curr.selector} (${curr.tokenName}=${curr.zVal})`
    );
  }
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

function parseCssRuleBlocks(css) {
  const clean = stripCssComments(css);
  const rules = [];
  const n = clean.length;
  let i = 0;

  function skipWhitespace() {
    while (i < n && /\s/.test(clean[i])) i++;
  }

  function parseBlockList(endIndex) {
    while (i < endIndex) {
      skipWhitespace();
      if (i >= endIndex) break;
      if (clean[i] === '}') {
        i++;
        return;
      }

      // Read prelude up to '{' or ';'
      const preludeStart = i;
      let parenDepth = 0;
      let bracketDepth = 0;
      let inStr = null;
      while (i < endIndex) {
        const ch = clean[i];
        if (inStr) {
          if (ch === '\\') {
            i += 2;
            continue;
          }
          if (ch === inStr) inStr = null;
          i++;
          continue;
        }
        if (ch === '"' || ch === "'") {
          inStr = ch;
          i++;
          continue;
        }
        if (ch === '(') parenDepth++;
        else if (ch === ')' && parenDepth > 0) parenDepth--;
        else if (ch === '[') bracketDepth++;
        else if (ch === ']' && bracketDepth > 0) bracketDepth--;
        else if (parenDepth === 0 && bracketDepth === 0) {
          if (ch === ';' || ch === '{' || ch === '}') break;
        }
        i++;
      }

      const prelude = clean.slice(preludeStart, i).trim();
      if (i >= endIndex) break;
      if (clean[i] === ';') {
        i++;
        continue;
      }
      if (clean[i] === '}') {
        i++;
        return;
      }

      // clean[i] === '{' -> find matching '}'
      const bodyStart = i + 1;
      let depth = 1;
      i++;
      inStr = null;
      while (i < endIndex && depth > 0) {
        const ch = clean[i];
        if (inStr) {
          if (ch === '\\') {
            i += 2;
            continue;
          }
          if (ch === inStr) inStr = null;
          i++;
          continue;
        }
        if (ch === '"' || ch === "'") {
          inStr = ch;
        } else if (ch === '{') {
          depth++;
        } else if (ch === '}') {
          depth--;
        }
        i++;
      }
      const bodyEnd = i - 1;

      if (/^@(?:layer|media|supports|container|scope|document)\b/i.test(prelude)) {
        const savedEnd = i;
        i = bodyStart;
        parseBlockList(bodyEnd);
        i = savedEnd;
      } else if (prelude && !prelude.startsWith('@')) {
        rules.push({
          selector: prelude,
          body: clean.slice(bodyStart, bodyEnd),
        });
      }
    }
  }

  parseBlockList(n);
  return rules;
}

function stripNotPseudo(selector) {
  let prev = selector;
  let next = prev.replace(/:not\([^()]*\)/g, '');
  while (next !== prev) {
    prev = next;
    next = prev.replace(/:not\([^()]*\)/g, '');
  }
  return next;
}

function splitSelectors(selectorList) {
  const parts = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < selectorList.length; i++) {
    const ch = selectorList[i];
    if (ch === '(') parenDepth++;
    else if (ch === ')' && parenDepth > 0) parenDepth--;
    else if (ch === '[') bracketDepth++;
    else if (ch === ']' && bracketDepth > 0) bracketDepth--;
    else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      parts.push(selectorList.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = selectorList.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseDeclarations(body) {
  const decls = [];
  for (const raw of body.split(';')) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(':');
    if (colon === -1) continue;
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    const val = trimmed.slice(colon + 1).trim();
    decls.push({ prop, val });
  }
  return decls;
}

function findFocusVisibleOutlineViolations(file, css) {
  const violations = [];
  for (const rule of parseCssRuleBlocks(css)) {
    const hasFocusVisible = splitSelectors(rule.selector).some((sel) =>
      /:focus-visible\b/.test(stripNotPseudo(sel))
    );
    if (!hasFocusVisible) continue;

    for (const { prop, val } of parseDeclarations(rule.body)) {
      if (prop === 'outline') {
        if (/^(?:none|0)(?:\s*!important)?$/i.test(val)) continue;
        const hasWidthToken = /var\(\s*--focus-ring-width\b/.test(val);
        const hasColorToken = /var\(\s*--focus-ring-color(?:-[a-z0-9-]+)?\b/.test(val);
        if (!hasWidthToken || !hasColorToken) {
          violations.push(`${file} (${rule.selector.replace(/\s+/g, ' ')}): outline: ${val}`);
        }
      } else if (prop === 'outline-width') {
        if (!/^var\(\s*--focus-ring-width\b[^)]*\)(?:\s*!important)?$/.test(val)) {
          violations.push(`${file} (${rule.selector.replace(/\s+/g, ' ')}): outline-width: ${val}`);
        }
      } else if (prop === 'outline-color') {
        if (!/^var\(\s*--focus-ring-color(?:-[a-z0-9-]+)?\b[^)]*\)(?:\s*!important)?$/.test(val)) {
          violations.push(`${file} (${rule.selector.replace(/\s+/g, ' ')}): outline-color: ${val}`);
        }
      } else if (prop === 'outline-offset') {
        if (!/^var\(\s*--focus-ring-offset(?:-[a-z0-9-]+)?\b[^)]*\)(?:\s*!important)?$/.test(val)) {
          violations.push(`${file} (${rule.selector.replace(/\s+/g, ' ')}): outline-offset: ${val}`);
        }
      }
    }
  }
  return violations;
}

function findDisabledOpacityViolations(file, css) {
  const violations = [];
  for (const rule of parseCssRuleBlocks(css)) {
    const hasDisabled = splitSelectors(rule.selector).some((sel) => {
      const stripped = stripNotPseudo(sel);
      return /:disabled\b/.test(stripped) || /\[aria-disabled\s*=\s*["']?true["']?\]/i.test(stripped);
    });
    if (!hasDisabled) continue;

    for (const { prop, val } of parseDeclarations(rule.body)) {
      if (prop === 'opacity') {
        if (!/^var\(\s*--disabled-opacity(?:-[a-z0-9-]+)?(?:\s*,\s*[^)]+)?\s*\)(?:\s*!important)?$/.test(val)) {
          violations.push(`${file} (${rule.selector.replace(/\s+/g, ' ')}): opacity: ${val}`);
        }
      }
    }
  }
  return violations;
}

test('tokens.css defines all canonical --focus-ring-* and --disabled-opacity* interaction tokens', () => {
  const tokensRaw = fs.readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf8');
  const tokens = parseRootTokens(tokensRaw);

  const requiredFocusTokens = [
    '--focus-ring-color',
    '--focus-ring-color-on-accent',
    '--focus-ring-width',
    '--focus-ring-offset',
    '--focus-ring-offset-inset',
    '--focus-ring-offset-outer',
  ];
  for (const name of requiredFocusTokens) {
    assert.ok(tokens.has(name), `tokens.css must define ${name}`);
  }
  assert.equal(tokens.get('--focus-ring-color'), 'var(--accent-blue)');
  assert.equal(tokens.get('--focus-ring-color-on-accent'), 'var(--ink)');
  assert.match(tokens.get('--focus-ring-width'), /^\d+(?:\.\d+)?px$/);
  assert.match(tokens.get('--focus-ring-offset'), /^-?\d+(?:\.\d+)?px$/);
  assert.match(tokens.get('--focus-ring-offset-inset'), /^-\d+(?:\.\d+)?px$/);
  assert.match(tokens.get('--focus-ring-offset-outer'), /^\d+(?:\.\d+)?px$/);

  const requiredDisabledTokens = ['--disabled-opacity', '--disabled-opacity-readout'];
  for (const name of requiredDisabledTokens) {
    assert.ok(tokens.has(name), `tokens.css must define ${name}`);
  }
  const dimmedOpacity = Number(tokens.get('--disabled-opacity'));
  const readoutOpacity = Number(tokens.get('--disabled-opacity-readout'));
  assert.ok(dimmedOpacity > 0 && dimmedOpacity < 1, '--disabled-opacity must be between 0 and 1');
  assert.ok(
    readoutOpacity > dimmedOpacity && readoutOpacity <= 1,
    '--disabled-opacity-readout must be higher than --disabled-opacity for legibility'
  );
});

test('all :focus-visible outline and outline-offset declarations across stylesheets use --focus-ring-* tokens', () => {
  const files = listStylesheets();
  const violations = [];

  for (const file of files) {
    const css = fs.readFileSync(path.join(STYLES_DIR, file), 'utf8');
    violations.push(...findFocusVisibleOutlineViolations(file, css));
  }

  assert.deepEqual(
    violations,
    [],
    `Found non-canonical :focus-visible outline declarations:\n${violations.slice(0, 20).join('\n')}`
  );
});

test('all :disabled and [aria-disabled="true"] opacity declarations across stylesheets use --disabled-opacity* tokens', () => {
  const files = listStylesheets();
  const violations = [];

  for (const file of files) {
    const css = fs.readFileSync(path.join(STYLES_DIR, file), 'utf8');
    violations.push(...findDisabledOpacityViolations(file, css));
  }

  assert.deepEqual(
    violations,
    [],
    `Found raw opacity literals on disabled controls:\n${violations.slice(0, 20).join('\n')}`
  );
});

test('interaction-state token guards reject raw focus-ring outlines and disabled opacity literals', () => {
  const badFocusCss = `
    @layer components {
      .demo-btn:focus-visible {
        outline: 2px solid var(--accent-blue-vivid);
        outline-offset: 1px;
      }
      .demo-btn:focus:not(:focus-visible) {
        outline: none;
      }
      .demo-menu-row:focus-visible {
        outline: none;
        background: var(--bg-hover);
      }
    }
  `;
  const focusViolations = findFocusVisibleOutlineViolations('fixture.css', badFocusCss);
  assert.equal(focusViolations.length, 2, 'Expected both raw outline and raw outline-offset to be flagged');

  const badDisabledCss = `
    @layer components {
      .demo-btn:disabled {
        opacity: 0.45;
      }
      .demo-item[aria-disabled="true"] {
        opacity: 0.5;
      }
      .demo-btn:hover:not(:disabled) {
        opacity: 0.9;
      }
    }
  `;
  const disabledViolations = findDisabledOpacityViolations('fixture.css', badDisabledCss);
  assert.equal(
    disabledViolations.length,
    2,
    'Expected raw opacity on :disabled and [aria-disabled="true"] to be flagged while ignoring :not(:disabled)'
  );
});
