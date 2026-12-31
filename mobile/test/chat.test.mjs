import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chatChannel, proxyChat } from '../chat-channel.mjs';
import { ChatSession } from '../chat.mjs';

const thread = randomUUID(),
  key = randomBytes(32);
function seal(input) {
  const nonce = randomBytes(12);
  const box = createCipheriv('aes-256-gcm', key, nonce);
  box.setAAD(Buffer.from('gleam-chat-v1'));
  return Buffer.concat([
    nonce,
    box.update(JSON.stringify(input)),
    box.final(),
    box.getAuthTag(),
  ]).toString('base64');
}
function open(output) {
  const data = Buffer.from(output, 'base64');
  const box = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  box.setAAD(Buffer.from('gleam-page-v1'));
  box.setAuthTag(data.subarray(-16));
  return JSON.parse(Buffer.concat([box.update(data.subarray(12, -16)), box.final()]).toString());
}
const query = () => ({ id: randomUUID(), thread, time: Date.now() });
const call = async (method, params) => {
  if (method === 'thread/list') {
    return { data: [{ id: thread }] };
  }
  assert.equal(params.threadId, thread);
  if (method === 'thread/read') {
    return { thread: { id: thread, status: { type: 'active' } } };
  }
  if (method === 'thread/items/list') {
    return {
      data: [
        { item: { id: 'answer', text: '**Hello**', type: 'agentMessage' }, turnId: 'turn' },
        {
          item: {
            aggregatedOutput: 'hidden result',
            command: 'pnpm test',
            id: 'log',
            type: 'commandExecution',
          },
          turnId: 'turn',
        },
        { item: { id: 'hidden', text: 'hidden notes', type: 'reasoning' }, turnId: 'turn' },
        {
          item: { content: [{ text: 'Ski trip', type: 'text' }], id: 'user', type: 'userMessage' },
          turnId: 'turn',
        },
      ],
      nextCursor: 'older',
    };
  }
  assert.fail(method);
};
void test('live pages deliver only new text and resync on missed edits and reconnects', async () => {
  const session = new ChatSession(key, async () => ({}));
  const read = async () => open(await session.handle(seal({ ...query(), subscribe: true }), call));
  const wait = async (listen, target = thread) =>
    open(await session.handle(seal({ ...query(), listen, thread: target }), assert.fail));
  const send = (delta) =>
    session.receive({
      method: 'item/agentMessage/delta',
      params: { delta, itemId: 'answer', threadId: thread, turnId: 'turn' },
    });
  send('**Hello**');
  const page = await read();
  assert.ok(page.live);
  assert.equal((await wait(page.live, randomUUID())).append, undefined);
  assert.deepEqual(
    await session.updates.next(page.live, thread, randomBytes(32), session.streaming),
    {},
  );
  const waiting = wait(page.live);
  send(' some');
  send(' more');
  const event = await waiting;
  assert.equal(event.append, ' some more');
  assert.equal(event.item, 'answer');
  assert.equal(event.items, undefined);
  assert.equal((await wait(page.live)).append, undefined);
  send('!');
  const next = await wait(event.live);
  assert.equal(next.append, '!');
  send(' [View](/private/mockup.html)');
  assert.equal((await wait(next.live)).live, undefined);
  const pending = wait((await read()).live);
  session.disconnected();
  assert.equal((await pending).live, undefined);
});

void test('idle subscriptions renew without fetching a page, then expire or wake on a turn', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const session = new ChatSession(key, async () => ({}));
  const live = session.updates.subscribe(thread, key);
  const wait = () => session.updates.next(live, thread, key, session.streaming);
  const idle = wait();
  t.mock.timers.tick(6500);
  assert.deepEqual(await idle, { live, unchanged: true });
  const wake = wait();
  session.receive({ method: 'turn/started', params: { threadId: thread } });
  t.mock.timers.tick(100);
  assert.deepEqual(await wake, {});
  const expired = session.updates.subscribe(thread, key);
  t.mock.timers.tick(21_000);
  assert.deepEqual(await session.updates.next(expired, thread, key, session.streaming), {});
});

