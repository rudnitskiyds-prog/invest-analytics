// Экраны «окна продукта» на главной (герой и блок «От идеи до портфеля»): разметка по макету design-variants/final.html.
// Расчётов нет. Числа бэктеста и скринера — из данных сайта (portfolios.json, symbol_stats.json), как только загружены
// (V.real.*); остальное — пример, и подпись под окном об этом говорит. Линии рисуются по готовым рядам из JSON
// (ряд просадок даёт web/lib/metrics.js); форма масштабируется только для отрисовки.
// Логотипы бумаг: в разметке — заглушки [data-logo], page-home.js заменяет их на assetBadge (logo.js, с монограммой-запасным).

import { fmtPct, fmtRub } from "./format.js";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const signedStr = (x, d = 1) => (Number.isFinite(x) ? (x > 0 ? "+" : "") + fmtPct(x, d) : "—");

// палитра сайта (tokens.css): deep, brand-strong, brand, brand-fill, sand, rose
const P = { deep: "#3F4F5A", blue: "#427194", acc: "#95B7D0", fill: "#CFDFEA", warm: "#EBD3A0", coral: "#E39A92", pos: "#5E9C80" };
export const DONUT = [P.deep, P.blue, P.acc, P.warm, P.coral];

/** Значения экранов. Пример, пока данные не загружены; real.* — пришли из данных сайта. */
export const V = {
  name: "Портфель 60/40", span: "2003–2026", cagr: "+13,0 %", dd: "−48,9 %", ddYear: "2008", sharpe: "0,32", updated: "",
  geom: null,                        // геометрия графика по реальным рядам (см. btGeom)
  stocks: [
    { t: "SBER", name: "Сбербанк", cagr: 0.221, sh: "0,71" }, { t: "GAZP", name: "Газпром", cagr: -0.032, sh: "−0,12" },
    { t: "LKOH", name: "Лукойл", cagr: 0.184, sh: "0,63" }, { t: "YDEX", name: "Яндекс", cagr: 0.31, sh: "0,94" },
    { t: "MOEX", name: "Мосбиржа", cagr: 0.176, sh: "0,58" }],
  count: "270", indices: "14", npf: "33",
  real: { bt: false, sc: false },
};

let uid = 0;
const num = (x) => x.toFixed(1);

/** Геометрия графика бэктеста в системе 400×200: сверху линии (y 6–118), ниже полоса просадок (ноль y=138, дно y=192).
 *  main/bench — ряды [[дата, значение]], dd — ряд просадок {dates, values}. Только масштабирование для рисования. */
export function btGeom(main, bench, dd, trough = null) {
  const t = (p) => Date.parse(p[0]);
  const ok = (p) => Number.isFinite(p[1]) && Number.isFinite(t(p));
  const pts = [...main, ...bench].filter(ok);
  const lo = Math.min(...pts.map((p) => p[1]));
  const span = Math.max(...pts.map((p) => p[1])) - lo || 1;
  const t0 = Math.min(...pts.map(t));
  const ts = Math.max(...pts.map(t)) - t0 || 1;
  const X = (ms) => (ms - t0) / ts * 400;
  const Y = (v) => 118 - (v - lo) / span * 112;
  const line = (s) => `M${s.filter(ok).map((p) => `${num(X(t(p)))} ${num(Y(p[1]))}`).join(" L")}`;
  const m = main.filter(ok);
  const g = { main: line(m), bench: bench.length > 1 ? line(bench) : "" };
  g.area = `${g.main} L400 124 L0 124 Z`;
  const dv = dd.values;
  const dmin = Math.min(...dv, -1e-9);
  const dy = (v) => 138 + v / dmin * 54;
  const dp = dd.dates.map((d, i) => `${num(X(Date.parse(d)))} ${num(dy(dv[i]))}`);
  g.dd = `M${dp.join(" L")}`;
  g.ddArea = `${g.dd} L${num(X(Date.parse(dd.dates[dd.dates.length - 1])))} 138 L${num(X(Date.parse(dd.dates[0])))} 138 Z`;
  // дно — на дате из данных (report.drawdowns.top[0].trough), иначе на минимуме ряда; точка всегда лежит на кривой
  let k = Math.max(0, dv.indexOf(dmin));
  if (trough) {
    const tt = Date.parse(trough);
    k = dd.dates.reduce((b, d, i) => (Math.abs(Date.parse(d) - tt) < Math.abs(Date.parse(dd.dates[b]) - tt) ? i : b), 0);
  }
  g.min = { x: X(Date.parse(dd.dates[k])) / 4, y: dy(dv[k]) / 2, year: (trough || dd.dates[k]).slice(0, 4) };
  const last = m[m.length - 1];
  g.endMain = { y: Y(last[1]) / 2, text: fmtRub(Math.round(last[1] / 1000) * 1000) };
  const bl = bench.filter(ok).pop();
  g.endBench = bl ? { y: Y(bl[1]) / 2, text: fmtRub(Math.round(bl[1] / 1000) * 1000) } : null;
  const y0 = new Date(t0).getUTCFullYear();
  const y1 = new Date(t0 + ts).getUTCFullYear();
  const step = y1 - y0 > 14 ? 5 : 2;
  g.years = [];
  for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
    const x = (Date.UTC(y, 0, 1) - t0) / ts * 100;
    if (x > 3 && x < 97) g.years.push([y, x]);
  }
  return g;
}

