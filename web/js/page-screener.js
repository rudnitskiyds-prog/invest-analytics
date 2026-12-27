// Скринеры #/screener/stocks|issuers|funds|bonds: данные собирает сборщик, web/lib/screener.js их загружает,
// фильтрует и сортирует; здесь только элементы управления и вывод таблицы (web/CONTRACT.md, «Скринеры»).
// Поиск, сортировка и страница — в query внутри hash (ссылкой можно поделиться); фильтры колонок — в памяти.

import { DATA_BASE } from "./config.js";
import { downloadCsv, h, notice, put, tableWrap } from "./dom.js";
import { fundNews } from "./fund-news.js";
import { csvNum, fmtDate, fmtDateTime, fmtNum, fmtPct, parseNum } from "./format.js";
import { hint, TERMS } from "./glossary.js";
import { assetBadge, loadLogos, registerFundUk } from "./logo.js";
import { href, issuerHref, parseHash, setQuery, symbolHref } from "./router.js";
import { filterRows, loadScreener, sortRows } from "../lib/screener.js";

export const KINDS = { stocks: "Акции", issuers: "Эмитенты", funds: "Фонды", bonds: "Облигации" };
const GIR_URL = "https://bo.nalog.gov.ru/";
const TABS = { ...KINDS, deposits: "Вклады", indices: "Индексы и индикаторы", npf: "НПФ" };

/** Переключатель вкладок скринеров (общий для таблиц и страницы индексов). */
export const screenerTabs = (kind) => h("nav", { class: "scr-tabs", "aria-label": "Вид бумаг" }, Object.entries(TABS).map(([k, label]) =>
  h("a", { href: href(k === "npf" ? "/npf" : `/screener/${k}`), class: "scr-tab", "aria-current": k === kind ? "page" : null }, label)));
const PAGE_SIZE = 50;
const STRATEGY_HINT = {
  Индексный: "Пассивная стратегия по ПДУ, следует за рыночным индексом акций или облигаций Мосбиржи",
  Квазииндексный: "Пассивный фонд на индекс собственного провайдера (не Мосбиржи)",
  Пассивный: "Пассивный фонд на индикатор (денежный рынок, золото) или мультирыночный индекс — не индексный",
  Активный: "Активная стратегия по ПДУ",
};

/** Ключ колонки → термин глоссария (подсказка «?»), если ключ не совпадает с термином. */
const TERM_ALIAS = {
  score: "rating", rank: "rating", fee: "ter", commission: "ter", commission_pct: "ter", yield: "ytm",
  coupon_pct: "coupon", div_yield: "dividend", dividend_yield: "dividend", cagr_10y: "cagr",
  eff_simple: "effective_rate", eff_apy: "effective_rate_apy", income: "deposit_income",
  net_income_parent_continuing: "net_income_cont",
};

const cache = new Map(); // kind (у эмитентов — «issuers:<период>») → Promise<data>
let root = null;
let st = null;           // {kind, data, cols, query, els, cf}
const colFilters = {};   // фильтры колонок по виду скринера: переживают уход со страницы и «Назад»
let seq = 0;

// ---------------------------------------------------------------- общие помощники (их же использует page-portfolios.js)

const isNum = (x) => typeof x === "number" && Number.isFinite(x);

/** Крупные суммы: «13,5 млрд ₽». */
export function fmtBigRub(x) {
  if (!isNum(x)) return "—";
  const a = Math.abs(x);
  if (a >= 1e9) return `${fmtNum(x / 1e9, 1)} млрд ₽`;
  if (a >= 1e6) return `${fmtNum(x / 1e6, 1)} млн ₽`;
  return `${fmtNum(x, 0)} ₽`;
}

const KEY_DIGITS = { score: 0, price_pct: 2 };

