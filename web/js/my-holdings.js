// «Мой портфель» → Активы, Пассивный доход, Структура. Только вызовы web/lib/portfolio-analytics.js
// (holdings, incomeForecast, structure, overview) и web/lib/rebalance.js (factShares, driftReport) для отклонений от целей.

import { h, notice, put, tableWrap } from "./dom.js";
import { engine } from "./engine.js";
import { fmtNum, fmtPct, fmtRub } from "./format.js";
import { hint } from "./glossary.js";
import { href } from "./router.js";
import {
  assetCell, card, classLabel, incompleteNote, noPriceCount, csvFrom, donut, empty, isNum, kpi, monthLabel, safe, seg, shareLegend, signCls, signPct, signRub, sortTable, stackBars, whenIn,
} from "./my-common.js";
import { eventList, incomeStacks } from "./my-overview.js";

// ================================================================ Активы

const COLS_KEY = "finserv.my.cols";
const ALL_COLS = [
  { key: "name", title: "Актив", fixed: true, get: (r) => r.name || r.secid || "", render: (r) => assetCell(r), csv: (r) => r.name || r.secid },
  { key: "class", title: "Класс", get: (r) => classLabel(r.class) },
  { key: "qty", title: "Кол-во", num: true, get: (r) => r.qty, render: (r) => (isNum(r.qty) && r.qty ? fmtNum(r.qty, Number.isInteger(r.qty) ? 0 : 4) : "—") },
  { key: "avgCost", title: "Ср. цена, ₽", num: true, get: (r) => r.avgCost, render: (r) => (isNum(r.avgCost) ? fmtNum(r.avgCost, 2) : "—") },
  { key: "price", title: "Цена, ₽", num: true, get: (r) => r.price, render: (r) => (isNum(r.price) ? fmtNum(r.price, 2) : "—") },
  { key: "dayChange", title: "За день, ₽", num: true, get: (r) => r.dayChange, render: (r) => (isNum(r.dayChange) ? signRub(r.dayChange) : "—"), cls: (r) => signCls(r.dayChange) },
  { key: "dayChangePct", title: "За день, %", num: true, get: (r) => r.dayChangePct, render: (r) => signPct(r.dayChangePct, 2), cls: (r) => signCls(r.dayChangePct) },
  { key: "value", title: "Стоимость, ₽", num: true, fixed: true, get: (r) => r.value, render: (r) => fmtRub(r.value) },
  { key: "share", title: "Доля", num: true, get: (r) => r.share, render: (r) => fmtPct(r.share, 1) },
  { key: "invested", title: "Вложено, ₽", num: true, get: (r) => r.invested, render: (r) => fmtRub(r.invested) },
  { key: "unrealized", title: "Прибыль сейчас, ₽", num: true, get: (r) => r.unrealized, render: (r) => signRub(r.unrealized), cls: (r) => signCls(r.unrealized) },
  { key: "unrealizedPct", title: "Прибыль сейчас, %", num: true, get: (r) => r.unrealizedPct, render: (r) => signPct(r.unrealizedPct, 1), cls: (r) => signCls(r.unrealizedPct) },
  { key: "totalPnl", title: "За всё время, ₽", num: true, get: (r) => r.totalPnl, render: (r) => signRub(r.totalPnl), cls: (r) => signCls(r.totalPnl) },
  { key: "totalPnlPct", title: "За всё время, %", num: true, get: (r) => r.totalPnlPct, render: (r) => signPct(r.totalPnlPct, 1), cls: (r) => signCls(r.totalPnlPct) },
  { key: "income12m", title: "Доход за 12 мес., ₽", num: true, get: (r) => r.income12m, render: (r) => (r.income12m ? fmtRub(r.income12m) : "—") },
  { key: "incomeYield", title: "Доходность выплат", num: true, get: (r) => r.incomeYield, render: (r) => (r.incomeYield ? fmtPct(r.incomeYield, 1) : "—") },
];
const DEFAULT_COLS = ["name", "qty", "price", "dayChange", "value", "share", "unrealized", "totalPnl", "income12m"];
let visibleCols = null;
let classFilter = "all";

function loadCols() {
  if (visibleCols) return visibleCols;
  try { visibleCols = JSON.parse(localStorage.getItem(COLS_KEY) || "null"); } catch { visibleCols = null; }
  if (!Array.isArray(visibleCols) || !visibleCols.length) visibleCols = DEFAULT_COLS;
  return visibleCols;
}

