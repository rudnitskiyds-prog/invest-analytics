// Раздел «Новости» (#/news?topic=…): вкладки тем, крупный первый материал, список с миниатюрами, «Показать ещё».

import { $, h, notice, put } from "./dom.js";
import { fillChanges, loadNews, newsFeed, TOPICS } from "./news.js";
import { parseHash, setQuery } from "./router.js";

const PAGE = 12;
let token = 0;

export const STATIC = true;   // не зависит от web/lib расчётов — main.js показывает сразу
export function init() {}
export function onShow() { draw(); }

function draw() {
  const root = $("#news-root");
  const my = ++token;
  let topic = parseHash().query.get("topic") || "";
  if (!TOPICS.some(([k]) => k === topic)) topic = "";
  const out = h("div", { "aria-live": "polite" }, h("div", { class: "skeleton", "aria-hidden": "true" }, h("span"), h("span"), h("span")));
  const tabs = h("div", { class: "seg news-tabs", role: "group", "aria-label": "Тема новостей" }, TOPICS.map(([k, label]) =>
    h("button", { type: "button", class: "seg-btn", "aria-pressed": k === topic ? "true" : "false",
      onclick: () => { setQuery({ topic: k, id: null }); draw(); $("#news-root [aria-pressed=true]")?.focus(); } }, label)));
  put(root, h("div", { class: "panel-head" }, h("h2", {}, "Новости")), tabs, out,
    h("p", { class: "hint" }, "Новости собраны из открытых источников и пересказаны. Фото — иллюстрации к теме (Unsplash), не с места события. Не является инвестиционной рекомендацией."));

  loadNews().then((all) => {
    if (my !== token) return;
    const pin = all.find((x) => x.id === parseHash().query.get("id"));
    const rest = topic ? all.filter((x) => x.topic === topic) : all;
    const items = pin ? [pin, ...rest.filter((x) => x !== pin)] : rest;   // открытая новость не скрывается фильтром
    if (!items.length) {
      put(out, h("p", { class: "muted no-data" }, topic ? "По этой теме новостей пока нет." : "Новостей пока нет."));
      return;
    }
    let shown = PAGE + 1;
    const list = newsFeed(items.slice(0, shown), { lead: true, pin: pin?.id });
    const more = h("button", { type: "button", class: "btn news-more", onclick: () => {
      const next = newsFeed(items.slice(shown, shown + PAGE));
      shown += PAGE;
      fillChanges(next);
      const first = next.querySelector(".news-title a");
      list.append(...next.children);
      first?.focus();
      more.hidden = shown >= items.length;
    } }, "Показать ещё");
    more.hidden = shown >= items.length;
    const gone = !pin && parseHash().query.get("id") ? h("p", { class: "hint", role: "status" }, "Эта новость больше не доступна. Показаны последние.") : null;
    put(out, gone, list, more);
    fillChanges(list);
    if (pin) list.querySelector(".news-pinned")?.scrollIntoView({ block: "start" });
  }).catch((e) => {
    console.warn(e);
    if (my === token) put(out, notice("error", "Не удалось загрузить новости. Обновите страницу позже."));
  });
}
