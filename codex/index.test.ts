import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'vite-plus/test';
import type { AgentEvent } from '../agent/protocol.ts';
import { Blockers } from './blockers.ts';
import { Codex } from './index.ts';
import { previewTitle, toItem } from './protocol.ts';
import { question } from './requests.ts';

function fixture(t: TestContext, blockers?: Blockers) {
  const events: Array<AgentEvent> = [];
  const bus = new EventEmitter();
  const client = new Codex(
    (e) => {
      events.push(e);
      bus.emit(e.type, e);
    },
    {
      binary: fileURLToPath(new URL('./fixture.mjs', import.meta.url)),
      blockers,
      instructions: 'Keep answers concise.',
    },
  );
  t.onTestFinished(() => client.close());
  const next = async <T extends AgentEvent['type']>(type: T) => {
    const [e] = await once(bus, type, { signal: AbortSignal.timeout(5000) });
    return e as Extract<AgentEvent, { type: T }>;
  };
  return { client, events, next };
}
const threadId = 'welcome';
test('uses isolated app-server history, projects, model discovery and thread lifecycle', async (t) => {
  const { client } = fixture(t);
  const [projects, list, models, account] = await Promise.all([
    client.call('projects', {}),
    client.call('list', {}),
    client.call('models', {}),
    client.call('account', {}),
  ]);
  assert.equal(projects[0].id, list.threads[0].projectId);
  assert.equal(models[0].name, 'GPT-6.3 Astra');
  assert(models[0].fast && models[0].isDefault && account.signedIn);
  const thread = await client.call('read', { threadId });
  assert.deepEqual(
    thread.items.map((i) => i.text),
    ['Hello', 'Ready to explore.'],
  );
  const { id } = await client.call('branch', { projectId: 'other', threadId });
  assert.equal((await client.call('read', { threadId: id })).projectId, 'other');
  assert.equal((await client.call('read', { threadId })).projectId, 'example');
  const target = { threadId: id };
  await client.call('rename', { ...target, title: 'New name' });
  await client.call('archive', target);
  assert.equal(
    (await client.call('list', { archived: true, search: 'New name' })).threads[0].id,
    id,
  );
  await client.call('restore', target);
  await client.call('assign', { ...target, projectId: null });
  assert.equal((await client.call('read', target)).projectId, undefined);
  await client.call('delete', target);
  await assert.rejects(client.call('read', target), /not found/);
  await assert.rejects(client.call('create', { cwd: 'relative' }), /absolute/);
  await assert.rejects(client.call('toString' as 'list', {}), /Unknown/);
});

test('streams, prevents implicit steering, associates explicit steering and stops', async (t) => {
  const { client, events, next } = fixture(t);
  const { id } = await client.call('create', { cwd: process.cwd() });
  const started = next('started');
  const { turnId } = await client.call('send', {
    context: 'context',
    text: 'Wait for steer: first',
    threadId: id,
  });
  assert.equal((await started).turnId, turnId);
  await assert.rejects(client.call('send', { text: 'second', threadId: id }), /busy/);
  await assert.rejects(
    client.call('steer', { text: 'late', threadId: id, turnId: 'wrong' }),
    /No active turn/,
  );
  const done = next('completed');
  await client.call('steer', { text: 'redirect', threadId: id, turnId });
  assert.equal((await done).status, 'completed');
  assert.equal(
    events
      .filter((e) => e.type === 'delta')
      .map((e) => e.text)
      .join(''),
    'Received: redirect',
  );
  const stop = next('completed');
  const second = await client.call('send', { text: 'Wait for steer: interrupt', threadId: id });
  await client.call('interrupt', { threadId: id, ...second });
  assert.equal((await stop).status, 'interrupted');
});

test('branches through the chosen turn without changing the original chat', async (t) => {
  const { client, next } = fixture(t);
  const done = next('completed');
  await client.call('send', { text: 'Later', threadId });
  await done;
  const branch = await client.call('branch', { lastTurnId: 'intro', threadId });
  assert.deepEqual(
    branch.items.map((item) => item.text),
    ['Hello', 'Ready to explore.'],
  );
  assert.equal((await client.call('read', { threadId })).items.at(-1)?.text, 'Received: Later');
});