void test('directory watches see changes before and during a request', async () => {
  const session = new ChatSession(key, async () => ({}));
  const watch = async () =>
    open(
      await session.handle(
        seal({ ...query(), directory: 'before', thread: 'directory' }),
        assert.fail,
      ),
    );
  session.updates.published('before');
  const pending = watch();
  session.updates.published('after');
  assert.equal((await pending).directory, 'after');
  assert.equal((await watch()).directory, 'after');
});

void test('chat pages are private and scoped to the request, account and turn', async () => {
  const session = new ChatSession(key, async () => ({}));
  const input = query(),
    sealed = seal(input);
  const reply = await session.handle(sealed, call);
  assert(!reply.includes('Hello'));
  const page = open(reply);
  assert.equal(page.id, input.id);
  assert.deepEqual(
    page.items.map((i) => i.type),
    ['user', 'activity', 'assistant'],
  );
  assert.equal(page.turnId, 'turn');
  assert.equal(page.cursor, 'older');
  assert(!JSON.stringify(page).includes('hidden'));
  await assert.rejects(session.handle(sealed, call));
  await assert.rejects(session.handle(seal({ ...query(), time: 0 }), call));
  assert.equal(
    open(await session.handle(seal({ ...query(), version: page.version }), call)).unchanged,
    true,
  );
  assert(open(await session.handle(seal({ ...query(), thread: randomUUID() }), call)).error);
  assert(
    open(await session.handle(seal({ ...query(), action: 'stop', turnId: 'earlier' }), call)).error,
  );
});
void test('live deltas, exact approval, resolved requests and secret fields', async () => {
  const session = new ChatSession(key, async () => ({}));
  const answers = [];
  const prompt = {
    id: 4,
    method: 'item/commandExecution/requestApproval',
    params: { command: 'pnpm test', threadId: thread },
  };
  session.receive(prompt, (result) => answers.push(result));
  session.receive(
    {
      id: 6,
      method: 'item/tool/requestUserInput',
      params: {
        questions: [{ id: 'secret', isSecret: true, question: 'Password' }],
        threadId: thread,
      },
    },
    assert.fail,
  );
  session.receive({
    method: 'item/agentMessage/delta',
    params: { delta: '**Hello** there', itemId: 'answer', threadId: thread, turnId: 'turn' },
  });
  const run = async (data) => open(await session.handle(seal({ ...query(), ...data }), call));
  const page = await run();
  assert.equal(page.items.at(-1).text, '**Hello** there');
  assert.equal(page.requests.length, 1);
  const input = { action: 'respond', requestID: page.requests[0].id };
  assert((await run(input)).error);
  assert.equal((await run({ ...input, approve: true })).accepted, true);
  assert((await run({ ...input, approve: true })).error);
  assert.deepEqual(answers, [{ decision: 'accept' }]);
  session.receive(prompt, assert.fail);
  const next = (await run()).requests[0];
  session.receive({ method: 'serverRequest/resolved', params: { requestId: 4 } });
  assert((await run({ ...input, approve: true, requestID: next.id })).error);
});
void test('answers are sent to the owning desktop client only', async () => {
  const prompt = {
    id: 'desktop',
    kind: 'questions',
    questions: [{ id: 'choice', options: ['Friday'], text: 'Which day?' }],
    text: '',
    threadId: thread,
  };
  let response;
  const session = new ChatSession(key, async (data) => {
    if (!data.answer) {
      return { requests: [prompt] };
    }
    response = data.answer;
    return { ok: true };
  });
  const input = {
    action: 'respond',
    answers: { choice: 'Friday', other: 'skip' },
    requestID: prompt.id,
  };
  assert.equal(open(await session.handle(seal({ ...query(), ...input }), call)).accepted, true);
  assert.deepEqual(response, { answers: { choice: 'Friday' }, id: 'desktop' });
});
void test('the private channel passes only sealed pages and releases sockets', async (t) => {
  const home = mkdtempSync('/tmp/gleam-channel-');
  const previous = process.env.GLEAM_HOME;
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  process.env.GLEAM_HOME = join(home, '.gleam-mobile', 'void', 'a'.repeat(64));
  const session = new ChatSession(key, async () => ({}));
  const channel = chatChannel(async ({ chat, sealed }) =>
    channel.reply({ chat, sealed: await session.handle(sealed, call) }),
  );
  t.after(() => {
    channel.close();
    if (previousHome) {
      process.env.HOME = previousHome;
    } else {
      delete process.env.HOME;
    }
    if (previous) {
      process.env.GLEAM_HOME = previous;
    } else {
      delete process.env.GLEAM_HOME;
    }
    rmSync(home, { force: true, recursive: true });
  });
  const page = open(await proxyChat(seal(query())));
  assert.equal(page.items[0].text, 'Ski trip');
});

