/**
 * Симулятор инвестиций: один портфель на истории в разных сценариях (контракт — web/CONTRACT.md, «Симулятор»).
 * Чистые функции поверх runBacktest: всё, с чем сравнивается портфель (индекс, безрисковая ставка),
 * проходит через тот же движок с теми же датами и пополнениями.
 */
import { runBacktest, contribFlows, xirr } from './backtest.js';
import { CBR_FILES, alignFrame, commonEnd, resample, sliceFrame } from './data.js';
import { cagr, maxDrawdownInfo } from './metrics.js';

const BENCH = '~bench', CASH = '~cash';   // служебные столбцы фрейма: тикеры с «~» не бывают
const DAY = 86400000;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/**
 * Рыночные кризисы. start — максимум индекса MCFTR перед падением, end — его минимум (дневные закрытия ISS,
 * проверено 27.12.2026); у 2014 г. — окно вокруг обвала рубля: акции почти не упали, главный удар пришёлся на ОФЗ.
 */
export const SCENARIOS = [
  { id: '2008', name: 'Мировой финансовый кризис', start: '2008-05-19', end: '2008-10-24' },
  { id: '2011', name: 'Долговой кризис в Европе', start: '2011-04-06', end: '2011-10-05' },
  { id: '2014', name: 'Обвал рубля, ключевая ставка 17 %', start: '2014-06-30', end: '2015-01-30' },
  { id: '2020', name: 'Пандемия и обвал нефти', start: '2020-01-20', end: '2020-03-18' },
  { id: '2022', name: 'Геополитика, санкции, остановка торгов', start: '2021-10-20', end: '2022-09-26' },
  { id: '2024', name: 'Рост ключевой ставки до 21 %', start: '2024-05-17', end: '2024-12-17' },
  { id: '2025', name: 'Снижение рынка 2025-2026 годов', start: '2025-02-25', end: '2026-07-17' },
];

