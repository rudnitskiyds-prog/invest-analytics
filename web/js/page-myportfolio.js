// «Мой портфель» (#/my, web/CONTRACT.md — «Мой портфель v2»). Контейнер #my-root.
// Шапка с выбором портфелей, вкладки, режим примера. Расчёты — web/lib/portfolio-analytics.js (makeBook, loadMarket, …),
// здесь только ввод, вызовы и вывод. Вкладки — модули my-*.js.

import { fact, plural, registerFacts } from "./assistant.js";
import { DATA_BASE } from "./config.js";
import { $, errorNotice, h, notice, put } from "./dom.js";
import { engine, requireEngine, UserError } from "./engine.js";
import { fmtDateTime, fmtNum, fmtPct, fmtRub } from "./format.js";
import { fillChanges, loadNews, newsFeed } from "./news.js";
import { KIND_LABELS, setClassLabels, skel, today, warningsNotice, whenIn } from "./my-common.js";
import { store } from "./portfolio-store.js";
import { href, parseHash, setQuery } from "./router.js";
import { tabOverview } from "./my-overview.js";
import { tabAssets, tabIncome, tabStructure } from "./my-holdings.js";
import { tabReturns } from "./my-returns.js";
import { tabOps, tabTaxes } from "./my-ops.js";
import { tabManage } from "./my-manage.js";

const SRC = "Мой портфель: расчёт платформы по вашим операциям и котировкам Мосбиржи";
const SEL_KEY = "finserv.portfolio.sel";

// ---------------------------------------------------------------- выбор портфелей (общий с «Ребалансировками»)

/** Выбор из localStorage: null — «Все портфели», иначе массив id. */
function storedSelection() {
  let raw = null;
  try { raw = localStorage.getItem(SEL_KEY); } catch { /* без запоминания выбора */ }
  return parseSel(raw);
}
function parseSel(raw) {
  if (raw == null || raw === "" || raw === "all") return null;
  const ids = String(raw).split(",").map(Number).filter((x) => Number.isInteger(x) && x > 0);
  return ids.length ? ids : null;
}
function saveSelection(ids) {
  try { localStorage.setItem(SEL_KEY, ids ? ids.join(",") : "all"); } catch { /* без запоминания выбора */ }
}
/** Выбранные портфели пользователя (без примера): {ids: null|[…], list: [портфели]}. */
export function selectionInfo(pfs = store.portfolios()) {
  const q = parseHash().path === "/my" ? parseSel(parseHash().query.get("p")) : null;
  const ids = (q || storedSelection())?.filter((id) => pfs.some((p) => p.id === id)) || null;
  const sel = ids && ids.length ? ids : null;
  return { ids: sel, list: sel ? pfs.filter((p) => sel.includes(p.id)) : pfs };
}
/** Один портфель для страниц, работающих с одним портфелем (ребалансировки): первый выбранный. */
export function selectedId() {
  const pfs = store.portfolios();
  return selectionInfo(pfs).list[0]?.id ?? pfs[0]?.id ?? null;
}
export function selectPortfolio(id) { saveSelection(id == null ? null : [id]); }

/** Заметка о хранении данных (одинаковая на обеих страницах). */
export function storageNote() {
  return [
    notice("info", "Данные портфеля хранятся только в вашем браузере — сделайте экспорт, чтобы не потерять."),
    store.warning() ? notice("warn", store.warning()) : null,
    store.persistent() ? null : notice("warn", "Браузер не разрешает сохранять данные на этом сайте (например, приватное окно): портфель живёт только в этой вкладке и пропадёт при её закрытии. Сделайте экспорт."),
  ];
}

/** Сообщение после действия: делаем фокусируемым и после перерисовки переводим на него фокус (читалка озвучит результат). */
export function focusMsg(msg) {
  if (!msg) return;
  msg.tabIndex = -1;
  queueMicrotask(() => msg.focus());
}

/** Выбор одного портфеля: <select>; domId — уникальный на странице (обе страницы лежат в одном документе). */
export function portfolioSelect(id, onPick, label = "Портфель", domId = "pf-pick") {
  const sel = h("select", { id: domId }, store.portfolios().map((p) => h("option", { value: p.id, selected: p.id === id }, p.name)));
  sel.addEventListener("change", () => { selectPortfolio(Number(sel.value)); onPick(Number(sel.value)); $(`#${domId}`)?.focus(); });
  return h("div", { class: "field" }, h("label", { for: domId }, label), sel);
}

