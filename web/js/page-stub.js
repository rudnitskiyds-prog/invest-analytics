// Разделы «Скоро» и страница «не найдено».

import { $, h, put } from "./dom.js";
import { href } from "./router.js";

/** Разделы, которые только готовятся (карточки «Скоро» на главной): маршрут есть, содержимого пока нет. */
const SOON = {
  simulator: {
    name: "Симулятор инвестиций",
    lead: "Тренировка на исторических данных: что было бы, если вложить в прошлом.",
    will: ["выбор суммы, срока и стратегии, в том числе с пополнениями", "сравнение результата с индексами и вкладом", "учебные подсказки по итогам запуска"],
  },
};

export function init() {}
export const STATIC = true;   // заглушки не ждут загрузки расчётного движка

export function onShow(route) {
  const box = $("#stub-body");
  const kind = route.params.kind;
  if (SOON[kind]) {
    const p = SOON[kind];
    $("#stub-title").textContent = "Раздел готовится";
    put(box, h("div", { class: "card prose" },
      h("p", {}, h("span", { class: "badge" }, "Скоро")),
      h("h3", { class: "section-title" }, p.name),
      h("p", { class: "lead" }, p.lead),
      h("h3", { class: "section-title" }, "Что будет в разделе"),
      h("ul", {}, p.will.map((t) => h("li", {}, t))),
      h("p", { class: "stub-actions" }, h("a", { class: "btn btn-primary", href: href("/") }, "На главную"), " ",
        h("a", { class: "btn", href: href("/tools") }, "Все инструменты"))));
    return;
  }
  $("#stub-title").textContent = "Страница не найдена";
  put(box, h("div", { class: "card prose" },
    h("p", {}, `Адреса «#/${kind}» нет. Возможно, ссылка устарела.`),
    h("p", {}, h("a", { href: href("/") }, "На главную"), " · ", h("a", { href: href("/tools") }, "Инструменты"))));
}

export function onGlobalChange() {}
export function rerender() {}
