// «Мой портфель» → Управление: портфели (тип, цели), операции (рыночная бумага / нерыночный актив),
// нерыночные активы и их оценки, импорт и экспорт. Только методы store (web/js/portfolio-store.js) и разбор CSV из web/lib/ledger.js.

import { $, downloadBlob, errorNotice, h, notice, put, tableWrap } from "./dom.js";
import { engine, UserError } from "./engine.js";
import { fmtDate, fmtNum, fmtRub, parseNum } from "./format.js";
import { ASSET_CLASSES, KIND_LABELS, card, empty, today } from "./my-common.js";
import { BENCH_LABELS } from "./my-overview.js";
import { store } from "./portfolio-store.js";
import { href } from "./router.js";

let managePid = null;
let txMode = "market";   // market | asset
const BENCHES = ["MCFTR", "IMOEX", "RGBITR", "MEBCTR"];

const need = (name) => {
  if (typeof store[name] !== "function") throw new UserError(`Действие пока недоступно: в хранилище портфеля нет метода ${name}().`);
  return store[name].bind(store);
};
const field = (label, el, id, hintText = null) => h("div", { class: "field" }, h("label", { for: id }, label), el, hintText ? h("span", { class: "hint" }, hintText) : null);
const num0 = (el) => (el.value.trim() === "" ? 0 : parseNum(el.value));

export function tabManage(ctx) {
  const pfs = ctx.state.portfolios || [];
  if (ctx.example) return exampleView(ctx);
  if (!pfs.some((p) => p.id === managePid)) managePid = ctx.chosen[0]?.id ?? pfs[0]?.id ?? null;
  const tx = managePid != null ? store.transactions(managePid) : [];
  return [
    portfoliosCard(ctx, pfs),
    txCard(ctx, pfs, tx),
    assetsCard(ctx, pfs),
    dataCard(ctx, tx),
  ];
}

function pfPicker(pfs, id, onPick) {
  if (pfs.length < 2) return null;
  const sel = h("select", { id: "mg-pf" }, pfs.map((p) => h("option", { value: p.id, selected: p.id === managePid }, p.name)));
  sel.addEventListener("change", () => { managePid = Number(sel.value); onPick(); queueMicrotask(() => $("#mg-pf")?.focus()); });
  return field("Портфель", sel, "mg-pf");
}

// ---------------------------------------------------------------- портфели