/** Описание бумаг без цены: «SBER (нет котировки — …)» / «… (нет курса ЦБ)». */
export function missingText(list, quotes) {
  return list.map((s) => (quotes?.[s] && quotes[s].currency && quotes[s].currency !== "RUB"
    ? `${s} (нет курса ЦБ)` : `${s} (нет котировки — возможно, бумага погашена)`)).join(", ");
}

/** Котировки и оценка одного портфеля (для «Ребалансировок»). */
export async function valuate(tx, extra = []) {
  requireEngine();
  if (!engine.ledger || !engine.quotes) {
    console.warn("не загрузились web/lib/ledger.js, quotes.js", engine.ledgerError || engine.quotesError);
    throw new UserError("Расчёты портфеля сейчас недоступны. Обновите страницу.");
  }
  const held = [...new Set(tx.map((t) => t.secid).filter(Boolean))].sort();
  const quotes = held.length || extra.length ? await engine.quotes.getQuotes([...new Set([...held, ...extra])]) : {};
  // дробления: котировки уже в новых бумагах — количество в операциях приводим к ним же
  const splits = {};
  let splitsOk = true;
  if (engine.symbol?.fetchSplits) {
    await Promise.all(held.map(async (s) => {
      const r = await engine.symbol.fetchSplits(s);
      splits[s] = r.splits.filter((x) => x.date <= today());
      splitsOk &&= r.ok;
    }));
  } else splitsOk = false;
  tx = engine.ledger.applySplits(tx, splits);
  // оценки нерыночных активов — из хранилища (без них стоимость = вложенное нетто)
  const assetIds = [...new Set(tx.map((t) => t.asset_id).filter((x) => x != null))];
  const valuations = typeof store.valuations === "function" ? assetIds.flatMap((id) => store.valuations(id)) : [];
  const { rows, cash } = engine.ledger.valuation(tx, quotes, { valuations });
  const missing = rows.filter((r) => !Number.isFinite(r.value) && r.qty > 1e-9).map((r) => r.secid).sort();
  return { held, quotes, rows, cash, missing, splitsOk };
}

// ---------------------------------------------------------------- модуль расчётов

let analytics = null;
function loadAnalytics() {
  analytics ??= import("../lib/portfolio-analytics.js").catch((e) => {
    analytics = null;
    console.warn("не загрузился web/lib/portfolio-analytics.js", e);
    throw new UserError("Аналитика портфеля сейчас недоступна. Обновите страницу.");
  });
  return analytics;
}

/** Состояние пользователя v2 (store.state по контракту; запасной путь — из списков store). */
function userState() {
  if (typeof store.state === "function") return store.state();
  const portfolios = store.portfolios();
  return { version: 2, portfolios, assets: [], valuations: [], transactions: portfolios.flatMap((p) => store.transactions(p.id)) };
}
async function exampleState() {
  if (typeof store.exampleState === "function") return store.exampleState();
  const A = await loadAnalytics();
  if (!A.EXAMPLE_STATE) {
    console.warn("в web/lib/portfolio-analytics.js нет EXAMPLE_STATE");
    throw new UserError("Пример пока недоступен.");
  }
  return JSON.parse(JSON.stringify(A.EXAMPLE_STATE));
}

// кэш расчёта рынка: пока состояние и выбор не меняются, котировки не перезапрашиваем
let marketCache = { key: null, promise: null };
function marketFor(A, book, key) {
  if (marketCache.key !== key) {
    marketCache = { key, promise: Promise.resolve().then(() => A.loadMarket(book, { base: DATA_BASE, today: today() })) };
    marketCache.promise.catch(() => { if (marketCache.key === key) marketCache = { key: null, promise: null }; });
  }
  return marketCache.promise;
}

// ---------------------------------------------------------------- страница

export const TABS = [
  ["overview", "Обзор"], ["assets", "Активы"], ["income", "Пассивный доход"], ["returns", "Доходность"],
  ["structure", "Структура"], ["ops", "Операции"], ["taxes", "Налоги и комиссии"], ["manage", "Управление"],
];
const RENDER = { overview: tabOverview, assets: tabAssets, income: tabIncome, returns: tabReturns, structure: tabStructure, ops: tabOps, taxes: tabTaxes, manage: tabManage };
const NEEDS_MARKET = new Set(["overview", "assets", "income", "returns", "structure"]);

