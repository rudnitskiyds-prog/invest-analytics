// «Мой портфель» → Доходность: сетка «год × месяц», кто дал прибыль, разложение прибыли,
// показатели эффективности и сравнение со стратегиями. Расчёты — web/lib (portfolio-analytics: monthlyReturns,
// profitBreakdown, dynamics; metrics.computeAll; backtest.runBacktest), здесь только вызовы и вывод.

import { colorOf, heatStyle, lineChart } from "./charts.js";
import { errorNotice, h, notice, put, tableWrap } from "./dom.js";
import { engine } from "./engine.js";
import { FREQ_LABELS, globals } from "./fields.js";
import { fmtPct } from "./format.js";
import { BENCH_LABELS, defaultBench } from "./my-overview.js";
import { BOND_NOTE, MONTHS_SHORT, card, empty, isNum, kpi, safe, signCls, signPct, signRub, signedBars, whenIn } from "./my-common.js";
import { riskFree } from "./riskfree.js";
import { getMany } from "./source.js";
import { buildMetricsTable } from "./tab-backtest.js";

const PF_NAME = "Мой портфель";

export function tabReturns(ctx) {
  return [
    safe(() => monthlyCard(ctx), "Доходность по месяцам"),
    h("div", { class: "my-grid my-grid-2" }, safe(() => contributorsChart(ctx), "Кто дал прибыль"), safe(() => breakdownCard(ctx), "Из чего сложилась прибыль")),
    perfBlock(ctx),
  ];
}

function monthlyCard(ctx) {
  const m = ctx.A.monthlyReturns(ctx.book, ctx.market, ctx.today);
  const years = m?.years || [];
  if (!years.length) return card("Доходность по месяцам", empty("Мало истории", "Сетка появится после первого полного месяца."));
  const all = years.flatMap((y) => y.months).filter(isNum);
  const lim = Math.max(0.03, ...all.map(Math.abs));
  const th = (t, n) => h("th", { scope: "col", class: n ? "num" : "" }, t);
  const cell = (v, l = lim) => h("td", { class: "num", style: isNum(v) ? heatStyle(v, l) : null }, isNum(v) ? signPct(v, 1) : "");
  const hasGoal = years.some((y) => isNum(y.goal));
  const MERGED = "доходность за несколько месяцев: нет оценки в предыдущем";
  const mergedCell = (v) => h("td", { class: "num", style: isNum(v) ? heatStyle(v, lim) : null, title: MERGED },
    isNum(v) ? signPct(v, 1) : "", h("span", { "aria-hidden": "true" }, "*"), h("span", { class: "sr-only" }, ` (${MERGED})`));
  const anyMerged = years.some((y) => y.monthsMerged?.some(Boolean));
  const table = h("table", { class: "my-table heatmap my-heat" },
    h("caption", { class: "sr-only" }, "Доходность портфеля по месяцам и годам без влияния пополнений"),
    h("thead", {}, h("tr", {}, th("Год"), MONTHS_SHORT.map((x) => th(x, 1)), th("За год", 1), hasGoal ? th("Цель", 1) : null)),
    h("tbody", {}, [...years].reverse().map((y) => h("tr", {},
      h("th", { scope: "row" }, String(y.year)), y.months.map((v, i) => (y.monthsMerged?.[i] ? mergedCell(v) : cell(v))),
      h("td", { class: `num my-heat-total ${signCls(y.total)}` }, h("b", {}, signPct(y.total, 1))),
      hasGoal ? h("td", { class: "num" }, isNum(y.goal) ? h("span", { class: isNum(y.total) && y.total >= y.goal ? "pos" : "muted" }, fmtPct(y.goal, 1)) : "—") : null))));
  return card("Доходность по месяцам", [tableWrap(table),
    anyMerged ? h("p", { class: "hint" }, `* — ${MERGED}.`) : null, h("p", { class: "hint my-footnote" }, BOND_NOTE)], {
    sub: `Доходность без влияния пополнений и выводов (TWR); год — произведение месяцев.${isNum(m.ytd) ? ` С начала года: ${signPct(m.ytd, 1)}.` : ""}${hasGoal ? " Цель за неполный год — пропорционально прошедшему времени." : ""}`,
  });
}

