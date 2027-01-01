import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  addReference,
  fileReference,
  imagePaths,
  noteReference,
  referenceContext,
  replyLabel,
  stageFiles,
} from '../src/references.ts';

test('reply tags use readable labels and preserve distinct replies with matching titles', () => {
  const label = replyLabel('## **Review** [the `diff`](https://example.com)\nMore text');
  assert.equal(label, 'Review the diff');
  const first = { id: 'reply:1', label, text: 'First' };
  const second = { id: 'reply:2', label, text: 'Second' };
  const refs = addReference([first, second], first);
  assert.equal(referenceContext(refs), 'First\n\nSecond');
});

test('refreshing a file keeps separate selections and replaces only that file', () => {
  const note = { path: '/notes/Plan.md', scope: 'file' as const, text: 'First' };
  const selection = { ...note, scope: 'selection' as const };
  const updated = { ...note, text: 'Second' };
  const refs = addReference(
    [noteReference(note), noteReference(selection)],
    noteReference(selection),
  );
  const result = addReference(refs, noteReference(updated));
  assert.deepEqual(
    result.map((r) => r.note),
    [updated, selection],
  );
  assert.equal(
    referenceContext(result),
    [updated, selection].map((value) => JSON.stringify(value)).join('\n\n'),
  );
});

test('sends dropped images as image inputs and documents as path references', () => {
  const image = fileReference('/tmp/My image.PNG');
  const file = fileReference('/tmp/Plan.md');
  const refs = addReference([image, file], image);
  assert.deepEqual(imagePaths(refs), ['/tmp/My image.PNG']);
  assert.equal(referenceContext(refs), 'Local file: "/tmp/Plan.md"');
});

test('remote uploads serialize, keep later files on partial failure and exclude local paths from the prompt', async () => {
  const thread = 'ws:31def0b2-3dff-486b-852d-86ab18d86832:chat';
  const files = ['clip.png', 'gone.txt', 'file.md'].map((name) => new File(['hello'], name));
  let active = 0;
  const results = await stageFiles(thread, files, {
    attachmentPath: () => assert.fail('Unexpected local attachment'),
    workspaceUpload: async (owner, file) => {
      assert.equal(owner, thread);
      assert.equal(++active, 1);
      await Promise.resolve();
      active--;
      if (file.name === 'gone.txt') {
        throw Error('Unavailable');
      }
      return {
        path: '/local/' + file.name,
        upload: { id: 'a'.repeat(64), name: file.name, size: file.size },
      };
    },
  });
  assert.deepEqual(
    results.map((result) => result.status),
    ['fulfilled', 'rejected', 'fulfilled'],
  );
  const refs = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  assert.deepEqual(
    refs.map((r) => r.upload?.name),
    ['clip.png', 'file.md'],
  );
  assert.equal(refs[0].image, '/local/clip.png');
  assert.deepEqual(imagePaths(refs), []);
  assert.equal(referenceContext(refs), '');
});
