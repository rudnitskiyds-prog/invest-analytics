// Симулятор трейдинга #/simulator: индикаторы, учебный счёт с заявками и плечом, статистика и бэктест (web/CONTRACT.md).
// Чистые функции. data — свечи {dates, open, high, low, close, volume}; s — счёт (обычный объект, хранится в localStorage);
// ctx = {data, lot, fee, dividends: [{date, value}], rate(day) | null}. Счёт видит свечи только до s.i включительно.

export const FEE = 0.0005;         // комиссия, доля оборота, с каждой стороны
export const CASH = 1_000_000;
export const LEVERAGES = [1, 2, 3, 5];
export const STOP_OUT = 0.5;       // средства / залог, ниже — принудительное закрытие

/** from — первый день, который человек проживает сам; near — то же для 10-минутных свечей: ближе к событию, их помещается меньше. */
export const SCENARIOS = [
  { id: 'covid', name: 'Ковид', years: '2020', from: '2020-02-03', near: '2020-02-25', till: '2020-08-31', about: 'Обвал за месяц и быстрый возврат.' },
  { id: 'svo', name: 'Начало СВО', years: '2022', from: '2022-01-10', near: '2022-02-14', till: '2022-08-31', about: 'Обвал за день и месяц без торгов.' },
  { id: 'mobil', name: 'Мобилизация', years: '2022-2023', from: '2022-08-29', near: '2022-09-12', till: '2023-04-28', about: 'Второй удар и медленный рост.' },
  { id: 'rate', name: 'Высокая ставка', years: '2024-2025', from: '2024-05-13', near: '2024-12-02', till: '2025-03-31', about: 'Долгое сползание и резкий отскок.' },
  { id: 'growth', name: 'Рост 2023 года', years: '2023', from: '2023-02-01', near: '2023-04-03', till: '2023-10-31', about: 'Рынок растёт почти без пауз.' },
  { id: 'ruble', name: 'Валютный кризис', years: '2014-2015', from: '2014-10-20', near: '2014-12-01', till: '2015-05-29', about: 'Обвал рубля и ставка 17 %.' },
  { id: 'crisis08', name: 'Мировой кризис', years: '2008-2009', from: '2008-06-23', till: '2009-05-29', about: 'Падение на месяцы с ложными отскоками.' },
];

// ---------------------------------------------------------------- индикаторы (нет данных — NaN)

const mean = (x) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : NaN);
const windowed = (x, n, f) => x.map((_, i) => (i < n - 1 ? NaN : f(x.slice(i - n + 1, i + 1))));

export const sma = (x, n) => windowed(x, n, mean);

/** Экспоненциальная средняя; начальное значение — простая средняя первых n известных точек. */
export function ema(x, n, k = 2 / (n + 1)) {
  const out = x.map(() => NaN);
  const s = x.findIndex(Number.isFinite);
  if (s < 0 || x.length < s + n) return out;
  let v = mean(x.slice(s, s + n));
  out[s + n - 1] = v;
  for (let i = s + n; i < x.length; i++) out[i] = v += (x[i] - v) * k;
  return out;
}

/** RSI Уайлдера; цена не менялась — 50. */
export function rsi(x, n = 14) {
  const d = x.map((v, i) => (i ? v - x[i - 1] : NaN));
  const up = ema(d.map((v) => (Number.isNaN(v) ? v : Math.max(v, 0))), n, 1 / n);
  const down = ema(d.map((v) => (Number.isNaN(v) ? v : Math.max(-v, 0))), n, 1 / n);
  return up.map((u, i) => (Number.isNaN(u) ? NaN : u + down[i] === 0 ? 50 : (100 * u) / (u + down[i])));
}

/** Полосы Боллинджера: средняя n ± m стандартных отклонений (генеральных, как у автора). */
export function bands(x, n = 20, m = 2) {
  const mid = sma(x, n);
  const sd = windowed(x, n, (w) => { const a = mean(w); return Math.sqrt(mean(w.map((v) => (v - a) ** 2))); });
  return { mid, upper: mid.map((v, i) => v + m * sd[i]), lower: mid.map((v, i) => v - m * sd[i]) };
}

export function macd(x, fast = 12, slow = 26, n = 9) {
  const a = ema(x, fast), b = ema(x, slow);
  const line = a.map((v, i) => v - b[i]);
  return { line, signal: ema(line, n) };
}

/** Канал Дончиана: максимум и минимум n свечей вместе с текущей. */
export const donchian = (k, n = 20) => ({ upper: windowed(k.high, n, (w) => Math.max(...w)), lower: windowed(k.low, n, (w) => Math.min(...w)) });

/** Медленный стохастик n/3/3; размаха нет — 50. */
export function stochastic(k, n = 14, smooth = 3, d = 3) {
  const { upper, lower } = donchian(k, n);
  const raw = k.close.map((c, i) => (Number.isNaN(upper[i]) ? NaN : upper[i] === lower[i] ? 50 : (100 * (c - lower[i])) / (upper[i] - lower[i])));
  const main = sma(raw, smooth);
  return { k: main, d: sma(main, d) };
}

/** ATR Уайлдера. */
export function atr(k, n = 14) {
  return ema(k.close.map((_, i) => (i ? Math.max(k.high[i], k.close[i - 1]) - Math.min(k.low[i], k.close[i - 1]) : k.high[i] - k.low[i])), n, 1 / n);
}

