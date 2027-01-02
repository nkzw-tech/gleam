import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import parity from '../../agent/fixtures/status.json' with { type: 'json' };
import { Blockers } from '../../codex/blockers.ts';
import { lifecycleEvent, toThread } from '../../codex/protocol.ts';
import { ReviewIndex } from '../../codex/reviewIndex.ts';
import { chatChannel, proxyChat, relayOnline } from '../chat-channel.mjs';
import { ChatSession } from '../chat.mjs';
import { conversationDirectory } from '../messages.mjs';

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

void test('one encrypted listen carries ordered appends, preview rewrites and a final resync', async () => {
  const session = new ChatSession(key, async () => ({}));
  const send = (delta) =>
    session.receive({
      method: 'item/agentMessage/delta',
      params: { delta, itemId: 'answer', threadId: thread, turnId: 'turn' },
    });
  send('**Hello**');
  const initial = open(await session.handle(seal({ ...query(), subscribe: true }), call));
  const input = { ...query(), listen: initial.live, richMedia: true, stream: true };
  const frames = [];
  const parts = [' [Route](</private/route', '.html>)', ' in 白馬', ' 🎿'];
  send(parts.shift());
  const last = await session.handle(seal(input), assert.fail, key, true, (data) => {
    frames.push(open(data));
    if (parts.length) {
      send(parts.shift());
    } else {
      session.updates.signal(thread);
    }
    return true;
  });
  frames.push(open(last));
  assert.deepEqual(
    frames.map((f) => f.sequence),
    [0, 1, 2, 3, 4],
  );
  assert.ok(frames.every((f) => f.id === input.id && !f.items));
  assert.doesNotMatch(JSON.stringify(frames), /private/);
  assert.equal(frames[0].append, ' [Route]');
  const row = frames[1].replacement;
  assert.equal(row.text, '**Hello** [Route](gleam-preview://open/' + row.previews[0].id + ')');
  assert.equal(frames[2].append, ' in 白馬');
  assert.equal(frames[3].append, ' 🎿');
  assert.equal(frames[4].live, undefined);
  assert.equal(session.updates.tickets.size, 0);
});

