// История выплат и доходность для независимого сравнения бумаг.
import { CBR_FILES, CHAIN_SWITCH, INDEX_KEYS, ISS_BASE, ISS_PARALLEL, block, candleBoardRanges, fetchBoards,
  fetchHistoryPages, getCached, isoDate, mapLimit, qs, sliceSeries } from './data.js';
import { comparePriceSeries, periodStart, totalReturn, totalReturnSeries } from './metrics.js';
import { fetchSecurityInfo, loadCoupons, loadDividends, paysIncome } from './symbol.js';
import { normalizeCurrency } from './quotes.js';
import { xirr } from './backtest.js';
import { BOND_TYPES, COLUMNS, loadScreener } from './screener.js';

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const positive = (x) => finite(x) && x > 0;
const within = (items, start, end) => items.filter(({ date }) => date > start && date <= end);
const amountsKnown = (items) => items.every(({ value }) => finite(value) && value >= 0);
const sum = (items) => items.reduce((total, item) => total + item.value, 0);
const SCREENER_KIND = { share: 'stocks', fund: 'funds', bond: 'bonds' };

async function dividendHistory(key, base, fetchImpl) {
  const registered = await loadDividends(key, { base, fetchImpl });
  if (registered.length) return registered.filter((p) => !p.cancelled);
  const data = await getCached(`${ISS_BASE}/securities/${encodeURIComponent(key)}/dividends.json?iss.meta=off`, fetchImpl);
  if (!Array.isArray(data?.dividends?.data)) throw new Error('ISS не вернул историю дивидендов');
  return block(data, 'dividends').map((r) => ({
    exDate: isoDate(r.registryclosedate), value: r.value, currency: r.currencyid,
  })).filter((r) => r.exDate);
}

async function bondValuations(key, info, amortizations, from, till, fetchImpl) {
  const boards = await fetchBoards(key, { fetchImpl });
  const main = boards.find((b) => b.boardid === info.board);
  if (!main) return new Map();
  const paths = candleBoardRanges(boards, main, from, till);
  const pages = await mapLimit(paths, ISS_PARALLEL, ({ board, from: a, till: b }) => fetchHistoryPages((start) =>
    `${ISS_BASE}/history/engines/${info.engine}/markets/bonds/boards/${board}/securities/${encodeURIComponent(key)}.json?` +
    qs({ 'iss.meta': 'off', 'history.columns': 'TRADEDATE,CLOSE,ACCINT,FACEVALUE,FACEUNIT,CURRENCYID', from: a, till: b, start }),
    fetchImpl));
  const fixedFace = info.matDate && amortizations.every((p) => p.date === info.matDate);
  const out = new Map();
  for (const { TRADEDATE, CLOSE, ACCINT, FACEVALUE, FACEUNIT, CURRENCYID } of pages.flat()) {
    const date = isoDate(TRADEDATE);
    const face = positive(FACEVALUE) ? FACEVALUE : fixedFace ? info.faceValue : null;
    const accrued = finite(ACCINT) ? ACCINT : info.couponPercent === 0 ? 0 : null;
    if (!date || !positive(CLOSE) || !positive(face) || !finite(accrued) || accrued < 0) continue;
    if ([FACEUNIT, CURRENCYID].some((code) => normalizeCurrency(code) !== 'RUB')) continue;
    out.set(date, { date, face, price: CLOSE * face / 100 + accrued });
  }
  return out;
}

