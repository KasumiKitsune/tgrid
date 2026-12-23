import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');

function readWebFile(relPath) {
  return fs.readFileSync(path.join(WEB_ROOT, relPath), 'utf8');
}

function extractJsxBlocks(src, tagName) {
  const blocks = [];
  const regex = new RegExp(`<${tagName}\\b`, 'g');
  let match;
  while ((match = regex.exec(src)) !== null) {
    const start = match.index;
    let i = start + match[0].length;
    let braceDepth = 0;
    let inQuote = null;
    while (i < src.length) {
      const ch = src[i];
      if (inQuote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'" || ch === '`') {
        inQuote = ch;
      } else if (ch === '{') {
        braceDepth += 1;
      } else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
      } else if (braceDepth === 0 && ch === '/' && src[i + 1] === '>') {
        blocks.push(src.slice(start, i + 2));
        break;
      }
      i += 1;
    }
  }
  return blocks;
}

test('ScrubNumberInput renders semantic <label htmlFor>, forwards ARIA naming props, suppresses post-drag click, and warns in dev mode', () => {
  const src = readWebFile('src/components/ScrubNumberInput.tsx');
  assert.match(src, /\buseId\b/);
  assert.match(src, /<label\s+htmlFor=\{inputId\}\s+className="scrub-label"\s+onClick=\{handleLabelClick\}>/);
  assert.doesNotMatch(src, /<span\s+className="scrub-label">/);
  assert.match(src, /id=\{inputId\}/);
  assert.match(src, /aria-label=\{normalizedAriaLabel \|\| undefined\}/);
  assert.match(src, /aria-labelledby=\{normalizedAriaLabelledBy \|\| undefined\}/);
  assert.match(src, /suppressNextLabelClickRef/);
  assert.match(src, /import\.meta\.env\?\.DEV/);
  assert.match(src, /console\.warn\(/);
});

test('InspectorPanel associates all 12 ScrubNumberInput call sites with <label htmlFor> and ariaLabelledBy', () => {
  const src = readWebFile('src/components/sidebar/InspectorPanel.tsx');
  assert.match(src, /\buseId\b/);
  const blocks = extractJsxBlocks(src, 'ScrubNumberInput');
  assert.equal(blocks.length, 12, 'Expected 12 ScrubNumberInput call sites in InspectorPanel.tsx');

  for (const block of blocks) {
    const idMatch = block.match(/\bid=\{\`\$\{scrubIdPrefix\}-([a-z0-9-]+)\`\}/);
    const labelledByMatch = block.match(
      /\bariaLabelledBy=\{\`\$\{scrubIdPrefix\}-([a-z0-9-]+)-lbl\`\}/
    );
    assert.ok(idMatch, `InspectorPanel ScrubNumberInput must pass id: ${block.slice(0, 120)}`);
    assert.ok(
      labelledByMatch,
      `InspectorPanel ScrubNumberInput must pass ariaLabelledBy: ${block.slice(0, 120)}`
    );
    assert.equal(idMatch[1], labelledByMatch[1]);
    const suffix = idMatch[1];
    assert.ok(
      src.includes(`id={\`\${scrubIdPrefix}-${suffix}-lbl\`}`) &&
        src.includes(`htmlFor={\`\${scrubIdPrefix}-${suffix}\`}`),
      `InspectorPanel must render matching <label id=... htmlFor=...> for ${suffix}`
    );
  }
});

