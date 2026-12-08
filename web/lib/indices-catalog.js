// Каталог раздела «Индексы и индикаторы»: группы и их названия — официальные подборки Мосбиржи
// (ISS /securitygroups/stock_index/collections), показываем основные индексы каждой группы.
// Индикаторы ЦБ и металлы биржевого валютного рынка в подборках индексов не числятся — отмечены в подписи.
import { DEFAULT_DATA_BASE, ISS_BASE, ISS_PARALLEL, block, fetchIssIndex, getCached, loadCbrFile, mapLimit, qs, todayIso } from './data.js';
import { loadCandles, loadComposition, loadIndexBoard } from './sectors.js';

export const GROUPS = {
  index: [
    { id: 'shares', title: 'Основные индексы акций', collection: 'shares', keys: ['IMOEX', 'RTSI', 'MOEXBC', 'MOEXBMI', 'MCXSM'] },
    { id: 'sectoral', title: 'Отраслевые индексы акций', collection: 'shares_sectoral', keys: ['MOEXOG', 'MOEXEU', 'MOEXTL', 'MOEXMM', 'MOEXFN', 'MOEXCN', 'MOEXCH', 'MOEXIT', 'MOEXRE', 'MOEXTN'] },
    { id: 'total_return', title: 'Индексы акций полной доходности', collection: 'total_return', keys: ['MCFTR', 'MCFTRR', 'MEBCTR'] },
    { id: 'thematic', title: 'Тематические индексы акций', collection: 'shares_thematic', keys: ['MOEX10', 'MRBC', 'MIPO', 'MOEXINN', 'MXSHAR'] },
    { id: 'bonds', title: 'Основные индексы облигаций', collection: 'bonds', keys: ['RGBI', 'RGBITR', 'RUABITR'] },
    { id: 'bonds_state', title: 'Индексы государственных облигаций', collection: 'bonds_state', keys: ['RUGBITR1Y', 'RUGBITR3Y', 'RUGBITR5Y', 'RUGBITR5+', 'RUGBITR10Y'] },
    { id: 'bonds_corporate', title: 'Индексы корпоративных облигаций', collection: 'bonds_corporate', keys: ['RUCBTRNS', 'RUCBHYTR'] },
    { id: 'bonds_municipal', title: 'Индексы муниципальных облигаций', collection: 'bonds_municipal', keys: ['RUMBTRNS'] },
    { id: 'bonds_retiring', title: 'Индексы активов пенсионных накоплений', collection: 'bonds_retiring', keys: ['RUPCI', 'RUPMI', 'RUPAI'] },
    { id: 'custom', title: 'Заказные индексы', collection: 'custom', keys: ['IRDIVTR'] },
  ],
  indicator: [
    { id: 'mmix', title: 'Денежный рынок', collection: 'mmix', keys: ['RUSFAR', 'RUSFAR1W', 'RUSFAR1M', 'RUONIA'] },
    { id: 'metals', title: 'Драгоценные металлы', keys: ['GOLD_CBR', 'GLDRUB_TOM', 'SLVRUB_TOM', 'PLTRUB_TOM', 'PLDRUB_TOM'] },
  ],
};

/** Подборки Мосбиржи, которые здесь только перечисляем. */
export const OTHER_GROUPS = ['Индексы еврооблигаций', 'Индексы акций устойчивого развития', 'Российские индексы волатильности',
  'Товарные индексы', 'Ценовые фиксинги', 'Индикаторы ставок РЕПО', 'Индексы СПФИ', 'INAV'];

const METALS = { GLDRUB_TOM: 'Золото, биржевая цена', SLVRUB_TOM: 'Серебро, биржевая цена', PLTRUB_TOM: 'Платина, биржевая цена', PLDRUB_TOM: 'Палладий, биржевая цена' };
const CBR = { GOLD_CBR: ['cbr_gold', 'Золото, учётная цена Банка России'], RUONIA: ['ruonia_index', 'RUONIA — накопленная ставка (расчёт по данным Банка России)'] };
// у индексов полной доходности состав тот же, что у ценового; похожие фонды — общие
const COMPOSITION_OF = { MCFTR: 'IMOEX', MCFTRR: 'IMOEX', MEBCTR: 'MOEXBC', RUSFAR1W: null };
const FUND_ALIAS = { IMOEX: 'MCFTR', MCFTRR: 'MCFTR', MOEXBC: 'MEBCTR', RGBI: 'RGBITR', RUONIA: 'RUONIA', GLDRUB_TOM: 'GOLD_CBR' };
const NO_BASKET = new Set(['RUSFAR', 'RUSFAR1W', 'RUSFAR1M', 'RUONIA', 'GOLD_CBR', 'GLDRUB_TOM', 'SLVRUB_TOM', 'PLTRUB_TOM', 'PLDRUB_TOM', 'IRDIVTR']);

