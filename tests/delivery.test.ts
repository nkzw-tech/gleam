import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { outstanding } from '../src/delivery.ts';

const prompt = { id: 'a', text: 'Continue', turnId: 'one', type: 'user' } as const;
const send = { after: 'a', key: 'send', text: prompt.text };
const echo = { ...prompt, id: 'b', turnId: 'two' };

test('only subsequent user messages confirm repeated prompts', () => {
  assert.deepEqual(outstanding([send], [prompt, { ...echo, type: 'assistant' }]), [send]);
  assert.deepEqual(outstanding([send], [prompt, echo]), []);
  assert.deepEqual(outstanding([send], [echo]), [send]);
});
test('a turn receipt matches across pages and cannot confirm another turn', () => {
  const accepted = { ...send, turnId: 'two' };
  assert.deepEqual(outstanding([accepted], [echo]), []);
  assert.deepEqual(outstanding([accepted], [prompt, { ...echo, turnId: 'three' }]), [accepted]);
});
test('one echo only acknowledges one of two identical steers', () => {
  const steer = { ...send, key: 'other' };
  const pending = outstanding([send, steer], [prompt, echo]);
  assert.deepEqual(
    pending.map((m) => m.key),
    [steer.key],
  );
  assert.deepEqual(outstanding(pending, [prompt, echo]), pending);
  assert.deepEqual(outstanding(pending, [prompt, echo, { ...echo, id: 'c' }]), []);
});
test('older outboxes reconcile every recorded prompt even after follow-ups', () => {
  const first = { key: 'first', text: prompt.text };
  const second = { key: 'second', text: 'More' };
  const missing = { key: 'missing', text: 'Never delivered' };
  const history = [prompt, { ...echo, text: second.text }, { ...echo, id: 'c', text: 'Next' }];
  assert.deepEqual(outstanding([first, second, missing], history), [missing]);
  assert.deepEqual(outstanding([first], [{ ...prompt, type: 'assistant' }]), [first]);
});

test('Codex receipts survive prompt transformations and identical messages', () => {
  const first = { ...send, clientId: 'first' };
  const second = { ...send, clientId: 'second', key: 'second' };
  assert.deepEqual(
    outstanding([first, second], [{ ...echo, clientId: 'first', text: 'Use $mockup\n$mockup' }]),
    [second],
  );
  assert.deepEqual(outstanding([first], [prompt, { ...echo, clientId: 'second' }]), [first]);
  assert.deepEqual(outstanding([first], [prompt, echo]), [first]);
});
