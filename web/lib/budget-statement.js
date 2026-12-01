import { parseDate, parseNumber, splitCsv } from "./ledger.js";
import { KINDS, categoryKey, normalizeEntry, validDate } from "./budget.js";

const MATCH = {
  date: /^(дата( операции| транзакции| платежа| проводки)?|дата и время операции|date|booking date|transaction date)$/,
  amount: /^(сумма( операции| платежа| в валюте сч[её]та| в валюте карты)?|стоимость|amount|amount in account currency)$/,
  settledAmount: /^(сумма платежа|сумма в валюте (сч[её]та|карты)|amount in account currency)$/,
  debit: /^(дебет|расход|списание|debit|withdrawal)$/,
  credit: /^(кредит|доход|приход|зачисление|credit|deposit)$/,
  kind: /^(тип|вид операции|тип операции|направление|type|kind)$/,
  category: /^(категория|категория операции|category)$/,
  note: /^(описание( операции)?|комментарий|назначение( платежа)?|получатель|description|note|memo)$/,
  account: /^(сч[её]т|карта|номер карты|account|card)$/,
  tags: /^(метки|теги|tags)$/,
  currency: /^(валюта( операции| сч[её]та| платежа)?|currency)$/,
  settledCurrency: /^(валюта (платежа|сч[её]та|карты)|account currency)$/,
  id: /^(идентификатор( операции)?|id операции|id|transaction id)$/,
  status: /^(статус( операции)?|status)$/,
  mcc: /^mcc$/,
};
const MCC = { 5411: "Продукты", 5422: "Продукты", 5499: "Продукты", 5812: "Кафе", 5814: "Кафе",
  4111: "Транспорт", 4121: "Транспорт", 5541: "Транспорт", 5912: "Здоровье" };
const merchant = [
  [/магнит|пят[её]рочка|вкусвилл|перекр[её]сток|супермаркет/i, "Продукты"],
  [/яндекс.?го|такси|метро|тройка/i, "Транспорт"],
  [/аптека/i, "Здоровье"],
  [/кафе|кофейн|ресторан/i, "Кафе"],
];
const kinds = Object.fromEntries(Object.entries(KINDS).flatMap(([k, label]) => [[k, k], [label.toLowerCase(), k]]));
const ownTransfer = /между своими|между счетами|снятие наличных|перевод на свой|cash withdrawal|internal transfer/i;

export function decodeStatement(bytes) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("windows-1251").decode(bytes); }
}

const header = (cells) => Object.fromEntries(Object.entries(MATCH).map(([field, regexp]) => [
  field, cells.findIndex((value) => regexp.test(categoryKey(String(value ?? "")).replace(/[, ]+(?:руб\.?|₽|rub)$/i, ""))),
]));
const usable = (head) => head.date >= 0 && (head.amount >= 0 || head.debit >= 0 || head.credit >= 0);

function locate(rows) {
  for (const [i, row] of rows.slice(0, 40).entries()) {
    const head = header(row.cells);
    if (usable(head)) return { head, i };
  }
  return null;
}

function readRows(file) {
  for (const delim of [";", "\t", ","]) {
    const pos = locate(splitCsv(file, delim));
    if (pos) return { rows: splitCsv(file, delim, { strict: true }), ...pos };
  }
  throw new Error("Не нашёл заголовки «Дата» и «Сумма» или колонки «Списание» / «Зачисление».");
}

const fingerprint = ({ date, kind, amount, account, note, statementId }) => JSON.stringify(
  statementId ? [account, statementId] : [date, kind, amount, categoryKey(account), categoryKey(note)],
);

const similarKey = ({ date, kind, amount, account }) => JSON.stringify([date, kind, amount, categoryKey(account || "")]);

