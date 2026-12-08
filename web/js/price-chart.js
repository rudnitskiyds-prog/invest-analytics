// Интерактивный график цены (Lightweight Charts из web/vendor): свечи или линия, ТФ час/день/неделя/месяц,
// прокрутка и масштаб, легенда свечи, метки новостей. Расчёты — web/lib/candles.js.

import { priceDigits, themeColors, colorOf } from "./charts.js";
import { h, put } from "./dom.js";
import { fmtDate, fmtNum, fmtPct } from "./format.js";
import { newsByIndex } from "./news.js";
import { aggregateCandles, candleChange, hasHourly, hourlyLoader, isOpenCandle, adjustVolume } from "../lib/candles.js";
import { fetchSplits } from "../lib/symbol.js";

const TFS = [["h", "Час", "часовые свечи"], ["d", "День", "дневные свечи"], ["w", "Неделя", "недельные свечи"], ["m", "Месяц", "месячные свечи"]];
const RECENT = 120;     // свечей на экране при выборе ТФ
const LEFT_EDGE = 30;   // до левого края осталось меньше — догружаем часовые

let current = null;

export function destroyPriceChart() {
  current?.();
  current = null;
}

const loadLib = () => import("../vendor/lightweight-charts.min.js").then(() => window.LightweightCharts);
// время свечи — московские «настенные» часы, записанные как UTC: библиотека показывает их без сдвига
const ts = (d) => Date.parse(d.length > 10 ? `${d.replace(" ", "T")}:00Z` : `${d}T00:00:00Z`) / 1000;
const isoOf = (t) => new Date(t * 1000).toISOString();
const fmtVolume = (v) => {
  if (!Number.isFinite(v)) return "—";
  const [k, unit] = v >= 1e9 ? [1e9, " млрд"] : v >= 1e6 ? [1e6, " млн"] : v >= 1e3 ? [1e3, " тыс."] : [1, ""];
  return `${fmtNum(v / k, k > 1 && v / k < 10 ? 1 : 0)}${unit}`;
};
const plus = (v) => (v > 0 ? "+" : "");

/**
 * Встроить график в host. ohlc — дневные {dates, open, high, low, close, volume}; startOf(code) — дата начала периода;
 * period — выбранный пользователем период или null; changeNote — подпись под легендой;
 * onTf(tf), onView(code|null) — что выбрано (для адреса и кнопок периодов).
 * → {setKind(kind), setPeriod(code), setNews(items), tf, hasOhlc}
 */
