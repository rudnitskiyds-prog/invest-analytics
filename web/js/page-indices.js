// Раздел «Индексы и индикаторы». Группы — подборки Мосбиржи (web/lib/indices-catalog.js), у всех строк один вид:
// название, мини-график за последние дни, значение и изменение за день; раскрытие — динамика, состав, похожие фонды.
// Расчётов здесь нет — только форматирование.
import { DATA_BASE } from "./config.js";
import { $, h, notice, put, tableWrap } from "./dom.js";
import { fmtDate, fmtNum, fmtPct } from "./format.js";
import { assetBadge } from "./logo.js";
import { miniChart } from "./minichart.js";
import { screenerTabs } from "./page-screener.js";
import { parseHash, setQuery, symbolHref } from "./router.js";
import { isDemo } from "./state.js";
import { GROUPS, OTHER_GROUPS, loadCollectionSize, loadDynamics, loadFundsByIndex, loadRows } from "../lib/indices-catalog.js";

const KINDS = { index: "Индексы", indicator: "Индикаторы" };
const MOEX_URL = "https://www.moex.com/ru/indices";
const TOP = 20;   // строк состава сразу
const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);

let promise = null;
let seq = 0;

/** indices.json (кэш на сессию; ошибку можно повторить). Нет файла — null. */
export function loadIndices() {
  promise ||= fetch(DATA_BASE + "indices.json").then((r) => (r.ok ? r.json() : null)).catch(() => null)
    .then((d) => { if (!Array.isArray(d?.items) || !d.items.length) promise = null; return Array.isArray(d?.items) && d.items.length ? d : null; });
  return promise;
}

export const signedPct = (x, digits = 2) => (Number.isFinite(x)
  ? h("span", { class: x > 0 ? "pos" : x < 0 ? "neg" : null }, (x > 0 ? "+" : "") + fmtPct(x, digits))
  : h("span", { class: "muted" }, "—"));

const isBond = (m) => /^(SU|RU)\d|^RU000/.test(m.ticker);
const badge = (m, size) => assetBadge(m.ticker, size, isBond(m) ? "bond" : "share");

// у строк без состава (индикаторы) — свой знак: символ металла или процент ставки
const MARKS = { GOLD_CBR: ["Au", "au"], GLDRUB_TOM: ["Au", "au"], SLVRUB_TOM: ["Ag", "ag"], PLTRUB_TOM: ["Pt", "pt"], PLDRUB_TOM: ["Pd", "pd"],
  RUSFAR: ["%", "rate"], RUSFAR1W: ["%", "rate"], RUSFAR1M: ["%", "rate"], RUONIA: ["%", "rate"], IRDIVTR: ["₽", "rate"] };

/** Лицо строки: два крупнейших участника состава или знак индикатора. */
function face(row) {
  const mark = MARKS[row.key];
  if (mark) return h("span", { class: "ix-logos" }, h("span", { class: `ix-mark is-${mark[1]}`, "aria-hidden": "true" }, mark[0]));
  const top = (row.members || []).filter((m) => m.weight > 0).slice(0, 2);
  return h("span", { class: "ix-logos" }, top.length ? top.map((m) => badge(m, 36)) : assetBadge(row.key, 36, { kind: "index" }));
}

function count(row) {
  const n = row.members?.length;
  if (!n) return null;
  if (row.key.startsWith("RUP")) return `${n} ${plural(n, "составляющая", "составляющие", "составляющих")}`;   // субиндексы, а не компании
  return isBond(row.members[0]) ? `${n} ${plural(n, "облигация", "облигации", "облигаций")}` : `${n} ${plural(n, "компания", "компании", "компаний")}`;
}