void test('signals arriving during preview rendering survive the ticket handoff', async () => {
  const { updates } = new ChatSession(key, async () => ({}));
  const row = { id: 'answer', text: 'See ', turnId: 'turn' };
  const linked = { ...row, text: 'See [link](example.html)' };
  const streams = new Map([[thread, linked]]);
  const id = updates.subscribe(thread, key, row);
  updates.signal(thread, true);
  const first = await updates.next(id, thread, key, streams, async () => {
    await Promise.resolve();
    streams.set(thread, { ...linked, text: linked.text + '!' });
    updates.signal(thread, true);
  });
  assert.equal(first.append, '[link](example.html)');
  assert.equal(updates.tickets.get(first.live).dirty, true);
  const second = await updates.next(first.live, thread, key, streams, () => {});
  assert.equal(second.append, '!');
  updates.signal(thread, true);
  const done = await updates.next(second.live, thread, key, streams, async () => {
    await Promise.resolve();
    updates.signal(thread);
  });
  assert.deepEqual(done, {});
  assert.equal(updates.tickets.size, 0);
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
  assert.equal(await relayOnline(), true);
  assert.equal(await relayOnline('other'), false);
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
  const cli = promisify(execFile)(
    process.execPath,
    [join(import.meta.dirname, '../cli.mjs'), 'data', app],
    {
      env: { CODEX_THREAD_ID: thread, GLEAM_RELAY_HOME: home, HOME: home },
      timeout: 5000,
    },
  );
  const poll = async (reply) =>
    open(await session.handle(seal({ ...query(), action: 'data', app, reply }), call));
  const data = { 'items.v1': [{ name: 'Gloves' }] };
  const version = 'c'.repeat(64);
  const reply = async () => {
    const id = await t.waitFor(
      async () => {
        const { job } = await poll();
        assert.ok(job?.id, 'Waiting for the CLI data request');
        return job.id;
      },
      { interval: 20, timeout: 2000 },
    );
    await poll({ id, value: JSON.stringify(data), version });
  };
  const [{ stdout }] = await Promise.all([cli, reply()]);
  assert.deepEqual(JSON.parse(stdout), { data, version });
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
        thread: {
          cwd: '/trusted',
          id: thread,
          name: 'Plan',
          projectId: 'a',
          status: { type: 'idle' },
        },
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
  const fork = await run({ action: 'branch', cwd: '/wrong' });
  assert.equal(fork.branchID, branch);
  assert.equal(fork.branchTitle, 'Plan 1');
  assert.ok((await run({ action: 'mark', revision: 'stale', unread: true })).error);
  assert.ok((await run({ action: 'mark', revision: 'v1', unread: true })).accepted);
  assert.ok((await run({ action: 'rename', title: ' Snow ' })).accepted);
  assert.ok((await run({ action: 'archive' })).accepted);
  assert.deepEqual(requests, [
    ['thread/fork', { cwd: '/trusted', excludeTurns: true, threadId: thread }],
    ['thread/metadata/update', { projectId: 'a', threadId: branch }],
    ['thread/name/set', { name: 'Plan 1', threadId: branch }],
    [
      'thread/readState/update',
      { expectedRevision: 'v1', operation: { type: 'unread' }, threadId: thread },
    ],
    ['thread/name/set', { name: 'Snow', threadId: thread }],
    ['thread/archive', { threadId: thread }],
  ]);
});
void test('Claude forks use the project title and remain accessible if renaming fails', async () => {
  const session = new ChatSession();
  const source = { id: 'claude:' + randomUUID(), title: 'Design' };
  const branch = 'claude:' + randomUUID();
  const calls = [];
  session.branchTitle = () => 'Design 2';
  session.claude = async (method, params) => {
    calls.push([method, params]);
    if (method === 'branch') {
      return { id: branch };
    }
    throw Error('Rename unavailable');
  };
  assert.deepEqual(await session.manageClaude({ action: 'branch' }, source), { branchID: branch });
  assert.deepEqual(calls, [
    ['branch', { lastTurnId: undefined, threadId: source.id }],
    ['rename', { threadId: branch, title: 'Design 2' }],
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
  for (const name of ['GLEAM_HOME', 'GLEAM_CLI_HOME', 'GLEAM_RELAY_HOME', 'GLEAM_REMOTE']) {
    const saved = process.env[name];
    if (name === 'GLEAM_REMOTE') {
      delete process.env[name];
    } else {
      process.env[name] = home;
    }
    t.after(() => {
      if (saved === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = saved;
      }
    });
  }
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
  const content =
    '<meta name="gleam-presentation" content="inline"><meta name="gleam-height" content="180"><title>Latency</title><p>' +
    '雪'.repeat(799_999) +
    '</p>';
  writeFileSync(file, content);
  writeFileSync(join(root, 'screen.png'), 'image');
  writeFileSync(join(root, 'demo.mp4'), 'movie');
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
                      text: `[Gallery](<${file}>) ![Inbox](<${root}/screen.png>) [Alias](<${root}/alias.html>) [Clip](<${root}/demo.mp4>)`,
                      type: 'agentMessage',
                    },
                    turnId: 'turn',
                  },
                ],
              }
            : call(method, params),
      ),
    );
  const [row] = (await request({ richMedia: true })).items;
  assert.equal(row.images[0].label, 'Inbox');
  assert.equal(row.previews[0].presentation, 'inline');
  assert.equal(row.previews[0].height, 180);
  assert.match(row.previews[0].searchText, /^Latency/);
  assert.equal(row.previews[1].searchText, undefined);
  assert.equal(row.previews[1].presentation, undefined);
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
  const video = row.previews.find((entry) => entry.kind === 'video');
  const movie = await get({ preview: video.id, previewOffset: 0 });
  assert.equal(movie.video, 'mp4');
  assert.equal(Buffer.from(movie.chunk, 'base64').toString(), 'movie');
  const choices = (version, fields = {}) =>
    get({ action: 'reviewChoices', previewOffset: 0, version, ...fields });
  assert.ok((await choices(first.version)).error);
  writeFileSync(file, '<meta name="nkzw-mockup-server">');
  const revision = (await get({ previewOffset: 0 })).version;
  const install = { action: 'addApp', preview, version: revision };
  assert.ok((await request({ ...install, version: first.version })).error);
  assert.ok((await request({ ...install, preview: alias })).error);
  assert.ok(open(await session.handle(seal({ ...query(), ...install }), call, key, true)).error);
  const { installedApp } = await request(install);
  const { pack } = await import('../cli.mjs');
  const { args, sourceThread } = await pack(file, { thread });
  assert.equal(sourceThread, thread);
  assert.equal(args.id, installedApp.id);
  assert.equal(args.kind, 'web');
  assert.deepEqual(JSON.parse(Buffer.from(args.files['gleam.json'], 'base64').toString()), {
    source: { id: preview, version: revision },
  });
  assert.ok(!JSON.stringify(args).includes(thread));
  assert.equal((await request(install)).installedApp.revision, installedApp.revision);
  assert.equal(installedApp.id, 'chat-' + preview.slice(0, 24));
  const { Routes } = await import('../routes.mjs');
  const routes = new Routes(home);
  try {
    assert.equal(routes.sourceApp(thread, installedApp.revision), installedApp.id);
  } finally {
    routes.close();
  }
  const initial = await choices(revision);
  const choiceBody = JSON.stringify({ decisions: [], records: {}, review: 'Demo', schema: 1 });
  const saved = await choices(revision, { choiceBase: initial.version, choiceBody });
  assert.notEqual(saved.version, initial.version);
  assert.equal((await choices(revision)).choices, choiceBody);
  assert.ok(
    (await choices(revision, { choiceBase: initial.version, choiceBody: choiceBody + ' ' })).error,
  );
  writeFileSync(file, 'Different');
  assert.ok((await choices(revision)).error);
  const updated = await get({ previewOffset: 0, version: first.version });
  assert.equal(Buffer.from(updated.chunk, 'base64').toString(), 'Different');
  assert.match((await get(next)).error, /changed/);
  writeFileSync(file, Buffer.alloc(8 * 1024 * 1024 + 1));
  assert.match((await get({ previewOffset: 0 })).error, /8 MB/);
  assert.equal((await get({ largeHTML: true, previewOffset: 0 })).total, 8 * 1024 * 1024 + 1);
});

