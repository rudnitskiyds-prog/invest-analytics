// Скринер «Вклады» #/screener/deposits (web/CONTRACT.md, раздел «Вклады»). Данные трёх агрегаторов
// (Сравни, Банки.ру, Финуслуги) собирает сборщик в public/data/deposits.json; web/lib/deposits.js загружает их,
// фильтрует и считает эффективную ставку и доход. Здесь — только элементы управления, таблица и диаграмма.
// Состояние фильтров — в query внутри hash (#/screener/deposits?term=6m&amt=500000), ссылкой можно поделиться.

import { DATA_BASE } from "./config.js";
import { palette, renderChart, themeColors } from "./charts.js";
import { downloadCsv, h, notice, put, tableWrap } from "./dom.js";
import { csvNum, fmtDateTime, fmtNum, fmtPct, fmtRub, parseNum } from "./format.js";
import { hint } from "./glossary.js";
import { csvHead, nextSort, screenerTabs, skeleton, sortableHead } from "./page-screener.js";
import { parseHash, setQuery } from "./router.js";
import { isDemo } from "./state.js";
import { sortRows } from "../lib/screener.js";

const PAGE_SIZE = 50;
const DEFAULT_AMOUNT = 500_000;
const COLS_KEY = "fs-screener-cols-deposits";

/** Обязательные ссылки на источники (условие разрешения владельцев) — даже если в файле их нет. */
const SOURCE_INFO = {
  sravni: { name: "Сравни", url: "https://www.sravni.ru/vklady/" },
  banki: { name: "Банки.ру", url: "https://www.banki.ru/products/deposits/" },
  finuslugi: { name: "Финуслуги", url: "https://finuslugi.ru/vklady" },
};

const CAP_RU = {
  none: "без капитализации", daily: "ежедневно", monthly: "ежемесячно", quarterly: "ежеквартально",
  semiannual: "раз в полгода", annual: "раз в год",
};
const PAYOUT_RU = { end: "в конце срока", monthly: "ежемесячно", quarterly: "ежеквартально", annual: "раз в год" };
const EARLY_RU = { rate_kept: "ставка сохраняется", reduced: "по сниженной ставке" };

/** Колонки на случай, если в web/lib/deposits.js нет COLUMNS_DEPOSITS (порядок — как в контракте). */
const FALLBACK_COLUMNS = [
  { key: "bank", label: "Банк", type: "text", group: "Вклад" },
  { key: "name", label: "Вклад", type: "text", group: "Вклад" },
  { key: "term_days", label: "Срок", type: "days", group: "Вклад" },
  { key: "rate", label: "Ставка", type: "pct", group: "Ставка" },
  { key: "eff_simple", label: "Эфф. за срок", type: "pct", group: "Ставка" },
  { key: "eff_apy", label: "Эфф. APY", type: "pct", group: "Ставка" },
  { key: "capitalization", label: "Капитализация", type: "text", group: "Условия" },
  { key: "payout", label: "Выплата", type: "text", group: "Условия" },
  { key: "replenish", label: "Пополнение", type: "bool", group: "Условия" },
  { key: "withdraw", label: "Снятие", type: "bool", group: "Условия" },
  { key: "amount_min", label: "Мин. сумма", type: "rub", group: "Условия" },
  { key: "income", label: "Доход", type: "rub", group: "На вашу сумму" },
  { key: "total", label: "Итог", type: "rub", group: "На вашу сумму" },
  { key: "sources", label: "Источники", type: "text", group: "Источники" },
];
/** Колонки, которые интерфейс добавляет сам, если их нет в COLUMNS_DEPOSITS. */
const EXTRA_COLUMNS = ["income", "total", "sources"];
/** Колонки без сортировки по значению (массивы). */
const NO_SORT = new Set(["sources", "conditions"]);

let lib = null;          // модуль web/lib/deposits.js (динамический импорт: страница не роняет сайт, если его нет)
let dataPromise = null;
let keyRatePromise = null;
let root = null;
let st = null;           // {data, columns, cols, query, els, rows}
let seq = 0;
let drawnHash = null;

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
/** Дата-время или «—» (fmtDateTime(null) дал бы 01.01.1970). */
const dt = (x) => (x ? fmtDateTime(x) : "—");

// ---------------------------------------------------------------- загрузка

async function loadLib() {
  lib ||= await import("../lib/deposits.js");
  return lib;
}

