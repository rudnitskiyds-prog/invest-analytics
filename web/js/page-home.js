// Главная FinServ (web/CONTRACT.md, «Главная»): герой с окном-слайдшоу экранов шести разделов, лента котировок, факты,
// «От идеи до портфеля» (плитки-обложки — статичная разметка), ленты «Готовые стратегии» и «Индексы рынка», корреляции,
// сравнение двух бумаг, популярные бумаги.
// Расчётов нет: готовые поля файлов сборщика; корреляции и ряд просадок — функции web/lib/metrics.js.

import { corrTable } from "./charts.js";
import { DATA_BASE } from "./config.js";
import { createCycle } from "./cycle.js";
import { $, h, notice, put } from "./dom.js";
import { engine } from "./engine.js";
import { fmtNum, fmtPct, fmtRub } from "./format.js";
import { btGeom, JOURNEY, SCREENS, signedStr, V } from "./home-screens.js";
// В герое пока три готовых экрана: Блог, Скринеры, Бэктест (остальные — «на доработке»).
const HERO_SCREENS = ["kb", "sc", "bt"].map((k) => JOURNEY.find((s) => s.k === k));
// Слайдшоу героя: реальные скриншоты платформы (как в презентации), web/img/screens/*.jpg
const HERO_SHOTS = [
  { img: "bt-chart", name: "Бэктест: стоимость портфелей", u: "/tools/backtest" },
  { img: "frontier", name: "Граница эффективности Марковица", u: "/tools/frontier" },
  { img: "my-cmp", name: "Мой портфель: сравнение со стратегиями", u: "/my" },
  { img: "screener", name: "Скринер акций", u: "/screener/stocks" },
  { img: "bt-metrics", name: "Бэктест: показатели эффективности", u: "/tools/backtest" },
  { img: "my-pos", name: "Мой портфель: позиции", u: "/my" },
  { img: "blog", name: "Блог", u: "/blog" },
];
import { assetBadge, IDX_SLUG, loadLogos } from "./logo.js";
import { coverEl, loadBlog } from "./page-blog.js";
import { loadIndices, rowSummary } from "./page-indices.js";
import { miniChart } from "./minichart.js";
import { loadRows } from "../lib/indices-catalog.js";
import { go, href, symbolHref } from "./router.js";
import { loadSectorMonthly, loadShareDayChanges, SECTORS } from "../lib/sectors.js";
import { isDemo } from "./state.js";
import { attachSearch, classLabel, POPULAR } from "./search.js";

const PAIRS = [["SBER", "GAZP"], ["TMOS", "EQMX"], ["LKOH", "ROSN"], ["YDEX", "T"], ["GOLD", "LQDT"]];
const HERO_SLUG = "60-40";
const NS = "http://www.w3.org/2000/svg";

let inited = false;
let pfShown = false;
let statsShown = false;
let pricesShown = false;
let idxShown = false;
let blogShown = false;
let heroCycle = null;
let heroPanes = [];
const rails = {};   // id ленты → обновить состояние стрелок

const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

export function init() {
  if (inited) return;
  inited = true;
  attachSearch($("#home-search"), { onPick: (t) => go(`/symbol/${encodeURIComponent(t)}`) });
  // необязательные картинки (фото героя, обложки плиток): нет файла — убираем <img>, остаётся градиент
  const panel = $("#panel-home");
  panel.addEventListener("error", (e) => { if (e.target.matches?.("img[data-optional]")) e.target.remove(); }, true);
  for (const img of panel.querySelectorAll("img[data-optional][src]")) if (img.complete && !img.naturalWidth) img.remove();
  buildHero();
  $("#home-tape").addEventListener("click", (e) => e.currentTarget.classList.toggle("is-paused"));   // касание: пауза/продолжить
  for (const id of ["home-portfolios"]) rails[id] = setupRail(id);
  const tabs = [...panel.querySelectorAll(".show-tab")];
  for (const tab of tabs) tab.addEventListener("click", () => {
    for (const t of tabs) {
      t.setAttribute("aria-pressed", String(t === tab));
      $(`#${t.dataset.show}`).hidden = t !== tab;
    }
    for (const upd of Object.values(rails)) upd();   // у скрытой ленты ширина была нулевой
  });

  $("#home-popular").replaceChildren(...POPULAR.filter((p) => p.cls !== "index").map((p) => h("li", {},
    h("a", { class: "pop-card card", href: symbolHref(p.secid), title: `${p.secid} — ${p.name}` },
      h("span", { class: "pop-top" }, assetBadge(p.secid, 40, p.cls),
        h("span", { class: "chip-cls badge" }, classLabel(p.cls))),
      h("span", { class: "pop-key" }, p.secid),
      h("span", { class: "pop-name" }, p.name),
      h("span", { class: "pop-side", id: `pop-${p.secid}` },
        h("span", { class: "pop-price" }), h("small", { class: "muted" }))))));

  initCompare();
}

