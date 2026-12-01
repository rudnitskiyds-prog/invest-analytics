import { $, downloadCsv, h, notice, put, tableWrap } from "./dom.js";
import { barChart, destroyChart } from "./charts.js";
import { fmtDate, fmtMonth, fmtNum, fmtPct, parseNum, csvNum } from "./format.js";
import { href } from "./router.js";
import { readBudget, changeBudget, BUDGET_KEY } from "./budget-store.js";
import { store as portfolios, STORE_KEY as PORTFOLIO_KEY } from "./portfolio-store.js";
import { KINDS, MAX_CENTS, addMonths, categoryBreakdown, categoryKey, emptyPlan, expenseGroup, freedomLevel,
  isExpense, lastDay, localDate, netAssets, normalizeEntry, report, sampleBudget, scheduledRows, validCents, validDate, validMonth } from "../lib/budget.js";
import { decodeStatement, findNewRows, previewStatement } from "../lib/budget-statement.js";

export const STATIC = true;
const INITIAL_MONTH = "1900-01";
const TYPES = { ...KINDS, portfolio: "В портфель" };
const CATEGORY_SUGGESTIONS = {
  income: ["Зарплата", "Подработка", "Проценты", "Прочее"],
  daily: ["Продукты", "Транспорт", "Кафе", "Здоровье", "Связь", "Прочее"],
  large: ["Жильё", "Техника", "Обучение", "Отпуск", "Прочее"],
  transfer: ["Между своими счетами"],
};
const FREEDOM_URL = "https://vc.ru/money/590299-kak-ya-vyvel-matematicheskii-sposob-opredelit-stepen-vashei-finansovoi-svobody";
let month = "";
let ownMonth = "";
let example = null;
let view = "overview";
let flash = "";