function portfoliosCard(ctx, pfs) {
  const err = h("div", { id: "pf-err" });
  const name = h("input", { type: "text", id: "pf-new", value: "", maxlength: "60", placeholder: "Например, ИИС", autocomplete: "off" });
  const kind = h("select", { id: "pf-new-kind" }, Object.entries(KIND_LABELS).map(([k, v]) => h("option", { value: k }, v)));
  const create = () => {
    try {
      const id = store.createPortfolio(name.value, { kind: kind.value, benchmark: "MCFTR" });
      managePid = id;
      ctx.say("ok", `Портфель «${name.value.trim()}» создан.`);
      ctx.redraw();
    } catch (e) { put(err, errorNotice(e)); }
  };
  const rows = pfs.map((p) => {
    const nm = h("input", { type: "text", value: p.name, maxlength: "60", "aria-label": `Название портфеля «${p.name}»` });
    const kd = h("select", { "aria-label": `Тип портфеля «${p.name}»` }, Object.entries(KIND_LABELS).map(([k, v]) => h("option", { value: k, selected: k === (p.kind || "broker") }, v)));
    const bm = h("select", { "aria-label": `Бенчмарк портфеля «${p.name}»` }, [...new Set([...BENCHES, p.benchmark || "MCFTR"])].map((k) => h("option", { value: k, selected: k === (p.benchmark || "MCFTR") }, BENCH_LABELS[k] || k)));
    const gi = h("input", { type: "text", inputmode: "decimal", value: p.goals?.income_month != null ? fmtNum(p.goals.income_month, 0) : "", placeholder: "—", "aria-label": `Цель по пассивному доходу, ₽ в месяц, «${p.name}»` });
    const gr = h("input", { type: "text", inputmode: "decimal", value: p.goals?.return_year != null ? fmtNum(p.goals.return_year * 100, 1).replace(/,0$/, "") : "", placeholder: "—", "aria-label": `Цель по доходности, % годовых, «${p.name}»` });
    const save = () => {
      try {
        const inc = gi.value.trim() === "" ? null : parseNum(gi.value);
        const ret = gr.value.trim() === "" ? null : parseNum(gr.value);
        if ((inc != null && (!Number.isFinite(inc) || inc < 0)) || (ret != null && (!Number.isFinite(ret) || ret < -100 || ret > 1000))) throw new UserError("Цели — неотрицательная сумма в рублях и процент годовых.");
        store.updatePortfolio(p.id, { name: nm.value, kind: kd.value, benchmark: bm.value, goals: { income_month: inc, return_year: ret == null ? null : ret / 100 } });
        ctx.say("ok", `Портфель «${nm.value.trim()}» сохранён.`);
        ctx.redraw();
      } catch (e) { put(err, errorNotice(e)); }
    };
    const del = () => {
      if (!window.confirm(`Удалить портфель «${p.name}» со всеми операциями и активами? Это нельзя отменить.`)) return;
      store.deletePortfolio(p.id);
      ctx.say("ok", `Портфель «${p.name}» удалён.`);
      ctx.redraw();
    };
    const td = (label, node, cls) => h("td", { "data-label": label, class: cls }, node);   // data-label — подпись поля на телефоне
    return h("tr", {}, td("Название", nm), td("Тип", kd), td("Бенчмарк", bm), td("Цель дохода, ₽/мес", gi, "num"), td("Цель доходности, % год.", gr, "num"),
      h("td", { class: "my-actions" }, h("button", { type: "button", class: "btn btn-sm btn-primary", onclick: save }, "Сохранить"),
        h("button", { type: "button", class: "btn btn-sm", "aria-label": `Удалить портфель «${p.name}»`, onclick: del }, pfs.length === 1 ? "Удалить портфель" : "Удалить")));
  });
  const th = (t, n) => h("th", { scope: "col", class: n ? "num" : "" }, t);
  return card("Портфели", [
    tableWrap(h("table", { class: "my-table my-edit" }, h("thead", {}, h("tr", {}, th("Название"), th("Тип"), th("Бенчмарк"), th("Цель дохода, ₽/мес", 1), th("Цель доходности, % год.", 1), h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Действия")))), h("tbody", {}, rows))),
    h("form", { class: "pf-create", onsubmit: (e) => { e.preventDefault(); create(); } },
      field("Новый портфель", name, "pf-new"), field("Тип", kind, "pf-new-kind"),
      h("button", { type: "submit", class: "btn btn-primary" }, "Создать")),
    err,
    h("p", { class: "hint" }, "Цели видны на «Обзоре» кольцами: доход — средний пассивный доход в месяц, доходность — XIRR за год. ",
      h("a", { href: href("/my/rebalance") }, "Целевые доли и ребалансировка →")),
  ], { sub: "Тип помогает отличать счета в меню выбора; бенчмарк — с чем сравнивать доходность." });
}

// ---------------------------------------------------------------- операции

function txCard(ctx, pfs, tx) {
  if (managePid == null) return null;
  const pf = pfs.find((p) => p.id === managePid);
  const err = h("div");
  const body = h("div");
  const assets = typeof store.assets === "function" ? store.assets(managePid) : [];
  const drawForm = () => {
    put(err);
    const form = txMode === "asset" ? assetTxForm(ctx, assets, err) : marketTxForm(ctx, err);
    if (form.tagName === "FORM") form.append(err);   // сообщение об ошибке — внутри формы, рядом с кнопкой
    put(body, form, form.tagName === "FORM" ? null : err);
  };
  const modeBox = h("div", { class: "seg", role: "radiogroup", "aria-label": "Вид операции" }, [["market", "Рыночная бумага"], ["asset", "Нерыночный актив"]].map(([k, t]) => {
    const b = h("button", { type: "button", role: "radio", class: "seg-btn", "aria-checked": k === txMode ? "true" : "false", "aria-pressed": k === txMode ? "true" : "false", "data-k": k, onclick: () => {
      txMode = k;
      for (const x of modeBox.children) { const on = x.dataset.k === k; x.setAttribute("aria-checked", on ? "true" : "false"); x.setAttribute("aria-pressed", on ? "true" : "false"); }
      drawForm();
    } }, t);
    return b;
  }));
  drawForm();
  return h("details", { class: "card my-details", open: tx.length === 0 || ctx.chosen.length === 1 },
    h("summary", {}, "Добавить операцию", pf ? h("span", { class: "muted" }, ` · ${pf.name}`) : null),
    h("div", { class: "my-tx-head" }, pfPicker(pfs, managePid, () => ctx.redraw()), modeBox), body,
    tx.length ? null : h("p", { class: "hint" }, "Начните с «Пополнения», затем внесите «Покупки». Для вклада, НПФ или квартиры — сначала создайте нерыночный актив ниже."));
}

function marketTxForm(ctx, err) {
  const types = ["BUY", "SELL", "DIVIDEND", "COUPON", "DEPOSIT", "WITHDRAW", "FEE", "TAX", "INCOME"];
  const labels = { ...engine.ledger?.TX_TYPES, INCOME: "Прочий доход" };
  const f = {
    date: h("input", { type: "date", id: "tx-date", value: today(), required: true }),
    type: h("select", { id: "tx-type" }, types.filter((t) => t !== "INCOME" || engine.ledger?.TX_TYPES?.INCOME).map((k) => h("option", { value: k }, labels[k] || k))),
    secid: h("input", { type: "text", id: "tx-secid", placeholder: "SBER", autocomplete: "off", maxlength: "20", list: "catalog-list" }),
    qty: h("input", { type: "text", id: "tx-qty", inputmode: "decimal", placeholder: "0" }),
    price: h("input", { type: "text", id: "tx-price", inputmode: "decimal", placeholder: "0" }),
    amount: h("input", { type: "text", id: "tx-amount", inputmode: "decimal", placeholder: "0", "aria-describedby": "tx-amount-hint" }),
    fee: h("input", { type: "text", id: "tx-fee", inputmode: "decimal", placeholder: "0" }),
    note: h("input", { type: "text", id: "tx-note", maxlength: "120", autocomplete: "off" }),
  };
  return h("form", { class: "tx-form", novalidate: true, onsubmit: (e) => {
    e.preventDefault();
    const vals = { qty: num0(f.qty), price: num0(f.price), amount: num0(f.amount), fee: num0(f.fee) };
    if (Object.values(vals).some((v) => !Number.isFinite(v) || v < 0)) return put(err, notice("error", "Количество, цена, сумма и комиссия — неотрицательные числа."));
    try {
      store.addTx(managePid, { date: f.date.value, type: f.type.value, secid: f.secid.value, ...vals, note: f.note.value });
      ctx.say("ok", "Операция добавлена.");
      ctx.redraw();
    } catch (ex) { put(err, errorNotice(ex)); }
  } },
  h("div", { class: "form-grid" },
    field("Дата", f.date, "tx-date"), field("Тип", f.type, "tx-type"), field("Тикер", f.secid, "tx-secid"),
    field("Количество, шт.", f.qty, "tx-qty"), field("Цена, ₽", f.price, "tx-price"),
    field("Сумма, ₽", f.amount, "tx-amount"), field("Комиссия, ₽", f.fee, "tx-fee"), field("Заметка", f.note, "tx-note")),
  h("p", { class: "hint", id: "tx-amount-hint" }, "Для покупок и продаж сумму можно оставить пустой — будет количество × цена. Для пополнения и вывода укажите только сумму."),
  h("div", { class: "form-actions" }, h("button", { type: "submit", class: "btn btn-primary" }, "Добавить")));
}

function assetTxForm(ctx, assets, err) {
  if (!assets.length) return empty("Нерыночных активов нет", "Создайте актив в карточке «Нерыночные активы» ниже — вклад, счёт НПФ, недвижимость, долю в бизнесе.");
  const asset = h("select", { id: "atx-asset" }, assets.map((a) => h("option", { value: a.id }, `${a.name} · ${ASSET_CLASSES[a.class] || a.class}`)));
  const type = h("select", { id: "atx-type" }, [["BUY", "Вложение"], ["SELL", "Изъятие"], ["INCOME", "Доход (проценты, аренда, выплаты)"]].map(([k, v]) => h("option", { value: k }, v)));
  const date = h("input", { type: "date", id: "atx-date", value: today(), required: true });
  const amount = h("input", { type: "text", id: "atx-amount", inputmode: "decimal", placeholder: "0" });
  const note = h("input", { type: "text", id: "atx-note", maxlength: "120", autocomplete: "off" });
  const ext = h("input", { type: "checkbox", id: "atx-ext", checked: true });
  const extLabel = h("span", {}, "Внести из внешних средств");
  const extHint = h("span", { class: "hint", id: "atx-ext-hint" });
  const syncExt = () => {
    extLabel.textContent = type.value === "BUY" ? "Внести из внешних средств" : "Вывести во внешние средства";
    extHint.textContent = type.value === "BUY"
      ? "Добавит парное «Пополнение» на ту же сумму — деньги пришли не со счёта портфеля."
      : "Добавит парный «Вывод» на ту же сумму — деньги ушли из портфеля, а не остались свободными.";
  };
  type.addEventListener("change", syncExt);
  syncExt();
  return h("form", { class: "tx-form", novalidate: true, onsubmit: (e) => {
    e.preventDefault();
    const sum = parseNum(amount.value);
    if (!Number.isFinite(sum) || sum <= 0) return put(err, notice("error", "Сумма — положительное число в рублях."));
    const a = assets.find((x) => x.id === Number(asset.value));
    try {
      const pair = ext.checked ? (type.value === "BUY" ? "DEPOSIT" : "WITHDRAW") : null;
      const main = { portfolio_id: managePid, date: date.value, type: type.value, asset_id: a.id, secid: null, qty: 0, price: 0, amount: sum, fee: 0, note: note.value };
      const txs = pair === "DEPOSIT" ? [{ portfolio_id: managePid, date: date.value, type: "DEPOSIT", amount: sum, note: `Внесено под «${a.name}»` }, main]
        : pair === "WITHDRAW" ? [main, { portfolio_id: managePid, date: date.value, type: "WITHDRAW", amount: sum, note: `Выведено из «${a.name}»` }] : [main];
      // пара операций — одной записью (store.addTxBatch: всё или ничего); до появления метода — по одной
      if (typeof store.addTxBatch === "function") store.addTxBatch(txs);
      else for (const t of txs) store.addTx(managePid, t);
      ctx.say("ok", pair ? `Операция по «${a.name}» добавлена вместе с парной операцией «${pair === "DEPOSIT" ? "Пополнение" : "Вывод"}».` : `Операция по «${a.name}» добавлена.`);
      ctx.redraw();
    } catch (ex) { put(err, errorNotice(ex)); }
  } },
  h("div", { class: "form-grid" }, field("Актив", asset, "atx-asset"), field("Операция", type, "atx-type"), field("Дата", date, "atx-date"),
    field("Сумма, ₽", amount, "atx-amount"), field("Заметка", note, "atx-note")),
  h("label", { class: "switch", for: "atx-ext" }, ext, extLabel), extHint,
  h("div", { class: "form-actions" }, h("button", { type: "submit", class: "btn btn-primary" }, "Добавить")));
}

// ---------------------------------------------------------------- нерыночные активы и оценки

function assetsCard(ctx, pfs) {
  if (managePid == null) return null;
  if (typeof store.assets !== "function") return card("Нерыночные активы", notice("info", "Нерыночные активы появятся после обновления хранилища портфеля (схема v2)."));
  const err = h("div");
  const list = store.assets(managePid);
  const name = h("input", { type: "text", id: "as-name", maxlength: "80", placeholder: "Например, Вклад в банке", autocomplete: "off" });
  const cls = h("select", { id: "as-class" }, Object.entries(ASSET_CLASSES).map(([k, v]) => h("option", { value: k }, v)));
  const note = h("input", { type: "text", id: "as-note", maxlength: "160", autocomplete: "off" });
  const add = () => {
    try {
      const id = need("addAsset")(managePid, { name: name.value, class: cls.value, note: note.value });
      void id;
      txMode = "asset";
      ctx.say("ok", `Актив «${name.value.trim()}» добавлен. Внесите вложение и оценку стоимости.`);
      ctx.redraw();
    } catch (e) { put(err, errorNotice(e)); }
  };
  const pfName = pfs.find((p) => p.id === managePid)?.name;
  return card("Нерыночные активы", [
    list.length ? h("div", { class: "my-assets" }, list.map((a) => assetItem(ctx, a))) : empty("Пока пусто", "Вклады, счета НПФ, недвижимость, бизнес, займы, драгметаллы, коллекции и криптовалюта — то, что не торгуется на Мосбирже. Стоимость вы указываете сами оценками на даты."),
    h("form", { class: "form-grid my-asset-add", onsubmit: (e) => { e.preventDefault(); add(); } },
      field("Название", name, "as-name"), field("Класс", cls, "as-class"), field("Заметка", note, "as-note"),
      h("div", { class: "form-actions" }, h("button", { type: "submit", class: "btn btn-primary" }, "Добавить актив"))),
    err,
  ], { sub: `Портфель «${pfName}». Стоимость на дату — последняя ваша оценка не позже этой даты; до первой оценки — вложенная сумма.` });
}

function assetItem(ctx, a) {
  const err = h("div");
  const vals = typeof store.valuations === "function" ? store.valuations(a.id) : [];
  const nm = h("input", { type: "text", value: a.name, maxlength: "80", "aria-label": `Название актива «${a.name}»` });
  const cl = h("select", { "aria-label": `Класс актива «${a.name}»` }, Object.entries(ASSET_CLASSES).map(([k, v]) => h("option", { value: k, selected: k === a.class }, v)));
  const nt = h("input", { type: "text", value: a.note || "", maxlength: "160", "aria-label": `Заметка к активу «${a.name}»` });
  const vd = h("input", { type: "date", value: today(), "aria-label": `Дата оценки «${a.name}»` });
  const vv = h("input", { type: "text", inputmode: "decimal", placeholder: "Стоимость, ₽", "aria-label": `Стоимость на дату, ₽, «${a.name}»` });
  const last = [...vals].sort((x, y) => (x.date < y.date ? 1 : -1))[0];
  return h("details", { class: "my-asset" },
    h("summary", {}, h("b", {}, a.name), h("span", { class: "badge" }, ASSET_CLASSES[a.class] || a.class),
      h("span", { class: "muted" }, last ? ` оценка ${fmtRub(last.value)} на ${fmtDate(last.date)}` : " нет оценки")),
    h("div", { class: "my-asset-body" },
      h("div", { class: "form-grid" }, h("div", { class: "field" }, h("span", { class: "label" }, "Название"), nm), h("div", { class: "field" }, h("span", { class: "label" }, "Класс"), cl), h("div", { class: "field" }, h("span", { class: "label" }, "Заметка"), nt)),
      h("div", { class: "toolbar" },
        h("button", { type: "button", class: "btn btn-sm btn-primary", onclick: () => {
          try { need("updateAsset")(a.id, { name: nm.value, class: cl.value, note: nt.value }); ctx.say("ok", "Актив сохранён."); ctx.redraw(); } catch (e) { put(err, errorNotice(e)); }
        } }, "Сохранить"),
        h("button", { type: "button", class: "btn btn-sm", onclick: () => {
          if (!window.confirm(`Удалить актив «${a.name}» вместе с его оценками и операциями?`)) return;
          try { need("deleteAsset")(a.id); ctx.say("ok", `Актив «${a.name}» удалён.`); ctx.redraw(); } catch (e) { put(err, errorNotice(e)); }
        } }, "Удалить актив")),
      h("h4", { class: "my-sub-title" }, "Оценки стоимости"),
      vals.length ? tableWrap(h("table", { class: "my-table" }, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Дата"), h("th", { scope: "col", class: "num" }, "Стоимость, ₽"), h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Действия")))),
        h("tbody", {}, [...vals].sort((x, y) => (x.date < y.date ? 1 : -1)).map((v) => h("tr", {}, h("td", {}, fmtDate(v.date)), h("td", { class: "num" }, fmtNum(v.value, 0)),
          h("td", {}, h("button", { type: "button", class: "btn btn-sm", "aria-label": `Удалить оценку ${fmtRub(v.value)} на ${fmtDate(v.date)}`, onclick: () => {
            try { need("deleteValuation")(v.id); ctx.say("ok", "Оценка удалена."); ctx.redraw(); } catch (e) { put(err, errorNotice(e)); }
          } }, "Удалить"))))))) : h("p", { class: "muted" }, "Оценок нет — стоимость считается по вложенной сумме."),
      h("form", { class: "my-val-add", onsubmit: (e) => {
        e.preventDefault();
        const x = parseNum(vv.value);
        if (!Number.isFinite(x) || x < 0) return put(err, notice("error", "Стоимость — неотрицательное число в рублях."));
        try { need("addValuation")(a.id, { date: vd.value, value: x }); ctx.say("ok", `Оценка «${a.name}» на ${fmtDate(vd.value)} добавлена.`); ctx.redraw(); } catch (ex) { put(err, errorNotice(ex)); }
      } }, vd, vv, h("button", { type: "submit", class: "btn btn-sm btn-primary" }, "Добавить оценку")),
      err));
}