// ставки в процентах годовых: изменение — в процентных пунктах, а не относительное
export const RATES = new Set(['RUSFAR', 'RUSFAR1W', 'RUSFAR1M']);
const STALE_DAYS = 7;   // отстал от свежей даты табло больше — расчёт остановлен

const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const day = (s) => String(s || '').slice(0, 10);

async function metalCandles(secid, interval, from, fetchImpl) {
  const d = await getCached(`${ISS_BASE}/engines/currency/markets/selt/boards/CETS/securities/${secid}/candles.json?` +
    qs({ 'iss.meta': 'off', interval, from, till: todayIso(), 'candles.columns': 'begin,close' }), fetchImpl);
  return block(d, 'candles').map((r) => [day(r.begin), r.close]).filter(([dt, v]) => dt && Number.isFinite(v));
}

/** Короткий ряд для строки: часовые точки за несколько дней; split — первая точка последнего дня (с неё цвет). */
function intraday(points, days = 3) {
  const dates = [...new Set(points.map((p) => p[0]))].slice(-days);
  const cut = points.filter((p) => dates.includes(p[0]));
  const split = cut.findIndex((p) => p[0] === dates.at(-1));
  return { points: cut.map((p) => p[1]), split: Math.max(split - 1, 0) };   // от закрытия предыдущего дня
}

async function dailyFromCbr(key, base, fetchImpl) {
  const { series } = await loadCbrFile(CBR[key][0], { base, fetchImpl });
  return series.dates.map((d, i) => [d, series.values[i]]);
}

/**
 * Строки группы: {key, name, value, change (доля), date, chart: {points, split}, members, memberCount}.
 * Чего нет в ISS, не показываем.
 */
export async function loadRows(keys, { base = DEFAULT_DATA_BASE, fetchImpl, withMembers = true } = {}) {
  // табло упало — индексы пропадут, а индикаторы из файлов ЦБ и валютного рынка останутся
  const board = keys.some((k) => !CBR[k] && !METALS[k]) ? await loadIndexBoard({ fetchImpl }).catch(() => new Map()) : new Map();
  const latest = [...board.values()].map((b) => b.date).filter(Boolean).sort().at(-1);
  const rows = await mapLimit(keys, ISS_PARALLEL, async (key) => {
    try {
      let row;
      if (CBR[key]) {
        const pts = await dailyFromCbr(key, base, fetchImpl);
        const [d, v] = pts.at(-1);
        const prev = pts.at(-2)?.[1];
        row = { key, name: CBR[key][1], value: v, change: prev ? v / prev - 1 : null, date: d,
          chart: { points: pts.slice(-20).map((p) => p[1]), split: 18 } };
      } else if (METALS[key]) {
        const [pts, md] = await Promise.all([metalCandles(key, 60, daysAgo(9), fetchImpl),
          getCached(`${ISS_BASE}/engines/currency/markets/selt/boards/CETS/securities/${key}.json?` +
            qs({ 'iss.meta': 'off', 'iss.only': 'marketdata', 'marketdata.columns': 'LAST,LASTTOPREVPRICE,SYSTIME' }), fetchImpl)]);
        const m = block(md, 'marketdata')[0] || {};
        row = { key, name: METALS[key], value: Number.isFinite(m.LAST) ? m.LAST : pts.at(-1)?.[1] ?? null,
          change: Number.isFinite(m.LASTTOPREVPRICE) ? m.LASTTOPREVPRICE / 100 : null, date: pts.at(-1)?.[0] || day(m.SYSTIME), chart: intraday(pts) };
      } else {
        const b = board.get(key);
        if (!b) return null;
        let chart = intraday(await loadCandles(key, 60, daysAgo(9), { fetchImpl }).catch(() => []));
        if (chart.points.length < 2) {   // индексы с расчётом раз в день: часовых свечей нет — дневная история
          const s = await fetchIssIndex(key, daysAgo(30), null, { fetchImpl }).catch(() => ({ values: [] }));
          chart = { points: s.values.slice(-20), split: Math.max(s.values.slice(-20).length - 2, 0) };
        }
        const stale = Boolean(b.date && latest && Date.parse(latest) - Date.parse(b.date) > STALE_DAYS * 864e5);
        const rate = RATES.has(key);
        const change = rate ? (b.delta == null ? null : b.delta / 100) : b.change;
        row = { key, name: b.name, value: b.value, change: stale ? null : change, date: b.date, stale, rate, chart };
      }
      if (withMembers && !NO_BASKET.has(key)) {
        row.members = await loadComposition(COMPOSITION_OF[key] || key, { fetchImpl }).catch(() => []);
      }
      return row;
    } catch (e) {
      console.warn(key, e);
      return null;
    }
  });
  return rows.filter(Boolean);
}

