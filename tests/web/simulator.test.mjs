// Симулятор: ручные примеры и проверка на эталонных месячных рядах.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { SCENARIOS, addMonths, annualReturn, behaviours, cashSeries, depositEquity, holdingWeights, prepareFrame, rollingStarts, simulate, stressTests } from '../../web/lib/simulator.js';
import { runBacktest } from '../../web/lib/backtest.js';
import { frameColumn, loadDemoFrame } from '../../web/lib/data.js';
import { close, closeArr, fixtureFetch } from './_helpers.mjs';

const EPS = 1e-9;
const RATE0 = { dates: ['2000-01-01'], values: [0] };
/** Месячный ряд с 31.01.2010. */
const monthly = (values, y = 2010) => ({ values,
  dates: values.map((_, i) => new Date(Date.UTC(y, i + 1, 0)).toISOString().slice(0, 10)) });
const frameOf = (values, rate = RATE0, extra = {}) => prepareFrame({ series: { A: monthly(values) }, rate, ...extra }).frame;
const CFG = { weights: { A: 1 }, initial: 1000, rebalance: 'none' };

describe('подготовка рядов', () => {
  test('addMonths: конец месяца и переход через год', () => {
    assert.equal(addMonths('2024-01-31', 1), '2024-02-29');
    assert.equal(addMonths('2023-11-30', 3), '2024-02-29');
    assert.equal(addMonths('2023-05-15', 12), '2024-05-15');
  });

  test('безрисковая ставка: сложный процент по дням, ставка — на начало шага', () => {
    const r = { dates: ['2020-01-01', '2021-01-01'], values: [0.1, 0.2] };
    const s = cashSeries(r, ['2020-01-01', '2020-12-31', '2021-12-31']);   // 365 дней по 10 %, затем 365 дней
    closeArr(s.values, [100, 110, 121], EPS, 'на 31.12.2020 действует ещё 10 %');
    closeArr(cashSeries(r, ['2021-01-01', '2022-01-01']).values, [100, 120], EPS, 'после публикации — 20 %');
  });

  test('расходы в год уменьшают портфель, но не индекс и не ставку', () => {
    const s = { dates: ['2021-01-01', '2022-01-01'], values: [100, 100] };
    const { frame } = prepareFrame({ series: { A: s }, bench: s, rate: RATE0, fee: 0.01 });
    const r = simulate(frame, CFG);
    close(r.final, 990, EPS); close(r.benchFinal, 1000, EPS); close(r.cashFinal, 1000, EPS);
  });

  test('общий период: самый молодой актив и оборванный ряд', () => {
    const { frame, limitedBy, endsBy } = prepareFrame({ series: { A: monthly([1, 2, 3, 4, 5, 6]),
      B: { dates: ['2010-02-28', '2010-03-31', '2010-04-30'], values: [1, 1, 1] } } });
    assert.deepEqual([frame.dates[0], frame.dates.at(-1), limitedBy, endsBy], ['2010-02-28', '2010-04-30', 'B', 'B']);
    assert.throws(() => prepareFrame({ series: { A: monthly([1, 2]), B: monthly([1, 2], 2015) } }), /нет общего периода/);
  });
});

test('дни без торгов не попадают в расчёт: скачок золота при закрытой бирже не создаёт просадку', () => {
  const gold = { dates: ['2022-02-25', '2022-03-11', '2022-03-24', '2022-03-25'], values: [100, 200, 110, 110] };
  const bench = { dates: ['2022-02-25', '2022-03-24', '2022-03-25'], values: [1, 1, 1] };
  const { frame } = prepareFrame({ series: { GOLD_CBR: gold }, bench, rate: RATE0 });
  assert.deepEqual(frame.dates, bench.dates);
  assert.equal(simulate(frame, { ...CFG, weights: { GOLD_CBR: 1 } }).drawdown.max_drawdown, 0);
});

describe('итог вложения', () => {
  test('без пополнений: стоимость, CAGR, просадка', () => {
    const r = simulate(frameOf([100, 200, 100, ...Array(21).fill(150), 400]), CFG);
    close(r.final, 4000, EPS); close(r.invested, 1000, EPS); close(r.gain, 3000, EPS);
    close(r.annual, 1, 2e-3, '×4 за 2 года = 100 % в год');
    close(r.drawdown.max_drawdown, -0.5, EPS);
    assert.deepEqual([r.drawdown.peak, r.drawdown.trough], ['2010-02-28', '2010-03-31']);
  });

  test('с пополнениями: те же взносы у портфеля, индекса и ставки', () => {
    const { frame } = prepareFrame({ series: { A: monthly([100, 100, 200, 200]) }, bench: monthly([1, 1, 1, 1]), rate: RATE0 });
    const r = simulate(frame, { ...CFG, contribution: 100 });
    close(r.invested, 1300, EPS, '1000 + 3 взноса: последний день ряда без взноса');
    close(r.final, 1200 * 2 + 100, EPS); close(r.benchFinal, 1300, EPS); close(r.cashFinal, 1300, EPS);
    assert.equal(r.annual, null, 'меньше года в годовые не пересчитывается');
  });

  test('с пополнениями доходность считается по деньгам (xirr)', () => {
    const v = Array.from({ length: 37 }, (_, i) => 100 * 1.01 ** i);
    const r = simulate(frameOf(v), { ...CFG, contribution: 500 });
    close(r.annual, 1.01 ** 12 - 1, 2e-3);
  });
});

