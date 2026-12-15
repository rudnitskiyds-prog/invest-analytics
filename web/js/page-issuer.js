// Страница эмитента #/issuer/<тикер>?vs=<тикер2,тикер3>&p=<период>&m=<показатель>: отчётность МСФО из ГИР БО (web/CONTRACT.md,
// «Эмитенты»). Показатели считает web/lib/issuers.js (issuerTable, currentMetrics); здесь только вывод:
// деньги в файле — млн руб., на экране — млрд ₽ с одним знаком.

import { barChart, destroyChart } from "./charts.js";
import { DATA_BASE } from "./config.js";
import { h, notice, put, tableWrap } from "./dom.js";
import { fmtDate, fmtNum, fmtPct } from "./format.js";
import { hint } from "./glossary.js";
import { assetBadge } from "./logo.js";
import { href, issuerHref, setQuery, symbolHref } from "./router.js";
import { colHint, skeleton } from "./page-screener.js";

/** [ключ, подпись, вид: bn — млн → млрд ₽ | x — кратное | pct — доля | yr — лет]. */
const ABS = [
  ["revenue", "Выручка", "bn"], ["ebitda", "EBITDA", "bn"], ["net_income_parent_continuing", "Чистая прибыль акционеров (продолж.)", "bn"],
  ["total_assets", "Активы", "bn"], ["equity_total", "Капитал", "bn"], ["debt", "Долг (без аренды)", "bn"],
  ["lease", "Аренда (обязательства)", "bn"], ["cash", "Денежные средства", "bn"], ["net_debt", "Чистый долг", "bn"], ["fcf", "Свободный денежный поток", "bn"],
];
const MULT = [
  ["market_cap", "Капитализация", "bn"], ["pe", "P/E", "x"], ["pb", "P/B", "x"], ["ps", "P/S", "x"], ["ev_ebitda", "EV/EBITDA", "x"],
  ["nd_ebitda", "Чистый долг / EBITDA", "x"], ["fcf_yield", "Доходность FCF", "pct"], ["payback_years", "Окупаемость, лет", "yr"],
];
const PROF = [
  ["roe", "ROE", "pct"], ["roa", "ROA", "pct"], ["roic", "ROIC", "pct"], ["ebitda_margin", "Рентабельность по EBITDA", "pct"],
  ["operating_margin", "Операционная рентабельность", "pct"], ["net_margin", "Чистая рентабельность", "pct"],
  ["debt_equity", "Долг / капитал", "x"], ["payout", "Доля прибыли на дивиденды", "pct"],
];
const GROUPS = [["Отчётность, млрд ₽", ABS], ["Мультипликаторы", MULT], ["Рентабельность и нагрузка", PROF]];
const ALL = new Map([...ABS, ...MULT, ...PROF].map((r) => [r[0], r]));
const CHART_KEYS = ["revenue", "ebitda", "net_income_parent_continuing", "fcf", "net_debt", "roe", "ebitda_margin", "net_margin", "pe", "ev_ebitda"];

const fmtV = (kind, v) => {
  if (!Number.isFinite(v)) return "—";
  if (kind === "bn") return fmtNum(v / 1000, 1);
  if (kind === "pct") return fmtPct(v, 1);
  return fmtNum(v, 1);
};
/** Значение показателя строки issuerTable: расчётные — из metrics, отчётные — из values. */
const pick = (row, key) => row.metrics?.[key] ?? row.values?.[key] ?? null;

let lib = null;    // Promise<{mod, data}>
let route = null;
let gen = 0;
let root = null;

function load() {
  lib ||= import("../lib/issuers.js").then(async (mod) => ({ mod, data: await mod.loadIssuers({ base: DATA_BASE }) }));
  lib.catch(() => { lib = null; });   // ошибку можно повторить при следующем заходе
  return lib;
}

// ссылка только на ГИР БО: адрес из файла данных не доверяем вслепую
const girUrl = (x) => (String(x && x.url || "").startsWith("https://bo.nalog.gov.ru/") ? x.url : "https://bo.nalog.gov.ru/");

