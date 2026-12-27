// Симулятор трейдинга: счёт, исполнение заявок, залог, индикаторы, бэктест (web/lib/terminal.js) и свечи внутри дня.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../../web/lib/terminal.js';
import { fetchIntraday, fetchLot } from '../../web/lib/candles.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≈ ${b}`);
/** rows: [open, high, low, close]; дни подряд с 2024-01-01. */
function make(rows, more = {}) {
  const at = (i) => new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);
  const col = (j) => rows.map((r) => r[j]);
  const data = { dates: rows.map((_, i) => at(i)), open: col(0), high: col(1), low: col(2), close: col(3), volume: rows.map(() => 1) };
  const ctx = { data, lot: 1, fee: 0, dividends: [], rate: null, ...more };
  return { ctx, s: T.createAccount({ start: 0, end: rows.length - 1, cash: 10000, leverage: more.leverage ?? 1 }) };
}
const flat = (n, p = 100) => Array.from({ length: n }, () => [p, p, p, p]);

test('рыночная покупка и продажа: комиссия с двух сторон, сделка сходится с балансом', () => {
  const { s, ctx } = make([...flat(1), [100, 112, 99, 110]], { fee: 0.001 });
  T.market(s, ctx, { side: 1, qty: 10 });
  near(s.balance, 10000 - 1);
  T.step(s, ctx);
  T.closeNow(s, ctx);
  near(s.trades[0].pnl, 100 - 1 - 1.1);
  near(s.balance, 10000 + s.trades[0].pnl);
});

test('встречная заявка сначала закрывает позицию, остаток открывает обратную', () => {
  const { s, ctx } = make(flat(2));
  T.market(s, ctx, { side: 1, qty: 10 });
  T.market(s, ctx, { side: -1, qty: 15 });
  assert.equal(s.trades.length, 1);
  assert.equal(T.netQty(s), -5);
});

test('стоп внутри свечи и при разрыве: разрыв исполняется по открытию', () => {
  let { s, ctx } = make([...flat(1), [99, 99, 90, 98]]);
  T.market(s, ctx, { side: 1, qty: 10, stop: 95 });
  T.step(s, ctx);
  assert.deepEqual([s.trades[0].close, s.trades[0].why], [95, 'stop']);
  near(s.trades[0].r, -1);
  ({ s, ctx } = make([...flat(1), [80, 85, 79, 84]]));
  T.market(s, ctx, { side: 1, qty: 10, stop: 95 });
  T.step(s, ctx);
  assert.equal(s.trades[0].close, 80);
});

test('задеты и стоп, и цель: засчитывается стоп; для короткой позиции — зеркально', () => {
  for (const [side, stop, take, want] of [[1, 95, 105, 95], [-1, 105, 95, 105]]) {
    const { s, ctx } = make([...flat(1), [100, 110, 90, 100]]);
    T.market(s, ctx, { side, qty: 10, stop, take });
    T.step(s, ctx);
    assert.equal(s.trades.length, 1);
    assert.equal(s.trades[0].close, want);
  }
});

test('цель при разрыве в пользу позиции исполняется по открытию', () => {
  const { s, ctx } = make([...flat(1), [120, 121, 119, 120]]);
  T.market(s, ctx, { side: 1, qty: 10, take: 110 });
  T.step(s, ctx);
  assert.deepEqual([s.trades[0].close, s.trades[0].why], [120, 'take']);
});

test('отложенные заявки: лимит на откате, стоп-заявка на пробое, разрыв, отмена, проверка стороны цены', () => {
  let { s, ctx } = make([...flat(1), [99, 100, 94, 96]]);
  T.place(s, ctx, { type: 'limit', side: 1, qty: 5, price: 95 });
  T.step(s, ctx);
  assert.equal(s.positions[0].price, 95);
  ({ s, ctx } = make([...flat(1), [108, 109, 107, 108]]));
  T.place(s, ctx, { type: 'stop', side: 1, qty: 5, price: 105 });
  T.step(s, ctx);
  assert.equal(s.positions[0].price, 108);
  assert.equal(s.orders.length, 0);
  const o = T.place(s, { ...ctx }, { type: 'limit', side: 1, qty: 1, price: 50 });
  T.cancel(s, o.id);
  assert.equal(s.orders.length, 0);
  assert.throws(() => T.place(s, ctx, { type: 'limit', side: 1, qty: 1, price: 120 }), /price-limit/);
  assert.throws(() => T.place(s, ctx, { type: 'stop', side: 1, qty: 1, price: 90 }), /price-stop/);
});

