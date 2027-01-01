import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    target: 'chrome105',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        pet: resolve(__dirname, 'pet.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/@lezer/')) {
            return 'markdown-parser';
          }
          if (id.includes('/node_modules/@codemirror/') || id.includes('/node_modules/codemirror/')) {
            return 'editor';
          }
        },
      },
    },
  },
});
