// Блок «Следование за индексом» на странице индексного фонда (#/symbol/<тикер>).
// Данные — public/data/fund_tracking.json (считает сборщик scripts/collect_fund_tracking.py); здесь только вывод.
// Доли — десятичные дроби, комиссия — в процентах.

import { DATA_BASE } from "./config.js";
import { lineChart } from "./charts.js";
import { h, notice, put } from "./dom.js";
import { fmtNum, fmtPct } from "./format.js";
import { hint } from "./glossary.js";

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const URL_ = () => globalThis.FUND_TRACKING_URL ?? `${DATA_BASE}fund_tracking.json`;
let cache = null;
const load = () => {
  cache ??= fetch(URL_()).then((r) => (r.ok ? r.json() : null)).catch(() => { cache = null; return null; });
  return cache;
};

const years = (y) => `${y} ${y % 10 === 1 && y !== 11 ? "год" : [2, 3, 4].includes(y % 10) && ![12, 13, 14].includes(y) ? "года" : "лет"}`;
const MONTHS = { "1M": 1, "3M": 3, "6M": 6, "1Y": 12 };
const LABEL = { "1M": "1 мес.", "3M": "3 мес.", "6M": "6 мес.", "1Y": "1 год" };
const BASIS = { inav: "расчётная стоимость пая (iNAV Мосбиржи, основная сессия)", market: "рыночная цена (iNAV недоступен)" };

/** Индексный фонд из fund_tracking.json или null (для активных и отсутствующих — блок не показывается). */
export async function trackingOf(ticker) {
  const data = await load();
  const f = (data?.funds || []).find((x) => x?.ticker === ticker);
  return f && f.strategy === "passive" ? { f, data } : null;
}

