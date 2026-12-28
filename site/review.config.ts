import { defineConfig } from 'vite-plus';
import manifest from '../package.json' with { type: 'json' };

// Build just the same isolated Codiff document that the desktop app loads.
export default defineConfig({
  base: './',
  build: {
    emptyOutDir: true,
    outDir: '../site/public/codiff',
    rolldownOptions: { checks: { moduleLevelDirective: false }, input: 'frame.html' },
    target: 'es2024',
  },
  define: {
    'import.meta.env.CODIFF_VERSION': JSON.stringify(manifest.dependencies['@nkzw/codiff-core']),
  },
  publicDir: false,
  root: '../review',
});
