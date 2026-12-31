import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readRunner } from '../../codex/runner.ts';
import { gateway } from '../runner/gateway.ts';

const phone = randomBytes(32).toString('hex');
const admin = randomBytes(32).toString('hex');
const config = {
  GLEAM_PHONE_KEY: randomBytes(32).toString('base64'),
  GLEAM_PHONE_TOKEN: phone,
  GLEAM_RUNNER_TOKEN: admin,
};
function request(path, token, options = {}) {
  return new Request('https://example.org' + path, {
    headers: { authorization: 'Bearer ' + token, ...options },
  });
}

test('invalid requests cannot start a billable container or cross roles', async () => {
  for (const r of [
    request('/v1/messages', admin),
    request('/codex', phone, { upgrade: 'websocket' }),
    request('/codex', admin, { origin: 'https://example.org', upgrade: 'websocket' }),
    request('/v1/chat', phone, { upgrade: 'websocket' }),
    request('/v1/pair', phone),
    request('/v1/catalog', 'unknown'),
  ]) {
    assert.ok((await gateway(r, config, () => assert.fail())).status >= 400);
  }
});
test('cold start strips the desktop secret before handing off the socket', async () => {
  let started = false;
  const response = await gateway(
    request('/codex', admin, { upgrade: 'websocket' }),
    config,
    async () => ({
      async exec(args, opts) {
        assert.equal(opts.user, 'node');
        assert.ok(!(await new Response(opts.stdin).text()).includes(admin));
        started = true;
      },
      async fetch(port, req) {
        if (req.url.endsWith('/ready')) {
          assert.equal(port, 5751);
          return new Response(null, { status: started ? 204 : 503 });
        }
        assert.equal(port, 5750);
        assert.equal(req.url, 'http://runner/codex');
        assert.equal(req.headers.get('upgrade'), 'websocket');
        assert.equal(req.headers.has('authorization'), false);
        return new Response('upgraded');
      },
    }),
  );
  assert.equal(await response.text(), 'upgraded');
});
test('ambiguous message delivery never replays a write', async () => {
  let writes = 0;
  const req = new Request(request('/v1/messages', phone), { body: 'sealed', method: 'POST' });
  await assert.rejects(
    gateway(req, config, async () => ({
      exec: () => assert.fail(),
      async fetch(port, r) {
        if (port === 5751) {
          return new Response(null, { status: 204 });
        }
        assert.equal(port, 5746);
        assert.equal(r.url, 'http://runner/v1/messages');
        assert.equal(await r.text(), 'sealed');
        writes++;
        throw Error('disconnected');
      },
    })),
    /disconnected/,
  );
  assert.equal(writes, 1);
});
test('runner profiles require a private file and a bare HTTPS origin', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gleam-profile-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = join(dir, 'runner.json');
  for (const origin of ['http://example.org', 'https://a@example.org', 'https://example.org/a']) {
    writeFileSync(file, JSON.stringify({ origin, token: admin }), { mode: 0o600 });
    assert.throws(() => readRunner(file));
  }
  writeFileSync(file, JSON.stringify({ origin: 'https://example.org', token: admin }));
  assert.equal(readRunner(file).url, 'wss://example.org/codex');
  assert.equal(readRunner(file).containerSandbox, false);
  writeFileSync(
    file,
    JSON.stringify({ containerSandbox: 'false', origin: 'https://example.org', token: admin }),
  );
  assert.equal(readRunner(file).containerSandbox, false);
  writeFileSync(
    file,
    JSON.stringify({ containerSandbox: true, origin: 'https://example.org', token: admin }),
  );
  assert.equal(readRunner(file).containerSandbox, true);
  if (process.platform !== 'win32') {
    chmodSync(file, 0o644);
    assert.throws(() => readRunner(file));
  }
});

test('Claude discovery is desktop-only and uses no container', async () => {
  const both = { ...config, GLEAM_ANTHROPIC_API_KEY: 'test-only' };
  for (const c of [config, both]) {
    const res = await gateway(request('/agents', admin), c, () => assert.fail());
    assert.deepEqual(await res.json(), { claude: c === both });
  }
  for (const req of [
    request('/agents', phone),
    request('/agents', admin, { origin: 'https://example.org' }),
    request('/claude', phone, { upgrade: 'websocket' }),
    request('/claude', admin, { origin: 'https://example.org', upgrade: 'websocket' }),
    request('/claude', admin),
  ]) {
    assert.ok((await gateway(req, both, () => assert.fail())).status >= 400);
  }
  const claude = request('/claude', admin, { upgrade: 'websocket' });
  assert.equal((await gateway(claude, config, () => assert.fail())).status, 404);
  assert.equal(
    (await gateway(claude, { ...config, GLEAM_PHONE_AGENT: 'claude' }, () => assert.fail())).status,
    503,
  );
});

test('Claude key goes only to runner startup, never to the socket request', async () => {
  let started = false;
  const secret = randomBytes(32).toString('hex');
  const response = await gateway(
    request('/claude', admin, { upgrade: 'websocket' }),
    { ...config, GLEAM_ANTHROPIC_API_KEY: secret, GLEAM_PHONE_AGENT: 'claude' },
    async () => ({
      async exec(args, opts) {
        assert(!JSON.stringify([args, opts.env]).includes(secret));
        const input = await new Response(opts.stdin).json();
        assert.equal(input.anthropic, secret);
        assert.equal(input.phoneAgent, 'claude');
        started = true;
      },
      async fetch(port, req) {
        if (port === 5751) {
          return new Response(null, { status: started ? 204 : 503 });
        }
        assert.equal(port, 5750);
        assert.equal(req.url, 'http://runner/claude');
        assert.equal(req.headers.has('authorization'), false);
        assert(!JSON.stringify([...req.headers]).includes(secret));
        return new Response('ok');
      },
    }),
  );
  assert.equal(await response.text(), 'ok');
});
