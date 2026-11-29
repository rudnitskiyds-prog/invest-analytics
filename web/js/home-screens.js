// Мокапы главной. Герой — «обзор платформы»: одна сцена-витрина с плитками всех разделов (overview, TILES) и курсором;
// блок «От идеи до портфеля» — подробные экраны разделов (SCREENS, JOURNEY), отличающиеся от героя и друг от друга раскладкой.
// Расчётов нет. Числа бэктеста и скринера — из данных сайта (portfolios.json, symbol_stats.json), как только загружены
// (V.real.*); остальное — пример (бейдж «пример» в шапке окна). Иконок в мокапах нет: у показателей только подпись и значение. Линии рисуются по готовым рядам из JSON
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
  name: "Портфель 60/40", span: "2003–2026", cagr: "+13,0 %", dd: "−48,9 %", ddYear: "2008", sharpe: "0,32", vol: "13,6 %", updated: "",
  geom: null,                        // геометрия графика по реальным рядам (см. btGeom)
  stocks: [
    { t: "SBER", name: "Сбербанк", cagr: 0.221, sh: "0,71", vol: "27,4 %", dd: "−41,2 %" }, { t: "GAZP", name: "Газпром", cagr: -0.032, sh: "−0,12", vol: "31,0 %", dd: "−68,5 %" },
    { t: "LKOH", name: "Лукойл", cagr: 0.184, sh: "0,63", vol: "26,1 %", dd: "−44,0 %" }, { t: "YDEX", name: "Яндекс", cagr: 0.31, sh: "0,94", vol: "35,2 %", dd: "−39,8 %" },
    { t: "MOEX", name: "Мосбиржа", cagr: 0.176, sh: "0,58", vol: "24,8 %", dd: "−36,5 %" }],
  blog: [],                          // первые посты blog.json (page-home.js); пусто — запасной экран без фото
  count: "—", indices: "14", npf: "33",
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

const kpi = (label, val, cls, tone) => `<div class="kpi k-${tone}"><span class="kh"><span>${label}</span></span><b class="${cls}">${esc(val)}</b></div>`;
const live = (real) => `<span class="live${real ? "" : " ex"}"><i></i>${real ? `обновлено ${esc(V.updated)}` : "пример"}</span>`;
const track = (pct) => `<div class="tr"><i style="width:${pct}%"></i><u style="left:${pct}%"></u></div>`;

