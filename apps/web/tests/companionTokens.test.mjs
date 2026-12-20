import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');

function parseBlockTokens(cssText, blockRegex) {
  const tokens = new Map();
  let match;
  while ((match = blockRegex.exec(cssText)) !== null) {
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

function parseRootTokens(cssText) {
  return parseBlockTokens(cssText, /:root\s*\{([^}]*)\}/g);
}

function stripReducedMotionBlocks(cssText) {
  const re = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/g;
  let result = '';
  let lastIndex = 0;
  let match;
  while ((match = re.exec(cssText)) !== null) {
    result += cssText.slice(lastIndex, match.index);
    let depth = 1;
    let i = re.lastIndex;
    while (i < cssText.length && depth > 0) {
      if (cssText[i] === '{') depth++;
      else if (cssText[i] === '}') depth--;
      i++;
    }
    lastIndex = i;
    re.lastIndex = i;
  }
  result += cssText.slice(lastIndex);
  return result;
}

function stripRootBlocks(cssText) {
  return cssText.replace(/:root\s*\{[^}]*\}/g, '');
}

function stripComments(cssText) {
  return cssText.replace(/\/\*[\s\S]*?\*\//g, '');
}

const COMPANION_CSS_FILES = [
  'public/companion-base.css',
  'public/guide.css',
  'public/packages.css',
  'public/models.css'
];

const COMPANION_HTML_FILES = [
  'public/guide.html',
  'public/packages.html',
  'public/models.html'
];

test('companion-base.css matches every intersecting :root token in src/styles/tokens.css', () => {
  const editorCss = fs.readFileSync(path.join(WEB_DIR, 'src/styles/tokens.css'), 'utf8');
  const companionCss = fs.readFileSync(path.join(WEB_DIR, 'public/companion-base.css'), 'utf8');

  const editorTokens = parseRootTokens(editorCss);
  const companionTokens = parseRootTokens(companionCss);

  const intersecting = [...companionTokens.keys()].filter((name) => editorTokens.has(name));
  assert.ok(
    intersecting.length >= 28,
    `Expected at least 28 intersecting tokens, found ${intersecting.length}`
  );

  for (const name of intersecting) {
    assert.equal(
      companionTokens.get(name),
      editorTokens.get(name),
      `Token drift detected for ${name}`
    );
  }

  assert.equal(
    companionTokens.has('--accent-purple'),
    false,
    'companion-base.css must rename --accent-purple to --accent-violet'
  );
  assert.equal(
    companionTokens.get('--accent-violet'),
    editorTokens.get('--accent-violet'),
    'companion-base.css must define --accent-violet matching tokens.css'
  );
  assert.equal(companionTokens.get('--nav-h'), '54px');
  assert.ok(
    companionTokens.get('--font-ipa')?.includes('TGrid IPA Sans'),
    '--font-ipa must include TGrid IPA Sans'
  );
  assert.match(
    companionCss,
    /@layer\s+reset\s*\{[\s\S]*border-radius\s*:\s*0\s*;/,
    'companion-base.css must place its border-radius: 0 reset inside @layer reset without !important'
  );
});

test('page-specific companion stylesheets do not redeclare shared :root tokens from companion-base.css', () => {
  const companionCss = fs.readFileSync(path.join(WEB_DIR, 'public/companion-base.css'), 'utf8');
  const forbidden = new Set(parseRootTokens(companionCss).keys());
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

test('index.html .tg-splash tokens and font stacks stay synced with src/styles/tokens.css', () => {
  const editorCss = fs.readFileSync(path.join(WEB_DIR, 'src/styles/tokens.css'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');

  const editorTokens = parseRootTokens(editorCss);
  const splashTokens = parseBlockTokens(indexHtml, /\.tg-splash\s*\{([^}]*)\}/g);

  const expectedMap = [
    ['--tg-desk', '--bg-desk'],
    ['--tg-bar', '--bg-bar'],
    ['--tg-sheet', '--bg-sheet'],
    ['--tg-subtle', '--bg-subtle'],
    ['--tg-ink', '--ink'],
    ['--tg-muted', '--ink-muted'],
    ['--tg-faint', '--ink-faint'],
    ['--tg-rule', '--rule'],
    ['--tg-rule-strong', '--rule-strong'],
    ['--tg-rule-hover', '--rule-hover'],
    ['--tg-blue', '--accent-blue'],
    ['--tg-blue-logo', '--accent-blue-vivid'],
    ['--tg-blue-soft', '--accent-blue-soft'],
    ['--tg-red', '--accent-red'],
    ['--tg-font-sans', '--font-sans'],
    ['--tg-font-mono', '--font-mono']
  ];

  for (const [splashName, canonicalName] of expectedMap) {
    assert.equal(
      splashTokens.get(splashName),
      editorTokens.get(canonicalName),
      `index.html .tg-splash token ${splashName} drifted from ${canonicalName}`
    );
  }

  const splashViolet = splashTokens.get('--tg-violet') ?? splashTokens.get('--tg-purple');
  assert.equal(
    splashViolet,
    editorTokens.get('--accent-violet'),
    'index.html .tg-splash violet/purple token drifted from --accent-violet'
  );

  const rootStyleMatch = indexHtml.match(/html,\s*body,\s*#root\s*\{([^}]*)\}/);
  assert.ok(rootStyleMatch, 'index.html must define html, body, #root base rule');
  const fontFamilyMatch = rootStyleMatch[1].match(/font-family\s*:\s*([^;]+);/);
  assert.ok(fontFamilyMatch, 'index.html html, body, #root must declare font-family');
  assert.equal(
    fontFamilyMatch[1].trim(),
    editorTokens.get('--font-sans'),
    'index.html html, body, #root font-family must match --font-sans'
  );

  const subPixelFontSizes = indexHtml.match(/font-size\s*[:=]\s*"?\d+\.\d+/g) ?? [];
  assert.deepEqual(
    subPixelFontSizes,
    [],
    `index.html must not contain sub-pixel font sizes: ${subPixelFontSizes.join(', ')}`
  );
});

test('companion-base.css declares TGrid IPA Sans @font-face backed by a byte-identical public WOFF2 asset', () => {
  const companionCss = fs.readFileSync(path.join(WEB_DIR, 'public/companion-base.css'), 'utf8');
  const fontFaceMatch = companionCss.match(/@font-face\s*\{[^}]*font-family\s*:\s*["']TGrid IPA Sans["'][^}]*\}/);
  assert.ok(fontFaceMatch, 'companion-base.css must declare @font-face for "TGrid IPA Sans"');
  assert.match(
    fontFaceMatch[0],
    /url\(\s*["']\.\/fonts\/tgrid-ipa-sans\.woff2["']\s*\)\s*format\(\s*["']woff2["']\s*\)/,
    '@font-face for "TGrid IPA Sans" must load ./fonts/tgrid-ipa-sans.woff2'
  );

  const srcFontPath = path.join(WEB_DIR, 'src/assets/fonts/tgrid-ipa-sans.woff2');
  const publicFontPath = path.join(WEB_DIR, 'public/fonts/tgrid-ipa-sans.woff2');
  assert.ok(fs.existsSync(srcFontPath), 'src/assets/fonts/tgrid-ipa-sans.woff2 must exist');
  assert.ok(fs.existsSync(publicFontPath), 'public/fonts/tgrid-ipa-sans.woff2 must exist');

  const srcBytes = fs.readFileSync(srcFontPath);
  const publicBytes = fs.readFileSync(publicFontPath);
  assert.equal(
    Buffer.compare(srcBytes, publicBytes),
    0,
    'public/fonts/tgrid-ipa-sans.woff2 must be byte-identical to src/assets/fonts/tgrid-ipa-sans.woff2'
  );
});

test('companion stylesheets enforce CSS hygiene: no non-reduced-motion !important, no sub-pixel fonts, no raw z-index, and no outside-:root color literals', () => {
  for (const relPath of COMPANION_CSS_FILES) {
    const rawCss = fs.readFileSync(path.join(WEB_DIR, relPath), 'utf8');
    const cleanCss = stripComments(rawCss);

    const withoutReducedMotion = stripReducedMotionBlocks(cleanCss);
    assert.equal(
      /!important\b/.test(withoutReducedMotion),
      false,
      `${relPath} must not contain non-reduced-motion !important declarations`
    );

    const subPixelSizes = cleanCss.match(/font-size\s*:\s*\d+\.\d+px/g) ?? [];
    assert.deepEqual(
      subPixelSizes,
      [],
      `${relPath} must not contain sub-pixel font-size declarations: ${subPixelSizes.join(', ')}`
    );

    const rawZIndices = cleanCss.match(/z-index\s*:\s*-?\d+/g) ?? [];
    assert.deepEqual(
      rawZIndices,
      [],
      `${relPath} must use z-index tokens instead of raw numeric literals: ${rawZIndices.join(', ')}`
    );

    const outsideRoot = stripRootBlocks(cleanCss);
    const hexColors = outsideRoot.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    assert.deepEqual(
      hexColors,
      [],
      `${relPath} must not contain hardcoded hex colors outside :root: ${hexColors.join(', ')}`
    );

    const rgbColors = outsideRoot.match(/rgba?\([^)]+\)/g) ?? [];
    assert.deepEqual(
      rgbColors,
      [],
      `${relPath} must not contain hardcoded rgb/rgba colors outside :root: ${rgbColors.join(', ')}`
    );
  }
});

test('companion HTML pages contain zero hardcoded hex inline styles', () => {
  for (const relPath of COMPANION_HTML_FILES) {
    const html = fs.readFileSync(path.join(WEB_DIR, relPath), 'utf8');
    const hexInlineStyles = html.match(/style="[^"]*#[0-9a-fA-F]{3,8}[^"]*"/g) ?? [];
    assert.deepEqual(
      hexInlineStyles,
      [],
      `${relPath} must not contain hardcoded hex colors in inline style attributes: ${hexInlineStyles.join(', ')}`
    );
  }
});
