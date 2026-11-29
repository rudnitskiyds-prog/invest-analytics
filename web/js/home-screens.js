// Экраны «окна продукта» на главной (герой и блок «От идеи до портфеля»): разметка по макету design-variants/final.html.
// Расчётов нет. Числа бэктеста и скринера — из данных сайта (portfolios.json, symbol_stats.json), как только загружены
// (V.real.*); остальное — пример, и подпись под окном об этом говорит.

import { fmtPct } from "./format.js";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const signedStr = (x, d = 1) => (Number.isFinite(x) ? (x > 0 ? "+" : "") + fmtPct(x, d) : "—");

/** Значения экранов. Пример, пока данные не загружены; real.* — пришли из данных сайта. */
export const V = {
  name: "Портфель 60/40", span: "2003–2026", cagr: "+13,0 %", dd: "−48,9 %", sharpe: "0,71",
  line: null,                        // {main: "d", bench: "d"} — линии по реальному ряду
  stocks: [["GE", "GEMA", "+86,6 %", "1,17"], ["RZ", "RZSB", "+46,4 %", "0,86"], ["LS", "LSNGP", "+36,7 %", "0,89"],
    ["PM", "PMSB", "+39,0 %", "0,86"], ["SB", "SBER", "+22,1 %", "0,71"]],
  count: "270", indices: "14", npf: "33",
  real: { bt: false, sc: false },
};

const COLORS = ["#21a038", "#2b66c9", "#d12d2d", "#6c8ebf", "#8a6fb5"];

/** Пути линий по рядам [[дата, значение]] (только масштабирование для рисования): общие шкалы по датам и значениям. */
export function linePaths(main, bench, w = 400, hh = 150) {
  const t = (p) => Date.parse(p[0]);
  const pts = [...main, ...bench].filter((p) => Number.isFinite(p[1]) && Number.isFinite(t(p)));
  const lo = Math.min(...pts.map((p) => p[1]));
  const span = Math.max(...pts.map((p) => p[1])) - lo || 1;
  const t0 = Math.min(...pts.map(t));
  const tspan = Math.max(...pts.map(t)) - t0 || 1;
  const path = (v) => (v.length > 1 ? `M${v.map((p) => `${((t(p) - t0) / tspan * w).toFixed(1)} ${(hh - 8 - (p[1] - lo) / span * (hh - 16)).toFixed(1)}`).join(" L")}` : "");
  return { main: path(main), bench: path(bench) };
}

const bt = () => `<div class="sct">${esc(V.name)}</div>
<div class="chips"><span class="a">${esc(V.name)}</span><span>${esc(V.span)}</span></div>
<div class="kp3"><div>CAGR<b>${esc(V.cagr)}</b></div><div>Просадка<b class="neg">${esc(V.dd)}</b></div><div>Шарп<b>${esc(V.sharpe)}</b></div></div>
<svg class="line" viewBox="0 0 400 150" width="100%" preserveAspectRatio="none" aria-hidden="true">
<path pathLength="1" d="${V.line ? V.line.bench : "M0 134 C50 130 80 132 110 122 S170 118 200 108 S270 100 300 90 S360 80 400 70"}" fill="none" stroke="#b8c2bd" stroke-width="2" vector-effect="non-scaling-stroke"/>
<path pathLength="1" d="${V.line ? V.line.main : "M0 132 C40 128 60 126 90 112 S140 100 170 84 S230 90 260 62 S330 40 400 18"}" fill="none" style="stroke:var(--hx-deep)" stroke-width="3" vector-effect="non-scaling-stroke"/></svg>`;

const sc = () => `<div class="sct">Скринер акций</div><div class="chips"><span class="a">Акции</span><span>Облигации</span><span>Фонды</span><span>Индексы</span><span>НПФ</span></div>
<table class="tb"><thead><tr><th>Бумага</th><th>CAGR</th><th>Шарп</th></tr></thead><tbody>${V.stocks.map((r, i) =>
    `<tr><td><span class="mn" style="background:${COLORS[i % COLORS.length]}">${esc(r[0])}</span>${esc(r[1])}</td><td class="pos">${esc(r[2])}</td><td>${esc(r[3])}</td></tr>`).join("")}</tbody></table>`;

