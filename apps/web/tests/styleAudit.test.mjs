import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const STYLES_DIR = path.join(WEB_ROOT, 'src', 'styles');
const COMPONENTS_DIR = path.join(WEB_ROOT, 'src', 'components');
const APP_TSX = path.join(WEB_ROOT, 'src', 'App.tsx');
const BUILTIN_PLUGINS_DIR = path.join(WEB_ROOT, 'src', 'plugins', 'builtin');

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

function walkFiles(dir, ext) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, ext));
    } else if (full.endsWith(ext)) {
      out.push(full);
    }
  }
  return out.sort();
}

/**
 * Find every `!important` occurrence in a CSS file along with whether it is
 * enclosed in a `@media (prefers-reduced-motion: reduce)` block.
 */
function findImportantDeclarations(css) {
  const cleaned = stripCssComments(css);
  const results = [];
  const blockStack = [];
  let tokenBuf = '';
  let line = 1;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === '\n') {
      line++;
      tokenBuf += ' ';
      continue;
    }
    if (ch === '{') {
      const header = tokenBuf.trim();
      const isReducedMotion = /@media[^{]*prefers-reduced-motion\s*:\s*reduce/i.test(header);
      blockStack.push({ isReducedMotion });
      tokenBuf = '';
      continue;
    }
    if (ch === '}') {
      blockStack.pop();
      tokenBuf = '';
      continue;
    }
    if (ch === ';') {
      const decl = tokenBuf.trim();
      if (/!important\b/i.test(decl)) {
        const inReducedMotion = blockStack.some((b) => b.isReducedMotion);
        results.push({ line, decl, inReducedMotion });
      }
      tokenBuf = '';
      continue;
    }
    tokenBuf += ch;
  }

  return results;
}

/**
 * Extract balanced JSX `style={{ ... }}` object literals from a TSX file.
 */
