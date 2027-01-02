import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createCipheriv, randomBytes } from 'node:crypto';
import { on, once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import WebSocket from 'ws';
const runtime = process.env.GLEAM_TEST_IMAGE === '1' ? '.' : 'image/runtime';
if (runtime !== '.') {
  await import('./prepare.mjs');
}
const home = mkdtempSync('/tmp/gleam-runner-');
const key = randomBytes(32).toString('base64');
const token = randomBytes(32).toString('hex');
const pending = Promise.withResolvers();
const finish = Promise.withResolvers();
let writes = 0;
const provider = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/responses') {
    res.writeHead(404).end();
    return;
  }
  req.resume();
  writes++;
  pending.resolve(undefined);
  await finish.promise;
  const item = {
    content: [{ annotations: [], text: 'Cloud answer', type: 'output_text' }],
    id: 'msg_1',
    role: 'assistant',
    status: 'completed',
    type: 'message',
  };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of [
    { response: { id: 'resp_1', status: 'in_progress' }, type: 'response.created' },
    {
      item: { ...item, content: [], status: 'in_progress' },
      output_index: 0,
      type: 'response.output_item.added',
    },
    { item, output_index: 0, type: 'response.output_item.done' },
    { response: { id: 'resp_1', output: [item], status: 'completed' }, type: 'response.completed' },
  ]) {
    res.write('data: ' + JSON.stringify(event) + '\n\n');
  }
  res.end();
});
provider.listen(0, '127.0.0.1');
await once(provider, 'listening');
const address = provider.address();
assert.ok(address && typeof address === 'object');
mkdirSync(home + '/.codex');
writeFileSync(
  home + '/.codex/config.toml',
  `model = "gpt-6.3-astra"
model_provider = "loopback"
cli_auth_credentials_store = "file"
[model_providers.loopback]
name = "loopback"
base_url = "http://127.0.0.1:${address.port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
requires_openai_auth = false
[projects."${home}/project"]
trust_level = "trusted"
`,
);
let threadId = '';
const claudeTest = process.env.GLEAM_TEST_CLAUDE === '1';
const model = claudeTest
  ? await (
      await import(runtime === '.' ? './claude-fixture.mjs' : '../../scripts/claude-fixture.mjs')
    ).fixture(home)
  : null;