export function tabAssets(ctx) {
  const rows = ctx.A.holdings(ctx.book, ctx.market, ctx.today) || [];
  if (!rows.length) return card("Активы", empty("Активов пока нет", "Добавьте покупки или нерыночный актив во вкладке «Управление»."));
  // итоги — из lib (holdingsTotals); стоимость — из overview, если holdingsTotals ещё нет
  let tot = {};
  try { tot = typeof ctx.A.holdingsTotals === "function" ? ctx.A.holdingsTotals(rows) || {} : {}; } catch (e) { console.warn(e); }
  const total = isNum(tot.value) ? tot.value : ctx.overview?.value;
  const sum = (f) => (isNum(tot[f]) ? tot[f] : null);
  const classes = [...new Set(rows.map((r) => r.class || "other"))];
  const tableBox = h("div");
  const filterBox = h("div");
  const drawTable = () => {
    const cols = ALL_COLS.filter((c) => c.fixed || loadCols().includes(c.key));
    const list = classFilter === "all" ? rows : rows.filter((r) => (r.class || "other") === classFilter);
    put(tableBox, sortTable(cols, list, { caption: "Активы портфеля", sortKey: "value", dir: -1, maxHeight: "640px", pinLast: (r) => r.key === "cash" }),
      h("div", { class: "toolbar my-table-tools" },
        h("button", { type: "button", class: "btn btn-sm", onclick: () => csvFrom("my_assets.csv", ALL_COLS, list) }, "Скачать CSV"),
        colPicker(drawTable)));
  };
  if (!classes.includes(classFilter)) classFilter = "all";
  put(filterBox, seg("Класс активов", [["all", "Все", { text: fmtNum(rows.length) }], ...classes.map((c) => [c, classLabel(c), { text: fmtNum(rows.filter((r) => (r.class || "other") === c).length) }])],
    classFilter, (k) => { classFilter = k; drawTable(); }, { cls: "my-seg-wrap" }));
  drawTable();
  const np = isNum(tot.noPriceCount) ? tot.noPriceCount : noPriceCount(rows);
  return [
    h("div", { class: "kpis" },
      kpi("Стоимость", fmtRub(total), np ? incompleteNote(np) : null, { cls: np ? "my-incomplete" : "" }),
      kpi("Вложено в активы", fmtRub(sum("invested"))),
      kpi("Прибыль по открытым позициям", signRub(sum("unrealized")), np ? incompleteNote(np) : null, { cls: np ? "my-incomplete" : signCls(sum("unrealized")) }),
      kpi("Доход за 12 месяцев", fmtRub(sum("income12m")), "только по тому, что есть сейчас, без проданного")),
    card("Активы", [filterBox, tableBox], { sub: "Нажмите на заголовок столбца, чтобы отсортировать. «За всё время» — с выплатами и закрытыми сделками." }),
    safe(() => driftCard(ctx, rows), "Отклонение от целевых долей"),
  ];
}

function colPicker(redraw) {
  const cur = new Set(loadCols());
  const boxes = ALL_COLS.filter((c) => !c.fixed).map((c) => h("label", { class: "pick" },
    h("input", { type: "checkbox", checked: cur.has(c.key), onchange: (e) => {
      if (e.target.checked) cur.add(c.key); else cur.delete(c.key);
      visibleCols = ["name", ...ALL_COLS.filter((x) => cur.has(x.key)).map((x) => x.key)];
      try { localStorage.setItem(COLS_KEY, JSON.stringify(visibleCols)); } catch { /* без запоминания */ }
      redraw();
    } }), h("span", {}, c.title)));
  return h("details", { class: "my-cols" }, h("summary", { class: "btn btn-sm" }, `Колонки (${fmtNum(cur.size + 2)})`), h("div", { class: "pick-list", role: "group", "aria-label": "Показывать колонки" }, boxes));
}

