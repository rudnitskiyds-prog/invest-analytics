// Симулятор трейдинга #/simulator: свечи Мосбиржи проигрываются с выбранной даты, сделки — на учебные деньги.
// Расчёты — web/lib/terminal.js, график — terminal-chart.js. В адресе — бумага, таймфрейм и начало; счёт — в localStorage.

import { fact, registerFacts } from "./assistant.js";
import { destroyChart, lineChart, priceDigits } from "./charts.js";
import { DATA_BASE } from "./config.js";
import { $, $$, downloadCsv, errorNotice, h, nextFrame, notice, put, tableWrap, withBusy } from "./dom.js";
import { entries, requireEngine, UserError } from "./engine.js";
import { fmtDate, fmtNum, fmtPct, fmtRub, parseNum } from "./format.js";
import { setQuery } from "./router.js";
import { attachSearch } from "./search.js";
import { isDemo } from "./state.js";
import { terminalChart } from "./terminal-chart.js";
import { createIndicators } from "./terminal-indicators.js";

const SAVE_KEY = "finserv.terminal.v1";
/** Таймфрейм → [подпись, полное имя, дней истории до начала, дней вперёд]. */
const TFS = { 10: ["10м", "10 минут", 12, 50], 60: ["1ч", "1 час", 60, 200], D: ["1д", "1 день", 420, 900], W: ["1н", "1 неделя", 1800, 1800], M: ["1мес", "1 месяц", 4400, 3650] };
const TOOLS = [["level", "Уровень"], ["trend", "Линия тренда"], ["fib", "Фибоначчи"]];
const TYPES = [["market", "Рынок"], ["limit", "Лимит"], ["stop", "Стоп"]];
const WHY = { manual: "вручную", net: "встречной заявкой", stop: "по стоп-лоссу", trail: "по трейлинг-стопу", take: "по тейк-профиту", margin: "принудительно: не хватило залога", signal: "по сигналу" };
const ERRORS = { seen: "Вы уже видели, что было дальше. Вернитесь вперёд, к последней открытой свече.", qty: "Укажите целое число лотов больше нуля.", margin: "Не хватает средств на такой объём. Уменьшите число лотов или закройте часть позиций.",
  stop: "Стоп-лосс для покупки ставят ниже цены, для продажи выше.", take: "Тейк-профит для покупки ставят выше цены, для продажи ниже.", trail: "Трейлинг-стоп укажите в процентах, от 0 до 100.",
  "price-limit": "Лимитная заявка ждёт цену лучше текущей: покупка ниже рынка, продажа выше.", "price-stop": "Стоп-заявка ждёт пробоя: покупка выше рынка, продажа ниже." };
const BLIND = ["SBER", "GAZP", "LKOH", "GMKN", "ROSN", "VTBR", "MGNT", "MTSS", "NVTK", "CHMF", "NLMK", "TATN", "ALRS", "MOEX", "AFLT"];
const BLIND_BARS = 60;
const BLIND_FAIL = "Не удалось загрузить случайную бумагу. Нажмите «Начать челлендж» ещё раз.";
const LESSONS = [
  { title: "Первая сделка за минуту", about: "Выберите только направление. Стоп, цель и объём симулятор поставит сам.", auto: true,
    steps: [["Нажмите «Купить» или «Продать»", (s) => T.touched(s)], ["Нажмите «Пуск» и дождитесь стопа или цели", (s) => s.trades.length > 0]] },
  { title: "Стоп и риск на сделку", about: "Сначала решите, где идея неверна, потом считайте объём.",
    steps: [["Впишите стоп-лосс, нажмите «1 %» и откройте сделку", (s) => [...s.positions, ...s.trades].some((x) => x.risk)],
      ["Риск сделки не больше 1 % счёта", (s) => [...s.positions, ...s.trades].some((x) => x.risk && x.risk <= s.initial * 0.0105)], ["Доведите сделку до закрытия", (s) => s.trades.length > 0]] },
  { title: "Лимитная заявка", about: "Покупка дешевле рынка: цена должна прийти к вам сама.",
    steps: [["Выберите «Лимит», цену ниже рынка и нажмите «Купить»", () => g.flags.has("limit")], ["Запустите историю и дождитесь исполнения", () => g.flags.has("filled")]] },
  { title: "Пережить обвал", about: "Ковид на дневных свечах. Задача не заработать, а сохранить счёт.",
    steps: [["Совершите хотя бы одну сделку", (s) => T.touched(s)], ["Доживите до 1 апреля 2020 года", () => now() >= "2020-04-01"],
      ["Счёт ни разу не падал больше чем на 5 %", (s) => now() >= "2020-04-01" && T.drawdown(s.equity) > -0.05]] },
  // место остановки at — последняя видимая свеча; after показывается, когда человек дошёл до until
  { title: "Пробой или ловушка", about: "Мосбиржа, февраль 2025 года, недельные свечи. Цена закрылась выше обеих средних. Входить?",
    s: "MOEX", tf: "W", at: "2025-02-14", until: "2025-03-30", ind: [["sma", [26]], ["sma", [52]], ["volume"], ["adx"]],
    after: "Пробой оказался ложным: за шесть недель цена ушла с 229,95 до 195,75 ₽. Что настораживало: ADX был ниже 20, то есть сильного тренда не было, а максимум 244,46 ₽ остался ниже июньского 252,68 ₽. Объём был почти втрое выше обычного, но и это не помогло. Пробой при ADX ниже 20 требует подтверждения." },
  { title: "Полосы сузились", about: "Мосбиржа, июнь 2026 года, дневные свечи. Полосы Боллинджера сблизились. Что делать?",
    s: "MOEX", tf: "D", at: "2026-06-16", until: "2026-07-17", ind: [["bands"], ["volume"]],
    after: "За месяц цена упала со 174,74 до 134,40 ₽. Сужение полос предупредило о сильном движении, но не о его стороне. Разрыв 9 июля дивидендный: выплата была 19,57 ₽ на акцию. Для индикаторов это падение, хотя владелец акции эти деньги получил." },
  { title: "Цена ниже, RSI выше", about: "Мосбиржа, ноябрь 2026 года, часовые свечи. Цена обновила минимум, а RSI нет. Разворот?",
    s: "MOEX", tf: "60", at: "2026-11-10 13:00", until: "2026-11-11 15:00", ind: [["rsi", [17]], ["adx"]],
    after: "Расхождение намекало на рост, но ADX был около 50 и рос: падение ещё набирало силу. Через четыре часа цена дошла до 157,37 ₽. На следующий день она вернулась к 163,47 ₽, но близкий стоп к тому времени уже сработал бы." },
  { title: "Объём не согласен с ценой", about: "Мосбиржа, июль 2026 года, дневные свечи. Цена намного ниже апрельской, а A/D нет. Входить?",
    s: "MOEX", tf: "D", at: "2026-07-17", until: "2026-07-31", ind: [["ad"], ["cho"]], zoom: 1.3,
    after: "Осциллятор Чайкина вышел выше нуля 22 июля при цене 146,05 ₽, а 31 июля закрытие было 157,71 ₽. Расхождение говорит, что разворот возможен, а момент для входа даёт подтверждение. Часть расхождения создал дивидендный гэп 9 июля: A/D разрывов не видит. И один сигнал ничего не гарантирует: в феврале 2025 года высокий осциллятор сопровождал ложный пробой." },
];
for (const x of LESSONS) if (x.at) x.steps = [
  ["Решите сами: войти или подождать. Если входите, сразу ставьте стоп-лосс", (s) => reached(x.until) && !bare(s, x.until)],
  [`Откройте свечи до ${fmtDate(x.until.slice(0, 10))}${x.until.slice(10)} и сверьте с разбором`, () => reached(x.until)]];
const BT_PERIODS = { D: [["1", "1 год"], ["3", "3 года"], ["5", "5 лет"], ["10", "10 лет"]], 60: [["0.5", "6 месяцев"], ["1", "1 год"], ["2", "2 года"]], 10: [["0.1", "1 месяц"], ["0.25", "3 месяца"]] };
const SRC = "Симулятор FinServ по данным ISS Мосбиржи";

let T = null;             // web/lib/terminal.js
let q = { s: "SBER", tf: "D", sc: "covid", d: "" };
let ind = null;           // индикаторы: web/js/terminal-indicators.js
let g = null;             // текущая игра: {ctx, s, name, blind, chart, timer, lesson, flags, drawings, over}
let seq = 0;
let tab = "sim";
let list = "positions";
let bt = null;            // последний бэктест
const view = { keys: true, speed: 3, type: "market", drawer: null };   // живёт до закрытия вкладки

registerFacts("/simulator", () => {
  if (!g || g.blind) return [];
  const x = T.stats(g.s, g.ctx);
  return [fact("terminal.what", "Учебный счёт", null, "text", `${g.name}, на истории с ${fmtDate(g.ctx.data.dates[g.s.start].slice(0, 10))}`, SRC),
    fact("terminal.gain", "Результат счёта", x.gain, "rub", fmtRub(x.gain), SRC), fact("terminal.trades", "Закрытых сделок", x.n, "num", String(x.n), SRC)];
});