// ---------------------------------------------------------------- герой: окно продукта с автосменой экранов

const urlOf = (path) => `finserv${path}`;

function paneOf(k, soon = false) {
  const d = h("div", { role: "group" });
  d.innerHTML = SCREENS[k]() + (soon ? '<span class="soon-flag">Скоро · пример экрана</span>' : "");
  hydrate(d);
  return d;
}

/** Заглушки [data-logo] → круглые значки бумаг (logo.js: логотип, а если нет — монограмма). */
function hydrate(pane) {
  for (const el of pane.querySelectorAll("[data-logo]")) el.replaceWith(assetBadge(el.dataset.logo, Number(el.dataset.size) || 24, el.dataset.kind));
  for (const el of pane.querySelectorAll("[data-cover]")) {   // обложки блога (первые посты blog.json): тот же файл/спрайт, что в каталоге
    const post = V.blog[Number(el.dataset.cover)];
    if (post) el.replaceWith(coverEl(post, { cls: el.className }));
  }
}

/** Крупная цифра стоимости набирается от нуля; при reduced-motion — сразу итог. */
function countUp(pane) {
  const el = pane?.querySelector("[data-count]");
  if (!el || reducedMotion()) return;
  cancelAnimationFrame(el.raf);   // одна цепочка на элемент: повторный set() не запускает вторую
  const to = Number(el.dataset.count);
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / 1000);
    el.textContent = fmtRub(Math.round(to * (1 - (1 - k) ** 3)));
    if (k < 1) el.raf = requestAnimationFrame(step);
  };
  el.raf = requestAnimationFrame(step);
}

/** Ширина, в которой верстаются экраны слайдшоу; в окне героя они масштабируются под его ширину (текст не переносится и не режется). */
const DESIGN_W = 580;

function buildHero() {
  const root = $("#home-hero");
  const fit = $("#hero-fit");
  const stage = $("#hero-scr");
  const panes = HERO_SHOTS.map((s, i) => h("div", { class: "s shot", "aria-label": s.name },
    h("img", { src: `img/screens/${s.img}.jpg`, alt: s.name, decoding: "async", loading: "eager" })));
  fit.classList.add("shots");
  fit.replaceChildren(...panes);
  heroPanes = panes;
  const buttons = HERO_SHOTS.map((s, i) => h("button", { type: "button", class: "hs-b", "aria-current": "false", "aria-label": `${i + 1}. ${s.name}` }, h("i")));
  $("#hero-seg").replaceChildren(...buttons);
  const scale = () => {   // экраны верстаются в DESIGN_W × 322 px (размер и пропорции экрана — в CSS) и вписываются в окно по ширине
    const k = stage.clientWidth / DESIGN_W;
    if (k) fit.style.transform = `scale(${k.toFixed(4)})`;
  };
  new ResizeObserver(scale).observe(stage);
  scale();
  const meta = (i) => {
    $("#hero-url").textContent = urlOf(HERO_SHOTS[i].u);
  };
  heroCycle = createCycle({ root, buttons, panes, toggle: $("#hero-toggle"), onSet: meta });
}

