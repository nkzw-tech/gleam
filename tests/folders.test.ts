import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vite-plus/test';
import { folderSearch } from '../electron/folders.ts';

test('completes folders with or without Fish history, including names with spaces', async ({
  onTestFinished,
}) => {
  const home = await mkdtemp(join(tmpdir(), 'folders-'));
  onTestFinished(() => rm(home, { force: true, recursive: true }));
  for (const path of [
    'Downloads',
    'Desktop',
    'Documents',
    'Downloads/Design Review',
    'Projects/gleam',
    '.config',
  ]) {
    await mkdir(join(home, path), { recursive: true });
  }
  const data = join(home, 'visits');
  const fallback = folderSearch(home, data);
  assert.deepEqual(await fallback('~/D'), ['~/Desktop', '~/Documents', '~/Downloads']);
  assert.deepEqual(await fallback('~/Downloads/De'), ['~/Downloads/Design Review']);
  assert.deepEqual(await fallback('~/../'), []);
  await writeFile(
    data,
    [home + '/Downloads|12|1', home + '/Projects/gleam|5|1', home + '/gone|70|1'].join('\n'),
  );
  assert.deepEqual(await fallback('~gl'), []);
  const search = folderSearch(home, data);
  assert.equal((await search('~/d'))[0], '~/Downloads');
  assert.deepEqual(await search('~gle'), ['~/Projects/gleam']);
  assert.deepEqual(await search('~gone'), []);
});
