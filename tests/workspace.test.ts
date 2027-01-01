import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import failures from '../agent/fixtures/failures.json' with { type: 'json' };
import type { AgentEvent, Item, Request } from '../agent/protocol.ts';
import {
  createDirectory,
  createRelayGraph,
  needsReply,
  questionTargets,
  sameItem,
  selectConversation,
  threadView,
  visibleQueue,
} from '../agent/workspace.ts';
import { ClaudeEvents } from '../claude/events.ts';
import { observeDelivery } from '../codex/delivery.ts';
import { toItem } from '../codex/protocol.ts';
import { fromThread } from '../src/storage.ts';
import { mergeItems, streamEvents, upsertById } from '../src/timeline.ts';
import { createWorkspace, workspaceReader } from '../src/workspace.ts';
import { defaults } from '../src/workspaceModel.ts';

const display = (text: string) => text;
const item: Item = { id: 'answer', text: 'Hello', turnId: 'turn', type: 'assistant' };
function thread(id: string) {
  return fromThread({ active: false, cwd: '/work', id, items: [item], title: id, updatedAt: 0 });
}
function setup() {
  const client = createWorkspace({
    artifacts: '',
    collapsed: [],
    home: '',
    loading: false,
    models: [],
    offline: { claude: false, codex: false },
    preferences: defaults,
    projects: [{ folders: ['/work'], id: 'example', name: 'Example' }],
    requests: [],
    visualizations: '',
  });
  const { conversation, workspace } = client.mutations;
  const reader = workspaceReader(client);
  const ready = workspace.change({ input: { threads: { a: thread('a'), b: thread('b') } } });
  // Event handlers must see the new selection synchronously, even before awaiting the write.
  assert.equal(reader.readChat('a')?.title, 'a');
  return { client, conversation, ready, root: workspace, ...reader };
}

test('only the live reply changes across chunks, even with reused ids and partial turns', async () => {
  const { client, conversation, readChat, ready } = setup();
  await ready;
  const ref = client.ref('Conversation', 'a', threadView);
  const snapshot = () => client.peekView(threadView, ref)!.data.items;
  const event = {
    id: item.id,
    text: 'Good',
    threadId: 'a',
    turnId: 'next',
    type: 'delta' as const,
  };
  const push = (text: string, id = item.id) =>
    conversation.delta({ input: { event: { ...event, id, text } } });
  await push('Good');
  const page = snapshot();
  await push(' morning');
  await push('!');
  assert.equal(snapshot(), page);
  assert.equal(readChat('a')!.items, readChat('a')!.items);
  assert.deepEqual(
    readChat('a')!.items.map((i) => i.text),
    ['Hello', 'Good morning!'],
  );
  await push('Another', 'second');
  await push(' reply', 'second');
  await conversation.change({ input: { fields: { active: false }, id: 'a' } });
  assert.deepEqual(
    snapshot().map((i) => i.text),
    ['Hello', 'Good morning!', 'Another reply'],
  );
  await push(' partial', 'second');
  const final = [{ ...item, text: 'Authoritative' }];
  await conversation.change({ input: { fields: { items: final }, id: 'a' } });
  assert.equal(readChat('a')!.items, final);
});

test('streaming into one conversation keeps the directory and other timelines stable', async () => {
  const { conversation, readChat, readDirectory, ready, workspace } = setup();
  await ready;
  const initial = readDirectory();
  const fields = workspace();
  const b = readChat('b')!;
  const updated = [{ ...item, text: 'Hello world' }];
  await conversation.change({ input: { fields: { items: updated }, id: 'a' } });
  assert.equal(readChat('a')?.items, updated);
  assert.equal(readChat('b')?.items, b.items);
  assert.equal(readDirectory(), initial);
  assert.equal(workspace(), fields);
  await conversation.change({
    input: {
      fields: { active: true, queue: [{ key: 'next', text: 'Continue' }], waiting: 'input' },
      id: 'a',
    },
  });
  assert.equal(readDirectory()[0].summary.waiting, 'input');
  assert.equal(readDirectory()[0].summary.queue[0].key, 'next');
  assert.equal(readDirectory()[1].summary, initial[1].summary);
  assert.equal(readChat('a')?.items, updated);
  await conversation.change({ input: { fields: { waiting: undefined }, id: 'a' } });
  assert.equal(readDirectory()[0].summary.waiting, undefined);
});

test('an archived conversation cannot receive a late patch or leak into its replacement', async () => {
  const { conversation, readChat, readDirectory, readThreads, ready, root, workspace } = setup();
  await ready;
  const b = readChat('b')!;
  await root.change({ input: { preferences: { ...defaults, emoji: false }, threads: { b } } });
  assert.equal(workspace().preferences.emoji, false);
  assert.equal(readChat('a'), undefined);
  await conversation.change({ input: { fields: { active: true }, id: 'a' } });
  assert.equal(readChat('a'), undefined);
  assert.deepEqual(Object.keys(readThreads()), ['b']);
  await root.change({ input: { threads: { a: thread('a'), ...readThreads() } } });
  assert.equal(readChat('a')?.active, false);
  assert.equal(readChat('b')?.items, b.items);
  assert.deepEqual(
    readDirectory().map(({ id }) => id),
    ['a', 'b'],
  );
});