const signed = (x, f = fmtRub) => `${x > 0 ? "+" : ""}${f(x)}`;
const pct = (x, d = 1) => signed(x, (v) => fmtPct(v, d));
const tone = (x) => (x < 0 ? "neg" : x > 0 ? "pos" : "");
const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const price = (v) => fmtNum(v, priceDigits(v));
const plain = (v) => (v === null ? "" : String(Number(v.toPrecision(6))).replace(".", ","));
/** Были ли до свечи d входы без стоп-лосса. */
const bare = (s, d) => [...s.positions, ...s.trades].some((v) => !v.stopped && g.ctx.data.dates[v.i ?? v.from] < d);
const reached = (d) => g.ctx.data.dates[g.s.i] >= d;
const now = () => g.ctx.data.dates[g.s.i].slice(0, 10);
const stamp = (d) => (g?.blind && !g.over ? `свеча ${g.ctx.data.dates.indexOf(d) - g.s.start}` : `${fmtDate(d.slice(0, 10))}${d.length > 10 ? ` ${d.slice(11)}` : ""}`);
const lots = (qty) => fmtNum(qty / g.ctx.lot);
const field = (id, label, control, hint = null) => h("div", { class: "field" }, h("label", { for: id }, label), control, hint);
const kpi = (name, value, sub, cls = "") => h("div", { class: "kpi" }, h("div", { class: "kpi-name" }, name), h("div", { class: `kpi-value ${cls}` }, value), h("div", { class: "kpi-sub" }, sub));
const btn = (id, label, onclick, cls = "btn-sm", more = {}) => h("button", { type: "button", class: `btn ${cls}`, id, onclick, ...more }, label);
const textInput = (id, value = "", more = {}) => h("input", { id, type: "text", inputmode: "decimal", autocomplete: "off", value, ...more });

/** Группа кнопок с выбором; isOn(ключ), onPick(ключ). */
function group(cls, label, items, isOn, onPick, id = null) {
  const box = h("div", { class: cls, role: "group", "aria-label": label, id });
  const sync = () => { for (const b of box.children) b.setAttribute("aria-pressed", String(isOn(b.dataset.k))); };
  box.append(...items.map(([k, name]) => h("button", { type: "button", class: cls === "seg" ? "seg-btn" : "chip", "data-k": k, onclick: () => { onPick(k); sync(); } }, name)));
  box.sync = sync;
  sync();
  return box;
}

// ---------------------------------------------------------------- данные

async function loadCandles(ticker, tf, from, till) {
  const { symbol } = requireEngine();
  const C = await import("../lib/candles.js");
  const info = await C.fetchLot(ticker).catch((e) => { throw new UserError(/не найден/.test(e.message) ? `Бумага ${ticker} не найдена на Мосбирже.` : "Биржа не отвечает. Проверьте интернет и попробуйте ещё раз."); });
  if (!["shares", "selt"].includes(info.market)) throw new UserError("Здесь торгуют акциями, фондами, золотом и валютой. Индекс или облигацию выбрать нельзя.");
  if (!["SUR", "RUB"].includes(info.currency)) throw new UserError(`${ticker} торгуется не в рублях. Выберите другую бумагу.`);
  const inside = tf === "10" || tf === "60";
  const raw = inside ? await C.fetchIntraday(ticker, Number(tf), from, till) : await symbol.fetchOHLC(ticker, from, till);
  const shares = info.market === "shares";
  const splits = shares ? (await symbol.fetchSplits(ticker)).splits : [];
  const dividends = shares ? (await symbol.loadDividends(ticker, { base: DATA_BASE })).filter((d) => !d.cancelled && d.currency === "RUB" && d.value > 0).map((d) => ({ date: d.exDate, value: d.value })) : [];
  const adjusted = C.adjustVolume(raw, splits);
  let data = inside ? adjusted : C.aggregateCandles(adjusted, tf);
  let n = data.dates.length;
  while (n && C.isOpenCandle(data.dates[n - 1], inside ? "h" : tf.toLowerCase())) n--;     // незакрытую свечу не берём
  data = cut(data, n);
  return { data, dividends, lot: info.lot, name: info.name === ticker ? ticker : `${info.name}, ${ticker}` };
}

/** Ставка для платы за заёмные: безрисковая ставка платформы на день; ряда нет — null (плата не начисляется). */
async function loadRate() {
  try {
    const { dates, values } = (await requireEngine().data.loadRiskFree({ base: DATA_BASE })).series;
    return (d) => values[Math.max(0, dates.findLastIndex((x) => x <= d))];
  } catch (e) { console.warn(e); return null; }
}

const cut = (k, n) => Object.fromEntries(entries(k).map(([key, v]) => [key, v.slice(0, n)]));

// ---------------------------------------------------------------- начало игры

function readSaved() {
  try {
    const x = JSON.parse(localStorage.getItem(SAVE_KEY));
    if (!(x && x.q && Array.isArray(x.s?.trades) && Array.isArray(x.at))) return null;
    // игры, сохранённые до появления разбора
    for (const t of [...x.s.trades, ...(x.s.positions ?? [])]) { t.stopped ??= t.risk !== null; if ("why" in t) t.pos ??= t.id; }
    return x;
  } catch { return null; }
}

function save() {
  if (!g || g.blind) return;
  const { s, ctx: { data } } = g;
  try { localStorage.setItem(SAVE_KEY, JSON.stringify({ q: g.q, lesson: g.lesson, s, at: [data.dates[s.i], data.close[s.i], data.dates[s.start]], drawings: g.drawings })); } catch (e) { console.warn(e); }
}

/** Начать с q; saved — продолжить сохранённый счёт; blind — челлендж; lesson — номер урока. */
async function start({ saved = null, blind = null, lesson = null } = {}) {
  const my = ++seq;
  pause();
  freeze(true);
  say();
  put($("#tm-lesson"));
  await withBusy(null, $("#tm-status"), async (status) => {
    try {
      if (isDemo()) throw new UserError("Симулятору нужны свечи биржи, в демо-режиме их нет. Нажмите «Перейти к живым данным» вверху страницы.");
      status("Загружаю свечи…");
      const pick = blind ?? q;
      const sc = blind ? null : T.SCENARIOS.find((x) => x.id === q.sc);
      const [, tfName, before, after] = TFS[pick.tf];
      const from = (pick.tf === "10" && sc?.near) || (sc?.from ?? pick.d);
      const today = requireEngine().data.todayIso();
      let till = addDays(from, after);
      if (sc && sc.till < till && !["W", "M"].includes(pick.tf)) till = sc.till;
      const [x, rate] = await Promise.all([loadCandles(pick.s, pick.tf, addDays(from, -before), till < today ? till : today), loadRate()]);
      if (my !== seq) return;
      const { data } = x;
      const at = LESSONS[lesson]?.at;
      const first = data.dates.findLastIndex((d) => (at ? d <= at : d < from)), end = blind ? Math.min(first + BLIND_BARS, data.dates.length - 1) : data.dates.length - 1;
      if (first < 1 || end - first < 5) {
        if (blind) throw new UserError(BLIND_FAIL);
        throw new UserError(`Для ${pick.s} на ${fmtDate(from)} мало свечей (${tfName}). ${from < "2012-01-01" && ["10", "60"].includes(pick.tf) ? "Свечи внутри дня биржа хранит с конца 2011 года: возьмите дневные." : "Выберите другую бумагу или дату."}`);
      }
      if (blind) hidePrices(x, first);
      const ctx = { data, lot: blind ? 1 : x.lot, fee: T.FEE, dividends: x.dividends, rate };
      let s = T.createAccount({ start: first, end }), lost = false, drawings = [];
      if (saved) {
        const [d, c, d0] = saved.at;
        // свечи прошлого неизменны, но после дробления акций биржа их пересчитывает: тогда старый счёт не годится
        if (data.dates[saved.s.i] === d && data.dates[saved.s.start] === d0 && Math.abs(data.close[saved.s.i] / c - 1) < 1e-6) { s = { ...saved.s, end }; drawings = saved.drawings ?? []; } else lost = true;
      }
      closeGame();
      g = { q: { ...q }, ctx, s, drawings, name: x.name, ticker: pick.s, tf: pick.tf, blind: Boolean(blind), lesson, flags: new Set(), over: false, timer: null };
      ind.use(LESSONS[lesson]?.ind ?? null);
      await drawGame(my);
      if (my !== seq) return;
      if (LESSONS[lesson]?.zoom) g.chart.zoom(LESSONS[lesson].zoom);
      if (lost) say("warn", "Биржа пересчитала старые цены этой бумаги, поэтому прежний счёт продолжить нельзя. Начат новый.");
      else if (!rate) say("warn", "Ставка для платы за заёмные деньги не загрузилась: с плечом и короткими позициями результат будет завышен.");
      if (!saved || lost) save();
      if (s.i >= s.end) finish();
    } catch (e) {
      if (my !== seq) return;
      closeGame();
      ind.use(null);
      drawBar();
      if (blind) console.warn(e);
      put($("#tm-note"), errorNotice(blind ? new UserError(BLIND_FAIL) : e));
    }
  });
}

