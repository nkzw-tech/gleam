import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, writeFile, rm, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { RemoteReview } from '../agent/remoteReview.ts';
import { review, repositories, trackRepositories } from '../review/main.ts';
import type { ReviewMethods } from '../review/types.ts';

async function fixture(t: TestContext) {
  const location = await mkdtemp(join(tmpdir(), 'gleam-review-'));
  t.onTestFinished(() => rm(location, { force: true, recursive: true }));
  const cwd = join(location, 'work');
  await mkdir(cwd);
  const run = (...args: Array<string>) =>
    execFileSync(
      'git',
      [
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Tester',
        '-c',
        'user.email=test@example.org',
        ...args,
      ],
      { cwd, encoding: 'utf8' },
    ).trim();
  run('init', '--quiet', '-b', 'main');
  const request = <K extends keyof ReviewMethods>(
    method: K,
    params: Omit<ReviewMethods[K][0], 'cwd' | 'threadId'> & {
      threadId?: string;
    } = {} as ReviewMethods[K][0],
  ) =>
    review(method, { cwd, threadId: 'chat', ...params }, location) as Promise<ReviewMethods[K][1]>;
  const save = (name: string, value: string | Buffer) => writeFile(join(cwd, name), value);
  async function commit(message: string) {
    run('add', '-A');
    run('commit', '--quiet', '-m', message);
    return run('rev-parse', 'HEAD');
  }
  return { commit, cwd, request, run, save };
}

test('working tree combines staged, unstaged and untracked files without following symlinks', async (t) => {
  const { commit, cwd, request, run, save } = await fixture(t);
  await save('staged file.ts', 'first\n');
  run('add', '.');
  assert.equal((await request('status'))?.files[0].additions, 1);
  await commit('First');
  run('mv', 'staged file.ts', 'renamed file.ts');
  await save('draft.txt', 'one\ntwo');
  await save('binary.bin', Buffer.from([0, 1, 2, 3]));
  await symlink(join(cwd, 'draft.txt'), join(cwd, 'link'));
  const files = (await request('diff', { target: { scope: 'working' } })).files;
  const file = (name: string) => files.find((f) => f.path === name)!;
  assert.equal(file('renamed file.ts').oldPath, 'staged file.ts');
  assert.equal(file('binary.bin').sections[0].binary, true);
  assert.equal(file('link').sections[0].newFile, undefined);
  assert.equal(file('draft.txt').sections[0].newFile?.contents, 'one\ntwo');
  await assert.rejects(
    request('diff', { target: { scope: 'commit', sha: '--help' } }),
    /Invalid commit/,
  );
});
test('single commits and ranges include both endpoints in either direction', async (t) => {
  const { commit, request, save } = await fixture(t);
  await save('test.md', 'first\n');
  const a = await commit('Init');
  await save('test.md', 'second\n');
  const b = await commit('Edit');
  for (const target of [
    { base: a, scope: 'range' as const, sha: b },
    { base: b, scope: 'range' as const, sha: a },
  ]) {
    const section = (await request('diff', { target })).files[0].sections[0];
    assert.equal(section.oldFile?.contents, '');
    assert.equal(section.newFile?.contents, 'second\n');
  }
  const section = (await request('diff', { target: { scope: 'commit', sha: b } })).files[0]
    .sections[0];
  assert.equal(section.oldFile?.contents, 'first\n');
  const history = await request('history', { filter: b.slice(0, 7), head: b, skip: 0 });
  assert.deepEqual(
    history.map((c) => [c.sha, c.additions, c.deletions]),
    [[b, 1, 1]],
  );
});
test('thread attribution excludes unrelated and concurrent commits', async (t) => {
  const { commit, request, save } = await fixture(t);
  await save('base', 'a');
  await commit('Base');
  await request('begin');
  await save('one', 'a');
  await commit('First chat');
  await save('two', 'b');
  await commit('Second chat');
  await request('finish');
  await save('unrelated', 'c');
  await commit('Outside chat');
  await request('begin');
  await save('three', 'd');
  await commit('Third chat');
  await request('finish');
  await request('begin');
  await request('begin', { threadId: 'two' });
  await save('overlap', 'e');
  const latest = await commit('Simultaneous');
  await request('finish');
  await request('finish', { threadId: 'two' });
  const repo = await request('status');
  assert.equal(repo?.threadCommits, 3);
  assert.equal(repo?.scope, 'thread');
  assert.deepEqual(repo?.files.map((x) => x.path).sort(), ['one', 'three', 'two']);
  const files = (await request('diff', { target: { scope: 'thread' } })).files;
  assert.deepEqual(files.map((f) => f.path).sort(), ['one', 'three', 'two']);
  const history = await request('history', { filter: 'chat', head: latest, skip: 0 });
  assert.deepEqual(
    history.map((x) => x.inThread),
    [true, false, true, true],
  );
  assert.equal((await request('status', { threadId: 'two' }))?.threadCommits, 0);
});

