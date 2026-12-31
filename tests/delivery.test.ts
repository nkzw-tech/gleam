import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { observeDelivery, transitionDelivery } from '../codex/delivery.ts';
import { isUncertainDelivery, outstanding, recoverDelivery } from '../src/delivery.ts';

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

test('a crashed local dispatch cannot be resumed while awaiting a Codex receipt', () => {
  const sent = { ...send, clientId: 'gleam-desktop-send' };
  const next = { ...send, key: 'next' };
  const { queue, recover } = recoverDelivery([send, next], [sent], send.text);
  assert.deepEqual(queue, [next]);
  assert.deepEqual(recover, [sent]);
  assert.deepEqual(outstanding(recover, [echo]), [sent]);
  assert.deepEqual(outstanding(recover, [{ ...echo, clientId: sent.clientId }]), []);
  assert.deepEqual(recoverDelivery([send, next], [{ ...sent, turnId: 'two' }], ''), {
    queue: [next],
    recover: [],
  });
});

test('queue and history acknowledge the same prompt by ID across both clients', () => {
  const first = { ...send, clientId: 'first' };
  const second = { ...send, clientId: 'second', key: 'second' };
  const queue = [{ clientId: 'first' }];
  assert.deepEqual(outstanding([first, second], [echo], queue), [second]);
  assert.equal(observeDelivery('sending', 'first', [], queue), 'queued');
  assert.equal(observeDelivery('queued', 'first', []), 'queued');
  assert.equal(
    observeDelivery('queued', 'first', [{ clientId: 'first', type: 'userMessage' }], queue),
    'started',
  );
  assert.equal(
    observeDelivery('sending', 'first', [{ clientId: 'first', type: 'assistant' }]),
    'sending',
  );
});

test('late transport replies never forget a definitive receipt', () => {
  assert.equal(transitionDelivery('queued', 'ready'), 'queued');
  assert.equal(transitionDelivery('started', 'queued'), 'started');
  assert.equal(transitionDelivery('rejected', 'sending'), 'rejected');
  assert.equal(transitionDelivery('rejected', 'started'), 'started');
  assert.equal(isUncertainDelivery('socket disconnected'), true);
  assert.equal(isUncertainDelivery('write EPIPE'), true);
  assert.equal(isUncertainDelivery('invalid model'), false);
});
