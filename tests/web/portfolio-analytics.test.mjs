// Аналитика «Моего портфеля» v2 (web/lib/portfolio-analytics.js) и нерыночные активы в web/lib/ledger.js.
// Только синтетические данные: market собирается вручную (без loadMarket и сети), значения посчитаны вручную.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import * as L from '../../web/lib/ledger.js';
import * as A from '../../web/lib/portfolio-analytics.js';
import { close, routeFetch } from './_helpers.mjs';

const EPS = 1e-9;
let _id = 1000;
/** Операция v2. */
const T = (pid, date, type, o = {}) => ({ id: o.id ?? ++_id, portfolio_id: pid, date, type, secid: o.secid ?? null, asset_id: o.asset_id ?? null,
  qty: o.qty ?? 0, price: o.price ?? 0, amount: o.amount ?? (o.qty ?? 0) * (o.price ?? 0), fee: o.fee ?? 0, note: o.note ?? '' });
const P = (id, name, o = {}) => ({ id, name, kind: o.kind ?? 'broker', created: '2024-01-01', benchmark: o.benchmark ?? 'MCFTR', target: {},
  rebalance: 'A', band: 0.05, last_rebalance: null, goals: { income_month: null, return_year: null, ...(o.goals || {}) } });
const state = (o) => ({ version: 2, nextId: 1, portfolios: [], assets: [], valuations: [], transactions: [], ...o });
/** Синтетический market: quotes/meta по таблице {SECID: {price, cls, name, sector, issuer, change}}. */
function market(today, sec = {}, extra = {}) {
  const quotes = {}, meta = {};
  for (const [s, q] of Object.entries(sec)) {
    const change = q.change ?? 0;
    quotes[s] = { price: q.price ?? null, prev: q.price != null ? q.price - change : null, change, changePct: q.price ? change / (q.price - change) : null,
      name: q.name ?? s, kind: q.cls, board: null, market: null, faceValue: null, currency: 'RUB', lot: 1 };
    meta[s] = { class: q.cls ?? 'share', name: q.name ?? s, sector: q.sector ?? null, issuer: q.issuer ?? q.name ?? s, isin: null, board: null };
  }
  return { today, start: '2020-01-01', quotes, meta, prices: { dates: [], cols: {} }, bench: {}, coupons: {}, bonds: {}, dividends: {}, warnings: [], ...extra };
}
const sumOf = (a, f) => a.reduce((s, x) => s + f(x), 0);

// ============================================================ нерыночный актив (ledger.js)
describe('нерыночный актив: стоимость, вложения, изъятия', () => {
  const AID = 10;
  const tx = [
    T(1, '2024-01-01', 'DEPOSIT', { amount: 200000 }),
    T(1, '2024-01-10', 'BUY', { asset_id: AID, amount: 100000 }),
    T(1, '2024-07-15', 'BUY', { asset_id: AID, amount: 20000 }),           // довложение после оценки
    T(1, '2024-08-01', 'SELL', { asset_id: AID, amount: 65000 }),          // частичное изъятие: доля 65000/130000 = 0,5
    T(1, '2024-08-10', 'INCOME', { asset_id: AID, amount: 3000 }),
    T(1, '2024-09-01', 'SELL', { asset_id: AID, amount: 70000 }),          // больше стоимости — полное изъятие
  ];
  const vals = [{ id: 1, asset_id: AID, date: '2024-06-30', value: 110000 }];
  const pos = (d) => L.positions(tx.filter((t) => t.date <= d), { valuations: vals.filter((v) => v.date <= d) }).positions.find((p) => p.nonMarket);

  test('keyOf: тикер, asset:<id>, null', () => {
    assert.equal(L.keyOf({ secid: 'SBER' }), 'SBER');
    assert.equal(L.keyOf({ secid: null, asset_id: 7 }), 'asset:7');
    assert.equal(L.keyOf({ secid: null, asset_id: null }), null);
  });
  test('до первой оценки стоимость = вложенное; после — оценка; довложение после оценки прибавляется', () => {
    let p = pos('2024-03-01');
    assert.deepEqual([p.key, p.assetId, p.value, p.invested, p.valued], [`asset:${AID}`, AID, 100000, 100000, false]);
    p = pos('2024-06-30');
    assert.deepEqual([p.value, p.invested, p.valued], [110000, 100000, true]);
    p = pos('2024-07-20');
    assert.deepEqual([p.value, p.invested], [130000, 120000]);
  });
  test('частичное изъятие: вложенное × доля списывается, остаток — реализованный', () => {
    const p = pos('2024-08-05');
    assert.equal(p.value, 65000); assert.equal(p.invested, 60000); assert.equal(p.realized, 65000 - 60000);
  });
  test('полное изъятие: стоимость и вложенное 0, реализованный копится, INCOME — доход позиции', () => {
    const p = pos('2024-09-05');
    assert.equal(p.value, 0); assert.equal(p.invested, 0);
    assert.equal(p.realized, 5000 + (70000 - 60000)); assert.equal(p.income, 3000);
  });
  test('assetValues по датам (0 до первой операции)', () => {
    const dates = ['2024-01-09', '2024-01-10', '2024-06-29', '2024-06-30', '2024-07-15', '2024-08-01', '2024-09-01', '2024-12-31'];
    const v = L.assetValues(tx, vals, dates).get(String(AID));
    assert.deepEqual(v, [0, 100000, 100000, 110000, 130000, 65000, 0, 0]);
  });
  test('комиссия при вложении без оценки входит в стоимость (вложенное нетто)', () => {
    const p = L.positions([T(1, '2024-01-10', 'BUY', { asset_id: 3, amount: 1000, fee: 10 })]).positions[0];
    assert.equal(p.invested, 1010); assert.equal(p.value, 1010); assert.equal(p.valued, false);
  });
  test('valueHistory: стоимость нерыночного актива входит в value, даты оценок — в календарь', () => {
    const h = L.valueHistory(tx, { dates: [], cols: {} }, { valuations: vals });
    const at = (d) => h.value[h.dates.indexOf(d)];
    assert.ok(h.dates.includes('2024-06-30'));
    assert.equal(at('2024-01-10'), 200000);                      // 100000 денег + 100000 актив
    assert.equal(at('2024-06-30'), 210000);
    assert.equal(at('2024-09-01'), 218000);                      // всё в деньгах: 200000 − 120000 + 65000 + 3000 + 70000
    close(h.twr[h.twr.length - 1], 218000 / 200000, EPS, 'TWR без внешних потоков = рост стоимости');
  });
  test('holdings / overview / profitBreakdown на книге с этим активом', () => {
    const st = state({ portfolios: [P(1, 'Альт', { kind: 'alt' })], assets: [{ id: AID, portfolio_id: 1, name: 'Квартира', class: 'real_estate', note: '' }],
      valuations: vals, transactions: tx });
    const book = A.makeBook(st, null);
    const m = market('2024-08-05');
    const h = A.holdings(book, m);
    const row = h.find((r) => r.key === `asset:${AID}`);
    assert.equal(row.name, 'Квартира'); assert.equal(row.class, 'real_estate'); assert.equal(row.portfolioId, 1);
    assert.equal(row.value, 65000); assert.equal(row.invested, 60000); assert.equal(row.unrealized, 5000); assert.equal(row.realized, 5000);
    assert.equal(row.totalPnl, 10000); close(row.totalPnlPct, 10000 / 120000, EPS, 'к сумме всех вложений');
    assert.equal(row.noValuation, false);
    const cash = h[h.length - 1];
    assert.equal(cash.key, 'cash'); assert.equal(cash.value, 200000 - 120000 + 65000);
    const o = A.overview(book, m);
    assert.equal(o.value, 210000); assert.equal(o.profit, 10000);
    // после полного выхода: закрытая позиция только с includeClosed
    const m2 = market('2024-09-05');
    assert.ok(!A.holdings(book, m2).some((r) => r.key === `asset:${AID}`));
    const closed = A.holdings(book, m2, undefined, { includeClosed: true }).find((r) => r.key === `asset:${AID}`);
    assert.equal(closed.open, false); assert.equal(closed.value, 0);
    const pb = A.profitBreakdown(book, m2);
    assert.equal(pb.realized, 15000); assert.equal(pb.income, 3000); assert.equal(pb.revaluation, 0);
    assert.equal(pb.total, A.overview(book, m2).value - 200000);
  });
  test('актив без оценок: noValuation, стоимость = вложенное, предупреждение в overview', () => {
    const st = state({ portfolios: [P(1, 'Вклады', { kind: 'deposit' })], assets: [{ id: 5, portfolio_id: 1, name: 'Вклад «Тест»', class: 'deposit', note: '' }],
      transactions: [T(1, '2024-01-01', 'DEPOSIT', { amount: 50000 }), T(1, '2024-01-02', 'BUY', { asset_id: 5, amount: 50000 })] });
    const book = A.makeBook(st);
    const m = market('2024-06-01');
    const row = A.holdings(book, m).find((r) => r.assetId === 5);
    assert.equal(row.noValuation, true); assert.equal(row.value, 50000);
    assert.ok(A.overview(book, m).warnings.some((w) => /Вклад «Тест»/.test(w.message) && /нет оценки/.test(w.message)));
  });
});