// источник отчётности: ГИР БО (МСФО) | Банк России (РСБУ, формы 101/102) | сайт эмитента (МСФО); ссылка — только https
function reportSource(x) {
  const url = /^https?:\/\//.test(String(x && x.url || "")) ? x.url : null;
  if (x && x.basis) return { label: "Банк России", basis: x.basis, url: url && url.startsWith("https://www.cbr.ru/") ? url : "https://www.cbr.ru/" };
  if (x && x.source) return { label: "сайт эмитента", basis: "консолидированная отчётность МСФО", url };
  return { label: "ГИР БО ФНС", basis: "консолидированная отчётность МСФО", url: girUrl(x) };
}

export function init() {}
export function onShow(r) {
  route = { ticker: r.params.ticker, query: r.query };
  render();
}
export function onHide() {
  gen++;
  root?.querySelectorAll("canvas").forEach(destroyChart);
}
export function onGlobalChange() {}
export function rerender() {
  if (route) render();
}
// данные — из public/data, engine не нужен
export const STATIC = true;

const crumb = (text) => {
  const el = document.querySelector("#panel-issuer .crumbs [aria-current]");
  if (el) el.textContent = text;
};

async function render() {
  const my = ++gen;
  root = document.getElementById("issuer-root");
  const head = h("div", { class: "panel-head" }, h("h2", { id: "iss-title" }, route.ticker));
  put(root, head, skeleton());
  let mod;
  let data;
  try {
    ({ mod, data } = await load());
  } catch (e) {
    if (my !== gen) return;
    console.warn(e);
    put(root, head, notice("error", "Отчётность эмитентов пока недоступна: файл собирается ночью из ГИР БО ФНС. Загляните позже."));
    return;
  }
  if (my !== gen) return;
  const list = data?.issuers || [];
  const iss = mod.findIssuer(list, route.ticker);
  if (!iss) {
    crumb("Эмитент");
    put(root, head, notice("info", list.length
      ? `Эмитента с тикером ${route.ticker} нет в базе отчётности. Банки пока не покрыты: их отчётность (формы ЦБ) появится на следующем этапе.`
      : "Отчётности эмитентов пока нет: она собирается ночью из ГИР БО ФНС."),
    h("p", {}, h("a", { href: href("/screener/issuers") }, "Все эмитенты →")));
    return;
  }
  const vss = [];
  for (const t of String(route.query.get("vs") || "").split(",").filter(Boolean)) {
    const x = mod.findIssuer(list, t);
    if (x && x.inn !== iss.inn && !vss.some((v) => v.inn === x.inn) && vss.length < MAX_VS) vss.push(x);
  }
  crumb(iss.name);
  document.title = `${iss.name} — FinServ`;

  put(root,
    header(iss),
    data.updated ? sourceNote(iss, data) : null,
    vsPicker(list, iss, vss),
    multiples(mod, iss, vss),
    charts(mod, iss, vss),
    periodTable(mod, iss));
}

function header(iss) {
  const tickers = iss.tickers?.length ? iss.tickers : [iss.ticker];
  return h("div", { class: "panel-head sym-head" },
    assetBadge(iss.ticker, 48, "share"),
    h("div", {},
      h("h2", { id: "iss-title" }, iss.name),
      h("p", { class: "lead iss-meta" },
        tickers.flatMap((t, i) => [i ? ", " : "", h("a", { href: symbolHref(t) }, t)]),
        iss.inn ? ` · ИНН ${iss.inn}` : "",
        reportSource(iss).url ? [" · ", h("a", { href: reportSource(iss).url, target: "_blank", rel: "noopener" },
          `Отчётность: ${reportSource(iss).label} ↗`)] : null)));
}

function sourceNote(iss, data) {
  const s = reportSource(iss);
  const rsbu = (iss.periods || []).filter((p) => String(p.report_id).startsWith("cbr:")).map((p) => p.period);
  if (!iss.basis && rsbu.length) s.basis += `; периоды ${rsbu.join(", ")} — РСБУ (формы 101 и 102 Банка России), отчётности МСФО за них нет`;
  return h("p", { class: "scr-meta muted" }, `Отчётность на ${fmtDate(data.updated)} · источник: `,
    s.url ? h("a", { href: s.url, target: "_blank", rel: "noopener" }, s.label) : s.label,
    `, ${s.basis}; расчёт FinServ`);
}

