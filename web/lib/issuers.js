/**
 * Эмитенты: отчётность МСФО из ГИР БО (public/data/issuers.json, сборщик scripts/collect_issuers.py) — периоды, LTM,
 * мультипликаторы (issuerMetrics из metrics.js) и скринер «Эмитенты». Контракт — web/CONTRACT.md, «Эмитенты».
 */
import { getCached, DEFAULT_DATA_BASE } from './data.js';
import { ISSUER_FLOW_FIELDS, issuerMetrics, ltm } from './metrics.js';
import { SECTOR_LABELS } from './sector-labels.js';

export const GIR_URL = 'https://bo.nalog.gov.ru';
const baseDir = (base) => { const b = base || DEFAULT_DATA_BASE; return b.endsWith('/') ? b : b + '/'; };
const ru = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '');

/** Файл эмитентов: {updated, source, url, issuers: [issuer…]}; нет файла — issuers: []. */
export async function loadIssuers({ base, fetchImpl } = {}) {
  let j = null;
  try {
    j = await getCached(`${baseDir(base)}issuers.json`, fetchImpl, 'json', 2);
  } catch { /* нет файла — пустой список */ }
  const map = (j && j.issuers && typeof j.issuers === 'object') ? j.issuers : {};
  const issuers = Object.values(map).filter((x) => x && x.inn).map((x) => ({ ...x, periods: Array.isArray(x.periods) ? x.periods : [] }));
  return { updated: (j && j.updated) || null, source: (j && j.source) || 'ГИР БО ФНС', url: GIR_URL, issuers };
}

const SUFFIX = { '-H1': ['1 пол.', 6], '-9M': ['9 мес.', 9], '-Q1': ['1 кв.', 3] };
// end — дата конца периода: у эмитента с нестандартным финансовым годом (Диасофт, год до 31 марта) подпись показывает её
const STD_END = { '': '12-31', '-H1': '06-30', '-9M': '09-30', '-Q1': '03-31' };
function periodLabel(key, end) {
  const y = key.slice(0, 4);
  const s = SUFFIX[key.slice(4)];
  const odd = end && STD_END[key.slice(4)] && (end.slice(5) !== STD_END[key.slice(4)] || end.slice(0, 4) !== y);
  if (odd) return s ? `${s[1]} мес. до ${ru(end)}` : `${y} (до ${end.slice(8, 10)}.${end.slice(5, 7)})`;
  return s ? `${s[0]} ${y}` : y;
}

/**
 * Периоды отчётности по возрастанию end + LTM на конец каждого промежуточного периода P года N, если есть год N−1
 * и тот же период N−1 (все status ok). price — prices[end] или null.
 */
export function issuerPeriods(issuer) {
  const ps = reported(issuer);
  // торгуются только префы: их цена не относится к обыкновенным акциям — капитализации нет
  const prices = (issuer && !issuer.pref_only && issuer.prices) || {};
  const by = new Map(ps.map((p) => [p.period, p]));
  const out = [];
  for (const p of ps) {
    const annual = p.months === 12;
    const price = p.end && Number.isFinite(prices[p.end]) ? prices[p.end] : null;
    out.push({ key: p.period, label: periodLabel(p.period, p.end), end: p.end, months: p.months, annual, status: p.status,
      issues: p.issues || [], note: p.note || null, url: p.url || null, values: p.values || {}, price, pref: prefAt(issuer, p.end) });
    if (annual) continue;
    const y = Number(p.period.slice(0, 4));
    const fy = by.get(String(y - 1));
    const prev = by.get(`${y - 1}${p.period.slice(4)}`);
    if (p.status === 'ok' && fy && fy.status === 'ok' && prev && prev.status === 'ok') {
      out.push({ key: `${p.period}-LTM`, label: `12 мес. до ${ru(p.end)}`, end: p.end, months: 12, annual: true,
        status: 'ok', issues: [], note: joinNotes(p, fy, prev), url: p.url || null, values: ltm(fy.values, p.values, interimOf(fy, prev)), price, pref: prefAt(issuer, p.end) });
    }
  }
  return out;
}

