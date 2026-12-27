// Портфель на истории #/simulator/portfolio: портфель, бумага или «Мой портфель» на истории в разных сценариях.
// Все расчёты — web/lib/simulator.js; состояние формы — в адресе страницы (состав «Моего портфеля» в адрес не попадает).

import { fact, registerFacts } from "./assistant.js";
import { destroyChart, lineChart } from "./charts.js";
import { DATA_BASE } from "./config.js";
import { $, $$, errorNotice, h, nextFrame, notice, put, tableWrap, withBusy } from "./dom.js";
import { assetLabel, entries, requireEngine, UserError } from "./engine.js";
import { fmtDate, fmtNum, fmtPct, fmtRub, parseNum } from "./format.js";
import { store } from "./portfolio-store.js";
import { href, setQuery } from "./router.js";
import { attachSearch } from "./search.js";
import { getMany } from "./source.js";
import { isDemo } from "./state.js";

const HISTORY_FROM = "2003-01-01";
const BENCH = "MCFTR";
/** С чем сравнить: ключ → [название, подпись итога]. */
const COMPARE = { MCFTR: ["Индекс Мосбиржи", "с дивидендами"], RGBITR: ["Индекс ОФЗ", "с купонами"], CORP_CHAIN: ["Индекс корп. облигаций", "с купонами"], GOLD_CBR: ["Золото", "по учётной цене Банка России"] };
const DEPOSIT_FROM = "2014-01-01";     // первая ставка в deposit_rate.json
const LAZY = "Ленивые портфели";
const MAX_ASSETS = 10;
const HORIZONS = [1, 3, 5, 10];
const SOURCES = [["pf", "Готовый портфель"], ["asset", "Один актив"], ["own", "Свои доли"], ["my", "Мой портфель"]];
const QUICK = [["MCFTR", "Акции"], ["RGBITR", "ОФЗ"], ["CORP_CHAIN", "Корп. облигации"], ["GOLD_CBR", "Золото"], ["RUONIA", "Денежный рынок"]];
const DEFAULT_P = { pf: "60-40", asset: "SBER", own: "MCFTR:50,RGBITR:30,GOLD_CBR:20", my: "" };
const DEFAULTS = { src: "pf", p: DEFAULT_P.pf, sum: "100000", add: "0", from: "", till: "", reb: "A", fee: "0", cmp: BENCH, h: "5", drop: "20", wait: "12" };
const NAMES = { cash: "Безрисковая ставка", paid: "Вложено", deposit: "Вклад" };
const GREY = "#8C98A1", SAND = "#B08A3C", BLUE = "#427194", ROSE = "#C46A60", GREEN = "#5E9C80", VIOLET = "#7A5C99";

let lib = null;          // web/lib/simulator.js
let ready = null;        // готовые портфели {slug: {name, weights, fee}}
let q = { ...DEFAULTS };
let last = null;         // {frame, cfg, name, …} последнего расчёта
let facts = [];
let seq = 0;
let toBacktest = () => {};

registerFacts("/simulator/portfolio", () => (last ? facts : []));

// ---------------------------------------------------------------- форма

const years = (n) => `${n} ${n === 1 ? "год" : n < 5 ? "года" : "лет"}`;
const seriesName = (k, bench) => (k === "~bench" ? COMPARE[bench][0] : k);
const inYears = (n) => (n === 1 ? "за год" : `за ${years(n)}`);

function save(patch) {
  Object.assign(q, patch);
  setQuery(Object.fromEntries(entries(q).map(([k, v]) => [k, v === DEFAULTS[k] ? null : v])));
}

const option = (value, label, current) => h("option", { value, selected: value === current }, label);
const field = (id, label, control, hint = null) => h("div", { class: "field" }, h("label", { for: id }, label), control, hint);

function textField(id, key, label, { hint = null, digits = 0, mode = "numeric" } = {}) {
  const show = () => { const v = parseNum(q[key]); return Number.isFinite(v) && digits != null ? fmtNum(v, digits) : String(q[key]).replace(".", ","); };
  const input = h("input", { id, type: "text", inputmode: mode, autocomplete: "off", value: show() });
  input.addEventListener("change", () => {
    const v = parseNum(input.value);
    save({ [key]: Number.isFinite(v) ? String(digits === 0 ? Math.round(v) : v) : input.value });
    input.value = show();
  });
  return field(id, label, input, hint);
}

const parseOwn = (p) => p.split(",").filter(Boolean).map((x) => {
  const i = x.lastIndexOf(":");
  return i < 0 ? [x.toUpperCase(), 100] : [x.slice(0, i).toUpperCase(), parseNum(x.slice(i + 1))];
});