/** Данные пришли (бэктест / скринер / блог): перерисовать экраны слайдшоу. */
function refreshScreens() {
  if (heroPanes[0]?.classList.contains("shot")) return;   // в герое — готовые скриншоты, перерисовывать нечего
  heroPanes.forEach((p, i) => {
    const soon = HERO_SCREENS[i].soon ? '<span class="soon-flag">Скоро · пример экрана</span>' : "";
    p.innerHTML = SCREENS[HERO_SCREENS[i].k]() + soon;
    hydrate(p);
  });
  countUp(heroPanes[heroCycle.index()]);
}

/** Первые три поста блога — на экран «Блог» слайдшоу героя (нет blog.json — запасной экран без фото). */
async function showBlog() {
  blogShown = true;
  const d = await loadBlog();
  const posts = (d?.posts || []).filter((p) => p?.cover && p.title).slice(0, 3);
  if (posts.length < 3) return;
  V.blog = posts;
  refreshScreens();
}

// ---------------------------------------------------------------- прокручиваемые ленты со стрелками

function setupRail(id) {
  const track = $(`#${id}`);
  const box = track.closest(".rail");
  // aria-disabled вместо disabled: кнопка не теряет фокус на краю ленты, клик в этом состоянии игнорируется
  const btn = (label, dir, text) => h("button", { type: "button", class: "rail-btn", "aria-label": label, "aria-disabled": "false",
    onclick: (e) => { if (e.currentTarget.getAttribute("aria-disabled") !== "true") move(dir); } }, text);
  const prev = btn("Прокрутить назад", -1, "←");
  const next = btn("Прокрутить вперёд", 1, "→");
  $(`[data-rail="${id}"]`).append(prev, next);
  const move = (dir) => track.scrollBy({ left: dir * Math.max(track.clientWidth * 0.8, 200), behavior: reducedMotion() ? "auto" : "smooth" });
  const upd = () => {
    const max = track.scrollWidth - track.clientWidth;
    const atStart = track.scrollLeft <= 1;
    const atEnd = track.scrollLeft >= max - 1;
    prev.setAttribute("aria-disabled", String(atStart));
    next.setAttribute("aria-disabled", String(atEnd));
    box.classList.toggle("can-left", !atStart);
    box.classList.toggle("can-right", !atEnd);
  };
  track.addEventListener("scroll", upd, { passive: true });
  window.addEventListener("resize", upd);
  upd();
  return upd;
}

// ---------------------------------------------------------------- лента котировок и «Индексы рынка» (indices.json)

