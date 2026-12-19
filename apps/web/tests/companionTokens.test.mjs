import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');

function parseRootTokens(cssText) {
  const tokens = new Map();
  const rootRegex = /:root\s*\{([^}]*)\}/g;
  let match;
  while ((match = rootRegex.exec(cssText)) !== null) {
    const body = match[1].replace(/\/\*[\s\S]*?\*\//g, '');
    for (const decl of body.split(';')) {
      const idx = decl.indexOf(':');
      if (idx === -1) continue;
      const name = decl.slice(0, idx).trim();
      const value = decl.slice(idx + 1).trim();
      if (name.startsWith('--') && value) {
        tokens.set(name, value);
      }
    }
  }
  return tokens;
}

const CANONICAL_SHARED_TOKENS = [
  '--bg-desk',
  '--bg-bar',
  '--bg-sheet',
  '--bg-subtle',
  '--bg-hover',
  '--bg-active',
  '--ink',
  '--ink-muted',
  '--ink-faint',
  '--rule',
  '--rule-hover',
  '--accent-blue',
  '--accent-blue-soft',
  '--accent-red',
  '--accent-red-soft',
  '--accent-amber',
  '--accent-amber-soft',
  '--ease',
  '--font-sans',
  '--font-ipa',
  '--font-mono'
];

test('companion-base.css matches all canonical :root tokens in src/styles/tokens.css', () => {
  const editorCss = fs.readFileSync(path.join(WEB_DIR, 'src/styles/tokens.css'), 'utf8');
  const companionCss = fs.readFileSync(path.join(WEB_DIR, 'public/companion-base.css'), 'utf8');

  const editorTokens = parseRootTokens(editorCss);
  const companionTokens = parseRootTokens(companionCss);

  for (const name of CANONICAL_SHARED_TOKENS) {
    assert.ok(editorTokens.has(name), `tokens.css is missing canonical token ${name}`);
    assert.ok(companionTokens.has(name), `companion-base.css is missing canonical token ${name}`);
    assert.equal(
      companionTokens.get(name),
      editorTokens.get(name),
      `Token drift detected for ${name}`
    );
  }

  assert.equal(companionTokens.get('--nav-h'), '54px');
  assert.ok(
    companionTokens.get('--font-ipa').includes('TGrid IPA Sans'),
    '--font-ipa must include TGrid IPA Sans'
  );
});

test('page-specific companion stylesheets do not redeclare canonical :root tokens or --nav-h', () => {
  const forbidden = new Set([...CANONICAL_SHARED_TOKENS, '--nav-h']);
  const pageStylesheets = ['public/guide.css', 'public/packages.css', 'public/models.css'];

  for (const relPath of pageStylesheets) {
    const cssText = fs.readFileSync(path.join(WEB_DIR, relPath), 'utf8');
    const tokens = parseRootTokens(cssText);
    for (const name of tokens.keys()) {
      assert.equal(
        forbidden.has(name),
        false,
        `${relPath} should inherit ${name} from companion-base.css instead of redeclaring it`
      );
    }
  }
});

test('all three companion HTML pages load companion-base.css and have no inline :root token overrides', () => {
  const pages = [
    { file: 'public/guide.html', css: './guide.css' },
    { file: 'public/packages.html', css: './packages.css' },
    { file: 'public/models.html', css: './models.css' }
  ];

  for (const { file, css } of pages) {
    const html = fs.readFileSync(path.join(WEB_DIR, file), 'utf8');
    const baseIdx = html.indexOf('href="./companion-base.css"');
    const pageIdx = html.indexOf(`href="${css}"`);
    assert.ok(baseIdx !== -1, `${file} must load ./companion-base.css`);
    assert.ok(pageIdx !== -1, `${file} must load ${css}`);
    assert.ok(baseIdx < pageIdx, `${file} must load ./companion-base.css before ${css}`);
    assert.equal(
      /<style[\s>][\s\S]*?:root\s*\{/i.test(html),
      false,
      `${file} must not define inline :root tokens`
    );
  }
});