describe('кризисы', () => {
  const S = [{ id: 'x', name: 'x', start: '2010-02-15', end: '2010-04-30' }];
  test('глубина от суммы вложения, дно внутри окна, срок возврата', () => {
    // вход 28.02 по 100; в окне дно 60; после окна ещё ниже (50) — в глубину кризиса не входит
    const [r] = stressTests(frameOf([500, 100, 60, 80, 50, 100, 90]), CFG, S);
    assert.equal(r.ok, true);
    close(r.portfolio.depth, -0.4, EPS);
    assert.deepEqual([r.portfolio.trough, r.portfolio.recovery, r.portfolio.days, r.bench], ['2010-03-31', '2010-06-30', 122, null]);
  });
  test('не вернулся — null; не падал — 0 дней', () => {
    const [a] = stressTests(frameOf([1, 100, 60, 80, 90]), CFG, S);
    assert.deepEqual([a.portfolio.recovery, a.portfolio.days], [null, null]);
    const [b] = stressTests(frameOf([1, 100, 101, 102, 90]), CFG, S);
    assert.deepEqual([b.portfolio.depth, b.portfolio.days], [0, 0]);
  });
  test('актив появился после начала падения или ряд кончился раньше — истории нет', () => {
    const f = frameOf([1, 2, 3, 4, 5]);
    for (const s of [{ start: '2009-06-01', end: '2010-03-01' }, { start: '2010-02-01', end: '2011-01-01' }]) {
      assert.equal(stressTests(f, CFG, [s])[0].ok, false);
    }
  });
  test('каталог сценариев: даты по порядку, id уникальны', () => {
    assert.equal(new Set(SCENARIOS.map((s) => s.id)).size, SCENARIOS.length);
    SCENARIOS.forEach((s, i) => { assert.ok(s.start < s.end); if (i) assert.ok(SCENARIOS[i - 1].start < s.start); });
  });
});

describe('момент входа', () => {
  test('перебирает все старты; доли убытка и победы над ставкой', () => {
    const v = [...Array(12).fill(100), ...Array(12).fill(200), ...Array(13).fill(100)];
    const r = rollingStarts(frameOf(v), CFG, 1);
    assert.equal(r.rows.length, 25);
    assert.deepEqual([r.worst.final, r.median.final, r.best.final], [500, 1000, 2000]);
    close(r.lossShare, 12 / 25, EPS); close(r.beatCashShare, 12 / 25, EPS, 'ничья победой не считается');
    close(r.best.annual, 1, 2e-3);
  });
  test('мало истории — null; незаконченный месяц отбрасывается', () => {
    assert.equal(rollingStarts(frameOf(Array(20).fill(1)), CFG, 1), null);
    const s = monthly(Array(30).fill(1));
    s.dates[29] = '2012-06-10';
    const { frame } = prepareFrame({ series: { A: s }, rate: RATE0 });
    assert.equal(rollingStarts(frame, CFG, 1).rows.at(-1).end, '2012-05-31');
  });
});

describe('поведение', () => {
  test('паника: продажа на следующую дату после сигнала, возврат через паузу, новый максимум', () => {
    //            янв  фев мар апр май июн июл авг
    const f = frameOf([100, 90, 70, 60, 50, 80, 120, 120]);
    const b = behaviours(f, CFG, { drop: 0.2, months: 2, parts: 1 });
    // сигнал 31.03 (−30 %), продажа 30.04 по 60, возврат на первую дату ≥ 30.06 по 80
    assert.deepEqual(b.exits, [{ out: '2010-04-30', in: '2010-06-30' }]);
    closeArr(b.panic, [1000, 900, 700, 600, 600, 600, 900, 900], EPS);
    closeArr(b.hold, [1000, 900, 700, 600, 500, 800, 1200, 1200], EPS);
    closeArr(b.gradual, b.hold, EPS, 'одна часть = вложить сразу');
  });
  test('порога не было — совпадает с удержанием; пауза не закончилась — in: null', () => {
    const calm = behaviours(frameOf([100, 90, 95, 100]), CFG, { drop: 0.2 });
    closeArr(calm.panic, calm.hold, EPS); assert.deepEqual(calm.exits, []);
    assert.equal(behaviours(frameOf([100, 70, 60, 50]), CFG, { drop: 0.2, months: 12 }).exits[0].in, null);
  });
  test('вход частями: доли покупаются раз в месяц, остаток растёт по ставке', () => {
    const f = frameOf([100, 50, 100, 100]);
    closeArr(behaviours(f, CFG, { parts: 2 }).gradual, [1000, 750, 1500, 1500], EPS);
  });
  test('пополнения не участвуют; без ставки — null', () => {
    const f = frameOf([100, 100, 100]);
    closeArr(behaviours(f, { ...CFG, contribution: 500 }).hold, [1000, 1000, 1000], EPS);
    assert.equal(behaviours(prepareFrame({ series: { A: monthly([1, 2]) } }).frame, CFG), null);
  });
});

