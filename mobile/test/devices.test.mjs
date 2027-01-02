import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Entry } from '@napi-rs/keyring';
import { ChatSession } from '../chat.mjs';
import { active, devices, pairing, wired } from '../devices.mjs';
import { Registry } from '../registry.mjs';
import { createGleamServer } from '../server.mjs';

const hash = (data) => createHash('sha256').update(data).digest('hex');
function seal(key, domain, input) {
  const iv = randomBytes(12);
  const box = createCipheriv('aes-256-gcm', key, iv);
  box.setAAD(Buffer.from(domain));
  return Buffer.concat([iv, box.update(input), box.final(), box.getAuthTag()]).toString('base64');
}
void test('each device needs its own invitation and keeps independent access after another disconnects', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gleam-pair-'));
  const db = new Registry(dir);
  const host = 'https://example.org';
  const server = createGleamServer({ db, token: randomUUID() });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    db.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/v1/';
  let saved;
  t.mock.method(Entry.prototype, 'setPassword', (v) => (saved = v));
  t.mock.method(Entry.prototype, 'getPassword', () => saved);
  t.mock.method(Entry.prototype, 'deletePassword', () => (saved = undefined));
  const manage = async (op, id, mode) => db.pairing(op, { id, mode });
  const run = (...args) => pairing(dir, host, manage, ...args);
  const { link, qr } = await run('start');
  assert(qr.length > 30);
  const code = new URL(link).hash.slice(1);
  const id = hash(code);
  const secret = randomBytes(64);
  const token = 'g1_' + secret.subarray(32).toString('hex');
  const claim = seal(
    Buffer.from(hash('gleam-invite-v1:' + code), 'hex'),
    'gleam-pair-v1:' + host,
    secret,
  );
  const request = () =>
    fetch(url + 'pair', {
      body: JSON.stringify({ claim, id }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
  const catalog = () => fetch(url + 'catalog', { headers: { authorization: 'Bearer ' + token } });
  assert.equal((await catalog()).status, 401);
  assert.equal((await request()).status, 200);
  assert.equal((await request()).status, 410);
  const { check } = await run('poll');
  assert.equal(check, hash(secret).slice(0, 8));
  await assert.rejects(run('approve', 'incorrect', 'control'));
  assert.equal(devices(dir).length, 0);
  await run('approve', check, 'read');
  await assert.rejects(run('approve', check, 'control'));
  assert.equal((await catalog()).status, 200);
  const [device] = active(dir);
  assert.equal(device.readOnly, true);
  assert.deepEqual(device.key, secret.subarray(0, 32));
  assert.equal(
    (
      await fetch(url + 'messages', {
        headers: { authorization: 'Bearer ' + token },
        method: 'POST',
      })
    ).status,
    403,
  );
  const threads = JSON.stringify({ [hash(token)]: 'private', legacy: 'old' });
  db.directory(threads);
  assert.deepEqual(
    await (await fetch(url + 'threads', { headers: { authorization: 'Bearer ' + token } })).json(),
    { sealed: 'private' },
  );
  const chat = new ChatSession(randomBytes(32));
  const sealed = seal(
    device.key,
    'gleam-chat-v1',
    JSON.stringify({ action: 'stop', id: randomUUID(), thread: randomUUID(), time: Date.now() }),
  );
  let called = false;
  await chat.handle(
    sealed,
    async () => {
      called = true;
    },
    device.key,
    true,
  );
  assert.equal(called, false);
  // The first key is now in the relay cache. Pair another device while the
  // first is still active and verify both clients against the same server.
  const tablet = randomBytes(64);
  const tabletToken = 'g1_' + tablet.subarray(32).toString('hex');
  const invitation = new URL((await run('start')).link);
  assert.equal(invitation.searchParams.get('family'), '1');
  const tabletCode = invitation.hash.slice(1);
  const payload = Buffer.concat([tablet, Buffer.from('iPad')]);
  const tabletClaim = seal(
    Buffer.from(hash('gleam-invite-v1:' + tabletCode), 'hex'),
    'gleam-pair-v1:' + host,
    payload,
  );
  db.claim(hash(tabletCode), tabletClaim);
  const approved = await run('approve', hash(payload).slice(0, 8), 'control');
  assert.equal(approved.devices.length, 2);
  const tabletId = hash(tabletToken);
  assert.equal(approved.devices.find((item) => item.id === tabletId).name, 'iPad');
  await run('rename', tabletId, undefined, ' Travel iPad ');
  for (const name of ['  ', 'x'.repeat(81), 'Bad\nName']) {
    await assert.rejects(run('rename', tabletId, undefined, name));
  }
  const paired = () => new Map(active(dir).map((item) => [item.id, item]));
  assert.equal(paired().get(device.id).readOnly, true);
  assert.deepEqual(paired().get(tabletId).key, tablet.subarray(0, 32));
  assert.equal(paired().get(tabletId).readOnly, false);
  await run('permissions', device.id, 'control');
  await run('permissions', tabletId, 'read');
  assert.equal(paired().get(device.id).readOnly, false);
  assert.equal(paired().get(tabletId).readOnly, true);
  assert.equal(devices(dir).find((d) => d.id === tabletId).name, 'Travel iPad');
  const tabletCatalog = () =>
    fetch(url + 'catalog', { headers: { authorization: 'Bearer ' + tabletToken } });
  assert.equal((await tabletCatalog()).status, 200);
  assert.equal((await catalog()).status, 200);
  await assert.rejects(
    pairing(
      dir,
      host,
      async () => {
        throw Error('offline');
      },
      'remove',
      device.id,
    ),
  );
  assert.deepEqual([...paired().keys()], [tabletId]);
  await run('remove', device.id);
  assert.equal((await catalog()).status, 401);
  assert.equal((await tabletCatalog()).status, 200);
  assert.deepEqual([...paired().keys()], [tabletId]);
  await run('remove', tabletId);
  assert.equal((await tabletCatalog()).status, 401);
  assert.equal(saved, undefined);
  assert.equal(active(dir).length, 0);
  assert.equal((await catalog()).status, 401);
  const second = await run('start');
  const expired = hash(new URL(second.link).hash.slice(1));
  db.db.prepare('UPDATE invitations SET expires=0 WHERE id=?').run(expired);
  assert.throws(() => db.claim(expired, claim), /expired/);
});

void test('wired installs disambiguate default names and keep custom names on reinstall', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gleam-wired-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  let saved;
  t.mock.method(Entry.prototype, 'setPassword', (key) => (saved = key));
  t.mock.method(Entry.prototype, 'getPassword', () => saved);
  const manage = t.mock.fn();
  await wired(dir, manage, 'a:bundle', 'read', 'iPhone');
  const credentials = await wired(dir, manage, 'b:bundle', 'control', 'iPhone');
  const id = hash(credentials.token);
  assert.equal(devices(dir).find((d) => d.id === id).name, 'iPhone 2');
  await pairing(dir, '', manage, 'rename', id, undefined, 'Work');
  assert.deepEqual(await wired(dir, manage, 'b:bundle', 'read', 'iPhone'), credentials);
  assert.equal(devices(dir).length, 2);
  assert.equal(devices(dir).find((d) => d.id === id).name, 'Work');
  assert.equal(manage.mock.callCount(), 2);
});