/** В челлендже цены и объём условные: по ним бумагу легко узнать. */
function hidePrices(x, i) {
  const m = 100 / x.data.close[i];
  for (const key of ["open", "high", "low", "close"]) x.data[key] = x.data[key].map((v) => v * m);
  // и по объёму тоже: средний до старта принят за миллион
  const v = x.data.volume.slice(0, i + 1).reduce((a, b) => a + b, 0) / (i + 1);
  if (v > 0) x.data.volume = x.data.volume.map((b) => Math.round((b / v) * 1e6));
  x.dividends = x.dividends.map((d) => ({ ...d, value: d.value * m }));
}

function challenge() {
  const a = Date.parse("2014-06-01"), b = Date.parse(addDays(requireEngine().data.todayIso(), -150));
  leave(() => start({ blind: { s: BLIND[Math.floor(Math.random() * BLIND.length)], tf: "D", d: new Date(a + Math.random() * (b - a)).toISOString().slice(0, 10) } }));
}

/** Пока грузится новая игра, старой управлять нельзя. */
function freeze(on) {
  for (const id of ["#tm-game", "#tm-account"]) $(id).inert = on;
}

function closeGame() {
  pause();
  freeze(false);
  g?.chart?.destroy();
  g = null;
  $("#tm-game").hidden = true;
  $("#tm-account").hidden = true;
}

/** Сделки уже есть — сначала спросить: новый старт начинает счёт заново. */
function leave(fn) {
  if (!g || g.over || !T.touched(g.s)) return fn();
  pause();
  const yes = btn("tm-yes", "Начать заново", () => { say(); fn(); }, "btn-sm btn-primary");
  put($("#tm-note"), h("div", { class: "notice notice-warn", role: "alert" }, h("span", { class: "notice-text" }, "Счёт и сделки этой игры сотрутся. "), yes, " ", btn("tm-no", "Остаться", () => { say(); drawBar(); }, "btn-sm btn-ghost")));
  $("#tm-note").scrollIntoView({ block: "nearest" });
  yes.focus({ preventScroll: true });
}

/** Новая игра с изменёнными бумагой, таймфреймом или датой. */
function change(patch) {
  leave(() => {
    Object.assign(q, patch);
    setQuery({ s: q.s, tf: q.tf, sc: q.sc, d: q.sc ? null : q.d });
    drawBar();
    start();
  });
}

function say(kind, ...content) {
  if (!kind) return put($("#tm-note"));
  const box = notice(kind, "");
  put($(".notice-text", box), ...content);
  put($("#tm-note"), box);
}

// ---------------------------------------------------------------- верхняя панель

function drawBar() {
  const blind = g?.blind && !g.over;
  const input = h("input", { id: "tm-ticker", type: "search", value: blind ? "" : q.s, placeholder: blind ? "Бумага скрыта" : "Сбербанк, LKOH…", "aria-label": "Бумага" });
  const box = h("div", { class: "tm-ticker" }, input);
  attachSearch(input, { onPick: (k) => change({ s: k }) });
  put($("#tm-bar"), box,
    group("seg", "Таймфрейм", entries(TFS).map(([k, v]) => [k, v[0]]), (k) => k === (blind ? "D" : q.tf), (k) => {
      if (k === q.tf && !g?.blind) return;
      // ещё не торговал — остаёмся в том же дне, что на экране
      change({ tf: k, ...(g && !g.blind && g.s.i > g.s.start ? { d: now(), sc: "" } : {}) });
    }, "tm-tf"),
    group("seg", "Режим", [["sim", "Симуляция"], ["backtest", "Бэктест"], ["stats", "Статистика"]], (k) => k === tab, showTab, "tm-tabs"));
  drawMenu();
  onlySim();
}

const DRAWERS = [["scenarios", "Сценарии"], ["challenge", "Челлендж"], ["lessons", "Уроки"], ["indicators", "Индикаторы"], ["draw", "Рисование"]];

function drawMenu() {
  put($("#tm-menu"), DRAWERS.map(([k, name]) => k === "indicators" ? h("button", { type: "button", class: "chip", "data-k": k, "aria-haspopup": "dialog", onclick: () => ind.choose() }, name) : h("button", { type: "button", class: "chip", "data-k": k, "aria-expanded": String(view.drawer === k), "aria-controls": "tm-drawer", onclick: () => { view.drawer = view.drawer === k ? null : k; drawMenu(); $(`#tm-menu [data-k="${k}"]`).focus(); } }, name)));
  const box = $("#tm-drawer");
  box.hidden = !view.drawer;
  if (view.drawer) put(box, DRAWER[view.drawer]());
}

const tile = (attrs, name, top, about, onclick) => h("button", { type: "button", class: "tm-tile", ...attrs, onclick }, h("b", {}, name), top ? h("span", {}, top) : null, h("small", {}, about));

const DRAWER = {
  scenarios() {
    const date = h("input", { id: "tm-date", type: "date", min: "2000-01-01", max: addDays(requireEngine().data.todayIso(), -14), value: q.d });
    return [h("div", { class: "tm-tiles" }, T.SCENARIOS.map((x) => tile({ "data-sc": x.id, "aria-pressed": String(!g?.blind && q.sc === x.id) }, x.name, x.years, x.about, () => change({ sc: x.id })))),
      h("form", { class: "tm-date", onsubmit: (e) => { e.preventDefault(); if (date.value) change({ sc: "", d: date.value }); else say("error", "Укажите дату."); } }, field("tm-date", "Или начните со своей даты", date), h("button", { type: "submit", class: "btn btn-sm" }, "Перейти"))];
  },
  challenge: () => [h("p", {}, `Случайная акция и случайное время. Название, даты и настоящий уровень цен скрыты. У вас ${BLIND_BARS} дневных свечей, чтобы обогнать того, кто купил в начале и просто держал.`),
    btn("tm-blind", "Начать челлендж", challenge, "btn-primary")],
  lessons: () => [h("div", { class: "tm-tiles" }, LESSONS.map((x, i) => tile({ "data-lesson": String(i) }, x.title, null, x.about, () => leave(() => {
    Object.assign(q, x.at ? { s: x.s, tf: x.tf, sc: "", d: x.at.slice(0, 10) } : { s: "SBER", tf: "D", sc: "covid", d: "" });
    setQuery({ s: q.s, tf: q.tf, sc: q.sc, d: q.d || null });
    view.drawer = null;
    showTab("sim");
    start({ lesson: i });
  })))), h("p", { class: "hint" }, "Уроки по Мосбирже взяты из учебного разбора одной акции. Места выбраны за наглядность, на других бумагах тот же сигнал может не сработать.")],
  draw() {
    const tools = group("chip-list", "Инструмент", TOOLS, (k) => g?.tool === k, (k) => {
      if (!g) return;
      setTool(g.tool === k ? null : k);
    }, "tm-tools");
    const level = textInput("tm-level", "", { placeholder: "цена" });
    return [h("div", { class: "tm-row" }, tools, btn("tm-clear", "Стереть всё", () => g?.chart.clearDrawings(), "btn-sm btn-ghost")),
      h("p", { class: "hint", id: "tm-tool-note", role: "status" }, "Выберите инструмент и нажмите на график. Для линии и Фибоначчи нужны две точки."),
      h("form", { class: "tm-date", onsubmit: (e) => { e.preventDefault(); const v = parseNum(level.value); if (g && v > 0) { g.chart.level(v); level.value = ""; } } }, field("tm-level", "Или уровень по цене", level), h("button", { type: "submit", class: "btn btn-sm" }, "Поставить"))];
  },
};

function setTool(k) {
  g.tool = k;
  g.chart.tool(k);
  $("#tm-tools")?.sync();
  const note = $("#tm-tool-note");
  if (note) note.textContent = k === "level" ? "Нажмите на график на нужной цене." : k ? "Нажмите на две точки графика." : "";
}

/** Бумага, таймфрейм и меню относятся к симуляции: у бэктеста свои поля. */
function onlySim() {
  for (const id of ["#tm-bar .tm-ticker", "#tm-tf", "#tm-menu"]) $(id).hidden = tab !== "sim";
  $("#tm-drawer").hidden = tab !== "sim" || !view.drawer;
}

function showTab(k) {
  tab = k;
  pause();
  for (const x of ["sim", "backtest", "stats"]) $(`#tm-${x}`).hidden = x !== k;
  $("#tm-tabs")?.sync();
  onlySim();
  if (k === "backtest" && !$("#tm-backtest").children.length) drawBacktest();
  if (k === "stats") drawStats();
  if (k === "sim" && g) paint();
}