export function findNewRows(rows, existing, { matchManual = true } = {}) {
  // Учитываем кратность одинаковых покупок внутри файла и пропускаем уже записанные строки.
  const exact = new Map();
  const similar = new Map();
  for (const row of existing) {
    const key = fingerprint(row);
    if (!exact.has(key)) exact.set(key, []);
    exact.get(key).push(row);
    if (matchManual && !row.statementId && !row.tags?.split(",").some((t) => categoryKey(t) === "выписка")) {
      const key = similarKey(row);
      if (!similar.has(key)) similar.set(key, []);
      similar.get(key).push(row);
    }
  }
  const used = new Set();
  const bankIds = new Set(existing.filter((row) => row.statementId).map(fingerprint));
  const next = (list) => {
    while (list?.length) {
      const row = list.pop();
      if (!used.has(row.id)) { used.add(row.id); return true; }
    }
    return false;
  };
  // Точные совпадения имеют приоритет над приблизительными независимо от порядка строк.
  return rows.filter((row) => {
    const key = fingerprint(row);
    if (row.statementId && bankIds.has(key)) return false;
    if (row.statementId) bankIds.add(key);
    return !next(exact.get(key));
  }).filter((row) => !next(similar.get(similarKey(row))));
}

function rowDate(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return parseDate(String(value).split(/[ T]/)[0]);
}

function rowAmount(value) {
  return typeof value === "number" ? value : parseNumber(String(value).replace(/[₽−]/g, (char) => char === "−" ? "-" : ""));
}

export function previewStatement(source, { account, today, rules = [] }) {
  const { rows, head, i } = Array.isArray(source)
    ? (() => {
        const rows = source.map((cells, j) => ({ cells, line: j + 1 }));
        const pos = locate(rows);
        if (!pos) throw new Error("Не нашёл на первом листе колонки с датой и суммой.");
        return { rows, ...pos };
      })()
    : readRows(source.replace(/^\uFEFF/, ""));
  if (rows.length > 10_041) throw new Error("Разделите выписку на файлы до 10 000 операций.");
  const entries = [];
  const problems = [];
  let rejected = 0;
  let foreign = 0;
  for (const { cells, line } of rows.slice(i + 1)) {
    if (!cells.some((v) => v != null && v !== "")) continue;
    const value = (key) => cells[head[key]] ?? "";
    const text = (key) => String(value(key)).trim();
    if (/отказ|отклон|отмен|declin|fail|rejected/i.test(text("status"))) { rejected++; continue; }
    // У некоторых выписок есть сумма покупки и отдельная сумма списания с рублёвого счёта.
    const settled = text("settledAmount") && text("settledCurrency");
    const currency = settled ? text("settledCurrency") : text("currency");
    if (currency && !/^(?:rub|rur|643|руб\.?|₽)$/i.test(currency)) { foreign++; continue; }
    try {
      const date = rowDate(value("date"));
      if (!validDate(date) || date > today) throw new Error("проверьте дату операции");
      const debit = text("debit") ? Math.abs(rowAmount(value("debit"))) : 0;
      const credit = text("credit") ? Math.abs(rowAmount(value("credit"))) : 0;
      const amount = settled ? rowAmount(value("settledAmount")) :
        head.amount >= 0 ? rowAmount(value("amount")) : credit - debit;
      const kopecks = Math.round(Math.abs(amount) * 100);
      if (!Number.isFinite(amount) || Math.abs(kopecks / 100 - Math.abs(amount)) > 1e-8) throw new Error("проверьте сумму");
      const kindText = text("kind").toLowerCase();
      const note = text("note").slice(0, 240);
      const kind = (Object.hasOwn(kinds, kindText) ? kinds[kindText] : null) ?? (ownTransfer.test(note) ? "transfer" :
        /^(пополнение|приход|зачисление|income|credit)$/.test(kindText) ? "income" :
        /^(списание|расход|expense|debit)$/.test(kindText) ? "daily" : amount > 0 ? "income" : "daily");
      const rule = rules.find((r) => categoryKey(note).includes(categoryKey(r.match)));
      const category = rule?.category ?? MCC[text("mcc")] ?? (text("category") || (kind === "daily" ? merchant.find(([regex]) => regex.test(note))?.[1] : "") ||
        (kind === "transfer" ? "Между своими счетами" : "Прочее"));
      const tags = text("tags").split(",").map((tag) => tag.trim()).filter((tag) => tag && categoryKey(tag) !== "выписка").join(", ");
      entries.push(normalizeEntry({
        id: `row-${line}`, date, kind, amount: kopecks, category: category.slice(0, 64),
        account: (text("account") || account || "Основной счёт").slice(0, 64),
        note, tags: ["выписка", tags].filter(Boolean).join(", ").slice(0, 120), statementId: text("id").slice(0, 160),
      }));
    } catch (error) {
      problems.push(`Строка ${line} — ${error.message}`);
    }
  }
  return { entries, rejected, foreign, problems };
}
