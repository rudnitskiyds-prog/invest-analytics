import { emptyBudget, MAX_CENTS, normalizeBudget, validCents, validMonth } from "../lib/budget.js";

export const BUDGET_KEY = "finserv.budget.v1";
const WORKBOOK_EXAMPLE_KEY = "finserv.budget.example.v1";
let state = emptyBudget();
let available = true;
let raw = null;
let unreadable = false;

export function readBudget() {
  if (available) {
    try {
      const current = localStorage.getItem(BUDGET_KEY);
      // Читаем перед каждым изменением, чтобы учитывать сохранения из другой вкладки.
      if (current !== raw) {
        try {
          state = current ? normalizeBudget(JSON.parse(current)) : emptyBudget();
          unreadable = false;
        } catch {
          unreadable = true;
        }
        raw = current;
      }
    } catch {
      available = false;
    }
  }
  return { data: structuredClone(state), available, unreadable };
}

export function changeBudget(edit) {
  const current = readBudget();
  if (current.unreadable) throw new Error("Сохранённый бюджет не удалось прочитать. Изменения не записаны.");
  edit(current.data);
  const next = normalizeBudget(current.data);
  if (available) {
    const value = JSON.stringify(next);
    // Ошибка записи оставляет прошлую версию на месте.
    try {
      localStorage.setItem(BUDGET_KEY, value);
      raw = value;
    } catch {
      throw new Error("Браузер не сохранил бюджет. Проверьте доступное место и повторите.");
    }
  }
  state = next;
}

export function readWorkbookExample() {
  try {
    const saved = JSON.parse(localStorage.getItem(WORKBOOK_EXAMPLE_KEY));
    if (!saved || !validMonth(saved.month)) return null;
    const debtByMonth = new Map(saved.debtByMonth);
    for (const [month, debt] of debtByMonth) {
      if (!validMonth(month) || !validCents(debt, -MAX_CENTS)) return null;
    }
    return {
      type: "workbook", saved: true, deposits: [],
      data: normalizeBudget(saved.data), month: saved.month, debtByMonth,
      earned: validCents(saved.earned) ? saved.earned : null,
      errors: Number.isSafeInteger(saved.errors) && saved.errors > 0 ? saved.errors : 0,
    };
  } catch {
    return null;
  }
}

export function saveWorkbookExample({ data, month, debtByMonth, earned, errors }) {
  try {
    localStorage.setItem(WORKBOOK_EXAMPLE_KEY, JSON.stringify({ data, month, debtByMonth: [...debtByMonth], earned, errors }));
    return true;
  } catch {
    return false;
  }
}

export function removeWorkbookExample() {
  try {
    localStorage.removeItem(WORKBOOK_EXAMPLE_KEY);
  } catch {
    throw new Error("Браузер не разрешил удалить сохранённый пример.");
  }
}
