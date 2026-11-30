/**
 * Витрина банковских вкладов (web/CONTRACT.md, раздел «Вклады»). Данные собирает сборщик
 * (public/data/deposits.json: Сравни, Банки.ру, Финуслуги); здесь — загрузка, фильтр и расчёт
 * эффективной ставки и дохода. Формулы совпадают с core/analytics/deposits.py.
 * Проценты — доли (0.165 = 16,5 %).
 *
 * r — номинальная годовая ставка, T = termDays / 365, m — капитализаций в год (CAP_PER_YEAR):
 *   G = (1 + r/m)^(m·T) с капитализацией; G = 1 + r·T без неё (none);
 *   effSimple = (G − 1) / T  — за срок в пересчёте на год (как у банков);
 *   effApy    = G^(1/T) − 1  — сложная годовая (APY / EAR);
 *   доход на сумму S = S·(G − 1). Налог не учитывается. Дробное m·T — степенью, без округления.
 */
import { getCached, DEFAULT_DATA_BASE } from './data.js';

export const CAP_PER_YEAR = Object.freeze({ daily: 365, monthly: 12, quarterly: 4, semiannual: 2, annual: 1, none: 0 });
export const DAYS_IN_YEAR = 365;

export const CAP_LABELS = Object.freeze({
  none: 'Нет', daily: 'Ежедневно', monthly: 'Ежемесячно', quarterly: 'Ежеквартально',
  semiannual: 'Раз в полгода', annual: 'Ежегодно',
});
export const PAYOUT_LABELS = Object.freeze({
  end: 'В конце срока', monthly: 'Ежемесячно', quarterly: 'Ежеквартально', semiannual: 'Раз в полгода', annual: 'Ежегодно',
});
export const EARLY_CLOSE_LABELS = Object.freeze({ rate_kept: 'С сохранением ставки', reduced: 'По сниженной ставке' });
export const SOURCE_NAMES = Object.freeze({ sravni: 'Сравни', banki: 'Банки.ру', finuslugi: 'Финуслуги' });

const years = (termDays) => Number(termDays) / DAYS_IN_YEAR;

/** Множитель за срок G; неизвестная капитализация или срок ≤ 0 — NaN. */
export function growthFactor(rate, termDays, cap) {
  const t = years(termDays);
  const r = Number(rate);
  if (!(t > 0) || !Number.isFinite(r) || !Object.prototype.hasOwnProperty.call(CAP_PER_YEAR, cap)) return NaN;
  const m = CAP_PER_YEAR[cap];
  return m === 0 ? 1 + r * t : (1 + r / m) ** (m * t);
}

/** Эффективная ставка «за срок, в пересчёте на год»: (G − 1) / T. */
export function effectiveRateSimple(rate, termDays, cap) {
  return (growthFactor(rate, termDays, cap) - 1) / years(termDays);
}

/** Эффективная сложная годовая ставка (APY): G^(1/T) − 1. */
export function effectiveRateApy(rate, termDays, cap) {
  return growthFactor(rate, termDays, cap) ** (1 / years(termDays)) - 1;
}

/** Доход на сумму S за срок: S·(G − 1), без налога. */
export function depositIncome(amount, rate, termDays, cap) {
  return Number(amount) * (growthFactor(rate, termDays, cap) - 1);
}

const fin = (x) => (Number.isFinite(x) ? x : null);

/** Строки с eff_simple и eff_apy (null, если посчитать нельзя); исходные строки не меняются. */
export function enrichDeposits(rows) {
  return (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === 'object').map((r) => ({
    ...r,
    eff_simple: fin(effectiveRateSimple(r.rate, r.term_days, r.capitalization)),
    eff_apy: fin(effectiveRateApy(r.rate, r.term_days, r.capitalization)),
  }));
}

/** Сроки для кнопок фильтра, дни включительно (max: null — без верхней границы). */
export const TERM_BUCKETS = Object.freeze([
  { key: '1m', label: 'до 1 мес.', min: 1, max: 45 },
  { key: '3m', label: '3 мес.', min: 46, max: 135 },
  { key: '6m', label: '6 мес.', min: 136, max: 270 },
  { key: '1y', label: '1 год', min: 271, max: 450 },
  { key: '2y', label: '2 года', min: 451, max: 900 },
  { key: '3y', label: '3 года и более', min: 901, max: null },
]);

/**
 * Колонки таблицы. income / total — доход и итог на введённую сумму: их считает страница
 * (depositIncome), в строках файла их нет. sources — массив {id, url, rate}.
 */
