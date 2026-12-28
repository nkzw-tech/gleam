// The Docker context must never include a local profile, deployment state or .env.
import { rmSync, mkdirSync, copyFileSync, cpSync } from 'node:fs';
import { join } from 'node:path';
const image = join(import.meta.dirname, 'image/runtime');
rmSync(image, { force: true, recursive: true });
for (const [directory, files] of Object.entries({
  codex: ['blocker.ts', 'blockers.ts', 'browser.ts', 'protocol.ts', 'requests.ts'],
  mobile:
    'access cli install parts platform app-data catalog chat-channel chat devices local messages phone-links phone registry relay routes server watch'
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
