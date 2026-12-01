import test from "node:test";
import assert from "node:assert/strict";
import { dashboardReport, emptyBudget, lastDay, normalizeBudget, report } from "../../web/lib/budget.js";

test("дашборд сохраняет всю историю, а КФС и графики используют выбранные интервалы", () => {
  const data = normalizeBudget({
    ...emptyBudget(), opening: 12000,
    entries: [
      { id: "1", date: "2024-01-03", kind: "income", category: "Оклад", amount: 100000 },
      { id: "2", date: "2024-01-04", kind: "daily", category: "Продукты", amount: 23000 },
      { id: "3", date: "2025-02-02", kind: "large", category: "Мебель", amount: 48000 },
      { id: "4", date: "2025-02-03", kind: "daily", category: "Продукты", amount: 18000 },
      { id: "5", date: "2025-02-10", kind: "daily", category: "Продукты", amount: 28000 },
      { id: "6", date: "2025-02-04", kind: "income", category: "Оклад", amount: 250000 },
      { id: "7", date: "2025-02-15", kind: "transfer", category: "Перевод", amount: 30000 },
      { id: "8", date: "2025-03-16", kind: "daily", category: "Позже", amount: 7777 },
    ],
    plans: { "2025-02": { dailyLimit: 3900, limits: [], note: "Учебная запись" } },
    snapshots: [
      { date: "2025-02-03", cash: 30000, accounts: 0, receivable: 500, payable: 800, portfolio: 0 },
      { date: "2025-02-25", cash: 199000, accounts: 0, receivable: 3300, payable: 4200, portfolio: 35000 },
    ],
  });
  const deposits = [{ incomeId: "6", date: "2025-02-05", amount: 35000 }];
  const today = "2025-03-01";
  const all = dashboardReport(data, deposits, "2025-02", today, "all");
  assert.equal(all.rows.length, 14);
  assert.equal(all.rows[0].month, "2024-01");
  assert.equal(all.all.income, 350000);
  assert.equal(all.all.expenses, 117000);
  assert.equal(all.latest.latestDaily, "2025-02-10");
  assert.equal(all.latest.average, 4600);
  assert.equal(all.limit, 3900);
  assert.equal(all.snapshot.date, "2025-02-25");
  const row = all.rows.at(-1);
  assert.equal(row.snapshot.receivable - row.snapshot.payable, -900);
  assert.equal(row.note, "Учебная запись");
  assert.equal(row.income + row.transfer, 280000);
  assert.equal(row.balance, 156000);
  assert.equal(row.opening, 89000);
  assert.equal(row.closing, 210000);
  assert.equal(all.rows[0].average, 23000 / 31);

  const feb = dashboardReport(data, deposits, "2025-02", today, "month");
  assert.equal(feb.timeline.length, 1);
  assert.equal(feb.rows.length, 14);
  assert.equal(feb.period.daily, 46000);
  assert.deepEqual(feb.weekdays[0], { daily: 46000, income: 0 });
  assert.deepEqual(feb.weekdays[1], { daily: 0, income: 250000 });
  assert.equal(feb.dailyCategories.length, 1);
  assert.equal(feb.incomeCategories.length, 1);
  assert.equal(feb.end, lastDay("2025-02"));

  const annual = dashboardReport(data, deposits, "2025-02", today, "year");
  assert.equal(annual.timeline.length, 12);
  assert.equal(annual.period.expenses, 94000);
  assert.equal(report(data, deposits, "2025-02", today).freedom, 233100 / 94000);
});
