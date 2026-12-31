// A background history disconnect must not affect the live thread transport.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { WebSocketServer } from 'ws';
import { launchTestApp } from './test-app.mjs';
const root = resolve(import.meta.dirname, '..');
const temp = await realpath(
  await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'gs-')),
);
const control = join(temp, 'app-server-control');
await mkdir(control);
const server = createServer();
const sockets = new WebSocketServer({ server });
let writer;
const dropped = Promise.withResolvers();
let oversized = 0;
let searches = 0;
const turns = [];
const hovered = Promise.withResolvers();
let historyReads = 0;
let metadataReads = 0;
let finished = false;
const review = join(temp, 'profile', 'reviews', 'phone review.html');
sockets.on('connection', (socket, req) => {
  writer ??= socket;
  const fixture = spawn(process.execPath, ['codex/fixture.mjs'], {
    cwd: root,
    env: { GLEAM_TEST_PROJECT: temp, GLEAM_TEST_SIBLINGS: '2' },
  });
  socket.on('close', () => fixture.kill());
  createInterface({ input: fixture.stdout }).on('line', (line) => socket.send(line));
  let catalog = false;
  socket.on('message', (raw) => {
    const { id, method, params } = JSON.parse(String(raw));
    // One phone turn finished before startup. The other finishes while connected.
    if (
      method === 'thread/turns/list' &&
      params.itemsView === 'full' &&
      params.limit === 8 &&
      (params.threadId === 'sibling-1' || (finished && params.threadId === 'sibling-0'))
    ) {
      const answer = {
        id: 'answer',
        text: '[Review mockups](<' + review + '>)',
        type: 'agentMessage',
      };
      socket.send(
        JSON.stringify({
          id,
          result: { data: [{ id: 'phone-turn', items: [answer], status: 'completed' }] },
        }),
      );
      return;
    }
    if (params?.threadId === 'sibling-0') {
      if (method === 'thread/read') {
        metadataReads++;
      }
      if (method === 'thread/turns/list' && params.itemsView === 'full' && params.limit === 30) {
        historyReads++;
        assert.equal(params.deferImages, true);
        hovered.resolve(() => fixture.stdin.write(String(raw) + '\n'));
        return;
      }
    }
    if (method === 'turn/start' || method === 'turn/steer') {
      turns.push(method);
    }
    if (method === 'thread/list' && params.includedThreadIds?.includes('phone-branch')) {
      const branch = {
        cwd: temp,
        id: 'phone-branch',
        name: 'Phone branch',
        projectId: 'example',
        status: { type: 'active' },
        updatedAt: Math.floor(Date.now() / 1000),
      };
      socket.send(JSON.stringify({ id, result: { data: [branch] } }));
      return;
    }
    if (method === 'thread/list' && socket !== writer) {
      searches++;
    }
    if (method === 'thread/list') {
      catalog = true;
    }
    if (
      method === 'thread/turns/list' &&
      params.threadId === 'welcome' &&
      params.itemsView === 'full' &&
      params.limit !== 8 &&
      oversized < 2
    ) {
      // Advertise a 101 MiB frame without allocating its payload.
      oversized++;
      const header = Buffer.alloc(10);
      header.writeUInt16BE(0x81_7f);
      header.writeBigUInt64BE(101n * 1024n * 1024n, 2);
      req.socket.write(header);
    } else if (
      socket !== writer &&
      method === 'thread/turns/list' &&
      params.threadId === 'welcome' &&
      params.itemsView === 'summary' &&
      catalog
    ) {
      dropped.resolve(params);
      socket.terminate();
    } else {
      fixture.stdin.write(String(raw) + '\n');
    }
  });
});
let app;
try {
  await mkdir(join(temp, 'profile', 'reviews'), { recursive: true });
  await writeFile(review, '<!-- nkzw-mockup-server -->');
  server.listen(join(control, 'app-server-control.sock'));
  await once(server, 'listening');
  app = await launchTestApp({
    args: [root],
    env: {
      CODEX_HOME: temp,
      GLEAM_DATA: join(temp, 'profile'),
      HOME: temp,
      PATH: process.env.PATH,
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  await page.locator('.prose').getByText('Ready to explore.').waitFor();
  await page.getByRole('button', { name: /Open mockup in Sibling 1/ }).waitFor();
  assert.equal(searches, 0);
  const field = page.locator('.threadSearch input');
  await field.fill('explore');
  const params = await Promise.race([
    dropped.promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('No independent history connection')), 8000).unref(),
    ),
  ]);
  assert.equal(params.itemsView, 'summary');
  assert.equal(params.deferImages, true);
  await field.fill('');
  assert.deepEqual(turns, []);
  await page.locator('.promptText [contenteditable=true]').first().click();
  await page.keyboard.insertText('Still here');
  await page.keyboard.press('Enter');
  await page.getByText('Received: Still here', { exact: true }).waitFor();
  assert.deepEqual(turns, ['turn/start']);
  assert.equal(oversized, 2);
  assert.equal(writer.readyState, 1);
  assert.equal(await page.getByRole('button', { name: 'Reconnect' }).count(), 0);
  // Turns started on iPhone can finish without a single item event on desktop.
  finished = true;
  for (const type of ['active', 'idle']) {
    writer.send(
      JSON.stringify({
        method: 'thread/status/changed',
        params: { status: { type }, threadId: 'sibling-0' },
      }),
    );
  }
  await page.getByRole('button', { name: /Open mockup in Sibling 0/ }).waitFor();
  assert.equal(historyReads, 0);
  assert.equal(metadataReads, 0);
  const row = page.locator('.navButton[title="Sibling 0"]');
  await row.hover();
  const release = await Promise.race([
    hovered.promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Missing hover prefetch')), 8000).unref(),
    ),
  ]);
  assert.equal(metadataReads, 0);
  await row.click();
  const opening = page.locator('.thinking[data-opening]');
  await opening.waitFor();
  const offset = await opening.evaluate((el) => {
    const label = el.getBoundingClientRect();
    const box = el.closest('.scroll').getBoundingClientRect();
    return Math.hypot(
      (label.left + label.right - box.left - box.right) / 2,
      (label.top + label.bottom - box.top - box.bottom) / 2,
    );
  });
  assert.ok(offset < 2, 'Loading label off center by ' + offset);
  release();
  await opening.waitFor({ state: 'hidden' });
  assert.equal(historyReads, 1);
  assert.equal(metadataReads, 1);
  assert.deepEqual(turns, ['turn/start']);
  // A branch discovered from the phone must be above the original, just
  // like a branch created in this window. This order goes back to the relay.
  const titles = page.locator('.navEntry .navButton[title]');
  const before = await titles.evaluateAll((rows) => rows.map((row) => row.title));
  assert(before.includes('Welcome'));
  writer.send(
    JSON.stringify({
      method: 'thread/status/changed',
      params: { status: { type: 'active' }, threadId: 'phone-branch' },
    }),
  );
  await page.locator('.navButton[title="Phone branch"]').waitFor();
  assert.deepEqual(await titles.evaluateAll((rows) => rows.map((row) => row.title)), [
    'Phone branch',
    ...before,
  ]);
  console.log('Search disconnect passed: the original session can still send and receive.');
} finally {
  await app?.close();
  for (const client of sockets.clients) {
    client.terminate();
  }
  sockets.close();
  server.close();
  await rm(temp, { force: true, recursive: true });
}