void test('the relay hides blocker metadata on encrypted pages and clears it on resume', async () => {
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
    contentItems: [
      { text: JSON.stringify({ kind: 'blocked', reason: 'Sign in required.' }), type: 'inputText' },
    ],
    id: 'answer',
    success: true,
    tool: 'gleam_blocked',
    type: 'dynamicToolCall',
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
  assert.equal(page.items[0].text, 'Waiting for input');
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
    if (method === 'inspect') {
      assert.deepEqual(params, { itemId: 'command', threadId: id, turnId });
      return { output: 'Expected one row' };
    }
    actions.push([method, params]);
  };
  const page = await run({ subscribe: true });
  assert.equal(page.protocolVersion, parity.protocolVersion);
  assert.deepEqual(page.capabilities, parity.capabilities.claude);
  const inspect = { action: 'inspect', item: 'command', turnId };
  assert.deepEqual((await run(inspect)).inspection, { output: 'Expected one row' });
  assert.ok((await run(inspect, true)).error);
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
  const legacyHost = session.claude;
  session.claude = async (method, params) => {
    if (method === 'phoneRead') {
      assert.equal(params.paged, true);
      return params.cursor
        ? { ...source, items: source.items.slice(0, 1), nextCursor: null }
        : { ...source, items: source.items.slice(1), nextCursor: source.items[1].id };
    }
    return legacyHost(method, params);
  };
  const recent = await run({});
  assert.equal(recent.cursor, page.cursor);
  const earlier = await run({ cursor: recent.cursor });
  assert.deepEqual(earlier.items, previous.items);
  assert.equal(earlier.cursor, undefined);
  session.claude = legacyHost;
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
  assert.ok((await run(inspect)).error);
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

void test('steering claims only the requested queued message and targets the observed turn', async () => {
  const session = new ChatSession(key, async () => ({}));
  const receipt = 'a'.repeat(64);
  const clientUserMessageId = 'gleam-' + receipt;
  const input = [{ text: 'Original message', type: 'text' }];
  const started = [];
  session.started = (id) => started.push(id);
  const effects = [];
  let deleted = false;
  let failure;
  const rpc = async (method, params) => {
    if (method === 'thread/queue/list') {
      return params.cursor
        ? { data: [{ clientUserMessageId, id: 'selected', input }] }
        : { data: [{ clientUserMessageId: 'different' }], nextCursor: 'next' };
    }
    if (method === 'thread/queue/delete') {
      assert.deepEqual(params, { queuedSubmissionId: 'selected', threadId: thread });
      effects.push('delete');
      return { deleted };
    }
    if (method === 'turn/steer' || method === 'thread/queue/add') {
      effects.push([method, params]);
      if (failure && method === 'turn/steer') {
        throw failure;
      }
      return {};
    }
    return call(method, params);
  };
  const steer = async (overrides = {}) =>
    open(
      await session.handle(
        seal({
          ...query(),
          action: 'steer',
          receipt,
          text: 'ignored',
          turnId: 'turn',
          ...overrides,
        }),
        rpc,
      ),
    );
  for (const invalid of [{ turnId: 'old' }, { receipt: 'b'.repeat(64) }, { receipt: '' }]) {
    assert.ok((await steer(invalid)).error);
  }
  assert.deepEqual(effects, []);
  assert.ok((await steer()).error);
  assert.deepEqual(effects.splice(0), ['delete']);
  deleted = true;
  const message = { clientUserMessageId, input, threadId: thread };
  const steerCall = ['turn/steer', { ...message, expectedTurnId: 'turn' }];
  failure = Error('Turn ended', { cause: 'rpc-rejected' });
  assert.ok((await steer()).error);
  assert.deepEqual(effects.splice(0), ['delete', steerCall, ['thread/queue/add', message]]);
  failure = Error('Disconnected');
  assert.ok((await steer()).error);
  assert.deepEqual(effects.splice(0), ['delete', steerCall]);
  assert.deepEqual(started, []);
  failure = undefined;
  assert.ok((await steer()).accepted);
  assert.deepEqual(effects, ['delete', steerCall]);
  assert.deepEqual(started, [receipt]);
});

void test('only writable devices can move listed chats or reorder projects', async () => {
  const drops = [];
  const session = new ChatSession(key, async ({ drop }) => {
    drops.push(drop);
    return { ok: true };
  });
  const projectID = randomUUID();
  const before = randomUUID();
  const send = async (input, readOnly = false) =>
    open(await session.handle(seal({ ...query(), ...input }), call, key, readOnly));
  const move = { action: 'move', projectID };
  const reorder = { action: 'reorder', before, projectID, thread: 'directory' };
  for (const action of [move, reorder]) {
    assert.ok((await send(action, true)).error);
    assert.ok((await send({ ...action, projectID: 'invalid' })).error);
  }
  assert.ok((await send({ ...move, thread: randomUUID() })).error);
  assert.ok((await send({ ...reorder, before: projectID })).error);
  assert.deepEqual(drops, []);
  assert.ok((await send(move)).accepted);
  assert.ok((await send(reorder)).accepted);
  assert.deepEqual(drops, [
    { id: thread, project: projectID, type: 'thread' },
    { before, id: projectID, type: 'project' },
  ]);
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
  const reply = async () =>
    open(
      await session.handle(seal({ ...query(), ...answer }), async (method, params) => {
        if (method !== 'thread/list') {
          throw Error('History unavailable');
        }
        return call(method, params);
      }),
    );
  assert((await reply()).accepted);
  assert((await reply()).error);
  assert.deepEqual(answers, [[2, { decision: 'accept' }]]);
  session.disconnected();
  assert.equal((await run({})).requests.length, 0);
});

void test('phone queue previews omit phone receipts, skill paths and history pages', async () => {
  const session = new ChatSession(key, async () => ({}));
  let reads = 0;
  const rpc = async (method, params) => {
    if (method === 'thread/items/list' && reads) {
      return {
        data: [
          {
            item: {
              clientId: 'gleam-desktop-1',
              content: [{ text: 'Next', type: 'text' }],
              id: 'accepted',
              type: 'userMessage',
            },
            turnId: 'next',
          },
        ],
      };
    }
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
  const accepted = await read({ showQueue: true });
  assert.deepEqual(accepted.sharedQueue, []);
  assert.equal(accepted.items[0].text, 'Next');
  assert.equal(accepted.items[0].clientId, undefined);
});

void test(
  'phone turns register reviews with Electron closed and remove the dot on submit',
  { timeout: 5000 },
  async (t) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'gleam-review-relay-')));
    const previous = process.env.HOME;
    process.env.HOME = home;
    const root = join(home, 'Library', 'Application Support', 'Gleam', 'reviews');
    mkdirSync(root, { recursive: true });
    const path = join(root, 'choice.html');
    writeFileSync(path, '<!-- nkzw-mockup-server -->');
    const session = new ChatSession(key, async () => ({}));
    const discovered = Promise.withResolvers();
    const index = new ReviewIndex(join(home, 'reviews.sqlite'), [root], (id) =>
      discovered.resolve(id),
    );
    session.reviews = index;
    t.after(() => {
      index.close();
      if (previous === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = previous;
      }
      rmSync(home, { force: true, recursive: true });
    });
    session.receive(
      {
        method: 'item/completed',
        params: {
          item: { id: 'answer', text: '[Review](<' + path + '>)', type: 'agentMessage' },
          threadId: thread,
        },
      },
      () => {},
    );
    assert.equal(await discovered.promise, thread);
    const directory = [{ id: thread, unread: true }];
    session.shareReviews(directory);
    assert.equal(directory[0].mockups[0].label, 'Review');
    assert.ok(!JSON.stringify(directory).includes(home));
    const preview = directory[0].mockups[0].id;
    session.links.clear();
    const request = async (args) =>
      open(await session.handle(seal({ ...query(), preview, previewOffset: 0, ...args }), call));
    const readOnly = async (action) =>
      open(
        await session.handle(
          seal({ ...query(), action, preview, previewOffset: 0 }),
          call,
          key,
          true,
        ),
      );
    assert.ok((await readOnly('preview')).version);
    assert.ok((await readOnly('reviewChoices')).error);
    assert.ok((await readOnly('addApp')).error);
    const { version } = await request({ action: 'preview' });
    assert.ok(version);
    const state = await request({ action: 'reviewChoices', version });
    const choiceBody = JSON.stringify({
      decisions: [{ status: 'chosen' }],
      records: {},
      review: 'A',
      schema: 1,
    });
    const saved = await request({
      action: 'reviewChoices',
      choiceBase: state.version,
      choiceBody,
      version,
    });
    assert.ok(saved.version);
    const after = [{ id: thread, unread: true }];
    session.shareReviews(after, [
      { id: thread, mockups: [{ label: 'Stale', path, revision: 'old' }] },
    ]);
    assert.deepEqual(after, [{ id: thread, unread: true }]);
  },
);

