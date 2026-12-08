// Новости (web/CONTRACT.md, «Новости»): загрузка news.json, карточки, метки на графике цены.
// Тексты из файла — только как текст; ссылки — только http(s).

import { DATA_BASE } from "./config.js";
import { h } from "./dom.js";
import { fmtPct } from "./format.js";
import { assetBadge } from "./logo.js";
import { symbolHref } from "./router.js";
import { isDemo } from "./state.js";
import { loadShareDayChanges } from "../lib/sectors.js";

export const TOPICS = [["", "Все"], ["rate", "Ставка и инфляция"], ["companies", "Компании"], ["bonds", "Облигации"],
  ["commodities", "Сырьё и валюта"], ["market", "Рынок"]];
const PHOTOS = new Set(["rate", "inflation", "bank", "oil", "gas", "metals", "gold", "power", "transport", "retail", "tech",
  "telecom", "realestate", "chemicals", "agro", "bonds", "currency", "dividends", "sanctions", "market"]);

// сколько файлов у ключа: <ключ>.jpg, <ключ>-2.jpg, … (web/img/news)
const VARIANTS = { rate: 2, bank: 2, oil: 2, metals: 2, bonds: 2, currency: 2, dividends: 2, sanctions: 2, market: 3 };

/** Файл картинки: вариант выбирается по id, поэтому у новости он всегда один и тот же. */
export function photoFile({ photo, id }) {
  const key = PHOTOS.has(photo) ? photo : "market";
  let n = 0;
  for (const ch of String(id)) n = (n * 31 + ch.codePointAt(0)) >>> 0;
  const v = (n % (VARIANTS[key] || 1)) + 1;
  return `img/news/${key}${v > 1 ? `-${v}` : ""}.jpg`;
}

const safeUrl = (u) => (typeof u === "string" && /^https?:\/\//i.test(u) ? u : null);

/** Только пригодные записи (заголовок, время, http(s)-ссылка), новые первыми. */
export function cleanItems(items) {
  return (Array.isArray(items) ? items : [])
    .filter((x) => x && typeof x.title === "string" && x.title && safeUrl(x.url) && Number.isFinite(Date.parse(x.time)))
    .map((x) => ({ ...x, origin_url: safeUrl(x.origin_url),
      tickers: (Array.isArray(x.tickers) ? x.tickers : []).filter((t) => /^[A-Z0-9-]{1,16}$/.test(t)) }))
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}

let cache = null;   // {at, promise}

/** [item] из ../live/news.json (только на боевом сайте), иначе из public/data. Повторный запрос — не чаще раза в 5 минут. */
export function loadNews() {
  if (cache && Date.now() - cache.at < 300_000) return cache.promise;
  const local = /^(localhost|127\.0\.0\.1|\[::1\]|)$/.test(location.hostname);
  const get = async (url) => {
    const r = await fetch(url, { cache: "no-cache" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    if (!Array.isArray(j?.items)) throw new Error("неверный формат news.json");
    return { at: Date.parse(j.updated) || 0, items: cleanItems(j.items) };
  };
  const fallback = () => get(`${DATA_BASE}news.json`);
  // live не обновлялся 3 ч (расписание стоит) — берём тот из двух файлов, что свежее
  const live = () => get("../live/news.json").then(async (a) => {
    if (Date.now() - a.at < 3 * 3600_000) return a;
    const b = await fallback().catch(() => a);
    return b.at > a.at ? b : a;
  }, fallback);
  const promise = (isDemo() || local ? fallback() : live()).then((r) => r.items);
  const mine = (cache = { at: Date.now(), promise });
  promise.catch(() => { if (cache === mine) cache = null; });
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

function card(item, lead, level) {
  const [head, ...rest] = item.title.split("\n");   // пост целиком: первый абзац — заголовок, остальные — текстом
  return h("li", { class: `news-item${lead ? " news-lead" : ""}` },
    photo(item),
    h("div", { class: "news-text" },
      h(level, { class: "news-title" }, ext(item.url, head)),
      rest.length ? h("p", { class: "news-body" }, rest.join("\n")) : null,
      h("p", { class: "news-meta" },
        h("time", { datetime: item.time }, `${MSK.format(new Date(item.time))} МСК`),
        ` · ${item.source || "источник не указан"}`,
        item.origin_url ? [" · ", ext(item.origin_url, "Первоисточник")] : null),
      item.tickers.length ? h("p", { class: "news-chips" }, item.tickers.map((t) =>
        h("a", { class: "news-chip", href: symbolHref(t), "data-ticker": t }, h("b", {}, t), h("span")))) : null));
}

/** Список карточек; lead — первую крупно. */
export const newsFeed = (items, { lead = false, level = "h3" } = {}) =>
  h("ul", { class: "news-feed" }, items.map((x, i) => card(x, lead && i === 0, level)));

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

/**
 * Разложить новости по датам графика (отсортированные ISO-даты): выходной — на следующий торговый день,
 * позже последней свечи — на неё, раньше начала периода (from) — не показываем. → Map(индекс даты → [item]).
 * На недельных и месячных свечах dates — последние дни свечей, from — первый день первой.
 */
export function newsByIndex(items, dates, from = dates[0]) {
  const out = new Map();
  for (const x of items) {
    const day = MSK_DAY.format(new Date(x.time));
    if (!dates.length || day < from) continue;
    let i = dates.findIndex((d) => d >= day);
    if (i < 0) i = dates.length - 1;
    (out.get(i) || out.set(i, []).get(i)).push(x);
  }
  return out;
}

/** Плагин Chart.js: ссылки-метки поверх графика у оси X, подсказка — по наведению и фокусу. */
export function newsMarks(items, from) {
  let drawn = "";
  return {
    id: "newsMarks",
    afterLayout(chart) {
      const { left, right, bottom, width } = chart.chartArea;
      const key = `${left}|${width}|${bottom}`;
      if (key === drawn) return;
      drawn = key;
      const box = chart.canvas.parentElement;
      box.querySelector(".news-marks")?.remove();
      const groups = [];   // близкие метки сливаются в одну, чтобы не накладываться
      for (const [i, list] of [...newsByIndex(items, chart.data.labels, from)].sort((a, b) => a[0] - b[0])) {
        const x = chart.scales.x.getPixelForValue(i);
        const g = groups.at(-1);
        if (g && x - g.x < 18) g.list.push(...list);
        else groups.push({ x, list: [...list] });
      }
      box.append(h("div", { class: "news-marks" }, groups.map(({ x, list }) => {
        list.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
        const side = x - left < 130 ? " to-right" : right - x < 130 ? " to-left" : "";
        const lines = list.slice(0, 3).map((n) => `${MSK.format(new Date(n.time))}: ${n.title.split("\n")[0]}`);
        if (list.length > 3) lines.push(`и ещё ${list.length - 3}`);
        return ext(list[0].url, [h("span", { class: "news-tip", "aria-hidden": "true" }, lines.map((t) => h("span", {}, t)))],
          { class: `news-mark${side}`, style: `left:${x}px;top:${bottom}px`, "aria-label": `Новость: ${lines.join("; ")}` });
      })));
    },
  };
}