/** Пример, пока ряды не загружены: детерминированная форма (дно в 2008). */
function sampleGeom() {
  const mk = (f) => Array.from({ length: 280 }, (_, i) => [new Date(Date.UTC(2003, 1 + i, 1)).toISOString().slice(0, 10), f(i / 12)]);
  const main = mk((y) => 100000 * Math.exp(0.125 * y + 0.12 * Math.sin(y * 0.9) - 0.5 * Math.exp(-(((y - 5.8) / 0.75) ** 2))));
  const bench = mk((y) => 100000 * Math.exp(0.09 * y + 0.08 * Math.sin(y * 0.7) - 0.3 * Math.exp(-(((y - 5.8) / 0.9) ** 2))));
  let peak = 0;
  const values = main.map((p) => { peak = Math.max(peak, p[1]); return p[1] / peak - 1; });
  return btGeom(main, bench, { dates: main.map((p) => p[0]), values });
}

const ico = (d) => `<svg class="ki" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const IC = {
  up: "M4 17l5-5 4 4 7-8M15 8h5v5", down: "M4 7l5 5 4-4 7 8M15 16h5v-5", gauge: "M4 18a8 8 0 1 1 16 0M12 18l4-6",
  inc: "M12 19V6M6 12l6-6 6 6", exp: "M12 5v13M6 12l6 6 6-6", save: "M4 10h16v9H4zM8 10V7a4 4 0 0 1 8 0v3",
  home: "M4 11l8-7 8 7M6 10v9h12v-9", chart: "M5 19V9M12 19V5M19 19v-7", pie: "M12 4a8 8 0 1 0 8 8h-8zM14 3a7 7 0 0 1 7 7h-7z",
  book: "M5 5h6a2 2 0 0 1 2 2v12a2 2 0 0 0-2-2H5zM19 5h-6", search: "M10.5 5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM15 15l4 4",
};

const kpi = (label, val, cls, icon, tone) => `<div class="k-${tone}"><span class="kh">${ico(IC[icon])}<span>${label}</span></span><b class="${cls}">${esc(val)}</b></div>`;
const live = (real) => `<span class="live${real ? "" : " ex"}"><i></i>${real ? `обновлено ${esc(V.updated)}` : "пример"}</span>`;

const bt = () => {
  const g = V.geom || (V.geom = sampleGeom());
  const id = `g${++uid}`;
  const eb = g.endBench && Math.abs(g.endBench.y - g.endMain.y) < 9 ? { ...g.endBench, y: g.endMain.y + (g.endBench.y >= g.endMain.y ? 9 : -9) } : g.endBench;
  return `<p class="sr-only">График портфеля ${esc(V.name)} за ${esc(V.span)} и полоса просадок; максимальная просадка ${esc(V.dd)}.</p>
