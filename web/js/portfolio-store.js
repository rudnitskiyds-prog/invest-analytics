// Хранилище «Моего портфеля»: localStorage браузера (ключ finserv.portfolio.v2), web/CONTRACT.md — «Мой портфель v2».
// Схема v2: портфели (с типом и целями), нерыночные активы, их ручные оценки и операции. Данные v1 (finserv.portfolio.v1)
// мигрируются при чтении; старый ключ не удаляется и не перезаписывается (первая запись идёт уже в v2).
// Недоступен localStorage (приватное окно, запрет сайта) — данные живут в памяти вкладки, persistent() == false.
// Разбор и проверку CSV/операций делает web/lib/ledger.js (parseCsv, validateTx, toCsv) — здесь только хранение.

import { engine, UserError } from "./engine.js";
import { EXAMPLE_STATE } from "../lib/portfolio-example.js";

export const STORE_KEY = "finserv.portfolio.v2";
export const LEGACY_KEY = "finserv.portfolio.v1";
export const TX_FIELDS = ["date", "type", "secid", "qty", "price", "amount", "fee", "note"];
export const KINDS = { broker: "Брокерский счёт", iis: "ИИС", deposit: "Вклады", npf: "НПФ и пенсия", alt: "Альтернативные", other: "Другое" };
export const ASSET_CLASSES = {
  deposit: "Вклад", npf: "НПФ", real_estate: "Недвижимость", business: "Бизнес", loan: "Займ", precious: "Драгметаллы",
  collectible: "Коллекции", crypto: "Криптовалюта", other: "Другое",
};
const TYPES = ["BUY", "SELL", "DIVIDEND", "COUPON", "INCOME", "DEPOSIT", "WITHDRAW", "FEE", "TAX"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const budgetId = (id) => typeof id === "string" && /^[\da-f-]{36}$/.test(id);

const empty = () => ({ version: 2, nextId: 1, portfolios: [], assets: [], valuations: [], transactions: [] });
let state = empty();
let persistent = true;
let loaded = false;
const listeners = new Set();

const num = (x, d = 0) => (Number.isFinite(Number(x)) && x !== "" && x != null ? Number(x) : d);
const numOrNull = (x) => (x === "" || x == null || !Number.isFinite(Number(x)) ? null : Number(x));
const lc = (s) => String(s).toLowerCase();
const isoOk = (d) => ISO.test(String(d)) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

function normGoals(g) {
  const o = g && typeof g === "object" ? g : {};
  const inc = numOrNull(o.income_month), ret = numOrNull(o.return_year);
  return { income_month: inc != null && inc > 0 ? inc : null, return_year: ret != null && ret > -1 ? ret : null };
}

/**
 * Проверка и нормализация структуры (чтение из localStorage и импорт JSON). Версия 1 мигрирует в 2
 * (kind "broker", goals null, assets/valuations пустые). Бросает UserError с понятным текстом.
 */
export function normalize(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new UserError("Файл не похож на экспорт портфеля: ожидался объект JSON.");
  if (raw.version !== 1 && raw.version !== 2) throw new UserError(`Неизвестная версия данных (${raw.version ?? "не указана"}); поддерживаются версии 1 и 2.`);
  if (!Array.isArray(raw.portfolios) || !Array.isArray(raw.transactions)) throw new UserError("В файле нет списков «portfolios» и «transactions».");
  const v2 = raw.version === 2;
  if (v2 && ((raw.assets != null && !Array.isArray(raw.assets)) || (raw.valuations != null && !Array.isArray(raw.valuations)))) {
    throw new UserError("Списки «assets» и «valuations» в файле должны быть массивами.");
  }
  const allIds = [];
  const ids = new Set();
  const names = new Set();
  const portfolios = raw.portfolios.map((p, i) => {
    if (!p || !Number.isInteger(p.id) || p.id < 1 || ids.has(p.id)) throw new UserError(`Портфель №${i + 1}: неверный или повторяющийся id.`);
    const name = String(p.name ?? "").trim();
    if (!name) throw new UserError(`Портфель №${i + 1}: не задано название.`);
    if (names.has(lc(name))) throw new UserError(`Название портфеля «${name}» встречается дважды.`);
    ids.add(p.id);
    names.add(lc(name));
    const target = {};
    for (const [k, v] of Object.entries(p.target && typeof p.target === "object" ? p.target : {})) {
      if (Number.isFinite(Number(v)) && Number(v) >= 0) target[String(k).toUpperCase()] = Number(v);
    }
    const kind = v2 && p.kind in KINDS ? p.kind : "broker";
    return {
      id: p.id, name, kind, created: String(p.created ?? ""), benchmark: String(p.benchmark || "MCFTR"), target,
      rebalance: String(p.rebalance || "A"), band: num(p.band, 0), last_rebalance: p.last_rebalance ? String(p.last_rebalance) : null,
      goals: normGoals(v2 ? p.goals : null),
    };
  });
  allIds.push(...ids);
  const assetPf = new Map();
  const assets = (v2 ? raw.assets || [] : []).map((a, i) => {
    const where = `Актив №${i + 1}`;
    if (!a || !Number.isInteger(a.id) || a.id < 1 || assetPf.has(a.id)) throw new UserError(`${where}: неверный или повторяющийся id.`);
    if (!ids.has(a.portfolio_id)) throw new UserError(`${where}: портфеля с id ${a.portfolio_id} нет в файле.`);
    const name = String(a.name ?? "").trim();
    if (!name) throw new UserError(`${where}: не задано название.`);
    const cls = String(a.class ?? "other");
    if (!(cls in ASSET_CLASSES)) throw new UserError(`${where}: неизвестный класс «${cls}» (допустимо: ${Object.keys(ASSET_CLASSES).join(", ")}).`);
    assetPf.set(a.id, a.portfolio_id);
    return { id: a.id, portfolio_id: a.portfolio_id, name, class: cls, note: a.note ? String(a.note) : "" };
  });
  allIds.push(...assetPf.keys());
  const valIds = new Set();
  const valuations0 = (v2 ? raw.valuations || [] : []).map((v, i) => {
    const where = `Оценка №${i + 1}`;
    if (!v || !Number.isInteger(v.id) || v.id < 1 || valIds.has(v.id)) throw new UserError(`${where}: неверный или повторяющийся id.`);
    if (!assetPf.has(v.asset_id)) throw new UserError(`${where}: актива с id ${v.asset_id} нет в файле.`);
    if (!isoOk(v.date)) throw new UserError(`${where}: дата «${v.date}» — нужен формат ГГГГ-ММ-ДД.`);
    if (!(Number.isFinite(Number(v.value)) && Number(v.value) >= 0 && v.value !== "" && v.value != null)) throw new UserError(`${where}: стоимость должна быть числом не меньше нуля.`);
    valIds.add(v.id);
    return { id: v.id, asset_id: v.asset_id, date: String(v.date), value: Number(v.value) };
  });
  // одна оценка актива на дату (как addValuation): при повторе в файле остаётся последняя по порядку
  const byAD = new Map();
  for (const v of valuations0) byAD.set(`${v.asset_id}|${v.date}`, v);
  const valuations = valuations0.filter((v) => byAD.get(`${v.asset_id}|${v.date}`) === v);
  allIds.push(...valIds);
  const txIds = new Set();
  const budgetIds = new Set();
  const transactions = raw.transactions.map((t, i) => {
    const where = `Операция №${i + 1}`;
    if (!t || !Number.isInteger(t.id) || t.id < 1 || txIds.has(t.id)) throw new UserError(`${where}: неверный или повторяющийся id.`);
    if (!ids.has(t.portfolio_id)) throw new UserError(`${where}: портфеля с id ${t.portfolio_id} нет в файле.`);
    if (!isoOk(t.date)) throw new UserError(`${where}: дата «${t.date}» — нужен формат ГГГГ-ММ-ДД (существующая календарная дата).`);
    if (!TYPES.includes(t.type)) throw new UserError(`${where}: неизвестный тип «${t.type}».`);
    const secid = t.secid ? String(t.secid).toUpperCase() : null;
    const assetId = v2 && t.asset_id != null && t.asset_id !== "" ? t.asset_id : null;
    if (assetId != null) {
      if (secid) throw new UserError(`${where}: указаны и тикер, и нерыночный актив — нужно что-то одно.`);
      if (assetPf.get(assetId) !== t.portfolio_id) throw new UserError(`${where}: актива с id ${assetId} нет в этом портфеле.`);
    }
    txIds.add(t.id);
    const linked = t.type === "DEPOSIT" && budgetId(t.budgetIncomeId) && num(t.amount) > 0;
    if (linked && budgetIds.has(t.budgetIncomeId)) throw new UserError(`${where}: пополнение из бюджета встречается дважды.`);
    if (linked) budgetIds.add(t.budgetIncomeId);
    return {
      id: t.id, portfolio_id: t.portfolio_id, date: String(t.date), type: t.type, secid, asset_id: assetId,
      qty: num(t.qty), price: num(t.price), amount: num(t.amount), fee: num(t.fee), note: t.note ? String(t.note) : "",
      ...(linked ? { budgetIncomeId: t.budgetIncomeId } : {}),
    };
  });
  allIds.push(...txIds);
  const nextId = Math.max(num(raw.nextId, 1), 1 + allIds.reduce((a, x) => Math.max(a, x), 0));
  return { version: 2, nextId, portfolios, assets, valuations, transactions };
}

/**
 * Мягкая миграция данных v1: битые портфели и операции (неверный id, дата, тип, чужой портфель…) пропускаются,
 * остальное сохраняется. -> {state, skipped: [текст ошибки normalize с исходным номером записи]}.
 */
export function migrateV1(raw) {
  if (!raw || typeof raw !== "object" || raw.version !== 1 || !Array.isArray(raw.portfolios) || !Array.isArray(raw.transactions)) return { state: normalize(raw), skipped: [] };
  let pIdx = raw.portfolios.map((_, i) => i), tIdx = raw.transactions.map((_, i) => i);
  const skipped = [];
  for (let guard = 0; guard <= raw.portfolios.length + raw.transactions.length; guard++) {
    const doc = { ...raw, portfolios: pIdx.map((i) => raw.portfolios[i]), transactions: tIdx.map((i) => raw.transactions[i]) };
    try {
      return { state: normalize(doc), skipped };
    } catch (e) {
      const m = e instanceof UserError && /^(Портфель|Операция) №(\d+)/.exec(e.message);
      if (!m) throw e;
      const k = Number(m[2]) - 1;
      if (m[1] === "Портфель") {
        const orig = pIdx[k];
        skipped.push(e.message.replace(/№\d+/, `№${orig + 1}`));
        const gone = raw.portfolios[orig]?.id;
        pIdx = pIdx.filter((i) => i !== orig);
        if (!pIdx.some((i) => raw.portfolios[i]?.id === gone)) tIdx = tIdx.filter((i) => raw.transactions[i]?.portfolio_id !== gone);
      } else {
        const orig = tIdx[k];
        skipped.push(e.message.replace(/№\d+/, `№${orig + 1}`));
        tIdx = tIdx.filter((i) => i !== orig);
      }
    }
  }
  return { state: normalize({ ...raw, portfolios: [], transactions: [] }), skipped };
}

// резервные копии: BAK_KEY — последняя, BAK_KEY.1 и .2 — предыдущие; время записи — в BAK_KEY.meta ([ISO, ISO, ISO])
const BAK_KEY = `${STORE_KEY}.bak`;
const BAK_KEEP = 3;
function writeBackup(text) {
  for (let k = BAK_KEEP - 1; k >= 1; k--) {
    const prev = localStorage.getItem(k === 1 ? BAK_KEY : `${BAK_KEY}.${k - 1}`);
    if (prev != null) localStorage.setItem(`${BAK_KEY}.${k}`, prev);
  }
  localStorage.setItem(BAK_KEY, text);
  let meta = [];
  try { meta = JSON.parse(localStorage.getItem(`${BAK_KEY}.meta`) || "[]"); } catch { meta = []; }
  localStorage.setItem(`${BAK_KEY}.meta`, JSON.stringify([new Date().toISOString(), ...(Array.isArray(meta) ? meta : [])].slice(0, BAK_KEEP)));
}
let lastRaw = null;      // строка localStorage (v2), с которой синхронизировано состояние
let corrupt = null;      // нечитаемая/чужая версия данных: перед первой записью уйдёт в BAK_KEY
let warning = null;

/** Синхронизация с localStorage: вызывается перед каждым чтением и записью, чтобы вкладки не затирали друг друга. */
function load() {
  if (!persistent) return;
  let s, legacy = false;
  try {
    s = localStorage.getItem(STORE_KEY);
    if (s == null) { s = localStorage.getItem(LEGACY_KEY); legacy = s != null; }
  } catch { persistent = false; loaded = true; return; }
  const tag = legacy ? `v1:${s}` : s;
  if (loaded && tag === lastRaw) return;
  loaded = true;
  lastRaw = tag;
  if (!s) { state = empty(); return; }
  try {
    const raw = JSON.parse(s);
    if (legacy && raw?.version !== 1) throw new UserError(`в ключе ${LEGACY_KEY} версия ${raw?.version ?? "не указана"}`);
    corrupt = null;
    warning = null;
    if (legacy) {
      const m = migrateV1(raw);
      state = m.state;
      if (m.skipped.length) {
        warning = `При переносе данных из прежней версии пропущены записи (${m.skipped.length}): ${m.skipped.slice(0, 5).join(" ")}${m.skipped.length > 5 ? " …" : ""} Исходные данные остаются в «${LEGACY_KEY}».`;
      }
    } else {
      state = normalize(raw);
    }
  } catch (e) {
    if (!(e instanceof SyntaxError || e instanceof UserError)) throw e;
    state = empty();
    corrupt = s;
    warning = `Сохранённые данные портфеля не удалось прочитать (${e instanceof UserError ? e.message : "повреждены"}). Перед первой записью они будут сохранены в резервную копию «${BAK_KEY}» в localStorage.`;
  }
}

function save() {
  try {
    if (corrupt != null) { writeBackup(corrupt); corrupt = null; }
    lastRaw = JSON.stringify(state);
    localStorage.setItem(STORE_KEY, lastRaw);
  } catch {
    persistent = false;
  }
  for (const fn of listeners) fn();
}

const find = (id) => state.portfolios.find((p) => p.id === id);
const findAsset = (id) => state.assets.find((a) => a.id === id);
const copy = (x) => JSON.parse(JSON.stringify(x));
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id);

