/**
 * Скринеры акций, фондов и облигаций (web/CONTRACT.md, раздел «Скринеры»). Данные считает сборщик
 * (public/data/*.json), здесь — только склейка файлов, фильтр и сортировка; расчётов нет.
 * Проценты — доли (0.12 = 12 %): поля T-Invest и RusETFs, которые приходят в процентах, делятся на 100.
 */
import { getCached, DEFAULT_DATA_BASE } from './data.js';
import { currentMetrics } from './issuers.js';

// Русские названия секторов T-Invest (как SECTOR_LABELS в core/data/public_data.py); неизвестные — как есть
export const SECTOR_LABELS = {
  financial: 'Финансы', energy: 'Энергетика', materials: 'Сырьё', industrials: 'Промышленность',
  utilities: 'Электроэнергетика', telecom: 'Телеком', it: 'ИТ', consumer: 'Потребительский',
  health_care: 'Здравоохранение', real_estate: 'Недвижимость', other: 'Другое', ecomaterials: 'Экоматериалы',
  green_energy: 'Зелёная энергетика', green_buildings: 'Зелёное строительство', electrocars: 'Электромобили',
};
export const BOND_TYPES = { TQOB: 'ОФЗ', TQCB: 'Корпоративная' };

const RISK = [
  { key: 'cagr', label: 'Доходность, % год. (CAGR)', type: 'pct', group: 'Риск и доходность' },
  { key: 'volatility', label: 'Волатильность', type: 'pct', group: 'Риск и доходность' },
  { key: 'max_drawdown', label: 'Макс. просадка', type: 'pct', group: 'Риск и доходность' },
  { key: 'sharpe', label: 'Шарп', type: 'num', group: 'Риск и доходность' },
  { key: 'sortino', label: 'Сортино', type: 'num', group: 'Риск и доходность' },
  { key: 'score', label: 'Рейтинг (0–100)', type: 'num', group: 'Риск и доходность' },
];
const ID = [
  { key: 'secid', label: 'Тикер', type: 'text', group: 'Бумага' },
  { key: 'name', label: 'Название', type: 'text', group: 'Бумага' },
];

