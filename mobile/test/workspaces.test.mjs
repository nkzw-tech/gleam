import assert from 'node:assert/strict';
import { createHash, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { scope } from '../../agent/machines.ts';
import { messageReceipt } from '../catalog.mjs';
import { ChatSession } from '../chat.mjs';
import { deliver } from '../relay.mjs';
import { Routes } from '../routes.mjs';
import { receiveUpload } from '../uploads.mjs';
import { phoneMachines } from '../workspacePhone.mjs';

const key = randomBytes(32);
function seal(payload, purpose) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(purpose));
  return Buffer.concat([iv, c.update(JSON.stringify(payload)), c.final(), c.getAuthTag()]).toString(
    'base64',
  );
}
function fixture() {
  const id = randomUUID();
  const projectId = scope(id, randomUUID());
  const thread = scope(id, randomUUID());
  const machine = {
    icon: 'mini',
    id,
    models: [{ efforts: [], id: 'codex' }],
    name: 'Remote',
    online: true,
    phone: 'control',
    projects: [{ folders: ['/fixture'], id: projectId, name: 'Test' }],
    requests: [],
    threads: [{ id: thread, projectId, title: 'Remote chat', updatedAt: 1000 }],
  };
  const session = new ChatSession(key, assert.fail);
  const hub = { call: assert.fail, reload() {}, views: () => [machine] };
  session.hub = hub;
  async function query(payload, readOnly = false) {
    const output = await session.handle(
      seal({ id: randomUUID(), thread, time: Date.now(), ...payload }, 'gleam-chat-v1'),
      assert.fail,
      key,
      readOnly,
    );
    const data = Buffer.from(output, 'base64');
    const c = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    c.setAAD(Buffer.from('gleam-page-v1'));
    c.setAuthTag(data.subarray(-16));
    return JSON.parse(Buffer.concat([c.update(data.subarray(12, -16)), c.final()]).toString());
  }
  return { hub, machine, projectId, query, session, thread };
}

void test('remote chat pages stream by scoped ID and never resolve links against the gateway', async () => {
  const { hub, machine, query, session, thread } = fixture();
  const row = { id: 'a', text: 'Hi', turnId: 'turn', type: 'assistant' };
  hub.call = async (method, params) => {
    assert.equal(method, 'read');
    assert.equal(params.threadId, thread);
    return {
      active: true,
      id: thread,
      items: [{ ...row, id: 'b', text: '[Local](/tmp/example.html)' }, row],
    };
  };
  const delta = (text) => session.workspaceEvent({ ...row, text, threadId: thread, type: 'delta' });
  delta('Hi');
  const snapshot = await query({ subscribe: true });
  assert.equal(snapshot.items[0].previews, undefined);
  delta(' there');
  assert.equal((await query({ listen: snapshot.live })).append, ' there');
  machine.phone = 'read';
  assert((await query({ action: 'archive' })).error);
  assert((await query({})).items);
  machine.phone = 'off';
  assert((await query({})).error);
  assert.deepEqual(phoneMachines([machine]).machines, []);
});

void test('approval is bound to its workspace, thread and device permissions', async () => {
  const { hub, machine, query, thread } = fixture();
  const id = scope(machine.id, 'req');
  machine.requests = [{ id, kind: 'approval', questions: [], threadId: thread }];
  let answered = 0;
  hub.call = async (method, params) => {
    assert.equal(method, 'respond');
    assert.deepEqual(params, { approve: true, id });
    answered++;
  };
  const action = { action: 'respond', approve: true, requestID: id };
  assert((await query(action, true)).error);
  assert((await query({ ...action, requestID: 'req' })).error);
  assert((await query(action)).accepted);
  assert.equal(answered, 1);
});