void test('the paired inspector fetches a saved command on tap and keeps live activity in the correct turn', async () => {
  const session = new ChatSession(key, async () => ({}));
  const turnId = 'turn';
  const command = {
    aggregatedOutput: 'FAIL queue.ts\nExpected 1, received 2\nextra output',
    command: 'vp test',
    exitCode: 1,
    id: 'cmd',
    status: 'failed',
    type: 'commandExecution',
  };
  const frame = { id: 'frame', type: 'contextCompaction' };
  let reads = 0;
  const rpc = async (m, p) => {
    if (m === 'thread/items/list') {
      return { data: [frame, command].map((item) => ({ item, turnId })) };
    }
    if (m === 'thread/items/read') {
      reads++;
      assert.deepEqual(p.itemIds, ['cmd']);
      return { data: [{ item: command, turnId }] };
    }
    return call(m, p);
  };
  const get = async (extra = {}) => open(await session.handle(seal({ ...query(), ...extra }), rpc));
  const send = (method, params) =>
    session.receive({ method, params: { ...params, threadId: thread, turnId } }, () => {});
  send('turn/started', { turn: { id: turnId } });
  send('item/started', { item: frame });
  const active = await get();
  assert.equal(active.items.at(-1).status, 'inProgress');
  assert.equal(active.items[0].failure, 'FAIL queue.ts · Expected 1, received 2');
  assert(!JSON.stringify(active).includes('extra output'));
  assert.equal(reads, 0);
  send('item/completed', { item: frame });
  const finished = await get();
  assert.equal(finished.items.at(-1).text, 'Context compacted');
  assert.notEqual(finished.items.at(-1).status, 'inProgress');
  const detail = await get({ action: 'inspect', item: 'cmd', turnId });
  assert.match(detail.inspection.output, /extra output/);
  assert.equal(reads, 1);
  send('account/rateLimits/updated', {
    rateLimits: { primary: { resetsAt: 1_900_000_000, usedPercent: 100, windowDurationMins: 300 } },
  });
  send('turn/completed', {
    turn: { error: { codexErrorInfo: 'usageLimitExceeded', message: 'limit' }, id: turnId },
  });
  const limit = await get();
  assert.equal(limit.insight.problem, 'limit');
  assert.equal(limit.limits.primary.remaining, 0);
  assert.equal(limit.limits.primary.reset, 1_900_000_000_000);
});

void test('a fresh relay restores a viewed image in place and the latest turn’s limits', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'gleam-view-'));
  const cover = join(folder, 'cover.png');
  const image =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  writeFileSync(cover, image, 'base64');
  const view = { id: 'view', path: cover, type: 'imageView' };
  const command = { command: 'cat cover.css', id: 'read', type: 'commandExecution' };
  const turnId = 'turn';
  let summaries = 0;
  const rpc = async (m, p) => {
    if (m === 'thread/read') {
      return { thread: { cwd: folder, id: thread, status: { type: 'idle' } } };
    }
    if (m === 'thread/items/list') {
      return { data: [command, view].map((item) => ({ item, turnId })) };
    }
    if (m === 'thread/turns/list') {
      summaries++;
      assert.equal(p.itemsView, 'summary');
      return {
        data: [
          {
            error: { codexErrorInfo: 'usageLimitExceeded', message: 'The limit is reached' },
            id: turnId,
          },
        ],
      };
    }
    if (m === 'account/rateLimits/read') {
      return { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300 } } };
    }
    if (m === 'thread/items/read') {
      assert.deepEqual(p.itemIds, ['view']);
      return { data: [{ item: view, turnId }] };
    }
    return call(m, p);
  };
  try {
    const request = async (session, extra = {}) =>
      open(
        await session.handle(
          seal({ ...query(), inlineImages: true, showActivity: true, ...extra }),
          rpc,
        ),
      );
    const session = new ChatSession(key, async () => ({}));
    const history = await request(session);
    assert.deepEqual(
      history.items.map((i) => i.id),
      ['view', 'read'],
    );
    assert(!JSON.stringify(history).includes(folder));
    assert(!JSON.stringify(history).includes(image));
    assert.equal(history.insight.problem, 'limit');
    assert.equal(history.limits.primary.remaining, 0);
    await request(session);
    assert.equal(summaries, 1);
    const photo = await request(new ChatSession(key, async () => ({})), {
      action: 'preview',
      preview: history.items[0].images[0].id,
      previewOffset: 0,
    });
    assert.equal(photo.chunk, image);
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
});

void test('the phone receives Markdown from a scheduled notification without the envelope', async () => {
  const session = new ChatSession(key, async () => ({}));
  const body =
    'Update Vite+ (`brew upgrade vp`). [Security advisory](https://github.com/advisories/GHSA-wjh6-3hx9-jchm)';
  const text =
    '<heartbeat>\n  <automation_id>daily-security-audit</automation_id>\n  <decision>NOTIFY</decision>\n  <message>' +
    body +
    '</message>\n</heartbeat>';
  const history = await session.handle(
    seal({ ...query(), inlineImages: true, richMedia: true }),
    async (m, p) => {
      if (m === 'thread/items/list') {
        return {
          data: [
            {
              item: { id: 'note', phase: 'final_answer', text, type: 'agentMessage' },
              turnId: 'daily',
            },
          ],
        };
      }
      return call(m, p);
    },
  );
  const result = open(history);
  assert.equal(result.items[0].text, body);
  assert(!JSON.stringify(result).includes('daily-security-audit'));
});

