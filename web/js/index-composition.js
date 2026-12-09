// Состав индекса и вклад бумаг на странице #/symbol/<код>. Данные статические (web/lib/index-composition.js),
// поэтому блок работает и без живого ISS, и в демо-режиме. Расчётов нет — только выбор, сортировка и вывод.
import { palette } from "./charts.js";
import { DATA_BASE } from "./config.js";
import { INDICATORS } from "../lib/data.js";
import { h, notice, put, tableWrap } from "./dom.js";
import { fmtDate, fmtNum, fmtPct } from "./format.js";
import { hint } from "./glossary.js";
import { assetBadge } from "./logo.js";
import { symbolHref } from "./router.js";

export const HAS_COMPOSITION = new Set(["MCFTR", "IMOEX", "MEBCTR", "MOEXBC", "MOEXEU", "MEEUTR", "MOEXOG", "MOEXMM", "MOEXFN", "MOEXCN", "MOEXCH", "MOEXIT", "MOEXRE", "MOEXTN", "RGBITR", "RUGBITR1Y", "RUGBITR5+", "RUGBITR10Y", "CORP_CHAIN", "RUCBTRNS"]);

const NO_BASKET = {
  IRDIVTR: "Биржа не публикует состав дивидендного индекса в открытых данных, поэтому показать его мы не можем.",
  GOLD_CBR: "Это учётная цена золота Банка России, а не корзина бумаг, поэтому состава нет.",
  GLDRUB_TOM: "Это биржевая цена золота, а не корзина бумаг, поэтому состава нет.",
  RUONIA: "Это ставка однодневных рублёвых кредитов между банками, а не корзина бумаг, поэтому состава нет.",
};

const PERIODS = [["1D", "1 день"], ["1W", "1 неделя"], ["1M", "1 месяц"], ["3M", "3 месяца"], ["6M", "6 месяцев"], ["YTD", "С начала года"], ["1Y", "1 год"]];
const BOND_LIMIT = 20;

// выбор пользователя переживает перерисовку страницы (смена бенчмарка и т. п.)
let period = "1M";
let sort = { key: "weight", dir: -1 };

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const cls = (v) => (isNum(v) && v !== 0 ? (v > 0 ? "pos" : "neg") : null);
const signedPct = (v, d = 1) => (isNum(v) ? `${v > 0 ? "+" : ""}${fmtPct(v, d)}` : "—");
const pp = (v) => (isNum(v) ? `${v > 0 ? "+" : ""}${fmtNum(v * 100, 2)} п.п.` : "—");
const coef = (v) => fmtNum(v, 3);
const ff = (v) => fmtPct(v, 0);

/** Секция для страницы кода или null (акции, фонды и прочие индексы). */
export function compositionBlock(key) {
  if (!HAS_COMPOSITION.has(key) && !NO_BASKET[key]) return null;
  const body = h("div", { class: "blk-body" });
  const sec = h("section", { class: "card sym-block ic", id: "sym-composition", "aria-labelledby": "sym-composition-t" },
    h("h3", { class: "card-title", id: "sym-composition-t" }, INDICATORS.has(key) ? "Состав" : "Состав индекса"), body);
  if (NO_BASKET[key]) {
    put(body, h("p", { class: "muted no-data" }, NO_BASKET[key]));
    return sec;
  }
  put(body, h("p", { class: "muted", role: "status" }, "Загружаем состав…"));
  import("../lib/index-composition.js")
    .then((lib) => lib.loadIndexComposition(key, { base: DATA_BASE }))
    .then((res) => {
      if (res?.data?.members?.length) renderComposition(body, key, res);
      else put(body, h("p", { class: "muted no-data" }, "Состав этого индекса пока не загружен. Он обновляется вместе с остальными данными сайта."));
    })
    .catch((e) => {
      console.warn(e);
      put(body, notice("warn", "Не удалось загрузить состав индекса. Обновите страницу позже."));
    });
  return sec;
}

