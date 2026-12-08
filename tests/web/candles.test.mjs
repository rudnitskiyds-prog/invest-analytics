// Свечи карточки бумаги: агрегация дневных OHLC и выбор шага (web/lib/candles.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateCandles, candleStep } from '../../web/lib/candles.js';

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