/**
 * Что вычитать из годового отчёта: restated — промежуточный период, пересчитанный эмитентом в периметре года (часть бизнеса продана).
 * Год выделил прекращённую деятельность (> 1 % прибыли), а промежуточный отчёт ещё нет — прибыль от продолжающейся несопоставима: null.
 */
function interimOf(fy, p) {
  const v = { ...p.values, ...p.restated };
  const [total, cont] = [fy.values.net_income_parent, fy.values.net_income_parent_continuing];
  const split = Number.isFinite(total) && Number.isFinite(cont) && Math.abs(total - cont) > 0.01 * Math.abs(total);
  if (split && v.net_income_parent === v.net_income_parent_continuing) v.net_income_parent_continuing = null;
  return v;
}

const joinNotes = (...ps) => [...new Set(ps.map((p) => p && p.note).filter(Boolean))].join('. ') || null;

/** Периоды с данными: проверенный период без единой суммы (отчёт раскрыт без форм) — не отчёт, LTM из него не строим. */
const hasData = (p) => Object.entries(p.values || {}).some(([k, v]) => Number.isFinite(v) && v !== 0 && k !== 'shares_mln' && k !== 'eps_basic');
const reported = (issuer) => ((issuer && issuer.periods) || []).filter((p) => p.status !== 'ok' || hasData(p));

// отдельный период = накопленный итог − предыдущий накопленный итог того же года: [ключ, подпись, из чего, что вычесть, месяцев]
const STANDALONE = [['-Q1', '1 кв.', '-Q1', null, 3], ['-Q2', '2 кв.', '-H1', '-Q1', 3], ['-Q3', '3 кв.', '-9M', '-H1', 3],
  ['-Q4', '4 кв.', '', '-9M', 3], ['-H1', '1 пол.', '-H1', null, 6], ['-H2', '2 пол.', '', '-H1', 6]];
// эти суммы не бывают отрицательными: минус после вычитания — статью в отчётах года классифицировали по-разному
const NON_NEGATIVE = ['revenue', 'lease_payments', 'capex', 'depreciation', 'dividends_paid'];

/**
 * Отдельные кварталы и полугодия (отчёты раскрывают суммы с начала года): строки как у issuerTable + {months, derived}.
 * Потоки — разность проверенных отчётов одного года, баланс — на конец периода. Выручка ≤ 0 (год пересчитан) — периода нет.
 */
export function issuerStandalone(issuer) {
  const ps = reported(issuer).filter((p) => p.status === 'ok');
  const by = new Map(ps.map((p) => [p.period, p]));
  const out = [];
  for (const y of new Set(ps.map((p) => p.period.slice(0, 4)))) {
    for (const [sfx, name, from, minus, months] of STANDALONE) {
      const cur = by.get(y + from);
      const prev = minus && by.get(y + minus);
      if (!cur || (minus && !prev)) continue;
      const values = { ...cur.values };
      if (prev) {
        const less = from ? { ...prev.values, ...prev.restated } : interimOf(cur, prev);
        for (const k of ISSUER_FLOW_FIELDS) {
          const [a, b] = [cur.values[k], less[k]];
          const v = Number.isFinite(a) && Number.isFinite(b) ? a - b : null;
          values[k] = v !== null && v < 0 && NON_NEGATIVE.includes(k) ? null : v;
        }
        values.eps_basic = null;
        if (cur.values.revenue > 0 && less.revenue > 0 && !values.revenue) continue;
      }
      const odd = cur.end && cur.end.slice(5) !== STD_END[from];
      out.push({ key: y + sfx, label: odd ? `${months} мес. до ${ru(cur.end)}` : `${name} ${y}`, end: cur.end, months, annual: false,
        derived: !!prev, status: 'ok', issues: [], note: joinNotes(cur, prev), url: cur.url || null, values, metrics: metricsOf({ values }) });
    }
  }
  return out.sort((a, b) => String(a.end).localeCompare(String(b.end)));
}