/** ISS и T-Invest загружаются отдельно от цен: отсутствие выплат не скрывает ценовую историю. */
export async function loadComparisonInstrument(key, close, from, till, { base, fetchImpl, demo = false } = {}) {
  const instrument = { key, price: close, kind: 'series', flows: [], warning: null, screenerKind: null };
  if (demo || INDEX_KEYS.has(key) || key in CBR_FILES || key in CHAIN_SWITCH) return instrument;
  instrument.screenerKind = undefined;
  try {
    const info = await fetchSecurityInfo(key, { fetchImpl, includeIssuer: false });
    instrument.info = info;
    instrument.screenerKind = SCREENER_KIND[info.cls] ?? (info.cls ? null : undefined);
    if (info.cls === 'bond') {
      instrument.kind = 'bond';
      instrument.flows = null;
      if (normalizeCurrency(info.currency) !== 'RUB') {
        instrument.warning = 'Для валютной облигации показана ценовая динамика в валюте котировки.';
        return instrument;
      }
      instrument.schedule = await loadCoupons(key, { fetchImpl });
      const { coupons, amortizations } = instrument.schedule;
      const valuations = await bondValuations(key, info, amortizations, from, till, fetchImpl);
      instrument.bond = { info, valuations };
      if (valuations.size >= 2 && (coupons.length || info.couponPercent === 0)) {
        const dates = [...valuations.keys()].sort();
        instrument.price = { dates, values: dates.map((date) => valuations.get(date).price) };
        instrument.flows = [...coupons, ...amortizations];
      } else {
        instrument.warning = 'Для полной доходности не хватает исторических цен с НКД или графика купонов.';
      }
    } else if (info.cls === 'share' || info.cls === 'fund') {
      instrument.kind = 'share';
      instrument.flows = null;
      const dividends = await dividendHistory(key, base, fetchImpl);
      instrument.flows = dividends.map((p) => ({ date: p.exDate, paymentDate: p.paymentDate, value:
        normalizeCurrency(p.currency) === 'RUB' && normalizeCurrency(info.currency) === 'RUB' ? p.value : null }));
      if (!dividends.length && info.cls === 'fund' && await paysIncome(key, { base, fetchImpl })) {
        instrument.flows = null;
        instrument.warning = 'Фонд выплачивает доход, но сумм выплат нет. Показана ценовая динамика.';
      }
    }
  } catch {
    instrument.flows = null;
    instrument.warning = 'Данные о выплатах или НКД недоступны. Показана ценовая динамика.';
  }
  return instrument;
}

function screenerFallback(instrument) {
  const { info, key } = instrument;
  const name = info?.name && info.name !== key ? info.name : null;
  if (instrument.screenerKind !== 'bonds') return { name };
  return {
    name, type: BOND_TYPES[info?.board], face_currency: info?.currency ? normalizeCurrency(info.currency) : null,
    coupon_pct: finite(info?.couponPercent) ? info.couponPercent / 100 : null,
    maturity_date: info?.matDate, offer_date: info?.offerDate, listing_level: info?.listLevel,
  };
}

/** Срезы скринеров для выбранных бумаг. Нераспознанный тикер ищем по имеющимся справочникам. */
export async function loadComparisonDetails(instruments, options = {}) {
  const kinds = Object.keys(COLUMNS).filter((kind) => instruments.some((i) => i.screenerKind === kind || i.screenerKind === undefined));
  const data = await Promise.all(kinds.map((kind) => loadScreener(kind, options)));
  const discovered = new Set();
  return data.flatMap(({ columns, rows, updated, source }, index) => {
    const kind = kinds[index], byKey = new Map(rows.map((r) => [r.secid.toUpperCase(), r]));
    const selected = instruments.flatMap((i) => {
      const snapshot = byKey.get(i.key);
      if (i.screenerKind !== kind && (i.screenerKind !== undefined || !snapshot || discovered.has(i.key))) return [];
      discovered.add(i.key);
      const available = Object.entries(snapshot ?? {}).filter(([, value]) => value != null && value !== '');
      return [{ key: i.key, ...screenerFallback(i), ...Object.fromEntries(available) }];
    });
    const metrics = columns.filter(({ key }) => key !== 'secid' && selected.some((row) => row[key] != null && row[key] !== ''));
    return selected.length && metrics.length ? [{ kind, rows: selected, columns: metrics, updated, source }] : [];
  });
}

/** Отметки крайних сопоставимых значений. Совпадающие крайние значения имеют одинаковую отметку. */
export function rankExtremes(values, direction) {
  const comparable = values.filter(finite);
  const min = Math.min(...comparable), max = Math.max(...comparable);
  if (!direction || comparable.length < 2 || min === max) return values.map(() => null);
  const best = direction > 0 ? max : min;
  const worst = direction > 0 ? min : max;
  return values.map((v) => v === best ? 'best' : v === worst ? 'worst' : null);
}

