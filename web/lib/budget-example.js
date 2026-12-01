import { parseDate, parseNumber } from "./ledger.js";
import { categoryKey, emptyBudget, emptyPlan, MAX_CENTS, normalizeBudget, normalizeEntry, validCents, validDate } from "./budget.js";

const OPERATIONS = [["Доходы", "income"], ["Повседневные", "daily"], ["Крупные", "large"]];
const BALANCES = "Отчёт о состоянии ден. средств";

function dateOf(value) {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : parseDate(value);
}

function amountOf(value) {
  return Math.round((typeof value === "number" ? value : parseNumber(value)) * 100);
}

export function workbookExample(sheets, today) {
  const sheetsByName = new Map(sheets.map(({ sheet, data }) => [categoryKey(sheet), data]));
  const rows = (name) => sheetsByName.get(categoryKey(name)) ?? [];
  if (!OPERATIONS.every(([name]) => sheetsByName.has(categoryKey(name)))) {
    throw new Error("В книге нужны листы «Доходы», «Повседневные» и «Крупные».");
  }
  const data = emptyBudget();
  let errors = 0;
  let latest = "";
  let latestDaily = "";
  for (const [sheet, kind] of OPERATIONS) {
    for (const [i, [day, category, amount, note]] of rows(sheet).slice(1).entries()) {
      if (!day && !category && !amount) continue;
      const date = dateOf(day);
      const n = amountOf(amount);
      if (!validDate(date) || date > today || !validCents(n, 1)) { errors++; continue; }
      const label = String(category ?? "").trim().slice(0, 64) || "Прочее";
      const type = kind === "income" && /^(трансферты?|переводы? между своими счетами)$/.test(categoryKey(label)) ? "transfer" : kind;
      data.entries.push(normalizeEntry({
        id: `workbook-${kind}-${i}`, date, kind: type, category: label, amount: n,
        note: String(note ?? "").trim().slice(0, 240),
      }));
      if (date > latest) latest = date;
      if (type === "daily" && date > latestDaily) latestDaily = date;
    }
  }
  if (!latest) throw new Error("В книге нет операций с датой и положительной суммой.");
  const snapshots = new Map();
  for (const row of rows(BALANCES).slice(1)) {
    const date = dateOf(row[0]);
    if (!validDate(date) || date > today) continue;
    const value = (i) => amountOf(row[i]) || 0;
    const liquid = row.slice(1, 7).map((_, i) => value(i + 1));
    const cash = Math.max(0, liquid[0] ?? 0);
    const accounts = liquid.slice(1).reduce((sum, n) => sum + Math.max(0, n), 0);
    const payable = Math.abs(value(8)) + liquid.reduce((sum, n) => sum - Math.min(0, n), 0);
    snapshots.set(date, { date, cash, accounts, receivable: Math.max(0, value(7)), payable, portfolio: 0 });
  }
  data.snapshots = [...snapshots.values()];
  const dashboard = rows("Дашборд");
  const debtByMonth = new Map();
  for (const row of dashboard.slice(9, 48)) {
    const date = dateOf(row[1]);
    if (!validDate(date) || date > today) continue;
    const month = date.slice(0, 7);
    const note = typeof row[12] === "string" ? row[12].trim().slice(0, 240) : "";
    const debt = amountOf(row[8]);
    if (validCents(debt, -MAX_CENTS)) debtByMonth.set(month, debt);
    data.plans[month] = { ...emptyPlan(), note };
  }
  const limit = amountOf(dashboard[5]?.[5]);
  if (latestDaily && validCents(limit, 1)) (data.plans[latestDaily.slice(0, 7)] ??= emptyPlan()).dailyLimit = limit;
  const earned = amountOf(dashboard[3]?.[22]);
  return {
    data: normalizeBudget(data), deposits: [], type: "workbook", errors, debtByMonth,
    earned: validCents(earned) ? earned : null, month: latest.slice(0, 7),
  };
}
