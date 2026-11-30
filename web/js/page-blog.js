// Блог (web/CONTRACT.md, «Блог»): каталог #/blog[?topic=<id>] и статья #/blog/<slug>.
// Данные — public/data/blog.json (собирает api: тексты уже очищены при импорте; на клиенте всё равно вторая защита).
// Расчётов нет. Заголовки, мета и описания вставляются только как текст; innerHTML — один раз, для body_html, через <template> и sanitize().

import { barChart, lineChart, destroyChart } from "./charts.js";
import { DATA_BASE } from "./config.js";
import { $, h, notice, put } from "./dom.js";
import { href, parseHash, setQuery } from "./router.js";

export const STATIC = true;   // не ждёт расчётный движок
export function init() {}
export function onGlobalChange() {}
export function rerender() {}

let dataP = null;
const load = () => (dataP ||= fetch(`${DATA_BASE}blog.json`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
  .then((d) => ({ topics: Array.isArray(d.topics) ? d.topics : [], posts: Array.isArray(d.posts) ? d.posts : [] }))
  .catch((e) => { dataP = null; throw e; }));
/** Для главной: те же данные блога (или null, если файла нет). */
export const loadBlog = () => load().catch(() => null);

const safeUrl = (u) => { if (!u) return null; try { const x = new URL(u, location.href); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; } };

/** Обложка — файл cover.file (кадр 1,7:1, object-fit: cover); размеры заданы aspect-ratio бокса и width/height, сдвига макета нет. */
export function coverEl(post, { eager = false, cls = "blog-art" } = {}) {
  const box = h("span", { class: cls });
  if (post.cover?.file) box.append(h("img", { src: post.cover.file, alt: post.title, width: 1360, height: 800, decoding: "async", loading: eager ? "eager" : "lazy" }));
  return box;
}

const FORBID = "script,style,iframe,object,embed,link,meta,base,form,noscript,svg,math,input,button,textarea,select,animate,set,use";

/** Вторая защита: убрать опасные теги, on*-атрибуты, javascript:/data:-ссылки; внешним ссылкам — rel/target, таблицам — прокрутку. */
export function sanitize(html) {
  const t = document.createElement("template");
  t.innerHTML = html;
  const root = t.content;
  for (const el of root.querySelectorAll(FORBID)) el.remove();
  for (const el of root.querySelectorAll("*")) {
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      const v = a.value.replace(/[\s\u0000-\u001f]/g, "").toLowerCase();
      if (n.startsWith("on") || n === "srcdoc" || n === "style" || (/^(href|src|xlink:href|action|formaction)$/.test(n) && /^(javascript|vbscript|data):/.test(v))) el.removeAttribute(a.name);
    }
  }
  for (const a of root.querySelectorAll("a[href]")) {
    const u = safeUrl(a.getAttribute("href"));
    if (u && new URL(u).origin !== location.origin) { a.rel = "noopener noreferrer"; a.target = "_blank"; }
  }
  for (const img of root.querySelectorAll("img")) { img.loading = "lazy"; img.decoding = "async"; }
  for (const tb of root.querySelectorAll("table")) {
    const w = document.createElement("div");
    w.className = "table-scroll";
    w.tabIndex = 0;
    w.setAttribute("role", "region");
    w.setAttribute("aria-label", "Таблица");
    tb.replaceWith(w);
    w.append(tb);
  }
  return root;
}

const meta = (p) => h("div", { class: "blog-meta" }, h("span", { class: "blog-topic" }, p.topic_label || ""),
  p.date_label ? h("span", {}, p.date_label) : null);

function card(p, i, featured) {
  return h("li", { class: `blog-card${featured ? " featured" : ""}`, "data-topic": p.topic },
    h("a", { class: "blog-link", href: href(`/blog/${encodeURIComponent(p.slug)}`) },
      coverEl(p, { eager: i === 0 }),
      h("span", { class: "blog-body" }, meta(p), h("span", { class: "blog-title" }, p.title),
        h("span", { class: "blog-desc" }, p.description || ""),
        h("span", { class: "blog-more" }, "Читать ", h("span", { "aria-hidden": "true" }, "→")))));
}