const getJson = (name) => fetch(`${DATA_BASE}${name}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const MONTHS = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const LABELS = { key_rate: () => "Ключевая ставка ЦБ", inflation: (it) => {
  const m = /^(\d{4})-(\d{2})/.exec(it.as_of || "");
  return m ? `Инфляция, г/г (${MONTHS[Number(m[2]) - 1]} ${m[1]})` : "Инфляция, г/г";
} };

/** Показатели ленты — только public/data/macro.json (items[{id,label,value,unit,change,change_kind,stale}]):
 *  нет файла, нет значения или stale — позиция скрыта; нет ни одной — лента скрыта целиком. */
async function loadMacro() {
  return ((await getJson("macro"))?.items || []).filter((i) => Number.isFinite(i?.value) && !i.stale)
    .map((i) => ({ ...i, label: LABELS[i.id]?.(i) ?? i.label }));
}

const macroNum = (v) => fmtNum(v, Number.isInteger(v) || Math.abs(v) >= 10000 ? 0 : 2);
const macroDelta = (it) => (Number.isFinite(it.change) && it.change !== 0
  ? `${it.change > 0 ? "+" : "−"}${fmtNum(Math.abs(it.change), 2)}${it.change_kind === "pp" ? " п.п." : " %"}` : "");
const macroValue = (it) => `${macroNum(it.value)}\u00a0${it.unit || ""}`.trim();

function tapeItem(it) {
  const d = macroDelta(it);
  const kids = [h("span", { class: "hx-tape-name" }, it.label), " ", h("span", { class: "hx-tape-val" }, macroValue(it)),
    d ? h("span", { class: it.change > 0 ? "pos" : "neg" }, ` ${d}`) : null];
  return it.id === "imoex" ? h("a", { class: "hx-tape-item", href: symbolHref("IMOEX"), tabindex: "-1" }, ...kids)   // лента — дубль других блоков, в Tab-порядок не входит
    : h("span", { class: "hx-tape-item" }, ...kids);
}

let tapeItems = [];
/** Набор копий в одной «половине» ленты растёт, пока её ширина не станет ≥ окна: на широких экранах нет пустоты в конце цикла. */
function fillTape() {
  const track = $("#home-tape-track");
  if (!tapeItems.length || !$("#home-tape").offsetWidth) return;
  const build = (reps, dup) => h("div", { class: "hx-tape-set", "aria-hidden": dup ? "true" : null },
    Array.from({ length: reps }, () => tapeItems.map(tapeItem)).flat());
  track.replaceChildren(build(1, false), build(1, true));
  const w = track.firstChild.scrollWidth || 1;
  const reps = Math.max(1, Math.ceil(innerWidth / w));
  if (reps > 1) track.replaceChildren(build(reps, false), build(reps, true));
}

function showIndices() {
  idxShown = true;
  Promise.all([loadIndices(), loadMacro()]).then(([d, macro]) => {
    const items = d?.items || [];
    tapeItems = macro;
    if (macro.length) {
      $("#home-tape").hidden = false;
      fillTape();
      $("#home-tape-sr").replaceChildren(...macro.map((it) => h("li", {}, `${it.label}: ${macroValue(it)}${macroDelta(it) ? `, изменение ${macroDelta(it)}` : ""}`)));
    }
    if (items.length) $("#fact-idx").textContent = String(items.length);
  });
  const none = (ulId, text) => $(ulId).replaceChildren(h("li", { class: "muted hx-wait" }, text));
  if (isDemo()) {   // котировки индексов — только из ISS
    for (const id of ["#home-indices", "#home-indicators"]) none(id, "В демо-режиме котировки не загружаются.");
    return;
  }
  const fill = (ulId, keys, kind) => loadRows(keys, { base: DATA_BASE }).then((rows) => {
    if (!rows.length) return none(ulId, "Котировки сейчас недоступны.");
    const today = rows.map((r) => r.date).filter(Boolean).sort().at(-1);
    $(ulId).replaceChildren(...rows.map((row) => {
      const line = rowSummary(row, today, "a");
      line.href = href(`/screener/indices?k=${kind}`);
      return h("li", {}, line);
    }));
  }).catch((e) => { console.warn(e); none(ulId, "Котировки сейчас недоступны."); });
  fill("#home-indices", ["IMOEX", "RTSI", "MOEXBC", "RGBITR", "RUCBTRNS"], "index");
  fill("#home-indicators", ["RUSFAR", "RUONIA", "GOLD_CBR", "GLDRUB_TOM", "SLVRUB_TOM"], "indicator");
}

function initCompare() {
  const form = $("#home-compare");
  const a = $("#cmp-a");
  const b = $("#cmp-b");
  attachSearch(a, { onPick: () => b.focus() });
  attachSearch(b, { onPick: () => form.requestSubmit() });
  const status = $("#cmp-status");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const x = a.value.trim().toUpperCase();
    const y = b.value.trim().toUpperCase();
    if (!x || !y) {
      status.textContent = "Укажите обе бумаги.";
      (x ? b : a).focus();
      return;
    }
    if (x === y) {
      status.textContent = "Выберите две разные бумаги.";
      b.focus();
      return;
    }
    status.textContent = "";
    go("/compare", { s: [x, y].join(",") });
  });
  form.querySelector("button[type=submit]").disabled = false;
  loadLogos().then(() => $("#home-pairs").append(...PAIRS.map(([x, y]) => h("button", {
    type: "button", class: "pair",
    onclick: () => { a.value = x; b.value = y; form.requestSubmit(); },
  }, assetBadge(x, 20), assetBadge(y, 20), h("span", {}, `${x} и ${y}`)))));
}

const onResize = () => fillTape();

export function onShow() {
  init();
  window.addEventListener("resize", onResize);
  loadHeroPhoto();
  heroCycle.start();
  if (!pfShown) showPortfolios();
  if (!statsShown) showLeaders();
  if (!pricesShown) showPrices();
  if (!idxShown) showIndices();
  if (!blogShown) showBlog();
  for (const upd of Object.values(rails)) upd();
}

/** Фото героя качается только при первом показе главной (на других маршрутах разметка без src). */
function loadHeroPhoto() {
  const img = $("#home-hero img.hx-photo[data-src]");
  if (!img) return;
  img.sizes = img.dataset.sizes;
  img.srcset = img.dataset.srcset;
  img.fetchPriority = "high";
  img.src = img.dataset.src;
  for (const k of ["src", "srcset", "sizes"]) img.removeAttribute(`data-${k}`);
}

/** Ушли с главной: остановить таймеры автосмены. */
export function onHide() {
  window.removeEventListener("resize", onResize);
  heroCycle?.stop();
}

// ---------------------------------------------------------------- общие мелочи

const signed = (x, digits = 1) => (Number.isFinite(x)
  ? h("span", { class: x > 0 ? "pos" : x < 0 ? "neg" : null }, (x > 0 ? "+" : "") + fmtPct(x, digits))
  : h("span", { class: "muted" }, "—"));

/** Линия без заливки по значениям (только масштабирование для рисования). */
function sparkline(values, { w = 240, h: hh = 56, cls = "spark", tone = null } = {}) {
  const v = values.filter(Number.isFinite);
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${hh}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", cls + (tone ? ` spark-${tone}` : ""));
  svg.setAttribute("aria-hidden", "true");
  if (v.length < 2) return svg;
  const lo = Math.min(...v);
  const span = Math.max(...v) - lo || 1;
  const pts = v.map((y, i) => `${(i / (v.length - 1) * w).toFixed(1)},${(hh - 3 - (y - lo) / span * (hh - 6)).toFixed(1)}`);
  const line = document.createElementNS(NS, "path");
  line.setAttribute("d", `M${pts.join(" L")}`);
  line.setAttribute("class", "spark-line");
  line.setAttribute("vector-effect", "non-scaling-stroke");
  svg.append(line);
  return svg;
}
const vals = (series) => (series || []).map((p) => p[1]);

// класс актива портфеля → подпись и цвет (те же токены, что у индексов)
const CLASSES = [[/GOLD/, "Золото", "gold"], [/CORP|CBTR|CBITR/, "Корп. облигации", "corp"], [/GB/, "Гособлигации", "gov"], [/RUONIA|RUSFAR/, "Денежный рынок", "cash"], [/./, "Акции", "eq"]];
const ORDER = ["eq", "gov", "corp", "gold", "cash"];

/** Кольцо структуры и подписи долей по классам активов (целевые веса из portfolios.json). */
function structure(weights) {
  const parts = new Map();
  for (const [key, w] of Object.entries(weights || {})) {
    if (!(w > 0)) continue;
    const [, name, slug] = CLASSES.find(([re]) => re.test(key));
    parts.set(slug, { name, slug, w: w + (parts.get(slug)?.w || 0) });
  }
  const list = [...parts.values()].sort((a, b) => ORDER.indexOf(a.slug) - ORDER.indexOf(b.slug));
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 42 42");
  svg.setAttribute("class", "pf-donut");
  svg.setAttribute("aria-hidden", "true");
  let from = 25;   // старт с «12 часов»: длина окружности r=15.915 равна 100
  for (const p of list) {
    const c = document.createElementNS(NS, "circle");
    for (const [k, v] of Object.entries({ cx: 21, cy: 21, r: 15.915, "stroke-dasharray": `${p.w * 100} ${100 - p.w * 100}`, "stroke-dashoffset": from })) c.setAttribute(k, v);
    c.setAttribute("style", `stroke: var(--idx-${p.slug})`);
    svg.append(c);
    from -= p.w * 100;
  }
  return h("span", { class: "pf-struct" }, svg,
    h("span", { class: "pf-legend" }, list.map((p) => h("span", {}, h("i", { style: `background: var(--idx-${p.slug})` }), p.name, h("b", {}, fmtPct(p.w, 0))))));
}

/** График за 3 года: серый до конца прошлого года, дальше — цветом изменения с начала года. */
function ytdChart(series, ytd) {
  const all = series || [];
  const last = all.at(-1)?.[0] || "";
  const shown = all.filter(([d]) => d >= `${Number(last.slice(0, 4)) - 3}${last.slice(4)}`);
  const split = shown.findIndex(([d]) => d >= `${last.slice(0, 4)}-01-01`) - 1;
  return miniChart(vals(shown), { split, change: ytd, w: 240, h: 64 });
}

// Отраслевые индексы — в разделе «Индексы и индикаторы», не среди готовых портфелей.
const THEME = "Тематические";

// ---------------------------------------------------------------- популярные: облигации — статические данные, акции и фонды — изменение за день (ISS)

let statsP = null;
const loadStats = () => (statsP ||= (engine.symbol?.loadSymbolStats?.({ base: DATA_BASE }) ?? Promise.resolve(null)).catch(() => null));

const NODATA = () => h("span", { class: "nodata" }, "нет данных");
const withVal = (label, x) => [`${label} `, signed(x, 2)];

/** Облигация: цена (price_rub — чистая цена в ₽ от сборщика; нет её — price_pct, % номинала) и доходность из лёгкого bond_quotes.json; файла нет — null. */
async function bondRow(secid) {
  const b = (await getJson("bond_quotes"))?.items?.[secid];
  return Number.isFinite(b?.price_pct) && Number.isFinite(b?.yield) ? b : null;
}

async function showPrices() {
  if (typeof engine.symbol?.loadSymbolStats !== "function") return;   // lib ещё не загружен — повторим при следующем показе
  pricesShown = true;
  const bonds = await Promise.all(POPULAR.filter((p) => p.cls === "bond").map(async (p) => [p.secid, await bondRow(p.secid)]));
  const bond = Object.fromEntries(bonds);
  const dayChg = isDemo() ? {} : await loadShareDayChanges(POPULAR.filter((p) => p.cls !== "bond" && p.cls !== "index").map((p) => p.secid)).catch(() => ({}));
  for (const p of POPULAR) {
    const box = $(`#pop-${CSS.escape(p.secid)}`);
    if (!box) continue;   // индексы в блоке не показываются (полоса «Индексы рынка»)
    const [top, bot] = [box.querySelector(".pop-price"), box.querySelector("small")];
    if (p.cls === "bond") {
      const b = bond[p.secid];
      if (b) {
        top.replaceChildren(Number.isFinite(b.price_rub) ? `Цена ${fmtNum(b.price_rub, 2)}\u00a0₽` : `Цена ${fmtNum(b.price_pct, 2)}\u00a0% ном.`);
        bot.replaceChildren(`Доходность ${fmtPct(b.yield, 1)}`);
        continue;
      }
    } else {
      if (Number.isFinite(dayChg[p.secid])) {
        top.replaceChildren(...withVal("За день", dayChg[p.secid]));
        bot.replaceChildren(classLabel(p.cls));   // вторая строка — вид бумаги: высота плашек та же, что у облигации (две метрики)
        continue;
      }
    }
    top.replaceChildren(NODATA());   // нет данных: одинаковая высота плашки, без прочерка
    bot.replaceChildren();
  }
}

