import { constants, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { Send } from '../agent/protocol.ts';

function imageType(data: Buffer) {
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return 'image/png';
  }
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) {
    return 'image/jpeg';
  }
  if (data.toString('ascii', 0, 3) === 'GIF') {
    return 'image/gif';
  }
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
}

async function image(path: string) {
  if (!isAbsolute(path)) {
    throw Error('Choose a local image.');
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 5 * 1024 * 1024) {
      throw Error('Choose an image under 5 MB.');
    }
    const data = await file.readFile();
    const media_type = imageType(data);
    if (!media_type) {
      throw Error('Choose a PNG, JPEG, GIF or WebP image.');
    }
    return { source: { data: data.toString('base64'), media_type, type: 'base64' }, type: 'image' };
  } finally {
    await file.close();
  }
}

export async function content(p: Send) {
  return [{ text: p.text, type: 'text' }, ...(await Promise.all((p.images ?? []).map(image)))];
}