function ownRow([key, w], box) {
  const row = h("div", { class: "sim-own-row" },
    h("input", { type: "text", list: "catalog-list", value: key, placeholder: "Тикер", "aria-label": "Актив", autocomplete: "off", spellcheck: "false" }),
    h("input", { type: "text", inputmode: "decimal", value: Number.isFinite(w) ? String(w).replace(".", ",") : "", "aria-label": "Доля, %", autocomplete: "off" }),
    h("span", { class: "muted", "aria-hidden": "true" }, "%"),
    h("button", { type: "button", class: "btn btn-icon", "aria-label": "Удалить актив", onclick: () => { row.remove(); saveOwn(box); } }, "×"));
  return row;
}

function saveOwn(box) {
  const rows = $$(".sim-own-row", box).map((r) => $$("input", r).map((i) => i.value.trim()));
  save({ p: rows.filter(([k]) => k).map(([k, w]) => `${k.toUpperCase()}:${String(parseNum(w)).replace("NaN", "")}`).join(",") });
  const sum = rows.reduce((s, [k, w]) => s + (k && parseNum(w) > 0 ? parseNum(w) : 0), 0);
  $(".sim-own-sum", box).textContent = `Итого ${fmtNum(sum, 1)} %${Math.abs(sum - 100) > 0.05 ? ": при расчёте доли приводятся к 100 %" : ""}`;
  $(".sim-own-add", box).disabled = rows.length >= MAX_ASSETS;
}

/** Поле выбора под переключателем источника. */
function sourceBody() {
  if (q.src === "pf") {
    const sel = h("select", { id: "sim-pf" }, entries(ready).map(([slug, p]) => option(slug, p.name, q.p)));
    sel.addEventListener("change", () => { save({ p: sel.value }); drawForm(); $("#sim-pf").focus(); });
    const w = entries(ready[q.p].weights).map(([k, v]) => `${assetLabel(k).split(" — ").pop()} ${fmtNum(v * 100, v * 1000 % 10 ? 1 : 0)} %`);
    return field("sim-pf", "Портфель", sel, h("small", { class: "hint" }, `${w.join(" · ")}.`));
  }
  if (q.src === "asset") {
    const input = h("input", { id: "sim-asset", type: "search", value: q.p, placeholder: "Сбербанк, LKOH, ОФЗ…" });
    const pick = (key) => { save({ p: key }); drawForm(); $("#sim-asset").focus(); run(); };
    input.addEventListener("input", () => save({ p: input.value.trim().toUpperCase() }));
    const box = field("sim-asset", "Акция, фонд, облигация или индекс", input);
    attachSearch(input, { onPick: pick });
    box.append(h("div", { class: "chip-list sim-quick" }, QUICK.map(([k, name]) =>
      h("button", { type: "button", class: "chip", "aria-pressed": String(k === q.p), onclick: () => pick(k) }, name))));
    return box;
  }
  if (q.src === "own") {
    const box = h("div", { class: "sim-own", role: "group", "aria-label": "Состав портфеля" });
    const add = h("button", { type: "button", class: "btn btn-ghost btn-sm sim-own-add", onclick: () => {
      add.parentElement.before(ownRow(["", NaN], box));
      saveOwn(box);
      $$(".sim-own-row", box).at(-1).querySelector("input").focus();
    } }, "+ Добавить актив");
    box.append(...parseOwn(q.p).map((r) => ownRow(r, box)), h("div", { class: "sim-own-foot" }, add, h("span", { class: "sim-own-sum muted" })),
      h("small", { class: "hint" }, "Тикер Мосбиржи (SBER, LQDT) или ключ каталога (MCFTR, GOLD_CBR). До 10 активов."));
    box.addEventListener("input", () => saveOwn(box));
    saveOwn(box);
    return box;
  }
  const list = store.portfolios();
  if (!list.length) return h("p", { class: "hint" }, "Здесь появятся ваши портфели. ", h("a", { href: href("/my") }, "Добавьте первый в разделе «Мой портфель»"), ": данные хранятся только в вашем браузере.");
  const sel = h("select", { id: "sim-my" }, option("", "Все портфели вместе", q.p), list.map((p) => option(String(p.id), p.name, q.p)));
  sel.addEventListener("change", () => save({ p: sel.value }));
  return field("sim-my", "Портфель", sel, h("small", { class: "hint" }, "Берутся сегодняшние доли бумаг. Это не ваша реальная доходность, она в разделе «Мой портфель»."));
}

const defaultP = (src) => (src === "asset" && isDemo() ? BENCH : DEFAULT_P[src]);

function setSource(src) {
  save({ src, p: defaultP(src) });
  drawForm();
  $(`#sim-form [data-k="${src}"]`).focus();
}

