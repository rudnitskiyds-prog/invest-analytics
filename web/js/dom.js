// Небольшие помощники для DOM: создание элементов, сообщения, индикатор загрузки, выгрузка CSV.

import { UserError } from "./engine.js";
import { demoHref, isDemo } from "./state.js";

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** h("div", {class: "x", onclick: fn}, child1, "текст", …) */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") for (const [p, x] of Object.entries(v)) p.startsWith("--") ? el.style.setProperty(p, x) : (el.style[p] = x);
    else if (k === "html") el.innerHTML = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** Заменить содержимое элемента; null/false пропускаются (replaceChildren превратил бы их в текст «null»). */
export function put(el, ...children) {
  el.replaceChildren(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

/** Сообщение: kind = info | warn | error | ok. */
export function notice(kind, text, { offerDemo = false } = {}) {
  const box = h("div", { class: `notice notice-${kind}`, role: kind === "error" ? "alert" : "status" });
  box.append(h("span", { class: "notice-text" }, text));
  if (offerDemo && !isDemo()) {
    box.append(
      " ",
      h("a", { href: demoHref(), class: "notice-link" }, "Открыть демо-режим на исторических данных"),
    );
  }
  return box;
}

/** Показать ошибку в контейнере (без трейсбека). */
export function errorNotice(e) {
  if (e instanceof UserError) return notice("error", e.message, { offerDemo: e.offerDemo });
  console.warn(e); // для разработчика — в консоль как предупреждение
  return notice("error", `Не удалось выполнить расчёт: ${e?.message || e}`, { offerDemo: !isDemo() });
}

// ---------------------------------------------------------------- индикатор загрузки

let busyCount = 0;

export async function withBusy(button, statusEl, fn) {
  busyCount++;
  document.body.classList.add("is-busy");
  const label = button?.textContent;
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
  }
  try {
    return await fn((msg) => {
      if (statusEl) statusEl.textContent = msg || "";
    });
  } finally {
    if (button) {
      button.disabled = false;
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
      button.textContent = label;
    }
    if (statusEl) statusEl.textContent = "";
    if (--busyCount === 0) document.body.classList.remove("is-busy");
  }
}

/** Дать браузеру отрисовать индикатор перед тяжёлым синхронным расчётом. */
export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

// ---------------------------------------------------------------- CSV

/** Скачать текст как файл. URL отзываем с запасом: Firefox/Safari начинают чтение blob позже клика (JSON на ~14 МБ). */
export function downloadBlob(name, text, type) {
  const a = h("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export function downloadCsv(filename, rows) {
  const text = rows.map((r) => r.map(csvCell).join(";")).join("\r\n");
  downloadBlob(filename, "﻿" + text, "text/csv;charset=utf-8");
}

function csvCell(v) {
  let s = v == null ? "" : String(v);
  // защита от CSV-инъекции: текст, начинающийся с = + - @ TAB CR, — с апострофом; числа («-1,5») не трогаем
  if (typeof v !== "number" && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(,\d+)?$/.test(s)) s = `'${s}`;
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Таблица в обёртке с собственной прокруткой (страница не скроллится по горизонтали). */
export function tableWrap(table, { maxHeight } = {}) {
  return h("div", { class: "table-wrap", style: maxHeight ? { maxHeight } : null, tabindex: "0" }, table);
}
