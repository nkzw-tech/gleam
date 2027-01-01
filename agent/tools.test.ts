import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vite-plus/test';
import { ClaudeEvents } from '../claude/events.ts';
import { mcpReply } from '../claude/tools.ts';
import { Blockers } from '../codex/blockers.ts';
import { toItem } from '../codex/protocol.ts';
import {
  dynamicCall,
  dynamicTools,
  FirstTitles,
  ReviewResolutions,
  runTool,
  tools,
  type ToolScope,
} from './tools.ts';

test('Gleam tools are scoped to the active turn and reject unrelated inputs', async () => {
  const scope: ToolScope = { app: { id: 'weather' }, device: 'iphone', references: ['/pinned.md'] };
  assert(dynamicTools.some((t) => t.name === 'gleam_set_title'));
  assert.deepEqual(
    dynamicTools.map((t) => t.name),
    tools.map((t) => 'gleam_' + t.name),
  );
  assert.deepEqual(
    JSON.parse((await runTool(scope, 'references', {})).text).paths,
    scope.references,
  );
  assert.equal(JSON.parse((await runTool(scope, 'app', {})).text).app.id, 'weather');
  assert.equal(JSON.parse((await runTool(scope, 'environment', {})).text).device, 'iphone');
  assert(!(await runTool(scope, 'references', { threadId: 'other' })).success);
  assert(!(await runTool(scope, 'resolve_review', { token: 'other' })).success);
  assert(!(await runTool(scope, 'blocked', { reason: 12 })).success);
  assert(
    !(
      await dynamicCall(scope, {
        arguments: { reason: 'test' },
        namespace: 'outside',
        tool: 'gleam_blocked',
      })
    ).success,
  );
});
test('a report survives Codex and Claude transcript replay without interpreting ordinary messages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tool-test-'));
  const path = join(root, 'My Report.html');
  const scope: ToolScope = { device: 'desktop', root };
  const args = { kind: 'report', path, title: 'Performance' };
  try {
    assert(!(await runTool(scope, 'present', args)).success);
    await writeFile(path, Buffer.alloc(2_000_001));
    assert(!(await runTool(scope, 'present', args)).success);
    await writeFile(path, '<h1>Example</h1>');
    assert(
      !(await runTool(scope, 'present', { ...args, path: join(root, '..', 'other.html') })).success,
    );
    assert(!(await runTool(scope, 'present', { ...args, title: 'Link](<unexpected>)' })).success);
    if (process.platform !== 'win32') {
      const link = join(root, 'link.html');
      await symlink(path, link);
      assert(!(await runTool(scope, 'present', { ...args, path: link })).success);
    }
    const tool = 'gleam_present';
    const call = await dynamicCall(scope, { arguments: args, tool });
    const raw = { id: 'report', tool, type: 'dynamicToolCall', ...call };
    const item = toItem(raw, 'turn', new Map());
    assert.equal(item?.type, 'assistant');
    assert.equal(item.text, '[Performance](<' + path + '>)');
    assert.equal(toItem({ ...raw, success: false }, 'turn', new Map())?.type, 'activity');
    assert.equal(
      toItem({ id: 'x', text: call.contentItems[0].text, type: 'agentMessage' }, 'turn', new Map())
        ?.text,
      call.contentItems[0].text,
    );
    const rpc = { id: 1, method: 'tools/call', params: { arguments: args, name: 'present' } };
    const result = await mcpReply(rpc, scope);
    const output = (
      result as { mcp_response: { result: { content: Array<{ text: string }>; isError: boolean } } }
    ).mcp_response.result;
    assert.equal(output.isError, false);
    assert.equal(output.content[0].text, call.contentItems[0].text);
    const events = new ClaudeEvents('claude:1');
    events.receive({ message: { content: 'Test' }, type: 'user', uuid: 'turn' });
    events.receive({
      message: {
        content: [{ id: 'report', input: args, name: 'mcp__gleam__present', type: 'tool_use' }],
      },
      type: 'assistant',
    });
    events.receive({
      message: {
        content: [{ content: output.content, tool_use_id: 'report', type: 'tool_result' }],
      },
      type: 'user',
    });
    assert.equal(events.snapshot().at(-1)?.text, item.text);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
test('a completed blocked call survives final prose and a history refresh', async () => {
  const b = new Blockers();
  const result = await dynamicCall(
    { device: 'desktop' },
    { arguments: { reason: 'Choose a signing key' }, tool: 'gleam_blocked' },
  );
  const item = { ...result, id: 'call', tool: 'gleam_blocked', type: 'dynamicToolCall' };
  const turn = {
    id: 'turn',
    items: [item, { id: 'end', text: 'Can you choose?', type: 'agentMessage' }],
    status: 'completed',
  };
  assert.equal(b.reconcile('chat', turn)?.reason, 'Choose a signing key');
  assert.equal(b.reconcile('chat', { ...turn, id: 'next', items: [] })?.reason, undefined);
});

test('feedback is bound to an open review and returns saved choices only for its token', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gleam-feedback-'));
  const review = { name: 'A choice.html', token: 'current' };
  const scope: ToolScope = { device: 'iphone', reviews: [review], root };
  try {
    const decisions = [{ choice: 'B', status: 'chosen' }];
    await writeFile(join(root, 'A choice.decisions.json'), JSON.stringify({ decisions }));
    const call = await runTool(scope, 'feedback', { token: review.token });
    assert(call.success);
    assert.deepEqual(JSON.parse(call.text).decisions, { decisions });
    assert(!(await runTool(scope, 'feedback', { token: 'stale' })).success);
    assert(!(await runTool(scope, 'feedback', { path: review.name })).success);
    assert((await runTool(scope, 'resolve_review', { token: review.token })).success);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test('review completions are scoped to the successful turn and deduplicated', () => {
  const pending = new ReviewResolutions();
  pending.add('a', 'turn', 'first');
  pending.add('a', 'turn', 'first');
  pending.add('a', 'turn', 'second');
  pending.add('b', 'turn', 'other');
  assert.deepEqual(pending.finish('a', 'stale', 'completed'), []);
  assert.deepEqual(pending.finish('a', 'turn', 'completed'), ['first', 'second']);
  assert.deepEqual(pending.finish('a', 'turn', 'completed'), []);
  assert.deepEqual(pending.finish('b', 'turn', 'interrupted'), []);
  assert.deepEqual(pending.finish('b', 'turn', 'completed'), []);
});

test('generated titles are scoped, single-use and lose to manual renames', async () => {
  const titles = new FirstTitles();
  const saved: Array<string> = [];
  const write = async (title: string) => {
    saved.push(title);
  };
  titles.start('chat', 'turn', async () => false, write);
  assert.equal(titles.forTurn('chat', 'later'), undefined);
  const scope: ToolScope = { device: 'desktop', setTitle: titles.forTurn('chat', 'turn') };
  const tool = 'gleam_set_title';
  for (const title of ['  ', 'a\nb', 'x'.repeat(73), '**Title**']) {
    assert(!(await dynamicCall(scope, { arguments: { title }, tool })).success);
  }
  assert(
    !(await dynamicCall(scope, { arguments: { threadId: 'other', title: 'Other' }, tool })).success,
  );
  const call = () => dynamicCall(scope, { arguments: { title: ' Workspace   filtering ' }, tool });
  await Promise.all([call(), call()]);
  assert.deepEqual(saved, ['Workspace filtering']);
  assert.equal(
    toItem({ id: 'title', tool, type: 'dynamicToolCall' }, 'turn', new Map()),
    undefined,
  );
  titles.start('chat', 'turn', async () => true, write);
  assert.equal(await titles.forTurn('chat', 'turn')?.('Too late'), false);
  titles.start('chat', 'turn', async () => false, write);
  const pending = titles.forTurn('chat', 'turn')?.('Too late');
  titles.cancel('chat');
  assert.equal(await pending, false);
  assert.equal(saved.length, 1);
});
