// The Docker context must never include a local profile, deployment state or .env.
import { rmSync, mkdirSync, copyFileSync, cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
const image = join(import.meta.dirname, 'image/runtime');
rmSync(image, { force: true, recursive: true });
for (const [directory, files] of Object.entries({
  codex: ['blocker.ts', 'blockers.ts', 'browser.ts', 'drafts.ts', 'protocol.ts', 'requests.ts'],
  mobile:
    'access cli install parts platform app-data catalog chat-channel chat claude-channel devices live local messages phone-links phone registry relay routes server watch websocket'
      .split(' ')
      .map((name) => name + '.mjs'),
})) {
  mkdirSync(join(image, directory), { recursive: true });
  for (const file of files) {
    copyFileSync(join(import.meta.dirname, '../..', directory, file), join(image, directory, file));
  }
}
copyFileSync(join(import.meta.dirname, 'image/host.mjs'), join(image, 'host.mjs'));

cpSync(join(import.meta.dirname, '../../node_modules/@nkzw/design/skills'), join(image, 'skills'), {
  dereference: true,
  recursive: true,
});
cpSync(join(import.meta.dirname, '../skills/gleam'), join(image, 'skills/gleam'), {
  recursive: true,
});

// Build the same session host as desktop. Keep SDK code out of the Worker.
await build({
  banner: {
    js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);",
  },
  bundle: true,
  entryPoints: [join(import.meta.dirname, '../../claude/host.ts')],
  format: 'esm',
  outfile: join(image, 'claude.mjs'),
  platform: 'node',
  target: 'node26',
});
mkdirSync(join(image, 'claude-plugin/.claude-plugin'), { recursive: true });
cpSync(join(image, 'skills'), join(image, 'claude-plugin/skills'), { recursive: true });
writeFileSync(
  join(image, 'claude-plugin/.claude-plugin/plugin.json'),
  JSON.stringify({ name: 'gleam' }),
);
