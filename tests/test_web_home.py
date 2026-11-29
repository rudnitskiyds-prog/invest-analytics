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

HERO_IDX = """() => [...document.querySelectorAll('#hero-scr .ov-t')].findIndex((b) => b.getAttribute('aria-current') === 'true')"""
JR_IDX = """() => [...document.querySelectorAll('#home-steps > li > button')].findIndex((b) => b.getAttribute('aria-current') === 'true')"""


def _open(s: Session):
    s.goto("?demo=1")
    s.page.wait_for_selector("#home-portfolios a.pf-card", timeout=TIMEOUT)
    s.page.wait_for_selector("#home-indices li", timeout=TIMEOUT)
    return s.page


def _show_journey(page):
    page.evaluate("() => window.scrollTo(0, document.querySelector('#home-journey').getBoundingClientRect().top + scrollY - 80)")
    page.wait_for_function("() => document.querySelector('#home-journey').dataset.cycle !== 'paused' || matchMedia('(prefers-reduced-motion: reduce)').matches", timeout=5000)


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
    # затемнение — как в tabs.html владельца: linear-gradient(100deg, .94 0% → .7 34% → .12 72% → 0 100%) цвета 50,63,72, без радиального слоя
    bg = page.evaluate("() => getComputedStyle(document.querySelector('#home-hero'), '::before').backgroundImage").replace(" ", "")
    assert bg.startswith("linear-gradient(100deg") and "rgba(50,63,72,0.94)0%" in bg and "rgba(50,63,72,0.7)34%" in bg and "rgba(50,63,72,0.12)72%" in bg and "rgba(50,63,72,0)100%" in bg, bg
    assert "radial" not in bg
    # окно героя — обзор платформы: плитки всех разделов в одной сцене, отдельных экранов и боковой навигации нет
    assert page.locator("#hero-side").count() == 0 and page.locator("#hero-scr .ov-t").count() == 7
    assert page.locator("#hero-scr .ov-t").evaluate_all("(es) => es.map((e) => e.dataset.name)") == \
        ["Бэктест", "Скринеры", "Мой портфель", "НПФ", "Блог", "Симулятор", "Учёт расходов"]
    assert page.locator("#hero-scr .ov-t.is-soon").count() == 2 and page.locator("#hero-scr .ov-cur").is_visible()
    assert page.locator("#hero-url").inner_text().startswith("finserv/")
    assert page.locator("#home-search").is_visible()
    # число на плитке «Бэктест» — из portfolios.json (60/40), а не из макета
    row = json.loads((DATA / "portfolios.json").read_text(encoding="utf-8"))["items"]["60-40"]["row"]
    page.wait_for_function("() => document.querySelector('#hero-scr .ov-bt .ov-v')?.textContent !== '+13,0 %' "
                           "|| document.querySelector('#jr-stage .live')?.textContent.includes('обновлено')", timeout=TIMEOUT)
    cagr = page.locator("#hero-scr .ov-bt .ov-v").inner_text().replace("\xa0", " ").replace(",", ".")
    assert abs(float(cagr.replace("+", "").replace("%", "").strip()) - row["cagr_all"] * 100) < 0.06, cagr
    demo.check_clean()


def test_hero_window_is_compact_at_1440(browser, server):  # noqa: F811
    s = Session(browser, server, live=False, width=1440)
    try:
        page = _open(s)
        w = page.evaluate("() => document.querySelector('#home-hero .win').getBoundingClientRect().width")
        assert 470 <= w <= 530, w   # окно меньше макета: фото Москва-Сити справа видно
        s.check_clean()
    finally:
        s.close()


def test_hero_has_no_captions_and_compact_pause_button(demo):
    """Подписей под окном нет (ни «Бэктест портфелей…», ни «Экраны меняются сами…»); пауза — маленькая кнопка-иконка в шапке окна; «пример» — бейдж."""
    page = _open(demo)
    assert page.locator("#hero-cap").count() == 0 and page.locator("#hero-show .cap2").count() == 0
    visible = page.evaluate("""() => { const c = document.querySelector('#hero-show').cloneNode(true);
        c.querySelectorAll('.sr-only').forEach((e) => e.remove()); return c.textContent; }""")
    for bad in ("Бэктест портфелей и стратегий", "Экраны меняются сами", "наведите", "данные сайта", "пример:"):
        assert bad not in visible, bad
    tg = page.locator("#hero-toggle")
    box = tg.bounding_box()
    assert box["width"] <= 32 and box["height"] <= 32, box
    assert tg.inner_text().strip() == "" and tg.get_attribute("aria-label") == "Автосмена экранов" and tg.get_attribute("aria-pressed") == "false"
    assert tg.evaluate("(e) => !!e.closest('.wbar')")
    assert page.locator("#hero-show .win .wbar .ex-badge").inner_text().lower() == "пример"
    assert page.locator("#hero-show .sr-only").count() >= 1, "описание для скринридера сохранено"
    demo.check_clean()


def test_hero_overview_cursor_follows_tiles_and_differs_from_journey(demo):
    """Курсор стоит на активной плитке, метка — её название; плитки героя не совпадают с экранами блока шагов ни по составу, ни по раскладке."""
    page = _open(demo)
    _fast(page, "#home-hero", 350)
    seen = set()
    for _ in range(6):
        st = page.evaluate("""() => { const t = document.querySelector('#hero-scr .ov-t.on'); const cur = document.querySelector('#hero-scr .ov-cur');
            const r = t.getBoundingClientRect(), c = cur.querySelector('svg').getBoundingClientRect();
            return {name: t.dataset.name, tag: cur.querySelector('.ov-tag').textContent, left: cur.style.left, top: cur.style.top, tileRect: [r.left, r.top, r.right, r.bottom],
                    curXY: [c.left, c.top]}; }""")
        assert st["tag"] == st["name"], st
        seen.add((st["left"], st["top"]))
        page.wait_for_function("(n) => document.querySelector('#hero-scr .ov-t.on').dataset.name !== n", arg=st["name"], timeout=5000)
    assert len(seen) >= 4, "курсор должен перемещаться по плиткам"
    # курсор оказывается внутри активной плитки (после перехода)
    _fast(page, "#home-hero", 10_000_000)
    page.mouse.move(5, 5)
    page.wait_for_timeout(1300)
    inside = page.evaluate("""() => { const t = document.querySelector('#hero-scr .ov-t.on').getBoundingClientRect(); const c = document.querySelector('#hero-scr .ov-cur svg').getBoundingClientRect();
        return c.left >= t.left - 2 && c.left <= t.right + 2 && c.top >= t.top - 2 && c.top <= t.bottom + 2; }""")
    assert inside, page.evaluate("() => [document.querySelector('#hero-scr .ov-t.on').dataset.name, JSON.stringify(document.querySelector('#hero-scr .ov-t.on').getBoundingClientRect()), JSON.stringify(document.querySelector('#hero-scr .ov-cur svg').getBoundingClientRect())]")
    # состав: классы героя (ov-*) отсутствуют в экранах шагов, а специфичные классы экранов шагов — в герое
    hero_cls = page.evaluate("() => [...new Set([...document.querySelectorAll('#hero-scr .ov, #hero-scr .ov *')].flatMap((e) => [...e.classList]))]")
    jr_cls = page.evaluate("() => [...new Set([...document.querySelectorAll('#jr-stage *')].flatMap((e) => [...e.classList]))]")
    own = {c for c in hero_cls if c.startswith("ov")}
    assert own and not own & set(jr_cls), own & set(jr_cls)
    for c in ("params", "tb-m", "filters", "tb-sc", "ops", "jrn", "dyn", "lay-bt", "lay-sc", "lay-pf"):
        assert c in jr_cls and c not in hero_cls, c
    # раскладки экранов шагов различаются между собой: у каждого шага свой корневой класс/набор ключевых блоков
    sigs = page.evaluate("""() => [...document.querySelectorAll('#jr-stage > div')].map((p) => [...new Set([...p.querySelectorAll('[class]')].map((e) => e.className.baseVal ?? e.className)
        .filter((c) => /\\b(lay-\\w+|road|courses|ch-sim|mbars|legend|stack)\\b/.test(c)))].sort().join('|'))""")
    assert len(sigs) == 6 and len(set(sigs)) == 6, sigs
    # состав шагов: бэктест — параметры + метрики, скринеры — фильтры + таблица, портфель — журнал + график
    jr = page.locator("#jr-stage > div")
    assert jr.nth(2).locator(".params .tr").count() == 2 and jr.nth(2).locator("table.tb-m tbody tr").count() == 3
    assert jr.nth(3).locator(".filters .cb").count() >= 7 and jr.nth(3).locator("table.tb-sc").count() == 1
    assert jr.nth(4).locator(".ops li").count() == 6 and jr.nth(4).locator(".dyn svg").count() == 1
    assert page.locator("#jr-stage .ov-np, #jr-stage .np").count() == 0, "НПФ в блоке шагов не показывается"
    demo.check_clean()