// ---------------------------------------------------------------- игра

async function drawGame(my) {
  const { s, ctx } = g;
  const box = h("div", { class: "chart-box tm-chart", role: "group", "aria-label": "Свечной график до текущего момента" });
  const keys = h("input", { type: "checkbox", id: "tm-hotkeys", checked: view.keys, onchange: (e) => { view.keys = e.target.checked; } });
  put($("#tm-left"), h("div", { class: "tm-title" }, h("h3", { id: "tm-name", tabindex: "-1" }), h("div", { class: "seg", role: "group", "aria-label": "Масштаб" },
    [["−", "Отдалить", 1.5], ["+", "Приблизить", 1 / 1.5]].map(([t, name, f]) => h("button", { type: "button", class: "seg-btn", "aria-label": name, onclick: () => g.chart.zoom(f) }, t)))),
  box, h("label", { class: "hint tm-keys" }, keys, "Клавиши: пробел — пуск и пауза, → вперёд, ← назад, B купить, S продать"));
  const speed = h("input", { id: "tm-speed", type: "range", min: "1", max: "10", step: "1", value: String(view.speed) });
  speed.addEventListener("input", () => { view.speed = Number(speed.value); $("#tm-speed-v").textContent = `×${view.speed}`; if (g.timer) { pause(); play(); } });
  const leverage = h("select", { id: "tm-leverage" }, T.LEVERAGES.map((x) => h("option", { value: x, selected: x === s.leverage }, x === 1 ? "Без плеча" : `1:${x}`)));
  leverage.addEventListener("change", () => attempt(() => T.setLeverage(s, ctx, Number(leverage.value))) || (leverage.value = String(s.leverage)));
  const input = (id, more) => { const el = textInput(id, "", more); el.addEventListener("input", estimate); return el; };
  const bump = (d) => () => { const el = $("#tm-lots"); el.value = String(Math.max(1, (Math.round(parseNum(el.value)) || 0) + d)); estimate(); };
  put($("#tm-side"),
    h("section", { class: "tm-box", "aria-label": "Воспроизведение" },
      h("div", { class: "tm-player" }, btn("tm-back", "‹", () => goBack(), "", { "aria-label": "Свеча назад" }), btn("tm-play", "Пуск", toggle, "btn-primary"), btn("tm-next", "›", () => { pause(); go(); }, "", { "aria-label": "Свеча вперёд" })),
      h("div", { class: "tm-speed" }, h("label", { for: "tm-speed" }, "Скорость"), speed, h("span", { id: "tm-speed-v" }, `×${view.speed}`)),
      h("progress", { id: "tm-progress", max: String(s.end - s.start), value: "0", "aria-label": "Пройдено свечей" }), h("p", { class: "hint", id: "tm-count" })),
    h("section", { class: "tm-box", "aria-label": "Новая заявка" },
      group("seg", "Тип заявки", TYPES, (k) => k === view.type, (k) => { view.type = k; $("#tm-price-f").hidden = k === "market"; if (k !== "market" && !$("#tm-price").value) $("#tm-price").value = plain(T.priceNow(s, ctx)); estimate(); }, "tm-type"),
      h("div", { id: "tm-price-f", hidden: view.type === "market" }, field("tm-price", "Цена заявки", input("tm-price"))),
      field("tm-lots", `Объём, лотов${ctx.lot > 1 ? ` (1 лот = ${fmtNum(ctx.lot)} шт.)` : ""}`, h("div", { class: "tm-lots" }, btn(null, "−", bump(-1), "", { "aria-label": "Меньше" }), input("tm-lots"), btn(null, "+", bump(1), "", { "aria-label": "Больше" }))),
      h("div", { class: "tm-quick", role: "group", "aria-label": "Доля денег на покупку" }, h("span", {}, "Купить на"), [10, 25, 50, 100].map((x) => btn(null, `${x}%`, () => share(x / 100), "btn-sm", { "data-share": x }))),
      h("div", { class: "tm-pair" }, field("tm-stop", "Стоп-лосс", input("tm-stop", { placeholder: "цена" })), field("tm-take", "Тейк-профит", input("tm-take", { placeholder: "цена" }))),
      h("div", { class: "tm-quick", role: "group", "aria-label": "Объём по риску на сделку" }, h("span", {}, "Риск на сделку"), [1, 2, 5].map((x) => btn(null, `${x} %`, () => byRisk(x / 100), "btn-sm", { "data-risk": x }))),
      h("div", { class: "tm-pair" }, field("tm-trail", "Трейлинг, %", input("tm-trail", { placeholder: "нет" })), field("tm-leverage", "Плечо", leverage)),
      h("p", { class: "hint", id: "tm-est" }), h("div", { id: "tm-error", role: "alert" }),
      h("div", { class: "tm-pair tm-deal" }, h("button", { type: "button", class: "btn tm-sell", id: "tm-sell", onclick: () => submit(-1) }), h("button", { type: "button", class: "btn tm-buy", id: "tm-buy", onclick: () => submit(1) }))));
  $("#tm-lots").value = String(Math.max(1, Math.floor(T.maxQty(s, ctx, 1, T.priceNow(s, ctx)) / ctx.lot / 10)));
  put($("#tm-lesson"));
  $("#tm-game").hidden = false;
  $("#tm-account").hidden = false;
  const chart = await terminalChart(box, { nameOf: stamp, blind: g.blind, drawings: g.drawings, onHover: legend, onDrawn: (x) => {
    if (x === "second") { if ($("#tm-tool-note")) $("#tm-tool-note").textContent = "Теперь вторая точка."; return; }
    if (g.tool) setTool(null);
    save();
  } });
  if (my !== seq || !g) { chart.destroy(); return; }
  g.chart = chart;
  list = "positions";
  drawBar();
  paint();
  if (tab === "stats") drawStats();
}

function paint() {
  if (!g?.chart) return;
  const { s, ctx } = g, { data } = ctx;
  const n = s.i + 1, c = { buy: "#2E7658", sell: "#A5473D" };
  const mark = (i, side, text) => ({ date: data.dates[i], position: side > 0 ? "belowBar" : "aboveBar", shape: side > 0 ? "arrowUp" : "arrowDown", color: side > 0 ? c.buy : c.sell, text });
  const seen = new Set();
  const open = (x, i) => { const key = `${i}|${x.side}`; if (seen.has(key)) return []; seen.add(key); return [mark(i, x.side, x.side > 0 ? "Покупка" : "Продажа")]; };
  const markers = [...s.trades.flatMap((t) => [...open(t, t.from), mark(t.to, -t.side, signed(t.pnl))]), ...s.positions.flatMap((x) => open(x, x.i))];
  const levels = [...s.positions.flatMap((x) => [{ price: x.price, title: x.side > 0 ? "Покупка" : "Продажа", color: "#427194" }, x.stop && { price: x.stop, title: "Стоп", color: c.sell }, x.take && { price: x.take, title: "Цель", color: c.buy }]),
    ...s.orders.map((o) => ({ price: o.price, title: `${o.side > 0 ? "Купить" : "Продать"} ${lots(o.qty)}`, color: "#8C98A1" }))].filter(Boolean);
  g.shown = { k: cut(data, n), items: ind.rows(data, n) };
  g.chart.draw(g.shown.k, { items: g.shown.items, tf: g.tf, markers, levels });
  g.head ??= h("div", { id: "tm-legend", class: "tm-ohlc" });
  ind.legend(g.chart, g.head, g.shown.items);
  legend(null);
  account();
  estimate();
  lesson();
  $("#tm-name").textContent = g.blind && !g.over ? "Челлендж: бумага скрыта" : g.name;
  $("#tm-progress").value = s.i - s.start;
  $("#tm-count").textContent = `${stamp(data.dates[s.i])}. Свеча ${s.i - s.start} из ${s.end - s.start}`;
  $("#tm-back").disabled = s.i <= s.start || T.touched(s);
  $("#tm-back").title = T.touched(s) ? "Назад нельзя: уже есть сделки или заявки" : "";
  for (const id of ["play", "next", "buy", "sell"]) $(`#tm-${id}`).disabled = s.i >= s.end;
}

function legend(at) {
  if (!g?.head) return;
  const { k, items } = g.shown, i = at ?? k.dates.length - 1;
  const move = i ? k.close[i] / k.close[i - 1] - 1 : NaN;
  const val = (name, v, id = null) => h("span", {}, `${name} `, h("b", { id, class: tone(k.close[i] - k.open[i]) }, price(v)));
  put(g.head, h("b", {}, stamp(k.dates[i])), val("Откр.", k.open[i]), val("Макс.", k.high[i]), val("Мин.", k.low[i]), val("Закр.", k.close[i], "tm-close"), Number.isFinite(move) ? h("span", { class: tone(move) }, pct(move, 2)) : null);
  ind.values(items, i, priceDigits(k.close.at(-1)));
}