// ============================================================ книга
describe('makeBook', () => {
  const st = state({
    portfolios: [P(1, 'A'), P(2, 'B')],
    assets: [{ id: 3, portfolio_id: 2, name: 'X', class: 'other', note: '' }],
    valuations: [{ id: 4, asset_id: 3, date: '2024-02-01', value: 5 }],
    transactions: [T(2, '2024-01-02', 'BUY', { id: 6, asset_id: 3, amount: 5 }), T(1, '2024-01-01', 'BUY', { id: 5, secid: 'SBER', qty: 1, price: 1 }),
      T(1, '2024-01-01', 'DEPOSIT', { id: 7, amount: 1 })],
  });
  test('null — все портфели; операции по дате и id; ключи', () => {
    const b = A.makeBook(st, null);
    assert.equal(b.portfolios.length, 2);
    assert.deepEqual(b.tx.map((t) => t.id), [5, 7, 6]);
    assert.deepEqual(b.tx.map((t) => t.key), ['SBER', null, 'asset:3']);
    assert.deepEqual(b.keys.sort(), ['SBER', 'asset:3']);
  });
  test('выбор портфелей фильтрует операции, активы и оценки (id строками тоже)', () => {
    const b = A.makeBook(st, ['1']);
    assert.deepEqual(b.portfolios.map((p) => p.id), [1]);
    assert.deepEqual(b.assets, []); assert.deepEqual(b.valuations, []);
    assert.deepEqual(b.tx.map((t) => t.id), [5, 7]);
    assert.equal(A.makeBook(st, [2]).valuations.length, 1);
  });
});

// ============================================================ недостающие пополнения
describe('синтетические пополнения при отрицательных деньгах', () => {
  const st = state({ portfolios: [P(1, 'Только покупки')], transactions: [
    T(1, '2024-01-10', 'BUY', { secid: 'S', qty: 10, price: 100, fee: 1 }),     // −1001 → пополнение 1001
    T(1, '2024-01-12', 'SELL', { secid: 'S', qty: 5, price: 120 }),             // +600
    T(1, '2024-01-15', 'BUY', { secid: 'S', qty: 10, price: 100 }),             // 600 − 1000 → пополнение 400
  ] });
  test('внесено нетто = сумма недостающих денег, деньги ≥ 0, предупреждение', () => {
    const book = A.makeBook(st);
    const m = market('2024-12-31', { S: { price: 110, cls: 'share' } });
    const o = A.overview(book, m);
    assert.equal(o.netIn, 1401); assert.equal(o.cash, 0);
    assert.equal(o.value, 15 * 110); assert.equal(o.profit, 15 * 110 - 1401);
    assert.ok(o.warnings.some((w) => /Только покупки/.test(w.message) && /не хватало денег/.test(w.message)));
    assert.ok(o.xirr != null && Number.isFinite(o.xirr), 'XIRR считается по синтетическим потокам');
    const pb = A.profitBreakdown(book, m);
    close(pb.total, o.profit, EPS, 'разложение = стоимость − внесено');
  });
  test('пополнение в тот же день после покупки — дефицита нет (остаток на конец дня)', () => {
    const book = A.makeBook(state({ portfolios: [P(1, 'P')], transactions: [
      T(1, '2024-01-10', 'BUY', { id: 1, secid: 'S', qty: 10, price: 100 }), T(1, '2024-01-10', 'DEPOSIT', { id: 2, amount: 1000 })] }));
    const o = A.overview(book, market('2024-02-01', { S: { price: 100, cls: 'share' } }));
    assert.equal(o.netIn, 1000);
    assert.ok(!o.warnings.some((w) => /не хватало денег/.test(w.message)));
  });
  test('пополнения учитываются в dynamics (capital: invested)', () => {
    const book = A.makeBook(st);
    const m = market('2024-02-01', { S: { price: 110, cls: 'share' } }, {
      prices: { dates: ['2024-01-10', '2024-01-12', '2024-01-15', '2024-01-31'], cols: { S: [100, 120, 100, 110] } } });
    const d = A.dynamics(book, m, { period: 'ALL', mode: 'capital' });
    assert.equal(d.invested[d.invested.length - 1], 1401);
    assert.equal(d.portfolio[d.portfolio.length - 1], 1650);
  });
});