test('a final item flushes pending text from simultaneous chats before the next frame', () => {
  const events: Array<AgentEvent> = [];
  const frames: Array<() => void> = [];
  const receive = streamEvents(
    (event) => events.push(event),
    (f) => frames.push(f),
  );
  const delta = { id: 'answer', text: 'Hi', threadId: 'a', turnId: 'turn', type: 'delta' as const };
  receive(delta);
  receive({ ...delta, threadId: 'b' });
  receive({ ...delta, text: '!' });
  assert.deepEqual(events, []);
  assert.equal(frames.length, 1);
  const final = { item, threadId: 'a', type: 'item' as const };
  receive(final);
  frames[0]();
  assert.deepEqual(events, [{ ...delta, text: 'Hi!' }, { ...delta, threadId: 'b' }, final]);
});

test('agent limits and routed approvals update independently of the project list', async () => {
  const { readDirectory, readLimits, readRequests, ready, root, workspace } = setup();
  await ready;
  const initial = workspace();
  const directory = readDirectory();
  const primary = { minutes: 300, remaining: 68, reset: null };
  await root.change({ input: { usage: { primary } } });
  await root.change({ input: { claudeUsage: { secondary: primary } } });
  const requests = [
    {
      id: 'permission',
      kind: 'approval' as const,
      questions: [],
      rootThreadId: 'a',
      text: 'Run tests?',
      threadId: 'grandchild',
    },
  ];
  await root.change({ input: { requests } });
  assert.deepEqual(readLimits(), { claudeUsage: { secondary: primary }, usage: { primary } });
  await root.change({ input: { usage: undefined } });
  assert.deepEqual(readLimits(), { claudeUsage: { secondary: primary }, usage: undefined });
  assert.equal(readRequests(), requests);
  await root.change({ input: { requests: [] } });
  assert.deepEqual(readRequests(), []);
  assert.equal(workspace(), initial);
  assert.equal(readDirectory(), directory);
});

test('desktop and relay read the same live reply while history stays independent', async () => {
  const { conversation, readChat, readDirectory, ready } = setup();
  await ready;
  const directory = readDirectory();
  const other = readChat('b')!.items;
  const relay = createRelayGraph();
  const delta = {
    id: item.id,
    text: item.text,
    threadId: 'a',
    turnId: item.turnId,
    type: 'delta' as const,
  };
  relay.delta(delta);
  for (const text of [' world', '!']) {
    const event = { ...delta, text };
    await conversation.delta({ input: { event } });
    relay.delta(event);
    assert.deepEqual(relay.get('a'), readChat('a')!.items[0]);
  }
  assert.equal(readDirectory(), directory);
  assert.equal(readChat('b')!.items, other);
  const page = { active: true, items: [item], requests: [], turnId: item.turnId };
  assert.equal(relay.page('a', page, false, display).items[0].text, 'Hello world!');
  const authoritative = { ...page, items: [{ ...item, text: 'Updated' }] };
  assert.equal(relay.page('a', authoritative, false, display).items[0].text, 'Updated');
  assert.equal(relay.page('a', page, true, display).items[0].text, 'Hello');
  assert.equal(relay.page('b', page, false, display).items[0].text, 'Hello');
  relay.delta({ ...delta, text: 'New', turnId: 'another' });
  assert.equal(relay.get('a')!.text, 'New');
  assert.equal(relay.page('a', page, false, display).items[0].text, 'Hello');
  relay.delete('a');
  assert.equal(relay.get('a'), undefined);
});

test('the sidebar and phone route nested requests to their root and clear them on refresh', () => {
  const request: Request = {
    id: 'r',
    kind: 'approval',
    questions: [],
    rootThreadId: 'root',
    text: 'Allow?',
    threadId: 'leaf',
  };
  const rows = ['root', 'leaf', 'other'].map((id) => ({ active: true, id }));
  const directory = createDirectory();
  directory.replace([], rows, [request]);
  const targets = questionTargets([request]);
  const expected = rows.map((row) => needsReply(row, targets));
  assert.deepEqual(expected, [true, false, false]);
  assert.deepEqual(
    directory.read().threads.map((row) => !!row.waiting),
    expected,
  );
  directory.replace([], rows, []);
  assert.deepEqual(directory.read().threads, rows);
});

