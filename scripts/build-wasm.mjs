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
const modeArg = isDev ? '--dev' : '--release';
const optArg = disableOpt ? ' --no-opt' : '';

const buildEnv = isDev
  ? process.env
  : {
      ...process.env,
      // Optimize WASM for compact bundle size + fast DSP/NN execution without
      // altering desktop `[profile.release]` (`opt-level = 3`).
      CARGO_PROFILE_RELEASE_OPT_LEVEL: process.env.CARGO_PROFILE_RELEASE_OPT_LEVEL || 's',
      CARGO_PROFILE_RELEASE_LTO: process.env.CARGO_PROFILE_RELEASE_LTO || 'fat',
      // Keep `target_features` intact for wasm-bindgen; wasm-opt strips `name` afterward.
      CARGO_PROFILE_RELEASE_STRIP: disableOpt ? 'true' : 'false'
    };

console.log(`[build-wasm] Compiling tg-wasm (${modeArg}${optArg}) -> ${outDir}`);
try {
  execSync(`${bin} build "${crateDir}" --target web --out-dir "${outDir}" ${modeArg}${optArg}`, {
    cwd: root,
    env: buildEnv,
    stdio: 'inherit'
  });
} catch (err) {
  if (disableOpt) throw err;
  console.warn(
    '[build-wasm] wasm-opt failed (possibly offline); retrying with --no-opt + strip=true...'
  );
  execSync(`${bin} build "${crateDir}" --target web --out-dir "${outDir}" ${modeArg} --no-opt`, {
    cwd: root,
    env: {
      ...buildEnv,
      CARGO_PROFILE_RELEASE_STRIP: 'true'
    },
    stdio: 'inherit'
  });
}

// Remove generated .gitignore so Vite & Git treat pkg predictably (git ignores wasm-pkg in root .gitignore)
const pkgGitignore = path.join(outDir, '.gitignore');
if (existsSync(pkgGitignore)) rmSync(pkgGitignore);