test('лимит и его стоп в одной свече: убыток есть; цель в той же свече не засчитывается', () => {
  let { s, ctx } = make([...flat(1), [99, 100, 90, 96]]);
  T.place(s, ctx, { type: 'limit', side: 1, qty: 5, price: 95, stop: 92 });
  T.step(s, ctx);
  assert.equal(s.trades[0].close, 92);
  ({ s, ctx } = make([...flat(1), [99, 110, 94, 96], [104, 105, 103, 104]]));
  T.place(s, ctx, { type: 'limit', side: 1, qty: 5, price: 95, take: 102 });
  T.step(s, ctx);
  assert.equal(s.trades.length, 0);
  T.step(s, ctx);
  assert.equal(s.trades[0].close, 104);
});

test('плечо: предел объёма, принудительное закрытие раньше далёкого стопа; без плеча его нет', () => {
  let { s, ctx } = make([...flat(1), [99, 99, 60, 70]], { leverage: 5 });
  assert.equal(T.maxQty(s, ctx, 1, 100), 500);
  assert.throws(() => T.market(s, ctx, { side: 1, qty: 501 }), /margin/);
  T.market(s, ctx, { side: 1, qty: 500, stop: 70 });
  T.step(s, ctx);
  // 10000 + 500(p − 100) = 0,5 · 500p / 5  →  p = 88,89
  near(s.trades[0].close, 40000 / 450);
  assert.equal(s.trades[0].why, 'margin');
  assert.throws(() => { T.market(s, ctx, { side: 1, qty: 10 }); T.setLeverage({ ...s, balance: 1 }, ctx, 1); }, /margin/);
  ({ s, ctx } = make([...flat(1), [50, 50, 1, 1]]));
  T.market(s, ctx, { side: 1, qty: 100 });
  T.step(s, ctx);
  assert.equal(s.positions.length, 1);
  near(T.equityAt(s, 1), 100);
});

test('короткая позиция без плеча: принудительное закрытие при росте на треть', () => {
  const { s, ctx } = make([...flat(1), [101, 200, 100, 190]]);
  T.market(s, ctx, { side: -1, qty: 100 });
  T.step(s, ctx);
  near(s.trades[0].close, 20000 / 150);
});

test('дивиденды: длинная получает, короткая платит; плата за заём только при заёмных', () => {
  const dividends = [{ date: '2024-01-02', value: 3 }];
  for (const side of [1, -1]) {
    const { s, ctx } = make(flat(2), { dividends });
    T.market(s, ctx, { side, qty: 10 });
    T.step(s, ctx);
    near(s.dividends, 30 * side);
  }
  const { s, ctx } = make(flat(2), { leverage: 2, rate: () => 0.365 });
  T.market(s, ctx, { side: 1, qty: 100 });
  T.step(s, ctx);
  near(s.carry, 0);
  T.market(s, ctx, { side: 1, qty: 50 });
  s.i = 0;
  T.step(s, ctx);
  near(s.carry, 5000 * 0.001);
});

test('объём по риску: стоп вместе с комиссией стоит не больше заданной доли; половина, безубыток, разворот', () => {
  const { s, ctx } = make([...flat(1), [100, 111, 100, 110], [100, 100, 95, 95]], { fee: 0.0005 });
  const { qty, capped } = T.qtyForRisk(s, ctx, 1, 100, 95, 0.01);
  assert.deepEqual([qty, capped], [19, false]);
  assert.equal(T.qtyForRisk(s, ctx, 1, 100, 99.9, 0.05).capped, true);
  T.market(s, ctx, { side: 1, qty, stop: 95 });
  T.step(s, ctx);
  T.closeNow(s, ctx, { share: 0.5 });
  assert.equal(s.positions[0].qty, 10);
  assert.equal(T.breakeven(s, ctx), 1);
  assert.equal(s.positions[0].stop, 100);
  T.reverse(s, ctx);
  assert.equal(T.netQty(s), -10);
  T.step(s, ctx);
  near(T.equityAt(s, 95), s.initial + s.trades.reduce((a, t) => a + t.pnl, 0) + 10 * 15 - s.positions[0].fee);
});

