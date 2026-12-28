import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync, readFileSync, symlinkSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pack } from '../cli.mjs';
import { Registry } from '../registry.mjs';
import { createGleamServer } from '../server.mjs';

const token = 'a'.repeat(48);
const fixture = {
  files: { 'index.html': Buffer.from('mockup').toString('base64') },
  icon: 'snowflake',
  id: 'january',
  kind: 'mockup',
  pinned: true,
  subtitle: 'Four days',
  thread: 'agent-thread-1',
  title: 'January',
};
const exportData = {
  decisions: [
    { choice: 'alpine', id: 'terrain', note: 'More snow', revision: 'v2', status: 'chosen' },
  ],
  records: {
    'terrain/v1': { revise: true },
    'terrain/v2': {
      choice: 'alpine',
      comments: [
        {
          anchor: 'snow',
          height: 100,
          id: 'p1',
          target: 'title',
          text: 'This section works',
          u: 0.1,
          v: 0.4,
          variant: 'powder',
          width: 100,
          x: 10,
          y: 40,
        },
      ],
      note: 'More snow',
    },
  },
  review: 'winter',
  schema: 1,
};
function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'gleam-test-'));
  t.after(() => rmSync(path, { force: true, recursive: true }));
  return path;
}
async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return server.address().port;
}
async function setup(t, upstreamPort) {
  const home = folder(t);
  const db = new Registry(home);
  t.after(() => db.close());
  const icons = pathToFileURL(home + '/');
  writeFileSync(
    join(home, 'packing.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+rZ9kAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  const port = await listen(t, createGleamServer({ db, icons, token, upstreamPort }));
  const request = (path, method = 'GET', body, headers = {}) =>
    fetch('http://127.0.0.1:' + port + path, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers },
      method,
    });
  return { db, home, request };
}
const route = ({ id, revision }) => '/v1/items/' + id + '/' + revision;
const cli = (home, ...args) =>
  execFileSync(process.execPath, [fileURLToPath(new URL('../cli.mjs', import.meta.url)), ...args], {
    encoding: 'utf8',
    env: { GLEAM_HOME: home, PATH: process.env.PATH },
    stdio: 'pipe',
  });