void test('dismissing an iPhone question returns empty answers even with a selection', async () => {
  const session = new ChatSession(key, async () => ({}));
  let response;
  session.receive(
    {
      id: 2,
      method: 'item/tool/requestUserInput',
      params: { questions: [{ id: 'choice', question: 'Where?' }], threadId: thread },
    },
    (value) => {
      response = value;
    },
  );
  const page = await session.read({ thread }, call);
  await session.read(
    {
      action: 'respond',
      answers: { choice: 'Here' },
      dismiss: true,
      requestID: page.requests[0].id,
      thread,
    },
    call,
  );
  assert.deepEqual(response, { answers: { choice: { answers: [] } } });
});

void test('async questions have a single card and are answered in the current turn', async () => {
  const session = new ChatSession(key, async () => ({}));
  const calls = [];
  const rpc = async (method, params) => {
    if (method === 'thread/items/list') {
      return {
        data: [
          {
            item: {
              id: 'question',
              questions: [{ options: ['Sunday'], title: 'Which day?' }],
              type: 'agentMessage',
            },
            turnId: 'live',
          },
        ],
      };
    }
    if (method === 'turn/steer') {
      calls.push(params);
      return {};
    }
    return call(method, params);
  };
  const page = await session.read({ thread }, rpc);
  assert.equal(page.items.length, 0);
  const [prompt] = page.requests;
  assert.equal(prompt.questions[0].text, 'Which day?');
  await session.read(
    {
      action: 'respond',
      answers: { [prompt.questions[0].id]: 'Sunday' },
      requestID: prompt.id,
      thread,
    },
    rpc,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].expectedTurnId, 'live');
  assert.match(calls[0].input[0].text, /Sunday/);
  const other = new ChatSession(key, async () => ({}));
  const result = await other.read(
    { action: 'respond', dismiss: true, requestID: prompt.id, thread },
    rpc,
  );
  assert.equal(result.accepted, true);
  const reopened = await other.read({ thread }, rpc);
  assert.deepEqual(reopened.requests, []);
  assert.equal(reopened.items[0].text, 'Which day?');
  assert.equal(calls.length, 1);
});