test('трейлинг-стоп идёт за закрытием и не отступает', () => {
  const { s, ctx } = make([...flat(1), [100, 121, 100, 120], [119, 119, 110, 111], [110, 110, 100, 101]]);
  T.market(s, ctx, { side: 1, qty: 1, trail: 0.1 });
  near(s.positions[0].stop, 90);
  T.step(s, ctx);
  near(s.positions[0].stop, 108);
  T.step(s, ctx);
  near(s.positions[0].stop, 108);
  T.step(s, ctx);
  assert.equal(s.trades[0].why, 'trail');
  near(s.trades[0].close, 108);
});

test('назад можно только до первой сделки', () => {
  const { s, ctx } = make(flat(4));
  T.step(s, ctx);
  assert.equal(T.back(s), true);
  T.step(s, ctx);
  T.back(s);
  assert.throws(() => T.market(s, ctx, { side: 1, qty: 1 }), /seen/);
  assert.throws(() => T.place(s, ctx, { type: 'limit', side: 1, qty: 1, price: 90 }), /seen/);
  T.step(s, ctx);
  T.cancel(s, T.place(s, ctx, { type: 'limit', side: 1, qty: 1, price: 90 }).id);
  assert.equal(T.back(s), false, 'снятая заявка не возвращает право отмотать');
});

test('вход стоп-заявкой внутри свечи: стоп в размахе свечи срабатывает в обе стороны одинаково', () => {
  for (const [side, price, stop] of [[1, 103, 97], [-1, 97, 103]]) {
    const { s, ctx } = make([...flat(1), [100, 106, 94, 100]]);
    T.place(s, ctx, { type: 'stop', side, qty: 1, price, stop });
    T.step(s, ctx);
    assert.deepEqual([s.positions.length, s.trades[0]?.close], [0, stop]);
  }
});

test('дивиденд входит в результат короткой сделки; перерыв считается до первого дня недельной свечи', () => {
  const { s, ctx } = make([...flat(1), [80, 80, 80, 80]], { dividends: [{ date: '2024-01-02', value: 30 }] });
  T.market(s, ctx, { side: -1, qty: 10 });
  T.step(s, ctx); T.closeNow(s, ctx);
  near(s.trades[0].pnl, -100);
  near(s.balance, 9900);
  const w = make(flat(3));
  Object.assign(w.ctx.data, { dates: ['2024-01-05', '2024-01-12', '2024-02-02'], from: ['2024-01-01', '2024-01-08', '2024-01-29'] });
  assert.deepEqual([T.step(w.s, w.ctx).gapDays, T.step(w.s, w.ctx).gapDays], [3, 17]);
});

test('статистика: доля прибыльных, фактор прибыли, серии, просадка, держать с начала', () => {
  const { s, ctx } = make([...flat(1), [110, 110, 110, 110], [99, 99, 99, 99]]);
  T.market(s, ctx, { side: 1, qty: 10 });
  T.step(s, ctx); T.closeNow(s, ctx);
  T.market(s, ctx, { side: 1, qty: 10 });
  T.step(s, ctx); T.closeNow(s, ctx);
  const x = T.stats(s, ctx);
  near(x.winRate, 0.5); near(x.profitFactor, 100 / 110); near(x.payoff, 100 / 110); near(x.expectancy, -5);
  near(x.hold, -0.01); near(x.drawdown, 9990 / 10100 - 1);
  assert.deepEqual([x.winStreak, x.lossStreak, x.avgR], [1, 1, null]);
  assert.equal(T.stats(make(flat(2)).s, ctx).winRate, null);
});

