import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');

function readPublic(relPath) {
  return fs.readFileSync(path.join(WEB_DIR, 'public', relPath), 'utf8');
}

function stripCssComments(cssText) {
  return cssText.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Extracts blocks belonging to `@media (...max-width...)` rules.
 */
function extractMaxWidthMediaBlocks(cssText) {
  const clean = stripCssComments(cssText);
  const blocks = [];
  const mediaRegex = /@media[^{]*max-width[^{]*\{/g;
  let match;
  while ((match = mediaRegex.exec(clean)) !== null) {
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    while (i < clean.length && depth > 0) {
      if (clean[i] === '{') depth++;
      else if (clean[i] === '}') depth--;
      i++;
    }
    blocks.push({
      header: match[0].slice(0, -1).trim(),
      body: clean.slice(start, i - 1)
    });
  }
  return blocks;
}

function parseAttributes(openTag) {
  const attrs = new Map();
  const attrRegex = /([a-zA-Z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
  // Skip tag name
  const spaceIdx = openTag.search(/\s/);
  if (spaceIdx === -1) return attrs;
  const attrStr = openTag.slice(spaceIdx);
  let m;
  while ((m = attrRegex.exec(attrStr)) !== null) {
    attrs.set(m[1].toLowerCase(), m[2] ?? m[3] ?? '');
  }
  return attrs;
}

test('companion-base.css defines shared .scroll-region primitive with inset focus-visible ring', () => {
  const css = stripCssComments(readPublic('companion-base.css'));

  const regionMatch = css.match(/\.scroll-region\s*\{([^}]*)\}/);
  assert.ok(regionMatch, 'companion-base.css must define .scroll-region');
  const regionBody = regionMatch[1];
  assert.match(regionBody, /overflow-x\s*:\s*auto\b/, '.scroll-region must set overflow-x: auto');
  assert.match(regionBody, /max-width\s*:\s*100%/, '.scroll-region must set max-width: 100%');
  assert.match(regionBody, /min-width\s*:\s*0\b/, '.scroll-region must set min-width: 0');

  const focusMatch = css.match(/\.scroll-region:focus-visible\s*\{([^}]*)\}/);
  assert.ok(focusMatch, 'companion-base.css must define .scroll-region:focus-visible');
  assert.match(
    focusMatch[1],
    /outline-offset\s*:\s*-\d+(?:\.\d+)?px/,
    '.scroll-region:focus-visible must use a negative (inset) outline-offset'
  );
});

test('mobile breakpoints in companion stylesheets use minmax(0, 1fr) instead of bare 1fr', () => {
  const stylesheets = ['guide.css', 'models.css', 'packages.css'];

  for (const file of stylesheets) {
    const css = readPublic(file);
    const mediaBlocks = extractMaxWidthMediaBlocks(css);
    assert.ok(mediaBlocks.length > 0, `${file} should contain max-width media queries`);

    for (const { header, body } of mediaBlocks) {
      const gridDecls = [...body.matchAll(/grid-template-columns\s*:\s*([^;]+);/g)];
      for (const decl of gridDecls) {
        const value = decl[1].trim();
        // Remove minmax(...) expressions before checking for bare 1fr tokens
        const withoutMinmax = value.replace(/minmax\([^)]*\)/g, '');
        assert.equal(
          /\b1fr\b/.test(withoutMinmax),
          false,
          `${file} (${header}) uses bare 1fr in "grid-template-columns: ${value}"; use minmax(0, 1fr) instead`
        );
      }
    }
  }
});

test('grid children .wb-card and .chart-panel set min-width: 0 and .install-cmd does not hide scrollbars', () => {
  const guideCss = stripCssComments(readPublic('guide.css'));
  const wbCardMatch = guideCss.match(/\.wb-card\s*\{([^}]*)\}/);
  assert.ok(wbCardMatch, 'guide.css must define .wb-card');
  assert.match(wbCardMatch[1], /min-width\s*:\s*0\b/, '.wb-card must set min-width: 0');

  const modelsCss = stripCssComments(readPublic('models.css'));
  const chartPanelMatch = modelsCss.match(/\.chart-panel\s*\{([^}]*)\}/);
  assert.ok(chartPanelMatch, 'models.css must define .chart-panel');
  assert.match(chartPanelMatch[1], /min-width\s*:\s*0\b/, '.chart-panel must set min-width: 0');

  const packagesCss = stripCssComments(readPublic('packages.css'));
  const installCmdMatch = packagesCss.match(/\.install-cmd\s*\{([^}]*)\}/);
  assert.ok(installCmdMatch, 'packages.css must define .install-cmd');
  assert.equal(
    /scrollbar-width\s*:\s*none\b/.test(installCmdMatch[1]),
    false,
    '.install-cmd must not hide scrollbars with scrollbar-width: none'
  );
});

