// «Мой портфель» → Обзор: итоги, цели, динамика против бенчмарка, полоса месяцев, структура, события,
// крупнейшие позиции, рост и падение за день, из чего сложилась прибыль, кто дал прибыль.
// Только вызовы web/lib/portfolio-analytics.js (overview, dynamics, monthlyReturns, structure, holdings, incomeForecast, profitBreakdown).

import { lineChart } from "./charts.js";
import { h, notice, put } from "./dom.js";
import { fmtDate, fmtNum, fmtPct, fmtRub } from "./format.js";
import { hint } from "./glossary.js";
import {
  BOND_NOTE, MONTHS_SHORT, eventLabel, assetCell, incompleteNote, noPriceCount, card, donut, empty, isNum, kpi, monthStrip, moverList, pp, ring, safe,
  seg, shareLegend, signCls, signPct, signRub, stackBars, whenIn,
} from "./my-common.js";

export const PERIODS = [["1M", "1М"], ["3M", "3М"], ["6M", "6М"], ["YTD", "С начала года"], ["1Y", "1Г"], ["3Y", "3Г"], ["ALL", "Всё"]];
export const MODES = [["return", "Доходность"], ["result", "Результат"], ["capital", "Капитал"]];
export const BENCH_LABELS = { IMOEX: "Индекс Мосбиржи", MCFTR: "Мосбиржа полной доходности", RGBITR: "Индекс гособлигаций", MEBCTR: "Индекс корпоративных облигаций", RUONIA: "RUONIA" };
const PF_COLOR = "#427194";   // --brand-strong: линия портфеля
const INVESTED_COLOR = "#EBD3A0";   // --sand: внесённые деньги
const dyn = { period: "1Y", mode: "return", bench: null };

/** Ключ бенчмарка по умолчанию: у первого выбранного портфеля или MCFTR. */
export function defaultBench(ctx) {
  const keys = Object.keys(ctx.market?.bench || {});
  const want = dyn.bench || ctx.chosen[0]?.benchmark || "MCFTR";
  return keys.includes(want) || !keys.length ? want : keys[0];
}

export function tabOverview(ctx) {
  const { A, book, market, overview: ov0 } = ctx;
  const ov = ov0 || A.overview(book, market, ctx.today);
  let rows = [];
  try { rows = A.holdings(book, market, ctx.today) || []; } catch (e) { console.warn(e); }
  const assets = rows.filter((r) => r.key !== "cash");
  return [
    kpiRow(ov, noPriceCount(rows)),
    h("div", { class: "my-grid my-grid-main" },
      safe(() => dynamicsCard(ctx), "Динамика"),
      h("div", { class: "my-col" }, safe(() => structureMini(ctx), "Структура"), safe(() => eventsCard(ctx), "Ближайшие события"))),
    safe(() => topPositions(ctx, rows), "Крупнейшие позиции"),
    h("div", { class: "my-grid my-grid-3" },
      moversCard("Рост за день", assets.filter((r) => isNum(r.dayChange) && r.dayChange > 0).sort((a, b) => b.dayChange - a.dayChange), "в плюсе", ctx),
      moversCard("Падение за день", assets.filter((r) => isNum(r.dayChange) && r.dayChange < 0).sort((a, b) => a.dayChange - b.dayChange), "в минусе", ctx),
      safe(() => paymentsCard(ctx), "Ближайшие выплаты")),
    h("div", { class: "my-grid my-grid-2" }, safe(() => incomeMini(ctx, ov), "Пассивный доход"), safe(() => profitCard(ctx), "Из чего сложилась прибыль")),
    safe(() => contributorsCard(ctx), "Кто дал прибыль"),
  ];
}

// ---------------------------------------------------------------- итоги

