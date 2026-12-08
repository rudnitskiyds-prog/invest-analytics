// «Мой портфель»: общие элементы вкладок (карточки-итоги, кольца целей, графики, таблицы с сортировкой).
// Здесь нет расчётов — только вывод чисел, которые вернул web/lib/portfolio-analytics.js.

import { baseOptions, distinctColors, heatStyle, renderChart, themeColors } from "./charts.js";
import { downloadCsv, errorNotice, h, notice, tableWrap } from "./dom.js";
import { engine } from "./engine.js";
import { fmtDate, fmtNum, fmtPct, fmtRub } from "./format.js";
import { assetBadge } from "./logo.js";
import { ASSET_CLASSES as STORE_ASSET_CLASSES, KINDS as STORE_KINDS } from "./portfolio-store.js";

export const NBSP = " ";
export const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
};
/** выполнить fn, когда узел el окажется в документе (вкладки вставляются после асинхронных расчётов) */
export const whenIn = (el, fn, n = 300) => { if (el.isConnected) fn(); else if (n) requestAnimationFrame(() => whenIn(el, fn, n - 1)); };
export const isNum = (x) => typeof x === "number" && Number.isFinite(x);

// подписи типов портфелей и классов нерыночных активов — из хранилища (одни на весь сайт)
export const KIND_LABELS = STORE_KINDS;
export const ASSET_CLASSES = STORE_ASSET_CLASSES;
export const TX_LABELS = {
  BUY: "Покупка", SELL: "Продажа", DIVIDEND: "Дивиденды", COUPON: "Купон", INCOME: "Прочий доход",
  DEPOSIT: "Пополнение", WITHDRAW: "Вывод", FEE: "Комиссия", TAX: "Налог",
};
/** подписи операций по нерыночному активу */
export const ASSET_TX_LABELS = { BUY: "Вложение", SELL: "Изъятие", INCOME: "Доход", DIVIDEND: "Доход", COUPON: "Доход" };
export const txLabel = (t) => (t.asset_id != null && ASSET_TX_LABELS[t.type]) || TX_LABELS[t.type] || engine.ledger?.TX_TYPES?.[t.type] || t.type;

export const EVENT_LABELS = {
  last_buy: "Последний день покупки", record: "Фиксация реестра", payment: "Выплата дохода", coupon: "Купон",
  maturity: "Погашение", principal: "Частичное погашение", offer: "Оферта", dividend: "Дивиденды", fund: "Выплата фонда", other: "Доход",
  DIVIDEND: "Дивиденды", COUPON: "Купон", INCOME: "Доход", income: "Доход",
};
/** Выплата без своего типа (payment, other) называется по классу актива: вклад — проценты, недвижимость — аренда. */
const PAYMENT_BY_CLASS = { share: "Дивиденды", bond: "Купон", fund: "Выплата фонда", deposit: "Проценты по вкладу", real_estate: "Аренда", loan: "Проценты по займу" };
export const eventLabel = (e) => (e.final && "Погашение") || ((e.type === "payment" || e.type === "other") && PAYMENT_BY_CLASS[e.cls]) || EVENT_LABELS[e.type] || e.type;
/** Подписи классов активов (коды из portfolio-analytics: share, bond, fund, cash, deposit, …). */
const CLASS_FALLBACK = {
  share: "Акции", bond: "Облигации", fund: "Фонды", cash: "Деньги", deposit: "Вклады", npf: "НПФ", real_estate: "Недвижимость",
  business: "Бизнес", loan: "Займы", precious: "Драгметаллы", collectible: "Коллекции", crypto: "Криптовалюта", other: "Другое",
};
let classLabels = CLASS_FALLBACK;
export function setClassLabels(map) { if (map && typeof map === "object") classLabels = { ...CLASS_FALLBACK, ...map }; }
export const classLabel = (code) => classLabels[code] || code || "Другое";
export const MONTHS_SHORT = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
export const monthLabel = (ym) => { const [y, m] = String(ym).split("-"); return `${MONTHS_SHORT[Number(m) - 1] || m} ${String(y).slice(2)}`; };

