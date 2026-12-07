// Аналитика «Моего портфеля» v2 (web/CONTRACT.md, «Мой портфель v2»): сводный вид по набору портфелей, нерыночные
// активы, пассивный доход, доходность по месяцам, структура, операции, комиссии и налоги.
// Чистые функции без DOM; сеть — только в loadMarket (через quotes.js / symbol.js / data.js, их кэш и ретраи).
// Числа — доли (0.083 = 8,3 %), суммы — ₽. Новых формул коэффициентов нет: доходность — TWR из ledger.valueHistory,
// годовая с учётом пополнений — XIRR из backtest.xirr (инвариант 2 не затрагивается).

import * as D from './data.js';
import * as Q from './quotes.js';
import * as S from './symbol.js';
import * as L from './ledger.js';
import { xirr } from './backtest.js';
import { SECTOR_LABELS } from './screener.js';

export { EXAMPLE_STATE } from './portfolio-example.js';

/** Классы активов структуры (код -> подпись). */
export const CLASS_LABELS = {
  share: 'Акции', bond: 'Облигации', fund: 'Фонды', cash: 'Деньги', deposit: 'Вклады', npf: 'НПФ', real_estate: 'Недвижимость',
  business: 'Бизнес', loan: 'Займы', precious: 'Драгметаллы', collectible: 'Коллекции', crypto: 'Криптовалюта', other: 'Другое',
};
export const PERIODS = ['1M', '3M', '6M', 'YTD', '1Y', '3Y', 'ALL'];
export const DEFAULT_BENCHMARKS = ['MCFTR', 'IMOEX'];

const INCOME = new Set(['DIVIDEND', 'COUPON', 'INCOME']);
const DAY = 864e5;
const isBlank = (x) => x === null || x === undefined || x === '';
const fin = (x) => (Number.isFinite(x) ? x : null);
const absAmt = (t) => Math.abs(isBlank(t.amount) ? (Number(t.qty) || 0) * (Number(t.price) || 0) : Number(t.amount));
const feeOf = (t) => Number(t.fee) || 0;
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const addMonths = (d, n) => {
  const y = +d.slice(0, 4), m = +d.slice(5, 7) - 1 + n, dd = +d.slice(8, 10);
  const yy = y + Math.floor(m / 12), mm = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
  return `${yy}-${String(mm + 1).padStart(2, '0')}-${String(Math.min(dd, last)).padStart(2, '0')}`;
};
const monthOf = (d) => d.slice(0, 7);
/** Предыдущий рабочий день (пн–пт): последний день покупки под дивиденды при exDate = следующий рабочий день. */
const nextWeekday = (d) => { let x = addDays(d, 1); while ([0, 6].includes(new Date(x + 'T00:00:00Z').getUTCDay())) x = addDays(x, 1); return x; };
const prevWeekday = (d) => { let x = addDays(d, -1); while ([0, 6].includes(new Date(x + 'T00:00:00Z').getUTCDay())) x = addDays(x, -1); return x; };
const cmpTx = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id ?? 0) - (b.id ?? 0));
const sum = (a, f = (x) => x) => a.reduce((s, x) => s + (Number(f(x)) || 0), 0);
const isOfz = (secid, board) => board === 'TQOB' || /^SU\d/.test(String(secid || ''));