function kpiRow(ov, np = 0) {
  const g = ov.goals || {};
  const incTarget = g.income?.target;
  const retTarget = g.return?.target;
  return h("div", { class: "kpis my-kpis" },
    kpi("Стоимость", fmtRub(ov.value), np ? incompleteNote(np) : h("span", {}, h("b", { class: signCls(ov.dayChange) }, signRub(ov.dayChange)), " ", h("span", { class: signCls(ov.dayChangePct) }, signPct(ov.dayChangePct, 2)), " за день"), { cls: np ? "my-incomplete" : "" }),
    kpi("Прибыль", signRub(ov.profit), np ? incompleteNote(np) : `${signPct(ov.profitPct, 1)} за всё время`, { cls: np ? "my-incomplete" : signCls(ov.profit) }),
    kpi("Доходность XIRR", fmtPct(ov.xirr, 1), "годовых с учётом пополнений и выводов", { tip: hint("xirr") }),
    kpi("Пассивный доход", isNum(ov.passiveYield) ? `${fmtPct(ov.passiveYield, 1)} годовых` : "—", `${fmtRub(ov.passiveMonthAvg)} в месяц — получено за 12 мес.`, { tip: hint("passive_yield") }),
    h("div", { class: "kpi my-goals" }, h("div", { class: "kpi-name" }, "Цели"),
      h("div", { class: "my-rings" },
        ring(g.income?.share, "Доход", isNum(incTarget) ? `${fmtRub(incTarget)}/мес` : "не задана"),
        ring(g.return?.share, "Доходность", isNum(retTarget) ? `${fmtPct(retTarget, 0)} годовых` : "не задана"))),
  );
}

// ---------------------------------------------------------------- динамика

function dynamicsCard(ctx) {
  const box = h("div", { class: "my-dyn-body" });
  const benchKeys = Object.keys(ctx.market?.bench || {});
  const benchSel = benchKeys.length ? h("select", { id: "my-dyn-bench", "aria-label": "Бенчмарк", onchange: () => { dyn.bench = benchSel.value; draw(); } },
    benchKeys.map((k) => h("option", { value: k, selected: k === defaultBench(ctx) }, BENCH_LABELS[k] ? `${BENCH_LABELS[k]} (${k})` : k))) : null;
  const periodsBox = h("div");
  const draw = () => {
    const bench = defaultBench(ctx);
    let d;
    try { d = ctx.A.dynamics(ctx.book, ctx.market, { period: dyn.period, benchmark: bench, mode: dyn.mode, today: ctx.today }); } catch (e) { return put(box, notice("error", `График не построен: ${e.message}`)); }
    const per = d.periods || {};
    const pv = (k) => (isNum(per[k]) ? per[k] : per[k]?.ret);   // по контракту api — {ret, bench, gap, result}; null — история короче периода
    const short = (k) => k in per && per[k] == null;
    put(periodsBox, seg("Период", PERIODS.map(([k, t]) => [k, t, short(k) ? { text: "—", disabled: true, title: "история короче периода" }
      : isNum(pv(k)) ? { text: signPct(pv(k), 1), cls: signCls(pv(k)) } : null]), dyn.period, (k) => { dyn.period = k; draw(); }, { cls: "my-seg-periods" }));
    if (short(dyn.period)) { dyn.period = "ALL"; return draw(); }
    if (!d.dates?.length) return put(box, empty("Недостаточно истории", "За выбранный период нет данных — выберите период длиннее."));
    const canvas = h("canvas", { role: "img", "aria-label": dynLabel(d, bench) });
    const summary = h("div", { class: "my-dyn-sum" },
      h("span", {}, "Портфель ", h("b", { class: signCls(d.periodReturn) }, signPct(d.periodReturn, 1)), isNum(d.resultRub) ? h("span", { class: `muted ${signCls(d.resultRub)}` }, ` ${signRub(d.resultRub)}`) : null),
      isNum(d.benchReturn) ? h("span", {}, `${BENCH_LABELS[bench] || bench} `, h("b", {}, signPct(d.benchReturn, 1))) : null,
      isNum(d.gapPp) ? h("span", { class: `badge ${d.gapPp >= 0 ? "badge-brand" : "badge-rose"}` }, d.gapPp >= 0 ? `опережаете на ${pp(d.gapPp)}` : `отстаёте на ${pp(d.gapPp)}`) : null);
    put(box, summary, h("div", { class: "chart-box my-chart" }, canvas), monthsRow(ctx), h("p", { class: "hint my-footnote" }, BOND_NOTE));
    whenIn(canvas, () => drawDyn(canvas, d, bench));
  };
  draw();
  return card("Динамика", [h("div", { class: "my-dyn-tools" }, seg("Что показать", MODES, dyn.mode, (k) => { dyn.mode = k; draw(); }), benchSel), periodsBox, box],
    { sub: "Доходность — без влияния пополнений и выводов (TWR); результат — накопленная прибыль в рублях; капитал — стоимость и внесённые деньги." });
}

function dynLabel(d, bench) {
  return `График динамики портфеля${isNum(d.benchReturn) ? ` против ${bench}` : ""} за период: портфель ${signPct(d.periodReturn, 1)}${isNum(d.benchReturn) ? `, бенчмарк ${signPct(d.benchReturn, 1)}` : ""}`;
}