// ---------------------------------------------------------------- импорт и экспорт

const SAMPLE_CSV = "date,type,secid,qty,price,amount,fee,note\n2025-01-10,DEPOSIT,,0,0,500000,0,Первое пополнение\n2025-01-13,BUY,SBER,100,280,,15,\n2025-03-05,BUY,LQDT,1000,1.9,,0,\n";

function dataCard(ctx, tx) {
  const csvIn = h("input", { type: "file", id: "csv-file", accept: ".csv,text/csv,text/plain" });
  const jsonIn = h("input", { type: "file", id: "json-file", accept: ".json,application/json" });
  const err = h("div");
  const readFile = async (input) => {
    const file = input.files?.[0];
    if (!file) throw new UserError("Сначала выберите файл.");
    return file.text();
  };
  const importCsv = async () => {
    try {
      const n = store.importCsv(managePid, await readFile(csvIn));
      ctx.say("ok", `Импортировано ${fmtNum(n)} операций.`);
      ctx.redraw();
    } catch (e) { put(err, errorNotice(e)); }
  };
  const importJson = async () => {
    try {
      const text = await readFile(jsonIn);
      let mode = "replace";
      if (!store.isEmpty()) {
        if (window.confirm("Заменить текущие данные?\n\nОК — заменить всё данными из файла.\nОтмена — выбрать другой вариант.")) mode = "replace";
        else if (window.confirm("Добавить портфели из файла к текущим? Портфели с одинаковым названием будут дополнены операциями из файла.")) mode = "merge";
        else return;
      }
      const n = store.importJson(text, mode);
      ctx.say("ok", `Данные загружены: операций в файле — ${fmtNum(n)}.`);
      ctx.redraw();
    } catch (e) { put(err, errorNotice(e)); }
  };
  const pfName = (ctx.state.portfolios || []).find((p) => p.id === managePid)?.name;
  return h("details", { class: "card my-details" }, h("summary", {}, "Импорт и экспорт"),
    h("div", { class: "data-grid" },
      managePid != null ? h("div", { class: "data-col" },
        h("h4", {}, `Импорт операций из CSV${pfName ? ` в «${pfName}»` : ""}`),
        h("p", { class: "hint" }, "Столбцы: date, type, secid, qty, price, amount, fee, note; необязательные — asset (название нерыночного актива, вместо secid) и asset_class (его класс: deposit, npf, real_estate, business, loan, precious, collectible, crypto, other). Дата — ГГГГ-ММ-ДД; тип — BUY, SELL, DIVIDEND, COUPON, INCOME (доход), DEPOSIT, WITHDRAW, FEE или TAX."),
        h("div", { class: "field" }, h("label", { for: "csv-file" }, "Файл CSV"), csvIn),
        h("div", { class: "toolbar" },
          h("button", { type: "button", class: "btn btn-sm btn-primary", onclick: importCsv }, "Импортировать"),
          h("button", { type: "button", class: "btn btn-sm", onclick: () => downloadBlob("portfolio_sample.csv", `﻿${SAMPLE_CSV}`, "text/csv;charset=utf-8") }, "Скачать образец"))) : null,
      h("div", { class: "data-col" },
        h("h4", {}, "Экспорт и перенос данных"),
        h("p", { class: "hint" }, "JSON — все портфели, активы, оценки и операции: им можно восстановить данные в другом браузере. CSV — операции выбранного портфеля."),
        h("div", { class: "toolbar" },
          h("button", { type: "button", class: "btn btn-sm", disabled: !tx.length, onclick: () => {
            try {
              const csv = typeof store.exportCsv === "function" ? store.exportCsv(managePid) : engine.ledger.toCsv(tx);
              downloadBlob("portfolio.csv", `﻿${csv.replace(/^﻿/, "")}`, "text/csv;charset=utf-8");
            } catch (e) { put(err, errorNotice(e)); }
          } }, "Экспорт CSV"),
          h("button", { type: "button", class: "btn btn-sm", disabled: store.isEmpty(), onclick: () => downloadBlob("finserv-portfolio.json", store.exportJson(), "application/json") }, "Экспорт JSON")),
        h("div", { class: "field" }, h("label", { for: "json-file" }, "Загрузить JSON"), jsonIn),
        h("button", { type: "button", class: "btn btn-sm", onclick: importJson }, "Загрузить из JSON"))),
    err);
}

