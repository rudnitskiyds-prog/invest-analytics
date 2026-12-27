// Страница «не найдено».

import { $, h, put } from "./dom.js";
import { href } from "./router.js";

export function init() {}
export const STATIC = true;   // страница не ждёт загрузки расчётного движка

export function onShow(route) {
  const box = $("#stub-body");
  const kind = route.params.kind;
  $("#stub-title").textContent = "Страница не найдена";
  put(box, h("div", { class: "card prose" },
    h("p", {}, `Адреса «#/${kind}» нет. Возможно, ссылка устарела.`),
    h("p", {}, h("a", { href: href("/") }, "На главную"), " · ", h("a", { href: href("/tools") }, "Инструменты"))));
}

export function onGlobalChange() {}
export function rerender() {}