function drawForm() {
  const fee = q.src === "pf" ? ready[q.p].fee : null;
  const date = (id, key, label) => {
    const el = h("input", { id, type: "date", min: HISTORY_FROM, value: q[key] });
    el.addEventListener("change", () => save({ [key]: el.value }));
    return field(id, label, el, h("small", { class: "hint" }, key === "from" ? "Пусто: с начала истории" : "Пусто: до последних данных"));
  };
  const reb = h("select", { id: "sim-reb" }, entries(requireEngine().backtest.REBAL_LABELS).map(([k, v]) => option(k, v, q.reb)));
  reb.addEventListener("change", () => save({ reb: reb.value }));
  const cmp = h("select", { id: "sim-cmp" }, entries(COMPARE).map(([k, [name]]) => option(k, name, q.cmp)));
  cmp.addEventListener("change", () => save({ cmp: cmp.value }));
  put($("#sim-form"),
    h("div", { class: "seg sim-src", role: "group", "aria-label": "Что проверяем" }, SOURCES.map(([k, label]) =>
      h("button", { type: "button", class: "seg-btn", "data-k": k, "aria-pressed": String(k === q.src), onclick: () => setSource(k) }, label))),
    sourceBody(),
    h("div", { class: "form-grid sim-params" },
      textField("sim-sum", "sum", "Вложить сразу, ₽"),
      textField("sim-add", "add", "Добавлять каждый месяц, ₽"),
      date("sim-from", "from", "Начало"), date("sim-till", "till", "Конец"),
      field("sim-cmp", "Сравнить с", cmp, h("small", { class: "hint" }, "Вклад и безрисковая ставка показываются всегда"))),
    h("details", { class: "sim-more", open: q.reb !== DEFAULTS.reb || q.fee !== DEFAULTS.fee },
      h("summary", {}, "Ребалансировка и расходы"),
      h("div", { class: "form-grid" }, field("sim-reb", "Возврат к исходным долям", reb, h("small", { class: "hint" }, "Продаём выросшее, докупаем отставшее")),
        textField("sim-fee", "fee", "Расходы, % в год", { digits: null, mode: "decimal",
          hint: h("small", { class: "hint" }, fee ? `Комиссия фондов для этого портфеля: около ${fmtPct(fee, 2)} в год` : "Например, комиссия фонда") }))),
    h("div", { class: "form-actions" }, h("button", { type: "submit", class: "btn btn-primary", id: "sim-run" }, "Посчитать"),
      h("span", { class: "status", id: "sim-status", role: "status", "aria-live": "polite" })));
}

// ---------------------------------------------------------------- данные

async function loadReady() {
  const { data } = requireEngine();
  try {
    const d = await data.getCached(`${DATA_BASE}portfolios.json`);
    return Object.fromEntries(entries(d.items).filter(([, x]) => x.row.group === LAZY)
      .map(([slug, x]) => [slug, { name: x.row.name, weights: x.report.weights, fee: x.row.fee }]));
  } catch (e) {
    console.warn(e);
    throw new UserError("Список готовых портфелей не загрузился. Обновите страницу.");
  }
}

function readNumber(p, key, label, min, max) {
  const v = parseNum(p[key]);
  if (!Number.isFinite(v) || v < min || v > max) throw new UserError(`Поле «${label}»: введите число от ${fmtNum(min)} до ${fmtNum(max)}.`);
  return v;
}

/** Выбор пользователя → {name, weights (доли), notes}. */
async function composition(p) {
  if (p.src === "pf") return { name: ready[p.p].name, weights: ready[p.p].weights, notes: [] };
  if (p.src === "asset") {
    if (!p.p) throw new UserError("Выберите актив.");
    return { name: p.p, weights: { [p.p]: 1 }, notes: [] };
  }
  if (p.src === "own") {
    const rows = parseOwn(p.p);
    const bad = rows.filter(([, w]) => !(w >= 0));
    if (bad.length) throw new UserError(`Проверьте долю у ${bad.map(([k]) => k).join(", ")}.`);
    const weights = {};
    for (const [k, w] of rows) if (w > 0) weights[k] = (weights[k] || 0) + w / 100;
    const n = Object.keys(weights).length;
    if (!n || n > MAX_ASSETS) throw new UserError(`Укажите от 1 до ${MAX_ASSETS} активов с долей больше нуля.`);
    return { name: "Свои доли", weights, notes: [] };
  }
  if (!store.portfolios().length) throw new UserError("В разделе «Мой портфель» пока нет портфелей.");
  if (isDemo()) throw new UserError("Для вашего портфеля нужны текущие котировки, в демо-режиме их нет. Перейдите к живым данным.");
  const A = await import("../lib/portfolio-analytics.js");
  const book = A.makeBook(store.state(), p.p ? [p.p] : null);
  const market = await A.loadMarket(book, { base: DATA_BASE });
  const { weights, skipped, noPrice } = lib.holdingWeights(A.holdings(book, market, market.today));
  if (!Object.keys(weights).length) throw new UserError("В портфеле нет бумаг с биржевой ценой.");
  return { name: "Мой портфель", weights, notes: [
    skipped > 0.0005 ? `Деньги и нерыночные активы (${fmtPct(skipped, 1)} стоимости) в расчёт не входят.` : null,
    noPrice.length ? `Нет биржевой цены, в расчёт не входят: ${noPrice.join(", ")}.` : null].filter(Boolean) };
}