const visible = () => !$("#panel-budget")?.hidden;
const money = (cents) => `${fmtNum(cents / 100, cents % 100 ? 2 : 0)} ₽`;
const monthName = (value) => new Date(`${value}-15T12:00:00`).toLocaleDateString("ru-RU", { month: "long", year: "numeric" });
const btn = (label, onclick, attrs = {}) => h("button", { type: "button", class: "btn btn-sm", onclick, ...attrs }, label);
const field = (label, control) => h("div", { class: "field" }, h("label", { for: control.id }, label), control);
const option = (value, label, selected) => h("option", { value, selected: value === selected }, label);
const moneyInput = (id, value = null) => h("input", { id, type: "text", inputmode: "decimal", value: value == null ? "" : csvNum(value / 100, 2), placeholder: "0" });
const textInput = (id, value = "", maxlength = 64) => h("input", { id, type: "text", value, maxlength });
const newId = () => {
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((n) => n.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

function cents(input, { allowBlank = false, min = 0 } = {}) {
  if (allowBlank && !input.value.trim()) return 0;
  const amount = parseNum(input.value);
  const n = Math.round(amount * 100);
  if (!validCents(n, min) || Math.abs(n / 100 - amount) > 1e-8) {
    throw new Error("Укажите допустимую сумму с точностью до двух знаков после запятой.");
  }
  return n;
}

function actualDate(value) {
  if (!validDate(value) || value < `${INITIAL_MONTH}-01` || value > localDate()) {
    throw new Error("Выберите прошедшую дату или сегодня.");
  }
  return value;
}

function budgetTable(headers, rows, label) {
  const table = h("table", { "aria-label": label },
    h("thead", {}, h("tr", {}, headers.map((cell) => h("th", { scope: "col" }, cell)))),
    h("tbody", {}, rows.map((row) => h("tr", {}, row.map((cell) => h("td", {}, cell))))));
  const wrap = tableWrap(table);
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-label", label);
  return wrap;
}

const card = (title, ...children) => h("section", { class: "card budget-card" }, h("h3", { class: "card-title" }, title), ...children);

function showMessage(message, focus) {
  flash = message;
  draw(focus);
}

function dialog(title, fields, submit, { label = "Сохранить", extra = null } = {}) {
  const original = document.activeElement;
  const err = h("div", { role: "alert", class: "budget-error" });
  const modal = h("dialog", { class: "budget-dialog card", "aria-labelledby": "budget-dialog-title" });
  const cancel = btn("Отмена", () => modal.close());
  const form = h("form", { onsubmit: (e) => {
    e.preventDefault();
    try {
      submit();
      modal.close();
    } catch (error) { err.textContent = error.message; }
  } }, h("h3", { id: "budget-dialog-title" }, title), fields, err,
  h("div", { class: "toolbar" }, h("button", { type: "submit", class: "btn btn-primary" }, label), cancel, extra));
  modal.append(form);
  modal.addEventListener("close", () => { modal.remove(); if (original?.isConnected) original.focus(); });
  $("#budget-root").append(modal);
  modal.showModal();
  return modal;
}

const initialDate = () => month === localDate().slice(0, 7) ? localDate() : lastDay(month);

function entryDialog(entry = null, kind = "daily", seed = null) {
  const today = localDate();
  const type = h("select", { id: "budget-entry-kind" }, Object.entries(KINDS).map(([v, label]) => option(v, label, entry?.kind ?? kind)));
  const date = h("input", { id: "budget-entry-date", type: "date", min: `${INITIAL_MONTH}-01`, max: today,
    value: entry?.date ?? seed?.date ?? initialDate(), required: true });
  const category = textInput("budget-entry-category", entry?.category ?? seed?.category);
  category.setAttribute("list", "budget-categories");
  category.required = true;
  const suggestions = h("datalist", { id: "budget-categories" });
  const amount = moneyInput("budget-entry-amount", entry?.amount ?? seed?.amount);
  amount.required = true;
  const note = textInput("budget-entry-note", entry?.note ?? seed?.note, 240);
  const account = textInput("budget-entry-account", entry?.account || seed?.account || "Основной счёт");
  account.setAttribute("list", "budget-accounts");
  const accounts = h("datalist", { id: "budget-accounts" }, [...new Set(readBudget().data.entries.map((r) => r.account))]
    .map((value) => h("option", { value })));
  const tags = textInput("budget-entry-tags", entry?.tags, 120);
  const fillCategories = () => {
    const values = [...CATEGORY_SUGGESTIONS[type.value],
      ...categoryBreakdown(readBudget().data.entries.filter((r) => r.kind === type.value)).map((r) => r.category)];
    put(suggestions, [...new Map(values.map((value) => [categoryKey(value), value])).values()].map((value) => h("option", { value })));
  };
  fillCategories();
  type.addEventListener("change", fillCategories);
  const hint = h("p", { class: "hint" });
  const updateHint = () => { hint.textContent = type.value === "transfer" ? "Запись между своими счетами учитывается в журнале. Итоги доходов и расходов от неё не меняются." : ""; };
  type.addEventListener("change", updateHint);
  updateHint();
  dialog(entry ? "Изменить операцию" : "Добавить операцию",
    [h("div", { class: "budget-fields" }, field("Вид операции", type), field("Дата", date),
      field("Категория", category), field("Сумма, ₽", amount), field("Счёт", account), field("Метки через запятую", tags)),
      suggestions, accounts, field("Комментарий", note), hint],
    () => {
      const row = normalizeEntry({
        ...entry, occurrence: entry?.occurrence ?? seed?.occurrence, id: entry?.id ?? newId(), kind: type.value, date: actualDate(date.value),
        category: category.value, amount: cents(amount, { min: 1 }), note: note.value, account: account.value, tags: tags.value,
      });
      if (!isExpense(row)) delete row.occurrence;
      changeBudget((draft) => {
        const index = draft.entries.findIndex((r) => r.id === row.id);
        if (entry && index < 0) throw new Error("Операция уже удалена.");
        if (row.occurrence && draft.entries.some((r) => r.occurrence === row.occurrence && r.id !== row.id)) {
          throw new Error("Этот платёж уже записан за выбранный месяц.");
        }
        const deposit = portfolios.budgetDeposits().find((d) => d.incomeId === row.id);
        if (deposit && (row.kind !== "income" || row.amount < deposit.amount || row.date > deposit.date)) {
          throw new Error("Сначала исправьте связанное пополнение портфеля.");
        }
        if (index < 0) draft.entries.push(row);
        else draft.entries[index] = row;
      });
      month = row.date.slice(0, 7);
      view = "operations";
      showMessage(entry ? "Операция изменена." : "Операция добавлена.", "#budget-view-operations");
    });
}

function removeEntry(row) {
  try {
    if (portfolios.budgetDeposits().some((d) => d.incomeId === row.id)) {
      throw new Error("Перед удалением дохода отмените связанное пополнение через кнопку «В портфель».");
    }
    if (!window.confirm(`Удалить операцию «${row.category}» на ${money(row.amount)}?`)) return;
    changeBudget((data) => { data.entries = data.entries.filter((r) => r.id !== row.id); });
    showMessage("Операция удалена.", "#budget-view-operations");
  } catch (error) {
    showMessage(error.message, "#budget-feedback");
  }
}

function depositDialog(entry, previous) {
  const available = portfolios.portfolios();
  if (!available.length) {
    const err = h("p", { class: "hint" }, "Создайте портфель, чтобы записать пополнение из этого дохода.");
    const link = h("a", { class: "btn btn-primary", href: href("/my") }, "Открыть «Мой портфель»");
    dialog("Перевод в портфель", [err, link], () => {}, { label: "Закрыть" });
    return;
  }
  const portfolio = h("select", { id: "budget-deposit-portfolio" }, available.map((p) => option(p.id, p.name, previous?.portfolioId)));
  const amount = moneyInput("budget-deposit-amount", previous?.amount);
  amount.required = true;
  const date = h("input", { id: "budget-deposit-date", type: "date", min: entry.date, max: localDate(), value: previous?.date ?? entry.date, required: true });
  const record = (deposit) => {
    const current = readBudget();
    const income = current.data.entries.find((r) => r.id === entry.id);
    if (!current.available || current.unreadable || !income) throw new Error("Сохранённый доход недоступен.");
    portfolios.setBudgetDeposit(income, deposit);
    showMessage(deposit ? "Пополнение записано в портфель и списано из остатка бюджета." : "Пополнение удалено из портфеля и бюджета.",
      "#budget-view-operations");
  };
  const cancelDeposit = previous && btn("Удалить пополнение", (event) => {
    if (!window.confirm("Удалить связанное пополнение из журнала портфеля?")) return;
    try {
      record(null);
      event.target.closest("dialog")?.close();
    } catch (error) {
      event.target.closest("form").querySelector("[role=alert]").textContent = error.message;
    }
  });
  dialog("Перевод в портфель", [h("p", { class: "hint" }, `Доход — ${money(entry.amount)}. Здесь записывается уже выполненное пополнение портфеля.`),
    h("div", { class: "budget-fields" }, field("Портфель", portfolio), field("Сумма пополнения, ₽", amount), field("Дата пополнения", date))],
  () => record({ portfolioId: Number(portfolio.value), amount: cents(amount, { min: 1 }), date: actualDate(date.value) }),
  { extra: cancelDeposit });
}

function limitDialog(old = null, category = "") {
  const input = textInput("budget-limit-category", old?.category ?? category);
  input.required = true;
  const amount = moneyInput("budget-limit-amount", old?.amount);
  amount.required = true;
  const group = h("select", { id: "budget-limit-group" }, [
    option("needs", "Обязательные расходы"), option("wants", "Желания"),
  ]);
  group.value = old?.group ?? expenseGroup(input.value);
  if (!old) input.addEventListener("input", () => { group.value = expenseGroup(input.value); });
  dialog(old ? "Изменить лимит" : "Лимит по категории", h("div", { class: "budget-fields" },
    field("Категория расходов", input), field("Лимит на месяц, ₽", amount), field("Группа 50/30/20", group)), () => {
    const category = input.value.trim().replace(/\s+/g, " ");
    if (!category) throw new Error("Введите категорию.");
    changeBudget((data) => {
      const saved = data.plans[month] ??= emptyPlan();
      const key = categoryKey(category);
      const oldKey = old && categoryKey(old.category);
      const existing = saved.limits.findIndex((limit) => categoryKey(limit.category) === (oldKey ?? key));
      if (old && existing < 0) throw new Error("Лимит уже удалён.");
      if ((!old && existing >= 0) || saved.limits.some((limit, index) => index !== existing && categoryKey(limit.category) === key)) {
        throw new Error("Для этой категории уже существует лимит.");
      }
      const limit = { category, amount: cents(amount, { min: 1 }), group: group.value };
      if (existing < 0) saved.limits.push(limit);
      else saved.limits[existing] = limit;
    });
    showMessage("Лимит сохранён.", "#budget-view-plan");
  }, { extra: old && btn("Удалить лимит", (event) => {
    try {
      changeBudget((data) => {
        const saved = data.plans[month];
        if (saved) saved.limits = saved.limits.filter((row) => categoryKey(row.category) !== categoryKey(old.category));
      });
      showMessage("Лимит удалён.", "#budget-view-plan");
      event.target.closest("dialog")?.close();
    } catch (error) { event.target.closest("form").querySelector("[role=alert]").textContent = error.message; }
  }) });
}

function settingsDialog(data, plan) {
  const daily = moneyInput("budget-daily-limit", plan.dailyLimit || null);
  const opening = moneyInput("budget-opening", data.opening || null);
  dialog("Параметры бюджета", [
    h("div", { class: "budget-fields" }, field("Лимит повседневных расходов в день, ₽", daily), field("Начальный остаток журнала, ₽", opening)),
    h("p", { class: "hint" }, "Дневной лимит действует для выбранного месяца. Начальный остаток учитывается один раз, до первой операции журнала."),
  ], () => {
    changeBudget((draft) => {
      const saved = draft.plans[month] ??= emptyPlan();
      saved.dailyLimit = cents(daily, { allowBlank: true });
      draft.opening = cents(opening, { allowBlank: true, min: -MAX_CENTS });
    });
    showMessage("Параметры сохранены.", "#budget-view-plan");
  });
}

function snapshotDialog(snapshot) {
  const date = h("input", { id: "budget-snapshot-date", type: "date", min: `${INITIAL_MONTH}-01`, max: localDate(),
    value: snapshot?.date ?? initialDate(), required: true });
  const labels = { cash: "Наличные, ₽", accounts: "Остатки на счетах, ₽", receivable: "Вам должны, ₽",
    payable: "Вы должны, ₽", portfolio: "Стоимость портфеля на эту дату, ₽", otherAssets: "Другие активы, ₽",
    imputedRent: "Рыночная аренда своего жилья в месяц, ₽" };
  const inputs = Object.fromEntries(Object.keys(labels).map((key) => [key, moneyInput(`budget-snapshot-${key}`, snapshot?.[key])]));
  dialog(snapshot ? "Изменить отчёт о средствах" : "Отчёт о средствах",
    [h("div", { class: "budget-fields" }, field("Дата отчёта", date), Object.entries(labels).map(([key, label]) => field(label, inputs[key]))),
      h("p", { class: "hint" }, "Впишите остатки на выбранную дату. Стоимость портфеля учитывайте один раз. Если живёте в собственном жилье, можете оценить аренду аналога для КФС. Она не станет расходом журнала.")],
    () => {
      const day = actualDate(date.value);
      const row = { date: day, ...Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, cents(input, { allowBlank: true })])) };
      changeBudget((draft) => {
        if (day !== snapshot?.date && draft.snapshots.some((s) => s.date === day)) throw new Error("Отчёт за эту дату уже внесён.");
        draft.snapshots = draft.snapshots.filter((s) => s.date !== snapshot?.date);
        draft.snapshots.push(row);
      });
      if (day > lastDay(month)) month = day.slice(0, 7);
      showMessage("Отчёт о средствах сохранён.", "#budget-coefficient");
    });
}

