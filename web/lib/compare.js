// История выплат и доходность для независимого сравнения бумаг.
import { CBR_FILES, CHAIN_SWITCH, INDEX_KEYS, ISS_BASE, ISS_PARALLEL, block, candleBoardRanges, fetchBoards,
  fetchHistoryPages, getCached, isoDate, mapLimit, qs, sliceSeries } from './data.js';
import { comparePriceSeries, periodStart, totalReturn, totalReturnSeries } from './metrics.js';
import { fetchSecurityInfo, loadCoupons, loadDividends } from './symbol.js';
import { normalizeCurrency } from './quotes.js';
import { xirr } from './backtest.js';

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const positive = (x) => finite(x) && x > 0;
const within = (items, start, end) => items.filter(({ date }) => date > start && date <= end);
const amountsKnown = (items) => items.every(({ value }) => finite(value) && value >= 0);
const sum = (items) => items.reduce((total, item) => total + item.value, 0);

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
  const instrument = { key, price: close, kind: 'series', flows: [], warning: null };
  if (demo || INDEX_KEYS.has(key) || key in CBR_FILES || key in CHAIN_SWITCH) return instrument;
  try {
    const info = await fetchSecurityInfo(key, { fetchImpl, includeIssuer: false });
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
      instrument.flows = dividends.map((p) => ({ date: p.exDate, value:
        normalizeCurrency(p.currency) === 'RUB' && normalizeCurrency(info.currency) === 'RUB' ? p.value : null }));
    }
  } catch {
    instrument.flows = null;
    instrument.warning = 'Данные о выплатах или НКД недоступны. Показана ценовая динамика.';
  }
  return instrument;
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
    return {
      key: i.key, series, ytd: ytd?.complete ? totalReturn(ytd.series) : null, ytm,
      dividends: i.kind === 'share' ? payoutTotal(i.flows, start, end) : null,
      coupons: payoutTotal(i.schedule?.coupons, start, end),
      amortizations: payoutTotal(i.schedule?.amortizations, start, end),
      warning: i.warning || (!complete ? 'Часть выплат недоступна в валюте расчёта. Показана ценовая динамика.' : null),
    };
  });
  const rebased = comparePriceSeries(...rows.map((r) => r.series));
  rows.forEach((r, i) => { r.series = rebased[i]; });
  return { dates, rows };
}