/** Значение ячейки по типу колонки контракта: pct | pct2 | num | rub | text | date. */
export function fmtCell(type, v, key) {
  if (v == null || v === "") return "—";
  if (type === "pct") return fmtPct(v, 1);
  if (type === "pct2") return fmtPct(v, 2);
  if (type === "rub") return fmtBigRub(v);
  if (type === "date") return fmtDate(String(v));
  if (key in KEY_DIGITS && isNum(v)) return fmtNum(v, KEY_DIGITS[key]);
  if (type === "num") return isNum(v) ? fmtNum(v, Number.isInteger(v) ? 0 : Math.abs(v) >= 50 ? 1 : 2) : String(v);
  return String(v);
}

/** Значение для CSV: числа — запятая в дробях, без группировки. */
/** Значение для CSV: проценты (pct/pct2, доли) — ×100, чтобы совпадать с заголовком «…, %». */
export const csvCell = (v, type) => (isNum(v) ? csvNum(/^pct/.test(type) ? v * 100 : v) : v ?? "");
/** Заголовок CSV: у процентных колонок — «, %», если знака ещё нет. */
export const csvHead = (c) => (/^pct/.test(c.type) && !c.label.includes("%") ? `${c.label}, %` : c.label);

export const signClass = (v) => (isNum(v) && v !== 0 ? (v > 0 ? "pos" : "neg") : null);

/** Подсказка «?» по ключу колонки, если термин есть в глоссарии. */
export function colHint(key) {
  const t = TERMS[key] ? key : TERM_ALIAS[key];
  return t ? hint(t) : null;
}

/** Заголовок таблицы с сортировкой по клику (aria-sort на th, кнопка внутри — для клавиатуры). */
export function sortableHead(cols, sort, onSort, extra = null) {
  return h("thead", {}, h("tr", {}, cols.map((c) => {
    const num = c.type !== "text";
    const on = sort.key === c.key;
    return h("th", {
      scope: "col", class: num ? "num" : null,
      "aria-sort": on ? (sort.dir === "asc" ? "ascending" : "descending") : null,
    },
    h("button", { type: "button", class: "th-sort", onclick: () => onSort(c.key, num) },
      c.label, h("span", { class: "th-arrow", "aria-hidden": "true" }, on ? (sort.dir === "asc" ? "▲" : "▼") : "")),
    colHint(c.key), extra ? extra(c) : null);
  })));
}

/** Следующее состояние сортировки: та же колонка — сменить направление, новая — числа по убыванию. */
export const nextSort = (sort, key, num) => (sort.key === key
  ? { key, dir: sort.dir === "asc" ? "desc" : "asc" }
  : { key, dir: num ? "desc" : "asc" });

export const skeleton = () => h("div", { class: "skeleton", "aria-busy": "true", "aria-label": "Загрузка" },
  ...Array.from({ length: 8 }, () => h("span")));

// ---------------------------------------------------------------- страница

export function init() {}

export function onShow(route) {
  root = document.getElementById("screener-root");
  if (!root) return;
  const kind = [route?.params?.kind, (route?.path || "").split("/")[2]].find((k) => k in KINDS) || "stocks";
  render(kind);
}

export function onGlobalChange() {}

export function rerender() {
  if (st?.data) renderResults();
}

const BADGE_KIND = { stocks: "share", issuers: "share", funds: "fund", bonds: "bond" };

/** Эмитенты: строки скринера из web/lib/issuers.js (подгружается при открытии вкладки). secid — для поиска и логотипа. */
async function loadIssuersRows(period) {
  const { loadIssuersScreener } = await import("../lib/issuers.js");
  const d = await loadIssuersScreener(period || null, { base: DATA_BASE });
  return d && { ...d, rows: (d.rows || []).map((r) => ({ secid: r.ticker, ...r })) };
}

function load(kind, period = "") {
  const key = kind === "issuers" ? `issuers:${period}` : kind;
  if (!cache.has(key)) {
    const p = kind === "issuers" ? loadIssuersRows(period) : loadScreener(kind, { base: DATA_BASE });
    cache.set(key, p);
    p.catch(() => cache.delete(key)); // ошибку можно повторить при следующем заходе
  }
  return cache.get(key);
}

/** Строка ведёт на страницу эмитента (вкладка «Эмитенты») или бумаги. */
const rowHref = (r) => (st.kind === "issuers" ? issuerHref(r.ticker) : symbolHref(r.no_quotes ? r.isin : r.secid));

