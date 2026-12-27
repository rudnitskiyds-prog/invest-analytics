// График симулятора: свечи до текущей, индикаторы, уровни сделок и рисование (Lightweight Charts из web/vendor).

import { priceDigits, themeColors } from "./charts.js";
import { fmtNum } from "./format.js";

const loadLib = () => import("../vendor/lightweight-charts.min.js").then(() => window.LightweightCharts);
const ts = (d) => Date.parse(d.length > 10 ? `${d.replace(" ", "T")}:00Z` : `${d}T00:00:00Z`) / 1000;
const BARS = 90;     // свечей на экране в начале
const DRAW = "#29333A";
const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
/** Линии поверх цены: ключ → [ряды indicators(), цвет, толщина]. */
const OVER = { sma20: [["sma20"], "#C08A2D", 2], sma50: [["sma50"], "#427194", 2], sma200: [["sma200"], "#7A5C99", 2], ema20: [["ema20"], "#2E7658", 2],
  bands: [["upper", "lower"], "#8C98A1", 1], donchian: [["dhigh", "dlow"], "#B7795A", 1] };
/** Панели под ценой: ряд → цвет, подписи уровней, знаки. */
const PANES = { rsi: { lines: [["rsi", "#7A5C99"]], marks: [30, 70], digits: 0 }, stoch: { lines: [["stochK", "#427194"], ["stochD", "#C46A60"]], marks: [20, 80], digits: 0 },
  macd: { lines: [["macd", "#427194"], ["signal", "#C46A60"]], digits: 2 }, atr: { lines: [["atr", "#427194"]], digits: 2 } };
export const COLORS = Object.fromEntries(Object.entries(OVER).map(([k, v]) => [k, v[1]]));

/**
 * → {draw(k, ind, opts), zoom(f), tool(mode), level(price), clearDrawings(), destroy()}. k — свечи до текущей.
 * opts: {show: Set, pane, tf, markers: [{date, position, shape, color, text}], levels: [{price, title, color}]}.
 * nameOf(дата) — подпись времени; blind — не показывать даты; drawings — сохранённые рисунки
 * {type: 'level', price} | {type: 'trend' | 'fib', a, b}, точка — {date, price}; onDrawn(список | 'second'); onHover(i | null).
 */
export async function terminalChart(box, { nameOf, blind, drawings = [], onHover, onDrawn }) {
  const L = await loadLib();
  const c = themeColors();
  const chart = L.createChart(box, {
    autoSize: true,
    layout: { background: { color: c.surface }, textColor: c.muted, fontFamily: '"Montserrat", system-ui, sans-serif' },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.grid, scaleMargins: { top: 0.06, bottom: 0.3 } },
    timeScale: { borderColor: c.grid, rightOffset: 6, minBarSpacing: 0.5, secondsVisible: false, ...(blind ? { tickMarkFormatter: () => "" } : {}) },
    crosshair: { mode: L.CrosshairMode.Normal },
    handleScroll: { vertTouchDrag: false },     // вертикальный жест пальцем отдаём странице
    localization: { locale: "ru-RU", timeFormatter: (t) => nameOf(k.dates[times.indexOf(t)] ?? k.dates.at(-1)) },
  });
  let k = { dates: [] }, times = [], step = null, mode = null, first = null, digits = 2;
  const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
  const num = (d) => ({ type: "custom", minMove: 0.00001, formatter: (v) => fmtNum(v, d) });
  const line = (color, more = {}) => chart.addLineSeries({ ...quiet, color, lineWidth: 2, ...more });
  const candles = chart.addCandlestickSeries({ upColor: c.pos, downColor: c.neg, borderUpColor: c.pos, borderDownColor: c.neg, wickUpColor: c.pos, wickDownColor: c.neg,
    priceFormat: { type: "custom", minMove: 0.00001, formatter: (v) => (v < 0 ? "" : fmtNum(v, digits)) } });
  const over = Object.entries(OVER).flatMap(([key, [rows, color, lineWidth]]) => rows.map((row) => [key, row, line(color, { lineWidth })]));
  const low = { priceScaleId: "low" };
  const bars = chart.addHistogramSeries({ ...quiet, ...low, priceFormat: num(0) });
  const panes = Object.entries(PANES).flatMap(([key, p]) => p.lines.map(([row, color], i) => {
    const s = line(color, { ...low, priceFormat: num(p.digits), ...(p.marks ? { autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }) } : {}) });
    if (!i) for (const v of p.marks ?? []) s.createPriceLine({ price: v, color: c.muted, lineWidth: 1, lineStyle: L.LineStyle.Dashed, axisLabelVisible: false, title: String(v) });
    return [key, row, s];
  }));
  chart.priceScale("low").applyOptions({ scaleMargins: { top: 0.76, bottom: 0 } });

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
  chart.subscribeCrosshairMove((p) => {
    const i = p.point && p.logical != null ? Math.round(p.logical) : -1;
    onHover(k.dates[i] ? i : null);
  });

  return {
    draw(next, ind, { show, pane, tf, markers, levels }) {
      const count = times.length;
      k = next;
      times = k.dates.map(ts);
      const n = times.length;
      const range = chart.timeScale().getVisibleLogicalRange();
      digits = priceDigits(k.close.at(-1));
      const pts = (x, on) => (on ? times.map((time, i) => (Number.isFinite(x[i]) ? { time, value: x[i] } : { time })) : []);
      candles.setData(times.map((time, i) => ({ time, open: k.open[i], high: k.high[i], low: k.low[i], close: k.close[i] })));
      for (const [key, row, s] of over) s.setData(pts(ind[row], show.has(key)));
      for (const [key, row, s] of panes) s.setData(pts(ind[row], pane === key));
      const diff = pane === "macd" ? ind.macd.map((v, i) => v - ind.signal[i]) : k.volume;
      const up = (i) => (pane === "macd" ? diff[i] >= 0 : k.close[i] >= k.open[i]);
      bars.setData(pts(diff, pane === "volume" || pane === "macd").map((p, i) => ({ ...p, color: `${up(i) ? c.pos : c.neg}80` })));
      candles.setMarkers(markers.map((m) => ({ ...m, time: ts(m.date) })).sort((a, b) => a.time - b.time));
      for (const x of levelLines) candles.removePriceLine(x);
      levelLines = levels.map((x) => priceLine(x.price, x.title, x.color, 2, true));
      drawings.forEach(drawing);
      const scale = chart.timeScale();
      scale.applyOptions({ timeVisible: tf === "10" || tf === "60" });
      if (!range || step !== tf) scale.setVisibleLogicalRange({ from: n - BARS, to: n + 5 });
      else if (n !== count) scale.setVisibleLogicalRange({ from: range.from + n - count, to: range.to + n - count });
      step = tf;
      Object.assign(box.dataset, { count: n, last: k.dates[n - 1], pane, tf, markers: markers.length, levels: levels.length, drawings: drawings.length });
    },
    zoom(f) {
      const r = chart.timeScale().getVisibleLogicalRange();
      if (r) chart.timeScale().setVisibleLogicalRange({ from: r.to - Math.max(15, (r.to - r.from) * f), to: r.to });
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
    destroy() { chart.remove(); },
  };
}