/** Число со знаком: «+12 345 ₽», «−1,2 %». */
export const signRub = (x) => (isNum(x) ? `${x > 0 ? "+" : ""}${fmtRub(x)}` : "—");
export const signPct = (x, d = 1) => (isNum(x) ? `${x > 0 ? "+" : ""}${fmtPct(x, d)}` : "—");
export const signCls = (x) => (isNum(x) ? (x > 0 ? "pos" : x < 0 ? "neg" : "") : "");
export const pp = (x) => `${fmtNum(Math.abs(x) * 100, 1)}${NBSP}п.${NBSP}п.`;

/** Итог-карточка (класс .kpi — общий для сайта). */
export function kpi(name, value, sub = null, { cls = "", tip = null, color = null } = {}) {
  return h("div", { class: "kpi", style: color ? { "--kpi-color": color } : null },
    h("div", { class: "kpi-name" }, name, tip),
    h("div", { class: `kpi-value ${cls}` }, value),
    sub ? h("div", { class: "kpi-sub" }, sub) : null);
}

/** Кольцо выполнения цели: share — доля (0…1+), подпись под кольцом. */
export function ring(share, label, sub) {
  const s = isNum(share) ? Math.max(0, share) : null;
  const deg = s == null ? 0 : Math.min(1, s) * 360;
  const txt = s == null ? "—" : fmtPct(s, 0);
  return h("div", { class: "my-ring", role: "img", "aria-label": `${label}: ${s == null ? "цель не задана" : `выполнено ${txt}`}${sub ? `, ${sub}` : ""}` },
    h("div", { class: "my-ring-disc", style: { background: `conic-gradient(var(--brand-strong) ${deg}deg, var(--surface-2) 0)` } },
      h("span", { "aria-hidden": "true" }, txt)),
    h("div", { class: "my-ring-text", "aria-hidden": "true" }, h("b", {}, label), sub ? h("span", {}, sub) : null));
}

/** Сколько открытых позиций без цены (holdings[].noPrice) — стоимость и прибыль тогда неполные. */
export const noPriceCount = (rows) => (rows || []).filter((r) => r.noPrice).length;
export const incompleteNote = (n) => `неполная — нет цен у ${n} ${n % 10 === 1 && n % 100 !== 11 ? "бумаги" : "бумаг"}`;

/** Скелетон загрузки: n строк. */
export const skel = (n = 4, label = "Загрузка…") => h("div", { class: "skeleton", role: "status", "aria-label": label }, Array.from({ length: n }, () => h("span")));
export const skelCard = (title, n = 5) => h("section", { class: "card" }, title ? h("h3", { class: "card-title" }, title) : null, skel(n));

/** Карточка с заголовком; extra — элементы справа от заголовка. */
export function card(title, body, { sub = null, extra = null, cls = "" } = {}) {
  return h("section", { class: `card ${cls}` },
    h("div", { class: "my-card-head" }, h("h3", { class: "card-title" }, title), extra),
    sub ? h("p", { class: "card-sub" }, sub) : null, body);
}

/** Пустое состояние с подсказкой и необязательной кнопкой. */
export function empty(title, text, action = null) {
  return h("div", { class: "my-empty-box" }, h("p", { class: "my-empty-title" }, title), text ? h("p", { class: "muted" }, text) : null, action);
}

/** Безопасный вызов блока: ошибка одного блока не роняет вкладку. */
export function safe(fn, title = null) {
  try {
    return fn();
  } catch (e) {
    const box = errorNotice(e);
    return title ? h("section", { class: "card" }, h("h3", { class: "card-title" }, title), box) : box;
  }
}

/** Плашка предупреждений по отдельным бумагам: строки или {secid|key, message}. */
export function warningsNotice(list) {
  // общие замечания (key: null — например, недостающие пополнения) — отдельными плашками, по бумагам — одним списком
  // level: "info" — мягкие пояснения (синие плашки), остальное — предупреждения
  const isInfo = (w) => w && typeof w === "object" && w.level === "info" && w.message;
  const infos = [...new Set((list || []).filter(isInfo).map((w) => w.message))];
  list = (list || []).filter((w) => !isInfo(w));
  const general = [...new Set(list.filter((w) => w && typeof w === "object" && w.key == null && w.message).map((w) => w.message))];
  const rest = list.filter((w) => !(w && typeof w === "object" && w.key == null && w.message));
  const boxes = [...general.map((t) => notice("warn", t)), ...infos.map((t) => notice("info", t))];
  const grouped = groupedWarnings(rest);
  return boxes.length ? [...boxes, grouped] : grouped;
}

