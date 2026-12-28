import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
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

/** @param {string} raw @param {number} [offset] @param {string} [version] */
export async function phoneLink(raw, offset, version) {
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
  const path = raw.startsWith('file:') ? fileURLToPath(raw) : decodeURIComponent(raw);
  const root = join(homedir(), 'Library', 'Application Support', 'Gleam', 'reviews');
  const picture = /\.(?:png|jpe?g|webp)$/i.test(path);
  if (dirname(path) !== root || !(picture || path.endsWith('.html'))) {
    throw new PreviewError('Only files in the Gleam reviews folder can open on iPhone.');
  }
  const file = await open(
    join(root, basename(path)),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size) {
      throw new PreviewError('This file is empty or unavailable.');
    }
    if (stat.size > 8 * 1024 * 1024) {
      throw new PreviewError('This preview exceeds 8 MB. Ask for a smaller copy.');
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
