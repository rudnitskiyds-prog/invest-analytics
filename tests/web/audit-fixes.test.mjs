// Исправления аудита сайта: TWR, сплиты, составной бенчмарк, TD/TE и комиссии в скринере. Без сети.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { runBacktest } from '../../web/lib/backtest.js';
import { computeAll } from '../../web/lib/metrics.js';
import * as L from '../../web/lib/ledger.js';
import * as A from '../../web/lib/portfolio-analytics.js';
import { fundBenchmark } from '../../web/lib/symbol.js';
import { loadScreener } from '../../web/lib/screener.js';
import { response, routeFetch, close, closeArr } from './_helpers.mjs';

describe('TWR', () => {
  const dates = Array.from({ length: 36 }, (_, i) => new Date(Date.UTC(2020, i + 1, 0)).toISOString().slice(0, 10));
  const frame = { dates, cols: { A: dates.map((_, i) => 100 * 1.01 ** i) } };
  const cfg = { weights: { A: 1 }, initial: 1000, rebalance: 'none' };

  test('постоянная доходность: коэффициенты не меняются от взносов', () => {
    const plain = runBacktest(frame, cfg);
    const paid = runBacktest(frame, { ...cfg, contribution: 500, contributionFreq: 'M' });
    assert.ok(paid.equity.values.at(-1) > plain.equity.values.at(-1) * 5);
    assert.deepEqual(plain.twr.values, plain.equity.values);
    closeArr(paid.twr.values, plain.equity.values, 1e-7, 'twr');
    const a = computeAll(plain.twr, null, 0, 'M'), b = computeAll(paid.twr, null, 0, 'M');
    for (const k of ['cagr', 'total_return', 'max_drawdown']) close(b[k], a[k], 1e-9, k);
  });

  test('вручную: взнос 100 в каждую из двух дат, цена −50 % (паритет с Python)', () => {
    const r = runBacktest({ dates: ['2020-01-31', '2020-02-29', '2020-03-31'], cols: { A: [100, 50, 50] } },
      { ...cfg, contribution: 100, contributionFreq: 'M' });
    closeArr(r.equity.values, [1100, 650, 650], 1e-9, 'equity');
    closeArr(r.twr.values, [1000, 500, 500], 1e-9, 'twr');
  });
});

const SPLIT = { TRNFP: [{ date: '2024-02-21', before: 1, after: 100 }] };
const T = (date, qty, price, o = {}) => ({ id: o.id ?? 1, portfolio_id: 1, date, type: 'BUY', secid: o.secid ?? 'TRNFP',
  asset_id: null, qty, price, amount: qty * price, fee: 0, note: '' });

