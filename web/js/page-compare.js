import { barChart, destroyChart, lineChart, palette } from "./charts.js";
import { DATA_BASE } from "./config.js";
import { $, $$, errorNotice, h, tableWrap, withBusy } from "./dom.js";
import { requireEngine, UserError } from "./engine.js";
import { fmtCoef, fmtDate, fmtNum } from "./format.js";
import { colHint, fmtCell } from "./page-screener.js";
import { riskFree } from "./riskfree.js";
import { setQuery } from "./router.js";
import { attachSearch } from "./search.js";
import { isDemo } from "./state.js";
import { getMany } from "./source.js";

const MIN_SECURITIES = 2;
const MAX_SECURITIES = 10;
const COLORS = [...palette(), "#334155", "#A16207"];
const SCREENER_TITLES = { stocks: "Акции", bonds: "Облигации", funds: "Фонды" };
const PREFERENCE = {
  total_return: 1, ytd: 1, ytm: 1, dividendYield: 1, cagr: 1, volatility: -1, max_drawdown: 1, sharpe: 1, sortino: 1,
  score: 1, pe: -1, pb: -1, ev_ebitda: -1, roe: 1, dividend_yield: 1, commission: -1,
  yield: 1, coupon_pct: 1, listing_level: -1, volume_rub: 1,
};
const POSITIVE_RANK = new Set(["pe", "pb", "ev_ebitda", "listing_level"]);
const BOND_RATES = new Set(["yield", "coupon_pct"]);
const RANK_LABELS = { best: "Лучшее значение", worst: "Худшее значение" };
const HISTORY = [
  { key: "total_return", label: "Доходность за период", type: "pct" },
  { key: "ytd", label: "YTD · с начала года", type: "pct" },
  { key: "ytm", label: "YTM · к погашению, % годовых", type: "pct2" },
  { key: "dividendYield", label: "Дивидендная доходность за период", type: "pct2" },
  { key: "coupons", label: "Купоны за период, на бумагу", type: "cash" },
  { key: "amortizations", label: "Амортизация за период, на бумагу", type: "cash" },
  { key: "cagr", label: "Среднегодовая доходность", type: "pct" },
  { key: "volatility", label: "Годовая волатильность", type: "pct" },
  { key: "max_drawdown", label: "Максимальная просадка", type: "pct" },
  { key: "sharpe", label: "Коэффициент Шарпа", type: "ratio" },
  { key: "sortino", label: "Коэффициент Сортино", type: "ratio" },
];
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
      const { loadComparisonInstrument, loadComparisonDetails, buildComparison, rankExtremes } = await import("../lib/compare.js");
      if (id !== calculation) return;
      const instruments = await E.data.mapLimit(keys, 4, (key) =>
        loadComparisonInstrument(key, series[key], loadFrom, till, { base: DATA_BASE, demo }));
      if (id !== calculation) return;
      const { dates, rows } = buildComparison(instruments, from, till);
      if (dates.length < 2) throw new UserError("Для сравнения нужны хотя бы две общие даты с котировками всех бумаг.");
      setStatus("Загружаю показатели скринеров…", true);
      const [rf, details] = await Promise.all([riskFree(dates[0], dates.at(-1)),
        loadComparisonDetails(instruments, { base: DATA_BASE })]);
      if (id !== calculation) return;
      const freq = demo ? "M" : "D";
      const lines = rows.map(({ key, series }, i) => ({ name: key, color: COLORS[i], ...series }));
      const reports = lines.map((row, i) => {
        const metrics = E.metrics.computeAll(row, null, rf.rf, freq);
        return { ...metrics, ...rows[i], sharpe: rf.ok ? metrics.sharpe : null, sortino: rf.ok ? metrics.sortino : null };
      });
      const drawdowns = lines.map((row) => ({ ...row, ...E.metrics.drawdownSeries(row) }));
      render({ dates, lines, reports, drawdowns, rf, details, rankExtremes });
    } catch (error) {
      if (id === calculation) $("#compare-out").replaceChildren(errorNotice(error));
    } finally {
      if (id === calculation) setStatus("");
    }
  });
}

function formatValue({ type, key }, value) {
  if (type === "ratio") return fmtCoef(value, 2);
  if (type === "cash" || key === "nkd") return Number.isFinite(value) ? `${fmtNum(value, 2)} ₽` : "—";
  return fmtCell(type, value);
}

function comparisonTable(rows, columns, colors, scope, rankExtremes) {
  const head = h("tr", {}, h("th", { scope: "col" }, "Показатель"),
    rows.map(({ key }) => h("th", { scope: "col", class: "num" },
      h("span", { class: "swatch", style: { borderColor: colors.get(key) }, "aria-hidden": "true" }), key)));
  const body = columns.map((column) => {
    const { key, type, label } = column;
    const values = rows.map((row) => row[key]);
    const comparable = values.map((value, i) => {
      const incomplete = scope === "history" && rows[i].warning;
      const invalid = POSITIVE_RANK.has(key) && value <= 0;
      return incomplete || invalid ? null : value;
    });
    const currencies = scope === "bonds" && BOND_RATES.has(key)
      ? new Set(rows.filter((_, i) => Number.isFinite(comparable[i])).map((row) => row.face_currency || null))
      : null;
    const mixedRates = currencies && (currencies.size !== 1 || currencies.has(null));
    const ranks = rankExtremes(comparable, mixedRates ? null : PREFERENCE[key]);
    return h("tr", { "data-metric": key },
      h("th", { scope: "row", "aria-label": label }, label, colHint(key)),
      values.map((value, i) => h("td", {
        class: [type === "text" ? "" : "num", ranks[i] ? `compare-${ranks[i]}` : ""].filter(Boolean).join(" "),
        title: RANK_LABELS[ranks[i]],
      }, formatValue(column, value), ranks[i] ? h("span", { class: "sr-only" }, ` · ${RANK_LABELS[ranks[i]]}`) : null)));
  });
  return tableWrap(h("table", { class: "metrics-table" }, h("thead", {}, head), h("tbody", {}, body)));
}