/** Ряды полной доходности: дивиденды и купоны реинвестируются (web/lib/compare.js). */
async function loadSeries(keys, benchKey, status) {
  const E = requireEngine();
  const till = E.data.todayIso();
  const { series, errors } = await getMany([...new Set([...keys, benchKey])], HISTORY_FROM, till, (d, t) => status(`Загрузка рядов: ${d} из ${t}…`));
  const failed = keys.filter((k) => !series[k]);
  if (failed.length) throw new UserError(failed.map((k) => errors[k].message).join(" "), { offerDemo: failed.some((k) => errors[k].offerDemo) });
  status("Дивиденды и купоны…");
  const C = await import("../lib/compare.js");
  const notes = [];
  const out = {};
  await E.data.mapLimit(keys, 4, async (k) => {
    const inst = await C.loadComparisonInstrument(k, series[k], HISTORY_FROM, till, { base: DATA_BASE, demo: isDemo() });
    const row = C.buildComparison([inst], HISTORY_FROM, till).rows[0];
    if (!row) throw new UserError(`${k}: слишком короткая история цен.`);
    if (row.warning) notes.push(`${k}: ${row.warning}`);
    out[k] = row.series;
  });
  if (!series[benchKey]) notes.push(`${COMPARE[benchKey][0]}: ряд не загрузился, сравнения с ним нет.`);
  let rate = null;
  try { rate = (await E.data.loadRiskFree({ base: DATA_BASE })).series; } catch (e) {
    console.warn(e);
    notes.push("Безрисковая ставка недоступна: сравнения с ней и блока о поведении нет.");
  }
  let deposit = null;
  try { deposit = await E.data.loadDepositRate({ base: DATA_BASE }); } catch (e) {
    console.warn(e);
    notes.push("Ставки по вкладам не загрузились: сравнения с вкладом нет.");
  }
  return { series: out, bench: series[benchKey] ?? null, benchKey, rate, deposit, notes };
}

// ---------------------------------------------------------------- расчёт

async function run() {
  const my = ++seq;
  const p = { ...q };   // правки формы во время загрузки не должны смешаться с этим расчётом
  const out = $("#sim-out");
  await withBusy($("#sim-run"), $("#sim-status"), async (status) => {
    try {
      const initial = readNumber(p, "sum", "Вложить сразу", 1000, 1e10);
      const contribution = readNumber(p, "add", "Добавлять каждый месяц", 0, 1e9);
      const fee = readNumber(p, "fee", "Расходы", 0, 10) / 100;
      if (p.from && p.till && p.from >= p.till) throw new UserError("Дата начала должна быть раньше даты конца.");
      status("Загрузка…");
      const what = await composition(p);
      const data = await loadSeries(Object.keys(what.weights), p.cmp, status);
      if (my !== seq) return;
      status("Расчёт…");
      await nextFrame();
      if (my !== seq) return;
      const { frame, limitedBy, endsBy } = lib.prepareFrame({ ...data, fee });
      const cfg = { weights: what.weights, initial, contribution, rebalance: p.reb };
      const inside = frame.dates.filter((d) => (!p.from || d >= p.from) && (!p.till || d <= p.till));
      if (inside.length < 2) {
        throw new UserError(`За выбранный период нет данных: общая история активов с ${fmtDate(frame.dates[0])} по ${fmtDate(frame.dates.at(-1))}.`);
      }
      const period = { start: p.from || null, end: p.till || null };
      const notes = [...what.notes, ...data.notes];
      if (isDemo()) notes.push("В демо-режиме ряды месячные: падения внутри месяца не видны, на живых дневных данных просадки глубже.");
      if (p.from && inside[0] > lib.addMonths(p.from, 1)) notes.push(`История ${seriesName(limitedBy, p.cmp)} начинается позже: расчёт с ${fmtDate(inside[0])}.`);
      if (endsBy) notes.push(`Ряд ${seriesName(endsBy, p.cmp)} заканчивается ${fmtDate(frame.dates.at(-1))}: расчёт остановлен на этой дате.`);
      last = { frame, cfg, fee, period, notes, limitedBy, name: what.name, bench: p.cmp, hasDeposit: Boolean(data.deposit), result: lib.simulate(frame, { ...cfg, ...period }, data.deposit) };
      render();
    } catch (e) {
      if (my !== seq) return;
      last = null;
      clear();
      out.append(errorNotice(e));
    }
  });
}

