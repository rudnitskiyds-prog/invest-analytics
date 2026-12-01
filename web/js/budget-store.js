import { emptyBudget, normalizeBudget } from "../lib/budget.js";

export const BUDGET_KEY = "finserv.budget.v1";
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
