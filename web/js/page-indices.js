// Раздел «Индексы»: корзины бумаг отдельно от бумаг. Данные — public/data/indices.json (сборщик, web/CONTRACT.md).
// Расчётов нет: доходности, просадка и волатильность берутся из файла, изменение за день и отраслевые индексы —
// из ISS (web/lib/sectors.js); здесь только форматирование. Классификация — как на moex.com/ru/indices.
import { DATA_BASE } from "./config.js";
import { $, h, notice, put, tableWrap } from "./dom.js";
import { fmtDate, fmtNum, fmtPct } from "./format.js";
import { HAS_COMPOSITION } from "./index-composition.js";
import { assetBadge, IDX_SLUG } from "./logo.js";
import { screenerTabs } from "./page-screener.js";
import { symbolHref } from "./router.js";
import { INDICATORS } from "../lib/data.js";
import { loadDayChanges, loadSectors } from "../lib/sectors.js";
import { isDemo } from "./state.js";

const NS = "http://www.w3.org/2000/svg";
const CLASSES = Object.keys(IDX_SLUG);   // порядок групп
const SORTS = { class: "По классам", day: "По изменению за день", ret: "По доходности за год" };
const LABEL = { "Золото": "Драгоценные металлы" };

let promise = null;
let sort = "class";
let drawn = null;
let day = {};        // key → {change, date}: изменение за день (ISS, файлы ЦБ)
let dayP = null;
let sectorsP = null;
const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);   // data, уже нарисованный в корне: onShow зовётся повторно (STATIC + после загрузки lib), перерисовка сбросила бы фокус кнопки сортировки

/** indices.json (кэш на сессию; ошибку можно повторить). Нет файла — null. */
export function loadIndices() {
  promise ||= fetch(DATA_BASE + "indices.json").then((r) => (r.ok ? r.json() : null)).catch(() => null)
    .then((d) => { if (!Array.isArray(d?.items) || !d.items.length) promise = null; return Array.isArray(d?.items) && d.items.length ? d : null; });
  return promise;
}

/** Линия без заливки по ряду [[дата, значение]] (только масштабирование для рисования). */
export function spark(series, { w = 240, h: hh = 56 } = {}) {
  const v = (series || []).map((p) => p?.[1]).filter(Number.isFinite);
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${hh}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "idx-spark");
  svg.setAttribute("aria-hidden", "true");
  if (v.length < 2) return svg;
  const lo = Math.min(...v);
  const span = Math.max(...v) - lo || 1;
  const pts = v.map((y, i) => `${(i / (v.length - 1) * w).toFixed(1)},${(hh - 3 - (y - lo) / span * (hh - 6)).toFixed(1)}`);
  const line = document.createElementNS(NS, "path");
  line.setAttribute("d", `M${pts.join(" L")}`);
  line.setAttribute("vector-effect", "non-scaling-stroke");
  svg.append(line);
  return svg;
}

export const signedPct = (x, digits = 1) => (Number.isFinite(x)
  ? h("span", { class: x > 0 ? "pos" : x < 0 ? "neg" : null }, (x > 0 ? "+" : "") + fmtPct(x, digits))
  : h("span", { class: "muted" }, "—"));

const slug = (it) => IDX_SLUG[it.class] || "eq";
const kindLabel = (it) => (INDICATORS.has(it.key) ? "индикатор" : it.kind === "total_return" ? "индекс полной доходности" : it.kind === "price" ? "ценовой индекс" : "индекс");

