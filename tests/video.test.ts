import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vite-plus/test';
import { previewVideo, releaseVideo, streamVideo } from '../electron/video.ts';
import { videoPath } from '../src/localLinks.ts';

test('only previews local video links', () => {
  assert.equal(videoPath('/tmp/My%20clip.MP4'), '/tmp/My clip.MP4');
  for (const href of [
    'https://example.com/movie.mp4',
    '//example.com/movie.mp4',
    '/tmp/movie.mp4.txt',
    '#movie.mp4',
  ]) {
    assert.equal(videoPath(href), undefined);
  }
});

test('video seeking serves only requested bytes and closing invalidates the link', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gleam-media-'));
  try {
    const path = join(dir, 'clip.mp4');
    await writeFile(path, '0123456789');
    const url = await previewVideo(path);
    const read = (range: string) => streamVideo(new Request(url, { headers: { Range: range } }));
    const chunk = read('bytes=2-4');
    assert.equal(chunk.status, 206);
    assert.equal(chunk.headers.get('Content-Range'), 'bytes 2-4/10');
    assert.equal(await chunk.text(), '234');
    assert.equal(await read('bytes=7-').text(), '789');
    assert.equal(await read('bytes=-2').text(), '89');
    assert.equal(read('bytes=10-').status, 416);
    releaseVideo(url);
    assert.equal(read('bytes=0-').status, 404);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