void test('silent scheduled checks leave no phone row while streaming or in history', async () => {
  const session = new ChatSession(key, async () => ({}));
  const text = `<heartbeat>
  <automation_id>daily-security-audit</automation_id>
  <decision>DONT_NOTIFY</decision>
  <message>No new actionable findings or material changes to previously reported issues.</message>
</heartbeat>`;
  const item = { id: 'silent', phase: 'final_answer', text, type: 'agentMessage' };
  const page = async (history) => {
    const reply = open(
      await session.handle(seal(query()), async (method, params) => {
        const result = await call(method, params);
        if (history && method === 'thread/items/list') {
          result.data.unshift({ item: history, turnId: 'turn' });
        }
        return result;
      }),
    );
    assert.deepEqual(
      reply.items.map((row) => row.id),
      ['user', 'log', 'answer'],
    );
    assert(!JSON.stringify(reply).includes('daily-security-audit'));
  };
  let prefix = '';
  for (const delta of [text.slice(0, 8), text.slice(8, -15), text.slice(-15)]) {
    prefix += delta;
    session.receive({
      method: 'item/agentMessage/delta',
      params: { delta, itemId: item.id, threadId: thread, turnId: 'turn' },
    });
    await page();
    await page({ ...item, text: prefix });
  }
  session.receive({ method: 'item/completed', params: { item, threadId: thread, turnId: 'turn' } });
  await page(item);
  // A reconnect may deliver only the tail of a response after history has caught up.
  session.receive({
    method: 'item/agentMessage/delta',
    params: { delta: text.slice(-15), itemId: item.id, threadId: thread, turnId: 'turn' },
  });
  await page({ ...item, status: 'completed' });
});

