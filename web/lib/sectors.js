// Индексы Мосбиржи из ISS: текущие значения и изменение за день, отраслевые индексы (состав, свечи).
// Только загрузка и разбор ответов ISS; корреляции считает metrics.js.
import { ISS_BASE, ISS_PARALLEL, block, getCached, mapLimit, qs, todayIso } from './data.js';

/** Отраслевые индексы Мосбиржи (ценовые), порядок — как на moex.com/ru/indices. */
export const SECTORS = [
  ['MOEXOG', 'Нефть и газ'], ['MOEXEU', 'Электроэнергетика'], ['MOEXTL', 'Телекоммуникации'],
  ['MOEXMM', 'Металлы и добыча'], ['MOEXFN', 'Финансы'], ['MOEXCN', 'Потребительский сектор'],
  ['MOEXCH', 'Химия и нефтехимия'], ['MOEXIT', 'ИТ и телеком'], ['MOEXRE', 'Недвижимость'], ['MOEXTN', 'Транспорт'],
];

const day = (s) => String(s || '').slice(0, 10);
const pct = (x) => (Number.isFinite(x) ? x / 100 : null);

/**
 * Все индексы рынка index: SECID → {name, short, value, change (доля), delta (в единицах значения), date}.
 * change — LASTCHANGEPRC ISS (к закрытию предыдущего дня); если ISS не ведёт значение внутри дня (LASTVALUE = 0,
 * тогда LASTCHANGEPRC тоже 0) — PREV_DAY_CLOSE_CHANGEPRC.
 */
export async function loadIndexBoard({ fetchImpl } = {}) {
  const d = await getCached(`${ISS_BASE}/engines/stock/markets/index/securities.json?` + qs({
    'iss.meta': 'off', 'iss.only': 'securities,marketdata',
    'securities.columns': 'SECID,BOARDID,NAME,SHORTNAME',
    'marketdata.columns': 'SECID,BOARDID,CURRENTVALUE,LASTVALUE,LASTCHANGE,LASTCHANGEPRC,PREV_DAY_CLOSE_CHANGEPRC,TRADEDATE',
  }), fetchImpl);
  const md = new Map(block(d, 'marketdata').map((r) => [`${r.SECID}|${r.BOARDID}`, r]));
  const out = new Map();
  for (const s of block(d, 'securities')) {
    const m = md.get(`${s.SECID}|${s.BOARDID}`) || {};
    out.set(s.SECID, {
      name: s.NAME, short: s.SHORTNAME,
      value: Number.isFinite(m.CURRENTVALUE) ? m.CURRENTVALUE : null,
      change: pct(m.LASTVALUE === 0 ? m.PREV_DAY_CLOSE_CHANGEPRC : m.LASTCHANGEPRC),
      delta: Number.isFinite(m.LASTCHANGE) && m.LASTVALUE !== 0 ? m.LASTCHANGE : null,
      date: m.TRADEDATE || null,
    });
  }
  return out;
}

/** Состав индекса на последнюю дату: [{ticker, name, weight (доля)}] по убыванию веса (ISS отдаёт страницами по 100). */
export async function loadComposition(secid, { fetchImpl } = {}) {
  const page = (start) => getCached(`${ISS_BASE}/statistics/engines/stock/markets/index/analytics/${encodeURIComponent(secid)}.json?` +
    qs({ 'iss.meta': 'off', limit: 100, start: start || '' }), fetchImpl);
  const d = await page(0);
  const rows = block(d, 'analytics');
  const total = block(d, 'analytics.cursor')[0]?.TOTAL ?? rows.length;
  for (let start = 100; start < total && start < 500; start += 100) rows.push(...block(await page(start), 'analytics'));
  const out = rows
    .map((r) => ({ ticker: r.ticker || r.secids, name: r.shortnames || '', weight: Number(r.weight) / 100 }))
    .filter((r) => r.ticker && Number.isFinite(r.weight))
    .sort((a, b) => b.weight - a.weight);
  return out;
}

/** Свечи индекса (interval: 24 — день, 31 — месяц): [[дата, закрытие]]. Одна страница ISS — до 500 свечей. */
export async function loadCandles(secid, interval, from, { fetchImpl } = {}) {
  const d = await getCached(`${ISS_BASE}/engines/stock/markets/index/securities/${encodeURIComponent(secid)}/candles.json?` +
    qs({ 'iss.meta': 'off', interval, from, till: todayIso(), 'candles.columns': 'begin,close' }), fetchImpl);
  return block(d, 'candles').map((r) => [day(r.begin), r.close]).filter(([dt, v]) => dt && Number.isFinite(v));
}

/** Месячные закрытия отраслевых индексов с 2010 г.: {SECID: {dates, values}} (без индексов без истории). */
export async function loadSectorMonthly({ fetchImpl } = {}) {
  const rows = await mapLimit(SECTORS, ISS_PARALLEL, ([key]) => loadCandles(key, 31, '2010-01-01', { fetchImpl }).catch(() => []));
  return Object.fromEntries(SECTORS.map(([key], i) => [key, { dates: rows[i].map((p) => p[0]), values: rows[i].map((p) => p[1]) }])
    .filter(([, s]) => s.dates.length > 3));
}

/** Изменение за день акций и фондов основного режима (TQBR, TQTF): {SECID: доля} по LASTTOPREVPRICE ISS. */
export async function loadShareDayChanges(secids, { fetchImpl } = {}) {
  if (!secids.length) return {};
  const d = await getCached(`${ISS_BASE}/engines/stock/markets/shares/securities.json?` + qs({
    'iss.meta': 'off', 'iss.only': 'marketdata', securities: secids.join(','),
    'marketdata.columns': 'SECID,BOARDID,LASTTOPREVPRICE' }), fetchImpl);
  const out = {};
  for (const r of block(d, 'marketdata')) {
    if ((r.BOARDID === 'TQBR' || r.BOARDID === 'TQTF') && Number.isFinite(r.LASTTOPREVPRICE)) out[r.SECID] = r.LASTTOPREVPRICE / 100;
  }
  return out;
}
