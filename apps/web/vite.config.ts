import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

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
  plugins: [react()],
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
      output: {
        manualChunks
      }
    }
  }
});