const MAX_VS = 5;
const vsParam = (arr) => (arr.length ? arr.map((x) => x.ticker).join(",") : null);

/** Эмитенты для сравнения (до MAX_VS): поле с подсказками добавляет, крестик на метке убирает. */
function vsPicker(list, iss, vss) {
  const id = "iss-vs-list";
  const others = list.filter((x) => x.inn !== iss.inn && !vss.some((v) => v.inn === x.inn));
  const status = h("span", { class: "hint", id: "iss-vs-hint", role: "status" },
    vss.length ? "" : "Выберите эмитентов: их показатели появятся рядом на графике и в таблице мультипликаторов.");
  const input = h("input", {
    type: "search", list: id, autocomplete: "off", placeholder: vss.length >= MAX_VS ? `Не больше ${MAX_VS}` : "Тикер или название",
    disabled: vss.length >= MAX_VS, "aria-describedby": "iss-vs-hint",
    onchange: (e) => {
      const v = e.target.value.trim();
      if (!v) return;
      const t = v.split(" — ")[0].trim().toUpperCase();
      const hit = others.find((x) => x.ticker.toUpperCase() === t || x.name.toLowerCase() === v.toLowerCase()
        || x.tickers?.some((y) => y.toUpperCase() === t));
      if (!hit) { status.textContent = "Такого эмитента нет в списке — выберите из подсказок."; return; }
      const next = vsParam([...vss, hit]);
      setQuery({ vs: next });
      route.query.set("vs", next);
      render();
    },
  });
  const chips = vss.map((x) => h("a", {
    class: "btn btn-sm", href: issuerHref(iss.ticker) + (vss.length > 1 ? `?vs=${vsParam(vss.filter((y) => y !== x))}` : ""),
    title: `Убрать ${x.ticker} из сравнения`,
  }, `${x.ticker} ✕`));
  return h("form", { class: "scr-controls card iss-vs", onsubmit: (e) => e.preventDefault() },
    h("div", { class: "scr-fields" },
      h("label", { class: "field scr-search" }, h("span", {}, "Сравнить с эмитентами"), input),
      chips.length ? h("div", { class: "iss-vs-reset" }, chips) : null),
    status,
    h("datalist", { id }, others.map((x) => h("option", { value: `${x.ticker} — ${x.name}` }))));
}

/** Мультипликаторы за выбранный период (год или LTM, цена на конец периода); эмитенты для сравнения — на тот же период. */
function multiples(mod, iss, vss) {
  const who = [iss, ...vss];
  const rowsOf = (x) => new Map(mod.issuerTable(x).filter((r) => r.annual && r.status === "ok").map((r) => [r.key, r]));
  const per = who.map(rowsOf);
  const sec = h("section", { class: "card", "aria-labelledby": "iss-cur-t" },
    h("h3", { class: "card-title", id: "iss-cur-t" }, "Мультипликаторы"));
  const periods = [...per[0].values()].sort((a, b) => String(b.end).localeCompare(String(a.end)));   // от свежего к старому
  if (!periods.length) {
    sec.append(h("p", { class: "muted no-data" }, "Нет проверенного годового отчёта — мультипликаторы не считаются."));
    return sec;
  }
  const common = (p) => per.every((m) => m.has(p.key));
  const want = route.query.get("p");
  const key = (periods.find((p) => p.key === want) || periods.find(common) || periods[0]).key;
  const sel = h("select", {
    "aria-label": "Период мультипликаторов",
    onchange: (e) => { setQuery({ p: e.target.value }); route.query.set("p", e.target.value); render(); },
  }, periods.map((p) => h("option", { value: p.key, selected: p.key === key },
    p.label + (vss.length && !common(p) ? ` (есть не у всех)` : ""))));
  const cols = who.map((x, i) => ({ x, r: per[i].get(key) }));
  const rows = [...MULT, ...PROF.slice(0, 3)].filter(([k]) => cols.some((c) => c.r && pick(c.r, k) != null));
  sec.append(h("div", { class: "chart-head" }, h("label", { class: "iss-metric" }, h("span", { class: "muted" }, "Период"), sel)),
    h("p", { class: "card-sub" }, "Цена акции — закрытие на Мосбирже на конец периода",
      cols.some((c) => !c.r) ? `. Нет отчёта за этот период: ${cols.filter((c) => !c.r).map((c) => c.x.ticker).join(", ")}` : ""));
  sec.append(tableWrap(h("table", { class: "scr-table iss-cur" },
    h("caption", { class: "sr-only" }, "Мультипликаторы за выбранный период"),
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Показатель"), cols.map((c) => h("th", { scope: "col", class: "num" }, c.x.ticker)))),
    h("tbody", {}, rows.map(([k, label, kind]) => h("tr", {},
      h("th", { scope: "row" }, kind === "bn" ? `${label}, млрд ₽` : label, colHint(k)),
      cols.map((c) => h("td", { class: "num" }, fmtV(kind, c.r ? pick(c.r, k) : null)))))))));
  return sec;
}