test('models.html wraps all .data-table tables in focusable .data-table-wrap.scroll-region containers', () => {
  const html = readPublic('models.html');
  const tableCount = (html.match(/<table\b[^>]*class="[^"]*\bdata-table\b[^"]*"/g) || []).length;
  assert.ok(tableCount >= 2, `Expected at least 2 .data-table elements in models.html, found ${tableCount}`);

  const wrapTags = html.match(/<div\b[^>]*class="[^"]*\bdata-table-wrap\b[^"]*"[^>]*>/g) || [];
  assert.equal(
    wrapTags.length,
    tableCount,
    `Every .data-table in models.html must have a .data-table-wrap wrapper (${wrapTags.length} wraps for ${tableCount} tables)`
  );

  for (const tag of wrapTags) {
    const attrs = parseAttributes(tag);
    const classes = (attrs.get('class') || '').split(/\s+/);
    assert.ok(classes.includes('scroll-region'), `data-table-wrap must include .scroll-region: ${tag}`);
    assert.equal(attrs.get('tabindex'), '0', `data-table-wrap must declare tabindex="0": ${tag}`);
    assert.equal(attrs.get('role'), 'region', `data-table-wrap must declare role="region": ${tag}`);
    assert.ok((attrs.get('aria-label') || '').trim().length > 0, `data-table-wrap must declare aria-label: ${tag}`);
  }
});

test('packages.html marks all .install-cmd and .code-panel containers as focusable scroll regions', () => {
  const html = readPublic('packages.html');

  const installCmdTags = html.match(/<[a-z0-9]+\b[^>]*class="[^"]*\binstall-cmd\b[^"]*"[^>]*>/gi) || [];
  assert.ok(installCmdTags.length >= 3, `Expected at least 3 .install-cmd elements, found ${installCmdTags.length}`);

  for (const tag of installCmdTags) {
    const attrs = parseAttributes(tag);
    const classes = (attrs.get('class') || '').split(/\s+/);
    assert.ok(classes.includes('scroll-region'), `.install-cmd must include .scroll-region: ${tag}`);
    assert.equal(attrs.get('tabindex'), '0', `.install-cmd must declare tabindex="0": ${tag}`);
    assert.equal(attrs.get('role'), 'region', `.install-cmd must declare role="region": ${tag}`);
    assert.ok((attrs.get('aria-label') || '').trim().length > 0, `.install-cmd must declare aria-label: ${tag}`);
  }

  const codePanelTags = html.match(/<pre\b[^>]*class="[^"]*\bcode-panel\b[^"]*"[^>]*>/gi) || [];
  assert.ok(codePanelTags.length >= 8, `Expected at least 8 .code-panel elements, found ${codePanelTags.length}`);

  for (const tag of codePanelTags) {
    const attrs = parseAttributes(tag);
    const classes = (attrs.get('class') || '').split(/\s+/);
    assert.ok(classes.includes('scroll-region'), `.code-panel must include .scroll-region: ${tag}`);
    assert.equal(attrs.get('tabindex'), '0', `.code-panel must declare tabindex="0": ${tag}`);
    assert.equal(attrs.get('role'), 'region', `.code-panel must declare role="region": ${tag}`);
    assert.ok((attrs.get('aria-label') || '').trim().length > 0, `.code-panel must declare aria-label: ${tag}`);
  }
});
