// «Мой портфель» → Операции и Налоги и комиссии. Расчёты — web/lib/portfolio-analytics.js
// (transactionsView, feesTaxes); удаление операций — store.deleteTx (только у своих портфелей, не в примере).

import { barChart } from "./charts.js";
import { h, put, tableWrap } from "./dom.js";
import { fmtDate, fmtNum, fmtRub } from "./format.js";
import { card, csvFrom, empty, isNum, kpi, safe, txLabel, whenIn } from "./my-common.js";
import { store } from "./portfolio-store.js";

const TYPE_GROUPS = [
  ["all", "Все", null], ["buy", "Покупки и вложения", ["BUY"]], ["sell", "Продажи и изъятия", ["SELL"]],
  ["income", "Доходы", ["DIVIDEND", "COUPON", "INCOME"]], ["money", "Пополнения и выводы", ["DEPOSIT", "WITHDRAW"]], ["costs", "Комиссии и налоги", ["FEE", "TAX"]],
];
const flt = { group: "all", period: "all", key: "" };

export function tabOps(ctx) {
  const base = ctx.A.transactionsView(ctx.book, { market: ctx.market });
  if (!base.rows?.length) return card("Операции", empty("Операций нет", ctx.example ? null : "Добавьте первую операцию во вкладке «Управление»."));
  const assets = new Map();
  for (const r of base.rows) { const k = r.key || r.secid || (r.asset_id != null ? `asset:${r.asset_id}` : null); if (k && !assets.has(k)) assets.set(k, r.name || r.secid || k); }
  const periods = base.periods || [];
  if (flt.period !== "all" && !periods.includes(flt.period)) flt.period = "all";
  if (flt.key && !assets.has(flt.key)) flt.key = "";

  const typeSel = h("select", { id: "ops-type" }, TYPE_GROUPS.map(([k, t]) => h("option", { value: k, selected: k === flt.group }, t)));
  const perSel = h("select", { id: "ops-period" }, h("option", { value: "all" }, "За всё время"),
    periods.map((p) => h("option", { value: p, selected: p === flt.period }, p.length === 4 ? `${p} год` : `${p.slice(5)}.${p.slice(0, 4)}`)));
  const keySel = h("select", { id: "ops-key" }, h("option", { value: "" }, "Все активы"),
    [...assets].sort((a, b) => a[1].localeCompare(b[1], "ru")).map(([k, n]) => h("option", { value: k, selected: k === flt.key }, n)));
  const out = h("div", { class: "my-pane-sub" });
  const draw = () => {
    flt.group = typeSel.value; flt.period = perSel.value; flt.key = keySel.value;
    const types = TYPE_GROUPS.find((g) => g[0] === flt.group)?.[2] || null;
    const v = ctx.A.transactionsView(ctx.book, { types, period: flt.period, keys: flt.key ? [flt.key] : null, market: ctx.market });
    const t = v.totals || {};
    const rows = v.rows || [];
    const many = ctx.chosen.length > 1;
    const th = (x, n) => h("th", { scope: "col", class: n ? "num" : "" }, x);
    const table = rows.length ? tableWrap(h("table", { class: "my-table" },
      h("caption", { class: "sr-only" }, "Операции, новые сверху"),
      h("thead", {}, h("tr", {}, th("Дата"), th("Тип"), th("Актив"), many ? th("Портфель") : null, th("Кол-во", 1), th("Цена, ₽", 1), th("Сумма, ₽", 1), th("Комиссия, ₽", 1),
        ctx.editable ? h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Действия")) : null)),
      h("tbody", {}, rows.map((r) => h("tr", {},
        h("td", {}, fmtDate(r.date)), h("td", {}, txLabel(r)),
        h("td", {}, r.name || r.secid || "—", r.note ? h("span", { class: "sub" }, r.note) : null),
        many ? h("td", {}, r.portfolio || "") : null,
        h("td", { class: "num" }, r.qty ? fmtNum(r.qty, Number.isInteger(r.qty) ? 0 : 4) : "—"),
        h("td", { class: "num" }, r.price ? fmtNum(r.price, 2) : "—"),
        h("td", { class: "num" }, fmtNum(r.amount, 2)),
        h("td", { class: "num" }, r.fee ? fmtNum(r.fee, 2) : "—"),
        ctx.editable ? h("td", {}, h("button", { type: "button", class: "btn btn-sm", "aria-label": `Удалить операцию: ${txLabel(r)}${r.name ? ` ${r.name}` : ""}, ${fmtRub(r.amount)}, ${fmtDate(r.date)}`, onclick: () => {
          if (!window.confirm("Удалить операцию?")) return;
          store.deleteTx(r.id);
          ctx.say("ok", "Операция удалена.");
          ctx.redraw();
        } }, "Удалить")) : null)))), { maxHeight: "560px" }) : empty("Под фильтр ничего не попало", "Измените тип, период или актив.");
    const c = v.counts || {};
    put(out,
      h("div", { class: "kpis" },
        kpi("Куплено и вложено", fmtRub(t.bought), `${fmtNum(c.buy || 0)} операций`),
        kpi("Продано и изъято", fmtRub(t.sold), `${fmtNum(c.sell || 0)} операций`),
        kpi("Доходы", fmtRub(t.income), `${fmtNum(c.income || 0)} выплат${t.principal ? ` · погашения ${fmtRub(t.principal)}` : ""}`),
        kpi("Пополнения", fmtRub(t.deposits), `выведено ${fmtRub(t.withdrawals)}`),
        kpi("Комиссии", fmtRub(t.fees), `налоги ${fmtRub(t.taxes)}`)),
      card(`Операции (${fmtNum(rows.length)})`, [table,
        rows.length ? h("div", { class: "toolbar my-table-tools" }, h("button", { type: "button", class: "btn btn-sm", onclick: () => csvFrom("my_operations.csv", [
          { title: "Дата", get: (r) => r.date }, { title: "Тип", get: (r) => txLabel(r) }, { title: "Актив", get: (r) => r.name || r.secid || "" },
          { title: "Портфель", get: (r) => r.portfolio || "" }, { title: "Количество", get: (r) => r.qty }, { title: "Цена", get: (r) => r.price },
          { title: "Сумма", get: (r) => r.amount }, { title: "Комиссия", get: (r) => r.fee }, { title: "Заметка", get: (r) => r.note || "" }], rows) }, "Скачать CSV")) : null]));
  };
  for (const s of [typeSel, perSel, keySel]) s.addEventListener("change", draw);
  draw();
  return [h("div", { class: "form-grid my-filters" },
    h("div", { class: "field" }, h("label", { for: "ops-type" }, "Тип"), typeSel),
    h("div", { class: "field" }, h("label", { for: "ops-period" }, "Период"), perSel),
    h("div", { class: "field" }, h("label", { for: "ops-key" }, "Актив"), keySel)), out];
}

export function tabTaxes(ctx) {
  const f = ctx.A.feesTaxes(ctx.book);
  const years = f.byYear || [];
  const soon = h("div", { class: "notice notice-info", role: "status" }, h("span", { class: "notice-text" }, h("b", {}, "Расчёт НДФЛ и вычетов — скоро. "),
    "Сейчас здесь — комиссии и налоги, которые вы внесли операциями (комиссии сделок, «Комиссия», «Налог»)."));
  if (!years.length || !years.some((y) => y.total)) return [soon, card("Комиссии и налоги", empty("Расходов пока нет", "Комиссии сделок и операции «Комиссия» и «Налог» появятся здесь."))];
  const total = isNum(f.total?.total) ? f.total.total : isNum(f.total) ? f.total : null;   // итог — из lib (feesTaxes().total = {tradeFees, fees, taxes, total})
  const th = (t, n) => h("th", { scope: "col", class: n ? "num" : "" }, t);
  const canvas = h("canvas", { role: "img", "aria-label": `Комиссии и налоги по годам: ${years.map((y) => `${y.year} — ${fmtRub(y.total)}`).join(", ")}` });
  whenIn(canvas, () => barChart(canvas, { labels: years.map((y) => String(y.year)), series: [
    { name: "Комиссии сделок", values: years.map((y) => y.tradeFees || 0) }, { name: "Прочие комиссии", values: years.map((y) => y.fees || 0) }, { name: "Налоги", values: years.map((y) => y.taxes || 0) }],
  yTitle: "Сумма, ₽", xTitle: "Год" }));
  const byPf = f.byPortfolio || [];
  return [soon,
    h("div", { class: "kpis" }, kpi("Всего расходов", fmtRub(total), "за всё время"), kpi(`За ${years.at(-1).year} год`, fmtRub(years.at(-1).total))),
    card("По годам", [h("div", { class: "chart-box short" }, canvas), tableWrap(h("table", { class: "my-table" },
      h("thead", {}, h("tr", {}, th("Год"), th("Комиссии сделок, ₽", 1), th("Прочие комиссии, ₽", 1), th("Налоги, ₽", 1), th("Итого, ₽", 1))),
      h("tbody", {}, [...years].reverse().map((y) => h("tr", {}, h("th", { scope: "row" }, String(y.year)), h("td", { class: "num" }, fmtNum(y.tradeFees, 2)),
        h("td", { class: "num" }, fmtNum(y.fees, 2)), h("td", { class: "num" }, fmtNum(y.taxes, 2)), h("td", { class: "num" }, h("b", {}, fmtNum(y.total, 2))))))))]),
    byPf.length > 1 ? safe(() => card("По портфелям", tableWrap(h("table", { class: "my-table" },
      h("thead", {}, h("tr", {}, th("Портфель"), th("Комиссии сделок, ₽", 1), th("Прочие комиссии, ₽", 1), th("Налоги, ₽", 1), th("Итого, ₽", 1))),
      h("tbody", {}, byPf.map((p) => h("tr", {}, h("th", { scope: "row" }, p.name || p.portfolio || String(p.id ?? "")), h("td", { class: "num" }, fmtNum(p.tradeFees, 2)),
        h("td", { class: "num" }, fmtNum(p.fees, 2)), h("td", { class: "num" }, fmtNum(p.taxes, 2)), h("td", { class: "num" }, h("b", {}, fmtNum(p.total, 2)))))))))) : null,
  ];
}