function catalog(box, d, topic) {
  const list = h("ul", { class: "blog-feed" });
  const posts = topic === "all" ? d.posts : d.posts.filter((p) => p.topic === topic);
  const feat = topic === "all" ? posts.find((p) => p.featured) : null;
  const ordered = feat ? [feat, ...posts.filter((p) => p !== feat)] : posts;
  ordered.forEach((p, i) => list.append(card(p, i, p === feat)));
  const btn = (id, label) => h("button", { type: "button", "aria-pressed": String(id === topic), onclick: () => {
    setQuery({ topic: id === "all" ? null : id });
    catalog(box, d, id);
    const b = [...box.querySelectorAll(".blog-filters button")].find((x) => x.dataset.id === id);
    b?.focus();
  }, "data-id": id }, label);
  const wrap = h("div", { class: "blog-list" },
    h("div", { class: "blog-filters", role: "group", "aria-label": "Темы материалов" }, btn("all", "Все"), ...d.topics.map((t) => btn(t.id, t.label))),
    h("p", { class: "sr-only", role: "status", "aria-live": "polite" }, `Материалов: ${ordered.length}`),
    ordered.length ? list : h("p", { class: "muted" }, "В этой теме пока нет материалов."));
  const old = box.querySelector(".blog-list");
  if (old) old.replaceWith(wrap); else box.append(wrap);
}

// Таблица остаётся доступной читателю и служит источником значений для графика.
function drawFigures(body) {
  for (const figure of body.querySelectorAll("figure.bars, figure.trend")) {
    const table = figure.querySelector("table");
    if (!table?.tHead || !table.tBodies.length || !window.Chart) continue;
    const rows = [...table.tBodies[0].rows];
    const labels = rows.map(row => row.cells[0].textContent);
    const series = [...table.tHead.rows[0].cells].slice(1).map((cell, i) => ({
      name: cell.textContent,
      values: rows.map(row => Number(row.cells[i + 1]?.textContent.replace(/\s/g, "").replace("−", "-").replace(",", "."))),
    }));
    if (!series.length || !rows.length || series.some(s => !s.values.every(Number.isFinite))) continue;
    const canvas = h("canvas", { role: "img", "aria-label": figure.querySelector("figcaption").textContent });
    const plot = h("div", { class: "post-chart" }, canvas);
    const wrapper = table.closest(".table-scroll");
    const details = h("details", {}, h("summary", {}, "Данные графика"));
    wrapper.before(plot, details);
    details.append(wrapper);
    const yTitle = series[0].name.split(", ").at(-1);
    if (figure.classList.contains("trend")) {
      lineChart(canvas, { series: series.map(s => ({ ...s, dates: labels })), yTitle, xDays: true });
    } else {
      const percent = yTitle === "%";
      if (percent) for (const s of series) s.values = s.values.map(v => v / 100);
      barChart(canvas, { labels, name: series[0].name, values: series[0].values, yFormat: percent ? "pct2" : "num",
        series: series.length > 1 ? series : null, yTitle });
    }
  }
}

export function onHide() {
  ++seq;
  for (const canvas of document.querySelectorAll("#blog-root .post-chart canvas")) destroyChart(canvas);
}

