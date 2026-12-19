import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webSrc = path.resolve(__dirname, '../src');

function readWebFile(relPath) {
  return readFileSync(path.join(webSrc, relPath), 'utf8');
}

test('tokens.css defines shared focus-visible tokens and places .focus-ring in @layer utilities', () => {
  const tokens = readWebFile('styles/tokens.css');
  assert.match(tokens, /--focus-ring-width:\s*[^;]+;/);
  assert.match(tokens, /--focus-ring-color:\s*var\(--accent-blue\);/);
  assert.match(tokens, /--focus-ring-offset:\s*[^;]+;/);
  assert.match(
    tokens,
    /@layer\s+utilities\s*\{[\s\S]*\.focus-ring:focus-visible\s*\{[\s\S]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring-color\);/
  );
  const resetMatch = tokens.match(/@layer\s+reset\s*\{([\s\S]*?)\n\}/);
  assert.ok(resetMatch, 'tokens.css must define @layer reset');
  assert.doesNotMatch(
    resetMatch[1],
    /\.focus-ring/,
    '.focus-ring must not live in @layer reset where @layer base overrides it'
  );
});

test('icons stylesheet is wrapped in @layer base and imported after tokens.css', () => {
  const iconsCss = readFileSync(
    path.resolve(__dirname, '../../../packages/tgrid-icons/src/icons.generated.css'),
    'utf8'
  );
  assert.match(iconsCss, /@layer\s+base\s*\{/, 'icons.generated.css must be wrapped in @layer base');

  const mainTsx = readWebFile('main.tsx');
  const tokensIdx = mainTsx.indexOf("import './styles/tokens.css';");
  const iconsIdx = mainTsx.indexOf("import '@tgrid/icons/styles.css';");
  assert.ok(tokensIdx !== -1 && iconsIdx !== -1 && tokensIdx < iconsIdx,
    'main.tsx must import tokens.css before @tgrid/icons/styles.css so layer order stays intact');
});

test('audited stylesheets replace bare outline: none with shared :focus-visible rings', () => {
  const checks = [
    {
      file: 'styles/vadPanel.css',
      selector: '.vad-range',
      focusVisibleRe: /\.vad-range:focus-visible\s*\{[\s\S]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring-color\);/
    },
    {
      file: 'styles/recovery.css',
      selector: '.repair-strict-details summary',
      focusVisibleRe: /\.repair-strict-details summary:focus-visible\s*\{[\s\S]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring-color\);/
    },
    {
      file: 'styles/floatingBar.css',
      selector: '.fb-arch-inline-text input',
      focusVisibleRe: /\.fb-arch-inline-text input:focus-visible\s*\{[\s\S]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring-color\);/
    },
    {
      file: 'styles/posterModal.css',
      selector: '.modal-card.poster-modal-card',
      focusVisibleRe: /\.modal-card\.poster-modal-card:focus-visible\s*\{[\s\S]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring-color\);/
    }
  ];

  for (const { file, selector, focusVisibleRe } of checks) {
    const css = readWebFile(file);
    assert.match(
      css,
      focusVisibleRe,
      `${file} must define a :focus-visible ring using shared tokens for ${selector}`
    );
  }
});

test('Topbar exposes header landmark, skip link targeting #stage, and h1 in both web and desktop modes', () => {
  const topbar = readWebFile('components/Topbar.tsx');
  assert.match(topbar, /<header className="topbar-stack">/);
  assert.match(topbar, /<a[\s\S]*href="#stage"[\s\S]*className="sr-only skip-link"/);
  assert.match(topbar, /<h1 className="brand titlebar-brand" data-tauri-drag-region="">/);
  assert.match(topbar, /<h1 className="brand tabbar-brand">/);

  const stage = readWebFile('components/ScoreStage.tsx');
  assert.match(stage, /<main[\s\S]*id="stage"[\s\S]*tabIndex=\{(?:-1|0)\}/);
});

test('RightSidebar labels <aside> directly and uses <h2> for panel titles', () => {
  const sidebar = readWebFile('components/sidebar/RightSidebar.tsx');
  assert.match(sidebar, /<aside[\s\S]*aria-label=\{`\$\{displayTitle\}侧边面板`\}/);
  assert.match(sidebar, /<h2 className="sidebar-title"/);
  assert.doesNotMatch(sidebar, /className=\{`sidebar-pane[^>]*aria-label=/);

  const corpusSidebar = readWebFile('components/CorpusSidebar.tsx');
  assert.match(corpusSidebar, /<aside[\s\S]*aria-label="词条列表侧边栏"/);
  assert.match(corpusSidebar, /<h2 className="corpus-title"/);
});

test('Recovery banners use role="region" and App.tsx mounts a persistent polite live region', () => {
  const parseBanner = readWebFile('components/ParseRecoveryBanner.tsx');
  assert.match(parseBanner, /role="region"/);
  assert.match(parseBanner, /aria-label="文件兼容与修复提示"/);
  assert.doesNotMatch(parseBanner, /role="status"/);
  assert.doesNotMatch(parseBanner, /aria-live=/);

  const corpusBanner = readWebFile('components/CorpusRecoveryBanner.tsx');
  assert.match(corpusBanner, /role="region"/);
  assert.match(corpusBanner, /aria-label="词表异常退出恢复提示"/);
  assert.doesNotMatch(corpusBanner, /role="status"/);
  assert.doesNotMatch(corpusBanner, /aria-live=/);

  const app = readWebFile('App.tsx');
  assert.match(
    app,
    /<div[\s\S]*id="recovery-live-region"[\s\S]*className="sr-only"[\s\S]*role="status"[\s\S]*aria-live="polite"[\s\S]*aria-atomic="true"/
  );
});