// ---------------------------------------------------------------- время

function play() {
  if (!g || g.s.i >= g.s.end || tab !== "sim") return;
  g.timer = setInterval(go, 1000 / view.speed);
  $("#tm-play").textContent = "Пауза";
}

function pause() {
  if (!g?.timer) return;
  clearInterval(g.timer);
  g.timer = null;
  $("#tm-play").textContent = "Пуск";
}

const toggle = () => (g.timer ? pause() : play());

function goBack() {
  pause();
  if (T.back(g.s)) { paint(); save(); }
}

function go() {
  const { s, ctx } = g, until = LESSONS[g.lesson]?.until, before = until && !reached(until);
  const r = T.step(s, ctx);
  if (!r) return finish();
  const text = report(r.events, r.gapDays);
  if (s.i >= s.end) finish(text);
  paint();
  save();
  if (before && reached(until)) {
    pause();
    say("info", `${text}Урок дошёл до конца: разбор открыт над графиком.`);
    $("#tm-lesson-after").scrollIntoView({ block: "center" });
  }
}

/** Рассказать, что произошло на свече; сделка закрылась или торгов не было — пауза, чтобы успеть прочитать. */
function report(events, gapDays = 0) {
  const text = [];
  let stop = false, bad = false;
  if (gapDays > 6 && !g.blind) { text.push(`Торгов не было ${gapDays - 1} дн.: ни продать, ни сработать стопу было нельзя.`); stop = true; }
  for (const e of events) {
    if (e.kind === "open") { if (e.pending) g.flags.add("filled"); text.push(`${e.side > 0 ? "Куплено" : "Продано"} ${lots(e.qty)} лот. по ${price(e.price)}.`); }
    if (e.kind === "reject") { text.push(`Заявка на ${lots(e.qty)} лот. снята: не хватило средств.`); stop = bad = true; }
    if (e.kind === "dividend") text.push(`${e.amount > 0 ? "Получены дивиденды" : "Короткая позиция: дивиденды уплачены"} ${fmtRub(Math.abs(e.amount))}.`);
    if (e.kind === "close") { text.push(`Закрыто ${lots(e.qty)} лот. по ${price(e.close)} ${WHY[e.why]}${e.gap ? " (цена открылась уже за ним)" : ""}: ${signed(e.pnl)}.`); stop = true; bad ||= e.why === "margin"; }
  }
  if (stop) pause();
  if (text.length) say(bad ? "warn" : "info", text.join(" "));
  return text.length ? `${text.join(" ")} ` : "";
}

function finish(before = "") {
  pause();
  if (g.over) return;
  g.over = true;
  const { s, ctx } = g, x = T.stats(s, ctx), won = x.total >= x.hold;
  const head = g.blind ? `Это ${g.name}, ${fmtDate(ctx.data.dates[s.start])} - ${fmtDate(ctx.data.dates[s.end])}. ` : "История закончилась. ";
  say(won ? "ok" : "info", `${before}${head}Ваш результат ${pct(x.total)}, если бы купили в начале и держали: ${pct(x.hold)}. ${won ? "Вы не хуже." : "Просто держать было выгоднее."} `,
    btn("tm-to-stats", "Разбор сделок", () => showTab("stats")), " ", g.blind ? btn("tm-again", "Ещё челлендж", challenge) : btn("tm-again", "Начать заново", () => start({ lesson: g.lesson })));
  if (g.blind) drawBar();
}

// ---------------------------------------------------------------- заявка

/** Выполнить действие со счётом; ошибку правил показать словами. → получилось ли. */
function attempt(fn) {
  put($("#tm-error"));
  try {
    const events = fn();
    if (Array.isArray(events)) report(events);
    paint();
    save();
    return true;
  } catch (e) {
    if (!(e instanceof RangeError) || !ERRORS[e.message]) throw e;
    put($("#tm-error"), notice("error", ERRORS[e.message]));
    return false;
  }
}

const num = (id) => { const t = $(id).value.trim(); return t === "" ? null : parseNum(t); };

function ticket() {
  const at = view.type === "market" ? T.priceNow(g.s, g.ctx) : num("#tm-price") ?? NaN;
  const trail = num("#tm-trail");
  return { type: view.type, guard: num("#tm-stop") ?? (trail > 0 && trail < 100 ? at * (1 - trail / 100) : null), price: at, qty: (parseNum($("#tm-lots").value) || 0) * g.ctx.lot, stop: num("#tm-stop"), take: num("#tm-take"), trail: trail === null ? null : trail / 100 };
}

function submit(side) {
  if (!g || g.s.i >= g.s.end) return;
  const { s, ctx } = g, o = { ...ticket(), side };
  const ok = attempt(() => {
    if (LESSONS[g.lesson]?.auto && !T.touched(s)) {
      const p = T.priceNow(s, ctx), gap = 2 * T.atr(ctx.data)[s.i];
      Object.assign(o, { type: "market", stop: p - side * gap, take: p + side * 2 * gap, trail: null });
      o.qty = Math.max(ctx.lot, T.qtyForRisk(s, ctx, side, p, o.stop, 0.01).qty);
    }
    if (o.type === "market") return T.market(s, ctx, o);
    T.place(s, ctx, o);
    g.flags.add(o.type);
    list = "orders";
    say("info", `Заявка поставлена: ${side > 0 ? "купить" : "продать"} ${lots(o.qty)} лот. по ${price(o.price)}.`);
    return null;
  });
  // уровни относились к этой сделке: в следующей они окажутся не с той стороны цены
  if (ok) { for (const id of ["stop", "take"]) $(`#tm-${id}`).value = ""; list = o.type === "market" ? "positions" : list; account(); estimate(); }
}

function share(part) {
  const { s, ctx } = g, p = ticket().price;
  if (p > 0) $("#tm-lots").value = String(Math.floor((T.maxQty(s, ctx, 1, p) * part) / ctx.lot));
  estimate();
}

function byRisk(part) {
  const { s, ctx } = g, { price: p, guard: stop } = ticket();
  put($("#tm-error"));
  if (!(stop > 0) || !(p > 0) || stop === p) { put($("#tm-error"), notice("error", "Сначала укажите стоп-лосс: от него считается риск.")); $("#tm-stop").focus(); return; }
  const { qty, capped } = T.qtyForRisk(s, ctx, stop < p ? 1 : -1, p, stop, part);
  if (!qty) { put($("#tm-error"), notice("error", "Даже один лот рискует больше. Поставьте стоп ближе или увеличьте риск.")); return; }
  $("#tm-lots").value = String(qty / ctx.lot);
  estimate(capped ? " Объём ограничен деньгами на счёте." : "");
}

function estimate(more = "") {
  if (!g) return;
  const { s, ctx } = g, { price: p, qty, guard: stop } = ticket(), cur = T.priceNow(s, ctx), eq = T.equityAt(s, cur);
  $("#tm-buy").replaceChildren("Купить", h("small", {}, price(view.type === "market" ? cur : p)));
  $("#tm-sell").replaceChildren("Продать", h("small", {}, price(view.type === "market" ? cur : p)));
  if (!(p > 0) || !(qty > 0)) { $("#tm-est").textContent = "Укажите цену и объём."; return; }
  const loss = stop > 0 ? qty * (Math.abs(p - stop) + ctx.fee * (p + stop)) : null;
  $("#tm-est").textContent = `Сумма ${fmtRub(qty * p)}${s.leverage > 1 ? `, залог ${fmtRub((qty * p) / s.leverage)}` : ""}. Доступно: купить ${lots(T.maxQty(s, ctx, 1, p))}, продать ${lots(T.maxQty(s, ctx, -1, p))} лот. ` +
    `${loss === null ? "Стоп не задан: убыток не ограничен." : `Стоп обойдётся в ${fmtRub(loss)}, это ${fmtPct(loss / eq, 1)} счёта.`}${typeof more === "string" ? more : ""}`;
}

// ---------------------------------------------------------------- счёт и списки