/** График динамики по выбранному показателю: годы и LTM (проверенные периоды); второй эмитент — рядом. */
function charts(mod, iss, vss) {
  const sec = h("section", { class: "card", "aria-labelledby": "iss-ch-t" },
    h("h3", { class: "card-title", id: "iss-ch-t" }, "Динамика", hint("ltm")));
  const who = [iss, ...vss].map((x) => ({
    x,
    rows: mod.issuerTable(x).filter((r) => r.annual && r.status === "ok"),
    end: new Map(mod.issuerPeriods(x).map((p) => [p.key, p.end])),
  }));
  const keys0 = CHART_KEYS.filter((k) => who.some((w) => w.rows.some((r) => pick(r, k) != null)));   // показателей, которых нет в отчётности, в списке нет
  const dflt = keys0[0] || CHART_KEYS[0];
  const key = keys0.includes(route.query.get("m")) ? route.query.get("m") : dflt;
  const sel = h("select", {
    "aria-label": "Показатель на графике",
    onchange: (e) => {
      route.query.set("m", e.target.value);
      setQuery({ m: e.target.value === dflt ? null : e.target.value });
      draw(e.target.value);
    },
  }, (keys0.length ? keys0 : CHART_KEYS).map((k) => h("option", { value: k, selected: k === key }, ALL.get(k)[1])));
  const canvas = h("canvas", { role: "img", "aria-label": "Динамика показателя эмитента по годам" });
  const sub = h("p", { class: "card-sub" });
  sec.append(h("div", { class: "chart-head" }, h("label", { class: "iss-metric" }, h("span", { class: "muted" }, "Показатель"), sel)),
    sub, h("div", { class: "chart-box short" }, canvas));
  const draw = (k) => {
    const [, label, kind] = ALL.get(k);
    const keys = new Map();   // key → {label, end}
    for (const w of who) for (const r of w.rows) if (pick(r, k) != null) keys.set(r.key, { label: r.key.endsWith("-LTM") ? `LTM ${String(w.end.get(r.key) || "").slice(5, 7)}.${String(w.end.get(r.key) || "").slice(2, 4)}` : r.label, end: w.end.get(r.key) || "" });
    const order = [...keys].sort((a, b) => a[1].end.localeCompare(b[1].end));
    if (!order.length) {
      destroyChart(canvas);
      canvas.parentElement.hidden = true;
      sub.textContent = `Нет проверенных годовых данных для показателя «${label}».`;
      return;
    }
    canvas.parentElement.hidden = false;
    sub.textContent = `${label}${kind === "bn" ? ", млрд ₽" : ""}: годы и последние 12 месяцев (LTM). Периоды на проверке не показаны.`;
    const scale = (v) => (v == null ? null : kind === "bn" ? v / 1000 : v);
    const series = who.map((w) => {
      const m = new Map(w.rows.map((r) => [r.key, pick(r, k)]));
      return { name: w.x.ticker, values: order.map(([kk]) => scale(m.get(kk) ?? null)) };
    });
    try {
      barChart(canvas, {
        labels: order.map(([, v]) => v.label), series: vss.length ? series : null, name: series[0].name, values: series[0].values,
        yTitle: kind === "bn" ? "млрд ₽" : kind === "pct" ? "%" : label, yFormat: kind === "pct" ? "pct" : "num",
      });
    } catch (e) {
      console.warn(e);   // библиотека графиков не загрузилась — таблица ниже остаётся
    }
  };
  requestAnimationFrame(() => draw(key));   // график берёт размеры контейнера: рисуем, когда блок в документе
  return sec;
}