void test('remote creation and lost send acknowledgement recover without replay', async (t) => {
  const { hub, machine, projectId, thread } = fixture();
  const dir = mkdtempSync(join(tmpdir(), 'gleam-workspace-'));
  const routes = new Routes(dir);
  t.after(() => {
    routes.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const sealed = seal(
    { model: 'codex', text: 'hello', thread: 'new:' + projectId },
    'gleam-message-v1',
  );
  const receipt = messageReceipt('primary', sealed);
  const submit = () =>
    deliver(routes, { receipt, sealed }, assert.fail, key, undefined, undefined, undefined, hub);
  let sent = 0,
    created = 0;
  hub.call = async (method, p) => {
    if (method === 'create') {
      assert.equal(p.projectId, projectId);
      created++;
      return { id: thread };
    }
    assert.equal(p.threadId, thread);
    if (method === 'send') {
      sent++;
      assert.equal(p.clientUserMessageId, 'gleam-' + receipt);
      throw Error('Lost reply');
    }
    if (method === 'read') {
      return { items: [{ clientId: 'gleam-' + receipt, type: 'user' }] };
    }
    if (method === 'queue') {
      return [];
    }
    assert.fail(method);
  };
  machine.online = false;
  await assert.rejects(submit, /offline/);
  machine.online = true;
  await assert.rejects(submit, /Lost reply/);
  assert.equal(routes.created(receipt), thread);
  assert.equal(await submit(), 'started');
  assert.equal(await submit(), 'started');
  assert.equal(sent, 1);
  assert.equal(created, 1);
});

void test('remote projects keep explicit links and account limits separate without exposing SSH targets', () => {
  const { machine, projectId, thread } = fixture();
  const linkedTo = randomUUID();
  machine.links = { [projectId]: linkedTo };
  machine.host = 'private.invalid';
  machine.usage = { primary: { minutes: 60, remaining: 55, reset: null } };
  const directory = phoneMachines([machine]);
  assert.equal(directory.projects[0].linkedTo, linkedTo);
  assert.equal(directory.threads[0].id, thread);
  assert.equal(directory.machines[0].usage.codex.primary.remaining, 55);
  assert.equal(JSON.stringify(directory).includes(machine.host), false);
  machine.paused = true;
  assert.equal(phoneMachines([machine]).projects.length, 0);
});

void test('Claude remote history pages and control-only changes stay on the originating workspace', async () => {
  const { hub, machine, query } = fixture();
  const thread = scope(machine.id, 'claude:' + randomUUID());
  machine.threads = [{ cwd: '/fixture', id: thread }];
  const items = Array.from({ length: 47 }, (_, i) => ({
    id: String(i),
    text: 'Reply',
    turnId: String(i),
    type: 'assistant',
  }));
  hub.call = async (method, params) => {
    assert.equal(params.threadId, thread);
    if (method === 'review') {
      assert.equal(params.method, 'changes');
      return { files: 3 };
    }
    assert.equal(method, 'read');
    return { active: false, items };
  };
  const first = await query({ thread });
  assert.equal(first.items.length, 40);
  const previous = await query({ cursor: first.cursor, thread });
  assert.equal(previous.items.length, 7);
  assert.equal((await query({ action: 'changes', thread })).changes.files, 3);
  machine.phone = 'read';
  assert.equal((await query({ thread })).canReviewChanges, false);
  assert((await query({ action: 'changes', thread })).error);
});

void test('remote mockups use scoped handles for preview, review markers and conditional edits', async () => {
  const { hub, machine, query, session, thread } = fixture();
  machine.reviewRoots = ['/remote/reviews'];
  const path = '/remote/reviews/report.html';
  hub.call = async () => ({
    active: false,
    items: [{ id: 'i', text: '[Review](' + path + ')', turnId: 't', type: 'assistant' }],
  });
  hub.resource = async (id, method, params) => {
    assert.equal(id, thread);
    assert.equal(method, 'artifact');
    assert.equal(params.path, path);
    if (params.action === 'sync') {
      assert.equal(params.sync.body, 'choice');
      return { version: 'saved' };
    }
    return { chunk: 'data', version: 'v' };
  };
  const snapshot = await query({ richMedia: true });
  const preview = snapshot.items[0].previews[0].id;
  assert(!JSON.stringify(snapshot).includes(path));
  session.workspaceEvent({
    reviews: [{ label: 'Review', path, remaining: null, revision: 'v' }],
    threadId: thread,
    type: 'reviewIndex',
  });
  const threads = [{ id: thread }];
  session.shareReviews(threads);
  assert.equal(threads[0].mockups[0].id, preview);
  assert.equal((await query({ action: 'preview', preview })).chunk, 'data');
  const write = { action: 'reviewChoices', choiceBody: 'choice', preview, version: 'v' };
  assert.equal((await query(write)).version, 'saved');
  machine.phone = 'read';
  assert((await query(write)).error);
  assert.equal((await query({ action: 'preview', preview })).chunk, 'data');
  assert((await query({ action: 'preview', preview: 'a'.repeat(64) })).error);
});

void test('phone forwarding verifies files before sending and keeps the gateway path private', async (t) => {
  const { hub, machine, thread } = fixture();
  const home = mkdtempSync(join(tmpdir(), 'gleam-attachments-'));
  const routes = new Routes(home);
  t.after(() => {
    routes.close();
    rmSync(home, { force: true, recursive: true });
  });
  const bytes = randomBytes(1234);
  const file = {
    id: createHash('sha256').update(bytes).digest('hex'),
    name: 'Photo.png',
    size: bytes.length,
  };
  const sealed = seal(
    { text: 'check', thread, uploads: JSON.stringify([file]) },
    'gleam-message-v1',
  );
  const receipt = messageReceipt('primary', sealed);
  const send = () =>
    deliver(routes, { receipt, sealed }, assert.fail, key, undefined, undefined, undefined, hub);
  await assert.rejects(send(), /Missing attachment/);
  await receiveUpload(home, key, { ...file, data: bytes.toString('base64'), index: 0 });
  await receiveUpload(home, key, { ...file, finish: true });
  let transfers = 0;
  hub.upload = async (id, path) => {
    assert.equal(id, thread);
    assert.deepEqual(readFileSync(path), bytes);
    transfers++;
    return file;
  };
  hub.call = async (method, p) => {
    assert.equal(method, 'send');
    assert.equal(p.threadId, thread);
    assert.deepEqual(p.uploads, [file]);
    assert.ok(!JSON.stringify(p).includes(home));
  };
  assert.equal(await send(), 'started');
  assert.equal(await send(), 'started');
  assert.equal(transfers, 1);
  machine.phone = 'read';
  const blocked = seal(
    { text: 'blocked', thread, uploads: JSON.stringify([file]) },
    'gleam-message-v1',
  );
  await assert.rejects(
    deliver(
      routes,
      { receipt: messageReceipt('primary', blocked), sealed: blocked },
      assert.fail,
      key,
      undefined,
      undefined,
      undefined,
      hub,
    ),
  );
  assert.equal(transfers, 1);
});

void test('a forwarded preview installs without a gateway file and opens its original chat', async (t) => {
  const { hub, machine, query, session, thread } = fixture();
  const dir = mkdtempSync(join(tmpdir(), 'gleam-snapshot-'));
  const routes = new Routes(dir);
  t.after(() => {
    routes.close();
    rmSync(dir, { force: true, recursive: true });
  });
  machine.reviewRoots = ['/remote/reviews'];
  const path = '/remote/reviews/app.html';
  const version = 'a'.repeat(64);
  hub.call = async () => ({
    active: false,
    items: [{ id: 'i', text: '[App](' + path + ')', turnId: 't', type: 'assistant' }],
  });
  hub.resource = async (id, method, params) => {
    assert.equal(id, thread);
    assert.equal(params.path, path);
    if (params.action !== 'snapshot') {
      return {};
    }
    assert.equal(params.version, version);
    return { html: '<title>Snow</title>', name: 'app.html', version };
  };
  const preview = (await query({ richMedia: true })).items[0].previews[0].id;
  const request = { action: 'addApp', preview, version };
  const env = {
    ...process.env,
    GLEAM_HOME: dir,
    GLEAM_RELAY_HOME: dir,
    GLEAM_REMOTE: '',
    GLEAM_VOID_HOME: join(dir, 'void'),
    HOME: dir,
  };
  const { execFileSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const publish = (input) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          fileURLToPath(new URL('../cli.mjs', import.meta.url)),
          'publish',
          '--from-chat',
          '--local',
          '--thread',
          thread,
          '--version',
          version,
          '--snapshot',
        ],
        { env, input: JSON.stringify(input), stdio: 'pipe' },
      ),
    );
  session.installPreview = async (id, stamp, snapshot) => {
    assert.equal(id, thread);
    assert.equal(stamp, version);
    assert.equal(snapshot.sourceID, preview);
    assert.throws(() => publish({ ...snapshot, version: 'f'.repeat(64) }));
    const app = publish(snapshot);
    return { installedApp: { id: app.id, revision: app.revision } };
  };
  assert((await query(request, true)).error);
  machine.phone = 'read';
  assert((await query(request)).error);
  machine.phone = 'control';
  const { installedApp } = await query(request);
  assert.equal(installedApp.id, 'chat-' + preview.slice(0, 24));
  assert.equal(routes.origins()[installedApp.id + ':' + installedApp.revision], thread);
  const sealed = seal(
    { appRevision: installedApp.revision, text: 'Change it', thread },
    'gleam-message-v1',
  );
  const receipt = messageReceipt('primary', sealed);
  hub.call = async (method, params) => {
    assert.equal(method, 'send');
    assert.equal(params.threadId, thread);
    assert.deepEqual(params.app, installedApp);
  };
  assert.equal(
    await deliver(
      routes,
      { receipt, sealed },
      assert.fail,
      key,
      undefined,
      undefined,
      undefined,
      hub,
    ),
    'started',
  );
  assert.deepEqual(routes.turnContext(thread, 'gleam-' + receipt).app, installedApp);
});