function card(it) {
  const funds = (it.etf || []).filter((f) => f?.secid).slice(0, 3);
  return h("article", { class: "idx-card card", "data-idx": slug(it), "data-key": it.key },
    h("div", { class: "idx-top" },
      assetBadge(it.key, 36, { kind: "index" }),
      h("div", { class: "idx-names" },
        h("h4", { class: "idx-name" }, h("a", { href: symbolHref(it.key), class: "idx-link" }, it.short || it.name || it.key)),
        h("span", { class: "idx-sub muted" }, [it.key, kindLabel(it)].filter(Boolean).join(" · ")))),
    spark(it.series),
    h("div", { class: "idx-ret" },
      h("span", { class: "idx-ret-val" }, signedPct(day[it.key]?.change, 2)),
      h("span", { class: "idx-ret-lbl muted" }, day[it.key]?.date ? `за день, ${fmtDate(day[it.key].date)}` : "за день")),
    h("p", { class: "idx-cagr muted" },
      h("span", {}, "1 год: ", signedPct(it.ret_1y)),
      h("span", {}, "5 лет: ", signedPct(it.cagr_5y), Number.isFinite(it.cagr_5y) ? " в год" : null),
      h("span", {}, "10 лет: ", signedPct(it.cagr_10y), Number.isFinite(it.cagr_10y) ? " в год" : null)),
    h("dl", { class: "idx-risk" },
      h("div", {}, h("dt", { title: "Рассчитано по месячным данным" }, "Макс. просадка", h("small", {}, " (по мес. данным)")), h("dd", {}, Number.isFinite(it.max_drawdown) ? fmtPct(it.max_drawdown, 1) : "—")),
      h("div", {}, h("dt", { title: "Рассчитано по месячным данным" }, "Волатильность", h("small", {}, " (по мес. данным)")), h("dd", {}, Number.isFinite(it.volatility_1y) ? fmtPct(it.volatility_1y, 1) : "—"))),
    it.description ? h("p", { class: "idx-desc" }, it.description) : null,
    HAS_COMPOSITION.has(it.key) ? h("a", { href: `${symbolHref(it.key)}?s=comp`, class: "btn idx-comp", "aria-label": `Состав индекса ${it.key}` }, "Состав") : null,
    funds.length ? h("div", { class: "idx-repeat" },
      h("span", { class: "idx-repeat-lbl" }, "Похожие БПИФ"),
      h("ul", {}, funds.map((f) => h("li", {},
        h("a", { href: symbolHref(f.secid), class: "idx-fund", title: f.name || f.secid },
          assetBadge(f.secid, 18, { kind: "fund" }), h("b", {}, f.secid), f.name ? h("span", { class: "muted" }, f.name) : null)))),
      it.etf_note ? h("p", { class: "idx-note muted" }, it.etf_note) : null) : null);
}

const grid = (items) => h("div", { class: "idx-grid" }, items.map(card));

/** Строка отраслевого индекса (как в приложениях брокеров): лидеры состава, число компаний, график 3 мес., изменение за день; раскрывается в состав. */
function sectorRow(x, last) {
  const n = x.members.length;
  const stale = x.date && last && x.date < last;
  return h("li", {}, h("details", { class: "sec-row" },
    h("summary", {},
      h("span", { class: "sec-logos" }, x.members.slice(0, 2).map((m) => assetBadge(m.ticker, 36, "share"))),
      h("span", { class: "sec-names" }, h("b", {}, x.label),
        h("small", { class: "muted" }, stale ? `расчёт остановлен, данные на ${fmtDate(x.date)}` : n ? `${n} ${plural(n, "компания", "компании", "компаний")} · ${x.key}` : x.key)),
      spark(x.spark, { w: 120, h: 36 }),
      h("span", { class: "sec-chg" }, signedPct(x.change, 2))),
    h("div", { class: "sec-body" },
      x.name ? h("p", { class: "muted" }, `${x.name}. Значение ${fmtNum(x.value, 2)} на ${fmtDate(x.date)}. График — за 3 месяца по дням.`) : null,
      n ? tableWrap(h("table", { class: "sec-table" },
        h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Компания"), h("th", { scope: "col", class: "num" }, "Вес в индексе"))),
        h("tbody", {}, x.members.map((m) => h("tr", {},
          h("th", { scope: "row" }, h("a", { href: symbolHref(m.ticker), class: "sec-member" }, assetBadge(m.ticker, 22, "share"), h("b", {}, m.ticker), h("span", { class: "muted" }, m.name))),
          h("td", { class: "num" }, fmtPct(m.weight, 2)))))))
        : h("p", { class: "muted" }, "Состав не опубликован."))));
}

function sectorsBlock() {
  const box = h("div", { class: "sec-box" }, h("p", { class: "muted", role: "status" }, "Загружаем отраслевые индексы…"));
  (sectorsP ||= (isDemo() ? Promise.reject(new Error("демо: без ISS")) : loadSectors()).catch((e) => { sectorsP = null; throw e; })).then((rows) => {
    const last = rows.map((r) => r.date).filter(Boolean).sort().at(-1);
    put(box, h("ul", { class: "sec-list card" }, rows.map((r) => sectorRow(r, last))),
      h("p", { class: "hint" }, "Ценовые отраслевые индексы Мосбиржи. Изменение — к закрытию предыдущего торгового дня; нажмите на отрасль, чтобы увидеть состав и веса. Источник: ISS Мосбиржи."));
  }).catch((e) => { if (!isDemo()) console.warn(e); put(box, notice("warn", isDemo() ? "В демо-режиме отраслевые индексы не загружаются: они берутся из ISS Мосбиржи." : "Отраслевые индексы сейчас недоступны: нет ответа ISS Мосбиржи. Обновите страницу позже.")); });
  return h("section", { class: "idx-group", "data-idx": "eq", "aria-label": "Отраслевые индексы" },
    h("h4", { class: "idx-sub-title" }, "Отраслевые"), box);
}