void test(
  'the Mac relay carries encrypted pages over its outbound WebSocket',
  { timeout: 5000 },
  async (t) => {
    const { once } = await import('node:events');
    const { WebSocketServer } = await import('ws');
    const { connectRelay } = await import('../websocket.mjs');
    const { Routes } = await import('../routes.mjs');
    const home = mkdtempSync(join(tmpdir(), 'gleam-socket-'));
    const original = process.env.CODEX_HOME;
    process.env.CODEX_HOME = home;
    const routes = new Routes(home);
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    t.after(() => {
      for (const socket of server.clients) {
        socket.terminate();
      }
      server.close();
      routes.close();
      if (original === undefined) {
        delete process.env.CODEX_HOME;
      } else {
        process.env.CODEX_HOME = original;
      }
      rmSync(home, { force: true, recursive: true });
    });
    await once(server, 'listening');
    const client = connectRelay(
      {
        keys: { key: key.toString('base64'), RELAY: 'fixture' },
        origin: 'http://127.0.0.1:' + server.address().port,
      },
      routes,
      async () => ({
        close() {},
        rpc: async (method, params) =>
          method === 'project/list' ? { data: [] } : call(method, params),
      }),
    );
    const [socket, request] = await once(server, 'connection');
    assert.equal(request.url, '/v1/relay');
    assert.equal(request.headers.authorization, 'Bearer fixture');
    const [directory] = await once(socket, 'message');
    assert(JSON.parse(directory).directory);
    assert(!directory.includes(thread));
    const input = query();
    socket.send(JSON.stringify({ chat: 'reply', sealed: seal(input) }) + '\n');
    const [response] = await once(socket, 'message');
    const page = JSON.parse(response);
    assert.equal(page.chat, 'reply');
    assert(!response.includes('Hello'));
    assert.equal(open(page.sealed).id, input.id);
    socket.close();
    await client;
  },
);

void test('an encrypted app conversation reads a live response through the CLI', async (t) => {
  const { Routes } = await import('../routes.mjs');
  const { exchange } = await import('../app-data.mjs');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const home = mkdtempSync('/tmp/gleam-cli-');
  const routes = new Routes(home);
  t.after(() => {
    routes.close();
    rmSync(home, { force: true, recursive: true });
  });
  const app = 'packing';
  routes.bind('b'.repeat(64), thread, app);
  const session = new ChatSession(key, async () => ({}));
  session.exchange = (input) => exchange(routes, input);
  const cli = promisify(execFile)(process.execPath, ['cli.mjs', 'data', app], {
    env: { ...process.env, CODEX_THREAD_ID: thread, GLEAM_RELAY_HOME: home, HOME: home },
    timeout: 5000,
  });
  const poll = async (reply) =>
    open(await session.handle(seal({ ...query(), action: 'data', app, reply }), call));
  let job;
  for (let i = 0; i < 100 && !job; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    job = (await poll()).job;
  }
  assert.ok(job);
  const data = { 'items.v1': [{ name: 'Gloves' }] };
  const version = 'c'.repeat(64);
  await poll({ id: job.id, value: JSON.stringify(data), version });
  assert.deepEqual(JSON.parse((await cli).stdout), { data, version });
});

void test('chat actions use the Mac workspace and revision, and never start a turn', async () => {
  const session = new ChatSession(key, async () => ({}));
  const branch = randomUUID();
  const requests = [];
  const rpc = async (method, p) => {
    if (method === 'thread/list') {
      return { data: [{ id: thread }] };
    }
    if (method === 'thread/read') {
      return {
        readState: { revision: 'v1' },
        thread: { cwd: '/trusted', id: thread, projectId: 'a', status: { type: 'idle' } },
      };
    }
    requests.push([method, p]);
    if (method === 'thread/fork') {
      return { thread: { id: branch } };
    }
    if (method === 'thread/readState/update') {
      return { readState: { revision: 'v2' } };
    }
  };
  const run = async (data) => open(await session.handle(seal({ ...query(), ...data }), rpc));
  assert.equal((await run({ action: 'branch', cwd: '/wrong' })).branchID, branch);
  assert.ok((await run({ action: 'mark', revision: 'stale', unread: true })).error);
  assert.ok((await run({ action: 'mark', revision: 'v1', unread: true })).accepted);
  assert.ok((await run({ action: 'rename', title: ' Snow ' })).accepted);
  assert.ok((await run({ action: 'archive' })).accepted);
  assert.deepEqual(requests, [
    ['thread/fork', { cwd: '/trusted', excludeTurns: true, threadId: thread }],
    ['thread/metadata/update', { projectId: 'a', threadId: branch }],
    [
      'thread/readState/update',
      { expectedRevision: 'v1', operation: { type: 'unread' }, threadId: thread },
    ],
    ['thread/name/set', { name: 'Snow', threadId: thread }],
    ['thread/archive', { threadId: thread }],
  ]);
});
void test('phone links only reuse a matching private Serve proxy and preserve the destination', async () => {
  const { servedURL } = await import('../phone-links.mjs');
  const web = {
    'dev.example.ts.net:9001': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4173' } } },
  };
  assert.equal(
    servedURL('http://localhost:4173/a?x=1#part', web),
    'https://dev.example.ts.net:9001/a?x=1#part',
  );
  assert.equal(servedURL('http://localhost:4174/', web), undefined);
  assert.equal(servedURL('http://example.com:4173/', web), undefined);
  const session = new ChatSession(key, async () => ({}));
  const queryPage = async (data) =>
    open(
      await session.handle(seal({ ...query(), ...data }), async (method, p) =>
        method === 'thread/items/list'
          ? {
              data: [
                {
                  item: {
                    id: 'x',
                    text: '[Review](</private/path/demo.html>)',
                    type: 'agentMessage',
                  },
                  turnId: 't',
                },
              ],
            }
          : call(method, p),
      ),
    );
  const item = (await queryPage({})).items[0];
  assert.match(item.text, /gleam-preview/);
  assert.ok(
    (await queryPage({ action: 'preview', preview: item.text.split('/').at(-1).slice(0, -1) }))
      .error,
  );
});