/** Срез рядов за период: от «последняя дата минус N месяцев», нормировка цен к 100 на начало. */
function slice(s, p) {
  const n = s?.dates?.length || 0;
  if (n < 2) return null;
  let i0 = 0;
  if (MONTHS[p]) {
    const d = new Date(`${s.dates[n - 1]}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - MONTHS[p]);
    const from = d.toISOString().slice(0, 10);
    i0 = Math.max(0, s.dates.findIndex((x) => x >= from));
  }
  const cut = (a) => a.slice(i0);
  const re = (a) => { const b = cut(a); return b.map((v) => (isNum(v) && isNum(b[0]) && b[0] ? (v / b[0]) * 100 : null)); };
  const raw = Array.isArray(s.fund_price) && Array.isArray(s.index_level);   // новые данные: исходные цена и уровень индекса
  return { dates: cut(s.dates), raw, fund: raw ? cut(s.fund_price) : re(s.fund_nav100), index: raw ? cut(s.index_level) : re(s.index_nav100), td: cut(s.td_daily).map((v) => (isNum(v) ? v : null)) };
}

const card = (name, value, sub, term) => h("div", { class: "kpi td-kpi" },
  h("div", { class: "kpi-name" }, name, term ? hint(term) : null),
  h("div", { class: "kpi-value" }, value),
  h("div", { class: "kpi-sub" }, sub || " "));

/** Заполнить тело блока. Возвращает "skip", если фонд не индексный или данных нет. */
export async function renderTracking(body, ticker, setSub) {
  const got = await trackingOf(ticker);
  if (!got) return "skip";
  const { f, data } = got;
  const per = f.periods || {};
  const hy = isNum(data.history_years) ? data.history_years : null;
  const periods = ["1M", "3M", "6M", "1Y", "all"].filter((p) => per[p]);
  if (!periods.length) return "skip";
  const label = (p) => (p === "all" ? (hy ? years(hy) : "Весь период") : LABEL[p]);
  let cur = periods.includes("1Y") ? "1Y" : periods[periods.length - 1];
  const fee = isNum(f.commission_pct) ? f.commission_pct / 100 : null;

  setSub(`Индекс: ${f.index_code}${f.index_name ? ` — ${f.index_name}` : ""}. Цена фонда: ${BASIS[f.price_basis] || "—"}. Данные ${f.first_date || "—"} — ${f.last_date || "—"}.`);

  const seg = h("div", { class: "seg td-seg", role: "group", "aria-label": "Период" });
  const kpis = h("div", { class: "kpis td-kpis" });
  const c1 = h("canvas", { "aria-label": "Расчётная цена пая и значение индекса на двух шкалах" });
  const c2 = h("canvas", { "aria-label": "Разность дневных доходностей фонда и индекса" });
  const chartNote = h("p", { class: "muted td-chart-note" });

  function draw() {
    seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.p === cur)));
    const r = per[cur] || {};
    const annual = cur === "1Y" || cur === "all";
    // доходность и TD — за период; для окон ≥ 1 года дополнительно годовые
    const ret = isNum(r.fund_ret) ? r.fund_ret : r.fund_ret_ann;
    const iret = isNum(r.index_ret) ? r.index_ret : r.index_ret_ann;
    const td = isNum(r.td_total) ? r.td_total : r.td_ann;
    put(kpis,
      card("Доходность фонда", fmtPct(ret, 2), annual && isNum(r.fund_ret_ann) ? `${fmtPct(r.fund_ret_ann, 2)} годовых` : "за период"),
      card("Доходность индекса", fmtPct(iret, 2), annual && isNum(r.index_ret_ann) ? `${fmtPct(r.index_ret_ann, 2)} годовых` : "за период"),
      card("Отставание от индекса (TD)", fmtPct(td, 2), annual && isNum(r.td_ann) ? `${fmtPct(r.td_ann, 2)} годовых` : "за период", "td"),
      card("TD с учётом комиссии", annual ? fmtPct(r.td_net_ann, 2) : "—",
        annual ? (fee !== null ? `комиссия ${fmtNum(f.commission_pct, 2)} % год.` : "комиссия неизвестна") : "считается для периода от года", "td_net_ann"),
      card("Ошибка слежения (TE)", fmtPct(r.te_ann, 2), "годовая", "te"),
      card("R² с индексом", isNum(r.r2) ? fmtNum(r.r2, 3) : "—", isNum(r.n_obs) ? `${fmtNum(r.n_obs)} торговых дней` : ""),
      card("Характерное отклонение", fmtPct(r.td_char_ann, 2), "годовых, по наклону регрессии", "td_char"),
      card("Против нетто-индекса", f.net_index_code ? fmtPct(annual ? r.td_vs_net_ann : r.td_vs_net_total, 2) : "—",
        f.net_index_code ? `${f.net_index_code} — после налога на дивиденды${annual ? ", годовых" : ", за период"}` : "нет нетто-версии индекса", "td_vs_net"));

    const s = slice(f.series, cur === "all" ? null : cur);
    if (!s) return;
    // график от 100 уже есть в блоке «Динамика» выше — здесь цена пая и индекс по двум шкалам
    lineChart(c1, s.raw ? {
      series: [{ name: `${f.ticker}, ₽ (слева)`, dates: s.dates, values: s.fund }, { name: `${f.index_code || "Индекс"}, пункты (справа)`, dates: s.dates, values: s.index, axis: "right", color: "#E39A92" }],
      yTitle: "Расчётная цена пая, ₽", yFormat: "price", y2Title: "Значение индекса", y2Format: "num",
    } : {
      series: [{ name: f.ticker, dates: s.dates, values: s.fund }, { name: f.index_code || "Индекс", dates: s.dates, values: s.index, bench: true }],
      yTitle: "База 100", yFormat: "num",
    });
    lineChart(c2, { series: [{ name: "Фонд − индекс", dates: s.dates, values: s.td }], yTitle: "%", yFormat: "pct2" });
    chartNote.textContent = cur === "all" ? "Графики — за последний год: ряды по дням хранятся за 12 месяцев." : "";
  }

  periods.forEach((p) => seg.append(h("button", { type: "button", class: "seg-btn", "data-p": p, onclick: () => { cur = p; draw(); } }, label(p))));

  put(body,
    h("div", { class: "td-bar" }, h("span", { class: "td-bar-label" }, "Период"), seg),
    f.quality_note ? notice("warn", f.quality_note) : null,
    kpis,
    h("div", { class: "td-charts" },
      h("div", { class: "td-chart" }, h("h4", { class: "td-chart-title" }, "Цена пая и индекс (две шкалы)"), h("div", { class: "chart-box short" }, c1)),
      h("div", { class: "td-chart" }, h("h4", { class: "td-chart-title" }, "Разность дневных доходностей, %"), h("div", { class: "chart-box short" }, c2))),
    chartNote,
    h("p", { class: "muted td-foot" },
      "TD — доходность фонда минус доходность индекса; у индексного фонда обычно близка к минус комиссии. ",
      "TE — стандартное отклонение дневных разностей доходностей, приведённое к году (×√252). Характерное отклонение — разница наклонов регрессии логарифмов цен фонда и индекса: меньше зависит от выбора дат начала и конца. Против нетто-индекса — сравнение с покупкой акций напрямую (дивиденды за вычетом налога). Дни со сбоем публикации iNAV (взаимно гасящиеся всплески) исключаются из расчёта. ",
      "Справочный расчёт по историческим данным, не инвестиционная рекомендация."));
  draw();
}
