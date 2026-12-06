import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';

const GZIP_WASM_PREFIX = '\0tgrid-gzip-wasm:';

/**
 * Intercepts `*.wasm?url` in single-file HTML builds, compresses the WASM binary
 * with gzip level 9, and emits a `data:application/wasm+gzip;base64,...` data URI
 * decoded at runtime by `WebWasmBridge.ts` via native `DecompressionStream('gzip')`.
 */
function gzipInlineWasmPlugin(): Plugin {
  return {
    name: 'tgrid-gzip-inline-wasm',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !source.endsWith('.wasm?url')) return null;
      const cleanSource = source.slice(0, -'?url'.length);
      const resolved = path.resolve(path.dirname(importer), cleanSource);
      return `${GZIP_WASM_PREFIX}${resolved}`;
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
      const norm = id.replace(/\\/g, '/');
      if (!norm.endsWith('/wasm-pkg/tg_wasm.js')) return null;
      const replaced = code.replace(/new\s+URL\(\s*['"]tg_wasm_bg\.wasm['"]\s*,\s*import\.meta\.url\s*\)/g, "''");
      if (replaced === code) return null;
      return { code: replaced, map: null };
    }
  };
}

export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [gzipInlineWasmPlugin(), react(), viteSingleFile()],
  build: {
    outDir: 'dist-singlefile',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false
  }
});
