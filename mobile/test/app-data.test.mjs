import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { test } from 'node:test';
import { exchange, liveRequest } from '../app-data.mjs';
import { Routes } from '../routes.mjs';

void test('live data stays scoped to the app conversation and returns only after acknowledgment', async (t) => {
  const dir = mkdtempSync('/tmp/gleam-live-');
  const routes = new Routes(dir);
  t.after(() => {
    routes.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const thread = randomUUID(),
    app = 'packing',
    version = 'a'.repeat(64);
  routes.bind('b'.repeat(64), thread, app);
  const change = JSON.stringify({ 'items.v1': [{ name: 'Goggles' }] });
  const result = liveRequest(dir, app, thread, version, change);

  assert.deepEqual(await exchange(routes, { app: 'other', thread }), {});
  assert.deepEqual(await exchange(routes, { app, thread: randomUUID() }), {});
  const { job } = await exchange(routes, { app, thread });
  assert.equal(job.change, change);
  assert.equal(job.version, version);
  // Reading the pending change must not consume it before its matching acknowledgement.
  assert.deepEqual(await exchange(routes, { app, thread }), { job });
  await exchange(routes, {
    app,
    reply: { id: job.id, value: change, version: 'c'.repeat(64) },
    thread,
  });
  assert.deepEqual(await result, { data: JSON.parse(change), version: 'c'.repeat(64) });
});