let token = 0;
let facts = [];
let flash = null;          // сообщение после действия: {kind, text}
let tab = "overview";
let reopenPicker = null;   // после смены выбора меню остаётся открытым на том же пункте

registerFacts("/my", () => facts);

/** Карточки показателей в одном ряду: названия в две строки у одних и в одну у других сбивали уровень значений —
 * выравниваем высоту названия по самому высокому в ряду. */
function alignKpis() {
  const root = $("#my-root");
  if (!root) return;
  root.querySelectorAll(".kpis").forEach((row) => {
    const names = [...row.querySelectorAll(":scope > .kpi > .kpi-name")];
    names.forEach((n) => { n.style.minHeight = ""; });
    const byTop = new Map();
    names.forEach((n) => {
      const k = Math.round(n.closest(".kpi").getBoundingClientRect().top);
      (byTop.get(k) || byTop.set(k, []).get(k)).push(n);
    });
    byTop.forEach((g) => {
      const hMax = Math.max(...g.map((n) => n.getBoundingClientRect().height));
      g.forEach((n) => { n.style.minHeight = `${hMax}px`; });
    });
  });
}

export function init() {
  store.subscribe(() => { if (isShown() && !isExample()) draw(); });
  let raf = 0;
  const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(alignKpis); };
  const root = $("#my-root");
  if (root) new MutationObserver(schedule).observe(root, { childList: true, subtree: true });
  window.addEventListener("resize", schedule);
}
const isShown = () => !$("#panel-my")?.hidden;
const isExample = () => parseHash().query.get("example") === "1";

export function onShow() { draw(); }
export function onGlobalChange() { draw(); }
export function rerender() { draw(); }
export const STATIC = true;

export function say(kind, text) { flash = { kind, text }; }

/** Переключить вкладку (из ссылок внутри вкладок). */
export function goTab(key) {
  tab = key;
  setQuery({ tab: key === "overview" ? null : key });
  draw();
}

function draw() {
  const root = $("#my-root");
  if (!root) return;
  const my = ++token;
  facts = [];
  const q = parseHash().query;
  const example = isExample();
  const qt = q.get("tab");
  if (qt && RENDER[qt]) tab = qt;
  const msg = flash && notice(flash.kind, flash.text);
  flash = null;
  focusMsg(msg);

  if (example) {
    put(root, h("div", { class: "panel-head" }, h("h2", {}, "Мой портфель")), skel(6, "Загружаю пример…"));
    exampleState().then((st) => { if (my === token) render(root, my, st, true, msg); })
      .catch((e) => { if (my === token) put(root, h("div", { class: "panel-head" }, h("h2", {}, "Мой портфель")), errorNotice(e), exitExampleBtn()); });
    return;
  }
  render(root, my, userState(), false, msg);
}

function exitExampleBtn() {
  return h("a", { class: "btn btn-sm", href: href("/my", { tab: tab === "overview" ? null : tab }) }, "Выйти из примера");
}

