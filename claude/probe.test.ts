import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { planUsage } from './probe.ts';

test('Claude reports remaining account limits without session costs or model caps', () => {
  const reset = '2027-01-01T02:00:00Z';
  const plan = {
    rate_limits: {
      five_hour: { resets_at: reset, utilization: 100 },
      seven_day: { resets_at: 'invalid', utilization: 78 },
      seven_day_opus: { utilization: 99 },
    },
    rate_limits_available: true,
    session: { total_cost_usd: 3 },
  };
  assert.deepEqual(planUsage(plan), {
    primary: { minutes: 300, remaining: 0, reset: Date.parse(reset) },
    secondary: { minutes: 10_080, remaining: 22, reset: null },
  });
  assert.equal(planUsage({ ...plan, rate_limits_available: false }).primary, undefined);
});
test('Missing or invalid Claude usage never looks like a full or exhausted window', () => {
  for (const utilization of [null, undefined, Number.NaN, -1, 101]) {
    const usage = planUsage({
      rate_limits: { five_hour: { utilization }, seven_day: { utilization: 0 } },
      rate_limits_available: true,
    });
    assert.equal(usage.primary, undefined);
    assert.equal(usage.secondary?.remaining, 100);
  }
  assert.equal(planUsage().secondary, undefined);
});
