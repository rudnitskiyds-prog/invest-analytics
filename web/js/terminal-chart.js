// График симулятора: свечи до текущей, индикаторы, уровни сделок и рисование (Lightweight Charts из web/vendor).

import { priceDigits, themeColors } from "./charts.js";
import { h } from "./dom.js";
import { fmtNum } from "./format.js";

const loadLib = () => import("../vendor/lightweight-charts.min.js").then(() => window.LightweightCharts);
const ts = (d) => Date.parse(d.length > 10 ? `${d.replace(" ", "T")}:00Z` : `${d}T00:00:00Z`) / 1000;
const BARS = 90;     // свечей на экране в начале
const DRAW = "#29333A";
const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const HIST = ["#26A69A", "#B2DFDB", "#FF5252", "#FFCDD2"];     // гистограмма MACD: выше нуля растёт и падает, ниже нуля падает и растёт
/**
 * Вид индикаторов: over — поверх цены, иначе своё окно; lines — подписи линий (null — столбцы); digits — знаков после запятой (нет — как у цены),
 * fill — заливка между линиями (cloud — двумя цветами), marks — уровни с заливкой, zero — линия нуля, dots — точками,
 * split — одна линия, меняющая цвет, shift — сдвиг линий в свечах, big — крупные числа в млн и млрд.
 */
const BAND = (color) => ({ over: true, lines: ["Средняя", "Верхняя", "Нижняя"], colors: ["#E65100", color, color], fill: [1, 2] });
const MEAN = { over: true, lines: ["Линия"], colors: ["#2962FF"], cycle: true };
export const STYLE = {
  volume: { over: true, lines: [null], colors: [""], digits: 0 },
  sma: MEAN, ema: MEAN, wma: MEAN, hma: MEAN,
  vwap: { over: true, lines: ["Линия"], colors: ["#1565C0"] },
  bands: BAND("#2962FF"), keltner: BAND("#7E57C2"), donchian: BAND("#0E7C9B"),
  ichimoku: { over: true, lines: ["Тенкан", "Киджун", "Сенкоу A", "Сенкоу B", "Чикоу"], colors: ["#2962FF", "#B71C1C", "#43A047", "#D9534F", "#7E57C2"], fill: [2, 3], cloud: true, shift: [0, 0, 25, 25, -25] },
  sar: { over: true, lines: ["Точки"], colors: ["#2962FF"], dots: true },
  supertrend: { over: true, lines: ["Рост", "Падение"], colors: ["#2E7D32", "#C62828"], split: true },
  rsi: { lines: ["RSI"], colors: ["#7E57C2"], marks: [30, 70], digits: 2 },
  macd: { lines: [null, "MACD", "Сигнальная"], colors: ["", "#2962FF", "#E65100"] },
  stoch: { lines: ["%K", "%D"], colors: ["#2962FF", "#E65100"], marks: [20, 80], digits: 2 },
  adx: { lines: ["ADX", "+DI", "−DI"], colors: ["#C2185B", "#2962FF", "#E65100"], digits: 2 },
  cci: { lines: ["CCI"], colors: ["#2962FF"], marks: [-100, 100], digits: 2 },
  williams: { lines: ["%R"], colors: ["#7E57C2"], marks: [-80, -20], digits: 2 },
  mfi: { lines: ["MFI"], colors: ["#7E57C2"], marks: [20, 80], digits: 2 },
  obv: { lines: ["OBV"], colors: ["#2962FF"], digits: 0, big: true },
  ad: { lines: ["A/D"], colors: ["#2962FF"], digits: 0, big: true },
  cho: { lines: ["Осциллятор"], colors: ["#089981"], zero: true, digits: 0, big: true },
  momentum: { lines: ["Momentum"], colors: ["#2962FF"], zero: true },
  roc: { lines: ["ROC"], colors: ["#2962FF"], zero: true, digits: 2 },
  ao: { lines: [null], colors: [""], zero: true, signless: true },
  atr: { lines: ["ATR"], colors: ["#B71C1C"] },
};
const AHEAD = 27;       // свечей места справа, когда облако Ишимоку уходит вперёд
/** Значение индикатора строкой; digits — знаков у цены. */
export function indicatorText(type, v, digits) {
  const st = STYLE[type], a = Math.abs(v);
  if (st.big && a >= 1e6) return a >= 1e9 ? `${fmtNum(v / 1e9, 1)} млрд` : `${fmtNum(v / 1e6, 0)} млн`;
  return fmtNum(v, st.digits ?? digits);
}
/** Времена n свечей после последней: только для облака, настоящие даты будущего не раскрываем. */
function future(last, n, tf) {
  const out = [];
  for (let t = last; out.length < n;) {
    t += { 10: 600, 60: 3600, D: 86400, W: 7 * 86400, M: 30.44 * 86400 }[tf];
    if (tf !== "D" || ![0, 6].includes(new Date(t * 1000).getUTCDay())) out.push(Math.round(t));
  }
  return out;
}

