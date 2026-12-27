// Каталог инструментов (docs/STRUCTURE.md, п. 3): готовые — ссылки, остальные — «скоро».

import { $, h } from "./dom.js";
import { href, symbolHref } from "./router.js";

const BT = "/tools/backtest";
const FR = "/tools/frontier";
const MT = "/tools/metrics";
const SYM = "symbol"; // есть на странице бумаги

/** [название, ссылка | SYM | null (ещё нет)] */
const GROUPS = [
  { title: "Анализ эффективности", items: [
    ["Анализ портфеля (полный отчёт)", null],
    ["Симулятор трейдинга: сделки на истории", "/simulator"],
    ["Портфель на истории: кризисы, момент входа, поведение", "/simulator/portfolio"],
    ["Динамика портфеля (бэктест с пополнениями)", BT],
    ["Коэффициент Шарпа", MT], ["Коэффициент Мартина", SYM], ["Коэффициент Трейнора", MT],
    ["Коэффициент Сортино", MT], ["Коэффициент Омега", MT], ["Коэффициент Кальмара", MT],
    ["Коэффициент Саммерса (Омега относительно рынка)", MT], ["Альфа Дженсена", MT],
  ] },
  { title: "Риски", items: [
    ["Просадки", MT], ["CVaR", MT], ["Индекс язвы", SYM], ["VaR", MT],
    ["Волатильность close-to-close", MT], ["Волатильность Паркинсона", SYM], ["Волатильность Гармана–Класса", SYM],
    ["Волатильность Роджерса–Сатчелла", SYM], ["Волатильность Янга–Чжана", SYM], ["Бета", MT],
  ] },
  { title: "Оптимизация", items: [
    ["Среднее–дисперсия: граница, макс. Шарп, мин. дисперсия", FR],
    ["Защита от обвалов (мин. CVaR)", null], ["Сбалансированный рост", null],
    ["Максимизация роста (макс. геометрическая доходность)", null], ["Паритет риска", FR],
    ["HRP", null], ["HERC", null], ["Максимальная диверсификация", FR],
    ["Бэктест с переоптимизацией по скользящему окну (walk-forward)", null],
  ] },
  { title: "Диверсификация и сравнение", items: [
    ["Анализ диверсификации", null], ["Корреляции активов (матрица)", "/tools/correlations"],
    ["Сравнение бумаг", "/compare"], ["Сравнение 2–10 портфелей", BT],
  ] },
];

/** Страница не зависит от модулей расчёта — показывается сразу, не дожидаясь их загрузки. */
export const STATIC = true;

let rendered = false;

export function init() {}

export function onShow() {
  if (rendered) return;
  rendered = true;
  $("#tools-groups").replaceChildren(...GROUPS.map((g) => h("section", { class: "card tool-group", "aria-label": g.title },
    h("h3", { class: "card-title" }, g.title),
    h("ul", { class: "tool-list" }, g.items.map(([name, to]) => {
      if (to === SYM) {
        return h("li", {}, h("a", { href: symbolHref("SBER") }, name),
          h("span", { class: "badge badge-ok" }, "на странице бумаги"));
      }
      if (to) return h("li", {}, h("a", { href: href(to) }, name), h("span", { class: "badge badge-ok" }, "готово"));
      return h("li", { class: "soon" }, h("span", {}, name), h("span", { class: "badge" }, "скоро"));
    })))));
}

export function onGlobalChange() {}
export function rerender() {}
