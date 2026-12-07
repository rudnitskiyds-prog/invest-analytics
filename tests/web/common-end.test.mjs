import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commonEnd } from '../../web/lib/data.js';

test('commonEnd: оборвавшийся ряд задаёт конец общего периода', () => {
  const s = (...dates) => ({ dates, values: dates.map(() => 1) });
  const r = commonEnd({ a: s('2024-01-31', '2024-06-30'), b: s('2024-01-31', '2024-03-31') });
  assert.deepEqual([r.end, r.key, r.cut], ['2024-03-31', 'b', true]);
  assert.equal(commonEnd({ a: s('2024-06-28'), b: s('2024-06-30') }).cut, false);
});
