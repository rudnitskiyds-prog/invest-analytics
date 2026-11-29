import { destroyChart, lineChart, palette } from "./charts.js";
import { $, $$, errorNotice, h, tableWrap, withBusy } from "./dom.js";
import { requireEngine, UserError } from "./engine.js";
import { fmtCoef, fmtDate, fmtPct } from "./format.js";
import { riskFree } from "./riskfree.js";
import { setQuery } from "./router.js";
import { attachSearch } from "./search.js";
import { isDemo } from "./state.js";
import { getMany } from "./source.js";

let calculation = 0;

export function init() {
  const form = $("#compare-form");
  attachSearch($("#compare-a"), { onPick: () => $("#compare-b").focus() });
  attachSearch($("#compare-b"), { onPick: () => form.requestSubmit() });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    run();
  });
}

export function onShow({ query }) {
  const end = isDemo() ? new Date("2025-12-31") : new Date();
  const till = end.toISOString().slice(0, 10);
  end.setUTCFullYear(end.getUTCFullYear() - 5);
  const from = end.toISOString().slice(0, 10);
  for (const [field, fallback] of Object.entries({ a: "", b: "", from, till })) {
    $(`#compare-${field}`).value = query.get(field) ?? fallback;
  }
  if ($("#compare-a").value && $("#compare-b").value) run();
  else {
    onHide();
    setStatus("");
  }
}

export function onHide() {
  calculation++;
  clearResult();
}

function clearResult() {
  $$("#compare-out canvas").forEach(destroyChart);
  $("#compare-out").replaceChildren();
}

function setStatus(text, busy = false) {
  $("#compare-status").textContent = text;
  $("#compare-run").disabled = busy;
  $("#compare-run").classList.toggle("is-loading", busy);
  $("#compare-form").setAttribute("aria-busy", String(busy));
}

async function run() {
  const id = ++calculation;
  clearResult();
  setStatus("Загружаю котировки…", true);
  await withBusy(null, null, async () => {
    try {
      const E = requireEngine();
      const a = $("#compare-a").value.trim().toUpperCase();
      const b = $("#compare-b").value.trim().toUpperCase();
      const from = $("#compare-from").value;
      const till = $("#compare-till").value;
      if (!a || !b) throw new UserError("Укажите обе бумаги.");
      if (a === b) throw new UserError("Выберите две разные бумаги.");
      if (!from || !till) throw new UserError("Укажите даты начала и конца периода.");
      if (from >= till) throw new UserError("Дата начала должна быть раньше даты конца.");
      $("#compare-a").value = a;
      $("#compare-b").value = b;
      setQuery({ a, b, from, till });
      const keys = [a, b];
      const { series, errors } = await getMany(keys, from, till);
      if (id !== calculation) return;
      const missing = keys.filter((key) => !series[key]?.dates.length);
      if (missing.length) {
        const messages = missing.map((key) => errors[key]?.message || `${key}: за выбранный период нет котировок.`);
        throw new UserError(messages.join(" "), { offerDemo: missing.some((key) => errors[key]?.offerDemo) });
      }
      const aligned = E.metrics.comparePriceSeries(series[a], series[b]);
      const dates = aligned[0].dates;
      if (dates.length < 2) throw new UserError("Для сравнения нужны хотя бы две общие даты с котировками обеих бумаг.");
      const rf = await riskFree(dates[0], dates.at(-1));
      if (id !== calculation) return;
      const freq = isDemo() ? "M" : "D";
      const colors = palette();
      const lines = aligned.map((row, i) => ({ name: keys[i], color: colors[i], ...row }));
      const reports = lines.map((row) => E.metrics.computeAll(row, null, rf.rf, freq));
      const drawdowns = lines.map((row) => ({ ...row, ...E.metrics.drawdownSeries(row) }));
      render({ dates, lines, reports, drawdowns, rf });
    } catch (error) {
      if (id === calculation) $("#compare-out").replaceChildren(errorNotice(error));
    } finally {
      if (id === calculation) setStatus("");
    }
  });
}

function render({ dates, lines, reports, drawdowns, rf }) {
  const out = $("#compare-out");
  const chart = (title) => {
    const canvas = h("canvas", { role: "img", "aria-label": title });
    out.append(h("section", { class: "card" }, h("h3", { class: "card-title" }, title),
      h("div", { class: "chart-box" }, canvas)));
    return canvas;
  };
  out.append(h("p", { class: "hint" }, `Общий период по котировкам: ${fmtDate(dates[0])} — ${fmtDate(dates.at(-1))}. ` +
    "У акций, паёв и облигаций сравнивается изменение цены без выплат и пересчёта валют. " +
    "Индексы полной доходности учитывают выплаты в своём значении."));
  if (window.Chart) {
    lineChart(chart("Динамика двух бумаг"), { series: lines, yTitle: "Начальное значение = 100" });
    lineChart(chart("Просадки от предыдущего максимума"), { series: drawdowns, yTitle: "Просадка, %", yFormat: "pct" });
  }
  const rows = [
    ["Доходность за период", (r) => fmtPct(r.total_return)],
    ["Среднегодовая доходность", (r) => fmtPct(r.cagr)],
    ["Годовая волатильность", (r) => fmtPct(r.volatility)],
    ["Максимальная просадка", (r) => fmtPct(r.max_drawdown)],
    ["Коэффициент Шарпа", (r) => fmtCoef(rf.ok ? r.sharpe : null, 2)],
  ];
  const table = h("table", { class: "metrics-table" },
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Показатель"),
      lines.map(({ name, color }) => h("th", { scope: "col", class: "num" },
        h("span", { class: "swatch", style: { borderColor: color }, "aria-hidden": "true" }), name)))),
    h("tbody", {}, rows.map(([label, format]) => h("tr", {},
      h("th", { scope: "row" }, label), reports.map((r) => h("td", { class: "num" }, format(r)))))));
  out.append(h("section", { class: "card" }, h("h3", { class: "card-title" }, "Доходность и риск"),
    tableWrap(table), h("p", { class: "hint" }, rf.ok ? rf.note : "Для расчёта коэффициента Шарпа нужна безрисковая ставка по коротким ОФЗ.")));
}