void test('all routes require credentials and catalog hides server-only fields', async (t) => {
  const { db, request } = await setup(t);
  const item = db.publish(fixture);
  assert.equal((await request('/v1/catalog', 'GET', undefined, { authorization: '' })).status, 401);
  assert.equal(
    (
      await request(route(item) + '/bundle', 'GET', undefined, {
        authorization: 'Bearer ' + 'b'.repeat(48),
      })
    ).status,
    401,
  );
  assert.deepEqual(await (await request('/v1/catalog')).json(), {
    context: db.context,
    items: [item],
  });
  assert(!('thread' in item));
  assert(!('upstream' in item));
  assert.equal((await request(route(item) + '/cover')).status, 404);
  assert.equal((await request('/v1/catalog', 'POST', fixture)).status, 404);
  assert.throws(() => createGleamServer({ db, token: '' }), /GLEAM_TOKEN/);
});
void test('atomic content releases, stable retries, old bundles and cover data', async (t) => {
  const { db, request } = await setup(t);
  const cover = Buffer.from('89504e470d0a1a0a', 'hex');
  const input = { ...fixture, cover: cover.toString('base64') };
  const a = db.publish(input);
  assert.deepEqual(db.publish(input), a);
  assert.throws(() => db.publish({ ...input, files: { 'index.html': '%%%%' } }));
  const b = db.publish({ ...input, title: 'February' });
  assert.notEqual(a.revision, b.revision);
  assert.deepEqual(db.catalog(), { items: [b] });
  assert.deepEqual((await (await request(route(a) + '/bundle')).json()).files, fixture.files);
  const r = await request(route(b) + '/cover');
  assert.equal(r.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), cover);
  assert.throws(() => db.publish({ ...fixture, id: '../bad' }));
  assert.throws(() =>
    db.publish({ ...fixture, files: { ...fixture.files, 'a/../b': 'YQ==' }, kind: 'web' }),
  );
});
void test('a draft is private until sent, with exact comments, retries and revisions preserved', async (t) => {
  const { db, home, request } = await setup(t);
  const item = db.publish(fixture);
  const path = route(item) + '/feedback';
  assert.equal((await request(path)).status, 204);
  assert.equal((await request(path, 'PUT', exportData)).status, 200);
  assert.deepEqual(db.inbox(), []);
  assert.deepEqual(db.feedback(item), null);
  assert.deepEqual(await (await request(path)).json(), exportData);
  const send = await (await request(path, 'POST', exportData)).json();
  assert.equal(db.inbox(fixture.thread)[0].receipt, send.receipt);
  assert.deepEqual(db.inbox('other'), []);
  const newer = { ...exportData, records: { 'terrain/v2': { note: 'Second' } } };
  assert.equal((await request(path, 'PUT', newer)).status, 200);
  const replay = Object.fromEntries(Object.entries(exportData).reverse());
  assert.deepEqual(await (await request(path, 'POST', replay)).json(), send);
  assert.deepEqual(await (await request(path)).json(), newer);
  assert.equal((await request(path, 'PUT', { ...newer, review: 'other' })).status, 409);
  assert.equal((await request(path, 'PUT', { review: 'bad' })).status, 400);
  assert.deepEqual(db.feedback(item), exportData);
  assert.equal(db.inbox().length, 1);
  const refreshed = db.publish({ ...fixture, title: 'Newer' });
  assert.deepEqual(db.feedback(refreshed), null);
  await request(path, 'POST', newer);
  assert.equal(db.inbox().length, 2);
  const args = ['feedback', item.id, '--revision', item.revision, '--receipt', send.receipt];
  const out = join(home, 'review.decisions.json');
  cli(home, ...args, '--out', out);
  assert.deepEqual(JSON.parse(readFileSync(out)), exportData);
  assert.throws(() => cli(home, ...args, '--out', out), /EEXIST/);
  assert.deepEqual(JSON.parse(cli(home, 'feedback', item.id, '--revision', item.revision)), newer);
  assert.deepEqual(JSON.parse(cli(home, 'feedback', item.id)), null);
});
void test('report notes and mockup seed survive a server restart', async (t) => {
  const { db, home, request } = await setup(t);
  const mock = db.publish({ ...fixture, seed: exportData });
  assert.deepEqual(db.draft(mock), exportData);
  assert.deepEqual(db.inbox(), []);
  const item = db.publish({ ...fixture, id: 'report', kind: 'report' });
  const path = route(item) + '/feedback';
  assert.equal((await request(path, 'PUT', exportData)).status, 400);
  assert.equal((await request(path, 'POST', { note: 'Needs labels.' })).status, 200);
  const reopened = new Registry(home);
  try {
    assert.deepEqual(reopened.feedback(item), { note: 'Needs labels.' });
  } finally {
    reopened.close();
  }
});
void test('only declared app APIs see requests and the device credentials stay private', async (t) => {
  const received = [];
  const port = await listen(
    t,
    createServer((req, res) => {
      received.push({ headers: req.headers, path: req.url });
      if (req.url === '/api/redirect') {
        res.writeHead(302, { location: 'http://example.com/' });
      }
      res.end('valid');
    }),
  );
  const { db, request } = await setup(t, port);
  const web = { ...fixture, id: 'weather', kind: 'web', upstream: 'weather.localhost' };
  assert.throws(() => db.publish({ ...web, upstream: 'example.com' }));
  const app = db.publish(web);
  const path = route(app) + '/api/forecast?day=4';
  assert.equal(await (await request(path, 'GET', undefined, { cookie: 'secret' })).text(), 'valid');
  assert.equal(received[0].headers.host, 'weather.localhost');
  assert.equal(received[0].path, '/api/forecast?day=4');
  assert(!received[0].headers.authorization && !received[0].headers.cookie);
  assert.equal((await request(route(app) + '/api/redirect')).status, 502);
  assert.equal((await request(path, 'POST')).status, 405);
  assert.equal((await request(route(db.publish(fixture)) + '/api/forecast')).status, 404);
  assert.equal(received.length, 2);
});
void test('pack static assets only, reject private files, symlinks and broken reviews', async (t) => {
  const dir = folder(t);
  const root = join(dir, '.cloudflare/output/v1/workers/default/assets');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(dir, 'server.js'), 'secret');
  writeFileSync(join(root, 'index.html'), 'web');
  writeFileSync(join(root, '.env'), 'private');
  writeFileSync(join(root, 'bundle.js.map'), 'source map');
  const result = await pack(dir, { kind: 'web' });
  assert.deepEqual(Object.keys(result.files), ['index.html']);
  symlinkSync(join(dir, 'server.js'), join(root, 'link'));
  await assert.rejects(pack(dir, {}), /regular file/);
  await assert.rejects(pack(join(root, 'index.html'), { kind: 'mockup' }), /Apollo/);
  const native = join(dir, 'app.js');
  writeFileSync(native, 'hello');
  assert.equal(JSON.parse(cli(dir, 'publish', native, '--title', 'Hello')).kind, 'native');
  const report = join(dir, 'summary.html');
  writeFileSync(report, 'summary');
  assert.equal(JSON.parse(cli(dir, 'publish', report)).kind, 'report');
});