function cleanName(name, what = "портфеля") {
  const n = String(name ?? "").trim();
  if (!n) throw new UserError(`Введите название ${what}.`);
  return n;
}
function checkKind(kind) {
  if (!(kind in KINDS)) throw new UserError(`Неизвестный тип портфеля «${kind}» (допустимо: ${Object.keys(KINDS).join(", ")}).`);
  return kind;
}
function checkClass(cls) {
  if (!(cls in ASSET_CLASSES)) throw new UserError(`Неизвестный класс актива «${cls}» (допустимо: ${Object.keys(ASSET_CLASSES).join(", ")}).`);
  return cls;
}
/** Свободное название: «Имя», иначе «Имя (пример)», «Имя (пример 2)»… */
function freeName(name, taken, suffix = "пример") {
  if (!taken.has(lc(name))) return name;
  for (let k = 1; ; k++) {
    const n = `${name} (${suffix}${k > 1 ? ` ${k}` : ""})`;
    if (!taken.has(lc(n))) return n;
  }
}

/**
 * Добавить содержимое нормализованного состояния inc к текущему с новыми id.
 * byName = true — одноимённые портфели (и активы в них) сливаются; иначе портфели переименовываются.
 * Возвращает {portfolioIds, txCount}.
 */
function appendState(inc, { byName }) {
  const pMap = new Map(), aMap = new Map(), newP = [];
  const taken = new Set(state.portfolios.map((p) => lc(p.name)));
  for (const p of inc.portfolios) {
    const ex = byName ? state.portfolios.find((q) => lc(q.name) === lc(p.name)) : null;
    if (ex) { pMap.set(p.id, ex.id); continue; }
    const id = state.nextId++;
    const name = freeName(p.name, taken);
    taken.add(lc(name));
    state.portfolios.push({ ...copy(p), id, name });
    pMap.set(p.id, id);
    newP.push(id);
  }
  for (const a of inc.assets) {
    const pid = pMap.get(a.portfolio_id);
    const ex = byName ? state.assets.find((q) => q.portfolio_id === pid && lc(q.name) === lc(a.name)) : null;
    if (ex) { aMap.set(a.id, ex.id); continue; }
    const id = state.nextId++;
    state.assets.push({ ...copy(a), id, portfolio_id: pid });
    aMap.set(a.id, id);
  }
  for (const v of inc.valuations) {
    const aid = aMap.get(v.asset_id);
    if (state.valuations.some((q) => q.asset_id === aid && q.date === v.date)) continue;   // своя оценка на ту же дату важнее
    state.valuations.push({ ...v, id: state.nextId++, asset_id: aid });
  }
  // пополнение из бюджета с тем же budgetIncomeId уже есть — не дублируем (одна связанная запись на доход)
  const linked = new Set(state.transactions.map((t) => t.budgetIncomeId).filter(Boolean));
  let skipped = 0;
  for (const t of inc.transactions) {
    if (t.budgetIncomeId && linked.has(t.budgetIncomeId)) { skipped++; continue; }
    state.transactions.push({ ...t, id: state.nextId++, portfolio_id: pMap.get(t.portfolio_id), asset_id: t.asset_id == null ? null : aMap.get(t.asset_id) });
  }
  return { portfolioIds: newP, txCount: inc.transactions.length - skipped };
}

