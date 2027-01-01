import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  comparisonPaths,
  imagePath,
  localLinks,
  remoteResource,
  remotePath,
} from '../src/localLinks.ts';

test('preserves Codex file links and only transforms local Markdown destinations', () => {
  assert.equal(
    localLinks('[Preview the new Chats screen](file:///tmp/Projects.png)'),
    '[Preview the new Chats screen](/tmp/Projects.png)',
  );
  assert.equal(localLinks('[Notes](<file:///tmp/My Notes.md>)'), '[Notes](</tmp/My Notes.md>)');
  const plain =
    '`[a](file:///tmp/image.png)`\n\n~~~md\n![a](/tmp/a.png)\n~~~\n\n[remote](file://other/share/file)';
  assert.equal(localLinks(plain), plain);
});
test('keeps external images separate from local previews', () => {
  assert.equal(
    localLinks('![](file:///tmp/a.png) ![b](./b.png) ![c](https://example.org/c.png)'),
    '[Image](/tmp/a.png) [b](./b.png) ![c](https://example.org/c.png)',
  );
  assert.equal(imagePath('/tmp/a%20b.PNG'), '/tmp/a b.PNG');
  assert.equal(imagePath('https://example.org/image.png'), undefined);
});

test('screenshot comparisons follow labels or filenames, never arbitrary gallery order', () => {
  const reversed = new Map([
    ['new.png', 'After'],
    ['old.png', 'Before'],
  ]);
  assert.deepEqual(comparisonPaths(reversed), ['old.png', 'new.png']);
  assert.deepEqual(
    comparisonPaths(
      new Map([
        ['home-before.png', 'Old'],
        ['home-after.png', 'New'],
      ]),
    ),
    ['home-before.png', 'home-after.png'],
  );
  assert.equal(
    comparisonPaths(
      new Map([
        ['a.png', 'First'],
        ['b.png', 'Second'],
      ]),
    ),
    undefined,
  );
  reversed.set('c.png', 'More');
  assert.equal(comparisonPaths(reversed), undefined);
});

test('remote links never resolve file paths and loopback addresses on this machine', () => {
  for (const path of [
    '../file',
    '/dir/a.mp4',
    'file:///dir/a.md',
    '//localhost:9000',
    'http://localhost:8080',
    'http://127.1',
    'http://[::1]',
    'http://app.localhost:80',
    'gleam://app/link',
  ]) {
    assert.equal(remoteResource(path), true, path);
  }
  assert.equal(remoteResource('https://example.com'), false);
  assert.equal(remoteResource('#section'), false);
  assert.equal(remotePath('./src/index.ts:30', '/remote/app'), '/remote/app/src/index.ts');
  assert.equal(remotePath('../index.ts', '/remote/app'), '/remote/index.ts');
});