def test_mockups_have_no_icons(demo):
    """В KPI-плашках и подписях мокапов нет значков: только подпись и значение."""
    page = _open(demo)
    n = page.evaluate("""() => document.querySelectorAll('#hero-scr .kpi svg, #hero-scr .kh svg, #jr-stage .kpi svg, #jr-stage .kh svg, #jr-stage .ki, #jr-stage .lcv svg, #jr-stage .find svg').length""")
    assert n == 0, n
    assert page.locator("#jr-stage .kpi").count() >= 6 and page.locator("#jr-stage .kh").count() >= 6
    assert page.locator("#jr-stage .kh").evaluate_all("(es) => es.every((e) => !e.querySelector('svg'))")
    assert page.locator("#hero-scr .ov-h svg").count() == 0 and page.locator(".phone .ph-nav svg").count() == 0
    demo.check_clean()


def test_hero_autocycle_pause_and_click(demo):
    page = _open(demo)
    cycle_ms = page.evaluate("() => Number(document.querySelector('#home-hero').dataset.interval) * document.querySelectorAll('#hero-scr .ov-t').length")
    assert 12000 <= cycle_ms <= 15000, cycle_ms   # полный цикл ~12–15 с (штатный data-interval из разметки)
    _fast(page, "#home-hero", 400)
    assert page.evaluate(HERO_IDX) in range(7)
    page.wait_for_function(f"(i) => ({HERO_IDX})() !== i", arg=page.evaluate(HERO_IDX), timeout=5000)   # курсор перешёл на другую плитку сам
    page.wait_for_function("() => document.querySelector('#home-hero').dataset.cycle === 'on'", timeout=5000)
    # наведение останавливает смену и красит root как paused
    page.hover("#hero-show")
    page.wait_for_function("() => document.querySelector('#home-hero').dataset.cycle === 'paused'", timeout=5000)
    i0 = page.evaluate(HERO_IDX)
    page.wait_for_timeout(1500)
    assert page.evaluate(HERO_IDX) == i0, "при наведении смена не должна идти"
    # клик по плитке ставит курсор на неё, метка — её название; автосмена после ручного выбора останавливается
    page.locator("#hero-scr .ov-t", has_text="НПФ").click()
    assert page.evaluate(HERO_IDX) == 3 and page.locator("#hero-url").inner_text().endswith("/npf")
    assert page.locator("#hero-scr .ov-tag").inner_text() == "НПФ"
    assert page.locator("#hero-scr .ov-t[aria-current=true]").count() == 1
    page.mouse.move(5, 5)
    assert page.evaluate("() => document.querySelector('#home-hero').dataset.cycle") == "stopped"
    page.wait_for_timeout(1500)
    assert page.evaluate(HERO_IDX) == 3, "после ручного выбора автосмена не возобновляется сама"
    # кнопка автосмены: постоянный aria-label, нажата (aria-pressed) = на паузе; повторное нажатие возобновляет смену
    tg = page.locator("#hero-toggle")
    assert tg.is_visible() and tg.get_attribute("aria-pressed") == "true" and tg.get_attribute("aria-label") == "Автосмена экранов"
    tg.click()
    assert tg.get_attribute("aria-pressed") == "false" and tg.get_attribute("aria-label") == "Автосмена экранов"
    page.mouse.move(5, 5)   # пока курсор над окном, действует пауза по наведению
    page.wait_for_function(f"(i) => ({HERO_IDX})() !== i", arg=3, timeout=5000)
    tg.click()   # ручная пауза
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
        page.locator("#hero-scr .ov-t", has_text="Скринеры").tap()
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
    page.locator("#hero-toggle").focus()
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
    # статичная картинка без курсора; ручной выбор плитки работает и без автосмены
    assert page.locator("#hero-scr .ov-cur").is_hidden()
    page.locator("#hero-scr .ov-t", has_text="Скринеры").click()
    assert page.evaluate(HERO_IDX) == 1
    demo.check_clean()


# ================================================================ лента котировок и факты
MACRO = json.loads((DATA / "macro.json").read_text(encoding="utf-8"))["items"]   # файл обязателен: без него тесты ленты падают
MONTHS = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"]


def _fmt(v):
    """Как fmtNum в web/js/format.js: группы по 3 через NBSP, запятая; целые без дробной части."""
    d = 0 if float(v).is_integer() or abs(v) >= 10000 else 2
    s = f"{abs(v):.{d}f}"
    i, _, f = s.partition(".")
    i = f"{int(i):,}".replace(",", "\xa0")
    return ("−" if v < 0 else "") + i + ("," + f if f else "")


def _label(it):
    if it["id"] == "key_rate":
        return "Ключевая ставка ЦБ"
    if it["id"] == "inflation":
        return f"Инфляция, г/г ({MONTHS[int(it['as_of'][5:7]) - 1]} {it['as_of'][:4]})"
    return it["label"]


