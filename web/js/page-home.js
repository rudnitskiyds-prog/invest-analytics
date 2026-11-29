// Главная FinServ (web/CONTRACT.md, «Главная»): герой с окном продукта, лента котировок, факты, «От идеи до портфеля»,
// ленты «Готовые стратегии» и «Индексы рынка», корреляции, сравнение двух бумаг, популярные бумаги, «Куда дальше».
// Расчётов нет: готовые поля файлов сборщика; корреляции и ряд просадок — функции web/lib/metrics.js.

import { DATA_BASE } from "./config.js";
import { createCycle } from "./cycle.js";
import { $, h, notice, put } from "./dom.js";
import { engine } from "./engine.js";
import { fmtNum, fmtPct, fmtRub } from "./format.js";
import { btGeom, JOURNEY, overview, SCREENS, signedStr, TILES, V } from "./home-screens.js";
import { assetBadge, IDX_SLUG, loadLogos } from "./logo.js";
import { coverEl, loadBlog } from "./page-blog.js";
import { loadIndices, signedPct as idxPct, spark as idxSpark } from "./page-indices.js";
import { go, href, symbolHref } from "./router.js";
import { attachSearch, classLabel, POPULAR } from "./search.js";

const PAIRS = [["SBER", "GAZP"], ["TMOS", "EQMX"], ["LKOH", "ROSN"], ["YDEX", "T"], ["GOLD", "LQDT"]];
const HERO_SLUG = "60-40";
const CORR_MAX = 6;
const NS = "http://www.w3.org/2000/svg";

let inited = false;
let pfShown = false;
let statsShown = false;
let pricesShown = false;
let idxShown = false;
let blogShown = false;
let heroCycle = null;
let jrCycle = null;
const rails = {};   // id ленты → обновить состояние стрелок

const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

export function init() {
  if (inited) return;
  inited = true;
  attachSearch($("#home-search"), { onPick: (t) => go(`/symbol/${encodeURIComponent(t)}`) });
  // необязательные картинки (фото героя, обложки «Куда дальше»): нет файла — убираем <img>, остаётся градиент
  const panel = $("#panel-home");
  panel.addEventListener("error", (e) => { if (e.target.matches?.("img[data-optional]")) e.target.remove(); }, true);
  for (const img of panel.querySelectorAll("img[data-optional][src]")) if (img.complete && !img.naturalWidth) img.remove();
  buildHero();
  buildJourney();
  $("#home-tape").addEventListener("click", (e) => e.currentTarget.classList.toggle("is-paused"));   // касание: пауза/продолжить
  for (const id of ["home-portfolios", "home-indices"]) rails[id] = setupRail(id);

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

function setChip(box, [v, l]) {
  box.replaceChildren(h("b", {}, v), h("small", {}, l));
}

/** Герой — «обзор платформы»: одна сцена с плитками разделов, курсор обходит плитки (в процентах сцены, поэтому не зависит от ширины). */
function drawHero() {
  const scr = $("#hero-scr");
  scr.innerHTML = overview();
  hydrate(scr);
  return [...scr.querySelectorAll(".ov-t")];
}

function buildHero() {
  const root = $("#home-hero");
  const tiles = drawHero();
  const meta = (i) => {
    const ov = $("#hero-scr .ov");
    const t = ov?.querySelectorAll(".ov-t")[i];
    if (!ov?.offsetWidth || !t) return;
    $("#hero-url").textContent = urlOf(TILES[i].u);
    const cur = ov.querySelector(".ov-cur");
    const x = (t.offsetLeft + t.offsetWidth * 0.55) / ov.offsetWidth * 100;
    cur.style.left = `${x.toFixed(1)}%`;
    cur.style.top = `${((t.offsetTop + t.offsetHeight * 0.55) / ov.offsetHeight * 100).toFixed(1)}%`;
    cur.classList.toggle("flip", x > 62);   // метка слева от курсора у правого края
    cur.querySelector(".ov-tag").textContent = TILES[i].n;
  };
  heroCycle = createCycle({ root, buttons: tiles, panes: [], toggle: $("#hero-toggle"), onSet: meta });
  heroCycle.meta = () => meta(heroCycle.index());
  heroCycle.redraw = () => heroCycle.setButtons(drawHero());
}

// ---------------------------------------------------------------- «От идеи до портфеля»: шаги и окно выбранного шага

function buildJourney() {
  const root = $("#home-journey");
  const buttons = [];
  const items = JOURNEY.map((s, i) => {
    const btn = h("button", { type: "button", class: "lr", "aria-current": "false", "aria-controls": `jr-more-${i}` },
      h("span", { class: "n" }, `0${i + 1}`),
      h("span", { class: "tt" }, h("small", {}, s.verb),
        h("b", {}, s.name, s.soon ? h("span", { class: "badge-soon" }, "Скоро") : null)),
      h("span", { class: "arr", "aria-hidden": "true" }, "→"));
    buttons.push(btn);
    return h("li", { class: "step-li" }, btn,
      h("div", { class: "jmore", id: `jr-more-${i}` }, h("div", {}, h("p", {}, s.text),
        h("a", { href: href(s.href) }, `${s.open} →`))));
  });
  $("#home-steps").replaceChildren(...items);
  const panes = JOURNEY.map((s) => { const p = paneOf(s.k, s.soon); p.classList.add("s"); return p; });
  panes.forEach((p, i) => p.setAttribute("aria-label", JOURNEY[i].name));
  $("#jr-stage").replaceChildren(...panes);
  const meta = (i) => {
    $("#jr-url").textContent = urlOf(JOURNEY[i].u);
    setChip($("#jr-c1"), JOURNEY[i].c1());
    setChip($("#jr-c2"), JOURNEY[i].c2());
    countUp(panes[i]);
  };
  jrCycle = createCycle({ root, buttons, panes, toggle: $("#jr-toggle"), onSet: meta });
  jrCycle.meta = () => meta(jrCycle.index());
  jrCycle.panes = panes;
}

/** Данные пришли (бэктест / скринер): перерисовать экраны и плитки. */
function refreshScreens() {
  heroCycle.redraw();
  jrCycle.panes.forEach((p, i) => {
    const soon = JOURNEY[i].soon ? '<span class="soon-flag">Скоро · пример экрана</span>' : "";
    p.innerHTML = SCREENS[JOURNEY[i].k]() + soon;
    hydrate(p);
  });
  heroCycle.meta();
  jrCycle.meta();
}

/** Первые три поста блога — на плитку героя и экран шага «Блог» (нет blog.json — запасной экран без фото). */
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
    if (!items.length) { idxShown = false; return; }
    $("#fact-idx").textContent = String(items.length);
    $("#home-indices").replaceChildren(...items.map((it) => h("li", { "data-idx": IDX_SLUG[it.class] || "eq" },
      h("a", { class: "hx-idx", href: symbolHref(it.key), title: `${it.name || it.short || it.key}` },
        h("span", { class: "idx-top" },
          h("span", { class: "idx-names" }, h("span", { class: "idx-name" }, it.short || it.name || it.key),
            h("span", { class: "idx-sub muted" }, it.class || ""))),
        h("span", { class: "idx-ret" }, h("span", { class: "idx-ret-val" }, idxPct(it.ret_1y)), h("span", { class: "idx-ret-lbl muted" }, "за 1 год")),
        idxSpark(it.series)))));
    $("#home-idx").hidden = false;
    rails["home-indices"]();
  });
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