export function renderComposition(body, key, { code, alias, data, source }) {
  const bond = data.kind === "bond";
  const periods = data.periods || {};
  const available = PERIODS.filter(([k]) => periods[k]);
  if (available.length && !periods[period]) period = periods["1M"] ? "1M" : available[0][0];

  const movers = h("div", { class: "ic-movers" });
  const table = h("div", {});
  let all = false;

  // ---- таблица
  const draw = () => {
    const p = periods[period];
    const byId = new Map((p?.rows || []).map((r) => [r.secid, r]));
    const now = new Set(data.members.map((m) => m.secid));
    const rows = [
      ...data.members.map((m) => ({ ...m, ret: byId.get(m.secid)?.ret, contrib: byId.get(m.secid)?.contrib })),
      ...(p?.rows || []).filter((r) => !r.in_index_now && !now.has(r.secid)).map((r) => ({ ...r, gone: true })),
    ];
    const cols = [
      ["secid", bond ? "Облигация" : "Тикер"], !bond && ["name", "Название"], ["weight", "Вес", "idx_weight"],
      !bond && ["ff", "Free-float", "idx_ff"], !bond && ["w", "Огранич. коэф.", "idx_cap"],
      p && ["ret", bond ? "Изменение чистой цены" : "Изменение цены"], p && !bond && ["contrib", "Вклад", "idx_contrib"],
    ].filter(Boolean);
    if (!cols.some(([k]) => k === sort.key)) sort = { key: "weight", dir: -1 };
    const { key: k, dir } = sort;
    const text = k === "secid" || k === "name";
    rows.sort((a, b) => {
      if (text) return dir * String(a[k] || "").localeCompare(String(b[k] || ""), "ru");
      if (!isNum(a[k]) || !isNum(b[k])) return isNum(b[k]) - isNum(a[k]); // без значения — в конце
      return dir * (a[k] - b[k]);
    });
    // ponytail: сворачиваем только таблицу без периодов (корп. облигации), чтобы выбывшие бумаги не прятались
    const cut = !available.length && !all && rows.length > BOND_LIMIT;
    const cell = {
      secid: (r) => h("th", { scope: "row" }, h("a", { href: symbolHref(r.secid), class: "ic-sec" }, assetBadge(r.secid, 24, bond ? "bond" : "share"), bond ? r.name || r.secid : r.secid), bond && r.gone ? h("span", { class: "badge badge-sand" }, "выбыла из индекса") : null),
      name: (r) => h("td", { class: "ic-name" }, h("div", {}, r.name || "—", r.gone ? h("span", { class: "badge badge-sand" }, "выбыла из индекса") : null)),
      weight: (r) => h("td", { class: "num" }, fmtPct(r.weight, 2)),
      ff: (r) => h("td", { class: "num" }, ff(r.ff)),
      w: (r) => h("td", { class: "num" }, coef(r.w)),
      ret: (r) => h("td", { class: "num" }, h("span", { class: cls(r.ret) }, signedPct(r.ret))),
      contrib: (r) => h("td", { class: "num" }, h("span", { class: cls(r.contrib) }, pp(r.contrib))),
    };
    const head = ([col, label, term]) => {
      const on = sort.key === col;
      return h("th", { scope: "col", class: col === "secid" || col === "name" ? null : "num", "aria-sort": on ? (sort.dir > 0 ? "ascending" : "descending") : null },
        h("button", {
          type: "button", class: "ic-sort", "data-col": col,
          onclick: () => {
            sort = { key: col, dir: on ? -sort.dir : col === "secid" || col === "name" ? 1 : -1 };
            draw();
            table.querySelector(`[data-col="${col}"]`)?.focus();
          },
        }, label, h("span", { "aria-hidden": "true" }, on ? (sort.dir > 0 ? " ↑" : " ↓") : "")),
        hint(term));
    };
    put(table,
      tableWrap(h("table", { class: "ic-table" },
        h("caption", { class: "sr-only" }, `Состав индекса ${code}`),
        h("thead", {}, h("tr", {}, cols.map(head))),
        h("tbody", {}, (cut ? rows.slice(0, BOND_LIMIT) : rows).map((r) => h("tr", {}, cols.map(([c]) => cell[c](r))))))),
      cut ? h("button", { type: "button", class: "btn ic-all", onclick: () => { all = true; draw(); } }, `Показать все (${fmtNum(rows.length)})`) : null);
  };

  // ---- что двигало индекс
  const drawMovers = () => {
    const p = periods[period];
    const field = bond ? "ret" : "contrib";
    const fmt = bond ? (v) => signedPct(v, 2) : pp;
    let rows = p.rows.filter((r) => isNum(r[field]) && r[field] !== 0).sort((a, b) => b[field] - a[field]);
    // облигация, пробывшая в индексе меньше половины периода, не «двигала» его — в лидеры не берём
    const full = Math.max(0, ...(p.rows || []).map((r) => r.days || 0));
    if (bond) rows = rows.filter((r) => r.days >= full / 2);
    const up = rows.filter((r) => r[field] > 0).slice(0, 5);
    const down = rows.filter((r) => r[field] < 0).reverse().slice(0, 5);
    const max = Math.max(0, ...[...up, ...down].map((r) => Math.abs(r[field])));
    const list = (title, items, kind, color) => h("div", { class: `ic-side ic-${kind}`, style: `--c: ${color}` },
      h("h5", { class: "ic-side-title" }, title),
      items.length ? h("ul", {}, items.map((r) => h("li", {},
        h("a", { href: symbolHref(r.secid), title: r.secid }, bond ? r.name || r.secid : r.secid),
        h("span", { class: "ic-bar", "aria-hidden": "true" }, h("i", { style: { width: `${(Math.abs(r[field]) / max) * 100}%` } })),
        h("b", {}, fmt(r[field]))))) : h("p", { class: "muted" }, "Нет."));
    put(movers,
      h("p", { class: "ic-total" }, `Индекс ${code} за период: `, h("b", { class: cls(p.index_ret) }, signedPct(p.index_ret, 2)),
        h("span", { class: "muted" }, ` ${fmtDate(p.from)} — ${fmtDate(p.to)}`)),
      h("p", { class: "hint" }, bond
        ? "Лидеры по изменению чистой цены (без накопленного купона). Вклад в индекс по облигациям не считается."
        : "Вклад — на сколько процентных пунктов бумага изменила индекс."),
      h("div", { class: "ic-sides" }, list("▲ Рост", up, "up", palette()[3]), list("▼ Падение", down, "down", palette()[2])),
      !bond && isNum(p.other) && Math.abs(p.other) >= 0.00005 ? h("p", { class: "ic-other" }, "Прочее: ", h("b", {}, pp(p.other))) : null);
  };

  const buttons = available.map(([k, label]) => h("button", {
    type: "button", class: "seg-btn", "data-v": k, "aria-pressed": String(k === period),
    onclick: () => {
      period = k;
      buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute("data-v") === k)));
      drawMovers();
      draw();
    },
  }, label));

  // ---- ребалансировки
  const names = (items) => items.flatMap((x, i) => [i ? ", " : "", h("a", { href: symbolHref(x.secid), title: x.secid }, bond ? x.name || x.secid : x.secid),
    isNum(x.weight) ? ` (вес ${fmtPct(x.weight, 2)})` : ""]);
  const factor = (f) => [
    f.ff_from !== f.ff_to ? `free-float ${ff(f.ff_from)} → ${ff(f.ff_to)}` : null,
    f.w_from !== f.w_to ? `коэффициент ${coef(f.w_from)} → ${coef(f.w_to)}` : null,
  ].filter(Boolean).join("; ");
  const changes = (data.changes || []).map((c, i) => h("details", { class: "ic-change", open: i < 2 },
    h("summary", {}, fmtDate(c.date), h("span", { class: "muted" },
      ` · вошли: ${c.added?.length || 0}, вышли: ${c.removed?.length || 0}${bond ? "" : `, изменены коэффициенты: ${c.factors?.length || 0}`}`)),
    c.added?.length ? h("p", {}, h("b", {}, "Вошли: "), names(c.added)) : null,
    c.removed?.length ? h("p", {}, h("b", {}, "Вышли: "), names(c.removed)) : null,
    c.factors?.length ? h("ul", { class: "facts-list" }, c.factors.map((f) => h("li", {},
      h("a", { href: symbolHref(f.secid), title: f.name || f.secid }, f.secid), `: ${factor(f)}`))) : null));

  const terms = [
    ["Вес", "доля бумаги в индексе; чем больше, тем сильнее её цена двигает индекс."],
    ...(bond ? [] : [
      ["Free-float", "доля акций в свободном обращении (не у государства и стратегических владельцев), только она участвует в весе."],
      ["Ограничивающий коэффициент", "число до 1, которым биржа уменьшает вес, чтобы одна компания не доминировала: для Индекса МосБиржи не более 15 % на эмитента и 55 % на пять крупнейших. Пересмотр — в третью пятницу марта, июня, сентября и декабря; между пересмотрами вес может выйти за предел из-за роста цены."],
      ["Формула веса", "цена × число акций × free-float × коэффициент / сумма таких произведений по всем бумагам."],
      ["Вклад", "на сколько процентных пунктов бумага изменила индекс; учитываются фактические веса на каждый день, поэтому ребалансировки внутри периода учтены."],
    ]),
  ];

  put(body,
    h("p", { class: "card-sub" }, `Состав на ${fmtDate(data.as_of)} · ${data.name || code}${source ? ` · источник: ${source}` : ""}`),
    alias ? h("p", { class: "notice notice-info" },
      `${key === "CORP_CHAIN" ? `${key} — склеенный ряд корпоративных облигаций` : `${key} — версия индекса с учётом выплат (полной доходности)`}: состав взят из индекса ${code}.`,
      bond ? "" : " Вклад бумаг посчитан по ценам, без дивидендов.") : null,
    available.length ? [
      h("h4", { class: "sub-title" }, "Что двигало индекс"),
      h("div", { class: "seg ic-periods", role: "group", "aria-label": "Период" }, buttons),
      movers,
    ] : null,
    h("h4", { class: "sub-title" }, `Бумаги в индексе: ${fmtNum(data.members.length)}`),
    h("dl", { class: "ic-terms" }, terms.map(([t, d]) => h("div", {}, h("dt", {}, t), h("dd", {}, d)))),
    table,
    h("h4", { class: "sub-title" }, "Ребалансировки"),
    changes.length ? changes : h("p", { class: "muted" }, "Изменений состава в наших данных нет."),
    h("p", { class: "source" }, "Источник: ", h("a", { href: `https://www.moex.com/ru/index/${encodeURIComponent(code)}`, rel: "noopener", target: "_blank" }, `индекс ${code} на сайте Московской биржи`)));

  if (available.length) drawMovers();
  draw();
}