function clear() {
  $$("#sim-out canvas").forEach(destroyChart);
  $("#sim-out").replaceChildren();
}

// ---------------------------------------------------------------- результат

const signed = (x, f = fmtRub) => `${x > 0 ? "+" : ""}${f(x)}`;
const pct = (x) => h("span", { class: x < 0 ? "neg" : x > 0 ? "pos" : "" }, signed(x, (v) => fmtPct(v, 1)));
const kpi = (name, value, sub, color = null) => h("div", { class: "kpi", style: color ? { "--kpi-color": color } : null },
  h("div", { class: "kpi-name" }, name), h("div", { class: "kpi-value" }, value), h("div", { class: "kpi-sub" }, sub));
const card = (id, title, sub, ...body) => h("section", { class: "card", id, "aria-labelledby": `${id}-t` },
  h("h3", { class: "card-title", id: `${id}-t`, tabindex: "-1" }, title), sub ? h("p", { class: "card-sub" }, sub) : null, ...body);
const canvas = (label) => h("canvas", { role: "img", "aria-label": label });

/** Крупные суммы — ось в млн ₽, небольшие — в рублях. */
function moneyChart(el, series) {
  if (!window.Chart) return;
  const big = Math.max(...series.flatMap((s) => [Math.max(...s.values)])) >= 5e6;
  lineChart(el, { series, yTitle: big ? "млн ₽" : "₽", yFormat: big ? "rub" : "money" });
}

function duration(days) {
  if (days < 60) return `${days} дн.`;
  const m = Math.round(days / 30.44);
  return m < 24 ? `${m} мес.` : `${fmtNum(days / 365.25, 1)} года`;
}

function seg(label, items, value, onPick) {
  const box = h("div", { class: "seg", role: "group", "aria-label": label }, items.map(([k, text, disabled]) =>
    h("button", { type: "button", class: "seg-btn", "data-k": k, disabled, "aria-pressed": String(k === value), onclick: () => {
      for (const b of $$("button", box)) b.setAttribute("aria-pressed", String(b.dataset.k === k));
      onPick(k);
    } }, text)));
  return box;
}

function render() {
  clear();
  const { notes, name, result: r, cfg } = last;
  const SRC = `Симулятор FinServ по данным ISS Мосбиржи и Банка России`;
  facts = [fact("sim.what", "Что проверяли", null, "text", name, SRC),
    fact("sim.final", "Итоговая стоимость", r.final, "rub", fmtRub(r.final), SRC),
    fact("sim.invested", "Вложено", r.invested, "rub", fmtRub(r.invested), SRC),
    fact("sim.annual", "Доходность в год", r.annual, "pct", fmtPct(r.annual, 1), SRC),
    fact("sim.drawdown", "Максимальная просадка", r.drawdown.max_drawdown, "pct", fmtPct(r.drawdown.max_drawdown, 1), SRC),
    fact("sim.cash", "Те же деньги под безрисковую ставку", r.cashFinal, "rub", fmtRub(r.cashFinal), SRC),
    fact("sim.deposit", "Те же деньги на годовых вкладах", r.deposit?.values.at(-1) ?? null, "rub", r.deposit ? fmtRub(r.deposit.values.at(-1)) : "нет данных", SRC),
    fact("sim.bench", `Те же деньги: ${COMPARE[last.bench][0]}`, r.benchFinal, "rub", fmtRub(r.benchFinal), SRC)];
  $("#sim-out").append(...notes.map((t) => notice("warn", t)));
  resultCard();
  stressCard();
  startsCard();
  behaviourCard();
  $("#sim-out").append(card("sim-next", "Что дальше", null,
    h("p", {}, "Полный набор коэффициентов, комиссии сделок и налоги считает бэктест, состав подставится сам."),
    h("div", { class: "form-actions" },
      h("button", { type: "button", class: "btn btn-primary", id: "sim-to-bt", onclick: () => toBacktest(cfg.weights, "Состав из симулятора перенесён в «Свой портфель». Нажмите «Посчитать».") }, "Открыть в бэктесте"),
      h("a", { class: "btn", href: href("/docs") }, "Как считаем")),
    h("p", { class: "hint" }, "Прошлая доходность не гарантирует будущую. Симулятор учебный: это не прогноз и не индивидуальная инвестиционная рекомендация.")));
}