function groupedWarnings(list) {
  const items = (list || []).map((w) => (typeof w === "string" ? w : w.message || w.text || [w.name || w.secid || w.key].filter(Boolean).join(""))).filter(Boolean);
  if (!items.length) return null;
  const uniq = [...new Set(items)];
  if (uniq.length === 1) return notice("warn", uniq[0]);
  const box = notice("warn", `Замечания к расчёту (${uniq.length}) — проверьте, всё ли учтено:`);
  const list3 = h("ul", { class: "my-warn-list" }, uniq.slice(0, 3).map((t) => h("li", {}, t)));
  box.append(list3);
  if (uniq.length > 3) {
    box.append(h("details", { class: "my-warn-more" }, h("summary", {}, `Показать все (${uniq.length})`),
      h("ul", { class: "my-warn-list" }, uniq.slice(3).map((t) => h("li", {}, t)))));
  }
  return box;
}

/** Значок актива: рыночный — логотип, нерыночный — буквы класса. */
export function assetCell(row, { sub = true } = {}) {
  const secid = row.secid;
  const kind = { bond: "bond", share: "share", fund: "fund" }[row.class] || null;
  const badge = secid ? assetBadge(secid, 26, kind) : h("span", { class: `asset-badge my-badge-alt${row.key === "cash" ? " my-badge-cash" : ""}`, "aria-hidden": "true" }, row.key === "cash" ? "₽" : (row.name || "?").slice(0, 1).toUpperCase());
  const subText = secid && row.name && row.name !== secid ? secid : row.class && !secid && row.key !== "cash" ? (ASSET_CLASSES[row.class] || classLabel(row.class)) : null;
  return h("span", { class: "sec-cell" }, badge,
    h("span", { class: "sec-text" }, h("b", {}, row.name || secid || "—"), sub && subText ? h("span", { class: "sec-name" }, subText) : null,
      row.noValuation ? h("span", { class: "badge badge-sand" }, "нет оценки") : null));
}

/** Сегментный переключатель (кнопки с aria-pressed). */
export function seg(label, options, value, onPick, { cls = "" } = {}) {
  const box = h("div", { class: `seg ${cls}`, role: "group", "aria-label": label });
  for (const [k, text, extra] of options) {
    box.append(h("button", { type: "button", class: "seg-btn", "aria-pressed": k === value ? "true" : "false", "data-k": k,
      disabled: extra?.disabled || null, title: extra?.title || null, "aria-label": extra?.title ? `${text}: ${extra.title}` : null, onclick: () => {
      for (const b of box.children) b.setAttribute("aria-pressed", b.dataset.k === k ? "true" : "false");
      onPick(k);
    } }, text, extra ? h("span", { class: `seg-extra ${extra.cls || ""}` }, extra.text) : null));
  }
  return box;
}

// ---------------------------------------------------------------- таблица с сортировкой и выбором колонок

/**
 * cols: [{key, title, num?, get(row) → значение для сортировки/CSV, render(row) → узел/строка, csv?(row)}]
 * Возвращает {el, rerender(cols, rows)}.
 */
export function sortTable(cols, rows, { caption, sortKey = null, dir = -1, rowHead = 0, maxHeight = null, rowClass = null, pinLast = null } = {}) {
  let sk = sortKey;
  let sd = dir;
  const table = h("table", { class: "my-table my-sort" });
  const draw = () => {
    const sorted = sk == null ? rows : [...rows].sort((a, b) => {
      if (pinLast) { const pa = pinLast(a), pb = pinLast(b); if (pa !== pb) return pa ? 1 : -1; }   // строка «Деньги» — всегда внизу
      const c = cols.find((x) => x.key === sk);
      const va = c.get(a);
      const vb = c.get(b);
      const na = va == null || (typeof va === "number" && !Number.isFinite(va));
      const nb = vb == null || (typeof vb === "number" && !Number.isFinite(vb));
      if (na || nb) return na === nb ? 0 : na ? 1 : -1;
      return (typeof va === "number" ? va - vb : String(va).localeCompare(String(vb), "ru")) * sd;
    });
    table.replaceChildren(
      caption ? h("caption", { class: "sr-only" }, caption) : "",
      h("thead", {}, h("tr", {}, cols.map((c) => {
        const on = c.key === sk;
        return h("th", { scope: "col", class: c.num ? "num" : "", "aria-sort": on ? (sd > 0 ? "ascending" : "descending") : "none" },
          c.get ? h("button", { type: "button", class: "th-sort", onclick: () => { if (sk === c.key) sd = -sd; else { sk = c.key; sd = c.num ? -1 : 1; } draw(); } },
            c.title, h("span", { class: "th-arrow", "aria-hidden": "true" }, on ? (sd > 0 ? "▲" : "▼") : "")) : c.title);
      }))),
      h("tbody", {}, sorted.map((r) => h("tr", { class: rowClass ? rowClass(r) : "" }, cols.map((c, i) => {
        const v = c.render ? c.render(r) : c.get?.(r);
        return i === rowHead ? h("th", { scope: "row" }, v) : h("td", { class: c.num ? `num ${c.cls ? c.cls(r) : ""}` : "" }, v);
      })))));
  };
  draw();
  return tableWrap(table, { maxHeight });
}