/** Взвешенная средняя: веса 1…n, у последней свечи самый большой. */
export const wma = (x, n) => windowed(x, n, (w) => w.reduce((a, v, i) => a + v * (i + 1), 0) / ((n * (n + 1)) / 2));

/** Средняя Халла. */
export function hma(x, n) {
  const fast = wma(x, Math.floor(n / 2)), slow = wma(x, n);
  return wma(fast.map((v, i) => 2 * v - slow[i]), Math.floor(Math.sqrt(n)));
}

const typical = (k) => k.close.map((c, i) => (k.high[i] + k.low[i] + c) / 3);
const middle = (k) => k.high.map((v, i) => (v + k.low[i]) / 2);
const channel = (k, n) => { const { upper, lower } = donchian(k, n); return upper.map((v, i) => (v + lower[i]) / 2); };

/** VWAP; отсчёт заново: внутри дня — каждый день, на дневных свечах — каждый месяц, на недельных и месячных — каждый год. */
export function vwap(k) {
  const inside = k.dates[0].length > 10;
  const gap = Math.min(...k.dates.slice(1, 10).map((d, i) => Date.parse(d.slice(0, 10)) - Date.parse(k.dates[i].slice(0, 10)))) / 864e5;
  const len = inside ? 10 : gap < 5 ? 7 : 4, p = typical(k);
  let money = 0, qty = 0;
  return k.dates.map((d, i) => {
    if (!i || d.slice(0, len) !== k.dates[i - 1].slice(0, len)) money = qty = 0;
    money += p[i] * k.volume[i]; qty += k.volume[i];
    return qty ? money / qty : NaN;
  });
}

/** Parabolic SAR Уайлдера: шаг, прибавка, предел. */
export function sar(k, start = 0.02, inc = 0.02, max = 0.2) {
  const { high, low, close } = k, out = close.map(() => NaN);
  if (close.length < 2) return out;
  let up = close[1] > close[0], ep = up ? high[1] : low[1], af = start, v = up ? low[0] : high[0];
  for (let i = 1; i < close.length; i++) {
    let fresh = i === 1;
    v += af * (ep - v);
    if (up ? v > low[i] : v < high[i]) {
      v = up ? Math.max(high[i], ep) : Math.min(low[i], ep);
      up = !up; ep = up ? high[i] : low[i]; af = start; fresh = true;
    }
    if (!fresh && (up ? high[i] > ep : low[i] < ep)) { ep = up ? high[i] : low[i]; af = Math.min(af + inc, max); }
    const a = Math.max(0, i - 2);
    v = up ? Math.min(v, ...low.slice(a, i)) : Math.max(v, ...high.slice(a, i));
    out[i] = v;
  }
  return out;
}

/** Supertrend: {up, down} — линия под ценой при росте и над ценой при падении. */
export function supertrend(k, n = 10, m = 3) {
  const a = atr(k, n), mid = middle(k), up = a.map(() => NaN), down = a.map(() => NaN);
  let hi = NaN, lo = NaN, rising = false;
  for (let i = 0; i < a.length; i++) {
    if (Number.isNaN(a[i])) continue;
    const h = mid[i] + m * a[i], l = mid[i] - m * a[i], prev = k.close[i - 1];
    hi = !(h >= hi) || prev > hi ? h : hi;
    lo = !(l <= lo) || prev < lo ? l : lo;
    rising = rising ? k.close[i] >= lo : k.close[i] > hi;
    (rising ? up : down)[i] = rising ? lo : hi;
  }
  return { up, down };
}

/** ADX Уайлдера с линиями +DI и −DI. */
export function adx(k, n = 14) {
  const move = (f) => ema(k.close.map((_, i) => (i ? f(k.high[i] - k.high[i - 1], k.low[i - 1] - k.low[i], i) : NaN)), n, 1 / n);
  const range = move((u, d, i) => Math.max(k.high[i], k.close[i - 1]) - Math.min(k.low[i], k.close[i - 1]));
  const di = (x) => x.map((v, i) => (range[i] === 0 ? 0 : (100 * v) / range[i]));
  const plus = di(move((u, d) => (u > d && u > 0 ? u : 0))), minus = di(move((u, d) => (d > u && d > 0 ? d : 0)));
  return { adx: ema(plus.map((p, i) => (p + minus[i] === 0 ? 0 : (100 * Math.abs(p - minus[i])) / (p + minus[i]))), n, 1 / n), plus, minus };
}

export function cci(k, n = 20) {
  return windowed(typical(k), n, (w) => { const a = mean(w), d = mean(w.map((v) => Math.abs(v - a))); return d > 1e-12 * Math.abs(a) ? (w.at(-1) - a) / (0.015 * d) : 0; });
}

export function williams(k, n = 14) {
  const { upper, lower } = donchian(k, n);
  return k.close.map((c, i) => (upper[i] === lower[i] ? -50 : (100 * (c - upper[i])) / (upper[i] - lower[i])));
}

/** Накопление и распределение: объём прибавляется с весом от −1 (закрытие на минимуме свечи) до 1 (на максимуме). */
export function accumulation(k) {
  let s = 0;
  return k.close.map((c, i) => { const w = k.high[i] - k.low[i]; return (s += w > 0 ? ((2 * c - k.low[i] - k.high[i]) / w) * k.volume[i] : 0); });
}

