import { h, tableWrap } from "./dom.js";
import { barChart, lineChart, renderChart, baseOptions, themeColors, palette } from "./charts.js";
import { fmtDate, fmtKopecks as money, fmtMonth, fmtPct } from "./format.js";
import { netAssets } from "../lib/budget.js";

const COLORS = { daily: "#427194", large: "#bd7869", income: "#45786a", expenses: "#b66657" };
const DAYS = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
const btn = (label, onclick, attributes) => h("button", { class: "btn btn-sm", type: "button", onclick, ...attributes }, label);
const card = (title, ...children) => h("section", { class: "card budget-card" }, h("h3", { class: "card-title" }, title), ...children);
const empty = (text) => h("p", { class: "muted" }, text);
const share = (amount, total) => total ? fmtPct(amount / total, 1) : "—";
const approxMoney = (cents) => money(cents == null ? null : Math.round(cents));

function plot(title, enabled, plots, mount) {
  if (!enabled) return null;
  const canvas = h("canvas", { role: "img", "aria-label": title });
  plots.push(() => mount(canvas));
  return h("div", { class: "budget-chart" }, canvas);
}

function numberTable(title, headers, rows, { maxHeight, selectedMonth } = {}) {
  const table = h("table", { "aria-label": title, class: selectedMonth ? "budget-month-table" : "budget-analysis-table" },
    h("thead", {}, h("tr", {}, headers.map((header) => h("th", { scope: "col" }, header)))),
    h("tbody", {}, rows.map(({ name, cells, month }) => h("tr", { "data-selected": month && String(month === selectedMonth) },
      h("th", { scope: "row" }, name), cells.map((cell) => h("td", {}, cell))))));
  const wrap = tableWrap(table, { maxHeight });
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-label", title);
  return wrap;
}

export function lifetimeCards({ all, snapshot }, workbookEarned = null) {
  const item = (label, value, note) => h("div", { class: "budget-metric" },
    h("dt", {}, label), h("dd", {}, value), h("dd", { class: "budget-metric-note" }, note));
  return h("dl", { class: "budget-summary budget-lifetime", "aria-label": "Итоги за всё время" },
    item("Чистые активы", snapshot ? money(netAssets(snapshot)) : "—", snapshot ? `Оценка на ${fmtDate(snapshot.date)}` : "По отчёту о средствах"),
    item("Всего потрачено", money(all.expenses), `Повседневные ${money(all.daily)} · крупные ${money(all.large)}`),
    item("Всего заработано", money(workbookEarned ?? all.income), workbookEarned == null
      ? "За весь журнал · без внутренних переводов" : "По итогу «Всего заработано» на листе «Дашборд»"));
}

export function paceCard({ latest, today, limit }) {
  const average = latest?.average;
  const overspent = limit > 0 && average != null && average > limit;
  const item = (label, value, hint = null) => h("div", {}, h("dt", {}, label), h("dd", {}, value),
    hint ? h("dd", { class: "budget-metric-note" }, hint) : null);
  const gap = latest ? Math.round((Date.parse(today) - Date.parse(latest.latestDaily)) / 86_400_000) : null;
  return card("Темп повседневных расходов",
    h("dl", { class: "budget-velocity" },
      item("Последний повседневный расход", latest ? fmtDate(latest.latestDaily) : "—"),
      item("Сегодня", fmtDate(today), gap > 0 ? `С последней записи прошло ${gap} дн.` : null),
      item("Средний расход в день", approxMoney(average), latest ? `${fmtMonth(latest.month)} · по ${latest.days}-е число` : null),
      item("Дневной лимит", limit ? money(limit) : "—")),
    average != null && limit ? h("p", { class: `budget-limit-status${overspent ? " budget-negative" : ""}` },
      overspent ? `Темп выше лимита на ${approxMoney(average - limit)} в день` : "Темп в рамках лимита") : null);
}

function monthlyCard(rows, selected, pickMonth, debtByMonth) {
  const title = "Итоговая таблица по месяцам";
  const columns = ["Месяц", "Повседневные", "В день", "Крупные", "Поступления", "Чистый доход", "Совокупный расход", "ДЗ / КЗ",
    "В портфель", "Сальдо", "На начало", "На конец", "Комментарий"];
  const record = (r) => {
    const s = r.snapshot;
    const workbookDebt = debtByMonth?.get(r.month);
    const debt = workbookDebt != null ? h("div", { class: "budget-debt" },
      h("strong", {}, money(workbookDebt)), h("small", {}, "Из листа «Дашборд»")) : s ? h("div", { class: "budget-debt" },
      h("strong", {}, money(s.receivable - s.payable)),
      h("small", {}, `ДЗ ${money(s.receivable)}`), h("small", {}, `КЗ ${money(s.payable)}`), h("small", {}, fmtDate(s.date))) : "—";
    return {
      month: r.month,
      name: btn(fmtMonth(r.month), () => pickMonth(r.month), { "aria-label": `Выбрать месяц ${fmtMonth(r.month)}` }),
      cells: [money(r.daily), approxMoney(r.average), money(r.large), money(r.income + r.transfer),
        money(r.income), money(r.expenses), debt,
        money(r.portfolio), money(r.balance), money(r.opening), money(r.closing),
        h("span", { class: "budget-month-note" }, r.note || "—")],
    };
  };
  return card(title,
    h("p", { class: "hint" }, "За всю историю журнала. Поступления включают записанные внутренние переводы. ДЗ / КЗ — разность между дебиторской и кредиторской задолженностью.",
      debtByMonth?.size ? " Где она указана на листе «Дашборд», используется значение из Excel." : " Используется последний отчёт о средствах за месяц."),
    rows.length ? numberTable(title, columns, rows.slice().reverse().map(record), { maxHeight: "420px", selectedMonth: selected }) :
      empty("Добавьте операции или отчёт о средствах, чтобы заполнить таблицу."),
    rows.length ? h("p", { class: "hint budget-month-scroll" }, "Прокрутите таблицу вправо, чтобы увидеть оставшиеся колонки.") : null,
    rows.length ? h("p", { class: "hint" }, "Сальдо равно чистому доходу за вычетом расходов. Остаток на конец учитывает остаток на начало, сальдо и переводы в портфель.") : null);
}