/** deposits.json через loadDeposits; в демо-режиме без файла lib сам отдаёт DEMO_DEPOSITS (с eff-полями). */
function loadData() {
  dataPromise ||= loadLib().then((L) => L.loadDeposits(DATA_BASE, { demo: isDemo() }));
  dataPromise.then((d) => { if (!d?.data?.length) dataPromise = null; }, () => { dataPromise = null; });
  return dataPromise;
}

/** Последнее значение ключевой ставки ЦБ из key_rate.json ({data: [[дата, доля], …]}); нет файла — null. */
function loadKeyRate() {
  keyRatePromise ||= fetch(`${DATA_BASE}key_rate.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      const last = Array.isArray(j?.data) ? j.data[j.data.length - 1] : null;
      return last && isNum(last[1]) ? { date: last[0], value: last[1] } : null;
    })
    .catch(() => null);
  return keyRatePromise;
}

// ---------------------------------------------------------------- страница

export function init() {}

export function onShow() {
  root = document.getElementById("deposits-root");
  if (!root) return;
  // onShow зовётся повторно (STATIC и после загрузки lib) — не перерисовывать то же самое (сбросило бы фокус)
  if (drawnHash === location.hash && st && root.contains(st.els.table)) return;
  render();
}

export function onGlobalChange() {}
export function rerender() {
  if (st?.data) renderResults();
}

const head = () => h("div", { class: "panel-head" },
  h("h2", {}, "Вклады"),
  screenerTabs("deposits"),
  h("p", { class: "lead" }, "Банковские вклады в рублях: ставки, эффективная доходность и доход на вашу сумму. Данные агрегаторов Сравни, Банки.ру и Финуслуги, регион — Москва."));

async function render() {
  const my = ++seq;
  const body = h("div", { class: "scr-body" }, skeleton());
  put(root, head(), body);
  let data;
  try {
    data = await loadData();
  } catch (e) {
    if (my !== seq) return;
    console.warn(e);
    const text = lib ? `Не удалось загрузить данные по вкладам: ${e?.message || e}.` : "Модуль витрины вкладов не загрузился.";
    put(body, notice("error", `${text} Обновите страницу чуть позже.`),
      sourcesBar(null));
    return;
  }
  if (my !== seq) return;
  if (!data?.data?.length && data?.error) {
    put(body, notice("error", `${data.error}. Обновите страницу чуть позже.`), sourcesBar(data));
    return;
  }
  if (!data?.data?.length) {
    put(body, notice("info", "Данных по вкладам пока нет: витрина собирается раз в сутки из выгрузок Сравни, Банки.ру и Финуслуг. Загляните завтра."),
      sourcesBar(data));
    return;
  }
  const columns = buildColumns(lib.COLUMNS_DEPOSITS);
  st = { data, columns, query: parseHash().query, cols: loadCols(columns), els: {}, rows: [] };
  drawnHash = location.hash;
  put(body,
    sourcesBar(data),
    controls(),
    st.els.kpis = h("div", { class: "kpis dep-kpis", "aria-live": "polite" }),
    chartCard(),
    st.els.count = h("p", { class: "scr-count muted", role: "status" }),
    st.els.table = h("div"),
    st.els.pager = h("nav", { class: "scr-pager", "aria-label": "Страницы таблицы" }));
  renderResults();
  loadKeyRate().then((kr) => { if (st?.data === data) { st.keyRate = kr; renderKpis(); } });
}

function buildColumns(fromLib) {
  const base = Array.isArray(fromLib) && fromLib.length ? fromLib.map((c) => ({ ...c })) : FALLBACK_COLUMNS.map((c) => ({ ...c }));
  const has = new Set(base.map((c) => c.key));
  for (const k of EXTRA_COLUMNS) if (!has.has(k)) base.push(FALLBACK_COLUMNS.find((c) => c.key === k));
  // банк — всегда первым (закреплённая колонка)
  const i = base.findIndex((c) => c.key === "bank");
  if (i > 0) base.unshift(...base.splice(i, 1));
  return base;
}

// ---------------------------------------------------------------- плашка источников

function sourcesBar(data) {
  const byId = new Map((data?.sources || []).map((s) => [s.id, s]));
  const ids = [...new Set([...Object.keys(SOURCE_INFO), ...byId.keys()])];
  const items = ids.map((id) => {
    const s = byId.get(id) || {};
    const info = SOURCE_INFO[id] || {};
    const name = s.name || info.name || id;
    const url = info.url || s.url;
    return h("li", {},
      url ? h("a", { href: url, target: "_blank", rel: "noopener" }, name) : name,
      isNum(s.count) ? h("span", { class: "muted" }, ` — ${fmtNum(s.count)} предл.`) : null,
      s.ok === false ? h("span", { class: "badge badge-sand dep-stale", title: s.error || "" },
        s.updated ? `не обновился, данные на ${dt(s.updated)}` : "не обновился") : null);
  });
  return h("aside", { class: "dep-sources card", "aria-label": "Источники данных" },
    h("p", {}, h("b", {}, "Данные: "), data?.demo ? "демонстрационный набор с условными ставками; реальные ставки — у источников:" : "агрегаторы вкладов (ссылки — на их витрины):"),
    h("ul", { class: "dep-src-list" }, items),
    h("p", { class: "muted" },
      data?.updated && !data.demo ? `Обновлено ${dt(data.updated)}` : null,
      data?.updated && !data.demo && data.region ? ` · регион: ${data.region}` : null),
    h("p", { class: "dep-disclaimer muted" },
      "Ставки справочные, уточняйте в банке перед открытием вклада. Не является индивидуальной инвестиционной рекомендацией."));
}

// ---------------------------------------------------------------- элементы управления

const q = (k) => st.query.get(k) ?? "";
const flag = (k) => q(k) === "1";

function setQ(obj, { keepPage = false, redraw = true } = {}) {
  for (const [k, v] of Object.entries(obj)) {
    if (v == null || v === "" || v === false) st.query.delete(k);
    else st.query.set(k, String(v));
  }
  if (!keepPage) st.query.delete("page");
  setQuery(Object.fromEntries([...Object.keys(obj), ...(keepPage ? [] : ["page"])].map((k) => [k, st.query.get(k)])));
  drawnHash = location.hash;
  if (redraw) renderResults();
}

function amount() {
  const x = parseNum(q("amt"));
  return isNum(x) && x > 0 ? x : DEFAULT_AMOUNT;
}

function termButtons() {
  const buckets = [{ key: "", label: "любой" }, ...(lib.TERM_BUCKETS || [])];
  const btns = buckets.map((b) => h("button", {
    type: "button", class: "seg-btn", "aria-pressed": String(q("term") === b.key),
    onclick: () => {
      btns.forEach((x, i) => x.setAttribute("aria-pressed", String(buckets[i].key === b.key)));
      setQ({ term: b.key });
    },
  }, b.label));
  return h("div", { class: "seg dep-terms", role: "group", "aria-label": "Срок вклада" }, btns);
}

function toggle(id, label, extra = null) {
  return h("label", { class: "chip" },
    h("input", { type: "checkbox", checked: flag(id), onchange: (e) => setQ({ [id]: e.target.checked ? "1" : null }) }),
    label, extra);
}

function selectField(id, label, options) {
  const sel = h("select", { onchange: (e) => setQ({ [id]: e.target.value }) },
    h("option", { value: "" }, "Все"),
    options.map(([v, t]) => h("option", { value: v }, t)));
  sel.value = q(id);
  if (sel.value !== q(id)) sel.value = "";
  return h("label", { class: "field" }, h("span", {}, label), sel);
}

function controls() {
  const rows = st.data.data;
  const banks = [...new Set(rows.map((r) => r.bank).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  const srcIds = [...new Set(rows.flatMap((r) => (r.sources || []).map((s) => s.id)).filter(Boolean))];
  const srcName = (id) => st.data.sources?.find((s) => s.id === id)?.name || SOURCE_INFO[id]?.name || id;
  const amt = h("input", {
    type: "text", inputmode: "numeric", value: fmtNum(amount()), autocomplete: "off", "aria-describedby": "dep-amt-note",
    onchange: (e) => {
      const x = parseNum(e.target.value);
      const ok = isNum(x) && x > 0;
      e.target.value = fmtNum(ok ? x : DEFAULT_AMOUNT);
      setQ({ amt: ok && x !== DEFAULT_AMOUNT ? Math.round(x) : null });
    },
  });
  const fields = [
    h("label", { class: "field" }, h("span", {}, "Сумма вклада, ₽"), amt,
      h("small", { id: "dep-amt-note", class: "muted" }, "Отсекает вклады с другой мин./макс. суммой")),
    h("label", { class: "field" }, h("span", {}, "Ставка от, % год."),
      h("input", {
        type: "text", inputmode: "decimal", value: q("rmin"), placeholder: "например, 15", autocomplete: "off",
        onchange: (e) => setQ({ rmin: e.target.value.trim() }),
      })),
    selectField("bank", "Банк", banks.map((b) => [b, b])),
    selectField("src", "Источник", srcIds.map((id) => [id, srcName(id)])),
    h("label", { class: "field scr-search" }, h("span", {}, "Поиск"),
      h("input", {
        type: "search", value: q("q"), placeholder: "Банк или название вклада", autocomplete: "off",
        oninput: (e) => setQ({ q: e.target.value.trim() }),
      })),
  ];
  return h("form", { class: "scr-controls card dep-controls", onsubmit: (e) => e.preventDefault(), "aria-label": "Фильтры вкладов" },
    h("div", { class: "dep-row" }, h("span", { class: "dep-row-label", id: "dep-term-label" }, "Срок"), termButtons()),
    h("div", { class: "scr-fields" }, fields),
    h("fieldset", { class: "dep-row dep-toggles" },
      h("legend", { class: "dep-row-label" }, "Условия"),
      h("div", { class: "chip-list" },
        toggle("cap", "С капитализацией", hint("capitalization")),
        toggle("repl", "Пополнение"),
        toggle("wd", "Частичное снятие"),
        toggle("onl", "Открытие онлайн"),
        toggle("nonew", "Скрыть «только для новых клиентов»"))),
    h("div", { class: "scr-actions" },
      columnPicker(),
      h("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: resetAll }, "Сбросить фильтры"),
      h("button", { type: "button", class: "btn btn-sm", onclick: exportCsv }, "Скачать CSV")));
}

function resetAll() {
  const keep = ["sort", "dir"];
  const drop = [...st.query.keys()].filter((k) => !keep.includes(k));
  setQ(Object.fromEntries(drop.map((k) => [k, null])), { redraw: false });
  render();
}

// ---------------------------------------------------------------- выбор колонок (localStorage)

function loadCols(columns) {
  const all = columns.map((c) => c.key);
  try {
    const saved = JSON.parse(localStorage.getItem(COLS_KEY) || "null");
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
    localStorage.setItem(COLS_KEY, JSON.stringify([...st.cols]));
  } catch {
    /* не сохранится между визитами — не страшно */
  }
}

function columnPicker() {
  const locked = st.columns[0].key;
  return h("details", { class: "scr-cols" },
    h("summary", { class: "btn btn-sm" }, "Колонки"),
    h("div", { class: "scr-cols-list" }, st.columns.map((c) => h("label", { class: "check" },
      h("input", {
        type: "checkbox", checked: st.cols.has(c.key), disabled: c.key === locked,
        onchange: (e) => {
          if (e.target.checked) st.cols.add(c.key);
          else st.cols.delete(c.key);
          saveCols();
          renderResults();
        },
      }), " ", c.label))));
}

// ---------------------------------------------------------------- фильтр и сортировка

/** Фильтр для filterDeposits (контракт): проценты из поля — в доли. */
function currentFilter() {
  const bucket = (lib.TERM_BUCKETS || []).find((b) => b.key === q("term"));
  const rmin = parseNum(q("rmin"));
  const yes = (k) => (flag(k) ? true : null);
  return {
    amount: amount(),
    termMin: bucket ? bucket.min ?? null : null,
    termMax: bucket ? bucket.max ?? null : null,
    rateMin: isNum(rmin) ? rmin / 100 : null,
    capitalization: flag("cap") ? Object.keys(lib.CAP_PER_YEAR || CAP_RU).filter((k) => k !== "none") : [],
    payout: [],
    replenish: yes("repl"),
    withdraw: yes("wd"),
    online: yes("onl"),
    hideNewClientsOnly: flag("nonew"),
    banks: q("bank") ? [q("bank")] : [],
    sources: q("src") ? [q("src")] : [],
    q: q("q"),
  };
}

function currentSort() {
  const key = q("sort");
  const ok = st.columns.some((c) => c.key === key) && !NO_SORT.has(key);
  return ok ? { key, dir: q("dir") === "asc" ? "asc" : "desc" } : { key: "eff_simple", dir: "desc" };
}

/** Отфильтрованные и отсортированные строки; доход и итог на введённую сумму — depositIncome из lib. */
function selectedRows() {
  const S = amount();
  const rows = lib.filterDeposits(st.data.data, currentFilter()).map((r) => {
    const income = lib.depositIncome(S, r.rate, r.term_days, r.capitalization);
    return { ...r, income, total: isNum(income) ? S + income : null };
  });
  const sort = currentSort();
  return { rows: sortRows(rows, sort.key, sort.dir), sort };
}

// ---------------------------------------------------------------- вывод

function renderResults() {
  const { rows, sort } = selectedRows();
  st.rows = rows;
  renderKpis();
  renderScatter();
  renderTable(rows, sort);
}

function median(xs) {
  const v = xs.filter(isNum).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function renderKpis() {
  if (!st?.els.kpis) return;
  const rows = st.rows;
  const bucket = (lib.TERM_BUCKETS || []).find((b) => b.key === q("term"));
  // срок выбран — эфф. за срок (как у банков); «любой» — сложная годовая (APY), она сравнима между сроками
  const key = bucket ? "eff_simple" : "eff_apy";
  const best = rows.reduce((b, r) => (isNum(r[key]) && (!b || r[key] > b[key]) ? r : b), null);
  const kr = st.keyRate;
  const kpi = (name, value, sub, extra = {}) => h("div", { class: "kpi", ...extra },
    h("div", { class: "kpi-name" }, name), h("div", { class: "kpi-value" }, value), sub ? h("div", { class: "kpi-sub" }, sub) : null);
  put(st.els.kpis,
    kpi(bucket ? ["Лучшая эффективная ставка", hint("effective_rate")] : ["Лучшая эффективная ставка, сложная годовая", hint("effective_rate_apy")],
      best ? fmtPct(best[key], 2) : "—",
      best ? [h("b", {}, best.bank), ` · ${best.name}, ${fmtNum(best.term_days)} дн.; номинальная ${fmtPct(best.rate, 2)}`] : (bucket ? `срок ${bucket.label}` : "нет вкладов под фильтр")),
    kpi("Медиана эффективной ставки", fmtPct(median(rows.map((r) => r.eff_simple)), 2),
      bucket ? `срок ${bucket.label}` : "все сроки"),
    kpi("Вкладов / банков", `${fmtNum(rows.length)} / ${fmtNum(new Set(rows.map((r) => r.bank)).size)}`,
      `из ${fmtNum(st.data.data.length)} в витрине`),
    kpi("Ключевая ставка ЦБ", kr ? fmtPct(kr.value, 2) : "—",
      kr ? `для сравнения · на ${dt(kr.date).slice(0, 10)}` : "файл ключевой ставки недоступен",
      { class: "kpi bench" }));
}

// ---------------------------------------------------------------- диаграмма «срок — ставка»

function chartCard() {
  st.els.canvas = h("canvas", { role: "img", "aria-label": "Диаграмма: срок вклада в днях и эффективная ставка; данные — в таблице ниже" });
  return h("section", { class: "card dep-chart" },
    h("div", { class: "chart-head" },
      h("div", {},
        h("h3", { class: "card-title" }, "Срок и ставка"),
        h("p", { class: "card-sub" }, "Точка — вклад, линия — лучшая эффективная ставка на каждом сроке. Нажмите на точку, чтобы найти вклад в таблице."))),
    h("div", { class: "chart-box short" }, st.els.canvas));
}

/** Лучшая эффективная ставка на каждом сроке (для линии): максимум среди показанных вкладов. */
function bestByTerm(rows) {
  const m = new Map();
  for (const r of rows) {
    if (!isNum(r.term_days) || !isNum(r.eff_simple)) continue;
    if (!m.has(r.term_days) || r.eff_simple > m.get(r.term_days).eff_simple) m.set(r.term_days, r);
  }
  return [...m.values()].sort((a, b) => a.term_days - b.term_days);
}

function renderScatter() {
  const canvas = st.els.canvas;
  if (!canvas || !window.Chart) {
    if (canvas && !window.Chart) put(canvas.parentElement, notice("warn", "Библиотека графиков не загрузилась — диаграмма недоступна, таблица ниже работает."));
    return;
  }
  const rows = st.rows.filter((r) => isNum(r.term_days) && isNum(r.eff_simple));
  const best = bestByTerm(rows);
  const P = palette();
  const hl = st.highlight;
  renderChart(canvas, () => {
    const t = themeColors();
    const pct = (v) => `${fmtNum(v * 100, Math.abs(v) < 0.1 ? 1 : 0)} %`;
    return {
      type: "scatter",
      data: {
        datasets: [
          {
            label: "Вклады",
            data: rows.map((r) => ({ x: r.term_days, y: r.eff_simple, r })),
            backgroundColor: rows.map((r) => (r.id === hl ? P[4] : `${P[1]}99`)),
            borderColor: rows.map((r) => (r.id === hl ? P[0] : t.surface)),
            borderWidth: 1,
            pointRadius: rows.map((r) => (r.id === hl ? 8 : 4)),
            pointHoverRadius: 7,
            pointStyle: "circle",
            order: 1,
          },
          {
            label: "Лучшая ставка на сроке",
            data: best.map((r) => ({ x: r.term_days, y: r.eff_simple, r })),
            showLine: true, borderColor: P[0], backgroundColor: P[0], borderWidth: 2,
            pointStyle: "line", pointRadius: 0, pointHoverRadius: 0, pointHitRadius: 0, tension: 0, order: 0,
          },
        ],
      },
      options: {
        color: t.text,
        layout: { padding: { right: 18, bottom: 4 } },
        interaction: { mode: "nearest", intersect: true },
        onHover: (e, els) => { e.native.target.style.cursor = els.length ? "pointer" : "default"; },
        onClick: (e, els) => {
          const el = els.find((x) => x.datasetIndex === 0) || els[0];
          const r = el && e.chart.data.datasets[el.datasetIndex].data[el.index]?.r;
          if (r) focusRow(r.id);
        },
        plugins: {
          legend: { display: true, position: "top", align: "start", labels: { color: t.text, usePointStyle: true, pointStyleWidth: 18, padding: 12 } },
          tooltip: {
            backgroundColor: "rgba(255,255,255,.98)", titleColor: t.text, bodyColor: t.text, borderColor: t.grid, borderWidth: 1, padding: 10,
            filter: (it) => it.datasetIndex === 0,
            callbacks: {
              title: (items) => { const r = items[0]?.raw?.r; return r ? `${r.bank} — ${r.name}${r.via === "finuslugi" ? " (через Финуслуги)" : ""}` : ""; },
              label: (it) => {
                const r = it.raw.r;
                return [
                  ` Срок: ${fmtNum(r.term_days)} дн.`,
                  ` Ставка: ${fmtPct(r.rate, 2)} (${CAP_RU[r.capitalization] || "—"})`,
                  ` Эфф. за срок: ${fmtPct(r.eff_simple, 2)}`,
                  ` Эфф. APY: ${fmtPct(r.eff_apy, 2)}`,
                ];
              },
            },
          },
        },
        scales: {
          x: {
            type: "linear", beginAtZero: true,
            title: { display: true, text: "Срок вклада, дней", color: t.muted },
            grid: { color: t.grid }, border: { color: t.grid },
            ticks: { color: t.muted, maxTicksLimit: window.innerWidth < 600 ? 4 : 10, callback: (v) => fmtNum(Number(v)) },
          },
          y: {
            type: "linear",
            title: { display: true, text: "Эфф. ставка за срок, % год.", color: t.muted },
            grid: { color: t.grid }, border: { display: false },
            ticks: { color: t.muted, maxTicksLimit: 8, callback: (v) => pct(Number(v)) },
          },
        },
      },
    };
  });
}

/** Клик по точке: открыть страницу таблицы со строкой, прокрутить к ней и подсветить. */
function focusRow(id) {
  st.highlight = id;
  const i = st.rows.findIndex((r) => r.id === id);
  if (i < 0) return;
  const page = Math.floor(i / PAGE_SIZE) + 1;
  if (page !== currentPage(st.rows.length)) setQ({ page: page > 1 ? page : null }, { keepPage: true, redraw: false });
  renderScatter();
  renderTable(st.rows, currentSort());
  const tr = st.els.table.querySelector(`tr[data-id="${CSS.escape(id)}"]`);
  if (tr) {
    tr.scrollIntoView({ behavior: "smooth", block: "center" });
    tr.focus({ preventScroll: true });
  }
}

// ---------------------------------------------------------------- таблица

function currentPage(n) {
  const pages = Math.max(1, Math.ceil(n / PAGE_SIZE));
  return Math.min(pages, Math.max(1, parseInt(q("page"), 10) || 1));
}

const yesNo = (v) => (v === true ? "да" : v === false ? "нет" : "—");

function bankCell(r) {
  const logo = r.bank_logo
    ? h("img", { class: "dep-logo", src: r.bank_logo, alt: "", width: "24", height: "24", loading: "lazy", decoding: "async", onerror: (e) => e.target.replaceWith(initials(r.bank)) })
    : initials(r.bank);
  return h("span", { class: "dep-bank" }, logo, h("span", {}, r.bank || "—"));
}
const initials = (name) => h("span", { class: "dep-logo dep-logo-txt", "aria-hidden": "true" }, String(name || "?").replace(/^(банк|ПАО|АО)\s+/i, "").slice(0, 1).toUpperCase());

/** Приоритет площадок при расхождении ставок: в строке — номинальная ставка первой по списку (web/CONTRACT.md). */
const SOURCE_PRIORITY = ["banki", "finuslugi", "sravni"];
const PRIORITY_TEXT = "Банки.ру → Финуслуги → Сравни";
const srcName = (id) => SOURCE_INFO[id]?.name || st?.data?.sources?.find((x) => x.id === id)?.name || id;

/**
 * Ставка источника с пометками: «(эфф.)» — эффективная (rate_kind: "effective", у Сравни при капитализации);
 * «(при капитализации …)» — номинальная ставка при своей капитализации источника.
 */
const srcRate = (s) => `${fmtPct(s.rate, 2)}${s.rate_kind === "effective" ? " (эфф.)" : ""}${s.capitalization ? ` (капитализация ${CAP_RU[s.capitalization] || s.capitalization})` : ""}`;

/** Источник, чья ставка в строке: первый по приоритету без rate_kind "effective" и без своей капитализации, со ставкой = rate строки. */
function rateSource(r) {
  const cand = (r.sources || []).filter((s) => s && s.rate_kind !== "effective" && !("capitalization" in s) && isNum(s.rate))
    .sort((a, b) => (SOURCE_PRIORITY.indexOf(a.id) + 1 || 99) - (SOURCE_PRIORITY.indexOf(b.id) + 1 || 99));
  return cand.find((s) => isNum(r.rate) && Math.abs(s.rate - r.rate) < 1e-9) || null;
}

function sourcesCell(r) {
  const list = (r.sources || []).filter((s) => s?.url || s?.id);
  const main = list.length > 1 ? rateSource(r) : null;
  const links = list.map((s) => {
    const name = srcName(s.id);
    const isMain = s === main;
    const label = `${isNum(s.rate) ? `${name}: ${srcRate(s)}` : name}${isMain ? " — ставка в таблице" : ""}`;
    const text = isMain ? h("b", {}, `${name} ✓`) : name;
    return s.url ? h("a", { href: s.url, target: "_blank", rel: "noopener", title: label, "aria-label": `${label} — страница вклада` }, text) : h("span", { title: label }, text);
  });
  const out = [];
  links.forEach((a, i) => { if (i) out.push(", "); out.push(a); });
  if (r.rate_mismatch) {
    const id = `dep-mm-${String(r.id).replace(/[^\w-]/g, "")}`;
    const others = list.filter((s) => s !== main && isNum(s.rate)).map((s) => `${srcName(s.id)} — ${srcRate(s)}`).join("; ");
    out.push(" ", h("span", { class: "gl dep-mm" },
      h("button", { type: "button", class: "gl-btn dep-mm-btn", popovertarget: id, "aria-label": "Ставки источников расходятся — подробнее" }, "!"),
      h("span", { id, popover: "auto", class: "gl-pop" },
        h("b", {}, "Ставки у площадок расходятся."), " ",
        main ? ["В таблице — ставка ", h("b", {}, `${srcName(main.id)} ✓ ${srcRate(main)}`), ` (приоритет: ${PRIORITY_TEXT})`]
          : `В таблице — номинальная ставка по приоритету площадок: ${PRIORITY_TEXT}`,
        others ? `; у других площадок — ${others}.` : ".",
        " Уточните ставку в банке.")));
  }
  return out.length ? out : "—";
}

const VIA_NOTE = "Вклад оформляется на платформе Финуслуги; условия могут отличаться от вклада в отделении или приложении банка.";
let viaSeq = 0;

/** Бейдж «через Финуслуги» (via === "finuslugi") с пояснением по нажатию; без поля via — ничего. */
function viaBadge(r) {
  if (r.via !== "finuslugi") return null;
  const id = `dep-via-${++viaSeq}`;
  return h("span", { class: "dep-via" },
    h("button", { type: "button", class: "badge badge-brand dep-via-btn", popovertarget: id, "aria-label": `Через Финуслуги: ${VIA_NOTE}` }, "через Финуслуги"),
    h("span", { id, popover: "auto", class: "gl-pop" }, h("b", {}, "Через Финуслуги."), ` ${VIA_NOTE}`));
}

function cellValue(c, r) {
  const v = r[c.key];
  if (c.key === "bank") return bankCell(r);
  if (c.key === "name") return r.via === "finuslugi" ? h("span", { class: "dep-name" }, v ?? "—", " ", viaBadge(r)) : (v ?? "—");
  if (c.key === "sources") return sourcesCell(r);
  if (c.key === "capitalization") return CAP_RU[v] || (v ?? "—");
  if (c.key === "payout") return v ? PAYOUT_RU[v] || v : (r.capitalization && r.capitalization !== "none" ? "капитализация" : "—");
  if (c.key === "early_close") return EARLY_RU[v] || "—";
  if (c.key === "conditions") return Array.isArray(v) && v.length ? v.join("; ") : "—";
  if (v == null || v === "") return "—";
  if (c.type === "pct") return fmtPct(v, 2);
  if (c.type === "rub") return fmtRub(v);
  if (c.type === "days") return `${fmtNum(v)} дн.`;
  if (c.type === "bool") return yesNo(v);
  return isNum(v) ? fmtNum(v, Number.isInteger(v) ? 0 : 2) : String(v);
}

function renderTable(rows, sort) {
  const cols = st.columns.filter((c, i) => i === 0 || st.cols.has(c.key));
  const page = currentPage(rows.length);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const part = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  st.els.count.textContent = rows.length === st.data.data.length
    ? `Вкладов: ${fmtNum(rows.length)} · доход и итог — на ${fmtRub(amount())}, без учёта налога`
    : `Найдено: ${fmtNum(rows.length)} из ${fmtNum(st.data.data.length)} · доход и итог — на ${fmtRub(amount())}, без учёта налога`;
  if (!rows.length) {
    put(st.els.table, h("p", { class: "no-data muted" }, "Под фильтры не попал ни один вклад — ослабьте условия, измените сумму или сбросьте фильтры."));
    put(st.els.pager);
    return;
  }
  const onSort = (key, num) => {
    if (NO_SORT.has(key)) return;
    const n = nextSort(sort, key, num);
    setQ({ sort: n.key, dir: n.dir });
  };
  const thead = sortableHead(cols.map((c) => ({ ...c, type: c.type === "bool" || c.type === "text" ? "text" : c.type })), sort, onSort);
  // у колонок без сортировки — обычный заголовок без кнопки
  cols.forEach((c, i) => {
    if (!NO_SORT.has(c.key)) return;
    const th = thead.rows[0].cells[i];
    th.replaceChildren(c.label);
    th.removeAttribute("aria-sort");
  });
  put(st.els.table, tableWrap(h("table", { class: "scr-table dep-table" },
    h("caption", { class: "sr-only" }, "Вклады: ставки, эффективная доходность и доход на введённую сумму"),
    thead,
    h("tbody", {}, part.map((r) => h("tr", { "data-id": r.id, tabindex: "-1", class: r.id === st.highlight ? "is-hl" : null },
      cols.map((c, i) => (i === 0
        ? h("th", { scope: "row", class: "scr-first" }, cellValue(c, r))
        : h("td", { class: ["pct", "rub", "days"].includes(c.type) ? "num" : (c.key === "sources" ? "dep-links" : null) }, cellValue(c, r))))))))));
  put(st.els.pager, pages > 1 ? [
    h("button", { type: "button", class: "btn btn-sm", disabled: page <= 1, onclick: () => setQ({ page: page - 1 }, { keepPage: true }) }, "← Назад"),
    h("span", { class: "muted" }, `Страница ${page} из ${pages}`),
    h("button", { type: "button", class: "btn btn-sm", disabled: page >= pages, onclick: () => setQ({ page: page + 1 }, { keepPage: true }) }, "Вперёд →"),
  ] : []);
}

// ---------------------------------------------------------------- CSV

function csvValue(c, r) {
  const v = r[c.key];
  if (c.key === "sources") return (r.sources || []).map((s) => s.url || s.id).join(" ");
  if (c.key === "capitalization") return CAP_RU[v] || v || "";
  if (c.key === "payout") return PAYOUT_RU[v] || v || "";
  if (c.key === "early_close") return EARLY_RU[v] || "";
  if (c.key === "conditions") return Array.isArray(v) ? v.join("; ") : "";
  if (c.type === "bool") return v == null ? "" : yesNo(v);
  if (isNum(v)) return csvNum(c.type === "pct" ? v * 100 : v);
  return v ?? "";
}

function exportCsv() {
  const { rows } = selectedRows();
  const cols = st.columns.filter((c, i) => i === 0 || st.cols.has(c.key));
  const headOf = (c) => (c.type === "rub" && !c.label.includes("₽") ? `${c.label}, ₽` : c.type === "days" ? `${c.label}, дн.` : csvHead(c));
  // «Канал»: Финуслуги (via === "finuslugi") или банк — сразу после названия вклада
  const at = Math.max(1, cols.findIndex((c) => c.key === "name") + 1);
  const withVia = (arr, v) => [...arr.slice(0, at), v, ...arr.slice(at)];
  downloadCsv("vklady.csv", [withVia(cols.map(headOf), "Канал"),
    ...rows.map((r) => withVia(cols.map((c) => csvValue(c, r)), r.via === "finuslugi" ? "Финуслуги" : "банк"))]);
}

// Данные берутся из public/data — engine (web/lib) для показа не нужен.
export const STATIC = true;
