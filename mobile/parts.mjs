import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  readlinkSync,
  readFileSync,
  symlinkSync,
  lstatSync,
  renameSync,
  existsSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { confirm, isCancel, multiselect } from '@voidzero-dev/vite-plus-prompts';

export const home = process.env.GLEAM_CLI_HOME || join(homedir(), '.gleam-mobile', 'cli');
export const relayLabel = 'tech.nakazawa.gleam.relay';
export const relayAgent = join(homedir(), 'Library/LaunchAgents', relayLabel + '.plist');
export const ownsRelay = () =>
  existsSync(relayAgent) && readFileSync(relayAgent, 'utf8').includes('<key>GLEAM_CLI_HOME</key>');
const cask = 'nkzw-tech/tap/gleam';

/** @param {string} part */
export function managed(part) {
  return existsSync(join(home, part + '.managed'));
}

/** @param {string} part */
export function remember(part) {
  mkdirSync(home, { mode: 0o700, recursive: true });
  writeFileSync(join(home, part + '.managed'), '', { mode: 0o600 });
}

/** @param {string[]} args */
export async function choices(args) {
  if (args.length !== 1 || args[0] !== 'setup' || !process.stdin.isTTY) {
    return args;
  }
  const chosen = await multiselect({
    message: 'What would you like to install?',
    options: [
      { hint: 'Homebrew · Apple silicon', label: 'Mac app', value: '--mac' },
      { hint: 'Build and pair with Xcode', label: 'iPhone or iPad app', value: '--ios' },
      {
        hint: 'Void or this Mac · start the relay at login',
        label: 'Hosting and relay',
        value: '--host',
      },
      {
        hint: 'Gleam, visualize, design, mockup and report',
        label: 'Codex skills',
        value: '--skills',
      },
    ],
    required: true,
  });
  if (isCancel(chosen)) {
    throw Error('Setup cancelled.');
  }
  return ['setup', ...chosen];
}

/** @param {string[]} args */
function brew(...args) {
  // Homebrew creates shared application files outside the CLI's private state.
  const mask = process.umask(0o022);
  try {
    const result = spawnSync('brew', args, { stdio: 'inherit' });
    if (result.error) {
      if (
        'code' in result.error &&
        result.error.code === 'ENOENT' &&
        (args.includes(cask) || args[0] === 'tap')
      ) {
        throw Error(
          'Homebrew is required for automatic installation. Install it from https://brew.sh or download the Mac zip from https://github.com/nkzw-tech/gleam/releases and drag Gleam to Applications.',
        );
      }
      throw Error(
        'Homebrew is required. Install it from https://brew.sh and make brew available in your PATH.',
      );
    }
    if (result.status !== 0) {
      throw Error('Homebrew could not run brew ' + args.join(' ') + '.');
    }
  } finally {
    process.umask(mask);
  }
}

/** @param {'codex'|'cloudflared'} tool */
export async function offerTool(tool) {
  if (!process.stdin.isTTY || spawnSync(tool, ['--version'], { stdio: 'ignore' }).status === 0) {
    return;
  }
  const choice = await confirm({
    initialValue: false,
    message: 'Install ' + tool + ' with Homebrew?',
  });
  if (isCancel(choice)) {
    throw Error('Setup cancelled.');
  }
  if (choice) {
    if (tool === 'codex') {
      brew('install', '--cask', 'codex');
      console.log('Run codex login to sign in.');
    } else {
      brew('install', 'cloudflared');
    }
  }
}

export async function mac(update = false, interactive = true) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw Error('The Mac app requires Apple silicon and an arm64 Node installation.');
  }
  if (update) {
    brew('upgrade', '--cask', cask);
    return;
  }
  brew('tap', 'nkzw-tech/tap', 'https://github.com/nkzw-tech/homebrew-tap');
  // Let Homebrew enforce its own trust policy. Never trust the whole tap or replace an unmanaged app.
  brew('install', '--cask', cask);
  remember('mac');
  if (interactive) {
    await offerTool('codex');
  }
}

/** @param {string[]} args */
export function desktopOnly(args) {
  return (
    (args.length === 2 && args[0] === 'install' && args[1] === 'mac') ||
    (args[0] === 'setup' &&
      args.includes('--mac') &&
      args.slice(1).every((flag) => flag === '--mac' || flag === '--yes'))
  );
}

export function skills(sourceRoot = join(import.meta.dirname, '../skills')) {
  const root = import.meta.dirname;
  const dir = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'skills');
  mkdirSync(dir, { recursive: true });
  for (const name of ['gleam', 'visualize', 'mockup', 'report', 'design']) {
    const source =
      name === 'gleam' || name === 'visualize'
        ? join(root, 'skills', name)
        : join(root, '../node_modules/@nkzw/design/skills', name);
    const from = existsSync(join(sourceRoot, name)) ? join(sourceRoot, name) : source;
    if (!existsSync(join(from, 'SKILL.md'))) {
      throw Error('Missing skill ' + name);
    }
    const to = join(dir, name);
    const prior = lstatSync(to, { throwIfNoEntry: false });
    if (prior && (!prior.isSymbolicLink() || !readlinkSync(to).startsWith(home + '/'))) {
      console.log('Keeping existing ' + name);
      continue;
    }
    const temp = to + '-' + randomUUID();
    symlinkSync(from, temp, 'dir');
    renameSync(temp, to);
    remember('skills');
    console.log('Linked $' + name);
  }
}