function shortIssuer(s) {
  if (!s) return null;
  let t = String(s).trim()
    .replace(/^(публичное|непубличное|открытое|закрытое)?\s*акционерное\s+общество\s*/i, '')
    .replace(/^общество\s+с\s+ограниченной\s+ответственностью\s*/i, '');
  t = t.replace(/^["«]/, '').replace(/["»]$/, '').trim();
  if ((t.match(/"/g) || []).length % 2) t += '"';
  return /министерство финансов/i.test(t) ? 'Минфин России' : t || String(s);
}

/** «Мобильные ТелеСистемы 002P-02» -> «Мобильные ТелеСистемы»: хвостовые слова с цифрами и обозначения серий убираются. */
function issuerFromName(name, short) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  while (words.length > 1 && (/\d/.test(words[words.length - 1]) || /^(БО|ПБО|КО|серии|выпуск|обл\.?|облигации)$/i.test(words[words.length - 1]))) words.pop();
  const t = words.join(' ');
  return t && t !== short ? t : null;
}

// ================================================================== книга
/**
 * Объединение выбранных портфелей. selectedIds = null — все.
 * -> {portfolios, assets, valuations, tx (по дате и id, у каждой операции key = тикер | 'asset:<id>' | null), keys}
 */
export function makeBook(state, selectedIds = null) {
  const st = state || {};
  const sel = selectedIds == null ? null : new Set([...selectedIds].map(Number));
  const portfolios = (st.portfolios || []).filter((p) => !sel || sel.has(p.id));
  const pids = new Set(portfolios.map((p) => p.id));
  const assets = (st.assets || []).filter((a) => pids.has(a.portfolio_id));
  const aids = new Set(assets.map((a) => a.id));
  const valuations = (st.valuations || []).filter((v) => aids.has(v.asset_id)).slice().sort(cmpTx);
  const tx = (st.transactions || []).filter((t) => pids.has(t.portfolio_id)).map((t) => ({ ...t, key: L.keyOf(t) })).sort(cmpTx);
  const keys = [...new Set(tx.map((t) => t.key).filter(Boolean))];
  return { portfolios, assets, valuations, tx, keys };
}

// ================================================================== рыночные данные
async function loadFile(base, name, fetchImpl) {
  const b = base || D.DEFAULT_DATA_BASE;
  try {
    const j = await D.getCached(`${b.endsWith('/') ? b : b + '/'}${name}.json`, fetchImpl, 'json', 2);
    return j && typeof j === 'object' ? j : null;
  } catch {
    return null;
  }
}
const byTicker = (json) => new Map((Array.isArray(json?.data) ? json.data : []).filter((r) => r && r.ticker).map((r) => [String(r.ticker).toUpperCase(), r]));
const marketClass = (cls) => (cls === 'share' || cls === 'bond' || cls === 'fund' ? cls : cls === 'metal' ? 'precious' : 'other');

/**
 * Котировки, истории цен, бенчмарки, купоны, дивиденды и справочные данные бумаг книги — минимумом запросов:
 * описание бумаги (общий кэш quotes/symbol), котировки пачками по режимам, свечи с первой операции, bondization —
 * только облигациям, файлы сборщика — по одному разу. Ошибки по бумаге не роняют расчёт — уходят в warnings.
 * opts: base — каталог public/data, fetchImpl, today (ISO), benchmarks — ключи рядов (по умолчанию бенчмарки
 * портфелей + MCFTR + IMOEX).
 * -> {today, start, quotes: {SECID: {price, prev, change, changePct, name, kind, board, market, faceValue, currency, lot}},
 *     prices: Frame (руб./бумага; облигации — полная цена с НКД на дату, quotes.priceHistoryRubFull), bench: {KEY: Series}, coupons: {SECID: [{date, value, rate}]},
 *     bonds: {SECID: {amortizations, offers, matDate, offerDate}}, dividends: {SECID: [loadDividends]},
 *     meta: {SECID: {class, sector, issuer, name, isin, board, ofz?, fundClass?, manager?}}, warnings: [{key, message}]}
 */
export async function loadMarket(book, { base, fetchImpl, today, benchmarks } = {}) {
  today = today || D.todayIso();
  const warnings = [];
  const warn = (key, message) => warnings.push({ key, message });
  const secids = [...new Set(book.tx.map((t) => t.secid).filter(Boolean))].sort();
  const first = book.tx.length ? book.tx[0].date : addDays(today, -365);
  const start = addDays(first < today ? first : today, -10);
  const benchKeys = [...new Set(benchmarks || [...book.portfolios.map((p) => p.benchmark).filter(Boolean), ...DEFAULT_BENCHMARKS])];

  const filesP = Promise.all(['tinvest_shares', 'tinvest_etfs', 'screener_bonds', 'rusetfs_funds'].map((n) => loadFile(base, n, fetchImpl)));
  const benchP = Promise.all(benchKeys.map(async (k) => {
    try { return [k, await D.loadAsset(k, start, today, { fetchImpl, dataBase: base || D.DEFAULT_DATA_BASE })]; }
    catch (e) { warn(k, `Бенчмарк ${k} не загрузился: ${e.message}`); return [k, null]; }
  }));
  const [quotes0, infos] = await Promise.all([
    secids.length ? Q.getQuotes(secids, { fetchImpl, date: today }).catch((e) => { warn(null, `Котировки не загрузились: ${e.message}`); return {}; }) : {},
    D.mapLimit(secids, D.ISS_PARALLEL, (s) => S.fetchSecurityInfo(s, { fetchImpl, includeIssuer: false }).catch(() => null)),
  ]);
  const info = Object.fromEntries(secids.map((s, i) => [s, infos[i]]));
  const bondIds = secids.filter((s) => info[s]?.cls === 'bond');
  const divIds = secids.filter((s) => info[s] && info[s].cls !== 'bond');

  const bzP = D.mapLimit(bondIds, 3, (s) => S.loadCoupons(s, { fetchImpl }).catch((e) => { warn(s, `${s}: не загрузились купоны и погашения (${e.message}).`); return null; }));
  const [hist, bz, divs, files, benchArr] = await Promise.all([
    D.mapLimit(secids, 3, async (s) => {
      try {
        // полная цена: облигации — с НКД на дату (методика «Моего портфеля»; совпадает с текущей оценкой в overview)
        const k = bondIds.indexOf(s);
        const cp = k >= 0 ? (await bzP)[k] : null;
        const f = await Q.priceHistoryRubFull([s], start, today, { fetchImpl, coupons: cp ? { [s]: cp.coupons } : {} });
        const v = f.cols[s] || [];
        const dates = [], values = [];
        f.dates.forEach((d, i) => { if (Number.isFinite(v[i])) { dates.push(d); values.push(v[i]); } });
        return dates.length ? { dates, values } : null;
      } catch (e) { warn(s, `${s}: не загрузилась история цен (${e.message}) — бумага не входит в динамику.`); return null; }
    }),
    bzP,
    Promise.all(divIds.map((s) => S.loadDividends(s, { base, fetchImpl }).catch(() => []))),
    filesP, benchP,
  ]);
  // сплиты: цены ISS уже в новых бумагах — количество в операциях и дивиденды на бумагу приводятся к ним же
  const splitArr = await D.mapLimit(divIds, D.ISS_PARALLEL, (s) => S.fetchSplits(s, { fetchImpl }));
  const splits = {};
  divIds.forEach((s, i) => {
    const sp = splitArr[i].splits.filter((x) => x.date <= today);
    if (sp.length) splits[s] = sp;
    divs[i] = divs[i].map((d) => ({ ...d, value: d.value * S.splitFactors([d.recordDate], sp)[0] }));
  });
  // предупреждения о ценах — только по бумагам, которые сейчас в портфеле (с учётом дроблений)
  const held = new Set(L.positions(L.applySplits(book.tx.filter((t) => t.date <= today), splits)).positions.filter((p) => p.qty > 1e-9 && p.secid).map((p) => p.secid));
  if (splitArr.some((x) => !x.ok)) warn(null, 'Список сплитов Мосбиржи не загрузился — после дробления бумаги стоимость может быть неверной.');
  const [tsh, tetf, sbonds, rus] = files;
  const shares = byTicker(tsh), etfs = byTicker(tetf), funds = byTicker(rus);
  const bondsFile = new Map((Array.isArray(sbonds?.data) ? sbonds.data : []).filter((r) => r && r.secid).map((r) => [r.secid, r]));

  const series = {}, quotes = {}, meta = {}, coupons = {}, bonds = {}, dividends = {};
  secids.forEach((s, i) => { if (hist[i]) series[s] = hist[i]; });
  bondIds.forEach((s, i) => {
    const b = bz[i];
    if (!b) return;
    coupons[s] = b.coupons;
    bonds[s] = { amortizations: b.amortizations, offers: b.offers, matDate: info[s]?.matDate || null, offerDate: info[s]?.offerDate || null };
  });
  divIds.forEach((s, i) => { if (divs[i].length) dividends[s] = divs[i]; });
  // эмитент корпоративной облигации — из полного названия выпуска ISS (NAME без номера серии), без лишних запросов
  const bondIssuer = Object.fromEntries(bondIds.map((s) => [s, issuerFromName(info[s]?.name, info[s]?.shortName)]));

  for (const s of secids) {
    const inf = info[s];
    const q = quotes0[s];
    const h = series[s];
    if (!inf && !q) { if (held.has(s)) warn(s, `${s}: бумага не найдена на Мосбирже — нет цены, в стоимость не входит.`); continue; }
    const cls = marketClass(inf?.cls);
    let price = q && Number.isFinite(q.price) ? q.price : null;
    if (price == null && h) {
      price = h.values[h.values.length - 1];
      if (held.has(s)) warn(s, `${s}: нет текущей котировки — взята последняя цена закрытия ${h.dates[h.dates.length - 1]}${cls === 'bond' ? ' (с НКД)' : ''}.`);
    } else if (price == null && held.has(s)) {
      warn(s, `${s}: нет цены — бумага не входит в стоимость портфеля.`);
    }
    // ACCRUEDINT в котировке ISS — на дату расчётов (T+1): накануне купона он уже 0, хотя купон получит держатель на сегодня;
    // такой купон добавляется к цене (как НКД в истории ACCINT), чтобы оценка совпадала с рядом стоимости
    let couponDue = null;
    if (cls === 'bond' && price != null && coupons[s]) {
      const settle = nextWeekday(today);
      const cp = coupons[s].find((x) => x.date > today && x.date <= settle && x.value != null);
      if (cp && q && Number.isFinite(q.price)) { couponDue = cp.value; price += cp.value; }
    }
    // изменение за день: с прошлого закрытия
    let change = null;
    if (h && price != null) {
      const n = h.dates.length, lastD = h.dates[n - 1];
      // история — полная цена (облигации с НКД), как и текущая котировка
      if (lastD === today && n > 1) change = price - h.values[n - 2];
      else if (lastD < today) change = price - h.values[n - 1];
    }
    const prev = change != null && price != null ? price - change : null;
    const tsr = shares.get(s), te = etfs.get(s), fr = funds.get(s), bf = bondsFile.get(s);
    const name = q?.name || inf?.shortName || tsr?.name || te?.name || s;
    quotes[s] = { price, prev, change, changePct: prev ? change / prev : null, name, kind: inf?.cls || null, board: q?.board || inf?.board || null,
      market: q?.market || inf?.market || null, couponDue, faceValue: inf?.faceValue ?? bf?.facevalue ?? null, currency: q?.currency || inf?.currency || 'RUB', lot: q?.lot ?? 1 };
    const m = { class: cls, name, isin: inf?.isin || null, board: quotes[s].board, sector: null, issuer: null };
    if (cls === 'share') {
      m.sector = tsr?.sector ? SECTOR_LABELS[tsr.sector] || tsr.sector : null;
      m.issuer = tsr?.name || shortIssuer(inf?.name) || name;
    } else if (cls === 'bond') {
      m.ofz = isOfz(s, quotes[s].board);
      m.sector = m.ofz ? 'Государственные облигации' : 'Корпоративные облигации';
      m.issuer = m.ofz ? 'Минфин России' : shortIssuer(bondIssuer[s]) || name;
    } else if (cls === 'fund') {
      m.fundClass = fr?.asset_subclass || fr?.asset_class || null;
      m.sector = m.fundClass ? `Фонды: ${m.fundClass}` : 'Фонды';
      m.issuer = fr?.name ? `${name}` : name;
      m.manager = fr?.issuer || null;
    } else {
      m.sector = CLASS_LABELS[cls];
      m.issuer = name;
    }
    meta[s] = m;
  }
  const bench = {};
  for (const [k, v] of benchArr) if (v && v.dates?.length) bench[k] = v;
  const prices = Object.keys(series).length ? D.alignFrame(series, { mode: 'union' }) : { dates: [], cols: {} };
  return { today, start, quotes, prices, bench, coupons, bonds, dividends, meta, splits, warnings };
}

// ================================================================== общий расчёт (кэш на пару book × market)
const _ctx = new WeakMap();

/**
 * Операции (не позже today) + недостающие пополнения. Если у портфеля на конец дня денег < 0, на этот день добавляется
 * синтетическое пополнение на недостачу («долг»). Следующие настоящие DEPOSIT сначала гасят долг (FIFO): погашенная часть
 * из них убирается, так что внешний поток учитывается один раз — в день недостачи (деньги ушли в бумаги тогда).
 * Предупреждение: долг остался — level "warn"; всё погашено позже — level "info" (пополнения отнесены к дате покупки).
 * Актив только с оценками: синтетическая BUY на сумму первой оценки (деньги на неё — по тому же правилу).
 */
function withImplicitDeposits(book, today) {
  const out = [], notes = [];
  const SIGN = { BUY: -1, SELL: 1, DIVIDEND: 1, COUPON: 1, INCOME: 1, DEPOSIT: 1, WITHDRAW: -1, FEE: -1, TAX: -1 };
  const src = today ? book.tx.filter((t) => t.date <= today) : book.tx;
  const seeded = [];
  let sid = 0;
  for (const a of book.assets) {
    const first = book.valuations.find((v) => v.asset_id === a.id && (!today || v.date <= today));
    if (!first) continue;
    if (src.some((t) => t.asset_id === a.id && t.type === 'BUY' && t.date <= first.date)) continue;
    seeded.push({ id: -1e9 + sid++, portfolio_id: a.portfolio_id, date: first.date, type: 'BUY', secid: null, asset_id: a.id, key: `asset:${a.id}`,
      qty: 0, price: 0, amount: first.value, fee: 0, note: 'Вложение, добавленное расчётом (первая оценка)', synthetic: true });
    notes.push({ key: `asset:${a.id}`, level: 'warn', message: `«${a.name}»: нет операций вложения — считаем, что на ${first.date.split('-').reverse().join('.')} вложено ${Math.round(first.value).toLocaleString('ru-RU')} ₽ (первая оценка). Добавьте вложения, чтобы прибыль и доходность считались точнее.` });
  }
  const allTx = seeded.length ? [...src, ...seeded].sort(cmpTx) : src;
  for (const p of book.portfolios) {
    const rows = allTx.filter((t) => t.portfolio_id === p.id);
    let cash = 0, added = 0, debt = 0;
    for (let i = 0; i < rows.length; i++) {
      let t = rows[i];
      if (t.type === 'DEPOSIT' && debt > 0.005) {
        const a = absAmt(t), repay = Math.min(debt, a);
        debt -= repay;
        t = { ...t, amount: a - repay, repaid: repay };
      }
      if (!(t.type === 'DEPOSIT' && t.repaid && t.amount <= 0.005 && !feeOf(t))) out.push(t);
      cash += (SIGN[t.type] || 0) * absAmt(t) - feeOf(t);
      if ((i === rows.length - 1 || rows[i + 1].date !== t.date) && cash < -0.5) {
        out.push({ id: -(out.length + 1), portfolio_id: p.id, date: t.date, type: 'DEPOSIT', secid: null, asset_id: null, qty: 0, price: 0,
          amount: -cash, fee: 0, note: 'Пополнение, добавленное расчётом', key: null, synthetic: true });
        added += -cash;
        debt += -cash;
        cash = 0;
      }
    }
    const rub = (x) => Math.round(x).toLocaleString('ru-RU');
    if (debt > 0.5) notes.push({ key: null, level: 'warn', message: `В портфеле «${p.name}» не хватало денег на операции — недостающие ${rub(debt)} ₽ считаются внесёнными в даты операций. Добавьте пополнения для точного расчёта.` });
    else if (added > 0.5) notes.push({ key: null, level: 'info', message: `В портфеле «${p.name}» пополнения внесены позже покупок — для расчёта они отнесены к дате покупки (${rub(added)} ₽).` });
  }
  return { tx: out.sort(cmpTx), notes };
}

function ctxOf(book, market, today) {
  today = today || market?.today || D.todayIso();
  let byM = _ctx.get(book);
  if (!byM) { byM = new WeakMap(); _ctx.set(book, byM); }
  const mk = market || {};
  let byT = byM.get(mk);
  if (!byT) { byT = new Map(); byM.set(mk, byT); }
  if (byT.has(today)) return byT.get(today);
  const c = buildCtx(book, market || {}, today);
  byT.set(today, c);
  return c;
}

function buildCtx(book, market, today) {
  const { tx: txAll, notes } = withImplicitDeposits({ ...book, tx: L.applySplits(book.tx, market.splits) }, today);
  const tx = txAll;
  const vals = book.valuations.filter((v) => v.date <= today);
  const quotes = market.quotes || {}, meta = market.meta || {};
  const assetById = new Map(book.assets.map((a) => [a.id, a]));
  const pfById = new Map(book.portfolios.map((p) => [p.id, p]));
  const { positions, cash } = L.positions(tx, { valuations: vals });
  const from12 = addDays(today, -365);
  const income12 = new Map(), incomeAll = new Map(), bought = new Map(), lastInc = new Map();
  for (const t of tx) {
    if (!t.key) continue;
    if (INCOME.has(t.type)) {
      incomeAll.set(t.key, (incomeAll.get(t.key) || 0) + absAmt(t));
      if (t.date > from12) income12.set(t.key, (income12.get(t.key) || 0) + absAmt(t));
      lastInc.set(t.key, t.date);
    } else if (t.type === 'BUY') bought.set(t.key, (bought.get(t.key) || 0) + absAmt(t) + feeOf(t));
  }
  const rows = positions.map((p) => {
    const nonMarket = !!p.nonMarket;
    const asset = nonMarket ? assetById.get(p.assetId) : null;
    const q = nonMarket ? null : quotes[p.secid];
    const m = nonMarket ? null : meta[p.secid];
    const price = nonMarket ? null : q && Number.isFinite(q.price) ? q.price : null;
    const value = nonMarket ? p.value : price != null ? p.qty * price : null;
    const open = nonMarket ? p.value > 1e-9 || p.invested > 1e-9 : p.qty > 1e-9;
    const unrealized = open && value != null ? value - p.invested : open ? null : 0;
    const dayChange = !nonMarket && open && q && q.change != null ? p.qty * q.change : 0;
    const totalPnl = unrealized == null ? null : unrealized + p.realized + p.income;
    const base = bought.get(p.key) || p.invested;
    return {
      key: p.key, secid: p.secid || null, assetId: nonMarket ? p.assetId : null,
      portfolioId: nonMarket ? asset?.portfolio_id ?? null : null,
      name: nonMarket ? asset?.name || p.key : q?.name || m?.name || p.secid,
      class: nonMarket ? asset?.class || 'other' : m?.class || 'other',
      sector: nonMarket ? CLASS_LABELS[asset?.class] || 'Другое' : m?.sector || null,
      issuer: nonMarket ? asset?.name || p.key : m?.issuer || q?.name || p.secid,
      qty: p.qty, price, avgCost: nonMarket ? null : p.avgCost,
      dayChange, dayChangePct: !nonMarket && q?.changePct != null && open ? q.changePct : null,
      value: open ? value : 0, share: null, invested: p.invested,
      unrealized, unrealizedPct: unrealized != null && p.invested > 0 ? unrealized / p.invested : null,
      realized: p.realized, income: p.income,
      totalPnl, totalPnlPct: totalPnl != null && base > 0 ? totalPnl / base : null,
      income12m: income12.get(p.key) || 0, incomeYield: null,
      noValuation: nonMarket ? !p.valued : false, noPrice: !nonMarket && open && price == null, open, bought: base,
    };
  });
  const total = sum(rows.filter((r) => r.open), (r) => r.value) + cash;
  for (const r of rows) {
    if (!r.open) continue;
    r.share = total && r.value != null ? r.value / total : null;
    r.incomeYield = r.value > 0 ? r.income12m / r.value : null;
  }
  const flows = L.externalFlows(tx);
  const netIn = sum(flows, (f) => f.amount);
  let _hist = null;
  return {
    today, splits: market.splits, txAll, tx, vals, rows, cash, total, flows, netIn, notes, assetById, pfById, from12, income12, incomeAll, lastInc,
    get hist() {
      _hist ??= L.valueHistory(txAll, market.prices || { dates: [], cols: {} }, { valuations: vals });
      return _hist;
    },
  };
}

function cashRow(c) {
  return {
    key: 'cash', secid: null, assetId: null, portfolioId: null, name: 'Деньги', class: 'cash', sector: 'Деньги', issuer: null,
    qty: null, price: null, avgCost: null, dayChange: 0, dayChangePct: null, value: c.cash, share: c.total ? c.cash / c.total : null,
    invested: c.cash, unrealized: null, unrealizedPct: null, realized: 0, income: 0, totalPnl: null, totalPnlPct: null,
    income12m: 0, incomeYield: null, noValuation: false, noPrice: false, open: true,
  };
}

// ================================================================== активы
/**
 * Строки активов на дату today (по умолчанию market.today): открытые позиции (рыночные и нерыночные) и строка «Деньги»
 * (key: 'cash'). opts.includeClosed — добавить закрытые позиции (open: false, value 0).
 * totalPnl = нереализованный + реализованный + доходы (купоны, дивиденды, INCOME); totalPnlPct — к сумме всех покупок.
 * Поля сверх контракта: portfolioId (нерыночные), sector, issuer, realized, income, noPrice, open, bought.
 */
export function holdings(book, market, today, { includeClosed = false } = {}) {
  const c = ctxOf(book, market, today);
  const rows = c.rows.filter((r) => r.open || includeClosed).map((r) => ({ ...r }));
  rows.sort((a, b) => (b.value || 0) - (a.value || 0));
  if (Math.abs(c.cash) > 0.005 || rows.length) rows.push(cashRow(c));
  return rows;
}

/**
 * Итоги строк holdings(): value — сумма стоимостей (с деньгами; = overview.value), invested / unrealized / totalPnl —
 * по позициям без денег (позиции без цены не входят), dayChange, income12m, noPriceCount — позиций без цены.
 */
export function holdingsTotals(rows) {
  const pos = (rows || []).filter((r) => r.key !== 'cash');
  return {
    value: sum(rows || [], (r) => r.value),
    invested: sum(pos, (r) => r.invested),
    unrealized: sum(pos, (r) => r.unrealized),
    totalPnl: sum(pos, (r) => r.totalPnl),
    dayChange: sum(pos, (r) => r.dayChange),
    income12m: sum(pos, (r) => r.income12m),
    noPriceCount: pos.filter((r) => r.noPrice).length,
  };
}

// ================================================================== цели
function goalsOf(book, c) {
  const pfValue = new Map();
  for (const p of book.portfolios) {
    const sub = { ...book, portfolios: [p], tx: L.applySplits(book.tx.filter((t) => t.portfolio_id === p.id), c.splits) };
    const { positions, cash } = L.positions(withImplicitDeposits(sub, c.today).tx, { valuations: c.vals });
    let v = cash;
    for (const r of positions) {
      if (r.nonMarket) v += r.value;
      else { const row = c.rows.find((x) => x.key === r.key); if (row && row.price != null) v += r.qty * row.price; }
    }
    pfValue.set(p.id, v);
  }
  const inc = book.portfolios.map((p) => p.goals?.income_month).filter((x) => x > 0);
  const ret = book.portfolios.filter((p) => p.goals?.return_year != null);
  const wsum = sum(ret, (p) => Math.max(pfValue.get(p.id) || 0, 0));
  const retTarget = !ret.length ? null : wsum > 0 ? sum(ret, (p) => p.goals.return_year * Math.max(pfValue.get(p.id) || 0, 0)) / wsum
    : sum(ret, (p) => p.goals.return_year) / ret.length;
  return { income: inc.length ? sum(inc) : null, ret: retTarget };
}

// ================================================================== обзор
/**
 * Итоги по книге. profit = стоимость − внесено нетто; profitPct = profit / внесено нетто; xirr — по внешним потокам
 * (backtest.xirr), null при нехватке цен или потоков; passive12m — купоны, дивиденды и прочие доходы за 365 дней до
 * today (до налога); passiveYield = passive12m / стоимость. Цели по набору портфелей: доход — сумма целей портфелей,
 * доходность — средняя цель, взвешенная по стоимости портфелей. actual дохода — passiveMonthAvg, доходности — xirr.
 * Поля сверх контракта: netIn, cash.
 */
export function overview(book, market, today) {
  const c = ctxOf(book, market, today);
  const open = c.rows.filter((r) => r.open);
  const warnings = [...(market?.warnings || []), ...c.notes];
  const noPrice = open.filter((r) => r.noPrice);
  for (const r of open) if (r.noValuation) warnings.push({ key: r.key, message: `«${r.name}»: нет оценки стоимости — учитывается по вложенной сумме.` });
  const value = c.total;
  const dayChange = sum(open, (r) => r.dayChange);
  const profit = value - c.netIn;
  let irr = null;
  if (!noPrice.length && c.flows.length) {
    const fl = c.flows.map((f) => ({ date: f.date, amount: -f.amount }));
    fl.push({ date: c.today, amount: value });
    if (fl[0].date < c.today) irr = fin(xirr(fl));
  } else if (noPrice.length) {
    warnings.push({ key: null, message: `Нет цены для ${noPrice.map((r) => r.secid).join(', ')} — стоимость и доходность занижены, XIRR не рассчитан.` });
  }
  const passive12m = sum(c.tx.filter((t) => INCOME.has(t.type) && t.date > c.from12), absAmt);
  const g = goalsOf(book, c);
  const passiveMonthAvg = passive12m / 12;
  const issuers = new Set(open.map((r) => r.issuer).filter(Boolean));
  return {
    value, dayChange, dayChangePct: value - dayChange ? dayChange / (value - dayChange) : null,
    profit, profitPct: c.netIn > 0 ? profit / c.netIn : null, xirr: irr,
    passive12m, passiveMonthAvg, passiveYield: value > 0 ? passive12m / value : null,
    goals: {
      income: { target: g.income, actual: passiveMonthAvg, share: g.income ? passiveMonthAvg / g.income : null },
      return: { target: g.ret, actual: irr, share: g.ret && irr != null ? irr / g.ret : null },
    },
    // «Деньги» — такая же строка в таблице активов, поэтому и в счётчике шапки
    counts: { assets: open.length + (Math.abs(c.cash) > 0.005 || open.length ? 1 : 0), issuers: issuers.size, portfolios: book.portfolios.length },
    netIn: c.netIn, cash: c.cash, warnings,
  };
}

// ================================================================== динамика
function periodStart(period, today, first) {
  switch (period) {
    case '1M': return addMonths(today, -1);
    case '3M': return addMonths(today, -3);
    case '6M': return addMonths(today, -6);
    case 'YTD': return `${+today.slice(0, 4) - 1}-12-31`;
    case '1Y': return addMonths(today, -12);
    case '3Y': return addMonths(today, -36);
    default: return first;
  }
}

/** Значения ряда на даты (последнее известное не позже даты), до первой точки — null. */
function onDates(series, dates) {
  if (!series) return dates.map(() => null);
  let j = -1;
  return dates.map((d) => { while (j + 1 < series.dates.length && series.dates[j + 1] <= d) j++; return j < 0 ? null : series.values[j]; });
}

function windowCalc(h, cum, b, i0) {
  const n = h.dates.length;
  let i1 = n - 1;
  while (i1 > i0 && !Number.isFinite(h.value[i1])) i1--;
  const ret = Number.isFinite(h.twr[i1]) && Number.isFinite(h.twr[i0]) ? h.twr[i1] / h.twr[i0] - 1 : null;
  const result = Number.isFinite(h.value[i1]) && Number.isFinite(h.value[i0]) ? h.value[i1] - h.value[i0] - (cum[i1] - cum[i0]) : null;
  const bench = b && b[i0] && b[i1] ? b[i1] / b[i0] - 1 : null;
  return { ret, bench, gap: ret != null && bench != null ? ret - bench : null, result };
}

/**
 * Динамика книги за период. mode: "return" — TWR с начала периода (доля), "result" — накопленная прибыль ₽ с начала
 * периода (стоимость − стоимость на начало − пополнения нетто), "capital" — стоимость ₽ (+ invested — внесено нетто
 * нарастающим итогом с первой операции). benchmark (ключ market.bench; по умолчанию бенчмарк первого портфеля, иначе MCFTR):
 * return — изменение индекса; result/capital — те же пополнения, вложенные в индекс (стоимость на начало + потоки по индексу).
 * gapPp — periodReturn − benchReturn (доля, 0.023 = 2,3 п.п.). periods — {ret, bench, gap, result} по всем периодам.
 * Начало периода — последняя дата с известной стоимостью не позже даты начала (или первая дата истории).
 */
export function dynamics(book, market, { period = '1Y', benchmark, mode = 'return', today } = {}) {
  const c = ctxOf(book, market, today);
  const h = c.hist;
  const empty = { dates: [], portfolio: [], benchmark: [], invested: [], periodReturn: null, benchReturn: null, gapPp: null, resultRub: null,
    periods: {}, benchmarkKey: null, mode, period };
  if (!h.dates.length) return empty;
  const bKey = benchmark || book.portfolios[0]?.benchmark || 'MCFTR';
  const bSeries = market?.bench?.[bKey] || null;
  const b = bSeries ? onDates(bSeries, h.dates) : null;
  const cum = []; let acc = 0;
  for (const f of h.flows) { acc += f; cum.push(acc); }
  const idxFor = (p) => {
    const s = periodStart(p, c.today, h.dates[0]);
    let i0 = 0;
    for (let i = 0; i < h.dates.length && h.dates[i] <= s; i++) if (Number.isFinite(h.value[i])) i0 = i;
    while (i0 < h.dates.length - 1 && !Number.isFinite(h.value[i0])) i0++;
    return i0;
  };
  const periods = {};
  const firstD = h.dates[0], yearStart = `${c.today.slice(0, 4)}-01-01`;
  for (const p of PERIODS) {
    // период длиннее истории — null (кроме ALL и YTD при истории с начала текущего года)
    const longer = p !== 'ALL' && periodStart(p, c.today, firstD) < firstD && !(p === 'YTD' && firstD >= yearStart);
    periods[p] = longer ? null : windowCalc(h, cum, b, idxFor(p));
  }
  const i0 = idxFor(period);
  const dates = h.dates.slice(i0);
  const v0 = h.value[i0], t0 = h.twr[i0], c0 = cum[i0];
  const portfolio = [], bench = [], invested = [];
  let units = b && b[i0] ? v0 / b[i0] : null;
  for (let i = i0; i < h.dates.length; i++) {
    const v = h.value[i], ok = Number.isFinite(v);
    if (units != null && i > i0 && b[i]) units += h.flows[i] / b[i];
    const bv = units != null && b[i] ? units * b[i] : null;
    invested.push(cum[i]);
    if (mode === 'result') {
      portfolio.push(ok ? v - v0 - (cum[i] - c0) : null);
      bench.push(bv != null ? bv - v0 - (cum[i] - c0) : null);
    } else if (mode === 'capital') {
      portfolio.push(ok ? v : null);
      bench.push(bv);
    } else {
      portfolio.push(Number.isFinite(h.twr[i]) ? h.twr[i] / t0 - 1 : null);
      bench.push(b && b[i] && b[i0] ? b[i] / b[i0] - 1 : null);
    }
  }
  const w = windowCalc(h, cum, b, i0);
  return { dates, portfolio, benchmark: b ? bench : [], invested, periodReturn: w.ret, benchReturn: w.bench, gapPp: w.gap, resultRub: w.result,
    periods, benchmarkKey: bSeries ? bKey : null, mode, period };
}

// ================================================================== доходность по месяцам
/**
 * Доходность по месяцам: месяц — TWR месяца (конец месяца к концу прошлого; первый месяц — от первой операции),
 * год — произведение месяцев; goal — цель по доходности (средняя цель портфелей, взвешенная по стоимости), для неполного
 * года — (1 + цель)^(месяцев/12) − 1. ytd — доходность текущего года (null, если данных нет).
 */
export function monthlyReturns(book, market, today) {
  const c = ctxOf(book, market, today);
  const h = c.hist;
  const ends = new Map();
  for (let i = 0; i < h.dates.length; i++) if (Number.isFinite(h.twr[i])) ends.set(monthOf(h.dates[i]), h.twr[i]);
  const months = [...ends.keys()].sort();
  if (!months.length) return { years: [], ytd: null };
  const g = goalsOf(book, c).ret;
  const byYear = new Map();
  let prev = 1, gap = false;
  const firstM = months[0], lastM = monthOf(c.today) > months[months.length - 1] ? monthOf(c.today) : months[months.length - 1];
  for (let m = firstM; m <= lastM; m = addMonths(`${m}-01`, 1).slice(0, 7)) {
    const y = +m.slice(0, 4);
    if (!byYear.has(y)) byYear.set(y, { year: y, months: new Array(12).fill(null), monthsMerged: new Array(12).fill(false), total: null, goal: null, _n: 0 });
    const row = byYear.get(y);
    row._n++;
    if (ends.has(m)) {
      row.months[+m.slice(5, 7) - 1] = ends.get(m) / prev - 1;
      row.monthsMerged[+m.slice(5, 7) - 1] = gap;
      prev = ends.get(m);
      gap = false;
    } else gap = true;
  }
  const years = [...byYear.values()].map((r) => {
    const ms = r.months.filter((x) => x != null);
    const total = ms.length ? ms.reduce((a, x) => a * (1 + x), 1) - 1 : null;
    const goal = g == null ? null : r._n >= 12 ? g : (1 + g) ** (r._n / 12) - 1;
    return { year: r.year, months: r.months, monthsMerged: r.monthsMerged, total, goal };
  });
  const cur = years.find((y) => y.year === +c.today.slice(0, 4));
  return { years, ytd: cur ? cur.total : null };
}

// ================================================================== из чего сложилась прибыль
/**
 * Разложение прибыли: revaluation — нереализованная переоценка открытых позиций (рыночных и нерыночных), income — купоны,
 * дивиденды и прочие доходы, realized — результат продаж (с комиссиями сделок), feesTaxes — минус (FEE, TAX и комиссии
 * несделочных операций). total = сумма слагаемых (= стоимость − внесено нетто, если у всех бумаг есть цена).
 * byAsset — по позициям, включая закрытые: total = переоценка + реализованный + доходы, pct — к сумме покупок.
 */
export function profitBreakdown(book, market, today) {
  const c = ctxOf(book, market, today);
  const revaluation = sum(c.rows, (r) => (r.open ? r.unrealized : 0));
  const income = sum(c.tx.filter((t) => INCOME.has(t.type)), absAmt);
  const realized = sum(c.rows, (r) => r.realized);
  const feesTaxes = -sum(c.tx, (t) => (t.type === 'FEE' || t.type === 'TAX' ? absAmt(t) : 0) + (t.type === 'BUY' || t.type === 'SELL' ? 0 : feeOf(t)));
  const byAsset = c.rows.filter((r) => r.totalPnl != null).map((r) => ({ key: r.key, name: r.name, total: r.totalPnl, pct: r.totalPnlPct, open: r.open }))
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
  return { total: revaluation + income + realized + feesTaxes, revaluation, income, realized, feesTaxes, byAsset };
}

// ================================================================== прогноз выплат
/**
 * Прогноз пассивного дохода на months месяцев начиная с месяца today (события строго после today), до налога.
 * * Облигации — bondization: купоны (известная сумма — declared, неизвестная — последняя известная, forecast) и погашения
 *   номинала (type "principal": не входят в total и пассивный доход; в byMonth[].principal, byType.principal, upcoming
 *   и events — "principal" для частичных амортизаций, "maturity" для последней выплаты номинала), оферты — events "offer".
 *   Количество — текущее (позиция на today).
 * * Акции и фонды с записями в dividends.json: объявленные выплаты (declared; количество — на дату last_buy, если она уже
 *   прошла, иначе текущее; дата — payment_date, иначе record_date + 25 дн.), иначе прогноз — выплаты за последние 12 мес.
 *   со сдвигом на год (forecast), кроме попадающих в ±60 дн. от объявленной. events: last_buy, record, payment.
 * * Бумаги без свежих записей в dividends.json — по своим операциям DIVIDEND/COUPON за 12 мес.: сумма на бумагу ×
 *   текущее количество, со сдвигом на год (forecast).
 * * Нерыночные активы — операции INCOME (и DIVIDEND/COUPON) за 12 мес. со сдвигом на год, если актив не закрыт (forecast).
 * byMonth: {month, amount, coupons, dividends, funds, other, principal}; byType: {coupons, dividends, funds, other, principal};
 * bySource: [{key, name, months[], total}] по убыванию total; yield = total / стоимость книги.
 */
export function incomeForecast(book, market, today, months = 12) {
  const c = ctxOf(book, market, today);
  c.forecasts ??= new Map();
  if (!c.forecasts.has(months)) c.forecasts.set(months, forecastCalc(c, market, months));
  return c.forecasts.get(months);
}

function forecastCalc(c, market, months) {
  const t0 = c.today;
  const m0 = monthOf(t0);
  const monthList = Array.from({ length: months }, (_, k) => addMonths(`${m0}-01`, k).slice(0, 7));
  const end = addDays(addMonths(`${monthList[monthList.length - 1]}-01`, 1), -1);
  const inWin = (d) => d && d > t0 && d <= end;
  const upcoming = [], events = [];
  const open = c.rows.filter((r) => r.open);
  const typeFor = (r) => (r.class === 'bond' ? 'coupon' : r.class === 'share' ? 'dividend' : r.class === 'fund' ? 'fund' : 'other');
  const qtyAt = (key, d) => sum(c.tx.filter((t) => t.key === key && t.date <= d), (t) => (t.type === 'BUY' ? Number(t.qty) : t.type === 'SELL' ? -Number(t.qty) : 0));
  const pushPay = (r, date, type, amount, status) => { if (inWin(date) && amount > 0) upcoming.push({ date, key: r.key, name: r.name, cls: r.class, type, amount, status }); };
  const pushEv = (r, date, type) => { if (inWin(date)) events.push({ date, key: r.key, name: r.name, cls: r.class, type }); };
  const fromHistory = (r, perUnit) => {
    for (const t of c.tx) {
      if (t.key !== r.key || !INCOME.has(t.type) || t.date <= c.from12) continue;
      let amt = absAmt(t);
      if (perUnit) { const q = qtyAt(r.key, t.date); if (!(q > 0)) continue; amt = amt / q * r.qty; }
      const d = addDays(t.date, 365);
      pushPay(r, d, typeFor(r), amt, 'forecast');
      pushEv(r, d, r.class === 'bond' ? 'coupon' : 'payment');
    }
  };
  for (const r of open) {
    if (r.secid) {
      const cps = market?.coupons?.[r.secid];
      if (r.class === 'bond' && cps) {
        let lastKnown = null;
        for (const cp of cps) {
          if (cp.value != null) lastKnown = cp.value;
          if (!inWin(cp.date)) continue;
          const v = cp.value ?? lastKnown;
          if (v != null) pushPay(r, cp.date, 'coupon', v * r.qty, cp.value != null ? 'declared' : 'forecast');
          pushEv(r, cp.date, 'coupon');
        }
        const bz = market?.bonds?.[r.secid] || {};
        const am = bz.amortizations || [];
        am.forEach((a, i) => {
          if (!inWin(a.date) || a.value == null) return;
          const final = i === am.length - 1;
          upcoming.push({ date: a.date, key: r.key, name: r.name, type: 'principal', final, amount: a.value * r.qty, status: 'declared' });
          pushEv(r, a.date, final ? 'maturity' : 'principal');
        });
        for (const o of bz.offers || []) pushEv(r, o.date, 'offer');
        continue;
      }
      const divs = (market?.dividends?.[r.secid] || []).filter((d) => !d.cancelled && (d.currency || 'RUB') === 'RUB');
      if (divs.length) {
        const before = upcoming.length;
        const payDate = (d) => d.paymentDate || addDays(d.recordDate, 25);
        const declared = [];
        for (const d of divs) {
          const pd = payDate(d);
          if (!(pd > t0)) continue;
          const lbd = prevWeekday(d.exDate || d.recordDate);
          const q = lbd <= t0 ? qtyAt(r.key, lbd) : r.qty;
          if (inWin(pd)) declared.push(pd);
          if (q > 0) pushPay(r, pd, typeFor(r), d.value * q, 'declared');
          if (lbd > t0) pushEv(r, lbd, 'last_buy');
          pushEv(r, d.recordDate, 'record');
          pushEv(r, pd, 'payment');
        }
        for (const d of divs) {
          const pd = payDate(d);
          if (!(pd > c.from12 && pd <= t0)) continue;
          const proj = addDays(pd, 365);
          if (declared.some((x) => Math.abs(Date.parse(x) - Date.parse(proj)) <= 60 * DAY)) continue;
          pushPay(r, proj, typeFor(r), d.value * r.qty, 'forecast');
          pushEv(r, proj, 'payment');
        }
        if (upcoming.length > before) continue;   // записи есть, но устарели — прогноз по своим операциям
      }
      fromHistory(r, true);
    } else {
      fromHistory(r, false);
    }
  }
  upcoming.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : b.amount - a.amount));
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const FIELD = { coupon: 'coupons', dividend: 'dividends', fund: 'funds', other: 'other', principal: 'principal' };
  const byMonth = monthList.map((month) => ({ month, amount: 0, coupons: 0, dividends: 0, funds: 0, other: 0, principal: 0 }));
  const mIdx = new Map(monthList.map((m, i) => [m, i]));
  const src = new Map();
  const byType = { coupons: 0, dividends: 0, funds: 0, other: 0, principal: 0 };
  for (const u of upcoming) {
    const i = mIdx.get(monthOf(u.date));
    if (i === undefined) continue;
    const f = FIELD[u.type];
    byMonth[i][f] += u.amount;
    byType[f] += u.amount;
    if (u.type === 'principal') continue;
    byMonth[i].amount += u.amount;
    if (!src.has(u.key)) src.set(u.key, { key: u.key, name: u.name, months: new Array(months).fill(0), total: 0 });
    const s = src.get(u.key);
    s.months[i] += u.amount;
    s.total += u.amount;
  }
  const total = sum(byMonth, (m) => m.amount);
  return {
    total, monthAvg: months ? total / months : 0, yield: c.total > 0 ? total / c.total : null, byMonth, byType,
    bySource: [...src.values()].sort((a, b) => b.total - a.total),
    received12m: sum(c.tx.filter((t) => INCOME.has(t.type) && t.date > c.from12), absAmt),
    upcoming, events,
  };
}