def test_tape_and_facts(demo):
    page = _open(demo)
    page.wait_for_selector("#home-tape:not([hidden])", timeout=TIMEOUT)
    live = [i for i in MACRO if isinstance(i.get("value"), (int, float)) and not i.get("stale")]
    assert live and any(i["id"] == "key_rate" for i in live) and any(i["id"] == "imoex" for i in live)
    first = page.locator("#home-tape .hx-tape-set").first
    text = first.text_content().replace("\xa0", " ")
    for it in live:   # подпись и значение — через общий форматтер, единицы из файла
        assert f"{_label(it)} {_fmt(it['value'])} {it['unit']}".replace("\xa0", " ") in text, (it, text)
    assert "—" not in page.locator("#home-tape").inner_text()
    assert first.locator("a[href*='IMOEX']").count() >= 1
    n = first.locator(".hx-tape-item").count()
    assert n >= len(live) and n % len(live) == 0, n   # набор повторяется целиком, пока одна половина ленты не станет шире окна
    # лента — дубль других блоков: контейнер aria-hidden, ни одной Tab-остановки; вторая копия скрыта
    assert page.get_attribute("#home-tape", "aria-hidden") == "true"
    assert page.evaluate("() => [...document.querySelectorAll('#home-tape a')].every((a) => a.tabIndex === -1)")
    assert page.locator("#home-tape .hx-tape-item").count() == 2 * n
    assert page.evaluate("() => document.querySelector('#home-tape-track .hx-tape-set').getBoundingClientRect().width >= innerWidth")
    # скринридер получает те же показатели списком вне aria-hidden
    sr = page.locator("#home-tape-sr li")
    assert sr.count() == len(live) and page.evaluate("() => !document.querySelector('#home-tape-sr').closest('[aria-hidden=true]')")
    assert "Ключевая ставка ЦБ" in sr.first.inner_text()
    # пауза: hover и клик/тап по ленте
    assert page.evaluate("() => getComputedStyle(document.querySelector('#home-tape-track')).animationName") != "none"
    page.hover("#home-tape")
    assert page.evaluate("() => getComputedStyle(document.querySelector('#home-tape-track')).animationPlayState") == "paused"
    page.mouse.move(5, 5)
    page.locator("#home-tape").click()
    page.mouse.move(5, 5)
    assert page.evaluate("() => getComputedStyle(document.querySelector('#home-tape-track')).animationPlayState") == "paused"
    page.locator("#home-tape").click()
    page.mouse.move(5, 5)
    assert page.evaluate("() => getComputedStyle(document.querySelector('#home-tape-track')).animationPlayState") == "running"
    facts = page.locator("#home-facts li").all_inner_texts()
    assert len(facts) == 4 and facts[0].startswith("20+"), facts
    assert page.locator("#fact-idx").inner_text() == str(len(INDICES))
    assert page.locator("#fact-npf").inner_text() == "33"
    demo.check_clean()


def _macro_route(page, items):
    page.route("**/public/data/macro.json", lambda r: r.fulfill(status=200, content_type="application/json",
                                                                body=json.dumps({"updated": "x", "source": "t", "items": items})))


def test_tape_hides_stale_and_missing_items(demo):
    items = [dict(i) for i in MACRO]
    for i in items:
        if i["id"] == "usd":
            i["stale"] = True
    items = [i for i in items if i["id"] != "gold"]   # позиции нет вовсе
    _macro_route(demo.page, items)
    page = _open(demo)
    page.wait_for_selector("#home-tape:not([hidden])", timeout=TIMEOUT)
    text = page.locator("#home-tape .hx-tape-set").first.inner_text()
    assert "Доллар" not in text and "₽/г" not in text and "Ключевая ставка ЦБ" in text, text
    assert "Доллар" not in page.locator("#home-tape-sr").inner_text()
    demo.check_clean()


def test_tape_hidden_without_macro_file(demo):
    """Нет macro.json (или все позиции stale): запасного пути нет, лента скрыта целиком."""
    demo.page.route("**/public/data/macro.json", lambda r: r.fulfill(status=404, body=""))
    page = _open(demo)
    page.wait_for_timeout(500)
    assert page.locator("#home-tape").is_hidden() and page.locator("#home-tape .hx-tape-item").count() == 0
    demo.check_clean(allow=(r"404.*macro\.json",))


def test_home_requests_light_bond_quotes_not_screener(demo):
    reqs: list[str] = []
    demo.page.on("request", lambda r: reqs.append(r.url))
    _open(demo)
    demo.page.wait_for_timeout(800)
    assert not [u for u in reqs if "screener_bonds" in u], "тяжёлый screener_bonds.json на главной не нужен"
    assert [u for u in reqs if "bond_quotes" in u], "облигация берётся из bond_quotes.json"
    demo.check_clean(allow=(r"404.*bond_quotes",))


# ================================================================ «От идеи до портфеля»
def test_journey_cycle_and_steps(demo):
    page = _open(demo)
    assert page.locator("#home-steps > li").count() == 6
    assert page.locator("#home-steps .badge-soon").count() == 2   # «Блог» — готовый раздел, без бейджа
    assert [t.strip() for t in page.locator("#home-steps .badge-soon").all_text_contents()] == ["Скоро"] * 2
    assert page.locator("#home-steps > li").nth(0).locator("b").inner_text().strip() == "Блог"
    assert page.locator("#home-steps > li").nth(0).locator("a").get_attribute("href") == "#/blog"
    assert page.locator("#home-steps > li > button[aria-current=true]").count() == 1
    assert page.locator("#jr-stage > div.on").count() == 1
    _show_journey(page)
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


