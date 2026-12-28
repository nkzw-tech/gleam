import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readRunner, runner } from '../codex/runner.ts';
import type { CloudAction } from './bridge.ts';

type Profile = { host: string; path: string };
export function cloudAgents(
  data: string,
  pick: () => Promise<string | undefined>,
  launch: (path: string) => Promise<void>,
) {
  const file = join(data, 'cloud-agents.json');
  return async (action: CloudAction) => {
    if (runner) {
      if (action.type !== 'list') {
        throw Error('Manage cloud agents from your local window.');
      }
      return { current: new URL(runner.url).host, hosts: [] };
    }
    const profiles: Array<Profile> = JSON.parse(
      await readFile(file, 'utf8').catch((error) => {
        if (error.code === 'ENOENT') {
          return '[]';
        }
        throw error;
      }),
    );
    if (action.type === 'add') {
      const path = await pick();
      if (path) {
        const host = validate(path);
        const existing = profiles.find((profile) => profile.host === host);
        if (existing) {
          existing.path = path;
        } else {
          profiles.push({ host, path });
        }
        await writeFile(file, JSON.stringify(profiles), { mode: 0o600 });
      }
    } else if (action.type === 'forget') {
      const index = profiles.findIndex(({ host }) => host === action.host);
      if (index >= 0) {
        profiles.splice(index, 1);
        await writeFile(file, JSON.stringify(profiles), { mode: 0o600 });
      }
    } else if (action.type === 'open') {
      const profile = profiles.find(({ host }) => host === action.host);
      if (!profile || validate(profile.path) !== profile.host) {
        throw Error('The agent address changed. Select the profile again.');
      }
      await launch(profile.path);
    }
    return { hosts: profiles.map(({ host }) => host) };
  };
}

function validate(path: string) {
  try {
    return new URL(readRunner(path).url).host;
  } catch {
    // JSON parse errors can include part of the bearer token.
    throw Error(
      'Select a valid Gleam profile with a private HTTPS origin and token. On macOS, set its permissions to 600.',
    );
  }
}

export function openCloudWindow(path: string, args: Array<string>) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      detached: true,
      env: { ...process.env, GLEAM_RUNNER_PROFILE: path },
      stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