function account() {
  const { s, ctx } = g, p = T.priceNow(s, ctx), eq = T.equityAt(s, p), margin = T.marginAt(s, p), gain = eq - s.initial;
  const item = (id, name, value, cls = "") => h("div", {}, h("span", {}, name), h("b", { id: `tm-${id}`, class: cls }, value));
  const wins = s.trades.filter((t) => t.pnl > 0).length;
  put($("#tm-state"), item("balance", "Баланс", fmtRub(s.balance)), item("equity", "Средства", fmtRub(eq)), item("gain", "Результат", `${signed(gain)} (${pct(gain / s.initial)})`, tone(gain)),
    item("margin", "Залог", fmtRub(margin)), item("level", "Уровень залога", margin ? fmtPct(eq / margin, 0) : "—"), item("deals", "Сделок", String(s.trades.length)), item("wins", "Прибыльных", s.trades.length ? fmtPct(wins / s.trades.length, 0) : "—"));
  for (const id of ["closeall", "half", "even", "reverse"]) $(`#tm-${id}`).disabled = !s.positions.length;
  $("#tm-cancelall").disabled = !s.orders.length;
  $("#tm-csv").disabled = !s.trades.length;
  const counts = { positions: s.positions.length, orders: s.orders.length, history: s.trades.length };
  for (const b of $$("#tm-lists button")) { b.textContent = `${{ positions: "Позиции", orders: "Заявки", history: "История" }[b.dataset.k]} ${counts[b.dataset.k]}`; b.setAttribute("aria-pressed", String(b.dataset.k === list)); }
  // таблица пересобирается, только если изменился состав: иначе при проигрывании теряются нажатия и фокус
  const key = `${list}|${s.positions.map((x) => [x.id, x.qty, x.stop, x.take])}|${s.orders.map((o) => o.id)}|${s.trades.length}|${g.over}`;
  if ($("#tm-table").dataset.key !== key || $("#tm-table").game !== g) {
    $("#tm-table").dataset.key = key;
    $("#tm-table").game = g;
    put($("#tm-table"), LISTS[list]());
  }
  for (const x of s.positions) {
    const row = $(`#tm-table tr[data-id="${x.id}"]`);
    if (!row) continue;
    const pnl = x.side * x.qty * (p - x.price) - x.fee + x.extra;
    $("[data-now]", row).textContent = price(p);
    Object.assign($("[data-pnl]", row), { textContent: `${signed(pnl)} (${pct(pnl / (x.qty * x.price))})`, className: `num ${tone(pnl)}` });
  }
}

const table = (heads, rows) => tableWrap(h("table", { class: "sim-table tm-list" }, h("thead", {}, h("tr", {}, heads.map((t) => h("th", { scope: "col" }, t)))), h("tbody", {}, rows)));
const cell = (label, value, more = {}) => h("td", { class: "num", "data-label": label, ...more }, value);
const sideName = (x) => h("th", { scope: "row", class: x.side > 0 ? "pos" : "neg" }, x.side > 0 ? "Покупка" : "Продажа");

const LISTS = {
  positions() {
    const { s, ctx } = g;
    if (!s.positions.length) return h("p", { class: "tm-empty" }, "Открытых позиций нет. Задайте объём и нажмите «Купить» или «Продать».");
    return table(["Тип", "Лотов", "Вход", "Сейчас", "Стоп-лосс", "Тейк-профит", "Результат", "Действие"], s.positions.map((x) => {
      const input = (key, name) => {
        const el = textInput(null, plain(x[key]), { "aria-label": `${name} позиции`, "data-exit": key, placeholder: "нет" });
        el.addEventListener("focus", pause);
        el.addEventListener("change", () => {
          const read = (k) => { const e = $(`tr[data-id="${x.id}"] [data-exit="${k}"]`), t = e.value.trim(); return t === plain(x[k]) ? x[k] : t === "" ? null : parseNum(t); };
          if (!attempt(() => T.setExits(s, ctx, x.id, { stop: read("stop"), take: read("take") }))) { el.value = plain(x[key]); $("#tm-error").scrollIntoView({ block: "nearest" }); }
        });
        return el;
      };
      return h("tr", { "data-id": x.id }, sideName(x), cell("Лотов", lots(x.qty)), cell("Вход", price(x.price)), cell("Сейчас", "", { "data-now": true }), cell("Стоп-лосс", input("stop", "Стоп-лосс")), cell("Тейк-профит", input("take", "Тейк-профит")),
        cell("Результат", "", { "data-pnl": true }), h("td", {}, btn(null, "Закрыть", () => attempt(() => T.closeNow(s, ctx, { id: x.id })))));
    }));
  },
  orders() {
    const { s, ctx } = g;
    if (!s.orders.length) return h("p", { class: "tm-empty" }, "Отложенных заявок нет.");
    return table(["Тип", "Вид", "Лотов", "Цена", "Стоп-лосс", "Тейк-профит", "Поставлена", "Действие"], s.orders.map((o) => h("tr", {}, sideName(o), cell("Вид", o.type === "limit" ? "Лимит" : "Стоп"), cell("Лотов", lots(o.qty)), cell("Цена", price(o.price)),
      cell("Стоп-лосс", o.stop ? price(o.stop) : "—"), cell("Тейк-профит", o.take ? price(o.take) : "—"), cell("Поставлена", stamp(ctx.data.dates[o.i])), h("td", {}, btn(null, "Отменить", () => attempt(() => T.cancel(s, o.id)))))));
  },
  history: () => (g.s.trades.length ? tradesTable(g.s, g.ctx, stamp) : h("p", { class: "tm-empty" }, "Закрытых сделок пока нет.")),
};

const tradesTable = (s, ctx, when) => table(["Тип", "Штук", "Открыта", "Вход", "Закрыта", "Выход", "Как закрыта", "Результат"], s.trades.slice().reverse().map((t) => h("tr", {}, sideName(t), cell("Штук", fmtNum(t.qty)), cell("Открыта", when(ctx.data.dates[t.from])), cell("Вход", price(t.open)),
  cell("Закрыта", when(ctx.data.dates[t.to])), cell("Выход", price(t.close)), cell("Как закрыта", WHY[t.why]), h("td", { class: `num ${tone(t.pnl)}`, "data-label": "Результат" }, `${signed(t.pnl)}${t.r === null ? "" : ` (${signed(t.r, (v) => fmtNum(v, 1))}R)`}`))));

function exportCsv() {
  const { s, ctx } = g, dot = (v, d = 2) => (v === null ? "" : v.toFixed(d).replace(".", ","));
  downloadCsv("finserv-simulator.csv", [["Тип", "Штук", "Открыта", "Вход", "Закрыта", "Выход", "Как закрыта", "Результат, руб.", "R"],
    ...s.trades.map((t) => [t.side > 0 ? "Покупка" : "Продажа", t.qty, stamp(ctx.data.dates[t.from]), dot(t.open, 4), stamp(ctx.data.dates[t.to]), dot(t.close, 4), WHY[t.why], dot(t.pnl), dot(t.r)])]);
}

function lesson() {
  const x = LESSONS[g.lesson];
  if (!x) return;
  const done = x.steps.map(([, test]) => test(g.s));
  put($("#tm-lesson"), h("div", { class: "tm-lesson" }, h("b", {}, `Урок: ${x.title}`), x.at ? h("p", {}, x.about) : null, h("ol", {}, x.steps.map(([text], i) => h("li", { class: done[i] ? "is-done" : null }, `${text}${done[i] ? " ✓" : ""}`))),
    x.after && done.at(-1) ? h("p", { id: "tm-lesson-after" }, x.after) : null,
    x.after && done.at(-1) && !done[0] ? h("p", {}, "Была сделка без стоп-лосса, поэтому урок не засчитан. Чтобы пройти его заново, нажмите «Сброс».") : null,
    done.every(Boolean) ? h("p", {}, g.lesson + 1 < LESSONS.length ? "Урок пройден. Следующий — в меню «Уроки»." : "Урок пройден. Теперь попробуйте челлендж.") : null));
}

// ---------------------------------------------------------------- статистика

const coef = (v, d = 2) => (v === null ? "—" : fmtNum(v, d));

function statCards(x, none) {
  const money = (v) => (v === null ? "—" : signed(v));
  return h("div", { class: "kpis tm-kpis" },
    kpi("Результат", signed(x.gain), pct(x.total), tone(x.gain)), kpi("Купил и держал", pct(x.hold), "без плеча, с дивидендами", tone(x.hold)), kpi("Просадка", fmtPct(x.drawdown, 1), "по закрытиям свечей"),
    kpi("Сделок", String(x.n), x.n ? `прибыльных ${fmtPct(x.winRate, 0)}` : none), kpi("Фактор прибыли", x.n && x.profitFactor === null ? "∞" : coef(x.profitFactor), "прибыль / убыток"), kpi("Средняя сделка", money(x.expectancy), "со всеми расходами", tone(x.expectancy)),
    kpi("Прибыль к убытку", coef(x.payoff), "средние, раз"), kpi("Средний R", coef(x.avgR), x.nR ? `сделок со стопом: ${x.nR}` : "стоп нужен при открытии", tone(x.avgR)), kpi("Лучшая и худшая", money(x.best), money(x.worst)),
    kpi("Серии", `${x.winStreak} / ${x.lossStreak}`, "прибылей / убытков подряд"), kpi("В сделке", x.bars === null ? "—" : fmtNum(x.bars, 1), "свечей в среднем"), kpi("Комиссии", fmtRub(x.fees), `дивиденды ${fmtRub(x.dividends)}, заём ${fmtRub(x.carry)}`));
}

