import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vite-plus/test';
import { SearchIndex, searchable } from '../electron/searchIndex.ts';

const thread = {
  active: false,
  cwd: '/example',
  id: 'one',
  items: [],
  title: 'Ideas',
  updatedAt: 1_800_000_000_000,
};
test('cache only includes user prompts and completed responses', () => {
  const item = { id: 'message', text: 'hello', turnId: 'turn' };
  assert.deepEqual(
    searchable([
      { ...item, type: 'user' },
      { ...item, type: 'activity' },
      { ...item, type: 'plan' },
      { ...item, phase: 'commentary', type: 'assistant' },
      { ...item, id: 'final', phase: 'final_answer', type: 'assistant' },
    ]),
    [
      { id: 'message', text: 'hello' },
      { id: 'final', text: 'hello' },
    ],
  );
});
test('search ranks titles, deduplicates excerpts and separates archives across restarts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gleam-index-'));
  const path = join(dir, 'test.sqlite');
  let index = new SearchIndex(path);
  const search = (query: string, archived = false, limit = 100) =>
    index.find({ archived, limit, query });
  try {
    const archived = { ...thread, id: 'old' };
    const messages = [
      { id: 'a', text: 'Apollo release' },
      { id: 'b', text: 'Apollo release notes' },
    ];
    assert.ok(index.set(thread, false));
    index.replace(thread.id, thread.updatedAt, messages);
    index.set(archived, true);
    index.replace(archived.id, archived.updatedAt, messages);
    index.set({ ...thread, id: 'title', title: 'Apollo' }, false);
    assert.equal(search('aPoLlO', false, 1).more, true);
    assert.deepEqual(
      search('Apollo').hits.map((hit) => hit.thread.id),
      ['title', 'one'],
    );
    assert.equal(search('apo rel').hits[0].itemId, 'b');
    assert.equal(search('apollo', true).hits[0].thread.id, 'old');
    assert.equal(search('"() *').hits.length, 0);
    index.close();
    index = new SearchIndex(path);
    assert.equal(search('apollo').hits.length, 0);
    assert.equal(index.set(thread, false), false);
    assert.equal(search('apollo').hits.length, 1);
    index.replace(thread.id, thread.updatedAt - 1, []);
    assert.equal(search('apollo').hits.length, 1);
    index.replace(thread.id, thread.updatedAt, [{ id: 'c', text: 'Japanese 日本語 café' }]);
    assert.equal(search('apollo').hits.length, 0);
    assert.equal(search('cafe 日本').hits.length, 1);
    index.purge(new Set());
    assert.ok(index.set(thread, false));
    assert.equal(search('cafe').hits.length, 0);
  } finally {
    index.close();
    rmSync(dir, { force: true, recursive: true });
  }
});