test('индикаторы: известные значения и отсутствие взгляда вперёд', () => {
  near(T.sma([1, 2, 3, 4], 2)[3], 3.5);
  near(T.ema([1, 2, 3, 4], 2)[3], 3.5);
  near(T.rsi([1, 2, 1, 2, 1], 2)[2], 50);
  near(T.rsi([1, 2, 3], 2)[2], 100);
  near(T.bands([1, 3], 2, 2).upper[1], 4);
  const k = { high: [2, 4, 6], low: [0, 2, 4], close: [1, 3, 5] };
  near(T.donchian(k, 2).upper[2], 6);
  near(T.atr(k, 2)[2], (2.5 + 3) / 2);
  const wave = Array.from({ length: 300 }, (_, i) => 100 + 10 * Math.sin(i / 7) + i / 20);
  const all = { open: wave, high: wave.map((v) => v + 1), low: wave.map((v) => v - 1), close: wave, volume: wave, dates: wave.map((_, i) => new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10)) };
  const cut = Object.fromEntries(Object.entries(all).map(([key, v]) => [key, v.slice(0, 250)]));
  for (const [id, x] of Object.entries(T.INDICATORS)) {
    const p = x.params.map(([, v]) => v);
    assert.equal(T.paramsError(id, p), null, id);
    assert.ok(x.rows(all, p).every((r) => r.length === 300), id);
    assert.deepEqual(x.rows(all, p).map((r) => r.slice(0, 250)), x.rows(cut, p), id);
  }
  for (const [id, p] of [['sma', [0]], ['sma', [2.5]], ['sma', []], ['macd', [26, 12, 9]], ['bands', [20, 0]], ['hma', [1]], ['sar', [0, 0.02, 0.2]], ['ao', [34, 5]], ['nope', [1]]]) assert.ok(T.paramsError(id, p), id);
  for (const id of Object.keys(T.STRATEGIES)) {
    const p = Object.fromEntries(T.STRATEGIES[id].params.map(([key, , v]) => [key, v]));
    assert.deepEqual(T.strategySignals(id, all, p).slice(0, 250), T.strategySignals(id, cut, p), id);
  }
});

test('индикаторы второй очереди: значения, посчитанные вручную', () => {
  const run = (id, k, p = []) => T.INDICATORS[id].rows(k, p).map((r) => r.at(-1));
  const k = { dates: ['2024-01-30', '2024-01-31', '2024-02-01', '2024-02-02'], high: [11, 13, 15, 14], low: [9, 10, 12, 10], close: [10, 12, 14, 11], volume: [100, 200, 300, 400] };
  near(run('wma', k, [3])[0], (12 + 14 * 2 + 11 * 3) / 6);
  near(run('hma', k, [2])[0], 2 * 11 - (14 + 11 * 2) / 3);
  const tp = [10, 35 / 3, 41 / 3, 35 / 3];
  near(run('vwap', k)[0], (tp[2] * 300 + tp[3] * 400) / 700);              // февраль — отсчёт заново
  near(run('obv', k)[0], 200 + 300 - 400);
  near(run('ad', k)[0], 0 + 200 / 3 + 100 - 200);
  near(run('cho', k, [1, 2])[0], -100 / 3 - 500 / 27);     // EMA 2 от A/D: 100/3 → 1100/9 → 500/27
  near(run('momentum', k, [2])[0], -1); near(run('roc', k, [2])[0], 100 * (11 / 12 - 1));
  near(run('williams', k, [3])[0], (100 * (11 - 15)) / 5);
  near(run('mfi', k, [2])[0], (100 * tp[2] * 300) / (tp[2] * 300 + tp[3] * 400));
  const avg = (tp[1] + tp[2] + tp[3]) / 3, dev = (Math.abs(tp[1] - avg) * 2 + Math.abs(tp[2] - avg)) / 3;
  near(run('cci', k, [3])[0], (tp[3] - avg) / (0.015 * dev));
  near(run('ao', k, [1, 2])[0], 12 - (13.5 + 12) / 2);
  // ADX 2: истинный размах 3, 3, 4; +DM 2, 2, 0; −DM 0, 0, 2
  const range = ((3 + 3) / 2 + 4) / 2, [adx, plus, minus] = run('adx', k, [2]);
  near(plus, (100 * 1) / range); near(minus, (100 * 1) / range); near(adx, (100 + 0) / 2);
  const mid = (12 + 14 + 11) / 3, atr = T.atr(k, 2)[3], e = T.ema(k.close, 3)[3];
  assert.ok(mid > 0); assert.deepEqual(run('keltner', k, [3, 2, 2]), [e, e + 2 * atr, e - 2 * atr]);
  assert.deepEqual(run('ichimoku', k, [2, 3, 4]), [12.5, 12.5, 12.5, 12, 11]);
  // параболик: рост с первой свечи, старт от минимума 9; на третьей свече новый максимум ускоряет шаг, на четвёртой точка не выше минимумов двух прошлых
  const s = T.sar(k, 0.02, 0.02, 0.2), s1 = 9 + 0.02 * (13 - 9), s2 = Math.min(9 + 0.02 * 4 + 0.02 * (13 - 9.08), 9);
  near(s[1], Math.min(s1, 9)); near(s[2], s2); near(s[3], 9 + 0.04 * (15 - 9));
  // параболик и супертренд разворачиваются: при падении линия над ценой, при росте под ней
  const p = [...Array.from({ length: 40 }, (_, i) => 100 + i), ...Array.from({ length: 40 }, (_, i) => 139 - 2 * i)];
  const v = { high: p.map((x) => x + 1), low: p.map((x) => x - 1), close: p }, st = T.supertrend(v), ps = T.sar(v);
  assert.ok(st.up[39] < 139 && Number.isNaN(st.down[39]) && st.down[79] > 61 && Number.isNaN(st.up[79]));
  assert.ok(ps[39] < 139 && ps[79] > 61);
  near(T.adx(v).adx[39], 100);
});

