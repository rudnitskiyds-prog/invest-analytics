// Графики (Chart.js из web/vendor). Палитра фиксирована, цвет закреплён за сущностью,
// бенчмарк — серый пунктир, линии 2 px, одна ось Y, подписи осей с единицами.

import { h } from "./dom.js";
import { fmtDate, fmtMonth, fmtNum, fmtPct, fmtRub } from "./format.js";

// Палитра «Серо-голубой + небесный + крем»: первый цвет — графитовый (--deep), дальше — различимые по тону и яркости.
// серых тонов в палитре нет: серый закреплён за бенчмарком, линия фонда с ним не должна совпадать
// без жёлтого/оранжевого/песочного (плохо читаются на белом и сливаются между собой): графит, синий, красно-коралловый,
// зелёный, фиолетовый, небесный, бирюзовый, бордовый — разные по тону и яркости
const PALETTE = ["#3F4F5A", "#427194", "#D9645A", "#3F9B6F", "#7D5BA6", "#6FB3D8", "#1F9AA3", "#8C2F4B"];
const BENCH = "#8C98A1";   // --gray-3: бенчмарк — серый пунктир
// на узких экранах подписи оси X не должны налезать: не больше 4
const xTickLimit = (n) => (window.innerWidth < 600 ? 4 : n);

// Последовательная шкала (облако портфелей по Шарпу): от светлого к фирменному тёмному
const SEQ = ["#E8F0F6", "#CFDFEA", "#95B7D0", "#6F9AB8", "#427194", "#355B78", "#29465E"];

export const palette = () => PALETTE;
export const benchColor = () => BENCH;
export const seqBlue = () => SEQ;

// ---------------------------------------------------------------- цвет за сущностью

const registry = new Map();

/** Закрепить цвета за сущностями в заданном порядке (вызывается один раз при старте). */
export function registerEntities(names) {
  for (const n of names) if (!registry.has(n)) registry.set(n, registry.size);
}

export function colorOf(name, { bench = false } = {}) {
  if (bench) return benchColor();
  if (!registry.has(name)) registry.set(name, registry.size);
  return palette()[registry.get(name) % 8];
}

/** Цвета одного графика не совпадают: ряду с занятым цветом закрепляется следующий свободный (явные и бенчмарк не меняются). */
export function distinctColors(series) {
  const used = new Set(series.map((s) => s.color).filter(Boolean));
  return series.map((s) => {
    if (s.color || s.bench) return s.color ?? BENCH;
    let c = colorOf(s.name);
    for (let i = PALETTE.indexOf(c), k = 1; used.has(c) && k < PALETTE.length; k++) c = PALETTE[(i + k) % PALETTE.length];
    registry.set(s.name, PALETTE.indexOf(c));
    used.add(c);
    return c;
  });
}

// ---------------------------------------------------------------- тема

export function themeColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  return { text: v("--text"), muted: v("--text-muted"), grid: v("--chart-grid"), surface: v("--surface"), pos: v("--pos"), neg: v("--neg") };
}

const live = new Map(); // canvas → {chart, factory}

/** Отрисовать график (старый на том же canvas уничтожается). */
export function renderChart(canvas, factory) {
  live.get(canvas)?.chart.destroy();
  const chart = new window.Chart(canvas, factory());
  live.set(canvas, { chart, factory });
  return chart;
}

export function destroyChart(canvas) {
  live.get(canvas)?.chart.destroy();
  live.delete(canvas);
}

export function applyChartDefaults() {
  const C = window.Chart;
  if (!C) return false;
  C.defaults.font.family = '"Montserrat", system-ui, sans-serif';
  C.defaults.font.size = 12;
  C.defaults.animation = false;
  C.defaults.responsive = true;
  C.defaults.maintainAspectRatio = false;
  C.defaults.locale = "ru-RU";
  return true;
}

function axisTitle(text, t) {
  return { display: !!text, text, color: t.muted, font: { size: 12, weight: "500" } };
}