// ================================================================== структура
function groupShares(items, total, label) {
  const m = new Map();
  for (const it of items) {
    const k = label(it) || 'Другое';
    const g = m.get(k) || { name: k, value: 0, count: 0 };
    g.value += it.value; g.count++;
    m.set(k, g);
  }
  return [...m.values()].map((g) => ({ ...g, share: total ? g.value / total : null })).sort((a, b) => b.value - a.value);
}

/**
 * Структура книги (доли от всей стоимости, включая деньги ≥ 0; позиции без цены не учитываются).
 * classes — по классам (CLASS_LABELS, + «Деньги»); sectors — только биржевые бумаги, доли от их суммы (акции — сектор
 * T-Invest, облигации — государственные/корпоративные, фонды — «Фонды: подкласс RusETFs»); issuers — эмитенты бумаг и
 * нерыночные активы (без денег); concentration — по эмитентам: top1, доля топ-5, HHI = Σ доля²;
 * incomeBearingShare — доля активов, приносивших доход за 12 мес. или с выплатами в прогнозе (облигации, вклады — всегда);
 * idleCashShare — доля денег.
 */
export function structure(book, market, today) {
  const c = ctxOf(book, market, today);
  const items = c.rows.filter((r) => r.open && r.value > 0);
  const cash = Math.max(c.cash, 0);
  const total = sum(items, (r) => r.value) + cash;
  const classes = groupShares(items, total, (r) => r.class).map((g) => ({ class: g.name, label: CLASS_LABELS[g.name] || g.name, value: g.value, share: g.share, count: g.count }));
  if (cash > 0) classes.push({ class: 'cash', label: CLASS_LABELS.cash, value: cash, share: total ? cash / total : null, count: 1 });
  classes.sort((a, b) => b.value - a.value);
  const mk = items.filter((r) => r.secid);
  const mkTotal = sum(mk, (r) => r.value);
  const sectors = groupShares(mk, mkTotal, (r) => r.sector);
  const issuers = groupShares(items, total, (r) => r.issuer);
  const top = issuers[0];
  const fc = incomeForecast(book, market, today);
  const paying = new Set(fc.upcoming.filter((u) => u.type !== 'principal').map((u) => u.key));
  const bearing = sum(items.filter((r) => r.income12m > 0 || paying.has(r.key) || r.class === 'bond' || r.class === 'deposit'), (r) => r.value);
  return {
    classes, sectors, issuers,
    concentration: { top1: top ? { name: top.name, share: top.share } : null, top5share: sum(issuers.slice(0, 5), (g) => g.share), hhi: sum(issuers, (g) => g.share ** 2) },
    incomeBearingShare: total ? bearing / total : null, idleCashShare: total ? cash / total : null,
  };
}

