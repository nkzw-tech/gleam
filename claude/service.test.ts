import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, vi } from 'vite-plus/test';
import { ClaudeHistory } from './history.ts';
import { ClaudeService } from './service.ts';
import { ClaudeWorker } from './worker.ts';

const options = { binary: '/nonexistent', emit: () => {}, instructions: '', skillRoot: '' };
const create = { cwd: tmpdir(), model: 'claude:sonnet', projectId: 'test' };

test('Local project and read metadata survive restarts without launching Claude', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gleam-meta-'));
  const open = () => new ClaudeService(new DatabaseSync(join(root, 'state.sqlite')), options);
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
    await service.call('archive', { threadId });
    assert.equal((await service.call('list', {})).threads.length, 0);
    assert.equal((await service.call('list', { archived: true })).threads[0].id, threadId);
    await service.call('restore', { threadId });
    await service.call('delete', { threadId });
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