test('displays requests, answers once, and keeps child threads distinct', async (t) => {
  const { client, next } = fixture(t);
  for (const text of ['ask', 'approve']) {
    const pending = next('request');
    const flagged = next('status');
    const done = next('completed');
    await client.call('send', { text, threadId });
    const { request } = await pending;
    assert.equal(request.kind, text === 'ask' ? 'questions' : 'approval');
    const waiting = text === 'ask' ? 'input' : 'approval';
    assert.deepEqual(await flagged, { active: true, threadId, type: 'status', waiting });
    assert.equal((await client.call('read', { threadId })).waiting, waiting);
    assert.equal((await client.call('list', { threadId })).threads[0].waiting, waiting);
    assert.deepEqual(await client.call('requests', {}), [request]);
    if (text === 'approve') {
      await assert.rejects(
        client.call('respond', { dismiss: true, id: request.id }),
        /explicit decision/,
      );
    }
    const running = next('status');
    await client.call('respond', { answers: { choice: 'Yes' }, approve: false, id: request.id });
    assert.deepEqual(await running, { active: true, threadId, type: 'status' });
    await done;
    await assert.rejects(client.call('respond', { approve: true, id: request.id }), /closed/);
    assert.equal(
      (await client.call('read', { threadId })).items.at(-1)?.text,
      text === 'ask' ? 'Answer: Yes' : 'Decision: decline',
    );
  }
  const agent = next('agent');
  await client.call('send', { text: 'agents', threadId });
  const child = (await agent).agent;
  assert.equal(child.name, 'Scout');
  assert.equal((await client.call('read', { threadId: child.id })).parentId, threadId);
});

test('does not leak raw reasoning or command output through IPC or grant extra permission', () => {
  for (const type of ['reasoning', 'functionCallOutput', 'other']) {
    assert.equal(toItem({ id: 'a', text: 'secret', type }, 't', new Map()), undefined);
  }
  const prompt = question('item/permissions/requestApproval', 12, {
    permissions: { network: { enabled: true } },
    threadId,
  });
  assert.deepEqual(prompt?.answer({ approve: false, id: '12' }), {
    permissions: {},
    scope: 'turn',
  });
});

test('reconnects only on the next command and never resubmits pending work', async (t) => {
  const { client, events, next } = fixture(t);
  const dropped = next('disconnected');
  await client.call('send', { text: 'crash', threadId }).catch(() => {});
  await dropped;
  await client.call('list', {});
  assert.equal(events.filter((e) => e.type === 'connected').length, 2);
  assert.equal(events.filter((e) => e.type === 'started').length, 1);
});

test('previews only the first prompt for unnamed new threads', async (t) => {
  const { client, events } = fixture(t);
  const { id } = await client.call('create', { cwd: process.cwd() });
  await client.call('send', { text: 'Auto title\nMore context', threadId: id });
  const named = await client.call('create', { cwd: process.cwd() });
  await client.call('rename', { threadId: named.id, title: 'Keep this' });
  await client.call('send', { text: 'Never rename', threadId: named.id });
  assert.deepEqual(
    events.filter((e) => e.type === 'title').map((e) => e.title),
    ['Auto title', 'Keep this'],
  );
});

test('fills short pages with roots and lists desktop-origin agents only on request', async (t) => {
  const { client, next } = fixture(t);
  const started = next('agent');
  await client.call('send', { text: 'agents', threadId });
  const { agent } = await started;
  assert.deepEqual(
    (await client.call('list', { parentId: threadId })).threads.map((t) => t.id),
    [agent.id],
  );
  const first = await client.call('create', { cwd: process.cwd(), projectId: 'example' });
  await client.call('assign', { projectId: 'moved', threadId: first.id });
  const branch = await client.call('branch', { threadId: first.id });
  assert.equal(branch.projectId, 'moved');
  await client.call('rename', { threadId: first.id, title: 'Renamed' });
  const page = await client.call('list', { limit: 2 });
  assert.deepEqual(
    page.threads.map((t) => t.id),
    [threadId, first.id],
  );
  assert.equal(page.threads[1].projectId, 'moved');
  assert(page.cursor);
  const tail = await client.call('list', { cursor: page.cursor, limit: 2 });
  assert.deepEqual(
    tail.threads.map((t) => t.id),
    [branch.id],
  );
  assert.equal(tail.cursor, null);
});

function preview(command: string) {
  const item = {
    aggregatedOutput: 'private output',
    command,
    id: 'cmd',
    type: 'commandExecution',
  };
  const result = toItem(item, 'turn', new Map());
  assert(!JSON.stringify(result).includes('private output'));
  return result?.command;
}

