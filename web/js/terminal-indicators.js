// Индикаторы симулятора: окно выбора с поиском, настройки и подписи в углу графика. Расчёты — web/lib/terminal.js.

import { h, put } from "./dom.js";
import { parseNum } from "./format.js";
import { indicatorText, STYLE } from "./terminal-chart.js";

const KEY = "finserv.terminal.indicators";
const NAMES = {
  sma: ["SMA", "Скользящая средняя", "Средняя цена закрытия за период. Показывает направление без мелких колебаний."],
  ema: ["EMA", "Экспоненциальная средняя", "Средняя, где последние свечи весят больше. Поворачивает раньше обычной."],
  wma: ["WMA", "Взвешенная средняя", "Средняя, где вес свечи растёт к последней равномерно."],
  hma: ["HMA", "Средняя Халла", "Hull. Гладкая средняя с малым запаздыванием."],
  vwap: ["VWAP", "Средняя цена по объёму", "По какой цене в среднем прошли сделки. Отсчёт заново: внутри дня каждый день, на дневных свечах каждый месяц, на недельных и месячных каждый год."],
  bands: ["Боллинджер", "Полосы Боллинджера", "Bollinger Bands. Средняя и коридор, который расширяется, когда цена скачет сильнее."],
  keltner: ["Кельтнер", "Канал Кельтнера", "Keltner. Средняя и коридор по ATR."],
  donchian: ["Дончиан", "Канал Дончиана", "Donchian. Самая высокая и самая низкая цена за период."],
  ichimoku: ["Ишимоку", "Облако Ишимоку", "Ichimoku. Две средние линии, облако, сдвинутое на 26 свечей вперёд, и цена, сдвинутая назад."],
  sar: ["SAR", "Параболик", "Parabolic SAR. Точки под ценой при росте и над ценой при падении."],
  supertrend: ["Supertrend", "Супертренд", "Линия на расстоянии нескольких ATR от цены, меняет сторону при развороте."],
  volume: ["Объём", "Объём торгов", "Volume. Сколько бумаг прошло за свечу."],
  rsi: ["RSI", "Индекс относительной силы", "От 0 до 100. Выше 70 рост был сильным, ниже 30 сильным было падение."],
  macd: ["MACD", "Схождение и расхождение средних", "Разница двух средних и её сигнальная линия."],
  stoch: ["Стохастик", "Стохастический осциллятор", "Stochastic. Где закрытие внутри размаха цен за период, от 0 до 100."],
  adx: ["ADX", "Индекс направленного движения", "DMI. Сила тренда без учёта стороны; линии +DI и −DI показывают, чья сторона сильнее."],
  cci: ["CCI", "Индекс товарного канала", "Насколько цена отошла от своей средней. Обычные границы −100 и 100."],
  williams: ["%R", "Процентный диапазон Уильямса", "Williams %R. Где закрытие внутри размаха цен, от −100 до 0."],
  mfi: ["MFI", "Индекс денежного потока", "Money Flow. Похож на RSI, но учитывает объём."],
  obv: ["OBV", "Балансовый объём", "On Balance Volume. Объём прибавляется в дни роста и вычитается в дни падения. Важно направление, а не само число."],
  ad: ["A/D", "Накопление и распределение", "Accumulation/Distribution. Объём прибавляется, если свеча закрылась ближе к максимуму, и вычитается, если ближе к минимуму."],
  cho: ["CHO", "Осциллятор Чайкина", "Chaikin Oscillator. Разница быстрой и медленной средней от A/D. Выше нуля сильнее покупатели."],
  momentum: ["Momentum", "Моментум", "На сколько рублей цена изменилась за период."],
  roc: ["ROC", "Скорость изменения цены", "Rate of Change. На сколько процентов цена изменилась за период."],
  ao: ["AO", "Чудесный осциллятор", "Awesome Oscillator Билла Уильямса. Разница двух средних от середины свечи."],
  atr: ["ATR", "Средний истинный диапазон", "На сколько рублей цена обычно ходит за свечу. Помогает выбрать расстояние до стопа."],
};
/** Когда индикатору верить, а когда он ошибается. */
const TIPS = {
  sma: "Запаздывает: разворот показывает, когда часть движения уже прошла. В боковике даёт много ложных пересечений. На недельных свечах удобны периоды 26 и 52: полгода и год. На дневных год теперь длиннее 252 свечей: с 2025 года торгуют и в выходные.",
  ema: "Реагирует быстрее SMA, поэтому чаще ошибается на случайных скачках. Подходит для коротких периодов.",
  wma: "Быстрее SMA, но в боковике тоже даёт ложные пересечения. Смотрите ещё и на наклон линии.",
  hma: "Поворачивает почти без задержки, зато может развернуться на обычном откате. Сверяйте с длинной средней.",
  vwap: "Полезнее всего внутри дня. В начале нового отсчёта данных мало, линия прыгает.",
  bands: "Сужение полос предупреждает о сильном движении, но не говорит, в какую сторону. В сильном тренде цена может долго идти вдоль полосы, касание само по себе не разворот.",
  keltner: "Выход за канал в тренде часто означает продолжение, а в боковике возврат к средней. Сначала определите, что сейчас на рынке, например по ADX.",
  donchian: "Ловит начало больших движений, но в боковике много ложных пробоев. Пробой на большом объёме надёжнее, но и он бывает ложным.",
  ichimoku: "Рассчитан на тренд. Когда цена внутри облака, ясного сигнала нет.",
  sar: "Работает в тренде. В боковике точки постоянно меняют сторону и дают убыточные сигналы.",
  supertrend: "Работает в тренде. В боковике часто переключается, а при развороте отдаёт часть прибыли.",
  volume: "Большой объём делает пробой и разворот надёжнее, но не гарантирует их. В выходные сделок мало, такие сигналы проверяйте в будний день.",
  rsi: "Лучше работает в боковике. В сильном тренде может долго стоять выше 70 или ниже 30. Расхождению с ценой верьте меньше, если ADX высокий и растёт.",
  macd: "На дневных и недельных свечах надёжнее, чем внутри дня. Границ у него нет: высокий столбик говорит о силе движения, а не о том, что цена слишком высока.",
  stoch: "Лучше работает в боковике, в тренде много ложных сигналов. Ждите выхода из зоны выше 80 или ниже 20, а не входа в неё, и сверяйте с RSI.",
  adx: "Выше 25 обычно говорят о тренде, ниже 20 о боковике. Пересечение +DI и −DI без роста ADX часто ложное. Сторону движения сам ADX не показывает.",
  cci: "В тренде может долго оставаться за границами 100 и −100. Выход за границу не означает разворот.",
  williams: "Это стохастик без сглаживания, поэтому шума больше. В тренде часто застревает у края.",
  mfi: "Учитывает объём, поэтому полезен рядом с RSI. На бумагах с редкими сделками и в выходные ненадёжен.",
  obv: "Смотрите, подтверждает ли он движение цены. Цена на новом минимуме, а OBV нет: падение не поддержано объёмом. Один день с огромным объёмом надолго сдвигает линию.",
  ad: "Расхождение с ценой намекает на разворот, но не говорит когда. Смотрит только внутрь свечи и не видит разрывов между днями, например дивидендного гэпа.",
  cho: "Пересечение нуля подтверждает расхождение A/D с ценой. Сам по себе даёт много ложных сигналов: высокий пик бывает и при ложном пробое.",
  momentum: "Сильно зависит от выбранного периода. Дивидендный гэп выглядит для него как падение.",
  roc: "Удобен, чтобы сравнивать бумаги с разной ценой. Дивидендный гэп выглядит для него как падение.",
  ao: "Это разница двух средних, поэтому запаздывает. В боковике часто пересекает ноль без толку.",
  atr: "Направления не показывает, только размах. После резкого дня остаётся высоким ещё много свечей.",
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
      return x.filter((v) => Object.hasOwn(NAMES, v?.type) && !T.paramsError(v.type, v.params) && Array.isArray(v.colors) && v.colors.length === STYLE[v.type].colors.length
        && v.colors.every((q, i) => (STYLE[v.type].lines[i] ? /^#[0-9a-f]{6}$/i.test(q) : q === ""))).slice(0, MAX).map((v) => make(v.type, v.params, v.colors, Boolean(v.hidden)));
    } catch { return null; }
  }
  let own = null;      // набор человека, пока на графике набор урока
  /** Набор урока [[type, params]] или null — вернуть свой. */
  function use(set) {
    if (set) own ??= items;
    if (set) items = set.map(([type, params], i) => make(type, params, STYLE[type].cycle ? [CYCLE[i % CYCLE.length]] : undefined));
    else if (own) [items, own] = [own, null];
  }
  function changed() {
    if (!own) try { localStorage.setItem(KEY, JSON.stringify(items.map(({ type, params, colors, hidden }) => ({ type, params, colors, hidden })))); } catch (e) { console.warn(e); }
    onChange();
  }
  const title = (x) => [NAMES[x.type][0], ...x.params.map((v) => String(v).replace(".", ","))].join(" ");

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
    const same = items.filter((x) => STYLE[x.type].cycle).map((x) => x.colors[0]);
    const x = make(type, undefined, STYLE[type].cycle ? [CYCLE.find((v) => !same.includes(v)) ?? CYCLE[0]] : undefined);
    items.push(x);
    changed();
    return `Добавлен ${title(x)}. Период и цвет меняются в подписи на графике.`;
  }
  function choose() {
    const note = h("p", { class: "hint", id: "tm-ind-note", role: "status" });
    const list = h("ul", { class: "tm-ind-list" });
    const search = h("input", { type: "search", id: "tm-ind-search", placeholder: "Поиск", "aria-label": "Поиск индикатора", autocomplete: "off" });
    const opened = new Set();
    const fill = () => {
      const s = search.value.trim().toLowerCase();
      const found = Object.entries(NAMES).filter(([, x]) => x.join(" ").toLowerCase().includes(s));
      put(list, found.length ? found.map(([type, [short, name, about]]) => {
        const n = items.filter((x) => x.type === type).length;
        return h("li", {}, h("button", { type: "button", "data-add": type, onclick: () => { note.textContent = add(type); fill(); list.querySelector(`[data-add="${type}"]`)?.focus(); } },
          h("b", {}, short === name ? name : `${name} (${short})`), h("small", {}, about), n ? h("span", {}, `на графике: ${n}`) : null),
          h("details", { open: opened.has(type), ontoggle: (e) => (e.target.open ? opened.add(type) : opened.delete(type)) }, h("summary", { "aria-label": `${name}: когда верить, а когда нет` }, "Когда верить, а когда нет"), h("p", {}, TIPS[type])));
      }) : h("li", { class: "hint" }, "Такого индикатора нет."));
    };
    search.addEventListener("input", fill);
    fill();
    open("Индикаторы", own ? h("p", { class: "hint" }, "Сейчас на графике набор урока. Ваш набор вернётся, когда вы начнёте другую игру.") : null, search, list, note);
    search.focus();
  }
  function settings(x) {
    const p = T.INDICATORS[x.type].params, st = STYLE[x.type];
    const nums = p.map(([, v], i) => h("input", { type: "text", inputmode: "decimal", id: `tm-set-${i}`, value: String(x.params[i] ?? v).replace(".", ","), autocomplete: "off" }));
    const colors = st.lines.map((name, i) => (name ? h("input", { type: "color", id: `tm-color-${i}`, value: x.colors[i] }) : null));
    const err = h("p", { class: "tm-set-error", role: "alert" });
    const row = (id, label, el) => h("div", { class: "tm-set" }, h("label", { for: id }, label), el);
    open(title(x), h("p", { class: "hint", id: "tm-ind-tip" }, TIPS[x.type]), h("form", { novalidate: true, onsubmit: (e) => {
      e.preventDefault();
      const next = nums.map((el) => parseNum(el.value));
      err.textContent = T.paramsError(x.type, next) ?? "";
      if (err.textContent) return;
      x.params = next;
      x.colors = colors.map((el) => el?.value ?? "");
      dialog.close();
      changed();
    } }, p.map(([name], i) => row(`tm-set-${i}`, name, nums[i])), colors.map((el, i) => el && row(`tm-color-${i}`, `Цвет: ${st.lines[i]}`, el)), err,
    h("div", { class: "tm-row" }, h("button", { type: "submit", class: "btn btn-sm btn-primary" }, "Применить"),
      h("button", { type: "button", class: "btn btn-sm btn-ghost", onclick: () => { p.forEach(([, v], i) => { nums[i].value = String(v).replace(".", ","); }); st.colors.forEach((v, i) => { if (colors[i]) colors[i].value = v; }); } }, "По умолчанию"))));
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
          STYLE[x.type].colors.some(Boolean) || T.INDICATORS[x.type].params.length ? act(x, "set", "Настройки", "⚙", () => settings(x)) : null,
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
        const st = STYLE[x.type], v = x.rows[n][i - (st.shift?.[n] ?? 0)];
        el.textContent = Number.isFinite(v) ? indicatorText(x.type, v, digits) : st.split ? "" : "—";
      });
    }
  }
  return { rows, choose, legend, values, use };
}
