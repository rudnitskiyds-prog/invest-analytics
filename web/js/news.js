// Новости (web/CONTRACT.md, «Новости»): загрузка news.json, карточки, привязка к свечам графика цены.
// Тексты из файла — только как текст; ссылки — только http(s).

import { DATA_BASE } from "./config.js";
import { h } from "./dom.js";
import { fmtPct } from "./format.js";
import { assetBadge } from "./logo.js";
import { href, symbolHref } from "./router.js";
import { GROUPS } from "../lib/indices-catalog.js";
import { isDemo } from "./state.js";
import { loadShareDayChanges } from "../lib/sectors.js";

export const TOPICS = [["", "Все"], ["rate", "Ставка и инфляция"], ["companies", "Компании"], ["bonds", "Облигации"],
  ["commodities", "Сырьё и валюта"], ["market", "Рынок"]];
const PHOTOS = new Set(["rate", "inflation", "bank", "oil", "gas", "metals", "gold", "power", "transport", "retail", "tech",
  "telecom", "realestate", "chemicals", "agro", "bonds", "currency", "dividends", "sanctions", "market"]);

// сколько файлов у ключа: <ключ>.jpg, <ключ>-2.jpg, … (web/img/news)
const VARIANTS = { rate: 4, bank: 4, sanctions: 4, market: 4, inflation: 3, gas: 3, transport: 3, tech: 3,
  oil: 2, metals: 2, bonds: 2, currency: 2, dividends: 2, gold: 2, power: 2, retail: 2, telecom: 2, realestate: 2, chemicals: 2, agro: 2 };

/** Файл картинки: вариант выбирается по id, поэтому у новости он всегда один и тот же. */
export function photoFile({ photo, id }) {
  const key = PHOTOS.has(photo) ? photo : "market";
  let n = 0;
  for (const ch of String(id)) n = (n * 31 + ch.codePointAt(0)) >>> 0;
  const v = (n % (VARIANTS[key] || 1)) + 1;
  return `img/news/${key}${v > 1 ? `-${v}` : ""}.jpg`;
}