function render(root, my, state, example, msg) {
  const pfs = state.portfolios || [];
  let ids = null;
  if (example) {
    ids = parseSel(parseHash().query.get("p"))?.filter((id) => pfs.some((p) => p.id === id)) || null;
    if (ids && !ids.length) ids = null;
  } else ids = selectionInfo(pfs).ids;
  const chosen = ids ? pfs.filter((p) => ids.includes(p.id)) : pfs;

  const banner = example ? h("div", { class: "notice notice-info my-example", role: "status" },
    h("span", { class: "notice-text" }, h("b", {}, "Это пример — счета и цифры выдуманные. "), "Котировки настоящие; ваши данные не затрагиваются и сюда не сохраняются."),
    h("span", { class: "toolbar" },
      h("button", { type: "button", class: "btn btn-sm btn-primary", onclick: copyExample }, "Скопировать пример себе"),
      exitExampleBtn())) : null;

  const meta = h("p", { class: "my-meta", "aria-live": "polite" }, pfs.length ? "Считаю…" : "");
  const head = h("div", { class: "panel-head my-head" },
    h("div", { class: "my-head-title" }, h("h2", {}, "Мой портфель"), meta),
    h("div", { class: "my-head-tools" }, pfs.length ? picker(pfs, ids, example) : null,
      example || !pfs.length ? null : h("a", { class: "btn btn-sm", href: href("/my", { example: 1 }) }, "Посмотреть пример"),
      h("a", { class: "btn btn-sm", href: "#/budget" }, "Учёт расходов")));

  if (!pfs.length) {
    put(root, head, ...storageNote(), msg, emptyPage());
    return;
  }

  const pane = h("div", { class: "my-pane", id: "my-pane", role: "tabpanel", tabindex: "0", "aria-labelledby": `my-tab-${tab}` });
  const bar = tabBar(() => draw());
  const warnBox = h("div", { class: "my-warn" });
  const newsBox = h("section", { class: "card my-news", "aria-label": "Новости по вашим бумагам", hidden: true });
  put(root, banner, head, example ? null : storageNote(), msg, warnBox, h("div", { class: "my-tabs-wrap" }, bar, pane), newsBox,
    h("p", { class: "hint" }, "Расчёт справочный, по вашим операциям и котировкам Мосбиржи; прошлая доходность не гарантирует будущей. Не является индивидуальной инвестиционной рекомендацией."));

  const ctx = { state, pfs, ids, chosen, example, editable: !example, A: null, book: null, market: null, today: today(), redraw: draw, say, goTab, my, isLive: () => my === token };
  const showTab = (nodes) => { if (my === token) put(pane, nodes); };
  const fail = (e) => { if (my === token) put(pane, errorNotice(e)); };

  // «Управление» работает и без модуля аналитики (создание портфелей, операции, импорт)
  const needsMarket = NEEDS_MARKET.has(tab);
  put(pane, needsMarket ? loadingSkeleton(tab) : skel(4));
  if (tab === "manage") {
    try { showTab(RENDER.manage(ctx)); } catch (e) { fail(e); }
  }
  loadAnalytics().then((A) => {
    if (my !== token) return;
    ctx.A = A;
    setClassLabels(A.CLASS_LABELS);
    ctx.book = A.makeBook(state, ids);
    const hasTx = (ctx.book.tx || []).length > 0 || (ctx.book.assets || []).length > 0;
    if (!hasTx) {
      meta.textContent = metaText(chosen, null);
      if (tab !== "manage") showTab(noDataYet(ctx));
      return null;
    }
    if (!needsMarket && tab !== "manage") {
      Promise.resolve().then(() => RENDER[tab](ctx)).then(showTab, fail);
    }
    // котировки зависят только от операций выбранных портфелей: переименование и цели не перезапускают загрузку
    const key = `${example ? "ex" : "me"}|${JSON.stringify(ids)}|${JSON.stringify(ctx.book.tx)}|${ctx.today}`;
    return marketFor(A, ctx.book, key).then((market) => {
      if (my !== token) return;
      ctx.market = market;
      if (tab === "overview") showNews(newsBox, ctx);
      let ov = null;
      try { ov = A.overview(ctx.book, market, ctx.today); } catch (e) { console.warn(e); }
      ctx.overview = ov;
      meta.textContent = metaText(chosen, ov);
      put(warnBox, warningsNotice([...(market.warnings || []), ...((ov?.warnings || []).filter((w) => !(market.warnings || []).includes(w)))]));
      let np = 0, fc = null;
      try { np = A.holdings(ctx.book, market, ctx.today).filter((r) => r.noPrice).length; } catch { /* без пометки */ }
      try { fc = A.incomeForecast(ctx.book, market, ctx.today, 12); } catch { /* без прогноза */ }
      updateFacts(ov, chosen, example, np, fc);
      // «Операции» рисуются сразу, а после загрузки котировок — ещё раз, уже с названиями бумаг вместо тикеров
      if (needsMarket || tab === "ops") return Promise.resolve().then(() => RENDER[tab](ctx)).then(showTab, fail);
      return null;
    }, (e) => {
      if (my !== token) return;
      meta.textContent = metaText(chosen, null);
      if (needsMarket) put(pane, notice("error", `Не удалось получить котировки и данные рынка: ${e.message || e}. Проверьте соединение и обновите страницу; операции и управление доступны.`));
    });
  }).catch((e) => {
    meta.textContent = metaText(chosen, null);
    if (tab !== "manage") fail(e);
  });
}