test('a question appears once and only the owning chat gets its controls', () => {
  const summary = { active: true, id: 'a', waiting: 'input' as const };
  const prompt = { ...item, questions: [{ options: ['A', 'B'], title: 'Which?' }] };
  const request: Request = {
    id: 'r',
    itemId: item.id,
    kind: 'questions',
    questions: [],
    text: 'Which?',
    threadId: 'a',
    turnId: item.turnId,
  };
  const requests = [request, { ...request, id: 'other', threadId: 'b' }];
  const desktop = selectConversation(summary, [prompt], requests);
  const relay = createRelayGraph();
  const page = {
    active: true,
    items: [item],
    requests,
    sharedQueue: [{ id: 'next', text: 'Next' }],
    waitingFor: summary.waiting,
  };
  const phone = relay.page('a', page, false, display);
  assert.deepEqual(phone.items, []);
  assert.deepEqual(phone.items, desktop.items);
  assert.deepEqual(phone.requests, [request]);
  assert.deepEqual(phone.requests, desktop.requests);
  assert.equal(phone.waitingFor, undefined);
  assert.equal(desktop.waiting, undefined);
  const history = relay.page('a', page, true, display);
  assert.deepEqual(history.requests, []);
  assert.deepEqual(history.items, []);
  const previous = { ...item, turnId: 'previous' };
  const previousPage = relay.page('a', { ...page, items: [previous] }, true, display);
  assert.deepEqual(previousPage.items, [previous]);
  assert.equal(history.sharedQueue, undefined);
  assert.equal(history.waitingFor, undefined);
  assert.deepEqual(
    selectConversation(summary, [prompt], [{ ...request, rootThreadId: 'a', threadId: 'leaf' }])
      .items,
    [prompt],
  );
  const next = relay.page(
    'a',
    { active: true, items: [item], requests: [], waitingFor: 'input' },
    false,
    display,
  );
  assert.equal(next.waitingFor, 'input');
  assert.equal(next.sharedQueue, undefined);
  assert.deepEqual(next.items, [item]);
});

test('only a matching delivery ID removes a queued copy, even for identical text', () => {
  const queue = ['one', 'two'].map((clientId) => ({ clientId, text: 'Next' }));
  assert.deepEqual(visibleQueue(queue, [{ clientId: 'one' }]), [queue[1]]);
  assert.deepEqual(visibleQueue(queue, [{}]), queue);
});

test('history and final events preserve repeated item IDs in separate turns', () => {
  const next = { ...item, text: 'partial', turnId: 'new' };
  const final = { ...next, text: 'finished' };
  assert.deepEqual(mergeItems([item, next], [final]), [item, final]);
  assert.deepEqual(upsertById([item], final, sameItem), [item, final]);
  assert.deepEqual(upsertById([item, next], final, sameItem), [item, final]);
});

test('a sliding history page never replays the oldest reply after a streaming answer', () => {
  const old = { ...item, turnId: 'older' };
  const latest = { ...item, turnId: 'latest' };
  const delta = { ...latest, text: 'live' };
  const extra = { ...item, id: 'action' };
  assert.deepEqual(mergeItems([item, latest], [old, item, extra, delta], [old, item]), [
    item,
    extra,
    delta,
  ]);
  assert.deepEqual(mergeItems([item], [old, delta], [old]), [item, delta]);
});

test('redacted reconnect preserves identity and discards post-cancellation deltas from either provider', async () => {
  const { approval, delivery, interrupted, leaf, thread: root } = failures;
  const clientId = 'gleam-' + delivery.receipt;
  const row = toItem(
    {
      clientId,
      content: [{ text: delivery.text, type: 'text' }],
      id: 'original',
      type: 'userMessage',
    },
    interrupted.turnId,
    new Map(),
  )!;
  assert.equal(observeDelivery('sending', clientId, [row]), delivery.expected);
  assert.equal(observeDelivery('sending', clientId, [{ ...row, clientId: 'other' }]), 'sending');
  const req: Request = {
    id: String(approval.id),
    kind: 'approval',
    questions: [],
    rootThreadId: root,
    text: approval.command,
    threadId: leaf,
  };
  const selected = selectConversation({ active: false, id: root }, [row], [req]);
  assert.deepEqual(selected.requests, [req]);
  assert.equal(selected.items[0].clientId, clientId);
  const { conversation, readChat, ready } = setup();
  await ready;
  const buffer: Array<() => void> = [];
  const receive = streamEvents(
    (event) => {
      if (event.type === 'delta') {
        void conversation.delta({ input: { event } });
      }
    },
    (cb) => buffer.push(cb),
  );
  const claude = new ClaudeEvents('a');
  claude.receive({ message: { content: 'Start' }, type: 'user', uuid: interrupted.turnId });
  claude.receive({
    event: { message: { id: interrupted.itemId }, type: 'message_start' },
    type: 'stream_event',
  });
  const events = claude.receive({
    event: {
      delta: { text: interrupted.delta, type: 'text_delta' },
      index: 0,
      type: 'content_block_delta',
    },
    type: 'stream_event',
  });
  const late = events.find((e) => e.type === 'delta')!;
  assert.equal(late.turnId, interrupted.turnId);
  receive({ status: 'interrupted', threadId: 'a', turnId: interrupted.turnId, type: 'completed' });
  receive(late);
  receive({ ...late, id: interrupted.itemId });
  for (const flush of buffer) {
    flush();
  }
  assert.deepEqual(readChat('a')!.items, [item]);
  receive({ ...late, turnId: 'next' });
  buffer.at(-1)!();
  assert.equal(readChat('a')!.items.at(-1)?.text, interrupted.delta);
});