const pf = () => `<div class="sct">Мой портфель</div><div class="pg"><svg class="don" viewBox="0 0 42 42" width="150" aria-hidden="true"><g fill="none" stroke-width="7" transform="rotate(-90 21 21)">
<circle cx="21" cy="21" r="15.9" pathLength="100" style="--d:38;stroke:var(--hx-deep)"/><circle cx="21" cy="21" r="15.9" pathLength="100" style="--d:28;stroke:var(--hx-acc);stroke-dashoffset:-38"/>
<circle cx="21" cy="21" r="15.9" pathLength="100" style="--d:18;stroke:var(--hx-coral);stroke-dashoffset:-66"/><circle cx="21" cy="21" r="15.9" pathLength="100" style="--d:16;stroke:var(--hx-n2);stroke-dashoffset:-84"/></g></svg>
<div><table class="tb"><thead><tr><th>Позиция</th><th>Доля</th><th>Дрейф</th></tr></thead><tbody><tr><td>SBER</td><td>38 %</td><td class="neg">+3 п.п.</td></tr><tr><td>LQDT</td><td>28 %</td><td>0</td></tr>
<tr><td>OFZ 26238</td><td>18 %</td><td class="pos">−2 п.п.</td></tr><tr><td>Деньги</td><td>16 %</td><td>—</td></tr></tbody></table></div></div>
<div class="chips" style="margin-top:12px"><span class="a">Ребалансировка: продать 3 лота SBER</span><span>Календарь .ics</span></div>`;

const NPF_ROWS = [["Авиаполис", 24.4], ["Атомфонд", 21.8], ["Транснефть", 21.5], ["Альфа", 20.7], ["Альянс", 20.3], ["Ростех", 19.6], ["Профессиональный", 19.3]];
const np = () => `<div class="sct">Рейтинг НПФ · доходность за год</div><div class="chips"><span class="a">Резервы</span><span>Накопления</span></div>${NPF_ROWS.map((r, i) =>
  `<div class="rk"><span class="muted">${i + 1}</span><span>${esc(r[0])}</span><div class="b"><i style="--w:${(r[1] / 24.4 * 100).toFixed(0)}%"></i></div><b>${String(r[1]).replace(".", ",")} %</b></div>`).join("")}`;

const kb = () => `<div class="sct">Академия · дорожная карта</div><div class="road">${["Основы", "С нуля", "Дивиденды", "Облигации", "Фонды", "Налоги"].map((x, i) =>
  `<div class="${i < 3 ? "d" : i === 3 ? "c" : ""}"><i>${i < 3 ? "✓" : i + 1}</i>${x}</div>`).join("")}</div>
<div class="lesson"><div class="lcv">24</div><div><small>Облигации · курс 4 из 8</small><b>Как читать купон и доходность к погашению</b><small>24 урока · следующий: 12 минут</small><div class="pbar"><i style="width:38%"></i></div></div></div>
<div class="chips" style="margin-top:14px"><span class="a">С нуля</span><span>Дивиденды</span><span>Облигации</span><span>Налоги</span></div>`;

const sim = () => `<div class="sct">Симулятор: вложить и подождать</div><div class="kp3" style="margin-bottom:12px"><div>Сумма<b>100 000 ₽</b></div><div>Срок<b>20 лет</b></div><div>Стратегия<b>60/40</b></div></div>
<div class="sl"><label><span>Сумма</span><b>100 000 ₽</b></label><div class="tr"><i style="width:34%"></i><u style="left:34%"></u></div></div>
<div class="sl"><label><span>Срок</span><b>20 лет</b></label><div class="tr"><i style="width:68%"></i><u style="left:68%"></u></div></div>
<svg class="line" viewBox="0 0 400 130" width="100%" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M0 121 C70 118 120 114 170 108 S280 96 400 84" fill="none" stroke="#b8c2bd" stroke-width="2" vector-effect="non-scaling-stroke"/>
<path pathLength="1" d="M0 120 C60 114 90 108 130 96 S200 70 240 56 S330 28 400 8" fill="none" style="stroke:var(--hx-acc)" stroke-width="3" vector-effect="non-scaling-stroke"/></svg>`;

