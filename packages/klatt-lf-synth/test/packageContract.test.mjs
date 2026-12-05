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

test('v0.5.1 package.json exports, .js/.d.ts symbol parity across 19 subpaths, /presets decoupling, and zero host residue', async () => {
  assert.equal(existsSync(path.join(pkgRoot, 'node_modules')), false, 'Package directory must not contain node_modules');
  assert.equal(existsSync(path.join(pkgRoot, 'LICENSE')), true, 'LICENSE must exist');
  assert.equal(existsSync(path.join(pkgRoot, 'README.md')), true, 'README.md must exist');

  // Verify 100% single-source TypeScript in src/ (zero hand-written .d.ts or legacy .js in src/)
  const srcFiles = walkFiles(path.join(pkgRoot, 'src'));
  assert.ok(srcFiles.length >= 36, 'Expected modular TypeScript source tree including presets/singing.ts');
  for (const f of srcFiles) {
    assert.ok(f.endsWith('.ts') && !f.endsWith('.d.ts'), `Unexpected non-source file in src/: ${f}`);
  }

  const pkgJson = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
  assert.equal(pkgJson.name, 'klatt-lf-synth');
  assert.equal(pkgJson.version, '0.5.1');
  assert.equal(pkgJson.type, 'module');
  assert.equal(pkgJson.sideEffects, false);
  assert.equal(pkgJson.peerDependencies?.['pinyin-pro'], '^3.0.0');
  assert.equal(pkgJson.peerDependenciesMeta?.['pinyin-pro']?.optional, true);
  assert.ok(pkgJson.exports['./presets/singing'], 'package.json exports must include ./presets/singing');

  /** @type {Array<[string, string]>} */
  const subpaths = [
    ['klatt-lf-synth', 'dist/index.d.ts'],
    ['klatt-lf-synth/dsp', 'dist/dsp.d.ts'],
    ['klatt-lf-synth/voiceprint', 'dist/voiceprint.d.ts'],
    ['klatt-lf-synth/ipa', 'dist/ipa.d.ts'],
    ['klatt-lf-synth/frontends', 'dist/frontends.d.ts'],
    ['klatt-lf-synth/frontends/mandarin', 'dist/frontends/mandarin.d.ts'],
    ['klatt-lf-synth/frontends/japanese', 'dist/frontends/japanese.d.ts'],
    ['klatt-lf-synth/frontends/english', 'dist/frontends/english.d.ts'],
    ['klatt-lf-synth/frontends/ipa', 'dist/frontends/ipa.d.ts'],
    ['klatt-lf-synth/singing', 'dist/singing.d.ts'],
    ['klatt-lf-synth/export', 'dist/export.d.ts'],
    ['klatt-lf-synth/presets', 'dist/presets.d.ts'],
    ['klatt-lf-synth/presets/mandarin', 'dist/presets/mandarin.d.ts'],
    ['klatt-lf-synth/presets/japanese', 'dist/presets/japanese.d.ts'],
    ['klatt-lf-synth/presets/english', 'dist/presets/english.d.ts'],
    ['klatt-lf-synth/presets/ipa', 'dist/presets/ipa.d.ts'],
    ['klatt-lf-synth/presets/singing', 'dist/presets/singing.d.ts'],
    ['klatt-lf-synth/hanzi', 'dist/hanzi.d.ts'],
    ['klatt-lf-synth/browser', 'dist/browser.d.ts'],
  ];

  assert.equal(subpaths.length, 19, 'Expected all 19 JS entry subpaths to be tested');
  assert.equal(
    Object.keys(pkgJson.exports).length,
    20,
    'Expected 19 JS subpaths + ./package.json in package.json#exports'
  );

  for (const [spec, dtsRel] of subpaths) {
    const mod = await import(spec);
    const runtimeKeys = Object.keys(mod).sort();
    assert.ok(runtimeKeys.length > 0, `${spec} must export runtime symbols`);

    if (
      ![
        'klatt-lf-synth',
        'klatt-lf-synth/dsp',
        'klatt-lf-synth/frontends/mandarin',
        'klatt-lf-synth/frontends/japanese',
        'klatt-lf-synth/frontends/english',
        'klatt-lf-synth/frontends/ipa',
        'klatt-lf-synth/ipa',
      ].includes(spec)
    ) {
      const dtsText = readFileSync(path.join(pkgRoot, dtsRel), 'utf8');
      for (const key of runtimeKeys) {
        assert.ok(
          new RegExp(`\\b${key}\\b`).test(dtsText),
          `${spec}: runtime export "${key}" missing from ${dtsRel}`
        );
      }
    }
  }

  // Verify presets, practice banks, and singing score presets are completely decoupled from /frontends* and /singing
  const forbiddenPresetSymbols = [
    'PRESETS',
    'PRACTICE_BANK',
    'MANDARIN_PRESETS',
    'MANDARIN_PRACTICE_BANK',
    'JAPANESE_PRESETS',
    'JAPANESE_PRACTICE_BANK',
    'ENGLISH_PRESETS',
    'IPA_PRESETS',
    'ENGLISH_PRACTICE_BANK',
    'MANDARIN_SINGING_PRESETS',
    'JAPANESE_SINGING_PRESETS',
    'ENGLISH_SINGING_PRESETS',
    'SINGING_PRESETS',
    'SINGING_PRESETS_BY_LANG',
    'SINGING_PRESET_GROUPS',
    'getLanguagePresets',
    'getSingingPresets',
    'getSingingPresetById',
    'extractPresetInput',
    'extractPresetDisplaySub',
  ];
  for (const coreSpec of [
    'klatt-lf-synth/frontends',
    'klatt-lf-synth/frontends/mandarin',
    'klatt-lf-synth/frontends/japanese',
    'klatt-lf-synth/frontends/english',
    'klatt-lf-synth/frontends/ipa',
    'klatt-lf-synth/ipa',
    'klatt-lf-synth/singing',
  ]) {
    const coreMod = await import(coreSpec);
    for (const sym of forbiddenPresetSymbols) {
      assert.equal(sym in coreMod, false, `${coreSpec} must not bundle preset/quiz symbol "${sym}"`);
    }
  }

  // Verify dist/presets/ipa.js stays a pure zero-import data module
  const ipaPresetsJs = readFileSync(path.join(pkgRoot, 'dist/presets/ipa.js'), 'utf8');
  assert.equal(
    /^\s*import\s/m.test(ipaPresetsJs),
    false,
    'dist/presets/ipa.js must not have runtime imports'
  );

  // Verify dist/presets/singing.js stays a pure zero-import data module
  const singingPresetsJs = readFileSync(path.join(pkgRoot, 'dist/presets/singing.js'), 'utf8');
  assert.equal(
    /^\s*import\s/m.test(singingPresetsJs),
    false,
    'dist/presets/singing.js must not have runtime imports'
  );

  // Ensure zero host editor / UI plugin residue in all shipped dist .js artifacts
  const distJsFiles = walkFiles(path.join(pkgRoot, 'dist')).filter((f) => f.endsWith('.js'));
  const forbiddenRe = /Phonetics Synth Lab|T·Grid|WebView2|Tauri|gradingEngine|uiPanel|labModal|useEditorStore/;
  for (const full of distJsFiles) {
    const content = readFileSync(full, 'utf8');
    assert.equal(forbiddenRe.test(content), false, `${path.relative(pkgRoot, full)} contains host UI coupling residue`);
  }
});