const plural = (n, one, few, many) => { const a = n % 100, b = n % 10; return `${fmtNum(n)} ${a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many}`; };
const deals = (n) => plural(n, "сделка", "сделки", "сделок");
/** Вывод разбора → [заголовок, пояснение]. */
const REVIEW = {
  margin: (x) => [`Принудительно закрыто: ${deals(x.n)}`, `Средства упали ниже половины залога, и позиции закрылись сами. Итог этих сделок ${signed(x.pnl)}.`],
  stops: (x) => (x.good ? ["Стоп-лосс был в каждой сделке", "Убыток каждой сделки был посчитан ещё до входа."]
    : [`Без стоп-лосса при открытии: ${x.n} из ${x.of}`, `Итог этих сделок ${signed(x.pnl)}. Без стопа размер возможного убытка заранее не известен.`]),
  risk: (x) => [`Самый большой риск в одной сделке: ${fmtPct(x.share, 1)} средств`, `Пять таких убытков подряд забрали бы около ${fmtPct(1 - (1 - Math.min(1, x.share)) ** 5, 0)} денег.`],
  average: (x) => [`Добавляли к убыточной позиции: ${plural(x.n, "раз", "раза", "раз")}`, "Новый вход был по цене хуже средней цены позиции. Вложенная сумма росла, пока сделка была в минусе."],
  holding: (x) => (x.good ? ["Убытки закрывали быстрее прибыли", `В среднем ${fmtNum(x.loss, 1)} свечи против ${fmtNum(x.win, 1)}.`]
    : ["Убытки держали дольше прибыли", `В среднем ${fmtNum(x.loss, 1)} свечи против ${fmtNum(x.win, 1)}. Так бывает, когда ждут возврата цены, а прибыль спешат забрать.`]),
  one: (x) => [`Одна сделка дала ${fmtPct(x.share, 0)} всех убытков`, `Её итог ${signed(x.pnl)}. Все остальные убытки вместе меньше.`],
  costs: (x) => [`Расходы: ${fmtRub(x.fees + x.carry)}`, `Комиссии ${fmtRub(x.fees)}, плата за заём ${fmtRub(x.carry)}. ${x.share === null ? "" : `Вместе это ${fmtPct(x.share, 0)} результата до расходов. `}${x.carry > x.fees ? "Больше всего стоил заём: он дорожает с каждым днём сделки." : "Больше всего стоили комиссии: их платят с каждой сделки."}`],
  hold: (x) => [x.good ? "Результат не хуже, чем просто купить и держать" : "Просто купить и держать было выгоднее", `У вас ${pct(x.total)}, у «купил и держал» ${pct(x.hold)}. Ваш счёт падал от максимума на ${fmtPct(Math.abs(x.drawdown), 1)}.`],
};

function reviewBox() {
  const items = T.review(g.s, g.ctx), n = new Set(g.s.trades.map((t) => t.pos)).size;
  return h("section", { class: "tm-review", id: "tm-review", "aria-labelledby": "tm-review-t" }, h("h3", { id: "tm-review-t" }, "Разбор сделок"),
    items.length ? h("ul", {}, items.map((x) => { const [title, text] = REVIEW[x.id](x); return h("li", { class: x.good ? "is-good" : "is-bad", "data-id": x.id }, h("b", {}, h("span", { class: "sr-only" }, x.good ? "Получилось: " : "Обратите внимание: "), title), h("span", {}, text)); }))
      : h("p", { class: "tm-empty" }, "Закройте хотя бы одну сделку, и здесь появится разбор."),
    items.length ? h("p", { class: "hint" }, `${g.s.positions.length ? "Открытые позиции учтены только в расходах, докупках и общем итоге. " : ""}${n < 10 ? `Закрытых сделок: ${fmtNum(n)}, этого мало, чтобы судить о навыке. ` : ""}Это факты о прошлой игре, а не советы, что покупать.`) : null);
}

function drawStats() {
  const box = $("#tm-stats");
  destroyChart($("#tm-equity-chart"));
  if (!g) { put(box, h("p", { class: "tm-empty" }, "Сначала начните симуляцию.")); return; }
  const { s, ctx } = g, x = T.stats(s, ctx);
  put(box, reviewBox(), statCards(x, "пока не было"), h("div", { class: "chart-box sim-chart" }, h("canvas", { id: "tm-equity-chart", role: "img", "aria-label": "Средства счёта по свечам" })),
    h("p", { class: "hint" }, "R — результат сделки в долях первоначального риска: +2R значит, что заработано вдвое больше, чем было поставлено под стоп."));
  equityChart($("#tm-equity-chart"), s, ctx, !g.blind || g.over);
}

function equityChart(el, s, ctx, named = true) {
  lineChart(el, { series: [{ name: "Средства", dates: s.equity.map((_, i) => (named ? ctx.data.dates[s.start + i] : String(i).padStart(3, "0"))), values: s.equity }], yTitle: "₽", yFormat: "money" });
}

// ---------------------------------------------------------------- бэктест

function drawBacktest() {
  const f = { id: "ma", tf: "D" };
  const select = (id, items, onChange) => { const el = h("select", { id }, items.map(([k, v]) => h("option", { value: k }, v))); el.addEventListener("change", () => onChange?.(el.value)); return el; };
  const params = h("div", { class: "form-grid" }), about = h("p", { class: "hint" });
  const strategy = (id) => {
    f.id = id;
    const x = T.STRATEGIES[id];
    about.textContent = x.about;
    put(params, x.params.map(([k, name, v]) => field(`tm-p-${k}`, name, textInput(`tm-p-${k}`, String(v)))));
  };
  const periods = select("tm-bt-years", BT_PERIODS.D);
  periods.value = "5";
  const tf = select("tm-bt-tf", [["D", "1 день"], ["60", "1 час"], ["10", "10 минут"]], (v) => put(periods, BT_PERIODS[v].map(([k, name]) => h("option", { value: k }, name))));
  const ticker = h("input", { id: "tm-bt-ticker", type: "search", value: g?.blind ? "SBER" : q.s });
  const tickerField = field("tm-bt-ticker", "Бумага", ticker);
  put($("#tm-backtest"), h("form", { class: "card form-card", id: "tm-bt-form", novalidate: true, onsubmit: (e) => { e.preventDefault(); runBacktest(f); } },
    h("div", { class: "form-grid" }, tickerField, field("tm-bt-tf", "Свечи", tf), field("tm-bt-years", "Период до сегодня", periods), field("tm-bt-id", "Стратегия", select("tm-bt-id", entries(T.STRATEGIES).map(([k, v]) => [k, v.name]), strategy))), about, params,
    h("div", { class: "form-grid" }, field("tm-bt-stop", "Стоп-лосс, %", textInput("tm-bt-stop", "", { placeholder: "нет" })), field("tm-bt-take", "Тейк-профит, %", textInput("tm-bt-take", "", { placeholder: "нет" })), field("tm-bt-share", "Доля счёта в сделке, %", textInput("tm-bt-share", "100")),
      field("tm-bt-short", "Сигнал на продажу", select("tm-bt-short", [["", "Закрыть покупку"], ["1", "Закрыть и продать в короткую"]]))),
    h("div", { class: "form-actions" }, h("button", { type: "submit", class: "btn btn-primary", id: "tm-bt-run" }, "Запустить"), h("span", { class: "status", id: "tm-bt-status", role: "status", "aria-live": "polite" }))), h("div", { id: "tm-bt-out" }));
  attachSearch(ticker, { onPick: (k) => { ticker.value = k; } });
  strategy(f.id);
}