function resultCard() {
  const { result: r, cfg, name } = last;
  const { portfolio, bench, cash } = r.runs;
  const { dates } = portfolio.equity;
  const isBench = !last.fee && Object.keys(cfg.weights).length === 1 && cfg.weights[last.bench];
  const [benchName, benchSub] = COMPARE[last.bench];
  const more = (x) => (r.final >= x ? `портфель дал на ${fmtRub(r.final - x)} больше` : `портфель дал на ${fmtRub(x - r.final)} меньше`);
  const deposit = r.deposit?.values.at(-1);
  const el = canvas("График стоимости вложений");
  const vsCash = cash ? r.final - r.cashFinal : null;
  const dd = r.drawdown;
  $("#sim-out").append(card("sim-result", `${name}: что стало бы с деньгами`, `${fmtDate(dates[0])} - ${fmtDate(dates.at(-1))}${!last.period.start && Object.keys(cfg.weights).length > 1 ? `. Начало истории ограничивает ${seriesName(last.limitedBy, last.bench)}` : ""}. ${last.fee ? `Расходы ${fmtPct(last.fee, 2)} в год учтены` : "Без расходов фондов, комиссий и налогов"}.`,
    h("div", { class: "kpis" },
      kpi("Стало бы", fmtRub(r.final), [`вложено ${fmtRub(r.invested)}`], BLUE),
      kpi(r.gain < 0 ? "Убыток" : "Прибыль", h("span", { class: r.gain < 0 ? "neg" : "pos" }, signed(r.gain)),
        r.annual === null ? "в годовые не пересчитываем" : `${fmtPct(r.annual, 1)} в год${cfg.contribution ? " с учётом дат пополнений" : ""}`),
      kpi("Самое глубокое падение", fmtPct(dd.max_drawdown, 1),
        dd.max_drawdown < 0 ? `${fmtDate(dd.peak)} - ${fmtDate(dd.trough)}, ${dd.recovery ? `прежний максимум вернулся ${fmtDate(dd.recovery)}` : "прежний максимум ещё не вернулся"}` : "снижений не было", ROSE),
      cash ? kpi("Под безрисковую ставку", fmtRub(r.cashFinal), vsCash >= 0 ? `портфель дал на ${fmtRub(vsCash)} больше` : `портфель дал на ${fmtRub(-vsCash)} меньше: риск не окупился`, SAND) : null,
      r.deposit ? kpi("На годовых вкладах", fmtRub(deposit), more(deposit), VIOLET)
        : last.hasDeposit ? kpi("На годовых вкладах", "—", [`ставки Банка России есть с ${fmtDate(DEPOSIT_FROM).slice(3)}. `, h("button", { type: "button", class: "btn-link", id: "sim-dep-from", onclick: () => { save({ from: DEPOSIT_FROM, ...(q.till && q.till <= "2014-02-01" ? { till: "" } : {}) }); drawForm(); run(); } }, "Посчитать с 2014 года")], VIOLET) : null,
      bench && !isBench ? kpi(benchName, fmtRub(r.benchFinal), `${benchSub}, те же даты и суммы`, GREY) : null),
    h("div", { class: "chart-box sim-chart" }, el),
    r.deposit ? h("p", { class: "hint" }, "Вклад: каждый взнос лежит год по средней ставке банков за месяц открытия, потом сумма с процентами кладётся снова. Без налога и без учёта лимита страхования. Источник: ", h("a", { href: "https://www.cbr.ru/statistics/bank_sector/int_rat/", target: "_blank", rel: "noopener" }, "Банк России"), ".") : null));
  moneyChart(el, [{ name, ...portfolio.equity, color: BLUE },
    bench && !isBench ? { name: benchName, ...bench.equity, bench: true } : null,
    r.deposit ? { name: NAMES.deposit, ...r.deposit, color: VIOLET } : null,
    cash ? { name: NAMES.cash, ...cash.equity, color: SAND } : null,
    cfg.contribution ? { name: NAMES.paid, ...portfolio.invested, color: GREY } : null].filter(Boolean));
}