/** Балансовый объём: с нуля от начала загруженной истории. */
export function obv(k) {
  let v = 0;
  return k.close.map((c, i) => (i ? (v += Math.sign(c - k.close[i - 1]) * k.volume[i]) : 0));
}

export function mfi(k, n = 14) {
  const p = typical(k), flow = p.map((v, i) => (i ? Math.sign(v - p[i - 1]) * v * k.volume[i] : NaN));
  return windowed(flow, n, (w) => {
    if (w.some(Number.isNaN)) return NaN;
    const up = sum(w, (v) => Math.max(v, 0)), all = sum(w, Math.abs);
    return all ? (100 * up) / all : 50;
  });
}

const before = (x, n, f) => x.map((v, i) => (i >= n ? f(v, x[i - n]) : NaN));

/** Индикаторы графика: params — [подпись, по умолчанию, от, до] (без границ — целое 1-500), rows(свечи, значения) — ряды для линий.
 *  Ряд знает только прошлое; сдвиг линий Ишимоку во времени делает график, уже после отсечения будущего. */
export const INDICATORS = {
  volume: { params: [], rows: (k) => [k.volume] },
  sma: { params: [['Период', 20]], rows: (k, [n]) => [sma(k.close, n)] },
  ema: { params: [['Период', 20]], rows: (k, [n]) => [ema(k.close, n)] },
  wma: { params: [['Период', 20]], rows: (k, [n]) => [wma(k.close, n)] },
  hma: { params: [['Период', 20, 2, 500]], rows: (k, [n]) => [hma(k.close, n)] },
  vwap: { params: [], rows: (k) => [vwap(k)] },
  bands: { params: [['Период', 20], ['Отклонений', 2, 0.1, 10]], rows: (k, [n, m]) => { const b = bands(k.close, n, m); return [b.mid, b.upper, b.lower]; } },
  keltner: { params: [['Период', 20], ['Множитель ATR', 2, 0.1, 10], ['Период ATR', 10]], rows: (k, [n, m, r]) => { const mid = ema(k.close, n), a = atr(k, r); return [mid, mid.map((v, i) => v + m * a[i]), mid.map((v, i) => v - m * a[i])]; } },
  donchian: { params: [['Период', 20]], rows: (k, [n]) => { const d = donchian(k, n); return [channel(k, n), d.upper, d.lower]; } },
  ichimoku: { params: [['Тенкан', 9], ['Киджун', 26], ['Сенкоу B', 52]], rows: (k, [a, b, c]) => { const t = channel(k, a), j = channel(k, b); return [t, j, t.map((v, i) => (v + j[i]) / 2), channel(k, c), k.close]; } },
  sar: { params: [['Шаг', 0.02, 0.001, 1], ['Прибавка', 0.02, 0.001, 1], ['Предел', 0.2, 0.001, 1]], rows: (k, p) => [sar(k, ...p)] },
  supertrend: { params: [['Период ATR', 10], ['Множитель', 3, 0.1, 20]], rows: (k, p) => { const s = supertrend(k, ...p); return [s.up, s.down]; } },
  rsi: { params: [['Период', 14]], rows: (k, [n]) => [rsi(k.close, n)] },
  macd: { params: [['Быстрая', 12], ['Медленная', 26], ['Сигнальная', 9]], rows: (k, [f, s, n]) => { const m = macd(k.close, f, s, n); return [m.line.map((v, i) => v - m.signal[i]), m.line, m.signal]; } },
  stoch: { params: [['Период', 14], ['Сглаживание %K', 3], ['Период %D', 3]], rows: (k, [n, a, b]) => { const s = stochastic(k, n, a, b); return [s.k, s.d]; } },
  adx: { params: [['Период', 14]], rows: (k, [n]) => { const a = adx(k, n); return [a.adx, a.plus, a.minus]; } },
  cci: { params: [['Период', 20]], rows: (k, [n]) => [cci(k, n)] },
  williams: { params: [['Период', 14]], rows: (k, [n]) => [williams(k, n)] },
  mfi: { params: [['Период', 14]], rows: (k, [n]) => [mfi(k, n)] },
  obv: { params: [], rows: (k) => [obv(k)] },
  ad: { params: [], rows: (k) => [accumulation(k)] },
  cho: { params: [['Быстрая', 3], ['Медленная', 10]], rows: (k, [f, s]) => { const a = accumulation(k), b = ema(a, s); return [ema(a, f).map((v, i) => v - b[i])]; } },
  momentum: { params: [['Период', 10]], rows: (k, [n]) => [before(k.close, n, (v, w) => v - w)] },
  roc: { params: [['Период', 9]], rows: (k, [n]) => [before(k.close, n, (v, w) => 100 * (v / w - 1))] },
  ao: { params: [['Быстрая', 5], ['Медленная', 34]], rows: (k, [f, s]) => { const m = middle(k), b = sma(m, s); return [sma(m, f).map((v, i) => v - b[i])]; } },
  atr: { params: [['Период', 14]], rows: (k, [n]) => [atr(k, n)] },
};

