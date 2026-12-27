// Hash-роутер: статический хостинг без настроек сервера. Маршрут — в #/…, параметры
// страницы бумаги — в query внутри hash (#/symbol/SBER?b=IMOEX), состояние инструментов —
// как раньше в ?… (state.js), чтобы старые ссылки продолжали работать.

import * as S from "./state.js";

/**
 * Маршруты из web/CONTRACT.md (этап 1).
 * page — имя модуля страницы (main.js), panel — id секции без «panel-», nav — пункт меню,
 * paramsScope — какие общие параметры показывать: "all" (инструменты) | "freq" (только частота) | "rf" (страница бумаги: только подпись о безрисковой ставке) | null.
 */
export const ROUTES = [
  { re: /^\/$/, page: "home", panel: "home", nav: "home", title: "Главная" },
  { re: /^\/tools$/, page: "tools", panel: "tools", nav: "tools", title: "Инструменты" },
  { re: /^\/compare$/, page: "compare", panel: "compare", nav: "tools", tool: "compare", title: "Сравнение бумаг" },
  { re: /^\/tools\/backtest$/, page: "backtest", panel: "backtest", nav: "tools", tool: "backtest", paramsScope: "all", title: "Бэктест портфелей" },
  { re: /^\/tools\/frontier$/, page: "frontier", panel: "frontier", nav: "tools", tool: "frontier", paramsScope: "all", title: "Граница Марковица" },
  { re: /^\/tools\/correlations$/, page: "correlations", panel: "correlations", nav: "tools", tool: "correlations", paramsScope: "freq", title: "Корреляции активов" },
  { re: /^\/tools\/metrics$/, page: "security", panel: "security", nav: "tools", tool: "metrics", paramsScope: "all", title: "Коэффициенты бумаги" },
  { re: /^\/docs$/, page: "method", panel: "method", nav: "docs", title: "Методика" },
  { re: /^\/symbol\/([^/]+)$/, page: "symbol", panel: "symbol", nav: null, paramsScope: "rf", title: (m) => m[1] },
  { re: /^\/screener\/(stocks|issuers|funds|bonds)$/, page: "screener", panel: "screener", nav: "screener", title: "Скринеры" },
  { re: /^\/issuer\/([^/]+)$/, page: "issuer", panel: "issuer", nav: "screener", title: (m) => m[1] },
  { re: /^\/my$/, page: "myportfolio", panel: "my", nav: "my", title: "Мой портфель" },
  { re: /^\/my\/rebalance$/, page: "rebalance", panel: "rebalance", nav: "my", title: "Ребалансировки" },
  { re: /^\/screener\/deposits$/, page: "deposits", panel: "deposits", nav: "screener", title: "Вклады" },
  { re: /^\/screener\/indices$/, page: "indices", panel: "indices", nav: "screener", title: "Скринеры" },
  { re: /^\/indices$/, redirect: "/screener/indices", page: "indices", panel: "indices", nav: "screener", title: "Индексы и индикаторы" },
  { re: /^\/npf(?:\/([a-z]+))?(?:\/([^/]+))?$/, page: "npf", panel: "npf", nav: "screener", title: "НПФ" },
  { re: /^\/portfolios\/lazy$/, page: "portfolios", panel: "portfolios", nav: "portfolios", title: "Портфели" },
  { re: /^\/blog(?:\/([^/]+))?$/, page: "blog", panel: "blog", nav: "blog", title: (m) => (m[1] ? "Статья" : "Блог") },
  { re: /^\/news$/, page: "news", panel: "news", nav: "news", title: "Новости" },
  { re: /^\/learn$/, redirect: "/blog", page: "blog", panel: "blog", nav: "blog", title: "Блог" },
  { re: /^\/budget$/, page: "budget", panel: "budget", nav: "budget", title: "Учёт расходов" },
  { re: /^\/simulator$/, page: "terminal", panel: "terminal", nav: "simulator", title: "Симулятор инвестиций" },
  { re: /^\/simulator\/portfolio$/, page: "simulator", panel: "simulator", nav: "simulator", title: "Портфель на истории" },
  { re: /^\/portfolio\/([^/]+)$/, page: "portfolios", panel: "portfolios", nav: "portfolios", title: "Портфель" },
];

const NOT_FOUND = { page: "stub", panel: "stub", nav: null, title: "Страница не найдена", notFound: true };

