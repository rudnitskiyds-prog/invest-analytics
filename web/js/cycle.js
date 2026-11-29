// Общая автосмена экранов для главной: окно продукта в герое и блок «От идеи до портфеля».
// Кнопки получают aria-current, панели — класс on; цикл стоит на паузе при наведении и фокусе внутри root,
// пока вкладка/панель скрыта и при prefers-reduced-motion (тогда автосмены нет совсем).
// Первый ручной выбор шага/экрана (клик, тап, Enter) останавливает автосмену насовсем; кнопка toggle («Пауза»/«Продолжить»,
// aria-pressed=true — на паузе; у кнопки-иконки с постоянным aria-label текст и подпись не меняются) ставит и снимает паузу вручную.
// root.dataset.cycle: "on" — идёт, "paused" — временная пауза (наведение/фокус/скрыто), "stopped" — остановлена пользователем,
// "static" — выключена (reduced motion).
// Автосмена идёт, только пока root виден в окне (IntersectionObserver): до первого появления шаг 01, отсчёт — с момента появления.
// Интервал — root.dataset.interval (мс, по умолчанию 5000): читается на каждом тике, тесты могут его сократить.

const TICK = 100;
const reduced = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * @param {{root: HTMLElement, buttons: HTMLElement[], panes: HTMLElement[], toggle?: HTMLElement, onSet?: (i: number) => void}} o
 * @returns {{set(i: number): void, start(): void, stop(): void, index(): number}}
 */
export function createCycle({ root, buttons: initial, panes, toggle, onSet }) {
  let buttons = initial;
  const bound = new WeakSet();
  let cur = 0;
  let elapsed = 0;
  let last = 0;
  let timer = null;
  let hover = false;
  let focus = false;
  let stopped = false;   // остановлена пользователем
  let seenOnce = false;
  let onScreen = typeof IntersectionObserver === "undefined";
  const interval = () => Number(root.dataset.interval) || 5000;
  const frozen = () => stopped || hover || focus || document.hidden || !root.offsetParent || !onScreen;

  function paint() {
    root.dataset.cycle = reduced() ? "static" : stopped ? "stopped" : frozen() ? "paused" : "on";
    root.classList.toggle("is-paused", root.dataset.cycle !== "on");
    if (toggle) {
      toggle.setAttribute("aria-pressed", String(stopped));
      // кнопка-иконка с постоянным aria-label: состояние передаёт только aria-pressed (нажата = на паузе)
      if (!toggle.hasAttribute("aria-label")) toggle.textContent = stopped ? "Продолжить" : "Пауза";
    }
  }

  function set(i) {
    cur = ((i % buttons.length) + buttons.length) % buttons.length;
    elapsed = 0;
    last = performance.now();
    buttons.forEach((b, k) => {
      b.setAttribute("aria-current", String(k === cur));
      b.classList.toggle("done", k < cur);
      // перезапуск CSS-анимации полоски прогресса
      if (b.classList.contains("on") && k === cur) b.classList.remove("on");
      void b.offsetWidth;
      b.classList.toggle("on", k === cur);
    });
    panes.forEach((p, k) => {
      p.classList.toggle("on", k === cur);
      p.setAttribute("aria-hidden", String(k !== cur));
    });
    onSet?.(cur);
  }

  function tick() {
    const now = performance.now();
    const dt = now - last;
    last = now;
    paint();
    if (reduced() || frozen()) return;
    elapsed += dt;
    if (elapsed >= interval()) set(cur + 1);
  }

  const bind = () => buttons.forEach((b) => {
    if (bound.has(b)) return;
    bound.add(b);
    b.addEventListener("click", () => { stopped = true; set(buttons.indexOf(b)); paint(); });
  });
  bind();
  toggle?.addEventListener("click", () => { stopped = !stopped; elapsed = 0; last = performance.now(); paint(); });
  root.addEventListener("pointerenter", () => { hover = true; paint(); });
  root.addEventListener("pointerleave", () => { hover = false; paint(); });
  // пауза только при клавиатурном фокусе на кнопке/ссылке: клик мышью и программный фокус на заголовке (main.js при переходе) смену не останавливают
  root.addEventListener("focusin", (e) => { focus = e.target.matches(":is(a, button, input):focus-visible"); paint(); });
  root.addEventListener("focusout", (e) => { if (!root.contains(e.relatedTarget)) { focus = false; paint(); } });

  // автосмена идёт только пока блок виден: пока его не доскроллили, шаги не меняются; при первом появлении отсчёт идёт с первого шага
  if (!onScreen) {
    new IntersectionObserver(([e]) => {
      const first = !seenOnce && e.isIntersecting;
      onScreen = e.isIntersecting;
      if (first) { seenOnce = true; elapsed = 0; last = performance.now(); }
      paint();
    }).observe(root);
  }

  return {
    set,
    /** Заменить элементы-шаги (экран перерисован): цикл продолжается с текущего индекса. */
    setButtons(list) { buttons = list; bind(); set(cur); },
    index: () => cur,
    start() {
      if (timer) return;
      last = performance.now();
      set(cur);
      timer = setInterval(tick, TICK);
      paint();
    },
    stop() {
      clearInterval(timer);
      timer = null;
      hover = false;
      focus = false;
    },
  };
}