/** Источник над таблицей: у эмитентов и мультипликаторов акций — ГИР БО ФНС со ссылкой. */
function sourceLine(data) {
  const gir = h("a", { href: GIR_URL, target: "_blank", rel: "noopener" }, "ГИР БО ФНС");
  if (st.kind === "issuers") return [`Отчётность на ${fmtDate(data.updated)} · источники: официальные раскрытия эмитентов (сайты компаний, e-disclosure), `, gir, ", Банк России (формы 101/102); консолидированная отчётность МСФО, расчёт FinServ"];
  const base = `Данные на ${fmtDateTime(data.updated)} · источник: ${data.source || "—"}`;
  return st.kind === "stocks" ? [base, " · мультипликаторы: отчётность эмитентов (", gir, ", Банк России), расчёт FinServ"] : [base];
}

/** Выбор периода отчётности (вкладка «Эмитенты»): «Текущие» — последний год или LTM и последняя цена. */
function periodPicker(data) {
  const cur = q("p");
  return h("label", { class: "field" }, h("span", {}, "Период"),
    h("select", {
      onchange: (e) => {
        setQuery({ p: e.target.value, page: null });
        render("issuers");
      },
    }, (data.periods || []).map((p) => h("option", { value: p.key ?? "", selected: (p.key ?? "") === cur }, p.label))));
}

async function render(kind) {
  const my = ++seq;
  const period = kind === "issuers" ? parseHash().query.get("p") || "" : "";
  const body = h("div", { class: "scr-body" }, skeleton());
  put(root,
    h("div", { class: "panel-head" },
      h("h2", {}, "Скринеры"),
      screenerTabs(kind)),
    body);
  let data;
  try {
    [data] = await Promise.all([load(kind, period), loadLogos(kind === "bonds")]);
  } catch (e) {
    if (my !== seq) return;
    console.warn(e);
    put(body, notice("error", kind === "issuers"
      ? "Отчётность эмитентов пока недоступна: файл собирается ночью из ГИР БО ФНС. Загляните позже."
      : `Не удалось загрузить данные скринера: ${e?.message || e}. Обновите страницу чуть позже.`));
    return;
  }
  if (my !== seq) return;
  if (!data || !data.rows?.length || !data.columns?.length) {
    if (kind === "issuers" && period) {
      put(body, notice("info", "За выбранный период нет отчётности ни одного эмитента."),
        h("p", {}, h("a", { href: href("/screener/issuers") }, "Показать текущие мультипликаторы →")));
      return;
    }
    put(body, notice("info", kind === "issuers" ? "Отчётности эмитентов пока нет: она собирается ночью из ГИР БО ФНС. Загляните завтра." : `Данных по разделу «${KINDS[kind]}» пока нет: таблица собирается ночью из выгрузок Мосбиржи и T-Invest. Загляните завтра.`));
    return;
  }
  const { query } = parseHash();
  if (kind === "funds") registerFundUk(data.rows.map((r) => [r.secid, r.issuer])); // логотип УК у всех её фондов
  st = { kind, data, query, cols: loadCols(kind, data.columns), els: {}, cf: (colFilters[kind] ||= {}) };
  put(body,
    h("p", { class: "scr-meta muted" }, sourceLine(data)),
    controls(),
    st.els.count = h("p", { class: "scr-count muted", role: "status" }),
    st.els.table = h("div"),
    st.els.pager = h("nav", { class: "scr-pager", "aria-label": "Страницы таблицы" }));
  renderResults();
}

// ---------------------------------------------------------------- элементы управления

const q = (k) => st.query.get(k) ?? "";

function setQ(obj, { keepPage = false } = {}) {
  for (const [k, v] of Object.entries(obj)) {
    if (v == null || v === "") st.query.delete(k);
    else st.query.set(k, String(v));
  }
  if (!keepPage) st.query.delete("page");
  setQuery(Object.fromEntries([...Object.keys(obj), ...(keepPage ? [] : ["page"])].map((k) => [k, st.query.get(k)])));
  renderResults();
}

