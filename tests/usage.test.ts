import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { usage } from '../codex/usage.ts';
import { resetTime } from '../src/resetTime.ts';

test('usage countdown stays readable across reset boundaries', () => {
  const minute = 60_000;
  assert.equal(resetTime(0), 'Resetting…');
  assert.equal(resetTime(1), 'Resets in less than a minute');
  assert.equal(resetTime(minute), 'Resets in 1 minute');
  assert.equal(resetTime(60 * minute - 1), 'Resets in 1 hour');
  assert.equal(resetTime(85 * minute), 'Resets in 1h 25m');
  assert.equal(resetTime(27 * 60 * minute), 'Resets in 1d 3h');
});

test('partial updates preserve the other window and cap exhausted quotas', () => {
  const primary = { resetsAt: 123, usedPercent: 12, windowDurationMins: 300 };
  const before = usage({ primary });
  const after = usage({ primary: null, secondary: { ...primary, usedPercent: 110 } }, before);
  assert.deepEqual(after.primary, { minutes: 300, remaining: 88, reset: 123_000 });
  assert.equal(after.secondary?.remaining, 0);
  assert.equal(usage({}).primary, undefined);
});