const onResize = () => { heroCycle?.meta(); fillTape(); };

export function onShow() {
  init();
  window.addEventListener("resize", onResize);
  loadHeroPhoto();
  heroCycle.start();
  jrCycle.start();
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
  jrCycle?.stop();
}

// ---------------------------------------------------------------- общие мелочи

const signed = (x) => (Number.isFinite(x)
  ? h("span", { class: x > 0 ? "pos" : x < 0 ? "neg" : null }, (x > 0 ? "+" : "") + fmtPct(x, 1))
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

/** Доходность за 6 мес.: row.ret_6m → report.returns["6M"] → YTD. */
function ret6(it) {
  const r6 = it.row?.ret_6m ?? it.report?.returns?.portfolio?.["6M"]?.ret;
  return Number.isFinite(r6) ? { v: r6, tag: "6М" } : { v: it.row?.ytd, tag: "YTD" };
}

// ---------------------------------------------------------------- популярные: только статические данные (без запросов к ISS)

let statsP = null;
const loadStats = () => (statsP ||= (engine.symbol?.loadSymbolStats?.({ base: DATA_BASE }) ?? Promise.resolve(null)).catch(() => null));

const NODATA = () => h("span", { class: "nodata" }, "нет данных");
const withVal = (label, x) => [`${label} `, signed(x)];

/** Облигация: цена (price_rub — чистая цена в ₽ от сборщика; нет её — price_pct, % номинала) и доходность из лёгкого bond_quotes.json; файла нет — null. */
async function bondRow(secid) {
  const b = (await getJson("bond_quotes"))?.items?.[secid];
  return Number.isFinite(b?.price_pct) && Number.isFinite(b?.yield) ? b : null;
}

async function showPrices() {
  if (typeof engine.symbol?.loadSymbolStats !== "function") return;   // lib ещё не загружен — повторим при следующем показе
  pricesShown = true;
  const stats = await loadStats();
  const bonds = await Promise.all(POPULAR.filter((p) => p.cls === "bond").map(async (p) => [p.secid, await bondRow(p.secid)]));
  const bond = Object.fromEntries(bonds);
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
      const it = stats?.items?.[p.secid];
      if (Number.isFinite(it?.ret_6m)) {
        top.replaceChildren(...withVal("6 мес.", it.ret_6m));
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
    put(strip, notice("warn", "Готовые портфели сейчас недоступны (файл portfolios.json не загрузился)."));
    for (const id of ["#home-corr"]) put($(id), h("span", { class: "muted" }, "Нет данных."));
    rails["home-portfolios"]();
    return;
  }
  const items = Object.entries(data.items || {}).filter(([, it]) => it?.row);
  put(strip, ...items.map(([slug, it]) => {
    const row = it.row;
    const r = ret6(it);
    return h("a", { class: "pf-card card", href: href(`/portfolio/${encodeURIComponent(slug)}`), title: row.name || slug },
      h("span", { class: "pf-top" },
        h("span", { class: "pf-group" }, row.group || ""),
        h("span", { class: "badge badge-sand" }, r.tag)),
      h("span", { class: "pf-name" }, row.name || slug),
      sparkline(vals(data.series?.[slug]), { tone: r.v < 0 ? "neg" : "pos" }),
      h("span", { class: "pf-stats" },
        h("span", {}, h("small", {}, r.tag === "6М" ? "За 6 месяцев" : "С начала года"), signed(r.v)),
        h("span", {}, h("small", {}, "CAGR, 10 лет"), signed(row.cagr_10y ?? row.cagr_all))));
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

// ---------------------------------------------------------------- корреляции тематических портфелей

const CORR_WHITE = 0.68;   // с этого значения текст белый (фон ≥ 70 % тёмного конца шкалы)

/** Цвет ячейки: 0 — нейтральный, +1 — тёмный конец шкалы (#29465E), отрицательные — коралловый. Шкала с «ступенькой» на
 *  пороге белого текста: до него фон светлее 50 % (тёмный текст ≥ 4,4:1), после — от 70 % (белый текст ≥ 4,5:1). */
function corrColor(c) {
  const a = Math.min(1, Math.abs(c));
  const pct = c < 0 ? a * 100 : a < CORR_WHITE ? a / CORR_WHITE * 50 : 70 + (a - CORR_WHITE) / (1 - CORR_WHITE) * 30;
  return `color-mix(in srgb, var(${c >= 0 ? "--hx-acc-dd" : "--hx-coral"}) ${Math.round(pct)}%, var(--hx-n1))`;
}

function showCorr(data) {
  const box = $("#home-corr");
  const M = engine.metrics;
  const slugs = Object.keys(data.items || {}).filter((s) => data.items[s].row?.group === "Тематические" && data.series?.[s]?.length > 3)
    .slice(0, CORR_MAX);
  if (typeof M?.correlation !== "function" || slugs.length < 3) {
    put(box, h("p", { class: "muted" }, "Корреляции сейчас недоступны."));
    put($("#corr-seen"), h("p", { class: "muted" }, "Нет данных."));
    put($("#corr-means"), h("p", { class: "muted" }, "Нет данных."));
    return;
  }
  const ret = Object.fromEntries(slugs.map((s) => [s, M.toReturns({ dates: data.series[s].map((p) => p[0]), values: vals(data.series[s]) })]));
  const name = (s) => data.items[s].row.name || s;
  const pairs = [];
  const head = h("tr", {}, h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Портфель")),
    ...slugs.map((s, j) => h("th", { scope: "col", title: name(s) }, String(j + 1))));
  const body = slugs.map((a, i) => h("tr", {},
    h("th", { scope: "row" }, h("span", { class: "hm-n" }, String(i + 1)), name(a)),
    ...slugs.map((b, j) => {
      const c = i === j ? 1 : M.correlation(ret[a], ret[b]);
      if (j > i && Number.isFinite(c)) pairs.push({ a, b, c });
      return h("td", { style: `background:${corrColor(c)}`, class: c >= CORR_WHITE ? "hm-dark" : null }, Number.isFinite(c) ? fmtNum(c, 2) : "—");
    })));
  const span = (data.series[slugs[0]][0]?.[0] || "").slice(0, 4);
  put(box,
    h("div", { class: "hm-scroll" }, h("table", { class: "heatmap" }, h("thead", {}, head), h("tbody", {}, ...body))),
    h("figcaption", { class: "hm-legend" },
      h("span", {}, "−1"), h("i", { class: "hm-scale" }), h("span", {}, "+1"),
      h("span", { class: "muted" }, ` Месячные доходности с ${span} г. Источник: portfolios.json`)));
  pairs.sort((x, y) => y.c - x.c);
  const hi = pairs[0];
  const lo = pairs[pairs.length - 1];
  if (!hi) return;
  put($("#corr-seen"),
    h("p", {}, "Наибольшая корреляция — ", h("b", {}, name(hi.a)), " и ", h("b", {}, name(hi.b)), ": ", h("b", { class: "num" }, fmtNum(hi.c, 2)),
      hi.c >= 0.8 ? " (сильная связь)." : "."),
    h("p", {}, "Наименьшая — ", h("b", {}, name(lo.a)), " и ", h("b", {}, name(lo.b)), ": ", h("b", { class: "num" }, fmtNum(lo.c, 2)), "."));
  put($("#corr-means"),
    h("p", {}, `Корреляция ${fmtNum(hi.c, 2)}: портфели чаще движутся в одну сторону. При ${fmtNum(lo.c, 2)} связь слабее. ` +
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