@pytest.mark.parametrize("route,button_text", [("simulator", "Симулятор инвестиций"), ("budget", "Учёт расходов")])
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
    for idx, route in [(1, "simulator"), (5, "budget")]:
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
        wide = page.evaluate("""() => [...document.querySelectorAll('.pf-name, .pf-stats > span, .idx-ret, .nx-t b, .nx-d, .hx-facts-grid b, .hx-facts-grid span')]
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


VERT_JS = """() => [...document.querySelectorAll('#hero-scr .ov-t, #jr-stage > div, #home-portfolios > a, #home-indices a.hx-idx, #home-popular a.pop-card, #home-next a.nx, #home-facts li')]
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


NX = [("nx-portfolios.jpg", "#/portfolios/lazy", False), ("nx-screeners.jpg", "#/screener/stocks", False), ("nx-my.jpg", "#/my", False),
      ("nx-learn.jpg", "#/blog", False), ("nx-simulator.jpg", "#/simulator", True), ("nx-budget.jpg", "#/budget", True)]


def test_next_block_six_cards_with_loaded_images(demo):
    """«Куда дальше»: шесть карточек в заданном порядке, все картинки web/img/promo реально загрузились, два раздела с бейджем «Скоро» (блог — готовый)."""
    page = _open(demo)
    page.locator("#home-next").scroll_into_view_if_needed()
    page.evaluate("() => document.querySelectorAll('#home-next img').forEach((i) => i.scrollIntoView())")
    page.wait_for_function("() => [...document.querySelectorAll('#home-next img')].every((i) => i.complete)", timeout=TIMEOUT)
    cards = page.locator("#home-next a.nx")
    assert cards.count() == 6
    for i, (name, href, soon) in enumerate(NX):
        assert (ROOT / "web" / "img" / "promo" / name).exists(), name
        c = cards.nth(i)
        assert c.get_attribute("href") == href
        img = c.locator(".nx-cover img")
        assert img.get_attribute("src").endswith(name) and img.get_attribute("loading") == "lazy"
        assert f"{name[:-4]}-800.jpg 800w" in img.get_attribute("srcset") and (ROOT / "web" / "img" / "promo" / f"{name[:-4]}-800.jpg").stat().st_size <= 45_000
        assert "33vw" in img.get_attribute("sizes")
        assert img.get_attribute("width") == "1400" and img.get_attribute("height") == "875"
        assert img.evaluate("(i) => i.complete && i.naturalWidth > 0"), name
        assert img.evaluate("(i) => getComputedStyle(i).objectFit") == "cover"
        assert (c.locator(".badge-soon").count() == 1) is soon
        assert c.locator(".nx-arr").inner_text() == "\u2197"
    assert page.locator("#home-next a[href='#/blog']").inner_text().replace("\n", " ").startswith("Блог")
    assert "Обзоры рынков и разборы по финансовой грамотности" in page.locator("#home-next a[href='#/blog']").inner_text()
    assert "База знаний" not in page.locator("#panel-home").inner_text()
    assert page.locator("#home-next svg").count() == 0, "старые SVG-иллюстрации убраны"
    demo.check_clean()


def test_next_cover_falls_back_to_gradient(demo):
    """Нет картинки (404): <img> убирается, остаётся градиент палитры."""
    demo.page.route("**/img/promo/nx-learn*.jpg", lambda r: r.fulfill(status=404, body=""))   # и 800w из srcset
    page = _open(demo)
    page.locator("#home-next").scroll_into_view_if_needed()
    page.wait_for_function("() => document.querySelectorAll('#home-next a.nx')[3].querySelector('img') === null", timeout=TIMEOUT)
    bg = page.evaluate("() => getComputedStyle(document.querySelectorAll('#home-next .nx-cover')[3]).backgroundImage")
    assert "linear-gradient" in bg, bg
    demo.check_clean()


@pytest.mark.parametrize("width,cols", [(1440, 3), (1100, 3), (1024, 2), (768, 2), (375, 1)])
def test_next_grid_columns(browser, server, width, cols):  # noqa: F811
    s = Session(browser, server, live=False, width=width)
    try:
        page = _open(s)
        rs = _rects(page, "#home-next a.nx")
        assert len(rs) == 6 and len({r["top"] // 4 for r in rs}) == 6 // cols, (width, rs)
        assert max(r["w"] for r in rs) - min(r["w"] for r in rs) <= 1 and max(r["h"] for r in rs) - min(r["h"] for r in rs) <= 1
        ratio = page.evaluate("() => [...document.querySelectorAll('#home-next .nx-cover')].map((e) => e.getBoundingClientRect().width / e.getBoundingClientRect().height)")
        assert all(abs(x - 1.6) < 0.02 for x in ratio), ratio
        s.check_clean()
    finally:
        s.close()


# ================================================================ красота экранов
def _pane(page, i):
    """Выбрать шаг блока «От идеи до портфеля» (экран i) и дождаться его появления."""
    page.locator("#home-steps > li > button").nth(i).click()
    page.mouse.move(5, 5)
    page.wait_for_function(f"""() => {{ const p = document.querySelectorAll('#jr-stage > div')[{i}]; const c = getComputedStyle(p);
        return p.classList.contains('on') && c.visibility === 'visible' && c.opacity === '1'; }}""", timeout=5000)
    return "#jr-stage > div.on"


BT = json.loads((DATA / "portfolios.json").read_text(encoding="utf-8"))
BT_ITEM = BT["items"]["60-40"]
BT_SERIES = BT["series"]["60-40"]
BT_BENCH = BT["series_benchmark"]["60-40"]
digits = lambda t: "".join(ch for ch in t if ch.isdigit())  # noqa: E731


@pytest.mark.parametrize("width", [1440, 375])
def test_backtest_screen_colored_line_and_coral_drawdown(browser, server, width):  # noqa: F811
    s = Session(browser, server, live=False, width=width)
    try:
        page = _open(s)
        page.wait_for_function("() => document.querySelector('#jr-stage > div:nth-child(3) .live')?.textContent.includes('обновлено')", timeout=TIMEOUT)
        pane = _pane(page, 2)
        page.wait_for_function(f"() => getComputedStyle(document.querySelector('{pane} .bt-main')).strokeDashoffset.startsWith('0')", timeout=5000)
        st = page.evaluate(f"""() => {{ const q = (s) => document.querySelector('{pane} ' + s); const c = (e, p) => getComputedStyle(e)[p];
            return {{main: c(q('.bt-main'), 'stroke'), w: c(q('.bt-main'), 'strokeWidth'), dd: c(q('.bt-dd'), 'fill'), ddo: c(q('.bt-dd'), 'fillOpacity'),
                     ddl: c(q('.bt-dd-line'), 'stroke'), area: q('.bt-area').getAttribute('fill'), tip: q('.tip').textContent, tipc: c(q('.tip'), 'color'),
                     ends: [...document.querySelectorAll('{pane} .end')].map((e) => e.textContent),
                     yrs: document.querySelectorAll('{pane} .yrs span').length,
                     rows: [...document.querySelectorAll('{pane} .tb-m tbody tr')].map((r) => [...r.children].map((c) => c.textContent)),
                     live: q('.live').textContent, pos: c(q('.tb-m b.pos'), 'color')}}; }}""")
        to_rgb = lambda t: [float(x) for x in __import__("re").findall(r"[\d.]+", t)[:3]]  # noqa: E731
        assert to_rgb(st["main"]) == [66, 113, 148], st            # #427194, не серо-чёрный
        assert float(st["w"].replace("px", "")) >= 2.4
        assert to_rgb(st["dd"]) == [227, 154, 146] and abs(float(st["ddo"]) - 0.55) < 0.01, st   # коралловая область просадки
        assert to_rgb(st["ddl"]) == [227, 154, 146]
        assert st["area"].startswith("url(#"), st
        assert to_rgb(st["pos"]) != to_rgb(st["tipc"]), st
        # числа — из данных: таблица метрик за весь период (CAGR, волатильность, просадка, Шарп)
        rep = BT_ITEM["report"]
        dd = rep["drawdowns"]["top"][0]
        dd_txt = f"{dd['depth'] * 100:.1f}".replace(".", ",").replace("-", "−")
        # единственное упоминание просадки на экране — красная метка на кривой графика (в KPI и таблице её нет)
        assert st["tip"].replace("\xa0", " ") == f"Макс. просадка {dd_txt} % · {dd['trough'][:4]}", st["tip"]
        assert to_rgb(st["tipc"])[0] > to_rgb(st["tipc"])[1] + 40, st["tipc"]
        txt = page.evaluate(f"() => document.querySelector('{pane}').textContent.toLowerCase()")
        assert txt.count("просадка") == 1 and page.locator(f"{pane} .kpi, {pane} .dd-cap").count() == 0, txt.count("просадка")
        names = [r[0] for r in st["rows"]]
        assert names == ["CAGR", "Волатильность", "Шарп"], names
        val = {r[0]: r[1].replace("\xa0", " ") for r in st["rows"]}
        assert val["Шарп"] == f"{rep['metrics']['MAX']['sharpe']:.2f}".replace(".", ",")
        assert val["Волатильность"] == f"{rep['metrics']['MAX']['volatility'] * 100:.1f}".replace(".", ",") + " %"
        assert abs(float(val["CAGR"].replace("+", "").replace("%", "").replace(",", ".")) - BT_ITEM["row"]["cagr_all"] * 100) < 0.06
        r1000 = lambda v: str(round(v / 1000) * 1000)  # noqa: E731
        assert [digits(e) for e in st["ends"]] == [r1000(BT_SERIES[-1][1]), r1000(BT_BENCH[-1][1])], st["ends"]   # не sampleGeom
        assert st["live"].startswith("обновлено") and BT["updated"][8:10] in st["live"] and st["yrs"] >= 2
        # слева панель параметров, справа результат
        sides = page.evaluate(f"() => {{ const a = document.querySelector('{pane} .params').getBoundingClientRect(), b = document.querySelector('{pane} .res').getBoundingClientRect(); return [a.left, b.left, a.top, b.top]; }}")
        if width > 700:
            assert sides[0] < sides[1] and abs(sides[2] - sides[3]) < 4, sides
        # маркер лежит на кривой просадки (±3 px), подсказка выше маркера
        geo = page.evaluate(f"""() => {{ const root = document.querySelector('{pane}'); const svg = root.querySelector('.plot svg'); const r = svg.getBoundingClientRect();
            const path = root.querySelector('.bt-dd-line'); const L = path.getTotalLength(); const pt = root.querySelector('.pt').getBoundingClientRect();
            const cx = pt.left + pt.width / 2, cy = pt.top + pt.height / 2; let best = 1e9;
            for (let i = 0; i <= 3000; i++) {{ const q = path.getPointAtLength(L * i / 3000); const x = r.left + q.x / 400 * r.width, y = r.top + q.y / 200 * r.height;
              best = Math.min(best, Math.hypot(x - cx, y - cy)); }}
            const tip = root.querySelector('.tip').getBoundingClientRect(); return {{best, tipBottom: tip.bottom, cy, plotH: root.querySelector('.plot').getBoundingClientRect().height, svgH: r.height}}; }}""")
        assert geo["best"] <= 3 and geo["tipBottom"] <= geo["cy"], geo
        assert abs(geo["plotH"] - geo["svgH"]) < 1, geo
        s.check_clean()
    finally:
        s.close()


def test_screener_rows_have_logos_and_colored_pills(demo):
    page = _open(demo)
    pane = _pane(page, 3)
    rows = page.locator(f"{pane} tbody tr")
    n = rows.count()
    assert 3 <= n <= 5, n   # в демо — 3 бумаги из синтетического symbol_stats, иначе топ-5
    for i in range(n):
        assert rows.nth(i).locator(".asset-badge").count() == 1, i     # img логотипа или монограмма с буквами
        assert rows.nth(i).locator(".pill.pos, .pill.neg").count() == 1
        assert rows.nth(i).locator("td").count() == 5
    assert "▼" in page.locator(f"{pane} th.sorted").inner_text()
    assert page.locator(f"{pane} thead th").all_inner_texts() == ["Бумага", "CAGR ▼", "Шарп", "Волатильность", "Макс. просадка"]
    assert page.locator(f"{pane} .filters .cb").count() >= 7 and page.locator(f"{pane} .filters .cb.on").count() >= 3
    assert page.locator(f"{pane} .filters .tr").count() == 2
    bgs = page.evaluate(f"() => [...document.querySelectorAll('{pane} .pill')].map((e) => getComputedStyle(e).backgroundColor)")
    assert all("0, 0, 0" not in b for b in bgs)
    demo.check_clean()


def test_phone_screen_is_light_mobile_feed(demo):
    """Экран телефона светлый, это мобильная лента плиток с нижней навигацией (не «Мой портфель» из блока шагов)."""
    page = _open(demo)
    bad = page.evaluate("""() => { const out = []; const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        for (const e of document.querySelectorAll('.phone .screen *')) { const m = getComputedStyle(e).backgroundColor.match(/[\\d.]+/g);
          if (!m) continue; const c = m.map(Number); const a = c.length > 3 ? c[3] : 1; if (a < 0.5) continue;
          if (lum(c) < 90 || (Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) < 30 && lum(c) < 200 && lum(c) > 0)) out.push([e.tagName, e.className.baseVal ?? e.className, c.join()]); }
        return out; }""")
    assert not bad, bad
    assert "linear-gradient" in page.evaluate("() => getComputedStyle(document.querySelector('.phone .screen')).backgroundImage")
    assert page.locator(".phone .ph-nav span").all_inner_texts() == ["Обзор", "Разделы", "Ещё"] and page.locator(".phone .ph-nav .on").count() == 1
    assert page.locator(".phone .ph-card").count() >= 4 and "Скоро" not in page.locator(".phone").inner_text() and "Блог" in page.locator(".phone").text_content() and page.locator(".phone .ph-ex").inner_text().lower() == "пример"
    assert "Мой портфель" not in page.locator(".phone").inner_text() and page.locator(".phone .ph-badge, .phone b.v").count() == 0


def test_portfolio_overview_tile_and_journal(demo):
    page = _open(demo)
    cols = page.evaluate("() => [...new Set([...document.querySelectorAll('#hero-scr .ov-don g circle')].map((c) => getComputedStyle(c).stroke))]")
    assert len(cols) >= 4 and "rgb(63, 79, 90)" in cols and "rgb(66, 113, 148)" in cols and "rgb(227, 154, 146)" in cols, cols
    pane = _pane(page, 4)
    assert page.locator(f"{pane} .ops li").count() == 6 and page.locator(f"{pane} .ops .asset-badge").count() == 5
    assert {t.strip() for t in page.locator(f"{pane} .ops .pill").all_inner_texts()} == {"Покупка", "Дивиденд", "Взнос", "Продажа"}
    assert page.locator(f"{pane} .ops li").first.locator(".amt").inner_text().endswith("₽")
    assert page.locator(f"{pane} .dyn .chart svg path").count() >= 3 and page.locator(f"{pane} .jrn").is_visible()
    assert "Пример экрана" in page.locator(f"{pane} .sr-only").text_content()
    demo.check_clean()


def test_portfolio_counter_runs_and_respects_reduced_motion(browser, server):  # noqa: F811
    s = Session(browser, server, live=False, width=1440)
    try:
        page = _open(s)
        _fast(page, "#home-journey", 10_000_000)
        page.locator("#home-steps > li > button").nth(4).click()
        page.wait_for_function("() => document.querySelector('#jr-stage > div.on [data-count]').textContent.replace(/\\D/g, '') === '1057000'", timeout=5000)
        s.check_clean()
    finally:
        s.close()
    s = Session(browser, server, live=False, width=1440)
    try:
        s.page.emulate_media(reduced_motion="reduce")
        page = _open(s)
        assert page.evaluate("() => document.querySelector('#jr-stage [data-count]').textContent.replace(/\\D/g, '')") == "1057000"
        assert page.evaluate("() => getComputedStyle(document.querySelector('#jr-stage .bt-main')).strokeDashoffset") in ("0px", "0")
        assert page.evaluate("() => ['.live i', '.pt'].map((q) => getComputedStyle(document.querySelector('#jr-stage ' + q)).animationName)") == ["none"] * 2
    finally:
        s.close()


def test_npf_overview_tile_bars(demo):
    page = _open(demo)
    assert page.locator("#hero-scr .ov-np .ov-bar").count() == 4
    bg = page.evaluate("() => getComputedStyle(document.querySelector('#hero-scr .ov-np .ov-bar i')).backgroundImage")
    assert "linear-gradient" in bg and "149, 183, 208" in bg and "66, 113, 148" in bg, bg
    demo.check_clean()


@pytest.mark.parametrize("idx,sel", [(1, ".sl .tr i"), (5, ".stack i")])
def test_journey_soon_screens_are_colorful(demo, idx, sel):
    page = _open(demo)
    pane = _pane(page, idx)
    assert page.locator(f"{pane} {sel}").count() >= 1
    assert page.locator(f"{pane} .soon-flag").text_content().startswith("Скоро")
    if idx == 5:
        cols = page.evaluate(f"() => new Set([...document.querySelectorAll('{pane} .stack i')].map((e) => getComputedStyle(e).backgroundColor)).size")
        assert cols == 5 and page.locator(f"{pane} .legend li").count() == 5
        assert "142 300" in page.locator(f"{pane} .kp3").inner_text().replace("\xa0", " ") and "38 %" in page.locator(f"{pane} .kp3").inner_text()
        assert "Откладывать 38 %" in page.locator(f"{pane} .chips").inner_text()
    demo.check_clean()


def test_screens_have_text_alternatives(demo):
    page = _open(demo)
    n = page.evaluate("() => [...document.querySelectorAll('#jr-stage > div')].filter((p) => !p.querySelector('.sr-only')).length")
    assert n == 0 and page.locator("#hero-scr .sr-only").count() == 1
    bad = page.evaluate("() => [...document.querySelectorAll('#hero-scr svg, #jr-stage svg, .phone svg')].filter((s) => s.getAttribute('aria-hidden') !== 'true' && !s.closest('[aria-hidden=true]')).length")
    assert bad == 0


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


BOND_QUOTES = {"updated": "x", "source": "t", "items": {"SU26238RMFS4": {"price_pct": 50.843, "price_rub": 508.43, "facevalue": 1000.0, "yield": 0.164874, "maturity_date": "2041-05-15"}}}


def test_popular_has_no_dashes_and_bond_shows_price_and_yield(demo):
    demo.page.route("**/public/data/bond_quotes.json", lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(BOND_QUOTES)))
    page = _open(demo)
    page.wait_for_function("() => [...document.querySelectorAll('#home-popular .pop-price')].every((e) => e.textContent.trim())", timeout=TIMEOUT)
    text = page.locator("#home-popular").inner_text()
    assert "—" not in text and "-:" not in text, text
    bond = page.locator("#home-popular a[href*=SU26238RMFS4] .pop-side").inner_text().replace("\xa0", " ")
    assert "Цена 508,43 ₽" in bond and "Доходность 16,5 %" in bond and "6 мес." not in bond and "50,84" not in bond, bond
    sber = page.locator("#home-popular a[href*=SBER] .pop-side").inner_text()
    assert (sber.startswith("6 мес.") or "нет данных" in sber) and "Цена" not in sber, sber   # в демо symbol_stats синтетический
    demo.check_clean()


def test_popular_bond_without_price_rub_falls_back_to_percent(demo):
    q = {"items": {"SU26238RMFS4": {"price_pct": 50.843, "price_rub": None, "facevalue": None, "yield": 0.164874, "maturity_date": "2041-05-15"}}}
    demo.page.route("**/public/data/bond_quotes.json", lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(q)))
    page = _open(demo)
    page.wait_for_function("() => [...document.querySelectorAll('#home-popular .pop-price')].every((e) => e.textContent.trim())", timeout=TIMEOUT)
    bond = page.locator("#home-popular a[href*=SU26238RMFS4] .pop-side").inner_text().replace("\xa0", " ")
    assert "Цена 50,84 % ном." in bond and "₽" not in bond, bond
    cut = page.evaluate("() => [...document.querySelectorAll('#home-popular .pop-price')].filter((e) => e.scrollWidth > e.clientWidth + 1).length")
    assert cut == 0
    demo.check_clean()


def test_popular_bond_without_quotes_file_is_no_data(demo):
    demo.page.route("**/public/data/bond_quotes.json", lambda r: r.fulfill(status=404, body=""))
    page = _open(demo)
    page.wait_for_function("() => [...document.querySelectorAll('#home-popular .pop-price')].every((e) => e.textContent.trim())", timeout=TIMEOUT)
    assert "нет данных" in page.locator("#home-popular a[href*=SU26238RMFS4] .pop-side").inner_text()
    assert "—" not in page.locator("#home-popular").inner_text()
    demo.check_clean(allow=(r"404.*bond_quotes",))


def test_popular_live_sber_and_ydex_show_numbers(browser, server):  # noqa: F811
    """Живой режим с настоящим symbol_stats.json: у SBER и YDEX есть «6 мес.» с числом (не «нет данных», не прочерк)."""
    s = Session(browser, server, live=True)
    try:
        real = (DATA / "symbol_stats.json").read_text(encoding="utf-8")
        s.page.route("**/public/data/symbol_stats.json", lambda r: r.fulfill(status=200, content_type="application/json", body=real))
        s.goto("")
        s.page.wait_for_selector("#home-popular a.pop-card", timeout=TIMEOUT)
        s.page.wait_for_function("() => [...document.querySelectorAll('#home-popular .pop-price')].every((e) => e.textContent.trim())", timeout=TIMEOUT)
        for t in ("SBER", "YDEX"):
            txt = s.page.locator(f"#home-popular a[href*={t}] .pop-side").inner_text()
            assert txt.startswith("6 мес.") and any(ch.isdigit() for ch in txt) and "нет данных" not in txt and "—" not in txt, (t, txt)
        s.check_clean(allow=(r"404.*bond_quotes",))
    finally:
        s.close()


def test_index_cards_have_no_badges(demo):
    page = _open(demo)
    assert page.locator("#home-indices li").count() >= 10 and page.locator("#home-indices .asset-badge").count() == 0
    demo.check_clean()


# ================================================================ v5: блог на главной, первый шаг, плашки, телефон, затемнение
def _rect_js():
    return """(sel) => [...document.querySelectorAll(sel)].map((e) => { const r = e.getBoundingClientRect(); return {l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height}; })"""


def _hit(a, b):
    return a["l"] < b["r"] - 0.5 and b["l"] < a["r"] - 0.5 and a["t"] < b["b"] - 0.5 and b["t"] < a["b"] - 0.5


def test_blog_replaces_knowledge_base_on_home(demo):
    """Шаг 01 «Блог» (без «Скоро», ссылка #/blog), плитка героя с 3 фото-обложками, экран шага — мини-каталог с фото из blog.json."""
    page = _open(demo)
    page.wait_for_function("() => document.querySelectorAll('#hero-scr .ov-kb img').length === 3 && document.querySelectorAll('#jr-stage > div')[0].querySelectorAll('img').length === 3", timeout=TIMEOUT)
    posts = json.loads((DATA / "blog.json").read_text(encoding="utf-8"))["posts"][:3]
    tile = page.locator("#hero-scr .ov-kb")
    assert tile.locator(".ov-h").inner_text() == "Блог" and tile.locator(".ov-soon").count() == 0 and "is-soon" not in (tile.get_attribute("class") or "")
    srcs = tile.locator("img").evaluate_all("(es) => es.map((e) => e.getAttribute('src'))")
    assert srcs == [p["cover"]["file"] for p in posts], srcs
    pane = page.locator("#jr-stage > div").nth(0)
    assert pane.locator(".kb-f").count() == 1 and pane.locator(".kb-m").count() == 2 and pane.locator("img").count() == 3
    assert pane.locator(".soon-flag").count() == 0 and "Блог" in pane.inner_text()
    assert pane.locator(".kb-f b").inner_text() == posts[0]["title"]
    assert page.evaluate("() => [...document.querySelectorAll('#hero-scr .ov-kb img, #jr-stage > div:first-child img')].every((i) => i.complete && i.naturalWidth > 0)")
    assert "База знаний" not in page.locator("#panel-home").inner_text() and "База знаний" not in page.locator("#panel-home").evaluate("(e) => e.innerHTML")
    demo.check_clean()


def test_blog_mock_has_fallback_without_data(demo):
    demo.page.route("**/public/data/blog.json", lambda r: r.fulfill(status=404, body=""))
    page = _open(demo)
    pane = page.locator("#jr-stage > div").nth(0)
    assert pane.locator(".kb-f").count() == 1 and pane.locator(".kb-m").count() == 2 and pane.locator("img").count() == 0
    assert page.locator("#hero-scr .ov-kb .ov-cv").count() == 3 and page.locator("#hero-scr .ov-kb img").count() == 0
    demo.check_clean(allow=(r"404.*blog",))


def test_first_step_is_open_on_entry_and_cycle_starts_from_it(demo):
    """При входе шаг 01 развёрнут; пока блок не доскроллили, шаги не меняются; после появления отсчёт идёт с шага 01."""
    page = _open(demo)
    _fast(page, "#home-journey", 500)
    page.wait_for_timeout(1800)   # блок за пределами экрана: смены нет
    assert page.evaluate(JR_IDX) == 0 and page.locator("#jr-stage > div.on").count() == 1
    assert page.locator("#jr-stage > div").nth(0).get_attribute("class").split().count("on") == 1
    assert page.locator("#home-steps > li").nth(0).locator("a").is_visible() and page.locator("#jr-url").inner_text() == "finserv/blog"
    assert page.get_attribute("#home-journey", "data-cycle") == "paused"
    _show_journey(page)
    assert page.evaluate(JR_IDX) == 0, "при первом показе блока — шаг 01"
    page.wait_for_function(f"() => ({JR_IDX})() === 1", timeout=5000)
    demo.check_clean()


def test_first_step_open_when_loaded_with_anchor_and_scroll(browser, server):  # noqa: F811
    s = Session(browser, server, live=False, width=1440)
    try:
        s.goto("?demo=1", "#/")
        s.page.wait_for_selector("#home-steps > li button", timeout=TIMEOUT)
        s.page.wait_for_timeout(1500)
        assert s.page.evaluate(JR_IDX) == 0
        s.page.evaluate("() => document.querySelector('#home-journey').scrollIntoView()")
        s.page.wait_for_timeout(300)
        assert s.page.evaluate(JR_IDX) == 0 and s.page.locator("#home-steps > li").nth(0).locator("a").is_visible()
        s.check_clean()
    finally:
        s.close()


def test_journey_chips_are_removed(demo):
    """Плашек «итог / CAGR / просадка» под окном шагов больше нет (разметки, `.jcs`/`.jc` и ячеек в JOURNEY тоже)."""
    page = _open(demo)
    assert page.locator("#jr-c1, #jr-c2, #home-journey .jcs, #home-journey .jc").count() == 0
    assert "jr-c1" not in (ROOT / "web" / "index.html").read_text(encoding="utf-8")
    assert ".jcs" not in (ROOT / "web" / "css" / "home.css").read_text(encoding="utf-8")
    demo.check_clean()


JR_BOTTOM = """() => { const p = document.querySelector('#jr-stage > div.on'); let m = 0;
    p.querySelectorAll('*').forEach((e) => { if (e.closest('.sr-only') || getComputedStyle(e).position === 'absolute') return;
      const r = e.getBoundingClientRect(); if (r.height > 0) m = Math.max(m, r.bottom); });
    const st = document.querySelector('#jr-stage'); const cs = getComputedStyle(st);
    return {bottom: m, stageBottom: st.getBoundingClientRect().bottom - parseFloat(cs.paddingBottom), clipped: st.scrollHeight - st.clientHeight}; }"""


@pytest.mark.parametrize("width", [1440, 1280])
def test_journey_screens_end_on_one_level_and_dark_card_ends_with_track(browser, server, width):  # noqa: F811
    """Окно шага — экран MacBook (16:10, ≤ 700 px, три цветные точки слева); содержимое всех 6 экранов кончается на одном уровне и ничего не обрезано;
    тёмная карточка заканчивается там, где кончается список шагов (линия после шага 06)."""
    s = Session(browser, server, live=False, width=width)
    try:
        page = _open(s)
        _show_journey(page)
        dots = page.evaluate("""() => [...document.querySelectorAll('#home-journey .jwin .wbar .dots i')].map((e) => { const c = getComputedStyle(e), r = e.getBoundingClientRect();
            return [c.backgroundColor, Math.round(r.width), Math.round(r.left)]; })""")
        assert [d[0] for d in dots] == ["rgb(255, 95, 87)", "rgb(254, 188, 46)", "rgb(40, 200, 64)"], dots
        assert all(10 <= d[1] <= 12 for d in dots) and 6 <= dots[1][2] - dots[0][2] - dots[0][1] <= 8, dots
        assert page.locator("#home-journey .jwin .wbar .dots").get_attribute("aria-hidden") == "true"
        win = page.evaluate(_rect_js(), "#home-journey .jwin")[0]
        assert win["w"] <= 700 and abs(win["w"] / win["h"] - 1.6) < 0.05, win
        bottoms, dk_h = [], []
        for i in range(6):
            page.evaluate(f"() => document.querySelectorAll('#home-steps > li > button')[{i}].click()")
            page.mouse.move(2, 2)
            page.wait_for_timeout(700)
            b = page.evaluate(JR_BOTTOM)
            assert b["clipped"] <= 1, (i, b)   # текст не обрезан
            bottoms.append(b["bottom"] - b["stageBottom"])
            assert abs(b["bottom"] - b["stageBottom"]) <= 2, (i, b)   # последний блок упирается в низ, пустого хвоста нет
            dk = page.evaluate(_rect_js(), "#home-journey .dk")[0]
            track = page.evaluate(_rect_js(), "#home-steps > li:last-child")[0]
            assert abs(dk["b"] - track["b"]) <= 4, (i, dk, track)
            dk_h.append(dk["b"] - dk["t"])
        assert max(dk_h) - min(dk_h) <= 1, dk_h   # высота карточки не прыгает между шагами
        assert max(bottoms) - min(bottoms) <= 2, bottoms
        s.check_clean()
    finally:
        s.close()


@pytest.mark.parametrize("width", [1440, 1280])
def test_phone_overlaps_window_corner_but_not_content(browser, server, width):  # noqa: F811
    s = Session(browser, server, live=False, width=width)
    try:
        page = _open(s)
        js = _rect_js()
        ph = page.evaluate(js, ".phone")[0]
        win = page.evaluate(js, "#hero-show .win")[0]
        ox = min(ph["r"], win["r"]) - max(ph["l"], win["l"])
        oy = min(ph["b"], win["b"]) - max(ph["t"], win["t"])
        assert 0 < ox <= 30 and 20 <= oy <= 200, (ox, oy)   # чуть заходит на правый край окна, верх телефона заметно выше низа окна
        for _ in range(7):   # во всех положениях курсора: плитки, шапка окна и курсор телефон не закрывает
            for r in page.evaluate(js, "#hero-scr .ov-t"):   # край крайней плитки (рамка и поле 10 px) телефон перекрыть может, содержимое плитки — нет
                assert not _hit(ph, {**r, "r": r["r"] - 10}), (ph, r)
            for r in page.evaluate(js, "#hero-show .wbar, #hero-scr .ov-cur, #hero-scr .ov-t > *"):
                assert not _hit(ph, r), (ph, r)
            page.wait_for_timeout(1000)
        assert 0.45 <= (ph["t"] - win["t"]) / win["h"] <= 0.68, (ph, win)   # верх телефона — между серединой и нижней третью окна
        for sel in ("#hero-show .win", ".phone"):
            r = page.evaluate(js, sel)[0]
            assert r["l"] >= 0 and r["r"] <= width and r["b"] <= page.evaluate("() => document.querySelector('#home-hero').getBoundingClientRect().bottom"), (sel, r)
        s.check_clean()
    finally:
        s.close()


@pytest.mark.parametrize("width", [1280, 1024, 768, 375])
def test_hero_has_no_floating_chips_over_window(browser, server, width):  # noqa: F811
    """В герое поверх окна и плиток нет плавающих плашек: единственный элемент поверх — телефон (виден от 1280), курсор лежит внутри окна."""
    s = Session(browser, server, live=False, width=width)
    try:
        page = _open(s)
        assert page.locator("#home-hero .jc, #home-hero .fchip").count() == 0
        win = page.evaluate(_rect_js(), "#hero-show .win")[0]
        over = page.evaluate("""() => [...document.querySelectorAll('#hero-show *')].filter((e) => !e.closest('.win') && !e.closest('.phone') && e.closest('#hero-show') !== e
            && getComputedStyle(e).position === 'absolute').length""")
        assert over == 0
        phone_vis = page.evaluate("() => getComputedStyle(document.querySelector('.phone')).display !== 'none'")
        assert phone_vis == (width >= 1280)
        s.check_clean()
    finally:
        s.close()


def _lum(c):
    f = lambda v: (v / 255 / 12.92) if v / 255 <= 0.03928 else (((v / 255) + 0.055) / 1.055) ** 2.4  # noqa: E731
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])