async function runBacktest(f) {
  const my = seq, out = $("#tm-bt-out");
  await withBusy($("#tm-bt-run"), $("#tm-bt-status"), async (status) => {
    destroyChart($("#tm-bt-chart"));
    put(out);
    try {
      if (isDemo()) throw new UserError("Бэктесту нужны свечи биржи, в демо-режиме их нет.");
      const x = T.STRATEGIES[f.id], params = {};
      for (const [k, name, , min, max] of x.params) {
        params[k] = parseNum($(`#tm-p-${k}`).value);
        if (!(params[k] >= min && params[k] <= max) || (k !== "m" && !Number.isInteger(params[k]))) throw new UserError(`${name}: ${k === "m" ? "число" : "целое число"} от ${min} до ${max}.`);
      }
      if (params.fast >= params.slow) throw new UserError("Быстрая средняя должна быть короче медленной.");
      const part = (id, name, max, empty) => { const t = $(id).value.trim(); if (!t && empty) return null; const v = parseNum(t); if (!(v > 0 && v <= max)) throw new UserError(`${name}: от 0 до ${max} %.`); return v / 100; };
      const stopPct = part("#tm-bt-stop", "Стоп-лосс", 99, true), takePct = part("#tm-bt-take", "Тейк-профит", 1000, true), share = part("#tm-bt-share", "Доля счёта", 100, false);
      const short = Boolean($("#tm-bt-short").value);
      if (short && takePct >= 1) throw new UserError("Для коротких сделок тейк-профит должен быть меньше 100 %.");
      const s = $("#tm-bt-ticker").value.trim().toUpperCase(), tf = $("#tm-bt-tf").value;
      if (!s) throw new UserError("Выберите бумагу.");
      const today = requireEngine().data.todayIso(), from = addDays(today, -Math.round(Number($("#tm-bt-years").value) * 365.25));
      status("Загружаю свечи…");
      const [c, rate] = await Promise.all([loadCandles(s, tf, addDays(from, -TFS[tf][2]), today), loadRate()]);
      if (my !== seq) return;
      const { data } = c, first = Math.max(0, data.dates.findIndex((d) => d >= from)), end = data.dates.length - 1;
      if (end - first < 30) throw new UserError(`У ${s} за этот период меньше 30 свечей. Выберите период длиннее.`);
      status("Считаю…");
      await nextFrame();
      const ctx = { data, lot: c.lot, fee: T.FEE, dividends: c.dividends, rate };
      bt = { ctx, s: T.backtest(ctx, { id: f.id, params, start: first, end, share, short, stopPct, takePct }) };
      const st = T.stats(bt.s, ctx), when = (d) => `${fmtDate(d.slice(0, 10))}${d.length > 10 ? ` ${d.slice(11)}` : ""}`;
      put(out, h("section", { class: "card", "aria-labelledby": "tm-bt-t" }, h("h3", { class: "card-title", id: "tm-bt-t", tabindex: "-1" }, `${x.name}: ${c.name}`), h("p", { class: "card-sub" }, `${when(data.dates[first])} - ${when(data.dates[end])}, свечей: ${end - first + 1}. Счёт ${fmtRub(bt.s.initial)}, комиссия 0,05 % с каждой стороны.`),
        statCards(st, "сигналов не было"), bt.s.positions.length ? h("p", { class: "hint" }, "Последняя позиция ещё открыта: она учтена в результате, но не в списке сделок.") : null,
        rate ? null : notice("warn", "Ставка для платы за заёмные деньги не загрузилась: результат коротких сделок завышен."),
        st.n && st.n < 30 ? notice("warn", `Сделок всего ${st.n}. По такому числу нельзя отличить хорошую стратегию от везения.`) : null,
        h("div", { class: "chart-box sim-chart" }, h("canvas", { id: "tm-bt-chart", role: "img", "aria-label": "Средства счёта в бэктесте" })),
        bt.s.trades.length ? h("details", { class: "sim-more" }, h("summary", {}, "Все сделки"), tradesTable(bt.s, ctx, when)) : null,
        h("p", { class: "hint" }, "Сигнал берётся по закрытию свечи, сделка проходит по открытию следующей. Если подбирать параметры под прошлое, результат будет красивым, но повторится вряд ли: проверяйте их на другом периоде и другой бумаге. Это не рекомендация.")));
      equityChart($("#tm-bt-chart"), bt.s, ctx);
      $("#tm-bt-t").focus({ preventScroll: true });
    } catch (e) {
      if (my === seq) put(out, errorNotice(e));
    }
  });
}

// ---------------------------------------------------------------- страница

const act = (fn) => () => { pause(); attempt(fn); };

export function init() {
  put($("#tm-root"), h("div", { class: "tm-bar", id: "tm-bar" }), h("div", { class: "chip-list tm-menu", id: "tm-menu" }), h("div", { class: "card tm-drawer", id: "tm-drawer", hidden: true }),
    h("div", { id: "tm-sim" }, h("span", { class: "status", id: "tm-status", role: "status", "aria-live": "polite" }), h("div", { id: "tm-lesson" }),
      h("div", { class: "tm-game", id: "tm-game", hidden: true }, h("section", { class: "card tm-left", id: "tm-left", "aria-label": "График" }), h("div", { class: "card tm-side", id: "tm-side" })),
      h("div", { id: "tm-note", role: "status", "aria-live": "polite" }),
      h("section", { class: "card tm-account", id: "tm-account", "aria-label": "Счёт", hidden: true }, h("div", { class: "tm-state", id: "tm-state" }),
        h("div", { class: "tm-row" }, group("seg", "Список", [["positions", "Позиции"], ["orders", "Заявки"], ["history", "История"]], (k) => k === list, (k) => { list = k; if (g) account(); }, "tm-lists"),
          h("div", { class: "tm-acts" }, btn("tm-closeall", "Закрыть всё", act(() => T.closeNow(g.s, g.ctx))), btn("tm-half", "Закрыть 50 %", act(() => { const x = T.closeNow(g.s, g.ctx, { share: 0.5 }); if (!x.length) say("warn", "Половину одного лота закрыть нельзя."); return x; })),
            btn("tm-even", "В безубыток", act(() => { const n = T.breakeven(g.s, g.ctx); say("info", n ? "Стоп прибыльных позиций перенесён на цену входа." : "Прибыльных позиций без такого стопа нет."); })), btn("tm-reverse", "Развернуть", act(() => T.reverse(g.s, g.ctx))),
            btn("tm-cancelall", "Снять заявки", act(() => { g.s.orders = []; })), btn("tm-csv", "CSV", exportCsv), btn("tm-reset", "Сброс", () => leave(() => (g?.blind ? challenge() : start({ lesson: g?.lesson }))), "btn-sm btn-ghost"))),
        h("div", { id: "tm-table" }))),
    h("div", { id: "tm-backtest", hidden: true }), h("div", { class: "card", id: "tm-stats", hidden: true }),
    h("details", { class: "sim-more tm-rules" }, h("summary", {}, "Как считает симулятор"), h("ul", {}, [
      "Рыночная сделка проходит по цене закрытия текущей свечи, комиссия 0,05 % с каждой стороны. Стакана, проскальзывания и налога нет, поэтому в жизни результат обычно хуже.",
      "Порядок цен внутри свечи неизвестен. Считаем, что цена сначала пошла против позиции: если задеты и стоп, и цель, сработал стоп. Шаг назад доступен до первой сделки, а торговать можно только с последней открытой свечи.",
      "При разрыве цены стоп исполняется по открытию свечи, то есть хуже, чем указан.",
      "Встречная сделка сначала закрывает открытую позицию. Продажа без позиции открывает короткую: заработок на падении.",
      "Плечо берёт деньги в долг. За перенос через ночь списывается безрисковая ставка того времени, брокеры обычно берут больше. Если средства упали ниже половины залога, позиции закрываются принудительно. При резком разрыве цены счёт может уйти в минус: так бывает и в жизни.",
      "Дивиденды зачисляются до налога в первый день без дивиденда, с короткой позиции они списываются. Прошлые цены и лоты пересчитаны на сегодняшние акции.",
      "Счёт хранится только в вашем браузере. Это тренировка на прошлом, а не прогноз и не индивидуальная инвестиционная рекомендация."].map((t) => h("li", {}, t)))));
  document.addEventListener("keydown", (e) => {
    if ($("#panel-terminal").hidden || tab !== "sim" || !g?.chart || !view.keys || $("#tm-game").inert || e.ctrlKey || e.metaKey || e.altKey || e.repeat && e.code !== "ArrowRight" && e.code !== "ArrowLeft") return;
    const el = e.target.closest?.("input, select, textarea, [contenteditable], dialog");
    if (el || (e.code === "Space" && e.target.closest?.("button, a, summary"))) return;
    const run = { Space: toggle, ArrowRight: () => { pause(); go(); }, ArrowLeft: goBack, KeyB: () => submit(1), KeyS: () => submit(-1) }[e.code];
    if (!run) return;
    e.preventDefault();
    run();
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
}

export async function onShow({ query }) {
  const my = ++seq;
  try {
    requireEngine();
    T ??= await import("../lib/terminal.js");
    ind ??= createIndicators({ T, onChange: paint });
    if (my !== seq) return;
    const saved = readSaved();
    const asked = ["s", "tf", "sc", "d"].some((k) => query.has(k));
    if (asked || !saved) {
      const d = query.get("d") ?? "", ok = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && d < addDays(requireEngine().data.todayIso(), -13);
      const sc = T.SCENARIOS.some((x) => x.id === query.get("sc")) ? query.get("sc") : ok ? "" : "covid";
      q = { s: (query.get("s") || "SBER").trim().toUpperCase(), tf: Object.hasOwn(TFS, query.get("tf")) ? query.get("tf") : "D", sc, d: sc ? "" : d };
    } else q = { ...saved.q };
    const same = saved && entries(q).every(([k, v]) => saved.q[k] === v);
    drawBar();
    showTab("sim");
    await start(same ? { saved, lesson: LESSONS[saved.lesson] ? saved.lesson : null } : {});
  } catch (e) {
    if (my === seq) put($("#tm-note"), errorNotice(e));
  }
}

export function onHide() {
  seq++;
  closeGame();
  destroyChart($("#tm-equity-chart"));
  destroyChart($("#tm-bt-chart"));
  put($("#tm-note"));
  put($("#tm-backtest"));
}
