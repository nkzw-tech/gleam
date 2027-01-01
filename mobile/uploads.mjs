// Phone uploads travel inside the existing authenticated chat channel. Only a
// verified, complete file can be referenced by a separately sealed message.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, rename, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const chunk = 64 * 1024;
const limit = 100 * 1024 * 1024;
/** @typedef {{id:string,name:string,size:number}} Upload */
/** @param {Upload} file */
function valid(file) {
  return (
    file &&
    typeof file.id === 'string' &&
    /^[a-f0-9]{64}$/.test(file.id) &&
    Number.isSafeInteger(file.size) &&
    file.size > 0 &&
    file.size <= limit &&
    typeof file.name === 'string' &&
    /^[a-zA-Z0-9_-]{1,80}\.[a-zA-Z0-9]{1,12}$/.test(file.name)
  );
}
/** @param {string} home @param {Buffer} key @param {Upload} file */
function location(home, key, file) {
  if (!valid(file)) {
    throw Error('Invalid attachment.');
  }
  const scope = createHash('sha256').update(key).digest('hex').slice(0, 32);
  const folder = join(home, 'uploads', scope, file.id);
  const path = join(folder, file.name);
  return { folder, parts: path + '.parts', path };
}
/** @param {string} path @param {number} size */
async function complete(path, size) {
  const info = await lstat(path).catch(() => null);
  return info?.isFile() && info.size === size;
}
/** @param {string} home @param {Buffer} key @param {Upload & {index?:number, data?:string, finish?:boolean}} file */
export async function receiveUpload(home, key, file) {
  const { folder, parts, path } = location(home, key, file);
  const { data, index, size } = file;
  const count = Math.ceil(size / chunk);
  if (await complete(path, size)) {
    return { uploaded: true };
  }
  await mkdir(parts, { mode: 0o700, recursive: true });
  if (index !== undefined) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= count || typeof data !== 'string') {
      throw Error('Invalid upload.');
    }
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length !== Math.min(chunk, size - index * chunk)) {
      throw Error('Invalid chunk.');
    }
    const temp = join(parts, randomUUID());
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    await rename(temp, join(parts, String(index)));
    return { uploaded: false };
  }
  if (!file.finish) {
    const received = (await readdir(parts)).filter((name) => /^\d+$/.test(name)).map(Number);
    return { received, uploaded: false };
  }
  const temp = join(folder, randomUUID());
  const hash = createHash('sha256');
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      for (let i = 0; i < count; i++) {
        const bytes = await readFile(join(parts, String(i)));
        hash.update(bytes);
        await handle.writeFile(bytes);
      }
      if (hash.digest('hex') !== file.id) {
        await rm(parts, { force: true, recursive: true });
        throw Error('Incomplete upload.');
      }
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, path);
    await rm(parts, { force: true, recursive: true });
    return { uploaded: true };
  } finally {
    await unlink(temp).catch(() => {});
  }
}

/** @param {unknown} value @returns {Upload[]} */
export function parseUploads(value) {
  if (value === undefined) {
    return [];
  }
  if (typeof value !== 'string') {
    throw Error('Invalid attachments.');
  }
  const files = JSON.parse(value);
  if (
    !Array.isArray(files) ||
    !files.length ||
    files.length > 8 ||
    !files.every(valid) ||
    files.reduce((n, f) => n + f.size, 0) > limit
  ) {
    throw Error('Invalid attachments.');
  }
  return files;
}

/** @param {string} home @param {Buffer} key @param {Upload[]} files */
export async function resolveUploads(home, key, files) {
  const paths = [],
    images = [],
    links = [];
  for (const file of files) {
    const { path } = location(home, key, file);
    if (!(await complete(path, file.size))) {
      throw Error('Missing attachment.');
    }
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(path)) {
      hash.update(bytes);
    }
    if (hash.digest('hex') !== file.id) {
      throw Error('Attachment changed.');
    }
    paths.push(path);
    if (
      /\.(?:png|jpe?g|webp|gif)$/i.test(file.name) &&
      file.size <= 5 * 1024 * 1024 &&
      !process.env.GLEAM_RUNNER_ROOT
    ) {
      images.push(path);
    } else {
      links.push('[' + file.name + '](<' + path + '>)');
    }
  }
  return { images, links, paths };
}