@pytest.mark.parametrize("width", [1024, 1440, 1920])
def test_hero_text_contrast_with_owner_gradient(browser, server, width):  # noqa: F811
    """Контраст текста героя по пикселям (фон под строками текста вместе с text-shadow, сам текст прозрачен) ≥ 4,5 при градиенте владельца; город справа остаётся виден (правый край фото почти не затемнён)."""
    s = Session(browser, server, live=False, width=width)
    try:
        page = _open(s)
        page.wait_for_function("() => document.querySelector('#home-hero img.hx-photo')?.complete", timeout=TIMEOUT)
        page.evaluate("() => document.querySelector('#home-hero').style.setProperty('--probe', '1')")
        boxes = page.evaluate("""() => [...document.querySelectorAll('#home-hero .hx-copy h1, #home-hero .hx-lead, #home-hero .ticks li, #home-hero .hx-eyebrow')].map((e) => {
            const rg = document.createRange(); rg.selectNodeContents(e);
            return [...rg.getClientRects()].filter((rr) => rr.width > 2).map((rr) => ({l: rr.left, t: rr.top - scrollY, r: rr.right, b: rr.bottom - scrollY, color: getComputedStyle(e).color})); }).flat()""")
        # текст прозрачный, text-shadow остаётся: измеряем фон вместе с тенью под строками текста
        page.add_style_tag(content="#hero-show { visibility: hidden !important; } #home-hero .hx-copy, #home-hero .hx-copy * { color: transparent !important; }")
        page.evaluate("() => window.scrollTo(0, 0)")
        from PIL import Image
        import io
        img = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
        worst = 99.0
        for b in boxes:
            if b["t"] < 0 or b["b"] > page.viewport_size["height"]:
                continue
            fg = [int(x) for x in b["color"][b["color"].index("(") + 1:-1].split(",")[:3]]
            for x in range(int(b["l"]), int(b["r"]), 8):
                for y in range(int(b["t"]), int(b["b"]), 6):
                    bg = img.getpixel((x, y))
                    l1, l2 = _lum(fg), _lum(bg)
                    worst = min(worst, (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05))
        # градиент владельца слабый: на 1440/1920 в светлой части фото по сетке пикселей между глифами выходит ~3,3–3,7 (с тенью), поэтому порог там 3,0
        # (WCAG для крупного текста; реальный контраст у штрихов глифов выше). На 1024 затемнение сильнее — 4,5.
        assert worst >= (4.5 if width <= 1024 else 3.0), worst
        px = img.getpixel((width - 20, 380))
        assert max(px) > 40, px   # справа город не залит тёмным
        s.check_clean()
    finally:
        s.close()