test('activity previews strip the shell wrapper and keep only a safe display line', () => {
  assert.equal(preview("/bin/zsh -lc 'git status --short'"), 'git status --short');
  assert.equal(preview('/bin/bash -lc "pnpm run build"'), 'pnpm run build');
  assert.equal(preview("export WORKDIR=/tmp/work; rg 'actions' src"), "rg 'actions' src");
  assert.equal(preview("python3 - <<'PY'\nprivate script\nPY"), "python3 - <<'PY' …");
  assert.equal(preview('echo ' + 'a'.repeat(500))?.length, 240);
  for (const command of [
    'curl -H "Authorization: Bearer example-value" /',
    'TOKEN=example-value deploy',
    'login --password example-value',
    'git clone https://user:example-value@host/project',
  ]) {
    assert(!preview(command)?.includes('example-value'));
  }
  assert.equal(
    toItem(
      {
        commandActions: [{ command: 'pwd', type: 'unknown' }],
        id: 'cmd',
        type: 'commandExecution',
      },
      'turn',
      new Map(),
    )?.command,
    'pwd',
  );
});

for (const idle of [false, true]) {
  test(
    'side questions send one correlated reply ' + (idle ? 'after completion' : 'while working'),
    async (t) => {
      const { client, events, next } = fixture(t);
      const asked = next('request');
      const finished = idle ? next('completed') : undefined;
      const { turnId } = await client.call('send', {
        text: idle ? 'side idle' : 'side questions',
        threadId,
      });
      const { request } = await asked;
      await finished;
      const [a, b] = request.questions;
      assert.deepEqual(b.options, []);
      await assert.rejects(
        client.call('respond', { answers: { [a.id]: a.options[0] }, id: request.id }),
        /each question/,
      );
      const done = next('completed');
      await client.call('respond', {
        answers: { [a.id]: a.options[0], [b.id]: 'Checks.md' },
        id: request.id,
      });
      assert.equal((await done).turnId === turnId, !idle);
      const { items } = await client.call('read', { threadId });
      assert.equal(items.at(-1)?.text, 'Answers: Run the full suite / Checks.md');
      assert.equal(items.at(-2)?.text, 'Run the full suite\n\nChecks.md');
      assert.deepEqual(await client.call('requests', {}), []);
      assert.equal(events.filter((e) => e.type === 'request').length, 1);
    },
  );
}

test('reads Codex quota windows without exposing account metadata', async (t) => {
  const { client, next } = fixture(t);
  const event = next('usage');
  await client.call('usage', {});
  const { usage } = await event;
  assert.equal(usage.primary?.remaining, 63);
  assert.equal(usage.secondary?.remaining, 82);
  assert.ok(usage.primary?.reset && usage.primary.reset > Date.now());
  assert.deepEqual(Object.keys(usage), ['primary', 'secondary']);
});

test('only offers session grants when permitted and explicitly selected', () => {
  const command = (availableDecisions: Array<string>) =>
    question('item/commandExecution/requestApproval', 17, { availableDecisions, threadId });
  const once = command(['accept', 'decline']);
  assert.equal(once?.request.allowSession, false);
  assert.deepEqual(once?.answer({ approve: 'session', id: '17' }), { decision: 'decline' });
  const session = command(['accept', 'acceptForSession', 'decline']);
  assert.equal(session?.request.allowSession, true);
  assert.deepEqual(session?.answer({ approve: true, id: '17' }), { decision: 'accept' });
  assert.deepEqual(session?.answer({ approve: 'session', id: '17' }), {
    decision: 'acceptForSession',
  });
  const permissions = { network: { enabled: true } };
  const grant = question('item/permissions/requestApproval', 18, { permissions, threadId });
  assert.deepEqual(grant?.answer({ approve: 'session', id: '18' }), {
    permissions,
    scope: 'session',
  });
  assert.deepEqual(grant?.answer({ approve: true, id: '18' }), { permissions, scope: 'turn' });
});

test('dismiss a restored question without sending a turn or restoring its card', async (t) => {
  const { client, next } = fixture(t);
  const target = { threadId: 'restored-question' };
  const asked = next('request');
  const before = await client.call('read', target);
  const { request } = await asked;
  await client.call('respond', { dismiss: true, id: request.id });
  assert.deepEqual((await client.call('read', target)).items, before.items);
  assert.deepEqual(await client.call('requests', {}), []);
});

test('steers a restored side question without a local turn start', async (t) => {
  const { client, next } = fixture(t);
  const target = { threadId: 'restored-question' };
  const asked = next('request');
  await client.call('read', target);
  const { request } = await asked;
  const done = next('completed');
  await client.call('respond', { answers: { [request.questions[0].id]: 'All' }, id: request.id });
  assert.equal((await done).turnId, 'ongoing');
  assert.equal((await client.call('read', target)).items.at(-1)?.text, 'Answers: All');
  assert.deepEqual(await client.call('requests', {}), []);
});