/** Отклонение от целей: только для портфелей с заданными целевыми долями; сам расчёт — web/lib/rebalance.js. */
function driftCard(ctx, rows) {
  const withTarget = ctx.chosen.filter((p) => p.target && Object.keys(p.target).length);
  if (!withTarget.length) {
    return ctx.example ? null : h("p", { class: "hint" }, "Целевые доли не заданы. ", h("a", { href: href("/my/rebalance") }, "Задать цели и правило ребалансировки →"));
  }
  const link = ctx.example ? null : h("a", { class: "btn btn-sm", href: href("/my/rebalance") }, "Перейти в «Ребалансировки»");
  if (ctx.chosen.length > 1 || !engine.rebalance) {
    return card("Отклонение от целевых долей", [h("p", { class: "muted" }, `Цели заданы у портфелей: ${withTarget.map((p) => `«${p.name}»`).join(", ")}. Отклонения считаются по одному портфелю — выберите его в шапке или откройте «Ребалансировки».`), link]);
  }
  const pf = withTarget[0];
  const R = engine.rebalance;
  const market = rows.filter((r) => r.secid && isNum(r.value)).map((r) => ({ secid: r.secid, value: r.value }));
  const cash = rows.find((r) => r.key === "cash")?.value || 0;
  const dr = R.driftReport(R.factShares(market, cash), pf.target, pf.band ?? 0.05);
  const out = dr.filter((r) => r.outOfBand);
  const th = (t, n) => h("th", { scope: "col", class: n ? "num" : "" }, t);
  return card("Отклонение от целевых долей", [
    notice(out.length ? "warn" : "ok", out.length ? `Вне коридора ${fmtNum((pf.band ?? 0.05) * 100, 1)} п. п.: ${out.map((r) => r.secid).join(", ")} — пора ребалансировать.` : "Все доли в пределах коридора."),
    tableWrap(h("table", { class: "my-table" }, h("thead", {}, h("tr", {}, th("Бумага"), th("Факт", 1), th("Цель", 1), th("Отклонение, п. п.", 1))),
      h("tbody", {}, dr.map((r) => h("tr", { class: r.outOfBand ? "is-out" : "" }, h("th", { scope: "row" }, r.secid), h("td", { class: "num" }, fmtPct(r.current, 1)),
        h("td", { class: "num" }, fmtPct(r.target, 1)), h("td", { class: "num" }, fmtNum(r.driftPp, 2))))))),
    link,
  ]);
}

// ================================================================ Пассивный доход

export function tabIncome(ctx) {
  const f = ctx.A.incomeForecast(ctx.book, ctx.market, ctx.today, 12);
  const ov = ctx.overview || ctx.A.overview(ctx.book, ctx.market, ctx.today);
  const goal = ov.goals?.income || {};
  const months = f.byMonth || [];
  const out = [h("div", { class: "kpis" },
    kpi("Ожидается за 12 месяцев", fmtRub(f.total), "до налога: объявленные выплаты и прогноз"),
    kpi("В среднем в месяц", fmtRub(f.monthAvg), isNum(goal.target) ? `цель ${fmtRub(goal.target)}; по полученному за 12 мес. выполнено ${fmtPct(goal.share, 0)}` : "цель не задана — её можно указать в «Управлении»"),
    kpi("Пассивная доходность", fmtPct(f.yield, 1), "годовых от стоимости портфеля"),
    kpi("Получено за 12 месяцев", fmtRub(f.received12m), "по вашим операциям"))];
  if (!months.length || !(f.total > 0)) {
    out.push(card("Выплаты по месяцам", empty("Выплат не ожидается", "Купоны, дивиденды, выплаты фондов, проценты по вкладам и аренда появятся здесь, когда в портфеле будут такие активы.")));
    return out;
  }
  const canvas = h("canvas", { role: "img", "aria-label": `Выплаты по месяцам на 12 месяцев вперёд: ${months.map((m) => `${monthLabel(m.month)} ${fmtRub(m.amount)}`).join(", ")}` });
  whenIn(canvas, () => stackBars(canvas, months.map((m) => monthLabel(m.month)), incomeStacks(months), { goal: goal.target }));
  out.push(card("Выплаты по месяцам", h("div", { class: "chart-box" }, canvas), { sub: "Купоны и погашения — по графику выпуска; дивиденды — объявленные, иначе прогноз по выплатам за последний год; нерыночные — по истории доходов. Пунктир — цель в месяц." }));

  const src = f.bySource || [];
  if (src.length) {
    const th = (t, n) => h("th", { scope: "col", class: n ? "num" : "" }, t);
    out.push(card("Кто сколько платит", tableWrap(h("table", { class: "my-table my-matrix" },
      h("caption", { class: "sr-only" }, "Выплаты по источникам и месяцам, ₽"),
      h("thead", {}, h("tr", {}, th("Источник"), months.map((m) => th(monthLabel(m.month), 1)), th("Итого", 1))),
      h("tbody", {}, [...src].sort((a, b) => b.total - a.total).map((s) => h("tr", {},
        h("th", { scope: "row" }, assetCell({ ...s, secid: s.key?.startsWith("asset:") ? null : s.key }, { sub: false })),
        (s.months || []).map((v) => h("td", { class: "num" }, v ? fmtNum(v, 0) : "")),
        h("td", { class: "num" }, h("b", {}, fmtNum(s.total, 0)))))),
      h("tfoot", {}, h("tr", {}, h("th", { scope: "row" }, "Всего"), months.map((m) => h("td", { class: "num" }, fmtNum(m.amount, 0))), h("td", { class: "num" }, h("b", {}, fmtNum(f.total, 0)))))))
    , { sub: "Суммы в рублях, до налога." }));
  }
  const up = (f.upcoming || []).filter((e) => e.date >= ctx.today);
  const ev = (f.events || []).filter((e) => e.date >= ctx.today);
  out.push(h("div", { class: "my-grid my-grid-2" },
    card("Ближайшие выплаты", up.length ? eventList(up.slice(0, 12), ctx.today) : empty("Выплат не ожидается", null)),
    card("События по бумагам", ev.length ? eventList(ev.slice(0, 12), ctx.today) : empty("Событий нет", "Последние дни покупки под дивиденды, оферты и погашения."))));
  return out;
}