void test('a paired phone recovers a forwarded preview on an older page after restart', async () => {
  const { hub, machine, query, thread } = fixture();
  machine.reviewRoots = ['/remote/reviews'];
  const path = '/remote/reviews/plan.html';
  const { previewID } = await import('../phone-links.mjs');
  const preview = previewID(thread, path);
  let reads = 0;
  hub.call = async (method, input) => {
    assert.equal(input.threadId, thread);
    reads++;
    if (method === 'read') {
      return { cursor: 'earlier', items: [] };
    }
    assert.equal(method, 'history');
    assert.equal(input.cursor, 'earlier');
    return { cursor: 'earlier', items: [{ text: '[Plan](' + path + ')', type: 'assistant' }] };
  };
  hub.resource = async (id, kind, params) => {
    assert.equal(id, thread);
    assert.equal(kind, 'artifact');
    assert.equal(params.action, 'read');
    assert.equal(params.path, path);
    return { chunk: 'old preview' };
  };
  assert.equal((await query({ action: 'preview', preview }, true)).chunk, 'old preview');
  assert.equal(reads, 2);
  assert((await query({ action: 'reviewChoices', choiceBody: 'test', preview }, true)).error);
  assert((await query({ action: 'preview', preview: 'a'.repeat(64) }, true)).error);
  assert.equal(reads, 4);
});