function allocationDialog(plan) {
  const names = ["Обязательные расходы", "Желания", "В портфель / будущее"];
  const ratios = plan.ratios ?? [50, 30, 20];
  const inputs = names.map((_, i) => h("input", { id: `budget-share-${i}`, type: "number", min: 0, max: 100, step: 1, value: ratios[i], required: true }));
  const base = moneyInput("budget-planned-income", plan.plannedIncome || null);
  const preset = h("select", { id: "budget-share-preset" },
    [["", "Свои доли"], ["50,30,20", "50/30/20"], ["60,20,20", "60/20/20"],
      ["70,20,10", "70/20/10"], ["80,0,20", "80/20"]].map(([value, name]) => option(value, name, ratios.join(","))));
  preset.addEventListener("change", () => { if (preset.value) preset.value.split(",").forEach((value, i) => { inputs[i].value = value; }); });
  inputs.forEach((input) => input.addEventListener("input", () => { preset.value = ""; }));
  dialog("Распределение дохода", [field("Пропорция", preset),
    h("div", { class: "budget-fields" }, names.map((name, i) => field(`${name}, %`, inputs[i]))),
    field("Плановый чистый доход, ₽", base),
    h("p", { class: "hint" }, "При пустом плане используется фактический чистый доход месяца.")],
  () => {
    changeBudget((draft) => Object.assign(draft.plans[month] ??= emptyPlan(), {
      ratios: inputs.map((input) => input.valueAsNumber), plannedIncome: cents(base, { allowBlank: true }),
    }));
    showMessage("Пропорции сохранены.", "#budget-view-plan");
  });
}

function fillFromHistory() {
  const from = `${addMonths(month, -3)}-01`;
  const end = `${month}-01`;
  try {
    let count = 0;
    changeBudget((draft) => {
      const entries = draft.entries.filter((row) => row.date >= from && row.date < end && isExpense(row));
      const months = new Set(entries.map((r) => r.date.slice(0, 7))).size;
      if (!months) throw new Error("Сначала внесите расходы за предыдущие месяцы.");
      const plan = draft.plans[month] ??= emptyPlan();
      const names = new Set(plan.limits.map((r) => categoryKey(r.category)));
      const additions = categoryBreakdown(entries).filter((row) => !names.has(row.key)).map((row) => ({
        category: row.category, amount: Math.round(row.amount / months), group: expenseGroup(row.category),
      })).filter((row) => row.amount);
      count = additions.length;
      plan.limits.push(...additions);
    });
    showMessage(count ? `Добавлены лимиты по средним тратам за прошлые месяцы (${count}).` : "У всех найденных категорий уже есть лимиты.",
      "#budget-view-plan");
  } catch (error) { showMessage(error.message, "#budget-feedback"); }
}

function ruleDialog() {
  const phrase = textInput("budget-rule-phrase");
  phrase.required = true;
  const category = textInput("budget-rule-category");
  category.required = true;
  const rules = readBudget().data.rules;
  const list = h("ul", { class: "budget-rules" }, rules.map((rule) => h("li", {},
    h("span", {}, `«${rule.match}» → ${rule.category}`),
    btn("Удалить", (event) => {
      try {
        changeBudget((data) => { data.rules = data.rules.filter((r) => r.match !== rule.match || r.category !== rule.category); });
        event.target.closest("dialog").close();
        showMessage("Правило удалено.", "#budget-view-operations");
      } catch (error) { event.target.closest("form").querySelector("[role=alert]").textContent = error.message; }
    }, { "aria-label": `Удалить правило «${rule.match}»` }))));
  const apply = h("input", { type: "checkbox", id: "budget-rule-retro" });
  dialog("Правила категоризации", [list, h("div", { class: "budget-fields" },
    field("Часть описания", phrase), field("Категория", category)),
    h("label", { class: "budget-check" }, apply, "Применить к ранее внесённым расходам")],
  () => {
    const match = phrase.value.trim();
    const label = category.value.trim();
    if (!match || !label) throw new Error("Заполните описание и категорию.");
    changeBudget((data) => {
      data.rules = [{ match, category: label }, ...data.rules.filter((r) => categoryKey(r.match) !== categoryKey(match))];
      if (apply.checked) {
        for (const row of data.entries) {
          if (isExpense(row) && categoryKey(row.note).includes(categoryKey(match))) row.category = label;
        }
      }
    });
    showMessage("Правило сохранено.", "#budget-view-operations");
  });
}

