import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import path from 'node:path';

const GZIP_WASM_PREFIX = '\0tgrid-gzip-wasm:';

/**
 * Intercepts `*.wasm?url` in single-file HTML builds (both relative paths like
 * `../wasm-pkg/tg_wasm_bg.wasm?url` and bare package exports like
 * `klatt-lf-synth/klatt_lf_synth.wasm?url`), compresses the WASM binary with
 * gzip level 9, and emits a `data:application/wasm+gzip;base64,...` data URI
 * decoded at runtime via native `DecompressionStream('gzip')`.
 *
 * Also neutralizes default fallback `new URL('...wasm', import.meta.url)` calls
 * inside `tg_wasm.js` and `klatt-lf-synth` JS glue so Vite/Rollup never emits a
 * second uncompressed inline copy of the WASM binary into `tgrid-standalone.html`.
 */
function gzipInlineWasmPlugin(): Plugin {
  return {
    name: 'tgrid-gzip-inline-wasm',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!importer) return null;
      const qIdx = source.indexOf('?');
      if (qIdx < 0) return null;
      const cleanSource = source.slice(0, qIdx);
      const query = source.slice(qIdx + 1);
      if (!cleanSource.endsWith('.wasm') || !/(?:^|&)url(?:&|$)/.test(query)) return null;

      const cleanImporter = importer.split('?')[0];

      // 1. Resolve via Vite/Rollup first (handles relative paths, workspaces, aliases, and package `exports`)
      const viteResolved = await this.resolve(cleanSource, cleanImporter, { skipSelf: true });
      if (viteResolved && !viteResolved.external) {
        const candidate = viteResolved.id.split('?')[0];
        if (existsSync(candidate)) {
          return `${GZIP_WASM_PREFIX}${path.normalize(candidate)}`;
        }
      }

      // 2. Fallback for relative / absolute paths
      if (cleanSource.startsWith('.') || path.isAbsolute(cleanSource)) {
        const fallback = path.resolve(path.dirname(cleanImporter), cleanSource);
        if (existsSync(fallback)) {
          return `${GZIP_WASM_PREFIX}${path.normalize(fallback)}`;
        }
      }

      // 3. Fallback via Node module resolution (handles package.json `exports` in node_modules)
      try {
        const req = createRequire(cleanImporter);
        const nodeResolved = req.resolve(cleanSource);
        if (existsSync(nodeResolved)) {
          return `${GZIP_WASM_PREFIX}${path.normalize(nodeResolved)}`;
        }
      } catch {
        // Fall through to let Vite report unresolved module if missing
      }

      return null;
    },
    load(id) {
      if (!id.startsWith(GZIP_WASM_PREFIX)) return null;
      const wasmPath = id.slice(GZIP_WASM_PREFIX.length);
      const raw = readFileSync(wasmPath);
      const gz = gzipSync(raw, { level: 9 });
      const dataUri = `data:application/wasm+gzip;base64,${gz.toString('base64')}`;
      return `export default ${JSON.stringify(dataUri)};`;
    },
    transform(code, id) {
      const cleanId = id.split('?')[0].replace(/\\/g, '/');

      if (cleanId.endsWith('/wasm-pkg/tg_wasm.js')) {
        const replaced = code.replace(
          /new\s+URL\(\s*['"`](?:\.\/)?tg_wasm_bg\.wasm['"`]\s*,\s*import\.meta\.url\s*\)/g,
          "''"
        );
        return replaced === code ? null : { code: replaced, map: null };
      }

      if (
        (cleanId.includes('/klatt-lf-synth/') || cleanId.includes('/klatt-wasm/')) &&
        /\.[cm]?js$/.test(cleanId)
      ) {
        const replaced = code.replace(
          /new\s+URL\(\s*['"`][^'"`]*(?:klatt_lf_synth|klatt_wasm_bg)\.wasm['"`]\s*,\s*import\.meta\.url\s*\)/g,
          "''"
        );
        return replaced === code ? null : { code: replaced, map: null };
      }

      return null;
    }
  };
}

function neutralizeWorkerWasmFallbackPlugin(): Plugin {
  return {
    name: 'tgrid-neutralize-worker-wasm-fallback',
    enforce: 'pre',
    transform(code, id) {
      const cleanId = id.split('?')[0].replace(/\\/g, '/');
      if (cleanId.endsWith('/wasm-pkg/tg_wasm.js')) {
        const replaced = code.replace(
          /new\s+URL\(\s*['"`](?:\.\/)?tg_wasm_bg\.wasm['"`]\s*,\s*import\.meta\.url\s*\)/g,
          "''"
        );
        return replaced === code ? null : { code: replaced, map: null };
      }
      return null;
    }
  };
}

export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [gzipInlineWasmPlugin(), react(), viteSingleFile()],
  worker: {
    format: 'iife',
    plugins: () => [neutralizeWorkerWasmFallbackPlugin()]
  },
  build: {
    outDir: 'dist-singlefile',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false
  }
});