function article(box, d, slug) {
  const i = d.posts.findIndex((p) => p.slug === slug);
  const p = d.posts[i];
  const back = h("a", { class: "blog-back", href: href("/blog") }, h("span", { "aria-hidden": "true" }, "←"), " К блогу");
  if (!p) {
    document.title = "Статья не найдена — FinServ";
    put(box, h("div", { class: "post" }, back, h("h1", { tabindex: "-1" }, "Статья не найдена"),
      h("p", { class: "blog-lead" }, "Такой статьи нет: возможно, ссылка устарела."),
      h("p", {}, h("a", { class: "btn btn-primary", href: href("/blog") }, "Все материалы блога"))));
    return null;
  }
  document.title = `${p.title} — FinServ`;
  const body = h("div", { class: "post-body" });
  body.append(sanitize(p.body_html || ""));
  const plates = body.querySelector(".clinic-plates");
  if (plates && Array.isArray(p.illustrations)) {
    for (const { file, label, credit } of p.illustrations) {
      if (!/^[a-z0-9-]+\.webp$/.test(file)) continue;
      plates.append(h("figure", {}, h("img", { src: `img/blog/${file}`, alt: label + " · иллюстрация фасада", loading: "lazy" }),
        h("figcaption", {}, label, h("small", {}, credit))));
    }
  }
  const srcs = (p.sources || []).filter((s) => s?.title || s?.url).map((s) => [s, safeUrl(s.url)]);   // без url — текстом
  const figs = (p.figures || []).filter((f) => f?.label && f?.value);
  const near = (q, label) => q && h("a", { class: "blog-near", href: href(`/blog/${encodeURIComponent(q.slug)}`) }, h("small", {}, label), h("b", {}, q.title));
  const nav = [near(d.posts[i - 1], "← Предыдущая"), near(d.posts[i + 1], "Следующая →")].filter(Boolean);
  const h1 = h("h1", { tabindex: "-1" }, p.title);
  const facts = figs.length ? h("dl", { class: "blog-figs" }, figs.map((f) => h("div", {}, h("dt", {}, f.label), h("dd", {}, f.value)))) : null;
  const cover = coverEl(p, { eager: true, cls: "blog-art post-cover" });
  const title = h("header", { class: "post-heading" }, meta(p), h1, p.lead ? h("p", { class: "blog-lead" }, p.lead) : null);
  const layout = p.layout || "dispatch";
  const hero = h("div", { class: "post-opening" }, title, cover);
  if (facts && ["workbook", "guide"].includes(layout)) {
    body.querySelector("h2")?.after(facts);
  }
  put(box, h("article", { class: `post post-${layout}` }, back, hero, facts?.parentNode ? null : facts, body,
    srcs.length ? h("section", { class: "blog-sources", "aria-labelledby": "blog-src-h" }, h("h2", { id: "blog-src-h" }, "Первичные источники"),
      h("ul", {}, srcs.map(([s, u]) => h("li", {}, u ? h("a", { href: u, rel: "noopener noreferrer", target: "_blank" }, s.title || u) : (s.title || ""))))) : null,
    nav.length ? h("nav", { class: "blog-nav", "aria-label": "Соседние статьи" }, ...nav) : null));
  drawFigures(body);
  return h1;
}

let seq = 0;
export function onShow(route) {
  const box = $("#blog-root");
  const slug = route.params.slug || null;
  onHide();
  const mine = seq;
  // заголовок есть сразу (main.js переводит на него фокус), данные доедут позже
  document.title = slug ? "Статья — FinServ" : "Блог — FinServ";
  put(box, slug ? h("div", { class: "post" }, h("h1", { tabindex: "-1" }, "Загрузка…")) : h("div", {},
    h("header", { class: "blog-head" }, h("h1", { tabindex: "-1" }, "Блог"), h("p", {}, "Обзоры рынков и разборы по финансовой грамотности")), h("div", { class: "blog-list" })));
  const shell = box.querySelector("h1");
  load().then((d) => {
    if (mine !== seq) return;
    const had = document.activeElement === shell;   // фокус стоял на заголовке-заготовке: переносим на настоящий
    let focus = null;
    if (slug) focus = article(box, d, slug);
    else {
      const t = parseHash().query.get("topic");
      catalog(box, d, d.topics.some((x) => x.id === t) ? t : "all");
    }
    if (!slug) document.title = "Блог — FinServ";
    if (had) (focus || box.querySelector("h1"))?.focus({ preventScroll: true });
  }).catch(() => {
    if (mine !== seq) return;
    box.querySelector(".blog-list, .post")?.append(notice("warn", "Блог сейчас недоступен: файл blog.json не загрузился. Обновите страницу позже."),
      h("p", {}, h("a", { href: href("/") }, "На главную")));
  });
}