function contributorsChart(ctx) {
  const p = ctx.A.profitBreakdown(ctx.book, ctx.market, ctx.today);
  const by = (p.byAsset || []).filter((x) => isNum(x.total) && x.total !== 0).slice(0, 15);
  if (!by.length) return card("Кто дал прибыль", empty("Пока нет результата", null));
  const canvas = h("canvas", { role: "img", "aria-label": `Результат по активам: ${by.map((x) => `${x.name} ${signRub(x.total)}`).join(", ")}` });
  whenIn(canvas, () => signedBars(canvas, by.map((x) => ({ label: x.name || x.key, value: x.total }))));
  return card("Кто дал прибыль", h("div", { class: "chart-box", style: { height: `${Math.max(200, by.length * 30 + 70)}px` } }, canvas),
    { sub: "Весь результат по активу: переоценка, выплаты и закрытые сделки." });
}

function breakdownCard(ctx) {
  const p = ctx.A.profitBreakdown(ctx.book, ctx.market, ctx.today);
  return card("Из чего сложилась прибыль", h("div", { class: "kpis my-kpis-tight" },
    kpi("Итого", signRub(p.total), null, { cls: signCls(p.total) }),
    kpi("Переоценка позиций", signRub(p.revaluation), "рост или падение цены того, что держите", { cls: signCls(p.revaluation) }),
    kpi("Выплаты", signRub(p.income), "купоны, дивиденды, проценты, аренда", { cls: signCls(p.income) }),
    kpi("Закрытые сделки", signRub(p.realized), "результат продаж", { cls: signCls(p.realized) }),
    kpi("Комиссии и налоги", signRub(-Math.abs(p.feesTaxes || 0)), null, { cls: p.feesTaxes ? "neg" : "" })));
}

// ---------------------------------------------------------------- показатели и стратегии

/** Ряд доходности за всё время из dynamics → индекс (база 100) для расчёта показателей. */
function returnSeries(ctx) {
  const bench = defaultBench(ctx);
  const d = ctx.A.dynamics(ctx.book, ctx.market, { period: "ALL", benchmark: bench, mode: "return", today: ctx.today });
  const idx = (arr) => (arr || []).map((r) => (isNum(r) ? 100 * (1 + r) : null));
  const ok = (d.dates || []).map((_, i) => isNum(d.portfolio?.[i]));
  const dates = d.dates.filter((_, i) => ok[i]);
  const pf = { name: PF_NAME, dates, values: idx(d.portfolio).filter((_, i) => ok[i]) };
  let b = null;
  if (d.benchmark?.some(isNum)) {
    const bi = (d.dates || []).map((x, i) => [x, d.benchmark[i]]).filter(([, v]) => isNum(v));
    if (bi.length > 2) b = { name: bench, dates: bi.map((x) => x[0]), values: bi.map(([, v]) => 100 * (1 + v)), bench: true };
  }
  return { pf, b, bench };
}

function perfBlock(ctx) {
  const box = h("div", { class: "my-pane-sub" }, card("Показатели эффективности", h("div", { class: "skeleton", role: "status", "aria-label": "Считаю показатели" }, h("span"), h("span"), h("span"))));
  setTimeout(async () => {
    try {
      if (!engine.ok || !engine.metrics) throw new Error("модули расчёта показателей не загрузились");
      const s = returnSeries(ctx);
      if (s.pf.dates.length <= 40) {
        put(box, card("Показатели эффективности", empty("Нужна история подлиннее", "Показатели появятся, когда истории портфеля будет больше двух месяцев.")));
        return;
      }
      const comp = [s.pf, ...(s.b ? [s.b] : [])];
      put(box, await metricsCard(comp, s.b ? s.bench : null), compareCard(ctx, s));
    } catch (e) {
      put(box, card("Показатели эффективности", errorNotice(e)));
    }
  }, 0);
  return box;
}

/** Ряд для показателей по месяцам и реже: стартовое значение переносится на конец предыдущего периода,
 *  иначе первый неполный период пропадает и накопленная доходность расходится с «Всё» на «Обзоре». */
export function withBase({ dates, values }, freq) {
  if (freq === "D" || !dates.length) return { dates, values };
  const d = new Date(`${dates[0]}T00:00:00Z`);
  if (freq === "W") d.setUTCDate(d.getUTCDate() - 7);
  else d.setUTCMonth(freq === "Q" ? Math.floor(d.getUTCMonth() / 3) * 3 : freq === "A" ? 0 : d.getUTCMonth(), 0);
  return { dates: [d.toISOString().slice(0, 10), ...dates], values: [values[0], ...values] };
}