<div class="sh"><div class="sct">${esc(V.name)}</div>${live(V.real.bt)}</div>
<div class="chips"><span class="a">${esc(V.name)}</span><span class="w">${esc(V.span)}</span><span class="s">Ребалансировка: год</span><span>Бенчмарк</span></div>
<div class="kp3">${kpi(`CAGR, ${esc(V.span)}`, V.cagr, "pos", "up", "g")}${kpi("Макс. просадка", V.dd, "neg", "down", "r")}${kpi("Шарп, весь период", V.sharpe, "", "gauge", "n")}</div>
<div class="chart"><div class="plot"><svg viewBox="0 0 400 200" preserveAspectRatio="none" aria-hidden="true">
<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${P.acc}" stop-opacity=".35"/><stop offset="1" stop-color="${P.acc}" stop-opacity="0"/></linearGradient></defs>
<path class="bt-area" d="${g.area}" fill="url(#${id})"/>
${g.bench ? `<path class="bt-bench dl" pathLength="1" d="${g.bench}" fill="none" stroke="#9FB3C2" stroke-width="1.4" vector-effect="non-scaling-stroke"/>` : ""}
<path class="bt-main dl" pathLength="1" d="${g.main}" fill="none" stroke="${P.blue}" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
<path d="M0 138H400" stroke="#C3CAD0" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>
<path class="bt-dd" d="${g.ddArea}" fill="${P.coral}" fill-opacity=".55"/>
<path class="bt-dd-line dl" pathLength="1" d="${g.dd}" fill="none" stroke="${P.coral}" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>
<span class="end e1" style="top:${num(g.endMain.y)}%">${esc(g.endMain.text)}</span>${eb ? `<span class="end e2" style="top:${num(eb.y)}%">${esc(eb.text)}</span>` : ""}
<span class="dd-cap">Макс. просадка ${esc(V.dd)}</span>
<span class="tip" style="left:min(max(${num(g.min.x)}%,22%),78%);top:${num(g.min.y)}%">${esc(g.min.year ?? V.ddYear)}: ${esc(V.dd)}</span>
<i class="pt" style="left:${num(g.min.x)}%;top:${num(g.min.y)}%"></i></div>
<div class="yrs">${g.years.map((y) => `<span style="left:${num(y[1])}%">${y[0]}</span>`).join("")}</div></div>`;
};

/** Детерминированная форма спарклайна по тикеру (в symbol_stats рядов нет): знак CAGR задаёт направление. */
function sparkShape(seed, up) {
  let n = 0;
  for (const ch of seed) n = (n * 31 + ch.codePointAt(0)) >>> 0;
  const r = () => ((n = (n * 1664525 + 1013904223) >>> 0) / 4294967296);
  let v = 0;
  const vs = Array.from({ length: 14 }, (_, i) => (v += (up ? 0.55 : -0.55) + (r() - 0.5) * 1.6));
  const lo = Math.min(...vs);
  const sp = Math.max(...vs) - lo || 1;
  return `M${vs.map((y, i) => `${num(i / 13 * 60)} ${num(18 - (y - lo) / sp * 16)}`).join(" L")}`;
}

const sc = () => `<p class="sr-only">Скринер акций: бумаги с логотипами, CAGR, схематичный тренд и коэффициент Шарпа${V.real.sc ? "" : "; пример экрана"}.</p>
<div class="sct">Скринер акций</div>
<div class="find"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${IC.search}"/></svg><span>Поиск по тикеру или названию</span></div>
<div class="chips"><span class="a">Акции</span><span class="w">Облигации</span><span class="s">Фонды</span><span class="g">Индексы</span><span class="r">НПФ</span></div>
<table class="tb tb-sc"><colgroup><col style="width:42%"><col style="width:25%"><col class="c-sp" style="width:20%"><col style="width:13%"></colgroup>
<thead><tr><th>Бумага</th><th class="sorted">CAGR ▼</th><th class="c-sp">Тренд (схема)</th><th>Шарп</th></tr></thead><tbody>${V.stocks.map((r, i) => {
    const up = r.cagr >= 0;
    return `<tr${i === 0 ? ' class="hl"' : ""}><td><div class="who"><span data-logo="${esc(r.t)}" data-kind="share"></span><span class="nm"><b>${esc(r.t)}</b><small>${esc(r.name || "")}</small></span></div></td>
<td><span class="pill ${up ? "pos" : "neg"}">${esc(signedStr(r.cagr))}</span></td>
<td class="c-sp"><svg class="sp" viewBox="0 0 60 20" preserveAspectRatio="none" aria-hidden="true"><path d="${sparkShape(r.t, up)}" fill="none" stroke="${up ? P.pos : P.coral}" stroke-width="1.8" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg></td>
<td>${esc(r.sh)}</td></tr>`;
  }).join("")}</tbody></table>