/** Динамика для раскрытой строки: {points: [значения за год], split (начало текущего года), ytd, year, lastDate}. */
export async function loadDynamics(key, { base = DEFAULT_DATA_BASE, fetchImpl } = {}) {
  const from = daysAgo(400);
  let pts;
  if (CBR[key]) pts = (await dailyFromCbr(key, base, fetchImpl)).filter(([d]) => d >= from);
  else if (METALS[key]) pts = await metalCandles(key, 24, from, fetchImpl);
  else {
    const s = await fetchIssIndex(key, from, null, { fetchImpl });
    pts = s.dates.map((d, i) => [d, s.values[i]]);
  }
  if (pts.length < 2) return null;
  const [lastDate, last] = pts.at(-1);
  const yearStart = `${lastDate.slice(0, 4)}-01-01`;
  const prevYear = pts.filter(([d]) => d < yearStart).at(-1);
  const yearAgo = `${Number(lastDate.slice(0, 4)) - 1}${lastDate.slice(4)}`;
  const base1y = pts.filter(([d]) => d <= yearAgo).at(-1);
  const shown = pts.filter(([d]) => d >= yearAgo);
  const move = (from_) => (RATES.has(key) ? (last - from_) / 100 : last / from_ - 1);
  const split = shown.findIndex(([d]) => d >= yearStart);
  return { points: shown.map((p) => p[1]), split: Math.max(split - 1, 0), lastDate,
    ytd: prevYear ? move(prevYear[1]) : null, year: base1y ? move(base1y[1]) : null };
}

/** Фонды, следующие за индексом: fund_benchmarks.json и indices.json → {key: [{secid, name}]}. */
export async function loadFundsByIndex({ base = DEFAULT_DATA_BASE, fetchImpl } = {}) {
  const get = (n) => getCached(`${base}${n}.json`, fetchImpl).catch(() => null);
  const [bench, indices] = await Promise.all([get('fund_benchmarks'), get('indices')]);
  const out = {};
  const add = (key, secid, name) => {
    const list = (out[key] ||= []);
    if (secid && !list.some((f) => f.secid === secid)) list.push({ secid, name });
  };
  for (const f of bench || []) add(f.index_code === 'GOLD' ? 'GOLD_CBR' : f.index_code, f.ticker, f.name);
  for (const it of indices?.items || []) for (const f of it.etf || []) add(it.key, f.secid, f.name);
  return (key) => (out[key]?.length ? out[key] : out[FUND_ALIAS[key]] || []);
}

/** Всего индексов в подборке Мосбиржи (для «ещё N на сайте биржи»); null — не удалось. */
export async function loadCollectionSize(collection, { fetchImpl } = {}) {
  const d = await getCached(`${ISS_BASE}/securitygroups/stock_index/collections/stock_index_${collection}/securities.json?` +
    qs({ 'iss.meta': 'off', limit: 1 }), fetchImpl).catch(() => null);
  return block(d, 'securities.cursor')[0]?.TOTAL ?? null;
}