async function metricsCard(comp, bench) {
  const g = globals();
  const n = comp[0].dates.length;
  const RF = await riskFree(comp[0].dates[0], comp[0].dates.at(-1));
  const freq = n < 400 ? "D" : g.freq;
  const bs = comp.find((c) => c.bench);
  const reports = {};
  const bench0 = bs ? withBase(bs, freq) : null;
  for (const c of comp) reports[c.name] = engine.metrics.computeAll(withBase(c, freq), bench0, RF.rf, freq, { startDate: c.dates[0] });
  return card("Показатели эффективности", tableWrap(buildMetricsTable(comp.map((c) => c.name), reports, (c) => colorOf(c, { bench: c === bench }))),
    { sub: `${RF.note} Доходности ${FREQ_LABELS[freq]}${bench ? `, бенчмарк — ${BENCH_LABELS[bench] || bench}` : ""}. Портфель — без влияния пополнений (TWR).` });
}

function ffillOn(dates, s) {
  const out = [];
  let j = -1;
  for (const d of dates) {
    while (j + 1 < s.dates.length && s.dates[j + 1] <= d) j++;
    out.push(j >= 0 ? s.values[j] : NaN);
  }
  return out;
}

function compareCard(ctx, s) {
  const STR = engine.strategies?.STRATEGIES;
  if (!STR || !engine.backtest) return null;
  const names = Object.keys(STR);
  const picked = new Set(names.slice(0, 3));
  const res = h("div");
  const list = h("div", { class: "pick-list", role: "group", "aria-label": "Стратегии для сравнения" }, names.map((nm) => {
    const cb = h("input", { type: "checkbox", checked: picked.has(nm), onchange: () => { if (cb.checked) picked.add(nm); else picked.delete(nm); run(); } });
    return h("label", { class: "pick" }, cb, h("span", {}, nm));
  }));
  let runId = 0;
  async function run() {
    const mine = ++runId;
    put(res, h("div", { class: "skeleton", role: "status", "aria-label": "Считаю стратегии" }, h("span"), h("span")));
    try {
      const s0 = s.pf.dates[0];
      const s1 = s.pf.dates.at(-1);
      const keys = [...new Set([...picked].flatMap((p) => Object.keys(STR[p].weights)))];
      const { series, errors } = keys.length ? await getMany(keys, s0, s1) : { series: {}, errors: {} };
      if (mine !== runId) return;
      const comp = [s.pf];
      const warns = [];
      for (const p of picked) {
        const w = STR[p].weights;
        const miss = Object.keys(w).filter((k) => !series[k]);
        if (miss.length) { warns.push(`${p}: нет данных — ${miss.map((k) => errors[k]?.message || k).join(" ")}`); continue; }
        try {
          let frame = engine.data.alignFrame(Object.fromEntries(Object.keys(w).map((k) => [k, series[k]])), { mode: "common" });
          frame = engine.data.sliceFrame(frame, s0, s1);
          if (frame.dates.length <= 2) { warns.push(`${p}: нет общего периода данных.`); continue; }
          const r = engine.backtest.runBacktest(frame, { weights: w, initial: 100, rebalance: "A", start: s0, end: s1 });
          comp.push({ name: p, ...r.equity });
        } catch (e) { warns.push(`${p}: расчёт не выполнен — ${e.message}`); }
      }
      if (s.b) {
        const vals = ffillOn(s.pf.dates, s.b);
        const i0 = vals.findIndex(Number.isFinite);
        if (i0 >= 0) comp.push({ name: s.bench, ...engine.metrics.rebase({ dates: s.pf.dates.slice(i0), values: vals.slice(i0) }, 100), bench: true });
      }
      const canvas = h("canvas", { role: "img", "aria-label": `Мой портфель и стратегии: ${comp.map((c) => c.name).join(", ")}; база 100 на первую дату` });
      put(res, warns.map((t) => notice("warn", t)), h("div", { class: "chart-box" }, canvas),
        comp.length > 1 ? await metricsCard(comp, s.b ? s.bench : null) : null);
      whenIn(canvas, () => lineChart(canvas, { series: comp, yTitle: "База = 100", yFormat: "num" }));
    } catch (e) { if (mine === runId) put(res, errorNotice(e)); }
  }
  setTimeout(run, 0);
  return card("Сравнение со стратегиями", [list, res], { sub: "Доходность портфеля без влияния пополнений против классических пассивных стратегий на том же отрезке (ребалансировка раз в год)." });
}