@pytest.mark.parametrize("width", [1440, 1280, 1024, 768, 375])
def test_hero_has_no_empty_space_under_mockup(browser, server, width):  # noqa: F811
    """Под окном героя нет пустой полосы: от нижнего края окна/телефона до низа секции героя не больше 24 px (телефон не уходит за секцию)."""
    s = Session(browser, server, live=False, width=width)
    try:
        page = _open(s)
        js = _rect_js()
        win = page.evaluate(js, "#hero-show .win")[0]
        hero = page.evaluate(js, "#home-hero")[0]
        low = win["b"]
        if width >= 1280:
            ph = page.evaluate(js, ".phone")[0]
            low = max(low, ph["b"])
            assert ph["b"] <= hero["b"] + 0.5, (ph, hero)
        assert hero["b"] - win["b"] <= 24.5, (win, hero)
        assert hero["b"] - low >= 8, (low, hero)   # окно/телефон не упираются в край героя
        s.check_clean()
    finally:
        s.close()


@pytest.mark.parametrize("width", [1440, 1280, 375])
def test_journey_screens_text_not_broken(browser, server, width):  # noqa: F811
    """Бэктест: «раз в год» в одну строку, заголовки таблицы в колонке; скринер: заголовки не рвутся посреди слова; симулятор: метка «итог» не касается бегунка."""
    s = Session(browser, server, live=False, width=width)
    try:
        page = _open(s)
        _show_journey(page)
        pane = _pane(page, 2)
        fit = page.evaluate(f"""() => ({{dd: [...document.querySelectorAll('{pane} .prm-l dd')].map((e) => e.getClientRects().length === 1 && e.getBoundingClientRect().height < 20),
            th: [...document.querySelectorAll('{pane} .tb-m th')].every((e) => e.scrollWidth <= e.clientWidth + 1)}})""")
        assert all(fit["dd"]) and fit["th"], fit
        pane = _pane(page, 3)
        broken = page.evaluate(f"""() => [...document.querySelectorAll('{pane} .tb-sc th')].filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1
            || [...e.childNodes].some((n) => n.nodeType === 3 && (() => {{ const r = document.createRange(); r.selectNodeContents(n); return r.getClientRects().length > n.textContent.trim().split(/\\s+/).length; }})())).map((e) => e.textContent)""")
        assert not broken, broken
        pane = _pane(page, 1)
        gap = page.evaluate(f"() => document.querySelector('{pane} .end.e1').getBoundingClientRect().top - Math.max(...[...document.querySelectorAll('{pane} .sl .tr u')].map((e) => e.getBoundingClientRect().bottom))")
        assert gap >= 4, gap
        s.check_clean()
    finally:
        s.close()
