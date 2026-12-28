import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vite-plus/test';
import { answerText, blockerReason } from './blocker.ts';
import { Blockers } from './blockers.ts';
import { toItem } from './protocol.ts';

const marker = '::blocked{reason="Please grant access."}';
const text = 'I need access.\n\n' + marker;
const item = { id: 'answer', phase: 'final_answer', text, type: 'agentMessage' };
const threadId = 'chat';
const done = { id: 'one', items: [], status: 'completed' };

test('only a standalone terminal directive in a final reply counts', () => {
  assert.equal(toItem(item, 'one', new Map())?.text, 'I need access.');
  for (let end = 1; end <= marker.length; end++) {
    assert.equal(
      answerText('I need access.\n\n' + marker.slice(0, end), 'final_answer', true),
      'I need access.',
    );
  }
  for (const source of [
    'I am blocked',
    'Try ' + marker,
    marker + '\nmore',
    '    ' + marker,
    '~~~\n' + marker + '\n~~~',
    '::blocked{reason="  "}',
    '::blocked{reason=invalid}',
  ]) {
    assert.equal(blockerReason(source), undefined);
    assert.equal(answerText(source), source);
  }
  assert.equal(blockerReason(text, 'commentary'), undefined);
  assert.equal(
    toItem(
      { content: [{ text, type: 'text' }], id: 'prompt', type: 'userMessage' },
      'one',
      new Map(),
    )?.text,
    text,
  );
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

test('only a final assistant line can resolve an individual mockup', () => {
  const token = '5d19d72c-6572-4c11-9d06-e825a0123d0b';
  const line = '::resolved{review="' + token + '"}';
  const text = 'Implemented.\n' + line;
  assert.equal(answerText(text), 'Implemented.');
  assert.equal(toItem({ ...item, text }, 'one', new Map())?.resolvedReview, token);
  for (const source of [
    line,
    'Example ' + line,
    '~~~\n' + line + '\n~~~',
    'Implemented.\n::resolved{review="all"}',
  ]) {
    assert.equal(answerText(source), source);
  }
  assert.equal(answerText(text, 'commentary'), text);
});
