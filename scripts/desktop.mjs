import { cp, mkdir } from 'node:fs/promises';
import { build } from 'esbuild';
const base = {
  bundle: true,
  external: ['electron'],
  logLevel: 'info',
  platform: 'node',
  target: 'node24',
};
await Promise.all([
  build({
    ...base,
    entryPoints: ['electron/searchWorker.ts'],
    format: 'esm',
    outfile: 'dist/search.mjs',
  }),
  build({
    ...base,
    banner: {
      js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);",
    },
    entryPoints: ['electron/main.ts'],
    format: 'esm',
    outfile: 'dist/main.mjs',
  }),
  build({
    ...base,
    entryPoints: ['electron/preload.ts'],
    format: 'cjs',
    outfile: 'dist/preload.cjs',
  }),
  cp('mobile/skills/gleam', 'dist/skills/gleam', { recursive: true }),
  mkdir('dist/skills', { recursive: true }).then(() =>
    cp('node_modules/@nkzw/design/skills', 'dist/skills', { dereference: true, recursive: true }),
  ),
]);
