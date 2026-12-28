import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

export function readRunner(path: string) {
  const stat = statSync(path);
  if (
    !stat.isFile() ||
    (process.platform !== 'win32' && (stat.mode & 0o077 || stat.uid !== process.getuid?.()))
  ) {
    throw Error('The Gleam runner profile must be private to your account (chmod 600).');
  }
  const { containerSandbox, origin, token } = JSON.parse(readFileSync(path, 'utf8'));
  const url = new URL(origin);
  if (
    url.protocol !== 'https:' ||
    origin !== url.origin ||
    typeof token !== 'string' ||
    !/^[a-zA-Z0-9_-]{32,}$/.test(token)
  ) {
    throw Error('Expected a secure runner origin and a private bearer token.');
  }
  return {
    containerSandbox: containerSandbox === true,
    id: createHash('sha256').update(origin).digest('hex'),
    token,
    url: 'wss://' + url.host + '/codex',
  };
}

// Pin the destination for the lifetime of the process, including all history readers.
export const runner = process.env.GLEAM_RUNNER_PROFILE
  ? readRunner(process.env.GLEAM_RUNNER_PROFILE)
  : undefined;