/** null, если настройки годятся, иначе текст, что исправить. */
export function paramsError(type, v) {
  const p = INDICATORS[type]?.params;
  if (!p || !Array.isArray(v) || v.length !== p.length) return 'Неверные настройки.';
  for (const [i, [name, , min, max]] of p.entries()) {
    const real = min < 1;
    if (!(v[i] >= (min ?? 1) && v[i] <= (max ?? 500) && (real || Number.isInteger(v[i])))) return `${name}: ${real ? 'число' : 'целое число'} от ${String(min ?? 1).replace('.', ',')} до ${max ?? 500}.`;
  }
  if (['macd', 'ao', 'cho'].includes(type) && v[0] >= v[1]) return 'Быстрая должна быть короче медленной.';
  return null;
}

// ---------------------------------------------------------------- счёт

const day = (d) => d.slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(day(b)) - Date.parse(day(a))) / 864e5);
const sum = (x, f) => x.reduce((a, v) => a + f(v), 0);

export function createAccount({ start, end, cash = CASH, leverage = 1 }) {
  return { start, end, i: start, far: start, initial: cash, balance: cash, leverage, positions: [], orders: [], trades: [], equity: [cash], dividends: 0, carry: 0, fees: 0, seq: 0 };
}

export const priceNow = (s, { data }) => data.close[s.i];
/** Средства при цене p: деньги и результат открытых позиций. */
export const equityAt = (s, p) => s.balance + sum(s.positions, (x) => x.side * x.qty * (p - x.price));
export const marginAt = (s, p) => (sum(s.positions, (x) => x.qty) * p) / s.leverage;
export const netQty = (s) => sum(s.positions, (x) => x.side * x.qty);
/** Человек уже что-то сделал: отматывать назад нельзя, иначе решение принято со знанием будущего. */
export const touched = (s) => s.seq > 0;

/** Сколько штук можно купить (side 1) или продать (−1) по цене p: сначала закрываются встречные позиции, остальное — под залог. */
export function maxQty(s, { fee, lot }, side, p) {
  const against = sum(s.positions.filter((x) => x.side !== side), (x) => x.qty);
  const same = sum(s.positions.filter((x) => x.side === side), (x) => x.qty);
  const free = equityAt(s, p) - against * p * fee - (same * p) / s.leverage;
  const fresh = Math.floor(free / (p * (1 / s.leverage + fee)) / lot + 1e-9) * lot;
  return against + Math.max(0, fresh);
}

function close(s, { fee }, pos, qty, p, why, out) {
  const part = qty / pos.qty;
  const outFee = qty * p * fee, inFee = pos.fee * part, gross = pos.side * qty * (p - pos.price);
  s.balance += gross - outFee;
  s.fees += outFee;
  const risk = pos.risk === null ? null : pos.risk * part;
  const extra = pos.extra * part;
  const pnl = gross - outFee - inFee + extra;
  const trade = { id: ++s.seq, pos: pos.id, stopped: pos.stopped, worse: pos.worse, share: pos.share, side: pos.side, qty, open: pos.price, close: p, from: pos.i, to: s.i, pnl, why, risk, r: risk ? pnl / risk : null };
  s.trades.push(trade);
  out.push({ kind: 'close', ...trade, gap: why === 'stop' && Math.abs(p / pos.stop - 1) > 1e-9 });
  if (part === 1) { s.positions.splice(s.positions.indexOf(pos), 1); return; }
  pos.qty -= qty;
  pos.fee -= inFee;
  pos.extra -= extra;
  pos.risk = pos.risk === null ? null : pos.risk - risk;
}

/** Исполнить: встречные позиции закрываются первыми (как на бирже), остаток открывает новую. */
function execute(s, ctx, o, p, out, intrabar = false) {
  let left = o.qty;
  for (const x of s.positions.filter((v) => v.side !== o.side)) {
    if (!left) break;
    const q = Math.min(left, x.qty);
    close(s, ctx, x, q, p, 'net', out);
    left -= q;
  }
  if (!left) return;
  if (left > maxQty(s, ctx, o.side, p)) { out.push({ kind: 'reject', side: o.side, qty: left }); return; }
  const fee = left * p * ctx.fee, funds = equityAt(s, p);
  // докупка в убыток: цена хуже средней цены уже открытой позиции
  const held = sum(s.positions, (x) => x.qty), worse = held > 0 && o.side * (p - sum(s.positions, (x) => x.qty * x.price) / held) < 0;
  s.balance -= fee;
  s.fees += fee;
  const stop = o.stopPct ? p * (1 - o.side * o.stopPct) : o.stop ?? null;
  const take = o.takePct ? p * (1 + o.side * o.takePct) : o.take ?? null;
  // риск — только если стоп по нужную сторону от цены входа (при разрыве цены заявка может открыться за ним)
  const loss = stop === null ? 0 : o.side * (p - stop);
  const pos = { id: ++s.seq, side: o.side, qty: left, price: p, stop, take, trail: o.trail ?? null, i: s.i, fee, extra: 0, risk: loss > 0 ? left * loss + fee + left * stop * ctx.fee : null, bar: intrabar ? s.i : null };
  // для разбора: был ли стоп, докупка ли это и какую долю средств ставили под стоп
  Object.assign(pos, { stopped: stop !== null, worse, share: pos.risk === null || !(funds > 0) ? null : pos.risk / funds });
  s.positions.push(pos);
  out.push({ kind: 'open', id: pos.id, side: pos.side, qty: pos.qty, price: p, pending: o.type === 'limit' || o.type === 'stop' });
}

