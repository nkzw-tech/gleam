import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import parity from '../../agent/fixtures/status.json' with { type: 'json' };
import { RepositoryTracker } from '../../agent/repositories.ts';
import { runTool } from '../../agent/tools.ts';
import { ReviewIndex } from '../../codex/reviewIndex.ts';
import { ChatSession } from '../chat.mjs';
import { Registry } from '../registry.mjs';
import { deliver, watch } from '../relay.mjs';
import { Routes } from '../routes.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gleam-relay-'));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = dir;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previous;
    }
  });
  const db = new Registry(dir);
  const routes = new Routes(dir);
  t.after(() => {
    db.close();
    routes.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const thread = '12345678-abcd-4567-abcd-123456789abc';
  const item = db.publish({
    files: { 'index.html': 'eA==' },
    icon: 'square',
    id: 'review',
    kind: 'report',
    pinned: false,
    subtitle: '',
    thread,
    title: 'Review',
  });
  return { db, item, routes, thread };
}

function reviewTarget({ id, revision }, thread, submission, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('gleam-route-v1'));
  return Buffer.concat([
    nonce,
    cipher.update(JSON.stringify({ id, revision, submission, thread })),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64');
}
void test('only an explicit submission for the published revision can resume a thread', async (t) => {
  const { db, item, routes, thread } = fixture(t);
  const reviews = new ReviewIndex(':memory:', [routes.home], () => {});
  t.after(() => reviews.close());
  const input = { note: 'private note' };
  db.save(item, input, false);
  assert.deepEqual(db.pending(), []);
  const key = randomBytes(32);
  const { receipt } = db.save(item, input, true, 'send', reviewTarget(item, thread, 'send', key));
  const [event] = db.pending();
  await deliver(routes, event, assert.fail);
  routes.register(item, thread);
  await deliver(routes, { ...event, target: undefined }, assert.fail, key);
  await deliver(routes, { ...event, thread: '12345678-abcd-4567-abcd-123456789fff' }, assert.fail);
  await deliver(routes, { ...event, revision: 'a'.repeat(64) }, assert.fail);
  assert.equal(db.delivery(item, receipt).state, 'received');
  const calls = [];
  let clientId;
  async function rpc(method, params) {
    if (method !== 'thread/list') {
      assert.equal(params.threadId, thread);
    }
    calls.push(method);
    if (method === 'thread/list') {
      return { data: [{ id: thread }] };
    }
    if (method === 'thread/read') {
      return { thread: { id: thread, status: { type: 'notLoaded' } } };
    }
    if (method === 'thread/queue/list') {
      return { data: [] };
    }
    if (method === 'thread/turns/list') {
      return { data: clientId ? [{ items: [{ clientId, type: 'userMessage' }] }] : [] };
    }
    if (method === 'thread/queue/add') {
      assert(!params.input[0].text.includes(input.note));
      assert(!params.input[0].text.includes(receipt));
      const scope = routes.turnContext(thread, params.clientUserMessageId);
      const desktop = reviews.phoneScope(thread, params.clientUserMessageId);
      assert.deepEqual(desktop.submission, scope.submission);
      const result = await runTool(desktop, 'feedback', {});
      assert.equal(
        JSON.parse(result.text).submission.command,
        `gleam feedback ${item.id} --revision ${item.revision} --receipt ${receipt}`,
      );
      assert.equal(routes.turnContext(thread).submission, undefined);
      assert.equal(routes.turnContext('other', params.clientUserMessageId).submission, undefined);
      clientId = params.clientUserMessageId;
    }
  }
  db.acknowledge(receipt, await deliver(routes, event, rpc, key, undefined, reviews));
  assert.equal(db.delivery(item, receipt).state, 'queued');
  db.acknowledge(receipt, await deliver(routes, db.pending()[0], rpc, key));
  db.acknowledge(receipt, 'queued');
  assert.equal(db.delivery(item, receipt).state, 'started');
  assert.deepEqual(db.pending(), []);
  assert.equal(await deliver(routes, event, assert.fail, key), 'started');
  assert.deepEqual(routes.recentStarts(), [receipt]);
  assert.equal(calls.filter((x) => x === 'thread/queue/add').length, 1);
  assert.equal(calls.filter((x) => x === 'thread/resume').length, 1);
});

void test('recover a lost queue response without starting a second turn', async (t) => {
  const { db, item, routes, thread } = fixture(t);
  routes.register(item, thread);
  const key = randomBytes(32);
  db.save(item, { note: 'foo' }, true, 'one', reviewTarget(item, thread, 'one', key));
  const [event] = db.pending();
  let adds = 0,
    queued;
  const rpc = async (method, params) => {
    if (method === 'thread/list') {
      return { data: [{ id: thread }] };
    }
    if (method === 'thread/read') {
      return { thread: { id: thread, status: { type: 'active' } } };
    }
    if (method === 'thread/queue/list') {
      return { data: queued ? [queued] : [] };
    }
    if (method === 'thread/turns/list') {
      return { data: [] };
    }
    if (method === 'thread/queue/add') {
      adds++;
      queued = params;
      throw Error('Lost acknowledgement');
    }
    assert.fail(method);
  };
  await assert.rejects(deliver(routes, event, rpc, key), /Lost acknowledgement/);
  assert.equal(await deliver(routes, event, rpc, key), 'queued');
  assert.equal(adds, 1);
});

void test('only a paired device can submit a direct turn to a current thread', async (t) => {
  const { db, routes, thread } = fixture(t);
  const { createCipheriv, randomBytes } = await import('node:crypto');
  const key = randomBytes(32),
    nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('gleam-message-v1'));
  const text = 'Test only';
  const sealed = Buffer.concat([
    nonce,
    cipher.update(JSON.stringify({ text, thread })),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64');
  const { receipt } = db.message({ sealed });
  assert.equal(db.message({ sealed }).receipt, receipt);
  const other = db.addAgent('other', 'second', 'studio');
  other.message({ sealed });
  const [scoped] = other.pending();
  const { readCommand } = await import('../messages.mjs');
  assert.throws(() => readCommand(scoped, key));
  assert.equal(readCommand(scoped, key, 'other').text, text);
  const [event] = db.pending();
  assert.equal(db.pending().length, 1);
  await assert.rejects(deliver(routes, event, assert.fail, randomBytes(32)));
  await assert.rejects(deliver(routes, { ...event, receipt: 'a'.repeat(64) }, assert.fail, key));
  assert.equal(await deliver(routes, event, async () => ({ data: [] }), key), undefined);
  let added = false;
  const state = await deliver(
    routes,
    event,
    async (method, params) => {
      if (method === 'thread/list') {
        return { data: [{ id: thread }] };
      }
      assert.equal(params.threadId, thread);
      if (method === 'thread/read') {
        return { thread: { id: thread, status: { type: 'idle' } } };
      }
      if (method === 'thread/queue/add') {
        added = true;
        assert.equal(params.input[0].text, text);
        return {};
      }
      return { data: [] };
    },
    key,
  );
  assert(added);
  db.acknowledge(receipt, state);
  assert.equal(db.messageState(receipt).state, 'queued');
  db.acknowledge(receipt, 'started');
  assert.deepEqual(db.pending(), []);
});

void test('review overrides stay on one receipt, never on the published revision', async (t) => {
  const { db, item, routes, thread } = fixture(t);
  routes.register(item, thread);
  const { createCipheriv, randomBytes } = await import('node:crypto');
  const key = randomBytes(32);
  const alternate = '22222222-2222-4222-8222-222222222222';
  const project = '33333333-3333-4333-8333-333333333333';
  let created = 0,
    starts = 0,
    queued = 0;
  async function rpc(method, params) {
    if (method === 'project/list') {
      return { data: [{ id: project, roots: [{ path: '/isolated' }] }] };
    }
    if (method === 'thread/start') {
      created++;
      assert.equal(params.cwd, '/isolated');
      assert.equal(params.projectId, project);
      return { thread: { id: alternate, name: 'Test' } };
    }
    if (method === 'thread/list') {
      return { data: [{ id: alternate }] };
    }
    assert.equal(params.threadId, alternate);
    if (method === 'turn/start') {
      starts++;
      return {};
    }
    if (method === 'thread/read') {
      return { thread: { id: alternate, status: { type: 'idle' } } };
    }
    if (method === 'thread/queue/add') {
      queued++;
      assert.doesNotMatch(params.input[0].text, /--receipt/);
      assert.ok(routes.turnContext(alternate, params.clientUserMessageId).submission);
      return {};
    }
    return { data: [] };
  }
  for (const destination of [alternate, 'new:' + project]) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from('gleam-route-v1'));
    const submission = crypto.randomUUID();
    const target = Buffer.concat([
      nonce,
      cipher.update(
        JSON.stringify({ id: item.id, revision: item.revision, submission, thread: destination }),
      ),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64');
    const body = { note: 'Review this' };
    const { receipt } = db.save(item, body, true, submission, target);
    assert.throws(() => db.save(item, body, true, submission), /different feedback/);
    assert.equal(db.save(item, body, true, submission, target).receipt, receipt);
    const event = db.pending().find((e) => e.receipt === receipt);
    await assert.rejects(deliver(routes, { ...event, receipt: 'f'.repeat(64) }, rpc, key));
    const state = await deliver(routes, event, rpc, key);
    assert.equal(state, destination === alternate ? 'queued' : 'started');
    db.acknowledge(receipt, state);
    await deliver(routes, event, rpc, key);
    assert.equal(routes.origins()[item.id + ':' + item.revision], thread);
  }
  assert.deepEqual([created, starts, queued], [1, 1, 1]);
});

void test('app agents use the local workspace and one chat per app across revisions', async (t) => {
  const { db, routes, thread } = fixture(t);
  const { createCipheriv, randomBytes } = await import('node:crypto');
  const { conversationDirectory } = await import('../messages.mjs');
  const { fileURLToPath } = await import('node:url');
  const key = randomBytes(32);
  function event(destination, revision) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from('gleam-message-v1'));
    const sealed = Buffer.concat([
      nonce,
      cipher.update(
        JSON.stringify({ appRevision: revision, text: 'Add a chart', thread: destination }),
      ),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64');
    const { receipt } = db.message({ sealed });
    return { receipt, sealed };
  }
  const root = (process.env.GLEAM_APPS_HOME = fileURLToPath(
    new URL('../..', import.meta.url),
  ).replace(/\/$/, ''));
  const sent = [];
  const start = [];
  let archived = false;
  async function rpc(method, params) {
    if (method === 'project/list') {
      return { data: [] };
    }
    if (method === 'thread/start') {
      start.push(params);
      return { thread: { id: thread, name: 'Forecast' } };
    }
    if (method === 'thread/list') {
      return { data: archived ? [] : [{ id: thread }] };
    }
    assert.equal(params.threadId, thread);
    if (method === 'thread/read') {
      return { thread: { id: thread, status: { type: 'idle' } } };
    }
    if (method === 'turn/start' || method === 'thread/queue/add') {
      sent.push(params.input[0].text);
      return {};
    }
    return { data: [] };
  }
  const first = event('new:app:forecast', 'a'.repeat(64));
  assert.equal(await deliver(routes, first, rpc, key), 'started');
  assert.equal(await deliver(routes, first, assert.fail, key), 'started');
  const second = event('new:app:forecast', 'b'.repeat(64));
  assert.equal(await deliver(routes, second, rpc, key), 'queued');
  assert.equal(routes.created(second.receipt), thread);
  const third = event(thread, 'c'.repeat(64));
  assert.equal(await deliver(routes, third, rpc, key), 'queued');
  for (const [i, request] of [first, second, third].entries()) {
    const clientId = 'gleam-' + request.receipt;
    assert.deepEqual(routes.turnContext(thread, clientId).app, {
      id: 'forecast',
      revision: ['a', 'b', 'c'][i].repeat(64),
    });
    assert.equal(routes.turnContext('other', clientId).app, undefined);
  }
  assert.deepEqual(
    start.map((s) => s.runtimeWorkspaceRoots),
    [[root]],
  );
  assert.equal(start[0].cwd, root);
  assert.deepEqual(sent, Array(3).fill('Add a chart'));
  const directory = await conversationDirectory(rpc, routes);
  assert.deepEqual(directory.apps, { forecast: thread });
  assert.deepEqual(directory.started, [first.receipt]);
  archived = true;
  assert.deepEqual((await conversationDirectory(rpc, routes)).apps, {});
  await assert.rejects(
    deliver(routes, event('new:app:../other', 'a'.repeat(64)), assert.fail, key),
    /Invalid destination/,
  );
  await assert.rejects(
    deliver(routes, event('new:app:forecast', 'oops'), assert.fail, key),
    /Invalid app revision/,
  );
});

void test('desktop appearance only enriches existing projects and never sends their paths', async (t) => {
  const { routes, thread } = fixture(t);
  const { conversationDirectory } = await import('../messages.mjs');
  const meta = { artwork: 'abc', id: thread, name: 'Trips', template: true, tint: 'blue' };
  const result = await conversationDirectory(
    async (method) => ({
      data:
        method === 'project/list'
          ? [{ id: thread, name: 'Original', roots: [{ path: '/private/path' }] }]
          : [],
    }),
    routes,
    [
      { ...meta, id: 'orphan' },
      { ...meta, folders: ['/private/path'] },
    ],
  );
  assert.deepEqual(result.projects, [meta]);
  assert.ok(!JSON.stringify(result).includes('/private/path'));
});

void test('the phone follows desktop project assignments, removals and thread order', async (t) => {
  const { routes, thread } = fixture(t);
  const { conversationDirectory } = await import('../messages.mjs');
  const local = '22345678-abcd-4567-abcd-123456789abc';
  const hidden = '32345678-abcd-4567-abcd-123456789abc';
  const roots = [{ path: '/private/shared' }];
  const directory = await conversationDirectory(
    async (method) => ({
      data:
        method === 'project/list'
          ? [
              { id: thread, name: 'Code', roots },
              { id: hidden, name: 'Removed', roots },
            ]
          : [
              { cwd: roots[0].path, id: 'new', preview: 'New idea\nMore details' },
              { id: 'second', projectId: thread },
              { id: 'first' },
              { id: 'gone', projectId: hidden },
            ],
    }),
    routes,
    [
      { id: local, local: true, name: 'Plans' },
      { id: hidden, removed: true },
    ],
    [
      { id: 'first', projectID: local },
      { id: 'second', projectID: local },
    ],
  );
  assert.deepEqual(
    directory.projects.map((p) => p.name),
    ['Plans', 'Code'],
  );
  assert.deepEqual(
    directory.threads.map((t) => [t.id, t.project]),
    [
      ['new', ''],
      ['first', 'Plans'],
      ['second', 'Code'],
    ],
  );
  assert.equal(directory.threads[0].title, 'New idea');
  assert.ok(!JSON.stringify(directory).includes('/private/shared'));
});

void test('unassigned chats use the Mac home without looking up or assigning a project', async (t) => {
  const { db, routes, thread } = fixture(t);
  const { homedir } = await import('node:os');
  const { createCipheriv, randomBytes } = await import('node:crypto');
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('gleam-message-v1'));
  const sealed = Buffer.concat([
    nonce,
    cipher.update(
      JSON.stringify({ cwd: '/ignored', text: 'Plan a trip', thread: 'new:unassigned' }),
    ),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64');
  const event = { receipt: db.message({ sealed }).receipt, sealed };
  const calls = [];
  const rpc = async (method, params) => {
    calls.push(method);
    if (method === 'thread/start') {
      assert.equal(params.projectId, undefined);
      assert.equal(params.cwd, homedir());
      assert.deepEqual(params.runtimeWorkspaceRoots, [homedir()]);
      return { thread: { id: thread, name: 'Plan a trip' } };
    }
    assert.equal(method, 'turn/start');
    assert.equal(params.threadId, thread);
    assert.equal(params.input[0].text, 'Plan a trip');
    assert.match(params.additionalContext.gleam.value, /Gleam on iPhone/);
  };
  assert.equal(await deliver(routes, event, rpc, key), 'started');
  assert.equal(routes.created(event.receipt), thread);
  await deliver(routes, event, rpc, key);
  assert.deepEqual(calls, ['thread/start', 'turn/start']);
});

void test('Claude delivery requires a paired device, running host and listed thread and deduplicates receipts', async (t) => {
  const { db, routes, thread } = fixture(t);
  const key = randomBytes(32);
  const id = 'claude:' + thread;
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('gleam-message-v1'));
  const sealed = Buffer.concat([
    nonce,
    cipher.update(JSON.stringify({ text: 'test message', thread: id })),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64');
  db.message({ sealed });
  const [event] = db.pending();
  await assert.rejects(deliver(routes, event, assert.fail, randomBytes(32), assert.fail));
  assert.equal(await deliver(routes, event, assert.fail, key), undefined);
  assert.equal(
    await deliver(routes, event, assert.fail, key, async () => ({ threads: [] })),
    undefined,
  );
  let sent = 0;
  const call = async (method, p) => {
    assert.equal(p.threadId, id);
    if (method === 'list') {
      return { threads: [{ id }] };
    }
    assert.equal(method, 'phoneSend');
    assert.equal(p.receipt, event.receipt);
    assert.equal(p.text, 'test message');
    assert.equal(p.context, undefined);
    sent++;
  };
  assert.equal(await deliver(routes, event, assert.fail, key, call), 'started');
  assert.equal(await deliver(routes, event, assert.fail, key, call), 'started');
  assert.equal(sent, 1);
});

void test('Claude directory merges projects without exposing provider metadata or children', async (t) => {
  const { routes, thread } = fixture(t);
  const { conversationDirectory } = await import('../messages.mjs');
  const id = 'claude:' + thread;
  const project = '12345678-abcd-4567-abcd-123456789def';
  const claude = {
    active: true,
    cwd: '/private',
    id,
    projectId: project,
    readState: { firstUnread: {}, revision: 'v1' },
    title: 'Topic',
    updatedAt: 9000,
  };
  const result = await conversationDirectory(
    async () => ({ data: [] }),
    routes,
    [{ id: project, local: true, name: 'Project' }],
    [],
    [claude, { ...claude, id: id + ':agent' }],
  );
  assert.deepEqual(result.threads, [
    {
      active: true,
      id,
      project: 'Project',
      projectID: project,
      readRevision: 'v1',
      title: 'Topic',
      unread: true,
      updated: 9,
    },
  ]);
});

function phoneMessage(db, key, command) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('gleam-message-v1'));
  const sealed = Buffer.concat([
    nonce,
    cipher.update(JSON.stringify({ text: 'Continue', ...command })),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64');
  return { receipt: db.message({ sealed }).receipt, sealed };
}

void test('Codex choices apply to a new turn and wait behind older queued messages on resume', async (t) => {
  const { db, routes, thread } = fixture(t);
  const key = randomBytes(32);
  const selected = { effort: 'high', model: 'example' };
  const calls = [];
  let backlog = true;
  let discoveries = 0;
  const rpc = async (method, params) => {
    if (method === 'model/list') {
      discoveries++;
      return {
        data: [
          {
            defaultReasoningEffort: 'high',
            displayName: 'Example',
            isDefault: true,
            model: 'example',
            serviceTiers: [{ id: 'priority' }],
            supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
          },
        ],
      };
    }
    if (method === 'thread/list') {
      return { data: [{ id: thread }] };
    }
    if (method === 'thread/read') {
      return { thread: { id: thread, status: { type: 'notLoaded' } } };
    }
    if (method === 'thread/queue/list') {
      return { data: backlog ? [{ clientUserMessageId: 'older' }] : [] };
    }
    if (method === 'thread/turns/list') {
      return { data: [] };
    }
    calls.push([method, params]);
    if (method === 'thread/start') {
      return { thread: { id: thread, name: 'New' } };
    }
  };
  const first = phoneMessage(db, key, { fast: 'true', thread: 'new:unassigned', ...selected });
  assert.equal(await deliver(routes, first, rpc, key), 'started');
  assert.equal(calls[0][1].serviceTier, 'priority');
  assert.equal(calls[1][1].serviceTier, 'priority');
  assert.equal(routes.fastModels().get(thread), selected.model);
  assert.equal(calls[0][1].model, selected.model);
  assert.equal(calls[1][1].effort, selected.effort);
  assert.equal(calls[1][1].model, selected.model);
  calls.length = 0;
  for (const invalid of [
    { model: 'unlisted' },
    { ...selected, effort: 'max' },
    { model: 'claude:opus' },
  ]) {
    const event = phoneMessage(db, key, { thread, ...invalid });
    await assert.rejects(deliver(routes, event, rpc, key));
    assert.equal(routes.state(event.receipt), 'rejected');
    assert.equal(await deliver(routes, event, assert.fail, key), undefined);
  }
  const next = phoneMessage(db, key, { fast: 'false', thread, ...selected });
  await assert.rejects(deliver(routes, next, rpc, key), /previous queued/);
  assert.deepEqual(calls, []);
  backlog = false;
  assert.equal(await deliver(routes, next, rpc, key), 'queued');
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['thread/resume', 'thread/settings/update', 'thread/queue/add'],
  );
  assert.deepEqual(calls[1][1], { serviceTier: null, threadId: thread, ...selected });
  assert.equal(routes.fastModels().has(thread), false);
  assert.equal(discoveries, 1);
});

void test('new Claude phone chats use trusted project roots and keep the agent across retries', async (t) => {
  const { db, routes, thread } = fixture(t);
  const key = randomBytes(32);
  const id = 'claude:' + thread;
  const project = crypto.randomUUID();
  const choice = { effort: 'max', model: 'claude:opus' };
  const projectRoots = ['/project', '/other'];
  const rpc = async (method) => {
    assert.equal(method, 'project/list');
    return { data: [{ id: project, roots: projectRoots.map((path) => ({ path })) }] };
  };
  let creates = 0;
  let sends = 0;
  const claude = async (method, p) => {
    if (method === 'phoneModels') {
      return [{ efforts: ['max'], id: choice.model }];
    }
    if (method === 'create') {
      creates++;
      assert.deepEqual(p, {
        cwd: projectRoots[0],
        folders: projectRoots,
        model: choice.model,
        projectId: project,
      });
      return { id };
    }
    if (method === 'list') {
      return { threads: [{ id }] };
    }
    assert.equal(method, 'phoneSend');
    assert.equal(p.threadId, id);
    assert.equal(p.model, choice.model);
    assert.equal(p.effort, choice.effort);
    if (++sends === 1) {
      throw Error('disconnected');
    }
  };
  const first = phoneMessage(db, key, { thread: 'new:' + project, ...choice, cwd: '/ignored' });
  await assert.rejects(deliver(routes, first, rpc, key, claude), /disconnected/);
  assert.equal(routes.created(first.receipt), id);
  assert.equal(await deliver(routes, first, rpc, key, claude), 'started');
  assert.equal(creates, 1);
  await assert.rejects(
    deliver(routes, phoneMessage(db, key, { model: 'codex', thread: id }), rpc, key, claude),
    /switch/,
  );
  assert.equal(sends, 2);
});

void test('an ambiguous add is never replayed while its receipt is still missing', async (t) => {
  const { db, item, routes, thread } = fixture(t);
  routes.register(item, thread);
  const key = randomBytes(32);
  db.save(item, { note: 'test' }, true, 'one', reviewTarget(item, thread, 'one', key));
  const [event] = db.pending();
  let adds = 0,
    visible = false;
  const rpc = async (method, params) => {
    if (method === 'thread/list') {
      return { data: [{ id: thread }] };
    }
    if (method === 'thread/read') {
      return { thread: { id: thread, status: { type: 'active' } } };
    }
    if (method === 'thread/queue/list') {
      return { data: [] };
    }
    if (method === 'thread/turns/list') {
      if (!visible) {
        return { data: [] };
      }
      assert.equal(params.itemsView, 'full');
      if (!params.cursor) {
        return { data: [], nextCursor: 'older' };
      }
      return { data: [{ items: [{ clientId: 'gleam-' + event.receipt, type: 'userMessage' }] }] };
    }
    if (method === 'thread/queue/add') {
      adds++;
      throw Error('Codex disconnected');
    }
    assert.fail(method);
  };
  await assert.rejects(deliver(routes, event, rpc, key), /disconnected/);
  await assert.rejects(deliver(routes, event, rpc, key), /confirm delivery/);
  visible = true;
  assert.equal(await deliver(routes, event, rpc, key), 'started');
  assert.equal(adds, 1);
});

void test(
  'a slow RPC leaves another read and its approval connection intact',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { createServer } = await import('node:http');
    const { once } = await import('node:events');
    const { WebSocketServer } = await import('ws');
    const { connect } = await import('../relay.mjs');
    const { ChatSession } = await import('../chat.mjs');
    const root = mkdtempSync(join(tmpdir(), 'gleam-'));
    const path = join(root, 's');
    const server = createServer();
    const sockets = new WebSocketServer({ server });
    const received = Promise.withResolvers();
    sockets.on('connection', (socket) => {
      socket.on('message', (raw) => {
        const { id, method } = JSON.parse(raw.toString());
        const respond = (result) => socket.send(JSON.stringify({ id, result }));
        if (method === 'initialize') {
          respond({ userAgent: 'gleam/0.180.0' });
        }
        if (method === 'thread/read') {
          respond({ thread: { id: 'chat' } });
        }
        if (method === 'slow') {
          socket.send(
            JSON.stringify({
              id: 42,
              method: 'item/commandExecution/requestApproval',
              params: { command: 'pwd', threadId: 'chat' },
            }),
          );
        }
        if (method === 'second') {
          received.resolve(respond);
        }
      });
    });
    server.listen(path);
    await once(server, 'listening');
    t.after(() => {
      sockets.close();
      server.close();
      rmSync(root, { force: true, recursive: true });
    });
    const session = new ChatSession(randomBytes(32), async () => ({}));
    const client = await connect(path, session);
    t.after(() => client.close());
    const approval = Promise.withResolvers();
    session.changed = () => approval.resolve();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const timedOut = assert.rejects(client.rpc('slow', {}), /timed out/);
    await approval.promise;
    t.mock.timers.tick(29_000);
    const second = client.rpc('second', {});
    const respond = await received.promise;
    t.mock.timers.tick(1000);
    await timedOut;
    respond({ ok: true });
    assert.deepEqual(await second, { ok: true });
    assert.equal(session.requests.size, 1);
    assert.equal(client.closed, false);
  },
);

function deliveryRPC(thread, add) {
  return async (method, params) => {
    switch (method) {
      case 'thread/list':
        return { data: [{ id: thread, status: { type: 'active' } }] };
      case 'thread/read':
        return { thread: { id: thread, status: { type: 'active' } } };
      case 'project/list':
      case 'model/list':
      case 'thread/queue/list':
      case 'thread/turns/list':
        return { data: [] };
      case 'thread/queue/add':
        return add(params);
      default:
        assert.fail(method);
    }
  };
}

function readDirectory(directory, key) {
  const bytes = Buffer.from(directory, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from('gleam-threads-v1'));
  decipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(
    Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString(),
  );
}

void test(
  'the phone directory publishes routed requests without sharing their contents',
  { timeout: 3000 },
  async (t) => {
    const { routes, thread } = fixture(t);
    const key = randomBytes(32);
    const stdout = new PassThrough();
    let next = Promise.withResolvers();
    let session;
    let listed = true;
    const projectId = '12345678-abcd-4567-abcd-123456789def';
    let status = parity.statuses.idle;
    const rpc = async (method) => ({
      data:
        method === 'project/list'
          ? [{ id: projectId, name: 'Design', roots: [{ path: '/private/checkout' }] }]
          : listed && method === 'thread/list'
            ? [{ id: thread, projectId, status, updatedAt: 123 }]
            : [],
    });
    const stdin = {
      writable: true,
      write(line) {
        next.resolve(readDirectory(JSON.parse(line).directory, key));
      },
    };
    watch(
      { stdin, stdout },
      routes,
      async (current) => {
        session = current;
        return { close() {}, rpc };
      },
      key,
    );
    const refresh = () => {
      next = Promise.withResolvers();
      session.changed();
      return next.promise;
    };
    try {
      const initial = await next.promise;
      assert.equal(initial.threads[0].waiting, undefined);
      assert.deepEqual(initial.projects, [{ id: projectId, name: 'Design' }]);
      assert.equal(initial.threads[0].projectID, projectId);
      assert.ok(!JSON.stringify(initial).includes('/private/checkout'));
      const request = {
        id: 'a',
        kind: 'approval',
        questions: [],
        rootThreadId: thread,
        text: 'sensitive command',
        threadId: 'child',
      };
      session.requests.set(request.id, { request });
      const waiting = await refresh();
      assert.equal(waiting.threads[0].waiting, true);
      assert.equal(waiting.threads[0].id, thread);
      assert.ok(!JSON.stringify(waiting).includes(request.text));
      session.requests.set(request.id, { request: { ...request, questions: [{ secret: true }] } });
      const cleared = await refresh();
      assert.deepEqual(cleared.threads, initial.threads);
      status = parity.statuses.waitingInput;
      const passive = await refresh();
      assert.equal(passive.threads[0].active, true);
      assert.equal(passive.threads[0].waiting, true);
      assert.equal(passive.threads[0].waitingFor, 'input');
      session.requests.set(request.id, { request });
      const actionable = await refresh();
      assert.equal(actionable.threads[0].waiting, true);
      assert.equal(actionable.threads[0].waitingFor, undefined);
      listed = false;
      assert.deepEqual((await refresh()).threads, []);
    } finally {
      stdout.end();
    }
  },
);

void test(
  'a refused phone prompt cannot block the next message or replay after a relay restart',
  { timeout: 3000 },
  async (t) => {
    const { db, routes, thread } = fixture(t);
    const key = randomBytes(32);
    const first = phoneMessage(db, key, { thread });
    const second = phoneMessage(db, key, { thread });
    const adds = [];
    const rpc = deliveryRPC(thread, ({ clientUserMessageId }) => {
      adds.push(clientUserMessageId);
      if (clientUserMessageId === 'gleam-' + first.receipt) {
        throw Object.assign(Error('Invalid request', { cause: 'rpc-rejected' }), { code: -32_602 });
      }
    });
    const stdout = new PassThrough();
    const sent = Promise.withResolvers();
    const ready = Promise.withResolvers();
    const rejected = Promise.withResolvers();
    const stdin = {
      writable: true,
      write(line) {
        const update = JSON.parse(line);
        if (update.receipt) {
          sent.resolve(update);
        }
        if (update.directory) {
          const data = readDirectory(update.directory, key);
          ready.resolve();
          if (data.rejected?.length) {
            rejected.resolve(data.rejected);
          }
        }
      },
    };
    watch({ stdin, stdout }, routes, async () => ({ close() {}, rpc }), key);
    try {
      await ready.promise;
      stdout.write(JSON.stringify([first, second]) + '\n');
      assert.deepEqual(await sent.promise, { receipt: second.receipt, state: 'queued' });
      assert.deepEqual(await rejected.promise, [first.receipt]);
    } finally {
      stdout.end();
    }
    const restored = new Routes(routes.home);
    try {
      assert.deepEqual(restored.recentRejections(), [first.receipt]);
      assert.equal(await deliver(restored, first, assert.fail, key), undefined);
      assert.deepEqual(adds, ['gleam-' + first.receipt, 'gleam-' + second.receipt]);
    } finally {
      restored.close();
    }
  },
);

void test('only an explicit pre-acceptance refusal unlocks a second dispatch', async (t) => {
  const { db, routes, thread } = fixture(t);
  const key = randomBytes(32);
  const event = phoneMessage(db, key, { thread });
  let writes = 0;
  const rpc = deliveryRPC(thread, () => {
    if (++writes === 1) {
      throw Error('Codex unavailable.', { cause: 'rpc-rejected' });
    }
  });
  await assert.rejects(deliver(routes, event, rpc, key), /unavailable/);
  assert.equal(routes.state(event.receipt), 'ready');
  const results = await Promise.allSettled([
    deliver(routes, event, rpc, key),
    deliver(routes, event, rpc, key),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(writes, 2);
  assert.equal(routes.state(event.receipt), 'queued');
  routes.record(event.receipt, 'started');
  routes.record(event.receipt, 'ready');
  assert.equal(routes.state(event.receipt), 'started');
});

const git = (cwd, ...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=Gleam',
      '-c',
      'user.email=test@example.org',
      ...args,
    ],
    { cwd },
  );

test('a phone turn tracks both checkouts without Electron and exports only scoped totals', async (t) => {
  const { db, item, routes, thread } = fixture(t);
  const tracker = new RepositoryTracker(routes.home);
  const key = randomBytes(32);
  const session = new ChatSession(key, async () => ({}));
  session.repositories = tracker;
  const roots = ['App', 'Docs'].map((name) => join(routes.home, name));
  for (const root of roots) {
    git(routes.home, 'init', '-q', '-b', 'main', root);
    git(root, 'commit', '--allow-empty', '-qm', 'Base');
  }
  tracker.bind(thread, roots);
  routes.register(item, thread);
  db.save(item, { note: 'Edit' }, true, 'one', reviewTarget(item, thread, 'one', key));
  const [event] = db.pending();
  const rpc = async (method) => {
    switch (method) {
      case 'thread/read':
        return { thread: { id: thread, status: parity.statuses.idle } };
      case 'thread/list':
        return { data: [{ id: thread }] };
      case 'thread/queue/list':
      case 'thread/turns/list':
        return { data: [] };
      case 'thread/queue/add': {
        session.receive(
          { method: 'turn/started', params: { threadId: thread, turn: { id: 'work' } } },
          assert.fail,
        );
        for (const root of roots) {
          writeFileSync(join(root, 'private'), 'one\ntwo\n');
          git(root, 'add', 'private');
          git(root, 'commit', '-qm', 'Updates');
          writeFileSync(join(root, 'private'), 'three\n');
        }
        session.receive(
          {
            method: 'turn/completed',
            params: { threadId: thread, turn: { id: 'work', status: 'completed' } },
          },
          assert.fail,
        );
        return {};
      }
      default:
        assert.fail(method);
    }
  };
  await deliver(routes, event, rpc, key, undefined, undefined, tracker);
  const result = await tracker.changes(thread);
  assert.deepEqual(
    result,
    ['App', 'Docs'].flatMap((label) => [
      { additions: 1, count: 1, deletions: 2, label, scope: 'working' },
      { additions: 2, count: 1, deletions: 0, label, scope: 'thread' },
    ]),
  );
  tracker.replace(new Map());
  await assert.rejects(tracker.changes(thread), /unavailable/);
});