export function baseOptions({ legend = true } = {}) {
  const t = themeColors();
  return {
    color: t.text,
    plugins: {
      legend: {
        display: legend,
        position: "top",
        align: "start",
        labels: { color: t.text, boxWidth: 18, boxHeight: 2, padding: 12, font: { size: 12 } },
      },
      tooltip: {
        backgroundColor: "rgba(255,255,255,.98)",
        titleColor: t.text,
        bodyColor: t.text,
        borderColor: t.grid,
        borderWidth: 1,
        padding: 10,
        boxPadding: 4,
        usePointStyle: false,
      },
    },
  };
}

/** На узком экране легенда Chart.js съедает высоту графика — показываем компактную HTML-легенду. */
function htmlLegend(canvas, datasets) {
  const box = canvas.parentElement;
  let el = box.nextElementSibling;
  if (!el || !el.classList.contains("html-legend")) {
    if (!datasets.length) return;
    el = document.createElement("ul");
    el.className = "html-legend";
    el.setAttribute("aria-label", "Легенда");
    box.after(el);
  }
  el.replaceChildren(...datasets.map((d) => {
    const li = document.createElement("li");
    const sw = document.createElement("span");
    sw.className = "lg-line" + (d.borderDash?.length ? " dashed" : "");
    sw.style.borderColor = d.borderColor;
    li.append(sw, d.label);
    return li;
  }));
  el.hidden = !datasets.length;
}

// ---------------------------------------------------------------- линейный график по датам

const Y_FORMATS = {
  rub: { tick: (v) => fmtNum(v / 1e6, Math.abs(v) < 1e7 ? 1 : 0), tip: fmtRub },
  pct: { tick: (v) => `${fmtNum(v * 100, 0)} %`, tip: (v) => fmtPct(v, 1) },
  pct2: { tick: (v) => fmtPct(v, 2), tip: (v) => fmtPct(v, 2) },
  num: { tick: (v) => fmtNum(v, 0), tip: (v) => fmtNum(v, 1) },
  price: { tick: (v) => fmtNum(v, Math.max(0, priceDigits(v) - 1)), tip: (v) => fmtNum(v, priceDigits(v)) },
  money: { tick: (v) => fmtNum(v, Math.abs(v) < 10 ? 1 : 0), tip: (v) => `${fmtNum(v, 2)} ₽` },
};

/** Знаков после запятой для цены: дешёвые бумаги (VTBR) — больше знаков. */
export function priceDigits(v) {
  const a = Math.abs(v);
  if (a === 0 || !Number.isFinite(a)) return 2;
  if (a < 0.1) return 5;
  if (a < 1) return 4;
  if (a < 100) return 2;
  return 1;
}

/**
 * series: [{name, dates, values, bench?, color?}] — общий календарь строится объединением дат.
 * yFormat: rub | pct | num; yTitle — с единицами («Стоимость, млн ₽»).
 */