test('same-size edits invalidate dismissal even when line counts stay the same', async (t) => {
  const { commit, cwd, request, save } = await fixture(t);
  await save('palette', 'gray');
  await commit('base');
  const revision = async () => (await request('status'))!.revision;
  for (const file of ['palette', 'draft', 'binary']) {
    const prefix = file === 'binary' ? '\0' : '';
    await save(file, prefix + 'teal');
    const first = await revision();
    assert.equal(await revision(), first);
    await save(file, prefix + 'pink');
    assert.notEqual(await revision(), first);
    await save(file, prefix + 'teal');
    assert.equal(await revision(), first);
  }
  const beforeMode = await revision();
  await chmod(join(cwd, 'draft'), 0o755);
  assert.notEqual(await revision(), beforeMode);
});
test('a thread spans unique roots and keeps committed and working scopes together', async (t) => {
  const a = await fixture(t),
    b = await fixture(t);
  const dir = join(a.cwd, '..');
  await mkdir(join(a.cwd, 'src'));
  const roots = [a.cwd, b.cwd, join(a.cwd, 'src'), b.cwd, dir];
  for (const repo of [a, b]) {
    await repo.save('a', 'a');
    await repo.commit('base');
  }
  await trackRepositories(roots, 'one', dir, 'begin');
  for (const repo of [a, b]) {
    await repo.save('a', 'b');
    await repo.commit('change');
    await repo.save('draft', 'x');
  }
  await trackRepositories(roots, 'one', dir, 'finish');
  const result = await repositories(roots, 'one', dir);
  assert.equal(result.length, 2);
  assert.notEqual(result[0].label, result[1].label);
  for (const repo of result) {
    assert.equal(repo.threadCommits, 1);
    assert.equal(repo.threadFiles[0].path, 'a');
    assert.equal(repo.files[0].path, 'draft');
  }
});

test('remote previews use the checkout from the agent thread, never a caller-supplied path', async (t) => {
  const { commit, cwd, save } = await fixture(t);
  const tracker = new RemoteReview(join(cwd, '.git'));
  const threadId = 'remote';
  const request = { cwd: '/different', method: 'repositories', threadId };
  await assert.rejects(tracker.read(request), /Reopen/);
  tracker.observe('list', { threads: [{ cwd, id: threadId }] });
  await save('code.swift', 'one\ntwo\nthree\n');
  await commit('Original');
  await save('code.swift', 'one\nnew\nthree\n');
  await save('fresh.txt', 'line\n'.repeat(80));
  await symlink(join(cwd, 'code.swift'), join(cwd, 'alias.swift'));
  const [repo] = (await tracker.read(request)) as ReviewMethods['repositories'][1];
  assert.equal(repo.files.length, 3);
  await assert.rejects(tracker.read({ ...request, method: 'diff' }), /Select/);
  const read = (path: string) =>
    tracker.read({
      cwd: repo.root,
      method: 'preview',
      target: { path, scope: 'working' },
      threadId,
    });
  assert.deepEqual(await read('code.swift'), [
    { line: 1, sign: ' ', text: 'one' },
    { line: 2, sign: '-', text: 'two' },
    { line: 2, sign: '+', text: 'new' },
    { line: 3, sign: ' ', text: 'three' },
  ]);
  assert.equal(((await read('fresh.txt')) as Array<unknown>).length, 12);
  assert.deepEqual(await read('alias.swift'), []);
  assert.deepEqual(await read('../other'), []);
  await assert.rejects(tracker.read({ ...request, cwd: repo.root, method: 'begin' }), /Select/);
  await tracker.track(threadId, 'begin');
  await commit('Local changes');
  await tracker.track(threadId, 'finish');
  const [updated] = (await tracker.read(request)) as ReviewMethods['repositories'][1];
  assert.equal(updated.threadCommits, 1);
  tracker.close();
});