void test('A → B → A is a new send, while retrying A cannot replace a newer draft', async (t) => {
  const { db, home, request } = await setup(t);
  const item = db.publish({ ...fixture, kind: 'report' });
  const path = route(item) + '/feedback';
  const submit = (note, key) => request(path, 'POST', { note }, { 'Idempotency-Key': key });
  const first = await (await submit('A', '1')).json();
  await submit('B', '2');
  const third = await (await submit('A', '3')).json();
  assert.notEqual(first.receipt, third.receipt);
  assert.deepEqual(db.feedback(item), { note: 'A' });
  await request(path, 'PUT', { note: 'draft' });
  assert.deepEqual(await (await submit('A', '3')).json(), third);
  assert.deepEqual(db.draft(item), { note: 'draft' });
  assert.equal((await submit('different', '3')).status, 409);
  assert.equal(db.inbox().length, 3);
  db.publish({ ...fixture, kind: 'report', title: 'Replacement' });
  assert.deepEqual(JSON.parse(cli(home, 'feedback', item.id, '--receipt', first.receipt)), {
    note: 'A',
  });
});

void test('archive hides apps and blocks their API until restored, without deleting releases', async (t) => {
  const { db, request } = await setup(t);
  const item = db.publish({ ...fixture, kind: 'web', upstream: 'january.localhost' });
  assert.equal((await request(route(item) + '/archive', 'POST', {})).status, 200);
  assert.equal(db.catalog().items.length, 0);
  assert.deepEqual((await (await request('/v1/archive')).json()).items, [item]);
  assert.equal((await request(route(item) + '/api/forecast')).status, 410);
  const update = db.publish({ ...fixture, kind: 'web', title: 'February' });
  assert.equal((await request(route(item) + '/restore', 'POST', {})).status, 400);
  assert.equal(db.catalog().items.length, 0);
  assert.equal((await request(route(update) + '/restore', 'POST', {})).status, 200);
  assert.deepEqual(db.catalog().items, [update]);
});

void test('direct messages retry with one receipt and track the relay independently', async (t) => {
  const { db, request } = await setup(t);
  const sealed = Buffer.alloc(48, 7).toString('base64');
  assert.equal((await request('/v1/messages', 'POST', { text: 'plain' })).status, 400);
  const post = async () => (await request('/v1/messages', 'POST', { sealed })).json();
  const { receipt } = await post();
  assert.match(receipt, /^[0-9a-f]{64}$/);
  assert.deepEqual(await post(), { receipt });
  assert.equal(db.pending().length, 1);
  assert.equal(db.inbox().length, 0);
  const read = async () => (await request('/v1/messages/' + receipt)).json();
  assert.deepEqual(await read(), { state: 'received' });
  db.acknowledge(receipt, 'queued');
  assert.deepEqual(await read(), { state: 'queued' });
  db.acknowledge(receipt, 'started');
  db.acknowledge(receipt, 'queued');
  assert.deepEqual(await read(), { state: 'started' });
  assert.deepEqual(await post(), { receipt });
  assert.deepEqual(db.pending(), []);
});

void test('app artwork is private, cacheable by digest and independent of the release', async (t) => {
  const { db, request } = await setup(t);
  const item = db.publish({
    ...fixture,
    files: { 'index.js': 'Zg==' },
    id: 'packing',
    kind: 'native',
  });
  const { items } = await (await request('/v1/catalog')).json();
  const { createHash } = await import('node:crypto');
  const path = route(item) + '/icon';
  assert.equal((await request(path, 'GET', undefined, { authorization: '' })).status, 401);
  const response = await request(path);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(
    items[0].artwork,
    createHash('sha256')
      .update(Buffer.from(await response.arrayBuffer()))
      .digest('hex'),
  );
  assert.equal(item.revision, items[0].revision);
  const noArtwork = db.publish({ ...fixture, id: 'packing' });
  assert.equal((await request(route(noArtwork) + '/icon')).status, 404);
});