/** Заливка позади линий; path({chart, series}) → [[цвет, точки [x, y]], …]. */
function shade(path) {
  let at = null;
  const view = { zOrder: () => "bottom", renderer: () => ({ draw: (target) => target.useBitmapCoordinateSpace(({ context: x, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
    for (const [color, pts] of at ? path(at) : []) {
      x.beginPath();
      for (const [a, b] of pts) x.lineTo(a * hr, b * vr);
      x.fillStyle = color;
      x.fill();
    }
  }) }) };
  return { attached: (p) => { at = p; }, detached: () => { at = null; }, paneViews: () => [view] };
}

/**
 * → {draw(k, opts), legend(uid | null), zoom(f), tool(mode), level(price), clearDrawings(), destroy()}. k — свечи до текущей.
 * opts: {items, tf, markers: [{date, position, shape, color, text}], levels: [{price, title, color}]}.
 * items — индикаторы [{uid, type, colors, hidden, rows}]: каждый осциллятор в своём окне под ценой, окна делят время и перекрестие.
 * legend — место для подписи в углу окна индикатора (null и индикаторы поверх цены — окно цены).
 * nameOf(дата) — подпись времени; blind — не показывать даты; drawings — сохранённые рисунки
 * {type: 'level', price} | {type: 'trend' | 'fib', a, b}, точка — {date, price}; onDrawn(список | 'second'); onHover(i | null).
 */
export async function terminalChart(box, { nameOf, blind, drawings = [], onHover, onDrawn }) {
  const L = await loadLib();
  const c = themeColors();
  let k = { dates: [] }, times = [], step = null, mode = null, first = null, digits = 2, active = null, ahead = [];
  const panes = new Map();      // uid окна (null — цена) → {chart, el, legend}
  const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
  const num = (d) => ({ type: "custom", minMove: 0.00001, formatter: (v) => fmtNum(v, d) });

  function addPane(uid) {
    const el = h("div", { class: `tm-pane${uid === null ? " tm-pane-main" : ""}` }), mount = h("div", { class: "tm-canvas" }), legend = h("div", { class: "tm-legend" });
    el.append(mount, legend);
    box.append(el);
    const made = L.createChart(mount, {
      autoSize: true,
      layout: { background: { color: c.surface }, textColor: c.muted, fontFamily: '"Montserrat", system-ui, sans-serif', attributionLogo: uid === null },
      grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
      rightPriceScale: { borderColor: c.grid, minimumWidth: 80, scaleMargins: uid === null ? { top: 0.1, bottom: 0.22 } : { top: 0.18, bottom: 0.08 } },
      timeScale: { borderColor: c.grid, rightOffset: 6, minBarSpacing: 0.5, secondsVisible: false, ...(blind ? { tickMarkFormatter: () => "" } : {}) },
      crosshair: { mode: L.CrosshairMode.Normal },
      handleScroll: { vertTouchDrag: false },     // вертикальный жест пальцем отдаём странице
      localization: { locale: "ru-RU", timeFormatter: (t) => { const i = times.indexOf(t); return i < 0 ? "" : nameOf(k.dates[i]); } },
    });
    const pane = { uid, el, legend, chart: made, series: null };
    panes.set(uid, pane);
    const others = () => [...panes.values()].filter((x) => x !== pane);
    // горизонталь перекрестия — только в окне под курсором, вертикаль — во всех
    const horz = (x, on) => x.chart.applyOptions({ crosshair: { horzLine: { visible: on, labelVisible: on } } });
    el.addEventListener("pointerenter", () => { active = pane; horz(pane, true); for (const x of others()) horz(x, false); });
    el.addEventListener("pointerleave", () => { for (const x of others()) x.chart.clearCrosshairPosition(); onHover(null); });
    made.subscribeCrosshairMove((p) => {
      if (active !== pane) return;
      const i = p.point && p.logical != null ? Math.round(p.logical) : -1;
      for (const x of others()) k.dates[i] && x.series ? x.chart.setCrosshairPosition(0, p.time, x.series) : x.chart.clearCrosshairPosition();
      onHover(k.dates[i] ? i : null);
    });
    made.timeScale().subscribeVisibleLogicalRangeChange((r) => {
      if (!r || (active ? active !== pane : uid !== null)) return;
      for (const x of others()) follow(x.chart, r);
    });
    return pane;
  }
  function follow(to, r) {
    const now = to.timeScale().getVisibleLogicalRange();
    if (!now || Math.abs(now.from - r.from) + Math.abs(now.to - r.to) > 0.01) to.timeScale().setVisibleLogicalRange(r);
  }

  /** Диапазон всем окнам сразу: библиотека применяет его с задержкой, а курсор мог остаться в другом окне. */
  function show(r) { for (const x of panes.values()) x.chart.timeScale().setVisibleLogicalRange(r); }

  const main = addPane(null), chart = main.chart;
  const line = (color, more = {}) => chart.addLineSeries({ ...quiet, color, lineWidth: 2, ...more });
  const candles = main.series = chart.addCandlestickSeries({ upColor: c.pos, downColor: c.neg, borderUpColor: c.pos, borderDownColor: c.neg, wickUpColor: c.pos, wickDownColor: c.neg,
    priceFormat: { type: "custom", minMove: 0.00001, formatter: (v) => (v < 0 ? "" : fmtNum(v, digits)) } });
  const drawn = new Map();      // uid → {type, pane, series, fill}

  function addItem({ uid, type }) {
    const st = STYLE[type], pane = st.over ? main : addPane(uid), at = pane.chart;
    const fmt = { type: "custom", minMove: 0.00001, formatter: (v) => (st.marks ? fmtNum(v, 0) : indicatorText(type, v, digits)) };
    const series = st.lines.map((name) => {
      if (type === "volume") return at.addHistogramSeries({ ...quiet, priceScaleId: "volume", priceFormat: num(0) });
      if (!name) return at.addHistogramSeries({ ...quiet, priceFormat: fmt });
      return at.addLineSeries({ ...quiet, lineWidth: st.over || st.lines.length > 1 ? 1.5 : 2, lastValueVisible: true, ...(st.dots ? { lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 1.5 } : {}), ...(st.over ? {} : { priceFormat: fmt }),
        ...(st.marks ? { autoscaleInfoProvider: (base) => { const r = base()?.priceRange; return { priceRange: { minValue: Math.min(r?.minValue ?? st.marks[0], st.marks[0] - 5), maxValue: Math.max(r?.maxValue ?? st.marks[1], st.marks[1] + 5) } }; } } : {}) });
    });
    if (type === "volume") at.priceScale("volume").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    if (!st.over) pane.series = series[0];
    for (const price of st.marks ?? (st.zero ? [0] : [])) series[0].createPriceLine({ price, color: c.muted, lineWidth: 1, lineStyle: L.LineStyle.Dashed, axisLabelVisible: false, title: "" });
    const x = { type, pane, series, rows: [], colors: [], hidden: false, fill: null };
    if (st.marks) x.fill = shade(({ series: s }) => {
      const [a, b] = st.marks.map((v) => s.priceToCoordinate(v)), w = box.clientWidth;     // у окна со скрытой шкалой времени timeScale().width() = 0
      return x.hidden || a === null || b === null ? [] : [[`${x.colors[0]}1c`, [[0, a], [w, a], [w, b], [0, b]]]];
    });
    if (st.fill) x.fill = shade(({ series: s, chart: ch }) => {
      const r = ch.timeScale().getVisibleLogicalRange(), runs = [];
      if (!r || x.hidden) return [];
      const [hi, lo] = st.fill.map((n) => x.rows[n]), shift = st.shift?.[st.fill[0]] ?? 0;
      let run = null;
      for (let i = Math.max(0, Math.floor(r.from) - 1 - shift); i <= Math.min(hi.length - 1, Math.ceil(r.to) + 1 - shift); i++) {
        if (!Number.isFinite(hi[i]) || !Number.isFinite(lo[i])) continue;
        const at = ch.timeScale().logicalToCoordinate(i + shift), a = [at, s.priceToCoordinate(hi[i])], b = [at, s.priceToCoordinate(lo[i])], up = hi[i] >= lo[i];
        if (!run || run.up !== up) runs.push(run = { up, top: run ? [run.top.at(-1)] : [], low: run ? [run.low.at(-1)] : [] });
        run.top.push(a); run.low.push(b);
      }
      return runs.map(({ up, top, low }) => [`${x.colors[st.cloud ? st.fill[up ? 0 : 1] : st.fill[0]]}${st.cloud ? "2e" : "1c"}`, [...top, ...low.reverse()]]);
    });
    if (x.fill) series[0].attachPrimitive(x.fill);
    drawn.set(uid, x);
    return x;
  }
  function dropItem(uid) {
    const x = drawn.get(uid);
    drawn.delete(uid);
    if (x.pane === main) { for (const s of x.series) chart.removeSeries(s); return; }
    if (active === x.pane) active = null;
    panes.delete(uid);
    x.pane.chart.remove();
    x.pane.el.remove();
  }
  function drawItem(item) {
    const x = drawn.get(item.uid) ?? addItem(item), st = STYLE[item.type];
    Object.assign(x, { rows: item.rows, colors: item.colors, hidden: item.hidden });
    const tint = (row, i) => {
      if (item.type === "volume") return `${k.close[i] >= k.open[i] ? c.pos : c.neg}70`;
      const grows = !(row[i] < row[i - 1]);
      if (st.signless) return HIST[grows ? 0 : 2];
      return HIST[row[i] >= 0 ? (grows ? 0 : 1) : grows ? 3 : 2];
    };
    x.series.forEach((s, n) => {
      const own = item.rows[n], row = st.split ? own.map((v, i) => (Number.isFinite(v) ? v : item.rows[1][i])) : own, shift = st.shift?.[n] ?? 0;
      s.applyOptions({ visible: !item.hidden && !(st.split && n), ...(st.lines[n] ? { color: item.colors[n] } : {}) });
      const color = (i) => (st.split ? { color: item.colors[Number.isFinite(own[i]) ? 0 : 1] } : st.lines[n] ? {} : { color: tint(row, i) });
      s.setData((shift > 0 ? [...times, ...ahead] : times).map((time, j) => { const i = j - shift; return Number.isFinite(row[i]) ? { time, value: row[i], ...color(i) } : { time }; }));
    });
  }

  const indexOf = (date) => { const i = k.dates.findIndex((d) => d >= date); return i < 0 ? k.dates.length - 1 : i; };
  const priceLine = (price, title, color, lineWidth = 1, dashed = false) => candles.createPriceLine({ price, title, color, lineWidth, axisLabelVisible: true, lineStyle: dashed ? L.LineStyle.Dashed : L.LineStyle.Solid });
  let levelLines = [];
  const shown = new Map();      // рисунок → линии на графике

  function drawing(d) {
    if (d.type === "trend") {
      if (!shown.has(d)) shown.set(d, [line(DRAW, { lineWidth: 1 })]);
      // линия продолжается до последней свечи
      const [i, j, n] = [indexOf(d.a.date), indexOf(d.b.date), k.dates.length - 1];
      const slope = j === i ? 0 : (d.b.price - d.a.price) / (j - i);
      shown.get(d)[0].setData([...new Set([i, j, n])].sort((x, y) => x - y).map((x) => ({ time: times[x], value: d.a.price + slope * (x - i) })));
    } else if (!shown.has(d)) {
      shown.set(d, d.type === "level" ? [priceLine(d.price, "Уровень", DRAW)]
        : FIB.map((f) => priceLine(d.b.price + (d.a.price - d.b.price) * f, `${fmtNum(f * 100, 1)} %`, "#7A5C99")));
    }
  }
  function add(d) {
    drawings.push(d);
    drawing(d);
    box.dataset.drawings = drawings.length;
    first = null;
    onDrawn(drawings);
  }

  chart.subscribeClick((p) => {
    if (!mode || !p.point || p.logical == null || !times.length) return;
    const price = candles.coordinateToPrice(p.point.y);
    if (!(price > 0)) return;
    if (mode === "level") return add({ type: "level", price });
    const point = { date: k.dates[Math.max(0, Math.min(times.length - 1, Math.round(p.logical)))], price };
    if (!first) { first = point; onDrawn("second"); return; }
    if (point.date === first.date) return;
    const [a, b] = first.date < point.date ? [first, point] : [point, first];
    add({ type: mode, a, b });
  });
  return {
    draw(next, { items, tf, markers, levels }) {
      const count = times.length;
      k = next;
      times = k.dates.map(ts);
      const n = times.length;
      const range = chart.timeScale().getVisibleLogicalRange();
      digits = priceDigits(k.close.at(-1));
      const room = ahead.length;
      ahead = items.some((x) => STYLE[x.type].shift && !x.hidden) ? future(times[n - 1], AHEAD, tf) : [];
      candles.setData(times.map((time, i) => ({ time, open: k.open[i], high: k.high[i], low: k.low[i], close: k.close[i] })));
      for (const [uid, x] of drawn) if (!items.some((v) => v.uid === uid && v.type === x.type)) dropItem(uid);
      items.forEach(drawItem);
      // шкала времени — только под нижним окном
      const last = [...panes.values()].at(-1);
      for (const x of panes.values()) x.chart.applyOptions({ timeScale: { visible: x === last, timeVisible: tf === "10" || tf === "60" } });
      candles.setMarkers(markers.map((m) => ({ ...m, time: ts(m.date) })).sort((a, b) => a.time - b.time));
      for (const x of levelLines) candles.removePriceLine(x);
      levelLines = levels.map((x) => priceLine(x.price, x.title, x.color, 2, true));
      drawings.forEach(drawing);
      if (!range || step !== tf) show({ from: n - BARS, to: n + Math.max(5, ahead.length) });
      else show({ from: range.from + n - count, to: range.to + n - count + (Math.max(5, ahead.length) - Math.max(5, room)) });
      step = tf;
      Object.assign(box.dataset, { count: n, last: k.dates[n - 1], items: items.map((x) => x.type).join(" "), panes: panes.size - 1, tf, markers: markers.length, levels: levels.length, drawings: drawings.length });
    },
    legend: (uid) => (panes.get(uid) ?? main).legend,
    zoom(f) {
      const r = chart.timeScale().getVisibleLogicalRange();
      if (r) show({ from: r.to - Math.max(15, (r.to - r.from) * f), to: r.to });
    },
    tool(v) { mode = v; first = null; box.classList.toggle("tm-drawing", Boolean(v)); },
    level(price) { add({ type: "level", price }); },
    clearDrawings() {
      for (const [d, x] of shown) for (const s of x) d.type === "trend" ? chart.removeSeries(s) : candles.removePriceLine(s);
      shown.clear();
      drawings.length = 0;
      box.dataset.drawings = 0;
      first = null;
      onDrawn(drawings);
    },
    destroy() { for (const x of panes.values()) x.chart.remove(); panes.clear(); },
  };
}
