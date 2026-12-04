import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('package.json exports, .js/.d.ts runtime symbol parity, and clean host decoupling', async () => {
  assert.equal(existsSync(path.join(pkgRoot, 'node_modules')), false, 'Package directory must not contain node_modules');
  assert.equal(existsSync(path.join(pkgRoot, 'LICENSE')), true, 'LICENSE must exist');
  assert.equal(existsSync(path.join(pkgRoot, 'README.md')), true, 'README.md must exist');

  const pkgJson = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
  assert.equal(pkgJson.name, 'klatt-lf-synth');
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
    ['klatt-lf-synth/hanzi', 'dist/hanzi.d.ts'],
    ['klatt-lf-synth/browser', 'dist/browser.d.ts'],
  ];

  for (const [spec, dtsRel] of subpaths) {
    const mod = await import(spec);
    const runtimeKeys = Object.keys(mod).sort();
    assert.ok(runtimeKeys.length > 0, `${spec} must export runtime symbols`);

    if (spec !== 'klatt-lf-synth') {
      const dtsText = readFileSync(path.join(pkgRoot, dtsRel), 'utf8');
      for (const key of runtimeKeys) {
        assert.ok(
          new RegExp(`\\b${key}\\b`).test(dtsText),
          `${spec}: runtime export "${key}" missing from ${dtsRel}`
        );
      }
    }
  }

  // Ensure zero host editor / UI plugin residue in shipped dist artifacts
  const distFiles = [
    'dist/index.js',
    'dist/dsp.js',
    'dist/frontends.js',
    'dist/frontends/mandarin.js',
    'dist/frontends/japanese.js',
    'dist/frontends/english.js',
    'dist/hanzi.js',
    'dist/browser.js',
  ];
  const forbiddenRe = /Phonetics Synth Lab|T·Grid|WebView2|Tauri|gradingEngine|uiPanel|labModal|useEditorStore/;
  for (const rel of distFiles) {
    const content = readFileSync(path.join(pkgRoot, rel), 'utf8');
    assert.equal(forbiddenRe.test(content), false, `${rel} contains host UI coupling residue`);
  }
});
