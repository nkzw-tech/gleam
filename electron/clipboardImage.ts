import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A screenshot may only exist on the pasteboard. Give Codex a local path
// without putting the image bytes in the draft, transcript or project.
export async function clipboardImage(bytes: Uint8Array) {
  if (!bytes.byteLength || bytes.byteLength > 32 * 1024 * 1024) {
    throw Error('Paste an image up to 32 MB.');
  }
  const header = Buffer.from(bytes.subarray(0, 12));
  const format =
    header.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      ? 'png'
      : header[0] === 255 && header[1] === 216 && header[2] === 255
        ? 'jpg'
        : header.toString('ascii', 0, 3) === 'GIF'
          ? 'gif'
          : header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP'
            ? 'webp'
            : null;
  if (!format) {
    throw Error('Paste a PNG, JPEG, GIF or WebP image.');
  }
  const folder = await mkdtemp(join(tmpdir(), 'gleam-'));
  const path = join(folder, 'Clipboard.' + format);
  await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  return path;
}