/** Таблица «показатель × период»; периоды на проверке — приглушены, причины — в подсказке. */
const VIEWS = [
  ["year", "Годы", (k) => /^\d{4}$/.test(k)],
  ["h1", "1 полугодие", (k) => /^\d{4}-H1$/.test(k)],
  ["ltm", "12 месяцев (LTM)", (k) => k.endsWith("-LTM")],
  ["other", "Прочие периоды", (k) => /^\d{4}-(Q\d|9M)$/.test(k)],
];

function periodTable(mod, iss) {
  const all = mod.issuerTable(iss);
  const sec = h("section", { class: "card", "aria-labelledby": "iss-tbl-t" },
    h("h3", { class: "card-title", id: "iss-tbl-t" }, "Отчётность по периодам"));
  if (!all.length) {
    sec.append(h("p", { class: "muted no-data" }, "Отчётов эмитента в базе пока нет."));
    return sec;
  }
  const issues = new Map((iss.periods || []).map((p) => [p.period, p.issues || []]));
  const review = (r) => r.status === "review";
  const why = (r) => `На проверке: ${(issues.get(r.key) || []).join("; ") || "отчёт не прошёл автоматические проверки"}. В расчёты не входит.`;
  const groups = GROUPS.map(([title, list]) => [title, list.filter(([k]) => all.some((r) => pick(r, k) != null))])
    .filter(([, list]) => list.length);   // показателя нет ни в одном отчёте эмитента (у банков нет выручки и EBITDA) — строку не показываем
  const views = VIEWS.filter(([, , f]) => all.some((r) => f(r.key)));
  let cur = views[0][0];
  const seg = h("div", { class: "seg", role: "group", "aria-label": "Вид периодов", style: { margin: "12px 0 20px" } });
  const box = h("div", {});
  const draw = () => {
    const f = VIEWS.find((v) => v[0] === cur)[2];
    const rows = all.filter((r) => f(r.key));
    [...seg.children].forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute("data-v") === cur)));
    put(box, tableWrap(h("table", { class: "scr-table iss-tbl" },
      h("caption", { class: "sr-only" }, `${iss.name}: показатели по периодам`),
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Показатель"),
        rows.map((r) => h("th", { scope: "col", class: `num${review(r) ? " iss-review" : ""}`, title: review(r) ? why(r) : null },
          r.label, review(r) ? h("span", { class: "iss-flag" }, h("span", { "aria-hidden": "true" }, " ⚠"), h("span", { class: "sr-only" }, ` (${why(r)})`)) : null)))),
      groups.map(([title, list]) => h("tbody", {},
        h("tr", { class: "iss-group" }, h("th", { scope: "rowgroup", colspan: rows.length + 1 }, title)),
        list.map(([k, label, kind]) => h("tr", {},
          h("th", { scope: "row" }, label, colHint(k)),
          rows.map((r) => h("td", { class: `num${review(r) ? " iss-review" : ""}` }, fmtV(kind, pick(r, k)))))))))),
      rows.some(review) ? h("p", { class: "hint" }, "⚠ — отчёт на проверке: не сошёлся баланс, прибыль на акцию или другая автоматическая проверка. Наведите на заголовок периода, чтобы увидеть причину.") : null);
  };
  views.forEach(([k, label]) => seg.append(h("button", { type: "button", class: "seg-btn", "data-v": k, onclick: () => { cur = k; draw(); } }, label)));
  sec.append(seg, box);
  draw();
  return sec;
}