/** Стоп и цель должны стоять по разные стороны от цены p. RangeError('stop' | 'take' | 'trail'). */
export function checkExits(side, p, { stop = null, take = null, trail = null }) {
  if (stop !== null && !(stop > 0 && side * (p - stop) > 0)) throw new RangeError('stop');
  if (take !== null && !(take > 0 && side * (take - p) > 0)) throw new RangeError('take');
  if (trail !== null && !(trail > 0 && trail < 1)) throw new RangeError('trail');
}

/** После шага назад торговать нельзя, пока не вернёшься: дальнейшие свечи уже видели. */
function checkSeen(s) {
  if (s.i < s.far) throw new RangeError('seen');
}

function checkQty(qty, lot) {
  if (!(qty > 0) || Math.abs(qty / lot - Math.round(qty / lot)) > 1e-6) throw new RangeError('qty');
}

/** Рыночная заявка по цене закрытия текущей свечи: {side, qty, stop, take, trail}. → события. */
export function market(s, ctx, o) {
  const p = priceNow(s, ctx), out = [];
  checkSeen(s);
  checkQty(o.qty, ctx.lot);
  checkExits(o.side, p, o);
  if (o.qty > maxQty(s, ctx, o.side, p)) throw new RangeError('margin');
  execute(s, ctx, { ...o, stop: o.stop ?? (o.trail ? p * (1 - o.side * o.trail) : null) }, p, out);
  return out;
}

/** Отложенная: {type: 'limit' | 'stop', side, qty, price, stop, take, trail}. Деньги проверяются при исполнении. */
export function place(s, ctx, o) {
  const p = priceNow(s, ctx);
  checkSeen(s);
  checkQty(o.qty, ctx.lot);
  const better = o.side * (p - o.price) > 0;      // лимит — выгоднее рынка, стоп-заявка — на пробой
  if (!(o.price > 0) || o.price === p || better !== (o.type === 'limit')) throw new RangeError(`price-${o.type}`);
  checkExits(o.side, o.price, o);
  const order = { ...o, id: ++s.seq, i: s.i, stop: o.stop ?? (o.trail ? o.price * (1 - o.side * o.trail) : null) };
  s.orders.push(order);
  return order;
}

/** Плечо меняет залог уже открытых позиций: RangeError('margin'), если средств на него не хватит. */
export function setLeverage(s, ctx, leverage) {
  const p = priceNow(s, ctx);
  if (equityAt(s, p) < marginAt({ ...s, leverage }, p)) throw new RangeError('margin');
  s.leverage = leverage;
}

export const cancel = (s, id) => { s.orders = s.orders.filter((o) => o.id !== id); };

/** Стоп и цель открытой позиции. */
export function setExits(s, ctx, id, { stop, take }) {
  const pos = s.positions.find((x) => x.id === id);
  checkExits(pos.side, priceNow(s, ctx), { stop, take });
  if (stop === null) pos.trail = null;
  if (stop !== null && pos.i === s.i) pos.stopped = true;      // стоп поставлен на той же свече, что и вход
  Object.assign(pos, { stop, take });
}

/** Закрыть долю позиций (id — одну) по текущей цене; доля округляется вниз до лота. → события. */
export function closeNow(s, ctx, { id = null, share = 1 } = {}) {
  const out = [];
  for (const x of s.positions.filter((v) => id === null || v.id === id)) {
    const qty = share === 1 ? x.qty : Math.floor((x.qty * share) / ctx.lot + 1e-9) * ctx.lot;
    if (qty > 0) close(s, ctx, x, qty, priceNow(s, ctx), 'manual', out);
  }
  return out;
}

/** Перенести стопы прибыльных позиций на цену входа. → сколько перенесено. */
export function breakeven(s, ctx) {
  const p = priceNow(s, ctx);
  const x = s.positions.filter((v) => v.side * (p - v.price) > 0 && !(v.stop !== null && v.side * (v.stop - v.price) >= 0));
  for (const v of x) v.stop = v.price;
  return x.length;
}

/** Закрыть всё и открыть столько же в обратную сторону (сколько хватит залога). */
export function reverse(s, ctx) {
  const net = netQty(s), side = -Math.sign(net);
  const out = closeNow(s, ctx);
  const p = priceNow(s, ctx);
  const qty = side ? Math.min(Math.abs(net), maxQty(s, ctx, side, p)) : 0;
  if (qty > 0) execute(s, ctx, { side, qty }, p, out);
  return out;
}

/** Объём, при котором стоп вместе с комиссиями стоит pct средств. → {qty, capped: не хватило залога}. */
export function qtyForRisk(s, ctx, side, p, stop, pct) {
  checkExits(side, p, { stop });
  const want = Math.floor((equityAt(s, priceNow(s, ctx)) * pct) / (Math.abs(p - stop) + ctx.fee * (p + stop)) / ctx.lot + 1e-9) * ctx.lot;
  const max = maxQty(s, ctx, side, p);
  return { qty: Math.min(want, max), capped: want > max };
}