const EXP = [["Жильё", 19.8, "var(--hx-deep)"], ["Еда", 12.4, "var(--hx-acc)"], ["Транспорт", 6.1, "var(--hx-warm)"], ["Подписки", 2.4, "color-mix(in srgb,var(--hx-deep) 45%,#fff)"], ["Прочее", 1.6, "color-mix(in srgb,var(--hx-deep) 22%,#fff)"]];
const ex = () => `<div class="sct">Расходы · месяц</div><div class="kp3"><div>Доходы<b>230 000 ₽</b></div><div>Расходы<b class="neg">−42 300 ₽</b></div><div>Сбережения<b>18 %</b></div></div>
<div class="bars2">${EXP.map((r) => `<div class="r"><span>${r[0]}</span><div class="t"><i style="--w:${(r[1] / 19.8 * 100).toFixed(0)}%;background:${r[2]}"></i></div><b>${String(r[1]).replace(".", ",")} тыс.</b></div>`).join("")}</div>
<div class="chips" style="margin-top:10px"><span class="a">Цель: подушка 6 месяцев</span><span>Откладывать 18 %</span></div>`;

export const SCREENS = { bt, sc, pf, np, kb, sim, ex };

const capBt = () => `Бэктест портфелей и стратегий${V.real.bt ? ` · пример: ${V.name}, данные сайта` : " · пример экрана"}`;

/** Окно в герое: экраны по порядку. c1/c2 — плавающие плашки: [значение, подпись]. */
export const HERO = [
  { k: "bt", n: "Бэктест", u: "/tools/backtest", cap: capBt, c1: () => [V.cagr, `CAGR, ${V.span}`], c2: () => [V.dd, "макс. просадка"] },
  { k: "sc", n: "Скринеры", u: "/screener/stocks", cap: () => `Скринеры: акции, облигации, фонды, индексы, НПФ${V.real.sc ? " · лидеры по рейтингу" : " · пример экрана"}`,
    c1: () => [V.count, "бумаг с коэффициентами"], c2: () => ["5 видов", "активов в одном месте"] },
  { k: "pf", n: "Мой портфель", u: "/my", cap: () => "Мой портфель: учёт и ребалансировки · пример экрана", c1: () => ["+5,7 %", "результат · XIRR 10,7 % (пример)"], c2: () => ["1 057 000 ₽", "стоимость портфеля (пример)"] },
  { k: "np", n: "НПФ", u: "/npf", cap: () => "НПФ: рейтинг фондов · пример экрана", c1: () => ["2013–2025", "данные Банка России"], c2: () => [V.npf, "фонда в мониторинге"] },
];

/** Шесть шагов «От идеи до портфеля». soon — раздел ещё не готов (экран условный). */
export const JOURNEY = [
  { k: "kb", verb: "Узнать", name: "База знаний", open: "Открыть базу знаний", href: "/learn", soon: true, u: "/learn",
    text: "Основы простым языком: от первого рубля до облигаций, дивидендов и налогов.", c1: () => ["178", "урока (пример)"], c2: () => ["8", "курсов (пример)"] },
  { k: "sim", verb: "Потренироваться", name: "Симулятор инвестиций", open: "Открыть симулятор", href: "/simulator", soon: true, u: "/simulator",
    text: "Что было бы, если вложить в 2003-м. Пробуйте суммы и сроки без риска.", c1: () => ["×18,1", "за 20 лет (пример)"], c2: () => ["1 810 461 ₽", "итог (пример)"] },
  { k: "bt", verb: "Проверить", name: "Бэктест", open: "Открыть бэктест", href: "/tools/backtest", u: "/tools/backtest",
    text: "Прогоните стратегию на истории: доходность, просадки, коэффициенты, сравнение с индексами.", c1: () => [V.cagr, "CAGR"], c2: () => [V.dd, "макс. просадка"] },
  { k: "sc", verb: "Выбрать", name: "Скринеры", open: "Открыть скринеры", href: "/screener/stocks", u: "/screener/stocks",
    text: "Акции, облигации, фонды, индексы и НПФ — с фильтрами, логотипами и рейтингами.", c1: () => [V.count, "бумаг с коэффициентами"], c2: () => ["5 видов", "активов"] },
  { k: "pf", verb: "Вести", name: "Мой портфель", open: "Открыть мой портфель", href: "/my", u: "/my",
    text: "Учёт операций, XIRR и ребалансировка. Данные хранятся только у вас.", c1: () => ["+5,7 %", "XIRR 10,7 % (пример)"], c2: () => ["1 057 000 ₽", "стоимость (пример)"] },
  { k: "ex", verb: "Планировать бюджет", name: "Учёт расходов", open: "Открыть учёт расходов", href: "/budget", soon: true, u: "/budget",
    text: "Личный бюджет рядом с портфелем: сколько откладывать каждый месяц.", c1: () => ["−42 300 ₽", "за месяц (пример)"], c2: () => ["18 %", "норма сбережений (пример)"] },
];