export const COLUMNS_DEPOSITS = Object.freeze([
  { key: 'bank', label: 'Банк', type: 'text', group: 'Вклад' },
  { key: 'name', label: 'Вклад', type: 'text', group: 'Вклад' },
  { key: 'term_days', label: 'Срок', type: 'days', group: 'Вклад' },
  { key: 'rate', label: 'Ставка', type: 'pct', group: 'Доходность' },
  { key: 'eff_simple', label: 'Эфф. за срок, % год.', type: 'pct', group: 'Доходность' },
  { key: 'eff_apy', label: 'Эфф. сложная (APY)', type: 'pct', group: 'Доходность' },
  { key: 'income', label: 'Доход на сумму', type: 'rub', group: 'Доходность' },
  { key: 'total', label: 'Итог на сумму', type: 'rub', group: 'Доходность' },
  { key: 'capitalization', label: 'Капитализация', type: 'text', group: 'Условия' },
  { key: 'payout', label: 'Выплата %', type: 'text', group: 'Условия' },
  { key: 'replenish', label: 'Пополнение', type: 'bool', group: 'Условия' },
  { key: 'withdraw', label: 'Частичное снятие', type: 'bool', group: 'Условия' },
  { key: 'early_close', label: 'Досрочное закрытие', type: 'text', group: 'Условия' },
  { key: 'online', label: 'Онлайн', type: 'bool', group: 'Условия' },
  { key: 'amount_min', label: 'Мин. сумма', type: 'rub', group: 'Сумма' },
  { key: 'amount_max', label: 'Макс. сумма', type: 'rub', group: 'Сумма' },
  { key: 'sources', label: 'Источники', type: 'text', group: 'Источник' },
]);

const baseDir = (base) => { const b = base || DEFAULT_DATA_BASE; return b.endsWith('/') ? b : b + '/'; };
const norm = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е');
const list = (x) => (Array.isArray(x) && x.length ? x : null);

const ORDER = ['id', 'bank', 'bank_inn', 'bank_logo', 'name', 'term_days', 'rate', 'rate_min', 'amount_min',
  'amount_max', 'capitalization', 'payout', 'replenish', 'withdraw', 'early_close', 'online', 'new_clients_only',
  'conditions', 'sources', 'rate_mismatch', 'via'];
const BOOLS = new Set(['replenish', 'withdraw', 'online', 'new_clients_only', 'rate_mismatch']);
const origin = (url) => { const m = /^(https?:\/\/[^/]+)/.exec(String(url || '')); return m ? m[1] : ''; };

/**
 * Компактный deposits.json (format 2: banks, strings, fields, rows — см. web/CONTRACT.md) -> {updated, region,
 * sources, data: [строки]}, как unpack_deposits в core/analytics/deposits.py. Старый формат (с data) — как есть;
 * не объект — null; индекс вне границ — Error (loadDeposits вернёт {data: [], error}).
 */