// ============================================================ profitBreakdown
describe('profitBreakdown', () => {
  test('total = стоимость − внесено нетто; слагаемые вручную', () => {
    const st = state({ portfolios: [P(1, 'P')], assets: [{ id: 9, portfolio_id: 1, name: 'Займ', class: 'loan', note: '' }],
      valuations: [{ id: 1, asset_id: 9, date: '2024-03-01', value: 5500 }],
      transactions: [
        T(1, '2024-01-01', 'DEPOSIT', { amount: 20000, fee: 10 }),
        T(1, '2024-01-02', 'BUY', { secid: 'A', qty: 10, price: 100, fee: 1 }),      // вложено 1001
        T(1, '2024-01-03', 'SELL', { secid: 'A', qty: 4, price: 150, fee: 2 }),      // реализ. 598 − 400,4 = 197,6
        T(1, '2024-01-04', 'DIVIDEND', { secid: 'A', amount: 30 }),
        T(1, '2024-01-05', 'BUY', { asset_id: 9, amount: 5000 }),
        T(1, '2024-02-01', 'INCOME', { asset_id: 9, amount: 100, fee: 3 }),
        T(1, '2024-02-02', 'FEE', { amount: 7 }), T(1, '2024-02-03', 'TAX', { amount: 4 }),
        T(1, '2024-02-04', 'WITHDRAW', { amount: 1000 }),
        T(1, '2024-02-05', 'COUPON', { secid: 'B', amount: 20 }),                    // доход без позиции
      ] });
    const book = A.makeBook(st);
    const m = market('2024-04-01', { A: { price: 120, cls: 'share' }, B: { price: 1000, cls: 'bond' } });
    const pb = A.profitBreakdown(book, m);
    close(pb.revaluation, 6 * 120 - 600.6 + (5500 - 5000), EPS, 'переоценка');
    close(pb.realized, 598 - 400.4, EPS, 'реализованный');
    close(pb.income, 30 + 100 + 20, EPS, 'доходы');
    close(pb.feesTaxes, -(10 + 3 + 7 + 4), EPS, 'комиссии и налоги');
    const o = A.overview(book, m);
    assert.equal(o.netIn, 19000);
    close(pb.total, o.value - o.netIn, EPS, 'total = стоимость − внесено');
    assert.deepEqual(pb.byAsset.map((x) => x.key), ['asset:9', 'A', 'B']);     // по убыванию |total|
    close(pb.byAsset[0].total, 600, EPS, 'актив: 500 переоценка + 100 доход');
  });
});

// ============================================================ доходность по месяцам и динамика
describe('monthlyReturns', () => {
  // Сценарий: 1000 ₽ → 10 бумаг по 100; 15.02 довнесено 500 ₽ (лежат деньгами) — TWR не зависит от пополнения.
  const st = state({ portfolios: [P(1, 'P', { goals: { return_year: 0.12 } })], transactions: [
    T(1, '2024-01-15', 'DEPOSIT', { id: 1, amount: 1000 }), T(1, '2024-01-15', 'BUY', { id: 2, secid: 'X', qty: 10, price: 100 }),
    T(1, '2024-02-15', 'DEPOSIT', { id: 3, amount: 500 })] });
  const prices = { dates: ['2024-01-15', '2024-01-31', '2024-02-15', '2024-02-29', '2024-03-29'], cols: { X: [100, 110, 105, 99, 108.9] } };
  test('месяц — TWR месяца, год — произведение, цель неполного года пропорциональна', () => {
    const m = market('2024-03-31', { X: { price: 108.9, cls: 'share' } }, { prices });
    const r = A.monthlyReturns(A.makeBook(st), m);
    assert.equal(r.years.length, 1);
    const y = r.years[0];
    assert.equal(y.year, 2024); assert.equal(y.months.length, 12);
    const jan = 1100 / 1000 - 1, feb = (1050 / 1100) * (1490 / 1550) - 1, mar = 1589 / 1490 - 1;
    close(y.months[0], jan, EPS, 'январь'); close(y.months[1], feb, EPS, 'февраль'); close(y.months[2], mar, EPS, 'март');
    assert.ok(y.months.slice(3).every((x) => x === null), 'будущие месяцы — null');
    close(y.total, (1 + jan) * (1 + feb) * (1 + mar) - 1, EPS, 'год');
    close(y.goal, 1.12 ** (3 / 12) - 1, EPS, 'цель за 3 месяца');
    close(r.ytd, y.total, EPS, 'ytd');
  });
  test('полный год — цель как есть; следующий неполный — пропорционально; пустой месяц — null', () => {
    const dates = [], vals = [];
    for (let k = 0; k < 14; k++) {
      if (k === 5) continue;                              // июнь 2024 без цены
      const yy = 2024 + Math.floor(k / 12), mm = (k % 12) + 1;
      dates.push(`${yy}-${String(mm).padStart(2, '0')}-20`); vals.push(100 + k);
    }
    const st2 = state({ portfolios: [P(1, 'P', { goals: { return_year: 0.1 } })], transactions: [
      T(1, '2024-01-20', 'DEPOSIT', { id: 1, amount: 1000 }), T(1, '2024-01-20', 'BUY', { id: 2, secid: 'X', qty: 10, price: 100 })] });
    const m = market('2025-02-25', { X: { price: 113, cls: 'share' } }, { prices: { dates, cols: { X: vals } } });
    const r = A.monthlyReturns(A.makeBook(st2), m);
    assert.deepEqual(r.years.map((y) => y.year), [2024, 2025]);
    const [y24, y25] = r.years;
    assert.equal(y24.months[5], null, 'июнь без данных');
    close(y24.months[6], 106 / 104 - 1, EPS, 'июль — от конца мая');
    close(y24.total, 111 / 100 - 1, EPS, '2024: произведение месяцев');
    close(y24.goal, 0.1, EPS, 'полный год');
    close(y25.total, 113 / 111 - 1, EPS, '2025');
    close(y25.goal, 1.1 ** (2 / 12) - 1, EPS, 'неполный год');
    close(r.ytd, y25.total, EPS, 'ytd = текущий год');
  });
  test('без цели goal = null; без истории — пустой ответ', () => {
    const st3 = state({ portfolios: [P(1, 'P')], transactions: st.transactions });
    const r = A.monthlyReturns(A.makeBook(st3), market('2024-03-31', { X: { price: 108.9, cls: 'share' } }, { prices }));
    assert.equal(r.years[0].goal, null);
    assert.deepEqual(A.monthlyReturns(A.makeBook(state({ portfolios: [P(1, 'P')] })), market('2024-03-31')), { years: [], ytd: null });
  });
});

