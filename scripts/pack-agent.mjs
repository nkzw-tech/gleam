import { cpSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join } from 'node:path';
import { build } from 'esbuild';

const source = join(import.meta.dirname, '../agent');

// In an extracted CLI, agent/ is a sibling of mobile/node_modules. Bundle
// the same locked Fate runtime for both hosts. Keep the protocol shared with
// the provider adapters and retain the relay's existing .ts import paths.
/** @param {string} target */
export async function packAgent(target) {
  const agent = join(target, 'agent');
  cpSync(join(source, 'protocol.ts'), join(agent, 'protocol.ts'));
  cpSync(join(source, 'machines.ts'), join(agent, 'machines.ts'));
  for (const name of [
    'machineHub.ts',
    'repositories.ts',
    'workspace.ts',
    'visual.ts',
    'tools.ts',
  ]) {
    const { metafile } = await build({
      bundle: true,
      entryPoints: [join(source, name)],
      external: ['./protocol.ts'],
      format: 'esm',
      metafile: true,
      minify: true,
      outfile: join(agent, name),
      platform: 'node',
      target: 'node26',
    });
    const [output] = Object.values(metafile.outputs);
    for (const { path } of output.imports) {
      if (!isBuiltin(path) && path !== './protocol.ts') {
        throw Error('Unexpected dependency in the standalone agent runtime: ' + path);
      }
    }
    // Ship the licenses of the dependencies actually included after tree shaking.
    const packages = new Map();
    for (const file of Object.keys(output.inputs)) {
      const match = file.match(/^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//);
      if (match) {
        packages.set(match[2], match[1]);
      }
    }
    for (const [name, path] of packages) {
      cpSync(join(path, 'LICENSE'), join(agent, name.replace('/', '-') + '-LICENSE'));
    }
  }
}