// ---------------------------------------------------------------- готовые стратегии (portfolios.json): вся лента + данные для экрана «Бэктест»

async function showPortfolios() {
  pfShown = true;
  const strip = $("#home-portfolios");
  put(strip, ...Array.from({ length: 4 }, () => h("div", { class: "pf-card card skeleton" }, h("span"), h("span"), h("span"))));
  let data;
  try {
    const r = await fetch(`${DATA_BASE}portfolios.json`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    data = await r.json();
  } catch {
    pfShown = false;
    put(strip, notice("warn", "Готовые портфели сейчас недоступны. Обновите страницу позже."));
    showCorr(null);   // корреляции — из ISS, файл портфелей им не обязателен
    rails["home-portfolios"]();
    return;
  }
  const items = Object.entries(data.items || {}).filter(([, it]) => it?.row && it.row.group !== THEME);
  put(strip, ...items.map(([slug, it]) => {
    const row = it.row;
    return h("a", { class: "pf-card card", href: href(`/portfolio/${encodeURIComponent(slug)}`), title: row.name || slug },
      h("span", { class: "pf-name" }, row.name || slug),
      structure(it.report?.weights),
      ytdChart(data.series?.[slug], row.ytd),
      h("span", { class: "pf-stats" }, h("span", {}, h("small", {}, "С начала года"), signed(row.ytd))));
  }));
  rails["home-portfolios"]();
  heroBacktest(data);
  showCorr(data);
}

/** Экран «Бэктест»: цифры и линия — из строки и отчёта портфеля 60/40 (или первого в файле). Не построен график — экран остаётся примером. */
function heroBacktest(data) {
  const slug = data.items?.[HERO_SLUG]?.row ? HERO_SLUG : Object.keys(data.items || {})[0];
  const it = data.items?.[slug];
  const row = it?.row;
  const series = vals(data.series?.[slug]);
  const M = engine.metrics;
  if (!row || series.length < 2 || typeof M?.drawdownSeries !== "function") return;
  const dates = data.series[slug].map((p) => p[0]);
  const top = it.report?.drawdowns?.top?.[0];   // просадка — из данных; форма кривой нормирована на свой минимум только для рисования
  const sharpe = it.report?.metrics?.MAX?.sharpe;   // row.sharpe — за 1 год, а CAGR и просадка — за весь период
  Object.assign(V, {
    name: row.name || slug,
    span: `${(dates[0] || "").slice(0, 4)}–${(dates[dates.length - 1] || "").slice(0, 4)}`,
    cagr: signedStr(row.cagr_all),
    dd: fmtPct(Number.isFinite(top?.depth) ? top.depth : row.max_drawdown, 1),
    sharpe: Number.isFinite(sharpe) ? fmtNum(sharpe, 2) : "—",
    vol: Number.isFinite(it.report?.metrics?.MAX?.volatility) ? fmtPct(it.report.metrics.MAX.volatility, 1) : V.vol,
    updated: String(data.updated || "").slice(0, 10).split("-").reverse().join("."),
    geom: btGeom(data.series[slug], data.series_benchmark?.[slug] || [], M.drawdownSeries({ dates, values: series }), top?.trough),
  });
  V.real.bt = true;
  refreshScreens();
}

// ---------------------------------------------------------------- корреляции отраслевых индексов (свечи ISS)

/** Месячные ряды отраслей: 10 ценовых индексов из свечей ISS; в демо или без ответа ISS — индексы полной доходности из portfolios.json (8 отраслей). */
async function sectorSeries(data) {
  if (!isDemo()) {
    try {
      const m = await loadSectorMonthly();
      if (Object.keys(m).length >= 3) return { monthly: m, keys: SECTORS.map(([k]) => k).filter((k) => m[k]), label: Object.fromEntries(SECTORS), live: true };
    } catch (e) { console.warn(e); }
  }
  const keys = Object.keys(data?.items || {}).filter((s) => data.items[s].row?.group === THEME && data.series?.[s]?.length > 3);
  return { monthly: Object.fromEntries(keys.map((s) => [s, { dates: data.series[s].map((p) => p[0]), values: vals(data.series[s]) }])),
    keys, label: Object.fromEntries(keys.map((s) => [s, data.items[s].row.name])), live: false };
}

async function showCorr(data) {
  const box = $("#home-corr");
  const M = engine.metrics;
  const empty = () => {
    put(box, h("p", { class: "muted" }, "Корреляции сейчас недоступны."));
    put($("#corr-seen"), h("p", { class: "muted" }, "Нет данных."));
    put($("#corr-means"), h("p", { class: "muted" }, "Нет данных."));
  };
  if (typeof M?.correlation !== "function") return empty();
  const { monthly, keys, label, live } = await sectorSeries(data);
  if (keys.length < 3) return empty();
  const ret = Object.fromEntries(keys.map((k) => [k, M.toReturns(monthly[k])]));
  const name = (k) => label[k] || k;
  const pairs = [];
  const table = corrTable(keys, name, (i, j) => {
    const c = i === j ? 1 : M.correlation(ret[keys[i]], ret[keys[j]]);
    if (j > i && Number.isFinite(c)) pairs.push({ a: keys[i], b: keys[j], c });
    return c;
  }, "Отрасль");
  const first = monthly[keys[0]].dates[0].slice(0, 4);
  const late = keys.filter((k) => monthly[k].dates[0].slice(0, 4) > first).map((k) => `${name(k).toLowerCase()} — с ${monthly[k].dates[0].slice(0, 4)}`);
  const stop = keys.filter((k) => monthly[k].dates.at(-1) < monthly[keys[0]].dates.at(-1)).map((k) => `${name(k).toLowerCase()} — до ${monthly[k].dates.at(-1).slice(0, 7).split("-").reverse().join(".")}`);
  put(box,
    table,
    h("figcaption", { class: "hm-legend" },
      h("span", {}, "−1"), h("i", { class: "hm-scale" }), h("span", {}, "+1"),
      h("span", { class: "muted" }, ` Месячные изменения ${keys.length} отраслевых индексов Мосбиржи${live ? "" : " (полной доходности)"} с ${first} г.${[...late, ...stop].length ? ` (${[...late, ...stop].join("; ")})` : ""}. Источник: ISS Мосбиржи, расчёт FinServ.`)));
  pairs.sort((x, y) => y.c - x.c);
  const hi = pairs[0];
  const lo = pairs[pairs.length - 1];
  if (!hi) return;
  put($("#corr-seen"),
    h("p", {}, "Наибольшая корреляция — ", h("b", {}, name(hi.a)), " и ", h("b", {}, name(hi.b)), ": ", h("b", { class: "num" }, fmtNum(hi.c, 2)),
      hi.c >= 0.8 ? " (сильная связь)." : "."),
    h("p", {}, "Наименьшая — ", h("b", {}, name(lo.a)), " и ", h("b", {}, name(lo.b)), ": ", h("b", { class: "num" }, fmtNum(lo.c, 2)), "."));
  put($("#corr-means"),
    h("p", {}, `Корреляция ${fmtNum(hi.c, 2)}: отрасли чаще движутся в одну сторону. При ${fmtNum(lo.c, 2)} связь слабее, и их сочетание лучше снижает риск. ` +
      "Доли смеси подбирает граница Марковица, результат на истории показывает бэктест."));
}

// ---------------------------------------------------------------- рейтинг акций (symbol_stats.json): факты и экран «Скринеры»

async function showLeaders() {
  if (typeof engine.symbol?.loadSymbolStats !== "function") return;   // повторим при следующем показе
  statsShown = true;
  const stats = await loadStats();
  if (!stats?.items) return;
  const all = Object.values(stats.items);
  $("#fact-count").textContent = fmtNum(all.length, 0);
  V.count = fmtNum(all.length, 0);
  const top = Object.entries(stats.items).filter(([, v]) => v?.class === "share" && Number.isFinite(v.score) && Number.isFinite(v.cagr))
    .sort((a, b) => b[1].score - a[1].score).slice(0, 5);
  if (top.length >= 3) {
    V.stocks = top.map(([k, v]) => ({ t: k, name: v.name || "", cagr: v.cagr, sh: Number.isFinite(v.sharpe) ? fmtNum(v.sharpe, 2) : "—",
      vol: Number.isFinite(v.volatility) ? fmtPct(v.volatility, 1) : "", dd: Number.isFinite(v.max_drawdown) ? fmtPct(v.max_drawdown, 1) : "" }));
    V.real.sc = true;
  }
  refreshScreens();
}

export function onGlobalChange() {}
export function rerender() {}