function checkWorkbook(bytes) {
  const zip = new DataView(bytes);
  if (zip.byteLength < 22 || zip.getUint32(0, true) !== 0x04034b50) throw new Error("Файл не похож на XLSX.");
  for (let i = zip.byteLength - 22; i >= Math.max(0, zip.byteLength - 65_557); i--) {
    if (zip.getUint32(i, true) !== 0x06054b50 || i + 22 + zip.getUint16(i + 20, true) !== zip.byteLength) continue;
    const count = zip.getUint16(i + 10, true);
    let at = zip.getUint32(i + 16, true);
    let total = 0;
    for (let j = 0; j < count && count < 1024; j++) {
      if (at + 46 > i || zip.getUint32(at, true) !== 0x02014b50) break;
      total += zip.getUint32(at + 24, true);
      at += 46 + zip.getUint16(at + 28, true) + zip.getUint16(at + 30, true) + zip.getUint16(at + 32, true);
      if (total > 32_000_000) throw new Error("Лист слишком большой. Разделите выписку на несколько файлов.");
      if (j === count - 1 && at === i) return;
    }
    break;
  }
  throw new Error("Не удалось прочитать структуру XLSX.");
}

async function statementSource(file) {
  if (file.size > 5_000_000) throw new Error("Файл должен быть меньше 5 МБ.");
  const bytes = await file.arrayBuffer();
  if (/\.xlsx$/i.test(file.name)) {
    checkWorkbook(bytes);
    await import("../vendor/read-excel-file.min.js");
    const sheets = await globalThis.readXlsxFile(bytes);
    return sheets[0]?.data ?? [];
  }
  if (!/\.(csv|tsv)$/i.test(file.name)) throw new Error("Выберите выписку в CSV, TSV или XLSX.");
  return decodeStatement(bytes);
}

function statementDialog() {
  const file = h("input", { id: "budget-statement-file", type: "file", accept: ".csv,.tsv,.xlsx" });
  const account = textInput("budget-statement-account", "Основной счёт");
  const transfers = h("input", { type: "checkbox", id: "budget-statement-transfers", checked: true });
  const include = h("input", { type: "checkbox", id: "budget-statement-similar" });
  const summary = h("div", { class: "budget-import-preview", "aria-live": "polite" });
  const analysis = btn("Предпросмотр", scan, { id: "budget-preview-button" });
  let parsed = null;
  let candidates = [];
  let visibleRows = 30;
  let mark = null;
  const update = () => {
    if (!parsed) return;
    const rows = parsed.entries.filter((row) => !transfers.checked || row.kind !== "transfer");
    candidates = findNewRows(rows, readBudget().data.entries, { matchManual: !include.checked });
    const dates = candidates.map((row) => row.date).sort();
    const items = candidates.slice(0, visibleRows).map((row) => [
      fmtDate(row.date), TYPES[row.kind], row.category, row.account, money(row.amount), row.note,
    ]);
    const inflow = candidates.filter((row) => row.kind === "income").reduce((n, row) => n + row.amount, 0);
    const outflow = candidates.filter(isExpense).reduce((n, row) => n + row.amount, 0);
    mark = { skipTransfers: transfers.checked, allowSimilar: include.checked };
    put(summary, h("p", {}, candidates.length ? `${dates[0]} — ${dates.at(-1)}. Доходы ${money(inflow)}, расходы ${money(outflow)}.` : "Нет новых рублёвых операций."),
      h("p", { class: "hint" }, `Пропущено дублей — ${rows.length - candidates.length}, внутренних переводов — ${parsed.entries.length - rows.length}, отклонённых — ${parsed.rejected}, в другой валюте — ${parsed.foreign}.`),
      parsed.problems.length ? h("details", {}, h("summary", {}, `Строки с ошибками (${parsed.problems.length})`),
        h("ul", {}, parsed.problems.slice(0, 25).map((item) => h("li", {}, item)))) : null,
      items.length ? budgetTable(["Дата", "Тип", "Категория", "Счёт", "Сумма", "Описание"], items, "Предпросмотр выписки") : null,
      items.length < candidates.length ? btn("Показать ещё строки", () => { visibleRows += 30; update(); }) : null);
    const submit = $("#budget-statement-submit");
    submit.disabled = !candidates.length;
    submit.textContent = candidates.length ? `Добавить операции (${candidates.length})` : "Добавить операции";
  };
  function reset() {
    parsed = null;
    candidates = [];
    mark = null;
    put(summary);
    $("#budget-statement-submit").disabled = true;
  }
  async function scan() {
    reset();
    const chosen = file.files?.[0];
    if (!chosen) { put(summary, notice("warn", "Выберите файл выписки.")); return; }
    analysis.disabled = true;
    put(summary, h("p", {}, "Читаю выписку…"));
    try {
      const name = account.value.trim();
      const source = await statementSource(chosen);
      if (!summary.isConnected || chosen !== file.files?.[0] || name !== account.value.trim()) return;
      parsed = previewStatement(source, { account: name, today: localDate(), rules: readBudget().data.rules });
      visibleRows = 30;
      update();
    } catch (error) {
      put(summary, notice("warn", error.message));
    } finally { analysis.disabled = false; }
  }
  const modal = dialog("Загрузить выписку", [
    h("p", { class: "hint" }, "CSV, TSV или XLSX. Подойдут заголовки «Дата», «Сумма» и «Описание». В XLSX читается первый лист. Файл обрабатывается в браузере."),
    h("div", { class: "budget-fields" }, field("Файл выписки", file), field("Счёт, если он не указан в выписке", account)),
    h("label", { class: "budget-check" }, transfers, "Пропускать переводы между своими счетами и снятие наличных"),
    h("label", { class: "budget-check" }, include, "Включать строки, похожие на операции, введённые вручную"),
    analysis, summary,
  ], () => {
    if (!parsed || !mark || !candidates.length) throw new Error("Сначала проверьте предпросмотр.");
    let added = [];
    changeBudget((data) => {
      const rows = parsed.entries.filter((row) => !mark.skipTransfers || row.kind !== "transfer");
      added = findNewRows(rows, data.entries, { matchManual: !mark.allowSimilar }).map((row) => ({ ...row, id: newId() }));
      if (!added.length) throw new Error("Этот файл уже добавлен.");
      data.entries.push(...added);
      data.lastImport = added.map((row) => row.id);
    });
    month = added.reduce((last, row) => row.date > last ? row.date : last, "").slice(0, 7);
    view = "operations";
    showMessage(`Операций добавлено: ${added.length}.`, "#budget-view-operations");
  }, { label: "Добавить операции" });
  const submit = modal.querySelector("button[type=submit]");
  submit.id = "budget-statement-submit";
  submit.disabled = true;
  file.addEventListener("change", reset);
  account.addEventListener("input", reset);
  transfers.addEventListener("change", update);
  include.addEventListener("change", update);
}

