// Точка входа: шапка с навигацией и поиском, hash-роутер, общие параметры, страницы.

import { initAssistant } from "./assistant.js";
import { applyChartDefaults, registerEntities } from "./charts.js";
import { $, $$, h, notice } from "./dom.js";
import { catalogList, engine, entries, loadEngine } from "./engine.js";
import * as blog from "./page-blog.js";
import * as budget from "./page-budget.js";
import * as compare from "./page-compare.js";
import * as correlations from "./page-correlations.js";
import * as deposits from "./page-deposits.js";
import * as home from "./page-home.js";
import * as indices from "./page-indices.js";
import * as issuer from "./page-issuer.js";
import * as news from "./page-news.js";
import * as npf from "./page-npf.js";
import * as myportfolio from "./page-myportfolio.js";
import * as rebalance from "./page-rebalance.js";
import * as portfolios from "./page-portfolios.js";
import * as screener from "./page-screener.js";
import * as simulator from "./page-simulator.js";
import * as terminal from "./page-terminal.js";
import * as stub from "./page-stub.js";
import * as symbol from "./page-symbol.js";
import * as tools from "./page-tools.js";
import { rfHeaderNote } from "./riskfree.js";
import * as R from "./router.js";
import { attachSearch } from "./search.js";
import * as S from "./state.js";
import * as backtest from "./tab-backtest.js";
import * as frontier from "./tab-frontier.js";
import * as method from "./tab-method.js";
import * as security from "./tab-security.js";

const PAGES = { home, blog, budget, tools, compare, correlations, backtest, frontier, security, method, symbol, stub, simulator, terminal, screener, issuer, deposits, portfolios, indices, news, npf, myportfolio, rebalance };
const BENCH_KEYS = ["MCFTR", "IMOEX", "MEBCTR", "RGBITR", "RUONIA", "GOLD_CBR"];
let ready = false;
let active = null;     // текущий маршрут
let firstRoute = true;
let rfNoted = false;

function activePage() {
  return PAGES[active?.page] || home;
}

function closeMenu() {
  $("#nav-toggle").setAttribute("aria-expanded", "false");
  $("#site-nav").classList.remove("open");
}

// risk_free.json грузим, только когда панель параметров впервые видна и модули расчёта уже загружены
function noteRf() {
  if (rfNoted || !active?.paramsScope || !(engine.ok || engine.error)) return;
  rfNoted = true;
  rfHeaderNote().then((t) => { $("#g-rf-hint").textContent = t; });
}