const safeUrl = (u) => (typeof u === "string" && /^https?:\/\//i.test(u) ? u : null);

/** Только пригодные записи (заголовок и время; url необязателен, не http(s) обнуляется), новые первыми. */
export function cleanItems(items) {
  return (Array.isArray(items) ? items : [])
    .filter((x) => x && typeof x.title === "string" && x.title && Number.isFinite(Date.parse(x.time)))
    .map((x) => ({ ...x, url: safeUrl(x.url), origin_url: safeUrl(x.origin_url),
      text: typeof x.text === "string" ? x.text : "",
      tickers: (Array.isArray(x.tickers) ? x.tickers : []).filter((t) => /^[A-Z0-9-]{1,16}$/.test(t)) }))
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}

const cache = new Map();   // файл → {at, promise}

/** [item] из ../live/<file> (только на боевом сайте), иначе из public/data. Повторный запрос — не чаще раза в 5 минут. */
export function loadNews(file = "news.json") {
  const hit = cache.get(file);
  if (hit && Date.now() - hit.at < 300_000) return hit.promise;
  const local = /^(localhost|127\.0\.0\.1|\[::1\]|)$/.test(location.hostname);
  const get = async (url) => {
    const r = await fetch(url, { cache: "no-cache" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    if (!Array.isArray(j?.items)) throw new Error("неверный формат файла новостей");
    return { at: Date.parse(j.updated) || 0, items: cleanItems(j.items) };
  };
  const fallback = () => get(`${DATA_BASE}${file}`);
  // live не обновлялся 3 ч (расписание стоит) — берём тот из двух файлов, что свежее
  const live = () => get(`../live/${file}`).then(async (a) => {
    if (Date.now() - a.at < 3 * 3600_000) return a;
    const b = await fallback().catch(() => a);
    return b.at > a.at ? b : a;
  }, fallback);
  const promise = (isDemo() || local ? fallback() : live()).then((r) => r.items);
  const mine = { at: Date.now(), promise };
  cache.set(file, mine);
  promise.catch(() => { if (cache.get(file) === mine) cache.delete(file); });
  return promise;
}

// ---------------------------------------------------------------- вывод

const MSK = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const MSK_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" });

const ext = (url, text, attrs = {}) => h("a", { href: url, target: "_blank", rel: "noopener noreferrer", ...attrs }, text);

function photo(item) {
  const img = h("img", { src: photoFile(item), alt: "", width: 800, height: 500, loading: "lazy", decoding: "async" });
  img.addEventListener("error", () => {
    if (img.getAttribute("src").endsWith("/market.jpg")) img.remove();
    else img.src = "img/news/market.jpg";
  });
  return h("div", { class: "news-photo" }, img, item.tickers.length ? assetBadge(item.tickers[0], 36) : null);
}

// Индексы из каталога сайта (страница индекса — #/symbol/<КЛЮЧ>) и тикеры записи → ссылки внутри текста.
const INDEX_KEYS = [...new Set(Object.values(GROUPS).flat().flatMap((g) => g.keys))].filter((k) => /^[A-Z0-9]+$/.test(k));

/** Текст → [строки и <a>]: индексы и тикеры записи по границам слов; только внутренние маршруты, без innerHTML. */
export function linkify(text, tickers = []) {
  const words = [...new Set([...INDEX_KEYS, ...tickers])].filter((w) => /^[A-Z0-9-]+$/.test(w)).sort((a, b) => b.length - a.length);
  if (!text || !words.length) return text;
  const re = new RegExp(`(?<![A-Za-z0-9_-])(${words.join("|")})(?![A-Za-z0-9_-])`, "g");
  const out = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push(h("a", { class: "news-ref", href: symbolHref(m[1]) }, m[1]));
    at = m.index + m[1].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

function card(item, lead, level, clamp, pinned = false) {
  const edited = item.edited === true;
  // не отредактированная запись: пост целиком — первый абзац заголовок, остальные текстом
  const [head, ...rest] = edited ? [item.title, ...(item.text ? [item.text] : [])] : item.title.split("\n");
  const body = rest.join("\n");
  const src = edited || item.source === "MarketTwits" ? null : item.source;
  const full = clamp ? (x) => x : (x) => linkify(x, item.tickers);   // на главной вся плашка — ссылка, вложенных ссылок нет
  const open = href("/news", { id: item.id });
  return h("li", { class: `news-item${lead ? " news-lead" : ""}${clamp ? " news-clamp" : ""}${pinned ? " news-pinned" : ""}`, "data-id": item.id },
    photo(item),
    h("div", { class: "news-text" },
      h(level, { class: "news-title" }, clamp ? h("a", { class: "news-open", href: open }, head) : item.url && !edited ? ext(item.url, head) : full(head)),
      body ? h("p", { class: "news-body" }, full(body)) : null,
      clamp ? h("span", { class: "news-readmore", "aria-hidden": "true" }, "Читать далее →") : null,
      h("p", { class: "news-meta" },
        h("time", { datetime: item.time }, `${MSK.format(new Date(item.time))} МСК`),
        src ? ` · ${src}` : null,
        item.origin_url ? [" · ", ext(item.origin_url, "Первоисточник")] : null),
      item.tickers.length ? h("p", { class: "news-chips" }, item.tickers.map((t) =>
        h("a", { class: "news-chip", href: symbolHref(t), "data-ticker": t }, h("b", {}, t), h("span")))) : null));
}

/** Список карточек; lead — первую крупно; clamp — компактно (текст в 3 строки). */
export const newsFeed = (items, { lead = false, level = "h3", clamp = false, pin = null } = {}) =>
  h("ul", { class: "news-feed" }, items.map((x, i) => card(x, lead && i === 0, level, clamp, x.id === pin)));

/** Дописать «за день» в чипы тикеров внутри root (в демо ISS не опрашиваем). */
export async function fillChanges(root) {
  if (isDemo()) return;
  const chips = [...root.querySelectorAll(".news-chip[data-ticker]")];
  const chg = await loadShareDayChanges([...new Set(chips.map((c) => c.dataset.ticker))].sort()).catch(() => ({}));
  for (const c of chips) {
    const v = chg[c.dataset.ticker];
    if (!Number.isFinite(v)) continue;
    const s = c.querySelector("span");
    s.className = v > 0 ? "pos" : v < 0 ? "neg" : "";
    s.textContent = `${v > 0 ? "+" : ""}${fmtPct(v, 1)} за день`;
  }
}

// ---------------------------------------------------------------- метки на графике цены

const MSK_HOUR = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow", dateStyle: "short", timeStyle: "short" });

/**
 * Разложить новости по свечам (dates — по возрастанию): выходной — на следующую свечу,
 * позже последней — на неё, раньше начала (from) — не показываем. → Map(индекс свечи → [item], новые первыми).
 * На недельных и месячных свечах dates — последние дни свечей, from — первый день первой;
 * hourly — dates вида «ГГГГ-ММ-ДД ЧЧ:ММ» по Москве.
 */
export function newsByIndex(items, dates, from = dates[0], hourly = false) {
  const out = new Map();
  for (const x of items) {
    const at = new Date(x.time);
    const key = hourly ? `${MSK_HOUR.format(at).slice(0, 13)}:00` : MSK_DAY.format(at);
    if (!dates.length || key < from) continue;
    let i = dates.findIndex((d) => d >= key);
    if (i < 0) i = dates.length - 1;
    (out.get(i) || out.set(i, []).get(i)).push(x);
  }
  return out;
}