void test('side questions survive pagination, stale replies and temporary history failures', async () => {
  for (const count of [39, 40, 80]) {
    const session = new ChatSession(key, async () => ({}));
    const items = [
      ...Array.from({ length: count }, (_, i) => ({
        command: 'ls',
        id: String(i),
        type: 'commandExecution',
      })),
      { id: 'ask', questions: [{ options: ['Yes'], title: 'Proceed?' }], type: 'agentMessage' },
    ];
    let reads = 0,
      steers = 0,
      offline = count >= 40;
    const rpc = async (method, params) => {
      if (method === 'thread/items/list') {
        const offset = Number(params.cursor ?? 0);
        if (offset && offline) {
          throw Error('History unavailable');
        }
        reads++;
        const end = offset + params.limit;
        return {
          data: items.slice(offset, end).map((item) => ({ item, turnId: 'live' })),
          nextCursor: end < items.length ? String(end) : null,
        };
      }
      if (method === 'turn/steer') {
        steers++;
        return {};
      }
      return call(method, params);
    };
    if (offline) {
      assert.equal((await session.read({ thread }, rpc)).requests.length, 0);
      offline = false;
    }
    const [request] = (await session.read({ thread }, rpc)).requests;
    assert.equal(request.questions[0].text, 'Proceed?');
    const before = reads;
    assert.equal((await session.read({ thread }, rpc)).requests.length, 1);
    assert.equal(reads, before + 1);
    if (count >= 40) {
      const older = await session.read({ cursor: String(count), thread }, rpc);
      assert.equal(older.requests.length, 0);
      assert.equal(older.items.length, 0);
    }
    const reply = {
      action: 'respond',
      answers: { [request.questions[0].id]: 'Yes' },
      requestID: request.id,
      thread,
    };
    items.unshift({ content: [], id: 'new', type: 'userMessage' });
    await assert.rejects(session.read(reply, rpc));
    assert.equal(steers, 0);
    items.shift();
    const replies = await Promise.allSettled([session.read(reply, rpc), session.read(reply, rpc)]);
    assert.equal(replies.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(steers, 1);
    assert.equal((await session.read({ thread }, rpc)).requests.length, 0);
  }
});

void test('external sidebar changes wake the directory and a revert drops stale phone state', () => {
  const session = new ChatSession(key, async () => ({}));
  session.blockers = new Blockers();
  let updates = 0;
  session.changed = () => updates++;
  for (const method of ['project/changed', 'thread/project/updated', 'thread/unarchived']) {
    session.receive({ method, params: { projectId: null, threadId: thread } }, assert.fail);
  }
  assert.equal(updates, 3);
  for (const method of ['thread/reverted', 'thread/archived', 'thread/deleted']) {
    const ticket = session.updates.subscribe(thread, key);
    const other = session.updates.subscribe(randomUUID(), key);
    session.receive({
      method: 'item/agentMessage/delta',
      params: { delta: 'Old', itemId: 'old', threadId: thread, turnId: 'turn' },
    });
    session.questionHeads.set(thread, { head: 'old', turnId: 'turn' });
    session.activity.receive('turn/started', { threadId: thread, turnId: 'turn' });
    session.blockers.reconcile(thread, { id: 'turn', items: [], status: 'failed' });
    assert(session.activity.get(thread));
    assert(session.blockers.get(thread));
    session.receive({ method, params: { threadId: thread } }, assert.fail);
    assert.equal(session.activity.get(thread), undefined);
    assert.equal(!!session.blockers.get(thread), method === 'thread/archived');
    assert(!session.updates.tickets.has(ticket));
    assert(session.updates.tickets.has(other));
    assert.equal(session.streaming.get(thread), undefined);
    assert(!session.questionHeads.has(thread));
  }
  assert.equal(updates, 6);
});

void test('desktop and phone share provider status on list, live changes and encrypted pages', async () => {
  const session = new ChatSession(key, async () => ({}));
  const routes = {
    appChats: () => ({}),
    chats: () => ({}),
    fastModels: () => new Map(),
    origins: () => ({}),
    recentStarts: () => [],
  };
  const t = {
    cwd: '/tmp',
    id: thread,
    projectId: randomUUID(),
    status: { type: 'active' },
    updatedAt: 1,
  };
  const rpc = async (method, params) => {
    if (method === 'project/list') {
      return { data: [] };
    }
    if (method === 'thread/list') {
      return { data: [t] };
    }
    if (method === 'thread/read') {
      return { thread: t };
    }
    return call(method, params);
  };
  const read = async (extra = {}) =>
    open(await session.handle(seal({ ...query(), ...extra }), rpc));
  for (const [status, expected] of [
    [parity.statuses.waitingApproval, 'approval'],
    [parity.statuses.waitingInput, 'input'],
    [parity.statuses.active, undefined],
    [{ activeFlags: ['unknown'], type: 'active' }, undefined],
  ]) {
    t.status = status;
    const directory = await conversationDirectory(rpc, routes);
    assert.equal(directory.protocolVersion, parity.protocolVersion);
    assert.deepEqual(directory.capabilities, parity.capabilities);
    const listed = directory.threads[0];
    assert.equal(listed.waitingFor, expected);
    assert.equal(listed.waiting, expected ? true : undefined);
    assert.equal(toThread(t).waiting, expected);
    const method = 'thread/status/changed';
    const params = { status: t.status, threadId: thread };
    assert.equal(lifecycleEvent(method, params).waiting, expected);
    const ticket = session.updates.subscribe(thread, key);
    session.receive({ method, params }, assert.fail);
    assert(!session.updates.tickets.has(ticket));
    const page = await read();
    assert.equal(page.waitingFor, expected);
    assert.equal(page.protocolVersion, parity.protocolVersion);
    assert.deepEqual(page.capabilities, parity.capabilities.codex);
    assert.deepEqual(page.capabilities, directory.capabilities.codex);
    assert.equal((await read({ cursor: 'older' })).waitingFor, undefined);
  }
  t.status = parity.statuses.waitingApproval;
  session.receive(
    {
      id: 9,
      method: 'item/commandExecution/requestApproval',
      params: { command: 'pwd', threadId: thread },
    },
    assert.fail,
  );
  const actionable = await read();
  assert.equal(actionable.requests.length, 1);
  assert.equal(actionable.waitingFor, undefined);
  t.status = { activeFlags: ['waitingOnApproval'], type: 'idle' };
  assert.equal(toThread(t).waiting, undefined);
  assert.equal((await read()).active, false);
});

const widgetControls = (page) => JSON.parse(page.widget).tile.controls;

void test('chat widgets survive relay restarts, reordered controls and replayed offline edits', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'gleam-widget-')));
  const previous = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (previous) {
      process.env.HOME = previous;
    } else {
      delete process.env.HOME;
    }
    rmSync(home, { force: true, recursive: true });
  });
  const reviews = join(home, 'Library', 'Application Support', 'Gleam', 'reviews');
  mkdirSync(reviews, { recursive: true });
  const path = join(reviews, 'packing.widget.json');
  const socks = { key: 'socks', kind: 'counter', label: 'Socks', value: 2 };
  const gloves = { key: 'gloves', kind: 'check', label: 'Gloves', value: 0 };
  function publish(controls) {
    writeFileSync(
      path,
      JSON.stringify({ schema: 1, tile: { controls, title: 'Packing', type: 'list' } }),
    );
  }
  publish([socks, gloves]);
  const session = new ChatSession(key, assert.fail);
  const row = { text: `[Packing](<${path}>)` };
  const legacy = { ...row };
  session.renderLinks(legacy, thread, {});
  assert.deepEqual(legacy, row);
  session.renderLinks(row, thread, { widgetCards: true });
  assert.equal(row.previews[0].kind, 'widget');
  const preview = row.previews[0].id;
  const get = async (s, params = {}) =>
    open(await s.handle(seal({ ...query(), action: 'widget', preview, ...params }), call));
  assert.deepEqual(widgetControls(await get(session)), [socks, gloves]);
  const restarted = new ChatSession(key, assert.fail);
  const edits = [socks, gloves].map(({ key, kind }) => ({ id: randomUUID(), key, kind, value: 1 }));
  publish([gloves, socks]);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(
      widgetControls(await get(restarted, { widgetEdits: edits })).map((c) => c.value),
      [1, 3],
    );
  }
  assert.ok((await get(restarted, { thread: randomUUID() })).error);
  publish([socks]);
  assert.equal(
    (await get(restarted, { widgetEdits: [{ ...edits[1], id: randomUUID() }] })).skipped,
    1,
  );
  assert.ok(
    (await get(restarted, { widgetEdits: [{ ...edits[0], id: randomUUID(), value: 8 }] })).error,
  );
  assert.equal(widgetControls(await get(restarted))[0].value, 3);
  const other = join(reviews, 'alias.widget.json');
  symlinkSync(path, other);
  const alias = session.registerPreview(thread, other);
  assert.ok((await get(session, { preview: alias })).error);
  const malicious = { text: '[File](</tmp/any.widget.json>)' };
  session.renderLinks(malicious, thread, { widgetCards: true });
  assert.equal(malicious.previews, undefined);
});

void test(
  'only a completed phone implementation clears all implemented desktop reviews',
  { timeout: 5000 },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'gleam-resolve-')));
    const db = join(root, 'reviews.sqlite');
    const desktop = new ReviewIndex(db, [root], () => {});
    const changed = Promise.withResolvers();
    const relay = new ReviewIndex(db, [root], (id) => {
      if (!desktop.tokens(id).length) {
        changed.resolve(id);
      }
    });
    t.after(() => {
      desktop.close();
      relay.close();
      rmSync(root, { force: true, recursive: true });
    });
    for (const name of ['one', 'two']) {
      const path = join(root, name + '.html');
      writeFileSync(path, '<!-- nkzw-mockup-server -->');
      await desktop.record(thread, name, '[Review](<' + path + '>)');
    }
    const session = new ChatSession(key, async () => ({}));
    session.reviews = relay;
    session.toolScope = (id) => ({ device: 'iphone', reviews: relay.tokens(id), root });
    const reviews = desktop.tokens(thread);
    assert.equal(reviews.length, 2);
    for (const status of ['interrupted', 'failed', 'completed']) {
      const turnId = randomUUID();
      for (const { token } of reviews) {
        const tool = 'gleam_resolve_review';
        const params = { arguments: { token }, threadId: thread, tool, turnId };
        const result = await new Promise((resolve) =>
          session.receive({ id: 1, method: 'item/tool/call', params }, resolve),
        );
        assert.equal(result.success, true);
        const item = { id: randomUUID(), tool, type: 'dynamicToolCall', ...result };
        session.receive(
          { method: 'item/completed', params: { item, threadId: thread, turnId } },
          assert.fail,
        );
      }
      assert.equal(desktop.tokens(thread).length, 2);
      session.receive(
        { method: 'turn/completed', params: { threadId: thread, turn: { id: turnId, status } } },
        assert.fail,
      );
      if (status !== 'completed') {
        assert.equal(desktop.tokens(thread).length, 2);
      }
    }
    assert.equal(await changed.promise, thread);
    assert.deepEqual(desktop.tokens(thread), []);
  },
);