<div class="toast"><i>✓</i>${esc(V.stocks[0].t)} добавлен в сравнение</div>`;

const POS = [["SBER", "share", "SBER", 34, "+3 п.п.", "o"], ["LQDT", "fund", "LQDT", 26, "0", "z"], ["SU26238RMFS4", "bond", "ОФЗ 26238", 18, "−2 п.п.", "u"],
  ["GLDRUB_TOM", "metal", "Золото", 12, "−1 п.п.", "u"], [null, null, "Деньги", 10, "0", "z"]];
let acc = 0;
const SEG = POS.map((r, i) => { const s = `<circle cx="21" cy="21" r="15.9" pathLength="100" style="--d:${r[3]};stroke:${DONUT[i]};stroke-dashoffset:${-acc}"/>`; acc += r[3]; return s; });
const pf = () => `<p class="sr-only">Пример экрана. Мой портфель: стоимость 1 057 000 рублей, результат плюс 5,7 процента, структура по позициям и рекомендация ребалансировки.</p>
<div class="sh"><div class="sct">Мой портфель</div>${live(false)}</div>
<div class="val"><div><small>Стоимость портфеля</small><b class="big" data-count="1057000">${fmtRub(1057000)}</b></div><span class="pill pos lg">+5,7 % · XIRR 10,7 %</span></div>
<div class="pg"><svg class="don" viewBox="0 0 42 42" width="130" aria-hidden="true"><circle cx="21" cy="21" r="15.9" fill="none" stroke="#EEF1F3" stroke-width="7"/><g fill="none" stroke-width="7" transform="rotate(-90 21 21)">${SEG.join("")}</g></svg>
<table class="tb tb-pf"><colgroup><col style="width:50%"><col style="width:20%"><col style="width:30%"></colgroup><thead><tr><th>Позиция</th><th>Доля</th><th>Дрейф</th></tr></thead><tbody>${POS.map((r, i) => `<tr><td><div class="who">${r[0]
    ? `<span data-logo="${r[0]}" data-kind="${r[1]}"></span>` : `<span class="cash" aria-hidden="true">₽</span>`}<span class="dotc2" style="background:${DONUT[i]}" aria-hidden="true"></span><span class="nm"><b>${esc(r[2])}</b></span></div></td>
<td>${r[3]} %</td><td><span class="pill ${r[5] === "o" ? "warm" : r[5] === "u" ? "blue" : "flat"}">${esc(r[4])}</span></td></tr>`).join("")}</tbody></table></div>
<div class="reb"><b>Ребалансировка</b><span>продать 3 лота SBER, докупить ОФЗ 26238</span></div>`;

const NPF_ROWS = [["Авиаполис", 24.4], ["Атомфонд", 21.8], ["Транснефть", 21.5], ["Альфа", 20.7], ["Альянс", 20.3], ["Ростех", 19.6], ["Профессиональный", 19.3]];
const MEDAL = ["m1", "m2", "m3"];
const np = () => `<p class="sr-only">Пример экрана. Рейтинг НПФ по доходности за год: горизонтальные полосы, лидеры — Авиаполис, Атомфонд, Транснефть.</p>
<div class="sct">Рейтинг НПФ · доходность за год</div><div class="chips"><span class="a">Резервы</span><span>Накопления</span><span class="w">Год</span></div>${NPF_ROWS.map((r, i) =>
  `<div class="rk${i === 1 ? " sel" : ""}"><span class="pl ${MEDAL[i] || ""}">${i + 1}</span><span class="fn">${esc(r[0])}</span><div class="b"><i style="--w:${(r[1] / 24.4 * 100).toFixed(0)}%"></i></div><b>${String(r[1]).replace(".", ",")} %</b></div>`).join("")}`;

const kb = () => `<p class="sr-only">База знаний: дорожная карта курсов, текущий урок про купон и доходность к погашению.</p>
<div class="sct">Академия · дорожная карта</div><div class="road">${["Основы", "С нуля", "Дивиденды", "Облигации", "Фонды", "Налоги"].map((x, i) =>
  `<div class="${i < 3 ? "d" : i === 3 ? "c" : ""}"><i>${i < 3 ? "✓" : i + 1}</i>${x}</div>`).join("")}</div>