/** Цена, при которой средства падают до STOP_OUT залога, на пути dir от from до to; нет — null. */
function stopOutPrice(s, dir, from, to) {
  if (!s.positions.length) return null;
  const a = s.balance - sum(s.positions, (x) => x.side * x.qty * x.price);
  const b = netQty(s) - (STOP_OUT * sum(s.positions, (x) => x.qty)) / s.leverage;
  if (a + b * to >= 0) return null;
  if (b * dir >= 0) return from;                 // порог был перейдён раньше этого отрезка
  const p = -a / b;
  return Number.isFinite(from) && dir * (from - p) > 0 ? from : p;
}

/**
 * Цена идёт в сторону dir (−1 вниз, 1 вверх) от from до to: исполнить всё, что задето, в порядке встречи.
 * at — цена исполнения при открытии свечи (разрыв): хуже или лучше уровня, как на бирже.
 */
function travel(s, ctx, dir, from, to, out, at = null) {
  const hit = (level) => level !== null && dir * (to - level) >= 0;
  for (;;) {
    let best = null;
    const offer = (level, run) => {
      const l = Number.isFinite(from) && dir * (from - level) > 0 ? from : level;
      if (!best || dir * (best.level - l) > 0) best = { level: l, run };
    };
    const so = stopOutPrice(s, dir, from, to);
    if (so !== null) offer(so, (p) => { for (const x of [...s.positions]) close(s, ctx, x, x.qty, p, 'margin', out); });
    for (const x of s.positions) {
      if (x.side !== dir && hit(x.stop)) offer(x.stop, (p) => close(s, ctx, x, x.qty, p, x.trail ? 'trail' : 'stop', out));
      // цель позиции, открытой внутри этой же свечи, не засчитываем: порядок цен внутри свечи неизвестен
      if (x.side === dir && x.bar !== s.i && hit(x.take)) offer(x.take, (p) => close(s, ctx, x, x.qty, p, 'take', out));
    }
    for (const o of s.orders) {
      if (o.type !== 'open' && (o.type === 'limit' ? o.side !== dir : o.side === dir) && hit(o.price)) {
        offer(o.price, (p) => { cancel(s, o.id); execute(s, ctx, o, p, out, at === null); });
      }
    }
    if (!best) return;
    best.run(at ?? best.level);
  }
}

/** Заявка бэктеста: по открытию закрыть встречное и, если есть share, войти на эту долю средств. */
function atOpen(s, ctx, o, p, out) {
  for (const x of s.positions.filter((v) => v.side !== o.side)) close(s, ctx, x, x.qty, p, 'signal', out);
  if (!o.share || s.positions.length) return;
  const qty = Math.min(maxQty(s, ctx, o.side, p), Math.floor((equityAt(s, p) * o.share) / p / ctx.lot + 1e-9) * ctx.lot);
  if (qty > 0) execute(s, ctx, { ...o, qty }, p, out);
}

/**
 * Прожить следующую свечу. Порядок: плата за заём и дивиденды, открытие (разрыв), затем путь внутри свечи —
 * сначала против позиции, потом в её пользу. → {events, gapDays: дней от прошлых торгов до первого дня этой свечи} или null, если история кончилась.
 */
export function step(s, ctx) {
  if (s.i >= s.end) return null;
  const { data } = ctx, out = [];
  const prev = s.i, i = ++s.i;
  s.far = Math.max(s.far, i);
  const a = day(data.dates[prev]), b = day(data.dates[i]), nights = daysBetween(a, b);
  if (nights && s.positions.length) {
    const p = data.close[prev];
    const value = (side) => sum(s.positions.filter((x) => x.side === side), (x) => x.qty) * p;
    // все позиции в одну сторону: у покупок в долг взято лишь то, что сверх средств, у коротких — всё
    const total = value(1) + value(-1), loan = Math.max(0, value(1) - equityAt(s, p)) + value(-1);
    const cost = ctx.rate && loan > 0 ? (loan * ctx.rate(a) * nights) / 365 : 0;
    const perShare = sum(ctx.dividends.filter((d) => d.date > a && d.date <= b), (d) => d.value);
    const paid = perShare * netQty(s);
    for (const x of s.positions) x.extra += x.side * x.qty * perShare - (cost * x.qty * p) / total;
    s.balance += paid - cost;
    s.carry += cost;
    s.dividends += paid;
    if (paid) out.push({ kind: 'dividend', amount: paid });
  }
  const [o, h, l, c] = [data.open[i], data.high[i], data.low[i], data.close[i]];
  for (const x of s.orders.filter((v) => v.type === 'open')) { cancel(s, x.id); atOpen(s, ctx, x, o, out); }
  travel(s, ctx, -1, Infinity, o, out, o);
  travel(s, ctx, 1, -Infinity, o, out, o);
  const down = netQty(s) >= 0;
  let at = o;
  for (const to of down ? [l, h, c] : [h, l, c]) {
    if (to !== at) travel(s, ctx, Math.sign(to - at), at, to, out);
    at = to;
  }
  // вошли внутри свечи, и стоп в её размахе: порядок неизвестен, считаем худшее
  for (const x of s.positions.filter((v) => v.bar === i && v.stop >= l && v.stop <= h)) close(s, ctx, x, x.qty, x.stop, x.trail ? 'trail' : 'stop', out);
  for (const x of s.positions) if (x.trail) x.stop = x.side > 0 ? Math.max(x.stop ?? 0, c * (1 - x.trail)) : Math.min(x.stop ?? Infinity, c * (1 + x.trail));
  s.equity.push(equityAt(s, c));
  return { events: out, gapDays: daysBetween(a, data.from?.[i] ?? b) };
}