void test('phone previews transfer only linked files and never combine different revisions', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'gleam-preview-'));
  const previous = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = previous;
    }
    rmSync(home, { force: true, recursive: true });
  });
  const root = join(home, 'Library', 'Application Support', 'Gleam', 'reviews');
  mkdirSync(root, { recursive: true });
  const previousCodex = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(home, '.codex');
  t.after(() => {
    if (previousCodex === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodex;
    }
  });
  const nested = join(process.env.CODEX_HOME, 'visualizations', 'year', 'project');
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, 'mock.htm'), '<p>Choices</p>');
  symlinkSync(nested, join(root, 'escape'));
  const file = join(root, 'large.html');
  const content = '<p>' + '雪'.repeat(799_999) + '</p>';
  writeFileSync(file, content);
  writeFileSync(join(root, 'screen.png'), 'image');
  symlinkSync(file, join(root, 'alias.html'));
  const session = new ChatSession(key, async () => ({}));
  const request = async (args) =>
    open(
      await session.handle(
        seal({ ...query(), inlineImages: true, ...args }),
        async (method, params) =>
          method === 'thread/items/list'
            ? {
                data: [
                  {
                    item: {
                      id: 'answer',
                      text: `[Gallery](<${file}>) ![Inbox](<${root}/screen.png>) [Alias](<${root}/alias.html>)`,
                      type: 'agentMessage',
                    },
                    turnId: 'turn',
                  },
                ],
              }
            : call(method, params),
      ),
    );
  const [row] = (await request({})).items;
  assert.equal(row.images[0].label, 'Inbox');
  assert.ok(!row.text.includes(home));
  const [preview, alias] = [...row.text.matchAll(/open\/([a-f0-9]{64})/g)].map((match) => match[1]);
  const get = (args) => request({ action: 'preview', preview, ...args });
  const directory = [{ id: thread, unread: true }];
  session.shareReviews(directory, [
    {
      id: thread,
      mockups: [
        { label: 'Review', path: join(nested, 'mock.htm'), revision: 'original' },
        { label: 'Alias', path: join(root, 'escape', 'mock.htm'), revision: 'original' },
      ],
    },
  ]);
  assert.ok(!JSON.stringify(directory).includes(home));
  const [choice, escape] = directory[0].mockups;
  assert.equal(choice.label, 'Review');
  assert.equal((await get({ preview: choice.id })).html, '<p>Choices</p>');
  assert.ok((await get({ preview: escape.id })).error);
  assert.ok((await get({ preview: session.registerPreview('other', file) })).error);
  session.receive({
    method: 'item/agentMessage/delta',
    params: {
      delta:
        '[Older](~/.codex/visualizations/year/project/mock.htm#mockups) [Latest](' + file + ')',
      itemId: 'stream',
      threadId: thread,
      turnId: 'turn',
    },
  });
  const stream = (await request({})).items.at(-1);
  const handles = [...stream.text.matchAll(/open\/([a-f0-9]{64})/g)];
  assert.equal(handles.length, 2);
  assert.equal((await get({ preview: handles[0][1] })).html, '<p>Choices</p>');
  session.links.clear();
  assert.match((await get({})).error, /Update Gleam/);
  const first = await get({ previewOffset: 0 });
  const cached = await get({ previewOffset: 0, version: first.version });
  assert.equal(cached.unchanged, true);
  assert.equal(cached.chunk, undefined);
  const offset = Buffer.from(first.chunk, 'base64').length;
  const next = { previewOffset: offset, version: first.version };
  const second = await get(next);
  assert.equal(
    Buffer.concat([first, second].map((part) => Buffer.from(part.chunk, 'base64'))).toString(),
    content,
  );
  assert.ok((await get({ preview: alias, previewOffset: 0 })).error);
  assert.ok((await get({ preview: row.images[0].id, previewOffset: 0 })).picture);
  writeFileSync(file, 'Different');
  const updated = await get({ previewOffset: 0, version: first.version });
  assert.equal(Buffer.from(updated.chunk, 'base64').toString(), 'Different');
  assert.match((await get(next)).error, /changed/);
  writeFileSync(file, Buffer.alloc(8 * 1024 * 1024 + 1));
  assert.match((await get({ previewOffset: 0 })).error, /8 MB/);
  assert.equal((await get({ largeHTML: true, previewOffset: 0 })).total, 8 * 1024 * 1024 + 1);
});

