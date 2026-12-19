import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const IPA_DOCK_PATH = path.join(REPO_ROOT, 'apps/web/src/components/IpaDock.tsx');

let loadedBundle = null;
let tmpDir = null;

async function loadIpaDockModule() {
  if (loadedBundle) return loadedBundle;
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tgrid-ipadock-test-'));
  const outFile = path.join(tmpDir, 'ipadock-bundle.mjs');

  const mockPlugins = {
    name: 'mock-ipadock-deps',
    setup(build) {
      build.onResolve({ filter: /^\.\.\/bridge\/PlatformBridge$/ }, () => ({
        path: 'mock-platform-bridge',
        namespace: 'mock-bridge'
      }));
      build.onLoad({ filter: /.*/, namespace: 'mock-bridge' }, () => ({
        contents: `
          export function getPlatformBridge() {
            return {
              lookupIpaSymbol: async (sym) => ({
                display: sym,
                name: 'IPA ' + sym,
                yunlong: ['yl'],
                praat: 'pr',
                unicode: 'U+0259'
              })
            };
          }
        `,
        loader: 'js'
      }));

      build.onResolve({ filter: /^\.\.\/store\/useEditorStore$/ }, () => ({
        path: 'mock-editor-store',
        namespace: 'mock-store'
      }));
      build.onLoad({ filter: /.*/, namespace: 'mock-store' }, () => ({
        contents: `
          const state = {
            mode: 'edit',
            ipaDockOpen: true,
            ipaFloating: false,
            sidebarOpen: false,
            sidebarWidth: 320,
            setIpaDockOpen(v) { state.ipaDockOpen = v; },
            setIpaFloating(v) { state.ipaFloating = v; }
          };
          export function useEditorStore(selector) {
            return selector ? selector(state) : state;
          }
          useEditorStore.setState = (patch) => Object.assign(state, patch);
          useEditorStore.getState = () => state;
        `,
        loader: 'js'
      }));
    }
  };

  const resolveExternalPlugin = {
    name: 'resolve-node-externals',
    setup(build) {
      build.onResolve({ filter: /^(react|react\/jsx-runtime|react-dom)(\/.*)?$/ }, (args) => ({
        path: import.meta.resolve(args.path),
        external: true
      }));
    }
  };

  const entryPath = path.join(tmpDir, 'entry.ts');
  await fs.writeFile(
    entryPath,
    `
      export { IpaDock, clampFloatSize, getNextRovingIndex, FLOAT_SIZE_PRESETS } from ${JSON.stringify(IPA_DOCK_PATH)};
      export { useEditorStore } from '../store/useEditorStore';
    `,
    'utf8'
  );

  await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: outFile,
    plugins: [mockPlugins, resolveExternalPlugin],
    jsx: 'automatic'
  });

  loadedBundle = await import(pathToFileURL(outFile).href);
  return loadedBundle;
}