function classGroup(c, part) {
  if (!part.length) return null;
  const eq = c === "Акции";
  return h("section", { class: "idx-group", "data-idx": IDX_SLUG[c] || "eq", "aria-label": LABEL[c] || c },
    h("h3", { class: "idx-group-title" }, h("i", { "aria-hidden": "true" }), LABEL[c] || c),
    eq ? h("h4", { class: "idx-sub-title" }, "Широкого рынка и стратегий") : null,
    grid(part),
    eq ? sectorsBlock() : null);
}

function fillBody(body, items) {
  if (sort !== "class") {
    const rank = sort === "day" ? (x) => (Number.isFinite(day[x.key]?.change) ? day[x.key].change : -Infinity)
      : (x) => (Number.isFinite(x.ret_1y) ? x.ret_1y : -Infinity);
    return put(body, grid([...items].sort((a, b) => rank(b) - rank(a))));
  }
  const known = new Set(CLASSES);
  const groups = [...CLASSES, ...new Set(items.map((i) => i.class).filter((c) => !known.has(c)))];
  const of = (ind) => groups.map((c) => classGroup(c, items.filter((i) => i.class === c && INDICATORS.has(i.key) === ind))).filter(Boolean);
  const idx = of(false);
  const ind = of(true);
  return put(body,
    idx.length ? h("div", { class: "idx-kind" }, h("h2", { class: "idx-kind-title" }, "Индексы",
      h("small", {}, "корзины ценных бумаг: акции и облигации")), idx) : null,
    ind.length ? h("div", { class: "idx-kind" }, h("h2", { class: "idx-kind-title" }, "Индикаторы",
      h("small", {}, "ставки денежного рынка и цены драгоценных металлов: бумаг в них нет")), ind) : null);
}

function render(root, data) {
  const body = h("div", { class: "idx-body" });
  const btns = Object.entries(SORTS).map(([k, label]) => h("button", {
    type: "button", class: "idx-sort-btn", "aria-pressed": String(k === sort),
    onclick: () => {   // кнопки не пересоздаём: фокус остаётся на нажатой
      sort = k;
      btns.forEach((b, i) => b.setAttribute("aria-pressed", String(Object.keys(SORTS)[i] === k)));
      fillBody(body, data.items);
    },
  }, label));
  fillBody(body, data.items);
  put(root,
    h("div", { class: "panel-head" },
      h("h2", {}, "Индексы и индикаторы"),
      screenerTabs("indices"),
      h("p", { class: "lead" }, "Индекс — расчётный показатель по корзине бумаг (акций или облигаций) с постоянной методикой пересчёта: он показывает, как ведёт себя сегмент рынка."),
      h("p", { class: "lead" }, "Индикатор — ставка или цена на конкретный момент, определённая по установленным правилам (ставки RUONIA и RUSFAR, цены драгоценных металлов): ценных бумаг в нём нет, поэтому повторить его покупкой корзины нельзя — фонды следуют за ним операциями на денежном рынке или покупкой металла."),
      h("p", { class: "lead" }, "Купить индекс или индикатор напрямую нельзя, но похожие фонды (БПИФ) есть."),
      h("p", { class: "idx-meta muted" }, `Данные на ${fmtDate(data.as_of)} · источник: ${data.source || "—"}`)),
    h("div", { class: "idx-sort", role: "group", "aria-label": "Сортировка" }, btns), body);
}

export function init() {}
export async function onShow() {
  const root = $("#indices-root");
  if (!root.children.length) put(root, h("div", { class: "panel-head" }, h("h2", {}, "Индексы и индикаторы"), screenerTabs("indices")), h("p", { class: "muted", role: "status" }, "Загружаем индексы и индикаторы…"));
  const data = await loadIndices();
  if (!data) {
    put(root, h("div", { class: "panel-head" }, h("h2", {}, "Индексы и индикаторы"), screenerTabs("indices")),
      notice("info", "Данных по индексам и индикаторам пока нет: они собираются ночью из выгрузок Мосбиржи и ЦБ. Загляните завтра."));
    return;
  }
  if (drawn === data && root.querySelector(".idx-body")) return;
  drawn = data;
  render(root, data);
  // изменение за день приходит позже: перерисовываем тело с тем же порядком
  (dayP ||= (isDemo() ? Promise.resolve({}) : loadDayChanges(data.items.map((it) => it.key), { base: DATA_BASE })).catch(() => ({}))).then((ch) => {
    if (ch === day || drawn !== data) return;
    day = ch;
    for (const el of root.querySelectorAll(".idx-card")) {
      const k = el.dataset.key;
      const v = el.querySelector(".idx-ret-val");
      if (v) v.replaceChildren(signedPct(day[k]?.change, 2));
      const l = el.querySelector(".idx-ret-lbl");
      if (l && day[k]?.date) l.textContent = `за день, ${fmtDate(day[k].date)}`;
    }
  });
}
export function onGlobalChange() {}
export function rerender() {}
export const STATIC = true;