void test('the relay hides blocker metadata on encrypted pages and clears it on resume', async () => {
  const { Blockers } = await import('../../codex/blockers.ts');
  const home = mkdtempSync(join(tmpdir(), 'gleam-blocker-relay-'));
  const path = join(home, 'blockers.sqlite');
  const desktop = new Blockers(path);
  const changes = [];
  const session = new ChatSession(key, async (payload) => {
    if (payload.blockerChanged) {
      assert.equal(payload.threadId, thread);
      changes.push(desktop.visible(payload.threadId).blocker);
    }
    return {};
  });
  session.blockers = new Blockers(path);
  const item = {
    id: 'answer',
    phase: 'final_answer',
    text: 'Please sign in.\n::blocked{reason="Sign in required."}',
    type: 'agentMessage',
  };
  session.receive(
    { method: 'item/completed', params: { item, threadId: thread, turnId: 'turn' } },
    assert.fail,
  );
  session.receive(
    {
      method: 'turn/completed',
      params: { threadId: thread, turn: { id: 'turn', items: [], status: 'completed' } },
    },
    assert.fail,
  );
  assert.equal(session.blockers.visible(thread).blocker, 'Sign in required.');
  const page = open(
    await session.handle(seal(query()), async (method, params) =>
      method === 'thread/items/list' ? { data: [{ item, turnId: 'turn' }] } : call(method, params),
    ),
  );
  assert.equal(page.items[0].text, 'Please sign in.');
  const dismiss = async (turnId) =>
    open(await session.handle(seal({ ...query(), action: 'dismissBlocker', turnId }), call));
  assert.ok((await dismiss('old')).error);
  assert.equal((await dismiss('turn')).accepted, true);
  assert.equal(desktop.visible(thread).blocker, undefined);
  desktop.reconcile(thread, { id: 'turn', items: [item], status: 'completed' });
  assert.equal(desktop.visible(thread).blocker, undefined);
  session.receive(
    { method: 'turn/started', params: { threadId: thread, turn: { id: 'next' } } },
    assert.fail,
  );
  assert.equal(session.blockers.snapshot().size, 0);
  assert.deepEqual(changes, ['Sign in required.', undefined, undefined]);
  rmSync(home, { force: true, recursive: true });
});