function drawDyn(canvas, d, bench) {
  if (!window.Chart) return;
  const bs = d.benchmark?.some(isNum) ? [{ name: dyn.mode === "return" ? bench : `То же в ${bench}`, dates: d.dates, values: d.benchmark, bench: true }] : [];
  if (dyn.mode === "capital") {
    const inv = d.invested?.some(isNum) ? [{ name: "Внесено нетто", dates: d.dates, values: d.invested, color: INVESTED_COLOR }] : [];
    lineChart(canvas, { series: [{ name: "Стоимость", dates: d.dates, values: d.portfolio, color: PF_COLOR }, ...inv, ...bs], yTitle: "Сумма, млн ₽", yFormat: "rub" });
  } else if (dyn.mode === "result") {
    lineChart(canvas, { series: [{ name: "Результат", dates: d.dates, values: d.portfolio, color: PF_COLOR }, ...bs], yTitle: "Накопленная прибыль, млн ₽", yFormat: "rub" });
  } else {
    const s = [{ name: "Портфель", dates: d.dates, values: d.portfolio, color: PF_COLOR }];
    if (d.benchmark?.some(isNum)) s.push({ name: bench, dates: d.dates, values: d.benchmark, bench: true });
    lineChart(canvas, { series: s, yTitle: "Доходность за период, %", yFormat: "pct", xDays: d.dates.length < 70 });
  }
}

/** Последние 12 месяцев из monthlyReturns. */
function monthsRow(ctx) {
  let m;
  try { m = ctx.A.monthlyReturns(ctx.book, ctx.market, ctx.today); } catch { return null; }
  const cells = [];
  for (const y of m?.years || []) y.months.forEach((v, i) => cells.push({ label: `${MONTHS_SHORT[i]} ${String(y.year).slice(2)}`, value: v, y: y.year, i }));
  const now = new Date();
  const last = cells.filter((c) => c.y < now.getFullYear() || (c.y === now.getFullYear() && c.i <= now.getMonth())).slice(-12);
  if (!last.some((c) => isNum(c.value))) return null;
  return h("div", { class: "my-months" }, h("p", { class: "my-sub-title" }, "Доходность по месяцам"), monthStrip(last));
}

// ---------------------------------------------------------------- структура и события

function structureMini(ctx) {
  const s = ctx.A.structure(ctx.book, ctx.market, ctx.today);
  const items = (s.classes || []).filter((c) => c.value > 0);
  if (!items.length) return card("Структура", empty("Нет активов", "Структура появится после покупок."));
  const ov = ctx.overview;
  const canvas = h("canvas", { role: "img", "aria-label": `Структура по классам: ${items.map((c) => `${c.label} ${fmtPct(c.share, 1)}`).join(", ")}` });
  whenIn(canvas, () => donut(canvas, items, { center: [fmtRub(ov?.value), ov?.counts ? `${fmtNum(ov.counts.assets)} поз.` : ""] }));
  return card("Структура по классам", h("div", { class: "my-donut-wrap" }, h("div", { class: "my-donut" }, canvas), shareLegend(items.map((x) => ({ ...x, count: 0 })), { money: false })),
    { extra: h("button", { type: "button", class: "btn-link", onclick: () => ctx.goTab("structure") }, "Подробнее →") });
}

function eventsCard(ctx) {
  const f = ctx.A.incomeForecast(ctx.book, ctx.market, ctx.today, 12);
  // выплаты — из upcoming (с суммой), из events — только то, чего нет среди выплат
  const EV = new Set(["last_buy", "record", "offer", "maturity"]);
  const list = [...(f.events || []).filter((e) => EV.has(e.type)), ...(f.upcoming || []).filter((e) => e.type !== "principal")]
    .filter((e) => e.date >= ctx.today).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).slice(0, 6);
  return card("Ближайшие события", list.length ? eventList(list, ctx.today) : empty("Событий пока нет", "Здесь появятся купоны, дивиденды, оферты и погашения по вашим бумагам."));
}