// ================================================================== операции
const PRINCIPAL_NOTE = /погаш|амортиз/i;

/**
 * Операции книги с фильтрами: types — массив типов (null — все), period — "all" | "YYYY" | "YYYY-MM", keys — массив ключей
 * (тикер / 'asset:<id>'; null — все), market — необязательно, для названий бумаг.
 * rows — по убыванию даты (и id), с полями name (бумага / актив / '') и portfolio (название). totals: bought (покупки с
 * комиссией), sold (продажи, выручка до комиссии), income (купоны, дивиденды, INCOME), principal (продажи с пометкой
 * «погашение»/«амортизация» в note — возврат номинала, входит и в sold), deposits, withdrawals, fees (FEE + комиссии всех
 * операций), taxes. counts: buy, sell, income, other. periods — доступные годы и месяцы (по убыванию) по операциям книги.
 */
export function transactionsView(book, { types = null, period = 'all', keys = null, market = null } = {}) {
  const pf = new Map(book.portfolios.map((p) => [p.id, p.name]));
  const an = new Map(book.assets.map((a) => [a.id, a.name]));
  const ty = types && types.length ? new Set(types) : null;
  const ks = keys && keys.length ? new Set(keys) : null;
  const per = !period || period === 'all' ? null : String(period);
  const rows = book.tx.filter((t) => (!ty || ty.has(t.type)) && (!ks || ks.has(t.key)) && (!per || t.date.startsWith(per)))
    .map((t) => ({ ...t, name: t.secid ? market?.quotes?.[t.secid]?.name || market?.meta?.[t.secid]?.name || t.secid : t.asset_id != null ? an.get(t.asset_id) || `#${t.asset_id}` : '',
      portfolio: pf.get(t.portfolio_id) || '' }))
    .sort((a, b) => -cmpTx(a, b));
  const totals = { bought: 0, sold: 0, income: 0, principal: 0, deposits: 0, withdrawals: 0, fees: 0, taxes: 0 };
  const counts = { buy: 0, sell: 0, income: 0, other: 0 };
  for (const t of rows) {
    const a = absAmt(t);
    totals.fees += feeOf(t);
    if (t.type === 'BUY') { totals.bought += a + feeOf(t); counts.buy++; }
    else if (t.type === 'SELL') { totals.sold += a; counts.sell++; if (PRINCIPAL_NOTE.test(t.note || '')) totals.principal += a; }
    else if (INCOME.has(t.type)) { totals.income += a; counts.income++; }
    else {
      counts.other++;
      if (t.type === 'DEPOSIT') totals.deposits += a;
      else if (t.type === 'WITHDRAW') totals.withdrawals += a;
      else if (t.type === 'FEE') totals.fees += a;
      else if (t.type === 'TAX') totals.taxes += a;
    }
  }
  const ps = new Set();
  for (const t of book.tx) { ps.add(t.date.slice(0, 4)); ps.add(t.date.slice(0, 7)); }
  return { rows, totals, counts, periods: [...ps].sort().reverse() };
}