describe('dynamics', () => {
  const st = state({ portfolios: [P(1, 'P')], transactions: [
    T(1, '2024-01-15', 'DEPOSIT', { id: 1, amount: 1000 }), T(1, '2024-01-15', 'BUY', { id: 2, secid: 'X', qty: 10, price: 100 })] });
  const dates = ['2024-01-15', '2024-01-31', '2024-02-29', '2024-03-29'];
  const m = () => market('2024-03-31', { X: { price: 108.9, cls: 'share' } }, {
    prices: { dates, cols: { X: [100, 110, 99, 108.9] } }, bench: { MCFTR: { dates, values: [1000, 1050, 1000, 1020] } } });
  test('return: период 1M и ALL, бенчмарк, gapPp — доля', () => {
    const book = A.makeBook(st), mk = m();
    const d = A.dynamics(book, mk, { period: '1M' });
    assert.deepEqual(d.dates, ['2024-02-29', '2024-03-29']);
    close(d.portfolio[0], 0, EPS, 'старт периода'); close(d.portfolio[1], 0.1, EPS, 'конец');
    close(d.periodReturn, 0.1, EPS, '1M'); close(d.benchReturn, 0.02, EPS, 'бенч 1M'); close(d.gapPp, 0.08, EPS, 'gap 1M');
    assert.equal(d.benchmarkKey, 'MCFTR'); assert.equal(d.mode, 'return'); assert.equal(d.period, '1M');
    close(d.periods.ALL.ret, 0.089, EPS, 'ALL'); close(d.periods.ALL.bench, 0.02, EPS, 'бенч ALL'); close(d.periods.ALL.gap, 0.069, EPS, 'gap ALL');
    assert.equal(d.periods['3M'], null, '3M длиннее истории — null');
    assert.equal(d.periods['1Y'], null); assert.equal(d.periods['3Y'], null); assert.equal(d.periods['6M'], null);
    close(d.periods.YTD.ret, 0.089, EPS, 'YTD: история с начала года — с первой даты');
    const d3 = A.dynamics(book, mk, { period: '3M' });
    close(d3.periodReturn, 0.089, EPS, 'запрошенный длинный период — с начала истории');
    assert.equal(d3.dates[0], '2024-01-15');
    assert.deepEqual(Object.keys(d.periods).sort(), [...A.PERIODS].sort());
  });
  test('result и capital', () => {
    const book = A.makeBook(st), mk = m();
    const r = A.dynamics(book, mk, { period: '1M', mode: 'result' });
    close(r.resultRub, 1089 - 990, EPS, 'результат ₽');
    close(r.portfolio[1], 99, EPS, 'ряд результата');
    const c = A.dynamics(book, mk, { period: '1M', mode: 'capital' });
    assert.deepEqual(c.portfolio.map((x) => Math.round(x * 1e6) / 1e6), [990, 1089]);
    assert.deepEqual(c.invested, [1000, 1000]);
    close(c.benchmark[1], 990 / 1000 * 1020, EPS, 'те же деньги в индексе');
  });
  test('нет ряда бенчмарка: benchmarkKey null, benchmark пустой, gap null', () => {
    const mk = m(); mk.bench = {};
    const d = A.dynamics(A.makeBook(st), mk, { period: 'ALL' });
    assert.equal(d.benchmarkKey, null); assert.deepEqual(d.benchmark, []); assert.equal(d.gapPp, null);
    close(d.periodReturn, 0.089, EPS, 'доходность без бенчмарка');
  });
});

// ============================================================ прогноз выплат
describe('incomeForecast', () => {
  const TODAY = '2024-06-15';
  const st = state({ portfolios: [P(1, 'P')], assets: [{ id: 30, portfolio_id: 1, name: 'Сдача квартиры', class: 'real_estate', note: '' }],
    transactions: [
      T(1, '2023-01-01', 'DEPOSIT', { amount: 200000 }),
      T(1, '2023-01-02', 'BUY', { asset_id: 30, amount: 50000 }),
      T(1, '2023-05-01', 'INCOME', { asset_id: 30, amount: 1000 }),       // старше 12 мес. — не в прогнозе
      T(1, '2024-05-01', 'INCOME', { asset_id: 30, amount: 1000 }),
      T(1, '2024-01-02', 'BUY', { secid: 'B1', qty: 10, price: 1000 }),
      T(1, '2024-01-05', 'BUY', { secid: 'S1', qty: 100, price: 100 }),
      T(1, '2024-01-05', 'BUY', { secid: 'F', qty: 10, price: 100 }),
      T(1, '2024-03-10', 'DIVIDEND', { secid: 'F', amount: 50 }),           // 5 ₽ на пай при 10 паях
      T(1, '2024-04-01', 'BUY', { secid: 'F', qty: 10, price: 100 }),
    ] });
  const mk = () => market(TODAY, { B1: { price: 1000, cls: 'bond' }, S1: { price: 100, cls: 'share' }, F: { price: 100, cls: 'fund' } }, {
    coupons: { B1: [{ date: '2024-03-01', value: 30 }, { date: '2024-09-01', value: 30 }, { date: '2025-03-01', value: null }, { date: '2025-09-01', value: null }] },
    bonds: { B1: { amortizations: [{ date: '2024-12-01', value: 500 }, { date: '2025-04-01', value: 500 }], offers: [{ date: '2024-11-01' }], matDate: '2025-04-01' } },
    dividends: { S1: [
      { value: 15, recordDate: '2023-07-20', exDate: '2023-07-19', paymentDate: '2023-08-04', currency: 'RUB' },   // прогноз 2024-08-03 — рядом с объявленным
      { value: 10, recordDate: '2023-12-20', exDate: '2023-12-19', paymentDate: '2024-01-10', currency: 'RUB' },   // прогноз 2025-01-09
      { value: 20, recordDate: '2024-07-20', exDate: '2024-07-19', paymentDate: '2024-08-05', currency: 'RUB' },   // объявлен
      { value: 999, recordDate: '2024-10-01', paymentDate: '2024-10-20', currency: 'RUB', cancelled: true },
      { value: 5, recordDate: '2024-10-01', paymentDate: '2024-10-20', currency: 'USD' },
    ] },
  });
  test('upcoming: купон declared/forecast, дивиденд declared и прогноз, фонд и нерыночный — forecast, principal', () => {
    const f = A.incomeForecast(A.makeBook(st), mk());
    const u = f.upcoming.map((x) => [x.date, x.key, x.type, Math.round(x.amount * 1e6) / 1e6, x.status]);
    assert.deepEqual(u, [
      ['2024-08-05', 'S1', 'dividend', 2000, 'declared'],
      ['2024-09-01', 'B1', 'coupon', 300, 'declared'],
      ['2024-12-01', 'B1', 'principal', 5000, 'declared'],
      ['2025-01-09', 'S1', 'dividend', 1000, 'forecast'],
      ['2025-03-01', 'B1', 'coupon', 300, 'forecast'],
      ['2025-03-10', 'F', 'fund', 100, 'forecast'],
      ['2025-04-01', 'B1', 'principal', 5000, 'declared'],
      ['2025-05-01', 'asset:30', 'other', 1000, 'forecast'],
    ]);
  });
  test('итоги: principal не входит в total; byType, byMonth, bySource, received12m, yield', () => {
    const book = A.makeBook(st), m = mk();
    const f = A.incomeForecast(book, m);
    close(f.total, 4700, EPS, 'total'); close(f.monthAvg, 4700 / 12, EPS, 'monthAvg');
    assert.deepEqual(f.byType, { coupons: 600, dividends: 3000, funds: 100, other: 1000, principal: 10000 });
    assert.equal(f.byMonth.length, 12); assert.equal(f.byMonth[0].month, '2024-06'); assert.equal(f.byMonth[11].month, '2025-05');
    const dec = f.byMonth.find((x) => x.month === '2024-12');
    assert.equal(dec.amount, 0); assert.equal(dec.principal, 5000);
    close(sumOf(f.byMonth, (x) => x.amount), f.total, EPS, 'сумма месяцев');
    assert.deepEqual(f.bySource.map((s) => [s.key, s.total]), [['S1', 3000], ['asset:30', 1000], ['B1', 600], ['F', 100]]);
    assert.equal(f.bySource[0].months.length, 12);
    assert.equal(f.received12m, 50 + 1000);
    close(f.yield, 4700 / A.overview(book, m).value, EPS, 'yield');
  });
  test('events: строго после today, maturity — последняя выплата номинала, offer, last_buy/record/payment', () => {
    const f = A.incomeForecast(A.makeBook(st), mk());
    assert.deepEqual(f.events.map((e) => [e.date, e.key, e.type]), [
      ['2024-07-18', 'S1', 'last_buy'], ['2024-07-20', 'S1', 'record'], ['2024-08-05', 'S1', 'payment'],
      ['2024-09-01', 'B1', 'coupon'], ['2024-11-01', 'B1', 'offer'], ['2024-12-01', 'B1', 'principal'],
      ['2025-01-09', 'S1', 'payment'], ['2025-03-01', 'B1', 'coupon'], ['2025-03-10', 'F', 'payment'],
      ['2025-04-01', 'B1', 'maturity'], ['2025-05-01', 'asset:30', 'payment'],
    ]);
    assert.ok(f.events.every((e) => e.date > TODAY));
  });
  test('объявленный дивиденд после прошедшего last_buy — по количеству на дату last_buy', () => {
    const st2 = { ...st, transactions: [...st.transactions, T(1, '2024-07-22', 'BUY', { secid: 'S1', qty: 50, price: 100 })] };
    const m = mk(); m.today = '2024-07-25';
    const f = A.incomeForecast(A.makeBook(st2), m);
    const d = f.upcoming.find((x) => x.key === 'S1' && x.status === 'declared');
    assert.equal(d.amount, 2000, '100 бумаг на 18.07, а не 150');
    const fc = f.upcoming.find((x) => x.key === 'S1' && x.status === 'forecast');
    assert.equal(fc.amount, 10 * 150, 'прогноз — по текущему количеству');
  });
  test('закрытый нерыночный актив не прогнозируется; горизонт months', () => {
    const st3 = { ...st, transactions: [...st.transactions, T(1, '2024-06-01', 'SELL', { asset_id: 30, amount: 60000 })] };
    const f = A.incomeForecast(A.makeBook(st3), mk());
    assert.ok(!f.upcoming.some((x) => x.key === 'asset:30'));
    const f3 = A.incomeForecast(A.makeBook(st), mk(), undefined, 3);
    assert.equal(f3.byMonth.length, 3);
    assert.deepEqual(f3.upcoming.map((x) => x.date), ['2024-08-05']);
  });
});

