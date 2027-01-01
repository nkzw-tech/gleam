import { cp, mkdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
const base = {
  bundle: true,
  external: ['electron'],
  logLevel: 'info',
  platform: 'node',
  target: 'node24',
};
await mkdir('dist/skills', { recursive: true });
await Promise.all([
  build({
    ...base,
    banner: {
      js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);",
    },
    entryPoints: ['agent/workspaceHost.ts'],
    format: 'esm',
    outfile: 'dist/workspaceHost.mjs',
  }),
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
    entryPoints: ['claude/host.ts'],
    format: 'esm',
    outfile: 'dist/claude.mjs',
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
  cp('mobile/skills', 'dist/skills', { recursive: true }),
  cp('node_modules/@nkzw/design/skills', 'dist/skills', { dereference: true, recursive: true }),
]);
await mkdir('dist/claude-plugin/.claude-plugin', { recursive: true });
await writeFile('dist/claude-plugin/.claude-plugin/plugin.json', JSON.stringify({ name: 'gleam' }));
await cp('dist/skills', 'dist/claude-plugin/skills', { recursive: true });