export const store = {
  /** false — localStorage недоступен, данные только в памяти вкладки. */
  persistent() { load(); return persistent; },
  /** Текст предупреждения о нечитаемых сохранённых данных или null. */
  warning() { load(); return warning; },
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

  /** Копия всего состояния v2 (для web/lib/portfolio-analytics.js makeBook). */
  state() { load(); return copy(state); },

  portfolios() { load(); return copy(state.portfolios); },
  portfolio(id) { load(); const p = find(id); return p ? copy(p) : null; },

  createPortfolio(name, { kind = "broker", benchmark = "MCFTR", goals = null } = {}) {
    load();
    name = cleanName(name);
    checkKind(kind);
    if (state.portfolios.some((p) => lc(p.name) === lc(name))) throw new UserError(`Портфель «${name}» уже есть — выберите другое название.`);
    const p = { id: state.nextId++, name, kind, created: new Date().toISOString().slice(0, 10), benchmark, target: {}, rebalance: "A", band: 0.05,
      last_rebalance: null, goals: normGoals(goals) };
    state.portfolios.push(p);
    save();
    return p.id;
  },

  /** fields: name, kind, benchmark, target, rebalance, band, last_rebalance, goals ({income_month, return_year}, частично). */
  updatePortfolio(id, fields) {
    load();
    const p = find(id);
    if (!p) throw new UserError("Портфель не найден.");
    if ("name" in fields) {
      const name = cleanName(fields.name);
      if (state.portfolios.some((q) => q.id !== id && lc(q.name) === lc(name))) throw new UserError(`Портфель «${name}» уже есть.`);
      fields = { ...fields, name };
    }
    if ("kind" in fields) checkKind(fields.kind);
    if ("goals" in fields) fields = { ...fields, goals: normGoals({ ...p.goals, ...(fields.goals || {}) }) };
    for (const k of ["name", "kind", "benchmark", "target", "rebalance", "band", "last_rebalance", "goals"]) if (k in fields) p[k] = copy(fields[k]);
    save();
  },

  deletePortfolio(id) {
    load();
    const gone = new Set(state.assets.filter((a) => a.portfolio_id === id).map((a) => a.id));
    state.portfolios = state.portfolios.filter((p) => p.id !== id);
    state.assets = state.assets.filter((a) => a.portfolio_id !== id);
    state.valuations = state.valuations.filter((v) => !gone.has(v.asset_id));
    state.transactions = state.transactions.filter((t) => t.portfolio_id !== id);
    save();
  },

  // ------------------------------------------------------------ нерыночные активы и оценки
  /** Нерыночные активы портфеля pid (или всех портфелей). */
  assets(pid) { load(); return copy(pid == null ? state.assets : state.assets.filter((a) => a.portfolio_id === pid)); },
  asset(id) { load(); const a = findAsset(id); return a ? copy(a) : null; },

  addAsset(pid, { name, class: cls = "other", note = "" } = {}) {
    load();
    if (!find(pid)) throw new UserError("Портфель не найден.");
    name = cleanName(name, "актива");
    checkClass(cls);
    if (state.assets.some((a) => a.portfolio_id === pid && lc(a.name) === lc(name))) throw new UserError(`Актив «${name}» в этом портфеле уже есть.`);
    const a = { id: state.nextId++, portfolio_id: pid, name, class: cls, note: String(note ?? "") };
    state.assets.push(a);
    save();
    return a.id;
  },

  updateAsset(id, fields) {
    load();
    const a = findAsset(id);
    if (!a) throw new UserError("Актив не найден.");
    if ("name" in fields) {
      const name = cleanName(fields.name, "актива");
      if (state.assets.some((q) => q.id !== id && q.portfolio_id === a.portfolio_id && lc(q.name) === lc(name))) throw new UserError(`Актив «${name}» в этом портфеле уже есть.`);
      a.name = name;
    }
    if ("class" in fields) a.class = checkClass(fields.class);
    if ("note" in fields) a.note = String(fields.note ?? "");
    save();
  },

  /** Удаляет актив, его оценки и операции. */
  deleteAsset(id) {
    load();
    state.assets = state.assets.filter((a) => a.id !== id);
    state.valuations = state.valuations.filter((v) => v.asset_id !== id);
    state.transactions = state.transactions.filter((t) => t.asset_id !== id);
    save();
  },

  /** Оценки актива по возрастанию даты. */
  valuations(assetId) { load(); return copy(state.valuations.filter((v) => v.asset_id === assetId).sort(byDate)); },

  /** Оценка стоимости на дату (₽). Оценка на ту же дату заменяется. Возвращает id оценки. */
  addValuation(assetId, { date, value } = {}) {
    load();
    if (!findAsset(assetId)) throw new UserError("Актив не найден.");
    date = String(date ?? "").slice(0, 10);
    if (!isoOk(date)) throw new UserError(`Некорректная дата оценки «${date}» — нужен формат ГГГГ-ММ-ДД.`);
    const v = Number(value);
    if (value === "" || value == null || !Number.isFinite(v) || v < 0) throw new UserError("Стоимость должна быть числом не меньше нуля.");
    const ex = state.valuations.find((q) => q.asset_id === assetId && q.date === date);
    if (ex) ex.value = v;
    else state.valuations.push({ id: state.nextId++, asset_id: assetId, date, value: v });
    save();
    return ex ? ex.id : state.nextId - 1;
  },

  deleteValuation(id) {
    load();
    state.valuations = state.valuations.filter((v) => v.id !== id);
    save();
  },

  // ------------------------------------------------------------ операции
  /** Операции портфеля по возрастанию даты (при равных датах — в порядке добавления). */
  transactions(pid) {
    load();
    return copy(state.transactions.filter((t) => t.portfolio_id === pid).sort(byDate));
  },

  budgetDeposits() {
    load();
    return state.transactions.filter((t) => t.budgetIncomeId).map((t) => ({
      incomeId: t.budgetIncomeId, portfolioId: t.portfolio_id,
      date: t.date, amount: Math.round(t.amount * 100), name: find(t.portfolio_id)?.name ?? "",
    }));
  },

  /** Одна связанная запись на доход: её можно исправить или удалить без второго списания. */
  setBudgetDeposit(income, deposit) {
    load();
    if (!persistent || corrupt != null) throw new UserError("Сохранение портфеля недоступно. Проверьте данные в разделе «Мой портфель».");
    if (!budgetId(income.id) || income.kind !== "income") throw new UserError("Выберите операцию дохода.");
    const old = state.transactions.find((t) => t.budgetIncomeId === income.id);
    const transactions = state.transactions.filter((t) => t.budgetIncomeId !== income.id);
    if (deposit) {
      if (!find(deposit.portfolioId)) throw new UserError("Портфель не найден.");
      if (!Number.isSafeInteger(deposit.amount) || deposit.amount <= 0 || deposit.amount > income.amount) {
        throw new UserError("Сумма пополнения должна быть положительной и не больше дохода.");
      }
      if (!ISO.test(deposit.date) || deposit.date < income.date) throw new UserError("Пополнение нельзя датировать раньше дохода.");
      const tx = this._tx(deposit.portfolioId, {
        type: "DEPOSIT", date: deposit.date, amount: deposit.amount / 100, note: "Из бюджета",
      });
      transactions.push({ ...tx, id: old?.id ?? state.nextId, budgetIncomeId: income.id });
    }
    const next = { ...state, transactions, nextId: state.nextId + (deposit && !old ? 1 : 0) };
    const value = JSON.stringify(next);
    // Бюджет читает сохранённое пополнение. При сбое записи обе страницы видят прежнюю сумму.
    try { localStorage.setItem(STORE_KEY, value); } catch { throw new UserError("Браузер не сохранил пополнение портфеля."); }
    state = next;
    lastRaw = value;
    for (const fn of listeners) fn();
  },

  _tx(pid, t) {
    const type = String(t.type ?? "").toUpperCase();
    const qty = num(t.qty);
    const price = num(t.price);
    const assetId = t.asset_id === "" || t.asset_id == null ? null : Number(t.asset_id);
    const tx = {
      id: 0, portfolio_id: pid, date: String(t.date ?? "").slice(0, 10), type, secid: t.secid ? String(t.secid).trim().toUpperCase() : null,
      asset_id: assetId, qty, price, amount: t.amount === "" || t.amount == null || num(t.amount) === 0 ? qty * price : num(t.amount),
      fee: num(t.fee), note: t.note ? String(t.note) : "",
    };
    const errs = typeof engine.ledger?.validateTx === "function" ? engine.ledger.validateTx(tx) : [];
    if (assetId != null) {
      const a = findAsset(assetId);
      if (!a || a.portfolio_id !== pid) errs.push("нерыночный актив не найден в этом портфеле");
    }
    if (errs.length) throw new UserError(errs.join(" "));
    // связь с доходом бюджета (budgetIncomeId) сохраняется только у DEPOSIT и только одна на доход
    if (type === "DEPOSIT" && budgetId(t.budgetIncomeId) && tx.amount > 0) {
      if (state.transactions.some((q) => q.budgetIncomeId === t.budgetIncomeId)) throw new UserError("Пополнение из этого дохода бюджета уже есть.");
      tx.budgetIncomeId = t.budgetIncomeId;
    }
    return tx;
  },

  /** Операция: {date, type, secid | asset_id, qty, price, amount, fee, note}. */
  addTx(pid, t) {
    load();
    if (!find(pid)) throw new UserError("Портфель не найден.");
    const tx = this._tx(pid, t);
    tx.id = state.nextId++;
    state.transactions.push(tx);
    save();
    return tx.id;
  },

  /**
   * Несколько операций атомарно (например, DEPOSIT + BUY нерыночного актива): txs — [{portfolio_id, …операция}].
   * Ошибка в любой — не добавляется ничего (UserError с номером операции). -> массив id.
   */
  addTxBatch(txs) {
    load();
    if (!Array.isArray(txs) || !txs.length) throw new UserError("Нет операций для добавления.");
    const rows = txs.map((t, i) => {
      const pid = Number(t?.portfolio_id);
      if (!find(pid)) throw new UserError(`Операция ${i + 1}: портфель не найден.`);
      try { return this._tx(pid, t); } catch (e) { throw e instanceof UserError ? new UserError(`Операция ${i + 1}: ${e.message}`) : e; }
    });
    const bids = rows.map((r) => r.budgetIncomeId).filter(Boolean);
    if (new Set(bids).size !== bids.length) throw new UserError("Пополнение из одного дохода бюджета указано дважды.");
    for (const r of rows) { r.id = state.nextId++; state.transactions.push(r); }
    save();
    return rows.map((r) => r.id);
  },

  deleteTx(id) {
    load();
    state.transactions = state.transactions.filter((t) => t.id !== id);
    save();
  },

  /**
   * CSV (date,type,secid,qty,price,amount,fee,note[,asset,asset_class]) → операции портфеля; при ошибке в любой строке
   * не добавляется ничего. Столбец asset — название нерыночного актива этого портфеля (без учёта регистра); если такого
   * нет — актив создаётся с классом из asset_class (по умолчанию other). Возвращает число добавленных операций.
   */
  importCsv(pid, text) {
    load();
    if (!find(pid)) throw new UserError("Портфель не найден.");
    if (typeof engine.ledger?.parseCsv !== "function") throw new UserError("Разбор CSV недоступен: в web/lib/ledger.js нет parseCsv().");
    const parsed = engine.ledger.parseCsv(text);
    const snapshot = copy(state);
    try {
      const created = new Map();
      const rows = parsed.map((r, i) => {
        if (!r.asset) return this._tx(pid, r);
        const key = lc(r.asset);
        let a = state.assets.find((q) => q.portfolio_id === pid && lc(q.name) === key);
        if (!a) {
          const cls = r.asset_class || "other";
          if (!(cls in ASSET_CLASSES)) throw new UserError(`Строка ${i + 2}: неизвестный класс актива «${cls}» (допустимо: ${Object.keys(ASSET_CLASSES).join(", ")}).`);
          a = { id: state.nextId++, portfolio_id: pid, name: r.asset, class: cls, note: "" };
          state.assets.push(a);
          created.set(key, a.id);
        }
        const { asset, asset_class, ...rest } = r;   // eslint-disable-line no-unused-vars
        return this._tx(pid, { ...rest, asset_id: a.id });
      });
      for (const r of rows) {
        r.id = state.nextId++;
        state.transactions.push(r);
      }
      save();
      return rows.length;
    } catch (e) {
      state = snapshot;
      throw e;
    }
  },

  /** CSV операций портфеля (столбец asset — только при операциях с нерыночными активами). */
  exportCsv(pid) {
    load();
    if (typeof engine.ledger?.toCsv !== "function") throw new UserError("Выгрузка CSV недоступна: в web/lib/ledger.js нет toCsv().");
    const names = Object.fromEntries(state.assets.map((a) => [a.id, a.name]));
    return engine.ledger.toCsv(this.transactions(pid), { assetNames: names });
  },

  exportJson() { load(); return JSON.stringify(state, null, 2); },

  /**
   * Импорт JSON версии 2 (или 1 — мигрирует). mode: "replace" — заменить все данные; "merge" — добавить портфели
   * (с тем же названием — операции, активы и оценки в существующий). Возвращает число добавленных операций.
   */
  importJson(text, mode = "replace") {
    load();
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new UserError("Файл не читается: это не JSON. Загрузите файл, полученный через «Экспорт JSON».");
    }
    const inc = normalize(raw);
    if (mode === "replace") {
      if (!corrupt && state.portfolios.length) corrupt = JSON.stringify(state);   // текущие данные — в .bak перед заменой
      state = inc;
    } else {
      appendState(inc, { byName: true });
    }
    save();
    return inc.transactions.length;
  },

  // ------------------------------------------------------------ пример
  /** Копия состояния-примера (EXAMPLE_STATE); в localStorage ничего не пишется. */
  exampleState() { return copy(EXAMPLE_STATE); },

  /** Добавить портфели примера к своим (одноимённые переименовываются, id перенумеровываются). -> id новых портфелей. */
  loadExample() {
    load();
    const { portfolioIds } = appendState(normalize(copy(EXAMPLE_STATE)), { byName: false });
    save();
    return portfolioIds;
  },

  isEmpty() { load(); return !state.portfolios.length; },
};