// ============================================================ структура, активы, цели
function structBook() {
  return A.makeBook(state({ portfolios: [P(1, 'P')], assets: [{ id: 40, portfolio_id: 1, name: 'Вклад', class: 'deposit', note: '' }],
    transactions: [
      T(1, '2024-01-01', 'DEPOSIT', { amount: 10000 }),
      T(1, '2024-01-02', 'BUY', { secid: 'S1', qty: 10, price: 300 }),
      T(1, '2024-01-02', 'BUY', { secid: 'B1', qty: 2, price: 1000 }),
      T(1, '2024-01-03', 'BUY', { asset_id: 40, amount: 4000 }),
    ] }));
}
const structMarket = () => market('2024-06-01', { S1: { price: 300, cls: 'share', sector: 'Финансы', issuer: 'Эмитент S' },
  B1: { price: 1000, cls: 'bond', sector: 'Корпоративные облигации', issuer: 'Эмитент B' } });

describe('structure', () => {
  test('классы (сумма долей = 1), отрасли только биржевых, эмитенты и концентрация', () => {
    const s = A.structure(structBook(), structMarket());
    assert.deepEqual(s.classes.map((c) => [c.class, c.label, c.value]), [['deposit', 'Вклады', 4000], ['share', 'Акции', 3000], ['bond', 'Облигации', 2000], ['cash', 'Деньги', 1000]]);
    close(sumOf(s.classes, (c) => c.share), 1, EPS, 'сумма долей классов');
    assert.deepEqual(s.sectors.map((x) => [x.name, x.share]), [['Финансы', 0.6], ['Корпоративные облигации', 0.4]]);
    assert.deepEqual(s.issuers.map((x) => x.name), ['Вклад', 'Эмитент S', 'Эмитент B']);
    assert.deepEqual(s.concentration.top1, { name: 'Вклад', share: 0.4 });
    close(s.concentration.top5share, 0.9, EPS, 'top5'); close(s.concentration.hhi, 0.16 + 0.09 + 0.04, EPS, 'HHI');
    close(s.idleCashShare, 0.1, EPS, 'деньги'); close(s.incomeBearingShare, 0.6, EPS, 'облигации и вклады');
  });
  test('классы нерыночных активов — подписи CLASS_LABELS', () => {
    const cls = ['npf', 'real_estate', 'business', 'loan', 'precious', 'collectible', 'crypto', 'other'];
    const st = state({ portfolios: [P(1, 'P')], assets: cls.map((c, i) => ({ id: 100 + i, portfolio_id: 1, name: c, class: c, note: '' })),
      transactions: cls.map((c, i) => T(1, '2024-01-01', 'BUY', { asset_id: 100 + i, amount: 1000 * (i + 1) })) });
    const s = A.structure(A.makeBook(st), market('2024-06-01'));
    assert.deepEqual(new Set(s.classes.map((c) => c.class)), new Set(cls));
    for (const c of s.classes) assert.equal(c.label, A.CLASS_LABELS[c.class]);
    close(sumOf(s.classes, (c) => c.share), 1, EPS, 'сумма долей');
    assert.deepEqual(s.sectors, []);
    assert.equal(A.CLASS_LABELS.real_estate, 'Недвижимость'); assert.equal(Object.keys(A.CLASS_LABELS).length, 13);
  });
});

describe('holdings', () => {
  test('сумма share = 1, «Деньги» последней, по убыванию стоимости, dayChange', () => {
    const m = structMarket(); m.quotes.S1.change = 6; m.quotes.S1.changePct = 6 / 294;
    const h = A.holdings(structBook(), m);
    assert.deepEqual(h.map((r) => r.key), ['asset:40', 'S1', 'B1', 'cash']);
    close(sumOf(h, (r) => r.share), 1, EPS, 'сумма долей');
    assert.equal(h[3].name, 'Деньги'); assert.equal(h[3].value, 1000);
    const s1 = h[1];
    assert.equal(s1.dayChange, 60); close(s1.avgCost, 300, EPS, 'avgCost'); assert.equal(s1.unrealized, 0);
    assert.equal(s1.class, 'share'); assert.equal(s1.sector, 'Финансы'); assert.equal(s1.noPrice, false);
    assert.equal(A.overview(structBook(), m).dayChange, 60);
  });
  test('бумага без цены: noPrice, value null, XIRR не считается, предупреждение', () => {
    const m = structMarket(); m.quotes.B1.price = null;
    const book = structBook();
    const b = A.holdings(book, m).find((r) => r.key === 'B1');
    assert.equal(b.noPrice, true); assert.equal(b.value, null);
    const o = A.overview(book, m);
    assert.equal(o.xirr, null); assert.ok(o.warnings.some((w) => /Нет цены для B1/.test(w.message)));
  });
  test('доход за 12 мес. и incomeYield', () => {
    const st = state({ portfolios: [P(1, 'P')], transactions: [T(1, '2024-01-01', 'DEPOSIT', { amount: 1000 }),
      T(1, '2024-01-02', 'BUY', { secid: 'S', qty: 10, price: 100 }), T(1, '2023-01-02', 'DIVIDEND', { secid: 'S', amount: 999 }),
      T(1, '2024-03-01', 'DIVIDEND', { secid: 'S', amount: 50 })] });
    const r = A.holdings(A.makeBook(st), market('2024-06-01', { S: { price: 100, cls: 'share' } })).find((x) => x.key === 'S');
    assert.equal(r.income12m, 50); close(r.incomeYield, 0.05, EPS, 'доходность выплат'); assert.equal(r.income, 1049);
  });
});