export function lineChart(canvas, { series, yTitle, yFormat = "num", log = false, fill = false, xDays = false, y2Title = null, y2Format = "num", plugins = [] }) {
  const all = new Set();
  series.forEach((s) => s.dates.forEach((d) => all.add(d)));
  const labels = [...all].sort();
  const fmt = Y_FORMATS[yFormat];
  const colors = distinctColors(series);
  return renderChart(canvas, () => {
    const t = themeColors();
    const datasets = series.map((s, i) => {
      const m = new Map(s.dates.map((d, i) => [d, s.values[i]]));
      const color = colors[i];
      return {
        label: s.name,
        data: labels.map((d) => (m.has(d) ? m.get(d) : null)),
        borderColor: color,
        backgroundColor: fill && /^#[0-9a-f]{6}$/i.test(color) ? `${color}33` : color,
        borderWidth: 2,
        borderDash: s.bench ? [6, 4] : [],
        pointRadius: labels.length === 1 ? 4 : 0,
        pointHoverRadius: 3,
        pointHitRadius: 4,
        spanGaps: true,
        tension: 0,
        fill: fill && !s.bench ? "origin" : false,
        yAxisID: s.axis === "right" ? "y2" : "y",   // вторая шкала справа (series[].axis = "right")
      };
    });
    const narrow = window.innerWidth < 600;
    htmlLegend(canvas, narrow && series.length >= 2 ? datasets : []);
    const opts = baseOptions({ legend: series.length >= 2 && !narrow });
    opts.interaction = { mode: "index", intersect: false };
    opts.plugins.tooltip.callbacks = {
      title: (items) => fmtDate(items[0]?.label),
      label: (it) => ` ${it.dataset.label}: ${(it.dataset.yAxisID === "y2" ? Y_FORMATS[y2Format] : fmt).tip(it.parsed.y)}`,
    };
    opts.scales = {
      x: {
        type: "category",
        title: axisTitle("Дата", t),
        grid: { display: false },
        border: { color: t.grid },
        ticks: {
          color: t.muted,
          autoSkip: true,
          maxTicksLimit: xTickLimit(8),
          maxRotation: 0,
          minRotation: 0,
          callback(v) {
            const d = this.getLabelForValue(v);
            return xDays ? fmtDate(d).slice(0, 5) : fmtMonth(d);
          },
        },
      },
      y: {
        type: log ? "logarithmic" : "linear",
        beginAtZero: fill && !log,
        title: axisTitle(yTitle, t),
        grid: { color: t.grid },
        border: { display: false },
        ticks: {
          color: t.muted,
          maxTicksLimit: 8,
          callback: (v) => {
            const x = Number(v);
            if (log) {
              // на лог. шкале подписываем только «круглые» значения 1–2–5
              const m = x / 10 ** Math.floor(Math.log10(Math.abs(x)));
              if (![1, 2, 5].includes(Math.round(m * 1000) / 1000)) return "";
            }
            return fmt.tick(x);
          },
        },
      },
    };
    if (series.some((s) => s.axis === "right")) {
      const f2 = Y_FORMATS[y2Format];
      opts.scales.y2 = {
        type: "linear", position: "right", title: axisTitle(y2Title, t), grid: { display: false }, border: { display: false },
        ticks: { color: t.muted, maxTicksLimit: 8, callback: (v) => f2.tick(Number(v)) },
      };
    }
    return { type: "line", data: { labels, datasets }, options: opts, plugins };
  });
}

// ---------------------------------------------------------------- японские свечи

const fmtVolume = (v) => {
  const [k, unit] = v >= 1e9 ? [1e9, " млрд"] : v >= 1e6 ? [1e6, " млн"] : v >= 1e3 ? [1e3, " тыс."] : [1, ""];
  return `${fmtNum(v / k, k > 1 && v / k < 10 ? 1 : 0)}${unit}`;
};

/**
 * Свечи на плавающих столбцах: тень low–high, тело open–close. candles — результат aggregateCandles (web/lib).
 * Объём — отдельным графиком на volCanvas (одна ось Y на график); null — объёма нет.
 */