/** Шаг назад: только пока сделок и заявок не было. */
export function back(s) {
  if (s.i <= s.start || touched(s)) return false;
  s.i--;
  s.equity.pop();
  return true;
}

/** Купил на все деньги в начале и держал: средства сейчас. */
export function holdEquity(s, { data, lot, fee, dividends }) {
  const p = data.close[s.start];
  const qty = Math.floor(s.initial / (p * (1 + fee)) / lot + 1e-9) * lot;
  const [a, b] = [day(data.dates[s.start]), day(data.dates[s.i])];
  return s.initial - qty * p * (1 + fee) + qty * (data.close[s.i] + sum(dividends.filter((d) => d.date > a && d.date <= b), (d) => d.value));
}

function longest(x, test) {
  let best = 0, n = 0;
  for (const v of x) best = Math.max(best, (n = test(v) ? n + 1 : 0));
  return best;
}

export function drawdown(equity) {
  let top = -Infinity, worst = 0;
  for (const v of equity) { top = Math.max(top, v); worst = Math.min(worst, v / top - 1); }
  return worst;
}

/** Статистика закрытых сделок и счёта. Нечего считать — null; убытков не было — profitFactor и payoff null. */
export function stats(s, ctx) {
  const equity = equityAt(s, priceNow(s, ctx));
  const pnl = s.trades.map((t) => t.pnl);
  const win = pnl.filter((v) => v > 0), loss = pnl.filter((v) => v < 0), r = s.trades.map((t) => t.r).filter((v) => v !== null);
  const or = (x, f) => (x.length ? f(x) : null);
  return { equity, gain: equity - s.initial, total: equity / s.initial - 1, hold: holdEquity(s, ctx) / s.initial - 1, drawdown: drawdown([...s.equity, equity]),
    n: pnl.length, winRate: or(pnl, () => win.length / pnl.length), profitFactor: or(loss, () => sum(win, (v) => v) / -sum(loss, (v) => v)),
    payoff: win.length && loss.length ? mean(win) / -mean(loss) : null, expectancy: or(pnl, mean), avgR: or(r, mean), nR: r.length,
    best: or(pnl, (x) => Math.max(...x)), worst: or(pnl, (x) => Math.min(...x)), winStreak: longest(pnl, (v) => v > 0), lossStreak: longest(pnl, (v) => v < 0),
    bars: or(s.trades, (x) => mean(x.map((t) => t.to - t.from))), dividends: s.dividends, carry: s.carry, fees: s.fees };
}

/**
 * Разбор прошлой игры: только факты → [{id, good, …числа}], сначала ошибки. Закрытых сделок нет — [].
 * По входам (закрытие частями — одна сделка): margin — принудительно закрытые; stops — открытые без стопа; risk — самая большая доля средств под стопом;
 * average — докупки по цене хуже средней цены позиции; holding — сколько свечей держали убыток и прибыль; one — доля худшей сделки в убытках.
 * По всему счёту: costs — комиссии и заём и их доля в результате до расходов; hold — итог против «купил и держал».
 */
export function review(s, ctx) {
  const out = [], deals = new Map();
  if (!s.trades.length) return out;
  for (const t of s.trades) {
    const d = deals.get(t.pos) ?? { ...t, pnl: 0, forced: false };
    deals.set(t.pos, { ...d, pnl: d.pnl + t.pnl, to: t.to, forced: d.forced || t.why === 'margin' });
  }
  const all = [...deals.values()], x = stats(s, ctx), win = all.filter((v) => v.pnl > 0), loss = all.filter((v) => v.pnl < 0), lost = -sum(loss, (v) => v.pnl);
  const forced = all.filter((v) => v.forced), bare = all.filter((v) => !v.stopped), risk = Math.max(0, ...all.map((v) => v.share ?? 0));
  if (forced.length) out.push({ id: 'margin', good: false, n: forced.length, pnl: sum(forced, (v) => v.pnl) });
  out.push({ id: 'stops', good: !bare.length, n: bare.length, of: all.length, pnl: sum(bare, (v) => v.pnl) });
  if (risk > 0.0205) out.push({ id: 'risk', good: false, share: risk });
  const added = all.filter((v) => v.worse).length + s.positions.filter((v) => v.worse && !deals.has(v.id)).length;
  if (added) out.push({ id: 'average', good: false, n: added });
  if (win.length && loss.length) {
    const bars = (y) => mean(y.map((v) => v.to - v.from)), a = bars(loss), b = bars(win);
    if (a > 1.5 * b || b > 1.5 * a) out.push({ id: 'holding', good: b > a, loss: a, win: b });
  }
  const worst = Math.min(...all.map((v) => v.pnl));
  if (loss.length >= 3 && -worst > 0.5 * lost) out.push({ id: 'one', good: false, share: -worst / lost, pnl: worst });
  const costs = s.fees + s.carry, before = x.gain + costs;
  if (before <= 0 ? costs > 0.01 * s.initial : costs > 0.1 * before) out.push({ id: 'costs', good: false, fees: s.fees, carry: s.carry, share: before > 0 ? costs / before : null });
  out.push({ id: 'hold', good: x.total >= x.hold, total: x.total, hold: x.hold, drawdown: x.drawdown });
  return out.sort((a, b) => a.good - b.good);
}