describe('applySplits', () => {
  test('2 TRNFP до сплита 1:100 — 200 бумаг, сумма та же; в день сплита не меняется', () => {
    const tx = [T('2024-01-10', 2, 150000), T('2024-02-21', 10, 1500), T('2024-01-10', 10, 300, { secid: 'SBER' })];
    const copy = structuredClone(tx);
    const out = L.applySplits(tx, SPLIT);
    assert.deepEqual(out.map((t) => [t.qty, t.price, t.amount]), [[200, 1500, 300000], [10, 1500, 15000], [10, 300, 3000]]);
    assert.deepEqual(tx, copy);
    assert.deepEqual(L.applySplits(tx), copy);
    assert.deepEqual(L.applySplits([], SPLIT), []);
  });

  test('overview: стоимость после дробления = 200 × 1500', () => {
    const book = A.makeBook({ version: 2, nextId: 9, assets: [], valuations: [],
      portfolios: [{ id: 1, name: 'P', kind: 'broker', created: '2024-01-01', benchmark: 'MCFTR', target: {}, rebalance: 'A', band: 0.05,
        last_rebalance: null, goals: { income_month: null, return_year: null } }],
      transactions: [T('2024-01-10', 2, 150000)] });
    const market = { today: '2024-06-01', quotes: { TRNFP: { price: 1500, change: 0, name: 'Транснефть' } },
      meta: { TRNFP: { class: 'share', name: 'Транснефть' } }, prices: { dates: [], cols: {} }, bench: {}, coupons: {}, bonds: {},
      dividends: {}, splits: SPLIT, warnings: [] };
    const o = A.overview(book, market);
    assert.equal(o.value, 300000);
    assert.equal(o.profit, 0);
  });

  const blk = (columns, data) => ({ columns, data });
  const routes = (splitsOk) => routeFetch((u) => {
    if (/splits/.test(u)) return splitsOk ? { splits: blk(['tradedate', 'secid', 'before', 'after'], [['2024-02-21', 'TRNFP', 1, 100], ['2999-01-01', 'TRNFP', 1, 10]]) } : undefined;
    if (/dividends\.json/.test(u)) return { data: { TRNFP: [{ record_date: '2023-07-01', value: 166.652, currency: 'RUB' }, { record_date: '2024-07-01', value: 170, currency: 'RUB' }] } };
    if (/\/iss\/securities\/TRNFP\.json/.test(u)) return { description: blk(['name', 'title', 'value'], [['SECID', '', 'TRNFP'], ['TYPE', '', 'preferred_share'], ['GROUP', '', 'stock_shares']]),
      boards: blk(['secid', 'boardid', 'market', 'engine', 'is_primary'], [['TRNFP', 'TQBR', 'shares', 'stock', 1]]) };
    return undefined;
  });
  const book = () => A.makeBook({ version: 2, nextId: 9, assets: [], valuations: [], portfolios: [{ id: 1, name: 'P' }], transactions: [T('2024-01-10', 2, 150000)] });

  test('loadMarket: сплиты без будущих; дивиденды T-Invest уже в новых бумагах и второй раз не делятся', async () => {
    const m = await A.loadMarket(book(), { base: './d1/', fetchImpl: routes(true), today: '2024-08-01', benchmarks: [] });
    assert.deepEqual(m.splits, SPLIT);
    closeArr(m.dividends.TRNFP.map((d) => d.value).sort((a, b) => a - b), [166.652, 170], 1e-9, 'дивиденды');
    assert.ok(!m.warnings.some((w) => /сплитов/.test(w.message)));
  });

  test('прогноз: дивиденд до сплита 1:10 внутри 12 месяцев — 2 старые бумаги = 20 новых × 3,6', async () => {
    const m = { today: '2024-08-01', quotes: { TRNFP: { price: 300 } }, meta: { TRNFP: { class: 'share', name: 'T' } },
      prices: { dates: [], cols: {} }, bench: {}, coupons: {}, bonds: {}, warnings: [], splits: { TRNFP: [{ date: '2024-02-21', before: 1, after: 10 }] },
      dividends: { TRNFP: [{ recordDate: '2024-01-15', exDate: '2024-01-15', value: 3.6, currency: 'RUB', paymentDate: '2024-01-25' }] } };
    assert.ok(Math.abs(A.incomeForecast(book(), m).total - 72) < 1e-9);
  });

  test('loadMarket: список сплитов недоступен — предупреждение, без исключения', async () => {
    const m = await A.loadMarket(book(), { base: './d2/', fetchImpl: routes(false), today: '2024-08-01', benchmarks: [] });
    assert.deepEqual(m.splits, {});
    assert.ok(m.warnings.some((w) => /сплитов/.test(w.message)));
  });
});