export function candleChart(canvas, volCanvas, { candles: k, step, yTitle, volTitle, plugins = [] }) {
  const title = (i) => (step === "D" ? fmtDate(k.dates[i]) : `${fmtDate(k.from[i])} — ${fmtDate(k.dates[i])}`);
  const price = (v) => Y_FORMATS.price.tip(v);
  // одинаковая ширина оси Y — чтобы объём стоял ровно под свечами
  const afterFit = (s) => { s.width = Math.max(s.width, 76); };
  const bars = { grouped: false, minBarLength: 1 };
  const make = (target, { datasets, y, yText, xTicks, label, extra }) => renderChart(target, () => {
    const t = themeColors();
    const colors = k.dates.map((_, i) => (k.close[i] >= k.open[i] ? t.pos : t.neg));
    const opts = baseOptions({ legend: false });
    opts.interaction = { mode: "index", intersect: false };
    opts.plugins.tooltip.filter = (it) => it.datasetIndex === 0;
    opts.plugins.tooltip.displayColors = false;
    opts.plugins.tooltip.callbacks = { title: (items) => (items.length ? title(items[0].dataIndex) : ""), label };
    opts.scales = {
      x: {
        type: "category", offset: true, grid: { display: false }, border: { color: t.grid },
        ticks: {
          display: xTicks, color: t.muted, autoSkip: true, maxTicksLimit: xTickLimit(8), maxRotation: 0, minRotation: 0,
          callback(v) {
            const d = this.getLabelForValue(v);
            return step === "D" ? fmtDate(d).slice(0, 5) : fmtMonth(d);
          },
        },
      },
      y: { ...y, afterFit, title: axisTitle(yText, t), grid: { color: t.grid }, border: { display: false } },
    };
    opts.scales.y.ticks = { color: t.muted, ...y.ticks };
    return {
      type: "bar",
      data: { labels: k.dates, datasets: datasets.map((d) => ({ ...bars, ...d, backgroundColor: colors })) },
      options: opts,
      ...extra,
    };
  });
  htmlLegend(canvas, []);
  make(canvas, {
    // первым — тело (по нему строится подсказка), тень той же краской под ним
    datasets: [
      { data: k.dates.map((_, i) => [k.open[i], k.close[i]]), categoryPercentage: 0.9, barPercentage: 0.8, maxBarThickness: 14 },
      { data: k.dates.map((_, i) => [k.low[i], k.high[i]]), barThickness: 1 },
    ],
    y: { beginAtZero: false, ticks: { maxTicksLimit: 8, callback: (v) => Y_FORMATS.price.tick(Number(v)) } },
    yText: yTitle,
    xTicks: true,
    label: (it) => {
      const i = it.dataIndex;
      return [`Открытие: ${price(k.open[i])}`, `Максимум: ${price(k.high[i])}`, `Минимум: ${price(k.low[i])}`, `Закрытие: ${price(k.close[i])}`];
    },
    extra: { plugins },
  });
  if (!volCanvas) return;
  make(volCanvas, {
    datasets: [{ data: k.volume.map((v) => (Number.isFinite(v) ? v : null)), categoryPercentage: 0.9, barPercentage: 0.8, maxBarThickness: 14 }],
    y: { beginAtZero: true, ticks: { maxTicksLimit: 3, callback: (v) => fmtVolume(Number(v)) } },
    yText: volTitle,
    xTicks: false,
    label: (it) => `Объём: ${fmtVolume(it.parsed.y)}`,
  });
}

// ---------------------------------------------------------------- столбцы

/**
 * labels — подписи оси X. Один ряд задаётся name и values, несколько — series с name, values и color.
 * muted — индексы столбцов приглушённого цвета (например, будущие купоны).
 */