function undoImport(lastImport) {
  if (!window.confirm("Удалить операции последней загрузки выписки? Остальные записи останутся в журнале.")) return;
  try {
    changeBudget((draft) => {
      if (JSON.stringify(draft.lastImport) !== JSON.stringify(lastImport)) throw new Error("В другой вкладке появилась новая загрузка. Обновите журнал.");
      const ids = new Set(draft.lastImport);
      if (portfolios.budgetDeposits().some((row) => ids.has(row.incomeId))) {
        throw new Error("Сначала отмените пополнения портфеля, связанные с доходами этой выписки.");
      }
      draft.entries = draft.entries.filter((row) => !ids.has(row.id));
      draft.lastImport = [];
    });
    showMessage("Последняя загрузка отменена.", "#budget-view-operations");
  } catch (error) { showMessage(error.message, "#budget-feedback"); }
}

function scheduleDialog(old = null) {
  const category = textInput("budget-schedule-category", old?.category);
  category.required = true;
  const account = textInput("budget-schedule-account", old?.account || "Основной счёт");
  const amount = moneyInput("budget-schedule-amount", old?.amount);
  amount.required = true;
  const day = h("input", { id: "budget-schedule-day", type: "number", min: 1, max: 31, step: 1, value: old?.day ?? 1, required: true });
  const from = h("input", { id: "budget-schedule-from", type: "month", value: old?.from ?? month, min: INITIAL_MONTH, required: true });
  const note = textInput("budget-schedule-note", old?.note, 240);
  dialog(old ? "Изменить регулярный платёж" : "Регулярный платёж", [
    h("div", { class: "budget-fields" }, field("Категория", category), field("Сумма, ₽", amount),
      field("День месяца", day), field("Начиная с месяца", from), field("Счёт", account)), field("Описание", note),
    h("p", { class: "hint" }, "Если в месяце меньше дней, платёж будет запланирован на последний день."),
  ], () => {
    changeBudget((data) => {
      const index = data.schedules.findIndex((r) => r.id === old?.id);
      if (old && index < 0) throw new Error("Платёж уже удалён.");
      const row = { id: old?.id ?? newId(), category: category.value, amount: cents(amount, { min: 1 }),
        day: day.valueAsNumber, from: from.value, account: account.value, note: note.value };
      if (old) data.schedules[index] = row;
      else data.schedules.push(row);
    });
    showMessage("Регулярный платёж сохранён.", "#budget-view-plan");
  });
}

function picker(today) {
  const max = today.slice(0, 7);
  const input = h("input", { id: "budget-month", type: "month", value: month, min: INITIAL_MONTH, max });
  const pick = (date, id) => {
    if (!validMonth(date) || date > max || date < INITIAL_MONTH) { input.value = month; return; }
    month = date;
    draw(id);
  };
  input.addEventListener("change", () => pick(input.value, "#budget-month"));
  return h("div", { class: "budget-picker" },
    btn("‹", () => pick(addMonths(month, -1), "#budget-prev"), { id: "budget-prev", "aria-label": "Предыдущий месяц", disabled: month <= INITIAL_MONTH }),
    field("Месяц", input),
    btn("›", () => pick(addMonths(month, 1), "#budget-next"), { id: "budget-next", "aria-label": "Следующий месяц", disabled: month >= max }));
}

const metric = (label, amount, description, tone) => h("div", { class: `budget-metric ${tone ?? ""}` },
  h("dt", {}, label), h("dd", {}, amount), description ? h("dd", { class: "budget-metric-note" }, description) : null);

function summary({ sum }) {
  return h("dl", { class: "budget-summary", "aria-label": "Итоги месяца" },
    metric("Чистые доходы", money(sum.income), sum.transfer ? `Внутренние переводы — ${money(sum.transfer)}` : null, "budget-income"),
    metric("Расходы", money(sum.expenses), `Повседневные ${money(sum.daily)} · крупные ${money(sum.large)}`, "budget-expense"),
    metric("Переведено в портфель", money(sum.portfolio), h("a", { href: href("/my") }, "Мой портфель")),
    metric("Остаток к концу периода", money(sum.closing), `За месяц ${money(sum.available)} · на начало ${money(sum.opening)}`, sum.closing < 0 ? "budget-negative" : "budget-balance"));
}

function freedomCard(result, editable) {
  const { snapshot, freedom, yearExpenses, monthsWithExpenses, rentalAdjustment, end, first } = result;
  const level = freedom == null ? "" : freedomLevel(freedom);
  const message = !snapshot ? "Добавьте отчёт о средствах на выбранную дату." :
    !yearExpenses ? "В журнале за период нет фактических расходов." :
    monthsWithExpenses < 12 ? `Предварительно. Расходы есть за ${monthsWithExpenses} из 12 месяцев.` : "За последние 12 календарных месяцев, включая выбранный.";
  return h("section", { class: "card budget-card budget-coefficient", id: "budget-coefficient", tabindex: "-1" },
    h("h3", { class: "card-title" }, "Коэффициент финансовой свободы"),
    h("p", { class: "budget-quotient" }, freedom == null || !yearExpenses ? "—" : fmtNum(freedom, 2), level && yearExpenses ? h("span", {}, level) : null),
    h("p", { class: "hint" }, message),
    h("dl", { class: "budget-pairs" },
      h("div", {}, h("dt", {}, snapshot ? `Чистые активы на ${fmtDate(snapshot.date)}` : "Чистые активы"), h("dd", {}, snapshot ? money(netAssets(snapshot)) : "—")),
      h("div", {}, h("dt", {}, `Расходы ${fmtMonth(first)} — ${fmtDate(end)}`), h("dd", {}, money(yearExpenses))),
      rentalAdjustment ? h("div", {}, h("dt", {}, "Поправка на своё жильё за год"), h("dd", {}, money(rentalAdjustment))) : null),
    h("p", { class: "hint" }, "Чистые активы ÷ годовые расходы с учётом поправки на аренду, если она указана. Значение показывает, сколько годовых расходов покрывает капитал."),
    h("div", { class: "toolbar" }, editable ? btn("Отчёт о средствах", () => snapshotDialog(null)) : null,
      editable && snapshot ? btn("Изменить отчёт", () => snapshotDialog(snapshot)) : null,
      h("a", { href: FREEDOM_URL, target: "_blank", rel: "noopener noreferrer" }, "Методика КФС")));
}

