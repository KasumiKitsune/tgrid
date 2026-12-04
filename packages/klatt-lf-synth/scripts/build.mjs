import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(pkgRoot, 'src');
const distDir = path.join(pkgRoot, 'dist');

/**
 * Recursively copy `.js` and `.d.ts` artifacts from `src/` into `dist/`.
 * @param {string} fromDir
 * @param {string} toDir
 */
function copyTree(fromDir, toDir) {
  mkdirSync(toDir, { recursive: true });
  for (const entry of readdirSync(fromDir)) {
    const srcPath = path.join(fromDir, entry);
    const dstPath = path.join(toDir, entry);
    const st = statSync(srcPath);
    if (st.isDirectory()) {
      copyTree(srcPath, dstPath);
    } else if (entry.endsWith('.js') || entry.endsWith('.d.ts')) {
      copyFileSync(srcPath, dstPath);
    }
  }
}

if (!existsSync(srcDir)) {
  throw new Error(`Missing source directory: ${srcDir}`);
}

rmSync(distDir, { recursive: true, force: true });
copyTree(srcDir, distDir);

const requiredArtifacts = [
  'index.js',
  'index.d.ts',
  'dsp.js',
  'dsp.d.ts',
  'frontends.js',
  'frontends.d.ts',
  'frontends/mandarin.js',
  'frontends/mandarin.d.ts',
  'frontends/japanese.js',
  'frontends/japanese.d.ts',
  'frontends/english.js',
  'frontends/english.d.ts',
  'hanzi.js',
  'hanzi.d.ts',
  'browser.js',
  'browser.d.ts',
];

for (const rel of requiredArtifacts) {
  const full = path.join(distDir, rel);
  if (!existsSync(full)) {
    throw new Error(`Build verification failed — missing dist/${rel}`);
  }
}
