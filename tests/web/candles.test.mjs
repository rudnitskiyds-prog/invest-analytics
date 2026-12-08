// Свечи карточки бумаги (web/lib/candles.js): агрегация, изменения за свечу, часовые свечи ISS без сети.
import test from 'node:test';
import assert from 'node:assert/strict';
import { adjustVolume, aggregateCandles, candleChange, candleStep, hasHourly, hourlyLoader, isOpenCandle } from '../../web/lib/candles.js';
import { routeFetch } from './_helpers.mjs';

const series = (rows) => Object.fromEntries(['dates', 'open', 'high', 'low', 'close', 'volume']
  .map((k, j) => [k, rows.map((r) => r[j])]));

// пт 29.12.2023 | пн 01.01, вс 07.01 | пн 08.01 | чт 01.02.2024
const X = series([
  ['2023-12-29', 10, 12, 9, 11, 100],
  ['2024-01-01', 11, 15, 10, 14, 200],
  ['2024-01-07', 14, 14, 8, 9, NaN],
  ['2024-01-08', 9, 10, 7, 8, 50],
  ['2024-02-01', 8, 20, 8, 19, 5],
]);

test('неделя с понедельника по воскресенье, в том числе через смену года', () => {
  assert.deepEqual(aggregateCandles(X, 'W'), {
    from: ['2023-12-29', '2024-01-01', '2024-01-08', '2024-02-01'],
    dates: ['2023-12-29', '2024-01-07', '2024-01-08', '2024-02-01'],
    open: [10, 11, 9, 8], high: [12, 15, 10, 20], low: [9, 8, 7, 8], close: [11, 9, 8, 19],
    volume: [100, 200, 50, 5],
  });
});

test('месяц по календарю: объём суммируется', () => {
  assert.deepEqual(aggregateCandles(X, 'M'), {
    from: ['2023-12-29', '2024-01-01', '2024-02-01'],
    dates: ['2023-12-29', '2024-01-08', '2024-02-01'],
    open: [10, 11, 8], high: [12, 15, 20], low: [9, 7, 8], close: [11, 8, 19],
    volume: [100, 250, 5],
  });
});

test('день без любой из четырёх цен пропускается целиком, вместе с объёмом', () => {
  const k = aggregateCandles(series([
    ['2024-03-04', NaN, 99, 1, 50, 1000],
    ['2024-03-05', 10, 11, 9, 10, NaN],
    ['2024-03-06', 10, null, 9, 10, 1000],
    ['2024-03-07', 10, 12, 10, 12, 7],
    ['2024-03-11', 12, 13, 11, NaN, 1000],
  ]), 'W');
  assert.deepEqual(k, { from: ['2024-03-05'], dates: ['2024-03-07'], open: [10], high: [12], low: [9], close: [12], volume: [7] });
});

test('нет объёма (индекс) — NaN; пустой ряд — пустой результат', () => {
  const { volume, ...noVol } = X;
  assert.ok(aggregateCandles(noVol, 'M').volume.every(Number.isNaN));
  assert.equal(aggregateCandles(noVol, 'D').dates.length, 5);
  assert.deepEqual(aggregateCandles(series([]), 'D').dates, []);
});

test('шаг: дневной до 190 дней, недельный до 1100, дальше месячный', () => {
  const step = (n) => candleStep('2020-01-01', new Date(Date.UTC(2020, 0, 1 + n)).toISOString().slice(0, 10));
  assert.deepEqual([0, 190, 191, 1100, 1101].map(step), ['D', 'D', 'W', 'W', 'M']);
});

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);

test('candleChange: к закрытию предыдущей свечи, у первой — к своему открытию', () => {
  const k = { open: [100, 130], close: [110, 99], volume: [200, 250] };
  const first = candleChange(k, 0);
  assert.equal(first.base, 'open');
  assert.equal(first.change, 10);
  near(first.pct, 0.1);
  assert.ok(Number.isNaN(first.volumePct), 'у первой объём сравнить не с чем');
  const second = candleChange(k, 1);
  assert.equal(second.base, 'prev');
  assert.equal(second.change, -11);          // от 110, а не от открытия 130
  near(second.pct, -0.1);
  near(second.volumePct, 0.25);
});

