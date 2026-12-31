import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vite-plus/test';
import { describeVisual } from '../agent/visual.ts';
import { indexVisuals, searchable, SearchIndex } from '../electron/searchIndex.ts';
import { visualParts } from '../src/artifacts.ts';

test('visuals use explicit presentation and bounded natural sizing', () => {
  for (const presentation of ['inline', 'card', 'workspace', 'unknown']) {
    const { height, presentation: actual } = describeVisual(
      `<meta content="${presentation}" name="gleam-presentation"><meta name="gleam-height" content="240">`,
    );
    assert.equal(actual, presentation === 'unknown' ? undefined : presentation);
    assert.equal(height, presentation === 'inline' ? 240 : undefined);
  }
  assert.equal(
    describeVisual(
      '<meta name=gleam-presentation content=inline><meta name=gleam-height content=9000>',
    ).height,
    undefined,
  );
  assert.equal(describeVisual('<title>Legacy</title>').presentation, undefined);
});

test('visual search returns the source reply and excludes scripts, hidden text and escaped files', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gleam-search-')));
  const root = join(dir, 'reviews');
  const index = new SearchIndex(join(dir, 'index.sqlite'));
  try {
    mkdirSync(root);
    const html = join(root, 'chart.html');
    writeFileSync(
      html,
      '<title>Builds</title><meta name=gleam-search content="Cache size"><style>opaque</style><script>unrelated</script><div hidden>secret</div><p>Snow &amp; ice</p>',
    );
    writeFileSync(join(dir, 'private.html'), 'private');
    symlinkSync(join(dir, 'private.html'), join(root, 'alias.html'));
    const text = `[Chart](<${html}>) [Other](<${root}/alias.html>)`;
    const items = searchable(
      [
        { id: 'ask', text, turnId: 'turn', type: 'user' },
        { id: 'reply', text, turnId: 'turn', type: 'assistant' },
      ],
      [root],
    );
    await indexVisuals(items, [root]);
    assert.equal(items[0].text, text);
    assert.equal(items[1].text, text + '\nCache size Builds Snow & ice');
    const thread = {
      active: false,
      cwd: dir,
      id: 'chat',
      items: [],
      title: 'Ideas',
      updatedAt: 1_800_000_000_000,
    };
    index.set(thread, false);
    index.replace(thread.id, thread.updatedAt, items);
    assert.equal(index.find({ archived: false, limit: 5, query: 'snow' }).hits[0].itemId, 'reply');
    writeFileSync(html, '<title>Changed</title>');
    const updated = searchable([{ id: 'reply', text, turnId: 'turn', type: 'assistant' }], [root]);
    await indexVisuals(updated, [root]);
    assert.equal(updated[0].text, text + '\nChanged');
  } finally {
    index.close();
    rmSync(dir, { force: true, recursive: true });
  }
});

test('standalone links become visuals in reading order without swallowing other Markdown', () => {
  const link = { label: 'Chart', path: '/reviews/chart.html' };
  const markdown = '[Chart](</reviews/chart.html>)';
  assert.deepEqual(visualParts('First\n\n' + markdown + '\n\nLast', ['/reviews']), [
    'First',
    link,
    'Last',
  ]);
  assert.deepEqual(visualParts('See ' + markdown, ['/reviews']), ['See ' + markdown, link]);
  assert.deepEqual(visualParts(markdown, ['/reviews']), [link]);
});