/** Старые ссылки ?tab=… → новые маршруты. */
const LEGACY_TABS = { backtest: "/tools/backtest", frontier: "/tools/frontier", security: "/tools/metrics", method: "/docs" };
/** Параметры, по которым понятно, что ссылка вела на бэктест (вкладка по умолчанию не писалась в URL). */
const LEGACY_BACKTEST_KEYS = ["from", "till", "cap", "rebal", "band", "comm", "contrib", "cfreq", "tax", "log", "st", "pf", "pfon", "bt"];
const LEGACY_FRONTIER_KEYS = ["fa", "fx", "ffrom", "ftill", "ffreq", "mu", "wmin", "wmax", "nr", "fr"];
const LEGACY_SECURITY_KEYS = ["sec", "sfrom", "still", "sc"];

/** Разбор hash: «#/symbol/SBER?b=IMOEX» → {path: "/symbol/SBER", query}. */
export function parseHash(hash = location.hash) {
  let raw = hash.replace(/^#/, "");
  const qi = raw.indexOf("?");
  const query = new URLSearchParams(qi >= 0 ? raw.slice(qi + 1) : "");
  if (qi >= 0) raw = raw.slice(0, qi);
  let path = "/" + raw.replace(/^\/+/, "").replace(/\/+$/, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    /* оставить как есть */
  }
  return { path, query };
}

/** Найти маршрут по пути. */
export function match(path) {
  for (const r of ROUTES) {
    const m = path.match(r.re);
    if (m) {
      const params = {};
      if (r.page === "symbol" || r.page === "issuer") params.ticker = m[1].trim().toUpperCase();
      if (r.page === "stub") params.kind = path.slice(1);
      if (r.page === "screener") params.kind = m[1];
      if (r.page === "npf") { params.section = m[1] || null; params.id = m[2] || null; }
      if (r.page === "portfolios" || r.page === "blog") params.slug = m[1] || null;
      return { ...r, params, title: typeof r.title === "function" ? r.title(m) : r.title };
    }
  }
  return { ...NOT_FOUND, params: { kind: path.slice(1) } };
}

export function current() {
  const { path, query } = parseHash();
  return { path, query, ...match(path) };
}

/** Ссылка на маршрут (относительная: ?параметры инструментов сохраняются). */
export function href(path, query = null) {
  const q = query ? new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== "")).toString() : "";
  return `#${path}${q ? `?${q}` : ""}`;
}

export function symbolHref(ticker) {
  return href(`/symbol/${encodeURIComponent(String(ticker).trim().toUpperCase())}`);
}

export function issuerHref(ticker, query = null) {
  return href(`/issuer/${encodeURIComponent(String(ticker).trim().toUpperCase())}`, query);
}

/** Перейти на маршрут (новая запись истории → сработает hashchange). */
export function go(path, query = null) {
  const target = href(path, query);
  if (location.hash === target) window.dispatchEvent(new HashChangeEvent("hashchange"));
  else location.hash = target;
}

/** Обновить query внутри hash без перехода (состояние страницы — ссылкой можно поделиться). */
export function setQuery(obj) {
  const { path, query } = parseHash();
  for (const [k, v] of Object.entries(obj)) {
    if (v == null || v === "") query.delete(k);
    else query.set(k, String(v));
  }
  const q = query.toString();
  history.replaceState(null, "", `${location.pathname}${location.search}#${path}${q ? `?${q}` : ""}`);
}

/**
 * Перенаправить старые ссылки одностраничной версии: ?tab=backtest → #/tools/backtest и т. п.
 * Ссылки без tab, но с параметрами бэктеста (вкладка по умолчанию) → #/tools/backtest.
 */
export function migrateLegacy() {
  const tab = S.take("tab");
  if (location.hash && location.hash !== "#") return;
  let path = tab ? LEGACY_TABS[tab] : null;
  if (!path) {
    if (S.hasAny(LEGACY_BACKTEST_KEYS)) path = "/tools/backtest";
    else if (S.hasAny(LEGACY_FRONTIER_KEYS)) path = "/tools/frontier";
    else if (S.hasAny(LEGACY_SECURITY_KEYS)) path = "/tools/metrics";
  }
  history.replaceState(null, "", `${location.pathname}${location.search}#${path || "/"}`);
}

export function onRoute(cb) {
  window.addEventListener("hashchange", () => cb(current()));
}
