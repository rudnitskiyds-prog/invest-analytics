"""Главная (web/js/page-home.js, web/css/home.css): герой с фото и окном продукта, автосмена экранов, «От идеи до портфеля»,
маршруты-заглушки, прокручиваемые ленты, одинаковые плашки, отсутствие переполнения текста. Демо-режим, сети нет.
Картинки web/img/promo/*.jpg необязательны: 404 на них harness не считает ошибкой (tests/test_web_smoke.py, Session)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from tests.test_web_smoke import IDLE, ROOT, TIMEOUT, Session, browser, demo, server  # noqa: F401  (фикстуры)

DATA = ROOT / "public" / "data"
N_STRATEGIES = len(json.loads((DATA / "portfolios.json").read_text(encoding="utf-8"))["items"])
INDICES = json.loads((DATA / "indices.json").read_text(encoding="utf-8"))["items"]
RET_INDICES = [i for i in INDICES if isinstance(i.get("ret_1y"), (int, float))]

HERO_IDX = """() => [...document.querySelectorAll('#hero-side button')].findIndex((b) => b.getAttribute('aria-current') === 'true')"""
JR_IDX = """() => [...document.querySelectorAll('#home-steps > li > button')].findIndex((b) => b.getAttribute('aria-current') === 'true')"""


def _open(s: Session):
    s.goto("?demo=1")
    s.page.wait_for_selector("#home-portfolios a.pf-card", timeout=TIMEOUT)
    s.page.wait_for_selector("#home-indices li", timeout=TIMEOUT)
    return s.page


def _fast(page, root: str, ms: int = 400):
    page.evaluate(f"() => {{ document.querySelector('{root}').dataset.interval = '{ms}'; }}")


# ================================================================ герой
def test_hero_photo_and_window(demo):
    page = _open(demo)
    ph = page.evaluate("""() => { const i = document.querySelector('#home-hero img.hx-photo');
        return {ok: !!i && i.complete && i.naturalWidth > 0, fit: i && getComputedStyle(i).objectFit,
                w: i.getBoundingClientRect().width, hw: document.querySelector('#home-hero').getBoundingClientRect().width,
                bleed: document.querySelector('#home-hero').getBoundingClientRect().left}; }""")
    assert ph["ok"] and ph["fit"] == "cover", ph
    assert abs(ph["bleed"]) < 1 and ph["hw"] >= 1270, ph   # полоса на всю ширину окна (viewport 1280)
    # затемнение слева: градиент в ::before
    bg = page.evaluate("() => getComputedStyle(document.querySelector('#home-hero'), '::before').backgroundImage")
    assert "linear-gradient" in bg and "0.97" in bg.replace(" ", ""), bg
    assert page.locator("#hero-side button").count() == 4
    assert page.locator("#hero-side button").all_inner_texts() == ["Бэктест", "Скринеры", "Мой портфель", "НПФ"]
    assert page.locator("#hero-scr > div.on").count() == 1
    assert page.locator("#hero-url").inner_text().endswith("/tools/backtest")
    assert page.locator("#home-search").is_visible()
    # числа экрана «Бэктест» — из portfolios.json (60/40), а не из макета
    row = json.loads((DATA / "portfolios.json").read_text(encoding="utf-8"))["items"]["60-40"]["row"]
    page.wait_for_function("() => document.querySelector('#hero-scr .kp3 b')?.textContent !== '+13,0 %' "
                           "|| document.querySelector('#hero-cap').textContent.includes('данные сайта')", timeout=TIMEOUT)
    cagr = page.locator("#hero-scr > div.on .kp3 b").first.inner_text().replace("\xa0", " ").replace(",", ".")
    assert abs(float(cagr.replace("+", "").replace("%", "").strip()) - row["cagr_all"] * 100) < 0.06, cagr
    demo.check_clean()


def test_hero_autocycle_pause_and_click(demo):
    page = _open(demo)
    _fast(page, "#home-hero", 400)
    assert page.evaluate(HERO_IDX) in range(4)
    page.wait_for_function(f"(i) => ({HERO_IDX})() !== i", arg=page.evaluate(HERO_IDX), timeout=5000)   # экран сменился сам
    page.wait_for_function("() => document.querySelector('#home-hero').dataset.cycle === 'on'", timeout=5000)
    # наведение останавливает смену и красит root как paused
    page.hover("#hero-show")
    page.wait_for_function("() => document.querySelector('#home-hero').dataset.cycle === 'paused'", timeout=5000)
    i0 = page.evaluate(HERO_IDX)
    page.wait_for_timeout(1500)
    assert page.evaluate(HERO_IDX) == i0, "при наведении смена не должна идти"
    # клик по кнопке выбирает экран; адресная строка и подпись меняются; автосмена после ручного выбора останавливается
    page.locator("#hero-side button", has_text="НПФ").click()
    assert page.evaluate(HERO_IDX) == 3 and page.locator("#hero-url").inner_text().endswith("/npf")
    assert page.locator("#hero-scr > div.on").get_attribute("aria-label") == "НПФ"
    assert page.locator("#hero-side button[aria-current=true]").count() == 1
    page.mouse.move(5, 5)
    assert page.evaluate("() => document.querySelector('#home-hero').dataset.cycle") == "stopped"
    page.wait_for_timeout(1500)
    assert page.evaluate(HERO_IDX) == 3, "после ручного выбора автосмена не возобновляется сама"
    # кнопка «Пауза/Продолжить»: aria-pressed, видима, «Продолжить» возобновляет смену
    tg = page.locator("#hero-toggle")
    assert tg.is_visible() and tg.get_attribute("aria-pressed") == "true" and tg.inner_text() == "Продолжить"
    tg.click()
    assert tg.get_attribute("aria-pressed") == "false" and tg.inner_text() == "Пауза"
    page.mouse.move(5, 5)   # пока курсор над окном, действует пауза по наведению
    page.wait_for_function(f"(i) => ({HERO_IDX})() !== i", arg=3, timeout=5000)
    tg.click()   # ручная пауза (курсор снова над окном — пауза и так, поэтому проверяем атрибут и отсутствие смены после ухода курсора)
    page.mouse.move(5, 5)
    i1 = page.evaluate(HERO_IDX)
    page.wait_for_timeout(1200)
    assert page.evaluate(HERO_IDX) == i1 and tg.get_attribute("aria-pressed") == "true"
    demo.check_clean()


def test_touch_tap_stops_autocycle(browser, server):  # noqa: F811
    """Тач: тап по экрану/шагу останавливает автосмену (наведения на телефоне нет)."""
    s = Session(browser, server, live=False, width=375, touch=True)
    try:
        page = _open(s)
        _fast(page, "#home-hero", 400)
        _fast(page, "#home-journey", 400)
        page.locator("#hero-side button", has_text="Скринеры").tap()
        page.locator("#home-steps > li > button").nth(3).tap()
        h0, j0 = page.evaluate(HERO_IDX), page.evaluate(JR_IDX)
        assert (h0, j0) == (1, 3)
        page.wait_for_timeout(1500)
        assert (page.evaluate(HERO_IDX), page.evaluate(JR_IDX)) == (1, 3)
        assert page.locator("#jr-toggle").get_attribute("aria-pressed") == "true"
        s.check_clean()
    finally:
        s.close()


def test_hero_focus_pauses_cycle(demo):
    page = _open(demo)
    _fast(page, "#home-hero", 400)
    page.locator("#hero-side button").first.focus()
    page.wait_for_function("() => document.querySelector('#home-hero').dataset.cycle === 'paused'", timeout=5000)
    i0 = page.evaluate(HERO_IDX)
    page.wait_for_timeout(1200)
    assert page.evaluate(HERO_IDX) == i0
    demo.check_clean()


def test_reduced_motion_disables_autoplay(demo):
    demo.page.emulate_media(reduced_motion="reduce")
    page = _open(demo)
    _fast(page, "#home-hero", 300)
    _fast(page, "#home-journey", 300)
    h0, j0 = page.evaluate(HERO_IDX), page.evaluate(JR_IDX)
    page.wait_for_timeout(1500)
    assert page.evaluate(HERO_IDX) == h0 and page.evaluate(JR_IDX) == j0
    assert page.evaluate("() => [document.querySelector('#home-hero').dataset.cycle, document.querySelector('#home-journey').dataset.cycle]") \
        == ["static", "static"]
    # лента котировок стоит, а не бежит; вторая копия скрыта
    assert page.evaluate("() => getComputedStyle(document.querySelector('#home-tape-track')).animationName") == "none"
    assert page.locator(".hx-tape-set[aria-hidden=true]").evaluate("(e) => getComputedStyle(e).display") == "none"
    assert page.locator("#hero-toggle").is_hidden() and page.locator("#jr-toggle").is_hidden()
    # ручной выбор работает и без автосмены
    page.locator("#hero-side button", has_text="Скринеры").click()
    assert page.evaluate(HERO_IDX) == 1
    demo.check_clean()


# ================================================================ лента котировок и факты
def test_tape_and_facts(demo):
    page = _open(demo)
    page.wait_for_selector("#home-tape:not([hidden])", timeout=TIMEOUT)
    assert page.locator("#home-tape .hx-tape-set").first.locator("a").count() == len(RET_INDICES)
    # лента — дубль блока «Индексы рынка»: контейнер aria-hidden, ни одной Tab-остановки
    assert page.get_attribute("#home-tape", "aria-hidden") == "true"
    assert page.evaluate("() => [...document.querySelectorAll('#home-tape a')].every((a) => a.tabIndex === -1)")
    assert page.locator("#home-tape a").count() == 2 * len(RET_INDICES)
    first = RET_INDICES[0]
    assert (first.get("short") or first["name"]) in page.locator("#home-tape .hx-tape-item").first.inner_text()
    assert page.evaluate("() => getComputedStyle(document.querySelector('#home-tape-track')).animationName") != "none"
    page.hover("#home-tape")
    assert page.evaluate("() => getComputedStyle(document.querySelector('#home-tape-track')).animationPlayState") == "paused"
    facts = page.locator("#home-facts li").all_inner_texts()
    assert len(facts) == 4 and facts[0].startswith("20+"), facts
    assert page.locator("#fact-idx").inner_text() == str(len(INDICES))
    assert page.locator("#fact-npf").inner_text() == "33"
    demo.check_clean()


# ================================================================ «От идеи до портфеля»
def test_journey_cycle_and_steps(demo):
    page = _open(demo)
    assert page.locator("#home-steps > li").count() == 6
    assert page.locator("#home-steps .badge-soon").count() == 3
    assert [t.strip() for t in page.locator("#home-steps .badge-soon").all_text_contents()] == ["Скоро"] * 3
    assert page.locator("#home-steps > li > button[aria-current=true]").count() == 1
    assert page.locator("#jr-stage > div.on").count() == 1
    _fast(page, "#home-journey", 400)
    i0 = page.evaluate(JR_IDX)
    page.wait_for_function(f"(i) => ({JR_IDX})() !== i", arg=i0, timeout=5000)
    # наведение — пауза
    page.hover("#home-journey .dk")
    page.wait_for_function("() => document.querySelector('#home-journey').dataset.cycle === 'paused'", timeout=5000)
    i1 = page.evaluate(JR_IDX)
    page.wait_for_timeout(1200)
    assert page.evaluate(JR_IDX) == i1
    # выбор шага «Проверить»: автосмена останавливается, активна ссылка «Открыть бэктест», окно показывает его экран
    page.locator("#home-steps > li", has_text="Проверить").locator("button").click()
    assert page.evaluate(JR_IDX) == 2
    assert page.get_attribute("#home-journey", "data-cycle") == "stopped"
    assert page.get_attribute("#jr-toggle", "aria-pressed") == "true"
    link = page.locator("#home-steps > li").nth(2).locator("a")
    assert link.is_visible() and link.get_attribute("href") == "#/tools/backtest"
    assert page.locator("#home-steps > li").nth(0).locator("a").is_hidden(), "ссылка неактивного шага не в фокусе"
    assert page.locator("#jr-url").inner_text().endswith("/tools/backtest")
    link.click()
    page.wait_for_function("() => location.hash === '#/tools/backtest' && !document.querySelector('#panel-backtest').hidden", timeout=TIMEOUT)
    assert demo.visible_panel() == ["panel-backtest"]
    demo.check_clean()


def test_journey_stays_off_after_leaving_home(demo):
    """Таймеры главной не бегут, пока открыта другая страница; при возврате автосмена продолжается."""
    page = _open(demo)
    _fast(page, "#home-hero", 300)
    page.evaluate("() => { location.hash = '#/tools'; }")
    page.wait_for_selector("#panel-tools:not([hidden])", timeout=TIMEOUT)
    i0 = page.evaluate(HERO_IDX)
    page.wait_for_timeout(1000)
    assert page.evaluate(HERO_IDX) == i0
    page.evaluate("() => { location.hash = '#/'; }")
    page.wait_for_function(f"(i) => ({HERO_IDX})() !== i", arg=page.evaluate(HERO_IDX), timeout=5000)
    demo.check_clean()


@pytest.mark.parametrize("route,button_text", [("learn", "База знаний"), ("simulator", "Симулятор инвестиций"), ("budget", "Учёт расходов")])
def test_soon_routes_open(demo, route, button_text):
    demo.goto("?demo=1", f"#/{route}")
    page = demo.page
    assert demo.visible_panel() == ["panel-stub"]
    assert page.locator("#stub-title").text_content() == "Раздел готовится"
    body = page.locator("#stub-body").text_content()
    assert button_text in body and "Что будет в разделе" in body and "Скоро" in body, body
    assert page.title().startswith(button_text)
    assert page.locator("a[data-nav][href*='learn'], a[href='#/simulator'][data-nav], a[href='#/budget'][data-nav]").count() == 0
    page.locator("#stub-body a", has_text="На главную").click()
    page.wait_for_function("() => location.hash === '#/' && !document.querySelector('#panel-home').hidden", timeout=TIMEOUT)
    demo.check_clean()


def test_soon_cards_lead_to_stubs_from_home(demo):
    page = _open(demo)
    for idx, route in [(0, "learn"), (1, "simulator"), (5, "budget")]:
        page.locator("#home-steps > li").nth(idx).locator("button").click()
        page.locator("#home-steps > li").nth(idx).locator("a").click()
        page.wait_for_function(f"() => location.hash === '#/{route}'", timeout=TIMEOUT)
        page.wait_for_function("() => document.querySelector('#stub-title').textContent === 'Раздел готовится'", timeout=TIMEOUT)
        page.go_back()
        page.wait_for_function("() => location.hash === '#/' && !document.querySelector('#panel-home').hidden", timeout=TIMEOUT)
    demo.check_clean()


# ================================================================ ленты
@pytest.mark.parametrize("track,n", [("home-portfolios", N_STRATEGIES), ("home-indices", len(INDICES))])
def test_rails_scroll(demo, track, n):
    page = _open(demo)
    cards = page.locator(f"#{track} > *")
    assert cards.count() == n and n >= 10, (cards.count(), n)
    m = page.evaluate(f"() => {{ const t = document.querySelector('#{track}'); return [t.scrollWidth, t.clientWidth, t.scrollLeft]; }}")
    assert m[0] > m[1] + 100 and m[2] == 0, m
    prev, nxt = page.locator(f"[data-rail={track}] button").nth(0), page.locator(f"[data-rail={track}] button").nth(1)
    dis = lambda b: b.get_attribute("aria-disabled")  # noqa: E731
    assert prev.is_visible() and nxt.is_visible() and dis(prev) == "true" and dis(nxt) == "false"
    assert page.get_attribute(f"#{track}", "tabindex") == "0"
    assert page.evaluate(f"() => document.querySelector('#{track}').closest('[role=region]').getAttribute('aria-label')")
    prev.click(force=True)   # aria-disabled: клик игнорируется (force — Playwright считает такую кнопку недоступной)
    assert page.evaluate(f"() => document.querySelector('#{track}').scrollLeft") == 0
    nxt.click()
    page.wait_for_function(f"() => document.querySelector('#{track}').scrollLeft > 100", timeout=5000)
    assert dis(prev) == "false", "после прокрутки вперёд «назад» доступна"
    assert page.evaluate(f"() => document.querySelector('#{track}').closest('.rail').classList.contains('can-left')")
    prev.click()
    page.wait_for_function(f"() => document.querySelector('#{track}').scrollLeft < 5", timeout=5000)
    # клавиатура: лента получает фокус и листается стрелками
    page.locator(f"#{track}").focus()
    page.keyboard.press("ArrowRight")
    page.wait_for_function(f"() => document.querySelector('#{track}').scrollLeft > 0", timeout=5000)
    # до конца: «вперёд» блокируется
    page.evaluate(f"() => {{ const t = document.querySelector('#{track}'); t.scrollLeft = t.scrollWidth; }}")
    page.wait_for_function(f"() => document.querySelector('[data-rail={track}] button:nth-child(2)').getAttribute('aria-disabled') === 'true'", timeout=5000)
    nxt.focus()
    nxt.click(force=True)
    assert page.evaluate("() => document.activeElement.getAttribute('aria-label')") == "Прокрутить вперёд", "фокус не пропал"
    demo.check_clean()


# ================================================================ одинаковые плашки и текст внутри
SIZE_GROUPS = ["#home-portfolios > *", "#home-indices > li", "#home-popular > li", "#home-next a.nx", "#home-facts li"]
CARD_SELECTORS = ["#home-portfolios a.pf-card", "#home-indices a.hx-idx", "#home-popular a.pop-card", "#home-next a.nx", "#home-facts li"]


def _rects(page, sel):
    return page.evaluate("""(sel) => [...document.querySelectorAll(sel)].map((e) => { const r = e.getBoundingClientRect();
        return {w: r.width, h: r.height, top: Math.round(r.top + scrollY)}; })""", sel)


@pytest.mark.parametrize("width", [1440, 1024, 768, 375])
def test_cards_equal_size_and_no_overflow(browser, server, width):  # noqa: F811
    s = Session(browser, server, live=False, width=width)
    try:
        page = _open(s)
        page.wait_for_selector("#home-popular a.pop-card .pop-price", timeout=TIMEOUT)
        for sel in SIZE_GROUPS:
            rs = _rects(page, sel)
            assert len(rs) >= 3, (sel, len(rs))
            assert max(r["w"] for r in rs) - min(r["w"] for r in rs) <= 1, (sel, width, [r["w"] for r in rs])
            rows: dict[int, list[float]] = {}
            for r in rs:
                rows.setdefault(r["top"] // 4, []).append(r["h"])   # допуск на субпиксели при группировке по строкам
            for hs in rows.values():
                assert max(hs) - min(hs) <= 1, (sel, width, hs)
        # лента: все плашки — в одной строке и одной высоты
        for sel in ("#home-portfolios > *", "#home-indices > li"):
            hs = [r["h"] for r in _rects(page, sel)]
            assert max(hs) - min(hs) <= 1, (sel, width, hs)
        # ничто внутри плашки не выходит за её края
        for sel in CARD_SELECTORS:
            bad = page.evaluate("""(sel) => { const out = []; for (const c of document.querySelectorAll(sel)) { const b = c.getBoundingClientRect();
                for (const e of c.querySelectorAll('*')) { if (e.closest('svg') && e.tagName.toLowerCase() !== 'svg') continue; const r = e.getBoundingClientRect();
                  if (r.width && (r.right > b.right + 1 || r.left < b.left - 1)) out.push([c.className, e.className.baseVal ?? e.className, r.left - b.left, r.right - b.right]); } }
                return out.slice(0, 5); }""", sel)
            assert not bad, (sel, width, bad)
        # текст плашек не обрезан по ширине (кроме намеренного многоточия у ticker/name/price)
        wide = page.evaluate("""() => [...document.querySelectorAll('.pf-name, .pf-stats > span, .idx-ret, .nx-body b, .nx-body span, .hx-facts-grid b, .hx-facts-grid span')]
            .filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map((e) => [e.className, e.textContent.slice(0, 40), e.scrollWidth, e.clientWidth])""")
        assert not wide, (width, wide)
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), \
            page.evaluate("() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]")
        # полосы на всю ширину не создают прокрутку: правый край любого блока главной не дальше окна
        assert page.evaluate("() => [...document.querySelectorAll('#panel-home > *')].every((e) => e.hidden || e.getBoundingClientRect().right <= innerWidth + 1)")
        _assert_no_vertical_overflow(page, width)
        s.check_clean()
    finally:
        s.close()


VERT_JS = """() => [...document.querySelectorAll('#hero-scr > div, #jr-stage > div, #home-portfolios > a, #home-indices a.hx-idx, #home-popular a.pop-card, #home-next a.nx, #home-facts li')]
    .filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1)
    .map((e) => [e.id || e.className, e.scrollWidth, e.clientWidth, e.scrollHeight, e.clientHeight])"""


def _assert_no_vertical_overflow(page, width):
    bad = page.evaluate(VERT_JS)
    assert not bad, (width, bad)


@pytest.mark.parametrize("width", [1440, 1024, 768, 375])
def test_stress_long_names_and_big_font(browser, server, width):  # noqa: F811
    """Названия по 60 символов (разной длины) и html{font-size:125%}: плашки одной высоты, ничто не вылезает, нет горизонтального скролла."""
    s = Session(browser, server, live=False, width=width)
    try:
        long = "СверхдлинноеНазваниеБезПробеловДляПроверкиПереносаСтроки1234"   # 60 символов
        assert len(long) == 60

        def mutate(name):
            def handler(route):
                data = json.loads((DATA / name).read_text(encoding="utf-8"))
                if name == "portfolios.json":
                    for i, (_, it) in enumerate(data["items"].items()):
                        it["row"]["name"] = long if i % 2 else "Короткий " + str(i)
                else:
                    for i, it in enumerate(data["items"]):
                        it["short"], it["name"] = (long, long) if i % 2 else ("Ко " + str(i), "Ко " + str(i))
                route.fulfill(status=200, content_type="application/json", body=json.dumps(data, ensure_ascii=False))
            return handler

        for n in ("portfolios.json", "indices.json"):
            s.page.route(f"**/public/data/{n}", mutate(n))
        s.goto("?demo=1")
        s.page.add_style_tag(content="html { font-size: 125%; }")
        s.page.wait_for_selector("#home-portfolios a.pf-card", timeout=TIMEOUT)
        s.page.wait_for_selector("#home-indices li", timeout=TIMEOUT)
        s.page.wait_for_timeout(500)
        names = s.page.evaluate("() => [...document.querySelectorAll('#home-portfolios .pf-name')].map((e) => e.textContent.length)")
        assert len(set(names)) > 1 and max(names) == 60, names   # длины разные: без stretch высоты бы разошлись
        for sel in ("#home-portfolios > *", "#home-indices > li"):
            hs = [r["h"] for r in _rects(s.page, sel)]
            assert max(hs) - min(hs) <= 1, (sel, width, hs)
        _assert_no_vertical_overflow(s.page, width)
        wide = s.page.evaluate("""() => [...document.querySelectorAll('#home-portfolios a.pf-card, #home-indices a.hx-idx')].flatMap((c) => { const b = c.getBoundingClientRect();
            return [...c.querySelectorAll('*')].filter((e) => !e.closest('svg') && e.getBoundingClientRect().width && e.getBoundingClientRect().right > b.right + 1).map((e) => e.className); })""")
        assert not wide, wide
        assert s.page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        s.check_clean()
    finally:
        s.close()


# ================================================================ остальное
CONTRAST_JS = """() => { const lum = (c) => { const f = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const parse = (s) => { let m = s.match(/color\\(srgb ([\\d.e-]+) ([\\d.e-]+) ([\\d.e-]+)/); if (m) return [+m[1], +m[2], +m[3]];
    m = s.match(/rgba?\\(([\\d.]+)[ ,]+([\\d.]+)[ ,]+([\\d.]+)/); return [m[1] / 255, m[2] / 255, m[3] / 255]; };
  return [...document.querySelectorAll('#home-corr .heatmap td')].map((td) => { const bg = lum(parse(getComputedStyle(td).backgroundColor)),
    fg = lum(parse(getComputedStyle(td).color)); return [td.textContent, (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05), td.className]; }); }"""


def test_corr_heatmap_contrast(demo):
    """Текст каждой ячейки (тёмный или белый) читается: WCAG-контраст по вычисленным цветам ≥ 4,4 (шрифт 12,5 px)."""
    page = _open(demo)
    page.wait_for_selector("#home-corr table.heatmap tbody tr", timeout=TIMEOUT)
    cells = page.evaluate(CONTRAST_JS)
    assert len(cells) >= 25
    assert any("hm-dark" in c[2] for c in cells), "есть яркие ячейки с белым текстом"
    low = [c for c in cells if c[1] < 4.4]
    assert not low, low
    demo.check_clean()


def test_promo_cover_slots(demo):
    """Слот под картинки владельца: web/img/promo/nx-*.jpg; нет файла — SVG-обложка на градиенте, есть — картинка реально загрузилась."""
    page = _open(demo)
    page.locator("#home-next").scroll_into_view_if_needed()
    page.wait_for_timeout(800)
    for name, slot in [("nx-portfolios.jpg", 0), ("nx-screeners.jpg", 1), ("nx-my.jpg", 2)]:
        cover = page.locator("#home-next .nx-cover").nth(slot)
        if (ROOT / "web" / "img" / "promo" / name).exists():
            assert cover.locator("img").evaluate("(i) => i.complete && i.naturalWidth > 0"), name
        else:
            assert cover.locator("img").count() == 0, name
        assert cover.locator("svg").count() == 1
    demo.check_clean()


def test_hero_photo_loads_only_on_home(demo):
    """Фото героя качается при показе главной (один запрос), на других маршрутах — ни одного."""
    reqs: list[str] = []
    demo.page.on("request", lambda r: reqs.append(r.url) if "/img/photos/hero" in r.url or "/img/promo/" in r.url else None)
    demo.goto("?demo=1", "#/symbol/SBER")
    demo.page.wait_for_timeout(800)
    assert reqs == [], reqs
    demo.page.evaluate("() => { location.hash = '#/'; }")
    demo.page.wait_for_selector("#panel-home:not([hidden])", timeout=TIMEOUT)
    demo.page.wait_for_function("() => document.querySelector('#home-hero img.hx-photo')?.complete", timeout=TIMEOUT)
    hero = [u for u in reqs if "/img/photos/hero" in u]
    assert len(hero) == 1, reqs
    src = demo.page.evaluate("() => document.querySelector('#home-hero img.hx-photo').currentSrc")
    assert hero[0] == src and demo.page.evaluate("() => document.querySelector('#home-hero img.hx-photo').sizes") == "100vw"
    for w, size in [(800, 90_000), (1400, 170_000)]:
        assert (ROOT / "web" / "img" / "photos" / f"hero-{w}.jpg").stat().st_size <= size


def test_home_has_no_bad_text(demo):
    page = _open(demo)
    page.wait_for_function(IDLE, timeout=TIMEOUT)
    text = page.locator("#panel-home").inner_text()
    import re
    assert not re.findall(r"\b(NaN|undefined|null|Infinity)\b", text)
    demo.check_clean()


@pytest.mark.parametrize("width,cols", [(1440, 6), (1280, 6), (1024, 4), (768, 4), (375, 2)])
def test_popular_grid_has_no_orphans(browser, server, width, cols):  # noqa: F811
    s = Session(browser, server, live=False, width=width)
    try:
        page = _open(s)
        rs = _rects(page, "#home-popular > li")
        assert len(rs) % cols == 0, (width, len(rs))
        assert len({r["top"] // 4 for r in rs}) == len(rs) // cols
        # подписи цены и «6 мес.» не обрезаются многоточием и у всех одной высоты
        cut = page.evaluate("""() => [...document.querySelectorAll('#home-popular .pop-price, #home-popular .pop-side small, #home-popular .pop-key')]
            .filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent)""")
        assert not cut, cut
        hs = page.evaluate("() => [...document.querySelectorAll('#home-popular .pop-side')].map((e) => Math.round(e.getBoundingClientRect().height))")
        assert max(hs) - min(hs) <= 1, hs
        s.check_clean()
    finally:
        s.close()