export function unpackDeposits(json) {
  if (!json || typeof json !== 'object') return null;
  if (!Array.isArray(json.rows)) return json;
  const sources = Array.isArray(json.sources) ? json.sources : [];
  const hosts = sources.map((s) => origin(s && s.url));
  const banks = Array.isArray(json.banks) ? json.banks : [];
  const str = Array.isArray(json.strings) ? json.strings : [];
  const fields = Array.isArray(json.fields) ? json.fields : [];
  const idx = (seq, i, what) => {
    if (!Number.isInteger(i) || i < 0 || i >= seq.length) throw new Error(`повреждён deposits.json: индекс ${what} вне границ (${i})`);
    return seq[i];
  };
  const at = (i) => idx(str, i, 'strings');
  const data = json.rows.filter(Array.isArray).map((row) => {
    if (row.length !== fields.length) throw new Error('повреждён deposits.json: строка rows не совпадает с fields');
    const v = {};
    fields.forEach((f, i) => { v[f] = row[i]; });
    const b = idx(banks, v.bank, 'banks') || {};
    const name = at(v.name);
    const out = {
      id: v.id || `${slug(b.name)}-${slug(name)}-${v.term_days}`,
      bank: b.name ?? null, bank_inn: b.inn ?? null, bank_logo: b.logo ?? null, name,
    };
    for (const f of ORDER) {
      if (f in out) continue;
      let x = v[f] === undefined ? null : v[f];
      if (f === 'conditions') x = (Array.isArray(x) ? x : []).map(at);
      else if (f === 'sources') {
        x = (Array.isArray(x) ? x : []).map((e) => {
          if (!Array.isArray(e)) throw new Error('повреждён deposits.json: элемент sources');
          const [i, u, rate, mark] = e;
          idx(sources, i, 'sources');
          let url = at(u);
          if (url && !/^https?:\/\//.test(url)) url = (hosts[i] || '') + url;
          const s = { id: sources[i] ? sources[i].id : null, url, rate };
          if (mark === 'effective') s.rate_kind = 'effective';
          else if (mark) s.capitalization = mark;
          return s;
        });
      } else if (BOOLS.has(f)) x = x === null ? null : Boolean(x);
      out[f] = x;
    }
    return out;
  });
  return { updated: json.updated ?? null, region: json.region ?? null, sources, data };
}

/**
 * Данные витрины вкладов: deposits.json (компактный формат разворачивается unpackDeposits), к каждой записи
 * добавлены eff_simple и eff_apy; bank_logo — путь относительно web/ (img/banks/…) или null.
 * @param {string} [base] — каталог данных (по умолчанию DEFAULT_DATA_BASE)
 * @param {{fetchImpl?: Function, demo?: boolean}} [opts] — demo: при недоступном файле вернуть DEMO_DEPOSITS
 * @returns {Promise<{updated: string|null, region: string, sources: Array, data: Array, demo?: true, error?: string}>}
 *   Файл недоступен и не демо — data: [] и error (страница показывает пустое состояние).
 */
export async function loadDeposits(base = DEFAULT_DATA_BASE, { fetchImpl, demo = false } = {}) {
  let json = null;
  let error = null;
  try {
    json = unpackDeposits(await getCached(`${baseDir(base)}deposits.json`, fetchImpl, 'json', 2));
    if (!json || !Array.isArray(json.data)) throw new Error('неверный формат deposits.json');
  } catch (e) {
    json = null;
    error = `Не удалось загрузить данные о вкладах (deposits.json): ${(e && e.message) || String(e)}`;
  }
  if (!json && demo) {
    const sources = DEMO_SOURCES.map((s) => ({ ...s, count: DEMO_DEPOSITS.filter((r) => r.sources.some((x) => x.id === s.id)).length }));
    return { updated: null, region: 'Москва', sources, data: enrichDeposits(DEMO_DEPOSITS), demo: true };
  }
  if (!json) return { updated: null, region: 'Москва', sources: [], data: [], error };
  return {
    updated: json.updated || null,
    region: json.region || 'Москва',
    sources: Array.isArray(json.sources) ? json.sources : [],
    data: enrichDeposits(json.data),
  };
}

/**
 * Фильтр строк (чистая функция). f:
 *   amount — сумма вклада, ₽: строка проходит, если amount_min ≤ amount ≤ amount_max (null — без границы);
 *   termMin / termMax — срок, дни, включительно; rateMin — номинальная ставка ≥ (доля);
 *   capitalization: [...], payout: [...] — значение из списка (пустой список — без фильтра);
 *   replenish / withdraw / online: true — только строки с true (null не проходит); false/null — без фильтра;
 *   hideNewClientsOnly: true — скрыть вклады только для новых клиентов;
 *   banks: [...] — банк из списка; sources: [...] — хотя бы один источник из списка;
 *   q — подстрока в названии банка или вклада (без учёта регистра, ё = е).
 */
export function filterDeposits(rows, f = {}) {
  const o = f || {};
  const num = (x) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));
  const amount = num(o.amount);
  const tMin = num(o.termMin);
  const tMax = num(o.termMax);
  const rMin = num(o.rateMin);
  const caps = list(o.capitalization);
  const pays = list(o.payout);
  const banks = list(o.banks);
  const srcs = list(o.sources);
  const q = norm(o.q).trim();
  return (Array.isArray(rows) ? rows : []).filter((r) => {
    if (!r) return false;
    if (amount !== null) {
      if (r.amount_min !== null && r.amount_min !== undefined && amount < r.amount_min) return false;
      if (r.amount_max !== null && r.amount_max !== undefined && amount > r.amount_max) return false;
    }
    if (tMin !== null && !(r.term_days >= tMin)) return false;
    if (tMax !== null && !(r.term_days <= tMax)) return false;
    if (rMin !== null && !(r.rate >= rMin)) return false;
    if (caps && !caps.includes(r.capitalization)) return false;
    if (pays && !pays.includes(r.payout)) return false;
    if (o.replenish === true && r.replenish !== true) return false;
    if (o.withdraw === true && r.withdraw !== true) return false;
    if (o.online === true && r.online !== true) return false;
    if (o.hideNewClientsOnly === true && r.new_clients_only === true) return false;
    if (banks && !banks.includes(r.bank)) return false;
    if (srcs && !(Array.isArray(r.sources) && r.sources.some((s) => s && srcs.includes(s.id)))) return false;
    if (q && !norm(r.bank).includes(q) && !norm(r.name).includes(q)) return false;
    return true;
  });
}

