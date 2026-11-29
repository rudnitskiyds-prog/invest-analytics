import { destroyChart, lineChart, palette } from "./charts.js";
import { DATA_BASE } from "./config.js";
import { $, $$, errorNotice, h, tableWrap, withBusy } from "./dom.js";
import { requireEngine, UserError } from "./engine.js";
import { fmtCoef, fmtDate, fmtNum, fmtPct } from "./format.js";
import { riskFree } from "./riskfree.js";
import { setQuery } from "./router.js";
import { attachSearch } from "./search.js";
import { isDemo } from "./state.js";
import { getMany } from "./source.js";

const MIN_SECURITIES = 2;
const MAX_SECURITIES = 10;
const COLORS = [...palette(), "#334155", "#A16207"];
const fields = () => $$("#compare-tickers > .field");
let nextField = 0;
let calculation = 0;

export function init() {
  const form = $("#compare-form");
  $("#compare-add").addEventListener("click", () => {
    if (fields().length < MAX_SECURITIES) addField("").focus();
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    run();
  });
}

function addField(value) {
  const id = `compare-ticker-${++nextField}`;
  const input = h("input", { id, type: "search", value, placeholder: "Тикер или название" });
  const label = h("label", { for: id });
  const remove = h("button", { type: "button", class: "btn btn-icon", onclick: () => {
    if (fields().length <= MIN_SECURITIES) return;
    field.remove();
    labelFields();
    $("#compare-add").focus();
  } }, "×");
  const field = h("div", { class: "field" }, h("div", { class: "compare-field-title" }, label, remove), input);
  $("#compare-tickers").append(field);
  attachSearch(input);
  labelFields();
  return input;
}

function labelFields() {
  const list = fields();
  list.forEach((field, i) => {
    $("label", field).textContent = `Бумага ${i + 1}`;
    const remove = $("button", field);
    remove.hidden = list.length <= MIN_SECURITIES;
    remove.setAttribute("aria-label", `Удалить бумагу ${i + 1}`);
  });
  $("#compare-add").disabled = list.length >= MAX_SECURITIES;
}

export function onShow({ query }) {
  const end = isDemo() ? new Date("2025-12-31") : new Date();
  const till = end.toISOString().slice(0, 10);
  end.setUTCFullYear(end.getUTCFullYear() - 5);
  const from = end.toISOString().slice(0, 10);
  for (const [field, fallback] of Object.entries({ from, till })) {
    $(`#compare-${field}`).value = query.get(field) ?? fallback;
  }
  onHide();
  setStatus("");
  const keys = (query.has("s") ? query.get("s").split(",") : [query.get("a"), query.get("b")])
    .map((x) => x?.trim()).filter(Boolean);
  $("#compare-tickers").replaceChildren();
  const available = keys.slice(0, MAX_SECURITIES);
  while (available.length < MIN_SECURITIES) available.push("");
  available.forEach(addField);
  if (keys.length > MAX_SECURITIES) {
    $("#compare-out").append(errorNotice(new UserError(`В сравнении может быть до ${MAX_SECURITIES} бумаг.`)));
  } else if (keys.length >= MIN_SECURITIES) {
    run();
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
      const inputs = $$("#compare-tickers input");
      const keys = inputs.map((el) => el.value.trim().toUpperCase()).filter(Boolean);
      const from = $("#compare-from").value;
      const till = $("#compare-till").value;
      if (keys.length < MIN_SECURITIES) throw new UserError(`Укажите хотя бы ${MIN_SECURITIES} бумаги.`);
      if (keys.some((key) => key.includes(","))) throw new UserError("Введите по одному тикеру в каждом поле.");
      if (new Set(keys).size !== keys.length) throw new UserError("Выберите разные бумаги.");
      if (!from || !till) throw new UserError("Укажите даты начала и конца периода.");
      if (from >= till) throw new UserError("Дата начала должна быть раньше даты конца.");
      inputs.forEach((el) => { el.value = el.value.trim().toUpperCase(); });
      setQuery({ s: keys.join(","), a: null, b: null, from, till });
      const december = `${Number(till.slice(0, 4)) - 1}-12-01`;
      const loadFrom = from < december ? from : december;
      const { series, errors } = await getMany(keys, loadFrom, till);
      if (id !== calculation) return;
      const missing = keys.filter((key) => !series[key]?.dates.some((date) => date >= from && date <= till));
      if (missing.length) {
        const messages = missing.map((key) => errors[key]?.message || `${key}: за выбранный период нет котировок.`);
        throw new UserError(messages.join(" "), { offerDemo: missing.some((key) => errors[key]?.offerDemo) });
      }
      setStatus("Загружаю дивиденды и купоны…", true);
      const demo = isDemo();
      const { loadComparisonInstrument, buildComparison } = await import("../lib/compare.js");
      if (id !== calculation) return;
      const instruments = await E.data.mapLimit(keys, 4, (key) =>
        loadComparisonInstrument(key, series[key], loadFrom, till, { base: DATA_BASE, demo }));
      if (id !== calculation) return;
      const { dates, rows } = buildComparison(instruments, from, till);
      if (dates.length < 2) throw new UserError("Для сравнения нужны хотя бы две общие даты с котировками всех бумаг.");
      const rf = await riskFree(dates[0], dates.at(-1));
      if (id !== calculation) return;
      const freq = demo ? "M" : "D";
      const lines = rows.map(({ key, series }, i) => ({ name: key, color: COLORS[i], ...series }));
      const reports = lines.map((row, i) => ({ ...E.metrics.computeAll(row, null, rf.rf, freq), ...rows[i] }));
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
    (isDemo() ? "Демо-данные содержат готовые месячные ряды." :
      "Дивиденды учитываются по дате отсечки, купоны и амортизация — по датам выплат. Выплаты реинвестируются до налогов и комиссий. " +
      "Индексы используются в опубликованном виде.")));
  const warnings = reports.filter((r) => r.warning);
  if (warnings.length) out.append(h("ul", { class: "hint" }, warnings.map((r) => h("li", {}, `${r.key}: ${r.warning}`))));
  if (window.Chart) {
    lineChart(chart("Динамика доходности"), { series: lines, yTitle: "Начальное значение = 100" });
    lineChart(chart("Просадки от предыдущего максимума"), { series: drawdowns, yTitle: "Просадка, %", yFormat: "pct" });
  }
  const rub = (v) => Number.isFinite(v) ? `${fmtNum(v, 2)} ₽` : "—";
  const rows = [
    ["Доходность за период", (r) => fmtPct(r.total_return)],
    ["YTD · с начала года", (r) => fmtPct(r.ytd)],
    ["YTM · к погашению, % годовых", (r) => fmtPct(r.ytm, 2)],
    ["Дивиденды за период, на бумагу", (r) => rub(r.dividends)],
    ["Купоны за период, на бумагу", (r) => rub(r.coupons)],
    ["Амортизация за период, на бумагу", (r) => rub(r.amortizations)],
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
    tableWrap(table),
    h("p", { class: "hint" }, "YTD считается от последнего закрытия в декабре. YTM учитывает цену с НКД, будущие купоны и возврат номинала."),
    h("p", { class: "hint" }, rf.ok ? rf.note : "Для расчёта коэффициента Шарпа нужна безрисковая ставка по коротким ОФЗ.")));
}