export function barChart(canvas, { labels, values, name, series = null, yTitle, xTitle = "", yFormat = "num", muted = [],
  stacked = false, horizontal = false }) {
  const fmt = Y_FORMATS[yFormat];
  const mutedSet = new Set(muted);
  const rows = series || [{ name, values }];
  const colors = distinctColors(rows);
  return renderChart(canvas, () => {
    const t = themeColors();
    const datasets = rows.map((s, i) => {
      const color = colors[i];
      return {
        label: s.name,
        data: s.values,
        backgroundColor: mutedSet.size ? s.values.map((_, i) => (mutedSet.has(i) ? `${color}66` : color)) : color,
        borderColor: color,
        borderWidth: mutedSet.size ? s.values.map((_, i) => (mutedSet.has(i) ? 1 : 0)) : 0,
        maxBarThickness: 36,
        skipNull: true,
      };
    });
    const narrow = window.innerWidth < 600;
    if (series) htmlLegend(canvas, narrow ? datasets : []);
    const opts = baseOptions({ legend: !!series && !narrow });
    const categoryAxis = horizontal ? "y" : "x";
    const valueAxis = horizontal ? "x" : "y";
    opts.indexAxis = categoryAxis;
    opts.plugins.tooltip.callbacks = {
      title: (items) => String(items[0]?.label ?? ""),
      label: (it) => ` ${it.dataset.label}: ${fmt.tip(it.parsed[valueAxis])}${mutedSet.has(it.dataIndex) ? " (ожидается)" : ""}`,
    };
    opts.scales = {
      [categoryAxis]: {
        title: axisTitle(xTitle, t),
        stacked,
        grid: { display: false },
        border: { color: t.grid },
        ticks: { color: t.muted, autoSkip: !horizontal, maxTicksLimit: xTickLimit(14), maxRotation: 0, minRotation: 0 },
      },
      [valueAxis]: {
        title: axisTitle(yTitle, t),
        stacked,
        grid: { color: t.grid },
        border: { display: false },
        beginAtZero: true,
        ticks: { color: t.muted, maxTicksLimit: 6, callback: (v) => fmt.tick(Number(v)) },
      },
    };
    return {
      type: "bar",
      data: { labels, datasets },
      options: opts,
    };
  });
}

// ---------------------------------------------------------------- тепловая шкала таблиц

function mix(c1, c2, t) {
  const p = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const a = p(c1);
  const b = p(c2);
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(",")})`;
}

/** Цвет ячейки тепловой карты доходностей: зелёный — рост, красный — снижение; lim — модуль крайнего значения. */
export function heatStyle(v, lim) {
  const NEG = "#E39A92";   // приглушённый коралловый
  const POS = "#7DB79B";   // приглушённый зелёный; тёмный текст на обоих — контраст ≥ 4,5
  const MID = "#F1F3F6";
  const t = Math.min(1, Math.abs(v) / (lim || 1));
  return { background: mix(MID, v < 0 ? NEG : POS, t), color: "var(--text)" };
}

// ---------------------------------------------------------------- тепловая карта корреляций

const CORR_WHITE = 0.68;   // с этого значения текст белый (фон ≥ 70 % тёмного конца шкалы)

/** Цвет ячейки: 0 — нейтральный, +1 — тёмный конец шкалы SEQ, отрицательные — коралловый. Шкала с «ступенькой» на
 *  пороге белого текста: до него фон светлее 50 % (тёмный текст ≥ 4,4:1), после — от 70 % (белый текст ≥ 4,5:1). */
function corrColor(c) {
  const a = Math.min(1, Math.abs(c));
  const pct = c < 0 ? a * 100 : a < CORR_WHITE ? a / CORR_WHITE * 50 : 70 + (a - CORR_WHITE) / (1 - CORR_WHITE) * 30;
  return `color-mix(in srgb, ${c >= 0 ? SEQ.at(-1) : "var(--rose, #E39A92)"} ${Math.round(pct)}%, var(--gray-2, #E9ECEF))`;
}

/** keys — строки и столбцы (столбцы пронумерованы), name(key) — подпись строки, value(i, j) — корреляция. */
export function corrTable(keys, name, value, corner) {
  return h("div", { class: "hm-scroll", tabindex: "0", role: "region", "aria-label": "Матрица корреляций" },
    h("table", { class: "heatmap" },
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, h("span", { class: "sr-only" }, corner)),
        keys.map((k, j) => h("th", { scope: "col", title: name(k) }, String(j + 1))))),
      h("tbody", {}, keys.map((a, i) => h("tr", {},
        h("th", { scope: "row" }, h("span", { class: "hm-n" }, String(i + 1)), name(a)),
        keys.map((b, j) => {
          const c = value(i, j);
          const ok = Number.isFinite(c);
          return h("td", { style: ok ? `background:${corrColor(c)}` : null, class: ok && c >= CORR_WHITE ? "hm-dark" : null },
            ok ? fmtNum(c, 2) : "—");
        }))))));
}
