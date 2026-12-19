import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_SRC = path.resolve(__dirname, '../src');
const COMPONENTS_DIR = path.join(WEB_SRC, 'components');
const STYLES_DIR = path.join(WEB_SRC, 'styles');

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function listFilesRecursive(dir, extensions) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, extensions));
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

const MODAL_FILES = [
  'App.tsx',
  'components/AboutModal.tsx',
  'components/BulkDropModal.tsx',
  'components/CorpusBatchRepairModal.tsx',
  'components/ExportModal.tsx',
  'components/OpenRepairModal.tsx',
  'components/PluginModalHost.tsx',
  'components/PosterModal.tsx',
  'components/PreferencesModal.tsx',
  'components/RecoverySaveGuardModal.tsx',
  'components/ShortcutsModal.tsx',
  'components/SplitEqualModal.tsx',
  'components/UnsavedDialog.tsx'
];

const DEPRECATED_FOOTER_CLASSES = [
  'export-modal-foot',
  'unsaved-modal-foot',
  'about-modal-foot',
  'repair-modal-foot',
  'save-guard-foot',
  'bulk-drop-foot'
];

test('all dialog wrappers use ModalShell instead of raw .modal-backdrop elements', () => {
  const tsxFiles = listFilesRecursive(WEB_SRC, ['.tsx']);
  const rawBackdropPattern = /<\w+[^>]*className=["'][^"']*modal-backdrop[^"']*["']/g;

  for (const file of tsxFiles) {
    const rel = path.relative(WEB_SRC, file);
    if (rel === 'components/ModalShell.tsx') continue;
    const src = readText(file);
    const matches = src.match(rawBackdropPattern) ?? [];
    assert.equal(
      matches.length,
      0,
      `Found raw .modal-backdrop wrapper in ${rel}: ${matches.join(', ')}`
    );
  }

  const appSrc = readText(path.join(WEB_SRC, 'App.tsx'));
  assert.match(appSrc, /ariaLabelledBy="corpus-conflict-title"/);
  assert.match(appSrc, /ariaLabelledBy="corpus-confirm-title"/);
  assert.match(appSrc, /closeOnBackdropClick=\{!corpusConflictBusy\}/);
  assert.match(appSrc, /closeOnEscape=\{!corpusConflictBusy\}/);
  assert.match(appSrc, /closeOnBackdropClick=\{!corpusConfirmBusy\}/);
  assert.match(appSrc, /closeOnEscape=\{!corpusConfirmBusy\}/);
  assert.doesNotMatch(
    appSrc,
    /if\s*\(corpusConflictModalRef\.current\)\s*\{[\s\S]*?setCorpusConflictModal\(null\)/,
    'App.tsx should not duplicate Escape handling for corpusConflictModal'
  );
  assert.doesNotMatch(
    appSrc,
    /if\s*\(corpusConfirmModalRef\.current\)\s*\{[\s\S]*?setCorpusConfirmModal\(null\)/,
    'App.tsx should not duplicate Escape handling for corpusConfirmModal'
  );
});

test('all modal footers use shared .modal-foot and no duplicated footer classes remain', () => {
  const editorCss = readText(path.join(STYLES_DIR, 'editor.css'));
  assert.match(editorCss, /\.modal-foot\s*\{[\s\S]*?padding:\s*var\(--space-2\)\s+var\(--space-3\);/);
  assert.match(editorCss, /\.modal-foot\s*\{[\s\S]*?flex-wrap:\s*wrap;/);
  assert.match(editorCss, /\.modal-foot\s*\{[\s\S]*?justify-content:\s*space-between;/);

  const sourceFiles = listFilesRecursive(WEB_SRC, ['.tsx', '.ts', '.css']);
  for (const file of sourceFiles) {
    const rel = path.relative(WEB_SRC, file);
    const src = readText(file);
    for (const deprecated of DEPRECATED_FOOTER_CLASSES) {
      const tokenPattern = new RegExp(`(?<![\\w-])${deprecated}(?![\\w-])`);
      assert.equal(
        tokenPattern.test(src),
        false,
        `Deprecated footer class "${deprecated}" still referenced in ${rel}`
      );
    }
  }

  const filesWithFooters = MODAL_FILES.filter(
    (rel) => rel !== 'components/PreferencesModal.tsx' && rel !== 'components/PluginModalHost.tsx'
  );
  for (const rel of filesWithFooters) {
    const src = readText(path.join(WEB_SRC, rel));
    assert.match(
      src,
      /className="[^"]*\bmodal-foot\b[^"]*"/,
      `Expected .modal-foot in ${rel}`
    );
  }
});

test('PreferencesModal header harmonizes with .modal-head and .modal-title', () => {
  const prefsTsx = readText(path.join(COMPONENTS_DIR, 'PreferencesModal.tsx'));
  assert.match(prefsTsx, /className="modal-head prefs-head"/);
  assert.match(prefsTsx, /className="modal-title prefs-title"/);

  const prefsCss = readText(path.join(STYLES_DIR, 'preferences.css'));
  const prefsHeadBlock = prefsCss.match(/\.prefs-head\s*\{([^}]*)\}/);
  assert.ok(prefsHeadBlock, 'Expected .prefs-head rule in preferences.css');
  assert.doesNotMatch(prefsHeadBlock[1], /background\s*:/);
  assert.doesNotMatch(prefsHeadBlock[1], /border-bottom\s*:/);
  assert.doesNotMatch(prefsHeadBlock[1], /height\s*:/);
});

test('all modal header close buttons define standardized aria-label values', () => {
  const allowedCloseLabels = new Set(['关闭', '取消']);
  const closeButtonPattern = /<button\b((?:(?!<\/button>|<button\b)[\s\S])*?)>\s*<CloseIcon\b/g;

  for (const rel of MODAL_FILES) {
    const src = readText(path.join(WEB_SRC, rel));
    const headSegments = src.split('className="modal-head');
    assert.ok(headSegments.length > 1, `Expected .modal-head in ${rel}`);

    for (let i = 1; i < headSegments.length; i++) {
      // Inspect the header segment up to the modal body/content transition
      const headerSlice = headSegments[i].slice(0, 2200);
      const buttons = [...headerSlice.matchAll(closeButtonPattern)];
      // PreferencesModal also has a clear-search button with <CloseIcon size={10} /> before the header close button
      const headerCloseButtons = buttons.filter(
        (m) => !m[1].includes('prefs-search-clear')
      );
      assert.ok(
        headerCloseButtons.length >= 1,
        `Expected header close button with <CloseIcon /> in ${rel} (modal #${i})`
      );

      for (const match of headerCloseButtons) {
        const attrs = match[1];
        const ariaMatch = attrs.match(/aria-label="([^"]+)"/);
        assert.ok(
          ariaMatch,
          `Missing aria-label on modal header close button in ${rel} (modal #${i})`
        );
        assert.ok(
          allowedCloseLabels.has(ariaMatch[1]),
          `Non-standard close button aria-label "${ariaMatch[1]}" in ${rel} (expected "关闭" or "取消")`
        );
      }
    }
  }
});