void test('personal libraries, deliveries and shared installs enforce membership on every read', async (t) => {
  const { db, request } = await setup(t);
  const { createHash } = await import('node:crypto');
  const { gleamInstallation } = await import('../fate.mjs');
  const token = 'g1_' + '5'.repeat(64);
  const device = createHash('sha256').update(token).digest('hex');
  const headers = {
    Authorization: 'Bearer ' + token,
    'x-gleam-agent': 'primary',
    'x-gleam-context-version': '1',
    'x-gleam-role': 'PUBLISH',
  };
  const read = (path) => request('/v1/' + path, 'GET', undefined, headers);
  const other = db.addAgent('second', 'alex', 'studio');
  assert.throws(() => db.addAgent('third', 'alex', 'personal'));
  other.pairing('register', { id: device, mode: 'control' });
  assert.throws(() => db.pairing('register', { id: device, mode: 'control' }));
  assert.equal(
    (await request('/v1/catalog', 'GET', undefined, { Authorization: 'Bearer ' + token })).status,
    426,
  );
  const review = { ...fixture, kind: 'report' };
  const first = db.publish(review);
  assert.equal((await read('items/' + first.id + '/' + first.revision + '/bundle')).status, 404);
  const second = other.publish(review);
  assert.equal(first.revision, second.revision);
  const a = db.save(first, { note: 'one' }, true, 'same');
  const b = other.save(second, { note: 'two' }, true, 'same');
  assert.notEqual(a.receipt, b.receipt);
  assert.deepEqual(db.draft(first), { note: 'one' });
  assert.deepEqual(other.draft(second), { note: 'two' });
  assert.equal(other.feedback({ id: first.id, receipt: a.receipt }), null);
  assert.deepEqual(
    other.pending().map((x) => x.receipt),
    [b.receipt],
  );
  assert.throws(() => other.acknowledge(a.receipt, 'started'));
  assert.equal(other.inbox().length, 1);
  const sealed = 'A'.repeat(64);
  const one = db.message({ sealed });
  const two = other.message({ sealed });
  assert.notEqual(one.receipt, two.receipt);
  assert.throws(() => db.messageState(two.receipt));
  assert.throws(() => db.acknowledge(two.receipt, 'started'));
  other.directory(JSON.stringify({ [device]: 'second' }));
  db.directory(JSON.stringify({ [device]: 'first' }));
  assert.deepEqual(await (await read('threads')).json(), { sealed: 'second' });
  other.archive(second.id, second.revision, true);
  assert.equal(db.catalog().items.length, 1);
  assert.equal((await (await read('catalog')).json()).items.length, 0);
  const app = db.publish({ ...fixture, id: 'snow', kind: 'web', upstream: 'snow.localhost' });
  assert.throws(() => db.install('family', 'snow', 'second'));
  db.membership('family', 'alex');
  assert.throws(() => db.install('family', first.id, 'second'));
  const copy = db.install('family', 'snow', 'second');
  assert.equal(copy.installation.application, app.installation.application);
  assert.notEqual(copy.installation.id, app.installation.id);
  assert.deepEqual(
    gleamInstallation({ gleamInstallation: { ...copy.installation, token: 'private' } }),
    copy.installation,
  );
  assert.throws(() => db.publish({ ...fixture, manifestVersion: 2 }));
  assert.throws(() => db.publish({ ...fixture, dataScope: 'shared' }));
  assert.throws(() => other.publish({ ...fixture, id: 'snow' }));
  const path = 'items/snow/' + copy.revision + '/';
  const list = await (await read('catalog')).json();
  assert.deepEqual(list.context, other.context);
  assert.deepEqual(list.items, [copy]);
  assert.equal((await read(path + 'bundle')).status, 200);
  assert.equal((await read(path + 'api/private')).status, 404);
  db.membership('family', 'alex', false);
  assert.equal((await read(path + 'bundle')).status, 404);
  assert.throws(() => other.bundle(copy));
  assert.deepEqual(other.catalog().items, []);
  other.pairing('unpair', { id: device });
  assert.equal((await read('catalog')).status, 401);
});

void test('opening a pre-scope database twice preserves the owner’s existing state', (t) => {
  const home = folder(t);
  const db = new Registry(home);
  const item = db.publish({ ...fixture, kind: 'report' });
  db.archive(item.id, item.revision, true);
  const { receipt } = db.save(item, { note: 'offline' }, true, 'once');
  const phone = 'a'.repeat(64);
  db.pairing('register', { id: phone, mode: 'read' });
  const message = db.message({ sealed: 'B'.repeat(64) });
  db.db.exec(
    'DROP TABLE message_routes; DROP TABLE bindings; DROP TABLE installations; DROP TABLE agents; DROP TABLE members; DROP TABLE spaces; DROP TABLE identities; DROP TABLE directories; DROP TABLE gleam_schema;',
  );
  db.close();
  for (const attempt of [1, 2]) {
    const reopened = new Registry(home);
    assert.equal(reopened.forDevice(phone).authorizeDevice(phone, 'GET', '/v1/catalog'), 'read');
    assert.deepEqual(reopened.catalog(true).items, [item]);
    assert.equal(reopened.save(item, { note: 'offline' }, true, 'once').receipt, receipt);
    assert.deepEqual(
      reopened.pending().map((x) => x.receipt),
      [receipt, message.receipt],
      String(attempt),
    );
    reopened.close();
  }
});
