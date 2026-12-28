import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { quoteBodies } from '../src/quotes.ts';

test('copies only the quote body, preserving links, paragraphs, lists and code', () => {
  const body =
    '**Plan** for [today](https://example.org)\n\n- Do `this`\n\n~~~txt\n  > example\n~~~';
  assert.deepEqual(
    quoteBodies('~~~md\n> example\n~~~\n\n' + body.replaceAll(/^/gm, '> ') + '\n\nEnd'),
    [body],
  );
});

test('keeps nested quotes and separates neighboring blocks and callouts', () => {
  assert.deepEqual(
    quoteBodies('> [!TIP]\n> Hint\n\n> Outer\n> > Inner\n> > More\n\n- > Last\n  > line'),
    ['[!TIP]\nHint', 'Outer\n> Inner\n> More', 'Inner\nMore', 'Last\nline'],
  );
});