function controls() {
  const form = h("form", { class: "scr-controls card", onsubmit: (e) => e.preventDefault() },
    h("div", { class: "scr-fields" },
      st.kind === "issuers" ? periodPicker(st.data) : null,
      h("label", { class: "field scr-search" }, h("span", {}, "Поиск"),
        h("input", {
          type: "search", value: q("q"), placeholder: "Тикер или название", autocomplete: "off",
          oninput: (e) => setQ({ q: e.target.value.trim() }),
        }))),
    h("div", { class: "scr-actions" },
      columnPicker(),
      h("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: resetAll }, "Сбросить фильтры"),
      h("button", { type: "button", class: "btn btn-sm", onclick: exportCsv }, "Скачать CSV")));
  if (st.kind !== "funds") return form;
  // справа от поиска и кнопок — новости фондов (не внутри формы фильтров)
  return h("div", { class: "scr-top" }, form, fundNews());
}

function resetAll() {
  st.cf = colFilters[st.kind] = {};
  const keep = ["sort", "dir", "p"];
  const drop = [...st.query.keys()].filter((k) => !keep.includes(k));
  setQ(Object.fromEntries(drop.map((k) => [k, null])));
  render(st.kind);
}

// ---------------------------------------------------------------- выбор колонок (localStorage)

// меню «Колонки» (<details>) закрывается по нажатию мимо и по Esc
document.addEventListener("pointerdown", (e) => {
  for (const d of document.querySelectorAll(".scr-cols[open]")) if (!d.contains(e.target)) d.open = false;
});
document.addEventListener("keydown", (e) => {
  const d = e.key === "Escape" && document.querySelector(".scr-cols[open]");
  if (!d) return;
  d.open = false;
  d.querySelector("summary").focus();
});

const colsKey = (kind) => `fs-screener-cols-${kind}`;

function loadCols(kind, columns) {
  const all = columns.map((c) => c.key);
  try {
    const saved = JSON.parse(localStorage.getItem(colsKey(kind)) || "null");
    if (Array.isArray(saved)) {
      const keep = all.filter((k) => saved.includes(k));
      if (keep.length) return new Set(keep);
    }
  } catch {
    /* приватный режим или испорченное значение — все колонки */
  }
  return new Set(all);
}

function saveCols() {
  try {
    localStorage.setItem(colsKey(st.kind), JSON.stringify([...st.cols]));
  } catch {
    /* не сохранится между визитами — не страшно */
  }
}

function columnPicker() {
  const lockedKey = st.data.columns[0].key; // первая колонка (тикер) показывается всегда
  return h("details", { class: "scr-cols" },
    h("summary", { class: "btn btn-sm" }, "Колонки"),
    h("div", { class: "scr-cols-list" }, st.data.columns.map((c) => h("label", { class: "check" },
      h("input", {
        type: "checkbox", checked: st.cols.has(c.key), disabled: c.key === lockedKey,
        onchange: (e) => {
          if (e.target.checked) st.cols.add(c.key);
          else st.cols.delete(c.key);
          saveCols();
          renderResults();
        },
      }), " ", c.label))));
}

// ---------------------------------------------------------------- фильтр, сортировка, таблица

function currentSort() {
  const key = q("sort");
  if (!key && st.kind === "funds") return { key: "aum_rub", dir: "desc" };   // фонды по умолчанию — от большего СЧА к меньшему
  return { key: st.data.columns.some((c) => c.key === key) ? key : null, dir: q("dir") === "asc" ? "asc" : "desc" };
}

function selectedRows() {
  const sort = currentSort();
  const rows = applyColFilters(filterRows(st.data.rows, { q: q("q") }));
  return { rows: sort.key ? sortRows(rows, sort.key, sort.dir) : rows, sort };
}

function renderResults() {
  const { rows, sort } = selectedRows();
  const cols = st.data.columns.filter((c, i) => i === 0 || st.cols.has(c.key));
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, parseInt(q("page"), 10) || 1));
  const part = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  st.els.count.textContent = rows.length === st.data.rows.length
    ? `${st.kind === "issuers" ? "Эмитентов" : "Бумаг"}: ${fmtNum(rows.length)}`
    : `Найдено: ${fmtNum(rows.length)} из ${fmtNum(st.data.rows.length)}`;
  const onSort = (key, num) => {
    const n = nextSort(sort, key, num);
    setQ({ sort: n.key, dir: n.dir });
  };
  put(st.els.table, tableWrap(h("table", { class: "scr-table" },
    h("caption", { class: "sr-only" }, `${KINDS[st.kind]}: скринер`),
    sortableHead(cols, sort, onSort, colFilterBtn),
    h("tbody", {}, rows.length ? null : h("tr", {}, h("td", { colspan: cols.length, class: "no-data muted scr-empty" },
      "Под фильтры не попала ни одна бумага — ослабьте условия или сбросьте фильтры.")), part.map((r) => h("tr", {
      class: "row-link",
      onclick: (e) => { if ((!r.no_quotes || r.isin) && !e.target.closest("a, button")) location.hash = rowHref(r); },
    }, cols.map((c, i) => (i === 0
      ? h("th", { scope: "row", class: "scr-first" },
        r.no_quotes && !r.isin  // ПИФ без биржевых торгов и без ISIN: страницы нет
          ? h("span", { class: "scr-ticker", title: "Фонд не торгуется на бирже: данные из витрины ПИФ Банка России" }, assetBadge(r.secid, 24, BADGE_KIND[st.kind]), h("span", {}, r[c.key] ?? r.secid))
          : r.no_quotes  // ПИФ без биржевых торгов: карточка по ISIN (витрина ЦБ, сайт УК, структура)
          ? h("a", { href: symbolHref(r.isin), class: "scr-ticker", title: "Карточка фонда: данные ЦБ и сайта УК" }, assetBadge(r.secid, 24, BADGE_KIND[st.kind]), h("span", {}, r[c.key] ?? r.secid))
          : st.kind === "stocks" && r.issuer  // ссылка «Эмитент →» видна при наведении и фокусе; клик по строке — страница бумаги
          ? h("span", { class: "scr-first-in" },
            h("a", { href: symbolHref(r.secid), class: "scr-ticker" }, assetBadge(r.secid, 24, "share"), h("span", {}, r[c.key] ?? r.secid)),
            h("a", { href: issuerHref(r.issuer), class: "scr-iss-link", "aria-label": `Эмитент ${r.name || r.secid}: отчётность МСФО` }, "Эмитент →"))
          : h("a", { href: rowHref(r), class: "scr-ticker" }, assetBadge(r.secid, 24, BADGE_KIND[st.kind]), h("span", {}, r[c.key] ?? r.secid)))
      : h("td", { class: [c.type !== "text" ? "num" : "", c.type === "pct" && /cagr|ret|yield|ytd/.test(c.key) ? signClass(r[c.key]) : ""].filter(Boolean).join(" ") || null },
        c.key === "special" && r.special
          ? h("span", { class: "badge badge-rose", title: "Пометка по раскрытию УК и новостям о заблокированных фондах" }, r.special)
          : c.key === "strategy" && r.strategy
          ? h("span", { class: `badge ${{ Индексный: "badge-brand", Активный: "badge-sand" }[r.strategy] || ""}`.trim(), title: STRATEGY_HINT[r.strategy] || null }, r.strategy)
          : c.key === "issuer" && r.issuer
          ? h("span", { class: "scr-issuer" }, assetBadge(r.secid, 20, "fund"), h("span", {}, r.issuer))   // логотип УК — бренд ETF
          : fmtCell(c.type, r[c.key], c.key))))))))));
  put(st.els.pager, pages > 1 ? [
    h("button", { type: "button", class: "btn btn-sm", disabled: page <= 1, onclick: () => setQ({ page: page - 1 }, { keepPage: true }) }, "← Назад"),
    h("span", { class: "muted" }, `Страница ${page} из ${pages}`),
    h("button", { type: "button", class: "btn btn-sm", disabled: page >= pages, onclick: () => setQ({ page: page + 1 }, { keepPage: true }) }, "Вперёд →"),
  ] : []);
}