function overview(data, result, editable, plots) {
  const { entries, average, days, latestDaily, plan, rows, sum } = result;
  const distribution = categoryBreakdown(entries.filter(isExpense));
  const inflows = categoryBreakdown(entries.filter((row) => row.kind === "income"));
  const progress = (group, total) => group.length ? h("ul", { class: "budget-category-bars" },
    group.map(({ category, amount }) => h("li", {},
      h("div", {}, h("span", {}, category), h("strong", {}, money(amount)), h("small", {}, fmtPct(amount / total, 0))),
      h("progress", { value: amount, max: total, "aria-label": `Доля категории «${category}»` })))) : h("p", { class: "muted" }, "За этот месяц записей нет.");
  const history = rows.filter((row) => row.income || row.expenses || row.portfolio || row.transfer);
  const chart = h("canvas", { role: "img", "aria-label": "Доходы, расходы и переводы в портфель по месяцам" });
  if (history.length) plots.push(() => {
    const labels = rows.map((row) => fmtMonth(row.month));
    const series = [
      { name: "Доходы", values: rows.map((row) => row.income / 100), color: "#427194" },
      { name: "Расходы", values: rows.map((row) => row.expenses / 100), color: "#ba6f60" },
      { name: "В портфель", values: rows.map((row) => row.portfolio / 100), color: "#6d8980" },
    ];
    barChart(chart, { labels, series, yTitle: "₽" });
  });
  const last = rows.at(-2);
  const delta = last.expenses ? (sum.expenses - last.expenses) / last.expenses : null;
  const partialCompare = result.end !== lastDay(month);
  const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  const weekdayAmounts = Array.from({ length: 7 }, () => 0);
  for (const row of entries.filter((row) => row.kind === "daily")) {
    weekdayAmounts[(new Date(row.date).getUTCDay() + 6) % 7] += row.amount;
  }
  const dailyChart = h("canvas", { role: "img", "aria-label": "Повседневные расходы по дням недели" });
  if (sum.daily) plots.push(() => barChart(dailyChart, {
    labels: weekdays, values: weekdayAmounts.map((n) => n / 100), name: "Повседневные расходы", yTitle: "₽",
  }));
  const largest = entries.filter(isExpense).sort((a, b) => b.amount - a.amount).slice(0, 5);
  return [
    h("div", { class: "budget-overview-grid" },
      card("Доходы и расходы по месяцам", history.length
        ? h("div", { class: "budget-chart" }, chart)
        : h("div", { class: "budget-empty" }, h("p", {}, "Пока нет операций за последние 12 месяцев."),
          editable ? btn("Добавить доход", () => entryDialog(null, "income")) : null),
      h("dl", { class: "budget-pace" },
        metric("В среднем в день", average == null ? "—" : money(Math.round(average)), latestDaily ? `Повседневные расходы · ${days} дн.` : null),
        metric("Дневной лимит", plan.dailyLimit ? money(plan.dailyLimit) : "—",
          plan.dailyLimit && average != null ? (average > plan.dailyLimit ? "Темп выше лимита" : "Темп в рамках лимита") : null,
          plan.dailyLimit && average > plan.dailyLimit ? "budget-negative" : "")),
      latestDaily ? h("p", { class: "hint" }, `Последний повседневный расход — ${fmtDate(latestDaily)}.`) : null),
      freedomCard(result, editable)),
    h("div", { class: "budget-columns" },
      card("Расходы по категориям", progress(distribution, sum.expenses),
        distribution.length ? h("p", { class: "hint" }, `Крупнейшая категория — ${distribution[0].category}.`) : null),
      card("Доходы по категориям", progress(inflows, sum.income))),
    sum.expenses ? h("div", { class: "budget-columns" },
      sum.daily ? card("Повседневные расходы по дням недели", h("div", { class: "budget-chart" }, dailyChart)) : null,
      card("Крупнейшие траты месяца", budgetTable(["Дата", "Категория", "Сумма"],
        largest.map((row) => [fmtDate(row.date), row.category, money(row.amount)]), "Крупнейшие траты месяца"))) : null,
    card("Отчёт по месяцам",
      delta != null ? h("p", { class: "hint" }, `Расходы к предыдущему месяцу: ${delta > 0 ? "+" : ""}${fmtPct(delta)}.${partialCompare ? " Выбранный месяц ещё не завершён." : ""}`) : null,
    history.length ? budgetTable(["Месяц", "Повседневные", "Крупные", "Доходы", "Трансферты", "Сальдо", "В портфель", "Остаток"],
        rows.slice().reverse().map((row) => [fmtMonth(row.month), money(row.daily), money(row.large), money(row.income),
          money(row.transfer), money(row.balance), money(row.portfolio), money(row.closing)]), "Доходы, расходы и остатки по месяцам") :
        h("p", { class: "muted" }, "Месячный отчёт появится после добавления операций.")),
    data.snapshots.length ? h("details", { class: "card budget-card" }, h("summary", {}, "История отчётов о средствах"),
      budgetTable(["Дата", "Наличные", "Счета", "Дебиторская", "Кредиторская", "Портфель", "Другие активы", "Чистые активы", "Действия"],
        data.snapshots.slice().sort((a, b) => b.date.localeCompare(a.date)).map((row) => [
          fmtDate(row.date), money(row.cash), money(row.accounts), money(row.receivable), money(row.payable), money(row.portfolio),
          money(row.otherAssets ?? 0), money(netAssets(row)), editable ? h("div", { class: "budget-row-actions" },
            btn("Изменить", () => snapshotDialog(row)),
            btn("Удалить", () => {
              if (!window.confirm(`Удалить отчёт от ${fmtDate(row.date)}?`)) return;
              try {
                changeBudget((draft) => { draft.snapshots = draft.snapshots.filter((s) => s.date !== row.date); });
                showMessage("Отчёт удалён.", "#budget-coefficient");
              } catch (error) { showMessage(error.message, "#budget-feedback"); }
            })) : "—",
        ]), "Отчёты о состоянии средств")) : null,
  ];
}

const exportRows = (rows, filename) => downloadCsv(filename, [
  ["Дата", "Вид операции", "Категория", "Сумма", "Счёт", "Описание", "Метки"],
  ...rows.map((row) => [row.date, row.kind, row.category, csvNum(row.amount / 100, 2),
    row.account, row.note, row.tags]),
]);

