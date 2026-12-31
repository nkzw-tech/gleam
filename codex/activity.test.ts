import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { ActivityState, inspect, problem } from './activity.ts';
import { inspector, picture } from './inspection.ts';
import { toItem } from './protocol.ts';

const target = { itemId: 'cmd', threadId: 'thread', turnId: 'turn' };
test('history keeps a failure clue, while the inspector reads just its scoped item', async () => {
  const item = {
    aggregatedOutput:
      'FAIL queue.ts\nExpected 1, received 2\nlocal diagnostics\nAuthorization: Bearer fake',
    command: 'vp test',
    exitCode: 1,
    id: 'cmd',
    type: 'commandExecution',
  };
  const row = toItem(item, 'turn', new Map());
  assert.equal(row?.failure, 'FAIL queue.ts · Expected 1, received 2');
  assert(!JSON.stringify(row).includes('local diagnostics'));
  const result = await inspector(async (method, params) => {
    assert.equal(method, 'thread/items/read');
    assert.deepEqual(params.itemIds, ['cmd']);
    return { data: [{ item, turnId: 'turn' }] };
  }, target);
  assert(result?.output?.includes('local diagnostics'));
  assert(!result?.output?.includes('fake'));
  assert.equal(
    await inspector(async () => ({ data: [{ item, turnId: 'elsewhere' }] }), target),
    undefined,
  );
  const tool = {
    arguments: { headers: { Authorization: 'fake' }, number: 12 },
    error: { message: 'Missing issue' },
    id: 'tool',
    server: 'github',
    tool: 'issue',
    type: 'mcpToolCall',
  };
  assert.equal(inspect(tool)?.output, 'Missing issue');
  assert(!inspect(tool)?.inputs?.includes('fake'));
  assert(!JSON.stringify(toItem(tool, 'turn', new Map())).includes('headers'));
});

test('Codex status replaces a pending retry and compaction without changing the account limits', () => {
  const state = new ActivityState();
  const { threadId, turnId } = target;
  state.receive('turn/started', { threadId, turn: { id: turnId } });
  state.receive('error', {
    error: { codexErrorInfo: 'serverOverloaded', message: 'busy' },
    threadId,
    turnId,
    willRetry: true,
  });
  assert.match(state.get(threadId)?.retry ?? '', /retry/);
  const item = { id: 'compaction', type: 'contextCompaction' };
  state.receive('item/started', { item, threadId, turnId });
  assert.equal(state.get(threadId)?.retry, undefined);
  assert.equal(state.get(threadId)?.compacting, item.id);
  state.receive('item/completed', { item, threadId, turnId });
  assert.equal(state.get(threadId)?.compacting, undefined);
  state.receive('thread/tokenUsage/updated', {
    threadId,
    tokenUsage: {
      last: { inputTokens: 40, outputTokens: 7 },
      modelContextWindow: 100,
      total: { totalTokens: 1700 },
    },
    turnId,
  });
  assert.equal(state.get(threadId)?.context?.input, 40);
  state.receive('turn/completed', {
    threadId,
    turn: { error: { codexErrorInfo: 'usageLimitExceeded', message: 'usage' }, id: turnId },
  });
  assert.equal(state.get(threadId)?.problem, 'limit');
  assert.equal(problem({ message: 'unauthorized' }), undefined);
  state.receive('turn/started', { threadId, turn: { id: 'next' } });
  assert.equal(state.get(threadId)?.problem, undefined);
  state.clear();
  assert(!state.get(threadId));
});
test('only reasoning summaries are shown, and attachment metadata contains no paths or bytes', async () => {
  const hidden = { content: [{ text: 'private', type: 'text' }], id: 'reason', type: 'reasoning' };
  assert(!toItem(hidden, 'turn', new Map()));
  const summary = toItem({ ...hidden, summary: ['Checking a duplicate'] }, 'turn', new Map());
  assert.equal(summary?.detail, 'Checking a duplicate');
  assert(!JSON.stringify(summary).includes('private'));
  const item = {
    content: [
      { text: 'question', type: 'text' },
      { imageRef: { index: 1, sourceKey: 'secret-ref' }, type: 'image' },
    ],
    id: 'cmd',
    type: 'userMessage',
  };
  const row = toItem(item, 'turn', new Map());
  assert.deepEqual(row?.pictures, [{ index: 0, label: 'Image' }]);
  assert(!JSON.stringify(row).includes('secret-ref'));
  const url =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const result = await picture(
    async (method, params) => {
      if (method === 'thread/items/read') {
        return { data: [{ item, turnId: 'turn' }] };
      }
      assert.equal(method, 'thread/images/read');
      assert.equal(params.index, 1);
      assert.equal(params.sourceKey, 'secret-ref');
      return { url };
    },
    { ...target, index: 0 },
  );
  assert.equal(result, url);
});
