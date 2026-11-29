import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildComparison, yieldToMaturity, loadComparisonInstrument, rankExtremes } from '../../web/lib/compare.js';
import { close, routeFetch } from './_helpers.mjs';

test('три бумаги: выплаты реинвестируются, YTD использует декабрь даже при позднем начале графика', () => {
  const dates = ['2025-12-31', '2026-01-31', '2026-02-27'];
  const january = '2026-01-10', february = '2026-02-10';
  const dividends = [{ date: january, value: 10 }, { date: february, value: 1 }];
  const coupons = [{ date: january, value: 20 }, { date: february, value: 5 }];
  const { rows, dates: common } = buildComparison([
    { key: 'A', kind: 'share', price: { dates, values: [100, 90, 99] }, flows: dividends },
    { key: 'B', kind: 'bond', price: { dates, values: [1000, 980, 990] }, flows: coupons, schedule: { coupons, amortizations: [] } },
    { key: 'C', kind: 'series', price: { dates, values: [200, 210, 220] }, flows: [] },
  ], '2026-01-31', '2026-02-28');
  assert.deepEqual(common, dates.slice(1));
  assert.deepEqual(rows.map((r) => r.series.values[0]), [100, 100, 100]);
  assert.deepEqual(rows.map((r) => [r.dividendYield, r.coupons]), [[1 / 90, null], [null, 5], [null, null]]);
  assert.deepEqual(rows[0].dividendHistory, { dates: [february], values: [1 / 90] });
  assert.deepEqual(rows[1].couponHistory, { dates: [february], values: [5] });
  close(rows[0].ytd, 100 / 90 - 1, 1e-12, 'полный YTD с дивидендами');
  close(rows[1].ytd, 995 / 980 - 1, 1e-12, 'полный YTD с купонами');
  close(rows[2].ytd, 0.10, 1e-12, 'готовый ряд индекса');
});

test('подсветка учитывает направление, ничьи и отсутствие данных', () => {
  assert.deepEqual(rankExtremes([-0.42, -0.20, -0.20, null], 1), ['worst', 'best', 'best', null]);
  assert.deepEqual(rankExtremes([0.2, 0, NaN, 0.5], -1), [null, 'best', null, 'worst']);
  assert.deepEqual(rankExtremes([0, 0, null], -1), [null, null, null]);
  assert.deepEqual(rankExtremes([null, 10], 1), [null, null]);
});

test('без базы прошлого года или при неизвестной выплате YTD не подставляется', () => {
  const dates = ['2026-01-10', '2026-01-15'];
  const price = { dates, values: [100, 99] };
  const { rows } = buildComparison([
    { key: 'A', kind: 'share', price, flows: [{ date: '2026-01-15', value: null }] },
    { key: 'B', kind: 'series', price, flows: [] },
  ], dates[0], dates[1]);
  assert.deepEqual(rows.map((r) => r.ytd), [null, null]);
  assert.equal(rows[0].dividendYield, null);
  assert.match(rows[0].warning, /выплат/);
});

test('YTM включает грязную цену, купоны и погашение без двойного учёта номинала', () => {
  const valuation = { date: '2025-01-01', face: 1000, price: 1010 };
  const maturity = '2026-01-01';
  const coupon = [{ date: maturity, value: 110 }];
  const redemption = [{ date: maturity, value: 1000 }];
  const expected = (1110 / 1010) ** (365.25 / 365) - 1;
  close(yieldToMaturity(valuation, maturity, coupon, redemption), expected, 1e-10, 'полный возврат');
  close(yieldToMaturity(valuation, maturity, coupon, []), expected, 1e-10, 'возврат в дату погашения');
  assert.equal(yieldToMaturity(valuation, maturity, [{ date: maturity, value: null }], redemption), null);
  assert.equal(yieldToMaturity(valuation, maturity, [{ date: '2025-03-01', value: 10 }], redemption), null);
});

test('облигация: история ISS переводится в цены с НКД на исторический номинал', async () => {
  const dates = ['2025-12-31', '2026-01-05'];
  const board = { columns: ['boardid', 'engine', 'market', 'is_primary'], data: [['TQOB', 'stock', 'bonds', 1]] };
  const f = routeFetch((url) => {
    if (url.includes('/bondization/')) return {
      coupons: { columns: ['coupondate', 'value_rub'], data: [['2026-01-03', 15]] },
      amortizations: { columns: ['amortdate', 'value_rub'], data: [['2026-01-03', 100]] },
    };
    if (url.includes('/history/')) return { history: {
      columns: ['TRADEDATE', 'CLOSE', 'ACCINT', 'FACEVALUE', 'CURRENCYID'],
      data: [[dates[0], 100, 12, 1000, 'SUR'], [dates[1], 100, 1, 900, 'SUR']],
    } };
    return { boards: board, description: {
      columns: ['name', 'value'],
      data: [['FACEUNIT', 'SUR'], ['MATDATE', '2028-02-15'], ['FACEVALUE', 900]],
    } };
  });
  const i = await loadComparisonInstrument('BND', { dates, values: [100, 100] }, dates[0], dates[1], { fetchImpl: f });
  assert.deepEqual(i.price, { dates, values: [1012, 901] });
  const { rows } = buildComparison([i, { key: 'C', price: { dates, values: [100, 101] }, flows: [] }], dates[0], dates[1]);
  close(rows[0].ytd, (901 + 115) / 1012 - 1, 1e-12, 'YTD на грязных ценах с выплатами');
  assert.equal(rows[0].amortizations, 100);
  assert.equal(rows[0].coupons, 15);
});