export function csvFrom(filename, cols, rows) {
  downloadCsv(filename, [cols.map((c) => c.title), ...rows.map((r) => cols.map((c) => (c.csv ? c.csv(r) : c.get?.(r) ?? "")))]);
}

// ---------------------------------------------------------------- графики

/** Кольцевая диаграмма долей: items [{label, value, share}]. */
export function donut(canvas, items, { center = null } = {}) {
  if (!canvas.isConnected || !window.Chart) return;
  renderChart(canvas, () => {
    const opts = baseOptions({ legend: false });
    opts.cutout = "68%";
    opts.plugins.tooltip.callbacks = { label: (it) => ` ${items[it.dataIndex].label}: ${fmtPct(items[it.dataIndex].share, 1)} · ${fmtRub(items[it.dataIndex].value)}` };
    return {
      type: "doughnut",
      data: { labels: items.map((x) => x.label), datasets: [{ data: items.map((x) => x.value), backgroundColor: distinctColors(items.map((x) => ({ name: x.label }))), borderColor: themeColors().surface, borderWidth: 2 }] },
      options: opts,
      plugins: center ? [{ id: "center", afterDraw(c) {
        const { ctx, chartArea: a } = c;
        const t = themeColors();
        ctx.save();
        ctx.textAlign = "center";
        ctx.fillStyle = t.text;
        const room = Math.min(a.right - a.left, a.bottom - a.top) * 0.68 - 10;   // внутренний диаметр кольца (cutout 68 %)
        let px = 15;
        do ctx.font = `700 ${px}px Montserrat, system-ui, sans-serif`;
        while (ctx.measureText(center[0]).width > room && --px > 9);
        ctx.fillText(center[0], (a.left + a.right) / 2, (a.top + a.bottom) / 2 - 2);
        ctx.fillStyle = t.muted;
        ctx.font = "500 12px Montserrat, system-ui, sans-serif";
        ctx.fillText(center[1] || "", (a.left + a.right) / 2, (a.top + a.bottom) / 2 + 16);
        ctx.restore();
      } }] : [],
    };
  });
}

/** Легенда для кольца: список «цвет · название · доля». */
export function shareLegend(items, { money = true } = {}) {
  const colors = distinctColors(items.map((x) => ({ name: x.label })));
  return h("ul", { class: "my-legend" }, items.map((x, i) => h("li", {},
    h("span", { class: "my-dot", style: { background: colors[i] }, "aria-hidden": "true" }),
    h("span", { class: "my-legend-name" }, x.label, x.count ? h("span", { class: "muted" }, ` · ${fmtNum(x.count)}`) : null),
    h("span", { class: "my-legend-val" }, fmtPct(x.share, 1), money ? h("span", { class: "muted" }, ` ${fmtRub(x.value)}`) : null))));
}