void test('paired Claude sessions page, stream and answer only current non-secret requests', async () => {
  const session = new ChatSession(key, assert.fail);
  const id = 'claude:' + randomUUID();
  const turnId = randomUUID();
  const source = {
    active: true,
    id,
    items: [
      { id: 'first', text: 'Earlier', turnId, type: 'user' },
      ...Array.from({ length: 37 }, (_, n) => ({
        id: String(n),
        text: 'Tool',
        turnId,
        type: 'activity',
      })),
      { id: 'user', receipt: 'b'.repeat(64), text: 'Test', turnId, type: 'user' },
      {
        id: 'edit',
        paths: ['/private/path/test.txt'],
        text: 'Edit file',
        turnId,
        type: 'activity',
      },
      { id: 'reply', text: 'Hi', turnId, type: 'assistant' },
    ],
    readState: { revision: 'v1' },
    requests: [
      { id: 'public', kind: 'questions', questions: [{ id: 'q', text: 'Ready?' }], threadId: id },
      { id: 'private', kind: 'questions', questions: [{ id: 'q', secret: true }], threadId: id },
    ],
    turnId,
  };
  const run = async (input, readOnly = false) =>
    open(
      await session.handle(seal({ ...query(), thread: id, ...input }), assert.fail, key, readOnly),
    );
  const actions = [];
  session.claude = async (method, params) => {
    assert.equal(params.threadId, id);
    if (method === 'list') {
      return { threads: [source] };
    }
    if (method === 'phoneRead') {
      return source;
    }
    actions.push([method, params]);
  };
  const page = await run({ subscribe: true });
  assert.equal(page.items.length, 40);
  assert.equal(page.items.at(-3).receipt, 'b'.repeat(64));
  assert.deepEqual(page.items.at(-2).paths, ['test.txt']);
  assert.deepEqual(
    page.requests.map((r) => r.id),
    ['public'],
  );
  const previous = await run({ cursor: page.cursor });
  assert.deepEqual(
    previous.items.map((row) => row.id),
    ['first'],
  );
  assert.deepEqual(previous.requests, []);
  const delta = { id: 'reply', text: 'Hi', threadId: id, turnId, type: 'delta' };
  session.receiveClaude(delta);
  session.receiveClaude({ ...delta, text: ' there' });
  assert.equal((await run({ listen: page.live })).append, ' there');
  const response = { action: 'respond', answers: { q: 'yes' }, requestID: 'public' };
  assert.ok((await run(response, true)).error);
  assert.ok((await run({ ...response, requestID: 'private' })).error);
  assert.ok((await run({ action: 'stop', turnId: randomUUID() })).error);
  assert.ok((await run({ action: 'mark', revision: 'stale', unread: false })).error);
  assert.ok((await run({ action: 'archive' })).error);
  assert.ok((await run(response)).accepted);
  assert.ok((await run({ action: 'stop', turnId })).accepted);
  assert.deepEqual(actions, [
    ['respond', { answers: { q: 'yes' }, id: 'public', threadId: id }],
    ['interrupt', { threadId: id, turnId }],
  ]);
  session.claude = async () => ({ threads: [] });
  assert.ok((await run({})).error);
  await assert.rejects(run({ thread: id + ':nested' }), /Expired/);
});

