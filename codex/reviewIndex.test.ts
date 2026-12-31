import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vite-plus/test';
import { readReviewPage, ReviewIndex } from './reviewIndex.ts';

test('review discovery retries an oversized page at the same cursor without dropping tools', async () => {
  const limits: Array<number> = [];
  const result = await readReviewPage('chat', 'older', async ({ limit, ...params }) => {
    assert.deepEqual(params, {
      cursor: 'older',
      deferImages: true,
      itemsView: 'full',
      sortDirection: 'desc',
      threadId: 'chat',
    });
    limits.push(limit);
    if (limit > 1) {
      throw new Error('Max payload size exceeded');
    }
    return 'ok';
  });
  assert.equal(result, 'ok');
  assert.deepEqual(limits, [8, 1]);
});

const turn = (id: string, body: string) => ({
  id,
  items: [{ id: 'answer-' + id, text: body, type: 'agentMessage' }],
  status: 'completed',
});

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'review-index-')));
  const db = join(root, 'reviews.sqlite');
  const path = join(root, 'A choice.html');
  const text = '[Make a choice](<' + path + '>)';
  await writeFile(path, '<!-- nkzw-mockup-server -->');
  const changes: Array<string> = [];
  const open = () => new ReviewIndex(db, [root], (id) => changes.push(id));
  const app = open();
  const relay = open();
  return {
    app,
    changes,
    async close() {
      app.close();
      relay.close();
      await rm(root, { force: true, recursive: true });
    },
    db,
    path,
    relay,
    root,
    text,
  };
}

test('phone routing is immutable and bound to the exact client and thread', async () => {
  const { app, close, relay, text } = await setup();
  try {
    const receipt = 'a'.repeat(64);
    const revision = 'b'.repeat(64);
    const client = 'gleam-' + receipt;
    const other = 'gleam-' + 'c'.repeat(64);
    const submission = { id: 'review', receipt, revision };
    await relay.record('chat', 'item', text);
    relay.sharePhoneInput('chat', client, { submission });
    relay.sharePhoneInput('chat', client, { submission: { ...submission, id: 'different' } });
    relay.sharePhoneInput('chat', other, { app: { id: 'demo', revision } });
    assert.deepEqual(app.phoneScope('chat', client).submission, submission);
    assert.deepEqual(app.phoneScope('chat', client).reviews, relay.tokens('chat'));
    assert.equal(app.phoneScope('chat', client).app, undefined);
    assert.equal(app.phoneScope('chat', other).submission, undefined);
    assert.deepEqual(app.phoneScope('chat', other).app, { id: 'demo', revision });
    assert.equal(app.phoneScope('other', client).submission, undefined);
    assert.equal(app.phoneScope('other', other).app, undefined);
    assert.throws(() => relay.sharePhoneInput('chat', other, { submission }));
    relay.forget('chat');
    assert.equal(app.phoneScope('chat', client).submission, undefined);
  } finally {
    await close();
  }
});

test('two processes agree on live, dismissed, reopened, revised and answered reviews', async () => {
  const { app, changes, close, db, path, relay, text } = await setup();
  try {
    await Promise.all([
      app.record('t', 'item', text),
      relay.record('t', 'item', 'secret message ' + text),
    ]);
    assert.deepEqual(changes, ['t']);
    const [review] = app.list('t');
    assert.equal(review.remaining, null);
    assert.equal((await readFile(db)).includes('secret message'), false);
    app.progress(path, { remaining: 0, revision: review.revision });
    assert.equal(relay.list('t')[0].remaining, 0);
    app.progress(path, { remaining: 1, revision: review.revision });
    assert.equal(relay.list('t')[0].remaining, 1);
    app.dismiss('t', path, review.revision, false);
    assert.equal(relay.list('t')[0].remaining, 0);
    app.dismiss('t', path, review.revision, true);
    assert.equal(relay.list('t')[0].remaining, 1);
    app.dismiss('t', path, review.revision, false);
    await writeFile(path, '<!-- nkzw-mockup-server --> new version');
    await relay.refresh('t');
    assert.equal(app.list('t')[0].remaining, null);
    await writeFile(
      path.replace('.html', '.decisions.json'),
      JSON.stringify({ decisions: [{ status: 'chosen' }] }),
    );
    await relay.refresh('t');
    assert.equal(app.list('t')[0].remaining, 0);
    relay.forget('t');
    assert.deepEqual(app.list('t'), []);
  } finally {
    await close();
  }
});

