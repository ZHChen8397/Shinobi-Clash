import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  optimizeDeps: {
    exclude: ['@shinobi-clash/shared-sim'],
  },
  server: {
    fs: {
      allow: [path.resolve(__dirname, '../..')],
    },
  },
  build: {
    target: 'es2022',
  },
});
