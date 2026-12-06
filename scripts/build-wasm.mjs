import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const crateDir = path.join(root, 'crates', 'tg-wasm');
const outDir = path.join(root, 'apps', 'web', 'src', 'wasm-pkg');

mkdirSync(outDir, { recursive: true });

const wasmPackCmd = process.platform === 'win32'
  ? path.join(root, 'node_modules', '.bin', 'wasm-pack.cmd')
  : path.join(root, 'node_modules', '.bin', 'wasm-pack');

const bin = existsSync(wasmPackCmd) ? `"${wasmPackCmd}"` : 'wasm-pack';
const isDev = process.argv.includes('--dev');
const disableOpt =
  isDev ||
  process.argv.includes('--no-opt') ||
  process.env.TGRID_WASM_NO_OPT === '1';
const disableSimd =
  process.argv.includes('--no-simd') ||
  process.env.TGRID_WASM_NO_SIMD === '1';
const modeArg = isDev ? '--dev' : '--release';
const optArg = disableOpt ? ' --no-opt' : '';

const existingRustflags = (process.env.RUSTFLAGS || '').trim();
const hasSimdFlag = /\+simd128\b/.test(existingRustflags);
const rustflags =
  disableSimd || hasSimdFlag
    ? existingRustflags
    : [existingRustflags, '-C target-feature=+simd128'].filter(Boolean).join(' ');

// Respect root Cargo.toml's per-crate `[profile.release]` (`opt-level = "z"` global,
// `[profile.release.package.tg-dsp] opt-level = 3`) instead of forcing global `opt-level = "s"`.
const buildEnv = isDev
  ? {
      ...process.env,
      ...(rustflags ? { RUSTFLAGS: rustflags } : {})
    }
  : {
      ...process.env,
      ...(rustflags ? { RUSTFLAGS: rustflags } : {}),
      // Keep `target_features` intact for wasm-bindgen; wasm-opt strips `name`/`producers` afterward.
      CARGO_PROFILE_RELEASE_STRIP: disableOpt ? 'true' : 'false'
    };

console.log(
  `[build-wasm] Compiling tg-wasm (${modeArg}${optArg}${disableSimd ? ' no-simd' : ' +simd128'}) -> ${outDir}`
);
execSync(`${bin} build "${crateDir}" --target web --out-dir "${outDir}" ${modeArg}${optArg}`, {
  cwd: root,
  env: buildEnv,
  stdio: 'inherit'
});

// Remove generated .gitignore so Vite & Git treat pkg predictably (git ignores wasm-pkg in root .gitignore)
const pkgGitignore = path.join(outDir, '.gitignore');
if (existsSync(pkgGitignore)) rmSync(pkgGitignore);