void test('forwarding retries a busy turn only after refusal and reconciles older receipts without replay', async (t) => {
  const { hub, thread } = fixture();
  const dir = mkdtempSync(join(tmpdir(), 'gleam-delivery-'));
  const routes = new Routes(dir);
  t.after(() => {
    routes.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const send = (text) => {
    const sealed = seal({ text, thread }, 'gleam-message-v1');
    const receipt = messageReceipt('primary', sealed);
    return {
      receipt,
      submit: () =>
        deliver(
          routes,
          { receipt, sealed },
          assert.fail,
          key,
          undefined,
          undefined,
          undefined,
          hub,
        ),
    };
  };
  const busy = send('busy'),
    invalid = send('invalid');
  const calls = [];
  let attempts = 0;
  hub.call = async (method, params) => {
    calls.push(method);
    if (method === 'send') {
      if (params.text === 'invalid') {
        throw Object.assign(Error('Invalid input', { cause: 'rpc-rejected' }), { code: -32_602 });
      }
      if (!attempts++) {
        throw Error('Busy', { cause: 'rpc-rejected' });
      }
      throw Error('Lost reply');
    }
    if (method === 'queue') {
      return [];
    }
    if (method === 'read') {
      return { cursor: 'earlier', items: [] };
    }
    if (method === 'history') {
      return { items: [{ clientId: 'gleam-' + busy.receipt, type: 'user' }] };
    }
    assert.fail(method);
  };
  await assert.rejects(busy.submit(), /Busy/);
  assert.equal(routes.state(busy.receipt), 'ready');
  await assert.rejects(busy.submit(), /Lost reply/);
  assert.equal(routes.state(busy.receipt), 'sending');
  assert.equal(await busy.submit(), 'started');
  assert.deepEqual(calls, ['send', 'send', 'queue', 'read', 'history']);
  await assert.rejects(invalid.submit(), /Invalid input/);
  assert.equal(routes.state(invalid.receipt), 'rejected');
});