describe('overview и цели набора портфелей', () => {
  const st = state({ portfolios: [P(1, 'A', { goals: { income_month: 1000, return_year: 0.1 } }), P(2, 'B', { goals: { income_month: 2000, return_year: 0.2 } }), P(3, 'C')],
    transactions: [
      T(1, '2023-06-01', 'DEPOSIT', { amount: 1000 }), T(1, '2024-01-10', 'INCOME', { amount: 1200 }), T(1, '2023-06-02', 'INCOME', { amount: 777 }),
      T(2, '2023-06-01', 'DEPOSIT', { amount: 3000 }), T(3, '2023-06-01', 'DEPOSIT', { amount: 5000 })] });
  const m = () => market('2024-06-15');
  test('доход — сумма целей; доходность — средняя, взвешенная по стоимости портфелей', () => {
    const o = A.overview(A.makeBook(st), m());
    assert.equal(o.goals.income.target, 3000);
    close(o.goals.return.target, (0.1 * 2977 + 0.2 * 3000) / (2977 + 3000), EPS, 'взвешенная цель');
    assert.equal(o.passive12m, 1200, 'доход старше 365 дней не входит');
    assert.equal(o.passiveMonthAvg, 100); close(o.goals.income.actual, 100, EPS, 'факт дохода'); close(o.goals.income.share, 100 / 3000, EPS, 'доля');
    assert.equal(o.counts.portfolios, 3);
    assert.equal(o.value, 1000 + 1200 + 777 + 3000 + 5000);
    close(o.passiveYield, 1200 / o.value, EPS, 'passiveYield');
    assert.equal(o.goals.return.actual, o.xirr);
  });
  test('выбор подмножества портфелей', () => {
    const o = A.overview(A.makeBook(st, [2, 3]), m());
    assert.equal(o.goals.income.target, 2000); close(o.goals.return.target, 0.2, EPS, 'одна цель');
    assert.equal(o.counts.portfolios, 2); assert.equal(o.value, 8000);
    const none = A.overview(A.makeBook(st, [3]), m());
    assert.equal(none.goals.income.target, null); assert.equal(none.goals.return.target, null); assert.equal(none.goals.income.share, null);
  });
  test('XIRR: 1000 → 1100 через год ≈ 10 %', () => {
    const st2 = state({ portfolios: [P(1, 'P')], transactions: [T(1, '2023-01-01', 'DEPOSIT', { amount: 1000 }), T(1, '2023-01-02', 'BUY', { secid: 'S', qty: 10, price: 100 })] });
    const o = A.overview(A.makeBook(st2), market('2024-01-01', { S: { price: 110, cls: 'share' } }));
    close(o.xirr, 1.1 ** (365.25 / 365) - 1, 1e-6, 'XIRR (год 365,25 дн.)');
    close(o.profitPct, 0.1, EPS, 'profitPct');
  });
});

