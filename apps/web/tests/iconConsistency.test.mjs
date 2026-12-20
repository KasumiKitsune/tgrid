import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const componentsDir = path.resolve(__dirname, '../src/components');

const FORBIDDEN_BUTTON_GLYPHS = new Set(['←', '→', '↑', '↓', '↺', '−', '+', '‹', '›']);

function walkTsxFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsxFiles(fullPath));
    } else if (entry.isFile() && fullPath.endsWith('.tsx')) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function extractStringLiterals(expr) {
  if (!expr) return [];
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return [expr.text];
  }
  if (ts.isParenthesizedExpression(expr)) {
    return extractStringLiterals(expr.expression);
  }
  if (ts.isConditionalExpression(expr)) {
    return [
      ...extractStringLiterals(expr.whenTrue),
      ...extractStringLiterals(expr.whenFalse)
    ];
  }
  return [];
}

test('TSX <button> elements do not render raw Unicode control glyphs instead of @tgrid/icons', () => {
  const files = walkTsxFiles(componentsDir);
  assert.ok(files.length > 0, 'Expected TSX files under apps/web/src/components');

  const violations = [];

  for (const filePath of files) {
    const sourceText = readFileSync(filePath, 'utf8');
    const sourceFile = ts.createSourceFile(
      filePath,
      sourceText,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX
    );

    const visit = (node) => {
      if (
        ts.isJsxElement(node) &&
        ts.isIdentifier(node.openingElement.tagName) &&
        node.openingElement.tagName.text === 'button'
      ) {
        for (const child of node.children) {
          let candidateTexts = [];
          if (ts.isJsxText(child)) {
            candidateTexts = [child.getText(sourceFile)];
          } else if (ts.isJsxExpression(child) && child.expression) {
            candidateTexts = extractStringLiterals(child.expression);
          }

          for (const raw of candidateTexts) {
            const trimmed = raw.trim();
            if (FORBIDDEN_BUTTON_GLYPHS.has(trimmed)) {
              const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
              const rel = path.relative(repoRoot, filePath);
              violations.push(`${rel}:${line + 1} renders raw glyph ${JSON.stringify(trimmed)}`);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
  }

  assert.deepEqual(
    violations,
    [],
    `Found <button> elements rendering raw Unicode control glyphs instead of UiIcon:\n${violations.join('\n')}`
  );
});

test('Topbar BrandLockupLogo uses @tgrid/icons without hardcoded hex fills', () => {
  const topbarPath = path.join(componentsDir, 'Topbar.tsx');
  const topbarSrc = readFileSync(topbarPath, 'utf8');

  assert.match(
    topbarSrc,
    /\bBrandLockupIcon\b/,
    'Topbar.tsx must render BrandLockupIcon from @tgrid/icons'
  );

  const lockupMatch = topbarSrc.match(/const\s+BrandLockupLogo\b[\s\S]*?(?=\nexport\s+)/);
  assert.ok(lockupMatch, 'Topbar.tsx must define BrandLockupLogo');
  const lockupBlock = lockupMatch[0];

  assert.doesNotMatch(
    lockupBlock,
    /<svg\b/i,
    'BrandLockupLogo in Topbar.tsx must not embed a raw inline <svg>'
  );
  assert.doesNotMatch(
    lockupBlock,
    /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/,
    'BrandLockupLogo in Topbar.tsx must not contain hardcoded hex fills'
  );

  const lockupSvgPath = path.join(repoRoot, 'packages/tgrid-icons/svg/brand-lockup.svg');
  const lockupSvg = readFileSync(lockupSvgPath, 'utf8');
  for (const tokenVar of ['--ink', '--accent-blue-vivid', '--rule', '--accent-violet']) {
    assert.ok(
      lockupSvg.includes(`var(${tokenVar}`),
      `packages/tgrid-icons/svg/brand-lockup.svg must reference design token ${tokenVar}`
    );
  }
});
