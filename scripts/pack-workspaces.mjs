import { build } from 'esbuild';
export async function packWorkspaces(dir) {
  await build({
    banner: {
      js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);",
    },
    bundle: true,
    entryPoints: { claude: 'claude/host.ts', workspaceHost: 'agent/workspaceHost.ts' },
    format: 'esm',
    outdir: dir,
    outExtension: { '.js': '.mjs' },
    platform: 'node',
    target: 'node26',
  });
}
