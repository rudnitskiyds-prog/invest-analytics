// Инструмент «Корреляции активов». Матрица и сводка — web/lib/frontier.js (correlations).

import { corrTable } from "./charts.js";
import { $, errorNotice, h, nextFrame, notice, withBusy } from "./dom.js";
import { assetLabel, engine, requireEngine, UserError } from "./engine.js";
import { assetChips, bindValue, FREQ_LABELS, globals, pickedAssets, readDates } from "./fields.js";
import { fmtDate, fmtNum } from "./format.js";
import { getMany } from "./source.js";
import * as S from "./state.js";

let last = null;
let running = false;

export function init() {
  bindValue("cr-extra", "cx");
  bindValue("cr-from", "cfrom");
  bindValue("cr-till", "ctill");
  assetChips($("#cr-assets"), "ca");
  $("#cr-form").addEventListener("submit", (e) => {
    e.preventDefault();
    run();
  });
}

export function onShow() {
  if (running || !engine.ok) return;
  // частоту могли сменить на другой странице
  if (last ? last.freq !== globals().freq : S.isDemo() || S.get("crun") === "1") run();
}

export function onGlobalChange() {
  if (last && !running) run();
}

async function run() {
  if (running) return;
  running = true;
  const out = $("#cr-out");
  try {
    await withBusy($("#cr-run"), $("#cr-status"), async (status) => {
      try {
        const E = requireEngine();
        const { freq, freqForced } = globals();
        const { from, till } = readDates("cfrom", "ctill");
        const keys = pickedAssets("ca", "cx");
        if (keys.length < 2 || keys.length > 10) throw new UserError(`Выберите от 2 до 10 активов (сейчас ${keys.length}).`);
        const { series, errors } = await getMany(keys, from, till, (d, t) => status(`Загрузка рядов: ${d} из ${t}…`));
        const warnings = Object.values(errors).map((e) => ({ text: e.message, offerDemo: e.offerDemo }));
        if (freqForced) warnings.push({ text: "Демо-данные месячные: корреляции посчитаны по месячным доходностям." });
        const ok = keys.filter((k) => series[k]);
        if (ok.length < 2) {
          out.replaceChildren(notice("error", "Недостаточно данных: загружено меньше двух активов.",
            { offerDemo: warnings.some((w) => w.offerDemo) }), ...warnings.map((w) => notice("warn", w.text, w)));
          last = null;
          return;
        }
        status("Расчёт…");
        await nextFrame();
        const byKey = Object.fromEntries(ok.map((k) => [k, series[k]]));
        const tail = E.data.commonEnd(byKey);
        if (tail.cut && (!till || tail.end < till)) warnings.push({ text: `${tail.key}: данные есть только до ${fmtDate(tail.end)}, поэтому все активы посчитаны по эту дату.` });
        if (freq === "D" && ok.includes("GOLD_CBR")) warnings.push({ text: "Учётная цена золота Банка России выходит по другому календарю, поэтому дневные корреляции с ней неточны. Возьмите недельную или месячную частоту." });
        const frame = E.data.sliceFrame(E.data.alignFrame(byKey, { mode: "common" }), from, till && till < tail.end ? till : tail.end);
        if (frame.dates.length < 6) throw new UserError("Слишком короткий общий период данных для расчёта корреляций.");
        last = { freq, warnings, c: E.frontier.correlations(frame, { freq }) };
        S.set({ crun: "1" });
        render();
      } catch (e) {
        last = null;
        out.replaceChildren(errorNotice(e));
      }
    });
  } finally {
    running = false;
  }
}

function meaning(avg) {
  if (avg >= 0.7) return "Активы в основном движутся вместе: когда падает один, обычно падают и остальные. Такой набор слабо защищает от просадок — добавьте актив другого класса (облигации, золото).";
  if (avg >= 0.3) return "Связь умеренная: часть колебаний активы гасят друг у друга, но в плохие периоды всё ещё могут снижаться одновременно.";
  return "Связь в среднем слабая: активы часто движутся независимо или в разные стороны, поэтому смесь из них обычно колеблется меньше, чем в среднем её части. Посмотрите и на самую связанную пару: средняя может это скрывать.";
}

function render() {
  const { c, warnings, freq } = last;
  const out = $("#cr-out");
  const pair = (p) => (p && Number.isFinite(p.value)
    ? [h("b", {}, assetLabel(p.a)), " и ", h("b", {}, assetLabel(p.b)), ": ", h("b", { class: "num" }, fmtNum(p.value, 2)), "."]
    : ["—"]);
  out.replaceChildren(
    ...warnings.map((w) => notice("warn", w.text, w)),
    h("section", { class: "card corr-card" },
      h("h3", { class: "card-title" }, "Матрица корреляций"),
      h("p", { class: "card-sub" }, "1 — движутся вместе, 0 — независимо, −1 — в разные стороны"),
      corrTable(c.keys, (k) => k, (i, j) => c.matrix[i][j], "Актив"),
      h("div", { class: "hm-legend" }, h("span", {}, "−1"), h("i", { class: "hm-scale" }), h("span", {}, "+1"))),
    h("section", { class: "card prose" },
      h("h3", { class: "card-title" }, "Что видно"),
      h("p", {}, "Средняя корреляция по всем парам: ", h("b", { class: "num" }, fmtNum(c.avg, 2)), "."),
      h("p", {}, "Самая связанная пара — ", ...pair(c.maxPair)),
      h("p", {}, "Самая слабо связанная пара — ", ...pair(c.minPair)),
      h("p", {}, `Наблюдений: ${fmtNum(c.nObs)} (доходности ${FREQ_LABELS[freq]}), период ${fmtDate(c.from)} — ${fmtDate(c.to)}.`),
      h("h3", { class: "card-title" }, "Что это значит для диверсификации"),
      h("p", {}, Number.isFinite(c.avg) ? meaning(c.avg) : "Среднюю корреляцию посчитать не удалось."),
      c.keys.includes("RUONIA") ? h("p", {}, "Денежный рынок (RUONIA) почти не колеблется, и его корреляции близки к нулю сами по себе: по ним нельзя судить о защите от просадок.") : null,
      h("p", { class: "hint" }, "Корреляция посчитана по прошлому и со временем меняется; в кризисы связь между активами часто усиливается.")));
}

export function rerender() {
  if (last) render();
}
