import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';

const formats = new Map([
  ['.mp4', 'video/mp4'],
  ['.m4v', 'video/mp4'],
  ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'],
]);

// Only the trusted main frame can mint a URL. Never resolve paths from requests.
const previews = new Map<string, { path: string; size: number; type: string }>();
export async function previewVideo(path: string) {
  const type = formats.get(extname(path).toLowerCase());
  if (!type) {
    throw Error('Unsupported video.');
  }
  const file = await lstat(path);
  if (!file.isFile() || !file.size) {
    throw Error('Cannot preview this video.');
  }
  const url = 'gleam://media/' + randomUUID();
  previews.set(url, { path, size: file.size, type });
  return url;
}

export function clearVideos() {
  previews.clear();
}

export function releaseVideo(url: string) {
  previews.delete(url);
}

export function streamVideo(request: Request) {
  const file = previews.get(request.url);
  if (!file || request.method !== 'GET') {
    return new Response(null, { status: 404 });
  }
  const { path, size, type } = file;
  const range = request.headers.get('Range');
  let start = 0,
    end = size - 1;
  if (range !== null) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      if (match[1] && match[2]) {
        end = Math.min(end, Number(match[2]));
      }
    }
    if (!match || start > end) {
      return new Response(null, { headers: { 'Content-Range': 'bytes */' + size }, status: 416 });
    }
  }
  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Length': String(end - start + 1),
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
  });
  if (range) {
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  const stream = createReadStream(path, { end, start });
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    headers,
    status: range ? 206 : 200,
  });
}