/** XIRR покупки по грязной цене, будущих купонов и возврата номинала. */
export function yieldToMaturity(valuation, maturity, coupons, amortizations, zeroCoupon = false) {
  if (!valuation || !positive(valuation.price) || !positive(valuation.face) || !maturity || maturity <= valuation.date) return null;
  const futureCoupons = within(coupons, valuation.date, maturity);
  const futurePrincipal = within(amortizations, valuation.date, maturity);
  // Купонный график должен доходить до погашения (с запасом на разницу в датах последних выплат).
  const cutoff = new Date(Date.parse(maturity) - 7 * 86400000).toISOString().slice(0, 10);
  if (!zeroCoupon && !futureCoupons.some(({ date }) => date >= cutoff) &&
      !coupons.some(({ date }) => date <= valuation.date && date >= cutoff)) return null;
  if (!amountsKnown(futureCoupons) || !amountsKnown(futurePrincipal)) return null;
  const redemption = valuation.face - sum(futurePrincipal);
  if (redemption < -0.01) return null;
  const future = [...futureCoupons, ...futurePrincipal, { date: maturity, value: Math.max(0, redemption) }];
  const flows = [{ date: valuation.date, amount: -valuation.price },
    ...future.filter((p) => p.value > 0).map(({ date, value }) => ({ date, amount: value }))];
  const result = flows.length > 1 ? xirr(flows) : NaN;
  return Number.isFinite(result) ? result : null;
}

function performance(instrument, start, end) {
  const price = sliceSeries(instrument.price, start, end);
  const flows = instrument.flows && within(instrument.flows, start, end);
  if (!flows || !amountsKnown(flows)) return { series: price, complete: false };
  return { series: totalReturnSeries(price, flows.map(({ date, value }) => ({ exDate: date, value }))), complete: true };
}

function payoutTotal(schedule, start, end) {
  if (!schedule) return null;
  const events = within(schedule, start, end);
  return amountsKnown(events) ? sum(events) : null;
}

function payoutCalendar(schedule, start, end, base = 1) {
  const byDate = new Map();
  for (const event of within(schedule ?? [], start, end)) {
    const date = event.paymentDate ?? event.date;
    if (date <= start || date > end || !positive(event.value)) continue;
    byDate.set(date, (byDate.get(date) ?? 0) + event.value);
  }
  const dates = [...byDate.keys()].sort();
  return { dates, values: dates.map((date) => byDate.get(date) / base) };
}

/** График общего периода и показатели выплат. YTD использует закрытие в декабре прошлого года. */
export function buildComparison(instruments, from, till) {
  const aligned = comparePriceSeries(...instruments.map((i) => sliceSeries(i.price, from, till)));
  const dates = aligned[0]?.dates ?? [];
  if (dates.length < 2) return { dates, rows: [] };
  const start = dates[0], end = dates.at(-1);
  const previousDecember = `${Number(end.slice(0, 4)) - 1}-12-01`;
  const rows = instruments.map((i) => {
    const { series, complete } = performance(i, start, end);
    const ytdStart = periodStart(i.price.dates, 'YTD', end);
    const ytd = ytdStart && ytdStart >= previousDecember ? performance(i, ytdStart, end) : null;
    const ytm = i.bond && i.schedule ? yieldToMaturity(i.bond.valuations.get(end), i.bond.info.matDate,
      i.schedule.coupons, i.schedule.amortizations, i.bond.info.couponPercent === 0) : null;
    const initialPrice = i.price.values[i.price.dates.indexOf(start)];
    const dividendFlows = i.kind === 'share' && positive(initialPrice) ? i.flows : null;
    const dividends = payoutTotal(dividendFlows, start, end);
    return {
      key: i.key, series, ytd: ytd?.complete ? totalReturn(ytd.series) : null, ytm,
      dividendYield: dividends === null ? null : dividends / initialPrice,
      coupons: payoutTotal(i.schedule?.coupons, start, end),
      amortizations: payoutTotal(i.schedule?.amortizations, start, end),
      dividendHistory: payoutCalendar(dividendFlows, start, end, initialPrice),
      couponHistory: payoutCalendar(i.schedule?.coupons, start, end),
      warning: i.warning || (!complete ? 'Часть выплат недоступна в валюте расчёта. Показана ценовая динамика.' : null),
    };
  });
  const rebased = comparePriceSeries(...rows.map((r) => r.series));
  rows.forEach((r, i) => { r.series = rebased[i]; });
  return { dates, rows };
}
