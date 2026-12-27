// Индикаторы симулятора: окно выбора с поиском, настройки и подписи в углу графика. Расчёты — web/lib/terminal.js.

import { h, put } from "./dom.js";
import { fmtNum, parseNum } from "./format.js";
import { STYLE } from "./terminal-chart.js";

const KEY = "finserv.terminal.indicators";
const NAMES = {
  sma: ["SMA", "Скользящая средняя", "Средняя цена закрытия за период. Показывает направление без мелких колебаний."],
  ema: ["EMA", "Экспоненциальная средняя", "Средняя, где последние свечи весят больше. Поворачивает раньше обычной."],
  bands: ["Боллинджер", "Полосы Боллинджера", "Bollinger Bands. Средняя и коридор, который расширяется, когда цена скачет сильнее."],
  donchian: ["Дончиан", "Канал Дончиана", "Donchian. Самая высокая и самая низкая цена за период."],
  volume: ["Объём", "Объём торгов", "Volume. Сколько бумаг прошло за свечу."],
  rsi: ["RSI", "Индекс относительной силы", "От 0 до 100. Выше 70 рост был сильным, ниже 30 сильным было падение."],
  macd: ["MACD", "Схождение и расхождение средних", "Разница двух средних и её сигнальная линия."],
  stoch: ["Стохастик", "Стохастический осциллятор", "Stochastic. Где закрытие внутри размаха цен за период, от 0 до 100."],
  atr: ["ATR", "Средний истинный диапазон", "На сколько рублей цена обычно ходит за свечу. Помогает выбрать расстояние до стопа."],
};
const CYCLE = ["#E65100", "#7E57C2", "#089981", "#C2185B", "#5D4037", "#2962FF"];     // цвета следующих средних
const MAX = 12, MAX_PANES = 5;

