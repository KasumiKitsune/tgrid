import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const normalizePath = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);

const DESKTOP_PUBLIC_ASSETS = [
  'favicon.ico',
  'favicon.png',
  'icon.svg',
  'samples',
  'plugins'
];

function stubWebWasmBridgePlugin(): Plugin {
  const targetBase = normalizePath(path.resolve(__dirname, 'src/bridge/WebWasmBridge'));
  const stubPath = path.resolve(__dirname, 'src/bridge/WebWasmBridge.desktopStub.ts');

  return {
    name: 'stub-web-wasm-bridge',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !source.startsWith('.')) return null;
      const cleanSource = source.split('?')[0];
      const resolved = normalizePath(
        path.resolve(path.dirname(importer), cleanSource).replace(/\.tsx?$/, '')
      );
      if (resolved === targetBase) {
        return stubPath;
      }
      return null;
    }
  };
}

function copyDesktopPublicAssetsPlugin(): Plugin {
  return {
    name: 'copy-desktop-public-assets',
    closeBundle() {
      const publicDir = path.resolve(__dirname, 'public');
      const outDir = path.resolve(__dirname, 'dist-desktop');
      mkdirSync(outDir, { recursive: true });
      for (const rel of DESKTOP_PUBLIC_ASSETS) {
        const src = path.join(publicDir, rel);
        if (existsSync(src)) {
          cpSync(src, path.join(outDir, rel), { recursive: true });
        }
      }
    }
  };
}

function manualChunks(id: string): string | undefined {
  const norm = id.replace(/\\/g, '/');
  if (norm.includes('/node_modules/pinyin-pro/')) return 'vendor-pinyin';
  if (
    norm.includes('/packages/klatt-lf-synth/') ||
    norm.includes('/node_modules/klatt-lf-synth/')
  ) {
    return 'vendor-klatt';
  }
  if (norm.includes('/packages/mandarin-ipa/')) return 'vendor-mandarin-ipa';
  if (
    norm.includes('/node_modules/react/') ||
    norm.includes('/node_modules/react-dom/') ||
    norm.includes('/node_modules/scheduler/')
  ) {
    return 'vendor-react';
  }
  if (
    norm.includes('/node_modules/fflate/') ||
    norm.includes('/node_modules/@floating-ui/') ||
    norm.includes('/node_modules/zustand/') ||
    norm.includes('/node_modules/idb/') ||
    norm.includes('/node_modules/tinykeys/')
  ) {
    return 'vendor-utils';
  }
  return undefined;
}

export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [react(), stubWebWasmBridgePlugin(), copyDesktopPublicAssetsPlugin()],
  optimizeDeps: {
    exclude: ['klatt-lf-synth']
  },
  build: {
    outDir: 'dist-desktop',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks
      }
    }
  }
});