void test('a native tool presentation becomes a private phone preview even without Electron', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gleam-native-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const session = new ChatSession(key, async () => ({}));
  session.toolScope = () => ({ device: 'iphone', root });
  const path = join(root, 'Mobile.html');
  writeFileSync(path, '<h1>Mobile</h1>');
  const tool = 'gleam_present';
  const params = {
    arguments: { kind: 'example', path, title: 'Forecast' },
    threadId: thread,
    tool,
    turnId: 'turn',
  };
  const result = await new Promise((resolve) =>
    session.receive({ id: 4, method: 'item/tool/call', params }, resolve),
  );
  assert.equal(result.success, true);
  const item = { id: 'artifact', tool, type: 'dynamicToolCall', ...result };
  session.receive(
    { method: 'item/completed', params: { item, threadId: thread, turnId: 'turn' } },
    assert.fail,
  );
  const page = open(
    await session.handle(seal({ ...query(), richMedia: true }), async (method, params) => {
      if (method === 'thread/items/list') {
        return { data: [{ item, turnId: 'turn' }] };
      }
      return call(method, params);
    }),
  );
  const [row] = page.items;
  assert.equal(row.type, 'assistant');
  assert(!row.standalone);
  assert.equal(row.text, '[Forecast](gleam-preview://open/' + row.previews[0].id + ')');
  assert(!JSON.stringify(page).includes(root));
});

test('layout survives long conversations, excerpts are scoped, lazy and revisioned', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'gleam-visuals-'));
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
  const session = new ChatSession(key, async () => ({}));
  const request = async (ids, chat = thread) =>
    open(
      await session.handle(
        seal({ ...query(), action: 'visualSearch', thread: chat, visualIDs: ids }),
        async (method) => {
          if (method === 'thread/list') {
            return { data: [{ id: chat }] };
          }
          if (method === 'thread/read') {
            return { thread: { id: chat, status: { type: 'idle' } } };
          }
          if (method === 'thread/items/list') {
            return { data: [] };
          }
          assert.fail(method);
        },
        key,
        true,
      ),
    );
  const items = Array.from({ length: 40 }, (_, i) => {
    const file = join(root, i + '.html');
    writeFileSync(
      file,
      '<meta name="gleam-presentation" content="inline"><meta name="gleam-height" content="180"><!--' +
        'x'.repeat(33_000) +
        '--><p>Chart ' +
        i +
        ' ' +
        'y'.repeat(4000) +
        '</p>',
    );
    return { id: String(i), text: '[Chart](<' + file + '>)', turnId: String(i), type: 'assistant' };
  });
  const page = (n, visualSearch = true) =>
    session.page({ richMedia: true, thread, visualSearch }, undefined, {
      active: false,
      items: items.slice(0, n),
      requests: [],
    });
  for (const n of [20, 21, 24, 25, 40]) {
    const result = await page(n);
    assert.equal(result.items.length, n);
    for (const item of result.items) {
      const preview = item.previews[0];
      assert.equal(preview.presentation, 'inline');
      assert.equal(preview.height, 180);
      assert.ok(preview.searchVersion);
      assert.equal(preview.searchText, undefined);
    }
  }
  const legacy = await page(25, false);
  assert.equal(legacy.items.filter((i) => i.previews[0].searchText).length, 20);
  const first = legacy.items[0].previews[0];
  assert.equal(first.presentation, 'inline');
  const [row] = (await request([first.id])).visuals;
  assert.match(row.searchText, /Chart 0/);
  assert.equal(row.searchVersion, first.searchVersion);
  assert.deepEqual((await request([first.id], randomUUID())).visuals, []);
  writeFileSync(join(root, '0.html'), '<p>Updated</p>');
  const latest = (await request([first.id])).visuals[0];
  assert.notEqual(latest.searchVersion, row.searchVersion);
  assert.equal(latest.searchText, 'Updated');
  rmSync(join(root, '0.html'));
  assert.deepEqual((await request([first.id])).visuals, []);
});

void test('native app calls use the sending client ID for this turn only', async () => {
  const session = new ChatSession(key, async () => ({}));
  session.toolScope = (id, clientId) => ({ app: { id, revision: clientId }, device: 'iphone' });
  const params = { threadId: thread, turnId: 'edit' };
  session.receive(
    {
      method: 'item/started',
      params: { ...params, item: { clientId: 'original', id: 'u', type: 'userMessage' } },
    },
    assert.fail,
  );
  async function revision(turnId) {
    const result = await new Promise((resolve) =>
      session.receive(
        {
          id: 5,
          method: 'item/tool/call',
          params: { ...params, arguments: {}, tool: 'gleam_app', turnId },
        },
        resolve,
      ),
    );
    return JSON.parse(result.contentItems[0].text).app.revision;
  }
  assert.equal(await revision('other'), undefined);
  assert.equal(await revision('edit'), 'original');
  session.receive(
    {
      method: 'turn/completed',
      params: { threadId: thread, turn: { id: 'edit', items: [], status: 'completed' } },
    },
    assert.fail,
  );
  assert.equal(await revision('edit'), undefined);
});