/** График бэктеста (линия портфеля, бенчмарк, полоса просадок) по геометрии g. */
function btChart(g, cls = "") {
  const id = `g${++uid}`;
  const eb = g.endBench && Math.abs(g.endBench.y - g.endMain.y) < 9 ? { ...g.endBench, y: g.endMain.y + (g.endBench.y >= g.endMain.y ? 9 : -9) } : g.endBench;
  return `<div class="chart ${cls}"><div class="plot"><svg viewBox="0 0 400 200" preserveAspectRatio="none" aria-hidden="true">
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
}

// ---------------------------------------------------------------- «От идеи до портфеля»: подробные экраны разделов

/** Бэктест: слева панель параметров, справа результат (график с просадкой и таблица метрик за весь период). */
const bt = () => {
  const g = V.geom || (V.geom = sampleGeom());
  return `<p class="sr-only">Бэктест: слева параметры портфеля ${esc(V.name)}, справа график за ${esc(V.span)} с полосой просадок и таблица показателей: CAGR ${esc(V.cagr)}, волатильность ${esc(V.vol)}, максимальная просадка ${esc(V.dd)}, Шарп ${esc(V.sharpe)}${V.real.bt ? "" : "; пример экрана"}.</p>
<div class="lay lay-bt"><aside class="params"><div class="sct">Параметры</div>
<div class="prm"><label><span>Акции</span><b>60 %</b></label>${track(60)}</div>
<div class="prm"><label><span>Облигации</span><b>40 %</b></label>${track(40)}</div>
<dl class="prm-l"><div><dt>Период</dt><dd>${esc(V.span)}</dd></div><div><dt>Ребалансировка</dt><dd>раз в год</dd></div><div><dt>Комиссии</dt><dd>0,1 %</dd></div><div><dt>Бенчмарк</dt><dd>IMOEX</dd></div></dl></aside>
<div class="res"><div class="sh"><div class="sct">${esc(V.name)}</div>${live(V.real.bt)}</div>${btChart(g, "ch-bt")}
<table class="tb tb-m"><thead><tr><th>Показатель, весь период</th><th>Портфель</th></tr></thead><tbody>
<tr><td>CAGR</td><td><b class="pos">${esc(V.cagr)}</b></td></tr><tr><td>Волатильность</td><td><b>${esc(V.vol)}</b></td></tr>
<tr><td>Макс. просадка</td><td><b class="neg">${esc(V.dd)}</b></td></tr><tr><td>Шарп</td><td><b>${esc(V.sharpe)}</b></td></tr></tbody></table></div></div>`;
};

const cb = (t, on) => `<span class="cb${on ? " on" : ""}">${t}</span>`;

/** Скринеры: слева панель фильтров (чекбоксы, диапазоны), справа таблица с логотипами, CAGR-пилюлями и колонками рисков. */
const sc = () => `<p class="sr-only">Скринер акций: слева фильтры по типу, сектору, CAGR и Шарпу, справа таблица бумаг с логотипами, CAGR, Шарпом, волатильностью и просадкой${V.real.sc ? "" : "; пример экрана"}.</p>
<div class="lay lay-sc"><aside class="filters"><div class="sct">Фильтры</div>
<div class="fg"><span class="fl">Тип</span>${cb("Акции", 1)}${cb("Облигации")}${cb("Фонды")}</div>
<div class="fg"><span class="fl">Сектор</span>${cb("Финансы", 1)}${cb("Нефть и газ", 1)}${cb("ИТ")}${cb("Металлы")}</div>
<div class="fg"><label class="fl"><span>CAGR от</span><b>10 %</b></label>${track(40)}</div>
<div class="fg"><label class="fl"><span>Шарп от</span><b>0,3</b></label>${track(30)}</div></aside>
<div class="res"><div class="sh"><div class="sct">Скринер акций</div><small class="cnt">найдено ${esc(V.count)}</small></div>
<table class="tb tb-sc"><colgroup><col style="width:34%"><col style="width:18%"><col style="width:14%"><col class="c-sp" style="width:16%"><col class="c-sp" style="width:18%"></colgroup>
<thead><tr><th>Бумага</th><th class="sorted">CAGR ▼</th><th>Шарп</th><th class="c-sp">Волатильность</th><th class="c-sp">Макс. просадка</th></tr></thead><tbody>${V.stocks.map((r, i) => {
    const up = r.cagr >= 0;
    return `<tr${i === 0 ? ' class="hl"' : ""}><td><div class="who"><span data-logo="${esc(r.t)}" data-kind="share"></span><span class="nm"><b>${esc(r.t)}</b><small>${esc(r.name || "")}</small></span></div></td>
<td><span class="pill ${up ? "pos" : "neg"}">${esc(signedStr(r.cagr))}</span></td><td>${esc(r.sh)}</td><td class="c-sp">${esc(r.vol || "")}</td><td class="c-sp">${esc(r.dd || "")}</td></tr>`;
  }).join("")}</tbody></table></div></div>`;

const OPS = [["Покупка", "buy", "SBER", "share", "SBER", "12.11.2026", "−34 200 ₽"], ["Дивиденд", "div", "LKOH", "share", "LKOH", "05.11.2026", "+4 130 ₽"],
  ["Взнос", "dep", null, null, "Пополнение", "01.11.2026", "+50 000 ₽"], ["Продажа", "sell", "GAZP", "share", "GAZP", "22.10.2026", "+18 600 ₽"],
  ["Покупка", "buy", "SU26238RMFS4", "bond", "ОФЗ 26238", "15.10.2026", "−52 000 ₽"], ["Покупка", "buy", "LQDT", "fund", "LQDT", "01.10.2026", "−25 000 ₽"]];

/** Мой портфель: журнал операций и график динамики стоимости с вкладами. */
const pf = () => `<p class="sr-only">Пример экрана. Мой портфель: стоимость 1 057 000 рублей при вложенных 1 000 000, слева журнал последних операций, справа график стоимости и вкладов.</p>
<div class="lay lay-pf"><div class="val"><div><small>Стоимость портфеля</small><b class="big" data-count="1057000">${fmtRub(1057000)}</b></div><span class="pill pos lg">+5,7 % · XIRR 10,7 %</span></div>
<div class="pf2"><div class="jrn"><div class="sct">Журнал операций</div><ul class="ops">${OPS.map((r) => `<li><span class="pill op-${r[1]}">${r[0]}</span><div class="who">${r[2]
    ? `<span data-logo="${r[2]}" data-kind="${r[3]}"></span>` : `<span class="cash" aria-hidden="true">₽</span>`}<span class="nm"><b>${esc(r[4])}</b><small>${r[5]}</small></span></div><b class="amt ${r[6].startsWith("−") ? "neg" : "pos"}">${r[6]}</b></li>`).join("")}</ul></div>
<div class="dyn"><div class="sct">Стоимость и вклады</div><div class="chart"><div class="plot"><svg viewBox="0 0 400 160" preserveAspectRatio="none" aria-hidden="true">
<defs><linearGradient id="gd${++uid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${P.acc}" stop-opacity=".4"/><stop offset="1" stop-color="${P.acc}" stop-opacity="0"/></linearGradient></defs>
<path d="M0 140 C50 134 90 126 140 110 S220 86 270 66 S350 34 400 22 L400 160 L0 160 Z" fill="url(#gd${uid})"/>
<path class="dl" pathLength="1" d="M0 142 H60 V128 H130 V114 H200 V98 H270 V82 H340 V62 H400" fill="none" stroke="#9FB3C2" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
<path class="dl" pathLength="1" d="M0 140 C50 134 90 126 140 110 S220 86 270 66 S350 34 400 22" fill="none" stroke="${P.blue}" stroke-width="2.5" vector-effect="non-scaling-stroke"/></svg>
<span class="end e1" style="top:6%">1 057 000 ₽</span><span class="end e2" style="top:38%">Вложено: 1 000 000 ₽</span></div></div>
<div class="chips"><span class="a">Стоимость</span><span>Вклады</span></div></div></div></div>`;

const KB_FALLBACK = [["Рынки", "Обзор рынка за неделю"], ["Облигации", "Итоги аукционов и доходности"], ["Грамотность", "С чего начать личный бюджет"]];
/** Блог: мини-каталог — крупная карточка с обложкой и две мини-карточки. Обложки — заглушки [data-cover], page-home.js подставляет <img> (blog.json). */
const kb = () => {
  const posts = V.blog.length >= 3 ? V.blog.slice(0, 3) : null;
  const item = (i) => ({ topic: posts ? posts[i].topic_label : KB_FALLBACK[i][0], title: posts ? posts[i].title : KB_FALLBACK[i][1] });
  const cv = (i) => (posts ? `<span class="kb-cv" data-cover="${i}"></span>` : '<span class="kb-cv kb-cv-empty" aria-hidden="true"></span>');
  const mini = (i) => `<div class="kb-m">${cv(i)}<span class="kb-t"><small>${esc(item(i).topic)}</small><b>${esc(item(i).title)}</b></span></div>`;
  return `<p class="sr-only">Блог: каталог материалов, крупная карточка и две мини-карточки с обложками${posts ? "" : "; пример экрана"}.</p>
<div class="sct">Блог · обзоры и разборы</div><div class="kb-cat"><div class="kb-f">${cv(0)}<span class="kb-t"><small>${esc(item(0).topic)}</small><b>${esc(item(0).title)}</b><i>Читать →</i></span></div>
<div class="kb-row">${mini(1)}${mini(2)}</div></div>`;
};

const simChart = () => {
  const id = `g${++uid}`;
  return `<div class="chart ch-sim"><div class="plot"><svg viewBox="0 0 400 130" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${P.acc}" stop-opacity=".4"/><stop offset="1" stop-color="${P.acc}" stop-opacity="0"/></linearGradient></defs>
<path d="M0 121 C60 114 90 108 130 96 S200 70 240 56 S330 28 400 8 L400 130 L0 130 Z" fill="url(#${id})"/>
<path class="dl" pathLength="1" d="M0 121 C70 118 120 114 170 108 S280 96 400 84" fill="none" stroke="#9FB3C2" stroke-width="1.4" vector-effect="non-scaling-stroke"/>
<path class="dl" pathLength="1" d="M0 120 C60 114 90 108 130 96 S200 70 240 56 S330 28 400 8" fill="none" stroke="${P.blue}" stroke-width="2.5" vector-effect="non-scaling-stroke"/></svg>
<span class="end e1" style="top:6%">1 810 461 ₽</span><span class="end e2" style="top:60%">Вложено: 100 000 ₽</span></div></div>`;
};
const sim = () => `<p class="sr-only">Симулятор: пример: 100 000 рублей за 23 года по стратегии 60/40 вырастают до 1 810 461 рубля, в 18,1 раза; таблица сценариев.</p>
<div class="sct">Симулятор: вложить и подождать</div><div class="kp3">${kpi("Сумма", "100 000 ₽", "", "b")}${kpi("Срок", "23 года", "", "w")}${kpi("Итог", "×18,1", "pos", "g")}</div>
<div class="sl"><label><span>Сумма</span><b>100 000 ₽</b></label>${track(34)}</div>
<div class="sl"><label><span>Срок</span><b>23 года</b></label>${track(77)}</div>
<div class="chips"><span class="a">Стратегия 60/40</span><span>Акции</span><span class="w">Облигации</span></div>${simChart()}
<table class="tb tb-m"><thead><tr><th>Сценарий</th><th>Итог</th><th>Кратность</th></tr></thead><tbody><tr><td>Облигации</td><td>612 400 ₽</td><td>×6,1</td></tr><tr><td>Стратегия 60/40</td><td><b>1 810 461 ₽</b></td><td>×18,1</td></tr><tr><td>Акции</td><td>2 940 000 ₽</td><td>×29,4</td></tr></tbody></table>`;

const EXP = [["Жильё", 58, P.deep, 40.8], ["Еда", 36.5, P.blue, 25.7], ["Транспорт", 21, P.acc, 14.8], ["Подписки", 14.8, P.warm, 10.4], ["Прочее", 12, P.coral, 8.4]];   // сумма 142,3 тыс.; [3] — ширина полосы в %
const SAV = [62, 72, 58, 82, 68, 76];   // высоты столбцов примера, %
const ex = () => `<p class="sr-only">Учёт расходов за месяц: доходы 230 000, расходы 142 300, сбережения 38 процентов (пример); структура расходов по категориям и сбережения по месяцам.</p>
<div class="sct">Расходы · месяц</div><div class="kp3">${kpi("Доходы", "230 000 ₽", "pos", "g")}${kpi("Расходы", "−142 300 ₽", "neg", "r")}${kpi("Сбережения", "38 %", "bl", "b")}</div>
<div class="stack" aria-hidden="true">${EXP.map((r) => `<i style="--w:${r[3]}%;background:${r[2]}"></i>`).join("")}</div>
<ul class="legend">${EXP.map((r) => `<li><i style="background:${r[2]}" aria-hidden="true"></i><span>${r[0]}</span><b>${String(r[1]).replace(".", ",")} тыс.</b></li>`).join("")}</ul>
<div class="sct" style="margin-top:12px">Сбережения по месяцам, %</div><div class="mbars" aria-hidden="true">${SAV.map((v, i) => `<div><i style="--h:${v}%"></i><small>${["Июн", "Июл", "Авг", "Сен", "Окт", "Ноя"][i]}</small></div>`).join("")}</div>
<div class="chips" style="margin-top:10px"><span class="a">Цель: подушка 6 месяцев</span><span class="w">Откладывать 38 %</span></div>`;

export const SCREENS = { bt, sc, pf, kb, sim, ex };

// ---------------------------------------------------------------- герой: обзор платформы (плитки разделов и курсор)

/** Плитки героя по порядку обхода курсором. u — адрес в строке окна; soon — раздел ещё не готов. */
export const TILES = [
  { k: "bt", n: "Бэктест", u: "/tools/backtest" }, { k: "sc", n: "Скринеры", u: "/screener/stocks" }, { k: "pf", n: "Мой портфель", u: "/my" },
  { k: "np", n: "НПФ", u: "/npf" }, { k: "kb", n: "Блог", u: "/blog" }, { k: "sim", n: "Симулятор", u: "/simulator", soon: true },
  { k: "ex", n: "Учёт расходов", h: "Расходы", u: "/budget", soon: true },
];

const tile = (t, body) => `<div class="ov-t ov-${t.k}${t.soon ? " is-soon" : ""}" data-name="${t.n}"><span class="ov-h">${t.h || t.n}${t.soon ? '<em class="ov-soon">Скоро</em>' : ""}</span>${body}</div>`;
const SEG = [[34, 0], [26, -34], [18, -60], [12, -78], [10, -90]].map(([d, o], i) => `<circle cx="21" cy="21" r="15.9" pathLength="100" style="--d:${d};stroke:${DONUT[i]};stroke-dashoffset:${o}"/>`);
const NPF_ROWS = [["НПФ 1", 100], ["НПФ 2", 89], ["НПФ 3", 88], ["НПФ 4", 85]];   // обезличенный пример: ширина полосы в %
const BODY = {
  bt: () => {
    const g = V.geom || (V.geom = sampleGeom());
    return `<svg class="ov-ln" viewBox="0 0 400 200" preserveAspectRatio="none" aria-hidden="true"><path d="${g.area}" fill="${P.acc}" fill-opacity=".25"/>
<path d="${g.main}" fill="none" stroke="${P.blue}" stroke-width="2.4" stroke-linejoin="round" vector-effect="non-scaling-stroke"/><path d="${g.ddArea}" fill="${P.coral}" fill-opacity=".55"/></svg>
<b class="ov-v pos">${esc(V.cagr)}</b>`;
  },
  sc: () => `<ul class="ov-rank">${V.stocks.slice(0, 4).map((r) => `<li><span data-logo="${esc(r.t)}" data-kind="share" data-size="16"></span><span class="ov-tk">${esc(r.t)}</span><span class="pill ${r.cagr >= 0 ? "pos" : "neg"}">${esc(signedStr(r.cagr))}</span></li>`).join("")}</ul>`,
  pf: () => `<svg class="ov-don" viewBox="0 0 42 42" aria-hidden="true"><circle cx="21" cy="21" r="15.9" fill="none" stroke="#EEF1F3" stroke-width="7"/><g fill="none" stroke-width="7" transform="rotate(-90 21 21)">${SEG.join("")}</g></svg>`,
  np: () => `<div class="ov-bars">${NPF_ROWS.map((r) => `<div><span>${r[0]}</span><div class="ov-bar"><i style="--w:${r[1]}%"></i></div></div>`).join("")}</div>`,
  kb: () => `<div class="ov-covers" aria-hidden="true">${V.blog.length >= 2 ? V.blog.slice(0, 3).map((_, i) => `<span class="ov-cv" data-cover="${i}"></span>`).join("")
    : '<span class="ov-cv"></span><span class="ov-cv"></span><span class="ov-cv"></span>'}</div>`,
  sim: () => `<svg class="ov-ln ov-ln-s" viewBox="0 0 400 130" preserveAspectRatio="none" aria-hidden="true"><path d="M0 120 C60 114 90 108 130 96 S200 70 240 56 S330 28 400 8" fill="none" stroke="${P.blue}" stroke-width="2.4" vector-effect="non-scaling-stroke"/></svg>`,
  ex: () => `<div class="ov-stack" aria-hidden="true">${EXP.map((r) => `<i style="flex:${r[3]};background:${r[2]}"></i>`).join("")}</div>`,
};

/** Сцена героя: витрина разделов + курсор с меткой. Курсор двигает page-home.js (по плиткам, в процентах сцены). */
export const overview = () => `<p class="sr-only">Обзор платформы FinServ, пример: бэктест портфелей, скринеры акций, облигаций и фондов, учёт портфеля, рейтинг НПФ; блог с обзорами рынков и разборами; разделы «Симулятор» и «Учёт расходов» скоро появятся.</p>
<div class="ov" aria-hidden="true">${TILES.map((t) => tile(t, BODY[t.k]())).join("")}<span class="ov-cur"><svg viewBox="0 0 16 20" width="16" height="20"><path d="M1 1l13 8.5-5.6 1.2L6 17z" fill="#29333A" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg><span class="ov-tag"></span></span></div>`;

/** Шесть шагов «От идеи до портфеля». soon — раздел ещё не готов (экран условный). */
export const JOURNEY = [
  { k: "kb", verb: "Узнать", name: "Блог", open: "Открыть блог", href: "/blog", u: "/blog",
    text: "Обзоры рынков и разборы по финансовой грамотности: коротко, с первичными источниками.", c1: () => ["Обзоры", "рынков и компаний"], c2: () => ["Разборы", "по финансовой грамотности"] },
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
