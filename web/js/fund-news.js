// Новости фондов в скринере (web/CONTRACT.md, «Новости фондов»): заголовок со значком, по клику — текст целиком.

import { h, put } from "./dom.js";
import { assetBadge, registerFundUk } from "./logo.js";
import { loadNews } from "./news.js";

const ICONS = new Set(["crypto", "gov"]);
const MSK = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", day: "numeric", month: "short" });

/** Значок новости по ключу logo: «uk:<УК>» — логотип УК, moex — акция MOEX, остальное — файл из img/news-src. */
function badge(key = "") {
  if (key.startsWith("uk:")) {
    registerFundUk([[key, key.slice(3)]]);
    return assetBadge(key, 28, "fund");
  }
  if (key === "moex") return assetBadge("MOEX", 28, "share");
  const file = ICONS.has(key) ? `${key}.svg` : key === "cbr" ? "cbr.png" : "fund.png";   // fund.png — логотип Investfunds
  return h("img", { class: "fund-news-icon", src: `img/news-src/${file}`, alt: "", width: 28, height: 28 });
}

// Эмодзи-маркер канала (сборщик отделяет его \u2002) не показываем: вместо него метка в стиле сайта.
const MARK = /^\S{1,3}\u2002/;

/** Строки текста → абзацы; короткая помеченная строка перед пустой — подзаголовок, остальные помеченные — пункты. */
function paragraphs(text) {
  const lines = text.split("\n");
  let gap = false;
  return lines.map((line, i) => {
    if (!line) { gap = true; return null; }
    const body = line.replace(MARK, "");
    const head = body !== line && body.length <= 90 && !/[.;:,]$/.test(body) && lines[i + 1] === "";
    const cls = [head ? "fn-head" : body !== line ? "fn-li" : "", gap ? "fn-gap" : ""].filter(Boolean).join(" ");
    gap = false;
    return h("p", { class: cls || null }, body);
  });
}

const row = (x) => h("li", {}, h("details", {},
  h("summary", {}, badge(x.logo), h("span", {}, x.title)),
  h("div", { class: "fund-news-body" },
    x.text ? paragraphs(x.text) : null,
    h("p", { class: "muted fn-gap" }, `${MSK.format(new Date(x.time))} · `,
      x.url ? h("a", { href: x.url, target: "_blank", rel: "noopener noreferrer" }, "Investfunds в Telegram") : "Investfunds"))));

/** Блок сразу, список — когда придёт файл; нет файла или новостей — блок скрыт. */
export function fundNews() {
  const list = h("ul", {});
  const box = h("section", { class: "fund-news", "aria-label": "Новости фондов", hidden: true },
    h("h3", {}, "Новости фондов"), list);
  loadNews("fund_news.json").then((items) => {
    if (!items.length) return;
    put(list, items.map(row));
    box.hidden = false;
  }).catch((e) => console.warn(e));
  return box;
}