function monthlyCharts(timeline, plots) {
  const labels = timeline.map((r) => fmtMonth(r.month));
  const dates = timeline.map((r) => `${r.month}-01`);
  const series = ([name, key]) => ({ name, values: timeline.map((r) => r[key] / 100), color: COLORS[key] });
  const structure = "Структура всех расходов по месяцам";
  const flows = "Динамика чистых доходов и совокупных расходов";
  return h("div", { class: "budget-columns" },
    card(structure, plot(structure, timeline.some((r) => r.expenses), plots, (canvas) => barChart(canvas, {
      labels, stacked: true, series: [["Повседневные", "daily"], ["Крупные", "large"]].map(series), yTitle: "₽", yFormat: "money",
    })) ?? empty("За этот период расходов нет.")),
    card(flows, plot(flows, timeline.some((r) => r.expenses || r.income), plots, (canvas) => lineChart(canvas, {
      series: [["Чистый доход", "income"], ["Совокупные расходы", "expenses"]].map((r) => ({ ...series(r), dates })),
      fill: true, yTitle: "₽", yFormat: "money",
    })) ?? empty("За этот период доходов и расходов нет.")));
}

function weekdayCard(key, { weekdays, period }, plots) {
  const income = key === "income";
  const title = income ? "Распределение доходов по дням недели" : "Повседневные расходы по дням недели";
  const headers = ["День недели", "Сумма, ₽", income ? "Доля доходов" : "Доля расходов"];
  if (income) headers.push("К повседневным расходам");
  const rows = DAYS.map((name, i) => {
    const value = weekdays[i][key];
    return { name, cells: [money(value), share(value, period[key]), ...(income ? [share(value, period.daily)] : [])] };
  });
  return card(title,
    plot(title, period[key] > 0, plots, (canvas) => barChart(canvas, {
      labels: DAYS, values: weekdays.map((r) => r[key] / 100), name: income ? "Чистый доход" : "Расходы",
      series: null, horizontal: true, yTitle: "₽", yFormat: "money",
    })),
    numberTable(title, headers, rows),
    income ? h("p", { class: "hint" }, "В последней колонке доход каждого дня делится на общую сумму повседневных расходов за этот период.") : null);
}

function categoryCard(title, groups, total, plots) {
  if (!groups.length) return card(title, empty("За этот период записей нет."));
  const colors = palette();
  const parts = groups.map((r, i) => ({ ...r, color: colors[i] ?? `hsl(${(i * 137.508) % 360} 38% 52%)` }));
  const chart = plot(title, true, plots, (canvas) => renderChart(canvas, () => {
    const options = baseOptions({ legend: false });
    options.cutout = "61%";
    options.plugins.tooltip.callbacks = { label: (item) => ` ${item.label} · ${money(item.raw)} · ${share(item.raw, total)}` };
    return {
      type: "doughnut",
      data: { labels: parts.map((p) => p.category), datasets: [{
        data: parts.map((p) => p.amount), backgroundColor: parts.map((p) => p.color), borderColor: themeColors().surface, borderWidth: 2,
      }] },
      options,
    };
  }));
  const table = numberTable(title, ["Категория", "Сумма, ₽", "Доля"], parts.map((p) => ({
    name: h("span", { class: "budget-chart-key" }, h("i", { "aria-hidden": "true", style: { backgroundColor: p.color } }), p.category),
    cells: [money(p.amount), share(p.amount, total)],
  })));
  return card(title, h("div", { class: "budget-donut" }, chart), table);
}

export function dashboardSections(result, { scope, selected, onScope, pickMonth, plots, debtByMonth }) {
  const selector = (id, label) => btn(label, () => onScope(id), { id: `budget-analysis-${id}`, "aria-pressed": String(scope === id) });
  return [
    monthlyCard(result.rows, selected, pickMonth, debtByMonth),
    h("div", { class: "budget-analysis-head" },
      h("div", {}, h("h3", {}, "Графики и разбивки"), h("p", { class: "hint" },
        scope === "all" && !result.rows.length ? "Период появится после заполнения журнала." :
          `${fmtDate(result.start)} — ${fmtDate(result.end)}`)),
      h("div", { class: "budget-tabs", role: "group", "aria-label": "Период графиков" },
        selector("all", "Вся история"), selector("year", "12 месяцев"), selector("month", "Выбранный месяц"))),
    monthlyCharts(result.timeline, plots),
    h("div", { class: "budget-columns" }, weekdayCard("daily", result, plots), weekdayCard("income", result, plots)),
    h("div", { class: "budget-columns" },
      categoryCard("Структура повседневных расходов по категориям", result.dailyCategories, result.period.daily, plots),
      categoryCard("Структура доходов по категориям", result.incomeCategories, result.period.income, plots)),
  ];
}
