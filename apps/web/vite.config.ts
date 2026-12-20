import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PACKAGES_PLAYGROUND_ENTRIES: Record<string, string> = {
  'packages-mandarin-ipa': path.resolve(__dirname, 'src/entries/packagesMandarinIpa.ts'),
  'packages-klatt-browser': path.resolve(__dirname, 'src/entries/packagesKlattBrowser.ts')
};

function packagesPlaygroundDevPlugin(): Plugin {
  const devRoutes: Record<string, string> = {
    '/assets/packages-mandarin-ipa.js': '/src/entries/packagesMandarinIpa.ts',
    '/assets/packages-klatt-browser.js': '/src/entries/packagesKlattBrowser.ts'
  };
  return {
    name: 'tgrid-packages-playground-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const urlPath = req.url?.split('?')[0];
        if (urlPath && devRoutes[urlPath]) {
          req.url = devRoutes[urlPath];
        }
        next();
      });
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
  plugins: [react(), packagesPlaygroundDevPlugin()],
  optimizeDeps: {
    exclude: ['klatt-lf-synth']
  },
  server: {
    port: 5173,
    strictPort: true
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        ...PACKAGES_PLAYGROUND_ENTRIES
      },
      preserveEntrySignatures: 'exports-only',
      output: {
        manualChunks,
        entryFileNames(chunkInfo) {
          if (chunkInfo.name in PACKAGES_PLAYGROUND_ENTRIES) {
            return 'assets/[name].js';
          }
          return 'assets/[name]-[hash].js';
        }
      }
    }
  }
});