export const COLUMNS = {
  stocks: [
    ...ID,
    { key: 'sector', label: 'Сектор', type: 'text', group: 'Бумага' },
    ...RISK,
    { key: 'pe', label: 'P/E', type: 'num', group: 'Мультипликаторы' },
    { key: 'pb', label: 'P/B', type: 'num', group: 'Мультипликаторы' },
    { key: 'ps', label: 'P/S', type: 'num', group: 'Мультипликаторы' },
    { key: 'ev_ebitda', label: 'EV/EBITDA', type: 'num', group: 'Мультипликаторы' },
    { key: 'nd_ebitda', label: 'Чистый долг / EBITDA', type: 'num', group: 'Мультипликаторы' },
    { key: 'roe', label: 'ROE', type: 'pct', group: 'Мультипликаторы' },
    { key: 'dividend_yield', label: 'Див. доходность (12 мес.)', type: 'pct', group: 'Мультипликаторы' },
  ],
  funds: [
    ...ID,
    { key: 'issuer', label: 'Управляющая компания', type: 'text', group: 'Фонд' },
    { key: 'fund_type', label: 'Тип фонда', type: 'text', group: 'Фонд' },
    { key: 'asset_class', label: 'Класс активов', type: 'text', group: 'Фонд' },
    { key: 'strategy', label: 'Стратегия', type: 'text', group: 'Фонд' },
    { key: 'commission', label: 'Комиссия, % год.', type: 'pct', group: 'Фонд' },
    { key: 'aum_rub', label: 'СЧА', type: 'rub', group: 'Фонд' },
    { key: 'bench_doc', label: 'Бенчмарк', type: 'text', group: 'Фонд' },
    { key: 'td_1y', label: 'TD за год', type: 'pct', group: 'Фонд' },
    { key: 'te_1y', label: 'TE за год', type: 'pct', group: 'Фонд' },
    // доходность подряд: пай за 1/3/6/12 мес. (витрина ЦБ), затем годовая CAGR и риск (ISS)
    { key: 'ret_1m', label: 'Доходность пая за 1 мес. (ЦБ)', type: 'pct', group: 'Доходность' },
    { key: 'ret_3m', label: 'Доходность пая за 3 мес. (ЦБ)', type: 'pct', group: 'Доходность' },
    { key: 'ret_6m_cbr', label: 'Доходность пая за 6 мес. (ЦБ)', type: 'pct', group: 'Доходность' },
    { key: 'ret_12m', label: 'Доходность пая за 12 мес. (ЦБ)', type: 'pct', group: 'Доходность' },
    ...RISK,
    { key: 'special', label: 'Примечания', type: 'text', group: 'Фонд' },
  ],
  bonds: [
    ...ID,
    { key: 'type', label: 'Тип', type: 'text', group: 'Бумага' },
    { key: 'face_currency', label: 'Валюта', type: 'text', group: 'Бумага' },
    { key: 'yield', label: 'Доходность к погашению/оферте', type: 'pct', group: 'Доходность' },
    { key: 'coupon_pct', label: 'Купон, % год.', type: 'pct', group: 'Доходность' },
    { key: 'coupon_freq', label: 'Купонов в год', type: 'num', group: 'Доходность' },
    { key: 'duration_days', label: 'Дюрация, дн.', type: 'num', group: 'Срок' },
    { key: 'maturity_date', label: 'Погашение', type: 'date', group: 'Срок' },
    { key: 'offer_date', label: 'Оферта', type: 'date', group: 'Срок' },
    { key: 'price_pct', label: 'Цена, % номинала', type: 'num', group: 'Торги' },
    { key: 'nkd', label: 'НКД', type: 'rub', group: 'Торги' },
    { key: 'volume_rub', label: 'Оборот за день', type: 'rub', group: 'Торги' },
    { key: 'listing_level', label: 'Уровень листинга', type: 'num', group: 'Торги' },
  ],
};

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};
const pct = (v) => { const x = num(v); return x === null ? null : x / 100; };
const positive = (v) => { const x = num(v); return x > 0 ? x : null; }; // СЧА и комиссия: ноль и меньше — нет данных
const baseDir = (base) => { const b = base || DEFAULT_DATA_BASE; return b.endsWith('/') ? b : b + '/'; };
const up = (s) => String(s || '').toUpperCase();

/** Файл сборщика или null (нет файла — колонки из него будут null, скринер работает). */
async function load(base, name, fetchImpl) {
  try {
    const j = await getCached(`${baseDir(base)}${name}.json`, fetchImpl, 'json', 2);
    return j && typeof j === 'object' ? j : null;
  } catch {
    return null;
  }
}
const byTicker = (json) => {
  const m = new Map();
  for (const r of Array.isArray(json && json.data) ? json.data : []) if (r && r.ticker) m.set(up(r.ticker), r);
  return m;
};
const risk = (it) => Object.fromEntries(RISK.map((c) => [c.key, num(it && it[c.key])]));
const logo = (t) => ({ logo: (t && t.logo) || null, logo_color: (t && t.logo_color) || null });

function statsOf(stats, cls) {
  const m = new Map();
  const items = stats && stats.items && typeof stats.items === 'object' ? stats.items : {};
  for (const [k, v] of Object.entries(items)) if (v && v.class === cls) m.set(up(k), v);
  return m;
}

function stocks(stats, shares, fund, iss) {
  const st = statsOf(stats, 'share');
  const ti = byTicker(shares);
  const fd = fund && fund.data && typeof fund.data === 'object' ? fund.data : {};
  // мультипликаторы — наш расчёт по МСФО (issuers.json); нет отчётности — пусто, T-Invest не подставляем
  const issBy = new Map();
  for (const it of Object.values((iss && iss.issuers) || {})) for (const t of it.tickers || []) issBy.set(up(t), it);
  // все акции T-Invest и все акции из рейтинга: бумага без 36 мес. истории остаётся с пустыми коэффициентами
  const ids = [...new Set([...st.keys(), ...ti.keys()])];
  return ids.map((secid) => {
    const t = ti.get(secid);
    const f = fd[secid] || {};
    const it = issBy.get(secid);
    const m = (it && currentMetrics(it)?.metrics) || {};
    return {
      secid, name: (t && t.name) || (st.get(secid) || {}).name || secid, ...logo(t),
      sector: t && t.sector ? SECTOR_LABELS[t.sector] || t.sector : null,
      ...risk(st.get(secid)),
      pe: m.pe ?? null, pb: m.pb ?? null, ps: m.ps ?? null, ev_ebitda: m.ev_ebitda ?? null, nd_ebitda: m.nd_ebitda ?? null,
      roe: m.roe ?? null, dividend_yield: pct(f.dividend_yield_ttm), issuer: it ? it.ticker : null,
    };
  });
}