/** До 5 новостей по бумагам из открытых позиций; нет новостей или ошибка — блок остаётся скрытым. */
async function showNews(box, ctx) {
  try {
    const held = new Set(ctx.A.holdings(ctx.book, ctx.market, ctx.today).map((r) => r.secid).filter(Boolean));
    const list = (await loadNews()).filter((x) => x.tickers.some((t) => held.has(t))).slice(0, 5);
    if (!list.length || !ctx.isLive()) return;
    const feed = newsFeed(list, { level: "h4" });
    put(box, h("h3", { class: "card-title" }, "Новости по вашим бумагам"), feed);
    box.hidden = false;
    fillChanges(feed);
  } catch (e) {
    console.warn(e);
  }
}

function metaText(chosen, ov) {
  const parts = [];
  if (ov?.counts) {
    parts.push(`${fmtNum(ov.counts.assets)} ${plural(ov.counts.assets, "актив", "актива", "активов")}`);
    if (ov.counts.issuers) parts.push(`${fmtNum(ov.counts.issuers)} ${plural(ov.counts.issuers, "эмитент", "эмитента", "эмитентов")}`);
  }
  parts.push(chosen.length === 1 ? chosen[0].name : `${fmtNum(chosen.length)} ${plural(chosen.length, "портфель", "портфеля", "портфелей")}`);
  if (ov) parts.push(`расчёт на ${fmtDateTime(new Date().toISOString())}`);
  return parts.join(" · ");
}

function loadingSkeleton(key) {
  const kp = h("div", { class: "kpis" }, Array.from({ length: 4 }, () => h("div", { class: "kpi" }, skel(2))));
  return [h("p", { class: "sr-only", role: "status" }, "Получаю котировки и считаю портфель…"), key === "overview" ? kp : null,
    h("section", { class: "card" }, skel(6)), h("section", { class: "card" }, skel(4))];
}

function noDataYet(ctx) {
  return h("section", { class: "card my-empty" },
    h("h3", { class: "card-title" }, "Пока нечего считать"),
    h("p", { class: "muted" }, ctx.example ? "В выбранных портфелях примера нет операций." : "Добавьте операции во вкладке «Управление»: сначала «Пополнение», затем «Покупки». Для вклада, НПФ или недвижимости — создайте нерыночный актив и внесите его оценку."),
    ctx.example ? null : h("div", { class: "toolbar" },
      h("button", { type: "button", class: "btn btn-primary", onclick: () => goTab("manage") }, "Перейти в «Управление»"),
      h("a", { class: "btn", href: href("/my", { example: 1 }) }, "Посмотреть пример")));
}

// ---------------------------------------------------------------- пустая страница

function emptyPage() {
  const name = h("input", { type: "text", id: "pf-new", value: "Основной", maxlength: "60", placeholder: "Например, Основной", autocomplete: "off" });
  const kind = h("select", { id: "pf-new-kind" }, Object.entries(KIND_LABELS).map(([k, v]) => h("option", { value: k }, v)));
  const err = h("div", { id: "pf-err" });
  const create = () => {
    try {
      const id = store.createPortfolio(name.value, { kind: kind.value, benchmark: "MCFTR" });
      saveSelection(null);
      say("ok", `Портфель «${name.value.trim()}» создан. Добавьте первые операции.`);
      tab = "manage";
      setQuery({ tab: "manage", p: null });
      void id;
      draw();
    } catch (e) { put(err, errorNotice(e)); }
  };
  return h("section", { class: "card my-empty my-welcome" },
    h("div", {},
      h("h3", { class: "card-title" }, "Создайте портфель"),
      h("p", { class: "muted" }, "Учитывайте брокерские счета, ИИС, вклады, НПФ, недвижимость и другие вложения в одном месте: стоимость, прибыль, доходность с учётом пополнений, пассивный доход и структуру."),
      h("form", { class: "pf-create", onsubmit: (e) => { e.preventDefault(); create(); } },
        h("div", { class: "field" }, h("label", { for: "pf-new" }, "Название"), name),
        h("div", { class: "field" }, h("label", { for: "pf-new-kind" }, "Тип"), kind),
        h("button", { type: "submit", class: "btn btn-primary" }, "Создать")),
      err),
    h("div", { class: "my-welcome-side" },
      h("p", { class: "muted" }, "Не знаете, с чего начать? Откройте пример — три выдуманных портфеля на настоящих котировках."),
      h("a", { class: "btn", href: href("/my", { example: 1 }) }, "Посмотреть пример"),
      h("p", { class: "hint" }, "Есть файл экспорта? Загрузите его во вкладке «Управление» после создания портфеля или сразу здесь:"),
      importJsonInline()));
}