function addChart(out, title, id, subtitle = "", short = false) {
  const canvas = h("canvas", { id, role: "img", "aria-label": title });
  out.append(h("section", { class: "card" }, h("h3", { class: "card-title" }, title),
    subtitle ? h("p", { class: "card-sub" }, subtitle) : null,
    h("div", { class: short ? "chart-box short" : "chart-box" }, canvas)));
  return canvas;
}

function addPayoutChart(out, reports, colors, field, { title, subtitle, yTitle = "₽ на бумагу", yFormat = "money" }) {
  const withPayments = reports.filter((r) => r[field].dates.length);
  if (!withPayments.length) return;
  const dates = [...new Set(withPayments.flatMap((r) => r[field].dates))].sort();
  const series = withPayments.map((r) => {
    const { dates: paidDates, values } = r[field];
    const byDate = new Map(paidDates.map((date, i) => [date, values[i]]));
    return { name: r.key, color: colors.get(r.key), values: dates.map((date) => byDate.get(date) ?? null) };
  });
  barChart(addChart(out, title, `compare-${field}`, subtitle, true), {
    labels: dates.map(fmtDate), series, yTitle, yFormat,
  });
}

function render({ dates, lines, reports, drawdowns, rf, details, rankExtremes }) {
  const out = $("#compare-out");
  const colors = new Map(lines.map(({ name, color }) => [name, color]));
  out.append(h("p", { class: "hint" }, `Общий период по котировкам: ${fmtDate(dates[0])} — ${fmtDate(dates.at(-1))}. ` +
    (isDemo() ? "Демо-данные содержат готовые месячные ряды." :
      "Дивиденды учитываются по дате отсечки, купоны и амортизация — по датам выплат. Выплаты реинвестируются до налогов и комиссий. " +
      "Индексы используются в опубликованном виде.")));
  const warnings = reports.filter((r) => r.warning);
  if (warnings.length) out.append(h("ul", { class: "hint" }, warnings.map((r) => h("li", {}, `${r.key}: ${r.warning}`))));

  out.append(h("section", { class: "card", id: "compare-history", "aria-labelledby": "compare-history-title" },
    h("h3", { class: "card-title", id: "compare-history-title" }, "Доходность и риск за общий период"),
    h("p", { class: "compare-legend hint" }, Object.entries(RANK_LABELS).map(([rank, label]) =>
      h("span", { class: `compare-${rank}` }, label))),
    comparisonTable(reports, HISTORY, colors, "history", rankExtremes),
    h("p", { class: "hint" }, "Дивидендная доходность — сумма дивидендов за период в процентах от цены бумаги на первую общую дату."),
    h("p", { class: "hint" }, "YTD считается от последнего закрытия в декабре. YTM учитывает цену с НКД, будущие купоны и возврат номинала."),
    h("p", { class: "hint" }, rf.ok ? rf.note : "Для расчёта коэффициентов Шарпа и Сортино нужна безрисковая ставка по коротким ОФЗ.")));

  for (const { kind, rows, columns, updated, source } of details) {
    const titleId = `compare-${kind}-title`;
    const context = updated ? `Данные скринера, срез на ${fmtDate(updated)}. ${source}.` : `Данные скринера и карточек бумаг. ${source}.`;
    out.append(h("section", { class: "card", id: `compare-${kind}`, "aria-labelledby": titleId },
      h("h3", { class: "card-title", id: titleId }, SCREENER_TITLES[kind]),
      h("p", { class: "card-sub" }, context),
      comparisonTable(rows, columns, colors, kind, rankExtremes)));
  }
  if (window.Chart) {
    lineChart(addChart(out, "Динамика доходности", "compare-performance"), { series: lines, yTitle: "Начальное значение = 100" });
    lineChart(addChart(out, "Просадки от предыдущего максимума", "compare-drawdowns"), { series: drawdowns, yTitle: "Просадка, %", yFormat: "pct" });
    addPayoutChart(out, reports, colors, "dividendHistory", {
      title: "Выплаты дивидендов",
      subtitle: "По дате выплаты или дате отсечки, если дата выплаты неизвестна.",
      yTitle: "% от цены в начале периода", yFormat: "pct2",
    });
    addPayoutChart(out, reports, colors, "couponHistory", {
      title: "Выплаты купонов", subtitle: "По датам выплат из графика Мосбиржи.",
    });
    if (details.length && !reports.some((r) => r.dividendHistory.dates.length || r.couponHistory.dates.length)) {
      out.append(h("p", { class: "hint" }, "За общий период нет доступных данных о дивидендах и купонах для графиков."));
    }
  }
}