function journal(data, result, deposits, editable) {
  const byIncome = new Map(deposits.map((deposit) => [deposit.incomeId, deposit]));
  const rows = [...result.entries, ...result.deposits.map((deposit) => ({
    ...deposit, id: `portfolio-${deposit.incomeId}`, kind: "portfolio", category: "Пополнение портфеля",
    account: deposit.name, note: "Из поступившего дохода", tags: "",
  }))].sort((a, b) => b.date.localeCompare(a.date));
  const search = h("input", { id: "budget-search", type: "search", placeholder: "Описание, категория, метка" });
  const select = (id, list, caption) => h("select", { id }, option("", caption), list.map(([value, name]) => option(value, name)));
  const kinds = select("budget-filter-type", Object.entries(TYPES), "Все операции");
  const unique = (key) => [...new Set(rows.map((row) => row[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru")).map((s) => [s, s]);
  const categories = select("budget-filter-category", unique("category"), "Все категории");
  const accounts = select("budget-filter-account", unique("account"), "Все счета");
  const from = h("input", { id: "budget-filter-from", type: "date", min: `${month}-01`, max: result.end });
  const until = h("input", { id: "budget-filter-until", type: "date", min: `${month}-01`, max: result.end });
  const results = h("div", { id: "budget-operations-list" });
  const count = h("p", { class: "hint", role: "status" });
  let shown = 60;
  let filtered = rows;
  const refresh = () => {
    const query = categoryKey(search.value);
    filtered = rows.filter((row) => (!kinds.value || kinds.value === row.kind) &&
      (!categories.value || categories.value === row.category) && (!accounts.value || accounts.value === row.account) &&
      (!from.value || row.date >= from.value) && (!until.value || row.date <= until.value) &&
      (!query || categoryKey([row.category, row.note, row.tags, row.account].join(" ")).includes(query)));
    count.textContent = `Операций: ${filtered.length}`;
    put(results, filtered.length ? budgetTable(["Дата", "Операция", "Категория", "Счёт", "Сумма", "Описание", ...(editable ? ["Действия"] : [])],
      filtered.slice(0, shown).map((row) => {
        const previous = byIncome.get(row.id);
        const deposit = row.kind === "portfolio";
        const isIncome = row.kind === "income";
        const action = deposit ? h("a", { href: href("/my") }, "Мой портфель") : h("div", { class: "budget-row-actions" },
          btn("Изменить", () => entryDialog(row), { "aria-label": `Изменить «${row.category}»` }),
          isIncome ? btn(previous ? "В портфель ✓" : "В портфель", () => depositDialog(row, previous)) : null,
          btn("Удалить", () => removeEntry(row), { "aria-label": `Удалить «${row.category}»` }));
        return [fmtDate(row.date), h("span", { class: `budget-kind kind-${row.kind}` }, TYPES[row.kind]), row.category, row.account,
          h("strong", { class: `budget-amount kind-${row.kind}` }, `${isIncome ? "+" : isExpense(row) || deposit ? "−" : ""}${money(row.amount)}`),
          h("div", {}, row.note || "—", row.tags ? h("small", { class: "budget-tag" }, row.tags) : null), ...(editable ? [action] : [])];
      }), "Операции бюджета") : h("p", { class: "muted" }, rows.length ? "По фильтрам ничего не найдено." : "За этот месяц операций пока нет."),
    filtered.length > shown ? btn("Показать ещё", () => { shown += 60; refresh(); }) : null);
  };
  for (const control of [search, kinds, categories, accounts, from, until]) {
    control.addEventListener(control === search ? "input" : "change", () => { shown = 60; refresh(); });
  }
  refresh();
  return card("Журнал операций", h("div", { class: "budget-fields budget-filters" },
    field("Поиск по операциям", search), field("Вид операции", kinds), field("Категория", categories),
    field("Счёт", accounts), field("С даты", from), field("По дату", until)),
    h("div", { class: "toolbar budget-journal-toolbar" }, count,
      editable ? btn("Правила категоризации", () => ruleDialog()) : null,
      editable && data.lastImport.length ? btn("Отменить последнюю загрузку", () => undoImport(data.lastImport)) : null,
      btn("CSV по фильтрам", () => exportRows(filtered.filter((row) => row.kind !== "portfolio"), `finserv-budget-${month}.csv`)),
      editable ? btn("CSV за всё время", () => exportRows(data.entries, "finserv-budget.csv")) : null),
    h("p", { class: "hint" }, "CSV выгружает записи бюджета. Связанные пополнения сохраняются в экспорте «Моего портфеля»."),
    results);
}

function planView(data, result, editable) {
  const { plan, entries, sum } = result;
  const fact = categoryBreakdown(entries.filter(isExpense));
  const totalsByKey = new Map(fact.map(({ key, amount }) => [key, amount]));
  const groupByKey = new Map(plan.limits.map((limit) => [categoryKey(limit.category), limit.group ?? expenseGroup(limit.category)]));
  const planned = plan.limits.reduce((n, row) => n + row.amount, 0);
  const allocation = plan.ratios ?? [50, 30, 20];
  const base = plan.plannedIncome || sum.income;
  const needs = fact.filter((row) => (groupByKey.get(row.key) ?? expenseGroup(row.category)) === "needs").reduce((n, row) => n + row.amount, 0);
  const actual = [needs, sum.expenses - needs, sum.portfolio];
  const labels = ["Обязательные расходы", "Желания", "В портфель / будущее"];
  const spent = plan.limits.reduce((n, row) => n + (totalsByKey.get(categoryKey(row.category)) ?? 0), 0);
  const prev = addMonths(month, -1);
  const scheduled = scheduledRows(data, month);
  const pending = scheduled.filter((row) => !row.recorded).reduce((n, row) => n + row.amount, 0);
  const copy = () => {
    try {
      changeBudget((draft) => {
        if (draft.plans[month]) throw new Error("На этот месяц уже задан план.");
        if (!draft.plans[prev]) throw new Error("План предыдущего месяца не найден.");
        draft.plans[month] = structuredClone(draft.plans[prev]);
      });
      showMessage("План предыдущего месяца скопирован.", "#budget-view-plan");
    } catch (error) { showMessage(error.message, "#budget-feedback"); }
  };
  return [
    card("Распределение дохода",
      h("div", { class: "toolbar" }, editable ? btn("Настроить пропорции", () => allocationDialog(plan)) : null),
      h("p", { class: "hint" }, base ? `База — ${money(base)} (${plan.plannedIncome ? "плановый" : "фактический"} чистый доход).` :
        "Добавьте чистый доход или задайте плановую сумму в настройках пропорций."),
      h("div", { class: "budget-allocation" }, labels.map((label, i) => h("div", {},
        h("p", {}, label), h("strong", {}, `${allocation[i]}%`),
        h("small", {}, `План — ${base ? money(Math.round(base * allocation[i] / 100)) : "—"}`),
        h("small", {}, `Факт — ${money(actual[i])}${sum.income ? ` (${fmtPct(actual[i] / sum.income)})` : ""}`)))),
      h("p", { class: "hint" }, "Группа расходов меняется в лимите категории. Факт «В портфель / будущее» берётся из связанных пополнений.")),
    card("Лимиты по категориям",
      h("div", { class: "toolbar" }, editable ? btn("Добавить лимит", () => limitDialog()) : null,
        editable ? btn("Подставить средние траты", fillFromHistory) : null,
        editable && !data.plans[month] && data.plans[prev] ? btn("Взять план прошлого месяца", copy) : null,
        editable ? btn("Дневной лимит и начальный остаток", () => settingsDialog(data, plan)) : null),
      h("p", { class: "hint" }, `По категориям с лимитом — ${money(spent)} из ${money(planned)}. Вне лимитов — ${money(sum.expenses - spent)}.`),
      plan.limits.length ? budgetTable(["Категория", "Группа", "Лимит", "Факт", "Осталось", ...(editable ? ["Действия"] : [])],
        plan.limits.map((limit) => {
          const used = totalsByKey.get(categoryKey(limit.category)) ?? 0;
          return [limit.category, (limit.group ?? expenseGroup(limit.category)) === "needs" ? "Обязательное" : "Желание",
            money(limit.amount), h("div", { class: used > limit.amount ? "budget-negative" : "" }, money(used),
              h("progress", { value: Math.min(used, limit.amount), max: limit.amount, "aria-label": `Использование лимита «${limit.category}»` })),
            h("strong", { class: used > limit.amount ? "budget-negative" : "" }, money(limit.amount - used)),
            ...(editable ? [btn("Изменить", () => limitDialog(limit), { "aria-label": `Изменить лимит «${limit.category}»` })] : [])];
        }), "Лимиты и фактические расходы") : h("p", { class: "muted" }, "На этот месяц лимиты ещё не заданы."),
      fact.some((row) => !groupByKey.has(row.key)) ? h("ul", { class: "budget-rules" },
        fact.filter((row) => !groupByKey.has(row.key)).map((row) => h("li", {},
          h("span", {}, `${row.category} · ${money(row.amount)}`),
          editable ? btn("Задать лимит", () => limitDialog(null, row.category)) : null))) : null),
    card("Регулярные платежи",
      editable ? btn("Добавить регулярный платёж", () => scheduleDialog()) : null,
      scheduled.length ? h("p", { class: "hint" }, `Ожидается ещё ${money(pending)}. Остаток с учётом этих платежей — ${money(sum.closing - pending)}.`) : null,
      scheduled.length ? budgetTable(["Дата", "Платёж", "Счёт", "Сумма", "Статус", ...(editable ? ["Действия"] : [])],
        scheduled.map((row) => [fmtDate(row.date), row.note || row.category, row.account, money(row.amount), row.recorded ? "Записан" : "В плане",
          ...(editable ? [h("div", { class: "budget-row-actions" }, !row.recorded && row.date <= localDate()
            ? btn("Записать расход", () => entryDialog(null, "daily", row)) : null,
          btn("Изменить", () => scheduleDialog(row)),
          btn("Удалить", () => {
            if (!window.confirm("Убрать регулярный платёж из плана? Уже записанные операции останутся.")) return;
            try {
              changeBudget((draft) => { draft.schedules = draft.schedules.filter((s) => s.id !== row.id); });
              showMessage("Регулярный платёж удалён.", "#budget-view-plan");
            } catch (error) { showMessage(error.message, "#budget-feedback"); }
          }))] : [])]), "Регулярные платежи месяца") : h("p", { class: "muted" }, "На этот месяц регулярных платежей нет.")),
  ];
}

function switchExample() {
  if (example) {
    example = null;
    month = ownMonth;
    draw("#budget-example");
  } else {
    ownMonth = month;
    month = addMonths(localDate().slice(0, 7), -1);
    example = sampleBudget(month);
    view = "overview";
    draw("#budget-example");
  }
}

function cleanup(root) {
  for (const element of root.querySelectorAll(".budget-chart canvas")) destroyChart(element);
}

function draw(focus = null) {
  const root = $("#budget-root");
  if (!root || !visible()) return;
  const today = localDate();
  if (!month) month = today.slice(0, 7);
  const stored = readBudget();
  const data = example?.data ?? stored.data;
  const ids = new Set(data.entries.filter((row) => row.kind === "income").map((row) => row.id));
  const deposits = (example?.deposits ?? portfolios.budgetDeposits()).filter((row) => ids.has(row.incomeId));
  const result = report(data, deposits, month, today);
  const editable = !example && !stored.unreadable;
  const message = flash;
  flash = "";
  const plots = [];
  const views = [["overview", "Обзор"], ["operations", "Операции"], ["plan", "План"]];
  cleanup(root);
  put(root, h("div", { class: "budget-head" },
    h("div", { class: "panel-head" }, h("h2", { id: "budget-title" }, "Учёт расходов"),
      h("p", { class: "lead" }, "Доходы, расходы и план бюджета по месяцам.")),
    h("div", { class: "toolbar budget-actions" },
      btn(example ? "Закрыть пример" : "Пример заполнения", switchExample, { id: "budget-example" }),
      editable ? btn("Выписка из банка", statementDialog, { id: "budget-statement" }) : null,
      editable ? btn("Добавить операцию", () => entryDialog(), { class: "btn btn-primary", id: "budget-add" }) : null)),
    example ? notice("info", "Учебный пример. Все операции вымышлены, ваш журнал открыт отдельно.") : null,
    stored.unreadable && !example ? notice("warn", "Данные бюджета не удалось прочитать. Они сохранены в хранилище браузера.") : null,
    !stored.available && !example ? notice("warn", "Браузер ограничил доступ к хранилищу. Записи доступны в этой вкладке до её закрытия.") : null,
    h("div", { class: "budget-period" }, h("div", {},
      h("h3", { class: "budget-month-name" }, monthName(month)),
      h("p", { class: "hint" }, example ? "Просмотр примера" : "Записи хранятся в этом браузере")), picker(today)),
    h("p", { id: "budget-feedback", class: "budget-feedback", tabindex: "-1", role: "status" }, message),
    summary(result),
    h("div", { class: "budget-tabs", role: "group", "aria-label": "Разделы бюджета" },
      views.map(([key, label]) => btn(label, () => { view = key; draw(`#budget-view-${key}`); },
        { id: `budget-view-${key}`, "aria-pressed": String(view === key) }))),
    view === "overview" ? overview(data, result, editable, plots) :
      view === "operations" ? journal(data, result, deposits, editable) : planView(data, result, editable));
  if (window.Chart) for (const plot of plots) plot();
  if (focus) $(focus)?.focus({ preventScroll: true });
}

export function onShow() { if (!$("#budget-root dialog[open]")) draw(); }
export function onHide() {
  const root = $("#budget-root");
  root.querySelector("dialog")?.close();
  cleanup(root);
}

export function init() {
  window.addEventListener("storage", (event) => {
    if ((event.key === BUDGET_KEY || event.key === PORTFOLIO_KEY || event.key === null) && !$("#budget-root dialog[open]")) draw();
  });
}