function show(route) {
  if (route.redirect) {   // совместимые старые адреса (#/indices → #/screener/indices)
    history.replaceState(null, "", `${location.pathname}${location.search}#${route.redirect}`);
    return show(R.current());
  }
  if (active && active.page !== route.page) activePage().onHide?.();   // остановить таймеры ушедшей страницы
  active = route;
  closeMenu();
  for (const p of $$(".panel")) p.hidden = p.id !== `panel-${route.panel}`;
  for (const a of $$("[data-nav]")) {
    if (a.dataset.nav === route.nav) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  for (const a of $$("[data-tool]")) {
    if (a.dataset.tool === route.tool) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  $("#tool-nav").hidden = !route.tool;
  const scr = route.page === "screener" && screener.KINDS[route.params?.kind];
  if (scr) $("#scr-crumb").textContent = scr;
  // общие параметры: на инструментах — все, на странице бумаги — только безрисковая ставка
  $("#params-bar").hidden = !route.paramsScope;
  noteRf();
  for (const el of $$("[data-param-scope]")) el.hidden = route.paramsScope !== "all" && !el.dataset.paramScope.split(" ").includes(route.paramsScope);
  document.title = `${route.title} — FinServ`;
  if (S.isDemo()) $("#live-link").href = S.liveHref();

  // страница бумаги сразу показывает демо-сообщение / ошибку тикера, каталог инструментов (STATIC)
  // не зависит от lib; остальное — после загрузки lib
  if (ready || route.page === "symbol" || activePage().STATIC) activePage().onShow(route);

  if (!firstRoute) {
    // переход внутри сайта: наверх и фокус на заголовок страницы (для экранных дикторов)
    window.scrollTo({ top: 0 });
    // у вкладочных страниц (НПФ) — на панель активной вкладки, она называется по вкладке
    const head = $(`#panel-${route.panel} #npf-pane`) || $(`#panel-${route.panel} :is(h1, h2)`);
    if (head) {
      head.setAttribute("tabindex", "-1");
      head.focus({ preventScroll: true });
    }
  }
  firstRoute = false;
}

function setupGlobals() {
  // безрисковая ставка не вводится: подпись с текущей доходностью коротких ОФЗ (web/lib/data.js)
  const bench = $("#g-bench");
  const labels = engine.ok ? Object.fromEntries(entries(engine.strategies.BENCHMARKS)) : {};
  const keys = [...new Set([...BENCH_KEYS, S.get("bench")])];
  bench.replaceChildren(...keys.map((k) => h("option", { value: k }, labels[k] ? `${k} — ${labels[k]}` : k)));
  bench.value = S.get("bench");
  bench.addEventListener("change", () => {
    S.set({ bench: bench.value });
    activePage().onGlobalChange?.();
  });
  const freq = $("#g-freq");
  freq.value = S.get("freq");
  if (S.isDemo()) {
    for (const o of freq.options) if (o.value !== "M") { o.disabled = true; o.textContent += " — нет в демо"; }
    freq.value = "M";
  }
  freq.addEventListener("change", () => {
    S.set({ freq: freq.value });
    activePage().onGlobalChange?.();
  });
}

function setupChrome() {
  // ссылка «К содержимому»: hash занят маршрутом — переводим фокус без смены адреса
  $(".skip-link").addEventListener("click", (e) => {
    e.preventDefault();
    $("#main").focus();
  });
  attachSearch($("#nav-search"), { onPick: (t) => R.go(`/symbol/${encodeURIComponent(t)}`) });
  const toggle = $("#nav-toggle");
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    $("#site-nav").classList.toggle("open", open);
  });
  // подменю «Скринеры»: на компьютере — по наведению и по нажатию, в мобильном меню раскрыто всегда
  // подменю «Инструменты» и «Скринеры»: открыто не больше одного
  const subBtns = [...document.querySelectorAll(".nav-sub-btn")];
  const setSub = (btn) => { for (const b of subBtns) b.setAttribute("aria-expanded", b === btn ? "true" : "false"); };
  for (const b of subBtns) b.addEventListener("click", () => setSub(b.getAttribute("aria-expanded") === "true" ? null : b));
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".has-sub")) setSub(null);
    if (!e.target.closest("#site-nav, #nav-toggle")) closeMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("#site-nav").classList.contains("open")) {
      closeMenu();
      setSub(null);
      toggle.focus();
      return;
    }
    const open = subBtns.find((b) => b.getAttribute("aria-expanded") === "true");
    if (e.key === "Escape" && open) {
      setSub(null);
      open.focus();
    }
  });
  $("#site-nav").addEventListener("click", (e) => {
    if (e.target.closest("a")) {
      closeMenu();
      setSub(null);
    }
  });
}

// модальность ввода: рамка фокуса на программно сфокусированной панели — только при работе с клавиатуры
for (const [ev, v] of [["pointerdown", "mouse"], ["keydown", "key"]]) document.addEventListener(ev, () => { document.documentElement.dataset.input = v; }, true);

async function start() {
  R.migrateLegacy();
  setupChrome();
  initAssistant();
  show(R.current());
  R.onRoute(show);

  if (S.isDemo()) {
    $("#demo-banner").hidden = false;
    $("#live-link").href = S.liveHref();
  }
  const banner = $("#engine-banner");
  if (!applyChartDefaults()) {
    console.warn("не загрузился web/vendor/chart.umd.min.js");
    banner.append(notice("error", "Библиотека графиков не загрузилась. Таблицы будут доступны, графики — нет. Обновите страницу."));
  }

  await loadEngine();
  noteRf();
  if (!engine.ok) {
    console.warn(engine.error);
    banner.append(notice("error",
      "Модули расчёта не загрузились — бэктест, граница и коэффициенты сейчас недоступны. " +
      "Обновите страницу; если ошибка повторяется, сообщите разработчикам."));
  } else {
    registerEntities([...Object.keys(engine.strategies.STRATEGIES), backtest.PF_NAME]);
    $("#catalog-list").replaceChildren(...catalogList().map((a) => h("option", { value: a.key }, a.name)));
  }
  setupGlobals();

  const toBacktest = (weights, message) => {
    backtest.setCustomPortfolio(weights, message);
    R.go("/tools/backtest");
    requestAnimationFrame(() => {
      window.scrollTo({ top: $("#bt-pf-table").getBoundingClientRect().top + window.scrollY - 80, behavior: "smooth" });
    });
  };
  for (const [name, mod] of Object.entries(PAGES)) {
    try {
      mod.init({ toBacktest });
    } catch (e) {
      console.warn(e);
      $(`#panel-${name} .out, #panel-${name} #method-dynamic`)?.replaceChildren(
        notice("error", `Раздел не инициализирован: ${e.message}`));
    }
  }
  ready = true;
  activePage().onShow(active);
}

start().catch((e) => {
  console.error(e);
  document.getElementById("engine-banner")?.append(notice("error", `Ошибка запуска страницы: ${e.message}`));
});