function extractInlineStyleObjects(source) {
  const results = [];
  const re = /\bstyle=\{\s*\{/g;
  let match;
  while ((match = re.exec(source)) !== null) {
    const startIdx = match.index;
    const line = source.slice(0, startIdx).split('\n').length;
    // Start immediately after the inner `{` of `style={{`
    const innerStart = match.index + match[0].length;
    let depth = 1;
    let i = innerStart;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    while (i < source.length && depth > 0) {
      const c = source[i];
      const prev = source[i - 1];
      if (inSingle) {
        if (c === "'" && prev !== '\\') inSingle = false;
      } else if (inDouble) {
        if (c === '"' && prev !== '\\') inDouble = false;
      } else if (inTemplate) {
        if (c === '`' && prev !== '\\') inTemplate = false;
      } else {
        if (c === "'") inSingle = true;
        else if (c === '"') inDouble = true;
        else if (c === '`') inTemplate = true;
        else if (c === '{') depth++;
        else if (c === '}') depth--;
      }
      i++;
    }
    const body = source.slice(innerStart, i - 1).trim();
    results.push({ line, body });
  }
  return results;
}

/**
 * Split top-level comma-separated key: value entries inside a JS object literal body.
 */
function splitObjectEntries(body) {
  const entries = [];
  let cur = '';
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;

  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    const prev = body[i - 1];
    if (inSingle) {
      if (c === "'" && prev !== '\\') inSingle = false;
    } else if (inDouble) {
      if (c === '"' && prev !== '\\') inDouble = false;
    } else if (inTemplate) {
      if (c === '`' && prev !== '\\') inTemplate = false;
    } else {
      if (c === "'") inSingle = true;
      else if (c === '"') inDouble = true;
      else if (c === '`') inTemplate = true;
      else if (c === '(') depthParen++;
      else if (c === ')') depthParen--;
      else if (c === '{') depthBrace++;
      else if (c === '}') depthBrace--;
      else if (c === '[') depthBracket++;
      else if (c === ']') depthBracket--;
      else if (c === ',' && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
        if (cur.trim()) entries.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += c;
  }
  if (cur.trim()) entries.push(cur.trim());
  return entries;
}

const STATIC_LITERAL_VALUE_RE =
  /^(?:'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?)$/;

// Static visual/layout properties that are strictly disallowed inside inline `style={{ ... }}`
// unless paired with runtime dynamic geometry on the exact same element.
const RUNTIME_GEOMETRY_COMPANION_PROPS = new Set([
  'flexShrink',
  'flexBasis',
  'position',
  'transformOrigin',
  'willChange'
]);

function findInlineStyleViolations(source, rel) {
  const violations = [];
  const styleObjects = extractInlineStyleObjects(source);

  for (const { line, body } of styleObjects) {
    const entries = splitObjectEntries(body);
    if (entries.length === 0) continue;

    let hasDynamicProp = false;
    const staticProps = [];

    for (const entry of entries) {
      if (entry.startsWith('...')) {
        hasDynamicProp = true;
        continue;
      }
      const colonIdx = entry.indexOf(':');
      if (colonIdx === -1) {
        // Shorthand property like `{ width, height }` -> dynamic runtime variable
        hasDynamicProp = true;
        continue;
      }
      const rawKey = entry.slice(0, colonIdx).trim().replace(/^['"]|['"]$/g, '');
      const rawVal = entry.slice(colonIdx + 1).trim();

      // CSS custom properties (e.g. '--sidebar-w': ...) are always allowed
      if (rawKey.startsWith('--')) {
        hasDynamicProp = true;
        continue;
      }

      if (STATIC_LITERAL_VALUE_RE.test(rawVal)) {
        staticProps.push({ key: rawKey, val: rawVal });
      } else {
        hasDynamicProp = true;
      }
    }

    if (staticProps.length === 0) continue;

    // Allow companion layout hints ONLY when paired with dynamic runtime geometry on the same element
    const disallowedStatic = staticProps.filter(
      (p) => !(hasDynamicProp && RUNTIME_GEOMETRY_COMPANION_PROPS.has(p.key))
    );

    if (disallowedStatic.length > 0) {
      const summary = disallowedStatic.map((p) => `${p.key}: ${p.val}`).join(', ');
      violations.push(`${rel}:${line} -> { ${summary} }`);
    }
  }

  return violations;
}

test('tokens.css declares explicit CSS cascade layers and unscoped border-radius reset without !important', () => {
  const tokensCss = fs.readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf8');
  const cleaned = stripCssComments(tokensCss);

  assert.match(
    cleaned,
    /@layer\s+reset\s*,\s*base\s*,\s*components\s*,\s*states\s*,\s*utilities\s*;/,
    'tokens.css must declare `@layer reset, base, components, states, utilities;`'
  );
  assert.match(
    cleaned,
    /@layer\s+reset\s*\{[\s\S]*\*\s*\{[\s\S]*border-radius\s*:\s*0\s*;/,
    'tokens.css must place `* { border-radius: 0; }` inside `@layer reset` without `!important`'
  );
  assert.doesNotMatch(
    cleaned,
    /!important/i,
    'tokens.css must not contain any `!important` declarations'
  );
});

test('editor.css scopes bare button and input defaults in @layer base with :where(...)', () => {
  const editorCss = fs.readFileSync(path.join(STYLES_DIR, 'editor.css'), 'utf8');
  const cleaned = stripCssComments(editorCss);

  assert.match(
    cleaned,
    /@layer\s+base\s*\{[\s\S]*:where\(\s*button\s*,\s*input\[type="text"\]\s*,\s*input\[type="number"\]\s*,\s*input\[type="search"\]\s*\)/,
    'editor.css must wrap bare button and input selectors in `@layer base` with `:where(...)`'
  );
  assert.match(
    cleaned,
    /@layer\s+components\s*\{/,
    'editor.css must wrap component rules in `@layer components`'
  );
  assert.match(
    cleaned,
    /@layer\s+states\s*\{/,
    'editor.css must place interactive state overrides in `@layer states`'
  );
});

test('all apps/web/src/styles/*.css and built-in plugin CSS files have zero non-reduced-motion !important declarations', () => {
  const cssFiles = [
    ...walkFiles(STYLES_DIR, '.css'),
    ...walkFiles(BUILTIN_PLUGINS_DIR, '.css'),
  ];
  const violations = [];

  for (const file of cssFiles) {
    const rel = path.relative(WEB_ROOT, file);
    const css = fs.readFileSync(file, 'utf8');
    const hits = findImportantDeclarations(css);
    for (const hit of hits) {
      if (!hit.inReducedMotion) {
        violations.push(`${rel}:${hit.line} -> ${hit.decl}`);
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found non-reduced-motion !important declarations:\n${violations.join('\n')}`
  );
});

test('all apps/web/src/styles/*.css and built-in plugin CSS files have zero dead non-zero border-radius declarations', () => {
  const cssFiles = [
    ...walkFiles(STYLES_DIR, '.css'),
    ...walkFiles(BUILTIN_PLUGINS_DIR, '.css'),
  ];
  const violations = [];

  for (const file of cssFiles) {
    const rel = path.relative(WEB_ROOT, file);
    const cleaned = stripCssComments(fs.readFileSync(file, 'utf8'));
    const lines = cleaned.split('\n');
    lines.forEach((lineText, idx) => {
      const m = lineText.match(/border-radius\s*:\s*([^;]+)/i);
      if (m) {
        const val = m[1].trim();
        if (val !== '0' && val !== '0px') {
          violations.push(`${rel}:${idx + 1} -> border-radius: ${val}`);
        }
      }
    });
  }

  assert.deepEqual(
    violations,
    [],
    `Found non-zero border-radius declarations:\n${violations.join('\n')}`
  );
});

test('all built-in plugin stylesheets wrap rules in @layer components / @layer states with zero unlayered top-level rules', () => {
  const cssFiles = walkFiles(BUILTIN_PLUGINS_DIR, '.css');
  assert.ok(cssFiles.length >= 3, 'Expected built-in plugin stylesheets under src/plugins/builtin');
  const violations = [];

  for (const file of cssFiles) {
    const rel = path.relative(WEB_ROOT, file);
    const cleaned = stripCssComments(fs.readFileSync(file, 'utf8'));

    if (!/@layer\s+components\s*\{/.test(cleaned)) {
      violations.push(`${rel}: missing @layer components block`);
    }

    let depth = 0;
    let buf = '';
    let line = 1;
    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (ch === '\n') {
        line++;
        buf += ' ';
        continue;
      }
      if (ch === '{') {
        if (depth === 0) {
          const header = buf.trim();
          if (header && !/^@layer\s+(?:reset|base|components|states|utilities)\b/.test(header)) {
            violations.push(`${rel}:${line} -> unlayered top-level rule "${header.slice(0, 60)}"`);
          }
        }
        depth++;
        buf = '';
        continue;
      }
      if (ch === '}') {
        depth--;
        buf = '';
        continue;
      }
      if (depth === 0) {
        buf += ch;
      }
    }
    if (depth !== 0) {
      violations.push(`${rel}: unbalanced CSS braces (depth=${depth})`);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found unlayered or malformed built-in plugin CSS:\n${violations.join('\n')}`
  );
});

test('extractInlineStyleObjects and inline style audit detect static and mixed violations while allowing dynamic styles', () => {
  const syntheticTsx = [
    'const A = () => <div style={{ display: \'none\' }} />;',
    'const B = () => <a style={{ width: \'auto\', padding: \'0 6px\', textDecoration: \'none\' }} />;',
    'const C = () => <input style={{ \'--tg-range-fill\': \'var(--accent-blue)\', zIndex: 1 } as React.CSSProperties} />;',
    'const D = ({ w }: { w: number }) => <div style={{ width: `${w}px`, flexShrink: 0 }} />;',
    'const E = ({ left }: { left: number }) => <span style={{ left, \'--x\': \'10px\' }} />;',
    'const F = () => <div style={ { color: "red" } } />;'
  ].join('\n');

  const extracted = extractInlineStyleObjects(syntheticTsx);
  assert.equal(extracted.length, 6);
  assert.equal(extracted[0].body, "display: 'none'");
  assert.equal(extracted[5].body, 'color: "red"');

  const violations = findInlineStyleViolations(syntheticTsx, 'synthetic.tsx');
  assert.deepEqual(violations, [
    "synthetic.tsx:1 -> { display: 'none' }",
    "synthetic.tsx:2 -> { width: 'auto', padding: '0 6px', textDecoration: 'none' }",
    'synthetic.tsx:3 -> { zIndex: 1 }',
    'synthetic.tsx:6 -> { color: "red" }'
  ]);
});

test('apps/web/src/App.tsx, apps/web/src/components/**/*.tsx, and apps/web/src/plugins/builtin/**/*.tsx have zero static or mixed visual inline style props', () => {
  const tsxFiles = [
    APP_TSX,
    ...walkFiles(COMPONENTS_DIR, '.tsx'),
    ...walkFiles(BUILTIN_PLUGINS_DIR, '.tsx'),
  ];
  const violations = [];

  for (const file of tsxFiles) {
    const rel = path.relative(WEB_ROOT, file);
    const src = fs.readFileSync(file, 'utf8');
    violations.push(...findInlineStyleViolations(src, rel));
  }

  assert.deepEqual(
    violations,
    [],
    `Found static/mixed visual inline style props:\n${violations.join('\n')}`
  );
});

test('apps/web/src/plugins/builtin/** has zero static JS style attributes, zero inline <style> tags, and zero undefined --ink-mute fallbacks', () => {
  const jsFiles = walkFiles(BUILTIN_PLUGINS_DIR, '.js');
  const tsFiles = walkFiles(BUILTIN_PLUGINS_DIR, '.ts');
  const tsxFiles = walkFiles(BUILTIN_PLUGINS_DIR, '.tsx');
  const violations = [];

  for (const file of jsFiles) {
    const rel = path.relative(WEB_ROOT, file);
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/\bstyle="([^"]*)"/g)) {
      const val = m[1];
      if (!val.includes('${')) {
        const line = src.slice(0, m.index).split('\n').length;
        violations.push(`${rel}:${line} -> static inline style="${val}"`);
      }
    }
    for (const m of src.matchAll(/<style(?:\s[^>]*)?>/gi)) {
      const line = src.slice(0, m.index).split('\n').length;
      const lineText = src.split('\n')[line - 1] || '';
      if (!/^\s*(?:\/\*|\*|\/\/)/.test(lineText)) {
        violations.push(`${rel}:${line} -> inline <style> tag in JS`);
      }
    }
  }

  for (const file of tsxFiles) {
    const rel = path.relative(WEB_ROOT, file);
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/<style(?:\s[^>]*)?>/gi)) {
      const line = src.slice(0, m.index).split('\n').length;
      violations.push(`${rel}:${line} -> inline <style> tag in TSX`);
    }
  }

  for (const file of [...tsFiles, ...tsxFiles]) {
    const rel = path.relative(WEB_ROOT, file);
    const src = fs.readFileSync(file, 'utf8');
    if (/--ink-mute\b|#64748b\b/i.test(src)) {
      violations.push(`${rel}: references undefined --ink-mute or off-palette #64748b`);
    }
    if (file.endsWith('plugin.ts') && /\bstyle\s*:\s*\{/.test(src)) {
      violations.push(`${rel}: contains inline style object in plugin.ts`);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found built-in plugin inline style or <style> tag violations:\n${violations.join('\n')}`
  );
});