// Демо-режим (?demo=1): вымышленные банки и вклады для показа интерфейса без deposits.json.
const DEMO_SOURCES = [
  { id: 'sravni', name: 'Сравни', url: 'https://www.sravni.ru/vklady/', ok: true, count: 0, updated: null, error: null },
  { id: 'banki', name: 'Банки.ру', url: 'https://www.banki.ru/products/deposits/', ok: true, count: 0, updated: null, error: null },
  { id: 'finuslugi', name: 'Финуслуги', url: 'https://finuslugi.ru/vklady', ok: false, count: 0, updated: null, error: 'демо: источник не обновился' },
];
// как slug() в core/analytics/deposits.py: транслитерация (ё -> e), нижний регистр, прочее -> «-»
const TRANSLIT = Object.fromEntries([...'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'].map((ch, i) => [ch,
  ['a', 'b', 'v', 'g', 'd', 'e', 'e', 'zh', 'z', 'i', 'y', 'k', 'l', 'm', 'n', 'o', 'p', 'r', 's', 't', 'u', 'f',
    'kh', 'ts', 'ch', 'sh', 'shch', '', 'y', '', 'e', 'yu', 'ya'][i]]));
export function slug(text) {
  const s = [...String(text ?? '').toLowerCase()].map((ch) => TRANSLIT[ch] ?? ch).join('');
  return s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
}
const S = (id, rate) => ({ id, url: DEMO_SOURCES.find((s) => s.id === id).url, rate });
const demo = (bank, name, term, rate, extra) => ({
  id: `${slug(bank)}-${slug(name)}-${term}`,
  bank, bank_inn: null, bank_logo: null, name, term_days: term, rate, rate_min: null,
  amount_min: 10000, amount_max: null, capitalization: 'none', payout: 'end',
  replenish: false, withdraw: false, early_close: 'reduced', online: true, new_clients_only: false,
  conditions: [], sources: [S('banki', rate)], rate_mismatch: false, via: null, ...extra,
});

export const DEMO_DEPOSITS = Object.freeze([
  demo('Демо-банк Северный', 'Старт', 31, 0.15, { new_clients_only: true, conditions: ['Для новых клиентов'], sources: [S('sravni', 0.15), S('banki', 0.15)] }),
  demo('Демо-банк Северный', 'Старт', 91, 0.158, { new_clients_only: true, conditions: ['Для новых клиентов'] }),
  demo('Демо-банк Северный', 'Надёжный', 181, 0.142, { capitalization: 'monthly', payout: null, rate_min: 0.138, amount_max: 30000000 }),
  demo('Демо-банк Городской', 'Доходный', 91, 0.149, { amount_min: 50000, sources: [S('sravni', 0.15), S('banki', 0.149)], rate_mismatch: true }),
  demo('Демо-банк Городской', 'Доходный', 367, 0.131, { amount_min: 50000, payout: 'monthly' }),
  demo('Демо-банк Городской', 'Копилка', 120, 0.128, { replenish: true, withdraw: true, capitalization: 'monthly', payout: null }),
  demo('Демо-банк Речной', 'Классический', 181, 0.137, { online: false, early_close: 'rate_kept' }),
  // тот же вклад через платформу Финуслуг — свои условия, отдельная строка (via, id с суффиксом -finuslugi)
  { ...demo('Демо-банк Речной', 'Классический', 181, 0.145, { sources: [S('finuslugi', 0.145)], via: 'finuslugi',
    conditions: ['Промо для новых клиентов Финуслуг'], new_clients_only: true }),
  id: 'demo-bank-rechnoy-klassicheskiy-181-finuslugi' },
  demo('Демо-банк Речной', 'Классический', 367, 0.127, { online: false, capitalization: 'quarterly', payout: null, sources: [S('finuslugi', 0.127)], via: 'finuslugi' }),
  demo('Демо-банк Речной', 'Долгий', 730, 0.115, { capitalization: 'annual', payout: null, amount_min: 100000, sources: [S('finuslugi', 0.115), S('banki', 0.115)] }),
  demo('Демо-банк Степной', 'Ключевой', 1095, 0.11, { payout: 'monthly', conditions: ['Ставка привязана к ключевой'], sources: [S('sravni', 0.11), S('banki', 0.11)] }),
  demo('Демо-банк Степной', 'Пополняемый', 548, 0.112, { replenish: true, capitalization: 'monthly', payout: null, sources: [S('sravni', 0.112)] }),
  demo('Демо-банк Степной', 'Ежедневный', 61, 0.135, { capitalization: 'daily', payout: null, amount_max: 3000000, sources: [S('sravni', 0.135), S('banki', 0.135)] }),
].map((r) => Object.freeze(r)));
