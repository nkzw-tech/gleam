import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vite-plus/test';
import { answerText } from './blocker.ts';
import { Blockers } from './blockers.ts';
import { toItem } from './protocol.ts';

const marker = '::blocked{reason="Please grant access."}';
const text = 'I need access.\n\n' + marker;
const item = {
  contentItems: [
    {
      text: JSON.stringify({ kind: 'blocked', reason: 'Please grant access.' }),
      type: 'inputText',
    },
  ],
  id: 'answer',
  success: true,
  tool: 'gleam_blocked',
  type: 'dynamicToolCall',
};
const threadId = 'chat';
const done = { id: 'one', items: [], status: 'completed' };

test('prose cannot block a turn or resolve a review', () => {
  for (const source of [
    text,
    'Applied.\n::resolved{review="5d19d72c-6572-4c11-9d06-e825a0123d0b"}',
  ]) {
    assert.equal(answerText(source, 'final_answer', true), source);
    const message = { id: 'reply', text: source, type: 'agentMessage' };
    const view = toItem(message, 'one', new Map());
    assert.equal(view?.text, source);
    assert.equal(view?.resolvedReview, undefined);
    const cache = new Blockers(':memory:');
    cache.receive('item/completed', { item: message, threadId, turnId: done.id });
    cache.receive('turn/completed', { threadId, turn: { ...done, items: [message] } });
    assert.equal(cache.snapshot().size, 0);
  }
});

test('a streamed report only becomes a blocker on completion and survives a restart', () => {
  const home = mkdtempSync(join(tmpdir(), 'gleam-blockers-'));
  try {
    const path = join(home, 'cache.sqlite');
    const cache = new Blockers(path);
    cache.receive('turn/started', { threadId, turn: done });
    cache.receive('item/completed', { item, threadId, turnId: done.id });
    assert.equal(cache.snapshot().size, 0);
    cache.receive('turn/completed', { threadId, turn: done });
    const relay = new Blockers(path);
    assert.equal(relay.visible(threadId).blocker, 'Please grant access.');
    relay.receive('turn/started', { threadId, turn: { ...done, id: 'two' } });
    assert.equal(cache.snapshot().size, 0);
    relay.receive('turn/completed', { threadId, turn: { ...done, items: [item] } });
    assert.equal(cache.snapshot().size, 0);
    relay.receive('turn/completed', {
      threadId,
      turn: { ...done, error: { message: 'Service unavailable' }, id: 'two', status: 'failed' },
    });
    assert.equal(cache.visible(threadId).blocker, 'Service unavailable');
    cache.reconcile(threadId, { ...done, id: 'three' });
    assert.equal(cache.snapshot().size, 0);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test('final prose, partial reads and explicit dismissal preserve native blocker state', () => {
  const cache = new Blockers();
  const answer = { id: 'reply', text: 'Please verify.', type: 'agentMessage' };
  const full = { ...done, items: [item, answer] };
  cache.reconcile(threadId, full);
  cache.reconcile(threadId, { ...done, items: [answer] });
  assert.equal(cache.visible(threadId).blocker, 'Please grant access.');
  assert(cache.dismiss(threadId, done.id));
  cache.reconcile(threadId, full);
  assert.equal(cache.visible(threadId).blocker, undefined);
  cache.reconcile(threadId, { ...full, id: 'two' });
  assert.equal(cache.visible(threadId).blocker, 'Please grant access.');
});

test('blocked goals, retries, failures and interruptions stay distinct', () => {
  const cache = new Blockers();
  cache.receive('error', { threadId });
  cache.receive('turn/completed', {
    threadId,
    turn: { ...done, items: [item], status: 'interrupted' },
  });
  assert.equal(cache.snapshot().size, 0);
  cache.receive('thread/goal/updated', { goal: { status: 'blocked', threadId }, turnId: 'one' });
  cache.receive('turn/completed', { threadId, turn: done });
  assert.match(cache.visible(threadId).blocker ?? '', /goal/);
  cache.receive('thread/goal/cleared', { threadId });
  assert.equal(cache.snapshot().size, 0);
  cache.reconcile(threadId, { ...done, items: [item] });
  cache.receive('thread/goal/cleared', { threadId });
  assert.equal(cache.visible(threadId).blocker, 'Please grant access.');
  cache.receive('thread/status/changed', { status: { type: 'active' }, threadId });
  assert.equal(cache.snapshot().size, 0);
});

test('dismissal survives rereading the same turn and never hides a later failure', () => {
  const cache = new Blockers();
  const failure = { ...done, status: 'failed' };
  cache.reconcile(threadId, failure);
  assert.equal(cache.dismiss(threadId, 'stale'), false);
  assert.equal(cache.dismiss(threadId, failure.id), true);
  cache.reconcile(threadId, failure);
  assert.equal(cache.snapshot().size, 0);
  cache.reconcile(threadId, { ...failure, id: 'next' });
  assert.equal(cache.snapshot().size, 1);
  assert.equal(cache.dismiss(threadId, failure.id), false);
});

test('only a complete scheduled notification becomes a Markdown answer', () => {
  const body =
    'Run `brew upgrade vp`.\n\n[Security advisory](https://github.com/advisories/GHSA-wjh6-3hx9-jchm)';
  const notification = `<heartbeat>
  <automation_id>daily-security-audit</automation_id>
  <decision>NOTIFY</decision>
  <message>${body}</message>
</heartbeat>`;
  assert.equal(
    toItem({ id: 'notification', text: notification, type: 'agentMessage' }, 'turn', new Map())
      ?.text,
    body,
  );
  assert.equal(answerText(notification, undefined, true), body);
  for (let i = 1; i < notification.length; i++) {
    assert.equal(answerText(notification.slice(0, i), undefined, true), '');
  }
  const silent = notification.replace('NOTIFY', 'DONT_NOTIFY');
  assert.equal(answerText(silent, 'final_answer'), '');
  assert.equal(answerText('  ' + silent + '\n'), '');
  assert.equal(answerText(silent.replace('<message>' + body + '</message>', '')), '');
  for (let i = 1; i <= silent.length; i++) {
    assert.equal(answerText(silent.slice(0, i), undefined, true), '');
  }
  assert.equal(answerText(silent, 'commentary'), silent);
  assert.equal(answerText(notification, 'commentary'), notification);
  assert.equal(
    toItem(
      { content: [{ text: notification, type: 'text' }], id: 'user', type: 'userMessage' },
      'turn',
      new Map(),
    )?.text,
    notification,
  );
  for (const example of [
    'Here is the alert:\n' + notification,
    '> ' + notification,
    '~~~\n' + notification + '\n~~~',
    notification + '\nMore',
    notification.slice(0, -1),
    silent.slice(0, -1),
    silent + notification,
    'Example: ' + silent,
    silent.replace('DONT_NOTIFY', 'UNKNOWN'),
  ]) {
    assert.equal(answerText(example), example);
  }
});
