import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { previewVersion, readVisual } from '../agent/visual.ts';
import { maxBundleBytes } from './catalog.mjs';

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

/** @param {string} text */
const hash = (text) => createHash('sha256').update(text).digest('hex');
const chunkSize = 1_500_000;

/** @param {string} thread @param {string} raw */
export const previewID = (thread, raw) => hash(thread + String.raw`\n` + raw);

/** Read the authorized file once. Never turn a URL or an image into an installed web app.
 * @param {string} raw @param {string} thread @param {string} [version] @param {string[]} [roots] */
export async function appSnapshot(raw, thread, version, roots) {
  const { file, picture, stat, video } = await openLocal(raw, roots);
  try {
    const stamp = previewVersion(stat);
    if (picture || video || stat.size > maxBundleBytes || (version && version !== stamp)) {
      throw new PreviewError('Open the latest standalone HTML preview to add it to Apps.');
    }
    const bytes = await file.readFile();
    if (previewVersion(await file.stat()) !== stamp) {
      throw new PreviewError('The preview changed. Open it again.');
    }
    return { bytes, source: { id: previewID(thread, raw), version: stamp } };
  } finally {
    await file.close();
  }
}

const reviewDirectory = () => join(homedir(), 'Library', 'Application Support', 'Gleam', 'reviews');

/** @param {string} path */
export function previewRoot(path) {
  return [
    reviewDirectory(),
    join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'visualizations'),
  ].find((base) => path.startsWith(base + sep));
}

/** @param {string} raw @param {string[]} [roots] */
async function openLocal(raw, roots) {
  const target = roots ? raw : raw.split(/[?#]/, 1)[0];
  const decoded = roots
    ? target
    : target.startsWith('file:')
      ? fileURLToPath(target)
      : decodeURIComponent(target);
  const path = decoded.startsWith('~/') ? join(homedir(), decoded.slice(2)) : decoded;
  const video = /\.(mp4|mov|m4v)$/i.exec(path)?.[1]?.toLowerCase();
  const picture = /\.(?:png|jpe?g|webp)$/i.test(path);
  const root = roots ? roots.find((base) => path.startsWith(base + sep)) : previewRoot(path);
  const reviews = roots?.[0] ?? reviewDirectory();
  if (
    !root ||
    resolve(path) !== path ||
    (picture || video ? dirname(path) !== reviews : !/\.html?$/i.test(path))
  ) {
    throw new PreviewError('Only linked reviews, videos and screenshots can open on iPhone.');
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
    return { canonical, file, picture, stat, video };
  } catch (error) {
    await file.close();
    throw error;
  }
}

/** @param {string} raw */
export async function previewMetadata(raw, headerOnly = false) {
  const { file, picture, stat, video } = await openLocal(raw);
  try {
    return picture || video
      ? undefined
      : {
          ...(await readVisual(file, headerOnly)),
          searchVersion: previewVersion(stat),
        };
  } finally {
    await file.close();
  }
}

/** @param {string} raw @param {number} [offset] @param {string} [version] @param {boolean} [largeHTML] @param {{base?:string,body?:string}} [sync] @param {string[]} [roots] */
export async function phoneLink(raw, offset, version, largeHTML = false, sync, roots) {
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
  const { canonical, file, picture, stat, video } = await openLocal(raw, roots);
  try {
    const limit = video ? 250 : !picture && largeHTML ? 80 : 8;
    if (stat.size > limit * 1024 * 1024) {
      throw new PreviewError('This preview exceeds ' + limit + ' MB. Ask for a smaller copy.');
    }
    if (offset === undefined) {
      if (stat.size > 2_000_000 || picture || video) {
        throw new PreviewError('Update Gleam on your iPhone to open this preview.');
      }
      return { html: await file.readFile('utf8') };
    }
    // Keep each encrypted reply well below the relay frame limit. Reopen by the
    // thread-bound handle on every request and never join two different revisions.
    const stamp = previewVersion(stat);
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= stat.size ||
      offset % chunkSize ||
      (offset && stamp !== version)
    ) {
      throw new PreviewError('This file changed. Open it again to see the latest version.');
    }
    if (sync) {
      if (
        stamp !== version ||
        video ||
        picture ||
        !(await file.readFile('utf8')).includes('nkzw-mockup-server')
      ) {
        throw new PreviewError('Reopen the updated mockup.');
      }
      return syncDecisions(canonical.replace(/\.html?$/i, '.decisions.json'), sync);
    }
    if (!picture && !video && offset === 0 && version === stamp) {
      return { unchanged: true, version: stamp };
    }
    const bytes = Buffer.alloc(Math.min(chunkSize, stat.size - offset));
    const read = await file.read(bytes, 0, bytes.length, offset);
    if (read.bytesRead !== bytes.length || (await file.stat()).ctimeMs !== stat.ctimeMs) {
      throw new PreviewError('This file changed. Try again.');
    }
    return { chunk: bytes.toString('base64'), picture, total: stat.size, version: stamp, video };
  } finally {
    await file.close();
  }
}

// Same sibling file as Apollo's local server. Compare the revision before
// replacing it and never take a filesystem path from a phone.
/** @param {string} path @param {{base?:string,body?:string}} change */
function syncDecisions(path, change) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  const limit = 256 * 1024;
  if (stat && (!stat.isFile() || stat.size > limit || stat.nlink !== 1)) {
    throw new PreviewError('Invalid review file.');
  }
  const previous = stat ? readFileSync(path, 'utf8') : undefined;
  /** @param {string} body */
  function parse(body) {
    const value = JSON.parse(body);
    if (
      Buffer.byteLength(body) > limit ||
      value?.schema !== 1 ||
      typeof value.review !== 'string' ||
      !Array.isArray(value.decisions) ||
      !value.records ||
      typeof value.records !== 'object' ||
      Array.isArray(value.records)
    ) {
      throw new PreviewError('Invalid review.');
    }
    return value.review;
  }
  const review = previous === undefined ? undefined : parse(previous);
  const version = hash(previous ?? 'null');
  if (change.body === undefined || change.body === previous) {
    return { choices: previous, version };
  }
  const id = parse(change.body);
  if (change.base !== version || (review !== undefined && id !== review)) {
    throw new PreviewError('Choices changed on Mac.');
  }
  const temp = path + '.' + randomUUID();
  try {
    writeFileSync(temp, change.body, { flag: 'wx', mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
  return { version: hash(change.body) };
}