const hint = (command: string) =>
  toItem({ command, cwd: '/workspace', id: 'test', type: 'commandExecution' }, 'turn', new Map())
    ?.previewHint;
test('preview hints retain only the folder, script and explicit port', () => {
  assert.deepEqual(
    hint(
      "/bin/zsh -lc 'cd ~/Projects/demo/site; vp check\nvp build && vp preview --port 4617 --host 127.0.0.1 >/tmp/log 2>&1'",
    ),
    {
      folder: resolve(homedir(), 'Projects/demo/site'),
      port: '4617',
      script: 'preview',
    },
  );
  assert.deepEqual(hint('cd "my site" && pnpm run dev:web --port=5123'), {
    folder: resolve('/workspace', 'my site'),
    port: '5123',
    script: 'dev:web',
  });
  assert.equal(hint('echo vp preview --port 4617'), undefined);
  assert.equal(hint('vp preview --port 99999'), undefined);
  assert.equal(hint('cd $SECRET && vite --port 4617'), undefined);
});

const displayPrompt = (text: string, clientId?: string) =>
  toItem(
    { clientId, content: [{ text, type: 'text' }], id: 'user', type: 'userMessage' },
    'turn',
    new Map(),
  )?.text;

test('preserves literal prompt headers on every client', () => {
  const prefix = '[Gleam app packing]';
  const text = prefix + '\n\nShow the result.';
  assert.equal(displayPrompt(text, 'gleam-' + 'a'.repeat(64)), text);
  assert.equal(displayPrompt(text), text);
  assert.equal(previewTitle(text), prefix);
  const reply =
    '<send_user_message_question_reply>[{"answer":"A","questionItemId":"id"}]</send_user_message_question_reply>';
  assert.equal(displayPrompt(reply, 'gleam-' + 'b'.repeat(64)), reply);
  assert.equal(displayPrompt(reply, 'gleam-question-test'), 'A');
});

test('chat previews unwrap Markdown links before truncating and keep literal brackets', () => {
  assert.equal(
    previewTitle('Review <https://example.org/pr/5>\nLater'),
    'Review https://example.org/pr/5',
  );
  assert.equal(previewTitle('Review <https://example.org/pr/5'), 'Review https://example.org/pr/5');
  assert.equal(previewTitle('Review <Button>'), 'Review <Button>');
});

test('preserves project skills and identifies plugins for picker preferences', async (t) => {
  const { client } = fixture(t);
  const skills = await client.call('skills', { cwd: process.cwd() });
  assert.deepEqual(
    skills.map((skill) => skill.source),
    ['repo', 'plugin', 'plugin'],
  );
});

test('another client cannot answer the same side question from a stale card or history page', async (t) => {
  const blockers = new Blockers();
  const desktop = fixture(t, blockers);
  const relay = fixture(t, blockers);
  const target = { threadId: 'restored-question' };
  await desktop.client.call('read', target);
  await relay.client.call('read', target);
  const [request] = await desktop.client.call('requests', {});
  const answer = { answers: { [request.questions[0].id]: 'All' }, id: request.id };
  const resolved = desktop.next('resolved');
  await relay.client.call('respond', answer);
  await assert.rejects(desktop.client.call('respond', answer), /closed/);
  assert.equal((await resolved).id, request.id);
  await desktop.client.call('read', target);
  assert.deepEqual(await desktop.client.call('requests', {}), []);
  assert.equal(desktop.events.filter((event) => event.type === 'request').length, 1);
});

test('a title tool batched with turn/start replaces the preview only on the first turn', async (t) => {
  const { client, events, next } = fixture(t);
  const { id } = await client.call('create', { cwd: process.cwd() });
  for (const expected of ['requested', 'not requested']) {
    const done = next('completed');
    await client.call('send', { text: 'Improve workspace filters', threadId: id });
    await done;
    const chat = await client.call('read', { threadId: id });
    assert.equal(chat.title, 'Workspace filters');
    assert.equal(chat.items.at(-1)?.text, expected);
    assert(!chat.items.some((item) => item.text === 'gleam_set_title'));
  }
  assert.deepEqual(
    events.filter((e) => e.type === 'title').map((e) => e.title),
    ['Improve workspace filters', 'Workspace filters'],
  );
});