test('разбор сделок: стопы, риск, докупка в убыток, время, расходы', () => {
  const ids = (s, ctx) => Object.fromEntries(T.review(s, ctx).map((x) => [x.id, x]));
  assert.deepEqual(T.review(make(flat(3)).s, make(flat(3)).ctx), []);
  const p = [100, 90, 80, 80, 80, 84, 84];
  const { s, ctx } = make(p.map((c) => [c, c, c, c]), { fee: 0.001 });
  T.market(s, ctx, { side: 1, qty: 10, stop: 50 });          // риск 500 из 10 000
  T.step(s, ctx);
  T.market(s, ctx, { side: 1, qty: 10 });                    // докупка дешевле, без стопа
  for (let i = 0; i < 3; i++) T.step(s, ctx);
  T.closeNow(s, ctx);                                        // обе в убытке
  T.market(s, ctx, { side: 1, qty: 10, stop: 79 });
  T.step(s, ctx); T.closeNow(s, ctx);
  const r = ids(s, ctx);
  assert.deepEqual([r.stops.good, r.stops.n, r.stops.of], [false, 1, 3]);
  near(r.risk.share, 0.05, 0.002);
  assert.equal(r.average.n, 1);
  assert.deepEqual([r.holding.good, r.holding.loss, r.holding.win], [false, 3.5, 1]);
  assert.equal(r.margin, undefined); assert.equal(r.one, undefined);
  near(r.hold.total, T.equityAt(s, 84) / s.initial - 1);
  assert.deepEqual(T.review(s, ctx).map((x) => x.good), T.review(s, ctx).map((x) => x.good).sort((a, b) => a - b), 'сначала ошибки');
  // докупка в прибыли по цене ниже последней, но выше средней — не докупка в убыток; сетка одной свечой — докупка
  const up = make([...flat(1), [120, 120, 120, 120], [115, 115, 115, 115]]);
  for (const qty of [10, 1, 10]) { T.market(up.s, up.ctx, { side: 1, qty }); T.step(up.s, up.ctx); }
  T.closeNow(up.s, up.ctx); assert.equal(ids(up.s, up.ctx).average, undefined);
  const grid = make([...flat(1), [100, 100, 80, 82]]);
  for (const price of [95, 90, 85]) T.place(grid.s, grid.ctx, { type: 'limit', side: 1, qty: 1, price });
  T.step(grid.s, grid.ctx); T.closeNow(grid.s, grid.ctx); assert.equal(ids(grid.s, grid.ctx).average.n, 2);
  // риск не дробится при закрытии частями; цена открылась за стопом — стоп всё равно был
  const cutUp = make(flat(3)); T.market(cutUp.s, cutUp.ctx, { side: 1, qty: 80, stop: 90 });
  T.closeNow(cutUp.s, cutUp.ctx, 0.5); T.closeNow(cutUp.s, cutUp.ctx, 0.5); T.closeNow(cutUp.s, cutUp.ctx);
  near(ids(cutUp.s, cutUp.ctx).risk.share, 0.08); assert.equal(ids(cutUp.s, cutUp.ctx).stops.of, 1);
  const gap = make([...flat(1), [80, 80, 80, 80], [80, 80, 80, 80]]);
  T.place(gap.s, gap.ctx, { type: 'limit', side: 1, qty: 1, price: 95, stop: 90 });
  T.step(gap.s, gap.ctx); T.step(gap.s, gap.ctx); T.closeNow(gap.s, gap.ctx); assert.ok(ids(gap.s, gap.ctx).stops.good);
  // стоп, поставленный на свече входа, считается; позже — нет
  for (const [wait, good] of [[0, true], [1, false]]) {
    const x = make(flat(3)); T.market(x.s, x.ctx, { side: 1, qty: 1 }); if (wait) T.step(x.s, x.ctx);
    T.setExits(x.s, x.ctx, x.s.positions[0].id, { stop: 90, take: null }); T.closeNow(x.s, x.ctx); assert.equal(ids(x.s, x.ctx).stops.good, good);
  }
  // закрытие частями — один вход, а не докупка
  const b = make(flat(3)); T.market(b.s, b.ctx, { side: 1, qty: 10, stop: 99.5 }); T.step(b.s, b.ctx);
  T.closeNow(b.s, b.ctx, 0.5); T.step(b.s, b.ctx); T.closeNow(b.s, b.ctx);
  const c = ids(b.s, b.ctx); assert.equal(c.average, undefined); assert.ok(c.stops.good);
});