// ================================================================== комиссии и налоги
/**
 * Комиссии и налоги из операций: tradeFees — комиссии сделок (fee у BUY/SELL), fees — операции FEE и комиссии прочих
 * операций, taxes — операции TAX. byYear / byMonth (по возрастанию) / byPortfolio ({id, name, …}). Расчёта НДФЛ нет.
 */
export function feesTaxes(book) {
  const blank = () => ({ tradeFees: 0, fees: 0, taxes: 0, total: 0 });
  const y = new Map(), m = new Map(), p = new Map(book.portfolios.map((x) => [x.id, { id: x.id, name: x.name, ...blank() }]));
  const add = (map, k, init, f, v) => { if (!v) return; if (!map.has(k)) map.set(k, init()); const o = map.get(k); o[f] += v; o.total += v; };
  for (const t of book.tx) {
    const parts = [];
    if (t.type === 'BUY' || t.type === 'SELL') parts.push(['tradeFees', feeOf(t)]);
    else parts.push(['fees', feeOf(t)]);
    if (t.type === 'FEE') parts.push(['fees', absAmt(t)]);
    if (t.type === 'TAX') parts.push(['taxes', absAmt(t)]);
    for (const [f, v] of parts) {
      add(y, t.date.slice(0, 4), () => ({ year: +t.date.slice(0, 4), ...blank() }), f, v);
      add(m, t.date.slice(0, 7), () => ({ month: t.date.slice(0, 7), ...blank() }), f, v);
      if (p.has(t.portfolio_id)) add(p, t.portfolio_id, blank, f, v);
    }
  }
  const byKey = (a, b) => (a < b ? -1 : 1);
  const total = blank();
  for (const o of y.values()) for (const k of Object.keys(total)) total[k] += o[k];
  return {
    total,
    byYear: [...y.keys()].sort(byKey).map((k) => y.get(k)),
    byPortfolio: [...p.values()],
    byMonth: [...m.keys()].sort(byKey).map((k) => m.get(k)),
  };
}