test('a paired draft survives restart, stale edits and delivery racing a save', async () => {
  const { PromptDrafts } = await import('../../codex/drafts.ts');
  const root = mkdtempSync(join(tmpdir(), 'draft-'));
  const path = join(root, 'prompts.sqlite');
  const desktop = new PromptDrafts(path);
  const session = new ChatSession(key, async () => ({}));
  session.prompts = new PromptDrafts(path);
  const phone = async (fields = {}, readOnly = false) =>
    open(
      await session.handle(
        seal({ ...query(), action: 'promptDraft', ...fields }),
        call,
        key,
        readOnly,
      ),
    );
  try {
    const draft = { base: '', revision: randomUUID(), text: '**Hello**' };
    desktop.sync(thread, draft);
    assert.equal((await phone()).promptDraft.text, draft.text);
    assert.ok((await phone({}, true)).error);
    const change = { base: draft.revision, revision: randomUUID(), text: 'Second' };
    assert.equal((await phone({ promptChange: change })).promptDraft.text, change.text);
    assert.equal(desktop.sync(thread).text, change.text);
    const clear = desktop.sync(thread, { base: change.revision, revision: randomUUID(), text: '' });
    assert.equal((await phone({ promptChange: change })).promptDraft.text, '');
    const late = { base: clear.revision, revision: randomUUID(), text: 'Already sent' };
    await phone({ consumeDraft: [late.revision] });
    assert.equal((await phone({ promptChange: late })).promptDraft.text, '');
    const newer = { base: clear.revision, revision: randomUUID(), text: 'New' };
    desktop.sync(thread, newer);
    assert.equal((await phone({ consumeDraft: [change.revision] })).promptDraft.text, newer.text);
    session.prompts.close();
    session.prompts = new PromptDrafts(path);
    assert.equal((await phone({ promptChange: draft })).promptDraft.text, newer.text);
    assert.equal(desktop.sync(randomUUID()).text, '');
  } finally {
    desktop.close();
    session.prompts.close();
    rmSync(root, { force: true, recursive: true });
  }
});

void test('grandchild approvals arrive at the root and are answered on the owning connection', async () => {
  const session = new ChatSession(key, async () => ({}));
  const answers = [];
  const child = randomUUID(),
    grandchild = randomUUID();
  for (const id of [1, 2]) {
    session.receive(
      {
        id,
        method: 'item/commandExecution/requestApproval',
        params: { command: 'pnpm test', threadId: grandchild },
      },
      (response) => answers.push([id, response]),
    );
  }
  for (const [id, parentThreadId] of [
    [grandchild, child],
    [child, thread],
  ]) {
    session.receive(
      { method: 'thread/started', params: { thread: { id, parentThreadId } } },
      assert.fail,
    );
  }
  const run = async (data) => open(await session.handle(seal({ ...query(), ...data }), call));
  const { requests } = await run({});
  assert.equal(requests.length, 2);
  assert.equal(requests[0].threadId, grandchild);
  session.receive({ method: 'serverRequest/resolved', params: { requestId: 1 } }, assert.fail);
  assert.equal((await run({})).requests.length, 1);
  const answer = { action: 'respond', approve: true, requestID: requests[1].id };
  assert((await run(answer)).accepted);
  assert((await run(answer)).error);
  assert.deepEqual(answers, [[2, { decision: 'accept' }]]);
  session.disconnected();
  assert.equal((await run({})).requests.length, 0);
});

void test('phone queue previews omit phone receipts, skill paths and history pages', async () => {
  const session = new ChatSession(key, async () => ({}));
  let reads = 0;
  const rpc = async (method, params) => {
    if (method !== 'thread/queue/list') {
      return call(method, params);
    }
    reads++;
    return {
      data: ['gleam-desktop-1', 'gleam-mobile'].map((id) => ({
        clientUserMessageId: id,
        id,
        input: [
          { text: 'Next', type: 'text' },
          { path: 'hidden', type: 'skill' },
        ],
      })),
    };
  };
  const read = async (options) => open(await session.handle(seal({ ...query(), ...options }), rpc));
  assert.deepEqual((await read({ showQueue: true })).sharedQueue, [
    { id: 'gleam-desktop-1', text: 'Next' },
  ]);
  assert.equal((await read({})).sharedQueue, undefined);
  assert.equal((await read({ cursor: 'older', showQueue: true })).sharedQueue, undefined);
  assert.equal(reads, 1);
});