<div class="lesson"><div class="lcv" aria-hidden="true">${ico(IC.book)}<span>24</span></div><div><small>Облигации · курс 4 из 8</small><b>Как читать купон и доходность к погашению</b><small>24 урока · следующий: 12 минут</small><div class="pbar"><i style="width:38%"></i></div><small class="pc">Пройдено 38 %</small></div></div>
<div class="chips" style="margin-top:14px"><span class="a">С нуля</span><span class="w">Дивиденды</span><span class="s">Облигации</span><span class="g">Налоги</span></div>`;

const simChart = () => {
  const id = `g${++uid}`;
  return `<div class="chart ch-sim"><div class="plot"><svg viewBox="0 0 400 130" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${P.acc}" stop-opacity=".4"/><stop offset="1" stop-color="${P.acc}" stop-opacity="0"/></linearGradient></defs>
<path d="M0 121 C60 114 90 108 130 96 S200 70 240 56 S330 28 400 8 L400 130 L0 130 Z" fill="url(#${id})"/>
<path class="dl" pathLength="1" d="M0 121 C70 118 120 114 170 108 S280 96 400 84" fill="none" stroke="#9FB3C2" stroke-width="1.4" vector-effect="non-scaling-stroke"/>
<path class="dl" pathLength="1" d="M0 120 C60 114 90 108 130 96 S200 70 240 56 S330 28 400 8" fill="none" stroke="${P.blue}" stroke-width="2.5" vector-effect="non-scaling-stroke"/></svg>
<span class="end e1" style="top:6%">1 810 461 ₽</span><span class="end e2" style="top:60%">Вложено: 100 000 ₽</span></div></div>`;
};
const sim = () => `<p class="sr-only">Симулятор: пример: 100 000 рублей за 23 года по стратегии 60/40 вырастают до 1 810 461 рубля, в 18,1 раза.</p>
<div class="sct">Симулятор: вложить и подождать</div><div class="kp3">${kpi("Сумма", "100 000 ₽", "", "inc", "b")}${kpi("Срок", "23 года", "", "chart", "w")}${kpi("Итог", "×18,1", "pos", "up", "g")}</div>
<div class="sl"><label><span>Сумма</span><b>100 000 ₽</b></label><div class="tr"><i style="width:34%"></i><u style="left:34%"></u></div></div>
<div class="sl"><label><span>Срок</span><b>23 года</b></label><div class="tr"><i style="width:77%"></i><u style="left:77%"></u></div></div>
<div class="chips"><span class="a">Стратегия 60/40</span><span>Акции</span><span class="w">Облигации</span></div>${simChart()}`;

const EXP = [["Жильё", 58, P.deep], ["Еда", 36.5, P.blue], ["Транспорт", 21, P.acc], ["Подписки", 14.8, P.warm], ["Прочее", 12, P.coral]];   // сумма 142,3 тыс.
const ex = () => `<p class="sr-only">Учёт расходов за месяц: доходы 230 000, расходы 142 300, сбережения 38 процентов (пример); структура расходов по категориям.</p>
<div class="sct">Расходы · месяц</div><div class="kp3">${kpi("Доходы", "230 000 ₽", "pos", "inc", "g")}${kpi("Расходы", "−142 300 ₽", "neg", "exp", "r")}${kpi("Сбережения", "38 %", "bl", "save", "b")}</div>
<div class="stack" aria-hidden="true">${EXP.map((r) => `<i style="--w:${r[1] / 142.3 * 100}%;background:${r[2]}"></i>`).join("")}</div>
<ul class="legend">${EXP.map((r) => `<li><i style="background:${r[2]}" aria-hidden="true"></i><span>${r[0]}</span><b>${String(r[1]).replace(".", ",")} тыс.</b></li>`).join("")}</ul>
<div class="chips" style="margin-top:10px"><span class="a">Цель: подушка 6 месяцев</span><span class="w">Откладывать 38 %</span></div>`;

export const SCREENS = { bt, sc, pf, np, kb, sim, ex };

const capBt = () => `Бэктест портфелей и стратегий${V.real.bt ? ` · пример: ${V.name}, данные сайта` : " · пример экрана"}`;

/** Окно в герое: экраны по порядку. c1/c2 — плавающие плашки: [значение, подпись]. */
export const HERO = [
  { k: "bt", n: "Бэктест", u: "/tools/backtest", cap: capBt, c1: () => [V.cagr, `CAGR, ${V.span}`], c2: () => [V.dd, "макс. просадка"] },
  { k: "sc", n: "Скринеры", u: "/screener/stocks", cap: () => `Скринеры: акции, облигации, фонды, индексы, НПФ${V.real.sc ? " · лидеры по рейтингу" : " · пример экрана"} · тренд схематично`,
    c1: () => [V.count, "бумаг с коэффициентами"], c2: () => ["5 видов", "активов в одном месте"] },
  { k: "pf", n: "Мой портфель", u: "/my", cap: () => "Мой портфель: учёт и ребалансировки · пример экрана", c1: () => ["+5,7 %", "результат · XIRR 10,7 % (пример)"], c2: () => ["1 057 000 ₽", "стоимость портфеля (пример)"] },
  { k: "np", n: "НПФ", u: "/npf", cap: () => "НПФ: рейтинг фондов · пример экрана", c1: () => ["2013–2025", "данные Банка России"], c2: () => [V.npf, "фонда в мониторинге"] },
];

/** Шесть шагов «От идеи до портфеля». soon — раздел ещё не готов (экран условный). */
export const JOURNEY = [
  { k: "kb", verb: "Узнать", name: "База знаний", open: "Открыть базу знаний", href: "/learn", soon: true, u: "/learn",
    text: "Основы простым языком: от первого рубля до облигаций, дивидендов и налогов.", c1: () => ["178", "урока (пример)"], c2: () => ["8", "курсов (пример)"] },
  { k: "sim", verb: "Потренироваться", name: "Симулятор инвестиций", open: "Открыть симулятор", href: "/simulator", soon: true, u: "/simulator",
    text: "Что было бы, если вложить в 2003-м. Пробуйте суммы и сроки без риска.", c1: () => ["×18,1", "за 23 года (пример)"], c2: () => ["1 810 461 ₽", "итог (пример)"] },
  { k: "bt", verb: "Проверить", name: "Бэктест", open: "Открыть бэктест", href: "/tools/backtest", u: "/tools/backtest",
    text: "Прогоните стратегию на истории: доходность, просадки, коэффициенты, сравнение с индексами.", c1: () => [V.cagr, "CAGR"], c2: () => [V.dd, "макс. просадка"] },
  { k: "sc", verb: "Выбрать", name: "Скринеры", open: "Открыть скринеры", href: "/screener/stocks", u: "/screener/stocks",
    text: "Акции, облигации, фонды, индексы и НПФ — с фильтрами, логотипами и рейтингами.", c1: () => [V.count, "бумаг с коэффициентами"], c2: () => ["5 видов", "активов"] },
  { k: "pf", verb: "Вести", name: "Мой портфель", open: "Открыть мой портфель", href: "/my", u: "/my",
    text: "Учёт операций, XIRR и ребалансировка. Данные хранятся только у вас.", c1: () => ["+5,7 %", "XIRR 10,7 % (пример)"], c2: () => ["1 057 000 ₽", "стоимость (пример)"] },
  { k: "ex", verb: "Планировать бюджет", name: "Учёт расходов", open: "Открыть учёт расходов", href: "/budget", soon: true, u: "/budget",
    text: "Личный бюджет рядом с портфелем: сколько откладывать каждый месяц.", c1: () => ["−142 300 ₽", "за месяц (пример)"], c2: () => ["38 %", "норма сбережений (пример)"] },
];