// ---------------------------------------------------------------- фильтры в шапке колонок (как в Excel)

const blank = (v) => v == null || v === "";
const isPctCol = (c) => /^pct/.test(c.type);

/** Применить фильтры колонок: текст — выбранные значения, числа и даты (ISO-строки) — «от/до»; пустые — по флажку «(Пусто)». */
function applyColFilters(rows) {
  const fs = Object.entries(st.cf);
  if (!fs.length) return rows;
  return rows.filter((r) => fs.every(([k, f]) => {
    const v = r[k];
    if (blank(v)) return f.blanks;
    if (f.vals) return f.vals.has(String(v));
    if (f.min != null && !(v >= f.min)) return false;
    if (f.max != null && !(v <= f.max)) return false;
    return true;
  }));
}

function colFilterBtn(c) {
  const on = !!st.cf[c.key];
  const btnEl = h("button", {
    type: "button", class: `cf-btn${on ? " is-on" : ""}`, "aria-haspopup": "dialog", "data-cf": c.key,
    "aria-label": `Фильтр: ${c.label}${on ? " (включён)" : ""}`, title: on ? "Фильтр включён" : "Фильтр",
    onclick: (e) => { e.stopPropagation(); openColFilter(c, e.currentTarget); },
  });
  const b = btnEl;
  b.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 3h12l-4.5 5.5V13l-3 1.5V8.5z" fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
  return b;
}

