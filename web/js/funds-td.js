// Раздел «Индексные фонды: TD и TE» (#/screener/funds?view=td). Данные — public/data/fund_tracking.json
// (считает сборщик); здесь только вывод, расчётов нет. Доли — десятичные дроби, комиссия и лимит ПДУ — в процентах.

import { DATA_BASE } from "./config.js";
import { lineChart } from "./charts.js";
import { h, notice, put, tableWrap } from "./dom.js";
import { fmtDateTime, fmtNum, fmtPct } from "./format.js";
import { hint } from "./glossary.js";
import { fmtBigRub, nextSort, signClass, sortableHead, skeleton } from "./page-screener.js";
import { sortRows } from "../lib/screener.js";

/** Адрес файла; для разработки можно подменить: globalThis.FUND_TRACKING_URL = "/tmp/fixture.json". */
export const trackingUrl = () => globalThis.FUND_TRACKING_URL ?? `${DATA_BASE}fund_tracking.json`;

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const periodList = (data) => {
  const y = data?.history_years;
  const all = isNum(y) ? `${fmtNum(y, 0)} ${y % 10 === 1 && y !== 11 ? "год" : [2, 3, 4].includes(y % 10) && ![12, 13, 14].includes(y) ? "года" : "лет"}` : "Весь период";
  return [["1M", "1M"], ["3M", "3M"], ["6M", "6M"], ["1Y", "1Y"], ["all", all]];
};
let PERIODS = periodList(null);
const ANN_OK = new Set(["1Y", "all"]); // годовой пересчёт короче года ненадёжен
const FLAG = 0.003; // «заметно»: расхождение |TD| и комиссии больше 0,3 п.п.

let popSeq = 0;
/** Значок «!» с заметкой о качестве данных (popover, как у вкладов). */
const noteBadge = (f) => {
  const id = `td-q-${++popSeq}`;
  return h("span", { class: "gl" },
    h("button", { type: "button", class: "gl-btn dep-mm-btn", popovertarget: id, onclick: (e) => e.stopPropagation(), "aria-label": `${f.ticker}: заметка о данных` }, "!"),
    h("span", { id, popover: "auto", class: "gl-pop" }, h("b", {}, `${f.ticker}.`), ` ${f.quality_note}`));
};
const BASIS = { inav: "цена: расчётная стоимость пая (iNAV Мосбиржи)", market: "цена: рыночная (iNAV недоступен)" };

let cache = null;
const load = () => {
  cache ??= fetch(trackingUrl()).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }).catch((e) => { cache = null; throw e; });
  return cache;
};

/** Отклонение TD от комиссии: true, если |TD| заметно выше комиссии либо TD хуже −комиссии. */
export function tdFlag(f) {
  const td = f.periods?.["1Y"]?.td_ann;
  if (f.quality_note || !isNum(td) || !isNum(f.commission_pct)) return false; // с заметкой — сначала проверка данных
  const fee = f.commission_pct / 100;
  return Math.abs(td) - fee > FLAG || td < -fee - FLAG;
}

const COLS = [
  { key: "ticker", label: "Тикер", type: "text" },
  { key: "name", label: "Название", type: "text" },
  { key: "issuer", label: "УК", type: "text" },
  { key: "index_code", label: "Индекс", type: "text" },
  { key: "commission_pct", label: "Комиссия, %", type: "text0" },
  { key: "td_ann", label: "TD год, %", type: "pct2" },
  { key: "td_net_ann", label: "TD после комиссии, %", type: "pct2" },
  { key: "te_ann", label: "TE, %", type: "pct2" },
  { key: "pdu_limit_pct", label: "Лимит ПДУ, %", type: "num0" },
  { key: "aum_rub", label: "СЧА", type: "rub" },
];
const y1 = (f, k) => f.periods?.["1Y"]?.[k];
const flat = (f) => ({ ...f, td_ann: y1(f, "td_ann"), td_net_ann: y1(f, "td_net_ann"), te_ann: y1(f, "te_ann") });
const val = (f, k) => f[k];

function cell(f, c) {
  const v = val(f, c.key);
  if (c.type === "rub") return fmtBigRub(v);
  if (c.type === "pct2") return fmtPct(v, 2);
  if (c.type === "num0") return isNum(v) ? fmtNum(v, 2) : "—";
  if (c.type === "text0") return isNum(v) ? fmtNum(v, 2) : "—";
  return v || "—";
}

