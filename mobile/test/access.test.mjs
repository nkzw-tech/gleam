import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explicitAccess, accessFetch } from '../access.mjs';

const origin = 'https://gleam.example.com';
void test('Access credentials are isolated by origin and role', () => {
  const env = {
    VOID_ACCESS_CREDENTIALS: JSON.stringify({
      'https://platform.example.com': {
        CF_ACCESS_CLIENT_ID: 'id',
        CF_ACCESS_CLIENT_SECRET: 'secret',
      },
      [origin]: { CF_ACCESS_TOKEN: 'user' },
    }),
  };
  assert.deepEqual(explicitAccess(origin, env), { 'cf-access-token': 'user' });
  assert.deepEqual(explicitAccess('https://platform.example.com', env), {
    'CF-Access-Client-Id': 'id',
    'CF-Access-Client-Secret': 'secret',
  });
  assert.deepEqual(explicitAccess('https://other.example.com', env), {});
  assert.deepEqual(explicitAccess('http://gleam.example.com', env), {});
  assert.deepEqual(explicitAccess(origin, { CF_ACCESS_TOKEN: 'unscoped' }), {});
});

void test('challenge refresh retries once against the same host, preserving the job', async () => {
  let calls = 0,
    logins = 0;
  const session = {
    fetch: async (url, init) => {
      assert.equal(url.origin, origin);
      assert.equal(init.redirect, 'manual');
      assert.equal(init.headers.authorization, 'Bearer publish');
      assert.equal(init.body, 'job');
      assert.equal(init.headers['cf-access-token'], calls ? 'fresh' : 'expired');
      return ++calls === 1
        ? Response.redirect(
            'https://team.cloudflareaccess.com/cdn-cgi/access/login/gleam.example.com',
          )
        : new Response('ok');
    },
    headers: () => ({ 'cf-access-token': logins ? 'fresh' : 'expired' }),
    interactive: true,
    login: (host) => {
      assert.equal(host, origin);
      logins++;
    },
  };
  const init = { body: 'job', headers: { authorization: 'Bearer publish' }, method: 'POST' };
  assert.equal(await (await accessFetch(origin, '/v1/manage', init, session)).text(), 'ok');
  assert.equal(logins, 1);
  await assert.rejects(accessFetch(origin, '//other.example.com', init, session), /destination/);
  session.fetch = async () => new Response(null, { status: 403 });
  session.interactive = false;
  await assert.rejects(accessFetch(origin, '/v1/manage', init, session), /gleam login/);
  assert.equal(logins, 1);
});

void test(
  'an Access challenge pauses the relay without following a redirect',
  { timeout: 4000 },
  async (t) => {
    const { createServer } = await import('node:http');
    const { once } = await import('node:events');
    const { connectRelay } = await import('../websocket.mjs');
    const server = createServer();
    t.after(() => server.close());
    server.on('upgrade', (req, socket) => {
      assert.equal(req.url, '/v1/relay');
      socket.end(
        'HTTP/1.1 302 Found\r\nLocation: https://team.cloudflareaccess.com/cdn-cgi/access/login/gleam.example.com\r\nContent-Length: 0\r\n\r\n',
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    assert.equal(
      await connectRelay(
        { keys: { RELAY: 'fixture' }, origin: 'http://127.0.0.1:' + server.address().port },
        null,
        assert.fail,
      ),
      true,
    );
  },
);
