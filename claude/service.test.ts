import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, vi } from 'vite-plus/test';
import type { AgentEvent } from '../agent/protocol.ts';
import { ClaudeHistory } from './history.ts';
import { ClaudeService } from './service.ts';
import { ClaudeWorker } from './worker.ts';

const options = { binary: '/nonexistent', emit: () => {}, instructions: '', skillRoot: '' };
const create = { cwd: tmpdir(), model: 'claude:sonnet', projectId: 'test' };

test('phone pages bound Claude history and preserve delivery receipts across the page boundary', async () => {
  const db = new DatabaseSync(':memory:');
  const service = new ClaudeService(db, options);
  try {
    const { id: threadId } = await service.call('create', create);
    const send = vi
      .spyOn(ClaudeWorker.prototype, 'send')
      .mockImplementation(async (_, id) => ({ turnId: id! }));
    const receipt = 'a'.repeat(64);
    const { turnId } = await service.call('phoneSend', { receipt, text: 'Ready', threadId });
    assert.equal(send.mock.calls.length, 1);
    const items = Array.from({ length: 41 }, (_, index) => ({
      id: String(index),
      text: 'Ready',
      turnId,
      type: index === 0 ? ('user' as const) : ('assistant' as const),
    }));
    vi.spyOn(ClaudeWorker.prototype, 'snapshot').mockReturnValue({
      active: true,
      items,
      requests: [],
      turnId,
    });
    const page = await service.call('phoneRead', { paged: true, threadId });
    assert.equal(page.items.length, 40);
    assert.equal(page.nextCursor, '1');
    const older = await service.call('phoneRead', { cursor: '1', paged: true, threadId });
    assert.deepEqual(older.items, [{ ...items[0], receipt }]);
    assert.equal(older.nextCursor, null);
    await assert.rejects(
      service.call('phoneRead', { cursor: 'missing', paged: true, threadId }),
      /Invalid cursor/,
    );
    assert.equal((await service.call('phoneRead', { threadId })).items.length, 41);
  } finally {
    service.close();
    vi.restoreAllMocks();
  }
});

test('Local project and read metadata survive restarts without launching Claude', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gleam-meta-'));
  const events: Array<AgentEvent> = [];
  const open = () =>
    new ClaudeService(new DatabaseSync(join(root, 'state.sqlite')), {
      ...options,
      emit: (event) => events.push(event),
    });
  let service = open();
  try {
    const { id: threadId, readState } = await service.call('create', create);
    const revision = readState!.revision;
    const unread = await service.call('mark', {
      expectedRevision: revision,
      threadId,
      unread: true,
    });
    await service.call('rename', { threadId, title: 'Project notes' });
    service.close();
    service = open();
    const {
      threads: [chat],
    } = await service.call('list', {});
    assert.equal(chat.title, 'Project notes');
    assert.equal(chat.projectId, 'test');
    assert.deepEqual(
      await service.call('mark', { expectedRevision: revision, threadId, unread: false }),
      unread,
    );
    events.length = 0;
    await service.call('assign', { projectId: 'other', threadId });
    await service.call('archive', { threadId });
    assert.equal((await service.call('list', {})).threads.length, 0);
    assert.equal((await service.call('list', { archived: true })).threads[0].id, threadId);
    await service.call('restore', { threadId });
    await service.call('delete', { threadId });
    assert.deepEqual(events, [
      { projectId: 'other', threadId, type: 'move' },
      ...['archive', 'restore', 'delete'].map((change) => ({
        change,
        threadId,
        type: 'threadChange',
      })),
    ]);
    await assert.rejects(service.call('read', { threadId }), /unavailable/);
  } finally {
    service.close();
    await rm(root, { force: true, recursive: true });
  }
});

test('Claude history is opt-in, and revoking access hides previously read external sessions', async () => {
  const service = new ClaudeService(new DatabaseSync(':memory:'), options);
  const external = {
    ...create,
    active: false,
    id: 'claude:' + randomUUID(),
    items: [],
    title: 'Outside',
    updatedAt: 1,
  };
  const list = vi.spyOn(ClaudeHistory.prototype, 'list').mockResolvedValue([external]);
  const read = vi.spyOn(ClaudeHistory.prototype, 'read').mockResolvedValue(external);
  try {
    const own = await service.call('create', create);
    const query = { threadId: external.id };
    await service.call('list', {});
    await assert.rejects(service.call('read', query), /unavailable/);
    await assert.rejects(
      service.call('inspect', { ...query, itemId: 'cmd', turnId: 'turn' }),
      /unavailable/,
    );
    assert.equal(list.mock.calls.length + read.mock.calls.length, 0);
    await service.call('claudeHistory', { enabled: true });
    assert.equal((await service.call('list', {})).threads.length, 2);
    assert.equal((await service.call('read', query)).title, external.title);
    await service.call('claudeHistory', { enabled: false });
    await assert.rejects(service.call('read', query), /unavailable/);
    assert.deepEqual(
      (await service.call('list', {})).threads.map((t) => t.id),
      [own.id],
    );
  } finally {
    service.close();
    vi.restoreAllMocks();
  }
});

test('A phone retry cannot start a second turn, even after losing the host', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gleam-delivery-'));
  const open = () => new ClaudeService(new DatabaseSync(join(root, 'state.sqlite')), options);
  let service = open();
  const send = vi
    .spyOn(ClaudeWorker.prototype, 'send')
    .mockImplementation(async (_, id) => ({ turnId: id! }));
  try {
    const { id: threadId } = await service.call('create', create);
    const message = {
      effort: 'max',
      model: 'claude:opus',
      receipt: 'a'.repeat(64),
      text: 'Continue',
      threadId,
    };
    const first = await service.call('phoneSend', message);
    assert.equal(send.mock.calls[0][0].model, message.model);
    assert.equal(send.mock.calls[0][0].effort, message.effort);
    service.close();
    service = open();
    assert.deepEqual(await service.call('phoneSend', message), first);
    const other = await service.call('create', create);
    await assert.rejects(
      service.call('phoneSend', { ...message, threadId: other.id }),
      /Check the chat/,
    );
    assert.equal(send.mock.calls.length, 1);
  } finally {
    service.close();
    vi.restoreAllMocks();
    await rm(root, { force: true, recursive: true });
  }
});

test('Claude offers a title on first send and preserves a manual rename', async () => {
  const events: Array<AgentEvent> = [];
  const service = new ClaudeService(new DatabaseSync(':memory:'), {
    ...options,
    emit: (e) => events.push(e),
  });
  const send = vi
    .spyOn(ClaudeWorker.prototype, 'send')
    .mockImplementation(async (_, id) => ({ turnId: id! }));
  try {
    vi.spyOn(ClaudeWorker.prototype, 'status').mockReturnValue({ active: true, turnId: 'first' });
    for (const manual of [false, true]) {
      const { id: threadId } = await service.call('create', create);
      await service.call('send', { text: 'Can you improve workspace filtering?', threadId });
      const suggest = send.mock.calls.at(-1)?.[2];
      assert(suggest);
      if (manual) {
        await service.call('rename', { threadId, title: 'My title' });
      }
      assert.equal(await suggest('Workspace filters'), !manual);
      assert.equal(await suggest('Duplicate'), false);
      assert.equal(
        events.filter((e) => e.type === 'title').at(-1)?.title,
        manual ? 'My title' : 'Workspace filters',
      );
    }
  } finally {
    service.close();
    vi.restoreAllMocks();
  }
});