function importJsonInline() {
  const input = h("input", { type: "file", id: "json-file", accept: ".json,application/json", "aria-label": "Файл JSON с портфелями" });
  const err = h("div");
  return h("div", { class: "my-inline-import" }, input,
    h("button", { type: "button", class: "btn btn-sm", onclick: async () => {
      try {
        const f = input.files?.[0];
        if (!f) throw new UserError("Сначала выберите файл.");
        const n = store.importJson(await f.text(), "replace");
        say("ok", `Данные загружены: операций в файле — ${fmtNum(n)}.`);
        draw();
      } catch (e) { put(err, errorNotice(e)); }
    } }, "Загрузить из JSON"), err);
}

// ---------------------------------------------------------------- вкладки

function tabBar(onPick) {
  const bar = h("div", { class: "my-tabs", role: "tablist", "aria-label": "Разделы портфеля" });
  for (const [k, t] of TABS) {
    const on = k === tab;
    bar.append(h("button", { type: "button", role: "tab", class: "my-tab", id: `my-tab-${k}`, "aria-controls": "my-pane", "aria-selected": on ? "true" : "false",
      tabindex: on ? "0" : "-1", "data-tab": k, onclick: () => { tab = k; setQuery({ tab: k === "overview" ? null : k }); onPick(k); queueMicrotask(() => $(`#my-tab-${k}`)?.focus()); } }, t));
  }
  bar.addEventListener("keydown", (e) => {
    const btns = [...bar.children];
    const i = btns.indexOf(document.activeElement);
    const to = { ArrowRight: (i + 1) % btns.length, ArrowLeft: (i - 1 + btns.length) % btns.length, Home: 0, End: btns.length - 1 }[e.key];
    if (i < 0 || to == null) return;
    e.preventDefault();
    btns[to].click();
  });
  return bar;
}

// ---------------------------------------------------------------- меню выбора портфелей

function picker(pfs, ids, example) {
  const set = new Set(ids || pfs.map((p) => p.id));
  const label = !ids || ids.length === pfs.length ? "Все портфели" : ids.length === 1 ? pfs.find((p) => p.id === ids[0])?.name : `${fmtNum(ids.length)} ${plural(ids.length, "портфель", "портфеля", "портфелей")}`;
  const btn = h("button", { type: "button", class: "btn btn-sm my-pick-btn", id: "my-pick-btn", "aria-haspopup": "true", "aria-expanded": "false", "aria-controls": "my-pick-menu" },
    h("span", { class: "my-pick-label" }, label), h("span", { class: "my-pick-count muted" }, ` · ${fmtNum(pfs.length)}`), h("span", { "aria-hidden": "true" }, " ▾"));
  const menu = h("div", { class: "my-pick-menu", id: "my-pick-menu", role: "group", "aria-label": "Портфели в расчёте", hidden: true });
  const apply = (next, idx) => {
    const all = next.size === pfs.length || next.size === 0;
    const sel = all ? null : pfs.map((p) => p.id).filter((id) => next.has(id));
    if (!example) saveSelection(sel);
    setQuery({ p: sel ? sel.join(",") : null });
    reopenPicker = idx;
    draw();
  };
  const allBox = h("input", { type: "checkbox", checked: set.size === pfs.length, onchange: () => apply(new Set(pfs.map((p) => p.id)), 0) });
  const items = [h("label", { class: "my-pick-item my-pick-all" }, allBox, h("span", {}, "Все портфели"))];
  for (const [i, p] of pfs.entries()) {
    const cb = h("input", { type: "checkbox", checked: set.has(p.id), onchange: () => {
      const next = new Set(set);
      if (cb.checked) next.add(p.id); else next.delete(p.id);
      if (!next.size) { cb.checked = true; return; }
      apply(next, i + 1);
    } });
    items.push(h("label", { class: "my-pick-item" }, cb, h("span", { class: "my-pick-name" }, p.name), h("span", { class: "badge" }, KIND_LABELS[p.kind] || KIND_LABELS.broker)));
  }
  menu.append(...items, h("p", { class: "hint" }, "Отметьте портфели, которые считать вместе. Esc — закрыть."));
  const boxes = () => [...menu.querySelectorAll("input[type=checkbox]")];
  const open = (on, idx = 0) => {
    menu.hidden = !on;
    btn.setAttribute("aria-expanded", on ? "true" : "false");
    if (on) boxes()[idx]?.focus();
  };
  if (reopenPicker != null) {
    const idx = reopenPicker;
    reopenPicker = null;
    whenIn(menu, () => open(true, idx));
  }
  btn.addEventListener("click", () => open(menu.hidden));
  btn.addEventListener("keydown", (e) => { if (e.key === "ArrowDown") { e.preventDefault(); open(true); } });
  menu.addEventListener("keydown", (e) => {
    const list = boxes();
    const i = list.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); open(false); btn.focus(); return; }
    const to = { ArrowDown: (i + 1) % list.length, ArrowUp: (i - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[e.key];
    if (to == null) return;
    e.preventDefault();
    list[to].focus();
  });
  const wrap = h("div", { class: "my-pick" }, btn, menu);
  const outside = (e) => { if (!wrap.isConnected) { document.removeEventListener("click", outside); return; } if (!wrap.contains(e.target)) open(false); };
  document.addEventListener("click", outside);
  return wrap;
}