// ============================================================ операции, комиссии и налоги
describe('transactionsView и feesTaxes', () => {
  const st = state({ portfolios: [P(1, 'Брокер'), P(2, 'Вклады', { kind: 'deposit' })], assets: [{ id: 20, portfolio_id: 2, name: 'Вклад', class: 'deposit', note: '' }],
    transactions: [
      T(1, '2024-01-05', 'DEPOSIT', { id: 1, amount: 10000 }),
      T(1, '2024-01-06', 'BUY', { id: 2, secid: 'SBER', qty: 10, price: 250, fee: 2 }),
      T(1, '2024-02-10', 'SELL', { id: 3, secid: 'SBER', qty: 5, price: 260, fee: 1 }),
      T(1, '2024-02-15', 'DIVIDEND', { id: 4, secid: 'SBER', amount: 100 }),
      T(1, '2024-03-01', 'SELL', { id: 5, secid: 'BOND', qty: 1, price: 1000, note: 'Погашение номинала' }),
      T(1, '2024-03-02', 'FEE', { id: 6, amount: 50 }),
      T(1, '2024-03-03', 'TAX', { id: 7, amount: 13 }),
      T(2, '2025-01-10', 'DEPOSIT', { id: 8, amount: 5000, fee: 5 }),
      T(2, '2025-01-11', 'BUY', { id: 9, asset_id: 20, amount: 5000 }),
      T(2, '2025-02-01', 'INCOME', { id: 10, asset_id: 20, amount: 40 }),
      T(1, '2025-02-20', 'WITHDRAW', { id: 11, amount: 700 }),
    ] });
  const book = () => A.makeBook(st);
  const mk = market('2025-03-01', { SBER: { price: 250, cls: 'share', name: 'Сбербанк' } });
  test('все операции: порядок, названия, итоги и счётчики', () => {
    const v = A.transactionsView(book(), { market: mk });
    assert.deepEqual(v.rows.map((r) => r.id), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    const byId = Object.fromEntries(v.rows.map((r) => [r.id, r]));
    assert.equal(byId[2].name, 'Сбербанк'); assert.equal(byId[9].name, 'Вклад'); assert.equal(byId[5].name, 'BOND'); assert.equal(byId[1].name, '');
    assert.equal(byId[9].portfolio, 'Вклады'); assert.equal(byId[2].portfolio, 'Брокер');
    assert.deepEqual(v.totals, { bought: 2502 + 5000, sold: 1300 + 1000, income: 140, principal: 1000, deposits: 15000, withdrawals: 700, fees: 2 + 1 + 50 + 5, taxes: 13 });
    assert.deepEqual(v.counts, { buy: 2, sell: 2, income: 2, other: 5 });
    assert.deepEqual(v.periods, ['2025-02', '2025-01', '2025', '2024-03', '2024-02', '2024-01', '2024']);
  });
  test('фильтры: период год/месяц, типы, ключи и их сочетание', () => {
    const ids = (o) => A.transactionsView(book(), o).rows.map((r) => r.id);
    assert.deepEqual(ids({ period: '2024' }), [7, 6, 5, 4, 3, 2, 1]);
    assert.deepEqual(ids({ period: '2024-02' }), [4, 3]);
    assert.deepEqual(ids({ types: ['BUY'] }), [9, 2]);
    assert.deepEqual(ids({ keys: ['asset:20'] }), [10, 9]);
    assert.deepEqual(ids({ keys: ['SBER'], types: ['SELL', 'DIVIDEND'] }), [4, 3]);
    assert.deepEqual(ids({ types: [], keys: [], period: 'all' }).length, 11, 'пустые фильтры = все');
    const f = A.transactionsView(book(), { period: '2024-02' });
    assert.deepEqual(f.totals, { bought: 0, sold: 1300, income: 100, principal: 0, deposits: 0, withdrawals: 0, fees: 1, taxes: 0 });
    assert.equal(f.periods.length, 7, 'periods — по всей книге, а не по фильтру');
    assert.equal(A.transactionsView(book(), { period: '2023' }).rows.length, 0);
  });
  test('feesTaxes: по годам, месяцам и портфелям', () => {
    const f = A.feesTaxes(book());
    assert.deepEqual(f.byYear, [{ year: 2024, tradeFees: 3, fees: 50, taxes: 13, total: 66 }, { year: 2025, tradeFees: 0, fees: 5, taxes: 0, total: 5 }]);
    assert.deepEqual(f.byMonth, [
      { month: '2024-01', tradeFees: 2, fees: 0, taxes: 0, total: 2 }, { month: '2024-02', tradeFees: 1, fees: 0, taxes: 0, total: 1 },
      { month: '2024-03', tradeFees: 0, fees: 50, taxes: 13, total: 63 }, { month: '2025-01', tradeFees: 0, fees: 5, taxes: 0, total: 5 }]);
    assert.deepEqual(f.byPortfolio, [{ id: 1, name: 'Брокер', tradeFees: 3, fees: 50, taxes: 13, total: 66 }, { id: 2, name: 'Вклады', tradeFees: 0, fees: 5, taxes: 0, total: 5 }]);
  });
});

// ============================================================ пустые книги
describe('пустая книга — без исключений', () => {
  const books = {
    'пустое состояние': A.makeBook({}, null),
    'портфель без операций': A.makeBook(state({ portfolios: [P(1, 'P', { goals: { income_month: 1000, return_year: 0.1 } })] })),
    'выбран несуществующий портфель': A.makeBook(state({ portfolios: [P(1, 'P')] }), [99]),
  };
  for (const [name, book] of Object.entries(books)) {
    test(name, () => {
      for (const m of [market('2024-06-01'), {}]) {
        assert.deepEqual(A.holdings(book, m, '2024-06-01'), []);
        const o = A.overview(book, m, '2024-06-01');
        assert.equal(o.value, 0); assert.equal(o.profit, 0); assert.equal(o.xirr, null); assert.equal(o.profitPct, null); assert.equal(o.passiveYield, null);
        const d = A.dynamics(book, m, { period: '1Y', today: '2024-06-01' });
        assert.deepEqual(d.dates, []); assert.equal(d.periodReturn, null);
        assert.deepEqual(A.monthlyReturns(book, m, '2024-06-01'), { years: [], ytd: null });
        const pb = A.profitBreakdown(book, m, '2024-06-01');
        assert.equal(pb.total, 0); assert.deepEqual(pb.byAsset, []);
        const f = A.incomeForecast(book, m, '2024-06-01');
        assert.equal(f.total, 0); assert.equal(f.byMonth.length, 12); assert.equal(f.yield, null);
        const s = A.structure(book, m, '2024-06-01');
        assert.deepEqual(s.classes, []); assert.equal(s.concentration.top1, null); assert.equal(s.idleCashShare, null);
        const t = A.transactionsView(book, {});
        assert.deepEqual(t.rows, []); assert.deepEqual(t.periods, []);
        assert.deepEqual(A.feesTaxes(book).byYear, []);
      }
    });
  }
  test('loadMarket на пустой книге: без сети в ответе, без исключений', async () => {
    const calls = [];
    const fetchImpl = async (url) => { calls.push(url); return { ok: false, status: 404, json: async () => ({}), text: async () => '' }; };
    const m = await A.loadMarket(A.makeBook({}), { base: './nowhere/', fetchImpl, today: '2024-06-01', benchmarks: [] });
    assert.deepEqual(m.quotes, {}); assert.deepEqual(m.prices, { dates: [], cols: {} }); assert.equal(m.today, '2024-06-01');
    assert.ok(Array.isArray(m.warnings));
    assert.ok(calls.every((u) => !/^https?:/.test(u)), `запросы в сеть: ${calls.filter((u) => /^https?:/.test(u))}`);
  });
});

// ============================================================ круг 2: долг недостающих пополнений, актив только с оценками и пр.
describe('долг недостающих пополнений: погашение позже', () => {
  const pf = (tx) => A.makeBook(state({ portfolios: [P(1, 'Счёт')], transactions: tx }));
  const levels = (o) => o.warnings.filter((w) => /Счёт/.test(w.message)).map((w) => w.level);
  test('кейс критика: BUY 100×1000 13.01, DEPOSIT 100 000 14.01 → стоимость 100 000, деньги 0, внесено 100 000, info', () => {
    const book = pf([T(1, '2025-01-13', 'BUY', { id: 1, secid: 'S', qty: 100, price: 1000 }), T(1, '2025-01-14', 'DEPOSIT', { id: 2, amount: 100000 })]);
    const m = market('2025-12-31', { S: { price: 1000, cls: 'share' } }, { prices: { dates: ['2025-01-13', '2025-01-14', '2025-06-30'], cols: { S: [1000, 1000, 1100] } } });
    const o = A.overview(book, m);
    assert.equal(o.value, 100000); assert.equal(o.cash, 0); assert.equal(o.netIn, 100000); assert.equal(o.profit, 0);
    assert.deepEqual(levels(o), ['info']);
    assert.ok(!o.warnings.some((w) => /не хватало/.test(w.message)));
    const d = A.dynamics(book, m, { period: 'ALL', mode: 'capital' });
    assert.deepEqual(d.invested, [100000, 100000, 100000], 'поток учтён один раз — в день недостачи');
    close(d.periods.ALL.ret, 0.1, EPS, 'TWR не задваивает поток');
    close(o.xirr, 0, 1e-9, 'XIRR при нулевой прибыли = 0 (поток не задвоен)');
  });
  test('частичное погашение: остаток долга — warn с суммой остатка', () => {
    const book = pf([T(1, '2025-01-13', 'BUY', { id: 1, secid: 'S', qty: 100, price: 1000 }), T(1, '2025-01-14', 'DEPOSIT', { id: 2, amount: 60000 })]);
    const o = A.overview(book, market('2025-12-31', { S: { price: 1000, cls: 'share' } }));
    assert.equal(o.netIn, 100000); assert.equal(o.cash, 0); assert.equal(o.value, 100000);
    const w = o.warnings.find((x) => /Счёт/.test(x.message));
    assert.equal(w.level, 'warn'); assert.match(w.message, /40\s000/);
  });
  test('пополнение больше долга: излишек — обычный внешний поток в свою дату', () => {
    const book = pf([T(1, '2025-01-13', 'BUY', { id: 1, secid: 'S', qty: 100, price: 1000 }), T(1, '2025-02-14', 'DEPOSIT', { id: 2, amount: 150000 })]);
    const m = market('2025-12-31', { S: { price: 1000, cls: 'share' } }, { prices: { dates: ['2025-01-13', '2025-02-14'], cols: { S: [1000, 1000] } } });
    const o = A.overview(book, m);
    assert.equal(o.netIn, 150000); assert.equal(o.cash, 50000); assert.equal(o.value, 150000);
    const d = A.dynamics(book, m, { period: 'ALL', mode: 'capital' });
    assert.deepEqual(d.invested, [100000, 150000]);
  });
  test('пополнение после today не гасит долг (учитываются только операции ≤ today)', () => {
    const book = pf([T(1, '2025-01-13', 'BUY', { id: 1, secid: 'S', qty: 100, price: 1000 }), T(1, '2025-03-01', 'DEPOSIT', { id: 2, amount: 100000 })]);
    const o = A.overview(book, market('2025-02-01', { S: { price: 1000, cls: 'share' } }));
    assert.equal(o.netIn, 100000); assert.deepEqual(levels(o), ['warn']);
  });
});

describe('актив только с оценками', () => {
  const st = (tx = [], extra = {}) => state({ portfolios: [P(1, 'Пенсия'), P(2, 'Другой')],
    assets: [{ id: 5, portfolio_id: 1, name: 'НПФ', class: 'npf', note: '' }],
    valuations: [{ id: 6, asset_id: 5, date: '2024-01-01', value: 500000 }, { id: 7, asset_id: 5, date: '2025-01-01', value: 550000 }], transactions: tx, ...extra });
  test('синтетическая BUY на первую оценку; денег нет — долг; warn', () => {
    const book = A.makeBook(st());
    const m = market('2025-06-01');
    const o = A.overview(book, m);
    assert.equal(o.value, 550000); assert.equal(o.netIn, 500000); assert.equal(o.profit, 50000);
    const w = o.warnings.find((x) => x.key === 'asset:5');
    assert.equal(w.level, 'warn'); assert.match(w.message, /«НПФ»: нет операций вложения.*01\.01\.2024.*500\s000/);
    const row = A.holdings(book, m).find((r) => r.key === 'asset:5');
    assert.equal(row.invested, 500000); assert.equal(row.unrealized, 50000); assert.equal(row.noValuation, false);
    assert.equal(A.profitBreakdown(book, m).total, 50000);
  });
  test('деньги на синтетическую BUY — из свободного остатка', () => {
    const book = A.makeBook(st([T(1, '2023-12-01', 'DEPOSIT', { amount: 600000 })]));
    const o = A.overview(book, market('2025-06-01'));
    assert.equal(o.netIn, 600000); assert.equal(o.cash, 100000); assert.equal(o.value, 650000);
    assert.ok(!o.warnings.some((w) => /не хватало|позже покупок/.test(w.message)));
  });
  test('BUY не позже первой оценки — синтетики нет', () => {
    const book = A.makeBook(st([T(1, '2024-01-01', 'DEPOSIT', { amount: 480000 }), T(1, '2024-01-01', 'BUY', { asset_id: 5, amount: 480000 })]));
    const o = A.overview(book, market('2025-06-01'));
    assert.equal(o.netIn, 480000); assert.ok(!o.warnings.some((w) => w.key === 'asset:5'));
    assert.equal(o.value, 550000);
  });
  test('выбор другого портфеля не тянет синтетику чужих активов; оценка после today не учитывается', () => {
    const o = A.overview(A.makeBook(st(), [2]), market('2025-06-01'));
    assert.equal(o.value, 0); assert.equal(o.netIn, 0); assert.deepEqual(o.warnings, []);
    const early = A.overview(A.makeBook(st()), market('2023-06-01'));
    assert.equal(early.value, 0); assert.ok(!early.warnings.some((w) => w.key === 'asset:5'));
  });
});

describe('holdingsTotals и feesTaxes.total', () => {
  test('value = overview.value (с деньгами); остальное — без денег', () => {
    const book = structBook(), m = structMarket();
    const rows = A.holdings(book, m);
    const t = A.holdingsTotals(rows);
    assert.equal(t.value, A.overview(book, m).value); assert.equal(t.value, 10000);
    assert.equal(t.invested, 9000); assert.equal(t.unrealized, 0); assert.equal(t.noPriceCount, 0);
    const m2 = structMarket(); m2.quotes.B1.price = null;
    const t2 = A.holdingsTotals(A.holdings(book, m2));
    assert.equal(t2.noPriceCount, 1); assert.equal(t2.value, A.overview(book, m2).value);
    assert.deepEqual(A.holdingsTotals([]), { value: 0, invested: 0, unrealized: 0, totalPnl: 0, dayChange: 0, income12m: 0, noPriceCount: 0 });
  });
  test('feesTaxes.total = сумма по годам', () => {
    const book = A.makeBook(state({ portfolios: [P(1, 'P')], transactions: [T(1, '2024-01-01', 'BUY', { secid: 'S', qty: 1, price: 10, fee: 2 }),
      T(1, '2024-02-01', 'FEE', { amount: 5 }), T(1, '2025-01-01', 'TAX', { amount: 13 })] }));
    assert.deepEqual(A.feesTaxes(book).total, { tradeFees: 2, fees: 5, taxes: 13, total: 20 });
    assert.deepEqual(A.feesTaxes(A.makeBook({})).total, { tradeFees: 0, fees: 0, taxes: 0, total: 0 });
  });
});

describe('monthlyReturns.monthsMerged', () => {
  test('месяц после месяцев без данных охватывает их и помечен', () => {
    const st = state({ portfolios: [P(1, 'P')], transactions: [T(1, '2024-01-20', 'DEPOSIT', { id: 1, amount: 1000 }), T(1, '2024-01-20', 'BUY', { id: 2, secid: 'X', qty: 10, price: 100 })] });
    const prices = { dates: ['2024-01-20', '2024-01-31', '2024-04-30', '2024-05-31'], cols: { X: [100, 100, 120, 126] } };
    const r = A.monthlyReturns(A.makeBook(st), market('2024-05-31', { X: { price: 126, cls: 'share' } }, { prices }));
    const y = r.years[0];
    assert.equal(y.monthsMerged.length, 12);
    assert.deepEqual(y.monthsMerged.slice(0, 5), [false, false, false, true, false]);
    assert.equal(y.months[1], null); assert.equal(y.months[2], null);
    close(y.months[3], 0.2, EPS, 'апрель — от конца января'); close(y.months[4], 0.05, EPS, 'май');
  });
});

describe('loadMarket: эмитент корпоративной облигации из NAME', () => {
  test('«Мобильные ТелеСистемы 002P-02» → «Мобильные ТелеСистемы», без запроса эмитента (includeIssuer)', async () => {
    const blk = (columns, data) => ({ columns, data });
    const f = routeFetch((u) => {
      if (/\/iss\/securities\/RU000A0TEST1\.json/.test(u)) {
        return { description: blk(['name', 'title', 'value'], [['SECID', '', 'RU000A0TEST1'], ['NAME', '', 'Мобильные ТелеСистемы 002P-02'], ['SHORTNAME', '', 'МТС 2P-02'],
          ['TYPE', '', 'exchange_bond'], ['GROUP', '', 'stock_bonds'], ['FACEVALUE', '', '1000']]),
        boards: blk(['secid', 'boardid', 'market', 'engine', 'is_primary'], [['RU000A0TEST1', 'TQCB', 'bonds', 'stock', 1]]) };
      }
      return undefined;   // остальное — 404 (подменённый fetch, сети нет)
    });
    const book = A.makeBook(state({ portfolios: [P(1, 'P')], transactions: [T(1, '2024-01-10', 'BUY', { secid: 'RU000A0TEST1', qty: 1, price: 1000 })] }));
    const m = await A.loadMarket(book, { base: './nowhere/', fetchImpl: f, today: '2024-06-01', benchmarks: [] });
    assert.equal(m.meta.RU000A0TEST1.class, 'bond'); assert.equal(m.meta.RU000A0TEST1.ofz, false);
    assert.equal(m.meta.RU000A0TEST1.issuer, 'Мобильные ТелеСистемы');
    assert.ok(!f.calls.some((u) => /iss\.only=[^&]*issuer|emitent/i.test(u)), f.calls.join('\n'));
    assert.ok(m.warnings.some((w) => w.key === 'RU000A0TEST1'), 'нет цены — предупреждение, но без исключения');
  });
});