export async function priceChart(host, { ticker, ohlc, unit, volUnit, kind, tf, period, changeNote, startOf, onTf, onView }) {
  destroyPriceChart();
  let dead = false;
  current = () => { dead = true; };
  const [L, sp] = await Promise.all([loadLib(), ohlc.volume.some((v) => v > 0) ? fetchSplits(ticker) : { splits: [], ok: true }]);
  if (dead) return null;
  const note = [changeNote, sp.ok ? "" : "Список сплитов недоступен: объём до дат сплитов может быть неверным."].filter(Boolean).join(" ");

  // нет open/high/low (часть индексов) — рисуем только линию по закрытиям
  const hasOhlc = ohlc.open.some(Number.isFinite);
  const or = (col) => ohlc.close.map((c, i) => (Number.isFinite(ohlc[col][i]) ? ohlc[col][i] : c));
  const daily = adjustVolume({ ...ohlc, open: or("open"), high: or("high"), low: or("low") }, sp.splits);
  const memo = {};
  const hourly = { loader: null, candles: aggregateCandles({ dates: [], open: [], high: [], low: [], close: [] }, "D"), done: false, failed: false, busy: null };
  const data = () => (tf === "h" ? hourly.candles : (memo[tf] ??= aggregateCandles(daily, tf.toUpperCase())));
  let news = [];
  let marked = new Map();
  let k = data();
  let seq = 0;        // номер действия пользователя: устаревшая догрузка не двигает график
  let shownAt = null; // дата свечи в легенде (номер меняется при догрузке часовых); null — последняя
  let seen = null;    // {list, day} — новость в строке под легендой

  const tfGroup = h("div", { class: "seg", role: "group", "aria-label": "Таймфрейм" },
    TFS.map(([v, label, title]) => h("button", { type: "button", class: "seg-btn", "data-tf": v, title, onclick: () => setTf(v) }, label)));
  const hourBtn = tfGroup.firstChild;
  hourBtn.hidden = tf !== "h";
  const dateInput = h("input", { type: "date", id: "price-date", min: ohlc.dates[0], max: ohlc.dates.at(-1) });
  const zoomBtn = (z, label, title, fn) => h("button", { type: "button", class: "seg-btn", "data-zoom": z, title, "aria-label": title, onclick: fn }, label);
  const zooms = h("div", { class: "seg", role: "group", "aria-label": "Масштаб" },
    zoomBtn("out", "−", "Отдалить", () => zoom(1.5)), zoomBtn("in", "+", "Приблизить", () => zoom(1 / 1.5)),
    zoomBtn("reset", "Сброс", "Вернуть исходный вид", () => reset()));
  const legend = h("dl", { class: "price-legend" });
  const newsLine = h("p", { class: "price-news" });
  newsLine.hidden = true;
  const box = h("div", { class: "chart-box price-box", role: "img" });
  const status = h("p", { class: "hint price-status", role: "status" });
  put(host, h("div", { class: "price-tools" }, tfGroup,
    h("label", { for: "price-date" }, "Перейти к дате", dateInput), zooms), legend,
  note ? h("p", { class: "hint price-note" }, note) : "", newsLine, box, status,
  h("p", { class: "hint" }, "Тяните график, чтобы смотреть историю; колесо или щипок — масштаб; шкалы растягиваются перетаскиванием. Время — московское."));

  const c = themeColors();
  // облигации (% номинала) — не меньше двух знаков и выше номинала
  const digitsOf = (v) => (unit.startsWith("%") ? Math.max(2, priceDigits(v)) : priceDigits(v));
  const digits = digitsOf(ohlc.close.at(-1));
  const priceFormat = { type: "custom", minMove: 10 ** -digits, formatter: (v) => fmtNum(v, digits) };
  const chart = L.createChart(box, {
    autoSize: true,
    layout: { background: { color: c.surface }, textColor: c.muted, fontFamily: '"Montserrat", system-ui, sans-serif' },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.grid },
    timeScale: { borderColor: c.grid, minBarSpacing: 0.05, secondsVisible: false },
    crosshair: { mode: L.CrosshairMode.Normal },
    // вертикальный жест пальцем отдаём странице, иначе на телефоне её не прокрутить мимо графика
    handleScroll: { vertTouchDrag: false },
    localization: {
      locale: "ru-RU",
      timeFormatter: (t) => `${fmtDate(isoOf(t).slice(0, 10))}${tf === "h" ? ` ${isoOf(t).slice(11, 16)}` : ""}`,
    },
  });
  const volume = chart.addHistogramSeries({ priceScaleId: "vol", priceLineVisible: false, lastValueVisible: false,
    priceFormat: { type: "custom", formatter: fmtVolume } });
  chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
  const candles = chart.addCandlestickSeries({ upColor: c.pos, downColor: c.neg, borderUpColor: c.pos, borderDownColor: c.neg,
    wickUpColor: c.pos, wickDownColor: c.neg, priceFormat });
  const line = chart.addLineSeries({ color: colorOf(ticker), lineWidth: 2, priceFormat });
  const isLine = () => kind === "line" || !hasOhlc;

  const range = () => chart.timeScale().getVisibleLogicalRange();
  const setRange = (from, to) => chart.timeScale().setVisibleLogicalRange({ from, to });

  function paint() {
    k = data();
    const times = k.from.map(ts);
    const hasVolume = k.volume.some((v) => v > 0);
    const active = isLine() ? line : candles;
    const idle = isLine() ? candles : line;
    idle.setMarkers([]);
    idle.setData([]);
    active.setData(times.map((time, i) => (isLine() ? { time, value: k.close[i] }
      : { time, open: k.open[i], high: k.high[i], low: k.low[i], close: k.close[i] })));
    volume.setData(!hasVolume ? [] : times.map((time, i) => (Number.isFinite(k.volume[i])
      ? { time, value: k.volume[i], color: `${k.close[i] >= k.open[i] ? c.pos : c.neg}80` } : { time })));
    chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.08, bottom: hasVolume ? 0.22 : 0.08 } });
    chart.timeScale().applyOptions({ timeVisible: tf === "h" });
    marked = newsByIndex(news, k.dates, k.from[0], tf === "h");
    active.setMarkers([...marked.keys()].sort((a, b) => a - b).map((i) => ({ time: times[i], position: "aboveBar", shape: "circle", color: colorOf(ticker), text: "Н" })));
    newsLine.hidden = !news.length;
    Object.assign(box.dataset, { tf, kind: isLine() ? "line" : "candles", count: k.dates.length, first: k.dates[0] || "",
      last: k.dates.at(-1) || "", markers: marked.size, volume: hasVolume ? "1" : "0" });
    box.setAttribute("aria-label", `${isLine() ? "График" : "Свечной график"} ${ticker}, ${TFS.find((x) => x[0] === tf)[2]}`);
    [...tfGroup.children].forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.tf === tf)));
    const at = k.dates.indexOf(shownAt);
    readout(at >= 0 ? at : k.dates.length - 1);
    // событие диапазона не приходит, если номера свечей не изменились (тип графика): пишем и здесь
    visible(range());
  }

  function visible(r) {
    const at = (x) => k.dates[Math.max(0, Math.min(k.dates.length - 1, Math.round(x)))] || "";
    box.dataset.from = r && k.dates.length ? at(r.from) : "";
    box.dataset.to = r && k.dates.length ? at(r.to) : "";
  }

  function readout(i) {
    if (i < 0 || !k.dates.length) { put(legend, null); put(newsLine, null); return; }
    const day = (d) => fmtDate(d.slice(0, 10));
    const when = tf === "h" ? `${day(k.dates[i])} ${k.dates[i].slice(11)} МСК`
      : tf === "d" ? day(k.dates[i]) : `${day(k.from[i])} — ${day(k.dates[i])}`;
    const x = candleChange(k, i);
    const money = unit.startsWith("%") ? "п. п." : unit === "пунктов" ? "п." : unit;
    const price = (v) => fmtNum(v, digitsOf(k.close[i]));
    const changeDigits = Math.abs(x.change) < 0.01 && x.change ? 4 : Math.max(2, priceDigits(k.close[i]));
    const open = i === k.dates.length - 1 && isOpenCandle(k.dates[i], tf);
    const sign = (v) => (v > 0 ? "pos" : v < 0 ? "neg" : "");
    const item = (name, value, cls = "", note = "", wide = false) => h("div", { class: wide ? "wide" : null }, h("dt", {}, name), h("dd", { class: cls || null }, value, note ? h("small", {}, note) : null));
    put(legend,
      item(tf === "h" ? "Дата и время" : "Дата", when, "", "", true),
      hasOhlc ? [item("Открытие", price(k.open[i])), item("Максимум", price(k.high[i])), item("Минимум", price(k.low[i]))] : null,
      item("Закрытие", price(k.close[i])),
      item("Изменение", `${plus(x.change)}${fmtNum(x.change, changeDigits)} ${money} (${plus(x.pct)}${fmtPct(x.pct, 2)})`,
        sign(x.change), x.base === "prev" ? "к закрытию пред. свечи" : "к открытию этой свечи", true),
      box.dataset.volume === "1" ? [item(volUnit, fmtVolume(k.volume[i])),
        item("Объём к пред. свече", Number.isFinite(x.volumePct) ? `${plus(x.volumePct)}${fmtPct(x.volumePct, 1)}` : "—",
          open ? "" : sign(x.volumePct), open ? "свеча не завершена" : "")] : null);
    newsFor(i);
  }

  // последняя показанная новость остаётся на месте: иначе до ссылки не довести мышь — легенда уже про другую свечу
  function newsFor(i) {
    const list = marked.get(i);
    if (list) seen = { list, day: k.dates[i].slice(0, 10) };
    newsLine.classList.toggle("muted", !seen);
    if (!seen) return put(newsLine, "Метка «Н» на графике — новость компании: наведите на свечу.");
    const [first] = seen.list;
    const title = first.title.split("\n")[0];
    // одним span: внутри -webkit-box ссылка иначе встала бы отдельной строкой
    put(newsLine, h("span", {}, list ? "Новость: " : `Новость от ${fmtDate(seen.day)}: `,
      /^https?:\/\//i.test(first.url) ? h("a", { href: first.url, target: "_blank", rel: "noopener noreferrer" }, title) : title,
      seen.list.length > 1 ? ` (и ещё ${seen.list.length - 1})` : null));
  }

  // ---- часовые
  function loadMore() {
    if (hourly.done) return Promise.resolve();
    return (hourly.busy ??= (async () => {
      const since = hourly.candles.dates[0];
      put(status, `Загружаю часовые свечи…${since ? ` (есть с ${fmtDate(since.slice(0, 10))})` : ""}`);
      try {
        hourly.loader ??= hourlyLoader(ticker);
        const r = await hourly.loader.more();
        if (dead) return;
        const first = !hourly.candles.dates.length;
        Object.assign(hourly, r, { candles: adjustVolume(r.candles, sp.splits), failed: false });
        if (tf !== "h") return;
        paint();
        if (first && k.dates.length) setRange(k.dates.length - RECENT, k.dates.length + 2);
        put(status, !k.dates.length ? "ISS не вернул часовых свечей." : r.done ? `Часовые свечи с ${fmtDate(k.dates[0].slice(0, 10))} — раньше данных нет.` : "");
      } catch (e) {
        console.warn(e);
        hourly.failed = true;
        if (!dead && tf === "h") showFailure();
      }
    })().finally(() => { hourly.busy = null; }));
  }

  function showFailure() {
    put(status, "Часовые свечи не загрузились: источник недоступен.",
      h("button", { type: "button", class: "btn btn-sm", onclick: () => { hourly.failed = false; loadMore(); } }, "Повторить"));
  }

  /** Догрузить часовые, пока не покроют дату. false — пользователь занялся другим или ошибка. */
  async function reach(date) {
    const my = seq;
    hourly.failed = false;
    while (!hourly.done && !(hourly.candles.dates[0]?.slice(0, 10) < date)) {
      await loadMore();
      if (dead || my !== seq || tf !== "h" || hourly.failed) return false;
    }
    return true;
  }

  // ---- вид
  const indexFrom = (date) => {
    const i = k.dates.findIndex((d) => d.slice(0, 10) >= date);
    return i < 0 ? k.dates.length - 1 : i;
  };

  function setPeriod(code) {
    period = code;
    return showPeriod(code);
  }

  async function showPeriod(code) {
    seq++;
    const start = startOf(code);
    if (tf === "h" && !(await reach(start))) return;
    const n = k.dates.length;
    chart.priceScale("right").applyOptions({ autoScale: true });
    // «Всё» — fitContent: не зависит от ширины шкалы цены
    if (code === "ALL") chart.timeScale().fitContent();
    else setRange(Math.min(indexFrom(start), Math.max(0, n - 10)) - 0.5, n - 0.5);
    onView(code);
  }

  function reset() {
    seq++;
    chart.priceScale("right").applyOptions({ autoScale: true });
    if (tf !== "h" && (period || tf === "d")) return showPeriod(period || "1Y");
    setRange(k.dates.length - RECENT, k.dates.length + 2);
    onView(null);
  }

  function zoom(factor) {
    const r = range();
    if (!r) return;
    seq++;
    setRange(r.to - Math.max(8, (r.to - r.from) * factor), r.to);
    onView(null);
  }

  async function goTo(date) {
    seq++;
    if (tf === "h" && !(await reach(date))) return;
    if (!k.dates.length) return;
    const i = indexFrom(date);
    const r = range();
    const half = Math.min(120, Math.max(20, r ? r.to - r.from : RECENT)) / 2;
    setRange(i - half, i + half);
    shownAt = k.dates[i];
    readout(i);
    onView(null);
    if (date < k.from[0].slice(0, 10)) put(status, `История начинается ${fmtDate(k.from[0].slice(0, 10))}.`);
    else if (!(tf === "h" && hourly.done)) put(status);
  }
  // при наборе года с клавиатуры поле отдаёт промежуточные значения вроде 0002-01-01
  dateInput.addEventListener("change", () => { if (dateInput.value >= "1990") goTo(dateInput.value); });

  function setTf(v) {
    if (v === tf) return;
    seq++;
    tf = v;
    shownAt = null;
    seen = null;
    put(status);
    onTf(tf);
    paint();
    if (tf !== "h") return void reset();
    onView(null);
    if (k.dates.length) setRange(k.dates.length - RECENT, k.dates.length + 2);
    if (hourly.failed) showFailure();
    else if (!k.dates.length) loadMore();
  }

  const hover = (p) => {
    const i = p.point && p.logical != null ? Math.round(p.logical) : -1;
    shownAt = k.dates[i] ?? null;
    readout(k.dates[i] ? i : k.dates.length - 1);
  };
  chart.subscribeCrosshairMove(hover);
  chart.subscribeClick(hover);
  chart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
    if (!r || !k.dates.length) return;
    visible(r);
    // после ошибки сам не повторяем — только кнопкой
    if (tf === "h" && r.from < LEFT_EDGE && !hourly.done && !hourly.failed) loadMore();
  });
  current = () => { dead = true; chart.remove(); };

  paint();
  if (tf === "h") loadMore();
  else reset();
  hasHourly(ticker).then((yes) => {
    if (dead) return;
    hourBtn.hidden = !yes;
    if (!yes && tf === "h") setTf("d");
  });

  return {
    hasOhlc,
    get tf() { return tf; },
    setPeriod,
    setKind(v) {
      if (v === kind) return;
      const r = range();
      kind = v;
      paint();
      if (r) setRange(r.from, r.to);
    },
    setNews(items) {
      news = items;
      paint();
    },
  };
}