/** Горизонтальные столбики со знаком (кто дал прибыль): items [{label, value}], ₽. */
export function signedBars(canvas, items, { xTitle = "Результат, ₽" } = {}) {
  if (!canvas.isConnected || !window.Chart) return;
  renderChart(canvas, () => {
    const t = themeColors();
    const cs = getComputedStyle(document.documentElement);
    const pos = cs.getPropertyValue("--pos").trim();
    const neg = cs.getPropertyValue("--neg").trim();
    const opts = baseOptions({ legend: false });
    opts.indexAxis = "y";
    opts.plugins.tooltip.callbacks = { label: (it) => ` ${signRub(it.parsed.x)}` };
    opts.scales = {
      x: { grid: { color: t.grid }, border: { display: false }, ticks: { color: t.muted, maxTicksLimit: 6, callback: (v) => fmtNum(Number(v), 0) }, title: { display: true, text: xTitle, color: t.muted } },
      y: { grid: { display: false }, ticks: { color: t.text, autoSkip: false } },
    };
    return { type: "bar", data: { labels: items.map((x) => x.label), datasets: [{ data: items.map((x) => x.value),
      backgroundColor: items.map((x) => (x.value < 0 ? neg : pos)), borderRadius: 4, maxBarThickness: 22 }] }, options: opts };
  });
}

/** Столбики по месяцам со стеком по видам и линией цели. stacks: [{name, values}], goal — число ₽/мес или null. */
export function stackBars(canvas, labels, stacks, { goal = null, yTitle = "Выплаты, ₽", muted = [] } = {}) {
  if (!canvas.isConnected || !window.Chart) return;
  const mutedSet = new Set(muted);
  renderChart(canvas, () => {
    const t = themeColors();
    const narrow = window.innerWidth < 600;
    const colors = distinctColors(stacks);
    const datasets = stacks.map((s, i) => {
      const c = colors[i];
      return { type: "bar", label: s.name, data: s.values, stack: "x", backgroundColor: s.values.map((_, i) => (mutedSet.has(i) ? `${c}99` : c)), borderWidth: 0, maxBarThickness: 34 };
    });
    if (isNum(goal) && goal > 0) {
      datasets.push({ type: "line", label: "Цель", data: labels.map(() => goal), borderColor: t.muted, borderDash: [6, 4], borderWidth: 2, pointRadius: 0, fill: false });
    }
    const opts = baseOptions({ legend: !narrow });
    opts.plugins.legend.labels = { ...opts.plugins.legend.labels, boxHeight: 10 };
    opts.interaction = { mode: "index", intersect: false };
    opts.plugins.tooltip.callbacks = { label: (it) => ` ${it.dataset.label}: ${fmtRub(it.parsed.y)}` };
    opts.scales = {
      x: { stacked: true, grid: { display: false }, border: { color: t.grid }, ticks: { color: t.muted, maxRotation: 0, autoSkip: true, maxTicksLimit: narrow ? 6 : 12 }, title: { display: true, text: "Месяц", color: t.muted } },
      y: { stacked: true, beginAtZero: true, grid: { color: t.grid }, border: { display: false }, ticks: { color: t.muted, maxTicksLimit: 6, callback: (v) => fmtNum(Number(v), 0) }, title: { display: true, text: yTitle, color: t.muted } },
    };
    return { data: { labels, datasets }, options: opts };
  });
}

/** Полоса «доходность по месяцам»: cells [{label, value}] (доли). */
export function monthStrip(cells) {
  const lim = Math.max(0.03, ...cells.map((c) => Math.abs(c.value || 0)));
  return h("ol", { class: "my-mstrip", "aria-label": "Доходность по месяцам" }, cells.map((c) => h("li", {
    style: isNum(c.value) ? heatStyle(c.value, lim) : null,
  }, h("span", { class: "my-mstrip-m" }, c.label), h("b", {}, isNum(c.value) ? signPct(c.value, 1) : "—"))));
}

/** Строки «название — сумма» (рост/падение за день, кто дал прибыль). */
export function moverList(rows, { value, pct, sub } = {}) {
  return h("ul", { class: "my-movers" }, rows.map((r) => h("li", {}, assetCell(r, { sub: false }),
    h("span", { class: "my-movers-val" }, h("b", { class: signCls(value(r)) }, signRub(value(r))),
      pct ? h("span", { class: `muted ${signCls(pct(r))}` }, signPct(pct(r), Math.abs(pct(r)) < 0.001 ? 2 : 1)) : null,
      sub ? h("span", { class: "muted" }, sub(r)) : null))));
}

/** Сноска к динамике и сетке месяцев. */
export const BOND_NOTE = "Облигации — по полной цене, с накопленным купонным доходом.";

export const dateCell = (d) => h("span", { class: "my-date" }, fmtDate(d));