function start() {
  const host = spawn(process.execPath, [runtime + '/host.mjs'], {
    cwd: import.meta.dirname,
    detached: true,
    env: {
      ANTHROPIC_BASE_URL: model?.origin,
      CLAUDE_CONFIG_DIR: home + '/.claude',
      HOME: home,
      PATH: process.env.PATH,
    },
    stdio: ['pipe', 'ignore', 'inherit'],
  });
  host.stdin.end(
    JSON.stringify({
      key,
      PHONE: token,
      ...(model && { anthropic: 'local-test', phoneAgent: 'claude' }),
    }),
  );
  return host;
}
let host = start();
async function ready() {
  const signal = AbortSignal.timeout(30_000);
  while (!(await fetch('http://127.0.0.1:5751/ready', { signal }).catch(() => null))?.ok) {
    assert.ok(
      !signal.aborted && host.exitCode === null && host.signalCode === null,
      'host startup',
    );
    await wait(50);
  }
}
async function stop() {
  if (!host.pid || host.exitCode !== null || host.signalCode !== null) {
    return;
  }
  const closed = once(host, 'close', { signal: AbortSignal.timeout(5000) });
  process.kill(-host.pid, 'SIGTERM');
  await closed;
}
/** @param {string} id @param {string} [thread] */
function publish(id, thread) {
  writeFileSync(home + '/demo.html', '<!DOCTYPE html><p>Test</p>');
  execFileSync(
    process.execPath,
    [runtime + '/mobile/cli.mjs', 'publish', home + '/demo.html', '--id', id, '--title', 'Demo'],
    {
      cwd: import.meta.dirname,
      env: {
        GLEAM_RUNNER_ROOT: home + '/project',
        HOME: home,
        PATH: process.env.PATH,
        ...(thread?.startsWith('claude:')
          ? { GLEAM_CLAUDE_THREAD_ID: thread }
          : { CODEX_THREAD_ID: thread }),
      },
    },
  );
}
/** @param {string} id @param {string} thread */
async function checkOrigin(id, thread) {
  publish(id, thread);
  /** @type {typeof import('../routes.mjs')} */
  const { Routes } = await import('./' + runtime + '/mobile/routes.mjs');
  const routes = new Routes(home + '/.gleam-mobile');
  try {
    assert.ok(
      Object.entries(routes.origins()).some(
        ([key, value]) => key.startsWith(id + ':') && value === thread,
      ),
      id + ' review route',
    );
  } finally {
    routes.close();
  }
}
try {
  await ready();
  publish('demo');
  const catalog = await fetch('http://127.0.0.1:5746/v1/catalog', {
    headers: { authorization: 'Bearer ' + token },
  });
  assert.equal((await catalog.json()).items[0].id, 'demo');
  for (let cycle = 0; cycle < 2; cycle++) {
    const ws = new WebSocket('ws://127.0.0.1:5750/codex');
    await once(ws, 'open');
    let id = 0;
    /** @param {string} method */
    const rpc = async (method, params = {}) => {
      // A notification and the reply can arrive in the same WebSocket read.
      const messages = on(ws, 'message', { close: ['close'], signal: AbortSignal.timeout(5000) });
      ws.send(JSON.stringify({ id: ++id, method, params }));
      for await (const [data] of messages) {
        const message = JSON.parse(data);
        if (message.id === id) {
          assert.ok(!message.error, method + ' ' + message.error?.message);
          return message.result;
        }
      }
      assert.fail('Connection closed before ' + method + ' returned');
    };
    await rpc('initialize', {
      capabilities: { experimentalApi: true },
      clientInfo: { name: 'gleam', version: '1' },
    });
    ws.send(JSON.stringify({ method: 'initialized' }));
    assert.equal((await rpc('account/read', { refreshToken: false })).account, null);

    const { data } = await rpc('project/list');
    assert.equal(data.length, 1);
    assert.equal(data[0].roots[0].path, home + '/project');
    if (!cycle) {
      assert.deepEqual((await rpc('thread/list')).data, []);
      const { thread } = await rpc('thread/start', {
        cwd: home + '/project',
        projectId: data[0].id,
      });
      threadId = thread.id;
      await rpc('turn/start', { input: [{ text: 'Check delivery', type: 'text' }], threadId });
      await Promise.race([
        pending.promise,
        wait(20_000, null, { ref: false }).then(() => assert.fail('no loopback request')),
      ]);
    } else {
      finish.resolve(undefined);
      for (let i = 0; ; i++) {
        const { thread } = await rpc('thread/read', { includeTurns: true, threadId });
        if (JSON.stringify(thread.turns).includes('Cloud answer')) {
          break;
        }
        assert.ok(i < 50, 'no answer after reconnect');
        await wait(100);
      }
      assert.equal(writes, 1);
    }
    ws.close();
    await once(ws, 'close');
  }
  await checkOrigin('codex-review', threadId);
  const url = 'http://127.0.0.1:5746/v1/threads';
  assert.equal((await fetch(url)).status, 401);
  for (let i = 0; ; i++) {
    const response = await fetch(url, { headers: { authorization: 'Bearer ' + token } });
    assert.equal(response.status, 200);
    if ((await response.json()).sealed) {
      break;
    }
    assert.ok(i < 25, 'missing sealed phone directory');
    await wait(100);
  }
  if (model) {
    /** @type {typeof import('../claude-channel.mjs')} */
    const { connectClaude } = await import('./' + runtime + '/mobile/claude-channel.mjs');
    /** @type {import('../../agent/protocol.ts').AgentEvent[]} */
    const events = [];
    const connect = () =>
      connectClaude(
        '',
        (event) => events.push(event),
        () => {},
        { token: 'local-test', url: 'ws://127.0.0.1:5750' },
      );
    let client = connect();
    try {
      assert.ok(
        (await client.call('models', {})).some(
          /** @param {import('../../agent/protocol.ts').Model} m */ (m) => m.id === 'claude:sonnet',
        ),
      );
      const chat = await client.call('create', {
        cwd: '/not-a-local-path',
        model: 'claude:sonnet',
      });
      assert.equal(chat.cwd, home + '/project');
      const params = { threadId: chat.id };
      await client.call('send', { ...params, text: 'Check hosted Claude.' });
      client.close();
      client = connect();
      /** @param {string} id @param {number} count */
      const read = async (id, count) => {
        for (let i = 0; i < 200; i++) {
          const result = await client.call('read', { threadId: id });
          if (
            !result.active &&
            result.items.filter(
              /** @param {import('../../agent/protocol.ts').Item} row */ (row) =>
                row.type === 'assistant' && row.text === 'Fixture',
            ).length === count
          ) {
            return;
          }
          await wait(100);
        }
        assert.fail('Missing hosted Claude reply');
      };
      await read(chat.id, 1);
      await checkOrigin('cloud-review', chat.id);
      /** @param {string} thread */
      const post = async (thread) => {
        const nonce = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), nonce);
        cipher.setAAD(Buffer.from('gleam-message-v1'));
        const sealed = Buffer.concat([
          nonce,
          cipher.update(JSON.stringify({ text: 'Check phone', thread })),
          cipher.final(),
          cipher.getAuthTag(),
        ]).toString('base64');
        const send = async () =>
          (
            await fetch('http://127.0.0.1:5746/v1/messages', {
              body: JSON.stringify({ sealed }),
              headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
              method: 'POST',
            })
          ).json();
        const receipt = await send();
        assert.ok(receipt.receipt);
        assert.deepEqual(await send(), receipt);
      };
      await post(chat.id);
      await read(chat.id, 2);
      assert.ok(events.some((event) => event.type === 'delta'));
      await post('new:unassigned');
      for (let i = 0; ; i++) {
        const { threads } = await client.call('list', {});
        const other = threads.find(
          /** @param {import('../../agent/protocol.ts').Thread} t */ (t) => t.id !== chat.id,
        );
        if (other) {
          await read(other.id, 1);
          break;
        }
        assert.ok(i < 100, 'No new Claude phone chat');
        await wait(100);
      }
      client.close();
      await stop();
      host = start();
      await ready();
      client = connect();
      await read(chat.id, 2);
      await client.call('send', { ...params, text: 'Check restored session.' });
      await read(chat.id, 3);
      process.stdout.write(
        'Hosted Claude reconnect, streaming, phone retry, new chat and restart passed\n',
      );
    } finally {
      client.close();
    }
  }
  process.stdout.write('Isolated Codex and phone relay passed\n');
} finally {
  await model?.close();
  finish.resolve(undefined);
  provider.close();
  provider.closeAllConnections();
  await stop();
  rmSync(home, { force: true, recursive: true });
}