export function eventList(list, today) {
  const days = (d) => Math.round((Date.parse(d) - Date.parse(today)) / 864e5);
  return h("ul", { class: "my-events" }, list.map((e) => {
    const [, m, dd] = e.date.split("-");
    const n = days(e.date);
    return h("li", {},
      h("span", { class: "my-ev-date", "aria-hidden": "true" }, h("b", {}, dd), h("span", {}, MONTHS_SHORT[Number(m) - 1])),
      h("span", { class: "my-ev-main" }, h("b", {}, eventLabel(e)), h("span", { class: "muted" }, ` ${e.name || e.key}`),
        h("span", { class: "sr-only" }, `, ${fmtDate(e.date)}`)),
      h("span", { class: "my-ev-side" }, isNum(e.amount) ? h("b", {}, fmtRub(e.amount)) : null,
        h("span", { class: "muted" }, e.status === "declared" ? "объявлено" : e.status === "forecast" ? "прогноз" : n === 0 ? "сегодня" : `через ${fmtNum(n)} дн.`)));
  }));
}

// ---------------------------------------------------------------- позиции

function topPositions(ctx, rows) {
  if (!rows.length) return card("Крупнейшие позиции", empty("Позиций нет", "Добавьте покупки во вкладке «Управление»."));
  const top = [...rows].filter((r) => isNum(r.value)).sort((a, b) => b.value - a.value).slice(0, 10);
  const th = (t, num) => h("th", { scope: "col", class: num ? "num" : "" }, t);
  const table = h("table", { class: "my-table my-top" },
    h("caption", { class: "sr-only" }, "Крупнейшие позиции по стоимости"),
    h("thead", {}, h("tr", {}, th("Актив"), th("Доля", 1), th("Цена", 1), th("За день", 1), th("Стоимость", 1), th("Прибыль сейчас", 1), th("За всё время", 1), th("Доход за 12 мес.", 1))),
    h("tbody", {}, top.map((r) => h("tr", {},
      h("th", { scope: "row" }, assetCell(r)),
      h("td", { class: "num" }, fmtPct(r.share, 1)),
      h("td", { class: "num" }, isNum(r.price) ? fmtNum(r.price, 2) : "—", isNum(r.avgCost) ? h("span", { class: "sub" }, `ср. ${fmtNum(r.avgCost, 2)}`) : null),
      h("td", { class: `num ${signCls(r.dayChange)}` }, isNum(r.dayChange) ? signRub(r.dayChange) : "—", isNum(r.dayChangePct) ? h("span", { class: "sub" }, signPct(r.dayChangePct, 2)) : null),
      h("td", { class: "num" }, fmtRub(r.value)),
      h("td", { class: `num ${signCls(r.unrealized)}` }, isNum(r.unrealized) ? signRub(r.unrealized) : "—", isNum(r.unrealizedPct) ? h("span", { class: "sub" }, signPct(r.unrealizedPct, 1)) : null),
      h("td", { class: `num ${signCls(r.totalPnl)}` }, isNum(r.totalPnl) ? signRub(r.totalPnl) : "—", isNum(r.totalPnlPct) ? h("span", { class: "sub" }, signPct(r.totalPnlPct, 1)) : null),
      h("td", { class: "num" }, r.income12m ? fmtRub(r.income12m) : "—", isNum(r.incomeYield) && r.incomeYield ? h("span", { class: "sub" }, fmtPct(r.incomeYield, 1)) : null)))));
  return card("Крупнейшие позиции", [h("div", { class: "table-wrap", tabindex: "0" }, table),
    rows.length > top.length ? h("p", { class: "hint" }, `Показаны ${fmtNum(top.length)} из ${fmtNum(rows.length)}.`) : null],
  { extra: h("button", { type: "button", class: "btn-link", onclick: () => ctx.goTab("assets") }, `Все активы (${fmtNum(rows.length)}) →`) });
}

function moversCard(title, list, word, ctx) {
  return card(title, list.length ? moverList(list.slice(0, 5), { value: (r) => r.dayChange, pct: (r) => r.dayChangePct }) : empty("Нет движений", "Сегодня таких позиций нет или торги ещё не начались."),
    { sub: list.length ? `${fmtNum(list.length)} поз. ${word}` : null, extra: list.length ? h("button", { type: "button", class: "btn-link", onclick: () => ctx.goTab("assets") }, "Все →") : null });
}

function paymentsCard(ctx) {
  const f = ctx.A.incomeForecast(ctx.book, ctx.market, ctx.today, 12);
  const soon = (f.upcoming || []).filter((e) => e.date >= ctx.today).slice(0, 5);
  return card("Ближайшие выплаты", soon.length ? eventList(soon, ctx.today) : empty("Выплат не ожидается", "Купоны, дивиденды и прочие доходы появятся здесь."),
    { extra: h("button", { type: "button", class: "btn-link", onclick: () => ctx.goTab("income") }, "Все →") });
}

