import { defineConfig } from 'vite';

// WebKit can reuse the previous index on first launch after an upgrade.
// Keep the two entry URLs valid across embedded builds.
export default defineConfig({
  build: {
    rolldownOptions: {
      output: {
        entryFileNames: 'assets/worldstack.js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
});
