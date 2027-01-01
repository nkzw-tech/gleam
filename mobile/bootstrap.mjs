#!/usr/bin/env node
// Materialize a writable, versioned Void project outside npm's read-only store.
// Node also requires TypeScript sources to live outside node_modules.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  symlinkSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { choices, desktopOnly, home, mac, managed, ownsRelay, skills } from './parts.mjs';
const root = import.meta.dirname;
const meta = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 26 || (major === 26 && minor < 12)) {
  throw Error('Gleam needs Node 26.12 or newer.');
}
if (process.argv[2] === '--version') {
  console.log(meta.version);
  process.exit(0);
}
process.umask(0o077);
async function start() {
  // SSH carries framed JSON on stdout. The self-contained agent worker
  // needs neither a mobile installation nor a package manager on this path.
  if (process.argv[2] === 'workspace') {
    // npx may evict the package after pairing. Keep the worker and its local
    // resources together so subsequent SSH sessions never have to use npm.
    if (['pair', 'add'].includes(process.argv[3])) {
      const workers = join(home, 'workers');
      const release = join(workers, meta.build);
      mkdirSync(workers, { recursive: true });
      const stage = mkdtempSync(join(workers, 'install-'));
      try {
        if (!existsSync(release)) {
          for (const file of [
            'mobile/workspaceHost.mjs',
            'mobile/claude.mjs',
            'mobile/claude-plugin',
            'skills',
          ]) {
            cpSync(join(root, file), join(stage, 'runtime', file), { recursive: true });
          }
          try {
            renameSync(join(stage, 'runtime'), release);
          } catch (error) {
            if (!existsSync(release)) {
              throw error;
            }
          }
        }
        symlinkSync(release, join(stage, 'link'), 'dir');
        renameSync(join(stage, 'link'), join(workers, 'current'));
      } finally {
        rmSync(stage, { force: true, recursive: true });
      }
    }
    const host = './mobile/workspaceHost.mjs';
    await import(host);
    return;
  }
  const args = await choices(process.argv.slice(2));
  // Mac and skills installs need neither a Void toolchain nor an iOS build.
  const update =
    args[0] === 'update' &&
    args.length === 1 &&
    !process.env.GLEAM_REMOTE &&
    !ownsRelay() &&
    !existsSync(join(home, 'device.json')) &&
    !existsSync(join(home, 'platform.local.json'));
  const basicSetup =
    args[0] === 'setup' &&
    args.includes('--skills') &&
    args.slice(1).every((flag) => ['--skills', '--mac', '--yes'].includes(flag));
  const link =
    (args[0] === 'skills' && args.length === 1) || basicSetup || (update && managed('skills'));
  const desktop =
    desktopOnly(args) || (basicSetup && args.includes('--mac')) || (update && managed('mac'));
  if (desktop) {
    await mac(update, !args.includes('--yes'));
  }
  if (link) {
    const source = join(home, 'skills', meta.build);
    cpSync(join(root, 'skills'), source, { recursive: true });
    skills(source);
  }
  if (link || desktop) {
    return;
  }
  const release = join(home, meta.version + '-' + meta.build);
  if (!existsSync(release)) {
    mkdirSync(home, { recursive: true });
    const stage = mkdtempSync(join(home, 'install-'));
    try {
      for (const file of ['mobile', 'agent', 'codex', 'ios', 'skills']) {
        cpSync(join(root, file), join(stage, file), { recursive: true });
      }
      const cwd = join(stage, 'mobile');
      const { packageManager } = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
      const install = spawnSync('npx', ['--yes', packageManager, 'install', '--frozen-lockfile'], {
        cwd,
        env: { ...process.env, NODE_ENV: 'development' },
        // The calling CLI owns stdin, including relay credentials and chat snapshots.
        stdio: ['ignore', 2, 2],
      });
      if (install.status !== 0) {
        throw Error(
          'Unable to install the pinned Gleam dependencies. Check npm and your connection.',
        );
      }
      try {
        renameSync(stage, release);
      } catch (error) {
        if (!existsSync(release)) {
          throw error;
        }
      }
    } finally {
      rmSync(stage, { force: true, recursive: true });
    }
  }
  const child = spawnSync(process.execPath, [join(release, 'mobile', 'cli.mjs'), ...args], {
    env: { ...process.env, GLEAM_CLI_HOME: home, GLEAM_VERSION: meta.version },
    stdio: 'inherit',
  });
  if (child.error) {
    throw child.error;
  }
  process.exitCode = child.status ?? 1;
}
try {
  await start();
} catch (error) {
  console.error(Error.isError(error) ? error.message : String(error));
  process.exitCode = 1;
}