let pop = null;
/** Таблица перерисована — фокус на новую кнопку фильтра той же колонки. */
const focusCol = (key) => st.els.table.querySelector(`.cf-btn[data-cf="${key}"]`)?.focus();
function closePop() {
  if (!pop) return;
  pop.remove();
  pop = null;
  document.removeEventListener("pointerdown", outside, true);
  document.removeEventListener("keydown", onEsc, true);
}
window.addEventListener("hashchange", () => closePop());   // окно фильтра не остаётся на другой странице
const outside = (e) => { if (pop && !pop.contains(e.target) && !e.target.closest(".cf-btn")) closePop(); };
const onEsc = (e) => {
  if (e.key !== "Escape" || !pop) return;
  const key = pop.dataset.cf;
  closePop();
  focusCol(key);
};

function openColFilter(c, btn) {
  closePop();
  const num = c.type !== "text";
  const cur = st.cf[c.key] || null;
  const all = st.data.rows.map((r) => r[c.key]);
  const hasBlank = all.some(blank);
  const sortBtns = h("div", { class: "cf-sort" },
    h("button", { type: "button", class: "btn btn-sm", onclick: () => { closePop(); setQ({ sort: c.key, dir: "asc" }); focusCol(c.key); } }, num ? "По возрастанию" : "А → Я"),
    h("button", { type: "button", class: "btn btn-sm", onclick: () => { closePop(); setQ({ sort: c.key, dir: "desc" }); focusCol(c.key); } }, num ? "По убыванию" : "Я → А"));
  let body;
  let read;
  if (!num) {
    // Период — от свежего к старому (порядок списка периодов уже по убыванию даты), остальное по алфавиту.
    const ord = new Map((st.data.periods || []).map((p, i) => [p.label, i]));
    const rank = (v) => (c.key === "period_label" && ord.has(v) ? ord.get(v) : 1e9);
    const values = [...new Set(all.filter((v) => !blank(v)).map(String))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, "ru"));
    const checked = new Set(cur?.vals ? [...cur.vals] : values);
    let blanks = cur ? cur.blanks : true;
    const list = h("div", { class: "cf-list" });
    const search = h("input", { type: "search", placeholder: "Поиск", autocomplete: "off", "aria-label": "Поиск значения", oninput: () => draw() });
    const box = (label, on, change, cls = "") => h("label", { class: `cf-item ${cls}`.trim() },
      h("input", { type: "checkbox", checked: on, onchange: (e) => change(e.target.checked) }), h("span", { title: label }, label));
    const draw = () => {
      const qv = search.value.trim().toLowerCase();
      const shown = values.filter((v) => !qv || v.toLowerCase().includes(qv));
      const allOn = shown.every((v) => checked.has(v)) && (!hasBlank || blanks);
      put(list,
        box("(Выделить все)", allOn, (on) => { shown.forEach((v) => (on ? checked.add(v) : checked.delete(v))); if (hasBlank) blanks = on; draw(); }, "cf-all"),
        shown.slice(0, 400).map((v) => box(v, checked.has(v), (on) => { if (on) checked.add(v); else checked.delete(v); draw(); })),
        shown.length > 400 ? h("p", { class: "muted cf-more" }, `Ещё ${fmtNum(shown.length - 400)} — уточните поиск`) : null,
        hasBlank ? box("(Пусто)", blanks, (on) => { blanks = on; draw(); }) : null);
    };
    draw();
    body = [search, list];
    read = () => (checked.size === values.length && (blanks || !hasBlank) ? null : { vals: new Set(checked), blanks });
  } else {
    const date = c.type === "date";
    const pct = isPctCol(c);
    const k = pct ? 100 : 1;
    const inp = (v, ph) => h("input", date
      ? { type: "date", value: v || "", "aria-label": `${c.label} ${ph}` }
      : { type: "text", inputmode: "decimal", value: isNum(v) ? String(+(v * k).toFixed(4)).replace(".", ",") : "", placeholder: ph, "aria-label": `${c.label} ${ph}` });
    const bound = (el) => {
      if (date) return el.value || null;
      const x = parseNum(el.value);
      return Number.isFinite(x) ? x / k : null;
    };
    const lo = inp(cur?.min, "от");
    const hi = inp(cur?.max, "до");
    const bl = h("input", { type: "checkbox", checked: cur ? cur.blanks : true });
    body = [h("div", { class: date ? "cf-range cf-dates" : "cf-range" },
      date ? [h("span", {}, "от"), lo, h("span", {}, "до"), hi] : [lo, h("span", { "aria-hidden": "true" }, "–"), hi, pct ? h("span", { class: "muted" }, "%") : null]),
      hasBlank ? h("label", { class: "cf-item" }, bl, h("span", {}, "(Пусто) — показывать строки без значения")) : null];
    read = () => {
      const min = bound(lo);
      const max = bound(hi);
      const blanks = hasBlank ? bl.checked : true;
      return min === null && max === null && blanks ? null : { min, max, blanks };
    };
  }
  const apply = () => {
    const f = read();
    if (f) st.cf[c.key] = f;
    else delete st.cf[c.key];
    closePop();
    setQ({});
    focusCol(c.key);
  };
  pop = h("div", { class: "cf-pop card", role: "dialog", "aria-label": `Фильтр: ${c.label}`, "data-cf": c.key },
    h("p", { class: "cf-title" }, c.label),
    sortBtns, body,
    h("div", { class: "cf-actions" },
      h("button", { type: "button", class: "btn btn-primary btn-sm", onclick: apply }, "Применить"),
      h("button", { type: "button", class: "btn btn-sm", onclick: () => { delete st.cf[c.key]; closePop(); setQ({}); focusCol(c.key); } }, "Очистить")));
  document.body.append(pop);
  const r = btn.getBoundingClientRect();
  const w = Math.min(320, window.innerWidth - 24);
  pop.style.width = `${w}px`;
  pop.style.left = `${Math.max(12, Math.min(r.left + window.scrollX, window.scrollX + window.innerWidth - w - 12))}px`;
  pop.style.top = `${r.bottom + window.scrollY + 6}px`;
  pop.querySelector("input")?.focus();
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", onEsc, true);
}

function exportCsv() {
  const { rows } = selectedRows();
  const cols = st.data.columns.filter((c, i) => i === 0 || st.cols.has(c.key));
  downloadCsv(`screener-${st.kind}.csv`, [cols.map(csvHead), ...rows.map((r) => cols.map((c) => csvCell(r[c.key], c.type)))]);
}

// Данные берутся из public/data — engine (web/lib) для показа не нужен.
export const STATIC = true;