/** Строка в едином стиле (используется и на главной). */
export function rowSummary(row, today, tag = "summary") {
  const stale = row.date && today && row.date < today && Date.parse(today) - Date.parse(row.date) > 6 * 864e5;
  return h(tag, { class: "ix-line" },
    face(row),
    h("span", { class: "ix-names" }, h("b", {}, row.name || row.key),
      h("small", { class: "muted" }, [row.key, count(row), stale ? `расчёт остановлен ${fmtDate(row.date)}` : null].filter(Boolean).join(" · "))),
    miniChart(row.chart?.points, { split: row.chart?.split, change: row.change, w: 100 }),
    h("span", { class: "ix-num" }, h("b", {}, signedPct(row.change)), h("small", { class: "muted" }, Number.isFinite(row.value) ? fmtNum(row.value, 2) : "—")));
}

function members(row) {
  if (!row.members?.length) return null;
  const tr = (m) => h("tr", {},
    h("th", { scope: "row" }, h("a", { href: symbolHref(m.ticker), class: "ix-member" }, badge(m, 22), h("b", {}, m.name || m.ticker), h("span", { class: "muted" }, isBond(m) ? "" : m.ticker))),
    h("td", { class: "num" }, fmtPct(m.weight, 2)));
  const body = h("tbody", {}, row.members.slice(0, TOP).map(tr));
  const rest = row.members.length - TOP;
  return h("section", {}, h("h4", {}, "Структура"),
    tableWrap(h("table", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Бумага"), h("th", { scope: "col", class: "num" }, "Вес"))), body)),
    rest > 0 ? h("button", { type: "button", class: "btn btn-sm", onclick: (e) => { body.append(...row.members.slice(TOP).map(tr)); e.target.remove(); } }, `Показать ещё ${rest}`) : null);
}

function details(row, funds) {
  const dyn = h("section", {}, h("h4", {}, "Динамика"), h("p", { class: "muted", role: "status" }, "Загружаем…"));
  loadDynamics(row.key, { base: DATA_BASE }).then((d) => {
    if (!d) return put(dyn, h("h4", {}, "Динамика"), h("p", { class: "muted" }, "Истории пока нет."));
    const stat = (name, v) => h("span", {}, h("small", { class: "muted" }, name), h("b", {}, signedPct(v)));
    return put(dyn, h("h4", {}, "Динамика"),
      h("div", { class: "ix-stats" }, stat("За день", row.change), stat("С начала года", d.ytd), stat("За год", d.year)),
      h("div", { class: "ix-year" }, miniChart(d.points, { split: d.split, change: d.ytd, w: 600, h: 120 })),
      h("p", { class: "hint" }, `График за год по дням, цветом — с начала года. Данные на ${fmtDate(d.lastDate)}.`));
  }).catch((e) => { console.warn(e); put(dyn, h("h4", {}, "Динамика"), notice("warn", "Не удалось загрузить историю.")); });
  const list = funds(row.key).slice(0, 5);
  return h("div", { class: "ix-body" }, dyn, members(row),
    list.length ? h("section", {}, h("h4", {}, "Похожие фонды"),
      h("ul", { class: "ix-funds" }, list.map((f) => h("li", {}, h("a", { href: symbolHref(f.secid) },
        assetBadge(f.secid, 22, { kind: "fund" }), h("b", {}, f.secid), h("span", { class: "muted" }, f.name || "")))))) : null,
    h("p", {}, h("a", { href: symbolHref(row.key) }, "Открыть страницу →")));
}

const cache = new Map();   // id группы → Promise строк (на сессию)
const groupRows = (g) => {
  if (!cache.has(g.id)) {
    const p = loadRows(g.keys, { base: DATA_BASE });
    p.catch(() => cache.delete(g.id));
    cache.set(g.id, p);
  }
  return cache.get(g.id);
};

async function fillList(box, group) {
  const my = ++seq;
  if (isDemo()) return put(box, notice("info", "В демо-режиме котировки индексов не загружаются: они берутся из ISS Мосбиржи."));
  put(box, h("p", { class: "muted", role: "status" }, "Загружаем котировки…"));
  let rows, funds, total;
  try {
    [rows, funds, total] = await Promise.all([groupRows(group), loadFundsByIndex({ base: DATA_BASE }),
      group.collection ? loadCollectionSize(group.collection) : loadCollectionSize(group.id)]);
  } catch (e) {
    console.warn(e);
    if (my === seq) put(box, notice("warn", "Нет ответа ISS Мосбиржи. Обновите страницу позже."));
    return;
  }
  if (my !== seq) return;
  if (!rows.length) return put(box, notice("warn", "Котировки этой группы сейчас недоступны."));
  const today = rows.map((r) => r.date).filter(Boolean).sort().at(-1);
  put(box,
    h("ul", { class: "ix-list card" }, rows.map((row) => {
      const body = h("div");
      const el = h("details", {}, rowSummary(row, today), body);
      el.addEventListener("toggle", () => { if (el.open && !body.firstChild) body.append(details(row, funds)); });
      return h("li", {}, el);
    })),
    h("p", { class: "hint" }, `Данные на ${fmtDate(today)}. Изменение — к закрытию предыдущего дня, на мини-графике оно выделено цветом. Нажмите на строку: динамика, структура и похожие фонды.`),
    total > rows.length ? h("p", { class: "hint" }, `В подборке Мосбиржи «${group.title}» всего ${total}, здесь основные. Остальные — на `,
      h("a", { href: MOEX_URL, target: "_blank", rel: "noopener" }, "moex.com/ru/indices"), ".") : null);
}

function render(root) {
  const query = parseHash().query;
  let kind = KINDS[query.get("k")] ? query.get("k") : "index";
  let id = query.get("g");
  const kindBox = h("div");
  const groupBox = h("div");
  const list = h("div");
  const update = () => {
    const group = GROUPS[kind].find((g) => g.id === id) || GROUPS[kind][0];
    id = group.id;
    setQuery({ k: kind, g: id });
    put(kindBox, h("div", { class: "ix-kinds", role: "group", "aria-label": "Вид" }, Object.entries(KINDS).map(([k, label]) =>
      h("button", { type: "button", class: "ix-kind", "aria-pressed": String(k === kind), onclick: () => { kind = k; id = null; update(); } }, label))),
    h("p", { class: "lead" }, kind === "index"
      ? "Индекс — расчётный показатель по корзине бумаг с постоянной методикой: он показывает, как ведёт себя сегмент рынка."
      : "Индикатор — ставка или цена на конкретный момент, определённая по правилам. Ценных бумаг в нём нет, поэтому структуры у него тоже нет."));
    put(groupBox, h("div", { class: "ix-groups", role: "group", "aria-label": "Группа" }, GROUPS[kind].map((g) =>
      h("button", { type: "button", class: "ix-group", "aria-pressed": String(g.id === id), onclick: () => { id = g.id; update(); } }, g.title))),
    h("h3", { class: "ix-title" }, group.title));
    fillList(list, group);
  };
  put(root,
    h("div", { class: "panel-head" }, h("h2", {}, "Индексы и индикаторы"), screenerTabs("indices")),
    kindBox, groupBox, list,
    h("p", { class: "hint" }, `Названия групп — подборки Мосбиржи. Там есть ещё: ${OTHER_GROUPS.join(", ").toLowerCase().replace("inav", "INAV").replace("репо", "РЕПО").replace("спфи", "СПФИ")} — смотрите на `,
      h("a", { href: MOEX_URL, target: "_blank", rel: "noopener" }, "moex.com/ru/indices"), ". Золото ЦБ, RUONIA и биржевые цены металлов в подборки индексов биржи не входят."));
  update();
}

export function init() {}
export async function onShow() {
  const root = $("#indices-root");
  if (root.querySelector(".ix-title")) return;
  render(root);
}
export function onGlobalChange() {}
export function rerender() {}
export const STATIC = true;