export async function renderFundsTd(box) {
  put(box, skeleton());
  let data;
  try {
    data = await load();
  } catch (e) {
    console.warn(e);
    put(box, notice("info", "Данных по трекингу индексных фондов пока нет: файл собирается сборщиком. Загляните позже."));
    return;
  }
  PERIODS = periodList(data);
  const funds = (data?.funds || []).filter((f) => f?.ticker);
  if (!funds.length) {
    put(box, notice("info", "Данных по трекингу индексных фондов пока нет."));
    return;
  }
  const state = { ticker: (funds.find((f) => f.strategy === "passive") || funds[0]).ticker, active: false, sort: { key: "td_ann", dir: "desc" } };
  const detail = h("div", { class: "td-detail", "aria-live": "polite" });
  const summary = h("div", { class: "td-summary" });

  const select = h("select", { id: "td-fund", onchange: (e) => { state.ticker = e.target.value; drawDetail(); } },
    funds.map((f) => h("option", { value: f.ticker }, `${f.ticker} — ${f.index_code || f.index_name || "индекс"}`)));
  select.value = state.ticker;
  const toggle = h("button", {
    type: "button", class: "btn", "aria-pressed": "false",
    onclick: (e) => {
      state.active = !state.active;
      e.currentTarget.setAttribute("aria-pressed", String(state.active));
      drawSummary();
    },
  }, "Показать активные");

  function drawDetail() {
    const f = funds.find((x) => x.ticker === state.ticker);
    const per = f.periods || {};
    const s = f.series;
    if (!Object.keys(per).length && !s?.dates?.length) {
      put(detail, notice("info", `По фонду ${f.ticker} данных нет.`));
      return;
    }
    const legacy = !Object.values(per).some((x) => isNum(x?.fund_ret)); // старый JSON без доходности за период
    const row = (label, key, opts = {}) => h("tr", {},
      h("th", { scope: "row" }, label),
      PERIODS.map(([p]) => {
        const v = per[p]?.[key];
        if (opts.annual && !ANN_OK.has(p) && !legacy) {
          return h("td", { class: "num", title: "Годовой пересчёт для короткого окна ненадёжен" }, "—", h("span", { class: "sr-only" }, " годовой пересчёт для короткого окна ненадёжен"));
        }
        return h("td", { class: `num ${opts.sign ? signClass(v) || "" : ""}`.trim() }, fmtPct(v, 2));
      }));
    const group = (label, term) => h("tr", { class: "td-group" }, h("th", { scope: "colgroup", colspan: String(PERIODS.length + 1) }, label, term ? hint(term) : null));
    const table = tableWrap(h("table", { class: "scr-table td-periods" },
      h("caption", { class: "sr-only" }, "Среднегодовая доходность фонда и индекса, TD и TE в годовом выражении, %"),
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Показатель"), PERIODS.map(([, l]) => h("th", { scope: "col", class: "num" }, l)))),
      h("tbody", {},
        legacy
          ? [group("Доходность, % годовых"), row(f.ticker, "fund_ret_ann"), row(f.index_code || "Индекс", "index_ret_ann")]
          : [group("Доходность за период, %"), row(f.ticker, "fund_ret"), row(f.index_code || "Индекс", "index_ret")],
        group("Tracking Difference", "td"),
        legacy ? null : row("TD за период", "td_total", { sign: true }),
        row("TD годовая", "td_ann", { sign: true, annual: true }), row("TD после комиссии (годовая)", "td_net_ann", { sign: true, annual: true }),
        group("Tracking Error", "te"),
        row("TE годовая", "te_ann"))));
    const c1 = h("canvas", { "aria-label": "Разность дневных доходностей фонда и индекса по датам" });
    const c2 = h("canvas", { "aria-label": "Динамика цен: фонд и бенчмарк" });
    const hasSeries = s?.dates?.length > 1;
    put(detail,
      h("p", { class: "muted td-sub" }, `${f.name || f.ticker}${f.issuer ? ` · ${f.issuer}` : ""} · индекс ${f.index_name || f.index_code || "—"} · данные ${f.first_date || "—"} — ${f.last_date || "—"}${BASIS[f.price_basis] ? ` · ${BASIS[f.price_basis]}` : ""}`),
      f.quality_note ? notice("warn", `${f.ticker}: ${f.quality_note}`) : null,
      h("section", { class: "card td-card" }, h("h3", { class: "card-title" }, "Доходность фонда и индекса, TD и TE по периодам, %"), table),
      hasSeries
        ? h("div", { class: "td-charts" },
          h("section", { class: "card td-card" }, h("h3", { class: "card-title" }, "Разность дневных доходностей фонда и индекса (TD по дням), %"), h("div", { class: "chart-box short" }, c1)),
          h("section", { class: "card td-card" }, h("h3", { class: "card-title" }, "Динамика цен: фонд и бенчмарк"), h("div", { class: "chart-box short" }, c2)))
        : notice("info", "Рядов для графиков по этому фонду нет."));
    if (!hasSeries) return;
    const name = f.ticker;
    lineChart(c1, { series: [{ name: `TD ${name}`, dates: s.dates, values: s.td_daily }], yTitle: "Разность дневных доходностей, %", yFormat: "pct2" });
    lineChart(c2, {
      series: [
        { name, dates: s.dates, values: s.fund_nav100 },
        { name: f.index_code || "Индекс", dates: s.dates, values: s.index_nav100, bench: true },
      ],
      yTitle: "Цена, база 100", yFormat: "num",
    });
  }

  function pick(t) {
    state.ticker = t; select.value = t; drawDetail();
    detail.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function drawSummary() {
    const rows = sortRows(funds.filter((f) => state.active || f.strategy !== "active").map(flat), state.sort.key, state.sort.dir);
    const lastDate = rows.map((f) => f.last_date).filter(Boolean).sort().pop() || "—";
    const onSort = (key, num) => { state.sort = nextSort(state.sort, key, num); drawSummary(); };
    put(summary,
      h("p", { class: "scr-count muted", role: "status" }, `${state.active ? "Индексные и активные фонды" : "Индексные фонды"}: ${fmtNum(rows.length)} · период 1Y, до ${lastDate}. Знак Δ — |TD| заметно отличается от комиссии.${state.active ? " Для активных фондов TD/TE — отклонение от выбранного индекса, а не ошибка слежения." : ""}`),
      tableWrap(h("table", { class: "scr-table" },
        h("caption", { class: "sr-only" }, "Индексные фонды: TD, TE и комиссия"),
        sortableHead(COLS.map((c) => ({ ...c, type: c.type === "text" ? "text" : "num" })), state.sort, onSort),
        h("tbody", {}, rows.map((f) => h("tr", { class: tdFlag(f) ? "td-flag" : null },
          COLS.map((c, i) => (i === 0
            ? h("th", { scope: "row", class: "scr-first" },
              h("button", { type: "button", class: "td-pick", onclick: () => pick(f.ticker) }, f.ticker),
              tdFlag(f) ? h("span", { class: "td-flag-mark", title: "TD заметно отличается от комиссии", "aria-label": "TD заметно отличается от комиссии" }, "Δ") : null,
              f.quality_note ? noteBadge(f) : null)
            : h("td", { class: c.type === "text" ? null : `num ${/^td/.test(c.key) ? signClass(val(f, c.key)) || "" : ""}`.trim() }, cell(f, c))))))))));
  }

  put(box,
    h("p", { class: "scr-meta muted" }, `Данные на ${fmtDateTime(data.updated)} · источник: ${data.source || "—"}`),
    h("div", { class: "scr-controls card td-controls" },
      h("label", { class: "field" }, h("span", {}, "Фонд"), select), toggle),
    detail,
    h("h3", { class: "card-title td-h" }, "Сравнение индексных фондов с комиссией"),
    summary,
    h("section", { class: "card td-note" },
      h("h3", { class: "card-title" }, "Как читать"),
      h("p", {}, "TD (Tracking Difference) — доходность фонда минус доходность индекса за период. TE (Tracking Error) — стандартное отклонение дневных разностей доходности фонда и индекса, приведённое к году. У индексного фонда TD обычно близка к минус комиссии: фонд отстаёт от индекса на стоимость управления."),
      h("p", {}, "Цена фонда — расчётная стоимость пая (iNAV Мосбиржи) за основную торговую сессию; индекс — значение на закрытие основной сессии. У облигационных фондов связь с индексом слабее (купоны, несинхронность цен), поэтому их TE и R² стоит читать осторожнее. TE удобнее использовать для сравнения фондов между собой."),
      h("p", { class: "muted" }, "Расчёт по историческим данным, носит справочный характер и не является инвестиционной рекомендацией.")));
  drawDetail();
  drawSummary();
}