test('candleChange: нет объёма или предыдущий нулевой — NaN; нулевой текущий — минус 100 %', () => {
  const k = (volume) => ({ open: [1, 1], close: [1, 1], volume });
  for (const v of [[0, 5], [NaN, 5], [5, NaN]]) assert.ok(Number.isNaN(candleChange(k(v), 1).volumePct), String(v));
  assert.equal(candleChange(k([5, 0]), 1).volumePct, -1);
  assert.equal(candleChange(k([5, 5]), 1).change, 0);
  assert.ok(Number.isNaN(candleChange({ open: [0], close: [3], volume: [1] }, 0).pct), 'деления на ноль нет');
});

// ---------------------------------------------------------------- часовые свечи

const COLS = ['open', 'close', 'high', 'low', 'volume', 'begin'];
const hour = (i) => new Date(Date.UTC(2024, 0, 1, i)).toISOString().slice(0, 19).replace('T', ' ');
const row = (i, close = i + 1) => [close, close, close, close, 10, hour(i)];
/** n свечей начиная с часа from, новые первыми (как iss.reverse). */
const desc = (from, n, close) => Array.from({ length: n }, (_, j) => row(from + n - 1 - j, close));
const BOARDS = { boards: { columns: ['boardid', 'market', 'engine', 'is_primary', 'history_from', 'history_till'], data: [
  ['TQBR', 'shares', 'stock', 1, '2024-02-01', '2024-12-31'],
  ['EQBR', 'shares', 'stock', 0, '2020-01-01', '2024-02-01'],
] } };