// ---------------------------------------------------------------- бэктест

/** Готовые стратегии: params — [ключ, подпись, обычное значение, минимум, максимум]. */
export const STRATEGIES = {
  ma: { name: 'Пересечение средних', about: 'Покупка, когда быстрая средняя пересекает медленную снизу вверх. Продажа, когда сверху вниз.', params: [['fast', 'Быстрая средняя', 20, 2, 200], ['slow', 'Медленная средняя', 50, 3, 400]] },
  rsi: { name: 'Разворот по RSI', about: 'Покупка, когда RSI выходит из перепроданности вверх. Продажа, когда уходит из перекупленности вниз.', params: [['n', 'Период RSI', 14, 2, 100], ['low', 'Перепроданность', 30, 5, 50], ['high', 'Перекупленность', 70, 50, 95]] },
  donchian: { name: 'Пробой канала Дончиана', about: 'Покупка, когда цена закрылась выше максимума прошлых свечей. Продажа, когда ниже минимума.', params: [['n', 'Период канала', 20, 2, 200]] },
  macd: { name: 'MACD и сигнальная линия', about: 'Покупка, когда MACD пересекает сигнальную линию снизу вверх. Продажа, когда сверху вниз.', params: [['fast', 'Быстрая EMA', 12, 2, 100], ['slow', 'Медленная EMA', 26, 3, 200], ['n', 'Сигнальная EMA', 9, 2, 100]] },
  bands: { name: 'Возврат в полосы Боллинджера', about: 'Покупка, когда цена вернулась внутрь снизу. Продажа, когда вернулась внутрь сверху.', params: [['n', 'Период', 20, 5, 200], ['m', 'Отклонений', 2, 1, 4]] },
  stoch: { name: 'Стохастик', about: 'Покупка, когда %K пересекает %D вверх ниже 20. Продажа, когда вниз выше 80.', params: [['n', 'Период', 14, 3, 100]] },
  stochrsi: { name: 'Стохастик с подтверждением RSI', about: 'Стохастик ушёл ниже 20, и, пока он там, RSI тоже дошёл до перепроданности. Покупка, когда стохастик вернулся выше 20. Продажа зеркально: выше 80 и перекупленность.',
    params: [['n', 'Период стохастика', 14, 3, 100], ['r', 'Период RSI', 17, 2, 100], ['low', 'Перепроданность RSI', 30, 5, 50], ['high', 'Перекупленность RSI', 70, 50, 95]] },
};

/** Сигнал на закрытии каждой свечи: 1 покупать, −1 продавать, 0 ничего. */
export function strategySignals(id, k, p) {
  const c = k.close;
  const crossing = (a, b, okUp = () => true, okDown = () => true) => c.map((_, i) => {
    if (!i) return 0;
    const was = a[i - 1] - b[i - 1], now = a[i] - b[i];
    return was <= 0 && now > 0 && okUp(i) ? 1 : was >= 0 && now < 0 && okDown(i) ? -1 : 0;
  });
  if (id === 'ma') return crossing(sma(c, p.fast), sma(c, p.slow));
  if (id === 'macd') { const m = macd(c, p.fast, p.slow, p.n); return crossing(m.line, m.signal); }
  if (id === 'stoch') { const s = stochastic(k, p.n); return crossing(s.k, s.d, (i) => s.d[i] < 20, (i) => s.d[i] > 80); }
  if (id === 'stochrsi') {
    const s = stochastic(k, p.n).k, r = rsi(c, p.r);
    let low = false, high = false;      // RSI дошёл до своей зоны, пока стохастик в своей
    return s.map((v, i) => {
      const out = v >= 20 && low ? 1 : v <= 80 && high ? -1 : 0;
      low = v < 20 && (low || r[i] <= p.low);
      high = v > 80 && (high || r[i] >= p.high);
      return out;
    });
  }
  if (id === 'rsi') { const r = rsi(c, p.n); return r.map((v, i) => (r[i - 1] < p.low && v >= p.low ? 1 : r[i - 1] > p.high && v <= p.high ? -1 : 0)); }
  if (id === 'bands') { const b = bands(c, p.n, p.m); return c.map((v, i) => (c[i - 1] < b.lower[i - 1] && v >= b.lower[i] ? 1 : c[i - 1] > b.upper[i - 1] && v <= b.upper[i] ? -1 : 0)); }
  if (id === 'donchian') { const d = donchian(k, p.n); return c.map((v, i) => (v > d.upper[i - 1] ? 1 : v < d.lower[i - 1] ? -1 : 0)); }
  throw new RangeError('strategy');
}

/** Прогон стратегии: сигнал по закрытию свечи, сделка по открытию следующей, без плеча. → счёт. */
export function backtest(ctx, { id, params, start, end, share = 1, short = false, stopPct = null, takePct = null }) {
  const sig = strategySignals(id, ctx.data, params);
  const s = createAccount({ start, end });
  do {
    const side = sig[s.i];
    if (side) s.orders = [{ type: 'open', id: ++s.seq, side, share: side > 0 || short ? share : 0, stopPct, takePct }];
  } while (step(s, ctx));
  return s;
}
