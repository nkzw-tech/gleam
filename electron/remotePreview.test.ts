import assert from 'node:assert/strict';
import { mkdtemp, writeFile, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vite-plus/test';
import { RemoteArtifacts } from '../agent/remoteArtifacts.ts';
import { previewID } from '../mobile/phone-links.mjs';
import { Artifacts } from './artifacts.ts';

test('remote previews keep decisions, origins and authorization scoped to one chat and revision', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gleam-remote-')));
  const artifacts = new Artifacts([]);
  const worker = new RemoteArtifacts(root, () => {});
  const updates: Array<number | null> = [];
  const phone = new RemoteArtifacts(root, (event) => {
    if (event.type === 'reviewIndex') {
      for (const r of event.reviews) {
        if (r.path.endsWith('review.html')) {
          updates.push(r.remaining);
        }
      }
    }
  });
  const directory = () => phone.observe('list', { threads: [{ id: 'chat' }] }, {});
  try {
    const path = join(root, 'reviews', 'review.html');
    const alias = join(root, 'reviews', 'alias.html');
    const report = join(root, 'reviews', 'inline.html');
    await writeFile(path, '<!doctype html><head></head><!-- nkzw-mockup-server -->');
    await symlink(path, alias);
    const html =
      '<meta name="gleam-presentation" content="inline"><meta name="gleam-height" content="160">' +
      '🌊'.repeat(380_000);
    await writeFile(report, html);
    const item = {
      id: 'a',
      text: '[Review](' + path + ')\n[Alias](' + alias + ')\n[Inline](' + report + ')',
      turnId: 't',
      type: 'assistant' as const,
    };
    const desktopChat = 'ws:a4b717ec-fae4-47f0-b484-692d7dd79dd5:chat';
    const call = (params: unknown) => worker.call('chat', params);
    worker.observe(
      'read',
      { id: 'chat', items: [{ ...item, type: 'user' }] },
      { threadId: 'chat' },
    );
    await assert.rejects(call({ action: 'read', path }));
    worker.event({ item, threadId: 'chat', type: 'item' });
    await assert.rejects(worker.call('other', { action: 'read', path }));
    await assert.rejects(call({ action: 'read', path: alias }));
    const inline = await artifacts.loadRemote(report, true, desktopChat, call);
    assert.equal(inline.height, 160);
    assert.equal(await (await fetch(inline.url)).text(), html);
    const page = await artifacts.loadRemote(path, true, desktopChat, call);
    assert.notEqual(inline.url, page.url);
    assert.throws(() => artifacts.installedSource(page.url));
    await assert.rejects(artifacts.remoteSnapshot(page.url, 'other'));
    await assert.rejects(call({ action: 'snapshot', path }));
    const snapshot = await artifacts.remoteSnapshot(page.url, desktopChat);
    assert.equal(snapshot.html, '<!doctype html><head></head><!-- nkzw-mockup-server -->');
    assert.equal(snapshot.name, 'review.html');
    assert.equal(snapshot.sourceID, previewID(desktopChat, path));
    assert.notEqual(snapshot.sourceID, previewID('chat', path));
    await assert.rejects(
      worker.call('other', { action: 'snapshot', path, version: snapshot.version }),
    );
    await assert.rejects(call({ action: 'snapshot', path: alias, version: snapshot.version }));
    assert.equal((await artifacts.remoteSnapshot(inline.url, desktopChat)).html, html);
    artifacts.release(inline.url);
    await assert.rejects(artifacts.remoteSnapshot(inline.url, desktopChat));
    assert.equal(page.type, 'mockup');
    assert.match(await (await fetch(page.url)).text(), /content="local"/);
    directory();
    assert.deepEqual(updates, [null]);
    const url = page.url + '_nkzw/decisions';
    const previous = await fetch(url);
    const etag = previous.headers.get('etag')!;
    assert.equal(await previous.json(), null);
    const save = (status: string, origin = new URL(url).origin) =>
      fetch(url, {
        body: JSON.stringify({ decisions: [{ status }], records: {}, review: 'r', schema: 1 }),
        headers: { 'Content-Type': 'application/json', 'If-Match': etag, Origin: origin },
        method: 'PUT',
      });
    assert.equal((await save('chosen', new URL(inline.url).origin)).status, 403);
    assert.equal((await save('chosen')).status, 204);
    assert.equal((await artifacts.feedback(page.url))?.count, 1);
    assert.equal(worker.index.list('chat').find((r) => r.path === path)?.remaining, 0);
    directory();
    assert.deepEqual(updates, [null, 0]);
    assert.equal((await save('revise')).status, 412);
    await writeFile(path, '<!-- nkzw-mockup-server v2 -->');
    assert.equal((await fetch(url)).status, 502);
    await assert.rejects(artifacts.remoteSnapshot(page.url, desktopChat), /latest/);
  } finally {
    artifacts.close();
    phone.close();
    worker.close();
    await rm(root, { force: true, recursive: true });
  }
});