/** Поддельный ISS: pages[режим][start] -> строки свечей; broken() === true — свечи недоступны. */
function iss(pages, { broken = () => false, borders } = {}) {
  const f = routeFetch((url) => {
    if (url.includes('/candleborders.json')) return borders;
    if (!url.includes('/candles.json')) return BOARDS;
    if (broken()) return { __status: 500 };
    const u = new URL(url, 'http://x');
    const board = u.pathname.match(/boards\/(\w+)\//)[1];
    return { candles: { columns: COLS, data: pages[board]?.[u.searchParams.get('start') ?? '0'] ?? [] } };
  });
  f.candles = () => f.calls.filter((c) => c.includes('/candles.json')).map((c) => {
    const u = new URL(c, 'http://x');
    return [u.pathname.match(/boards\/(\w+)\//)[1], u.searchParams.get('start') ?? '0', u.searchParams.get('till'),
      u.searchParams.get('interval'), u.searchParams.get('iss.reverse')];
  });
  return f;
}

test('hourlyLoader: страница за вызов, по возрастанию времени, режимы склеены без дублей, новый режим главнее', async () => {
  // основной режим: часы 600..1099 и 500..599; прежний: 450..549 — часы 500..549 пересекаются
  const f = iss({ TQBR: { 0: desc(600, 500), 500: desc(500, 100) }, EQBR: { 0: desc(450, 100, 7777) } });
  const loader = hourlyLoader('SBER', { fetchImpl: f, till: '2024-03-01' });
  let r = await loader.more();
  assert.equal(r.candles.dates.length, 500);
  assert.equal(r.done, false);
  assert.equal(r.candles.dates[0], hour(600).slice(0, 16));
  assert.equal(r.candles.dates.at(-1), hour(1099).slice(0, 16));
  r = await loader.more();
  assert.equal(r.candles.dates.length, 600);
  r = await loader.more();
  assert.equal(r.done, true);
  const { candles: k } = r;
  assert.deepEqual(k.dates, Array.from({ length: 650 }, (_, i) => hour(450 + i).slice(0, 16)));
  assert.deepEqual(k.from, k.dates);
  assert.equal(k.close[0], 7777);                 // только в прежнем режиме
  assert.equal(k.close[500 - 450], 501);          // в обоих — из основного
  assert.deepEqual([k.open, k.high, k.low, k.volume].map((c) => c.length), [650, 650, 650, 650]);
  assert.deepEqual(f.candles(), [
    ['TQBR', '0', '2024-03-01', '60', 'true'],
    ['TQBR', '500', '2024-03-01', '60', 'true'],
    ['EQBR', '0', '2024-02-01', '60', 'true'],    // прежний режим — до начала основного
  ]);
  await loader.more();
  assert.equal(f.candles().length, 3, 'после конца истории запросов нет');
});

test('hourlyLoader: ровно 500 строк в конце — пустая страница закрывает режим, дальше тишина', async () => {
  const f = iss({ TQBR: { 0: desc(0, 500) } });
  const loader = hourlyLoader('SBER', { fetchImpl: f, till: '2024-03-01' });   // прежний режим пуст
  assert.equal((await loader.more()).done, false);
  const r = await loader.more();
  assert.equal(r.done, true);
  assert.equal(r.candles.dates.length, 500);
  const n = f.candles().length;
  await loader.more();
  assert.equal(f.candles().length, n);
});

test('hourlyLoader: пустая история — пустой результат и done', async () => {
  const loader = hourlyLoader('SBER', { fetchImpl: iss({}), till: '2024-03-01' });
  const r = await loader.more();
  assert.equal(r.done, true);
  assert.deepEqual(r.candles.dates, []);
});

test('hourlyLoader: одновременные вызовы — один запрос; ошибка не сдвигает позицию, повтор берёт ту же страницу', async () => {
  let down = false;
  const f = iss({ TQBR: { 0: desc(600, 500), 500: desc(500, 100) } }, { broken: () => down });
  const loader = hourlyLoader('SBER', { fetchImpl: f, till: '2024-03-01' });
  const [a, b] = await Promise.all([loader.more(), loader.more()]);
  assert.equal(a, b);
  assert.equal(f.candles().length, 1);
  down = true;
  await assert.rejects(loader.more(), /Источник недоступен/);
  down = false;
  const r = await loader.more();
  assert.equal(r.candles.dates.length, 600);
  assert.deepEqual([...new Set(f.candles().slice(1).map((c) => `${c[0]}:${c[1]}`))], ['TQBR:500']);
});

test('hasHourly: по candleborders; узнать не удалось — считаем, что есть', async () => {
  const borders = (...intervals) => ({ borders: { columns: ['interval'], data: intervals.map((i) => [i]) } });
  assert.equal(await hasHourly('SBER', { fetchImpl: iss({}, { borders: borders(24, 60) }) }), true);
  assert.equal(await hasHourly('SBER', { fetchImpl: iss({}, { borders: borders(24, 31) }) }), false);
  assert.equal(await hasHourly('SBER', { fetchImpl: iss({}) }), true);          // 404
});

test('adjustVolume: объём до даты сплита пересчитан в нынешние бумаги, после — прежний', () => {
  const x = { dates: ['2024-04-05', '2024-04-08', '2024-04-09 10:00:00'], volume: [100, 100, 100] };
  assert.deepEqual(adjustVolume(x, [{ date: '2024-04-08', before: 1, after: 100 }]).volume, [10000, 100, 100]);
  assert.deepEqual(adjustVolume(x, [{ date: '2024-04-09', before: 5000, after: 1 }]).volume, [0.02, 0.02, 100]);
  assert.deepEqual(x.volume, [100, 100, 100]);
});

test('isOpenCandle: текущие час, день, неделя и месяц не завершены, прошлые — завершены', () => {
  const now = Date.parse('2026-12-08T13:30:00Z'); // 16:30 МСК, вторник
  assert.equal(isOpenCandle('2026-12-08 16:00:00', 'h', now), true);
  assert.equal(isOpenCandle('2026-12-08 15:00:00', 'h', now), false);
  assert.equal(isOpenCandle('2026-12-08', 'd', now), true);
  assert.equal(isOpenCandle('2026-12-07', 'd', now), false);
  assert.equal(isOpenCandle('2026-12-07', 'w', now), true);
  assert.equal(isOpenCandle('2026-12-04', 'w', now), false);
  assert.equal(isOpenCandle('2026-12-01', 'm', now), true);
  assert.equal(isOpenCandle('2026-11-30', 'm', now), false);
});
