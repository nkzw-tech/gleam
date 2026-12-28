import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
const host = spawn(process.execPath, [runtime + '/host.mjs'], {
  cwd: import.meta.dirname,
  detached: true,
  env: { HOME: home, PATH: process.env.PATH },
  stdio: ['pipe', 'ignore', 'inherit'],
});
host.stdin.end(JSON.stringify({ key, PHONE: token }));
try {
  for (let i = 0; !(await fetch('http://127.0.0.1:5751/ready').catch(() => null))?.ok; i++) {
    assert.ok(i < 300 && host.exitCode === null, 'host startup');
    await wait(100);
  }
  writeFileSync(home + '/demo.html', '<!DOCTYPE html><p>Test</p>');
  execFileSync(
    process.execPath,
    [
      runtime + '/mobile/cli.mjs',
      'publish',
      home + '/demo.html',
      '--kind',
      'report',
      '--id',
      'demo',
      '--title',
      'Demo',
    ],
    { cwd: import.meta.dirname, env: { HOME: home, PATH: process.env.PATH } },
  );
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
  process.stdout.write('Isolated Codex and phone relay passed\n');
} finally {
  finish.resolve(undefined);
  provider.close();
  provider.closeAllConnections();
  try {
    if (host.pid) {
      process.kill(-host.pid, 'SIGTERM');
    }
  } catch {
    /* Host already exited. */
  }
  await wait(200);
  rmSync(home, { force: true, recursive: true });
}