// ---------------------------------------------------------------- пример

function copyExample() {
  try {
    if (typeof store.loadExample !== "function") throw new UserError("Копирование примера пока недоступно: в хранилище нет loadExample().");
    store.loadExample();
    saveSelection(null);
    say("ok", "Пример скопирован в ваши портфели — теперь его можно менять. Совпадающие названия переименованы.");
    location.hash = href("/my");
  } catch (e) {
    const root = $("#my-root");
    root?.prepend(errorNotice(e));
  }
}

// ---------------------------------------------------------------- ассистент

function updateFacts(ov, chosen, example, np = 0, fc = null) {
  if (!ov) { facts = []; return; }
  const src = example ? `${SRC} (пример с выдуманными счетами)` : SRC;
  const inc = np ? ` (неполная: нет цен у ${np} ${np % 10 === 1 && np % 100 !== 11 ? "бумаги" : "бумаг"})` : "";
  facts = [
    fact("my.portfolios", "Портфелей в расчёте", chosen.length, "count", String(chosen.length), src),
    fact("my.total", `Стоимость портфеля${inc}`, ov.value, "rub", fmtRub(ov.value), src),
    fact("my.day", "Изменение за день", ov.dayChange, "rub", fmtRub(ov.dayChange), src),
    fact("my.gain", `Прибыль за всё время, ₽${inc}`, ov.profit, "rub", fmtRub(ov.profit), src),
    Number.isFinite(ov.profitPct) ? fact("my.gain_pct", "Прибыль за всё время, %", ov.profitPct, "pct", fmtPct(ov.profitPct), src) : null,
    fact("my.xirr", "Годовая доходность с учётом пополнений (XIRR)", ov.xirr, "pct", fmtPct(ov.xirr), src),
    fact("my.passive12m", "Пассивный доход, получено за 12 месяцев", ov.passive12m, "rub", fmtRub(ov.passive12m), src),
    fc ? fact("my.forecast12m", "Пассивный доход, ожидается за 12 месяцев (прогноз, до налога)", fc.total, "rub", fmtRub(fc.total), src) : null,
    fact("my.passive_month", "Пассивный доход в среднем за месяц (по полученному за 12 месяцев)", ov.passiveMonthAvg, "rub", fmtRub(ov.passiveMonthAvg), src),
    fact("my.passive_yield", "Пассивная доходность, годовых", ov.passiveYield, "pct", fmtPct(ov.passiveYield), src),
  ].filter((f) => f && (typeof f.value !== "number" || Number.isFinite(f.value)));
}

