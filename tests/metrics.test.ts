import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { metrics } from '../src/metrics.ts';
test('metrics preserve row order, raw precision and independent scales', () => {
  const data = metrics([
    ['Day', 'Snow', 'Wind'],
    ['Friday', '39.9 cm', '82 km/h'],
    ['Saturday', '26.70 cm', '6 km/h'],
  ]);
  assert.deepEqual(data?.labels, ['Friday', 'Saturday']);
  assert.deepEqual(
    data?.columns.map((c) => c.max),
    [39.9, 82],
  );
  assert.equal(data?.columns[0].cells[1], '26.70 cm');
});
test('ambiguous comparisons stay tables', () => {
  for (const [key, a, b] of [
    ['Time', '2 ms', '1 s'],
    ['Cost', '4', 'unknown'],
    ['Change', '-1%', '9%'],
    ['Port', '80', '443'],
    ['Value', '0', '0'],
  ]) {
    assert.equal(
      metrics([
        ['Item', key],
        ['A', a],
        ['B', b],
      ]),
      undefined,
    );
  }
});
