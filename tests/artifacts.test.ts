import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vite-plus/test';
import { Artifacts, appOrigin } from '../electron/artifacts.ts';
import { reviews } from '../src/artifacts.ts';

test('finds local report links with spaces and skips fenced examples and outside links', () => {
  const roots = ['/home/Application Support/reviews'];
  const file = roots[0] + '/Plan A.html';
  const text = [
    '[Review](<' + file + '>)',
    '[Duplicate](file://' + encodeURI(file) + ')',
    '[Remote](https://example.org/report.html)',
    '[Other](/home/report.html)',
    '```md',
    '[Example](<' + roots[0] + '/draft.html>)',
    '```',
  ].join('\n');
  assert.deepEqual(
    reviews(text, roots).map((v) => v.path),
    [file],
  );
});

test('reports use one isolated origin per real file and reject paths outside review roots', async () => {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'gleam-artifacts-')));
  const root = join(tmp, 'reviews');
  const service = new Artifacts([root]);
  try {
    await mkdir(root);
    const first = join(root, 'first.html');
    const second = join(root, 'second.html');
    const other = join(tmp, 'other.html');
    await Promise.all([first, second, other].map((path) => writeFile(path, '<p>Report</p>')));
    await symlink(other, join(root, 'link.html'));
    await assert.rejects(service.progress(other));
    assert.equal((await service.progress(first)).remaining, 0);
    const mock = join(root, 'choices.html');
    await writeFile(mock, 'nkzw-mockup-server');
    assert.equal((await service.progress(mock)).remaining, null);
    const record = join(root, 'choices.decisions.json');
    await writeFile(
      record,
      JSON.stringify({ decisions: [{ status: 'chosen' }, { status: 'open' }] }),
    );
    assert.equal((await service.progress(mock)).remaining, 1);
    await writeFile(record, JSON.stringify({ decisions: [{ status: 'chosen' }] }));
    assert.equal((await service.progress(mock)).remaining, 0);
    await assert.rejects(service.load(other));
    await assert.rejects(service.load(join(root, 'link.html')));
    const [a, b, c] = await Promise.all([first, first, second].map((path) => service.load(path)));
    assert.equal(a.url, b.url);
    assert.throws(() => service.installedSource(a.url));
    const mounted = await service.load(first, true);
    const snapshot = service.installedSource(mounted.url);
    assert.equal(snapshot.path, first);
    assert.match(snapshot.version, /^[a-f0-9]{64}$/);
    service.release(mounted.url);
    assert.throws(() => service.installedSource(mounted.url));
    assert.notEqual(a.url, c.url);
    const response = await fetch(a.url);
    assert.equal(await response.text(), '<p>Report</p>');
    assert(
      response.headers.get('Content-Security-Policy')?.includes('frame-ancestors ' + appOrigin),
    );
    assert.equal((await fetch(a.url + 'other.html')).status, 404);
    assert.equal((await fetch(a.url, { method: 'PUT' })).status, 404);
    assert.equal(await service.feedback(a.url), null);
  } finally {
    service.close();
    await rm(tmp, { force: true, recursive: true });
  }
});

test('review titles remove Markdown formatting but preserve literal symbols', () => {
  const path = '/reviews/links.html';
  for (const [source, label] of [
    ['**Review the link icon mockups**', 'Review the link icon mockups'],
    ['__Review__ the *link* icons', 'Review the link icons'],
    ['**Compare `a_b` and `**`**', 'Compare a_b and **'],
    ['2 * 3 and file_name', '2 * 3 and file_name'],
    [String.raw`\*literal\*`, '*literal*'],
  ]) {
    assert.deepEqual(reviews('[' + source + '](<' + path + '>)', ['/reviews']), [{ label, path }]);
  }
  assert.deepEqual(reviews('**[Review](' + path + ')**', ['/reviews']), [
    { label: 'Review', path },
  ]);
});

test('mounted reviews share a listener and only idle origins expire', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gleam-listeners-')));
  const file = join(root, 'example.html');
  const service = new Artifacts([root]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await writeFile(file, '<p>Report</p>');
    const [a, b] = await Promise.all([service.load(file, true), service.load(file, true)]);
    assert.equal(a.url, b.url);
    service.release(a.url);
    vi.advanceTimersByTime(60_000);
    assert(service.has(b.url));
    service.release(b.url);
    const again = await service.load(file, true);
    assert.equal(again.url, b.url);
    vi.advanceTimersByTime(60_000);
    assert(service.has(again.url));
    service.release(again.url);
    vi.advanceTimersByTime(5000);
    assert(!service.has(again.url));
    const card = await service.load(file, true);
    const tab = await service.load(file);
    assert.equal(tab.url, card.url);
    service.releaseAll();
    vi.advanceTimersByTime(29 * 60_000);
    assert(service.has(tab.url));
    assert.equal(await (await fetch(tab.url)).text(), '<p>Report</p>');
    vi.advanceTimersByTime(2 * 60_000);
    assert(service.has(tab.url));
    vi.advanceTimersByTime(28 * 60_000);
    assert(!service.has(tab.url));
  } finally {
    vi.useRealTimers();
    service.close();
    await rm(root, { force: true, recursive: true });
  }
});
