import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MachineHub, workspaceIdentity } from '../agent/machineHub.ts';
import { machineId, scope } from '../agent/machines.ts';
import { fixture } from './claude-fixture.mjs';
import { packWorkspaces } from './pack-workspaces.mjs';
const root = mkdtempSync(join(tmpdir(), 'gleam-workspaces-'));
const events = [];
const hub = new MachineHub(
  root,
  (event) => events.push(event),
  () => {},
);
const phone = new MachineHub(
  root,
  () => {},
  () => {},
  true,
);
const env = { ...process.env };
const gateway = process.argv.includes('--claude')
  ? await fixture(join(root, 'reviews'))
  : undefined;
async function until(test) {
  for (let i = 0; i < 150; i++) {
    if (test()) {
      return;
    }
    await delay(100);
  }
  throw Error(
    'Timed out: ' +
      String(test) +
      ' ' +
      JSON.stringify(
        hub.views().map((m) => [m.online, m.error, m.projects.length, m.threads.length]),
      ),
  );
}
try {
  await packWorkspaces(root);
  const host = join(root, 'workspaceHost.mjs');
  Object.assign(process.env, {
    CODEX_HOME: join(root, 'codex'),
    GLEAM_CODEX_BIN: resolve('codex/fixture.mjs'),
    GLEAM_TEST: '1',
    GLEAM_TEST_SIBLINGS: '104',
    HOME: root,
    PATH: root + ':' + process.env.PATH,
  });
  if (gateway) {
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    Object.assign(process.env, {
      ANTHROPIC_API_KEY: 'local-test',
      ANTHROPIC_BASE_URL: gateway.origin,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CONFIG_DIR: join(root, 'config'),
      GLEAM_TEST_CLAUDE: execFileSync('which', ['claude'], { encoding: 'utf8' }).trim(),
      TMPDIR: root,
    });
  }
  mkdirSync(process.env.CODEX_HOME);
  writeFileSync(
    join(root, 'ssh'),
    `#!/bin/sh
 set -eu
 while [ "$1" != "--" ]; do shift; done
 export GLEAM_DATA="${root}/$2"
 if [ "$2" = "first-alias" ]; then export GLEAM_DATA="${root}/first"; fi
 export GLEAM_TEST_PROJECT="$GLEAM_DATA/repo"
 exec "${process.execPath}" "${host}" workspace serve 2>>"${root}/stderr"
`,
    { mode: 0o700 },
  );
  hub.start();
  assert.deepEqual(hub.views(), []);
  for (const name of ['first', 'second']) {
    const data = join(root, name);
    const cwd = join(data, 'repo');
    mkdirSync(cwd, { recursive: true });
    const git = (...args) =>
      execFileSync(
        'git',
        [
          '-c',
          'commit.gpgsign=false',
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'user.email=test@example.org',
          '-c',
          'user.name=Tester',
          ...args,
        ],
        { cwd },
      );
    git('init', '--quiet', '-b', 'main');
    writeFileSync(join(cwd, 'file.ts'), 'const before = true;\n');
    git('add', 'file.ts');
    git('commit', '--quiet', '-m', 'Initial');
    writeFileSync(join(cwd, 'file.ts'), "const machine = '" + name + "';\n");
    const code = execFileSync(process.execPath, [host, 'workspace', 'pair'], {
      encoding: 'utf8',
      env: { ...process.env, GLEAM_DATA: data },
    }).match(/\d{6}/)[0];
    await hub.manage({ code, host: name, phone: name === 'first' ? 'read' : 'off', type: 'add' });
  }
  await until(() => hub.views().every((m) => m.online));
  const [first, second] = hub.views();
  assert.notEqual(first.id, second.id);
  assert.equal(first.workspaceID, workspaceIdentity(join(root, first.host)));
  assert.notEqual(first.workspaceID, second.workspaceID);
  const originalHome = join(root, first.host);
  const keys = () => readdirSync(join(originalHome, 'workspaces')).sort();
  const before = keys();
  const aliasCode = execFileSync(process.execPath, [host, 'workspace', 'pair'], {
    encoding: 'utf8',
    env: { ...process.env, GLEAM_DATA: originalHome },
  }).match(/\d{6}/)[0];
  await assert.rejects(
    hub.manage({ code: aliasCode, host: 'first-alias', phone: 'off', type: 'add' }),
    /already added/,
  );
  assert.deepEqual(keys(), before);
  assert.equal(hub.views().length, 2);
  assert.ok(first.cursor);
  await hub.manage({ id: first.id, type: 'more' });
  assert.ok(hub.views()[0].threads.length > first.threads.length);
  assert.equal(hub.views()[1].threads.length, second.threads.length);
  for (const machine of [first, second]) {
    assert.ok(machine.threads.some((t) => t.id === scope(machine.id, 'welcome')));
    const t = await hub.call('read', { threadId: scope(machine.id, 'welcome') });
    assert.equal(t.cwd, join(root, machine.host, 'repo'));
    const request = {
      cwd: join(root, machine === first ? second.host : first.host, 'repo'),
      threadId: t.id,
    };
    const [repo] = await hub.call('review', { ...request, folders: [], method: 'repositories' });
    assert.equal(repo.root, realpathSync(t.cwd));
    assert.equal(repo.files[0].path, 'file.ts');
    const [changes] = await hub.call('review', { method: 'changes', threadId: t.id });
    assert.equal(changes.count, 1);
    assert.equal(changes.additions, 1);
    assert.equal(changes.deletions, 1);
    const target = { path: 'file.ts', scope: 'working' };
    await assert.rejects(hub.call('review', { ...request, method: 'diff', target }));
    const review = (method) => hub.call('review', { ...request, cwd: repo.root, method, target });
    const rows = await review('preview');
    const expected = "const machine = '" + machine.host + "';";
    assert.deepEqual(
      rows.map((line) => line.text),
      ['const before = true;', expected],
    );
    const { files } = await review('diff');
    assert.equal(files[0].sections[0].newFile.contents, expected + '\n');

    assert.equal(machineId(t.id), machine.id);
  }
  await assert.rejects(
    hub.call('assign', { projectId: second.projects[0].id, threadId: first.threads[0].id }),
  );
  const project = first.projects[0];
  const thread = await hub.call('create', { cwd: project.folders[0], projectId: project.id });
  await assert.rejects(
    hub.call('send', { cwd: thread.cwd, text: 'Reject before acceptance', threadId: thread.id }),
    (error) => error.cause === 'rpc-rejected' && error.code === -32_602,
  );
  const note = (params) => hub.resource(thread.id, 'note', params);
  const empty = await note({ action: 'list', id: '~/Notes' });
  assert.deepEqual(empty.entries, []);
  assert.equal(existsSync(empty.path), false);
  const createdNote = await note({ action: 'create', id: join(empty.path, 'Review.md') });
  assert.equal(readFileSync(createdNote, 'utf8'), '');
  const directory = await note({ action: 'list', id: thread.cwd });
  assert.equal(directory.path, realpathSync(thread.cwd));
  const id = await note({ action: 'create', content: 'initial', id: join(thread.cwd, 'Test.md') });
  const doc = await note({ action: 'read', id });
  assert.equal(doc.content, 'initial');
  assert.equal(await note({ action: 'read', id, version: doc.version }), null);
  assert.equal((await note({ ...doc, action: 'save', content: 'saved' })).status, 'saved');
  assert.equal((await note({ ...doc, action: 'save', content: 'stale' })).status, 'conflict');
  assert.equal(readFileSync(id, 'utf8'), 'saved');
  await assert.rejects(note({ action: 'list', id: '..' }));
  const local = join(root, 'Local upload.txt');
  writeFileSync(local, Buffer.alloc(700_001, 65));
  const upload = await hub.upload(thread.id, local);
  assert.equal(upload.name, 'Local_upload.txt');
  await assert.rejects(
    hub.call('send', { text: 'wrong owner', threadId: second.threads[0].id, uploads: [upload] }),
    /Missing attachment/,
  );
  await hub.call('send', {
    cwd: thread.cwd,
    text: 'hello',
    threadId: thread.id,
    uploads: [upload],
  });
  await until(() => events.some((e) => e.type === 'completed' && e.threadId === thread.id));
  assert.equal(machineId(thread.id), first.id);
  if (gateway) {
    const model = first.models.find((m) => m.id.startsWith('claude:'))?.id;
    assert.ok(model);
    const other = await hub.call('create', {
      cwd: project.folders[0],
      model,
      projectId: project.id,
    });
    assert.ok(other.id.startsWith('claude:ws:'));
    await hub.call('send', {
      clientUserMessageId: 'gleam-test-delivery',
      device: 'iphone',
      model,
      text: 'Which color?',
      threadId: other.id,
    });
    await until(() => events.some((e) => e.type === 'request' && e.threadId === other.id));
    const { request } = events.find((e) => e.type === 'request' && e.threadId === other.id);
    assert.equal(machineId(request.id), first.id);
    await hub.call('respond', {
      answers: { [request.questions[0].id]: 'Blue 12345678' },
      id: request.id,
    });
    await until(() => events.some((e) => e.type === 'completed' && e.threadId === other.id));
    const history = await hub.call('read', { threadId: other.id });
    assert.ok(history.items.some((i) => i.clientId === 'gleam-test-delivery'));
    assert.ok(history.items.some((i) => i.text.includes('Blue 12345678')));
  }
  phone.start();
  await until(() => phone.views()[0]?.online);
  assert.equal(phone.views().length, 1);
  assert.ok(phone.views()[0].threads.length > first.threads.length);
  assert.equal(phone.views()[0].cursor, null);
  await assert.rejects(phone.resource(thread.id, 'note', { action: 'read', id }));
  await assert.rejects(phone.upload(thread.id, local));
  await assert.rejects(phone.call('send', { text: 'no', threadId: thread.id }));
  await hub.manage({ machine: { ...first, paused: true }, type: 'update' });
  await assert.rejects(hub.call('read', { threadId: thread.id }));
  hub.close();
  hub.start();
  assert.equal(hub.views().find((m) => m.id === first.id).online, false);
  assert.ok(
    hub
      .views()
      .find((m) => m.id === first.id)
      .threads.some((t) => t.id === scope(first.id, 'welcome')),
  );
  await hub.manage({
    machine: { ...first, icon: 'cube', name: 'New label', paused: false },
    type: 'update',
  });
  await until(() => hub.views().every((m) => m.online));
  assert.equal(hub.views().find((m) => m.id === first.id).icon, 'cube');
  await hub.manage({ id: first.id, type: 'remove' });
  phone.reload();
  assert.deepEqual(phone.views(), []);
  await hub.manage({ id: second.id, type: 'remove' });
  assert.deepEqual(hub.views(), []);
  console.log('Two isolated workspaces passed.');
} catch (error) {
  if (existsSync(join(root, 'stderr'))) {
    console.error(readFileSync(join(root, 'stderr'), 'utf8').slice(-900));
  }
  throw error;
} finally {
  hub.close();
  phone.close();
  await gateway?.close();
  process.env = env;
  rmSync(root, { force: true, recursive: true });
}