/** Дата + n календарных месяцев; день ограничен концом месяца. */
export function addMonths(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

/**
 * Рубль под безрисковую ставку: I_t = I_{t−1}·(1 + y_{t−1})^(дней/365), y — последняя публикация ≤ начала шага
 * (rate — ряд risk_free, эффективная доходность в долях). До первой публикации — первое известное значение.
 */
export function cashSeries(rate, dates) {
  const values = [100];
  let j = 0;
  for (let i = 1; i < dates.length; i++) {
    while (j + 1 < rate.dates.length && rate.dates[j + 1] <= dates[i - 1]) j++;
    values.push(values[i - 1] * (1 + rate.values[j]) ** (daysBetween(dates[i - 1], dates[i]) / 365));
  }
  return { dates: dates.slice(), values };
}

/**
 * Общий фрейм расчёта. series — ряды полной доходности {ключ: Series}, bench и rate — необязательны,
 * fee — расходы портфеля в год (доля): уменьшают только его активы, не индекс и не ставку. Даты — дни торгов
 * биржевых рядов (как _calendar в core/analytics/portfolios.py); если есть только ряды ЦБ — их даты.
 * benchKey — ключ каталога, чей ряд передан в bench.
 * -> {frame, limitedBy: ключ с самой поздней первой датой, endsBy: ключ, оборвавший ряд раньше остальных, | null}
 */
export function prepareFrame({ series, bench = null, benchKey = null, rate = null, fee = 0 }) {
  const all = { ...series, ...(bench ? { [BENCH]: bench } : {}) };
  const cut = commonEnd(all);
  let frame = sliceFrame(alignFrame(all), null, cut.end);
  // только дни торгов: курс золота ЦБ менялся и при закрытой бирже (март 2022) — сделок по нему быть не могло
  const traded = Object.keys(all).filter((k) => !CBR_FILES[k === BENCH ? benchKey : k]);
  if (traded.length) {
    const open = new Set(traded.flatMap((k) => all[k].dates)), keep = frame.dates.map((d) => open.has(d));
    frame = { dates: frame.dates.filter((_, i) => keep[i]),
      cols: Object.fromEntries(Object.entries(frame.cols).map(([k, v]) => [k, v.filter((_, i) => keep[i])])) };
  }
  if (frame.dates.length < 2) throw new Error('У выбранных активов нет общего периода истории');
  if (fee > 0) {
    const k = frame.dates.map((d) => (1 - fee) ** (daysBetween(frame.dates[0], d) / 365));
    for (const key of Object.keys(series)) frame.cols[key] = frame.cols[key].map((v, i) => v * k[i]);
  }
  if (rate) frame.cols[CASH] = cashSeries(rate, frame.dates).values;
  const limitedBy = Object.keys(all).reduce((a, k) => (all[k].dates[0] > all[a].dates[0] ? k : a));
  return { frame, limitedBy, endsBy: cut.cut ? cut.key : null };
}

const has = (frame, key) => key in frame.cols;
const last = (s) => s.values[s.values.length - 1];

/** Один и тот же план вложений для портфеля, индекса и безрисковой ставки: {portfolio, bench, cash} (нет ряда — null). */
function runAll(frame, { weights, initial, contribution = 0, rebalance = 'A', start = null, end = null }) {
  const run = (w) => runBacktest(frame, { weights: w, initial, contribution, rebalance, start, end });
  return { portfolio: run(weights), bench: has(frame, BENCH) ? run({ [BENCH]: 1 }) : null,
    cash: has(frame, CASH) ? run({ [CASH]: 1 }) : null };
}

/** Доходность вложенных денег в год: без пополнений — CAGR, с ними — xirr. Срок меньше года не пересчитывается — null. */
export function annualReturn(run) {
  const { dates } = run.equity;
  if (daysBetween(dates[0], dates[dates.length - 1]) < 365) return null;
  const v = last(run.invested) > run.invested.values[0] ? xirr(contribFlows(run)) : cagr(run.equity);
  return Number.isFinite(v) ? v : null;
}

/**
 * Те же деньги на годовых вкладах. Каждый взнос открывает свой вклад на 12 месяцев по средней ставке месяца открытия (rate),
 * проценты простые, в конце срока сумма с процентами кладётся заново по новой ставке. Дальше последней публикации — последняя ставка.
 * Без налога и лимита страхования. -> Series по датам run.equity или null, если вложили раньше первой ставки.
 */
export function depositEquity(rate, run) {
  const { dates, values: invested } = run.invested;
  if (dates[0] < rate.dates[0]) return null;
  const values = dates.map(() => 0);
  const rateOn = (d) => { let v = rate.values[0]; for (let i = 0; i < rate.dates.length && rate.dates[i] <= d; i++) v = rate.values[i]; return v; };
  invested.forEach((v, i) => {
    let sum = i ? v - invested[i - 1] : v;
    if (!(sum > 0)) return;
    let n = 0, open = dates[i], end = addMonths(dates[i], 12), r = rateOn(open);
    for (let j = i; j < dates.length; j++) {
      while (dates[j] >= end) { sum *= 1 + r * daysBetween(open, end) / 365; open = end; n++; end = addMonths(dates[i], 12 * (n + 1)); r = rateOn(open); }
      values[j] += sum * (1 + r * daysBetween(open, dates[j]) / 365);
    }
  });
  return { dates: dates.slice(), values };
}

/**
 * Что стало бы с деньгами за [start, end].
 * cfg: {weights, initial, contribution?, rebalance?, start?, end?}
 * depositRate — ряд ставок по вкладам или null.
 * -> {runs: {portfolio, bench, cash}, deposit: Series | null, final, invested, gain, annual, drawdown (maxDrawdownInfo по twr), benchFinal, cashFinal}
 */
export function simulate(frame, cfg, depositRate = null) {
  const runs = runAll(frame, cfg);
  const final = last(runs.portfolio.equity), invested = last(runs.portfolio.invested);
  return { runs, deposit: depositRate && depositEquity(depositRate, runs.portfolio), final, invested, gain: final - invested, annual: annualReturn(runs.portfolio),
    drawdown: maxDrawdownInfo(runs.portfolio.twr),
    benchFinal: runs.bench && last(runs.bench.equity), cashFinal: runs.cash && last(runs.cash.equity) };
}

/** Худшая точка относительно суммы вложения внутри окна кризиса и первая дата возврата к этой сумме. */
function shock({ dates, values }, end) {
  let t = 0;
  for (let i = 1; i < dates.length && dates[i] <= end; i++) if (values[i] < values[t]) t = i;
  const depth = values[t] / values[0] - 1;
  const r = depth < 0 ? values.findIndex((v, i) => i > t && v >= values[0]) : 0;
  return { depth, trough: dates[t], recovery: r < 0 ? null : dates[r], days: r < 0 ? null : daysBetween(dates[0], dates[r]) };
}

/**
 * Проверка кризисами: вся сумма вложена накануне падения (в start), без пополнений.
 * -> [{...сценарий, ok, portfolio: {depth, trough, recovery, days}, bench, last}] ; ok = false — истории не хватает.
 */
export function stressTests(frame, { weights, initial, rebalance = 'A' }, scenarios = SCENARIOS) {
  const { dates } = frame;
  // дневной ряд: допуск на праздники, месячный (демо): на шаг ряда
  const gap = daysBetween(dates[0], dates[dates.length - 1]) / (dates.length - 1) > 20 ? 31 : 10;
  return scenarios.map((s) => {
    const from = dates.find((d) => d >= s.start);
    // первая дата должна быть около начала сценария: иначе актив появился уже после падения
    if (!from || daysBetween(s.start, from) > gap || dates[dates.length - 1] < s.end) return { ...s, ok: false };
    const { portfolio, bench } = runAll(frame, { weights, initial, rebalance, start: s.start });
    return { ...s, ok: true, portfolio: shock(portfolio.equity, s.end), bench: bench && shock(bench.equity, s.end),
      last: dates[dates.length - 1] };
  });
}

/** Месячные цены без последнего незаконченного месяца. */
function fullMonths(frame) {
  const m = resample(frame, 'M');
  const end = frame.dates[frame.dates.length - 1];
  return daysBetween(end, m.dates[m.dates.length - 1]) > 3 ? sliceFrame(m, null, m.dates[m.dates.length - 2]) : m;
}

/**
 * Цена момента входа: тот же план на years лет с каждого возможного месяца истории (месячные цены).
 * -> {rows: [{start, end, final, invested, cash}] по дате, worst, median, best (строки + annual), lossShare, beatCashShare}
 *    или null, если полных окон меньше 12. Окна пересекаются: доли описывают прошлое, это не вероятности.
 */
export function rollingStarts(frame, { weights, initial, contribution = 0, rebalance = 'A' }, years) {
  const m = fullMonths(frame);
  const n = years * 12;
  if (m.dates.length - n < 12) return null;
  const cfg = { weights, initial, contribution, rebalance };
  const rows = [];
  for (let i = 0; i + n < m.dates.length; i++) {
    const { portfolio, cash } = runAll(m, { ...cfg, start: m.dates[i], end: m.dates[i + n] });
    rows.push({ start: m.dates[i], end: m.dates[i + n], final: last(portfolio.equity), invested: last(portfolio.invested),
      cash: cash && last(cash.equity) });
  }
  const byFinal = rows.slice().sort((a, b) => a.final - b.final);
  const pick = (r) => ({ ...r, annual: annualReturn(runAll(m, { ...cfg, start: r.start, end: r.end }).portfolio) });
  const share = (f) => rows.filter(f).length / rows.length;
  return { rows, worst: pick(byFinal[0]), median: pick(byFinal[Math.floor((rows.length - 1) / 2)]), best: pick(byFinal[rows.length - 1]),
    lossShare: share((r) => r.final < r.invested),
    beatCashShare: rows[0].cash === null ? null : share((r) => r.final > r.cash) };
}

/**
 * Продажа в панике: просадка от максимума ≥ drop → на следующую дату ряда всё переводится под безрисковую ставку,
 * через months месяцев — обратно (максимум отсчитывается заново). Решение принимается по уже известной цене.
 */
function panic(p, c, dates, drop, months) {
  const values = [p[0]], exits = [];
  let inMarket = true, peak = p[0], sell = false, back = null;
  for (let i = 1; i < dates.length; i++) {
    const src = inMarket ? p : c;
    values.push(values[i - 1] * src[i] / src[i - 1]);
    if (inMarket) {
      if (sell) {
        inMarket = false; sell = false; back = addMonths(dates[i], months);
        exits.push({ out: dates[i], in: null });
      } else {
        peak = Math.max(peak, p[i]);
        sell = p[i] / peak - 1 <= -drop;
      }
    } else if (dates[i] >= back) {
      inMarket = true; peak = p[i];
      exits[exits.length - 1].in = dates[i];
    }
  }
  return { values, exits };
}

/** Вход частями: n равных долей раз в месяц, первая — сразу; ждущие деньги лежат под безрисковую ставку. */
function gradual(p, c, dates, n) {
  const buys = Array.from({ length: n }, (_, k) => dates.findIndex((d) => d >= addMonths(dates[0], k)));
  return dates.map((_, i) => p[0] / n * buys.reduce((s, b) => s + (b < 0 || b > i ? c[i] / c[0] : c[b] / c[0] * p[i] / p[b]), 0));
}

/**
 * Одинаковый портфель, разное поведение инвестора. Считается для начальной суммы, без пополнений.
 * opts: {drop — просадка для продажи (доля), months — пауза до возврата, parts — число частей}
 * -> {dates, hold, panic, gradual, cash: number[]; exits: [{out, in|null}]} ; без безрисковой ставки — null.
 */
export function behaviours(frame, cfg, { drop = 0.2, months = 12, parts = 12 } = {}) {
  const { portfolio, cash } = runAll(frame, { ...cfg, contribution: 0 });
  if (!cash) return null;
  const { dates, values: p } = portfolio.equity, c = cash.equity.values;
  const sold = panic(p, c, dates, drop, months);
  return { dates, hold: p, panic: sold.values, exits: sold.exits, gradual: gradual(p, c, dates, parts), cash: c };
}

/**
 * Текущие доли бумаг из строк holdings() «Моего портфеля»: {weights: {тикер: доля}, skipped: доля денег и нерыночных активов,
 * noPrice: тикеры без цены}. Нет бумаг с ценой — weights пустой.
 */
export function holdingWeights(rows) {
  const values = {}, noPrice = [];
  let skipped = 0;
  for (const r of rows) {
    if (r.secid && r.value > 0) values[r.secid] = (values[r.secid] || 0) + r.value;
    else if (r.secid) noPrice.push(r.secid);
    else skipped += Math.max(r.value || 0, 0);
  }
  const total = Object.values(values).reduce((a, b) => a + b, 0);
  return { weights: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v / total])),
    skipped: total + skipped > 0 ? skipped / (total + skipped) : 0, noPrice };
}
