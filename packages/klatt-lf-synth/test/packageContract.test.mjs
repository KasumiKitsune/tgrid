import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walkFiles(dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

test('v0.2.0 package.json exports, .js/.d.ts symbol parity, /presets decoupling, and zero host residue', async () => {
  assert.equal(existsSync(path.join(pkgRoot, 'node_modules')), false, 'Package directory must not contain node_modules');
  assert.equal(existsSync(path.join(pkgRoot, 'LICENSE')), true, 'LICENSE must exist');
  assert.equal(existsSync(path.join(pkgRoot, 'README.md')), true, 'README.md must exist');

  // Verify 100% single-source TypeScript in src/ (zero hand-written .d.ts or legacy .js in src/)
  const srcFiles = walkFiles(path.join(pkgRoot, 'src'));
  assert.ok(srcFiles.length >= 35, 'Expected modular TypeScript source tree');
  for (const f of srcFiles) {
    assert.ok(f.endsWith('.ts') && !f.endsWith('.d.ts'), `Unexpected non-source file in src/: ${f}`);
  }

  const pkgJson = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
  assert.equal(pkgJson.name, 'klatt-lf-synth');
  assert.equal(pkgJson.version, '0.3.1');
  assert.equal(pkgJson.type, 'module');
  assert.equal(pkgJson.sideEffects, false);
  assert.equal(pkgJson.peerDependencies?.['pinyin-pro'], '^3.0.0');
  assert.equal(pkgJson.peerDependenciesMeta?.['pinyin-pro']?.optional, true);

  /** @type {Array<[string, string]>} */
  const subpaths = [
    ['klatt-lf-synth', 'dist/index.d.ts'],
    ['klatt-lf-synth/dsp', 'dist/dsp.d.ts'],
    ['klatt-lf-synth/frontends', 'dist/frontends.d.ts'],
    ['klatt-lf-synth/frontends/mandarin', 'dist/frontends/mandarin.d.ts'],
    ['klatt-lf-synth/frontends/japanese', 'dist/frontends/japanese.d.ts'],
    ['klatt-lf-synth/frontends/english', 'dist/frontends/english.d.ts'],
    ['klatt-lf-synth/export', 'dist/export.d.ts'],
    ['klatt-lf-synth/presets', 'dist/presets.d.ts'],
    ['klatt-lf-synth/presets/mandarin', 'dist/presets/mandarin.d.ts'],
    ['klatt-lf-synth/presets/japanese', 'dist/presets/japanese.d.ts'],
    ['klatt-lf-synth/presets/english', 'dist/presets/english.d.ts'],
    ['klatt-lf-synth/hanzi', 'dist/hanzi.d.ts'],
    ['klatt-lf-synth/browser', 'dist/browser.d.ts'],
  ];

  for (const [spec, dtsRel] of subpaths) {
    const mod = await import(spec);
    const runtimeKeys = Object.keys(mod).sort();
    assert.ok(runtimeKeys.length > 0, `${spec} must export runtime symbols`);

    if (!['klatt-lf-synth', 'klatt-lf-synth/dsp', 'klatt-lf-synth/frontends/mandarin', 'klatt-lf-synth/frontends/japanese', 'klatt-lf-synth/frontends/english'].includes(spec)) {
      const dtsText = readFileSync(path.join(pkgRoot, dtsRel), 'utf8');
      for (const key of runtimeKeys) {
        assert.ok(
          new RegExp(`\\b${key}\\b`).test(dtsText),
          `${spec}: runtime export "${key}" missing from ${dtsRel}`
        );
      }
    }
  }

  // Verify presets & practice banks are completely decoupled from /frontends runtime modules
  const forbiddenInFrontends = [
    'PRESETS',
    'PRACTICE_BANK',
    'MANDARIN_PRESETS',
    'MANDARIN_PRACTICE_BANK',
    'JAPANESE_PRESETS',
    'JAPANESE_PRACTICE_BANK',
    'ENGLISH_PRESETS',
    'ENGLISH_PRACTICE_BANK',
    'getLanguagePresets',
    'extractPresetInput',
    'extractPresetDisplaySub',
  ];
  for (const feSpec of [
    'klatt-lf-synth/frontends',
    'klatt-lf-synth/frontends/mandarin',
    'klatt-lf-synth/frontends/japanese',
    'klatt-lf-synth/frontends/english',
  ]) {
    const feMod = await import(feSpec);
    for (const sym of forbiddenInFrontends) {
      assert.equal(sym in feMod, false, `${feSpec} must not bundle preset/quiz symbol "${sym}"`);
    }
  }

  // Ensure zero host editor / UI plugin residue in all shipped dist .js artifacts
  const distJsFiles = walkFiles(path.join(pkgRoot, 'dist')).filter((f) => f.endsWith('.js'));
  const forbiddenRe = /Phonetics Synth Lab|T·Grid|WebView2|Tauri|gradingEngine|uiPanel|labModal|useEditorStore/;
  for (const full of distJsFiles) {
    const content = readFileSync(full, 'utf8');
    assert.equal(forbiddenRe.test(content), false, `${path.relative(pkgRoot, full)} contains host UI coupling residue`);
  }
});
