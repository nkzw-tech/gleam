import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { toItem } from '../codex/protocol.ts';
import { Ancestry, compatibility } from '../codex/reliability.ts';
import type { Request } from '../codex/types.ts';

test('negotiated versions distinguish older servers from nonstandard builds', () => {
  assert.match(compatibility('gleam/0.179.0 (macOS)') ?? '', /Update Codex/);
  for (const version of ['gleam/0.180.0', 'other/0.181.1', 'other/1.0.0', 'fixture', undefined]) {
    assert.equal(compatibility(version), undefined);
  }
});

test('resolve out-of-order ancestry without changing the original answer target', async () => {
  const parents = new Ancestry();
  const request: Request = {
    id: 'reply',
    kind: 'approval',
    questions: [],
    text: 'Approve?',
    threadId: 'grandchild',
  };
  parents.remember('grandchild', 'child');
  assert(parents.route(request));
  await parents.discover(request.threadId, async (id) => ({
    id,
    parentThreadId: id === 'child' ? 'parent' : null,
  }));
  assert(parents.route(request));
  assert.equal(request.rootThreadId, 'parent');
  assert.equal(request.threadId, 'grandchild');
  assert(!parents.route(request));
  parents.remember('parent', 'child');
  assert.equal(parents.root('grandchild'), 'grandchild');
});

test('preserve the client receipt without duplicating an explicit skill mention', () => {
  const item = toItem(
    {
      clientId: 'client',
      content: [
        { text: 'Use $mockup.', type: 'text' },
        { name: 'mockup', type: 'skill' },
      ],
      id: 'user',
      type: 'userMessage',
    },
    'turn',
    new Map(),
  );
  assert.equal(item?.text, 'Use $mockup.');
  assert.equal(item?.clientId, 'client');
});
