import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import electron from 'electron';

if (process.platform !== 'darwin') {
  throw new Error('Local .app packaging requires macOS. Use pnpm start on other systems.');
}

const root = resolve(import.meta.dirname, '..');
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const name = manifest.productName;
const identifier = 'dev.nkzw-tech.gleam';
const version = manifest.version;
const [marketingVersion, beta] = version.split('-beta.');
const output = process.env.GLEAM_PACKAGE_OUTPUT || join(root, 'out');
const bundle = join(output, name + '.app');
const dist = join(root, 'dist');
for (const filename of [
  'index.html',
  'main.mjs',
  'claude.mjs',
  'claude-plugin',
  'search.mjs',
  'preload.cjs',
  'review/frame.html',
  'skills',
]) {
  await access(join(dist, filename));
}
await mkdir(output, { recursive: true });
const temporary = await mkdtemp(join(output, '.build-'));
const stage = join(temporary, name + '.app');

function run(command, ...args) {
  execFileSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'] });
}

async function icon(target) {
  const iconset = join(temporary, name + '.iconset');
  await mkdir(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale);
      const filename = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png';
      run(
        '/usr/bin/sips',
        '-s',
        'format',
        'png',
        '-z',
        pixels,
        pixels,
        join(import.meta.dirname, 'gleam.svg'),
        '--out',
        join(iconset, filename),
      );
    }
  }
  run('/usr/bin/iconutil', '-c', 'icns', iconset, '-o', target);
}

function plist(path, key, value) {
  run('/usr/bin/plutil', '-replace', key, '-string', value, path);
}

async function nameExecutable(contents, oldName, newName, id) {
  const info = join(contents, 'Info.plist');
  await rename(join(contents, 'MacOS', oldName), join(contents, 'MacOS', newName));
  plist(info, 'CFBundleExecutable', newName);
  plist(info, 'CFBundleDisplayName', newName);
  plist(info, 'CFBundleName', newName);
  plist(info, 'CFBundleIdentifier', id);
  plist(info, 'CFBundleVersion', beta ? marketingVersion + 'b' + beta : marketingVersion);
  plist(info, 'CFBundleShortVersionString', marketingVersion);
}

try {
  const contents = join(stage, 'Contents');
  const resources = join(contents, 'Resources');
  const frameworks = join(contents, 'Frameworks');
  const info = join(contents, 'Info.plist');
  // Bundle only the compiled output. The Codex process needs real skill directories.
  run('/usr/bin/ditto', '--noextattr', '--norsrc', resolve(electron, '../../..'), stage);
  await rm(join(resources, 'default_app.asar'));
  await rm(join(resources, 'electron.icns'));
  run('/usr/bin/plutil', '-remove', 'ElectronAsarIntegrity', info);
  await nameExecutable(contents, 'Electron', name, identifier);
  await icon(join(resources, name + '.icns'));
  plist(info, 'CFBundleIconFile', name + '.icns');
  for (const dir of await readdir(frameworks)) {
    if (!dir.startsWith('Electron Helper') || !dir.endsWith('.app')) {
      continue;
    }
    const old = dir.slice(0, -4);
    const helper = old.replace('Electron', name);
    const id = identifier + '.helper' + (old.match(/\((\w+)\)$/)?.[1]?.toLowerCase() ?? '');
    await nameExecutable(join(frameworks, dir, 'Contents'), old, helper, id);
    await rename(join(frameworks, dir), join(frameworks, helper + '.app'));
  }
  const app = join(resources, 'app');
  run('/usr/bin/ditto', '--noextattr', '--norsrc', dist, app);
  await writeFile(
    join(app, 'package.json'),
    JSON.stringify({
      main: 'main.mjs',
      name: manifest.name,
      productName: name,
      type: 'module',
      version,
    }),
  );
  // Local ad-hoc signature only. Never select a developer identity or publish.
  run('/usr/bin/codesign', '--force', '--deep', '--sign', '-', stage);
  run('/usr/bin/codesign', '--verify', '--deep', '--strict', stage);
  await rm(bundle, { force: true, recursive: true });
  await rename(stage, bundle);
  console.log('Built ' + bundle);
} finally {
  await rm(temporary, { force: true, recursive: true });
}