// Категория фонда — по критериям работы «Индексные фонды России»: индексный = пассивная стратегия по ПДУ
// и рыночный индекс акций или облигаций Мосбиржи; фонды на индикаторы (денежный рынок, золото) и
// мультирыночный индекс — пассивные, но не индексные; «квазииндексные» — на индексы своих провайдеров.
const CATEGORY = { index: 'Индексный', quasi: 'Квазииндексный', passive_other: 'Пассивный', active: 'Активный' };
// RusETFs: торгуются только сформированные БПИФ; заблокированные (замороженные с 2022 г., FinEx) и закрытые — не показываем
// Фонды без стратегии в RusETFs и без строки в таблице ПДУ — классификация по описанию фонда
const MANUAL = {
  AKPP: 'Пассивный', SPRN: 'Пассивный',
  AMRH: 'Активный', AMVD: 'Активный', AMVY: 'Активный', BCSE: 'Активный', BOND: 'Активный', OFZS: 'Активный',
  RUFO: 'Активный', SBCB: 'Активный', SBRB: 'Активный', SECR: 'Активный', TITR: 'Активный', TOFZ: 'Активный',
  WFLO: 'Активный', WOFZ: 'Активный', WUSD: 'Активный', XSECUR: 'Активный',
};
const MANUAL_RE = /^(ЗПИФ|РСХБ|ТКБ|Замещающие)/i; // ОПИФ/ЗПИФ без биржевого тикера — активное управление
const LIVE = new Set(['Сформирован', 'Торгуется']);
const DEAD = new Set(['Заблокирован', 'Закрыт']);

/** Категория по витрине ЦБ: пассивная стратегия на рыночный индекс Мосбиржи — индексный, на индикатор
 * (RUSFAR, RUONIA, золото) или модельный портфель — пассивный, на индекс другого провайдера — квазииндексный. */