// у неполного периода — только то, что не зависит от длины периода и цены (маржи, долг)
const PARTIAL = ['net_debt', 'ebitda', 'ebitda_margin', 'operating_margin', 'net_margin', 'debt_equity', 'fcf'];
function metricsOf(p) {
  const m = issuerMetrics(p.values, p.annual ? p.price : null, p.pref);
  if (p.annual) return m;
  return Object.fromEntries(Object.keys(m).map((k) => [k, PARTIAL.includes(k) ? m[k] : null]));
}

/** Привилегированные на дату (end) или последняя цена (end = null): {shares_mln, price} | null. */
function prefAt(issuer, end) {
  const pr = issuer && issuer.pref;
  if (!pr || !pr.shares_mln) return null;
  const price = end ? (pr.prices || {})[end] : pr.last_price;
  return Number.isFinite(price) ? { shares_mln: pr.shares_mln, price } : null;
}

/** Таблица «показатель × период»: [{key, label, annual, status, issues, values, metrics}]. */
export function issuerTable(issuer) {
  return issuerPeriods(issuer).map((p) => ({ key: p.key, label: p.label, end: p.end, annual: p.annual, url: p.url, note: p.note || null,
    status: p.status, issues: p.issues, values: p.values, metrics: metricsOf(p) }));
}

/**
 * Последний годовой/LTM период со status ok при известной последней цене: {period, label, metrics, values, shares_end} | null.
 * В последнем отчёте нет числа акций — берётся последнее раскрытое (shares_end — его дата, она же в подписи).
 */
export function currentMetrics(issuer) {
  if (!issuer || !Number.isFinite(issuer.last_price)) return null;
  const ps = issuerPeriods(issuer).filter((p) => p.annual && p.status === 'ok' && p.end);
  // LTM и год с одним концом невозможны; при равном end LTM идёт после своего периода — берём последний
  const p = ps.sort((a, b) => String(a.end).localeCompare(String(b.end))).at(-1);
  if (!p) return null;
  const known = Number.isFinite(p.values.shares_mln) ? null
    : reported(issuer).filter((x) => x.status === 'ok' && x.end <= p.end && x.values.shares_mln > 0)
      .sort((a, b) => a.end.localeCompare(b.end)).at(-1);
  const values = known ? { ...p.values, shares_mln: known.values.shares_mln } : p.values;
  const label = p.label + (known && !issuer.pref_only ? ` · акции на ${ru(known.end)}` : '');
  return { period: p.key, label, values, shares_end: known ? known.end : null,
    metrics: issuerMetrics(values, issuer.pref_only ? null : issuer.last_price, prefAt(issuer, null)) };
}

/** Эмитент по ИНН или любому тикеру. */
export function findIssuer(issuers, tickerOrInn) {
  const q = String(tickerOrInn || '').trim().toUpperCase();
  if (!q) return null;
  return (issuers || []).find((x) => x.inn === q || (x.tickers || []).includes(q) || x.ticker === q) || null;
}

