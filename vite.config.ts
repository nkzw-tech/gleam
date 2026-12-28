import nkzw from '@nkzw/oxlint-config/vite-plus/with-sorting';
import react from '@vitejs/plugin-react';
import { configDefaults, defineConfig } from 'vite-plus';
import { fastForks } from 'vitest-pool-fastforks';
import manifest from './package.json' with { type: 'json' };
import { projectIcons } from './scripts/projectIcons.ts';
export default defineConfig({
  base: './',
  build: { rolldownOptions: { input: ['index.html', 'review/frame.html'] }, target: 'es2024' },
  define: {
    'import.meta.env.CODIFF_VERSION': JSON.stringify(manifest.dependencies['@nkzw/codiff-core']),
  },
  fmt: {
    experimentalSortImports: { newlinesBetween: false },
    experimentalSortPackageJson: { sortScripts: true },
    ignorePatterns: [
      'mobile/platform.local.json',
      'mobile/void.lock.json',
      'mobile/.void/**',
      'mobile/.cloudflare/**',
      'mobile/.wrangler/**',
      'mobile/dist/**',
      'dist/**',
      'out/**',
      'pnpm-lock.yaml',
    ],
    singleQuote: true,
  },
  lint: {
    env: { browser: true, node: true },
    extends: [nkzw],
    ignorePatterns: [
      'mobile/platform.local.json',
      'mobile/void.lock.json',
      'mobile/.void/**',
      'mobile/.cloudflare/**',
      'mobile/.wrangler/**',
      'mobile/dist/**',
      'dist/**',
      'out/**',
    ],
    options: { typeAware: true, typeCheck: true },
    overrides: [{ files: ['scripts/**/*.mjs', 'mobile/*.mjs'], rules: { 'no-console': 'off' } }],
  },
  plugins: [
    projectIcons,
    react({ compiler: true, exclude: [/node_modules/, /\/dist\//], include: /\.[jt]sx?$/ }),
  ],
  resolve: {
    dedupe: [
      'react',
      'react-dom',
      '@nkzw/design',
      '@nkzw/design-editor',
      '@phosphor-icons/react',
      '@nkzw/fate',
      'react-fate',
    ],
  },
  staged: { '*': 'vp check --fix' },
  test: {
    clearMocks: true,
    exclude: [...configDefaults.exclude, 'mobile/**', 'dist/**', 'out/**'],
    pool: fastForks(),
  },
});
