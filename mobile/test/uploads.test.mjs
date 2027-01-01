import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChatSession } from '../chat.mjs';
import { Registry } from '../registry.mjs';
import { deliver } from '../relay.mjs';
import { Routes } from '../routes.mjs';
import { parseUploads, receiveUpload, resolveUploads } from '../uploads.mjs';

function seal(key, purpose, value) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(purpose));
  return Buffer.concat([
    nonce,
    cipher.update(JSON.stringify(value)),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64');
}
function manifest(bytes, name) {
  return { id: createHash('sha256').update(bytes).digest('hex'), name, size: bytes.length };
}

void test('only the controlling phone can stage files and interrupted uploads resume after a relay restart', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gleam-upload-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const key = randomBytes(32);
  const bytes = randomBytes(65_537);
  const file = manifest(bytes, 'Trip.mov');
  const send = async (payload, readonly = false) => {
    const session = new ChatSession(key);
    session.upload = (key, f) => receiveUpload(root, key, f);
    const id = randomUUID();
    const sealed = seal(key, 'gleam-chat-v1', {
      action: 'upload',
      id,
      thread: 'directory',
      time: Date.now(),
      upload: payload,
    });
    assert.ok(sealed.length <= 131_072);
    const result = Buffer.from(await session.handle(sealed, assert.fail, key, readonly), 'base64');
    const cipher = createDecipheriv('aes-256-gcm', key, result.subarray(0, 12));
    cipher.setAAD(Buffer.from('gleam-page-v1'));
    cipher.setAuthTag(result.subarray(-16));
    const reply = JSON.parse(
      Buffer.concat([cipher.update(result.subarray(12, -16)), cipher.final()]),
    );
    assert.equal(reply.id, id);
    return reply;
  };
  const last = { ...file, data: bytes.subarray(65_536).toString('base64'), index: 1 };
  assert.ok((await send(last, true)).error);
  assert.deepEqual((await send(file)).received, []);
  await send(last);
  await send(last);
  assert.deepEqual((await send(file)).received, [1]);
  assert.ok((await send({ ...file, finish: true })).error);
  await assert.rejects(resolveUploads(root, key, [file]));
  await send({ ...file, data: bytes.subarray(0, 65_536).toString('base64'), index: 0 });
  assert.ok((await send({ ...file, finish: true })).uploaded);
  assert.ok((await send(file)).uploaded);
  await assert.rejects(resolveUploads(root, randomBytes(32), [file]));
  const { links } = await resolveUploads(root, key, [file]);
  assert.deepEqual(await readFile(links[0].split('<')[1].split('>')[0]), bytes);
  assert.ok((await send({ ...file, name: '../outside' })).error);
  assert.throws(() => parseUploads(JSON.stringify(Array(9).fill(file))));
  const wrong = { ...file, id: '0'.repeat(64), size: 1 };
  await send({ ...wrong, data: 'AQ==', index: 0 });
  assert.ok((await send({ ...wrong, finish: true })).error);
  await assert.rejects(resolveUploads(root, key, [wrong]));
});

void test('images reach Codex and Claude as image inputs alongside video links', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gleam-upload-'));
  const db = new Registry(root);
  const routes = new Routes(root);
  t.after(async () => {
    routes.close();
    db.close();
    await rm(root, { force: true, recursive: true });
  });
  const key = randomBytes(32);
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const movie = randomBytes(42);
  const files = [];
  for (const [bytes, name] of [
    [image, 'Photo.png'],
    [movie, 'Movie.mp4'],
  ]) {
    const f = manifest(bytes, name);
    files.push(f);
    await receiveUpload(root, key, { ...f, data: bytes.toString('base64'), index: 0 });
    await receiveUpload(root, key, { ...f, finish: true });
  }
  const send = (thread, text = 'Compare') => {
    const sealed = seal(key, 'gleam-message-v1', { text, thread, uploads: JSON.stringify(files) });
    return { receipt: db.message({ sealed }).receipt, sealed };
  };
  const thread = randomUUID();
  const event = send(thread);
  const rpc = async (method, params) => {
    if (method === 'thread/list') {
      return { data: [{ id: thread }] };
    }
    if (method === 'thread/read') {
      return { thread: { id: thread, status: { type: 'active' } } };
    }
    if (method === 'thread/queue/add') {
      assert.equal(params.input[1].type, 'localImage');
      assert.deepEqual(await readFile(params.input[1].path), image);
      assert.match(params.input[0].text, /^Compare\n\n\[Movie\.mp4\]/);
      return {};
    }
    return { data: [] };
  };
  assert.equal(await deliver(routes, event, rpc, key), 'queued');
  const id = 'claude:' + thread;
  let calls = 0;
  const claude = async (method, params) => {
    if (method === 'list') {
      return { threads: [{ id }] };
    }
    assert.equal(method, 'phoneSend');
    calls++;
    assert.deepEqual(await readFile(params.images[0]), image);
    if (calls === 1) {
      assert.match(params.text, /Movie\.mp4/);
    } else {
      assert.equal(params.text, 'Photo.png');
    }
  };
  const request = send(id);
  assert.equal(await deliver(routes, request, assert.fail, key, claude), 'started');
  assert.equal(await deliver(routes, request, assert.fail, key, claude), 'started');
  assert.equal(calls, 1);
  files.pop();
  assert.equal(await deliver(routes, send(id, ''), assert.fail, key, claude), 'started');
  assert.equal(calls, 2);
});