// ---------------------------------------------------------------- доход и прибыль

function incomeMini(ctx, ov) {
  const f = ctx.A.incomeForecast(ctx.book, ctx.market, ctx.today, 12);
  const months = f.byMonth || [];
  if (!months.length || !(f.total > 0)) return card("Пассивный доход", empty("Выплат пока нет", "Купоны, дивиденды, проценты по вкладам и аренда попадут сюда."));
  const canvas = h("canvas", { role: "img", "aria-label": `Пассивный доход по месяцам на 12 месяцев вперёд, всего ${fmtRub(f.total)}` });
  whenIn(canvas, () => stackBars(canvas, months.map((m) => MONTHS_SHORT[Number(m.month.slice(5)) - 1]), incomeStacks(months), { goal: ov.goals?.income?.target }));
  return card("Пассивный доход", [
    h("p", { class: "my-big" }, fmtRub(f.total), h("span", { class: "muted" }, " на 12 месяцев вперёд, до налога")),
    h("div", { class: "chart-box short" }, canvas),
    h("dl", { class: "facts my-facts" },
      h("div", {}, h("dt", {}, "В среднем за месяц"), h("dd", {}, fmtRub(f.monthAvg))),
      h("div", {}, h("dt", {}, "Пассивная доходность"), h("dd", {}, fmtPct(f.yield, 1))),
      h("div", {}, h("dt", {}, "Получено за 12 мес."), h("dd", {}, fmtRub(f.received12m)))),
  ], { extra: h("button", { type: "button", class: "btn-link", onclick: () => ctx.goTab("income") }, "Подробнее →") });
}

export function incomeStacks(months) {
  return [["coupons", "Купоны"], ["dividends", "Дивиденды"], ["funds", "Выплаты фондов"], ["other", "Прочие доходы"]]
    .map(([k, name]) => ({ name, values: months.map((m) => m[k] || 0) }))
    .filter((s) => s.values.some((v) => v > 0));
}

function profitCard(ctx) {
  const p = ctx.A.profitBreakdown(ctx.book, ctx.market, ctx.today);
  const parts = [["Переоценка позиций", p.revaluation], ["Купоны, дивиденды и прочие доходы", p.income], ["Закрытые сделки", p.realized], ["Комиссии и налоги", -Math.abs(p.feesTaxes || 0)]];
  const scale = parts.reduce((a, [, v]) => a + Math.abs(v || 0), 0) || 1;
  return card("Из чего сложилась прибыль", [
    h("p", { class: `my-big ${signCls(p.total)}` }, signRub(p.total)),
    h("ul", { class: "my-split" }, parts.map(([name, v]) => h("li", {},
      h("span", {}, name),
      h("span", { class: "my-split-bar", "aria-hidden": "true" }, h("span", { class: (v || 0) < 0 ? "neg-fill" : "pos-fill", style: { width: `${Math.round((Math.abs(v || 0) / scale) * 100)}%` } })),
      h("b", { class: signCls(v) }, signRub(v))))),
    h("p", { class: "hint" }, "Учтены и проданные бумаги. Комиссии сделок уже входят в переоценку и закрытые сделки, здесь — прочие комиссии и налоги."),
  ]);
}

function contributorsCard(ctx) {
  const p = ctx.A.profitBreakdown(ctx.book, ctx.market, ctx.today);
  const by = (p.byAsset || []).filter((x) => isNum(x.total));
  if (!by.length) return null;
  const best = by.filter((x) => x.total > 0).sort((a, b) => b.total - a.total).slice(0, 3);
  const worst = by.filter((x) => x.total < 0).sort((a, b) => a.total - b.total).slice(0, 3);
  const col = (title, list) => h("div", {}, h("p", { class: "my-sub-title" }, title),
    list.length ? moverList(list.map((x) => ({ ...x, secid: x.key?.startsWith("asset:") ? null : x.key })), { value: (r) => r.total, pct: (r) => r.pct }) : h("p", { class: "muted" }, "Нет"));
  return card("Кто дал прибыль", h("div", { class: "my-grid my-grid-2 my-flat" }, col("Больше всего принесли", best), col("Больше всего потеряли", worst)),
    { sub: "Весь результат по бумаге за всё время, включая выплаты и проданные части.", extra: h("button", { type: "button", class: "btn-link", onclick: () => ctx.goTab("returns") }, "Все →") });
}