test('стохастик с RSI: сигнал на выходе из зоны и только если RSI дошёл до своей, пока стохастик в ней', () => {
  const c = [...Array.from({ length: 30 }, (_, i) => 100 + (i % 2)), ...Array.from({ length: 12 }, (_, i) => 98 - 2 * i), ...Array.from({ length: 14 }, (_, i) => 78 + 3 * i), ...Array.from({ length: 8 }, (_, i) => 114 - 3 * i)];
  const k = make(c.map((v) => [v, v + 1, v - 1, v])).ctx.data;
  const p = { n: 14, r: 14, low: 30, high: 70 }, sig = T.strategySignals('stochrsi', k, p), s = T.stochastic(k, 14).k, r = T.rsi(k.close, 14);
  const at = sig.flatMap((v, i) => (v ? [[v, i]] : []));
  assert.deepEqual(at.map(([v]) => v), [1, -1]);
  const [[, buy], [, sell]] = at;
  assert.ok(s[buy - 1] < 20 && s[buy] >= 20 && Math.min(...r.slice(buy - 8, buy)) <= 30);
  assert.ok(s[sell - 1] > 80 && s[sell] <= 80 && Math.max(...r.slice(sell - 8, sell)) >= 70);
  assert.deepEqual(T.strategySignals('stochrsi', k, { ...p, low: 5, high: 95 }).filter((v) => v), [], 'RSI не дошёл — сигнала нет');
  assert.deepEqual(T.strategySignals('stochrsi', Object.fromEntries(Object.entries(k).map(([q, v]) => [q, v.slice(0, buy + 1)])), p), sig.slice(0, buy + 1), 'будущее не влияет');
});

