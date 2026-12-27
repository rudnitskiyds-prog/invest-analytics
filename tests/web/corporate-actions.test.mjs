// Дробления, которых нет в списке ISS: свечи и операции приводятся к нынешним акциям. Сети нет.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchDailyCandleRows, fixCandles } from '../../web/lib/data.js';
import { fetchSplits } from '../../web/lib/symbol.js';
import { applySplits } from '../../web/lib/ledger.js';

const reply = (body) => async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const row = (begin, c) => ({ begin, open: c, high: c, low: c, close: c, volume: 5 });

test('fixCandles: BELU до 22.08.2024 делится на 8, IRAO до 20.01.2015 умножается на 100, прочие не меняются', () => {
  assert.deepEqual(fixCandles('BELU', [row('2024-08-15 00:00:00', 4680), row('2024-08-22 00:00:00', 714)]).map((r) => [r.close, r.high, r.volume]),
    [[585, 585, 5], [714, 714, 5]]);
  assert.ok(Math.abs(fixCandles('irao', [row('2014-12-18', 0.00712)])[0].close - 0.712) < 1e-12);
  const rows = [row('2014-12-18', 7)];
  assert.equal(fixCandles('SBER', rows), rows);
});

test('fetchDailyCandleRows берёт тикер из пути', async () => {
  const f = reply({ candles: { columns: ['begin', 'open', 'high', 'low', 'close', 'volume'], data: [['2024-08-15 00:00:00', 8, 8, 8, 8, 1]] } });
  const r = await fetchDailyCandleRows('/engines/stock/markets/shares/boards/TQBR/securities/BELU/candles.json', '2024-08-01', '2024-08-20', f);
  assert.equal(r[0].close, 1);
});

test('fetchSplits добавляет событие, и 2 старые акции BELU становятся 16', async () => {
  const f = reply({ splits: { columns: ['tradedate', 'secid', 'before', 'after'], data: [] } });
  const { splits, ok } = await fetchSplits('BELU', { fetchImpl: f });
  assert.ok(ok);
  assert.deepEqual(splits, [{ date: '2024-08-22', before: 1, after: 8 }]);
  const [t] = applySplits([{ date: '2024-01-10', type: 'BUY', secid: 'BELU', qty: 2, price: 5600, amount: 11200 }], { BELU: splits });
  assert.deepEqual([t.qty, t.price, t.amount], [16, 700, 11200]);
});