test('эталонные ряды: итог равен бэктесту, окна согласованы с прямым расчётом', async () => {
  const demo = await loadDemoFrame({ base: 'x/', fetchImpl: fixtureFetch() });
  const col = (k) => frameColumn(demo, k);
  const weights = { MCFTR: 0.6, RGBITR: 0.4 };
  const { frame } = prepareFrame({ series: { MCFTR: col('MCFTR'), RGBITR: col('RGBITR') }, bench: col('MCFTR'), rate: { dates: ['2010-01-01'], values: [0.08] } });
  const cfg = { weights, initial: 1e5, contribution: 5000, rebalance: 'A' };
  const direct = runBacktest({ dates: demo.dates, cols: demo.cols }, cfg);
  const r = simulate(frame, cfg);
  close(r.final, direct.equity.values.at(-1), 1e-6);
  const roll = rollingStarts(frame, cfg, 5);
  assert.equal(roll.rows.length, demo.dates.length - 60);
  assert.ok(roll.worst.final <= roll.median.final && roll.median.final <= roll.best.final);
  const one = runBacktest(demo, { ...cfg, start: roll.worst.start, end: roll.worst.end });
  close(roll.worst.final, one.equity.values.at(-1), 1e-6);
  close(roll.worst.annual, annualReturn(one), 1e-9);
  const ok = stressTests(frame, cfg).filter((s) => s.ok);
  assert.deepEqual(ok.map((s) => s.id), ['2011', '2014', '2020', '2022', '2024']);
  ok.forEach((s) => assert.ok(s.portfolio.depth <= 0 && s.portfolio.depth > -1));
  close(ok.find((s) => s.id === '2020').bench.depth, Math.min(0, ...['2020-02-29'].map(() => {
    const at = (d) => demo.cols.MCFTR[demo.dates.indexOf(d)];
    return at('2020-02-29') / at('2020-01-31') - 1;
  })), 1e-9);
});

test('holdingWeights: доли по бумагам с ценой, деньги и активы без цены отдельно', () => {
  const r = holdingWeights([{ secid: 'SBER', value: 300 }, { secid: 'SBER', value: 100 }, { secid: 'LKOH', value: 400 },
    { secid: 'X', value: null }, { key: 'cash', value: 200 }]);
  assert.deepEqual(r, { weights: { SBER: 0.5, LKOH: 0.5 }, skipped: 0.2, noPrice: ['X'] });
  assert.deepEqual(holdingWeights([]), { weights: {}, skipped: 0, noPrice: [] });
});

test('актив появился в середине короткого кризиса: сценарий не считается, limitedBy видит и индекс', () => {
  const days = (from, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(from) + i * 864e5).toISOString().slice(0, 10));
  const mk = (from, n) => { const dates = days(from, n); return { dates, values: dates.map(() => 1) }; };
  const late = prepareFrame({ series: { A: mk('2020-02-10', 100) }, bench: mk('2019-01-01', 505) });
  assert.equal(stressTests(late.frame, { weights: { A: 1 }, initial: 100 }).find((s) => s.id === '2020').ok, false);
  assert.equal(prepareFrame({ series: { A: mk('2019-01-01', 505) }, bench: mk('2020-02-10', 100) }).limitedBy, '~bench');
});

test('вклад: ставка фиксируется на год, проценты простые, взносы — отдельные вклады', () => {
  const rate = { dates: ['2020-01-01', '2021-01-01', '2022-01-01'], values: [0.1, 0.2, 0.05] };
  const run = (dates, values) => ({ invested: { dates, values } });
  const one = depositEquity(rate, run(['2020-06-01', '2021-01-15', '2021-06-01', '2022-06-01', '2022-12-01'], [1000, 1000, 1000, 1000, 1000]));
  close(one.values[0], 1000, EPS);
  close(one.values[1], 1000 * (1 + 0.1 * 228 / 365), EPS, 'ставка выросла, но вклад лежит под прежние 10 %');
  close(one.values[2], 1100, EPS); close(one.values[3], 1100 * 1.2, EPS);
  close(one.values[4], 1320 * (1 + 0.05 * 183 / 365), EPS);
  const two = depositEquity(rate, run(['2020-06-01', '2021-01-15', '2022-01-15'], [1000, 1500, 1500]));
  close(two.values[2], 1100 * (1 + 0.2 * 228 / 365) + 500 * 1.2, EPS);
  assert.equal(depositEquity(rate, run(['2019-12-31', '2020-12-31'], [1, 1])), null);
});

test('сравнение с золотом ЦБ: дни без торгов не добавляются', () => {
  const A = { dates: ['2022-02-25', '2022-03-24', '2022-03-25'], values: [100, 90, 91] };
  const gold = { dates: ['2022-02-25', '2022-03-10', '2022-03-24', '2022-03-25'], values: [1, 2, 1.5, 1.4] };
  assert.deepEqual(prepareFrame({ series: { A }, bench: gold, benchKey: 'GOLD_CBR' }).frame.dates, A.dates);
});
