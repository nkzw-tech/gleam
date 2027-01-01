// The Docker context must never include a local profile, deployment state or .env.
import { rmSync, mkdirSync, copyFileSync, cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { packAgent } from '../../scripts/pack-agent.mjs';
const image = join(import.meta.dirname, 'image/runtime');
rmSync(image, { force: true, recursive: true });
for (const [directory, files] of Object.entries({
  codex:
    'activity blocker blockers browser delivery drafts inspection protocol reliability requests reviewFiles reviewIndex reviewLinks usage'
      .split(' ')
      .map((name) => name + '.ts'),
  mobile:
    'access cli install parts platform app-data catalog chat-channel chat claude-channel devices live local messages phone-links phone registry relay routes server uploads watch websocket widgets workspacePhone'
      .split(' ')
      .map((name) => name + '.mjs'),
})) {
  mkdirSync(join(image, directory), { recursive: true });
  for (const file of files) {
    copyFileSync(join(import.meta.dirname, '../..', directory, file), join(image, directory, file));
  }
}
await packAgent(image);
copyFileSync(join(import.meta.dirname, 'image/host.mjs'), join(image, 'host.mjs'));

cpSync(join(import.meta.dirname, '../../node_modules/@nkzw/design/skills'), join(image, 'skills'), {
  dereference: true,
  recursive: true,
});
cpSync(join(import.meta.dirname, '../skills'), join(image, 'skills'), {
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