test('missed pages are retried across processes and an unchanged thread does no extra reads', async () => {
  const { app, close, relay, text } = await setup();
  try {
    const base = turn('old', 'no links');
    const threads = [{ id: 't', updated: 1 }];
    await app.reconcile(threads, async () => ({ data: [base] }));
    threads[0].updated++;
    const reads: Array<string | undefined> = [];
    const newest = turn('new', 'plain reply after the mockup');
    const first = { data: [newest], nextCursor: 'older' };
    await relay.reconcile(threads, async (_id, cursor) => {
      if (cursor) {
        throw Error('offline');
      }
      return first;
    });
    await app.reconcile(threads, async (_id, cursor) => {
      reads.push(cursor);
      return cursor ? { data: [turn('missed', text), base], nextCursor: 'unneeded' } : first;
    });
    assert.deepEqual(reads, [undefined, 'older']);
    assert.equal(relay.list('t')[0].itemId, 'answer-missed');
    await relay.reconcile(threads, async () => {
      reads.push('unexpected');
      return first;
    });
    assert.equal(reads.length, 2);
  } finally {
    await close();
  }
});

test('recovery skips unsafe files, reports, prompts and unfinished turns', async () => {
  const { app, close, root, text } = await setup();
  try {
    const outside = join(root, 'escape.html');
    await symlink(process.execPath, outside);
    const report = join(root, 'report.html');
    await writeFile(report, '<p>report</p>');
    const threads = [{ id: 't', updated: 1 }];
    await app.reconcile(threads, async () => ({
      data: [{ ...turn('one', text), status: 'inProgress' }],
    }));
    assert.deepEqual(app.list('t'), []);
    await app.reconcile(threads, async () => ({
      data: [turn('two', '[Outside](' + outside + ') [Report](' + report + ')'), turn('one', text)],
    }));
    assert.deepEqual(
      app.list('t').map((m) => m.itemId),
      ['answer-one'],
    );
    await app.reconcile([{ id: 'other', updated: 1 }], async () => ({
      data: [{ id: 'u', items: [{ id: 'u', text, type: 'userMessage' }], status: 'completed' }],
    }));
    assert.deepEqual(app.list('other'), []);
  } finally {
    await close();
  }
});

test('a status event invalidates even a same-second checkpoint and a repeated cursor never commits', async () => {
  const { app, close, relay, text } = await setup();
  try {
    const chats = [{ id: 't', updated: 5000 }];
    await app.reconcile(chats, async () => ({ data: [turn('old', 'nothing')] }));
    relay.invalidate('t');
    await relay.reconcile(chats, async () => ({
      data: [turn('latest', 'other message')],
      nextCursor: 'loop',
    }));
    await app.reconcile(chats, async () => ({
      data: [turn('latest', 'other message'), turn('missed', text), turn('old', 'nothing')],
    }));
    assert.equal(relay.list('t')[0].itemId, 'answer-missed');
  } finally {
    await close();
  }
});

test('a phone review token is scoped to the thread and expires on revision or dismissal', async () => {
  const { app, close, path, relay, text } = await setup();
  try {
    await app.record('chat', 'item', text);
    const [{ token }] = relay.tokens('chat');
    await relay.resolveToken('other', token);
    assert.equal(relay.tokens('chat').length, 1);
    await writeFile(path, '<!-- nkzw-mockup-server -->updated');
    await relay.resolveToken('chat', token);
    const [next] = app.tokens('chat');
    assert.notEqual(next.token, token);
    await relay.resolveToken('chat', next.token);
    assert.deepEqual(app.tokens('chat'), []);
  } finally {
    await close();
  }
});
