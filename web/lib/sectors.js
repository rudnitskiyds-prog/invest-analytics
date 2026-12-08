// Индексы Мосбиржи из ISS: текущие значения и изменение за день, отраслевые индексы (состав, свечи).
// Только загрузка и разбор ответов ISS; корреляции считает metrics.js.
import { DEFAULT_DATA_BASE, ISS_BASE, ISS_PARALLEL, block, getCached, loadCbrFile, mapLimit, qs, todayIso } from './data.js';

/** Отраслевые индексы Мосбиржи (ценовые), порядок — как на moex.com/ru/indices. */
export const SECTORS = [
  ['MOEXOG', 'Нефть и газ'], ['MOEXEU', 'Электроэнергетика'], ['MOEXTL', 'Телекоммуникации'],
  ['MOEXMM', 'Металлы и добыча'], ['MOEXFN', 'Финансы'], ['MOEXCN', 'Потребительский сектор'],
  ['MOEXCH', 'Химия и нефтехимия'], ['MOEXIT', 'ИТ и телеком'], ['MOEXRE', 'Недвижимость'], ['MOEXTN', 'Транспорт'],
];

const day = (s) => String(s || '').slice(0, 10);

/**
 * Все индексы рынка index: SECID → {name, short, value, change (доля), date, time}.
 * change — LASTCHANGEPRC ISS (к закрытию предыдущего дня), в долях.
 */
export async function loadIndexBoard({ fetchImpl } = {}) {
  const d = await getCached(`${ISS_BASE}/engines/stock/markets/index/securities.json?` + qs({
    'iss.meta': 'off', 'iss.only': 'securities,marketdata',
    'securities.columns': 'SECID,BOARDID,NAME,SHORTNAME',
    'marketdata.columns': 'SECID,BOARDID,CURRENTVALUE,LASTCHANGEPRC,UPDATETIME,TRADEDATE',
  }), fetchImpl);
  const md = new Map(block(d, 'marketdata').map((r) => [`${r.SECID}|${r.BOARDID}`, r]));
  const out = new Map();
  for (const s of block(d, 'securities')) {
    const m = md.get(`${s.SECID}|${s.BOARDID}`) || {};
    out.set(s.SECID, {
      name: s.NAME, short: s.SHORTNAME,
      value: Number.isFinite(m.CURRENTVALUE) ? m.CURRENTVALUE : null,
      change: Number.isFinite(m.LASTCHANGEPRC) ? m.LASTCHANGEPRC / 100 : null,
      date: m.TRADEDATE || null, time: m.UPDATETIME || null,
    });
  }
  return out;
}

/** Состав индекса на последнюю дату: [{ticker, name, weight (доля)}] по убыванию веса. */
export async function loadComposition(secid, { fetchImpl } = {}) {
  const d = await getCached(`${ISS_BASE}/statistics/engines/stock/markets/index/analytics/${encodeURIComponent(secid)}.json?` +
    qs({ 'iss.meta': 'off', limit: 100 }), fetchImpl);
  return block(d, 'analytics')
    .map((r) => ({ ticker: r.ticker || r.secids, name: r.shortnames || '', weight: Number(r.weight) / 100 }))
    .filter((r) => r.ticker && Number.isFinite(r.weight))
    .sort((a, b) => b.weight - a.weight);
}

/** Свечи индекса (interval: 24 — день, 31 — месяц): [[дата, закрытие]]. Одна страница ISS — до 500 свечей. */
export async function loadCandles(secid, interval, from, { fetchImpl } = {}) {
  const d = await getCached(`${ISS_BASE}/engines/stock/markets/index/securities/${encodeURIComponent(secid)}/candles.json?` +
    qs({ 'iss.meta': 'off', interval, from, till: todayIso(), 'candles.columns': 'begin,close' }), fetchImpl);
  return block(d, 'candles').map((r) => [day(r.begin), r.close]).filter(([dt, v]) => dt && Number.isFinite(v));
}

/** Отраслевые индексы для списка: значение и изменение за день, состав, дневные свечи за 3 месяца. */
export async function loadSectors({ fetchImpl } = {}) {
  const board = await loadIndexBoard({ fetchImpl });
  const from = new Date(Date.now() - 92 * 864e5).toISOString().slice(0, 10);
  return mapLimit(SECTORS, ISS_PARALLEL, async ([key, label]) => {
    const [members, spark] = await Promise.all([
      loadComposition(key, { fetchImpl }).catch(() => []),
      loadCandles(key, 24, from, { fetchImpl }).catch(() => []),
    ]);
    return { key, label, ...(board.get(key) || {}), members, spark };
  });
}

/** Месячные закрытия отраслевых индексов с 2010 г.: {SECID: {dates, values}} (без индексов без истории). */
export async function loadSectorMonthly({ fetchImpl } = {}) {
  const rows = await mapLimit(SECTORS, ISS_PARALLEL, ([key]) => loadCandles(key, 31, '2010-01-01', { fetchImpl }).catch(() => []));
  return Object.fromEntries(SECTORS.map(([key], i) => [key, { dates: rows[i].map((p) => p[0]), values: rows[i].map((p) => p[1]) }])
    .filter(([, s]) => s.dates.length > 3));
}

// Ключи indices.json, которых нет на рынке индексов ISS под своим кодом.
const BOARD_ALIAS = { CORP_CHAIN: 'RUCBTRNS' };
const CBR_DAILY = { GOLD_CBR: 'cbr_gold', RUONIA: 'ruonia_index' };

/**
 * Изменение за день для индексов и индикаторов indices.json: {key: {change (доля), date}}.
 * Индексы — LASTCHANGEPRC ISS; золото биржевое — LASTTOPREVPRICE валютного рынка; GOLD_CBR и RUONIA — два
 * последних значения дневных файлов ЦБ. Нет данных — ключа нет.
 */
export async function loadDayChanges(keys, { base = DEFAULT_DATA_BASE, fetchImpl } = {}) {
  const out = {};
  const board = await loadIndexBoard({ fetchImpl }).catch(() => new Map());
  for (const k of keys) {
    const b = board.get(BOARD_ALIAS[k] || k);
    if (b && Number.isFinite(b.change)) out[k] = { change: b.change, date: b.date };
  }
  await Promise.all(keys.filter((k) => CBR_DAILY[k]).map(async (k) => {
    const { series } = await loadCbrFile(CBR_DAILY[k], { base, fetchImpl }).catch(() => ({ series: { values: [] } }));
    const v = series.values;
    if (v.length > 1 && v.at(-2)) out[k] = { change: v.at(-1) / v.at(-2) - 1, date: series.dates.at(-1) };
  }));
  if (keys.includes('GLDRUB_TOM')) {
    const d = await getCached(`${ISS_BASE}/engines/currency/markets/selt/boards/CETS/securities/GLDRUB_TOM.json?` +
      qs({ 'iss.meta': 'off', 'iss.only': 'marketdata', 'marketdata.columns': 'LASTTOPREVPRICE,SYSTIME' }), fetchImpl).catch(() => null);
    const m = block(d, 'marketdata')[0];
    if (m && Number.isFinite(m.LASTTOPREVPRICE)) out.GLDRUB_TOM = { change: m.LASTTOPREVPRICE / 100, date: String(m.SYSTIME || '').slice(0, 10) };
  }
  return out;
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