/** onChange() — перерисовать график. T — web/lib/terminal.js. */
export function createIndicators({ T, onChange }) {
  let uid = 0, folded = matchMedia("(max-width: 700px)").matches, drawnFor = null, cells = [], cache = null;
  const make = (type, params = T.INDICATORS[type].params.map(([, v]) => v), colors = [...STYLE[type].colors], hidden = false) => ({ uid: ++uid, type, params, colors, hidden });
  let items = read() ?? [make("volume"), make("sma", [20], [CYCLE[0]]), make("sma", [50], [CYCLE[1]])];
  const dialog = h("dialog", { class: "tm-dialog", id: "tm-dialog", "aria-labelledby": "tm-dialog-title" });
  document.body.append(dialog);
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });

  function read() {
    try {
      const x = JSON.parse(localStorage.getItem(KEY));
      if (!Array.isArray(x)) return null;
      return x.filter((v) => Object.hasOwn(NAMES, v?.type) && T.validParams(v.type, v.params) && Array.isArray(v.colors) && v.colors.length === STYLE[v.type].colors.length
        && v.colors.every((q, i) => (STYLE[v.type].lines[i] ? /^#[0-9a-f]{6}$/i.test(q) : q === ""))).slice(0, MAX).map((v) => make(v.type, v.params, v.colors, Boolean(v.hidden)));
    } catch { return null; }
  }
  function changed() {
    try { localStorage.setItem(KEY, JSON.stringify(items.map(({ type, params, colors, hidden }) => ({ type, params, colors, hidden })))); } catch (e) { console.warn(e); }
    onChange();
  }
  const title = (x) => [NAMES[x.type][0], ...x.params.map((v) => fmtNum(v, Number.isInteger(v) ? 0 : 1))].join(" ");

  /** Ряды до текущей свечи; полный расчёт — один раз на данные и настройки. */
  function rows(data, n) {
    if (cache?.data !== data) cache = { data, rows: new Map() };
    return items.map((x) => {
      const key = `${x.type} ${x.params}`;
      if (!cache.rows.has(key)) cache.rows.set(key, T.INDICATORS[x.type].rows(data, x.params));
      return { ...x, rows: cache.rows.get(key).map((r) => r.slice(0, n)) };
    });
  }

  // ---------------------------------------------------------------- окно выбора и настройки

  function open(name, ...content) {
    put(dialog, h("div", { class: "tm-dialog-head" }, h("h3", { id: "tm-dialog-title" }, name), h("button", { type: "button", class: "tm-ic", "aria-label": "Закрыть", onclick: () => dialog.close() }, "×")), ...content);
    if (!dialog.open) dialog.showModal();
  }
  function add(type) {
    if (items.length >= MAX || (!STYLE[type].over && items.filter((x) => !STYLE[x.type].over).length >= MAX_PANES)) return `Больше не поместится: до ${MAX} индикаторов и до ${MAX_PANES} окон под графиком.`;
    const same = items.filter((x) => ["sma", "ema"].includes(x.type)).map((x) => x.colors[0]);
    const x = make(type, undefined, ["sma", "ema"].includes(type) ? [CYCLE.find((v) => !same.includes(v)) ?? CYCLE[0]] : undefined);
    items.push(x);
    changed();
    return `Добавлен ${title(x)}. Период и цвет меняются в подписи на графике.`;
  }
  function choose() {
    const note = h("p", { class: "hint", id: "tm-ind-note", role: "status" });
    const list = h("ul", { class: "tm-ind-list" });
    const search = h("input", { type: "search", id: "tm-ind-search", placeholder: "Поиск", "aria-label": "Поиск индикатора", autocomplete: "off" });
    const fill = () => {
      const s = search.value.trim().toLowerCase();
      const found = Object.entries(NAMES).filter(([, x]) => x.join(" ").toLowerCase().includes(s));
      put(list, found.length ? found.map(([type, [short, name, about]]) => {
        const n = items.filter((x) => x.type === type).length;
        return h("li", {}, h("button", { type: "button", "data-add": type, onclick: () => { note.textContent = add(type); fill(); list.querySelector(`[data-add="${type}"]`)?.focus(); } },
          h("b", {}, short === name ? name : `${name} (${short})`), h("small", {}, about), n ? h("span", {}, `на графике: ${n}`) : null));
      }) : h("li", { class: "hint" }, "Такого индикатора нет."));
    };
    search.addEventListener("input", fill);
    fill();
    open("Индикаторы", search, list, note);
    search.focus();
  }
  function settings(x) {
    const p = T.INDICATORS[x.type].params, st = STYLE[x.type];
    const nums = p.map(([, v], i) => h("input", { type: "text", inputmode: "decimal", id: `tm-set-${i}`, value: String(x.params[i] ?? v).replace(".", ","), autocomplete: "off" }));
    const colors = st.lines.map((name, i) => (name ? h("input", { type: "color", id: `tm-color-${i}`, value: x.colors[i] }) : null));
    const err = h("p", { class: "tm-set-error", role: "alert" });
    const row = (id, label, el) => h("div", { class: "tm-set" }, h("label", { for: id }, label), el);
    open(title(x), h("form", { novalidate: true, onsubmit: (e) => {
      e.preventDefault();
      const next = nums.map((el) => parseNum(el.value));
      if (!T.validParams(x.type, next)) { err.textContent = x.type === "macd" ? "Периоды: целые числа от 1 до 500, быстрая короче медленной." : x.type === "bands" ? "Период: целое число от 1 до 500. Отклонений: от 0,1 до 10." : "Период: целое число от 1 до 500."; return; }
      x.params = next;
      x.colors = colors.map((el) => el?.value ?? "");
      dialog.close();
      changed();
    } }, p.map(([name], i) => row(`tm-set-${i}`, name, nums[i])), colors.map((el, i) => el && row(`tm-color-${i}`, `Цвет: ${st.lines[i]}`, el)), err,
    h("div", { class: "tm-row" }, h("button", { type: "submit", class: "btn btn-sm btn-primary" }, "Применить"),
      h("button", { type: "button", class: "btn btn-sm btn-ghost", onclick: () => { p.forEach(([, v], i) => { nums[i].value = String(v); }); st.colors.forEach((v, i) => { if (colors[i]) colors[i].value = v; }); } }, "По умолчанию"))));
  }

  // ---------------------------------------------------------------- подписи на графике

  /** head — строка цены; строки индикаторов перестраиваются, только когда меняется их набор. */
  function legend(chart, head, shown) {
    const key = JSON.stringify([items, folded]);
    if (drawnFor?.chart === chart && drawnFor.key === key) return;
    drawnFor = { chart, key };
    const main = chart.legend(null), over = items.filter((x) => STYLE[x.type].over);
    const act = (x, name, label, sign, onclick) => h("button", { type: "button", class: "tm-ic", "data-act": name, "aria-label": `${label}: ${title(x)}`, title: label, onclick }, sign);
    const again = (x, name) => chart.legend(x.uid).querySelector(`[data-ind="${x.uid}"] [data-act="${name}"]`)?.focus();
    cells = [];
    const row = (x) => {
      const values = STYLE[x.type].colors.map((color) => h("span", { style: color ? { color } : null }));
      x.colors.forEach((color, i) => { if (color) values[i].style.color = color; });
      if (!x.hidden) cells.push([x.uid, values]);
      return h("div", { class: `tm-ind${x.hidden ? " is-off" : ""}`, "data-ind": x.uid, "data-type": x.type }, h("b", {}, title(x)), ...(x.hidden ? [] : values),
        h("span", { class: "tm-ind-acts" }, act(x, "hide", x.hidden ? "Показать" : "Скрыть", x.hidden ? "◌" : "◉", () => { x.hidden = !x.hidden; changed(); again(x, "hide"); }),
          T.INDICATORS[x.type].params.length ? act(x, "set", "Настройки", "⚙", () => settings(x)) : null,
          act(x, "drop", "Убрать", "×", () => { items = items.filter((v) => v !== x); changed(); document.querySelector('#tm-menu [data-k="indicators"]')?.focus(); })));
    };
    put(main, head, folded ? null : over.map(row), over.length ? h("button", { type: "button", class: "tm-fold", "aria-expanded": String(!folded), "aria-label": folded ? "Развернуть подписи индикаторов" : "Свернуть подписи индикаторов",
      onclick: () => { folded = !folded; legend(chart, head, shown); main.querySelector(".tm-fold").focus(); onChange(); } }, folded ? `⌄ ${over.length}` : "⌃") : null);
    for (const x of items) if (!STYLE[x.type].over) put(chart.legend(x.uid), row(x));
  }
  /** Значения на свече i. */
  function values(shown, i, digits) {
    for (const [id, els] of cells) {
      const x = shown.find((v) => v.uid === id);
      els.forEach((el, n) => {
        const v = x?.rows[n][i];
        el.textContent = !Number.isFinite(v) ? "—" : x.type === "volume" ? fmtNum(v, 0) : ["rsi", "stoch"].includes(x.type) ? fmtNum(v, 2) : fmtNum(v, digits);
      });
    }
  }
  return { rows, choose, legend, values };
}