test('FloatingActionBar associates all 6 popover and 4 inline ScrubNumberInput call sites', () => {
  const src = readWebFile('src/components/FloatingActionBar.tsx');
  assert.match(src, /\buseId\b/);
  const blocks = extractJsxBlocks(src, 'ScrubNumberInput');
  assert.equal(blocks.length, 10, 'Expected 10 ScrubNumberInput call sites in FloatingActionBar.tsx');

  let inlineCount = 0;
  let popoverCount = 0;
  for (const block of blocks) {
    if (/\blabel=/.test(block)) {
      inlineCount += 1;
    } else {
      popoverCount += 1;
      const idMatch = block.match(/\bid=\{\`\$\{scrubIdPrefix\}-([a-z0-9-]+)\`\}/);
      const labelledByMatch = block.match(
        /\bariaLabelledBy=\{\`\$\{scrubIdPrefix\}-([a-z0-9-]+)-lbl\`\}/
      );
      assert.ok(idMatch, `FloatingActionBar popover ScrubNumberInput must pass id: ${block.slice(0, 120)}`);
      assert.ok(
        labelledByMatch,
        `FloatingActionBar popover ScrubNumberInput must pass ariaLabelledBy: ${block.slice(0, 120)}`
      );
      assert.equal(idMatch[1], labelledByMatch[1]);
      const suffix = idMatch[1];
      assert.ok(
        src.includes(`id={\`\${scrubIdPrefix}-${suffix}-lbl\`}`) &&
          src.includes(`htmlFor={\`\${scrubIdPrefix}-${suffix}\`}`),
        `FloatingActionBar must render matching <label id=... htmlFor=...> for ${suffix}`
      );
    }
  }
  assert.equal(inlineCount, 4, 'Expected 4 inline ScrubNumberInput call sites');
  assert.equal(popoverCount, 6, 'Expected 6 popover ScrubNumberInput call sites');
  assert.equal(
    (src.match(/<label[\s\S]*?className="fb-arch-time-col-lbl"/g) ?? []).length,
    6,
    'Expected 6 <label className="fb-arch-time-col-lbl"> elements for popover ScrubNumberInput fields'
  );
});

test('ExportModal passes explicit label prop to both custom range ScrubNumberInput call sites', () => {
  const src = readWebFile('src/components/ExportModal.tsx');
  const blocks = extractJsxBlocks(src, 'ScrubNumberInput');
  assert.equal(blocks.length, 2, 'Expected 2 ScrubNumberInput call sites in ExportModal.tsx');
  assert.ok(blocks[0].includes('label="起 (秒)"'));
  assert.ok(blocks[1].includes('label="止 (秒)"'));
});

test('ScrubNumberInputProps enforces at least one naming prop at TypeScript compile time', () => {
  const configPath = path.join(WEB_ROOT, 'tsconfig.json');
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  assert.equal(configFile.error, undefined);
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, WEB_ROOT);

  const normalizePath = (p) => {
    const posix = p.replace(/\\/g, '/');
    return process.platform === 'win32' ? posix.toLowerCase() : posix;
  };
  const virtualFile = path
    .join(WEB_ROOT, 'src', '__scrub_a11y_typecheck_virtual__.tsx')
    .replace(/\\/g, '/');
  const normalizedVirtualFile = normalizePath(virtualFile);
  const isVirtualFile = (f) => normalizePath(f) === normalizedVirtualFile;
  const virtualSource = `
    import React from 'react';
    import { ScrubNumberInput } from './components/ScrubNumberInput';

    export const validWithLabel = <ScrubNumberInput label="起始" value={0} onCommit={() => {}} />;
    export const validWithAriaLabel = <ScrubNumberInput ariaLabel="起始" value={0} onCommit={() => {}} />;
    export const validWithAriaLabelledBy = (
      <ScrubNumberInput id="x" ariaLabelledBy="x-lbl" value={0} onCommit={() => {}} />
    );
    export const invalidWithoutName = <ScrubNumberInput value={0} onCommit={() => {}} />;
    export const invalidWithOnlyId = <ScrubNumberInput id="only-id" value={0} onCommit={() => {}} />;
  `;

  const host = ts.createCompilerHost(parsed.options);
  const origGetSourceFile = host.getSourceFile.bind(host);
  const origFileExists = host.fileExists.bind(host);
  const origReadFile = host.readFile.bind(host);

  host.fileExists = (f) => (isVirtualFile(f) ? true : origFileExists(f));
  host.readFile = (f) => (isVirtualFile(f) ? virtualSource : origReadFile(f));
  host.getSourceFile = (fileName, languageVersion, onError) => {
    if (isVirtualFile(fileName)) {
      return ts.createSourceFile(fileName, virtualSource, languageVersion);
    }
    return origGetSourceFile(fileName, languageVersion, onError);
  };

  const program = ts.createProgram([virtualFile], { ...parsed.options, noEmit: true }, host);
  const diagnostics = ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.file && isVirtualFile(d.file.fileName));

  const errorLines = diagnostics.map(
    (d) => d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1
  );

  // Lines 5-9 are valid, lines 10 and 11 must fail typechecking
  assert.ok(
    errorLines.includes(10),
    `Expected compile error on unlabeled ScrubNumberInput (line 10), got lines: ${errorLines}`
  );
  assert.ok(
    errorLines.includes(11),
    `Expected compile error on id-only ScrubNumberInput (line 11), got lines: ${errorLines}`
  );
  assert.ok(
    !errorLines.some((line) => line >= 5 && line <= 9),
    `Unexpected compile errors on valid ScrubNumberInput usages: ${diagnostics
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
      .join('; ')}`
  );
});