describe('fundBenchmark: составной бенчмарк', () => {
  const key = (indexText, o = {}) => fundBenchmark({ indexText, ...o }).key;
  test('берётся компонент с наибольшим весом, а не первый по тексту', () => {
    assert.equal(key('5 % RUSFAR • 95 % MCFTR'), 'MCFTR');
    assert.equal(key('30% индекса RGBITR; 70% индекса RUCBTRNS'), 'RUCBTRNS');
    assert.equal(key('4,5 % MCFTR • 95,5 % RUGBITR1Y'), 'RUGBITR1Y');
    assert.equal(fundBenchmark({ indexText: '95 % MCFTR • 5 % RUSFAR' }).source, 'doc');
  });
  test('старший компонент без кода — по классу из его текста, а не по коду младшего', () => {
    const r = fundBenchmark({ indexText: '80 % индекс государственных облигаций • 20 % MCFTR' });
    assert.deepEqual([r.key, r.source], ['RGBITR', 'class']);
    assert.equal(key('90 % золото • 10 % RUSFAR'), 'GOLD_CBR');
  });
  test('текст ПДУ важнее класса фонда; пустой текст — по классу', () => {
    assert.equal(key('Russian Overnight Funding Average Rate', { assetClass: 'Акции' }), 'RUONIA');
    assert.equal(key('облигации с переменным купоном'), 'RUFLBITR');
    assert.equal(key(null, { assetClass: 'Облигации' }), 'RUCBTRNS');
    assert.equal(key(''), 'MCFTR');
  });
});

describe('скринер фондов: TD/TE, комиссия, СЧА', () => {
  const ids = ['IDX', 'ACT', 'BAD', 'EDGE', 'FEE'];
  const per = (td) => ({ periods: { '1Y': { td_ann: td, te_ann: 0.01 } } });
  const files = {
    'symbol_stats.json': { items: Object.fromEntries(ids.map((s) => [s, { class: 'fund' }])) },
    'fund_benchmarks.json': ids.map((s) => ({ ticker: s, category: s === 'ACT' ? 'active' : 'index' })),
    'fund_tracking.json': { funds: [['IDX', -0.01], ['ACT', -0.01], ['BAD', 0.07], ['EDGE', -0.05], ['FEE', -0.07]].map(([ticker, td]) => ({ ticker, ...per(td) })) },
    // комиссия: нулевые значения — «нет данных», берётся следующий источник
    'tinvest_etfs.json': { data: [{ ticker: 'IDX', isin: 'I1', fixed_commission: 0 }, { ticker: 'ACT', isin: 'I2', fixed_commission: 0.8 }, { ticker: 'FEE', isin: 'I5', fixed_commission: 3 }] },
    'rusetfs_funds.json': { data: [{ ticker: 'IDX', commission_pct: 0, aum_rub: 5 }, { ticker: 'ACT', aum_rub: 0 }] },
    'cbr_funds.json': { funds: [{ isin: 'I1', fee_total_pct: 1.2 }] },
    'fund_aum.json': { funds: { IDX: { aum_rub: 0 } } },
  };
  const fetchImpl = async (url) => {
    const body = files[url.split('/').pop()];
    return body === undefined ? response('', { status: 404 }) : response(body);
  };

  test('TD/TE только у category=index и при |TD| − комиссия ≤ 5 п.п.', async () => {
    const rows = Object.fromEntries((await loadScreener('funds', { base: '/audit/', fetchImpl })).rows.map((r) => [r.secid, r]));
    assert.deepEqual([rows.IDX.td_1y, rows.IDX.te_1y], [-0.01, 0.01]);
    assert.deepEqual([rows.ACT.td_1y, rows.ACT.te_1y], [null, null]);
    assert.deepEqual([rows.BAD.td_1y, rows.BAD.te_1y], [null, null]);
    assert.equal(rows.EDGE.td_1y, -0.05, 'ровно 5 п.п. — показываем');
    assert.equal(rows.FEE.td_1y, -0.07, '7 % − комиссия 3 % = 4 п.п.');
    close(rows.IDX.commission, 0.012, 1e-12, 'комиссия из витрины ЦБ');
    close(rows.ACT.commission, 0.008, 1e-12, 'комиссия T-Invest');
    assert.equal(rows.IDX.aum_rub, 5, 'нулевая СЧА пропускается');
    assert.equal(rows.ACT.aum_rub, null);
  });
});