// ---------------------------------------------------------------- пример: только просмотр

function exampleView(ctx) {
  const st = ctx.state;
  const th = (t, n) => h("th", { scope: "col", class: n ? "num" : "" }, t);
  return [
    notice("info", "В примере ничего нельзя изменить. Скопируйте пример себе — тогда портфели, операции и оценки станут вашими и их можно будет править."),
    card("Портфели примера", tableWrap(h("table", { class: "my-table" }, h("thead", {}, h("tr", {}, th("Название"), th("Тип"), th("Цель дохода, ₽/мес", 1), th("Цель доходности", 1))),
      h("tbody", {}, (st.portfolios || []).map((p) => h("tr", {}, h("th", { scope: "row" }, p.name), h("td", {}, KIND_LABELS[p.kind] || "—"),
        h("td", { class: "num" }, p.goals?.income_month != null ? fmtNum(p.goals.income_month, 0) : "—"),
        h("td", { class: "num" }, p.goals?.return_year != null ? `${fmtNum(p.goals.return_year * 100, 1)} %` : "—"))))))),
    (st.assets || []).length ? card("Нерыночные активы примера", tableWrap(h("table", { class: "my-table" }, h("thead", {}, h("tr", {}, th("Актив"), th("Класс"), th("Портфель"), th("Оценок", 1))),
      h("tbody", {}, st.assets.map((a) => h("tr", {}, h("th", { scope: "row" }, a.name), h("td", {}, ASSET_CLASSES[a.class] || a.class),
        h("td", {}, (st.portfolios || []).find((p) => p.id === a.portfolio_id)?.name || ""),
        h("td", { class: "num" }, fmtNum((st.valuations || []).filter((v) => v.asset_id === a.id).length)))))))) : null,
  ];
}
