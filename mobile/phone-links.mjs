import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

/** @param {string} raw @param {Record<string,{Handlers?:Record<string,{Proxy?:string}>}>} web */
export function servedURL(raw, web) {
  const requested = new URL(raw);
  if (
    !loopback.has(requested.hostname) ||
    !['http:', 'https:'].includes(requested.protocol) ||
    requested.username ||
    requested.password
  ) {
    return;
  }
  for (const [host, entry] of Object.entries(web)) {
    const proxy = entry.Handlers?.['/']?.Proxy;
    if (!proxy || !/^[-a-z0-9.]+\.ts\.net:\d+$/.test(host)) {
      continue;
    }
    const local = new URL(proxy);
    if (
      !loopback.has(local.hostname) ||
      local.port !== requested.port ||
      local.protocol !== requested.protocol ||
      local.pathname !== '/' ||
      local.search ||
      local.hash
    ) {
      continue;
    }
    const url = new URL('https://' + host);
    url.pathname = requested.pathname;
    url.search = requested.search;
    url.hash = requested.hash;
    return url.href;
  }
}

export class PreviewError extends Error {}

const chunkSize = 1_500_000;

/** @param {string} raw @param {number} [offset] @param {string} [version] @param {boolean} [largeHTML] */
export async function phoneLink(raw, offset, version, largeHTML = false) {
  if (/^https?:\/\//.test(raw)) {
    const { stdout } = await promisify(execFile)('tailscale', ['serve', 'status', '--json'], {
      timeout: 3000,
    });
    const link = servedURL(raw, JSON.parse(stdout).Web ?? {});
    if (!link) {
      throw Error('No matching route');
    }
    return { link };
  }
  const target = raw.split(/[?#]/, 1)[0];
  const decoded = target.startsWith('file:') ? fileURLToPath(target) : decodeURIComponent(target);
  const path = decoded.startsWith('~/') ? join(homedir(), decoded.slice(2)) : decoded;
  const picture = /\.(?:png|jpe?g|webp)$/i.test(path);
  const reviews = join(homedir(), 'Library', 'Application Support', 'Gleam', 'reviews');
  const roots = [
    reviews,
    join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'visualizations'),
  ];
  const root = roots.find((base) => path.startsWith(base + sep));
  if (
    !root ||
    resolve(path) !== path ||
    (picture ? dirname(path) !== reviews : !/\.html?$/i.test(path))
  ) {
    throw new PreviewError('Only linked reviews and screenshots can open on iPhone.');
  }
  // Resolve from the trusted root. A nested symlink must not redirect a
  // conversation link into another directory, even between chunks.
  if ((await lstat(root)).isSymbolicLink()) {
    throw new PreviewError('The review folder cannot be a symbolic link.');
  }
  const base = await realpath(root);
  const canonical = join(base, relative(root, path));
  if ((await realpath(dirname(canonical))) !== dirname(canonical)) {
    throw new PreviewError('The review folder cannot be a symbolic link.');
  }
  const file = await open(
    canonical,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    const current = await lstat(canonical);
    if (
      current.dev !== stat.dev ||
      current.ino !== stat.ino ||
      (await realpath(canonical)) !== canonical
    ) {
      throw new PreviewError('This file changed. Try again.');
    }
    if (!stat.isFile() || !stat.size) {
      throw new PreviewError('This file is empty or unavailable.');
    }
    const limit = !picture && largeHTML ? 80 : 8;
    if (stat.size > limit * 1024 * 1024) {
      throw new PreviewError('This preview exceeds ' + limit + ' MB. Ask for a smaller copy.');
    }
    if (offset === undefined) {
      if (stat.size > 2_000_000 || picture) {
        throw new PreviewError('Update Gleam on your iPhone to open this preview.');
      }
      return { html: await file.readFile('utf8') };
    }
    // Keep each encrypted reply well below the relay frame limit. Reopen by the
    // thread-bound handle on every request and never join two different revisions.
    const stamp = createHash('sha256')
      .update([stat.dev, stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs].join(':'))
      .digest('hex');
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= stat.size ||
      offset % chunkSize ||
      (offset && stamp !== version)
    ) {
      throw new PreviewError('This file changed. Open it again to see the latest version.');
    }
    if (!picture && offset === 0 && version === stamp) {
      return { unchanged: true, version: stamp };
    }
    const bytes = Buffer.alloc(Math.min(chunkSize, stat.size - offset));
    const read = await file.read(bytes, 0, bytes.length, offset);
    if (read.bytesRead !== bytes.length || (await file.stat()).ctimeMs !== stat.ctimeMs) {
      throw new PreviewError('This file changed. Try again.');
    }
    return { chunk: bytes.toString('base64'), picture, total: stat.size, version: stamp };
  } finally {
    await file.close();
  }
}