void test('a cold relay restores older cached pictures without scanning the whole chat', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'gleam-old-picture-'));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  const path = join(folder, 'old.png');
  const image =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  writeFileSync(path, image, 'base64');
  const row = { item: { id: 'view', path, type: 'imageView' }, turnId: 'earlier' };
  const pages = [];
  const rpc = async (method, params) => {
    if (method === 'thread/read') {
      return { thread: { cwd: folder, id: thread, status: { type: 'idle' } } };
    }
    if (method === 'thread/items/list') {
      assert.equal(params.threadId, thread);
      assert.equal(params.deferImages, true);
      pages.push(params.cursor);
      if (!params.cursor) {
        return {
          data: [
            {
              item: {
                content: [{ text: 'Next', type: 'text' }],
                id: 'latest',
                type: 'userMessage',
              },
              turnId: 'now',
            },
          ],
          nextCursor: 'older',
        };
      }
      return { data: [row], nextCursor: 'older' };
    }
    if (method === 'thread/items/read') {
      assert.deepEqual(params.itemIds, ['view']);
      return { data: [row] };
    }
    return call(method, params);
  };
  const request = async (session, params) =>
    open(await session.handle(seal({ ...query(), inlineImages: true, ...params }), rpc));
  const history = await request(new ChatSession(key, async () => ({})), { cursor: 'older' });
  const cold = new ChatSession(key, async () => ({}));
  const args = { action: 'preview', preview: history.items[0].images[0].id, previewOffset: 0 };
  pages.length = 0;
  assert.equal((await request(cold, args)).chunk, image);
  assert.equal((await request(cold, args)).chunk, image);
  assert.deepEqual(pages, [undefined, 'older']);
  assert.ok((await request(cold, { ...args, preview: 'a'.repeat(64) })).error);
  assert.deepEqual(pages, [undefined, 'older', undefined, 'older']);
});

void test('phone limits reuse the desktop snapshot and exclude disabled agents', () => {
  const session = new ChatSession(key);
  const claude = { secondary: { minutes: 10_080, remaining: 22, reset: null } };
  const codex = { primary: { minutes: 300, remaining: 63, reset: null } };
  const usage = { claude, codex };
  session.claude = assert.fail;
  assert.deepEqual(session.accountUsage(assert.fail, { usage }), usage);
  assert.deepEqual(
    session.accountUsage(assert.fail, { enabled: { claude: false, codex: true }, usage }),
    { claude: undefined, codex },
  );
  assert.equal(
    session.accountUsage(assert.fail, { enabled: { claude: false, codex: false } }),
    undefined,
  );
});

void test('standalone limits stay nonblocking, coalesce reads and preserve live updates', async () => {
  const session = new ChatSession(key);
  const pending = Promise.withResolvers();
  const calls = [];
  const rpc = async (method) => {
    calls.push(method);
    return pending.promise;
  };
  const secondary = { minutes: 10_080, remaining: 22, reset: null };
  session.claude = async (method) => {
    calls.push(method);
    return { secondary };
  };
  assert.equal(session.accountUsage(rpc, {}), undefined);
  session.accountUsage(rpc, {});
  const primary = { usedPercent: 100, windowDurationMins: 300 };
  session.receive({ method: 'account/rateLimits/updated', params: { rateLimits: { primary } } });
  pending.resolve({
    rateLimits: {
      plan: 'private',
      primary: { ...primary, usedPercent: 1 },
      secondary: { usedPercent: 18, windowDurationMins: 10_080 },
    },
  });
  await session.refreshLimits(rpc);
  assert.deepEqual(session.accountUsage(rpc, {}), {
    claude: { secondary },
    codex: {
      primary: { minutes: 300, remaining: 0, reset: null },
      secondary: { ...secondary, remaining: 82 },
    },
  });
  assert.deepEqual(calls, ['account/rateLimits/read', 'usage']);
  session.receive({ method: 'account/updated', params: {} });
  assert.equal(session.streaming.readLimits().usage, undefined);
});

void test('a late usage read cannot restore a previous account after sign-out', async () => {
  const session = new ChatSession(key);
  const account = Promise.withResolvers();
  const read = session.refreshLimits(() => account.promise);
  session.receive({ method: 'account/updated', params: {} });
  account.resolve({ rateLimits: { primary: { usedPercent: 30, windowDurationMins: 300 } } });
  await read;
  assert.equal(session.streaming.readLimits().usage, undefined);
});

void test('desktop limits replace both relay reads and feed the same in-chat notice', async () => {
  const stale = { primary: { minutes: 300, remaining: 99, reset: null } };
  const session = new ChatSession(key, async () => ({ limits: stale }));
  const codex = Promise.withResolvers();
  const claude = Promise.withResolvers();
  session.claude = () => claude.promise;
  session.accountUsage(() => codex.promise, {});
  const pending = session.refreshing;
  const usage = {
    claude: { secondary: { minutes: 10_080, remaining: 12, reset: null } },
    codex: { primary: { minutes: 300, remaining: 0, reset: null } },
  };
  const header = session.accountUsage(assert.fail, { usage });
  claude.resolve(stale);
  codex.resolve({ rateLimits: { primary: { usedPercent: 1, windowDurationMins: 300 } } });
  await pending;
  session.receive({
    method: 'account/rateLimits/updated',
    params: { rateLimits: { primary: { usedPercent: 7, windowDurationMins: 300 } } },
  });
  assert.deepEqual(session.streaming.readLimits(), {
    claudeUsage: usage.claude,
    usage: usage.codex,
  });
  session.receive({
    method: 'turn/completed',
    params: {
      threadId: thread,
      turn: { error: { codexErrorInfo: 'usageLimitExceeded', message: 'limit' }, id: 'turn' },
    },
  });
  const read = async () => open(await session.handle(seal(query()), call));
  assert.deepEqual((await read()).limits, header.codex);
  assert.equal(session.accountUsage(assert.fail, { usage: {} }), undefined);
  assert.equal((await read()).limits, undefined);
  assert.equal(session.streaming.readLimits().claudeUsage, undefined);
  const fresh = { primary: { minutes: 300, remaining: 50, reset: null } };
  session.claude = async () => fresh;
  const rpc = async () => ({
    rateLimits: {
      primary: {
        usedPercent: 100 - fresh.primary.remaining,
        windowDurationMins: fresh.primary.minutes,
      },
    },
  });
  assert.equal(session.accountUsage(rpc, {}), undefined);
  await session.refreshing;
  assert.deepEqual(session.accountUsage(rpc, {}), {
    claude: fresh,
    codex: { ...fresh, secondary: undefined },
  });
});
