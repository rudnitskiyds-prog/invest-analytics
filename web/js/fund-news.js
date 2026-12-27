// Новости фондов в скринере (web/CONTRACT.md, «Новости фондов»): заголовок со значком, по клику — текст целиком.

import { h, put } from "./dom.js";
import { assetBadge, registerFundUk } from "./logo.js";
import { loadNews } from "./news.js";

const ICONS = new Set(["crypto", "gov", "fund"]);
const MSK = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", day: "numeric", month: "short" });

/** Значок новости по ключу logo: «uk:<УК>» — логотип УК, moex — акция MOEX, остальное — файл из img/news-src. */
function badge(key = "") {
  if (key.startsWith("uk:")) {
    registerFundUk([[key, key.slice(3)]]);
    return assetBadge(key, 28, "fund");
  }
  if (key === "moex") return assetBadge("MOEX", 28, "share");
  const file = key === "cbr" ? "cbr.png" : `${ICONS.has(key) ? key : "fund"}.svg`;
  return h("img", { class: "fund-news-icon", src: `img/news-src/${file}`, alt: "", width: 28, height: 28 });
}

const row = (x) => h("li", {}, h("details", {},
  h("summary", {}, badge(x.logo), h("span", {}, x.title)),
  h("div", { class: "fund-news-body" },
    x.text ? h("p", {}, x.text) : null,
    h("p", { class: "muted" }, `${MSK.format(new Date(x.time))} · `,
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