test('бэктест: вход по открытию следующей свечи, выход по обратному сигналу, короткие — по выбору', () => {
  const p = [10, 10, 10, 12, 14, 13, 9, 8, 8];
  const rows = p.map((c, i) => [i ? p[i - 1] + 0.5 : c, c + 1, c - 1, c]);
  const { ctx } = make(rows);
  const params = { n: 2 };
  assert.deepEqual(T.strategySignals('donchian', { ...ctx.data, high: p, low: p }, params).slice(0, 7), [0, 0, 0, 1, 1, 0, -1]);
  const run = (short) => T.backtest({ ...ctx, data: { ...ctx.data, high: p.map((v) => v + 0.6), low: p.map((v) => v - 0.6) } }, { id: 'donchian', params, start: 0, end: 8, short });
  const long = run(false), both = run(true);
  assert.equal(long.trades[0].open, 12.5);
  assert.equal(long.trades[0].close, 9.5);
  assert.equal(long.positions.length, 0);
  assert.equal(both.positions[0].side, -1);
});

test('случайные действия: баланс равен начальному плюс результат сделок и начисления открытых позиций', () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let run = 0; run < 150; run++) {
    let c = 100;
    const rows = Array.from({ length: 60 }, () => { const o = c * (0.95 + rnd() * 0.1); c = o * (0.93 + rnd() * 0.14); return [o, Math.max(o, c) * (1 + rnd() * 0.05), Math.min(o, c) * (1 - rnd() * 0.05), c]; });
    const { s, ctx } = make(rows, { leverage: T.LEVERAGES[run % 4], fee: 0.0005, lot: 1 + (run % 3) * 4, rate: () => 0.2, dividends: [{ date: '2024-01-20', value: 4 }] });
    do {
      const p = T.priceNow(s, ctx), side = rnd() < 0.5 ? 1 : -1, away = (x) => p * (1 + x * rnd() * 0.1 + x * 0.001);
      const qty = ctx.lot * Math.ceil(rnd() * 20);
      if (rnd() < 0.3 && qty <= T.maxQty(s, ctx, side, p)) T.market(s, ctx, { side, qty, stop: away(-side), take: away(side), trail: rnd() < 0.3 ? 0.05 : null });
      if (rnd() < 0.3) T.place(s, ctx, rnd() < 0.5 ? { type: 'limit', side, qty, price: away(-side) } : { type: 'stop', side, qty, price: away(side) });
      if (rnd() < 0.05) T.reverse(s, ctx);
      const want = s.initial + s.trades.reduce((a, t) => a + t.pnl, 0) + s.positions.reduce((a, x) => a + x.extra - x.fee, 0);
      near(s.balance, want, 1e-4);
      assert.ok(s.positions.every((x) => x.side === s.positions[0].side && x.qty > 0));
    } while (T.step(s, ctx));
    assert.equal(s.equity.length, 60);
  }
});

test('свечи внутри дня: куски периода, склейка режимов, лот', async () => {
  const seen = [];
  const json = (columns, data) => ({ columns, data });
  const fetchImpl = async (url) => {
    const u = new URL(url), q = u.searchParams;
    let body;
    if (u.pathname.endsWith('/candles.json')) {
      seen.push([q.get('interval'), q.get('from'), q.get('till')]);
      body = { candles: json(['begin', 'open', 'high', 'low', 'close', 'volume'], [[`${q.get('from')} 10:00:00`, 1, 2, 1, 2, 5], [`${q.get('from')} 10:10:00`, null, 2, 1, 2, 5]]) };
    } else if (u.pathname.includes('/boards/')) body = { securities: json(['SECID', 'LOTSIZE', 'CURRENCYID', 'SHORTNAME'], [['AAA', 10, 'SUR', 'Имя']]) };
    else body = { boards: json(['secid', 'boardid', 'market', 'engine', 'is_primary', 'history_from', 'history_till', 'board_group_id'], [['AAA', 'TQBR', 'shares', 'stock', 1, '2020-01-01', '2026-01-01', 57]]) };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const x = await fetchIntraday('AAA', 10, '2024-01-01', '2024-01-10', { fetchImpl });
  assert.deepEqual(seen.sort(), [['10', '2024-01-01', '2024-01-04'], ['10', '2024-01-05', '2024-01-08'], ['10', '2024-01-09', '2024-01-10']]);
  assert.deepEqual(x.dates, ['2024-01-01 10:00', '2024-01-05 10:00', '2024-01-09 10:00']);
  assert.deepEqual(await fetchLot('AAA', { fetchImpl }), { market: 'shares', lot: 10, currency: 'SUR', name: 'Имя' });
});
