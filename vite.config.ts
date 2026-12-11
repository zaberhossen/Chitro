import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

/** Lists every emitted file in precache.json for the service worker (offline install). */
function precache(): Plugin {
  return {
    name: 'graphite-precache',
    apply: 'build',
    generateBundle(_opts, bundle) {
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map') && f !== 'pen-test.html');
      files.push('manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png');
      this.emitFile({ type: 'asset', fileName: 'precache.json', source: JSON.stringify(files) });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), precache()],
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        pentest: resolve(import.meta.dirname, 'pen-test.html'),
      },
    },
  },
});