/** Бенчмарк по ПДУ — текст витрины ЦБ без лишних пробелов и маркеров списка. */
function benchText(c) {
  const t = c && c.index ? String(c.index).replace(/[•\n]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return t || null;
}

function cbrCategory(c) {
  if (!c || !c.strategy) return null;
  if (c.strategy !== 'пассивная') return 'Активный';
  const ix = c.index || '';
  if (/RUSFAR|RUONIA|Overnight|Funding\s+(Average\s+)?Rate|GLDRUB|золот|денежн|портфел|всепогод/i.test(ix)) return 'Пассивный';
  if (/мосбирж/i.test(ix) && !/доходъ|атон|мкб|cbonds/i.test(ix)) return 'Индексный';
  return 'Квазииндексный';
}

// УК: одно имя на компанию — без организационно-правовой формы, «УК», кавычек; бренды как у RusETFs
const UK_ALIAS = {
  'альфа-капитал': 'Альфа Капитал', 'атон-менеджмент': 'АТОН', 'ингосстрах - инвестиции': 'Ингосстрах',
  'мкб инвестиции': 'МКБ', 'контрада капитал': 'Контрада', 'солид менеджмент': 'Солид', 'финам менеджмент': 'Финам',
  'промсвязь': 'Промсвязь', 'рсхб управление активами': 'РСХБ', 'финстар капитал': 'Финстар', 'доходъ': 'ДоходЪ',
  'ааа управление капиталом': 'ААА', 'ак барс капитал': 'АК БАРС', 'бкс': 'БКС', 'первая': 'Первая',
  'доверительная': 'Доверительная', 'т-капитал': 'Т-Капитал', 'вим инвестиции': 'ВИМ Инвестиции', 'райффайзен': 'Райффайзен',
};
export function normUk(name) {
  if (!name) return null;
  let s = String(name).replace(/[«»"“”]/g, ' ').replace(/\((?:АО|ООО|ПАО)\)/g, ' ');
  s = s.replace(/^\s*(?:ООО|АО|ЗАО|ОАО|ПАО)\s+/i, '').replace(/\s+(?:ООО|АО)\s*$/i, '');
  s = s.replace(/^\s*(?:управляющая\s+компания|УК)\s+/i, '').replace(/\s+/g, ' ').trim();
  return UK_ALIAS[s.toLowerCase()] || s;
}

const CLASS_ALIAS = {
  'Фонд рыночных финансовых инструментов': null, 'Недвижимости': 'Недвижимость', 'Рентный': 'Недвижимость',
  'Смешанных инвестиций': 'Смешанные', 'Все активы': 'Смешанные', 'Акций': 'Акции', 'Товары': 'Драгметаллы',
};
const fundClass = (v) => (v in CLASS_ALIAS ? CLASS_ALIAS[v] : v || null);

function funds(stats, etfs, rus, trk, bench, cbr, aumf, zpif, flagsf, uknav, catf) {
  const cats = (catf && catf.funds) || {}; // класс активов по рэнкингу фондов (public/data/fund_categories.json)
  const un = (uknav && uknav.funds) || {}; // стоимость пая и СЧА с сайтов УК: СЧА и коэффициенты для ПИФ без биржевых данных
  // особые фонды (заблокированные активы, бывшие ОПИФ/БПИФ с иностранными активами) — по номеру правил ДУ
  const flags = (flagsf && flagsf.by_rules) || {};
  const special = (c) => [c && c.rules_no && flags[String(c.rules_no).slice(0, 4)] ? flags[String(c.rules_no).slice(0, 4)].label : null,
    c && c.income_payout ? 'С выплатой дохода' : null].filter(Boolean).join('; ') || null;
  const aum = (aumf && aumf.funds) || {};
  const zp = (zpif && zpif.items) || {}; // СЧА биржевых фондов из ISS (iNAV CAPITALIZATION) — приоритетнее RusETFs
  const st = statsOf(stats, 'fund');
  // TD/TE индексных фондов (fund_tracking.json) и категории (fund_benchmarks.json)
  const tr = new Map(((trk && trk.funds) || []).filter((f) => f && f.ticker).map((f) => [f.ticker, f]));
  const bm = new Map((Array.isArray(bench) ? bench : []).filter((b) => b && b.ticker).map((b) => [up(b.ticker), b]));
  const ti = byTicker(etfs);
  const ru = byTicker(rus);
  const dead = (id) => {
    const r = ru.get(id);
    const t = ti.get(id);
    return (r && DEAD.has(r.trade_status)) || /^finex/i.test((t && t.name) || (r && r.name) || '');
  };
  const cb = new Map(((cbr && cbr.funds) || []).filter((c) => c && c.isin).map((c) => [c.isin, c]));
  // фонды из рейтинга, справочника T-Invest и торгуемые БПИФ из RusETFs, кроме заблокированных и закрытых
  const ids = [...new Set([...st.keys(), ...ti.keys(), ...[...ru.entries()].filter(([, r]) => LIVE.has(r.trade_status)).map(([k]) => k)])]
    .filter((id) => !dead(id));
  const rows = ids.map((secid) => {
    const t = ti.get(secid);
    const r = ru.get(secid) || {};
    const b = bm.get(secid);
    const isin = (t && t.isin) || r.isin || (/^RU[0-9A-Z]{10}$/.test(secid) ? secid : null);
    const c = cb.get(isin);
    // тот же порядок источников в scripts/collect_fund_tracking.py (platform_commissions)
    const fee = positive(r.commission_pct) ?? positive(t && t.fixed_commission) ?? positive(c && c.fee_total_pct);
    // TD/TE — только индексным фондам; |TD| далеко от комиссии И слабая связь с индексом (R² < 0,95) — чужой индекс
    let p1 = (b && b.category === 'index' && ((tr.get(secid) || {}).periods || {})['1Y']) || {};
    if (Math.abs(num(p1.td_ann) ?? 0) - (fee ?? 0) / 100 > 0.05 && !(num(p1.r2) >= 0.95)) p1 = {};
    return {
      // название фонда — как в витрине ЦБ (если фонд там есть), иначе из T-Invest / RusETFs
      secid, name: (c && c.name) || (t && t.name) || r.name || (st.get(secid) || {}).name || secid, ...logo(t),
      bench_doc: benchText(c),
      issuer: normUk(r.issuer || (c && c.uk)), asset_class: cats[isin] || fundClass(r.asset_class),
      isin, special: special(c), fund_type: (c && c.type) || 'Биржевой', ret_1m: c ? num(c.ret_1m) : null, ret_3m: c ? num(c.ret_3m) : null, ret_6m_cbr: c ? num(c.ret_6m) : null, ret_12m: c ? num(c.ret_12m) : null,
      strategy: b && CATEGORY[b.category] ? CATEGORY[b.category]
        : cbrCategory(c) || (r.active_management === true ? 'Активный' : r.active_management === false ? 'Пассивный'
          // фонды денежного рынка следуют за индикатором (RUSFAR и т. п.) — пассивные, но не индексные
          : /репо|денежн|ликвидност/i.test(`${r.asset_class || ''} ${r.asset_subclass || ''} ${r.name || ''}`) ? 'Пассивный'
            : MANUAL[secid] || (MANUAL_RE.test((t && t.name) || r.name || (st.get(secid) || {}).name || '') ? 'Активный' : null)),
      commission: pct(fee), aum_rub: positive((aum[secid] || {}).aum_rub) ?? positive(r.aum_rub) ?? positive((un[isin] || {}).aum_rub),
      td_1y: num(p1.td_ann), te_1y: num(p1.te_ann),
      ...risk(st.get(secid)),
    };
  });
  // остальные ПИФ из витрины ЦБ (открытые, интервальные, закрытые и биржевые без котировок у нас) — без биржевых метрик
  const seen = new Set(rows.map((x) => x.isin).filter(Boolean));
  for (const c of (cbr && cbr.funds) || []) {
    if (!c || c.status !== 'Сформирован' || (c.isin && seen.has(c.isin))) continue;
    rows.push({
      secid: c.isin || `ПДУ ${c.rules_no}`, isin: c.isin, name: c.name || c.isin, no_quotes: true, bench_doc: benchText(c),
      issuer: normUk(c.uk), asset_class: cats[c.isin] || fundClass(c.category), special: special(c), fund_type: c.type, strategy: cbrCategory(c),
      commission: pct(c.fee_total_pct), aum_rub: positive((un[c.isin] || {}).aum_rub), td_1y: null, te_1y: null,
      ret_1m: num(c.ret_1m), ret_3m: num(c.ret_3m), ret_6m_cbr: num(c.ret_6m), ret_12m: num(c.ret_12m),
      // торгуемые на бирже ПИФ без рейтинга: коэффициенты по ценам ISS от 12 мес. (zpif_stats.json), без score
      ...risk(zp[c.isin] || un[c.isin]),
    });
  }
  return rows;
}

function bonds(file) {
  return (Array.isArray(file && file.data) ? file.data : []).filter((r) => r && r.secid).map((r) => ({
    secid: r.secid, name: r.name || r.secid, board: r.board || null, type: BOND_TYPES[r.board] || r.board || null,
    yield: num(r.yield), coupon_pct: num(r.coupon_pct), coupon_freq: num(r.coupon_freq),
    duration_days: num(r.duration_days), maturity_date: r.maturity_date || null, offer_date: r.offer_date || null,
    price_pct: num(r.price_pct), nkd: num(r.nkd), volume_rub: num(r.volume_rub), listing_level: num(r.listing_level),
    face_currency: r.face_currency || null,
  }));
}

/**
 * Данные скринера.
 * @param {'stocks'|'funds'|'bonds'} kind
 * @returns {Promise<{updated: string|null, source: string, columns: Array<{key, label, type, group}>,
 *   rows: Array<Object>}>}  updated — дата основного файла (symbol_stats.json; для облигаций — screener_bonds.json).
 *   Строки акций/фондов дополнительно несут logo / logo_color (для значка), облигаций — board.
 *   Нет файлов совсем — rows: [] (страница показывает пустое состояние).
 */
export async function loadScreener(kind, { base, fetchImpl } = {}) {
  if (!COLUMNS[kind]) throw new Error(`неизвестный скринер: ${kind}`);
  const columns = COLUMNS[kind];
  if (kind === 'bonds') {
    const f = await load(base, 'screener_bonds', fetchImpl);
    return { updated: (f && f.updated) || null, source: 'ISS MOEX', columns, rows: bonds(f) };
  }
  const names = kind === 'stocks' ? ['symbol_stats', 'tinvest_shares', 'fundamentals', 'issuers']
    : ['symbol_stats', 'tinvest_etfs', 'rusetfs_funds', 'fund_tracking', 'fund_benchmarks', 'cbr_funds', 'fund_aum', 'zpif_stats', 'fund_flags', 'uk_nav', 'fund_categories'];
  const [stats, a, b, c, d, e, g, z, fl, un, cat] = await Promise.all(names.map((n) => load(base, n, fetchImpl)));
  const rows = kind === 'stocks' ? stocks(stats, a, b, c) : funds(stats, a, b, c, d, e, g, z, fl, un, cat);
  const source = kind === 'stocks' ? 'ISS MOEX (расчёт FinServ), T-Invest API (дивиденды, сектор)'
    : 'ISS MOEX (расчёт FinServ), Банк России (витрина ПИФ), сайты управляющих компаний, RusETFs (rusetfs.com), T-Invest API';
  const updated = (stats && stats.updated) || (a && a.updated) || null;
  return { updated, source, columns, rows: sortRows(rows, 'secid', 'asc') };
}

/**
 * Фильтр строк (чистая функция). filters — объект {ключ: условие}:
 *   q: 'текст'           — подстрока в тикере или названии без учёта регистра;
 *   key: {min, max}      — диапазон включительно (числа или даты 'YYYY-MM-DD'); null в строке не проходит;
 *   key: [v1, v2]        — значение из списка (пустой список — без фильтра);
 *   key: 'значение'      — точное совпадение без учёта регистра.
 * Пустые условия (null, undefined, '') игнорируются.
 */
export function filterRows(rows, filters = {}) {
  const conds = Object.entries(filters || {}).filter(([, c]) => c !== null && c !== undefined && c !== ''
    && !(Array.isArray(c) && !c.length));
  return rows.filter((r) => conds.every(([k, c]) => {
    if (k === 'q') {
      const q = String(c).trim().toLowerCase();
      return !q || String(r.secid || '').toLowerCase().includes(q) || String(r.name || '').toLowerCase().includes(q);
    }
    const v = r[k];
    if (Array.isArray(c)) return c.includes(v);
    if (typeof c === 'object') {
      const lo = c.min ?? null;
      const hi = c.max ?? null;
      if (lo === null && hi === null) return true;
      if (v === null || v === undefined) return false;
      return (lo === null || v >= lo) && (hi === null || v <= hi);
    }
    return v !== null && v !== undefined && String(v).toLowerCase() === String(c).toLowerCase();
  }));
}

/**
 * Сортировка (чистая функция, новый массив, устойчивая): dir 'asc' | 'desc' (по умолчанию 'desc');
 * null — всегда в конце; строки — по русскому алфавиту.
 */
export function sortRows(rows, key, dir = 'desc') {
  const s = dir === 'asc' ? 1 : -1;
  return rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) => {
    const x = a[key];
    const y = b[key];
    const xn = x === null || x === undefined;
    const yn = y === null || y === undefined;
    if (xn || yn) return xn && yn ? i - j : xn ? 1 : -1;
    const c = typeof x === 'string' || typeof y === 'string' ? String(x).localeCompare(String(y), 'ru') : x - y;
    return c ? c * s : i - j;
  }).map(([r]) => r);
}