test.after(async () => {
  if (tmpDir) {
    await fs.rm(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
});

test('clampFloatSize clamps dimensions to minimum bounds and viewport limits', async () => {
  const { clampFloatSize } = await loadIpaDockModule();

  const minClamped = clampFloatSize(100, 80, { left: 100, top: 100 }, { width: 1280, height: 800 });
  assert.equal(minClamped.width, 420);
  assert.equal(minClamped.height, 220);

  const maxClamped = clampFloatSize(2000, 1500, { left: 200, top: 120 }, { width: 1000, height: 600 });
  assert.equal(maxClamped.maxWidth, 792); // 1000 - 200 - 8
  assert.equal(maxClamped.maxHeight, 452); // 600 - 120 - 28
  assert.equal(maxClamped.width, 792);
  assert.equal(maxClamped.height, 452);

  // Small viewport still respects minWidth/minHeight floor
  const tinyVp = clampFloatSize(500, 300, { left: 300, top: 300 }, { width: 400, height: 400 });
  assert.equal(tinyVp.width, 420);
  assert.equal(tinyVp.height, 220);
});

test('getNextRovingIndex supports horizontal, vertical, Home, End, and wrap-around', async () => {
  const { getNextRovingIndex } = await loadIpaDockModule();

  assert.equal(getNextRovingIndex(0, 5, 'ArrowRight'), 1);
  assert.equal(getNextRovingIndex(4, 5, 'ArrowRight'), 0);
  assert.equal(getNextRovingIndex(0, 5, 'ArrowLeft'), 4);
  assert.equal(getNextRovingIndex(2, 5, 'Home'), 0);
  assert.equal(getNextRovingIndex(2, 5, 'End'), 4);
  assert.equal(getNextRovingIndex(1, 5, 'ArrowDown'), 2);
  assert.equal(getNextRovingIndex(0, 5, 'ArrowUp'), 4);

  // Horizontal-only mode for tabs ignores ArrowUp/ArrowDown
  assert.equal(getNextRovingIndex(1, 5, 'ArrowDown', true), null);
  assert.equal(getNextRovingIndex(1, 5, 'ArrowUp', true), null);
  assert.equal(getNextRovingIndex(1, 5, 'ArrowRight', true), 2);
  assert.equal(getNextRovingIndex(1, 5, 'Enter'), null);
  assert.equal(getNextRovingIndex(0, 0, 'ArrowRight'), null);
});

test('FLOAT_SIZE_PRESETS defines compact, default, and expanded presets in ascending order', async () => {
  const { FLOAT_SIZE_PRESETS } = await loadIpaDockModule();
  assert.deepEqual(
    FLOAT_SIZE_PRESETS.map((p) => p.id),
    ['compact', 'default', 'expanded']
  );
  assert.ok(FLOAT_SIZE_PRESETS[0].width < FLOAT_SIZE_PRESETS[1].width);
  assert.ok(FLOAT_SIZE_PRESETS[1].width < FLOAT_SIZE_PRESETS[2].width);
  assert.ok(FLOAT_SIZE_PRESETS[0].height < FLOAT_SIZE_PRESETS[1].height);
  assert.ok(FLOAT_SIZE_PRESETS[1].height < FLOAT_SIZE_PRESETS[2].height);
});

test('IpaDock renders accessible tablist, roving tabIndex, close aria-label, and keyboard-focusable controls', async () => {
  const { IpaDock, useEditorStore } = await loadIpaDockModule();
  useEditorStore.setState({ mode: 'edit', ipaDockOpen: true, ipaFloating: false });
  const html = renderToStaticMarkup(React.createElement(IpaDock, { onInsertSymbol: () => {} }));

  assert.match(html, /class="ipa-dock open\b/);

  // Tablist and tabs with aria-selected + roving tabIndex
  assert.match(html, /role="tablist"/);
  const tabMatches = [...html.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map((m) => m[0]);
  assert.equal(tabMatches.length, 5);
  assert.match(tabMatches[0], /aria-selected="true"/);
  assert.match(tabMatches[0], /tabindex="0"/);
  for (let i = 1; i < tabMatches.length; i++) {
    assert.match(tabMatches[i], /aria-selected="false"/);
    assert.match(tabMatches[i], /tabindex="-1"/);
  }

  // Toolbar dock/float button and close button are focusable (no tabindex="-1") and close has aria-label
  const actionsMatch = html.match(/<div class="ipa-dock-actions">([\s\S]*?)<\/div>/);
  assert.ok(actionsMatch, 'Expected .ipa-dock-actions container');
  assert.doesNotMatch(actionsMatch[1], /tabindex="-1"/);
  assert.match(actionsMatch[1], /aria-label="关闭音标盘"/);

  // Recent keys use roving tabIndex (first key tabindex="0", rest "-1")
  const recentMatches = [...html.matchAll(/<button[^>]*class="ipa-key recent-key[^"]*"[^>]*>/g)].map(
    (m) => m[0]
  );
  assert.ok(recentMatches.length >= 10);
  assert.match(recentMatches[0], /tabindex="0"/);
  for (let i = 1; i < recentMatches.length; i++) {
    assert.match(recentMatches[i], /tabindex="-1"/);
  }

  // Each symbol key group has exactly one tabindex="0" key
  const groupMatches = [...html.matchAll(/<div class="ipa-group-grid">([\s\S]*?)<\/div>/g)];
  assert.ok(groupMatches.length >= 4);
  for (const grp of groupMatches) {
    const tabZeroCount = (grp[1].match(/tabindex="0"/g) || []).length;
    assert.equal(tabZeroCount, 1, 'Each symbol group must have exactly 1 roving tabIndex=0 key');
  }

  // Docked mode does not render floating resizer
  assert.doesNotMatch(html, /class="ipa-dock-resizer"/);
});

test('IpaDock in floating mode renders focusable separator resizer with ARIA value attributes', async () => {
  const { IpaDock, useEditorStore } = await loadIpaDockModule();
  useEditorStore.setState({ mode: 'edit', ipaDockOpen: true, ipaFloating: true });
  const html = renderToStaticMarkup(React.createElement(IpaDock, { onInsertSymbol: () => {} }));

  const resizerMatch = html.match(/<div[^>]*class="ipa-dock-resizer"[^>]*>/);
  assert.ok(resizerMatch, 'Expected floating .ipa-dock-resizer');
  const tag = resizerMatch[0];
  assert.match(tag, /role="separator"/);
  assert.match(tag, /tabindex="0"/);
  assert.match(tag, /aria-label="调整音标盘大小"/);
  assert.match(tag, /aria-valuemin="420"/);
  assert.match(tag, /aria-valuemax="\d+"/);
  assert.match(tag, /aria-valuenow="\d+"/);
});

test('IpaDock source wires symbol insertion to onClick (not onMouseDown) and preserves preventDefault on mouseDown', async () => {
  const src = await fs.readFile(IPA_DOCK_PATH, 'utf8');
  assert.doesNotMatch(src, /onMouseDown=\{\([^)]*\)\s*=>\s*handleKeyPress/);
  assert.match(src, /onClick=\{\(\)\s*=>\s*handleKeyPress\(sym\)\}/);
  assert.match(src, /onClick=\{\(\)\s*=>\s*handleKeyPress\(cfg\.sym,\s*cfg\.tiebar\)\}/);
  assert.match(src, /onMouseDown=\{\(e\)\s*=>\s*e\.preventDefault\(\)\}/);
  assert.match(src, /onFocus=\{\(\)\s*=>\s*\{[\s\S]*?inspectSymbol\(sym\)/);
  assert.match(src, /onFocus=\{\(\)\s*=>\s*\{[\s\S]*?inspectSymbol\(cfg\.sym\)/);
});