function stressCard() {
  const { frame, cfg, name } = last;
  const rows = lib.stressTests(frame, cfg);
  const back = (s, l) => (s.depth === 0 ? "не падал" : s.days === null ? `не вернулся к ${fmtDate(l)}` : `через ${duration(s.days)}`);
  const go = (s) => { save({ from: s.start, till: "" }); drawForm(); run().then(() => { $("#sim-result")?.scrollIntoView({ block: "start" }); $("#sim-result-t")?.focus({ preventScroll: true }); }); };
  const known = rows.filter((s) => s.ok);
  const worst = known.length ? known.reduce((a, s) => (s.portfolio.depth < a.portfolio.depth ? s : a)) : null;
  for (const s of known) facts.push(fact(`sim.stress.${s.id}`, `${s.name}: худшая точка`, s.portfolio.depth, "pct", fmtPct(s.portfolio.depth, 1), "Симулятор FinServ"));
  $("#sim-out").append(card("sim-stress", "Проверка кризисами", `Вложили ${fmtRub(cfg.initial)} накануне падения и ничего не продавали. Пополнения и выбранные вами даты здесь не учитываются. Падение ищем внутри дат кризиса: позже стоимость могла опуститься и ниже.`,
    tableWrap(h("table", { class: "sim-table" },
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Кризис"), h("th", { scope: "col", class: "num" }, name), h("th", { scope: "col", class: "num" }, "В рублях"),
        h("th", { scope: "col", class: "num" }, COMPARE[last.bench][0]), h("th", { scope: "col" }, "Возврат к сумме вложения"), h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Действие")))),
      h("tbody", {}, rows.map((s) => h("tr", { "data-id": s.id },
        h("th", { scope: "row" }, s.name, h("small", {}, `${fmtDate(s.start)} - ${fmtDate(s.end)}`)),
        s.ok ? [h("td", { class: "num", "data-label": "Портфель" }, pct(s.portfolio.depth)), h("td", { class: "num", "data-label": "В рублях" }, signed(s.portfolio.depth * cfg.initial)),
          h("td", { class: "num", "data-label": COMPARE[last.bench][0] }, s.bench ? pct(s.bench.depth) : "нет данных"), h("td", { "data-label": "Возврат к сумме вложения" }, back(s.portfolio, s.last)),
          h("td", {}, h("button", { type: "button", class: "btn btn-sm", "aria-label": `Вложить накануне: ${s.name}`, onclick: () => go(s) }, "Вложить накануне"))]
          : h("td", { colspan: "5", class: "muted" }, "нет истории за эти даты")))))),
    worst && worst.portfolio.depth < 0 ? h("p", { class: "sim-tip" }, `Тяжелее всего: ${worst.name.charAt(0).toLowerCase()}${worst.name.slice(1)}. `,
      `Из ${fmtRub(cfg.initial)} в худший день кризиса осталось бы `, h("b", {}, fmtRub(cfg.initial * (1 + worst.portfolio.depth))), ".") : null));
}

function startsCard() {
  const { frame, cfg } = last;
  const all = Object.fromEntries(HORIZONS.map((y) => [y, lib.rollingStarts(frame, cfg, y)]));
  const open = HORIZONS.filter((y) => all[y]);
  const sub = "Один и тот же план с каждого месяца доступной истории, по месячным ценам. Выбранные даты здесь не учитываются.";
  if (!open.length) {
    $("#sim-out").append(card("sim-starts", "Насколько важен момент входа", sub, h("p", { class: "muted" }, "Для этой проверки нужно хотя бы два года общей истории активов.")));
    return;
  }
  const y0 = open.includes(Number(q.h)) ? Number(q.h) : open.at(-1);
  const body = h("div", {});
  const el = canvas("Итог вложения в зависимости от месяца старта");
  const draw = (y) => {
    const r = all[y];
    const line = (x) => `старт ${fmtDate(x.start).slice(3)}, ${fmtPct(x.annual, 1)} в год`;
    const n = r.rows.length;
    facts = [...facts.filter((f) => !f.id.startsWith("sim.starts.")),
      fact("sim.starts.worst", `Худший итог ${inYears(y)}`, r.worst.final, "rub", fmtRub(r.worst.final), "Симулятор FinServ"),
      fact("sim.starts.loss", `Доля стартов с убытком ${inYears(y)}`, r.lossShare, "pct", fmtPct(r.lossShare, 0), "Симулятор FinServ")];
    put(body, h("div", { class: "kpis" },
      kpi("Худший старт", fmtRub(r.worst.final), line(r.worst), ROSE), kpi("Обычный (медиана)", fmtRub(r.median.final), line(r.median), BLUE),
      kpi("Лучший старт", fmtRub(r.best.final), line(r.best), GREEN),
      kpi("Закончили в минусе", fmtPct(r.lossShare, 0), `стартов: ${Math.round(r.lossShare * n)} из ${n}, ${inYears(y)}`),
      r.beatCashShare === null ? null : kpi("Обогнали безрисковую ставку", fmtPct(r.beatCashShare, 0), `стартов: ${Math.round(r.beatCashShare * n)} из ${n}`)));
    const dates = r.rows.map((x) => x.start);
    const s = (name, key, color) => ({ name, color, dates, values: r.rows.map((x) => x[key]) });
    moneyChart(el, [s(`Итог через ${years(y)}`, "final", BLUE), r.rows[0].cash === null ? null : s(NAMES.cash, "cash", SAND), s(NAMES.paid, "invested", GREY)].filter(Boolean));
  };
  $("#sim-out").append(card("sim-starts", "Насколько важен момент входа", sub,
    seg("Срок вложения", HORIZONS.map((y) => [String(y), years(y), !all[y]]), String(y0), (k) => { save({ h: k }); draw(Number(k)); }), body,
    h("div", { class: "chart-box short sim-chart" }, el),
    h("p", { class: "hint" }, "По горизонтали месяц старта. Соседние периоды почти совпадают, поэтому доли описывают прошлое, а не вероятность в будущем.")));
  draw(y0);
}