const G = { mult: 'Мультипликаторы', prof: 'Рентабельность', debt: 'Долг', rep: 'Отчётность' };
export const ISSUER_COLUMNS = [
  { key: 'ticker', label: 'Тикер', type: 'text', group: 'Эмитент' },
  { key: 'name', label: 'Эмитент', type: 'text', group: 'Эмитент' },
  { key: 'sector', label: 'Сектор', type: 'text', group: 'Эмитент' },
  { key: 'period_label', label: 'Период', type: 'text', group: G.rep },
  { key: 'market_cap', label: 'Капитализация, млн руб.', type: 'num', group: G.mult },
  { key: 'pe', label: 'P/E', type: 'num', group: G.mult },
  { key: 'pb', label: 'P/B', type: 'num', group: G.mult },
  { key: 'ps', label: 'P/S', type: 'num', group: G.mult },
  { key: 'ev_ebitda', label: 'EV/EBITDA', type: 'num', group: G.mult },
  { key: 'fcf_yield', label: 'Доходность FCF', type: 'pct', group: G.mult },
  { key: 'payback_years', label: 'Окупаемость по FCF, лет', type: 'num', group: G.mult },
  { key: 'roe', label: 'ROE', type: 'pct', group: G.prof },
  { key: 'roa', label: 'ROA', type: 'pct', group: G.prof },
  { key: 'roic', label: 'ROIC', type: 'pct', group: G.prof },
  { key: 'ebitda_margin', label: 'Рентабельность EBITDA', type: 'pct', group: G.prof },
  { key: 'operating_margin', label: 'Операционная маржа', type: 'pct', group: G.prof },
  { key: 'net_margin', label: 'Чистая маржа', type: 'pct', group: G.prof },
  { key: 'payout', label: 'Доля дивидендов в прибыли', type: 'pct', group: G.prof },
  { key: 'nd_ebitda', label: 'Чистый долг / EBITDA', type: 'num', group: G.debt },
  { key: 'debt_equity', label: 'Долг / капитал', type: 'num', group: G.debt },
  { key: 'net_debt', label: 'Чистый долг, млн руб.', type: 'num', group: G.debt },
  { key: 'lease', label: 'Аренда, млн руб.', type: 'num', group: G.debt },
  { key: 'revenue', label: 'Выручка, млн руб.', type: 'num', group: G.rep },
  { key: 'ebitda', label: 'EBITDA, млн руб.', type: 'num', group: G.rep },
  { key: 'net_income_parent_continuing', label: 'Чистая прибыль акционеров, млн руб.', type: 'num', group: G.rep },
];

function row(it, sharesInfo, label, metrics, values) {
  const t = sharesInfo.get(it.ticker) || {};
  return {
    inn: it.inn, ticker: it.ticker, secid: it.ticker, name: it.name, sector: it.sector ? SECTOR_LABELS[it.sector] || it.sector : null,
    logo: t.logo || null, logo_color: t.logo_color || null, period_label: label, ...metrics,
    revenue: values.revenue ?? null, net_income_parent_continuing: values.net_income_parent_continuing ?? null,
    lease: values.lease ?? null,
  };
}

/**
 * Скринер «Эмитенты». periodKey null — «Текущие» (currentMetrics, последняя цена); иначе — год или LTM по ключу
 * ("2025", "2026-H1-LTM"), цена на конец периода. Эмитент без такого периода (или period на проверке) — не в списке.
 */
export async function loadIssuersScreener(periodKey = null, { base, fetchImpl } = {}) {
  const [d, shares] = await Promise.all([loadIssuers({ base, fetchImpl }),
    getCached(`${baseDir(base)}tinvest_shares.json`, fetchImpl, 'json', 2).catch(() => null)]);
  const info = new Map(((shares && shares.data) || []).filter((x) => x && x.ticker).map((x) => [String(x.ticker).toUpperCase(), x]));
  const keys = new Map();
  const rows = [];
  for (const it of d.issuers) {
    const ps = issuerPeriods(it).filter((p) => p.annual && p.status === 'ok');
    for (const p of ps) keys.set(p.key, p);
    if (periodKey === null) {
      const c = currentMetrics(it);
      if (c) rows.push(row(it, info, c.label, c.metrics, c.values));
    } else {
      const p = ps.find((x) => x.key === periodKey);
      if (p) rows.push(row(it, info, p.label, issuerMetrics(p.values, p.price, p.pref), p.values));
    }
  }
  const periods = [{ key: null, label: 'Текущие' }, ...[...keys.values()]
    .sort((a, b) => String(b.end).localeCompare(String(a.end)) || a.key.localeCompare(b.key))
    .map((p) => ({ key: p.key, label: p.label }))];
  return { updated: d.updated, source: d.source, periods, columns: ISSUER_COLUMNS,
    rows: rows.sort((a, b) => String(a.ticker).localeCompare(String(b.ticker))) };
}