// ================================================================ Структура

let structView = "classes";

export function tabStructure(ctx) {
  const s = ctx.A.structure(ctx.book, ctx.market, ctx.today);
  const views = [["classes", "Классы"], ["sectors", "Отрасли"], ["issuers", "Эмитенты"]];
  const box = h("div");
  const draw = () => {
    const items = (s[structView] || []).filter((x) => x.value > 0).map((x) => ({ ...x, label: x.label || x.name || x.class || x.sector || "Другое" }));
    if (!items.length) return put(box, empty("Нет данных", structView === "sectors" ? "Отрасли известны для акций и облигаций с данными скринера." : "Структура появится после покупок."));
    const shown = items.length > 12 ? [...items.slice(0, 11), { label: "Остальные", value: items.slice(11).reduce((a, x) => a + x.value, 0), share: items.slice(11).reduce((a, x) => a + (x.share || 0), 0) }] : items;
    const canvas = h("canvas", { role: "img", "aria-label": `Структура (${views.find((v) => v[0] === structView)[1].toLowerCase()}): ${shown.map((x) => `${x.label} ${fmtPct(x.share, 1)}`).join(", ")}` });
    whenIn(canvas, () => donut(canvas, shown, { center: [structView === "sectors" ? `${fmtNum(items.length)} отр.` : fmtRub(ctx.overview?.value), structView === "sectors" ? "биржевые бумаги" : `${fmtNum(items.length)} гр.`] }));
    put(box, h("div", { class: "my-donut-wrap my-donut-lg" }, h("div", { class: "my-donut" }, canvas), shareLegend(items)));
  };
  draw();
  const c = s.concentration || {};
  return [
    card("Структура портфеля", [seg("Разрез", views, structView, (k) => { structView = k; draw(); }), box]),
    h("div", { class: "kpis" },
      kpi("Крупнейшая позиция", fmtPct(c.top1?.share, 1), c.top1?.name || null),
      kpi("Пять крупнейших", fmtPct(c.top5share, 1), "доля в портфеле"),
      kpi("Индекс концентрации (HHI)", isNum(c.hhi) ? fmtNum(c.hhi, c.hhi > 1 ? 0 : 3) : "—", concentrationText(c.hhi), { tip: hint("hhi") }),
      kpi("Приносит доход", fmtPct(s.incomeBearingShare, 1), "доля активов с купонами, дивидендами, процентами или арендой"),
      kpi("Деньги без работы", fmtPct(s.idleCashShare, 1), (s.idleCashShare || 0) > 0.1 ? "больше 10 % — подумайте, куда их вложить" : "свободные деньги на счетах", { cls: (s.idleCashShare || 0) > 0.1 ? "neg" : "" })),
  ];
}

function concentrationText(hhi) {
  if (!isNum(hhi)) return null;
  if (hhi > 1) hhi /= 10000;   // шкала 0…10 000
  return hhi < 0.1 ? "широкая диверсификация" : hhi < 0.18 ? "умеренная концентрация" : "высокая концентрация";
}