function behaviourCard() {
  const { frame, cfg, period } = last;
  if (!last.result.runs.cash) return;
  const select = (id, key, label, items) => {
    const el = h("select", { id }, items.map(([k, text]) => option(k, text, q[key])));
    el.addEventListener("change", () => { save({ [key]: el.value }); draw(); });
    return field(id, label, el);
  };
  const body = h("div", {});
  const el = canvas("Стоимость вложений при разном поведении инвестора");
  const draw = () => {
    const b = lib.behaviours(frame, { ...cfg, ...period }, { drop: Number(q.drop) / 100, months: Number(q.wait) });
    const items = [["Держал", b.hold, "ничего не делал, только ребалансировка", BLUE],
      ["Продал в панике", b.panic, b.exits.length ? `продаж: ${b.exits.length}` : `падения на ${q.drop} % не было, продавать не пришлось`, ROSE],
      ["Входил частями", b.gradual, "12 равных частей раз в месяц", GREEN], ["Не рисковал", b.cash, "всё под безрисковую ставку", SAND]];
    const hold = b.hold.at(-1);
    const diff = b.panic.at(-1) - hold;
    put(body, h("div", { class: "kpis" }, items.map(([name, v, sub, color], i) =>
      kpi(name, fmtRub(v.at(-1)), i ? [sub, h("br"), `${signed(v.at(-1) - hold)} к «Держал»`] : sub, color))),
    b.exits.length ? h("p", { class: "sim-tip" }, diff < 0 ? "Паника обошлась в " : "На этом отрезке продажа помогла на ", h("b", {}, fmtRub(Math.abs(diff))), ". Продажи и возвраты: ",
      b.exits.map((x) => `${fmtDate(x.out)} - ${x.in ? fmtDate(x.in) : "ещё не вернулся"}`).join("; "), ".") : null);
    moneyChart(el, items.map(([name, values, , color]) => ({ name, color, dates: b.dates, values })));
  };
  const opt = (values, current, text) => [...new Set([...values, current])].map((v) => [v, text(v)]);
  $("#sim-out").append(card("sim-behaviour", "Один портфель, разные инвесторы", `Сравниваем поведение на ${fmtRub(cfg.initial)} за выбранный период, без пополнений, комиссий сделок и налогов.`,
    h("div", { class: "form-grid sim-params" },
      select("sim-drop", "drop", "Продаёт, если упало от максимума на", opt(["10", "15", "20", "30"], q.drop, (v) => `${v} %`)),
      select("sim-wait", "wait", "Возвращается через", opt(["3", "6", "12", "24"], q.wait, (v) => `${v} мес.`))),
    body, h("div", { class: "chart-box short sim-chart" }, el),
    h("p", { class: "hint" }, "Продажа на следующий день после сигнала: заранее дно никто не знает. Пока деньги вне портфеля, они растут по безрисковой ставке.")));
  draw();
}

// ---------------------------------------------------------------- страница

export function init(ctx) {
  toBacktest = ctx.toBacktest;
  $("#sim-form").addEventListener("submit", (e) => { e.preventDefault(); run(); });
}

/** Значения из адреса; незнакомые заменяются на обычные. */
function fromQuery(query) {
  q = Object.fromEntries(entries(DEFAULTS).map(([k, v]) => [k, query.get(k) ?? v]));
  const allowed = { src: SOURCES.map(([k]) => k), reb: Object.keys(requireEngine().backtest.REBAL_LABELS), cmp: Object.keys(COMPARE) };
  for (const [k, list] of entries(allowed)) if (!list.includes(q[k])) q[k] = DEFAULTS[k];
  for (const k of ["from", "till"]) if (!/^\d{4}-\d{2}-\d{2}$/.test(q[k]) || Number.isNaN(Date.parse(q[k]))) q[k] = "";
  if (!(Number(q.drop) >= 1 && Number(q.drop) <= 90)) q.drop = DEFAULTS.drop;
  if (!(Number.isInteger(Number(q.wait)) && q.wait >= 1 && q.wait <= 120)) q.wait = DEFAULTS.wait;
  if (!query.has("p") || (q.src === "pf" && !Object.hasOwn(ready, q.p))) q.p = defaultP(q.src);
  if (q.src === "asset") q.p = q.p.trim().toUpperCase();
}

export async function onShow({ query }) {
  const my = ++seq;
  try {
    requireEngine();
    lib ??= await import("../lib/simulator.js");
    ready ??= await loadReady();
    if (my !== seq) return;
    fromQuery(query);
    drawForm();
    await run();
  } catch (e) {
    if (my !== seq) return;
    clear();
    $("#sim-out").append(errorNotice(e));
  }
}

export function onHide() {
  seq++;
  last = null;
  clear();
}
