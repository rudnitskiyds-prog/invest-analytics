// Все суммы в бюджете хранятся в целых копейках.
export const KINDS = {
  income: "Доход",
  daily: "Повседневный расход",
  large: "Крупный расход",
  transfer: "Внутренний перевод",
};

export const MAX_CENTS = 99_999_999_999;
const MAX_ENTRIES = 50_000;

export function localDate(date = new Date()) {
  const part = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}`;
}

export const validMonth = (month) => typeof month === "string" && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month);
export const validDate = (date) => typeof date === "string" && validMonth(date.slice(0, 7)) &&
  /^\d{4}-\d{2}-(0[1-9]|[12]\d|3[01])$/.test(date) && new Date(date).toISOString().slice(0, 10) === date;

export function addMonths(month, offset) {
  const [year, part] = month.split("-").map(Number);
  return localDate(new Date(year, part - 1 + offset, 1)).slice(0, 7);
}

export const lastDay = (month) => {
  const [year, part] = month.split("-").map(Number);
  return localDate(new Date(year, part, 0));
};

export const categoryKey = (name) => name.trim().replace(/\s+/g, " ").toLocaleLowerCase("ru");
export const validCents = (n, min = 0) => Number.isSafeInteger(n) && n >= min && n <= MAX_CENTS;
export const emptyPlan = () => ({ dailyLimit: 0, limits: [], ratios: [50, 30, 20], plannedIncome: 0 });
export const emptyBudget = () => ({ version: 1, entries: [], plans: {}, snapshots: [], rules: [], schedules: [], lastImport: [], opening: 0 });

export function normalizeEntry(raw) {
  const { id, kind, date, amount } = raw;
  const category = String(raw.category ?? "").trim().replace(/\s+/g, " ");
  const note = String(raw.note ?? "").trim();
  const account = String(raw.account || "Основной счёт").trim();
  const tags = String(raw.tags ?? "").trim();
  const statementId = typeof raw.statementId === "string" ? raw.statementId : "";
  const occurrence = typeof raw.occurrence === "string" ? raw.occurrence : "";
  if (typeof id !== "string" || !id || !Object.hasOwn(KINDS, kind) || !validDate(date)) {
    throw new Error("Проверьте тип и дату операции.");
  }
  if (!category || category.length > 64) throw new Error("Укажите категорию длиной до 64 символов.");
  if (!validCents(amount, 1)) throw new Error("Введите положительную сумму в рублях и копейках.");
  if (note.length > 240) throw new Error("Комментарий может содержать до 240 символов.");
  if (!account || account.length > 64 || tags.length > 120 || statementId.length > 160) throw new Error("Проверьте счёт и метки.");
  if (occurrence && !/^\d{4}-\d{2}:[\da-f-]{36}$/.test(occurrence)) throw new Error("Проверьте связь с регулярным платежом.");
  return { id, kind, date, amount, category, note, account, tags, ...(statementId ? { statementId } : {}), ...(occurrence ? { occurrence } : {}) };
}

export function normalizeSnapshot(raw) {
  const { date, cash, accounts, receivable, payable, portfolio, otherAssets = 0, imputedRent = 0 } = raw;
  if (!validDate(date) || ![cash, accounts, receivable, payable, portfolio, otherAssets, imputedRent].every((n) => validCents(n))) {
    throw new Error("Проверьте дату и суммы в отчёте о средствах.");
  }
  return { date, cash, accounts, receivable, payable, portfolio, otherAssets, imputedRent };
}

export function normalizeBudget(raw) {
  if (raw?.version !== 1 || !Array.isArray(raw.entries) || raw.entries.length > MAX_ENTRIES ||
      !raw.plans || typeof raw.plans !== "object" || Array.isArray(raw.plans) ||
      !Array.isArray(raw.snapshots) || !validCents(raw.opening, -MAX_CENTS)) {
    throw new Error("Неверный формат данных бюджета.");
  }
  const entries = raw.entries.map(normalizeEntry);
  const snapshots = raw.snapshots.map(normalizeSnapshot);
  if (new Set(entries.map(({ id }) => id)).size !== entries.length ||
      new Set(snapshots.map(({ date }) => date)).size !== snapshots.length) {
    throw new Error("В бюджете есть повторяющиеся записи.");
  }
  const plans = {};
  for (const [month, plan] of Object.entries(raw.plans)) {
    if (!validMonth(month) || !plan || !validCents(plan.dailyLimit) || !Array.isArray(plan.limits)) {
      throw new Error("Неверный формат плана.");
    }
    const seen = new Set();
    const limits = plan.limits.map(({ category, amount, group = expenseGroup(category) }) => {
      if (typeof category !== "string" || !categoryKey(category) || category.length > 64 ||
          !validCents(amount, 1) || !["needs", "wants"].includes(group) ||
          seen.has(categoryKey(category))) throw new Error("Проверьте лимиты по категориям.");
      seen.add(categoryKey(category));
      return { category: category.trim(), amount, group };
    });
    const { ratios = [50, 30, 20], plannedIncome = 0 } = plan;
    if (!Array.isArray(ratios) || ratios.length !== 3 || !ratios.every((n) => Number.isInteger(n) && n >= 0 && n <= 100) ||
        ratios.reduce((a, b) => a + b, 0) !== 100 || !validCents(plannedIncome)) throw new Error("Доли бюджета должны в сумме давать 100%.");
    plans[month] = { dailyLimit: plan.dailyLimit, limits, ratios, plannedIncome };
  }
  const rules = (raw.rules ?? []).map(({ match, category }) => {
    if (typeof match !== "string" || !categoryKey(match) || match.length > 64 ||
        typeof category !== "string" || !categoryKey(category) || category.length > 64) throw new Error("Проверьте правило категоризации.");
    return { match: match.trim(), category: category.trim() };
  });
  const schedules = (raw.schedules ?? []).map(({ id, day, from, category, amount, account, note }) => {
    if (!/^[\da-f-]{36}$/.test(id) || !Number.isInteger(day) || day < 1 || day > 31 || !validMonth(from)) {
      throw new Error("Проверьте день регулярного платежа.");
    }
    const row = normalizeEntry({ id, date: `${from}-01`, kind: "daily", category, amount, account, note });
    return { id, day, from, category: row.category, amount, account: row.account, note: row.note };
  });
  if (new Set(schedules.map((row) => row.id)).size !== schedules.length) throw new Error("Регулярный платёж сохранён дважды.");
  const ids = new Set(entries.map((r) => r.id));
  const lastImport = (raw.lastImport ?? []).filter((id) => ids.has(id));
  return { ...emptyBudget(), entries, plans, snapshots, rules, schedules, lastImport, opening: raw.opening };
}

export function scheduledRows(data, month) {
  const last = Number(lastDay(month).slice(-2));
  const linked = new Set(data.entries.map((row) => row.occurrence).filter(Boolean));
  return data.schedules.filter((row) => row.from <= month).map((row) => {
    const occurrence = `${month}:${row.id}`;
    return { ...row, occurrence, recorded: linked.has(occurrence), date: `${month}-${String(Math.min(last, row.day)).padStart(2, "0")}` };
  }).sort((a, b) => a.date.localeCompare(b.date));
}

export const netAssets = (s) => s.cash + s.accounts + s.receivable + s.portfolio + (s.otherAssets ?? 0) - s.payable;
export const isExpense = ({ kind }) => kind === "daily" || kind === "large";
const NECESSARY = new Set(["жильё", "жилье", "продукты", "транспорт", "здоровье", "связь", "коммунальные услуги", "обязательные платежи"]);
export const expenseGroup = (category) => NECESSARY.has(categoryKey(String(category ?? ""))) ? "needs" : "wants";

export function freedomLevel(value) {
  if (value == null) return "";
  if (value < 0) return "Долговая яма";
  if (value < 0.25) return "Шаткий баланс";
  if (value < 1) return "Подушка безопасности";
  if (value < 5) return "Взлётная полоса";
  if (value < 15) return "Набор высоты";
  if (value < 30) return "Финансовая стабильность";
  return "Финансовая независимость";
}

export function totals(entries, deposits = []) {
  const result = { income: 0, daily: 0, large: 0, transfer: 0, portfolio: 0 };
  for (const entry of entries) result[entry.kind] += entry.amount;
  for (const deposit of deposits) result.portfolio += deposit.amount;
  result.expenses = result.daily + result.large;
  result.balance = result.income - result.expenses;
  result.available = result.balance - result.portfolio;
  return result;
}

export function categoryBreakdown(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = categoryKey(entry.category);
    if (!groups.has(key)) groups.set(key, { key, category: entry.category, amount: 0 });
    groups.get(key).amount += entry.amount;
  }
  return [...groups.values()].sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category, "ru"));
}

export function report(data, deposits, month, today) {
  const current = today.slice(0, 7);
  const end = month === current ? today : lastDay(month);
  const first = addMonths(month, -11);
  const months = Array.from({ length: 12 }, (_, i) => addMonths(first, i));
  const history = new Map(months.map((key) => [key, { entries: [], deposits: [] }]));
  const older = { entries: [], deposits: [] };
  for (const [key, rows] of [["entries", data.entries], ["deposits", deposits]]) {
    for (const row of rows) {
      if (row.date > end) continue;
      const target = row.date < `${first}-01` ? older : history.get(row.date.slice(0, 7));
      target?.[key].push(row);
    }
  }
  let carry = data.opening + totals(older.entries, older.deposits).available;
  const rows = months.map((key) => {
    const group = history.get(key);
    const sum = totals(group.entries, group.deposits);
    const opening = carry;
    carry += sum.available;
    return { month: key, ...sum, opening, closing: carry };
  });
  const selected = history.get(month);
  const sum = rows.at(-1);
  const yearExpenses = rows.reduce((acc, r) => acc + r.expenses, 0);
  const monthsWithExpenses = rows.filter((r) => r.expenses > 0).length;
  const snapshot = data.snapshots.reduce((latest, item) =>
    item.date <= end && (!latest || item.date > latest.date) ? item : latest, null);
  const rentalAdjustment = (snapshot?.imputedRent ?? 0) * 12;
  const dailyRows = selected.entries.filter((r) => r.kind === "daily");
  const latestDaily = dailyRows.reduce((date, r) => r.date > date ? r.date : date, "");
  const days = Number((month === current ? latestDaily : lastDay(month)).slice(-2));

  return {
    entries: selected.entries, deposits: selected.deposits, sum, rows, end, first,
    average: dailyRows.length && days > 0 ? sum.daily / days : null, days, latestDaily, snapshot, yearExpenses, monthsWithExpenses, rentalAdjustment,
    freedom: snapshot && yearExpenses + rentalAdjustment > 0 ? netAssets(snapshot) / (yearExpenses + rentalAdjustment) : null,
    plan: data.plans[month] ?? emptyPlan(),
  };
}

export function sampleBudget(lastMonth) {
  const data = emptyBudget();
  for (let i = 11; i >= 0; i--) {
    const month = addMonths(lastMonth, -i);
    const operations = [
      ["02", "income", "Зарплата", 125_000, "Оплата за месяц"],
      ["05", "large", "Жильё", 38_000, "Аренда"],
      ["07", "daily", "Продукты", 4_850 + 95 * i, "Покупки на неделю"],
      ["13", "daily", "Транспорт", 2_100, ""],
      ["16", "income", "Подработка", 8_000 + 320 * i, "Вёрстка каталога"],
      ["19", "daily", "Продукты", 5_300 + 70 * i, ""],
      ["24", "daily", "Кафе", 3_900 + 180 * i, ""],
      ["26", "transfer", "Между своими счетами", 6_000, "Перевод на карту"],
    ];
    if (i % 3 === 0) operations.push(["21", "large", "Техника", 11_500 + i * 400, "Покупка для дома"]);
    operations.forEach(([day, kind, category, amount, note], j) => data.entries.push({
      id: `example-${month}-${j}`, date: `${month}-${day}`, kind, category, amount: amount * 100, note,
    }));
  }
  data.opening = 25_000 * 100;
  data.plans[lastMonth] = { dailyLimit: 700 * 100, limits: [
    { category: "Жильё", amount: 38_000 * 100 }, { category: "Продукты", amount: 12_000 * 100 },
    { category: "Транспорт", amount: 2_500 * 100 }, { category: "Кафе", amount: 3_000 * 100 },
    { category: "Техника", amount: 15_000 * 100 },
  ] };
  data.snapshots.push({ date: lastDay(lastMonth), cash: 800_000, accounts: 27_000_000,
    receivable: 1_200_000, payable: 3_500_000, portfolio: 78_000_000 });
  data.schedules.push({ id: "00000000-0000-0000-0000-000000000001", day: 28, from: lastMonth,
    category: "Связь", amount: 80_000, account: "Основной счёт", note: "Мобильный тариф" });
  const deposits = [{ incomeId: `example-${lastMonth}-0`, amount: 15_000 * 100,
    date: `${lastMonth}-03`, name: "Учебный портфель" }];
  return { data: normalizeBudget(data), deposits };
}
