import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';

export type Checkout = { folders: Array<string>; id: string };
type Origins = Array<[string, Array<string>]>;

export function originKey(value: string) {
  const remote = value.trim();
  if (!remote || isAbsolute(remote)) {
    return;
  }
  try {
    const url = new URL(
      remote.includes('://')
        ? remote
        : remote.replace(/^(?:[^@/:]+@)?([^/:]+):(.+)$/, 'ssh://$1/$2'),
    );
    if (!['ssh:', 'https:', 'http:', 'git:'].includes(url.protocol) || !url.hostname) {
      return;
    }
    const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/, '');
    if (!path || path === '/') {
      return;
    }
    const port =
      (url.protocol === 'ssh:' && url.port === '22') ||
      (url.protocol === 'git:' && url.port === '9418')
        ? ''
        : url.port;
    const host = url.hostname.toLowerCase() + (port ? ':' + port : '');
    return createHash('sha256')
      .update(host + (host === 'github.com' ? path.toLowerCase() : path))
      .digest('hex');
  } catch {
    return;
  }
}

// Only read local Git config. Never send a URL, including one in a Git error, to another device.
export async function projectOrigins(projects: Array<Checkout>): Promise<Origins> {
  const pending = [...new Set(projects.flatMap((p) => p.folders).filter(isAbsolute))];
  const keys = new Map<string, string>();
  async function read() {
    for (let cwd = pending.pop(); cwd; cwd = pending.pop()) {
      try {
        const { stdout } = await promisify(execFile)(
          'git',
          ['config', '--local', '--get', 'remote.origin.url'],
          { cwd, maxBuffer: 8192, timeout: 1500 },
        );
        const key = originKey(stdout);
        if (key) {
          keys.set(cwd, key);
        }
      } catch {
        /* Non-repository and missing origin are ordinary project types. */
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, read));
  return projects.map(({ folders, id }) => [
    id,
    folders.flatMap((folder) => keys.get(folder) ?? []),
  ]);
}

export function compareOrigins(local: Origins, remote: Origins) {
  return Object.fromEntries(
    remote.map(([id, keys]) => {
      const matches = local
        .filter(([, hashes]) => hashes.some((hash) => keys.includes(hash)))
        .map(([key]) => key);
      return [
        id,
        {
          matches,
          unknown: local.filter(([, hashes]) => !keys.length || !hashes.length).map(([key]) => key),
        },
      ];
    }),
  );
}
